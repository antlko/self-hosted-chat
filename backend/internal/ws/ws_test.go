package ws_test

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
	"self-hosted-chat/internal/ws"
)

var bg = context.Background()

type env struct {
	t   *testing.T
	st  *store.Store
	hub *hub.Hub
	srv *httptest.Server
}

func newEnv(t *testing.T, o ws.Options) *env {
	st := storetest.New(t)
	h := hub.New()
	o.Store, o.Hub, o.Auth = st, h, &auth.Service{Store: st, InsecureCookie: true}
	if o.FrameRate == 0 {
		o.FrameRate, o.FrameBurst = 5000, 5000
	}
	mux := http.NewServeMux()
	mux.Handle("GET /ws", ws.New(o))
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return &env{t, st, h, srv}
}

// client reads frames in a goroutine: a context timeout on coder/websocket Read would close the connection.
type client struct {
	t   *testing.T
	c   *websocket.Conn
	ch  chan map[string]any
	err chan error
}

func (e *env) dialErr(u *storetest.User, origin string) (*websocket.Conn, *http.Response, error) {
	hd := http.Header{}
	if u != nil {
		hd.Set("Cookie", auth.CookieName+"="+u.Token)
	}
	if origin != "" {
		hd.Set("Origin", origin)
	}
	c, resp, err := websocket.Dial(bg, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: hd})
	if c != nil {
		c.SetReadLimit(8 << 20)
	}
	return c, resp, err
}

func (e *env) dial(u *storetest.User) *client {
	e.t.Helper()
	c, _, err := e.dialErr(u, e.srv.URL)
	if err != nil {
		e.t.Fatal(err)
	}
	cl := &client{t: e.t, c: c, ch: make(chan map[string]any, 100000), err: make(chan error, 1)}
	go func() {
		for {
			_, b, err := c.Read(bg)
			if err != nil {
				cl.err <- err
				return
			}
			var m map[string]any
			_ = json.Unmarshal(b, &m)
			cl.ch <- m
		}
	}()
	e.t.Cleanup(func() { c.CloseNow() })
	if f := cl.recv(); f["t"] != "welcome" || f["userId"] != u.UserID {
		e.t.Fatalf("welcome: %v", f)
	}
	return cl
}

func (c *client) write(v map[string]any) {
	c.t.Helper()
	b, _ := json.Marshal(v)
	if err := c.c.Write(bg, websocket.MessageText, b); err != nil {
		c.t.Fatal(err)
	}
}

func (c *client) recvWithin(d time.Duration) (map[string]any, error) {
	select {
	case m := <-c.ch:
		return m, nil
	case err := <-c.err:
		c.err <- err // sticky
		return nil, err
	case <-time.After(d):
		return nil, context.DeadlineExceeded
	}
}

func (c *client) recv() map[string]any {
	c.t.Helper()
	m, err := c.recvWithin(5 * time.Second)
	if err != nil {
		c.t.Fatalf("recv: %v", err)
	}
	return m
}

// expect skips nothing: the next frame must have type typ.
func (c *client) expect(typ string) map[string]any {
	c.t.Helper()
	m := c.recv()
	if m["t"] != typ {
		c.t.Fatalf("want %s got %v", typ, m)
	}
	return m
}

func (c *client) silent(d time.Duration) {
	c.t.Helper()
	if m, err := c.recvWithin(d); err == nil {
		c.t.Fatalf("unexpected frame %v", m)
	}
}

func (c *client) hello(cursors ...[]any) {
	c.t.Helper()
	if cursors == nil {
		cursors = [][]any{}
	}
	c.write(map[string]any{"t": "hello", "cursors": cursors})
}

func envelope(n int) string {
	b := make([]byte, n)
	b[0] = 1
	_, _ = rand.Read(b[1:])
	return base64.RawURLEncoding.EncodeToString(b)
}

func (c *client) send(chat, mid string, env string) {
	c.write(map[string]any{"t": "send", "chatId": chat, "clientMsgId": mid, "envelope": env})
}

func group(t *testing.T, e *env, n int) (string, []*storetest.User) { return chatOf(t, e, "group", n) }

