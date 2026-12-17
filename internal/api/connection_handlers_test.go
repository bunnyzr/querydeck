package api

import (
	"testing"

	"github.com/bunnyzr/querydeck/internal/drivers"
	"github.com/bunnyzr/querydeck/internal/store"
)

func TestResolveTestConnectionSpecUsesStoredDefaults(t *testing.T) {
	conn := &store.Connection{
		ID:       "conn-1",
		Type:     string(drivers.SourcePostgres),
		Host:     "db.internal",
		Port:     5432,
		Database: "app",
		Username: "postgres",
	}
	storedCredentials := drivers.Credentials{Password: "stored-secret"}
	storedOptions := map[string]any{"sslMode": "disable"}

	spec := resolveTestConnectionSpec(testConnectionInput{
		ID:   conn.ID,
		Type: string(drivers.SourcePostgres),
	}, conn, storedCredentials, storedOptions)

	if spec.Type != drivers.SourcePostgres || spec.Host != "db.internal" || spec.Port != 5432 {
		t.Fatalf("unexpected endpoint: %+v", spec)
	}
	if spec.Database != "app" || spec.Username != "postgres" {
		t.Fatalf("expected stored database and username, got %+v", spec)
	}
	if spec.Credentials.Password != "stored-secret" {
		t.Fatalf("expected stored credentials, got %+v", spec.Credentials)
	}
	if spec.Options["sslMode"] != "disable" {
		t.Fatalf("expected stored options, got %+v", spec.Options)
	}
}

func TestResolveTestConnectionSpecHonorsExplicitEmptyValues(t *testing.T) {
	conn := &store.Connection{
		ID:       "conn-1",
		Type:     string(drivers.SourcePostgres),
		Host:     "db.internal",
		Port:     5432,
		Database: "app",
		Username: "postgres",
	}
	empty := ""

	spec := resolveTestConnectionSpec(testConnectionInput{
		ID:          conn.ID,
		Type:        string(drivers.SourcePostgres),
		Database:    &empty,
		Username:    &empty,
		Credentials: &drivers.Credentials{},
		Options:     map[string]any{"sslMode": "require"},
	}, conn, drivers.Credentials{Password: "stored-secret"}, map[string]any{"sslMode": "disable"})

	if spec.Database != "" || spec.Username != "" {
		t.Fatalf("explicit empty database/username were replaced: %+v", spec)
	}
	if spec.Credentials.Password != "" {
		t.Fatalf("explicit empty credentials were replaced: %+v", spec.Credentials)
	}
	if spec.Options["sslMode"] != "require" {
		t.Fatalf("explicit options were replaced: %+v", spec.Options)
	}
}

func TestResolveTestConnectionSpecWithoutStoredConnection(t *testing.T) {
	database := "analytics"
	username := "reader"

	spec := resolveTestConnectionSpec(testConnectionInput{
		Type:        string(drivers.SourcePostgres),
		Host:        "127.0.0.1",
		Port:        5432,
		Database:    &database,
		Username:    &username,
		Credentials: &drivers.Credentials{Password: "secret"},
	}, nil, drivers.Credentials{}, nil)

	if spec.Database != "analytics" || spec.Username != "reader" || spec.Host != "127.0.0.1" {
		t.Fatalf("unexpected new-connection spec: %+v", spec)
	}
	if spec.Credentials.Password != "secret" {
		t.Fatalf("expected supplied credentials, got %+v", spec.Credentials)
	}
}
