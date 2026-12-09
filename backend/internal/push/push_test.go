package push_test

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/push"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
	"self-hosted-chat/internal/ws"
)

var (
	bg  = context.Background()
	b64 = base64.RawURLEncoding
)

// captured is one request seen by the fake push service.
type captured struct {
	Path   string
	Header http.Header
	Body   []byte
}

// fakePush is an httptest push service. status(path) picks the response code per subscription path.
type fakePush struct {
	srv    *httptest.Server
	mu     sync.Mutex
	reqs   []captured
	status map[string]int
	extra  map[string]http.Header
}

func newFakePush(t *testing.T) *fakePush {
	f := &fakePush{status: map[string]int{}, extra: map[string]http.Header{}}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.reqs = append(f.reqs, captured{r.URL.Path, r.Header.Clone(), body})
		code := f.status[r.URL.Path]
		for k, v := range f.extra[r.URL.Path] {
			w.Header()[k] = v
		}
		f.mu.Unlock()
		if code == 0 {
			code = http.StatusCreated
		}
		w.WriteHeader(code)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakePush) count() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.reqs) }
func (f *fakePush) get(i int) captured {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.reqs[i]
}
func (f *fakePush) set(path string, code int) { f.mu.Lock(); f.status[path] = code; f.mu.Unlock() }

// browser is a push subscription holder (user agent keys).
type browser struct {
	priv     *ecdh.PrivateKey
	authSec  []byte
	endpoint string
}

func newBrowser(f *fakePush, path string) *browser {
	k, _ := ecdh.P256().GenerateKey(rand.Reader)
	a := make([]byte, 16)
	_, _ = rand.Read(a)
	return &browser{k, a, f.srv.URL + path}
}

func (b *browser) body() map[string]any {
	return map[string]any{"endpoint": b.endpoint, "keys": map[string]string{"p256dh": b64.EncodeToString(b.priv.PublicKey().Bytes()), "auth": b64.EncodeToString(b.authSec)}}
}

// decrypt is an independent RFC 8291 user-agent implementation (x/crypto hkdf) used to open captured bodies.
func (b *browser) decrypt(t *testing.T, body []byte) string {
	t.Helper()
	salt, rs, idLen := body[:16], binary.BigEndian.Uint32(body[16:20]), int(body[20])
	asPub, ct := body[21:21+idLen], body[21+idLen:]
	if rs != 4096 || idLen != 65 {
		t.Fatalf("header rs=%d idlen=%d", rs, idLen)
	}
	pk, err := ecdh.P256().NewPublicKey(asPub)
	if err != nil {
		t.Fatal(err)
	}
	secret, _ := b.priv.ECDH(pk)
	info := append(append([]byte("WebPush: info\x00"), b.priv.PublicKey().Bytes()...), asPub...)
	ikm := hkdf(secret, b.authSec, info, 32)
	cek, nonce := hkdf(ikm, salt, []byte("Content-Encoding: aes128gcm\x00"), 16), hkdf(ikm, salt, []byte("Content-Encoding: nonce\x00"), 12)
	blk, _ := aes.NewCipher(cek)
	g, _ := cipher.NewGCM(blk)
	rec, err := g.Open(nil, nonce, ct, nil)
	if err != nil {
		t.Fatalf("decrypt: %v", err)
	}
	i := len(rec) - 1
	for i >= 0 && rec[i] == 0 {
		i--
	}
	if i < 0 || rec[i] != 2 {
		t.Fatal("padding delimiter")
	}
	return string(rec[:i])
}

type rig struct {
	t     *testing.T
	st    *store.Store
	hub   *hub.Hub
	svc   *push.Service
	vapid *push.VAPID
	srv   *httptest.Server
	fake  *fakePush
	now   func() time.Time
	adv   func(time.Duration)
}

func newRig(t *testing.T, mut func(*push.Options)) *rig {
	t.Helper()
	st := storetest.New(t)
	r := &rig{t: t, st: st, hub: hub.New(), fake: newFakePush(t)}
	var mu sync.Mutex
	clock := time.Now()
	r.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	r.adv = func(d time.Duration) { mu.Lock(); clock = clock.Add(d); mu.Unlock() }
	v, err := push.LoadOrCreateVAPID(bg, st.Pool)
	if err != nil {
		t.Fatal(err)
	}
	v.Subject = "https://chat.example.org"
	r.vapid = v
	o := push.Options{Pool: st.Pool, Hub: r.hub, VAPID: v, AllowPrivateTargets: true, Now: r.now, Timeout: 2 * time.Second, MaxFailures: 3}
	if mut != nil {
		mut(&o)
	}
	r.svc = push.New(t.Context(), o)
	r.hub.OnOffline = r.svc.HubHook
	as := &auth.Service{Store: st, InsecureCookie: true}
	mux := http.NewServeMux()
	mux.Handle("GET /ws", ws.New(ws.Options{Store: st, Hub: r.hub, Auth: as, FrameRate: 5000, FrameBurst: 5000}))
	r.svc.Mount(mux, func(fn func(http.ResponseWriter, *http.Request, store.Principal)) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, rq *http.Request) {
			p, err := as.Authenticate(rq.Context(), w, rq)
			if err != nil {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			fn(w, rq, p)
		})
	})
	r.srv = httptest.NewServer(mux)
	t.Cleanup(r.srv.Close)
	return r
}

