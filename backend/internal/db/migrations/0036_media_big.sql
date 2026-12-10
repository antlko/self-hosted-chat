-- +goose Up
-- Big files (docs/MEDIA.md): stored only temporarily, outside the per-user quota, limited by a rolling daily budget.
ALTER TABLE media ADD COLUMN big boolean NOT NULL DEFAULT false;
ALTER TABLE media ADD COLUMN expires_at timestamptz;
ALTER TABLE media ADD COLUMN expired boolean NOT NULL DEFAULT false;
CREATE INDEX media_big_expiry_idx ON media (expires_at) WHERE big AND NOT expired;
-- Ingress ledger for the daily budget: deleting or cancelling an upload does NOT refund it (abuse guard).
CREATE TABLE media_big_ledger (
    user_id uuid        NOT NULL,
    at      timestamptz NOT NULL,
    bytes   bigint      NOT NULL
);
CREATE INDEX media_big_ledger_user_idx ON media_big_ledger (user_id, at);

-- +goose Down
DROP TABLE media_big_ledger;
DROP INDEX media_big_expiry_idx;
ALTER TABLE media DROP COLUMN expired;
ALTER TABLE media DROP COLUMN expires_at;
ALTER TABLE media DROP COLUMN big;
