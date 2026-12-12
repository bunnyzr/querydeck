package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bunnyzr/querydeck/internal/api"
	"github.com/bunnyzr/querydeck/internal/config"
	"github.com/bunnyzr/querydeck/internal/drivers"
	"github.com/bunnyzr/querydeck/internal/secretbox"
	"github.com/bunnyzr/querydeck/internal/store"
)

type testEnv struct {
	server  *httptest.Server
	store   *store.Store
	manager *drivers.Manager
	dataDir string
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()

	dataDir := t.TempDir()
	st, err := store.Open(context.Background(), filepath.Join(dataDir, "platform.db"))
	if err != nil {
		t.Fatal(err)
	}

	cfg := &config.Config{
		Version:          "test",
		DataDir:          dataDir,
		DBPath:           filepath.Join(dataDir, "platform.db"),
		SecureCookies:    "false",
		QueryTimeout:     3 * time.Second,
		MaxRows:          100,
		SessionTTL:       time.Hour,
		HistoryRetention: 24 * time.Hour,
		LogLevel:         slog.LevelError,
	}

	box, err := secretbox.New(bytes.Repeat([]byte{3}, 32))
	if err != nil {
		t.Fatal(err)
	}

	manager := drivers.NewManager()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	server := api.New(cfg, st, manager, box, logger)
	ts := httptest.NewServer(server.Handler())

	t.Cleanup(func() {
		ts.Close()
		manager.Close()
		_ = st.Close()
	})

	return &testEnv{server: ts, store: st, manager: manager, dataDir: dataDir}
}

type client struct {
	t    *testing.T
	base string
	http *http.Client
}

func newClient(t *testing.T, baseURL string) *client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &client{t: t, base: baseURL, http: &http.Client{Jar: jar, Timeout: 10 * time.Second}}
}

func (c *client) request(method, path string, body any, csrf bool) (int, []byte) {
	c.t.Helper()

	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			c.t.Fatal(err)
		}
		reader = bytes.NewReader(encoded)
	}

	req, err := http.NewRequest(method, c.base+path, reader)
	if err != nil {
		c.t.Fatal(err)
	}

	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if csrf {
		req.Header.Set("X-QueryDeck-Client", "web")
	}

	resp, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()

	payload, err := io.ReadAll(resp.Body)
	if err != nil {
		c.t.Fatal(err)
	}

	return resp.StatusCode, payload
}

func (c *client) do(method, path string, body any) (int, []byte) {
	return c.request(method, path, body, true)
}

func decode[T any](t *testing.T, payload []byte) T {
	t.Helper()
	var out T
	if err := json.Unmarshal(payload, &out); err != nil {
		t.Fatalf("decode %s: %v", string(payload), err)
	}
	return out
}

type userResponse struct {
	User struct {
		ID          string `json:"id"`
		Username    string `json:"username"`
		DisplayName string `json:"displayName"`
		HasPassword bool   `json:"hasPassword"`
		Role        string `json:"role"`
		Active      bool   `json:"active"`
	} `json:"user"`
}

type connectionResponse struct {
	Connection struct {
		ID              string         `json:"id"`
		Name            string         `json:"name"`
		Type            string         `json:"type"`
		Host            string         `json:"host"`
		Port            int            `json:"port"`
		Database        string         `json:"database"`
		Username        string         `json:"username"`
		Options         map[string]any `json:"options"`
		Access          string         `json:"access"`
		OwnerName       string         `json:"ownerName"`
		GrantCount      int            `json:"grantCount"`
		HasPassword     bool           `json:"hasPassword"`
		CanEdit         bool           `json:"canEdit"`
		CanManageGrants bool           `json:"canManageGrants"`
	} `json:"connection"`
}

type connectionsResponse struct {
	Connections []struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		Access      string `json:"access"`
		OwnerName   string `json:"ownerName"`
		HasPassword bool   `json:"hasPassword"`
	} `json:"connections"`
}

func setupAdmin(t *testing.T, env *testEnv) (*client, string) {
	t.Helper()
	admin := newClient(t, env.server.URL)

	status, payload := admin.do(http.MethodGet, "/api/v1/setup/status", nil)
	if status != http.StatusOK {
		t.Fatalf("setup status: %d %s", status, payload)
	}

	status, payload = admin.do(http.MethodPost, "/api/v1/setup", map[string]string{
		"username":    "admin",
		"displayName": "Admin",
		"password":    "admin-password-1",
	})
	if status != http.StatusCreated {
		t.Fatalf("setup: %d %s", status, payload)
	}

	return admin, decode[userResponse](t, payload).User.ID
}

