# Vinyl Archive — Visual & UX Design Contract

This document defines the visual language, spatial grammar, typography, z-index contract, component patterns, and page blueprints for **Vinyl Archive**. Low-level animation mechanics, Web Worker texture generation, fluid simulation, drag-portal physics, and anti-glitch invariants live in [docs/MOTION_ARCHITECTURE.md](./docs/MOTION_ARCHITECTURE.md).

All new features and refactors should preserve the **warm analog listening room** feel — browsing physical records illuminated by a soft overhead lamp rather than inspecting dark SaaS cards.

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

### Time-of-Day Room Lighting
The lamp follows the visitor's local clock (`frontend/src/lib/roomLighting.ts`): **Morning** `05–12`, **Afternoon** `12–17`, **Evening** `17–21`, **Late Night** otherwise. The header lamp icon (`RoomLightControl`) offers **Auto** plus a manual pin for each palette, saved in `localStorage` (`vinyl_room_light_v1`) in both the full app and the showcase.

- **What changes:** Palettes swap registered lighting tokens: a flat `--room-tint` over the stage and sticky utility bar (so the two never seam), the ceiling wash and its utility-bar echo, floor/edge falloff, the sleeve lamp, bevel and `--sleeve-glaze`, and the plank edge, sheen and `--plank-glaze`. The `--bg` token, surfaces, and every ink token above stay fixed. **Evening** is the original lamp, value for value (no tint or glaze).
- **Character:** Morning is a slate-blue room with a broad pale wash, crisp bright sleeve edges and lighter oak-toned walnut; Afternoon a honey-toned room with a golden cast on sleeves and planks; Evening the warm overhead lamp; Late Night a darker room with a tight deep-orange pool, shadowed corners and floor, sleeves dimmed by about a quarter and dark walnut with an ember rim.
- **Contrast:** Tints keep the room about as dark as Evening. Behind the header text, `--dim` measures at least `3.10:1` in every palette (`3.24:1` in Evening) and `--ink` at least `13.29:1`; Late Night raises both.
- **No first-paint flash:** `startRoomLighting()` sets `html[data-room-light]` before React renders. The palette fade (see §7) is enabled only after two animation frames via `:root.room-light-ready`. The Gatefold `detail-ambient` cover bloom is unaffected.

### Non-Negotiables
- **Zero blur anywhere in the UI:** Zero `backdrop-filter`, `backdrop-blur`, CSS `filter: blur(...)`, `ctx.filter`, `shadowBlur`, or `<feGaussianBlur>`. Depth comes strictly from tonal contrast, `1px` hairlines, directional shadows, and subtle scale transforms. (`drop-shadow` on vinyl discs is allowed.)
- **Crisp corner scale:** `1.5px` on sleeves, `2px` on chips/buttons/inputs, `3px` on elevated `#1d1915` panels (and `4px` on the coupled mobile/tablet focused tracklist card). Reserve `999px` / `rounded-full` strictly for vinyl discs, miniature disc swatch chips, and circular audio-preview transport buttons.

---

## 2. Typography & CJK Serif Pairing

Loaded via Google Fonts in both `frontend/index.html` and `frontend/showcase.html`:

- **`Newsreader` + CJK Serif Fallback (`font-serif`):**
  `"Newsreader"`, `"Noto Serif JP"`, `"Noto Serif SC"`, `"Hiragino Mincho ProN"`, `"Songti SC"`, `"Yu Mincho"`, `"Iowan Old Style"`, `"Palatino Linotype"`, `Georgia`, `serif`.
  Used for the brand title (`Vinyl Archive`), page `<h1>` titles, album titles, KPI numerals, shelf captions, section headings, and italic collector notes / artist subtitles. Keeping `"Newsreader"` first ensures Latin glyphs remain unchanged while Japanese and Chinese titles render in matching high-contrast editorial serif forms rather than sans-serif fallback glyphs.
- **`Inter` (`font-sans`):** Compact UI prose, body text, form labels, and table controls.
- **`JetBrains Mono` (`font-mono`):** Tabular metrics (`tabular-nums`), uppercase eyebrows/labels (`letter-spacing: 0.06–0.12em`), catalog numbers, track positions/durations, inline header stats, and status pills.

