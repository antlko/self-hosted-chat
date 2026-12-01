package store_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/e2eref"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

// ub returns the raw 16 bytes of a textual UUID.
func ub(t *testing.T, s string) []byte {
	t.Helper()
	b, ok := store.UUIDBytes(s)
	if !ok {
		t.Fatalf("bad uuid %q", s)
	}
	return b[:]
}

// moveParams builds a valid move rebind of u to a fresh device, with link timestamp ts (ms).
func moveParams(t *testing.T, u *storetest.User, ts int64) (*storetest.Identity, store.RebindParams) {
	t.Helper()
	nid := storetest.NewIdentity()
	link, err := e2eref.LinkBytes(e2eref.LinkKindMove, ub(t, u.UserID), ub(t, u.DeviceID), ub(t, nid.DeviceID), nid.IKPub, uint64(ts))
	if err != nil {
		t.Fatal(err)
	}
	sig, err := e2eref.SignLink(u.IK, link)
	if err != nil {
		t.Fatal(err)
	}
	return nid, store.RebindParams{UserID: u.UserID, OldDeviceID: u.DeviceID, NewDeviceID: nid.DeviceID, NewIdentityPub: nid.IKPub,
		SPK: nid.SPK(1), Kind: "move", Link: link, Sig: sig}
}

// recoveryParams builds a valid recovery rebind: rka signed by u's IK, the link signed by a fresh RK.
func recoveryParams(t *testing.T, u *storetest.User, ts int64) (*storetest.Identity, store.RebindParams) {
	t.Helper()
	nid := storetest.NewIdentity()
	rk, err := e2eref.GenerateIdentity()
	if err != nil {
		t.Fatal(err)
	}
	rka, err := e2eref.RKABytes(ub(t, u.UserID), ub(t, u.DeviceID), e2eref.PubRaw(&rk.PublicKey), uint64(ts-1000))
	if err != nil {
		t.Fatal(err)
	}
	rkaSig, err := e2eref.SignRKA(u.IK, rka)
	if err != nil {
		t.Fatal(err)
	}
	link, err := e2eref.LinkBytes(e2eref.LinkKindRecovery, ub(t, u.UserID), ub(t, u.DeviceID), ub(t, nid.DeviceID), nid.IKPub, uint64(ts))
	if err != nil {
		t.Fatal(err)
	}
	sig, err := e2eref.SignLink(rk, link)
	if err != nil {
		t.Fatal(err)
	}
	return nid, store.RebindParams{UserID: u.UserID, OldDeviceID: u.DeviceID, NewDeviceID: nid.DeviceID, NewIdentityPub: nid.IKPub,
		SPK: nid.SPK(1), Kind: "recovery", Link: link, Sig: sig, RKA: rka, RKASig: rkaSig}
}

func nowMs() int64 { return time.Now().UnixMilli() }

func mustRebind(t *testing.T, s *store.Store, p store.RebindParams) {
	t.Helper()
	if err := s.RebindDevice(bg, p); err != nil {
		t.Fatal(err)
	}
}

