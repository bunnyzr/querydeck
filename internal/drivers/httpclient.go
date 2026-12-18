package drivers

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	maxHTTPRequestBody  = 2 * 1024 * 1024
	maxHTTPResponseBody = 16 * 1024 * 1024
	maxDisplayJSON      = 4 * 1024 * 1024
	maxDisplayText      = 1024 * 1024
)

type consoleClient struct {
	spec   ConnSpec
	base   *url.URL
	client *http.Client
}

type consoleResponse struct {
	Status   int
	Header   http.Header
	Body     []byte
	Duration time.Duration
}

// transportError marks failures to reach the source or read its response, as
// opposed to validation errors in the request itself.
type transportError struct {
	err error
}

func (e *transportError) Error() string { return e.err.Error() }
func (e *transportError) Unwrap() error { return e.err }

func newConsoleClient(spec ConnSpec) *consoleClient {
	tlsConfig := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: optionBool(spec.Options, "tlsSkipVerify"), //nolint:gosec // explicit user opt-in
	}

	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSClientConfig:       tlsConfig,
		TLSHandshakeTimeout:   10 * time.Second,
		MaxIdleConns:          8,
		IdleConnTimeout:       90 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}

	return &consoleClient{
		spec: spec,
		base: baseURL(spec),
		client: &http.Client{
			Transport: transport,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func (c *consoleClient) close() {
	if transport, ok := c.client.Transport.(*http.Transport); ok {
		transport.CloseIdleConnections()
	}
}

func (c *consoleClient) request(ctx context.Context, method, rawPath string, body []byte) (*consoleResponse, error) {
	method = strings.ToUpper(strings.TrimSpace(method))
	if method == "" {
		method = http.MethodGet
	}

	switch method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodHead:
	default:
		return nil, fmt.Errorf("unsupported HTTP method %q", method)
	}

	if len(body) > maxHTTPRequestBody {
		return nil, fmt.Errorf("request body exceeds %d MB", maxHTTPRequestBody/(1024*1024))
	}

	target, err := c.resolvePath(rawPath)
	if err != nil {
		return nil, err
	}

	var reader io.Reader
	if len(body) > 0 {
		reader = bytes.NewReader(body)
	}

	req, err := http.NewRequestWithContext(ctx, method, target.String(), reader)
	if err != nil {
		return nil, err
	}

	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "QueryDeck")
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	c.applyAuth(req)

	started := time.Now()
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, &transportError{err: err}
	}
	defer func() { _ = resp.Body.Close() }()

	payload, err := io.ReadAll(io.LimitReader(resp.Body, maxHTTPResponseBody+1))
	if err != nil {
		return nil, &transportError{err: err}
	}

	if len(payload) > maxHTTPResponseBody {
		return nil, fmt.Errorf("response exceeds %d MB; narrow the request", maxHTTPResponseBody/(1024*1024))
	}

	return &consoleResponse{
		Status:   resp.StatusCode,
		Header:   resp.Header.Clone(),
		Body:     payload,
		Duration: time.Since(started),
	}, nil
}

func (c *consoleClient) resolvePath(rawPath string) (*url.URL, error) {
	rawPath = strings.TrimSpace(rawPath)
	if rawPath == "" {
		rawPath = "/"
	}

	if !strings.HasPrefix(rawPath, "/") || strings.HasPrefix(rawPath, "//") {
		return nil, fmt.Errorf("path must start with a single \"/\"")
	}

	if strings.ContainsAny(rawPath, "\r\n") {
		return nil, fmt.Errorf("path contains invalid characters")
	}

	parsed, err := url.Parse(rawPath)
	if err != nil {
		return nil, fmt.Errorf("invalid path: %w", err)
	}

	if parsed.IsAbs() || parsed.Host != "" {
		return nil, fmt.Errorf("path must be relative to the configured host")
	}

	target := *c.base
	target.Path = parsed.Path
	target.RawPath = parsed.RawPath
	target.RawQuery = parsed.RawQuery
	target.Fragment = ""
	return &target, nil
}

func (c *consoleClient) applyAuth(req *http.Request) {
	switch c.spec.Type {
	case SourceElasticsearch:
		if key := c.spec.Credentials.APIKey; key != "" {
			req.Header.Set("Authorization", "ApiKey "+key)
			return
		}
		if c.spec.Username != "" {
			req.SetBasicAuth(c.spec.Username, c.spec.Credentials.Password)
		}
	case SourceQdrant:
		if key := c.spec.Credentials.APIKey; key != "" {
			req.Header.Set("api-key", key)
		}
	case SourceMilvus:
		if token := c.spec.Credentials.Token; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
	case SourceWeaviate:
		if key := c.spec.Credentials.APIKey; key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
	}
}

// jsonRequest performs a request for schema introspection and returns decoded
// JSON. HTTP error statuses become errors with a readable message.
func (c *consoleClient) jsonRequest(ctx context.Context, method, path string, body any) (any, error) {
	var payload []byte
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		payload = encoded
	}

	resp, err := c.request(ctx, method, path, payload)
	if err != nil {
		return nil, err
	}

	if resp.Status >= 400 {
		return nil, responseError(resp)
	}

	if len(resp.Body) == 0 {
		return nil, nil
	}

	decoder := json.NewDecoder(bytes.NewReader(resp.Body))
	decoder.UseNumber()

	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, fmt.Errorf("invalid JSON response: %w", err)
	}

	return normalizeJSON(value), nil
}