func (r *rig) do(method, path string, body any, u *storetest.User) (int, string) {
	r.t.Helper()
	var rd io.Reader
	if body != nil {
		j, _ := json.Marshal(body)
		rd = bytes.NewReader(j)
	}
	req, _ := http.NewRequest(method, r.srv.URL+path, rd)
	if u != nil {
		req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: u.Token})
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

func (r *rig) subscribe(u *storetest.User, b *browser) {
	r.t.Helper()
	if code, body := r.do("PUT", "/api/push", b.body(), u); code != 204 {
		r.t.Fatalf("PUT: %d %s", code, body)
	}
}

func (r *rig) rows() int {
	var n int
	_ = r.st.Pool.QueryRow(bg, `SELECT count(*) FROM push_subscriptions`).Scan(&n)
	return n
}

func (r *rig) row(u *storetest.User) (failures int, lastErr string, retry *time.Time, ok bool) {
	var le *string
	err := r.st.Pool.QueryRow(bg, `SELECT failures, last_error, retry_after FROM push_subscriptions WHERE user_id=$1`, u.UserID).Scan(&failures, &le, &retry)
	if le != nil {
		lastErr = *le
	}
	return failures, lastErr, retry, err == nil
}

func (r *rig) pair() (chat string, a, b *storetest.User) {
	a, b = storetest.Register(r.t, r.st), storetest.Register(r.t, r.st)
	chat, err := r.st.CreateChat(bg, "group", a.UserID)
	if err != nil {
		r.t.Fatal(err)
	}
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	if err := r.st.CreateInvite(bg, id, chat, a.UserID, time.Hour); err != nil {
		r.t.Fatal(err)
	}
	if _, err := r.st.JoinInvite(bg, id, b.UserID, make([]byte, 32)); err != nil {
		r.t.Fatal(err)
	}
	return chat, a, b
}

// wsClient connects and completes the hello handshake; returns a send func.
func (r *rig) connect(u *storetest.User) *websocket.Conn {
	r.t.Helper()
	h := http.Header{}
	h.Set("Cookie", auth.CookieName+"="+u.Token)
	h.Set("Origin", r.srv.URL)
	c, _, err := websocket.Dial(bg, "ws"+strings.TrimPrefix(r.srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: h})
	if err != nil {
		r.t.Fatal(err)
	}
	r.t.Cleanup(func() { c.CloseNow() })
	go func() { // drain
		for {
			if _, _, err := c.Read(bg); err != nil {
				return
			}
		}
	}()
	_ = c.Write(bg, websocket.MessageText, []byte(`{"t":"hello","cursors":[]}`))
	st := time.Now().Add(3 * time.Second)
	for r.hub.Online(u.UserID) == 0 && time.Now().Before(st) {
		time.Sleep(5 * time.Millisecond)
	}
	if r.hub.Online(u.UserID) == 0 {
		r.t.Fatal("not registered in hub")
	}
	return c
}

func (r *rig) wsSend(c *websocket.Conn, chat string) {
	r.t.Helper()
	env := make([]byte, 120)
	env[0] = ws.EnvelopeVer
	_, _ = rand.Read(env[1:])
	j, _ := json.Marshal(map[string]any{"t": "send", "chatId": chat, "clientMsgId": store.NewUUID(), "envelope": b64.EncodeToString(env)})
	if err := c.Write(bg, websocket.MessageText, j); err != nil {
		r.t.Fatal(err)
	}
}

func eventually(t *testing.T, cond func() bool, msg string) {
	t.Helper()
	end := time.Now().Add(5 * time.Second)
	for time.Now().Before(end) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timeout: " + msg)
}

