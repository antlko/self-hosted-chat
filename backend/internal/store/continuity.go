package store

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"self-hosted-chat/internal/continuity"
)

// Rebind refusals (typed so later endpoints can map them to API codes).
var (
	ErrDeviceNotActive = errors.New("old device is not the user's active device")
	ErrLinkMismatch    = errors.New("link is malformed or does not match the request")
	ErrLinkSignature   = errors.New("link signature or attestation invalid")
	ErrLinkTime        = errors.New("link timestamp not after the previous link or too far in the future")
	ErrBadSPK          = errors.New("signed prekey invalid")
)

// Link limits when publishing (docs/PROTOCOL.md "Continuity links").
const (
	MaxLinksPerUser = 8
	LinkMaxAgeDays  = 400
)

// MemberLink is one continuity link as published in member records. Kind is "move" or "recovery"; all binary fields use the
// wire's unpadded base64url (B64). RKA / RKASig are present only for kind "recovery".
type MemberLink struct {
	Kind   string `json:"kind"`
	Link   B64    `json:"link"`
	Sig    B64    `json:"sig"`
	RKA    B64    `json:"rka,omitempty"`
	RKASig B64    `json:"rkaSig,omitempty"`
}

// UUIDBytes decodes a textual UUID into its 16 raw bytes.
func UUIDBytes(s string) ([16]byte, bool) {
	var out [16]byte
	n, ok := NormUUID(s)
	if !ok {
		return out, false
	}
	b, err := hex.DecodeString(strings.ReplaceAll(n, "-", ""))
	if err != nil || len(b) != 16 {
		return out, false
	}
	copy(out[:], b)
	return out, true
}

// RebindParams describes a device rebind: the user's ACTIVE device OldDeviceID is retired and NewDeviceID (with its identity
// key and signed prekey) becomes the active one under a verified continuity link. The caller creates the session afterwards.
type RebindParams struct {
	UserID, OldDeviceID, NewDeviceID string
	NewIdentityPub                   []byte
	SPK                              SPK
	Kind                             string // "move" or "recovery"
	Link, Sig                        []byte
	RKA, RKASig                      []byte // recovery only
	// SessionHash (optional): a session for the NEW device is created in the same transaction (token hash, as for register).
	SessionHash []byte
}

// RebindDevice retires the user's active device and activates a new one in one transaction. The old row is kept (its messages
// and queued to-device messages stay); its sessions, signed prekeys and push subscription are removed.
func (s *Store) RebindDevice(ctx context.Context, p RebindParams) error {
	return s.tx(ctx, func(t pgx.Tx) error { return rebindTx(ctx, t, p) })
}

// rebindTx is the body of RebindDevice inside the caller's transaction.
func rebindTx(ctx context.Context, t pgx.Tx, p RebindParams) error {
	user, ok1 := UUIDBytes(p.UserID)
	oldID, ok2 := UUIDBytes(p.OldDeviceID)
	newID, ok3 := UUIDBytes(p.NewDeviceID)
	if !ok1 || !ok2 || !ok3 {
		return ErrLinkMismatch
	}
	userID, oldDev, newDev := strings.ToLower(p.UserID), strings.ToLower(p.OldDeviceID), strings.ToLower(p.NewDeviceID)
	{
		// Lock order as everywhere: user row first. The row lock also serialises two concurrent rebinds of one user.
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
		var oldIK []byte
		if err := t.QueryRow(ctx, `SELECT identity_pub FROM devices WHERE id=$1 AND user_id=$2 AND retired_at IS NULL FOR UPDATE`, oldDev, userID).Scan(&oldIK); err != nil {
			if isNoRows(err) {
				return ErrDeviceNotActive
			}
			return err
		}
		// The link must say exactly what the request says.
		var l continuity.Link
		var err error
		switch p.Kind {
		case "move":
			if len(p.RKA) != 0 || len(p.RKASig) != 0 {
				return ErrLinkMismatch
			}
			l, err = continuity.ParseLink(p.Link)
			if err == nil && l.Kind != continuity.KindMove {
				err = continuity.ErrBinding
			}
		case "recovery":
			l, err = continuity.ParseLink(p.Link)
			if err == nil && l.Kind != continuity.KindRecovery {
				err = continuity.ErrBinding
			}
		default:
			return ErrLinkMismatch
		}
		if err != nil || l.UserID != user || l.OldDevice != oldID || l.NewDevice != newID || !bytes.Equal(l.IKNew, p.NewIdentityPub) || !continuity.ValidPub(p.NewIdentityPub) {
			return ErrLinkMismatch
		}
		if p.Kind == "move" {
			_, err = continuity.VerifyMove(p.Link, p.Sig, oldIK)
		} else {
			// The attestation was signed by a device of THIS user that was active when the code was created: the current device
			// or an earlier (retired) one, e.g. after a move. Retired rows keep their identity key.
			var attIK []byte
			a, perr := continuity.ParseRKA(p.RKA)
			if perr != nil || a.UserID != user {
				return ErrLinkMismatch
			}
			attDev := hex.EncodeToString(a.DeviceID[:])
			attDev = attDev[0:8] + "-" + attDev[8:12] + "-" + attDev[12:16] + "-" + attDev[16:20] + "-" + attDev[20:]
			if err := t.QueryRow(ctx, `SELECT identity_pub FROM devices WHERE id=$1 AND user_id=$2`, attDev, userID).Scan(&attIK); err != nil {
				if isNoRows(err) {
					return ErrLinkMismatch
				}
				return err
			}
			_, err = continuity.VerifyRecovery(p.Link, p.Sig, p.RKA, p.RKASig, attIK, a.DeviceID)
		}
		switch {
		case errors.Is(err, continuity.ErrSignature):
			return ErrLinkSignature
		case err != nil:
			return ErrLinkMismatch
		}
		// Replay/rollback guard: strictly increasing per user, and not from the future.
		var prev []byte
		if err := t.QueryRow(ctx, `SELECT link FROM device_links WHERE user_id=$1 ORDER BY id DESC LIMIT 1`, userID).Scan(&prev); err != nil && !isNoRows(err) {
			return err
		}
		if (prev != nil && l.TS <= continuity.LinkTS(prev)) || l.TS > time.Now().UnixMilli()+continuity.MaxFutureMs {
			return ErrLinkTime
		}
		if !continuity.CheckSPK(newID, p.NewIdentityPub, p.SPK.KeyID, p.SPK.Pub, p.SPK.Sig) {
			return ErrBadSPK
		}
		if err := swapDevice(ctx, t, userID, oldDev, newDev, p.NewIdentityPub, p.SPK, p.SessionHash); err != nil {
			return err
		}
		var rka, rkaSig any
		if p.Kind == "recovery" {
			rka, rkaSig = p.RKA, p.RKASig
		}
		_, err = t.Exec(ctx, `INSERT INTO device_links(user_id,kind,link,sig,rka,rka_sig) VALUES($1,$2,$3,$4,$5,$6)`, userID, p.Kind, p.Link, p.Sig, rka, rkaSig)
		return err
	}
}

