package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
)

type apiError struct {
	Status  int
	Code    string
	Message string
}

func (e *apiError) Error() string { return e.Message }

func newAPIError(status int, code, message string) *apiError {
	return &apiError{Status: status, Code: code, Message: message}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": message,
		},
	})
}

func writeAPIError(w http.ResponseWriter, err error) {
	if apiErr, ok := errors.AsType[*apiError](err); ok {
		writeError(w, apiErr.Status, apiErr.Code, apiErr.Message)
		return
	}

	writeError(w, http.StatusInternalServerError, "internal_error", "Something went wrong.")
}

// decodeJSON decodes exactly one JSON object and writes a helpful error response
// when the body is malformed or too large.
func decodeJSON(w http.ResponseWriter, r *http.Request, target any, maxBytes int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)

	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()

	if err := decoder.Decode(target); err != nil {
		var maxErr *http.MaxBytesError
		switch {
		case errors.As(err, &maxErr):
			writeError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Request body is too large.")
		case errors.Is(err, io.EOF):
			writeError(w, http.StatusBadRequest, "missing_body", "Request body is required.")
		default:
			writeError(w, http.StatusBadRequest, "invalid_json", "Invalid request body: "+err.Error())
		}
		return false
	}

	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid_json", "Request body must contain a single JSON object.")
		return false
	}

	return true
}

func parsePagination(r *http.Request, defaultLimit, maxLimit int) (limit int, offset int) {
	limit = defaultLimit
	offset = 0

	if value := r.URL.Query().Get("limit"); value != "" {
		if parsed, err := parsePositiveInt(value); err == nil && parsed > 0 {
			limit = parsed
		}
	}

	if value := r.URL.Query().Get("offset"); value != "" {
		if parsed, err := parsePositiveInt(value); err == nil && parsed >= 0 {
			offset = parsed
		}
	}

	if limit > maxLimit {
		limit = maxLimit
	}

	return limit, offset
}

func parsePositiveInt(value string) (int, error) {
	var result int
	for _, c := range value {
		if c < '0' || c > '9' {
			return 0, errors.New("not a number")
		}
		result = result*10 + int(c-'0')
		if result > 1<<30 {
			return 0, errors.New("number too large")
		}
	}

	if value == "" {
		return 0, errors.New("empty")
	}

	return result, nil
}

func truncateUTF8(value string, max int) string {
	if len(value) <= max {
		return value
	}

	cut := max
	for cut > 0 && value[cut]&0xC0 == 0x80 {
		cut--
	}

	return value[:cut] + "… [truncated]"
}
