package db

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/pressly/goose/v3"
)

// Needs a real Postgres: set TEST_DATABASE_URL (e.g. postgres://u:p@localhost:5432/postgres).
// Each run creates and drops its own database.
func TestMigrateAgainstPostgres(t *testing.T) {
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	b := make([]byte, 6)
	_, _ = rand.Read(b)
	name := "mig_" + hex.EncodeToString(b)

	ac, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
	defer ac.Close(ctx)
	if _, err := ac.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = ac.Exec(context.Background(), "DROP DATABASE "+name+" WITH (FORCE)") }()

	u, err := url.Parse(admin)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	dsn := u.String()

	for i := 0; i < 2; i++ { // second run must be a no-op
		if err := Migrate(ctx, dsn); err != nil {
			t.Fatalf("migrate run %d: %v", i, err)
		}
	}
	pool, err := Open(ctx, dsn, 10*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, "INSERT INTO schema_check (note) VALUES ('hello')"); err != nil {
		t.Fatalf("schema_check missing: %v", err)
	}
	var n int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM schema_check").Scan(&n); err != nil || n != 1 {
		t.Fatalf("count=%d err=%v", n, err)
	}
}

func TestOpenBadURL(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := Open(ctx, "postgres://u:p@127.0.0.1:1/none", time.Second); err == nil {
		t.Fatal("expected error")
	}
}

