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

func encFS() fstest.MapFS {
	fsys := testFS()
	fsys["assets/app-abc123.js.br"] = &fstest.MapFile{Data: []byte("BR")}
	fsys["index.html.gz"] = &fstest.MapFile{Data: []byte("IGZ")}
	fsys["index.html.br"] = &fstest.MapFile{Data: []byte("IBR")}
	return fsys
}

func TestEncodingSelection(t *testing.T) {
	h := Handler(encFS())
	cases := []struct{ ae, enc, body string }{
		{"", "", "console.log(1)"},
		{"identity", "", "console.log(1)"},
		{"gzip", "gzip", "GZ"},
		{"br", "br", "BR"},
		{"gzip, deflate, br", "br", "BR"},
		{"gzip;q=1.0, br;q=0.5", "gzip", "GZ"},
		{"br;q=0, gzip", "gzip", "GZ"},
		{"gzip;q=0, br;q=0", "", "console.log(1)"},
		{"*", "br", "BR"},
		{"*;q=0.1, gzip", "gzip", "GZ"},
		{"BR", "br", "BR"},
		{"gzip;q=abc", "", "console.log(1)"},
	}
	for _, c := range cases {
		rec := get(h, "GET", "/assets/app-abc123.js", map[string]string{"Accept-Encoding": c.ae})
		if rec.Header().Get("Content-Encoding") != c.enc || rec.Body.String() != c.body {
			t.Errorf("AE %q: enc=%q body=%q want %q %q", c.ae, rec.Header().Get("Content-Encoding"), rec.Body.String(), c.enc, c.body)
		}
		if rec.Header().Get("Vary") != "Accept-Encoding" {
			t.Errorf("AE %q: Vary %q", c.ae, rec.Header().Get("Vary"))
		}
		if !strings.Contains(rec.Header().Get("Content-Type"), "javascript") {
			t.Errorf("AE %q: type %q", c.ae, rec.Header().Get("Content-Type"))
		}
		if rec.Header().Get("Content-Length") != strconv.Itoa(rec.Body.Len()) {
			t.Errorf("AE %q: length %q vs %d", c.ae, rec.Header().Get("Content-Length"), rec.Body.Len())
		}
	}
	head := get(h, "HEAD", "/assets/app-abc123.js", map[string]string{"Accept-Encoding": "br"})
	if head.Body.Len() != 0 || head.Header().Get("Content-Encoding") != "br" || head.Header().Get("Content-Length") != "2" {
		t.Fatalf("HEAD: %v", head.Header())
	}
}

func TestETagConditional(t *testing.T) {
	h := Handler(encFS())
	plain := get(h, "GET", "/", nil)
	br := get(h, "GET", "/", map[string]string{"Accept-Encoding": "br"})
	gz := get(h, "GET", "/", map[string]string{"Accept-Encoding": "gzip"})
	tags := map[string]bool{}
	for _, r := range []*httptest.ResponseRecorder{plain, br, gz} {
		tag := r.Header().Get("ETag")
		if !strings.HasPrefix(tag, `"`) || len(tag) < 10 {
			t.Fatalf("etag %q", tag)
		}
		tags[tag] = true
	}
	if len(tags) != 3 {
		t.Fatalf("etags must differ per encoding: %v", tags)
	}
	if get(h, "GET", "/", nil).Header().Get("ETag") != plain.Header().Get("ETag") {
		t.Fatal("etag not stable")
	}
	if get(h, "GET", "/chats/1", nil).Header().Get("ETag") != plain.Header().Get("ETag") {
		t.Fatal("SPA route must carry the index etag")
	}
	for _, m := range []string{"GET", "HEAD"} {
		rec := get(h, m, "/", map[string]string{"If-None-Match": br.Header().Get("ETag"), "Accept-Encoding": "br"})
		if rec.Code != 304 || rec.Body.Len() != 0 || rec.Header().Get("Cache-Control") != "no-cache" || rec.Header().Get("ETag") == "" {
			t.Fatalf("%s: %d %v", m, rec.Code, rec.Header())
		}
	}
	if rec := get(h, "GET", "/", map[string]string{"If-None-Match": `"other"`}); rec.Code != 200 {
		t.Fatalf("mismatch: %d", rec.Code)
	}
	// the br validator must not validate the plain representation
	if rec := get(h, "GET", "/", map[string]string{"If-None-Match": br.Header().Get("ETag")}); rec.Code != 200 {
		t.Fatalf("cross-encoding: %d", rec.Code)
	}
	// never for the files that decide updates, nor for hashed assets
	fsys := encFS()
	fsys["sw.js.br"] = &fstest.MapFile{Data: []byte("SWBR")}
	h = NewHandler(fsys, Options{ForceUpdate: true})
	for _, p := range []string{"/sw.js", "/version.json", "/assets/app-abc123.js"} {
		rec := get(h, "GET", p, map[string]string{"If-None-Match": `"x"`, "Accept-Encoding": "br"})
		if rec.Header().Get("ETag") != "" || rec.Code != 200 {
			t.Fatalf("%s: %d etag=%q", p, rec.Code, rec.Header().Get("ETag"))
		}
	}
	if get(h, "GET", "/sw.js", map[string]string{"Accept-Encoding": "br"}).Body.String() != ForceMarker+"//sw" {
		t.Fatal("force-update sw.js must skip precompressed copy")
	}
	if rec := get(Handler(fsys), "GET", "/sw.js", nil); rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("sw.js must stay no-store")
	}
}
