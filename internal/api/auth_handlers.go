package api

import (
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/bunnyzr/querydeck/internal/auth"
	"github.com/bunnyzr/querydeck/internal/logging"
	"github.com/bunnyzr/querydeck/internal/store"
)

const maxJSONBody = 64 * 1024

type loginInput struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var input loginInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	rawUsername := strings.TrimSpace(input.Username)
	if rawUsername == "" {
		writeError(w, http.StatusBadRequest, "invalid_input", "Enter your username.")
		return
	}
	if len(rawUsername) > 32 {
		// Valid usernames are 3-32 ASCII characters. Bound the value before it
		// becomes a rate-limiter key.
		writeError(w, http.StatusBadRequest, "invalid_input", "Enter a valid username.")
		return
	}

	username := auth.NormalizeUsername(rawUsername)
	ip := s.clientIP(r)
	userKey := "user:" + username + "|" + ip
	ipKey := "ip:" + ip

	userAllowed := s.loginUserLimiter.take(userKey)
	// A successful sign-in must not reset the address budget; otherwise one
	// valid account could spray passwords from the same address indefinitely.
	if !userAllowed || s.loginIPLimiter.blocked(ipKey) {
		s.logger.WarnContext(r.Context(), "login rate limited", "username", username, "remote_ip", ip)
		w.Header().Set("Retry-After", "300")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many sign-in attempts. Try again in a few minutes.")
		return
	}

	user, err := s.store.GetUserByUsername(r.Context(), username)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		s.logger.ErrorContext(r.Context(), "load user for login failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not sign in.")
		return
	}

	var passwordOK bool
	switch {
	case user == nil:
		// Keep the response time similar for unknown usernames.
		if input.Password != "" {
			auth.CheckPassword(s.dummyHash, input.Password)
		}
	case user.PasswordHash == "":
		// Passwordless accounts sign in with the username only.
		passwordOK = input.Password == ""
	default:
		passwordOK = auth.CheckPassword(user.PasswordHash, input.Password)
	}

	if user == nil || !passwordOK || !user.Active {
		reason := "invalid_password"
		switch {
		case user == nil:
			reason = "unknown_user"
		case !user.Active:
			reason = "inactive"
		}
		// Only failures consume the per-address budget.
		s.loginIPLimiter.take(ipKey)
		s.logger.WarnContext(r.Context(), "login failed", "username", username, "remote_ip", ip, "reason", reason)
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "Invalid username or password.")
		return
	}

	if err := s.startSession(w, r, user); err != nil {
		s.logger.ErrorContext(r.Context(), "create session failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not sign in.")
		return
	}

	logging.Add(r.Context(),
		slog.String("user_id", user.ID),
		slog.String("username", user.Username),
	)
	s.loginUserLimiter.reset(userKey)
	s.audit(r.Context(), user, "auth.logged_in", "user", user.ID, user.Username, nil, ip)

	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if cookie, err := r.Cookie(sessionCookieName); err == nil && cookie.Value != "" {
		if err := s.store.DeleteSession(r.Context(), auth.HashToken(cookie.Value)); err != nil {
			s.logger.WarnContext(r.Context(), "delete session failed", "error", err)
		}
	}

	s.clearSessionCookie(w, r)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"user": requestUser(r)})
}

type updateProfileInput struct {
	DisplayName string `json:"displayName"`
}

func (s *Server) handleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	var input updateProfileInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	displayName, err := validateDisplayName(input.DisplayName)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_display_name", err.Error())
		return
	}

	user := requestUser(r)
	updated, err := s.store.UpdateUser(r.Context(), user.ID, store.UserUpdate{DisplayName: &displayName})
	if err != nil {
		s.logger.ErrorContext(r.Context(), "update profile failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not update your profile.")
		return
	}

	s.audit(r.Context(), user, "user.profile_updated", "user", user.ID, user.Username, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

type changePasswordInput struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	var input changePasswordInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	user := requestUser(r)
	if user.PasswordHash != "" && !auth.CheckPassword(user.PasswordHash, input.CurrentPassword) {
		writeError(w, http.StatusBadRequest, "current_password_incorrect", "Current password is incorrect.")
		return
	}

	// An empty new password removes the password: the account will sign in with
	// the username only. Everything else must satisfy the regular policy.
	hash := ""
	if input.NewPassword != "" {
		if err := auth.ValidatePassword(input.NewPassword); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_password", err.Error())
			return
		}

		var err error
		hash, err = auth.HashPassword(input.NewPassword)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not update your password.")
			return
		}
	}

	if err := s.store.UpdatePasswordHash(r.Context(), user.ID, hash); err != nil {
		s.logger.ErrorContext(r.Context(), "update password failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not update your password.")
		return
	}

	session := requestSession(r)
	if session != nil {
		if err := s.store.DeleteOtherUserSessions(r.Context(), user.ID, session.TokenHash); err != nil {
			s.logger.WarnContext(r.Context(), "revoke other sessions failed", "error", err)
		}
	}

	action := "user.password_changed"
	if hash == "" {
		action = "user.password_removed"
	}
	s.audit(r.Context(), user, action, "user", user.ID, user.Username, nil, s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleSetupStatus(w http.ResponseWriter, r *http.Request) {
	count, err := s.store.CountUsers(r.Context())
	if err != nil {
		s.logger.ErrorContext(r.Context(), "count users failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not read setup status.")
		return
	}

	writeJSON(w, http.StatusOK, map[string]bool{"needsSetup": count == 0})
}

type setupInput struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Password    string `json:"password"`
}

