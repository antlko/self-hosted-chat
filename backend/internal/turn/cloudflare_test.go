package turn

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const testSecret = "SECRETSECRETSECRET-do-not-leak"

const okBody = `{"iceServers":[{"urls":["stun:stun.cloudflare.com:3478","stun:stun.cloudflare.com:443"]},
{"urls":["turn:turn.cloudflare.com:3478?transport=udp","turn:turn.cloudflare.com:3478?transport=tcp","turns:turn.cloudflare.com:5349?transport=tcp",
"turn:turn.cloudflare.com:443?transport=udp","turn:turn.cloudflare.com:80?transport=tcp","turns:turn.cloudflare.com:443?transport=tcp"],
"username":"user-1","credential":"pass-1"}]}`

type fakeCF struct {
	srv    *httptest.Server
	hits   atomic.Int32
	status int
	body   string
	delay  time.Duration
	gotReq struct {
		sync.Mutex
		path, auth, ctype, body string
	}
}

func newFake(t *testing.T, status int, body string) *fakeCF {
	f := &fakeCF{status: status, body: body}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.hits.Add(1)
		b, _ := io.ReadAll(r.Body)
		f.gotReq.Lock()
		f.gotReq.path, f.gotReq.auth, f.gotReq.ctype, f.gotReq.body = r.Method+" "+r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("Content-Type"), string(b)
		f.gotReq.Unlock()
		time.Sleep(f.delay)
		w.WriteHeader(f.status)
		_, _ = io.WriteString(w, f.body)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeCF) client(ttl int) *Cloudflare {
	return newCloudflare(f.srv.URL, "key123456", testSecret, ttl, 300*time.Millisecond)
}

func captureLog(t *testing.T) *bytes.Buffer {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return &buf
}

func TestCloudflareMintsAndMapsToLadder(t *testing.T) {
	f := newFake(t, 201, okBody)
	c := f.client(3600)
	cr, err := c.Credentials(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	if cr.Username != "user-1" || cr.Password != "pass-1" || cr.TTL != 3600 {
		t.Fatalf("%+v", cr)
	}
	want := "turn:turn.cloudflare.com:3478?transport=udp|turns:turn.cloudflare.com:443?transport=tcp|turn:turn.cloudflare.com:3478?transport=tcp"
	if strings.Join(cr.URLs, "|") != want {
		t.Fatalf("ladder: %v", cr.URLs)
	}
	f.gotReq.Lock()
	defer f.gotReq.Unlock()
	if f.gotReq.path != "POST /v1/turn/keys/key123456/credentials/generate-ice-servers" || f.gotReq.auth != "Bearer "+testSecret ||
		f.gotReq.ctype != "application/json" || strings.TrimSpace(f.gotReq.body) != `{"ttl":3600}` {
		t.Fatalf("request: %q %q %q %q", f.gotReq.path, f.gotReq.auth, f.gotReq.ctype, f.gotReq.body)
	}
}

func TestLadderSelection(t *testing.T) {
	const h = "turn.cloudflare.com"
	cases := map[string]struct{ in, want []string }{
		"no 443": {
			[]string{"turn:" + h + ":3478?transport=udp", "turns:" + h + ":5349?transport=tcp", "turn:" + h + ":3478?transport=tcp", "turn:" + h + ":80?transport=tcp"},
			[]string{"turn:" + h + ":3478?transport=udp", "turns:" + h + ":5349?transport=tcp", "turn:" + h + ":3478?transport=tcp"},
		},
		"five urls": {
			[]string{"turn:" + h + ":443?transport=udp", "turn:" + h + ":3478?transport=udp", "turns:" + h + ":5349?transport=tcp", "turns:" + h + ":443?transport=tcp", "turn:" + h + ":80?transport=tcp", "turn:" + h + ":3478?transport=tcp"},
			[]string{"turn:" + h + ":3478?transport=udp", "turns:" + h + ":443?transport=tcp", "turn:" + h + ":3478?transport=tcp"},
		},
		"only tls":               {[]string{"turns:" + h + ":443?transport=tcp"}, []string{"turns:" + h + ":443?transport=tcp"}},
		"udp 443 only (no 3478)": {[]string{"turn:" + h + ":443?transport=udp", "turn:" + h + ":80?transport=tcp"}, []string{"turn:" + h + ":443?transport=udp", "turn:" + h + ":80?transport=tcp"}},
		"stun and junk dropped": {
			[]string{"stun:" + h + ":3478", "http://" + h + "/", "turn:" + h + ":99999?transport=udp", "turn:" + h + ":3478?transport=sctp", "turn:u@" + h + ":3478", "turn:" + h + ":3478?transport=udp"},
			[]string{"turn:" + h + ":3478?transport=udp"},
		},
		"extra params dropped, default transport": {
			[]string{"turn:" + h + ":3478?transport=udp&x=1&user=a", "turns:" + h + ":443"},
			[]string{"turn:" + h + ":3478?transport=udp", "turns:" + h + ":443?transport=tcp"},
		},
		"sub-domain ok": {[]string{"turn:eu.cloudflare.com:3478"}, []string{"turn:eu.cloudflare.com:3478?transport=udp"}},
	}
	for name, c := range cases {
		if got := ladder(c.in); strings.Join(got, "|") != strings.Join(c.want, "|") {
			t.Errorf("%s: got %v want %v", name, got, c.want)
		}
	}
	for _, bad := range []string{
		"turn:evil.example:3478", "turn:turn.cloudflare.com.evil.io:3478", "turn:evilcloudflare.com:3478", "turn:1.2.3.4:3478", "turn:[::1]:3478",
		"turn:[2001:db8::1]:3478?transport=udp", "turns:" + h + ":443?transport=udp", "turn:" + h + ":+443", "turn:" + h + ":", "turn:" + h,
		"turn:" + h + ":0", "turn:" + h + ":070000", "turn:u:p@" + h + ":3478", "turn:.cloudflare.com:3478",
	} {
		if got := ladder([]string{bad}); len(got) != 0 {
			t.Errorf("%q must be rejected, got %v", bad, got)
		}
	}
	if len(ladder([]string{"stun:" + h + ":1"})) != 0 {
		t.Error("stun only must give nothing")
	}
}

func TestCloudflareOnlyForeignUrlsIs503(t *testing.T) {
	logs := captureLog(t)
	f := newFake(t, 201, `{"iceServers":[{"urls":["turn:evil.example:3478","turn:1.2.3.4:3478?transport=udp"],"username":"u","credential":"p"}]}`)
	if _, err := f.client(3600).Credentials(context.Background(), "u"); err != ErrUnavailable || !strings.Contains(logs.String(), "invalid") {
		t.Fatalf("err=%v", err)
	}
}

func TestCloudflareBreakerSingleProbe(t *testing.T) {
	f := newFake(t, 500, "x")
	c := f.client(3600)
	now := time.Unix(1_700_000_000, 0)
	c.now = func() time.Time { return now }
	for i := 0; i < cfBreakAfter; i++ {
		_, _ = c.Credentials(context.Background(), "f"+string(rune('a'+i)))
	}
	now = now.Add(cfBreakFor + time.Second)
	f.delay = 100 * time.Millisecond
	var wg sync.WaitGroup
	before := f.hits.Load()
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, _ = c.Credentials(context.Background(), "p"+string(rune('a'+i)))
		}(i)
	}
	wg.Wait()
	if n := f.hits.Load() - before; n != 1 {
		t.Fatalf("half-open must allow one probe, upstream hits = %d", n)
	}
}

