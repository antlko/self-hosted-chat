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
