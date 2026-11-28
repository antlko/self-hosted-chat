-- +goose Up
CREATE TABLE messages (
    chat_id          uuid        NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    seq              bigint      NOT NULL,
    sender_device_id uuid        NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    client_msg_id    uuid        NOT NULL,
    envelope         bytea       NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (chat_id, seq),
    UNIQUE (sender_device_id, client_msg_id)
);
CREATE INDEX messages_created_idx ON messages (created_at);

-- To-device store-and-forward (sender-key distribution messages); deleted on dm_ack.
CREATE TABLE device_messages (
    id                  bigserial   PRIMARY KEY,
    recipient_device_id uuid        NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    sender_device_id    uuid        NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    chat_id             uuid        NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    payload             bytea       NOT NULL,
    created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_messages_recipient_idx ON device_messages (recipient_device_id, id);

-- +goose Down
DROP TABLE device_messages;
DROP TABLE messages;
