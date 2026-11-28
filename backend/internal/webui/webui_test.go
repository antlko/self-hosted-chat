package webui

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func testFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html":              {Data: []byte("<html>shell</html>")},
		"assets/app-abc123.js":    {Data: []byte("console.log(1)")},
		"assets/app-abc123.js.gz": {Data: []byte("GZ")},
		"sw.js":                   {Data: []byte("//sw")},
	}
}

func get(h http.Handler, method, target string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestServing(t *testing.T) {
	h := Handler(testFS())
	cases := []struct {
		name, target string
		code         int
		cache        string
		body         string
	}{
		{"root", "/", 200, "no-cache", "shell"},
		{"spa route", "/chats/123", 200, "no-cache", "shell"},
		{"index direct", "/index.html", 200, "no-cache", "shell"},
		{"asset", "/assets/app-abc123.js", 200, cacheImmutable, "console.log"},
		{"missing asset", "/assets/nope.js", 404, "", ""},
		{"missing file with ext", "/nope.png", 404, "", ""},
		{"sw no-cache", "/sw.js", 200, "no-cache", "//sw"},
		{"api not spa", "/api/x", 404, "", ""},
		{"ws not spa", "/ws", 404, "", ""},
		{"traversal", "/../../etc/passwd", 200, "no-cache", "shell"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec := get(h, "GET", c.target, nil)
			if rec.Code != c.code {
				t.Fatalf("code %d want %d", rec.Code, c.code)
			}
			if c.cache != "" && rec.Header().Get("Cache-Control") != c.cache {
				t.Fatalf("cache %q want %q", rec.Header().Get("Cache-Control"), c.cache)
			}
			if !strings.Contains(rec.Body.String(), c.body) {
				t.Fatalf("body %q missing %q", rec.Body.String(), c.body)
			}
		})
	}
}

func TestPrecompressedAndMethods(t *testing.T) {
	h := Handler(testFS())
	rec := get(h, "GET", "/assets/app-abc123.js", map[string]string{"Accept-Encoding": "gzip"})
	if rec.Header().Get("Content-Encoding") != "gzip" || rec.Body.String() != "GZ" {
		t.Fatalf("gzip not served: %v %q", rec.Header(), rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("content type %q", rec.Header().Get("Content-Type"))
	}
	if rec := get(h, "POST", "/", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST code %d", rec.Code)
	}
}

func TestNotBuilt(t *testing.T) {
	rec := get(Handler(fstest.MapFS{".gitkeep": {}}), "GET", "/", nil)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("code %d", rec.Code)
	}
}

func TestEmbeddedFSOpens(t *testing.T) {
	if FS() == nil {
		t.Fatal("nil fs")
	}
}

func TestManifestAndServiceWorkerHeaders(t *testing.T) {
	fsys := testFS()
	fsys["manifest.webmanifest"] = &fstest.MapFile{Data: []byte("{}")}
	h := Handler(fsys)
	m := get(h, "GET", "/manifest.webmanifest", nil)
	if m.Code != 200 || m.Header().Get("Content-Type") != "application/manifest+json" || m.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("manifest: %d %v", m.Code, m.Header())
	}
	sw := get(h, "GET", "/sw.js", nil)
	if sw.Code != 200 || sw.Header().Get("Cache-Control") != "no-cache" || !strings.Contains(sw.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("sw.js: %d %v", sw.Code, sw.Header())
	}
}
