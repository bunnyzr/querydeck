package store

import (
	"context"
	"strings"
	"time"
	"uuid"
)

// AddAudit records a platform action performed by an administrator or the
// account owner. Detail is an optional JSON document.
func (s *Store) AddAudit(ctx context.Context, event *AuditEvent) error {
	event.ID = uuid.NewV7().String()
	event.CreatedAt = time.Now().UTC()

	_, err := s.db.ExecContext(ctx, `INSERT INTO audit_events
		(id, actor_id, actor_name, action, target_type, target_id, target_name, detail, ip, request_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		event.ID, event.ActorID, event.ActorName, event.Action, event.TargetType,
		event.TargetID, event.TargetName, event.Detail, event.IP, event.RequestID,
		formatTime(event.CreatedAt),
	)
	return err
}

// ListAudit returns audit events in reverse chronological order, optionally
// filtered by actor, action, or target name.
func (s *Store) ListAudit(ctx context.Context, q string, limit, offset int) ([]AuditEvent, error) {
	args := []any{}
	where := "1 = 1"

	if strings.TrimSpace(q) != "" {
		pattern := "%" + escapeLike(strings.TrimSpace(q)) + "%"
		where += ` AND (actor_name LIKE ? ESCAPE '\' OR action LIKE ? ESCAPE '\' OR target_name LIKE ? ESCAPE '\')`
		args = append(args, pattern, pattern, pattern)
	}

	args = append(args, limit, offset)

	rows, err := s.db.QueryContext(ctx, `SELECT
			id, actor_name, action, target_type, target_id, target_name, detail, ip, request_id, created_at
		FROM audit_events
		WHERE `+where+`
		ORDER BY created_at DESC, id DESC
		LIMIT ? OFFSET ?`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	events := make([]AuditEvent, 0)
	for rows.Next() {
		var e AuditEvent
		var createdAt string
		if err := rows.Scan(
			&e.ID, &e.ActorName, &e.Action, &e.TargetType, &e.TargetID, &e.TargetName,
			&e.Detail, &e.IP, &e.RequestID, &createdAt,
		); err != nil {
			return nil, err
		}
		e.CreatedAt = parseTime(createdAt)
		events = append(events, e)
	}

	return events, rows.Err()
}
