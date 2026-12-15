package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// Member is a chat member as shown in chat_state.
type Member struct {
	UserID       string `json:"userId"`
	DeviceID     string `json:"deviceId"`
	IdentityPub  B64    `json:"identityPub"`
	Role         string `json:"role"`
	JoinedSeq    int64  `json:"joinedSeq"`
	DeliveredSeq int64  `json:"deliveredSeq"`
	ReadSeq      int64  `json:"readSeq"`
	JoinProof    B64    `json:"joinProof,omitempty"`
	InvitedBy    string `json:"invitedBy,omitempty"`
	Left         bool   `json:"left"`
	// Links are the user's continuity links (latest 8, at most 400 days old, oldest first); omitted when there are none.
	Links []MemberLink `json:"links,omitempty"`
}

// ChatState is the per-chat state sent on connect.
type ChatState struct {
	ID        string   `json:"chatId"`
	Kind      string   `json:"kind"`
	LastSeq   int64    `json:"lastSeq"`
	JoinedSeq int64    `json:"joinedSeq"` // the caller's own joined_seq
	Members   []Member `json:"members"`
}

// CreateChat creates a chat with the caller as admin member.
func (s *Store) CreateChat(ctx context.Context, kind, creator string) (string, error) {
	id := NewUUID()
	err := s.tx(ctx, func(t pgx.Tx) error {
		if err := requireEnabledUser(ctx, t, creator); err != nil {
			return err
		}
		if _, err := t.Exec(ctx, `INSERT INTO chats(id,kind) VALUES($1,$2)`, id, kind); err != nil {
			return err
		}
		_, err := t.Exec(ctx, `INSERT INTO chat_members(chat_id,user_id,role) VALUES($1,$2,'admin')`, id, creator)
		return err
	})
	return id, err
}

