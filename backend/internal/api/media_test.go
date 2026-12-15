package api_test

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/media"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
)

type mediaEnv struct {
	*env
	svc        *media.Service
	dir        string
	a, b, c    acct // a, b members of chat; c outsider
	chat       string
	now        func() time.Time
	nowOffset  *time.Duration
	nowOffsetM sync.Mutex
}

func newMediaEnv(t *testing.T, o media.Options) *mediaEnv {
	m := &mediaEnv{dir: t.TempDir(), nowOffset: new(time.Duration)}
	m.now = func() time.Time {
		m.nowOffsetM.Lock()
		defer m.nowOffsetM.Unlock()
		return time.Now().Add(*m.nowOffset)
	}
	m.env = newEnv(t, withSetup, func(c *api.Config) {
		o.Pool, o.DataDir, o.Now = c.Store.Pool, m.dir, m.now
		var err error
		if m.svc, err = media.New(o); err != nil {
			t.Fatal(err)
		}
		c.Media = m.svc
	})
	m.a = m.admin()
	chat := m.do("POST", "/api/chats", map[string]any{"kind": "group"}, m.a.token)
	m.chat = chat.Body["chatId"].(string)
	inv := newInviteID()
	if r := m.do("POST", "/api/invites", map[string]any{"id": inv, "chatId": m.chat}, m.a.token); r.Status != 201 {
		t.Fatalf("%v", r)
	}
	invb, _ := b64.DecodeString(inv)
	var r resp
	m.b, r = m.register(map[string]any{"inviteId": store.B64(invb)})
	if r.Status != 201 {
		t.Fatalf("%v", r)
	}
	proof := make([]byte, 32)
	_, _ = rand.Read(proof)
	if j := m.do("POST", "/api/invites/"+inv+"/join", map[string]any{"proof": store.B64(proof)}, m.b.token); j.Status != 200 {
		t.Fatalf("%v", j)
	}
	m.c, _ = m.registerViaInvite(m.a)
	return m
}

type mresp struct {
	Status int
	Body   []byte
	Header http.Header
}

func (m *mediaEnv) req(method, path string, body []byte, token string, hdr map[string]string) mresp {
	m.t.Helper()
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, _ := http.NewRequest(method, m.srv.URL+path, rd)
	req.Header.Set("Origin", m.srv.URL)
	if token != "" {
		req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: token})
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		m.t.Fatal(err)
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(r.Body)
	return mresp{r.StatusCode, b, r.Header}
}

func (r mresp) json() map[string]any {
	var o map[string]any
	_ = json.Unmarshal(r.Body, &o)
	return o
}

func (m *mediaEnv) seg(token, id, chat string, total, off int, data []byte) mresp {
	return m.req("POST", fmt.Sprintf("/api/media?id=%s&chat=%s&total=%d&offset=%d", id, chat, total, off), data, token, nil)
}

func newID() string { return store.NewUUID() }

func randBytes(n int) []byte { b := make([]byte, n); _, _ = rand.Read(b); return b }

func (m *mediaEnv) blobPath(id string) string {
	h := strings.ReplaceAll(id, "-", "")
	return filepath.Join(m.dir, "media", h[:2], h[2:4], id)
}

