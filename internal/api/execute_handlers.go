package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/bunnyzr/querydeck/internal/drivers"
	"github.com/bunnyzr/querydeck/internal/logging"
	"github.com/bunnyzr/querydeck/internal/store"
)

type executeInput struct {
	Kind     string `json:"kind"`
	SQL      string `json:"sql"`
	Command  string `json:"command"`
	Method   string `json:"method"`
	Path     string `json:"path"`
	Body     string `json:"body"`
	Database string `json:"database"`
	Schema   string `json:"schema"`
	Limit    int    `json:"limit"`
}

func (s *Server) handleExecute(w http.ResponseWriter, r *http.Request) {
	var input executeInput
	if !decodeJSON(w, r, &input, 4*1024*1024) {
		return
	}

	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	expectedKind := drivers.ExpectedKind(drivers.SourceType(conn.Type))
	if input.Kind != expectedKind {
		writeError(w, http.StatusBadRequest, "invalid_kind",
			fmt.Sprintf("This connection expects a %s operation.", expectedKind))
		return
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "resolve connection spec failed", "connection_id", conn.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "credentials_unavailable", "Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
		return
	}

	limit := input.Limit
	if limit <= 0 {
		limit = min(200, s.cfg.MaxRows)
	}
	if limit > s.cfg.MaxRows {
		limit = s.cfg.MaxRows
	}

	statement := historyStatement(input)
	historyDatabase := ""
	switch input.Kind {
	case "mongo":
		historyDatabase = strings.TrimSpace(input.Database)
		if historyDatabase == "" {
			historyDatabase = conn.Database
		}
		if historyDatabase == "" {
			historyDatabase = "admin"
		}
	case "sql":
		historyDatabase = strings.TrimSpace(input.Database)
		if schema := strings.TrimSpace(input.Schema); schema != "" {
			historyDatabase = schema
		}
	}
	started := time.Now()

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		status, message := historyOutcome(ctx, sanitizeSecrets(err.Error(), spec.Credentials))
		s.recordHistory(user, conn, statement, historyDatabase, status, message, 0, time.Since(started), logging.RequestID(r.Context()))
		writeError(w, http.StatusBadGateway, "connection_failed",
			fmt.Sprintf("Could not connect to %q: %s", conn.Name, message))
		return
	}
	defer release()

	response, err := driver.Execute(ctx, drivers.ExecuteRequest{
		Kind:     input.Kind,
		SQL:      input.SQL,
		Command:  input.Command,
		Method:   input.Method,
		Path:     input.Path,
		Body:     input.Body,
		Database: input.Database,
		Schema:   input.Schema,
		Limit:    limit,
	})
	elapsed := time.Since(started)

	if err != nil {
		status, message := historyOutcome(ctx, sanitizeSecrets(err.Error(), spec.Credentials))
		s.logger.ErrorContext(r.Context(), "execute failed", "connection_id", conn.ID, "error", message)
		s.recordHistory(user, conn, statement, historyDatabase, status, message, 0, elapsed, logging.RequestID(r.Context()))
		writeError(w, http.StatusBadGateway, "execution_failed", message)
		return
	}

	if response == nil {
		response = &drivers.ExecuteResponse{}
	}
	if response.Results == nil {
		response.Results = []drivers.QueryResult{}
	}

	var totalRows int64
	for _, result := range response.Results {
		totalRows += result.RowCount
	}

	status := store.HistorySuccess
	errorMessage := ""
	if response.Error != nil {
		response.Error.Message = sanitizeSecrets(response.Error.Message, spec.Credentials)
		var message string
		status, message = historyOutcome(ctx, response.Error.Message)
		errorMessage = truncateUTF8(message, 2000)
	}

	s.recordHistory(user, conn, statement, historyDatabase, status, errorMessage, totalRows, elapsed, logging.RequestID(r.Context()))
	writeJSON(w, http.StatusOK, response)
}

func historyOutcome(ctx context.Context, message string) (store.HistoryStatus, string) {
	switch {
	case errors.Is(ctx.Err(), context.Canceled):
		return store.HistoryCanceled, "Query canceled."
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return store.HistoryError, "Query timed out."
	default:
		return store.HistoryError, message
	}
}

