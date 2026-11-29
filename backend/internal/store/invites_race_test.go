package store_test

import (
	"crypto/rand"
	"errors"
	"testing"
	"time"

	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

// A CreateInvite racing with a leave must not leave a live invite behind: while the leave transaction holds the chat row, the create
// waits (condition: Postgres reports a lock wait), then sees left_at and is refused. Deterministic: the leave is held open by the test.
func TestCreateInviteWaitsForConcurrentLeave(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	member := us[1].UserID

	lt, err := s.Pool.Begin(bg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = lt.Rollback(bg) }()
	if _, err := lt.Exec(bg, `SELECT 1 FROM chats WHERE id=$1 FOR UPDATE`, chat); err != nil { // what leaveTx does first
		t.Fatal(err)
	}
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	done := make(chan error, 1)
	go func() { done <- s.CreateInvite(bg, id, chat, member, time.Hour) }()

	deadline := time.Now().Add(10 * time.Second)
	for count(t, s, `SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%FROM chats WHERE id=$1 FOR SHARE%'`) == 0 {
		select {
		case err := <-done:
			t.Fatalf("CreateInvite did not wait for the leave: %v", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("CreateInvite never reached the lock wait")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := lt.Exec(bg, `UPDATE chat_members SET left_at=now() WHERE chat_id=$1 AND user_id=$2`, chat, member); err != nil {
		t.Fatal(err)
	}
	if err := lt.Commit(bg); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("want ErrNotMember after the leave committed, got %v", err)
	}
	if n := count(t, s, `SELECT count(*) FROM invites WHERE created_by=$1`, member); n != 0 {
		t.Fatalf("stale invite inserted: %d", n)
	}
}
