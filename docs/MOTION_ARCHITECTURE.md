# Vinyl Archive — Motion & Rendering Architecture

This companion reference to [DESIGN.md](../DESIGN.md) records the low-level rendering, animation, physics, pointer-capture, and static-export invariants that keep transitions glitch-free across Chromium, WebKit, desktop, and mobile touch viewports.

---

## 1. Web Worker Procedural Texture Pool (`vinylTexture*.ts`)

- **Off-main-thread synthesis:** `vinylTexture.ts`, `vinylTextureCore.ts`, and `vinylTexture.worker.ts` synthesize seeded vinyl disc textures (`DEFAULT_FULL_SIZE = 384`, `DEFAULT_MINI_SIZE = 64`) off the main thread in a priority Web Worker pool using `OffscreenCanvas.convertToBlob({ type: "image/png" })` into `blob:` URLs (with deterministic SVG fallbacks when Canvas 2D is unavailable, e.g., jsdom).
- **Shared groove LUT & prefetching:** A shared cached groove lookup table, idle overlay warming, and card hover prefetching (`prefetchReleaseVinylTextures`) keep album-open FLIP transitions immediate even on multi-LP sets and table rows.
- **Grooves & sheen composition:** Non-liquid discs composite 4× supersampled concentric micro-grooves (`140+` grooves, dead-wax runout, glossy track gaps) rotating inside `.disc-rotor` underneath a stationary anisotropic double-bowtie specular sheen (`getVinylSheenOverlayUrl`). Picture discs skip the opaque paper label for full-bleed laminated artwork with a bare recessed spindle bore.
- **Zero-blur invariant:** All texture compositing, lighting gradients, and shadows forbid `ctx.filter`, `shadowBlur`, `backdrop-filter`, `filter: blur(...)`, and `<feGaussianBlur>`.

---

## 2. Live Liquid Vinyl Simulation (`liquidSim.ts`)

- **Physics & field rendering:** On full-size `liquid` pressings (`!mini`), a `60fps` Canvas 2D spatial-hash fluid simulation (`12×12` grid, 2 substeps/frame, `192×192` smoothstep metaball field upscaled onto `.vinyl-liquid-canvas`) renders inside `.vinyl-disc-surface` beneath rotating grooves (`opacity: 0.36`).
- **Unified physics preset (`LIQUID_PARAMS`):** All `liquid` pressings share a single 115-particle cohesive tumbling-pocket physics preset (4 organic seeded pockets, high cohesion, moderate turntable drag and centrifugal push) so fluid forms rounded droplets and pockets across the annular chamber instead of smearing against the outer rim. `buildPalette` adapts translucent acrylic shell and dark/light/colored meniscus shading per pressing.
- **Shared seed registry:** Simulation state lives in a shared per-seed registry (`400ms` grace period) so lifting a disc into the `document.body` drag portal or landing it back preserves exact fluid state with zero jump while pausing the source `<canvas>` to avoid double-stepping.
- **Motion injection:** `pushLiquidMotion` feeds drag acceleration inertia, tilt gravity, and hover brush kicks. Disabled under `prefers-reduced-motion` via `renderStaticLiquidFrame`; rendered static in `mini` swatches.
- **Flip mirroring:** `flipLiquidSim` mirrors particle state horizontally across the Y-axis (`x -> -x`, `xPrev -> -xPrev`, `vx -> -vx`, plus `extAccelX` / `pendingKickX`) at the exact `90deg` flip midpoint (with a subtle slosh kick on live flips), keeping the live `rAF` loop mounted with zero teardown while the fluid tumbles back down under gravity and clockwise drag. Reduced-motion static frames re-render mirrored via `renderStaticLiquidFrame(..., isBackFace)`.

---

## 3. `VinylStage` Stacking, Blink Prevention & Single-Foreground Disc

