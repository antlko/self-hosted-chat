package api_test

import (
	"net/http"
	"testing"
	"time"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

func (e *env) issueRestore(admin acct, target string) resp {
	e.t.Helper()
	return e.do("POST", "/api/admin/users/"+target+"/restore", nil, admin.token)
}

func (e *env) restore(token string, id *storetest.Identity) resp {
	e.t.Helper()
	return e.do("POST", "/api/restore/complete", map[string]any{"token": token, "deviceId": id.DeviceID, "identityPub": store.B64(id.IKPub), "spk": spkBody(id, 1)}, "")
}

func TestAdminRestoreIssueGuards(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	b, _ := e.registerViaInvite(admin)
	if r := e.issueRestore(a, b.userID); r.Status != 403 {
		t.Fatalf("a non-admin issued a restore token: %v", r)
	}
	if r := e.do("POST", "/api/admin/users/"+b.userID+"/restore", nil, ""); r.Status != 401 {
		t.Fatalf("anonymous: %v", r)
	}
	if r := e.call("POST", "/api/admin/users/"+b.userID+"/restore", nil, admin.token, "https://evil.example"); r.Status != 403 {
		t.Fatalf("foreign origin: %v", r)
	}
	if r := e.issueRestore(admin, admin.userID); r.Status != 400 || r.Body["error"] != "cannot_restore_self" {
		t.Fatalf("self: %v", r)
	}
	if r := e.issueRestore(admin, store.NewUUID()); r.Status != 404 {
		t.Fatalf("unknown: %v", r)
	}
	if r := e.issueRestore(admin, "nope"); r.Status != 400 {
		t.Fatalf("bad id: %v", r)
	}
	// disabled and deleted targets are refused
	if x := e.do("PUT", "/api/admin/users/"+a.userID, map[string]any{"disabled": true}, admin.token); x.Status != 204 {
		t.Fatal(x)
	}
	if r := e.issueRestore(admin, a.userID); r.Status != 409 {
		t.Fatalf("disabled: %v", r)
	}
	if x := e.do("DELETE", "/api/me", nil, b.token); x.Status >= 300 {
		t.Fatal(x)
	}
	if r := e.issueRestore(admin, b.userID); r.Status != 409 {
		t.Fatalf("deleted: %v", r)
	}
}

func TestAdminRestoreFlow(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	b, _ := e.registerViaInvite(admin)
	e.directPair(a, b)
	wb := e.wsDial(b)
	wb.next("chat_state")

	r := e.issueRestore(admin, a.userID)
	if r.Status != 200 || len(r.Body) != 2 {
		t.Fatalf("issue: %v", r)
	}
	tok := r.Body["token"].(string)
	if raw, err := b64.DecodeString(tok); err != nil || len(raw) != 32 {
		t.Fatalf("token shape: %q", tok)
	}
	exp, err := time.Parse(time.RFC3339, r.Body["expiresAt"].(string))
	if err != nil || time.Until(exp) < 23*time.Hour+55*time.Minute || time.Until(exp) > 24*time.Hour+time.Minute {
		t.Fatalf("expiresAt %v %v", exp, err)
	}
	// only the hash is stored
	var h []byte
	if err := e.st.Pool.QueryRow(bg, `SELECT token_hash FROM restore_tokens WHERE user_id=$1`, a.userID).Scan(&h); err != nil || len(h) != 32 || string(h) == tok {
		t.Fatalf("stored token: %v", err)
	}

	nid := storetest.NewIdentity()
	res := e.restore(tok, nid)
	if res.Status != 200 || res.Body["userId"] != a.userID || res.Body["deviceId"] != nid.DeviceID || res.Body["role"] != "user" || len(res.Body) != 3 {
		t.Fatalf("restore: %v", res)
	}
	nt := cookieOf(res)
	if m := e.do("GET", "/api/me", nil, nt); m.Status != 200 || m.Body["deviceId"] != nid.DeviceID {
		t.Fatalf("new session: %v", m)
	}
	if m := e.do("GET", "/api/me", nil, a.token); m.Status != 401 {
		t.Fatalf("old session alive: %v", m)
	}
	var links int
	if err := e.st.Pool.QueryRow(bg, `SELECT count(*) FROM device_links WHERE user_id=$1`, a.userID).Scan(&links); err != nil || links != 0 {
		t.Fatalf("link rows %d %v", links, err)
	}
	// the peer gets the new device WITHOUT links (so a client shows the ordinary key-change warning)
	cs := wb.next("chat_state")
	m := memberOf(t, cs, a.userID)
	if m["deviceId"] != nid.DeviceID {
		t.Fatalf("push: %v", m)
	}
	if _, has := m["links"]; has {
		t.Fatal("restore published a link")
	}
	// single use
	if x := e.restore(tok, storetest.NewIdentity()); x.Status != 404 || x.Body["error"] != "not_found" {
		t.Fatalf("reuse: %v", x)
	}
	if x := e.login(a, nil, e.srv.URL); x.Status != 401 || x.Body["error"] != "device_retired" {
		t.Fatalf("old device login: %v", x)
	}
}

func TestAdminRestoreReplacementExpiryAndRefusals(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	t1 := e.issueRestore(admin, a.userID).Body["token"].(string)
	t2 := e.issueRestore(admin, a.userID).Body["token"].(string)
	if t1 == t2 {
		t.Fatal("same token twice")
	}
	if x := e.restore(t1, storetest.NewIdentity()); x.Status != 404 {
		t.Fatalf("replaced token still works: %v", x)
	}
	// malformed / unknown tokens: same generic answer (or 400 for malformed shapes)
	if x := e.restore(b64.EncodeToString(make([]byte, 32)), storetest.NewIdentity()); x.Status != 404 {
		t.Fatalf("unknown: %v", x)
	}
	if x := e.restore("short", storetest.NewIdentity()); x.Status != 400 {
		t.Fatalf("short: %v", x)
	}
	// bad SPK or key: refused, token NOT burnt
	bad := storetest.NewIdentity()
	body := map[string]any{"token": t2, "deviceId": bad.DeviceID, "identityPub": store.B64(bad.IKPub), "spk": spkBody(storetest.NewIdentity(), 1)}
	if x := e.do("POST", "/api/restore/complete", body, ""); x.Status != 400 {
		t.Fatalf("bad spk: %v", x)
	}
	// Origin check applies to the public endpoint too
	if x := e.call("POST", "/api/restore/complete", body, "", "https://evil.example"); x.Status != 403 {
		t.Fatalf("origin: %v", x)
	}
	// expiry
	if _, err := e.st.Pool.Exec(bg, `UPDATE restore_tokens SET expires_at=now()-interval '1 second' WHERE user_id=$1`, a.userID); err != nil {
		t.Fatal(err)
	}
	if x := e.restore(t2, storetest.NewIdentity()); x.Status != 404 {
		t.Fatalf("expired: %v", x)
	}
	// a valid token still works after the refused attempts
	t3 := e.issueRestore(admin, a.userID).Body["token"].(string)
	if x := e.restore(t3, storetest.NewIdentity()); x.Status != 200 {
		t.Fatalf("valid token after refused attempts: %v", x)
	}
	// disabled between issue and use
	c, _ := e.registerViaInvite(admin)
	t4 := e.issueRestore(admin, c.userID).Body["token"].(string)
	if x := e.do("PUT", "/api/admin/users/"+c.userID, map[string]any{"disabled": true}, admin.token); x.Status != 204 {
		t.Fatal(x)
	}
	if x := e.restore(t4, storetest.NewIdentity()); x.Status != 404 {
		t.Fatalf("disabled user restored: %v", x)
	}
	if dev, _ := e.st.DeviceOfUser(bg, c.userID); dev != c.DeviceID {
		t.Fatal("device changed")
	}
}

func TestRestoreCompleteRateLimit(t *testing.T) {
	e := newEnv(t, withSetup, func(c *api.Config) { c.Limits.Restore = ratelimit.New(2, time.Hour, 2) })
	for i, want := range []int{404, 404, http.StatusTooManyRequests} {
		x := e.restore(b64.EncodeToString(make([]byte, 32)), storetest.NewIdentity())
		if x.Status != want {
			t.Fatalf("call %d: %v", i, x)
		}
	}
}
