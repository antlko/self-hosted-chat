package push

import (
	"crypto/ecdh"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"self-hosted-chat/internal/store"
)

// Guard authenticates a request and passes the principal (api.Server.guard).
type Guard func(fn func(http.ResponseWriter, *http.Request, store.Principal)) http.Handler

// Mount registers the push routes. Every route acts on the caller's own device only.
func (s *Service) Mount(mux *http.ServeMux, guard Guard) {
	mux.Handle("GET /api/push/key", guard(func(w http.ResponseWriter, _ *http.Request, _ store.Principal) {
		writeJSON(w, http.StatusOK, map[string]string{"key": s.PublicKey()})
	}))
	mux.Handle("GET /api/push", guard(func(w http.ResponseWriter, r *http.Request, p store.Principal) {
		ok, err := s.Has(r.Context(), p.DeviceID)
		if err != nil {
			slog.Error("push has", "err", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"subscribed": ok})
	}))
	mux.Handle("PUT /api/push", guard(s.put))
	mux.Handle("DELETE /api/push", guard(func(w http.ResponseWriter, r *http.Request, p store.Principal) {
		if err := s.Delete(r.Context(), p.DeviceID); err != nil {
			slog.Error("push delete", "err", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// decodeB64 accepts base64url or standard base64, padded or not (browsers emit unpadded base64url).
func decodeB64(s string) ([]byte, error) {
	s = strings.TrimRight(strings.NewReplacer("+", "-", "/", "_").Replace(s), "=")
	return base64.RawURLEncoding.DecodeString(s)
}

func (s *Service) put(w http.ResponseWriter, r *http.Request, p store.Principal) {
	var in struct {
		Endpoint string `json:"endpoint"`
		Keys     struct {
			P256dh string `json:"p256dh"`
			Auth   string `json:"auth"`
		} `json:"keys"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad_request"})
		return
	}
	p256dh, err1 := decodeB64(in.Keys.P256dh)
	auth, err2 := decodeB64(in.Keys.Auth)
	if err1 != nil || err2 != nil || len(auth) != 16 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad_keys"})
		return
	}
	if _, err := ecdh.P256().NewPublicKey(p256dh); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad_keys"})
		return
	}
	if err := ValidateEndpoint(r.Context(), in.Endpoint, s.o.AllowPrivateTargets, s.o.Resolver); err != nil {
		code := "bad_endpoint"
		if !errors.Is(err, ErrBlockedTarget) {
			code = "internal"
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": code})
		return
	}
	if err := s.Put(r.Context(), p.UserID, p.DeviceID, in.Endpoint, p256dh, auth); err != nil {
		slog.Error("push put", "err", err) // err never carries the endpoint or keys (pgx errors name constraints only)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
