// Package auth holds the small stdlib crypto checks the server needs and session/challenge helpers.
// The server never sees plaintext; these functions only verify public-key signatures and hash tokens.
package auth

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1" //nolint:gosec // coturn REST credentials mandate HMAC-SHA1
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"math/big"
	"strconv"
	"time"
)

// ParseIdentityPub parses a raw uncompressed P-256 point (65 bytes, 0x04||X||Y) and checks it is on the curve.
func ParseIdentityPub(raw []byte) (*ecdsa.PublicKey, bool) {
	if len(raw) != 65 || raw[0] != 4 {
		return nil, false
	}
	x := new(big.Int).SetBytes(raw[1:33])
	y := new(big.Int).SetBytes(raw[33:])
	if !elliptic.P256().IsOnCurve(x, y) { //nolint:staticcheck // raw-point validation only
		return nil, false
	}
	return &ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, true
}

// VerifyP1363 verifies an ECDSA P-256/SHA-256 signature in IEEE P1363 form (r||s, 64 bytes) over msg.
func VerifyP1363(pub []byte, msg, sig []byte) bool {
	k, ok := ParseIdentityPub(pub)
	if !ok || len(sig) != 64 {
		return false
	}
	h := sha256.Sum256(msg)
	return ecdsa.Verify(k, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

// AuthMessage is the signed login challenge: "auth-v1" || origin || nonce32.
func AuthMessage(origin string, nonce []byte) []byte {
	m := append([]byte("auth-v1"), origin...)
	return append(m, nonce...)
}

// RecoveryMessage is the signed recovery challenge: "recover-v1" || origin || nonce32 (signed by the recovery key RK).
func RecoveryMessage(origin string, nonce []byte) []byte {
	m := append([]byte("recover-v1"), origin...)
	return append(m, nonce...)
}

// SPKMessage is the signed-prekey statement: "spk-v1" || deviceId(16) || keyId(u32 BE) || SPK_pub.
func SPKMessage(deviceID [16]byte, keyID uint32, spkPub []byte) []byte {
	m := append([]byte("spk-v1"), deviceID[:]...)
	m = binary.BigEndian.AppendUint32(m, keyID)
	return append(m, spkPub...)
}

// Fingerprint is SHA-256("fp-v1" || IK_pub).
func Fingerprint(ikPub []byte) [32]byte { return sha256.Sum256(append([]byte("fp-v1"), ikPub...)) }

// NewToken returns a random 256-bit session token (base64url) and its SHA-256 hash (what the DB stores).
func NewToken() (token string, hash []byte) {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b), HashToken(b)
}

// HashToken hashes raw token bytes.
func HashToken(raw []byte) []byte { h := sha256.Sum256(raw); return h[:] }

// HashTokenString decodes a base64url token and hashes it; ok=false for malformed tokens.
func HashTokenString(tok string) ([]byte, bool) {
	raw, err := base64.RawURLEncoding.DecodeString(tok)
	if err != nil || len(raw) != 32 {
		return nil, false
	}
	return HashToken(raw), true
}

// TurnCredentials builds coturn "use-auth-secret" REST credentials:
// username "<expiryUnix>:<random>", password base64(HMAC-SHA1(secret, username)).
func TurnCredentials(secret string, now time.Time, ttl time.Duration) (username, password string) {
	r := make([]byte, 8)
	_, _ = rand.Read(r)
	username = strconv.FormatInt(now.Add(ttl).Unix(), 10) + ":" + base64.RawURLEncoding.EncodeToString(r)
	m := hmac.New(sha1.New, []byte(secret))
	m.Write([]byte(username))
	return username, base64.StdEncoding.EncodeToString(m.Sum(nil))
}
