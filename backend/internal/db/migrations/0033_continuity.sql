-- +goose Up
-- Continuity foundation (docs/PROTOCOL.md "Continuity links"): a device row can be RETIRED (never deleted at once, because
-- messages and device_messages reference it ON DELETE CASCADE) and signed links chain a user's successive devices.
ALTER TABLE devices ADD COLUMN retired_at timestamptz;

-- v1 allowed one device per account (UNIQUE user_id); now one ACTIVE device per account.
ALTER TABLE devices DROP CONSTRAINT devices_user_id_key;
CREATE UNIQUE INDEX devices_active_user ON devices (user_id) WHERE retired_at IS NULL;
CREATE INDEX devices_user_idx ON devices (user_id);

CREATE TABLE device_links (
    id         bigserial   PRIMARY KEY,
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       text        NOT NULL CHECK (kind IN ('move', 'recovery')),
    link       bytea       NOT NULL CHECK (octet_length(link) = 123),
    sig        bytea       NOT NULL CHECK (octet_length(sig) = 64),
    rka        bytea       CHECK (rka IS NULL OR octet_length(rka) = 106),
    rka_sig    bytea       CHECK (rka_sig IS NULL OR octet_length(rka_sig) = 64),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((kind = 'move' AND rka IS NULL AND rka_sig IS NULL) OR (kind = 'recovery' AND rka IS NOT NULL AND rka_sig IS NOT NULL))
);
CREATE INDEX device_links_user_idx ON device_links (user_id, id);

-- +goose Down
DROP TABLE device_links;
DROP INDEX devices_active_user;
DROP INDEX devices_user_idx;
ALTER TABLE devices ADD CONSTRAINT devices_user_id_key UNIQUE (user_id);
ALTER TABLE devices DROP COLUMN retired_at;
