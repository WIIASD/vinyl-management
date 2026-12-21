# Vinyl Management

A self-contained **Discogs Vinyl Collection Dashboard** built with **FastAPI**, **SQLite**, **React + TypeScript + Tailwind CSS**, and **Recharts**. Packaged as a single Docker container published to GHCR, with zero hardcoded secrets, usernames, or host paths.

## Features

Five focused views synced with the URL hash:

- **Collection (`#/`) — Sleeve Grid & Compact Table**
  - Responsive album-art shelf grid with peeking vinyl effect and compact sortable table toggle.
  - Instant search (`/` or `⌘K` / `Ctrl+K`) across title, artist, label, catalog #, tracklist, and notes.
  - Multi-facet filters (Style, Genre, Format/Edition, Retailer, Purchase Status, Rating) and 9 sort modes.
  - **Slide-over Release Detail Drawer** with:
    - Local purchase ledger editor (with retailer autocomplete + built-in **FX & proportional multi-item shipping split calculator**).
    - **Live Discogs editors** (5-star rating, Media & Sleeve Condition dropdowns, Folder move, Notes field, and Remove from Collection with confirmation).
    - Per-release **Price History** chart with paid price reference line, tracklist, and video links.
- **Portfolio (`#/stats`) — Valuation & Breakdowns**
  - Total Cost, 4-Tier Fallback Portfolio Value (ignoring junk listings `<= $2.00`), Real-Time Listings Sum, Discogs Official Min/Median/Max, and Net Gain/Loss.
  - Interactive **Portfolio Value Over Time** chart (`30D` / `90D` / `6M` / `ALL`) with series toggles and flatline annotation.
  - Clickable Top Winners & Losers, plus breakdowns by Style, Retailer, Release Year, Format/Edition, Genre, and Monthly Acquisitions.
- **Purchases (`#/purchases`) — Inbox, Preorders & Unassigned**
  - **Purchase Inbox** surfaces newly synced Discogs releases missing a purchase entry, with deterministic regex suggestions parsed from Discogs notes (USD, CNY, JPY, EUR, GBP + retailer matching).
  - **Missing Purchase Dates Triage** groups priced records lacking a `purchase_date` by retailer, with a persistent background AI queue supporting screenshots and PDF receipts (3-file micro-batches via OpenRouter native PDF/vision support), structured order-detail extraction, and permanent local receipt archiving linked in the release drawer.
  - Full CRUD for **Preorders** (with *Arrived → Link Release*) and **Unassigned Purchases** (with *Match to Release*).
- **Wantlist (`#/wantlist`)**
  - Tiered lowest-price monitoring (`High` 5 min, `Normal` 30 min, `Paused` daily sync only) via Discogs marketplace stats.
  - In-app deal alerts (`target_hit`, `back_in_stock`, `price_drop`, `new_low`) with cooldown deduplication, unread nav badge, and direct lowest-first Marketplace shortcuts.
  - Grid/Table toggle, filters/sorts, 1-click priority cycling, and a slide-over Detail Drawer with watch settings and change-only price-event charts.
- **Settings (`#/settings`)**
  - Manual **Light Sync**, **Refresh All Prices**, and **Full Sync + Prices** controls with live progress bar.
  - Built-in daily scheduler with configurable **Price Refresh Cadence**: `daily` (default), `weekly`, or `rolling` batch.
  - Editable FX rates (`CNY`, `JPY`, `EUR`, `GBP`), placeholder price floor, sync run history log, and one-click **JSON / CSV backups**.

## Architecture

### Runtime Architecture

```mermaid
flowchart TB
    Browser["Browser Client"]
    Proxy["Reverse Proxy (Optional TLS / Auth)"]
    Discogs["Discogs REST API v2 (60 req/min sliding window)"]

    subgraph Host["Docker Host"]
        subgraph Container["vinyl-management Container (7577 -> 8000)"]
            SPA["React + TS + Tailwind + Recharts SPA"]
            API["FastAPI Routers (/api/collection, /stats, /purchases, /wantlist, /sync, /health)"]

            subgraph Services["Backend Services"]
                Sync["SyncService (Daily incremental sync + collection prices)"]
                Monitor["WantlistMonitorService (Tiered poller: High 5m, Normal 30m, Paused daily)"]
                Domain["Valuation Engine, Note Parser, JSON/CSV Importer & Exporter"]
                Client["DiscogsClient (Shared async lock + interactive priority + retry/backoff)"]
            end
        end

        DB[("SQLite WAL: /data/vinyl.db")]
        Secret[("Read-Only Secret: /run/secrets/discogs.env")]
    end

    Browser -->|"HTTPS / HTTP"| Proxy
    Proxy -->|"HTTP :7577"| SPA
    Proxy -->|"HTTP /api/*"| API
    SPA -.->|"Served by FastAPI"| API

    API --> Domain
    API --> Sync
    API --> Monitor
    API -->|"Interactive writes (high priority)"| Client

    Sync --> Client
    Monitor -->|"Background checks (yields to sync & writes)"| Client
    Client -->|"Authorization: Discogs token"| Discogs

    API --> DB
    Sync --> DB
    Monitor --> DB
    Domain --> DB
    Secret -.->|"DISCOGS_TOKEN loaded at startup"| Client
```

