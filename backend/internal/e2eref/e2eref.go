// Package e2eref is an independent, stdlib-only reference implementation of
// the E2E protocol specified in docs/PROTOCOL.md. It exists to cross-check the
// TypeScript implementation (web-ui/src/crypto) and to generate
// docs/PROTOCOL-vectors.json. It is NOT used by the server at runtime.
package e2eref

//go:generate go run ./gen ../../../docs/PROTOCOL-vectors.json

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/asn1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math/big"
	"strings"
)

const (
	ProtoVersion = 1
	TypeMsg      = 1
	TypeSKD      = 2
	MaxSkip      = 2000
	ChunkSize    = 64 * 1024
	PadBlock     = 256
	MaxPlaintext = 4 << 20
	GCMTag       = 16
	PBKDF2Iters  = 600000
)

var (
	ErrFormat   = errors.New("e2eref: malformed input")
	ErrAuth     = errors.New("e2eref: authentication failed")
	ErrReplay   = errors.New("e2eref: replay or expired message key")
	ErrTooFar   = errors.New("e2eref: counter too far ahead")
	ErrSkId     = errors.New("e2eref: sender key id mismatch")
	ErrInternal = errors.New("e2eref: internal")
)

func u32(v uint32) []byte { b := make([]byte, 4); binary.BigEndian.PutUint32(b, v); return b }

func cat(parts ...[]byte) []byte { return bytes.Join(parts, nil) }

func HMAC(key, data []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(data)
	return m.Sum(nil)
}

func HKDF(ikm, salt, info []byte, n int) []byte {
	k, err := hkdf.Key(sha256.New, ikm, salt, string(info), n)
	if err != nil {
		panic(err)
	}
	return k
}

func SHA256(parts ...[]byte) []byte { h := sha256.Sum256(cat(parts...)); return h[:] }

func gcm(key []byte) cipher.AEAD {
	b, err := aes.NewCipher(key)
	if err != nil {
		panic(err)
	}
	g, err := cipher.NewGCM(b)
	if err != nil {
		panic(err)
	}
	return g
}

// ---- keys ----

// IdentityFromScalar builds an ECDSA P-256 key from a raw 32-byte scalar.
func IdentityFromScalar(d []byte) (*ecdsa.PrivateKey, error) {
	return ecdsa.ParseRawPrivateKey(elliptic.P256(), d)
}

func GenerateIdentity() (*ecdsa.PrivateKey, error) {
	return ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
}

func PubRaw(k *ecdsa.PublicKey) []byte {
	b, err := k.Bytes()
	if err != nil {
		panic(err)
	}
	return b
}

func ParseIdentityPub(raw []byte) (*ecdsa.PublicKey, error) {
	if len(raw) != 65 {
		return nil, ErrFormat
	}
	k, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw)
	if err != nil {
		return nil, ErrFormat
	}
	return k, nil
}

type ecdsaSig struct{ R, S *big.Int }

// Sign returns an IEEE P1363 (r||s, 64 byte) ECDSA-SHA256 signature.
func Sign(k *ecdsa.PrivateKey, msg []byte) ([]byte, error) {
	d := sha256.Sum256(msg)
	der, err := ecdsa.SignASN1(rand.Reader, k, d[:])
	if err != nil {
		return nil, err
	}
	var s ecdsaSig
	if _, err := asn1.Unmarshal(der, &s); err != nil {
		return nil, err
	}
	out := make([]byte, 64)
	s.R.FillBytes(out[:32])
	s.S.FillBytes(out[32:])
	return out, nil
}

func Verify(pub []byte, msg, sig []byte) bool {
	if len(sig) != 64 {
		return false
	}
	k, err := ParseIdentityPub(pub)
	if err != nil {
		return false
	}
	der, err := asn1.Marshal(ecdsaSig{new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])})
	if err != nil {
		return false
	}
	d := sha256.Sum256(msg)
	return ecdsa.VerifyASN1(k, d[:], der)
}

func Fingerprint(ikPub []byte) []byte { return SHA256([]byte("fp-v1"), ikPub) }

func spkSigInput(deviceID []byte, keyID uint32, spkPub []byte) []byte {
	return cat([]byte("spk-v1"), deviceID, u32(keyID), spkPub)
}

func SignSPK(ik *ecdsa.PrivateKey, deviceID []byte, keyID uint32, spkPub []byte) ([]byte, error) {
	if len(deviceID) != 16 || len(spkPub) != 65 {
		return nil, ErrFormat
	}
	return Sign(ik, spkSigInput(deviceID, keyID, spkPub))
}

