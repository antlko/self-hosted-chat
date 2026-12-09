// Package webui serves the embedded single-page app.
package webui

import (
	"bytes"
	"embed"
	"encoding/json"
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
	// cacheNever is for the files that decide whether a client updates: the service worker script and the build id probe. no-store
	// (not just no-cache) so that no shared cache between the server and the phone (Cloudflare) may keep a copy at all.
	cacheNever = "no-store"
)

// Handler serves files from fsys with SPA fallback to index.html.
//   - /assets/* : immutable, 1 year; missing file is a real 404.
//   - sw.js and version.json: no-store (a stale copy in a cache would freeze every client on an old build).
//   - everything else (index.html, manifest, ...): no-cache.
//   - /api/* and /ws never fall back to index.html.
//   - precompressed name.br / name.gz are served when the client accepts them.
func Handler(fsys fs.FS) http.Handler { return NewHandler(fsys, Options{}) }

// Options of the web UI handler.
type Options struct {
	// ForceUpdate (FORCE_UPDATE=on): /sw.js is served with ForceMarker prepended. The new worker then tells open pages that a new
	// build took over (docs/decisions/ADR-010-force-update.md). The marker changes the bytes of sw.js, so flipping the flag is
	// itself seen by every browser as a new worker version.
	ForceUpdate bool
}

// ForceMarker is prepended to sw.js when FORCE_UPDATE is on (one line, read by web-ui/src/sw/sw.ts).
const ForceMarker = "self.__FORCE_UPDATE__=true;\n"

// NewHandler is Handler with options.
func NewHandler(fsys fs.FS, o Options) http.Handler {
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
		} else if p == "sw.js" || p == "version.json" {
			w.Header().Set("Cache-Control", cacheNever)
		} else {
			w.Header().Set("Cache-Control", cacheNone)
		}
		prefix := ""
		if o.ForceUpdate && p == "sw.js" {
			prefix = ForceMarker
		}
		serve(w, r, fsys, p, prefix)
	})
}

func exists(fsys fs.FS, name string) bool {
	st, err := fs.Stat(fsys, name)
	return err == nil && !st.IsDir()
}

func serve(w http.ResponseWriter, r *http.Request, fsys fs.FS, name, prefix string) {
	w.Header().Add("Vary", "Accept-Encoding")
	ae := r.Header.Get("Accept-Encoding")
	file, enc := name, ""
	switch {
	case prefix != "": // the marker is part of the bytes: always the plain file, never a precompressed copy of the unmarked one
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
	if prefix != "" {
		body, err := io.ReadAll(f)
		if err != nil {
			http.Error(w, "internal error", http.StatusInternalServerError)
			return
		}
		http.ServeContent(w, r, name, st.ModTime(), bytes.NewReader(append([]byte(prefix), body...)))
		return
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

// BuildID returns the "build" field of version.json (written by the web build), or "" when it is missing or malformed (dev builds).
func BuildID(fsys fs.FS) string {
	b, err := fs.ReadFile(fsys, "version.json")
	if err != nil {
		return ""
	}
	var v struct {
		Build string `json:"build"`
	}
	if json.Unmarshal(b, &v) != nil || len(v.Build) > 64 {
		return ""
	}
	return v.Build
}
