// Package server wires HTTP routing, health checks and security headers.
package server

import (
	"context"
	"io/fs"
	"net/http"
	"time"

	"self-hosted-chat/internal/metrics"
	"self-hosted-chat/internal/webui"
)

// CSP is the Content-Security-Policy from docs/ARCHITECTURE.md section 5.
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; " +
	"img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; " +
	"frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; " +
	"require-trusted-types-for 'script'"

// Pinger reports database liveness.
type Pinger interface {
	Ping(ctx context.Context) error
}

// New builds the root handler. ui is the SPA filesystem (embedded dist in production).
// mounts register additional routes (API, WebSocket) on the mux before the SPA catch-all.
func New(db Pinger, ui fs.FS, mounts ...func(*http.ServeMux)) http.Handler {
	return NewWith(db, ui, webui.Options{}, mounts...)
}

// NewWith is New with web UI options (FORCE_UPDATE).
func NewWith(db Pinger, ui fs.FS, o webui.Options, mounts ...func(*http.ServeMux)) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		w.Header().Set("Cache-Control", "no-store")
		if db != nil {
			if err := db.Ping(ctx); err != nil {
				http.Error(w, "db unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("ok\n"))
	})
	for _, m := range mounts {
		m(mux)
	}
	mux.Handle("/", webui.NewHandler(ui, o))
	return SecurityHeaders(metrics.HTTP(mux))
}

// SecurityHeaders sets the baseline response headers on every response.
func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", CSP)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()")
		h.Set("Strict-Transport-Security", "max-age=31536000")
		next.ServeHTTP(w, r)
	})
}