---

## 3. Surface Hierarchy, Layout Tokens & Interactive States

### Anti-Card Rule
1. **Base canvas (`#171411` + subtle overhead warm radial wash):** Pages sit flat on the room canvas separated by `1px` hairlines (`border-b` / `border-t`). Avoid wrapping entire pages, KPI strips, filter bars, or tables inside rounded dark card boxes.
2. **Walnut planks:** Exclusively for owned records on the **Collection** shelf. Unowned items (Wantlist) and active pre-orders never sit on wooden planks.
3. **Elevated `#1d1915` rectangular work zones (`3px` radius, `1px` hairline):** Reserved strictly for interactive workspaces:
   - Collapsible Collection `Filters` popover (desktop `>= 640px` anchored inline; mobile `< 640px` centered modal portaled to `document.body`, `100dvh`-bounded with solid `rgba(12, 10, 8, 0.74)` scrim)
   - Purchases receipt upload dropzone (dashed brass border) & pending match review cards
   - Wantlist slide-over Watch Drawer
   - Modals (Cover Picker, Cover Audit, Franchise Manager, Release Picker, Confirm Dialog)

### Layout Tokens
- Standard page container: `max-w-[1160px]` (`px-4 sm:px-9`).
- Gatefold detail overlay container: `max-w-[1260px]`.
- Coupled portrait-tablet focused tracklist card: `max-w-[560px]`.
- Shelf sleeve cap: `max-width: 198px`, `1:1` square ratio; horizontal shelf column gaps are `24px` desktop (`>= 980px`), `20px` tablet (`640–979px`), and `16px` mobile (`< 640px`).

### Interactive States
- **Hover:** Subtle tonal lift (`#241f1a` or `rgba(242, 236, 225, 0.035)` table row wash), border tint toward `#d6a054`, or whisper-subtle `0.08` satin sheen sweep on desktop sleeves.
- **Focus (`:focus-visible`):** Crisp brass focus ring / `border-[#d6a054]/55` underline on inputs; never remove focus indication without a brass substitute.
- **Active-playing audio row:** Subtle warm surface wash (`rgba(246, 241, 232, 0.05)`), solid brass circular pause button (`#15120f` icon), brass track title, `elapsed / total` tabular timer, and `1.5px` bottom progress hairline.
- **Unavailable audio preview:** Low-contrast `aria-disabled="true"` circular play button; clicking opens a crisp zero-blur inline callout (`Preview not available`, `#1c1815` background, auto-dismisses after `2.8s`, on outside click, or on `Escape`).
- **Loading & empty states:** Centered italic serif copy on the open canvas (`Loading shelves…`, `No matching pressings`) with a clear recovery action when filters are active — never boxed spinners or skeleton card grids.

---

## 4. Central Z-Index Scale

All stacking layers follow one explicit scale across full-app and showcase views:

