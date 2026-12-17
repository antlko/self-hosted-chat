package api_test

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

var (
	bg  = context.Background()
	b64 = base64.RawURLEncoding
)

type env struct {
	t      *testing.T
	st     *store.Store
	hub    *hub.Hub
	srv    *httptest.Server
	nonces *auth.NonceStore
	api    *api.Server
	now    time.Time
	mu     sync.Mutex
}

type opt func(*api.Config)

func newEnv(t *testing.T, opts ...opt) *env {
	e := &env{t: t, st: storetest.New(t), hub: hub.New(), now: time.Now()}
	e.nonces = auth.NewNonceStore()
	e.nonces.Now = func() time.Time { e.mu.Lock(); defer e.mu.Unlock(); return e.now }
	cfg := api.Config{
		Store: e.st, Hub: e.hub, Nonces: e.nonces, Limits: loose(),
		Auth: &auth.Service{Store: e.st, InsecureCookie: true},
	}
	for _, o := range opts {
		o(&cfg)
	}
	mux := http.NewServeMux()
	e.api = api.New(cfg)
	e.api.Mount(mux)
	e.srv = httptest.NewServer(mux)
	t.Cleanup(e.srv.Close)
	return e
}

func (e *env) advance(d time.Duration) { e.mu.Lock(); e.now = e.now.Add(d); e.mu.Unlock() }

func loose() api.Limits {
	return api.Limits{
		Auth: ratelimit.New(100000, time.Minute, 100000), Register: ratelimit.New(100000, time.Minute, 100000),
		Invite: ratelimit.New(100000, time.Minute, 100000), Circuit: ratelimit.NewCircuit(1<<30, time.Minute, time.Minute),
		API: ratelimit.New(100000, time.Second, 100000),
	}
}

type resp struct {
	Status int
	Body   map[string]any
	Header http.Header
}

// call performs a request with the given cookie token and Origin (empty = none).
func (e *env) call(method, path string, body any, token, origin string) resp {
	e.t.Helper()
	var rd io.Reader
	switch b := body.(type) {
	case nil:
	case []byte:
		rd = bytes.NewReader(b)
	default:
		j, _ := json.Marshal(b)
		rd = bytes.NewReader(j)
	}
	req, _ := http.NewRequest(method, e.srv.URL+path, rd)
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if token != "" {
		req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: token})
	}
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer r.Body.Close()
	raw, _ := io.ReadAll(r.Body)
	out := resp{Status: r.StatusCode, Header: r.Header}
	_ = json.Unmarshal(raw, &out.Body)
	return out
}

func (e *env) do(method, path string, body any, token string) resp {
	return e.call(method, path, body, token, e.srv.URL)
}

func cookieOf(r resp) string {
	for _, c := range (&http.Response{Header: r.Header}).Cookies() {
		if c.Name == auth.CookieName {
			return c.Value
		}
	}
	return ""
}

func spkBody(id *storetest.Identity, keyID int32) map[string]any {
	k := id.SPK(keyID)
	return map[string]any{"keyId": k.KeyID, "pub": k.Pub, "sig": k.Sig}
}

func registerBody(id *storetest.Identity, extra map[string]any) map[string]any {
	m := map[string]any{"deviceId": id.DeviceID, "identityPub": store.B64(id.IKPub), "spk": spkBody(id, 1)}
	for k, v := range extra {
		m[k] = v
	}
	return m
}

type acct struct {
	*storetest.Identity
	userID, token, role string
}

func (e *env) register(extra map[string]any) (acct, resp) {
	e.t.Helper()
	id := storetest.NewIdentity()
	r := e.do("POST", "/api/register", registerBody(id, extra), "")
	a := acct{Identity: id, token: cookieOf(r)}
	if r.Status == 201 {
		a.userID, a.role = r.Body["userId"].(string), r.Body["role"].(string)
	}
	return a, r
}

func (e *env) admin() acct {
	e.t.Helper()
	a, r := e.register(map[string]any{"setupToken": "env-setup"})
	if r.Status != 201 || a.role != "admin" {
		e.t.Fatalf("admin register: %v", r)
	}
	return a
}

func withSetup(c *api.Config) { c.SetupTokenEnv = "env-setup" }

func newInviteID() string { b := make([]byte, 16); _, _ = rand.Read(b); return b64.EncodeToString(b) }

func TestRegisterSetupTokenAndCookieFlags(t *testing.T) {
	// Default auth service: Secure must be set even though the test server is plain HTTP (TLS terminates at the proxy).
	e := newEnv(t, withSetup, func(c *api.Config) { c.Auth = &auth.Service{Store: c.Store} })
	a, r := e.register(map[string]any{"setupToken": "env-setup"})
	if r.Status != 201 || a.role != "admin" || a.token == "" {
		t.Fatalf("%v", r)
	}
	ck := (&http.Response{Header: r.Header}).Cookies()[0]
	if !ck.HttpOnly || !ck.Secure || ck.SameSite != http.SameSiteStrictMode || ck.MaxAge != 90*24*3600 || ck.Path != "/" {
		t.Fatalf("cookie flags: %+v", ck)
	}
	if m := e.do("GET", "/api/me", nil, a.token); m.Status != 200 || m.Body["role"] != "admin" {
		t.Fatalf("%v", m)
	}
	// The setup token is only valid while no admin exists.
	if _, r := e.register(map[string]any{"setupToken": "env-setup"}); r.Status != 403 || r.Body["error"] != "invalid_setup_token" {
		t.Fatalf("second admin: %v", r)
	}
	// Wrong signature on the signed prekey is rejected; so is an off-curve identity key.
	id := storetest.NewIdentity()
	bad := registerBody(id, map[string]any{"setupToken": "x"})
	bad["spk"] = spkBody(storetest.NewIdentity(), 1) // signed by another key / device id
	if r := e.do("POST", "/api/register", bad, ""); r.Status != 400 {
		t.Fatalf("bad spk: %v", r)
	}
	bad = registerBody(id, nil)
	bad["identityPub"] = store.B64(make([]byte, 65))
	if r := e.do("POST", "/api/register", bad, ""); r.Status != 400 {
		t.Fatalf("bad ik: %v", r)
	}
	// Logout invalidates the session and clears the cookie.
	if r := e.do("POST", "/api/logout", nil, a.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if r := e.do("GET", "/api/me", nil, a.token); r.Status != 401 {
		t.Fatalf("session survived logout: %v", r)
	}
}

type bufHandler struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *bufHandler) Enabled(context.Context, slog.Level) bool { return true }
func (b *bufHandler) Handle(_ context.Context, r slog.Record) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.WriteString(r.Message)
	r.Attrs(func(a slog.Attr) bool { b.buf.WriteString(" " + a.Key + "=" + a.Value.String()); return true })
	return nil
}
func (b *bufHandler) WithAttrs([]slog.Attr) slog.Handler { return b }
func (b *bufHandler) WithGroup(string) slog.Handler      { return b }

