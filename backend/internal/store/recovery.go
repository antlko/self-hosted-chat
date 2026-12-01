package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"self-hosted-chat/internal/continuity"
)

// RestoreTokenTTL is how long an admin restore token stays valid.
const RestoreTokenTTL = 24 * time.Hour

// ErrBadAttestation: the recovery-key attestation does not match the caller or its signature is wrong.
var ErrBadAttestation = errors.New("recovery attestation invalid")

// sanitize strips a database error down to its SQLSTATE: pgx messages may quote the failing row (locator hash, blob), and
// these tables must never reach a log or a response.
func sanitize(err error) error {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return fmt.Errorf("recovery tables: sqlstate %s", pe.Code)
	}
	return err
}

// LocatorHash is SHA-256(locator): the only form of the locator the database ever holds.
func LocatorHash(locator []byte) []byte { h := sha256.Sum256(locator); return h[:] }

// TokenHash is SHA-256 of a restore token's raw bytes.
func TokenHash(token []byte) []byte { h := sha256.Sum256(token); return h[:] }

// RecoveryParams is a recovery-key registration made by the user's active device.
type RecoveryParams struct {
	LocatorHash []byte // SHA-256(locator), 32 B
	RKPub       []byte // 65 B
	RKA, RKASig []byte // 106 B, 64 B
	Blob        []byte // 1..512 B, opaque
}

// PutRecovery verifies the attestation against the caller's ACTIVE device (userId, deviceId, RK_pub, signature under that
// device's identity key) and stores it, replacing an earlier row of the user. ErrConflict: the locator belongs to another user.
func (s *Store) PutRecovery(ctx context.Context, userID, deviceID string, p RecoveryParams) (time.Time, error) {
	user, ok1 := UUIDBytes(userID)
	dev, ok2 := UUIDBytes(deviceID)
	if !ok1 || !ok2 {
		return time.Time{}, ErrBadAttestation
	}
	userID, deviceID = strings.ToLower(userID), strings.ToLower(deviceID)
	var created time.Time
	err := s.tx(ctx, func(t pgx.Tx) error {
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
		var ik []byte
		if err := t.QueryRow(ctx, `SELECT identity_pub FROM devices WHERE id=$1 AND user_id=$2 AND retired_at IS NULL`, deviceID, userID).Scan(&ik); err != nil {
			if isNoRows(err) {
				return ErrDeviceNotActive
			}
			return err
		}
		a, err := continuity.ParseRKA(p.RKA)
		if err != nil || a.UserID != user || a.DeviceID != dev || !bytes.Equal(a.RKPub, p.RKPub) || !continuity.ValidPub(p.RKPub) {
			return ErrBadAttestation
		}
		if !continuity.VerifyRKA(ik, p.RKA, p.RKASig) {
			return ErrBadAttestation
		}
		err = t.QueryRow(ctx, `INSERT INTO recovery_keys(user_id,locator_hash,rk_pub,rka,rka_sig,blob) VALUES($1,$2,$3,$4,$5,$6)
			ON CONFLICT (user_id) DO UPDATE SET locator_hash=EXCLUDED.locator_hash, rk_pub=EXCLUDED.rk_pub, rka=EXCLUDED.rka,
			rka_sig=EXCLUDED.rka_sig, blob=EXCLUDED.blob, created_at=now() RETURNING created_at`,
			userID, p.LocatorHash, p.RKPub, p.RKA, p.RKASig, p.Blob).Scan(&created)
		if isUnique(err) {
			return ErrConflict
		}
		return sanitize(err)
	})
	return created, err
}

// RecoveryInfo reports whether the user has a recovery row and when it was created.
func (s *Store) RecoveryInfo(ctx context.Context, userID string) (exists bool, created time.Time, err error) {
	err = s.Pool.QueryRow(ctx, `SELECT created_at FROM recovery_keys WHERE user_id=$1`, userID).Scan(&created)
	if isNoRows(err) {
		return false, time.Time{}, nil
	}
	return err == nil, created, sanitize(err)
}

