package api_test

import (
	"bufio"
	"fmt"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
)

// F6: a JSON body that stalls is cut off by the read deadline (400) instead of holding the connection forever.
func TestStalledJSONBodyIsCutOff(t *testing.T) {
	defer api.SetBodyReadTimeout(300 * time.Millisecond)()
	e := newEnv(t, withSetup)
	conn, err := net.Dial("tcp", strings.TrimPrefix(e.srv.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprintf(conn, "POST /api/auth/challenge HTTP/1.1\r\nHost: %s\r\nOrigin: %s\r\nContent-Type: application/json\r\nContent-Length: 200\r\n\r\n{\"deviceId\":", strings.TrimPrefix(e.srv.URL, "http://"), e.srv.URL)
	start := time.Now()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	r, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatalf("no response to a stalled body: %v", err)
	}
	if r.StatusCode != 400 {
		t.Fatalf("status %d", r.StatusCode)
	}
	if d := time.Since(start); d > 3*time.Second {
		t.Fatalf("cut off after %v", d)
	}
}

// A normal (and a slowly-but-within-the-deadline) body still works.
func TestJSONBodyWithinDeadlineStillWorks(t *testing.T) {
	defer api.SetBodyReadTimeout(2 * time.Second)()
	e := newEnv(t, withSetup)
	if r := e.do("POST", "/api/auth/challenge", map[string]any{"deviceId": store.NewUUID()}, ""); r.Status != 200 {
		t.Fatalf("%v", r)
	}
}

// post sends a challenge request with the given forwarding headers from the loopback peer (auto-trusted proxy).
func (e *env) challengeFrom(xff string) int {
	e.t.Helper()
	b := fmt.Sprintf(`{"deviceId":%q}`, store.NewUUID())
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/auth/challenge", strings.NewReader(b))
	req.Header.Set("Origin", e.srv.URL)
	if xff != "" {
		req.Header.Set("X-Forwarded-For", xff)
	}
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	r.Body.Close()
	return r.StatusCode
}

func authLimit(n int) func(*api.Config) {
	return func(c *api.Config) { c.Limits.Auth = ratelimit.New(n, time.Hour, n) }
}

// F3: IPv6 clients are bucketed by /64, so rotating the interface id does not yield fresh buckets; other /64s and IPv4 stay
// independent.
func TestIPv6RateLimitKeyedByPrefix(t *testing.T) {
	e := newEnv(t, withSetup, authLimit(3))
	for i := 0; i < 3; i++ {
		if s := e.challengeFrom(fmt.Sprintf("2001:db8:1:2::%x", i+1)); s != 200 {
			t.Fatalf("request %d: %d", i, s)
		}
	}
	if s := e.challengeFrom("2001:db8:1:2:aaaa:bbbb:cccc:dddd"); s != 429 {
		t.Fatalf("same /64, new interface id: %d (want 429)", s)
	}
	if s := e.challengeFrom("2001:db8:1:3::1"); s != 200 {
		t.Fatalf("different /64 shares the bucket: %d", s)
	}
	if s := e.challengeFrom("198.51.100.7"); s != 200 {
		t.Fatalf("ipv4: %d", s)
	}
}

// F3: a forwarding header that is not an IP must not become a rate-limit key: it falls back to the peer address, so
// rotating garbage values cannot mint fresh buckets.
func TestGarbageForwardedForFallsBackToPeer(t *testing.T) {
	e := newEnv(t, withSetup, authLimit(3))
	for i := 0; i < 3; i++ {
		if s := e.challengeFrom(fmt.Sprintf("junk-%d", i)); s != 200 {
			t.Fatalf("request %d: %d", i, s)
		}
	}
	if s := e.challengeFrom("junk-new"); s != 429 {
		t.Fatalf("garbage XFF got a fresh bucket: %d", s)
	}
}