func TestFirstRunSetupLinkIsLoggedOnceAndSingleUse(t *testing.T) {
	bh := &bufHandler{}
	old := slog.Default()
	slog.SetDefault(slog.New(bh))
	defer slog.SetDefault(old)
	st := storetest.New(t)
	srv := api.New(api.Config{Store: st, Hub: hub.New(), Auth: &auth.Service{Store: st, InsecureCookie: true}, PublicURL: "https://chat.example.com/"})
	if err := srv.Bootstrap(bg); err != nil {
		t.Fatal(err)
	}
	log := bh.buf.String()
	i := strings.Index(log, "https://chat.example.com/setup#")
	if i < 0 {
		t.Fatalf("no setup link in log: %q", log)
	}
	token := strings.TrimSpace(strings.Fields(log[i:])[0][len("https://chat.example.com/setup#"):])
	if v, ok, _ := st.GetSetting(bg, store.SettingSetupToken); !ok || strings.Contains(string(v), token) || len(v) != 32 {
		t.Fatal("only the hash may be stored")
	}
	mux := http.NewServeMux()
	srv.Mount(mux)
	ts := httptest.NewServer(mux)
	defer ts.Close()
	e := &env{t: t, st: st, srv: ts}
	a, r := e.register(map[string]any{"setupToken": token})
	if r.Status != 201 || a.role != "admin" {
		t.Fatalf("%v", r)
	}
	if _, r := e.register(map[string]any{"setupToken": token}); r.Status != 403 {
		t.Fatalf("token reuse: %v", r)
	}
	if _, ok, _ := st.GetSetting(bg, store.SettingSetupToken); ok {
		t.Fatal("setup token not deleted")
	}
	// With an admin present nothing new is generated.
	bh.buf.Reset()
	_ = srv.Bootstrap(bg)
	if bh.buf.Len() != 0 {
		t.Fatal("bootstrap logged again")
	}
	if _, r := e.register(map[string]any{"setupToken": "garbage"}); r.Status != 403 {
		t.Fatalf("%v", r)
	}
}

func (e *env) login(a acct, mutate func(nonce []byte, sig []byte) ([]byte, []byte), origin string) resp {
	e.t.Helper()
	ch := e.do("POST", "/api/auth/challenge", map[string]any{"deviceId": a.DeviceID}, "")
	if ch.Status != 200 {
		e.t.Fatalf("challenge: %v", ch)
	}
	nonce, _ := b64.DecodeString(ch.Body["nonce"].(string))
	sig := a.Sign(auth.AuthMessage(origin, nonce))
	if mutate != nil {
		nonce, sig = mutate(nonce, sig)
	}
	return e.do("POST", "/api/auth/login", map[string]any{"deviceId": a.DeviceID, "nonce": store.B64(nonce), "sig": store.B64(sig)}, "")
}

