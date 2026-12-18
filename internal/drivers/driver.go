// Package drivers implements database and data-store adapters.
//
// A driver exposes three capabilities: connectivity testing, execution, and
// lazy schema discovery. Execution payloads remain specific to the source
// family (SQL, Redis commands, MongoDB extended JSON, native HTTP APIs) rather
// than being forced into a single query language.
package drivers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"
)

type SourceType string

// driverPoolSize is the per-connection pool bound shared by the network
// drivers. It keeps a single cached connection from holding a large share of
// the source server's connection limit.
const driverPoolSize = 4

const (
	SourceMySQL         SourceType = "mysql"
	SourcePostgres      SourceType = "postgres"
	SourceRedis         SourceType = "redis"
	SourceMongoDB       SourceType = "mongodb"
	SourceElasticsearch SourceType = "elasticsearch"
	SourceMilvus        SourceType = "milvus"
	SourceQdrant        SourceType = "qdrant"
	SourceWeaviate      SourceType = "weaviate"
)

type SourceInfo struct {
	Type        SourceType `json:"type"`
	Label       string     `json:"label"`
	DefaultPort int        `json:"defaultPort"`
}

var sources = []SourceInfo{
	{Type: SourceMySQL, Label: "MySQL", DefaultPort: 3306},
	{Type: SourcePostgres, Label: "PostgreSQL", DefaultPort: 5432},
	{Type: SourceRedis, Label: "Redis", DefaultPort: 6379},
	{Type: SourceMongoDB, Label: "MongoDB", DefaultPort: 27017},
	{Type: SourceElasticsearch, Label: "Elasticsearch", DefaultPort: 9200},
	{Type: SourceMilvus, Label: "Milvus", DefaultPort: 19530},
	{Type: SourceQdrant, Label: "Qdrant", DefaultPort: 6333},
	{Type: SourceWeaviate, Label: "Weaviate", DefaultPort: 8080},
}

// Sources returns the supported data sources in presentation order.
func Sources() []SourceInfo {
	out := make([]SourceInfo, len(sources))
	copy(out, sources)
	return out
}

func IsSupported(t SourceType) bool {
	for _, source := range sources {
		if source.Type == t {
			return true
		}
	}
	return false
}

func DefaultPort(t SourceType) int {
	for _, source := range sources {
		if source.Type == t {
			return source.DefaultPort
		}
	}
	return 0
}

func Label(t SourceType) string {
	for _, source := range sources {
		if source.Type == t {
			return source.Label
		}
	}
	return string(t)
}

// ExpectedKind maps a source to the execution payload it accepts.
func ExpectedKind(t SourceType) string {
	switch t {
	case SourceMySQL, SourcePostgres:
		return "sql"
	case SourceRedis:
		return "redis"
	case SourceMongoDB:
		return "mongo"
	case SourceElasticsearch, SourceMilvus, SourceQdrant, SourceWeaviate:
		return "http"
	default:
		return ""
	}
}

// Credentials are the secret parts of a connection. Exactly which fields are
// meaningful depends on the source type.
type Credentials struct {
	Password string `json:"password,omitempty"`
	APIKey   string `json:"apiKey,omitempty"`
	Token    string `json:"token,omitempty"`
}

// ConnSpec is a fully resolved connection configuration with decrypted
// credentials. It never crosses the API boundary toward the browser.
type ConnSpec struct {
	Type        SourceType
	Host        string
	Port        int
	Database    string
	Username    string
	Credentials Credentials
	Options     map[string]any
}

// ExecuteRequest carries a source-specific operation.
type ExecuteRequest struct {
	Kind     string
	SQL      string
	Command  string
	Method   string
	Path     string
	Body     string
	Database string // SQL database context or MongoDB per-request database
	Schema   string // PostgreSQL schema context
	Limit    int
}

type QueryColumn struct {
	Name string `json:"name"`
	Type string `json:"type,omitempty"`
}

