package api_test

import (
	"strings"
	"sync"
	"testing"
	"time"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/store"
)

func openReg(c *api.Config) { c.RegistrationDefault = "open" }

// joinVia has `who` join chatID with an invite created by owner.
func (e *env) joinVia(owner, who acct, chatID string) {
	e.t.Helper()
	inv := newInviteID()
	if r := e.do("POST", "/api/invites", map[string]any{"id": inv, "chatId": chatID}, owner.token); r.Status != 201 {
		e.t.Fatalf("invite: %v", r)
	}
	if j := e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(make([]byte, 32))}, who.token); j.Status != 200 {
		e.t.Fatalf("join: %v", j)
	}
}

func TestDeleteAccountEndToEnd(t *testing.T) {
	e := newEnv(t, withSetup, openReg, func(c *api.Config) { c.MaxUsers = 4 })
	admin := e.admin()
	u, _ := e.register(nil)
	b, _ := e.register(nil)
	// u administers a group with b and has a direct chat with the admin.
	grp := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, u.token).Body["chatId"].(string)
	e.joinVia(u, b, grp)
	direct := e.do("POST", "/api/chats", map[string]any{"kind": "direct"}, u.token).Body["chatId"].(string)
	e.joinVia(u, admin, direct)
	// A push subscription and a pending invite of u.
	_, err := e.st.Pool.Exec(bg, `INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth) VALUES($1,$2,'https://push.example/x',$3,$4)`,
		u.DeviceID, u.userID, make([]byte, 65), make([]byte, 16))
	if err != nil {
		t.Fatal(err)
	}
	if _, r := e.register(nil); r.Status != 201 { // 4/4 seats
		t.Fatalf("%v", r)
	}
	if _, r := e.register(nil); r.Status != 403 || r.Body["error"] != "users_limit" {
		t.Fatalf("cap: %v", r)
	}
	wu, wb, wa := e.wsDial(u), e.wsDial(b), e.wsDial(admin)
	for _, w := range []*wsc{wu, wb, wa} {
		w.next("chat_state")
	}

	r := e.do("DELETE", "/api/me", nil, u.token)
	if r.Status != 204 {
		t.Fatalf("delete: %v", r)
	}
	if c := cookieOf(r); c != "" {
		t.Fatalf("cookie not cleared: %q", c)
	}
	// u's open WebSocket is closed.
	for {
		select {
		case _, ok := <-wu.ch:
			if ok {
				continue
			}
		case <-time.After(5 * time.Second):
			t.Fatal("ws of deleted user survived")
		}
		break
	}
	// Remaining members see leave (+ promotion in the group).
	if m := wb.next("member"); m["op"] != "leave" || m["userId"] != u.userID {
		t.Fatalf("%v", m)
	}
	if m := wb.next("member"); m["op"] != "promoted" || m["userId"] != b.userID {
		t.Fatalf("%v", m)
	}
	if m := wa.next("member"); m["op"] != "leave" || m["chatId"] != direct {
		t.Fatalf("%v", m)
	}
	var n int
	for _, q := range []string{
		`SELECT count(*) FROM sessions WHERE device_id=$1`,
		`SELECT count(*) FROM push_subscriptions WHERE user_id=$1`,
		`SELECT count(*) FROM chat_members WHERE user_id=$1 AND left_at IS NULL`,
		`SELECT count(*) FROM invites WHERE created_by=$1 AND revoked_at IS NULL`,
		`SELECT count(*) FROM users WHERE id=$1 AND (disabled_at IS NULL OR deleted_at IS NULL)`,
	} {
		arg := u.userID
		if strings.Contains(q, "sessions") {
			arg = u.DeviceID
		}
		if err := e.st.Pool.QueryRow(bg, q, arg).Scan(&n); err != nil || n != 0 {
			t.Fatalf("%s: n=%d err=%v", q, n, err)
		}
	}
	var role string
	_ = e.st.Pool.QueryRow(bg, `SELECT role FROM chat_members WHERE chat_id=$1 AND user_id=$2`, grp, b.userID).Scan(&role)
	if role != "admin" {
		t.Fatalf("b not promoted: %s", role)
	}
	// Seat freed; old token dead; second delete 401; login = 403 disabled; unknown device stays 401.
	if _, r := e.register(nil); r.Status != 201 {
		t.Fatalf("seat not freed: %v", r)
	}
	if r := e.do("GET", "/api/me", nil, u.token); r.Status != 401 {
		t.Fatalf("%v", r)
	}
	if r := e.do("DELETE", "/api/me", nil, u.token); r.Status != 401 {
		t.Fatalf("second delete: %v", r)
	}
	if r := e.login(u, nil, e.srv.URL); r.Status != 403 || r.Body["error"] != "disabled" {
		t.Fatalf("login: %v", r)
	}
	// Admin view and no re-enable.
	if r := e.do("PUT", "/api/admin/users/"+u.userID, map[string]any{"disabled": false}, admin.token); r.Status != 409 || r.Body["error"] != "deleted" {
		t.Fatalf("re-enable: %v", r)
	}
	var del *time.Time
	_ = e.st.Pool.QueryRow(bg, `SELECT deleted_at FROM users WHERE id=$1`, u.userID).Scan(&del)
	if del == nil {
		t.Fatal("deleted_at not set")
	}
	users, err := e.st.ListUsers(bg)
	if err != nil {
		t.Fatal(err)
	}
	for _, x := range users {
		if (x.ID == u.userID) != (x.DeletedAt != nil) {
			t.Fatalf("deletedAt wrong for %s: %v", x.ID, x.DeletedAt)
		}
	}
	// Retention does not break with a deleted user / chats whose members all left.
	if _, err := e.st.Purge(bg, time.Now().Add(100*24*time.Hour), 30); err != nil {
		t.Fatal(err)
	}
}