func TestChallengeLogin(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	r := e.login(a, nil, e.srv.URL)
	if r.Status != 200 || cookieOf(r) == "" || cookieOf(r) == a.token {
		t.Fatalf("login: %v", r)
	}
	if m := e.do("GET", "/api/me", nil, cookieOf(r)); m.Status != 200 {
		t.Fatalf("%v", m)
	}
	// Signature bound to a different origin fails.
	if r := e.login(a, nil, "https://evil.example"); r.Status != 401 {
		t.Fatalf("origin-bound sig accepted: %v", r)
	}
	// Signature by another key fails.
	other := storetest.NewIdentity()
	if r := e.login(a, func(n, _ []byte) ([]byte, []byte) { return n, other.Sign(auth.AuthMessage(e.srv.URL, n)) }, e.srv.URL); r.Status != 401 {
		t.Fatalf("foreign key: %v", r)
	}
	// Unknown device: indistinguishable 401.
	ghost := acct{Identity: storetest.NewIdentity()}
	if r := e.login(ghost, nil, e.srv.URL); r.Status != 401 || r.Body["error"] != "invalid_credentials" {
		t.Fatalf("%v", r)
	}
	// Replay: the same (nonce, sig) twice.
	ch := e.do("POST", "/api/auth/challenge", map[string]any{"deviceId": a.DeviceID}, "")
	nonce, _ := b64.DecodeString(ch.Body["nonce"].(string))
	body := map[string]any{"deviceId": a.DeviceID, "nonce": store.B64(nonce), "sig": store.B64(a.Sign(auth.AuthMessage(e.srv.URL, nonce)))}
	if r := e.do("POST", "/api/auth/login", body, ""); r.Status != 200 {
		t.Fatalf("%v", r)
	}
	if r := e.do("POST", "/api/auth/login", body, ""); r.Status != 401 {
		t.Fatalf("replayed challenge accepted: %v", r)
	}
	// Expired nonce (> 60 s).
	ch = e.do("POST", "/api/auth/challenge", map[string]any{"deviceId": a.DeviceID}, "")
	nonce, _ = b64.DecodeString(ch.Body["nonce"].(string))
	e.advance(61 * time.Second)
	body = map[string]any{"deviceId": a.DeviceID, "nonce": store.B64(nonce), "sig": store.B64(a.Sign(auth.AuthMessage(e.srv.URL, nonce)))}
	if r := e.do("POST", "/api/auth/login", body, ""); r.Status != 401 {
		t.Fatalf("expired nonce accepted: %v", r)
	}
	// A nonce issued for one device cannot be used by another.
	b, _ := e.registerViaInvite(a)
	ch = e.do("POST", "/api/auth/challenge", map[string]any{"deviceId": a.DeviceID}, "")
	nonce, _ = b64.DecodeString(ch.Body["nonce"].(string))
	body = map[string]any{"deviceId": b.DeviceID, "nonce": store.B64(nonce), "sig": store.B64(b.Sign(auth.AuthMessage(e.srv.URL, nonce)))}
	if r := e.do("POST", "/api/auth/login", body, ""); r.Status != 401 {
		t.Fatalf("cross-device nonce accepted: %v", r)
	}
	// Origin is enforced on login (state-changing).
	if r := e.call("POST", "/api/auth/challenge", map[string]any{"deviceId": a.DeviceID}, "", "https://evil.example"); r.Status != 403 {
		t.Fatalf("%v", r)
	}
	// Disabled accounts cannot log in.
	u2, _ := e.registerViaInvite(a)
	if r := e.do("PUT", "/api/admin/users/"+u2.userID, map[string]any{"disabled": true}, a.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if r := e.login(u2, nil, e.srv.URL); r.Status != 403 {
		t.Fatalf("disabled login: %v", r)
	}
	if r := e.do("GET", "/api/me", nil, u2.token); r.Status != 401 {
		t.Fatalf("disabled session still valid: %v", r)
	}
}

func (e *env) registerViaInvite(admin acct) (acct, resp) {
	e.t.Helper()
	id := newInviteID()
	if r := e.do("POST", "/api/admin/invites", map[string]any{"id": id}, admin.token); r.Status != 201 {
		e.t.Fatalf("admin invite: %v", r)
	}
	idb, _ := b64.DecodeString(id)
	return e.register(map[string]any{"inviteId": store.B64(idb)})
}

func TestRegistrationModes(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	mode := func(want string) {
		t.Helper()
		if r := e.do("GET", "/api/registration", nil, ""); r.Status != 200 || r.Body["mode"] != want {
			t.Fatalf("mode want %s: %v", want, r)
		}
	}
	mode("invite")
	// invite mode (default): needs an invite, which is single-use.
	if _, r := e.register(nil); r.Status != 403 || r.Body["error"] != "invite_required" {
		t.Fatalf("%v", r)
	}
	id := newInviteID()
	e.do("POST", "/api/admin/invites", map[string]any{"id": id, "maxUses": 1}, admin.token)
	idb, _ := b64.DecodeString(id)
	if a, r := e.register(map[string]any{"inviteId": store.B64(idb)}); r.Status != 201 || a.role != "user" {
		t.Fatalf("%v", r)
	}
	if _, r := e.register(map[string]any{"inviteId": store.B64(idb)}); r.Status != 403 || r.Body["error"] != "invite_invalid" {
		t.Fatalf("reuse: %v", r)
	}
	// Expired / unknown invites.
	exp := newInviteID()
	e.do("POST", "/api/admin/invites", map[string]any{"id": exp}, admin.token)
	expb, _ := b64.DecodeString(exp)
	_, _ = e.st.Pool.Exec(bg, `UPDATE invites SET expires_at=now()-interval '1 minute' WHERE id=$1`, expb)
	if _, r := e.register(map[string]any{"inviteId": store.B64(expb)}); r.Status != 403 {
		t.Fatalf("expired: %v", r)
	}
	// closed: even with a valid invite.
	if r := e.do("PUT", "/api/admin/registration", map[string]any{"mode": "closed"}, admin.token); r.Status != 200 {
		t.Fatalf("%v", r)
	}
	live := newInviteID()
	e.do("POST", "/api/admin/invites", map[string]any{"id": live}, admin.token)
	liveb, _ := b64.DecodeString(live)
	if _, r := e.register(map[string]any{"inviteId": store.B64(liveb)}); r.Status != 403 || r.Body["error"] != "registration_closed" {
		t.Fatalf("%v", r)
	}
	mode("closed")
	// open: no invite needed.
	e.do("PUT", "/api/admin/registration", map[string]any{"mode": "open"}, admin.token)
	mode("open")
	if a, r := e.register(nil); r.Status != 201 || a.role != "user" {
		t.Fatalf("%v", r)
	}
	if r := e.do("PUT", "/api/admin/registration", map[string]any{"mode": "bogus"}, admin.token); r.Status != 400 {
		t.Fatalf("%v", r)
	}
	// Admin endpoints need the admin role.
	u, _ := e.register(nil)
	for _, p := range [][2]string{{"GET", "/api/admin/users"}, {"PUT", "/api/admin/registration"}, {"POST", "/api/admin/invites"}} {
		if r := e.do(p[0], p[1], map[string]any{}, u.token); r.Status != 403 {
			t.Fatalf("%v: %v", p, r)
		}
		if r := e.do(p[0], p[1], map[string]any{}, ""); r.Status != 401 {
			t.Fatalf("%v unauth: %v", p, r)
		}
	}
	if r := e.do("GET", "/api/admin/users", nil, admin.token); r.Status != 200 || len(r.Body["users"].([]any)) != 4 {
		t.Fatalf("%v", r)
	}
	if r := e.do("PUT", "/api/admin/users/"+admin.userID, map[string]any{"disabled": true}, admin.token); r.Status != 400 {
		t.Fatalf("self-disable: %v", r)
	}
}

func TestInviteLifecycleAndMembership(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	chat := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, a.token)
	if chat.Status != 201 {
		t.Fatalf("%v", chat)
	}
	chatID := chat.Body["chatId"].(string)
	inv := newInviteID()
	if r := e.do("POST", "/api/invites", map[string]any{"id": inv, "chatId": chatID}, a.token); r.Status != 201 {
		t.Fatalf("%v", r)
	}
	// Anyone with the link can look it up (no auth) and gets the inviter's bundle.
	g := e.do("GET", "/api/invites/"+inv, nil, "")
	if g.Status != 200 || g.Body["chatKind"] != "group" {
		t.Fatalf("%v", g)
	}
	if ik := g.Body["inviter"].(map[string]any)["identityPub"]; ik != b64.EncodeToString(a.IKPub) {
		t.Fatalf("inviter bundle: %v", g.Body["inviter"])
	}
	// The inviter listens for the member frame.
	wsc, _, err := websocket.Dial(bg, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{
		"Cookie": {auth.CookieName + "=" + a.token}, "Origin": {e.srv.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	defer wsc.CloseNow()
	rctx, cancel := context.WithTimeout(bg, 5*time.Second)
	defer cancel()
	if _, _, err := wsc.Read(rctx); err != nil { // welcome
		t.Fatal(err)
	}
	if err := wsc.Write(bg, websocket.MessageText, []byte(`{"t":"hello","cursors":[]}`)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := wsc.Read(rctx); err != nil { // chat_state
		t.Fatal(err)
	}
	// B registers with the chat invite (consumes one use), then joins with a proof (no second use consumed).
	invb, _ := b64.DecodeString(inv)
	b, r := e.register(map[string]any{"inviteId": store.B64(invb)})
	if r.Status != 201 {
		t.Fatalf("register with chat invite: %v", r)
	}
	proof := make([]byte, 32)
	_, _ = rand.Read(proof)
	j := e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(proof)}, b.token)
	if j.Status != 200 || j.Body["chat"].(map[string]any)["chatId"] != chatID {
		t.Fatalf("join: %v", j)
	}
	var stored []byte
	_ = e.st.Pool.QueryRow(bg, `SELECT join_proof FROM chat_members WHERE chat_id=$1 AND user_id=$2`, chatID, b.userID).Scan(&stored)
	if !bytes.Equal(stored, proof) {
		t.Fatal("join_proof not stored")
	}
	var uses int
	_ = e.st.Pool.QueryRow(bg, `SELECT uses FROM invites WHERE id=$1`, invb).Scan(&uses)
	if uses != 1 {
		t.Fatalf("uses=%d (register+join must count once)", uses)
	}
	_, msg, err := wsc.Read(rctx)
	if err != nil {
		t.Fatal(err)
	}
	var mf map[string]any
	_ = json.Unmarshal(msg, &mf)
	if mf["t"] != "member" || mf["op"] != "join" || mf["userId"] != b.userID || mf["joinProof"] != b64.EncodeToString(proof) ||
		mf["deviceBundle"].(map[string]any)["deviceId"] != b.DeviceID {
		t.Fatalf("member frame: %v", mf)
	}
	// Joining twice is a conflict; the proof length is validated.
	if r := e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(proof)}, b.token); r.Status != 409 {
		t.Fatalf("%v", r)
	}
	// Bundles: members can fetch each other; outsiders cannot (and learn nothing).
	if r := e.do("GET", "/api/devices/"+b.DeviceID+"/bundle", nil, a.token); r.Status != 200 || r.Body["spk"] == nil {
		t.Fatalf("%v", r)
	}
	out, _ := e.registerViaInvite(a)
	if r := e.do("GET", "/api/devices/"+b.DeviceID+"/bundle", nil, out.token); r.Status != 404 {
		t.Fatalf("outsider bundle: %v", r)
	}
	if r := e.do("GET", "/api/devices/"+out.DeviceID+"/bundle", nil, out.token); r.Status != 200 {
		t.Fatalf("own bundle: %v", r)
	}
	// Every active member may create group invites (see invites_member_test.go for the full matrix).
	if r := e.do("POST", "/api/invites", map[string]any{"id": newInviteID(), "chatId": chatID}, b.token); r.Status != 201 {
		t.Fatalf("%v", r)
	}
	// Outsider cannot create invites for the chat.
	if r := e.do("POST", "/api/invites", map[string]any{"id": newInviteID(), "chatId": chatID}, out.token); r.Status != 404 {
		t.Fatalf("%v", r)
	}
	// Revocation.
	inv2 := newInviteID()
	e.do("POST", "/api/invites", map[string]any{"id": inv2, "chatId": chatID}, a.token)
	if r := e.do("DELETE", "/api/invites/"+inv2, nil, b.token); r.Status != 404 {
		t.Fatalf("non-admin revoke: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+inv2, nil, a.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if r := e.do("POST", "/api/invites/"+inv2+"/join", map[string]any{"proof": store.B64(proof)}, out.token); r.Status != 404 || r.Body["error"] != "invite_invalid" {
		t.Fatalf("revoked: %v", r)
	}
	if r := e.do("GET", "/api/invites/"+inv2, nil, ""); r.Status != 404 {
		t.Fatalf("%v", r)
	}
	// Leave: 204 once, then 404; afterwards the bundle of the leaver is hidden from the former chat.
	if r := e.do("DELETE", "/api/chats/"+chatID+"/members/me", nil, b.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if r := e.do("DELETE", "/api/chats/"+chatID+"/members/me", nil, b.token); r.Status != 404 {
		t.Fatalf("%v", r)
	}
	if r := e.do("GET", "/api/devices/"+b.DeviceID+"/bundle", nil, a.token); r.Status != 404 {
		t.Fatalf("bundle after leave: %v", r)
	}
	// Direct invites are single-use.
	d := e.do("POST", "/api/chats", map[string]any{"kind": "direct"}, a.token).Body["chatId"].(string)
	di := newInviteID()
	e.do("POST", "/api/invites", map[string]any{"id": di, "chatId": d}, a.token)
	if r := e.do("POST", "/api/invites/"+di+"/join", map[string]any{"proof": store.B64(proof)}, b.token); r.Status != 200 {
		t.Fatalf("%v", r)
	}
	if r := e.do("POST", "/api/invites/"+di+"/join", map[string]any{"proof": store.B64(proof)}, out.token); r.Status != 404 && r.Status != 409 {
		t.Fatalf("direct invite reuse: %v", r)
	}
}

func TestOriginChecksOnStateChangingRequests(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	for _, tc := range []struct{ name, origin string }{{"evil", "https://evil.example"}, {"none", ""}, {"null", "null"}} {
		if r := e.call("POST", "/api/chats", map[string]any{"kind": "direct"}, a.token, tc.origin); r.Status != 403 || r.Body["error"] != "origin_denied" {
			t.Fatalf("%s: %v", tc.name, r)
		}
	}
	// Same host is accepted whatever the scheme (TLS terminates at the proxy); GET needs no Origin.
	if r := e.call("POST", "/api/chats", map[string]any{"kind": "direct"}, a.token, "https://"+strings.TrimPrefix(e.srv.URL, "http://")); r.Status != 201 {
		t.Fatalf("%v", r)
	}
	if r := e.call("GET", "/api/me", nil, a.token, ""); r.Status != 200 {
		t.Fatalf("%v", r)
	}
	// Registration is state-changing too.
	id := storetest.NewIdentity()
	if r := e.call("POST", "/api/register", registerBody(id, map[string]any{"setupToken": "env-setup"}), "", "https://evil.example"); r.Status != 403 {
		t.Fatalf("%v", r)
	}
	// Configured extra origins.
	e2 := newEnv(t, func(c *api.Config) {
		c.Auth = &auth.Service{Store: c.Store, InsecureCookie: true, ExtraOrigins: []string{"https://chat.example.com"}}
	})
	if r := e2.call("POST", "/api/auth/challenge", map[string]any{"deviceId": store.NewUUID()}, "", "https://chat.example.com"); r.Status != 200 {
		t.Fatalf("%v", r)
	}
}

func TestRateLimits(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) {
		c.Limits = api.Limits{
			Auth:     ratelimit.New(3, time.Hour, 3),
			Register: ratelimit.New(2, time.Hour, 2),
			Invite:   ratelimit.New(4, time.Hour, 4),
			Circuit:  ratelimit.NewCircuit(3, time.Minute, time.Hour),
			API:      ratelimit.New(5, time.Hour, 5),
		}
	})
	// register: 2 per hour per IP.
	for i := 0; i < 2; i++ {
		e.register(map[string]any{"setupToken": "wrong"})
	}
	if _, r := e.register(nil); r.Status != 429 || r.Body["error"] != "rate_limited" {
		t.Fatalf("register limit: %v", r)
	}
	// auth: 3 challenges per hour per IP.
	var last resp
	for i := 0; i < 4; i++ {
		last = e.do("POST", "/api/auth/challenge", map[string]any{"deviceId": store.NewUUID()}, "")
	}
	if last.Status != 429 {
		t.Fatalf("auth limit: %v", last)
	}
	// invite lookups: failures trip the global circuit (3 failures) before the 4-per-IP limit.
	for i := 0; i < 3; i++ {
		if r := e.do("GET", "/api/invites/"+newInviteID(), nil, ""); r.Status != 404 {
			t.Fatalf("%v", r)
		}
	}
	if r := e.do("GET", "/api/invites/"+newInviteID(), nil, ""); r.Status != 429 || r.Body["error"] != "try_later" {
		t.Fatalf("circuit: %v", r)
	}
}

