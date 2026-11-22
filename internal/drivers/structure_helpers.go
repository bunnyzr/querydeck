package drivers

import (
	"fmt"
	"strconv"
	"strings"
)

func charsetFromCollation(collation string) string {
	if separator := strings.Index(collation, "_"); separator > 0 {
		return collation[:separator]
	}
	return ""
}

func structureBytes(value int64) string {
	const unit = 1024
	if value < unit {
		return fmt.Sprintf("%d B", value)
	}

	divisor := int64(unit)
	for _, suffix := range []string{"KB", "MB", "GB", "TB"} {
		divisor *= unit
		if value < divisor || suffix == "TB" {
			return fmt.Sprintf("%.1f %s", float64(value)/float64(divisor/unit), suffix)
		}
	}
	return fmt.Sprintf("%d B", value)
}

func structureCount(value int64) string {
	text := strconv.FormatInt(value, 10)
	if len(text) <= 3 {
		return text
	}

	negative := strings.HasPrefix(text, "-")
	if negative {
		text = text[1:]
	}

	var parts []string
	for len(text) > 3 {
		parts = append([]string{text[len(text)-3:]}, parts...)
		text = text[:len(text)-3]
	}
	parts = append([]string{text}, parts...)
	out := strings.Join(parts, ",")
	if negative {
		out = "-" + out
	}
	return out
}

func splitTypeAndLength(formatted string) (string, string) {
	open := strings.Index(formatted, "(")
	if open < 0 {
		return formatted, ""
	}

	close := strings.Index(formatted[open:], ")")
	if close < 0 {
		return formatted, ""
	}
	close += open

	length := strings.TrimSpace(formatted[open+1 : close])
	typeName := strings.TrimSpace(formatted[:open]) + formatted[close+1:]
	return strings.TrimSpace(typeName), length
}