func TestDeleteAccountEdges(t *testing.T) {
	e := newEnv(t, withSetup, openReg)
	admin := e.admin()
	// Only admin: refused, account untouched.
	if r := e.do("DELETE", "/api/me", nil, admin.token); r.Status != 400 || r.Body["error"] != "last_admin" {
		t.Fatalf("last admin: %v", r)
	}
	if r := e.do("GET", "/api/me", nil, admin.token); r.Status != 200 {
		t.Fatalf("admin session must survive refusal: %v", r)
	}
	// A second admin makes deleting the first fine.
	a2, _ := e.register(nil)
	_, _ = e.st.Pool.Exec(bg, `UPDATE users SET role='admin' WHERE id=$1`, a2.userID)
	// Unauthenticated, wrong Origin.
	if r := e.do("DELETE", "/api/me", nil, ""); r.Status != 401 {
		t.Fatalf("unauth: %v", r)
	}
	u, _ := e.register(nil)
	if r := e.call("DELETE", "/api/me", nil, u.token, "https://evil.example"); r.Status != 403 {
		t.Fatalf("origin: %v", r)
	}
	if r := e.do("GET", "/api/me", nil, u.token); r.Status != 200 {
		t.Fatalf("origin-rejected delete must not delete: %v", r)
	}
	// User with no chats works.
	if r := e.do("DELETE", "/api/me", nil, u.token); r.Status != 204 {
		t.Fatalf("no chats: %v", r)
	}
	if r := e.do("DELETE", "/api/me", nil, admin.token); r.Status != 204 {
		t.Fatalf("admin with another admin: %v", r)
	}
	// Now a2 is the last one.
	if r := e.do("DELETE", "/api/me", nil, a2.token); r.Status != 400 || r.Body["error"] != "last_admin" {
		t.Fatalf("%v", r)
	}
}

func TestDeleteAccountConcurrent(t *testing.T) {
	e := newEnv(t, withSetup, openReg)
	_ = e.admin()
	// Two requests for the same user: exactly one 204, the other 401.
	u, _ := e.register(nil)
	other, _ := e.register(nil)
	grp := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, u.token).Body["chatId"].(string)
	e.joinVia(u, other, grp)
	codes := make(chan int, 6)
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); codes <- e.do("DELETE", "/api/me", nil, u.token).Status }()
	}
	wg.Wait()
	close(codes)
	ok, unauth := 0, 0
	for c := range codes {
		switch c {
		case 204:
			ok++
		case 401:
			unauth++
		default:
			t.Fatalf("unexpected %d", c)
		}
	}
	if ok != 1 || unauth != 5 {
		t.Fatalf("204=%d 401=%d", ok, unauth)
	}
	// Two admins deleting each other at once: never both succeed.
	for i := 0; i < 5; i++ {
		x, _ := e.register(nil)
		y, _ := e.register(nil)
		_, _ = e.st.Pool.Exec(bg, `UPDATE users SET role='admin' WHERE id IN ($1,$2)`, x.userID, y.userID)
		_, _ = e.st.Pool.Exec(bg, `UPDATE users SET role='user' WHERE role='admin' AND id NOT IN ($1,$2)`, x.userID, y.userID)
		res := make(chan int, 2)
		for _, a := range []acct{x, y} {
			go func() { res <- e.do("DELETE", "/api/me", nil, a.token).Status }()
		}
		s1, s2 := <-res, <-res
		if !(s1 == 204 && s2 == 400) && !(s1 == 400 && s2 == 204) {
			t.Fatalf("round %d: %d %d", i, s1, s2)
		}
		var n int
		_ = e.st.Pool.QueryRow(bg, `SELECT count(*) FROM users WHERE role='admin' AND disabled_at IS NULL`).Scan(&n)
		if n != 1 {
			t.Fatalf("enabled admins: %d", n)
		}
	}
}