func TestSubscriptionCRUDAuthzAndReplace(t *testing.T) {
	r := newRig(t, nil)
	a, b := storetest.Register(t, r.st), storetest.Register(t, r.st)
	if code, _ := r.do("PUT", "/api/push", newBrowser(r.fake, "/x").body(), nil); code != 401 {
		t.Fatalf("unauthenticated PUT: %d", code)
	}
	if code, _ := r.do("GET", "/api/push/key", nil, nil); code != 401 {
		t.Fatalf("unauthenticated key: %d", code)
	}
	code, body := r.do("GET", "/api/push/key", nil, a)
	var k struct{ Key string }
	_ = json.Unmarshal([]byte(body), &k)
	if raw, err := b64.DecodeString(k.Key); code != 200 || err != nil || len(raw) != 65 || raw[0] != 4 || k.Key != r.vapid.PublicKey() {
		t.Fatalf("key: %d %s", code, body)
	}
	ba := newBrowser(r.fake, "/a1")
	r.subscribe(a, ba)
	ba2 := newBrowser(r.fake, "/a2")
	r.subscribe(a, ba2) // replace semantics: one subscription per device
	if r.rows() != 1 {
		t.Fatalf("rows = %d", r.rows())
	}
	var ep string
	_ = r.st.Pool.QueryRow(bg, `SELECT endpoint FROM push_subscriptions WHERE user_id=$1`, a.UserID).Scan(&ep)
	if ep != ba2.endpoint {
		t.Fatal("not replaced")
	}
	// B cannot see or delete A's subscription: DELETE acts on B's own device only.
	if _, body := r.do("GET", "/api/push", nil, b); !strings.Contains(body, "false") {
		t.Fatalf("b sees a's subscription: %s", body)
	}
	if code, _ := r.do("DELETE", "/api/push", nil, b); code != 204 || r.rows() != 1 {
		t.Fatalf("b deleted a's row (rows=%d)", r.rows())
	}
	if _, body := r.do("GET", "/api/push", nil, a); !strings.Contains(body, "true") {
		t.Fatalf("a: %s", body)
	}
	// Same endpoint registered by B (browser switched accounts): A loses it.
	r.subscribe(b, ba2)
	if _, body := r.do("GET", "/api/push", nil, a); !strings.Contains(body, "false") {
		t.Fatal("old owner kept the endpoint")
	}
	if code, _ := r.do("DELETE", "/api/push", nil, b); code != 204 || r.rows() != 0 {
		t.Fatalf("delete: rows=%d", r.rows())
	}
	if code, _ := r.do("DELETE", "/api/push", nil, b); code != 204 {
		t.Fatalf("delete not idempotent: %d", code)
	}
	// malformed keys / endpoints
	bad := ba.body()
	bad["keys"] = map[string]string{"p256dh": b64.EncodeToString(make([]byte, 65)), "auth": b64.EncodeToString(make([]byte, 16))}
	if code, _ := r.do("PUT", "/api/push", bad, a); code != 400 {
		t.Fatalf("invalid point accepted: %d", code)
	}
	bad = ba.body()
	bad["keys"].(map[string]string)["auth"] = "AAAA"
	if code, _ := r.do("PUT", "/api/push", bad, a); code != 400 {
		t.Fatalf("short auth accepted: %d", code)
	}
}

func TestEndpointGuardRejectsUnsafeTargets(t *testing.T) {
	r := newRig(t, func(o *push.Options) {
		o.AllowPrivateTargets = false
		o.Resolver = func(_ context.Context, host string) ([]netip.Addr, error) {
			switch host {
			case "push.example.net":
				return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
			case "rebind.example.net":
				return []netip.Addr{netip.MustParseAddr("93.184.216.34"), netip.MustParseAddr("10.0.0.5")}, nil
			case "meta.example.net":
				return []netip.Addr{netip.MustParseAddr("169.254.169.254")}, nil
			case "mapped.example.net":
				return []netip.Addr{netip.MustParseAddr("::ffff:127.0.0.1")}, nil
			}
			return nil, context.DeadlineExceeded
		}
	})
	a := storetest.Register(t, r.st)
	b := newBrowser(r.fake, "")
	put := func(ep string) int {
		x := b.body()
		x["endpoint"] = ep
		code, _ := r.do("PUT", "/api/push", x, a)
		return code
	}
	for _, ep := range []string{
		"http://push.example.net/x", "ftp://push.example.net/x", "https://127.0.0.1/x", "https://[::1]/x", "https://10.1.2.3/x",
		"https://192.168.0.1/x", "https://169.254.169.254/latest", "https://[fe80::1]/x", "https://[fd00::1]/x", "https://100.64.0.1/x",
		"https://0.0.0.0/x", "https://[::ffff:7f00:1]/x", "https://rebind.example.net/x", "https://meta.example.net/x",
		"https://mapped.example.net/x", "https://nxdomain.example.net/x", "https://push.example.net:8443/x", "https://u:p@push.example.net/x",
		"https://push.example.net/x#frag", "", "https:///x", "https://" + strings.Repeat("a", 2100),
	} {
		if code := put(ep); code != 400 {
			t.Errorf("%q accepted (%d)", ep, code)
		}
	}
	if code := put("https://push.example.net/wpush/v2/abc"); code != 204 {
		t.Fatalf("public https endpoint refused: %d", code)
	}
}

func TestDialerRefusesPrivateAddressAndRedirectsAreNotFollowed(t *testing.T) {
	// Guard on (production setup): connecting to the loopback test server, by IP or by name, fails before any request is sent.
	hit := make(chan struct{}, 4)
	loop := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { hit <- struct{}{} }))
	defer loop.Close()
	r := newRig(t, func(o *push.Options) { o.AllowPrivateTargets = false })
	_, _, b := r.pair()
	// Insert a row directly, bypassing PUT validation, to prove the delivery path is guarded by itself (DNS rebinding case).
	for _, ep := range []string{loop.URL + "/p", strings.Replace(loop.URL, "127.0.0.1", "localhost", 1) + "/p"} {
		_, _ = r.st.Pool.Exec(bg, `DELETE FROM push_subscriptions`)
		br := newBrowser(r.fake, "")
		_, err := r.st.Pool.Exec(bg, `INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth) VALUES($1,$2,$3,$4,$5)`,
			b.DeviceID, b.UserID, ep, br.priv.PublicKey().Bytes(), br.authSec)
		if err != nil {
			t.Fatal(err)
		}
		r.svc.Notify(b.UserID, push.KindMessage)
		r.svc.WaitIdle(5 * time.Second)
		select {
		case <-hit:
			t.Fatalf("private target was contacted: %s", ep)
		default:
		}
		f, le, _, _ := r.row(b)
		if f != 1 || le != "blocked" {
			t.Fatalf("failures=%d last_error=%q", f, le)
		}
		r.adv(time.Hour)
	}
}

