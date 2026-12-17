package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/bunnyzr/querydeck/internal/store"
)

func (s *Server) handleListHistory(w http.ResponseWriter, r *http.Request) {
	limit, offset := parsePagination(r, 50, 100)
	query := searchQuery(r.URL.Query().Get("q"))

	entries, err := s.store.ListHistory(r.Context(), requestUser(r).ID, query, limit+1, offset)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "list history failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load query history.")
		return
	}

	hasMore := len(entries) > limit
	if hasMore {
		entries = entries[:limit]
	}
	if entries == nil {
		entries = []store.HistoryEntry{}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"entries": entries,
		"hasMore": hasMore,
	})
}

// searchQuery bounds a history or audit search term without splitting a
// multi-byte UTF-8 sequence at the cut point.
func searchQuery(raw string) string {
	query := strings.TrimSpace(raw)
	if len(query) <= 200 {
		return query
	}

	cut := 200
	for cut > 0 && query[cut]&0xC0 == 0x80 {
		cut--
	}
	return query[:cut]
}

func (s *Server) handleClearHistory(w http.ResponseWriter, r *http.Request) {
	deleted, err := s.store.ClearHistory(r.Context(), requestUser(r).ID)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "clear history failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not clear query history.")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

type auditDTO struct {
	ID         string    `json:"id"`
	ActorName  string    `json:"actorName"`
	Action     string    `json:"action"`
	TargetType string    `json:"targetType,omitempty"`
	TargetID   string    `json:"targetId,omitempty"`
	TargetName string    `json:"targetName,omitempty"`
	Detail     any       `json:"detail,omitempty"`
	IP         string    `json:"ip,omitempty"`
	RequestID  string    `json:"requestId,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
}

func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	limit, offset := parsePagination(r, 100, 200)
	query := searchQuery(r.URL.Query().Get("q"))

	events, err := s.store.ListAudit(r.Context(), query, limit+1, offset)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "list audit events failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load audit events.")
		return
	}

	hasMore := len(events) > limit
	if hasMore {
		events = events[:limit]
	}

	items := make([]auditDTO, 0, len(events))
	for _, event := range events {
		var detail any
		if event.Detail != "" {
			if err := json.Unmarshal([]byte(event.Detail), &detail); err != nil {
				detail = event.Detail
			}
		}

		items = append(items, auditDTO{
			ID:         event.ID,
			ActorName:  event.ActorName,
			Action:     event.Action,
			TargetType: event.TargetType,
			TargetID:   event.TargetID,
			TargetName: event.TargetName,
			Detail:     detail,
			IP:         event.IP,
			RequestID:  event.RequestID,
			CreatedAt:  event.CreatedAt,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"events":  items,
		"hasMore": hasMore,
	})
}
