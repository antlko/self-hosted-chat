// Package webui serves the embedded single-page app.
package webui

import (
	"embed"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
)

func init() {
	// Go has no built-in type for .webmanifest; browsers expect application/manifest+json.
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json")
}

//go:embed all:dist
var embedded embed.FS

// FS returns the embedded dist directory (may contain only .gitkeep in dev builds).
func FS() fs.FS {
	sub, err := fs.Sub(embedded, "dist")
	if err != nil {
		panic(err) // dist is embedded at compile time
	}
	return sub
}

const (
	cacheImmutable = "public, max-age=31536000, immutable"
	cacheNone      = "no-cache"
)

// Handler serves files from fsys with SPA fallback to index.html.
//   - /assets/* : immutable, 1 year; missing file is a real 404.
//   - everything else (index.html, sw.js, ...): no-cache.
//   - /api/* and /ws never fall back to index.html.
//   - precompressed name.br / name.gz are served when the client accepts them.
func Handler(fsys fs.FS) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		p := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if p == "" {
			p = "index.html"
		}
		if p == "api" || strings.HasPrefix(p, "api/") || p == "ws" || strings.HasPrefix(p, "ws/") {
			http.NotFound(w, r)
			return
		}
		isAsset := strings.HasPrefix(p, "assets/")
		if !exists(fsys, p) {
			if isAsset || path.Ext(p) != "" && p != "index.html" {
				http.NotFound(w, r)
				return
			}
			p = "index.html" // SPA route
			if !exists(fsys, p) {
				http.Error(w, "web UI not built", http.StatusServiceUnavailable)
				return
			}
		}
		if isAsset {
			w.Header().Set("Cache-Control", cacheImmutable)
		} else {
			w.Header().Set("Cache-Control", cacheNone)
		}
		serve(w, r, fsys, p)
	})
}

func exists(fsys fs.FS, name string) bool {
	st, err := fs.Stat(fsys, name)
	return err == nil && !st.IsDir()
}

func serve(w http.ResponseWriter, r *http.Request, fsys fs.FS, name string) {
	w.Header().Add("Vary", "Accept-Encoding")
	ae := r.Header.Get("Accept-Encoding")
	file, enc := name, ""
	switch {
	case strings.Contains(ae, "br") && exists(fsys, name+".br"):
		file, enc = name+".br", "br"
	case strings.Contains(ae, "gzip") && exists(fsys, name+".gz"):
		file, enc = name+".gz", "gzip"
	}
	f, err := fsys.Open(file)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	ct := mime.TypeByExtension(path.Ext(name))
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	if enc != "" {
		w.Header().Set("Content-Encoding", enc)
	}
	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, name, st.ModTime(), rs)
		return
	}
	w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, f)
	}
}
