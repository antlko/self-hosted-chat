// Package media stores end-to-end encrypted attachments (docs/MEDIA.md). The server only ever sees ciphertext, its size and
// a timestamp: names, types and keys live inside the encrypted chat messages.
//
// Upload is a sequence of segments (POST /api/media?id&chat&total&offset). The temp file length is the resume point, so a
// dropped connection costs at most one segment. The last segment fsyncs the file and renames it atomically into
// DATA_DIR/media/ab/cd/<id>; only then is the row marked complete and the blob downloadable.
package media

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
)

// Defaults (overridable through Options).
const (
	DefaultMaxUploadBytes = 100 << 20
	DefaultQuotaBytes     = 2 << 30
	MaxSegment            = 8 << 20
	// ciphertext overhead: 16 B tag per 64 KiB chunk, and one extra final chunk when the plaintext is a multiple of 64 KiB.
	chunkPlain = 64 << 10
	tagSize    = 16
	// StaleUpload is how long an incomplete upload may sit before cleanup.
	StaleUpload = 24 * time.Hour
	// MaxBigConcurrent is the number of incomplete big uploads one user may have at a time.
	MaxBigConcurrent = 3
	// bigActiveWindow: an incomplete big upload without a segment for this long no longer counts towards MaxBigConcurrent.
	bigActiveWindow = 30 * time.Minute
	ledgerKeep      = 48 * time.Hour
	budgetWindow    = 24 * time.Hour
	// refWindow: a message referencing a blob is created within this window after the upload started (see Purge).
	refWindow = 24 * time.Hour
)

// Options configure the service.
type Options struct {
	Pool    *pgxpool.Pool
	DataDir string
	// MaxUploadBytes caps the PLAINTEXT size (MAX_UPLOAD_MB); the ciphertext allowance adds the AEAD overhead.
	MaxUploadBytes int64
	// QuotaBytes is the per-user storage quota (ciphertext bytes, including reserved incomplete uploads).
	QuotaBytes int64
	// Starts limits upload starts (offset 0) per user. nil = 20/min burst 20.
	Starts *ratelimit.Limiter
	Now    func() time.Time
	// SegmentIdle is the longest pause allowed between body reads of one segment (slow-loris guard). Default 15 s.
	SegmentIdle time.Duration
	// WrapWriter wraps the temp-file writer (test hook for disk errors).
	WrapWriter func(io.Writer) io.Writer

	// Big files (docs/MEDIA.md): uploads whose ciphertext exceeds the MaxUploadBytes allowance but fits MaxBigUploadBytes
	// (plaintext) are stored only for BigTTL, outside the quota, against a rolling 24 h budget of BigDailyBytes per user.
	// MaxBigUploadBytes <= MaxUploadBytes (the zero value) disables big uploads.
	MaxBigUploadBytes int64
	BigDailyBytes     int64         // default 20 GiB when big uploads are enabled
	BigTTL            time.Duration // default 24 h when big uploads are enabled
	// BigMinFreeBytes: a big upload is refused (507) when free disk space minus its size would drop below this.
	BigMinFreeBytes int64
	// FreeSpace reports the free bytes of the filesystem holding a directory (test hook). Default: statfs.
	FreeSpace func(dir string) (int64, error)
}

// Service is the media store.
type Service struct {
	o    Options
	root string
	tmp  string

	mu    sync.Mutex
	locks map[string]*lockEntry
}

type lockEntry struct {
	mu   sync.Mutex
	refs int
}

