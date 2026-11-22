package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"uuid"
)

type CreateUserParams struct {
	Username     string
	DisplayName  string
	PasswordHash string
	Role         Role
}

type UserUpdate struct {
	DisplayName *string
	Role        *Role
	Active      *bool
}

// CountUsers returns the number of accounts on the platform.
func (s *Store) CountUsers(ctx context.Context) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&count)
	return count, err
}

// CountActiveAdmins is used to protect the last administrator account.
func (s *Store) CountActiveAdmins(ctx context.Context) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1`,
	).Scan(&count)
	return count, err
}

// CreateFirstAdmin creates the initial administrator only when the users table
// is empty. The count and insert share an immediate transaction, so concurrent
// setup requests cannot both succeed.
func (s *Store) CreateFirstAdmin(ctx context.Context, p CreateUserParams) (*User, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return nil, err
	}

	if count > 0 {
		return nil, ErrConflict
	}

	id := uuid.NewV7().String()
	now := nowString()
	if _, err := tx.ExecContext(ctx, `INSERT INTO users
		(id, username, display_name, password_hash, role, active, created_at, updated_at)
		VALUES (?, ?, ?, ?, 'admin', 1, ?, ?)`,
		id, p.Username, p.DisplayName, p.PasswordHash, now, now,
	); err != nil {
		return nil, fmt.Errorf("insert admin: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return s.GetUser(ctx, id)
}

// CreateUser inserts a new account. Duplicate usernames yield ErrConflict. The
// insert is refused while the user table is empty so a registration request
// can never claim the instance before the first administrator is created.
func (s *Store) CreateUser(ctx context.Context, p CreateUserParams) (*User, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return nil, err
	}
	if count == 0 {
		return nil, ErrSetupRequired
	}

	id := uuid.NewV7().String()
	now := nowString()
	_, err = tx.ExecContext(ctx, `INSERT INTO users
		(id, username, display_name, password_hash, role, active, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
		id, p.Username, p.DisplayName, p.PasswordHash, string(p.Role), now, now,
	)
	if isUniqueViolation(err) {
		return nil, ErrConflict
	}

	if err != nil {
		return nil, fmt.Errorf("insert user: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return s.GetUser(ctx, id)
}

func scanUser(row interface{ Scan(...any) error }) (*User, error) {
	var u User
	var role string
	var active int
	var createdAt, updatedAt string

	err := row.Scan(&u.ID, &u.Username, &u.DisplayName, &u.PasswordHash, &role, &active, &createdAt, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}

	if err != nil {
		return nil, err
	}

	u.HasPassword = u.PasswordHash != ""
	u.Role = Role(role)
	u.Active = active != 0
	u.CreatedAt = parseTime(createdAt)
	u.UpdatedAt = parseTime(updatedAt)
	return &u, nil
}

// GetUser loads one user by ID.
func (s *Store) GetUser(ctx context.Context, id string) (*User, error) {
	row := s.db.QueryRowContext(ctx, `SELECT id, username, display_name, password_hash, role, active, created_at, updated_at
		FROM users WHERE id = ?`, id)
	return scanUser(row)
}

// GetUserByUsername loads one user by normalized username.
func (s *Store) GetUserByUsername(ctx context.Context, username string) (*User, error) {
	row := s.db.QueryRowContext(ctx, `SELECT id, username, display_name, password_hash, role, active, created_at, updated_at
		FROM users WHERE username = ?`, username)
	return scanUser(row)
}

// ListUsers returns all accounts with administrative metadata.
func (s *Store) ListUsers(ctx context.Context) ([]AdminUser, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT
			u.id, u.username, u.display_name, u.password_hash, u.role, u.active, u.created_at, u.updated_at,
			(SELECT COUNT(*) FROM connections c WHERE c.owner_id = u.id),
			(SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id)
		FROM users u
		ORDER BY u.display_name COLLATE NOCASE, u.username`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	users := make([]AdminUser, 0)
	for rows.Next() {
		var u AdminUser
		var role string
		var active int
		var createdAt, updatedAt string
		var lastActive sql.NullString

		if err := rows.Scan(
			&u.ID, &u.Username, &u.DisplayName, &u.PasswordHash, &role, &active, &createdAt, &updatedAt,
			&u.ConnectionCount, &lastActive,
		); err != nil {
			return nil, err
		}

		u.HasPassword = u.PasswordHash != ""
		u.Role = Role(role)
		u.Active = active != 0
		u.CreatedAt = parseTime(createdAt)
		u.UpdatedAt = parseTime(updatedAt)
		if lastActive.Valid {
			last := parseTime(lastActive.String)
			u.LastActiveAt = &last
		}

		users = append(users, u)
	}

	return users, rows.Err()
}

// UpdateUser applies a partial update and returns the refreshed user.
func (s *Store) UpdateUser(ctx context.Context, id string, update UserUpdate) (*User, error) {
	set := []string{"updated_at = ?"}
	args := []any{nowString()}

	if update.DisplayName != nil {
		set = append(set, "display_name = ?")
		args = append(args, *update.DisplayName)
	}

	if update.Role != nil {
		set = append(set, "role = ?")
		args = append(args, string(*update.Role))
	}

	if update.Active != nil {
		set = append(set, "active = ?")
		if *update.Active {
			args = append(args, 1)
		} else {
			args = append(args, 0)
		}
	}

	args = append(args, id)
	result, err := s.db.ExecContext(ctx,
		`UPDATE users SET `+strings.Join(set, ", ")+` WHERE id = ?`, args...,
	)
	if err != nil {
		return nil, fmt.Errorf("update user: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return nil, err
	}

	if affected == 0 {
		return nil, ErrNotFound
	}

	return s.GetUser(ctx, id)
}

// DeleteUser removes an account. Connections owned by the account and grant
// authorship are transferred to transferTo; the account's sessions, history,
// and received grants cascade away with the row.
func (s *Store) DeleteUser(ctx context.Context, id, transferTo string) error {
	if id == transferTo {
		return ErrConflict
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	now := nowString()
	if _, err := tx.ExecContext(ctx,
		`UPDATE connections SET owner_id = ?, updated_at = ? WHERE owner_id = ?`,
		transferTo, now, id,
	); err != nil {
		return fmt.Errorf("transfer connections: %w", err)
	}

	if _, err := tx.ExecContext(ctx,
		`UPDATE connection_grants SET granted_by = ? WHERE granted_by = ?`,
		transferTo, id,
	); err != nil {
		return fmt.Errorf("transfer grants: %w", err)
	}

	result, err := tx.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("delete user: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}

	return tx.Commit()
}

// UpdatePasswordHash replaces a user's password hash.
func (s *Store) UpdatePasswordHash(ctx context.Context, id, hash string) error {
	result, err := s.db.ExecContext(ctx,
		`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`,
		hash, nowString(), id,
	)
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
