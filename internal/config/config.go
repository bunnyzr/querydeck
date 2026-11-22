// Package config loads and validates runtime configuration.
package config

import (
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config is the fully resolved runtime configuration. Values generally come
// from environment variables; a small number can be overridden by flags.
type Config struct {
	Version          string
	Addr             string
	DataDir          string
	DBPath           string
	SecretKey        string
	SecureCookies    string // auto | true | false
	TrustProxy       bool
	QueryTimeout     time.Duration
	MaxRows          int
	SessionTTL       time.Duration
	HistoryRetention time.Duration
	LogLevel         slog.Level
	ShowVersion      bool
}

const (
	defaultAddr             = "127.0.0.1:8080"
	defaultDataDir          = "./data"
	defaultQueryTimeout     = 60 * time.Second
	defaultMaxRows          = 2000
	defaultSessionTTL       = 30 * 24 * time.Hour
	defaultHistoryRetention = 90 * 24 * time.Hour
)

// Load parses flags and environment variables, validates them, and makes sure
// the data directory exists.
func Load(version string) (*Config, error) {
	cfg := &Config{Version: version}

	fs := flag.NewFlagSet("querydeck", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&cfg.Addr, "addr", envString("QUERYDECK_ADDR", defaultAddr), "HTTP listen address")
	fs.StringVar(&cfg.DataDir, "data-dir", envString("QUERYDECK_DATA_DIR", defaultDataDir), "directory for the platform database and encryption key")
	fs.StringVar(&cfg.DBPath, "db", envString("QUERYDECK_DB_PATH", ""), "SQLite database path (defaults to <data-dir>/querydeck.db)")
	fs.BoolVar(&cfg.ShowVersion, "version", false, "print version and exit")
	fs.Usage = func() {
		_, _ = fmt.Fprintln(fs.Output(), "QueryDeck is a web-based multi-database IDE.")
		_, _ = fmt.Fprintln(fs.Output(), "")
		_, _ = fmt.Fprintln(fs.Output(), "Usage: querydeck [flags]")
		_, _ = fmt.Fprintln(fs.Output(), "")
		fs.PrintDefaults()
		_, _ = fmt.Fprintln(fs.Output(), "")
		_, _ = fmt.Fprintln(fs.Output(), "Environment:")
		_, _ = fmt.Fprintln(fs.Output(), "  QUERYDECK_ADDR, QUERYDECK_DATA_DIR, QUERYDECK_DB_PATH,")
		_, _ = fmt.Fprintln(fs.Output(), "  QUERYDECK_SECRET_KEY, QUERYDECK_SECURE_COOKIES, QUERYDECK_TRUST_PROXY,")
		_, _ = fmt.Fprintln(fs.Output(), "  QUERYDECK_QUERY_TIMEOUT, QUERYDECK_MAX_ROWS, QUERYDECK_SESSION_TTL,")
		_, _ = fmt.Fprintln(fs.Output(), "  QUERYDECK_HISTORY_RETENTION_DAYS, QUERYDECK_LOG_LEVEL")
	}

	if err := fs.Parse(os.Args[1:]); err != nil {
		return nil, err
	}

	if cfg.ShowVersion {
		return cfg, nil
	}

	if fs.NArg() > 0 {
		return nil, fmt.Errorf("unexpected arguments: %s", strings.Join(fs.Args(), " "))
	}

	cfg.SecretKey = os.Getenv("QUERYDECK_SECRET_KEY")
	cfg.SecureCookies = strings.ToLower(envString("QUERYDECK_SECURE_COOKIES", "auto"))
	cfg.TrustProxy = envBool("QUERYDECK_TRUST_PROXY", false)

	var err error
	if cfg.QueryTimeout, err = envDuration("QUERYDECK_QUERY_TIMEOUT", defaultQueryTimeout); err != nil {
		return nil, err
	}

	if cfg.SessionTTL, err = envDuration("QUERYDECK_SESSION_TTL", defaultSessionTTL); err != nil {
		return nil, err
	}

	if cfg.MaxRows, err = envInt("QUERYDECK_MAX_ROWS", defaultMaxRows); err != nil {
		return nil, err
	}

	days, err := envInt("QUERYDECK_HISTORY_RETENTION_DAYS", int(defaultHistoryRetention/(24*time.Hour)))
	if err != nil {
		return nil, err
	}

	cfg.HistoryRetention = time.Duration(days) * 24 * time.Hour

	levelText := envString("QUERYDECK_LOG_LEVEL", "info")
	if err := cfg.LogLevel.UnmarshalText([]byte(levelText)); err != nil {
		return nil, fmt.Errorf("QUERYDECK_LOG_LEVEL: %w", err)
	}

	if err := cfg.validate(); err != nil {
		return nil, err
	}

	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create data directory: %w", err)
	}

	if cfg.DBPath == "" {
		cfg.DBPath = filepath.Join(cfg.DataDir, "querydeck.db")
	}

	if cfg.DBPath, err = filepath.Abs(cfg.DBPath); err != nil {
		return nil, fmt.Errorf("resolve database path: %w", err)
	}

	if err := os.MkdirAll(filepath.Dir(cfg.DBPath), 0o700); err != nil {
		return nil, fmt.Errorf("create database directory: %w", err)
	}

	return cfg, nil
}

func (c *Config) validate() error {
	if strings.TrimSpace(c.Addr) == "" {
		return errors.New("listen address cannot be empty")
	}

	switch c.SecureCookies {
	case "auto", "true", "false":
	default:
		return errors.New("QUERYDECK_SECURE_COOKIES must be auto, true, or false")
	}

	if c.QueryTimeout <= 0 || c.QueryTimeout > time.Hour {
		return errors.New("QUERYDECK_QUERY_TIMEOUT must be between 1s and 1h")
	}

	if c.MaxRows < 10 || c.MaxRows > 100000 {
		return errors.New("QUERYDECK_MAX_ROWS must be between 10 and 100000")
	}

	if c.SessionTTL < time.Hour || c.SessionTTL > 365*24*time.Hour {
		return errors.New("QUERYDECK_SESSION_TTL must be between 1h and 8760h")
	}

	if c.HistoryRetention < 0 {
		return errors.New("history retention cannot be negative")
	}

	return nil
}

// ResolveSecureCookies decides whether the session cookie should carry the
// Secure flag for this request. "auto" follows TLS termination, optionally
// trusting X-Forwarded-Proto when the proxy is trusted.
func (c *Config) ResolveSecureCookies(tls bool, forwardedProto string) bool {
	switch c.SecureCookies {
	case "true":
		return true
	case "false":
		return false
	default:
		if tls {
			return true
		}

		return c.TrustProxy && strings.EqualFold(forwardedProto, "https")
	}
}

func envString(key, fallback string) string {
	if value, ok := os.LookupEnv(key); ok && strings.TrimSpace(value) != "" {
		return value
	}

	return fallback
}

func envBool(key string, fallback bool) bool {
	value, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(value) == "" {
		return fallback
	}

	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return fallback
	}

	return parsed
}

func envInt(key string, fallback int) (int, error) {
	value, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(value) == "" {
		return fallback, nil
	}

	parsed, err := strconv.Atoi(value)
	if err != nil {
		return 0, fmt.Errorf("%s must be an integer: %w", key, err)
	}

	return parsed, nil
}

func envDuration(key string, fallback time.Duration) (time.Duration, error) {
	value, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(value) == "" {
		return fallback, nil
	}

	parsed, err := time.ParseDuration(value)
	if err != nil {
		return 0, fmt.Errorf("%s must be a duration such as 60s or 720h: %w", key, err)
	}

	return parsed, nil
}