func TestMediaUploadDownloadRangeAndHeaders(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	data := randBytes(300_000)
	id := newID()
	// three segments
	for _, s := range [][2]int{{0, 100_000}, {100_000, 200_000}, {200_000, 300_000}} {
		r := m.seg(m.a.token, id, m.chat, len(data), s[0], data[s[0]:s[1]])
		if r.Status != 200 {
			t.Fatalf("segment %v: %d %s", s, r.Status, r.Body)
		}
		if s[1] < 300_000 {
			if _, err := os.Stat(m.blobPath(id)); err == nil {
				t.Fatal("blob visible before the last segment (not atomic)")
			}
			if g := m.req("GET", "/api/media/"+id, nil, m.a.token, nil); g.Status != 404 {
				t.Fatalf("incomplete download: %d", g.Status)
			}
		}
	}
	if _, err := os.Stat(m.blobPath(id)); err != nil {
		t.Fatalf("final path layout ab/cd/<id>: %v", err)
	}
	if left, _ := filepath.Glob(filepath.Join(m.dir, "media", "tmp", "*")); len(left) != 0 {
		t.Fatalf("temp files left: %v", left)
	}
	// Member b downloads, byte-identical, with the right headers.
	g := m.req("GET", "/api/media/"+id, nil, m.b.token, nil)
	if g.Status != 200 || !bytes.Equal(g.Body, data) {
		t.Fatalf("download %d len %d", g.Status, len(g.Body))
	}
	if cc := g.Header.Get("Cache-Control"); cc != "private, no-store" {
		t.Fatalf("cache-control %q", cc)
	}
	if g.Header.Get("Accept-Ranges") != "bytes" || g.Header.Get("Content-Type") != "application/octet-stream" || g.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("headers: %v", g.Header)
	}
	// Range
	rg := m.req("GET", "/api/media/"+id, nil, m.b.token, map[string]string{"Range": "bytes=1000-1999"})
	if rg.Status != 206 || !bytes.Equal(rg.Body, data[1000:2000]) || rg.Header.Get("Content-Range") != "bytes 1000-1999/300000" {
		t.Fatalf("range: %d %q", rg.Status, rg.Header.Get("Content-Range"))
	}
	sf := m.req("GET", "/api/media/"+id, nil, m.b.token, map[string]string{"Range": "bytes=-500"})
	if sf.Status != 206 || !bytes.Equal(sf.Body, data[299_500:]) {
		t.Fatalf("suffix range: %d", sf.Status)
	}
	if bad := m.req("GET", "/api/media/"+id, nil, m.b.token, map[string]string{"Range": "bytes=999999-"}); bad.Status != 416 {
		t.Fatalf("unsatisfiable range: %d", bad.Status)
	}
	if h := m.req("HEAD", "/api/media/"+id, nil, m.b.token, nil); h.Status != 200 || h.Header.Get("Content-Length") != "300000" {
		t.Fatalf("head: %d %v", h.Status, h.Header)
	}
	// Idempotent retry of the last segment after a lost response.
	if r := m.seg(m.a.token, id, m.chat, len(data), 200_000, data[200_000:]); r.Status != 200 || r.json()["complete"] != true {
		t.Fatalf("idempotent retry: %d %s", r.Status, r.Body)
	}
	if sha256.Sum256(data) != sha256.Sum256(g.Body) {
		t.Fatal("hash")
	}
}

func TestMediaAuthz(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	data := randBytes(1000)
	id := newID()
	if r := m.seg("", id, m.chat, 1000, 0, data); r.Status != 401 {
		t.Fatalf("anon upload: %d", r.Status)
	}
	if r := m.seg(m.c.token, id, m.chat, 1000, 0, data); r.Status != 404 {
		t.Fatalf("outsider upload: %d", r.Status)
	}
	// no Origin on a state-changing request
	req, _ := http.NewRequest("POST", m.srv.URL+fmt.Sprintf("/api/media?id=%s&chat=%s&total=1000&offset=0", id, m.chat), bytes.NewReader(data))
	req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: m.a.token})
	if r, _ := http.DefaultClient.Do(req); r.StatusCode != 403 {
		t.Fatalf("no origin: %d", r.StatusCode)
	}
	if r := m.seg(m.a.token, id, m.chat, 1000, 0, data); r.Status != 200 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	for name, tok := range map[string]string{"anon": "", "outsider": m.c.token} {
		if g := m.req("GET", "/api/media/"+id, nil, tok, nil); g.Status != 401 && g.Status != 404 {
			t.Fatalf("%s download: %d", name, g.Status)
		}
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.c.token, nil); g.Status != 404 {
		t.Fatalf("outsider must get 404 (no existence leak): %d", g.Status)
	}
	// Another uploader cannot continue/hijack the id, nor read its state, nor delete it.
	if r := m.seg(m.b.token, id, m.chat, 1000, 0, data); r.Status != 409 {
		t.Fatalf("hijack: %d", r.Status)
	}
	if r := m.req("GET", "/api/media/"+id+"/state", nil, m.b.token, nil); r.Status != 404 {
		t.Fatalf("state by non-uploader: %d", r.Status)
	}
	if r := m.req("DELETE", "/api/media/"+id, nil, m.b.token, nil); r.Status != 404 {
		t.Fatalf("delete by non-uploader: %d", r.Status)
	}
	// A member who left can no longer download.
	if r := m.do("DELETE", "/api/chats/"+m.chat+"/members/me", nil, m.b.token); r.Status != 204 {
		t.Fatalf("leave: %v", r)
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.b.token, nil); g.Status != 404 {
		t.Fatalf("left member download: %d", g.Status)
	}
	if g := m.req("GET", "/api/media/not-a-uuid", nil, m.a.token, nil); g.Status != 404 {
		t.Fatalf("bad id: %d", g.Status)
	}
	if r := m.req("DELETE", "/api/media/"+id, nil, m.a.token, nil); r.Status != 204 {
		t.Fatalf("delete: %d", r.Status)
	}
	if _, err := os.Stat(m.blobPath(id)); err == nil {
		t.Fatal("file not removed")
	}
}

