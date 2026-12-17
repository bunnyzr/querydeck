package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bunnyzr/querydeck/internal/drivers"
	"github.com/bunnyzr/querydeck/internal/store"
)

type connectionDTO struct {
	ID              string         `json:"id"`
	Name            string         `json:"name"`
	Type            string         `json:"type"`
	Host            string         `json:"host"`
	Port            int            `json:"port"`
	Database        string         `json:"database"`
	Username        string         `json:"username"`
	Options         map[string]any `json:"options"`
	Access          store.Access   `json:"access"`
	OwnerName       string         `json:"ownerName,omitempty"`
	OwnerUsername   string         `json:"ownerUsername,omitempty"`
	GrantCount      int            `json:"grantCount"`
	HasPassword     bool           `json:"hasPassword"`
	HasAPIKey       bool           `json:"hasApiKey"`
	HasToken        bool           `json:"hasToken"`
	CanEdit         bool           `json:"canEdit"`
	CanManageGrants bool           `json:"canManageGrants"`
	CreatedAt       time.Time      `json:"createdAt"`
	UpdatedAt       time.Time      `json:"updatedAt"`
}

type connectionInput struct {
	Name        string               `json:"name"`
	Type        string               `json:"type"`
	Host        string               `json:"host"`
	Port        int                  `json:"port"`
	Database    string               `json:"database"`
	Username    string               `json:"username"`
	Credentials *drivers.Credentials `json:"credentials"`
	Options     map[string]any       `json:"options"`
}

func (s *Server) handleListConnections(w http.ResponseWriter, r *http.Request) {
	user := requestUser(r)

	var (
		items []store.ConnectionListItem
		err   error
	)
	if user.Role == store.RoleAdmin {
		items, err = s.store.ListAllConnections(r.Context(), user.ID)
	} else {
		items, err = s.store.ListConnectionsForUser(r.Context(), user.ID)
	}

	if err != nil {
		s.logger.ErrorContext(r.Context(), "list connections failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load connections.")
		return
	}

	connections := make([]connectionDTO, 0, len(items))
	for _, item := range items {
		connections = append(connections, s.listItemDTO(r.Context(), item, user))
	}

	writeJSON(w, http.StatusOK, map[string]any{"connections": connections})
}

func (s *Server) handleCreateConnection(w http.ResponseWriter, r *http.Request) {
	var input connectionInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	user := requestUser(r)
	name, err := validateConnectionName(input.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_name", err.Error())
		return
	}

	if input.Type == "" {
		writeError(w, http.StatusBadRequest, "invalid_type", "Choose a data source type.")
		return
	}

	credentials := drivers.Credentials{}
	if input.Credentials != nil {
		credentials = *input.Credentials
	}

	spec := drivers.ConnSpec{
		Type:        drivers.SourceType(input.Type),
		Host:        input.Host,
		Port:        input.Port,
		Database:    input.Database,
		Username:    input.Username,
		Credentials: credentials,
		Options:     input.Options,
	}

	if err := drivers.NormalizeSpec(&spec); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_connection", err.Error())
		return
	}

	if err := validateCredentialShape(spec); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_credentials", err.Error())
		return
	}

	optionsJSON, err := json.Marshal(spec.Options)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_options", "Connection options could not be encoded.")
		return
	}

	secret, err := s.encryptCredentials(spec.Credentials)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "encrypt credentials failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not save the connection.")
		return
	}

	conn, err := s.store.CreateConnection(r.Context(), &store.Connection{
		Name:     name,
		Type:     string(spec.Type),
		Host:     spec.Host,
		Port:     spec.Port,
		Database: spec.Database,
		Username: spec.Username,
		Secret:   secret,
		Options:  string(optionsJSON),
		OwnerID:  user.ID,
	})
	if err != nil {
		s.logger.ErrorContext(r.Context(), "create connection failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not save the connection.")
		return
	}

	s.manager.Invalidate(conn.ID)
	s.audit(r.Context(), user, "connection.created", "connection", conn.ID, conn.Name,
		map[string]any{"type": conn.Type, "host": conn.Host, "port": conn.Port}, s.clientIP(r))

	dto := s.connectionDetailDTO(r.Context(), conn, store.AccessOwner, user)
	writeJSON(w, http.StatusCreated, map[string]any{"connection": dto})
}

func (s *Server) handleGetConnection(w http.ResponseWriter, r *http.Request) {
	user := requestUser(r)
	conn, access, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"connection": s.connectionDetailDTO(r.Context(), conn, access, user),
	})
}

