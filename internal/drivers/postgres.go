package drivers

import (
	"context"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

type postgresDriver struct {
	pool *pgxpool.Pool
	spec ConnSpec
}

func openPostgres(ctx context.Context, spec ConnSpec) (Driver, error) {
	u := url.URL{Scheme: "postgres", Host: joinHostPort(spec.Host, spec.Port)}
	if spec.Database != "" {
		u.Path = "/" + spec.Database
	}

	if spec.Username != "" {
		u.User = url.UserPassword(spec.Username, spec.Credentials.Password)
	}

	sslMode := optionString(spec.Options, "sslMode", "prefer")
	if sslMode == "preferred" {
		sslMode = "prefer"
	}

	query := url.Values{}
	query.Set("sslmode", sslMode)
	query.Set("connect_timeout", "10")
	query.Set("application_name", "querydeck")
	u.RawQuery = query.Encode()

	cfg, err := pgxpool.ParseConfig(u.String())
	if err != nil {
		return nil, fmt.Errorf("invalid PostgreSQL configuration: %w", err)
	}

	cfg.MaxConns = driverPoolSize
	cfg.MinConns = 0
	cfg.MaxConnLifetime = 30 * time.Minute
	cfg.MaxConnIdleTime = 5 * time.Minute
	cfg.ConnConfig.ConnectTimeout = 10 * time.Second

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("connect to PostgreSQL at %s: %w", u.Host, err)
	}

	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("connect to PostgreSQL at %s: %w", u.Host, err)
	}

	return &postgresDriver{pool: pool, spec: spec}, nil
}

func (d *postgresDriver) Type() SourceType { return SourcePostgres }

func (d *postgresDriver) Test(ctx context.Context) error {
	return d.pool.Ping(ctx)
}

func (d *postgresDriver) Close() error {
	d.pool.Close()
	return nil
}

func (d *postgresDriver) Execute(ctx context.Context, req ExecuteRequest) (*ExecuteResponse, error) {
	if req.Kind != "sql" {
		return nil, fmt.Errorf("this connection accepts SQL statements, not %q", req.Kind)
	}

	statements, err := splitSQL(req.SQL, SourcePostgres)
	if err != nil {
		return &ExecuteResponse{Error: &ExecuteError{Message: err.Error()}}, nil
	}

	if len(statements) == 0 {
		return &ExecuteResponse{Error: &ExecuteError{Message: "Enter a SQL statement to run."}}, nil
	}

	limit := req.Limit
	if limit <= 0 {
		limit = 200
	}

	conn, err := d.pool.Acquire(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return &ExecuteResponse{Error: &ExecuteError{Message: describeContextError(ctx, err)}}, nil
		}
		return nil, fmt.Errorf("could not acquire a PostgreSQL session: %w", err)
	}
	defer conn.Release()
	defer func() {
		if err := resetPostgresSession(conn); err != nil {
			discardPostgresConn(conn)
		}
	}()

	if schema := strings.TrimSpace(req.Schema); schema != "" {
		if _, err := conn.Exec(ctx, `SELECT set_config('search_path', quote_ident($1), false)`, schema); err != nil {
			return &ExecuteResponse{Error: &ExecuteError{Message: fmt.Sprintf("Could not select schema %q: %v", schema, err)}}, nil
		}
	}

	response := &ExecuteResponse{Results: make([]QueryResult, 0, len(statements))}
	for index, statement := range statements {
		if err := ctx.Err(); err != nil {
			response.Error = errorAt(index, describeContextError(ctx, err))
			break
		}

		started := time.Now()
		result, execErr := d.runStatement(ctx, conn, statement, limit, started)
		if result != nil {
			response.Results = append(response.Results, *result)
		}
		if execErr != nil {
			response.Error = errorAt(index, execErr.Error())
			break
		}
	}

	return response, nil
}

// resetPostgresSession clears session state before the pooled connection is
// reused by another user. A transaction must finish inside one execution.
// DISCARD ALL would also deallocate pgx's cached statements and break the
// pool, so reset the individual pieces instead. Any failure causes the caller
// to discard the physical connection instead of returning it to the pool.
func resetPostgresSession(conn *pgxpool.Conn) error {
	resetCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Simple protocol sends the whole reset sequence in one round trip.
	const resetSQL = `ROLLBACK; RESET ROLE; RESET SESSION AUTHORIZATION; RESET ALL; DISCARD TEMP; SELECT pg_advisory_unlock_all(); UNLISTEN *`
	if _, err := conn.Conn().PgConn().Exec(resetCtx, resetSQL).ReadAll(); err != nil {
		return fmt.Errorf("reset PostgreSQL session: %w", err)
	}

	// pgx caches prepared statements under generated names, so a plain
	// DEALLOCATE ALL would leave its client cache stale. DeallocateAll clears
	// both the server statements and the pgx caches.
	if err := conn.Conn().DeallocateAll(resetCtx); err != nil {
		return fmt.Errorf("reset PostgreSQL prepared statements: %w", err)
	}
	return nil
}

func discardPostgresConn(conn *pgxpool.Conn) {
	raw := conn.Hijack()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = raw.Close(ctx)
}

