# Vinyl Archive & Management

A self-hosted **Discogs Vinyl Collection Dashboard & Public Static Showcase** built with **FastAPI**, **SQLite**, **React + TypeScript + Tailwind CSS**, and **Recharts** — designed around a **Warm Analog Listening Room** aesthetic with physical walnut shelves, procedural multi-LP vinyl rendering, interactive disc inspection, financial bookkeeping, and a zero-API static showcase mode for sharing your collection publicly.

Packaged as a single multi-stage Docker container published to GHCR, with zero hardcoded secrets, usernames, or private host paths.

![Walnut Record Shelf with Proportional 7-inch and 12-inch Sleeves](docs/screenshots/shelf.webp)

---

## Visual Tour

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Gatefold Detail &amp; Multi-LP Box Sets</strong><br />
      Cover-extracted album-world gradients, cover-matched 3D box thickness, fanned spinning vinyls across 12 pressing finishes, and per-disc tracklist switching.<br /><br />
      <img src="docs/screenshots/gatefold-detail.webp" alt="Gatefold detail view of a 6LP Galaxy Box Set" />
    </td>
    <td width="50%" valign="top">
      <strong>Interactive Disc Inspection (Click or Drag)</strong><br />
      Pull any LP out to the foreground by clicking or dragging; focus switches directly to that disc's sides and tracks while neighboring discs stay layered behind.<br /><br />
      <img src="docs/screenshots/disc-focus.webp" alt="Disc-focused inspection of an 8LP splatter box set" />
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <strong>Mobile Disc-Focused Bottom Sheet</strong><br />
      Compact mobile chrome collapse with an album-world gradient tracklist sheet and touch-priority disc drag.<br /><br />
      <img src="docs/screenshots/mobile-focus.webp" alt="Mobile disc-focused tracklist sheet" width="320" />
    </td>
  </tr>
</table>

---

## Highlights & Features

