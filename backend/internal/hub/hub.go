// Package hub is the in-memory registry of online connections (userId -> clients) with bounded send queues.
package hub

import (
	"bytes"
	"context"
	"sync"
	"sync/atomic"
	"time"
)

// Client is one live connection. Send never blocks: a full queue closes the client (it resyncs on reconnect).
type Client struct {
	UserID, DeviceID string
	out              chan []byte
	done             chan struct{}
	once             sync.Once
	onClose          func()
	seq              uint64
	lastIn           atomic.Int64 // unix nanoseconds of the last inbound frame (or of the creation)
}

// NewClient creates a client with a queue of queueLen frames; onClose (optional) runs once when closed.
func NewClient(userID, deviceID string, queueLen int, onClose func()) *Client {
	c := &Client{UserID: userID, DeviceID: deviceID, out: make(chan []byte, queueLen), done: make(chan struct{}), onClose: onClose}
	c.lastIn.Store(time.Now().UnixNano())
	return c
}

// Touch records an inbound frame from the client (the connection read loop calls it for every frame, pings included).
func (c *Client) Touch() { c.lastIn.Store(time.Now().UnixNano()) }

// TouchAt is Touch with an explicit time (tests).
func (c *Client) TouchAt(t time.Time) { c.lastIn.Store(t.UnixNano()) }

// Silent reports whether no frame has arrived from the client for at least d.
func (c *Client) Silent(d time.Duration) bool { return time.Since(time.Unix(0, c.lastIn.Load())) >= d }

// Out is the queue the connection's writer drains.
func (c *Client) Out() <-chan []byte { return c.out }

// Done is closed when the client is dropped.
func (c *Client) Done() <-chan struct{} { return c.done }

// Close drops the client (idempotent).
func (c *Client) Close() {
	c.once.Do(func() {
		close(c.done)
		if c.onClose != nil {
			c.onClose()
		}
	})
}

// Send enqueues a frame without blocking. It returns false (and closes the client) if the queue is full or closed.
func (c *Client) Send(b []byte) bool {
	select {
	case <-c.done:
		return false
	default:
	}
	select {
	case c.out <- b:
		return true
	default:
		c.Close()
		return false
	}
}

// Wait enqueues a frame, blocking while the queue is full (used for a connection's own catch-up burst).
func (c *Client) Wait(ctx context.Context, b []byte) bool {
	select {
	case c.out <- b:
		return true
	case <-c.done:
	case <-ctx.Done():
	}
	return false
}

// Hub maps users to their online clients.
type Hub struct {
	mu      sync.RWMutex
	users   map[string]map[*Client]struct{}
	counter uint64
	// MaxPerUser caps concurrent connections per user (default 5). When exceeded the OLDEST connection is dropped:
	// a zombie tab or a half-dead socket after a network change must not lock the user out of a fresh connection.
	MaxPerUser int
	// OnOffline (optional, set before serving) is called, without locks held, when SendUser finds the user has no live connection
	// at all. It must not block (Web Push notifier, docs/PUSH.md).
	OnOffline func(userID string, frame []byte)
	// OnFirstConn / OnLastConn (optional, set before serving) are called, without locks held, when a user gets their first live
	// connection / loses their last one (presence, docs/decisions/ADR-003-presence.md). They must not block.
	OnFirstConn func(userID string)
	OnLastConn  func(userID string)
	// CallStale (0 = off) is how long a connection may be silent (no inbound frame, the client pings every 25 s) before `call`
	// frames treat it as not there: such a socket is half dead or a throttled background tab, a ring on it would never be heard.
	// The frame is still delivered to it, and OnOffline (the push) fires when no connection is fresh.
	CallStale time.Duration
}

var callFramePrefix = []byte(`{"t":"call"`)

// DefaultMaxPerUser is the default per-user connection cap.
const DefaultMaxPerUser = 5

// New creates an empty hub.
func New() *Hub { return &Hub{users: map[string]map[*Client]struct{}{}, MaxPerUser: DefaultMaxPerUser} }

