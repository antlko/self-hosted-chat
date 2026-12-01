package api

import (
	"context"
	"encoding/hex"
	"errors"
	"net/http"
	"time"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/continuity"
	"self-hosted-chat/internal/ratelimit"
	"self-hosted-chat/internal/store"
)

// Optional recovery code and admin restore (docs/PROTOCOL.md section 15, docs/BACKEND.md). The server never sees the recovery
// secret; it holds a locator HASH, public keys and an opaque blob. Nothing secret (locator, nonce, token, blob) is logged
// or echoed in an error.

// allow applies an optional limiter (nil = unlimited, used by tests).
func allow(l *ratelimit.Limiter, key string) bool { return l == nil || l.Allow(key) }

func (s *Server) putRecovery(w http.ResponseWriter, r *http.Request, p store.Principal) {
	if !allow(s.c.Limits.RecoveryMe, p.UserID) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		Locator store.B64 `json:"locator"`
		RKPub   store.B64 `json:"rkPub"`
		RKA     store.B64 `json:"rka"`
		RKASig  store.B64 `json:"rkaSig"`
		Blob    store.B64 `json:"blob"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.Locator) != 32 || len(body.RKPub) != continuity.PubLen || len(body.RKA) != continuity.RKALen ||
		len(body.RKASig) != continuity.SigLen || len(body.Blob) < 1 || len(body.Blob) > 512 || !continuity.ValidPub(body.RKPub) {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	created, err := s.c.Store.PutRecovery(r.Context(), p.UserID, p.DeviceID, store.RecoveryParams{
		LocatorHash: store.LocatorHash(body.Locator), RKPub: body.RKPub, RKA: body.RKA, RKASig: body.RKASig, Blob: body.Blob})
	switch {
	case errors.Is(err, store.ErrBadAttestation):
		writeErr(w, http.StatusBadRequest, "bad_attestation")
		return
	case errors.Is(err, store.ErrConflict):
		writeErr(w, http.StatusConflict, "conflict")
		return
	case errors.Is(err, store.ErrDeviceNotActive), errors.Is(err, store.ErrDisabled), errors.Is(err, store.ErrNotFound):
		writeErr(w, http.StatusUnauthorized, "unauthorized")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"exists": true, "createdAt": created.UTC().Format(time.RFC3339)})
}

func (s *Server) getRecovery(w http.ResponseWriter, r *http.Request, p store.Principal) {
	ok, created, err := s.c.Store.RecoveryInfo(r.Context(), p.UserID)
	if err != nil {
		s.internal(w, err)
		return
	}
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"exists": false})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"exists": true, "createdAt": created.UTC().Format(time.RFC3339)})
}

func (s *Server) deleteRecovery(w http.ResponseWriter, r *http.Request, p store.Principal) {
	if !allow(s.c.Limits.RecoveryMe, p.UserID) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	if err := s.c.Store.DeleteRecovery(r.Context(), p.UserID); err != nil {
		s.internal(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// recoveryNonceKey is what a recovery nonce is bound to: the hex locator hash (the login store binds device ids instead).
func recoveryNonceKey(locatorHash []byte) string { return "rec:" + hex.EncodeToString(locatorHash) }

// notFound is the one generic miss of the recovery endpoints: same status and bytes whatever the reason.
func notFound(w http.ResponseWriter) { writeErr(w, http.StatusNotFound, "not_found") }

// recoveryStart returns the sealed blob and a single-use challenge for a locator. A miss (unknown code, disabled or deleted
// user, malformed locator) is a generic 404. The locator is 128-bit random, so the limits (5/h per IP, 50/h in total) are hygiene.
func (s *Server) recoveryStart(w http.ResponseWriter, r *http.Request) {
	if !allow(s.c.Limits.RecoveryStart, s.ip(r)) || !allow(s.c.Limits.RecoveryGlobal, "all") {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		Locator store.B64 `json:"locator"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	// A malformed locator still does the same lookup (of the hash of whatever was sent) and the same generic miss.
	row, err := s.c.Store.RecoveryByLocator(r.Context(), store.LocatorHash(body.Locator))
	if errors.Is(err, store.ErrNotFound) || len(body.Locator) != 32 {
		notFound(w)
		return
	} else if err != nil {
		s.internal(w, err)
		return
	}
	n, ok := s.c.RecoveryNonces.Issue(recoveryNonceKey(store.LocatorHash(body.Locator)))
	if !ok {
		writeErr(w, http.StatusServiceUnavailable, "try_later")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"userId": row.UserID, "activeDeviceId": row.ActiveDeviceID, "blob": store.B64(row.Blob), "nonce": store.B64(n)})
}

