package turn

// Cloudflare Realtime TURN: short-lived credentials minted server-side with a TURN key (outbound HTTPS only, no open ports).
// API: POST https://rtc.live.cloudflare.com/v1/turn/keys/{id}/credentials/generate-ice-servers, Bearer <key secret>, {"ttl":N} -> 201
// {"iceServers":[{"urls":[stun...]},{"urls":[turn...],"username":"..","credential":".."}]}.
//
// The server stays blind: nothing about the user is sent upstream (the per-user cache key never leaves the process), the key secret
// is never logged, returned or put in an error, and the upstream body is never forwarded.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// cloudflareBase is the only upstream host. It is a constant: never built from configuration or user input.
const cloudflareBase = "https://rtc.live.cloudflare.com"

const (
	maxCFBody       = 64 << 10 // response size limit
	cfTimeout       = 5 * time.Second
	cfMaxCacheItems = 1024
	cfMaxCacheAge   = 10 * time.Minute
	cfBreakAfter    = 3                // consecutive failures that open the breaker
	cfBreakFor      = 30 * time.Second // how long the breaker stays open
	cfLogEvery      = time.Minute      // at most one "unavailable" log line per interval
	maxLadderURLs   = 3                // Firefox warns above 2 and errors at 5+ (ADR-006)
)

// ErrUnavailable is returned for every upstream failure; the cause is logged once (redacted) and never exposed.
var ErrUnavailable = errors.New("turn: cloudflare unavailable")

// Creds is what the handler sends to the client (flat TURN REST shape).
type Creds struct {
	Username string
	Password string
	TTL      int // seconds the credential is still valid (what is left of the minted lifetime)
	URLs     []string
	STUN     []string // 0..2 STUN addresses for the client's direct fallback (never empty in Cloudflare mode, see cloudflareStun)
}

// Minter hands out TURN credentials for a user.
type Minter interface {
	Credentials(ctx context.Context, userID string) (Creds, error)
}

type cfEntry struct {
	c       Creds
	mintedA time.Time // when minted
	expires time.Time // credential end
	useTill time.Time // cache end: min(ttl/2, 10 min) after minting
}

type cfCall struct {
	done chan struct{}
	c    Creds
	err  error
}

// Cloudflare mints credentials from Cloudflare and caches them per user.
type Cloudflare struct {
	base    string
	keyID   string
	secret  string
	ttl     time.Duration
	hc      *http.Client
	timeout time.Duration
	now     func() time.Time

	mu        sync.Mutex
	cache     map[string]cfEntry
	inflight  map[string]*cfCall
	failures  int
	openUntil time.Time
	lastLog   time.Time
}

// NewCloudflare builds the production client (host pinned to rtc.live.cloudflare.com, TLS verified, no redirects, 5 s timeout).
// ttlSeconds is the lifetime of each minted credential.
func NewCloudflare(keyID, secret string, ttlSeconds int) *Cloudflare {
	return newCloudflare(cloudflareBase, keyID, secret, ttlSeconds, cfTimeout)
}

// newCloudflare is the test seam: tests point base at an httptest server. Production only calls it with cloudflareBase.
func newCloudflare(base, keyID, secret string, ttlSeconds int, timeout time.Duration) *Cloudflare {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	return &Cloudflare{
		base: base, keyID: keyID, secret: secret,
		ttl: time.Duration(ttlSeconds) * time.Second, timeout: timeout, now: time.Now,
		hc: &http.Client{
			Timeout:       timeout,
			Transport:     tr,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		cache: map[string]cfEntry{}, inflight: map[string]*cfCall{},
	}
}

// Credentials returns credentials for the user: from the per-user cache while fresh, else minted (concurrent calls for the same user
// share one upstream request). Any failure is ErrUnavailable.
func (c *Cloudflare) Credentials(ctx context.Context, userID string) (Creds, error) {
	now := c.now()
	c.mu.Lock()
	if e, ok := c.cache[userID]; ok && now.Before(e.useTill) {
		out := e.c
		out.TTL = int(e.expires.Sub(now) / time.Second)
		c.mu.Unlock()
		return out, nil
	}
	if call, ok := c.inflight[userID]; ok {
		c.mu.Unlock()
		select {
		case <-call.done:
			return call.c, call.err
		case <-ctx.Done():
			return Creds{}, ErrUnavailable
		}
	}
	if now.Before(c.openUntil) { // breaker open: fail fast, do not touch the upstream
		c.mu.Unlock()
		return Creds{}, ErrUnavailable
	}
	if c.failures >= cfBreakAfter { // half-open: this request is the single probe, everyone else waits another window
		c.openUntil = now.Add(cfBreakFor)
	}
	call := &cfCall{done: make(chan struct{})}
	c.inflight[userID] = call
	c.mu.Unlock()

	// The mint is shared with other waiters, so it must not die with this request's context alone.
	mctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), c.timeout)
	defer cancel()
	cr, reason := c.mint(mctx)

	c.mu.Lock()
	delete(c.inflight, userID)
	if reason != "" {
		c.failures++
		if c.failures >= cfBreakAfter {
			c.openUntil = c.now().Add(cfBreakFor)
		}
		if t := c.now(); t.Sub(c.lastLog) >= cfLogEvery {
			c.lastLog = t
			slog.Warn("turn: cloudflare credentials unavailable", "reason", reason, "consecutive_failures", c.failures)
		}
		call.err = ErrUnavailable
	} else {
		c.failures, c.openUntil = 0, time.Time{}
		call.c = cr
		c.store(userID, cr)
	}
	c.mu.Unlock()
	close(call.done)
	return call.c, call.err
}

