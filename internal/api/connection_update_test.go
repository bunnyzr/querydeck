package api_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestUpdateConnectionClearsCredentials(t *testing.T) {
	env := newTestEnv(t)
	admin, _ := setupAdmin(t, env)

	const secret = "pg-secret-to-clear-42"
	status, payload := admin.do(http.MethodPost, "/api/v1/connections", map[string]any{
		"name":     "Local Postgres",
		"type":     "postgres",
		"host":     "127.0.0.1",
		"port":     5432,
		"database": "app",
		"username": "postgres",
		"credentials": map[string]string{
			"password": secret,
		},
		"options": map[string]any{"sslMode": "disable"},
	})
	if status != http.StatusCreated {
		t.Fatalf("create connection: %d %s", status, payload)
	}
	connection := decode[connectionResponse](t, payload).Connection
	if !connection.HasPassword {
		t.Fatal("expected the connection to start with a stored password")
	}

	status, payload = admin.do(http.MethodPatch, "/api/v1/connections/"+connection.ID, map[string]any{
		"name":        "Local Postgres",
		"type":        "postgres",
		"host":        "127.0.0.1",
		"port":        5432,
		"database":    "app",
		"username":    "postgres",
		"credentials": map[string]any{},
		"options":     map[string]any{"sslMode": "disable"},
	})
	if status != http.StatusOK {
		t.Fatalf("clear credentials: %d %s", status, payload)
	}
	if strings.Contains(string(payload), secret) {
		t.Fatal("update response leaked the stored password")
	}
	updated := decode[connectionResponse](t, payload).Connection
	if updated.HasPassword {
		t.Fatal("expected the stored password to be cleared")
	}
}