func TestRebindSuccessKeepsOldMessagesAndRemovesCredentials(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	a, b := us[0], us[1]
	if _, err := s.SendMessage(bg, chat, a.UserID, a.DeviceID, store.NewUUID(), env()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddDM(bg, chat, b.UserID, b.DeviceID, a.DeviceID, []byte("skd")); err != nil { // undelivered, addressed to A's old device
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(bg, `INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth) VALUES($1,$2,'https://push.example/x',$3,$4)`,
		a.DeviceID, a.UserID, make([]byte, 65), make([]byte, 16)); err != nil {
		t.Fatal(err)
	}
	nid, p := moveParams(t, a, nowMs())
	mustRebind(t, s, p)

	if dev, err := s.DeviceOfUser(bg, a.UserID); err != nil || dev != nid.DeviceID {
		t.Fatalf("active device %q %v", dev, err)
	}
	var retired bool
	if err := s.Pool.QueryRow(bg, `SELECT retired_at IS NOT NULL FROM devices WHERE id=$1`, a.DeviceID).Scan(&retired); err != nil || !retired {
		t.Fatalf("old not retired: %v %v", retired, err)
	}
	for q, want := range map[string]int{
		`SELECT count(*) FROM sessions WHERE device_id=$1`:                  0,
		`SELECT count(*) FROM signed_prekeys WHERE device_id=$1`:            0,
		`SELECT count(*) FROM push_subscriptions WHERE device_id=$1`:        0,
		`SELECT count(*) FROM messages WHERE sender_device_id=$1`:           1,
		`SELECT count(*) FROM device_messages WHERE recipient_device_id=$1`: 1,
	} {
		if got := count(t, s, q, a.DeviceID); got != want {
			t.Fatalf("%s = %d, want %d", q, got, want)
		}
	}
	if got := count(t, s, `SELECT count(*) FROM signed_prekeys WHERE device_id=$1`, nid.DeviceID); got != 1 {
		t.Fatalf("new spk %d", got)
	}
	// The old message is still readable by the other member, the queued DM still pending for the old device row.
	items, _, err := s.Messages(bg, chat, b.UserID, 0)
	if err != nil || len(items) != 1 || items[0].From != a.DeviceID {
		t.Fatalf("messages %v %v", items, err)
	}
	if dms, err := s.PendingDMs(bg, a.DeviceID, 10); err != nil || len(dms) != 1 {
		t.Fatalf("pending dms %v %v", dms, err)
	}
	// Old device cannot authenticate; new bundle works, old bundle is gone.
	if _, _, err := s.LookupSession(bg, sessHash(t, a.Token)); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("old session lookup: %v", err)
	}
	// Defence in depth: even a session row or signed prekey that exists on the retired device grants nothing.
	if err := s.CreateSession(bg, a.DeviceID, sessHash(t, a.Token)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.LookupSession(bg, sessHash(t, a.Token)); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("session on a retired device resolved: %v", err)
	}
	if err := s.PutSPK(bg, a.DeviceID, a.SPK(9)); err != nil {
		t.Fatal(err)
	}
	di, err := s.DeviceAuthInfo(bg, a.DeviceID)
	if err != nil || !di.Retired {
		t.Fatalf("DeviceAuthInfo old: %+v %v", di, err)
	}
	if di, err := s.DeviceAuthInfo(bg, nid.DeviceID); err != nil || di.Retired {
		t.Fatalf("DeviceAuthInfo new: %+v %v", di, err)
	}
	if _, err := s.Bundle(bg, a.DeviceID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("old bundle: %v", err)
	}
	if bd, err := s.Bundle(bg, nid.DeviceID); err != nil || bd.UserID != a.UserID {
		t.Fatalf("new bundle: %v %v", bd, err)
	}
	// Peers see the NEW device with the link.
	cs, err := s.ChatStates(bg, b.UserID)
	if err != nil || len(cs) != 1 {
		t.Fatal(err)
	}
	var found bool
	for _, m := range cs[0].Members {
		if m.UserID == a.UserID {
			found = true
			if m.DeviceID != nid.DeviceID || string(m.IdentityPub) != string(nid.IKPub) || len(m.Links) != 1 || m.Links[0].Kind != "move" || string(m.Links[0].Link) != string(p.Link) {
				t.Fatalf("member after rebind: %+v", m)
			}
		}
	}
	if !found || len(cs[0].Members) != 2 {
		t.Fatalf("members: %+v", cs[0].Members)
	}
	// Queries that resolve a user's device go to the new one: DMs to the old device row are refused, to the new one work.
	if _, _, err := s.AddDM(bg, chat, b.UserID, b.DeviceID, a.DeviceID, []byte("x")); !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("AddDM to retired device: %v", err)
	}
	if _, to, err := s.AddDM(bg, chat, b.UserID, b.DeviceID, nid.DeviceID, []byte("x")); err != nil || to != a.UserID {
		t.Fatalf("AddDM to new device: %v %q", err, to)
	}
	// ChatStateFor (used by the push) and the join response share chatStates.
	one, err := s.ChatStateFor(bg, chat, b.UserID)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range one.Members {
		if m.UserID == a.UserID && m.DeviceID != nid.DeviceID {
			t.Fatal("ChatStateFor shows the retired device")
		}
	}
	// Second rebind from the retired device is refused; one from the new device works and chains (ts strictly greater).
	_, p2 := moveParams(t, a, nowMs()+10)
	if err := s.RebindDevice(bg, p2); !errors.Is(err, store.ErrDeviceNotActive) {
		t.Fatalf("rebind from retired: %v", err)
	}
	nu := &storetest.User{Identity: nid, UserID: a.UserID}
	_, p3 := moveParams(t, nu, nowMs()+10)
	mustRebind(t, s, p3)
	cs, _ = s.ChatStates(bg, b.UserID)
	for _, m := range cs[0].Members {
		if m.UserID == a.UserID && (len(m.Links) != 2 || m.DeviceID != p3.NewDeviceID) {
			t.Fatalf("chain: %+v", m)
		}
	}
}

