package logging

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"
)

func TestContextFieldsAreAttachedToLogs(t *testing.T) {
	var output bytes.Buffer
	logger, err := New(&output, slog.LevelInfo, "json")
	if err != nil {
		t.Fatal(err)
	}

	ctx := WithRequest(context.Background(),
		slog.String("request_id", "req-1"),
		slog.String("method", "GET"),
	)
	Add(ctx, slog.String("user_id", "user-1"))

	logger.InfoContext(ctx, "request")
	logger.Info("startup")

	lines := strings.Split(strings.TrimSpace(output.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 lines, got %d: %q", len(lines), output.String())
	}
	if !strings.Contains(lines[0], `"request_id":"req-1"`) ||
		!strings.Contains(lines[0], `"user_id":"user-1"`) {
		t.Fatalf("request fields missing: %s", lines[0])
	}
	if strings.Contains(lines[1], "request_id") {
		t.Fatalf("context fields leaked into a background log: %s", lines[1])
	}
	if got := RequestID(ctx); got != "req-1" {
		t.Fatalf("RequestID() = %q, want req-1", got)
	}
}

func TestNewRejectsUnknownFormat(t *testing.T) {
	if _, err := New(&bytes.Buffer{}, slog.LevelInfo, "xml"); err == nil {
		t.Fatal("expected an unknown format to be rejected")
	}
}