func TestPerDeviceAPIRateLimit(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) { c.Limits.API = ratelimit.New(5, time.Hour, 5) })
	a := e.admin()
	var n429 int
	for i := 0; i < 8; i++ {
		if e.do("GET", "/api/me", nil, a.token).Status == 429 {
			n429++
		}
	}
	if n429 != 3 {
		t.Fatalf("429s=%d", n429)
	}
}

func TestBodyCapAndUnknownRoute(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	big := []byte(`{"kind":"` + strings.Repeat("x", 20<<10) + `"}`)
	if r := e.do("POST", "/api/chats", big, a.token); r.Status != 413 {
		t.Fatalf("%v", r)
	}
	if r := e.do("POST", "/api/chats", []byte(`{not json`), a.token); r.Status != 400 {
		t.Fatalf("%v", r)
	}
	if r := e.do("GET", "/api/nope", nil, ""); r.Status != 404 || r.Body["error"] != "not_found" {
		t.Fatalf("%v", r)
	}
}

func TestPrekeyRotation(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	if r := e.do("PUT", "/api/prekeys", map[string]any{"spk": spkBody(a.Identity, 2)}, a.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if r := e.do("PUT", "/api/prekeys", map[string]any{"spk": spkBody(a.Identity, 2)}, a.token); r.Status != 409 {
		t.Fatalf("dup key id: %v", r)
	}
	// Signed for another device id: rejected.
	other := storetest.NewIdentity()
	other.IK, other.IKPub = a.IK, a.IKPub
	if r := e.do("PUT", "/api/prekeys", map[string]any{"spk": spkBody(other, 3)}, a.token); r.Status != 400 {
		t.Fatalf("spk bound to other device accepted: %v", r)
	}
	b := e.do("GET", "/api/devices/"+a.DeviceID+"/bundle", nil, a.token)
	if int(b.Body["spk"].(map[string]any)["keyId"].(float64)) != 2 {
		t.Fatalf("latest spk not served: %v", b.Body)
	}
}

func TestTurnCredentials(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) { c.TurnSecret = "s3cret"; c.TurnURLs = []string{"turn:example.com:3478"} })
	a := e.admin()
	r := e.do("GET", "/api/turn", nil, a.token)
	if r.Status != 200 {
		t.Fatalf("%v", r)
	}
	u, p := r.Body["username"].(string), r.Body["password"].(string)
	m := hmac.New(sha1.New, []byte("s3cret"))
	m.Write([]byte(u))
	if p != base64.StdEncoding.EncodeToString(m.Sum(nil)) {
		t.Fatal("bad password")
	}
	exp, _ := strconv.ParseInt(strings.SplitN(u, ":", 2)[0], 10, 64)
	if d := time.Until(time.Unix(exp, 0)); d < 59*time.Minute || d > 121*time.Minute || r.Body["ttl"].(float64) != 3600 {
		t.Fatalf("expiry %v", d)
	}
	if r := e.do("GET", "/api/turn", nil, ""); r.Status != 401 {
		t.Fatalf("unauth turn: %v", r)
	}
	e2 := newEnv(t, withSetup)
	if r := e2.do("GET", "/api/turn", nil, e2.admin().token); r.Status != 404 {
		t.Fatalf("%v", r)
	}
}

