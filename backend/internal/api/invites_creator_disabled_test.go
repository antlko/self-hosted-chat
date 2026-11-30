package api_test

import (
	"testing"

	"self-hosted-chat/internal/store"
)

// F2: an invite whose creator is admin-disabled is not live (lookup, join and registration say invite_invalid) and works
// again after the creator is re-enabled.
func TestInviteOfDisabledCreatorIsDead(t *testing.T) {
	e := newEnv(t, withSetup)
	adm := e.admin()
	creator, _ := e.registerViaInvite(adm)
	group := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, creator.token).Body["chatId"].(string)
	inv, r := e.mkInvite(group, creator)
	if r.Status != 201 {
		t.Fatalf("invite: %v", r)
	}
	// A second admin whose registration invite is tested too.
	adm2, _ := e.registerViaInvite(adm)
	if _, err := e.st.Pool.Exec(bg, `UPDATE users SET role='admin' WHERE id=$1`, adm2.userID); err != nil {
		t.Fatal(err)
	}
	regInv := newInviteID()
	if r := e.do("POST", "/api/admin/invites", map[string]any{"id": regInv}, adm2.token); r.Status != 201 {
		t.Fatalf("reg invite: %v", r)
	}
	regB, _ := b64.DecodeString(regInv)
	joiner, _ := e.registerViaInvite(adm)

	setDisabled := func(id string, v bool) {
		t.Helper()
		if r := e.do("PUT", "/api/admin/users/"+id, map[string]any{"disabled": v}, adm.token); r.Status != 204 {
			t.Fatalf("disabled=%v: %v", v, r)
		}
	}
	setDisabled(creator.userID, true)
	setDisabled(adm2.userID, true)

	if r := e.do("GET", "/api/invites/"+inv, nil, ""); r.Status != 404 || r.Body["error"] != "invite_invalid" {
		t.Fatalf("lookup: %v", r)
	}
	if r := e.joinWith(inv, joiner); r.Status != 404 && r.Status != 403 || r.Body["error"] != "invite_invalid" {
		t.Fatalf("join: %v", r)
	}
	if _, r := e.register(map[string]any{"inviteId": store.B64(regB)}); r.Status != 403 || r.Body["error"] != "invite_invalid" {
		t.Fatalf("register: %v", r)
	}
	var uses int
	_ = e.st.Pool.QueryRow(bg, `SELECT uses FROM invites WHERE id=$1`, regB).Scan(&uses)
	if uses != 0 {
		t.Fatalf("a refused registration consumed a use: %d", uses)
	}

	setDisabled(creator.userID, false)
	setDisabled(adm2.userID, false)
	if r := e.do("GET", "/api/invites/"+inv, nil, ""); r.Status != 200 {
		t.Fatalf("lookup after re-enable: %v", r)
	}
	if r := e.joinWith(inv, joiner); r.Status != 200 {
		t.Fatalf("join after re-enable: %v", r)
	}
	if a, r := e.register(map[string]any{"inviteId": store.B64(regB)}); r.Status != 201 || a.role != "user" {
		t.Fatalf("register after re-enable: %v", r)
	}
}
