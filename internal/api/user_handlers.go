package api

import (
	"errors"
	"net/http"

	"github.com/bunnyzr/querydeck/internal/auth"
	"github.com/bunnyzr/querydeck/internal/store"
)

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := s.store.ListUsers(r.Context())
	if err != nil {
		s.logger.ErrorContext(r.Context(), "list users failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load users.")
		return
	}

	if users == nil {
		users = []store.AdminUser{}
	}

	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

type createUserInput struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Password    string `json:"password"`
	Role        string `json:"role"`
}

func (s *Server) handleCreateUser(w http.ResponseWriter, r *http.Request) {
	var input createUserInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	actor := requestUser(r)
	username := auth.NormalizeUsername(input.Username)
	if err := auth.ValidateUsername(username); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_username", err.Error())
		return
	}

	if err := auth.ValidatePassword(input.Password); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_password", err.Error())
		return
	}

	role := store.Role(input.Role)
	if role == "" {
		role = store.RoleUser
	}
	if role != store.RoleUser && role != store.RoleAdmin {
		writeError(w, http.StatusBadRequest, "invalid_role", "Role must be user or admin.")
		return
	}

	displayName := input.DisplayName
	if displayName == "" {
		displayName = username
	}

	displayName, err := validateDisplayName(displayName)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_display_name", err.Error())
		return
	}

	hash, err := auth.HashPassword(input.Password)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not create the user.")
		return
	}

	user, err := s.store.CreateUser(r.Context(), store.CreateUserParams{
		Username:     username,
		DisplayName:  displayName,
		PasswordHash: hash,
		Role:         role,
	})
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeError(w, http.StatusConflict, "username_taken", "That username is already taken.")
			return
		}
		if errors.Is(err, store.ErrSetupRequired) {
			writeError(w, http.StatusConflict, "setup_required", "Set up the administrator account first.")
			return
		}
		s.logger.ErrorContext(r.Context(), "create user failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not create the user.")
		return
	}

	s.audit(r.Context(), actor, "user.created", "user", user.ID, user.Username, map[string]any{"role": user.Role}, s.clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"user": store.AdminUser{User: *user}})
}

type updateUserInput struct {
	DisplayName *string `json:"displayName"`
	Role        *string `json:"role"`
	Active      *bool   `json:"active"`
}