func chatOf(t *testing.T, e *env, kind string, n int) (string, []*storetest.User) {
	us := make([]*storetest.User, n)
	for i := range us {
		us[i] = storetest.Register(t, e.st)
	}
	chat, err := e.st.CreateChat(bg, kind, us[0].UserID)
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range us[1:] {
		id := make([]byte, 16)
		_, _ = rand.Read(id)
		if err := e.st.CreateInvite(bg, id, chat, us[0].UserID, time.Hour); err != nil {
			t.Fatal(err)
		}
		if _, err := e.st.JoinInvite(bg, id, u.UserID, make([]byte, 32)); err != nil {
			t.Fatal(err)
		}
	}
	return chat, us
}

func num(m map[string]any, k string) int64 { return int64(m[k].(float64)) }

func TestSendAckFanoutAndIdempotency(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 3)
	a, b, c := e.dial(us[0]), e.dial(us[1]), e.dial(us[2])
	for _, x := range []*client{a, b, c} {
		x.hello()
		x.expect("chat_state")
	}
	mid := store.NewUUID()
	env1 := envelope(120)
	a.send(chat, mid, env1)
	sent := a.expect("sent")
	if num(sent, "seq") != 1 || sent["clientMsgId"] != mid || sent["chatId"] != chat {
		t.Fatalf("sent: %v", sent)
	}
	for _, x := range []*client{b, c} {
		m := x.expect("msg")
		if num(m, "seq") != 1 || m["envelope"] != env1 || m["from"] != us[0].DeviceID || m["clientMsgId"] != mid {
			t.Fatalf("msg: %v", m)
		}
	}
	// Retry of the same clientMsgId: same seq acknowledged, no second fan-out.
	a.send(chat, mid, env1)
	if again := a.expect("sent"); num(again, "seq") != 1 {
		t.Fatalf("dup seq: %v", again)
	}
	b.silent(300 * time.Millisecond)
	a.send(chat, store.NewUUID(), envelope(120))
	if s2 := a.expect("sent"); num(s2, "seq") != 2 {
		t.Fatalf("second seq: %v", s2)
	}
	if m := b.expect("msg"); num(m, "seq") != 2 {
		t.Fatal("order")
	}
	// Bad frames are rejected with codes, not dropped silently.
	a.write(map[string]any{"t": "send", "chatId": chat, "clientMsgId": store.NewUUID(), "envelope": base64.RawURLEncoding.EncodeToString([]byte{2, 1, 0})})
	if m := a.expect("error"); m["code"] != "bad_request" {
		t.Fatal(m)
	}
	a.send(chat, store.NewUUID(), envelope(ws.MaxEnvelope+10))
	if m := a.expect("error"); m["code"] != "too_large" {
		t.Fatal(m)
	}
}

func TestNonMemberCannotSendReadOrSubscribe(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 2)
	out := storetest.Register(t, e.st)
	a := e.dial(us[0])
	a.hello()
	a.expect("chat_state")
	o := e.dial(out)
	o.hello([]any{chat, 0})
	o.silent(200 * time.Millisecond) // no chat_state, no msgs
	o.send(chat, store.NewUUID(), envelope(100))
	if m := o.expect("error"); m["code"] != "not_member" {
		t.Fatal(m)
	}
	o.write(map[string]any{"t": "sync_more", "chatId": chat, "afterSeq": 0})
	if m := o.expect("error"); m["code"] != "not_member" {
		t.Fatal(m)
	}
	o.write(map[string]any{"t": "ack", "chatId": chat, "deliveredSeq": 0})
	if m := o.expect("error"); m["code"] != "not_member" {
		t.Fatal(m)
	}
	a.send(chat, store.NewUUID(), envelope(100))
	a.expect("sent")
	o.silent(300 * time.Millisecond) // live fan-out never reaches a non-member
	if n, _, _ := e.st.Messages(bg, chat, out.UserID, 0); len(n) != 0 {
		t.Fatal("db read leaked")
	}
}

func seed(t *testing.T, e *env, chat, dev string, n int) {
	if _, err := e.st.Pool.Exec(bg, `INSERT INTO messages(chat_id,seq,sender_device_id,client_msg_id,envelope)
		SELECT $1, g, $2, gen_random_uuid(), '\x01'::bytea FROM generate_series(1,$3) g`, chat, dev, n); err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.Pool.Exec(bg, `UPDATE chats SET last_seq=$2 WHERE id=$1`, chat, n); err != nil {
		t.Fatal(err)
	}
}

