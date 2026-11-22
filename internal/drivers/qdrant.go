package drivers

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strconv"
)

func openQdrant(ctx context.Context, spec ConnSpec) (Driver, error) {
	driver := &httpDriver{
		spec:       spec,
		source:     SourceQdrant,
		console:    newConsoleClient(spec),
		pingMethod: "GET",
		pingPath:   "/collections",
	}
	driver.schemaFn = driver.qdrantSchema

	if err := driver.ping(ctx); err != nil {
		_ = driver.Close()
		return nil, fmt.Errorf("connect to Qdrant at %s: %w", baseURL(spec).Host, err)
	}

	return driver, nil
}

func (d *httpDriver) qdrantSchema(ctx context.Context, path []string) ([]SchemaNode, error) {
	switch len(path) {
	case 0:
		return d.qdrantCollections(ctx)
	case 1:
		return d.qdrantCollection(ctx, path[0])
	default:
		return nil, nil
	}
}

func (d *httpDriver) qdrantCollections(ctx context.Context) ([]SchemaNode, error) {
	value, err := d.console.jsonRequest(ctx, "GET", "/collections", nil)
	if err != nil {
		return nil, err
	}

	collections := jsonArray(jsonAt(value, "result", "collections"))
	if collections == nil {
		collections = jsonArray(jsonAt(value, "collections"))
	}

	nodes := make([]SchemaNode, 0, len(collections))
	for _, entry := range collections {
		object := jsonObject(entry)
		name := jsonString(object["name"])
		if name == "" {
			continue
		}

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

func (d *httpDriver) qdrantCollection(ctx context.Context, collection string) ([]SchemaNode, error) {
	value, err := d.console.jsonRequest(ctx, "GET", "/collections/"+url.PathEscape(collection), nil)
	if err != nil {
		return nil, err
	}

	info := jsonObject(jsonAt(value, "result"))
	if info == nil {
		info = jsonObject(value)
	}

	nodes := make([]SchemaNode, 0, 4)

	vectors := jsonObject(jsonAt(info, "config", "params", "vectors"))
	if vectors != nil {
		if _, single := vectors["size"]; single {
			nodes = append(nodes, SchemaNode{
				ID:     "vector:" + collection + ":vector",
				Name:   "vector",
				Kind:   "vector",
				Detail: qdrantVectorDetail(vectors),
			})
		} else {
			names := make([]string, 0, len(vectors))
			for name := range vectors {
				names = append(names, name)
			}
			sort.Strings(names)

			for _, name := range names {
				vector := jsonObject(vectors[name])
				if vector == nil {
					continue
				}
				nodes = append(nodes, SchemaNode{
					ID:     "vector:" + collection + ":" + name,
					Name:   name,
					Kind:   "vector",
					Detail: qdrantVectorDetail(vector),
				})
			}
		}
	}

	payloadSchema := jsonObject(jsonAt(info, "payload_schema"))
	fieldNames := make([]string, 0, len(payloadSchema))
	for name := range payloadSchema {
		fieldNames = append(fieldNames, name)
	}
	sort.Strings(fieldNames)

	for _, name := range fieldNames {
		field := jsonObject(payloadSchema[name])
		nodes = append(nodes, SchemaNode{
			ID:     "field:" + collection + ":" + name,
			Name:   name,
			Kind:   "field",
			Detail: jsonString(field["data_type"]),
		})
	}

	if count := info["points_count"]; count != nil {
		nodes = append(nodes, SchemaNode{
			ID:     "info:" + collection + ":points",
			Name:   "points",
			Kind:   "info",
			Detail: formatCountValue(count),
		})
	}

	return nodes, nil
}

func qdrantVectorDetail(vector map[string]any) string {
	detail := ""
	if size := vector["size"]; size != nil {
		detail = formatCountValue(size) + "d"
	}
	if distance := jsonString(vector["distance"]); distance != "" {
		if detail != "" {
			detail += " · "
		}
		detail += distance
	}
	return detail
}

func formatCountValue(value any) string {
	switch v := value.(type) {
	case int64:
		return strconv.FormatInt(v, 10)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case string:
		return v
	default:
		return fmt.Sprint(v)
	}
}
