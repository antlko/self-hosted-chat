package api_test

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"self-hosted-chat/internal/media"
)

// Small caps keep the tests fast: normal <= 4 KiB plaintext, big <= 200 KB plaintext, 120 KB per day.
func bigOpts() media.Options {
	return media.Options{
		MaxUploadBytes: 4096, QuotaBytes: 10_000, MaxBigUploadBytes: 200_000, BigDailyBytes: 120_000, BigTTL: time.Hour,
		FreeSpace: func(string) (int64, error) { return 1 << 40, nil },
	}
}

func (m *mediaEnv) upBig(token string, n int) (string, mresp) {
	id := newID()
	return id, m.seg(token, id, m.chat, n, 0, randBytes(n))
}

func (m *mediaEnv) advance(d time.Duration) {
	m.nowOffsetM.Lock()
	*m.nowOffset += d
	m.nowOffsetM.Unlock()
}

func TestMediaBigEndToEndAndExpiry(t *testing.T) {
	m := newMediaEnv(t, bigOpts())
	data := randBytes(50_000)
	id := newID()
	for _, s := range [][2]int{{0, 20_000}, {20_000, 40_000}, {40_000, 50_000}} {
		if r := m.seg(m.a.token, id, m.chat, len(data), s[0], data[s[0]:s[1]]); r.Status != 200 {
			t.Fatalf("segment %v: %d %s", s, r.Status, r.Body)
		}
	}
	var big bool
	var exp *time.Time
	if err := m.st.Pool.QueryRow(bg, `SELECT big, expires_at FROM media WHERE id=$1`, id).Scan(&big, &exp); err != nil || !big || exp == nil {
		t.Fatalf("row: %v %v %v", big, exp, err)
	}
	if d := time.Until(*exp); d < 50*time.Minute || d > 61*time.Minute {
		t.Fatalf("expires_at off: %v", d)
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.b.token, map[string]string{"Range": "bytes=10-19"}); g.Status != 206 || string(g.Body) != string(data[10:20]) {
		t.Fatalf("range: %d", g.Status)
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.c.token, nil); g.Status != 404 {
		t.Fatalf("non-member: %d", g.Status)
	}
	m.advance(2 * time.Hour)
	for _, method := range []string{"GET", "HEAD"} {
		g := m.req(method, "/api/media/"+id, nil, m.a.token, nil)
		if g.Status != 410 || (method == "GET" && g.json()["error"] != "expired") {
			t.Fatalf("%s after expiry: %d %s", method, g.Status, g.Body)
		}
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.c.token, nil); g.Status != 404 {
		t.Fatalf("non-member after expiry: %d", g.Status)
	}
	res, err := m.svc.Maintain(bg, 30)
	if err != nil || res.Expired != 1 {
		t.Fatalf("maintain: %+v %v", res, err)
	}
	if _, err := os.Stat(m.blobPath(id)); err == nil {
		t.Fatal("expired blob still on disk")
	}
	var n int
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media WHERE id=$1 AND expired`, id).Scan(&n)
	if n != 1 {
		t.Fatal("tombstone row missing")
	}
	if g := m.req("GET", "/api/media/"+id, nil, m.b.token, nil); g.Status != 410 {
		t.Fatalf("tombstone: %d", g.Status)
	}
	if res, err = m.svc.Maintain(bg, 30); err != nil || res.Expired != 0 {
		t.Fatalf("second maintain: %+v %v", res, err)
	}
	// The tombstone never blocks the uploader (no quota, budget unaffected by it) and the purge removes it without error.
	if _, err := m.st.Pool.Exec(bg, `UPDATE media SET created_at=now()-interval '40 days', completed_at=now()-interval '40 days' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if res, err = m.svc.Maintain(bg, 30); err != nil || res.Purged != 1 {
		t.Fatalf("purge tombstone: %+v %v", res, err)
	}
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media WHERE id=$1`, id).Scan(&n)
	if n != 0 {
		t.Fatal("tombstone not purged")
	}
}

func TestMediaBigClassificationAndQuota(t *testing.T) {
	m := newMediaEnv(t, bigOpts())
	// Normal upload: unchanged, counts towards quota, no expiry, no ledger.
	small := newID()
	if r := m.seg(m.a.token, small, m.chat, 4000, 0, randBytes(4000)); r.Status != 200 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	var big bool
	var exp *time.Time
	_ = m.st.Pool.QueryRow(bg, `SELECT big, expires_at FROM media WHERE id=$1`, small).Scan(&big, &exp)
	if big || exp != nil {
		t.Fatal("small upload classified big")
	}
	// Exactly at the small ciphertext allowance (4096 + 16): still normal, so quota applies (4000 + 4112 fits, a third does not).
	if r := m.seg(m.a.token, newID(), m.chat, 4112, 0, randBytes(100)); r.Status != 200 {
		t.Fatalf("small at cap: %d %s", r.Status, r.Body)
	}
	if r := m.seg(m.a.token, newID(), m.chat, 4112, 0, randBytes(100)); r.Status != 413 || r.json()["error"] != "quota_exceeded" {
		t.Fatalf("small at cap should hit the quota: %d %s", r.Status, r.Body)
	}
	// One byte over: big, and the (exhausted) quota does not matter.
	for i := 0; i < 2; i++ {
		if _, r := m.upBig(m.a.token, 4113); r.Status != 200 {
			t.Fatalf("big despite quota: %d %s", r.Status, r.Body)
		}
	}
	var used int64
	_ = m.st.Pool.QueryRow(bg, `SELECT sum(size) FROM media WHERE uploader_user_id=$1 AND NOT big`, m.a.userID).Scan(&used)
	if used != 4000+4112 {
		t.Fatalf("quota sum: %d", used)
	}
	// Above the big cap: too_large.
	if r := m.seg(m.a.token, newID(), m.chat, 200_000+(200_000/65536+1)*16+1, 0, randBytes(100)); r.Status != 413 || r.json()["error"] != "too_large" {
		t.Fatalf("over big cap: %d %s", r.Status, r.Body)
	}
	if _, r := m.upBig(m.a.token, 200_000+(200_000/65536+1)*16); r.Status != 200 && r.Status != 413 {
		t.Fatalf("exactly at big cap: %d", r.Status)
	} else if r.Status == 413 && r.json()["error"] != "daily_limit_exceeded" {
		t.Fatalf("at big cap: %s", r.Body)
	}
}

func TestMediaBigDailyBudgetNotRefunded(t *testing.T) {
	m := newMediaEnv(t, bigOpts())
	id1, r := m.upBig(m.a.token, 50_000)
	if r.Status != 200 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	if _, r := m.upBig(m.a.token, 50_000); r.Status != 200 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	_, r = m.upBig(m.a.token, 40_000)
	b := r.json()
	if r.Status != 413 || b["error"] != "daily_limit_exceeded" {
		t.Fatalf("over budget: %d %s", r.Status, r.Body)
	}
	reset, err := time.Parse(time.RFC3339, fmt.Sprint(b["resetAt"]))
	if err != nil || time.Until(reset) < 23*time.Hour || time.Until(reset) > 24*time.Hour+time.Minute {
		t.Fatalf("resetAt: %v %v", b["resetAt"], err)
	}
	// Deleting does not refund.
	if d := m.req("DELETE", "/api/media/"+id1, nil, m.a.token, nil); d.Status != 204 {
		t.Fatal(d.Status)
	}
	if _, r := m.upBig(m.a.token, 40_000); r.Status != 413 {
		t.Fatalf("budget refunded by delete: %d", r.Status)
	}
	// Another user has their own budget.
	if _, r := m.upBig(m.b.token, 50_000); r.Status != 200 {
		t.Fatalf("other user: %d %s", r.Status, r.Body)
	}
	// Usage is reported.
	l := m.req("GET", "/api/media/limits", nil, m.a.token, nil).json()
	if l["bigUsedBytes"] != float64(100_000) {
		t.Fatalf("limits: %v", l)
	}
	// A request bigger than the whole budget never fits: no resetAt.
	if _, r := m.upBig(m.b.token, 130_000); r.Status != 413 || r.json()["error"] != "daily_limit_exceeded" || r.json()["resetAt"] != nil {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	// After 24 h the budget is back, and Maintain prunes old ledger rows.
	m.advance(25 * time.Hour)
	if _, r := m.upBig(m.a.token, 50_000); r.Status != 200 {
		t.Fatalf("after window: %d %s", r.Status, r.Body)
	}
	m.advance(30 * time.Hour)
	if _, err := m.svc.Maintain(bg, 30); err != nil {
		t.Fatal(err)
	}
	var n int
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media_big_ledger WHERE at < now() - interval '48 hours' + interval '30 hours'`).Scan(&n)
	var all int
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media_big_ledger`).Scan(&all)
	if all != 1 { // only the row written 30 h ago (< 48 h) survives
		t.Fatalf("ledger rows after prune: %d (old: %d)", all, n)
	}
}

func TestMediaBigConcurrentIncompleteCap(t *testing.T) {
	m := newMediaEnv(t, bigOpts())
	var ids []string
	for i := 0; i < 3; i++ {
		id := newID()
		if r := m.seg(m.a.token, id, m.chat, 30_000, 0, randBytes(10_000)); r.Status != 200 {
			t.Fatalf("%d %s", r.Status, r.Body)
		}
		ids = append(ids, id)
	}
	if r := m.seg(m.a.token, newID(), m.chat, 30_000, 0, randBytes(10_000)); r.Status != 429 || r.json()["error"] != "too_many_big" {
		t.Fatalf("4th: %d %s", r.Status, r.Body)
	}
	// Resume of an existing big upload still works, and completing frees a slot.
	if st := m.req("GET", "/api/media/"+ids[0]+"/state", nil, m.a.token, nil).json(); st["received"] != float64(10_000) {
		t.Fatalf("state: %v", st)
	}
	if r := m.seg(m.a.token, ids[0], m.chat, 30_000, 10_000, randBytes(20_000)); r.Status != 200 || r.json()["complete"] != true {
		t.Fatalf("resume: %d %s", r.Status, r.Body)
	}
	if r := m.seg(m.a.token, newID(), m.chat, 30_000, 0, randBytes(10_000)); r.Status != 200 {
		t.Fatalf("after completion: %d %s", r.Status, r.Body)
	}
	// Stale incomplete big uploads are cleaned up like any other.
	if _, err := m.st.Pool.Exec(bg, `UPDATE media SET updated_at=now()-interval '2 days' WHERE NOT complete`); err != nil {
		t.Fatal(err)
	}
	if res, err := m.svc.Maintain(bg, 30); err != nil || res.Stale != 3 {
		t.Fatalf("stale: %+v %v", res, err)
	}
	if left, _ := filepath.Glob(filepath.Join(m.dir, "media", "tmp", "*")); len(left) != 0 {
		t.Fatalf("temp files left: %v", left)
	}
}

func TestMediaBigAbandonedUploadsDoNotLockTheUserOut(t *testing.T) {
	m := newMediaEnv(t, bigOpts())
	for i := 0; i < 3; i++ {
		if r := m.seg(m.a.token, newID(), m.chat, 30_000, 0, randBytes(10_000)); r.Status != 200 {
			t.Fatalf("%d %s", r.Status, r.Body)
		}
	}
	if r := m.seg(m.a.token, newID(), m.chat, 30_000, 0, randBytes(10_000)); r.Status != 429 {
		t.Fatalf("cap: %d", r.Status)
	}
	// the three tabs were closed an hour ago: they no longer count
	if _, err := m.st.Pool.Exec(bg, `UPDATE media SET updated_at=now()-interval '1 hour' WHERE NOT complete`); err != nil {
		t.Fatal(err)
	}
	if r := m.seg(m.a.token, newID(), m.chat, 30_000, 0, randBytes(10_000)); r.Status != 200 {
		t.Fatalf("after abandon: %d %s", r.Status, r.Body)
	}
}

func TestMediaBigDiskReserve(t *testing.T) {
	free := int64(100_000)
	o := bigOpts()
	o.BigMinFreeBytes = 40_000
	o.FreeSpace = func(string) (int64, error) { return free, nil }
	m := newMediaEnv(t, o)
	if _, r := m.upBig(m.a.token, 70_000); r.Status != 507 || r.json()["error"] != "insufficient_storage" {
		t.Fatalf("reserve: %d %s", r.Status, r.Body)
	}
	var n int
	_ = m.st.Pool.QueryRow(bg, `SELECT count(*) FROM media_big_ledger`).Scan(&n)
	if n != 0 {
		t.Fatal("ledger written for a refused upload")
	}
	if _, r := m.upBig(m.a.token, 50_000); r.Status != 200 {
		t.Fatalf("fits: %d %s", r.Status, r.Body)
	}
	// Normal uploads ignore the reserve.
	free = 0
	if r := m.seg(m.a.token, newID(), m.chat, 1000, 0, randBytes(1000)); r.Status != 200 {
		t.Fatalf("small: %d", r.Status)
	}
}

func TestMediaLimitsEndpoint(t *testing.T) {
	m := newMediaEnv(t, bigOpts())
	r := m.req("GET", "/api/media/limits", nil, m.a.token, nil)
	if r.Status != 200 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	want := map[string]float64{"smallMaxBytes": 4096, "bigMaxBytes": 200_000, "bigDailyBytes": 120_000, "bigUsedBytes": 0, "bigTtlSeconds": 3600, "segmentMax": 8 << 20}
	got := r.json()
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("%s = %v, want %v (%s)", k, got[k], v, r.Body)
		}
	}
	if len(got) != len(want) {
		t.Fatalf("extra keys: %s", r.Body)
	}
	if r := m.req("GET", "/api/media/limits", nil, "", nil); r.Status != 401 {
		t.Fatalf("unauthenticated: %d", r.Status)
	}
}

func TestMediaBigDisabledByDefault(t *testing.T) {
	m := newMediaEnv(t, media.Options{MaxUploadBytes: 4096})
	if r := m.seg(m.a.token, newID(), m.chat, 5000, 0, randBytes(100)); r.Status != 413 || r.json()["error"] != "too_large" {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	l := m.req("GET", "/api/media/limits", nil, m.a.token, nil).json()
	if l["bigMaxBytes"] != float64(4096) || l["bigDailyBytes"] != float64(0) {
		t.Fatalf("%v", l)
	}
}
