// Package config loads server settings from environment variables.
package config

import (
	"errors"
	"fmt"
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
	if c.DatabaseURL == "" {
		errs = append(errs, errors.New("DATABASE_URL is required"))
	}
	return c, errors.Join(errs...)
}
