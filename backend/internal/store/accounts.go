package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// SPK is a signed prekey.
type SPK struct {
	KeyID int32 `json:"keyId"`
	Pub   B64   `json:"pub"`
	Sig   B64   `json:"sig"`
}

// Bundle is a device's public key bundle.
type Bundle struct {
	DeviceID    string `json:"deviceId"`
	UserID      string `json:"userId"`
	IdentityPub B64    `json:"identityPub"`
	SPK         SPK    `json:"spk"`
}

// Principal is an authenticated caller.
type Principal struct {
	UserID   string
	DeviceID string
	Role     string
}

// RegisterParams describes a registration. Exactly one of InviteID / SetupToken kinds applies, or neither (open mode).
type RegisterParams struct {
	DeviceID    string
	IdentityPub []byte
	SPK         SPK
	SessionHash []byte
	InviteID    []byte // consumed (one use) when set
	// Admin bootstrap: "" (normal), "stored" (SetupHash must match settings row) or "env" (caller already checked the token).
	Setup     string
	SetupHash []byte
	// MaxUsers caps the number of enabled accounts; 0 means unlimited.
	MaxUsers int
}

// RegisterUser creates user+device+prekey+session atomically, consuming an invite use or the setup token.
func (s *Store) RegisterUser(ctx context.Context, p RegisterParams) (Principal, error) {
	var out Principal
	userID := NewUUID()
	err := s.tx(ctx, func(t pgx.Tx) error {
		role := "user"
		if p.MaxUsers > 0 {
			// Serialise the count-and-insert so parallel registrations cannot overshoot the cap.
			if _, err := t.Exec(ctx, `SELECT pg_advisory_xact_lock(7302)`); err != nil {
				return err
			}
			var n int
			if err := t.QueryRow(ctx, `SELECT count(*) FROM users WHERE disabled_at IS NULL`).Scan(&n); err != nil {
				return err
			}
			if n >= p.MaxUsers {
				return ErrUsersLimit
			}
		}
		if p.Setup != "" {
			// Serialise admin bootstrap.
			if _, err := t.Exec(ctx, `SELECT pg_advisory_xact_lock(7301)`); err != nil {
				return err
			}
			var has bool
			if err := t.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE role='admin')`).Scan(&has); err != nil {
				return err
			}
			if has {
				return ErrForbidden
			}
			if p.Setup == "stored" {
				ct, err := t.Exec(ctx, `DELETE FROM settings WHERE key=$1 AND value=$2`, SettingSetupToken, p.SetupHash)
				if err != nil {
					return err
				}
				if ct.RowsAffected() != 1 {
					return ErrForbidden
				}
			}
			role = "admin"
		}
		if _, err := t.Exec(ctx, `INSERT INTO users(id, role) VALUES($1,$2)`, userID, role); err != nil {
			return err
		}
		if _, err := t.Exec(ctx, `INSERT INTO devices(id,user_id,identity_pub) VALUES($1,$2,$3)`, p.DeviceID, userID, p.IdentityPub); err != nil {
			if isUnique(err) {
				return ErrConflict
			}
			return err
		}
		if _, err := t.Exec(ctx, `INSERT INTO signed_prekeys(device_id,key_id,pub,sig) VALUES($1,$2,$3,$4)`, p.DeviceID, p.SPK.KeyID, []byte(p.SPK.Pub), []byte(p.SPK.Sig)); err != nil {
			return err
		}
		if role == "admin" {
			if _, err := t.Exec(ctx, `DELETE FROM settings WHERE key=$1`, SettingSetupToken); err != nil {
				return err
			}
		}
		if p.InviteID != nil {
			if err := consumeInvite(ctx, t, p.InviteID, userID); err != nil {
				return err
			}
		}
		if _, err := t.Exec(ctx, `INSERT INTO sessions(token_hash,device_id,expires_at) VALUES($1,$2,now()+make_interval(days=>$3))`, p.SessionHash, p.DeviceID, SessionTTLDays); err != nil {
			return err
		}
		out = Principal{UserID: userID, DeviceID: p.DeviceID, Role: role}
		return nil
	})
	return out, err
}

// consumeInvite atomically takes one use of a live invite for userID (idempotent per user). An invite whose creator is
// admin-disabled is not live (it works again after re-enabling).
func consumeInvite(ctx context.Context, t pgx.Tx, id []byte, userID string) error {
	var already bool
	if err := t.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM invite_redemptions r JOIN invites i ON i.id=r.invite_id
		WHERE r.invite_id=$1 AND r.user_id=$2 AND i.revoked_at IS NULL AND i.expires_at>now()
		AND NOT EXISTS(SELECT 1 FROM users cu WHERE cu.id=i.created_by AND cu.disabled_at IS NOT NULL))`, id, userID).Scan(&already); err != nil {
		return err
	}
	if already {
		return nil
	}
	ct, err := t.Exec(ctx, `UPDATE invites SET uses=uses+1 WHERE id=$1 AND revoked_at IS NULL AND expires_at>now() AND uses<max_uses
		AND NOT EXISTS(SELECT 1 FROM users cu WHERE cu.id=invites.created_by AND cu.disabled_at IS NOT NULL)`, id)
	if err != nil {
		return err
	}
	if ct.RowsAffected() != 1 {
		return ErrInviteInvalid
	}
	_, err = t.Exec(ctx, `INSERT INTO invite_redemptions(invite_id,user_id) VALUES($1,$2)`, id, userID)
	return err
}

// DeviceAuth is what login needs about a device.
type DeviceAuth struct {
	UserID      string
	IdentityPub []byte
	Disabled    bool
	Retired     bool // the device was replaced by a rebind (continuity link): it can no longer log in
}

// DeviceAuthInfo loads a device for challenge verification.
func (s *Store) DeviceAuthInfo(ctx context.Context, deviceID string) (DeviceAuth, error) {
	var d DeviceAuth
	var dis, ret *time.Time
	err := s.Pool.QueryRow(ctx, `SELECT d.user_id, d.identity_pub, u.disabled_at, d.retired_at FROM devices d JOIN users u ON u.id=d.user_id WHERE d.id=$1`, deviceID).Scan(&d.UserID, &d.IdentityPub, &dis, &ret)
	if isNoRows(err) {
		return d, ErrNotFound
	}
	d.Disabled, d.Retired = dis != nil, ret != nil
	return d, err
}

// CreateSession stores a new session token hash.
func (s *Store) CreateSession(ctx context.Context, deviceID string, hash []byte) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO sessions(token_hash,device_id,expires_at) VALUES($1,$2,now()+make_interval(days=>$3))`, hash, deviceID, SessionTTLDays)
	return err
}

// LookupSession resolves a token hash, sliding the expiry (at most once per hour) and the last-seen day.
// bumped reports that the expiry moved so the caller can refresh the cookie.
func (s *Store) LookupSession(ctx context.Context, hash []byte) (p Principal, bumped bool, err error) {
	var dis *time.Time
	err = s.Pool.QueryRow(ctx, `SELECT d.id, d.user_id, u.role, u.disabled_at FROM sessions s
		JOIN devices d ON d.id=s.device_id JOIN users u ON u.id=d.user_id
		WHERE s.token_hash=$1 AND s.expires_at>now() AND d.retired_at IS NULL`, hash).Scan(&p.DeviceID, &p.UserID, &p.Role, &dis)
	if isNoRows(err) {
		return p, false, ErrNotFound
	}
	if err != nil {
		return p, false, err
	}
	if dis != nil {
		return p, false, ErrDisabled
	}
	ct, err := s.Pool.Exec(ctx, `UPDATE sessions SET expires_at=now()+make_interval(days=>$2)
		WHERE token_hash=$1 AND expires_at < now()+make_interval(days=>$2)-interval '1 hour'`, hash, SessionTTLDays)
	if err != nil {
		return p, false, err
	}
	bumped = ct.RowsAffected() == 1
	_, err = s.Pool.Exec(ctx, `UPDATE devices SET last_seen_day=current_date WHERE id=$1 AND last_seen_day<>current_date`, p.DeviceID)
	return p, bumped, err
}

// DeleteSession removes one session (logout). The device's Web Push subscription goes with it: a logged-out browser must not
// keep receiving wake-ups for the account.
func (s *Store) DeleteSession(ctx context.Context, hash []byte) error {
	return s.tx(ctx, func(t pgx.Tx) error {
		if _, err := t.Exec(ctx, `DELETE FROM push_subscriptions WHERE device_id IN (SELECT device_id FROM sessions WHERE token_hash=$1)`, hash); err != nil {
			return err
		}
		_, err := t.Exec(ctx, `DELETE FROM sessions WHERE token_hash=$1`, hash)
		return err
	})
}

// PutSPK stores a new signed prekey (upsert on identical id is a conflict).
func (s *Store) PutSPK(ctx context.Context, deviceID string, k SPK) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO signed_prekeys(device_id,key_id,pub,sig) VALUES($1,$2,$3,$4)`, deviceID, k.KeyID, []byte(k.Pub), []byte(k.Sig))
	if isUnique(err) {
		return ErrConflict
	}
	return err
}

