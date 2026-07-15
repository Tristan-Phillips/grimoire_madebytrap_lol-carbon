package images

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/disintegration/imaging"
	_ "golang.org/x/image/webp"
)

// Ensure standard decoders are registered (imaging imports these too, but be explicit).
var _ = jpeg.Decode
var _ = png.Decode

type MapMeta struct {
	ID           string    `json:"id"`
	OriginalName string    `json:"original_name"`
	Width        int       `json:"width"`
	Height       int       `json:"height"`
	FileFull     string    `json:"file_full"`
	FileMed      string    `json:"file_med"`
	FileThumb    string    `json:"file_thumb"`
	UploadedAt   time.Time `json:"uploaded_at"`
	AccountID    string    `json:"account_id"`
	FolderID     string    `json:"folder_id"`
}

// Folder is a shared, nestable container for maps. ParentID == "" is root.
type Folder struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	ParentID string `json:"parent_id"`
}

type Library struct {
	Maps    []MapMeta `json:"maps"`
	Folders []Folder  `json:"folders"`
}

func randID() string {
	b := make([]byte, 8)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// NewID returns a fresh random hex id (used for folders).
func NewID() string { return randID() }

func ProcessUpload(src io.Reader, originalName, accountID, mapsDir string) (MapMeta, error) {
	img, err := imaging.Decode(src, imaging.AutoOrientation(true))
	if err != nil {
		return MapMeta{}, fmt.Errorf("decode image: %w", err)
	}

	id := randID()
	dir := filepath.Join(mapsDir, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return MapMeta{}, err
	}

	bounds := img.Bounds()
	w, h := bounds.Dx(), bounds.Dy()

	// Full resolution
	fullPath := filepath.Join(dir, "full.jpg")
	if err := imaging.Save(img, fullPath, imaging.JPEGQuality(92)); err != nil {
		return MapMeta{}, fmt.Errorf("save full: %w", err)
	}

	// Medium (max 1920 on longest side)
	med := imaging.Fit(img, 1920, 1920, imaging.Lanczos)
	medPath := filepath.Join(dir, "med.jpg")
	if err := imaging.Save(med, medPath, imaging.JPEGQuality(88)); err != nil {
		return MapMeta{}, fmt.Errorf("save med: %w", err)
	}

	// Thumbnail (max 400 on longest side)
	thumb := imaging.Fit(img, 400, 400, imaging.Lanczos)
	thumbPath := filepath.Join(dir, "thumb.jpg")
	if err := imaging.Save(thumb, thumbPath, imaging.JPEGQuality(82)); err != nil {
		return MapMeta{}, fmt.Errorf("save thumb: %w", err)
	}

	return MapMeta{
		ID:           id,
		OriginalName: originalName,
		Width:        w,
		Height:       h,
		FileFull:     id + "/full.jpg",
		FileMed:      id + "/med.jpg",
		FileThumb:    id + "/thumb.jpg",
		UploadedAt:   time.Now().UTC(),
		AccountID:    accountID,
	}, nil
}

func LoadLibrary(path string) (*Library, error) {
	f, err := os.Open(path)
	if os.IsNotExist(err) {
		return &Library{Maps: []MapMeta{}, Folders: []Folder{}}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var lib Library
	if err := json.NewDecoder(f).Decode(&lib); err != nil {
		return nil, err
	}
	if lib.Maps == nil {
		lib.Maps = []MapMeta{}
	}
	if lib.Folders == nil {
		lib.Folders = []Folder{}
	}
	return &lib, nil
}

func SaveLibrary(path string, lib *Library) error {
	b, err := json.MarshalIndent(lib, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}
