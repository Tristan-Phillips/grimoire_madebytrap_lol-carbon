package session

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type ColorGrade struct {
	Contrast   float64 `json:"contrast"`
	Saturation float64 `json:"saturation"`
	Brightness float64 `json:"brightness"`
	Blacks     float64 `json:"blacks"`
	Whites     float64 `json:"whites"`
}

type Viewport struct {
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Scale    float64 `json:"scale"`
	Rotation float64 `json:"rotation"`
}

type GridConfig struct {
	Enabled bool    `json:"enabled"`
	CellPx  float64 `json:"cell_px"`
	OffsetX float64 `json:"offset_x"`
	OffsetY float64 `json:"offset_y"`
}

type DayNight struct {
	Mode      string  `json:"mode"`
	Intensity float64 `json:"intensity"`
}

type Token struct {
	ID    string  `json:"id"`
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Label string  `json:"label"`
	Color string  `json:"color"`
}

type State struct {
	SessionID string     `json:"session_id"`
	AccountID string     `json:"account_id"`
	MapID     string     `json:"map_id"`
	Grid      GridConfig `json:"grid"`
	Viewport  Viewport   `json:"viewport"`
	DayNight  DayNight   `json:"day_night"`
	Tokens    []Token    `json:"tokens"`
	Locked    bool       `json:"locked"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
}

func newSessionID() string {
	b := make([]byte, 3)
	rand.Read(b)
	return strings.ToUpper(hex.EncodeToString(b))
}

func defaultState(sessionID, accountID string) State {
	return State{
		SessionID: sessionID,
		AccountID: accountID,
		CreatedAt: time.Now().UTC(),
		UpdatedAt: time.Now().UTC(),
		Viewport:  Viewport{Scale: 1},
		DayNight:  DayNight{Mode: "day"},
		Tokens:    []Token{},
		Grid:      GridConfig{CellPx: 60},
	}
}

// Manager holds one session per account.
type Manager struct {
	mu       sync.RWMutex
	dir      string
	byID     map[string]*State // session_id → state
	byAcct   map[string]string // account_id → session_id
}

func NewManager(dir string) (*Manager, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	m := &Manager{
		dir:    dir,
		byID:   make(map[string]*State),
		byAcct: make(map[string]string),
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if filepath.Ext(e.Name()) != ".json" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		var s State
		if json.Unmarshal(data, &s) == nil {
			s.SessionID = strings.ToUpper(s.SessionID)
			cp := s
			m.byID[s.SessionID] = &cp
			m.byAcct[s.AccountID] = s.SessionID
		}
	}
	return m, nil
}

// GetOrCreate returns the existing session for this account, or creates one.
func (m *Manager) GetOrCreate(accountID string) *State {
	m.mu.Lock()
	if sid, ok := m.byAcct[accountID]; ok {
		if s, ok := m.byID[sid]; ok {
			cp := *s
			m.mu.Unlock()
			return &cp
		}
	}
	sid := m.freshID()
	s := defaultState(sid, accountID)
	m.byID[sid] = &s
	m.byAcct[accountID] = sid
	cp := s
	m.mu.Unlock()
	m.persistState(&cp)
	return &cp
}

// Rotate assigns a new session ID to the account, deleting the old one.
func (m *Manager) Rotate(accountID string) *State {
	m.mu.Lock()
	// Delete old
	if oldSID, ok := m.byAcct[accountID]; ok {
		delete(m.byID, oldSID)
		os.Remove(filepath.Join(m.dir, oldSID+".json"))
	}
	sid := m.freshID()
	s := defaultState(sid, accountID)
	m.byID[sid] = &s
	m.byAcct[accountID] = sid
	cp := s
	m.mu.Unlock()
	m.persistState(&cp)
	return &cp
}

// Get looks up a session by ID (for table join / signal auth).
func (m *Manager) Get(id string) (*State, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	s, ok := m.byID[strings.ToUpper(id)]
	if !ok {
		return nil, false
	}
	cp := *s
	return &cp, true
}

// Update applies fn to the session and persists.
func (m *Manager) Update(id string, fn func(*State)) bool {
	m.mu.Lock()
	s, ok := m.byID[strings.ToUpper(id)]
	if !ok {
		m.mu.Unlock()
		return false
	}
	fn(s)
	s.UpdatedAt = time.Now().UTC()
	cp := *s
	m.mu.Unlock()
	m.persistState(&cp)
	return true
}

// freshID generates a unique 6-char uppercase hex ID (caller must hold lock).
func (m *Manager) freshID() string {
	for {
		b := make([]byte, 3)
		rand.Read(b)
		id := strings.ToUpper(hex.EncodeToString(b))
		if _, exists := m.byID[id]; !exists {
			return id
		}
	}
}

// persist writes the session to disk without holding any lock (caller may or may not hold lock).
// Callers that hold the write lock must pass a copy of the state directly.
func (m *Manager) persistState(s *State) {
	b, _ := json.MarshalIndent(s, "", "  ")
	os.WriteFile(filepath.Join(m.dir, strings.ToUpper(s.SessionID)+".json"), b, 0o644)
}