#### SQLite Data Separation
- **Discogs-synced cache (refreshed on sync):** `releases`, `wantlist` (metadata upserts preserve tracked prices), `collection_folders`, `collection_fields`.
- **User-owned source of truth (never overwritten by sync):** `purchases` (all-in USD paid incl. shipping and tax), `preorders`, `unassigned_purchases`, `wantlist_watch` (priority tier, target price, notes), `settings`.
- **Time-series & logs:** `price_snapshots` (collection daily), `portfolio_snapshots` (daily totals + official Discogs min/median/max), `wantlist_price_events` (change-only history), `wantlist_alerts` (in-app deal alerts), `sync_runs`.

### CI/CD & Auto-Deployment

```mermaid
flowchart LR
    Dev["Feature Branch & PR"] -->|"Push / PR"| GH["GitHub: WIIASD/vinyl-management"]

    subgraph Actions["GitHub Actions (.github/workflows/ci.yml)"]
        BE["backend: ruff + pytest"]
        FE["frontend: tsc + vitest + vite build"]
        INT["docker-integration: multi-stage build + mock Discogs smoke test"]
        PUB["publish (main & v* tags only)"]
    end

    GH --> BE
    GH --> FE
    BE --> INT
    FE --> INT
    INT --> PUB

    PUB -->|"Push :latest & :sha-*"| GHCR["GHCR: ghcr.io/wiiasd/vinyl-management"]
    GHCR -->|"Auto-pull (Watchtower / Compose)"| Live["Running vinyl-management Container"]
```

## Configuration

All secrets and paths are supplied at runtime via environment variables or a mounted `.env` file. See [.env.example](.env.example).

| Variable | Description | Default |
| :--- | :--- | :--- |
| `DISCOGS_TOKEN` | Discogs Personal Access Token | — |
| `DISCOGS_ENV_FILE` | Path to mounted `.env` file providing `DISCOGS_TOKEN` | — |
| `DISCOGS_USERNAME` | Optional Discogs username (auto-discovered via `/oauth/identity` if omitted) | auto |
| `DISCOGS_API_BASE` | Optional Discogs API base URL (override for testing) | `https://api.discogs.com` |
| `DATA_DIR` | Directory holding `vinyl.db` SQLite database | `./data` |
| `LEGACY_VINYL_DIR` | Optional read-only path to legacy JSON/JSONL files for one-time auto-import | — |
| `IMAGE_TAG` | Container image reference | `ghcr.io/wiiasd/vinyl-management:latest` |
| `PORT` | Host port mapped to container port `8000` | `7577` |
| `TZ` | Timezone for scheduled syncs | `UTC` |
| `ENABLE_SCHEDULER` | Enable background daily sync scheduler | `true` |
| `VINYL_AUTH_ENV_FILE` | Optional `.env` file supplying `VINYL_AUTH_*` values | — |
| `VINYL_AUTH_USERNAME` | Username for optional session login | `admin` |
| `VINYL_AUTH_PASSWORD_HASH` | PBKDF2 password hash (`pbkdf2_sha256$600000$<salt>$<digest>`) | — |
| `VINYL_AUTH_PASSWORD` | Plaintext password fallback (prefer `VINYL_AUTH_PASSWORD_HASH`) | — |
| `VINYL_AUTH_TOKEN` | Optional Bearer API token for scripts/automation | — |
| `VINYL_AUTH_TRUSTED_HEADER` | Optional reverse-proxy identity header (e.g., `Remote-User`) | — |
| `VINYL_AUTH_SESSION_SECRET` | Session signing secret (auto-persisted to `DATA_DIR/.session_secret` if unset) | auto |
| `VINYL_AUTH_SESSION_TTL_SECONDS` | Session cookie lifetime in seconds | `604800` |
| `VINYL_AUTH_COOKIE_SECURE` | Force cookie `Secure` flag (auto-detected from `X-Forwarded-Proto` if unset) | auto |
| `VINYL_READ_ONLY` | Block all state-mutating API endpoints with HTTP `403` | `false` |
| `VINYL_CSRF_TRUSTED_ORIGINS` | Comma-separated extra trusted origins for CSRF checks | — |
| `LLM_ENV_FILE` | Optional `.env` file providing `LLM_API_KEY` or `OPENROUTER_API_KEY` | — |
| `LLM_API_KEY` | API key for OpenAI-compatible LLM provider (falls back to `OPENROUTER_API_KEY`) | — |
| `LLM_BASE_URL` | API base URL (falls back to `OPENROUTER_API_URL`) | `https://openrouter.ai/api/v1` |
| `LLM_MODEL` | Vision-capable model ID used for screenshot date triage | `google/gemini-2.5-flash-lite` |
| `LLM_TIMEOUT_SECONDS` | Request timeout in seconds for LLM API calls | `45` |