func TestSetupLoginAndConnectionAuthorization(t *testing.T) {
	env := newTestEnv(t)
	admin, adminID := setupAdmin(t, env)

	if status, _ := admin.do(http.MethodPost, "/api/v1/setup", map[string]string{
		"username": "other", "password": "another-password-1",
	}); status != http.StatusConflict {
		t.Fatalf("expected second setup to conflict, got %d", status)
	}

	status, payload := admin.do(http.MethodPost, "/api/v1/users", map[string]string{
		"username":    "alice",
		"displayName": "Alice Chen",
		"password":    "alice-password-1",
		"role":        "user",
	})
	if status != http.StatusCreated {
		t.Fatalf("create alice: %d %s", status, payload)
	}
	aliceID := decode[userResponse](t, payload).User.ID

	const connectionPassword = "pg-secret-xyz-42"
	status, payload = admin.do(http.MethodPost, "/api/v1/connections", map[string]any{
		"name":     "Local Postgres",
		"type":     "postgres",
		"host":     "127.0.0.1",
		"port":     1,
		"database": "app",
		"username": "postgres",
		"credentials": map[string]string{
			"password": connectionPassword,
		},
		"options": map[string]any{"sslMode": "disable"},
	})
	if status != http.StatusCreated {
		t.Fatalf("create connection: %d %s", status, payload)
	}
	if strings.Contains(string(payload), connectionPassword) {
		t.Fatal("creation response leaked the database password")
	}
	connection := decode[connectionResponse](t, payload).Connection
	if !connection.HasPassword || connection.Access != "owner" || connection.CanManageGrants != true {
		t.Fatalf("unexpected owner connection DTO: %+v", connection)
	}

	alice := newClient(t, env.server.URL)
	status, payload = alice.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "alice", "password": "alice-password-1",
	})
	if status != http.StatusOK {
		t.Fatalf("alice login: %d %s", status, payload)
	}

	status, payload = alice.do(http.MethodGet, "/api/v1/connections", nil)
	if status != http.StatusOK {
		t.Fatalf("alice list: %d %s", status, payload)
	}
	if len(decode[connectionsResponse](t, payload).Connections) != 0 {
		t.Fatal("alice should not see the admin's connection")
	}

	if status, _ = alice.do(http.MethodGet, "/api/v1/connections/"+connection.ID, nil); status != http.StatusNotFound {
		t.Fatalf("expected 404 for hidden connection, got %d", status)
	}
	if status, _ = alice.do(http.MethodPost, "/api/v1/connections/"+connection.ID+"/execute", map[string]any{
		"kind": "sql", "sql": "SELECT 1",
	}); status != http.StatusNotFound {
		t.Fatalf("expected 404 when executing hidden connection, got %d", status)
	}
	if status, _ = alice.do(http.MethodGet, "/api/v1/users", nil); status != http.StatusForbidden {
		t.Fatalf("expected 403 for admin endpoint, got %d", status)
	}

	status, payload = admin.do(http.MethodPost, "/api/v1/connections/"+connection.ID+"/grants", map[string]string{
		"userId": aliceID,
	})
	if status != http.StatusOK {
		t.Fatalf("grant: %d %s", status, payload)
	}

	status, payload = alice.do(http.MethodGet, "/api/v1/connections", nil)
	if status != http.StatusOK {
		t.Fatalf("alice list after grant: %d %s", status, payload)
	}
	shared := decode[connectionsResponse](t, payload).Connections
	if len(shared) != 1 || shared[0].Access != "granted" || shared[0].OwnerName != "" {
		t.Fatalf("unexpected shared connection DTO: %+v", shared)
	}
	if strings.Contains(string(payload), connectionPassword) {
		t.Fatal("list response leaked the database password")
	}

	status, payload = alice.do(http.MethodGet, "/api/v1/connections/"+connection.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("alice detail: %d %s", status, payload)
	}
	detail := decode[connectionResponse](t, payload).Connection
	if !detail.HasPassword || detail.CanEdit || detail.OwnerName != "" {
		t.Fatalf("unexpected shared detail DTO: %+v", detail)
	}
	if strings.Contains(string(payload), connectionPassword) {
		t.Fatal("detail response leaked the database password")
	}

	if status, _ = alice.do(http.MethodPatch, "/api/v1/connections/"+connection.ID, map[string]any{
		"name": "Hacked", "host": "127.0.0.1", "port": 1,
	}); status != http.StatusForbidden {
		t.Fatalf("expected 403 when a grantee edits, got %d", status)
	}
	if status, _ = alice.do(http.MethodGet, "/api/v1/connections/"+connection.ID+"/grants", nil); status != http.StatusForbidden {
		t.Fatalf("expected 403 for grant listing by a non-admin, got %d", status)
	}

	status, payload = alice.do(http.MethodPost, "/api/v1/connections/"+connection.ID+"/execute", map[string]any{
		"kind": "sql", "sql": "SELECT 1",
	})
	if status != http.StatusBadGateway {
		t.Fatalf("expected 502 for unreachable database, got %d %s", status, payload)
	}
	if strings.Contains(string(payload), connectionPassword) {
		t.Fatal("execution error leaked the database password")
	}

	status, payload = alice.do(http.MethodGet, "/api/v1/history", nil)
	if status != http.StatusOK {
		t.Fatalf("history: %d %s", status, payload)
	}
	var history struct {
		Entries []struct {
			Status    string `json:"status"`
			Statement string `json:"statement"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(payload, &history); err != nil {
		t.Fatal(err)
	}
	if len(history.Entries) != 1 || history.Entries[0].Status != "error" || !strings.Contains(history.Entries[0].Statement, "SELECT 1") {
		t.Fatalf("unexpected history: %+v", history.Entries)
	}

	if status, _ = admin.do(http.MethodDelete, "/api/v1/connections/"+connection.ID+"/grants/"+aliceID, nil); status != http.StatusNoContent {
		t.Fatalf("revoke: expected 204, got %d", status)
	}
	if status, _ = alice.do(http.MethodGet, "/api/v1/connections/"+connection.ID, nil); status != http.StatusNotFound {
		t.Fatalf("expected 404 after revoke, got %d", status)
	}

	// Disable the account and confirm its session is invalidated.
	status, payload = admin.do(http.MethodPatch, "/api/v1/users/"+aliceID, map[string]any{"active": false})
	if status != http.StatusOK {
		t.Fatalf("disable: %d %s", status, payload)
	}
	if status, _ = alice.do(http.MethodGet, "/api/v1/auth/me", nil); status != http.StatusUnauthorized {
		t.Fatalf("expected disabled session to be rejected, got %d", status)
	}
	if status, _ = newClient(t, env.server.URL).do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "alice", "password": "alice-password-1",
	}); status != http.StatusUnauthorized {
		t.Fatalf("expected disabled login to fail, got %d", status)
	}

	// Password reset revokes sessions and changes the password.
	status, payload = admin.do(http.MethodPatch, "/api/v1/users/"+aliceID, map[string]any{"active": true})
	if status != http.StatusOK {
		t.Fatalf("enable: %d %s", status, payload)
	}
	alice = newClient(t, env.server.URL)
	status, _ = alice.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "alice", "password": "alice-password-1",
	})
	if status != http.StatusOK {
		t.Fatalf("alice login after enable: %d", status)
	}
	status, payload = admin.do(http.MethodPost, "/api/v1/users/"+aliceID+"/password", map[string]string{
		"password": "new-alice-password-1",
	})
	if status != http.StatusNoContent {
		t.Fatalf("reset password: %d %s", status, payload)
	}
	if status, _ = alice.do(http.MethodGet, "/api/v1/auth/me", nil); status != http.StatusUnauthorized {
		t.Fatalf("expected password reset to revoke sessions, got %d", status)
	}
	alice = newClient(t, env.server.URL)
	if status, _ = alice.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "alice", "password": "new-alice-password-1",
	}); status != http.StatusOK {
		t.Fatalf("login with reset password: %d", status)
	}

	// Self-service protections.
	if status, _ = admin.do(http.MethodPatch, "/api/v1/users/"+adminID, map[string]any{"role": "user"}); status != http.StatusBadRequest {
		t.Fatalf("expected self role change to be rejected, got %d", status)
	}
	if status, _ = admin.do(http.MethodPatch, "/api/v1/users/"+adminID, map[string]any{"active": false}); status != http.StatusBadRequest {
		t.Fatalf("expected self disable to be rejected, got %d", status)
	}

	status, payload = admin.do(http.MethodGet, "/api/v1/connections", nil)
	if status != http.StatusOK {
		t.Fatalf("admin list: %d %s", status, payload)
	}
	adminList := decode[connectionsResponse](t, payload).Connections
	if len(adminList) != 1 || adminList[0].OwnerName == "" {
		t.Fatalf("admin should see owner metadata: %+v", adminList)
	}

	// A full update without credentials must preserve the stored secret.
	status, payload = admin.do(http.MethodPatch, "/api/v1/connections/"+connection.ID, map[string]any{
		"name":     "Local Postgres",
		"host":     "127.0.0.1",
		"port":     1,
		"database": "app",
		"username": "postgres",
		"options":  map[string]any{"sslMode": "disable"},
	})
	if status != http.StatusOK {
		t.Fatalf("update without credentials: %d %s", status, payload)
	}
	if !decode[connectionResponse](t, payload).Connection.HasPassword {
		t.Fatal("credentials were dropped by an update that did not include them")
	}

	status, payload = admin.do(http.MethodPatch, "/api/v1/connections/"+connection.ID, map[string]any{
		"name": "Local Postgres", "type": "redis", "host": "127.0.0.1", "port": 1,
	})
	if status != http.StatusBadRequest || !strings.Contains(string(payload), "type_immutable") {
		t.Fatalf("expected immutable type rejection, got %d %s", status, payload)
	}

	// A non-admin owner can manage their own connection but never its grants.
	status, payload = alice.do(http.MethodPost, "/api/v1/connections", map[string]any{
		"name": "Alice Cache", "type": "redis", "host": "127.0.0.1", "port": 1,
		"options": map[string]any{"db": 0},
	})
	if status != http.StatusCreated {
		t.Fatalf("alice create connection: %d %s", status, payload)
	}
	aliceConnection := decode[connectionResponse](t, payload).Connection
	if aliceConnection.Access != "owner" || !aliceConnection.CanEdit || aliceConnection.CanManageGrants {
		t.Fatalf("unexpected non-admin owner DTO: %+v", aliceConnection)
	}
	if status, _ = alice.do(http.MethodGet, "/api/v1/connections/"+aliceConnection.ID+"/grants", nil); status != http.StatusForbidden {
		t.Fatalf("expected 403 for owner grant listing, got %d", status)
	}

	// Self-service password change keeps this session alive and revokes others.
	status, payload = alice.do(http.MethodPost, "/api/v1/auth/password", map[string]string{
		"currentPassword": "new-alice-password-1",
		"newPassword":     "changed-alice-password-1",
	})
	if status != http.StatusNoContent {
		t.Fatalf("change password: %d %s", status, payload)
	}
	if status, _ = alice.do(http.MethodGet, "/api/v1/auth/me", nil); status != http.StatusOK {
		t.Fatalf("current session should survive password change, got %d", status)
	}

	oldPasswordClient := newClient(t, env.server.URL)
	if status, _ = oldPasswordClient.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "alice", "password": "new-alice-password-1",
	}); status != http.StatusUnauthorized {
		t.Fatalf("expected old password to fail, got %d", status)
	}
	freshAlice := newClient(t, env.server.URL)
	if status, _ = freshAlice.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "alice", "password": "changed-alice-password-1",
	}); status != http.StatusOK {
		t.Fatalf("expected new password to work, got %d", status)
	}
	if status, _ = freshAlice.do(http.MethodPost, "/api/v1/auth/logout", nil); status != http.StatusNoContent {
		t.Fatalf("logout: %d", status)
	}
	if status, _ = freshAlice.do(http.MethodGet, "/api/v1/auth/me", nil); status != http.StatusUnauthorized {
		t.Fatalf("expected logout to clear the session, got %d", status)
	}

	if status, _ = alice.do(http.MethodDelete, "/api/v1/history", nil); status != http.StatusOK {
		t.Fatalf("clear history: %d", status)
	}
	status, payload = alice.do(http.MethodGet, "/api/v1/history", nil)
	if status != http.StatusOK || !strings.Contains(string(payload), `"entries":[]`) {
		t.Fatalf("expected empty history after clear: %d %s", status, payload)
	}

	status, payload = admin.do(http.MethodGet, "/api/v1/audit", nil)
	if status != http.StatusOK {
		t.Fatalf("audit: %d %s", status, payload)
	}
	if !strings.Contains(string(payload), "connection.created") ||
		!strings.Contains(string(payload), "connection.grant_added") {
		t.Fatalf("audit log is missing expected events: %s", payload)
	}

	if status, _ = newClient(t, env.server.URL).do(http.MethodGet, "/api/v1/connections", nil); status != http.StatusUnauthorized {
		t.Fatalf("expected unauthenticated access to be rejected, got %d", status)
	}

	// The plaintext database password must not be recoverable from platform files.
	err := filepath.Walk(env.dataDir, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		contents, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		if bytes.Contains(contents, []byte(connectionPassword)) {
			t.Fatalf("plaintext password found in %s", path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestCSRFProtection(t *testing.T) {
	env := newTestEnv(t)

	unauth := newClient(t, env.server.URL)
	if status, _ := unauth.request(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": "admin", "password": "whatever",
	}, false); status != http.StatusForbidden {
		t.Fatalf("expected missing client header to be rejected, got %d", status)
	}

	req, err := http.NewRequest(http.MethodPost, env.server.URL+"/api/v1/auth/login",
		strings.NewReader(`{"username":"admin","password":"whatever"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-QueryDeck-Client", "web")
	req.Header.Set("Origin", "https://evil.example")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected cross-origin request to be rejected, got %d", resp.StatusCode)
	}

	// Same-origin requests reach the handler (and fail authentication normally).
	req, err = http.NewRequest(http.MethodPost, env.server.URL+"/api/v1/auth/login",
		strings.NewReader(`{"username":"admin","password":"whatever"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-QueryDeck-Client", "web")
	req.Header.Set("Origin", env.server.URL)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected same-origin login attempt to reach auth, got %d", resp.StatusCode)
	}

	// Security headers and health endpoint.
	health, err := http.Get(env.server.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = health.Body.Close() }()
	if health.StatusCode != http.StatusOK {
		t.Fatalf("health: %d", health.StatusCode)
	}
	if health.Header.Get("Content-Security-Policy") == "" {
		t.Fatal("expected a content security policy header")
	}
}

func TestLoginRateLimit(t *testing.T) {
	env := newTestEnv(t)
	setupAdmin(t, env)

	client := newClient(t, env.server.URL)
	status := 0
	for range 6 {
		status, _ = client.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
			"username": "admin", "password": "wrong-password",
		})
	}

	if status != http.StatusTooManyRequests {
		t.Fatalf("expected rate limiting after repeated failures, got %d", status)
	}
}

func TestUpdateRowValidation(t *testing.T) {
	env := newTestEnv(t)
	admin, _ := setupAdmin(t, env)

	const connectionPassword = "pg-secret-xyz-42"
	status, payload := admin.do(http.MethodPost, "/api/v1/connections", map[string]any{
		"name":        "Local Postgres",
		"type":        "postgres",
		"host":        "127.0.0.1",
		"port":        1,
		"database":    "app",
		"username":    "postgres",
		"credentials": map[string]string{"password": connectionPassword},
		"options":     map[string]any{"sslMode": "disable"},
	})
	if status != http.StatusCreated {
		t.Fatalf("create connection: %d %s", status, payload)
	}
	connectionID := decode[connectionResponse](t, payload).Connection.ID
	rowsPath := "/api/v1/connections/" + connectionID + "/rows"

	rowBody := func(overrides map[string]any) map[string]any {
		body := map[string]any{
			"schema":   "public",
			"table":    "orders",
			"key":      []map[string]any{{"column": "id", "value": 1}},
			"column":   "label",
			"value":    "new",
			"original": "old",
		}
		maps.Copy(body, overrides)
		return body
	}

	anonymous := newClient(t, env.server.URL)
	if status, _ := anonymous.do(http.MethodPatch, rowsPath, rowBody(nil)); status != http.StatusUnauthorized {
		t.Fatalf("expected 401 for an anonymous row update, got %d", status)
	}

	cases := []struct {
		name string
		body map[string]any
	}{
		{"empty key", rowBody(map[string]any{"key": []any{}})},
		{"numeric value", rowBody(map[string]any{"value": 5})},
		{"unknown field", rowBody(map[string]any{"unexpected": true})},
	}
	for _, testCase := range cases {
		if status, payload := admin.do(http.MethodPatch, rowsPath, testCase.body); status != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d %s", testCase.name, status, payload)
		}
	}

	// A valid update reaches the driver and fails cleanly when the server is
	// unreachable; no secret may appear in the error.
	status, payload = admin.do(http.MethodPatch, rowsPath, rowBody(nil))
	if status != http.StatusBadGateway {
		t.Fatalf("expected 502 for an unreachable database, got %d %s", status, payload)
	}
	if strings.Contains(string(payload), connectionPassword) {
		t.Fatal("row update error leaked the database password")
	}

	// Non-SQL connections reject row edits before any connection attempt.
	status, payload = admin.do(http.MethodPost, "/api/v1/connections", map[string]any{
		"name":    "Cache",
		"type":    "redis",
		"host":    "127.0.0.1",
		"port":    6379,
		"options": map[string]any{},
	})
	if status != http.StatusCreated {
		t.Fatalf("create redis connection: %d %s", status, payload)
	}
	redisID := decode[connectionResponse](t, payload).Connection.ID

	status, payload = admin.do(http.MethodPatch, "/api/v1/connections/"+redisID+"/rows", rowBody(nil))
	var apiError struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(payload, &apiError); err != nil {
		t.Fatal(err)
	}
	if status != http.StatusBadRequest || apiError.Error.Code != "row_not_editable" {
		t.Fatalf("expected row_not_editable for redis, got %d %s", status, payload)
	}

	insertBody := func(overrides map[string]any) map[string]any {
		body := map[string]any{
			"schema": "public",
			"table":  "orders",
			"values": []map[string]any{{"column": "label", "value": "new"}},
		}
		maps.Copy(body, overrides)
		return body
	}

	if status, _ := anonymous.do(http.MethodPost, rowsPath, insertBody(nil)); status != http.StatusUnauthorized {
		t.Fatalf("expected 401 for an anonymous row insert, got %d", status)
	}

	if status, payload := admin.do(http.MethodPost, rowsPath, insertBody(map[string]any{
		"values": []map[string]any{{"column": "label", "value": 5}},
	})); status != http.StatusBadRequest {
		t.Fatalf("numeric insert value: expected 400, got %d %s", status, payload)
	}

	status, payload = admin.do(http.MethodPost, rowsPath, insertBody(nil))
	if status != http.StatusBadGateway {
		t.Fatalf("expected 502 for an unreachable database, got %d %s", status, payload)
	}
	if strings.Contains(string(payload), connectionPassword) {
		t.Fatal("row insert error leaked the database password")
	}

	status, payload = admin.do(http.MethodPost, "/api/v1/connections/"+redisID+"/rows", insertBody(nil))
	if err := json.Unmarshal(payload, &apiError); err != nil {
		t.Fatal(err)
	}
	if status != http.StatusBadRequest || apiError.Error.Code != "row_not_editable" {
		t.Fatalf("expected row_not_editable for redis insert, got %d %s", status, payload)
	}

	deleteBody := func(overrides map[string]any) map[string]any {
		body := map[string]any{
			"schema": "public",
			"table":  "orders",
			"keys": [][]map[string]any{
				{{"column": "id", "value": 1}},
			},
		}
		maps.Copy(body, overrides)
		return body
	}

	if status, _ := anonymous.do(http.MethodDelete, rowsPath, deleteBody(nil)); status != http.StatusUnauthorized {
		t.Fatalf("expected 401 for an anonymous row delete, got %d", status)
	}

	for _, testCase := range []struct {
		name string
		body map[string]any
	}{
		{"empty keys", deleteBody(map[string]any{"keys": []any{}})},
		{"empty key columns", deleteBody(map[string]any{"keys": [][]map[string]any{{}}})},
		{"missing key value", deleteBody(map[string]any{
			"keys": [][]map[string]any{{{"column": "id"}}},
		})},
	} {
		if status, payload := admin.do(http.MethodDelete, rowsPath, testCase.body); status != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d %s", testCase.name, status, payload)
		}
	}

	status, payload = admin.do(http.MethodDelete, rowsPath, deleteBody(nil))
	if status != http.StatusBadGateway {
		t.Fatalf("expected 502 for an unreachable database, got %d %s", status, payload)
	}
	if strings.Contains(string(payload), connectionPassword) {
		t.Fatal("row delete error leaked the database password")
	}

	status, payload = admin.do(http.MethodDelete, "/api/v1/connections/"+redisID+"/rows", deleteBody(nil))
	if err := json.Unmarshal(payload, &apiError); err != nil {
		t.Fatal(err)
	}
	if status != http.StatusBadRequest || apiError.Error.Code != "row_not_editable" {
		t.Fatalf("expected row_not_editable for redis delete, got %d %s", status, payload)
	}
}

func TestPasswordlessRegistrationAndUserDeletion(t *testing.T) {
	env := newTestEnv(t)

	// Registration is unavailable before the first administrator exists.
	if status, _ := newClient(t, env.server.URL).do(http.MethodPost, "/api/v1/auth/register",
		map[string]string{"username": "early", "password": "early-password-1"}); status != http.StatusConflict {
		t.Fatalf("expected setup_required before setup, got %d", status)
	}

	// The first administrator can be created without a password.
	admin := newClient(t, env.server.URL)
	status, payload := admin.do(http.MethodPost, "/api/v1/setup", map[string]string{
		"username": "root", "displayName": "Root",
	})
	if status != http.StatusCreated {
		t.Fatalf("passwordless setup: %d %s", status, payload)
	}
	adminUser := decode[userResponse](t, payload).User
	if adminUser.HasPassword {
		t.Fatal("setup without a password should create a passwordless administrator")
	}

	// The administrator signs in with only the username.
	passwordless := newClient(t, env.server.URL)
	if status, payload := passwordless.do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"username": "root"}); status != http.StatusOK {
		t.Fatalf("passwordless login: %d %s", status, payload)
	}
	if status, _ := newClient(t, env.server.URL).do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"username": "root", "password": "wrong"}); status != http.StatusUnauthorized {
		t.Fatalf("a passwordless account must reject a non-empty password, got %d", status)
	}

	// A visitor registers a regular account and is signed in automatically.
	ada := newClient(t, env.server.URL)
	status, payload = ada.do(http.MethodPost, "/api/v1/auth/register", map[string]string{
		"username": "ada", "displayName": "Ada", "password": "ada-password-1",
	})
	if status != http.StatusCreated {
		t.Fatalf("register: %d %s", status, payload)
	}
	adaUser := decode[userResponse](t, payload).User
	if adaUser.Role != "user" || !adaUser.HasPassword {
		t.Fatalf("unexpected registered user: %+v", adaUser)
	}
	if status, _ := ada.do(http.MethodGet, "/api/v1/auth/me", nil); status != http.StatusOK {
		t.Fatalf("registration should start a session, got %d", status)
	}
	if status, _ := newClient(t, env.server.URL).do(http.MethodPost, "/api/v1/auth/register", map[string]string{
		"username": "ada", "password": "ada-password-1",
	}); status != http.StatusConflict {
		t.Fatalf("duplicate registration should conflict, got %d", status)
	}

	// Ada creates a connection so the deletion path can be checked.
	status, payload = ada.do(http.MethodPost, "/api/v1/connections", map[string]any{
		"name": "Ada Cache", "type": "redis", "host": "127.0.0.1", "port": 6379,
		"options": map[string]any{},
	})
	if status != http.StatusCreated {
		t.Fatalf("create connection: %d %s", status, payload)
	}
	connectionID := decode[connectionResponse](t, payload).Connection.ID

	// An administrator clears a regular user's password; the user's sessions die
	// and the account becomes passwordless.
	status, payload = admin.do(http.MethodPost, "/api/v1/users/"+adaUser.ID+"/password",
		map[string]string{"password": ""})
	if status != http.StatusNoContent {
		t.Fatalf("clear password: %d %s", status, payload)
	}
	if status, _ := ada.do(http.MethodGet, "/api/v1/auth/me", nil); status != http.StatusUnauthorized {
		t.Fatalf("clearing a password should revoke sessions, got %d", status)
	}

	fresh := newClient(t, env.server.URL)
	if status, payload := fresh.do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"username": "ada"}); status != http.StatusOK {
		t.Fatalf("login after clearing password: %d %s", status, payload)
	}
	if status, _ := newClient(t, env.server.URL).do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"username": "ada", "password": "ada-password-1"}); status != http.StatusUnauthorized {
		t.Fatalf("the cleared account should reject the old password, got %d", status)
	}

	// The user sets a password without proving a previous one.
	status, payload = fresh.do(http.MethodPost, "/api/v1/auth/password", map[string]string{
		"currentPassword": "", "newPassword": "ada-new-password-1",
	})
	if status != http.StatusNoContent {
		t.Fatalf("set password without a current one: %d %s", status, payload)
	}
	if status, _ := fresh.do(http.MethodGet, "/api/v1/auth/me", nil); status != http.StatusOK {
		t.Fatalf("the current session should survive a password change, got %d", status)
	}
	if status, _ := newClient(t, env.server.URL).do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"username": "ada", "password": "ada-new-password-1"}); status != http.StatusOK {
		t.Fatalf("login with the new password failed: %d", status)
	}
	if status, _ := newClient(t, env.server.URL).do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"username": "ada"}); status != http.StatusUnauthorized {
		t.Fatalf("an account with a password must reject an empty one, got %d", status)
	}

	// The user can remove their own password.
	status, payload = fresh.do(http.MethodPost, "/api/v1/auth/password", map[string]string{
		"currentPassword": "ada-new-password-1", "newPassword": "",
	})
	if status != http.StatusNoContent {
		t.Fatalf("remove own password: %d %s", status, payload)
	}
	if status, _ := newClient(t, env.server.URL).do(http.MethodPost, "/api/v1/auth/login",
		map[string]string{"username": "ada"}); status != http.StatusOK {
		t.Fatalf("login after removing password failed: %d", status)
	}

	// Another administrator's password can't be cleared through the reset route.
	status, payload = admin.do(http.MethodPost, "/api/v1/users", map[string]string{
		"username": "second-admin", "displayName": "Second Admin",
		"password": "second-admin-password-1", "role": "admin",
	})
	if status != http.StatusCreated {
		t.Fatalf("create second admin: %d %s", status, payload)
	}
	secondAdminID := decode[userResponse](t, payload).User.ID
	if status, _ := admin.do(http.MethodPost, "/api/v1/users/"+secondAdminID+"/password",
		map[string]string{"password": ""}); status != http.StatusBadRequest {
		t.Fatalf("expected an administrator password clear to be rejected, got %d", status)
	}

	// An administrator can't delete their own account.
	if status, _ := admin.do(http.MethodDelete, "/api/v1/users/"+adminUser.ID, nil); status != http.StatusBadRequest {
		t.Fatalf("expected self-deletion to be rejected, got %d", status)
	}

	// Deleting a user removes the account, transfers connections, and kills the
	// user's sessions.
	if status, payload := admin.do(http.MethodDelete, "/api/v1/users/"+adaUser.ID, nil); status != http.StatusNoContent {
		t.Fatalf("delete user: %d %s", status, payload)
	}
	if status, _ := fresh.do(http.MethodGet, "/api/v1/auth/me", nil); status != http.StatusUnauthorized {
		t.Fatalf("deleted user session should be rejected, got %d", status)
	}

	connection, err := env.store.GetConnection(context.Background(), connectionID)
	if err != nil {
		t.Fatalf("load transferred connection: %v", err)
	}
	if connection.OwnerID != adminUser.ID {
		t.Fatalf("expected the connection to transfer to the administrator, got owner %q", connection.OwnerID)
	}

	status, payload = admin.do(http.MethodGet, "/api/v1/users", nil)
	if status != http.StatusOK {
		t.Fatalf("list users: %d %s", status, payload)
	}
	var listed struct {
		Users []struct {
			ID       string `json:"id"`
			Username string `json:"username"`
		} `json:"users"`
	}
	if err := json.Unmarshal(payload, &listed); err != nil {
		t.Fatal(err)
	}
	for _, user := range listed.Users {
		if user.ID == adaUser.ID {
			t.Fatal("deleted user still appears in the user list")
		}
	}
}
