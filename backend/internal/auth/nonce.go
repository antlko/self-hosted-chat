package auth

import (
	"crypto/rand"
	"encoding/base64"
	"sync"
	"time"
)

// NonceTTL is how long a login challenge stays valid.
const NonceTTL = 60 * time.Second

const maxNonces = 100_000

// RecoveryNonceTTL is how long a recovery challenge stays valid; the recovery store holds far fewer entries (it is rate limited
// to 50 issues per hour globally).
const (
	RecoveryNonceTTL = 5 * time.Minute
	maxRecoveryNonce = 10_000
)

type nonceEntry struct {
	device  string
	expires time.Time
}

type queued struct {
	key     string
	expires time.Time
}

// NonceStore keeps single-use login challenges in memory. The TTL is constant, so insertion order equals expiry
// order: expired entries are popped from the head of a FIFO queue, giving amortised O(1) Issue (no map scans).
type NonceStore struct {
	mu    sync.Mutex
	m     map[string]nonceEntry
	q     []queued
	head  int
	Now   func() time.Time
	limit int
	ttl   time.Duration
}

// NewNonceStore creates a store using the wall clock.
func NewNonceStore() *NonceStore {
	return &NonceStore{m: map[string]nonceEntry{}, Now: time.Now, limit: maxNonces, ttl: NonceTTL}
}

// NewRecoveryNonceStore creates the store for recovery challenges (TTL 5 minutes). It is a SEPARATE instance from the login
// store: a nonce issued by one can never be consumed at the other, and the binding is the locator hash instead of a device id.
func NewRecoveryNonceStore() *NonceStore {
	return &NonceStore{m: map[string]nonceEntry{}, Now: time.Now, limit: maxRecoveryNonce, ttl: RecoveryNonceTTL}
}

// Len reports the number of queued nonces (tests).
func (s *NonceStore) Len() int { s.mu.Lock(); defer s.mu.Unlock(); return len(s.q) - s.head }

// Issue creates a 32-byte nonce bound to deviceID. ok=false when the store is saturated.
func (s *NonceStore) Issue(deviceID string) (nonce []byte, ok bool) {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	now := s.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.head < len(s.q) && now.After(s.q[s.head].expires) { // amortised O(1)
		delete(s.m, s.q[s.head].key)
		s.q[s.head] = queued{}
		s.head++
	}
	if s.head > 1024 && s.head*2 > len(s.q) { // compact occasionally
		s.q = append([]queued(nil), s.q[s.head:]...)
		s.head = 0
	}
	if len(s.q)-s.head >= s.limit {
		return nil, false
	}
	k := base64.RawURLEncoding.EncodeToString(b)
	exp := now.Add(s.ttl)
	s.m[k] = nonceEntry{deviceID, exp}
	s.q = append(s.q, queued{k, exp})
	return b, true
}

// Consume validates and deletes the nonce (single use). It is consumed even if the device does not match.
func (s *NonceStore) Consume(nonce []byte, deviceID string) bool {
	k := base64.RawURLEncoding.EncodeToString(nonce)
	s.mu.Lock()
	e, ok := s.m[k]
	delete(s.m, k)
	s.mu.Unlock()
	return ok && e.device == deviceID && !s.Now().After(e.expires)
}
