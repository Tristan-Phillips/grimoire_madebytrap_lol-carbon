// Command onboard bulk-imports a directory tree of map images into the
// grimoire library. It mirrors the source folder structure into the library's
// shared folder tree and generates the full/med/thumb derivatives the site
// serves — reusing the exact same pipeline as an interactive upload.
//
// It is idempotent (a ledger records what has been processed, so re-runs only
// pick up new/changed files), resumable (incremental atomic saves + graceful
// SIGINT), and configurable, so it stays useful for every future batch.
//
// SAFE FLOW: the server reads maps.json only at startup and rewrites it on its
// own actions (uploads/moves). Run this while the container is STOPPED, then
// start it — the new maps appear on the next boot with no race. Running it
// against a live server risks one side clobbering the other's maps.json write.
//
//	go run ./helper            # from the grimoire/ dir, with defaults
//	go run ./helper -dry-run   # preview folders + counts, change nothing
//	go run ./helper -src data/maps/onboarding -under "Onboarding 2026"
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"cartomancer/internal/images"
)

type config struct {
	src        string
	mapsDir    string
	libPath    string
	ledgerPath string
	account    string
	under      string
	exts       map[string]bool
	converter  string // resolved external transcoder (e.g. magick), "" if none
	concurrency int
	saveEvery  int
	stripExt   bool
	force      bool
	dryRun     bool
}

type ledgerEntry struct {
	MapID   string `json:"map_id"`
	Size    int64  `json:"size"`
	ModTime int64  `json:"mtime"`
}

type ledger struct {
	Entries map[string]ledgerEntry `json:"entries"`
}

// job is one image queued for processing.
type job struct {
	abs      string
	rel      string // source-relative, slash-separated (ledger key)
	folderID string
	name     string // display name (original_name)
	size     int64
	mtime    int64
}

type result struct {
	rel   string
	size  int64
	mtime int64
	meta  images.MapMeta
	err   error
}

func main() {
	log.SetFlags(0)
	cfg := parseFlags()

	if err := run(cfg); err != nil {
		log.Fatalf("onboard: %v", err)
	}
}

func parseFlags() config {
	var (
		src     = flag.String("src", "data/maps/onboarding", "source tree of images to import")
		mapsDir = flag.String("maps-dir", "data/maps", "output maps dir (where <id>/{full,med,thumb}.jpg are written)")
		lib     = flag.String("lib", "data/maps.json", "library metadata file to merge into")
		ledger  = flag.String("ledger", "data/onboarding-ledger.json", "processed-file ledger (idempotency/resume)")
		account = flag.String("account", "onboarding", "account_id stamped on imported maps")
		under   = flag.String("under", "", "optional parent folder path to nest everything under (e.g. \"Onboarding/2026\")")
		exts    = flag.String("ext", ".webp,.png,.jpg,.jpeg", "comma-separated image extensions to import")
		conv    = flag.String("convert", "auto", "external transcoder for formats the Go decoder can't read (e.g. extended/VP8X webp). \"auto\" finds magick/convert; \"none\" disables; or give a binary name/path")
		conc    = flag.Int("concurrency", defaultConcurrency(), "parallel image workers")
		save    = flag.Int("save-every", 50, "flush library + ledger to disk every N processed images")
		keepExt = flag.Bool("keep-ext", false, "keep the file extension in the map's display name")
		force   = flag.Bool("force", false, "reprocess every file, ignoring the ledger")
		dry     = flag.Bool("dry-run", false, "scan and report only; write nothing")
	)
	flag.Parse()

	set := map[string]bool{}
	for _, e := range strings.Split(*exts, ",") {
		e = strings.ToLower(strings.TrimSpace(e))
		if e != "" {
			if !strings.HasPrefix(e, ".") {
				e = "." + e
			}
			set[e] = true
		}
	}
	c := *conc
	if c < 1 {
		c = 1
	}
	return config{
		src: *src, mapsDir: *mapsDir, libPath: *lib, ledgerPath: *ledger,
		account: *account, under: *under, exts: set, converter: resolveConverter(*conv),
		concurrency: c, saveEvery: *save, stripExt: !*keepExt,
		force: *force, dryRun: *dry,
	}
}

// resolveConverter turns the -convert spec into an absolute binary path, or ""
// if disabled / unavailable.
func resolveConverter(spec string) string {
	if spec == "" || spec == "none" {
		return ""
	}
	if spec != "auto" {
		if p, err := exec.LookPath(spec); err == nil {
			return p
		}
		return ""
	}
	for _, c := range []string{"magick", "convert"} {
		if p, err := exec.LookPath(c); err == nil {
			return p
		}
	}
	return ""
}

func defaultConcurrency() int {
	n := 4
	return n
}

