package api_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/e2eref"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

func rawID(t *testing.T, s string) []byte {
	t.Helper()
	b, ok := store.UUIDBytes(s)
	if !ok {
		t.Fatal("bad uuid")
	}
	return b[:]
}

// rebind moves account a to a new device (valid move link) and returns the new identity.
func (e *env) rebind(a acct) (*storetest.Identity, store.RebindParams) {
	e.t.Helper()
	nid := storetest.NewIdentity()
	link, err := e2eref.LinkBytes(e2eref.LinkKindMove, rawID(e.t, a.userID), rawID(e.t, a.DeviceID), rawID(e.t, nid.DeviceID), nid.IKPub, uint64(time.Now().UnixMilli()))
	if err != nil {
		e.t.Fatal(err)
	}
	sig, err := e2eref.SignLink(a.IK, link)
	if err != nil {
		e.t.Fatal(err)
	}
	p := store.RebindParams{UserID: a.userID, OldDeviceID: a.DeviceID, NewDeviceID: nid.DeviceID, NewIdentityPub: nid.IKPub,
		SPK: nid.SPK(1), Kind: "move", Link: link, Sig: sig}
	if err := e.st.RebindDevice(bg, p); err != nil {
		e.t.Fatal(err)
	}
	return nid, p
}

// memberOf finds a member object in a chat_state frame.
func memberOf(t *testing.T, frame map[string]any, user string) map[string]any {
	t.Helper()
	for _, m := range frame["members"].([]any) {
		if mm := m.(map[string]any); mm["userId"] == user {
			return mm
		}
	}
	t.Fatalf("member %s not in %v", user, frame)
	return nil
}

func TestRetiredDeviceCannotAuthenticate(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	b, _ := e.registerViaInvite(admin)
	e.directPair(a, b)
	// A live socket of the old device, then the rebind.
	old := e.wsDial(a)
	old.next("chat_state")
	nid, _ := e.rebind(a)

	// login: signed by the old key, answered 401 device_retired (no session is created)
	if r := e.login(a, nil, e.srv.URL); r.Status != 401 || r.Body["error"] != "device_retired" || cookieOf(r) != "" {
		t.Fatalf("retired login: %v", r)
	}
	// a wrong signature must NOT reveal the retirement
	other := storetest.NewIdentity()
	if r := e.login(a, func(n, _ []byte) ([]byte, []byte) { return n, other.Sign(auth.AuthMessage(e.srv.URL, n)) }, e.srv.URL); r.Status != 401 || r.Body["error"] != "invalid_credentials" {
		t.Fatalf("unsigned probe of a retired device: %v", r)
	}
	// the old session is dead for HTTP and WebSocket
	if r := e.do("GET", "/api/me", nil, a.token); r.Status != 401 {
		t.Fatalf("old session still valid: %v", r)
	}
	_, resp, err := websocket.Dial(bg, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{
		"Cookie": {auth.CookieName + "=" + a.token}, "Origin": {e.srv.URL}}})
	if err == nil || resp == nil || resp.StatusCode != 401 {
		t.Fatalf("ws upgrade with a retired session: %v %v", resp, err)
	}
	// bundles: retired -> 404, new -> 200 (for a member)
	if r := e.do("GET", "/api/devices/"+a.DeviceID+"/bundle", nil, b.token); r.Status != 404 {
		t.Fatalf("retired bundle: %v", r)
	}
	// the new device logs in with its own key
	na := acct{Identity: nid, userID: a.userID}
	r := e.login(na, nil, e.srv.URL)
	if r.Status != 200 || r.Body["deviceId"] != nid.DeviceID {
		t.Fatalf("new device login: %v", r)
	}
	if r := e.do("GET", "/api/devices/"+nid.DeviceID+"/bundle", nil, b.token); r.Status != 200 || r.Body["userId"] != a.userID {
		t.Fatalf("new bundle: %v", r)
	}
	// the existing socket of the old device is dropped by NotifyDeviceChanged
	e.api.NotifyDeviceChanged(bg, a.userID)
	for {
		select {
		case m, ok := <-old.ch:
			if !ok {
				return
			}
			if m["t"] == "chat_state" {
				t.Fatal("the rebinding user received a chat_state push")
			}
			continue
		case <-time.After(5 * time.Second):
			t.Fatal("old socket still open")
		}
	}
}

func TestNotifyDeviceChangedPushesChatStateToOnlineCoMembers(t *testing.T) {
	e := newEnv(t, withSetup)
	admin := e.admin()
	a, _ := e.registerViaInvite(admin)
	b, _ := e.registerViaInvite(admin) // direct with a, online
	c, _ := e.registerViaInvite(admin) // group with a, OFFLINE
	d, _ := e.registerViaInvite(admin) // stranger, online
	f, _ := e.registerViaInvite(admin) // was a co-member but left, online
	chatAB := e.directPair(a, b)
	chatAC := e.pairOf("group", a, c)
	chatAF := e.directPair(a, f)
	if r := e.do("DELETE", "/api/chats/"+chatAF+"/members/me", nil, f.token); r.Status != 204 {
		t.Fatalf("leave: %v", r)
	}
	wb, wd, wf := e.wsDial(b), e.wsDial(d), e.wsDial(f)
	wb.next("chat_state")
	wd.quiet("chat_state") // d has no chats: hello sends nothing

	nid, p := e.rebind(a)
	e.api.NotifyDeviceChanged(bg, a.userID)

	cs := wb.next("chat_state")
	if cs["chatId"] != chatAB {
		t.Fatalf("chat %v", cs["chatId"])
	}
	m := memberOf(t, cs, a.userID)
	if m["deviceId"] != nid.DeviceID || m["identityPub"] != b64.EncodeToString(nid.IKPub) {
		t.Fatalf("member after rebind: %v", m)
	}
	links := m["links"].([]any)
	l := links[0].(map[string]any)
	if len(links) != 1 || l["kind"] != "move" || l["link"] != b64.EncodeToString(p.Link) || l["sig"] != b64.EncodeToString(p.Sig) {
		t.Fatalf("links: %v", links)
	}
	if _, has := l["rka"]; has {
		t.Fatal("rka on a move link")
	}
	if _, has := memberOf(t, cs, b.userID)["links"]; has {
		t.Fatal("links on a member without any")
	}
	// the viewer's own joinedSeq is still the viewer's
	if _, ok := cs["joinedSeq"]; !ok {
		t.Fatal("chat_state shape changed")
	}
	// Not for strangers or members who left, no push for them.
	wd.quiet("chat_state")
	wf.quiet("chat_state")

	// The offline member gets the same on the next hello.
	wc := e.wsDial(c)
	var got map[string]any
	for i := 0; i < 5 && got == nil; i++ {
		if f := wc.next("chat_state"); f["chatId"] == chatAC {
			got = f
		}
	}
	mc := memberOf(t, got, a.userID)
	if mc["deviceId"] != nid.DeviceID || len(mc["links"].([]any)) != 1 {
		t.Fatalf("offline member hello: %v", mc)
	}
	// No other frame type is involved: the old client path (hello chat_state) is the only carrier.
	wb.quiet("member")
}
