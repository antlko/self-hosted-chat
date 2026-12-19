package api_test

import (
	"os"
	"testing"

	"self-hosted-chat/internal/media"
)

// refEnv: chat (a, b) holds the blob; chat2 is created by b and c is added to it directly (c is NOT in chat).
func newRefEnv(t *testing.T) (m *mediaEnv, chat2, id string) {
	m = newMediaEnv(t, media.Options{})
	chat2 = m.do("POST", "/api/chats", map[string]any{"kind": "group"}, m.b.token).Body["chatId"].(string)
	if _, err := m.st.Pool.Exec(bg, `INSERT INTO chat_members(chat_id,user_id,role,joined_seq) SELECT $1,$2,'member',0`, chat2, m.c.userID); err != nil {
		t.Fatal(err)
	}
	id = newID()
	if r := m.seg(m.a.token, id, m.chat, 500, 0, randBytes(500)); r.Status != 200 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	return
}

func TestMediaRefAuthAndDownloadACL(t *testing.T) {
	m, chat2, id := newRefEnv(t)
	ref := func(token, blob, chat string) int {
		return m.req("POST", "/api/media/"+blob+"/ref?chat="+chat, nil, token, nil).Status
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.c.token, nil); g.Status != 404 {
		t.Fatalf("c before ref: %d", g.Status)
	}
	// a is not in chat2; c is not in chat (cannot read the blob); unknown blob; bad ids
	if s := ref(m.a.token, id, chat2); s != 404 {
		t.Fatalf("not a member of the target: %d", s)
	}
	if s := ref(m.c.token, id, chat2); s != 404 {
		t.Fatalf("not able to read the blob: %d", s)
	}
	if s := ref(m.b.token, newID(), chat2); s != 404 {
		t.Fatalf("unknown blob: %d", s)
	}
	if s := ref(m.b.token, id, "nope"); s != 404 {
		t.Fatalf("bad chat: %d", s)
	}
	if s := ref("", id, chat2); s != 401 {
		t.Fatalf("anon: %d", s)
	}
	// b is in both: allowed, idempotent; a ref to the blob's own chat is a no-op
	if s := ref(m.b.token, id, chat2); s != 204 {
		t.Fatalf("ref: %d", s)
	}
	if s := ref(m.b.token, id, chat2); s != 204 {
		t.Fatalf("second ref: %d", s)
	}
	if s := ref(m.b.token, id, m.chat); s != 204 {
		t.Fatalf("own chat: %d", s)
	}
	var n int
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media_refs`).Scan(&n)
	if n != 1 {
		t.Fatalf("refs: %d", n)
	}
	// c (member of chat2 only) can download now; the outsider still gets 404
	if g := m.req("GET", "/api/media/"+id, nil, m.c.token, nil); g.Status != 200 || len(g.Body) != 500 {
		t.Fatalf("c after ref: %d", g.Status)
	}
	// a second-hop ref: c (reads via chat2) may forward on to a chat of its own
	chat3 := m.do("POST", "/api/chats", map[string]any{"kind": "group"}, m.c.token).Body["chatId"].(string)
	if s := ref(m.c.token, id, chat3); s != 204 {
		t.Fatalf("second hop: %d", s)
	}
	// left member: 404
	if _, err := m.st.Pool.Exec(bg, `UPDATE chat_members SET left_at=now() WHERE chat_id=$1 AND user_id=$2`, chat2, m.c.userID); err != nil {
		t.Fatal(err)
	}
	// c still holds chat3, so remove that too and expect 404
	if _, err := m.st.Pool.Exec(bg, `UPDATE chat_members SET left_at=now() WHERE chat_id=$1 AND user_id=$2`, chat3, m.c.userID); err != nil {
		t.Fatal(err)
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.c.token, nil); g.Status != 404 {
		t.Fatalf("left member: %d", g.Status)
	}
	// only the creator removes a ref
	if s := m.req("DELETE", "/api/media/"+id+"/ref?chat="+chat2, nil, m.a.token, nil).Status; s != 404 {
		t.Fatalf("foreign ref delete: %d", s)
	}
	if s := m.req("DELETE", "/api/media/"+id+"/ref?chat="+chat2, nil, m.b.token, nil).Status; s != 204 {
		t.Fatalf("ref delete: %d", s)
	}
	// a delete of the blob by its uploader must not break chats that hold it by reference
	if s := m.req("POST", "/api/media/"+id+"/ref?chat="+chat2, nil, m.b.token, nil).Status; s != 204 {
		t.Fatal(s)
	}
	if s := m.req("DELETE", "/api/media/"+id+"?msg=deleted", nil, m.a.token, nil).Status; s != 204 {
		t.Fatalf("uploader delete: %d", s)
	}
	if _, err := os.Stat(m.blobPath(id)); err != nil {
		t.Fatal("referenced blob dropped by the uploader's delete")
	}
}

func TestMediaPurgeKeepsReferencedBlob(t *testing.T) {
	m, chat2, id := newRefEnv(t)
	if s := m.req("POST", "/api/media/"+id+"/ref?chat="+chat2, nil, m.b.token, nil).Status; s != 204 {
		t.Fatal(s)
	}
	ago := "now() - interval '60 days'"
	_, _ = m.st.Pool.Exec(bg, `UPDATE media SET created_at=`+ago+`, completed_at=`+ago+`, updated_at=`+ago+` WHERE id=$1`, id)
	exists := func() bool { _, err := os.Stat(m.blobPath(id)); return err == nil }
	// the ref is fresh (a forward made today): the old blob stays although nothing in its own chat references it
	if res, _ := m.svc.Maintain(bg, 30); res.Purged != 0 || !exists() {
		t.Fatalf("fresh ref ignored: %+v", res)
	}
	// own chat gone: still held by chat2
	_, _ = m.st.Pool.Exec(bg, `UPDATE media_refs SET created_at=`+ago)
	_, _ = m.st.Pool.Exec(bg, `UPDATE media SET chat_id=$2 WHERE id=$1`, id, newID()) // own chat no longer exists
	_, _ = m.st.Pool.Exec(bg, `INSERT INTO messages(chat_id,seq,sender_device_id,client_msg_id,envelope,created_at) VALUES($1,1,$2,$3,'\x01',now() - interval '60 days' + interval '1 minute')`, chat2, m.b.DeviceID, newID())
	if res, _ := m.svc.Maintain(bg, 30); res.Purged != 0 || !exists() {
		t.Fatalf("blob held by a message of the ref chat purged: %+v", res)
	}
	// that message is gone: nothing holds the blob any more
	_, _ = m.st.Pool.Exec(bg, `DELETE FROM messages WHERE chat_id=$1`, chat2)
	if res, _ := m.svc.Maintain(bg, 30); res.Purged != 1 || exists() {
		t.Fatalf("unreferenced blob kept: %+v", res)
	}
}
