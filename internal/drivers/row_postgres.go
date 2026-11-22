package drivers

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

type pgRowColumn struct {
	name      string
	castType  string
	typeName  string
	nullable  bool
	generated bool
}

type pgRowMeta struct {
	view    bool
	columns map[string]pgRowColumn
	primary []string
}

// UpdateRow locks the row, verifies the displayed value is still current, and
// writes the new value. Session state is untouched because the table and every
// cast are fully qualified.
func (d *postgresDriver) UpdateRow(ctx context.Context, req UpdateRowRequest) (*UpdateRowResult, error) {
	schema := strings.TrimSpace(req.Ref.Schema)
	if schema == "" {
		schema = "public"
	}
	table := strings.TrimSpace(req.Ref.Table)
	if table == "" {
		return nil, fmt.Errorf("%w: table name is required", ErrRowNotEditable)
	}

	conn, err := d.pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Release()

	tx, err := conn.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	meta, err := d.rowMeta(ctx, tx, schema, table)
	if err != nil {
		return nil, err
	}
	if meta.view {
		return nil, fmt.Errorf("%w: views are read-only in the data browser", ErrRowNotEditable)
	}
	if len(meta.primary) == 0 {
		return nil, fmt.Errorf("%w: this table has no primary key", ErrRowNotEditable)
	}

	column, ok := meta.columns[req.Column]
	if !ok {
		return nil, fmt.Errorf("%w: column %q no longer exists", ErrRowNotEditable, req.Column)
	}
	if column.generated {
		return nil, fmt.Errorf("%w: generated columns cannot be edited", ErrRowNotEditable)
	}
	if column.typeName == "bytea" {
		return nil, fmt.Errorf("%w: binary columns cannot be edited as text", ErrRowNotEditable)
	}

	keyValues, err := rowKeyColumns(meta.primary, req.Key)
	if err != nil {
		return nil, err
	}

	qualified := quotePostgresIdentifier(schema) + "." + quotePostgresIdentifier(table)
	columnSQL := quotePostgresIdentifier(column.name)

	where, keyArgs, err := pgRowWhere(meta, keyValues, 1)
	if err != nil {
		return nil, err
	}

	selectSQL := "SELECT " + columnSQL + " FROM " + qualified + " WHERE " + where + " FOR UPDATE"
	current, found, err := pgReadColumn(ctx, tx, selectSQL, keyArgs)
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

	setClause := "NULL"
	updateArgs := make([]any, 0, len(meta.primary)+1)
	if !newNull {
		setClause = "$1::text::" + column.castType
		updateArgs = append(updateArgs, newText)
	}

	updateWhere, updateKeyArgs, err := pgRowWhere(meta, keyValues, len(updateArgs)+1)
	if err != nil {
		return nil, err
	}
	updateArgs = append(updateArgs, updateKeyArgs...)

	tag, err := tx.Exec(ctx, "UPDATE "+qualified+" SET "+columnSQL+" = "+setClause+" WHERE "+updateWhere, updateArgs...)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() != 1 {
		return nil, ErrRowConflict
	}

	readSQL := "SELECT " + columnSQL + " FROM " + qualified + " WHERE " + where
	updated, found, err := pgReadColumn(ctx, tx, readSQL, keyArgs)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, ErrRowConflict
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &UpdateRowResult{Value: updated}, nil
}

func pgRowWhere(meta *pgRowMeta, keyValues map[string]any, start int) (string, []any, error) {
	parts := make([]string, 0, len(meta.primary))
	args := make([]any, 0, len(meta.primary))

	for _, name := range meta.primary {
		value, exists := keyValues[name]
		if !exists {
			return "", nil, fmt.Errorf("%w: primary key column %q is missing", ErrRowNotEditable, name)
		}

		text, isNull, err := rowTextValue(value)
		if err != nil {
			return "", nil, fmt.Errorf("%w: %s", ErrRowNotEditable, err)
		}
		if isNull {
			return "", nil, fmt.Errorf("%w: primary key column %q is NULL", ErrRowNotEditable, name)
		}

		column := meta.columns[name]
		args = append(args, text)
		parts = append(parts, fmt.Sprintf("%s = $%d::text::%s",
			quotePostgresIdentifier(name), start+len(args)-1, column.castType))
	}

	return strings.Join(parts, " AND "), args, nil
}

func pgReadColumn(ctx context.Context, tx pgx.Tx, query string, args []any) (any, bool, error) {
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()

	if !rows.Next() {
		return nil, false, rows.Err()
	}

	values, err := rows.Values()
	if err != nil {
		return nil, false, err
	}

	fields := rows.FieldDescriptions()
	if len(fields) == 0 {
		return nil, false, errors.New("the queried column no longer exists")
	}

	return pgValue(values[0], fields[0].DataTypeOID), true, rows.Err()
}

