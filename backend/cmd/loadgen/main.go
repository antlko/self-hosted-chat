// Command loadgen seeds messages into a throwaway database and measures WebSocket send latency and catch-up time.
//
//	loadgen -dsn postgres://user:pass@host:5432/postgres -messages 100000 -rate 200 -secs 10
//
// It creates (and finally drops) its own database next to the given DSN's database and runs an in-process server,
// so it never touches real data. Output is informational (docs/ARCHITECTURE.md section 8 targets: send p95 < 50 ms
// at 200 msg/s; catch-up of 100k messages < 20 s).
package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"sort"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/db"
	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/store"
)

func main() {
	dsn := flag.String("dsn", os.Getenv("LOADGEN_DSN"), "admin DSN used to create a throwaway database (default $LOADGEN_DSN)")
	n := flag.Int("messages", 100000, "messages to seed before the catch-up measurement")
	rate := flag.Int("rate", 200, "target sends per second in the send phase")
	secs := flag.Int("secs", 10, "send phase duration (seconds)")
	senders := flag.Int("senders", 10, "concurrent sender connections")
	flag.Parse()
	if *dsn == "" {
		log.Fatal("set -dsn or LOADGEN_DSN")
	}
	if err := run(*dsn, *n, *rate, *secs, *senders); err != nil {
		log.Fatal(err)
	}
}

type user struct{ id, device, token string }