| `z-index` | Layer / Element |
| --- | --- |
| `0` | Detail overlay base scrim (`bg-[#15120f]`) |
| `1` | `detail-ambient` album-world bloom, `.walnut-plank`, `.vinyl-liquid-canvas`, `.pkg-spine` |
| `2–5` | Shelf sleeves/captions/hover elevation (`.sleeve-art-clip` `2`, lighting pseudo-elements `2–3`, hovered `.sleeve-frame` `4`, shelf transition masks `5`, active `shelfTransition.ts` row `3`) |
| `14 - i` | Fanned/tucked vinyl discs behind `#heroCover` (DOM ordered `n-1` down to `0`) |
| `15` | Floating icon-only square `↑` back-to-top button (`> 320px` scroll; `38px` mobile / `40px` desktop, centered above the puck; hidden while detail overlay is open) |
| `16` | Sticky global error alert banner (`App.tsx`) |
| `18` | Root viewport `detail-backdrop-slot` (`position: fixed; inset: 0; overflow: hidden`) hosting the portaled Gatefold `.detail-scrim` and `.detail-ambient` bloom across the entire viewport, including behind the header |
| `20` | `Layout` overlay scroll container & `#heroCover` |
| `26` | One-time first-visit vinyl interaction hint pill (`.vinyl-interact-hint`, rendered inside `.sleeve-stage-sizer` outside scaled `.sleeve-stage`, zero blur, `pointer-events-none`) |
| `30` | Global header (`layout-header-shell`), active foreground vinyl disc, unavailable-preview tooltip |
| `31` | Floating vinyl puck corner drop-target preview (`FloatingVinylPuck`, while dragging across corners) |
| `32` | Floating spinning vinyl puck (`FloatingVinylPuck`, above header so top-corner docking never clips behind it) |
| `40` | `WantlistDrawer` slide-over, `PressingStudioDrawer` (Release Studio side drawer / mobile sheet) |
| `46` | `StudioFloatingPanel` desktop side-floating configuration window (`MediaArtSlotsManager` slot config, `DiscogsArtworkPicker`) |
| `50` | Modals & drawers (`ReleasePickerModal`, `SeriesManagerModal`, `SandboxDrawer`) |
| `55` | `CoverAuditModal`, `MediaArtCircleCropModal`, mobile filter popover scrim (`.filter-popover-backdrop`) |
| `56` | `MediaArtReviewLightbox` |
| `58` | `CoverPickerModal` (above `CoverAuditModal` `55` so Cover Audit can open Cover Picker over itself) |
| `60` | Centered blocking `StudioFloatingPanel` (`z-[60]`), filter popover (`.filter-popover`), in-app website restock notification toast stack (`restock-toast-stack`) |
| `65` | `ConfirmDialog` (raised above all modals and floating panels so destructive confirmations are never occluded) |
| `70` | `NewVersionBanner` (floating reload prompt above `ConfirmDialog`) |
| `120` | Small dropdown menus portaled to `document.body` with fixed positioning so collapsing or clipped wrappers never cut them off (`DiscogsLinksMenu`, header `RoomLightControl`) |
| `160` | FLIP cover clone (`.flip-clone`) |
| `200` | Unclipped `document.body` drag portal (`.vinyl-drag-portal`) |

---

## 5. Collection Shelf, Table & Franchise Views

- **Shelf-first header:** Single editorial top bar (`Vinyl Archive`, compact inline mono metrics on desktop, horizontal nav track with sliding brass bottom underline, quiet mono `Sync` button).
- **Compact sticky utility strip & Back-to-Top:** Slim bottom-bordered search input on the left; sliding brass underline group switcher (`All` | `By Franchise` | `By Artist`), Grid/Table icon toggle, filter-aware `Random Spin` (`Shuffle`) button, `Franchises` & `Covers` buttons (full app), and collapsible `Filters` popover on the right. On mobile (`< 640px`), `Random Spin` collapses to `Spin` (showcase) or icon-only (full app) so the strip stays crisp without horizontal overflow. Pinned with `position: sticky; top: 0` over an opaque zero-blur surface (`.sticky-utility-bar`, also used on Wantlist). Typing a query while scrolled jumps smoothly to the top of results; changing a sort control or the grouping switcher starts the reordered list from the top. Floating elevated `#1d1915` icon-only square `↑` button (`z-[15]`, `38×38px` mobile / `40×40px` desktop, centered above the puck) appears past `320px` scroll and glides vertically (`280ms`) as the puck appears or dismisses.
- **Uniform flat `1:1` shelf sleeves:** Clean square covers with zero overlay badges and zero physical thickness on the plank. Pure-CSS overhead-lamp wash, left spine fold crease, and crisp bevel highlights apply identically across `.sleeve-art-clip::after`, `.flip-clone-art::after`, and `.hero-cover-clip::after` (including box sets).
- **Responsive plank chunking:** `4` sleeves per walnut plank on desktop (`>= 980px`), `3` on tablet (`640–979px`), `2` on mobile (`< 640px`). Captions sit below the plank: truncated `Newsreader` title + monospace metadata line.
- **Collection Table View (`ReleaseTable.tsx`):**
  - Flat hairline-divided rows with `36px` square cover thumbnails (`data-transition-cover`), truncated serif title + mono artist subtitle, `shortPkg` format badge, and row-to-Gatefold FLIP origin capture.
  - Full-app columns: `Release | Format | Year | Retailer | Paid | Market | Delta | Rating`.
  - Showcase columns: `Release | Format | Year | Style | Franchise`.
