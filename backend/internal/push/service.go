package push

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"self-hosted-chat/internal/hub"
)

// Kind is the only thing a push reveals to the push service (and, encrypted, to the service worker).
type Kind string

const (
	KindMessage Kind = "m"
	KindCall    Kind = "c"
)

// Options configures the Service. Zero values pick the defaults from docs/PUSH.md.
type Options struct {
	Pool  *pgxpool.Pool
	Hub   *hub.Hub // online check: a user with a live connection never gets a push
	VAPID *VAPID
	// AllowPrivateTargets disables the SSRF guard (http allowed, loopback allowed). TEST ONLY; main wires it to
	// PUSH_TEST_ALLOW_PRIVATE_TARGETS, which no compose file sets.
	AllowPrivateTargets bool
	Resolver            Resolver
	Client              *http.Client
	Timeout             time.Duration // per push request (default 10 s)
	Workers             int           // dispatch workers (DB lookup + fan-out), default 16
	HostConcurrency     int           // concurrent requests per push-service host across all users (default 4)
	Coalesce            time.Duration // min gap per user for message pushes (default 60 s)
	CallFloor           time.Duration // min gap per user for call pushes (default 5 s); a second call must ring even right after a missed one
	MessageTTL          time.Duration // default 24 h
	CallTTL             time.Duration // default 45 s
	MaxFailures         int           // consecutive failures before the subscription is dropped (default 5)
	Now                 func() time.Time
}

// Service stores subscriptions and delivers wake-up pushes.
type Service struct {
	o        Options
	client   *http.Client
	jobs     chan job // messages
	callJobs chan job // calls: small priority queue, drained first
	hosts    map[string]*hostGate
	pending  atomic.Int64

	mu       sync.Mutex
	lastSent map[string]time.Time // userID|kind -> last attempt
	noSubs   map[string]time.Time // userID -> skip DB lookups until
	calls    map[string]time.Time // userID|callId -> first seen
	ringAt   map[string]time.Time // userID -> last call push (suppresses the generic message push of the call message)
}

// hostGate bounds in-flight and waiting requests towards one push-service host: a slow or tar-pitting endpoint can occupy only
// its own slots and never a worker or another host's capacity.
type hostGate struct {
	slots   chan struct{}
	waiting atomic.Int64
}

const maxWaitersPerHost = 64

// ringSuppress: a message that follows a call push by less than this adds no second push.
const ringSuppress = 5 * time.Second

type job struct {
	userID string
	kind   Kind
}