- **Back-to-front DOM order & isolation:** Discs render `n-1` down to `0` inside an isolated `.sleeve-stage` (`isolation: isolate`) ahead of a permanently GPU-composited `#heroCover` (`z-index: 20`). Fanned/tucked discs sit at `z-index: 14 - i`; only the active foreground disc promotes to `z-index: 30`.
- **Anti-blink WAAPI contract:** Delayed WAAPI animations use `fill: "both"`, resting transforms/styles are committed synchronously *before* cancelling animations, and `opacity` transitions stay disabled during retract (`.vinyl-disc.is-retracting`) so neither Chromium nor WebKit flashes opacity or swaps stacking order during open, close, or sibling switches.
- **Zero-overlap covered-disc pull-out:** Blocking discs remain `100%` opaque (`opacity: 1`) and tuck gently behind the jacket while `#heroCover` recoils `-22px`. The selected disc travels strictly behind blocking discs (`14 - i`) until clearing both sleeve and blocking discs at its apex (`0px` overlap), then promotes to `z-index: 30` and swings forward.
- **Path B — single foreground disc at a time:** Selecting another disc or starting a preview on a different LP returns the previous foreground disc behind the sleeve first (dropping to `14 - prevIdx` on Beat 1) before promoting the incoming disc to `z-index: 30`. Playing audio keeps the tucked disc spinning fast (`playbackRate = 9.5` over `38s` → `4s/rev`) on its active face without leaving an extra foreground disc floating in front.
- **2-phase `820ms` single-face flip:** Each flip animates `.vinyl-disc-flipper` in two `410ms` phases (`rotateY(0 → 90deg)`, synchronous face/label swap and rotor time restoration, `rotateY(-90deg → 0)`), avoiding dual-face DOM rendering and mid-flip specular flashes. `Flip` buttons stay disabled while the focused disc is playing a preview.
- **Close safety:** Closing a Gatefold detail overlay while any disc is pulled out awaits `retractDiscs()` to tuck every disc behind the sleeve before running the reverse sleeve FLIP.
- **One-time first-visit tug micro-peek:** After initial fan-in settles (`enterDelayMs ?? discDelay` + `discDur + 220ms`, or `180ms` under reduced motion), if `vinyl_stage_interact_hint_v1` is unset in `localStorage` and no disc is focused/dragged, `VinylStage` displays the `.vinyl-interact-hint` pill (`z-[26]`, outside scaled `.sleeve-stage`, `useAnimatedMount` `200ms` exit) and fires a single `920ms` non-filling WAAPI tug on LP 1 (`+18px`, `-1.5px`, `+2.4deg` peak, tracked via `tugAnimRef` so it releases cleanly back to `restTransform(0)` with zero stuck offset) plus a subtle `pushLiquidMotion` kick on liquid pressings. Closing before the hint appears never marks it seen; interacting with any disc or letting the `6500ms` auto-dismiss timer expire cancels `tugAnimRef` and persists `vinyl_stage_interact_hint_v1 = "1"`.

---

## 4. `document.body` Drag Portal & Android Chrome Touch Lock

- **Touch lock:** `.vinyl-disc`, `.vinyl-disc-surface`, `.vinyl-disc svg`, and `.disc-hit` declare `touch-action: none` so Android Chrome never steals horizontal or vertical drags for page scrolling. Pointer capture lives on the always-visible `.sleeve-stage` container (avoiding Chromium `pointercancel` when the source disc hides during portal handoff) paired with an immediate `{ passive: false }` `touchmove` `preventDefault()` lock attached on touch `pointerdown` (`> 3px` slop or active drag).
- **Two-phase drag:**
  - *Phase A (`< 28px` travel, after `> 8px` slop):* Slides the disc gently behind the sleeve (`310ms` spring-back on release).
  - *Phase B (`>= 28px` travel, or immediately from `is-front`):* Promotes the disc to an unclipped `position: fixed; z-index: 200` `document.body` portal preserving exact rendered diameter, procedural `patternSeed`, live fluid sim seed, `.disc-rotor` animation phase, and `playbackRate`.