- **By Franchise / By Artist Sub-Filter Row:**
  - Clean serif section headings with bottom hairline, inline count/valuation metrics, and walnut shelf rows underneath.
  - Sub-filter chips intentionally use **solid brass active pills** (`#d6a054` fill / `#161310` text) to stay visually distinct from the **brass-underline** primary nav and grouping switcher: `All Types | Anime | Game | Movie | TV | Other` (in `By Franchise`) plus the `2+ Records Only` / `Include 1-Record (N)` toggle.

---

## 6. Gatefold Vinyl Detail, Disc-Focused Mode & Audio Previews

- **4-layer album-world bloom:** Full-bleed CSS gradient built from the cover's extracted palette (edge vignette + left/right radial glows + deep linear base) blooming seamlessly past viewport edges.
- **Desktop `47% / 53%` Gatefold:** Left vinyl stage stays pinned with `lg:sticky lg:top-8 lg:self-start` while the right editorial column scrolls naturally past a center hairline divider (`[data-testid="gatefold-divider"]`). The detail top action bar (`Back`, `< N / M >` + `Shuffle` random spin, showcase pose-preserving `Share` link copy, client-side `Postcard` PNG download, `Discogs`) scrolls naturally with the page rather than sticking.
- **Discogs-derived packaging & 13 procedural finishes:** Parses real `FormatInfo[]` into `1lp`, `2lp`, `3lp`, or `boxset` (`4–8LP` slipcase with cover-matched `--pkg-dark` / `--pkg-mid` / `--pkg-lit` / `--pkg-rim` edges), supports local overrides in **Manage & Ledger** (`PressingOverrideEditor.tsx`), and renders 13 seeded finishes (`black`, `solid`, `translucent`, `glow`, `splatter`, `swirl`, `striped`, `smoke`, `split`, `metallic`, `galaxy`, `liquid`, `picture`).
- **One-time first-visit interaction cue (`z-[26]`):** On a visitor's first album open (persisted in `localStorage` under `vinyl_stage_interact_hint_v1`, zero-API), a compact zero-blur floating pill (`Click or drag disc` / `Drag or tap disc` on coarse pointers) with a gently nudging brass arrow renders outside the scaled `.sleeve-stage` (so mobile stage scaling never shrinks text) alongside a one-time `+18px` physical tug micro-peek on LP 1, dismissing immediately on any disc interaction or after `6.5s`.
- **Sleeve & Disc stage controls (`StageControls.tsx`, `data-testid="stage-controls"`):** One block rendered by `VinylStage` directly under the sleeve (above the disc swatch chips) on every viewport, so cover and disc actions always live in the same place instead of on the cover, in the tracklist header, or in mobile pills. It holds two independently centered rows built from `StageControlGroup` (`role="group"`, `aria-label="Sleeve controls"` / `"Disc controls"`, `8.5px` mono caption) and `StageControlButton` (`28px` tall, `34px` on coarse pointers, hairline pill with accent hover and an accent tint while `aria-pressed`): **Sleeve** — `Back cover` / `Front cover` (turns the whole sleeve; only when a back cover photo exists) and `Gatefold` (opens the inside-spread dialog; only when a gatefold photo exists); **Disc** — `Flip to Side …` (disabled while that disc plays a preview), `Inner sleeve` (when printed inner sleeves exist), `Hold to lamp` (warm tungsten backlight on eligible non-opaque vinyl finishes, also mirrored inside zoomed disc inspection, zero blur), `Needle SFX` (opt-in Web Audio needle-drop cue), `Zoom`, and `Put disc back` (only while a disc is pulled out). A row is omitted when it has nothing to offer, so releases with no back cover, gatefold or pulled-out disc render no block at all. The first row's caption follows the medium: vinyl, including a vinyl pack with a bonus CD (`pressing.isVinyl`), says **Sleeve**; CDs, cassettes and other non-vinyl releases say **Case** (`aria-label="Case controls"`). Only the caption changes; the `data-testid` and the button names stay the same, and the Disc row is unchanged.

