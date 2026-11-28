package push

import (
	"context"
	"time"
)

// Subscription is one device's Web Push registration.
type Subscription struct {
	DeviceID, UserID string
	Endpoint         string
	P256dh, Auth     []byte
	Failures         int
}

func (s *Service) loadSubs(ctx context.Context, userID string, now time.Time) ([]Subscription, error) {
	rows, err := s.o.Pool.Query(ctx, `
		SELECT p.device_id::text, p.user_id::text, p.endpoint, p.p256dh, p.auth, p.failures
		FROM push_subscriptions p JOIN users u ON u.id = p.user_id
		WHERE p.user_id = $1 AND u.disabled_at IS NULL AND (p.retry_after IS NULL OR p.retry_after <= $2)`, userID, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Subscription
	for rows.Next() {
		var x Subscription
		if err := rows.Scan(&x.DeviceID, &x.UserID, &x.Endpoint, &x.P256dh, &x.Auth, &x.Failures); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// Put stores (replaces) the device's subscription. An endpoint previously registered by another device is removed from it:
// a browser profile that switched accounts must not keep delivering the old account's wake-ups.
func (s *Service) Put(ctx context.Context, userID, deviceID, endpoint string, p256dh, auth []byte) error {
	tx, err := s.o.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err := tx.Exec(ctx, `DELETE FROM push_subscriptions WHERE endpoint = $1 AND device_id <> $2::uuid`, endpoint, deviceID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO push_subscriptions (device_id, user_id, endpoint, p256dh, auth)
		VALUES ($1::uuid, $2::uuid, $3, $4, $5)
		ON CONFLICT (device_id) DO UPDATE SET user_id = EXCLUDED.user_id, endpoint = EXCLUDED.endpoint, p256dh = EXCLUDED.p256dh,
			auth = EXCLUDED.auth, updated_at = now(), failures = 0, last_error = NULL, retry_after = NULL`,
		deviceID, userID, endpoint, p256dh, auth); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.invalidateNoSubs(userID)
	return nil
}

// Delete removes the device's subscription (idempotent).
func (s *Service) Delete(ctx context.Context, deviceID string) error {
	_, err := s.o.Pool.Exec(ctx, `DELETE FROM push_subscriptions WHERE device_id = $1::uuid`, deviceID)
	return err
}

// Has reports whether the device has a subscription.
func (s *Service) Has(ctx context.Context, deviceID string) (bool, error) {
	var ok bool
	err := s.o.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM push_subscriptions WHERE device_id = $1::uuid)`, deviceID).Scan(&ok)
	return ok, err
}

func (s *Service) remove(ctx context.Context, sub Subscription) {
	_, _ = s.o.Pool.Exec(ctx, `DELETE FROM push_subscriptions WHERE device_id = $1::uuid AND endpoint = $2`, sub.DeviceID, sub.Endpoint)
}

func (s *Service) markOK(ctx context.Context, sub Subscription) {
	_, _ = s.o.Pool.Exec(ctx, `UPDATE push_subscriptions SET failures = 0, last_error = NULL, retry_after = NULL, last_success_at = now()
		WHERE device_id = $1::uuid AND endpoint = $2`, sub.DeviceID, sub.Endpoint)
}

// markFailed counts a failure, schedules the next attempt and drops the subscription after MaxFailures in a row.
func (s *Service) markFailed(ctx context.Context, sub Subscription, code string, retryAfter time.Duration, now time.Time) {
	var n int
	err := s.o.Pool.QueryRow(ctx, `UPDATE push_subscriptions SET failures = failures + 1, last_error = $3, retry_after = $4
		WHERE device_id = $1::uuid AND endpoint = $2 RETURNING failures`,
		sub.DeviceID, sub.Endpoint, code, now.Add(backoff(sub.Failures+1, retryAfter))).Scan(&n)
	if err == nil && n >= s.o.MaxFailures {
		s.remove(ctx, sub)
	}
}
