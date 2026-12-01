package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// QR move rendezvous (docs/PROTOCOL.md section 16). The table holds public keys and opaque ciphertext only. Errors from these
// functions are reduced to their SQLSTATE: a pgx message could quote a failing row (answer, package).

// Move limits and states.
const (
	MoveTTL        = 10 * time.Minute
	MaxMoveAnswer  = 512
	MaxMovePackage = 8 << 20
)

// MaxMoveSessions caps the unexpired rows (a var so tests can lower it).
var MaxMoveSessions = 2000

// Move states.
const (
	MoveOpen      = "open"
	MoveOffered   = "offered"
	MoveAnswered  = "answered"
	MoveCommitted = "committed"
)

var (
	ErrMoveBadState = errors.New("move session is not in the required state")
	ErrMoveBusy     = errors.New("the user already has a live move session")
	ErrMoveFull     = errors.New("too many live move sessions")
)

func sanitizeMove(err error) error {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return fmt.Errorf("move tables: sqlstate %s", pe.Code)
	}
	return err
}

// MoveRow is a live (unexpired) move session as seen by its parties.
type MoveRow struct {
	TokenHash        []byte
	State            string
	UserID, DeviceID string // empty until offered
	EOld, Answer     []byte
	Expires          time.Time
}

// CreateMove inserts an open session. ErrConflict: the rid exists (live). ErrMoveFull: the global cap is reached.
func (s *Store) CreateMove(ctx context.Context, rid, tokenHash []byte) (time.Time, error) {
	var exp time.Time
	err := s.tx(ctx, func(t pgx.Tx) error {
		if _, err := t.Exec(ctx, `SELECT pg_advisory_xact_lock(7035001)`); err != nil { // serialises the cap check
			return err
		}
		if _, err := t.Exec(ctx, `DELETE FROM move_sessions WHERE expires_at<=now()`); err != nil {
			return err
		}
		var n int
		if err := t.QueryRow(ctx, `SELECT count(*) FROM move_sessions`).Scan(&n); err != nil {
			return err
		}
		if n >= MaxMoveSessions {
			return ErrMoveFull
		}
		err := t.QueryRow(ctx, `INSERT INTO move_sessions(id,token_hash,state,expires_at) VALUES($1,$2,'open',now()+make_interval(secs=>$3)) RETURNING expires_at`,
			rid, tokenHash, MoveTTL.Seconds()).Scan(&exp)
		if isUnique(err) {
			return ErrConflict
		}
		return err
	})
	return exp, sanitizeMove(err)
}

// GetMove returns the live session or ErrNotFound (unknown or expired).
func (s *Store) GetMove(ctx context.Context, rid []byte) (MoveRow, error) {
	var m MoveRow
	var u, d *string
	err := s.Pool.QueryRow(ctx, `SELECT token_hash,state,user_id::text,device_id::text,e_old,answer,expires_at FROM move_sessions WHERE id=$1 AND expires_at>now()`, rid).
		Scan(&m.TokenHash, &m.State, &u, &d, &m.EOld, &m.Answer, &m.Expires)
	if isNoRows(err) {
		return m, ErrNotFound
	}
	if u != nil {
		m.UserID = *u
	}
	if d != nil {
		m.DeviceID = *d
	}
	return m, sanitizeMove(err)
}

