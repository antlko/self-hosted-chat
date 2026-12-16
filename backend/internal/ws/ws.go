// Package ws serves the WebSocket sync protocol (docs/BACKEND.md).
package ws

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"hash/fnv"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/time/rate"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/metrics"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
)

// Options configures the handler; zero values pick defaults.
type Options struct {
	Store       *store.Store
	Hub         *hub.Hub
	Auth        *auth.Service
	QueueLen    int           // per-connection bounded send queue (default 256)
	IdleTimeout time.Duration // drop connections silent for this long (default 60 s)
	FrameRate   rate.Limit    // frames/s per connection (default 30)
	FrameBurst  int           // default 60
	MaxStrikes  int           // rate-limit violations before the connection is closed (default 100)
	HelloRate   rate.Limit    // hello frames per second per connection (default 1/30 s, i.e. ~2/min)
	HelloBurst  int           // default 2
	// HelloDeadline: a connection that has not sent its first hello this long after the upgrade is closed (1008). Pings do
	// not extend it. Default 15 s.
	HelloDeadline time.Duration
	// SendBytesPerHour / SendBytesBurst: per-DEVICE byte budget (shared by all of its connections) for the payload of `send`
	// and `send_dm` frames: a token bucket refilled at SendBytesPerHour per hour, SendBytesBurst deep. Defaults 32 MiB / 16 MiB.
	// Over budget the frame is answered with error `rate_limited` (ref = clientMsgId / the frame ref) and not stored.
	SendBytesPerHour int
	SendBytesBurst   int
	// Build (optional) is the id of the web app build this server embeds (webui.BuildID); announced in `welcome` so an installed app can
	// tell it is outdated even when its service worker never updates.
	Build string
	// Presence (optional) records last-activity times (docs/decisions/ADR-003-presence.md).
	Presence ActivityRecorder
}

// ActivityRecorder is implemented by presence.Service: Activity is called for every inbound frame (the implementation throttles
// its writes), Closed once when a connection ends.
type ActivityRecorder interface {
	Activity(deviceID string)
	Closed(deviceID string)
}

// Handler is the /ws endpoint.
type Handler struct {
	o     Options
	locks [256]sync.Mutex // per-chat send serialisation so fan-out order equals seq order
	// sendBytes is the per-device byte budget of send/send_dm payloads (keyed by device id, shared by all its connections).
	sendBytes *ratelimit.Limiter
}

var b64 = base64.RawURLEncoding

// New builds a Handler.
func New(o Options) *Handler {
	if o.QueueLen == 0 {
		o.QueueLen = 256
	}
	if o.IdleTimeout == 0 {
		o.IdleTimeout = 60 * time.Second
	}
	if o.FrameRate == 0 {
		o.FrameRate = 30
	}
	if o.FrameBurst == 0 {
		o.FrameBurst = 60
	}
	if o.MaxStrikes == 0 {
		o.MaxStrikes = 100
	}
	if o.HelloRate == 0 {
		o.HelloRate = rate.Every(30 * time.Second)
	}
	if o.HelloBurst == 0 {
		o.HelloBurst = 2
	}
	if o.SendBytesPerHour == 0 {
		o.SendBytesPerHour = 32 << 20
	}
	if o.SendBytesBurst == 0 {
		o.SendBytesBurst = 16 << 20
	}
	if o.HelloDeadline == 0 {
		o.HelloDeadline = 15 * time.Second
	}
	return &Handler{o: o, sendBytes: ratelimit.New(o.SendBytesPerHour, time.Hour, o.SendBytesBurst)}
}

func (h *Handler) chatLock(chatID string) *sync.Mutex {
	f := fnv.New32a()
	_, _ = f.Write([]byte(chatID))
	return &h.locks[f.Sum32()%uint32(len(h.locks))]
}

type conn struct {
	h       *Handler
	ws      *websocket.Conn
	ctx     context.Context
	cl      *hub.Client
	p       store.Principal
	hello   bool
	revoked bool // the first-hello session re-check failed: readLoop closes the socket
	strike  int
	typedAt time.Time // last typing frame handled on this socket (1 per typingGap)
	tokHash []byte    // session token hash Authenticate used; re-checked on the first hello
}