func VerifySPK(ikPub, deviceID []byte, keyID uint32, spkPub, sig []byte) bool {
	if len(deviceID) != 16 || len(spkPub) != 65 {
		return false
	}
	return Verify(ikPub, spkSigInput(deviceID, keyID, spkPub), sig)
}

// ---- sender key chain ----

func ChainStep(ck []byte) (mk, next []byte) { return HMAC(ck, []byte{1}), HMAC(ck, []byte{2}) }

func MsgKeyNonce(mk []byte) (key, nonce []byte) {
	o := HKDF(mk, make([]byte, 32), []byte("msg-v1"), 44)
	return o[:32], o[32:]
}

type SenderChain struct {
	SkID uint32
	N    uint32
	CK   []byte
}

func NewSenderChain(skID uint32, n uint32, ck []byte) (*SenderChain, error) {
	if len(ck) != 32 {
		return nil, ErrFormat
	}
	return &SenderChain{skID, n, append([]byte(nil), ck...)}, nil
}

// Next returns the key/nonce for the current counter and advances the chain.
func (s *SenderChain) Next() (n uint32, key, nonce []byte, err error) {
	if s.N == 0xFFFFFFFF {
		return 0, nil, nil, ErrTooFar
	}
	mk, nx := ChainStep(s.CK)
	key, nonce = MsgKeyNonce(mk)
	n = s.N
	s.CK, s.N = nx, s.N+1
	return
}

type ReceiverChain struct {
	SkID    uint32
	Next    uint32
	CK      []byte
	Skipped map[uint32][]byte
}

func NewReceiverChain(skID, next uint32, ck []byte) (*ReceiverChain, error) {
	if len(ck) != 32 {
		return nil, ErrFormat
	}
	return &ReceiverChain{skID, next, append([]byte(nil), ck...), map[uint32][]byte{}}, nil
}

// take derives the message key for counter n without mutating state; commit applies it.
func (r *ReceiverChain) take(n uint32) (mk []byte, commit func(), err error) {
	if n < r.Next {
		m, ok := r.Skipped[n]
		if !ok {
			return nil, nil, ErrReplay
		}
		return m, func() { delete(r.Skipped, n) }, nil
	}
	if n == 0xFFFFFFFF || uint64(n)-uint64(r.Next) > MaxSkip {
		return nil, nil, ErrTooFar
	}
	ck := r.CK
	skipped := map[uint32][]byte{}
	for i := r.Next; i < n; i++ {
		m, nx := ChainStep(ck)
		skipped[i] = m
		ck = nx
	}
	mk, nx := ChainStep(ck)
	return mk, func() {
		for k, v := range skipped {
			r.Skipped[k] = v
		}
		for len(r.Skipped) > MaxSkip { // drop oldest
			var min uint32 = 0xFFFFFFFF
			for k := range r.Skipped {
				if k < min {
					min = k
				}
			}
			delete(r.Skipped, min)
		}
		r.CK, r.Next = nx, n+1
	}, nil
}

// ShouldInstallSKD reports whether an SKD may replace the stored chain for the same (senderDev, skId):
// only if nStart is strictly greater than the chain's next counter.
func ShouldInstallSKD(existing *ReceiverChain, skID, nStart uint32) bool {
	if existing == nil || existing.SkID != skID {
		return true
	}
	return nStart > existing.Next
}

// ---- padding ----

func Pad(p []byte) []byte {
	l := len(p) + 1
	total := (l + PadBlock - 1) / PadBlock * PadBlock
	out := make([]byte, total)
	copy(out, p)
	out[len(p)] = 0x80
	return out
}

func Unpad(p []byte) ([]byte, error) {
	if len(p) == 0 || len(p)%PadBlock != 0 {
		return nil, ErrFormat
	}
	i := len(p) - 1
	for i >= 0 && p[i] == 0 {
		i--
	}
	if i < 0 || p[i] != 0x80 {
		return nil, ErrFormat
	}
	return p[:i], nil
}

// ---- message envelope ----

type MsgContext struct {
	ChatID, SenderDev, ClientMsgID []byte // 16 bytes each
}

func (c MsgContext) valid() bool {
	return len(c.ChatID) == 16 && len(c.SenderDev) == 16 && len(c.ClientMsgID) == 16
}

func msgAAD(c MsgContext, skID, n uint32) []byte {
	return cat([]byte("msg-v1"), c.ChatID, c.SenderDev, c.ClientMsgID, []byte{ProtoVersion, TypeMsg}, u32(skID), u32(n))
}

