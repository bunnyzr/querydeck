package drivers

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

// These tests target the local Docker databases started by
// scripts/test-integration.sh. They are skipped unless QD_TEST_LOCAL=1.
func requireLocal(t *testing.T) {
	t.Helper()
	if os.Getenv("QD_TEST_LOCAL") != "1" {
		t.Skip("set QD_TEST_LOCAL=1 to run local database integration tests")
	}
}

func integrationPassword(t *testing.T, key string) string {
	t.Helper()
	password := os.Getenv(key)
	if password == "" {
		t.Fatalf("%s is required; run scripts/test-integration.sh", key)
	}
	return password
}

func integrationContext(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func TestPostgresIntegration(t *testing.T) {
	requireLocal(t)
	ctx := integrationContext(t)

	spec := ConnSpec{
		Type:        SourcePostgres,
		Host:        "127.0.0.1",
		Port:        55432,
		Database:    "querydeck",
		Username:    "postgres",
		Credentials: Credentials{Password: integrationPassword(t, "QD_TEST_POSTGRES_PASSWORD")},
		Options:     map[string]any{"sslMode": "disable"},
	}

	driver, err := Open(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP VIEW IF EXISTS qd_driver_view;
			DROP TABLE IF EXISTS qd_driver_test;
			CREATE TABLE qd_driver_test (id serial PRIMARY KEY, label text, amount numeric(10,2));
			INSERT INTO qd_driver_test (label, amount) VALUES ('one', 1.25), ('two', 2.50), ('three', 3.75);`,
		Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil {
		t.Fatalf("execute error: %+v", response.Error)
	}
	if len(response.Results) != 4 {
		t.Fatalf("expected 4 statements, got %d", len(response.Results))
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT id, label, amount, now() AS ts FROM qd_driver_test ORDER BY id",
		Limit: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil {
		t.Fatalf("select error: %+v", response.Error)
	}
	result := response.Results[0]
	if len(result.Rows) != 2 || !result.Truncated {
		t.Fatalf("expected 2 rows and truncation, got %d rows truncated=%v", len(result.Rows), result.Truncated)
	}
	if len(result.Columns) != 4 {
		t.Fatalf("unexpected columns: %+v", result.Columns)
	}
	if result.Columns[2].Type != "numeric" {
		t.Fatalf("expected numeric column type, got %q", result.Columns[2].Type)
	}

	nodes, err := driver.Schema(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(nodes) == 0 || nodes[0].Name != "public" {
		t.Fatalf("unexpected schema roots: %+v", nodes)
	}

	tables, err := driver.Schema(ctx, []string{"public"})
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, table := range tables {
		if table.Name == "qd_driver_test" {
			found = true
		}
	}
	if !found {
		t.Fatalf("test table missing from schema: %+v", tables)
	}

	columns, err := driver.Schema(ctx, []string{"public", "qd_driver_test"})
	if err != nil {
		t.Fatal(err)
	}
	if len(columns) != 3 {
		t.Fatalf("expected 3 columns, got %+v", columns)
	}

	catalogProvider, ok := driver.(CatalogProvider)
	if !ok {
		t.Fatal("postgres driver does not implement CatalogProvider")
	}
	catalog, err := catalogProvider.Catalog(ctx, []string{"public"})
	if err != nil {
		t.Fatal(err)
	}
	if !containsString(catalog.SearchPath, "public") {
		t.Fatalf("expected public in the search path, got %+v", catalog.SearchPath)
	}
	if !containsString(catalog.SchemaNames, "public") {
		t.Fatalf("expected public in the schema names, got %+v", catalog.SchemaNames)
	}
	catalogTable := findCatalogTable(catalog, "public", "qd_driver_test")
	if catalogTable == nil || len(catalogTable.Columns) != 3 {
		t.Fatalf("test table missing from catalog: %+v", catalog)
	}

	inspector, ok := driver.(StructureInspector)
	if !ok {
		t.Fatal("postgres driver does not implement StructureInspector")
	}
	detail, err := inspector.InspectStructure(ctx, []string{"public", "qd_driver_test"})
	if err != nil {
		t.Fatal(err)
	}
	if detail == nil || detail.Kind != "table" || len(detail.Columns) != 3 {
		t.Fatalf("unexpected structure detail: %+v", detail)
	}
	if detail.Columns[0].Key != "PRI" || detail.Columns[0].Name != "id" {
		t.Fatalf("expected primary key metadata on id, got %+v", detail.Columns[0])
	}
	foundPrimaryIndex := false
	for _, index := range detail.Indexes {
		if index.Primary {
			foundPrimaryIndex = true
		}
	}
	if !foundPrimaryIndex {
		t.Fatalf("expected primary index, got %+v", detail.Indexes)
	}

	editor, ok := driver.(RowWriter)
	if !ok {
		t.Fatal("postgres driver does not implement RowWriter")
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT id, label, amount FROM qd_driver_test WHERE id = 1",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read row: %v %+v", err, response.Error)
	}
	first := response.Results[0].Rows[0]

	updated, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_driver_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "label",
		Value:  "uno",
	})
	if err != nil {
		t.Fatalf("update row: %v", err)
	}
	if updated.Value != "uno" {
		t.Fatalf("expected the stored value, got %#v", updated.Value)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_driver_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "label",
		Value:  "dos",
	})
	if err != nil || updated.Value != "dos" {
		t.Fatalf("second update: value=%#v err=%v", updated.Value, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT label FROM qd_driver_test WHERE id = 1",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read row after update: %v %+v", err, response.Error)
	}
	if value := response.Results[0].Rows[0][0]; value != "dos" {
		t.Fatalf("the second update must win, got %v", value)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_driver_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "label",
		Value:  "",
	})
	if err != nil || updated.Value != "" {
		t.Fatalf("empty string update: value=%#v err=%v", updated.Value, err)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_driver_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "amount",
		Value:  nil,
	})
	if err != nil {
		t.Fatalf("clear amount: %v", err)
	}
	if updated.Value != nil {
		t.Fatalf("expected NULL, got %#v", updated.Value)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_driver_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "amount",
		Value:  "1.25",
	})
	if err != nil || updated.Value != "1.25" {
		t.Fatalf("restore amount: value=%#v err=%v", updated.Value, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_row_time;
			CREATE TABLE qd_row_time (id int PRIMARY KEY, at timestamptz);
			INSERT INTO qd_row_time VALUES (1, '2024-01-02T03:04:05.123456Z');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create time table: %v %+v", err, response.Error)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT id, at FROM qd_row_time", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read time row: %v %+v", err, response.Error)
	}
	timeRow := response.Results[0].Rows[0]
	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_row_time"},
		Key:    []RowKey{{Column: "id", Value: timeRow[0]}},
		Column: "at",
		Value:  "2024-01-02T04:00:00Z",
	})
	if err != nil {
		t.Fatalf("update timestamptz: %v", err)
	}
	timestamp, ok := updated.Value.(string)
	if !ok || !strings.HasPrefix(timestamp, "2024-01-02T04:00:00") {
		t.Fatalf("unexpected timestamp value: %#v", updated.Value)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_row_types;
			CREATE TABLE qd_row_types (id int PRIMARY KEY, label varchar(10), day date,
				at time, flag boolean, doc jsonb);
			INSERT INTO qd_row_types VALUES
				(1, 'one', '2024-01-02', '03:04:05', true, '{"a":1}');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create type table: %v %+v", err, response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT id, label, day, at, flag, doc FROM qd_row_types", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read typed row: %v %+v", err, response.Error)
	}
	typed := response.Results[0].Rows[0]
	typedRef := RowRef{Schema: "public", Table: "qd_row_types"}
	typedKey := []RowKey{{Column: "id", Value: typed[0]}}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: typedRef, Key: typedKey, Column: "label", Value: "two",
	})
	if err != nil || updated.Value != "two" {
		t.Fatalf("update varchar: value=%#v err=%v", updated.Value, err)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: typedRef, Key: typedKey, Column: "day", Value: "2024-02-03",
	})
	if day, ok := updated.Value.(string); err != nil || !ok || !strings.HasPrefix(day, "2024-02-03") {
		t.Fatalf("update date: value=%#v err=%v", updated.Value, err)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: typedRef, Key: typedKey, Column: "at", Value: "04:05:06",
	})
	if clock, ok := updated.Value.(string); err != nil || !ok || clock != "04:05:06.000000" {
		t.Fatalf("update time: value=%#v err=%v", updated.Value, err)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: typedRef, Key: typedKey, Column: "flag", Value: "false",
	})
	if flag, ok := updated.Value.(bool); err != nil || !ok || flag {
		t.Fatalf("update boolean: value=%#v err=%v", updated.Value, err)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: typedRef, Key: typedKey, Column: "doc", Value: `{"a":2}`,
	})
	encoded, encodeErr := json.Marshal(updated.Value)
	if err != nil || encodeErr != nil || string(encoded) != `{"a":2}` {
		t.Fatalf("update jsonb: value=%#v err=%v", updated.Value, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_row_composite;
			CREATE TABLE qd_row_composite (a int, b text, label text, PRIMARY KEY (a, b));
			INSERT INTO qd_row_composite VALUES (1, 'x', 'one'), (1, 'y', 'two');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create composite table: %v %+v", err, response.Error)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: RowRef{Schema: "public", Table: "qd_row_composite"},
		Key: []RowKey{
			{Column: "a", Value: json.Number("1")},
			{Column: "b", Value: "x"},
		},
		Column: "label",
		Value:  "uno",
	})
	if err != nil || updated.Value != "uno" {
		t.Fatalf("update composite key: value=%#v err=%v", updated.Value, err)
	}

	if _, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: RowRef{Schema: "public", Table: "qd_row_composite"},
		Key: []RowKey{
			{Column: "a", Value: json.Number("1")},
			{Column: "b", Value: "missing"},
		},
		Column: "label",
		Value:  "wrong",
	}); !errors.Is(err, ErrRowConflict) {
		t.Fatalf("expected a conflict for a missing composite key, got %v", err)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: RowRef{Schema: "public", Table: "qd_row_composite"},
		Key: []RowKey{
			{Column: "a", Value: json.Number("1")},
			{Column: "b", Value: "x"},
		},
		Column: "b",
		Value:  "z",
	})
	if err != nil || updated.Value != "z" {
		t.Fatalf("update composite primary key: value=%#v err=%v", updated.Value, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT label FROM qd_row_composite WHERE a = 1 AND b = 'z'",
		Limit: 10,
	})
	if err != nil || response.Error != nil || len(response.Results[0].Rows) != 1 ||
		response.Results[0].Rows[0][0] != "uno" {
		t.Fatalf("primary-key edit did not move the row: %+v", response)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_row_insert;
			DROP TABLE IF EXISTS qd_insert_defaults;
			CREATE TABLE qd_row_insert (
				id serial PRIMARY KEY,
				label text,
				amount numeric(10,2),
				note text DEFAULT 'default-note'
			);
			CREATE TABLE qd_insert_defaults (
				id serial PRIMARY KEY,
				label text DEFAULT 'default-label'
			);`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create insert tables: %v %+v", err, response.Error)
	}

	inserted, err := editor.InsertRow(ctx, InsertRowRequest{
		Ref: RowRef{Schema: "public", Table: "qd_row_insert"},
		Values: []RowValue{
			{Column: "label", Value: "inserted"},
			{Column: "amount", Value: "7.25"},
		},
	})
	if err != nil || inserted.AffectedRows != 1 {
		t.Fatalf("insert row: affected=%d err=%v", inserted.AffectedRows, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT id, label, amount, note FROM qd_row_insert WHERE label = 'inserted'",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read inserted row: %v %+v", err, response.Error)
	}
	insertedRow := response.Results[0].Rows[0]
	if insertedRow[1] != "inserted" || insertedRow[2] != "7.25" || insertedRow[3] != "default-note" {
		t.Fatalf("unexpected inserted row: %+v", insertedRow)
	}

	if _, err := editor.InsertRow(ctx, InsertRowRequest{
		Ref: RowRef{Schema: "public", Table: "qd_row_insert"},
		Values: []RowValue{
			{Column: "label", Value: "null-amount"},
			{Column: "amount", Value: nil},
		},
	}); err != nil {
		t.Fatalf("insert NULL value: %v", err)
	}

	inserted, err = editor.InsertRow(ctx, InsertRowRequest{
		Ref: RowRef{Schema: "public", Table: "qd_insert_defaults"},
	})
	if err != nil || inserted.AffectedRows != 1 {
		t.Fatalf("insert defaults: affected=%d err=%v", inserted.AffectedRows, err)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT label FROM qd_insert_defaults", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read default row: %v %+v", err, response.Error)
	}
	if value := response.Results[0].Rows[0][0]; value != "default-label" {
		t.Fatalf("expected the column default, got %v", value)
	}

	if _, err := editor.InsertRow(ctx, InsertRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_driver_view"},
		Values: []RowValue{{Column: "label", Value: "nope"}},
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a view insert to be rejected, got %v", err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_no_pk;
			CREATE TABLE qd_no_pk (label text);
			INSERT INTO qd_no_pk VALUES ('one');
			CREATE OR REPLACE VIEW qd_driver_view AS SELECT id, label FROM qd_driver_test;`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create non-editable objects: %v %+v", err, response.Error)
	}

	if _, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_no_pk"},
		Key:    []RowKey{{Column: "label", Value: "one"}},
		Column: "label",
		Value:  "two",
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a table without a primary key to be rejected, got %v", err)
	}

	if _, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Schema: "public", Table: "qd_driver_view"},
		Key:    []RowKey{{Column: "id", Value: 1}},
		Column: "label",
		Value:  "view",
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a view to be rejected, got %v", err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_row_delete;
			CREATE TABLE qd_row_delete (id serial PRIMARY KEY, label text);
			INSERT INTO qd_row_delete (label) VALUES ('one'), ('two'), ('three');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create delete table: %v %+v", err, response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT id FROM qd_row_delete ORDER BY id", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read delete rows: %v %+v", err, response.Error)
	}
	deleteIDs := response.Results[0].Rows
	deleteRef := RowRef{Schema: "public", Table: "qd_row_delete"}

	deleted, err := editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref:  deleteRef,
		Keys: [][]RowKey{{{Column: "id", Value: deleteIDs[0][0]}}},
	})
	if err != nil || deleted.AffectedRows != 1 {
		t.Fatalf("delete row: affected=%d err=%v", deleted.AffectedRows, err)
	}

	deleted, err = editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref: deleteRef,
		Keys: [][]RowKey{
			{{Column: "id", Value: deleteIDs[1][0]}},
			{{Column: "id", Value: deleteIDs[2][0]}},
		},
	})
	if err != nil || deleted.AffectedRows != 2 {
		t.Fatalf("delete two rows: affected=%d err=%v", deleted.AffectedRows, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT COUNT(*) AS total FROM qd_row_delete", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("count after delete: %v %+v", err, response.Error)
	}
	if count := response.Results[0].Rows[0][0]; count != int64(0) {
		t.Fatalf("expected every row to be deleted, got %v", count)
	}

	if _, err := editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref:  deleteRef,
		Keys: [][]RowKey{{{Column: "id", Value: 999999}}},
	}); !errors.Is(err, ErrRowConflict) {
		t.Fatalf("expected a conflict for a missing row, got %v", err)
	}

	if _, err := editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref:  RowRef{Schema: "public", Table: "qd_driver_view"},
		Keys: [][]RowKey{{{Column: "id", Value: 1}}},
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a view delete to be rejected, got %v", err)
	}

	if _, err := editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref:  RowRef{Schema: "public", Table: "qd_no_pk"},
		Keys: [][]RowKey{{{Column: "label", Value: "one"}}},
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a keyless table delete to be rejected, got %v", err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "START TRANSACTION; INSERT INTO qd_driver_test (label, amount) VALUES ('rolled-back', 9.99); SELECT COUNT(*) AS total FROM qd_driver_test",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("transaction error: %v %+v", err, response.Error)
	}
	if count := response.Results[len(response.Results)-1].Rows[0][0]; count != int64(4) {
		t.Fatalf("expected uncommitted row inside the transaction, got %v", count)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT COUNT(*) AS total FROM qd_driver_test",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("post-rollback count: %v %+v", err, response.Error)
	}
	if count := response.Results[0].Rows[0][0]; count != int64(3) {
		t.Fatalf("expected open transaction to be rolled back, got %v", count)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "START TRANSACTION; INSERT INTO qd_driver_test (label, amount) VALUES ('committed', 4.25); COMMIT",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("commit error: %v %+v", err, response.Error)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT COUNT(*) AS total FROM qd_driver_test",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("post-commit count: %v %+v", err, response.Error)
	}
	if count := response.Results[0].Rows[0][0]; count != int64(4) {
		t.Fatalf("expected committed row, got %v", count)
	}
	_, _ = driver.Execute(ctx, ExecuteRequest{Kind: "sql", SQL: "DELETE FROM qd_driver_test WHERE label = 'committed'"})

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP SCHEMA IF EXISTS qd_context CASCADE;
			CREATE SCHEMA qd_context;
			CREATE TABLE qd_context.items (id int PRIMARY KEY, label text);
			INSERT INTO qd_context.items VALUES (1, 'one'), (2, 'two');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create context schema: %v %+v", err, response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:   "sql",
		Schema: "qd_context",
		SQL:    "SELECT label FROM items ORDER BY id",
		Limit:  10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("schema context query: %v %+v", err, response.Error)
	}
	if len(response.Results[0].Rows) != 2 {
		t.Fatalf("expected rows from qd_context, got %+v", response.Results[0])
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT current_schema()",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("schema reset query: %v %+v", err, response.Error)
	}
	if got := response.Results[0].Rows[0][0]; got != "public" {
		t.Fatalf("expected search_path reset to public, got %v", got)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT pg_backend_pid()",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("backend pid before reset: %v %+v", err, response.Error)
	}
	sessionPID := response.Results[0].Rows[0][0]

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "LISTEN qd_driver_test_channel",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("listen error: %v %+v", err, response.Error)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT count(*) FROM pg_listening_channels()",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("listening channels query error: %v %+v", err, response.Error)
	}
	if got := response.Results[0].Rows[0][0]; got != int64(0) {
		t.Fatalf("expected LISTEN state to be cleared, got %v", got)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "PREPARE qd_driver_stmt AS SELECT 1",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("prepare statement: %v %+v", err, response.Error)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "EXECUTE qd_driver_stmt",
		Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error == nil {
		t.Fatalf("expected prepared statement to be cleared, got %+v", response.Results)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT pg_backend_pid()",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("backend pid after reset: %v %+v", err, response.Error)
	}
	if got := response.Results[0].Rows[0][0]; got != sessionPID {
		t.Fatalf("expected pooled session to be reused after reset, got pid %v, want %v", got, sessionPID)
	}

	_, _ = driver.Execute(ctx, ExecuteRequest{Kind: "sql", SQL: "DROP SCHEMA qd_context CASCADE"})
}

func TestRedisIntegration(t *testing.T) {
	requireLocal(t)
	ctx := integrationContext(t)

	spec := ConnSpec{
		Type:    SourceRedis,
		Host:    "127.0.0.1",
		Port:    56379,
		Options: map[string]any{"db": 0},
	}

	driver, err := Open(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind:    "redis",
		Command: "DEL qd:test:hash qd:test:string\nHSET qd:test:hash field value count 2\nGET missing:qd:key",
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil {
		t.Fatalf("redis error: %+v", response.Error)
	}
	if len(response.Results) != 3 {
		t.Fatalf("expected 3 results, got %d", len(response.Results))
	}
	if response.Results[1].Raw == nil {
		t.Fatal("expected HSET reply")
	}

	explorer, ok := driver.(RedisExplorer)
	if !ok {
		t.Fatal("redis driver does not implement RedisExplorer")
	}

	keys, _, err := explorer.ScanKeys(ctx, "qd:test:*", 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) != 1 || keys[0].Key != "qd:test:hash" || keys[0].Type != "hash" {
		t.Fatalf("unexpected scanned keys: %+v", keys)
	}

	detail, err := explorer.KeyDetail(ctx, "qd:test:hash")
	if err != nil {
		t.Fatal(err)
	}
	if detail.Type != "hash" || detail.Length != 2 {
		t.Fatalf("unexpected key detail: %+v", detail)
	}

	if _, err := driver.Execute(ctx, ExecuteRequest{Kind: "redis", Command: "DEL qd:test:hash"}); err != nil {
		t.Fatal(err)
	}
}

func TestMongoIntegration(t *testing.T) {
	requireLocal(t)
	ctx := integrationContext(t)

	spec := ConnSpec{
		Type:     SourceMongoDB,
		Host:     "127.0.0.1",
		Port:     57017,
		Database: "qd_test",
	}

	driver, err := Open(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind:     "mongo",
		Database: "qd_test",
		Command:  `{"drop":"driver_test"}`,
		Limit:    10,
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = response // Dropping a missing collection returns an error document.

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:     "mongo",
		Database: "qd_test",
		Command:  `{"insert":"driver_test","documents":[{"name":"Ada","score":{"$numberLong":"9007199254740993"}},{"name":"Grace","score":42}]}`,
		Limit:    10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil {
		t.Fatalf("insert failed: %+v", response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:     "mongo",
		Database: "qd_test",
		Command:  `{"find":"driver_test","filter":{},"sort":{"name":1},"limit":10}`,
		Limit:    10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil {
		t.Fatalf("find failed: %+v", response.Error)
	}
	result := response.Results[0]
	if result.Kind != "table" || len(result.Rows) != 2 {
		t.Fatalf("unexpected mongo result: %+v", result)
	}

	databaseNodes, err := driver.Schema(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	foundDB := false
	for _, node := range databaseNodes {
		if node.Name == "qd_test" {
			foundDB = true
		}
	}
	if !foundDB {
		t.Fatalf("qd_test database missing from schema: %+v", databaseNodes)
	}
}

func TestQdrantIntegration(t *testing.T) {
	requireLocal(t)
	ctx := integrationContext(t)

	spec := ConnSpec{
		Type: SourceQdrant,
		Host: "127.0.0.1",
		Port: 56333,
	}

	driver, err := Open(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	const collection = "qd_driver_test"

	// Cleanup is best-effort; a missing collection returns an error response.
	_, _ = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "DELETE",
		Path:   "/collections/" + collection,
	})

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "PUT",
		Path:   "/collections/" + collection,
		Body:   `{"vectors":{"size":4,"distance":"Cosine"}}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil || response.Results[0].Status >= 400 {
		t.Fatalf("create collection failed: %+v", response)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "PUT",
		Path:   "/collections/" + collection + "/points",
		Body:   `{"points":[{"id":1,"vector":[0.1,0.2,0.3,0.4],"payload":{"name":"first"}}]}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil || response.Results[0].Status >= 400 {
		t.Fatalf("upsert failed: %+v", response)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "POST",
		Path:   "/collections/" + collection + "/points/scroll",
		Body:   `{"limit":10,"with_payload":true,"with_vector":false}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil || !strings.Contains(stringify(response.Results[0].Raw), "first") {
		t.Fatalf("scroll result missing point: %+v", response)
	}

	nodes, err := driver.Schema(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, node := range nodes {
		if node.Name == collection {
			found = true
		}
	}
	if !found {
		t.Fatalf("collection missing from schema: %+v", nodes)
	}

	fields, err := driver.Schema(ctx, []string{collection})
	if err != nil {
		t.Fatal(err)
	}
	if len(fields) == 0 {
		t.Fatal("expected collection metadata nodes")
	}

	_, _ = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "DELETE",
		Path:   "/collections/" + collection,
	})
}

func stringify(value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return string(raw)
}

func TestMySQLIntegration(t *testing.T) {
	requireLocal(t)
	ctx := integrationContext(t)

	spec := ConnSpec{
		Type:        SourceMySQL,
		Host:        "127.0.0.1",
		Port:        53306,
		Database:    "querydeck",
		Username:    "root",
		Credentials: Credentials{Password: integrationPassword(t, "QD_TEST_MYSQL_PASSWORD")},
		Options:     map[string]any{"sslMode": "disable"},
	}

	driver, err := Open(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_mysql_test;
			CREATE TABLE qd_mysql_test (id int AUTO_INCREMENT PRIMARY KEY, label varchar(40), amount decimal(8,2));
			CREATE TRIGGER qd_mysql_test_bi BEFORE INSERT ON qd_mysql_test FOR EACH ROW SET NEW.label = TRIM(NEW.label);
			INSERT INTO qd_mysql_test (label, amount) VALUES ('one', 1.25), ('two', 2.50), ('three', 3.75);`,
		Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil {
		t.Fatalf("execute error: %+v", response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT id, label, amount FROM qd_mysql_test ORDER BY id",
		Limit: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil {
		t.Fatalf("select error: %+v", response.Error)
	}
	result := response.Results[0]
	if result.Kind != "table" || len(result.Rows) != 2 || !result.Truncated {
		t.Fatalf("unexpected MySQL result: %+v", result)
	}
	if result.Columns[2].Type != "DECIMAL" {
		t.Fatalf("expected DECIMAL type, got %q", result.Columns[2].Type)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "EXPLAIN SELECT id, label FROM qd_mysql_test WHERE id = 1",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("explain error: %v %+v", err, response.Error)
	}
	explain := response.Results[0]
	if explain.Kind != "table" || len(explain.Columns) == 0 || len(explain.Rows) == 0 {
		t.Fatalf("expected EXPLAIN rows, got %+v", explain)
	}
	if len(explain.ServerMessages) == 0 || !strings.EqualFold(explain.ServerMessages[0].Level, "Note") {
		t.Fatalf("expected EXPLAIN note message, got %+v", explain.ServerMessages)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT 1 / 0 AS divided",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("warning query error: %v %+v", err, response.Error)
	}
	if len(response.Results[0].ServerMessages) == 0 {
		t.Fatalf("expected MySQL warnings to be returned, got %+v", response.Results[0])
	}
	if !strings.EqualFold(response.Results[0].ServerMessages[0].Level, "Warning") {
		t.Fatalf("expected a warning message, got %+v", response.Results[0].ServerMessages)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT 1 / 0 AS divided; SHOW WARNINGS",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("explicit SHOW WARNINGS error: %v %+v", err, response.Error)
	}
	if len(response.Results) != 2 {
		t.Fatalf("expected SELECT and SHOW WARNINGS results, got %+v", response.Results)
	}
	if len(response.Results[0].ServerMessages) != 0 {
		t.Fatal("automatic collection should be skipped for an explicit SHOW WARNINGS script")
	}
	warningsTable := response.Results[1]
	if warningsTable.Kind != "table" || len(warningsTable.Rows) == 0 {
		t.Fatalf("expected a SHOW WARNINGS table, got %+v", warningsTable)
	}
	if level, _ := warningsTable.Rows[0][0].(string); !strings.EqualFold(level, "Warning") {
		t.Fatalf("unexpected warning level: %+v", warningsTable.Rows[0])
	}
	if message, _ := warningsTable.Rows[0][2].(string); !strings.Contains(message, "Division by 0") {
		t.Fatalf("unexpected warning message: %+v", warningsTable.Rows[0])
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "START TRANSACTION; INSERT INTO qd_mysql_test (label, amount) VALUES ('rolled-back', 9.99); SELECT COUNT(*) AS total FROM qd_mysql_test",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("transaction error: %v %+v", err, response.Error)
	}
	if count := response.Results[len(response.Results)-1].Rows[0][0]; count != int64(4) {
		t.Fatalf("expected uncommitted row inside the transaction, got %v", count)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT COUNT(*) AS total FROM qd_mysql_test",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("post-rollback count: %v %+v", err, response.Error)
	}
	if count := response.Results[0].Rows[0][0]; count != int64(3) {
		t.Fatalf("expected open transaction to be rolled back, got %v", count)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "START TRANSACTION; INSERT INTO qd_mysql_test (label, amount) VALUES ('committed', 4.25); COMMIT",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("commit error: %v %+v", err, response.Error)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT COUNT(*) AS total FROM qd_mysql_test",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("post-commit count: %v %+v", err, response.Error)
	}
	if count := response.Results[0].Rows[0][0]; count != int64(4) {
		t.Fatalf("expected committed row, got %v", count)
	}
	_, _ = driver.Execute(ctx, ExecuteRequest{Kind: "sql", SQL: "DELETE FROM qd_mysql_test WHERE label = 'committed'"})

	nodes, err := driver.Schema(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	foundDB := false
	for _, node := range nodes {
		if node.Name == "querydeck" {
			foundDB = true
		}
	}
	if !foundDB {
		t.Fatalf("querydeck database missing from schema: %+v", nodes)
	}

	catalogProvider, ok := driver.(CatalogProvider)
	if !ok {
		t.Fatal("mysql driver does not implement CatalogProvider")
	}
	catalog, err := catalogProvider.Catalog(ctx, []string{"querydeck"})
	if err != nil {
		t.Fatal(err)
	}
	if !containsString(catalog.SearchPath, "querydeck") {
		t.Fatalf("expected querydeck in the search path, got %+v", catalog.SearchPath)
	}
	if !containsString(catalog.SchemaNames, "querydeck") {
		t.Fatalf("expected querydeck in the schema names, got %+v", catalog.SchemaNames)
	}
	catalogTable := findCatalogTable(catalog, "querydeck", "qd_mysql_test")
	if catalogTable == nil || len(catalogTable.Columns) != 3 {
		t.Fatalf("test table missing from catalog: %+v", catalog)
	}

	inspector, ok := driver.(StructureInspector)
	if !ok {
		t.Fatal("mysql driver does not implement StructureInspector")
	}
	detail, err := inspector.InspectStructure(ctx, []string{"querydeck", "qd_mysql_test"})
	if err != nil {
		t.Fatal(err)
	}
	if detail == nil || detail.Kind != "table" || len(detail.Columns) != 3 {
		t.Fatalf("unexpected structure detail: %+v", detail)
	}
	if detail.Columns[0].Key != "PRI" || detail.Columns[0].Extra != "auto_increment" {
		t.Fatalf("expected primary key metadata on id, got %+v", detail.Columns[0])
	}
	if detail.Columns[2].Length != "8,2" {
		t.Fatalf("expected decimal length 8,2, got %+v", detail.Columns[2])
	}
	if len(detail.Triggers) != 1 || detail.Triggers[0].Name != "qd_mysql_test_bi" {
		t.Fatalf("expected trigger metadata, got %+v", detail.Triggers)
	}
	foundEngine := false
	for _, property := range detail.Info {
		if property.Label == "Engine" && property.Value != "" {
			foundEngine = true
		}
	}
	if !foundEngine {
		t.Fatalf("expected engine metadata, got %+v", detail.Info)
	}

	editor, ok := driver.(RowWriter)
	if !ok {
		t.Fatal("mysql driver does not implement RowWriter")
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT id, label, amount FROM qd_mysql_test WHERE id = 1",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read row: %v %+v", err, response.Error)
	}
	first := response.Results[0].Rows[0]

	updated, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "label",
		Value:  "uno",
	})
	if err != nil {
		t.Fatalf("update row: %v", err)
	}
	if updated.Value != "uno" {
		t.Fatalf("expected the stored value, got %#v", updated.Value)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "label",
		Value:  "dos",
	})
	if err != nil || updated.Value != "dos" {
		t.Fatalf("second update: value=%#v err=%v", updated.Value, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT label FROM qd_mysql_test WHERE id = 1",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read row after update: %v %+v", err, response.Error)
	}
	if value := response.Results[0].Rows[0][0]; value != "dos" {
		t.Fatalf("the second update must win, got %v", value)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "label",
		Value:  "",
	})
	if err != nil || updated.Value != "" {
		t.Fatalf("empty string update: value=%#v err=%v", updated.Value, err)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "amount",
		Value:  "3.5",
	})
	if err != nil || updated.Value != "3.50" {
		t.Fatalf("update decimal: value=%#v err=%v", updated.Value, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_mysql_types;
			CREATE TABLE qd_mysql_types (
				id int PRIMARY KEY,
				created datetime(6),
				note varchar(40),
				upper_note varchar(40) AS (UPPER(note)) STORED
			);
			INSERT INTO qd_mysql_types (id, created, note) VALUES (1, '2024-01-02 03:04:05.123456', 'hello');
			DROP TABLE IF EXISTS qd_mysql_no_pk;
			CREATE TABLE qd_mysql_no_pk (label varchar(20));
			INSERT INTO qd_mysql_no_pk VALUES ('one');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create type table: %v %+v", err, response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT id, created FROM qd_mysql_types",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read typed row: %v %+v", err, response.Error)
	}
	typed := response.Results[0].Rows[0]

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_types"},
		Key:    []RowKey{{Column: "id", Value: typed[0]}},
		Column: "created",
		Value:  "2024-01-02 04:00:00.000000",
	})
	if err != nil {
		t.Fatalf("update datetime: %v", err)
	}
	// ParseTime turns DATETIME into RFC 3339 UTC, and the edit uses the same
	// normalized value the grid displayed.
	if updated.Value != "2024-01-02T04:00:00Z" {
		t.Fatalf("unexpected datetime value: %#v", updated.Value)
	}

	if _, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_types"},
		Key:    []RowKey{{Column: "id", Value: typed[0]}},
		Column: "upper_note",
		Value:  "HELLO",
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a generated column to be rejected, got %v", err)
	}

	if _, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_no_pk"},
		Key:    []RowKey{{Column: "label", Value: "one"}},
		Column: "label",
		Value:  "two",
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a table without a primary key to be rejected, got %v", err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_mysql_delete;
			CREATE TABLE qd_mysql_delete (id int AUTO_INCREMENT PRIMARY KEY, label varchar(20));
			INSERT INTO qd_mysql_delete (label) VALUES ('one'), ('two'), ('three');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create delete table: %v %+v", err, response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT id FROM qd_mysql_delete ORDER BY id", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read delete rows: %v %+v", err, response.Error)
	}
	deleteIDs := response.Results[0].Rows
	deleteRef := RowRef{Database: "querydeck", Table: "qd_mysql_delete"}

	deleted, err := editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref:  deleteRef,
		Keys: [][]RowKey{{{Column: "id", Value: deleteIDs[0][0]}}},
	})
	if err != nil || deleted.AffectedRows != 1 {
		t.Fatalf("delete row: affected=%d err=%v", deleted.AffectedRows, err)
	}

	deleted, err = editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref: deleteRef,
		Keys: [][]RowKey{
			{{Column: "id", Value: deleteIDs[1][0]}},
			{{Column: "id", Value: deleteIDs[2][0]}},
		},
	})
	if err != nil || deleted.AffectedRows != 2 {
		t.Fatalf("delete two rows: affected=%d err=%v", deleted.AffectedRows, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT COUNT(*) AS total FROM qd_mysql_delete", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("count after delete: %v %+v", err, response.Error)
	}
	if count := response.Results[0].Rows[0][0]; count != int64(0) {
		t.Fatalf("expected every row to be deleted, got %v", count)
	}

	if _, err := editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref:  deleteRef,
		Keys: [][]RowKey{{{Column: "id", Value: 999999}}},
	}); !errors.Is(err, ErrRowConflict) {
		t.Fatalf("expected a conflict for a missing row, got %v", err)
	}

	if _, err := editor.DeleteRows(ctx, DeleteRowsRequest{
		Ref:  RowRef{Database: "querydeck", Table: "qd_mysql_no_pk"},
		Keys: [][]RowKey{{{Column: "label", Value: "one"}}},
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a keyless table delete to be rejected, got %v", err)
	}

	if _, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_test"},
		Key:    []RowKey{{Column: "id", Value: first[0]}},
		Column: "id",
		Value:  nil,
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected NULL in a NOT NULL column to be rejected, got %v", err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_mysql_composite;
			CREATE TABLE qd_mysql_composite (a int, b varchar(10), label varchar(20),
				PRIMARY KEY (a, b));
			INSERT INTO qd_mysql_composite VALUES (1, 'x', 'one'), (1, 'y', 'two');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create composite table: %v %+v", err, response.Error)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: RowRef{Database: "querydeck", Table: "qd_mysql_composite"},
		Key: []RowKey{
			{Column: "a", Value: int64(1)},
			{Column: "b", Value: "x"},
		},
		Column: "label",
		Value:  "uno",
	})
	if err != nil || updated.Value != "uno" {
		t.Fatalf("update composite key: value=%#v err=%v", updated.Value, err)
	}

	if _, err := editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: RowRef{Database: "querydeck", Table: "qd_mysql_composite"},
		Key: []RowKey{
			{Column: "a", Value: int64(1)},
			{Column: "b", Value: "missing"},
		},
		Column: "label",
		Value:  "wrong",
	}); !errors.Is(err, ErrRowConflict) {
		t.Fatalf("expected a conflict for a missing composite key, got %v", err)
	}

	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref: RowRef{Database: "querydeck", Table: "qd_mysql_composite"},
		Key: []RowKey{
			{Column: "a", Value: int64(1)},
			{Column: "b", Value: "x"},
		},
		Column: "b",
		Value:  "z",
	})
	if err != nil || updated.Value != "z" {
		t.Fatalf("update composite primary key: value=%#v err=%v", updated.Value, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT label FROM qd_mysql_composite WHERE a = 1 AND b = 'z'",
		Limit: 10,
	})
	if err != nil || response.Error != nil || len(response.Results[0].Rows) != 1 ||
		response.Results[0].Rows[0][0] != "uno" {
		t.Fatalf("primary-key edit did not move the row: %+v", response)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_mysql_date_pk;
			CREATE TABLE qd_mysql_date_pk (day date PRIMARY KEY, label varchar(20));
			INSERT INTO qd_mysql_date_pk VALUES ('2024-01-02', 'one');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create date-key table: %v %+v", err, response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT day, label FROM qd_mysql_date_pk", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read date-key row: %v %+v", err, response.Error)
	}
	dateRow := response.Results[0].Rows[0]

	// The grid shows a DATE as RFC 3339; the key comparison has to convert it.
	updated, err = editor.UpdateRow(ctx, UpdateRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_date_pk"},
		Key:    []RowKey{{Column: "day", Value: dateRow[0]}},
		Column: "label",
		Value:  "uno",
	})
	if err != nil || updated.Value != "uno" {
		t.Fatalf("update with a date key: value=%#v err=%v", updated.Value, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP TABLE IF EXISTS qd_mysql_insert;
			DROP TABLE IF EXISTS qd_mysql_insert_defaults;
			DROP VIEW IF EXISTS qd_mysql_view;
			CREATE TABLE qd_mysql_insert (
				id int AUTO_INCREMENT PRIMARY KEY,
				label varchar(40),
				amount decimal(8,2),
				note varchar(20) DEFAULT 'default-note'
			);
			CREATE TABLE qd_mysql_insert_defaults (
				id int AUTO_INCREMENT PRIMARY KEY,
				label varchar(20) DEFAULT 'default-label'
			);
			CREATE VIEW qd_mysql_view AS SELECT id, label FROM qd_mysql_test;`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create insert tables: %v %+v", err, response.Error)
	}

	inserted, err := editor.InsertRow(ctx, InsertRowRequest{
		Ref: RowRef{Database: "querydeck", Table: "qd_mysql_insert"},
		Values: []RowValue{
			{Column: "label", Value: "inserted"},
			{Column: "amount", Value: "7.25"},
		},
	})
	if err != nil || inserted.AffectedRows != 1 {
		t.Fatalf("insert row: affected=%d err=%v", inserted.AffectedRows, err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT id, label, amount, note FROM qd_mysql_insert WHERE label = 'inserted'",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read inserted row: %v %+v", err, response.Error)
	}
	insertedRow := response.Results[0].Rows[0]
	if insertedRow[1] != "inserted" || insertedRow[2] != "7.25" || insertedRow[3] != "default-note" {
		t.Fatalf("unexpected inserted row: %+v", insertedRow)
	}

	if _, err := editor.InsertRow(ctx, InsertRowRequest{
		Ref: RowRef{Database: "querydeck", Table: "qd_mysql_insert"},
		Values: []RowValue{
			{Column: "label", Value: "null-amount"},
			{Column: "amount", Value: nil},
		},
	}); err != nil {
		t.Fatalf("insert NULL value: %v", err)
	}

	inserted, err = editor.InsertRow(ctx, InsertRowRequest{
		Ref: RowRef{Database: "querydeck", Table: "qd_mysql_insert_defaults"},
	})
	if err != nil || inserted.AffectedRows != 1 {
		t.Fatalf("insert defaults: affected=%d err=%v", inserted.AffectedRows, err)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql", SQL: "SELECT label FROM qd_mysql_insert_defaults", Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read default row: %v %+v", err, response.Error)
	}
	if value := response.Results[0].Rows[0][0]; value != "default-label" {
		t.Fatalf("expected the column default, got %v", value)
	}

	if _, err := editor.InsertRow(ctx, InsertRowRequest{
		Ref:    RowRef{Database: "querydeck", Table: "qd_mysql_view"},
		Values: []RowValue{{Column: "label", Value: "nope"}},
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a view insert to be rejected, got %v", err)
	}

	if _, err := editor.InsertRow(ctx, InsertRowRequest{
		Ref: RowRef{Database: "querydeck", Table: "qd_mysql_types"},
		Values: []RowValue{
			{Column: "id", Value: int64(2)},
			{Column: "upper_note", Value: "NOPE"},
		},
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a generated column insert to be rejected, got %v", err)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind: "sql",
		SQL: `DROP DATABASE IF EXISTS qd_mysql_context;
			CREATE DATABASE qd_mysql_context;
			CREATE TABLE qd_mysql_context.items (id int PRIMARY KEY, label varchar(20));
			INSERT INTO qd_mysql_context.items VALUES (1, 'one'), (2, 'two');`,
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create context database: %v %+v", err, response.Error)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:     "sql",
		Database: "qd_mysql_context",
		SQL:      "SELECT label FROM items ORDER BY id",
		Limit:    10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("database context query: %v %+v", err, response.Error)
	}
	if len(response.Results[0].Rows) != 2 {
		t.Fatalf("expected rows from qd_mysql_context, got %+v", response.Results[0])
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT DATABASE()",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("restore default database: %v %+v", err, response.Error)
	}
	if got := response.Results[0].Rows[0][0]; got != "querydeck" {
		t.Fatalf("expected default database querydeck after context query, got %v", got)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT CONNECTION_ID()",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("first connection id: %v %+v", err, response.Error)
	}
	firstSession := response.Results[0].Rows[0][0]

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SET @qd_leaked = 42",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("set session variable: %v %+v", err, response.Error)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT @qd_leaked AS leaked",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("read session variable: %v %+v", err, response.Error)
	}
	if got := response.Results[0].Rows[0][0]; got != nil {
		t.Fatalf("expected session variable to be cleared, got %v", got)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "CREATE TEMPORARY TABLE qd_mysql_temp (id int); INSERT INTO qd_mysql_temp VALUES (1)",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("create temporary table: %v %+v", err, response.Error)
	}
	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT COUNT(*) FROM qd_mysql_temp",
		Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error == nil {
		t.Fatalf("expected temporary table to be cleared, got %+v", response.Results)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:  "sql",
		SQL:   "SELECT CONNECTION_ID()",
		Limit: 10,
	})
	if err != nil || response.Error != nil {
		t.Fatalf("second connection id: %v %+v", err, response.Error)
	}
	if got := response.Results[0].Rows[0][0]; got == firstSession {
		t.Fatalf("expected MySQL user queries to use a fresh session, got connection id %v twice", got)
	}

	_, _ = driver.Execute(ctx, ExecuteRequest{Kind: "sql", SQL: "DROP DATABASE qd_mysql_context"})
}