func (s *Server) handleUpdateConnection(w http.ResponseWriter, r *http.Request) {
	var input connectionInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	user := requestUser(r)
	conn, access, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, true)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	if input.Type != "" && input.Type != conn.Type {
		writeError(w, http.StatusBadRequest, "type_immutable", "A connection's data source type cannot be changed. Create a new connection instead.")
		return
	}

	name, err := validateConnectionName(input.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_name", err.Error())
		return
	}

	secret := conn.Secret
	credentialsChanged := input.Credentials != nil
	var credentials drivers.Credentials
	if input.Credentials != nil {
		credentials = *input.Credentials
		var err error
		secret, err = s.encryptCredentials(credentials)
		if err != nil {
			s.logger.ErrorContext(r.Context(), "encrypt credentials failed", "error", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not save the connection.")
			return
		}
	} else {
		// Only decrypt when the stored secret is actually needed. A request that
		// supplies new credentials can repair a secret that no longer decrypts
		// after a key change.
		var err error
		credentials, err = s.decryptCredentials(conn.Secret)
		if err != nil {
			s.logger.ErrorContext(r.Context(), "decrypt existing credentials failed", "connection_id", conn.ID, "error", err)
			writeError(w, http.StatusInternalServerError, "credentials_unavailable", "Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
			return
		}
	}

	options := input.Options
	if options == nil {
		options = map[string]any{}
	}

	spec := drivers.ConnSpec{
		Type:        drivers.SourceType(conn.Type),
		Host:        input.Host,
		Port:        input.Port,
		Database:    input.Database,
		Username:    input.Username,
		Credentials: credentials,
		Options:     options,
	}

	if err := drivers.NormalizeSpec(&spec); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_connection", err.Error())
		return
	}

	if err := validateCredentialShape(spec); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_credentials", err.Error())
		return
	}

	optionsJSON, err := json.Marshal(spec.Options)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_options", "Connection options could not be encoded.")
		return
	}

	conn.Name = name
	conn.Host = spec.Host
	conn.Port = spec.Port
	conn.Database = spec.Database
	conn.Username = spec.Username
	conn.Secret = secret
	conn.Options = string(optionsJSON)

	updated, err := s.store.UpdateConnection(r.Context(), conn)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "connection_not_found", "Connection not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "update connection failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not save the connection.")
		return
	}

	s.manager.Invalidate(conn.ID)
	s.audit(r.Context(), user, "connection.updated", "connection", conn.ID, conn.Name, map[string]any{
		"host":               conn.Host,
		"port":               conn.Port,
		"database":           conn.Database,
		"username":           conn.Username,
		"credentialsChanged": credentialsChanged,
	}, s.clientIP(r))

	writeJSON(w, http.StatusOK, map[string]any{
		"connection": s.connectionDetailDTO(r.Context(), updated, access, user),
	})
}

func (s *Server) handleDeleteConnection(w http.ResponseWriter, r *http.Request) {
	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, true)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	if err := s.store.DeleteConnection(r.Context(), conn.ID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "connection_not_found", "Connection not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "delete connection failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not delete the connection.")
		return
	}

	s.manager.Invalidate(conn.ID)
	s.audit(r.Context(), user, "connection.deleted", "connection", conn.ID, conn.Name, nil, s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

type testConnectionInput struct {
	ID          string               `json:"id"`
	Type        string               `json:"type"`
	Host        string               `json:"host"`
	Port        int                  `json:"port"`
	Database    *string              `json:"database"`
	Username    *string              `json:"username"`
	Credentials *drivers.Credentials `json:"credentials"`
	Options     map[string]any       `json:"options"`
}

func (s *Server) handleTestConnection(w http.ResponseWriter, r *http.Request) {
	var input testConnectionInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	user := requestUser(r)
	var (
		conn              *store.Connection
		storedCredentials drivers.Credentials
		storedOptions     map[string]any
	)

	if input.ID != "" {
		authorized, _, err := s.authorizeConnection(r.Context(), input.ID, user, true)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		conn = authorized

		if input.Type != "" && input.Type != conn.Type {
			writeError(w, http.StatusBadRequest, "type_immutable", "The source type does not match this connection.")
			return
		}

		if input.Credentials == nil {
			credentials, err := s.decryptCredentials(conn.Secret)
			if err != nil {
				s.logger.ErrorContext(r.Context(), "decrypt credentials for test failed", "connection_id", conn.ID, "error", err)
				writeError(w, http.StatusInternalServerError, "credentials_unavailable", "Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
				return
			}
			storedCredentials = credentials
		}
		if input.Options == nil && conn.Options != "" {
			if err := json.Unmarshal([]byte(conn.Options), &storedOptions); err != nil {
				writeError(w, http.StatusInternalServerError, "invalid_options", "Stored connection options are invalid.")
				return
			}
		}
	}

	spec := resolveTestConnectionSpec(input, conn, storedCredentials, storedOptions)

	if spec.Type == "" {
		writeError(w, http.StatusBadRequest, "invalid_type", "Choose a data source type.")
		return
	}

	if err := drivers.NormalizeSpec(&spec); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_connection", err.Error())
		return
	}

	if err := validateCredentialShape(spec); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_credentials", err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	started := time.Now()
	driver, err := drivers.Open(ctx, spec)
	latency := time.Since(started).Milliseconds()

	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":        false,
			"latencyMs": latency,
			"message":   sanitizeSecrets(err.Error(), spec.Credentials),
		})
		return
	}

	_ = driver.Close()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"latencyMs": latency,
		"message":   "Connection succeeded.",
	})
}

