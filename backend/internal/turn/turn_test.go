package turn

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

func TestCredentials(t *testing.T) {
	now := time.Unix(1_700_000_123, 0)
	u, p := Credentials("secret", "user-1", now)
	m := hmac.New(sha1.New, []byte("secret"))
	m.Write([]byte(u))
	if p != base64.StdEncoding.EncodeToString(m.Sum(nil)) {
		t.Fatal("bad password")
	}
	if d := time.Unix(Expiry(u), 0).Sub(now); d < time.Hour || d > 2*time.Hour {
		t.Fatalf("expiry out of 1h..2h: %v", d)
	}
	if strings.Contains(u, "user-1") {
		t.Fatal("raw user id in username")
	}
	// stable per user within the hour window (so user-quota bites), different per user, unlinkable with another secret
	u2, _ := Credentials("secret", "user-1", now.Add(20*time.Minute))
	if u2 != u {
		t.Fatalf("not stable: %s %s", u, u2)
	}
	if u3, _ := Credentials("secret", "user-2", now); u3 == u {
		t.Fatal("two users share a username")
	}
	if u4, _ := Credentials("other", "user-1", now); strings.SplitN(u4, ":", 2)[1] == strings.SplitN(u, ":", 2)[1] {
		t.Fatal("tag does not depend on the secret")
	}
	if Expiry("garbage") != 0 {
		t.Fatal("Expiry")
	}
}

func TestCoturnStun(t *testing.T) {
	j := func(l []string) string { return strings.Join(l, "|") }
	cases := []struct {
		name        string
		stun, turns []string
		want        string
	}{
		{"stun urls win, capped to 2", []string{"stun:a.example:3478", "stuns:b.example:5349", "stun:c.example:1"}, []string{"turn:t.example:3478"}, "stun:a.example:3478|stuns:b.example:5349"},
		{"stun url without port gets the default", []string{"stun:a.example"}, nil, "stun:a.example:3478"},
		{"derived from first udp turn url", nil, []string{"turns:t.example:443?transport=tcp", "turn:T.Example:3479?transport=udp", "turn:o.example:3478"}, "stun:t.example:3479"},
		{"plain turn url is udp", nil, []string{"turn:t.example:3478"}, "stun:t.example:3478"},
		{"tcp only", nil, []string{"turn:t.example:3478?transport=tcp", "turns:t.example:443"}, ""},
		{"ipv4 literal ok", nil, []string{"turn:203.0.113.7:3478"}, "stun:203.0.113.7:3478"},
		{"none", nil, nil, ""},
	}
	for _, c := range cases {
		if got := j(CoturnStun(c.stun, c.turns)); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
}