func TestRedirectNotFollowed(t *testing.T) {
	r := newRig(t, nil) // guard off: only the redirect behaviour is under test
	_, _, b := r.pair()
	target := newFakePush(t)
	r.fake.mu.Lock()
	r.fake.status["/r"] = http.StatusTemporaryRedirect
	r.fake.extra["/r"] = http.Header{"Location": {target.srv.URL + "/stolen"}}
	r.fake.mu.Unlock()
	r.subscribe(b, newBrowser(r.fake, "/r"))
	r.svc.Notify(b.UserID, push.KindMessage)
	r.svc.WaitIdle(5 * time.Second)
	if r.fake.count() != 1 || target.count() != 0 {
		t.Fatalf("redirect followed: first=%d target=%d", r.fake.count(), target.count())
	}
	if f, le, _, ok := r.row(b); !ok || f != 1 || le != "http_307" {
		t.Fatalf("failures=%d err=%q ok=%v", f, le, ok)
	}
}

func jwtParts(t *testing.T, auth string) (claims map[string]any, in string, sig []byte, key string) {
	t.Helper()
	if !strings.HasPrefix(auth, "vapid t=") {
		t.Fatalf("scheme: %q", auth)
	}
	tk, k, ok := strings.Cut(strings.TrimPrefix(auth, "vapid t="), ", k=")
	if !ok {
		t.Fatalf("format: %q", auth)
	}
	p := strings.Split(tk, ".")
	if len(p) != 3 {
		t.Fatal("jwt parts")
	}
	var hdr map[string]any
	hb, _ := b64.DecodeString(p[0])
	_ = json.Unmarshal(hb, &hdr)
	if hdr["alg"] != "ES256" || hdr["typ"] != "JWT" {
		t.Fatalf("hdr %v", hdr)
	}
	cb, _ := b64.DecodeString(p[1])
	_ = json.Unmarshal(cb, &claims)
	sig, _ = b64.DecodeString(p[2])
	return claims, p[0] + "." + p[1], sig, k
}

func TestOnlyWhenOfflineVAPIDHeadersAndPayload(t *testing.T) {
	r := newRig(t, func(o *push.Options) { o.Coalesce = time.Millisecond })
	chat, a, b := r.pair()
	br := newBrowser(r.fake, "/sub/b")
	r.subscribe(b, br)
	ca := r.connect(a)

	// B offline: one push for the stored message.
	r.wsSend(ca, chat)
	eventually(t, func() bool { return r.fake.count() == 1 }, "push for offline recipient")
	c := r.fake.get(0)
	if got := br.decrypt(t, c.Body); got != `{"t":"m"}` {
		t.Fatalf("payload %q", got)
	}
	if c.Header.Get("TTL") != "86400" || c.Header.Get("Urgency") != "normal" || c.Header.Get("Topic") != r.vapid.Topic(b.UserID) ||
		c.Header.Get("Content-Encoding") != "aes128gcm" || c.Path != "/sub/b" {
		t.Fatalf("headers %v", c.Header)
	}
	if bytes.Contains(c.Body, []byte(chat)) || bytes.Contains(c.Body, []byte(a.UserID)) {
		t.Fatal("ids leaked in body")
	}
	// VAPID: audience = push-service origin, exp within 24 h, signature verifies under the published key.
	claims, signed, sig, key := jwtParts(t, c.Header.Get("Authorization"))
	if claims["aud"] != r.fake.srv.URL || claims["sub"] != "https://chat.example.org" {
		t.Fatalf("claims %v", claims)
	}
	exp := time.Unix(int64(claims["exp"].(float64)), 0)
	if !exp.After(time.Now()) || exp.After(time.Now().Add(24*time.Hour)) {
		t.Fatalf("exp %v", exp)
	}
	pub, _ := b64.DecodeString(key)
	if key != r.vapid.PublicKey() || len(pub) != 65 {
		t.Fatal("k mismatch")
	}
	pk := &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(pub[1:33]), Y: new(big.Int).SetBytes(pub[33:])}
	h := sha256.Sum256([]byte(signed))
	if len(sig) != 64 || !ecdsa.Verify(pk, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("bad JWT signature")
	}

	// B online: no push, however many messages arrive.
	time.Sleep(10 * time.Millisecond)
	cb := r.connect(b)
	for i := 0; i < 3; i++ {
		r.wsSend(ca, chat)
	}
	time.Sleep(150 * time.Millisecond)
	r.svc.WaitIdle(2 * time.Second)
	if r.fake.count() != 1 {
		t.Fatalf("push sent to an online user (%d)", r.fake.count())
	}
	// B drops offline again: pushes resume.
	cb.CloseNow()
	eventually(t, func() bool { return r.hub.Online(b.UserID) == 0 }, "b offline")
	r.adv(time.Second)
	r.wsSend(ca, chat)
	eventually(t, func() bool { return r.fake.count() == 2 }, "push after going offline")
}

