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
