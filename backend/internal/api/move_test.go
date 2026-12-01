package api_test

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/e2eref"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

// mcall is e.call with an optional session cookie AND an optional `Authorization: Move` token.
func (e *env) mcall(method, path string, body any, cookie, moveTok string) resp {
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
	req.Header.Set("Origin", e.srv.URL)
	if cookie != "" {
		req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: cookie})
	}
	if moveTok != "" {
		req.Header.Set("Authorization", "Move "+moveTok)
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

// mv is one rendezvous as the NEW device sees it.
type mv struct {
	e        *env
	rid, tok []byte
	ridS     string
	tokS     string
	nid      *storetest.Identity
}

func (e *env) newMV() *mv {
	m := &mv{e: e, rid: make([]byte, 16), tok: make([]byte, 32), nid: storetest.NewIdentity()}
	_, _ = rand.Read(m.rid)
	_, _ = rand.Read(m.tok)
	m.ridS, m.tokS = b64.EncodeToString(m.rid), b64.EncodeToString(m.tok)
	return m
}

func (m *mv) create() resp {
	h := sha256.Sum256(m.tok)
	return m.e.do("POST", "/api/move", map[string]any{"rid": store.B64(m.rid), "tokenHash": store.B64(h[:])}, "")
}
func (m *mv) mustCreate() {
	m.e.t.Helper()
	if r := m.create(); r.Status != 201 || r.Body["expiresAt"] == nil {
		m.e.t.Fatalf("create: %v", r)
	}
}

func p256Pub(t *testing.T) []byte {
	k, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return k.PublicKey().Bytes()
}

func (m *mv) offer(a acct, eOld []byte) resp {
	return m.e.do("POST", "/api/move/"+m.ridS+"/offer", map[string]any{"eOld": store.B64(eOld)}, a.token)
}
func (m *mv) mustOffer(a acct) []byte {
	m.e.t.Helper()
	eOld := p256Pub(m.e.t)
	if r := m.offer(a, eOld); r.Status != 200 {
		m.e.t.Fatalf("offer: %v", r)
	}
	return eOld
}
func (m *mv) poll() resp { return m.e.mcall("GET", "/api/move/"+m.ridS, nil, "", m.tokS) }
func (m *mv) pollOld(a acct) resp {
	return m.e.mcall("GET", "/api/move/"+m.ridS, nil, a.token, "")
}
func (m *mv) answer(ans []byte) resp {
	return m.e.mcall("POST", "/api/move/"+m.ridS+"/answer", map[string]any{"answer": store.B64(ans)}, "", m.tokS)
}
func (m *mv) pkg() resp { return m.e.mcall("GET", "/api/move/"+m.ridS+"/package", nil, "", m.tokS) }

// commitBody builds a correct commit of account a to m.nid; mutate may tamper with it.
func (m *mv) commitBody(a acct, pkg []byte) (map[string]any, []byte, []byte) {
	e := m.e
	link, err := e2eref.LinkBytes(e2eref.LinkKindMove, rawID(e.t, a.userID), rawID(e.t, a.DeviceID), rawID(e.t, m.nid.DeviceID), m.nid.IKPub, uint64(time.Now().UnixMilli()))
	if err != nil {
		e.t.Fatal(err)
	}
	sig, err := e2eref.SignLink(a.IK, link)
	if err != nil {
		e.t.Fatal(err)
	}
	return map[string]any{"link": store.B64(link), "linkSig": store.B64(sig), "identityPub": store.B64(m.nid.IKPub), "deviceId": m.nid.DeviceID,
		"spk": spkBody(m.nid, 1), "package": store.B64(pkg)}, link, sig
}
func (m *mv) commit(a acct, body any) resp {
	return m.e.do("POST", "/api/move/"+m.ridS+"/commit", body, a.token)
}

// toAnswered drives a session to state answered and returns it.
func (e *env) toAnswered(a acct) *mv {
	e.t.Helper()
	m := e.newMV()
	m.mustCreate()
	m.mustOffer(a)
	if r := m.answer([]byte("sealed-answer")); r.Status != 200 {
		e.t.Fatalf("answer: %v", r)
	}
	return m
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.st.Pool.QueryRow(bg, q, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func errIs(t *testing.T, r resp, status int, code string) {
	t.Helper()
	if r.Status != status || r.Body["error"] != code {
		t.Fatalf("want %d %s, got %d %v", status, code, r.Status, r.Body)
	}
}

// lockedBuf is a concurrency-safe log sink.
type lockedBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lockedBuf) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

func TestMoveHappyPath(t *testing.T) {
	logs := &lockedBuf{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(old)

	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	b, _ := e.registerViaInvite(admin)
	chat := e.directPair(a, b)
	wb := e.wsDial(b)
	wb.next("chat_state")
	oldWS := e.wsDial(a)
	oldWS.next("chat_state")

	m := e.newMV()
	m.mustCreate()
	// NEW side polls: open, no eOld yet. OLD side is not bound yet: generic 404.
	if r := m.poll(); r.Status != 200 || r.Body["state"] != "open" || r.Body["eOld"] != nil {
		t.Fatalf("poll open: %v", r)
	}
	if r := m.pollOld(a); r.Status != 404 {
		t.Fatalf("unbound old poll: %v", r)
	}
	eOld := m.mustOffer(a)
	if r := m.poll(); r.Body["state"] != "offered" || r.Body["eOld"] != b64.EncodeToString(eOld) {
		t.Fatalf("poll offered: %v", r)
	}
	if r := m.pollOld(a); r.Status != 200 || r.Body["state"] != "offered" || r.Body["answer"] != nil || r.Body["eOld"] != nil {
		t.Fatalf("old poll offered: %v", r)
	}
	ans := []byte("opaque-sealed-answer")
	if r := m.answer(ans); r.Status != 200 {
		t.Fatalf("answer: %v", r)
	}
	if r := m.pollOld(a); r.Body["state"] != "answered" || r.Body["answer"] != b64.EncodeToString(ans) {
		t.Fatalf("old poll answered: %v", r)
	}
	if r := m.poll(); r.Body["answer"] != nil {
		t.Fatalf("new side must not get its own answer echoed: %v", r)
	}
	pkg := []byte("sealed-state-package")
	body, link, sig := m.commitBody(a, pkg)
	if r := m.commit(a, body); r.Status != 200 || r.Body["ok"] != true {
		t.Fatalf("commit: %v", r)
	}
	// Package not readable before... it is committed now: poll shows it.
	if r := m.poll(); r.Body["state"] != "committed" {
		t.Fatalf("poll committed: %v", r)
	}
	// The old session is gone; the old device is retired.
	if r := e.do("GET", "/api/me", nil, a.token); r.Status != 401 {
		t.Fatalf("old session: %v", r)
	}
	errIs(t, e.login(a, nil, e.srv.URL), 401, "device_retired")
	// The new device logs in with its fresh key.
	na := acct{Identity: m.nid, userID: a.userID}
	lr := e.login(na, nil, e.srv.URL)
	if lr.Status != 200 || lr.Body["deviceId"] != m.nid.DeviceID {
		t.Fatalf("new login: %v", lr)
	}
	if r := e.do("GET", "/api/me", nil, cookieOf(lr)); r.Status != 200 || r.Body["userId"] != a.userID {
		t.Fatalf("me: %v", r)
	}
	// Single-read package.
	if r := m.pkg(); r.Status != 200 || r.Body["package"] != b64.EncodeToString(pkg) {
		t.Fatalf("package: %v", r)
	}
	if r := m.pkg(); r.Status != 404 {
		t.Fatalf("second package read: %v", r)
	}
	if n := e.count(`SELECT count(*) FROM move_sessions`); n != 0 {
		t.Fatalf("row left after the package read: %d", n)
	}
	// The online peer gets chat_state with the move link, which verifies with the reference client algorithm.
	cs := wb.next("chat_state")
	if cs["chatId"] != chat {
		t.Fatalf("chat %v", cs["chatId"])
	}
	m1 := memberOf(t, cs, a.userID)
	if m1["deviceId"] != m.nid.DeviceID {
		t.Fatalf("member: %v", m1)
	}
	l := m1["links"].([]any)[0].(map[string]any)
	gotLink, _ := b64.DecodeString(l["link"].(string))
	gotSig, _ := b64.DecodeString(l["sig"].(string))
	if l["kind"] != "move" || !bytes.Equal(gotLink, link) || !bytes.Equal(gotSig, sig) {
		t.Fatalf("link on the wire: %v", l)
	}
	if err := e2eref.VerifyMoveLink(a.IKPub, gotLink, gotSig); err != nil {
		t.Fatalf("link does not verify client-side: %v", err)
	}
	// The old socket was dropped.
	deadline := time.After(5 * time.Second)
	for open := true; open; {
		select {
		case _, ok := <-oldWS.ch:
			open = ok
		case <-deadline:
			t.Fatal("old socket still open")
		}
	}
	// Nothing about the rendezvous reached the logs.
	for _, s := range []string{m.ridS, m.tokS, b64.EncodeToString(ans), b64.EncodeToString(pkg), b64.EncodeToString(eOld)} {
		if strings.Contains(logs.String(), s) {
			t.Fatalf("secret in log: %q", s)
		}
	}
}

func TestMoveCreateValidationAndConflict(t *testing.T) {
	e := newEnv(t, withSetup)
	m := e.newMV()
	h := sha256.Sum256(m.tok)
	for name, body := range map[string]map[string]any{
		"short rid":  {"rid": store.B64(m.rid[:15]), "tokenHash": store.B64(h[:])},
		"no hash":    {"rid": store.B64(m.rid)},
		"short hash": {"rid": store.B64(m.rid), "tokenHash": store.B64(h[:31])},
	} {
		if r := e.do("POST", "/api/move", body, ""); r.Status != 400 || r.Body["error"] != "bad_request" {
			t.Fatalf("%s: %v", name, r)
		}
	}
	m.mustCreate()
	errIs(t, m.create(), 409, "conflict") // rid is unique
	if r := e.call("POST", "/api/move", map[string]any{"rid": store.B64(m.rid)}, "", "https://evil.example"); r.Status != 403 {
		t.Fatalf("origin: %v", r)
	}
	// TTL is 10 minutes.
	var secs float64
	if err := e.st.Pool.QueryRow(bg, `SELECT extract(epoch FROM expires_at-created_at) FROM move_sessions`).Scan(&secs); err != nil || secs != 600 {
		t.Fatalf("ttl %v %v", secs, err)
	}
}

func TestMoveStateMachineRefusals(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	c, _ := e.registerViaInvite(admin)
	m := e.newMV()
	m.mustCreate()

	// answer / commit before offer
	errIs(t, m.answer([]byte("x")), 409, "bad_state")
	body, _, _ := m.commitBody(a, []byte("p"))
	errIs(t, m.commit(a, body), 404, "not_found") // a is not (yet) bound
	if r := m.pkg(); r.Status != 404 {
		t.Fatalf("package before commit: %v", r)
	}
	// offer: shape, then ok, then once only
	if r := m.offer(a, make([]byte, 65)); r.Status != 400 { // not on the curve
		t.Fatalf("bad eOld: %v", r)
	}
	if r := m.offer(a, []byte{1, 2, 3}); r.Status != 400 {
		t.Fatalf("short eOld: %v", r)
	}
	m.mustOffer(a)
	errIs(t, m.offer(a, p256Pub(t)), 409, "bad_state")
	errIs(t, m.offer(c, p256Pub(t)), 409, "bad_state")
	// commit before answer
	errIs(t, m.commit(a, body), 409, "bad_state")
	// answer: size and once
	if r := m.answer(nil); r.Status != 400 {
		t.Fatalf("empty answer: %v", r)
	}
	if r := m.answer(make([]byte, 513)); r.Status != 400 {
		t.Fatalf("513 B answer: %v", r)
	}
	if r := m.answer(make([]byte, 512)); r.Status != 200 {
		t.Fatalf("512 B answer: %v", r)
	}
	errIs(t, m.answer([]byte("again")), 409, "bad_state")
	// commit by another user / the wrong session: generic 404 and nothing changes
	cb, _, _ := m.commitBody(c, []byte("p"))
	errIs(t, m.commit(c, cb), 404, "not_found")
	if r := m.pollOld(c); r.Status != 404 {
		t.Fatalf("poll by non-party: %v", r)
	}
	// a second session of the same user (another device is impossible: one active device); use unauthenticated instead
	if r := e.do("POST", "/api/move/"+m.ridS+"/commit", body, ""); r.Status != 401 {
		t.Fatalf("commit without session: %v", r)
	}
	if e.count(`SELECT count(*) FROM devices WHERE user_id=$1`, a.userID) != 1 {
		t.Fatal("device added by a refused commit")
	}
	// the real commit works; then answer after commit and a second commit are refused
	if r := m.commit(a, body); r.Status != 200 {
		t.Fatalf("commit: %v", r)
	}
	errIs(t, m.answer([]byte("late")), 409, "bad_state")
	if r := m.commit(a, body); r.Status != 401 { // the old session no longer exists
		t.Fatalf("second commit: %v", r)
	}
	// package: single read
	if r := m.pkg(); r.Status != 200 {
		t.Fatalf("pkg: %v", r)
	}
	if r := m.pkg(); r.Status != 404 {
		t.Fatalf("pkg twice: %v", r)
	}
}

func TestMoveTokenAndRidAreGeneric404(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	m := e.toAnswered(a)
	wrong := b64.EncodeToString(bytes.Repeat([]byte{7}, 32))
	other := e.newMV() // never created
	want := e.mcall("GET", "/api/move/"+other.ridS, nil, "", other.tokS)
	for name, r := range map[string]resp{
		"wrong token":    e.mcall("GET", "/api/move/"+m.ridS, nil, "", wrong),
		"short token":    e.mcall("GET", "/api/move/"+m.ridS, nil, "", "AAAA"),
		"no credentials": e.mcall("GET", "/api/move/"+m.ridS, nil, "", ""),
		"unknown rid":    want,
		"bad rid":        e.mcall("GET", "/api/move/xx", nil, "", m.tokS),
		"token on other": e.mcall("GET", "/api/move/"+other.ridS, nil, "", m.tokS),
		"answer wrong":   e.mcall("POST", "/api/move/"+m.ridS+"/answer", map[string]any{"answer": "AA"}, "", wrong),
		"answer none":    e.mcall("POST", "/api/move/"+m.ridS+"/answer", map[string]any{"answer": "AA"}, "", ""),
		"package wrong":  e.mcall("GET", "/api/move/"+m.ridS+"/package", nil, "", wrong),
		"delete wrong":   e.mcall("DELETE", "/api/move/"+m.ridS, nil, "", wrong),
		"delete none":    e.mcall("DELETE", "/api/move/"+m.ridS, nil, "", ""),
	} {
		errIs(t, r, 404, "not_found")
		if name == "" || r.Body["state"] != nil {
			t.Fatalf("%s leaked: %v", name, r)
		}
	}
	// The session cookie of a stranger or of the bound user used on the NEW-side-only routes is no credential either.
	if r := e.mcall("GET", "/api/move/"+m.ridS+"/package", nil, a.token, ""); r.Status != 404 {
		t.Fatalf("cookie on package: %v", r)
	}
	if r := e.do("GET", "/api/move/"+m.ridS, nil, a.token); r.Status != 200 {
		t.Fatalf("bound old poll: %v", r)
	}
	// still intact
	if r := m.poll(); r.Body["state"] != "answered" {
		t.Fatalf("%v", r)
	}
}

func TestMoveOneLiveMovePerUserAndGlobalCap(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	m1 := e.newMV()
	m1.mustCreate()
	m2 := e.newMV()
	m2.mustCreate()
	m1.mustOffer(a)
	errIs(t, m2.offer(a, p256Pub(t)), 409, "move_active")
	if r := m2.poll(); r.Body["state"] != "open" {
		t.Fatalf("refused offer changed state: %v", r)
	}
	// abort the first (old side); the second can then be offered
	if r := e.mcall("DELETE", "/api/move/"+m1.ridS, nil, a.token, ""); r.Status != 204 {
		t.Fatalf("delete: %v", r)
	}
	if r := m1.poll(); r.Status != 404 {
		t.Fatalf("deleted still visible: %v", r)
	}
	m2.mustOffer(a)
	// an expired session of the user does not block
	_, _ = e.st.Pool.Exec(bg, `UPDATE move_sessions SET expires_at=now()-interval '1 second' WHERE id=$1`, m2.rid)
	m3 := e.newMV()
	m3.mustCreate()
	m3.mustOffer(a)

	// global cap: only unexpired rows count
	defer func(n int) { store.MaxMoveSessions = n }(store.MaxMoveSessions)
	store.MaxMoveSessions = 3 // m3 (live) + 2 more
	m4, m5, m6 := e.newMV(), e.newMV(), e.newMV()
	m4.mustCreate()
	m5.mustCreate()
	if r := m6.create(); r.Status != 503 || r.Body["error"] != "try_later" {
		t.Fatalf("cap: %v", r)
	}
	// the expired row was swept by the create, a freed slot is usable again
	e.mcall("DELETE", "/api/move/"+m5.ridS, nil, "", m5.tokS)
	m6.mustCreate()
}

func TestMoveDisabledAndDeletedUserCannotOffer(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	d, _ := e.registerViaInvite(admin)
	m := e.newMV()
	m.mustCreate()
	// Through HTTP a disabled/deleted account has no session at all.
	if r := e.do("PUT", "/api/admin/users/"+a.userID, map[string]any{"disabled": true}, admin.token); r.Status != 204 {
		t.Fatal(r)
	}
	if r := m.offer(a, p256Pub(t)); r.Status != 401 {
		t.Fatalf("disabled offer: %v", r)
	}
	// The store refuses on its own as well (a race with the disable).
	if err := e.st.OfferMove(bg, m.rid, a.userID, a.DeviceID, p256Pub(t)); err != store.ErrDisabled {
		t.Fatalf("store disabled offer: %v", err)
	}
	if r := e.do("DELETE", "/api/me", nil, d.token); r.Status != 204 {
		t.Fatalf("delete me: %v", r)
	}
	if r := m.offer(d, p256Pub(t)); r.Status != 401 {
		t.Fatalf("deleted offer: %v", r)
	}
	if err := e.st.OfferMove(bg, m.rid, d.userID, d.DeviceID, p256Pub(t)); err == nil {
		t.Fatal("store: offer for a deleted user succeeded")
	}
	if r := m.poll(); r.Body["state"] != "open" {
		t.Fatalf("%v", r)
	}
	// A user disabled AFTER the offer cannot commit either.
	b, _ := e.registerViaInvite(admin)
	m2 := e.toAnswered(b)
	body, _, _ := m2.commitBody(b, []byte("p"))
	if err := e.st.CommitMove(bg, m2.rid, store.RebindParams{UserID: b.userID, OldDeviceID: b.DeviceID}, []byte("p")); err == nil {
		t.Fatal("store: commit with empty params succeeded")
	}
	_ = e.do("PUT", "/api/admin/users/"+b.userID, map[string]any{"disabled": true}, admin.token)
	if r := m2.commit(b, body); r.Status != 401 {
		t.Fatalf("disabled commit: %v", r)
	}
}

func TestMoveExpiry(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	m := e.toAnswered(a)
	body, _, _ := m.commitBody(a, []byte("p"))
	_, _ = e.st.Pool.Exec(bg, `UPDATE move_sessions SET expires_at=now()-interval '1 second' WHERE id=$1`, m.rid)
	errIs(t, m.commit(a, body), 404, "not_found")
	if r := m.poll(); r.Status != 404 {
		t.Fatalf("expired poll: %v", r)
	}
	errIs(t, e.mcall("POST", "/api/move/"+m.ridS+"/answer", map[string]any{"answer": "AA"}, "", m.tokS), 404, "not_found")
	if e.count(`SELECT count(*) FROM devices WHERE user_id=$1`, a.userID) != 1 {
		t.Fatal("expired commit changed devices")
	}
	// commit extends the expiry by another 10 minutes; an expired committed package is gone
	m2 := e.toAnswered(a)
	b2, _, _ := m2.commitBody(a, []byte("p"))
	_, _ = e.st.Pool.Exec(bg, `UPDATE move_sessions SET expires_at=now()+interval '5 seconds' WHERE id=$1`, m2.rid)
	if r := m2.commit(a, b2); r.Status != 200 {
		t.Fatalf("commit: %v", r)
	}
	var secs float64
	_ = e.st.Pool.QueryRow(bg, `SELECT extract(epoch FROM expires_at-now()) FROM move_sessions WHERE id=$1`, m2.rid).Scan(&secs)
	if secs < 590 || secs > 601 {
		t.Fatalf("expiry after commit: %v", secs)
	}
	_, _ = e.st.Pool.Exec(bg, `UPDATE move_sessions SET expires_at=now()-interval '1 second' WHERE id=$1`, m2.rid)
	if r := m2.pkg(); r.Status != 404 {
		t.Fatalf("expired package: %v", r)
	}
	// the sweeper removes expired rows (and only those)
	live := e.newMV()
	live.mustCreate() // (the create itself sweeps expired rows, so insert the expired ones after it)
	for i := 0; i < 2; i++ {
		rid := make([]byte, 16)
		_, _ = rand.Read(rid)
		_, _ = e.st.Pool.Exec(bg, `INSERT INTO move_sessions(id,token_hash,state,expires_at) VALUES($1,$2,'open',now()-interval '1 minute')`, rid, make([]byte, 32))
	}
	res, err := e.st.Purge(bg, time.Now(), 30)
	if err != nil || res.MoveSessions != 2 {
		t.Fatalf("purge: %+v %v", res, err)
	}
	if e.count(`SELECT count(*) FROM move_sessions`) != 1 || live.poll().Status != 200 {
		t.Fatal("purge removed a live session or kept an expired one")
	}
}

func TestMoveCommitRefusalsChangeNothing(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	other := storetest.NewIdentity()
	cases := map[string]struct {
		mut    func(m *mv, body map[string]any)
		status int
		code   string
	}{
		"link signed by another key": {func(m *mv, b map[string]any) {
			s, _ := e2eref.SignLink(other.IK, mustB64(t, b["link"]))
			b["linkSig"] = store.B64(s)
		}, 400, "bad_link"},
		"link names another new device": {func(m *mv, b map[string]any) {
			b["deviceId"] = other.DeviceID
			b["identityPub"] = store.B64(other.IKPub)
			b["spk"] = spkBody(other, 1)
		}, 400, "bad_link"},
		"link IK_new differs": {func(m *mv, b map[string]any) {
			o2 := *other // another identity key, but a valid prekey for the named device
			o2.DeviceRaw = m.nid.DeviceRaw
			b["identityPub"] = store.B64(other.IKPub)
			b["spk"] = spkBody(&o2, 1)
		}, 400, "bad_link"},
		"recovery kind": {func(m *mv, b map[string]any) {
			l := append([]byte(nil), mustB64(t, b["link"])...)
			l[1] = e2eref.LinkKindRecovery
			s, _ := e2eref.SignLink(a.IK, l)
			b["link"], b["linkSig"] = store.B64(l), store.B64(s)
		}, 400, "bad_link"},
		"other user in link": {func(m *mv, b map[string]any) {
			l := append([]byte(nil), mustB64(t, b["link"])...)
			l[2] ^= 1
			s, _ := e2eref.SignLink(a.IK, l)
			b["link"], b["linkSig"] = store.B64(l), store.B64(s)
		}, 400, "bad_link"},
		"link old device is not the caller": {func(m *mv, b map[string]any) {
			l := append([]byte(nil), mustB64(t, b["link"])...)
			l[18] ^= 1
			s, _ := e2eref.SignLink(a.IK, l)
			b["link"], b["linkSig"] = store.B64(l), store.B64(s)
		}, 400, "bad_link"},
		"bad spk":            {func(m *mv, b map[string]any) { b["spk"] = spkBody(other, 1) }, 400, "bad_signature"},
		"empty package":      {func(m *mv, b map[string]any) { b["package"] = "" }, 400, "bad_request"},
		"truncated link":     {func(m *mv, b map[string]any) { b["link"] = store.B64(mustB64(t, b["link"])[:100]) }, 400, "bad_request"},
		"off-curve identity": {func(m *mv, b map[string]any) { b["identityPub"] = store.B64(make([]byte, 65)) }, 400, "bad_request"},
	}
	for name, c := range cases {
		m := e.toAnswered(a)
		body, _, _ := m.commitBody(a, []byte("pkg"))
		c.mut(m, body)
		if r := m.commit(a, body); r.Status != c.status || r.Body["error"] != c.code {
			t.Fatalf("%s: want %d %s, got %d %v", name, c.status, c.code, r.Status, r.Body)
		}
		// NOTHING changed: old device still active and able to act, no new device, no package, state still answered, no link.
		if e.count(`SELECT count(*) FROM devices WHERE user_id=$1`, a.userID) != 1 || e.count(`SELECT count(*) FROM devices WHERE user_id=$1 AND retired_at IS NULL AND id=$2`, a.userID, a.DeviceID) != 1 {
			t.Fatalf("%s: devices changed", name)
		}
		if e.count(`SELECT count(*) FROM move_sessions WHERE id=$1 AND state='answered' AND package IS NULL`, m.rid) != 1 {
			t.Fatalf("%s: session row changed", name)
		}
		if e.count(`SELECT count(*) FROM device_links WHERE user_id=$1`, a.userID) != 0 {
			t.Fatalf("%s: link stored", name)
		}
		if r := e.do("GET", "/api/me", nil, a.token); r.Status != 200 {
			t.Fatalf("%s: old session lost: %v", name, r)
		}
		// abort it so the next case can offer
		e.mcall("DELETE", "/api/move/"+m.ridS, nil, "", m.tokS)
	}
	// A replayed/stale link timestamp is refused: first a good move, then (on the new device) a link with ts <= the previous.
	m := e.toAnswered(a)
	body, _, _ := m.commitBody(a, []byte("pkg"))
	if r := m.commit(a, body); r.Status != 200 {
		t.Fatalf("good commit: %v", r)
	}
	na := acct{Identity: m.nid, userID: a.userID}
	na.token = cookieOf(e.login(na, nil, e.srv.URL))
	errIs(t, e.newMV().offerErr(na), 409, "move_active") // the committed session still occupies the user's slot ...
	if r := m.pkg(); r.Status != 200 {                   // ... until the package is read
		t.Fatalf("pkg: %v", r)
	}
	m2 := e.toAnswered(na)
	nid2 := storetest.NewIdentity()
	m2.nid = nid2
	old := time.Now().Add(-time.Hour).UnixMilli()
	l, _ := e2eref.LinkBytes(e2eref.LinkKindMove, rawID(t, a.userID), rawID(t, na.DeviceID), rawID(t, nid2.DeviceID), nid2.IKPub, uint64(old))
	s, _ := e2eref.SignLink(na.IK, l)
	b2, _, _ := m2.commitBody(na, []byte("p"))
	b2["link"], b2["linkSig"] = store.B64(l), store.B64(s)
	errIs(t, m2.commit(na, b2), 400, "bad_link")
	// ... and a link too far in the future
	l, _ = e2eref.LinkBytes(e2eref.LinkKindMove, rawID(t, a.userID), rawID(t, na.DeviceID), rawID(t, nid2.DeviceID), nid2.IKPub, uint64(time.Now().Add(time.Hour).UnixMilli()))
	s, _ = e2eref.SignLink(na.IK, l)
	b2["link"], b2["linkSig"] = store.B64(l), store.B64(s)
	errIs(t, m2.commit(na, b2), 400, "bad_link")
	if e.count(`SELECT count(*) FROM devices WHERE user_id=$1`, a.userID) != 2 {
		t.Fatal("stale/future link changed the devices")
	}
}

func mustB64(t *testing.T, v any) []byte {
	t.Helper()
	return []byte(v.(store.B64))
}

func TestMovePackageSizes(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)

	// 8 MiB + 1 and far above: refused with 413 and nothing changes.
	for _, n := range []int{store.MaxMovePackage + 1, 9 << 20, 13 << 20} {
		m := e.toAnswered(a)
		body, _, _ := m.commitBody(a, make([]byte, n))
		errIs(t, m.commit(a, body), 413, "too_large")
		if e.count(`SELECT count(*) FROM devices WHERE user_id=$1`, a.userID) != 1 {
			t.Fatalf("%d: device added", n)
		}
		e.mcall("DELETE", "/api/move/"+m.ridS, nil, "", m.tokS)
	}
	// exactly 8 MiB is accepted through the route limit and read back identically.
	m := e.toAnswered(a)
	pkg := make([]byte, store.MaxMovePackage)
	_, _ = rand.Read(pkg)
	body, _, _ := m.commitBody(a, pkg)
	if r := m.commit(a, body); r.Status != 200 {
		t.Fatalf("8 MiB commit: %d %v", r.Status, r.Body)
	}
	r := m.pkg()
	if r.Status != 200 || r.Body["package"] != b64.EncodeToString(pkg) {
		t.Fatalf("8 MiB package read: %d", r.Status)
	}
	// other routes keep the small default body cap
	big := map[string]any{"answer": strings.Repeat("A", 20<<10)}
	m2 := e.newMV()
	m2.mustCreate()
	if r := e.mcall("POST", "/api/move/"+m2.ridS+"/answer", big, "", m2.tokS); r.Status != 413 {
		t.Fatalf("answer body cap: %v", r)
	}
}

func TestMoveRateLimits(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) {
		c.Limits.MoveCreate = ratelimit.New(10, time.Hour, 10)
		c.Limits.MoveUser = ratelimit.New(10, time.Hour, 10)
		c.Limits.MovePoll = ratelimit.New(1, time.Second, 3)
	})
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	// per-rid poll limit: burst 3 then 429; another rid is unaffected; the limit refills.
	m := e.newMV()
	m.mustCreate()
	var limited bool
	for i := 0; i < 6; i++ {
		if r := m.poll(); r.Status == 429 {
			errIs(t, r, 429, "rate_limited")
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("poll not limited")
	}
	m2 := e.newMV()
	m2.mustCreate()
	if r := m2.poll(); r.Status != 200 {
		t.Fatalf("other rid limited: %v", r)
	}
	storetest.Eventually(t, 3*time.Second, func() bool { return m.poll().Status == 200 }, "poll limit refills")
	// per-IP create limit: 10 per hour; (m, m2 and the throwaway above used 2)
	n := 2
	for ; n < 10; n++ {
		x := e.newMV()
		x.mustCreate()
	}
	if r := e.newMV().create(); r.Status != 429 {
		t.Fatalf("create not limited: %v", r)
	}
	// per-user limit on offer/commit: 10 per hour shared
	for i := 0; i < 10; i++ {
		if r := e.do("POST", "/api/move/"+e.newMV().ridS+"/offer", map[string]any{"eOld": store.B64(p256Pub(t))}, a.token); r.Status == 429 {
			t.Fatalf("limited early at %d", i)
		}
	}
	if r := e.do("POST", "/api/move/"+e.newMV().ridS+"/offer", map[string]any{"eOld": store.B64(p256Pub(t))}, a.token); r.Status != 429 {
		t.Fatalf("offer not limited per user: %v", r)
	}
	if r := e.do("POST", "/api/move/"+e.newMV().ridS+"/commit", map[string]any{}, a.token); r.Status != 429 {
		t.Fatalf("commit not limited per user: %v", r)
	}
}

func TestDefaultLimitsCoverMoveRoutes(t *testing.T) {
	l := api.DefaultLimits()
	if l.MoveCreate == nil || l.MoveUser == nil || l.MovePoll == nil || l.MoveProbe == nil {
		t.Fatalf("a move limiter is missing: %+v", l)
	}
	for i := 0; i < 10; i++ {
		if !l.MoveCreate.Allow("ip") {
			t.Fatalf("burst %d", i)
		}
	}
	if l.MoveCreate.Allow("ip") {
		t.Fatal("10/h per IP not enforced")
	}
}

func TestMoveDeleteRules(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	c, _ := e.registerViaInvite(admin)
	// before commit: the new side and the bound old side may abort; a stranger may not
	m := e.toAnswered(a)
	if r := e.mcall("DELETE", "/api/move/"+m.ridS, nil, c.token, ""); r.Status != 404 {
		t.Fatalf("stranger delete: %v", r)
	}
	if r := m.poll(); r.Status != 200 {
		t.Fatal("stranger deleted the session")
	}
	if r := e.mcall("DELETE", "/api/move/"+m.ridS, nil, a.token, ""); r.Status != 204 {
		t.Fatalf("old delete: %v", r)
	}
	if r := m.poll(); r.Status != 404 {
		t.Fatalf("after delete: %v", r)
	}
	if r := e.mcall("DELETE", "/api/move/"+m.ridS, nil, "", m.tokS); r.Status != 404 {
		t.Fatalf("delete twice: %v", r)
	}
	// Origin is checked on DELETE
	m2 := e.toAnswered(a)
	if r := e.call("DELETE", "/api/move/"+m2.ridS, nil, a.token, "https://evil.example"); r.Status != 403 {
		t.Fatalf("origin on delete: %v", r)
	}
	// after commit only the new side may drop an unread package
	body, _, _ := m2.commitBody(a, []byte("p"))
	if r := m2.commit(a, body); r.Status != 200 {
		t.Fatal(r)
	}
	if r := e.mcall("DELETE", "/api/move/"+m2.ridS, nil, a.token, ""); r.Status != 404 { // dead session anyway
		t.Fatalf("old delete after commit: %v", r)
	}
	if e.count(`SELECT count(*) FROM move_sessions WHERE id=$1`, m2.rid) != 1 {
		t.Fatal("old side dropped the package")
	}
	// the store rule itself (a still-valid session would hit it): the old-side delete never removes a committed row
	if err := e.st.DeleteMove(bg, m2.rid, true); err != nil || e.count(`SELECT count(*) FROM move_sessions WHERE id=$1`, m2.rid) != 1 {
		t.Fatalf("store old-side delete of committed row: %v", err)
	}
	if r := e.mcall("DELETE", "/api/move/"+m2.ridS, nil, "", m2.tokS); r.Status != 204 {
		t.Fatalf("new side delete after commit: %v", r)
	}
	if r := m2.pkg(); r.Status != 404 {
		t.Fatalf("package after delete: %v", r)
	}
}

func (m *mv) offerErr(a acct) resp {
	m.mustCreate()
	return m.offer(a, p256Pub(m.e.t))
}

// A failure AFTER the rebind step (the package row update) must roll the whole commit back.
func TestMoveCommitIsAtomic(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	m := e.toAnswered(a)
	body, link, sig := m.commitBody(a, nil)
	p := store.RebindParams{UserID: a.userID, OldDeviceID: a.DeviceID, NewDeviceID: m.nid.DeviceID, NewIdentityPub: m.nid.IKPub,
		SPK: m.nid.SPK(1), Link: link, Sig: sig}
	// The database CHECK (<= 8 MiB) rejects the package after the rebind statements already ran inside the transaction.
	if err := e.st.CommitMove(bg, m.rid, p, make([]byte, store.MaxMovePackage+1)); err == nil {
		t.Fatal("oversized package accepted by the store")
	}
	if e.count(`SELECT count(*) FROM devices WHERE user_id=$1`, a.userID) != 1 ||
		e.count(`SELECT count(*) FROM devices WHERE id=$1 AND retired_at IS NULL`, a.DeviceID) != 1 ||
		e.count(`SELECT count(*) FROM device_links WHERE user_id=$1`, a.userID) != 0 ||
		e.count(`SELECT count(*) FROM sessions WHERE device_id=$1`, a.DeviceID) < 1 ||
		e.count(`SELECT count(*) FROM signed_prekeys WHERE device_id=$1`, a.DeviceID) < 1 {
		t.Fatal("partial commit survived the failure")
	}
	body["package"] = store.B64([]byte("ok"))
	if r := m.commit(a, body); r.Status != 200 {
		t.Fatalf("retry after the failed commit: %v", r)
	}
}

// Two concurrent offers of one user for different sessions: exactly one wins.
func TestMoveConcurrentOffersOneLivePerUser(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	const n = 8
	ms := make([]*mv, n)
	for i := range ms {
		ms[i] = e.newMV()
		ms[i].mustCreate()
	}
	codes := make(chan int, n)
	var wg sync.WaitGroup
	for _, m := range ms {
		wg.Add(1)
		go func() { defer wg.Done(); codes <- m.offer(a, p256Pub(t)).Status }()
	}
	wg.Wait()
	close(codes)
	ok := 0
	for c := range codes {
		if c == 200 {
			ok++
		}
	}
	if ok != 1 || e.count(`SELECT count(*) FROM move_sessions WHERE user_id=$1`, a.userID) != 1 {
		t.Fatalf("%d offers succeeded", ok)
	}
}

// Deleting the account drops its rendezvous row (ciphertext) with it.
func TestMoveAccountDeleteDropsSession(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	u, _ := e.registerViaInvite(admin)
	m := e.toAnswered(u)
	if r := e.do("DELETE", "/api/me", nil, u.token); r.Status != 204 {
		t.Fatalf("delete me: %v", r)
	}
	if e.count(`SELECT count(*) FROM move_sessions WHERE id=$1`, m.rid) != 0 || m.poll().Status != 404 {
		t.Fatal("rendezvous row survived the account deletion")
	}
}

// F1: unauthenticated probes of random rids must not create per-rid limiter state (the table is bounded at 100k keys; filling
// it would lock every legitimate new device out), and the parties' own limit still works.
func TestMovePollLimiterNotFedByNonParties(t *testing.T) {
	pl := ratelimit.New(1, time.Second, 3)
	e := newEnv(t, withSetup, func(c *api.Config) { c.Limits.MovePoll = pl })
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	m := e.toAnswered(a)

	const n = 150000
	tr := &http.Transport{MaxIdleConnsPerHost: 64}
	defer tr.CloseIdleConnections()
	cl := &http.Client{Transport: tr}
	work := make(chan int, 256)
	var wg sync.WaitGroup
	var bad sync.Once
	for w := 0; w < 32; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range work {
				rid := make([]byte, 16)
				_, _ = rand.Read(rid)
				req, _ := http.NewRequest("GET", e.srv.URL+"/api/move/"+b64.EncodeToString(rid), nil)
				if i%2 == 0 {
					req.Header.Set("Authorization", "Move "+m.tokS) // a real token on the wrong rid
				}
				r, err := cl.Do(req)
				if err != nil {
					bad.Do(func() { t.Errorf("probe: %v", err) })
					continue
				}
				_, _ = io.Copy(io.Discard, r.Body)
				r.Body.Close()
				if r.StatusCode != 404 {
					bad.Do(func() { t.Errorf("probe status %d", r.StatusCode) })
				}
			}
		}()
	}
	for i := 0; i < n; i++ {
		work <- i
	}
	close(work)
	wg.Wait()
	if k := pl.Len(); k != 0 {
		t.Fatalf("%d per-rid limiter keys created by non-parties", k)
	}
	if r := m.poll(); r.Status != 200 {
		t.Fatalf("legitimate poll after the probe flood: %v", r)
	}
	if pl.Len() != 1 {
		t.Fatalf("keys after one party poll: %d", pl.Len())
	}
	// a party over 1/s burst 3 is still limited
	got429 := false
	for i := 0; i < 6; i++ {
		got429 = got429 || m.poll().Status == 429
	}
	if !got429 {
		t.Fatal("party not limited")
	}
}

