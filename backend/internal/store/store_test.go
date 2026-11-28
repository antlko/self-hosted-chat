package store_test

import (
	"context"
	"crypto/rand"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

var bg = context.Background()

func env() []byte { b := make([]byte, 100); b[0] = 1; _, _ = rand.Read(b[1:]); return b }

// group creates a group chat owned by the first user; the rest join through invites.
func group(t *testing.T, s *store.Store, n int) (string, []*storetest.User) {
	t.Helper()
	us := make([]*storetest.User, n)
	for i := range us {
		us[i] = storetest.Register(t, s)
	}
	chat, err := s.CreateChat(bg, "group", us[0].UserID)
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range us[1:] {
		join(t, s, chat, us[0], u)
	}
	return chat, us
}

func join(t *testing.T, s *store.Store, chat string, inviter, joiner *storetest.User) {
	t.Helper()
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	if err := s.CreateInvite(bg, id, chat, inviter.UserID, time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinInvite(bg, id, joiner.UserID, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
}

func count(t *testing.T, s *store.Store, q string, args ...any) int {
	t.Helper()
	var n int
	if err := s.Pool.QueryRow(bg, q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestSendIdempotentUnderConcurrency(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	mid := store.NewUUID()
	e := env()
	var wg sync.WaitGroup
	seqs := make([]int64, 100)
	dups := atomic.Int32{}
	for i := range seqs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, err := s.SendMessage(bg, chat, us[0].UserID, us[0].DeviceID, mid, e)
			if err != nil {
				t.Error(err)
				return
			}
			seqs[i] = r.Seq
			if r.Dup {
				dups.Add(1)
			}
		}()
	}
	wg.Wait()
	for _, q := range seqs {
		if q != seqs[0] || q != 1 {
			t.Fatalf("seqs differ: %v", seqs)
		}
	}
	if n := count(t, s, `SELECT count(*) FROM messages`); n != 1 {
		t.Fatalf("rows=%d", n)
	}
	if n := count(t, s, `SELECT last_seq FROM chats WHERE id=$1`, chat); n != 1 {
		t.Fatalf("last_seq=%d (rolled-back duplicates must not consume seqs)", n)
	}
	if dups.Load() != 99 {
		t.Fatalf("dups=%d", dups.Load())
	}
	// Same client id in a different chat is a conflict, not a second row.
	other, _ := s.CreateChat(bg, "group", us[0].UserID)
	if _, err := s.SendMessage(bg, other, us[0].UserID, us[0].DeviceID, mid, e); !errors.Is(err, store.ErrConflict) {
		t.Fatalf("want conflict, got %v", err)
	}
}

func TestParallelSendersGapFree(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 8)
	const per = 40
	var wg sync.WaitGroup
	var mu sync.Mutex
	got := map[int64]bool{}
	for _, u := range us {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var last int64
			for i := 0; i < per; i++ {
				r, err := s.SendMessage(bg, chat, u.UserID, u.DeviceID, store.NewUUID(), env())
				if err != nil {
					t.Error(err)
					return
				}
				if r.Seq <= last {
					t.Errorf("seq regressed for one sender: %d after %d", r.Seq, last)
				}
				last = r.Seq
				mu.Lock()
				if got[r.Seq] {
					t.Errorf("seq %d assigned twice", r.Seq)
				}
				got[r.Seq] = true
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	total := int64(len(us) * per)
	for q := int64(1); q <= total; q++ {
		if !got[q] {
			t.Fatalf("gap at seq %d", q)
		}
	}
	if n := count(t, s, `SELECT last_seq FROM chats WHERE id=$1`, chat); int64(n) != total {
		t.Fatalf("last_seq=%d", n)
	}
}

func TestNonMemberDenied(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	out := storetest.Register(t, s)
	if _, err := s.SendMessage(bg, chat, out.UserID, out.DeviceID, store.NewUUID(), env()); !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("send: %v", err)
	}
	if _, err := s.SendMessage(bg, chat, us[1].UserID, us[1].DeviceID, store.NewUUID(), env()); err != nil {
		t.Fatal(err)
	}
	if items, _, _ := s.Messages(bg, chat, out.UserID, 0); len(items) != 0 {
		t.Fatal("non-member read messages")
	}
	if _, _, err := s.SetCursors(bg, chat, out.UserID, 1, 0); !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("cursor: %v", err)
	}
	if _, _, err := s.AddDM(bg, chat, out.UserID, out.DeviceID, us[0].DeviceID, []byte("x")); !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("dm from non-member: %v", err)
	}
	if _, _, err := s.AddDM(bg, chat, us[0].UserID, us[0].DeviceID, out.DeviceID, []byte("x")); !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("dm to non-member: %v", err)
	}
	if cs, _ := s.ChatStates(bg, out.UserID); len(cs) != 0 {
		t.Fatal("non-member sees chat state")
	}
	// After leaving, access stops.
	if _, err := s.Leave(bg, chat, us[1].UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SendMessage(bg, chat, us[1].UserID, us[1].DeviceID, store.NewUUID(), env()); !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("send after leave: %v", err)
	}
	if items, _, _ := s.Messages(bg, chat, us[1].UserID, 0); len(items) != 0 {
		t.Fatal("left member reads")
	}
}

