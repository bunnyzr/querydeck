package drivers

import (
	"bytes"
	"database/sql/driver"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
	"uuid"
)

const (
	maxCellBytes = 64 * 1024
	// JavaScript numbers lose integer precision beyond 2^53-1. Larger values
	// are serialized as strings so the browser cannot silently corrupt them.
	maxSafeInteger = 1<<53 - 1
)

func byteCell(raw []byte) any {
	if raw == nil {
		return nil
	}

	if len(raw) > maxCellBytes {
		truncated := truncateBytes(raw, maxCellBytes)
		if !utf8.Valid(truncated) {
			// The prefix contains invalid UTF-8 before the cut, so text is not
			// a faithful representation.
			return hexCell(raw)
		}
		return string(truncated) + "… [truncated]"
	}

	if utf8.Valid(raw) {
		return string(raw)
	}

	return hexCell(raw)
}

func stringCell(value string) any {
	if len(value) <= maxCellBytes {
		return value
	}

	cut := maxCellBytes
	for trim := 0; trim < 4 && cut > 0 && !utf8.ValidString(value[:cut]); trim++ {
		cut--
	}
	return value[:cut] + "… [truncated]"
}

func hexCell(raw []byte) any {
	body, truncated := hexBody(raw)
	out := "0x" + body
	if truncated {
		out += "… [truncated]"
	}
	return out
}

func hexBody(raw []byte) (string, bool) {
	limit := maxCellBytes / 2
	truncated := false
	if len(raw) > limit {
		raw = raw[:limit]
		truncated = true
	}

	return hex.EncodeToString(raw), truncated
}

func truncateBytes(raw []byte, max int) []byte {
	if len(raw) <= max {
		return raw
	}

	raw = raw[:max]
	// Only a multi-byte rune cut by the boundary can make the prefix invalid;
	// trimming at most three bytes avoids re-validating the slice per byte.
	for trim := 0; trim < 4 && len(raw) > 0; trim++ {
		if utf8.Valid(raw) {
			return raw
		}
		raw = raw[:len(raw)-1]
	}
	return raw
}

func jsonCell(raw []byte) any {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()

	var value any
	if err := decoder.Decode(&value); err != nil {
		return stringCell(string(raw))
	}

	return normalizeJSON(value)
}

// normalizeJSON converts decoder output into values that survive a JSON round
// trip without losing integer precision, and drops unsupported float values.
func normalizeJSON(value any) any {
	switch v := value.(type) {
	case nil, bool, string:
		return v
	case json.Number:
		text := string(v)
		if strings.ContainsAny(text, ".eE") {
			f, err := strconv.ParseFloat(text, 64)
			if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
				return text
			}
			return f
		}

		i, err := strconv.ParseInt(text, 10, 64)
		if err == nil {
			return safeInteger(i)
		}

		u, uerr := strconv.ParseUint(text, 10, 64)
		if uerr == nil && u <= maxSafeInteger {
			return u
		}
		return text
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return fmt.Sprint(v)
		}
		return v
	case []any:
		out := make([]any, len(v))
		for i := range v {
			out[i] = normalizeJSON(v[i])
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(v))
		for key, nested := range v {
			out[key] = normalizeJSON(nested)
		}
		return out
	default:
		return jsonFallback(v)
	}
}

// jsonFallback converts Go values that lack a direct JSON representation.
func jsonFallback(value any) any {
	switch v := value.(type) {
	case time.Time:
		return v.UTC().Format(time.RFC3339Nano)
	case []byte:
		return byteCell(v)
	case driver.Valuer:
		raw, err := v.Value()
		if err == nil {
			return jsonFallbackValue(raw)
		}
	}

	raw, err := json.Marshal(value)
	if err != nil {
		return fmt.Sprint(value)
	}

	var decoded any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&decoded); err != nil {
		return string(raw)
	}

	return normalizeJSON(decoded)
}

func jsonFallbackValue(value any) any {
	switch v := value.(type) {
	case nil, bool, string, int64, float64, int32, int:
		return normalizeJSON(v)
	case []byte:
		return byteCell(v)
	case time.Time:
		return v.UTC().Format(time.RFC3339Nano)
	default:
		return jsonFallback(v)
	}
}

func formatUUID(raw []byte) any {
	if len(raw) != 16 {
		return hexCell(raw)
	}

	return uuid.UUID(raw).String()
}

// safeInteger keeps integers inside JavaScript's exact range and returns
// larger values as strings so a browser can never round a row key.
func safeInteger(value int64) any {
	if value > maxSafeInteger || value < -maxSafeInteger {
		return strconv.FormatInt(value, 10)
	}
	return value
}

func normalizeGeneric(value any) any {
	switch v := value.(type) {
	case nil:
		return nil
	case []byte:
		return byteCell(v)
	case json.RawMessage:
		return jsonCell(v)
	case time.Time:
		return v.UTC().Format(time.RFC3339Nano)
	case int:
		return int64(v)
	case int8:
		return int64(v)
	case int16:
		return int64(v)
	case int32:
		return int64(v)
	case uint:
		return normalizeJSON(json.Number(strconv.FormatUint(uint64(v), 10)))
	case uint64:
		return normalizeJSON(json.Number(strconv.FormatUint(v, 10)))
	case []any:
		out := make([]any, len(v))
		for i := range v {
			out[i] = normalizeGeneric(v[i])
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(v))
		for key, nested := range v {
			out[key] = normalizeGeneric(nested)
		}
		return out
	default:
		return jsonFallback(v)
	}
}

func pluralRows(n int64) string {
	if n == 1 {
		return "1 row"
	}
	return fmt.Sprintf("%d rows", n)
}
