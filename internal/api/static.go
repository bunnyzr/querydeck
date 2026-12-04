package api

import (
	"bytes"
	"compress/gzip"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"

	"github.com/bunnyzr/querydeck/web"
)

func (s *Server) staticHandler() http.Handler {
	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "QueryDeck UI assets are unavailable.", http.StatusInternalServerError)
		})
	}

	index, indexErr := fs.ReadFile(dist, "index.html")

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "Method not allowed.", http.StatusMethodNotAllowed)
			return
		}

		if indexErr != nil {
			writeUnbuiltPage(w)
			return
		}

		requestPath := r.URL.Path
		if requestPath == "" {
			requestPath = "/"
		}

		if requestPath != "/" {
			clean := strings.TrimPrefix(path.Clean(requestPath), "/")
			if clean != "" && !strings.HasPrefix(path.Base(clean), ".") {
				if info, err := fs.Stat(dist, clean); err == nil && !info.IsDir() {
					serveAsset(w, r, dist, clean)
					return
				}
			}

			if ext := path.Ext(requestPath); ext != "" && ext != ".html" {
				http.NotFound(w, r)
				return
			}
		}

		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == http.MethodHead {
			return
		}
		_, _ = w.Write(index)
	})
}

func serveAsset(w http.ResponseWriter, r *http.Request, dist fs.FS, name string) {
	content, err := fs.ReadFile(dist, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	contentType := assetContentType(name)

	w.Header().Set("Content-Type", contentType)
	if strings.HasPrefix(r.URL.Path, "/assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}

	// The embedded bundle is sent uncompressed otherwise; a shared cache must
	// key a compressed response on the request's Accept-Encoding.
	if compressibleAsset(contentType) {
		w.Header().Add("Vary", "Accept-Encoding")
	}

	if acceptsGzip(r) && compressibleAsset(contentType) {
		if compressed, err := gzippedAsset(dist, name); err == nil {
			content = compressed
			w.Header().Set("Content-Encoding", "gzip")
		}
	}

	w.Header().Set("Content-Length", strconv.Itoa(len(content)))
	if r.Method == http.MethodHead {
		return
	}

	_, _ = w.Write(content)
}

func compressibleAsset(contentType string) bool {
	switch {
	case strings.HasPrefix(contentType, "text/"):
		return true
	case contentType == "application/json; charset=utf-8",
		contentType == "image/svg+xml",
		contentType == "application/javascript; charset=utf-8":
		return true
	default:
		return false
	}
}

func acceptsGzip(r *http.Request) bool {
	for part := range strings.SplitSeq(r.Header.Get("Accept-Encoding"), ",") {
		encoding, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(encoding), "gzip") {
			continue
		}
		// Honour an explicit refusal such as "gzip;q=0".
		if q, ok := encodingQuality(params); ok && q <= 0 {
			return false
		}
		return true
	}
	return false
}

func encodingQuality(params string) (float64, bool) {
	for param := range strings.SplitSeq(params, ";") {
		key, value, ok := strings.Cut(strings.TrimSpace(param), "=")
		if !ok || !strings.EqualFold(strings.TrimSpace(key), "q") {
			continue
		}
		quality, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
		return quality, err == nil
	}
	return 0, false
}

type gzippedAssetEntry struct {
	once sync.Once
	body []byte
	err  error
}

var gzippedAssets sync.Map // asset name -> *gzippedAssetEntry

// gzippedAsset compresses an immutable embedded file once and reuses the
// result for every response. Assets are content-hashed by the frontend build,
// so a name always maps to the same bytes.
func gzippedAsset(dist fs.FS, name string) ([]byte, error) {
	value, _ := gzippedAssets.LoadOrStore(name, &gzippedAssetEntry{})
	entry := value.(*gzippedAssetEntry)

	entry.once.Do(func() {
		content, err := fs.ReadFile(dist, name)
		if err != nil {
			entry.err = err
			return
		}

		var buffer bytes.Buffer
		writer, err := gzip.NewWriterLevel(&buffer, gzip.DefaultCompression)
		if err != nil {
			entry.err = err
			return
		}
		if _, err := writer.Write(content); err != nil {
			entry.err = err
			return
		}
		if err := writer.Close(); err != nil {
			entry.err = err
			return
		}
		entry.body = buffer.Bytes()
	})

	return entry.body, entry.err
}

func assetContentType(name string) string {
	switch path.Ext(name) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".woff2":
		return "font/woff2"
	case ".woff":
		return "font/woff"
	case ".png":
		return "image/png"
	case ".ico":
		return "image/x-icon"
	}

	if contentType := mime.TypeByExtension(path.Ext(name)); contentType != "" {
		return contentType
	}

	return "application/octet-stream"
}

func writeUnbuiltPage(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>QueryDeck</title>
<style>body{font:14px/1.6 ui-monospace,Menlo,monospace;background:#0c0e10;color:#e8eaed;max-width:720px;margin:12vh auto;padding:0 24px}code{color:#e6a756}</style>
</head>
<body>
<h1>QueryDeck</h1>
<p>The web UI has not been built into this binary.</p>
<p>Run <code>make build</code>, or use <code>make dev</code> during development.</p>
</body>
</html>`))
}
