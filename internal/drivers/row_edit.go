package drivers

import (
	"encoding/json"
	"fmt"
	"strconv"
)

// rowTextValue turns a JSON value into the text parameter used for a SQL
// comparison or assignment. The database casts it to the column type.
func rowTextValue(value any) (text string, isNull bool, err error) {
	switch v := value.(type) {
	case nil:
		return "", true, nil
	case string:
		return v, false, nil
	case json.Number:
		return string(v), false, nil
	case bool:
		if v {
			return "true", false, nil
		}
		return "false", false, nil
	case int:
		return strconv.Itoa(v), false, nil
	case int64:
		return strconv.FormatInt(v, 10), false, nil
	case uint64:
		return strconv.FormatUint(v, 10), false, nil
	case float64:
		return strconv.FormatFloat(v, 'g', -1, 64), false, nil
	case float32:
		return strconv.FormatFloat(float64(v), 'g', -1, 32), false, nil
	default:
		return "", false, fmt.Errorf("a %T value cannot be written as a SQL parameter", value)
	}
}

func rowKeyColumns(primary []string, keys []RowKey) (map[string]any, error) {
	values := make(map[string]any, len(keys))
	for _, key := range keys {
		if _, exists := values[key.Column]; exists {
			return nil, fmt.Errorf("%w: duplicate primary key column %q", ErrRowNotEditable, key.Column)
		}
		values[key.Column] = key.Value
	}

	if len(values) != len(primary) {
		return nil, fmt.Errorf("%w: provide every primary key column", ErrRowNotEditable)
	}

	return values, nil
}
