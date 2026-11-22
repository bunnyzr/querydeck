package drivers

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

func (d *mysqlDriver) InspectStructure(ctx context.Context, path []string) (*StructureDetail, error) {
	if len(path) != 2 {
		return nil, errors.New("structure details require a database and table name")
	}
	database, table := path[0], path[1]

	var tableType, engine, collation, created, updated, comment string
	var estimatedRows, dataLength, indexLength int64
	var autoIncrement sql.NullInt64

	err := d.db.QueryRowContext(ctx, `SELECT table_type, COALESCE(engine, ''),
			COALESCE(table_collation, ''), COALESCE(table_rows, 0),
			COALESCE(data_length, 0), COALESCE(index_length, 0),
			auto_increment, COALESCE(DATE_FORMAT(create_time, '%Y-%m-%d %H:%i:%s'), ''),
			COALESCE(DATE_FORMAT(update_time, '%Y-%m-%d %H:%i:%s'), ''),
			COALESCE(table_comment, '')
		FROM information_schema.tables
		WHERE table_schema = ? AND table_name = ?`, database, table).
		Scan(&tableType, &engine, &collation, &estimatedRows, &dataLength, &indexLength,
			&autoIncrement, &created, &updated, &comment)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	kind := "table"
	if strings.Contains(strings.ToUpper(tableType), "VIEW") {
		kind = "view"
	}

	charset := charsetFromCollation(collation)

	detail := &StructureDetail{
		Name:      table,
		Kind:      kind,
		Database:  database,
		Comment:   comment,
		Info:      make([]StructureProperty, 0, 12),
		Columns:   []StructureColumn{},
		Indexes:   []StructureIndex{},
		Relations: []StructureRelation{},
		Triggers:  []StructureTrigger{},
	}

	typeLabel := "Table"
	if kind == "view" {
		typeLabel = "View"
	}
	detail.Info = append(detail.Info, StructureProperty{Label: "Object type", Value: typeLabel})

	if engine != "" {
		detail.Info = append(detail.Info, StructureProperty{Label: "Engine", Value: engine})
	}
	if charset != "" {
		detail.Info = append(detail.Info, StructureProperty{Label: "Character set", Value: charset})
	}
	if collation != "" {
		detail.Info = append(detail.Info, StructureProperty{Label: "Collation", Value: collation})
	}
	if kind == "table" {
		detail.Info = append(detail.Info,
			StructureProperty{Label: "Rows (estimate)", Value: structureCount(estimatedRows)},
			StructureProperty{Label: "Data size", Value: structureBytes(dataLength)},
			StructureProperty{Label: "Index size", Value: structureBytes(indexLength)},
		)
	}
	if autoIncrement.Valid {
		detail.Info = append(detail.Info, StructureProperty{Label: "Auto increment", Value: structureCount(autoIncrement.Int64)})
	}
	if created != "" {
		detail.Info = append(detail.Info, StructureProperty{Label: "Created", Value: created})
	}
	if updated != "" {
		detail.Info = append(detail.Info, StructureProperty{Label: "Updated", Value: updated})
	}

	if kind == "view" {
		var definition, definer, securityType string
		err := d.db.QueryRowContext(ctx, `SELECT COALESCE(view_definition, ''),
				COALESCE(definer, ''), COALESCE(security_type, '')
			FROM information_schema.views
			WHERE table_schema = ? AND table_name = ?`, database, table).
			Scan(&definition, &definer, &securityType)
		if err == nil {
			detail.Definition = definition
			if definer != "" {
				detail.Info = append(detail.Info, StructureProperty{Label: "Definer", Value: definer})
			}
			if securityType != "" {
				detail.Info = append(detail.Info, StructureProperty{Label: "SQL security", Value: securityType})
			}
		}
	}

	columns, err := d.structureColumns(ctx, database, table)
	if err != nil {
		return nil, err
	}
	detail.Columns = columns

	indexes, err := d.structureIndexes(ctx, database, table)
	if err != nil {
		return nil, err
	}
	detail.Indexes = indexes

	relations, err := d.structureRelations(ctx, database, table)
	if err != nil {
		return nil, err
	}
	detail.Relations = relations

	triggers, err := d.structureTriggers(ctx, database, table)
	if err != nil {
		return nil, err
	}
	detail.Triggers = triggers

	return detail, nil
}

