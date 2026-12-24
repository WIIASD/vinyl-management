import { Loader2, Pause, Play, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { prefersReducedMotion, useAnimatedMount } from "../lib/useAnimatedMount";
import {
  formatPreviewTime,
  type NowPlayingHandoff,
  type TrackPreviewState,
} from "../lib/useTrackPreviewAudio";
import type { VinylDiscSpec } from "../lib/vinylPressing";
import { VinylDiscSvg } from "./VinylDiscSvg";

export interface NowPlayingBarProps {
  releaseId: number;
  discIdx: number;
  disc: VinylDiscSpec;
  sideLabel: string;
  coverSrc: string | null;
  preview: TrackPreviewState;
  trackTitle: string;
  trackPosition?: string;
  albumTitle?: string;
  isOtherAlbum?: boolean;
  accentColor?: string;
  onFocusPlayingDisc: () => void;
  onDismiss?: () => void;
  variant?: "stage" | "sheet" | "floating";
}

function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0.72, Math.min(1.35, value));
}

export function captureVisibleNowPlayingRect(
  container?: ParentNode | null,
  discIdx?: number,
): NowPlayingHandoff | null {
  if (typeof document === "undefined") return null;
  const root: ParentNode = container ?? document;
  const barSelectors = [
    '[data-testid="now-playing-bar-stage"]',
    '[data-testid="now-playing-bar-sheet"]',
    '[data-testid="now-playing-bar-floating"]',
  ];
  for (const sel of barSelectors) {
    const el = root.querySelector<HTMLElement>(sel);
    if (!el) continue;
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
      const r = discEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return {
          rect: { left: r.left, top: r.top, width: r.width, height: r.height },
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

export function NowPlayingBar({
  releaseId,
  discIdx,
  disc,
  sideLabel,
  coverSrc,
  preview,
  trackTitle,
  trackPosition,
  albumTitle,
  isOtherAlbum = false,
  accentColor,
  onFocusPlayingDisc,
  onDismiss,
  variant = "stage",
}: NowPlayingBarProps) {
  const isSheet = variant === "sheet";
  const isFloating = variant === "floating";
  const pos = (trackPosition || "").trim();
  const trackLine = pos ? `${pos} · ${trackTitle}` : trackTitle;
  const spinState = preview.isPlaying ? "running" : "paused";
  const showAlbumSubline = Boolean((isOtherAlbum || isFloating) && albumTitle);
  const statusLabel = preview.isPlaying ? "Playing" : "Paused";
  const focusAriaLabel =
    isOtherAlbum && albumTitle
      ? `Open playing album ${albumTitle} — LP ${discIdx + 1}: ${trackTitle}`
      : isFloating && albumTitle
        ? `Open playing album ${albumTitle} — LP ${discIdx + 1}: ${trackTitle}`
        : `Focus playing disc LP ${discIdx + 1}: ${trackTitle}`;
  const focusTitle =
    (isOtherAlbum || isFloating) && albumTitle
      ? `Open ${albumTitle} — LP ${discIdx + 1}`
      : `Bring LP ${discIdx + 1} to front`;

  const surfaceClass = isSheet
    ? "relative shrink-0 overflow-hidden border-t border-[rgba(246,241,232,0.14)] bg-[rgba(12,10,8,0.72)] px-3.5 py-2"
    : isFloating
      ? "relative overflow-hidden rounded-[4px] border border-[rgba(246,241,232,0.20)] border-l-2 border-l-[var(--detail-accent,var(--accent))] bg-[#191512] px-3 py-2 shadow-[0_16px_42px_rgba(0,0,0,0.72)]"
      : "relative overflow-hidden rounded-[3px] border border-[rgba(246,241,232,0.16)] border-l-2 border-l-[var(--detail-accent,var(--accent))] bg-[rgba(15,12,10,0.62)] px-3 py-2";

  return (
    <div
      data-testid={`now-playing-bar-${variant}`}
      data-now-playing-disc={discIdx}
      data-now-playing-release={releaseId}
      data-now-playing-state={preview.isPlaying ? "playing" : "paused"}
      data-now-playing-other-album={isOtherAlbum ? "true" : undefined}
      style={
        isFloating
          ? { ["--detail-accent" as string]: accentColor || "#d6a054" }
          : undefined
      }
      className={surfaceClass}
    >
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          data-testid="now-playing-focus-btn"
          onClick={onFocusPlayingDisc}
          aria-label={focusAriaLabel}
          title={focusTitle}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition hover:opacity-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--detail-accent,var(--accent))]"
        >
          <span
            data-spin-state={spinState}
            className={`now-playing-mini-spin shrink-0 overflow-hidden rounded-full ring-1 ring-[var(--detail-accent,var(--accent))]/65 [&_svg]:block [&_svg]:h-full [&_svg]:w-full ${
              isSheet ? "h-[30px] w-[30px]" : "h-[34px] w-[34px]"
            }`}
          >
            <VinylDiscSvg
              disc={disc}
              uid={`now-playing-${releaseId}-${discIdx}-${variant}`}
              patternSeed={`${releaseId}-${discIdx}`}
              coverSrc={coverSrc}
              mini
            />
          </span>
          <span className="min-w-0 flex-1 text-left">
            <span className="flex items-center gap-1 font-mono text-[9.5px] uppercase tracking-[0.02em] text-[var(--detail-accent,var(--accent))] min-[420px]:gap-1.5 min-[420px]:tracking-[0.07em]">
              <span
                className="now-playing-dot"
                data-playing={preview.isPlaying ? "true" : "false"}
                aria-hidden="true"
              />
              <span className="truncate">
                {isOtherAlbum ? (
                  <>
                    {statusLabel} · Other Album · LP {discIdx + 1}
                    <span className="hidden min-[420px]:inline"> · {sideLabel}</span>
                  </>
                ) : (
                  <>
                    {statusLabel} · LP {discIdx + 1} · {sideLabel}
                  </>
                )}
              </span>
            </span>
            <span className="block truncate text-[12.5px] leading-snug text-[#f6f1e8]">
              {trackLine}
            </span>
            {showAlbumSubline && (
              <span className="block truncate font-serif italic text-[11px] leading-tight text-[rgba(246,241,232,0.62)]">
                {albumTitle}
              </span>
            )}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          {onDismiss ? (
            <>
              <span className="hidden font-mono text-[10.5px] text-[rgba(246,241,232,0.68)] tabular-nums min-[420px]:inline">
                {formatPreviewTime(preview.currentTime)} / {formatPreviewTime(preview.duration)}
              </span>
              <span className="font-mono text-[10.5px] text-[rgba(246,241,232,0.68)] tabular-nums min-[420px]:hidden">
                {formatPreviewTime(preview.currentTime)}
              </span>
            </>
          ) : (
            <span className="font-mono text-[10.5px] text-[rgba(246,241,232,0.68)] tabular-nums">
              {formatPreviewTime(preview.currentTime)} / {formatPreviewTime(preview.duration)}
            </span>
          )}
          <button
            type="button"
            data-testid="now-playing-toggle-btn"
            aria-label={preview.isPlaying ? `Pause ${trackTitle}` : `Resume ${trackTitle}`}
            aria-pressed={preview.isPlaying}
            onClick={() => preview.toggleCurrent()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--detail-accent,var(--accent))] bg-[var(--detail-accent,var(--accent))] text-[#15120f] transition active:scale-[0.94]"
          >
            {preview.isLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : preview.isPlaying ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
            )}
          </button>
          {onDismiss && (
            <button
              type="button"
              data-testid="now-playing-dismiss-btn"
              aria-label="Stop preview"
              title="Stop preview"
              onClick={onDismiss}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.62)] transition hover:border-[rgba(246,241,232,0.34)] hover:text-[#f6f1e8] active:scale-[0.94]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] bg-[rgba(246,241,232,0.10)]"
      >
        <span
          className="block h-full origin-left bg-[var(--detail-accent,var(--accent))] transition-transform duration-150 ease-linear"
          style={{ transform: `scaleX(${preview.progress.toFixed(4)})` }}
        />
      </span>
    </div>
  );
}

export interface NowPlayingSlotProps {
  open: boolean;
  skipExit?: boolean;
  consumeHandoff?: () => NowPlayingHandoff | null;
  barProps: NowPlayingBarProps | null;
  className?: string;
}

export function NowPlayingSlot({
  open,
  skipExit = false,
  consumeHandoff,
  barProps,
  className = "",
}: NowPlayingSlotProps) {
  const exitMs = skipExit ? 0 : 220;
  const { mounted, exiting } = useAnimatedMount(open, exitMs);
  const lastBarPropsRef = useRef<NowPlayingBarProps | null>(null);
  if (open && barProps) {
    lastBarPropsRef.current = barProps;
  }

  const activeBarProps = open && barProps ? barProps : lastBarPropsRef.current;
  const isRendered = !((!open && skipExit) || !mounted || !activeBarProps);
  const variant = activeBarProps?.variant ?? "stage";
  const isFloating = variant === "floating";
  const isFromBottom = variant === "sheet" || variant === "floating";

  const animRef = useRef<HTMLDivElement>(null);
  const collapseRef = useRef<HTMLDivElement>(null);
  const [collapseOpen, setCollapseOpen] = useState(false);
  const [usedHandoff, setUsedHandoff] = useState(false);
  const wasRenderedRef = useRef(false);
  const consumeHandoffRef = useRef(consumeHandoff);
  consumeHandoffRef.current = consumeHandoff;

  useLayoutEffect(() => {
    if (!isRendered) {
      wasRenderedRef.current = false;
      setCollapseOpen(false);
      setUsedHandoff(false);
      return;
    }

    if (!wasRenderedRef.current && open) {
      wasRenderedRef.current = true;
      const handoff = consumeHandoffRef.current?.() ?? null;
      const el = animRef.current;
      const reduce = prefersReducedMotion();

      if (handoff && el && !reduce && typeof el.animate === "function") {
        setUsedHandoff(true);
        setCollapseOpen(true);
        if (collapseRef.current) {
          collapseRef.current.dataset.state = "open";
        }
        el.dataset.handoff = "true";
        el.classList.remove("now-playing-pop-in");

        const toRect = el.getBoundingClientRect();
        if (toRect.width > 0 && toRect.height > 0 && handoff.rect.width > 0 && handoff.rect.height > 0) {
          const dx = handoff.rect.left + handoff.rect.width / 2 - (toRect.left + toRect.width / 2);
          const dy = handoff.rect.top + handoff.rect.height / 2 - (toRect.top + toRect.height / 2);
          const sx = clampScale(handoff.rect.width / toRect.width);
          const sy = clampScale(handoff.rect.height / toRect.height);

          el.getAnimations?.().forEach((a) => a.cancel());
          if (handoff.kind === "bar") {
            el.animate(
              [
                { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`, opacity: 0.96 },
                { transform: "translate3d(0, 0, 0) scale(1, 1)", opacity: 1 },
              ],
              { duration: 400, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
            );
          } else {
            const anim = el.animate(
              [
                {
                  transform: `translate3d(${dx * 0.85}px, ${dy * 0.85}px, 0) scale(0.76)`,
                  opacity: 0,
                },
                { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
              ],
              { duration: 430, delay: 50, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
            );
            anim.onfinish = () => {
              anim.cancel();
            };
          }
        }
        return;
      }

      setUsedHandoff(false);
      if (reduce) {
        setCollapseOpen(true);
        return;
      }
      if (!isFloating) {
        setCollapseOpen(false);
        const rafId = window.requestAnimationFrame(() => {
          setCollapseOpen(true);
        });
        return () => window.cancelAnimationFrame(rafId);
      }
    }
    if (exiting && animRef.current) {
      animRef.current.getAnimations?.().forEach((a) => a.cancel());
    }
  }, [isRendered, open, exiting, isFloating]);

  if (!isRendered || !activeBarProps) {
    return null;
  }

  const slotState = exiting ? "exiting" : collapseOpen || usedHandoff ? "open" : "entering";
  const animClass = exiting
    ? isFromBottom
      ? "now-playing-squeeze-out from-bottom"
      : "now-playing-squeeze-out"
    : usedHandoff
      ? ""
      : "now-playing-pop-in";

  if (isFloating) {
    return (
      <div
        ref={animRef}
        data-state={exiting ? "exiting" : "open"}
        data-handoff={usedHandoff ? "true" : undefined}
        className={`${animClass} ${className}`.trim()}
      >
        <NowPlayingBar {...activeBarProps} />
      </div>
    );
  }

  return (
    <div
      ref={collapseRef}
      data-state={slotState}
      className={`now-playing-collapse ${className}`.trim()}
    >
      <div className="now-playing-collapse-inner">
        <div
          ref={animRef}
          data-handoff={usedHandoff ? "true" : undefined}
          className={animClass}
        >
          <NowPlayingBar {...activeBarProps} />
        </div>
      </div>
    </div>
  );
}
