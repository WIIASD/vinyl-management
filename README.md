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
  - Full CRUD for **Preorders** (with *Arrived → Link Release*) and **Unassigned Purchases** (with *Match to Release*).
- **Wantlist (`#/wantlist`)**
  - Cover-art grid with search/filter/sort, Discogs Marketplace shortcuts, and live Remove from Wantlist.
- **Settings (`#/settings`)**
  - Manual **Light Sync**, **Refresh All Prices**, and **Full Sync + Prices** controls with live progress bar.
  - Built-in daily scheduler with configurable **Price Refresh Cadence**: `daily` (default), `weekly`, or `rolling` batch.
  - Editable FX rates (`CNY`, `JPY`, `EUR`, `GBP`), placeholder price floor, sync run history log, and one-click **JSON / CSV backups**.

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
- Designed for **LAN / VPN-only** access. If exposing externally, place it behind an auth proxy.
