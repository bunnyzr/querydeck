package drivers

// catalogRow is one column of one table. Rows arrive ordered by schema,
// table, and column position.
type catalogRow struct {
	Schema string
	Table  string
	Kind   string
	Column string
}

// groupCatalogRows folds an ordered column listing into schema and table
// entries. Callers must sort rows by schema, table, and column order.
func groupCatalogRows(rows []catalogRow) []CatalogSchema {
	schemas := make([]CatalogSchema, 0)
	schemaIndex := -1
	tableIndex := -1

	for _, row := range rows {
		if schemaIndex < 0 || schemas[schemaIndex].Name != row.Schema {
			schemas = append(schemas, CatalogSchema{Name: row.Schema})
			schemaIndex = len(schemas) - 1
			tableIndex = -1
		}

		if tableIndex < 0 || schemas[schemaIndex].Tables[tableIndex].Name != row.Table {
			schemas[schemaIndex].Tables = append(schemas[schemaIndex].Tables, CatalogTable{
				Name: row.Table,
				Kind: row.Kind,
			})
			tableIndex = len(schemas[schemaIndex].Tables) - 1
		}

		table := &schemas[schemaIndex].Tables[tableIndex]
		table.Columns = append(table.Columns, row.Column)
	}

	return schemas
}