// ChatStates returns the state of every chat the user is an active member of.
func (s *Store) ChatStates(ctx context.Context, userID string) ([]ChatState, error) {
	return s.chatStates(ctx, s.Pool, `c.id IN (SELECT chat_id FROM chat_members WHERE user_id=$1 AND left_at IS NULL)`, userID, userID)
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func (s *Store) chatStates(ctx context.Context, q querier, where string, arg any, viewer string) ([]ChatState, error) {
	rows, err := q.Query(ctx, `SELECT c.id, c.kind, c.last_seq, m.user_id, d.id, d.identity_pub, m.role, m.joined_seq,
		m.delivered_seq, m.read_seq, m.join_proof, m.invited_by, m.left_at IS NOT NULL
		FROM chats c JOIN chat_members m ON m.chat_id=c.id JOIN devices d ON d.user_id=m.user_id AND d.retired_at IS NULL
		WHERE `+where+` ORDER BY c.id, m.joined_at, m.user_id`, arg)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ChatState
	idx := map[string]int{}
	for rows.Next() {
		var id, kind string
		var last int64
		var m Member
		var ik, proof []byte
		var inv *string
		if err := rows.Scan(&id, &kind, &last, &m.UserID, &m.DeviceID, &ik, &m.Role, &m.JoinedSeq, &m.DeliveredSeq, &m.ReadSeq, &proof, &inv, &m.Left); err != nil {
			return nil, err
		}
		m.IdentityPub, m.JoinProof = ik, proof
		if inv != nil {
			m.InvitedBy = *inv
		}
		i, ok := idx[id]
		if !ok {
			i = len(out)
			idx[id] = i
			out = append(out, ChatState{ID: id, Kind: kind, LastSeq: last, Members: []Member{}})
		}
		out[i].Members = append(out[i].Members, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var uids []string
	for i := range out {
		for _, m := range out[i].Members {
			if !seen[m.UserID] {
				seen[m.UserID] = true
				uids = append(uids, m.UserID)
			}
		}
	}
	links, err := linksFor(ctx, q, uids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		for j := range out[i].Members {
			out[i].Members[j].Links = links[out[i].Members[j].UserID]
		}
		for _, m := range out[i].Members {
			if m.UserID == viewer {
				out[i].JoinedSeq = m.JoinedSeq
			}
		}
	}
	return out, nil
}

// ChatStateFor returns one chat's state for an active member.
func (s *Store) ChatStateFor(ctx context.Context, chatID, userID string) (ChatState, error) {
	ok, err := s.IsActiveMember(ctx, chatID, userID)
	if err != nil {
		return ChatState{}, err
	}
	if !ok {
		return ChatState{}, ErrNotMember
	}
	cs, err := s.chatStates(ctx, s.Pool, `c.id=$1`, chatID, userID)
	if err != nil || len(cs) == 0 {
		return ChatState{}, err
	}
	return cs[0], nil
}

// IsActiveMember reports active membership.
func (s *Store) IsActiveMember(ctx context.Context, chatID, userID string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL)`, chatID, userID).Scan(&ok)
	return ok, err
}

// ActiveMemberIDs lists active member user ids.
func (s *Store) ActiveMemberIDs(ctx context.Context, chatID string) ([]string, error) {
	rows, err := s.Pool.Query(ctx, `SELECT user_id FROM chat_members WHERE chat_id=$1 AND left_at IS NULL`, chatID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// ActiveMemberIDsAfter lists active members that are allowed to see a message/receipt at seq: joined_seq < seq.
// Used for live fan-out so a member who joined at seq N never receives anything at or before N.
func (s *Store) ActiveMemberIDsAfter(ctx context.Context, chatID string, seq int64) ([]string, error) {
	rows, err := s.Pool.Query(ctx, `SELECT user_id FROM chat_members WHERE chat_id=$1 AND left_at IS NULL AND joined_seq < $2`, chatID, seq)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// ChatKind returns a chat's kind.
func (s *Store) ChatKind(ctx context.Context, chatID string) (string, error) {
	var k string
	err := s.Pool.QueryRow(ctx, `SELECT kind FROM chats WHERE id=$1`, chatID).Scan(&k)
	if isNoRows(err) {
		return "", ErrNotFound
	}
	return k, err
}

// leaveTx marks user as left, revokes the invites they created for the chat, forgets their redemptions of the chat's
// invites (a later rejoin must consume a use again) and, when an admin of a group leaves, promotes the longest-standing
// active member. It returns the promoted user id ("" if none).
func leaveTx(ctx context.Context, t pgx.Tx, chatID, userID string) (promoted string, err error) {
	var kind string
	if err := t.QueryRow(ctx, `SELECT kind FROM chats WHERE id=$1 FOR UPDATE`, chatID).Scan(&kind); err != nil {
		if isNoRows(err) {
			return "", ErrNotMember
		}
		return "", err
	}
	var role string
	err = t.QueryRow(ctx, `UPDATE chat_members SET left_at=now() WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL RETURNING role`, chatID, userID).Scan(&role)
	if isNoRows(err) {
		return "", ErrNotMember
	}
	if err != nil {
		return "", err
	}
	if _, err := t.Exec(ctx, `UPDATE invites SET revoked_at=COALESCE(revoked_at, now()) WHERE chat_id=$1 AND created_by=$2`, chatID, userID); err != nil {
		return "", err
	}
	if _, err := t.Exec(ctx, `DELETE FROM invite_redemptions WHERE user_id=$2 AND invite_id IN (SELECT id FROM invites WHERE chat_id=$1)`, chatID, userID); err != nil {
		return "", err
	}
	if role == "admin" && kind == "group" {
		var has bool
		if err := t.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members WHERE chat_id=$1 AND left_at IS NULL AND role='admin')`, chatID).Scan(&has); err != nil {
			return "", err
		}
		if !has {
			err := t.QueryRow(ctx, `UPDATE chat_members SET role='admin' WHERE chat_id=$1 AND user_id=(
				SELECT user_id FROM chat_members WHERE chat_id=$1 AND left_at IS NULL ORDER BY joined_at, user_id LIMIT 1) RETURNING user_id`, chatID).Scan(&promoted)
			if err != nil && !isNoRows(err) {
				return "", err
			}
		}
	}
	return promoted, nil
}

// Leave marks the caller as having left the chat. Returns ErrNotMember if not active.
// promoted is the member promoted to admin when the last admin left (or "").
func (s *Store) Leave(ctx context.Context, chatID, userID string) (promoted string, err error) {
	err = s.tx(ctx, func(t pgx.Tx) (e error) { promoted, e = leaveTx(ctx, t, chatID, userID); return })
	return
}