- **Drop & return choreography:** Releasing a pulled disc springs it onto the front inspection slot (`380–520ms`, `< 1px` alignment) while interpolating its drop-shadow to match `.is-front`. Dragging a foreground disc onto the right side of the album returns it via a 2-beat apex arc (`290–400ms` Beat 1 + `280ms` cover/tuck, `420ms` Beat 2 right-side return + matching cover/un-tuck). Click pull-out/return/switch mirror the same physical mass (`290/390ms` pull-out, `270/380ms` return, `230/260ms` out & `280ms + 90ms/390ms` in direct switch). Hidden target discs pre-warm with `transition: none` and swap visibility synchronously before cancelling WAAPI.

---

## 5. Cover FLIP, Scale Compensation, Root Backdrop Portal & Swipe-Back Detection

- **Root viewport backdrop portal (`detail-backdrop-slot`, `z-[18]`):** Both `Layout.tsx` and `ShowcaseApp.tsx` mount a fixed root backdrop slot directly inside `.listening-stage` (between the base shelf/`back-to-top-btn` and `layout-overlay-scroll` at `z-20`, beneath `layout-header-shell` at `z-30`). `ReleaseDetailPage` and `ShowcaseReleaseDetail` portal `.detail-scrim` and `.detail-ambient` into it with `position: absolute` so iOS/iPadOS WebKit never clips `position: fixed` backdrops inside overflow-scroll containers. While a Gatefold detail overlay is `opening` or `open`, `<header data-immersive="true">` keeps its thin `rgba(242, 236, 225, 0.13)` bottom separation hairline while lifting muted text/icon contrast (`rgba(246, 241, 232, 0.72)`) so the album world continues seamlessly behind the top bar.
- **Dynamic `<meta name="theme-color">`:** Both `index.html` and `showcase.html` declare `<meta name="theme-color" content="#171411" />`. `buildReleaseThemeColor` blends the album's `primary` color toward `#15120f` by `24%` (falling back to `#221b14`), and `applyDocumentThemeColor` updates `<meta name="theme-color">`, `documentElement.style.backgroundColor`, and `body.style.backgroundColor`, restoring `#171411` immediately on close or unmount.
- **Clean shelf vacancy:** During open and close FLIP, `setCardCoverHidden` hides the entire `.sleeve-frame` wrapper (`[data-transition-cover]`, media, and badges) so no empty box, border, or shadow lingers on the walnut plank.
- **Scale compensation:** Both FLIP directions divide viewport `dx` / `dy` deltas by the sleeve's effective CSS transform scale (`rect.width / el.offsetWidth`) so mobile scaled stages (`--s < 1`) land pixel-accurately with zero end-of-flight snap.
- **Animatable packaging thickness:** Physical edges (`.pkg-edge-right`, `.pkg-spine`, `.pkg-top-lid`) are shared real DOM children on `#heroCover` and flying `.flip-clone` nodes (`z-index: 160`, `--edge-s` keeping mobile scaling exact). Thickness extrudes over `22% → 94%` of open FLIP and flattens over `0% → 72%` of close FLIP.
- **Sleeve-first reveal & 4-beat sibling switch:** Discs stay hidden (`visibility: hidden`, `opacity: 0`) behind the jacket until `openMs` settles. Prev/Next sibling switches retract discs, sweep the outgoing sleeve offscreen while fading metadata (`release-exit-sibling-*`) and shrinking `[data-testid="gatefold-divider"]`, glide the incoming sleeve in with discs held tucked (`holdForFlight`), then fan discs out.
- **Browser swipe-back (`hashchange`):** Clicking `Back`, pressing `Escape`, or clicking the active nav tab runs the full reverse FLIP. External browser Back / mobile swipe-back (`hashchange` not initiated by the app) closes the overlay immediately with zero close animation so it never fights native OS swipe transitions.
- **Shared origins & safe-viewport reveal:** Collection shelf cards, Collection table rows, Portfolio Top Winners & Losers, and Purchases rows share `transitionOrigin.ts` (zero `api.ts` imports). Clicking a shelf cover, caption, or table row whose cover is partially hidden behind the sticky utility bar or clipped at the bottom edge runs a smooth cubic-out `requestAnimationFrame` reveal scroll (`100–180ms`) inside `.app-scroll`, then re-measures the unobstructed cover before launching the open FLIP (fully visible cards and `prefers-reduced-motion` launch synchronously with `0ms` delay). Close FLIP uses `findReleaseCardInSafeViewport` to synchronously adjust `.app-scroll.scrollTop` so the landing slot clears the sticky bar before measuring, and Random Spin (`findVisibleReleaseOrigin`) restricts FLIP launches to covers completely within the safe viewport bounds. `CollectionPage` and `ShowcaseApp` call `cancelPendingReleaseReveal()` on unmount and shelf group switches. Wantlist stays excluded because it opens the slide-over Watch Drawer.

