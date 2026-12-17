// Package api serves the REST endpoints and mounts the WebSocket handler (docs/BACKEND.md).
package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	"self-hosted-chat/internal/admin"
	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/media"
	"self-hosted-chat/internal/presence"
	"self-hosted-chat/internal/push"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/turn"
	"self-hosted-chat/internal/ws"
)

// Limits are the rate limiters. DefaultLimits matches docs/ARCHITECTURE.md section 5.
type Limits struct {
	Auth      *ratelimit.Limiter // challenge+login, per IP
	Register  *ratelimit.Limiter // per IP
	Invite    *ratelimit.Limiter // invite lookup/join, per IP
	Circuit   *ratelimit.Circuit // global invite failure circuit
	API       *ratelimit.Limiter // authenticated REST, per device
	WSUpgrade *ratelimit.Limiter // WebSocket upgrades, per IP (nil = unlimited)
	// Recovery (docs/BACKEND.md); every field nil = unlimited (tests), DefaultLimits sets all of them.
	RecoveryMe       *ratelimit.Limiter // PUT/DELETE /api/me/recovery, per user
	RecoveryStart    *ratelimit.Limiter // POST /api/recovery/start, per IP
	RecoveryGlobal   *ratelimit.Limiter // POST /api/recovery/start, all clients together (key is constant)
	RecoveryComplete *ratelimit.Limiter // POST /api/recovery/complete, per IP
	// QR move (docs/BACKEND.md); nil = unlimited (tests).
	MoveCreate *ratelimit.Limiter // POST /api/move, per IP
	MoveUser   *ratelimit.Limiter // offer + commit, per user
	MovePoll   *ratelimit.Limiter // GET /api/move/{rid}, per rid, authenticated parties only
	MoveProbe  *ratelimit.Limiter // failed party checks on /api/move/{rid}..., per IP
}

// DefaultLimits: auth 10/min/IP, register 5/h/IP, invite 20/min/IP + circuit (200 failures/min -> 1 min), API 20/s burst 40.
func DefaultLimits() Limits {
	return Limits{
		Auth:      ratelimit.New(10, time.Minute, 10),
		Register:  ratelimit.New(5, time.Hour, 5),
		Invite:    ratelimit.New(20, time.Minute, 20),
		Circuit:   ratelimit.NewCircuit(200, time.Minute, time.Minute),
		API:       ratelimit.New(20, time.Second, 40),
		WSUpgrade: ratelimit.New(30, time.Minute, 30),

		RecoveryMe:       ratelimit.New(20, time.Hour, 20),
		RecoveryStart:    ratelimit.New(5, time.Hour, 5),
		RecoveryGlobal:   ratelimit.New(50, time.Hour, 50),
		RecoveryComplete: ratelimit.New(5, time.Hour, 5),

		MoveCreate: ratelimit.New(10, time.Hour, 10),
		MoveUser:   ratelimit.New(10, time.Hour, 10),
		MovePoll:   ratelimit.New(1, time.Second, 3),
		MoveProbe:  ratelimit.New(120, time.Minute, 120),
	}
}

// Config wires the API.
type Config struct {
	Version             string // release version shown on the admin dashboard
	Store               *store.Store
	Hub                 *hub.Hub
	Auth                *auth.Service
	Nonces              *auth.NonceStore
	RecoveryNonces      *auth.NonceStore // recovery challenges (nil = built with auth.NewRecoveryNonceStore)
	Limits              Limits
	RegistrationDefault string // invite | open | closed (admin setting overrides)
	MaxUsers            int    // MAX_USERS: cap on enabled accounts, 0 = unlimited
	SetupTokenEnv       string // ADMIN_SETUP_TOKEN
	PublicURL           string // for the setup link in the log
	TurnSecret          string
	TurnURLs            []string
	StunURLs            []string // STUN-only calls (no TURN_SECRET): public STUN servers, no credentials
	// Cloudflare (optional, wins over TurnSecret/StunURLs): mints relay credentials from Cloudflare's managed TURN per request.
	Cloudflare turn.Minter
	// TrustProxy: nil = auto (trust X-Forwarded-For only when the direct peer is loopback/private); true/false force.
	TrustProxy *bool
	// TrustCFConnectingIP: prefer CF-Connecting-IP (Cloudflare Tunnel mode); only honoured when the peer is trusted as above.
	TrustCFConnectingIP bool
	WS                  ws.Options
	// Media is the encrypted attachment store (nil = media endpoints disabled).
	Media *media.Service
	// Push is the Web Push service (nil = push endpoints disabled).
	Push *push.Service
	// Presence (nil = built with default timings) drives last-seen writes and presence frames (ADR-003).
	Presence *presence.Service
}

