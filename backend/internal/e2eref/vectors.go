package e2eref

import (
	"crypto/ecdh"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
)

// SigKeys lists vector keys whose values contain randomised ECDSA signatures;
// they differ between generator runs and are excluded from determinism checks.
var SigKeys = []string{"sig_hex", "envelope_hex", "wire_hex", "spk_sig_hex", "rka_sig_hex"}

type detRand struct {
	seed []byte
	ctr  uint32
	buf  []byte
}

// NewDetRand returns a deterministic byte stream (SHA-256 counter mode); test use only.
func NewDetRand(seed string) io.Reader { return &detRand{seed: []byte(seed)} }

func (d *detRand) Read(p []byte) (int, error) {
	for len(d.buf) < len(p) {
		d.buf = append(d.buf, SHA256(d.seed, u32(d.ctr))...)
		d.ctr++
	}
	copy(p, d.buf)
	d.buf = d.buf[len(p):]
	return len(p), nil
}

func hx(b []byte) string { return hex.EncodeToString(b) }

func lbl(s string) []byte { return SHA256([]byte("vector-seed:" + s)) }

func lbln(s string, n int) []byte { return lbl(s)[:n] }

type M = map[string]any

// MediaPattern is the deterministic plaintext used in media vectors.
func MediaPattern(n int) []byte {
	b := make([]byte, n)
	for j := range b {
		b[j] = byte(j*7 + 3)
	}
	return b
}

