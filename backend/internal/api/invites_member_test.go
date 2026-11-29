package api_test

import (
	"testing"

	"self-hosted-chat/internal/store"
)

func (e *env) joinWith(inv string, u acct) resp {
	e.t.Helper()
	return e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(make([]byte, 32))}, u.token)
}

func (e *env) mkInvite(chat string, u acct) (string, resp) {
	id := newInviteID()
	return id, e.do("POST", "/api/invites", map[string]any{"id": id, "chatId": chat}, u.token)
}

// joinedMember registers a fresh user and joins them to the group through a new invite of `via`.
func (e *env) joinedMember(adm acct, chat string, via acct) acct {
	e.t.Helper()
	u, _ := e.registerViaInvite(adm)
	inv, r := e.mkInvite(chat, via)
	if r.Status != 201 {
		e.t.Fatalf("invite: %v", r)
	}
	if j := e.joinWith(inv, u); j.Status != 200 {
		e.t.Fatalf("join: %v", j)
	}
	return u
}

// Authorisation matrix of POST /api/invites: groups accept every ACTIVE member, directs only the creator.
func TestCreateInviteAuthorisationMatrix(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	a, _ := e.registerViaInvite(adm) // group admin (creator)
	group := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, a.token).Body["chatId"].(string)
	member := e.joinedMember(adm, group, a)
	leaver := e.joinedMember(adm, group, a)
	removed := e.joinedMember(adm, group, a)
	disabled := e.joinedMember(adm, group, a)
	outsider, _ := e.registerViaInvite(adm)

	if _, r := e.mkInvite(group, a); r.Status != 201 {
		t.Fatalf("admin: %v", r)
	}
	if _, r := e.mkInvite(group, member); r.Status != 201 {
		t.Fatalf("member: %v", r)
	}
	if _, r := e.mkInvite(group, outsider); r.Status != 404 {
		t.Fatalf("non-member: %v", r)
	}
	if r := e.do("DELETE", "/api/chats/"+group+"/members/me", nil, leaver.token); r.Status != 204 {
		t.Fatalf("leave: %v", r)
	}
	if _, r := e.mkInvite(group, leaver); r.Status != 404 {
		t.Fatalf("left member: %v", r)
	}
	if r := e.do("DELETE", "/api/chats/"+group+"/members/"+removed.userID, nil, a.token); r.Status != 204 {
		t.Fatalf("remove: %v", r)
	}
	if _, r := e.mkInvite(group, removed); r.Status != 404 {
		t.Fatalf("removed member: %v", r)
	}
	if r := e.do("PUT", "/api/admin/users/"+disabled.userID, map[string]any{"disabled": true}, adm.token); r.Status != 204 {
		t.Fatalf("disable: %v", r)
	}
	if _, r := e.mkInvite(group, disabled); r.Status != 401 && r.Status != 403 && r.Status != 404 {
		t.Fatalf("disabled member must be refused: %v", r)
	}
	// A rejoined (re-invited) leaver is active again and may invite.
	back := e.joinedMember(adm, group, member)
	if _, r := e.mkInvite(group, back); r.Status != 201 {
		t.Fatalf("new member invited by a member: %v", r)
	}

	// Direct chats are unchanged: only the creator, single use.
	d := e.do("POST", "/api/chats", map[string]any{"kind": "direct"}, a.token).Body["chatId"].(string)
	peer, _ := e.registerViaInvite(adm)
	di, r := e.mkInvite(d, a)
	if r.Status != 201 {
		t.Fatalf("direct creator: %v", r)
	}
	if j := e.joinWith(di, peer); j.Status != 200 {
		t.Fatalf("%v", j)
	}
	if _, r := e.mkInvite(d, peer); r.Status != 403 {
		t.Fatalf("direct non-creator member: %v", r)
	}
	if _, r := e.mkInvite(d, outsider); r.Status != 404 {
		t.Fatalf("direct outsider: %v", r)
	}
	var maxUses int
	idb, _ := b64.DecodeString(di)
	_ = e.st.Pool.QueryRow(bg, `SELECT max_uses FROM invites WHERE id=$1`, idb).Scan(&maxUses)
	if maxUses != 1 {
		t.Fatalf("direct invite max_uses=%d", maxUses)
	}
}

