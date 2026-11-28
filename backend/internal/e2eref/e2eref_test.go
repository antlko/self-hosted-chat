package e2eref

import (
	"bytes"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"
)

const (
	vectorsPath   = "../../../docs/PROTOCOL-vectors.json"
	tsFixturePath = "testdata/ts-fixtures.json"
)

func unhex(t testing.TB, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestHKDFRFC5869(t *testing.T) {
	// RFC 5869 A.1 and A.3 (SHA-256).
	cases := []struct{ ikm, salt, info, okm string }{
		{"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b", "000102030405060708090a0b0c", "f0f1f2f3f4f5f6f7f8f9",
			"3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"},
		{"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b", "", "",
			"8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8"},
	}
	for i, c := range cases {
		got, err := hkdf.Key(sha256.New, unhex(t, c.ikm), unhex(t, c.salt), string(unhex(t, c.info)), 42)
		if err != nil || hex.EncodeToString(got) != c.okm {
			t.Fatalf("case %d: %x %v", i, got, err)
		}
	}
}

func TestECDHNIST(t *testing.T) {
	// NIST CAVP KAS ECC CDH P-256 COUNT=0.
	d := unhex(t, "7d7dc5f71eb29ddaf80d6214632eeae03d9058af1fb6d22ed80badb62bc1a534")
	qx := "700c48f77f56584c5cc632ca65640db91b6bacce3a4df6b42ce7cc838833d287"
	qy := "db71e509e3fd9b060ddb20ba5c51dcc5948d46fbf640dfe0441782cab85fa4ac"
	want := "46fc62106420ff012e54a434fbdd2d25ccc5852060561e68040dd7778997bd7b"
	priv, err := ecdh.P256().NewPrivateKey(d)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := ecdh.P256().NewPublicKey(append([]byte{4}, unhex(t, qx+qy)...))
	if err != nil {
		t.Fatal(err)
	}
	ss, err := priv.ECDH(pub)
	if err != nil || hex.EncodeToString(ss) != want {
		t.Fatalf("%x %v", ss, err)
	}
}

func strip(m map[string]any) {
	for k, v := range m {
		for _, s := range SigKeys {
			if k == s {
				delete(m, k)
			}
		}
		switch x := v.(type) {
		case map[string]any:
			strip(x)
		case []any:
			for _, e := range x {
				if mm, ok := e.(map[string]any); ok {
					strip(mm)
				}
			}
		}
	}
}

func roundTrip(t *testing.T, v M) map[string]any {
	b, err := MarshalVectors(v)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestVectorsFileUpToDateAndValid(t *testing.T) {
	gen, err := GenerateVectors()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatal(err)
	}
	var file map[string]any
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	// signatures of the committed file are verified below; strip before comparing deterministic parts.
	freshStrip := roundTrip(t, gen)
	strip(freshStrip)
	fileCmp := map[string]any{}
	_ = json.Unmarshal(raw, &fileCmp)
	strip(fileCmp)
	if !reflect.DeepEqual(freshStrip, fileCmp) {
		t.Fatal("docs/PROTOCOL-vectors.json is stale: run `go generate ./internal/e2eref/...`")
	}

	// Verify every signature and decrypt every envelope in the committed file.
	// re-decode with explicit key mapping
	var generic map[string]map[string]any
	_ = json.Unmarshal(raw, &generic)
	msg := generic["message"]
	s := func(m map[string]any, k string) []byte { return unhex(t, m[k].(string)) }
	ctx := MsgContext{s(msg, "chat_id_hex"), s(msg, "sender_dev_hex"), s(msg, "client_msg_id_hex")}
	ikPub := s(msg, "ik_pub_hex")
	for _, c := range msg["cases"].([]any) {
		cm := c.(map[string]any)
		rc, _ := NewReceiverChain(uint32(msg["sk_id"].(float64)), 0, s(msg, "recv_ck0_hex"))
		pt, err := OpenMessage(ikPub, ctx, rc, s(cm, "envelope_hex"))
		if cm["expect_ok"].(bool) {
			if err != nil || !bytes.Equal(pt, s(cm, "plaintext_hex")) {
				t.Fatalf("%v: %v", cm["name"], err)
			}
		} else if !errors.Is(err, ErrTooFar) {
			t.Fatalf("%v: want ErrTooFar got %v", cm["name"], err)
		}
	}
	skd := generic["skd"]
	spkPriv, _ := ecdh.P256().NewPrivateKey(s(skd, "spk_priv_hex"))
	got, err := OpenSKD(spkPriv, uint32(skd["spk_id"].(float64)), s(skd, "recipient_dev_hex"), s(skd, "sender_ik_pub_hex"), s(skd, "chat_id_hex"), s(skd, "sender_dev_hex"), s(skd, "wire_hex"))
	if err != nil || !bytes.Equal(got.CK, s(skd, "ck_hex")) || got.NStart != 3 {
		t.Fatalf("skd: %v", err)
	}
	sp := generic["spk"]
	if !VerifySPK(s(sp, "ik_pub_hex"), s(sp, "device_id_hex"), uint32(sp["key_id"].(float64)), s(sp, "spk_pub_hex"), s(sp, "spk_sig_hex")) {
		t.Fatal("spk sig")
	}
	// media + ldk + invite
	mm := generic["media"]
	for _, c := range mm["cases"].([]any) {
		cm := c.(map[string]any)
		n := int(cm["plain_len"].(float64))
		ct, _ := EncryptMedia(s(mm, "key_hex"), s(mm, "nonce_prefix_hex"), MediaPattern(n))
		if hex.EncodeToString(SHA256(ct)) != cm["ct_sha256_hex"] {
			t.Fatalf("media len %d", n)
		}
		if h, ok := cm["ct_hex"]; ok {
			pt, err := DecryptMedia(s(mm, "key_hex"), s(mm, "nonce_prefix_hex"), unhex(t, h.(string)))
			if err != nil || !bytes.Equal(pt, MediaPattern(n)) {
				t.Fatal("media decrypt")
			}
		}
	}
	ld := generic["ldk"]
	l, err := UnwrapLDK(ld["passphrase"].(string), s(ld, "wrapped_hex"), 1)
	if err != nil || !bytes.Equal(l, s(ld, "ldk_hex")) {
		t.Fatal("ldk")
	}
	sn := generic["safety_number"]
	if sn["digits"] != SafetyNumber(s(sn, "fp_a_hex"), s(sn, "fp_b_hex")) || sn["digits"] != sn["digits_swapped"] {
		t.Fatal("safety number")
	}
	if len(strings.Fields(sn["digits"].(string))) != 12 {
		t.Fatal("groups")
	}
}

func TestRoundTripTamperAndReplay(t *testing.T) {
	ik, _ := GenerateIdentity()
	pub := PubRaw(&ik.PublicKey)
	ctx := MsgContext{lbln("c", 16), lbln("s", 16), lbln("m", 16)}
	sc, _ := NewSenderChain(9, 0, lbl("ck"))
	rc, _ := NewReceiverChain(9, 0, lbl("ck"))
	env, err := SealMessage(ik, ctx, sc, []byte("hi"))
	if err != nil {
		t.Fatal(err)
	}
	// every bit flip rejected (state must stay intact)
	for i := 0; i < len(env)*8; i += 7 {
		bad := append([]byte(nil), env...)
		bad[i/8] ^= 1 << (i % 8)
		if _, err := OpenMessage(pub, ctx, rc, bad); err == nil {
			t.Fatalf("bit %d accepted", i)
		}
	}
	for _, c := range []MsgContext{{lbln("x", 16), ctx.SenderDev, ctx.ClientMsgID}, {ctx.ChatID, lbln("x", 16), ctx.ClientMsgID}, {ctx.ChatID, ctx.SenderDev, lbln("x", 16)}} {
		if _, err := OpenMessage(pub, c, rc, env); err == nil {
			t.Fatal("wrong context accepted")
		}
	}
	other, _ := GenerateIdentity()
	if _, err := OpenMessage(PubRaw(&other.PublicKey), ctx, rc, env); err == nil {
		t.Fatal("foreign IK accepted")
	}
	if _, err := OpenMessage(pub, ctx, rc, env[:len(env)-1]); err == nil {
		t.Fatal("truncated accepted")
	}
	pt, err := OpenMessage(pub, ctx, rc, env)
	if err != nil || string(pt) != "hi" {
		t.Fatal(err)
	}
	if _, err := OpenMessage(pub, ctx, rc, env); !errors.Is(err, ErrReplay) {
		t.Fatalf("replay: %v", err)
	}
}

func TestOutOfOrder(t *testing.T) {
	ik, _ := GenerateIdentity()
	pub := PubRaw(&ik.PublicKey)
	ctx := MsgContext{lbln("c", 16), lbln("s", 16), lbln("m", 16)}
	sc, _ := NewSenderChain(1, 0, lbl("ck"))
	rc, _ := NewReceiverChain(1, 0, lbl("ck"))
	var envs [][]byte
	for i := 0; i < 5; i++ {
		e, _ := SealMessage(ik, ctx, sc, []byte{byte(i)})
		envs = append(envs, e)
	}
	for _, i := range []int{4, 2, 0, 3, 1} {
		pt, err := OpenMessage(pub, ctx, rc, envs[i])
		if err != nil || pt[0] != byte(i) {
			t.Fatalf("%d: %v", i, err)
		}
	}
}

func TestSKDRoundTripAndWrongKey(t *testing.T) {
	ik, _ := GenerateIdentity()
	spk, _ := ecdh.P256().GenerateKey(rngReader())
	dev, sdev, chat := lbln("d", 16), lbln("s", 16), lbln("c", 16)
	wire, err := SealSKD(SKDParams{SenderIK: ik, ChatID: chat, SenderDev: sdev, RecipientDev: dev, SpkID: 1,
		RecipientSPK: spk.PublicKey().Bytes(), SkID: 5, NStart: 0, CK: lbl("ck")})
	if err != nil {
		t.Fatal(err)
	}
	got, err := OpenSKD(spk, 1, dev, PubRaw(&ik.PublicKey), chat, sdev, wire)
	if err != nil || !bytes.Equal(got.CK, lbl("ck")) || got.SkID != 5 {
		t.Fatal(err)
	}
	for i := 0; i < len(wire); i += 5 {
		bad := append([]byte(nil), wire...)
		bad[i] ^= 0x10
		if _, err := OpenSKD(spk, 1, dev, PubRaw(&ik.PublicKey), chat, sdev, bad); err == nil {
			t.Fatalf("byte %d accepted", i)
		}
	}
}

func TestMediaTamper(t *testing.T) {
	key, pre := lbl("k"), lbln("p", 8)
	data := MediaPattern(3*ChunkSize + 5)
	ct, _ := EncryptMedia(key, pre, data)
	if pt, err := DecryptMedia(key, pre, ct); err != nil || !bytes.Equal(pt, data) {
		t.Fatal(err)
	}
	const cl = ChunkSize + GCMTag
	if _, err := DecryptMedia(key, pre, ct[:3*cl]); err == nil { // truncation at chunk boundary
		t.Fatal("truncation accepted")
	}
	re := append(append(append([]byte{}, ct[cl:2*cl]...), ct[:cl]...), ct[2*cl:]...)
	if _, err := DecryptMedia(key, pre, re); err == nil {
		t.Fatal("reorder accepted")
	}
	bad := append([]byte(nil), ct...)
	bad[10] ^= 1
	if _, err := DecryptMedia(key, pre, bad); err == nil {
		t.Fatal("flip accepted")
	}
}

func TestPaddingBoundaries(t *testing.T) {
	for _, c := range []struct{ in, out int }{{0, 256}, {1, 256}, {255, 256}, {256, 512}, {257, 512}, {511, 512}, {512, 768}} {
		p := Pad(make([]byte, c.in))
		if len(p) != c.out {
			t.Fatalf("%d -> %d", c.in, len(p))
		}
		u, err := Unpad(p)
		if err != nil || len(u) != c.in {
			t.Fatal(err)
		}
	}
}

func TestInviteRoundTrip(t *testing.T) {
	code, _ := EncodeInvite(lbln("a", 16), lbln("b", 16), lbln("c", 16))
	a, b, c, err := DecodeInvite(code)
	if err != nil || !bytes.Equal(a, lbln("a", 16)) || !bytes.Equal(b, lbln("b", 16)) || !bytes.Equal(c, lbln("c", 16)) {
		t.Fatal(err)
	}
	for _, bad := range []string{"", code[:63], code + "A", strings.Replace(code, code[:1], "!", 1)} {
		if _, _, _, err := DecodeInvite(bad); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
}

// ---- interop: fixtures written by the TypeScript test-suite ----

func TestInteropTSFixtures(t *testing.T) {
	raw, err := os.ReadFile(tsFixturePath)
	if err != nil {
		t.Fatalf("%v (regenerate: cd web-ui && WRITE_FIXTURES=1 npx vitest run src/crypto/interop)", err)
	}
	var f struct {
		IKPub, ChatID, SenderDev, RecipientDev, ClientMsgID, SpkPriv, CK0 string
		SpkID, SkID                                                       uint32
		Envelopes                                                         []struct {
			N                   int
			Plaintext, Envelope string
		}
		SKD struct {
			Wire, CK     string
			SkID, NStart uint32
		}
		Media struct {
			Key, NoncePrefix, PlainSha256, Ct string
			PlainLen                          int
		}
		LDK   struct{ Pass, LDK, Wrapped string }
		Proof struct{ Secret, InviteID, ChatID, FP, Proof string }
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	h := func(s string) []byte { return unhex(t, s) }
	ctx := MsgContext{h(f.ChatID), h(f.SenderDev), h(f.ClientMsgID)}
	rc, _ := NewReceiverChain(f.SkID, 0, h(f.CK0))
	if len(f.Envelopes) == 0 {
		t.Fatal("no envelopes")
	}
	for _, e := range f.Envelopes {
		pt, err := OpenMessage(h(f.IKPub), ctx, rc, h(e.Envelope))
		if err != nil || !bytes.Equal(pt, h(e.Plaintext)) {
			t.Fatalf("envelope n=%d: %v", e.N, err)
		}
	}
	spk, err := ecdh.P256().NewPrivateKey(h(f.SpkPriv))
	if err != nil {
		t.Fatal(err)
	}
	skd, err := OpenSKD(spk, f.SpkID, h(f.RecipientDev), h(f.IKPub), h(f.ChatID), h(f.SenderDev), h(f.SKD.Wire))
	if err != nil || !bytes.Equal(skd.CK, h(f.SKD.CK)) || skd.SkID != f.SKD.SkID || skd.NStart != f.SKD.NStart || !bytes.Equal(skd.SenderDev, h(f.SenderDev)) {
		t.Fatalf("skd: %v", err)
	}
	pt, err := DecryptMedia(h(f.Media.Key), h(f.Media.NoncePrefix), h(f.Media.Ct))
	if err != nil || len(pt) != f.Media.PlainLen || hex.EncodeToString(SHA256(pt)) != f.Media.PlainSha256 {
		t.Fatalf("media: %v", err)
	}
	if l, err := UnwrapLDK(f.LDK.Pass, h(f.LDK.Wrapped), 1); err != nil || !bytes.Equal(l, h(f.LDK.LDK)) {
		t.Fatalf("ldk: %v", err)
	}
	if !bytes.Equal(JoinProof(h(f.Proof.Secret), h(f.Proof.InviteID), h(f.Proof.ChatID), h(f.Proof.FP)), h(f.Proof.Proof)) {
		t.Fatal("proof")
	}
}

func TestSKDBindingRewindAndMediaChunkSize(t *testing.T) {
	ik, _ := GenerateIdentity()
	spk, _ := ecdh.P256().GenerateKey(rngReader())
	dev, sdev, chat := lbln("d", 16), lbln("s", 16), lbln("c", 16)
	wire, _ := SealSKD(SKDParams{SenderIK: ik, ChatID: chat, SenderDev: sdev, RecipientDev: dev, SpkID: 1,
		RecipientSPK: spk.PublicKey().Bytes(), SkID: 5, NStart: 0, CK: lbl("ck")})
	pub := PubRaw(&ik.PublicKey)
	if _, err := OpenSKD(spk, 1, dev, pub, lbln("x", 16), sdev, wire); err == nil {
		t.Fatal("wrong chat accepted")
	}
	if _, err := OpenSKD(spk, 1, dev, pub, chat, lbln("x", 16), wire); err == nil {
		t.Fatal("wrong senderDev accepted")
	}
	rc, _ := NewReceiverChain(5, 4, lbl("ck"))
	if ShouldInstallSKD(rc, 5, 4) || ShouldInstallSKD(rc, 5, 0) || !ShouldInstallSKD(rc, 5, 5) || !ShouldInstallSKD(rc, 6, 0) || !ShouldInstallSKD(nil, 5, 0) {
		t.Fatal("ShouldInstallSKD")
	}
	key, pre := lbl("k"), lbln("p", 8)
	short, _ := EncryptChunk(key, pre, 0, true, make([]byte, 100))
	if _, err := DecryptChunk(key, pre, 0, false, short); err == nil {
		t.Fatal("short non-final chunk accepted")
	}
	w, _ := WrapLDK("p", lbl("l"), lbln("s", 16), lbln("n", 12), 5)
	if _, err := UnwrapLDK("p", w, 600000); err == nil {
		t.Fatal("downgrade accepted")
	}
}
