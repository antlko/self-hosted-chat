package push

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/binary"
	"testing"
)

func dec(t *testing.T, s string) []byte {
	t.Helper()
	b, err := b64u.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// RFC 8291 section 5 / appendix A example.
func TestRFC8291Vector(t *testing.T) {
	asPriv, err := ecdh.P256().NewPrivateKey(dec(t, "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(asPriv.PublicKey().Bytes(), dec(t, "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8")) {
		t.Fatal("as public mismatch")
	}
	uaPub := dec(t, "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4")
	authSecret := dec(t, "BTBZMqHH6r4Tts7J_aSIgg")
	salt := dec(t, "DGv6ra1nlYgDCS1FRnbzlw")
	pt := []byte("When I grow up, I want to be a watermelon")
	want := dec(t, "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")
	secret, _ := asPriv.ECDH(mustPub(t, uaPub))
	cek, nonce, err := deriveKeys(secret, authSecret, salt, uaPub, asPriv.PublicKey().Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(cek, dec(t, "oIhVW04MRdy2XN9CiKLxTg")) || !bytes.Equal(nonce, dec(t, "4h_95klXJ5E_qnoN")) {
		t.Fatalf("cek/nonce mismatch: %x %x", cek, nonce)
	}
	// The RFC example uses a record of exactly plaintext||0x02 (no padding), so check the cipher on that record directly.
	blk, _ := aes.NewCipher(cek)
	g, _ := cipher.NewGCM(blk)
	ct := g.Seal(nil, nonce, append(append([]byte{}, pt...), 0x02), nil)
	got := append(append([]byte{}, want[:16+4+1+65]...), ct...)
	if !bytes.Equal(got, want) {
		t.Fatalf("body mismatch\n got %s\nwant %s", b64u.EncodeToString(got), b64u.EncodeToString(want))
	}
}

func mustPub(t *testing.T, b []byte) *ecdh.PublicKey {
	t.Helper()
	k, err := ecdh.P256().NewPublicKey(b)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

// decrypt is the user agent side (RFC 8291 section 4), used to verify our encryptor independently of the vector.
func decrypt(t *testing.T, uaPriv *ecdh.PrivateKey, authSecret, body []byte) []byte {
	t.Helper()
	salt := body[:16]
	rs := binary.BigEndian.Uint32(body[16:20])
	idLen := int(body[20])
	asPub := body[21 : 21+idLen]
	ct := body[21+idLen:]
	if rs != recordSize || idLen != 65 || len(ct) > int(rs) {
		t.Fatalf("bad header rs=%d idlen=%d len=%d", rs, idLen, len(ct))
	}
	secret, err := uaPriv.ECDH(mustPub(t, asPub))
	if err != nil {
		t.Fatal(err)
	}
	cek, nonce, err := deriveKeys(secret, authSecret, salt, uaPriv.PublicKey().Bytes(), asPub)
	if err != nil {
		t.Fatal(err)
	}
	blk, _ := aes.NewCipher(cek)
	g, _ := cipher.NewGCM(blk)
	rec, err := g.Open(nil, nonce, ct, nil)
	if err != nil {
		t.Fatalf("auth failed: %v", err)
	}
	i := len(rec) - 1
	for i >= 0 && rec[i] == 0 {
		i--
	}
	if i < 0 || rec[i] != 0x02 {
		t.Fatal("bad padding delimiter")
	}
	return rec[:i]
}

func TestEncryptRoundTripAndPadding(t *testing.T) {
	ua, _ := ecdh.P256().GenerateKey(rand.Reader)
	authSecret := make([]byte, 16)
	_, _ = rand.Read(authSecret)
	a, err := Encrypt(ua.PublicKey().Bytes(), authSecret, []byte(`{"t":"m"}`))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := Encrypt(ua.PublicKey().Bytes(), authSecret, []byte(`{"t":"c"}`))
	if len(a) != len(b) {
		t.Fatal("kinds distinguishable by length")
	}
	if bytes.Equal(a, b) || bytes.Contains(a, []byte(`"t"`)) {
		t.Fatal("not encrypted")
	}
	if got := decrypt(t, ua, authSecret, a); string(got) != `{"t":"m"}` {
		t.Fatalf("got %q", got)
	}
	if got := decrypt(t, ua, authSecret, b); string(got) != `{"t":"c"}` {
		t.Fatalf("got %q", got)
	}
}

func TestEncryptRejectsBadKeys(t *testing.T) {
	ua, _ := ecdh.P256().GenerateKey(rand.Reader)
	if _, err := Encrypt(ua.PublicKey().Bytes(), make([]byte, 15), []byte("x")); err == nil {
		t.Fatal("short auth accepted")
	}
	if _, err := Encrypt(make([]byte, 65), make([]byte, 16), []byte("x")); err == nil {
		t.Fatal("invalid point accepted")
	}
}
