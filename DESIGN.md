# Vinyl Archive — Warm Analog Listening Room Design System

This document defines the visual language, spatial grammar, motion physics, and page-level architecture for **Vinyl Archive**. All new features and refactors should follow these rules so the application feels like browsing physical records in a warm listening room rather than inspecting dark SaaS cards.

---

## 1. Aesthetic Direction & Palette

Dark walnut/espresso room tone illuminated by a gentle overhead warm-lamp wash, high-contrast cream typography, muted brass accents, and zero glassmorphism.

| Token | Value | Usage |
| --- | --- | --- |
| `--bg` (`canvas`) | `#171411` | Primary listening-room canvas |
| `--bg-deep` (`canvas-deep`) | `#15120f` | Scrim behind Gatefold detail, form inputs |
| `--surface` (`surface`) | `#1d1915` | Elevated interactive work zones only (popovers, dropzone, match review cards, drawers, modals) |
| `--surface-elevated` | `#241f1a` | Hover state on `#1d1915` interactive controls |
| `--ink` | `#f2ece1` | Primary cream ink, headings, active tabs |
| `--muted` | `#a39686` | Secondary metadata, body descriptions, inactive actions |
| `--dim` | `#796d5e` | Micro-labels, table headers, placeholders |
| `--line` | `rgba(242, 236, 225, 0.13)` | Primary horizontal/vertical hairlines |
| `--line-subtle` | `rgba(242, 236, 225, 0.08)` | Row dividers, quiet separators |
| `--accent` | `#d6a054` | Muted brass — active nav/tab underlines, focus rings, primary CTAs, Grails |
| `--gain` | `#85c299` | Desaturated sage — positive returns, target hits, high confidence |
| `--loss` | `#d98276` | Muted terracotta — negative returns, errors |

### Non-Negotiables
- **Zero `backdrop-filter` and zero CSS `filter: blur(...)`** anywhere in the UI. Depth is created with tonal contrast, hairlines, directional shadows, and subtle scale transforms. (`drop-shadow` on vinyl discs is allowed.)
- **Keep corners crisp:** `1.5px` on sleeves, `2px` on chips/buttons/inputs, `3px` on elevated `#1d1915` panels. Reserve `999px` strictly for vinyl discs and miniature disc swatch chips.

---

## 2. Typography

Three Google Fonts loaded in `index.html`:

- **`Newsreader` (`font-serif`):** Editorial brand title (`Vinyl Archive`), page `<h1>` titles, album titles, KPI numerals, shelf captions, section headings, and italic collector notes / artist subtitles.
- **`Inter` (`font-sans`):** Compact UI prose, body text, form labels, and table controls.
- **`JetBrains Mono` (`font-mono`):** Tabular metrics (`tabular-nums`), uppercase eyebrows/labels (`letter-spacing: 0.06–0.12em`), catalog numbers, track positions/durations, inline header stats, and status pills.

---

## 3. Surface Hierarchy (Anti-Card Rule)

1. **Base canvas (`#171411` + subtle overhead warm radial glow):** Pages sit flat on the room canvas separated by `1px` hairlines (`border-b` / `border-t`). Avoid wrapping entire pages, KPI strips, filter bars, or tables inside rounded dark card boxes.
2. **Walnut planks:** Exclusively for owned records on the **Collection** shelf. Unowned items (Wantlist) and active pre-orders never sit on wooden planks.
3. **Elevated `#1d1915` rectangular work zones (`3px` radius, `1px` hairline):** Reserved strictly for interactive workspaces:
   - Collapsible Collection `Filters` popover (desktop `>= 640px` anchored inline; mobile `< 640px` centered modal portaled to `document.body`, `100dvh`-bounded with solid `#0c0a08/0.74` scrim and zero blur)
   - Purchases receipt upload dropzone (dashed brass border) & pending match review cards
   - Wantlist slide-over Watch Drawer
   - Modals (Cover Picker, Cover Audit, Franchise Manager, Release Picker, Confirm Dialog)

---

## 4. Collection Shelf Grammar