// swapDevice retires the old active device, inserts the new one with its signed prekey (and optionally a session) and removes
// the old device's credentials. The caller holds the user row lock and has verified everything.
func swapDevice(ctx context.Context, t pgx.Tx, userID, oldDev, newDev string, ik []byte, spk SPK, sessionHash []byte) error {
	// Retire first: devices_active_user allows one active device per user.
	if _, err := t.Exec(ctx, `UPDATE devices SET retired_at=now() WHERE id=$1`, oldDev); err != nil {
		return err
	}
	if _, err := t.Exec(ctx, `INSERT INTO devices(id,user_id,identity_pub) VALUES($1,$2,$3)`, newDev, userID, ik); err != nil {
		if isUnique(err) {
			return ErrConflict
		}
		return err
	}
	if _, err := t.Exec(ctx, `INSERT INTO signed_prekeys(device_id,key_id,pub,sig) VALUES($1,$2,$3,$4)`, newDev, spk.KeyID, []byte(spk.Pub), []byte(spk.Sig)); err != nil {
		return err
	}
	// Messages and device_messages of the old row stay (they cascade from it); only its credentials go.
	for _, q := range []string{
		`DELETE FROM sessions WHERE device_id=$1`,
		`DELETE FROM signed_prekeys WHERE device_id=$1`,
		`DELETE FROM push_subscriptions WHERE device_id=$1`,
	} {
		if _, err := t.Exec(ctx, q, oldDev); err != nil {
			return err
		}
	}
	if sessionHash != nil {
		if _, err := t.Exec(ctx, `INSERT INTO sessions(token_hash,device_id,expires_at) VALUES($1,$2,now()+make_interval(days=>$3))`, sessionHash, newDev, SessionTTLDays); err != nil {
			return err
		}
	}
	return nil
}

// LinksFor returns, per user, the latest MaxLinksPerUser links not older than LinkMaxAgeDays, oldest first.
// Users without links are absent from the map.
func (s *Store) LinksFor(ctx context.Context, userIDs []string) (map[string][]MemberLink, error) {
	return linksFor(ctx, s.Pool, userIDs)
}

func linksFor(ctx context.Context, q querier, userIDs []string) (map[string][]MemberLink, error) {
	out := map[string][]MemberLink{}
	if len(userIDs) == 0 {
		return out, nil
	}
	rows, err := q.Query(ctx, `SELECT user_id, kind, link, sig, rka, rka_sig FROM (
			SELECT user_id, kind, link, sig, rka, rka_sig, id, row_number() OVER (PARTITION BY user_id ORDER BY id DESC) AS rn
			FROM device_links WHERE user_id = ANY($1::uuid[]) AND created_at > now() - make_interval(days => $3)
		) x WHERE rn <= $2 ORDER BY user_id, id`, userIDs, MaxLinksPerUser, LinkMaxAgeDays)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var u string
		var l MemberLink
		var link, sig, rka, rkaSig []byte
		if err := rows.Scan(&u, &l.Kind, &link, &sig, &rka, &rkaSig); err != nil {
			return nil, err
		}
		l.Link, l.Sig, l.RKA, l.RKASig = link, sig, rka, rkaSig
		out[u] = append(out[u], l)
	}
	return out, rows.Err()
}

// CoMember is another active member of a chat the subject user is an active member of.
type CoMember struct{ ChatID, UserID string }

// CoMembers lists (chat, user) for every OTHER active member of every chat userID is an active member of.
func (s *Store) CoMembers(ctx context.Context, userID string) ([]CoMember, error) {
	rows, err := s.Pool.Query(ctx, `SELECT o.chat_id, o.user_id FROM chat_members me JOIN chat_members o ON o.chat_id=me.chat_id AND o.user_id<>me.user_id AND o.left_at IS NULL
		WHERE me.user_id=$1 AND me.left_at IS NULL ORDER BY o.chat_id, o.user_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []CoMember
	for rows.Next() {
		var c CoMember
		if err := rows.Scan(&c.ChatID, &c.UserID); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}
