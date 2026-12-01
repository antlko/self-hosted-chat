// Package continuity parses and verifies continuity links (docs/PROTOCOL.md "Continuity links"): signed statements that
// bind a user's successive devices. The server only STORES and re-publishes them; it never has a key that could sign one.
// Stdlib only; independent of internal/auth (auth imports store, store imports this package).
package continuity

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"math/big"
)

// Kinds.
const (
	KindMove     byte = 0x01
	KindRecovery byte = 0x02
)

// Sizes and labels.
const (
	Version   = 0x01
	LinkLen   = 123
	RKALen    = 106
	SigLen    = 64
	PubLen    = 65
	linkLabel = "cont-v1"
	rkaLabel  = "rk-v1"
	tsOff     = 115
)

// MaxFutureMs is how far ahead of the server clock a link timestamp may be (10 minutes).
const MaxFutureMs = 10 * 60 * 1000

// Errors.
var (
	ErrFormat    = errors.New("continuity: bad format")
	ErrSignature = errors.New("continuity: bad signature")
	ErrBinding   = errors.New("continuity: fields do not match")
)

// Link is the parsed fixed-layout statement.
type Link struct {
	Kind      byte
	UserID    [16]byte
	OldDevice [16]byte
	NewDevice [16]byte
	IKNew     []byte // 65 B
	TS        int64  // ms since epoch
}

// ParseLink parses the 123-byte link.
func ParseLink(b []byte) (Link, error) {
	var l Link
	if len(b) != LinkLen || b[0] != Version || (b[1] != KindMove && b[1] != KindRecovery) {
		return l, ErrFormat
	}
	l.Kind = b[1]
	copy(l.UserID[:], b[2:18])
	copy(l.OldDevice[:], b[18:34])
	copy(l.NewDevice[:], b[34:50])
	l.IKNew = append([]byte(nil), b[50:115]...)
	ts := binary.BigEndian.Uint64(b[tsOff:])
	if ts > 1<<62 {
		return l, ErrFormat
	}
	l.TS = int64(ts)
	return l, nil
}

// LinkTS extracts the timestamp of a stored link (0 when malformed).
func LinkTS(b []byte) int64 {
	l, err := ParseLink(b)
	if err != nil {
		return 0
	}
	return l.TS
}

// RKA is the parsed recovery-key attestation.
type RKA struct {
	UserID   [16]byte
	DeviceID [16]byte
	RKPub    []byte // 65 B
	TS       int64
}

// ParseRKA parses the 106-byte attestation 0x01 || userId || deviceId || RK_pub || ts(u64).
func ParseRKA(b []byte) (RKA, error) {
	var a RKA
	if len(b) != RKALen || b[0] != Version {
		return a, ErrFormat
	}
	copy(a.UserID[:], b[1:17])
	copy(a.DeviceID[:], b[17:33])
	a.RKPub = append([]byte(nil), b[33:98]...)
	ts := binary.BigEndian.Uint64(b[98:])
	if ts > 1<<62 {
		return a, ErrFormat
	}
	a.TS = int64(ts)
	return a, nil
}

func parsePub(raw []byte) (*ecdsa.PublicKey, bool) {
	if len(raw) != PubLen || raw[0] != 4 {
		return nil, false
	}
	x := new(big.Int).SetBytes(raw[1:33])
	y := new(big.Int).SetBytes(raw[33:])
	if !elliptic.P256().IsOnCurve(x, y) { //nolint:staticcheck // raw-point validation only
		return nil, false
	}
	return &ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, true
}

// ValidPub reports whether raw is an on-curve uncompressed P-256 point.
func ValidPub(raw []byte) bool { _, ok := parsePub(raw); return ok }

// verify checks an ECDSA P-256/SHA-256 IEEE-P1363 signature.
func verify(pub, msg, sig []byte) bool {
	k, ok := parsePub(pub)
	if !ok || len(sig) != SigLen {
		return false
	}
	h := sha256.Sum256(msg)
	return ecdsa.Verify(k, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

// LinkMessage is "cont-v1" || link, the signed input.
func LinkMessage(link []byte) []byte { return append([]byte(linkLabel), link...) }

// RKAMessage is "rk-v1" || rka.
func RKAMessage(rka []byte) []byte { return append([]byte(rkaLabel), rka...) }

// VerifyMove checks a kind-move link: well-formed, kind byte move, signature by the old device's identity key.
func VerifyMove(link, sig, oldIK []byte) (Link, error) {
	l, err := ParseLink(link)
	if err != nil {
		return l, err
	}
	if l.Kind != KindMove {
		return l, ErrBinding
	}
	if !ValidPub(l.IKNew) {
		return l, ErrFormat
	}
	if !verify(oldIK, LinkMessage(link), sig) {
		return l, ErrSignature
	}
	return l, nil
}

// VerifyRecovery checks a kind-recovery link: the attestation is signed by attestIK (the identity key of device
// attestDevice on the chain), names the same user and attestDevice, and the link is signed by the attested RK_pub.
func VerifyRecovery(link, sig, rka, rkaSig, attestIK []byte, attestDevice [16]byte) (Link, error) {
	l, err := ParseLink(link)
	if err != nil {
		return l, err
	}
	if l.Kind != KindRecovery {
		return l, ErrBinding
	}
	if !ValidPub(l.IKNew) {
		return l, ErrFormat
	}
	a, err := ParseRKA(rka)
	if err != nil {
		return l, err
	}
	if a.UserID != l.UserID || a.DeviceID != attestDevice {
		return l, ErrBinding
	}
	if !ValidPub(a.RKPub) {
		return l, ErrFormat
	}
	if !verify(attestIK, RKAMessage(rka), rkaSig) {
		return l, ErrSignature
	}
	if !verify(a.RKPub, LinkMessage(link), sig) {
		return l, ErrSignature
	}
	return l, nil
}

// SPKMessage is "spk-v1" || deviceId(16) || keyId(u32 BE) || SPK_pub (docs/PROTOCOL.md section 2).
func SPKMessage(deviceID [16]byte, keyID uint32, spkPub []byte) []byte {
	m := append([]byte("spk-v1"), deviceID[:]...)
	m = binary.BigEndian.AppendUint32(m, keyID)
	return append(m, spkPub...)
}

// CheckSPK validates a signed prekey against the device identity key (same rules as the API's checkSPK).
func CheckSPK(deviceID [16]byte, ik []byte, keyID int32, pub, sig []byte) bool {
	if keyID < 0 || len(pub) != PubLen || len(sig) != SigLen || !ValidPub(pub) {
		return false
	}
	return verify(ik, SPKMessage(deviceID, uint32(keyID), pub), sig)
}

// VerifyRKA checks an attestation signature: Sign(IK, "rk-v1" || rka).
func VerifyRKA(ik, rka, rkaSig []byte) bool { return verify(ik, RKAMessage(rka), rkaSig) }
