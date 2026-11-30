package api_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/presence"
	"self-hosted-chat/internal/store"
)

func fastPresence(c *api.Config) {
	c.Presence = presence.New(c.Store, c.Hub, presence.Options{Debounce: 200 * time.Millisecond, Throttle: time.Hour, MinGap: 100 * time.Millisecond})
}

// directPair makes a direct chat of a (creator) and b (joiner) through the real invite flow.
func (e *env) directPair(a, b acct) string {
	e.t.Helper()
	return e.pairOf("direct", a, b)
}

func (e *env) pairOf(kind string, a, b acct) string {
	e.t.Helper()
	chat := e.do("POST", "/api/chats", map[string]any{"kind": kind}, a.token).Body["chatId"].(string)
	inv := newInviteID()
	if r := e.do("POST", "/api/invites", map[string]any{"id": inv, "chatId": chat}, a.token); r.Status != 201 {
		e.t.Fatalf("invite: %v", r)
	}
	if r := e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(make([]byte, 32))}, b.token); r.Status != 200 {
		e.t.Fatalf("join: %v", r)
	}
	return chat
}

func (e *env) peersOf(a acct) []map[string]any {
	e.t.Helper()
	r := e.do("GET", "/api/presence", nil, a.token)
	if r.Status != 200 {
		e.t.Fatalf("presence: %v", r)
	}
	out := []map[string]any{}
	for _, p := range r.Body["peers"].([]any) {
		out = append(out, p.(map[string]any))
	}
	return out
}

func (e *env) setShow(a acct, show bool) {
	e.t.Helper()
	if r := e.do("PUT", "/api/me/presence", map[string]any{"show": show}, a.token); r.Status != 204 {
		e.t.Fatalf("PUT presence: %v", r)
	}
}

func (w *wsc) presenceWithin(d time.Duration, pred func(map[string]any) bool) (map[string]any, bool) {
	deadline := time.After(d)
	for {
		select {
		case m, ok := <-w.ch:
			if !ok {
				return nil, false
			}
			if m["t"] == "presence" && pred(m) {
				return m, true
			}
		case <-deadline:
			return nil, false
		}
	}
}

type world struct {
	e              *env
	admin, a, b, c acct // a<->b direct; c stranger
	d, f           acct // d: group-only with a; f: direct with a, then left
	chatAB, chatAF string
}

func newWorld(t *testing.T) *world {
	e := newEnv(t, withSetup, fastPresence)
	w := &world{e: e, admin: e.admin()}
	mk := func() acct {
		x, r := e.registerViaInvite(w.admin)
		if r.Status != 201 {
			t.Fatalf("%v", r)
		}
		return x
	}
	w.a, w.b, w.c, w.d, w.f = mk(), mk(), mk(), mk(), mk()
	w.chatAB = e.directPair(w.a, w.b)
	e.pairOf("group", w.a, w.d)
	w.chatAF = e.directPair(w.a, w.f)
	return w
}

func TestPresenceVisibilityMatrix(t *testing.T) {
	w := newWorld(t)
	e := w.e
	// F leaves the direct chat: no longer a peer in either direction.
	if r := e.do("DELETE", "/api/chats/"+w.chatAF+"/members/me", nil, w.f.token); r.Status != 204 {
		t.Fatalf("leave: %v", r)
	}
	aw := e.wsDial(w.a)
	_ = aw
	// unauthenticated
	if r := e.do("GET", "/api/presence", nil, ""); r.Status != 401 {
		t.Fatalf("anon: %v", r)
	}
	// B (direct peer) sees A online.
	ps := e.peersOf(w.b)
	if len(ps) != 1 || ps[0]["userId"] != w.a.userID || ps[0]["online"] != true {
		t.Fatalf("b sees %v", ps)
	}
	// Everyone else sees nothing about A (and nothing at all): stranger, group co-member, left peer, admin.
	for name, who := range map[string]acct{"stranger": w.c, "group-only": w.d, "left": w.f, "admin": w.admin} {
		if ps := e.peersOf(who); len(ps) != 0 {
			t.Fatalf("%s sees %v", name, ps)
		}
	}
	// A sees only B (not D, F, C).
	ps = e.peersOf(w.a)
	if len(ps) != 1 || ps[0]["userId"] != w.b.userID {
		t.Fatalf("a sees %v", ps)
	}
	// Admin cannot read presence through the (admin) user list either: no such field.
	if r := e.do("GET", "/api/admin/users", nil, w.admin.token); strings.Contains(string(mustJSON(r.Body)), "last_seen_at") || strings.Contains(string(mustJSON(r.Body)), "lastSeenAt") {
		t.Fatalf("admin list leaks presence: %v", r.Body)
	}
}

