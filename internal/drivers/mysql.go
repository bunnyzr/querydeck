package drivers

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/go-sql-driver/mysql"
)

type mysqlDriver struct {
	db   *sql.DB
	spec ConnSpec

	mu    sync.Mutex
	pools map[string]*sql.DB
}

func mysqlConfig(spec ConnSpec, database string) *mysql.Config {
	cfg := mysql.NewConfig()
	cfg.User = spec.Username
	cfg.Passwd = spec.Credentials.Password
	cfg.Net = "tcp"
	cfg.Addr = joinHostPort(spec.Host, spec.Port)
	cfg.DBName = database
	cfg.ParseTime = true
	cfg.Loc = time.UTC
	cfg.Timeout = 10 * time.Second
	cfg.WriteTimeout = 30 * time.Second
	cfg.Params = map[string]string{"charset": "utf8mb4"}

	switch optionString(spec.Options, "sslMode", "prefer") {
	case "disable":
		cfg.TLSConfig = "false"
	case "require":
		cfg.TLSConfig = "skip-verify"
	case "verify-full":
		cfg.TLSConfig = "true"
	default:
		cfg.TLSConfig = "preferred"
	}

	return cfg
}

func configureMySQLDB(db *sql.DB) {
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)
	db.SetConnMaxLifetime(30 * time.Minute)
	db.SetConnMaxIdleTime(5 * time.Minute)
}

func openMySQL(ctx context.Context, spec ConnSpec) (Driver, error) {
	cfg := mysqlConfig(spec, spec.Database)

	db, err := sql.Open("mysql", cfg.FormatDSN())
	if err != nil {
		return nil, fmt.Errorf("open MySQL: %w", err)
	}
	configureMySQLDB(db)

	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("connect to MySQL at %s: %w", cfg.Addr, err)
	}

	return &mysqlDriver{db: db, spec: spec, pools: map[string]*sql.DB{}}, nil
}

