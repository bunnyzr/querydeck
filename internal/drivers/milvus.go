package drivers

import (
	"context"
	"errors"
	"fmt"
	"sort"
)

func openMilvus(ctx context.Context, spec ConnSpec) (Driver, error) {
	driver := &httpDriver{
		spec:       spec,
		source:     SourceMilvus,
		console:    newConsoleClient(spec),
		pingMethod: "POST",
		pingPath:   "/v2/vectordb/collections/list",
		pingBody:   milvusListBody(spec),
	}
	driver.schemaFn = driver.milvusSchema

	if err := driver.ping(ctx); err != nil {
		_ = driver.Close()
		return nil, fmt.Errorf("connect to Milvus at %s: %w", baseURL(spec).Host, err)
	}

	return driver, nil
}

func milvusListBody(spec ConnSpec) map[string]any {
	body := map[string]any{}
	if spec.Database != "" {
		body["dbName"] = spec.Database
	}
	return body
}

func (d *httpDriver) milvusSchema(ctx context.Context, path []string) ([]SchemaNode, error) {
	switch len(path) {
	case 0:
		return d.milvusCollections(ctx)
	case 1:
		return d.milvusCollection(ctx, path[0])
	default:
		return nil, nil
	}
}

func (d *httpDriver) milvusCollections(ctx context.Context) ([]SchemaNode, error) {
	value, err := d.console.jsonRequest(ctx, "POST", "/v2/vectordb/collections/list", milvusListBody(d.spec))
	if err != nil {
		return nil, err
	}

	if err := milvusCheck(value); err != nil {
		return nil, err
	}

	data := jsonAt(value, "data")
	collections := jsonArray(data)
	if collections == nil {
		collections = jsonArray(jsonAt(data, "collectionNames"))
	}
	if collections == nil {
		collections = jsonArray(jsonAt(data, "collections"))
	}

	names := make([]string, 0, len(collections))
	for _, entry := range collections {
		switch item := entry.(type) {
		case string:
			names = append(names, item)
		case map[string]any:
			name := jsonString(item["name"])
			if name == "" {
				name = jsonString(item["collectionName"])
			}
			if name != "" {
				names = append(names, name)
			}
		}
	}
	sort.Strings(names)

	nodes := make([]SchemaNode, 0, len(names))
	for _, name := range names {
		nodes = append(nodes, SchemaNode{
			ID:         "collection:" + name,
			Name:       name,
			Kind:       "collection",
			Path:       EncodePath(name),
			Expandable: true,
		})
	}

	return nodes, nil
}

func (d *httpDriver) milvusCollection(ctx context.Context, collection string) ([]SchemaNode, error) {
	body := map[string]any{"collectionName": collection}
	if d.spec.Database != "" {
		body["dbName"] = d.spec.Database
	}

	value, err := d.console.jsonRequest(ctx, "POST", "/v2/vectordb/collections/describe", body)
	if err != nil {
		return nil, err
	}

	if err := milvusCheck(value); err != nil {
		return nil, err
	}

	info := jsonObject(jsonAt(value, "data"))
	fields := jsonArray(info["fields"])

	nodes := make([]SchemaNode, 0, len(fields))
	for _, entry := range fields {
		field := jsonObject(entry)
		name := jsonString(field["name"])
		if name == "" {
			continue
		}

		typeName := milvusTypeName(field["type"])
		detail := typeName
		if dim := milvusFieldDim(field); dim != nil {
			detail += " · dim " + formatCountValue(dim)
		}

		meta := map[string]any{}
		if primary, ok := field["primaryKey"].(bool); ok && primary {
			meta["primaryKey"] = true
		}
		if autoID, ok := field["autoID"].(bool); ok && autoID {
			meta["autoID"] = true
		}

		node := SchemaNode{
			ID:     "field:" + collection + ":" + name,
			Name:   name,
			Kind:   "field",
			Detail: detail,
		}
		if len(meta) > 0 {
			node.Meta = meta
		}
		nodes = append(nodes, node)
	}

	return nodes, nil
}

func milvusFieldDim(field map[string]any) any {
	if dim := jsonAt(field, "params", "dim"); dim != nil {
		return dim
	}
	for _, entry := range jsonArray(field["params"]) {
		param := jsonObject(entry)
		if jsonString(param["key"]) == "dim" {
			return param["value"]
		}
	}
	return nil
}

func milvusCheck(value any) error {
	code := jsonAt(value, "code")
	if code == nil {
		return nil
	}

	if formatCountValue(code) == "0" || formatCountValue(code) == "200" {
		return nil
	}

	message := jsonString(jsonAt(value, "message"))
	if message == "" {
		message = "Milvus returned error code " + formatCountValue(code)
	}

	return errors.New(message)
}

func milvusTypeName(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case int64:
		if name, ok := milvusDataTypeNames[int(v)]; ok {
			return name
		}
	case float64:
		if name, ok := milvusDataTypeNames[int(v)]; ok {
			return name
		}
	}

	return "field"
}

var milvusDataTypeNames = map[int]string{
	0:   "None",
	1:   "Bool",
	2:   "Int8",
	3:   "Int16",
	4:   "Int32",
	5:   "Int64",
	10:  "Float",
	11:  "Double",
	20:  "String",
	21:  "VarChar",
	22:  "Array",
	23:  "JSON",
	100: "BinaryVector",
	101: "FloatVector",
	102: "Float16Vector",
	103: "BFloat16Vector",
	104: "SparseFloatVector",
	105: "Int8Vector",
}
