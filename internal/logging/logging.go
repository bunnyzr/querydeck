// Package logging configures structured application logs.
//
// Logs are written as JSON by default so a supervisor (journald, Docker, or a
// collector) can index fields without parsing prose. A text format is available
// for local development. Request-scoped fields live in the context: middleware
// attaches the request id and HTTP metadata, authentication adds the user, and
// every log line emitted with a *Context method carries those fields.
package logging

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"time"
)

type contextKey struct{}

type requestFields struct {
	mu    sync.Mutex
	attrs []slog.Attr
}

// New returns a logger writing to w. Format is "json" (default) or "text".
func New(w io.Writer, level slog.Level, format string) (*slog.Logger, error) {
	options := &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(groups []string, attr slog.Attr) slog.Attr {
			if len(groups) == 0 && attr.Key == slog.TimeKey {
				if value, ok := attr.Value.Any().(time.Time); ok {
					return slog.String(slog.TimeKey, value.Format("2006-01-02 15:04:05"))
				}
			}
			return attr
		},
	}

	var handler slog.Handler
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "", "json":
		handler = slog.NewJSONHandler(w, options)
	case "text":
		handler = slog.NewTextHandler(w, options)
	default:
		return nil, fmt.Errorf("log format must be json or text")
	}

	return slog.New(&contextHandler{next: handler}), nil
}

// WithRequest attaches the fields shared by every log line of one request.
func WithRequest(ctx context.Context, attrs ...slog.Attr) context.Context {
	return context.WithValue(ctx, contextKey{}, &requestFields{attrs: attrs})
}

// Add appends fields to the request-scoped logger. Call it at most once per
// field; later log lines merge all attached fields.
func Add(ctx context.Context, attrs ...slog.Attr) {
	fields, ok := ctx.Value(contextKey{}).(*requestFields)
	if !ok {
		return
	}

	fields.mu.Lock()
	fields.attrs = append(fields.attrs, attrs...)
	fields.mu.Unlock()
}

// RequestID returns the request id attached to ctx, if any.
func RequestID(ctx context.Context) string {
	fields, ok := ctx.Value(contextKey{}).(*requestFields)
	if !ok {
		return ""
	}

	fields.mu.Lock()
	defer fields.mu.Unlock()

	for _, attr := range fields.attrs {
		if attr.Key == "request_id" {
			return attr.Value.String()
		}
	}
	return ""
}

type contextHandler struct {
	next slog.Handler
}

func (h *contextHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return h.next.Enabled(ctx, level)
}

func (h *contextHandler) Handle(ctx context.Context, record slog.Record) error {
	if fields, ok := ctx.Value(contextKey{}).(*requestFields); ok {
		fields.mu.Lock()
		for _, attr := range fields.attrs {
			if !recordHasAttr(record, attr.Key) {
				record.AddAttrs(attr)
			}
		}
		fields.mu.Unlock()
	}

	return h.next.Handle(ctx, record)
}

func (h *contextHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return &contextHandler{next: h.next.WithAttrs(attrs)}
}

func (h *contextHandler) WithGroup(name string) slog.Handler {
	return &contextHandler{next: h.next.WithGroup(name)}
}

func recordHasAttr(record slog.Record, key string) bool {
	found := false
	record.Attrs(func(attr slog.Attr) bool {
		if attr.Key == key {
			found = true
			return false
		}
		return true
	})
	return found
}
