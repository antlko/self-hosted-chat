// Package storetest provides test helpers: an isolated Postgres database per test and key material.
// Tests are skipped when TEST_DATABASE_URL is unset.
package storetest

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/db"
	"self-hosted-chat/internal/store"
)

// New creates a fresh migrated database for the test and returns a Store on it.
func New(t testing.TB) *store.Store {
	t.Helper()
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	name := "s3_" + hex.EncodeToString(b)
	ac, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
	defer ac.Close(ctx)
	if _, err := ac.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(admin)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	dsn := u.String()
	if err := db.Migrate(ctx, dsn); err != nil {
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns = 40
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		c, err := pgx.Connect(context.Background(), admin)
		if err == nil {
			_, _ = c.Exec(context.Background(), "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
			c.Close(context.Background())
		}
	})
	return store.New(pool)
}

// Identity is a test device with real P-256 keys.
type Identity struct {
	DeviceID  string
	DeviceRaw [16]byte
	IK        *ecdsa.PrivateKey
	IKPub     []byte
	SPKPriv   *ecdsa.PrivateKey
	SPKPub    []byte
}

func raw(k *ecdsa.PublicKey) []byte {
	out := make([]byte, 65)
	out[0] = 4
	k.X.FillBytes(out[1:33])
	k.Y.FillBytes(out[33:])
	return out
}

// NewIdentity generates fresh keys and a device id.
func NewIdentity() *Identity {
	ik, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	spk, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	id := &Identity{IK: ik, IKPub: raw(&ik.PublicKey), SPKPriv: spk, SPKPub: raw(&spk.PublicKey)}
	_, _ = rand.Read(id.DeviceRaw[:])
	id.DeviceRaw[6] = id.DeviceRaw[6]&0x0f | 0x40
	id.DeviceRaw[8] = id.DeviceRaw[8]&0x3f | 0x80
	d := id.DeviceRaw
	id.DeviceID = fmt.Sprintf("%x-%x-%x-%x-%x", d[0:4], d[4:6], d[6:8], d[8:10], d[10:])
	return id
}

// Sign returns an IEEE P1363 (r||s) ECDSA P-256/SHA-256 signature.
func (id *Identity) Sign(msg []byte) []byte {
	h := sha256.Sum256(msg)
	r, s, _ := ecdsa.Sign(rand.Reader, id.IK, h[:])
	out := make([]byte, 64)
	r.FillBytes(out[:32])
	s.FillBytes(out[32:])
	return out
}

// SPK returns a signed prekey with the given id.
func (id *Identity) SPK(keyID int32) store.SPK {
	return store.SPK{KeyID: keyID, Pub: id.SPKPub, Sig: id.Sign(auth.SPKMessage(id.DeviceRaw, uint32(keyID), id.SPKPub))}
}

// User is a registered test user.
type User struct {
	*Identity
	UserID string
	Token  string // session cookie value
}

// Register creates a user directly in the store (no invite) with a fresh session.
func Register(t testing.TB, s *store.Store) *User {
	t.Helper()
	id := NewIdentity()
	tok, hash := auth.NewToken()
	p, err := s.RegisterUser(context.Background(), store.RegisterParams{DeviceID: id.DeviceID, IdentityPub: id.IKPub, SPK: id.SPK(1), SessionHash: hash})
	if err != nil {
		t.Fatal(err)
	}
	return &User{Identity: id, UserID: p.UserID, Token: tok}
}

// Eventually polls cond for up to d.
func Eventually(t testing.TB, d time.Duration, cond func() bool, msg string) {
	t.Helper()
	end := time.Now().Add(d)
	for time.Now().Before(end) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timeout: " + msg)
}
