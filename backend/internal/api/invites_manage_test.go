package api_test

import "testing"

func (e *env) chatInvites(chat string, u acct) resp {
	return e.do("GET", "/api/chats/"+chat+"/invites", nil, u.token)
}

// GET /api/chats/{id}/invites and DELETE /api/invites/{id}?purge=1: permission matrix, statuses, purge rules.
func TestChatInvitesListAndPurge(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	owner, _ := e.registerViaInvite(adm)
	group := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, owner.token).Body["chatId"].(string)
	member := e.joinedMember(adm, group, owner)
	promoted := e.joinedMember(adm, group, owner)
	if r := e.do("PUT", "/api/chats/"+group+"/members/"+promoted.userID, map[string]any{"role": "admin"}, owner.token); r.Status != 204 && r.Status != 200 {
		t.Fatalf("promote: %v", r)
	}
	outsider, _ := e.registerViaInvite(adm)
	direct := e.do("POST", "/api/chats", map[string]any{"kind": "direct"}, owner.token).Body["chatId"].(string)

	live, _ := e.mkInvite(group, owner)
	byMember, _ := e.mkInvite(group, member)
	revoked, _ := e.mkInvite(group, owner)
	expired, _ := e.mkInvite(group, owner)
	used, _ := e.mkInvite(group, owner)
	if r := e.do("DELETE", "/api/invites/"+revoked, nil, owner.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	eb, _ := b64.DecodeString(expired)
	_, _ = e.st.Pool.Exec(bg, `UPDATE invites SET expires_at=now()-interval '1 minute' WHERE id=$1`, eb)
	ub, _ := b64.DecodeString(used)
	_, _ = e.st.Pool.Exec(bg, `UPDATE invites SET uses=max_uses WHERE id=$1`, ub)

	// list permissions
	if r := e.do("GET", "/api/chats/"+group+"/invites", nil, ""); r.Status != 401 {
		t.Fatalf("anon: %v", r)
	}
	if r := e.chatInvites(group, member); r.Status != 403 {
		t.Fatalf("plain member: %v", r)
	}
	if r := e.chatInvites(group, outsider); r.Status != 404 {
		t.Fatalf("non-member: %v", r)
	}
	if r := e.chatInvites(direct, owner); r.Status != 403 {
		t.Fatalf("direct: %v", r)
	}
	if r := e.do("GET", "/api/chats/not-a-uuid/invites", nil, owner.token); r.Status != 400 {
		t.Fatalf("bad id: %v", r)
	}
	for _, who := range []acct{owner, promoted} {
		r := e.chatInvites(group, who)
		if r.Status != 200 {
			t.Fatalf("admin list: %v", r)
		}
		status := map[string]string{}
		for _, x := range r.Body["invites"].([]any) {
			m := x.(map[string]any)
			status[m["id"].(string)] = m["status"].(string)
			for _, k := range []string{"createdBy", "createdAt", "expiresAt", "uses", "maxUses", "revokedAt", "chatId", "kind"} {
				if _, ok := m[k]; !ok {
					t.Fatalf("missing %s: %v", k, m)
				}
			}
		}
		want := map[string]string{live: "active", byMember: "active", revoked: "revoked", expired: "expired", used: "exhausted"}
		if len(status) < len(want) { // joinedMember also left its own (used) invites behind
			t.Fatalf("got %v", status)
		}
		for id, st := range want {
			if status[id] != st {
				t.Fatalf("%s: got %q want %q", id, status[id], st)
			}
		}
	}

	// purge
	if r := e.do("DELETE", "/api/invites/"+live+"?purge=1", nil, owner.token); r.Status != 409 || r.Body["error"] != "invite_active" {
		t.Fatalf("purge active: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+revoked+"?purge=1", nil, outsider.token); r.Status != 404 {
		t.Fatalf("purge by outsider: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+revoked+"?purge=1", nil, member.token); r.Status != 404 {
		t.Fatalf("purge by plain member (not creator): %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+revoked+"?purge=1", nil, promoted.token); r.Status != 204 { // chat admin, not creator
		t.Fatalf("purge by chat admin: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+revoked+"?purge=1", nil, owner.token); r.Status != 404 {
		t.Fatalf("purge twice: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+expired+"?purge=1", nil, owner.token); r.Status != 204 {
		t.Fatalf("purge expired: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+used+"?purge=1", nil, adm.token); r.Status != 204 { // global admin
		t.Fatalf("purge exhausted: %v", r)
	}
	// the active invites are untouched and plain DELETE still only revokes
	var base int
	if err := e.st.Pool.QueryRow(bg, `SELECT count(*) FROM invites WHERE chat_id=$1`, group).Scan(&base); err != nil {
		t.Fatal(err)
	}
	if r := e.do("DELETE", "/api/invites/"+live, nil, owner.token); r.Status != 204 {
		t.Fatalf("plain delete: %v", r)
	}
	var n int
	if err := e.st.Pool.QueryRow(bg, `SELECT count(*) FROM invites WHERE chat_id=$1`, group).Scan(&n); err != nil || n != base {
		t.Fatalf("row kept after revoke: n=%d err=%v", n, err)
	}
	if r := e.do("DELETE", "/api/invites/"+live+"?purge=1", nil, owner.token); r.Status != 204 {
		t.Fatalf("purge after revoke: %v", r)
	}
	// a registration invite of the admin: purge needs creator/admin
	reg := newInviteID()
	e.do("POST", "/api/admin/invites", map[string]any{"id": reg, "maxUses": 1}, adm.token)
	if r := e.do("DELETE", "/api/invites/"+reg+"?purge=1", nil, owner.token); r.Status != 404 {
		t.Fatalf("foreign registration purge: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+reg+"?purge=1", nil, adm.token); r.Status != 409 {
		t.Fatalf("active registration purge: %v", r)
	}
}
