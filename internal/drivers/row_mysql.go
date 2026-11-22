package drivers

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

type mysqlRowColumn struct {
	name      string
	dataType  string
	nullable  bool
	generated bool
	binary    bool
}

type mysqlRowMeta struct {
	view    bool
	columns map[string]mysqlRowColumn // keyed by lower-case name
	primary []string
}

var mysqlBinaryDataTypes = map[string]bool{
	"binary":     true,
	"varbinary":  true,
	"tinyblob":   true,
	"blob":       true,
	"mediumblob": true,
	"longblob":   true,
	"geometry":   true,
}

func mysqlGeneratedColumn(extra string) bool {
	extra = strings.ToUpper(extra)
	return strings.Contains(extra, "VIRTUAL GENERATED") || strings.Contains(extra, "STORED GENERATED")
}

// UpdateRow replaces one cell inside a transaction. The row is locked, the
// stored value is compared with the value the browser displayed, and only then
// is the new value written.
func (d *mysqlDriver) UpdateRow(ctx context.Context, req UpdateRowRequest) (*UpdateRowResult, error) {
	database := strings.TrimSpace(req.Ref.Database)
	if database == "" {
		database = d.spec.Database
	}
	table := strings.TrimSpace(req.Ref.Table)
	if table == "" {
		return nil, fmt.Errorf("%w: table name is required", ErrRowNotEditable)
	}

	pool, err := d.databasePool(ctx, database)
	if err != nil {
		return nil, err
	}

	tx, err := pool.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	meta, err := d.rowMeta(ctx, tx, database, table)
	if err != nil {
		return nil, err
	}
	if meta.view {
		return nil, fmt.Errorf("%w: views are read-only in the data browser", ErrRowNotEditable)
	}
	if len(meta.primary) == 0 {
		return nil, fmt.Errorf("%w: this table has no primary key", ErrRowNotEditable)
	}

	column, ok := meta.columns[strings.ToLower(req.Column)]
	if !ok {
		return nil, fmt.Errorf("%w: column %q no longer exists", ErrRowNotEditable, req.Column)
	}
	if column.generated {
		return nil, fmt.Errorf("%w: generated columns cannot be edited", ErrRowNotEditable)
	}
	if column.binary {
		return nil, fmt.Errorf("%w: binary columns cannot be edited as text", ErrRowNotEditable)
	}

	keyValues := make(map[string]any, len(req.Key))
	for _, key := range req.Key {
		name := strings.ToLower(strings.TrimSpace(key.Column))
		if _, exists := keyValues[name]; exists {
			return nil, fmt.Errorf("%w: duplicate primary key column %q", ErrRowNotEditable, key.Column)
		}
		keyValues[name] = key.Value
	}
	if len(keyValues) != len(meta.primary) {
		return nil, fmt.Errorf("%w: provide every primary key column", ErrRowNotEditable)
	}

	whereParts := make([]string, 0, len(meta.primary))
	keyArgs := make([]any, 0, len(meta.primary))
	for _, name := range meta.primary {
		value, exists := keyValues[strings.ToLower(name)]
		if !exists {
			return nil, fmt.Errorf("%w: primary key column %q is missing", ErrRowNotEditable, name)
		}

		keyArg, err := mysqlKeyArg(meta.columns[strings.ToLower(name)], value)
		if err != nil {
			return nil, err
		}

		whereParts = append(whereParts, quoteMySQLIdentifier(name)+" = ?")
		keyArgs = append(keyArgs, keyArg)
	}

	qualified := quoteMySQLIdentifier(database) + "." + quoteMySQLIdentifier(table)
	columnSQL := quoteMySQLIdentifier(column.name)
	where := " WHERE " + strings.Join(whereParts, " AND ")
	selectSQL := "SELECT " + columnSQL + " FROM " + qualified + where + " FOR UPDATE"

	current, found, err := mysqlReadCell(ctx, tx, selectSQL, column.dataType, keyArgs...)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, ErrRowConflict
	}
	if !rowValuesEqual(current, req.Original) {
		return nil, ErrRowConflict
	}

	newText, newNull, err := rowTextValue(req.Value)
	if err != nil {
		return nil, fmt.Errorf("%w: %s", ErrRowNotEditable, err)
	}
	if newNull && !column.nullable {
		return nil, fmt.Errorf("%w: %s does not allow NULL", ErrRowNotEditable, column.name)
	}

	var setArg any
	if !newNull {
		setArg = newText
	}

	// MySQL reports changed rows, not matched rows, so a write that the
	// collation or a trigger considers a no-op would look like zero rows. The
	// row was locked above; the read-back below decides what actually happened.
	if _, err := tx.ExecContext(ctx,
		"UPDATE "+qualified+" SET "+columnSQL+" = ?"+where,
		append([]any{setArg}, keyArgs...)...); err != nil {
		return nil, err
	}

	updated, found, err := mysqlReadCell(ctx, tx,
		"SELECT "+columnSQL+" FROM "+qualified+where, column.dataType, keyArgs...)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, ErrRowConflict
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &UpdateRowResult{Value: updated}, nil
}