// resolveTestConnectionSpec merges the form values with the stored connection.
// Omitted fields fall back to the stored value, while explicit empty strings
// (for example a cleared username or database) are honored so "Test connection"
// checks exactly what Save would write.
func resolveTestConnectionSpec(
	input testConnectionInput,
	conn *store.Connection,
	storedCredentials drivers.Credentials,
	storedOptions map[string]any,
) drivers.ConnSpec {
	spec := drivers.ConnSpec{
		Type:        drivers.SourceType(input.Type),
		Host:        input.Host,
		Port:        input.Port,
		Credentials: storedCredentials,
		Options:     storedOptions,
	}

	if input.Credentials != nil {
		spec.Credentials = *input.Credentials
	}
	if input.Options != nil {
		spec.Options = input.Options
	}
	if input.Database != nil {
		spec.Database = *input.Database
	}
	if input.Username != nil {
		spec.Username = *input.Username
	}

	if conn != nil {
		spec.Type = drivers.SourceType(conn.Type)
		if spec.Host == "" {
			spec.Host = conn.Host
		}
		if spec.Port == 0 {
			spec.Port = conn.Port
		}
		if input.Database == nil {
			spec.Database = conn.Database
		}
		if input.Username == nil {
			spec.Username = conn.Username
		}
	}

	return spec
}

func (s *Server) handleListGrants(w http.ResponseWriter, r *http.Request) {
	conn, err := s.store.GetConnection(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "connection_not_found", "Connection not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "load connection failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the connection.")
		return
	}

	owner, err := s.store.GetUser(r.Context(), conn.OwnerID)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "load connection owner failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the connection owner.")
		return
	}

	grants, err := s.store.ListGrants(r.Context(), conn.ID)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "list grants failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load access grants.")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"owner": map[string]string{
			"id":          owner.ID,
			"username":    owner.Username,
			"displayName": owner.DisplayName,
		},
		"grants": grants,
	})
}

type grantInput struct {
	UserID string `json:"userId"`
}

func (s *Server) handleAddGrant(w http.ResponseWriter, r *http.Request) {
	var input grantInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	if strings.TrimSpace(input.UserID) == "" {
		writeError(w, http.StatusBadRequest, "invalid_user", "Choose a user to grant access.")
		return
	}

	conn, err := s.store.GetConnection(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "connection_not_found", "Connection not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "load connection failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the connection.")
		return
	}

	target, err := s.store.GetUser(r.Context(), input.UserID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "user_not_found", "User not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "load grant user failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the user.")
		return
	}

	if !target.Active {
		writeError(w, http.StatusBadRequest, "user_inactive", "This user is disabled and cannot receive access.")
		return
	}

	if target.ID == conn.OwnerID {
		writeError(w, http.StatusBadRequest, "owner_has_access", "The connection owner already has full access.")
		return
	}

	inserted, err := s.store.AddGrant(r.Context(), conn.ID, target.ID, requestUser(r).ID)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "add grant failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not grant access.")
		return
	}

	if inserted {
		s.audit(r.Context(), requestUser(r), "connection.grant_added", "connection", conn.ID, conn.Name,
			map[string]string{"userId": target.ID, "username": target.Username}, s.clientIP(r))
	}

	writeJSON(w, http.StatusOK, map[string]any{"granted": inserted})
}