---

## 6. Coupled Mobile/Tablet Focus Stack (`< 1024px`)

- **Scroll locking & flex stack:** CSS `:has([data-mobile-sheet-open="true"])` locks `[data-testid="layout-overlay-scroll"]` vertical scroll and converts the detail container into a `100dvh` flex column centering the vinyl stage above `.mobile-disc-sheet` with a `20px` gap (`gap-5`). Only the tracklist body inside `.mobile-disc-sheet` scrolls when content overflows.
- **Chrome collapse safety:** Mobile (`< 640px`) collapses `.layout-header-collapse` and `.focus-chrome-collapse` via `grid-template-rows: 1fr → 0fr` (`260ms`, `visibility: hidden` after transition), but freezes collapse updates while a `position: fixed` drag portal is mid-flight so landing coordinates never drift.
- **Height FLIP:** Switching between discs or `All` in focused mode runs a `280ms` (`cubic-bezier(0.22, 1, 0.36, 1)`) WAAPI transition on the coupled stack so height changes glide without snapping.

---

## 7. Directional Shelf Carousel (`shelfTransition.ts`)

- **Coupled wave & plank FLIP:** Grouping switches (`All` | `By Franchise` | `By Artist`) slide outgoing and incoming sleeves as a coupled carousel (`520ms`, `cubic-bezier(0.32, 0.72, 0, 1)`) with a guaranteed `56–96px` air gap clamped to stage width. `.shelf-track-masked` clips horizontally with zero blur while preserving vertical shadow bleed.
- **Vertical plank continuity:** Up to `8` matched `.walnut-shelf-block` rows (within `0.85 × viewportHeight`) vertically FLIP on the same `520ms` curve so planks carry exiting and entering sleeves together on the GPU compositor. Captions perform a non-overlapping handoff (`130ms` exit before `210ms` delayed entrance); section headers settle after `165ms`.
- **Interaction lock & cancellation:** While `data-shelf-transitioning="true"`, sleeves and captions disable pointer interaction (`pointer-events: none`, `tabIndex={-1}`, `aria-disabled="true"`, hover suppression) without dimming artwork, unlocking on completion (or a `740ms` fallback). Rapid re-clicks capture live transforms/plank rects, cancel superseded animations without ghost leaks, and reverse cleanly. Filtering, resizing, or switching to Table mode mid-flight cancels cleanly.

---

## 8. Directional Page & Sub-Tab Handoff (`pageTransition.ts`)

- Top-level tabs (`Collection | Portfolio | Purchases | Wantlist | Settings`) and Purchases sub-tabs (`Receipt Intake | Pre-Orders & Unassigned | Triage`) capture an inert sanitized ghost slice of the outgoing DOM (no live React tree duplication, charts, or active inputs), slide it out (`220ms`, `cubic-bezier(0.4, 0, 0.2, 1)`, `48–84px` clamped to stage width), and glide the live incoming view in from the opposite side (`360ms`, `cubic-bezier(0.32, 0.72, 0, 1)`, `25ms` delay). Rapid clicks cancel superseded transitions cleanly, and `prefers-reduced-motion` skips motion entirely.

---

## 9. Static Showcase Export (`showcase_exporter.py`)