func TestMediaResumeAndPartialSegmentRollback(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	data := randBytes(50_000)
	id := newID()
	if r := m.seg(m.a.token, id, m.chat, 50_000, 0, data[:20_000]); r.Status != 200 {
		t.Fatal(r.Status)
	}
	// Wrong offset: 409 carrying the resume point.
	r := m.seg(m.a.token, id, m.chat, 50_000, 30_000, data[30_000:40_000])
	if r.Status != 409 || r.json()["received"] != float64(20_000) {
		t.Fatalf("wrong offset: %d %s", r.Status, r.Body)
	}
	// A segment cut short by the network (Content-Length larger than the body) must not be committed.
	req, _ := http.NewRequest("POST", m.srv.URL+fmt.Sprintf("/api/media?id=%s&chat=%s&total=50000&offset=20000", id, m.chat), io.MultiReader(bytes.NewReader(data[20_000:25_000]), errReader{}))
	req.ContentLength = 10_000
	req.Header.Set("Origin", m.srv.URL)
	req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: m.a.token})
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
	}
	time.Sleep(200 * time.Millisecond)
	st := m.req("GET", "/api/media/"+id+"/state", nil, m.a.token, nil).json()
	if st["received"] != float64(20_000) || st["complete"] != false || st["total"] != float64(50_000) {
		t.Fatalf("state after cut segment: %v", st)
	}
	if r := m.seg(m.a.token, id, m.chat, 50_000, 20_000, data[20_000:]); r.Status != 200 || r.json()["complete"] != true {
		t.Fatalf("resume: %d %s", r.Status, r.Body)
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.b.token, nil); !bytes.Equal(g.Body, data) {
		t.Fatal("resumed upload differs")
	}
}

type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

func TestMediaConcurrentSegmentsExactlyOneWins(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	data := randBytes(40_000)
	id := newID()
	if r := m.seg(m.a.token, id, m.chat, 40_000, 0, data[:10_000]); r.Status != 200 {
		t.Fatal(r.Status)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	codes := map[int]int{}
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := m.seg(m.a.token, id, m.chat, 40_000, 10_000, data[10_000:20_000])
			mu.Lock()
			codes[r.Status]++
			mu.Unlock()
		}()
	}
	wg.Wait()
	if codes[200] != 1 || codes[409] != 7 {
		t.Fatalf("codes: %v", codes)
	}
	if r := m.seg(m.a.token, id, m.chat, 40_000, 20_000, data[20_000:]); r.Status != 200 {
		t.Fatal(r.Status)
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.a.token, nil); !bytes.Equal(g.Body, data) {
		t.Fatal("corrupted by concurrent segments")
	}
}