func (s *Server) handleRemoveGrant(w http.ResponseWriter, r *http.Request) {
	conn, err := s.store.GetConnection(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "connection_not_found", "Connection not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "load connection failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the connection.")
		return
	}

	userID := r.PathValue("userId")
	removed, err := s.store.RemoveGrant(r.Context(), conn.ID, userID)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "remove grant failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not revoke access.")
		return
	}

	if removed {
		s.audit(r.Context(), requestUser(r), "connection.grant_removed", "connection", conn.ID, conn.Name,
			map[string]string{"userId": userID}, s.clientIP(r))
	}

	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) listItemDTO(ctx context.Context, item store.ConnectionListItem, user *store.User) connectionDTO {
	credentials, err := s.decryptCredentials(item.Secret)
	if err != nil {
		s.logger.WarnContext(ctx, "stored credentials could not be decrypted while listing", "connection_id", item.ID, "error", err)
	}

	dto := connectionDTO{
		ID:              item.ID,
		Name:            item.Name,
		Type:            item.Type,
		Host:            item.Host,
		Port:            item.Port,
		Database:        item.Database,
		Username:        item.Username,
		Options:         decodeOptions(item.Options),
		Access:          item.Access,
		HasPassword:     credentials.Password != "",
		HasAPIKey:       credentials.APIKey != "",
		HasToken:        credentials.Token != "",
		CanEdit:         item.Access == store.AccessOwner || item.Access == store.AccessAdmin,
		CanManageGrants: user.Role == store.RoleAdmin,
		CreatedAt:       item.CreatedAt,
		UpdatedAt:       item.UpdatedAt,
	}

	if user.Role == store.RoleAdmin {
		dto.OwnerName = item.OwnerName
		dto.OwnerUsername = item.OwnerUsername
		dto.GrantCount = item.GrantCount
	}

	return dto
}

func (s *Server) connectionDetailDTO(ctx context.Context, conn *store.Connection, access store.Access, user *store.User) connectionDTO {
	credentials, err := s.decryptCredentials(conn.Secret)
	if err != nil {
		s.logger.WarnContext(ctx, "stored credentials could not be decrypted", "connection_id", conn.ID, "error", err)
	}

	dto := connectionDTO{
		ID:              conn.ID,
		Name:            conn.Name,
		Type:            conn.Type,
		Host:            conn.Host,
		Port:            conn.Port,
		Database:        conn.Database,
		Username:        conn.Username,
		Options:         decodeOptions(conn.Options),
		Access:          access,
		HasPassword:     credentials.Password != "",
		HasAPIKey:       credentials.APIKey != "",
		HasToken:        credentials.Token != "",
		CanEdit:         access == store.AccessOwner || access == store.AccessAdmin,
		CanManageGrants: user.Role == store.RoleAdmin,
		CreatedAt:       conn.CreatedAt,
		UpdatedAt:       conn.UpdatedAt,
	}

	if user.Role == store.RoleAdmin {
		if owner, err := s.store.GetUser(ctx, conn.OwnerID); err == nil {
			dto.OwnerName = owner.DisplayName
			dto.OwnerUsername = owner.Username
		}

		if count, err := s.store.CountGrants(ctx, conn.ID); err == nil {
			dto.GrantCount = count
		}
	}

	return dto
}

func validateConnectionName(value string) (string, error) {
	name := strings.TrimSpace(value)
	if name == "" {
		return "", errors.New("connection name is required")
	}

	if utf8.RuneCountInString(name) > 80 {
		return "", errors.New("connection name must be 80 characters or fewer")
	}

	return name, nil
}

func validateCredentialShape(spec drivers.ConnSpec) error {
	switch spec.Type {
	case drivers.SourceMySQL, drivers.SourcePostgres, drivers.SourceMongoDB, drivers.SourceElasticsearch:
		if spec.Credentials.Password != "" && spec.Username == "" {
			return errors.New("username is required when a password is set")
		}
	case drivers.SourceQdrant, drivers.SourceWeaviate:
		if spec.Username != "" {
			return errors.New("this data source does not use a username; use an API key")
		}
	case drivers.SourceMilvus:
		if spec.Username != "" {
			return errors.New("this data source does not use a username; use an API token")
		}
	}

	return nil
}

func decodeOptions(raw string) map[string]any {
	options := map[string]any{}
	if raw == "" {
		return options
	}

	if err := json.Unmarshal([]byte(raw), &options); err != nil {
		return map[string]any{}
	}

	return options
}
