import { Loader2, Pause, Play } from "lucide-react";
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
  variant = "stage",
}: NowPlayingBarProps) {
  const isSheet = variant === "sheet";
  const pos = (trackPosition || "").trim();
  const trackLine = pos ? `${pos} · ${trackTitle}` : trackTitle;
  const spinState = preview.isPlaying ? "running" : "paused";

  return (
    <div
      data-testid={`now-playing-bar-${variant}`}
      data-now-playing-disc={discIdx}
      data-now-playing-state={preview.isPlaying ? "playing" : "paused"}
      className={
        isSheet
          ? "relative shrink-0 overflow-hidden border-t border-[rgba(246,241,232,0.14)] bg-[rgba(12,10,8,0.72)] px-3.5 py-2"
          : "now-playing-enter relative overflow-hidden rounded-[3px] border border-[rgba(246,241,232,0.16)] border-l-2 border-l-[var(--detail-accent,var(--accent))] bg-[rgba(15,12,10,0.62)] px-3 py-2"
      }
    >
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          data-testid="now-playing-focus-btn"
          onClick={onFocusPlayingDisc}
          aria-label={`Focus playing disc LP ${discIdx + 1}: ${trackTitle}`}
          title={`Bring LP ${discIdx + 1} to front`}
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
            <span className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[var(--detail-accent,var(--accent))]">
              <span
                className="now-playing-dot"
                data-playing={preview.isPlaying ? "true" : "false"}
                aria-hidden="true"
              />
              <span className="truncate">
                {preview.isPlaying ? "Playing" : "Paused"} · LP {discIdx + 1} · {sideLabel}
              </span>
            </span>
            <span className="block truncate text-[12.5px] leading-snug text-[#f6f1e8]">
              {trackLine}
            </span>
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2.5">
          <span className="font-mono text-[10.5px] text-[rgba(246,241,232,0.68)] tabular-nums">
            {formatPreviewTime(preview.currentTime)} / {formatPreviewTime(preview.duration)}
          </span>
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
