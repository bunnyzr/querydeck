package drivers

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestSplitSQLBasic(t *testing.T) {
	statements, err := splitSQL("SELECT 1; SELECT 2;\n-- trailing\n", SourcePostgres)
	if err != nil {
		t.Fatal(err)
	}

	expected := []string{"SELECT 1", "SELECT 2"}
	if !reflect.DeepEqual(statements, expected) {
		t.Fatalf("expected %#v, got %#v", expected, statements)
	}
}

func TestSplitSQLRespectsQuotedSemicolons(t *testing.T) {
	input := `INSERT INTO t VALUES ('a;b', "c;d", 'it''s fine'); SELECT 'x';`
	statements, err := splitSQL(input, SourcePostgres)
	if err != nil {
		t.Fatal(err)
	}

	if len(statements) != 2 {
		t.Fatalf("expected 2 statements, got %d: %#v", len(statements), statements)
	}
	if statements[0] != `INSERT INTO t VALUES ('a;b', "c;d", 'it''s fine')` {
		t.Fatalf("unexpected first statement: %q", statements[0])
	}
}

func TestSplitSQLMySQLQuotesAndComments(t *testing.T) {
	input := "SELECT `a;b`; # comment ; here\nSELECT 'it\\'s;ok'; /* block ; comment */ SELECT 3;"
	statements, err := splitSQL(input, SourceMySQL)
	if err != nil {
		t.Fatal(err)
	}

	if len(statements) != 3 {
		t.Fatalf("expected 3 statements, got %d: %#v", len(statements), statements)
	}
	if !strings.Contains(statements[1], "comment ; here") ||
		!strings.HasSuffix(statements[1], "SELECT 'it\\'s;ok'") {
		t.Fatalf("unexpected statement: %q", statements[1])
	}
}

func TestSplitSQLPostgresEscapeStrings(t *testing.T) {
	input := `SELECT E'it\'s; ok'; SELECT 2;`
	statements, err := splitSQL(input, SourcePostgres)
	if err != nil {
		t.Fatal(err)
	}

	if len(statements) != 2 {
		t.Fatalf("expected 2 statements, got %d: %#v", len(statements), statements)
	}
	if statements[0] != `SELECT E'it\'s; ok'` {
		t.Fatalf("unexpected first statement: %q", statements[0])
	}

	// A standard string keeps the backslash literally, so the quote closes it
	// and the semicolon starts the next statement.
	standard, err := splitSQL(`SELECT 'C:\'; SELECT 2;`, SourcePostgres)
	if err != nil {
		t.Fatal(err)
	}
	if len(standard) != 2 {
		t.Fatalf("expected 2 statements for a standard string, got %d: %#v", len(standard), standard)
	}
}

func TestSplitSQLMySQLDashCommentRequiresWhitespace(t *testing.T) {
	statements, err := splitSQL("SELECT 1--2; SELECT 3;", SourceMySQL)
	if err != nil {
		t.Fatal(err)
	}

	if len(statements) != 2 {
		t.Fatalf("expected 2 statements, got %d: %#v", len(statements), statements)
	}
	if statements[0] != "SELECT 1--2" {
		t.Fatalf("unexpected first statement: %q", statements[0])
	}

	commented, err := splitSQL("SELECT 1 -- ; ignored\n; SELECT 2;", SourceMySQL)
	if err != nil {
		t.Fatal(err)
	}
	if len(commented) != 2 || !strings.Contains(commented[0], "-- ; ignored") {
		t.Fatalf("unexpected statements: %#v", commented)
	}
}

func TestSplitSQLPostgresDollarQuoting(t *testing.T) {
	input := `CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql; SELECT 2;`
	statements, err := splitSQL(input, SourcePostgres)
	if err != nil {
		t.Fatal(err)
	}

	if len(statements) != 2 {
		t.Fatalf("expected 2 statements, got %d: %#v", len(statements), statements)
	}
	if statements[0] != `CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql` {
		t.Fatalf("unexpected first statement: %q", statements[0])
	}
}

func TestSplitSQLPostgresNestedComments(t *testing.T) {
	input := "SELECT 1 /* outer /* inner ; */ still outer */; SELECT 2;"
	statements, err := splitSQL(input, SourcePostgres)
	if err != nil {
		t.Fatal(err)
	}

	if len(statements) != 2 {
		t.Fatalf("expected 2 statements, got %d: %#v", len(statements), statements)
	}
}

func TestSplitSQLErrors(t *testing.T) {
	if _, err := splitSQL("SELECT 'unterminated", SourcePostgres); err == nil {
		t.Fatal("expected unterminated quote error")
	}
	if _, err := splitSQL("SELECT /* unterminated", SourcePostgres); err == nil {
		t.Fatal("expected unterminated comment error")
	}
	if _, err := splitSQL("SELECT $tag$ unterminated", SourcePostgres); err == nil {
		t.Fatal("expected unterminated dollar quote error")
	}
}

func TestSplitSQLSkipsCommentOnlyStatements(t *testing.T) {
	statements, err := splitSQL("-- just a comment\n;\n/* another */;", SourcePostgres)
	if err != nil {
		t.Fatal(err)
	}
	if len(statements) != 0 {
		t.Fatalf("expected no executable statements, got %#v", statements)
	}
}

func TestMySQLNeedsQuery(t *testing.T) {
	queries := []string{"SELECT 1", "  -- x\n SELECT 1", "SHOW TABLES", "EXPLAIN SELECT 1", "(SELECT 1)", "WITH x AS (SELECT 1) SELECT * FROM x"}
	for _, statement := range queries {
		if !mysqlNeedsQuery(statement) {
			t.Errorf("expected %q to use Query", statement)
		}
	}

	execs := []string{"INSERT INTO t VALUES (1)", "UPDATE t SET a=1", "DELETE FROM t", "CREATE TABLE t (id int)"}
	for _, statement := range execs {
		if mysqlNeedsQuery(statement) {
			t.Errorf("expected %q to use Exec", statement)
		}
	}
}

func TestNormalizeJSONKeepsUnsafeIntegersAsStrings(t *testing.T) {
	large := normalizeJSON(json.Number("9007199254740993"))
	if large != "9007199254740993" {
		t.Fatalf("expected unsafe integer to become a string, got %#v", large)
	}

	safe := normalizeJSON(json.Number("42"))
	if safe != int64(42) {
		t.Fatalf("expected safe integer to remain numeric, got %#v", safe)
	}
}

func TestNormalizeSpec(t *testing.T) {
	spec := ConnSpec{
		Type: SourcePostgres,
		Host: " localhost ",
		Options: map[string]any{
			"sslMode": "disable",
		},
	}
	if err := NormalizeSpec(&spec); err != nil {
		t.Fatal(err)
	}
	if spec.Host != "localhost" || spec.Port != 5432 {
		t.Fatalf("unexpected normalized spec: %+v", spec)
	}

	bad := ConnSpec{Type: SourceRedis, Host: "localhost", Options: map[string]any{"unknown": true}}
	if err := NormalizeSpec(&bad); err == nil {
		t.Fatal("expected unknown option to be rejected")
	}
}
