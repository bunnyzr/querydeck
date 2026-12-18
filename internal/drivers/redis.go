package drivers

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/redis/go-redis/v9"
)

const (
	maxRedisArrayItems = 10000
	maxRedisValueBytes = 1024 * 1024
	redisPreviewItems  = 100
)

type redisDriver struct {
	client *redis.Client
	spec   ConnSpec
}

func openRedis(ctx context.Context, spec ConnSpec) (Driver, error) {
	options := &redis.Options{
		Addr:            joinHostPort(spec.Host, spec.Port),
		Username:        spec.Username,
		Password:        spec.Credentials.Password,
		DB:              optionInt(spec.Options, "db", 0),
		DialTimeout:     10 * time.Second,
		ConnMaxIdleTime: 5 * time.Minute,
		PoolSize:        driverPoolSize,
	}

	if optionBool(spec.Options, "tls") {
		options.TLSConfig = &tls.Config{
			MinVersion:         tls.VersionTLS12,
			InsecureSkipVerify: optionBool(spec.Options, "tlsSkipVerify"), //nolint:gosec // explicit user opt-in
		}
	}

	client := redis.NewClient(options)
	if err := client.Ping(ctx).Err(); err != nil {
		_ = client.Close()
		return nil, fmt.Errorf("connect to Redis at %s: %w", options.Addr, err)
	}

	return &redisDriver{client: client, spec: spec}, nil
}

func (d *redisDriver) Type() SourceType { return SourceRedis }

func (d *redisDriver) Test(ctx context.Context) error {
	return d.client.Ping(ctx).Err()
}

func (d *redisDriver) Close() error {
	return d.client.Close()
}

func (d *redisDriver) Execute(ctx context.Context, req ExecuteRequest) (*ExecuteResponse, error) {
	if req.Kind != "redis" {
		return nil, fmt.Errorf("this connection accepts Redis commands, not %q", req.Kind)
	}

	lines, err := splitRedisCommands(req.Command)
	if err != nil {
		return &ExecuteResponse{Error: &ExecuteError{Message: err.Error()}}, nil
	}

	if len(lines) == 0 {
		return &ExecuteResponse{Error: &ExecuteError{Message: "Enter a Redis command to run."}}, nil
	}

	response := &ExecuteResponse{Results: make([]QueryResult, 0, len(lines))}
	for index, line := range lines {
		if ctxErr := ctx.Err(); ctxErr != nil {
			response.Error = errorAt(index, describeContextError(ctx, ctxErr))
			break
		}

		args, err := tokenizeRedisCommand(line)
		if err != nil {
			response.Error = errorAt(index, err.Error())
			break
		}
		if len(args) == 0 {
			continue
		}

		started := time.Now()
		value, err := d.client.Do(ctx, stringArgs(args)...).Result()
		if err != nil {
			if errors.Is(err, redis.Nil) {
				response.Results = append(response.Results, QueryResult{
					Kind:       "json",
					Statement:  truncateText(line, 4000),
					Message:    "(nil)",
					DurationMs: time.Since(started).Milliseconds(),
				})
				continue
			}

			if ctx.Err() != nil {
				response.Error = errorAt(index, describeContextError(ctx, err))
				break
			}
			var redisErr redis.Error
			if errors.As(err, &redisErr) {
				response.Error = errorAt(index, err.Error())
				break
			}
			if len(response.Results) == 0 {
				return nil, fmt.Errorf("execute Redis command: %w", err)
			}
			response.Error = errorAt(index, describeContextError(ctx, err))
			break
		}

		response.Results = append(response.Results, QueryResult{
			Kind:       "json",
			Statement:  truncateText(line, 4000),
			Raw:        normalizeRedisValue(value),
			DurationMs: time.Since(started).Milliseconds(),
		})
	}

	return response, nil
}

func (d *redisDriver) Schema(ctx context.Context, path []string) ([]SchemaNode, error) {
	return nil, nil
}