func TestTurnStunOnlyMode(t *testing.T) {
	stun := []string{"stun:stun.example.com:3478"}
	// STUN-only: no TURN_SECRET, STUN_URLS set -> 200 with no credentials, the direct flag, ttl 3600; still authenticated.
	e := newEnv(t, withSetup, func(c *api.Config) { c.StunURLs = stun })
	a := e.admin()
	r := e.do("GET", "/api/turn", nil, a.token)
	if r.Status != 200 || r.Body["username"] != "" || r.Body["password"] != "" || r.Body["ttl"].(float64) != 3600 || r.Body["direct"] != true {
		t.Fatalf("stun-only: %v", r)
	}
	if u, _ := r.Body["urls"].([]any); len(u) != 1 || u[0] != stun[0] {
		t.Fatalf("urls: %v", r.Body["urls"])
	}
	if r := e.do("GET", "/api/turn", nil, ""); r.Status != 401 {
		t.Fatalf("unauth: %v", r)
	}
	// TURN wins: STUN_URLS is not added and there is no direct flag (relay-only default privacy stays).
	e2 := newEnv(t, withSetup, func(c *api.Config) {
		c.TurnSecret, c.TurnURLs, c.StunURLs = "s3cret", []string{"turn:example.com:3478"}, stun
	})
	r = e2.do("GET", "/api/turn", nil, e2.admin().token)
	if _, has := r.Body["direct"]; r.Status != 200 || has || r.Body["username"] == "" {
		t.Fatalf("turn mode: %v", r)
	}
	if u, _ := r.Body["urls"].([]any); len(u) != 1 || u[0] != "turn:example.com:3478" {
		t.Fatalf("turn urls: %v", r.Body["urls"])
	}
	// neither: unchanged 404
	e3 := newEnv(t, withSetup)
	if r := e3.do("GET", "/api/turn", nil, e3.admin().token); r.Status != 404 || r.Body["error"] != "turn_disabled" {
		t.Fatalf("none: %v", r)
	}
}

