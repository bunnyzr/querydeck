package drivers

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestRowValuesEqual(t *testing.T) {
	cases := []struct {
		name  string
		left  any
		right any
		equal bool
	}{
		{"integers", int64(3), json.Number("3"), true},
		{"integral floats", float64(3), int64(3), true},
		{"strings are not numbers", "3", int64(3), false},
		{"nulls", nil, nil, true},
		{"null vs empty", nil, "", false},
		{"timestamps", "2024-01-02T03:04:05Z", "2024-01-02T03:04:05Z", true},
		{"json objects", map[string]any{"a": json.Number("1")}, map[string]any{"a": int64(1)}, true},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := rowValuesEqual(testCase.left, testCase.right); got != testCase.equal {
				t.Fatalf("rowValuesEqual(%v, %v) = %v, want %v",
					testCase.left, testCase.right, got, testCase.equal)
			}
		})
	}
}

func TestRowTextValue(t *testing.T) {
	text, isNull, err := rowTextValue(nil)
	if err != nil || !isNull || text != "" {
		t.Fatalf("nil: text=%q null=%v err=%v", text, isNull, err)
	}

	text, isNull, err = rowTextValue("hello")
	if err != nil || isNull || text != "hello" {
		t.Fatalf("string: text=%q null=%v err=%v", text, isNull, err)
	}

	text, isNull, err = rowTextValue(json.Number("9007199254740993"))
	if err != nil || isNull || text != "9007199254740993" {
		t.Fatalf("number: text=%q null=%v err=%v", text, isNull, err)
	}

	text, isNull, err = rowTextValue(true)
	if err != nil || isNull || text != "true" {
		t.Fatalf("bool: text=%q null=%v err=%v", text, isNull, err)
	}

	if _, _, err := rowTextValue(map[string]any{"a": int64(1)}); err == nil {
		t.Fatal("expected an object to be rejected as a SQL parameter")
	}
}

func TestRowKeyColumns(t *testing.T) {
	values, err := rowKeyColumns([]string{"id"}, []RowKey{{Column: "id", Value: int64(7)}})
	if err != nil || values["id"] != int64(7) {
		t.Fatalf("values=%v err=%v", values, err)
	}

	if _, err := rowKeyColumns([]string{"id"}, nil); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected missing key error, got %v", err)
	}

	if _, err := rowKeyColumns([]string{"a", "b"}, []RowKey{{Column: "a", Value: 1}}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected incomplete key error, got %v", err)
	}

	if _, err := rowKeyColumns([]string{"id"}, []RowKey{
		{Column: "id", Value: 1},
		{Column: "id", Value: 2},
	}); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected duplicate key error, got %v", err)
	}
}

func TestSafeIntegerForJSON(t *testing.T) {
	if value := safeInteger(9007199254740991); value != int64(9007199254740991) {
		t.Fatalf("expected an exact integer, got %#v", value)
	}

	if value := safeInteger(9007199254740993); value != "9007199254740993" {
		t.Fatalf("expected a string for an unsafe integer, got %#v", value)
	}

	if value := mysqlValue([]byte("9007199254740993"), "BIGINT"); value != "9007199254740993" {
		t.Fatalf("expected MySQL BIGINT to become a string, got %#v", value)
	}

	if value := pgValue(int64(9007199254740993), 20); value != "9007199254740993" {
		t.Fatalf("expected PostgreSQL int8 to become a string, got %#v", value)
	}

	if value := normalizeJSON(json.Number("-9007199254740993")); value != "-9007199254740993" {
		t.Fatalf("expected JSON integers to stay exact, got %#v", value)
	}
}

func TestMySQLKeyArg(t *testing.T) {
	big, err := mysqlKeyArg(mysqlRowColumn{name: "id", dataType: "bigint"}, "9007199254740993")
	if err != nil || big != int64(9007199254740993) {
		t.Fatalf("big integer key: %#v err=%v", big, err)
	}

	unsigned, err := mysqlKeyArg(mysqlRowColumn{name: "id", dataType: "bigint"}, "18446744073709551615")
	if err != nil || unsigned != uint64(18446744073709551615) {
		t.Fatalf("unsigned key: %#v err=%v", unsigned, err)
	}

	text, err := mysqlKeyArg(mysqlRowColumn{name: "code", dataType: "varchar"}, "abc-1")
	if err != nil || text != "abc-1" {
		t.Fatalf("text key: %#v err=%v", text, err)
	}

	if _, err := mysqlKeyArg(mysqlRowColumn{name: "id", dataType: "int"}, "not-a-number"); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected an invalid integer to be rejected, got %v", err)
	}

	if _, err := mysqlKeyArg(mysqlRowColumn{name: "id", dataType: "int"}, nil); !errors.Is(err, ErrRowNotEditable) {
		t.Fatalf("expected a NULL key to be rejected, got %v", err)
	}
}

func TestMySQLTemporalKey(t *testing.T) {
	datetime, err := mysqlKeyArg(mysqlRowColumn{name: "at", dataType: "datetime"}, "2024-01-02T03:04:05.123456Z")
	if err != nil || datetime != "2024-01-02 03:04:05.123456" {
		t.Fatalf("datetime key: %#v err=%v", datetime, err)
	}

	date, err := mysqlKeyArg(mysqlRowColumn{name: "day", dataType: "date"}, "2024-01-02T00:00:00Z")
	if err != nil || date != "2024-01-02" {
		t.Fatalf("date key: %#v err=%v", date, err)
	}

	clock, err := mysqlKeyArg(mysqlRowColumn{name: "at", dataType: "time"}, "03:04:05.123456")
	if err != nil || clock != "03:04:05.123456" {
		t.Fatalf("time key: %#v err=%v", clock, err)
	}
}