// Register adds a client, dropping the user's oldest connections beyond MaxPerUser.
func (h *Hub) Register(c *Client) {
	var evict []*Client
	h.mu.Lock()
	s := h.users[c.UserID]
	first := s == nil
	if s == nil {
		s = map[*Client]struct{}{}
		h.users[c.UserID] = s
	}
	h.counter++
	c.seq = h.counter
	s[c] = struct{}{}
	for max := max(h.MaxPerUser, 1); len(s) > max; {
		var oldest *Client
		for x := range s {
			if oldest == nil || x.seq < oldest.seq {
				oldest = x
			}
		}
		delete(s, oldest)
		evict = append(evict, oldest)
	}
	h.mu.Unlock()
	for _, x := range evict {
		x.Close()
	}
	if first && h.OnFirstConn != nil {
		h.OnFirstConn(c.UserID)
	}
}

// Unregister removes a client.
func (h *Hub) Unregister(c *Client) {
	last := false
	h.mu.Lock()
	if s := h.users[c.UserID]; s != nil {
		if _, ok := s[c]; ok {
			delete(s, c)
			if len(s) == 0 {
				delete(h.users, c.UserID)
				last = true
			}
		}
	}
	h.mu.Unlock()
	if last && h.OnLastConn != nil {
		h.OnLastConn(c.UserID)
	}
}

func (h *Hub) snapshot(userID string) []*Client {
	h.mu.RLock()
	defer h.mu.RUnlock()
	s := h.users[userID]
	out := make([]*Client, 0, len(s))
	for c := range s {
		out = append(out, c)
	}
	return out
}

// SendUser enqueues b to every connection of userID except `except` (may be nil). Returns the number queued.
func (h *Hub) SendUser(userID string, b []byte, except *Client) int {
	n := 0
	cs := h.snapshot(userID)
	if h.OnOffline != nil && (len(cs) == 0 || (h.CallStale > 0 && bytes.HasPrefix(b, callFramePrefix) && h.allSilent(cs))) {
		h.OnOffline(userID, b)
	}
	for _, c := range cs {
		if c != except && c.Send(b) {
			n++
		}
	}
	return n
}

func (h *Hub) allSilent(cs []*Client) bool {
	for _, c := range cs {
		if !c.Silent(h.CallStale) {
			return false
		}
	}
	return true
}

// OnlineForCall is Online for call pushes: connections silent for CallStale do not count.
func (h *Hub) OnlineForCall(userID string) int {
	if h.CallStale <= 0 {
		return h.Online(userID)
	}
	n := 0
	for _, c := range h.snapshot(userID) {
		if !c.Silent(h.CallStale) {
			n++
		}
	}
	return n
}

// SendLive enqueues b to the live connections of userID only: unlike SendUser it never triggers OnOffline (no Web Push for
// ephemeral frames such as presence).
func (h *Hub) SendLive(userID string, b []byte) int {
	n := 0
	for _, c := range h.snapshot(userID) {
		if c.Send(b) {
			n++
		}
	}
	return n
}

// SendDevice enqueues b to the connections of one device.
func (h *Hub) SendDevice(userID, deviceID string, b []byte) int {
	n := 0
	for _, c := range h.snapshot(userID) {
		if c.DeviceID == deviceID && c.Send(b) {
			n++
		}
	}
	return n
}

// DropUser closes all connections of a user (e.g. account disabled, logout).
func (h *Hub) DropUser(userID string) {
	for _, c := range h.snapshot(userID) {
		c.Close()
	}
}

// DropUserExceptDevice closes the connections of a user that do not belong to keepDevice (a retired device's sockets).
func (h *Hub) DropUserExceptDevice(userID, keepDevice string) {
	for _, c := range h.snapshot(userID) {
		if c.DeviceID != keepDevice {
			c.Close()
		}
	}
}

// Online reports the number of live connections of a user.
func (h *Hub) Online(userID string) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.users[userID])
}
