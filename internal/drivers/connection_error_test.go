package drivers

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/mongo"
)

func TestHTTPDriverExecuteTransportFailureIsTopLevel(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	_ = listener.Close()

	spec := ConnSpec{Type: SourceElasticsearch, Host: "127.0.0.1", Port: port}
	driver := &httpDriver{
		spec:    spec,
		source:  SourceElasticsearch,
		console: newConsoleClient(spec),
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	response, err := driver.Execute(ctx, ExecuteRequest{Kind: "http", Method: "GET", Path: "/"})
	if err == nil || response != nil {
		t.Fatalf("expected a top-level connection error, got response=%+v err=%v", response, err)
	}
	if !strings.Contains(err.Error(), "request failed") {
		t.Fatalf("unexpected transport error: %v", err)
	}
}

func TestHTTPDriverExecuteValidationStaysInEnvelope(t *testing.T) {
	spec := ConnSpec{Type: SourceElasticsearch, Host: "127.0.0.1", Port: 1}
	driver := &httpDriver{
		spec:    spec,
		source:  SourceElasticsearch,
		console: newConsoleClient(spec),
	}

	response, err := driver.Execute(context.Background(), ExecuteRequest{
		Kind:   "http",
		Method: "GET",
		Path:   "//example.com/escape",
	})
	if err != nil {
		t.Fatalf("expected validation error in the response envelope, got %v", err)
	}
	if response == nil || response.Error == nil {
		t.Fatalf("expected a response error, got %+v", response)
	}
}

func TestHTTPDriverExecuteCancellationStaysInEnvelope(t *testing.T) {
	spec := ConnSpec{Type: SourceElasticsearch, Host: "127.0.0.1", Port: 1}
	driver := &httpDriver{
		spec:    spec,
		source:  SourceElasticsearch,
		console: newConsoleClient(spec),
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	response, err := driver.Execute(ctx, ExecuteRequest{Kind: "http", Method: "GET", Path: "/"})
	if err != nil {
		t.Fatalf("expected cancellation in the response envelope, got %v", err)
	}
	if response == nil || response.Error == nil || response.Error.Message != "Query canceled." {
		t.Fatalf("unexpected cancellation response: %+v", response)
	}
}

func TestMongoExecuteErrorClassification(t *testing.T) {
	response, err := mongoExecuteError(context.Background(), mongo.CommandError{
		Code:    13,
		Message: "not authorized",
	})
	if err != nil || response == nil || response.Error == nil {
		t.Fatalf("expected server command error in envelope, got response=%+v err=%v", response, err)
	}

	networkErr := mongo.CommandError{
		Message: "connection reset",
		Labels:  []string{"NetworkError"},
		Wrapped: errors.New("read tcp: connection reset by peer"),
	}
	response, err = mongoExecuteError(context.Background(), networkErr)
	if err == nil || response != nil {
		t.Fatalf("expected wrapped network error at top level, got response=%+v err=%v", response, err)
	}

	response, err = mongoExecuteError(context.Background(), errors.New("server selection failed"))
	if err == nil || response != nil {
		t.Fatalf("expected top-level transport error, got response=%+v err=%v", response, err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	response, err = mongoExecuteError(ctx, context.Canceled)
	if err != nil || response == nil || response.Error == nil || response.Error.Message != "Query canceled." {
		t.Fatalf("unexpected cancellation response: %+v err=%v", response, err)
	}
}