// ServerMessage is a server-side note, warning, or error associated with a
// statement. MySQL exposes these through SHOW WARNINGS.
type ServerMessage struct {
	Level   string `json:"level"`
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type QueryResult struct {
	Kind           string          `json:"kind"` // table | json | text | message
	Statement      string          `json:"statement,omitempty"`
	Message        string          `json:"message,omitempty"`
	Columns        []QueryColumn   `json:"columns,omitempty"`
	Rows           [][]any         `json:"rows,omitempty"`
	Documents      []any           `json:"documents,omitempty"`
	Raw            any             `json:"raw,omitempty"`
	RowCount       int64           `json:"rowCount"`
	AffectedRows   int64           `json:"affectedRows"`
	DurationMs     int64           `json:"durationMs"`
	Truncated      bool            `json:"truncated,omitempty"`
	ServerMessages []ServerMessage `json:"serverMessages,omitempty"`
	Status         int             `json:"status,omitempty"`
}

type ExecuteError struct {
	Message        string `json:"message"`
	StatementIndex *int   `json:"statementIndex,omitempty"`
	Code           string `json:"code,omitempty"`
}

type ExecuteResponse struct {
	Results []QueryResult `json:"results"`
	Error   *ExecuteError `json:"error,omitempty"`
}

type SchemaNode struct {
	ID         string         `json:"id"`
	Name       string         `json:"name"`
	Kind       string         `json:"kind"` // database|schema|table|view|collection|index|field|vector
	Detail     string         `json:"detail,omitempty"`
	Path       string         `json:"path,omitempty"`
	Expandable bool           `json:"expandable"`
	Meta       map[string]any `json:"meta,omitempty"`
}

// StructureDetail is read-only metadata for a table or view.
type StructureDetail struct {
	Name       string              `json:"name"`
	Kind       string              `json:"kind"`
	Database   string              `json:"database,omitempty"`
	Schema     string              `json:"schema,omitempty"`
	Comment    string              `json:"comment,omitempty"`
	Definition string              `json:"definition,omitempty"`
	Info       []StructureProperty `json:"info"`
	Columns    []StructureColumn   `json:"columns"`
	Indexes    []StructureIndex    `json:"indexes"`
	Relations  []StructureRelation `json:"relations"`
	Triggers   []StructureTrigger  `json:"triggers"`
}

type StructureProperty struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

type StructureColumn struct {
	Name      string  `json:"name"`
	Type      string  `json:"type"`
	Length    string  `json:"length,omitempty"`
	Unsigned  bool    `json:"unsigned,omitempty"`
	Zerofill  bool    `json:"zerofill,omitempty"`
	Binary    bool    `json:"binary,omitempty"`
	Nullable  bool    `json:"nullable"`
	Default   *string `json:"default"`
	Key       string  `json:"key,omitempty"`
	Extra     string  `json:"extra,omitempty"`
	Charset   string  `json:"charset,omitempty"`
	Collation string  `json:"collation,omitempty"`
	Comment   string  `json:"comment,omitempty"`
}

type StructureIndex struct {
	Name    string                 `json:"name"`
	Columns []StructureIndexColumn `json:"columns"`
	Unique  bool                   `json:"unique"`
	Primary bool                   `json:"primary"`
	Type    string                 `json:"type,omitempty"`
}

type StructureIndexColumn struct {
	Name        string `json:"name"`
	Sequence    int    `json:"sequence"`
	Collation   string `json:"collation,omitempty"`
	Cardinality *int64 `json:"cardinality"`
	SubPart     *int64 `json:"subPart"`
	Packed      string `json:"packed,omitempty"`
	Comment     string `json:"comment,omitempty"`
}

type StructureRelation struct {
	Name              string   `json:"name"`
	Columns           []string `json:"columns"`
	ReferencedSchema  string   `json:"referencedSchema,omitempty"`
	ReferencedTable   string   `json:"referencedTable"`
	ReferencedColumns []string `json:"referencedColumns"`
	OnUpdate          string   `json:"onUpdate,omitempty"`
	OnDelete          string   `json:"onDelete,omitempty"`
	Definition        string   `json:"definition,omitempty"`
}

type StructureTrigger struct {
	Name      string `json:"name"`
	Timing    string `json:"timing"`
	Event     string `json:"event"`
	Statement string `json:"statement"`
}

// StructureInspector is implemented by drivers that can describe a table or view.
type StructureInspector interface {
	InspectStructure(ctx context.Context, path []string) (*StructureDetail, error)
}

// RowRef identifies a SQL object for row-level edits.
type RowRef struct {
	Database string
	Schema   string
	Table    string
}

// RowKey pins one primary-key column to the value that was displayed.
type RowKey struct {
	Column string
	Value  any
}

// UpdateRowRequest replaces one cell. Key carries the primary key that was
// displayed; the browser cannot change the row identity.
type UpdateRowRequest struct {
	Ref    RowRef
	Key    []RowKey
	Column string
	Value  any // string or nil
}

// UpdateRowResult returns the value as stored, normalized for display.
type UpdateRowResult struct {
	Value any
}

// RowValue is a column/value pair for a row write.
type RowValue struct {
	Column string
	Value  any
}

// InsertRowRequest inserts one row. Columns omitted from Values keep their
// database defaults.
type InsertRowRequest struct {
	Ref    RowRef
	Values []RowValue
}

// InsertRowResult reports how many rows the insert wrote.
type InsertRowResult struct {
	AffectedRows int64
}

// DeleteRowsRequest removes rows by the primary keys that were displayed.
// Keys are deleted in one transaction so a partial selection cannot be left
// behind.
type DeleteRowsRequest struct {
	Ref  RowRef
	Keys [][]RowKey
}

// DeleteRowsResult reports how many rows the delete removed.
type DeleteRowsResult struct {
	AffectedRows int64
}

var (
	// ErrRowNotEditable means the object or column cannot be edited in place.
	ErrRowNotEditable = errors.New("row is not editable")
	// ErrRowConflict means the row identified by the key no longer exists.
	ErrRowConflict = errors.New("row no longer exists")
)

// RowWriter is implemented by SQL drivers that can update one cell, insert a
// row, and delete rows.
type RowWriter interface {
	UpdateRow(ctx context.Context, req UpdateRowRequest) (*UpdateRowResult, error)
	InsertRow(ctx context.Context, req InsertRowRequest) (*InsertRowResult, error)
	DeleteRows(ctx context.Context, req DeleteRowsRequest) (*DeleteRowsResult, error)
}

// Driver is implemented by every data-source adapter.
type Driver interface {
	Type() SourceType
	Test(ctx context.Context) error
	Execute(ctx context.Context, req ExecuteRequest) (*ExecuteResponse, error)
	Schema(ctx context.Context, path []string) ([]SchemaNode, error)
	Close() error
}

// CatalogProvider is implemented by SQL drivers that can list the names a
// statement may refer to. It backs editor completion, so it reports the
// schemas unqualified names resolve against as well as the tables and columns
// of the requested schemas.
type CatalogProvider interface {
	Catalog(ctx context.Context, schemas []string) (*Catalog, error)
}

// Catalog lists the names a SQL statement can refer to.
type Catalog struct {
	// SearchPath holds the schemas unqualified names resolve against, in
	// resolution order. It reflects the connection default; a single execution
	// may narrow it.
	SearchPath []string `json:"searchPath"`
	// SchemaNames holds every schema that can be named explicitly.
	SchemaNames []string `json:"schemaNames"`
	// Schemas holds the tables and columns of the requested schemas.
	Schemas []CatalogSchema `json:"schemas"`
}

// CatalogSchema is the contents of one schema or database.
type CatalogSchema struct {
	Name   string         `json:"name"`
	Tables []CatalogTable `json:"tables"`
}

// CatalogTable is one table or view with its columns in ordinal order.
type CatalogTable struct {
	Name    string   `json:"name"`
	Kind    string   `json:"kind"` // table | view
	Columns []string `json:"columns"`
}

// RedisExplorer is implemented by the Redis driver for key browsing.
type RedisExplorer interface {
	ScanKeys(ctx context.Context, pattern string, cursor uint64, count int64) (keys []RedisKey, next uint64, err error)
	KeyDetail(ctx context.Context, key string) (*RedisKeyDetail, error)
}

type RedisKey struct {
	Key  string `json:"key"`
	Type string `json:"type"`
	TTL  int64  `json:"ttl"`
}

type RedisKeyDetail struct {
	Key       string `json:"key"`
	Type      string `json:"type"`
	TTL       int64  `json:"ttl"`
	Length    int64  `json:"length"`
	Truncated bool   `json:"truncated"`
	Value     any    `json:"value"`
}

// Open connects a driver to a data source. Constructors verify connectivity so
// a returned driver is ready to execute.
func Open(ctx context.Context, spec ConnSpec) (Driver, error) {
	switch spec.Type {
	case SourceMySQL:
		return openMySQL(ctx, spec)
	case SourcePostgres:
		return openPostgres(ctx, spec)
	case SourceRedis:
		return openRedis(ctx, spec)
	case SourceMongoDB:
		return openMongo(ctx, spec)
	case SourceElasticsearch:
		return openElasticsearch(ctx, spec)
	case SourceMilvus:
		return openMilvus(ctx, spec)
	case SourceQdrant:
		return openQdrant(ctx, spec)
	case SourceWeaviate:
		return openWeaviate(ctx, spec)
	default:
		return nil, fmt.Errorf("unsupported data source type %q", spec.Type)
	}
}

// NormalizeSpec validates a connection spec and fills defaults. It returns a
// canonical options map so stored configurations stay consistent.
func NormalizeSpec(spec *ConnSpec) error {
	if !IsSupported(spec.Type) {
		return fmt.Errorf("unsupported data source type %q", spec.Type)
	}

	spec.Host = strings.TrimSpace(spec.Host)
	spec.Host = strings.TrimPrefix(spec.Host, "[")
	spec.Host = strings.TrimSuffix(spec.Host, "]")

	if spec.Host == "" {
		return errors.New("host is required")
	}

	if len(spec.Host) > 255 {
		return errors.New("host is too long")
	}

	if strings.ContainsAny(spec.Host, "/ \t\r\n") || strings.Contains(spec.Host, "://") {
		return errors.New("host must be a hostname or IP address without a scheme or path")
	}

	if spec.Port == 0 {
		spec.Port = DefaultPort(spec.Type)
	}

	if spec.Port < 1 || spec.Port > 65535 {
		return errors.New("port must be between 1 and 65535")
	}

	spec.Database = strings.TrimSpace(spec.Database)
	spec.Username = strings.TrimSpace(spec.Username)

	if len(spec.Database) > 128 {
		return errors.New("database name is too long")
	}

	if len(spec.Username) > 128 {
		return errors.New("username is too long")
	}

	if len(spec.Credentials.Password) > 1024 {
		return errors.New("password is too long")
	}

	if len(spec.Credentials.APIKey) > 8192 {
		return errors.New("API key is too long")
	}

	if len(spec.Credentials.Token) > 8192 {
		return errors.New("token is too long")
	}

	if spec.Credentials.APIKey != "" && spec.Credentials.Password != "" {
		return errors.New("use either a password or an API key, not both")
	}

	options, err := canonicalOptions(spec.Type, spec.Options)
	if err != nil {
		return err
	}
	spec.Options = options

	switch spec.Type {
	case SourceQdrant, SourceWeaviate:
		if spec.Credentials.Password != "" || spec.Credentials.Token != "" {
			return errors.New("this data source only accepts an API key")
		}
	case SourceMilvus:
		if spec.Credentials.Password != "" || spec.Credentials.APIKey != "" {
			return errors.New("milvus accepts a single API token")
		}
	}

	return nil
}

func canonicalOptions(t SourceType, input map[string]any) (map[string]any, error) {
	out := map[string]any{}
	if input == nil {
		return out, nil
	}

	allowed := map[string]string{
		"mysql":         "sslMode",
		"postgres":      "sslMode",
		"redis":         "db,tls,tlsSkipVerify",
		"mongodb":       "tls,tlsSkipVerify,authSource,replicaSet,directConnection",
		"elasticsearch": "tls,tlsSkipVerify",
		"milvus":        "tls,tlsSkipVerify",
		"qdrant":        "tls,tlsSkipVerify",
		"weaviate":      "tls,tlsSkipVerify",
	}[string(t)]

	allowedSet := map[string]struct{}{}
	for key := range strings.SplitSeq(allowed, ",") {
		allowedSet[key] = struct{}{}
	}

	for key, value := range input {
		if _, ok := allowedSet[key]; !ok {
			return nil, fmt.Errorf("option %q is not supported for %s", key, Label(t))
		}

		switch key {
		case "sslMode":
			mode, ok := value.(string)
			if !ok {
				return nil, errors.New("sslMode must be a string")
			}
			switch mode {
			case "disable", "prefer", "require", "verify-full":
				out[key] = mode
			default:
				return nil, fmt.Errorf("unsupported sslMode %q", mode)
			}
		case "db":
			db, err := optionIntValue(value)
			if err != nil || db < 0 || db > 15 {
				return nil, errors.New("redis database index must be between 0 and 15")
			}
			out[key] = db
		case "tls", "tlsSkipVerify", "directConnection":
			b, ok := value.(bool)
			if !ok {
				return nil, fmt.Errorf("%s must be a boolean", key)
			}
			out[key] = b
		case "authSource", "replicaSet":
			s, ok := value.(string)
			if !ok {
				return nil, fmt.Errorf("%s must be a string", key)
			}
			if len(s) > 128 {
				return nil, fmt.Errorf("%s is too long", key)
			}
			out[key] = s
		}
	}

	return out, nil
}

func optionIntValue(value any) (int, error) {
	switch v := value.(type) {
	case float64:
		if v != float64(int(v)) {
			return 0, errors.New("not an integer")
		}
		return int(v), nil
	case int:
		return v, nil
	case json.Number:
		n, err := strconv.Atoi(string(v))
		return n, err
	default:
		return 0, errors.New("not a number")
	}
}

// EncodePath builds the opaque path token used by the schema API.
func EncodePath(parts ...string) string {
	raw, _ := json.Marshal(parts)
	return base64Encode(raw)
}

// DecodePath parses an opaque schema path token.
func DecodePath(token string) ([]string, error) {
	if token == "" {
		return nil, nil
	}

	raw, err := base64Decode(token)
	if err != nil {
		return nil, errors.New("invalid schema path")
	}

	var parts []string
	if err := json.Unmarshal(raw, &parts); err != nil {
		return nil, errors.New("invalid schema path")
	}

	return parts, nil
}

func optionString(options map[string]any, key, fallback string) string {
	if options == nil {
		return fallback
	}
	if value, ok := options[key].(string); ok && value != "" {
		return value
	}
	return fallback
}

func optionBool(options map[string]any, key string) bool {
	if options == nil {
		return false
	}
	value, _ := options[key].(bool)
	return value
}

func optionInt(options map[string]any, key string, fallback int) int {
	if options == nil {
		return fallback
	}

	switch value := options[key].(type) {
	case int:
		return value
	case float64:
		return int(value)
	}

	return fallback
}

func joinHostPort(host string, port int) string {
	return net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(port))
}

func baseURL(spec ConnSpec) *url.URL {
	scheme := "http"
	if optionBool(spec.Options, "tls") {
		scheme = "https"
	}

	return &url.URL{Scheme: scheme, Host: joinHostPort(spec.Host, spec.Port)}
}

func errorAt(index int, message string) *ExecuteError {
	return &ExecuteError{Message: message, StatementIndex: &index}
}

func truncateText(value string, max int) string {
	if len(value) <= max {
		return value
	}

	cut := max
	for trim := 0; trim < 4 && cut > 0 && !utf8.ValidString(value[:cut]); trim++ {
		cut--
	}
	return value[:cut] + "… [truncated]"
}
