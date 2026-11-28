package store_test

import (
	"crypto/rand"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

func newInvite(t *testing.T, s *store.Store, chat string, by *storetest.User) []byte {
	t.Helper()
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	if err := s.CreateInvite(bg, id, chat, by.UserID, time.Hour); err != nil {
		t.Fatal(err)
	}
	return id
}

func role(t *testing.T, s *store.Store, chat string, u *storetest.User) string {
	t.Helper()
	var r string
	if err := s.Pool.QueryRow(bg, `SELECT role FROM chat_members WHERE chat_id=$1 AND user_id=$2`, chat, u.UserID).Scan(&r); err != nil {
		t.Fatal(err)
	}
	return r
}

func TestFanoutTargetsOnlyMembersJoinedBeforeSeq(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	r, _ := s.SendMessage(bg, chat, us[0].UserID, us[0].DeviceID, store.NewUUID(), env())
	late := storetest.Register(t, s)
	join(t, s, chat, us[0], late) // joined_seq = r.Seq
	ids, _ := s.ActiveMemberIDsAfter(bg, chat, r.Seq)
	if slices.Contains(ids, late.UserID) || len(ids) != 2 {
		t.Fatalf("pre-join message would leak to the joiner: %v", ids)
	}
	r2, _ := s.SendMessage(bg, chat, us[0].UserID, us[0].DeviceID, store.NewUUID(), env())
	if ids, _ := s.ActiveMemberIDsAfter(bg, chat, r2.Seq); !slices.Contains(ids, late.UserID) || len(ids) != 3 {
		t.Fatalf("%v", ids)
	}
	// Racing sends and joins: for every committed message the target set equals members with joined_seq < seq.
	var wg sync.WaitGroup
	seqs := make(chan int64, 100)
	for i := 0; i < 20; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if r, err := s.SendMessage(bg, chat, us[0].UserID, us[0].DeviceID, store.NewUUID(), env()); err == nil {
				seqs <- r.Seq
			}
		}()
		go func() {
			defer wg.Done()
			u := storetest.Register(t, s)
			join(t, s, chat, us[0], u)
		}()
	}
	wg.Wait()
	close(seqs)
	for q := range seqs {
		ids, _ := s.ActiveMemberIDsAfter(bg, chat, q)
		rows, _ := s.Pool.Query(bg, `SELECT user_id FROM chat_members WHERE chat_id=$1 AND left_at IS NULL AND joined_seq >= $2`, chat, q)
		for rows.Next() {
			var u string
			_ = rows.Scan(&u)
			if slices.Contains(ids, u) {
				t.Fatalf("seq %d leaked to %s", q, u)
			}
		}
		rows.Close()
	}
}

func TestLeaveRevokesInvitesPromotesAndRejoinsAsMember(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 3) // us[0] admin, us[1], us[2] members (us[1] joined first)
	inv := newInvite(t, s, chat, us[0])
	promoted, err := s.Leave(bg, chat, us[0].UserID)
	if err != nil || promoted != us[1].UserID {
		t.Fatalf("promoted=%q err=%v", promoted, err)
	}
	if role(t, s, chat, us[1]) != "admin" {
		t.Fatal("longest-standing member not promoted")
	}
	// The leaver's invite is revoked ...
	c := storetest.Register(t, s)
	if _, err := s.JoinInvite(bg, inv, c.UserID, make([]byte, 32)); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("leaver's invite still usable: %v", err)
	}
	// ... and even if it were un-revoked, the creator must still be an active member.
	_, _ = s.Pool.Exec(bg, `UPDATE invites SET revoked_at=NULL`)
	if _, err := s.JoinInvite(bg, inv, c.UserID, make([]byte, 32)); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("invite of a departed creator usable: %v", err)
	}
	// Rejoining must not keep the stale admin role.
	inv2 := newInvite(t, s, chat, us[1])
	if _, err := s.JoinInvite(bg, inv2, us[0].UserID, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	if role(t, s, chat, us[0]) != "member" {
		t.Fatalf("rejoined with role %s", role(t, s, chat, us[0]))
	}
	// A direct chat admin leaving promotes nobody.
	d, _ := s.CreateChat(bg, "direct", us[0].UserID)
	if p, err := s.Leave(bg, d, us[0].UserID); err != nil || p != "" {
		t.Fatalf("%q %v", p, err)
	}
}

