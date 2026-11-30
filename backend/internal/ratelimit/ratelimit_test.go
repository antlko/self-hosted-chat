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

func TestAllowNIsAllOrNothing(t *testing.T) {
	l := New(100, time.Hour, 100)
	if !l.AllowN("k", 60) || l.AllowN("k", 60) || !l.AllowN("k", 40) || l.AllowN("k", 1) {
		t.Fatal("byte-style budget")
	}
	if l.AllowN("big", 101) {
		t.Fatal("n above burst must be refused")
	}
}

// F3: hard cap on tracked keys. Full table: new keys are refused (existing ones keep their buckets), and idle keys are
// reclaimed by GC so the limiter recovers.
func TestLimiterKeyCap(t *testing.T) {
	l := New(10, time.Minute, 10)
	l.maxKeys = 50
	now := time.Now()
	l.now = func() time.Time { return now }
	for i := 0; i < 50; i++ {
		if !l.Allow(string(rune('A'+i%26)) + string(rune('a'+i/26))) {
			t.Fatalf("key %d refused below the cap", i)
		}
	}
	if len(l.m) != 50 {
		t.Fatalf("keys=%d", len(l.m))
	}
	if l.Allow("new") {
		t.Fatal("new key accepted while full")
	}
	if len(l.m) != 50 {
		t.Fatalf("map grew past the cap: %d", len(l.m))
	}
	if !l.Allow("Aa") { // an existing key still works
		t.Fatal("existing key refused")
	}
	now = now.Add(11 * time.Minute) // all idle: GC frees the table
	if !l.Allow("new") {
		t.Fatal("limiter did not recover after GC")
	}
	if len(l.m) > 2 {
		t.Fatalf("GC did not run: %d keys", len(l.m))
	}
}

func TestLimiterDefaultCap(t *testing.T) {
	if l := New(1, time.Second, 1); l.maxKeys != 100_000 {
		t.Fatalf("default cap %d", l.maxKeys)
	}
}