// Bundle returns the latest bundle of a device (no authorisation here).
func (s *Store) Bundle(ctx context.Context, deviceID string) (Bundle, error) {
	return loadBundle(ctx, s.Pool, deviceID)
}

type queryer interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func loadBundle(ctx context.Context, q queryer, deviceID string) (Bundle, error) {
	var b Bundle
	var pub, sig []byte
	var ik []byte
	err := q.QueryRow(ctx, `SELECT d.id, d.user_id, d.identity_pub, k.key_id, k.pub, k.sig FROM devices d
		JOIN signed_prekeys k ON k.device_id=d.id WHERE d.id=$1 AND d.retired_at IS NULL ORDER BY k.created_at DESC, k.key_id DESC LIMIT 1`, deviceID).
		Scan(&b.DeviceID, &b.UserID, &ik, &b.SPK.KeyID, &pub, &sig)
	if isNoRows(err) {
		return b, ErrNotFound
	}
	b.IdentityPub, b.SPK.Pub, b.SPK.Sig = ik, pub, sig
	return b, err
}

// DeviceOfUser returns the id of a user's ACTIVE device.
func (s *Store) DeviceOfUser(ctx context.Context, userID string) (string, error) {
	var id string
	err := s.Pool.QueryRow(ctx, `SELECT id FROM devices WHERE user_id=$1 AND retired_at IS NULL`, userID).Scan(&id)
	if isNoRows(err) {
		return "", ErrNotFound
	}
	return id, err
}