func TestRedeemedThenLeftCannotRejoinWithoutConsumingUse(t *testing.T) {
	s := storetest.New(t)
	a := storetest.Register(t, s)
	chat, _ := s.CreateChat(bg, "group", a.UserID)
	inv := newInvite(t, s, chat, a)
	_, _ = s.Pool.Exec(bg, `UPDATE invites SET max_uses=1`)
	c := storetest.Register(t, s)
	if _, err := s.JoinInvite(bg, inv, c.UserID, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Leave(bg, chat, c.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinInvite(bg, inv, c.UserID, make([]byte, 32)); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("rejoin without a free use: %v", err)
	}
	// With a free use it works and consumes it.
	_, _ = s.Pool.Exec(bg, `UPDATE invites SET max_uses=2`)
	if _, err := s.JoinInvite(bg, inv, c.UserID, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	if n := count(t, s, `SELECT uses FROM invites WHERE id=$1`, inv); n != 2 {
		t.Fatalf("uses=%d", n)
	}
}

func TestRemoveMember(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 3)
	admin, b, c := us[0], us[1], us[2]
	for i := 0; i < 4; i++ {
		_, _ = s.SendMessage(bg, chat, admin.UserID, admin.DeviceID, store.NewUUID(), env())
	}
	if err := s.RemoveMember(bg, chat, b.UserID, c.UserID); !errors.Is(err, store.ErrForbidden) {
		t.Fatalf("non-admin remove: %v", err)
	}
	if err := s.RemoveMember(bg, chat, admin.UserID, admin.UserID); !errors.Is(err, store.ErrForbidden) {
		t.Fatalf("self remove: %v", err)
	}
	if err := s.RemoveMember(bg, chat, admin.UserID, storetest.Register(t, s).UserID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("non-member target: %v", err)
	}
	d, _ := s.CreateChat(bg, "direct", admin.UserID)
	if err := s.RemoveMember(bg, d, admin.UserID, b.UserID); !errors.Is(err, store.ErrNotGroup) {
		t.Fatalf("direct: %v", err)
	}
	// B has an invite and a lagging cursor; removing B revokes the invite and B stops holding back purge.
	inv := newInvite(t, s, chat, admin)
	_, _ = s.Pool.Exec(bg, `UPDATE chat_members SET role='admin' WHERE chat_id=$1 AND user_id=$2`, chat, b.UserID)
	binv := newInvite(t, s, chat, b)
	_, _ = s.Pool.Exec(bg, `UPDATE chat_members SET role='member' WHERE chat_id=$1 AND user_id=$2`, chat, b.UserID)
	_, _, _ = s.SetCursors(bg, chat, admin.UserID, 4, 0)
	_, _, _ = s.SetCursors(bg, chat, c.UserID, 4, 0)
	_, _, _ = s.SetCursors(bg, chat, b.UserID, 1, 0)
	if err := s.RemoveMember(bg, chat, admin.UserID, b.UserID); err != nil {
		t.Fatal(err)
	}
	_ = inv
	if _, err := s.GetInvite(bg, binv); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("removed member's invite alive: %v", err)
	}
	if _, err := s.SendMessage(bg, chat, b.UserID, b.DeviceID, store.NewUUID(), env()); !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("send: %v", err)
	}
	if items, _, _ := s.Messages(bg, chat, b.UserID, 0); len(items) != 0 {
		t.Fatal("removed member can sync")
	}
	if ids, _ := s.ActiveMemberIDsAfter(bg, chat, 5); slices.Contains(ids, b.UserID) {
		t.Fatal("removed member still a fan-out target")
	}
	_, _ = s.Pool.Exec(bg, `UPDATE messages SET created_at=now()-interval '40 days'`)
	if r, _ := s.Purge(bg, time.Now(), 30); r.Messages != 4 {
		t.Fatalf("removed member's cursor blocks purge: purged %d", r.Messages)
	}
}

func TestConcurrentLeaveAndSend(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 3)
	var wg sync.WaitGroup
	var okSeqs sync.Map
	var okCount atomic.Int32
	start := make(chan struct{})
	for i := 0; i < 30; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			r, err := s.SendMessage(bg, chat, us[1].UserID, us[1].DeviceID, store.NewUUID(), env())
			if err == nil {
				okSeqs.Store(r.Seq, true)
				okCount.Add(1)
			} else if !errors.Is(err, store.ErrNotMember) {
				t.Errorf("unexpected: %v", err)
			}
		}()
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		<-start
		if _, err := s.Leave(bg, chat, us[1].UserID); err != nil {
			t.Error(err)
		}
	}()
	close(start)
	wg.Wait()
	// Accepted sends form a gap-free prefix 1..n and nothing is accepted after the leave.
	for q := int64(1); q <= int64(okCount.Load()); q++ {
		if _, ok := okSeqs.Load(q); !ok {
			t.Fatalf("gap at %d of %d", q, okCount.Load())
		}
	}
	if n := count(t, s, `SELECT last_seq FROM chats WHERE id=$1`, chat); int32(n) != okCount.Load() {
		t.Fatalf("last_seq=%d accepted=%d", n, okCount.Load())
	}
	if _, err := s.SendMessage(bg, chat, us[1].UserID, us[1].DeviceID, store.NewUUID(), env()); !errors.Is(err, store.ErrNotMember) {
		t.Fatal("send after leave accepted")
	}
}