func TestCloudflareCancelledWaiterDoesNotPoisonOthers(t *testing.T) {
	f := newFake(t, 201, okBody)
	f.delay = 150 * time.Millisecond
	c := f.client(3600)
	c.timeout = time.Second
	leaderErr := make(chan error, 1)
	go func() { _, err := c.Credentials(context.Background(), "same"); leaderErr <- err }()
	for i := 0; i < 100 && f.hits.Load() == 0; i++ {
		time.Sleep(5 * time.Millisecond)
	}
	ctx, cancel := context.WithCancel(context.Background())
	waiterErr := make(chan error, 1)
	go func() { _, err := c.Credentials(ctx, "same"); waiterErr <- err }()
	time.Sleep(20 * time.Millisecond)
	cancel()
	select {
	case err := <-waiterErr:
		if err != ErrUnavailable {
			t.Fatalf("cancelled waiter: %v", err)
		}
	case <-time.After(100 * time.Millisecond):
		t.Fatal("cancelled waiter must return early")
	}
	if err := <-leaderErr; err != nil {
		t.Fatalf("leader poisoned: %v", err)
	}
	if cr, err := c.Credentials(context.Background(), "same"); err != nil || cr.Username != "user-1" || f.hits.Load() != 1 {
		t.Fatalf("later request must hit the cache: %v hits=%d", err, f.hits.Load())
	}
}

