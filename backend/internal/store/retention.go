package store

import (
	"context"
	"log/slog"
	"time"

	"self-hosted-chat/internal/metrics"
)

// PurgeResult counts rows removed by Purge.
type PurgeResult struct {
	Messages, DeviceMessages, Sessions, Invites, Chats, Prekeys, RetiredDevices, RestoreTokens, MoveSessions int64
}

// Purge applies the retention policy as of now: a message is deleted only when seq <= min(delivered_seq of active
// members) AND it is older than retentionDays. Undelivered messages are never deleted. It also removes expired
// sessions, dead invites, stale to-device messages, superseded prekeys (> 30 d), chats without active members and retired device rows nothing references.
func (s *Store) Purge(ctx context.Context, now time.Time, retentionDays int) (PurgeResult, error) {
	var r PurgeResult
	cutoff := now.Add(-time.Duration(retentionDays) * 24 * time.Hour)
	run := func(dst *int64, sql string, args ...any) error {
		ct, err := s.Pool.Exec(ctx, sql, args...)
		*dst += ct.RowsAffected()
		return err
	}
	// Chats without any active member go first (messages cascade).
	if err := run(&r.Chats, `DELETE FROM chats c WHERE NOT EXISTS (SELECT 1 FROM chat_members m WHERE m.chat_id=c.id AND m.left_at IS NULL)
		AND c.created_at < $1`, cutoff); err != nil {
		return r, err
	}
	if err := run(&r.Messages, `DELETE FROM messages m USING (
			SELECT c.id, COALESCE((SELECT min(delivered_seq) FROM chat_members WHERE chat_id=c.id AND left_at IS NULL), 0) AS minseq FROM chats c
		) x WHERE m.chat_id=x.id AND m.seq <= x.minseq AND m.created_at < $1`, cutoff); err != nil {
		return r, err
	}
	if err := run(&r.DeviceMessages, `DELETE FROM device_messages WHERE created_at < $1`, cutoff); err != nil {
		return r, err
	}
	if err := run(&r.Sessions, `DELETE FROM sessions WHERE expires_at < $1`, now); err != nil {
		return r, err
	}
	if err := run(&r.Invites, `DELETE FROM invites WHERE expires_at < $1 OR revoked_at < $1`, now.Add(-30*24*time.Hour)); err != nil {
		return r, err
	}
	if err := run(&r.Prekeys, `DELETE FROM signed_prekeys k WHERE k.created_at < $1 AND EXISTS (
		SELECT 1 FROM signed_prekeys n WHERE n.device_id=k.device_id AND n.created_at > k.created_at)`, now.Add(-30*24*time.Hour)); err != nil {
		return r, err
	}
	// A retired device row (continuity rebind) goes only when it is older than the retention window AND nothing references it any
	// more: messages and device_messages cascade from it, so a row with undelivered messages is never deleted.
	if err := run(&r.RetiredDevices, `DELETE FROM devices d WHERE d.retired_at IS NOT NULL AND d.retired_at < $1
		AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.sender_device_id=d.id)
		AND NOT EXISTS (SELECT 1 FROM device_messages x WHERE x.sender_device_id=d.id OR x.recipient_device_id=d.id)
		AND NOT EXISTS (SELECT 1 FROM recovery_keys k WHERE substring(k.rka from 18 for 16) = uuid_send(d.id))`, cutoff); err != nil {
		return r, err
	}
	if err := run(&r.RestoreTokens, `DELETE FROM restore_tokens WHERE expires_at < $1`, now); err != nil {
		return r, err
	}
	if err := run(&r.MoveSessions, `DELETE FROM move_sessions WHERE expires_at < $1`, now); err != nil {
		return r, err
	}
	return r, nil
}

// RunRetention runs Purge hourly until ctx ends.
func (s *Store) RunRetention(ctx context.Context, retentionDays int, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r, err := s.Purge(ctx, time.Now(), retentionDays)
			if err != nil {
				metrics.RetentionRan(time.Now(), false, r.Messages, r.Chats)
				slog.Error("retention purge", "err", err)
				continue
			}
			metrics.RetentionRan(time.Now(), true, r.Messages, r.Chats)
			slog.Info("retention purge", "messages", r.Messages, "chats", r.Chats, "device_messages", r.DeviceMessages)
		}
	}
}