// DeleteRecovery removes the user's recovery row (idempotent).
func (s *Store) DeleteRecovery(ctx context.Context, userID string) error {
	_, err := s.Pool.Exec(ctx, `DELETE FROM recovery_keys WHERE user_id=$1`, userID)
	return sanitize(err)
}

// RecoveryRow is what `recovery/start` needs.
type RecoveryRow struct {
	UserID, ActiveDeviceID string
	RKPub, Blob            []byte
}

// RecoveryByLocator finds the row for a locator hash. Rows of disabled or deleted users are ErrNotFound (a miss is
// indistinguishable from "no such code"). The lookup is one indexed query whether or not it hits.
func (s *Store) RecoveryByLocator(ctx context.Context, locatorHash []byte) (RecoveryRow, error) {
	var r RecoveryRow
	err := s.Pool.QueryRow(ctx, `SELECT r.user_id, d.id, r.rk_pub, r.blob FROM recovery_keys r
		JOIN users u ON u.id=r.user_id AND u.disabled_at IS NULL AND u.deleted_at IS NULL
		JOIN devices d ON d.user_id=r.user_id AND d.retired_at IS NULL
		WHERE r.locator_hash=$1`, locatorHash).Scan(&r.UserID, &r.ActiveDeviceID, &r.RKPub, &r.Blob)
	if isNoRows(err) {
		return r, ErrNotFound
	}
	return r, sanitize(err)
}

// RecoverDevice is the recovery rebind in ONE transaction: the row for locatorHash is locked, must still hold expectRKPub (the key the
// caller verified the recovery signature with), its rka/rkaSig are stored with the link, the device is rebound (RebindDevice
// rules), a session for the new device is created if p.SessionHash is set, and the recovery row is deleted (single use).
// p.UserID/OldDeviceID/Kind/RKA/RKASig are taken from the row; the caller's values are overwritten.
func (s *Store) RecoverDevice(ctx context.Context, locatorHash, expectRKPub []byte, p RebindParams) (Principal, error) {
	var out Principal
	err := s.tx(ctx, func(t pgx.Tx) error {
		// Lock order as everywhere: user row first (PutRecovery does the same), then the recovery row.
		var user string
		if err := t.QueryRow(ctx, `SELECT user_id FROM recovery_keys WHERE locator_hash=$1`, locatorHash).Scan(&user); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return sanitize(err)
		}
		if _, err := t.Exec(ctx, `SELECT 1 FROM users WHERE id=$1 FOR NO KEY UPDATE`, user); err != nil {
			return err
		}
		var rkPub, rka, rkaSig []byte
		if err := t.QueryRow(ctx, `SELECT user_id, rk_pub, rka, rka_sig FROM recovery_keys WHERE locator_hash=$1 FOR UPDATE`, locatorHash).Scan(&user, &rkPub, &rka, &rkaSig); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return sanitize(err)
		}
		if subtle.ConstantTimeCompare(rkPub, expectRKPub) != 1 {
			return ErrNotFound // replaced between lookup and now
		}
		var deleted *time.Time
		var role string
		if err := t.QueryRow(ctx, `SELECT deleted_at, role FROM users WHERE id=$1`, user).Scan(&deleted, &role); err != nil {
			return err
		}
		if deleted != nil {
			return ErrDeleted
		}
		p.UserID, p.Kind, p.RKA, p.RKASig = user, "recovery", rka, rkaSig
		if err := t.QueryRow(ctx, `SELECT id FROM devices WHERE user_id=$1 AND retired_at IS NULL`, user).Scan(&p.OldDeviceID); err != nil {
			if isNoRows(err) {
				return ErrDeviceNotActive
			}
			return err
		}
		if err := rebindTx(ctx, t, p); err != nil {
			return err
		}
		if _, err := t.Exec(ctx, `DELETE FROM recovery_keys WHERE user_id=$1`, user); err != nil {
			return err
		}
		out = Principal{UserID: user, DeviceID: strings.ToLower(p.NewDeviceID), Role: role}
		return nil
	})
	return out, err
}

