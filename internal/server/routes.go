package server

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"cartomancer/internal/images"
	"cartomancer/internal/session"
)

func jsonOK(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func jsonErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

func (s *srv) requireDM(r *http.Request) (string, bool) {
	key := r.Header.Get("X-Account-Key")
	if key == "" {
		key = r.URL.Query().Get("key")
	}
	return s.accounts.Validate(key)
}

func (s *srv) requireAdmin(r *http.Request) bool {
	if s.cfg.AdminKey == "" {
		return false // no admin key configured — admin surface is closed
	}
	key := r.Header.Get("X-Admin-Key")
	if key == "" {
		key = r.URL.Query().Get("admin_key")
	}
	return key == s.cfg.AdminKey
}

// ── Auth ──────────────────────────────────────────────────────────

func (s *srv) handleAuthValidate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Key      string `json:"key"`
		ID       string `json:"id"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		jsonErr(w, 400, "bad request")
		return
	}
	cred := body.Key
	if cred == "" {
		cred = body.ID + ":" + body.Password
	}
	if _, ok := s.accounts.Validate(cred); !ok {
		jsonErr(w, 401, "invalid credentials")
		return
	}
	jsonOK(w, map[string]bool{"valid": true})
}

// handleRegister creates a self-service account and returns the generated
// ID + random password once. Rate-limited per client IP to curb abuse.
func (s *srv) handleRegister(w http.ResponseWriter, r *http.Request) {
	if !s.regLimiter.allow(clientIP(r)) {
		jsonErr(w, 429, "too many portals forged from here — try again later")
		return
	}
	var body struct {
		Label string `json:"label"`
	}
	json.NewDecoder(r.Body).Decode(&body)
	a, pass, err := s.accounts.Register(body.Label)
	if err != nil {
		log.Printf("register: %v", err)
		jsonErr(w, 500, "registration failed")
		return
	}
	jsonOK(w, map[string]string{"id": a.ID, "password": pass})
}

// ── Session (one per account) ─────────────────────────────────────

// GET /api/session/mine — return (or create) the DM's session
func (s *srv) handleSessionMine(w http.ResponseWriter, r *http.Request) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	sess := s.sessions.GetOrCreate(accountID)
	jsonOK(w, sess)
}

// POST /api/session/mine/rotate — generate a new session ID for this account
func (s *srv) handleSessionRotate(w http.ResponseWriter, r *http.Request) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	sess := s.sessions.Rotate(accountID)
	jsonOK(w, sess)
}

// ── Signal (WebRTC SSE relay) ─────────────────────────────────────

func (s *srv) handleSignalDMListen(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.ToUpper(strings.TrimPrefix(r.URL.Path, "/api/signal/dm/"))
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	sess, exists := s.sessions.Get(sessionID)
	if !exists || sess.AccountID != accountID {
		jsonErr(w, 404, "session not found")
		return
	}
	sig := s.hub.getOrCreate(sessionID)
	s.hub.ServeSSE(w, r, sig.toDM)
}

func (s *srv) handleSignalTableListen(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.ToUpper(strings.TrimPrefix(r.URL.Path, "/api/signal/table/"))
	_, ok := s.sessions.Get(sessionID)
	if !ok {
		jsonErr(w, 404, "session not found")
		return
	}
	sig := s.hub.getOrCreate(sessionID)
	s.hub.ServeSSE(w, r, sig.toTable)
}

func (s *srv) handleSignalDMPost(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.ToUpper(strings.TrimPrefix(r.URL.Path, "/api/signal/dm/"))
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	sess, exists := s.sessions.Get(sessionID)
	if !exists || sess.AccountID != accountID {
		jsonErr(w, 404, "session not found")
		return
	}
	var msg SignalMessage
	if err := json.NewDecoder(r.Body).Decode(&msg); err != nil {
		jsonErr(w, 400, "bad request")
		return
	}
	sig := s.hub.getOrCreate(sessionID)
	if msg.Type == "flush" {
		sig.toTable.drain()
	} else {
		sig.toTable.push(msg)
	}
	jsonOK(w, map[string]bool{"ok": true})
}

func (s *srv) handleSignalTablePost(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.ToUpper(strings.TrimPrefix(r.URL.Path, "/api/signal/table/"))
	_, ok := s.sessions.Get(sessionID)
	if !ok {
		jsonErr(w, 404, "session not found")
		return
	}
	var msg SignalMessage
	if err := json.NewDecoder(r.Body).Decode(&msg); err != nil {
		jsonErr(w, 400, "bad request")
		return
	}
	sig := s.hub.getOrCreate(sessionID)
	if msg.Type == "flush" {
		sig.toDM.drain()
	} else {
		sig.toDM.push(msg)
	}
	jsonOK(w, map[string]bool{"ok": true})
}

// handleSessionCmd applies a DM command to the session state and persists it.
func (s *srv) handleSessionCmd(w http.ResponseWriter, r *http.Request) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	// path: /api/session/<id>/cmd
	sessionID := strings.TrimPrefix(r.URL.Path, "/api/session/")
	sessionID = strings.ToUpper(strings.TrimSuffix(sessionID, "/cmd"))
	sess, exists := s.sessions.Get(sessionID)
	if !exists || sess.AccountID != accountID {
		jsonErr(w, 404, "session not found")
		return
	}

	var cmd struct {
		Type    string          `json:"type"`
		Payload json.RawMessage `json:"payload"`
	}
	if err := json.NewDecoder(r.Body).Decode(&cmd); err != nil {
		jsonErr(w, 400, "bad request")
		return
	}

	s.sessions.Update(sessionID, func(st *session.State) {
		switch cmd.Type {
		case "map_select":
			var p struct{ MapID string `json:"map_id"` }
			json.Unmarshal(cmd.Payload, &p)
			st.MapID = p.MapID
		case "grid_config":
			json.Unmarshal(cmd.Payload, &st.Grid)
		case "viewport":
			json.Unmarshal(cmd.Payload, &st.Viewport)
		case "day_night":
			json.Unmarshal(cmd.Payload, &st.DayNight)
		case "session_lock":
			st.Locked = true
		case "session_unlock":
			st.Locked = false
		}
	})

	updated, _ := s.sessions.Get(sessionID)
	jsonOK(w, updated)
}

// ── Table join probe ──────────────────────────────────────────────

// GET /api/session/<id>/probe — table checks session exists before connecting
func (s *srv) handleSessionProbe(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/session/")
	id = strings.ToUpper(strings.TrimSuffix(id, "/probe"))
	_, ok := s.sessions.Get(id)
	if !ok {
		jsonErr(w, 404, "session not found")
		return
	}
	jsonOK(w, map[string]bool{"ok": true})
}

// ── Maps ──────────────────────────────────────────────────────────

func (s *srv) handleMapUpload(w http.ResponseWriter, r *http.Request) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	if !s.accounts.CanUpload(accountID) {
		jsonErr(w, 403, "uploads are disabled for this account")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, int64(s.cfg.MapMaxMB)<<20)
	if err := r.ParseMultipartForm(int64(s.cfg.MapMaxMB) << 20); err != nil {
		jsonErr(w, 413, "file too large")
		return
	}

	file, header, err := r.FormFile("map")
	if err != nil {
		jsonErr(w, 400, "missing map file")
		return
	}
	defer file.Close()

	ct := header.Header.Get("Content-Type")
	allowedMIME := ct == "image/png" || ct == "image/jpeg" || ct == "image/webp"
	if !allowedMIME {
		name := strings.ToLower(header.Filename)
		if !strings.HasSuffix(name, ".png") && !strings.HasSuffix(name, ".jpg") &&
			!strings.HasSuffix(name, ".jpeg") && !strings.HasSuffix(name, ".webp") {
			jsonErr(w, 415, "only PNG, JPG, and WebP allowed")
			return
		}
	}

	file.Seek(0, io.SeekStart)

	meta, err := images.ProcessUpload(file, header.Filename, accountID, s.cfg.MapsDir())
	if err != nil {
		log.Printf("map upload: %v", err)
		jsonErr(w, 500, "processing failed")
		return
	}

	s.libMu.Lock()
	if fid := r.FormValue("folder_id"); fid != "" && s.folderExists(fid) {
		meta.FolderID = fid
	}
	s.lib.Maps = append(s.lib.Maps, meta)
	s.saveLibLocked()
	s.libMu.Unlock()

	jsonOK(w, meta)
}

func (s *srv) handleMapList(w http.ResponseWriter, r *http.Request) {
	_, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	s.libMu.RLock()
	maps := append([]images.MapMeta(nil), s.lib.Maps...)
	s.libMu.RUnlock()
	jsonOK(w, maps)
}

func (s *srv) handleMapDelete(w http.ResponseWriter, r *http.Request) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/maps/")
	s.libMu.Lock()
	for i, m := range s.lib.Maps {
		if m.ID == id {
			if m.AccountID != accountID && !s.requireAdmin(r) {
				s.libMu.Unlock()
				jsonErr(w, 403, "forbidden")
				return
			}
			s.lib.Maps = append(s.lib.Maps[:i], s.lib.Maps[i+1:]...)
			s.saveLibLocked()
			s.libMu.Unlock()
			s.accounts.PurgeFavourite(id)
			s.accounts.PurgeCampaignMap(id)
			jsonOK(w, map[string]bool{"ok": true})
			return
		}
	}
	s.libMu.Unlock()
	jsonErr(w, 404, "not found")
}

// ── Admin Accounts ────────────────────────────────────────────────

func (s *srv) handleAdminListAccounts(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdmin(r) {
		jsonErr(w, 401, "unauthorized")
		return
	}
	jsonOK(w, s.accounts.List())
}

func (s *srv) handleAdminCreateAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdmin(r) {
		jsonErr(w, 401, "unauthorized")
		return
	}
	var body struct {
		Label string `json:"label"`
	}
	json.NewDecoder(r.Body).Decode(&body)
	if body.Label == "" {
		body.Label = fmt.Sprintf("account-%d", time.Now().Unix())
	}
	a, pass, err := s.accounts.Register(body.Label)
	if err != nil {
		jsonErr(w, 500, "create failed")
		return
	}
	jsonOK(w, map[string]string{"id": a.ID, "password": pass})
}

// handleAdminSetUpload toggles an account's upload permission.
// Path: /api/admin/accounts/<id>/upload, body {"allow": bool}
func (s *srv) handleAdminSetUpload(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdmin(r) {
		jsonErr(w, 401, "unauthorized")
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/admin/accounts/")
	id = strings.TrimSuffix(id, "/upload")
	var body struct {
		Allow bool `json:"allow"`
	}
	json.NewDecoder(r.Body).Decode(&body)
	if !s.accounts.SetUpload(id, body.Allow) {
		jsonErr(w, 404, "not found")
		return
	}
	jsonOK(w, map[string]any{"ok": true, "can_upload": body.Allow})
}

func (s *srv) handleAdminRevokeAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdmin(r) {
		jsonErr(w, 401, "unauthorized")
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/admin/accounts/")
	if r.Method == http.MethodDelete {
		s.accounts.Delete(id)
	} else {
		s.accounts.Revoke(id)
	}
	jsonOK(w, map[string]bool{"ok": true})
}

func mustMarshal(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}