// recoveryComplete verifies the proof of the recovery key and rebinds the account to the new device.
func (s *Server) recoveryComplete(w http.ResponseWriter, r *http.Request) {
	if !allow(s.c.Limits.RecoveryComplete, s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		Locator     store.B64 `json:"locator"`
		Nonce       store.B64 `json:"nonce"`
		Link        store.B64 `json:"link"`
		LinkSig     store.B64 `json:"linkSig"`
		RecoverySig store.B64 `json:"recoverySig"`
		DeviceID    string    `json:"deviceId"`
		IdentityPub store.B64 `json:"identityPub"`
		SPK         spkBody   `json:"spk"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	devID, devRaw, ok := uuidBytes(body.DeviceID)
	if !ok || len(body.Locator) != 32 || len(body.Nonce) != 32 || len(body.Link) != continuity.LinkLen || len(body.LinkSig) != continuity.SigLen ||
		len(body.RecoverySig) != continuity.SigLen {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	if _, ok := auth.ParseIdentityPub(body.IdentityPub); !ok {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	spk, ok := checkSPK(devRaw, body.IdentityPub, body.SPK)
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad_signature")
		return
	}
	lh := store.LocatorHash(body.Locator)
	// Single use, bound to this locator, 5 minutes, issued by recovery/start only. Consumed whatever happens next.
	if !s.c.RecoveryNonces.Consume(body.Nonce, recoveryNonceKey(lh)) {
		writeErr(w, http.StatusUnauthorized, "invalid_credentials")
		return
	}
	row, err := s.c.Store.RecoveryByLocator(r.Context(), lh)
	if errors.Is(err, store.ErrNotFound) {
		notFound(w)
		return
	} else if err != nil {
		s.internal(w, err)
		return
	}
	if !auth.VerifyP1363(row.RKPub, auth.RecoveryMessage(r.Header.Get("Origin"), body.Nonce), body.RecoverySig) {
		writeErr(w, http.StatusUnauthorized, "invalid_credentials")
		return
	}
	token, hash := auth.NewToken()
	pr, err := s.c.Store.RecoverDevice(r.Context(), lh, row.RKPub, store.RebindParams{NewDeviceID: devID, NewIdentityPub: body.IdentityPub, SPK: spk,
		Link: body.Link, Sig: body.LinkSig, SessionHash: hash})
	switch {
	case errors.Is(err, store.ErrNotFound), errors.Is(err, store.ErrDisabled), errors.Is(err, store.ErrDeleted):
		notFound(w)
		return
	case errors.Is(err, store.ErrLinkSignature):
		writeErr(w, http.StatusUnauthorized, "invalid_credentials")
		return
	case errors.Is(err, store.ErrLinkMismatch), errors.Is(err, store.ErrLinkTime):
		writeErr(w, http.StatusBadRequest, "bad_link")
		return
	case errors.Is(err, store.ErrBadSPK):
		writeErr(w, http.StatusBadRequest, "bad_signature")
		return
	case errors.Is(err, store.ErrDeviceNotActive), errors.Is(err, store.ErrConflict):
		writeErr(w, http.StatusConflict, "conflict")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	s.finishRebind(w, r.Context(), token, pr)
}

// finishRebind sets the new device's session cookie (exactly as register does) and tells the co-members.
func (s *Server) finishRebind(w http.ResponseWriter, ctx context.Context, token string, pr store.Principal) {
	s.c.Auth.SetCookie(w, token)
	s.ws.NotifyDeviceChanged(context.WithoutCancel(ctx), pr.UserID)
	writeJSON(w, http.StatusOK, map[string]string{"userId": pr.UserID, "deviceId": pr.DeviceID, "role": pr.Role})
}

// restoreComplete consumes an admin restore token (from the /r#token link) and rebinds the account to the new device with no
// continuity link: peers get the ordinary blocking key-change warning.
func (s *Server) restoreComplete(w http.ResponseWriter, r *http.Request) {
	if !allow(s.c.Limits.Restore, s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		Token       string    `json:"token"`
		DeviceID    string    `json:"deviceId"`
		IdentityPub store.B64 `json:"identityPub"`
		SPK         spkBody   `json:"spk"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	raw, err := b64.DecodeString(body.Token)
	devID, devRaw, ok := uuidBytes(body.DeviceID)
	if err != nil || len(raw) != 32 || !ok {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	if _, ok := auth.ParseIdentityPub(body.IdentityPub); !ok {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	spk, ok := checkSPK(devRaw, body.IdentityPub, body.SPK)
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad_signature")
		return
	}
	token, hash := auth.NewToken()
	pr, err := s.c.Store.RestoreDevice(r.Context(), store.RestoreParams{TokenHash: store.TokenHash(raw), NewDeviceID: devID,
		NewIdentityPub: body.IdentityPub, SPK: spk, SessionHash: hash})
	switch {
	case errors.Is(err, store.ErrNotFound), errors.Is(err, store.ErrDisabled), errors.Is(err, store.ErrDeleted):
		notFound(w)
		return
	case errors.Is(err, store.ErrBadSPK), errors.Is(err, store.ErrLinkMismatch):
		writeErr(w, http.StatusBadRequest, "bad_signature")
		return
	case errors.Is(err, store.ErrConflict):
		writeErr(w, http.StatusConflict, "conflict")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	s.finishRebind(w, r.Context(), token, pr)
}
