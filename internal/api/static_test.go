package api

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/bunnyzr/querydeck/web"
)

func TestStaticAssetsAreGzippedWhenAccepted(t *testing.T) {
	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		t.Fatal(err)
	}

	assets, err := fs.Glob(dist, "assets/*.js")
	if err != nil {
		t.Fatal(err)
	}
	if len(assets) == 0 {
		t.Skip("frontend build is not present")
	}

	name := assets[0]
	original, err := fs.ReadFile(dist, name)
	if err != nil {
		t.Fatal(err)
	}

	handler := (&Server{}).staticHandler()

	request := httptest.NewRequest(http.MethodGet, "/"+name, nil)
	request.Header.Set("Accept-Encoding", "br, gzip")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	if encoding := recorder.Header().Get("Content-Encoding"); encoding != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", encoding)
	}
	if vary := recorder.Header().Get("Vary"); vary != "Accept-Encoding" {
		t.Fatalf("Vary = %q, want Accept-Encoding", vary)
	}

	reader, err := gzip.NewReader(bytes.NewReader(recorder.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(decoded, original) {
		t.Fatal("gzip response does not match the embedded asset")
	}
}

func TestStaticAssetsStayPlainWithoutGzip(t *testing.T) {
	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		t.Fatal(err)
	}

	assets, err := fs.Glob(dist, "assets/*.css")
	if err != nil {
		t.Fatal(err)
	}
	if len(assets) == 0 {
		t.Skip("frontend build is not present")
	}

	name := assets[0]
	original, err := fs.ReadFile(dist, name)
	if err != nil {
		t.Fatal(err)
	}

	request := httptest.NewRequest(http.MethodGet, "/"+name, nil)
	recorder := httptest.NewRecorder()
	(&Server{}).staticHandler().ServeHTTP(recorder, request)

	if encoding := recorder.Header().Get("Content-Encoding"); encoding != "" {
		t.Fatalf("Content-Encoding = %q, want none", encoding)
	}
	if !bytes.Equal(recorder.Body.Bytes(), original) {
		t.Fatal("response body does not match the embedded asset")
	}
}

func TestAcceptsGzipHonoursRefusal(t *testing.T) {
	cases := map[string]bool{
		"":               false,
		"gzip":           true,
		"br, gzip;q=0.8": true,
		"gzip;q=0":       false,
		"gzip;q=0.0":     false,
		"br, deflate":    false,
		"GZIP":           true,
		"deflate, gzip":  true,
		"gzip ; q=0.5":   true,
	}
	for header, want := range cases {
		request := httptest.NewRequest(http.MethodGet, "/", nil)
		if header != "" {
			request.Header.Set("Accept-Encoding", header)
		}
		if got := acceptsGzip(request); got != want {
			t.Errorf("acceptsGzip(%q) = %v, want %v", header, got, want)
		}
	}
}
