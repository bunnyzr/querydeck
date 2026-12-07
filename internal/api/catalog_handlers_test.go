package api

import (
	"fmt"
	"reflect"
	"testing"
)

func TestParseCatalogSchemas(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want []string
	}{
		{name: "empty", raw: "", want: nil},
		{name: "trims and deduplicates", raw: " public , public,reporting ", want: []string{"public", "reporting"}},
		{name: "drops empty parts", raw: "public,,", want: []string{"public"}},
	}

	for _, test := range cases {
		if got := parseCatalogSchemas(test.raw); !reflect.DeepEqual(got, test.want) {
			t.Fatalf("%s: expected %#v, got %#v", test.name, test.want, got)
		}
	}
}

func TestParseCatalogSchemasCapsTheList(t *testing.T) {
	raw := ""
	for i := range catalogSchemaLimit + 5 {
		raw += fmt.Sprintf("schema_%d,", i)
	}

	if got := parseCatalogSchemas(raw); len(got) != catalogSchemaLimit {
		t.Fatalf("expected %d schemas, got %d", catalogSchemaLimit, len(got))
	}
}
