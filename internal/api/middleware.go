package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/bunnyzr/querydeck/internal/auth"
	"github.com/bunnyzr/querydeck/internal/logging"
	"github.com/bunnyzr/querydeck/internal/store"
)

type contextKey int

const (
	userContextKey contextKey = iota
	sessionContextKey
)

const sessionCookieName = "qd_session"

func requestUser(r *http.Request) *store.User {
	value, _ := r.Context().Value(userContextKey).(*store.User)
	return value
}

func requestSession(r *http.Request) *store.Session {
	value, _ := r.Context().Value(sessionContextKey).(*store.Session)
	return value
}

func (s *Server) authed(next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, session, ok := s.resolveSession(w, r)
		if !ok {
			return
		}

		ctx := context.WithValue(r.Context(), userContextKey, user)
		ctx = context.WithValue(ctx, sessionContextKey, session)
		logging.Add(ctx,
			slog.String("user_id", user.ID),
			slog.String("username", user.Username),
		)
		next(w, r.WithContext(ctx))
	})
}

func (s *Server) admin(next http.HandlerFunc) http.Handler {
	return s.authed(func(w http.ResponseWriter, r *http.Request) {
		user := requestUser(r)
		if user.Role != store.RoleAdmin {
			writeError(w, http.StatusForbidden, "forbidden", "Administrator access is required.")
			return
		}
		next(w, r)
	})
}

func (s *Server) resolveSession(w http.ResponseWriter, r *http.Request) (*store.User, *store.Session, bool) {
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil || cookie.Value == "" {
		writeError(w, http.StatusUnauthorized, "unauthenticated", "Sign in to continue.")
		return nil, nil, false
	}

	tokenHash := auth.HashToken(cookie.Value)
	session, user, err := s.store.LookupSession(r.Context(), tokenHash)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.clearSessionCookie(w, r)
			writeError(w, http.StatusUnauthorized, "unauthenticated", "Your session has expired. Sign in again.")
			return nil, nil, false
		}

		s.logger.ErrorContext(r.Context(), "session lookup failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not verify your session.")
		return nil, nil, false
	}

	if !user.Active {
		_ = s.store.DeleteSession(r.Context(), tokenHash)
		s.clearSessionCookie(w, r)
		writeError(w, http.StatusUnauthorized, "account_disabled", "This account has been disabled.")
		return nil, nil, false
	}

	if time.Since(session.LastSeenAt) > 5*time.Minute {
		go func(tokenHash string) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if err := s.store.TouchSession(ctx, tokenHash, time.Now()); err != nil {
				s.logger.Debug("touch session failed", "error", err)
			}
		}(tokenHash)
	}

	return user, session, true
}

func (s *Server) setSessionCookie(w http.ResponseWriter, r *http.Request, token string, expires time.Time, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    token,
		Path:     "/",
		Expires:  expires,
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   s.cfg.ResolveSecureCookies(r.TLS != nil, r.Header.Get("X-Forwarded-Proto")),
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(0, 0),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.cfg.ResolveSecureCookies(r.TLS != nil, r.Header.Get("X-Forwarded-Proto")),
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) middleware(next http.Handler) http.Handler {
	return s.requestLogger(
		s.recoverer(
			s.securityHeaders(
				s.csrfProtection(next),
			),
		),
	)
}

func (s *Server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := w.Header()
		header.Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		header.Set("X-Content-Type-Options", "nosniff")
		header.Set("X-Frame-Options", "DENY")
		header.Set("Referrer-Policy", "no-referrer")
		header.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				s.logger.ErrorContext(r.Context(), "panic serving request",
					"method", r.Method,
					"path", r.URL.Path,
					"panic", recovered,
					"stack", string(debug.Stack()),
				)
				writeError(w, http.StatusInternalServerError, "internal_error", "Something went wrong.")
			}
		}()

		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	bytes  int64
}

func (r *statusRecorder) WriteHeader(status int) {
	if r.status == 0 {
		r.status = status
	}
	r.ResponseWriter.WriteHeader(status)
}

func (r *statusRecorder) Write(payload []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	written, err := r.ResponseWriter.Write(payload)
	r.bytes += int64(written)
	return written, err
}

func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

const requestIDHeader = "X-Request-ID"

func (s *Server) requestLogger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		requestID := resolveRequestID(r)
		w.Header().Set(requestIDHeader, requestID)

		ctx := logging.WithRequest(r.Context(),
			slog.String("request_id", requestID),
			slog.String("method", r.Method),
			slog.String("path", r.URL.Path),
			slog.String("remote_ip", s.clientIP(r)),
			slog.String("user_agent", truncateUTF8(r.UserAgent(), 256)),
		)
		r = r.WithContext(ctx)

		recorder := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(recorder, r)

		status := recorder.status
		if status == 0 {
			status = http.StatusOK
		}

		attributes := []any{
			"status", status,
			"duration_ms", time.Since(started).Milliseconds(),
			"response_bytes", recorder.bytes,
		}
		if r.Pattern != "" {
			attributes = append(attributes, "route", r.Pattern)
		}
		if status >= http.StatusInternalServerError {
			attributes = append(attributes, "pv_lost", true)
		}

		message := "request"
		level := slog.LevelInfo
		if isStaticRequest(r.URL.Path) {
			message = "static request"
			level = slog.LevelDebug
		}

		s.logger.Log(r.Context(), level, message, attributes...)
	})
}

