-- +goose Up
-- S8: Web Push subscriptions. One row per device (replace semantics); an endpoint belongs to at most one device.
-- Contents are push-service capability URLs + the browser's public key and auth secret: never logged.
CREATE TABLE push_subscriptions (
    device_id       uuid        PRIMARY KEY REFERENCES devices (id) ON DELETE CASCADE,
    user_id         uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    endpoint        text        NOT NULL CHECK (char_length(endpoint) BETWEEN 8 AND 2048),
    p256dh          bytea       NOT NULL CHECK (octet_length(p256dh) = 65),
    auth            bytea       NOT NULL CHECK (octet_length(auth) = 16),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    failures        integer     NOT NULL DEFAULT 0,
    last_error      text,
    retry_after     timestamptz,
    last_success_at timestamptz
);
CREATE UNIQUE INDEX push_subscriptions_endpoint_idx ON push_subscriptions (endpoint);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);

-- +goose Down
DROP TABLE push_subscriptions;