// 0032 on a database that already holds accounts: existing users show presence by default, devices have no last_seen_at.
func TestMigration0032OnExistingData(t *testing.T) {
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	name := "mig32_" + hex.EncodeToString(b)
	ac, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
	defer ac.Close(ctx)
	if _, err := ac.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = ac.Exec(context.Background(), "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, _ := url.Parse(admin)
	u.Path = "/" + name
	dsn := u.String()

	sqlDB, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	sub, _ := fsSub()
	provider, err := goose.NewProvider(goose.DialectPostgres, sqlDB, sub)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 31); err != nil {
		t.Fatal(err)
	}
	uid, did := "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO users(id,role) VALUES($1,'user')`, uid); err != nil {
		t.Fatal(err)
	}
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO devices(id,user_id,identity_pub) VALUES($1,$2,$3)`, did, uid, make([]byte, 65)); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, dsn); err != nil {
		t.Fatal(err)
	}
	var show bool
	var seen sql.NullTime
	var day string
	if err := sqlDB.QueryRowContext(ctx, `SELECT u.show_presence, d.last_seen_at, d.last_seen_day::text FROM users u JOIN devices d ON d.user_id=u.id`).Scan(&show, &seen, &day); err != nil {
		t.Fatal(err)
	}
	if !show || seen.Valid || day == "" {
		t.Fatalf("show=%v seen=%v day=%q", show, seen, day)
	}
}

// 0033 (continuity) on a database that already holds users, devices, a chat, a message and a queued to-device message:
// nothing is lost, retired_at starts NULL, the partial unique index replaces UNIQUE(user_id), device_links enforces its checks.
func TestMigration0033OnExistingData(t *testing.T) {
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	name := "mig33_" + hex.EncodeToString(b)
	ac, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
	defer ac.Close(ctx)
	if _, err := ac.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = ac.Exec(context.Background(), "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, _ := url.Parse(admin)
	u.Path = "/" + name
	dsn := u.String()
	sqlDB, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	sub, _ := fsSub()
	provider, err := goose.NewProvider(goose.DialectPostgres, sqlDB, sub)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 32); err != nil {
		t.Fatal(err)
	}
	ex := func(q string, args ...any) {
		t.Helper()
		if _, err := sqlDB.ExecContext(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	u1, d1, u2, d2 := "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"
	chat := "55555555-5555-4555-8555-555555555555"
	ex(`INSERT INTO users(id,role) VALUES($1,'user'),($2,'user')`, u1, u2)
	ex(`INSERT INTO devices(id,user_id,identity_pub) VALUES($1,$2,$3),($4,$5,$3)`, d1, u1, make([]byte, 65), d2, u2)
	ex(`INSERT INTO chats(id,kind,last_seq) VALUES($1,'direct',1)`, chat)
	ex(`INSERT INTO messages(chat_id,seq,sender_device_id,client_msg_id,envelope) VALUES($1,1,$2,$3,'\x01')`, chat, d1, "66666666-6666-4666-8666-666666666666")
	ex(`INSERT INTO device_messages(recipient_device_id,sender_device_id,chat_id,payload) VALUES($1,$2,$3,'\x01')`, d2, d1, chat)
	if err := Migrate(ctx, dsn); err != nil {
		t.Fatal(err)
	}
	var n, retired int
	if err := sqlDB.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM devices), (SELECT count(*) FROM devices WHERE retired_at IS NOT NULL)`).Scan(&n, &retired); err != nil || n != 2 || retired != 0 {
		t.Fatalf("devices=%d retired=%d err=%v", n, retired, err)
	}
	if err := sqlDB.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM messages)+(SELECT count(*) FROM device_messages)`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("data lost: %d %v", n, err)
	}
	// Two ACTIVE devices for one user are refused; a retired one next to an active one is fine.
	d3, d4 := "77777777-7777-4777-8777-777777777777", "88888888-8888-4888-8888-888888888888"
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO devices(id,user_id,identity_pub) VALUES($1,$2,$3)`, d3, u1, make([]byte, 65)); err == nil {
		t.Fatal("second active device accepted")
	}
	ex(`INSERT INTO devices(id,user_id,identity_pub,retired_at) VALUES($1,$2,$3,now())`, d3, u1, make([]byte, 65))
	ex(`INSERT INTO devices(id,user_id,identity_pub,retired_at) VALUES($1,$2,$3,now())`, d4, u1, make([]byte, 65))
	ex(`UPDATE devices SET retired_at=now() WHERE id=$1`, d1)
	ex(`UPDATE devices SET retired_at=NULL WHERE id=$1`, d1) // d1 is the only active one again
	if _, err := sqlDB.ExecContext(ctx, `UPDATE devices SET retired_at=NULL WHERE id=$1`, d3); err == nil {
		t.Fatal("un-retiring a second device accepted")
	}
	// device_links checks.
	link, sig, rka := make([]byte, 123), make([]byte, 64), make([]byte, 106)
	ex(`INSERT INTO device_links(user_id,kind,link,sig) VALUES($1,'move',$2,$3)`, u1, link, sig)
	ex(`INSERT INTO device_links(user_id,kind,link,sig,rka,rka_sig) VALUES($1,'recovery',$2,$3,$4,$3)`, u1, link, sig, rka)
	for name, c := range map[string]struct {
		q    string
		args []any
	}{
		"bad kind":           {`INSERT INTO device_links(user_id,kind,link,sig) VALUES($1,'other',$2,$3)`, []any{u1, link, sig}},
		"short link":         {`INSERT INTO device_links(user_id,kind,link,sig) VALUES($1,'move',$2,$3)`, []any{u1, link[:122], sig}},
		"short sig":          {`INSERT INTO device_links(user_id,kind,link,sig) VALUES($1,'move',$2,$3)`, []any{u1, link, sig[:63]}},
		"move with rka":      {`INSERT INTO device_links(user_id,kind,link,sig,rka,rka_sig) VALUES($1,'move',$2,$3,$4,$3)`, []any{u1, link, sig, rka}},
		"recovery without":   {`INSERT INTO device_links(user_id,kind,link,sig) VALUES($1,'recovery',$2,$3)`, []any{u1, link, sig}},
		"recovery rka only":  {`INSERT INTO device_links(user_id,kind,link,sig,rka) VALUES($1,'recovery',$2,$3,$4)`, []any{u1, link, sig, rka}},
		"recovery short rka": {`INSERT INTO device_links(user_id,kind,link,sig,rka,rka_sig) VALUES($1,'recovery',$2,$3,$4,$3)`, []any{u1, link, sig, rka[:105]}},
		"unknown user":       {`INSERT INTO device_links(user_id,kind,link,sig) VALUES('99999999-9999-4999-8999-999999999999','move',$1,$2)`, []any{link, sig}},
	} {
		if _, err := sqlDB.ExecContext(ctx, c.q, c.args...); err == nil {
			t.Fatalf("%s accepted", name)
		}
	}
}
