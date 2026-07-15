# grimoire.madebytrap.lol

Browser-based battle map for running tabletop encounters live. Paint terrain
straight onto a grid, drag tokens in real time, pull back fog of war by hand —
one shared board, built for a dim room and a single laptop.

Go backend (module `cartomancer`) + vanilla JS frontend.

## Structure

- `main.go` / `internal/` / `helper/` — the Go server
- `static/` — frontend (HTML/CSS/JS)
- `data/` — uploaded maps + session state (gitignored — runtime data, not source)
- `Dockerfile` / `docker-compose.yml` — deployment

## Run

```sh
go run main.go
# or
docker compose up -d --build
```

Configuration via `.env` (gitignored — see deployment docs for required keys).

## Licensing

- **Code** (Go/HTML/CSS/JS): [GNU AGPLv3](LICENSE).
- **Content** — uploaded maps and session data under `data/` are user-generated
  at runtime, never tracked in this repo. Original design/branding: **©
  Tristan Phillips, all rights reserved.**