// ErrNotGroup is returned when removing members from a direct chat.
var ErrNotGroup = errors.New("not a group chat")

// RemoveMember lets the chat admin remove another member of a group chat.
func (s *Store) RemoveMember(ctx context.Context, chatID, adminID, targetID string) error {
	return s.tx(ctx, func(t pgx.Tx) error {
		var kind string
		if err := t.QueryRow(ctx, `SELECT kind FROM chats WHERE id=$1 FOR UPDATE`, chatID).Scan(&kind); err != nil {
			if isNoRows(err) {
				return ErrNotMember
			}
			return err
		}
		var role string
		err := t.QueryRow(ctx, `SELECT role FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL`, chatID, adminID).Scan(&role)
		if isNoRows(err) {
			return ErrNotMember
		}
		if err != nil {
			return err
		}
		if role != "admin" {
			return ErrForbidden
		}
		if kind != "group" {
			return ErrNotGroup
		}
		if adminID == targetID {
			return ErrForbidden
		}
		_, err = leaveTx(ctx, t, chatID, targetID)
		if errors.Is(err, ErrNotMember) {
			return ErrNotFound
		}
		return err
	})
}

// SetMemberRole lets a chat admin promote an active member of a group chat to admin or demote another admin to member.
// changed=false means the target already had the role (a no-op, not an error). The chat row lock serialises concurrent
// role changes and removals: the caller is re-checked as an active admin inside the lock, so two admins demoting each other
// cannot leave a group without an admin (the later one finds itself demoted and gets ErrForbidden).
func (s *Store) SetMemberRole(ctx context.Context, chatID, adminID, targetID, role string) (changed bool, err error) {
	if role != "admin" && role != "member" {
		return false, ErrForbidden
	}
	err = s.tx(ctx, func(t pgx.Tx) error {
		var kind string
		if err := t.QueryRow(ctx, `SELECT kind FROM chats WHERE id=$1 FOR UPDATE`, chatID).Scan(&kind); err != nil {
			if isNoRows(err) {
				return ErrNotMember
			}
			return err
		}
		var mine string
		err := t.QueryRow(ctx, `SELECT role FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL`, chatID, adminID).Scan(&mine)
		if isNoRows(err) {
			return ErrNotMember
		}
		if err != nil {
			return err
		}
		if mine != "admin" {
			return ErrForbidden
		}
		if kind != "group" {
			return ErrNotGroup
		}
		if adminID == targetID {
			return ErrForbidden
		}
		tag, err := t.Exec(ctx, `UPDATE chat_members SET role=$3 WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL AND role<>$3`, chatID, targetID, role)
		if err != nil {
			return err
		}
		changed = tag.RowsAffected() == 1
		if !changed {
			var one int
			err := t.QueryRow(ctx, `SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL`, chatID, targetID).Scan(&one)
			if isNoRows(err) {
				return ErrNotFound
			}
			return err
		}
		return nil
	})
	return changed, err
}

// Msg is a stored message as served to clients.
type Msg struct {
	Seq         int64  `json:"seq"`
	From        string `json:"from"`
	ClientMsgID string `json:"clientMsgId"`
	Envelope    B64    `json:"envelope"`
	TS          int64  `json:"ts"`
}

// SendResult is the outcome of SendMessage.
type SendResult struct {
	Seq int64
	TS  int64 // unix ms
	Dup bool  // idempotent replay of an already stored message
}

