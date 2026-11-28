-- +goose Up
-- Baseline: proves migrations run and gives the volume test a row to persist.
CREATE TABLE schema_check (
    id         bigserial PRIMARY KEY,
    note       text        NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE schema_check;
