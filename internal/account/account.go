package account

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

type Account struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	CreatedAt time.Time `json:"created_at"`
	Active    bool      `json:"active"`
	CanUpload bool      `json:"can_upload"`
	Favourites []string `json:"favourites,omitempty"`
	Campaign  []CampaignItem `json:"campaign,omitempty"`
	Salt      string    `json:"salt,omitempty"`
	PassHash  string    `json:"pass_hash,omitempty"`
}

// CampaignItem is one entry in a DM's ordered campaign list: either a map
// reference (symlink-like) or a collapsible section header. Order is array order.
type CampaignItem struct {
	ID        string `json:"id"`
	Type      string `json:"type"` // "map" | "header"
	MapID     string `json:"map_id,omitempty"`
	Title     string `json:"title,omitempty"`
	Color     string `json:"color,omitempty"` // header accent (one of a fixed preset)
	Collapsed bool   `json:"collapsed,omitempty"`
}

type store struct {
	Note     string    `json:"_note"`
	Accounts []Account `json:"accounts"`
}

type Store struct {
	mu   sync.RWMutex
	path string
	data store
}

func NewStore(path string) (*Store, error) {
	s := &Store{path: path}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) load() error {
	f, err := os.Open(s.path)
	if os.IsNotExist(err) {
		s.data = store{Accounts: []Account{}}
		return s.save()
	}
	if err != nil {
		return err
	}
	defer f.Close()
	return json.NewDecoder(f).Decode(&s.data)
}

func (s *Store) save() error {
	b, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.path, b, 0o644)
}

// Validate parses an "id:password" credential and returns the canonical
// stored account ID when it matches an active, password-protected account.
func (s *Store) Validate(cred string) (string, bool) {
	id, pass := splitCred(cred)
	id = normalizeID(id)
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, a := range s.data.Accounts {
		if !a.Active || a.PassHash == "" || normalizeID(a.ID) != id {
			continue
		}
		if checkPass(a.Salt, a.PassHash, pass) {
			return a.ID, true
		}
		return "", false
	}
	return "", false
}

func (s *Store) List() []Account {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Account, len(s.data.Accounts))
	copy(out, s.data.Accounts)
	return out
}

// Register creates a self-service account with a server-generated random
// password. The plaintext password is returned once and never stored.
func (s *Store) Register(label string) (Account, string, error) {
	pass, err := randPassword(16)
	if err != nil {
		return Account{}, "", err
	}
	saltB := make([]byte, 16)
	if _, err := rand.Read(saltB); err != nil {
		return Account{}, "", err
	}
	salt := hex.EncodeToString(saltB)

	s.mu.Lock()
	defer s.mu.Unlock()
	id, err := s.freshID()
	if err != nil {
		return Account{}, "", err
	}
	a := Account{
		ID:        id,
		Label:     sanitizeLabel(label),
		CreatedAt: time.Now().UTC(),
		Active:    true,
		Salt:      salt,
		PassHash:  hashPass(salt, pass),
	}
	s.data.Accounts = append(s.data.Accounts, a)
	if err := s.save(); err != nil {
		s.data.Accounts = s.data.Accounts[:len(s.data.Accounts)-1]
		return Account{}, "", err
	}
	return a, pass, nil
}

// SetUpload sets whether an account may upload maps.
func (s *Store) SetUpload(id string, allow bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, a := range s.data.Accounts {
		if a.ID == id {
			s.data.Accounts[i].CanUpload = allow
			s.save()
			return true
		}
	}
	return false
}

// Favourites returns the account's favourite map IDs (by canonical ID).
func (s *Store) Favourites(id string) []string {
	id = normalizeID(id)
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, a := range s.data.Accounts {
		if normalizeID(a.ID) == id {
			out := make([]string, len(a.Favourites))
			copy(out, a.Favourites)
			return out
		}
	}
	return []string{}
}

// SetFavourite adds or removes a map from the account's favourites and
// returns the updated list.
func (s *Store) SetFavourite(id, mapID string, on bool) ([]string, bool) {
	id = normalizeID(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, a := range s.data.Accounts {
		if normalizeID(a.ID) != id {
			continue
		}
		favs := a.Favourites[:0:0]
		seen := false
		for _, f := range a.Favourites {
			if f == mapID {
				seen = true
				if on {
					favs = append(favs, f)
				}
				continue
			}
			favs = append(favs, f)
		}
		if on && !seen {
			favs = append(favs, mapID)
		}
		s.data.Accounts[i].Favourites = favs
		s.save()
		out := make([]string, len(favs))
		copy(out, favs)
		return out, true
	}
	return nil, false
}

// Campaign returns a copy of the account's campaign list (by canonical ID).
func (s *Store) Campaign(id string) []CampaignItem {
	id = normalizeID(id)
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, a := range s.data.Accounts {
		if normalizeID(a.ID) == id {
			out := make([]CampaignItem, len(a.Campaign))
			copy(out, a.Campaign)
			return out
		}
	}
	return []CampaignItem{}
}

// SetCampaign replaces the account's campaign list (caller normalizes/validates).
func (s *Store) SetCampaign(id string, items []CampaignItem) ([]CampaignItem, bool) {
	id = normalizeID(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, a := range s.data.Accounts {
		if normalizeID(a.ID) != id {
			continue
		}
		s.data.Accounts[i].Campaign = items
		s.save()
		out := make([]CampaignItem, len(items))
		copy(out, items)
		return out, true
	}
	return nil, false
}

// PurgeCampaignMap removes any campaign map-references to a deleted map across
// all accounts (headers are kept).
func (s *Store) PurgeCampaignMap(mapID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	for i := range s.data.Accounts {
		items := s.data.Accounts[i].Campaign
		kept := items[:0:0]
		for _, it := range items {
			if it.Type == "map" && it.MapID == mapID {
				continue
			}
			kept = append(kept, it)
		}
		if len(kept) != len(items) {
			s.data.Accounts[i].Campaign = kept
			changed = true
		}
	}
	if changed {
		s.save()
	}
}

// PurgeFavourite removes a map from every account's favourites (used when a
// map is deleted).
func (s *Store) PurgeFavourite(mapID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	for i := range s.data.Accounts {
		favs := s.data.Accounts[i].Favourites
		kept := favs[:0:0]
		for _, f := range favs {
			if f != mapID {
				kept = append(kept, f)
			}
		}
		if len(kept) != len(favs) {
			s.data.Accounts[i].Favourites = kept
			changed = true
		}
	}
	if changed {
		s.save()
	}
}

// CanUpload reports whether the account (by canonical ID) may upload maps.
func (s *Store) CanUpload(id string) bool {
	id = normalizeID(id)
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, a := range s.data.Accounts {
		if normalizeID(a.ID) == id {
			return a.Active && a.CanUpload
		}
	}
	return false
}

func (s *Store) Revoke(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, a := range s.data.Accounts {
		if a.ID == id {
			s.data.Accounts[i].Active = false
			s.save()
			return true
		}
	}
	return false
}

func (s *Store) Delete(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, a := range s.data.Accounts {
		if a.ID == id {
			s.data.Accounts = append(s.data.Accounts[:i], s.data.Accounts[i+1:]...)
			s.save()
			return true
		}
	}
	return false
}

// freshID returns a unique xxx-xxx-xxx hex ID. Caller must hold the write lock.
func (s *Store) freshID() (string, error) {
	for attempt := 0; attempt < 32; attempt++ {
		b := make([]byte, 5) // 10 hex chars, use 9
		if _, err := rand.Read(b); err != nil {
			return "", err
		}
		raw := hex.EncodeToString(b)
		id := fmt.Sprintf("%s-%s-%s", raw[0:3], raw[3:6], raw[6:9])
		taken := false
		for _, a := range s.data.Accounts {
			if a.ID == id {
				taken = true
				break
			}
		}
		if !taken {
			return id, nil
		}
	}
	return "", fmt.Errorf("could not generate a unique account id")
}

// ── helpers ───────────────────────────────────────────────────────

const pwCharset = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789" // omits ambiguous 0/O/1/l/I

func randPassword(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	out := make([]byte, n)
	for i, c := range b {
		out[i] = pwCharset[int(c)%len(pwCharset)]
	}
	return string(out), nil
}

func hashPass(salt, pass string) string {
	sum := sha256.Sum256([]byte(salt + pass))
	return hex.EncodeToString(sum[:])
}

func checkPass(salt, hash, pass string) bool {
	want, err := hex.DecodeString(hash)
	if err != nil {
		return false
	}
	got := sha256.Sum256([]byte(salt + pass))
	return subtle.ConstantTimeCompare(want, got[:]) == 1
}

func normalizeID(id string) string {
	return strings.ToLower(strings.ReplaceAll(strings.TrimSpace(id), "-", ""))
}

func splitCred(cred string) (id, pass string) {
	cred = strings.TrimSpace(cred)
	if i := strings.IndexByte(cred, ':'); i >= 0 {
		return cred[:i], cred[i+1:]
	}
	return cred, ""
}

func sanitizeLabel(label string) string {
	label = strings.TrimSpace(label)
	label = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, label)
	if len(label) > 40 {
		label = label[:40]
	}
	return label
}
