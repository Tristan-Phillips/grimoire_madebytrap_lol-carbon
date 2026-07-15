# helper/onboard — bulk map importer

Imports a directory tree of images into the grimoire library, mirroring the
folder structure into the shared folder tree and generating the
`full/med/thumb.jpg` derivatives the site serves. Uses the **same image
pipeline** as an interactive upload, so output displays identically.

It is **idempotent** (a ledger tracks processed files — re-runs only pick up
new/changed files), **resumable** (incremental atomic saves + graceful Ctrl-C),
and fully **configurable**, so it stays useful for every future batch.

## Folder mapping

The source tree maps 1:1 into the library folders:

```
onboarding/docks/fantasy/elven_dock.webp   ->  folder docks › fantasy, map "elven_dock"
onboarding/root_map.webp                    ->  root, map "root_map"
```

Folder display names are the directory names verbatim (spaces/case preserved).
Map display names are the filenames (extension stripped unless `-keep-ext`).
Existing folders are reused by name; nothing is duplicated.

## Safe flow (important)

The server reads `maps.json` only at startup and rewrites it on its own actions
(uploads / moves). To avoid one side clobbering the other's write:

1. **Stop the container.**
2. Run the importer.
3. **Start the container** — the new maps appear on boot.

This is also the cleanest answer to "when do they load on the site": you stage
everything offline, then bring it up once.

## Usage

Run from the `grimoire/` directory (host has the Go toolchain):

```bash
go run ./helper -dry-run          # preview folders + counts, write nothing
go run ./helper                   # import data/maps/onboarding -> data/maps
```

Or build a reusable binary:

```bash
go build -o bin/onboard ./helper
./bin/onboard -dry-run
```

### Flags

| Flag | Default | Meaning |
|---|---|---|
| `-src` | `data/maps/onboarding` | source tree to import |
| `-maps-dir` | `data/maps` | output dir for `<id>/{full,med,thumb}.jpg` |
| `-lib` | `data/maps.json` | library metadata to **merge into** |
| `-ledger` | `data/onboarding-ledger.json` | processed-file ledger |
| `-account` | `onboarding` | `account_id` stamped on imported maps |
| `-under` | (none) | nest everything under a parent folder path, e.g. `-under "Onboarding/2026"` |
| `-ext` | `.webp,.png,.jpg,.jpeg` | extensions to import |
| `-convert` | `auto` | external transcoder for formats the Go decoder can't read (extended/VP8X webp). `auto` finds `magick`/`convert`; `none` disables; or a binary name/path |
| `-concurrency` | `4` | parallel image workers |
| `-save-every` | `50` | flush library + ledger every N images |
| `-keep-ext` | `false` | keep the extension in the map's display name |
| `-force` | `false` | reprocess everything, ignoring the ledger |
| `-dry-run` | `false` | scan and report only |

## Notes for large batches (the ~3000 / 1.5 GB import)

- **Dry-run first** to sanity-check the folder tree.
- The output JPGs add several GB on top of the source — check disk before
  starting.
- Tune `-concurrency` to the box; 4 is a safe default (each worker decodes a
  full image into memory).
- Ctrl-C is safe: in-flight work finishes, progress is saved, and re-running
  the same command resumes.
- The source under `data/maps/onboarding/` is web-served at
  `/maps/onboarding/...`. After verifying the import, delete or move the
  `onboarding/` folder so the raw originals aren't exposed.
- The pure-Go decoder handles JPEG/PNG/simple webp, but **not** extended
  (VP8X) webp — common for AI-generated/upscaled images. The importer
  auto-falls back to ImageMagick (`magick`) for those, so install it
  (`apt install imagemagick` / `apk add imagemagick`) or it'll log those files
  as `FAIL`. Source files are never modified.
- This is a dev/ops tool: it is a separate `package main` and is **not** built
  into the container image (the Dockerfile builds only the root package).
