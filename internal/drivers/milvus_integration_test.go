package drivers

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// TestMilvusIntegration runs against the local Milvus stack started by
// scripts/test-integration-milvus.sh. It is opt-in so the regular integration
// suite does not need the extra etcd/Milvus containers.
func TestMilvusIntegration(t *testing.T) {
	requireLocal(t)
	if os.Getenv("QD_TEST_MILVUS") != "1" {
		t.Skip("set QD_TEST_MILVUS=1 and run scripts/test-integration-milvus.sh")
	}

	ctx := integrationContext(t)
	const collection = "qd_driver_test"

	driver, err := Open(ctx, ConnSpec{
		Type: SourceMilvus,
		Host: "127.0.0.1",
		Port: 19530,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	drop := func() {
		_, _ = driver.Execute(ctx, ExecuteRequest{
			Kind:   "http",
			Method: "POST",
			Path:   "/v2/vectordb/collections/drop",
			Body:   `{"collectionName":"` + collection + `"}`,
		})
	}
	drop()
	defer drop()

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "POST",
		Path:   "/v2/vectordb/collections/create",
		Body: `{
			"collectionName":"` + collection + `",
			"schema":{
				"autoId":false,
				"enableDynamicField":true,
				"fields":[
					{"fieldName":"id","dataType":"Int64","isPrimary":true},
					{"fieldName":"vector","dataType":"FloatVector","elementTypeParams":{"dim":"4"}},
					{"fieldName":"title","dataType":"VarChar","elementTypeParams":{"max_length":"128"}}
				]
			},
			"indexParams":[
				{"fieldName":"vector","indexName":"vector_idx","metricType":"COSINE","indexType":"AUTOINDEX"}
			]
		}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	requireMilvusOK(t, response, "create collection")

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "POST",
		Path:   "/v2/vectordb/entities/insert",
		Body: `{
			"collectionName":"` + collection + `",
			"data":[
				{"id":1,"vector":[0.1,0.2,0.3,0.4],"title":"first"},
				{"id":2,"vector":[0.2,0.3,0.4,0.5],"title":"second"},
				{"id":3,"vector":[0.9,0.8,0.7,0.6],"title":"third"}
			]
		}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	requireMilvusOK(t, response, "insert entities")

	nodes, err := driver.Schema(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, node := range nodes {
		if node.Name == collection {
			found = true
		}
	}
	if !found {
		t.Fatalf("collection missing from schema: %+v", nodes)
	}

	fields, err := driver.Schema(ctx, []string{collection})
	if err != nil {
		t.Fatal(err)
	}
	if len(fields) != 3 {
		t.Fatalf("expected 3 fields, got %+v", fields)
	}
	if fields[0].Name != "id" || fields[0].Meta["primaryKey"] != true {
		t.Fatalf("unexpected primary field: %+v", fields[0])
	}
	if fields[1].Name != "vector" || !strings.Contains(fields[1].Detail, "FloatVector") ||
		!strings.Contains(fields[1].Detail, "dim 4") {
		t.Fatalf("unexpected vector field: %+v", fields[1])
	}
	if fields[2].Name != "title" || fields[2].Detail != "VarChar" {
		t.Fatalf("unexpected title field: %+v", fields[2])
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "POST",
		Path:   "/v2/vectordb/entities/query",
		Body: `{
			"collectionName":"` + collection + `",
			"filter":"id >= 1",
			"outputFields":["id","title"],
			"limit":10
		}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	requireMilvusOK(t, response, "query entities")
	var queryPayload struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(milvusJSON(t, response), &queryPayload); err != nil {
		t.Fatalf("decode query response: %v", err)
	}
	if len(queryPayload.Data) != 3 || queryPayload.Data[0]["title"] != "first" {
		t.Fatalf("unexpected query rows: %+v", queryPayload.Data)
	}

	response, err = driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "POST",
		Path:   "/v2/vectordb/entities/search",
		Body: `{
			"collectionName":"` + collection + `",
			"data":[[0.1,0.2,0.3,0.4]],
			"annsField":"vector",
			"limit":2,
			"outputFields":["id","title"]
		}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	requireMilvusOK(t, response, "search entities")
	var searchPayload struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(milvusJSON(t, response), &searchPayload); err != nil {
		t.Fatalf("decode search response: %v", err)
	}
	if len(searchPayload.Data) != 2 || searchPayload.Data[0]["title"] != "first" {
		t.Fatalf("unexpected search rows: %+v", searchPayload.Data)
	}
}

func milvusJSON(t *testing.T, response *ExecuteResponse) []byte {
	t.Helper()
	if response == nil || len(response.Results) != 1 {
		t.Fatalf("unexpected response: %+v", response)
	}
	if raw, ok := response.Results[0].Raw.(string); ok {
		return []byte(raw)
	}
	raw, err := json.Marshal(response.Results[0].Raw)
	if err != nil {
		t.Fatalf("encode response: %v", err)
	}
	return raw
}

func requireMilvusOK(t *testing.T, response *ExecuteResponse, operation string) {
	t.Helper()
	if response == nil || response.Error != nil {
		t.Fatalf("%s: %+v", operation, response)
	}
	if len(response.Results) != 1 || response.Results[0].Status != 200 {
		t.Fatalf("%s: unexpected status %+v", operation, response.Results)
	}

	var payload struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(milvusJSON(t, response), &payload); err != nil {
		t.Fatalf("%s: decode response: %v", operation, err)
	}
	if payload.Code != 0 {
		t.Fatalf("%s: code=%d message=%s", operation, payload.Code, payload.Message)
	}
}
