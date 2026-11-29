-- +goose Up
-- Self-service account deletion (DELETE /api/me): the row stays (ids are referenced by history), marked disabled AND deleted.
-- A deleted account cannot be re-enabled by an admin.
ALTER TABLE users ADD COLUMN deleted_at timestamptz;

-- +goose Down
ALTER TABLE users DROP COLUMN deleted_at;
