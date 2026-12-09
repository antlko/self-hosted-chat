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
	return turn.Creds{Username: "cf-user", Password: "cf-pass", TTL: 3000, STUN: []string{"stun:stun.cloudflare.com:3478"}, URLs: []string{"turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"}}, nil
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
	if _, has := r.Body["direct"]; has || len(r.Body) != 5 {
		t.Fatalf("unexpected fields: %v", r.Body)
	}
	if u, _ := r.Body["urls"].([]any); len(u) != 2 || !strings.HasPrefix(u[0].(string), "turn:turn.cloudflare.com") {
		t.Fatalf("urls: %v", r.Body["urls"])
	}
	if st, _ := r.Body["stun"].([]any); len(st) != 1 || st[0] != "stun:stun.cloudflare.com:3478" {
		t.Fatalf("stun: %v", r.Body["stun"])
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

func TestTurnCoturnStunField(t *testing.T) {
	get := func(f func(c *api.Config)) map[string]any {
		e := newEnv(t, withSetup, f)
		r := e.do("GET", "/api/turn", nil, e.admin().token)
		if r.Status != 200 {
			t.Fatalf("%v", r)
		}
		return r.Body
	}
	// derived from the first udp turn: URL
	b := get(func(c *api.Config) {
		c.TurnSecret, c.TurnURLs = "s3cret", []string{"turns:t.example:443?transport=tcp", "turn:t.example:3478?transport=udp"}
	})
	if st, _ := b["stun"].([]any); len(st) != 1 || st[0] != "stun:t.example:3478" || len(b) != 5 {
		t.Fatalf("derived: %v", b)
	}
	// STUN_URLS win, capped to 2
	b = get(func(c *api.Config) {
		c.TurnSecret, c.TurnURLs = "s3cret", []string{"turn:t.example:3478"}
		c.StunURLs = []string{"stun:a.example:3478", "stun:b.example:3478", "stun:c.example:3478"}
	})
	if st, _ := b["stun"].([]any); len(st) != 2 || st[0] != "stun:a.example:3478" || st[1] != "stun:b.example:3478" {
		t.Fatalf("explicit: %v", b)
	}
	// no udp turn url: the field is omitted
	b = get(func(c *api.Config) {
		c.TurnSecret, c.TurnURLs = "s3cret", []string{"turns:t.example:443?transport=tcp"}
	})
	if _, has := b["stun"]; has {
		t.Fatalf("omitted expected: %v", b)
	}
}

func TestTurnStunOnlyModeUnchanged(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) { c.StunURLs = []string{"stun:a.example:3478"} })
	r := e.do("GET", "/api/turn", nil, e.admin().token)
	if _, has := r.Body["stun"]; has || r.Body["direct"] != true || len(r.Body) != 5 {
		t.Fatalf("%v", r.Body)
	}
}