- **Shelf-first header:** Single editorial top bar (`Vinyl Archive`, compact inline mono metrics on desktop, horizontal nav track with **sliding brass bottom underline**, quiet mono `Sync` button).
- **Compact sticky utility strip & Back-to-Top:** Slim bottom-bordered search input on the left; sliding brass underline group switcher (`All` | `By Franchise` | `By Artist`), Grid/Table icon toggle, `Franchises` & `Covers` buttons, and collapsible **`Filters` popover** on the right. Pinned with `position: sticky; top: 0` over an opaque zero-blur room-tone surface (`.sticky-utility-bar`, also used on Wantlist) so search stays immediately reachable while browsing; typing a query while scrolled jumps smoothly back to the top of results. A floating elevated `#1d1915` **Top** button (`bottom-right`, `z-[15]`) appears past `320px` scroll on main pages and hides when a Gatefold detail overlay is open.
- **Uniform flat `1:1` shelf sleeves:** Every sleeve on the walnut plank is a clean square cover with **no overlay badges** and **no physical thickness on the shelf** (keeps rows visually consistent across desktop, tablet, and phone).
- **Warm listening-room jacket lighting (zero blur):** Pure-CSS overhead-lamp wash, left spine fold crease, and crisp top/bottom bevel highlights apply identically across `.sleeve-art-clip::after`, `.flip-clone-art::after`, and `.hero-cover-clip::after` (including box sets). `.sleeve-frame` carries a tight bottom walnut contact shadow, and desktop hover adds a whisper-subtle `0.08` satin sheen sweep on `.sleeve-art-clip::before` with no resting `will-change` (suppressed during `.shelf-stage-transitioning` and `prefers-reduced-motion`).
- **Responsive plank chunking:** `4` sleeves per walnut plank on desktop (`>= 980px`), `3` on tablet (`640–979px`), `2` on mobile (`< 640px`). Captions sit below the plank: truncated `Newsreader` title + monospace format/market value and gain %.
- **Grouped views (`By Franchise` / `By Artist`):** Clean serif section heading with bottom hairline, inline count/valuation metrics, `Filter`/`Rename` actions, and walnut shelf rows underneath.

---

## 5. Gatefold Vinyl Detail & Album Worlds

- **Album-world full-bleed background:** 4-layer CSS gradient built from the cover's extracted color palette (edge vignette + strong left/right radial glows + deep linear base). Layer uses `inset: -22%` with `transform-origin: 35% 48%` so `scale(0.84) → scale(1)` blooms seamlessly past all viewport edges with zero vertical seam.
- **Desktop `47% / 53%` editorial Gatefold:** Center hairline divider on large screens; stacks cleanly to single column on tablet/mobile. Mobile scales the entire vinyl stage proportionally via CSS `--s` inside `.sleeve-stage-sizer` so disc/sleeve coordinates remain sub-pixel identical across breakpoints.
- **Discogs-derived packaging, local overrides & spinning vinyl discs (`vinylPressing.ts`):**
  - Parses real Discogs `FormatInfo[]` into `1lp`, `2lp`, `3lp`, or `boxset` (`4–8LP` rigid 3D slipcase with `clip-path` bevel corners) and expands multi-entry per-disc colors into up to 8 discs.
  - Supports local per-release pressing overrides (`pressing_overrides` in SQLite via `/api/collection/{id}/pressing`) edited inside **Manage & Ledger** (`PressingOverrideEditor.tsx`): packaging selector (`Auto`/1LP/2LP/3LP/Box Set), 1–8 discs with live `56px` SVG previews, finish picker, quick swatch palette + color pickers (primary, secondary, optional tertiary, optional center label), live unsaved stage preview, `Apply LP 1 to all`, Save, and Reset to Discogs.
  - Supports 12 procedural finishes (`vinylTexture.ts` / `vinylTextureCore.ts` / `vinylTexture.worker.ts`) with seeded per-record/per-disc `uid` variation (with deterministic SVG fallbacks when Canvas 2D is unavailable, e.g., jsdom): `black`, `solid`, `translucent` (frosted pearl clear or vivid stained-glass tinted resin), `splatter` (angular-binned beaded splatter trajectories), `swirl` (cloudy concentric swirl ribbons), `striped` (melted split / wavy bi- and tri-color bands with pressed seam bleed), `smoke` (fBm wispy smoke tendrils & ink cores over a translucent base), `split`, `metallic` (iridescent radial-fiber sunburst), `galaxy` (multi-depth glitter flakes), `liquid` (double-walled acrylic chamber), and `picture` (detected from Discogs `Picture Disc` descriptions/text — full-bleed cover artwork laminated under clear concentric grooves and bowtie sheen with bare recessed spindle hole and no opaque paper label, plus a radial art-disc fallback when cover art is absent). Procedural textures synthesize off the main thread in a priority Web Worker pool (`384px` full / `64px` mini, `OffscreenCanvas.convertToBlob` PNG `blob:` URLs, shared cached groove LUT, idle overlay warming, and card hover prefetching) so album open FLIP animations launch immediately without stalling on multi-LP sets. Non-liquid discs composite 4× supersampled concentric micro-grooves (`140+` grooves, dead-wax runout, glossy track gaps) rotating inside `.disc-rotor` underneath a stationary anisotropic double-bowtie specular sheen (`getVinylSheenOverlayUrl`), paired with an upgraded archival center paper label (warm paper gradient, double hairline press recess rings, side rules, 3D recessed spindle bore) on non-picture discs and strictly zero blur.
  - Discs spin slowly (`26s linear infinite` on `.disc-rotor`, staggered out of phase by `-discIdx * 4.3s`). On full-size `liquid` pressings (`!mini`), a live `60fps` Canvas 2D spatial-hash fluid simulation (`liquidSim.ts`, `12×12` grid, 2 substeps/frame, `192×192` smoothstep metaball field upscaled to `.vinyl-liquid-canvas`) renders inside `.vinyl-disc-surface` beneath rotating grooves (`opacity: 0.36`): classic half-fill liquids climb the rising left wall under clockwise turntable drag, crest over the label, and pinch off rising air pockets; oil-effect pressings (`[Oil Effect]` / `oil` or dark liquid on a light shell) form cohesive tumbling oil droplets and pockets. State lives in a shared per-seed registry (`400ms` grace period) so lifting a disc into the drag portal or landing it back preserves the exact fluid state with zero jump while `pushLiquidMotion` injects drag acceleration inertia, tilt gravity, and hover brush kicks (disabled under `prefers-reduced-motion` via `renderStaticLiquidFrame`; static in `mini` swatches). Room-light sheen and `<circle class="disc-hit">` remain stationary.