func (d *redisDriver) ScanKeys(ctx context.Context, pattern string, cursor uint64, count int64) ([]RedisKey, uint64, error) {
	if strings.TrimSpace(pattern) == "" {
		pattern = "*"
	}
	if count <= 0 {
		count = 100
	}
	if count > 500 {
		count = 500
	}

	keys, next, err := d.client.Scan(ctx, cursor, pattern, count).Result()
	if err != nil {
		return nil, 0, err
	}

	if len(keys) == 0 {
		return []RedisKey{}, next, nil
	}

	pipe := d.client.Pipeline()
	typeCommands := make([]*redis.StatusCmd, len(keys))
	ttlCommands := make([]*redis.Cmd, len(keys))
	for i, key := range keys {
		typeCommands[i] = pipe.Type(ctx, key)
		ttlCommands[i] = pipe.Do(ctx, "TTL", key)
	}

	if _, err := pipe.Exec(ctx); err != nil {
		return nil, 0, err
	}

	out := make([]RedisKey, len(keys))
	for i, key := range keys {
		ttl, _ := ttlCommands[i].Int64()
		out[i] = RedisKey{Key: key, Type: typeCommands[i].Val(), TTL: ttl}
	}

	return out, next, nil
}

func (d *redisDriver) KeyDetail(ctx context.Context, key string) (*RedisKeyDetail, error) {
	keyType, err := d.client.Type(ctx, key).Result()
	if err != nil {
		return nil, err
	}

	if keyType == "none" {
		return nil, errors.New("key does not exist")
	}

	ttl, _ := d.client.Do(ctx, "TTL", key).Int64()
	detail := &RedisKeyDetail{Key: key, Type: keyType, TTL: ttl}

	switch keyType {
	case "string":
		length, err := d.client.StrLen(ctx, key).Result()
		if err != nil {
			return nil, err
		}
		detail.Length = length
		preview, err := d.client.GetRange(ctx, key, 0, maxRedisValueBytes-1).Result()
		if err != nil {
			return nil, err
		}
		detail.Value = byteCell([]byte(preview))
		detail.Truncated = length > int64(len(preview)) || len(preview) > maxCellBytes

	case "list":
		length, err := d.client.LLen(ctx, key).Result()
		if err != nil {
			return nil, err
		}
		detail.Length = length
		items, err := d.client.LRange(ctx, key, 0, redisPreviewItems-1).Result()
		if err != nil {
			return nil, err
		}
		detail.Value = normalizeRedisValue(items)
		detail.Truncated = length > int64(len(items))

	case "set":
		length, err := d.client.SCard(ctx, key).Result()
		if err != nil {
			return nil, err
		}
		detail.Length = length
		items, next, err := d.client.SScan(ctx, key, 0, "*", redisPreviewItems).Result()
		if err != nil {
			return nil, err
		}
		detail.Value = normalizeRedisValue(items)
		detail.Truncated = next != 0

	case "zset":
		length, err := d.client.ZCard(ctx, key).Result()
		if err != nil {
			return nil, err
		}
		detail.Length = length
		items, err := d.client.ZRangeWithScores(ctx, key, 0, redisPreviewItems-1).Result()
		if err != nil {
			return nil, err
		}
		out := make([]any, len(items))
		for i, item := range items {
			out[i] = map[string]any{"member": normalizeGeneric(item.Member), "score": item.Score}
		}
		detail.Value = out
		detail.Truncated = length > int64(len(items))

	case "hash":
		length, err := d.client.HLen(ctx, key).Result()
		if err != nil {
			return nil, err
		}
		detail.Length = length
		pairs, next, err := d.client.HScan(ctx, key, 0, "*", redisPreviewItems).Result()
		if err != nil {
			return nil, err
		}
		fields := make(map[string]any, len(pairs)/2)
		for i := 0; i+1 < len(pairs); i += 2 {
			fields[pairs[i]] = pairs[i+1]
		}
		detail.Value = fields
		detail.Truncated = next != 0

	case "stream":
		length, err := d.client.XLen(ctx, key).Result()
		if err != nil {
			return nil, err
		}
		detail.Length = length
		messages, err := d.client.XRangeN(ctx, key, "-", "+", 50).Result()
		if err != nil {
			return nil, err
		}
		out := make([]any, len(messages))
		for i, message := range messages {
			out[i] = map[string]any{"id": message.ID, "fields": normalizeGeneric(message.Values)}
		}
		detail.Value = out
		detail.Truncated = length > int64(len(messages))

	default:
		detail.Value = nil
	}

	return detail, nil
}

