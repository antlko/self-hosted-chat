package config

import (
	"encoding/json"
	"fmt"
	"log/slog"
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

func TestBigDefaultsAndOverrides(t *testing.T) {
	c, err := FromLookup(lookup(map[string]string{"DATABASE_URL": "x"}))
	if err != nil || c.MaxBigUploadMB != 5120 || c.BigDailyMB != 20480 || c.BigTTLHours != 24 || c.BigMinFreeMB != 2048 {
		t.Fatalf("%+v %v", c, err)
	}
	c, err = FromLookup(lookup(map[string]string{"DATABASE_URL": "x", "MAX_UPLOAD_MB": "50", "MAX_BIG_UPLOAD_MB": "50", "BIG_DAILY_MB": "1", "BIG_TTL_HOURS": "2", "BIG_MIN_FREE_MB": "0"}))
	if err != nil || c.MaxBigUploadMB != 50 || c.BigDailyMB != 1 || c.BigTTLHours != 2 || c.BigMinFreeMB != 0 {
		t.Fatalf("%+v %v", c, err)
	}
}

func TestInvalid(t *testing.T) {
	cases := map[string]map[string]string{
		"missing db":      {},
		"bad mode":        {"DATABASE_URL": "x", "REGISTRATION_MODE": "nope"},
		"bad force":       {"DATABASE_URL": "x", "FORCE_UPDATE": "maybe"},
		"bad retention":   {"DATABASE_URL": "x", "MESSAGE_RETENTION_DAYS": "0"},
		"bad upload":      {"DATABASE_URL": "x", "MAX_UPLOAD_MB": "abc"},
		"bad log ips":     {"DATABASE_URL": "x", "LOG_IPS": "maybe"},
		"bad max users":   {"DATABASE_URL": "x", "MAX_USERS": "-1"},
		"bad level":       {"DATABASE_URL": "x", "LOG_LEVEL": "loud"},
		"bad send mb":     {"DATABASE_URL": "x", "SEND_MB_PER_HOUR": "0"},
		"bad burst mb":    {"DATABASE_URL": "x", "SEND_BURST_MB": "lots"},
		"big below small": {"DATABASE_URL": "x", "MAX_UPLOAD_MB": "200", "MAX_BIG_UPLOAD_MB": "100"},
		"bad big daily":   {"DATABASE_URL": "x", "BIG_DAILY_MB": "0"},
		"bad big ttl":     {"DATABASE_URL": "x", "BIG_TTL_HOURS": "0"},
		"bad big free":    {"DATABASE_URL": "x", "BIG_MIN_FREE_MB": "-1"},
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

const cfID = "2b9c5ee75e3a45f034f2a9d688661035"
const cfSecret = "1343cc60164de434e91fb662a6303594af2626442877167f2d84be7ba4fde842"

func cfEnv(extra map[string]string) func(string) (string, bool) {
	m := map[string]string{"DATABASE_URL": "x"}
	for k, v := range extra {
		m[k] = v
	}
	return lookup(m)
}

func TestCloudflareTurnConfig(t *testing.T) {
	c, err := FromLookup(cfEnv(nil))
	if err != nil || c.CloudflareTurn() || c.CloudflareTurnTTL != 3600 {
		t.Fatalf("default: %+v %v", c, err)
	}
	c, err = FromLookup(cfEnv(map[string]string{"CLOUDFLARE_TURN_KEY_ID": " " + cfID + " ", "CLOUDFLARE_TURN_KEY_SECRET": cfSecret}))
	if err != nil || !c.CloudflareTurn() || c.CloudflareTurnKeyID != cfID || c.CloudflareTurnKeySecret.Reveal() != cfSecret || c.CloudflareTurnTTL != 3600 {
		t.Fatalf("ok: %+v %v", c, err)
	}
	for ttl, want := range map[string]int{"300": 300, "86400": 86400, "7200": 7200} {
		c, err = FromLookup(cfEnv(map[string]string{"CLOUDFLARE_TURN_KEY_ID": cfID, "CLOUDFLARE_TURN_KEY_SECRET": cfSecret, "CLOUDFLARE_TURN_TTL": ttl}))
		if err != nil || c.CloudflareTurnTTL != want {
			t.Errorf("ttl %s: %v %v", ttl, c.CloudflareTurnTTL, err)
		}
	}
	for _, ttl := range []string{"299", "86401", "0", "-5", "abc", "1h"} {
		_, err = FromLookup(cfEnv(map[string]string{"CLOUDFLARE_TURN_KEY_ID": cfID, "CLOUDFLARE_TURN_KEY_SECRET": cfSecret, "CLOUDFLARE_TURN_TTL": ttl}))
		if err == nil || !strings.Contains(err.Error(), "CLOUDFLARE_TURN_TTL") {
			t.Errorf("ttl %q: %v", ttl, err)
		}
	}
}

func TestCloudflareTurnConfigErrorsNeverContainTheSecret(t *testing.T) {
	bad := []map[string]string{
		{"CLOUDFLARE_TURN_KEY_ID": cfID},                                            // id only
		{"CLOUDFLARE_TURN_KEY_SECRET": cfSecret},                                    // secret only
		{"CLOUDFLARE_TURN_KEY_ID": "short", "CLOUDFLARE_TURN_KEY_SECRET": cfSecret}, // bad id
		{"CLOUDFLARE_TURN_KEY_ID": "has/slash/in/it/1234", "CLOUDFLARE_TURN_KEY_SECRET": cfSecret},
		{"CLOUDFLARE_TURN_KEY_ID": cfID, "CLOUDFLARE_TURN_KEY_SECRET": "tooshort"},
		{"CLOUDFLARE_TURN_KEY_ID": cfID, "CLOUDFLARE_TURN_KEY_SECRET": "has a space in the secret value"},
	}
	for _, e := range bad {
		_, err := FromLookup(cfEnv(e))
		if err == nil || !strings.Contains(err.Error(), "CLOUDFLARE_TURN_KEY") {
			t.Errorf("%v: expected an error, got %v", e, err)
			continue
		}
		for _, v := range e {
			if len(v) > 12 && strings.Contains(err.Error(), v) {
				t.Errorf("error leaks a value: %v", err)
			}
		}
	}
}

func TestCloudflareSecretRedaction(t *testing.T) {
	c, err := FromLookup(cfEnv(map[string]string{"CLOUDFLARE_TURN_KEY_ID": cfID, "CLOUDFLARE_TURN_KEY_SECRET": cfSecret}))
	if err != nil {
		t.Fatal(err)
	}
	var buf strings.Builder
	slog.New(slog.NewTextHandler(&buf, nil)).Info("cfg", "cfg", c, "secret", c.CloudflareTurnKeySecret)
	js, _ := json.Marshal(c)
	out := fmt.Sprintf("%v|%+v|%#v|%s|%s|%s", c, c, c, c.CloudflareTurnKeySecret, buf.String(), js)
	if strings.Contains(out, cfSecret) || !strings.Contains(out, "[redacted]") {
		t.Fatalf("secret reachable through formatting: %s", out)
	}
}

func TestForceUpdateFlag(t *testing.T) {
	for in, want := range map[string]bool{"": true, "on": true, "ON": true, " true ": true, "off": false, "Off": false, "0": false} {
		env := map[string]string{"DATABASE_URL": "x"}
		if in != "" {
			env["FORCE_UPDATE"] = in
		}
		c, err := FromLookup(lookup(env))
		if err != nil || c.ForceUpdate != want {
			t.Fatalf("FORCE_UPDATE=%q: %v %v want %v", in, c.ForceUpdate, err, want)
		}
	}
}
