// Package config loads server settings from environment variables.
package config

import (
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
)

// Config holds all runtime settings. Later stages add fields; keep parsing here.
type Config struct {
	Addr                 string
	DatabaseURL          string
	DataDir              string
	LogLevel             string
	LogIPs               bool
	RegistrationMode     string // invite | open | closed
	MessageRetentionDays int
	MaxUploadMB          int
	MaxUsers             int // 0 = unlimited
	// SendMBPerHour / SendBurstMB: per-device budget for message and to-device payload bytes over the WebSocket (token bucket).
	SendMBPerHour int
	SendBurstMB   int
	// StunURLs: STUN_URLS, public STUN servers for calls without TURN (validated: stun:/stuns: only, at most 4).
	StunURLs []string
}

// Load reads configuration from the process environment.
func Load() (Config, error) { return FromLookup(os.LookupEnv) }

// FromLookup is Load with an injectable lookup function (for tests).
func FromLookup(lookup func(string) (string, bool)) (Config, error) {
	get := func(key, def string) string {
		if v, ok := lookup(key); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
		return def
	}
	c := Config{
		Addr:             get("ADDR", ":8080"),
		DatabaseURL:      get("DATABASE_URL", ""),
		DataDir:          get("DATA_DIR", "/data"),
		LogLevel:         strings.ToLower(get("LOG_LEVEL", "info")),
		RegistrationMode: strings.ToLower(get("REGISTRATION_MODE", "invite")),
	}
	var errs []error
	var err error
	if c.LogIPs, err = strconv.ParseBool(get("LOG_IPS", "false")); err != nil {
		errs = append(errs, fmt.Errorf("LOG_IPS: %w", err))
	}
	if c.MessageRetentionDays, err = strconv.Atoi(get("MESSAGE_RETENTION_DAYS", "30")); err != nil || c.MessageRetentionDays < 1 {
		errs = append(errs, errors.New("MESSAGE_RETENTION_DAYS must be an integer >= 1"))
	}
	if c.MaxUploadMB, err = strconv.Atoi(get("MAX_UPLOAD_MB", "100")); err != nil || c.MaxUploadMB < 1 {
		errs = append(errs, errors.New("MAX_UPLOAD_MB must be an integer >= 1"))
	}
	if c.MaxUsers, err = strconv.Atoi(get("MAX_USERS", "0")); err != nil || c.MaxUsers < 0 {
		errs = append(errs, errors.New("MAX_USERS must be an integer >= 0 (0 = unlimited)"))
	}
	if c.SendMBPerHour, err = strconv.Atoi(get("SEND_MB_PER_HOUR", "32")); err != nil || c.SendMBPerHour < 1 || c.SendMBPerHour > 100000 {
		errs = append(errs, errors.New("SEND_MB_PER_HOUR must be an integer between 1 and 100000"))
	}
	if c.SendBurstMB, err = strconv.Atoi(get("SEND_BURST_MB", "16")); err != nil || c.SendBurstMB < 1 || c.SendBurstMB > 100000 {
		errs = append(errs, errors.New("SEND_BURST_MB must be an integer between 1 and 100000"))
	}
	switch c.RegistrationMode {
	case "invite", "open", "closed":
	default:
		errs = append(errs, fmt.Errorf("REGISTRATION_MODE must be invite, open or closed, got %q", c.RegistrationMode))
	}
	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		errs = append(errs, fmt.Errorf("LOG_LEVEL must be debug, info, warn or error, got %q", c.LogLevel))
	}
	if c.StunURLs, err = ParseStunURLs(get("STUN_URLS", "")); err != nil {
		errs = append(errs, fmt.Errorf("STUN_URLS: %w", err))
	}
	if c.DatabaseURL == "" {
		errs = append(errs, errors.New("DATABASE_URL is required"))
	}
	return c, errors.Join(errs...)
}

// MaxStunURLs bounds STUN_URLS: every entry is probed by every client at call setup.
const MaxStunURLs = 4

// ParseStunURLs validates a comma-separated list of stun:host[:port] / stuns:host[:port] entries (no turn:, no credentials, no query,
// no whitespace inside an entry, port 1-65535, at most MaxStunURLs). Spaces around the commas and empty entries are ignored.
func ParseStunURLs(raw string) ([]string, error) {
	var out []string
	for _, e := range strings.Split(raw, ",") {
		e = strings.TrimSpace(e)
		if e == "" {
			continue
		}
		if err := checkStunURL(e); err != nil {
			return nil, fmt.Errorf("%q: %w", e, err)
		}
		out = append(out, e)
	}
	if len(out) > MaxStunURLs {
		return nil, fmt.Errorf("at most %d entries, got %d", MaxStunURLs, len(out))
	}
	return out, nil
}

func checkStunURL(e string) error {
	if strings.ContainsAny(e, " \t\r\n") {
		return errors.New("must not contain whitespace")
	}
	i := strings.IndexByte(e, ':')
	if i < 0 || (e[:i] != "stun" && e[:i] != "stuns") {
		return errors.New("must start with stun: or stuns: (turn: and turns: are not allowed here)")
	}
	rest := e[i+1:]
	if strings.ContainsAny(rest, "?@/#%") {
		return errors.New("must not contain credentials, a path or a query")
	}
	host, port := rest, ""
	if strings.HasPrefix(rest, "[") {
		j := strings.IndexByte(rest, ']')
		if j < 0 {
			return errors.New("unterminated IPv6 address")
		}
		host = rest[1:j]
		if net.ParseIP(host) == nil {
			return errors.New("bad IPv6 address")
		}
		switch tail := rest[j+1:]; {
		case tail == "":
		case strings.HasPrefix(tail, ":"):
			port = tail[1:]
		default:
			return errors.New("bad host:port")
		}
	} else if k := strings.IndexByte(rest, ':'); k >= 0 {
		host, port = rest[:k], rest[k+1:]
		if strings.Contains(port, ":") {
			return errors.New("IPv6 addresses must be written in [brackets]")
		}
	}
	if host == "" {
		return errors.New("host is missing")
	}
	if !strings.HasPrefix(rest, "[") {
		for _, r := range host {
			if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '.') {
				return errors.New("bad host name")
			}
		}
	}
	if port != "" || strings.HasSuffix(rest, ":") {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
			return errors.New("port must be 1-65535")
		}
	}
	return nil
}
