package hub

import (
	"context"
	"testing"
	"time"
)

func TestSlowClientDroppedWithoutBlockingOthers(t *testing.T) {
	h := New()
	slow := NewClient("u1", "d1", 2, nil)
	fast := NewClient("u2", "d2", 1000, nil)
	h.Register(slow)
	h.Register(fast)
	got := make(chan int, 1)
	go func() {
		n := 0
		for range fast.Out() {
			if n++; n == 100 {
				got <- n
				return
			}
		}
	}()
	start := time.Now()
	for i := 0; i < 100; i++ {
		h.SendUser("u1", []byte("x"), nil) // nobody drains slow: its queue fills and it is dropped
		if h.SendUser("u2", []byte("y"), nil) != 1 {
			t.Fatal("healthy client refused a frame")
		}
	}
	select {
	case <-got:
	case <-time.After(5 * time.Second):
		t.Fatal("fast consumer starved")
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("senders were blocked")
	}
	select {
	case <-slow.Done():
	default:
		t.Fatal("slow client not dropped")
	}
	if slow.Send([]byte("z")) {
		t.Fatal("closed client accepted frame")
	}
}

func TestSendNeverBlocksAndWaitBlocksUntilSpace(t *testing.T) {
	c := NewClient("u", "d", 1, nil)
	if !c.Send([]byte("1")) {
		t.Fatal()
	}
	done := make(chan bool)
	go func() { done <- c.Send([]byte("2")) }() // full: must return immediately (and close)
	select {
	case ok := <-done:
		if ok {
			t.Fatal("overflow accepted")
		}
	case <-time.After(time.Second):
		t.Fatal("Send blocked")
	}
	w := NewClient("u", "d", 1, nil)
	w.Send([]byte("1"))
	res := make(chan bool)
	go func() { res <- w.Wait(context.Background(), []byte("2")) }()
	select {
	case <-res:
		t.Fatal("Wait returned while full")
	case <-time.After(100 * time.Millisecond):
	}
	<-w.Out()
	if !<-res {
		t.Fatal("Wait failed after space freed")
	}
}

func TestDropUserAndDeviceTargeting(t *testing.T) {
	h := New()
	closed := 0
	a := NewClient("u", "d1", 4, func() { closed++ })
	b := NewClient("u", "d2", 4, nil)
	h.Register(a)
	h.Register(b)
	if n := h.SendDevice("u", "d2", []byte("x")); n != 1 || len(a.Out()) != 0 {
		t.Fatal("device targeting")
	}
	if n := h.SendUser("u", []byte("y"), a); n != 1 {
		t.Fatal("except")
	}
	h.DropUser("u")
	if closed != 1 {
		t.Fatal("onClose")
	}
	h.Unregister(a)
	h.Unregister(b)
	if h.Online("u") != 0 {
		t.Fatal("unregister")
	}
}

func TestOnOfflineOnlyWhenUserHasNoConnection(t *testing.T) {
	h := New()
	var got []string
	h.OnOffline = func(u string, b []byte) { got = append(got, u+":"+string(b)) }
	h.SendUser("nobody", []byte("a"), nil)
	c := NewClient("u1", "d1", 4, nil)
	h.Register(c)
	h.SendUser("u1", []byte("b"), nil)
	h.SendUser("u1", []byte("c"), c) // the only connection is the excluded sender: still online
	h.Unregister(c)
	h.SendUser("u1", []byte("d"), nil)
	if len(got) != 2 || got[0] != "nobody:a" || got[1] != "u1:d" {
		t.Fatalf("got %v", got)
	}
}

func TestFirstAndLastConnHooksFireOncePerOnlineSpan(t *testing.T) {
	h := New()
	var first, last int
	h.OnFirstConn = func(string) { first++ }
	h.OnLastConn = func(string) { last++ }
	a, b := NewClient("u", "d", 4, nil), NewClient("u", "d", 4, nil)
	h.Register(a)
	h.Register(b)
	if first != 1 || last != 0 {
		t.Fatalf("first=%d last=%d", first, last)
	}
	h.Unregister(a)
	h.Unregister(a) // idempotent
	if last != 0 || h.Online("u") != 1 {
		t.Fatalf("last=%d", last)
	}
	h.Unregister(b)
	if last != 1 || h.Online("u") != 0 {
		t.Fatalf("last=%d", last)
	}
	if n := h.SendLive("u", []byte("x")); n != 0 {
		t.Fatal(n)
	}
}

func TestCallFramesTreatSilentSocketsAsOffline(t *testing.T) {
	h := New()
	h.CallStale = 35 * time.Second
	var offline []string
	h.OnOffline = func(userID string, frame []byte) { offline = append(offline, userID+" "+string(frame)) }
	c := NewClient("u1", "d1", 8, nil)
	h.Register(c)
	call := []byte(`{"t":"call","callId":"x"}`)
	msg := []byte(`{"t":"msg","chatId":"c"}`)

	h.SendUser("u1", call, nil)
	if len(offline) != 0 {
		t.Fatalf("a fresh socket must keep the push away: %v", offline)
	}
	c.TouchAt(time.Now().Add(-40 * time.Second)) // no inbound frame for 40 s: half dead or a throttled background tab
	if h.SendUser("u1", call, nil) != 1 {
		t.Fatal("the silent socket must still receive the frame")
	}
	if len(offline) != 1 {
		t.Fatalf("a silent socket must let the call push through: %v", offline)
	}
	h.SendUser("u1", msg, nil)
	if len(offline) != 1 {
		t.Fatal("only call frames use the stale rule: messages are still suppressed while a socket is open")
	}
	if h.OnlineForCall("u1") != 0 || h.Online("u1") != 1 {
		t.Fatalf("OnlineForCall %d Online %d", h.OnlineForCall("u1"), h.Online("u1"))
	}
	c.Touch() // any inbound frame (a ping) makes it live again
	h.SendUser("u1", call, nil)
	if len(offline) != 1 || h.OnlineForCall("u1") != 1 {
		t.Fatal("a socket that spoke again is live again")
	}
	h.CallStale = 0 // feature off: old behaviour
	c.TouchAt(time.Now().Add(-time.Hour))
	h.SendUser("u1", call, nil)
	if len(offline) != 1 {
		t.Fatal("CallStale 0 must keep the old behaviour")
	}
}
