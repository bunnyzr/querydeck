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

// UpdateRow replaces one cell by primary key. It does not compare the value
// that was displayed: the browser identifies the row by its primary key, and
// concurrent writes are last-write-wins, like a database grid.
func (d *mysqlDriver) UpdateRow(ctx context.Context, req UpdateRowRequest) (*UpdateRowResult, error) {
	database := strings.TrimSpace(req.Ref.Database)
	if database == "" {
		database = d.spec.Database
	}
	table := strings.TrimSpace(req.Ref.Table)
	if table == "" {
		return nil, fmt.Errorf("%w: table name is required", ErrRowNotEditable)
	}

	conn, err := d.db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer discardMySQLSession(conn)
	tx, err := conn.BeginTx(ctx, nil)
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

	keyValues, err := mysqlRowKeyValues(meta.primary, req.Key)
	if err != nil {
		return nil, err
	}

	where, keyArgs, err := mysqlRowWhere(meta, keyValues)
	if err != nil {
		return nil, err
	}

	qualified := quoteMySQLIdentifier(database) + "." + quoteMySQLIdentifier(table)
	columnSQL := quoteMySQLIdentifier(column.name)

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

	result, err := tx.ExecContext(ctx,
		"UPDATE "+qualified+" SET "+columnSQL+" = ? WHERE "+where,
		append([]any{setArg}, keyArgs...)...)
	if err != nil {
		return nil, err
	}

	// The update uses the old key. If the edited column is part of the primary
	// key, the read-back has to use the new key instead.
	readWhere, readArgs := where, keyArgs
	pkEdited := false
	for _, primary := range meta.primary {
		if !strings.EqualFold(primary, column.name) {
			continue
		}

		pkEdited = true
		readValues := make(map[string]any, len(keyValues))
		for name, value := range keyValues {
			readValues[name] = value
		}
		readValues[strings.ToLower(column.name)] = req.Value

		readWhere, readArgs, err = mysqlRowWhere(meta, readValues)
		if err != nil {
			return nil, err
		}
		break
	}

	// MySQL reports changed rows rather than matched rows. For a key change a
	// zero count means the original row was not found (an unchanged key is
	// filtered by the editor before saving).
	if pkEdited {
		affected, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}
		if affected == 0 {
			return nil, ErrRowConflict
		}
	}

	updated, found, err := mysqlReadCell(ctx, tx,
		"SELECT "+columnSQL+" FROM "+qualified+" WHERE "+readWhere, column.dataType, readArgs...)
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

// DeleteRows removes rows by primary key. Every key is deleted in one
// transaction, so a missing row or a constraint error leaves the table
// unchanged.
func (d *mysqlDriver) DeleteRows(ctx context.Context, req DeleteRowsRequest) (*DeleteRowsResult, error) {
	database := strings.TrimSpace(req.Ref.Database)
	if database == "" {
		database = d.spec.Database
	}
	table := strings.TrimSpace(req.Ref.Table)
	if table == "" {
		return nil, fmt.Errorf("%w: table name is required", ErrRowNotEditable)
	}
	if len(req.Keys) == 0 {
		return nil, fmt.Errorf("%w: at least one row key is required", ErrRowNotEditable)
	}

	conn, err := d.db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer discardMySQLSession(conn)
	tx, err := conn.BeginTx(ctx, nil)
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

	qualified := quoteMySQLIdentifier(database) + "." + quoteMySQLIdentifier(table)
	var affected int64
	for _, key := range req.Keys {
		keyValues, err := mysqlRowKeyValues(meta.primary, key)
		if err != nil {
			return nil, err
		}

		where, args, err := mysqlRowWhere(meta, keyValues)
		if err != nil {
			return nil, err
		}

		result, err := tx.ExecContext(ctx, "DELETE FROM "+qualified+" WHERE "+where, args...)
		if err != nil {
			return nil, err
		}
		deleted, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}
		if deleted == 0 {
			return nil, ErrRowConflict
		}
		affected += deleted
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &DeleteRowsResult{AffectedRows: affected}, nil
}

// mysqlRowKeyValues normalizes the key names and checks the key list matches
// the table's primary key before the values reach the WHERE builder.
func mysqlRowKeyValues(primary []string, keys []RowKey) (map[string]any, error) {
	values := make(map[string]any, len(keys))
	for _, key := range keys {
		name := strings.ToLower(strings.TrimSpace(key.Column))
		if _, exists := values[name]; exists {
			return nil, fmt.Errorf("%w: duplicate primary key column %q", ErrRowNotEditable, key.Column)
		}
		values[name] = key.Value
	}
	if len(values) != len(primary) {
		return nil, fmt.Errorf("%w: provide every primary key column", ErrRowNotEditable)
	}
	return values, nil
}

// mysqlRowWhere renders the primary-key predicate and its bound arguments.
func mysqlRowWhere(meta *mysqlRowMeta, values map[string]any) (string, []any, error) {
	parts := make([]string, 0, len(meta.primary))
	args := make([]any, 0, len(meta.primary))

	for _, name := range meta.primary {
		value, exists := values[strings.ToLower(name)]
		if !exists {
			return "", nil, fmt.Errorf("%w: primary key column %q is missing", ErrRowNotEditable, name)
		}

		keyArg, err := mysqlKeyArg(meta.columns[strings.ToLower(name)], value)
		if err != nil {
			return "", nil, err
		}

		parts = append(parts, quoteMySQLIdentifier(name)+" = ?")
		args = append(args, keyArg)
	}

	return strings.Join(parts, " AND "), args, nil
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

	conn, err := d.db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer discardMySQLSession(conn)
	tx, err := conn.BeginTx(ctx, nil)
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