// New builds the Service and starts its workers (stopped by ctx).
func New(ctx context.Context, o Options) *Service {
	if o.Timeout == 0 {
		o.Timeout = 10 * time.Second
	}
	if o.Workers == 0 {
		o.Workers = 16
	}
	if o.HostConcurrency == 0 {
		o.HostConcurrency = 4
	}
	if o.Coalesce == 0 {
		o.Coalesce = 60 * time.Second
	}
	if o.CallFloor == 0 {
		o.CallFloor = 5 * time.Second
	}
	if o.MessageTTL == 0 {
		o.MessageTTL = 24 * time.Hour
	}
	if o.CallTTL == 0 {
		o.CallTTL = 45 * time.Second
	}
	if o.MaxFailures == 0 {
		o.MaxFailures = 5
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	s := &Service{o: o, client: o.Client, jobs: make(chan job, 1024), callJobs: make(chan job, 256), hosts: map[string]*hostGate{},
		lastSent: map[string]time.Time{}, noSubs: map[string]time.Time{}, calls: map[string]time.Time{}, ringAt: map[string]time.Time{}}
	if s.client == nil {
		s.client = newClient(o.AllowPrivateTargets, o.Timeout)
	}
	for i := 0; i < o.Workers; i++ {
		go func() {
			for {
				var j job
				select { // calls first
				case <-ctx.Done():
					return
				case j = <-s.callJobs:
				default:
					select {
					case <-ctx.Done():
						return
					case j = <-s.callJobs:
					case j = <-s.jobs:
					}
				}
				s.deliver(ctx, j)
				s.pending.Add(-1)
			}
		}()
	}
	return s
}

// PublicKey is the VAPID applicationServerKey (base64url).
func (s *Service) PublicKey() string { return s.o.VAPID.PublicKey() }

// HubHook is installed as hub.Hub.OnOffline: it sees every frame addressed to a user with no live connection and reacts only
// to stored messages ("msg") and the first call frame of a call id.
func (s *Service) HubHook(userID string, frame []byte) {
	// Cheap prefix test first: receipts, key distribution etc. are never parsed.
	if !bytes.HasPrefix(frame, []byte(`{"t":"msg"`)) && !bytes.HasPrefix(frame, []byte(`{"t":"call"`)) {
		return
	}
	var f struct {
		T      string `json:"t"`
		CallID string `json:"callId"`
	}
	if json.Unmarshal(frame, &f) != nil {
		return
	}
	switch f.T {
	case "msg":
		// The stored `call` chat message of a call arrives right after the ring frame; the server cannot tell kinds apart (E2EE),
		// so any message within ringSuppress of a call push is folded into it.
		s.mu.Lock()
		t, rang := s.ringAt[userID]
		s.mu.Unlock()
		if rang && s.o.Now().Sub(t) < ringSuppress {
			return
		}
		s.Notify(userID, KindMessage)
	case "call":
		// Every signalling frame (offer, ICE, hangup) arrives here: only the first frame of a call id may ring.
		now := s.o.Now()
		key := userID + "|" + f.CallID
		s.mu.Lock()
		_, seen := s.calls[key]
		if !seen {
			pruneAged(s.calls, now, 2*time.Minute, 8192) // on every insert: bounded by age and by a hard cap
			s.calls[key] = now
			pruneAged(s.ringAt, now, ringSuppress*4, 8192)
			s.ringAt[userID] = now
		}
		s.mu.Unlock()
		if !seen {
			s.Notify(userID, KindCall)
		}
	}
}

// gap is the minimum time between two pushes of one kind to one user. Messages are coalesced for a minute; calls only have a short
// floor (a flood guard): every new call id may ring, the per-callId dedupe in HubHook stops the frames of one call.
func (s *Service) gap(kind Kind) time.Duration {
	if kind == KindCall {
		return s.o.CallFloor
	}
	return s.o.Coalesce
}

// Notify queues a push for the user (non-blocking; dropped when the queue is full).
func (s *Service) Notify(userID string, kind Kind) {
	now := s.o.Now()
	s.mu.Lock()
	if t, ok := s.noSubs[userID]; ok && now.Before(t) {
		s.mu.Unlock()
		return
	}
	if t, ok := s.lastSent[userID+"|"+string(kind)]; ok && now.Sub(t) < s.gap(kind) {
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()
	s.pending.Add(1)
	q := s.jobs
	if kind == KindCall {
		q = s.callJobs
	}
	select {
	case q <- job{userID, kind}:
	default:
		s.pending.Add(-1)
		slog.Warn("push queue full, wake-up dropped", "kind", string(kind)) // never silent; no user data in the line
	}
}

// pruneAged removes entries older than maxAge, then arbitrary entries until at most limit remain.
func pruneAged(m map[string]time.Time, now time.Time, maxAge time.Duration, limit int) {
	for k, t := range m {
		if now.Sub(t) > maxAge {
			delete(m, k)
		}
	}
	for k := range m {
		if len(m) < limit {
			break
		}
		delete(m, k)
	}
}

// WaitIdle blocks until the queue is drained (used by tests and graceful shutdown).
func (s *Service) WaitIdle(timeout time.Duration) bool {
	end := time.Now().Add(timeout)
	for time.Now().Before(end) {
		if s.pending.Load() == 0 {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return false
}

// liveFor: the user has a connection that will show the event. For calls a connection silent for Hub.CallStale does not count.
func (s *Service) liveFor(kind Kind, userID string) bool {
	if kind == KindCall {
		return s.o.Hub.OnlineForCall(userID) > 0
	}
	return s.o.Hub.Online(userID) > 0
}

func (s *Service) deliver(ctx context.Context, j job) {
	now := s.o.Now()
	if s.o.Hub != nil && s.liveFor(j.kind, j.userID) {
		return // connected in the meantime
	}
	key := j.userID + "|" + string(j.kind)
	s.mu.Lock() // cheap check before touching the database
	if t, ok := s.lastSent[key]; ok && now.Sub(t) < s.gap(j.kind) {
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()
	subs, err := s.loadSubs(ctx, j.userID, now)
	if err != nil {
		slog.Error("push load", "err", err)
		return
	}
	if len(subs) == 0 {
		s.mu.Lock()
		s.noSubs[j.userID] = now.Add(15 * time.Second)
		if len(s.noSubs) > 4096 {
			for k, t := range s.noSubs {
				if now.After(t) {
					delete(s.noSubs, k)
				}
			}
		}
		s.mu.Unlock()
		return
	}
	s.mu.Lock() // claim the slot (re-check: two jobs for the same user may race here)
	if t, ok := s.lastSent[key]; ok && now.Sub(t) < s.gap(j.kind) {
		s.mu.Unlock()
		return
	}
	pruneAged(s.lastSent, now, s.o.Coalesce, 8192)
	s.lastSent[key] = now
	s.mu.Unlock()
	// Fan out without holding the worker: each request runs in its own goroutine behind its host's gate.
	for _, sub := range subs {
		s.pending.Add(1)
		go func() {
			defer s.pending.Add(-1)
			s.send(ctx, sub, j.kind, now)
		}()
	}
}

func (s *Service) gate(host string) *hostGate {
	s.mu.Lock()
	defer s.mu.Unlock()
	g := s.hosts[host]
	if g == nil {
		if len(s.hosts) > 4096 { // forget idle gates
			for h, x := range s.hosts {
				if len(x.slots) == 0 && x.waiting.Load() == 0 {
					delete(s.hosts, h)
				}
			}
		}
		g = &hostGate{slots: make(chan struct{}, s.o.HostConcurrency)}
		s.hosts[host] = g
	}
	return g
}

// acquire waits for a slot towards the endpoint's host; false = timed out or too many waiters (counted as a failure).
func (s *Service) acquire(ctx context.Context, endpoint string) (release func(), ok bool) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return nil, false
	}
	g := s.gate(u.Host)
	if g.waiting.Add(1) > maxWaitersPerHost {
		g.waiting.Add(-1)
		return nil, false
	}
	defer g.waiting.Add(-1)
	t := time.NewTimer(s.o.Timeout)
	defer t.Stop()
	select {
	case g.slots <- struct{}{}:
		return func() { <-g.slots }, true
	case <-t.C:
	case <-ctx.Done():
	}
	return nil, false
}

func (s *Service) invalidateNoSubs(userID string) {
	s.mu.Lock()
	delete(s.noSubs, userID)
	s.mu.Unlock()
}

type sendResult struct {
	status     int
	retryAfter time.Duration
	err        string // short code, never contains the endpoint
}

func (s *Service) send(ctx context.Context, sub Subscription, kind Kind, now time.Time) {
	res := s.post(ctx, sub, kind, now)
	switch {
	case res.err == "busy":
		slog.Warn("push host busy, wake-up skipped") // our own back-pressure, not the subscription's fault: no failure counted
	case res.err == "" && res.status >= 200 && res.status < 300:
		s.markOK(ctx, sub)
	case res.status == http.StatusNotFound || res.status == http.StatusGone:
		s.remove(ctx, sub)
	default:
		code := res.err
		if code == "" {
			code = "http_" + strconv.Itoa(res.status)
		}
		s.markFailed(ctx, sub, code, res.retryAfter, now)
	}
}

func (s *Service) post(ctx context.Context, sub Subscription, kind Kind, now time.Time) sendResult {
	release, ok := s.acquire(ctx, sub.Endpoint)
	if !ok {
		return sendResult{err: "busy"}
	}
	defer release()
	payload, _ := json.Marshal(map[string]string{"t": string(kind)})
	body, err := Encrypt(sub.P256dh, sub.Auth, payload)
	if err != nil {
		return sendResult{err: "bad_keys"}
	}
	authz, err := s.o.VAPID.Authorization(sub.Endpoint, now)
	if err != nil {
		return sendResult{err: "bad_endpoint"}
	}
	ttl, urgency := s.o.MessageTTL, "normal"
	if kind == KindCall {
		ttl, urgency = s.o.CallTTL, "high"
	}
	rctx, cancel := context.WithTimeout(ctx, s.o.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(rctx, http.MethodPost, sub.Endpoint, bytes.NewReader(body))
	if err != nil {
		return sendResult{err: "bad_endpoint"}
	}
	req.Header.Set("Authorization", authz)
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", strconv.Itoa(int(ttl.Seconds())))
	req.Header.Set("Urgency", urgency)
	// Push-service side collapse: a newer wake-up of the SAME topic replaces an undelivered one. Messages and calls use two
	// different per-user opaque HMAC topics so a message push can never replace an undelivered call push. The push operator
	// already sees Urgency/TTL, which differ for calls, so two topics add no kind information (docs/PUSH.md).
	topic := s.o.VAPID.Topic(sub.UserID)
	if kind == KindCall {
		topic = s.o.VAPID.CallTopic(sub.UserID)
	}
	req.Header.Set("Topic", topic)
	resp, err := s.client.Do(req)
	if err != nil {
		return sendResult{err: classify(err)}
	}
	defer resp.Body.Close()
	var ra time.Duration
	if v := resp.Header.Get("Retry-After"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			ra = time.Duration(n) * time.Second
		}
	}
	return sendResult{status: resp.StatusCode, retryAfter: ra}
}

// classify maps a transport error to a short code; url.Error text contains the endpoint and must not be kept.
func classify(err error) string {
	switch {
	case errors.Is(err, ErrBlockedTarget):
		return "blocked"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return "timeout"
	}
	var ue *url.Error
	if errors.As(err, &ue) {
		return "network"
	}
	return "network"
}

func backoff(failures int, retryAfter time.Duration) time.Duration {
	d := 30 * time.Second << min(failures, 10)
	if retryAfter > d {
		d = retryAfter
	}
	return min(d, 6*time.Hour)
}