// GenerateVectors produces the vector document. Everything except ECDSA
// signatures (see SigKeys) is deterministic.
func GenerateVectors() (M, error) {
	r := NewDetRand("e2eref-vectors-v1")
	v := M{"version": 1, "format": "docs/PROTOCOL.md section 12"}

	// chain
	ck0 := lbl("chain-ck0")
	steps := []M{}
	ck := ck0
	for n := 0; n <= 5; n++ {
		mk, nx := ChainStep(ck)
		key, nonce := MsgKeyNonce(mk)
		steps = append(steps, M{"n": n, "ck_hex": hx(ck), "mk_hex": hx(mk), "ck_next_hex": hx(nx), "aes_key_hex": hx(key), "nonce_hex": hx(nonce)})
		ck = nx
	}
	ck = ck0
	var ck2000 []byte
	for n := 0; n <= 2000; n++ {
		if n == 2000 {
			ck2000 = ck
		}
		_, ck = ChainStep(ck)
	}
	mk2000, ck2001 := ChainStep(ck2000)
	k2000, n2000 := MsgKeyNonce(mk2000)
	v["chain"] = M{"ck0_hex": hx(ck0), "steps": steps, "skip": M{
		"max_skip": MaxSkip, "ck_2000_hex": hx(ck2000), "mk_2000_hex": hx(mk2000), "ck_2001_hex": hx(ck2001),
		"aes_key_2000_hex": hx(k2000), "nonce_2000_hex": hx(n2000),
	}}

	// identities
	ik, err := IdentityFromScalar(lbl("ik-sender"))
	if err != nil {
		return nil, err
	}
	ikPub := PubRaw(&ik.PublicKey)
	devS, devD := lbln("dev-sender", 16), lbln("dev-recipient", 16)
	chatID, cmid := lbln("chat", 16), lbln("clientmsg", 16)
	const skID = 0xA1B2C3D4
	ctx := MsgContext{chatID, devS, cmid}

	// padding
	pad := []M{}
	for _, n := range []int{0, 1, 254, 255, 256, 257, 511, 512} {
		p := MediaPattern(n)
		pad = append(pad, M{"plain_len": n, "plain_hex": hx(p), "padded_hex": hx(Pad(p))})
	}
	v["padding"] = pad

	// messages
	uni := []byte("Привіт, 世界 🌍 é")
	type mc struct {
		name string
		n    uint32
		pt   []byte
		ok   bool
	}
	cases := []mc{
		{"empty", 0, nil, true}, {"one-byte", 1, []byte("a"), true}, {"len-255", 2, MediaPattern(255), true},
		{"len-256", 3, MediaPattern(256), true}, {"len-257", 4, MediaPattern(257), true},
		{"unicode", 5, uni, true}, {"skip-2000", 2000, []byte("at skip limit"), true}, {"skip-2001-reject", 2001, []byte("beyond skip limit"), false},
	}
	mcases := []M{}
	for _, c := range cases {
		ckn := ck0
		for i := uint32(0); i < c.n; i++ {
			_, ckn = ChainStep(ckn)
		}
		ch, _ := NewSenderChain(skID, c.n, ckn)
		env, err := SealMessage(ik, ctx, ch, c.pt)
		if err != nil {
			return nil, err
		}
		mcases = append(mcases, M{
			"name": c.name, "n": c.n, "ck_hex": hx(ckn), "plaintext_hex": hx(c.pt), "padded_hex": hx(Pad(c.pt)),
			"expect_ok": c.ok, "envelope_unsigned_hex": hx(env[:len(env)-64]), "sig_hex": hx(env[len(env)-64:]), "envelope_hex": hx(env),
		})
	}
	v["message"] = M{
		"ik_priv_hex": hx(lbl("ik-sender")), "ik_pub_hex": hx(ikPub), "chat_id_hex": hx(chatID), "sender_dev_hex": hx(devS),
		"client_msg_id_hex": hx(cmid), "sk_id": skID, "recv_ck0_hex": hx(ck0), "cases": mcases,
	}

	// SPK + SKD
	spkD, err := ecdh.P256().NewPrivateKey(lbl("spk-recipient"))
	if err != nil {
		return nil, err
	}
	spkPub := spkD.PublicKey().Bytes()
	const spkID = 7
	spkSig, err := SignSPK(ik, devD, spkID, spkPub)
	if err != nil {
		return nil, err
	}
	eph, err := ecdh.P256().NewPrivateKey(lbl("skd-ephemeral"))
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, 12)
	_, _ = r.Read(nonce)
	skdCK := lbl("skd-ck")
	wire, err := SealSKD(SKDParams{SenderIK: ik, ChatID: chatID, SenderDev: devS, RecipientDev: devD, SpkID: spkID,
		RecipientSPK: spkPub, SkID: skID, NStart: 3, CK: skdCK, Ephemeral: eph, Nonce: nonce})
	if err != nil {
		return nil, err
	}
	v["spk"] = M{"ik_pub_hex": hx(ikPub), "device_id_hex": hx(devD), "key_id": spkID, "spk_pub_hex": hx(spkPub), "spk_sig_hex": hx(spkSig)}
	v["skd"] = M{
		"sender_ik_pub_hex": hx(ikPub), "sender_ik_priv_hex": hx(lbl("ik-sender")), "chat_id_hex": hx(chatID), "sender_dev_hex": hx(devS),
		"recipient_dev_hex": hx(devD), "spk_id": spkID, "spk_priv_hex": hx(lbl("spk-recipient")), "spk_pub_hex": hx(spkPub),
		"eph_priv_hex": hx(lbl("skd-ephemeral")), "eph_pub_hex": hx(eph.PublicKey().Bytes()), "nonce_hex": hx(nonce),
		"sk_id": skID, "n_start": 3, "ck_hex": hx(skdCK), "wire_unsigned_hex": hx(wire[:len(wire)-64]), "sig_hex": hx(wire[len(wire)-64:]), "wire_hex": hx(wire),
	}

	// media
	mkey, mpre := lbl("media-key"), lbln("media-prefix", 8)
	mcs := []M{}
	for _, n := range []int{0, 10, ChunkSize - 1, ChunkSize, ChunkSize + 1, 2*ChunkSize + 100} {
		pt := MediaPattern(n)
		ct, err := EncryptMedia(mkey, mpre, pt)
		if err != nil {
			return nil, err
		}
		const cl = ChunkSize + GCMTag
		hashes := []string{}
		for lo := 0; lo < len(ct); lo += cl {
			h := sha256.Sum256(ct[lo:min(lo+cl, len(ct))])
			hashes = append(hashes, hx(h[:]))
		}
		c := M{"plain_len": n, "chunk_sha256_hex": hashes, "ct_len": len(ct), "ct_sha256_hex": hx(SHA256(ct))}
		if n <= 10 {
			c["ct_hex"] = hx(ct)
		}
		mcs = append(mcs, c)
	}
	v["media"] = M{"key_hex": hx(mkey), "nonce_prefix_hex": hx(mpre), "pattern": "byte j = (j*7+3) & 0xff", "cases": mcs}

	// fingerprint, safety number, invite, proof
	ikB, _ := IdentityFromScalar(lbl("ik-other"))
	ikBPub := PubRaw(&ikB.PublicKey)
	fpA, fpB := Fingerprint(ikPub), Fingerprint(ikBPub)
	v["fingerprint"] = M{"ik_pub_hex": hx(ikPub), "fp_hex": hx(fpA), "ik_pub_b_hex": hx(ikBPub), "fp_b_hex": hx(fpB)}
	v["safety_number"] = M{"fp_a_hex": hx(fpA), "fp_b_hex": hx(fpB), "digits": SafetyNumber(fpA, fpB), "digits_swapped": SafetyNumber(fpB, fpA), "qr": SafetyQRPayload(fpA, fpB)}
	invID, secret := lbln("invite-id", 16), lbln("invite-secret", 16)
	code, _ := EncodeInvite(invID, secret, fpA[:16])
	v["invite"] = M{"invite_id_hex": hx(invID), "secret_hex": hx(secret), "fp_prefix_hex": hx(fpA[:16]), "code": code}
	v["proof"] = M{"secret_hex": hx(secret), "invite_id_hex": hx(invID), "chat_id_hex": hx(chatID), "fp_invitee_hex": hx(fpB), "proof_hex": hx(JoinProof(secret, invID, chatID, fpB))}

	// LDK
	ldk, salt, ln := lbl("ldk"), lbln("ldk-salt", 16), lbln("ldk-nonce", 12)
	const pass = "correct horse battery staple"
	wrapped, err := WrapLDK(pass, ldk, salt, ln, 1000)
	if err != nil {
		return nil, err
	}
	v["ldk"] = M{"passphrase": pass, "iterations": 1000, "ldk_hex": hx(ldk), "salt_hex": hx(salt), "nonce_hex": hx(ln), "wrapped_hex": hx(wrapped)}
	cv, err := continuityVectors()
	if err != nil {
		return nil, err
	}
	v["continuity"] = cv
	return v, nil
}