// ServeHTTP authenticates (cookie + Origin) and upgrades.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !h.o.Auth.OriginAllowed(r) {
		http.Error(w, `{"error":"origin_denied"}`, http.StatusForbidden)
		return
	}
	p, err := h.o.Auth.Authenticate(r.Context(), w, r)
	if err != nil {
		code := http.StatusUnauthorized
		if !errors.Is(err, auth.ErrUnauthorized) {
			code = http.StatusInternalServerError
		}
		http.Error(w, `{"error":"unauthorized"}`, code)
		return
	}
	// Origin was verified above, so the library's own (host-only) check is skipped.
	wsc, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	metrics.C.WSConnects.Add(1)
	wsc.SetReadLimit(MaxFrame)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cl := hub.NewClient(p.UserID, p.DeviceID, h.o.QueueLen, cancel)
	c := &conn{h: h, ws: wsc, ctx: ctx, cl: cl, p: p}
	c.tokHash, _ = h.o.Auth.TokenHash(r)
	defer h.o.Hub.Unregister(cl)
	defer cl.Close()
	if pr := h.o.Presence; pr != nil {
		defer pr.Closed(p.DeviceID)
	}

	go c.writer()
	cl.Send(enc(struct {
		T          string `json:"t"`
		ServerTime int64  `json:"serverTime"`
		UserID     string `json:"userId"`
		DeviceID   string `json:"deviceId"`
		Build      string `json:"build,omitempty"`
	}{"welcome", time.Now().UnixMilli(), p.UserID, p.DeviceID, h.o.Build}))
	c.readLoop()
}

func (c *conn) writer() {
	for {
		select {
		case b := <-c.cl.Out():
			wctx, cancel := context.WithTimeout(c.ctx, 10*time.Second)
			err := c.ws.Write(wctx, websocket.MessageText, b)
			cancel()
			if err != nil {
				c.cl.Close()
				return
			}
			metrics.C.WSBytesOut.Add(int64(len(b)))
		case <-c.cl.Done():
			return
		}
	}
}

func (c *conn) readLoop() {
	lim := rate.NewLimiter(c.h.o.FrameRate, c.h.o.FrameBurst)
	// sync_more is a request/response pull driven by the client's own round trips; it gets its own, larger bucket so
	// a 100k-message catch-up (200 pages) is not throttled to the general 30 frames/s.
	syncLim := rate.NewLimiter(500, 500)
	helloLim := rate.NewLimiter(c.h.o.HelloRate, c.h.o.HelloBurst) // hello runs several queries: keep it scarce
	// Idle drop: any inbound frame (including app-level ping) resets the timer. A plain read deadline would kill the
	// socket without a close frame, so the timer closes with a proper status instead.
	idle := time.AfterFunc(c.h.o.IdleTimeout, func() {
		_ = c.ws.Close(websocket.StatusPolicyViolation, "idle")
		c.cl.Close()
	})
	defer idle.Stop()
	// A socket is only registered in the hub (and so reachable by DropUser) on its first hello: without a deadline a
	// silent socket could outlive a disable/logout and would not count against the per-user cap.
	helloDL := time.AfterFunc(c.h.o.HelloDeadline, func() {
		_ = c.ws.Close(websocket.StatusPolicyViolation, "hello timeout")
		c.cl.Close()
	})
	defer helloDL.Stop()
	for {
		typ, data, err := c.ws.Read(c.ctx)
		if err != nil {
			if c.ctx.Err() != nil { // dropped (slow consumer, disabled, logout): do not wait for a handshake
				c.ws.CloseNow()
			} else {
				_ = c.ws.Close(websocket.CloseStatus(err), "")
			}
			return
		}
		idle.Reset(c.h.o.IdleTimeout)
		metrics.C.WSBytesIn.Add(int64(len(data)))
		c.cl.Touch()
		if pr := c.h.o.Presence; pr != nil {
			pr.Activity(c.p.DeviceID)
		}
		if typ != websocket.MessageText {
			_ = c.ws.Close(websocket.StatusUnsupportedData, "text frames only")
			return
		}
		var f inFrame
		if err := json.Unmarshal(data, &f); err != nil {
			c.reply(ErrorFrame("bad_frame", ""))
			continue
		}
		l := lim
		if f.T == "sync_more" {
			l = syncLim
		}
		if f.T == "hello" && !helloLim.Allow() {
			metrics.C.RateLimited.Add(1)
			c.reply(ErrorFrame("rate_limited", f.Ref))
			continue
		}
		if !l.Allow() {
			if c.strike++; c.strike > c.h.o.MaxStrikes {
				_ = c.ws.Close(websocket.StatusPolicyViolation, "rate limit")
				return
			}
			metrics.C.RateLimited.Add(1)
			c.reply(ErrorFrame("rate_limited", f.Ref))
			continue
		}
		if f.T == "hello" {
			helloDL.Stop()
		}
		c.dispatch(f)
		if c.revoked {
			_ = c.ws.Close(websocket.StatusPolicyViolation, "session")
			return
		}
	}
}

