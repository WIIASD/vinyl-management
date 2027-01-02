# Vinyl Archive & Management

A self-hosted **Discogs Vinyl Collection Dashboard & Public Static Showcase** built with **FastAPI**, **SQLite**, **React + TypeScript + Tailwind CSS**, and **Recharts** — designed around a **Warm Analog Listening Room** aesthetic with physical walnut shelves lit by the time of day, procedural multi-LP vinyl rendering, CDs and cassettes drawn as true-scale jewel cases, digipaks, optical discs and tape shells, label photos found on Discogs, interactive disc inspection, **Collector DNA** (interactive Color Spectrum Wheel, 2D Physics Pressing Crate & Shelf Facts), **Apple Music track previews** (or full tracks from your own **Plex** server) with a draggable mini-player, financial bookkeeping, and a zero-API static showcase mode for sharing your collection publicly.

Packaged as a single multi-stage Docker container published to GHCR, with zero hardcoded secrets, usernames, or private host paths.

![Walnut Record Shelf with Proportional Sleeves and Artist Captions](docs/screenshots/shelf.webp)

---

## Visual Tour

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Live Liquid-Filled Vinyl &amp; 3D Disc Flip</strong><br />
      Pull any disc onto center stage and drag to slosh live gravity-reactive liquid inside the grooves, then flip in 3D between sides while the liquid responds in real time.<br /><br />
      <img src="docs/screenshots/liquid-vinyl.webp" alt="Animated demo of a blue liquid-filled magenta transparent LP sloshing and flipping in 3D to Side B" />
    </td>
    <td width="50%" valign="top">
      <strong>Collector DNA — Interactive Physics Pressing Crate</strong><br />
      Drag and fling discs across the 2D physics pile to trigger explosion shockwaves, bounce physics, sibling-album highlight links, and floating record cards.<br /><br />
      <img src="docs/screenshots/physics-crate.webp" alt="Animated demo of flinging discs in the Collector DNA 2D Physics Pressing Crate with sibling links glowing" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Collector DNA — Color Spectrum Wheel</strong><br />
      Explore your collection along a 360° interactive hue wheel switching between filled color swatches, cover art wedges, and vibrant vs. dominant hue modes.<br /><br />
      <img src="docs/screenshots/dna-wheel.webp" alt="Collector DNA Color Spectrum Wheel with an album wedge selected" />
    </td>
    <td width="50%" valign="top">
      <strong>Multi-LP Gatefold &amp; Floating Audio Mini-Player</strong><br />
      Fanned multi-LP metallic marble rendering paired with Apple Music track previews, a draggable spinning vinyl mini-player, and an animated vertical volume fader.<br /><br />
      <img src="docs/screenshots/gatefold-player.webp" alt="3LP gold metallic marble gatefold with active track preview, expanded FloatingVinylPuck mini-player, and vertical volume fader" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Time-of-Day Room Lighting</strong><br />
      The listening room follows your clock: a slate-blue Morning, a honey-gold Afternoon, the warm Evening, and a single-lamp Late Night. Pin one palette from the lamp icon; it works in the public showcase too.<br /><br />
      <img src="docs/screenshots/room-lighting.webp" alt="The same shelf split into four slices lit in the Morning, Afternoon, Evening and Late Night palettes" />
    </td>
    <td width="50%" valign="top">
      <strong>CDs, Cassettes &amp; Singles at True Scale</strong><br />
      Turn on non-vinyl releases and CDs stand in a jewel case or digipak, cassettes in a Norelco case with a J-card, and 7" singles at their real size beside full-size LPs.<br /><br />
      <img src="docs/screenshots/mixed-media-shelf.webp" alt="Walnut shelf mixing LPs, a 3LP box, a 7-inch single, a CD digipak, a CD jewel case and a cassette box at true scale" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Optical Discs &amp; Tape Shells</strong><br />
      CDs pull out as optical discs with a printed label side and a rainbow play side; cassettes lie flat in a landscape case with each tape shell rising out of the top.<br /><br />
      <img src="docs/screenshots/optical-and-tape.webp" alt="A CD pulled out of its case showing the rainbow play side, next to a two-tape cassette box with both shells standing up" />
    </td>
    <td width="50%" valign="top">
      <strong>Label Photos from Discogs, Side by Side</strong><br />
      Round label close-ups found among each release's Discogs photos are drawn on the record: Side A and Side B in order, or the full face of a picture disc. For angled close-ups, the scanner uses the paper rim and spindle hole to straighten the label rather than fitting a whole tilted record inside it. When the label count doesn't match the number of sides, the scanner checks spindle hole size to distinguish a complete set of close-ups from whole records and inserts. Labels that print their side ("SIDE B", "Disc Two Side One") are read with Tesseract OCR and put on that side, even when Discogs lists the photos out of order.<br /><br />
      <img src="docs/screenshots/label-photos.webp" alt="A gold LP shown on Side A and Side B, each with its own photographed center label and a magnified inset" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Mixed Box Sets</strong><br />
      CDs and DVDs packed with the vinyl get their own discs at CD size after the LPs, with the tracklist split by LP, CD and DVD. Box sets of up to 64 discs page through eight at a time.<br /><br />
      <img src="docs/screenshots/mixed-box-set.webp" alt="A deluxe box set fanning out a white LP, a CD and a DVD, with LP 1, CD and DVD tracklist tabs" />
    </td>
    <td width="50%" valign="top">
      <strong>Collector DNA — Shelf Facts &amp; Finish Mix</strong><br />
      Under the physics crate, Shelf Facts estimates shelf width, Kallax cubes and crate weight (or switches to exact counts), above the pressing finish breakdown.<br /><br />
      <img src="docs/screenshots/shelf-facts.webp" alt="Collector DNA crate of colored discs above the Shelf Facts strip and the Vinyl Finish Mix bar" />
    </td>
  </tr>