func (d *postgresDriver) runStatement(ctx context.Context, conn *pgxpool.Conn, statement string, limit int, started time.Time) (*QueryResult, error) {
	rows, err := conn.Query(ctx, statement)
	if err != nil {
		return nil, err
	}

	fields := rows.FieldDescriptions()
	typeMap := pgtype.NewMap()
	columns := make([]QueryColumn, len(fields))
	for i, field := range fields {
		columns[i] = QueryColumn{Name: field.Name, Type: pgTypeName(typeMap, field.DataTypeOID)}
	}

	data := make([][]any, 0, min(limit, 64))
	truncated := false

	for rows.Next() {
		if len(data) >= limit {
			truncated = true
			break
		}

		values, err := rows.Values()
		if err != nil {
			readErr := rows.Err()
			rows.Close()
			if readErr == nil {
				readErr = err
			}
			return partialResult(statement, columns, data, time.Since(started), truncated), readErr
		}

		row := make([]any, len(values))
		for i, value := range values {
			row[i] = pgValue(value, fields[i].DataTypeOID)
		}
		data = append(data, row)
	}

	readErr := rows.Err()
	rows.Close()
	commandTag := rows.CommandTag()

	if readErr != nil {
		return partialResult(statement, columns, data, time.Since(started), truncated), readErr
	}

	affected := commandTag.RowsAffected()
	if len(fields) == 0 {
		message := "Statement completed"
		if affected > 0 {
			message = pluralRows(affected) + " affected"
		} else if tag := commandTag.String(); tag != "" {
			message = tag
		}

		return &QueryResult{
			Kind:         "message",
			Statement:    truncateText(statement, 4000),
			Message:      message,
			AffectedRows: affected,
			DurationMs:   time.Since(started).Milliseconds(),
		}, nil
	}

	return &QueryResult{
		Kind:         "table",
		Statement:    truncateText(statement, 4000),
		Columns:      columns,
		Rows:         data,
		RowCount:     int64(len(data)),
		AffectedRows: affected,
		DurationMs:   time.Since(started).Milliseconds(),
		Truncated:    truncated,
	}, nil
}

func partialResult(statement string, columns []QueryColumn, data [][]any, elapsed time.Duration, truncated bool) *QueryResult {
	return &QueryResult{
		Kind:       "table",
		Statement:  truncateText(statement, 4000),
		Columns:    columns,
		Rows:       data,
		RowCount:   int64(len(data)),
		DurationMs: elapsed.Milliseconds(),
		Truncated:  truncated,
	}
}

func pgTypeName(typeMap *pgtype.Map, oid uint32) string {
	if t, ok := typeMap.TypeForOID(oid); ok {
		return t.Name
	}
	return "oid:" + strconv.FormatUint(uint64(oid), 10)
}

func pgValue(value any, oid uint32) any {
	switch v := value.(type) {
	case nil, bool, string:
		return v
	case float64:
		return normalizeJSON(v)
	case int64:
		return safeInteger(v)
	case int:
		return safeInteger(int64(v))
	case int8:
		return safeInteger(int64(v))
	case int16:
		return safeInteger(int64(v))
	case int32:
		return safeInteger(int64(v))
	case uint64:
		return normalizeGeneric(v)
	case float32:
		return normalizeJSON(float64(v))
	case time.Time:
		return v.UTC().Format(time.RFC3339Nano)
	case json.RawMessage:
		return jsonCell(v)
	case []byte:
		switch oid {
		case 17: // bytea
			body, truncated := hexBody(v)
			out := "\\x" + body
			if truncated {
				out += "… [truncated]"
			}
			return out
		case 114, 3802: // json, jsonb
			return jsonCell(v)
		default:
			return byteCell(v)
		}
	case [16]byte:
		if oid == 2950 {
			return formatUUID(v[:])
		}
		return hexCell(v[:])
	case [][16]byte:
		out := make([]any, len(v))
		for i := range v {
			out[i] = formatUUID(v[i][:])
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i := range v {
			out[i] = normalizeGeneric(v[i])
		}
		return out
	case pgtype.Time:
		return formatPGTime(v.Microseconds)
	case driver.Valuer:
		raw, err := v.Value()
		if err != nil {
			return jsonFallback(v)
		}
		return jsonFallbackValue(raw)
	default:
		return jsonFallback(v)
	}
}

func formatPGTime(microseconds int64) string {
	negative := microseconds < 0
	if negative {
		microseconds = -microseconds
	}

	hours := microseconds / 3_600_000_000
	microseconds %= 3_600_000_000
	minutes := microseconds / 60_000_000
	microseconds %= 60_000_000
	seconds := microseconds / 1_000_000
	micros := microseconds % 1_000_000

	out := fmt.Sprintf("%02d:%02d:%02d.%06d", hours, minutes, seconds, micros)
	if negative {
		out = "-" + out
	}
	return out
}

func (d *postgresDriver) Schema(ctx context.Context, path []string) ([]SchemaNode, error) {
	switch len(path) {
	case 0:
		return d.schemaNamespaces(ctx)
	case 1:
		return d.schemaTables(ctx, path[0])
	case 2:
		return d.schemaColumns(ctx, path[0], path[1])
	default:
		return nil, nil
	}
}

func (d *postgresDriver) schemaNamespaces(ctx context.Context) ([]SchemaNode, error) {
	rows, err := d.pool.Query(ctx, `SELECT nspname
		FROM pg_namespace
		WHERE nspname NOT IN ('pg_catalog', 'information_schema')
			AND nspname NOT LIKE 'pg_toast%'
			AND nspname NOT LIKE 'pg_temp%'
		ORDER BY nspname`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	nodes := make([]SchemaNode, 0)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}

		nodes = append(nodes, SchemaNode{
			ID:         "schema:" + name,
			Name:       name,
			Kind:       "schema",
			Path:       EncodePath(name),
			Expandable: true,
		})
	}

	return nodes, rows.Err()
}