func TestSyncPaging(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	const total = 1234
	if _, err := s.Pool.Exec(bg, `INSERT INTO messages(chat_id,seq,sender_device_id,client_msg_id,envelope)
		SELECT $1, g, $2, gen_random_uuid(), '\x01'::bytea FROM generate_series(1,$3) g`, chat, us[0].DeviceID, total); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(bg, `UPDATE chats SET last_seq=$2 WHERE id=$1`, chat, total); err != nil {
		t.Fatal(err)
	}
	var seen []int64
	after := int64(0)
	pages := 0
	for {
		items, more, err := s.Messages(bg, chat, us[1].UserID, after)
		if err != nil {
			t.Fatal(err)
		}
		pages++
		for _, m := range items {
			seen = append(seen, m.Seq)
		}
		if len(items) > store.PageSize {
			t.Fatalf("page of %d", len(items))
		}
		if !more {
			break
		}
		after = items[len(items)-1].Seq
	}
	if len(seen) != total || pages != 3 {
		t.Fatalf("seen=%d pages=%d", len(seen), pages)
	}
	for i, q := range seen {
		if q != int64(i+1) {
			t.Fatalf("order/dup at %d: %d", i, q)
		}
	}
	// A later joiner only gets seq > joined_seq.
	late := storetest.Register(t, s)
	join(t, s, chat, us[0], late)
	if _, err := s.SendMessage(bg, chat, us[0].UserID, us[0].DeviceID, store.NewUUID(), env()); err != nil {
		t.Fatal(err)
	}
	items, more, _ := s.Messages(bg, chat, late.UserID, 0)
	if len(items) != 1 || items[0].Seq != total+1 || more {
		t.Fatalf("late joiner got %d items first=%v", len(items), items)
	}
}

func TestCursorsMonotonicAndBounded(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	for i := 0; i < 5; i++ {
		if _, err := s.SendMessage(bg, chat, us[0].UserID, us[0].DeviceID, store.NewUUID(), env()); err != nil {
			t.Fatal(err)
		}
	}
	b := us[1].UserID
	cur, ch, err := s.SetCursors(bg, chat, b, 3, 0)
	if err != nil || !ch || cur.Delivered != 3 {
		t.Fatalf("%v %v %v", cur, ch, err)
	}
	cur, ch, _ = s.SetCursors(bg, chat, b, 2, 0) // regress attempt
	if ch || cur.Delivered != 3 {
		t.Fatalf("regressed: %v %v", cur, ch)
	}
	cur, ch, _ = s.SetCursors(bg, chat, b, 0, 4) // read implies delivered
	if !ch || cur.Read != 4 || cur.Delivered != 4 {
		t.Fatalf("%v", cur)
	}
	if _, _, err := s.SetCursors(bg, chat, b, 6, 0); !errors.Is(err, store.ErrCursor) {
		t.Fatalf("delivered>last_seq: %v", err)
	}
	if _, _, err := s.SetCursors(bg, chat, b, 0, 6); !errors.Is(err, store.ErrCursor) {
		t.Fatalf("read>last_seq: %v", err)
	}
	cur, _, _ = s.SetCursors(bg, chat, b, 5, 5)
	if cur.Delivered != 5 || cur.Read != 5 {
		t.Fatalf("%v", cur)
	}
}