// SealMessage returns the envelope; the chain is advanced.
func SealMessage(ik *ecdsa.PrivateKey, c MsgContext, ch *SenderChain, plaintext []byte) ([]byte, error) {
	if !c.valid() || len(plaintext) > MaxPlaintext {
		return nil, ErrFormat
	}
	skID := ch.SkID
	n, key, nonce, err := ch.Next()
	if err != nil {
		return nil, err
	}
	aad := msgAAD(c, skID, n)
	ct := gcm(key).Seal(nil, nonce, Pad(plaintext), aad)
	sig, err := Sign(ik, cat(aad, ct))
	if err != nil {
		return nil, err
	}
	return cat([]byte{ProtoVersion, TypeMsg}, u32(skID), u32(n), ct, sig), nil
}

// EnvelopeHeader extracts skId and n from an envelope.
func EnvelopeHeader(env []byte) (skID, n uint32, err error) {
	if len(env) < 10+PadBlock+GCMTag+64 {
		return 0, 0, ErrFormat
	}
	if env[0] != ProtoVersion || env[1] != TypeMsg {
		return 0, 0, ErrFormat
	}
	return binary.BigEndian.Uint32(env[2:6]), binary.BigEndian.Uint32(env[6:10]), nil
}

func OpenMessage(senderIK []byte, c MsgContext, ch *ReceiverChain, env []byte) ([]byte, error) {
	if !c.valid() {
		return nil, ErrFormat
	}
	skID, n, err := EnvelopeHeader(env)
	if err != nil {
		return nil, err
	}
	ct := env[10 : len(env)-64]
	sig := env[len(env)-64:]
	if len(ct) > MaxPlaintext+PadBlock+GCMTag || (len(ct)-GCMTag)%PadBlock != 0 {
		return nil, ErrFormat
	}
	if skID != ch.SkID {
		return nil, ErrSkId
	}
	aad := msgAAD(c, skID, n)
	if !Verify(senderIK, cat(aad, ct), sig) {
		return nil, ErrAuth
	}
	mk, commit, err := ch.take(n)
	if err != nil {
		return nil, err
	}
	key, nonce := MsgKeyNonce(mk)
	padded, err := gcm(key).Open(nil, nonce, ct, aad)
	if err != nil {
		return nil, ErrAuth
	}
	pt, err := Unpad(padded)
	if err != nil {
		return nil, ErrAuth
	}
	commit()
	return pt, nil
}

// ---- SKD ----

type SKDParams struct {
	SenderIK     *ecdsa.PrivateKey
	ChatID       []byte
	SenderDev    []byte
	RecipientDev []byte
	SpkID        uint32
	RecipientSPK []byte // raw 65
	SkID         uint32
	NStart       uint32
	CK           []byte
	Ephemeral    *ecdh.PrivateKey // injectable; random when nil
	Nonce        []byte           // injectable; random when nil
}

func skdKey(ss, ePub, spkPub []byte) []byte {
	return HKDF(ss, cat(ePub, spkPub), []byte("skd-v1"), 32)
}

func skdHeader(chatID, sDev, dDev []byte, spkID uint32, ePub []byte) []byte {
	return cat([]byte{ProtoVersion, TypeSKD}, chatID, sDev, dDev, u32(spkID), ePub)
}

const skdHdrLen = 2 + 16 + 16 + 16 + 4 + 65

func SealSKD(p SKDParams) ([]byte, error) {
	if len(p.ChatID) != 16 || len(p.SenderDev) != 16 || len(p.RecipientDev) != 16 || len(p.CK) != 32 || len(p.RecipientSPK) != 65 {
		return nil, ErrFormat
	}
	spk, err := ecdh.P256().NewPublicKey(p.RecipientSPK)
	if err != nil {
		return nil, ErrFormat
	}
	e := p.Ephemeral
	if e == nil {
		if e, err = ecdh.P256().GenerateKey(rand.Reader); err != nil {
			return nil, err
		}
	}
	nonce := p.Nonce
	if nonce == nil {
		nonce = make([]byte, 12)
		if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
			return nil, err
		}
	}
	if len(nonce) != 12 {
		return nil, ErrFormat
	}
	ss, err := e.ECDH(spk)
	if err != nil {
		return nil, ErrFormat
	}
	ePub := e.PublicKey().Bytes()
	k := skdKey(ss, ePub, p.RecipientSPK)
	hdr := skdHeader(p.ChatID, p.SenderDev, p.RecipientDev, p.SpkID, ePub)
	ct := gcm(k).Seal(nil, nonce, cat(p.ChatID, u32(p.SkID), u32(p.NStart), p.CK), hdr)
	sig, err := Sign(p.SenderIK, cat(hdr, nonce, ct))
	if err != nil {
		return nil, err
	}
	return cat(hdr, nonce, ct, sig), nil
}

