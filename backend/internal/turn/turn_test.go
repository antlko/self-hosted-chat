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