func (c *conn) reply(b []byte) { c.cl.Send(b) }
func (c *conn) fail(code, ref string) {
	if code == "rate_limited" {
		metrics.C.RateLimited.Add(1)
	}
	c.reply(ErrorFrame(code, ref))
}

func (c *conn) dispatch(f inFrame) {
	ctx, cancel := context.WithTimeout(c.ctx, 20*time.Second)
	defer cancel()
	if f.T == "ping" {
		c.reply([]byte(`{"t":"pong"}`))
		return
	}
	if f.T == "hello" {
		c.doHello(ctx, f)
		return
	}
	if !c.hello {
		c.fail("not_ready", f.Ref)
		return
	}
	switch f.T {
	case "send":
		c.doSend(ctx, f)
	case "ack":
		c.doCursor(ctx, f, f.DeliveredSeq, 0)
	case "read":
		c.doCursor(ctx, f, 0, f.ReadSeq)
	case "dm_ack":
		if len(f.IDs) > 1000 {
			c.fail("bad_request", f.Ref)
			return
		}
		if err := c.h.o.Store.AckDMs(ctx, c.p.DeviceID, f.IDs); err != nil {
			c.internal(err, f.Ref)
		}
	case "sync_more":
		c.doSyncMore(ctx, f)
	case "send_dm":
		c.doSendDM(ctx, f)
	case "call":
		c.doCall(ctx, f)
	case "call_seen":
		c.doCallSeen(f)
	case "typing":
		c.doTyping(ctx, f)
	default:
		c.fail("unknown_frame", f.Ref)
	}
}

func (c *conn) internal(err error, ref string) {
	if c.ctx.Err() == nil {
		slog.Error("ws internal", "err", err)
	}
	c.fail("internal", ref)
}

func (c *conn) doHello(ctx context.Context, f inFrame) {
	st := c.h.o.Store
	if len(f.Caps) <= 8 { // optional capability list; unknown entries are ignored, an absurd list is treated as none
		cs := false
		for _, x := range f.Caps {
			cs = cs || x == "cs"
		}
		c.cl.SetCallSeen(cs)
	}
	if !c.hello {
		c.hello = true
		c.h.o.Hub.Register(c.cl) // register first so nothing is missed; the client dedups by id/seq
		// The session may have been revoked (logout, disable) between the upgrade and now, when DropUser could not reach
		// this unregistered socket. Registered first, so a later DropUser reaches us; this check covers the earlier one.
		if err := c.h.o.Auth.Recheck(ctx, c.tokHash); err != nil {
			if !errors.Is(err, auth.ErrUnauthorized) && c.ctx.Err() == nil {
				slog.Error("ws hello session check", "err", err)
			}
			c.revoked = true
			return
		}
	}
	cursors := map[string]int64{}
	for _, pr := range f.Cursors {
		if len(pr) != 2 {
			continue
		}
		var id string
		var seq int64
		if json.Unmarshal(pr[0], &id) != nil || json.Unmarshal(pr[1], &seq) != nil {
			continue
		}
		if id, ok := store.NormUUID(id); ok && seq > 0 {
			cursors[id] = seq
		}
	}
	// 1. pending to-device messages (sender keys) so msgs can be decrypted on arrival
	dms, err := st.PendingDMs(ctx, c.p.DeviceID, 2000)
	if err != nil {
		c.internal(err, f.Ref)
		return
	}
	for _, d := range dms {
		if !c.cl.Wait(ctx, dmFrame(d)) {
			return
		}
	}
	// 2. chat_state per chat
	states, err := st.ChatStates(ctx, c.p.UserID)
	if err != nil {
		c.internal(err, f.Ref)
		return
	}
	for _, cs := range states {
		if !c.cl.Wait(ctx, ChatStateFrame(cs)) {
			return
		}
	}
	// 3. first msgs batch for chats ahead of the client's cursor
	for _, cs := range states {
		cur := max(cursors[cs.ID], cs.JoinedSeq)
		if cs.LastSeq <= cur {
			continue
		}
		items, more, err := st.Messages(ctx, cs.ID, c.p.UserID, cur)
		if err != nil {
			c.internal(err, f.Ref)
			return
		}
		if len(items) > 0 && !c.cl.Wait(ctx, msgsFrame(cs.ID, items, more)) {
			return
		}
	}
}

