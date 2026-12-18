package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/bunnyzr/querydeck/internal/drivers"
	"github.com/bunnyzr/querydeck/internal/logging"
	"github.com/bunnyzr/querydeck/internal/store"
)

const (
	maxRowWriteBody  = 1 << 20
	maxRowKeyColumns = 16
	maxRowDeleteRows = 1000
	maxNameLength    = 256
)

type rowKeyInput struct {
	Column string          `json:"column"`
	Value  json.RawMessage `json:"value"`
}

type updateRowInput struct {
	Database string          `json:"database"`
	Schema   string          `json:"schema"`
	Table    string          `json:"table"`
	Key      []rowKeyInput   `json:"key"`
	Column   string          `json:"column"`
	Value    json.RawMessage `json:"value"`
}

func (s *Server) handleUpdateRow(w http.ResponseWriter, r *http.Request) {
	var input updateRowInput
	if !decodeJSON(w, r, &input, maxRowWriteBody) {
		return
	}

	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	if drivers.ExpectedKind(drivers.SourceType(conn.Type)) != "sql" {
		writeError(w, http.StatusBadRequest, "row_not_editable",
			"Cell editing is only available for SQL connections.")
		return
	}

	table := strings.TrimSpace(input.Table)
	if table == "" || len(table) > maxNameLength {
		writeError(w, http.StatusBadRequest, "invalid_table", "A table name is required.")
		return
	}

	column := strings.TrimSpace(input.Column)
	if column == "" || len(column) > maxNameLength {
		writeError(w, http.StatusBadRequest, "invalid_column", "A column name is required.")
		return
	}

	if len(input.Key) == 0 || len(input.Key) > maxRowKeyColumns {
		writeError(w, http.StatusBadRequest, "invalid_key",
			fmt.Sprintf("Provide between 1 and %d primary-key columns.", maxRowKeyColumns))
		return
	}

	value, ok := decodeRowJSON(input.Value)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid_value", "A cell value is required.")
		return
	}
	if value != nil {
		if _, isString := value.(string); !isString {
			writeError(w, http.StatusBadRequest, "invalid_value",
				"Cell values must be sent as text or null.")
			return
		}
	}

	key := make([]drivers.RowKey, 0, len(input.Key))
	for index := range input.Key {
		item := input.Key[index]
		name := strings.TrimSpace(item.Column)
		if name == "" || len(name) > maxNameLength {
			writeError(w, http.StatusBadRequest, "invalid_key", "Every primary-key column needs a name.")
			return
		}

		keyValue, ok := decodeRowJSON(item.Value)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid_key", "Every primary-key column needs a value.")
			return
		}

		input.Key[index].Column = name
		key = append(key, drivers.RowKey{Column: name, Value: keyValue})
	}

	// The history statement describes the same object and columns the driver
	// receives, not the untrimmed request fields.
	input.Table = table
	input.Column = column
	statement := rowUpdateStatement(conn, input)
	historyDatabase := strings.TrimSpace(input.Schema)
	if historyDatabase == "" {
		historyDatabase = strings.TrimSpace(input.Database)
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "resolve connection spec failed", "connection_id", conn.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "credentials_unavailable",
			"Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	started := time.Now()
	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		status, message := historyOutcome(ctx, sanitizeSecrets(err.Error(), spec.Credentials))
		s.recordHistory(user, conn, statement, historyDatabase, status, message, 0, time.Since(started), logging.RequestID(r.Context()))
		writeError(w, http.StatusBadGateway, "connection_failed",
			fmt.Sprintf("Could not connect to %q: %s", conn.Name, message))
		return
	}
	defer release()

	writer, ok := driver.(drivers.RowWriter)
	if !ok {
		writeError(w, http.StatusBadRequest, "row_not_editable",
			"Cell editing is not available for this data source.")
		return
	}

	result, err := writer.UpdateRow(ctx, drivers.UpdateRowRequest{
		Ref: drivers.RowRef{
			Database: input.Database,
			Schema:   input.Schema,
			Table:    table,
		},
		Key:    key,
		Column: column,
		Value:  value,
	})
	elapsed := time.Since(started)

	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		status := store.HistoryError

		switch {
		case errors.Is(err, drivers.ErrRowConflict):
			message = "This row no longer exists. Refresh and try again."
			writeError(w, http.StatusConflict, "row_conflict", message)
		case errors.Is(err, drivers.ErrRowNotEditable):
			message = strings.TrimPrefix(err.Error(), drivers.ErrRowNotEditable.Error()+": ")
			writeError(w, http.StatusBadRequest, "row_not_editable", message)
		default:
			status, message = historyOutcome(ctx, message)
			s.logger.ErrorContext(r.Context(), "row update failed", "connection_id", conn.ID, "error", message)
			writeError(w, http.StatusBadGateway, "update_failed", message)
		}

		s.recordHistory(user, conn, statement, historyDatabase, status, message, 0, elapsed, logging.RequestID(r.Context()))
		return
	}

	s.recordHistory(user, conn, statement, historyDatabase, store.HistorySuccess, "", 1, elapsed, logging.RequestID(r.Context()))
	writeJSON(w, http.StatusOK, map[string]any{"value": result.Value})
}

