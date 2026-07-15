package server

import (
	"encoding/json"
	"os"
	"path/filepath"
)

type Config struct {
	Port           int      `json:"port"`
	BaseURL        string   `json:"base_url"`
	DataDir        string   `json:"data_dir"`
	StaticDirPath  string   `json:"static_dir"`
	AdminKey       string   `json:"admin_key"`
	SessionTTLHrs  int      `json:"session_ttl_hours"`
	MapMaxMB       int      `json:"map_max_mb"`
	AllowedOrigins []string `json:"allowed_origins"`
}

func LoadConfig(path string) (*Config, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var cfg Config
	if err := json.NewDecoder(f).Decode(&cfg); err != nil {
		return nil, err
	}
	if cfg.Port == 0 {
		cfg.Port = 8082
	}
	if cfg.SessionTTLHrs == 0 {
		cfg.SessionTTLHrs = 24
	}
	if cfg.MapMaxMB == 0 {
		cfg.MapMaxMB = 30
	}
	// Admin key comes from the environment (.env) and overrides the file,
	// keeping the secret out of committed config.json.
	if k := os.Getenv("GRIMOIRE_ADMIN_KEY"); k != "" {
		cfg.AdminKey = k
	}
	return &cfg, nil
}

func (c *Config) AccountsPath() string { return filepath.Join(c.DataDir, "accounts.json") }
func (c *Config) MapsMetaPath() string  { return filepath.Join(c.DataDir, "maps.json") }
func (c *Config) MapsDir() string       { return filepath.Join(c.DataDir, "maps") }
func (c *Config) SessionsDir() string   { return filepath.Join(c.DataDir, "sessions") }
func (c *Config) StaticDir() string     { return c.StaticDirPath }
