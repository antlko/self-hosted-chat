// Package config loads server settings from environment variables.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"strconv"
	"strings"
)

// Config holds all runtime settings. Later stages add fields; keep parsing here.
type Config struct {
	Addr        string
	DatabaseURL string
	DataDir     string
	LogLevel    string
	LogIPs      bool
	// ForceUpdate (FORCE_UPDATE=on|off, default on): see docs/decisions/ADR-010-force-update.md.
	ForceUpdate          bool
	RegistrationMode     string // invite | open | closed
	MessageRetentionDays int
	MaxUploadMB          int
	// Big files (docs/MEDIA.md): MAX_BIG_UPLOAD_MB plaintext cap (>= MAX_UPLOAD_MB), BIG_DAILY_MB per-user rolling 24 h budget,
	// BIG_TTL_HOURS lifetime after completion, BIG_MIN_FREE_MB free-disk reserve.
	MaxBigUploadMB int
	BigDailyMB     int
	BigTTLHours    int
	BigMinFreeMB   int
	MaxUsers       int // 0 = unlimited
	// SendMBPerHour / SendBurstMB: per-device budget for message and to-device payload bytes over the WebSocket (token bucket).
	SendMBPerHour int
	SendBurstMB   int
	// StunURLs: STUN_URLS, public STUN servers for calls without TURN (validated: stun:/stuns: only, at most 4).
	StunURLs []string
	// Cloudflare managed TURN (optional; wins over TURN_SECRET/STUN_URLS): CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_KEY_SECRET
	// (both or neither) and CLOUDFLARE_TURN_TTL seconds (300..86400, default 3600).
	CloudflareTurnKeyID     string
	CloudflareTurnKeySecret Secret
	CloudflareTurnTTL       int
}

// CloudflareTurn reports whether the Cloudflare TURN provider is configured.
func (c Config) CloudflareTurn() bool { return c.CloudflareTurnKeyID != "" }

// Secret holds a value that must never reach a log, an error or a client. Every formatting path prints [redacted].
type Secret string

func (Secret) String() string               { return "[redacted]" }
func (Secret) GoString() string             { return `config.Secret("[redacted]")` }
func (Secret) LogValue() slog.Value         { return slog.StringValue("[redacted]") }
func (Secret) MarshalJSON() ([]byte, error) { return []byte(`"[redacted]"`), nil }
func (Secret) MarshalText() ([]byte, error) { return []byte("[redacted]"), nil }

// Reveal returns the value. Call it only where the secret is actually used.
func (s Secret) Reveal() string { return string(s) }

const (
	minCloudflareTTL = 300
	maxCloudflareTTL = 86400
)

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
	switch v := strings.ToLower(strings.TrimSpace(get("FORCE_UPDATE", "on"))); v {
	case "on", "true", "1", "yes":
		c.ForceUpdate = true
	case "off", "false", "0", "no":
	default:
		errs = append(errs, fmt.Errorf("FORCE_UPDATE must be on or off, got %q", v))
	}
	if c.MessageRetentionDays, err = strconv.Atoi(get("MESSAGE_RETENTION_DAYS", "30")); err != nil || c.MessageRetentionDays < 1 {
		errs = append(errs, errors.New("MESSAGE_RETENTION_DAYS must be an integer >= 1"))
	}
	if c.MaxUploadMB, err = strconv.Atoi(get("MAX_UPLOAD_MB", "100")); err != nil || c.MaxUploadMB < 1 {
		errs = append(errs, errors.New("MAX_UPLOAD_MB must be an integer >= 1"))
	}
	if c.MaxBigUploadMB, err = strconv.Atoi(get("MAX_BIG_UPLOAD_MB", "5120")); err != nil || c.MaxBigUploadMB < 1 {
		errs = append(errs, errors.New("MAX_BIG_UPLOAD_MB must be an integer >= 1"))
	} else if c.MaxUploadMB >= 1 && c.MaxBigUploadMB < c.MaxUploadMB {
		errs = append(errs, errors.New("MAX_BIG_UPLOAD_MB must be >= MAX_UPLOAD_MB"))
	}
	if c.BigDailyMB, err = strconv.Atoi(get("BIG_DAILY_MB", "20480")); err != nil || c.BigDailyMB < 1 {
		errs = append(errs, errors.New("BIG_DAILY_MB must be an integer >= 1"))
	}
	if c.BigTTLHours, err = strconv.Atoi(get("BIG_TTL_HOURS", "24")); err != nil || c.BigTTLHours < 1 || c.BigTTLHours > 24*365 {
		errs = append(errs, errors.New("BIG_TTL_HOURS must be an integer between 1 and 8760"))
	}
	if c.BigMinFreeMB, err = strconv.Atoi(get("BIG_MIN_FREE_MB", "2048")); err != nil || c.BigMinFreeMB < 0 {
		errs = append(errs, errors.New("BIG_MIN_FREE_MB must be an integer >= 0"))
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
	if err := c.loadCloudflare(get); err != nil {
		errs = append(errs, err)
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

// loadCloudflare reads and validates the CLOUDFLARE_TURN_* variables. Errors never contain the secret.
func (c *Config) loadCloudflare(get func(key, def string) string) error {
	id, secret := get("CLOUDFLARE_TURN_KEY_ID", ""), get("CLOUDFLARE_TURN_KEY_SECRET", "")
	c.CloudflareTurnTTL = 3600
	ttlRaw := get("CLOUDFLARE_TURN_TTL", "")
	var errs []error
	if ttlRaw != "" {
		n, err := strconv.Atoi(ttlRaw)
		if err != nil || n < minCloudflareTTL || n > maxCloudflareTTL {
			errs = append(errs, fmt.Errorf("CLOUDFLARE_TURN_TTL must be an integer number of seconds between %d and %d", minCloudflareTTL, maxCloudflareTTL))
		} else {
			c.CloudflareTurnTTL = n
		}
	}
	switch {
	case id == "" && secret == "":
		return errors.Join(errs...)
	case id == "":
		errs = append(errs, errors.New("CLOUDFLARE_TURN_KEY_SECRET is set but CLOUDFLARE_TURN_KEY_ID is empty: set both or neither"))
	case secret == "":
		errs = append(errs, errors.New("CLOUDFLARE_TURN_KEY_ID is set but CLOUDFLARE_TURN_KEY_SECRET is empty: set both or neither"))
	default:
		if !validCloudflareID(id) {
			errs = append(errs, errors.New("CLOUDFLARE_TURN_KEY_ID must be 8-64 letters, digits, - or _ (the Turn Token ID of the TURN key, e.g. 32 hex characters)"))
		}
		if len(secret) < 16 || len(secret) > 256 || strings.ContainsFunc(secret, func(r rune) bool { return r <= ' ' || r > '~' }) {
			errs = append(errs, errors.New("CLOUDFLARE_TURN_KEY_SECRET must be 16-256 printable characters without spaces (the API token shown once when the TURN key was created)"))
		}
		c.CloudflareTurnKeyID, c.CloudflareTurnKeySecret = id, Secret(secret)
	}
	return errors.Join(errs...)
}

func validCloudflareID(s string) bool {
	if len(s) < 8 || len(s) > 64 {
		return false
	}
	for _, r := range s {
		if !(r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}