type insertRowValue struct {
	Column string          `json:"column"`
	Value  json.RawMessage `json:"value"`
}

type insertRowInput struct {
	Database string           `json:"database"`
	Schema   string           `json:"schema"`
	Table    string           `json:"table"`
	Values   []insertRowValue `json:"values"`
}

const maxInsertColumns = 128

func (s *Server) handleInsertRow(w http.ResponseWriter, r *http.Request) {
	var input insertRowInput
	if !decodeJSON(w, r, &input, maxRowWriteBody) {
		return
	}

	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	if drivers.ExpectedKind(drivers.SourceType(conn.Type)) != "sql" {
		writeError(w, http.StatusBadRequest, "row_not_editable",
			"Row inserts are only available for SQL connections.")
		return
	}

	table := strings.TrimSpace(input.Table)
	if table == "" || len(table) > maxNameLength {
		writeError(w, http.StatusBadRequest, "invalid_table", "A table name is required.")
		return
	}

	if len(input.Values) > maxInsertColumns {
		writeError(w, http.StatusBadRequest, "invalid_values",
			"Too many columns were provided for one row.")
		return
	}

	values := make([]drivers.RowValue, 0, len(input.Values))
	for index := range input.Values {
		item := input.Values[index]
		column := strings.TrimSpace(item.Column)
		if column == "" || len(column) > maxNameLength {
			writeError(w, http.StatusBadRequest, "invalid_column",
				"Every provided value needs a column name.")
			return
		}

		value, ok := decodeRowJSON(item.Value)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid_value",
				"Row values must be text or null.")
			return
		}
		if value != nil {
			if _, isString := value.(string); !isString {
				writeError(w, http.StatusBadRequest, "invalid_value",
					"Row values must be sent as text or null.")
				return
			}
		}

		input.Values[index].Column = column
		values = append(values, drivers.RowValue{Column: column, Value: value})
	}

	input.Table = table
	statement := rowInsertStatement(conn, input)
	historyDatabase := strings.TrimSpace(input.Schema)
	if historyDatabase == "" {
		historyDatabase = strings.TrimSpace(input.Database)
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "resolve connection spec failed", "connection_id", conn.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "credentials_unavailable",
			"Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	started := time.Now()
	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		status, message := historyOutcome(ctx, sanitizeSecrets(err.Error(), spec.Credentials))
		s.recordHistory(user, conn, statement, historyDatabase, status, message, 0, time.Since(started), logging.RequestID(r.Context()))
		writeError(w, http.StatusBadGateway, "connection_failed",
			fmt.Sprintf("Could not connect to %q: %s", conn.Name, message))
		return
	}
	defer release()

	writer, ok := driver.(drivers.RowWriter)
	if !ok {
		writeError(w, http.StatusBadRequest, "row_not_editable",
			"Row inserts are not available for this data source.")
		return
	}

	result, err := writer.InsertRow(ctx, drivers.InsertRowRequest{
		Ref: drivers.RowRef{
			Database: input.Database,
			Schema:   input.Schema,
			Table:    table,
		},
		Values: values,
	})
	elapsed := time.Since(started)

	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		status := store.HistoryError
		if errors.Is(err, drivers.ErrRowNotEditable) {
			message = strings.TrimPrefix(err.Error(), drivers.ErrRowNotEditable.Error()+": ")
			writeError(w, http.StatusBadRequest, "row_not_editable", message)
		} else {
			status, message = historyOutcome(ctx, message)
			s.logger.ErrorContext(r.Context(), "row insert failed", "connection_id", conn.ID, "error", message)
			writeError(w, http.StatusBadGateway, "insert_failed", message)
		}

		s.recordHistory(user, conn, statement, historyDatabase, status, message, 0, elapsed, logging.RequestID(r.Context()))
		return
	}

	s.recordHistory(user, conn, statement, historyDatabase, store.HistorySuccess, "", result.AffectedRows, elapsed, logging.RequestID(r.Context()))
	writeJSON(w, http.StatusOK, map[string]any{"affectedRows": result.AffectedRows})
}

