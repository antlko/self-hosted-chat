package hub

import (
	"fmt"
	"sync"
	"testing"
	"time"
)

// fakeClock is an injectable timer source: Advance runs every function whose deadline passed, no test sleeps.
type fakeClock struct {
	mu  sync.Mutex
	now time.Time
	ts  []*fakeTimer
}
type fakeTimer struct {
	at      time.Time
	f       func()
	stopped bool
	fired   bool
	c       *fakeClock
}

func (t *fakeTimer) Stop() bool {
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	was := !t.stopped && !t.fired
	t.stopped = true
	return was
}
func (c *fakeClock) after(d time.Duration, f func()) Stopper {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := &fakeTimer{at: c.now.Add(d), f: f, c: c}
	c.ts = append(c.ts, t)
	return t
}
func (c *fakeClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	var run []*fakeTimer
	for _, t := range c.ts {
		if !t.stopped && !t.fired && !t.at.After(c.now) {
			t.fired = true
			run = append(run, t)
		}
	}
	c.mu.Unlock()
	for _, t := range run {
		t.f()
	}
}

type seenRig struct {
	h       *Hub
	clk     *fakeClock
	offline []string
}

func newSeenRig() *seenRig {
	r := &seenRig{h: New(), clk: &fakeClock{now: time.Unix(1_000_000, 0)}}
	r.h.AfterFunc, r.h.Now = r.clk.after, r.clk.Now
	r.h.CallStale = 35 * time.Second
	r.h.OnOffline = func(u string, b []byte) { r.offline = append(r.offline, u+" "+string(b)) }
	return r
}

func callFrame(id string) []byte {
	return []byte(`{"t":"call","fromUser":"x","callId":"` + id + `","blob":"b"}`)
}

func csClient(u, d string) *Client {
	c := NewClient(u, d, 64, nil)
	c.SetCallSeen(true)
	return c
}

func TestCallSeenAckCancelsPush(t *testing.T) {
	r := newSeenRig()
	c := csClient("u1", "d1")
	r.h.Register(c)
	r.h.SendUser("u1", callFrame("c1"), nil)
	r.clk.Advance(time.Second)
	r.h.CallSeen("u1", "c1")
	r.h.SendUser("u1", callFrame("c1"), nil) // later frames of the same call neither restart nor re-arm
	r.clk.Advance(10 * time.Second)
	if len(r.offline) != 0 {
		t.Fatalf("ack received: no push expected, got %v", r.offline)
	}
}

func TestCallSeenMissingAckPushesAfterTwoSeconds(t *testing.T) {
	r := newSeenRig()
	c := csClient("u1", "d1")
	r.h.Register(c)
	r.h.SendUser("u1", callFrame("c1"), nil)
	r.h.SendUser("u1", callFrame("c1"), nil) // a second frame must not start a second timer
	r.clk.Advance(1900 * time.Millisecond)
	if len(r.offline) != 0 {
		t.Fatal("fired early")
	}
	r.clk.Advance(200 * time.Millisecond)
	if len(r.offline) != 1 {
		t.Fatalf("want exactly one push request at ~2 s, got %v", r.offline)
	}
	// the connection is still "fresh" (it pinged) yet must not veto this call's push
	c.Touch()
	if r.h.OnlineForCall("u1") != 0 {
		t.Fatal("an unacknowledged call must not be vetoed by a fresh-looking connection")
	}
	if r.h.Online("u1") != 1 {
		t.Fatal("message path unaffected")
	}
}

func TestCallSeenAckFromSecondConnectionCancels(t *testing.T) {
	r := newSeenRig()
	a, b := csClient("u1", "d1"), csClient("u1", "d2")
	r.h.Register(a)
	r.h.Register(b)
	r.h.SendUser("u1", callFrame("c1"), nil)
	r.h.CallSeen("u1", "c1") // the user's other device/tab answered
	r.clk.Advance(5 * time.Second)
	if len(r.offline) != 0 {
		t.Fatal(r.offline)
	}
}

func TestCallSeenAckOfAnotherUserDoesNotCancel(t *testing.T) {
	r := newSeenRig()
	r.h.Register(csClient("u1", "d1"))
	r.h.SendUser("u1", callFrame("c1"), nil)
	r.h.CallSeen("u2", "c1") // forged: u2 can only touch u2's own entries
	r.clk.Advance(3 * time.Second)
	if len(r.offline) != 1 {
		t.Fatal("a foreign ack must not cancel")
	}
}