## Legacy JSON/JSONL Data Import (Optional, Read-Only)

If migrating from flat-file JSON/JSONL exports (`collection.json`, `purchases_db.json`, `price_history.jsonl`, `wantlist.json`, `pending_preorders.json`, `unassigned_purchases.json`):

```bash
backend/.venv/bin/python -m app.services.importer \
  --source /path/to/legacy-vinyl-data \
  --db ./data/vinyl.db
```

The importer is strictly read-only on `--source` and idempotent (safe to re-run without duplicating preorders, unassigned purchases, or price snapshots).

## CI/CD & Container Workflow

GitHub Actions (`.github/workflows/ci.yml`) runs on every PR and push to `main`:
1. **Backend:** `ruff check` + `pytest`
2. **Frontend:** `tsc --noEmit` + `vitest` + `vite build`
3. **Docker Integration:** builds the multi-stage image and runs `tests/integration/test_container.py` against a mock Discogs server
4. **Publish (`main` & `v*` tags):** pushes `ghcr.io/wiiasd/vinyl-management:latest` (plus `sha-<short>` and semver tags) to GHCR

### Docker Compose Deployment
```bash
cp .env.example .env
# Edit .env with DATA_HOST_DIR, DISCOGS_ENV_PATH, and TZ
docker compose up -d
```

The included Compose file enables Watchtower label opt-in (`com.centurylinklabs.watchtower.enable=true`) so merged images update automatically.

### Portainer Deployment
```bash
PORTAINER_ENDPOINT_ID=2 \
DEPLOY_MODE=ghcr \
DATA_HOST_DIR=/path/to/data \
DISCOGS_ENV_HOST_PATH=/path/to/discogs.env \
TZ_NAME=America/Los_Angeles \
HOST_PORT=7577 \
./scripts/deploy-portainer.sh
```

Set `DEPLOY_MODE=build` to build directly from your local working tree on Portainer during development.

## Local Development

### Backend
```bash
uv venv backend/.venv
uv pip install --python backend/.venv/bin/python -e "backend[dev]"
backend/.venv/bin/ruff check backend/app backend/tests tests/integration
backend/.venv/bin/pytest -v backend/tests
DATA_DIR=./data STATIC_DIR=./frontend/dist DISCOGS_ENV_FILE=/path/to/discogs.env \
  backend/.venv/bin/uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 7577
```

### Frontend
```bash
cd frontend
npm install
npm run typecheck
npm test
npm run build
```

## Security Notes

- `DISCOGS_TOKEN` is loaded strictly server-side from environment variables or a read-only mounted `.env` file and is never returned in API responses or logs.
- Cross-origin CSRF protection (`Sec-Fetch-Site`, `Origin`, and `Referer` checks) is **always enabled** on state-mutating (`POST`/`PUT`/`PATCH`/`DELETE`) API routes, plus double-submit `X-CSRF-Token` validation for cookie sessions.
- Authentication is **opt-in**: configure `VINYL_AUTH_PASSWORD_HASH` (or `VINYL_AUTH_PASSWORD`), `VINYL_AUTH_TOKEN`, or `VINYL_AUTH_TRUSTED_HEADER` (or supply them via `VINYL_AUTH_ENV_FILE`) to require sign-in across `/api/*`. Set `VINYL_READ_ONLY=true` to disable writes.
- Designed for **LAN / VPN-only** access. If exposing externally, enable authentication and place it behind TLS.
