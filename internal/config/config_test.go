package config

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func withArgs(t *testing.T, args ...string) {
	t.Helper()
	original := os.Args
	os.Args = append([]string{"querydeck"}, args...)
	t.Cleanup(func() { os.Args = original })
}

func clearEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{
		"QUERYDECK_CONFIG", "QUERYDECK_ADDR", "QUERYDECK_DATA_DIR", "QUERYDECK_DB_PATH",
		"QUERYDECK_SECURE_COOKIES", "QUERYDECK_TRUST_PROXY", "QUERYDECK_QUERY_TIMEOUT",
		"QUERYDECK_MAX_ROWS", "QUERYDECK_SESSION_TTL", "QUERYDECK_HISTORY_RETENTION_DAYS",
		"QUERYDECK_LOG_LEVEL", "QUERYDECK_LOG_FORMAT", "QUERYDECK_SECRET_KEY",
	} {
		t.Setenv(key, "")
	}
}

func TestLoadReadsConfigFile(t *testing.T) {
	clearEnv(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	contents := `
[server]
addr = "0.0.0.0:9090"
trust_proxy = true
secure_cookies = "true"

[storage]
data_dir = "` + filepath.Join(dir, "data") + `"

[query]
timeout = "2m"
max_rows = 123

[session]
ttl = "24h"

[history]
retention_days = 0

[log]
level = "debug"
format = "text"
`
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}

	withArgs(t, "--config", path)
	cfg, err := Load("test")
	if err != nil {
		t.Fatal(err)
	}

	if cfg.ConfigFile != path {
		t.Fatalf("ConfigFile = %q, want %q", cfg.ConfigFile, path)
	}
	if cfg.Addr != "0.0.0.0:9090" || !cfg.TrustProxy || cfg.SecureCookies != "true" {
		t.Fatalf("server config not applied: %+v", cfg)
	}
	if cfg.QueryTimeout != 2*time.Minute || cfg.MaxRows != 123 {
		t.Fatalf("query config not applied: %+v", cfg)
	}
	if cfg.SessionTTL != 24*time.Hour || cfg.HistoryRetention != 0 {
		t.Fatalf("session/history config not applied: %+v", cfg)
	}
	if cfg.LogLevel != slog.LevelDebug || cfg.LogFormat != "text" {
		t.Fatalf("log config not applied: %+v", cfg)
	}
	if _, err := os.Stat(cfg.DataDir); err != nil {
		t.Fatalf("data directory was not created: %v", err)
	}
}

func TestEnvironmentAndFlagsOverrideFile(t *testing.T) {
	clearEnv(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	if err := os.WriteFile(path, []byte(`
[server]
addr = "127.0.0.1:1111"

[storage]
data_dir = "`+filepath.Join(dir, "from-file")+`"
`), 0o644); err != nil {
		t.Fatal(err)
	}

	t.Setenv("QUERYDECK_ADDR", "127.0.0.1:2222")
	t.Setenv("QUERYDECK_MAX_ROWS", "321")
	withArgs(t, "--config", path, "--addr", "127.0.0.1:3333")
	cfg, err := Load("test")
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Addr != "127.0.0.1:3333" {
		t.Fatalf("flag did not win: %q", cfg.Addr)
	}
	if cfg.MaxRows != 321 {
		t.Fatalf("environment did not override the file: %d", cfg.MaxRows)
	}
	if !strings.HasSuffix(filepath.ToSlash(cfg.DataDir), "/from-file") {
		t.Fatalf("file data dir not applied: %q", cfg.DataDir)
	}
}

func TestUnknownConfigKeyIsRejected(t *testing.T) {
	clearEnv(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	if err := os.WriteFile(path, []byte("[server]\naddr = \"127.0.0.1:8080\"\nnope = true\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	withArgs(t, "--config", path)
	if _, err := Load("test"); err == nil || !strings.Contains(err.Error(), "unknown keys") {
		t.Fatalf("expected an unknown-key error, got %v", err)
	}
}

func TestMissingExplicitConfigFails(t *testing.T) {
	clearEnv(t)
	withArgs(t, "--config", filepath.Join(t.TempDir(), "missing.toml"))
	if _, err := Load("test"); err == nil {
		t.Fatal("expected a missing config file to fail")
	}
}

func TestInvalidDurationInFileFails(t *testing.T) {
	clearEnv(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	if err := os.WriteFile(path, []byte("[query]\ntimeout = \"soon\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	withArgs(t, "--config", path)
	if _, err := Load("test"); err == nil {
		t.Fatal("expected an invalid duration to fail")
	}
}