func TestCoalescingPerKindAndCallHeaders(t *testing.T) {
	r := newRig(t, nil)
	_, a, b := r.pair()
	_ = a
	br := newBrowser(r.fake, "/sub/b")
	r.subscribe(b, br)
	msg := []byte(`{"t":"msg","chatId":"c","seq":1}`)
	for i := 0; i < 5; i++ {
		r.hub.SendUser(b.UserID, msg, nil)
	}
	r.svc.WaitIdle(3 * time.Second)
	if r.fake.count() != 1 {
		t.Fatalf("burst not coalesced: %d", r.fake.count())
	}
	// receipts and key distribution frames never push
	r.hub.SendUser(b.UserID, []byte(`{"t":"cursor","chatId":"c"}`), nil)
	r.svc.WaitIdle(time.Second)
	if r.fake.count() != 1 {
		t.Fatal("non-message frame pushed")
	}
	// calls are a separate kind: ring immediately, high urgency, 45 s TTL; later frames of the same call are silent
	r.hub.SendUser(b.UserID, []byte(`{"t":"call","fromUser":"u","callId":"call-1","blob":"x"}`), nil)
	r.svc.WaitIdle(3 * time.Second)
	if r.fake.count() != 2 {
		t.Fatalf("call did not ring: %d", r.fake.count())
	}
	c := r.fake.get(1)
	if c.Header.Get("Urgency") != "high" || c.Header.Get("TTL") != "45" || c.Header.Get("Topic") != r.vapid.CallTopic(b.UserID) || br.decrypt(t, c.Body) != `{"t":"c"}` {
		t.Fatalf("call push: %v", c.Header)
	}
	r.adv(61 * time.Second)
	r.hub.SendUser(b.UserID, []byte(`{"t":"call","fromUser":"u","callId":"call-1","blob":"ice"}`), nil)
	r.svc.WaitIdle(time.Second)
	if r.fake.count() != 2 {
		t.Fatal("later frame of the same call rang again")
	}
	// after the window a new message and a new call push again
	r.hub.SendUser(b.UserID, msg, nil)
	r.hub.SendUser(b.UserID, []byte(`{"t":"call","fromUser":"u","callId":"call-2","blob":"x"}`), nil)
	eventually(t, func() bool { return r.fake.count() == 4 }, "pushes after the window")
}

func TestUsersWithoutSubscriptionAndDisabledUsersGetNothing(t *testing.T) {
	r := newRig(t, nil)
	_, _, b := r.pair()
	r.hub.SendUser(b.UserID, []byte(`{"t":"msg"}`), nil)
	r.svc.WaitIdle(time.Second)
	r.subscribe(b, newBrowser(r.fake, "/s")) // subscribing right after a miss must work (negative cache invalidated)
	_, _ = r.st.Pool.Exec(bg, `UPDATE users SET disabled_at=now() WHERE id=$1`, b.UserID)
	r.hub.SendUser(b.UserID, []byte(`{"t":"msg"}`), nil)
	r.svc.WaitIdle(time.Second)
	if r.fake.count() != 0 {
		t.Fatal("disabled user was pushed")
	}
	_, _ = r.st.Pool.Exec(bg, `UPDATE users SET disabled_at=NULL WHERE id=$1`, b.UserID)
	r.adv(time.Minute)
	r.hub.SendUser(b.UserID, []byte(`{"t":"msg"}`), nil)
	eventually(t, func() bool { return r.fake.count() == 1 }, "push after enable")
}

func TestPushServiceResponsesAndBackoff(t *testing.T) {
	for _, code := range []int{404, 410} {
		t.Run("drop_"+strconv.Itoa(code), func(t *testing.T) {
			r := newRig(t, nil)
			_, _, b := r.pair()
			r.fake.set("/s", code)
			r.subscribe(b, newBrowser(r.fake, "/s"))
			r.svc.Notify(b.UserID, push.KindMessage)
			eventually(t, func() bool { return r.rows() == 0 }, "subscription deleted")
		})
	}
	r := newRig(t, func(o *push.Options) { o.Coalesce = time.Millisecond })
	_, _, b := r.pair()
	r.fake.set("/s", 503)
	r.subscribe(b, newBrowser(r.fake, "/s"))
	step := func(i int) {
		r.adv(2 * time.Hour) // past both the coalesce window and any back-off
		r.svc.Notify(b.UserID, push.KindMessage)
		eventually(t, func() bool { return r.fake.count() == i }, "attempt "+strconv.Itoa(i))
		r.svc.WaitIdle(2 * time.Second)
	}
	step(1)
	f, le, retry, _ := r.row(b)
	if f != 1 || le != "http_503" || retry == nil || !retry.After(r.now()) {
		t.Fatalf("after 1st failure: %d %q %v", f, le, retry)
	}
	// during back-off nothing is sent
	r.adv(10 * time.Second)
	r.svc.Notify(b.UserID, push.KindMessage)
	r.svc.WaitIdle(time.Second)
	if r.fake.count() != 1 {
		t.Fatal("sent during back-off")
	}
	// 429 with Retry-After is honoured and counted
	r.fake.mu.Lock()
	r.fake.status["/s"] = 429
	r.fake.extra["/s"] = http.Header{"Retry-After": {"7200"}}
	r.fake.mu.Unlock()
	step(2)
	_, le, retry, _ = r.row(b)
	if le != "http_429" || retry.Sub(r.now()) < 7000*time.Second {
		t.Fatalf("retry-after ignored: %q %v", le, retry.Sub(r.now()))
	}
	r.adv(3 * time.Hour)
	step(3) // third consecutive failure (MaxFailures=3): dropped
	if r.rows() != 0 {
		t.Fatal("subscription not dropped after repeated failures")
	}
	// success resets the counter
	r2 := newRig(t, nil)
	_, _, b2 := r2.pair()
	r2.fake.set("/s", 500)
	r2.subscribe(b2, newBrowser(r2.fake, "/s"))
	r2.svc.Notify(b2.UserID, push.KindMessage)
	r2.svc.WaitIdle(2 * time.Second)
	r2.fake.set("/s", 201)
	r2.adv(2 * time.Hour)
	r2.svc.Notify(b2.UserID, push.KindMessage)
	eventually(t, func() bool { f, _, _, _ := r2.row(b2); return r2.fake.count() == 2 && f == 0 }, "counter reset")
}

