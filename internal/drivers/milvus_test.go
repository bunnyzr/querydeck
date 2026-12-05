package drivers

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Milvus standalone requires etcd and object storage. This test pins the REST
// contract QueryDeck targets with a mock service, while the other seven source
// adapters run against real databases in integration_test.go.
func TestMilvusRESTContract(t *testing.T) {
	mux := http.NewServeMux()

	writeJSON := func(w http.ResponseWriter, value any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(value)
	}

	mux.HandleFunc("/v2/vectordb/collections/list", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST, got %s", r.Method)
		}
		writeJSON(w, map[string]any{"code": 0, "data": []string{"demo"}})
	})

	mux.HandleFunc("/v2/vectordb/collections/describe", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{
			"code": 0,
			"data": map[string]any{
				"collectionName": "demo",
				"fields": []any{
					map[string]any{"name": "id", "type": 5, "primaryKey": true, "autoID": true},
					map[string]any{"name": "embedding", "type": 101, "params": map[string]any{"dim": 128}},
					map[string]any{"name": "title", "type": 21},
				},
			},
		})
	})

	mux.HandleFunc("/v2/vectordb/entities/query", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode body: %v", err)
		}
		if body["collectionName"] != "demo" {
			t.Errorf("unexpected collection: %v", body["collectionName"])
		}
		writeJSON(w, map[string]any{"code": 0, "data": []any{map[string]any{"id": 1}}})
	})

	server := httptest.NewServer(mux)
	defer server.Close()

	host, portText, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	driver, err := Open(ctx, ConnSpec{Type: SourceMilvus, Host: host, Port: port})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = driver.Close() }()

	nodes, err := driver.Schema(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(nodes) != 1 || nodes[0].Name != "demo" || nodes[0].Kind != "collection" {
		t.Fatalf("unexpected collections: %+v", nodes)
	}

	fields, err := driver.Schema(ctx, []string{"demo"})
	if err != nil {
		t.Fatal(err)
	}
	if len(fields) != 3 {
		t.Fatalf("expected 3 fields, got %+v", fields)
	}
	if fields[1].Name != "embedding" || !strings.Contains(fields[1].Detail, "FloatVector") ||
		!strings.Contains(fields[1].Detail, "dim 128") {
		t.Fatalf("unexpected vector field: %+v", fields[1])
	}
	if !fields[0].Meta["primaryKey"].(bool) {
		t.Fatalf("expected primary key metadata: %+v", fields[0].Meta)
	}

	response, err := driver.Execute(ctx, ExecuteRequest{
		Kind:   "http",
		Method: "POST",
		Path:   "/v2/vectordb/entities/query",
		Body:   `{"collectionName":"demo","limit":1}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Error != nil || response.Results[0].Status != http.StatusOK {
		t.Fatalf("unexpected query response: %+v", response)
	}
	raw, _ := json.Marshal(response.Results[0].Raw)
	if !strings.Contains(string(raw), `"id":1`) {
		t.Fatalf("unexpected query payload: %s", raw)
	}
}

func TestMilvusErrorCode(t *testing.T) {
	err := milvusCheck(map[string]any{"code": 1100, "message": "collection not found"})
	if err == nil || err.Error() != "collection not found" {
		t.Fatalf("unexpected error: %v", err)
	}
	if err := milvusCheck(map[string]any{"code": 0}); err != nil {
		t.Fatal(err)
	}
}

func TestMilvusFieldDim(t *testing.T) {
	listShape := map[string]any{
		"params": []any{
			map[string]any{"key": "dim", "value": "128"},
		},
	}
	if got := formatCountValue(milvusFieldDim(listShape)); got != "128" {
		t.Fatalf("list params dim: got %q", got)
	}

	mapShape := map[string]any{
		"params": map[string]any{"dim": 64},
	}
	if got := formatCountValue(milvusFieldDim(mapShape)); got != "64" {
		t.Fatalf("map params dim: got %q", got)
	}

	if got := milvusFieldDim(map[string]any{}); got != nil {
		t.Fatalf("missing dim: got %#v", got)
	}
}