// CreateRestoreToken stores the hash of a new admin restore token for target (replacing a pending one). ErrNotFound for an
// unknown user, ErrDisabled for a disabled or deleted one.
func (s *Store) CreateRestoreToken(ctx context.Context, adminID, target string, tokenHash []byte, ttl time.Duration) (time.Time, error) {
	var expires time.Time
	err := s.tx(ctx, func(t pgx.Tx) error {
		var dis *time.Time
		if err := t.QueryRow(ctx, `SELECT disabled_at FROM users WHERE id=$1 FOR KEY SHARE`, target).Scan(&dis); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return err
		}
		if dis != nil { // deleted accounts are disabled too
			return ErrDisabled
		}
		err := t.QueryRow(ctx, `INSERT INTO restore_tokens(user_id,token_hash,created_by,expires_at) VALUES($1,$2,$3,now()+make_interval(secs=>$4))
			ON CONFLICT (user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash, created_by=EXCLUDED.created_by, expires_at=EXCLUDED.expires_at
			RETURNING expires_at`, target, tokenHash, adminID, ttl.Seconds()).Scan(&expires)
		return sanitize(err)
	})
	return expires, err
}

// RestoreParams is a restore completion: the new device replaces the active one, authorised only by the token.
type RestoreParams struct {
	TokenHash      []byte
	NewDeviceID    string
	NewIdentityPub []byte
	SPK            SPK
	SessionHash    []byte
}

// RestoreDevice consumes a valid restore token and rebinds its user to the new device: the active device is retired, the new one
// inserted with a session, and NO device_links row is written, so peers see an ordinary (blocking) key change. Unknown or expired
// token: ErrNotFound. The user keeps the same role and stays enabled, so this can never remove the last enabled admin.
func (s *Store) RestoreDevice(ctx context.Context, p RestoreParams) (Principal, error) {
	var out Principal
	newID, ok := UUIDBytes(p.NewDeviceID)
	if !ok || !continuity.ValidPub(p.NewIdentityPub) {
		return out, ErrLinkMismatch
	}
	newDev := strings.ToLower(p.NewDeviceID)
	err := s.tx(ctx, func(t pgx.Tx) error {
		// Single use: the DELETE takes the row lock; a concurrent completion finds nothing.
		var user string
		var stored []byte
		if err := t.QueryRow(ctx, `DELETE FROM restore_tokens WHERE token_hash=$1 AND expires_at>now() RETURNING user_id, token_hash`, p.TokenHash).Scan(&user, &stored); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return sanitize(err)
		}
		if subtle.ConstantTimeCompare(stored, p.TokenHash) != 1 {
			return ErrNotFound
		}
		var dis *time.Time
		var role string
		if err := t.QueryRow(ctx, `SELECT disabled_at, role FROM users WHERE id=$1 FOR NO KEY UPDATE`, user).Scan(&dis, &role); err != nil {
			return err
		}
		if dis != nil {
			return ErrDisabled
		}
		var oldDev string
		if err := t.QueryRow(ctx, `SELECT id FROM devices WHERE user_id=$1 AND retired_at IS NULL FOR UPDATE`, user).Scan(&oldDev); err != nil {
			if isNoRows(err) {
				return ErrDeviceNotActive
			}
			return err
		}
		if !continuity.CheckSPK(newID, p.NewIdentityPub, p.SPK.KeyID, p.SPK.Pub, p.SPK.Sig) {
			return ErrBadSPK
		}
		if err := swapDevice(ctx, t, user, oldDev, newDev, p.NewIdentityPub, p.SPK, p.SessionHash); err != nil {
			return err
		}
		out = Principal{UserID: user, DeviceID: newDev, Role: role}
		return nil
	})
	return out, err
}