func (s *Server) handleUpdateUser(w http.ResponseWriter, r *http.Request) {
	var input updateUserInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	if input.DisplayName == nil && input.Role == nil && input.Active == nil {
		writeError(w, http.StatusBadRequest, "invalid_input", "Nothing to update.")
		return
	}

	actor := requestUser(r)
	target, err := s.store.GetUser(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "user_not_found", "User not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "load user failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the user.")
		return
	}

	update := store.UserUpdate{}
	changes := map[string]any{}

	if input.DisplayName != nil {
		displayName, err := validateDisplayName(*input.DisplayName)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_display_name", err.Error())
			return
		}
		if displayName != target.DisplayName {
			update.DisplayName = &displayName
			changes["displayName"] = displayName
		}
	}

	if input.Role != nil {
		role := store.Role(*input.Role)
		if role != store.RoleUser && role != store.RoleAdmin {
			writeError(w, http.StatusBadRequest, "invalid_role", "Role must be user or admin.")
			return
		}

		if target.ID == actor.ID && role != target.Role {
			writeError(w, http.StatusBadRequest, "self_change_forbidden", "You can't change your own role.")
			return
		}

		if role != target.Role {
			update.Role = &role
			changes["role"] = role
		}
	}

	if input.Active != nil {
		if target.ID == actor.ID && *input.Active != target.Active {
			writeError(w, http.StatusBadRequest, "self_change_forbidden", "You can't change your own account status.")
			return
		}

		if *input.Active != target.Active {
			update.Active = input.Active
			changes["active"] = *input.Active
		}
	}

	if target.Role == store.RoleAdmin && target.Active && (update.Role != nil || update.Active != nil) &&
		((update.Role != nil && *update.Role != store.RoleAdmin) || (update.Active != nil && !*update.Active)) {
		adminCount, err := s.store.CountActiveAdmins(r.Context())
		if err != nil {
			s.logger.ErrorContext(r.Context(), "count admins failed", "error", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not verify administrator count.")
			return
		}
		if adminCount <= 1 {
			writeError(w, http.StatusConflict, "last_admin", "At least one active administrator is required.")
			return
		}
	}

	if update.DisplayName == nil && update.Role == nil && update.Active == nil {
		writeJSON(w, http.StatusOK, map[string]any{"user": target})
		return
	}

	updated, err := s.store.UpdateUser(r.Context(), target.ID, update)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "update user failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not update the user.")
		return
	}

	if update.Active != nil && !*update.Active {
		if err := s.store.DeleteUserSessions(r.Context(), target.ID); err != nil {
			s.logger.WarnContext(r.Context(), "revoke user sessions failed", "error", err)
		}
	}

	s.audit(r.Context(), actor, "user.updated", "user", target.ID, target.Username, changes, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

type resetPasswordInput struct {
	Password string `json:"password"`
}

func (s *Server) handleResetUserPassword(w http.ResponseWriter, r *http.Request) {
	var input resetPasswordInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	actor := requestUser(r)
	target, err := s.store.GetUser(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "user_not_found", "User not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "load user failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the user.")
		return
	}

	if target.ID == actor.ID {
		writeError(w, http.StatusBadRequest, "self_change_forbidden", "Use Settings to change your own password.")
		return
	}

	// An empty password makes the account passwordless. Administrators manage
	// their own password from Settings, so another admin's password can't be
	// cleared here.
	hash := ""
	if input.Password == "" {
		if target.Role == store.RoleAdmin {
			writeError(w, http.StatusBadRequest, "administrator_password_required",
				"Administrator passwords can only be removed from their own Settings.")
			return
		}
	} else {
		if err := auth.ValidatePassword(input.Password); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_password", err.Error())
			return
		}

		var hashErr error
		hash, hashErr = auth.HashPassword(input.Password)
		if hashErr != nil {
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not reset the password.")
			return
		}
	}

	if err := s.store.UpdatePasswordHash(r.Context(), target.ID, hash); err != nil {
		s.logger.ErrorContext(r.Context(), "reset password failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not reset the password.")
		return
	}

	if err := s.store.DeleteUserSessions(r.Context(), target.ID); err != nil {
		s.logger.WarnContext(r.Context(), "revoke user sessions failed", "error", err)
	}

	action := "user.password_reset"
	if hash == "" {
		action = "user.password_cleared"
	}
	s.audit(r.Context(), actor, action, "user", target.ID, target.Username, nil, s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

// handleDeleteUser removes an account and transfers its connections and grant
// authorship to the administrator performing the deletion.
func (s *Server) handleDeleteUser(w http.ResponseWriter, r *http.Request) {
	actor := requestUser(r)
	target, err := s.store.GetUser(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "user_not_found", "User not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "load user failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the user.")
		return
	}

	if target.ID == actor.ID {
		writeError(w, http.StatusBadRequest, "self_delete_forbidden", "You can't delete your own account.")
		return
	}

	if target.Role == store.RoleAdmin && target.Active {
		count, err := s.store.CountActiveAdmins(r.Context())
		if err != nil {
			s.logger.ErrorContext(r.Context(), "count admins failed", "error", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not verify administrator count.")
			return
		}
		if count <= 1 {
			writeError(w, http.StatusConflict, "last_admin", "At least one active administrator is required.")
			return
		}
	}

	if err := s.store.DeleteUser(r.Context(), target.ID, actor.ID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "user_not_found", "User not found.")
			return
		}
		s.logger.ErrorContext(r.Context(), "delete user failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not delete the user.")
		return
	}

	s.audit(r.Context(), actor, "user.deleted", "user", target.ID, target.Username,
		map[string]any{"role": target.Role, "transferredTo": actor.Username}, s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}
