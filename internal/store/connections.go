package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
	"uuid"
)

const connectionColumns = `id, name, type, host, port, database_name, username, secret, options, owner_id, created_at, updated_at`

func scanConnection(row interface{ Scan(...any) error }) (*Connection, error) {
	var c Connection
	var createdAt, updatedAt string

	err := row.Scan(
		&c.ID, &c.Name, &c.Type, &c.Host, &c.Port, &c.Database, &c.Username, &c.Secret,
		&c.Options, &c.OwnerID, &createdAt, &updatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}

	if err != nil {
		return nil, err
	}

	c.CreatedAt = parseTime(createdAt)
	c.UpdatedAt = parseTime(updatedAt)
	return &c, nil
}

// CreateConnection stores a new connection owned by the current user and
// returns it with generated identifiers.
func (s *Store) CreateConnection(ctx context.Context, c *Connection) (*Connection, error) {
	c.ID = uuid.NewV7().String()
	now := time.Now().UTC()
	c.CreatedAt = now
	c.UpdatedAt = now

	_, err := s.db.ExecContext(ctx, `INSERT INTO connections
		(id, name, type, host, port, database_name, username, secret, options, owner_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		c.ID, c.Name, c.Type, c.Host, c.Port, c.Database, c.Username, c.Secret, c.Options, c.OwnerID,
		formatTime(now), formatTime(now),
	)
	if err != nil {
		return nil, err
	}

	return c, nil
}

// GetConnection loads a connection including its encrypted secret.
func (s *Store) GetConnection(ctx context.Context, id string) (*Connection, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+connectionColumns+` FROM connections WHERE id = ?`, id)
	return scanConnection(row)
}

// UpdateConnection updates editable fields. The source type is immutable.
func (s *Store) UpdateConnection(ctx context.Context, c *Connection) (*Connection, error) {
	now := time.Now().UTC()
	c.UpdatedAt = now

	result, err := s.db.ExecContext(ctx, `UPDATE connections SET
		name = ?, host = ?, port = ?, database_name = ?, username = ?, secret = ?, options = ?, updated_at = ?
		WHERE id = ?`,
		c.Name, c.Host, c.Port, c.Database, c.Username, c.Secret, c.Options,
		formatTime(now), c.ID,
	)
	if err != nil {
		return nil, err
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return nil, err
	}

	if affected == 0 {
		return nil, ErrNotFound
	}

	return c, nil
}

func (s *Store) DeleteConnection(ctx context.Context, id string) error {
	result, err := s.db.ExecContext(ctx, `DELETE FROM connections WHERE id = ?`, id)
	if err != nil {
		return err
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}

	if affected == 0 {
		return ErrNotFound
	}

	return nil
}

// ListConnectionsForUser returns connections the user owns or was granted.
func (s *Store) ListConnectionsForUser(ctx context.Context, userID string) ([]ConnectionListItem, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT
			c.id, c.name, c.type, c.host, c.port, c.database_name, c.username, c.secret, c.options,
			c.owner_id, c.created_at, c.updated_at,
			'', '', 0,
			CASE WHEN c.owner_id = ? THEN 'owner' ELSE 'granted' END
		FROM connections c
		WHERE c.owner_id = ? OR EXISTS (
			SELECT 1 FROM connection_grants g WHERE g.connection_id = c.id AND g.user_id = ?
		)
		ORDER BY CASE WHEN c.owner_id = ? THEN 0 ELSE 1 END, c.name COLLATE NOCASE`,
		userID, userID, userID, userID,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	return scanConnectionList(rows)
}

// ListAllConnections returns every connection with owner and grant metadata.
// Access is reported as owner for the caller's own connections and admin for
// the rest; the caller must be an administrator.
func (s *Store) ListAllConnections(ctx context.Context, userID string) ([]ConnectionListItem, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT
			c.id, c.name, c.type, c.host, c.port, c.database_name, c.username, c.secret, c.options,
			c.owner_id, c.created_at, c.updated_at,
			u.username, u.display_name,
			(SELECT COUNT(*) FROM connection_grants g WHERE g.connection_id = c.id),
			CASE WHEN c.owner_id = ? THEN 'owner' ELSE 'admin' END
		FROM connections c
		JOIN users u ON u.id = c.owner_id
		ORDER BY c.name COLLATE NOCASE, u.display_name COLLATE NOCASE`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	return scanConnectionList(rows)
}

func scanConnectionList(rows *sql.Rows) ([]ConnectionListItem, error) {
	items := make([]ConnectionListItem, 0)
	for rows.Next() {
		var item ConnectionListItem
		var createdAt, updatedAt, access string

		if err := rows.Scan(
			&item.ID, &item.Name, &item.Type, &item.Host, &item.Port, &item.Database, &item.Username,
			&item.Secret, &item.Options, &item.OwnerID, &createdAt, &updatedAt,
			&item.OwnerUsername, &item.OwnerName, &item.GrantCount, &access,
		); err != nil {
			return nil, err
		}

		item.CreatedAt = parseTime(createdAt)
		item.UpdatedAt = parseTime(updatedAt)
		item.Access = Access(access)
		items = append(items, item)
	}

	return items, rows.Err()
}

func (s *Store) HasGrant(ctx context.Context, connectionID, userID string) (bool, error) {
	var count int
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM connection_grants WHERE connection_id = ? AND user_id = ?`,
		connectionID, userID,
	).Scan(&count)
	return count > 0, err
}

// ListGrants returns the users currently allowed to access a connection.
func (s *Store) ListGrants(ctx context.Context, connectionID string) ([]Grant, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT
			g.user_id, u.username, u.display_name, g.granted_by, COALESCE(gu.display_name, ''), g.created_at
		FROM connection_grants g
		JOIN users u ON u.id = g.user_id
		LEFT JOIN users gu ON gu.id = g.granted_by
		WHERE g.connection_id = ?
		ORDER BY u.display_name COLLATE NOCASE, u.username`,
		connectionID,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	grants := make([]Grant, 0)
	for rows.Next() {
		var g Grant
		var createdAt string
		if err := rows.Scan(&g.UserID, &g.Username, &g.DisplayName, &g.GrantedBy, &g.GrantedByName, &createdAt); err != nil {
			return nil, err
		}
		g.ConnectionID = connectionID
		g.CreatedAt = parseTime(createdAt)
		grants = append(grants, g)
	}

	return grants, rows.Err()
}

// AddGrant is idempotent: it reports whether a new grant was inserted.
func (s *Store) AddGrant(ctx context.Context, connectionID, userID, grantedBy string) (bool, error) {
	result, err := s.db.ExecContext(ctx, `INSERT INTO connection_grants
		(connection_id, user_id, granted_by, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(connection_id, user_id) DO NOTHING`,
		connectionID, userID, grantedBy, nowString(),
	)
	if err != nil {
		return false, err
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return false, err
	}

	return affected > 0, nil
}

func (s *Store) RemoveGrant(ctx context.Context, connectionID, userID string) (bool, error) {
	result, err := s.db.ExecContext(ctx,
		`DELETE FROM connection_grants WHERE connection_id = ? AND user_id = ?`,
		connectionID, userID,
	)
	if err != nil {
		return false, err
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return false, err
	}

	return affected > 0, nil
}

func (s *Store) CountGrants(ctx context.Context, connectionID string) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM connection_grants WHERE connection_id = ?`, connectionID,
	).Scan(&count)
	return count, err
}