func run(adminDSN string, nMsgs, rate, secs, nSenders int) error {
	ctx := context.Background()
	ac, err := pgx.Connect(ctx, adminDSN)
	if err != nil {
		return err
	}
	defer ac.Close(ctx)
	rb := make([]byte, 5)
	_, _ = rand.Read(rb)
	name := fmt.Sprintf("loadgen_%x", rb)
	if _, err := ac.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		return err
	}
	defer func() { _, _ = ac.Exec(ctx, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)") }()
	u, err := url.Parse(adminDSN)
	if err != nil {
		return err
	}
	u.Path = "/" + name
	if err := db.Migrate(ctx, u.String()); err != nil {
		return err
	}
	cfg, _ := pgxpool.ParseConfig(u.String())
	cfg.MaxConns = 32
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	st := store.New(pool)

	// In-process server on a random port.
	srv := api.New(api.Config{Store: st, Hub: hub.New(), Auth: &auth.Service{Store: st, InsecureCookie: true}})
	mux := http.NewServeMux()
	srv.Mount(mux)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	go func() { _ = http.Serve(ln, mux) }()
	base := "http://" + ln.Addr().String()

	// Users: nSenders senders + 1 receiver, all in one group chat (limit 50).
	if nSenders > 40 {
		nSenders = 40
	}
	mk := func() user {
		dev := store.NewUUID()
		ik := make([]byte, 65)
		_, _ = rand.Read(ik)
		tok, h := auth.NewToken()
		p, err := st.RegisterUser(ctx, store.RegisterParams{DeviceID: dev, IdentityPub: ik, SPK: store.SPK{KeyID: 1, Pub: make([]byte, 65), Sig: make([]byte, 64)}, SessionHash: h})
		if err != nil {
			log.Fatal(err)
		}
		return user{p.UserID, p.DeviceID, tok}
	}
	owner := mk()
	chat, err := st.CreateChat(ctx, "group", owner.id)
	if err != nil {
		return err
	}
	users := []user{owner}
	for i := 0; i < nSenders; i++ {
		x := mk()
		inv := make([]byte, 16)
		_, _ = rand.Read(inv)
		if err := st.CreateInvite(ctx, inv, chat, owner.id, time.Hour); err != nil {
			return err
		}
		if _, err := st.JoinInvite(ctx, inv, x.id, make([]byte, 32)); err != nil {
			return err
		}
		users = append(users, x)
	}
	receiver := users[len(users)-1]
	senderUsers := users[1 : len(users)-1]
	if len(senderUsers) == 0 {
		senderUsers = users[:1]
	}

	// Seed.
	t0 := time.Now()
	if _, err := pool.Exec(ctx, `INSERT INTO messages(chat_id,seq,sender_device_id,client_msg_id,envelope)
		SELECT $1, g, $2, gen_random_uuid(), decode(repeat('01',300),'hex') FROM generate_series(1,$3) g`, chat, owner.device, nMsgs); err != nil {
		return err
	}
	if _, err := pool.Exec(ctx, `UPDATE chats SET last_seq=$2 WHERE id=$1`, chat, nMsgs); err != nil {
		return err
	}
	// The sender users joined at seq 0 so they too see the backlog; the receiver is the one we time.
	fmt.Printf("seeded %d messages in %v\n", nMsgs, time.Since(t0).Round(time.Millisecond))

	// Catch-up: cursor 0, page with sync_more until everything arrived.
	rc, err := dial(ctx, base, receiver)
	if err != nil {
		return err
	}
	defer rc.CloseNow()
	t0 = time.Now()
	if err := write(ctx, rc, map[string]any{"t": "hello", "cursors": [][]any{{chat, 0}}}); err != nil {
		return err
	}
	got, frames := 0, 0
	var last int64
	for got < nMsgs {
		m, err := read(ctx, rc)
		if err != nil {
			return err
		}
		if m.T == "error" && m.Code == "rate_limited" { // back off and retry the page
			time.Sleep(50 * time.Millisecond)
			if err := write(ctx, rc, map[string]any{"t": "sync_more", "chatId": chat, "afterSeq": last}); err != nil {
				return err
			}
			continue
		}
		if m.T != "msgs" {
			continue
		}
		frames++
		for _, it := range m.Items {
			if it.Seq != last+1 {
				return fmt.Errorf("catch-up out of order: %d after %d", it.Seq, last)
			}
			last = it.Seq
		}
		got += len(m.Items)
		if m.HasMore {
			if err := write(ctx, rc, map[string]any{"t": "sync_more", "chatId": chat, "afterSeq": last}); err != nil {
				return err
			}
		}
	}
	fmt.Printf("catch-up: %d messages in %d frames: %v\n", got, frames, time.Since(t0).Round(time.Millisecond))

	// Send phase: nSenders connections, rate msgs/s overall, latency = write -> `sent` ack.
	go func() { // receiver keeps draining live fan-out
		for {
			if _, err := read(ctx, rc); err != nil {
				return
			}
		}
	}()
	var mu sync.Mutex
	var lat []time.Duration
	var wg sync.WaitGroup
	per := float64(rate) / float64(len(senderUsers))
	env := make([]byte, 300)
	env[0] = 1
	envS := base64.RawURLEncoding.EncodeToString(env)
	for _, su := range senderUsers {
		c, err := dial(ctx, base, su)
		if err != nil {
			return err
		}
		if err := write(ctx, c, map[string]any{"t": "hello", "cursors": [][]any{{chat, nMsgs}}}); err != nil {
			return err
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer c.CloseNow()
			tick := time.NewTicker(time.Duration(float64(time.Second) / per))
			defer tick.Stop()
			end := time.Now().Add(time.Duration(secs) * time.Second)
			sentAt := map[string]time.Time{}
			pending := 0
			rd := make(chan frame, 1024)
			go func() {
				for {
					m, err := read(ctx, c)
					if err != nil {
						close(rd)
						return
					}
					rd <- m
				}
			}()
			for time.Now().Before(end) || pending > 0 {
				select {
				case <-tick.C:
					if time.Now().After(end) {
						continue
					}
					id := store.NewUUID()
					sentAt[id] = time.Now()
					pending++
					_ = write(ctx, c, map[string]any{"t": "send", "chatId": chat, "clientMsgId": id, "envelope": envS})
				case m, ok := <-rd:
					if !ok {
						return
					}
					if m.T == "sent" {
						mu.Lock()
						lat = append(lat, time.Since(sentAt[m.ClientMsgID]))
						mu.Unlock()
						pending--
					}
				}
			}
		}()
	}
	t0 = time.Now()
	wg.Wait()
	el := time.Since(t0)
	sort.Slice(lat, func(i, j int) bool { return lat[i] < lat[j] })
	if len(lat) == 0 {
		return fmt.Errorf("no sends completed")
	}
	pc := func(p float64) time.Duration { return lat[int(float64(len(lat)-1)*p)].Round(10 * time.Microsecond) }
	fmt.Printf("send: %d msgs in %v (%.0f msg/s) over %d connections; latency p50=%v p95=%v p99=%v max=%v\n",
		len(lat), el.Round(time.Millisecond), float64(len(lat))/el.Seconds(), len(senderUsers), pc(.5), pc(.95), pc(.99), lat[len(lat)-1].Round(10*time.Microsecond))
	return nil
}

type frame struct {
	T           string `json:"t"`
	Code        string `json:"code"`
	ClientMsgID string `json:"clientMsgId"`
	HasMore     bool   `json:"hasMore"`
	Items       []struct {
		Seq int64 `json:"seq"`
	} `json:"items"`
}

func dial(ctx context.Context, base string, u user) (*websocket.Conn, error) {
	c, _, err := websocket.Dial(ctx, "ws"+base[len("http"):]+"/ws", &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {auth.CookieName + "=" + u.token}, "Origin": {base}}})
	if err != nil {
		return nil, err
	}
	c.SetReadLimit(16 << 20)
	return c, nil
}

func write(ctx context.Context, c *websocket.Conn, v any) error {
	b, _ := json.Marshal(v)
	return c.Write(ctx, websocket.MessageText, b)
}

func read(ctx context.Context, c *websocket.Conn) (frame, error) {
	_, b, err := c.Read(ctx)
	if err != nil {
		return frame{}, err
	}
	var f frame
	_ = json.Unmarshal(b, &f)
	return f, nil
}