// New prepares the directories and returns the service.
func New(o Options) (*Service, error) {
	if o.MaxUploadBytes <= 0 {
		o.MaxUploadBytes = DefaultMaxUploadBytes
	}
	if o.QuotaBytes <= 0 {
		o.QuotaBytes = DefaultQuotaBytes
	}
	if o.Starts == nil {
		o.Starts = ratelimit.New(20, time.Minute, 20)
	}
	if o.SegmentIdle <= 0 {
		o.SegmentIdle = 15 * time.Second
	}
	if o.MaxBigUploadBytes > o.MaxUploadBytes {
		if o.BigDailyBytes <= 0 {
			o.BigDailyBytes = 20 << 30
		}
		if o.BigTTL <= 0 {
			o.BigTTL = 24 * time.Hour
		}
	} else {
		o.MaxBigUploadBytes = 0
	}
	if o.FreeSpace == nil {
		o.FreeSpace = diskFree
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	s := &Service{o: o, root: filepath.Join(o.DataDir, "media"), tmp: filepath.Join(o.DataDir, "media", "tmp"), locks: map[string]*lockEntry{}}
	if err := os.MkdirAll(s.tmp, 0o750); err != nil {
		return nil, err
	}
	return s, nil
}

// Guard wraps an authenticated handler (Origin check, session, rate limit) - provided by the api package.
type Guard func(fn func(http.ResponseWriter, *http.Request, store.Principal)) http.Handler

// Mount registers the media routes.
func (s *Service) Mount(mux *http.ServeMux, guard Guard) {
	mux.Handle("POST /api/media", guard(s.upload))
	mux.Handle("GET /api/media/limits", guard(s.limits)) // literal path wins over {id}; "GET" patterns also match HEAD, so no separate HEAD route (it would conflict)
	mux.Handle("GET /api/media/{id}/state", guard(s.state))
	mux.Handle("GET /api/media/{id}", guard(s.download))
	mux.Handle("DELETE /api/media/{id}", guard(s.remove))
	mux.Handle("POST /api/media/{id}/ref", guard(s.addRef))
	mux.Handle("DELETE /api/media/{id}/ref", guard(s.delRef))
}

// MaxCiphertext is the largest accepted ciphertext for the configured plaintext cap.
func (s *Service) MaxCiphertext() int64 {
	n := s.o.MaxUploadBytes
	return n + (n/chunkPlain+1)*tagSize
}

// MaxBigCiphertext is the largest accepted ciphertext of a big upload (0 = big uploads disabled).
func (s *Service) MaxBigCiphertext() int64 {
	n := s.o.MaxBigUploadBytes
	if n <= 0 {
		return 0
	}
	return n + (n/chunkPlain+1)*tagSize
}

func (s *Service) isBig(total int64) bool { return total > s.MaxCiphertext() }

func (s *Service) path(id string) string {
	h := strings.ReplaceAll(id, "-", "")
	return filepath.Join(s.root, h[0:2], h[2:4], id)
}
func (s *Service) part(id string) string { return filepath.Join(s.tmp, id+".part") }

func (s *Service) lock(id string) func() {
	s.mu.Lock()
	e := s.locks[id]
	if e == nil {
		e = &lockEntry{}
		s.locks[id] = e
	}
	e.refs++
	s.mu.Unlock()
	e.mu.Lock()
	return func() {
		e.mu.Unlock()
		s.mu.Lock()
		if e.refs--; e.refs == 0 {
			delete(s.locks, id)
		}
		s.mu.Unlock()
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}

func internal(w http.ResponseWriter, err error) {
	slog.Error("media", "err", err)
	writeErr(w, http.StatusInternalServerError, "internal")
}

type row struct {
	chatID, uploader string
	size             int64
	complete         bool
	completedAt      *time.Time
	big, expired     bool
	expiresAt        *time.Time
}

func (s *Service) get(ctx context.Context, id string) (row, bool, error) {
	var r row
	err := s.o.Pool.QueryRow(ctx, `SELECT chat_id::text, uploader_user_id::text, size, complete, completed_at, big, expired, expires_at FROM media WHERE id=$1`, id).Scan(&r.chatID, &r.uploader, &r.size, &r.complete, &r.completedAt, &r.big, &r.expired, &r.expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, false, nil
	}
	return r, err == nil, err
}

func isMember(ctx context.Context, p *pgxpool.Pool, chat, user string) (bool, error) {
	var ok bool
	err := p.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL)`, chat, user).Scan(&ok)
	return ok, err
}

// canRead: the user is an active member of the blob's own chat or of any chat that holds a ref to it.
func (s *Service) canRead(ctx context.Context, id, user string) (bool, error) {
	var ok bool
	err := s.o.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members cm WHERE cm.user_id=$2 AND cm.left_at IS NULL
		AND cm.chat_id IN (SELECT chat_id FROM media WHERE id=$1 UNION SELECT chat_id FROM media_refs WHERE media_id=$1))`, id, user).Scan(&ok)
	return ok, err
}