// Server is the REST + WS surface.
type Server struct {
	c  Config
	ws *ws.Handler
}

// New builds the Server, filling defaults.
func New(c Config) *Server {
	if c.Nonces == nil {
		c.Nonces = auth.NewNonceStore()
	}
	if c.RecoveryNonces == nil {
		c.RecoveryNonces = auth.NewRecoveryNonceStore()
	}
	if c.Limits.Auth == nil {
		c.Limits = DefaultLimits()
	}
	if c.RegistrationDefault == "" {
		c.RegistrationDefault = "invite"
	}
	if c.Presence == nil {
		c.Presence = presence.New(c.Store, c.Hub, presence.Options{})
	}
	c.WS.Store, c.WS.Hub, c.WS.Auth, c.WS.Presence = c.Store, c.Hub, c.Auth, c.Presence
	return &Server{c: c, ws: ws.New(c.WS)}
}

// NotifyDeviceChanged is for the endpoints that rebind a user's device (continuity links): it closes the sockets of the retired
// device and re-sends the existing chat_state frame, now with the new device and `links`, to the online co-members.
func (s *Server) NotifyDeviceChanged(ctx context.Context, userID string) {
	s.ws.NotifyDeviceChanged(ctx, userID)
}

var b64 = base64.RawURLEncoding

// Mount registers every route, including /ws and a JSON 404 for unknown /api paths.
func (s *Server) Mount(mux *http.ServeMux) {
	mux.Handle("GET /ws", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if l := s.c.Limits.WSUpgrade; l != nil && !l.Allow(s.ip(r)) {
			writeErr(w, http.StatusTooManyRequests, "rate_limited")
			return
		}
		s.ws.ServeHTTP(w, r)
	}))
	mux.Handle("POST /api/register", s.public(s.register))
	mux.Handle("GET /api/registration", s.public(s.registrationInfo))
	mux.Handle("POST /api/auth/challenge", s.public(s.challenge))
	mux.Handle("POST /api/auth/login", s.public(s.login))
	mux.Handle("POST /api/logout", s.guard(s.logout))
	mux.Handle("GET /api/me", s.guard(s.me))
	mux.Handle("DELETE /api/me", s.guard(s.deleteMe))
	mux.Handle("PUT /api/me/recovery", s.guard(s.putRecovery))
	mux.Handle("GET /api/me/recovery", s.guard(s.getRecovery))
	mux.Handle("DELETE /api/me/recovery", s.guard(s.deleteRecovery))
	mux.Handle("POST /api/recovery/start", s.public(s.recoveryStart))
	mux.Handle("POST /api/recovery/complete", s.public(s.recoveryComplete))
	mux.Handle("POST /api/move", s.public(s.moveCreate))
	mux.Handle("POST /api/move/{rid}/offer", s.guard(s.moveOffer))
	mux.Handle("GET /api/move/{rid}", s.public(s.moveGet))
	mux.Handle("POST /api/move/{rid}/answer", s.public(s.moveAnswer))
	mux.Handle("POST /api/move/{rid}/commit", s.guard(s.moveCommit))
	mux.Handle("GET /api/move/{rid}/package", s.public(s.movePackage))
	mux.Handle("DELETE /api/move/{rid}", s.public(s.moveDelete))
	mux.Handle("GET /api/presence", s.guard(s.presence))
	mux.Handle("PUT /api/me/presence", s.guard(s.putPresence))
	mux.Handle("GET /api/invites", s.guard(s.listInvites))
	mux.Handle("GET /api/devices/{id}/bundle", s.guard(s.bundle))
	mux.Handle("PUT /api/prekeys", s.guard(s.putPrekeys))
	mux.Handle("POST /api/chats", s.guard(s.createChat))
	mux.Handle("DELETE /api/chats/{id}/members/me", s.guard(s.leave))
	mux.Handle("DELETE /api/chats/{id}/members/{userId}", s.guard(s.removeMember))
	mux.Handle("PUT /api/chats/{id}/members/{userId}", s.guard(s.setMemberRole))
	mux.Handle("GET /api/chats/{chatId}/invites", s.guard(s.chatInvites))
	mux.Handle("POST /api/invites", s.guard(s.createInvite))
	mux.Handle("GET /api/invites/{id}", s.public(s.getInvite))
	mux.Handle("POST /api/invites/{id}/join", s.guard(s.join))
	mux.Handle("DELETE /api/invites/{id}", s.guard(s.revoke))
	mux.Handle("GET /api/turn", s.guard(s.turn))
	if s.c.Push != nil {
		s.c.Push.Mount(mux, push.Guard(s.guard))
	}
	if s.c.Media != nil {
		s.c.Media.Mount(mux, s.guard)
	}
	dir := ""
	if s.c.Media != nil {
		dir = s.c.Media.DataDir()
	}
	call := "none"
	switch {
	case s.c.Cloudflare != nil:
		call = "cloudflare"
	case s.c.TurnSecret != "":
		call = "turn"
	case len(s.c.StunURLs) > 0:
		call = "stun"
	}
	admin.Mount(mux, admin.Deps{Store: s.c.Store, Hub: s.c.Hub, RegistrationDefault: s.c.RegistrationDefault,
		DataDir: dir, CallMode: call, WebBuild: s.c.WS.Build, Version: s.c.Version,
		Guard: s.guard, JSON: writeJSON, Err: writeErr, Body: readJSON})
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) { writeErr(w, http.StatusNotFound, "not_found") })
}

