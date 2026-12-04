package drivers

import (
	"errors"
	"fmt"
	"strings"
)

const maxStatementsPerRequest = 100

// splitSQL splits a script into statements while respecting quoted strings,
// identifiers, comments, and PostgreSQL dollar-quoted blocks.
func splitSQL(input string, source SourceType) ([]string, error) {
	const (
		stateNormal = iota
		stateSingle
		stateDouble
		stateBacktick
		stateLineComment
		stateBlockComment
		stateDollar
	)

	state := stateNormal
	blockDepth := 0
	dollarTag := ""
	singleBackslash := false
	start := 0
	statements := make([]string, 0, 4)

	appendStatement := func(end int) error {
		part := strings.TrimSpace(input[start:end])
		if part != "" && hasSQLContent(part) {
			if len(statements) >= maxStatementsPerRequest {
				return fmt.Errorf("too many statements; the limit is %d per run", maxStatementsPerRequest)
			}
			statements = append(statements, part)
		}
		return nil
	}

	for i := 0; i < len(input); {
		c := input[i]

		switch state {
		case stateNormal:
			switch {
			case c == '\'':
				state = stateSingle
				singleBackslash = source == SourceMySQL || postgresEscapeStringAt(input, i)
				i++
			case c == '"':
				state = stateDouble
				i++
			case c == '`':
				state = stateBacktick
				i++
			case c == '-' && i+1 < len(input) && input[i+1] == '-' &&
				(source != SourceMySQL || mysqlDashCommentAt(input, i)):
				state = stateLineComment
				i += 2
			case c == '#' && source == SourceMySQL:
				state = stateLineComment
				i++
			case c == '/' && i+1 < len(input) && input[i+1] == '*':
				state = stateBlockComment
				blockDepth = 1
				i += 2
			case c == '$' && source == SourcePostgres:
				if tag, length, ok := dollarTagAt(input, i); ok {
					state = stateDollar
					dollarTag = tag
					i += length
				} else {
					i++
				}
			case c == ';':
				if err := appendStatement(i); err != nil {
					return nil, err
				}
				i++
				start = i
			default:
				i++
			}

		case stateSingle:
			switch {
			case c == '\'' && i+1 < len(input) && input[i+1] == '\'':
				i += 2
			case c == '\'':
				state = stateNormal
				i++
			case c == '\\' && singleBackslash && i+1 < len(input):
				i += 2
			default:
				i++
			}

		case stateDouble:
			switch {
			case c == '"' && i+1 < len(input) && input[i+1] == '"':
				i += 2
			case c == '"':
				state = stateNormal
				i++
			case c == '\\' && source == SourceMySQL && i+1 < len(input):
				i += 2
			default:
				i++
			}

		case stateBacktick:
			switch {
			case c == '`' && i+1 < len(input) && input[i+1] == '`':
				i += 2
			case c == '`':
				state = stateNormal
				i++
			case c == '\\' && i+1 < len(input):
				i += 2
			default:
				i++
			}

		case stateLineComment:
			if c == '\n' {
				state = stateNormal
			}
			i++

		case stateBlockComment:
			switch {
			case c == '*' && i+1 < len(input) && input[i+1] == '/':
				blockDepth--
				i += 2
				if blockDepth == 0 {
					state = stateNormal
				}
			case c == '/' && i+1 < len(input) && input[i+1] == '*' && source == SourcePostgres:
				blockDepth++
				i += 2
			default:
				i++
			}

		case stateDollar:
			if strings.HasPrefix(input[i:], dollarTag) {
				i += len(dollarTag)
				state = stateNormal
			} else {
				i++
			}
		}
	}

	switch state {
	case stateSingle:
		return nil, errors.New("unterminated single-quoted string")
	case stateDouble:
		return nil, errors.New("unterminated double-quoted identifier")
	case stateBacktick:
		return nil, errors.New("unterminated backtick-quoted identifier")
	case stateBlockComment:
		return nil, errors.New("unterminated block comment")
	case stateDollar:
		return nil, errors.New("unterminated dollar-quoted string")
	}

	if err := appendStatement(len(input)); err != nil {
		return nil, err
	}

	return statements, nil
}

