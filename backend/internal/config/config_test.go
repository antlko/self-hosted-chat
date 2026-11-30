package config

import (
	"strings"
	"testing"
)

func lookup(m map[string]string) func(string) (string, bool) {
	return func(k string) (string, bool) { v, ok := m[k]; return v, ok }
}

func TestDefaults(t *testing.T) {
	c, err := FromLookup(lookup(map[string]string{"DATABASE_URL": "postgres://x"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.Addr != ":8080" || c.DataDir != "/data" || c.RegistrationMode != "invite" ||
		c.MessageRetentionDays != 30 || c.MaxUploadMB != 100 || c.LogIPs {
		t.Fatalf("unexpected defaults: %+v", c)
	}
}

func TestInvalid(t *testing.T) {
	cases := map[string]map[string]string{
		"missing db":    {},
		"bad mode":      {"DATABASE_URL": "x", "REGISTRATION_MODE": "nope"},
		"bad retention": {"DATABASE_URL": "x", "MESSAGE_RETENTION_DAYS": "0"},
		"bad upload":    {"DATABASE_URL": "x", "MAX_UPLOAD_MB": "abc"},
		"bad log ips":   {"DATABASE_URL": "x", "LOG_IPS": "maybe"},
		"bad max users": {"DATABASE_URL": "x", "MAX_USERS": "-1"},
		"bad level":     {"DATABASE_URL": "x", "LOG_LEVEL": "loud"},
		"bad send mb":   {"DATABASE_URL": "x", "SEND_MB_PER_HOUR": "0"},
		"bad burst mb":  {"DATABASE_URL": "x", "SEND_BURST_MB": "lots"},
	}
	for name, env := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := FromLookup(lookup(env)); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestOverrides(t *testing.T) {
	c, err := FromLookup(lookup(map[string]string{
		"DATABASE_URL": "postgres://x", "ADDR": "127.0.0.1:9", "REGISTRATION_MODE": "OPEN", "LOG_IPS": "true", "MAX_USERS": "25",
	}))
	if err != nil || c.Addr != "127.0.0.1:9" || c.RegistrationMode != "open" || !c.LogIPs || c.MaxUsers != 25 {
		t.Fatalf("%+v %v", c, err)
	}
	if _, err := FromLookup(lookup(map[string]string{})); err == nil || !strings.Contains(err.Error(), "DATABASE_URL") {
		t.Fatalf("want DATABASE_URL error, got %v", err)
	}
}

func TestStunURLs(t *testing.T) {
	ok := map[string][]string{
		"":                              nil,
		"stun:stun.cloudflare.com:3478": {"stun:stun.cloudflare.com:3478"},
		"stun:example.com":              {"stun:example.com"},
		"stuns:example.com:5349":        {"stuns:example.com:5349"},
		"stun:[2001:db8::1]:3478":       {"stun:[2001:db8::1]:3478"},
		"stun:192.0.2.1:1, stun:b.example:65535 ,,": {"stun:192.0.2.1:1", "stun:b.example:65535"},
		"stun:a:1,stun:b:2,stun:c:3,stun:d:4":       {"stun:a:1", "stun:b:2", "stun:c:3", "stun:d:4"},
	}
	for in, want := range ok {
		c, err := FromLookup(lookup(map[string]string{"DATABASE_URL": "x", "STUN_URLS": in}))
		if err != nil || strings.Join(c.StunURLs, "|") != strings.Join(want, "|") {
			t.Errorf("%q: got %v, %v; want %v", in, c.StunURLs, err, want)
		}
	}
	bad := []string{
		"turn:example.com:3478", "turns:example.com:5349", "http://example.com", "example.com:3478", "stun:", "stun::3478",
		"stun:example.com:0", "stun:example.com:65536", "stun:example.com:abc", "stun:example.com:", "stun:example.com:-1",
		"stun:user:pw@example.com:3478", "stun:example.com?transport=udp", "stun:exa mple.com:3478", "stun:example.com:34 78",
		"stun:a:1,stun:b:2,stun:c:3,stun:d:4,stun:e:5", "stun:2001:db8::1", "stun:[::1", "stun:[nothex]:3478", "stun:ex_ample.com",
		"stun:a:1,turn:b:2",
	}
	for _, in := range bad {
		if _, err := FromLookup(lookup(map[string]string{"DATABASE_URL": "x", "STUN_URLS": in})); err == nil || !strings.Contains(err.Error(), "STUN_URLS") {
			t.Errorf("%q: expected a STUN_URLS error, got %v", in, err)
		}
	}
}

func TestSendBudgetDefaultsAndOverrides(t *testing.T) {
	c, err := FromLookup(lookup(map[string]string{"DATABASE_URL": "x"}))
	if err != nil || c.SendMBPerHour != 32 || c.SendBurstMB != 16 {
		t.Fatalf("%+v %v", c, err)
	}
	c, err = FromLookup(lookup(map[string]string{"DATABASE_URL": "x", "SEND_MB_PER_HOUR": "64", "SEND_BURST_MB": "8"}))
	if err != nil || c.SendMBPerHour != 64 || c.SendBurstMB != 8 {
		t.Fatalf("%+v %v", c, err)
	}
}