func seqs(m map[string]any) []int64 {
	var out []int64
	for _, it := range m["items"].([]any) {
		out = append(out, int64(it.(map[string]any)["seq"].(float64)))
	}
	return out
}

func TestCatchupPagingAndReconnectMidStream(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 2)
	seed(t, e, chat, us[0].DeviceID, 1300)

	// Stale cursor (100): all of 101..1300 in order with no duplicates, paged by 500 via sync_more.
	b := e.dial(us[1])
	b.hello([]any{chat, 100})
	if cs := b.expect("chat_state"); num(cs, "lastSeq") != 1300 {
		t.Fatal(cs)
	}
	var got []int64
	m := b.expect("msgs")
	for {
		s := seqs(m)
		if len(s) > 500 {
			t.Fatalf("batch %d", len(s))
		}
		got = append(got, s...)
		if !m["hasMore"].(bool) {
			break
		}
		b.write(map[string]any{"t": "sync_more", "chatId": chat, "afterSeq": got[len(got)-1]})
		m = b.expect("msgs")
	}
	if len(got) != 1200 {
		t.Fatalf("got %d", len(got))
	}
	for i, q := range got {
		if q != int64(101+i) {
			t.Fatalf("order/dup at %d: %d", i, q)
		}
	}

	// Reconnect mid-stream: take one batch, drop the socket, resume from the last seq seen.
	b2 := e.dial(us[1])
	b2.hello([]any{chat, 0})
	b2.expect("chat_state")
	first := seqs(b2.expect("msgs"))
	b2.c.CloseNow()
	last := first[len(first)-1]
	b3 := e.dial(us[1])
	b3.hello([]any{chat, last})
	b3.expect("chat_state")
	rest := seqs(b3.expect("msgs"))
	if rest[0] != last+1 {
		t.Fatalf("resume at %d, want %d", rest[0], last+1)
	}
	// Up-to-date client: no msgs frame at all.
	b4 := e.dial(us[1])
	b4.hello([]any{chat, 1300})
	b4.expect("chat_state")
	b4.silent(200 * time.Millisecond)
}

func TestReceiptsFanoutAndMonotonic(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 2)
	a, b := e.dial(us[0]), e.dial(us[1])
	a.hello()
	a.expect("chat_state")
	b.hello()
	b.expect("chat_state")
	for i := 0; i < 5; i++ {
		a.send(chat, store.NewUUID(), envelope(100))
		a.expect("sent")
		b.expect("msg")
	}
	b.write(map[string]any{"t": "ack", "chatId": chat, "deliveredSeq": 3})
	r := a.expect("receipt")
	if num(r, "deliveredSeq") != 3 || num(r, "readSeq") != 0 || r["userId"] != us[1].UserID {
		t.Fatalf("%v", r)
	}
	b.expect("receipt")                                                    // fan-out also reaches the acking user's own connections
	b.write(map[string]any{"t": "ack", "chatId": chat, "deliveredSeq": 2}) // regress: no change, no receipt
	a.silent(300 * time.Millisecond)
	b.write(map[string]any{"t": "read", "chatId": chat, "readSeq": 4})
	r = a.expect("receipt")
	if num(r, "readSeq") != 4 || num(r, "deliveredSeq") != 4 {
		t.Fatalf("%v", r)
	}
	b.write(map[string]any{"t": "ack", "chatId": chat, "deliveredSeq": 6}) // beyond last_seq
	for {
		m := b.recv()
		if m["t"] == "error" {
			if m["code"] != "invalid_cursor" {
				t.Fatal(m)
			}
			break
		}
	}
	b.write(map[string]any{"t": "read", "chatId": chat, "readSeq": 99})
	for {
		if m := b.recv(); m["t"] == "error" {
			break
		}
	}
	// Persisted cursors are visible in chat_state.
	a2 := e.dial(us[0])
	a2.hello()
	cs := a2.expect("chat_state")
	for _, mm := range cs["members"].([]any) {
		mm := mm.(map[string]any)
		if mm["userId"] == us[1].UserID && (num(mm, "readSeq") != 4 || num(mm, "deliveredSeq") != 4) {
			t.Fatalf("member cursors: %v", mm)
		}
	}
}