// A member's invite keeps the group limits: multi-use 50, 30-day default and cap, listed for the member with the chat id.
func TestMemberInviteLimitsAndListing(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	a, _ := e.registerViaInvite(adm)
	group := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, a.token).Body["chatId"].(string)
	m := e.joinedMember(adm, group, a)
	id := newInviteID()
	if r := e.do("POST", "/api/invites", map[string]any{"id": id, "chatId": group, "expiresInSec": 10 * 365 * 86400}, m.token); r.Status != 201 {
		t.Fatalf("%v", r)
	}
	idb, _ := b64.DecodeString(id)
	var maxUses int
	var days float64
	_ = e.st.Pool.QueryRow(bg, `SELECT max_uses, extract(epoch FROM expires_at-created_at)/86400 FROM invites WHERE id=$1`, idb).Scan(&maxUses, &days)
	if maxUses != 50 || days > 30.01 || days < 29.99 {
		t.Fatalf("max_uses=%d days=%v", maxUses, days)
	}
	got := e.listInvites(m)
	if len(got) != 1 || got[0]["id"] != id || got[0]["chatId"] != group {
		t.Fatalf("member list: %v", got)
	}
	for _, x := range e.listInvites(a) {
		if x["id"] == id {
			t.Fatalf("the admin list must not contain the member's invite")
		}
	}
}

// Deleting: the creator and the chat admin may; another member may not (404). Leaving or removal revokes the leaver's invites.
func TestMemberInviteDeleteAndRevocation(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	a, _ := e.registerViaInvite(adm)
	group := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, a.token).Body["chatId"].(string)
	b := e.joinedMember(adm, group, a)
	c := e.joinedMember(adm, group, a)

	inv1, _ := e.mkInvite(group, b)
	if r := e.do("DELETE", "/api/invites/"+inv1, nil, c.token); r.Status != 404 {
		t.Fatalf("other member delete: %v", r)
	}
	if r := e.do("DELETE", "/api/invites/"+inv1, nil, b.token); r.Status != 204 {
		t.Fatalf("creator delete: %v", r)
	}
	inv2, _ := e.mkInvite(group, b)
	if r := e.do("DELETE", "/api/invites/"+inv2, nil, a.token); r.Status != 204 {
		t.Fatalf("chat admin delete: %v", r)
	}

	// Leave revokes.
	inv3, _ := e.mkInvite(group, b)
	fresh, _ := e.registerViaInvite(adm)
	if r := e.do("DELETE", "/api/chats/"+group+"/members/me", nil, b.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if r := e.do("GET", "/api/invites/"+inv3, nil, ""); r.Status != 404 {
		t.Fatalf("invite of a member who left must be dead: %v", r)
	}
	if j := e.joinWith(inv3, fresh); j.Status != 404 {
		t.Fatalf("join through a left member's invite: %v", j)
	}
	// Removal revokes.
	inv4, _ := e.mkInvite(group, c)
	if r := e.do("DELETE", "/api/chats/"+group+"/members/"+c.userID, nil, a.token); r.Status != 204 {
		t.Fatalf("%v", r)
	}
	if j := e.joinWith(inv4, fresh); j.Status != 404 {
		t.Fatalf("join through a removed member's invite: %v", j)
	}
	if got := e.listInvites(c); len(got) != 0 {
		t.Fatalf("removed member still lists invites: %v", got)
	}
}

// Registration invites stay admin-only (a member's chat invite is the only thing a plain user can mint).
func TestMemberCannotCreateRegistrationInvite(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	u, _ := e.registerViaInvite(adm)
	if r := e.do("POST", "/api/admin/invites", map[string]any{"id": newInviteID()}, u.token); r.Status != 403 && r.Status != 404 {
		t.Fatalf("%v", r)
	}
}
