package api_test

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/turn"
)

type fakeMinter struct {
	calls atomic.Int32
	users []string
	err   error
}

func (f *fakeMinter) Credentials(_ context.Context, userID string) (turn.Creds, error) {
	f.calls.Add(1)
	f.users = append(f.users, userID)
	if f.err != nil {
		return turn.Creds{}, f.err
	}
	return turn.Creds{Username: "cf-user", Password: "cf-pass", TTL: 3000, URLs: []string{"turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"}}, nil
}

func TestTurnCloudflareProvider(t *testing.T) {
	m := &fakeMinter{}
	// Cloudflare wins over TURN_SECRET and STUN_URLS (precedence), and the response is the flat relay shape with no direct flag.
	e := newEnv(t, withSetup, func(c *api.Config) {
		c.Cloudflare = m
		c.TurnSecret, c.TurnURLs, c.StunURLs = "s3cret", []string{"turn:example.com:3478"}, []string{"stun:stun.example.com:3478"}
	})
	r := e.do("GET", "/api/turn", nil, e.admin().token)
	if r.Status != 200 || r.Body["username"] != "cf-user" || r.Body["password"] != "cf-pass" || r.Body["ttl"].(float64) != 3000 {
		t.Fatalf("%v", r)
	}
	if _, has := r.Body["direct"]; has || len(r.Body) != 4 {
		t.Fatalf("unexpected fields: %v", r.Body)
	}
	if u, _ := r.Body["urls"].([]any); len(u) != 2 || !strings.HasPrefix(u[0].(string), "turn:turn.cloudflare.com") {
		t.Fatalf("urls: %v", r.Body["urls"])
	}
	// requires auth: the provider is never called for anonymous requests
	n := m.calls.Load()
	if r := e.do("GET", "/api/turn", nil, ""); r.Status != 401 || m.calls.Load() != n {
		t.Fatalf("unauth: %v calls=%d", r, m.calls.Load())
	}
	// the provider gets the user id (cache key), never anything from the request
	if len(m.users) != 1 || m.users[0] == "" {
		t.Fatalf("users: %v", m.users)
	}
}

func TestTurnCloudflareUnavailableIs503WithoutDetail(t *testing.T) {
	m := &fakeMinter{err: turn.ErrUnavailable}
	e := newEnv(t, withSetup, func(c *api.Config) { c.Cloudflare = m })
	r := e.do("GET", "/api/turn", nil, e.admin().token)
	if r.Status != 503 || r.Body["error"] != "turn_unavailable" || len(r.Body) != 1 {
		t.Fatalf("%v", r)
	}
}