func TestDeviceMessagesDeliveredBeforeMsgsAndAcked(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 2)
	a := e.dial(us[0])
	a.hello()
	a.expect("chat_state")
	// B is offline: store-and-forward the sender key, then send a message.
	for i := 0; i < 3; i++ {
		a.write(map[string]any{"t": "send_dm", "toDevice": us[1].DeviceID, "chatId": chat, "payload": envelope(50)})
	}
	a.send(chat, store.NewUUID(), envelope(100))
	a.expect("sent")

	b := e.dial(us[1])
	b.hello([]any{chat, 0})
	var order []string
	var dmIDs []any
	for len(order) < 5 {
		m := b.recv()
		order = append(order, m["t"].(string))
		if m["t"] == "dm" {
			dmIDs = append(dmIDs, m["id"])
			if m["from"] != us[0].DeviceID || m["chatId"] != chat {
				t.Fatalf("dm: %v", m)
			}
		}
	}
	want := []string{"dm", "dm", "dm", "chat_state", "msgs"}
	if strings.Join(order, ",") != strings.Join(want, ",") {
		t.Fatalf("order %v", order)
	}
	// Ack two; only the third is redelivered on the next hello.
	b.write(map[string]any{"t": "dm_ack", "ids": dmIDs[:2]})
	b.c.CloseNow()
	storetest.Eventually(t, 2*time.Second, func() bool {
		p, _ := e.st.PendingDMs(bg, us[1].DeviceID, 10)
		return len(p) == 1
	}, "ack deletes rows")
	b2 := e.dial(us[1])
	b2.hello([]any{chat, 1})
	m := b2.expect("dm")
	if m["id"] != dmIDs[2] {
		t.Fatalf("%v", m)
	}
	// Live forwarding to an online recipient.
	a.write(map[string]any{"t": "send_dm", "toDevice": us[1].DeviceID, "chatId": chat, "payload": envelope(10)})
	// The hello of b2 may still be flushing its chat_state/msgs frames: skip those, the live dm is the next "dm".
	var live map[string]any
	for i := 0; i < 5 && live == nil; i++ {
		if x := b2.recv(); x["t"] == "dm" {
			live = x
		}
	}
	if live == nil || live["id"] == m["id"] {
		t.Fatalf("live dm: %v", live)
	}
	// A non-member cannot send a DM into the chat.
	o := storetest.Register(t, e.st)
	oc := e.dial(o)
	oc.hello()
	oc.write(map[string]any{"t": "send_dm", "toDevice": us[1].DeviceID, "chatId": chat, "payload": envelope(10)})
	if x := oc.expect("error"); x["code"] != "not_member" {
		t.Fatal(x)
	}
}