func TestNonCSConnectionKeepsCallStaleBehaviour(t *testing.T) {
	r := newSeenRig()
	c := NewClient("u1", "d1", 8, nil) // old client: no caps
	r.h.Register(c)
	r.h.SendUser("u1", callFrame("c1"), nil)
	r.clk.Advance(10 * time.Second)
	if len(r.offline) != 0 || r.h.SeenEntries() != 0 {
		t.Fatalf("fresh non-cs socket: no push, no timer; got %v entries=%d", r.offline, r.h.SeenEntries())
	}
	c.TouchAt(time.Now().Add(-time.Minute))
	r.h.SendUser("u1", callFrame("c2"), nil)
	if len(r.offline) != 1 {
		t.Fatal("a silent non-cs socket must still push at once (CallStale)")
	}
	// a cs connection in the same user ignores CallStale: the ack decides
	r.h.Register(csClient("u1", "d2"))
	r.h.SendUser("u1", callFrame("c3"), nil)
	if len(r.offline) != 1 || r.h.SeenEntries() != 1 {
		t.Fatalf("cs user is timer driven: %v", r.offline)
	}
}

func TestCallSeenMapBoundedAndCleaned(t *testing.T) {
	r := newSeenRig()
	c := csClient("u1", "d1")
	r.h.Register(c)
	for i := 0; i < 100; i++ {
		r.h.SendUser("u1", callFrame(fmt.Sprintf("c%d", i)), nil)
	}
	if n := r.h.SeenEntries(); n > callSeenPerUser {
		t.Fatalf("per-user cap: %d", n)
	}
	// global cap
	for u := 0; u < callSeenMax/callSeenPerUser+50; u++ {
		for i := 0; i < callSeenPerUser; i++ {
			user := fmt.Sprintf("g%d", u)
			if i == 0 {
				r.h.Register(csClient(user, "d"))
			}
			r.h.SendUser(user, callFrame(fmt.Sprintf("x%d", i)), nil)
		}
	}
	if n := r.h.SeenEntries(); n > callSeenMax {
		t.Fatalf("global cap: %d", n)
	}
	// TTL: old entries are dropped on the next insert
	r.clk.Advance(callSeenTTL + time.Second)
	r.h.SendUser("u1", callFrame("fresh"), nil)
	if n := r.h.SeenEntries(); n != 1 {
		t.Fatalf("expired entries kept: %d", n)
	}
	// closing the last cs connection cleans the user's entries (and rings, nobody saw it)
	before := len(r.offline)
	r.h.Unregister(c)
	if n := r.h.SeenEntries(); n != 0 {
		t.Fatalf("entries after close: %d", n)
	}
	if len(r.offline) != before+1 {
		t.Fatalf("unacked call of a vanished connection must ring: %d", len(r.offline)-before)
	}
}

func TestCallSeenCloseOfOneOfTwoKeepsTimer(t *testing.T) {
	r := newSeenRig()
	a, b := csClient("u1", "d1"), csClient("u1", "d2")
	r.h.Register(a)
	r.h.Register(b)
	r.h.SendUser("u1", callFrame("c1"), nil)
	r.h.Unregister(a)
	if r.h.SeenEntries() != 1 || len(r.offline) != 0 {
		t.Fatal("another cs connection remains: timer stays")
	}
	r.h.CallSeen("u1", "c1")
	r.clk.Advance(3 * time.Second)
	if len(r.offline) != 0 {
		t.Fatal(r.offline)
	}
}

func TestCallSeenIgnoresBadInput(t *testing.T) {
	r := newSeenRig()
	r.h.Register(csClient("u1", "d1"))
	r.h.SendUser("u1", callFrame("c1"), nil)
	r.h.CallSeen("u1", "")
	r.h.CallSeen("u1", string(make([]byte, 500)))
	r.h.CallSeen("u1", "other")
	r.clk.Advance(3 * time.Second)
	if len(r.offline) != 1 {
		t.Fatal("garbage acks must not cancel")
	}
	r.h.SendUser("u1", []byte(`{"t":"call","callId":""}`), nil) // no id: nothing tracked
	r.h.SendUser("u1", []byte(`{"t":"call"`), nil)
}

