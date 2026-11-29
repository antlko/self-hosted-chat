package api_test

import (
	"testing"
	"time"
)

func (e *env) listInvites(a acct) []map[string]any {
	e.t.Helper()
	r := e.do("GET", "/api/invites", nil, a.token)
	if r.Status != 200 {
		e.t.Fatalf("list: %v", r)
	}
	out := []map[string]any{}
	for _, x := range r.Body["invites"].([]any) {
		out = append(out, x.(map[string]any))
	}
	return out
}

func TestListInvitesIsolationFiltersAndShape(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	u, _ := e.registerViaInvite(adm)
	other, _ := e.registerViaInvite(adm)
	if r := e.do("GET", "/api/invites", nil, ""); r.Status != 401 {
		t.Fatalf("anon: %v", r)
	}
	chat := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, u.token).Body["chatId"].(string)
	live, revoked, expired, used := newInviteID(), newInviteID(), newInviteID(), newInviteID()
	for _, id := range []string{live, revoked, expired, used} {
		if r := e.do("POST", "/api/invites", map[string]any{"id": id, "chatId": chat}, u.token); r.Status != 201 {
			t.Fatalf("%v", r)
		}
	}
	// someone else's invite, and the admin's registration invite
	oc := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, other.token).Body["chatId"].(string)
	foreign := newInviteID()
	e.do("POST", "/api/invites", map[string]any{"id": foreign, "chatId": oc}, other.token)
	reg := newInviteID()
	if r := e.do("POST", "/api/admin/invites", map[string]any{"id": reg, "maxUses": 3}, adm.token); r.Status != 201 {
		t.Fatalf("%v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+revoked, nil, u.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	eb, _ := b64.DecodeString(expired)
	_, _ = e.st.Pool.Exec(bg, `UPDATE invites SET expires_at=now()-interval '1 minute' WHERE id=$1`, eb)
	ub, _ := b64.DecodeString(used)
	_, _ = e.st.Pool.Exec(bg, `UPDATE invites SET uses=max_uses WHERE id=$1`, ub)

	got := e.listInvites(u)
	if len(got) != 1 || got[0]["id"] != live || got[0]["kind"] != "chat" || got[0]["chatId"] != chat ||
		got[0]["maxUses"].(float64) != 50 || got[0]["uses"].(float64) != 0 || got[0]["createdAt"] == nil {
		t.Fatalf("user list: %v", got)
	}
	for _, k := range []string{"secret", "link", "createdBy"} {
		if _, ok := got[0][k]; ok {
			t.Fatalf("unexpected field %s", k)
		}
	}
	if g := e.listInvites(other); len(g) != 1 || g[0]["id"] != foreign {
		t.Fatalf("other list: %v", g)
	}
	g := e.listInvites(adm)
	if len(g) != 1 || g[0]["id"] != reg || g[0]["kind"] != "registration" || g[0]["chatId"] != nil || g[0]["maxUses"].(float64) != 3 {
		t.Fatalf("admin list: %v", g)
	}
	// Registration invite: only its creator may delete it (a plain user gets 404), the creator gets 204 and it disappears.
	if r := e.do("DELETE", "/api/invites/"+reg, nil, u.token); r.Status != 404 {
		t.Fatalf("foreign delete of registration invite: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+reg, nil, adm.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if g := e.listInvites(adm); len(g) != 0 {
		t.Fatalf("still listed: %v", g)
	}
	// A chat invite cannot be deleted by a non-admin non-creator.
	if r := e.do("DELETE", "/api/invites/"+live, nil, other.token); r.Status != 404 {
		t.Fatalf("foreign chat-invite delete: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+live, nil, u.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if g := e.listInvites(u); len(g) != 0 {
		t.Fatalf("%v", g)
	}
}

func TestListInvitesNewestFirstAndCapped(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	chat := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, adm.token).Body["chatId"].(string)
	for i := 0; i < 205; i++ {
		_, err := e.st.Pool.Exec(bg, `INSERT INTO invites(id,kind,chat_id,created_by,created_at,expires_at,max_uses)
			VALUES(decode(lpad(to_hex($1::int),32,'0'),'hex'),'chat',$2,$3,now()-make_interval(secs=>$1),now()+interval '1 day',50)`, i, chat, adm.userID)
		if err != nil {
			t.Fatal(err)
		}
	}
	g := e.listInvites(adm)
	if len(g) != 200 {
		t.Fatalf("cap: %d", len(g))
	}
	prev := time.Now().Add(time.Hour)
	for _, it := range g {
		ts, _ := time.Parse(time.RFC3339Nano, it["createdAt"].(string))
		if ts.After(prev) {
			t.Fatal("not newest first")
		}
		prev = ts
	}
}

func TestInviteDefaultTTLIs30DaysAndMaxStays30(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	chat := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, adm.token).Body["chatId"].(string)
	ttl := func(id string) time.Duration {
		b, _ := b64.DecodeString(id)
		var d time.Duration
		var secs float64
		_ = e.st.Pool.QueryRow(bg, `SELECT extract(epoch FROM expires_at-created_at) FROM invites WHERE id=$1`, b).Scan(&secs)
		d = time.Duration(secs * float64(time.Second))
		return d.Round(time.Minute)
	}
	const day = 24 * time.Hour
	def, huge, reg, regHuge := newInviteID(), newInviteID(), newInviteID(), newInviteID()
	e.do("POST", "/api/invites", map[string]any{"id": def, "chatId": chat}, adm.token)
	e.do("POST", "/api/invites", map[string]any{"id": huge, "chatId": chat, "expiresInSec": 90 * 24 * 3600}, adm.token)
	e.do("POST", "/api/admin/invites", map[string]any{"id": reg}, adm.token)
	e.do("POST", "/api/admin/invites", map[string]any{"id": regHuge, "expiresInSec": 90 * 24 * 3600}, adm.token)
	for name, id := range map[string]string{"chat default": def, "chat max": huge, "reg default": reg, "reg max": regHuge} {
		if d := ttl(id); d != 30*day {
			t.Fatalf("%s: %v", name, d)
		}
	}
}