func TestCloudflareCachePerUserAndTTL(t *testing.T) {
	f := newFake(t, 201, okBody)
	c := f.client(3600)
	now := time.Unix(1_700_000_000, 0)
	c.now = func() time.Time { return now }
	ctx := context.Background()
	if _, err := c.Credentials(ctx, "a"); err != nil {
		t.Fatal(err)
	}
	now = now.Add(9 * time.Minute) // inside min(ttl/2, 10 min) = 10 min
	cr, _ := c.Credentials(ctx, "a")
	if f.hits.Load() != 1 || cr.TTL != 3600-540 {
		t.Fatalf("hits=%d ttl=%d (cache must serve with the remaining lifetime)", f.hits.Load(), cr.TTL)
	}
	if _, err := c.Credentials(ctx, "b"); err != nil || f.hits.Load() != 2 { // another user never shares a credential
		t.Fatalf("per-user: hits=%d err=%v", f.hits.Load(), err)
	}
	now = now.Add(2 * time.Minute) // past 10 min for a
	if _, err := c.Credentials(ctx, "a"); err != nil || f.hits.Load() != 3 {
		t.Fatalf("expiry of cache: hits=%d", f.hits.Load())
	}
	// short ttl: cache for ttl/2 only
	c2 := f.client(300)
	c2.now = func() time.Time { return now }
	_, _ = c2.Credentials(ctx, "a")
	h := f.hits.Load()
	now = now.Add(151 * time.Second)
	_, _ = c2.Credentials(ctx, "a")
	if f.hits.Load() != h+1 {
		t.Fatal("ttl 300 must be cached for 150 s only")
	}
}

func TestCloudflareCacheBounded(t *testing.T) {
	f := newFake(t, 201, okBody)
	c := f.client(3600)
	for i := 0; i < cfMaxCacheItems+50; i++ {
		if _, err := c.Credentials(context.Background(), "u"+string(rune('a'+i%26))+strings.Repeat("x", i/26)); err != nil {
			t.Fatal(err)
		}
	}
	if len(c.cache) > cfMaxCacheItems {
		t.Fatalf("cache grew to %d", len(c.cache))
	}
}

func TestCloudflareCoalescesConcurrentMints(t *testing.T) {
	f := newFake(t, 201, okBody)
	f.delay = 100 * time.Millisecond
	c := f.client(3600)
	c.timeout = time.Second
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := c.Credentials(context.Background(), "same"); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if f.hits.Load() != 1 {
		t.Fatalf("upstream hits = %d, want 1", f.hits.Load())
	}
}

func TestCloudflareFailuresAre503Style(t *testing.T) {
	big := `{"iceServers":[],"pad":"` + strings.Repeat("x", maxCFBody) + `"}`
	cases := map[string]struct {
		status int
		body   string
		delay  time.Duration
		reason string
	}{
		"401":        {401, `{"error":"` + testSecret + ` upstream detail"}`, 0, "status 401"},
		"429":        {429, `slow down`, 0, "status 429"},
		"500":        {500, `boom`, 0, "status 500"},
		"timeout":    {201, okBody, time.Second, "timeout"},
		"oversized":  {201, big, 0, "oversized"},
		"bad json":   {201, `{"iceServers":`, 0, "decode"},
		"trailing":   {201, okBody + `{}`, 0, "decode"},
		"not json":   {201, `<html>`, 0, "decode"},
		"no creds":   {201, `{"iceServers":[{"urls":["turn:h:3478"],"username":"u"}]}`, 0, "invalid"},
		"no turn":    {201, `{"iceServers":[{"urls":["stun:h:3478"]}]}`, 0, "invalid"},
		"bad scheme": {201, `{"iceServers":[{"urls":["http://h/"],"username":"u","credential":"p"}]}`, 0, "invalid"},
		"empty":      {201, `{}`, 0, "invalid"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			logs := captureLog(t)
			f := newFake(t, tc.status, tc.body)
			f.delay = tc.delay
			c := f.client(3600)
			cr, err := c.Credentials(context.Background(), "u")
			if err != ErrUnavailable || cr.Username != "" {
				t.Fatalf("got %+v, %v", cr, err)
			}
			if err.Error() == "" || strings.Contains(err.Error(), testSecret) {
				t.Fatal("error text")
			}
			out := logs.String()
			if !strings.Contains(out, `reason="`+tc.reason+`"`) && !strings.Contains(out, "reason="+tc.reason) {
				t.Fatalf("log %q lacks reason %q", out, tc.reason)
			}
			for _, bad := range []string{testSecret, "key123456", "upstream detail", "slow down", "boom", "Bearer"} {
				if strings.Contains(out, bad) {
					t.Fatalf("log leaks %q: %s", bad, out)
				}
			}
			if _, cached := c.cache["u"]; cached {
				t.Fatal("a failure must not be cached")
			}
		})
	}
}

func TestCloudflareRedirectNotFollowed(t *testing.T) {
	var hit atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hit.Add(1) }))
	defer other.Close()
	f := newFake(t, 307, "")
	f.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, other.URL, 307) })
	if _, err := f.client(3600).Credentials(context.Background(), "u"); err != ErrUnavailable || hit.Load() != 0 {
		t.Fatalf("err=%v followed=%d", err, hit.Load())
	}
}