func normalizeRedisValue(value any) any {
	switch v := value.(type) {
	case nil:
		return nil
	case string:
		if len(v) > maxRedisValueBytes {
			return v[:maxRedisValueBytes] + "… [truncated]"
		}
		if !utf8.ValidString(v) {
			return byteCell([]byte(v))
		}
		return v
	case int64, bool:
		return v
	case float64:
		return normalizeJSON(v)
	case []byte:
		return byteCell(v)
	case time.Time:
		return v.UTC().Format(time.RFC3339Nano)
	case []any:
		limit := len(v)
		truncated := false
		if limit > maxRedisArrayItems {
			limit = maxRedisArrayItems
			truncated = true
		}
		out := make([]any, 0, limit+1)
		for i := 0; i < limit; i++ {
			out = append(out, normalizeRedisValue(v[i]))
		}
		if truncated {
			out = append(out, "… [truncated]")
		}
		return out
	case []string:
		limit := len(v)
		truncated := false
		if limit > maxRedisArrayItems {
			limit = maxRedisArrayItems
			truncated = true
		}
		out := make([]any, 0, limit+1)
		for i := 0; i < limit; i++ {
			out = append(out, normalizeRedisValue(v[i]))
		}
		if truncated {
			out = append(out, "… [truncated]")
		}
		return out
	case redis.XMessage:
		return map[string]any{"id": v.ID, "fields": normalizeGeneric(v.Values)}
	case redis.Z:
		return map[string]any{"member": normalizeGeneric(v.Member), "score": v.Score}
	default:
		return normalizeGeneric(v)
	}
}

// splitRedisCommands splits a script on newlines outside quoted strings. It
// keeps quoting intact for the argument tokenizer.
func splitRedisCommands(input string) ([]string, error) {
	lines := make([]string, 0, 4)
	var current strings.Builder
	var quote byte
	escaped := false

	flush := func() {
		line := strings.TrimSpace(current.String())
		if line != "" {
			lines = append(lines, line)
		}
		current.Reset()
	}

	for i := 0; i < len(input); i++ {
		c := input[i]
		if escaped {
			current.WriteByte(c)
			escaped = false
			continue
		}

		if c == '\\' {
			current.WriteByte(c)
			escaped = true
			continue
		}

		if quote != 0 {
			current.WriteByte(c)
			if c == quote {
				quote = 0
			}
			continue
		}

		switch c {
		case '\'':
			quote = c
			current.WriteByte(c)
		case '"':
			quote = c
			current.WriteByte(c)
		case '\n':
			flush()
		case '\r':
			// Normalize CRLF line endings.
		default:
			current.WriteByte(c)
		}
	}

	if quote != 0 {
		return nil, errors.New("unterminated quote in command")
	}

	flush()
	return lines, nil
}

// tokenizeRedisCommand parses redis-cli style arguments, including single and
// double quotes and common backslash escapes.
func tokenizeRedisCommand(line string) ([]string, error) {
	args := make([]string, 0, 4)
	var current strings.Builder
	inArg := false
	var quote byte
	escaped := false

	flush := func() {
		args = append(args, current.String())
		current.Reset()
		inArg = false
	}

	for i := 0; i < len(line); i++ {
		c := line[i]

		if escaped {
			switch c {
			case 'n':
				current.WriteByte('\n')
			case 'r':
				current.WriteByte('\r')
			case 't':
				current.WriteByte('\t')
			case 'x':
				if i+2 < len(line) {
					if parsed, err := strconv.ParseUint(line[i+1:i+3], 16, 8); err == nil {
						current.WriteByte(byte(parsed))
						i += 2
					} else {
						current.WriteByte('x')
					}
				} else {
					current.WriteByte('x')
				}
			default:
				current.WriteByte(c)
			}
			escaped = false
			inArg = true
			continue
		}

		if c == '\\' {
			escaped = true
			continue
		}

		if quote != 0 {
			if c == quote {
				quote = 0
			} else {
				current.WriteByte(c)
			}
			inArg = true
			continue
		}

		switch c {
		case '\'', '"':
			quote = c
			inArg = true
		case ' ', '\t', '\n', '\r':
			if inArg {
				flush()
			}
		default:
			current.WriteByte(c)
			inArg = true
		}
	}

	if escaped {
		current.WriteByte('\\')
		inArg = true
	}

	if quote != 0 {
		return nil, errors.New("unterminated quote in command")
	}

	if inArg {
		flush()
	}

	if len(args) > 512 {
		return nil, errors.New("command has too many arguments")
	}

	return args, nil
}

func stringArgs(values []string) []any {
	out := make([]any, len(values))
	for i, value := range values {
		out[i] = value
	}
	return out
}
