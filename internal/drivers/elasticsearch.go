package drivers

import (
	"context"
	"fmt"
	"net/url"
	"sort"
)

func openElasticsearch(ctx context.Context, spec ConnSpec) (Driver, error) {
	driver := &httpDriver{
		spec:       spec,
		source:     SourceElasticsearch,
		console:    newConsoleClient(spec),
		pingMethod: "GET",
		pingPath:   "/",
	}
	driver.schemaFn = driver.elasticSchema

	if err := driver.ping(ctx); err != nil {
		_ = driver.Close()
		return nil, fmt.Errorf("connect to Elasticsearch at %s: %w", baseURL(spec).Host, err)
	}

	return driver, nil
}

func (d *httpDriver) elasticSchema(ctx context.Context, path []string) ([]SchemaNode, error) {
	switch len(path) {
	case 0:
		return d.elasticIndices(ctx)
	case 1:
		return d.elasticFields(ctx, path[0])
	default:
		return nil, nil
	}
}

func (d *httpDriver) elasticIndices(ctx context.Context) ([]SchemaNode, error) {
	value, err := d.console.jsonRequest(ctx, "GET",
		"/_cat/indices?format=json&h=index,health,docs.count,store.size&s=index", nil)
	if err != nil {
		// Some deployments disable the _cat APIs. The alias API still gives us
		// the index names.
		aliasValue, aliasErr := d.console.jsonRequest(ctx, "GET", "/_alias", nil)
		if aliasErr != nil {
			return nil, fmt.Errorf("list indices: %v", err)
		}

		aliases := jsonObject(aliasValue)
		names := make([]string, 0, len(aliases))
		for name := range aliases {
			names = append(names, name)
		}
		sort.Strings(names)

		nodes := make([]SchemaNode, 0, len(names))
		for _, name := range names {
			nodes = append(nodes, SchemaNode{
				ID:         "index:" + name,
				Name:       name,
				Kind:       "index",
				Path:       EncodePath(name),
				Expandable: true,
			})
		}
		return nodes, nil
	}

	entries := jsonArray(value)
	if entries == nil {
		return nil, fmt.Errorf("unexpected response from Elasticsearch when listing indices")
	}

	nodes := make([]SchemaNode, 0, len(entries))
	for _, entry := range entries {
		object := jsonObject(entry)
		name := jsonString(object["index"])
		if name == "" {
			continue
		}

		detail := jsonString(object["health"])
		if docs := jsonString(object["docs.count"]); docs != "" {
			detail += " · " + docs + " docs"
		}
		if size := jsonString(object["store.size"]); size != "" {
			detail += " · " + size
		}

		nodes = append(nodes, SchemaNode{
			ID:         "index:" + name,
			Name:       name,
			Kind:       "index",
			Detail:     trimDetail(detail),
			Path:       EncodePath(name),
			Expandable: true,
		})
	}

	return nodes, nil
}

func (d *httpDriver) elasticFields(ctx context.Context, index string) ([]SchemaNode, error) {
	value, err := d.console.jsonRequest(ctx, "GET", "/"+url.PathEscape(index)+"/_mapping", nil)
	if err != nil {
		return nil, err
	}

	mappings := jsonObject(value)
	var first any
	for _, entry := range mappings {
		first = entry
		break
	}

	properties := jsonObject(jsonAt(first, "mappings", "properties"))
	nodes := make([]SchemaNode, 0, len(properties))
	flattenElasticFields(index, "", properties, &nodes)
	sort.Slice(nodes, func(i, j int) bool {
		return nodes[i].Name < nodes[j].Name
	})
	return nodes, nil
}

func flattenElasticFields(index, prefix string, properties map[string]any, nodes *[]SchemaNode) {
	for name, raw := range properties {
		property := jsonObject(raw)
		if property == nil {
			continue
		}

		fullName := name
		if prefix != "" {
			fullName = prefix + "." + name
		}

		if nested := jsonObject(property["properties"]); len(nested) > 0 {
			flattenElasticFields(index, fullName, nested, nodes)
		} else {
			typeName := jsonString(property["type"])
			if typeName == "" {
				typeName = "object"
			}
			*nodes = append(*nodes, SchemaNode{
				ID:         "field:" + index + ":" + fullName,
				Name:       fullName,
				Kind:       "field",
				Detail:     typeName,
				Expandable: false,
			})
		}

		for subName, subRaw := range jsonObject(property["fields"]) {
			subType := jsonString(jsonObject(subRaw)["type"])
			if subType == "" {
				continue
			}
			*nodes = append(*nodes, SchemaNode{
				ID:         "field:" + index + ":" + fullName + "." + subName,
				Name:       fullName + "." + subName,
				Kind:       "field",
				Detail:     subType,
				Expandable: false,
			})
		}
	}
}

func trimDetail(detail string) string {
	for len(detail) > 3 && detail[:3] == " · " {
		detail = detail[3:]
	}
	return detail
}
