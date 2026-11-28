// Package push sends opt-in Web Push wake-ups (RFC 8030) with payloads encrypted per RFC 8291 (aes128gcm, RFC 8188) and
// authenticated with VAPID (RFC 8292). Stdlib only. See docs/PUSH.md.
package push

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"errors"
)

const (
	recordSize  = 4096 // rs in the RFC 8188 header; our payloads are far smaller (one record)
	padTo       = 96   // plaintexts are padded to one fixed size: ciphertext length does not reveal the kind (headers still can: docs/PUSH.md)
	maxPlain    = recordSize - 16 - 1
	keyIDLength = 65
)

// ErrBadSubscription means the subscription keys are unusable.
var ErrBadSubscription = errors.New("push: bad subscription keys")

// Encrypt encrypts plaintext for a subscription (uaPub: 65-byte uncompressed P-256 point, authSecret: 16 bytes) into an
// aes128gcm body ready to POST to the push service.
func Encrypt(uaPub, authSecret, plaintext []byte) ([]byte, error) {
	as, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	return encryptWith(as, salt, uaPub, authSecret, plaintext)
}

func encryptWith(as *ecdh.PrivateKey, salt, uaPub, authSecret, plaintext []byte) ([]byte, error) {
	if len(authSecret) != 16 || len(salt) != 16 || len(plaintext) > maxPlain {
		return nil, ErrBadSubscription
	}
	ua, err := ecdh.P256().NewPublicKey(uaPub)
	if err != nil {
		return nil, ErrBadSubscription
	}
	secret, err := as.ECDH(ua)
	if err != nil {
		return nil, ErrBadSubscription
	}
	asPub := as.PublicKey().Bytes()
	cek, nonce, err := deriveKeys(secret, authSecret, salt, uaPub, asPub)
	if err != nil {
		return nil, err
	}
	// plaintext || 0x02 (last-record delimiter) || zero padding
	rec := make([]byte, 0, recordSize)
	rec = append(rec, plaintext...)
	rec = append(rec, 0x02)
	for len(rec) < padTo {
		rec = append(rec, 0)
	}
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	out := make([]byte, 0, 16+4+1+keyIDLength+len(rec)+16)
	out = append(out, salt...)
	out = binary.BigEndian.AppendUint32(out, recordSize)
	out = append(out, byte(len(asPub)))
	out = append(out, asPub...)
	return gcm.Seal(out, nonce, rec, nil), nil
}

// deriveKeys implements RFC 8291 section 3.3-3.4 and RFC 8188 section 2.2-2.3.
func deriveKeys(ecdhSecret, authSecret, salt, uaPub, asPub []byte) (cek, nonce []byte, err error) {
	prkKey, err := hkdf.Extract(sha256.New, ecdhSecret, authSecret)
	if err != nil {
		return nil, nil, err
	}
	keyInfo := append(append([]byte("WebPush: info\x00"), uaPub...), asPub...)
	ikm, err := hkdf.Expand(sha256.New, prkKey, string(keyInfo), 32)
	if err != nil {
		return nil, nil, err
	}
	prk, err := hkdf.Extract(sha256.New, ikm, salt)
	if err != nil {
		return nil, nil, err
	}
	if cek, err = hkdf.Expand(sha256.New, prk, "Content-Encoding: aes128gcm\x00", 16); err != nil {
		return nil, nil, err
	}
	if nonce, err = hkdf.Expand(sha256.New, prk, "Content-Encoding: nonce\x00", 12); err != nil {
		return nil, nil, err
	}
	return cek, nonce, nil
}