func run(cfg config) error {
	info, err := os.Stat(cfg.src)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("source %q is not a directory", cfg.src)
	}
	if err := os.MkdirAll(cfg.mapsDir, 0o755); err != nil {
		return err
	}

	lib, err := images.LoadLibrary(cfg.libPath)
	if err != nil {
		return fmt.Errorf("load library: %w", err)
	}
	led := loadLedger(cfg.ledgerPath)

	// Folder index keyed by parentID + "\x00" + name → folder id, seeded with
	// whatever folders already exist so we reuse rather than duplicate.
	idx := map[string]string{}
	for _, f := range lib.Folders {
		idx[f.ParentID+"\x00"+f.Name] = f.ID
	}

	base := ""
	if cfg.under != "" {
		base = ensureChain(lib, idx, "", splitSegs(cfg.under))
	}

	// Scan: create the folder tree and build the job list.
	var jobs []job
	skipped, newFolders := 0, len(lib.Folders)
	walkErr := filepath.WalkDir(cfg.src, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		name := d.Name()
		if path != cfg.src && strings.HasPrefix(name, ".") {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if !cfg.exts[strings.ToLower(filepath.Ext(name))] {
			return nil
		}
		rel, _ := filepath.Rel(cfg.src, path)
		rel = filepath.ToSlash(rel)
		fi, e := d.Info()
		if e != nil {
			return e
		}

		// Folder chain = the directories between src and the file.
		dirSegs := splitSegs(filepath.ToSlash(filepath.Dir(rel)))
		folderID := ensureChain(lib, idx, base, dirSegs)

		display := name
		if cfg.stripExt {
			display = strings.TrimSuffix(display, filepath.Ext(display))
		}

		if !cfg.force && alreadyDone(cfg, led, rel, fi.Size(), fi.ModTime().Unix()) {
			skipped++
			return nil
		}
		jobs = append(jobs, job{abs: path, rel: rel, folderID: folderID, name: display, size: fi.Size(), mtime: fi.ModTime().Unix()})
		return nil
	})
	if walkErr != nil {
		return fmt.Errorf("scan: %w", walkErr)
	}
	newFolders = len(lib.Folders) - newFolders

	fmt.Printf("source:       %s\n", cfg.src)
	fmt.Printf("to process:   %d images\n", len(jobs))
	fmt.Printf("skipped:      %d (already in ledger)\n", skipped)
	fmt.Printf("new folders:  %d\n", newFolders)
	if base != "" {
		fmt.Printf("under:        %s\n", cfg.under)
	}
	if cfg.converter != "" {
		fmt.Printf("transcoder:   %s (fallback for VP8X webp etc.)\n", cfg.converter)
	} else {
		fmt.Printf("transcoder:   none — inputs the Go decoder can't read will fail (install ImageMagick or pass -convert)\n")
	}

	if cfg.dryRun {
		fmt.Println("\n[dry-run] no changes written.")
		printFolderPreview(lib, base)
		return nil
	}
	if len(jobs) == 0 {
		// Folders may still have changed (e.g. empty dirs / --under); persist.
		if newFolders > 0 {
			if err := saveJSON(cfg.libPath, lib); err != nil {
				return err
			}
		}
		fmt.Println("\nnothing to process.")
		return nil
	}

	// Process with a bounded worker pool. Folders are already created; workers
	// only do CPU/IO image work. The collector (this goroutine) is the sole
	// mutator of lib.Maps and the ledger.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	jobCh := make(chan job)
	resCh := make(chan result, cfg.concurrency)
	var wg sync.WaitGroup
	for i := 0; i < cfg.concurrency; i++ {
		wg.Add(1)
		go worker(ctx, cfg, &wg, jobCh, resCh)
	}

	// Feed jobs until done or interrupted.
	go func() {
		defer close(jobCh)
		for _, j := range jobs {
			select {
			case <-ctx.Done():
				return
			case jobCh <- j:
			}
		}
	}()

	go func() { wg.Wait(); close(resCh) }()

	done, failed := 0, 0
	total := len(jobs)
	start := time.Now()
	pending := 0
	for r := range resCh {
		if r.err != nil {
			failed++
			log.Printf("FAIL %s: %v", r.rel, r.err)
			continue
		}
		r.meta.FolderID = jobFolder(jobs, r.rel)
		lib.Maps = append(lib.Maps, r.meta)
		led.Entries[r.rel] = ledgerEntry{MapID: r.meta.ID, Size: r.size, ModTime: r.mtime}
		done++
		pending++
		if done%25 == 0 || done == total {
			fmt.Printf("\r  processed %d/%d  (failed %d)   ", done, total, failed)
		}
		if pending >= cfg.saveEvery {
			if err := flush(cfg, lib, led); err != nil {
				return fmt.Errorf("flush: %w", err)
			}
			pending = 0
		}
	}
	fmt.Println()

	if err := flush(cfg, lib, led); err != nil {
		return fmt.Errorf("final flush: %w", err)
	}

	if ctx.Err() != nil {
		fmt.Printf("\ninterrupted — progress saved. processed %d, failed %d in %s\n", done, failed, time.Since(start).Round(time.Second))
		fmt.Println("re-run the same command to resume.")
		return nil
	}
	fmt.Printf("\ndone: %d imported, %d failed, %d folders, in %s\n", done, failed, newFolders, time.Since(start).Round(time.Second))
	fmt.Println("restart the container to load the new maps on the site.")
	return nil
}

