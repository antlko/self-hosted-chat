package store_test

import (
	"crypto/ecdsa"
	"errors"
	"testing"
	"time"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/e2eref"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

// recKey is a recovery key with an attestation by the device `attester` of user `u`.
type recKey struct {
	RK          *ecdsa.PrivateKey
	RKA, RKASig []byte
}

func corrupt(b []byte, i int) []byte {
	c := append([]byte(nil), b...)
	c[i] ^= 0x01
	return c
}

func newRecKey(t *testing.T, u *storetest.User, attester *storetest.Identity) recKey {
	t.Helper()
	rk, err := e2eref.GenerateIdentity()
	if err != nil {
		t.Fatal(err)
	}
	rka, err := e2eref.RKABytes(ub(t, u.UserID), attester.DeviceRaw[:], e2eref.PubRaw(&rk.PublicKey), uint64(nowMs()-5000))
	if err != nil {
		t.Fatal(err)
	}
	sig, err := e2eref.SignRKA(attester.IK, rka)
	if err != nil {
		t.Fatal(err)
	}
	return recKey{rk, rka, sig}
}

// recoverFor builds a recovery rebind of `cur` (the active device) to a new device using rk.
func recoverFor(t *testing.T, userID string, cur *storetest.Identity, k recKey, ts int64) (*storetest.Identity, store.RebindParams) {
	t.Helper()
	nid := storetest.NewIdentity()
	link, err := e2eref.LinkBytes(e2eref.LinkKindRecovery, ub(t, userID), cur.DeviceRaw[:], nid.DeviceRaw[:], nid.IKPub, uint64(ts))
	if err != nil {
		t.Fatal(err)
	}
	sig, err := e2eref.SignLink(k.RK, link)
	if err != nil {
		t.Fatal(err)
	}
	return nid, store.RebindParams{UserID: userID, OldDeviceID: cur.DeviceID, NewDeviceID: nid.DeviceID, NewIdentityPub: nid.IKPub,
		SPK: nid.SPK(1), Kind: "recovery", Link: link, Sig: sig, RKA: k.RKA, RKASig: k.RKASig}
}

// The design point of phase 3: a recovery key attested by an EARLIER device of the user stays usable after a move.
func TestRebindRecoveryAfterMoveAcceptsEarlierAttestingDevice(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 2)
	a := us[0]
	k := newRecKey(t, a, a.Identity) // attested by D1
	// move D1 -> D2
	d2, mp := moveParams(t, a, nowMs()-2000)
	mustRebind(t, s, mp)
	// recover: active is D2, rka names D1 (retired)
	d3, p := recoverFor(t, a.UserID, d2, k, nowMs())
	if err := s.RebindDevice(bg, p); err != nil {
		t.Fatalf("recovery after a move refused: %v", err)
	}
	if dev, err := s.DeviceOfUser(bg, a.UserID); err != nil || dev != d3.DeviceID {
		t.Fatalf("active %q %v", dev, err)
	}
	if n := count(t, s, `SELECT count(*) FROM device_links WHERE user_id=$1 AND kind='recovery' AND rka=$2`, a.UserID, k.RKA); n != 1 {
		t.Fatalf("recovery link rows %d", n)
	}
}

func TestRebindRecoveryAttesterMustBeADeviceOfTheSameUser(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 2)
	a, b := us[0], us[1]
	// attested by ANOTHER user's device (even though that device's key really signed it and userId names a)
	k := newRecKey(t, a, b.Identity)
	_, p := recoverFor(t, a.UserID, a.Identity, k, nowMs())
	if err := s.RebindDevice(bg, p); !errors.Is(err, store.ErrLinkMismatch) {
		t.Fatalf("foreign attester: %v", err)
	}
	// attested by a device that never existed
	ghost := storetest.NewIdentity()
	k = newRecKey(t, a, ghost)
	_, p = recoverFor(t, a.UserID, a.Identity, k, nowMs())
	if err := s.RebindDevice(bg, p); !errors.Is(err, store.ErrLinkMismatch) {
		t.Fatalf("unknown attester: %v", err)
	}
	// attester is an earlier device but the signature is by another key
	d2, mp := moveParams(t, a, nowMs()-2000)
	mustRebind(t, s, mp)
	k = newRecKey(t, a, a.Identity)
	k.RKASig, _ = e2eref.SignRKA(ghost.IK, k.RKA)
	_, p = recoverFor(t, a.UserID, d2, k, nowMs())
	if err := s.RebindDevice(bg, p); !errors.Is(err, store.ErrLinkSignature) {
		t.Fatalf("bad attestation signature: %v", err)
	}
}

