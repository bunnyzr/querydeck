// Command querydeck starts the QueryDeck server.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"syscall"
	"time"

	"github.com/bunnyzr/querydeck/internal/api"
	"github.com/bunnyzr/querydeck/internal/config"
	"github.com/bunnyzr/querydeck/internal/drivers"
	"github.com/bunnyzr/querydeck/internal/logging"
	"github.com/bunnyzr/querydeck/internal/secretbox"
	"github.com/bunnyzr/querydeck/internal/store"
)

// version is stamped through -ldflags for release and container builds. When
// the binary is built from a tagged module, the embedded build info supplies
// the version instead.
var version = "dev"

func init() {
	if version != "dev" {
		return
	}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return
	}
	v := strings.TrimPrefix(info.Main.Version, "v")
	if v == "" || v == "(devel)" || strings.Contains(v, "+dirty") {
		return
	}
	version = v
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "querydeck:", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load(version)
	if err != nil {
		return err
	}

	if cfg.ShowVersion {
		fmt.Println("querydeck", version)
		return nil
	}

	logger, err := logging.New(os.Stderr, cfg.LogLevel, cfg.LogFormat)
	if err != nil {
		return err
	}
	slog.SetDefault(logger)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	st, err := store.Open(ctx, cfg.DBPath)
	if err != nil {
		return err
	}
	defer func() { _ = st.Close() }()

	key, keySource, err := secretbox.LoadKey(cfg.DataDir, cfg.SecretKey)
	if err != nil {
		return err
	}

	box, err := secretbox.New(key)
	if err != nil {
		return err
	}

	manager := drivers.NewManager()
	defer manager.Close()

	server := api.New(cfg, st, manager, box, logger)
	server.StartJanitor(ctx)

	httpServer := &http.Server{
		Addr:              cfg.Addr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       2 * time.Minute,
		// A query may run for QUERYDECK_QUERY_TIMEOUT (up to one hour); the
		// response must be allowed to outlive that timeout, while slow clients
		// keep the previous five-minute allowance.
		WriteTimeout: max(5*time.Minute, cfg.QueryTimeout+30*time.Second),
		IdleTimeout:  2 * time.Minute,
		ErrorLog:     slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}

	listener, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", cfg.Addr, err)
	}

	logger.Info("QueryDeck started",
		"version", version,
		"address", listener.Addr().String(),
		"data_dir", cfg.DataDir,
		"database", cfg.DBPath,
		"config_file", cfg.ConfigFile,
		"log_format", cfg.LogFormat,
		"key_source", keySource,
	)

	serveErr := make(chan error, 1)
	go func() {
		serveErr <- httpServer.Serve(listener)
	}()

	select {
	case <-ctx.Done():
		logger.Info("shutting down")
	case err := <-serveErr:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("serve: %w", err)
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		logger.Warn("graceful shutdown failed", "error", err)
		_ = httpServer.Close()
	}

	return nil
}