// SendMessage assigns the next seq and stores the message in one transaction; idempotent on (device, clientMsgID).
func (s *Store) SendMessage(ctx context.Context, chatID, userID, deviceID, clientMsgID string, envelope []byte) (SendResult, error) {
	if r, ok, err := s.existing(ctx, chatID, deviceID, clientMsgID); err != nil || ok {
		if err == nil {
			ok2, e2 := s.IsActiveMember(ctx, chatID, userID)
			if e2 != nil {
				return SendResult{}, e2
			}
			if !ok2 {
				return SendResult{}, ErrNotMember
			}
		}
		return r, err
	}
	var res SendResult
	err := s.tx(ctx, func(t pgx.Tx) error {
		var seq int64
		err := t.QueryRow(ctx, `UPDATE chats SET last_seq=last_seq+1 WHERE id=$1
			AND EXISTS (SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL)
			RETURNING last_seq`, chatID, userID).Scan(&seq)
		if isNoRows(err) {
			return ErrNotMember
		}
		if err != nil {
			return err
		}
		var ts time.Time
		err = t.QueryRow(ctx, `INSERT INTO messages(chat_id,seq,sender_device_id,client_msg_id,envelope) VALUES($1,$2,$3,$4,$5)
			ON CONFLICT (sender_device_id, client_msg_id) DO NOTHING RETURNING created_at`, chatID, seq, deviceID, clientMsgID, envelope).Scan(&ts)
		if isNoRows(err) {
			return errDup // roll back the seq bump; the existing row wins
		}
		if err != nil {
			return err
		}
		res = SendResult{Seq: seq, TS: ts.UnixMilli()}
		return nil
	})
	if err == errDup {
		r, ok, e2 := s.existing(ctx, chatID, deviceID, clientMsgID)
		if e2 != nil {
			return SendResult{}, e2
		}
		if !ok {
			return SendResult{}, ErrConflict
		}
		return r, nil
	}
	return res, err
}

var errDup = &dupError{}

type dupError struct{}

func (*dupError) Error() string { return "duplicate" }

// existing returns the stored result for (device, clientMsgID); ErrConflict if it belongs to another chat.
func (s *Store) existing(ctx context.Context, chatID, deviceID, clientMsgID string) (SendResult, bool, error) {
	var cid string
	var seq int64
	var ts time.Time
	err := s.Pool.QueryRow(ctx, `SELECT chat_id, seq, created_at FROM messages WHERE sender_device_id=$1 AND client_msg_id=$2`, deviceID, clientMsgID).Scan(&cid, &seq, &ts)
	if isNoRows(err) {
		return SendResult{}, false, nil
	}
	if err != nil {
		return SendResult{}, false, err
	}
	if cid != chatID {
		return SendResult{}, false, ErrConflict
	}
	return SendResult{Seq: seq, TS: ts.UnixMilli(), Dup: true}, true, nil
}

