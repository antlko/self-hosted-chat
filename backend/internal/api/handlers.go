package api

import (
	"crypto/sha256"
	"errors"
	"net/http"
	"strings"
	"time"

	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/turn"
	"self-hosted-chat/internal/ws"
)

type spkBody struct {
	KeyID *int32    `json:"keyId"`
	Pub   store.B64 `json:"pub"`
	Sig   store.B64 `json:"sig"`
}

// uuidBytes parses a textual UUID into its normalised form and 16 raw bytes.
func uuidBytes(s string) (string, [16]byte, bool) {
	n, ok := store.NormUUID(s)
	var out [16]byte
	if !ok {
		return "", out, false
	}
	h := strings.ReplaceAll(n, "-", "")
	for i := 0; i < 16; i++ {
		out[i] = unhex(h[2*i])<<4 | unhex(h[2*i+1])
	}
	return n, out, true
}

func unhex(c byte) byte {
	switch {
	case c >= 'a':
		return c - 'a' + 10
	default:
		return c - '0'
	}
}

// checkSPK validates a signed prekey against the device identity key.
func checkSPK(deviceID [16]byte, ik []byte, k spkBody) (store.SPK, bool) {
	if k.KeyID == nil || *k.KeyID < 0 || len(k.Pub) != 65 || len(k.Sig) != 64 {
		return store.SPK{}, false
	}
	if _, ok := auth.ParseIdentityPub(k.Pub); !ok {
		return store.SPK{}, false
	}
	if !auth.VerifyP1363(ik, auth.SPKMessage(deviceID, uint32(*k.KeyID), k.Pub), k.Sig) {
		return store.SPK{}, false
	}
	return store.SPK{KeyID: *k.KeyID, Pub: k.Pub, Sig: k.Sig}, true
}

// registrationInfo tells the landing page which first screen to show: "open", "invite" or "closed". Public on purpose (the
// registration form itself reveals the same thing); shares the invite-lookup limiter. No counts, no names.
func (s *Server) registrationInfo(w http.ResponseWriter, r *http.Request) {
	if l := s.c.Limits.Invite; l != nil && !l.Allow(s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	mode := s.c.Store.RegistrationMode(r.Context(), s.c.RegistrationDefault)
	if mode != "open" && mode != "closed" {
		mode = "invite"
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"mode": mode})
}