// store caches a fresh credential (mu held). The cache is bounded: expired entries go first, then the oldest.
func (c *Cloudflare) store(userID string, cr Creds) {
	now := c.now()
	age := c.ttl / 2
	if age > cfMaxCacheAge {
		age = cfMaxCacheAge
	}
	if len(c.cache) >= cfMaxCacheItems {
		for k, e := range c.cache {
			if !now.Before(e.useTill) {
				delete(c.cache, k)
			}
		}
		for len(c.cache) >= cfMaxCacheItems {
			var oldest string
			var ot time.Time
			for k, e := range c.cache {
				if oldest == "" || e.mintedA.Before(ot) {
					oldest, ot = k, e.mintedA
				}
			}
			delete(c.cache, oldest)
		}
	}
	c.cache[userID] = cfEntry{c: cr, mintedA: now, expires: now.Add(time.Duration(cr.TTL) * time.Second), useTill: now.Add(age)}
}

type cfResponse struct {
	ICEServers []struct {
		URLs       []string `json:"urls"`
		Username   string   `json:"username"`
		Credential string   `json:"credential"`
	} `json:"iceServers"`
}

// mint performs one upstream call. The reason is a short redacted label ("" = success): a status code or a failure class,
// never the body, the key id, the secret or the error text of the transport (which contains the URL).
func (c *Cloudflare) mint(ctx context.Context) (Creds, string) {
	body, _ := json.Marshal(map[string]int{"ttl": int(c.ttl / time.Second)})
	u := c.base + "/v1/turn/keys/" + url.PathEscape(c.keyID) + "/credentials/generate-ice-servers"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body))
	if err != nil {
		return Creds{}, "request"
	}
	req.Header.Set("Authorization", "Bearer "+c.secret)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := c.hc.Do(req)
	if err != nil {
		var ne net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()) {
			return Creds{}, "timeout"
		}
		return Creds{}, "network"
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		return Creds{}, "status " + strconv.Itoa(resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxCFBody+1))
	if err != nil {
		return Creds{}, "read"
	}
	if len(raw) > maxCFBody {
		return Creds{}, "oversized"
	}
	var r cfResponse
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&r); err != nil {
		return Creds{}, "decode"
	}
	if _, err := dec.Token(); err != io.EOF { // exactly one JSON value
		return Creds{}, "decode"
	}
	for _, s := range r.ICEServers {
		if s.Username == "" && s.Credential == "" {
			continue // the STUN entry: the relay policy ignores it
		}
		if s.Username == "" || s.Credential == "" || len(s.Username) > 512 || len(s.Credential) > 512 {
			return Creds{}, "invalid"
		}
		urls := ladder(s.URLs)
		if len(urls) == 0 {
			return Creds{}, "invalid"
		}
		return Creds{Username: s.Username, Password: s.Credential, TTL: int(c.ttl / time.Second), URLs: urls, STUN: cloudflareStun(allURLs(r))}, ""
	}
	return Creds{}, "invalid"
}

type turnURL struct {
	raw       string
	scheme    string // turn | turns
	transport string // udp | tcp
	port      int
}

// cfHostOK pins relay hosts to Cloudflare: turn.cloudflare.com or a sub-domain of cloudflare.com (label boundary), never an IP literal.
func cfHostOK(h string) bool {
	h = strings.ToLower(h)
	if h != "turn.cloudflare.com" && !strings.HasSuffix(h, ".cloudflare.com") {
		return false
	}
	for _, r := range h {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' || r == '.') {
			return false
		}
	}
	return !strings.Contains(h, "..") && !strings.HasPrefix(h, ".")
}