func (c *conn) doSyncMore(ctx context.Context, f inFrame) {
	chatID, ok := store.NormUUID(f.ChatID)
	if !ok || f.AfterSeq < 0 {
		c.fail("bad_request", f.Ref)
		return
	}
	items, more, err := c.h.o.Store.Messages(ctx, chatID, c.p.UserID, f.AfterSeq)
	if err != nil {
		c.internal(err, f.Ref)
		return
	}
	// A non-member gets an empty page (indistinguishable from an empty chat) plus an error.
	if ok, _ := c.h.o.Store.IsActiveMember(ctx, chatID, c.p.UserID); !ok {
		c.fail("not_member", f.Ref)
		return
	}
	c.cl.Wait(ctx, msgsFrame(chatID, items, more))
}

func (c *conn) doSend(ctx context.Context, f inFrame) {
	ref := f.Ref
	if ref == "" {
		ref = f.ClientMsgID
	}
	chatID, ok1 := store.NormUUID(f.ChatID)
	mid, ok2 := store.NormUUID(f.ClientMsgID)
	env, err := b64.DecodeString(f.Envelope)
	if !ok1 || !ok2 || err != nil || len(env) < MinEnvelope || env[0] != EnvelopeVer {
		c.fail("bad_request", ref)
		return
	}
	if len(env) > MaxEnvelope {
		c.fail("too_large", ref)
		return
	}
	if !c.h.sendBytes.AllowN(c.p.DeviceID, len(env)) { // the web client keeps the outbox entry and retries after a back-off
		c.fail("rate_limited", ref)
		return
	}
	st := c.h.o.Store
	mu := c.h.chatLock(chatID)
	mu.Lock()
	defer mu.Unlock()
	res, err := st.SendMessage(ctx, chatID, c.p.UserID, c.p.DeviceID, mid, env)
	switch {
	case errors.Is(err, store.ErrNotMember):
		c.fail("not_member", ref)
		return
	case errors.Is(err, store.ErrConflict):
		c.fail("conflict", ref)
		return
	case err != nil:
		c.internal(err, ref)
		return
	}
	c.reply(enc(struct {
		T           string `json:"t"`
		ClientMsgID string `json:"clientMsgId"`
		ChatID      string `json:"chatId"`
		Seq         int64  `json:"seq"`
		TS          int64  `json:"ts"`
	}{"sent", mid, chatID, res.Seq, res.TS}))
	if res.Dup {
		return
	}
	metrics.C.Messages.Add(1)
	// Only members that joined before this seq may see it (a join racing the send must not leak message N).
	members, err := st.ActiveMemberIDsAfter(ctx, chatID, res.Seq)
	if err != nil {
		slog.Error("ws fanout members", "err", err)
		return
	}
	frame := msgFrame(chatID, store.Msg{Seq: res.Seq, From: c.p.DeviceID, ClientMsgID: mid, Envelope: env, TS: res.TS})
	for _, u := range members {
		c.h.o.Hub.SendUser(u, frame, c.cl)
	}
}

func (c *conn) doCursor(ctx context.Context, f inFrame, delivered, read int64) {
	chatID, ok := store.NormUUID(f.ChatID)
	if !ok || delivered < 0 || read < 0 {
		c.fail("bad_request", f.Ref)
		return
	}
	cur, changed, err := c.h.o.Store.SetCursors(ctx, chatID, c.p.UserID, delivered, read)
	switch {
	case errors.Is(err, store.ErrNotMember):
		c.fail("not_member", f.Ref)
		return
	case errors.Is(err, store.ErrCursor):
		c.fail("invalid_cursor", f.Ref)
		return
	case err != nil:
		c.internal(err, f.Ref)
		return
	}
	if !changed {
		return
	}
	members, err := c.h.o.Store.ActiveMemberIDsAfter(ctx, chatID, cur.Delivered)
	if err != nil {
		return
	}
	frame := receiptFrame(chatID, c.p.UserID, cur)
	self := false
	for _, u := range members {
		self = self || u == c.p.UserID
		c.h.o.Hub.SendUser(u, frame, nil)
	}
	if !self { // the actor's own connections always get it
		c.h.o.Hub.SendUser(c.p.UserID, frame, nil)
	}
}

