// Package presence implements "online / last seen" (docs/decisions/ADR-003-presence.md): the throttled last-activity write
// and the fan-out of `presence` frames to the direct-chat peers who may see them. Nothing here logs.
package presence

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/store"
)

// Options tune timing; zero values pick the defaults.
type Options struct {
	Debounce time.Duration // offline is announced only after this long without a connection (default 5 s)
	Throttle time.Duration // minimum gap between last_seen_at writes while connected, per device (default 60 s)
	MinGap   time.Duration // minimum gap between frame bursts about one user (default 3 s); later changes are coalesced
}

// Service is shared by the WS handler (Activity/Closed), the REST API (Changed) and the hub hooks.
type Service struct {
	st *store.Store
	h  *hub.Hub
	o  Options

	mu      sync.Mutex
	touched map[string]time.Time // device -> last write
	users   map[string]*userState
}

type userState struct {
	timer     *time.Timer
	lastSent  time.Time
	sentKey   string // what peers were last told: "on", "off", "hidden"; "" = unknown
	offlineAt time.Time
}

// New builds the service and installs its hooks on h.
func New(st *store.Store, h *hub.Hub, o Options) *Service {
	if o.Debounce == 0 {
		o.Debounce = 5 * time.Second
	}
	if o.Throttle == 0 {
		o.Throttle = 60 * time.Second
	}
	if o.MinGap == 0 {
		o.MinGap = 3 * time.Second
	}
	s := &Service{st: st, h: h, o: o, touched: map[string]time.Time{}, users: map[string]*userState{}}
	h.OnFirstConn = s.firstConn
	h.OnLastConn = s.lastConn
	return s
}

// Activity records that deviceID is connected; the database is written at most once per Throttle.
func (s *Service) Activity(deviceID string) {
	now := time.Now()
	s.mu.Lock()
	if t, ok := s.touched[deviceID]; ok && now.Sub(t) < s.o.Throttle {
		s.mu.Unlock()
		return
	}
	s.touched[deviceID] = now
	s.mu.Unlock()
	s.touch(deviceID)
}

// Closed records the final activity time of a closed connection (not throttled).
func (s *Service) Closed(deviceID string) {
	s.mu.Lock()
	delete(s.touched, deviceID)
	s.mu.Unlock()
	s.touch(deviceID)
}

func (s *Service) touch(deviceID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = s.st.TouchLastSeen(ctx, deviceID)
}

// Changed must be called after a user's show_presence changed.
func (s *Service) Changed(userID string) { s.schedule(userID, 0) }

func (s *Service) firstConn(userID string) {
	s.mu.Lock()
	if st := s.users[userID]; st != nil {
		st.offlineAt = time.Time{}
	}
	s.mu.Unlock()
	s.schedule(userID, 0)
}

func (s *Service) lastConn(userID string) {
	s.mu.Lock()
	st := s.state(userID)
	st.offlineAt = time.Now()
	s.mu.Unlock()
	s.schedule(userID, s.o.Debounce)
}

func (s *Service) state(userID string) *userState {
	st := s.users[userID]
	if st == nil {
		st = &userState{}
		s.users[userID] = st
	}
	return st
}

// schedule arms one timer per user (an armed timer is kept: it recomputes the state when it fires, so a quick reconnect or a
// hide/show toggle in between results in no frame at all).
func (s *Service) schedule(userID string, delay time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.state(userID)
	if st.timer != nil {
		return
	}
	if gap := s.o.MinGap - time.Since(st.lastSent); gap > delay && !st.lastSent.IsZero() {
		delay = gap
	}
	st.timer = time.AfterFunc(delay, func() { s.fire(userID) })
}

func (s *Service) fire(userID string) {
	s.mu.Lock()
	st := s.state(userID)
	st.timer = nil
	online := s.h.Online(userID) > 0
	if !online && !st.offlineAt.IsZero() { // debounce: not yet long enough offline
		if rest := s.o.Debounce - time.Since(st.offlineAt); rest > 0 {
			st.timer = time.AfterFunc(rest, func() { s.fire(userID) })
			s.mu.Unlock()
			return
		}
	}
	s.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	viewers, shows, lastSeen, err := s.st.PresenceViewers(ctx, userID)
	if err != nil {
		return
	}
	key := "hidden"
	if shows {
		key = "off"
		if online {
			key = "on"
		}
	}
	s.mu.Lock()
	if st.sentKey == key {
		s.mu.Unlock()
		return
	}
	st.sentKey, st.lastSent = key, time.Now()
	s.mu.Unlock()
	frame := Frame(userID, key == "on", ptrIf(shows, lastSeen))
	for _, v := range viewers {
		s.h.SendLive(v, frame)
	}
}

func ptrIf(ok bool, t *time.Time) *time.Time {
	if !ok {
		return nil
	}
	return t
}

// Frame builds presence{userId, online, lastSeenAt|null}.
func Frame(userID string, online bool, lastSeen *time.Time) []byte {
	var ls *string
	if lastSeen != nil {
		v := lastSeen.UTC().Format(time.RFC3339)
		ls = &v
	}
	b, _ := json.Marshal(struct {
		T          string  `json:"t"`
		UserID     string  `json:"userId"`
		Online     bool    `json:"online"`
		LastSeenAt *string `json:"lastSeenAt"`
	}{"presence", userID, online, ls})
	return b
}