### Disc-Focused Mode
Clicking a disc crescent, swatch chip, any `LP 1..N` pill (under the vinyl or in the Overview tracklist header, including 1LP `LP 1 only`), or playing a preview pulls **at most one foreground disc** at a time (Path B):
- **Mobile (`< 640px`):** Collapses both the global header and detail top action bar (`grid-template-rows: 1fr → 0fr`, `260ms`) and hides duplicate `Change Cover` / swatch rows behind `.mobile-focus-collapse`, centering a coupled `20px`-gap (`gap-5`) vertical stack holding the spinning disc above the tracklist card (`.mobile-disc-sheet`, scrolling internally only when tracks overflow).
- **Tablet portrait (`640–1023px`):** Keeps global header and detail action bar uncollapsed and renders the coupled `max-w-[560px]` tracklist card directly beneath the foreground disc (`20px` gap).
- **Desktop / tablet landscape (`>= 1024px`):** Keeps global header and detail action bar uncollapsed (action bar scrolls naturally) and switches the right Gatefold column to `disc-focus-panel` alongside the spinning vinyl.
- **Headers inside Focused Mode:**
  - *1LP mobile header:* Single compact row (`LP 1 · Side A/B`, pressing label).
  - *Multi-LP mobile header:* Two rows — disc header on row 1, `LP 1..N | All` switcher on row 2.
  - **`ALL` header consistency (multi-LP only):** When `All` is selected inside Disc-Focused Mode, the focused disc remains pulled out while the header switches from the single-disc pressing label to album scope: desktop shows `All N LPs` + muted `Inspecting LP K` pill + album title `<h2>`; mobile shows `All N LPs · Inspecting LP K` + album title. Selecting an `LP` pill restores `LP K of N` + `Side …` + pressing label.
- **Controls:** The `Flip to Side …` and `Put disc back` buttons live in the stage control block under the sleeve (never in the tracklist headers). `Flip to Side …` is disabled while that disc is actively playing a preview (`"Pause preview before flipping disc"`). `Put disc back`, `← Full Album Overview` / `← Full Album Details`, or `Escape` tucks the disc back and restores Overview.

### Track Audio Previews
- Subtle `Audio Preview` mono eyebrow label when any track carries a preview URL.
- Circular `999px` play/pause/loading buttons (`24px`), active brass row highlight with `elapsed / total` timer and `1.5px` progress rule, and muted `aria-disabled` unavailable tracks with zero-blur callout (`Preview not available`).
- Consistent fade envelopes (`420ms` fade-in, `280ms` pause fade-out, `260ms` track-switch fade-out, `320ms` stop/unmount fade-out, `1.2s` end-tail fade).
- **Spin speed:** Only the actively playing disc spins at true turntable RPM (`38s` base `.disc-rotor` → `33⅓` RPM = `38/1.8 ≈ 21.11×`, `45` RPM = `28.5×`, `78` RPM = `49.4×`; optical discs spin at `9.5×`); all idle discs spin gently at **`38s/rev`**. Clicking `Put disc back` keeps playback alive uninterrupted on the tucked playing disc (still spinning at playback speed on its playing face).
- **Same-album auto-advance:** When a preview finishes naturally (`ended`), playback advances to the next playable track on the same album (skipping headings and unavailable tracks) after a `500ms` vinyl-groove gap (`0ms` under reduced motion) while reusing the same `HTMLAudioElement` for mobile autoplay continuity, then stops cleanly after the final playable track. When focused on the playing disc, the stage flips sides (`A → B`) or switches to the next LP (`B → C`) in lockstep; when in Overview, inspecting a different LP, or browsing other albums/pages via `FloatingVinylPuck`, playback metadata advances without hijacking focus.
- **Persistent global playback & expandable `FloatingVinylPuck.tsx` mini-player:** Preview audio lives at the root via `useGlobalTrackPreview()` so playback persists across closing back to the main screen, switching main tabs, opening other albums, and Prev/Next/Random Spin (stopping cleanly on Dismiss `×`, end of album, starting a new track, or logout; a module-level single-active-player guard fades out any other hook instance such as Settings curation). `TracklistView` scopes row keys by `releaseId` (`keyScope`) so cross-album browsing never falsely highlights tracks.
  - **Inside the playing album:** Stage swatch pills and tracklist LP switcher pills swap to spinning mini-pressing indicators (plus a pulsing dot on background stage pills) to surface which disc is loaded. Whenever playback is loaded on an unfocused disc, the expandable `FloatingVinylPuck` provides one-tap access back to the playing disc without cluttering the vinyl stage or mobile tracklist sheet.
  - **Floating mini-player (`FloatingVinylPuck`):** A compact zero-blur **`FloatingVinylPuck`** (`50px` mobile / `54px` desktop, `z-[32]` container with `z-[31]` drag drop-target) sits in any of the 4 screen corners (defaulting to bottom-right, `right-4 bottom-[calc(20px+env(safe-area-inset-bottom,0px))] sm:bottom-7 sm:right-7`) showing the real pressing pattern and a thin `2px` radial SVG progress ring around its rim. Expanding the puck reveals the track title, metadata, tabular timer, play/pause, next track, volume control, jump-to-album, and dismiss controls; the puck can also be dragged between corners or tucked into an edge pull-tab. Whenever both the compact icon-only square `↑` button (`38px` mobile / `40px` desktop, `right-[22px]` / `sm:right-[35px]`) and the bottom-right puck are visible, `↑` stays centered horizontally above the puck and glides smoothly upward/downward via GPU `transform` (`280ms var(--ease-fluid)`, `--btt-lift: -62px` mobile / `-66px` desktop). Leaving or returning to the playing album runs a circle-to-circle WAAPI FLIP handoff between the playing disc surface and the corner puck.
