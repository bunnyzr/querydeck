package drivers

import (
	"context"
	"database/sql"
	"errors"
)

func (d *postgresDriver) InspectStructure(ctx context.Context, path []string) (*StructureDetail, error) {
	if len(path) != 2 {
		return nil, errors.New("structure details require a schema and table name")
	}
	schema, table := path[0], path[1]

	var oid int64
	var relkind, owner, totalSize, tableSize, indexSize, tablespace, persistence, comment, definition string
	var estimatedRows int64

	err := d.pool.QueryRow(ctx, `SELECT c.oid::bigint, c.relkind::text,
			pg_get_userbyid(c.relowner), c.reltuples::bigint,
			CASE WHEN c.relkind = 'f' THEN '' ELSE pg_size_pretty(pg_total_relation_size(c.oid)) END,
			CASE WHEN c.relkind = 'f' THEN '' ELSE pg_size_pretty(pg_relation_size(c.oid)) END,
			CASE WHEN c.relkind = 'f' THEN '' ELSE pg_size_pretty(pg_indexes_size(c.oid)) END,
			COALESCE(ts.spcname, ''), c.relpersistence::text,
			COALESCE(obj_description(c.oid, 'pg_class'), ''),
			CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) ELSE '' END
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		LEFT JOIN pg_tablespace ts ON ts.oid = c.reltablespace
		WHERE n.nspname = $1 AND c.relname = $2
			AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`, schema, table).
		Scan(&oid, &relkind, &owner, &estimatedRows, &totalSize, &tableSize, &indexSize,
			&tablespace, &persistence, &comment, &definition)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	kind := "table"
	typeLabel := "Table"
	switch relkind {
	case "p":
		typeLabel = "Partitioned table"
	case "v":
		kind = "view"
		typeLabel = "View"
	case "m":
		kind = "view"
		typeLabel = "Materialized view"
	case "f":
		typeLabel = "Foreign table"
	}

	detail := &StructureDetail{
		Name:       table,
		Kind:       kind,
		Schema:     schema,
		Comment:    comment,
		Definition: definition,
		Info:       make([]StructureProperty, 0, 10),
		Columns:    []StructureColumn{},
		Indexes:    []StructureIndex{},
		Relations:  []StructureRelation{},
		Triggers:   []StructureTrigger{},
	}

	detail.Info = append(detail.Info,
		StructureProperty{Label: "Object type", Value: typeLabel},
		StructureProperty{Label: "Owner", Value: owner},
	)
	if relkind != "v" && relkind != "m" && estimatedRows >= 0 {
		detail.Info = append(detail.Info, StructureProperty{Label: "Rows (estimate)", Value: structureCount(estimatedRows)})
	}
	if totalSize != "" && relkind != "v" {
		detail.Info = append(detail.Info,
			StructureProperty{Label: "Total size", Value: totalSize},
			StructureProperty{Label: "Table size", Value: tableSize},
			StructureProperty{Label: "Index size", Value: indexSize},
		)
	}
	if tablespace != "" {
		detail.Info = append(detail.Info, StructureProperty{Label: "Tablespace", Value: tablespace})
	}
	if persistence != "" {
		persistenceLabel := persistence
		switch persistence {
		case "p":
			persistenceLabel = "Permanent"
		case "u":
			persistenceLabel = "Unlogged"
		case "t":
			persistenceLabel = "Temporary"
		}
		detail.Info = append(detail.Info, StructureProperty{Label: "Persistence", Value: persistenceLabel})
	}

	columns, err := d.structureColumns(ctx, oid)
	if err != nil {
		return nil, err
	}
	detail.Columns = columns

	indexes, err := d.structureIndexes(ctx, oid)
	if err != nil {
		return nil, err
	}
	detail.Indexes = indexes
	applyStructureColumnKeys(detail.Columns, indexes)

	relations, err := d.structureRelations(ctx, oid)
	if err != nil {
		return nil, err
	}
	detail.Relations = relations

	triggers, err := d.structureTriggers(ctx, oid)
	if err != nil {
		return nil, err
	}
	detail.Triggers = triggers

	return detail, nil
}