func TestPresenceHidingIsReciprocalAndServerEnforced(t *testing.T) {
	w := newWorld(t)
	e := w.e
	bw := e.wsDial(w.b)
	_ = bw
	// B hides while A is still offline, so no frame about A can be in flight when B stops showing presence (a frame queued before the hide is legitimate).
	// B hides: B sees nothing about A, and A no longer sees B.
	e.setShow(w.b, false)
	if ps := e.peersOf(w.b); len(ps) != 0 {
		t.Fatalf("hiding user still receives presence: %v", ps)
	}
	for _, p := range e.peersOf(w.a) {
		if p["userId"] == w.b.userID {
			t.Fatalf("hidden user visible: %v", p)
		}
	}
	if r := e.do("GET", "/api/me", nil, w.b.token); r.Body["showPresence"] != false {
		t.Fatalf("me: %v", r.Body)
	}
	// Frames: a hiding viewer gets none when A comes online.
	aw := e.wsDial(w.a)
	w2 := e.wsDial(w.b)
	_ = w2
	aw.c.CloseNow()
	if m, ok := bw.presenceWithin(900*time.Millisecond, func(map[string]any) bool { return true }); ok {
		t.Fatalf("hiding viewer received %v", m)
	}
	// Showing again restores both directions.
	e.setShow(w.b, true)
	if ps := e.peersOf(w.a); len(ps) != 2 {
		t.Fatalf("after show a sees %v", ps) // B and F
	}
	if ps := e.peersOf(w.b); len(ps) != 1 || ps[0]["userId"] != w.a.userID {
		t.Fatalf("after show b sees %v", ps)
	}
	// Validation.
	if r := e.do("PUT", "/api/me/presence", map[string]any{}, w.b.token); r.Status != 400 {
		t.Fatalf("missing show: %v", r)
	}
	if r := e.call("PUT", "/api/me/presence", map[string]any{"show": false}, w.b.token, "https://evil.example"); r.Status != 403 {
		t.Fatalf("origin: %v", r)
	}
	if r := e.do("PUT", "/api/me/presence", map[string]any{"show": false}, ""); r.Status != 401 {
		t.Fatalf("anon: %v", r)
	}
}

func TestPresenceFramesOnlyReachAllowedPeers(t *testing.T) {
	w := newWorld(t)
	e := w.e
	if r := e.do("DELETE", "/api/chats/"+w.chatAF+"/members/me", nil, w.f.token); r.Status != 204 {
		t.Fatalf("leave: %v", r)
	}
	bw, cw, dw, fw, adw := e.wsDial(w.b), e.wsDial(w.c), e.wsDial(w.d), e.wsDial(w.f), e.wsDial(w.admin)
	aw := e.wsDial(w.a)
	m, ok := bw.presenceWithin(3*time.Second, func(m map[string]any) bool { return m["online"] == true })
	if !ok || m["userId"] != w.a.userID {
		t.Fatalf("peer did not get online frame: %v", m)
	}
	// The setting toggle is pushed too: hide -> online:false,lastSeenAt:null.
	e.setShow(w.a, false)
	m, ok = bw.presenceWithin(3*time.Second, func(m map[string]any) bool { return m["online"] == false })
	if !ok || m["lastSeenAt"] != nil || m["userId"] != w.a.userID {
		t.Fatalf("hide frame: %v %v", m, ok)
	}
	e.setShow(w.a, true)
	if m, ok = bw.presenceWithin(3*time.Second, func(m map[string]any) bool { return m["online"] == true }); !ok {
		t.Fatalf("show frame: %v", m)
	}
	// Offline after the debounce, with a minute-precision last seen.
	aw.c.CloseNow()
	m, ok = bw.presenceWithin(3*time.Second, func(m map[string]any) bool { return m["online"] == false })
	if !ok || m["lastSeenAt"] == nil {
		t.Fatalf("offline frame: %v", m)
	}
	ts, err := time.Parse(time.RFC3339, m["lastSeenAt"].(string))
	if err != nil || ts.Second() != 0 {
		t.Fatalf("last seen not minute precision: %v %v", m["lastSeenAt"], err)
	}
	for name, x := range map[string]*wsc{"stranger": cw, "group-only": dw, "left": fw, "admin": adw} {
		if m, ok := x.presenceWithin(300*time.Millisecond, func(map[string]any) bool { return true }); ok {
			t.Fatalf("%s received %v", name, m)
		}
	}
}