func TestRebindRecoverySuccess(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 2)
	nid, p := recoveryParams(t, us[0], nowMs())
	mustRebind(t, s, p)
	cs, _ := s.ChatStates(bg, us[1].UserID)
	for _, m := range cs[0].Members {
		if m.UserID == us[0].UserID {
			if m.DeviceID != nid.DeviceID || len(m.Links) != 1 || m.Links[0].Kind != "recovery" || len(m.Links[0].RKA) != 106 || len(m.Links[0].RKASig) != 64 {
				t.Fatalf("recovery link: %+v", m)
			}
		}
	}
}

func TestRebindRefusals(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 3)
	a, other := us[0], us[2]
	corrupt := func(b []byte, i int) []byte { c := append([]byte(nil), b...); c[i] ^= 1; return c }
	rkOther, _ := e2eref.GenerateIdentity()
	otherIK, _ := e2eref.GenerateIdentity()

	type tc struct {
		name string
		want error
		mod  func(t *testing.T, p *store.RebindParams)
		rec  bool
	}
	resign := func(t *testing.T, p *store.RebindParams, link []byte) { // keep the link self-consistent, signed by a's IK
		p.Link = link
		p.Sig, _ = e2eref.SignLink(a.IK, link)
	}
	cases := []tc{
		{"user id in params differs (device is not theirs)", store.ErrDeviceNotActive, func(t *testing.T, p *store.RebindParams) { p.UserID = other.UserID }, false},
		{"old device in params is another user's", store.ErrDeviceNotActive, func(t *testing.T, p *store.RebindParams) { p.OldDeviceID = other.DeviceID }, false},
		{"new device in params differs", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { p.NewDeviceID = store.NewUUID() }, false},
		{"IK_new in params differs", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { p.NewIdentityPub = storetest.NewIdentity().IKPub }, false},
		{"link old device differs", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { resign(t, p, corrupt(p.Link, 18)) }, false},
		{"link new device differs", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { resign(t, p, corrupt(p.Link, 34)) }, false},
		{"link IK_new differs", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { resign(t, p, corrupt(p.Link, 70)) }, false},
		{"link userId differs", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { resign(t, p, corrupt(p.Link, 2)) }, false},
		{"link kind byte is recovery but kind=move", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) {
			l := append([]byte(nil), p.Link...)
			l[1] = 2
			resign(t, p, l)
		}, false},
		{"kind string unknown", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { p.Kind = "other" }, false},
		{"move carries an attestation", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { p.RKA = make([]byte, 106) }, false},
		{"truncated link", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { p.Link = p.Link[:122] }, false},
		{"move signature flipped bit", store.ErrLinkSignature, func(t *testing.T, p *store.RebindParams) { p.Sig = corrupt(p.Sig, 7) }, false},
		{"move signed by another key", store.ErrLinkSignature, func(t *testing.T, p *store.RebindParams) { p.Sig, _ = e2eref.SignLink(otherIK, p.Link) }, false},
		{"ts not after previous (equal)", store.ErrLinkTime, nil, false}, // filled below
		{"ts too far in the future", store.ErrLinkTime, func(t *testing.T, p *store.RebindParams) {
			l := append([]byte(nil), p.Link...)
			for i, b := range u64be(uint64(nowMs() + 11*60*1000)) {
				l[115+i] = b
			}
			resign(t, p, l)
		}, false},
		{"bad SPK signature", store.ErrBadSPK, func(t *testing.T, p *store.RebindParams) { p.SPK.Sig = corrupt(p.SPK.Sig, 3) }, false},
		{"SPK signed by the old identity", store.ErrBadSPK, func(t *testing.T, p *store.RebindParams) {
			p.SPK = a.SPK(1) // signed for the OLD device id and key
		}, false},
		{"negative SPK id", store.ErrBadSPK, func(t *testing.T, p *store.RebindParams) { p.SPK.KeyID = -1 }, false},
		{"recovery: attestation signed by another key", store.ErrLinkSignature, func(t *testing.T, p *store.RebindParams) { p.RKASig, _ = e2eref.SignRKA(otherIK, p.RKA) }, true},
		{"recovery: attestation names another user", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) {
			r := corrupt(p.RKA, 1)
			p.RKA = r
			p.RKASig, _ = e2eref.SignRKA(a.IK, r)
		}, true},
		{"recovery: attestation names another device", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) {
			r := corrupt(p.RKA, 17)
			p.RKA = r
			p.RKASig, _ = e2eref.SignRKA(a.IK, r)
		}, true},
		{"recovery: link signed by a key other than RK", store.ErrLinkSignature, func(t *testing.T, p *store.RebindParams) { p.Sig, _ = e2eref.SignLink(rkOther, p.Link) }, true},
		{"recovery: link signed by the device IK instead of RK", store.ErrLinkSignature, func(t *testing.T, p *store.RebindParams) { p.Sig, _ = e2eref.SignLink(a.IK, p.Link) }, true},
		{"recovery: missing attestation", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) { p.RKA, p.RKASig = nil, nil }, true},
		{"recovery: link kind byte is move", store.ErrLinkMismatch, func(t *testing.T, p *store.RebindParams) {
			l := append([]byte(nil), p.Link...)
			l[1] = 1
			p.Link = l
		}, true},
	}
	untouched := func(t *testing.T) {
		t.Helper()
		if dev, err := s.DeviceOfUser(bg, a.UserID); err != nil || dev != a.DeviceID {
			t.Fatalf("old device no longer active: %q %v", dev, err)
		}
		if n := count(t, s, `SELECT count(*) FROM device_links WHERE user_id=$1`, a.UserID); n != 0 {
			t.Fatalf("link stored: %d", n)
		}
		if n := count(t, s, `SELECT count(*) FROM sessions WHERE device_id=$1`, a.DeviceID); n != 1 {
			t.Fatal("session of the old device removed by a refused rebind")
		}
		if n := count(t, s, `SELECT count(*) FROM devices WHERE user_id=$1`, a.UserID); n != 1 {
			t.Fatalf("extra device rows: %d", n)
		}
	}
	for _, c := range cases {
		if c.mod == nil { // equal-ts case needs a stored link first, so it runs after the loop
			continue
		}
		t.Run(c.name, func(t *testing.T) {
			build := moveParams
			if c.rec {
				build = recoveryParams
			}
			_, p := build(t, a, nowMs())
			c.mod(t, &p)
			if err := s.RebindDevice(bg, p); !errors.Is(err, c.want) {
				t.Fatalf("got %v, want %v", err, c.want)
			}
			untouched(t)
		})
	}
	t.Run("not the user's device (retired or foreign)", func(t *testing.T) {
		// device of another user passed consistently (link built for it, signed by its IK) is still refused: not a's device.
		_, q := moveParams(t, other, nowMs())
		q.UserID = a.UserID
		if err := s.RebindDevice(bg, q); !errors.Is(err, store.ErrDeviceNotActive) {
			t.Fatalf("%v", err)
		}
		untouched(t)
	})
	t.Run("unknown user", func(t *testing.T) {
		_, p := moveParams(t, a, nowMs())
		p.UserID = store.NewUUID()
		if err := s.RebindDevice(bg, p); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("%v", err)
		}
	})
	t.Run("new device id already exists", func(t *testing.T) {
		// A new identity whose device id equals an existing device: everything verifies, the insert collides, nothing changes.
		ni := storetest.NewIdentity()
		ni.DeviceRaw, ni.DeviceID = [16]byte(ub(t, other.DeviceID)), other.DeviceID
		l, _ := e2eref.LinkBytes(e2eref.LinkKindMove, ub(t, a.UserID), ub(t, a.DeviceID), ub(t, other.DeviceID), ni.IKPub, uint64(nowMs()))
		sig, _ := e2eref.SignLink(a.IK, l)
		p := store.RebindParams{UserID: a.UserID, OldDeviceID: a.DeviceID, NewDeviceID: other.DeviceID, NewIdentityPub: ni.IKPub,
			SPK: ni.SPK(1), Kind: "move", Link: l, Sig: sig}
		if err := s.RebindDevice(bg, p); !errors.Is(err, store.ErrConflict) {
			t.Fatalf("%v", err)
		}
		untouched(t)
	})
	t.Run("link timestamps must strictly increase", func(t *testing.T) {
		ts := nowMs()
		nid, p := moveParams(t, a, ts)
		mustRebind(t, s, p)
		nu := &storetest.User{Identity: nid, UserID: a.UserID}
		for _, bad := range []int64{ts, ts - 1, ts - 100000} {
			_, q := moveParams(t, nu, bad)
			if err := s.RebindDevice(bg, q); !errors.Is(err, store.ErrLinkTime) {
				t.Fatalf("ts %d: %v", bad, err)
			}
		}
		_, q := moveParams(t, nu, ts+1)
		mustRebind(t, s, q)
	})
	t.Run("disabled account", func(t *testing.T) {
		d := us[1]
		if err := s.SetDisabled(bg, d.UserID, true); err != nil {
			t.Fatal(err)
		}
		_, p := moveParams(t, d, nowMs())
		if err := s.RebindDevice(bg, p); !errors.Is(err, store.ErrDisabled) {
			t.Fatalf("%v", err)
		}
	})
}