func (d *postgresDriver) structureColumns(ctx context.Context, oid int64) ([]StructureColumn, error) {
	rows, err := d.pool.Query(ctx, `SELECT a.attname,
			format_type(a.atttypid, a.atttypmod),
			a.attnotnull,
			pg_get_expr(ad.adbin, ad.adrelid),
			COALESCE(col_description(a.attrelid, a.attnum), ''),
			a.attidentity::text,
			a.attgenerated::text,
			COALESCE(coll.collname, '')
		FROM pg_attribute a
		JOIN pg_type typ ON typ.oid = a.atttypid
		LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
		LEFT JOIN pg_collation coll ON coll.oid = a.attcollation AND a.attcollation <> typ.typcollation
		WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped
		ORDER BY a.attnum`, oid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	columns := make([]StructureColumn, 0)
	for rows.Next() {
		var name, formattedType, comment, identity, generated, collation string
		var notNull bool
		var defaultExpr sql.NullString

		if err := rows.Scan(&name, &formattedType, &notNull, &defaultExpr, &comment,
			&identity, &generated, &collation); err != nil {
			return nil, err
		}

		typeName, length := splitTypeAndLength(formattedType)
		extra := ""
		switch identity {
		case "a":
			extra = "identity always"
		case "d":
			extra = "identity by default"
		}
		if generated == "s" {
			if extra != "" {
				extra += " · "
			}
			extra += "generated stored"
		}

		var defaultValue *string
		if defaultExpr.Valid {
			value := defaultExpr.String
			defaultValue = &value
		}

		columns = append(columns, StructureColumn{
			Name:      name,
			Type:      typeName,
			Length:    length,
			Nullable:  !notNull,
			Default:   defaultValue,
			Extra:     extra,
			Collation: collation,
			Comment:   comment,
		})
	}

	return columns, rows.Err()
}

func (d *postgresDriver) structureIndexes(ctx context.Context, oid int64) ([]StructureIndex, error) {
	rows, err := d.pool.Query(ctx, `SELECT i.relname, ix.indisunique, ix.indisprimary,
			am.amname, COALESCE(a.attname, '(expression)'), k.ord,
			COALESCE(obj_description(i.oid, 'pg_class'), '')
		FROM pg_index ix
		JOIN pg_class i ON i.oid = ix.indexrelid
		JOIN pg_am am ON am.oid = i.relam
		JOIN LATERAL unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord) ON true
		LEFT JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
		WHERE ix.indrelid = $1::oid
		ORDER BY ix.indisprimary DESC, i.relname, k.ord`, oid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	indexes := make([]StructureIndex, 0)
	positions := make(map[string]int)

	for rows.Next() {
		var name, indexType, column, comment string
		var unique, primary bool
		var sequence int64
		if err := rows.Scan(&name, &unique, &primary, &indexType, &column,
			&sequence, &comment); err != nil {
			return nil, err
		}

		entry := StructureIndexColumn{
			Name:     column,
			Sequence: int(sequence),
			Comment:  comment,
		}
		position, exists := positions[name]
		if !exists {
			position = len(indexes)
			positions[name] = position
			indexes = append(indexes, StructureIndex{
				Name:    name,
				Columns: []StructureIndexColumn{},
				Unique:  unique,
				Primary: primary,
				Type:    indexType,
			})
		}
		indexes[position].Columns = append(indexes[position].Columns, entry)
	}

	return indexes, rows.Err()
}

func (d *postgresDriver) structureRelations(ctx context.Context, oid int64) ([]StructureRelation, error) {
	rows, err := d.pool.Query(ctx, `SELECT con.conname,
			con.confupdtype::text, con.confdeltype::text,
			nf.nspname, cf.relname,
			ARRAY(
				SELECT a.attname
				FROM unnest(con.conkey) WITH ORDINALITY AS lk(attnum, ord)
				JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = lk.attnum
				ORDER BY lk.ord
			),
			ARRAY(
				SELECT a.attname
				FROM unnest(con.confkey) WITH ORDINALITY AS fk(attnum, ord)
				JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = fk.attnum
				ORDER BY fk.ord
			),
			pg_get_constraintdef(con.oid, true)
		FROM pg_constraint con
		JOIN pg_class cf ON cf.oid = con.confrelid
		JOIN pg_namespace nf ON nf.oid = cf.relnamespace
		WHERE con.conrelid = $1::oid AND con.contype = 'f'
		ORDER BY con.conname`, oid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	relations := make([]StructureRelation, 0)
	for rows.Next() {
		var relation StructureRelation
		var onUpdate, onDelete string
		if err := rows.Scan(&relation.Name, &onUpdate, &onDelete,
			&relation.ReferencedSchema, &relation.ReferencedTable,
			&relation.Columns, &relation.ReferencedColumns,
			&relation.Definition); err != nil {
			return nil, err
		}
		relation.OnUpdate = pgForeignKeyAction(onUpdate)
		relation.OnDelete = pgForeignKeyAction(onDelete)
		relations = append(relations, relation)
	}

	return relations, rows.Err()
}

func pgForeignKeyAction(code string) string {
	switch code {
	case "a":
		return "NO ACTION"
	case "r":
		return "RESTRICT"
	case "c":
		return "CASCADE"
	case "n":
		return "SET NULL"
	case "d":
		return "SET DEFAULT"
	default:
		return code
	}
}

func (d *postgresDriver) structureTriggers(ctx context.Context, oid int64) ([]StructureTrigger, error) {
	rows, err := d.pool.Query(ctx, `SELECT t.tgname,
			CASE WHEN t.tgtype & 64 <> 0 THEN 'INSTEAD OF'
				WHEN t.tgtype & 2 <> 0 THEN 'BEFORE' ELSE 'AFTER' END,
			concat_ws(' OR ',
				CASE WHEN t.tgtype & 4 <> 0 THEN 'INSERT' END,
				CASE WHEN t.tgtype & 8 <> 0 THEN 'DELETE' END,
				CASE WHEN t.tgtype & 16 <> 0 THEN 'UPDATE' END,
				CASE WHEN t.tgtype & 32 <> 0 THEN 'TRUNCATE' END),
			pg_get_triggerdef(t.oid, true)
		FROM pg_trigger t
		WHERE t.tgrelid = $1::oid AND NOT t.tgisinternal
		ORDER BY t.tgname`, oid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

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

func applyStructureColumnKeys(columns []StructureColumn, indexes []StructureIndex) {
	rank := map[string]int{"": 0, "MUL": 1, "UNI": 2, "PRI": 3}
	keys := make(map[string]string)

	for _, index := range indexes {
		key := "MUL"
		switch {
		case index.Primary:
			key = "PRI"
		case index.Unique && len(index.Columns) == 1:
			key = "UNI"
		}

		for _, column := range index.Columns {
			if rank[key] > rank[keys[column.Name]] {
				keys[column.Name] = key
			}
		}
	}

	for i := range columns {
		columns[i].Key = keys[columns[i].Name]
	}
}