func putRec(t *testing.T, s *store.Store, u *storetest.User, k recKey, loc byte) store.RecoveryParams {
	t.Helper()
	p := store.RecoveryParams{LocatorHash: store.LocatorHash([]byte{loc, 1, 2, 3}), RKPub: e2eref.PubRaw(&k.RK.PublicKey), RKA: k.RKA, RKASig: k.RKASig, Blob: []byte("sealed")}
	if _, err := s.PutRecovery(bg, u.UserID, u.DeviceID, p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestRecoverDeviceIsOneTransactionAndSingleUse(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 2)
	a := us[0]
	k := newRecKey(t, a, a.Identity)
	rp := putRec(t, s, a, k, 1)
	nid, p := recoverFor(t, a.UserID, a.Identity, k, nowMs())
	_, hash := auth.NewToken()
	p.SessionHash = hash
	// a failing rebind (bad SPK) leaves the row and the old device untouched
	bad := p
	bad.SPK.Sig = corrupt(p.SPK.Sig, 3)
	if _, err := s.RecoverDevice(bg, rp.LocatorHash, rp.RKPub, bad); !errors.Is(err, store.ErrBadSPK) {
		t.Fatalf("%v", err)
	}
	if n := count(t, s, `SELECT count(*) FROM recovery_keys`); n != 1 {
		t.Fatalf("row gone after a failed recovery: %d", n)
	}
	// a stale expected RK (row replaced meanwhile) is refused
	if _, err := s.RecoverDevice(bg, rp.LocatorHash, make([]byte, 65), p); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("%v", err)
	}
	pr, err := s.RecoverDevice(bg, rp.LocatorHash, rp.RKPub, p)
	if err != nil || pr.DeviceID != nid.DeviceID || pr.UserID != a.UserID {
		t.Fatalf("%+v %v", pr, err)
	}
	if n := count(t, s, `SELECT count(*) FROM recovery_keys`); n != 0 {
		t.Fatal("recovery row survived")
	}
	if n := count(t, s, `SELECT count(*) FROM sessions WHERE device_id=$1`, nid.DeviceID); n != 1 {
		t.Fatal("no session for the new device")
	}
	if _, err := s.RecoverDevice(bg, rp.LocatorHash, rp.RKPub, p); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("second use: %v", err)
	}
}

func TestPutRecoveryReplaceAndLocatorOwnership(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 2)
	a, b := us[0], us[1]
	k := newRecKey(t, a, a.Identity)
	p1 := putRec(t, s, a, k, 1)
	p2 := putRec(t, s, a, k, 2) // replaces
	if n := count(t, s, `SELECT count(*) FROM recovery_keys WHERE user_id=$1`, a.UserID); n != 1 {
		t.Fatalf("rows %d", n)
	}
	if _, err := s.RecoveryByLocator(bg, p1.LocatorHash); !errors.Is(err, store.ErrNotFound) {
		t.Fatal("old locator still resolves")
	}
	if r, err := s.RecoveryByLocator(bg, p2.LocatorHash); err != nil || r.UserID != a.UserID || r.ActiveDeviceID != a.DeviceID {
		t.Fatalf("%+v %v", r, err)
	}
	// another user cannot take the same locator
	kb := newRecKey(t, b, b.Identity)
	pb := store.RecoveryParams{LocatorHash: p2.LocatorHash, RKPub: e2eref.PubRaw(&kb.RK.PublicKey), RKA: kb.RKA, RKASig: kb.RKASig, Blob: []byte("x")}
	if _, err := s.PutRecovery(bg, b.UserID, b.DeviceID, pb); !errors.Is(err, store.ErrConflict) {
		t.Fatalf("%v", err)
	}
}

func TestRestoreTokenLifecycleAndRetention(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 3)
	admin, a := us[0], us[1]
	th := store.TokenHash([]byte("token-one-xxxxxxxxxxxxxxxxxxxxxxx"))
	if _, err := s.CreateRestoreToken(bg, admin.UserID, a.UserID, th, time.Hour); err != nil {
		t.Fatal(err)
	}
	// replacement: the first token dies
	th2 := store.TokenHash([]byte("token-two-xxxxxxxxxxxxxxxxxxxxxxx"))
	if _, err := s.CreateRestoreToken(bg, admin.UserID, a.UserID, th2, time.Hour); err != nil {
		t.Fatal(err)
	}
	nid := storetest.NewIdentity()
	rp := store.RestoreParams{TokenHash: th, NewDeviceID: nid.DeviceID, NewIdentityPub: nid.IKPub, SPK: nid.SPK(1)}
	if _, err := s.RestoreDevice(bg, rp); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("replaced token: %v", err)
	}
	rp.TokenHash = th2
	if _, err := s.RestoreDevice(bg, rp); err != nil {
		t.Fatal(err)
	}
	if n := count(t, s, `SELECT count(*) FROM device_links WHERE user_id=$1`, a.UserID); n != 0 {
		t.Fatalf("restore wrote a link: %d", n)
	}
	// Retention: an expired token goes, a live one stays; the retired attester of a stored recovery key stays.
	c := us[2]
	if _, err := s.CreateRestoreToken(bg, admin.UserID, c.UserID, store.TokenHash([]byte("exp")), time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(bg, `UPDATE restore_tokens SET expires_at=now()-interval '1 minute' WHERE user_id=$1`, c.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateRestoreToken(bg, admin.UserID, admin.UserID, store.TokenHash([]byte("live")), time.Hour); err != nil {
		t.Fatal(err)
	}
	k := newRecKey(t, admin, admin.Identity)
	putRec(t, s, admin, k, 9)
	d2, mp := moveParams(t, admin, nowMs())
	_ = d2
	mustRebind(t, s, mp)
	if _, err := s.Pool.Exec(bg, `UPDATE devices SET retired_at=now()-interval '400 days' WHERE retired_at IS NOT NULL`); err != nil {
		t.Fatal(err)
	}
	r, err := s.Purge(bg, time.Now(), 30)
	if err != nil {
		t.Fatal(err)
	}
	if r.RestoreTokens != 1 || count(t, s, `SELECT count(*) FROM restore_tokens`) != 1 {
		t.Fatalf("tokens: %+v", r)
	}
	if n := count(t, s, `SELECT count(*) FROM devices WHERE id=$1`, admin.DeviceID); n != 1 {
		t.Fatal("retired attesting device of a recovery key was purged")
	}
	// ... but once the recovery row is gone it is purged like any retired device.
	if err := s.DeleteRecovery(bg, admin.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Purge(bg, time.Now(), 30); err != nil {
		t.Fatal(err)
	}
	if n := count(t, s, `SELECT count(*) FROM devices WHERE id=$1`, admin.DeviceID); n != 0 {
		t.Fatal("retired device kept without a recovery row")
	}
}