func TestMediaLimitsQuotaAndRate(t *testing.T) {
	// cap 1 MiB plaintext, quota 3 MiB
	m := newMediaEnv(t, media.Options{MaxUploadBytes: 1 << 20, QuotaBytes: 3 << 20, Starts: ratelimit.New(20, time.Minute, 6)})
	small := randBytes(1000)
	if r := m.seg(m.a.token, newID(), m.chat, 2<<20, 0, small); r.Status != 413 || r.json()["error"] != "too_large" {
		t.Fatalf("over the cap: %d %s", r.Status, r.Body)
	}
	if r := m.req("POST", fmt.Sprintf("/api/media?id=%s&chat=%s&total=1000&offset=0", newID(), m.chat), nil, m.a.token, nil); r.Status != 400 {
		t.Fatalf("no body: %d", r.Status)
	}
	big := 1 << 20 // total declared 1 MiB each (reserved immediately)
	ids := []string{newID(), newID(), newID()}
	for _, id := range ids {
		if r := m.seg(m.a.token, id, m.chat, big, 0, small); r.Status != 200 {
			t.Fatalf("reserve: %d %s", r.Status, r.Body)
		}
	}
	if r := m.seg(m.a.token, newID(), m.chat, big, 0, small); r.Status != 413 || r.json()["error"] != "quota_exceeded" {
		t.Fatalf("quota: %d %s", r.Status, r.Body)
	}
	// Another user has an independent quota; deleting frees ours.
	if r := m.seg(m.b.token, newID(), m.chat, big, 0, small); r.Status != 200 {
		t.Fatalf("other user quota: %d", r.Status)
	}
	if r := m.req("DELETE", "/api/media/"+ids[0], nil, m.a.token, nil); r.Status != 204 {
		t.Fatal(r.Status)
	}
	if r := m.seg(m.a.token, newID(), m.chat, big, 0, small); r.Status != 200 {
		t.Fatalf("after delete: %d %s", r.Status, r.Body)
	}
	// Upload start rate limit (burst 6 per user): a has started 4 so far.
	got429 := false
	for i := 0; i < 5; i++ {
		if r := m.seg(m.a.token, newID(), m.chat, 10, 0, small[:10]); r.Status == 429 {
			got429 = true
		}
	}
	if !got429 {
		t.Fatal("no upload rate limit")
	}
}

func TestMediaMaintenancePurgeAndOrphans(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	up := func(n int) string {
		id := newID()
		if r := m.seg(m.a.token, id, m.chat, n, 0, randBytes(n)); r.Status != 200 {
			t.Fatalf("%d %s", r.Status, r.Body)
		}
		return id
	}
	old, kept, fresh := up(500), up(500), up(500)
	// An incomplete upload.
	stale := newID()
	if r := m.seg(m.a.token, stale, m.chat, 1000, 0, randBytes(500)); r.Status != 200 {
		t.Fatal(r.Status)
	}
	// Backdate: old+kept+stale are 40 days old; a message created one minute after them still exists.
	ago := "now() - interval '40 days'"
	for _, id := range []string{old, kept, stale} {
		if _, err := m.st.Pool.Exec(bg, `UPDATE media SET created_at=`+ago+`, completed_at=CASE WHEN complete THEN `+ago+` END, updated_at=`+ago+` WHERE id=$1`, id); err != nil {
			t.Fatal(err)
		}
	}
	_, err := m.st.Pool.Exec(bg, `INSERT INTO messages(chat_id,seq,sender_device_id,client_msg_id,envelope,created_at) VALUES($1,1,$2,$3,'\x01',now() - interval '40 days' + interval '1 minute')`, m.chat, m.a.DeviceID, newID())
	if err != nil {
		t.Fatal(err)
	}
	res, err := m.svc.Maintain(bg, 30)
	if err != nil {
		t.Fatal(err)
	}
	_ = res
	exists := func(id string) bool { _, err := os.Stat(m.blobPath(id)); return err == nil }
	var n int
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media WHERE id=$1`, stale).Scan(&n)
	if n != 0 {
		t.Fatal("stale incomplete upload row survived")
	}
	if left, _ := filepath.Glob(filepath.Join(m.dir, "media", "tmp", stale+"*")); len(left) != 0 {
		t.Fatal("stale temp file survived")
	}
	if !exists(fresh) {
		t.Fatal("fresh blob removed")
	}
	// Both old and kept sit within 24 h before the surviving message -> referenced -> kept (undelivered/retained message).
	if !exists(old) || !exists(kept) {
		t.Fatal("blob referenced by a surviving message was purged")
	}
	// Now the message is purged (as the retention job would): both blobs are unreferenced and go.
	if _, err := m.st.Pool.Exec(bg, `DELETE FROM messages WHERE chat_id=$1`, m.chat); err != nil {
		t.Fatal(err)
	}
	res, err = m.svc.Maintain(bg, 30)
	if err != nil || res.Purged != 2 {
		t.Fatalf("purge: %+v %v", res, err)
	}
	if exists(old) || exists(kept) || !exists(fresh) {
		t.Fatal("purge result wrong")
	}
	if g := m.req("GET", "/api/media/"+old, nil, m.a.token, nil); g.Status != 404 {
		t.Fatalf("purged blob still served: %d", g.Status)
	}
	// Chat deleted (retention removes empty chats): its blobs go regardless of age.
	if _, err := m.st.Pool.Exec(bg, `DELETE FROM chats WHERE id=$1`, m.chat); err != nil {
		t.Fatal(err)
	}
	if res, err = m.svc.Maintain(bg, 30); err != nil || res.Purged != 1 || exists(fresh) {
		t.Fatalf("chat gone: %+v %v", res, err)
	}
	var left int
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media`).Scan(&left)
	if left != 0 {
		t.Fatalf("rows left: %d", left)
	}
}