type SKD struct {
	ChatID, SenderDev []byte
	SkID, NStart      uint32
	CK                []byte
}

func OpenSKD(spkPriv *ecdh.PrivateKey, spkID uint32, recipientDev, senderIK, expectedChatID, expectedSenderDev, wire []byte) (*SKD, error) {
	const ctLen = 16 + 4 + 4 + 32 + GCMTag
	if len(wire) != skdHdrLen+12+ctLen+64 || len(recipientDev) != 16 || len(expectedChatID) != 16 || len(expectedSenderDev) != 16 {
		return nil, ErrFormat
	}
	hdr, nonce := wire[:skdHdrLen], wire[skdHdrLen:skdHdrLen+12]
	ct, sig := wire[skdHdrLen+12:len(wire)-64], wire[len(wire)-64:]
	if hdr[0] != ProtoVersion || hdr[1] != TypeSKD {
		return nil, ErrFormat
	}
	if !Verify(senderIK, cat(hdr, nonce, ct), sig) {
		return nil, ErrAuth
	}
	if !bytes.Equal(hdr[2:18], expectedChatID) || !bytes.Equal(hdr[18:34], expectedSenderDev) {
		return nil, ErrFormat
	}
	if !bytes.Equal(hdr[34:50], recipientDev) || binary.BigEndian.Uint32(hdr[50:54]) != spkID {
		return nil, ErrFormat
	}
	ePub := hdr[54:]
	e, err := ecdh.P256().NewPublicKey(ePub)
	if err != nil {
		return nil, ErrFormat
	}
	ss, err := spkPriv.ECDH(e)
	if err != nil {
		return nil, ErrAuth
	}
	pt, err := gcm(skdKey(ss, ePub, spkPriv.PublicKey().Bytes())).Open(nil, nonce, ct, hdr)
	if err != nil {
		return nil, ErrAuth
	}
	if !bytes.Equal(pt[:16], hdr[2:18]) {
		return nil, ErrAuth
	}
	return &SKD{hdr[2:18], hdr[18:34], binary.BigEndian.Uint32(pt[16:20]), binary.BigEndian.Uint32(pt[20:24]), pt[24:56]}, nil
}

// ---- media (STREAM) ----

func mediaNonce(prefix []byte, i uint32) []byte { return cat(prefix, u32(i)) }

func mediaAAD(i uint32, final bool) []byte {
	f := byte(0)
	if final {
		f = 1
	}
	return cat([]byte("media-v1"), u32(i), []byte{f})
}

func EncryptChunk(key, prefix []byte, i uint32, final bool, pt []byte) ([]byte, error) {
	if len(key) != 32 || len(prefix) != 8 || len(pt) > ChunkSize || (!final && len(pt) != ChunkSize) {
		return nil, ErrFormat
	}
	return gcm(key).Seal(nil, mediaNonce(prefix, i), pt, mediaAAD(i, final)), nil
}

func DecryptChunk(key, prefix []byte, i uint32, final bool, ct []byte) ([]byte, error) {
	if len(key) != 32 || len(prefix) != 8 || len(ct) < GCMTag || len(ct) > ChunkSize+GCMTag || (!final && len(ct) != ChunkSize+GCMTag) {
		return nil, ErrFormat
	}
	pt, err := gcm(key).Open(nil, mediaNonce(prefix, i), ct, mediaAAD(i, final))
	if err != nil {
		return nil, ErrAuth
	}
	return pt, nil
}

// EncryptMedia splits data into 64 KiB chunks; an empty file is one empty final chunk.
func EncryptMedia(key, prefix, data []byte) ([]byte, error) {
	var out []byte
	nChunks := len(data)/ChunkSize + 1 // the final chunk may be empty only for empty/aligned? see below
	if len(data) > 0 && len(data)%ChunkSize == 0 {
		nChunks = len(data) / ChunkSize
	}
	for i := 0; i < nChunks; i++ {
		lo, hi := i*ChunkSize, min((i+1)*ChunkSize, len(data))
		c, err := EncryptChunk(key, prefix, uint32(i), i == nChunks-1, data[lo:hi])
		if err != nil {
			return nil, err
		}
		out = append(out, c...)
	}
	return out, nil
}