func TestInviteSingleUseRaceAndExpiry(t *testing.T) {
	s := storetest.New(t)
	a := storetest.Register(t, s)
	chat, _ := s.CreateChat(bg, "group", a.UserID)
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	// Single-use via max_uses (a group invite normally allows 50; force 1 to test the use counter).
	if err := s.CreateInvite(bg, id, chat, a.UserID, time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(bg, `UPDATE invites SET max_uses=1`); err != nil {
		t.Fatal(err)
	}
	us := []*storetest.User{storetest.Register(t, s), storetest.Register(t, s), storetest.Register(t, s), storetest.Register(t, s)}
	var wg sync.WaitGroup
	var ok atomic.Int32
	for _, u := range us {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.JoinInvite(bg, id, u.UserID, make([]byte, 32)); err == nil {
				ok.Add(1)
			} else if !errors.Is(err, store.ErrInviteInvalid) {
				t.Errorf("unexpected: %v", err)
			}
		}()
	}
	wg.Wait()
	if ok.Load() != 1 {
		t.Fatalf("winners=%d", ok.Load())
	}
	if n := count(t, s, `SELECT count(*) FROM chat_members WHERE chat_id=$1`, chat); n != 2 {
		t.Fatalf("members=%d", n)
	}
	// Direct chats hold two people.
	dchat, _ := s.CreateChat(bg, "direct", a.UserID)
	did := make([]byte, 16)
	_, _ = rand.Read(did)
	_ = s.CreateInvite(bg, did, dchat, a.UserID, time.Hour)
	r1 := make(chan error, 2)
	for _, u := range us[:2] {
		go func() { _, err := s.JoinInvite(bg, did, u.UserID, make([]byte, 32)); r1 <- err }()
	}
	e1, e2 := <-r1, <-r1
	if (e1 == nil) == (e2 == nil) {
		t.Fatalf("direct race: %v %v", e1, e2)
	}
	// Expiry and revocation (with a user who is not already a member).
	fresh := storetest.Register(t, s)
	eid := make([]byte, 16)
	_, _ = rand.Read(eid)
	_ = s.CreateInvite(bg, eid, chat, a.UserID, time.Hour)
	_, _ = s.Pool.Exec(bg, `UPDATE invites SET expires_at=now()-interval '1 second' WHERE id=$1`, eid)
	if _, err := s.JoinInvite(bg, eid, fresh.UserID, make([]byte, 32)); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("expired: %v", err)
	}
	rid := make([]byte, 16)
	_, _ = rand.Read(rid)
	_ = s.CreateInvite(bg, rid, chat, a.UserID, time.Hour)
	if err := s.RevokeInvite(bg, rid, a.UserID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinInvite(bg, rid, fresh.UserID, make([]byte, 32)); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("revoked: %v", err)
	}
	if _, err := s.GetInvite(bg, rid); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("get revoked: %v", err)
	}
}

func TestRegistrationInviteRaceSingleUse(t *testing.T) {
	s := storetest.New(t)
	admin := storetest.Register(t, s)
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	if err := s.CreateRegistrationInvite(bg, id, admin.UserID, time.Hour, 1); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var ok atomic.Int32
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ident := storetest.NewIdentity()
			_, err := s.RegisterUser(bg, store.RegisterParams{DeviceID: ident.DeviceID, IdentityPub: ident.IKPub, SPK: ident.SPK(1), SessionHash: sha(ident.DeviceID), InviteID: id})
			if err == nil {
				ok.Add(1)
			} else if !errors.Is(err, store.ErrInviteInvalid) {
				t.Errorf("unexpected %v", err)
			}
		}()
	}
	wg.Wait()
	if ok.Load() != 1 {
		t.Fatalf("winners=%d", ok.Load())
	}
	// Failed registrations must not leave orphan users behind (admin + 1 winner).
	if n := count(t, s, `SELECT count(*) FROM users`); n != 2 {
		t.Fatalf("users=%d", n)
	}
}