type deleteRowsInput struct {
	Database string          `json:"database"`
	Schema   string          `json:"schema"`
	Table    string          `json:"table"`
	Keys     [][]rowKeyInput `json:"keys"`
}

func (s *Server) handleDeleteRows(w http.ResponseWriter, r *http.Request) {
	var input deleteRowsInput
	if !decodeJSON(w, r, &input, maxRowWriteBody) {
		return
	}

	user := requestUser(r)
	conn, _, err := s.authorizeConnection(r.Context(), r.PathValue("id"), user, false)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	if drivers.ExpectedKind(drivers.SourceType(conn.Type)) != "sql" {
		writeError(w, http.StatusBadRequest, "row_not_editable",
			"Row deletion is only available for SQL connections.")
		return
	}

	table := strings.TrimSpace(input.Table)
	if table == "" || len(table) > maxNameLength {
		writeError(w, http.StatusBadRequest, "invalid_table", "A table name is required.")
		return
	}

	if len(input.Keys) == 0 || len(input.Keys) > maxRowDeleteRows {
		writeError(w, http.StatusBadRequest, "invalid_key",
			fmt.Sprintf("Provide between 1 and %d rows to delete.", maxRowDeleteRows))
		return
	}

	keys := make([][]drivers.RowKey, 0, len(input.Keys))
	for _, rows := range input.Keys {
		if len(rows) == 0 || len(rows) > maxRowKeyColumns {
			writeError(w, http.StatusBadRequest, "invalid_key",
				fmt.Sprintf("Provide between 1 and %d primary-key columns per row.", maxRowKeyColumns))
			return
		}

		key := make([]drivers.RowKey, 0, len(rows))
		for index := range rows {
			item := rows[index]
			name := strings.TrimSpace(item.Column)
			if name == "" || len(name) > maxNameLength {
				writeError(w, http.StatusBadRequest, "invalid_key", "Every primary-key column needs a name.")
				return
			}

			keyValue, ok := decodeRowJSON(item.Value)
			if !ok {
				writeError(w, http.StatusBadRequest, "invalid_key", "Every primary-key column needs a value.")
				return
			}

			rows[index].Column = name
			key = append(key, drivers.RowKey{Column: name, Value: keyValue})
		}
		keys = append(keys, key)
	}

	// The history statement describes the same object and columns the driver
	// receives, not the untrimmed request fields.
	input.Table = table
	statement := rowDeleteStatement(conn, input)
	historyDatabase := strings.TrimSpace(input.Schema)
	if historyDatabase == "" {
		historyDatabase = strings.TrimSpace(input.Database)
	}

	spec, err := s.connectionSpec(conn)
	if err != nil {
		s.logger.ErrorContext(r.Context(), "resolve connection spec failed", "connection_id", conn.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "credentials_unavailable",
			"Stored credentials could not be decrypted. Check QUERYDECK_SECRET_KEY.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	started := time.Now()
	driver, release, err := s.manager.Acquire(ctx, conn.ID, spec)
	if err != nil {
		status, message := historyOutcome(ctx, sanitizeSecrets(err.Error(), spec.Credentials))
		s.recordHistory(user, conn, statement, historyDatabase, status, message, 0, time.Since(started), logging.RequestID(r.Context()))
		writeError(w, http.StatusBadGateway, "connection_failed",
			fmt.Sprintf("Could not connect to %q: %s", conn.Name, message))
		return
	}
	defer release()

	writer, ok := driver.(drivers.RowWriter)
	if !ok {
		writeError(w, http.StatusBadRequest, "row_not_editable",
			"Row deletion is not available for this data source.")
		return
	}

	result, err := writer.DeleteRows(ctx, drivers.DeleteRowsRequest{
		Ref: drivers.RowRef{
			Database: input.Database,
			Schema:   input.Schema,
			Table:    table,
		},
		Keys: keys,
	})
	elapsed := time.Since(started)

	if err != nil {
		message := sanitizeSecrets(err.Error(), spec.Credentials)
		status := store.HistoryError

		switch {
		case errors.Is(err, drivers.ErrRowConflict):
			message = "A selected row no longer exists. Refresh and try again."
			writeError(w, http.StatusConflict, "row_conflict", message)
		case errors.Is(err, drivers.ErrRowNotEditable):
			message = strings.TrimPrefix(err.Error(), drivers.ErrRowNotEditable.Error()+": ")
			writeError(w, http.StatusBadRequest, "row_not_editable", message)
		default:
			status, message = historyOutcome(ctx, message)
			s.logger.ErrorContext(r.Context(), "row delete failed", "connection_id", conn.ID, "error", message)
			writeError(w, http.StatusBadGateway, "delete_failed", message)
		}

		s.recordHistory(user, conn, statement, historyDatabase, status, message, 0, elapsed, logging.RequestID(r.Context()))
		return
	}

	s.recordHistory(user, conn, statement, historyDatabase, store.HistorySuccess, "", result.AffectedRows, elapsed, logging.RequestID(r.Context()))
	writeJSON(w, http.StatusOK, map[string]any{"affectedRows": result.AffectedRows})
}

func rowInsertStatement(conn *store.Connection, input insertRowInput) string {
	qualified := rowQualifiedTable(conn, input.Database, input.Schema, input.Table)

	if len(input.Values) == 0 {
		if conn.Type == string(drivers.SourceMySQL) {
			return "INSERT INTO " + qualified + " () VALUES ()"
		}
		return "INSERT INTO " + qualified + " DEFAULT VALUES"
	}

	columns := make([]string, 0, len(input.Values))
	placeholders := make([]string, 0, len(input.Values))
	for _, value := range input.Values {
		columns = append(columns, rowQuoteIdentifier(conn, value.Column))
		placeholders = append(placeholders, "?")
	}

	return "INSERT INTO " + qualified + " (" + strings.Join(columns, ", ") +
		") VALUES (" + strings.Join(placeholders, ", ") + ")"
}

func decodeRowJSON(raw json.RawMessage) (any, bool) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, false
	}

	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()

	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, false
	}

	return value, true
}

