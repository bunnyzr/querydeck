package drivers

import (
	"context"
	"fmt"
	"net/url"
	"strings"
)

func openWeaviate(ctx context.Context, spec ConnSpec) (Driver, error) {
	driver := &httpDriver{
		spec:       spec,
		source:     SourceWeaviate,
		console:    newConsoleClient(spec),
		pingMethod: "GET",
		pingPath:   "/v1/schema",
	}
	driver.schemaFn = driver.weaviateSchema

	if err := driver.ping(ctx); err != nil {
		_ = driver.Close()
		return nil, fmt.Errorf("connect to Weaviate at %s: %w", baseURL(spec).Host, err)
	}

	return driver, nil
}

func (d *httpDriver) weaviateSchema(ctx context.Context, path []string) ([]SchemaNode, error) {
	switch len(path) {
	case 0:
		return d.weaviateClasses(ctx)
	case 1:
		return d.weaviateClass(ctx, path[0])
	default:
		return nil, nil
	}
}

func (d *httpDriver) weaviateClasses(ctx context.Context) ([]SchemaNode, error) {
	value, err := d.console.jsonRequest(ctx, "GET", "/v1/schema", nil)
	if err != nil {
		return nil, err
	}

	classes := jsonArray(jsonAt(value, "classes"))
	nodes := make([]SchemaNode, 0, len(classes))
	for _, entry := range classes {
		class := jsonObject(entry)
		name := jsonString(class["class"])
		if name == "" {
			continue
		}

		nodes = append(nodes, SchemaNode{
			ID:         "collection:" + name,
			Name:       name,
			Kind:       "collection",
			Detail:     jsonString(class["vectorizer"]),
			Path:       EncodePath(name),
			Expandable: true,
		})
	}

	return nodes, nil
}

func (d *httpDriver) weaviateClass(ctx context.Context, class string) ([]SchemaNode, error) {
	value, err := d.console.jsonRequest(ctx, "GET", "/v1/schema/"+url.PathEscape(class), nil)
	if err != nil {
		return nil, err
	}

	properties := jsonArray(jsonAt(value, "properties"))
	nodes := make([]SchemaNode, 0, len(properties))
	for _, entry := range properties {
		property := jsonObject(entry)
		name := jsonString(property["name"])
		if name == "" {
			continue
		}

		dataType := ""
		switch types := property["dataType"].(type) {
		case []any:
			parts := make([]string, 0, len(types))
			for _, t := range types {
				parts = append(parts, jsonString(t))
			}
			dataType = strings.Join(parts, ", ")
		case string:
			dataType = types
		}

		nodes = append(nodes, SchemaNode{
			ID:     "field:" + class + ":" + name,
			Name:   name,
			Kind:   "field",
			Detail: dataType,
		})
	}

	return nodes, nil
}
