package api

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"strings"
	"time"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/continuity"
	"self-hosted-chat/internal/store"
)

// QR device move rendezvous (docs/PROTOCOL.md section 16, docs/BACKEND.md). The server relays opaque ciphertext and public keys
// between the old (logged-in) and the new device. It never logs or echoes a rid, token, answer or package.

// Commit body: the package may be 8 MiB; as base64 that is ceil(8 MiB * 4/3) characters, plus room for the other fields.
const (
	moveCommitMaxBody = (store.MaxMovePackage+2)/3*4 + 4096
)

// moveBodyReadTimeout is the read deadline of the commit body (long: up to ~11 MB on a mobile uplink; still bounded).
var moveBodyReadTimeout = 90 * time.Second

func movePathRID(r *http.Request) ([]byte, bool) {
	rid, err := b64.DecodeString(r.PathValue("rid"))
	return rid, err == nil && len(rid) == 16
}

// moveToken parses `Authorization: Move <b64url token>`; present reports whether the header uses the Move scheme at all.
func moveToken(r *http.Request) (token []byte, present, ok bool) {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Move ") {
		return nil, false, false
	}
	t, err := b64.DecodeString(strings.TrimPrefix(h, "Move "))
	return t, true, err == nil && len(t) == 32
}

// moveMiss is the generic answer to a caller who is not a party. Only these failures are charged to the per-IP probe limiter
// (generous: 120/min), so a shared IP of legitimate parties is never throttled by its successful polls, while scanning random
// rids from one address is. Nothing per rid is touched here, so unauthenticated traffic cannot grow any per-rid state.
func (s *Server) moveMiss(w http.ResponseWriter, r *http.Request) {
	if !allow(s.c.Limits.MoveProbe, s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	notFound(w)
}

var moveDummyHash = make([]byte, 32)

// moveParty authenticates the caller of a rendezvous call against the live session: the NEW side by the Move token, or (when
// allowOld) the OLD side by its normal session cookie, which must be the bound user and device. Anything else is the one generic
// 404, already written when ok is false.
func (s *Server) moveParty(w http.ResponseWriter, r *http.Request, rid []byte, allowOld bool) (row store.MoveRow, newSide bool, ok bool) {
	tok, present, tokOK := moveToken(r)
	if present {
		row, err := s.c.Store.GetMove(r.Context(), rid)
		hash := row.TokenHash
		if err != nil || len(hash) != 32 {
			hash = moveDummyHash
		}
		eq := subtle.ConstantTimeCompare(store.TokenHash(tok), hash) == 1
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			s.internal(w, err)
			return row, false, false
		}
		if err != nil || !tokOK || !eq {
			s.moveMiss(w, r)
			return row, false, false
		}
		return row, true, true
	}
	if !allowOld {
		s.moveMiss(w, r)
		return row, false, false
	}
	p, err := s.c.Auth.Authenticate(r.Context(), w, r)
	if err != nil {
		if !errors.Is(err, auth.ErrUnauthorized) {
			s.internal(w, err)
			return row, false, false
		}
		s.moveMiss(w, r)
		return row, false, false
	}
	if !allow(s.c.Limits.API, p.DeviceID) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return row, false, false
	}
	row, err = s.c.Store.GetMove(r.Context(), rid)
	if errors.Is(err, store.ErrNotFound) || (err == nil && (!strings.EqualFold(row.UserID, p.UserID) || !strings.EqualFold(row.DeviceID, p.DeviceID))) {
		s.moveMiss(w, r)
		return row, false, false
	}
	if err != nil {
		s.internal(w, err)
		return row, false, false
	}
	return row, false, true
}