func dollarTagAt(input string, start int) (tag string, length int, ok bool) {
	i := start + 1
	for i < len(input) {
		c := input[i]
		if c == '$' {
			tag = input[start : i+1]
			if len(tag) > 66 {
				return "", 0, false
			}

			return tag, len(tag), true
		}

		isLetter := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
		isDigit := c >= '0' && c <= '9'
		if !isLetter && !isDigit {
			return "", 0, false
		}

		// A tag cannot begin with a digit, which keeps $1 placeholders intact.
		if i == start+1 && isDigit {
			return "", 0, false
		}

		i++
	}

	return "", 0, false
}

// hasSQLContent ignores whitespace and comments. It prevents a submission that
// contains only comments from being sent to the server.
func hasSQLContent(statement string) bool {
	i := 0
	for i < len(statement) {
		c := statement[i]
		switch {
		case c == ' ' || c == '\t' || c == '\r' || c == '\n':
			i++
		case c == '-' && i+1 < len(statement) && statement[i+1] == '-':
			for i < len(statement) && statement[i] != '\n' {
				i++
			}
		case c == '#':
			for i < len(statement) && statement[i] != '\n' {
				i++
			}
		case c == '/' && i+1 < len(statement) && statement[i+1] == '*':
			end := strings.Index(statement[i+2:], "*/")
			if end < 0 {
				return false
			}
			i += end + 4
		default:
			return true
		}
	}

	return false
}

// leadingSQLKeyword returns the first keyword, skipping comments and leading
// parentheses. It is used to classify statements that need Query rather than
// Exec.
func leadingSQLKeyword(statement string) string {
	i := 0
	for i < len(statement) {
		c := statement[i]
		switch {
		case c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '(':
			i++
		case c == '-' && i+1 < len(statement) && statement[i+1] == '-':
			for i < len(statement) && statement[i] != '\n' {
				i++
			}
		case c == '#':
			for i < len(statement) && statement[i] != '\n' {
				i++
			}
		case c == '/' && i+1 < len(statement) && statement[i+1] == '*':
			end := strings.Index(statement[i+2:], "*/")
			if end < 0 {
				return ""
			}
			i += end + 4
		default:
			start := i
			for i < len(statement) && isLetterByte(statement[i]) {
				i++
			}
			return strings.ToUpper(statement[start:i])
		}
	}

	return ""
}

func isLetterByte(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
}

// postgresEscapeStringAt reports whether the quote at index starts an escape
// string (E'...' or U&'...'), where backslash escapes apply.
func postgresEscapeStringAt(input string, index int) bool {
	if index == 0 {
		return false
	}

	prefix := input[index-1]
	if prefix == 'E' || prefix == 'e' {
		return index == 1 || !isIdentByte(input[index-2])
	}
	if index >= 2 && prefix == '&' && (input[index-2] == 'U' || input[index-2] == 'u') {
		return index == 2 || !isIdentByte(input[index-3])
	}

	return false
}

// mysqlDashCommentAt reports whether "--" starts a comment. MySQL requires
// whitespace or a control character after the two dashes; "1--2" is arithmetic.
func mysqlDashCommentAt(input string, index int) bool {
	if index+2 >= len(input) {
		return true
	}
	next := input[index+2]
	return next <= ' ' || next == 0x7f
}

func isIdentByte(c byte) bool {
	return isLetterByte(c) || (c >= '0' && c <= '9') || c == '$'
}

// mysqlNeedsQuery reports whether a MySQL statement can return a row set.
func mysqlNeedsQuery(statement string) bool {
	switch leadingSQLKeyword(statement) {
	case "SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "WITH", "VALUES", "TABLE",
		"CALL", "ANALYZE", "CHECK", "CHECKSUM", "OPTIMIZE", "REPAIR":
		return true
	default:
		return false
	}
}