func TestElasticsearchIntegration(t *testing.T) {
	requireLocal(t)
	ctx := integrationContext(t)

	spec := ConnSpec{Type: SourceElasticsearch, Host: "127.0.0.1", Port: 59200}
	driver, err := Open(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	_, _ = driver.Execute(ctx, ExecuteRequest{Kind: "http", Method: "DELETE", Path: "/qd_driver_test"})

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "PUT",
		Path:   "/qd_driver_test",
		Body:   `{"mappings":{"properties":{"title":{"type":"text"},"level":{"type":"keyword"}}}}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil || response.Results[0].Status >= 400 {
		t.Fatalf("create index failed: %+v", response)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "POST",
		Path:   "/qd_driver_test/_doc?refresh=true",
		Body:   `{"title":"hello querydeck","level":"info"}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil || response.Results[0].Status >= 400 {
		t.Fatalf("index document failed: %+v", response)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "GET",
		Path:   "/qd_driver_test/_search?q=title:hello",
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil || !strings.Contains(stringify(response.Results[0].Raw), "querydeck") {
		t.Fatalf("search failed: %+v", response)
	}

	nodes, err := driver.Schema(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, node := range nodes {
		if node.Name == "qd_driver_test" {
			found = true
		}
	}
	if !found {
		t.Fatalf("index missing from schema: %+v", nodes)
	}

	fields, err := driver.Schema(ctx, []string{"qd_driver_test"})
	if err != nil {
		t.Fatal(err)
	}
	if len(fields) < 2 {
		t.Fatalf("expected mapped fields, got %+v", fields)
	}

	_, _ = driver.Execute(ctx, ExecuteRequest{Kind: "http", Method: "DELETE", Path: "/qd_driver_test"})
}

func TestWeaviateIntegration(t *testing.T) {
	requireLocal(t)
	ctx := integrationContext(t)

	spec := ConnSpec{Type: SourceWeaviate, Host: "127.0.0.1", Port: 58080}
	driver, err := Open(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	_, _ = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "DELETE",
		Path:   "/v1/schema/QdDriverTest",
	})

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "POST",
		Path:   "/v1/schema",
		Body:   `{"class":"QdDriverTest","vectorizer":"none","properties":[{"name":"title","dataType":["text"]}]}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil || response.Results[0].Status >= 400 {
		t.Fatalf("create class failed: %+v", response)
	}

	nodes, err := driver.Schema(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, node := range nodes {
		if node.Name == "QdDriverTest" {
			found = true
		}
	}
	if !found {
		t.Fatalf("class missing from schema: %+v", nodes)
	}

	properties, err := driver.Schema(ctx, []string{"QdDriverTest"})
	if err != nil {
		t.Fatal(err)
	}
	if len(properties) != 1 || properties[0].Name != "title" {
		t.Fatalf("unexpected properties: %+v", properties)
	}

	_, _ = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "DELETE",
		Path:   "/v1/schema/QdDriverTest",
	})
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}

	return false
}

func findCatalogTable(catalog *Catalog, schema, table string) *CatalogTable {
	for _, candidate := range catalog.Schemas {
		if candidate.Name != schema {
			continue
		}
		for i := range candidate.Tables {
			if candidate.Tables[i].Name == table {
				return &candidate.Tables[i]
			}
		}
	}

	return nil
}