// rowUpdateStatement describes the write in query history without recording
// the cell's content.
func rowUpdateStatement(conn *store.Connection, input updateRowInput) string {
	qualified := rowQualifiedTable(conn, input.Database, input.Schema, input.Table)

	conditions := make([]string, 0, len(input.Key))
	for _, key := range input.Key {
		conditions = append(conditions, rowQuoteIdentifier(conn, key.Column)+" = ?")
	}

	return "UPDATE " + qualified + " SET " + rowQuoteIdentifier(conn, input.Column) + " = ? WHERE " +
		strings.Join(conditions, " AND ")
}

// rowDeleteStatement describes the delete in query history without recording
// the key values.
func rowDeleteStatement(conn *store.Connection, input deleteRowsInput) string {
	qualified := rowQualifiedTable(conn, input.Database, input.Schema, input.Table)

	statement := "DELETE FROM " + qualified
	if len(input.Keys) == 0 || len(input.Keys[0]) == 0 {
		return statement
	}

	conditions := make([]string, 0, len(input.Keys[0]))
	for _, key := range input.Keys[0] {
		conditions = append(conditions, rowQuoteIdentifier(conn, key.Column)+" = ?")
	}

	statement += " WHERE " + strings.Join(conditions, " AND ")
	if len(input.Keys) > 1 {
		statement += fmt.Sprintf(" /* %d rows */", len(input.Keys))
	}
	return statement
}

func rowQualifiedTable(conn *store.Connection, database, schema, table string) string {
	qualified := rowQuoteIdentifier(conn, table)
	if schema != "" {
		qualified = rowQuoteIdentifier(conn, schema) + "." + qualified
	} else if database != "" {
		qualified = rowQuoteIdentifier(conn, database) + "." + qualified
	}
	return qualified
}

func rowQuoteIdentifier(conn *store.Connection, value string) string {
	if conn.Type == string(drivers.SourceMySQL) {
		return "`" + strings.ReplaceAll(value, "`", "``") + "`"
	}
	return `"` + strings.ReplaceAll(value, `"`, `""`) + `"`
}