func TestPresenceDebounceAndFlapping(t *testing.T) {
	w := newWorld(t)
	e := w.e
	bw := e.wsDial(w.b)
	a1 := e.wsDial(w.a)
	if _, ok := bw.presenceWithin(3*time.Second, func(m map[string]any) bool { return m["online"] == true }); !ok {
		t.Fatal("no online frame")
	}
	// Quick reconnect (inside the 200 ms debounce): peers hear nothing.
	a1.c.CloseNow()
	time.Sleep(40 * time.Millisecond)
	a2 := e.wsDial(w.a)
	_ = a2
	if m, ok := bw.presenceWithin(700*time.Millisecond, func(map[string]any) bool { return true }); ok {
		t.Fatalf("flap leaked %v", m)
	}
	// A flapping client (many fast reconnects) produces a bounded number of frames.
	n := 0
	for i := 0; i < 8; i++ {
		x := e.wsDial(w.a)
		a2.c.CloseNow()
		a2 = x
		time.Sleep(30 * time.Millisecond)
	}
	for {
		if _, ok := bw.presenceWithin(700*time.Millisecond, func(map[string]any) bool { return true }); !ok {
			break
		}
		n++
	}
	if n > 2 {
		t.Fatalf("flapping produced %d frames", n)
	}
}

func TestLastSeenWriteThrottledAndOnClose(t *testing.T) {
	st := newEnv(t, withSetup).st
	_ = st
	e := newEnv(t, withSetup)
	adm := e.admin()
	svc := presence.New(e.st, e.hub, presence.Options{Throttle: time.Hour})
	read := func() (ts *time.Time) {
		_ = e.st.Pool.QueryRow(bg, `SELECT last_seen_at FROM devices WHERE id=$1`, adm.DeviceID).Scan(&ts)
		return
	}
	if read() != nil {
		t.Fatal("last_seen_at should start null")
	}
	svc.Activity(adm.DeviceID)
	first := read()
	if first == nil || first.Second() != 0 {
		t.Fatalf("minute precision expected: %v", first)
	}
	_, _ = e.st.Pool.Exec(bg, `UPDATE devices SET last_seen_at=NULL WHERE id=$1`, adm.DeviceID)
	svc.Activity(adm.DeviceID) // within the throttle window: no write
	if read() != nil {
		t.Fatal("write not throttled")
	}
	svc.Closed(adm.DeviceID) // close is never throttled
	if read() == nil {
		t.Fatal("close did not write")
	}
}

func TestShowPresenceDefaultsTrueAndMeExposesIt(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	if r := e.do("GET", "/api/me", nil, a.token); r.Body["showPresence"] != true {
		t.Fatalf("%v", r.Body)
	}
	if r := e.do("GET", "/api/presence", nil, a.token); r.Status != http.StatusOK || len(r.Body["peers"].([]any)) != 0 {
		t.Fatalf("%v", r)
	}
}

func mustJSON(v any) []byte { b, _ := jsonMarshal(v); return b }

var jsonMarshal = json.Marshal