func (c *conn) doSendDM(ctx context.Context, f inFrame) {
	chatID, ok1 := store.NormUUID(f.ChatID)
	to, ok2 := store.NormUUID(f.ToDevice)
	payload, err := b64.DecodeString(f.Payload)
	if !ok1 || !ok2 || err != nil || len(payload) == 0 {
		c.fail("bad_request", f.Ref)
		return
	}
	if len(payload) > MaxDMPayload {
		c.fail("too_large", f.Ref)
		return
	}
	if !c.h.sendBytes.AllowN(c.p.DeviceID, len(payload)) {
		c.fail("rate_limited", f.Ref)
		return
	}
	id, toUser, err := c.h.o.Store.AddDM(ctx, chatID, c.p.UserID, c.p.DeviceID, to, payload)
	switch {
	case errors.Is(err, store.ErrNotMember):
		c.fail("not_member", f.Ref)
		return
	case errors.Is(err, store.ErrQueueFull):
		c.fail("queue_full", f.Ref)
		return
	case err != nil:
		c.internal(err, f.Ref)
		return
	}
	metrics.C.DMs.Add(1)
	c.h.o.Hub.SendDevice(toUser, to, dmFrame(store.DM{ID: id, From: c.p.DeviceID, ChatID: chatID, Payload: payload}))
}

// doCall relays an ephemeral call frame. It is never stored; an offline peer is silently dropped (no presence leak).
func (c *conn) doCall(ctx context.Context, f inFrame) {
	to, ok := store.NormUUID(f.ToUser)
	blob, err := b64.DecodeString(f.Blob)
	if !ok || err != nil || len(blob) == 0 || len(f.CallID) == 0 || len(f.CallID) > 64 {
		c.fail("bad_request", f.Ref)
		return
	}
	if len(blob) > MaxCallBlob {
		c.fail("too_large", f.Ref)
		return
	}
	shared, err := c.h.o.Store.SharesDirectChat(ctx, c.p.UserID, to)
	if err != nil {
		c.internal(err, f.Ref)
		return
	}
	if !shared {
		c.fail("forbidden", f.Ref)
		return
	}
	c.h.o.Hub.SendUser(to, enc(struct {
		T        string    `json:"t"`
		FromUser string    `json:"fromUser"`
		FromDev  string    `json:"fromDevice"`
		CallID   string    `json:"callId"`
		Blob     store.B64 `json:"blob"`
	}{"call", c.p.UserID, c.p.DeviceID, f.CallID, blob}), nil)
}

// doCallSeen handles the transport ack of a `call` frame: it cancels the wake-up push timer of that call for this user (never
// anyone else's). Never answered; malformed input (size, characters) is ignored silently. The general per-connection frame
// limiter applies before this point.
func (c *conn) doCallSeen(f inFrame) {
	if !validCallID(f.CallID) {
		return
	}
	c.h.o.Hub.CallSeen(c.p.UserID, f.CallID)
}

// validCallID: 1..64 characters of the url-safe base64 alphabet (what the web client generates) plus '.' '_' '-' ':' for
// other clients; no whitespace, quotes or control characters.
func validCallID(id string) bool {
	if len(id) == 0 || len(id) > hub.MaxCallIDLen {
		return false
	}
	for i := 0; i < len(id); i++ {
		ch := id[i]
		if !(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '-' || ch == '_' || ch == '.' || ch == ':') {
			return false
		}
	}
	return true
}

// typingGap is the minimum gap between typing frames handled per socket; faster ones are dropped silently (no strike).
const typingGap = time.Second

// doTyping relays "this user is typing in a direct chat" to the peer. Ephemeral and metadata-only (no content): never stored,
// never answered (no error, so nothing leaks about the peer), never a Web Push. Allowed only when both sides show presence
// (docs/decisions/ADR-004-typing.md); everything else is dropped silently.
func (c *conn) doTyping(ctx context.Context, f inFrame) {
	now := time.Now()
	if now.Sub(c.typedAt) < typingGap {
		return
	}
	chatID, ok := store.NormUUID(f.ChatID)
	if !ok {
		return
	}
	c.typedAt = now
	peer, ok, err := c.h.o.Store.TypingPeer(ctx, c.p.UserID, chatID)
	if err != nil || !ok {
		return
	}
	c.h.o.Hub.SendLive(peer, enc(struct {
		T      string `json:"t"`
		ChatID string `json:"chatId"`
		UserID string `json:"userId"`
	}{"typing", chatID, c.p.UserID}))
}