func TestSessionSlidesAndDisableDropsWS(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	u, _ := e.registerViaInvite(a)
	h, _ := auth.HashTokenString(u.token)
	_, _ = e.st.Pool.Exec(bg, `UPDATE sessions SET expires_at=now()+interval '10 days' WHERE token_hash=$1`, h)
	r := e.do("GET", "/api/me", nil, u.token)
	if r.Status != 200 || cookieOf(r) != u.token {
		t.Fatalf("cookie not refreshed on slide: %v %v", r.Status, r.Header)
	}
	var days float64
	_ = e.st.Pool.QueryRow(bg, `SELECT extract(epoch from expires_at-now())/86400 FROM sessions WHERE token_hash=$1`, h).Scan(&days)
	if days < 89 {
		t.Fatalf("expiry not extended: %v days", days)
	}
	// Expired sessions are rejected.
	_, _ = e.st.Pool.Exec(bg, `UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1`, h)
	if r := e.do("GET", "/api/me", nil, u.token); r.Status != 401 {
		t.Fatalf("%v", r)
	}
	// Disabling drops a live WebSocket.
	u2, _ := e.registerViaInvite(a)
	wsc, _, err := websocket.Dial(bg, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{
		"Cookie": {auth.CookieName + "=" + u2.token}, "Origin": {e.srv.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	defer wsc.CloseNow()
	rctx, cancel := context.WithTimeout(bg, 5*time.Second)
	defer cancel()
	_, _, _ = wsc.Read(rctx) // welcome
	_ = wsc.Write(bg, websocket.MessageText, []byte(`{"t":"hello","cursors":[]}`))
	storetest.Eventually(t, 2*time.Second, func() bool { return e.hub.Online(u2.userID) == 1 }, "registered after hello")
	e.do("PUT", "/api/admin/users/"+u2.userID, map[string]any{"disabled": true}, a.token)
	if _, _, err := wsc.Read(rctx); err == nil {
		t.Fatal("connection of disabled user survived")
	}
	if rctx.Err() != nil {
		t.Fatal("timed out waiting for the drop")
	}
}

type wsc struct {
	t  *testing.T
	c  *websocket.Conn
	ch chan map[string]any
}

func (e *env) wsDial(a acct) *wsc {
	e.t.Helper()
	c, _, err := websocket.Dial(bg, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{
		"Cookie": {auth.CookieName + "=" + a.token}, "Origin": {e.srv.URL}}})
	if err != nil {
		e.t.Fatal(err)
	}
	w := &wsc{e.t, c, make(chan map[string]any, 1000)}
	go func() {
		for {
			_, b, err := c.Read(bg)
			if err != nil {
				close(w.ch)
				return
			}
			var m map[string]any
			_ = json.Unmarshal(b, &m)
			w.ch <- m
		}
	}()
	e.t.Cleanup(func() { c.CloseNow() })
	w.next("welcome")
	_ = c.Write(bg, websocket.MessageText, []byte(`{"t":"hello","cursors":[]}`))
	return w
}

// next returns the next frame of type typ (skipping others) within 5 s; typ "" means any.
func (w *wsc) next(typ string) map[string]any {
	w.t.Helper()
	for {
		select {
		case m, ok := <-w.ch:
			if !ok {
				w.t.Fatalf("connection closed waiting for %s", typ)
			}
			if typ == "" || m["t"] == typ {
				return m
			}
		case <-time.After(5 * time.Second):
			w.t.Fatalf("timeout waiting for %s", typ)
		}
	}
}

func (w *wsc) quiet(typ string) {
	w.t.Helper()
	select {
	case m := <-w.ch:
		if m != nil && m["t"] == typ {
			w.t.Fatalf("unexpected %v", m)
		}
	case <-time.After(300 * time.Millisecond):
	}
}

func (w *wsc) send(v map[string]any) {
	b, _ := json.Marshal(v)
	_ = w.c.Write(bg, websocket.MessageText, b)
}

func TestRemoveMemberEndToEnd(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	chatID := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, a.token).Body["chatId"].(string)
	join := func() acct {
		inv := newInviteID()
		e.do("POST", "/api/invites", map[string]any{"id": inv, "chatId": chatID}, a.token)
		invb, _ := b64.DecodeString(inv)
		u, r := e.register(map[string]any{"inviteId": store.B64(invb)})
		if r.Status != 201 {
			t.Fatalf("%v", r)
		}
		if j := e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(make([]byte, 32))}, u.token); j.Status != 200 {
			t.Fatalf("%v", j)
		}
		return u
	}
	b, c := join(), join()
	wa, wb, wcc := e.wsDial(a), e.wsDial(b), e.wsDial(c)
	for _, w := range []*wsc{wa, wb, wcc} {
		w.next("chat_state")
	}
	// Authorisation.
	if r := e.do("DELETE", "/api/chats/"+chatID+"/members/"+c.userID, nil, b.token); r.Status != 403 {
		t.Fatalf("non-admin: %v", r)
	}
	if r := e.do("DELETE", "/api/chats/"+chatID+"/members/"+a.userID, nil, a.token); r.Status != 400 {
		t.Fatalf("self: %v", r)
	}
	out, _ := e.registerViaInvite(a)
	if r := e.do("DELETE", "/api/chats/"+chatID+"/members/"+out.userID, nil, a.token); r.Status != 404 {
		t.Fatalf("non-member: %v", r)
	}
	if r := e.do("DELETE", "/api/chats/"+chatID+"/members/"+b.userID, nil, ""); r.Status != 401 {
		t.Fatalf("unauth: %v", r)
	}
	if r := e.call("DELETE", "/api/chats/"+chatID+"/members/"+b.userID, nil, a.token, "https://evil.example"); r.Status != 403 {
		t.Fatalf("origin: %v", r)
	}
	// Remove B.
	if r := e.do("DELETE", "/api/chats/"+chatID+"/members/"+b.userID, nil, a.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if m := wb.next("removed"); m["chatId"] != chatID {
		t.Fatal(m)
	}
	for _, w := range []*wsc{wa, wcc} {
		if m := w.next("member"); m["op"] != "removed" || m["userId"] != b.userID {
			t.Fatalf("%v", m)
		}
	}
	// B's live connection stops receiving; B cannot send or sync.
	mid := store.NewUUID()
	env1 := make([]byte, 100)
	env1[0] = 1
	wa.send(map[string]any{"t": "send", "chatId": chatID, "clientMsgId": mid, "envelope": b64.EncodeToString(env1)})
	wa.next("sent")
	wcc.next("msg")
	wb.quiet("msg")
	wb.send(map[string]any{"t": "send", "chatId": chatID, "clientMsgId": store.NewUUID(), "envelope": b64.EncodeToString(env1)})
	if m := wb.next("error"); m["code"] != "not_member" {
		t.Fatal(m)
	}
	wb.send(map[string]any{"t": "sync_more", "chatId": chatID, "afterSeq": 0})
	if m := wb.next("error"); m["code"] != "not_member" {
		t.Fatal(m)
	}
	// Leave with the last admin gone promotes someone; direct chats cannot remove members.
	d := e.do("POST", "/api/chats", map[string]any{"kind": "direct"}, a.token).Body["chatId"].(string)
	if r := e.do("DELETE", "/api/chats/"+d+"/members/"+c.userID, nil, a.token); r.Status != 404 && r.Status != 400 {
		t.Fatalf("%v", r)
	}
	if r := e.do("DELETE", "/api/chats/"+chatID+"/members/me", nil, a.token); r.Status != 204 {
		t.Fatal(r)
	}
	if m := wcc.next("member"); m["op"] != "leave" {
		t.Fatalf("%v", m)
	}
	if m := wcc.next("member"); m["op"] != "promoted" || m["userId"] != c.userID {
		t.Fatalf("%v", m)
	}
}