- **Collapsible `Videos (N)`:** Placed below the tracklist and collapsed by default.

---

## 7. Motion Timing Contract

Motion reflects physical record mass. See [docs/MOTION_ARCHITECTURE.md](./docs/MOTION_ARCHITECTURE.md) for stacking, drag-portal, worker, liquid, and anti-glitch engineering invariants.

| Interaction | Timing / Curve |
| --- | --- |
| `1lp` open / close FLIP | `350ms` `cubic-bezier(0.24, 0.86, 0.24, 1)` / `270ms` `cubic-bezier(0.28, 0.82, 0.24, 1)`, `sagY: 0px`, bloom `620ms` |
| `2lp` open / close FLIP | `420ms` `cubic-bezier(0.30, 0.74, 0.12, 1)` / `330ms` `cubic-bezier(0.32, 0.72, 0, 1)`, `sagY: 2px`, bloom `700ms` |
| `3lp` open / close FLIP | `500ms` `cubic-bezier(0.36, 0.64, 0.10, 1)` / `395ms` `cubic-bezier(0.34, 0.66, 0.08, 1)`, `sagY: 4px`, bloom `780ms` |
| `boxset` open / close FLIP | `610ms` `cubic-bezier(0.42, 0.56, 0.12, 1)` / `475ms` `cubic-bezier(0.38, 0.60, 0.08, 1)`, `sagY: 7px`, bloom `880ms` |
| Directional shelf carousel | `520ms` `cubic-bezier(0.32, 0.72, 0, 1)` coupled slide + vertical plank FLIP (`740ms` lock fallback) |
| Page & sub-tab handoff | `220ms` ghost exit (`cubic-bezier(0.4, 0, 0.2, 1)`) + `360ms` incoming glide (`25ms` delay) |
| 2-phase single-face disc flip | `820ms` total (`410ms` to a thin visible edge + `410ms` opposite face reveal), interruptible mid-flight from the live computed angle with zero instant snap |
| Release Studio drawer (`PressingStudioDrawer`) | `280ms` enter / `180ms` exit (`195ms` unmount timer; desktop right-slide `drawerOut`, mobile bottom-sheet `studioSheetOut`) |
| Studio floating panel (`StudioFloatingPanel`) | `200ms` enter / `140ms` exit (`150ms` unmount timer; desktop right-edge pop `studioFloatingEdgeOut`, mobile centered `studioFloatingOut`) |
| Portaled popovers (`DiscogsLinksMenu`) | `150ms` enter / `130ms` exit (`140ms` unmount timer; `.popover-panel-enter` / `.popover-panel-exit`) |
| Nested sub-overlay exit budget | All overlays hostable inside an album detail view finish exiting in `<= 200ms` (strictly `< 210ms` fade-close) and trigger exit on frame 0 via `OverlayHostProvider` + `useAnimatedMount` |
| Coupled mobile/tablet stack FLIP | `280ms` `cubic-bezier(0.22, 1, 0.36, 1)` |
| `FloatingVinylPuck` pop-in / slide-out / FLIP | `260ms` pop-in / `240ms` right-slide exit / `400ms` forward & `380ms` reverse circle-to-circle FLIP (`cubic-bezier(0.22, 1, 0.36, 1)`) |
| Back-to-top vertical glide | `280ms` `var(--ease-fluid)` GPU `transform` (`--btt-lift: -62px` mobile / `-66px` desktop) |
| Room lighting palette change | `1.6s` `ease` across all registered lighting tokens (Auto switching at a boundary or a manual pick); no transition on first paint |
| Reduced motion | `@media (prefers-reduced-motion: reduce)` and `prefersReducedMotion()` bypass non-essential transforms, flips, liquid slosh, disc spin, and the room lighting fade (palettes switch instantly) |

