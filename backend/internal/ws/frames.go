package ws

import (
	"encoding/json"

	"self-hosted-chat/internal/store"
)

// Wire limits.
const (
	MaxFrame     = 256 << 10 // max WS frame (bytes)
	MaxEnvelope  = 64 << 10  // max decoded message envelope
	MinEnvelope  = 74        // v(1)+type(1)+skId(4)+n(4)+sig(64) with empty ciphertext
	MaxDMPayload = 64 << 10
	MaxCallBlob  = 32 << 10
	EnvelopeVer  = 0x01
)

func enc(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err) // frames are plain structs; cannot fail
	}
	return b
}

type inFrame struct {
	T            string              `json:"t"`
	Ref          string              `json:"ref"`
	Cursors      [][]json.RawMessage `json:"cursors"`
	ChatID       string              `json:"chatId"`
	ClientMsgID  string              `json:"clientMsgId"`
	Envelope     string              `json:"envelope"`
	DeliveredSeq int64               `json:"deliveredSeq"`
	ReadSeq      int64               `json:"readSeq"`
	AfterSeq     int64               `json:"afterSeq"`
	IDs          []int64             `json:"ids"`
	ToDevice     string              `json:"toDevice"`
	Payload      string              `json:"payload"`
	ToUser       string              `json:"toUser"`
	CallID       string              `json:"callId"`
	Blob         string              `json:"blob"`
	Caps         []string            `json:"caps"`
}

// ErrorFrame builds error{code,ref}.
func ErrorFrame(code, ref string) []byte {
	return enc(struct {
		T    string `json:"t"`
		Code string `json:"code"`
		Ref  string `json:"ref,omitempty"`
	}{"error", code, ref})
}

// MemberFrame builds member{chatId,op,userId,deviceBundle?,joinProof?,invitedBy?}.
func MemberFrame(chatID, op, userID string, bundle *store.Bundle, proof []byte, invitedBy string) []byte {
	return enc(struct {
		T            string        `json:"t"`
		ChatID       string        `json:"chatId"`
		Op           string        `json:"op"`
		UserID       string        `json:"userId"`
		DeviceBundle *store.Bundle `json:"deviceBundle,omitempty"`
		JoinProof    store.B64     `json:"joinProof,omitempty"`
		InvitedBy    string        `json:"invitedBy,omitempty"`
	}{"member", chatID, op, userID, bundle, proof, invitedBy})
}

// ChatStateFrame builds chat_state.
func ChatStateFrame(cs store.ChatState) []byte {
	return enc(struct {
		T string `json:"t"`
		store.ChatState
	}{"chat_state", cs})
}

func msgFrame(chatID string, m store.Msg) []byte {
	return enc(struct {
		T      string `json:"t"`
		ChatID string `json:"chatId"`
		store.Msg
	}{"msg", chatID, m})
}

func msgsFrame(chatID string, items []store.Msg, more bool) []byte {
	return enc(struct {
		T       string      `json:"t"`
		ChatID  string      `json:"chatId"`
		Items   []store.Msg `json:"items"`
		HasMore bool        `json:"hasMore"`
	}{"msgs", chatID, items, more})
}

func receiptFrame(chatID, userID string, c store.Cursor) []byte {
	return enc(struct {
		T            string `json:"t"`
		ChatID       string `json:"chatId"`
		UserID       string `json:"userId"`
		DeliveredSeq int64  `json:"deliveredSeq"`
		ReadSeq      int64  `json:"readSeq"`
	}{"receipt", chatID, userID, c.Delivered, c.Read})
}

func dmFrame(d store.DM) []byte {
	return enc(struct {
		T string `json:"t"`
		store.DM
	}{"dm", d})
}

// RemovedFrame builds removed{chatId}, sent to a member removed from a chat by its admin.
func RemovedFrame(chatID string) []byte {
	return enc(struct {
		T      string `json:"t"`
		ChatID string `json:"chatId"`
	}{"removed", chatID})
}