- **Cover-matched packaging thickness:**
  - Multi-LP jacket edges (`.pkg-edge-right`) and box set spines/top lids (`.pkg-spine`, `.pkg-top-lid`) derive tonal CSS variables (`--pkg-dark`, `--pkg-mid`, `--pkg-lit`, `--pkg-rim`) from the cover's extracted palette rather than fixed brown wood/cardboard.
  - Deep recessed shadow creases (`--pkg-dark`) separate the box from the album-world backdrop, while lightness-clamped `--pkg-lit` top lids and `--pkg-rim` bevel highlights keep the physical thickness distinctly legible on both dark and monochrome covers.
- **Zero-overlap covered-disc pull-out choreography:**
  - Clicking either a disc's exposed crescent or its swatch chip pulls that LP to the front and activates **Disc-Focused Tracklist Mode**: strictly on mobile (`< 640px`), top chrome (the global `Layout` header and detail action bar) smoothly collapses via zero-blur CSS grid row transitions (`grid-template-rows: 1fr → 0fr`, `260ms`, `visibility: hidden` after transition; frozen while a `position: fixed` drag portal is mid-flight so landing coordinates stay exact) to maximize vertical space. On iPad (`>= 640px`) and desktop/16:9 (`>= 1024px`), both the global header and detail action bar remain visible at all times. On `< 1024px` the viewport scrolls cleanly to the spinning disc, hides duplicate `Change Cover` / swatch rows behind `.mobile-focus-collapse`, and slides up an opaque zero-blur album-world gradient bottom sheet (`buildMobileSheetGradientStyle`, `max-height: min(68dvh, calc(100dvh - var(--focused-stage-clear, 248px)))`, `z-index: 60`, leaving the top disc 100% draggable) with the inline album title, sticky `LP 1..N | All` switcher, and scrollable tracklist. On desktop/iPad landscape (`>= 1024px`) the right gatefold focuses cleanly on the active disc's header, `LP 1..N | All` switcher, and filtered sides alongside the spinning vinyl, `Change Cover`, and swatch chips (`Put Disc Back` or `Escape` restores Overview). At rest on Overview, an inline `LP 1..N | All` pill switcher lets users flip tracklist discs in place without scrolling up.
  - Blocking discs remain `100%` opaque and tuck gently behind the jacket while the jacket recoils `-22px`. The selected disc travels strictly behind them (`z-index: 14 - i`) until clearing both the sleeve and every blocking disc at its apex. Only at `0px` overlap does it promote to `z-index: 30` and swing forward over the sleeve while the remaining discs stay solid opaque (`opacity: 1`).
  - Discs render in back-to-front DOM order (`n-1` down to `0`) inside an isolated `.sleeve-stage` (`isolation: isolate`) ahead of a permanently GPU-composited `#heroCover` (`z-index: 20`). Delayed WAAPI animations use `fill: "both"`, resting state is committed before cancelling animations, and `opacity` transitions stay disabled during retract (`.vinyl-disc.is-retracting`) so neither Chromium nor WebKit flashes opacity or swaps stacking order on open or sibling switch.
  - **Interactive draggable pull-out (`document.body` portal handoff & Android touch-drag fix):** `.vinyl-disc`, `.vinyl-disc-surface`, `.vinyl-disc svg`, and `.disc-hit` set `touch-action: none` so Android Chrome never steals drags for vertical scroll; pointer capture lives on the always-visible `.sleeve-stage` container (avoiding Chromium `pointercancel` when the source disc hides during portal handoff) with an immediate `{ passive: false }` `touchmove` `preventDefault()` lock attached on touch `pointerdown` (`> 3px` slop or active drag). Grabbing any disc (`> 8px` travel) slides it behind the sleeve during Phase A (`< 28px`, `310ms` spring-back on release) and promotes it to an unclipped `position: fixed; z-index: 200` `document.body` portal during Phase B (`>= 28px`, or immediately from `is-front`) preserving exact rendered diameter, procedural `patternSeed`, live fluid sim seed (pausing the source `<canvas>` to avoid double-stepping), and `.disc-rotor` animation phase. Dragging a disc out springs it onto the front inspection slot (`380–520ms`, `< 1px` alignment) while interpolating its drop-shadow to match `.is-front`; dragging a foreground disc onto the right side of the album returns it via a calm 2-beat apex arc (`290–400ms` Beat 1 + `280ms` cover/tuck, `420ms` Beat 2 right-side return + matching cover/un-tuck). Click choreography matches the same calm mass (`290/390ms` click pull-out, `270/380ms` click return, `230/260ms` out & `280ms`+`90ms`/`390ms` in direct switch). The hidden target disc pre-warms with `transition: none` and swaps visibility synchronously with the portal before cancelling WAAPI so there is zero shadow flash or WebKit blink.
  - Closing while any disc is pulled out waits for `retractDiscs()` to tuck all discs behind the sleeve before launching the reverse sleeve FLIP.