func TestSetMemberRoleEndToEnd(t *testing.T) {
	e := newEnv(t, withSetup)
	a := e.admin()
	chatID := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, a.token).Body["chatId"].(string)
	join := func() acct {
		inv := newInviteID()
		e.do("POST", "/api/invites", map[string]any{"id": inv, "chatId": chatID}, a.token)
		invb, _ := b64.DecodeString(inv)
		u, r := e.register(map[string]any{"inviteId": store.B64(invb)})
		if r.Status != 201 {
			t.Fatalf("%v", r)
		}
		if j := e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(make([]byte, 32))}, u.token); j.Status != 200 {
			t.Fatalf("%v", j)
		}
		return u
	}
	b, c := join(), join()
	wa, wb, wcc := e.wsDial(a), e.wsDial(b), e.wsDial(c)
	for _, w := range []*wsc{wa, wb, wcc} {
		w.next("chat_state")
	}
	path := func(u acct) string { return "/api/chats/" + chatID + "/members/" + u.userID }
	role := map[string]any{"role": "admin"}
	if r := e.do("PUT", path(c), role, b.token); r.Status != 403 {
		t.Fatalf("non-admin: %v", r)
	}
	if r := e.do("PUT", path(a), role, a.token); r.Status != 400 {
		t.Fatalf("self: %v", r)
	}
	if r := e.do("PUT", path(b), map[string]any{"role": "owner"}, a.token); r.Status != 400 {
		t.Fatalf("bad role: %v", r)
	}
	out, _ := e.registerViaInvite(a)
	if r := e.do("PUT", path(out), role, a.token); r.Status != 404 {
		t.Fatalf("non-member: %v", r)
	}
	if r := e.do("PUT", path(b), role, ""); r.Status != 401 {
		t.Fatalf("unauth: %v", r)
	}
	if r := e.call("PUT", path(b), role, a.token, "https://evil.example"); r.Status != 403 {
		t.Fatalf("origin: %v", r)
	}
	d := e.do("POST", "/api/chats", map[string]any{"kind": "direct"}, a.token).Body["chatId"].(string)
	if r := e.do("PUT", "/api/chats/"+d+"/members/"+b.userID, role, a.token); r.Status != 400 {
		t.Fatalf("direct: %v", r)
	}
	if r := e.do("PUT", path(b), role, a.token); r.Status != 204 {
		t.Fatalf("promote: %v", r)
	}
	for _, w := range []*wsc{wa, wb, wcc} {
		if m := w.next("member"); m["op"] != "promoted" || m["userId"] != b.userID || m["chatId"] != chatID {
			t.Fatalf("%v", m)
		}
	}
	// A repeat is a silent no-op; the new admin can demote the old one, who is announced as demoted.
	if r := e.do("PUT", path(b), role, a.token); r.Status != 204 {
		t.Fatalf("repeat: %v", r)
	}
	wa.quiet("member")
	if r := e.do("PUT", path(a), map[string]any{"role": "member"}, b.token); r.Status != 204 {
		t.Fatalf("demote: %v", r)
	}
	for _, w := range []*wsc{wa, wb, wcc} {
		if m := w.next("member"); m["op"] != "demoted" || m["userId"] != a.userID {
			t.Fatalf("%v", m)
		}
	}
	if r := e.do("PUT", path(c), role, a.token); r.Status != 403 {
		t.Fatalf("demoted admin: %v", r)
	}
}

