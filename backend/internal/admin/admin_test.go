package admin_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"self-hosted-chat/internal/admin"
	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/store/storetest"
)

// harness: Guard trusts the X-As header (a user id) and resolves the role from the DB.
func setup(t *testing.T) (*store.Store, *httptest.Server, *storetest.User, *storetest.User) {
	st := storetest.New(t)
	adm, usr := storetest.Register(t, st), storetest.Register(t, st)
	_, _ = st.Pool.Exec(context.Background(), `UPDATE users SET role='admin' WHERE id=$1`, adm.UserID)
	mux := http.NewServeMux()
	admin.Mount(mux, admin.Deps{
		Store: st, Hub: hub.New(), RegistrationDefault: "invite",
		Guard: func(fn func(http.ResponseWriter, *http.Request, store.Principal)) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				id := r.Header.Get("X-As")
				var role string
				if err := st.Pool.QueryRow(r.Context(), `SELECT role FROM users WHERE id=$1`, id).Scan(&role); err != nil {
					http.Error(w, "", http.StatusUnauthorized)
					return
				}
				fn(w, r, store.Principal{UserID: id, Role: role})
			})
		},
		JSON: func(w http.ResponseWriter, status int, v any) {
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(v)
		},
		Err: func(w http.ResponseWriter, status int, code string) {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(code))
		},
		Body: func(w http.ResponseWriter, r *http.Request, v any) bool {
			if json.NewDecoder(r.Body).Decode(v) != nil {
				w.WriteHeader(http.StatusBadRequest)
				return false
			}
			return true
		},
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return st, srv, adm, usr
}

func do(t *testing.T, srv *httptest.Server, as, method, path string, body any) (int, string) {
	j, _ := json.Marshal(body)
	req, _ := http.NewRequest(method, srv.URL+path, bytes.NewReader(j))
	req.Header.Set("X-As", as)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var b bytes.Buffer
	_, _ = b.ReadFrom(resp.Body)
	return resp.StatusCode, b.String()
}

func TestAdminEndpoints(t *testing.T) {
	st, srv, adm, usr := setup(t)
	// Non-admins are refused everywhere.
	for _, p := range [][2]string{{"GET", "/api/admin/users"}, {"GET", "/api/admin/registration"}, {"PUT", "/api/admin/registration"},
		{"POST", "/api/admin/invites"}, {"PUT", "/api/admin/users/" + adm.UserID}} {
		if c, _ := do(t, srv, usr.UserID, p[0], p[1], map[string]any{}); c != 403 {
			t.Fatalf("%v: %d", p, c)
		}
	}
	if c, body := do(t, srv, adm.UserID, "GET", "/api/admin/users", nil); c != 200 || !bytes.Contains([]byte(body), []byte(usr.UserID)) {
		t.Fatalf("%d %s", c, body)
	}
	// Registration mode round trip and validation.
	if c, b := do(t, srv, adm.UserID, "GET", "/api/admin/registration", nil); c != 200 || !bytes.Contains([]byte(b), []byte("invite")) {
		t.Fatalf("%d %s", c, b)
	}
	if c, _ := do(t, srv, adm.UserID, "PUT", "/api/admin/registration", map[string]any{"mode": "open"}); c != 200 {
		t.Fatal(c)
	}
	if st.RegistrationMode(context.Background(), "invite") != "open" {
		t.Fatal("mode not persisted")
	}
	if c, _ := do(t, srv, adm.UserID, "PUT", "/api/admin/registration", map[string]any{"mode": "nope"}); c != 400 {
		t.Fatal(c)
	}
	// Disable / enable; self-disable refused; unknown user 404; bad id 400.
	if c, _ := do(t, srv, adm.UserID, "PUT", "/api/admin/users/"+usr.UserID, map[string]any{"disabled": true}); c != 204 {
		t.Fatal(c)
	}
	if _, err := st.DeviceAuthInfo(context.Background(), usr.DeviceID); err != nil {
		t.Fatal(err)
	}
	if d, _ := st.DeviceAuthInfo(context.Background(), usr.DeviceID); !d.Disabled {
		t.Fatal("not disabled")
	}
	if c, _ := do(t, srv, adm.UserID, "PUT", "/api/admin/users/"+usr.UserID, map[string]any{"disabled": false}); c != 204 {
		t.Fatal(c)
	}
	if c, _ := do(t, srv, adm.UserID, "PUT", "/api/admin/users/"+adm.UserID, map[string]any{"disabled": true}); c != 400 {
		t.Fatal(c)
	}
	if c, _ := do(t, srv, adm.UserID, "PUT", "/api/admin/users/"+store.NewUUID(), map[string]any{"disabled": true}); c != 404 {
		t.Fatal(c)
	}
	if c, _ := do(t, srv, adm.UserID, "PUT", "/api/admin/users/not-a-uuid", map[string]any{"disabled": true}); c != 400 {
		t.Fatal(c)
	}
	// Registration invites: validation, clamping, duplicate id.
	raw := make([]byte, 16)
	_, _ = rand.Read(raw)
	id := base64.RawURLEncoding.EncodeToString(raw)
	if c, _ := do(t, srv, adm.UserID, "POST", "/api/admin/invites", map[string]any{"id": "short"}); c != 400 {
		t.Fatal(c)
	}
	if c, _ := do(t, srv, adm.UserID, "POST", "/api/admin/invites", map[string]any{"id": id, "maxUses": 1000, "expiresInSec": 99999999}); c != 201 {
		t.Fatal(c)
	}
	var max int
	_ = st.Pool.QueryRow(context.Background(), `SELECT max_uses FROM invites WHERE id=$1`, raw).Scan(&max)
	if max != 100 {
		t.Fatalf("max_uses=%d", max)
	}
	if c, _ := do(t, srv, adm.UserID, "POST", "/api/admin/invites", map[string]any{"id": id}); c != 409 {
		t.Fatal(c)
	}
}
