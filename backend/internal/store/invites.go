package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// Invite is an invite row (never contains the secret, which the server does not know).
type Invite struct {
	ID        B64        `json:"id"`
	Kind      string     `json:"kind"`
	ChatID    string     `json:"chatId,omitempty"`
	CreatedBy string     `json:"createdBy"`
	ExpiresAt time.Time  `json:"expiresAt"`
	MaxUses   int        `json:"maxUses"`
	Uses      int        `json:"uses"`
	RevokedAt *time.Time `json:"revokedAt,omitempty"`
}

// CreateInvite stores a chat invite. Direct chats: single use, creator only. Groups: any ACTIVE member, multi-use (<= 50).
func (s *Store) CreateInvite(ctx context.Context, id []byte, chatID, creator string, ttl time.Duration) error {
	return s.tx(ctx, func(t pgx.Tx) error {
		// Same order as leaveTx (chat row first): a concurrent leave/removal either finishes before the membership read below (we see left_at)
		// or waits for this transaction and then revokes the invite we insert. Without it a stale unrevoked invite could outlive the leave.
		var lockedKind string
		if err := t.QueryRow(ctx, `SELECT kind FROM chats WHERE id=$1 FOR SHARE`, chatID).Scan(&lockedKind); err != nil {
			if isNoRows(err) {
				return ErrNotMember
			}
			return err
		}
		var kind, role string
		err := t.QueryRow(ctx, `SELECT c.kind, m.role FROM chats c JOIN chat_members m ON m.chat_id=c.id
			WHERE c.id=$1 AND m.user_id=$2 AND m.left_at IS NULL`, chatID, creator).Scan(&kind, &role)
		if isNoRows(err) {
			return ErrNotMember
		}
		if err != nil {
			return err
		}
		if kind != "group" && role != "admin" { // direct chats: only the creator; groups: every active member
			return ErrForbidden
		}
		maxUses := 1
		if kind == "group" {
			maxUses = MaxGroupMembers
		}
		_, err = t.Exec(ctx, `INSERT INTO invites(id,kind,chat_id,created_by,expires_at,max_uses) VALUES($1,'chat',$2,$3,now()+make_interval(secs=>$4),$5)`,
			id, chatID, creator, ttl.Seconds(), maxUses)
		if isUnique(err) {
			return ErrConflict
		}
		return err
	})
}