func TestClientIPTrust(t *testing.T) {
	tr, fl := true, false
	for _, tc := range []struct {
		name, remote, xff string
		trust             *bool
		want              string
	}{
		{"public peer spoofing XFF is ignored (auto)", "8.8.8.8:5555", "1.2.3.4", nil, "8.8.8.8"},
		{"loopback proxy (auto)", "127.0.0.1:1", "9.9.9.9, 203.0.113.7", nil, "203.0.113.7"},
		{"docker bridge (auto)", "172.18.0.3:1", "203.0.113.7", nil, "203.0.113.7"},
		{"rfc1918 (auto)", "10.1.2.3:1", "203.0.113.7", nil, "203.0.113.7"},
		{"unique-local v6 (auto)", "[fd00::1]:1", "203.0.113.7", nil, "203.0.113.7"},
		{"private peer without header", "192.168.1.5:1", "", nil, "192.168.1.5"},
		{"forced true trusts public peer", "8.8.8.8:1", "1.2.3.4", &tr, "1.2.3.4"},
		{"forced false ignores private proxy", "127.0.0.1:1", "1.2.3.4", &fl, "127.0.0.1"},
	} {
		if got := api.ClientIP(tc.remote, tc.xff, tc.trust); got != tc.want {
			t.Errorf("%s: got %s want %s", tc.name, got, tc.want)
		}
	}
}

// Realistic Cloudflare Tunnel header sets: the direct peer is cloudflared on the docker bridge.
func TestClientIPCloudflareTunnel(t *testing.T) {
	tr, fl := true, false
	const bridge = "172.18.0.5:41234"
	for _, tc := range []struct {
		name, remote, xff, cf string
		trust                 *bool
		trustCF               bool
		want                  string
	}{
		{"XFF client only", bridge, "198.51.100.9", "198.51.100.9", nil, false, "198.51.100.9"},
		{"client spoofs XFF, Cloudflare appends the real IP (right-most wins)", bridge, "1.1.1.1, 198.51.100.9", "198.51.100.9", nil, false, "198.51.100.9"},
		{"spoofed CF-Connecting-IP is replaced by Cloudflare; mode on uses it", bridge, "6.6.6.6, 198.51.100.9", "198.51.100.9", nil, true, "198.51.100.9"},
		{"mode on, IPv6 client normalised", bridge, "2001:db8::7", "2001:0db8:0:0:0:0:0:7", nil, true, "2001:db8::7"},
		{"mode on, header missing: falls back to XFF", bridge, "198.51.100.9", "", nil, true, "198.51.100.9"},
		{"mode on, garbage header: falls back to XFF", bridge, "198.51.100.9", "not-an-ip", nil, true, "198.51.100.9"},
		{"mode on, public peer (origin exposed directly): headers ignored", "8.8.8.8:1", "1.1.1.1", "2.2.2.2", nil, true, "8.8.8.8"},
		{"mode off: CF-Connecting-IP ignored", bridge, "198.51.100.9", "2.2.2.2", nil, false, "198.51.100.9"},
		{"mode on, TRUST_PROXY=false: nothing trusted", bridge, "198.51.100.9", "198.51.100.9", &fl, true, "172.18.0.5"},
		{"mode on, TRUST_PROXY=true, public peer", "8.8.8.8:1", "1.1.1.1", "2.2.2.2", &tr, true, "2.2.2.2"},
		{"no proxy headers at all: the bridge IP (all users would share it)", bridge, "", "", nil, true, "172.18.0.5"},
	} {
		if got := api.ClientIPCF(tc.remote, tc.xff, tc.cf, tc.trust, tc.trustCF); got != tc.want {
			t.Errorf("%s: got %s want %s", tc.name, got, tc.want)
		}
	}
}

func TestWebSocketUpgradeRateLimit(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) { c.Limits.WSUpgrade = ratelimit.New(2, time.Hour, 2) })
	a := e.admin()
	for i := 0; i < 2; i++ {
		e.wsDial(a)
	}
	_, resp, err := websocket.Dial(bg, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{
		"Cookie": {auth.CookieName + "=" + a.token}, "Origin": {e.srv.URL}}})
	if err == nil || resp == nil || resp.StatusCode != 429 {
		t.Fatalf("third upgrade: %v %v", err, resp)
	}
}

func TestBootstrapDropsStaleStoredTokenWhenEnvTokenSet(t *testing.T) {
	st := storetest.New(t)
	_ = st.SetSetting(bg, store.SettingSetupToken, make([]byte, 32))
	srv := api.New(api.Config{Store: st, Hub: hub.New(), Auth: &auth.Service{Store: st}, SetupTokenEnv: "env-setup"})
	if err := srv.Bootstrap(bg); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := st.GetSetting(bg, store.SettingSetupToken); ok {
		t.Fatal("stale stored token survived")
	}
}

func TestMaxUsersCapsRegistrations(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) { c.RegistrationDefault = "open"; c.MaxUsers = 3 })
	admin := e.admin()
	var users []acct
	for i := 0; i < 2; i++ {
		a, r := e.register(nil)
		if r.Status != 201 {
			t.Fatalf("user %d under the cap: %v", i, r)
		}
		users = append(users, a)
	}
	if _, r := e.register(nil); r.Status != 403 || r.Body["error"] != "users_limit" {
		t.Fatalf("over the cap: %v", r)
	}
	// Disabling an account frees its slot.
	if r := e.do("PUT", "/api/admin/users/"+users[0].userID, map[string]any{"disabled": true}, admin.token); r.Status != 204 {
		t.Fatalf("disable: %v", r)
	}
	if _, r := e.register(nil); r.Status != 201 {
		t.Fatalf("slot not freed: %v", r)
	}
	if _, r := e.register(nil); r.Status != 403 || r.Body["error"] != "users_limit" {
		t.Fatalf("cap must hold again: %v", r)
	}
}

func TestMaxUsersHoldsUnderParallelRegistrations(t *testing.T) {
	e := newEnv(t, func(c *api.Config) { c.RegistrationDefault = "open"; c.MaxUsers = 5 })
	var wg sync.WaitGroup
	var mu sync.Mutex
	created := 0
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, r := e.register(nil); r.Status == 201 {
				mu.Lock()
				created++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if created != 5 {
		t.Fatalf("created %d accounts, want exactly 5", created)
	}
}