func TestSlowConsumerDroppedWithoutBlockingOthers(t *testing.T) {
	e := newEnv(t, ws.Options{QueueLen: 4})
	chat, us := group(t, e, 3)
	a, fast := e.dial(us[0]), e.dial(us[2])
	for _, x := range []*client{a, fast} {
		x.hello()
		x.expect("chat_state")
	}
	// The slow consumer completes the handshake and hello but then never reads again.
	sc, _, err := e.dialErr(us[1], e.srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer sc.CloseNow()
	if err := sc.Write(bg, websocket.MessageText, []byte(`{"t":"hello","cursors":[]}`)); err != nil {
		t.Fatal(err)
	}
	storetest.Eventually(t, 2*time.Second, func() bool { return e.hub.Online(us[1].UserID) == 1 }, "slow registered")
	const n = 150
	var wg sync.WaitGroup
	wg.Add(1)
	got := 0
	go func() { // fast consumer keeps up
		defer wg.Done()
		for got < n {
			m, err := fast.recvWithin(20 * time.Second)
			if err != nil {
				return
			}
			if m["t"] == "msg" {
				got++
			}
		}
	}()
	start := time.Now()
	for i := 0; i < n; i++ { // slow never reads
		a.send(chat, store.NewUUID(), envelope(ws.MaxEnvelope-100))
		a.expect("sent")
	}
	wg.Wait()
	if got != n {
		t.Fatalf("fast consumer got %d/%d", got, n)
	}
	if time.Since(start) > 30*time.Second {
		t.Fatal("senders were blocked")
	}
	storetest.Eventually(t, 5*time.Second, func() bool { return e.hub.Online(us[1].UserID) == 0 }, "slow consumer dropped")
	if e.hub.Online(us[2].UserID) != 1 || e.hub.Online(us[0].UserID) != 1 {
		t.Fatal("healthy connections were dropped")
	}
}

func TestOversizedFrameRejected(t *testing.T) {
	e := newEnv(t, ws.Options{})
	_, us := group(t, e, 2)
	a := e.dial(us[0])
	a.hello()
	a.expect("chat_state")
	big := strings.Repeat("A", ws.MaxFrame+10)
	_ = a.c.Write(bg, websocket.MessageText, []byte(`{"t":"ping","x":"`+big+`"}`))
	_, err := a.recvWithin(3 * time.Second)
	if websocket.CloseStatus(err) != websocket.StatusMessageTooBig {
		t.Fatalf("want 1009, got %v", err)
	}
	storetest.Eventually(t, 2*time.Second, func() bool { return e.hub.Online(us[0].UserID) == 0 }, "unregistered")
}

func TestOriginAndAuthChecks(t *testing.T) {
	e := newEnv(t, ws.Options{})
	_, us := group(t, e, 2)
	for _, tc := range []struct {
		name   string
		u      *storetest.User
		origin string
		status int
	}{
		{"evil origin", us[0], "https://evil.example", 403},
		{"no origin", us[0], "", 403},
		{"no cookie", nil, e.srv.URL, 401},
	} {
		_, resp, err := e.dialErr(tc.u, tc.origin)
		if err == nil || resp == nil || resp.StatusCode != tc.status {
			t.Fatalf("%s: err=%v resp=%v", tc.name, err, resp)
		}
	}
	if c, _, err := e.dialErr(us[0], e.srv.URL); err != nil {
		t.Fatal(err)
	} else {
		c.CloseNow()
	}
	// A revoked session cannot connect.
	h, _ := auth.HashTokenString(us[1].Token)
	_ = e.st.DeleteSession(bg, h)
	if _, resp, err := e.dialErr(us[1], e.srv.URL); err == nil || resp.StatusCode != 401 {
		t.Fatalf("revoked session: %v", err)
	}
}

func TestIdleDropAndPing(t *testing.T) {
	e := newEnv(t, ws.Options{IdleTimeout: 400 * time.Millisecond})
	_, us := group(t, e, 2)
	a := e.dial(us[0])
	for i := 0; i < 5; i++ { // pings keep it alive past the idle timeout
		time.Sleep(150 * time.Millisecond)
		a.write(map[string]any{"t": "ping"})
		a.expect("pong")
	}
	if _, err := a.recvWithin(3 * time.Second); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("idle connection not dropped: %v", err)
	}
}

func TestFrameRateLimit(t *testing.T) {
	e := newEnv(t, ws.Options{FrameRate: 1, FrameBurst: 3, MaxStrikes: 5})
	_, us := group(t, e, 2)
	a := e.dial(us[0])
	for i := 0; i < 8; i++ {
		a.write(map[string]any{"t": "ping", "ref": "r"})
	}
	var pongs, limited int
	for {
		m, err := a.recvWithin(2 * time.Second)
		if err != nil {
			break
		}
		switch {
		case m["t"] == "pong":
			pongs++
		case m["t"] == "error" && m["code"] == "rate_limited":
			limited++
		}
	}
	if pongs < 3 || pongs > 4 || limited < 4 {
		t.Fatalf("pongs=%d limited=%d", pongs, limited)
	}
}

func TestCallRelayEphemeralAndScoped(t *testing.T) {
	e := newEnv(t, ws.Options{})
	_, us := chatOf(t, e, "direct", 2)
	out := storetest.Register(t, e.st)
	a, b, o := e.dial(us[0]), e.dial(us[1]), e.dial(out)
	for _, x := range []*client{a, b, o} {
		x.hello()
	}
	a.expect("chat_state")
	b.expect("chat_state")
	blob := envelope(200)
	a.write(map[string]any{"t": "call", "toUser": us[1].UserID, "callId": "c1", "blob": blob})
	m := b.expect("call")
	if m["blob"] != blob || m["callId"] != "c1" || m["fromUser"] != us[0].UserID {
		t.Fatalf("%v", m)
	}
	a.write(map[string]any{"t": "call", "toUser": out.UserID, "callId": "c2", "blob": blob})
	if x := a.expect("error"); x["code"] != "forbidden" {
		t.Fatal(x)
	}
	o.silent(200 * time.Millisecond)
	// Offline peer: silently dropped (no presence leak) and nothing is stored.
	b.c.CloseNow()
	storetest.Eventually(t, 2*time.Second, func() bool { return e.hub.Online(us[1].UserID) == 0 }, "b offline")
	a.write(map[string]any{"t": "call", "toUser": us[1].UserID, "callId": "c3", "blob": blob})
	a.write(map[string]any{"t": "ping"})
	a.expect("pong")
	if n, _ := e.st.PendingDMs(bg, us[1].DeviceID, 10); len(n) != 0 {
		t.Fatal("call was stored")
	}
}