// continuityVectors builds the "continuity" section: one move link and one recovery link (fixed keys, ids and ts; the ECDSA
// signatures are randomised) plus tampered link bytes that must fail under the same signature.
func continuityVectors() (M, error) {
	ikOld, err := IdentityFromScalar(lbl("cont-ik-old"))
	if err != nil {
		return nil, err
	}
	ikNew, err := IdentityFromScalar(lbl("cont-ik-new"))
	if err != nil {
		return nil, err
	}
	rk, err := IdentityFromScalar(lbl("cont-rk"))
	if err != nil {
		return nil, err
	}
	user, oldDev, newDev := lbln("cont-user", 16), lbln("cont-dev-old", 16), lbln("cont-dev-new", 16)
	const ts, rkaTS = uint64(1790000000000), uint64(1789999000000)
	ikOldPub, ikNewPub, rkPub := PubRaw(&ikOld.PublicKey), PubRaw(&ikNew.PublicKey), PubRaw(&rk.PublicKey)

	move, err := LinkBytes(LinkKindMove, user, oldDev, newDev, ikNewPub, ts)
	if err != nil {
		return nil, err
	}
	moveSig, err := SignLink(ikOld, move)
	if err != nil {
		return nil, err
	}
	rec, err := LinkBytes(LinkKindRecovery, user, oldDev, newDev, ikNewPub, ts)
	if err != nil {
		return nil, err
	}
	rka, err := RKABytes(user, oldDev, rkPub, rkaTS)
	if err != nil {
		return nil, err
	}
	rkaSig, err := SignRKA(ikOld, rka)
	if err != nil {
		return nil, err
	}
	recSig, err := SignLink(rk, rec)
	if err != nil {
		return nil, err
	}
	flip := func(b []byte, i int, x byte) []byte { c := append([]byte(nil), b...); c[i] ^= x; return c }
	tamper := func(base []byte) []M {
		return []M{
			{"name": "wrong-user-id", "link_hex": hx(flip(base, 2, 1))},
			{"name": "wrong-kind-byte", "link_hex": hx(flip(base, 1, 3))},
			{"name": "wrong-new-device", "link_hex": hx(flip(base, 34, 1))},
			{"name": "wrong-ik-new", "link_hex": hx(flip(base, 60, 1))},
			{"name": "wrong-ts", "link_hex": hx(flip(base, 122, 1))},
			{"name": "truncated", "link_hex": hx(base[:LinkLen-1])},
		}
	}
	return M{
		"labels":      M{"link": "cont-v1", "rka": "rk-v1"},
		"user_id_hex": hx(user), "old_device_id_hex": hx(oldDev), "new_device_id_hex": hx(newDev), "ts_ms": ts,
		"ik_old_priv_hex": hx(lbl("cont-ik-old")), "ik_old_pub_hex": hx(ikOldPub), "ik_new_pub_hex": hx(ikNewPub),
		"move": M{"link_hex": hx(move), "sig_hex": hx(moveSig), "tampered_link": tamper(move)},
		"recovery": M{
			"rk_priv_hex": hx(lbl("cont-rk")), "rk_pub_hex": hx(rkPub), "rka_hex": hx(rka), "rka_ts_ms": rkaTS, "rka_sig_hex": hx(rkaSig),
			"link_hex": hx(rec), "sig_hex": hx(recSig), "tampered_link": tamper(rec),
		},
	}, nil
}

// MarshalVectors renders the document as stable indented JSON.
func MarshalVectors(v M) ([]byte, error) { return json.MarshalIndent(v, "", "  ") }