// F1: the per-IP probe limiter charges failed party checks only.
func TestMoveProbeLimiterChargesOnlyMisses(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) { c.Limits.MoveProbe = ratelimit.New(5, time.Hour, 5) })
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	m := e.toAnswered(a)
	for i := 0; i < 30; i++ { // successful party polls from the same IP are never charged
		if r := m.poll(); r.Status != 200 {
			t.Fatalf("party poll %d: %v", i, r)
		}
	}
	x := e.newMV()
	for i := 0; i < 5; i++ {
		if r := x.poll(); r.Status != 404 {
			t.Fatalf("miss %d: %v", i, r)
		}
	}
	errIs(t, x.poll(), 429, "rate_limited")
	if r := m.poll(); r.Status != 200 {
		t.Fatalf("party locked out by probes: %v", r)
	}
}

type countingBody struct{ n *int64 }

func (c countingBody) Read(p []byte) (int, error) { *c.n += int64(len(p)); return len(p), nil }
func (c countingBody) Close() error               { return nil }

// F3: a commit that cannot succeed is refused before its body is read.
func TestMoveCommitRefusedBeforeBodyIsRead(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	c, _ := e.registerViaInvite(admin)
	mux := http.NewServeMux()
	e.api.Mount(mux)
	try := func(rid string, who acct) (int, int64) {
		var n int64
		req, _ := http.NewRequest("POST", e.srv.URL+"/api/move/"+rid+"/commit", countingBody{&n})
		req.ContentLength = 12 << 20
		req.Header.Set("Origin", e.srv.URL)
		req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: who.token})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec.Code, n
	}
	answered := e.toAnswered(a)
	offered := e.newMV()
	offered.mustCreate()
	d, _ := e.registerViaInvite(admin)
	offered.mustOffer(d)
	for name, tc := range map[string]struct {
		rid  string
		who  acct
		code int
	}{
		"non-offerer": {answered.ridS, c, 404},
		"wrong state": {offered.ridS, d, 409},
		"unknown rid": {e.newMV().ridS, a, 404},
	} {
		code, read := try(tc.rid, tc.who)
		if code != tc.code || read > 4096 {
			t.Fatalf("%s: status %d (want %d), %d body bytes read", name, code, tc.code, read)
		}
	}
	// success path unchanged
	body, _, _ := answered.commitBody(a, []byte("pkg"))
	if r := answered.commit(a, body); r.Status != 200 {
		t.Fatalf("commit: %v", r)
	}
}
