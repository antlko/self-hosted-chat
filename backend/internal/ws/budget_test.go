package ws_test

import (
	"testing"
	"time"

	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/ws"
)

func (c *client) sendDM(chat, toDevice, payload string, ref string) {
	c.write(map[string]any{"t": "send_dm", "chatId": chat, "toDevice": toDevice, "payload": payload, "ref": ref})
}

// F4: the byte budget is per DEVICE: a second connection of the same device shares it, another device has its own. A refused
// frame is answered with rate_limited carrying the clientMsgId (the web client keeps the outbox entry and retries) and is not
// stored or fanned out.
func TestSendByteBudgetSharedAcrossConnectionsOfADevice(t *testing.T) {
	e := newEnv(t, ws.Options{SendBytesPerHour: 1000, SendBytesBurst: 1000})
	chat, us := group(t, e, 2)
	a1, a2, b := e.dial(us[0]), e.dial(us[0]), e.dial(us[1])
	for _, c := range []*client{a1, a2, b} {
		c.hello()
		c.expect("chat_state")
	}
	a1.send(chat, store.NewUUID(), envelope(400))
	a1.expect("sent")
	a2.expect("msg") // fan-out to the second connection of the sender
	b.expect("msg")
	a2.send(chat, store.NewUUID(), envelope(400)) // second connection, same device: 800 of 1000 used
	a2.expect("sent")
	a1.expect("msg")
	b.expect("msg")

	refused := store.NewUUID()
	a1.send(chat, refused, envelope(400)) // would be 1200
	m := a1.expect("error")
	if m["code"] != "rate_limited" || m["ref"] != refused {
		t.Fatalf("%v", m)
	}
	b.silent(200 * time.Millisecond) // not stored, not fanned out
	var n int
	_ = e.st.Pool.QueryRow(bg, `SELECT count(*) FROM messages WHERE chat_id=$1`, chat).Scan(&n)
	if n != 2 {
		t.Fatalf("stored %d messages", n)
	}
	a1.send(chat, store.NewUUID(), envelope(150)) // a smaller frame still fits: refusal consumed nothing
	a1.expect("sent")

	b.expect("msg")                              // the 150-byte message
	b.send(chat, store.NewUUID(), envelope(400)) // the other device has its own budget
	b.expect("sent")
}

func TestSendDMSharesTheByteBudget(t *testing.T) {
	e := newEnv(t, ws.Options{SendBytesPerHour: 1000, SendBytesBurst: 1000})
	chat, us := chatOf(t, e, "group", 2)
	a := e.dial(us[0])
	a.hello()
	a.expect("chat_state")
	pl := envelope(600)
	a.sendDM(chat, us[1].DeviceID, pl, "skd:1")
	a.silent(200 * time.Millisecond)            // success is silent; a refusal would be an error frame
	a.sendDM(chat, us[1].DeviceID, pl, "skd:2") // 1200 > 1000
	if m := a.expect("error"); m["code"] != "rate_limited" || m["ref"] != "skd:2" {
		t.Fatalf("%v", m)
	}
	a.send(chat, store.NewUUID(), envelope(600)) // message sends draw from the same bucket
	if m := a.expect("error"); m["code"] != "rate_limited" {
		t.Fatalf("%v", m)
	}
}

// Defaults: a normal conversation is nowhere near the budget.
func TestDefaultByteBudgetAllowsNormalUse(t *testing.T) {
	e := newEnv(t, ws.Options{})
	chat, us := group(t, e, 2)
	a := e.dial(us[0])
	a.hello()
	a.expect("chat_state")
	for i := 0; i < 20; i++ {
		a.send(chat, store.NewUUID(), envelope(60000))
		a.expect("sent") // 1.2 MB in total
	}
}
