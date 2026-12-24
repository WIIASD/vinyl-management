import { Loader2, Pause, Play, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { prefersReducedMotion, useAnimatedMount } from "../lib/useAnimatedMount";
import type {
  NowPlayingHandoff,
  NowPlayingMeta,
  TrackPreviewState,
} from "../lib/useTrackPreviewAudio";
import { VinylDiscSvg } from "./VinylDiscSvg";

const RING_RADIUS = 26.5;
const CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0.55, Math.min(1.55, value));
}

function isNearViewport(r: DOMRect): boolean {
  const vh = typeof window !== "undefined" ? window.innerHeight || 900 : 900;
  return r.width > 0 && r.height > 0 && r.top < vh + 120 && r.bottom > -120;
}

function unrotatedRect(el: HTMLElement, r: DOMRect): { left: number; top: number; width: number; height: number } {
  const width = el.offsetWidth > 0 ? el.offsetWidth : r.width;
  const height = el.offsetHeight > 0 ? el.offsetHeight : r.height;
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  return { left: cx - width / 2, top: cy - height / 2, width, height };
}

export function findDetailReturnTargetRect(
  discIdx?: number,
): { left: number; top: number; width: number; height: number } | null {
  if (typeof document === "undefined") return null;

  const miniDiscEls = document.querySelectorAll<HTMLElement>(
    '[data-testid="layout-overlay-scroll"] [data-now-playing-mini-disc="true"]',
  );
  for (const el of miniDiscEls) {
    const r = el.getBoundingClientRect();
    if (isNearViewport(r)) {
      return unrotatedRect(el, r);
    }
  }

  if (discIdx !== undefined && discIdx >= 0) {
    const discSurface = document.querySelector<HTMLElement>(
      `[data-testid="layout-overlay-scroll"] [data-disc-idx="${discIdx}"] .vinyl-disc-surface`,
    );
    if (discSurface) {
      const r = discSurface.getBoundingClientRect();
      if (isNearViewport(r)) {
        return unrotatedRect(discSurface, r);
      }
    }
  }

  return null;
}

export function capturePlayingDiscCircleRect(
  container?: ParentNode | null,
  discIdx?: number,
): NowPlayingHandoff | null {
  if (typeof document === "undefined") return null;
  const root: ParentNode = container ?? document;

  const miniDiscEls = root.querySelectorAll<HTMLElement>('[data-now-playing-mini-disc="true"]');
  for (const el of miniDiscEls) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return {
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        kind: "bar",
      };
    }
  }

  if (discIdx !== undefined && discIdx >= 0) {
    const discEl = document.querySelector<HTMLElement>(
      `[data-testid="layout-overlay-scroll"] [data-disc-idx="${discIdx}"]`,
    );
    if (discEl) {
      const surfaceEl = discEl.querySelector<HTMLElement>(".vinyl-disc-surface");
      const surfaceRect = surfaceEl?.getBoundingClientRect() ?? null;
      const targetRect =
        surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0
          ? surfaceRect
          : discEl.getBoundingClientRect();
      if (targetRect.width > 0 && targetRect.height > 0) {
        return {
          rect: {
            left: targetRect.left,
            top: targetRect.top,
            width: targetRect.width,
            height: targetRect.height,
          },
          kind: "disc",
        };
      }
    }
  }

  const coverEl = root.querySelector<HTMLElement>('[data-testid="release-hero-cover"]');
  if (coverEl) {
    const r = coverEl.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return {
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        kind: "disc",
      };
    }
  }

  return null;
}

export interface FloatingVinylPuckProps {
  open: boolean;
  meta: NowPlayingMeta | null;
  preview: TrackPreviewState;
  onDismiss: () => void;
  consumeHandoff?: () => NowPlayingHandoff | null;
  returningToDetail?: boolean;
  onReturnComplete?: () => void;
}