func resolveRequestID(r *http.Request) string {
	if inbound := strings.TrimSpace(r.Header.Get(requestIDHeader)); validRequestID(inbound) {
		return inbound
	}
	return newRequestID()
}

func validRequestID(value string) bool {
	if len(value) < 8 || len(value) > 128 {
		return false
	}
	for _, char := range value {
		switch {
		case char >= 'a' && char <= 'z':
		case char >= 'A' && char <= 'Z':
		case char >= '0' && char <= '9':
		case char == '-', char == '_', char == '.':
		default:
			return false
		}
	}
	return true
}

func isStaticRequest(path string) bool {
	return path == "/healthz" || path == "/favicon.svg" ||
		strings.HasPrefix(path, "/assets/") || strings.HasPrefix(path, "/theme-init.js")
}

func (s *Server) csrfProtection(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}

		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			next.ServeHTTP(w, r)
			return
		}

		if r.Header.Get("X-QueryDeck-Client") != "web" {
			writeError(w, http.StatusForbidden, "csrf_check_failed", "Missing client header.")
			return
		}

		if origin := r.Header.Get("Origin"); origin != "" {
			parsed, err := url.Parse(origin)
			if err != nil || !strings.EqualFold(parsed.Host, s.expectedHost(r)) {
				writeError(w, http.StatusForbidden, "csrf_check_failed", "Cross-origin requests are not allowed.")
				return
			}
		}

		next.ServeHTTP(w, r)
	})
}

func (s *Server) expectedHost(r *http.Request) string {
	if s.cfg.TrustProxy {
		if forwarded := r.Header.Get("X-Forwarded-Host"); forwarded != "" {
			return strings.TrimSpace(strings.Split(forwarded, ",")[0])
		}
	}

	return r.Host
}

func (s *Server) clientIP(r *http.Request) string {
	if s.cfg.TrustProxy {
		if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
			first := strings.TrimSpace(strings.Split(forwarded, ",")[0])
			if net.ParseIP(first) != nil {
				return first
			}
		}

		if realIP := strings.TrimSpace(r.Header.Get("X-Real-IP")); net.ParseIP(realIP) != nil {
			return realIP
		}
	}

	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}

	return host
}

func newRequestID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "unknown"
	}
	return hex.EncodeToString(buf)
}

// rateLimiter is a small fixed-window limiter used for login attempts. New
// keys are refused once the map is full, so an unauthenticated caller cannot
// grow it without bound by rotating usernames or addresses.
type rateLimiter struct {
	mu        sync.Mutex
	window    time.Duration
	max       int
	maxKeys   int
	entries   map[string]*rateEntry
	lastPrune time.Time
}

const rateLimiterMaxKeys = 8192

type rateEntry struct {
	count   int
	resetAt time.Time
}

func newRateLimiter(window time.Duration, max int) *rateLimiter {
	return &rateLimiter{
		window:  window,
		max:     max,
		maxKeys: rateLimiterMaxKeys,
		entries: map[string]*rateEntry{},
	}
}

func (l *rateLimiter) take(key string) bool {
	now := time.Now()

	l.mu.Lock()
	defer l.mu.Unlock()

	entry, ok := l.entries[key]
	if !ok || now.After(entry.resetAt) {
		if !ok && len(l.entries) >= l.maxKeys {
			// Prune at most once per minute; an attacker cannot force a full
			// scan on every request.
			if now.Sub(l.lastPrune) >= time.Minute {
				l.pruneLocked(now)
				l.lastPrune = now
			}
			if len(l.entries) >= l.maxKeys {
				return false
			}
		}

		l.entries[key] = &rateEntry{count: 1, resetAt: now.Add(l.window)}
		return l.max >= 1
	}

	entry.count++
	return entry.count <= l.max
}

func (l *rateLimiter) reset(key string) {
	l.mu.Lock()
	delete(l.entries, key)
	l.mu.Unlock()
}

// blocked reports whether a key is already over its limit without consuming a
// slot. Login uses it to reject before verifying a password, while only failed
// attempts consume the per-address budget.
func (l *rateLimiter) blocked(key string) bool {
	now := time.Now()

	l.mu.Lock()
	defer l.mu.Unlock()

	entry, ok := l.entries[key]
	if !ok || now.After(entry.resetAt) {
		return false
	}
	return entry.count >= l.max
}

func (l *rateLimiter) pruneLocked(now time.Time) {
	for key, entry := range l.entries {
		if now.After(entry.resetAt) {
			delete(l.entries, key)
		}
	}
}