// Bootstrap prepares the admin setup token: with ADMIN_SETUP_TOKEN set nothing is stored; otherwise, while no admin
// exists, a fresh one-time token is generated (hash in settings) and the setup link is logged.
func (s *Server) Bootstrap(ctx context.Context) error {
	if s.c.SetupTokenEnv != "" { // a stale generated token must not stay valid next to the env one
		if err := s.c.Store.DeleteSetting(ctx, store.SettingSetupToken); err != nil {
			return err
		}
	}
	has, err := s.c.Store.AdminExists(ctx)
	if err != nil || has {
		return err
	}
	if s.c.SetupTokenEnv != "" {
		slog.Info("no admin yet: register with the ADMIN_SETUP_TOKEN value at /setup")
		return nil
	}
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	tok := b64.EncodeToString(raw)
	h := sha256.Sum256([]byte(tok))
	if err := s.c.Store.SetSetting(ctx, store.SettingSetupToken, h[:]); err != nil {
		return err
	}
	base := strings.TrimRight(s.c.PublicURL, "/")
	if base == "" {
		base = "https://<your-domain>"
	}
	slog.Info("ADMIN SETUP (one-time, valid until the first admin registers): open this link", "url", base+"/setup#"+tok)
	return nil
}

// ---- helpers ----

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}

const maxBody = 16 << 10

// bodyReadTimeout bounds reading a JSON request body.
var bodyReadTimeout = 15 * time.Second

// readJSON decodes a capped JSON body; on failure it writes the error response and returns false.
func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	return readJSONMax(w, r, v, maxBody, bodyReadTimeout)
}

// readJSONMax is readJSON with an explicit body cap and read deadline (the QR move commit carries up to 8 MiB).
func readJSONMax(w http.ResponseWriter, r *http.Request, v any, max int64, timeout time.Duration) bool {
	// A body that trickles in must not hold the goroutine and socket forever (only ReadHeaderTimeout is set server-wide).
	// Unsupported writers (tests with httptest.ResponseRecorder) just skip the deadline.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(timeout))
	r.Body = http.MaxBytesReader(w, r.Body, max)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeErr(w, http.StatusRequestEntityTooLarge, "too_large")
		} else {
			writeErr(w, http.StatusBadRequest, "bad_request")
		}
		return false
	}
	return true
}

