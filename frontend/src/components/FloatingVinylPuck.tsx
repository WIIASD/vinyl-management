import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Pause,
  Play,
  SkipForward,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { flipLiquidSim, pushLiquidMotion } from "../lib/liquidSim";
import { prefersReducedMotion, useAnimatedMount } from "../lib/useAnimatedMount";
import {
  formatPreviewTime,
  type NowPlayingMeta,
  type TrackPreviewState,
} from "../lib/useTrackPreviewAudio";
import type { DiscFace } from "../lib/vinylPressing";
import { VinylDiscSvg } from "./VinylDiscSvg";

const RING_RADIUS = 26.5;
const CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const FLIP_PHASE_MS = 340;
const SWAP_OUT_MS = 240;
const SWAP_IN_MS = 300;
const ANIM_SAFETY_BUFFER_MS = 80;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export interface FloatingVinylPuckProps {
  open: boolean;
  meta: NowPlayingMeta | null;
  preview: TrackPreviewState;
  hasNext?: boolean;
  onNext?: () => void;
  canJump?: boolean;
  jumpLabel?: string;
  onJump?: () => void;
  onDismiss: () => void;
  isViewingPlayingAlbum?: boolean;
}

export function FloatingVinylPuck({
  open,
  meta,
  preview,
  hasNext = false,
  onNext,
  canJump = false,
  jumpLabel,
  onJump,
  onDismiss,
  isViewingPlayingAlbum = false,
}: FloatingVinylPuckProps) {
  const { mounted, exiting } = useAnimatedMount(open, 250);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!mounted) {
      setExpanded(false);
    }
  }, [mounted]);

  const lastMetaRef = useRef<NowPlayingMeta | null>(null);
  if (open && meta) {
    lastMetaRef.current = meta;
  }
  const liveShowDismiss = open && !expanded && !preview.isPlaying && !preview.isLoading;
  const lastShowDismissRef = useRef(false);
  if (open) {
    lastShowDismissRef.current = liveShowDismiss;
  }
  const showDismiss = open ? liveShowDismiss : lastShowDismissRef.current;

  const activeMeta = open && meta ? meta : lastMetaRef.current;
  const isRendered = Boolean(mounted && activeMeta);

  const [displayedMeta, setDisplayedMeta] = useState<NowPlayingMeta | null>(() => activeMeta);
  const [discTransitionKind, setDiscTransitionKind] = useState<"none" | "flip" | "swap">("none");

  const discMotionRef = useRef<HTMLSpanElement | null>(null);
  const discAnimRef = useRef<Animation | null>(null);
  const discTimerRef = useRef<number | null>(null);
  const transitionTokenRef = useRef(0);
  const prevOpenRef = useRef(open);
  const prevMetaKeyRef = useRef<{ releaseId: number; discIdx: number; face: DiscFace } | null>(null);
  const isViewingPlayingAlbumRef = useRef(isViewingPlayingAlbum);
  isViewingPlayingAlbumRef.current = isViewingPlayingAlbum;
  const hoverLiquidRef = useRef<{ x: number; y: number; t: number } | null>(null);

  const cancelDiscTransition = useCallback(() => {
    transitionTokenRef.current += 1;
    if (discTimerRef.current !== null) {
      window.clearTimeout(discTimerRef.current);
      discTimerRef.current = null;
    }
    const anim = discAnimRef.current;
    if (anim) {
      discAnimRef.current = null;
      anim.onfinish = null;
      anim.cancel();
    }
    const motionEl = discMotionRef.current;
    if (motionEl) {
      motionEl.style.transform = "";
      motionEl.style.opacity = "";
    }
    setDiscTransitionKind("none");
  }, []);

  useEffect(
    () => () => {
      transitionTokenRef.current += 1;
      if (discTimerRef.current !== null) {
        window.clearTimeout(discTimerRef.current);
        discTimerRef.current = null;
      }
      const anim = discAnimRef.current;
      if (anim) {
        discAnimRef.current = null;
        anim.onfinish = null;
        anim.cancel();
      }
      const motionEl = discMotionRef.current;
      if (motionEl) {
        motionEl.style.transform = "";
        motionEl.style.opacity = "";
      }
    },
    [],
  );

  useLayoutEffect(() => {
    if (!open || !meta) {
      cancelDiscTransition();
      setDisplayedMeta(activeMeta);
      prevOpenRef.current = open;
      prevMetaKeyRef.current = meta
        ? { releaseId: meta.releaseId, discIdx: meta.discIdx, face: meta.face }
        : null;
      return;
    }

    if (!prevOpenRef.current) {
      cancelDiscTransition();
      setDisplayedMeta(meta);
      prevOpenRef.current = true;
      prevMetaKeyRef.current = {
        releaseId: meta.releaseId,
        discIdx: meta.discIdx,
        face: meta.face,
      };
      return;
    }

    const prev = prevMetaKeyRef.current;
    prevMetaKeyRef.current = {
      releaseId: meta.releaseId,
      discIdx: meta.discIdx,
      face: meta.face,
    };

    const kind: "none" | "flip" | "swap" =
      prev &&
      prev.releaseId === meta.releaseId &&
      prev.discIdx === meta.discIdx &&
      prev.face !== meta.face
        ? "flip"
        : prev && (prev.releaseId !== meta.releaseId || prev.discIdx !== meta.discIdx)
          ? "swap"
          : "none";

    if (kind === "none") {
      if (discAnimRef.current === null) {
        setDisplayedMeta(meta);
      }
      return;
    }

    const motionEl = discMotionRef.current;
    if (prefersReducedMotion() || !motionEl || typeof motionEl.animate !== "function") {
      cancelDiscTransition();
      setDisplayedMeta(meta);
      return;
    }

    cancelDiscTransition();
    const token = ++transitionTokenRef.current;
    const targetMeta = meta;
    setDiscTransitionKind(kind);

    let p1Keyframes: Keyframe[];
    let p1Options: KeyframeAnimationOptions;
    let p1Duration: number;
    let p2Keyframes: Keyframe[];
    let p2Options: KeyframeAnimationOptions;
    let p2Duration: number;

    let dir: 1 | -1 = 1;
    if (kind === "flip") {
      dir = targetMeta.face === "back" ? 1 : -1;
      p1Duration = FLIP_PHASE_MS;
      p2Duration = FLIP_PHASE_MS;
      p1Keyframes = [
        { transform: "rotateY(0deg)" },
        { transform: `rotateY(${dir * 90}deg)` },
      ];
      p1Options = {
        duration: p1Duration,
        easing: "cubic-bezier(0.42, 0, 1, 1)",
        fill: "forwards",
      };
      p2Keyframes = [
        { transform: `rotateY(${-dir * 90}deg)` },
        { transform: "rotateY(0deg)" },
      ];
      p2Options = {
        duration: p2Duration,
        easing: "cubic-bezier(0, 0, 0.58, 1)",
        fill: "forwards",
      };
    } else {
      dir =
        prev &&
        prev.releaseId === targetMeta.releaseId &&
        targetMeta.discIdx < prev.discIdx
          ? -1
          : 1;
      p1Duration = SWAP_OUT_MS;
      p2Duration = SWAP_IN_MS;
      p1Keyframes = [
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
        { transform: `translate3d(${-dir * 110}%, 0, 0) scale(0.86)`, opacity: 0 },
      ];
      p1Options = {
        duration: p1Duration,
        easing: "cubic-bezier(0.4, 0, 1, 1)",
        fill: "forwards",
      };
      p2Keyframes = [
        { transform: `translate3d(${dir * 110}%, 0, 0) scale(0.86)`, opacity: 0 },
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
      ];
      p2Options = {
        duration: p2Duration,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      };
    }

    let p1Done = false;
    const p1 = motionEl.animate(p1Keyframes, p1Options);
    discAnimRef.current = p1;

    const finishPhase1 = () => {
      if (p1Done || transitionTokenRef.current !== token) return;
      p1Done = true;
      if (discTimerRef.current !== null) {
        window.clearTimeout(discTimerRef.current);
        discTimerRef.current = null;
      }

      if (
        kind === "flip" &&
        targetMeta.disc.finish === "liquid" &&
        !isViewingPlayingAlbumRef.current
      ) {
        flipLiquidSim(`${targetMeta.releaseId}-${targetMeta.discIdx}`, dir, true);
      }

      flushSync(() => setDisplayedMeta(targetMeta));

      if (kind === "swap" && targetMeta.disc.finish === "liquid") {
        pushLiquidMotion(`${targetMeta.releaseId}-${targetMeta.discIdx}`, {
          discAccelX: -dir * 7.5,
          discAccelY: 0,
          kickX: -dir * 1.5,
        });
      }

      // Start Phase 2 BEFORE cancelling Phase 1 so the disc never blinks at the midpoint.
      let p2Done = false;
      const p2 = motionEl.animate(p2Keyframes, p2Options);
      discAnimRef.current = p2;
      p1.onfinish = null;
      p1.cancel();

      const finishPhase2 = () => {
        if (p2Done || transitionTokenRef.current !== token) return;
        p2Done = true;
        if (discTimerRef.current !== null) {
          window.clearTimeout(discTimerRef.current);
          discTimerRef.current = null;
        }
        motionEl.style.transform = "";
        motionEl.style.opacity = "";
        p2.onfinish = null;
        p2.cancel();
        if (discAnimRef.current === p2) {
          discAnimRef.current = null;
        }
        setDiscTransitionKind("none");
      };

      p2.onfinish = finishPhase2;
      discTimerRef.current = window.setTimeout(
        finishPhase2,
        p2Duration + ANIM_SAFETY_BUFFER_MS,
      );
    };

    p1.onfinish = finishPhase1;
    discTimerRef.current = window.setTimeout(
      finishPhase1,
      p1Duration + ANIM_SAFETY_BUFFER_MS,
    );
  }, [open, meta, activeMeta, cancelDiscTransition]);

  if (!isRendered || !activeMeta) {
    return null;
  }

  const shownMeta = displayedMeta ?? activeMeta;
  const isShownLiquid = shownMeta.disc.finish === "liquid";
  const shownSeed = `${shownMeta.releaseId}-${shownMeta.discIdx}`;
  const pos = (activeMeta.position || "").trim();
  const trackTitle = activeMeta.title || preview.playingTitle || activeMeta.disc.label;
  const trackLine = pos ? `${pos} · ${trackTitle}` : trackTitle;
  const metaLabel =
    activeMeta.discCount > 1
      ? `LP ${activeMeta.discIdx + 1} · ${activeMeta.sideLabel}`
      : activeMeta.sideLabel || activeMeta.releaseTitle;
  const clampedProgress = Math.min(
    1,
    Math.max(0, Number.isFinite(preview.progress) ? preview.progress : 0),
  );
  const animClass = exiting ? "floating-puck-slide-out" : "floating-puck-pop-in";
  const resolvedJumpLabel = jumpLabel || "Open playing album";
  const trayTabIndex = expanded ? 0 : -1;

  return (
    <div className="pointer-events-none fixed bottom-[calc(20px+env(safe-area-inset-bottom,0px))] right-4 z-[28] sm:bottom-7 sm:right-7">
      <div
        data-testid="floating-vinyl-puck"
        data-state={exiting ? "exiting" : "open"}
        data-expanded={expanded ? "true" : "false"}
        data-puck-state={preview.isPlaying ? "playing" : "paused"}
        data-puck-loading={preview.isLoading ? "true" : "false"}
        data-playing-release={activeMeta.releaseId}
        data-playing-disc={activeMeta.discIdx}
        data-playing-face={activeMeta.face}
        style={{ ["--puck-accent" as string]: activeMeta.accentColor || "#d6a054" }}
        className={`pointer-events-auto relative inline-flex items-center rounded-full bg-[#191512] shadow-[0_14px_34px_rgba(0,0,0,0.74)] ring-1 ring-[rgba(246,241,232,0.18)] ${animClass}`.trim()}
      >
        <div
          data-expanded={expanded ? "true" : "false"}
          aria-hidden={!expanded}
          className={`puck-expand-tray ${expanded ? "" : "pointer-events-none"}`.trim()}
        >
          <div className="puck-expand-tray-inner">
            <div className="flex h-[50px] max-w-[calc(100vw-82px)] items-center gap-1.5 pl-4 pr-1.5 sm:h-[54px] sm:max-w-[356px] sm:gap-2 sm:pl-5">
              <div className="min-w-[116px] max-w-[160px] flex-1 sm:w-[186px] sm:max-w-[186px]">
                <div className="truncate font-serif text-[12.5px] font-medium leading-tight text-[#f6f1e8] sm:text-[13px]">
                  {trackLine}
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-1.5 font-mono text-[9px] uppercase tracking-[0.02em] text-[rgba(246,241,232,0.58)] tabular-nums sm:gap-2 sm:text-[9.5px] sm:tracking-[0.04em]">
                  <span className="truncate" data-testid="floating-puck-meta-label">
                    {metaLabel}
                  </span>
                  <span className="shrink-0">
                    {formatPreviewTime(preview.currentTime)} / {formatPreviewTime(preview.duration)}
                  </span>
                </div>
                <div className="mt-1 h-[2px] w-full overflow-hidden rounded-full bg-[rgba(246,241,232,0.12)]">
                  <div
                    data-testid="floating-puck-linear-progress"
                    className="h-full rounded-full transition-[width] duration-150 ease-linear"
                    style={{
                      width: `${Math.round(clampedProgress * 100)}%`,
                      backgroundColor: "var(--puck-accent)",
                    }}
                  />
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-testid="floating-puck-play-btn"
                  tabIndex={trayTabIndex}
                  aria-pressed={preview.isPlaying}
                  aria-label={preview.isPlaying ? "Pause preview" : "Resume preview"}
                  title={preview.isPlaying ? "Pause preview" : "Resume preview"}
                  onClick={() => preview.toggleCurrent()}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--puck-accent)] bg-[var(--puck-accent)]/15 text-[var(--puck-accent)] transition hover:bg-[var(--puck-accent)] hover:text-[#15120f] active:scale-[0.93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]"
                >
                  {preview.isLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : preview.isPlaying ? (
                    <Pause className="h-3 w-3 fill-current" />
                  ) : (
                    <Play className="ml-0.5 h-3 w-3 fill-current" />
                  )}
                </button>

                <button
                  type="button"
                  data-testid="floating-puck-next-btn"
                  tabIndex={trayTabIndex}
                  aria-label="Next track"
                  title="Next track"
                  disabled={!hasNext || !onNext}
                  onClick={() => onNext?.()}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.82)] transition hover:border-[var(--puck-accent)] hover:text-[#f6f1e8] active:scale-[0.93] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-[rgba(246,241,232,0.16)] disabled:hover:text-[rgba(246,241,232,0.82)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]"
                >
                  <SkipForward className="h-3 w-3" />
                </button>

                {canJump && onJump && (
                  <button
                    type="button"
                    data-testid="floating-puck-jump-btn"
                    tabIndex={trayTabIndex}
                    aria-label={resolvedJumpLabel}
                    title={resolvedJumpLabel}
                    onClick={onJump}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.82)] transition hover:border-[var(--puck-accent)] hover:text-[var(--puck-accent)] active:scale-[0.93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  data-testid="floating-puck-stop-btn"
                  tabIndex={trayTabIndex}
                  aria-label="Stop and dismiss preview"
                  title="Stop preview"
                  onClick={onDismiss}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[rgba(246,241,232,0.14)] text-[rgba(246,241,232,0.58)] transition hover:border-[rgba(246,241,232,0.34)] hover:text-[#f6f1e8] active:scale-[0.93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <button
          type="button"
          data-testid="floating-puck-toggle-btn"
          aria-expanded={expanded}
          aria-label={expanded ? "Collapse mini player" : "Expand mini player"}
          title={`${trackLine} — ${activeMeta.releaseTitle} · Click to ${expanded ? "collapse" : "expand"}`}
          onClick={() => {
            const nextExpanded = !expanded;
            setExpanded(nextExpanded);
            if (isShownLiquid) {
              pushLiquidMotion(shownSeed, {
                discAccelX: nextExpanded ? -6.5 : 6.5,
                discAccelY: 0,
                kickX: nextExpanded ? -1.3 : 1.3,
              });
            }
          }}
          onPointerMove={(e) => {
            if (!isShownLiquid) return;
            const now = typeof performance !== "undefined" ? performance.now() : Date.now();
            const prev = hoverLiquidRef.current;
            if (!prev) {
              hoverLiquidRef.current = { x: e.clientX, y: e.clientY, t: now };
              return;
            }
            const dt = now - prev.t;
            if (dt < 16) return;
            const vx = (e.clientX - prev.x) / dt;
            const vy = (e.clientY - prev.y) / dt;
            hoverLiquidRef.current = { x: e.clientX, y: e.clientY, t: now };
            pushLiquidMotion(shownSeed, {
              discAccelX: clamp(vx * 3.8, -10, 10),
              discAccelY: clamp(vy * 3.8, -10, 10),
              tiltDeg: clamp(vx * 2.5, -14, 14),
            });
          }}
          onPointerLeave={() => {
            if (hoverLiquidRef.current && isShownLiquid) {
              pushLiquidMotion(shownSeed, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
            }
            hoverLiquidRef.current = null;
          }}
          className="group relative inline-flex h-[50px] w-[50px] shrink-0 items-center justify-center rounded-full bg-[#191512] p-[4px] transition-transform duration-150 hover:scale-[1.03] active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)] sm:h-[54px] sm:w-[54px]"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 56 56"
            className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
          >
            <circle
              cx="28"
              cy="28"
              r={RING_RADIUS}
              stroke="rgba(246,241,232,0.14)"
              strokeWidth="2"
              fill="none"
            />
            <circle
              cx="28"
              cy="28"
              r={RING_RADIUS}
              stroke="var(--puck-accent)"
              strokeWidth="2"
              strokeLinecap="round"
              fill="none"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - clampedProgress)}
              data-puck-progress=""
            />
          </svg>

          <span
            data-testid="floating-puck-disc-viewport"
            style={{ perspective: "240px" }}
            className={`relative block h-full w-full rounded-full ${discTransitionKind === "swap" ? "overflow-hidden" : "overflow-visible"}`}
          >
            <span
              ref={discMotionRef}
              data-testid="floating-puck-disc-motion"
              data-disc-transition={discTransitionKind}
              data-displayed-disc={shownMeta.discIdx}
              data-displayed-face={shownMeta.face}
              className="block h-full w-full will-change-transform"
            >
              <span
                data-spin-state={preview.isPlaying ? "running" : "paused"}
                className={`${isShownLiquid ? "" : "now-playing-mini-spin "}block h-full w-full overflow-hidden rounded-full [&_svg]:block [&_svg]:h-full [&_svg]:w-full`}
              >
                <VinylDiscSvg
                  disc={shownMeta.disc}
                  uid={`floating-puck-${shownMeta.releaseId}-${shownMeta.discIdx}`}
                  patternSeed={shownSeed}
                  coverSrc={shownMeta.coverSrc}
                  sideLabel={shownMeta.sideLabel}
                  isBackFace={shownMeta.face === "back"}
                  mini
                  liveLiquid
                  miniSpinState={preview.isPlaying ? "running" : "paused"}
                />
              </span>
            </span>
          </span>

          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
          >
            {preview.isLoading ? (
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#15120f]/90 ring-1 ring-[var(--puck-accent)]/70">
                <Loader2 className="h-3 w-3 animate-spin text-[var(--puck-accent)]" />
              </span>
            ) : !preview.isPlaying && !expanded ? (
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#15120f]/90 ring-1 ring-[var(--puck-accent)]">
                <Pause className="h-3 w-3 fill-current text-[var(--puck-accent)] group-hover:hidden" />
                <ChevronLeft className="hidden h-3.5 w-3.5 text-[var(--puck-accent)] group-hover:block" />
              </span>
            ) : (
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#15120f]/82 text-[#f6f1e8] opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                {expanded ? (
                  <ChevronRight className="h-3.5 w-3.5" />
                ) : (
                  <ChevronLeft className="h-3.5 w-3.5" />
                )}
              </span>
            )}
          </span>
        </button>

        {showDismiss && (
          <button
            type="button"
            data-testid="floating-puck-dismiss-btn"
            aria-label="Stop and dismiss preview"
            title="Stop preview"
            onClick={onDismiss}
            className="absolute -right-1 -top-1 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full border border-[rgba(246,241,232,0.28)] bg-[#1d1915] text-[rgba(246,241,232,0.85)] shadow-[0_4px_10px_rgba(0,0,0,0.6)] transition hover:border-[var(--puck-accent)] hover:text-[#f6f1e8] active:scale-[0.92]"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}
