package drivers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/readpref"
)

type mongoDriver struct {
	client *mongo.Client
	spec   ConnSpec
}

func openMongo(ctx context.Context, spec ConnSpec) (Driver, error) {
	u := url.URL{Scheme: "mongodb", Host: joinHostPort(spec.Host, spec.Port)}
	if spec.Database != "" {
		u.Path = "/" + spec.Database
	}

	if spec.Username != "" {
		u.User = url.UserPassword(spec.Username, spec.Credentials.Password)
	}

	query := url.Values{}
	query.Set("appName", "querydeck")
	query.Set("connectTimeoutMS", "10000")
	query.Set("serverSelectionTimeoutMS", "10000")

	if spec.Username != "" {
		authSource := optionString(spec.Options, "authSource", spec.Database)
		if authSource == "" {
			authSource = "admin"
		}
		query.Set("authSource", authSource)
	}

	if replicaSet := optionString(spec.Options, "replicaSet", ""); replicaSet != "" {
		query.Set("replicaSet", replicaSet)
	}

	if optionBool(spec.Options, "tls") {
		query.Set("tls", "true")
		if optionBool(spec.Options, "tlsSkipVerify") {
			query.Set("tlsInsecure", "true")
		}
	}

	if optionBool(spec.Options, "directConnection") {
		query.Set("directConnection", "true")
	}

	u.RawQuery = query.Encode()

	client, err := mongo.Connect(options.Client().ApplyURI(u.String()).SetMaxPoolSize(driverPoolSize))
	if err != nil {
		return nil, fmt.Errorf("connect to MongoDB at %s: %w", u.Host, err)
	}

	if err := client.Ping(ctx, readpref.Primary()); err != nil {
		_ = disconnectMongo(client)
		return nil, fmt.Errorf("connect to MongoDB at %s: %w", u.Host, err)
	}

	return &mongoDriver{client: client, spec: spec}, nil
}

func (d *mongoDriver) Type() SourceType { return SourceMongoDB }

func (d *mongoDriver) Test(ctx context.Context) error {
	return d.client.Ping(ctx, readpref.Primary())
}

func (d *mongoDriver) Close() error {
	return disconnectMongo(d.client)
}

func disconnectMongo(client *mongo.Client) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return client.Disconnect(ctx)
}

func (d *mongoDriver) Execute(ctx context.Context, req ExecuteRequest) (*ExecuteResponse, error) {
	if req.Kind != "mongo" {
		return nil, fmt.Errorf("this connection accepts MongoDB commands, not %q", req.Kind)
	}

	command := strings.TrimSpace(req.Command)
	if command == "" {
		return &ExecuteResponse{Error: &ExecuteError{Message: "Enter a MongoDB command as extended JSON."}}, nil
	}

	var cmd bson.D
	if err := bson.UnmarshalExtJSON([]byte(command), false, &cmd); err != nil {
		return &ExecuteResponse{Error: &ExecuteError{
			Message: "Invalid extended JSON: " + err.Error(),
			Code:    "invalid_command",
		}}, nil
	}

	if len(cmd) == 0 {
		return &ExecuteResponse{Error: &ExecuteError{Message: "Enter a MongoDB command as extended JSON."}}, nil
	}

	database := strings.TrimSpace(req.Database)
	if database == "" {
		database = d.spec.Database
	}
	if database == "" {
		database = "admin"
	}

	limit := req.Limit
	if limit <= 0 {
		limit = 200
	}

	db := d.client.Database(database)
	started := time.Now()

	if mongoReturnsCursor(cmd) {
		return d.executeCursor(ctx, db, cmd, command, limit, started)
	}

	var result bson.D
	if err := db.RunCommand(ctx, cmd).Decode(&result); err != nil {
		return mongoExecuteError(ctx, err)
	}

	raw, err := marshalBSONToJSON(result)
	if err != nil {
		return &ExecuteResponse{Error: &ExecuteError{Message: "Could not read MongoDB response: " + err.Error()}}, nil
	}

	return &ExecuteResponse{Results: []QueryResult{{
		Kind:       "json",
		Statement:  truncateText(command, 4000),
		Raw:        raw,
		DurationMs: time.Since(started).Milliseconds(),
	}}}, nil
}

