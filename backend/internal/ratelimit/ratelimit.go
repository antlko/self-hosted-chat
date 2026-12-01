// Package ratelimit provides keyed token-bucket limiters and a failure circuit breaker.
package ratelimit

import (
	"log/slog"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// MaxKeys is the default hard cap on tracked keys per Limiter. Keys are attacker-influenced (client IPs), so an unbounded map
// is a memory leak: when the cap is reached after a GC pass, requests for NEW keys are denied (existing keys keep working).
const MaxKeys = 100_000

// Limiter is a set of token buckets keyed by string (IP, device id, ...).
type Limiter struct {
	rate     rate.Limit
	burst    int
	mu       sync.Mutex
	m        map[string]*entry
	now      func() time.Time
	last     time.Time
	lastFull time.Time // last forced GC because the map was full
	lastWarn time.Time
	maxKeys  int
}

type entry struct {
	l    *rate.Limiter
	seen time.Time
}

// New creates a limiter refilling perInterval tokens per interval with the given burst size.
func New(perInterval int, interval time.Duration, burst int) *Limiter {
	return &Limiter{rate: rate.Every(interval / time.Duration(perInterval)), burst: burst, m: map[string]*entry{}, now: time.Now, maxKeys: MaxKeys}
}

// Len is the number of tracked keys.
func (l *Limiter) Len() int { l.mu.Lock(); defer l.mu.Unlock(); return len(l.m) }

// Allow consumes one token for key.
func (l *Limiter) Allow(key string) bool { return l.AllowN(key, 1) }

// AllowN consumes n tokens for key (all or nothing). n larger than the burst is never allowed.
func (l *Limiter) AllowN(key string, n int) bool {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.last) > time.Minute { // opportunistic GC of buckets that have fully refilled anyway
		l.gc(now)
		l.last = now
	}
	e, ok := l.m[key]
	if !ok {
		if len(l.m) >= l.maxKeys {
			if now.Sub(l.lastFull) > time.Second { // forced GC, at most once a second (O(keys))
				l.gc(now)
				l.lastFull = now
			}
			if len(l.m) >= l.maxKeys {
				if now.Sub(l.lastWarn) > time.Minute {
					l.lastWarn = now
					slog.Warn("ratelimit: key table full, refusing new keys", "keys", len(l.m))
				}
				return false
			}
		}
		e = &entry{l: rate.NewLimiter(l.rate, l.burst)}
		l.m[key] = e
	}
	e.seen = now
	return e.l.AllowN(now, n)
}

func (l *Limiter) gc(now time.Time) {
	idle := max(10*time.Minute, time.Duration(float64(l.burst)/float64(l.rate)*float64(time.Second)))
	for k, e := range l.m {
		if now.Sub(e.seen) > idle {
			delete(l.m, k)
		}
	}
}

// Circuit trips after max failures within window and stays open for the cool-down (global, not per key).
type Circuit struct {
	mu       sync.Mutex
	max      int
	window   time.Duration
	cooldown time.Duration
	fails    []time.Time
	openTill time.Time
	Now      func() time.Time
}

// NewCircuit creates a breaker.
func NewCircuit(max int, window, cooldown time.Duration) *Circuit {
	return &Circuit{max: max, window: window, cooldown: cooldown, Now: time.Now}
}

// Open reports whether requests should currently be refused.
func (c *Circuit) Open() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.Now().Before(c.openTill)
}

// Fail records a failure and may trip the breaker.
func (c *Circuit) Fail() {
	now := c.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	keep := c.fails[:0]
	for _, t := range c.fails {
		if now.Sub(t) < c.window {
			keep = append(keep, t)
		}
	}
	c.fails = append(keep, now)
	if len(c.fails) >= c.max {
		c.openTill = now.Add(c.cooldown)
		c.fails = nil
	}
}