// Messages returns up to PageSize messages with seq > after (and > the caller's joined_seq) in order.
func (s *Store) Messages(ctx context.Context, chatID, userID string, after int64) (items []Msg, hasMore bool, err error) {
	rows, err := s.Pool.Query(ctx, `SELECT x.seq, x.sender_device_id, x.client_msg_id, x.envelope, x.created_at
		FROM chat_members m JOIN messages x ON x.chat_id=m.chat_id
		WHERE m.chat_id=$1 AND m.user_id=$2 AND m.left_at IS NULL AND x.seq > GREATEST($3::bigint, m.joined_seq)
		ORDER BY x.seq LIMIT $4`, chatID, userID, after, PageSize+1)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	items = []Msg{}
	size := 0
	for rows.Next() {
		var m Msg
		var env []byte
		var ts time.Time
		if err := rows.Scan(&m.Seq, &m.From, &m.ClientMsgID, &env, &ts); err != nil {
			return nil, false, err
		}
		if size += len(env); size > MaxBatchBytes && len(items) > 0 {
			return items, true, nil // keep frames bounded; the client continues with sync_more
		}
		m.Envelope, m.TS = env, ts.UnixMilli()
		items = append(items, m)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	if len(items) > PageSize {
		items, hasMore = items[:PageSize], true
	}
	return items, hasMore, nil
}

// Cursor is a member's delivered/read position.
type Cursor struct{ Delivered, Read int64 }

// SetCursors raises (never lowers) delivered/read for the caller. A value of 0 means "leave unchanged".
// Values above the chat's last_seq are rejected with ErrCursor. read implies delivered.
func (s *Store) SetCursors(ctx context.Context, chatID, userID string, delivered, read int64) (cur Cursor, changed bool, err error) {
	err = s.tx(ctx, func(t pgx.Tx) error {
		var last int64
		err := t.QueryRow(ctx, `SELECT c.last_seq, m.delivered_seq, m.read_seq FROM chat_members m JOIN chats c ON c.id=m.chat_id
			WHERE m.chat_id=$1 AND m.user_id=$2 AND m.left_at IS NULL FOR UPDATE OF m`, chatID, userID).Scan(&last, &cur.Delivered, &cur.Read)
		if isNoRows(err) {
			return ErrNotMember
		}
		if err != nil {
			return err
		}
		if delivered < 0 || read < 0 || delivered > last || read > last {
			return ErrCursor
		}
		nd, nr := max(cur.Delivered, delivered, read), max(cur.Read, read)
		if nd == cur.Delivered && nr == cur.Read {
			return nil
		}
		if _, err := t.Exec(ctx, `UPDATE chat_members SET delivered_seq=$3, read_seq=$4 WHERE chat_id=$1 AND user_id=$2`, chatID, userID, nd, nr); err != nil {
			return err
		}
		cur, changed = Cursor{nd, nr}, true
		return nil
	})
	return
}

// DM is a stored to-device message.
type DM struct {
	ID      int64  `json:"id"`
	From    string `json:"from"`
	ChatID  string `json:"chatId"`
	Payload B64    `json:"payload"`
}

// AddDM stores a to-device message if sender and recipient are active members of chatID.
// It returns the message id and the recipient's user id (for live forwarding).
func (s *Store) AddDM(ctx context.Context, chatID, fromUser, fromDevice, toDevice string, payload []byte) (id int64, toUser string, err error) {
	err = s.tx(ctx, func(t pgx.Tx) error {
		var ok bool
		if err := t.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2 AND left_at IS NULL)`, chatID, fromUser).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return ErrNotMember
		}
		err := t.QueryRow(ctx, `SELECT m.user_id FROM chat_members m JOIN devices d ON d.user_id=m.user_id AND d.retired_at IS NULL
			WHERE m.chat_id=$1 AND d.id=$2 AND m.left_at IS NULL`, chatID, toDevice).Scan(&toUser)
		if isNoRows(err) {
			return ErrNotMember
		}
		if err != nil {
			return err
		}
		var n int
		if err := t.QueryRow(ctx, `SELECT count(*) FROM device_messages WHERE recipient_device_id=$1`, toDevice).Scan(&n); err != nil {
			return err
		}
		if n >= MaxPendingDM {
			return ErrQueueFull
		}
		return t.QueryRow(ctx, `INSERT INTO device_messages(recipient_device_id,sender_device_id,chat_id,payload) VALUES($1,$2,$3,$4) RETURNING id`,
			toDevice, fromDevice, chatID, payload).Scan(&id)
	})
	return
}

// PendingDMs returns undelivered to-device messages in insertion order.
func (s *Store) PendingDMs(ctx context.Context, deviceID string, limit int) ([]DM, error) {
	rows, err := s.Pool.Query(ctx, `SELECT d.id, d.sender_device_id, d.chat_id, d.payload FROM device_messages d
		WHERE d.recipient_device_id=$1 ORDER BY d.id LIMIT $2`, deviceID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DM{}
	for rows.Next() {
		var d DM
		var p []byte
		if err := rows.Scan(&d.ID, &d.From, &d.ChatID, &p); err != nil {
			return nil, err
		}
		d.Payload = p
		out = append(out, d)
	}
	return out, rows.Err()
}

// DMByID loads one stored message (for live forwarding).
func (s *Store) DMByID(ctx context.Context, id int64) (DM, error) {
	var d DM
	var p []byte
	err := s.Pool.QueryRow(ctx, `SELECT id, sender_device_id, chat_id, payload FROM device_messages WHERE id=$1`, id).Scan(&d.ID, &d.From, &d.ChatID, &p)
	d.Payload = p
	return d, err
}

// AckDMs deletes the caller's acknowledged to-device messages.
func (s *Store) AckDMs(ctx context.Context, deviceID string, ids []int64) error {
	_, err := s.Pool.Exec(ctx, `DELETE FROM device_messages WHERE recipient_device_id=$1 AND id = ANY($2)`, deviceID, ids)
	return err
}