</table>

<sub>The screenshots in the last three rows use a made-up demo collection.</sub>

---

## Highlights & Features

### Collection & Walnut Record Shelves (`#/`)
- **Shelf sorting:** Use **Sort by** on the dashboard or showcase toolbar. Title and Artist start A–Z; toggle to Z–A to reverse. Artist order ignores leading “The”, “A”, and “An” without changing displayed names. **Artist Last Name** files people by surname (“Lana Del Rey” under Del Rey) and bands named after someone under that person (“Steve Miller Band” under Miller, “Tom Petty And The Heartbreakers” under Petty), while names like “The Beatles” or “Simon & Garfunkel” stay as written. Artists found on MusicBrainz use its sort name, so “Daft Punk” stays under D; for anyone it doesn't know, a two-word band can't be told apart from a person and files under its last word. Each shelf remembers its own order in this browser, even when you clear filters.
- **By Artist:** Groups start in last-name order (A–Z, same rules as above; combined artist shelves file under their first credited artist). Use **Sort artists by** to reverse that, choose **Name** to sort by the name as written, or choose **Record count** (most or fewest matching records first, ties A–Z). **Sort records by** controls the albums inside each group independently.
- **Time-of-Day Room Lighting:** The listening room follows your local clock: a cool slate-blue **Morning**, a honey-gold **Afternoon**, the classic warm **Evening**, and a darker **Late Night** with a single amber lamp and dimmed sleeves. It fades between them gradually. Use the lamp icon in the header to pin one palette or go back to **Auto**. The choice is saved in this browser and works in the public showcase too. Text colours never change, and every palette keeps header text readable.
- **Warm Analog Listening Room UI:** Tactile walnut planks with overhead jacket lighting, proportional sleeve sizing (**12"**, **10"**, and **7"** singles resting flush on the shelf while mixed `2LP + bonus 7"` sets stay full 12" size), sleeve **artist captions** underneath each jacket, **numbered edition** badge stamps, and a compact sortable table toggle displaying cleaned Discogs artist names.
- **Coupled-Carousel Grouping:** Switch smoothly between **All**, **By Franchise** (AI-assisted or manual Anime / Game / Movie / TV / Other grouping with a single-record franchise toggle and Franchise Manager batch **Save all**), and **By Artist** with animated shelf sweeps and synchronized walnut plank motion.
- **Instant Navigation:** Sticky search & filter bar (`/` or `⌘K` / `Ctrl+K` across title, artist, label, catalog #, tracklist, and notes), multi-facet filters (Style, Franchise, Artist, Genre, Media, Format, Edition, Retailer, Purchase / Receipt status, Rating — pick several styles, franchises, artists, genres, media or formats at once), and a floating **↑ Top** button. Grid or table view and the grouping you chose are remembered across reloads.
- **Progressive First-Sync Shelves:** On an empty collection, shelves populate from the Discogs overview before per-release details and prices finish streaming in.
- **High-Resolution Cover Upgrades:** Built-in cover picker with MusicBrainz/Cover Art Archive & custom URL search, local cover caching, automatic aspect/resolution audit, and color palette extraction.
- **Exact pressing photos:** In **Change Cover**, browse the Discogs photos for your specific release and select a front, back, or alternate sleeve to cache as the cover. If the gallery is slow, choose **Cancel** to stop loading. After a timeout or error, choose **Retry loading photos** without leaving the editor. Its **Back Cover** section picks the photo of the sleeve's back, which adds a **Back cover / Front cover** button to the sleeve (or CD/cassette case) controls under the album art that turns the cover over on the dashboard and showcase. Under **Vinyl Pressing Appearance**, choose each LP side and select a center label (or a full-face photo for Picture Disc). Save the override to show it on the dashboard and showcase. Side images load from Discogs; unassigned or unavailable sides use the original rendering. Nothing is written back to Discogs.
- **Gatefold interiors:** In **Release Studio → Sleeve → Gatefold**, choose **Full spread** for a single Discogs scan, or **Two photos** for separate left and right panels. Select each photo, use **Swap sides** if needed, then **Save gatefold**. The **Gatefold** button in the sleeve (or case) controls under the album art opens the spread in the dashboard and static showcase even when the format notes omit it. Close with **Close** or Escape. **Remove Gatefold Interior** clears the entire interior without changing the back cover.
- **Printed inner sleeves:** Pull out an LP with sleeve artwork and choose **Inner sleeve** in the **Disc** controls on the dashboard or static showcase. The viewer opens on that LP; switch LPs or flip between available faces inside the viewer. In **Release Studio → Sleeve → Inner sleeves**, pick a Discogs photo for either face of each LP. **Remove** hides just that face, even after rescans. **Use automatic** releases the override. The gallery scan looks for complete pairs of square photos grouped with the labels or alternating with each LP's sides. Automatic matches exclude the back cover and both gatefold panels. Gallery order suggests front then back; inserts, incomplete sets and uncertain matches may need a manual pick.
- **Automatic label, disc & shell photos:** In the background, the app scans each release's Discogs photos for round label close-ups, whole records, CD faces and cassette shells. It caches the matches and draws them on the detail stage: Side A and B labels in order for each LP, full faces for picture discs (skipping zoomed-in close-ups when the gallery also shows each side whole), the printed face for each CD, and the shell photo for each tape. Sides you picked under **Vinyl Pressing Appearance** always win, and a vinyl release needs at least a pair of round photos so a lone hype sticker isn't mistaken for a label. Results are refreshed every 30 days, and a refresh that hits a Discogs download error keeps the previous photos and retries later. If a match is wrong, **Use Drawn Art** under the detail stage switches that release back to the drawn labels, discs or shells (and **Use Discogs Photos** brings them back). To turn the scan off everywhere, including the showcase, uncheck **Use label, disc & tape-shell photos from Discogs** in **Settings → General**.

- **Choose artwork:** In **Release Studio**, choose a side, CD or cassette shell, including an empty one. Pick an image from the matching artwork or browse this pressing's Discogs photos. Your choice saves immediately for that position only. Replaced or cleared images stay available to pick again. The magnifier opens a preview with **2×** zoom and panning without changing anything. **Adjust crop** is optional for round artwork.

### Interactive Gatefold Album Detail (`#/release/<id>`) & Audio Previews
- **13 Procedural Vinyl Pressing Finishes** rendered off the main thread in a priority **Web Worker** pool:
  - *Classic Black*, *Solid*, *Translucent / Clear*, *Glow in the Dark*, *Splatter*, *Swirl / Marble*, *Striped*, *Smoke / Haze*, *Split (Half/Half)*, *Metallic*, *Galaxy*, *Liquid / Oil Fill* (with live gravity & drag slosh physics), and *Picture Disc* (full-bleed cover art under pressed grooves).
  - Discogs formats marked `Glow In The Dark`, `Glow-in-the-Dark`, or `GITD` use the stated color or default to pale green. Adjust the body and glow tints under **Manage & Ledger → Vinyl Pressing Appearance**.
- **Audio Previews & Floating Vinyl Mini-Player:** Play Apple Music **30s/90s track previews** with continuous side/disc auto-advance and automatic 3D flip/swap across discs. Playback stays active in a draggable 4-corner spinning vinyl mini-player (`FloatingVinylPuck`) with a corner-aware animated vertical volume fader and mute toggle (`M` shortcut, `localStorage`-persisted volume/mute, automatic mute-only fallback on iOS/iPadOS), plus per-release preview curation and live detail refresh during active first sync. Tuck the mini-player into a half-disc pull-tab at the screen edge (playing or paused) and pull it back out without losing the track or queue.
- **Play on Plex (optional):** When Plex is connected, records that match an album on your Plex server get a **Play on Plex ↗** link that opens the full album in Plex (the Plex app on iOS/iPadOS, Plex Web elsewhere). In the admin app, tracks that match a song in that Plex album play in full from your Plex server instead of the 30-second Apple Music preview.
- **Physical Packaging & Motion:** Weight-ordered FLIP open/close animations (`1LP` → `2LP` → `3LP` → `Box Set`), cover-matched 3D box thickness, 4-beat sibling album switching (`←` / `→`), click-or-drag disc pull-out & return, and manual per-disc pressing visual overrides.
- **Sleeve & disc controls in one place:** A release with a back cover or gatefold has **Sleeve** controls for turning the cover over, opening the gatefold and zooming the visible cover. CDs, cassettes and other non-vinyl releases call the same row **Case**. Pull out a disc to see **Disc** controls for flipping it, zooming its current side and putting it back. Otherwise there's no extra control block.
- **Artwork zoom:** In the dashboard and static showcase, click or tap the front or back cover to enlarge it. If a disc is out, clicking the cover still puts it back. Use the magnifier in **Sleeve**, **Case** or **Disc** to inspect the cover, side photo or drawn label without putting the disc away. Select **2×** for a closer look, **Fit** to reset, and **Close** or Escape to return.
- **Integrated Collector Management (`Manage & Ledger` tab):**
  - Local purchase ledger with retailer autocomplete and built-in **FX & proportional shipping split calculator**.
  - Live **Discogs** editing (5-star rating, Media & Sleeve condition, Folder move, Notes, and Remove with confirmation).
  - Per-release **Price History** chart with paid reference line, archived receipts viewer, tracklist, and video links.

### CDs, Cassettes & Box Sets
- **Vinyl-first, other media on request:** CD-only, cassette, digital and other non-vinyl releases stay off the shelf, Portfolio, and static showcase until you check **Show CDs, cassettes & other non-vinyl releases** in **Settings → General**. A mixed release, such as an LP with a bonus CD, always counts as vinyl. The **Media** filter then narrows the shelf to Vinyl, CD, Cassette, and so on.
- **True-scale cases on the shelf:** CDs stand in a jewel case (booklet behind clear plastic with a hinge) or a card digipak, cassettes in a Norelco case with a J-card, and 7" / 10" records at their real size, all on the same plank as full-size LPs. Shelves that hold only CDs or only cassettes scale the cases up so they stay easy to browse.
- **Optical discs & tape shells on the stage:** CDs, DVDs and Blu-rays pull out as optical discs with a printed label side and a rainbow play side (**Flip to Play Side**). Cassettes lie flat in a landscape case (a matte box for multi-tape sets) with each tape shell standing up out of its top edge. Digital releases show their cover without a spinning disc.
- **Mixed & mega box sets:** CDs and DVDs packed with the vinyl get their own discs, drawn at CD size after the LPs; their tracks are grouped by medium, and shelf and table captions name them. Box sets of up to 64 discs page through the stage eight discs at a time, with a scrolling disc switcher and a paged pressing editor.

### Collector DNA (`#/stats/dna` & Showcase `#/dna`)
- **Color Spectrum Wheel:** Interactive 360° hue wheel mapping extracted cover palettes (automatically warming missing palettes) with filled-color or cover-art wedge views, vibrant vs. dominant hue modes, and a center inspection card linking straight to the album gatefold.
- **2D Physics Pressing Crate:** Toss, drag, and fling your discs across a live physics pile to trigger explosion shockwaves and glowing sibling-album highlight links. Includes a configurable **Max Visible Discs** cap and **Shuffle** control for large collections, plus `localStorage`-persisted tuning sliders (explosion power, fling threshold, bounciness, backdrop brightness, and link contrast).
- **Shelf Facts:** A strip under the crate that toggles between **Physical Estimates** (shelf width in m/ft, IKEA Kallax cubes, and crate weight in kg/lbs, estimated from disc weight, jackets, sleeves, and box sets) and **Exact Counts** (records, discs, colored %, tracks, numbered, off-market releases on the dashboard, a media split, and top franchises and labels).
- **Pressing Breakdown:** Price-free finish distribution and rarity breakdown across your shelf, shared identically between the private dashboard and the public static showcase.
- **Media filter:** With non-vinyl releases enabled, a `Vinyl` / `CD` / `Cassette` / `All` picker scopes the wheel and breakdowns (defaulting to Vinyl; hidden when only one medium is present). CD, tape and mixed views swap the vinyl finish mix for a media mix, disc counts and collector traits, and the crate keeps holding records only.

### Zero-API Public Static Showcase (`SHOWCASE_EXPORT_DIR`)
Share your collection publicly without exposing FastAPI, SQLite, Discogs tokens, or financial data:
- **Shelf & Collector DNA:** Exports both the interactive walnut **Shelf** (`#/`) and price-free **Collector DNA** (`#/dna`) views, along with static resized cover thumbnails (`160px` / `512px`), per-side disc artwork, label, disc and tape-shell photos found on Discogs (`./covers/media/`), Apple Music track previews with persisted volume, and independent shelf sort persistence.
- **Shareable Views:** The shelf's search, filters, grouping, sort, and list/grid layout stay in the link (for example `#/?group=artist&sort=year&dir=asc&style=Soundtrack`), so a copied or shared URL opens the same view.
- **Strict Allowlist Exporter:** Exports only public catalog metadata (title, artists, year, genres, styles, labels, formats, cached HD covers, chosen back covers, gatefold interiors and inner sleeves, extracted palettes, franchises, pressing overrides, tracklist, videos). All prices, valuations, receipts, notes, conditions, ratings, `date_added`, wantlist, and preorders are stripped at export time.
- **Standalone Static Bundle (`dist-showcase/`):** Built as a separate Vite entry (`~350 kB` JS, CI-verified **0 `/api/` references**) that fetches a single static `./data/collection.json` and `./covers/*`.
- **Automatic Refresh:** Debounced atomic exports run on startup and whenever your collection, covers, franchises, or pressing overrides change — plus an on-demand **Rebuild Now** button in Settings.
- **New Version Notice:** After the server is updated, open dashboard and showcase tabs notice the newer build (when the tab regains focus, and every 10 minutes while visible) and show **A new version is available.** with a **Reload** button.
- **Hard Container Isolation:** Serve the exported folder via a minimal read-only `nginx:alpine` sidecar (or static host) with zero secrets, zero DB mounts, and `/api/` returning `404`. Set `SHOWCASE_GITHUB_URL` to display an optional source link in the showcase header and footer.

### Portfolio, Purchases, Wantlist & Settings
- **Portfolio (`#/stats`):** Total Cost, 4-tier fallback valuation (ignoring junk placeholder listings), Discogs official Min/Median/Max, Net Gain/Loss, interactive **Portfolio Value Over Time** chart (`30D` / `90D` / `1Y` / `ALL`), Top Winners & Losers, and breakdowns by Style, Retailer, Release Year, Format, Genre, and Monthly Spend.
- **Purchases (`#/purchases`):**
  - **Inbox & Receipt Intake:** Persistent background AI intake queue supporting multi-file screenshots and PDF batch intake (OpenRouter vision/PDF), direct **mobile camera receipt capture**, structured order extraction, inline item editing, multi-record bundle splitting, and local receipt archiving.
  - **Orders & Pre-orders:** Unified view with an `order` / `preorder` type toggle, full CRUD, *Arrived → Link Release*, and *Match to Release* workflows.
- **Wantlist (`#/wantlist`):** Tiered lowest-price monitoring (`High` 5 min, `Normal` 30 min, `Paused` daily sync), a fast **`Sync Wantlist`** button alongside 15-minute background Discogs membership sync, in-app deal alerts (`target_hit`, `back_in_stock`, `price_drop`, `new_low`) with cooldown deduplication, change-only price history charts, and optional **Telegram & Discord push notifications** (Telegram cover-art photo cards with automatic text fallback, Discord rich embeds with square cover thumbnails and automatic JSON fallback, direct **Buy on Discogs** links, optional dashboard links via `APP_PUBLIC_URL`, and forum/topic support).
- **Settings (`#/settings`):** Manual Light Sync, Refresh All Prices, Full Sync, configurable Price Refresh Cadence (`daily` / `weekly` / `rolling`), editable FX rates, unified **AI / LLM Provider & Models** control center in **Settings → Integrations** (connection status, live **Test Connection**, global default model, optional Discogs photo vision override, and 6-feature model breakdown), **Telegram Push Alerts** (enable toggle, Chat ID / Thread ID overrides, delivery status, and **Send Test Alert**), **Discord Webhook Alerts** (enable toggle, Forum / Thread ID override, independent delivery status, and **Send Test Embed**), Static Showcase Export status/rebuild, and one-click JSON/CSV backups.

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
- **User-owned source of truth (never overwritten by sync):** `purchases`, `receipts`, `receipt_links`, `preorders`, `unassigned_purchases`, `cover_overrides`, `back_covers`, `gatefold_interiors`, `inner_sleeve_picks`, `cover_palettes`, `pressing_overrides`, `release_series`, `wantlist_watch`, `settings`.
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

## Keyless Core vs. Optional AI Add-ons

A **Discogs Personal Access Token** is the only credential required to run Vinyl Archive. No LLM or AI API key is needed for core shelves, covers, audio previews, wantlist alerts, or the public static showcase.

| Tier | Features | Credentials |
| :--- | :--- | :--- |
| **Core (Keyless — zero AI keys)** | Collection sync & walnut shelves · Gatefold vinyl physics & pressing overrides · Numbered editions tracking · Deterministic HD cover search (iTunes, Deezer, Discogs Master) · Apple Music 30s/90s track previews · Wantlist price monitor, restock alerts & optional Telegram / Discord push alerts · Manual ledger & direct receipt archiving · Zero-API static showcase export | `DISCOGS_TOKEN` only *(optional `TELEGRAM_BOT_TOKEN` / `DISCORD_WEBHOOK_URL` for push alerts)* |
| **Optional AI Add-ons** | AI Discogs photo scan (labels, discs, shells & back covers) · AI Discogs photo auto-fit/auto-crop · AI receipt intake & pre-order OCR · AI franchise auto-tagging · AI track preview fallback · Year in Vinyl AI liner notes | `LLM_API_KEY` or `LLM_ENV_FILE` (OpenRouter, any OpenAI-compatible endpoint, or local Ollama — manage models & test connection in **Settings → Integrations**) |

---

## Configuration

All secrets and paths are supplied at runtime via environment variables or optional read-only mounted `.env` files. See [.env.example](.env.example).

| Variable | Description | Default |
| :--- | :--- | :--- |
| `DISCOGS_TOKEN` | Discogs Personal Access Token (recommended for quickstart) | — |
| `DISCOGS_ENV_FILE` | Optional path to read-only `.env` file providing `DISCOGS_TOKEN` | — |
| `DISCOGS_USERNAME` | Optional Discogs username (auto-discovered via `/oauth/identity` if omitted) | auto |
| `DISCOGS_API_BASE` | Optional Discogs API base URL (override for testing) | `https://api.discogs.com` |
| `MUSICBRAINZ_API_BASE` | MusicBrainz API used once per artist for "Last name" sort names (so bands like Daft Punk aren't reversed) and official website links (rechecked monthly); set empty to turn off | `https://musicbrainz.org/ws/2` |
| `DATA_DIR` | Directory holding `vinyl.db`, cached `covers/`, `receipts/`, and optional showcase export | `./data` |
| `DATA_HOST_DIR` | Host directory bind-mounted to `/data` in Docker Compose | `./data` |
| `LEGACY_VINYL_DIR` | Optional read-only path to legacy JSON/JSONL files for one-time auto-import | — |
| `IMAGE_TAG` | Container image reference | `ghcr.io/wiiasd/vinyl-management:latest` |
| `PORT` | Host port mapped to container port `8000` | `7577` |
| `TZ` | Timezone for scheduled syncs | `UTC` |
| `ENABLE_SCHEDULER` | Enable background daily sync scheduler | `true` |
| `SHOWCASE_EXPORT_DIR` | Enable automatic zero-API static showcase export (e.g. `/data/showcase-site`) | disabled |
| `SHOWCASE_PORT` | Host port mapped to the optional `vinyl-showcase` Nginx sidecar | `7578` |
| `SHOWCASE_TITLE` | Heading title shown in the static public showcase | `Vinyl Archive` |
| `SHOWCASE_GITHUB_URL` | Optional `https://` GitHub repository or profile link shown in the static showcase header/footer | — |
| `SHOWCASE_PUBLIC_URL` | Optional canonical public `https://` URL for static showcase share cards | — |
| `SHOWCASE_DIST_DIR` | Built static showcase template directory inside the container | `/app/showcase-dist` |
| `VINYL_AUTH_ENV_FILE` | Optional `.env` file supplying `VINYL_AUTH_*` values | — |
| `VINYL_AUTH_USERNAME` | Username for optional session login (matched case-insensitively) | `admin` |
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
| `LLM_API_KEY` | Optional API key for OpenRouter, OpenAI-compatible API, or local Ollama (falls back to `OPENROUTER_API_KEY`) | — |
| `LLM_BASE_URL` | Optional OpenAI-compatible API base URL (e.g. `http://host.docker.internal:11434/v1` for Ollama) | `https://openrouter.ai/api/v1` |
| `LLM_MODEL` | Optional default model ID for all 6 optional AI features (overridable in **Settings → Integrations**, with an optional separate Discogs photo vision override) | `google/gemini-2.5-flash-lite` |
| `LLM_TIMEOUT_SECONDS` | Request timeout in seconds for LLM API calls | `45` |
| `TELEGRAM_ENV_FILE` | Optional read-only `.env` file supplying `TELEGRAM_*` / `APP_PUBLIC_URL` values | — |
| `TELEGRAM_BOT_TOKEN` | Optional Telegram Bot API token for wantlist deal alerts (env-only) | — |
| `TELEGRAM_CHAT_ID` | Optional default Telegram chat/group ID (overridable in Settings UI) | — |
| `TELEGRAM_THREAD_ID` | Optional default Telegram forum topic / thread ID (overridable in Settings UI) | — |
| `DISCORD_ENV_FILE` | Optional read-only `.env` file supplying `DISCORD_*` / `APP_PUBLIC_URL` values | — |
| `DISCORD_BOT_TOKEN` | Optional Discord Bot token for rich embeds with 1-tap **Dismiss** buttons (env-only) | — |
| `DISCORD_CHANNEL_ID` | Optional default Discord channel ID for Bot mode (overridable in Settings UI) | — |
| `DISCORD_WEBHOOK_URL` | Optional Discord webhook URL fallback when not using Bot mode (env-only) | — |
| `DISCORD_THREAD_ID` | Optional default Discord forum/thread ID (overridable in Settings UI) | — |
| `DISCORD_TIMEOUT_SECONDS` | Request timeout in seconds for Discord API and webhook calls | `10` |
| `APP_PUBLIC_URL` | Optional dashboard URL added as a link in Telegram and Discord alerts | — |

---

## Deployment

### 5-Minute Quickstart (Docker Compose)

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```
2. Set `DISCOGS_TOKEN` in `.env` (generate a Personal Access Token at [discogs.com/settings/developers](https://www.discogs.com/settings/developers)).
3. Start the dashboard:
   ```bash
   docker compose up -d
   ```
   Open `http://localhost:7577` and follow the Day-0 Getting Started checklist to run your first sync.
   On an empty collection, the shelves populate from the Discogs overview before per-release details and prices finish. An open showcase checks for the first export and updated details for up to 15 minutes; reload later if the import takes longer.
4. *(Optional)* Publish the **zero-API static showcase** alongside your dashboard: uncomment `SHOWCASE_EXPORT_DIR=/data/showcase-site` in `.env`, then run:
   ```bash
   docker compose --profile showcase up -d
   ```
   Open `http://localhost:7578`. The `vinyl-showcase` sidecar (`nginx:alpine`) mounts only `${DATA_HOST_DIR}/showcase-site` read-only — with zero database, secrets, or API access.

> Prefer mounted read-only secret files (`DISCOGS_ENV_FILE`, `LLM_ENV_FILE`, `VINYL_AUTH_ENV_FILE`, `TELEGRAM_ENV_FILE`, `DISCORD_ENV_FILE`) over inline `.env` values? Create the host files first, then uncomment the matching lines in both `.env` and `docker-compose.yml`.

### Optional: Telegram Wantlist Deal Alerts

Get rich cover-art photo cards (with automatic text fallback) and a direct **Buy on Discogs** button whenever a new deduplicated wantlist alert triggers:

1. Create a bot with `@BotFather` in Telegram, copy the bot token, and tap **Start** in a DM with your bot (or add it to a private group with **Topics** enabled).
2. Set `TELEGRAM_BOT_TOKEN` in `.env` (or mount a read-only env file via `TELEGRAM_ENV_FILE`) and restart the container. Optionally set `TELEGRAM_CHAT_ID`, `TELEGRAM_THREAD_ID`, and `APP_PUBLIC_URL` (adds an **Open Dashboard** button).
3. Find your **Chat ID**:
   - **1-on-1 DM:** Message `@userinfobot` for your numeric user ID (leave **Topic / Thread ID** blank).
   - **Private group / topic:** Copy a message link from that topic (`https://t.me/c/<GROUP_DIGITS>/<TOPIC_ID>/<MSG_ID>`) — use `-100<GROUP_DIGITS>` as **Chat ID** and `<TOPIC_ID>` as **Topic / Thread ID**.
4. Open **Settings → Wantlist & Alerts → Telegram Push Alerts**, enter your **Chat ID** (if not set via env), click **Save Settings**, and click **Send Test Alert**.

Every alert includes a 1-tap **✓ Dismiss** button powered by outbound `getUpdates` long-polling — no public ports or webhook URL required.

### Optional: Discord Wantlist Deal Alerts

Get compact rich embeds with a right-aligned album cover thumbnail (automatic JSON fallback if image upload fails), color-coded alert accents, inline `Price` / `Target` / `Available` fields, direct **Buy on Discogs** buttons/links, and an optional 1-tap **✓ Dismiss** button:

**Bot mode (recommended — adds 1-tap Dismiss button via outbound Gateway, zero public ports, `intents: 0`):**
1. Create an application and bot in the Discord Developer Portal, copy the bot token, and invite the bot to your server with `Send Messages` and `Attach Files` (plus `Send Messages in Threads` if using threads).
2. Set `DISCORD_BOT_TOKEN` and `DISCORD_CHANNEL_ID` in `.env` (or mount a read-only env file via `DISCORD_ENV_FILE`) and restart the container. Optionally set `DISCORD_THREAD_ID` and `APP_PUBLIC_URL` (adds an **Open Dashboard** button).
3. Open **Settings → Wantlist & Alerts → Discord Alerts**, adjust **Channel ID** or **Forum / Thread ID** if needed, click **Save Settings**, and click **Send Test Embed**.

**Webhook-only fallback (still supported — no Dismiss button):**
1. In Discord, open **Channel Settings → Integrations → Webhooks → New Webhook** and copy the webhook URL.
2. Set `DISCORD_WEBHOOK_URL` in `.env` (or `DISCORD_ENV_FILE`) without `DISCORD_BOT_TOKEN`, optionally set `DISCORD_THREAD_ID` and `APP_PUBLIC_URL`, and restart the container.

Both Telegram and Discord can be enabled simultaneously; alerts fan out independently to each configured and enabled provider.

### Optional: Play on Plex Links

Link records to the same albums on your Plex Media Server, so a record's page can open the full digital album in Plex and play its songs in full:

1. Open **Settings → Integrations → Plex** and click **Sign in with Plex**, then approve access in the Plex window.
2. Pick your server (skipped when there is only one). Records are matched to Plex albums by artist and title, and re-matched after every sync.
3. Optionally tick **Show "Play on Plex" on the public showcase**. Those links only open for friends your Plex server is shared with.

The integration is read-only: it only reads your Plex music library and never changes anything on your Plex server. Plex albums are never added to the collection; only records you own get links.

In the admin app, the play button on a track whose title matches a song in the linked Plex album plays the whole song. The server streams it from Plex, so your Plex token never reaches the browser, and seeking works. Songs in formats browsers can't play (such as ALAC) and tracks without a Plex match keep the Apple Music preview. The public showcase always uses Apple Music previews.

---

## Local Development

### Backend
```bash
uv venv backend/.venv
uv pip install --python backend/.venv/bin/python -e "backend[dev]"
(cd backend && .venv/bin/ruff check app tests ../tests/integration)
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

### Developer Sandbox Mode
To check how CDs, cassettes, box sets and other formats look without writing fake records into SQLite, check **Enable Developer Sandbox Mode** under **Settings → Developer Sandbox** (or open the dashboard with `?dev=1`). Sandbox releases live only in this browser's `localStorage`, never reach the database or the static showcase, and can be cloned into other formats or previewed from a pasted Discogs release URL (read-only).

### Legacy JSON/JSONL Data Import (Optional, Read-Only)
```bash
backend/.venv/bin/python -m app.services.importer \
  --source /path/to/legacy-vinyl-data \
  --db ./data/vinyl.db
```

---

## Security Notes

- `DISCOGS_TOKEN`, `TELEGRAM_BOT_TOKEN`, `DISCORD_BOT_TOKEN`, `DISCORD_WEBHOOK_URL`, and LLM API keys are loaded strictly server-side from environment variables or read-only mounted `.env` files and are never stored in SQLite, returned in API responses, or logged.
- The optional Plex sign-in token is stored in SQLite (outside the settings table), is left out of JSON/CSV backups and the static showcase, and is never returned in API responses.
- Cross-origin CSRF protection (`Sec-Fetch-Site`, `Origin`, and `Referer` checks) is **always enabled** on state-mutating (`POST`/`PUT`/`PATCH`/`DELETE`) routes, plus double-submit `X-CSRF-Token` validation for cookie sessions.
- Authentication is **opt-in** via `VINYL_AUTH_PASSWORD_HASH`, `VINYL_AUTH_TOKEN`, or `VINYL_AUTH_TRUSTED_HEADER`; set `VINYL_READ_ONLY=true` to disable writes.
- The **private dashboard** is designed for **LAN / VPN** access; use the **zero-API static showcase** (`SHOWCASE_EXPORT_DIR` + `:ro` static server) for public sharing so no database, secrets, or API endpoints are internet-facing.
- See [DESIGN.md](DESIGN.md) for the Warm Analog Listening Room visual system, motion choreography, and showcase privacy boundary.

---

## License

This project's source code is released under the [MIT License](LICENSE). Third-party album artwork, metadata, and audio previews fetched from external services remain the property of their respective rights holders.
