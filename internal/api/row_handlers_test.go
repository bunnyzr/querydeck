package api

import (
	"strings"
	"testing"

	"github.com/bunnyzr/querydeck/internal/drivers"
	"github.com/bunnyzr/querydeck/internal/store"
)

func TestRowStatementsQuoteIdentifiers(t *testing.T) {
	mysql := &store.Connection{Type: string(drivers.SourceMySQL)}
	postgres := &store.Connection{Type: string(drivers.SourcePostgres)}

	if got := rowQualifiedTable(mysql, "app", "", "we`ird"); got != "`app`.`we``ird`" {
		t.Fatalf("mysql qualified table = %q", got)
	}
	if got := rowQualifiedTable(postgres, "", "public", `we"ird`); got != `"public"."we""ird"` {
		t.Fatalf("postgres qualified table = %q", got)
	}

	update := rowUpdateStatement(mysql, updateRowInput{
		Database: "app",
		Table:    "orders",
		Key:      []rowKeyInput{{Column: "id"}},
		Column:   "total",
	})
	if want := "UPDATE `app`.`orders` SET `total` = ? WHERE `id` = ?"; update != want {
		t.Fatalf("update statement = %q, want %q", update, want)
	}

	deleteStatement := rowDeleteStatement(postgres, deleteRowsInput{
		Schema: "public",
		Table:  "orders",
		Keys: [][]rowKeyInput{
			{{Column: "id"}},
			{{Column: "id"}},
		},
	})
	if !strings.Contains(deleteStatement, `DELETE FROM "public"."orders" WHERE "id" = ?`) {
		t.Fatalf("delete statement = %q", deleteStatement)
	}
	if !strings.Contains(deleteStatement, "2 rows") {
		t.Fatalf("delete statement does not describe the batch: %q", deleteStatement)
	}
}