func TestCallRelayDirectChatsOnly(t *testing.T) {
	e := newEnv(t, ws.Options{})
	_, us := group(t, e, 2) // members of a GROUP only: no calls
	a, b := e.dial(us[0]), e.dial(us[1])
	a.hello()
	b.hello()
	a.expect("chat_state")
	b.expect("chat_state")
	a.write(map[string]any{"t": "call", "toUser": us[1].UserID, "callId": "g1", "blob": envelope(200)})
	if x := a.expect("error"); x["code"] != "forbidden" {
		t.Fatal(x)
	}
	b.silent(200 * time.Millisecond)
}

func TestTypingRelayedToDirectPeerOnlyAndDroppedSilently(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := chatOf(t, e, "direct", 2)
	gchat, gus := group(t, e, 2)
	a, b := e.dial(us[0]), e.dial(us[1])
	ga, gb := e.dial(gus[0]), e.dial(gus[1])
	for _, x := range []*client{a, b, ga, gb} {
		x.hello()
		x.expect("chat_state")
	}
	a.write(map[string]any{"t": "typing", "chatId": chat})
	m := b.expect("typing")
	if m["chatId"] != chat || m["userId"] != us[0].UserID {
		t.Fatalf("%v", m)
	}
	a.silent(200 * time.Millisecond) // the sender gets neither an echo nor an error
	// faster than 1 per second: dropped without a strike or an error
	a.write(map[string]any{"t": "typing", "chatId": chat})
	b.silent(300 * time.Millisecond)
	// groups never relay, and a chat the sender is not in is silently ignored
	ga.write(map[string]any{"t": "typing", "chatId": gchat})
	gb.silent(200 * time.Millisecond)
	ga.silent(100 * time.Millisecond)
	gb.write(map[string]any{"t": "typing", "chatId": chat})
	a.silent(200 * time.Millisecond)
	b.silent(100 * time.Millisecond)
	// a malformed id is ignored too
	a.write(map[string]any{"t": "typing", "chatId": "nope"})
	a.write(map[string]any{"t": "ping"})
	a.expect("pong")
}

func TestTypingNeedsPresenceOnBothSides(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := chatOf(t, e, "direct", 2)
	a, b := e.dial(us[0]), e.dial(us[1])
	a.hello()
	b.hello()
	a.expect("chat_state")
	b.expect("chat_state")
	if _, err := e.st.SetShowPresence(bg, us[1].UserID, false); err != nil { // the receiver hides: the sender must not signal either
		t.Fatal(err)
	}
	a.write(map[string]any{"t": "typing", "chatId": chat})
	b.silent(300 * time.Millisecond)
	if _, err := e.st.SetShowPresence(bg, us[1].UserID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.SetShowPresence(bg, us[0].UserID, false); err != nil { // the sender hides
		t.Fatal(err)
	}
	time.Sleep(1100 * time.Millisecond) // past the per-socket typing gap
	a.write(map[string]any{"t": "typing", "chatId": chat})
	b.silent(300 * time.Millisecond)
}

func TestFramesBeforeHelloRejected(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 2)
	a := e.dial(us[0])
	a.send(chat, store.NewUUID(), envelope(100))
	if m := a.expect("error"); m["code"] != "not_ready" {
		t.Fatal(m)
	}
}

func TestSyncMoreHasItsOwnRateBucket(t *testing.T) {
	e := newEnv(t, ws.Options{FrameRate: 1, FrameBurst: 3})
	chat, us := group(t, e, 2)
	seed(t, e, chat, us[0].DeviceID, 600)
	b := e.dial(us[1])
	b.hello([]any{chat, 0})
	b.expect("chat_state")
	b.expect("msgs")
	for i := 0; i < 30; i++ { // far above the general 3-frame burst
		b.write(map[string]any{"t": "sync_more", "chatId": chat, "afterSeq": 500})
		if m := b.expect("msgs"); len(m["items"].([]any)) != 100 {
			t.Fatal(m)
		}
	}
}

