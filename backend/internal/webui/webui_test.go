package webui

import (
	"net/http"
	"net/http/httptest"
	"strconv"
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
		"version.json":            {Data: []byte(`{"build":"abc"}`)},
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
		{"sw no-store", "/sw.js", 200, "no-store", "//sw"},
		{"version probe no-store", "/version.json", 200, "no-store", `"build"`},
		{"version probe with nonce", "/version.json?n=x1", 200, "no-store", `"build"`},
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
	if sw.Code != 200 || sw.Header().Get("Cache-Control") != "no-store" || !strings.Contains(sw.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("sw.js: %d %v", sw.Code, sw.Header())
	}
}

func TestBuildID(t *testing.T) {
	if got := BuildID(testFS()); got != "abc" {
		t.Fatalf("BuildID = %q", got)
	}
	if got := BuildID(fstest.MapFS{}); got != "" {
		t.Fatalf("missing file: %q", got)
	}
	if got := BuildID(fstest.MapFS{"version.json": {Data: []byte("<html>")}}); got != "" {
		t.Fatalf("malformed: %q", got)
	}
}

func TestForceUpdateMarkerInServiceWorker(t *testing.T) {
	fsys := testFS()
	fsys["sw.js.gz"] = &fstest.MapFile{Data: []byte("GZ")}
	off := get(NewHandler(fsys, Options{}), "GET", "/sw.js", map[string]string{"Accept-Encoding": "gzip"})
	on := get(NewHandler(fsys, Options{ForceUpdate: true}), "GET", "/sw.js", map[string]string{"Accept-Encoding": "gzip"})
	if off.Body.String() != "GZ" && off.Body.String() != "//sw" {
		t.Fatalf("off: %q", off.Body.String())
	}
	if strings.Contains(off.Body.String(), "__FORCE_UPDATE__") {
		t.Fatal("marker with the flag off")
	}
	if on.Body.String() != ForceMarker+"//sw" || on.Header().Get("Content-Encoding") != "" {
		t.Fatalf("on: %q enc=%q", on.Body.String(), on.Header().Get("Content-Encoding"))
	}
	if on.Body.String() == off.Body.String() {
		t.Fatal("flag on and off must give different bytes")
	}
	// caching and the other files are unchanged by the flag
	if on.Header().Get("Cache-Control") != "no-store" || on.Header().Get("Content-Length") != strconv.Itoa(len(ForceMarker+"//sw")) {
		t.Fatalf("headers: %v", on.Header())
	}
	h := NewHandler(fsys, Options{ForceUpdate: true})
	for _, p := range []string{"/", "/version.json", "/assets/app-abc123.js"} {
		if strings.Contains(get(h, "GET", p, nil).Body.String(), "__FORCE_UPDATE__") {
			t.Fatalf("marker leaked into %s", p)
		}
	}
	if head := get(h, "HEAD", "/sw.js", nil); head.Code != 200 || head.Body.Len() != 0 {
		t.Fatalf("HEAD: %d %d", head.Code, head.Body.Len())
	}
}
