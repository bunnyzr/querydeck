// Package api implements the HTTP API, authorization checks, and request handlers.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/bunnyzr/querydeck/internal/auth"
	"github.com/bunnyzr/querydeck/internal/config"
	"github.com/bunnyzr/querydeck/internal/drivers"
	"github.com/bunnyzr/querydeck/internal/logging"
	"github.com/bunnyzr/querydeck/internal/secretbox"
	"github.com/bunnyzr/querydeck/internal/store"
)

// Server owns routing, authentication, and the connection authorization checks.
type Server struct {
	cfg     *config.Config
	store   *store.Store
	manager *drivers.Manager
	box     *secretbox.Box
	logger  *slog.Logger

	mux *http.ServeMux

	dummyHash         string
	loginUserLimiter  *rateLimiter
	loginIPLimiter    *rateLimiter
	registerIPLimiter *rateLimiter
}

func New(cfg *config.Config, st *store.Store, manager *drivers.Manager, box *secretbox.Box, logger *slog.Logger) *Server {
	if logger == nil {
		logger = slog.Default()
	}

	dummyHash, err := auth.HashPassword("querydeck-invalid-password")
	if err != nil {
		dummyHash = ""
	}

	s := &Server{
		cfg:               cfg,
		store:             st,
		manager:           manager,
		box:               box,
		logger:            logger,
		mux:               http.NewServeMux(),
		dummyHash:         dummyHash,
		loginUserLimiter:  newRateLimiter(5*time.Minute, 5),
		loginIPLimiter:    newRateLimiter(5*time.Minute, 30),
		registerIPLimiter: newRateLimiter(time.Hour, 10),
	}

	s.routes()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.middleware(s.mux)
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", s.handleHealth)
	s.mux.HandleFunc("GET /api/v1/meta", s.handleMeta)

	s.mux.HandleFunc("GET /api/v1/setup/status", s.handleSetupStatus)
	s.mux.HandleFunc("POST /api/v1/setup", s.handleSetup)

	s.mux.HandleFunc("POST /api/v1/auth/login", s.handleLogin)
	s.mux.HandleFunc("POST /api/v1/auth/register", s.handleRegister)
	s.mux.HandleFunc("POST /api/v1/auth/logout", s.handleLogout)
	s.mux.Handle("GET /api/v1/auth/me", s.authed(s.handleMe))
	s.mux.Handle("PATCH /api/v1/auth/profile", s.authed(s.handleUpdateProfile))
	s.mux.Handle("POST /api/v1/auth/password", s.authed(s.handleChangePassword))

	s.mux.Handle("GET /api/v1/users", s.admin(s.handleListUsers))
	s.mux.Handle("POST /api/v1/users", s.admin(s.handleCreateUser))
	s.mux.Handle("PATCH /api/v1/users/{id}", s.admin(s.handleUpdateUser))
	s.mux.Handle("DELETE /api/v1/users/{id}", s.admin(s.handleDeleteUser))
	s.mux.Handle("POST /api/v1/users/{id}/password", s.admin(s.handleResetUserPassword))

	s.mux.Handle("GET /api/v1/connections", s.authed(s.handleListConnections))
	s.mux.Handle("POST /api/v1/connections", s.authed(s.handleCreateConnection))
	s.mux.Handle("POST /api/v1/connections/test", s.authed(s.handleTestConnection))
	s.mux.Handle("GET /api/v1/connections/{id}", s.authed(s.handleGetConnection))
	s.mux.Handle("PATCH /api/v1/connections/{id}", s.authed(s.handleUpdateConnection))
	s.mux.Handle("DELETE /api/v1/connections/{id}", s.authed(s.handleDeleteConnection))
	s.mux.Handle("GET /api/v1/connections/{id}/grants", s.admin(s.handleListGrants))
	s.mux.Handle("POST /api/v1/connections/{id}/grants", s.admin(s.handleAddGrant))
	s.mux.Handle("DELETE /api/v1/connections/{id}/grants/{userId}", s.admin(s.handleRemoveGrant))
	s.mux.Handle("GET /api/v1/connections/{id}/schema", s.authed(s.handleSchema))
	s.mux.Handle("GET /api/v1/connections/{id}/catalog", s.authed(s.handleCatalog))
	s.mux.Handle("GET /api/v1/connections/{id}/structure", s.authed(s.handleStructureDetail))
	s.mux.Handle("POST /api/v1/connections/{id}/rows", s.authed(s.handleInsertRow))
	s.mux.Handle("PATCH /api/v1/connections/{id}/rows", s.authed(s.handleUpdateRow))
	s.mux.Handle("DELETE /api/v1/connections/{id}/rows", s.authed(s.handleDeleteRows))
	s.mux.Handle("POST /api/v1/connections/{id}/execute", s.authed(s.handleExecute))
	s.mux.Handle("GET /api/v1/connections/{id}/redis/keys", s.authed(s.handleRedisKeys))
	s.mux.Handle("GET /api/v1/connections/{id}/redis/key", s.authed(s.handleRedisKey))

	s.mux.Handle("GET /api/v1/history", s.authed(s.handleListHistory))
	s.mux.Handle("DELETE /api/v1/history", s.authed(s.handleClearHistory))
	s.mux.Handle("GET /api/v1/audit", s.admin(s.handleListAudit))

	s.mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "API endpoint not found.")
	})
	s.mux.Handle("/", s.staticHandler())
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()

	if err := s.store.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unavailable"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleMeta(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"name":    "QueryDeck",
		"version": s.cfg.Version,
		"sources": drivers.Sources(),
	})
}

// StartJanitor periodically prunes expired sessions and old history and closes
// idle database connections.
func (s *Server) StartJanitor(ctx context.Context) {
	go func() {
		s.runMaintenance(ctx)

		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.runMaintenance(ctx)
			}
		}
	}()
}

