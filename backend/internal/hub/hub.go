// Package hub is the in-memory registry of online connections (userId -> clients) with bounded send queues.
package hub

import (
	"bytes"
	"context"
	"encoding/json"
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
	callSeen         atomic.Bool  // the client announced caps ["cs"] in hello: it answers every `call` frame with call_seen
}

// SetCallSeen records whether the client acknowledges call frames (hello caps "cs").
func (c *Client) SetCallSeen(v bool) { c.callSeen.Store(v) }

// CallSeenCapable reports whether the client acknowledges call frames.
func (c *Client) CallSeenCapable() bool { return c.callSeen.Load() }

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
	// CallSeenWait (0 = 2 s) is how long a `call` frame delivered to a user with a call_seen-capable connection may stay
	// unacknowledged before OnOffline (the wake-up push) fires. AfterFunc and Now are the clock (tests inject fakes).
	CallSeenWait time.Duration
	AfterFunc    func(d time.Duration, f func()) Stopper
	Now          func() time.Time

	seenMu  sync.Mutex
	seen    map[string]*seenEntry // userID|callId -> pending/fired state; bounded (callSeenTTL, callSeenMax, callSeenPerUser)
	seenSeq uint64
	acked   map[string]ackedID // userID|callId -> time of the ack; bounded (ackedTTL, ackedMax, ackedPerUser)
}

// Stopper is the cancel handle of a scheduled function (*time.Timer satisfies it).
type Stopper interface{ Stop() bool }

type seenEntry struct {
	userID string
	frame  []byte // small synthetic {"t":"call","callId":...}: all the push path (push.HubHook) reads from a frame
	t      Stopper
	at     time.Time
	seq    uint64 // insertion order under seenMu: deterministic eviction tie-break (equal timestamps)
	state  uint8  // seenPending (timer running) or seenFired (push requested, no ack yet)
}

type ackedID struct {
	userID string
	at     time.Time
	seq    uint64
}

const (
	seenPending uint8 = iota
	seenFired
)

const (
	callSeenTTL     = 60 * time.Second
	callSeenMax     = 4096
	callSeenPerUser = 16
	// An acknowledged call id is remembered so that frames of a call the user already answered never produce a wake-up push
	// while the user's socket is briefly gone (reconnect in an active call).
	ackedTTL     = 10 * time.Minute
	ackedMax     = 4096
	ackedPerUser = 16
	// MaxCallIDLen bounds a callId in call_seen (the call relay allows the same).
	MaxCallIDLen = 64
)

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
	h.connGone(c)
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
	if h.OnOffline != nil && bytes.HasPrefix(b, callFramePrefix) {
		// A call the user already acknowledged never rings again (reconnect gap in an active call).
		id := callIDOf(b)
		switch {
		case id != "" && h.wasAcked(userID, id):
		case len(cs) > 0 && anyCallSeen(cs):
			h.trackCall(userID, id) // ack-based path replaces the CallStale heuristic for users whose client acknowledges calls
		case len(cs) == 0 || (h.CallStale > 0 && h.allSilent(cs)):
			h.OnOffline(userID, b)
		}
	} else if h.OnOffline != nil && len(cs) == 0 {
		h.OnOffline(userID, b)
	}
	for _, c := range cs {
		if c != except && c.Send(b) {
			n++
		}
	}
	return n
}

func anyCallSeen(cs []*Client) bool {
	for _, c := range cs {
		if c.CallSeenCapable() {
			return true
		}
	}
	return false
}

func (h *Hub) now() time.Time {
	if h.Now != nil {
		return h.Now()
	}
	return time.Now()
}

func (h *Hub) after(d time.Duration, f func()) Stopper {
	if h.AfterFunc != nil {
		return h.AfterFunc(d, f)
	}
	return time.AfterFunc(d, f)
}

var callIDKey = []byte(`"callId":"`)