func sha(s string) []byte { b := make([]byte, 32); copy(b, s); return b }

func TestDeviceMessagesOrderAndAck(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	var ids []int64
	for i := 0; i < 5; i++ {
		id, to, err := s.AddDM(bg, chat, us[0].UserID, us[0].DeviceID, us[1].DeviceID, []byte{byte(i)})
		if err != nil || to != us[1].UserID {
			t.Fatal(err, to)
		}
		ids = append(ids, id)
	}
	p, _ := s.PendingDMs(bg, us[1].DeviceID, 100)
	if len(p) != 5 {
		t.Fatalf("pending=%d", len(p))
	}
	for i, d := range p {
		if d.ID != ids[i] || d.Payload[0] != byte(i) || d.From != us[0].DeviceID {
			t.Fatalf("order/content broken at %d", i)
		}
	}
	// Another device cannot ack them.
	_ = s.AckDMs(bg, us[0].DeviceID, ids)
	if p, _ := s.PendingDMs(bg, us[1].DeviceID, 100); len(p) != 5 {
		t.Fatal("foreign ack deleted rows")
	}
	_ = s.AckDMs(bg, us[1].DeviceID, ids[:3])
	if p, _ := s.PendingDMs(bg, us[1].DeviceID, 100); len(p) != 2 || p[0].ID != ids[3] {
		t.Fatalf("ack failed: %v", p)
	}
}

func TestPurgeHonoursDeliveredAndAge(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	for i := 0; i < 10; i++ {
		if _, err := s.SendMessage(bg, chat, us[0].UserID, us[0].DeviceID, store.NewUUID(), env()); err != nil {
			t.Fatal(err)
		}
	}
	// Messages 1-8 are old (40 d), 9-10 are fresh.
	if _, err := s.Pool.Exec(bg, `UPDATE messages SET created_at=now()-interval '40 days' WHERE seq<=8`); err != nil {
		t.Fatal(err)
	}
	_, _, _ = s.SetCursors(bg, chat, us[0].UserID, 10, 0)
	_, _, _ = s.SetCursors(bg, chat, us[1].UserID, 5, 0) // B lags
	r, err := s.Purge(bg, time.Now(), 30)
	if err != nil || r.Messages != 5 {
		t.Fatalf("purged=%d err=%v", r.Messages, err)
	}
	if n := count(t, s, `SELECT min(seq) FROM messages`); n != 6 {
		t.Fatalf("min seq=%d (undelivered must remain)", n)
	}
	_, _, _ = s.SetCursors(bg, chat, us[1].UserID, 10, 0)
	r, _ = s.Purge(bg, time.Now(), 30)
	if r.Messages != 3 { // 6..8 are old+delivered; 9,10 are delivered but young
		t.Fatalf("purged=%d", r.Messages)
	}
	if n := count(t, s, `SELECT count(*) FROM messages`); n != 2 {
		t.Fatalf("left=%d", n)
	}
	// A member who left no longer holds messages back; an undelivered message is never deleted.
	_, _ = s.SendMessage(bg, chat, us[0].UserID, us[0].DeviceID, store.NewUUID(), env()) // seq 11, undelivered
	_, _ = s.Pool.Exec(bg, `UPDATE messages SET created_at=now()-interval '90 days'`)
	r, _ = s.Purge(bg, time.Now(), 30)
	if r.Messages != 2 {
		t.Fatalf("purged=%d", r.Messages)
	}
	if n := count(t, s, `SELECT min(seq) FROM messages`); n != 11 {
		t.Fatalf("undelivered message was purged, min=%d", n)
	}
}