func (e *env) newInvite(owner acct, chatID string) string {
	e.t.Helper()
	inv := newInviteID()
	if r := e.do("POST", "/api/invites", map[string]any{"id": inv, "chatId": chatID}, owner.token); r.Status != 201 {
		e.t.Fatalf("invite: %v", r)
	}
	return inv
}

// Deleting an inviter while someone joins through their invite must neither deadlock nor 500 (JoinInvite locks the chat row
// then takes a KEY SHARE on the inviter via invited_by; DeleteAccount must not hold a conflicting row lock while waiting for the chat).
func TestDeleteInviterRacesJoin(t *testing.T) {
	e := newEnv(t, withSetup, openReg)
	_ = e.admin()
	for i := 0; i < 20; i++ {
		u, _ := e.register(nil)
		v, _ := e.register(nil)
		grp := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, u.token).Body["chatId"].(string)
		inv := e.newInvite(u, grp)
		res := make(chan int, 2)
		go func() { res <- e.do("DELETE", "/api/me", nil, u.token).Status }()
		go func() {
			res <- e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(make([]byte, 32))}, v.token).Status
		}()
		for j := 0; j < 2; j++ {
			if c := <-res; c >= 500 {
				t.Fatalf("round %d: status %d (deadlock?)", i, c)
			}
		}
	}
}

// A request that passed the guard just before the delete must not re-add the deleted user (ghost member / chat).
func TestDeleteRacesMembershipCreation(t *testing.T) {
	e := newEnv(t, withSetup, openReg)
	admin := e.admin()
	for i := 0; i < 20; i++ {
		u, _ := e.register(nil)
		grp := e.do("POST", "/api/chats", map[string]any{"kind": "group"}, admin.token).Body["chatId"].(string)
		inv := e.newInvite(admin, grp)
		res := make(chan int, 3)
		go func() { res <- e.do("DELETE", "/api/me", nil, u.token).Status }()
		go func() {
			res <- e.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(make([]byte, 32))}, u.token).Status
		}()
		go func() { res <- e.do("POST", "/api/chats", map[string]any{"kind": "group"}, u.token).Status }()
		for j := 0; j < 3; j++ {
			if c := <-res; c >= 500 {
				t.Fatalf("round %d: status %d", i, c)
			}
		}
		var n int
		if err := e.st.Pool.QueryRow(bg, `SELECT count(*) FROM chat_members WHERE user_id=$1 AND left_at IS NULL`, u.userID).Scan(&n); err != nil || n != 0 {
			t.Fatalf("round %d: deleted user still an active member of %d chats (err %v)", i, n, err)
		}
	}
}

// Admin A disables admin B while A deletes itself: never zero enabled admins.
func TestDisableAndDeleteNeverLeaveNoAdmin(t *testing.T) {
	e := newEnv(t, withSetup, openReg)
	first := e.admin()
	for i := 0; i < 8; i++ {
		a, _ := e.register(nil)
		b, _ := e.register(nil)
		_, _ = e.st.Pool.Exec(bg, `UPDATE users SET role='admin' WHERE id IN ($1,$2)`, a.userID, b.userID)
		_, _ = e.st.Pool.Exec(bg, `UPDATE users SET role='user' WHERE role='admin' AND id NOT IN ($1,$2)`, a.userID, b.userID)
		res := make(chan int, 2)
		go func() { res <- e.do("DELETE", "/api/me", nil, a.token).Status }()
		go func() {
			res <- e.do("PUT", "/api/admin/users/"+b.userID, map[string]any{"disabled": true}, a.token).Status
		}()
		for j := 0; j < 2; j++ {
			if c := <-res; c != 204 && c != 400 && c != 401 && c != 403 {
				t.Fatalf("round %d: %d", i, c)
			}
		}
		var n int
		_ = e.st.Pool.QueryRow(bg, `SELECT count(*) FROM users WHERE role='admin' AND disabled_at IS NULL`).Scan(&n)
		if n < 1 {
			t.Fatalf("round %d: no enabled admin left", i)
		}
	}
	_ = first
}

func TestDisableLastAdminRefused(t *testing.T) {
	e := newEnv(t, withSetup, openReg)
	a := e.admin()
	b, _ := e.register(nil)
	_, _ = e.st.Pool.Exec(bg, `UPDATE users SET role='admin' WHERE id=$1`, b.userID)
	if r := e.do("PUT", "/api/admin/users/"+b.userID, map[string]any{"disabled": true}, a.token); r.Status != 204 {
		t.Fatal(r)
	}
	// b is disabled; a is the only enabled admin, and another (promoted) admin cannot be the target of a no-admin state:
	if err := e.st.SetDisabled(bg, a.userID, true); err != store.ErrLastAdmin {
		t.Fatalf("want ErrLastAdmin, got %v", err)
	}
}
