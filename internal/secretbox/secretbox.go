// Package secretbox encrypts connection credentials at rest.
package secretbox

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const versionPrefix = "v1:"

// Box encrypts and decrypts small secrets with AES-256-GCM.
type Box struct {
	aead cipher.AEAD
}

// New creates a Box from a 32-byte key.
func New(key []byte) (*Box, error) {
	if len(key) != 32 {
		return nil, fmt.Errorf("encryption key must be 32 bytes, got %d", len(key))
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}

	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}

	return &Box{aead: aead}, nil
}

// Seal encrypts plaintext and returns a versioned, URL-safe string.
func (b *Box) Seal(plaintext []byte) (string, error) {
	nonce := make([]byte, b.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}

	out := b.aead.Seal(nonce, nonce, plaintext, []byte(versionPrefix))
	return versionPrefix + base64.RawURLEncoding.EncodeToString(out), nil
}

// Open decrypts a value produced by Seal.
func (b *Box) Open(sealed string) ([]byte, error) {
	if sealed == "" {
		return nil, nil
	}

	if !strings.HasPrefix(sealed, versionPrefix) {
		return nil, errors.New("unsupported secret format")
	}

	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(sealed, versionPrefix))
	if err != nil {
		return nil, errors.New("secret is corrupted")
	}

	if len(raw) < b.aead.NonceSize() {
		return nil, errors.New("secret is corrupted")
	}

	nonce, ciphertext := raw[:b.aead.NonceSize()], raw[b.aead.NonceSize():]
	plaintext, err := b.aead.Open(nil, nonce, ciphertext, []byte(versionPrefix))
	if err != nil {
		return nil, errors.New("secret could not be decrypted; check QUERYDECK_SECRET_KEY")
	}

	return plaintext, nil
}

// LoadKey resolves the encryption key from the environment or a key file.
// It creates a key file in dataDir when no environment key is provided.
func LoadKey(dataDir, envKey string) (key []byte, source string, err error) {
	if strings.TrimSpace(envKey) != "" {
		return deriveKey(envKey), "QUERYDECK_SECRET_KEY", nil
	}

	path := filepath.Join(dataDir, "secret.key")
	raw, err := os.ReadFile(path)
	if err == nil {
		decoded, decodeErr := base64.RawStdEncoding.DecodeString(strings.TrimSpace(string(raw)))
		if decodeErr != nil || len(decoded) != 32 {
			return nil, "", fmt.Errorf("key file %s is invalid", path)
		}

		return decoded, path, nil
	}

	if !errors.Is(err, os.ErrNotExist) {
		return nil, "", fmt.Errorf("read key file: %w", err)
	}

	key = make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, "", err
	}

	if err := os.WriteFile(path, []byte(base64.RawStdEncoding.EncodeToString(key)+"\n"), 0o600); err != nil {
		return nil, "", fmt.Errorf("write key file: %w", err)
	}

	return key, path, nil
}

// deriveKey accepts a base64/hex encoded 32-byte key or derives one with SHA-256.
// Documents should use a long random value; the SHA-256 fallback keeps short
// passphrases from being rejected while still yielding a full-length key.
func deriveKey(raw string) []byte {
	raw = strings.TrimSpace(raw)
	if decoded, err := base64.StdEncoding.DecodeString(raw); err == nil && len(decoded) == 32 {
		return decoded
	}

	if decoded, err := base64.RawStdEncoding.DecodeString(raw); err == nil && len(decoded) == 32 {
		return decoded
	}

	if decoded, err := hex.DecodeString(raw); err == nil && len(decoded) == 32 {
		return decoded
	}

	sum := sha256.Sum256([]byte(raw))
	return sum[:]
}
