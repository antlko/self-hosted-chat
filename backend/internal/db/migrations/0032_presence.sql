-- +goose Up
-- Presence ("last seen", docs/decisions/ADR-003-presence.md): a per-user opt-out and the last activity time per device at minute
-- precision. devices.last_seen_day (day precision, admin screen) stays as it is.
ALTER TABLE users ADD COLUMN show_presence boolean NOT NULL DEFAULT true;
ALTER TABLE devices ADD COLUMN last_seen_at timestamptz;

-- +goose Down
ALTER TABLE devices DROP COLUMN last_seen_at;
ALTER TABLE users DROP COLUMN show_presence;