---

## 6. Gravity & Weight Motion System

Motion reflects physical record mass:

| Packaging | Open FLIP | Open Curve | Close FLIP | Close Curve | Weighted `sagY` | Ambient Bloom | Disc Delay / Dur / Stagger |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `1lp` | `350ms` | `cubic-bezier(0.24, 0.86, 0.24, 1)` | `270ms` | `cubic-bezier(0.28, 0.82, 0.24, 1)` | `0px` | `620ms` | `350ms` / `420ms` / `0ms` |
| `2lp` | `420ms` | `cubic-bezier(0.30, 0.74, 0.12, 1)` | `330ms` | `cubic-bezier(0.32, 0.72, 0, 1)` | `2px` | `700ms` | `420ms` / `470ms` / `48ms` |
| `3lp` | `500ms` | `cubic-bezier(0.36, 0.64, 0.10, 1)` | `395ms` | `cubic-bezier(0.34, 0.66, 0.08, 1)` | `4px` | `780ms` | `500ms` / `510ms` / `54ms` |
| `boxset` | `610ms` | `cubic-bezier(0.42, 0.56, 0.12, 1)` | `475ms` | `cubic-bezier(0.38, 0.60, 0.08, 1)` | `7px` | `880ms` | `610ms` / `550ms` / `56ms` |