// ip is the rate-limit key of the request's client: the address chosen by ClientIPCF, validated (a header value that is not
// an IP falls back to the peer address) and, for IPv6, reduced to its /64 so that one customer prefix is one bucket.
func (s *Server) ip(r *http.Request) string {
	c := ClientIPCF(r.RemoteAddr, r.Header.Get("X-Forwarded-For"), r.Header.Get("CF-Connecting-IP"), s.c.TrustProxy, s.c.TrustCFConnectingIP)
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		peer = r.RemoteAddr
	}
	return limitKey(c, peer)
}

// limitKey canonicalises an address for rate limiting: IPv4 (and IPv4-mapped IPv6) as dotted quad, IPv6 masked to /64; an
// unparsable chosen address is replaced by the peer address (itself kept verbatim if unparsable).
func limitKey(chosen, peer string) string {
	ip := net.ParseIP(chosen)
	if ip == nil {
		if ip = net.ParseIP(peer); ip == nil {
			return peer
		}
	}
	if v4 := ip.To4(); v4 != nil {
		return v4.String()
	}
	return ip.Mask(net.CIDRMask(64, 128)).String()
}

// ClientIP returns the client address for rate limiting (no CF-Connecting-IP support; see ClientIPCF).
func ClientIP(remoteAddr, xff string, trust *bool) string {
	return ClientIPCF(remoteAddr, xff, "", trust, false)
}

// ClientIPCF returns the client address for rate limiting. Forwarding headers are used only if trust is true, or if trust is
// nil and the direct peer is loopback/private (RFC1918, unique-local, docker bridge): a public peer cannot spoof its way into
// fresh rate-limit buckets.
//
// With trustCF (TRUST_CF_CONNECTING_IP=true, Cloudflare Tunnel mode) a syntactically valid CF-Connecting-IP wins: Cloudflare
// always overwrites it at the edge, so the client cannot choose it. Otherwise the right-most X-Forwarded-For entry is used
// (the one our own proxy appended; Cloudflare appends the connecting IP, so `spoof, client` yields `client`).
func ClientIPCF(remoteAddr, xff, cfIP string, trust *bool, trustCF bool) string {
	h, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		h = remoteAddr
	}
	use := false
	if trust != nil {
		use = *trust
	} else if ip := net.ParseIP(h); ip != nil {
		use = ip.IsLoopback() || ip.IsPrivate()
	}
	if !use {
		return h
	}
	if trustCF {
		if ip := net.ParseIP(strings.TrimSpace(cfIP)); ip != nil {
			return ip.String()
		}
	}
	if xff != "" {
		parts := strings.Split(xff, ",")
		if v := strings.TrimSpace(parts[len(parts)-1]); v != "" {
			return v
		}
	}
	return h
}

func safeMethod(m string) bool {
	return m == http.MethodGet || m == http.MethodHead || m == http.MethodOptions
}

// originOK enforces the Origin check on state-changing requests.
func (s *Server) originOK(w http.ResponseWriter, r *http.Request) bool {
	if safeMethod(r.Method) || s.c.Auth.OriginAllowed(r) {
		return true
	}
	writeErr(w, http.StatusForbidden, "origin_denied")
	return false
}

// public wraps unauthenticated handlers (Origin check on state-changing methods).
func (s *Server) public(fn http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.originOK(w, r) {
			fn(w, r)
		}
	})
}

// guard wraps authenticated handlers: Origin check, session, per-device rate limit.
func (s *Server) guard(fn func(http.ResponseWriter, *http.Request, store.Principal)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.originOK(w, r) {
			return
		}
		p, err := s.c.Auth.Authenticate(r.Context(), w, r)
		if err != nil {
			if errors.Is(err, auth.ErrUnauthorized) {
				writeErr(w, http.StatusUnauthorized, "unauthorized")
			} else {
				writeErr(w, http.StatusInternalServerError, "internal")
			}
			return
		}
		if !s.c.Limits.API.Allow(p.DeviceID) {
			writeErr(w, http.StatusTooManyRequests, "rate_limited")
			return
		}
		fn(w, r, p)
	})
}

func (s *Server) internal(w http.ResponseWriter, err error) {
	slog.Error("api", "err", err)
	writeErr(w, http.StatusInternalServerError, "internal")
}

func constEq(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }
