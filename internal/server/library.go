package server

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"

	"cartomancer/internal/account"
	"cartomancer/internal/images"
)

// GET /api/library — everything the maps drawer needs: shared maps + folder
// tree, plus this DM's favourites and upload permission.
func (s *srv) handleLibrary(w http.ResponseWriter, r *http.Request) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	s.libMu.RLock()
	maps := append([]images.MapMeta(nil), s.lib.Maps...)
	folders := append([]images.Folder(nil), s.lib.Folders...)
	s.libMu.RUnlock()
	jsonOK(w, map[string]any{
		"maps":       maps,
		"folders":    folders,
		"favourites": s.accounts.Favourites(accountID),
		"campaign":   s.accounts.Campaign(accountID),
		"can_upload": s.accounts.CanUpload(accountID),
	})
}

// POST /api/campaign — replace this DM's ordered campaign list. Body: {items:[...]}
func (s *srv) handleCampaign(w http.ResponseWriter, r *http.Request) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	var body struct {
		Items []account.CampaignItem `json:"items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		jsonErr(w, 400, "bad request")
		return
	}
	items := s.normalizeCampaign(body.Items)
	stored, found := s.accounts.SetCampaign(accountID, items)
	if !found {
		jsonErr(w, 404, "account not found")
		return
	}
	jsonOK(w, map[string]any{"campaign": stored})
}

// normalizeCampaign drops map-refs to missing maps, sanitizes header titles,
// assigns/dedupes item ids, and caps the list length.
func (s *srv) normalizeCampaign(in []account.CampaignItem) []account.CampaignItem {
	s.libMu.RLock()
	exists := make(map[string]bool, len(s.lib.Maps))
	for _, m := range s.lib.Maps {
		exists[m.ID] = true
	}
	s.libMu.RUnlock()

	out := []account.CampaignItem{}
	seen := map[string]bool{}
	for _, it := range in {
		if len(out) >= 2000 {
			break
		}
		id := it.ID
		if id == "" || seen[id] {
			id = images.NewID()
		}
		seen[id] = true
		switch it.Type {
		case "map":
			if exists[it.MapID] {
				out = append(out, account.CampaignItem{ID: id, Type: "map", MapID: it.MapID})
			}
		case "header":
			out = append(out, account.CampaignItem{ID: id, Type: "header", Title: sanitizeTitle(it.Title), Color: validSectionColor(it.Color), Collapsed: it.Collapsed})
		}
	}
	return out
}

// sectionColors is the fixed palette the DM can assign to a campaign section.
var sectionColors = map[string]bool{
	"#3a3a44": true, // black / obsidian
	"#e9e2d4": true, // white / bone
	"#c2453d": true, // red / crimson
	"#5aa472": true, // green / verdant
	"#d8a31e": true, // yellow / gold
	"#9a6cd0": true, // violet / amethyst
}

func validSectionColor(c string) string {
	c = strings.ToLower(strings.TrimSpace(c))
	if sectionColors[c] {
		return c
	}
	return ""
}

func sanitizeTitle(t string) string {
	t = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, strings.TrimSpace(t))
	if len(t) > 60 {
		t = t[:60]
	}
	if t == "" {
		t = "Section"
	}
	return t
}

// requireUploader resolves the DM and ensures upload (folder-management) rights.
func (s *srv) requireUploader(w http.ResponseWriter, r *http.Request) (string, bool) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return "", false
	}
	if !s.accounts.CanUpload(accountID) {
		jsonErr(w, 403, "not allowed")
		return "", false
	}
	return accountID, true
}

// POST /api/folders — create a folder. Body: {name, parent_id}
func (s *srv) handleFolderCreate(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireUploader(w, r); !ok {
		return
	}
	var body struct {
		Name     string `json:"name"`
		ParentID string `json:"parent_id"`
	}
	json.NewDecoder(r.Body).Decode(&body)

	s.libMu.Lock()
	if body.ParentID != "" && !s.folderExists(body.ParentID) {
		s.libMu.Unlock()
		jsonErr(w, 404, "parent not found")
		return
	}
	f := images.Folder{ID: images.NewID(), Name: sanitizeFolderName(body.Name), ParentID: body.ParentID}
	s.lib.Folders = append(s.lib.Folders, f)
	s.saveLibLocked()
	s.libMu.Unlock()
	jsonOK(w, f)
}

// POST /api/folders/<id> — rename and/or move. Body: {name?, parent_id?}
func (s *srv) handleFolderUpdate(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireUploader(w, r); !ok {
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/folders/")
	var body struct {
		Name     *string `json:"name"`
		ParentID *string `json:"parent_id"`
	}
	json.NewDecoder(r.Body).Decode(&body)

	s.libMu.Lock()
	defer s.libMu.Unlock()
	idx := -1
	for i, f := range s.lib.Folders {
		if f.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		jsonErr(w, 404, "not found")
		return
	}
	if body.ParentID != nil {
		p := *body.ParentID
		if p != "" && !s.folderExists(p) {
			jsonErr(w, 404, "parent not found")
			return
		}
		if p == id || s.descendantOf(p, id) {
			jsonErr(w, 400, "cannot move a folder into itself")
			return
		}
		s.lib.Folders[idx].ParentID = p
	}
	if body.Name != nil {
		s.lib.Folders[idx].Name = sanitizeFolderName(*body.Name)
	}
	s.saveLibLocked()
	jsonOK(w, s.lib.Folders[idx])
}

// DELETE /api/folders/<id> — delete a folder; its child folders and maps are
// reparented to the deleted folder's parent (never orphaned).
func (s *srv) handleFolderDelete(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireUploader(w, r); !ok {
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/folders/")

	s.libMu.Lock()
	defer s.libMu.Unlock()
	idx, parent := -1, ""
	for i, f := range s.lib.Folders {
		if f.ID == id {
			idx, parent = i, f.ParentID
			break
		}
	}
	if idx < 0 {
		jsonErr(w, 404, "not found")
		return
	}
	for i := range s.lib.Folders {
		if s.lib.Folders[i].ParentID == id {
			s.lib.Folders[i].ParentID = parent
		}
	}
	for i := range s.lib.Maps {
		if s.lib.Maps[i].FolderID == id {
			s.lib.Maps[i].FolderID = parent
		}
	}
	s.lib.Folders = append(s.lib.Folders[:idx], s.lib.Folders[idx+1:]...)
	s.saveLibLocked()
	jsonOK(w, map[string]bool{"ok": true})
}

// POST /api/maps/<id>/move — set a map's folder. Body: {folder_id}
func (s *srv) handleMapMove(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireUploader(w, r); !ok {
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/maps/")
	id = strings.TrimSuffix(id, "/move")
	var body struct {
		FolderID string `json:"folder_id"`
	}
	json.NewDecoder(r.Body).Decode(&body)

	s.libMu.Lock()
	defer s.libMu.Unlock()
	if body.FolderID != "" && !s.folderExists(body.FolderID) {
		jsonErr(w, 404, "folder not found")
		return
	}
	for i := range s.lib.Maps {
		if s.lib.Maps[i].ID == id {
			s.lib.Maps[i].FolderID = body.FolderID
			s.saveLibLocked()
			jsonOK(w, s.lib.Maps[i])
			return
		}
	}
	jsonErr(w, 404, "map not found")
}

// POST /api/favourites — toggle a map in this DM's favourites. Body: {map_id, on}
func (s *srv) handleFavourite(w http.ResponseWriter, r *http.Request) {
	accountID, ok := s.requireDM(r)
	if !ok {
		jsonErr(w, 401, "unauthorized")
		return
	}
	var body struct {
		MapID string `json:"map_id"`
		On    bool   `json:"on"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.MapID == "" {
		jsonErr(w, 400, "bad request")
		return
	}
	favs, found := s.accounts.SetFavourite(accountID, body.MapID, body.On)
	if !found {
		jsonErr(w, 404, "account not found")
		return
	}
	jsonOK(w, map[string]any{"favourites": favs})
}

// ── helpers (caller holds s.libMu) ────────────────────────────────

func (s *srv) saveLibLocked() {
	if err := images.SaveLibrary(s.cfg.MapsMetaPath(), s.lib); err != nil {
		log.Printf("save library: %v", err)
	}
}

func (s *srv) folderExists(id string) bool {
	for _, f := range s.lib.Folders {
		if f.ID == id {
			return true
		}
	}
	return false
}

func (s *srv) parentOf(id string) string {
	for _, f := range s.lib.Folders {
		if f.ID == id {
			return f.ParentID
		}
	}
	return ""
}

// descendantOf reports whether node is ancestor itself or sits below it.
func (s *srv) descendantOf(node, ancestor string) bool {
	cur, guard := node, 0
	for cur != "" && guard <= len(s.lib.Folders) {
		if cur == ancestor {
			return true
		}
		cur = s.parentOf(cur)
		guard++
	}
	return false
}

func sanitizeFolderName(name string) string {
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, strings.TrimSpace(name))
	if len(name) > 40 {
		name = name[:40]
	}
	if name == "" {
		name = "Folder"
	}
	return name
}
