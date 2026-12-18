package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/bunnyzr/querydeck/internal/drivers"
)

func (s *Server) handleRedisKeys(w http.ResponseWriter, r *http.Request) {
	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	if drivers.ExpectedKind(drivers.SourceType(conn.Type)) != "redis" {
		writeError(w, http.StatusBadRequest, "not_redis", "This connection is not a Redis-compatible data source.")
		return
	}

	pattern := r.URL.Query().Get("pattern")
	if pattern == "" {
		pattern = "*"
	}
	if len(pattern) > 512 {
		writeError(w, http.StatusBadRequest, "invalid_pattern", "Key pattern must be 512 characters or fewer.")
		return
	}

	cursor := uint64(0)
	if raw := r.URL.Query().Get("cursor"); raw != "" {
		parsed, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_cursor", "Invalid key cursor.")
			return
		}
		cursor = parsed
	}

	count := int64(100)
	if raw := r.URL.Query().Get("count"); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed < 1 || parsed > 500 {
			writeError(w, http.StatusBadRequest, "invalid_count", "Count must be between 1 and 500.")
			return
		}
		count = parsed
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "credentials_unavailable", "Stored credentials could not be decrypted.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		writeError(w, http.StatusBadGateway, "connection_failed", sanitizeSecrets(err.Error(), spec.Credentials))
		return
	}
	defer release()

	explorer, ok := driver.(drivers.RedisExplorer)
	if !ok {
		writeError(w, http.StatusInternalServerError, "internal_error", "Redis key browsing is unavailable.")
		return
	}

	keys, next, err := explorer.ScanKeys(ctx, pattern, cursor, count)
	if err != nil {
		writeError(w, http.StatusBadGateway, "scan_failed", "Could not scan keys: "+sanitizeSecrets(err.Error(), spec.Credentials))
		return
	}
	if keys == nil {
		keys = []drivers.RedisKey{}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"keys":   keys,
		"cursor": strconv.FormatUint(next, 10),
	})
}

func (s *Server) handleRedisKey(w http.ResponseWriter, r *http.Request) {
	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	if drivers.ExpectedKind(drivers.SourceType(conn.Type)) != "redis" {
		writeError(w, http.StatusBadRequest, "not_redis", "This connection is not a Redis-compatible data source.")
		return
	}

	key := r.URL.Query().Get("key")
	if strings.TrimSpace(key) == "" {
		writeError(w, http.StatusBadRequest, "invalid_key", "Key is required.")
		return
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "credentials_unavailable", "Stored credentials could not be decrypted.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		writeError(w, http.StatusBadGateway, "connection_failed", sanitizeSecrets(err.Error(), spec.Credentials))
		return
	}
	defer release()

	explorer, ok := driver.(drivers.RedisExplorer)
	if !ok {
		writeError(w, http.StatusInternalServerError, "internal_error", "Redis key browsing is unavailable.")
		return
	}

	detail, err := explorer.KeyDetail(ctx, key)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			writeError(w, http.StatusRequestTimeout, "timeout", "Key lookup timed out.")
			return
		}
		if strings.Contains(strings.ToLower(err.Error()), "does not exist") {
			writeError(w, http.StatusNotFound, "key_not_found", "Key not found.")
			return
		}
		writeError(w, http.StatusBadGateway, "key_failed", "Could not load the key: "+sanitizeSecrets(err.Error(), spec.Credentials))
		return
	}

	writeJSON(w, http.StatusOK, detail)
}