func TestNetworkFailureAndTimeoutAreCountedAndNeverLogEndpointOrKeys(t *testing.T) {
	var buf bytes.Buffer
	var bmu sync.Mutex
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(writerFunc(func(p []byte) (int, error) { bmu.Lock(); defer bmu.Unlock(); return buf.Write(p) }), &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(old)

	r := newRig(t, func(o *push.Options) { o.Timeout = 300 * time.Millisecond })
	_, _, b := r.pair()
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, rq *http.Request) { time.Sleep(2 * time.Second) }))
	defer slow.Close()
	secret := "/very/secret/token/ABC123"
	br := newBrowser(r.fake, secret)
	br.endpoint = slow.URL + secret
	r.subscribe(b, br)
	r.svc.Notify(b.UserID, push.KindMessage)
	r.svc.WaitIdle(5 * time.Second)
	if f, le, _, _ := r.row(b); f != 1 || le != "timeout" {
		t.Fatalf("timeout: %d %q", f, le)
	}
	// connection refused
	dead := httptest.NewServer(http.NotFoundHandler())
	deadURL := dead.URL
	dead.Close()
	br.endpoint = deadURL + secret
	r.subscribe(b, br)
	r.adv(time.Hour)
	r.svc.Notify(b.UserID, push.KindMessage)
	r.svc.WaitIdle(5 * time.Second)
	if f, le, _, _ := r.row(b); f != 1 || le != "network" {
		t.Fatalf("refused: %d %q", f, le)
	}
	// 410 path
	r.fake.set(secret, 410)
	br.endpoint = r.fake.srv.URL + secret
	r.subscribe(b, br)
	r.adv(time.Hour)
	r.svc.Notify(b.UserID, push.KindMessage)
	eventually(t, func() bool { return r.rows() == 0 }, "410")
	bmu.Lock()
	logs := buf.String()
	bmu.Unlock()
	for _, s := range []string{secret, slow.URL, deadURL, r.fake.srv.URL, b64.EncodeToString(br.authSec), b64.EncodeToString(br.priv.PublicKey().Bytes())} {
		if strings.Contains(logs, s) {
			t.Fatalf("log leaks %q:\n%s", s, logs)
		}
	}
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

func TestVAPIDKeyPersistsAndConvergesUnderRace(t *testing.T) {
	st := storetest.New(t)
	var wg sync.WaitGroup
	keys := make([]string, 8)
	for i := range keys {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, err := push.LoadOrCreateVAPID(bg, st.Pool)
			if err != nil {
				t.Error(err)
				return
			}
			keys[i] = v.PublicKey()
		}()
	}
	wg.Wait()
	for _, k := range keys {
		if k == "" || k != keys[0] {
			t.Fatalf("keys diverged: %v", keys)
		}
	}
	v, _ := push.LoadOrCreateVAPID(bg, st.Pool)
	if v.PublicKey() != keys[0] {
		t.Fatal("not persisted")
	}
	// the private scalar is stored server-side only (settings table), never exposed by the key endpoint
	var n int
	_ = st.Pool.QueryRow(bg, `SELECT count(*) FROM settings WHERE key='vapid_private_p256'`).Scan(&n)
	if n != 1 {
		t.Fatal("settings row missing")
	}
}

// hkdf is a from-scratch RFC 5869 extract+expand (single block, n <= 32), independent of the code under test.
func hkdf(secret, salt, info []byte, n int) []byte {
	ext := hmac.New(sha256.New, salt)
	ext.Write(secret)
	prk := ext.Sum(nil)
	ex := hmac.New(sha256.New, prk)
	ex.Write(info)
	ex.Write([]byte{1})
	return ex.Sum(nil)[:n]
}