// parseTurnURL accepts only scheme:host:port[?transport=udp|tcp] on a Cloudflare host and REBUILDS the URL from the parsed parts
// (every other query parameter is dropped). turns: is tcp only.
func parseTurnURL(s string) (turnURL, bool) {
	i := strings.IndexByte(s, ':')
	if i < 0 {
		return turnURL{}, false
	}
	t := turnURL{scheme: s[:i], transport: "udp"}
	if t.scheme == "turns" {
		t.transport = "tcp"
	} else if t.scheme != "turn" {
		return turnURL{}, false
	}
	rest := s[i+1:]
	if j := strings.IndexByte(rest, '?'); j >= 0 {
		q, err := url.ParseQuery(rest[j+1:])
		if err != nil {
			return turnURL{}, false
		}
		if v := q.Get("transport"); v == "udp" || v == "tcp" {
			t.transport = v
		} else if v != "" {
			return turnURL{}, false
		}
		rest = rest[:j]
	}
	if t.scheme == "turns" && t.transport != "tcp" {
		return turnURL{}, false
	}
	host, port, err := net.SplitHostPort(rest)
	if err != nil || strings.ContainsAny(rest, " \t\r\n/@[]") || !cfHostOK(host) || port == "" || len(port) > 5 {
		return turnURL{}, false
	}
	for _, r := range port {
		if r < '0' || r > '9' {
			return turnURL{}, false
		}
	}
	p, _ := strconv.Atoi(port)
	if p < 1 || p > 65535 {
		return turnURL{}, false
	}
	t.port = p
	t.raw = t.scheme + ":" + strings.ToLower(host) + ":" + port + "?transport=" + t.transport
	return t, true
}

// ladder picks at most 3 URLs in the order of ADR-006: turn UDP (3478 first), turns TLS (443 first: it passes strict Wi-Fi),
// turn TCP (3478 first). Other entries, STUN and malformed ones are dropped; a missing kind is skipped.
func ladder(in []string) []string {
	var udp, tls, tcp []turnURL
	for _, s := range in {
		t, ok := parseTurnURL(s)
		if !ok {
			continue
		}
		switch {
		case t.scheme == "turns":
			tls = append(tls, t)
		case t.transport == "udp":
			udp = append(udp, t)
		default:
			tcp = append(tcp, t)
		}
	}
	best := func(l []turnURL, prefer int) (turnURL, bool) {
		for _, t := range l {
			if t.port == prefer {
				return t, true
			}
		}
		if len(l) > 0 {
			return l[0], true
		}
		return turnURL{}, false
	}
	var out []string
	if t, ok := best(udp, 3478); ok {
		out = append(out, t.raw)
	}
	if t, ok := best(tls, 443); ok {
		out = append(out, t.raw)
	}
	if t, ok := best(tcp, 3478); ok {
		out = append(out, t.raw)
	}
	if len(out) > maxLadderURLs {
		out = out[:maxLadderURLs]
	}
	return out
}

// String never prints the key (a Cloudflare value may reach a log through %v by mistake).
func (c *Cloudflare) String() string { return fmt.Sprintf("cloudflare-turn(ttl=%s)", c.ttl) }

// GoString keeps %#v from dumping the struct (it holds the key).
func (c *Cloudflare) GoString() string { return c.String() }

func allURLs(r cfResponse) []string {
	var out []string
	for _, s := range r.ICEServers {
		out = append(out, s.URLs...)
	}
	return out
}

// cloudflareStunDefault is the documented public Cloudflare STUN address, used when the response has no valid STUN entry.
const cloudflareStunDefault = "stun:stun.cloudflare.com:3478"

// maxStun bounds the `stun` field of GET /api/turn.
const maxStun = 2

// parseStunURL accepts only stun:host:port / stuns:host:port on a Cloudflare host (same pinning as TURN) and REBUILDS the string
// (query parameters are rejected, not passed on).
func parseStunURL(s string) (string, int, bool) {
	i := strings.IndexByte(s, ':')
	if i < 0 || (s[:i] != "stun" && s[:i] != "stuns") || strings.ContainsAny(s, " \t\r\n/@[]?#%") {
		return "", 0, false
	}
	host, port, err := net.SplitHostPort(s[i+1:])
	if err != nil || !cfHostOK(host) || port == "" || len(port) > 5 {
		return "", 0, false
	}
	for _, r := range port {
		if r < '0' || r > '9' {
			return "", 0, false
		}
	}
	p, _ := strconv.Atoi(port)
	if p < 1 || p > 65535 {
		return "", 0, false
	}
	return s[:i] + ":" + strings.ToLower(host) + ":" + strconv.Itoa(p), p, true
}

// cloudflareStun picks at most 2 valid STUN addresses (udp-default port 3478 first); with none it returns the documented constant.
func cloudflareStun(in []string) []string {
	var pref, rest []string
	seen := map[string]bool{}
	for _, s := range in {
		u, p, ok := parseStunURL(s)
		if !ok || seen[u] {
			continue
		}
		seen[u] = true
		if p == 3478 && strings.HasPrefix(u, "stun:") {
			pref = append(pref, u)
		} else {
			rest = append(rest, u)
		}
	}
	out := append(pref, rest...)
	if len(out) == 0 {
		return []string{cloudflareStunDefault}
	}
	if len(out) > maxStun {
		out = out[:maxStun]
	}
	return out
}
