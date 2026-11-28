package auth_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"testing"
	"time"

	"self-hosted-chat/internal/auth"
)

func keypair(t *testing.T) (*ecdsa.PrivateKey, []byte) {
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	raw := make([]byte, 65)
	raw[0] = 4
	k.X.FillBytes(raw[1:33])
	k.Y.FillBytes(raw[33:])
	return k, raw
}

func sign(k *ecdsa.PrivateKey, msg []byte) []byte {
	h := sha256.Sum256(msg)
	r, s, _ := ecdsa.Sign(rand.Reader, k, h[:])
	out := make([]byte, 64)
	r.FillBytes(out[:32])
	s.FillBytes(out[32:])
	return out
}

func TestVerifyP1363(t *testing.T) {
	k, pub := keypair(t)
	msg := []byte("hello")
	sig := sign(k, msg)
	if !auth.VerifyP1363(pub, msg, sig) {
		t.Fatal("valid signature rejected")
	}
	for i := range sig {
		bad := append([]byte(nil), sig...)
		bad[i] ^= 1
		if auth.VerifyP1363(pub, msg, bad) {
			t.Fatalf("bit flip at %d accepted", i)
		}
	}
	if auth.VerifyP1363(pub, []byte("hellp"), sig) || auth.VerifyP1363(pub, msg, sig[:63]) {
		t.Fatal("accepted wrong msg / short sig")
	}
	_, other := keypair(t)
	if auth.VerifyP1363(other, msg, sig) {
		t.Fatal("foreign key accepted")
	}
	if auth.VerifyP1363(make([]byte, 65), msg, sig) || auth.VerifyP1363(pub[:64], msg, sig) {
		t.Fatal("malformed key accepted")
	}
	// Off-curve point.
	off := append([]byte(nil), pub...)
	off[64] ^= 1
	if _, ok := auth.ParseIdentityPub(off); ok {
		t.Fatal("off-curve key accepted")
	}
}

func TestMessageLayouts(t *testing.T) {
	n := make([]byte, 32)
	if got := auth.AuthMessage("https://x", n); string(got[:7+9]) != "auth-v1https://x" || len(got) != 16+32 {
		t.Fatalf("%q", got)
	}
	var dev [16]byte
	dev[15] = 9
	m := auth.SPKMessage(dev, 0x01020304, []byte{0xAA, 0xBB})
	want := append(append([]byte("spk-v1"), dev[:]...), 1, 2, 3, 4, 0xAA, 0xBB)
	if string(m) != string(want) {
		t.Fatalf("%x", m)
	}
	fp := auth.Fingerprint([]byte{1, 2, 3})
	exp := sha256.Sum256(append([]byte("fp-v1"), 1, 2, 3))
	if fp != exp {
		t.Fatal("fingerprint")
	}
}

func TestTokensAndTurn(t *testing.T) {
	tok, hash := auth.NewToken()
	h2, ok := auth.HashTokenString(tok)
	if !ok || string(h2) != string(hash) || len(hash) != 32 {
		t.Fatal("token hash")
	}
	if _, ok := auth.HashTokenString("short"); ok {
		t.Fatal("short token accepted")
	}
	now := time.Unix(1_700_000_000, 0)
	u, p := auth.TurnCredentials("secret", now, time.Hour)
	m := hmac.New(sha1.New, []byte("secret"))
	m.Write([]byte(u))
	if p != base64.StdEncoding.EncodeToString(m.Sum(nil)) || u[:11] != "1700003600:" {
		t.Fatalf("%s %s", u, p)
	}
}

func TestNonceStore(t *testing.T) {
	now := time.Now()
	s := auth.NewNonceStore()
	s.Now = func() time.Time { return now }
	n, _ := s.Issue("dev")
	if !s.Consume(n, "dev") {
		t.Fatal("valid nonce rejected")
	}
	if s.Consume(n, "dev") {
		t.Fatal("replay accepted")
	}
	n, _ = s.Issue("dev")
	if s.Consume(n, "other") || s.Consume(n, "dev") {
		t.Fatal("nonce must be burned by a wrong-device attempt")
	}
	n, _ = s.Issue("dev")
	now = now.Add(auth.NonceTTL + time.Second)
	if s.Consume(n, "dev") {
		t.Fatal("expired nonce accepted")
	}
}

func TestNonceIssueIsAmortisedConstantTimeAndExpires(t *testing.T) {
	now := time.Now()
	s := auth.NewNonceStore()
	s.Now = func() time.Time { return now }
	start := time.Now()
	const n = 90_000
	for i := 0; i < n; i++ {
		if _, ok := s.Issue("d"); !ok {
			t.Fatal("rejected below the cap")
		}
	}
	if d := time.Since(start); d > 5*time.Second { // a full-map scan per Issue would be quadratic (minutes)
		t.Fatalf("Issue too slow: %v for %d", d, n)
	}
	if s.Len() != n {
		t.Fatalf("len=%d", s.Len())
	}
	now = now.Add(auth.NonceTTL + time.Second)
	s.Issue("d")
	if s.Len() != 1 {
		t.Fatalf("expired nonces not released: %d", s.Len())
	}
}
