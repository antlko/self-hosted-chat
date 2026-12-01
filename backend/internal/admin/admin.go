// Package admin serves /api/admin/*: user list, disable/enable, registration mode, registration invites.
package admin

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"net/http"
	"time"

	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/store"
)

// Deps are supplied by the api package (shared helpers keep the packages acyclic).
type Deps struct {
	Store               *store.Store
	Hub                 *hub.Hub
	RegistrationDefault string
	// Guard authenticates (cookie), applies the Origin check for state-changing methods and rate limits.
	Guard func(func(http.ResponseWriter, *http.Request, store.Principal)) http.Handler
	JSON  func(w http.ResponseWriter, status int, v any)
	Err   func(w http.ResponseWriter, status int, code string)
	Body  func(w http.ResponseWriter, r *http.Request, v any) bool
}

// Mount registers the admin routes.
func Mount(mux *http.ServeMux, d Deps) {
	adm := func(fn func(http.ResponseWriter, *http.Request, store.Principal)) http.Handler {
		return d.Guard(func(w http.ResponseWriter, r *http.Request, p store.Principal) {
			if p.Role != "admin" {
				d.Err(w, http.StatusForbidden, "forbidden")
				return
			}
			fn(w, r, p)
		})
	}
	mux.Handle("GET /api/admin/users", adm(func(w http.ResponseWriter, r *http.Request, _ store.Principal) {
		us, err := d.Store.ListUsers(r.Context())
		if err != nil {
			d.Err(w, http.StatusInternalServerError, "internal")
			return
		}
		d.JSON(w, http.StatusOK, map[string]any{"users": us})
	}))
	mux.Handle("PUT /api/admin/users/{id}", adm(func(w http.ResponseWriter, r *http.Request, p store.Principal) {
		id, ok := store.NormUUID(r.PathValue("id"))
		var body struct {
			Disabled bool `json:"disabled"`
		}
		if !ok || !d.Body(w, r, &body) {
			if !ok {
				d.Err(w, http.StatusBadRequest, "bad_request")
			}
			return
		}
		if id == p.UserID && body.Disabled {
			d.Err(w, http.StatusBadRequest, "cannot_disable_self")
			return
		}
		switch err := d.Store.SetDisabled(r.Context(), id, body.Disabled); {
		case errors.Is(err, store.ErrNotFound):
			d.Err(w, http.StatusNotFound, "not_found")
			return
		case errors.Is(err, store.ErrLastAdmin):
			d.Err(w, http.StatusBadRequest, "last_admin")
			return
		case errors.Is(err, store.ErrDeleted):
			d.Err(w, http.StatusConflict, "deleted")
			return
		case err != nil:
			d.Err(w, http.StatusInternalServerError, "internal")
			return
		}
		if body.Disabled {
			d.Hub.DropUser(id)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	// Restore link (operator-trusted fallback when a device is lost and no recovery code exists): returns a one-time token, valid 24 h,
	// that /api/restore/complete exchanges for a session on a fresh device. The restore KEEPS the user enabled with the same role,
	// so it can never remove the last enabled admin and needs no last-admin check. Restoring yourself is refused: you are logged in.
	mux.Handle("POST /api/admin/users/{id}/restore", adm(func(w http.ResponseWriter, r *http.Request, p store.Principal) {
		id, ok := store.NormUUID(r.PathValue("id"))
		if !ok {
			d.Err(w, http.StatusBadRequest, "bad_request")
			return
		}
		if id == p.UserID {
			d.Err(w, http.StatusBadRequest, "cannot_restore_self")
			return
		}
		raw := make([]byte, 32)
		_, _ = rand.Read(raw)
		exp, err := d.Store.CreateRestoreToken(r.Context(), p.UserID, id, store.TokenHash(raw), store.RestoreTokenTTL)
		switch {
		case errors.Is(err, store.ErrNotFound):
			d.Err(w, http.StatusNotFound, "not_found")
			return
		case errors.Is(err, store.ErrDisabled):
			d.Err(w, http.StatusConflict, "disabled")
			return
		case err != nil:
			d.Err(w, http.StatusInternalServerError, "internal")
			return
		}
		d.JSON(w, http.StatusOK, map[string]any{"token": base64.RawURLEncoding.EncodeToString(raw), "expiresAt": exp.UTC().Format(time.RFC3339)})
	}))
	mux.Handle("GET /api/admin/registration", adm(func(w http.ResponseWriter, r *http.Request, _ store.Principal) {
		d.JSON(w, http.StatusOK, map[string]string{"mode": d.Store.RegistrationMode(r.Context(), d.RegistrationDefault)})
	}))
	mux.Handle("PUT /api/admin/registration", adm(func(w http.ResponseWriter, r *http.Request, _ store.Principal) {
		var body struct {
			Mode string `json:"mode"`
		}
		if !d.Body(w, r, &body) {
			return
		}
		if body.Mode != "invite" && body.Mode != "open" && body.Mode != "closed" {
			d.Err(w, http.StatusBadRequest, "bad_request")
			return
		}
		if err := d.Store.SetSetting(r.Context(), store.SettingRegMode, []byte(body.Mode)); err != nil {
			d.Err(w, http.StatusInternalServerError, "internal")
			return
		}
		d.JSON(w, http.StatusOK, map[string]string{"mode": body.Mode})
	}))
	mux.Handle("POST /api/admin/invites", adm(func(w http.ResponseWriter, r *http.Request, p store.Principal) {
		var body struct {
			ID        string `json:"id"`
			ExpiresIn int64  `json:"expiresInSec"`
			MaxUses   int    `json:"maxUses"`
		}
		if !d.Body(w, r, &body) {
			return
		}
		id, err := base64.RawURLEncoding.DecodeString(body.ID)
		if err != nil || len(id) != 16 {
			d.Err(w, http.StatusBadRequest, "bad_request")
			return
		}
		if body.ExpiresIn <= 0 {
			body.ExpiresIn = 30 * 24 * 3600
		}
		if body.ExpiresIn > 30*24*3600 {
			body.ExpiresIn = 30 * 24 * 3600
		}
		if body.MaxUses <= 0 {
			body.MaxUses = 1
		}
		if body.MaxUses > 100 {
			body.MaxUses = 100
		}
		ttl := time.Duration(body.ExpiresIn) * time.Second
		switch err := d.Store.CreateRegistrationInvite(r.Context(), id, p.UserID, ttl, body.MaxUses); {
		case errors.Is(err, store.ErrConflict):
			d.Err(w, http.StatusConflict, "conflict")
			return
		case err != nil:
			d.Err(w, http.StatusInternalServerError, "internal")
			return
		}
		d.JSON(w, http.StatusCreated, map[string]any{"id": body.ID, "expiresAt": time.Now().Add(ttl), "maxUses": body.MaxUses})
	}))
}
