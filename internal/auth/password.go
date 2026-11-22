// Package auth implements password hashing and session token helpers.
package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"golang.org/x/crypto/bcrypt"
)

const (
	bcryptCost    = 12
	minPassword   = 8
	maxPassword   = 72 // bcrypt rejects inputs longer than 72 bytes
	usernameRegex = `^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$`
)

var usernamePattern = regexp.MustCompile(usernameRegex)

// NormalizeUsername lowercases and trims a username for storage and lookup.
func NormalizeUsername(username string) string {
	return strings.ToLower(strings.TrimSpace(username))
}

// ValidateUsername checks the shape of a username. Uniqueness is enforced by the store.
func ValidateUsername(username string) error {
	u := NormalizeUsername(username)
	if len(u) < 3 || len(u) > 32 {
		return errors.New("username must be between 3 and 32 characters")
	}

	if !usernamePattern.MatchString(u) {
		return errors.New("username may only contain letters, numbers, dots, dashes and underscores")
	}

	return nil
}

// ValidatePassword checks the password policy shared by every account flow.
func ValidatePassword(password string) error {
	if len(password) < minPassword {
		return fmt.Errorf("password must be at least %d characters", minPassword)
	}

	if len(password) > maxPassword {
		return fmt.Errorf("password must be at most %d bytes", maxPassword)
	}

	return nil
}

// HashPassword returns a bcrypt hash suitable for storage.
func HashPassword(password string) (string, error) {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcryptCost)
	if err != nil {
		return "", err
	}

	return string(hash), nil
}

// CheckPassword reports whether password matches the stored bcrypt hash.
func CheckPassword(hash, password string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

// NewSessionToken generates an opaque session token and its storage hash.
// Only the hash is persisted; the plaintext token lives solely in the client cookie.
func NewSessionToken() (token string, hash string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}

	token = base64.RawURLEncoding.EncodeToString(buf)
	return token, HashToken(token), nil
}

// HashToken hashes a session token for lookup in the sessions table.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