---

## 8. Secondary Pages Blueprint

- **Portfolio (`StatsPage`):** Flat hairline KPI rule strip (`Releases`, `Cost Basis`, `Market Value`, `Net Return`), brass collection value curve, editorial return ledger + genre/retailer/year breakdowns.
- **Purchases (`PurchasesPage`):** Hairline KPI strip, sliding brass underline sub-tabs (`Receipt Intake`, `Pre-Orders & Unassigned`, `Triage`). Dropzone & bundle match review cards sit on `#1d1915`; verified orders, pre-orders, and triage queues sit flat on hairline rows.
- **Wantlist (`WantlistPage` + `WantlistDrawer`):** Clean editorial ledger (never on walnut planks), hairline KPI strip, quiet sage left-accented alert bar, sliding filter tabs (`All`, `Target Hits`, `Grails`, `In Stock`), and slide-over `#1d1915` Watch Drawer. Defaults to **restock-only alerts (`0 → 1+`)** (configurable in Settings via `wantlist_restock_only_alerts`) with live background polling, a zero-blur bottom-corner in-app toast stack (`z-[60]`), and opt-in browser Web Notifications (with a Test button). Uses **`Tracked Low` / `Tracked High`** terminology: badges and `new_low` alerts require `>= 2` priced observations and a real downward spread (`>= $2.00` or `>= 5%`), displaying range and `tracking_since` / observation-count context.
- **Settings & Modals:** Flat hairline-ruled configuration sections including **Track Previews (Apple Music)** curation and **Static Showcase Export** status/manual rebuild (when `SHOWCASE_EXPORT_DIR` is configured). Modals (`CoverAuditModal`, `CoverPickerModal`, `SeriesManagerModal`, `ReleasePickerModal`, `ConfirmDialog`) share `#1d1915` rectangular surfaces, `1px` borders, and brass primary CTAs.

---

## 9. Full-App vs. Static Showcase Matrix

| Surface | Full App (`index.html`) | Static Showcase (`showcase.html` → `dist-showcase/`) |
| --- | --- | --- |
| **Top Bar Right** | Horizontal nav tabs + inline metrics + room lighting lamp + `Sync` button | `N Records · M LPs` + room lighting lamp + optional `GitHub` link |
| **Shelf Caption** | `Format · Market Value` + Gain % (or `No Cost`) | `Format` + `Release Year` |
| **Table Columns** | `Release \| Format \| Year \| Retailer \| Paid \| Market \| Delta \| Rating` | `Release \| Format \| Year \| Style \| Franchise` |
| **Detail Right Column** | Overview, Tracklist, Audio Previews, Videos, Notes, Valuation, plus `Manage & Ledger` tab | Tracklist, Audio Previews, Videos, `Share` link copy (`release/<id>/`), and public pressing metadata only |
| **Data & Network** | Live FastAPI backend + SQLite + Discogs/iTunes sync | Zero-API static bundle (`./data/collection.json`, `./covers/`, and `release/<id>/index.html` OG stubs); **0** `/api/` strings in `dist-showcase/assets/*.js` or `release/*/index.html`, and `TracklistView.tsx`, `FloatingVinylPuck.tsx`, `useTrackPreviewAudio.ts`, `randomSpin.ts`, `ShowcaseApp.tsx`, and `ShowcaseReleaseDetail.tsx` never import `api.ts` |
