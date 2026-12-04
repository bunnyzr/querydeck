package drivers

import (
	"bytes"
	"math"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestNonFiniteFloatsBecomeJSONSafeStrings(t *testing.T) {
	cases := []struct {
		value float64
		want  string
	}{
		{math.NaN(), "NaN"},
		{math.Inf(1), "+Inf"},
		{math.Inf(-1), "-Inf"},
	}
	for _, test := range cases {
		if got := pgValue(test.value, 701); got != test.want {
			t.Errorf("pgValue(%v) = %#v, want %q", test.value, got, test.want)
		}
		if got := normalizeRedisValue(test.value); got != test.want {
			t.Errorf("normalizeRedisValue(%v) = %#v, want %q", test.value, got, test.want)
		}
	}

	if got := pgValue(1.5, 701); got != 1.5 {
		t.Errorf("pgValue(1.5) = %#v, want 1.5", got)
	}
}

func TestByteCellTruncatesWithoutCorruptingText(t *testing.T) {
	text := bytes.Repeat([]byte("a"), maxCellBytes+10)
	cell, ok := byteCell(text).(string)
	if !ok {
		t.Fatalf("expected a string cell, got %T", cell)
	}
	if !strings.HasSuffix(cell, "… [truncated]") {
		t.Fatalf("expected a truncation marker, got %q", cell[len(cell)-20:])
	}
	if !utf8.ValidString(cell) {
		t.Fatal("truncated text is not valid UTF-8")
	}

	binary := bytes.Repeat([]byte{0xFF}, maxCellBytes+10)
	cell, ok = byteCell(binary).(string)
	if !ok || !strings.HasPrefix(cell, "0x") {
		t.Fatalf("expected binary data to be hex-encoded, got %T %q", cell, cell)
	}
}