func (s *Server) recordHistory(user *store.User, conn *store.Connection, statement, database string, status store.HistoryStatus, errorMessage string, rowCount int64, duration time.Duration, requestID string) {
	if strings.TrimSpace(statement) == "" {
		statement = "(empty)"
	}

	connectionID := conn.ID
	entry := &store.HistoryEntry{
		UserID:         user.ID,
		ConnectionID:   &connectionID,
		ConnectionName: conn.Name,
		SourceType:     conn.Type,
		Database:       truncateUTF8(database, 128),
		Statement:      truncateUTF8(statement, 8000),
		Status:         status,
		Error:          errorMessage,
		RowCount:       rowCount,
		DurationMs:     duration.Milliseconds(),
		RequestID:      requestID,
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	if err := s.store.AddHistory(ctx, entry); err != nil {
		s.logger.Warn("record query history failed", "request_id", requestID, "error", err)
	}
}

func historyStatement(input executeInput) string {
	switch input.Kind {
	case "sql":
		return strings.TrimSpace(input.SQL)
	case "redis":
		return strings.TrimSpace(input.Command)
	case "mongo":
		return strings.TrimSpace(input.Command)
	case "http":
		method := strings.ToUpper(strings.TrimSpace(input.Method))
		if method == "" {
			method = "GET"
		}
		path := strings.TrimSpace(input.Path)
		if path == "" {
			path = "/"
		}
		body := strings.TrimSpace(input.Body)
		if body == "" {
			return method + " " + path
		}
		return method + " " + path + "\n" + body
	default:
		return ""
	}
}

func (s *Server) handleSchema(w http.ResponseWriter, r *http.Request) {
	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	path, err := drivers.DecodePath(r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_path", "Invalid schema path.")
		return
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "resolve connection spec failed", "connection_id", conn.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "credentials_unavailable", "Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		writeError(w, http.StatusBadGateway, "connection_failed", message)
		return
	}
	defer release()

	nodes, err := driver.Schema(ctx, path)
	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		writeError(w, http.StatusBadGateway, "schema_failed", "Could not load schema: "+message)
		return
	}

	if nodes == nil {
		nodes = []drivers.SchemaNode{}
	}

	writeJSON(w, http.StatusOK, map[string]any{"nodes": nodes})
}

const catalogSchemaLimit = 20

func (s *Server) handleCatalog(w http.ResponseWriter, r *http.Request) {
	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "resolve connection spec failed", "connection_id", conn.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "credentials_unavailable", "Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		writeError(w, http.StatusBadGateway, "connection_failed", message)
		return
	}
	defer release()

	provider, ok := driver.(drivers.CatalogProvider)
	if !ok {
		writeError(w, http.StatusNotImplemented, "unsupported", "Completion is not available for this source.")
		return
	}

	catalog, err := provider.Catalog(ctx, parseCatalogSchemas(r.URL.Query().Get("schemas")))
	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		writeError(w, http.StatusBadGateway, "catalog_failed", "Could not load the completion catalog: "+message)
		return
	}

	writeJSON(w, http.StatusOK, catalog)
}

// parseCatalogSchemas reads the comma-separated schema filter. One catalog
// request answers many completions, so the list is deduplicated and capped.
func parseCatalogSchemas(raw string) []string {
	if raw == "" {
		return nil
	}

	seen := make(map[string]bool)
	schemas := make([]string, 0)
	for part := range strings.SplitSeq(raw, ",") {
		name := strings.TrimSpace(part)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		schemas = append(schemas, name)
		if len(schemas) == catalogSchemaLimit {
			break
		}
	}

	return schemas
}

func (s *Server) handleStructureDetail(w http.ResponseWriter, r *http.Request) {
	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	path, err := drivers.DecodePath(r.URL.Query().Get("path"))
	if err != nil || len(path) < 2 {
		writeError(w, http.StatusBadRequest, "invalid_path", "Invalid structure path.")
		return
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "resolve connection spec failed", "connection_id", conn.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "credentials_unavailable", "Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		writeError(w, http.StatusBadGateway, "connection_failed", message)
		return
	}
	defer release()

	inspector, ok := driver.(drivers.StructureInspector)
	if !ok {
		writeError(w, http.StatusNotImplemented, "unsupported", "Structure details are not available for this source.")
		return
	}

	detail, err := inspector.InspectStructure(ctx, path)
	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		writeError(w, http.StatusBadGateway, "structure_failed", "Could not load structure details: "+message)
		return
	}

	if detail == nil {
		writeError(w, http.StatusNotFound, "structure_not_found", "The table or view no longer exists.")
		return
	}

	if detail.Info == nil {
		detail.Info = []drivers.StructureProperty{}
	}
	if detail.Columns == nil {
		detail.Columns = []drivers.StructureColumn{}
	}
	if detail.Indexes == nil {
		detail.Indexes = []drivers.StructureIndex{}
	}
	if detail.Relations == nil {
		detail.Relations = []drivers.StructureRelation{}
	}
	if detail.Triggers == nil {
		detail.Triggers = []drivers.StructureTrigger{}
	}

	writeJSON(w, http.StatusOK, map[string]any{"structure": detail})
}
