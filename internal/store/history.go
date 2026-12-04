package store

import (
	"context"
	"database/sql"
	"strings"
	"time"
	"uuid"
)

// AddHistory records a query execution for the current user.
func (s *Store) AddHistory(ctx context.Context, entry *HistoryEntry) error {
	entry.ID = uuid.NewV7().String()
	entry.CreatedAt = time.Now().UTC()

	_, err := s.db.ExecContext(ctx, `INSERT INTO query_history
		(id, user_id, connection_id, connection_name, source_type, database_name, statement, status, error, row_count, duration_ms, request_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.ID, entry.UserID, entry.ConnectionID, entry.ConnectionName, entry.SourceType,
		entry.Database, entry.Statement, string(entry.Status), entry.Error, entry.RowCount,
		entry.DurationMs, entry.RequestID, formatTime(entry.CreatedAt),
	)
	return err
}

// ListHistory returns the user's history in reverse chronological order. The
// query filters statements and connection names; limit and offset are applied
// after filtering.
func (s *Store) ListHistory(ctx context.Context, userID, q string, limit, offset int) ([]HistoryEntry, error) {
	args := []any{userID}
	where := `user_id = ?`

	if strings.TrimSpace(q) != "" {
		pattern := "%" + escapeLike(strings.TrimSpace(q)) + "%"
		where += ` AND (statement LIKE ? ESCAPE '\' OR connection_name LIKE ? ESCAPE '\')`
		args = append(args, pattern, pattern)
	}

	args = append(args, limit, offset)

	rows, err := s.db.QueryContext(ctx, `SELECT
			id, connection_id, connection_name, source_type, database_name, statement, status, error,
			row_count, duration_ms, request_id, created_at
		FROM query_history
		WHERE `+where+`
		ORDER BY created_at DESC, id DESC
		LIMIT ? OFFSET ?`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	entries := make([]HistoryEntry, 0)
	for rows.Next() {
		var e HistoryEntry
		var connectionID sql.NullString
		var createdAt string
		if err := rows.Scan(
			&e.ID, &connectionID, &e.ConnectionName, &e.SourceType, &e.Database,
			&e.Statement, &e.Status, &e.Error, &e.RowCount, &e.DurationMs, &e.RequestID,
			&createdAt,
		); err != nil {
			return nil, err
		}

		e.UserID = userID
		if connectionID.Valid {
			id := connectionID.String
			e.ConnectionID = &id
		}
		e.CreatedAt = parseTime(createdAt)
		entries = append(entries, e)
	}

	return entries, rows.Err()
}

// ClearHistory removes all history entries for a user and reports how many
// were deleted.
func (s *Store) ClearHistory(ctx context.Context, userID string) (int64, error) {
	result, err := s.db.ExecContext(ctx, `DELETE FROM query_history WHERE user_id = ?`, userID)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// PruneHistory deletes entries older than the cutoff.
func (s *Store) PruneHistory(ctx context.Context, before time.Time) (int64, error) {
	result, err := s.db.ExecContext(ctx,
		`DELETE FROM query_history WHERE created_at < ?`,
		formatTime(before),
	)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

func escapeLike(value string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(value)
}
