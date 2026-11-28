-- +goose Up
-- The invite secret never reaches the server (it lives in the URL fragment); only the id is stored.
CREATE TABLE invites (
    id         bytea       PRIMARY KEY CHECK (octet_length(id) = 16),
    kind       text        NOT NULL CHECK (kind IN ('chat', 'registration')),
    chat_id    uuid        REFERENCES chats (id) ON DELETE CASCADE,
    created_by uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    max_uses   integer     NOT NULL CHECK (max_uses >= 1),
    uses       integer     NOT NULL DEFAULT 0 CHECK (uses >= 0),
    revoked_at timestamptz,
    CHECK ((kind = 'chat') = (chat_id IS NOT NULL))
);
CREATE INDEX invites_chat_idx ON invites (chat_id);

-- One use per (invite, user): a user who registered with a chat invite may join without consuming a second use.
CREATE TABLE invite_redemptions (
    invite_id bytea       NOT NULL REFERENCES invites (id) ON DELETE CASCADE,
    user_id   uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (invite_id, user_id)
);

-- +goose Down
DROP TABLE invite_redemptions;
DROP TABLE invites;