func worker(ctx context.Context, cfg config, wg *sync.WaitGroup, in <-chan job, out chan<- result) {
	defer wg.Done()
	for j := range in {
		if ctx.Err() != nil {
			return
		}
		out <- process(cfg, j)
	}
}

func process(cfg config, j job) result {
	meta, err := encodeFrom(cfg, j.abs, j.name)
	return result{rel: j.rel, size: j.size, mtime: j.mtime, meta: meta, err: err}
}

// encodeFrom runs the standard pipeline, falling back to an external
// transcoder (magick) for inputs the pure-Go decoder rejects — e.g. extended
// (VP8X) webp. The decode is the first step in ProcessUpload, so a decode
// failure leaves no partial output to clean up.
func encodeFrom(cfg config, path, name string) (images.MapMeta, error) {
	f, err := os.Open(path)
	if err != nil {
		return images.MapMeta{}, err
	}
	meta, err := images.ProcessUpload(f, name, cfg.account, cfg.mapsDir)
	f.Close()
	if err == nil {
		return meta, nil
	}
	if cfg.converter == "" || !strings.Contains(err.Error(), "decode image") {
		return images.MapMeta{}, err
	}

	tmp, terr := os.CreateTemp("", "onboard-*.png")
	if terr != nil {
		return images.MapMeta{}, err
	}
	tmpPath := tmp.Name()
	tmp.Close()
	defer os.Remove(tmpPath)

	// ImageMagick: `<bin> <input> <output>`; PNG temp keeps the transcode
	// lossless so only ProcessUpload's final JPEG step is lossy.
	if out, cerr := exec.Command(cfg.converter, path, tmpPath).CombinedOutput(); cerr != nil {
		return images.MapMeta{}, fmt.Errorf("transcode failed: %v: %s", cerr, strings.TrimSpace(string(out)))
	}
	tf, oerr := os.Open(tmpPath)
	if oerr != nil {
		return images.MapMeta{}, oerr
	}
	defer tf.Close()
	return images.ProcessUpload(tf, name, cfg.account, cfg.mapsDir)
}

// ── folders ───────────────────────────────────────────────────────

func ensureFolder(lib *images.Library, idx map[string]string, parentID, name string) string {
	key := parentID + "\x00" + name
	if id, ok := idx[key]; ok {
		return id
	}
	f := images.Folder{ID: images.NewID(), Name: name, ParentID: parentID}
	lib.Folders = append(lib.Folders, f)
	idx[key] = f.ID
	return f.ID
}

func ensureChain(lib *images.Library, idx map[string]string, base string, segs []string) string {
	cur := base
	for _, s := range segs {
		cur = ensureFolder(lib, idx, cur, s)
	}
	return cur
}

func splitSegs(p string) []string {
	p = filepath.ToSlash(strings.TrimSpace(p))
	if p == "" || p == "." {
		return nil
	}
	var out []string
	for _, s := range strings.Split(p, "/") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func jobFolder(jobs []job, rel string) string {
	for i := range jobs {
		if jobs[i].rel == rel {
			return jobs[i].folderID
		}
	}
	return ""
}

// ── ledger / persistence ──────────────────────────────────────────

func alreadyDone(cfg config, led *ledger, rel string, size, mtime int64) bool {
	e, ok := led.Entries[rel]
	if !ok || e.Size != size || e.ModTime != mtime {
		return false
	}
	// Confirm the derivatives still exist on disk.
	if _, err := os.Stat(filepath.Join(cfg.mapsDir, e.MapID, "thumb.jpg")); err != nil {
		return false
	}
	return true
}

func loadLedger(path string) *ledger {
	l := &ledger{Entries: map[string]ledgerEntry{}}
	b, err := os.ReadFile(path)
	if err != nil {
		return l
	}
	if err := json.Unmarshal(b, l); err != nil || l.Entries == nil {
		l.Entries = map[string]ledgerEntry{}
	}
	return l
}

// saveJSON writes v atomically (temp file + rename) so a crash mid-write can
// never corrupt maps.json or the ledger.
func saveJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func flush(cfg config, lib *images.Library, led *ledger) error {
	if err := saveJSON(cfg.libPath, lib); err != nil {
		return err
	}
	return saveJSON(cfg.ledgerPath, led)
}

func printFolderPreview(lib *images.Library, base string) {
	paths := []string{}
	byID := map[string]images.Folder{}
	for _, f := range lib.Folders {
		byID[f.ID] = f
	}
	for _, f := range lib.Folders {
		segs := []string{f.Name}
		cur := f.ParentID
		for cur != "" {
			p, ok := byID[cur]
			if !ok {
				break
			}
			segs = append([]string{p.Name}, segs...)
			cur = p.ParentID
		}
		paths = append(paths, strings.Join(segs, "/"))
	}
	sort.Strings(paths)
	fmt.Printf("\nfolder tree (%d):\n", len(paths))
	for i, p := range paths {
		if i >= 40 {
			fmt.Printf("  … and %d more\n", len(paths)-40)
			break
		}
		fmt.Printf("  %s\n", p)
	}
}
