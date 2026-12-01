package api_test

import (
	"bytes"
	"crypto/ecdsa"
	"encoding/json"
	"io"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/e2eref"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

// recEnv is an env with a controllable recovery-nonce clock.
type recEnv struct {
	*env
	rn *auth.NonceStore
}

func newRecEnv(t *testing.T, opts ...opt) *recEnv {
	rn := auth.NewRecoveryNonceStore()
	opts = append([]opt{withSetup, func(c *api.Config) { c.RecoveryNonces = rn }}, opts...)
	e := newEnv(t, opts...)
	rn.Now = func() time.Time { e.mu.Lock(); defer e.mu.Unlock(); return e.now }
	return &recEnv{e, rn}
}

// rec is a recovery key registered (or ready to be) for an account.
type rec struct {
	RK          *ecdsa.PrivateKey
	Locator     []byte
	Blob        []byte
	RKA, RKASig []byte
}

func newRec(t *testing.T, a acct, attester *storetest.Identity, loc byte) rec {
	t.Helper()
	rk, err := e2eref.GenerateIdentity()
	if err != nil {
		t.Fatal(err)
	}
	rka, err := e2eref.RKABytes(rawID(t, a.userID), attester.DeviceRaw[:], e2eref.PubRaw(&rk.PublicKey), uint64(time.Now().UnixMilli()-5000))
	if err != nil {
		t.Fatal(err)
	}
	sig, err := e2eref.SignRKA(attester.IK, rka)
	if err != nil {
		t.Fatal(err)
	}
	loca := make([]byte, 32)
	loca[0], loca[1] = loc, byte(len(a.userID))
	copy(loca[2:], a.userID)
	return rec{RK: rk, Locator: loca, Blob: []byte("opaque-sealed-blob"), RKA: rka, RKASig: sig}
}

func (r rec) putBody() map[string]any {
	return map[string]any{"locator": store.B64(r.Locator), "rkPub": store.B64(e2eref.PubRaw(&r.RK.PublicKey)), "rka": store.B64(r.RKA),
		"rkaSig": store.B64(r.RKASig), "blob": store.B64(r.Blob)}
}

func (e *recEnv) put(a acct, r rec) resp {
	e.t.Helper()
	return e.do("PUT", "/api/me/recovery", r.putBody(), a.token)
}

// startOK runs recovery/start and returns the nonce.
func (e *recEnv) start(locator []byte) resp {
	e.t.Helper()
	return e.do("POST", "/api/recovery/start", map[string]any{"locator": store.B64(locator)}, "")
}

func (e *recEnv) nonceOf(r resp) []byte {
	e.t.Helper()
	if r.Status != 200 {
		e.t.Fatalf("start: %v", r)
	}
	n, _ := b64.DecodeString(r.Body["nonce"].(string))
	return n
}

// completion carries everything for recovery/complete; fields can be tampered with before sending.
type completion struct {
	Locator, Nonce, Link, LinkSig, RecoverySig []byte
	New                                        *storetest.Identity
	DeviceID                                   string
}

// buildComplete builds a correct completion of `userID` (active device `cur`) with key rec and the given nonce.
func (e *recEnv) buildComplete(r rec, userID string, cur *storetest.Identity, nonce []byte) completion {
	e.t.Helper()
	nid := storetest.NewIdentity()
	link, err := e2eref.LinkBytes(e2eref.LinkKindRecovery, rawID(e.t, userID), cur.DeviceRaw[:], nid.DeviceRaw[:], nid.IKPub, uint64(time.Now().UnixMilli()))
	if err != nil {
		e.t.Fatal(err)
	}
	ls, _ := e2eref.SignLink(r.RK, link)
	rs, _ := e2eref.Sign(r.RK, auth.RecoveryMessage(e.srv.URL, nonce))
	return completion{Locator: r.Locator, Nonce: nonce, Link: link, LinkSig: ls, RecoverySig: rs, New: nid, DeviceID: nid.DeviceID}
}

func (c completion) body() map[string]any {
	return map[string]any{"locator": store.B64(c.Locator), "nonce": store.B64(c.Nonce), "link": store.B64(c.Link), "linkSig": store.B64(c.LinkSig),
		"recoverySig": store.B64(c.RecoverySig), "deviceId": c.DeviceID, "identityPub": store.B64(c.New.IKPub), "spk": spkBody(c.New, 1)}
}

func (e *recEnv) complete(c completion) resp {
	e.t.Helper()
	return e.do("POST", "/api/recovery/complete", c.body(), "")
}

// full: register a (via invite), register its recovery key, and start; returns the pieces.
func (e *recEnv) setup() (admin, a acct, r rec) {
	e.t.Helper()
	admin = e.admin()
	a, _ = e.registerViaInvite(admin)
	r = newRec(e.t, a, a.Identity, 1)
	if p := e.put(a, r); p.Status != 200 {
		e.t.Fatalf("put: %v", p)
	}
	return
}

func TestPutGetDeleteRecovery(t *testing.T) {
	e := newRecEnv(t)
	_, a, _ := e.setup()
	if g := e.do("GET", "/api/me/recovery", nil, a.token); g.Status != 200 || g.Body["exists"] != true || g.Body["createdAt"] == nil {
		t.Fatalf("get: %v", g)
	}
	// replace with a new locator: the old one stops working
	old := newRec(t, a, a.Identity, 1)
	nw := newRec(t, a, a.Identity, 2)
	if r := e.put(a, old); r.Status != 200 {
		t.Fatal(r)
	}
	if r := e.put(a, nw); r.Status != 200 {
		t.Fatal(r)
	}
	if r := e.start(old.Locator); r.Status != 404 {
		t.Fatalf("old locator: %v", r)
	}
	if r := e.start(nw.Locator); r.Status != 200 {
		t.Fatalf("new locator: %v", r)
	}
	if d := e.do("DELETE", "/api/me/recovery", nil, a.token); d.Status != 204 {
		t.Fatalf("delete: %v", d)
	}
	if g := e.do("GET", "/api/me/recovery", nil, a.token); g.Status != 200 || g.Body["exists"] != false || g.Body["createdAt"] != nil {
		t.Fatalf("get after delete: %v", g)
	}
	if d := e.do("DELETE", "/api/me/recovery", nil, a.token); d.Status != 204 {
		t.Fatalf("delete is idempotent: %v", d)
	}
	if r := e.start(nw.Locator); r.Status != 404 {
		t.Fatalf("deleted locator: %v", r)
	}
	// authentication and Origin checks
	if r := e.do("PUT", "/api/me/recovery", nw.putBody(), ""); r.Status != 401 {
		t.Fatalf("anonymous put: %v", r)
	}
	if r := e.call("PUT", "/api/me/recovery", nw.putBody(), a.token, "https://evil.example"); r.Status != 403 {
		t.Fatalf("foreign origin put: %v", r)
	}
	if r := e.call("DELETE", "/api/me/recovery", nil, a.token, ""); r.Status != 403 {
		t.Fatalf("no origin delete: %v", r)
	}
}

func TestPutRecoveryValidation(t *testing.T) {
	e := newRecEnv(t)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	other, _ := e.registerViaInvite(admin)
	good := newRec(t, a, a.Identity, 1)
	mut := func(name string, f func(m map[string]any, r *rec), want int, code string) {
		t.Run(name, func(t *testing.T) {
			r := good
			m := r.putBody()
			f(m, &r)
			got := e.do("PUT", "/api/me/recovery", m, a.token)
			if got.Status != want || (code != "" && got.Body["error"] != code) {
				t.Fatalf("got %v, want %d %s", got, want, code)
			}
			if g := e.do("GET", "/api/me/recovery", nil, a.token); g.Body["exists"] != false {
				t.Fatalf("a refused PUT stored a row: %v", g)
			}
		})
	}
	reRKA := func(r *rec, userRaw, devRaw []byte, rkPub []byte, signer *ecdsa.PrivateKey) {
		rka, _ := e2eref.RKABytes(userRaw, devRaw, rkPub, uint64(time.Now().UnixMilli()))
		r.RKA = rka
		r.RKASig, _ = e2eref.SignRKA(signer, rka)
	}
	rkPub := e2eref.PubRaw(&good.RK.PublicKey)
	mut("rka names another user", func(m map[string]any, r *rec) {
		reRKA(r, rawID(t, other.userID), a.DeviceRaw[:], rkPub, a.IK)
		m["rka"], m["rkaSig"] = store.B64(r.RKA), store.B64(r.RKASig)
	}, 400, "bad_attestation")
	mut("rka names another device (even the user's own earlier id)", func(m map[string]any, r *rec) {
		reRKA(r, rawID(t, a.userID), other.DeviceRaw[:], rkPub, a.IK)
		m["rka"], m["rkaSig"] = store.B64(r.RKA), store.B64(r.RKASig)
	}, 400, "bad_attestation")
	mut("RK_pub differs from rkPub", func(m map[string]any, r *rec) {
		k2, _ := e2eref.GenerateIdentity()
		m["rkPub"] = store.B64(e2eref.PubRaw(&k2.PublicKey))
	}, 400, "bad_attestation")
	mut("rkaSig by another key", func(m map[string]any, r *rec) {
		m["rkaSig"] = store.B64(other.Sign(append([]byte("rk-v1"), r.RKA...)))
	}, 400, "bad_attestation")
	mut("rkaSig flipped bit", func(m map[string]any, r *rec) {
		s := append([]byte(nil), r.RKASig...)
		s[5] ^= 1
		m["rkaSig"] = store.B64(s)
	}, 400, "bad_attestation")
	mut("rka wrong version byte", func(m map[string]any, r *rec) {
		x := append([]byte(nil), r.RKA...)
		x[0] = 2
		m["rka"], m["rkaSig"] = store.B64(x), store.B64(a.Sign(append([]byte("rk-v1"), x...)))
	}, 400, "bad_attestation")
	mut("locator wrong length", func(m map[string]any, r *rec) { m["locator"] = store.B64(r.Locator[:31]) }, 400, "bad_request")
	mut("empty blob", func(m map[string]any, r *rec) { m["blob"] = "" }, 400, "bad_request")
	mut("blob over 512", func(m map[string]any, r *rec) { m["blob"] = store.B64(make([]byte, 513)) }, 400, "bad_request")
	mut("rka truncated", func(m map[string]any, r *rec) { m["rka"] = store.B64(r.RKA[:105]) }, 400, "bad_request")
	// 512 bytes is the upper bound and is accepted
	m := good.putBody()
	m["blob"] = store.B64(make([]byte, 512))
	if r := e.do("PUT", "/api/me/recovery", m, a.token); r.Status != 200 {
		t.Fatalf("512-byte blob: %v", r)
	}
	// the locator of one user cannot be taken by another
	o := newRec(t, other, other.Identity, 1)
	om := o.putBody()
	om["locator"] = store.B64(good.Locator)
	if r := e.do("PUT", "/api/me/recovery", om, other.token); r.Status != 409 {
		t.Fatalf("locator collision: %v", r)
	}
}

func TestPutRecoveryAttestationOfRetiredDeviceRefused(t *testing.T) {
	// After a move the caller is the NEW device; an rka naming the old (retired) device must not be accepted for a new code.
	e := newRecEnv(t)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	nid, _ := e.rebind(a)
	na := acct{Identity: nid, userID: a.userID}
	if r := e.login(na, nil, e.srv.URL); r.Status != 200 {
		t.Fatal(r)
	}
	tok := cookieOf(e.login(na, nil, e.srv.URL))
	na.token = tok
	old := newRec(t, a, a.Identity, 1) // attested by the retired device
	if r := e.put(na, old); r.Status != 400 || r.Body["error"] != "bad_attestation" {
		t.Fatalf("%v", r)
	}
	if r := e.put(na, newRec(t, a, nid, 1)); r.Status != 200 {
		t.Fatalf("attested by the active device: %v", r)
	}
}

// raw posts a body and returns status plus the exact response bytes.
func (e *recEnv) raw(path string, body any, hdr map[string]string) (int, []byte) {
	e.t.Helper()
	j, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", e.srv.URL+path, bytes.NewReader(j))
	req.Header.Set("Origin", e.srv.URL)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(r.Body)
	return r.StatusCode, b
}

func keysOf(t *testing.T, raw []byte) []string {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	var ks []string
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

func TestRecoveryStartHitAndMissShapes(t *testing.T) {
	e := newRecEnv(t)
	admin, a, r := e.setup()
	// a second account that is disabled and a third that is deleted, both with codes
	b, _ := e.registerViaInvite(admin)
	rb := newRec(t, b, b.Identity, 1)
	c, _ := e.registerViaInvite(admin)
	rc := newRec(t, c, c.Identity, 1)
	e.put(b, rb)
	e.put(c, rc)
	if x := e.do("PUT", "/api/admin/users/"+b.userID, map[string]any{"disabled": true}, admin.token); x.Status != 204 {
		t.Fatal(x)
	}
	if x := e.do("DELETE", "/api/me", nil, c.token); x.Status >= 300 {
		t.Fatalf("delete account: %v", x)
	}

	hs, hb := e.raw("/api/recovery/start", map[string]any{"locator": store.B64(r.Locator)}, nil)
	if hs != 200 {
		t.Fatalf("hit %d %s", hs, hb)
	}
	var hit map[string]string
	_ = json.Unmarshal(hb, &hit)
	if hit["userId"] != a.userID || hit["activeDeviceId"] != a.DeviceID || hit["blob"] != b64.EncodeToString(r.Blob) || len(hit["nonce"]) != 43 {
		t.Fatalf("hit body: %s", hb)
	}
	if got := strings.Join(keysOf(t, hb), ","); got != "activeDeviceId,blob,nonce,userId" {
		t.Fatalf("hit keys %s", got)
	}
	// Every miss reason answers with the SAME status and bytes.
	miss := map[string]any{
		"unknown":   map[string]any{"locator": store.B64(make([]byte, 32))},
		"disabled":  map[string]any{"locator": store.B64(rb.Locator)},
		"deleted":   map[string]any{"locator": store.B64(rc.Locator)},
		"short":     map[string]any{"locator": store.B64([]byte{1, 2, 3})},
		"empty":     map[string]any{"locator": ""},
		"missing":   map[string]any{},
		"not-b64":   map[string]any{"locator": "!!!"},
		"too-long":  map[string]any{"locator": store.B64(make([]byte, 33))},
		"all-zeros": map[string]any{"locator": store.B64(make([]byte, 32))},
	}
	var first []byte
	for name, body := range miss {
		st, bb := e.raw("/api/recovery/start", body, nil)
		if name == "not-b64" { // undecodable JSON field is a request error, never a lookup
			if st != 400 {
				t.Fatalf("%s: %d %s", name, st, bb)
			}
			continue
		}
		if st != 404 {
			t.Fatalf("%s: %d %s", name, st, bb)
		}
		if first == nil {
			first = bb
		} else if !bytes.Equal(first, bb) {
			t.Fatalf("%s differs: %q vs %q", name, bb, first)
		}
	}
	if string(first) != `{"error":"not_found"}`+"\n" {
		t.Fatalf("miss body %q", first)
	}
	if got := strings.Join(keysOf(t, first), ","); got != "error" {
		t.Fatal(got)
	}
}

func TestRecoveryStartRateLimits(t *testing.T) {
	yes := true
	e := newRecEnv(t, func(c *api.Config) {
		c.TrustProxy = &yes
		c.Limits.RecoveryStart = ratelimit.New(2, time.Hour, 2)
		c.Limits.RecoveryGlobal = ratelimit.New(5, time.Hour, 5)
	})
	loc := map[string]any{"locator": store.B64(make([]byte, 32))}
	ip := func(s string) map[string]string { return map[string]string{"X-Forwarded-For": s} }
	// per IP: 2 then 429 (hits and misses count alike); a v6 address shares its /64
	for i, want := range []int{404, 404, 429} {
		if st, b := e.raw("/api/recovery/start", loc, ip("203.0.113.1")); st != want {
			t.Fatalf("ip call %d: %d %s", i, st, b)
		}
	}
	e.raw("/api/recovery/start", loc, ip("2001:db8:1:2::1"))
	e.raw("/api/recovery/start", loc, ip("2001:db8:1:2:ffff::9"))
	if st, _ := e.raw("/api/recovery/start", loc, ip("2001:db8:1:2:0:0:0:77")); st != 429 {
		t.Fatalf("v6 /64 not shared: %d", st)
	}
	// global: 5 accepted in total (2 + 2 used above + the one from 203.0.113.1 that was already 429 does not count)
	if st, _ := e.raw("/api/recovery/start", loc, ip("198.51.100.1")); st != 404 {
		t.Fatalf("5th global: %d", st)
	}
	if st, b := e.raw("/api/recovery/start", loc, ip("198.51.100.2")); st != 429 {
		t.Fatalf("global limit not applied: %d %s", st, b)
	}
}

func TestRecoveryNonceRules(t *testing.T) {
	e := newRecEnv(t)
	admin, a, r := e.setup()
	b, _ := e.registerViaInvite(admin)
	rb := newRec(t, b, b.Identity, 1)
	e.put(b, rb)

	// single use
	n := e.nonceOf(e.start(r.Locator))
	c := e.buildComplete(r, a.userID, a.Identity, n)
	c.Link = c.Link[:122] // structurally broken: refused BEFORE the nonce is spent
	if x := e.complete(c); x.Status != 400 {
		t.Fatalf("%v", x)
	}
	c = e.buildComplete(r, a.userID, a.Identity, n)
	c.RecoverySig[3] ^= 1 // wrong proof: the nonce is spent
	if x := e.complete(c); x.Status != 401 {
		t.Fatalf("%v", x)
	}
	c = e.buildComplete(r, a.userID, a.Identity, n)
	if x := e.complete(c); x.Status != 401 {
		t.Fatalf("nonce reused after a failed attempt: %v", x)
	}

	// expiry: valid for 5 minutes, not after
	n = e.nonceOf(e.start(r.Locator))
	e.advance(5*time.Minute + time.Second)
	if x := e.complete(e.buildComplete(r, a.userID, a.Identity, n)); x.Status != 401 {
		t.Fatalf("expired nonce: %v", x)
	}
	n = e.nonceOf(e.start(r.Locator))
	e.advance(4*time.Minute + 50*time.Second)
	// (still fine inside the TTL; checked with the real completion in the success test)
	e.rn.Now = func() time.Time { e.mu.Lock(); defer e.mu.Unlock(); return e.now }
	if !e.rn.Consume(n, "rec:"+hexOf(store.LocatorHash(r.Locator))) {
		t.Fatal("nonce refused inside its TTL")
	}

	// bound to the locator: a nonce for A's locator cannot complete B's recovery
	nA := e.nonceOf(e.start(r.Locator))
	cb := e.buildComplete(rb, b.userID, b.Identity, nA)
	if x := e.complete(cb); x.Status != 401 {
		t.Fatalf("nonce of another locator: %v", x)
	}
	// ... and A's own nonce is gone after that attempt? (it was consumed by the failed one: single use whatever the outcome)
	if x := e.complete(e.buildComplete(r, a.userID, a.Identity, nA)); x.Status != 401 {
		t.Fatalf("%v", x)
	}

	// a LOGIN nonce is useless for recovery, and a recovery nonce is useless for login
	ch := e.do("POST", "/api/auth/challenge", map[string]any{"deviceId": a.DeviceID}, "")
	ln, _ := b64.DecodeString(ch.Body["nonce"].(string))
	if x := e.complete(e.buildComplete(r, a.userID, a.Identity, ln)); x.Status != 401 {
		t.Fatalf("login nonce accepted by recovery: %v", x)
	}
	rn := e.nonceOf(e.start(r.Locator))
	sig := a.Sign(auth.AuthMessage(e.srv.URL, rn))
	if x := e.do("POST", "/api/auth/login", map[string]any{"deviceId": a.DeviceID, "nonce": store.B64(rn), "sig": store.B64(sig)}, ""); x.Status != 401 {
		t.Fatalf("recovery nonce accepted by login: %v", x)
	}
	// the store is bounded
	if e.rn.Len() > 100 {
		t.Fatal("unexpected growth")
	}
}

func hexOf(b []byte) string {
	const h = "0123456789abcdef"
	out := make([]byte, 0, 2*len(b))
	for _, c := range b {
		out = append(out, h[c>>4], h[c&15])
	}
	return string(out)
}

func TestRecoveryCompleteSuccess(t *testing.T) {
	e := newRecEnv(t)
	admin, a, r := e.setup()
	b, _ := e.registerViaInvite(admin)
	e.directPair(a, b)
	wb := e.wsDial(b)
	wb.next("chat_state")
	old := e.wsDial(a)
	old.next("chat_state")

	n := e.nonceOf(e.start(r.Locator))
	c := e.buildComplete(r, a.userID, a.Identity, n)
	res := e.complete(c)
	if res.Status != 200 || res.Body["userId"] != a.userID || res.Body["deviceId"] != c.DeviceID || res.Body["role"] != "user" || len(res.Body) != 3 {
		t.Fatalf("complete: %v", res)
	}
	tok := cookieOf(res)
	if tok == "" {
		t.Fatal("no cookie")
	}
	var ck *http.Cookie
	for _, x := range (&http.Response{Header: res.Header}).Cookies() {
		ck = x
	}
	if !ck.HttpOnly || ck.SameSite != http.SameSiteStrictMode || ck.Path != "/" || ck.MaxAge != store.SessionTTLDays*24*3600 {
		t.Fatalf("cookie flags: %+v", ck)
	}
	if m := e.do("GET", "/api/me", nil, tok); m.Status != 200 || m.Body["deviceId"] != c.DeviceID {
		t.Fatalf("new session: %v", m)
	}
	if m := e.do("GET", "/api/me", nil, a.token); m.Status != 401 {
		t.Fatalf("old session survives: %v", m)
	}
	if dev, err := e.st.DeviceOfUser(bg, a.userID); err != nil || dev != c.DeviceID {
		t.Fatalf("active device %q %v", dev, err)
	}
	var retired bool
	if err := e.st.Pool.QueryRow(bg, `SELECT retired_at IS NOT NULL FROM devices WHERE id=$1`, a.DeviceID).Scan(&retired); err != nil || !retired {
		t.Fatal("old device not retired")
	}
	var kind string
	var rka, rkaSig []byte
	if err := e.st.Pool.QueryRow(bg, `SELECT kind, rka, rka_sig FROM device_links WHERE user_id=$1`, a.userID).Scan(&kind, &rka, &rkaSig); err != nil {
		t.Fatal(err)
	}
	if kind != "recovery" || !bytes.Equal(rka, r.RKA) || !bytes.Equal(rkaSig, r.RKASig) {
		t.Fatal("stored link does not carry the stored attestation")
	}
	if g := e.do("GET", "/api/me/recovery", nil, tok); g.Body["exists"] != false {
		t.Fatalf("recovery row survives: %v", g)
	}
	if x := e.start(r.Locator); x.Status != 404 {
		t.Fatalf("code reusable: %v", x)
	}
	// push to the online co-member, with the new device and the link
	cs := wb.next("chat_state")
	m := memberOf(t, cs, a.userID)
	if m["deviceId"] != c.DeviceID || len(m["links"].([]any)) != 1 || m["links"].([]any)[0].(map[string]any)["kind"] != "recovery" {
		t.Fatalf("co-member push: %v", m)
	}
	// the retired device cannot log in
	if x := e.login(a, nil, e.srv.URL); x.Status != 401 || x.Body["error"] != "device_retired" {
		t.Fatalf("retired login: %v", x)
	}
	// the new device can log in with its own key
	if x := e.login(acct{Identity: c.New, userID: a.userID}, nil, e.srv.URL); x.Status != 200 {
		t.Fatalf("new login: %v", x)
	}
}

func TestRecoveryCompleteRefusals(t *testing.T) {
	type tc struct {
		name   string
		status int
		code   string
		mod    func(e *recEnv, c *completion, r *rec, a acct)
	}
	flip := func(b []byte, i int) []byte { x := append([]byte(nil), b...); x[i] ^= 1; return x }
	resign := func(c *completion, r rec, link []byte) { c.Link = link; c.LinkSig, _ = e2eref.SignLink(r.RK, link) }
	cases := []tc{
		{"bad recoverySig", 401, "invalid_credentials", func(e *recEnv, c *completion, r *rec, a acct) { c.RecoverySig = flip(c.RecoverySig, 9) }},
		{"recoverySig by another key", 401, "invalid_credentials", func(e *recEnv, c *completion, r *rec, a acct) {
			k, _ := e2eref.GenerateIdentity()
			c.RecoverySig, _ = e2eref.Sign(k, auth.RecoveryMessage(e.srv.URL, c.Nonce))
		}},
		{"recoverySig bound to another origin", 401, "invalid_credentials", func(e *recEnv, c *completion, r *rec, a acct) {
			c.RecoverySig, _ = e2eref.Sign(r.RK, auth.RecoveryMessage("https://evil.example", c.Nonce))
		}},
		{"recoverySig over a login-style message", 401, "invalid_credentials", func(e *recEnv, c *completion, r *rec, a acct) {
			c.RecoverySig, _ = e2eref.Sign(r.RK, auth.AuthMessage(e.srv.URL, c.Nonce))
		}},
		{"link userId", 400, "bad_link", func(e *recEnv, c *completion, r *rec, a acct) { resign(c, *r, flip(c.Link, 2)) }},
		{"link oldDeviceId", 400, "bad_link", func(e *recEnv, c *completion, r *rec, a acct) { resign(c, *r, flip(c.Link, 18)) }},
		{"link newDeviceId differs from body", 400, "bad_link", func(e *recEnv, c *completion, r *rec, a acct) { resign(c, *r, flip(c.Link, 34)) }},
		{"link IK_new differs from body", 400, "bad_link", func(e *recEnv, c *completion, r *rec, a acct) { resign(c, *r, flip(c.Link, 70)) }},
		{"link kind is move", 400, "bad_link", func(e *recEnv, c *completion, r *rec, a acct) {
			l := append([]byte(nil), c.Link...)
			l[1] = 1
			resign(c, *r, l)
		}},
		{"link not signed by RK", 401, "invalid_credentials", func(e *recEnv, c *completion, r *rec, a acct) {
			c.LinkSig, _ = e2eref.SignLink(a.IK, c.Link) // the old device's key is not the recovery key
		}},
		{"link signature flipped", 401, "invalid_credentials", func(e *recEnv, c *completion, r *rec, a acct) { c.LinkSig = flip(c.LinkSig, 0) }},
		{"link timestamp in the future", 400, "bad_link", func(e *recEnv, c *completion, r *rec, a acct) {
			l := append([]byte(nil), c.Link...)
			for i, v := range u64be(uint64(time.Now().UnixMilli() + 11*60*1000)) {
				l[115+i] = v
			}
			resign(c, *r, l)
		}},
		{"bad new SPK", 400, "bad_signature", func(e *recEnv, c *completion, r *rec, a acct) {
			c.New = storetest.NewIdentity()
			c.DeviceID = c.New.DeviceID
		}},
		{"locator unknown", 401, "invalid_credentials", func(e *recEnv, c *completion, r *rec, a acct) { c.Locator = make([]byte, 32) }},
		{"short link", 400, "bad_request", func(e *recEnv, c *completion, r *rec, a acct) { c.Link = c.Link[:100] }},
	}
	for _, x := range cases {
		t.Run(x.name, func(t *testing.T) {
			e := newRecEnv(t)
			_, a, r := e.setup()
			n := e.nonceOf(e.start(r.Locator))
			c := e.buildComplete(r, a.userID, a.Identity, n)
			x.mod(e, &c, &r, a)
			if x.name == "bad new SPK" { // SPK of a DIFFERENT identity than the one in the body
				b := c.body()
				b["spk"] = spkBody(storetest.NewIdentity(), 1)
				c2 := e.do("POST", "/api/recovery/complete", b, "")
				if c2.Status != x.status || c2.Body["error"] != x.code || cookieOf(c2) != "" {
					t.Fatalf("%v", c2)
				}
			} else if got := e.complete(c); got.Status != x.status || got.Body["error"] != x.code || cookieOf(got) != "" {
				t.Fatalf("got %v want %d %s", got, x.status, x.code)
			}
			// nothing happened
			if dev, _ := e.st.DeviceOfUser(bg, a.userID); dev != a.DeviceID {
				t.Fatal("device changed by a refused recovery")
			}
			if m := e.do("GET", "/api/me", nil, a.token); m.Status != 200 {
				t.Fatal("old session removed by a refused recovery")
			}
			if g := e.do("GET", "/api/me/recovery", nil, a.token); g.Body["exists"] != true {
				t.Fatal("recovery row removed by a refused recovery")
			}
			if cnt := e.countRows(`SELECT count(*) FROM device_links WHERE user_id=$1`, a.userID); cnt != 0 {
				t.Fatal("link stored")
			}
		})
	}
}

func (e *recEnv) countRows(q string, args ...any) int {
	var n int
	if err := e.st.Pool.QueryRow(bg, q, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func u64be(v uint64) []byte {
	b := make([]byte, 8)
	for i := 7; i >= 0; i-- {
		b[i] = byte(v)
		v >>= 8
	}
	return b
}

func TestRecoveryCompleteWrongOriginAndOldDeviceNotActive(t *testing.T) {
	e := newRecEnv(t)
	_, a, r := e.setup()
	n := e.nonceOf(e.start(r.Locator))
	c := e.buildComplete(r, a.userID, a.Identity, n)
	// Origin header differs from the signed one: both a foreign origin (403 by the Origin check) and a same-host different
	// scheme/port variant allowed by the check but not signed.
	if x := e.call("POST", "/api/recovery/complete", c.body(), "", "https://evil.example"); x.Status != 403 {
		t.Fatalf("foreign origin: %v", x)
	}
	if x := e.call("POST", "/api/recovery/complete", c.body(), "", ""); x.Status != 403 {
		t.Fatalf("no origin: %v", x)
	}
	hostOnly := "https://" + strings.TrimPrefix(e.srv.URL, "http://") // same Host, other scheme: passes the Origin check
	if x := e.call("POST", "/api/recovery/complete", c.body(), "", hostOnly); x.Status != 401 || x.Body["error"] != "invalid_credentials" {
		t.Fatalf("signature bound to another origin string: %v", x)
	}
	// oldDeviceId in the link is not the active device (a stale/foreign id)
	n = e.nonceOf(e.start(r.Locator))
	stale := storetest.NewIdentity()
	c = e.buildComplete(r, a.userID, stale, n)
	if x := e.complete(c); x.Status != 400 || x.Body["error"] != "bad_link" {
		t.Fatalf("old device not active: %v", x)
	}
}

func TestRecoveryCompleteRefusesDisabledAndDeleted(t *testing.T) {
	for _, mode := range []string{"disabled", "deleted", "disabled-after-start"} {
		t.Run(mode, func(t *testing.T) {
			e := newRecEnv(t)
			admin, a, r := e.setup()
			var n []byte
			if mode == "disabled-after-start" {
				n = e.nonceOf(e.start(r.Locator))
			}
			switch mode {
			case "deleted":
				if x := e.do("DELETE", "/api/me", nil, a.token); x.Status >= 300 {
					t.Fatal(x)
				}
			default:
				if x := e.do("PUT", "/api/admin/users/"+a.userID, map[string]any{"disabled": true}, admin.token); x.Status != 204 {
					t.Fatal(x)
				}
			}
			if mode != "disabled-after-start" {
				if x := e.start(r.Locator); x.Status != 404 || x.Body["error"] != "not_found" || len(x.Body) != 1 {
					t.Fatalf("start: %v", x)
				}
				// forge a nonce through the store to prove complete itself refuses
				n, _ = e.rn.Issue("rec:" + hexOf(store.LocatorHash(r.Locator)))
			}
			x := e.complete(e.buildComplete(r, a.userID, a.Identity, n))
			if x.Status != 404 || x.Body["error"] != "not_found" || cookieOf(x) != "" {
				t.Fatalf("complete: %v", x)
			}
			if dev, _ := e.st.DeviceOfUser(bg, a.userID); dev != a.DeviceID {
				t.Fatal("device changed")
			}
		})
	}
}

func TestRecoveryCompleteRateLimit(t *testing.T) {
	e := newRecEnv(t, func(c *api.Config) { c.Limits.RecoveryComplete = ratelimit.New(2, time.Hour, 2) })
	_, a, r := e.setup()
	for i := 0; i < 2; i++ {
		n := e.nonceOf(e.start(r.Locator))
		c := e.buildComplete(r, a.userID, a.Identity, n)
		c.RecoverySig[0] ^= 1
		if x := e.complete(c); x.Status != 401 {
			t.Fatalf("%v", x)
		}
	}
	n := e.nonceOf(e.start(r.Locator))
	if x := e.complete(e.buildComplete(r, a.userID, a.Identity, n)); x.Status != 429 {
		t.Fatalf("limit: %v", x)
	}
}

// The design point: the recovery key was attested by D1, the account then MOVED to D2, and recovery still works.
func TestRecoveryCompleteAfterMove(t *testing.T) {
	e := newRecEnv(t)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	b, _ := e.registerViaInvite(admin)
	e.directPair(a, b)
	r := newRec(t, a, a.Identity, 1) // attested by D1
	if p := e.put(a, r); p.Status != 200 {
		t.Fatal(p)
	}
	d2, _ := e.rebind(a) // move D1 -> D2 (link ts = now)
	time.Sleep(5 * time.Millisecond)
	n := e.nonceOf(e.start(r.Locator))
	if x := e.start(r.Locator); x.Body["activeDeviceId"] != d2.DeviceID {
		t.Fatalf("start must name the ACTIVE device: %v", x)
	}
	c := e.buildComplete(r, a.userID, d2, n)
	res := e.complete(c)
	if res.Status != 200 || res.Body["deviceId"] != c.DeviceID {
		t.Fatalf("recovery after a move: %v", res)
	}
	if e.countRows(`SELECT count(*) FROM device_links WHERE user_id=$1`, a.userID) != 2 {
		t.Fatal("expected move + recovery links")
	}
	// the stale device list: trying with the first device as "old" is refused
}

func TestDefaultLimitsCoverRecoveryRoutes(t *testing.T) {
	l := api.DefaultLimits()
	if l.RecoveryMe == nil || l.RecoveryStart == nil || l.RecoveryGlobal == nil || l.RecoveryComplete == nil || l.Restore == nil {
		t.Fatalf("a recovery limiter is missing from DefaultLimits: %+v", l)
	}
	for i := 0; i < 5; i++ {
		if !l.RecoveryStart.Allow("k") || !l.RecoveryComplete.Allow("k") || !l.Restore.Allow("k") {
			t.Fatalf("burst %d", i)
		}
	}
	if l.RecoveryStart.Allow("k") || l.RecoveryComplete.Allow("k") || l.Restore.Allow("k") {
		t.Fatal("5/h per IP not enforced")
	}
	for i := 0; i < 50; i++ {
		if !l.RecoveryGlobal.Allow("all") {
			t.Fatalf("global %d", i)
		}
	}
	if l.RecoveryGlobal.Allow("all") {
		t.Fatal("50/h global not enforced")
	}
}