func (d *mysqlDriver) structureColumns(ctx context.Context, database, table string) ([]StructureColumn, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT column_name, data_type, column_type,
			is_nullable, column_default, column_key, extra, column_comment,
			character_set_name, collation_name, character_maximum_length,
			numeric_precision, numeric_scale, datetime_precision
		FROM information_schema.columns
		WHERE table_schema = ? AND table_name = ?
		ORDER BY ordinal_position`, database, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	columns := make([]StructureColumn, 0)
	for rows.Next() {
		var name, dataType, columnType, nullable, key, extra, comment string
		var defaultValue, charset, collation sql.NullString
		var charLength, numericPrecision, numericScale, datetimePrecision sql.NullInt64

		if err := rows.Scan(&name, &dataType, &columnType, &nullable, &defaultValue, &key,
			&extra, &comment, &charset, &collation, &charLength, &numericPrecision,
			&numericScale, &datetimePrecision); err != nil {
			return nil, err
		}

		typeName := dataType
		length := ""
		lowerType := strings.ToLower(dataType)
		switch lowerType {
		case "enum", "set":
			typeName = columnType
		case "char", "varchar", "binary", "varbinary":
			if charLength.Valid {
				length = strconv.FormatInt(charLength.Int64, 10)
			}
		case "decimal", "numeric":
			if numericPrecision.Valid {
				if numericScale.Valid {
					length = fmt.Sprintf("%d,%d", numericPrecision.Int64, numericScale.Int64)
				} else {
					length = strconv.FormatInt(numericPrecision.Int64, 10)
				}
			}
		case "time", "datetime", "timestamp":
			if datetimePrecision.Valid && datetimePrecision.Int64 > 0 {
				length = strconv.FormatInt(datetimePrecision.Int64, 10)
			}
		}

		lowerColumnType := strings.ToLower(columnType)
		unsigned := strings.Contains(lowerColumnType, "unsigned")
		zerofill := strings.Contains(lowerColumnType, "zerofill")
		binary := charset.String == "binary" ||
			strings.Contains(lowerType, "binary") ||
			strings.HasSuffix(lowerType, "blob")

		if length == "" && lowerType != "enum" && lowerType != "set" {
			if open := strings.Index(columnType, "("); open >= 0 {
				if offset := strings.Index(columnType[open:], ")"); offset > 1 {
					candidate := strings.TrimSpace(columnType[open+1 : open+offset])
					if candidate != "" && !strings.ContainsAny(candidate, "' ") {
						length = candidate
					}
				}
			}
		}

		var defaultValuePtr *string
		if defaultValue.Valid {
			value := defaultValue.String
			defaultValuePtr = &value
		}

		columns = append(columns, StructureColumn{
			Name:      name,
			Type:      typeName,
			Length:    length,
			Unsigned:  unsigned,
			Zerofill:  zerofill,
			Binary:    binary,
			Nullable:  nullable == "YES",
			Default:   defaultValuePtr,
			Key:       key,
			Extra:     extra,
			Charset:   charset.String,
			Collation: collation.String,
			Comment:   comment,
		})
	}

	return columns, rows.Err()
}

func (d *mysqlDriver) structureIndexes(ctx context.Context, database, table string) ([]StructureIndex, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT index_name, non_unique, index_type,
			seq_in_index, column_name, collation, cardinality, sub_part, packed,
			COALESCE(index_comment, '')
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ?
		ORDER BY index_name = 'PRIMARY' DESC, index_name, seq_in_index`, database, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	indexes := make([]StructureIndex, 0)
	positions := make(map[string]int)

	for rows.Next() {
		var name, indexType string
		var nonUnique int64
		var sequence int
		var column, collation, packed, comment sql.NullString
		var cardinality, subPart sql.NullInt64

		if err := rows.Scan(&name, &nonUnique, &indexType, &sequence, &column,
			&collation, &cardinality, &subPart, &packed, &comment); err != nil {
			return nil, err
		}

		columnName := column.String
		if !column.Valid || columnName == "" {
			columnName = "(expression)"
		}

		entry := StructureIndexColumn{
			Name:      columnName,
			Sequence:  sequence,
			Collation: collation.String,
			Packed:    packed.String,
			Comment:   comment.String,
		}
		if cardinality.Valid {
			value := cardinality.Int64
			entry.Cardinality = &value
		}
		if subPart.Valid {
			value := subPart.Int64
			entry.SubPart = &value
		}

		position, exists := positions[name]
		if !exists {
			position = len(indexes)
			positions[name] = position
			indexes = append(indexes, StructureIndex{
				Name:    name,
				Columns: []StructureIndexColumn{},
				Unique:  nonUnique == 0,
				Primary: name == "PRIMARY",
				Type:    indexType,
			})
		}
		indexes[position].Columns = append(indexes[position].Columns, entry)
	}

	return indexes, rows.Err()
}

func (d *mysqlDriver) structureRelations(ctx context.Context, database, table string) ([]StructureRelation, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT k.constraint_name, k.column_name,
			k.referenced_table_schema, k.referenced_table_name, k.referenced_column_name,
			rc.update_rule, rc.delete_rule
		FROM information_schema.key_column_usage k
		JOIN information_schema.referential_constraints rc
			ON rc.constraint_schema = k.constraint_schema
			AND rc.constraint_name = k.constraint_name
			AND rc.table_name = k.table_name
		WHERE k.table_schema = ? AND k.table_name = ?
			AND k.referenced_table_name IS NOT NULL
		ORDER BY k.constraint_name, k.ordinal_position`, database, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	relations := make([]StructureRelation, 0)
	positions := make(map[string]int)

	for rows.Next() {
		var name, column, refSchema, refTable, refColumn, onUpdate, onDelete string
		if err := rows.Scan(&name, &column, &refSchema, &refTable, &refColumn,
			&onUpdate, &onDelete); err != nil {
			return nil, err
		}

		position, exists := positions[name]
		if !exists {
			position = len(relations)
			positions[name] = position
			relations = append(relations, StructureRelation{
				Name:              name,
				Columns:           []string{},
				ReferencedSchema:  refSchema,
				ReferencedTable:   refTable,
				ReferencedColumns: []string{},
				OnUpdate:          onUpdate,
				OnDelete:          onDelete,
			})
		}
		relations[position].Columns = append(relations[position].Columns, column)
		relations[position].ReferencedColumns = append(relations[position].ReferencedColumns, refColumn)
	}

	return relations, rows.Err()
}

func (d *mysqlDriver) structureTriggers(ctx context.Context, database, table string) ([]StructureTrigger, error) {
	rows, err := d.db.QueryContext(ctx, `SELECT trigger_name, action_timing,
			event_manipulation, action_statement
		FROM information_schema.triggers
		WHERE trigger_schema = ? AND event_object_table = ?
		ORDER BY trigger_name, event_manipulation`, database, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	triggers := make([]StructureTrigger, 0)
	for rows.Next() {
		var trigger StructureTrigger
		if err := rows.Scan(&trigger.Name, &trigger.Timing, &trigger.Event, &trigger.Statement); err != nil {
			return nil, err
		}
		triggers = append(triggers, trigger)
	}

	return triggers, rows.Err()
}