// OfferMove binds the open session to the caller's active device. ErrNotFound (unknown/expired), ErrMoveBadState (not open),
// ErrDisabled/ErrDeviceNotActive, ErrMoveBusy (the user has another live session).
func (s *Store) OfferMove(ctx context.Context, rid []byte, userID, deviceID string, eOld []byte) error {
	userID, deviceID = strings.ToLower(userID), strings.ToLower(deviceID)
	return sanitizeMove(s.tx(ctx, func(t pgx.Tx) error {
		var dis *time.Time
		if err := t.QueryRow(ctx, `SELECT disabled_at FROM users WHERE id=$1 FOR NO KEY UPDATE`, userID).Scan(&dis); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return err
		}
		if dis != nil {
			return ErrDisabled
		}
		var one int
		if err := t.QueryRow(ctx, `SELECT 1 FROM devices WHERE id=$1 AND user_id=$2 AND retired_at IS NULL`, deviceID, userID).Scan(&one); err != nil {
			if isNoRows(err) {
				return ErrDeviceNotActive
			}
			return err
		}
		var state string
		if err := t.QueryRow(ctx, `SELECT state FROM move_sessions WHERE id=$1 AND expires_at>now() FOR UPDATE`, rid).Scan(&state); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return err
		}
		if state != MoveOpen {
			return ErrMoveBadState
		}
		var busy bool
		if err := t.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM move_sessions WHERE user_id=$1 AND expires_at>now() AND id<>$2)`, userID, rid).Scan(&busy); err != nil {
			return err
		}
		if busy {
			return ErrMoveBusy
		}
		_, err := t.Exec(ctx, `UPDATE move_sessions SET state='offered', user_id=$2, device_id=$3, e_old=$4 WHERE id=$1`, rid, userID, deviceID, eOld)
		return err
	}))
}

// AnswerMove stores the new device's sealed answer: only offered -> answered, once.
func (s *Store) AnswerMove(ctx context.Context, rid, answer []byte) error {
	ct, err := s.Pool.Exec(ctx, `UPDATE move_sessions SET state='answered', answer=$2 WHERE id=$1 AND state='offered' AND expires_at>now()`, rid, answer)
	if err != nil {
		return sanitizeMove(err)
	}
	if ct.RowsAffected() == 0 {
		return ErrMoveBadState
	}
	return nil
}

// CommitMove runs the rebind (kind move; p.UserID/p.OldDeviceID are the caller's) and stores the package in ONE transaction.
// Refusals leave nothing changed: ErrNotFound (unknown/expired/not the offerer), ErrMoveBadState (not answered), and every
// RebindDevice error (ErrLinkMismatch, ErrLinkSignature, ErrLinkTime, ErrBadSPK, ErrDeviceNotActive, ErrConflict, ErrDisabled).
func (s *Store) CommitMove(ctx context.Context, rid []byte, p RebindParams, pkg []byte) error {
	p.Kind, p.SessionHash = "move", nil
	return sanitizeMove(s.tx(ctx, func(t pgx.Tx) error {
		// Lock order as in OfferMove: user row first, then the session row.
		var dis *time.Time
		if err := t.QueryRow(ctx, `SELECT disabled_at FROM users WHERE id=$1 FOR NO KEY UPDATE`, strings.ToLower(p.UserID)).Scan(&dis); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return err
		}
		if dis != nil {
			return ErrDisabled
		}
		var state string
		var u, d *string
		if err := t.QueryRow(ctx, `SELECT state,user_id::text,device_id::text FROM move_sessions WHERE id=$1 AND expires_at>now() FOR UPDATE`, rid).Scan(&state, &u, &d); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return err
		}
		if u == nil || d == nil || *u != strings.ToLower(p.UserID) || *d != strings.ToLower(p.OldDeviceID) {
			return ErrNotFound
		}
		if state != MoveAnswered {
			return ErrMoveBadState
		}
		if err := rebindTx(ctx, t, p); err != nil {
			return err
		}
		_, err := t.Exec(ctx, `UPDATE move_sessions SET state='committed', package=$2, expires_at=now()+make_interval(secs=>$3) WHERE id=$1`, rid, pkg, MoveTTL.Seconds())
		return err
	}))
}

// TakeMovePackage returns the package of a committed session and deletes the whole row in the same statement (single read).
func (s *Store) TakeMovePackage(ctx context.Context, rid []byte) ([]byte, error) {
	var pkg []byte
	err := s.Pool.QueryRow(ctx, `DELETE FROM move_sessions WHERE id=$1 AND state='committed' AND package IS NOT NULL AND expires_at>now() RETURNING package`, rid).Scan(&pkg)
	if isNoRows(err) {
		return nil, ErrNotFound
	}
	return pkg, sanitizeMove(err)
}

// DeleteMove removes a session. With onlyBeforeCommit (the old device's session mode) a committed row is kept.
func (s *Store) DeleteMove(ctx context.Context, rid []byte, onlyBeforeCommit bool) error {
	q := `DELETE FROM move_sessions WHERE id=$1`
	if onlyBeforeCommit {
		q += ` AND state<>'committed'`
	}
	_, err := s.Pool.Exec(ctx, q, rid)
	return sanitizeMove(err)
}

// MoveCommitPrecheck is the cheap part of CommitMove, run before the request body is read: the session exists, is unexpired,
// is bound to this user and device (else ErrNotFound) and is `answered` (else ErrMoveBadState).
func (s *Store) MoveCommitPrecheck(ctx context.Context, rid []byte, userID, deviceID string) error {
	m, err := s.GetMove(ctx, rid)
	if err != nil {
		return err
	}
	if !strings.EqualFold(m.UserID, userID) || !strings.EqualFold(m.DeviceID, deviceID) || m.UserID == "" {
		return ErrNotFound
	}
	if m.State != MoveAnswered {
		return ErrMoveBadState
	}
	return nil
}