func u64be(v uint64) []byte {
	b := make([]byte, 8)
	for i := 7; i >= 0; i-- {
		b[i] = byte(v)
		v >>= 8
	}
	return b
}

func TestRebindTimeWindowEdges(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 1)
	_, p := moveParams(t, us[0], nowMs()+9*60*1000) // within 10 minutes ahead: accepted
	mustRebind(t, s, p)
}

func TestRebindConcurrentOnlyOneWins(t *testing.T) {
	s := storetest.New(t)
	_, us := group(t, s, 1)
	const n = 6
	res := make(chan error, n)
	ts := nowMs()
	for i := 0; i < n; i++ {
		_, p := moveParams(t, us[0], ts)
		go func() { res <- s.RebindDevice(bg, p) }()
	}
	ok := 0
	for i := 0; i < n; i++ {
		if err := <-res; err == nil {
			ok++
		} else if !errors.Is(err, store.ErrDeviceNotActive) {
			t.Fatalf("unexpected %v", err)
		}
	}
	if ok != 1 {
		t.Fatalf("%d rebinds succeeded", ok)
	}
	if c := count(t, s, `SELECT count(*) FROM devices WHERE user_id=$1 AND retired_at IS NULL`, us[0].UserID); c != 1 {
		t.Fatalf("active devices %d", c)
	}
}