func TestMediaSlowBodyIsCutOff(t *testing.T) {
	m := newMediaEnv(t, media.Options{SegmentIdle: 300 * time.Millisecond})
	id := newID()
	u, _ := url.Parse(m.srv.URL)
	c, err := net.Dial("tcp", u.Host)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	fmt.Fprintf(c, "POST /api/media?id=%s&chat=%s&total=100000&offset=0 HTTP/1.1\r\nHost: %s\r\nOrigin: %s\r\nCookie: %s=%s\r\nContent-Length: 100000\r\n\r\n", id, m.chat, u.Host, m.srv.URL, auth.CookieName, m.a.token)
	_, _ = c.Write(make([]byte, 10)) // then stall
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	buf := make([]byte, 512)
	n, _ := c.Read(buf)
	if !strings.Contains(string(buf[:n]), "408") {
		t.Fatalf("slow body not cut off: %q", buf[:n])
	}
	st := m.req("GET", "/api/media/"+id+"/state", nil, m.a.token, nil).json()
	if st["received"] != float64(0) {
		t.Fatalf("partial slow data committed: %v", st)
	}
}

func TestMediaResumeFromPartFileEndingMidSegment(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	data := randBytes(30_000)
	id := newID()
	if r := m.seg(m.a.token, id, m.chat, 30_000, 0, data[:7_777]); r.Status != 200 { // 7777: not a segment/chunk boundary
		t.Fatal(r.Status)
	}
	st := m.req("GET", "/api/media/"+id+"/state", nil, m.a.token, nil).json()
	if st["received"] != float64(7_777) {
		t.Fatalf("%v", st)
	}
	// a client re-sending the whole segment gets 409 with the resume point; sending the tail from `received` works
	if r := m.seg(m.a.token, id, m.chat, 30_000, 0, data[:10_000]); r.Status != 409 || r.json()["received"] != float64(7_777) {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	if r := m.seg(m.a.token, id, m.chat, 30_000, 7_777, data[7_777:]); r.Status != 200 || r.json()["complete"] != true {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.b.token, nil); !bytes.Equal(g.Body, data) {
		t.Fatal("differs")
	}
}

type failWriter struct{ io.Writer }

func (failWriter) Write([]byte) (int, error) { return 0, syscall.ENOSPC }

func TestMediaDiskErrorsAreServerErrorsAndReleaseQuota(t *testing.T) {
	var fail atomic.Bool
	m := newMediaEnv(t, media.Options{QuotaBytes: 100_000, WrapWriter: func(w io.Writer) io.Writer {
		if fail.Load() {
			return failWriter{w}
		}
		return w
	}})
	fail.Store(true)
	id := newID()
	r := m.seg(m.a.token, id, m.chat, 80_000, 0, randBytes(1000))
	if r.Status != 507 {
		t.Fatalf("ENOSPC must be 507, got %d %s", r.Status, r.Body)
	}
	var n int
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media WHERE id=$1`, id).Scan(&n)
	if n != 0 {
		t.Fatal("quota reservation not released after a hard failure at offset 0")
	}
	fail.Store(false)
	if r := m.seg(m.a.token, newID(), m.chat, 80_000, 0, randBytes(1000)); r.Status != 200 {
		t.Fatalf("quota still blocked: %d %s", r.Status, r.Body)
	}
	// mid-upload disk failure keeps the reservation and the data written so far, and is retryable
	id2 := newID()
	if r := m.seg(m.a.token, id2, m.chat, 15_000, 0, randBytes(1000)); r.Status != 200 {
		t.Fatal(r.Status)
	}
	fail.Store(true)
	if r := m.seg(m.a.token, id2, m.chat, 15_000, 1000, randBytes(1000)); r.Status != 507 {
		t.Fatalf("%d", r.Status)
	}
	st := m.req("GET", "/api/media/"+id2+"/state", nil, m.a.token, nil).json()
	if st["received"] != float64(1000) {
		t.Fatalf("partial write must be rolled back: %v", st)
	}
}

func TestMediaDeleteRefusedAfterRefWindow(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	id := newID()
	if r := m.seg(m.a.token, id, m.chat, 500, 0, randBytes(500)); r.Status != 200 {
		t.Fatal(r.Status)
	}
	if _, err := m.st.Pool.Exec(bg, `UPDATE media SET completed_at=now() - interval '2 days' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if r := m.req("DELETE", "/api/media/"+id, nil, m.a.token, nil); r.Status != 409 {
		t.Fatalf("delete of an old blob: %d", r.Status)
	}
	if _, err := os.Stat(m.blobPath(id)); err != nil {
		t.Fatal("blob removed")
	}
	// the uploader deleted the message for everyone: the old blob may go, but only for the uploader, and the call is idempotent
	if r := m.req("DELETE", "/api/media/"+id+"?msg=deleted", nil, m.b.token, nil); r.Status != 404 {
		t.Fatalf("another member must not delete: %d", r.Status)
	}
	if _, err := os.Stat(m.blobPath(id)); err != nil {
		t.Fatal("blob removed by a non-uploader")
	}
	if r := m.req("DELETE", "/api/media/"+id+"?msg=deleted", nil, m.a.token, nil); r.Status != 204 {
		t.Fatalf("uploader delete of an old blob after its message was deleted: %d", r.Status)
	}
	if _, err := os.Stat(m.blobPath(id)); err == nil {
		t.Fatal("blob still there")
	}
	if r := m.req("DELETE", "/api/media/"+id+"?msg=deleted", nil, m.a.token, nil); r.Status != 404 {
		t.Fatalf("second delete: %d", r.Status)
	}
}

func TestMediaStaleMeansInactivityNotAge(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	id := newID()
	if r := m.seg(m.a.token, id, m.chat, 1000, 0, randBytes(500)); r.Status != 200 {
		t.Fatal(r.Status)
	}
	// created 3 days ago but a segment arrived just now: still alive
	if _, err := m.st.Pool.Exec(bg, `UPDATE media SET created_at=now() - interval '3 days' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if res, err := m.svc.Maintain(bg, 30); err != nil || res.Stale != 0 {
		t.Fatalf("active upload dropped: %+v %v", res, err)
	}
	if _, err := m.st.Pool.Exec(bg, `UPDATE media SET updated_at=now() - interval '25 hours' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if res, _ := m.svc.Maintain(bg, 30); res.Stale != 1 {
		t.Fatalf("inactive upload kept: %+v", res)
	}
}

func TestMediaPurgeKeepsBlobWhileLaterMessagesUndelivered(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	id := newID()
	if r := m.seg(m.a.token, id, m.chat, 500, 0, randBytes(500)); r.Status != 200 {
		t.Fatal(r.Status)
	}
	ago := "now() - interval '60 days'"
	_, _ = m.st.Pool.Exec(bg, `UPDATE media SET created_at=`+ago+`, completed_at=`+ago+`, updated_at=`+ago+` WHERE id=$1`, id)
	// a message from 10 days after the upload, still undelivered to everyone (delivered_seq 0): the blob must stay
	_, err := m.st.Pool.Exec(bg, `INSERT INTO messages(chat_id,seq,sender_device_id,client_msg_id,envelope,created_at) VALUES($1,1,$2,$3,'\x01',now() - interval '50 days')`, m.chat, m.a.DeviceID, newID())
	if err != nil {
		t.Fatal(err)
	}
	if res, _ := m.svc.Maintain(bg, 30); res.Purged != 0 {
		t.Fatalf("blob purged while a later message is undelivered: %+v", res)
	}
	_, _ = m.st.Pool.Exec(bg, `UPDATE chat_members SET delivered_seq=1 WHERE chat_id=$1 AND left_at IS NULL`, m.chat)
	if res, _ := m.svc.Maintain(bg, 30); res.Purged != 1 {
		t.Fatalf("blob kept after delivery: %+v", res)
	}
}

func TestMediaQuotaRaceNeverOvercommits(t *testing.T) {
	m := newMediaEnv(t, media.Options{MaxUploadBytes: 1 << 20, QuotaBytes: 3 << 20, Starts: ratelimit.New(100000, time.Minute, 100000)})
	var ok, quota atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 24; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			switch r := m.seg(m.a.token, newID(), m.chat, 1<<20, 0, randBytes(100)); {
			case r.Status == 200:
				ok.Add(1)
			case r.Status == 413 && r.json()["error"] == "quota_exceeded":
				quota.Add(1)
			}
		}()
	}
	wg.Wait()
	if ok.Load() != 3 || quota.Load() != 21 {
		t.Fatalf("quota overcommitted or lost: ok=%d quota=%d", ok.Load(), quota.Load())
	}
}