// moveCreate: POST /api/move {rid(16), tokenHash(32)} (public, per IP) opens a rendezvous.
func (s *Server) moveCreate(w http.ResponseWriter, r *http.Request) {
	if !allow(s.c.Limits.MoveCreate, s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		RID       store.B64 `json:"rid"`
		TokenHash store.B64 `json:"tokenHash"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.RID) != 16 || len(body.TokenHash) != 32 {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	exp, err := s.c.Store.CreateMove(r.Context(), body.RID, body.TokenHash)
	switch {
	case errors.Is(err, store.ErrConflict):
		writeErr(w, http.StatusConflict, "conflict")
		return
	case errors.Is(err, store.ErrMoveFull):
		writeErr(w, http.StatusServiceUnavailable, "try_later")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"expiresAt": exp.UTC().Format(time.RFC3339)})
}

// moveOffer: POST /api/move/{rid}/offer {eOld(65)} (session): the old device binds itself to the session.
func (s *Server) moveOffer(w http.ResponseWriter, r *http.Request, p store.Principal) {
	rid, ok := movePathRID(r)
	if !ok {
		notFound(w)
		return
	}
	if !allow(s.c.Limits.MoveUser, p.UserID) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		EOld store.B64 `json:"eOld"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.EOld) != continuity.PubLen || !continuity.ValidPub(body.EOld) {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	switch err := s.c.Store.OfferMove(r.Context(), rid, p.UserID, p.DeviceID, body.EOld); {
	case errors.Is(err, store.ErrNotFound), errors.Is(err, store.ErrDisabled), errors.Is(err, store.ErrDeviceNotActive):
		notFound(w)
		return
	case errors.Is(err, store.ErrMoveBadState):
		writeErr(w, http.StatusConflict, "bad_state")
		return
	case errors.Is(err, store.ErrMoveBusy):
		writeErr(w, http.StatusConflict, "move_active")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// moveGet: GET /api/move/{rid}. New side (Authorization: Move ...): {state, eOld?}. Old side (session): {state, answer?}.
func (s *Server) moveGet(w http.ResponseWriter, r *http.Request) {
	rid, ok := movePathRID(r)
	if !ok {
		notFound(w)
		return
	}
	row, newSide, ok := s.moveParty(w, r, rid, true)
	if !ok {
		return
	}
	// The per-rid poll limiter is applied to AUTHENTICATED parties only: its keys are bounded by the live sessions.
	if !allow(s.c.Limits.MovePoll, string(rid)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	out := map[string]any{"state": row.State}
	if newSide && row.EOld != nil {
		out["eOld"] = store.B64(row.EOld)
	}
	if !newSide && row.Answer != nil {
		out["answer"] = store.B64(row.Answer)
	}
	writeJSON(w, http.StatusOK, out)
}

// moveAnswer: POST /api/move/{rid}/answer {answer(1..512)} (new side): only when offered, once.
func (s *Server) moveAnswer(w http.ResponseWriter, r *http.Request) {
	rid, ok := movePathRID(r)
	if !ok {
		notFound(w)
		return
	}
	if _, _, ok := s.moveParty(w, r, rid, false); !ok {
		return
	}
	var body struct {
		Answer store.B64 `json:"answer"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.Answer) < 1 || len(body.Answer) > store.MaxMoveAnswer {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	switch err := s.c.Store.AnswerMove(r.Context(), rid, body.Answer); {
	case errors.Is(err, store.ErrMoveBadState):
		writeErr(w, http.StatusConflict, "bad_state")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// moveCommit: POST /api/move/{rid}/commit (session of the bound old device): rebind + package in one transaction.
func (s *Server) moveCommit(w http.ResponseWriter, r *http.Request, p store.Principal) {
	rid, ok := movePathRID(r)
	if !ok {
		notFound(w)
		return
	}
	if !allow(s.c.Limits.MoveUser, p.UserID) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	// Cheap checks BEFORE the (up to ~11 MB) body is read: a refused commit costs no body decoding.
	switch err := s.c.Store.MoveCommitPrecheck(r.Context(), rid, p.UserID, p.DeviceID); {
	case errors.Is(err, store.ErrNotFound):
		notFound(w)
		return
	case errors.Is(err, store.ErrMoveBadState):
		writeErr(w, http.StatusConflict, "bad_state")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	var body struct {
		Link        store.B64 `json:"link"`
		LinkSig     store.B64 `json:"linkSig"`
		IdentityPub store.B64 `json:"identityPub"`
		DeviceID    string    `json:"deviceId"`
		SPK         spkBody   `json:"spk"`
		Package     store.B64 `json:"package"`
	}
	if !readJSONMax(w, r, &body, moveCommitMaxBody, moveBodyReadTimeout) {
		return
	}
	if len(body.Package) > store.MaxMovePackage {
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large")
		return
	}
	devID, devRaw, ok := uuidBytes(body.DeviceID)
	if !ok || len(body.Package) < 1 || len(body.Link) != continuity.LinkLen || len(body.LinkSig) != continuity.SigLen {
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
	err := s.c.Store.CommitMove(r.Context(), rid, store.RebindParams{UserID: p.UserID, OldDeviceID: p.DeviceID, NewDeviceID: devID,
		NewIdentityPub: body.IdentityPub, SPK: spk, Link: body.Link, Sig: body.LinkSig}, body.Package)
	switch {
	case errors.Is(err, store.ErrNotFound), errors.Is(err, store.ErrDisabled):
		notFound(w)
		return
	case errors.Is(err, store.ErrMoveBadState), errors.Is(err, store.ErrDeviceNotActive), errors.Is(err, store.ErrConflict):
		code := "conflict"
		if errors.Is(err, store.ErrMoveBadState) {
			code = "bad_state"
		}
		writeErr(w, http.StatusConflict, code)
		return
	case errors.Is(err, store.ErrLinkMismatch), errors.Is(err, store.ErrLinkSignature), errors.Is(err, store.ErrLinkTime):
		writeErr(w, http.StatusBadRequest, "bad_link")
		return
	case errors.Is(err, store.ErrBadSPK):
		writeErr(w, http.StatusBadRequest, "bad_signature")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	// The old device's session is gone now; the response is still delivered.
	s.ws.NotifyDeviceChanged(context.WithoutCancel(r.Context()), p.UserID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// movePackage: GET /api/move/{rid}/package (new side): the sealed package once; the row is deleted with the read.
func (s *Server) movePackage(w http.ResponseWriter, r *http.Request) {
	rid, ok := movePathRID(r)
	if !ok {
		notFound(w)
		return
	}
	if _, _, ok := s.moveParty(w, r, rid, false); !ok {
		return
	}
	pkg, err := s.c.Store.TakeMovePackage(r.Context(), rid)
	switch {
	case errors.Is(err, store.ErrNotFound):
		notFound(w) // not committed (yet), already read, or expired
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"package": store.B64(pkg)})
}

// moveDelete: DELETE /api/move/{rid}: either party aborts; after the commit only the new side may drop an unread package.
func (s *Server) moveDelete(w http.ResponseWriter, r *http.Request) {
	rid, ok := movePathRID(r)
	if !ok {
		notFound(w)
		return
	}
	row, newSide, ok := s.moveParty(w, r, rid, true)
	if !ok {
		return
	}
	if !newSide && row.State == store.MoveCommitted {
		notFound(w)
		return
	}
	if err := s.c.Store.DeleteMove(r.Context(), rid, !newSide); err != nil {
		s.internal(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