func (s *Service) hasRefs(ctx context.Context, id string) (bool, error) {
	var ok bool
	err := s.o.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM media_refs WHERE media_id=$1)`, id).Scan(&ok)
	return ok, err
}

// addRef (POST /api/media/{id}/ref?chat=<uuid>) lets the chat get the blob without a re-upload (forward by reference). The caller must be an
// active member of the target chat AND able to read the blob already; anything else (unknown blob, not complete, no membership) is 404, so
// ids cannot be probed. An expired big file is 410 (the client falls back to "no longer on the server"). Idempotent: 204.
func (s *Service) addRef(w http.ResponseWriter, r *http.Request, p store.Principal) {
	id, ok := store.NormUUID(r.PathValue("id"))
	chat, ok2 := store.NormUUID(r.URL.Query().Get("chat"))
	if !ok || !ok2 {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	ctx := r.Context()
	rw, exists, err := s.get(ctx, id)
	if err != nil {
		internal(w, err)
		return
	}
	if !exists || !rw.complete {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	src, err := s.canRead(ctx, id, p.UserID)
	if err != nil {
		internal(w, err)
		return
	}
	dst, err := isMember(ctx, s.o.Pool, chat, p.UserID)
	if err != nil {
		internal(w, err)
		return
	}
	if !src || !dst {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	if rw.big && (rw.expired || rw.expiresAt != nil && !rw.expiresAt.After(s.o.Now())) {
		writeErr(w, http.StatusGone, "expired")
		return
	}
	unlock := s.lock(id)
	defer unlock()
	if _, err := os.Stat(s.path(id)); err != nil { // purged between the checks (the purge holds the same lock)
		writeErr(w, http.StatusGone, "expired")
		return
	}
	if rw.chatID != chat {
		if _, err := s.o.Pool.Exec(ctx, `INSERT INTO media_refs(media_id,chat_id,created_by,created_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, id, chat, p.UserID, s.o.Now()); err != nil {
			internal(w, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// delRef (DELETE /api/media/{id}/ref?chat=) removes a ref the caller created (the forwarded message was deleted for everyone). Bytes stay while
// any other chat holds the blob; the purge removes them later. Unknown or not the caller's: 404.
func (s *Service) delRef(w http.ResponseWriter, r *http.Request, p store.Principal) {
	id, ok := store.NormUUID(r.PathValue("id"))
	chat, ok2 := store.NormUUID(r.URL.Query().Get("chat"))
	if !ok || !ok2 {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	tag, err := s.o.Pool.Exec(r.Context(), `DELETE FROM media_refs WHERE media_id=$1 AND chat_id=$2 AND created_by=$3`, id, chat, p.UserID)
	if err != nil {
		internal(w, err)
		return
	}
	if tag.RowsAffected() == 0 {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func qInt(r *http.Request, k string) (int64, bool) {
	v, err := strconv.ParseInt(r.URL.Query().Get(k), 10, 64)
	return v, err == nil && v >= 0
}

// upload appends one segment. Response: {"id","received","complete"}; 409 {"error":"conflict","received":n} when the offset is wrong.
func (s *Service) upload(w http.ResponseWriter, r *http.Request, p store.Principal) {
	ctx := r.Context()
	id, ok := store.NormUUID(r.URL.Query().Get("id"))
	chat, ok2 := store.NormUUID(r.URL.Query().Get("chat"))
	total, ok3 := qInt(r, "total")
	offset, ok4 := qInt(r, "offset")
	if !ok || !ok2 || !ok3 || !ok4 || total <= 0 || offset >= total {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	n := r.ContentLength
	if n <= 0 || offset+n > total {
		writeErr(w, http.StatusBadRequest, "bad_request") // Content-Length is mandatory: limits are checked before a byte is read
		return
	}
	if n > MaxSegment {
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large")
		return
	}
	if total > s.MaxCiphertext() && (s.o.MaxBigUploadBytes <= 0 || total > s.MaxBigCiphertext()) {
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large")
		return
	}
	if mem, err := isMember(ctx, s.o.Pool, chat, p.UserID); err != nil {
		internal(w, err)
		return
	} else if !mem {
		writeErr(w, http.StatusNotFound, "not_found") // no existence leak for foreign chats
		return
	}
	unlock := s.lock(id)
	defer unlock()

	rw, exists, err := s.get(ctx, id)
	if err != nil {
		internal(w, err)
		return
	}
	if exists && (rw.uploader != p.UserID || rw.chatID != chat || rw.size != total) {
		writeErr(w, http.StatusConflict, "conflict")
		return
	}
	if exists && !rw.complete { // crash between rename and the row update: the blob is already in place
		if st, err := os.Stat(s.path(id)); err == nil && st.Size() == total {
			if err := s.finishRow(ctx, id); err != nil {
				internal(w, err)
				return
			}
			rw.complete = true
		}
	}
	if exists && rw.complete { // retry after a lost response, or a duplicate: idempotent
		if offset+n == total {
			writeJSON(w, http.StatusOK, map[string]any{"id": id, "received": total, "complete": true})
		} else {
			writeJSON(w, http.StatusConflict, map[string]any{"error": "conflict", "received": total, "complete": true})
		}
		return
	}
	if !exists {
		if offset != 0 {
			writeJSON(w, http.StatusConflict, map[string]any{"error": "conflict", "received": 0})
			return
		}
		if !s.o.Starts.Allow(p.UserID) {
			writeErr(w, http.StatusTooManyRequests, "rate_limited")
			return
		}
		var dl *dailyErr
		switch err := s.create(ctx, id, chat, p, total); {
		case errors.Is(err, errQuota):
			writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded")
			return
		case errors.As(err, &dl):
			body := map[string]any{"error": "daily_limit_exceeded"}
			if dl.resetAt != nil {
				body["resetAt"] = dl.resetAt.UTC().Format(time.RFC3339)
			}
			writeJSON(w, http.StatusRequestEntityTooLarge, body)
			return
		case errors.Is(err, errTooManyBig):
			writeErr(w, http.StatusTooManyRequests, "too_many_big")
			return
		case errors.Is(err, errNoSpace):
			writeErr(w, http.StatusInsufficientStorage, "insufficient_storage")
			return
		case err != nil:
			internal(w, err)
			return
		}
	}
	got, err := s.appendSegment(w, r, id, offset, n)
	switch {
	case errors.Is(err, errDisk):
		if offset == 0 { // nothing stored yet: release the quota reservation
			_ = s.drop(ctx, id)
		}
		slog.Error("media write", "err", err)
		if errors.Is(err, syscall.ENOSPC) {
			writeErr(w, http.StatusInsufficientStorage, "insufficient_storage")
		} else {
			writeErr(w, http.StatusInternalServerError, "internal")
		}
		return
	case errors.Is(err, errSlow):
		writeErr(w, http.StatusRequestTimeout, "timeout")
		return
	case errors.Is(err, errOffset):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "conflict", "received": got})
		return
	case errors.Is(err, errShort):
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	case err != nil:
		internal(w, err)
		return
	}
	if got < total {
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "received": got, "complete": false})
		return
	}
	if err := s.finish(ctx, id); err != nil {
		internal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "received": total, "complete": true})
}

var (
	errQuota  = errors.New("quota")
	errOffset = errors.New("offset")
	errShort  = errors.New("short body")
	errSlow   = errors.New("slow body")
	errDisk   = errors.New("disk")

	errTooManyBig = errors.New("too many big uploads")
	errNoSpace    = errors.New("no space")
)

// dailyErr: the rolling daily budget of big uploads is used up; resetAt is when enough of it frees up (nil = never for this size).
type dailyErr struct{ resetAt *time.Time }

func (*dailyErr) Error() string { return "daily big-upload budget exceeded" }

// create reserves the quota and inserts the row atomically (serialised per user).
func (s *Service) create(ctx context.Context, id, chat string, p store.Principal, total int64) error {
	t, err := s.o.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = t.Rollback(context.Background()) }()
	if _, err := t.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "media-quota:"+p.UserID); err != nil {
		return err
	}
	big := s.isBig(total)
	now := s.o.Now()
	if big {
		if err := s.reserveBig(ctx, t, p.UserID, total, now); err != nil {
			return err
		}
	} else {
		var used int64
		if err := t.QueryRow(ctx, `SELECT COALESCE(sum(size),0) FROM media WHERE uploader_user_id=$1 AND NOT big`, p.UserID).Scan(&used); err != nil {
			return err
		}
		if used+total > s.o.QuotaBytes {
			return errQuota
		}
	}
	if _, err := t.Exec(ctx, `INSERT INTO media(id,chat_id,uploader_user_id,uploader_device,size,created_at,big) VALUES($1,$2,$3,$4,$5,$6,$7)`,
		id, chat, p.UserID, p.DeviceID, total, now, big); err != nil {
		return err
	}
	return t.Commit(ctx)
}