func TestLinksOmittedWhenNone(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	cs, err := s.ChatStateFor(bg, chat, us[0].UserID)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(cs)
	if strings.Contains(string(raw), "links") {
		t.Fatalf("links present without any link: %s", raw)
	}
	// Exact member shape for a user without links (the pre-existing field set, in order).
	m := store.Member{UserID: "u", DeviceID: "d", IdentityPub: []byte{1}, Role: "admin", JoinedSeq: 1}
	got, _ := json.Marshal(m)
	want := `{"userId":"u","deviceId":"d","identityPub":"AQ","role":"admin","joinedSeq":1,"deliveredSeq":0,"readSeq":0,"left":false}`
	if string(got) != want {
		t.Fatalf("member JSON changed:\n got %s\nwant %s", got, want)
	}
}

func TestLinksWireShapeAndOrder(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	a := us[0]
	cur := a
	var wantLinks [][]byte
	ts := nowMs()
	for i := 0; i < 3; i++ {
		var nid *storetest.Identity
		var p store.RebindParams
		if i == 1 {
			nid, p = recoveryParams(t, cur, ts+int64(i))
		} else {
			nid, p = moveParams(t, cur, ts+int64(i))
		}
		mustRebind(t, s, p)
		wantLinks = append(wantLinks, p.Link)
		cur = &storetest.User{Identity: nid, UserID: a.UserID}
	}
	cs, err := s.ChatStateFor(bg, chat, us[1].UserID)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(cs.Members)
	var generic []map[string]any
	_ = json.Unmarshal(raw, &generic)
	var links []any
	for _, m := range generic {
		if m["userId"] == a.UserID {
			links, _ = m["links"].([]any)
		} else if _, has := m["links"]; has {
			t.Fatal("member without links got a links field")
		}
	}
	if len(links) != 3 {
		t.Fatalf("links %v", links)
	}
	for i, x := range links {
		l := x.(map[string]any)
		kind := "move"
		if i == 1 {
			kind = "recovery"
		}
		if l["kind"] != kind {
			t.Fatalf("link %d kind %v", i, l["kind"])
		}
		if _, ok := l["link"].(string); !ok {
			t.Fatal("link not a string")
		}
		_, hasRKA := l["rka"]
		_, hasRKASig := l["rkaSig"]
		if hasRKA != (kind == "recovery") || hasRKASig != (kind == "recovery") {
			t.Fatalf("rka fields on %s: %v", kind, l)
		}
		if l["link"] != string(mustB64(t, wantLinks[i])) {
			t.Fatalf("order: link %d is not the %d-th rebind", i, i)
		}
	}
}

