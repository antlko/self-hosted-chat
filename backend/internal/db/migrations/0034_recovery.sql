-- +goose Up
-- Optional recovery code and admin restore link (docs/PROTOCOL.md section 15, docs/BACKEND.md). The server stores only public
-- data, a hash of the locator and an opaque blob sealed under a secret it never sees.
CREATE TABLE recovery_keys (
    user_id      uuid        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    locator_hash bytea       NOT NULL UNIQUE CHECK (octet_length(locator_hash) = 32),
    rk_pub       bytea       NOT NULL CHECK (octet_length(rk_pub) = 65),
    rka          bytea       NOT NULL CHECK (octet_length(rka) = 106),
    rka_sig      bytea       NOT NULL CHECK (octet_length(rka_sig) = 64),
    blob         bytea       NOT NULL CHECK (octet_length(blob) BETWEEN 1 AND 512),
    created_at   timestamptz NOT NULL DEFAULT now()
);

-- One pending admin restore token per user (a new one replaces the old); only its SHA-256 is stored.
CREATE TABLE restore_tokens (
    user_id    uuid        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    token_hash bytea       NOT NULL CHECK (octet_length(token_hash) = 32),
    created_by uuid        NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX restore_tokens_hash_idx ON restore_tokens (token_hash);

-- +goose Down
DROP TABLE restore_tokens;
DROP TABLE recovery_keys;