func DecryptMedia(key, prefix, ct []byte) ([]byte, error) {
	const cl = ChunkSize + GCMTag
	if len(ct) < GCMTag {
		return nil, ErrFormat
	}
	nChunks := (len(ct) + cl - 1) / cl
	var out []byte
	for i := 0; i < nChunks; i++ {
		lo, hi := i*cl, min((i+1)*cl, len(ct))
		final := i == nChunks-1
		if !final && hi-lo != cl {
			return nil, ErrFormat
		}
		p, err := DecryptChunk(key, prefix, uint32(i), final, ct[lo:hi])
		if err != nil {
			return nil, err
		}
		out = append(out, p...)
	}
	return out, nil
}

// ---- invite, proof, safety number ----

func EncodeInvite(inviteID, secret, fpPrefix []byte) (string, error) {
	if len(inviteID) != 16 || len(secret) != 16 || len(fpPrefix) != 16 {
		return "", ErrFormat
	}
	return base64.RawURLEncoding.EncodeToString(cat(inviteID, secret, fpPrefix)), nil
}

func DecodeInvite(code string) (inviteID, secret, fpPrefix []byte, err error) {
	if len(code) != 64 {
		return nil, nil, nil, ErrFormat
	}
	b, err := base64.RawURLEncoding.Strict().DecodeString(code)
	if err != nil || len(b) != 48 {
		return nil, nil, nil, ErrFormat
	}
	return b[:16], b[16:32], b[32:], nil
}

func JoinProof(secret, inviteID, chatID, fpInvitee []byte) []byte {
	return HMAC(secret, cat([]byte("join-v1"), inviteID, chatID, fpInvitee))
}

func CTEqual(a, b []byte) bool { return len(a) == len(b) && subtle.ConstantTimeCompare(a, b) == 1 }

func safetyHash(fpA, fpB []byte) []byte {
	lo, hi := fpA, fpB
	if bytes.Compare(fpA, fpB) > 0 {
		lo, hi = fpB, fpA
	}
	h := sha512.Sum512(cat([]byte("sn-v1"), lo, hi))
	return h[:30]
}

// SafetyNumber returns 60 digits as 12 space-separated groups of 5.
func SafetyNumber(fpA, fpB []byte) string {
	h := safetyHash(fpA, fpB)
	var sb strings.Builder
	for i := 0; i < 6; i++ {
		var v uint64
		for _, b := range h[i*5 : i*5+5] {
			v = v<<8 | uint64(b)
		}
		d := fmt.Sprintf("%010d", v%10000000000)
		if i > 0 {
			sb.WriteByte(' ')
		}
		sb.WriteString(d[:5] + " " + d[5:])
	}
	return sb.String()
}

func SafetyQRPayload(fpA, fpB []byte) string {
	return "sn1:" + strings.ReplaceAll(SafetyNumber(fpA, fpB), " ", "")
}

// ---- LDK wrap ----

func ldkAAD(iters uint32, salt []byte) []byte { return cat([]byte("ldk-v1"), u32(iters), salt) }

// WrapLDK: 0x01||iters(u32)||salt(16)||nonce(12)||ct(32+16). Passphrase is used as given (caller NFKC-normalises).
func WrapLDK(pass string, ldk, salt, nonce []byte, iters int) ([]byte, error) {
	if len(ldk) != 32 || len(salt) != 16 || len(nonce) != 12 || iters < 1 {
		return nil, ErrFormat
	}
	k, err := pbkdf2.Key(sha256.New, pass, salt, iters, 32)
	if err != nil {
		return nil, err
	}
	ct := gcm(k).Seal(nil, nonce, ldk, ldkAAD(uint32(iters), salt))
	return cat([]byte{1}, u32(uint32(iters)), salt, nonce, ct), nil
}

func UnwrapLDK(pass string, blob []byte, minIters uint32) ([]byte, error) {
	if len(blob) != 1+4+16+12+32+GCMTag || blob[0] != 1 {
		return nil, ErrFormat
	}
	iters := binary.BigEndian.Uint32(blob[1:5])
	if iters < max(1, minIters) || iters > 10_000_000 {
		return nil, ErrFormat
	}
	salt, nonce, ct := blob[5:21], blob[21:33], blob[33:]
	k, err := pbkdf2.Key(sha256.New, pass, salt, int(iters), 32)
	if err != nil {
		return nil, err
	}
	pt, err := gcm(k).Open(nil, nonce, ct, ldkAAD(iters, salt))
	if err != nil {
		return nil, ErrAuth
	}
	return pt, nil
}
