package api

import (
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"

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

	if r.Method == http.MethodHead {
		w.Header().Set("Content-Length", itoa(len(content)))
		return
	}

	_, _ = w.Write(content)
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

func itoa(value int) string {
	if value == 0 {
		return "0"
	}

	var buf [20]byte
	index := len(buf)
	for value > 0 {
		index--
		buf[index] = byte('0' + value%10)
		value /= 10
	}
	return string(buf[index:])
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
