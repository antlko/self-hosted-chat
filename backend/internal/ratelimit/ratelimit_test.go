package ratelimit

import (
	"testing"
	"time"
)

func TestLimiterBurstAndKeys(t *testing.T) {
	l := New(2, time.Hour, 2)
	first, second, third := l.Allow("a"), l.Allow("a"), l.Allow("a")
	if !first || !second || third {
		t.Fatal("burst of 2 expected")
	}
	if !l.Allow("b") {
		t.Fatal("keys must be independent")
	}
	now := time.Now()
	l.now = func() time.Time { return now.Add(31 * time.Minute) } // one token refilled
	if !l.Allow("a") || l.Allow("a") {
		t.Fatal("refill")
	}
}

func TestCircuit(t *testing.T) {
	now := time.Now()
	c := NewCircuit(3, time.Minute, 5*time.Minute)
	c.Now = func() time.Time { return now }
	c.Fail()
	c.Fail()
	if c.Open() {
		t.Fatal("open too early")
	}
	c.Fail()
	if !c.Open() {
		t.Fatal("should trip")
	}
	now = now.Add(6 * time.Minute)
	if c.Open() {
		t.Fatal("should close after cool-down")
	}
	// Failures outside the window do not accumulate.
	c.Fail()
	now = now.Add(2 * time.Minute)
	c.Fail()
	c.Fail()
	if c.Open() {
		t.Fatal("stale failures counted")
	}
}
