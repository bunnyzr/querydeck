// Package config loads runtime configuration from a TOML file, environment
// overrides, and command-line flags.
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

	"github.com/BurntSushi/toml"
)

// Config is the fully resolved runtime configuration.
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
	LogFormat        string
	ConfigFile       string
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

const systemConfigPath = "/etc/querydeck/config.toml"

// fileConfig is the on-disk shape. Pointer fields distinguish "absent" from
// zero values, so a file can intentionally set false or zero.
type fileConfig struct {
	Server struct {
		Addr          *string `toml:"addr"`
		TrustProxy    *bool   `toml:"trust_proxy"`
		SecureCookies *string `toml:"secure_cookies"`
	} `toml:"server"`
	Storage struct {
		DataDir *string `toml:"data_dir"`
		DBPath  *string `toml:"db_path"`
	} `toml:"storage"`
	Query struct {
		Timeout *string `toml:"timeout"`
		MaxRows *int    `toml:"max_rows"`
	} `toml:"query"`
	Session struct {
		TTL *string `toml:"ttl"`
	} `toml:"session"`
	History struct {
		RetentionDays *int `toml:"retention_days"`
	} `toml:"history"`
	Log struct {
		Level  *string `toml:"level"`
		Format *string `toml:"format"`
	} `toml:"log"`
}