func (s *Server) register(w http.ResponseWriter, r *http.Request) {
	if !s.c.Limits.Register.Allow(s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		DeviceID    string    `json:"deviceId"`
		IdentityPub store.B64 `json:"identityPub"`
		SPK         spkBody   `json:"spk"`
		InviteID    store.B64 `json:"inviteId"`
		SetupToken  string    `json:"setupToken"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	devID, devRaw, ok := uuidBytes(body.DeviceID)
	if !ok {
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
	p := store.RegisterParams{DeviceID: devID, IdentityPub: body.IdentityPub, SPK: spk, SessionHash: hash, MaxUsers: s.c.MaxUsers}

	invited := false
	if body.SetupToken != "" {
		switch {
		case s.c.SetupTokenEnv != "" && constEq(body.SetupToken, s.c.SetupTokenEnv):
			p.Setup = "env"
		default:
			h := sha256.Sum256([]byte(body.SetupToken))
			p.Setup, p.SetupHash = "stored", h[:]
		}
	} else {
		switch s.c.Store.RegistrationMode(r.Context(), s.c.RegistrationDefault) {
		case "closed":
			writeErr(w, http.StatusForbidden, "registration_closed")
			return
		case "invite":
			if len(body.InviteID) != 16 {
				writeErr(w, http.StatusForbidden, "invite_required")
				return
			}
			if s.c.Limits.Circuit.Open() {
				writeErr(w, http.StatusTooManyRequests, "try_later")
				return
			}
			p.InviteID, invited = body.InviteID, true
		}
	}
	pr, err := s.c.Store.RegisterUser(r.Context(), p)
	switch {
	case errors.Is(err, store.ErrInviteInvalid):
		if invited {
			s.c.Limits.Circuit.Fail()
		}
		writeErr(w, http.StatusForbidden, "invite_invalid")
		return
	case errors.Is(err, store.ErrForbidden):
		writeErr(w, http.StatusForbidden, "invalid_setup_token")
		return
	case errors.Is(err, store.ErrUsersLimit):
		writeErr(w, http.StatusForbidden, "users_limit")
		return
	case errors.Is(err, store.ErrConflict):
		writeErr(w, http.StatusConflict, "conflict")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	s.c.Auth.SetCookie(w, token)
	writeJSON(w, http.StatusCreated, map[string]string{"userId": pr.UserID, "deviceId": pr.DeviceID, "role": pr.Role})
}

func (s *Server) challenge(w http.ResponseWriter, r *http.Request) {
	if !s.c.Limits.Auth.Allow(s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		DeviceID string `json:"deviceId"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	dev, ok := store.NormUUID(body.DeviceID)
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	// A nonce is issued for any well-formed id so unknown devices are not distinguishable.
	n, ok := s.c.Nonces.Issue(dev)
	if !ok {
		writeErr(w, http.StatusServiceUnavailable, "try_later")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"nonce": store.B64(n), "expiresInSec": int(auth.NonceTTL / time.Second)})
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	if !s.c.Limits.Auth.Allow(s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var body struct {
		DeviceID string    `json:"deviceId"`
		Nonce    store.B64 `json:"nonce"`
		Sig      store.B64 `json:"sig"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	dev, ok := store.NormUUID(body.DeviceID)
	bad := func() { writeErr(w, http.StatusUnauthorized, "invalid_credentials") }
	if !ok || len(body.Nonce) != 32 {
		bad()
		return
	}
	if !s.c.Nonces.Consume(body.Nonce, dev) { // single use, 60 s
		bad()
		return
	}
	d, err := s.c.Store.DeviceAuthInfo(r.Context(), dev)
	if errors.Is(err, store.ErrNotFound) {
		bad()
		return
	} else if err != nil {
		s.internal(w, err)
		return
	}
	if !auth.VerifyP1363(d.IdentityPub, auth.AuthMessage(r.Header.Get("Origin"), body.Nonce), body.Sig) {
		bad()
		return
	}
	if d.Retired { // proven by the old key: this device was replaced (moved/restored); it must wipe itself
		writeErr(w, http.StatusUnauthorized, "device_retired")
		return
	}
	if d.Disabled {
		writeErr(w, http.StatusForbidden, "disabled")
		return
	}
	token, hash := auth.NewToken()
	if err := s.c.Store.CreateSession(r.Context(), dev, hash); err != nil {
		s.internal(w, err)
		return
	}
	s.c.Auth.SetCookie(w, token)
	writeJSON(w, http.StatusOK, map[string]string{"userId": d.UserID, "deviceId": dev})
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request, p store.Principal) {
	if c, err := r.Cookie(auth.CookieName); err == nil {
		if h, ok := auth.HashTokenString(c.Value); ok {
			_ = s.c.Store.DeleteSession(r.Context(), h)
		}
	}
	s.c.Auth.ClearCookie(w)
	s.c.Hub.DropUser(p.UserID)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) me(w http.ResponseWriter, r *http.Request, p store.Principal) {
	show, err := s.c.Store.ShowPresence(r.Context(), p.UserID)
	if err != nil {
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"userId": p.UserID, "deviceId": p.DeviceID, "role": p.Role, "showPresence": show})
}

// presence lists the direct-chat peers whose presence the caller may see (ADR-003). The caller's own show_presence=false
// yields an empty list: hiding is reciprocal and enforced here.
func (s *Server) presence(w http.ResponseWriter, r *http.Request, p store.Principal) {
	peers, err := s.c.Store.PresencePeers(r.Context(), p.UserID)
	if err != nil {
		s.internal(w, err)
		return
	}
	type item struct {
		UserID     string  `json:"userId"`
		Online     bool    `json:"online"`
		LastSeenAt *string `json:"lastSeenAt"`
	}
	out := make([]item, 0, len(peers))
	for _, pe := range peers {
		it := item{UserID: pe.UserID, Online: s.c.Hub.Online(pe.UserID) > 0}
		if pe.LastSeen != nil {
			v := pe.LastSeen.UTC().Format(time.RFC3339)
			it.LastSeenAt = &v
		}
		out = append(out, it)
	}
	writeJSON(w, http.StatusOK, map[string]any{"peers": out})
}

func (s *Server) putPresence(w http.ResponseWriter, r *http.Request, p store.Principal) {
	var body struct {
		Show *bool `json:"show"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Show == nil {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	changed, err := s.c.Store.SetShowPresence(r.Context(), p.UserID, *body.Show)
	if err != nil {
		s.internal(w, err)
		return
	}
	if changed {
		s.c.Presence.Changed(p.UserID)
	}
	w.WriteHeader(http.StatusNoContent)
}

// listInvites returns the caller's own live invites (never the secret, never other users' invites).
func (s *Server) listInvites(w http.ResponseWriter, r *http.Request, p store.Principal) {
	items, err := s.c.Store.ListInvites(r.Context(), p.UserID)
	if err != nil {
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"invites": items})
}

func (s *Server) bundle(w http.ResponseWriter, r *http.Request, p store.Principal) {
	id, ok := store.NormUUID(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	b, err := s.c.Store.Bundle(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	} else if err != nil {
		s.internal(w, err)
		return
	}
	// Only the owner or someone sharing an active chat may fetch it; others get the same 404.
	if b.UserID != p.UserID {
		shared, err := s.c.Store.SharesChat(r.Context(), p.UserID, b.UserID)
		if err != nil {
			s.internal(w, err)
			return
		}
		if !shared {
			writeErr(w, http.StatusNotFound, "not_found")
			return
		}
	}
	writeJSON(w, http.StatusOK, b)
}

func (s *Server) putPrekeys(w http.ResponseWriter, r *http.Request, p store.Principal) {
	var body struct {
		SPK spkBody `json:"spk"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	_, raw, _ := uuidBytes(p.DeviceID)
	d, err := s.c.Store.DeviceAuthInfo(r.Context(), p.DeviceID)
	if err != nil {
		s.internal(w, err)
		return
	}
	spk, ok := checkSPK(raw, d.IdentityPub, body.SPK)
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad_signature")
		return
	}
	switch err := s.c.Store.PutSPK(r.Context(), p.DeviceID, spk); {
	case errors.Is(err, store.ErrConflict):
		writeErr(w, http.StatusConflict, "conflict")
	case err != nil:
		s.internal(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) createChat(w http.ResponseWriter, r *http.Request, p store.Principal) {
	var body struct {
		Kind string `json:"kind"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Kind != "direct" && body.Kind != "group" {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	id, err := s.c.Store.CreateChat(r.Context(), body.Kind, p.UserID)
	if errors.Is(err, store.ErrDisabled) { // account deleted/disabled after the guard passed
		writeErr(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if err != nil {
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"chatId": id, "kind": body.Kind})
}

func (s *Server) leave(w http.ResponseWriter, r *http.Request, p store.Principal) {
	chatID, ok := store.NormUUID(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	promoted, err := s.c.Store.Leave(r.Context(), chatID, p.UserID)
	switch {
	case errors.Is(err, store.ErrNotMember):
		writeErr(w, http.StatusNotFound, "not_found")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	s.announceLeave(r, chatID, p.UserID, promoted)
	w.WriteHeader(http.StatusNoContent)
}

// announceLeave pushes member{leave} (and member{promoted}) to the remaining members; extra user sees the leave too.
func (s *Server) announceLeave(r *http.Request, chatID, userID, promoted string) {
	s.notifyMembers(r, chatID, ws.MemberFrame(chatID, "leave", userID, nil, nil, ""), userID)
	if promoted != "" {
		s.notifyMembers(r, chatID, ws.MemberFrame(chatID, "promoted", promoted, nil, nil, ""), "")
	}
}

// deleteMe is self-service account deletion (see Store.DeleteAccount).
func (s *Server) deleteMe(w http.ResponseWriter, r *http.Request, p store.Principal) {
	left, err := s.c.Store.DeleteAccount(r.Context(), p.UserID)
	switch {
	case errors.Is(err, store.ErrLastAdmin):
		writeErr(w, http.StatusBadRequest, "last_admin")
		return
	case errors.Is(err, store.ErrDisabled), errors.Is(err, store.ErrNotFound): // lost a race with another delete/disable
		s.c.Auth.ClearCookie(w)
		writeErr(w, http.StatusUnauthorized, "unauthorized")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	s.c.Hub.DropUser(p.UserID)
	for _, l := range left {
		s.announceLeave(r, l.ChatID, p.UserID, l.Promoted)
	}
	s.c.Hub.DropUser(p.UserID) // a connection that registered while we were notifying
	s.c.Auth.ClearCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

// notifyMembers sends frame to all active members and (if extra != "") to that user's connections too.
func (s *Server) notifyMembers(r *http.Request, chatID string, frame []byte, extra string) {
	ids, err := s.c.Store.ActiveMemberIDs(r.Context(), chatID)
	if err != nil {
		return
	}
	for _, u := range ids {
		s.c.Hub.SendUser(u, frame, nil)
	}
	if extra != "" {
		s.c.Hub.SendUser(extra, frame, nil)
	}
}

// removeMember: the chat admin removes another member of a group chat.
func (s *Server) removeMember(w http.ResponseWriter, r *http.Request, p store.Principal) {
	chatID, ok1 := store.NormUUID(r.PathValue("id"))
	target, ok2 := store.NormUUID(r.PathValue("userId"))
	if !ok1 || !ok2 || target == p.UserID {
		writeErr(w, http.StatusBadRequest, "bad_request") // use DELETE .../members/me to leave
		return
	}
	switch err := s.c.Store.RemoveMember(r.Context(), chatID, p.UserID, target); {
	case errors.Is(err, store.ErrNotMember):
		writeErr(w, http.StatusNotFound, "not_found")
		return
	case errors.Is(err, store.ErrForbidden):
		writeErr(w, http.StatusForbidden, "forbidden")
		return
	case errors.Is(err, store.ErrNotFound):
		writeErr(w, http.StatusNotFound, "not_found")
		return
	case errors.Is(err, store.ErrNotGroup):
		writeErr(w, http.StatusBadRequest, "not_group")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	s.notifyMembers(r, chatID, ws.MemberFrame(chatID, "removed", target, nil, nil, ""), "")
	s.c.Hub.SendUser(target, ws.RemovedFrame(chatID), nil)
	w.WriteHeader(http.StatusNoContent)
}

// setMemberRole: a chat admin promotes a member to admin or demotes another admin (group chats only).
func (s *Server) setMemberRole(w http.ResponseWriter, r *http.Request, p store.Principal) {
	chatID, ok1 := store.NormUUID(r.PathValue("id"))
	target, ok2 := store.NormUUID(r.PathValue("userId"))
	var body struct {
		Role string `json:"role"`
	}
	if !ok1 || !ok2 || target == p.UserID {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Role != "admin" && body.Role != "member" {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	changed, err := s.c.Store.SetMemberRole(r.Context(), chatID, p.UserID, target, body.Role)
	switch {
	case errors.Is(err, store.ErrNotMember), errors.Is(err, store.ErrNotFound):
		writeErr(w, http.StatusNotFound, "not_found")
		return
	case errors.Is(err, store.ErrForbidden):
		writeErr(w, http.StatusForbidden, "forbidden")
		return
	case errors.Is(err, store.ErrNotGroup):
		writeErr(w, http.StatusBadRequest, "not_group")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	if changed {
		op := "promoted"
		if body.Role == "member" {
			op = "demoted"
		}
		s.notifyMembers(r, chatID, ws.MemberFrame(chatID, op, target, nil, nil, ""), "")
	}
	w.WriteHeader(http.StatusNoContent)
}

const (
	defaultInviteTTL = 30 * 24 * time.Hour
	maxInviteTTL     = 30 * 24 * time.Hour
)

func (s *Server) createInvite(w http.ResponseWriter, r *http.Request, p store.Principal) {
	var body struct {
		ID        store.B64 `json:"id"`
		ChatID    string    `json:"chatId"`
		ExpiresIn int64     `json:"expiresInSec"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	chatID, ok := store.NormUUID(body.ChatID)
	if !ok || len(body.ID) != 16 {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	ttl := defaultInviteTTL
	if body.ExpiresIn > 0 {
		ttl = min(time.Duration(body.ExpiresIn)*time.Second, maxInviteTTL)
	}
	switch err := s.c.Store.CreateInvite(r.Context(), body.ID, chatID, p.UserID, ttl); {
	case errors.Is(err, store.ErrNotMember):
		writeErr(w, http.StatusNotFound, "not_found")
		return
	case errors.Is(err, store.ErrForbidden):
		writeErr(w, http.StatusForbidden, "forbidden")
		return
	case errors.Is(err, store.ErrConflict):
		writeErr(w, http.StatusConflict, "conflict")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"id": body.ID, "chatId": chatID, "expiresAt": time.Now().Add(ttl).UTC()})
}

// inviteGate applies the per-IP invite limiter and the global failure circuit.
func (s *Server) inviteGate(w http.ResponseWriter, r *http.Request) bool {
	if !s.c.Limits.Invite.Allow(s.ip(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return false
	}
	if s.c.Limits.Circuit.Open() {
		writeErr(w, http.StatusTooManyRequests, "try_later")
		return false
	}
	return true
}

func (s *Server) getInvite(w http.ResponseWriter, r *http.Request) {
	if !s.inviteGate(w, r) {
		return
	}
	id, err := b64.DecodeString(r.PathValue("id"))
	if err != nil || len(id) != 16 {
		s.c.Limits.Circuit.Fail()
		writeErr(w, http.StatusNotFound, "invite_invalid")
		return
	}
	in, err := s.c.Store.GetInvite(r.Context(), id)
	if errors.Is(err, store.ErrInviteInvalid) {
		s.c.Limits.Circuit.Fail()
		writeErr(w, http.StatusNotFound, "invite_invalid")
		return
	} else if err != nil {
		s.internal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, in)
}

func (s *Server) join(w http.ResponseWriter, r *http.Request, p store.Principal) {
	if !s.inviteGate(w, r) {
		return
	}
	var body struct {
		Proof store.B64 `json:"proof"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	id, err := b64.DecodeString(r.PathValue("id"))
	if err != nil || len(id) != 16 || len(body.Proof) != 32 {
		s.c.Limits.Circuit.Fail()
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	res, err := s.c.Store.JoinInvite(r.Context(), id, p.UserID, body.Proof)
	switch {
	case errors.Is(err, store.ErrInviteInvalid):
		s.c.Limits.Circuit.Fail()
		writeErr(w, http.StatusNotFound, "invite_invalid")
		return
	case errors.Is(err, store.ErrChatFull):
		writeErr(w, http.StatusConflict, "chat_full")
		return
	case errors.Is(err, store.ErrConflict):
		writeErr(w, http.StatusConflict, "already_member")
		return
	case errors.Is(err, store.ErrDisabled):
		writeErr(w, http.StatusUnauthorized, "unauthorized")
		return
	case err != nil:
		s.internal(w, err)
		return
	}
	// Tell members (the inviter needs joinProof + bundle to send SKDs) and the joiner's own connections.
	if dev, err := s.c.Store.DeviceOfUser(r.Context(), p.UserID); err == nil {
		if b, err := s.c.Store.Bundle(r.Context(), dev); err == nil {
			frame := ws.MemberFrame(res.Chat.ID, "join", p.UserID, &b, body.Proof, res.CreatedBy)
			for _, m := range res.Chat.Members {
				if !m.Left && m.UserID != p.UserID {
					s.c.Hub.SendUser(m.UserID, frame, nil)
				}
			}
		}
	}
	s.c.Hub.SendUser(p.UserID, ws.ChatStateFrame(res.Chat), nil)
	var inviter *store.Bundle
	if dev, err := s.c.Store.DeviceOfUser(r.Context(), res.CreatedBy); err == nil {
		if b, err := s.c.Store.Bundle(r.Context(), dev); err == nil {
			inviter = &b
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"chat": res.Chat, "inviter": inviter})
}

// chatInvites lists every invite of a group chat (any status) to its active admins.
func (s *Server) chatInvites(w http.ResponseWriter, r *http.Request, p store.Principal) {
	chatID, ok := store.NormUUID(r.PathValue("chatId"))
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	items, err := s.c.Store.ListChatInvites(r.Context(), chatID, p.UserID)
	switch {
	case errors.Is(err, store.ErrNotMember):
		writeErr(w, http.StatusNotFound, "not_found")
	case errors.Is(err, store.ErrForbidden):
		writeErr(w, http.StatusForbidden, "forbidden")
	case err != nil:
		s.internal(w, err)
	default:
		writeJSON(w, http.StatusOK, map[string]any{"invites": items})
	}
}

// revoke revokes an invite; with ?purge=1 it instead hard-deletes an already inactive one (409 "invite_active" otherwise).
func (s *Server) revoke(w http.ResponseWriter, r *http.Request, p store.Principal) {
	id, err := b64.DecodeString(r.PathValue("id"))
	if err != nil || len(id) != 16 {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	if r.URL.Query().Get("purge") == "1" {
		switch err := s.c.Store.PurgeInvite(r.Context(), id, p.UserID, p.Role == "admin"); {
		case errors.Is(err, store.ErrNotFound):
			writeErr(w, http.StatusNotFound, "not_found")
		case errors.Is(err, store.ErrConflict):
			writeErr(w, http.StatusConflict, "invite_active")
		case err != nil:
			s.internal(w, err)
		default:
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	switch err := s.c.Store.RevokeInvite(r.Context(), id, p.UserID, p.Role == "admin"); {
	case errors.Is(err, store.ErrNotFound):
		writeErr(w, http.StatusNotFound, "not_found")
	case err != nil:
		s.internal(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) turn(w http.ResponseWriter, r *http.Request, p store.Principal) {
	const ttl = time.Hour
	if s.c.Cloudflare != nil {
		// Managed relay: credentials come from Cloudflare (cached per user, see turn.Cloudflare). Same flat shape as coturn, no
		// `direct` flag (relay-only). Upstream failures never leak: one generic code, the cause is logged once, redacted.
		cr, err := s.c.Cloudflare.Credentials(r.Context(), p.UserID)
		if err != nil {
			writeErr(w, http.StatusServiceUnavailable, "turn_unavailable")
			return
		}
		out := map[string]any{"username": cr.Username, "password": cr.Password, "ttl": cr.TTL, "urls": cr.URLs}
		if len(cr.STUN) > 0 {
			out["stun"] = cr.STUN // STUN addresses for the client's direct fallback (only used after both peers agree)
		}
		writeJSON(w, http.StatusOK, out)
		return
	}
	if s.c.TurnSecret == "" {
		if len(s.c.StunURLs) == 0 {
			writeErr(w, http.StatusNotFound, "turn_disabled")
			return
		}
		// STUN-only ("calls without TURN"): no credentials, peer-to-peer only. Nothing is logged here.
		writeJSON(w, http.StatusOK, map[string]any{"urls": s.c.StunURLs, "username": "", "password": "", "ttl": int(ttl / time.Second), "direct": true})
		return
	}
	u, pw := turn.Credentials(s.c.TurnSecret, p.UserID, time.Now())
	out := map[string]any{"username": u, "password": pw, "ttl": int(ttl / time.Second), "urls": s.c.TurnURLs}
	if st := turn.CoturnStun(s.c.StunURLs, s.c.TurnURLs); len(st) > 0 {
		out["stun"] = st // optional: STUN addresses for the client's direct fallback
	}
	writeJSON(w, http.StatusOK, out)
}