func TestMediaRangeEdgeCases(t *testing.T) {
	m := newMediaEnv(t, media.Options{})
	data := randBytes(5000)
	id := newID()
	if r := m.seg(m.a.token, id, m.chat, 5000, 0, data); r.Status != 200 {
		t.Fatal(r.Status)
	}
	get := func(rng string) mresp {
		return m.req("GET", "/api/media/"+id, nil, m.b.token, map[string]string{"Range": rng})
	}
	// multi-range -> multipart/byteranges with both parts correct
	mr := get("bytes=0-9,100-109")
	mt, params, err := mime.ParseMediaType(mr.Header.Get("Content-Type"))
	if mr.Status != 206 || err != nil || mt != "multipart/byteranges" {
		t.Fatalf("multi-range: %d %q", mr.Status, mr.Header.Get("Content-Type"))
	}
	pr := multipart.NewReader(bytes.NewReader(mr.Body), params["boundary"])
	var parts [][]byte
	for {
		p, err := pr.NextPart()
		if err != nil {
			break
		}
		b, _ := io.ReadAll(p)
		parts = append(parts, b)
	}
	if len(parts) != 2 || !bytes.Equal(parts[0], data[0:10]) || !bytes.Equal(parts[1], data[100:110]) {
		t.Fatalf("multi-range parts: %d", len(parts))
	}
	if r := get("bytes=-100"); r.Status != 206 || !bytes.Equal(r.Body, data[4900:]) || r.Header.Get("Content-Range") != "bytes 4900-4999/5000" {
		t.Fatalf("suffix: %d %q", r.Status, r.Header.Get("Content-Range"))
	}
	if r := get("bytes=4990-99999"); r.Status != 206 || !bytes.Equal(r.Body, data[4990:]) {
		t.Fatalf("open end clamps: %d", r.Status)
	}
	if r := get("bytes=5000-"); r.Status != 416 || r.Header.Get("Content-Range") != "bytes */5000" {
		t.Fatalf("416: %d %q", r.Status, r.Header.Get("Content-Range"))
	}
	if r := get("bytes=abc"); r.Status != 416 && r.Status != 200 {
		t.Fatalf("garbage range: %d", r.Status)
	}
	if r := get("items=0-5"); r.Status != 416 {
		t.Fatalf("unknown unit: %d", r.Status)
	}
}