// reserveBig enforces the big-upload rules inside the per-user advisory-lock transaction and writes the ledger row.
func (s *Service) reserveBig(ctx context.Context, t pgx.Tx, user string, total int64, now time.Time) error {
	var open int
	// only uploads that moved recently count: tabs closed in the middle of three big files must not lock the user out for a day
	// (their reservation still counts against the daily budget and the disk until the 24 h stale cleanup)
	if err := t.QueryRow(ctx, `SELECT count(*) FROM media WHERE uploader_user_id=$1 AND big AND NOT complete AND updated_at > $2`, user, now.Add(-bigActiveWindow)).Scan(&open); err != nil {
		return err
	}
	if open >= MaxBigConcurrent {
		return errTooManyBig
	}
	since := now.Add(-budgetWindow)
	rows, err := t.Query(ctx, `SELECT at, bytes FROM media_big_ledger WHERE user_id=$1 AND at > $2 ORDER BY at`, user, since)
	if err != nil {
		return err
	}
	type ent struct {
		at    time.Time
		bytes int64
	}
	var es []ent
	var used int64
	for rows.Next() {
		var e ent
		if err := rows.Scan(&e.at, &e.bytes); err != nil {
			rows.Close()
			return err
		}
		es = append(es, e)
		used += e.bytes
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if used+total > s.o.BigDailyBytes {
		de := &dailyErr{}
		if total <= s.o.BigDailyBytes {
			need := used + total - s.o.BigDailyBytes
			var freed int64
			for _, e := range es {
				if freed += e.bytes; freed >= need {
					at := e.at.Add(budgetWindow)
					de.resetAt = &at
					break
				}
			}
		}
		return de
	}
	free, err := s.o.FreeSpace(s.o.DataDir)
	if err != nil {
		return fmt.Errorf("free space: %w", err)
	}
	if free-total < s.o.BigMinFreeBytes {
		return errNoSpace
	}
	_, err = t.Exec(ctx, `INSERT INTO media_big_ledger(user_id,at,bytes) VALUES($1,$2,$3)`, user, now, total)
	return err
}

// bigUsed is the user's big-upload ingress within the last 24 h.
func (s *Service) bigUsed(ctx context.Context, user string) (int64, error) {
	var used int64
	err := s.o.Pool.QueryRow(ctx, `SELECT COALESCE(sum(bytes),0) FROM media_big_ledger WHERE user_id=$1 AND at > $2`, user, s.o.Now().Add(-budgetWindow)).Scan(&used)
	return used, err
}

// limits tells the client what it may upload: GET /api/media/limits.
func (s *Service) limits(w http.ResponseWriter, r *http.Request, p store.Principal) {
	used, err := s.bigUsed(r.Context(), p.UserID)
	if err != nil {
		internal(w, err)
		return
	}
	bigMax, daily, ttl := s.o.MaxBigUploadBytes, s.o.BigDailyBytes, s.o.BigTTL
	if bigMax <= 0 {
		bigMax, daily, ttl = s.o.MaxUploadBytes, 0, 0
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"smallMaxBytes": s.o.MaxUploadBytes, "bigMaxBytes": bigMax, "bigDailyBytes": daily, "bigUsedBytes": used,
		"bigTtlSeconds": int64(ttl / time.Second), "segmentMax": MaxSegment,
	})
}