func TestCloudflareCircuitBreaker(t *testing.T) {
	logs := captureLog(t)
	f := newFake(t, 500, "x")
	c := f.client(3600)
	now := time.Unix(1_700_000_000, 0)
	c.now = func() time.Time { return now }
	for i := 0; i < cfBreakAfter; i++ {
		_, _ = c.Credentials(context.Background(), "u"+string(rune('a'+i)))
	}
	hits := f.hits.Load()
	if hits != cfBreakAfter {
		t.Fatalf("hits %d", hits)
	}
	if _, err := c.Credentials(context.Background(), "z"); err != ErrUnavailable || f.hits.Load() != hits {
		t.Fatal("breaker open: must fail fast without calling upstream")
	}
	if n := strings.Count(logs.String(), "unavailable"); n != 1 {
		t.Fatalf("log lines %d, want 1 (rate limited)", n)
	}
	now = now.Add(cfBreakFor + time.Second)
	f.status, f.body = 201, okBody
	if _, err := c.Credentials(context.Background(), "z"); err != nil || f.hits.Load() != hits+1 {
		t.Fatalf("after the back-off the upstream is tried again: %v", err)
	}
	// success resets the counter: one more failure must not reopen the breaker at once
	f.status = 500
	_, _ = c.Credentials(context.Background(), "q")
	if _, err := c.Credentials(context.Background(), "r"); err != ErrUnavailable || f.hits.Load() != hits+3 {
		t.Fatalf("hits %d", f.hits.Load())
	}
}

func TestCloudflareStringHasNoSecret(t *testing.T) {
	c := NewCloudflare("key123456", testSecret, 3600)
	for _, s := range []string{c.String(), fmtAny(c)} {
		if strings.Contains(s, testSecret) || strings.Contains(s, "key123456") {
			t.Fatalf("leak: %s", s)
		}
	}
}

func fmtAny(v any) string {
	var b bytes.Buffer
	slog.New(slog.NewTextHandler(&b, nil)).Info("x", "v", v)
	return b.String() + sprint(v)
}
func sprint(v any) string { return fmt.Sprintf("%v %+v %#v", v, v, v) }

func TestCloudflareStunMappingAndPinning(t *testing.T) {
	c := func(in ...string) string { return strings.Join(cloudflareStun(in), "|") }
	// prefers udp-default 3478, at most 2, rebuilt lower-case
	if got := c("stun:stun.cloudflare.com:443", "stun:STUN.cloudflare.com:3478", "stun:other.cloudflare.com:3478"); got != "stun:stun.cloudflare.com:3478|stun:other.cloudflare.com:3478" {
		t.Fatalf("%s", got)
	}
	// rejects: foreign host, suffix without label boundary, IP literal, userinfo, query, bad port, turn: scheme
	const def = "stun:stun.cloudflare.com:3478"
	for _, bad := range []string{
		"stun:evil.example:3478", "stun:evilcloudflare.com:3478", "stun:stun.cloudflare.com.evil.example:3478",
		"stun:1.2.3.4:3478", "stun:[::1]:3478", "stun:user@stun.cloudflare.com:3478", "stun:stun.cloudflare.com:3478?transport=udp",
		"stun:stun.cloudflare.com:0", "stun:stun.cloudflare.com:70000", "stun:stun.cloudflare.com:34a8", "stun:stun.cloudflare.com", "turn:turn.cloudflare.com:3478",
	} {
		if got := c(bad); got != def { // nothing valid: the documented constant
			t.Errorf("%q accepted: %s", bad, got)
		}
	}
	if got := c("stun:evil.example:1", "stun:stun.cloudflare.com:443"); got != "stun:stun.cloudflare.com:443" {
		t.Fatalf("valid entry must survive an invalid one: %s", got)
	}
	if got := c(); got != def {
		t.Fatalf("empty: %s", got)
	}
}

func TestCloudflareCredsCarryStun(t *testing.T) {
	cr, err := newFake(t, 201, okBody).client(3600).Credentials(context.Background(), "u1")
	if err != nil || strings.Join(cr.STUN, "|") != "stun:stun.cloudflare.com:3478|stun:stun.cloudflare.com:443" {
		t.Fatalf("%v %v", cr.STUN, err)
	}
	// response without a STUN entry: constant fallback, cached with the credential
	body := `{"iceServers":[{"urls":["turn:turn.cloudflare.com:3478?transport=udp"],"username":"u","credential":"p"}]}`
	f := newFake(t, 201, body)
	c := f.client(3600)
	for i := 0; i < 2; i++ {
		cr, err = c.Credentials(context.Background(), "u1")
		if err != nil || strings.Join(cr.STUN, "|") != "stun:stun.cloudflare.com:3478" {
			t.Fatalf("%v %v", cr.STUN, err)
		}
	}
	if f.hits.Load() != 1 {
		t.Fatalf("hits %d", f.hits.Load())
	}
}