func TestPreJoinMessagesAndReceiptsNeverReachNewMember(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 2)
	a, b := e.dial(us[0]), e.dial(us[1])
	for _, x := range []*client{a, b} {
		x.hello()
		x.expect("chat_state")
	}
	a.send(chat, store.NewUUID(), envelope(100))
	a.expect("sent")
	b.expect("msg")
	// C joins now (joined_seq = 1) and connects.
	c := storetest.Register(t, e.st)
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	_ = e.st.CreateInvite(bg, id, chat, us[0].UserID, time.Hour)
	if _, err := e.st.JoinInvite(bg, id, c.UserID, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	cc := e.dial(c)
	cc.hello()
	cc.expect("chat_state")
	b.write(map[string]any{"t": "ack", "chatId": chat, "deliveredSeq": 1}) // receipt about seq 1 (before C joined)
	a.expect("receipt")
	cc.silent(300 * time.Millisecond)
	a.send(chat, store.NewUUID(), envelope(100))
	a.expect("sent")
	if m := cc.expect("msg"); num(m, "seq") != 2 {
		t.Fatal(m)
	}
}

func TestConnectionCapDropsOldest(t *testing.T) {
	e := newEnv(t, ws.Options{})
	e.hub.MaxPerUser = 5
	_, us := group(t, e, 2)
	var cs []*client
	for i := 0; i < 6; i++ {
		c := e.dial(us[0])
		c.hello()
		c.expect("chat_state")
		cs = append(cs, c)
	}
	if _, err := cs[0].recvWithin(3 * time.Second); err == nil {
		t.Fatal("oldest connection should be dropped")
	}
	if n := e.hub.Online(us[0].UserID); n != 5 {
		t.Fatalf("online=%d", n)
	}
	cs[5].write(map[string]any{"t": "ping"})
	cs[5].expect("pong") // newest stays usable
}

func TestHelloRateLimitedAndRepeatedHelloHarmless(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 2)
	a := e.dial(us[0])
	a.hello()
	a.expect("chat_state")
	a.hello() // repeated hello: allowed, re-sends state, no duplicate registration
	a.expect("chat_state")
	if e.hub.Online(us[0].UserID) != 1 {
		t.Fatalf("online=%d", e.hub.Online(us[0].UserID))
	}
	a.hello() // third within the window: limited (burst 2)
	if m := a.expect("error"); m["code"] != "rate_limited" {
		t.Fatal(m)
	}
	// Live delivery still works exactly once after repeated hellos.
	b := e.dial(us[1])
	b.hello()
	b.expect("chat_state")
	b.send(chat, store.NewUUID(), envelope(100))
	b.expect("sent")
	a.expect("msg")
	a.silent(200 * time.Millisecond)
}

func TestDisabledAccountRejectedAtUpgrade(t *testing.T) {
	e := newEnv(t, ws.Options{})
	_, us := group(t, e, 2)
	if err := e.st.SetDisabled(bg, us[1].UserID, true); err != nil {
		t.Fatal(err)
	}
	if _, resp, err := e.dialErr(us[1], e.srv.URL); err == nil || resp == nil || resp.StatusCode != 401 {
		t.Fatalf("disabled user upgraded: %v %v", err, resp)
	}
	// Even a session minted before disabling is useless; re-enabling needs a new login (sessions were deleted).
	_ = e.st.SetDisabled(bg, us[1].UserID, false)
	if _, resp, err := e.dialErr(us[1], e.srv.URL); err == nil || resp.StatusCode != 401 {
		t.Fatalf("revoked session reused: %v", err)
	}
}

// The welcome frame announces the server's web build id (optional field): an installed app compares it with its own.
func TestWelcomeAnnouncesBuild(t *testing.T) {
	for _, build := range []string{"abc123def4567890", ""} {
		e := newEnv(t, ws.Options{Build: build})
		u := storetest.Register(t, e.st)
		c, _, err := e.dialErr(u, e.srv.URL)
		if err != nil {
			t.Fatal(err)
		}
		_, b, err := c.Read(bg)
		c.CloseNow()
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		got, has := m["build"]
		if m["t"] != "welcome" || (build == "" && has) || (build != "" && got != build) {
			t.Fatalf("welcome with Build %q: %s", build, b)
		}
	}
}
