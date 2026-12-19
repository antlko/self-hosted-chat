-- +goose Up
-- Forward by reference (docs/MEDIA.md): a blob uploaded to chat A may also be served to chat B after a member of both created a ref.
-- The blob's own chat (media.chat_id) is the implicit first holder, so existing rows need no backfill.
CREATE TABLE media_refs (
    media_id   uuid        NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    chat_id    uuid        NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    created_by uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (media_id, chat_id)
);
CREATE INDEX media_refs_chat_idx ON media_refs (chat_id);

-- +goose Down
DROP TABLE media_refs;