func mustB64(t *testing.T, b []byte) []byte {
	t.Helper()
	out, err := store.B64(b).MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	return out[1 : len(out)-1]
}

func TestLinksForCapAndAge(t *testing.T) {
	s := storetest.New(t)
	u := storetest.Register(t, s)
	v := storetest.Register(t, s)
	link, sig := make([]byte, 123), make([]byte, 64)
	ins := func(user string, mark byte, age string) {
		l := append([]byte(nil), link...)
		l[0] = mark
		if _, err := s.Pool.Exec(bg, `INSERT INTO device_links(user_id,kind,link,sig,created_at) VALUES($1,'move',$2,$3,now()-$4::interval)`, user, l, sig, age); err != nil {
			t.Fatal(err)
		}
	}
	ins(u.UserID, 99, "401 days") // too old
	ins(u.UserID, 98, "400 days 1 hour")
	for i := 1; i <= 10; i++ { // 10 recent ones, oldest first by id
		ins(u.UserID, byte(i), "1 day")
	}
	ins(v.UserID, 7, "399 days")
	w := storetest.Register(t, s)
	ins(w.UserID, 6, "400 days 1 hour") // only an expired link: nothing is returned
	got, err := s.LinksFor(bg, []string{u.UserID, v.UserID, w.UserID, store.NewUUID()})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("users %d", len(got))
	}
	lu := got[u.UserID]
	if len(lu) != 8 {
		t.Fatalf("cap: %d", len(lu))
	}
	for i, l := range lu {
		if l.Link[0] != byte(i+3) { // the LATEST 8 of 10: 3..10, oldest first
			t.Fatalf("pos %d has mark %d", i, l.Link[0])
		}
	}
	if len(got[v.UserID]) != 1 || got[v.UserID][0].Link[0] != 7 {
		t.Fatalf("399 day link: %v", got[v.UserID])
	}
	if m, err := s.LinksFor(bg, nil); err != nil || len(m) != 0 {
		t.Fatalf("empty: %v %v", m, err)
	}
}

