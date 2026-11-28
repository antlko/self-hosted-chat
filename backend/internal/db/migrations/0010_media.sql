-- +goose Up
-- Encrypted media blobs (docs/MEDIA.md). The server never learns names, types or keys: only sizes and timestamps.
-- No foreign keys on purpose: chats are deleted by retention and the media purge must still find the files.
CREATE TABLE media (
    id               uuid        PRIMARY KEY,
    chat_id          uuid        NOT NULL,
    uploader_user_id uuid        NOT NULL,
    uploader_device  uuid        NOT NULL,
    size             bigint      NOT NULL CHECK (size > 0),  -- declared ciphertext size (reserved against the quota from the first byte)
    complete         boolean     NOT NULL DEFAULT false,
    created_at       timestamptz NOT NULL DEFAULT now(),
    completed_at     timestamptz
);
CREATE INDEX media_uploader_idx ON media (uploader_user_id);
CREATE INDEX media_created_idx ON media (created_at);
CREATE INDEX media_chat_idx ON media (chat_id, created_at);

-- +goose Down
DROP TABLE media;