// mysqlKeyArg keeps integer keys as numbers. The browser receives large
// integers as strings to avoid JavaScript precision loss; comparing such a
// string with a BIGINT column would go through DOUBLE in MySQL and could match
// the wrong row.
func mysqlKeyArg(column mysqlRowColumn, value any) (any, error) {
	text, isNull, err := rowTextValue(value)
	if err != nil {
		return nil, fmt.Errorf("%w: %s", ErrRowNotEditable, err)
	}
	if isNull {
		return nil, fmt.Errorf("%w: primary key column %q is NULL", ErrRowNotEditable, column.name)
	}

	switch column.dataType {
	case "tinyint", "smallint", "mediumint", "int", "integer", "bigint", "year", "bit":
		if parsed, err := strconv.ParseInt(text, 10, 64); err == nil {
			return parsed, nil
		}
		if parsed, err := strconv.ParseUint(text, 10, 64); err == nil {
			return parsed, nil
		}
		return nil, fmt.Errorf("%w: %q is not a valid integer for %s",
			ErrRowNotEditable, text, column.name)
	case "date", "datetime", "timestamp":
		return mysqlTemporalKey(text, column.dataType), nil
	default:
		return text, nil
	}
}

// mysqlTemporalKey rewrites the RFC 3339 value shown in the grid into MySQL's
// literal form. A key comparison must not depend on the server accepting a
// trailing timezone designator.
func mysqlTemporalKey(text, dataType string) any {
	for _, layout := range []string{
		time.RFC3339Nano,
		"2006-01-02 15:04:05.999999",
		"2006-01-02",
	} {
		parsed, err := time.Parse(layout, text)
		if err != nil {
			continue
		}
		if dataType == "date" {
			return parsed.Format("2006-01-02")
		}
		return parsed.UTC().Format("2006-01-02 15:04:05.999999")
	}

	return text
}

func mysqlReadCell(ctx context.Context, tx *sql.Tx, query, dataType string, args ...any) (any, bool, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = rows.Close() }()

	if !rows.Next() {
		return nil, false, rows.Err()
	}

	var raw sql.RawBytes
	if err := rows.Scan(&raw); err != nil {
		return nil, false, err
	}

	return mysqlValue(raw, dataType), true, rows.Err()
}