- **Sleeve-first disc reveal:** During a cover-migration open FLIP, discs remain tucked and hidden (`visibility: hidden`, `opacity: 0`) behind the moving jacket until `openMs` settles. Only once the sleeve lands do discs reveal and glide out to their resting fan positions.
- **Clean shelf vacancy & mobile scale compensation:** During open and close FLIP, `setCardCoverHidden` hides the entire `.sleeve-frame` wrapper (`[data-transition-cover]`, plus media and badges) so no empty dark box, border, or shadow lingers on the walnut plank. Both FLIP directions divide viewport `dx` / `dy` deltas by the sleeve's effective CSS transform scale (`rect.width / el.offsetWidth`) so mobile scaled stages (`--s < 1`) land pixel-accurately with zero end-of-flight snap.
- **Browser swipe-back vs. in-app Back:** Clicking `Back to Collection`, pressing `Escape`, or clicking the active nav tab runs the full reverse FLIP. External browser Back / mobile swipe-back (`hashchange` not initiated by the app) closes the detail overlay immediately with zero close animation so it never fights native OS swipe transitions.
- **4-beat Prev/Next sibling choreography:** Switching adjacent releases inside the Gatefold detail keeps the top bar stationary and breathes the album-world palette softly (`opacity: 0.45`, `scale(0.94)`) across four beats: (1) retract outgoing discs behind the sleeve, (2) lift and sweep the outgoing sleeve offscreen while fading metadata (`release-exit-sibling-*`) and shrinking the divider, (3) glide the incoming sleeve in from the opposite side with its discs tucked and hidden (`holdForFlight`) and staggered metadata (`release-enter-next`/`prev`), and (4) fan the new discs out once landed.
- **Animatable thickness:** Physical edges (`.pkg-edge-right`, `.pkg-spine`, `.pkg-top-lid`) are real child DOM elements shared by `#heroCover` and flying `.flip-clone` nodes (with `--edge-s` keeping mobile scaling exact). Thickness extrudes over `22% → 94%` of open FLIP and flattens over `0% → 72%` of close FLIP.
- **Gatefold spine divider choreography:** The desktop vertical hairline separating the vinyl stage from the editorial column (`[data-testid="gatefold-divider"]`) uses `transform-origin: center center` to expand smoothly (`scaleY(0) → scaleY(1)`, `opacity: 0 → 1`, `380ms` after `140ms` delay on morph open; `320ms` on soft/sibling switch) and immediately contracts (`scaleY(1) → scaleY(0)`, `220ms`) when closing begins rather than stalling at partial opacity.
- **Cross-page cover migration:** Release entries across Collection shelf cards, Portfolio Top Winners & Losers, and Purchases inbox/triage/scope rows share the same FLIP cover origin helper (`transitionOrigin.ts`). Wantlist intentionally remains excluded because it opens the slide-over Watch Drawer instead of the Gatefold detail page.
- **Collection shelf carousel & moving walnut planks (`shelfTransition.ts`):**
  - Switching Collection grouping modes (`All` | `By Franchise` | `By Artist`) runs a synchronized WAAPI transition mirroring tab direction: moving left-to-right (`All → By Franchise → By Artist`) collapses outgoing sleeves to the left while incoming sleeves enter from the right; moving right-to-left reverses both motions cleanly (outgoing collapse right, incoming enter left).
  - Outgoing and incoming sleeves travel as a **coupled carousel** (`520ms`, `cubic-bezier(0.32, 0.72, 0, 1)`) with a guaranteed horizontal air gap (`56–96px` clamped to stage width) so the incoming wave follows directly behind the collapsing outgoing pack without overtaking or overlapping it. Zero-blur horizontal masking (`.shelf-track-masked`) preserves vertical sleeve shadow bleed and keeps walnut planks crisp and unmasked. Captions perform a non-overlapping handoff (`130ms` exit before `210ms` delayed entrance).
  - Visible matched walnut shelf blocks (up to 8 per transition, clamped within `0.85 × viewportHeight`) vertically FLIP on the same `520ms` curve so each plank glides smoothly to its new categorized Y coordinate while carrying both exiting and entering sleeves together on the GPU compositor. Unmatched old planks collapse and fade down; unmatched new planks glide up gently; section headers settle softly after `165ms` to avoid touching moving sleeves on mobile.
  - **Interaction lock & interruption safety:** While `data-shelf-transitioning="true"`, album sleeves and captions are temporarily non-interactive (via `pointer-events: none`, guarded handlers, `tabIndex={-1}`, `aria-disabled="true"`, and hover lift suppression) without dimming artwork, then unlock automatically on completion (or a `740ms` safety fallback). Rapid re-clicks capture live on-screen transforms/plank positions, cancel the superseded transition without leaking ghost nodes, and start the new sweep cleanly; filtering, resizing, or switching to Table mode mid-flight cancels cleanly.
