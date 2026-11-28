-- +goose Up
-- S3: accounts, devices, prekeys, sessions. The server stores only public keys and opaque ids.
CREATE TABLE settings (
    key   text  PRIMARY KEY,
    value bytea NOT NULL
);

CREATE TABLE users (
    id          uuid        PRIMARY KEY,
    role        text        NOT NULL CHECK (role IN ('admin', 'user')),
    admin_label text,
    disabled_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- One device per account in v1 (user_id unique).
CREATE TABLE devices (
    id            uuid        PRIMARY KEY,
    user_id       uuid        NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
    identity_pub  bytea       NOT NULL CHECK (octet_length(identity_pub) = 65),
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_seen_day date        NOT NULL DEFAULT current_date
);

CREATE TABLE signed_prekeys (
    device_id  uuid        NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    key_id     integer     NOT NULL,
    pub        bytea       NOT NULL CHECK (octet_length(pub) = 65),
    sig        bytea       NOT NULL CHECK (octet_length(sig) = 64),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (device_id, key_id)
);

CREATE TABLE sessions (
    token_hash bytea       PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    device_id  uuid        NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_device_idx ON sessions (device_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- +goose Down
DROP TABLE sessions;
DROP TABLE signed_prekeys;
DROP TABLE devices;
DROP TABLE users;
DROP TABLE settings;
