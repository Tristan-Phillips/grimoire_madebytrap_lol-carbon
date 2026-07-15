package server

import (
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"cartomancer/internal/account"
	"cartomancer/internal/images"
	"cartomancer/internal/session"
)

type srv struct {
	cfg        *Config
	accounts   *account.Store
	sessions   *session.Manager
	hub        *Hub
	lib        *images.Library
	libMu      sync.RWMutex
	regLimiter *rateLimiter
}

func New(cfg *Config) (*srv, error) {
	accs, err := account.NewStore(cfg.AccountsPath())
	if err != nil {
		return nil, fmt.Errorf("accounts: %w", err)
	}
	sess, err := session.NewManager(cfg.SessionsDir())
	if err != nil {
		return nil, fmt.Errorf("sessions: %w", err)
	}
	lib, err := images.LoadLibrary(cfg.MapsMetaPath())
	if err != nil {
		return nil, fmt.Errorf("maps library: %w", err)
	}
	return &srv{
		cfg:        cfg,
		accounts:   accs,
		sessions:   sess,
		hub:        NewHub(),
		lib:        lib,
		regLimiter: newRateLimiter(8, time.Hour),
	}, nil
}

func (s *srv) Handler() http.Handler {
	mux := http.NewServeMux()

	// Static files — DM portal, table display, shared assets
	mux.Handle("/", http.FileServer(http.Dir(s.cfg.StaticDir())))

	// Map image files
	mux.Handle("/maps/", http.StripPrefix("/maps/", http.FileServer(http.Dir(s.cfg.MapsDir()))))

	// Auth
	mux.HandleFunc("/api/auth", s.method("POST", s.handleAuthValidate))
	mux.HandleFunc("/api/register", s.method("POST", s.handleRegister))

	// Session — one per account
	mux.HandleFunc("/api/session/mine", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			s.handleSessionMine(w, r)
		default:
			http.NotFound(w, r)
		}
	})
	mux.HandleFunc("/api/session/mine/rotate", s.method("POST", s.handleSessionRotate))
	mux.HandleFunc("/api/session/", func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		switch {
		case strings.HasSuffix(path, "/probe"):
			s.method("GET", s.handleSessionProbe)(w, r)
		case strings.HasSuffix(path, "/cmd"):
			s.method("POST", s.handleSessionCmd)(w, r)
		default:
			http.NotFound(w, r)
		}
	})

	// Library — shared maps + folder tree + this DM's favourites
	mux.HandleFunc("/api/library", s.method("GET", s.handleLibrary))
	mux.HandleFunc("/api/favourites", s.method("POST", s.handleFavourite))
	mux.HandleFunc("/api/campaign", s.method("POST", s.handleCampaign))

	// Folders
	mux.HandleFunc("/api/folders", s.method("POST", s.handleFolderCreate))
	mux.HandleFunc("/api/folders/", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPost:
			s.handleFolderUpdate(w, r)
		case http.MethodDelete:
			s.handleFolderDelete(w, r)
		default:
			http.NotFound(w, r)
		}
	})

	// Maps
	mux.HandleFunc("/api/maps", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			s.handleMapList(w, r)
		case http.MethodPost:
			s.handleMapUpload(w, r)
		default:
			http.NotFound(w, r)
		}
	})
	mux.HandleFunc("/api/maps/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/move") {
			s.method("POST", s.handleMapMove)(w, r)
			return
		}
		s.method("DELETE", s.handleMapDelete)(w, r)
	})

	// Admin
	mux.HandleFunc("/api/admin/accounts", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			s.handleAdminListAccounts(w, r)
		case http.MethodPost:
			s.handleAdminCreateAccount(w, r)
		default:
			http.NotFound(w, r)
		}
	})
	mux.HandleFunc("/api/admin/accounts/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/upload") {
			s.handleAdminSetUpload(w, r)
			return
		}
		s.handleAdminRevokeAccount(w, r)
	})

	// WebRTC signalling (SSE listen + POST)
	mux.HandleFunc("/api/signal/dm/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			s.handleSignalDMListen(w, r)
		} else if r.Method == http.MethodPost {
			s.handleSignalDMPost(w, r)
		} else {
			http.NotFound(w, r)
		}
	})
	mux.HandleFunc("/api/signal/table/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			s.handleSignalTableListen(w, r)
		} else if r.Method == http.MethodPost {
			s.handleSignalTablePost(w, r)
		} else {
			http.NotFound(w, r)
		}
	})

	return cors(mux, s.cfg.AllowedOrigins)
}

func (s *srv) ListenAndServe() error {
	addr := fmt.Sprintf(":%d", s.cfg.Port)
	log.Printf("cartomancer listening on %s", addr)
	return http.ListenAndServe(addr, s.Handler())
}

func (s *srv) method(m string, h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != m {
			http.NotFound(w, r)
			return
		}
		h(w, r)
	}
}

func cors(h http.Handler, origins []string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		allowed := len(origins) == 0
		for _, o := range origins {
			if o == "*" || o == origin {
				allowed = true
				break
			}
		}
		if allowed && origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type,X-Account-Key,X-Admin-Key")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		h.ServeHTTP(w, r)
	})
}