func (d *postgresDriver) rowMeta(ctx context.Context, tx pgx.Tx, schema, table string) (*pgRowMeta, error) {
	var relkind string
	err := tx.QueryRow(ctx, `SELECT c.relkind::text
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = $2
			AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`, schema, table).Scan(&relkind)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("%w: table %q no longer exists", ErrRowNotEditable, table)
	}
	if err != nil {
		return nil, err
	}

	meta := &pgRowMeta{
		view:    relkind == "v" || relkind == "m",
		columns: map[string]pgRowColumn{},
	}

	rows, err := tx.Query(ctx, `SELECT a.attname,
			format_type(a.atttypid, a.atttypmod),
			t.typname,
			a.attnotnull,
			a.attgenerated::text
		FROM pg_attribute a
		JOIN pg_class c ON c.oid = a.attrelid
		JOIN pg_namespace n ON n.oid = c.relnamespace
		JOIN pg_type t ON t.oid = a.atttypid
		WHERE n.nspname = $1 AND c.relname = $2
			AND a.attnum > 0 AND NOT a.attisdropped
		ORDER BY a.attnum`, schema, table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var column pgRowColumn
		var notNull bool
		var generated string
		if err := rows.Scan(&column.name, &column.castType, &column.typeName, &notNull, &generated); err != nil {
			return nil, err
		}

		column.nullable = !notNull
		column.generated = generated != ""
		meta.columns[column.name] = column
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	primaryRows, err := tx.Query(ctx, `SELECT a.attname
		FROM pg_index ix
		JOIN pg_class c ON c.oid = ix.indrelid
		JOIN pg_namespace n ON n.oid = c.relnamespace
		JOIN LATERAL unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord) ON true
		JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
		WHERE n.nspname = $1 AND c.relname = $2 AND ix.indisprimary
		ORDER BY k.ord`, schema, table)
	if err != nil {
		return nil, err
	}
	defer primaryRows.Close()

	for primaryRows.Next() {
		var name string
		if err := primaryRows.Scan(&name); err != nil {
			return nil, err
		}
		meta.primary = append(meta.primary, name)
	}

	return meta, primaryRows.Err()
}

func quotePostgresIdentifier(value string) string {
	return `"` + strings.ReplaceAll(value, `"`, `""`) + `"`
}

// InsertRow adds one row. Omitted columns keep their database defaults, so an
// empty value list inserts a row made entirely of defaults.
func (d *postgresDriver) InsertRow(ctx context.Context, req InsertRowRequest) (*InsertRowResult, error) {
	schema := strings.TrimSpace(req.Ref.Schema)
	if schema == "" {
		schema = "public"
	}
	table := strings.TrimSpace(req.Ref.Table)
	if table == "" {
		return nil, fmt.Errorf("%w: table name is required", ErrRowNotEditable)
	}

	conn, err := d.pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Release()

	tx, err := conn.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	meta, err := d.rowMeta(ctx, tx, schema, table)
	if err != nil {
		return nil, err
	}
	if meta.view {
		return nil, fmt.Errorf("%w: views are read-only in the data browser", ErrRowNotEditable)
	}

	columnList := make([]string, 0, len(req.Values))
	placeholders := make([]string, 0, len(req.Values))
	args := make([]any, 0, len(req.Values))
	seen := make(map[string]struct{}, len(req.Values))

	for _, value := range req.Values {
		column, ok := meta.columns[value.Column]
		if !ok {
			return nil, fmt.Errorf("%w: column %q no longer exists", ErrRowNotEditable, value.Column)
		}
		if _, exists := seen[value.Column]; exists {
			return nil, fmt.Errorf("%w: duplicate column %q", ErrRowNotEditable, value.Column)
		}
		seen[value.Column] = struct{}{}

		if column.generated {
			return nil, fmt.Errorf("%w: generated columns cannot be inserted", ErrRowNotEditable)
		}
		if column.typeName == "bytea" {
			return nil, fmt.Errorf("%w: binary columns cannot be inserted as text", ErrRowNotEditable)
		}

		text, isNull, err := rowTextValue(value.Value)
		if err != nil {
			return nil, fmt.Errorf("%w: %s", ErrRowNotEditable, err)
		}
		if isNull && !column.nullable {
			return nil, fmt.Errorf("%w: %s does not allow NULL", ErrRowNotEditable, column.name)
		}

		if isNull {
			args = append(args, nil)
		} else {
			args = append(args, text)
		}
		columnList = append(columnList, quotePostgresIdentifier(column.name))
		placeholders = append(placeholders, fmt.Sprintf("$%d::text::%s", len(args), column.castType))
	}

	qualified := quotePostgresIdentifier(schema) + "." + quotePostgresIdentifier(table)
	statement := "INSERT INTO " + qualified
	if len(columnList) == 0 {
		statement += " DEFAULT VALUES"
	} else {
		statement += " (" + strings.Join(columnList, ", ") + ") VALUES (" +
			strings.Join(placeholders, ", ") + ")"
	}

	tag, err := tx.Exec(ctx, statement, args...)
	if err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &InsertRowResult{AffectedRows: tag.RowsAffected()}, nil
}