func (d *mongoDriver) executeCursor(ctx context.Context, db *mongo.Database, cmd bson.D, command string, limit int, started time.Time) (*ExecuteResponse, error) {
	cursor, err := db.RunCommandCursor(ctx, cmd)
	if err != nil {
		return mongoExecuteError(ctx, err)
	}

	documents := make([]any, 0, min(limit, 100))
	columnOrder := make([]string, 0, 8)
	columnSet := map[string]struct{}{}
	truncated := false

	for cursor.Next(ctx) {
		if len(documents) >= limit {
			truncated = true
			break
		}

		raw := cursor.Current
		extJSON, err := bson.MarshalExtJSON(raw, false, false)
		if err != nil {
			continue
		}

		var document any
		decoder := json.NewDecoder(bytes.NewReader(extJSON))
		decoder.UseNumber()
		if err := decoder.Decode(&document); err != nil {
			continue
		}
		documents = append(documents, normalizeJSON(document))

		var ordered bson.D
		if err := bson.Unmarshal(raw, &ordered); err == nil {
			for _, element := range ordered {
				if _, seen := columnSet[element.Key]; !seen {
					columnSet[element.Key] = struct{}{}
					columnOrder = append(columnOrder, element.Key)
				}
			}
		}
	}

	readErr := cursor.Err()
	closeMongoCursor(cursor)

	if readErr != nil {
		if ctx.Err() != nil || isMongoServerError(readErr) {
			return &ExecuteResponse{Error: &ExecuteError{Message: describeContextError(ctx, readErr)}}, nil
		}
		return nil, fmt.Errorf("read MongoDB cursor: %w", readErr)
	}

	columns := make([]QueryColumn, len(columnOrder))
	rows := make([][]any, len(documents))
	for i, name := range columnOrder {
		columns[i] = QueryColumn{Name: name, Type: mongoColumnType(documents, name)}
	}

	for rowIndex, document := range documents {
		row := make([]any, len(columnOrder))
		if object, ok := document.(map[string]any); ok {
			for columnIndex, name := range columnOrder {
				row[columnIndex] = object[name]
			}
		}
		rows[rowIndex] = row
	}

	result := QueryResult{
		Kind:       "table",
		Statement:  truncateText(command, 4000),
		Columns:    columns,
		Rows:       rows,
		Documents:  documents,
		RowCount:   int64(len(documents)),
		DurationMs: time.Since(started).Milliseconds(),
		Truncated:  truncated,
	}

	if len(documents) == 0 {
		result.Message = "No documents matched."
	}

	return &ExecuteResponse{Results: []QueryResult{result}}, nil
}

// mongoExecuteError keeps server-side command errors in the execution envelope
// while returning transport or server-selection failures to the caller so the
// API can report the source as unavailable.
func mongoExecuteError(ctx context.Context, err error) (*ExecuteResponse, error) {
	if ctx.Err() != nil || isMongoServerError(err) {
		return &ExecuteResponse{Error: &ExecuteError{Message: describeContextError(ctx, err)}}, nil
	}
	return nil, fmt.Errorf("execute MongoDB command: %w", err)
}

func isMongoServerError(err error) bool {
	if mongo.IsNetworkError(err) {
		return false
	}
	var serverErr mongo.ServerError
	return errors.As(err, &serverErr)
}

func closeMongoCursor(cursor *mongo.Cursor) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = cursor.Close(ctx)
}

func mongoReturnsCursor(cmd bson.D) bool {
	if len(cmd) == 0 {
		return false
	}

	switch cmd[0].Key {
	case "find", "aggregate", "listCollections", "listIndexes", "listSearchIndexes", "watch":
		return true
	default:
		return false
	}
}

func mongoColumnType(documents []any, name string) string {
	for _, document := range documents {
		object, ok := document.(map[string]any)
		if !ok {
			continue
		}

		value, ok := object[name]
		if !ok || value == nil {
			continue
		}

		switch typed := value.(type) {
		case string:
			return "string"
		case float64, int, int64, json.Number:
			return "number"
		case bool:
			return "boolean"
		case []any:
			return "array"
		case map[string]any:
			if _, ok := typed["$date"]; ok {
				return "date"
			}
			return "object"
		default:
			return "value"
		}
	}

	return ""
}

func marshalBSONToJSON(value any) (any, error) {
	extJSON, err := bson.MarshalExtJSON(value, false, false)
	if err != nil {
		return nil, err
	}

	decoder := json.NewDecoder(bytes.NewReader(extJSON))
	decoder.UseNumber()

	var decoded any
	if err := decoder.Decode(&decoded); err != nil {
		return nil, err
	}

	return normalizeJSON(decoded), nil
}

func (d *mongoDriver) Schema(ctx context.Context, path []string) ([]SchemaNode, error) {
	switch len(path) {
	case 0:
		return d.schemaDatabases(ctx)
	case 1:
		return d.schemaCollections(ctx, path[0])
	default:
		return nil, nil
	}
}

func (d *mongoDriver) schemaDatabases(ctx context.Context) ([]SchemaNode, error) {
	names, err := d.client.ListDatabaseNames(ctx, bson.M{})
	if err != nil {
		return nil, err
	}

	systemDatabases := map[string]bool{"admin": true, "config": true, "local": true}
	nodes := make([]SchemaNode, 0, len(names))
	for _, name := range names {
		node := SchemaNode{
			ID:         "database:" + name,
			Name:       name,
			Kind:       "database",
			Path:       EncodePath(name),
			Expandable: true,
		}

		meta := map[string]any{}
		if systemDatabases[name] {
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

	return nodes, nil
}

func (d *mongoDriver) schemaCollections(ctx context.Context, database string) ([]SchemaNode, error) {
	names, err := d.client.Database(database).ListCollectionNames(ctx, bson.M{})
	if err != nil {
		return nil, err
	}

	nodes := make([]SchemaNode, 0, len(names))
	for _, name := range names {
		nodes = append(nodes, SchemaNode{
			ID:         "collection:" + database + "." + name,
			Name:       name,
			Kind:       "collection",
			Expandable: false,
			Meta:       map[string]any{"database": database},
		})
	}

	return nodes, nil
}