export function FloatingVinylPuck({
  open,
  meta,
  preview,
  onDismiss,
  consumeHandoff,
  returningToDetail = false,
  onReturnComplete,
}: FloatingVinylPuckProps) {
  const activeReturn = Boolean(!open && returningToDetail && !prefersReducedMotion());
  const { mounted, exiting: standardExiting } = useAnimatedMount(open, activeReturn ? 0 : 250);
  const lastMetaRef = useRef<NowPlayingMeta | null>(null);
  if ((open || activeReturn) && meta) {
    lastMetaRef.current = meta;
  }
  const liveShowDismiss = open && !preview.isPlaying && !preview.isLoading;
  const lastShowDismissRef = useRef(false);
  if (open) {
    lastShowDismissRef.current = liveShowDismiss;
  }
  const showDismiss = open ? liveShowDismiss : activeReturn ? false : lastShowDismissRef.current;

  const activeMeta = (open || activeReturn) && meta ? meta : lastMetaRef.current;
  const isRendered = Boolean((mounted || activeReturn) && activeMeta);

  const animRef = useRef<HTMLDivElement>(null);
  const handoffAnimRef = useRef<Animation | null>(null);
  const [usedHandoff, setUsedHandoff] = useState(false);
  const wasOpenRef = useRef(false);
  const consumeHandoffRef = useRef(consumeHandoff);
  consumeHandoffRef.current = consumeHandoff;
  const onReturnCompleteRef = useRef(onReturnComplete);
  onReturnCompleteRef.current = onReturnComplete;
  const activeDiscIdxRef = useRef<number | undefined>(activeMeta?.discIdx);
  activeDiscIdxRef.current = activeMeta?.discIdx;

  useEffect(
    () => () => {
      handoffAnimRef.current?.cancel();
      handoffAnimRef.current = null;
    },
    [],
  );

  useLayoutEffect(() => {
    if (!isRendered) {
      wasOpenRef.current = false;
      setUsedHandoff(false);
      return;
    }

    const el = animRef.current;
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const handoff = consumeHandoffRef.current?.() ?? null;
      const reduce = prefersReducedMotion();

      if (handoff && el && !reduce && typeof el.animate === "function") {
        setUsedHandoff(true);
        el.dataset.handoff = "true";
        el.classList.remove("floating-puck-pop-in", "floating-puck-slide-out");
        const toRect = el.getBoundingClientRect();
        if (
          toRect.width > 0 &&
          toRect.height > 0 &&
          handoff.rect.width > 0 &&
          handoff.rect.height > 0
        ) {
          const dx =
            handoff.rect.left + handoff.rect.width / 2 - (toRect.left + toRect.width / 2);
          const dy =
            handoff.rect.top + handoff.rect.height / 2 - (toRect.top + toRect.height / 2);
          const scale = clampScale(handoff.rect.width / toRect.width);
          handoffAnimRef.current?.cancel();
          handoffAnimRef.current = null;
          const anim = el.animate(
            [
              {
                transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`,
                opacity: 0.92,
              },
              { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
            ],
            { duration: 400, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
          handoffAnimRef.current = anim;
          anim.onfinish = () => {
            if (handoffAnimRef.current === anim) {
              handoffAnimRef.current = null;
            }
            anim.cancel();
          };
        }
        return;
      }

      setUsedHandoff(false);
      return;
    }

    if (!open) {
      wasOpenRef.current = false;
    }
    if (standardExiting) {
      handoffAnimRef.current?.cancel();
      handoffAnimRef.current = null;
    }
  }, [isRendered, open, standardExiting]);

  useLayoutEffect(() => {
    if (!activeReturn || !isRendered) return;
    const el = animRef.current;
    handoffAnimRef.current?.cancel();
    handoffAnimRef.current = null;

    if (!el || typeof el.animate !== "function") {
      onReturnCompleteRef.current?.();
      return;
    }

    el.classList.remove("floating-puck-pop-in", "floating-puck-slide-out");
    el.style.opacity = "";
    el.style.visibility = "";
    el.style.transform = "translate3d(0, 0, 0)";

    let cancelled = false;
    let retryRaf = 0;
    const discIdx = activeDiscIdxRef.current;

    const launchFlight = (attempt: number) => {
      if (cancelled) return;
      const node = animRef.current;
      if (!node) {
        onReturnCompleteRef.current?.();
        return;
      }
      const toRect = findDetailReturnTargetRect(discIdx);
      if (!toRect) {
        if (attempt < 2) {
          retryRaf = window.requestAnimationFrame(() => launchFlight(attempt + 1));
          return;
        }
        onReturnCompleteRef.current?.();
        return;
      }
      const fromRect = node.getBoundingClientRect();
      if (
        fromRect.width <= 0 ||
        fromRect.height <= 0 ||
        typeof node.animate !== "function"
      ) {
        onReturnCompleteRef.current?.();
        return;
      }
      const dx = toRect.left + toRect.width / 2 - (fromRect.left + fromRect.width / 2);
      const dy = toRect.top + toRect.height / 2 - (fromRect.top + fromRect.height / 2);
      const scale = clampScale(toRect.width / fromRect.width);
      node.style.transform = "";
      handoffAnimRef.current?.cancel();
      handoffAnimRef.current = null;
      const anim = node.animate(
        [
          {
            transform: "translate3d(0, 0, 0) scale(1)",
            opacity: 1,
            offset: 0,
            easing: "cubic-bezier(0.32, 0.72, 0, 1)",
          },
          {
            transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`,
            opacity: 1,
            offset: 0.86,
            easing: "linear",
          },
          {
            transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`,
            opacity: 0,
            offset: 1,
          },
        ],
        {
          duration: 440,
          easing: "linear",
          fill: "forwards",
        },
      );
      handoffAnimRef.current = anim;
      anim.onfinish = () => {
        // Keep fill: "forwards" active and hide inline so the puck never snaps
        // back to bottom-right before React unmounts the DOM node.
        node.style.opacity = "0";
        node.style.visibility = "hidden";
        if (!cancelled) {
          onReturnCompleteRef.current?.();
        }
      };
    };

    launchFlight(0);

    return () => {
      cancelled = true;
      if (retryRaf) window.cancelAnimationFrame(retryRaf);
      el.style.transform = "";
      el.style.opacity = "";
      el.style.visibility = "";
      handoffAnimRef.current?.cancel();
      handoffAnimRef.current = null;
    };
  }, [activeReturn, isRendered]);

  if (!isRendered || !activeMeta) {
    return null;
  }

  const pos = (activeMeta.position || "").trim();
  const trackTitle = activeMeta.title || preview.playingTitle || activeMeta.disc.label;
  const clampedProgress = Math.min(
    1,
    Math.max(0, Number.isFinite(preview.progress) ? preview.progress : 0),
  );
  const animClass = activeReturn
    ? ""
    : standardExiting
      ? "floating-puck-slide-out"
      : usedHandoff
        ? ""
        : "floating-puck-pop-in";

  return (
    <div className="pointer-events-none fixed bottom-[calc(20px+env(safe-area-inset-bottom,0px))] right-4 z-[28] sm:bottom-7 sm:right-7">
      <div
        ref={animRef}
        data-testid="floating-vinyl-puck"
        data-playing-release={activeMeta.releaseId}
        data-playing-disc={activeMeta.discIdx}
        data-puck-state={preview.isPlaying ? "playing" : "paused"}
        data-state={activeReturn ? "returning" : standardExiting ? "exiting" : "open"}
        data-handoff={activeReturn ? "reverse" : usedHandoff ? "true" : undefined}
        style={{ ["--puck-accent" as string]: activeMeta.accentColor || "#d6a054" }}
        className={`${activeReturn ? "pointer-events-none" : "pointer-events-auto"} relative inline-flex ${animClass}`.trim()}
      >
        <button
          type="button"
          data-testid="floating-puck-toggle-btn"
          aria-pressed={preview.isPlaying}
          aria-label={`${preview.isPlaying ? "Pause" : "Resume"} ${trackTitle} from ${activeMeta.releaseTitle}`}
          title={`${pos ? `${pos} · ` : ""}${trackTitle} — ${activeMeta.releaseTitle} · Click to ${preview.isPlaying ? "pause" : "resume"}`}
          onClick={() => preview.toggleCurrent()}
          className="group relative inline-flex h-[50px] w-[50px] items-center justify-center rounded-full bg-[#191512] p-[4px] shadow-[0_12px_30px_rgba(0,0,0,0.72)] ring-1 ring-[rgba(246,241,232,0.18)] transition-transform duration-150 hover:scale-[1.04] active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)] sm:h-[54px] sm:w-[54px]"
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
            data-spin-state={preview.isPlaying ? "running" : "paused"}
            className="now-playing-mini-spin h-full w-full overflow-hidden rounded-full [&_svg]:block [&_svg]:h-full [&_svg]:w-full"
          >
            <VinylDiscSvg
              disc={activeMeta.disc}
              uid={`floating-puck-${activeMeta.releaseId}-${activeMeta.discIdx}`}
              patternSeed={`${activeMeta.releaseId}-${activeMeta.discIdx}`}
              coverSrc={activeMeta.coverSrc}
              mini
            />
          </span>

          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
          >
            {preview.isLoading ? (
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#15120f]/90 ring-1 ring-[var(--puck-accent)]/70">
                <Loader2 className="h-3 w-3 animate-spin text-[var(--puck-accent)]" />
              </span>
            ) : !preview.isPlaying ? (
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#15120f]/90 ring-1 ring-[var(--puck-accent)]">
                <Play className="ml-0.5 h-3 w-3 fill-current text-[var(--puck-accent)]" />
              </span>
            ) : (
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#15120f]/82 text-[#f6f1e8] opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                <Pause className="h-3 w-3 fill-current" />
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
