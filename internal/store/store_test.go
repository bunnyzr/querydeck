package store

import (
	"testing"
	"time"
)

func TestTimestampOrderingIsLexicographic(t *testing.T) {
	base := time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)
	withFraction := base.Add(500 * time.Millisecond)

	if formatTime(base) >= formatTime(withFraction) {
		t.Fatalf("expected whole-second timestamp to sort first: %q vs %q",
			formatTime(base), formatTime(withFraction))
	}

	parsed := parseTime(formatTime(withFraction))
	if !parsed.Equal(withFraction) {
		t.Fatalf("timestamp round trip failed: %v != %v", parsed, withFraction)
	}
}
