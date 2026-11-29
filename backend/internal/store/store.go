// Package store holds all SQL for the chat server. It treats envelopes, payloads and keys as opaque bytes.
package store

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Sentinel errors mapped to API error codes by callers.
var (
	ErrNotFound      = errors.New("not found")
	ErrNotMember     = errors.New("not a member")
	ErrConflict      = errors.New("conflict")
	ErrUsersLimit    = errors.New("users limit reached")
	ErrForbidden     = errors.New("forbidden")
	ErrInviteInvalid = errors.New("invite invalid")
	ErrChatFull      = errors.New("chat full")
	ErrCursor        = errors.New("cursor beyond last seq")
	ErrQueueFull     = errors.New("queue full")
	ErrDisabled      = errors.New("account disabled")
	ErrLastAdmin     = errors.New("last enabled admin")
	ErrDeleted       = errors.New("account deleted")
)

// Limits enforced by the store.
const (
	MaxGroupMembers   = 50
	MaxPendingDM      = 1000
	PageSize          = 500
	MaxBatchBytes     = 1 << 20 // soft cap on envelope bytes per msgs frame
	SessionTTLDays    = 90
	SettingRegMode    = "registration_mode"
	SettingSetupToken = "setup_token_hash"
)

// Store wraps the pgx pool.
type Store struct{ Pool *pgxpool.Pool }

// New returns a Store on pool.
func New(pool *pgxpool.Pool) *Store { return &Store{Pool: pool} }

// B64 is a byte slice that marshals as unpadded base64url (the wire format for all binary fields).
type B64 []byte

func (b B64) MarshalJSON() ([]byte, error) {
	return json.Marshal(base64.RawURLEncoding.EncodeToString(b))
}

func (b *B64) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	d, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return err
	}
	*b = d
	return nil
}

var uuidRe = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// NormUUID validates and lower-cases a textual UUID.
func NormUUID(s string) (string, bool) {
	if !uuidRe.MatchString(s) {
		return "", false
	}
	return strings.ToLower(s), true
}

func isUnique(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505"
}

func isNoRows(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

// tx runs fn in a transaction, committing on nil error.
func (s *Store) tx(ctx context.Context, fn func(pgx.Tx) error) error {
	t, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = t.Rollback(context.Background()) }()
	if err := fn(t); err != nil {
		return err
	}
	return t.Commit(ctx)
}

// GetSetting returns a settings value.
func (s *Store) GetSetting(ctx context.Context, key string) ([]byte, bool, error) {
	var v []byte
	err := s.Pool.QueryRow(ctx, `SELECT value FROM settings WHERE key=$1`, key).Scan(&v)
	if isNoRows(err) {
		return nil, false, nil
	}
	return v, err == nil, err
}

// SetSetting upserts a settings value.
func (s *Store) SetSetting(ctx context.Context, key string, v []byte) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, key, v)
	return err
}

// NewUUID returns a random (v4) UUID string.
func NewUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// RegistrationMode returns the admin-configured registration mode, or def when unset.
func (s *Store) RegistrationMode(ctx context.Context, def string) string {
	v, ok, err := s.GetSetting(ctx, SettingRegMode)
	if err != nil || !ok {
		return def
	}
	return string(v)
}

// DeleteSetting removes a settings key.
func (s *Store) DeleteSetting(ctx context.Context, key string) error {
	_, err := s.Pool.Exec(ctx, `DELETE FROM settings WHERE key=$1`, key)
	return err
}
