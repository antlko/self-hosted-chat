package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

type fakeDB struct{ err error }

func (f fakeDB) Ping(context.Context) error { return f.err }

var ui = fstest.MapFS{"index.html": {Data: []byte("shell")}}

func TestHealthz(t *testing.T) {
	for _, c := range []struct {
		err  error
		code int
	}{{nil, 200}, {errors.New("down"), 503}} {
		rec := httptest.NewRecorder()
		New(fakeDB{c.err}, ui).ServeHTTP(rec, httptest.NewRequest("GET", "/healthz", nil))
		if rec.Code != c.code {
			t.Fatalf("code %d want %d", rec.Code, c.code)
		}
	}
}

func TestSecurityHeadersEverywhere(t *testing.T) {
	h := New(fakeDB{}, ui)
	for _, target := range []string{"/", "/healthz", "/api/nope", "/some/spa/route"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", target, nil))
		hd := rec.Header()
		if hd.Get("Content-Security-Policy") != CSP {
			t.Errorf("%s: CSP missing", target)
		}
		for k, v := range map[string]string{
			"X-Content-Type-Options":     "nosniff",
			"Referrer-Policy":            "no-referrer",
			"Cross-Origin-Opener-Policy": "same-origin",
			"Permissions-Policy":         "camera=(self), microphone=(self), geolocation=()",
		} {
			if hd.Get(k) != v {
				t.Errorf("%s: %s=%q", target, k, hd.Get(k))
			}
		}
	}
	if !strings.Contains(CSP, "frame-ancestors 'none'") || !strings.Contains(CSP, "require-trusted-types-for 'script'") {
		t.Fatal("CSP incomplete")
	}
}

func TestSPAFallbackThroughServer(t *testing.T) {
	rec := httptest.NewRecorder()
	New(nil, ui).ServeHTTP(rec, httptest.NewRequest("GET", "/chat/1", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "shell" {
		t.Fatalf("%d %q", rec.Code, rec.Body.String())
	}
}
