package auth

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"self-hosted-chat/internal/store"
)

// CookieName is the session cookie.
const CookieName = "sid"

// Service authenticates requests via the session cookie.
type Service struct {
	Store          *store.Store
	InsecureCookie bool     // dev override: drop the Secure flag (plain-HTTP localhost)
	ExtraOrigins   []string // additional allowed Origins (scheme://host[:port])
}

// SetCookie writes the sliding 90-day session cookie. Secure is always set (also behind a TLS proxy) unless
// the dev override is on.
func (s *Service) SetCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name: CookieName, Value: token, Path: "/", HttpOnly: true, Secure: !s.InsecureCookie,
		SameSite: http.SameSiteStrictMode, MaxAge: store.SessionTTLDays * 24 * 3600,
		Expires: time.Now().Add(store.SessionTTLDays * 24 * time.Hour),
	})
}

// ClearCookie expires the cookie.
func (s *Service) ClearCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: CookieName, Value: "", Path: "/", HttpOnly: true, Secure: !s.InsecureCookie, SameSite: http.SameSiteStrictMode, MaxAge: -1})
}

// ErrUnauthorized means no valid session.
var ErrUnauthorized = errors.New("unauthorized")

// Authenticate resolves the session cookie to a principal, refreshing the cookie when the expiry slid.
func (s *Service) Authenticate(ctx context.Context, w http.ResponseWriter, r *http.Request) (store.Principal, error) {
	c, err := r.Cookie(CookieName)
	if err != nil {
		return store.Principal{}, ErrUnauthorized
	}
	h, ok := HashTokenString(c.Value)
	if !ok {
		return store.Principal{}, ErrUnauthorized
	}
	p, bumped, err := s.Store.LookupSession(ctx, h)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) || errors.Is(err, store.ErrDisabled) {
			return p, ErrUnauthorized
		}
		return p, err
	}
	if bumped && w != nil {
		s.SetCookie(w, c.Value)
	}
	return p, nil
}

// TokenHash returns the session token hash carried by the request cookie (what Authenticate looked up).
func (s *Service) TokenHash(r *http.Request) ([]byte, bool) {
	c, err := r.Cookie(CookieName)
	if err != nil {
		return nil, false
	}
	return HashTokenString(c.Value)
}

// Recheck re-validates a session by token hash (exists, unexpired, user enabled). It returns ErrUnauthorized when the
// session is gone or the account is disabled, any other error for infrastructure failures.
func (s *Service) Recheck(ctx context.Context, hash []byte) error {
	if _, _, err := s.Store.LookupSession(ctx, hash); err != nil {
		if errors.Is(err, store.ErrNotFound) || errors.Is(err, store.ErrDisabled) {
			return ErrUnauthorized
		}
		return err
	}
	return nil
}

// OriginAllowed enforces the Origin check: the header must be present and either match the request Host
// (scheme is ignored because TLS terminates at the proxy) or be in ExtraOrigins.
func (s *Service) OriginAllowed(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" || o == "null" {
		return false
	}
	for _, e := range s.ExtraOrigins {
		if strings.EqualFold(e, o) {
			return true
		}
	}
	u, err := url.Parse(o)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}