func responseError(resp *consoleResponse) error {
	message := extractErrorMessage(resp.Body)
	if message == "" {
		message = truncateText(strings.TrimSpace(string(resp.Body)), 300)
	}

	statusText := http.StatusText(resp.Status)
	if statusText == "" {
		statusText = "response"
	}

	if message == "" {
		return fmt.Errorf("request failed: %d %s", resp.Status, statusText)
	}

	return fmt.Errorf("%d %s: %s", resp.Status, statusText, message)
}

func extractErrorMessage(body []byte) string {
	if len(body) == 0 {
		return ""
	}

	var value any
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return ""
	}

	return findErrorMessage(value, 0)
}

func findErrorMessage(value any, depth int) string {
	if depth > 6 {
		return ""
	}

	switch v := value.(type) {
	case string:
		return truncateText(v, 500)
	case map[string]any:
		for _, key := range []string{"message", "reason", "error", "detail", "status"} {
			nested, ok := v[key]
			if !ok {
				continue
			}

			switch nestedValue := nested.(type) {
			case string:
				if nestedValue != "" && nestedValue != "error" {
					return truncateText(nestedValue, 500)
				}
			default:
				if message := findErrorMessage(nested, depth+1); message != "" {
					return message
				}
			}
		}
	case []any:
		for _, item := range v {
			if message := findErrorMessage(item, depth+1); message != "" {
				return message
			}
		}
	}

	return ""
}

// httpDriver adapts a native HTTP API to the Driver interface. QueryDeck
// deliberately exposes the API surface of each HTTP-based source instead of
// inventing a lowest-common-denominator query language.
type httpDriver struct {
	spec       ConnSpec
	source     SourceType
	console    *consoleClient
	pingMethod string
	pingPath   string
	pingBody   any
	schemaFn   func(ctx context.Context, path []string) ([]SchemaNode, error)
}

func (d *httpDriver) Type() SourceType { return d.source }

func (d *httpDriver) Test(ctx context.Context) error {
	return d.ping(ctx)
}

func (d *httpDriver) Close() error {
	d.console.close()
	return nil
}

func (d *httpDriver) ping(ctx context.Context) error {
	var payload []byte
	if d.pingBody != nil {
		encoded, err := json.Marshal(d.pingBody)
		if err != nil {
			return err
		}
		payload = encoded
	}

	resp, err := d.console.request(ctx, d.pingMethod, d.pingPath, payload)
	if err != nil {
		return err
	}

	if resp.Status >= 400 {
		return responseError(resp)
	}

	return nil
}

func (d *httpDriver) Execute(ctx context.Context, req ExecuteRequest) (*ExecuteResponse, error) {
	if req.Kind != "http" {
		return nil, fmt.Errorf("this connection accepts an HTTP API request, not %q", req.Kind)
	}

	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = http.MethodGet
	}

	path := strings.TrimSpace(req.Path)
	if path == "" {
		path = "/"
	}

	body := []byte(req.Body)
	if len(body) > maxHTTPRequestBody {
		return &ExecuteResponse{Error: &ExecuteError{Message: "Request body exceeds 2 MB."}}, nil
	}

	started := time.Now()
	resp, err := d.console.request(ctx, method, path, body)
	if err != nil {
		var transportErr *transportError
		if ctx.Err() == nil && errors.As(err, &transportErr) {
			return nil, fmt.Errorf("request failed: %w", err)
		}
		return &ExecuteResponse{Error: &ExecuteError{Message: describeContextError(ctx, err)}}, nil
	}

	result := QueryResult{
		Statement:  truncateText(method+" "+path, 4000),
		Status:     resp.Status,
		Message:    fmt.Sprintf("%d %s", resp.Status, http.StatusText(resp.Status)),
		DurationMs: time.Since(started).Milliseconds(),
	}

	if len(resp.Body) == 0 {
		result.Kind = "text"
		result.Raw = ""
		return &ExecuteResponse{Results: []QueryResult{result}}, nil
	}

	isJSON := json.Valid(resp.Body)
	if isJSON && len(resp.Body) <= maxDisplayJSON {
		decoder := json.NewDecoder(bytes.NewReader(resp.Body))
		decoder.UseNumber()

		var value any
		if err := decoder.Decode(&value); err == nil {
			result.Kind = "json"
			result.Raw = normalizeJSON(value)
			return &ExecuteResponse{Results: []QueryResult{result}}, nil
		}
	}

	result.Kind = "text"
	if len(resp.Body) > maxDisplayText {
		result.Raw = truncateText(string(resp.Body), maxDisplayText)
		result.Truncated = true
	} else {
		result.Raw = byteCell(resp.Body)
		// byteCell caps a text cell at 64 KB even when the response is smaller
		// than the raw display limit.
		result.Truncated = len(resp.Body) > maxCellBytes
	}

	return &ExecuteResponse{Results: []QueryResult{result}}, nil
}

func (d *httpDriver) Schema(ctx context.Context, path []string) ([]SchemaNode, error) {
	if d.schemaFn == nil {
		return nil, nil
	}
	return d.schemaFn(ctx, path)
}

// jsonObject is a convenience for schema parsing.
func jsonObject(value any) map[string]any {
	object, _ := value.(map[string]any)
	return object
}

func jsonArray(value any) []any {
	array, _ := value.([]any)
	return array
}

func jsonString(value any) string {
	text, _ := value.(string)
	return text
}

func jsonAt(value any, keys ...string) any {
	current := value
	for _, key := range keys {
		object, ok := current.(map[string]any)
		if !ok {
			return nil
		}
		current = object[key]
	}
	return current
}