// A contact flooding distinct callIds must not push the legitimate pending ring out silently: eviction fires its push.
func TestCallSeenFloodEvictionFiresPendingPush(t *testing.T) {
	r := newSeenRig()
	r.h.Register(csClient("u1", "d1"))
	r.h.SendUser("u1", callFrame("legit"), nil)
	for i := 0; i < callSeenPerUser+5; i++ {
		r.h.SendUser("u1", callFrame(fmt.Sprintf("flood%d", i)), nil)
	}
	found := false
	for _, o := range r.offline {
		if o == `u1 {"t":"call","callId":"legit"}` {
			found = true
		}
	}
	if !found {
		t.Fatalf("the evicted legitimate pending ring lost its push: %v", r.offline)
	}
	if n := r.h.SeenEntries(); n > callSeenPerUser {
		t.Fatal(n)
	}
	// a fired entry is evicted before a pending one
	r2 := newSeenRig()
	r2.h.Register(csClient("u1", "d1"))
	r2.h.SendUser("u1", callFrame("old"), nil)
	r2.clk.Advance(3 * time.Second) // fired
	n0 := len(r2.offline)
	for i := 0; i < callSeenPerUser; i++ {
		r2.h.SendUser("u1", callFrame(fmt.Sprintf("p%d", i)), nil)
	}
	if len(r2.offline) != n0 {
		t.Fatalf("a fired entry must go first without extra pushes: %v", r2.offline[n0:])
	}
}

// Memory: the stored frame is tiny and an acked entry is released at once.
func TestCallSeenReleasesEntriesAndKeepsSmallFrames(t *testing.T) {
	r := newSeenRig()
	r.h.Register(csClient("u1", "d1"))
	big := []byte(`{"t":"call","fromUser":"x","fromDevice":"y","callId":"c1","blob":"` + string(make([]byte, 40000)) + `"}`)
	for i := range big[60:] {
		big[60+i] = 'A'
	}
	r.h.SendUser("u1", big, nil)
	for _, e := range r.h.seen {
		if len(e.frame) > 100 {
			t.Fatalf("entry keeps %d bytes", len(e.frame))
		}
	}
	r.h.CallSeen("u1", "c1")
	if r.h.SeenEntries() != 0 {
		t.Fatal("acked entry not released on ack")
	}
	if r.h.AckedEntries() != 1 {
		t.Fatal("ack not remembered")
	}
	for i := 0; i < 100; i++ { // forged acks are capped per user
		r.h.CallSeen("u1", fmt.Sprintf("f%d", i))
	}
	if n := r.h.AckedEntries(); n > ackedPerUser {
		t.Fatalf("acked table: %d", n)
	}
	r.clk.Advance(ackedTTL + time.Second)
	r.h.CallSeen("u1", "z")
	if n := r.h.AckedEntries(); n != 1 {
		t.Fatalf("expired acked ids kept: %d", n)
	}
}

// Reconnect gap in an active call: frames of an already acknowledged call must not ring; a new call must.
func TestAckedCallDoesNotRingDuringReconnectGap(t *testing.T) {
	r := newSeenRig()
	c := csClient("u1", "d1")
	r.h.Register(c)
	r.h.SendUser("u1", callFrame("active"), nil)
	r.h.CallSeen("u1", "active")
	r.h.Unregister(c) // page reconnects: no connection for a moment
	r.h.SendUser("u1", callFrame("active"), nil)
	if len(r.offline) != 0 {
		t.Fatalf("phantom push for an answered call: %v", r.offline)
	}
	// the new socket (cs) also stays quiet for the same call, but another call rings after 2 s
	r.h.Register(csClient("u1", "d2"))
	r.h.SendUser("u1", callFrame("active"), nil)
	r.h.SendUser("u1", callFrame("new"), nil)
	r.clk.Advance(3 * time.Second)
	if len(r.offline) != 1 || r.offline[0] != `u1 {"t":"call","callId":"new"}` {
		t.Fatalf("new call must ring exactly once: %v", r.offline)
	}
	// no connection at all, new callId: immediate push
	r.h.Unregister(c)
	r2 := newSeenRig()
	r2.h.SendUser("u9", callFrame("n"), nil)
	if len(r2.offline) != 1 {
		t.Fatal("no connection and not acked: push")
	}
	// another user's ack of the same id does not suppress
	r2.h.CallSeen("u8", "m")
	r2.h.SendUser("u9", callFrame("m"), nil)
	if len(r2.offline) != 2 {
		t.Fatal("acks are per user")
	}
}
