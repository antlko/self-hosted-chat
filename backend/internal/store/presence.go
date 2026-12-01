package store

import (
	"context"
	"time"
)

// Presence queries (docs/decisions/ADR-003-presence.md). Visibility rule, enforced here and nowhere else: viewer V may see
// subject S only if V and S share a direct chat in which BOTH are active members, both accounts are enabled, and BOTH have
// show_presence = true. Group co-membership, strangers and admins give no access.

// PeerPresence is one visible peer: LastSeen is nil when the peer never connected since the column existed.
type PeerPresence struct {
	UserID   string
	LastSeen *time.Time
}

// ShowPresence reports the user's show_presence setting.
func (s *Store) ShowPresence(ctx context.Context, userID string) (bool, error) {
	var v bool
	err := s.Pool.QueryRow(ctx, `SELECT show_presence FROM users WHERE id=$1`, userID).Scan(&v)
	if isNoRows(err) {
		return false, ErrNotFound
	}
	return v, err
}

// SetShowPresence stores the setting and reports whether it changed.
func (s *Store) SetShowPresence(ctx context.Context, userID string, show bool) (changed bool, err error) {
	ct, err := s.Pool.Exec(ctx, `UPDATE users SET show_presence=$2 WHERE id=$1 AND show_presence<>$2`, userID, show)
	if err != nil {
		return false, err
	}
	return ct.RowsAffected() == 1, nil
}

// TouchLastSeen records activity of a device at minute precision.
func (s *Store) TouchLastSeen(ctx context.Context, deviceID string) error {
	_, err := s.Pool.Exec(ctx, `UPDATE devices SET last_seen_at=date_trunc('minute', now()) WHERE id=$1`, deviceID)
	return err
}

// visiblePeers selects the direct-chat peers of $1 that the pair rule allows (the caller's own setting is part of the rule).
const visiblePeersSQL = `SELECT DISTINCT p.user_id, d.last_seen_at
	FROM chat_members me
	JOIN chats c ON c.id=me.chat_id AND c.kind='direct'
	JOIN chat_members p ON p.chat_id=c.id AND p.user_id<>me.user_id AND p.left_at IS NULL
	JOIN users pu ON pu.id=p.user_id AND pu.disabled_at IS NULL AND pu.show_presence
	JOIN users mu ON mu.id=me.user_id AND mu.disabled_at IS NULL AND mu.show_presence
	LEFT JOIN devices d ON d.user_id=p.user_id AND d.retired_at IS NULL
	WHERE me.user_id=$1 AND me.left_at IS NULL
	LIMIT 1000`

// PresencePeers lists the peers whose presence userID may see. A caller who hides their own presence gets nothing.
func (s *Store) PresencePeers(ctx context.Context, userID string) ([]PeerPresence, error) {
	rows, err := s.Pool.Query(ctx, visiblePeersSQL, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PeerPresence{}
	for rows.Next() {
		var p PeerPresence
		if err := rows.Scan(&p.UserID, &p.LastSeen); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// PresenceViewers lists the users who currently show presence and share an active direct chat with subject, for frame
// fan-out. It deliberately ignores subject's own setting (a user who just hid must still tell viewers to clear), but the
// subject must be an enabled account.
func (s *Store) PresenceViewers(ctx context.Context, subjectID string) (viewers []string, subjectShows bool, lastSeen *time.Time, err error) {
	err = s.Pool.QueryRow(ctx, `SELECT u.show_presence, d.last_seen_at FROM users u LEFT JOIN devices d ON d.user_id=u.id AND d.retired_at IS NULL
		WHERE u.id=$1 AND u.disabled_at IS NULL`, subjectID).Scan(&subjectShows, &lastSeen)
	if isNoRows(err) {
		return nil, false, nil, nil
	}
	if err != nil {
		return nil, false, nil, err
	}
	rows, err := s.Pool.Query(ctx, `SELECT DISTINCT v.user_id
		FROM chat_members me
		JOIN chats c ON c.id=me.chat_id AND c.kind='direct'
		JOIN chat_members v ON v.chat_id=c.id AND v.user_id<>me.user_id AND v.left_at IS NULL
		JOIN users vu ON vu.id=v.user_id AND vu.disabled_at IS NULL AND vu.show_presence
		WHERE me.user_id=$1 AND me.left_at IS NULL
		LIMIT 1000`, subjectID)
	if err != nil {
		return nil, false, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			return nil, false, nil, err
		}
		viewers = append(viewers, u)
	}
	return viewers, subjectShows, lastSeen, rows.Err()
}

// TypingPeer returns the other member of the DIRECT chat chatID when userID may send a typing signal there: both are active
// members, both accounts are enabled and BOTH have show_presence = true (same pair rule as presence; groups never qualify).
// ok is false otherwise.
func (s *Store) TypingPeer(ctx context.Context, userID, chatID string) (peer string, ok bool, err error) {
	err = s.Pool.QueryRow(ctx, `SELECT p.user_id
		FROM chats c
		JOIN chat_members me ON me.chat_id=c.id AND me.user_id=$1 AND me.left_at IS NULL
		JOIN chat_members p ON p.chat_id=c.id AND p.user_id<>me.user_id AND p.left_at IS NULL
		JOIN users pu ON pu.id=p.user_id AND pu.disabled_at IS NULL AND pu.show_presence
		JOIN users mu ON mu.id=me.user_id AND mu.disabled_at IS NULL AND mu.show_presence
		WHERE c.id=$2 AND c.kind='direct'
		LIMIT 1`, userID, chatID).Scan(&peer)
	if isNoRows(err) {
		return "", false, nil
	}
	return peer, err == nil, err
}