// CreateRegistrationInvite stores an admin-created registration invite.
func (s *Store) CreateRegistrationInvite(ctx context.Context, id []byte, creator string, ttl time.Duration, maxUses int) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO invites(id,kind,created_by,expires_at,max_uses) VALUES($1,'registration',$2,now()+make_interval(secs=>$3),$4)`,
		id, creator, ttl.Seconds(), maxUses)
	if isUnique(err) {
		return ErrConflict
	}
	return err
}

// InviteInfo is the public view of a live invite, including the inviter's bundle.
type InviteInfo struct {
	Invite
	ChatKind string  `json:"chatKind,omitempty"`
	Inviter  *Bundle `json:"inviter,omitempty"`
}

// GetInvite returns a live (unexpired, unrevoked, unexhausted, creator not disabled) invite or ErrInviteInvalid.
func (s *Store) GetInvite(ctx context.Context, id []byte) (InviteInfo, error) {
	var in InviteInfo
	var chat *string
	err := s.Pool.QueryRow(ctx, `SELECT i.kind, i.chat_id, i.created_by, i.expires_at, i.max_uses, i.uses, COALESCE(c.kind,'')
		FROM invites i LEFT JOIN chats c ON c.id=i.chat_id
		WHERE i.id=$1 AND i.revoked_at IS NULL AND i.expires_at>now() AND i.uses<i.max_uses
			AND NOT EXISTS(SELECT 1 FROM users cu WHERE cu.id=i.created_by AND cu.disabled_at IS NOT NULL)`, id).
		Scan(&in.Kind, &chat, &in.CreatedBy, &in.ExpiresAt, &in.MaxUses, &in.Uses, &in.ChatKind)
	if isNoRows(err) {
		return in, ErrInviteInvalid
	}
	if err != nil {
		return in, err
	}
	in.ID = id
	if chat != nil {
		in.ChatID = *chat
	}
	dev, err := s.DeviceOfUser(ctx, in.CreatedBy)
	if err != nil {
		return in, err
	}
	b, err := s.Bundle(ctx, dev)
	if err != nil {
		return in, err
	}
	in.Inviter = &b
	return in, nil
}

// RevokeInvite revokes an invite created by userID (or any chat invite of a chat the user administers).
func (s *Store) RevokeInvite(ctx context.Context, id []byte, userID string, isAdmin bool) error {
	ct, err := s.Pool.Exec(ctx, `UPDATE invites i SET revoked_at=COALESCE(revoked_at, now()) WHERE i.id=$1 AND (
		i.created_by=$2 OR $3 OR EXISTS(SELECT 1 FROM chat_members m WHERE m.chat_id=i.chat_id AND m.user_id=$2 AND m.role='admin' AND m.left_at IS NULL))`, id, userID, isAdmin)
	if err != nil {
		return err
	}
	if ct.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// JoinResult is returned by JoinInvite.
type JoinResult struct {
	Chat      ChatState
	CreatedBy string
}

// JoinInvite atomically consumes an invite use and adds the caller as a member (joined_seq = chat last_seq).
// A user who already redeemed the invite at registration does not consume a second use.
func (s *Store) JoinInvite(ctx context.Context, id []byte, userID string, proof []byte) (JoinResult, error) {
	var res JoinResult
	err := s.tx(ctx, func(t pgx.Tx) error {
		var chatID string
		var kind string
		err := t.QueryRow(ctx, `SELECT i.chat_id, c.kind, i.created_by FROM invites i JOIN chats c ON c.id=i.chat_id WHERE i.id=$1 AND i.kind='chat'`, id).Scan(&chatID, &kind, &res.CreatedBy)
		if isNoRows(err) {
			return ErrInviteInvalid
		}
		if err != nil {
			return err
		}
		if err := requireEnabledUser(ctx, t, userID); err != nil { // before the chat lock: see requireEnabledUser
			return err
		}
		// Lock the chat row: serialises joins and gives a stable last_seq (sends bump the same row).
		var last int64
		if err := t.QueryRow(ctx, `SELECT last_seq FROM chats WHERE id=$1 FOR UPDATE`, chatID).Scan(&last); err != nil {
			return err
		}
		var creatorActive bool
		if err := t.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL)`, chatID, res.CreatedBy).Scan(&creatorActive); err != nil {
			return err
		}
		if !creatorActive {
			return ErrInviteInvalid // the inviter left or was removed
		}
		var active bool
		if err := t.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL)`, chatID, userID).Scan(&active); err != nil {
			return err
		}
		if active {
			return ErrConflict
		}
		var n int
		if err := t.QueryRow(ctx, `SELECT count(*) FROM chat_members WHERE chat_id=$1 AND left_at IS NULL`, chatID).Scan(&n); err != nil {
			return err
		}
		limit := MaxGroupMembers
		if kind == "direct" {
			limit = 2
		}
		if n >= limit {
			return ErrChatFull
		}
		if err := consumeInvite(ctx, t, id, userID); err != nil {
			return err
		}
		_, err = t.Exec(ctx, `INSERT INTO chat_members(chat_id,user_id,role,joined_seq,delivered_seq,read_seq,join_proof,invited_by)
			VALUES($1,$2,'member',$3,$3,$3,$4,$5)
			ON CONFLICT (chat_id,user_id) DO UPDATE SET left_at=NULL, role='member', joined_seq=EXCLUDED.joined_seq, delivered_seq=EXCLUDED.delivered_seq,
			read_seq=EXCLUDED.read_seq, join_proof=EXCLUDED.join_proof, invited_by=EXCLUDED.invited_by, joined_at=now()`,
			chatID, userID, last, proof, res.CreatedBy)
		if err != nil {
			return err
		}
		cs, err := s.chatStates(ctx, t, `c.id=$1`, chatID, userID)
		if err != nil {
			return err
		}
		if len(cs) != 1 {
			return ErrNotFound
		}
		res.Chat = cs[0]
		return nil
	})
	return res, err
}

// InviteListItem is one live invite as listed to its creator (GET /api/invites). The secret is not known to the server.
type InviteListItem struct {
	ID        B64       `json:"id"`
	Kind      string    `json:"kind"`
	ChatID    *string   `json:"chatId"`
	CreatedAt time.Time `json:"createdAt"`
	ExpiresAt time.Time `json:"expiresAt"`
	MaxUses   int       `json:"maxUses"`
	Uses      int       `json:"uses"`
}

// MaxListedInvites caps ListInvites.
const MaxListedInvites = 200

// ListInvites returns the caller's OWN live invites (not revoked, not expired, not used up), newest first.
func (s *Store) ListInvites(ctx context.Context, userID string) ([]InviteListItem, error) {
	rows, err := s.Pool.Query(ctx, `SELECT id, kind, chat_id, created_at, expires_at, max_uses, uses FROM invites
		WHERE created_by=$1 AND revoked_at IS NULL AND expires_at>now() AND uses<max_uses
		ORDER BY created_at DESC, id LIMIT $2`, userID, MaxListedInvites)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []InviteListItem{}
	for rows.Next() {
		var it InviteListItem
		if err := rows.Scan(&it.ID, &it.Kind, &it.ChatID, &it.CreatedAt, &it.ExpiresAt, &it.MaxUses, &it.Uses); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// ChatInvite is one invite of a group chat as listed to its admins (GET /api/chats/{id}/invites). Status is derived:
// revoked | expired | exhausted | active (checked in that order). The secret is not known to the server.
type ChatInvite struct {
	ID        B64        `json:"id"`
	Kind      string     `json:"kind"`
	ChatID    string     `json:"chatId"`
	CreatedBy string     `json:"createdBy"`
	CreatedAt time.Time  `json:"createdAt"`
	ExpiresAt time.Time  `json:"expiresAt"`
	MaxUses   int        `json:"maxUses"`
	Uses      int        `json:"uses"`
	RevokedAt *time.Time `json:"revokedAt"`
	Status    string     `json:"status"`
}

// ListChatInvites returns ALL invites of a group chat (any status), newest first, capped at MaxListedInvites.
// Only an ACTIVE chat admin may call it: non-members/ex-members get ErrNotMember, plain members and direct chats ErrForbidden.
func (s *Store) ListChatInvites(ctx context.Context, chatID, userID string) ([]ChatInvite, error) {
	var kind, role string
	err := s.Pool.QueryRow(ctx, `SELECT c.kind, m.role FROM chats c JOIN chat_members m ON m.chat_id=c.id
		WHERE c.id=$1 AND m.user_id=$2 AND m.left_at IS NULL`, chatID, userID).Scan(&kind, &role)
	if isNoRows(err) {
		return nil, ErrNotMember
	}
	if err != nil {
		return nil, err
	}
	if kind != "group" || role != "admin" {
		return nil, ErrForbidden
	}
	rows, err := s.Pool.Query(ctx, `SELECT id, kind, chat_id, created_by, created_at, expires_at, max_uses, uses, revoked_at,
		CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=now() THEN 'expired' WHEN uses>=max_uses THEN 'exhausted' ELSE 'active' END
		FROM invites WHERE chat_id=$1 ORDER BY created_at DESC, id LIMIT $2`, chatID, MaxListedInvites)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ChatInvite{}
	for rows.Next() {
		var it ChatInvite
		if err := rows.Scan(&it.ID, &it.Kind, &it.ChatID, &it.CreatedBy, &it.CreatedAt, &it.ExpiresAt, &it.MaxUses, &it.Uses, &it.RevokedAt, &it.Status); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// PurgeInvite hard-deletes an INACTIVE (revoked, expired or exhausted) invite and, by cascade, its redemptions. Permissions are
// those of RevokeInvite (creator, global admin, active admin of the invite's chat); anything else is ErrNotFound (no existence
// leak). An active invite is ErrConflict (revoke first). Check and delete are one statement, so a concurrent join cannot slip in.
func (s *Store) PurgeInvite(ctx context.Context, id []byte, userID string, isAdmin bool) error {
	const allowed = `(i.created_by=$2 OR $3 OR EXISTS(SELECT 1 FROM chat_members m WHERE m.chat_id=i.chat_id AND m.user_id=$2 AND m.role='admin' AND m.left_at IS NULL))`
	ct, err := s.Pool.Exec(ctx, `DELETE FROM invites i WHERE i.id=$1 AND `+allowed+`
		AND (i.revoked_at IS NOT NULL OR i.expires_at<=now() OR i.uses>=i.max_uses)`, id, userID, isAdmin)
	if err != nil {
		return err
	}
	if ct.RowsAffected() == 1 {
		return nil
	}
	var exists bool
	if err := s.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM invites i WHERE i.id=$1 AND `+allowed+`)`, id, userID, isAdmin).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return ErrConflict
	}
	return ErrNotFound
}
