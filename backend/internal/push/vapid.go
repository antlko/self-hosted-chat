package push

import (
	"context"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var b64u = base64.RawURLEncoding

const settingVAPID = "vapid_private_p256" // settings.value: 32-byte raw P-256 scalar

// VAPID is the server's application-server key pair (RFC 8292).
type VAPID struct {
	priv    *ecdsa.PrivateKey
	pub     []byte // 65-byte uncompressed point
	Subject string // "mailto:" or "https:" contact URL placed in the JWT sub claim
}

// PublicKey returns the base64url (unpadded) applicationServerKey for PushManager.subscribe.
func (v *VAPID) PublicKey() string { return b64u.EncodeToString(v.pub) }

func vapidFromScalar(d []byte) (*VAPID, error) {
	k, err := ecdh.P256().NewPrivateKey(d)
	if err != nil {
		return nil, err
	}
	pub := k.PublicKey().Bytes()
	x, y := new(big.Int).SetBytes(pub[1:33]), new(big.Int).SetBytes(pub[33:])
	return &VAPID{
		priv: &ecdsa.PrivateKey{PublicKey: ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, D: new(big.Int).SetBytes(d)},
		pub:  pub,
	}, nil
}

// LoadOrCreateVAPID returns the stored key pair, generating and persisting one on first start. Concurrent first starts
// converge on a single key (INSERT ... ON CONFLICT DO NOTHING, then read back).
func LoadOrCreateVAPID(ctx context.Context, pool *pgxpool.Pool) (*VAPID, error) {
	read := func() ([]byte, error) {
		var d []byte
		err := pool.QueryRow(ctx, `SELECT value FROM settings WHERE key=$1`, settingVAPID).Scan(&d)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return d, err
	}
	d, err := read()
	if err != nil {
		return nil, err
	}
	if d == nil {
		k, err := ecdh.P256().GenerateKey(rand.Reader)
		if err != nil {
			return nil, err
		}
		if _, err := pool.Exec(ctx, `INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO NOTHING`, settingVAPID, k.Bytes()); err != nil {
			return nil, err
		}
		if d, err = read(); err != nil {
			return nil, err
		}
	}
	return vapidFromScalar(d)
}

// Authorization builds the RFC 8292 header value for a push-service endpoint ("vapid t=<jwt>, k=<key>").
func (v *VAPID) Authorization(endpoint string, now time.Time) (string, error) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", fmt.Errorf("push: bad endpoint")
	}
	jwt, err := v.jwt(audience(u), now.Add(12*time.Hour))
	if err != nil {
		return "", err
	}
	return "vapid t=" + jwt + ", k=" + v.PublicKey(), nil
}

func (v *VAPID) jwt(aud string, exp time.Time) (string, error) {
	sub := v.Subject
	if sub == "" {
		sub = "mailto:admin@localhost.invalid"
	}
	hdr, _ := json.Marshal(map[string]string{"typ": "JWT", "alg": "ES256"})
	claims, _ := json.Marshal(map[string]any{"aud": aud, "exp": exp.Unix(), "sub": sub})
	in := base64.RawURLEncoding.EncodeToString(hdr) + "." + base64.RawURLEncoding.EncodeToString(claims)
	h := sha256.Sum256([]byte(in))
	r, s, err := ecdsa.Sign(rand.Reader, v.priv, h[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64) // JWS ES256 = IEEE P1363 r||s
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return in + "." + b64u.EncodeToString(sig), nil
}

// audience is the RFC 8292 `aud`: scheme://host[:port] of the push service, lower case, default port omitted.
func audience(u *url.URL) string {
	scheme, host, port := strings.ToLower(u.Scheme), strings.ToLower(u.Hostname()), u.Port()
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port == "" || (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		return scheme + "://" + host
	}
	return scheme + "://" + host + ":" + port
}

// Topic is the RFC 8030 Topic header value of MESSAGE pushes for a user: base64url(HMAC-SHA256(key derived from the VAPID
// private key, userID)), 22 characters. Stable per user.
func (v *VAPID) Topic(userID string) string { return v.topic("push-topic-v1|", userID) }

// CallTopic is the Topic of CALL pushes: same construction with its own label, so it is per-user and opaque, but different from
// Topic(user). A later message push therefore no longer replaces an undelivered call push at the push service (RFC 8030 5.4).
func (v *VAPID) CallTopic(userID string) string { return v.topic("push-topic-call-v1|", userID) }

func (v *VAPID) topic(label, userID string) string {
	k := sha256.Sum256(append([]byte(label), v.priv.D.Bytes()...))
	m := hmac.New(sha256.New, k[:])
	m.Write([]byte(userID))
	return b64u.EncodeToString(m.Sum(nil))[:22]
}