// Load resolves the configuration, validates it, and makes sure the data
// directory exists.
func Load(version string) (*Config, error) {
	cfg := &Config{
		Version:          version,
		Addr:             defaultAddr,
		DataDir:          defaultDataDir,
		SecureCookies:    "auto",
		QueryTimeout:     defaultQueryTimeout,
		MaxRows:          defaultMaxRows,
		SessionTTL:       defaultSessionTTL,
		HistoryRetention: defaultHistoryRetention,
		LogLevel:         slog.LevelInfo,
		LogFormat:        "json",
	}

	var (
		configPath  string
		addr        string
		dataDir     string
		dbPath      string
		showVersion bool
	)

	fs := flag.NewFlagSet("querydeck", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&configPath, "config", "", "path to config.toml")
	fs.StringVar(&addr, "addr", "", "HTTP listen address")
	fs.StringVar(&dataDir, "data-dir", "", "directory for the platform database and encryption key")
	fs.StringVar(&dbPath, "db", "", "SQLite database path (defaults to <data-dir>/querydeck.db)")
	fs.BoolVar(&showVersion, "version", false, "print version and exit")
	fs.Usage = func() {
		_, _ = fmt.Fprintln(fs.Output(), "QueryDeck is a web-based multi-database IDE.")
		_, _ = fmt.Fprintln(fs.Output(), "")
		_, _ = fmt.Fprintln(fs.Output(), "Usage: querydeck [flags]")
		_, _ = fmt.Fprintln(fs.Output(), "")
		fs.PrintDefaults()
		_, _ = fmt.Fprintln(fs.Output(), "")
		_, _ = fmt.Fprintln(fs.Output(), "Configuration precedence: defaults, config.toml, environment, flags.")
	}

	if err := fs.Parse(os.Args[1:]); err != nil {
		return nil, err
	}
	if fs.NArg() > 0 {
		return nil, fmt.Errorf("unexpected arguments: %s", strings.Join(fs.Args(), " "))
	}
	if showVersion {
		cfg.ShowVersion = true
		return cfg, nil
	}

	explicitPath := configPath
	if explicitPath == "" {
		explicitPath = strings.TrimSpace(os.Getenv("QUERYDECK_CONFIG"))
	}

	path, err := resolveConfigPath(explicitPath)
	if err != nil {
		return nil, err
	}
	if path != "" {
		if err := applyFile(cfg, path); err != nil {
			return nil, err
		}
		cfg.ConfigFile = path
	}

	if err := applyEnvironment(cfg); err != nil {
		return nil, err
	}

	setFlags := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { setFlags[f.Name] = true })
	if setFlags["addr"] {
		cfg.Addr = addr
	}
	if setFlags["data-dir"] {
		cfg.DataDir = dataDir
	}
	if setFlags["db"] {
		cfg.DBPath = dbPath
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

func resolveConfigPath(explicit string) (string, error) {
	if explicit != "" {
		if _, err := os.Stat(explicit); err != nil {
			return "", fmt.Errorf("config file %s: %w", explicit, err)
		}
		return explicit, nil
	}

	// Prefer the system path when installed; fall back to a project-local file
	// for development.
	for _, candidate := range []string{systemConfigPath, "querydeck.toml"} {
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	return "", nil
}

func applyFile(cfg *Config, path string) error {
	var file fileConfig
	meta, err := toml.DecodeFile(path, &file)
	if err != nil {
		return fmt.Errorf("read config %s: %w", path, err)
	}
	if undecoded := meta.Undecoded(); len(undecoded) > 0 {
		keys := make([]string, len(undecoded))
		for index, key := range undecoded {
			keys[index] = key.String()
		}
		return fmt.Errorf("config %s: unknown keys: %s", path, strings.Join(keys, ", "))
	}

	if file.Server.Addr != nil {
		cfg.Addr = *file.Server.Addr
	}
	if file.Server.TrustProxy != nil {
		cfg.TrustProxy = *file.Server.TrustProxy
	}
	if file.Server.SecureCookies != nil {
		cfg.SecureCookies = strings.ToLower(*file.Server.SecureCookies)
	}
	if file.Storage.DataDir != nil {
		cfg.DataDir = *file.Storage.DataDir
	}
	if file.Storage.DBPath != nil {
		cfg.DBPath = *file.Storage.DBPath
	}
	if file.Query.MaxRows != nil {
		cfg.MaxRows = *file.Query.MaxRows
	}
	if file.Query.Timeout != nil {
		value, err := time.ParseDuration(*file.Query.Timeout)
		if err != nil {
			return fmt.Errorf("config %s: query.timeout: %w", path, err)
		}
		cfg.QueryTimeout = value
	}
	if file.Session.TTL != nil {
		value, err := time.ParseDuration(*file.Session.TTL)
		if err != nil {
			return fmt.Errorf("config %s: session.ttl: %w", path, err)
		}
		cfg.SessionTTL = value
	}
	if file.History.RetentionDays != nil {
		cfg.HistoryRetention = time.Duration(*file.History.RetentionDays) * 24 * time.Hour
	}
	if file.Log.Level != nil {
		if err := cfg.LogLevel.UnmarshalText([]byte(*file.Log.Level)); err != nil {
			return fmt.Errorf("config %s: log.level: %w", path, err)
		}
	}
	if file.Log.Format != nil {
		cfg.LogFormat = strings.ToLower(*file.Log.Format)
	}

	return nil
}

func applyEnvironment(cfg *Config) error {
	cfg.SecretKey = os.Getenv("QUERYDECK_SECRET_KEY")

	if value := envString("QUERYDECK_ADDR", ""); value != "" {
		cfg.Addr = value
	}
	if value := envString("QUERYDECK_DATA_DIR", ""); value != "" {
		cfg.DataDir = value
	}
	if value := envString("QUERYDECK_DB_PATH", ""); value != "" {
		cfg.DBPath = value
	}
	if value := envString("QUERYDECK_SECURE_COOKIES", ""); value != "" {
		cfg.SecureCookies = strings.ToLower(value)
	}
	if value := envString("QUERYDECK_TRUST_PROXY", ""); value != "" {
		parsed, err := strconv.ParseBool(value)
		if err != nil {
			return fmt.Errorf("QUERYDECK_TRUST_PROXY must be a boolean: %w", err)
		}
		cfg.TrustProxy = parsed
	}
	if value := envString("QUERYDECK_QUERY_TIMEOUT", ""); value != "" {
		parsed, err := time.ParseDuration(value)
		if err != nil {
			return fmt.Errorf("QUERYDECK_QUERY_TIMEOUT must be a duration such as 60s or 720h: %w", err)
		}
		cfg.QueryTimeout = parsed
	}
	if value := envString("QUERYDECK_MAX_ROWS", ""); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil {
			return fmt.Errorf("QUERYDECK_MAX_ROWS must be an integer: %w", err)
		}
		cfg.MaxRows = parsed
	}
	if value := envString("QUERYDECK_SESSION_TTL", ""); value != "" {
		parsed, err := time.ParseDuration(value)
		if err != nil {
			return fmt.Errorf("QUERYDECK_SESSION_TTL must be a duration such as 720h: %w", err)
		}
		cfg.SessionTTL = parsed
	}
	if value := envString("QUERYDECK_HISTORY_RETENTION_DAYS", ""); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil {
			return fmt.Errorf("QUERYDECK_HISTORY_RETENTION_DAYS must be an integer: %w", err)
		}
		cfg.HistoryRetention = time.Duration(parsed) * 24 * time.Hour
	}
	if value := envString("QUERYDECK_LOG_LEVEL", ""); value != "" {
		if err := cfg.LogLevel.UnmarshalText([]byte(value)); err != nil {
			return fmt.Errorf("QUERYDECK_LOG_LEVEL: %w", err)
		}
	}
	if value := envString("QUERYDECK_LOG_FORMAT", ""); value != "" {
		cfg.LogFormat = strings.ToLower(value)
	}

	return nil
}

func (c *Config) validate() error {
	if strings.TrimSpace(c.Addr) == "" {
		return errors.New("server.addr cannot be empty")
	}

	switch c.SecureCookies {
	case "auto", "true", "false":
	default:
		return errors.New("server.secure_cookies must be auto, true, or false")
	}

	if c.QueryTimeout <= 0 || c.QueryTimeout > time.Hour {
		return errors.New("query.timeout must be between 1s and 1h")
	}

	if c.MaxRows < 10 || c.MaxRows > 100000 {
		return errors.New("query.max_rows must be between 10 and 100000")
	}

	if c.SessionTTL < time.Hour || c.SessionTTL > 365*24*time.Hour {
		return errors.New("session.ttl must be between 1h and 8760h")
	}

	if c.HistoryRetention < 0 {
		return errors.New("history.retention_days cannot be negative")
	}

	switch c.LogFormat {
	case "json", "text":
	default:
		return errors.New("log.format must be json or text")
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
