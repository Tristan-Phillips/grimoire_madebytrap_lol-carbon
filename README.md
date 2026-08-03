<div align="center">

# 🐉 grimoire.madebytrap.lol

<img src="https://img.shields.io/badge/Backend-Go-00ADD8?style=for-the-badge&logo=go&logoColor=white" />
<img src="https://img.shields.io/badge/Frontend-Vanilla%20JS-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black" />
<img src="https://img.shields.io/badge/Real--Time-WebSockets-010101?style=for-the-badge&logo=socketdotio&logoColor=white" />
<img src="https://img.shields.io/badge/Deployment-Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white" />

A lightweight, browser-based digital tabletop for running live RPG encounters. 

Paint terrain directly onto a grid, and manually peel back the fog of war. Grimoire is designed specifically for running games in a dim room from a single laptop or tablet acting as the DM's control panel whilst having real time show on an external non-interactable player screen (Ideal for tv mounted-in-table gameplay) delivering a shared board without the overwhelming complexity of heavy Virtual Tabletop (VTT) software.

<img src="img/preview.png" width="720" alt="App overview" />

### 🔗 [**grimoire.madebytrap.lol**](https://grimoire.madebytrap.lol)

</div>

<br>

## Overview

Grimoire acts as a minimalist cartomancer's tool. It strips away the feature bloat found in modern VTTs, focusing entirely on the core necessities of tabletop combat: a responsive shared board, real-time synchronization, and fluid drawing tools. 

Powered by a custom Go backend (module `cartomancer`) and a pure vanilla JavaScript frontend, it strives for a lag-free, zero-dependency experience directly in your browser.

<div align="center">
<img src="img/dm-portal.png" width="720" alt="App overview" />
</div>

---

## Directory Structure

```text
├── main.go               # Application entry point
├── internal/ & helper/   # Core Go server logic and WebSocket handlers
├── static/               # Zero-framework frontend (HTML, CSS, JS)
├── data/                 # Local storage for uploaded maps and session state (gitignored)
├── Dockerfile            # Container build instructions
└── docker-compose.yml    # Production deployment configuration

```

---

## Run Locally

You can execute the application directly via Go, or spin it up inside an isolated container for a cleaner environment.

```sh
# Option 1: Run directly via Go (Development)
go run main.go

# Option 2: Deploy via Docker (Production / Recommended)
docker compose up -d --build

```

*Note: Environment configuration is handled via a `.env` file (which is gitignored to protect secrets). Ensure your environment variables are configured before deploying.*

---

## Licensing

| Scope | License |
| --- | --- |
| Code (Go/HTML/CSS/JS) | [GNU AGPLv3](https://www.gnu.org/licenses/agpl-3.0.en.html) |
| Content (Original Design & Branding) | © Trap, all rights reserved |

> **Data Privacy Note:** Any maps uploaded and session data generated during use are stored locally under the `data/` directory. This runtime data is entirely user-generated, is never tracked by version control, and remains strictly yours. The AGPLv3 license applies exclusively to the underlying source code.

```