// appendSegment writes n bytes at offset to the temp file. It returns the file length after the write (or the current
// length on errOffset). A body shorter than Content-Length is rolled back so a partial segment never becomes data.
func (s *Service) appendSegment(w http.ResponseWriter, r *http.Request, id string, offset, n int64) (int64, error) {
	f, err := os.OpenFile(s.part(id), os.O_CREATE|os.O_RDWR, 0o640)
	if err != nil {
		return 0, fmt.Errorf("%w: %w", errDisk, err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return 0, fmt.Errorf("%w: %w", errDisk, err)
	}
	if st.Size() != offset {
		return st.Size(), errOffset
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return 0, fmt.Errorf("%w: %w", errDisk, err)
	}
	var dst io.Writer = f
	if s.o.WrapWriter != nil {
		dst = s.o.WrapWriter(f)
	}
	var werr error
	dst = &errWriter{w: dst, err: &werr}
	rc := http.NewResponseController(w)
	copied, err := io.Copy(dst, &idleReader{r: io.LimitReader(r.Body, n), rc: rc, idle: s.o.SegmentIdle})
	if werr != nil {
		_ = f.Truncate(offset)
		return offset, fmt.Errorf("%w: %w", errDisk, werr)
	}
	if err != nil || copied != n {
		_ = f.Truncate(offset)
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() || errors.Is(err, os.ErrDeadlineExceeded) {
			return offset, errSlow
		}
		return offset, errShort
	}
	if extra, _ := io.CopyN(io.Discard, r.Body, 1); extra > 0 { // cannot happen with net/http, belt and braces
		_ = f.Truncate(offset)
		return offset, errShort
	}
	if err := f.Sync(); err != nil {
		return 0, fmt.Errorf("%w: %w", errDisk, err)
	}
	_, _ = s.o.Pool.Exec(r.Context(), `UPDATE media SET updated_at=$2 WHERE id=$1`, id, s.o.Now())
	return offset + n, nil
}

// errWriter remembers the first write error so disk failures are told apart from client read failures.
type errWriter struct {
	w   io.Writer
	err *error
}

func (e *errWriter) Write(p []byte) (int, error) {
	n, err := e.w.Write(p)
	if err != nil && *e.err == nil {
		*e.err = err
	}
	return n, err
}

// idleReader refreshes the connection read deadline before every read: a client that stalls longer than idle is cut off.
type idleReader struct {
	r    io.Reader
	rc   *http.ResponseController
	idle time.Duration
}

func (i *idleReader) Read(p []byte) (int, error) {
	_ = i.rc.SetReadDeadline(time.Now().Add(i.idle))
	return i.r.Read(p)
}

// finish moves the temp file into place atomically and marks the row complete.
func (s *Service) finish(ctx context.Context, id string) error {
	dst := s.path(id)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	if err := os.Rename(s.part(id), dst); err != nil {
		return err
	}
	if d, err := os.Open(filepath.Dir(dst)); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return s.finishRow(ctx, id)
}

func (s *Service) finishRow(ctx context.Context, id string) error {
	_, err := s.o.Pool.Exec(ctx, `UPDATE media SET complete=true, completed_at=$2,
		expires_at=CASE WHEN big THEN $2::timestamptz + make_interval(secs => $3) END WHERE id=$1`, id, s.o.Now(), s.o.BigTTL.Seconds())
	return err
}

// state tells the uploader where to resume: {"received","total","complete"}.
func (s *Service) state(w http.ResponseWriter, r *http.Request, p store.Principal) {
	id, ok := store.NormUUID(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	rw, exists, err := s.get(r.Context(), id)
	if err != nil {
		internal(w, err)
		return
	}
	if !exists || rw.uploader != p.UserID {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	got := rw.size
	if !rw.complete {
		got = 0
		if st, err := os.Stat(s.part(id)); err == nil {
			got = st.Size()
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"received": got, "total": rw.size, "complete": rw.complete})
}

// download serves the ciphertext to active members of the chat, with Range support.
func (s *Service) download(w http.ResponseWriter, r *http.Request, p store.Principal) {
	id, ok := store.NormUUID(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	rw, exists, err := s.get(r.Context(), id)
	if err != nil {
		internal(w, err)
		return
	}
	if !exists || !rw.complete {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	if mem, err := s.canRead(r.Context(), id, p.UserID); err != nil {
		internal(w, err)
		return
	} else if !mem {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	if rw.big && (rw.expired || rw.expiresAt != nil && !rw.expiresAt.After(s.o.Now())) {
		writeErr(w, http.StatusGone, "expired") // not 404: the client retries 404 as "not uploaded yet"
		return
	}
	f, err := os.Open(s.path(id))
	if err != nil {
		if rw.big {
			writeErr(w, http.StatusGone, "expired")
		} else {
			writeErr(w, http.StatusNotFound, "not_found")
		}
		return
	}
	defer f.Close()
	if rw.big { // multi-GB transfers must outlive any server write deadline
		_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	}
	h := w.Header()
	h.Set("Content-Type", "application/octet-stream")
	h.Set("Cache-Control", "private, no-store")
	h.Set("Content-Disposition", "attachment")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Accept-Ranges", "bytes")
	http.ServeContent(w, r, "", time.Time{}, f)
}

// remove lets the uploader delete a blob (cancelled or discarded send).
func (s *Service) remove(w http.ResponseWriter, r *http.Request, p store.Principal) {
	id, ok := store.NormUUID(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	unlock := s.lock(id)
	defer unlock()
	rw, exists, err := s.get(r.Context(), id)
	if err != nil {
		internal(w, err)
		return
	}
	if !exists || rw.uploader != p.UserID {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	// A blob that other chats hold by reference (forwards) is never dropped on one message's deletion: the server cannot tell which message
	// a delete belongs to. The purge removes it once no chat holds it any more; refs go through DELETE /api/media/{id}/ref.
	if has, err := s.hasRefs(r.Context(), id); err != nil {
		internal(w, err)
		return
	} else if has {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	// `?msg=deleted`: the uploader deleted the message that referenced the blob for everyone, so the window (which only protects a blob a
	// message may still reference, e.g. against a stray upload cancel) does not apply. Still the uploader only; the server cannot verify the claim.
	if rw.complete && rw.completedAt != nil && s.o.Now().Sub(*rw.completedAt) > refWindow && r.URL.Query().Get("msg") != "deleted" {
		writeErr(w, http.StatusConflict, "conflict") // a message may reference it by now
		return
	}
	if err := s.drop(r.Context(), id); err != nil {
		internal(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// drop deletes files first, then the row (a crash in between leaves a row that the next purge removes).
func (s *Service) drop(ctx context.Context, id string) error {
	for _, p := range []string{s.path(id), s.part(id)} {
		if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	_, err := s.o.Pool.Exec(ctx, `DELETE FROM media WHERE id=$1`, id)
	return err
}

// Result counts what Maintain removed.
type Result struct{ Purged, Stale, Tmp, Expired int }

// Maintain: (1) blobs whose chat is gone, or older than the retention window with no surviving message created within
// refWindow after the upload (a message referencing it would be that close) - i.e. referenced only by purged messages;
// (2) incomplete uploads older than StaleUpload; (3) stray temp files older than StaleUpload.
func (s *Service) Maintain(ctx context.Context, retentionDays int) (Result, error) {
	var res Result
	now := s.o.Now()
	if _, err := s.o.Pool.Exec(ctx, `DELETE FROM media_big_ledger WHERE at < $1`, now.Add(-ledgerKeep)); err != nil {
		return res, err
	}
	if err := s.expireBig(ctx, now, &res); err != nil {
		return res, err
	}
	cutoff := now.Add(-time.Duration(retentionDays) * 24 * time.Hour)
	// A blob is held by its own chat (m.chat_id, since m.created_at) and by every media_refs chat (since the ref was made). It goes when no holder is
	// live: a holder is live while its chat exists AND (it is younger than the retention window, OR a message was created within refWindow after it,
	// OR an undelivered message was created since it). Same heuristic as before, applied per holder.
	rows, err := s.o.Pool.Query(ctx, `WITH h AS (
			SELECT m.id AS mid, m.chat_id AS cid, m.created_at AS at FROM media m
			UNION ALL SELECT r.media_id, r.chat_id, r.created_at FROM media_refs r)
		SELECT m.id::text, m.complete FROM media m WHERE
		(NOT EXISTS (SELECT 1 FROM h JOIN chats c ON c.id=h.cid WHERE h.mid=m.id))
		OR (m.complete AND m.completed_at < $1
			AND NOT EXISTS (SELECT 1 FROM h JOIN chats c ON c.id=h.cid WHERE h.mid=m.id AND (
				h.at >= $1
				OR EXISTS (SELECT 1 FROM messages x WHERE x.chat_id=h.cid AND x.created_at >= h.at AND x.created_at < h.at + $3::interval)
				OR EXISTS (SELECT 1 FROM messages x WHERE x.chat_id=h.cid AND x.created_at >= h.at
					AND x.seq > COALESCE((SELECT min(delivered_seq) FROM chat_members WHERE chat_id=h.cid AND left_at IS NULL), 0)))))
		OR (NOT m.complete AND m.updated_at < $2)
		LIMIT 5000`, cutoff.Add(-24*time.Hour), now.Add(-StaleUpload), fmt.Sprintf("%d seconds", int(refWindow.Seconds())))
	if err != nil {
		return res, err
	}
	type cand struct {
		id       string
		complete bool
	}
	var cs []cand
	for rows.Next() {
		var c cand
		if err := rows.Scan(&c.id, &c.complete); err != nil {
			rows.Close()
			return res, err
		}
		cs = append(cs, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return res, err
	}
	for _, c := range cs {
		func() {
			unlock := s.lock(c.id)
			defer unlock()
			var fresh bool // a ref made after the candidate query ran (forward by reference) keeps the blob
			if err := s.o.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM media_refs WHERE media_id=$1 AND created_at >= $2)`, c.id, now).Scan(&fresh); err != nil || fresh {
				return
			}
			if err := s.drop(ctx, c.id); err != nil {
				slog.Error("media purge", "err", err)
				return
			}
			if c.complete {
				res.Purged++
			} else {
				res.Stale++
			}
		}()
	}
	ents, _ := os.ReadDir(s.tmp)
	for _, e := range ents {
		info, err := e.Info()
		if err != nil || now.Sub(info.ModTime()) < StaleUpload {
			continue
		}
		id := strings.TrimSuffix(e.Name(), ".part")
		if _, exists, err := s.get(ctx, id); err == nil && !exists {
			if os.Remove(filepath.Join(s.tmp, e.Name())) == nil {
				res.Tmp++
			}
		}
	}
	return res, nil
}

// expireBig deletes the files of big uploads whose TTL ran out and keeps the row as a tombstone (expired=true), so downloads
// answer 410; the normal purge rules remove the row later.
func (s *Service) expireBig(ctx context.Context, now time.Time, res *Result) error {
	rows, err := s.o.Pool.Query(ctx, `SELECT id::text FROM media WHERE big AND complete AND NOT expired AND expires_at <= $1 LIMIT 5000`, now)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		func() {
			unlock := s.lock(id)
			defer unlock()
			for _, p := range []string{s.path(id), s.part(id)} {
				if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
					slog.Error("media expire", "err", err)
					return
				}
			}
			if _, err := s.o.Pool.Exec(ctx, `UPDATE media SET expired=true WHERE id=$1`, id); err != nil {
				slog.Error("media expire", "err", err)
				return
			}
			res.Expired++
		}()
	}
	return nil
}

// Run calls Maintain every `every` until ctx ends.
func (s *Service) Run(ctx context.Context, retentionDays int, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r, err := s.Maintain(ctx, retentionDays)
			if err != nil {
				slog.Error("media maintenance", "err", err)
				continue
			}
			slog.Info("media maintenance", "purged", r.Purged, "stale", r.Stale, "tmp", r.Tmp, "expired", r.Expired)
		}
	}
}

// DataDir is the directory that holds the media files (the admin dashboard reports its free disk space).
func (s *Service) DataDir() string { return s.o.DataDir }