- **Allowlisted atomic output:** When `SHOWCASE_EXPORT_DIR` is configured, `backend/app/services/showcase_exporter.py` atomically syncs the Vite `dist-showcase/` bundle, copies cached HD covers into `./covers/`, writes `./data/collection.json`, and emits minimal per-album Open Graph HTML stubs at `release/<id>/index.html` (using optional `SHOWCASE_PUBLIC_URL` for absolute `og:image`/`og:url`/`canonical` metadata and a subpath-safe hash redirect to `#/release/<id>`) strictly from public allowlist fields (excluding all purchases, valuations, prices, history, receipts, personal notes, conditions, wantlist, preorders, ratings, and `date_added`).
- **Zero-API bundle guarantee:** CI asserts zero `/api/` strings exist inside `frontend/dist-showcase/assets/*.js`, and static showcase modules (`ShowcaseApp.tsx`, `ShowcaseReleaseDetail.tsx`, `TracklistView.tsx`, `NowPlayingBar.tsx`, `FloatingVinylPuck.tsx`, `useTrackPreviewAudio.ts`, `randomSpin.ts`) never import `api.ts`.

---

## 10. Persistent Preview Playback, Same-Album `NowPlayingSlot` & `FloatingVinylPuck`

- **Root audio lifetime & singleton guard:** `App.tsx` and `ShowcaseApp.tsx` mount `useGlobalTrackPreview()` above overlay routes so 30s previews survive closing back to the main screen, tab switches, sibling navigation, and opening another album (clearing on Dismiss `×`, natural track end, logout, or unauthorized response). A module-level `activeInstanceStop` guard inside `useTrackPreviewAudio.ts` fades out any other hook instance (e.g., Settings preview curation) when playback starts or resumes. `TracklistView` scopes row keys via `keyScope={releaseId}` to prevent cross-album highlight collisions.
- **Same-album pop-in, squeeze-out & zero-ghost unmount:** `NowPlayingSlot` wraps `NowPlayingBar` (`stage` / `sheet` strictly within the playing album when `playingDiscIdx !== activeDiscIdx`) with `useAnimatedMount(open, skipExit ? 0 : 220)`, retaining `lastBarPropsRef` during the `210–220ms` squeeze-out collapse while returning `null` synchronously when `!open && skipExit` so overlay transitions never leave a ghost frame.
- **Cross-album / main-screen `FloatingVinylPuck` & circle-to-circle FLIP:** Leaving the playing album (closing to the main screen or stepping via Prev/Next/Random Spin) calls `capturePlayingDiscCircleRect()`, targeting the visible `[data-now-playing-mini-disc="true"]` circle first, then the active disc's `.vinyl-disc-surface`, and finally `[data-testid="release-hero-cover"]`, storing the snapshot in `detailToFloatingRef`. On open mount inside an outer transform-free fixed wrapper (`z-[28]`), `FloatingVinylPuck` consumes the handoff rect in `useLayoutEffect`, bypasses `.floating-puck-pop-in` (`data-handoff="true"`), and runs a one-shot `400ms` WAAPI FLIP (`cubic-bezier(0.22, 1, 0.36, 1)`) scaled (`0.65–1.55`) into the bottom-right corner. `FloatingVinylPuck` tracks **only** the WAAPI handoff animation in `handoffAnimRef` — never calling `el.getAnimations().forEach((a) => a.cancel())` on exit — so returning to the playing album or dismissing while paused runs `.floating-puck-slide-out` (`240ms`, `translate3d(76px, 0, 0) scale(0.92)` + fade) without being cancelled on frame 0; `showDismiss` is latched while `open === true` so `×` slides out with the puck when dismissed from paused and never flashes when exiting from a spinning state. The compact icon-only square `↑` button (`38×38px` mobile / `40×40px` desktop, centered above the puck) stays at a fixed bottom-right anchor and glides vertically via GPU `transform` (`translate3d(0, calc(var(--btt-lift) + var(--btt-hide-y)), 0)`, `280ms var(--ease-fluid)`, `--btt-lift: -62px` mobile / `-66px` desktop) driven by `data-lifted` and `data-visible`. `prefers-reduced-motion` skips both CSS and WAAPI motion.
