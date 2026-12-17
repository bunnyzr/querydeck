package api

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestSearchQueryTruncatesAtRuneBoundary(t *testing.T) {
	if got := searchQuery("  status = 'paid'  "); got != "status = 'paid'" {
		t.Fatalf("searchQuery trimmed value = %q", got)
	}

	long := strings.Repeat("查", 100)
	got := searchQuery(long)
	if len(got) > 200 {
		t.Fatalf("searchQuery returned %d bytes, want <= 200", len(got))
	}
	if !utf8.ValidString(got) {
		t.Fatalf("searchQuery split a UTF-8 rune: %q", got)
	}
	if !strings.HasPrefix(long, got) {
		t.Fatalf("searchQuery changed the prefix: %q", got)
	}
}