func TestQueriesIgnoreRetiredRows(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	a, b := us[0], us[1]
	// A direct chat for the presence queries.
	dm, err := s.CreateChat(bg, "direct", a.UserID)
	if err != nil {
		t.Fatal(err)
	}
	join(t, s, dm, a, b)
	_ = chat
	if _, err := s.Pool.Exec(bg, `UPDATE devices SET last_seen_at='2020-01-01T00:00:00Z' WHERE id=$1`, a.DeviceID); err != nil {
		t.Fatal(err)
	}
	nid, p := moveParams(t, a, nowMs())
	mustRebind(t, s, p)
	if err := s.TouchLastSeen(bg, nid.DeviceID); err != nil {
		t.Fatal(err)
	}

	// ListUsers: one row per user, the active device.
	users, err := s.ListUsers(bg)
	if err != nil || len(users) != 2 {
		t.Fatalf("ListUsers: %d %v", len(users), err)
	}
	for _, u := range users {
		if u.ID == a.UserID && u.DeviceID != nid.DeviceID {
			t.Fatal("ListUsers shows the retired device")
		}
	}
	// Presence: B sees A once, with the NEW device's last seen; viewers/subject query uses the new one too.
	peers, err := s.PresencePeers(bg, b.UserID)
	if err != nil || len(peers) != 1 || peers[0].LastSeen == nil || peers[0].LastSeen.Year() < 2024 {
		t.Fatalf("PresencePeers: %+v %v", peers, err)
	}
	_, _, seen, err := s.PresenceViewers(bg, a.UserID)
	if err != nil || seen == nil || seen.Year() < 2024 {
		t.Fatalf("PresenceViewers last seen: %v %v", seen, err)
	}
	// SetDisabled / DeleteAccount remove sessions of ALL the user's devices, retired ones included.
	if err := s.CreateSession(bg, a.DeviceID, make([]byte, 32)); err != nil { // a session row on the retired device
		t.Fatal(err)
	}
	if err := s.CreateSession(bg, nid.DeviceID, append(make([]byte, 31), 1)); err != nil {
		t.Fatal(err)
	}
	if err := s.SetDisabled(bg, a.UserID, true); err != nil {
		t.Fatal(err)
	}
	if n := count(t, s, `SELECT count(*) FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE user_id=$1)`, a.UserID); n != 0 {
		t.Fatalf("sessions left after disable: %d", n)
	}
	if err := s.SetDisabled(bg, a.UserID, false); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateSession(bg, a.DeviceID, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DeleteAccount(bg, a.UserID); err != nil {
		t.Fatal(err)
	}
	if n := count(t, s, `SELECT count(*) FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE user_id=$1)`, a.UserID); n != 0 {
		t.Fatalf("sessions left after delete: %d", n)
	}
}

func TestPurgeRetiredDevices(t *testing.T) {
	s := storetest.New(t)
	chat, us := group(t, s, 2)
	_ = chat
	mk := func(u *storetest.User) *storetest.Identity { // rebind u and backdate the retirement
		nid, p := moveParams(t, u, nowMs())
		mustRebind(t, s, p)
		return nid
	}
	age := func(dev, interval string) {
		if _, err := s.Pool.Exec(bg, `UPDATE devices SET retired_at=now()-$2::interval WHERE id=$1`, dev, interval); err != nil {
			t.Fatal(err)
		}
	}
	exists := func(dev string) bool { return count(t, s, `SELECT count(*) FROM devices WHERE id=$1`, dev) == 1 }

	// 1. old and unreferenced: deleted
	clean := storetest.Register(t, s)
	mk(clean)
	age(clean.DeviceID, "40 days")
	// 2. recently retired: kept
	recent := storetest.Register(t, s)
	mk(recent)
	age(recent.DeviceID, "1 day")
	// 3. old but it is the sender of a stored message: kept
	sender := us[0]
	if _, err := s.SendMessage(bg, chat, sender.UserID, sender.DeviceID, store.NewUUID(), env()); err != nil {
		t.Fatal(err)
	}
	mk(sender)
	age(sender.DeviceID, "40 days")
	// 4. old, recipient of an undelivered to-device message: kept (the cascade would erase it)
	rcpt := us[1]
	if _, _, err := s.AddDM(bg, chat, sender.UserID, sender.DeviceID, rcpt.DeviceID, []byte("x")); err != nil {
		// sender is retired now: AddDM from the retired device id is still stored by user; ok either way
		t.Fatal(err)
	}
	mk(rcpt)
	age(rcpt.DeviceID, "40 days")
	// 5. old, sender of a queued to-device message to someone else: kept
	sc := storetest.Register(t, s)
	_, chat2 := func() (int, string) { c, _ := s.CreateChat(bg, "group", sc.UserID); return 0, c }()
	peer := storetest.Register(t, s)
	join(t, s, chat2, sc, peer)
	if _, _, err := s.AddDM(bg, chat2, sc.UserID, sc.DeviceID, peer.DeviceID, []byte("x")); err != nil {
		t.Fatal(err)
	}
	mk(sc)
	age(sc.DeviceID, "40 days")

	r, err := s.Purge(bg, time.Now(), 30)
	if err != nil {
		t.Fatal(err)
	}
	if r.RetiredDevices != 1 {
		t.Fatalf("purged %d retired devices, want 1", r.RetiredDevices)
	}
	if exists(clean.DeviceID) {
		t.Fatal("unreferenced old retired device kept")
	}
	for name, id := range map[string]string{"recent": recent.DeviceID, "message sender": sender.DeviceID, "dm recipient": rcpt.DeviceID, "dm sender": sc.DeviceID} {
		if !exists(id) {
			t.Fatalf("%s: retired device deleted", name)
		}
	}
	// the queued DM and the message survived
	if n := count(t, s, `SELECT count(*) FROM device_messages`); n != 2 {
		t.Fatalf("device_messages %d", n)
	}
	if n := count(t, s, `SELECT count(*) FROM messages`); n != 1 {
		t.Fatalf("messages %d", n)
	}
	// Once the references are gone the row can go.
	if _, err := s.Pool.Exec(bg, `DELETE FROM device_messages`); err != nil {
		t.Fatal(err)
	}
	if r, err = s.Purge(bg, time.Now(), 30); err != nil || r.RetiredDevices != 2 { // dm recipient + dm sender; message sender still has a message
		t.Fatalf("second purge: %+v %v", r, err)
	}
	if !exists(sender.DeviceID) || exists(rcpt.DeviceID) || exists(sc.DeviceID) {
		t.Fatal("second purge result wrong")
	}
}

func sessHash(t *testing.T, token string) []byte {
	t.Helper()
	h, ok := auth.HashTokenString(token)
	if !ok {
		t.Fatal("bad token")
	}
	return h
}