func (d *mysqlDriver) rowMeta(ctx context.Context, tx *sql.Tx, database, table string) (*mysqlRowMeta, error) {
	var tableType string
	err := tx.QueryRowContext(ctx,
		`SELECT table_type FROM information_schema.tables WHERE table_schema = ? AND table_name = ?`,
		database, table).Scan(&tableType)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("%w: table %q no longer exists", ErrRowNotEditable, table)
	}
	if err != nil {
		return nil, err
	}

	meta := &mysqlRowMeta{
		view:    strings.Contains(strings.ToUpper(tableType), "VIEW"),
		columns: map[string]mysqlRowColumn{},
	}

	rows, err := tx.QueryContext(ctx, `SELECT column_name, data_type, is_nullable, extra,
			COALESCE(character_set_name, '')
		FROM information_schema.columns
		WHERE table_schema = ? AND table_name = ?`, database, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	for rows.Next() {
		var name, dataType, nullable, extra, charset string
		if err := rows.Scan(&name, &dataType, &nullable, &extra, &charset); err != nil {
			return nil, err
		}

		lowerType := strings.ToLower(dataType)
		meta.columns[strings.ToLower(name)] = mysqlRowColumn{
			name:      name,
			dataType:  lowerType,
			nullable:  strings.EqualFold(nullable, "YES"),
			generated: mysqlGeneratedColumn(extra),
			binary:    strings.EqualFold(charset, "binary") || mysqlBinaryDataTypes[lowerType],
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	primaryRows, err := tx.QueryContext(ctx, `SELECT column_name
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ? AND index_name = 'PRIMARY'
		ORDER BY seq_in_index`, database, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = primaryRows.Close() }()

	for primaryRows.Next() {
		var name sql.NullString
		if err := primaryRows.Scan(&name); err != nil {
			return nil, err
		}
		if name.Valid && name.String != "" {
			meta.primary = append(meta.primary, name.String)
		}
	}

	return meta, primaryRows.Err()
}

// InsertRow adds one row. Omitted columns keep their database defaults, so an
// empty value list inserts a row made entirely of defaults.
func (d *mysqlDriver) InsertRow(ctx context.Context, req InsertRowRequest) (*InsertRowResult, error) {
	database := strings.TrimSpace(req.Ref.Database)
	if database == "" {
		database = d.spec.Database
	}
	table := strings.TrimSpace(req.Ref.Table)
	if table == "" {
		return nil, fmt.Errorf("%w: table name is required", ErrRowNotEditable)
	}

	pool, err := d.databasePool(ctx, database)
	if err != nil {
		return nil, err
	}

	tx, err := pool.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	meta, err := d.rowMeta(ctx, tx, database, table)
	if err != nil {
		return nil, err
	}
	if meta.view {
		return nil, fmt.Errorf("%w: views are read-only in the data browser", ErrRowNotEditable)
	}

	columns := make([]string, 0, len(req.Values))
	args := make([]any, 0, len(req.Values))
	seen := make(map[string]struct{}, len(req.Values))

	for _, value := range req.Values {
		name := strings.ToLower(strings.TrimSpace(value.Column))
		column, ok := meta.columns[name]
		if !ok {
			return nil, fmt.Errorf("%w: column %q no longer exists", ErrRowNotEditable, value.Column)
		}
		if _, exists := seen[name]; exists {
			return nil, fmt.Errorf("%w: duplicate column %q", ErrRowNotEditable, value.Column)
		}
		seen[name] = struct{}{}

		if column.generated {
			return nil, fmt.Errorf("%w: generated columns cannot be inserted", ErrRowNotEditable)
		}
		if column.binary {
			return nil, fmt.Errorf("%w: binary columns cannot be inserted as text", ErrRowNotEditable)
		}

		text, isNull, err := rowTextValue(value.Value)
		if err != nil {
			return nil, fmt.Errorf("%w: %s", ErrRowNotEditable, err)
		}
		if isNull && !column.nullable {
			return nil, fmt.Errorf("%w: %s does not allow NULL", ErrRowNotEditable, column.name)
		}

		columns = append(columns, quoteMySQLIdentifier(column.name))
		if isNull {
			args = append(args, nil)
		} else {
			args = append(args, text)
		}
	}

	qualified := quoteMySQLIdentifier(database) + "." + quoteMySQLIdentifier(table)
	statement := "INSERT INTO " + qualified
	if len(columns) == 0 {
		statement += " () VALUES ()"
	} else {
		placeholders := make([]string, len(columns))
		for index := range placeholders {
			placeholders[index] = "?"
		}
		statement += " (" + strings.Join(columns, ", ") + ") VALUES (" +
			strings.Join(placeholders, ", ") + ")"
	}

	result, err := tx.ExecContext(ctx, statement, args...)
	if err != nil {
		return nil, err
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &InsertRowResult{AffectedRows: affected}, nil
}