// databasePool returns a pool bound to one database. MySQL session state from
// USE cannot be reliably reset in a shared pool, so each selected database gets
// its own small pool instead.
func (d *mysqlDriver) databasePool(ctx context.Context, database string) (*sql.DB, error) {
	database = strings.TrimSpace(database)
	if database == "" || database == d.spec.Database {
		return d.db, nil
	}

	d.mu.Lock()
	pool := d.pools[database]
	d.mu.Unlock()
	if pool != nil {
		return pool, nil
	}

	cfg := mysqlConfig(d.spec, database)
	pool, err := sql.Open("mysql", cfg.FormatDSN())
	if err != nil {
		return nil, fmt.Errorf("open MySQL database %q: %w", database, err)
	}
	configureMySQLDB(pool)

	if err := pool.PingContext(ctx); err != nil {
		_ = pool.Close()
		return nil, fmt.Errorf("select MySQL database %q: %w", database, err)
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	if existing := d.pools[database]; existing != nil {
		_ = pool.Close()
		return existing, nil
	}
	d.pools[database] = pool
	return pool, nil
}

func (d *mysqlDriver) Type() SourceType { return SourceMySQL }

func (d *mysqlDriver) Test(ctx context.Context) error {
	return d.db.PingContext(ctx)
}

func (d *mysqlDriver) Close() error {
	d.mu.Lock()
	pools := make([]*sql.DB, 0, len(d.pools))
	for _, pool := range d.pools {
		pools = append(pools, pool)
	}
	d.pools = map[string]*sql.DB{}
	d.mu.Unlock()

	var firstErr error
	for _, pool := range pools {
		if err := pool.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if err := d.db.Close(); err != nil && firstErr == nil {
		firstErr = err
	}
	return firstErr
}

func (d *mysqlDriver) Execute(ctx context.Context, req ExecuteRequest) (*ExecuteResponse, error) {
	if req.Kind != "sql" {
		return nil, fmt.Errorf("this connection accepts SQL statements, not %q", req.Kind)
	}

	statements, err := splitSQL(req.SQL, SourceMySQL)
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

	effectiveDatabase := strings.TrimSpace(req.Database)
	if effectiveDatabase == "" {
		effectiveDatabase = d.spec.Database
	}

	pool, err := d.databasePool(ctx, effectiveDatabase)
	if err != nil {
		return &ExecuteResponse{Error: &ExecuteError{Message: err.Error()}}, nil
	}

	response := &ExecuteResponse{Results: make([]QueryResult, 0, len(statements))}
	conn, err := pool.Conn(ctx)
	if err != nil {
		response.Error = &ExecuteError{Message: err.Error()}
		return response, nil
	}
	defer resetMySQLSession(conn, effectiveDatabase)

	// Leave SHOW WARNINGS as a normal result table when the script asks for it
	// explicitly, instead of also copying the diagnostics above the grid.
	collectMessages := !mysqlRequestsWarnings(statements)

	for index, statement := range statements {
		if err := ctx.Err(); err != nil {
			response.Error = errorAt(index, describeContextError(ctx, err))
			break
		}

		started := time.Now()
		var execErr error
		if mysqlNeedsQuery(statement) {
			results, queryErr := d.runQuery(ctx, conn, statement, limit, started, collectMessages)
			response.Results = append(response.Results, results...)
			execErr = queryErr
		} else {
			result, execErrResult := d.runExec(ctx, conn, statement, started, collectMessages)
			if result != nil {
				response.Results = append(response.Results, *result)
			}
			execErr = execErrResult
		}

		if execErr != nil {
			response.Error = errorAt(index, execErr.Error())
			break
		}
	}

	return response, nil
}

// resetMySQLSession makes each execution self-contained. The pool is shared,
// so session variables, temporary tables, prepared statements, and an
// unfinished transaction must not leak into the next request.
func resetMySQLSession(conn *sql.Conn, database string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	if _, err := conn.ExecContext(ctx, "RESET CONNECTION"); err != nil {
		// RESET CONNECTION exists since MySQL 5.7.3. If the server rejects it,
		// at least restore the settings that change write semantics.
		_, _ = conn.ExecContext(ctx, "ROLLBACK")
		_, _ = conn.ExecContext(ctx, "SET SESSION autocommit = 1, sql_mode = DEFAULT, time_zone = SYSTEM")
	}

	// RESET CONNECTION restores server defaults, so reapply the connection's
	// character set and database context.
	_, _ = conn.ExecContext(ctx, "SET NAMES utf8mb4")
	if database != "" {
		_, _ = conn.ExecContext(ctx, "USE "+quoteMySQLIdentifier(database))
	}
	_ = conn.Close()
}

func quoteMySQLIdentifier(value string) string {
	return "`" + strings.ReplaceAll(value, "`", "``") + "`"
}

func mysqlRequestsWarnings(statements []string) bool {
	for _, statement := range statements {
		if strings.Contains(strings.ToUpper(statement), "SHOW WARNINGS") {
			return true
		}
	}

	return false
}

func (d *mysqlDriver) runQuery(ctx context.Context, conn *sql.Conn, statement string, limit int, started time.Time, collectMessages bool) ([]QueryResult, error) {
	rows, err := conn.QueryContext(ctx, statement)
	if err != nil {
		return nil, err
	}

	results := make([]QueryResult, 0, 1)
	var readErr error

	for {
		result, err := readMySQLResultSet(rows, statement, limit, started)
		if err != nil {
			readErr = err
			break
		}
		results = append(results, *result)

		if !rows.NextResultSet() {
			break
		}
	}

	if readErr == nil {
		readErr = rows.Err()
	}
	if closeErr := rows.Close(); closeErr != nil && readErr == nil {
		readErr = closeErr
	}

	if collectMessages {
		messages := mysqlMessages(ctx, conn)
		for index := range results {
			results[index].ServerMessages = messages
		}
	}

	return results, readErr
}

func readMySQLResultSet(rows *sql.Rows, statement string, limit int, started time.Time) (*QueryResult, error) {
	columnNames, err := rows.Columns()
	if err != nil {
		return nil, err
	}

	if len(columnNames) == 0 {
		return &QueryResult{
			Kind:       "message",
			Statement:  truncateText(statement, 4000),
			Message:    "Statement completed",
			DurationMs: time.Since(started).Milliseconds(),
		}, nil
	}

	columnTypes, _ := rows.ColumnTypes()
	columns := make([]QueryColumn, len(columnNames))
	typeNames := make([]string, len(columnNames))
	for i, name := range columnNames {
		columns[i] = QueryColumn{Name: name}
		if i < len(columnTypes) && columnTypes[i] != nil {
			typeNames[i] = columnTypes[i].DatabaseTypeName()
			columns[i].Type = typeNames[i]
		}
	}

	rawValues := make([]sql.RawBytes, len(columnNames))
	scanTargets := make([]any, len(columnNames))
	for i := range rawValues {
		scanTargets[i] = &rawValues[i]
	}

	data := make([][]any, 0, min(limit, 64))
	truncated := false
	for rows.Next() {
		if len(data) >= limit {
			truncated = true
			break
		}

		if err := rows.Scan(scanTargets...); err != nil {
			return nil, err
		}

		row := make([]any, len(columnNames))
		for i := range rawValues {
			row[i] = mysqlValue(rawValues[i], typeNames[i])
		}
		data = append(data, row)
	}

	return &QueryResult{
		Kind:       "table",
		Statement:  truncateText(statement, 4000),
		Columns:    columns,
		Rows:       data,
		RowCount:   int64(len(data)),
		DurationMs: time.Since(started).Milliseconds(),
		Truncated:  truncated,
	}, rows.Err()
}

func mysqlMessages(ctx context.Context, conn *sql.Conn) []ServerMessage {
	rows, err := conn.QueryContext(ctx, "SHOW WARNINGS")
	if err != nil {
		return nil
	}
	defer func() { _ = rows.Close() }()

	messages := make([]ServerMessage, 0, 4)
	for rows.Next() {
		var level, message string
		var code int
		if err := rows.Scan(&level, &code, &message); err != nil {
			return messages
		}

		messages = append(messages, ServerMessage{
			Level:   level,
			Code:    code,
			Message: truncateText(message, 4000),
		})
		if len(messages) >= 50 {
			break
		}
	}

	return messages
}

func (d *mysqlDriver) runExec(ctx context.Context, conn *sql.Conn, statement string, started time.Time, collectMessages bool) (*QueryResult, error) {
	result, err := conn.ExecContext(ctx, statement)
	if err != nil {
		return nil, err
	}

	affected, _ := result.RowsAffected()
	lastID, _ := result.LastInsertId()

	message := pluralRows(affected) + " affected"
	if lastID > 0 {
		message += fmt.Sprintf(" · last insert ID %d", lastID)
	}

	var messages []ServerMessage
	if collectMessages {
		messages = mysqlMessages(ctx, conn)
	}

	return &QueryResult{
		Kind:           "message",
		Statement:      truncateText(statement, 4000),
		Message:        message,
		AffectedRows:   affected,
		DurationMs:     time.Since(started).Milliseconds(),
		ServerMessages: messages,
	}, nil
}

func mysqlValue(raw sql.RawBytes, dbType string) any {
	if raw == nil {
		return nil
	}

	text := string(raw)
	baseType := strings.ToUpper(strings.Fields(dbType + " ")[0])

	switch baseType {
	case "TINYINT", "SMALLINT", "MEDIUMINT", "INT", "INTEGER", "BIGINT", "YEAR":
		if parsed, err := strconv.ParseInt(text, 10, 64); err == nil {
			return safeInteger(parsed)
		}
		return stringCell(text)
	case "FLOAT", "DOUBLE", "REAL":
		if parsed, err := strconv.ParseFloat(text, 64); err == nil {
			return parsed
		}
		return stringCell(text)
	case "DECIMAL", "NUMERIC":
		return stringCell(text)
	case "JSON":
		return jsonCell(raw)
	case "BIT":
		return mysqlBitValue(raw)
	case "BINARY":
		return hexCell(raw)
	case "BLOB", "TINYBLOB", "MEDIUMBLOB", "LONGBLOB", "VARBINARY", "GEOMETRY":
		if utf8.Valid(raw) {
			return stringCell(text)
		}
		return hexCell(raw)
	default:
		if utf8.Valid(raw) {
			return stringCell(text)
		}
		return hexCell(raw)
	}
}

func mysqlBitValue(raw []byte) any {
	if len(raw) > 8 {
		return hexCell(raw)
	}

	var out uint64
	for _, b := range raw {
		out = out<<8 | uint64(b)
	}
	return normalizeGeneric(out)
}

func (d *mysqlDriver) Schema(ctx context.Context, path []string) ([]SchemaNode, error) {
	switch len(path) {
	case 0:
		return d.schemaDatabases(ctx)
	case 1:
		return d.schemaTables(ctx, path[0])
	case 2:
		return d.schemaColumns(ctx, path[0], path[1])
	default:
		return nil, nil
	}
}

func (d *mysqlDriver) schemaDatabases(ctx context.Context) ([]SchemaNode, error) {
	rows, err := d.db.QueryContext(ctx,
		`SELECT schema_name FROM information_schema.schemata ORDER BY schema_name`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	systemSchemas := map[string]bool{
		"information_schema": true,
		"performance_schema": true,
		"mysql":              true,
		"sys":                true,
	}

	nodes := make([]SchemaNode, 0)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}

		node := SchemaNode{
			ID:         "database:" + name,
			Name:       name,
			Kind:       "database",
			Path:       EncodePath(name),
			Expandable: true,
		}

		meta := map[string]any{}
		if systemSchemas[name] {
			meta["system"] = true
		}
		if d.spec.Database == name {
			meta["current"] = true
		}
		if len(meta) > 0 {
			node.Meta = meta
		}

		nodes = append(nodes, node)
	}

	return nodes, rows.Err()
}

func (d *mysqlDriver) schemaTables(ctx context.Context, database string) ([]SchemaNode, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT table_name, table_type, COALESCE(engine, '')
		FROM information_schema.tables
		WHERE table_schema = ?
		ORDER BY table_name`, database)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	nodes := make([]SchemaNode, 0)
	for rows.Next() {
		var name, tableType, engine string
		if err := rows.Scan(&name, &tableType, &engine); err != nil {
			return nil, err
		}

		kind := "table"
		if strings.Contains(strings.ToUpper(tableType), "VIEW") {
			kind = "view"
		}

		node := SchemaNode{
			ID:         kind + ":" + database + "." + name,
			Name:       name,
			Kind:       kind,
			Path:       EncodePath(database, name),
			Expandable: true,
			Meta:       map[string]any{"database": database},
		}
		if engine != "" && kind == "table" {
			node.Detail = engine
		}

		nodes = append(nodes, node)
	}

	return nodes, rows.Err()
}

func (d *mysqlDriver) schemaColumns(ctx context.Context, database, table string) ([]SchemaNode, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT column_name, column_type, is_nullable, column_key, extra
		FROM information_schema.columns
		WHERE table_schema = ? AND table_name = ?
		ORDER BY ordinal_position`, database, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	nodes := make([]SchemaNode, 0)
	for rows.Next() {
		var name, columnType, nullable, key, extra string
		if err := rows.Scan(&name, &columnType, &nullable, &key, &extra); err != nil {
			return nil, err
		}

		detail := columnType
		if extra != "" {
			detail += " · " + extra
		}

		nodes = append(nodes, SchemaNode{
			ID:         "column:" + database + "." + table + "." + name,
			Name:       name,
			Kind:       "column",
			Detail:     detail,
			Expandable: false,
			Meta: map[string]any{
				"nullable": nullable == "YES",
				"key":      key,
			},
		})
	}

	return nodes, rows.Err()
}

func (d *mysqlDriver) Catalog(ctx context.Context, schemas []string) (*Catalog, error) {
	names, err := d.catalogSchemaNames(ctx)
	if err != nil {
		return nil, err
	}

	var current string
	if err := d.db.QueryRowContext(ctx, `SELECT COALESCE(DATABASE(), '')`).Scan(&current); err != nil {
		return nil, err
	}

	searchPath := make([]string, 0, 1)
	if current != "" {
		searchPath = append(searchPath, current)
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

func (d *mysqlDriver) catalogSchemaNames(ctx context.Context) ([]string, error) {
	nodes, err := d.schemaDatabases(ctx)
	if err != nil {
		return nil, err
	}

	names := make([]string, 0, len(nodes))
	for _, node := range nodes {
		if node.Meta["system"] == true {
			continue
		}
		names = append(names, node.Name)
	}

	return names, nil
}

func (d *mysqlDriver) catalogRows(ctx context.Context, schemas []string) ([]catalogRow, error) {
	placeholders := make([]string, len(schemas))
	args := make([]any, len(schemas))
	for i, schema := range schemas {
		placeholders[i] = "?"
		args[i] = schema
	}

	query := fmt.Sprintf(`SELECT c.table_schema, c.table_name, t.table_type, c.column_name
		FROM information_schema.columns c
		JOIN information_schema.tables t
			ON t.table_schema = c.table_schema AND t.table_name = c.table_name
		WHERE c.table_schema IN (%s)
		ORDER BY c.table_schema, c.table_name, c.ordinal_position`, strings.Join(placeholders, ","))

	rows, err := d.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := make([]catalogRow, 0)
	for rows.Next() {
		var schema, table, tableType, column string
		if err := rows.Scan(&schema, &table, &tableType, &column); err != nil {
			return nil, err
		}

		kind := "table"
		if strings.Contains(strings.ToUpper(tableType), "VIEW") {
			kind = "view"
		}
		out = append(out, catalogRow{Schema: schema, Table: table, Kind: kind, Column: column})
	}

	return out, rows.Err()
}