func (s *Server) runMaintenance(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()

	if deleted, err := s.store.DeleteExpiredSessions(ctx); err != nil {
		s.logger.Warn("prune sessions failed", "error", err)
	} else if deleted > 0 {
		s.logger.Debug("pruned expired sessions", "count", deleted)
	}

	if s.cfg.HistoryRetention > 0 {
		cutoff := time.Now().Add(-s.cfg.HistoryRetention)
		if deleted, err := s.store.PruneHistory(ctx, cutoff); err != nil {
			s.logger.Warn("prune history failed", "error", err)
		} else if deleted > 0 {
			s.logger.Debug("pruned query history", "count", deleted)
		}
	}

	s.manager.Sweep()
}

func (s *Server) startSession(w http.ResponseWriter, r *http.Request, user *store.User) error {
	token, hash, err := auth.NewSessionToken()
	if err != nil {
		return err
	}

	now := time.Now()
	expires := now.Add(s.cfg.SessionTTL)
	err = s.store.CreateSession(r.Context(), store.Session{
		TokenHash:  hash,
		UserID:     user.ID,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  expires,
		UserAgent:  truncateUTF8(r.UserAgent(), 256),
		IP:         s.clientIP(r),
	})
	if err != nil {
		return err
	}

	s.setSessionCookie(w, r, token, expires, int(s.cfg.SessionTTL.Seconds()))
	return nil
}

func (s *Server) decryptCredentials(secret string) (drivers.Credentials, error) {
	plain, err := s.box.Open(secret)
	if err != nil {
		return drivers.Credentials{}, err
	}

	if len(plain) == 0 {
		return drivers.Credentials{}, nil
	}

	var credentials drivers.Credentials
	if err := json.Unmarshal(plain, &credentials); err != nil {
		return drivers.Credentials{}, fmt.Errorf("invalid stored credentials: %w", err)
	}

	return credentials, nil
}

func (s *Server) encryptCredentials(credentials drivers.Credentials) (string, error) {
	raw, err := json.Marshal(credentials)
	if err != nil {
		return "", err
	}

	return s.box.Seal(raw)
}

func (s *Server) connectionSpec(conn *store.Connection) (drivers.ConnSpec, error) {
	credentials, err := s.decryptCredentials(conn.Secret)
	if err != nil {
		return drivers.ConnSpec{}, err
	}

	options := map[string]any{}
	if conn.Options != "" {
		if err := json.Unmarshal([]byte(conn.Options), &options); err != nil {
			return drivers.ConnSpec{}, fmt.Errorf("invalid stored connection options: %w", err)
		}
	}

	return drivers.ConnSpec{
		Type:        drivers.SourceType(conn.Type),
		Host:        conn.Host,
		Port:        conn.Port,
		Database:    conn.Database,
		Username:    conn.Username,
		Credentials: credentials,
		Options:     options,
	}, nil
}

func (s *Server) authorizeConnection(ctx context.Context, id string, user *store.User, manage bool) (*store.Connection, store.Access, error) {
	conn, err := s.store.GetConnection(ctx, id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, "", newAPIError(http.StatusNotFound, "connection_not_found", "Connection not found.")
		}

		s.logger.ErrorContext(ctx, "load connection failed", "error", err)
		return nil, "", newAPIError(http.StatusInternalServerError, "internal_error", "Could not load the connection.")
	}

	if conn.OwnerID == user.ID {
		return conn, store.AccessOwner, nil
	}

	if user.Role == store.RoleAdmin {
		return conn, store.AccessAdmin, nil
	}

	granted, err := s.store.HasGrant(ctx, conn.ID, user.ID)
	if err != nil {
		s.logger.ErrorContext(ctx, "check connection grant failed", "error", err)
		return nil, "", newAPIError(http.StatusInternalServerError, "internal_error", "Could not verify connection access.")
	}

	if !granted {
		return nil, "", newAPIError(http.StatusNotFound, "connection_not_found", "Connection not found.")
	}

	if manage {
		return nil, "", newAPIError(http.StatusForbidden, "forbidden", "This connection was shared with you. Only its owner or an administrator can manage it.")
	}

	return conn, store.AccessGranted, nil
}

func (s *Server) audit(ctx context.Context, actor *store.User, action, targetType, targetID, targetName string, detail any, ip string) {
	actorName := actor.DisplayName
	if actorName == "" {
		actorName = actor.Username
	}

	detailJSON := ""
	if detail != nil {
		raw, err := json.Marshal(detail)
		if err != nil {
			s.logger.WarnContext(ctx, "encode audit detail failed", "error", err)
		} else {
			detailJSON = string(raw)
		}
	}

	auditCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	err := s.store.AddAudit(auditCtx, &store.AuditEvent{
		ActorID:    actor.ID,
		ActorName:  actorName,
		Action:     action,
		TargetType: targetType,
		TargetID:   targetID,
		TargetName: targetName,
		Detail:     detailJSON,
		IP:         ip,
		RequestID:  logging.RequestID(ctx),
	})
	if err != nil {
		s.logger.ErrorContext(ctx, "write audit event failed", "action", action, "error", err)
	}
}

func sanitizeSecrets(message string, credentials drivers.Credentials) string {
	for _, secret := range []string{credentials.Password, credentials.APIKey, credentials.Token} {
		if len(secret) < 4 {
			continue
		}

		message = strings.ReplaceAll(message, secret, "[redacted]")

		if escaped := strings.ReplaceAll(secret, " ", "%20"); escaped != secret {
			message = strings.ReplaceAll(message, escaped, "[redacted]")
		}
	}

	return message
}