// callIDOf extracts the callId of a relayed call frame ("" when absent or odd). Frames come from ws.doCall's fixed encoding, so
// a byte scan suffices; a value with escapes falls back to a full parse.
func callIDOf(frame []byte) string {
	i := bytes.Index(frame, callIDKey)
	if i < 0 {
		return ""
	}
	rest := frame[i+len(callIDKey):]
	j := bytes.IndexByte(rest, '"')
	if j < 0 || j > 2*MaxCallIDLen || bytes.IndexByte(rest[:j], '\\') >= 0 {
		var f struct {
			CallID string `json:"callId"`
		}
		if json.Unmarshal(frame, &f) != nil {
			return ""
		}
		return f.CallID
	}
	return string(rest[:j])
}

func (h *Hub) wasAcked(userID, callID string) bool {
	h.seenMu.Lock()
	defer h.seenMu.Unlock()
	a, ok := h.acked[userID+"|"+callID]
	return ok && h.now().Sub(a.at) <= ackedTTL
}

// trackCall starts the ack timer for the first call frame of (user, callId); later frames of the same call do nothing.
func (h *Hub) trackCall(userID, id string) {
	if id == "" || len(id) > MaxCallIDLen {
		return
	}
	wait := h.CallSeenWait
	if wait <= 0 {
		wait = 2 * time.Second
	}
	key := userID + "|" + id
	now := h.now()
	h.seenMu.Lock()
	if h.seen == nil {
		h.seen = map[string]*seenEntry{}
	}
	if _, ok := h.seen[key]; ok {
		h.seenMu.Unlock()
		return
	}
	fire := h.pruneSeenLocked(userID, now)
	idJSON, _ := json.Marshal(id)
	h.seenSeq++
	e := &seenEntry{userID: userID, seq: h.seenSeq, frame: []byte(`{"t":"call","callId":` + string(idJSON) + `}`), at: now}
	h.seen[key] = e
	h.seenMu.Unlock()
	h.fireAll(fire)
	t := h.after(wait, func() { h.fireSeen(key, e) })
	h.seenMu.Lock()
	e.t = t
	if h.seen[key] != e { // acked or evicted while the timer was being created
		t.Stop()
	}
	h.seenMu.Unlock()
}

func (h *Hub) fireAll(es []*seenEntry) {
	if h.OnOffline == nil {
		return
	}
	for _, e := range es {
		h.OnOffline(e.userID, e.frame)
	}
}

// pruneSeenLocked drops entries older than the TTL and enforces the global and per-user caps. Fired entries (push already
// requested) go first; a still-pending entry is never lost silently: it is returned and the caller fires its push.
func (h *Hub) pruneSeenLocked(userID string, now time.Time) (fire []*seenEntry) {
	own := 0
	for k, e := range h.seen {
		if now.Sub(e.at) > callSeenTTL {
			if h.dropSeenLocked(k, e) {
				fire = append(fire, e)
			}
		} else if e.userID == userID {
			own++
		}
	}
	for len(h.seen) >= callSeenMax || own >= callSeenPerUser {
		onlyOwn := own >= callSeenPerUser // the user's own cap is hit: only that user loses entries
		var ok string
		var oe *seenEntry
		for k, e := range h.seen {
			if onlyOwn && e.userID != userID {
				continue
			}
			if oe == nil || (e.state == seenFired && oe.state != seenFired) || (e.state == oe.state && e.seq < oe.seq) {
				ok, oe = k, e
			}
		}
		if oe == nil {
			return fire
		}
		if oe.userID == userID {
			own--
		}
		if h.dropSeenLocked(ok, oe) {
			fire = append(fire, oe)
		}
	}
	return fire
}

// dropSeenLocked removes an entry, stops its timer and reports whether it was still pending (its push has not been requested).
func (h *Hub) dropSeenLocked(k string, e *seenEntry) bool {
	pending := e.state == seenPending
	if e.t != nil {
		e.t.Stop()
	}
	delete(h.seen, k)
	return pending
}

