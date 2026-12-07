package drivers

import (
	"reflect"
	"testing"
)

func TestGroupCatalogRows(t *testing.T) {
	rows := []catalogRow{
		{Schema: "public", Table: "orders", Kind: "table", Column: "id"},
		{Schema: "public", Table: "orders", Kind: "table", Column: "total"},
		{Schema: "public", Table: "users", Kind: "table", Column: "id"},
		{Schema: "public", Table: "users", Kind: "table", Column: "email"},
		{Schema: "reporting", Table: "daily", Kind: "view", Column: "day"},
	}

	got := groupCatalogRows(rows)
	want := []CatalogSchema{
		{Name: "public", Tables: []CatalogTable{
			{Name: "orders", Kind: "table", Columns: []string{"id", "total"}},
			{Name: "users", Kind: "table", Columns: []string{"id", "email"}},
		}},
		{Name: "reporting", Tables: []CatalogTable{
			{Name: "daily", Kind: "view", Columns: []string{"day"}},
		}},
	}

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("expected %#v, got %#v", want, got)
	}
}

func TestGroupCatalogRowsEmpty(t *testing.T) {
	got := groupCatalogRows(nil)
	if got == nil || len(got) != 0 {
		t.Fatalf("expected an empty catalog, got %#v", got)
	}
}
