-- +goose Up
CREATE TABLE chats (
    id         uuid        PRIMARY KEY,
    kind       text        NOT NULL CHECK (kind IN ('direct', 'group')),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seq   bigint      NOT NULL DEFAULT 0
);

CREATE TABLE chat_members (
    chat_id       uuid        NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    user_id       uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role          text        NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    joined_seq    bigint      NOT NULL DEFAULT 0,
    join_proof    bytea,
    invited_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    delivered_seq bigint      NOT NULL DEFAULT 0,
    read_seq      bigint      NOT NULL DEFAULT 0,
    joined_at     timestamptz NOT NULL DEFAULT now(),
    left_at       timestamptz,
    PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX chat_members_user_idx ON chat_members (user_id) WHERE left_at IS NULL;

-- +goose Down
DROP TABLE chat_members;
DROP TABLE chats;