func (h *Hub) fireSeen(key string, e *seenEntry) {
	h.seenMu.Lock()
	if h.seen[key] != e || e.state != seenPending {
		h.seenMu.Unlock()
		return
	}
	e.state = seenFired
	h.seenMu.Unlock()
	h.fireAll([]*seenEntry{e})
}

// CallSeen is the call_seen ack of one of the user's connections: it releases the entry (and cancels its timer) at once and
// remembers the id as acknowledged. Unknown ids are recorded too (a later frame of a long call whose entry expired); the table
// is bounded per user, and a user can only ever touch their own calls.
func (h *Hub) CallSeen(userID, callID string) {
	if callID == "" || len(callID) > MaxCallIDLen {
		return
	}
	key := userID + "|" + callID
	now := h.now()
	h.seenMu.Lock()
	defer h.seenMu.Unlock()
	if e := h.seen[key]; e != nil {
		h.dropSeenLocked(key, e)
	}
	if h.acked == nil {
		h.acked = map[string]ackedID{}
	}
	if _, ok := h.acked[key]; !ok {
		own := 0
		for k, a := range h.acked {
			if now.Sub(a.at) > ackedTTL {
				delete(h.acked, k)
			} else if a.userID == userID {
				own++
			}
		}
		for len(h.acked) >= ackedMax || own >= ackedPerUser {
			onlyOwn := own >= ackedPerUser
			var ok string
			var oa ackedID
			found := false
			for k, a := range h.acked {
				if onlyOwn && a.userID != userID {
					continue
				}
				if !found || a.seq < oa.seq {
					ok, oa, found = k, a, true
				}
			}
			if !found {
				break
			}
			if oa.userID == userID {
				own--
			}
			delete(h.acked, ok)
		}
	}
	h.seenSeq++
	h.acked[key] = ackedID{userID: userID, at: now, seq: h.seenSeq}
}

// callUnseen reports whether a call push of the user was requested because no ack arrived (the push must not be vetoed by a
// connection that is still "fresh" but never showed the call).
func (h *Hub) callUnseen(userID string) bool {
	h.seenMu.Lock()
	defer h.seenMu.Unlock()
	now := h.now()
	for _, e := range h.seen {
		if e.userID == userID && e.state == seenFired && now.Sub(e.at) <= callSeenTTL {
			return true
		}
	}
	return false
}

// SeenEntries is the number of pending/fired (user, callId) entries (tests, diagnostics).
func (h *Hub) SeenEntries() int {
	h.seenMu.Lock()
	defer h.seenMu.Unlock()
	return len(h.seen)
}

// AckedEntries is the number of remembered acknowledged call ids (tests).
func (h *Hub) AckedEntries() int {
	h.seenMu.Lock()
	defer h.seenMu.Unlock()
	return len(h.acked)
}

// connGone runs when a client is unregistered: if the user has no call_seen-capable connection left, their unacknowledged
// timers fire at once (nobody can have seen the ring) and the user's pending entries are dropped. Acknowledged ids stay.
func (h *Hub) connGone(c *Client) {
	if !c.CallSeenCapable() {
		return
	}
	for _, o := range h.snapshot(c.UserID) {
		if o.CallSeenCapable() {
			return
		}
	}
	var fire []*seenEntry
	h.seenMu.Lock()
	for k, e := range h.seen {
		if e.userID == c.UserID && h.dropSeenLocked(k, e) {
			fire = append(fire, e)
		}
	}
	h.seenMu.Unlock()
	h.fireAll(fire)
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
	if h.callUnseen(userID) {
		return 0
	}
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

// Connections returns the number of live connections and of distinct online users (aggregate only, for the admin dashboard).
func (h *Hub) Connections() (conns, users int) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, s := range h.users {
		conns += len(s)
	}
	return conns, len(h.users)
}
