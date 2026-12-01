-- +goose Up
-- QR device move rendezvous (docs/PROTOCOL.md section 16). Holds only opaque ciphertext and public keys; rows live 10 minutes
-- (+10 after the commit) and are removed by the hourly retention sweeper.
CREATE TABLE move_sessions (
    id         bytea       PRIMARY KEY CHECK (octet_length(id) = 16),
    token_hash bytea       NOT NULL CHECK (octet_length(token_hash) = 32),
    user_id    uuid        NULL REFERENCES users (id) ON DELETE CASCADE,
    device_id  uuid        NULL,
    e_old      bytea       NULL CHECK (octet_length(e_old) = 65),
    answer     bytea       NULL CHECK (octet_length(answer) <= 512),
    package    bytea       NULL CHECK (octet_length(package) <= 8388608),
    state      text        NOT NULL CHECK (state IN ('open', 'offered', 'answered', 'committed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX move_sessions_user_idx ON move_sessions (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX move_sessions_expires_idx ON move_sessions (expires_at);

-- +goose Down
DROP TABLE move_sessions;