func (s *Server) handleSetup(w http.ResponseWriter, r *http.Request) {
	var input setupInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	count, err := s.store.CountUsers(r.Context())
	if err != nil {
		s.logger.ErrorContext(r.Context(), "count users failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not complete setup.")
		return
	}

	if count > 0 {
		writeError(w, http.StatusConflict, "setup_complete", "QueryDeck is already set up. Sign in instead.")
		return
	}

	username := auth.NormalizeUsername(input.Username)
	if err := auth.ValidateUsername(username); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_username", err.Error())
		return
	}

	// The first administrator starts without a password unless one is supplied
	// explicitly. They can set one from Settings after signing in.
	hash := ""
	if input.Password != "" {
		if err := auth.ValidatePassword(input.Password); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_password", err.Error())
			return
		}

		var hashErr error
		hash, hashErr = auth.HashPassword(input.Password)
		if hashErr != nil {
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not complete setup.")
			return
		}
	}

	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		displayName = username
	}

	displayName, err = validateDisplayName(displayName)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_display_name", err.Error())
		return
	}

	user, err := s.store.CreateFirstAdmin(r.Context(), store.CreateUserParams{
		Username:     username,
		DisplayName:  displayName,
		PasswordHash: hash,
		Role:         store.RoleAdmin,
	})
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeError(w, http.StatusConflict, "setup_complete", "QueryDeck is already set up. Sign in instead.")
			return
		}
		s.logger.ErrorContext(r.Context(), "create first admin failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not complete setup.")
		return
	}

	if err := s.startSession(w, r, user); err != nil {
		s.logger.ErrorContext(r.Context(), "create setup session failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "The administrator was created, but sign-in failed. Try signing in.")
		return
	}

	logging.Add(r.Context(),
		slog.String("user_id", user.ID),
		slog.String("username", user.Username),
	)
	s.audit(r.Context(), user, "setup.completed", "user", user.ID, user.Username, nil, s.clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"user": user})
}

type registerInput struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Password    string `json:"password"`
}

// handleRegister lets a visitor create a regular account. New accounts never
// receive administrative rights.
func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var input registerInput
	if !decodeJSON(w, r, &input, maxJSONBody) {
		return
	}

	ip := s.clientIP(r)
	if !s.registerIPLimiter.take("ip:" + ip) {
		w.Header().Set("Retry-After", "3600")
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"Too many registration attempts. Try again later.")
		return
	}

	count, err := s.store.CountUsers(r.Context())
	if err != nil {
		s.logger.ErrorContext(r.Context(), "count users failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not register the account.")
		return
	}

	if count == 0 {
		writeError(w, http.StatusConflict, "setup_required",
			"Set up the administrator account before registering.")
		return
	}

	username := auth.NormalizeUsername(input.Username)
	if err := auth.ValidateUsername(username); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_username", err.Error())
		return
	}

	if err := auth.ValidatePassword(input.Password); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_password", err.Error())
		return
	}

	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		displayName = username
	}

	displayName, err = validateDisplayName(displayName)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_display_name", err.Error())
		return
	}

	hash, err := auth.HashPassword(input.Password)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not register the account.")
		return
	}

	user, err := s.store.CreateUser(r.Context(), store.CreateUserParams{
		Username:     username,
		DisplayName:  displayName,
		PasswordHash: hash,
		Role:         store.RoleUser,
	})
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeError(w, http.StatusConflict, "username_taken", "That username is already taken.")
			return
		}
		if errors.Is(err, store.ErrSetupRequired) {
			writeError(w, http.StatusConflict, "setup_required",
				"Set up the administrator account before registering.")
			return
		}
		s.logger.ErrorContext(r.Context(), "register user failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not register the account.")
		return
	}

	if err := s.startSession(w, r, user); err != nil {
		s.logger.ErrorContext(r.Context(), "create registration session failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error",
			"The account was created, but sign-in failed. Try signing in.")
		return
	}

	logging.Add(r.Context(),
		slog.String("user_id", user.ID),
		slog.String("username", user.Username),
	)
	s.audit(r.Context(), user, "auth.registered", "user", user.ID, user.Username, nil, ip)
	writeJSON(w, http.StatusCreated, map[string]any{"user": user})
}

func validateDisplayName(value string) (string, error) {
	name := strings.TrimSpace(value)
	if name == "" {
		return "", errors.New("display name is required")
	}

	if utf8.RuneCountInString(name) > 64 {
		return "", errors.New("display name must be 64 characters or fewer")
	}

	return name, nil
}
