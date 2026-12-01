package e2eref

import (
	"encoding/json"
	"os"
	"testing"
)

// readContVectors loads the committed vectors (fields are mapped by hand: the JSON keys are snake_case).
func readContVectors(t *testing.T) (user, oldDev, newDev, ikOld []byte, mvLink, mvSig, rcLink, rcSig, rka, rkaSig []byte, mvT, rcT map[string][]byte) {
	t.Helper()
	raw, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatal(err)
	}
	var g struct {
		C map[string]any `json:"continuity"`
	}
	if err := json.Unmarshal(raw, &g); err != nil {
		t.Fatal(err)
	}
	s := func(m map[string]any, k string) []byte { return unhex(t, m[k].(string)) }
	c := g.C
	mv, rc := c["move"].(map[string]any), c["recovery"].(map[string]any)
	tam := func(m map[string]any) map[string][]byte {
		out := map[string][]byte{}
		for _, x := range m["tampered_link"].([]any) {
			e := x.(map[string]any)
			out[e["name"].(string)] = unhex(t, e["link_hex"].(string))
		}
		return out
	}
	return s(c, "user_id_hex"), s(c, "old_device_id_hex"), s(c, "new_device_id_hex"), s(c, "ik_old_pub_hex"),
		s(mv, "link_hex"), s(mv, "sig_hex"), s(rc, "link_hex"), s(rc, "sig_hex"), s(rc, "rka_hex"), s(rc, "rka_sig_hex"), tam(mv), tam(rc)
}

func TestContinuityVectorsVerifyAndTamper(t *testing.T) {
	user, oldDev, _, ikOld, mvLink, mvSig, rcLink, rcSig, rka, rkaSig, mvT, rcT := readContVectors(t)
	if len(mvLink) != LinkLen || len(rcLink) != LinkLen || len(rka) != RKALen {
		t.Fatalf("lengths %d %d %d", len(mvLink), len(rcLink), len(rka))
	}
	if err := VerifyMoveLink(ikOld, mvLink, mvSig); err != nil {
		t.Fatalf("move: %v", err)
	}
	if err := VerifyRecoveryLink(ikOld, oldDev, rcLink, rcSig, rka, rkaSig); err != nil {
		t.Fatalf("recovery: %v", err)
	}
	for _, name := range []string{"wrong-user-id", "wrong-kind-byte", "wrong-new-device", "wrong-ik-new", "wrong-ts", "truncated"} {
		if VerifyMoveLink(ikOld, mvT[name], mvSig) == nil {
			t.Fatalf("move tamper %s accepted", name)
		}
		if VerifyRecoveryLink(ikOld, oldDev, rcT[name], rcSig, rka, rkaSig) == nil {
			t.Fatalf("recovery tamper %s accepted", name)
		}
	}
	// flipped signature bit, wrong key, kind confusion
	bad := append([]byte(nil), mvSig...)
	bad[10] ^= 1
	if VerifyMoveLink(ikOld, mvLink, bad) == nil {
		t.Fatal("flipped sig bit accepted")
	}
	other, _ := GenerateIdentity()
	if VerifyMoveLink(PubRaw(&other.PublicKey), mvLink, mvSig) == nil {
		t.Fatal("wrong key accepted")
	}
	if VerifyMoveLink(ikOld, rcLink, rcSig) == nil || VerifyRecoveryLink(ikOld, oldDev, mvLink, mvSig, rka, rkaSig) == nil {
		t.Fatal("kind confusion accepted")
	}
	// attestation: wrong user, wrong device, wrong signer, flipped attestation signature, link signed by the IK instead of RK
	wu := append([]byte(nil), rka...)
	wu[1] ^= 1
	if VerifyRecoveryLink(ikOld, oldDev, rcLink, rcSig, wu, rkaSig) == nil {
		t.Fatal("rka user mismatch accepted")
	}
	if VerifyRecoveryLink(ikOld, user, rcLink, rcSig, rka, rkaSig) == nil {
		t.Fatal("rka device mismatch accepted")
	}
	if VerifyRecoveryLink(PubRaw(&other.PublicKey), oldDev, rcLink, rcSig, rka, rkaSig) == nil {
		t.Fatal("rka wrong signer accepted")
	}
	fs := append([]byte(nil), rkaSig...)
	fs[0] ^= 0x80
	if VerifyRecoveryLink(ikOld, oldDev, rcLink, rcSig, rka, fs) == nil {
		t.Fatal("flipped rka sig accepted")
	}
	if VerifyRecoveryLink(ikOld, oldDev, rcLink, mvSig, rka, rkaSig) == nil {
		t.Fatal("link signature by wrong key accepted")
	}
	if VerifyRecoveryLink(ikOld, oldDev, rcLink, rcSig, rka[:RKALen-1], rkaSig) == nil {
		t.Fatal("truncated rka accepted")
	}
}

func TestContinuityRoundTripFresh(t *testing.T) {
	ik, _ := GenerateIdentity()
	nk, _ := GenerateIdentity()
	id := func(b byte) []byte { x := make([]byte, 16); x[0] = b; return x }
	l, err := LinkBytes(LinkKindMove, id(1), id(2), id(3), PubRaw(&nk.PublicKey), 42)
	if err != nil || len(l) != LinkLen {
		t.Fatal(err)
	}
	sig, _ := SignLink(ik, l)
	if VerifyMoveLink(PubRaw(&ik.PublicKey), l, sig) != nil {
		t.Fatal("fresh link rejected")
	}
	if _, err := LinkBytes(LinkKindMove, id(1)[:15], id(2), id(3), PubRaw(&nk.PublicKey), 1); err == nil {
		t.Fatal("short id accepted")
	}
}