### Collection & Walnut Record Shelves (`#/`)
- **Warm Analog Listening Room UI:** Tactile walnut planks with overhead jacket lighting, proportional sleeve sizing (**12"**, **10"**, and **7"** singles resting flush on the shelf while mixed `2LP + bonus 7"` sets stay full 12" size), and a compact sortable table toggle.
- **Coupled-Carousel Grouping:** Switch smoothly between **All**, **By Franchise** (AI-assisted or manual Anime / Game / Movie / TV / Other grouping), and **By Artist** with animated shelf sweeps and synchronized walnut plank motion.
- **Instant Navigation:** Sticky search & filter bar (`/` or `⌘K` / `Ctrl+K` across title, artist, label, catalog #, tracklist, and notes), multi-facet filters (Style, Franchise, Artist, Genre, Format, Retailer, Purchase / Receipt status, Rating), and a floating **↑ Top** button.
- **High-Resolution Cover Upgrades:** Built-in cover picker with MusicBrainz/Cover Art Archive & custom URL search, local cover caching, automatic aspect/resolution audit, and color palette extraction.

### Interactive Gatefold Album Detail (`#/release/<id>`)
- **12 Procedural Vinyl Pressing Finishes** rendered off the main thread in a priority **Web Worker** pool:
  - *Classic Black*, *Solid*, *Translucent / Clear*, *Splatter*, *Swirl / Marble*, *Striped*, *Smoke / Haze*, *Split (Half/Half)*, *Metallic*, *Galaxy*, *Liquid / Oil Fill* (with live gravity & drag slosh physics), and *Picture Disc* (full-bleed cover art under pressed grooves).
- **Physical Packaging & Motion:** Weight-ordered FLIP open/close animations (`1LP` → `2LP` → `3LP` → `Box Set`), cover-matched 3D box thickness, 4-beat sibling album switching (`←` / `→`), click-or-drag disc pull-out & return, and manual per-disc pressing visual overrides.
- **Integrated Collector Management (`Manage & Ledger` tab):**
  - Local purchase ledger with retailer autocomplete and built-in **FX & proportional shipping split calculator**.
  - Live **Discogs** editing (5-star rating, Media & Sleeve condition, Folder move, Notes, and Remove with confirmation).
  - Per-release **Price History** chart with paid reference line, archived receipts viewer, tracklist, and video links.

### Zero-API Public Static Showcase (`SHOWCASE_EXPORT_DIR`)
Share your collection publicly without exposing FastAPI, SQLite, Discogs tokens, or financial data:
- **Strict Allowlist Exporter:** Exports only public catalog metadata (title, artists, year, genres, styles, labels, formats, cached HD covers, extracted palettes, franchises, pressing overrides, tracklist, videos). All prices, valuations, receipts, notes, conditions, ratings, `date_added`, wantlist, and preorders are stripped at export time.
- **Standalone Static Bundle (`dist-showcase/`):** Built as a separate Vite entry (`~350 kB` JS, CI-verified **0 `/api/` references**) that fetches a single static `./data/collection.json` and `./covers/*`.
- **Automatic Refresh:** Debounced atomic exports run on startup and whenever your collection, covers, franchises, or pressing overrides change — plus an on-demand **Rebuild Now** button in Settings.
- **Hard Container Isolation:** Serve the exported folder via a minimal read-only `nginx:alpine` sidecar (or static host) with zero secrets, zero DB mounts, and `/api/` returning `404`. Set `SHOWCASE_GITHUB_URL` to display an optional source link in the showcase header and footer.

### Portfolio, Purchases, Wantlist & Settings
- **Portfolio (`#/stats`):** Total Cost, 4-tier fallback valuation (ignoring junk placeholder listings), Discogs official Min/Median/Max, Net Gain/Loss, interactive **Portfolio Value Over Time** chart (`30D` / `90D` / `1Y` / `ALL`), Top Winners & Losers, and breakdowns by Style, Retailer, Release Year, Format, Genre, and Monthly Spend.
- **Purchases (`#/purchases`):**
  - **Inbox & Receipt Intake:** Persistent background AI intake queue supporting multi-file screenshots and PDFs (OpenRouter vision/PDF), structured order extraction, inline item editing, multi-record bundle splitting, and local receipt archiving.
  - **Preorders & Unassigned Purchases:** Full CRUD with *Arrived → Link Release* and *Match to Release*.
- **Wantlist (`#/wantlist`):** Tiered lowest-price monitoring (`High` 5 min, `Normal` 30 min, `Paused` daily sync), in-app deal alerts (`target_hit`, `back_in_stock`, `price_drop`, `new_low`) with cooldown deduplication, and change-only price history charts.
- **Settings (`#/settings`):** Manual Light Sync, Refresh All Prices, Full Sync, configurable Price Refresh Cadence (`daily` / `weekly` / `rolling`), editable FX rates, Static Showcase Export status/rebuild, and one-click JSON/CSV backups.

---

## Architecture

### Runtime Architecture (Private Dashboard + Optional Public Static Showcase)

```mermaid
flowchart TB
    Owner["Collector (LAN / VPN)"]
    Friends["Public Visitors (Optional)"]
    Proxy["Reverse Proxy (TLS + LAN ACL for Dashboard / Public for Showcase)"]
    Discogs["Discogs REST API v2 (60 req/min sliding window)"]

    subgraph Host["Docker Host"]
        subgraph AppContainer["vinyl-dashboard Container (:7577 -> :8000)"]
            SPA["Main React + TS + Recharts SPA"]
            API["FastAPI Routers (/api/collection, /stats, /purchases, /wantlist, /covers, /series, /sync, /health)"]
            Services["SyncService · WantlistMonitor · TriageQueue · ShowcaseExporter"]
        end

        subgraph ShowcaseContainer["Optional vinyl-showcase Sidecar (nginx:alpine, :7578 -> :80)"]
            StaticSite["Zero-API Static Showcase (index.html + assets + covers + collection.json)"]
        end

        DB[("SQLite WAL: /data/vinyl.db")]
        ExportDir[("Allowlisted Static Export: /data/showcase-site")]
        Secret[("Read-Only Secrets: /run/secrets/*.env")]
    end

    Owner -->|"HTTPS (Private)"| Proxy
    Friends -->|"HTTPS (Public)"| Proxy
    Proxy -->|"HTTP :7577"| SPA
    Proxy -->|"HTTP :7578 (Static Only)"| StaticSite

    SPA -.->|"Same-origin /api/*"| API
    API --> Services
    Services -->|"Discogs API"| Discogs
    Services --> DB
    Services -->|"Atomic allowlisted write"| ExportDir
    ExportDir -.->|"Mounted :ro (zero DB / zero secrets)"| StaticSite
    Secret -.->|"Mounted :ro"| AppContainer
```

#### SQLite Data Separation
- **Discogs-synced cache (refreshed on sync):** `releases`, `wantlist` (upserts preserve tracked prices), `collection_folders`, `collection_fields`.
- **User-owned source of truth (never overwritten by sync):** `purchases`, `receipts`, `receipt_links`, `preorders`, `unassigned_purchases`, `cover_overrides`, `cover_palettes`, `pressing_overrides`, `release_series`, `wantlist_watch`, `settings`.
- **Time-series & logs:** `price_snapshots`, `portfolio_snapshots`, `wantlist_price_events`, `wantlist_alerts`, `sync_runs`.

### CI/CD & Auto-Deployment

```mermaid
flowchart LR
    Dev["Feature Branch & PR"] -->|"Push / PR"| GH["GitHub: WIIASD/vinyl-management"]

    subgraph Actions["GitHub Actions (.github/workflows/ci.yml)"]
        BE["backend: ruff + pytest"]
        FE["frontend: tsc + vitest + build + zero-API showcase check"]
        INT["docker-integration: multi-stage build + mock Discogs + CSRF smoke test"]
        PUB["publish (main & v* tags only)"]
    end

    GH --> BE
    GH --> FE
    BE --> INT
    FE --> INT
    INT --> PUB

    PUB -->|"Push :latest & :sha-*"| GHCR["GHCR: ghcr.io/wiiasd/vinyl-management"]
    GHCR -->|"Pull & Redeploy / Watchtower"| Live["Running Container"]
```

---

## Configuration

All secrets and paths are supplied at runtime via environment variables or mounted `.env` files. See [.env.example](.env.example).

| Variable | Description | Default |
| :--- | :--- | :--- |
| `DISCOGS_TOKEN` | Discogs Personal Access Token | — |
| `DISCOGS_ENV_FILE` | Path to read-only `.env` file providing `DISCOGS_TOKEN` | — |
| `DISCOGS_USERNAME` | Optional Discogs username (auto-discovered via `/oauth/identity` if omitted) | auto |
| `DISCOGS_API_BASE` | Optional Discogs API base URL (override for testing) | `https://api.discogs.com` |
| `DATA_DIR` | Directory holding `vinyl.db`, cached `covers/`, `receipts/`, and optional showcase export | `./data` |
| `LEGACY_VINYL_DIR` | Optional read-only path to legacy JSON/JSONL files for one-time auto-import | — |
| `IMAGE_TAG` | Container image reference | `ghcr.io/wiiasd/vinyl-management:latest` |
| `PORT` | Host port mapped to container port `8000` | `7577` |
| `TZ` | Timezone for scheduled syncs | `UTC` |
| `ENABLE_SCHEDULER` | Enable background daily sync scheduler | `true` |
| `SHOWCASE_EXPORT_DIR` | Enable automatic zero-API static showcase export to this directory (e.g. `/data/showcase-site`) | disabled |
| `SHOWCASE_TITLE` | Heading title shown in the static public showcase | `Vinyl Archive` |
| `SHOWCASE_GITHUB_URL` | Optional `https://` GitHub repository or profile link shown in the static showcase header/footer | — |
| `SHOWCASE_DIST_DIR` | Built static showcase template directory inside the container | `/app/showcase-dist` |
| `VINYL_AUTH_ENV_FILE` | Optional `.env` file supplying `VINYL_AUTH_*` values | — |
| `VINYL_AUTH_USERNAME` | Username for optional session login | `admin` |
| `VINYL_AUTH_PASSWORD_HASH` | PBKDF2 password hash (`pbkdf2_sha256$600000$<salt>$<digest>`) | — |
| `VINYL_AUTH_PASSWORD` | Plaintext password fallback (prefer `VINYL_AUTH_PASSWORD_HASH`) | — |
| `VINYL_AUTH_TOKEN` | Optional Bearer API token for scripts/automation | — |
| `VINYL_AUTH_TRUSTED_HEADER` | Optional reverse-proxy identity header (e.g. `Remote-User`) | — |
| `VINYL_AUTH_SESSION_SECRET` | Session signing secret (auto-persisted to `DATA_DIR/.session_secret` if unset) | auto |
| `VINYL_AUTH_SESSION_TTL_SECONDS` | Session cookie lifetime in seconds | `604800` |
| `VINYL_AUTH_COOKIE_SECURE` | Force cookie `Secure` flag (auto-detected from `X-Forwarded-Proto` if unset) | auto |
| `VINYL_READ_ONLY` | Block all state-mutating API endpoints with HTTP `403` | `false` |
| `VINYL_CSRF_TRUSTED_ORIGINS` | Comma-separated extra trusted origins for CSRF checks | — |
| `LLM_ENV_FILE` | Optional `.env` file providing `LLM_API_KEY` or `OPENROUTER_API_KEY` | — |
| `LLM_API_KEY` | API key for OpenAI-compatible LLM provider (falls back to `OPENROUTER_API_KEY`) | — |
| `LLM_BASE_URL` | API base URL (falls back to `OPENROUTER_API_URL`) | `https://openrouter.ai/api/v1` |
| `LLM_MODEL` | Vision-capable model ID for receipt intake & franchise tagging | `google/gemini-2.5-flash-lite` |
| `LLM_TIMEOUT_SECONDS` | Request timeout in seconds for LLM API calls | `45` |

---

## Deployment

### Docker Compose
```bash
cp .env.example .env
# Edit .env with DATA_HOST_DIR, DISCOGS_ENV_PATH, and TZ
docker compose up -d
```

To publish the zero-API static showcase alongside your private dashboard, set `SHOWCASE_EXPORT_DIR=/data/showcase-site` (and optionally `SHOWCASE_GITHUB_URL`) on `vinyl-dashboard`, and add a minimal read-only `nginx:alpine` sidecar mounting only the exported `showcase-site` directory `:ro`:

```yaml
  vinyl-showcase:
    image: nginx:alpine
    container_name: vinyl-showcase
    restart: unless-stopped
    security_opt:
      - "no-new-privileges:true"
    ports:
      - "7578:80"
    volumes:
      - ./data/showcase-site:/usr/share/nginx/html:ro
```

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

---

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

### Frontend (Main App & Static Showcase)
```bash
cd frontend
npm install
npm run typecheck
npm test
npm run build
npm run build:showcase
```

### Legacy JSON/JSONL Data Import (Optional, Read-Only)
```bash
backend/.venv/bin/python -m app.services.importer \
  --source /path/to/legacy-vinyl-data \
  --db ./data/vinyl.db
```

---

## Security Notes

- `DISCOGS_TOKEN` and LLM API keys are loaded strictly server-side from environment variables or read-only mounted `.env` files and are never returned in API responses or logs.
- Cross-origin CSRF protection (`Sec-Fetch-Site`, `Origin`, and `Referer` checks) is **always enabled** on state-mutating (`POST`/`PUT`/`PATCH`/`DELETE`) routes, plus double-submit `X-CSRF-Token` validation for cookie sessions.
- Authentication is **opt-in** via `VINYL_AUTH_PASSWORD_HASH`, `VINYL_AUTH_TOKEN`, or `VINYL_AUTH_TRUSTED_HEADER`; set `VINYL_READ_ONLY=true` to disable writes.
- The **private dashboard** is designed for **LAN / VPN** access; use the **zero-API static showcase** (`SHOWCASE_EXPORT_DIR` + `:ro` static server) for public sharing so no database, secrets, or API endpoints are internet-facing.
- See [DESIGN.md](DESIGN.md) for the Warm Analog Listening Room visual system, motion choreography, and showcase privacy boundary.
