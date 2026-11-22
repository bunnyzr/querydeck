package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// CreateSession persists a hashed session token.
func (s *Store) CreateSession(ctx context.Context, session Session) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO sessions
		(token_hash, user_id, created_at, last_seen_at, expires_at, user_agent, ip)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
		session.TokenHash, session.UserID,
		formatTime(session.CreatedAt),
		formatTime(session.LastSeenAt),
		formatTime(session.ExpiresAt),
		session.UserAgent, session.IP,
	)
	return err
}

// LookupSession finds an unexpired session and its user.
func (s *Store) LookupSession(ctx context.Context, tokenHash string) (*Session, *User, error) {
	row := s.db.QueryRowContext(ctx, `SELECT
			s.token_hash, s.user_id, s.created_at, s.last_seen_at, s.expires_at, s.user_agent, s.ip,
			u.id, u.username, u.display_name, u.password_hash, u.role, u.active, u.created_at, u.updated_at
		FROM sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ? AND s.expires_at > ?`,
		tokenHash, nowString(),
	)

	var session Session
	var user User
	var role string
	var active int
	var createdAt, lastSeen, expiresAt, userCreated, userUpdated string

	err := row.Scan(
		&session.TokenHash, &session.UserID, &createdAt, &lastSeen, &expiresAt, &session.UserAgent, &session.IP,
		&user.ID, &user.Username, &user.DisplayName, &user.PasswordHash, &role, &active, &userCreated, &userUpdated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrNotFound
	}

	if err != nil {
		return nil, nil, err
	}

	session.CreatedAt = parseTime(createdAt)
	session.LastSeenAt = parseTime(lastSeen)
	session.ExpiresAt = parseTime(expiresAt)
	user.HasPassword = user.PasswordHash != ""
	user.Role = Role(role)
	user.Active = active != 0
	user.CreatedAt = parseTime(userCreated)
	user.UpdatedAt = parseTime(userUpdated)

	return &session, &user, nil
}

// TouchSession records session activity. It is intentionally a best-effort
// update called at most once per few minutes per session.
func (s *Store) TouchSession(ctx context.Context, tokenHash string, seenAt time.Time) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?`,
		formatTime(seenAt), tokenHash,
	)
	return err
}

func (s *Store) DeleteSession(ctx context.Context, tokenHash string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
	return err
}

func (s *Store) DeleteUserSessions(ctx context.Context, userID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
	return err
}

// DeleteOtherUserSessions signs out every session for a user except keepHash.
func (s *Store) DeleteOtherUserSessions(ctx context.Context, userID, keepHash string) error {
	_, err := s.db.ExecContext(ctx,
		`DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?`, userID, keepHash,
	)
	return err
}

func (s *Store) DeleteExpiredSessions(ctx context.Context) (int64, error) {
	result, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at <= ?`, nowString())
	if err != nil {
		return 0, err
	}

	return result.RowsAffected()
}