// The caller sends a `call` relay frame first and the stored call message right after it. The server cannot tell the message
// kind, so a message within 5 s of a call push must not produce a second, generic "New message" push.
func TestMessageRightAfterCallPushIsFoldedIntoIt(t *testing.T) {
	r := newRig(t, nil)
	_, _, b := r.pair()
	br := newBrowser(r.fake, "/sub/b")
	r.subscribe(b, br)
	r.hub.SendUser(b.UserID, []byte(`{"t":"call","fromUser":"u","callId":"call-9","blob":"x"}`), nil)
	r.hub.SendUser(b.UserID, []byte(`{"t":"msg","chatId":"c","seq":1}`), nil)
	r.svc.WaitIdle(3 * time.Second)
	if r.fake.count() != 1 || r.fake.get(0).Header.Get("Urgency") != "high" {
		t.Fatalf("expected exactly the call push, got %d", r.fake.count())
	}
	r.adv(6 * time.Second)
	r.hub.SendUser(b.UserID, []byte(`{"t":"msg","chatId":"c","seq":2}`), nil)
	eventually(t, func() bool { return r.fake.count() == 2 }, "a later message pushes again")
}

func TestServerSideLogoutAndDisableDeleteSubscription(t *testing.T) {
	r := newRig(t, nil)
	a, b := storetest.Register(t, r.st), storetest.Register(t, r.st)
	r.subscribe(a, newBrowser(r.fake, "/a"))
	r.subscribe(b, newBrowser(r.fake, "/b"))
	h, ok := auth.HashTokenString(a.Token)
	if !ok {
		t.Fatal("hash")
	}
	if err := r.st.DeleteSession(bg, h); err != nil {
		t.Fatal(err)
	}
	if _, _, _, ok := r.row(a); ok || r.rows() != 1 {
		t.Fatalf("logout kept the subscription (rows=%d)", r.rows())
	}
	if err := r.st.SetDisabled(bg, b.UserID, true); err != nil {
		t.Fatal(err)
	}
	if r.rows() != 0 {
		t.Fatal("disabling a user kept the subscription")
	}
}

func TestVAPIDAudienceNormalised(t *testing.T) {
	r := newRig(t, nil)
	aud := func(ep string) string {
		a, err := r.vapid.Authorization(ep, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		c, _, _, _ := jwtParts(t, a)
		return c["aud"].(string)
	}
	for ep, want := range map[string]string{
		"https://Push.Example.NET:443/wpush/v2/x": "https://push.example.net",
		"https://push.example.net/x":              "https://push.example.net",
		"https://push.example.net:8443/x":         "https://push.example.net:8443",
		"http://127.0.0.1:80/x":                   "http://127.0.0.1",
		"https://[2606:4700::1]:443/x":            "https://[2606:4700::1]",
	} {
		if got := aud(ep); got != want {
			t.Errorf("%s: aud %q want %q", ep, got, want)
		}
	}
}

// Spec change (ADR-006 item 9, docs/PUSH.md): messages and calls use two DIFFERENT per-user opaque topics, so a later message push
// cannot replace an undelivered call push. The push operator already sees Urgency/TTL (different for calls): no new information.
func TestTopicDoesNotRevealKindAndIsPerUser(t *testing.T) {
	r := newRig(t, func(o *push.Options) { o.Coalesce = time.Millisecond })
	_, _, b := r.pair()
	br := newBrowser(r.fake, "/s")
	r.subscribe(b, br)
	r.hub.SendUser(b.UserID, []byte(`{"t":"msg"}`), nil)
	r.svc.WaitIdle(2 * time.Second)
	r.adv(time.Minute)
	r.hub.SendUser(b.UserID, []byte(`{"t":"call","callId":"x"}`), nil)
	eventually(t, func() bool { return r.fake.count() == 2 }, "two pushes")
	m, c := r.fake.get(0).Header.Get("Topic"), r.fake.get(1).Header.Get("Topic")
	if m != r.vapid.Topic(b.UserID) || c != r.vapid.CallTopic(b.UserID) {
		t.Fatalf("headers use the wrong topic: %q %q", m, c)
	}
	if m == c {
		t.Fatal("call and message topics must differ (a message must not replace a call push)")
	}
	for _, x := range []string{m, c} {
		if len(x) != 22 || x == "m" || x == "c" || strings.Contains(x, b.UserID) {
			t.Fatalf("topic not opaque: %q", x)
		}
	}
	if r.vapid.Topic("other-user") == m || r.vapid.CallTopic("other-user") == c || r.vapid.CallTopic("other-user") == m || r.vapid.Topic("other-user") == c {
		t.Fatal("topic not per user")
	}
	if len(r.fake.get(0).Body) != len(r.fake.get(1).Body) {
		t.Fatal("body length reveals the kind")
	}
	// Honest limit: Urgency and TTL do reveal a call (needed for timely delivery).
	if r.fake.get(1).Header.Get("Urgency") != "high" || r.fake.get(0).Header.Get("Urgency") != "normal" {
		t.Fatal("urgency")
	}
}

// A tar-pitting endpoint may only hold its own host's slots: other users' pushes still go out at once.
func TestTarpitEndpointCannotStarveOtherUsers(t *testing.T) {
	r := newRig(t, func(o *push.Options) { o.HostConcurrency = 2; o.Workers = 2; o.Timeout = 3 * time.Second })
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, rq *http.Request) { time.Sleep(2500 * time.Millisecond) }))
	defer slow.Close()
	var users []*storetest.User
	for i := 0; i < 8; i++ { // more tar-pit users than workers and host slots
		u := storetest.Register(t, r.st)
		br := newBrowser(r.fake, "/x")
		br.endpoint = slow.URL + "/p" + strconv.Itoa(i)
		r.subscribe(u, br)
		users = append(users, u)
	}
	good := storetest.Register(t, r.st)
	gb := newBrowser(r.fake, "/good")
	r.subscribe(good, gb)
	for _, u := range users {
		r.svc.Notify(u.UserID, push.KindMessage)
	}
	time.Sleep(100 * time.Millisecond)
	start := time.Now()
	r.svc.Notify(good.UserID, push.KindMessage)
	eventually(t, func() bool { return r.fake.count() == 1 }, "good user's push")
	if d := time.Since(start); d > time.Second {
		t.Fatalf("good push delayed %v behind the tar pit", d)
	}
}