func (d *postgresDriver) schemaTables(ctx context.Context, schema string) ([]SchemaNode, error) {
	rows, err := d.pool.Query(ctx, `SELECT c.relname, c.relkind::text
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
		ORDER BY c.relname`, schema)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	nodes := make([]SchemaNode, 0)
	for rows.Next() {
		var name, relkind string
		if err := rows.Scan(&name, &relkind); err != nil {
			return nil, err
		}

		kind := "table"
		detail := ""
		switch relkind {
		case "v":
			kind = "view"
		case "m":
			kind = "view"
			detail = "materialized view"
		case "p":
			detail = "partitioned"
		case "f":
			detail = "foreign table"
		}

		nodes = append(nodes, SchemaNode{
			ID:         kind + ":" + schema + "." + name,
			Name:       name,
			Kind:       kind,
			Detail:     detail,
			Path:       EncodePath(schema, name),
			Expandable: true,
			Meta:       map[string]any{"schema": schema},
		})
	}

	return nodes, rows.Err()
}

func (d *postgresDriver) schemaColumns(ctx context.Context, schema, table string) ([]SchemaNode, error) {
	rows, err := d.pool.Query(ctx, `SELECT column_name, data_type, is_nullable
		FROM information_schema.columns
		WHERE table_schema = $1 AND table_name = $2
		ORDER BY ordinal_position`, schema, table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	nodes := make([]SchemaNode, 0)
	for rows.Next() {
		var name, dataType, nullable string
		if err := rows.Scan(&name, &dataType, &nullable); err != nil {
			return nil, err
		}

		nodes = append(nodes, SchemaNode{
			ID:         "column:" + schema + "." + table + "." + name,
			Name:       name,
			Kind:       "column",
			Detail:     dataType,
			Expandable: false,
			Meta:       map[string]any{"nullable": nullable == "YES"},
		})
	}

	return nodes, rows.Err()
}

func (d *postgresDriver) Catalog(ctx context.Context, schemas []string) (*Catalog, error) {
	names, err := d.catalogSchemaNames(ctx)
	if err != nil {
		return nil, err
	}

	searchPath, err := d.catalogSearchPath(ctx)
	if err != nil {
		return nil, err
	}

	requested := schemas
	if len(requested) == 0 {
		requested = searchPath
	}

	catalog := &Catalog{
		SearchPath:  searchPath,
		SchemaNames: names,
		Schemas:     []CatalogSchema{},
	}
	if len(requested) == 0 {
		return catalog, nil
	}

	rows, err := d.catalogRows(ctx, requested)
	if err != nil {
		return nil, err
	}
	catalog.Schemas = groupCatalogRows(rows)

	return catalog, nil
}

func (d *postgresDriver) catalogSchemaNames(ctx context.Context) ([]string, error) {
	nodes, err := d.schemaNamespaces(ctx)
	if err != nil {
		return nil, err
	}

	names := make([]string, 0, len(nodes))
	for _, node := range nodes {
		names = append(names, node.Name)
	}

	return names, nil
}

func (d *postgresDriver) catalogSearchPath(ctx context.Context) ([]string, error) {
	var paths []string
	if err := d.pool.QueryRow(ctx, `SELECT current_schemas(false)::text[]`).Scan(&paths); err != nil {
		return nil, err
	}
	if paths == nil {
		paths = []string{}
	}

	return paths, nil
}

func (d *postgresDriver) catalogRows(ctx context.Context, schemas []string) ([]catalogRow, error) {
	rows, err := d.pool.Query(ctx, `SELECT n.nspname, c.relname, c.relkind::text, a.attname
		FROM pg_attribute a
		JOIN pg_class c ON c.oid = a.attrelid
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname::text = ANY($1)
			AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
			AND a.attnum > 0
			AND NOT a.attisdropped
		ORDER BY n.nspname, c.relname, a.attnum`, schemas)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]catalogRow, 0)
	for rows.Next() {
		var schema, table, relkind, column string
		if err := rows.Scan(&schema, &table, &relkind, &column); err != nil {
			return nil, err
		}

		kind := "table"
		switch relkind {
		case "v", "m":
			kind = "view"
		}
		out = append(out, catalogRow{Schema: schema, Table: table, Kind: kind, Column: column})
	}

	return out, rows.Err()
}
