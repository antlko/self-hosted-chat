-- +goose Up
ALTER TABLE media ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
UPDATE media SET updated_at = COALESCE(completed_at, created_at);

-- +goose Down
ALTER TABLE media DROP COLUMN updated_at;
