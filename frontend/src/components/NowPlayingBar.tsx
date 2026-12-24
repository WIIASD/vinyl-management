import { Loader2, Pause, Play, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { prefersReducedMotion, useAnimatedMount } from "../lib/useAnimatedMount";
import { formatPreviewTime, type TrackPreviewState } from "../lib/useTrackPreviewAudio";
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
  onFocusPlayingDisc: () => void;
  onDismiss?: () => void;
  variant?: "stage" | "sheet";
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
  onFocusPlayingDisc,
  onDismiss,
  variant = "stage",
}: NowPlayingBarProps) {
  const isSheet = variant === "sheet";
  const pos = (trackPosition || "").trim();
  const trackLine = pos ? `${pos} · ${trackTitle}` : trackTitle;
  const spinState = preview.isPlaying ? "running" : "paused";
  const statusLabel = preview.isPlaying ? "Playing" : "Paused";
  const focusAriaLabel = `Focus playing disc LP ${discIdx + 1}: ${trackTitle}`;
  const focusTitle = `Bring LP ${discIdx + 1} to front`;

  const surfaceClass = isSheet
    ? "relative shrink-0 overflow-hidden border-t border-[rgba(246,241,232,0.14)] bg-[rgba(12,10,8,0.72)] px-3.5 py-2"
    : "relative overflow-hidden rounded-[3px] border border-[rgba(246,241,232,0.16)] border-l-2 border-l-[var(--detail-accent,var(--accent))] bg-[rgba(15,12,10,0.62)] px-3 py-2";

  return (
    <div
      data-testid={`now-playing-bar-${variant}`}
      data-now-playing-disc={discIdx}
      data-now-playing-release={releaseId}
      data-now-playing-state={preview.isPlaying ? "playing" : "paused"}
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
            data-now-playing-mini-disc="true"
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
                {statusLabel} · LP {discIdx + 1} · {sideLabel}
              </span>
            </span>
            <span className="block truncate text-[12.5px] leading-snug text-[#f6f1e8]">
              {trackLine}
            </span>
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
  receivingHandoff?: boolean;
  barProps: NowPlayingBarProps | null;
  className?: string;
}

export function NowPlayingSlot({
  open,
  skipExit = false,
  receivingHandoff = false,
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
  const isFromBottom = variant === "sheet";
  const isDocking = Boolean(receivingHandoff && open && !exiting && !prefersReducedMotion());

  const [collapseOpen, setCollapseOpen] = useState(false);
  const [usedDockHandoff, setUsedDockHandoff] = useState(() =>
    Boolean(open && receivingHandoff && !prefersReducedMotion()),
  );
  const wasRenderedRef = useRef(false);

  useLayoutEffect(() => {
    if (!isRendered) {
      wasRenderedRef.current = false;
      setCollapseOpen(false);
      setUsedDockHandoff(false);
      return;
    }

    if (!wasRenderedRef.current && open) {
      wasRenderedRef.current = true;
      if (receivingHandoff && !prefersReducedMotion()) {
        setUsedDockHandoff(true);
        setCollapseOpen(true);
        return;
      }
      setUsedDockHandoff(false);
      if (prefersReducedMotion()) {
        setCollapseOpen(true);
        return;
      }
      setCollapseOpen(false);
      const rafId = window.requestAnimationFrame(() => {
        setCollapseOpen(true);
      });
      return () => window.cancelAnimationFrame(rafId);
    }

    if (receivingHandoff && open && !prefersReducedMotion()) {
      setUsedDockHandoff(true);
    }
  }, [isRendered, open, receivingHandoff]);

  if (!isRendered || !activeBarProps) {
    return null;
  }

  const slotState = exiting ? "exiting" : collapseOpen || isDocking ? "open" : "entering";
  const animClass = exiting
    ? isFromBottom
      ? "now-playing-squeeze-out from-bottom"
      : "now-playing-squeeze-out"
    : isDocking
      ? "now-playing-dock-in"
      : usedDockHandoff
        ? ""
        : "now-playing-pop-in";

  return (
    <div
      data-state={slotState}
      data-handoff-receiving={isDocking ? "true" : undefined}
      className={`now-playing-collapse ${className}`.trim()}
    >
      <div className="now-playing-collapse-inner">
        <div className={animClass}>
          <NowPlayingBar {...activeBarProps} />
        </div>
      </div>
    </div>
  );
}