- **Unified directional page & Purchases sub-tab handoff (`pageTransition.ts`):**
  - Top-level tabs (`Collection | Portfolio | Purchases | Wantlist | Settings`) and Purchases sub-tabs (`Receipt Intake | Preorders & Unassigned | Triage`) share a viewport-clamped directional handoff: an inert sanitized ghost slice of the outgoing view exits (`220ms`, `cubic-bezier(0.4, 0, 0.2, 1)`, `48–84px` travel scaled to stage width) while the live incoming view glides in from the opposite side (`360ms`, `cubic-bezier(0.32, 0.72, 0, 1)`, `25ms` delay), avoiding dual React trees/charts, canceling cleanly on rapid clicks, and bypassing motion under `prefers-reduced-motion`.
- **Weighted takeoff & touchdown:** Multi-LP records use 3-keyframe FLIP (`offset: 0.14` downward `sagY` dip on open, `offset: 0.86` weighted settle on close).
- **Symmetric background transition:** Open blooms `detail-ambient` (`delay: 60ms`, `opacity: 0 → 1`, `scale(0.84) → 1`, `cubic-bezier(0.37, 0, 0.2, 1)`). Close dissolves symmetrically (`opacity: 1 → 0`, `scale(1) → 0.84`, `cubic-bezier(0.45, 0, 0.55, 1)`) spanning retract + close FLIP + `closeBgTail`, while topbar and center divider fade cleanly.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` and `prefersReducedMotion()` bypass all non-essential transforms, animations, divider scaling, liquid slosh, and disc spin.

---

## 7. Secondary Pages Blueprint (PR 2)

- **Portfolio (`StatsPage`):** Flat hairline KPI rule strip (`Releases`, `Cost Basis`, `Market Value`, `Net Return`), brass collection value curve, editorial return ledger + genre/retailer/year breakdowns.
- **Purchases (`PurchasesPage`):** Hairline KPI strip, sliding brass underline sub-tabs (`Receipt Intake`, `Pre-Orders & Unassigned`, `Triage`). Dropzone & bundle match review cards sit on `#1d1915`; verified orders, pre-orders, and triage queues sit flat on hairline rows.
- **Wantlist (`WantlistPage` + `WantlistDrawer`):** Clean editorial ledger (never on walnut planks), hairline KPI strip, quiet sage left-accented alert bar, sliding filter tabs (`All`, `Target Hits`, `Grails`, `In Stock`), and slide-over `#1d1915` Watch Drawer. Uses **`Tracked Low` / `Tracked High`** terminology (instead of "All-Time Low"): the `Tracked Low` badge and `new_low` alert require `>= 2` priced observations and a real downward spread (`>= $2.00` or `>= 5%`), displaying range and `tracking_since` / observation-count context on cards (tooltip) and inside the drawer.
- **Settings & Modals:** Flat hairline-ruled configuration sections (including **Static Showcase Export** status/manual rebuild when `SHOWCASE_EXPORT_DIR` is configured); modals (`CoverAuditModal`, `CoverPickerModal`, `SeriesManagerModal`, `ReleasePickerModal`, `ConfirmDialog`) share `#1d1915` rectangular surfaces, `1px` borders, and brass primary CTAs.

---

## 8. Static Public Showcase (`ShowcaseApp` + `showcase_exporter.py`)

- **Zero-API static build:** Dedicated Vite entry (`frontend/showcase.html` → `dist-showcase/`) reuses the listening-room walnut shelves, cover lighting shader, `VinylStage`, Web Worker disc textures, liquid physics, album-world gradients, sticky search bar, `↑ Top` button, and Disc-Focused Tracklist Mode while physically excluding `api.ts`, `recharts`, management routes, and edit modals. CI asserts zero `/api/` strings exist inside `dist-showcase/assets/*.js`.
- **Allowlisted local export:** When `SHOWCASE_EXPORT_DIR` is set, the backend atomically syncs the static UI bundle, copies cached HD covers into `./covers/`, and emits `./data/collection.json` strictly from public allowlist fields (excluding all purchases, valuations, prices, history, receipts, personal notes, conditions, wantlist, preorders, ratings, and `date_added`). Host static files directly from a reverse proxy with a read-only mount (`:ro`).