// SharesChat reports whether two users are both active members of one chat.
func (s *Store) SharesChat(ctx context.Context, a, b string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members x JOIN chat_members y ON y.chat_id=x.chat_id
		WHERE x.user_id=$1 AND y.user_id=$2 AND x.left_at IS NULL AND y.left_at IS NULL)`, a, b).Scan(&ok)
	return ok, err
}

// SharesDirectChat reports whether two users are both active members of a DIRECT chat (calls are 1:1 only).
func (s *Store) SharesDirectChat(ctx context.Context, a, b string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members x JOIN chat_members y ON y.chat_id=x.chat_id
		JOIN chats c ON c.id=x.chat_id
		WHERE c.kind='direct' AND x.user_id=$1 AND y.user_id=$2 AND x.left_at IS NULL AND y.left_at IS NULL)`, a, b).Scan(&ok)
	return ok, err
}

// AdminExists reports whether any admin account exists.
func (s *Store) AdminExists(ctx context.Context) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE role='admin')`).Scan(&ok)
	return ok, err
}

// UserRow is an admin-visible user.
type UserRow struct {
	ID         string     `json:"id"`
	Role       string     `json:"role"`
	DeviceID   string     `json:"deviceId"`
	Label      *string    `json:"label"`
	DisabledAt *time.Time `json:"disabledAt"`
	DeletedAt  *time.Time `json:"deletedAt"`
	CreatedAt  time.Time  `json:"createdAt"`
	LastSeen   string     `json:"lastSeenDay"`
}

// ListUsers lists all accounts.
func (s *Store) ListUsers(ctx context.Context) ([]UserRow, error) {
	rows, err := s.Pool.Query(ctx, `SELECT u.id, u.role, d.id, u.admin_label, u.disabled_at, u.deleted_at, u.created_at, d.last_seen_day::text
		FROM users u JOIN devices d ON d.user_id=u.id AND d.retired_at IS NULL ORDER BY u.created_at, u.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserRow{}
	for rows.Next() {
		var u UserRow
		if err := rows.Scan(&u.ID, &u.Role, &u.DeviceID, &u.Label, &u.DisabledAt, &u.DeletedAt, &u.CreatedAt, &u.LastSeen); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// SetDisabled disables or re-enables a user; disabling revokes all sessions.
func (s *Store) SetDisabled(ctx context.Context, userID string, disabled bool) error {
	return s.tx(ctx, func(t pgx.Tx) error {
		var ct int64
		if disabled {
			var role string
			if err := t.QueryRow(ctx, `SELECT role FROM users WHERE id=$1 FOR NO KEY UPDATE`, userID).Scan(&role); err != nil {
				if isNoRows(err) {
					return ErrNotFound
				}
				return err
			}
			if role == "admin" {
				if err := refuseLastAdmin(ctx, t, userID); err != nil {
					return err
				}
			}
			c, err := t.Exec(ctx, `UPDATE users SET disabled_at=COALESCE(disabled_at,now()) WHERE id=$1`, userID)
			if err != nil {
				return err
			}
			ct = c.RowsAffected()
			if _, err := t.Exec(ctx, `DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE user_id=$1)`, userID); err != nil {
				return err
			}
			if _, err := t.Exec(ctx, `DELETE FROM push_subscriptions WHERE user_id=$1`, userID); err != nil {
				return err
			}
		} else {
			c, err := t.Exec(ctx, `UPDATE users SET disabled_at=NULL WHERE id=$1 AND deleted_at IS NULL`, userID)
			if err != nil {
				return err
			}
			ct = c.RowsAffected()
			if ct == 0 {
				var del bool
				if err := t.QueryRow(ctx, `SELECT deleted_at IS NOT NULL FROM users WHERE id=$1`, userID).Scan(&del); err == nil && del {
					return ErrDeleted
				}
			}
		}
		if ct == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// LeftChat is one chat a deleted account left, with the member promoted to group admin (or "").
type LeftChat struct{ ChatID, Promoted string }

// DeleteAccount is self-service account deletion, in one transaction: leave every active chat exactly like Leave (reusing
// leaveTx), revoke the invites the user created, drop sessions, push subscriptions and queued to-device messages, then mark
// the account disabled (frees the MAX_USERS seat, blocks login) and deleted. The last enabled admin is refused with
// ErrLastAdmin. A concurrent second delete finds the account already disabled and gets ErrDisabled.
func (s *Store) DeleteAccount(ctx context.Context, userID string) (left []LeftChat, err error) {
	err = s.tx(ctx, func(t pgx.Tx) error {
		left = nil
		var role string
		var dis *time.Time
		// The row lock serialises concurrent deletes/disables of the same user. NO KEY UPDATE (not UPDATE): FK inserts take KEY SHARE
		// on this row (e.g. invited_by) and must not conflict. Lock order everywhere: user row, admin advisory lock, chat rows.
		if err := t.QueryRow(ctx, `SELECT role, disabled_at FROM users WHERE id=$1 FOR NO KEY UPDATE`, userID).Scan(&role, &dis); err != nil {
			if isNoRows(err) {
				return ErrNotFound
			}
			return err
		}
		if dis != nil {
			return ErrDisabled
		}
		if role == "admin" {
			if err := refuseLastAdmin(ctx, t, userID); err != nil {
				return err
			}
		}
		rows, err := t.Query(ctx, `SELECT chat_id FROM chat_members WHERE user_id=$1 AND left_at IS NULL ORDER BY chat_id`, userID)
		if err != nil {
			return err
		}
		var chats []string
		for rows.Next() {
			var c string
			if err := rows.Scan(&c); err != nil {
				rows.Close()
				return err
			}
			chats = append(chats, c)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, c := range chats {
			promoted, err := leaveTx(ctx, t, c, userID)
			if errors.Is(err, ErrNotMember) { // left concurrently through the regular route
				continue
			}
			if err != nil {
				return err
			}
			left = append(left, LeftChat{ChatID: c, Promoted: promoted})
		}
		for _, q := range []string{
			`UPDATE invites SET revoked_at=COALESCE(revoked_at, now()) WHERE created_by=$1`,
			`DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE user_id=$1)`,
			`DELETE FROM push_subscriptions WHERE user_id=$1`,
			`DELETE FROM recovery_keys WHERE user_id=$1`,
			`DELETE FROM restore_tokens WHERE user_id=$1`,
			`DELETE FROM move_sessions WHERE user_id=$1`,
			`DELETE FROM device_messages WHERE recipient_device_id IN (SELECT id FROM devices WHERE user_id=$1)`,
			`UPDATE users SET disabled_at=now(), deleted_at=now() WHERE id=$1`,
		} {
			if _, err := t.Exec(ctx, q, userID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		left = nil
	}
	return left, err
}

// refuseLastAdmin serialises admin removals (delete/disable) on an advisory lock, so two admins removing each other at once
// cannot both see the other as "still there", and returns ErrLastAdmin if no other enabled admin exists. The caller already
// holds the target's user row lock (lock order: user row, advisory lock, chat rows).
func refuseLastAdmin(ctx context.Context, t pgx.Tx, userID string) error {
	if _, err := t.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('self-hosted-chat:admin-removal'))`); err != nil {
		return err
	}
	var others int
	if err := t.QueryRow(ctx, `SELECT count(*) FROM users WHERE role='admin' AND disabled_at IS NULL AND id<>$1`, userID).Scan(&others); err != nil {
		return err
	}
	if others == 0 {
		return ErrLastAdmin
	}
	return nil
}

// requireEnabledUser locks the user row FOR SHARE and fails with ErrDisabled if the account is disabled or deleted. Membership-
// creating transactions call it FIRST (before taking chat locks): it conflicts with the NO KEY UPDATE that DeleteAccount and
// SetDisabled hold, so a request that passed the auth guard just before a deletion cannot re-add the deleted user.
func requireEnabledUser(ctx context.Context, t pgx.Tx, userID string) error {
	var one int
	err := t.QueryRow(ctx, `SELECT 1 FROM users WHERE id=$1 AND disabled_at IS NULL FOR SHARE`, userID).Scan(&one)
	if isNoRows(err) {
		return ErrDisabled
	}
	return err
}
