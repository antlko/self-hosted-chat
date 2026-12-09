package ws_test

import (
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
	"self-hosted-chat/internal/ws"
)

// F1: a session revoked between the upgrade and the first hello (DropUser cannot reach an unregistered socket) must be
// closed with 1008 on hello, and must not receive any state.
func TestRevokedBetweenUpgradeAndHelloIsClosed(t *testing.T) {
	e := newEnv(t, ws.Options{})
	_, us := group(t, e, 2) // the chat gives the revoked user state it must not receive
	a := e.dial(us[1])
	if err := e.st.SetDisabled(bg, us[1].UserID, true); err != nil {
		t.Fatal(err)
	}
	e.hub.DropUser(us[1].UserID) // what the admin endpoint does: the unregistered socket is untouched
	a.hello()
	m, err := a.recvWithin(3 * time.Second)
	if err == nil {
		t.Fatalf("got a frame instead of a close: %v", m)
	}
	if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("close status %v (%v)", websocket.CloseStatus(err), err)
	}
	storetest.Eventually(t, 2*time.Second, func() bool { return e.hub.Online(us[1].UserID) == 0 }, "unregistered after close")
}

// A revoked (deleted) session without disabling: same outcome.
func TestLoggedOutBetweenUpgradeAndHelloIsClosed(t *testing.T) {
	e := newEnv(t, ws.Options{})
	_, us := group(t, e, 2)
	a := e.dial(us[1])
	if _, err := e.st.Pool.Exec(bg, `DELETE FROM sessions`); err != nil {
		t.Fatal(err)
	}
	a.hello()
	if _, err := a.recvWithin(3 * time.Second); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("not closed with 1008: %v", err)
	}
}

// Normal flow is unchanged: a valid session gets its state, is registered once and keeps working.
func TestHelloWithValidSessionUnchanged(t *testing.T) {
	e := newEnv(t, ws.Options{HelloDeadline: time.Second})
	chat, us := group(t, e, 2)
	a := e.dial(us[0])
	a.hello()
	a.expect("chat_state")
	if e.hub.Online(us[0].UserID) != 1 {
		t.Fatalf("online=%d", e.hub.Online(us[0].UserID))
	}
	time.Sleep(1300 * time.Millisecond) // past the hello deadline: it was stopped by the hello
	a.send(chat, store.NewUUID(), envelope(100))
	a.expect("sent")
}

// F1: no hello in time -> closed with 1008; pings alone do not extend the deadline.
func TestNoHelloIsClosedAndPingsDoNotExtend(t *testing.T) {
	e := newEnv(t, ws.Options{HelloDeadline: 400 * time.Millisecond, IdleTimeout: 10 * time.Second})
	_, us := group(t, e, 2)
	a := e.dial(us[0])
	start := time.Now()
	for time.Since(start) < 300*time.Millisecond {
		a.write(map[string]any{"t": "ping"})
		a.expect("pong")
		time.Sleep(60 * time.Millisecond)
	}
	for {
		m, err := a.recvWithin(3 * time.Second)
		if err != nil {
			if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
				t.Fatalf("close status %v (%v)", websocket.CloseStatus(err), err)
			}
			break
		}
		if m["t"] != "pong" {
			t.Fatalf("unexpected %v", m)
		}
	}
	if d := time.Since(start); d < 380*time.Millisecond || d > 2*time.Second {
		t.Fatalf("closed after %v", d)
	}
}

// F5: many sockets that never say hello are all reaped.
func TestSilentSocketsAreReaped(t *testing.T) {
	e := newEnv(t, ws.Options{HelloDeadline: 300 * time.Millisecond, IdleTimeout: 10 * time.Second})
	_, us := group(t, e, 2)
	var cs []*client
	for i := 0; i < 40; i++ {
		cs = append(cs, e.dial(us[0]))
	}
	for i, c := range cs {
		if _, err := c.recvWithin(3 * time.Second); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
			t.Fatalf("socket %d not reaped: %v", i, err)
		}
	}
}

// call_seen: caps ["cs"] in hello marks the connection; the ack cancels the timer; malformed acks are ignored silently.
func TestCallSeenCapsAndAckOverWS(t *testing.T) {
	e := newEnv(t, ws.Options{})
	_, us := chatOf(t, e, "direct", 2)
	var offline []string
	var mu sync.Mutex
	e.hub.OnOffline = func(u string, _ []byte) { mu.Lock(); offline = append(offline, u); mu.Unlock() }
	e.hub.CallSeenWait = 300 * time.Millisecond
	a, b := e.dial(us[0]), e.dial(us[1])
	a.hello()
	b.write(map[string]any{"t": "hello", "cursors": [][]any{}, "caps": []string{"x-unknown", "cs"}})
	a.expect("chat_state")
	b.expect("chat_state")
	blob := envelope(100)
	// malformed acks first: no reply, no effect
	b.write(map[string]any{"t": "call_seen", "callId": "bad id\"{}"})
	b.write(map[string]any{"t": "call_seen", "callId": strings.Repeat("a", 65)})
	b.write(map[string]any{"t": "call_seen"})
	a.write(map[string]any{"t": "call", "toUser": us[1].UserID, "callId": "c-ack", "blob": blob})
	b.expect("call")
	b.write(map[string]any{"t": "call_seen", "callId": "c-ack"})
	a.write(map[string]any{"t": "call", "toUser": us[1].UserID, "callId": "c-noack", "blob": blob})
	b.expect("call")
	storetest.Eventually(t, 3*time.Second, func() bool { mu.Lock(); defer mu.Unlock(); return len(offline) == 1 }, "push for the unacked call only")
	time.Sleep(500 * time.Millisecond) // negative check: the acked call never fires
	mu.Lock()
	defer mu.Unlock()
	if len(offline) != 1 {
		t.Fatalf("offline=%v", offline)
	}
}