func TestCallJobsAreNotLostBehindMessageBacklog(t *testing.T) {
	r := newRig(t, func(o *push.Options) { o.Workers = 1; o.Coalesce = time.Millisecond })
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, rq *http.Request) { time.Sleep(200 * time.Millisecond) }))
	defer slow.Close()
	for i := 0; i < 20; i++ {
		u := storetest.Register(t, r.st)
		br := newBrowser(r.fake, "/x")
		br.endpoint = slow.URL + "/p" + strconv.Itoa(i)
		r.subscribe(u, br)
		r.svc.Notify(u.UserID, push.KindMessage)
	}
	callee := storetest.Register(t, r.st)
	r.subscribe(callee, newBrowser(r.fake, "/call"))
	r.svc.HubHook(callee.UserID, []byte(`{"t":"call","callId":"c1","blob":"x"}`))
	eventually(t, func() bool { return r.fake.count() == 1 }, "call push ahead of the message backlog")
}

func TestHookIgnoresOtherFramesWithoutParsing(t *testing.T) {
	r := newRig(t, nil)
	_, _, b := r.pair()
	r.subscribe(b, newBrowser(r.fake, "/s"))
	for _, f := range []string{`{"t":"cursor","chatId":"c"}`, `{"t":"msgs","items":[]}`, `garbage`, ``, `{"t":"dm"}`} {
		r.svc.HubHook(b.UserID, []byte(f))
	}
	r.svc.WaitIdle(time.Second)
	if r.fake.count() != 0 {
		t.Fatal("pushed for a non-message frame")
	}
}

// A second call 20 s after a missed one must ring again (no per-user 60 s throttle for calls); frames of the same call id never do.
func TestCallsRingAgainWithinTheMessageCoalesceWindow(t *testing.T) {
	r := newRig(t, nil)
	_, _, b := r.pair()
	r.subscribe(b, newBrowser(r.fake, "/sub/b"))
	call := func(id string) {
		r.hub.SendUser(b.UserID, []byte(`{"t":"call","fromUser":"u","callId":"`+id+`","blob":"x"}`), nil)
		r.svc.WaitIdle(3 * time.Second)
	}
	call("call-a")
	if r.fake.count() != 1 {
		t.Fatalf("first call did not ring: %d", r.fake.count())
	}
	r.adv(20 * time.Second)
	call("call-a") // same call id: one push only
	if r.fake.count() != 1 {
		t.Fatalf("same call id rang twice: %d", r.fake.count())
	}
	call("call-b")
	eventually(t, func() bool { return r.fake.count() == 2 }, "second call 20 s later")
	// a flood of new call ids inside the floor is still limited
	call("call-c")
	call("call-d")
	if r.fake.count() != 2 {
		t.Fatalf("floor not applied: %d", r.fake.count())
	}
}

// A socket that has been silent for longer than Hub.CallStale does not keep the call push away (a background tab, a half-open socket).
func TestCallPushesToUserWithSilentSocket(t *testing.T) {
	r := newRig(t, nil)
	r.hub.CallStale = 35 * time.Second
	_, _, b := r.pair()
	r.subscribe(b, newBrowser(r.fake, "/sub/b"))
	cl := hub.NewClient(b.UserID, "dev-silent", 16, nil)
	r.hub.Register(cl)
	t.Cleanup(cl.Close)

	r.hub.SendUser(b.UserID, []byte(`{"t":"call","fromUser":"u","callId":"c-live","blob":"x"}`), nil)
	r.svc.WaitIdle(time.Second)
	if r.fake.count() != 0 {
		t.Fatalf("a live socket got a push: %d", r.fake.count())
	}
	cl.TouchAt(time.Now().Add(-40 * time.Second))
	r.hub.SendUser(b.UserID, []byte(`{"t":"call","fromUser":"u","callId":"c-silent","blob":"x"}`), nil)
	eventually(t, func() bool { return r.fake.count() == 1 }, "call push to a silent socket")
	r.hub.SendUser(b.UserID, []byte(`{"t":"msg","chatId":"c","seq":1}`), nil)
	r.svc.WaitIdle(time.Second)
	if r.fake.count() != 1 {
		t.Fatalf("messages keep the old rule: %d", r.fake.count())
	}
}
