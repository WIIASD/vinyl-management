import { Loader2, Music2, Pause, Play } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { DiscSideGroup } from "../lib/vinylPressing";
import {
  formatPreviewTimer,
  plexTrackDuration,
  trackAudioUrl,
  type TrackPreviewState,
  usePreviewPlaybackTime,
} from "../lib/useTrackPreviewAudio";
import type { TrackItem } from "../types";

const UNAVAILABLE_TIP_TIMEOUT_MS = 2800;
const HOVER_UNLOCK_DISTANCE_PX = 6;
const HOVER_UNLOCK_DISTANCE_SQ = HOVER_UNLOCK_DISTANCE_PX * HOVER_UNLOCK_DISTANCE_PX;

let trackHoverSuppressed = false;
let hoverSuppressOrigin: { x: number; y: number } | null = null;
let hoverListenersAttached = false;
const hoverListeners = new Set<() => void>();

function notifyHoverListeners() {
  for (const listener of hoverListeners) listener();
}

function onHoverUnlockPointerMove(e: PointerEvent | MouseEvent) {
  if (!trackHoverSuppressed || !hoverSuppressOrigin) return;
  const dx = e.clientX - hoverSuppressOrigin.x;
  const dy = e.clientY - hoverSuppressOrigin.y;
  if (dx * dx + dy * dy >= HOVER_UNLOCK_DISTANCE_SQ) {
    clearTrackHoverSuppression();
  }
}

function onHoverUnlockBlur() {
  clearTrackHoverSuppression();
}

function detachHoverListeners() {
  if (!hoverListenersAttached || typeof window === "undefined") return;
  window.removeEventListener("pointermove", onHoverUnlockPointerMove);
  window.removeEventListener("mousemove", onHoverUnlockPointerMove);
  window.removeEventListener("blur", onHoverUnlockBlur);
  hoverListenersAttached = false;
}

export function clearTrackHoverSuppression() {
  const wasSuppressed = trackHoverSuppressed;
  trackHoverSuppressed = false;
  hoverSuppressOrigin = null;
  detachHoverListeners();
  if (wasSuppressed) {
    notifyHoverListeners();
  }
}

function suppressTrackHoverUntilPointerMove(clientX: number, clientY: number) {
  hoverSuppressOrigin = { x: clientX, y: clientY };
  const changed = !trackHoverSuppressed;
  trackHoverSuppressed = true;
  if (!hoverListenersAttached && typeof window !== "undefined") {
    window.addEventListener("pointermove", onHoverUnlockPointerMove, { passive: true });
    window.addEventListener("mousemove", onHoverUnlockPointerMove, { passive: true });
    window.addEventListener("blur", onHoverUnlockBlur, { passive: true });
    hoverListenersAttached = true;
  }
  if (changed) {
    notifyHoverListeners();
  }
}

interface TracklistViewProps {
  mode: "sides" | "flat";
  keyScope?: string | number;
  sides?: DiscSideGroup[];
  tracklist?: TrackItem[];
  preview?: TrackPreviewState;
  /** Optional track position highlighted by a shared listening-moment deep link. */
  highlightedPosition?: string | null;
  emptyText?: string;
  showMatchMeta?: boolean;
  onTrackPlay?: (track: TrackItem, key: string) => void;
  renderTrackActions?: (track: TrackItem, trackIndex: number) => ReactNode;
}

export function makeTrackPreviewKey(
  prefix: string,
  t: TrackItem,
  idx: number,
  keyScope?: string | number,
): string {
  const base = `${prefix}:${t.position}:${t.title}:${idx}`;
  return keyScope !== undefined ? `${keyScope}:${base}` : base;
}

function ActiveTrackTimer({ preview }: { preview: TrackPreviewState }) {
  const { currentTime, duration } = usePreviewPlaybackTime(preview);
  return <>{formatPreviewTimer(currentTime, duration)}</>;
}

function ActiveTrackProgressBar({ preview }: { preview: TrackPreviewState }) {
  const { progress } = usePreviewPlaybackTime(preview);
  return (
    <span
      aria-hidden="true"
      data-preview-progress
      className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-[rgba(246,241,232,0.12)]"
    >
      <span
        className="block h-full origin-left bg-[var(--detail-accent,var(--accent))] transition-transform duration-150 ease-linear"
        style={{ transform: `scaleX(${progress.toFixed(4)})` }}
      />
    </span>
  );
}

export function TracklistView({
  mode,
  keyScope,
  sides = [],
  tracklist = [],
  preview,
  highlightedPosition = null,
  emptyText = "No tracklist metadata available.",
  showMatchMeta = false,
  onTrackPlay,
  renderTrackActions,
}: TracklistViewProps) {
  const [unavailableTipKey, setUnavailableTipKey] = useState<string | null>(null);
  const [hoverSuppressed, setHoverSuppressed] = useState(() => trackHoverSuppressed);

  useEffect(() => {
    setHoverSuppressed(trackHoverSuppressed);
    const listener = () => setHoverSuppressed(trackHoverSuppressed);
    hoverListeners.add(listener);
    return () => {
      hoverListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (preview?.playingKey) {
      setUnavailableTipKey(null);
    }
  }, [preview?.playingKey]);

  useEffect(() => {
    if (unavailableTipKey === null) return;
    const timer = window.setTimeout(() => {
      setUnavailableTipKey(null);
    }, UNAVAILABLE_TIP_TIMEOUT_MS);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setUnavailableTipKey(null);
      }
    };
    const onOutside = (e: Event) => {
      const target = e.target;
      if (
        target instanceof Element &&
        (target.closest("[data-preview-unavailable]") ||
          target.closest("[data-preview-unavailable-tip]"))
      ) {
        return;
      }
      setUnavailableTipKey(null);
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("click", onOutside);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("click", onOutside);
    };
  }, [unavailableTipKey]);

  const rowGridCols = renderTrackActions
    ? "grid-cols-[26px_minmax(28px,auto)_minmax(0,1fr)_auto_auto]"
    : "grid-cols-[26px_minmax(28px,auto)_minmax(0,1fr)_auto]";

  const renderRow = (t: TrackItem, key: string, trackIndex: number) => {
    const audioUrl = trackAudioUrl(t);
    const fromPlex = Boolean(t.plex_stream_url);
    const hasPreview = Boolean(preview && audioUrl);
    const isUnavailable = Boolean(preview && t.type !== "heading" && !audioUrl);
    const showUnavailableTip = isUnavailable && unavailableTipKey === key;
    const isActive = Boolean(preview && preview.playingKey === key);
    const isPlaying = isActive && Boolean(preview?.isPlaying);
    const isLoading = isActive && Boolean(preview?.isLoading);
    const isError = Boolean(preview && preview.errorKey === key);
    const normalizedHighlight = highlightedPosition?.trim().toUpperCase() || "";
    const isMomentHighlighted = Boolean(
      !isActive &&
        normalizedHighlight &&
        t.position.trim().toUpperCase() === normalizedHighlight,
    );
    const titleDiffers = Boolean(
      t.matched_title &&
        t.matched_title.trim().toLowerCase() !== t.title.trim().toLowerCase(),
    );
    const matchedArtist = t.matched_artist?.trim() || "";
    const showAttribution = Boolean(
      showMatchMeta && t.preview_url && !fromPlex && (matchedArtist || titleDiffers),
    );
    const isAiMatch = t.match_score === 0.92 || t.match_score === 0.8;

    return (
      <li
        key={key}
        data-track-row={key}
        data-preview-active={isActive ? "true" : undefined}
        data-moment-highlight={isMomentHighlighted ? "true" : undefined}
        className={`relative grid ${rowGridCols} items-center gap-2 py-1.5 text-[13.5px] transition-colors ${
          isActive
            ? "bg-[rgba(246,241,232,0.05)] text-[#f6f1e8]"
            : isMomentHighlighted
              ? "border-l-2 border-l-[var(--detail-accent,var(--accent))] bg-[rgba(214,160,84,0.09)] pl-1.5 text-[#f6f1e8]"
              : "text-[rgba(246,241,232,0.92)]"
        }`}
      >
        <div className="relative flex h-6 w-6 items-center justify-center">
          {hasPreview && preview && audioUrl ? (
            <button
              type="button"
              data-preview-btn
              data-plex-track={fromPlex ? "true" : undefined}
              aria-label={
                isPlaying ? `Pause ${t.title}` : fromPlex ? `Play ${t.title}` : `Preview ${t.title}`
              }
              aria-pressed={isPlaying}
              title={
                fromPlex
                  ? isError
                    ? "Couldn't play this track from Plex"
                    : isPlaying
                      ? "Pause"
                      : "Play the full track from Plex"
                  : isError
                    ? "Preview unavailable"
                    : isPlaying
                      ? "Pause preview"
                      : "Play preview"
              }
              onClick={(e) => {
                suppressTrackHoverUntilPointerMove(e.clientX, e.clientY);
                const startingPlayback = !isPlaying;
                setUnavailableTipKey(null);
                preview.toggleTrack(key, audioUrl, t.title, plexTrackDuration(t));
                if (startingPlayback) {
                  onTrackPlay?.(t, key);
                }
              }}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-full border transition active:scale-[0.94] ${
                isActive
                  ? "border-[var(--detail-accent,var(--accent))] bg-[var(--detail-accent,var(--accent))] text-[#15120f]"
                  : "track-preview-btn border-[rgba(246,241,232,0.22)] bg-[rgba(15,12,10,0.34)] text-[rgba(246,241,232,0.82)]"
              }`}
            >
              {isLoading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : isPlaying ? (
                <Pause className="h-3 w-3 fill-current" />
              ) : (
                <Play className="ml-0.5 h-3 w-3 fill-current" />
              )}
            </button>
          ) : isUnavailable ? (
            <>
              <button
                type="button"
                aria-disabled="true"
                data-preview-unavailable="true"
                aria-label={`${t.title} — preview not available`}
                title="Preview not available"
                onClick={() => setUnavailableTipKey((prev) => (prev === key ? null : key))}
                className="track-preview-unavailable-btn inline-flex h-6 w-6 items-center justify-center rounded-full border border-[rgba(246,241,232,0.10)] bg-[rgba(15,12,10,0.18)] text-[rgba(246,241,232,0.24)] transition"
              >
                <Play className="ml-0.5 h-3 w-3 fill-current" />
              </button>
              {showUnavailableTip && (
                <div
                  role="status"
                  data-preview-unavailable-tip
                  className="pointer-events-none absolute left-7 top-1/2 z-30 -translate-y-1/2 whitespace-nowrap rounded-[3px] border border-[rgba(246,241,232,0.22)] bg-[#1c1815] px-2.5 py-1 font-mono text-[10.5px] text-[rgba(246,241,232,0.88)] shadow-[0_6px_18px_rgba(0,0,0,0.55)]"
                >
                  Preview not available
                </div>
              )}
            </>
          ) : null}
        </div>
        <span className="whitespace-nowrap font-mono text-[11px] text-[rgba(246,241,232,0.5)]">
          {t.position}
        </span>
        <div className="min-w-0">
          <div
            className={`truncate ${
              isActive ? "font-medium text-[var(--detail-accent,var(--accent))]" : ""
            }`}
          >
            {t.title}
          </div>
          {showAttribution && (
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10px] leading-tight text-[rgba(246,241,232,0.52)]">
              {titleDiffers && <span className="truncate">→ {t.matched_title}</span>}
              {matchedArtist && (
                <span className="truncate text-[rgba(246,241,232,0.74)]">
                  by {matchedArtist}
                </span>
              )}
              {isAiMatch && (
                <span className="shrink-0 rounded-[2px] border border-accent/45 bg-accent/15 px-1 py-px text-[9px] font-medium uppercase tracking-[0.05em] text-accent">
                  AI
                </span>
              )}
            </div>
          )}
        </div>
        <span className="font-mono text-[11px] text-[rgba(246,241,232,0.7)] tabular-nums">
          {isActive && preview ? (
            <ActiveTrackTimer preview={preview} />
          ) : isError ? (
            "Err"
          ) : (
            t.duration
          )}
        </span>
        {renderTrackActions ? (
          <div className="flex items-center gap-1">{renderTrackActions(t, trackIndex)}</div>
        ) : null}
        {isActive && preview && <ActiveTrackProgressBar preview={preview} />}
      </li>
    );
  };

  if (mode === "sides" && sides.length > 0) {
    return (
      <div
        className="tracklist-root space-y-4"
        data-suppress-hover={hoverSuppressed ? "true" : undefined}
      >
        {sides.map((group) => (
          <div key={group.side}>
            <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.09em] text-[var(--detail-accent,var(--accent))]">
              {group.side}
            </div>
            <ul className="divide-y divide-[rgba(246,241,232,0.06)]">
              {group.tracks.map((t, i) =>
                renderRow(t, makeTrackPreviewKey(group.side, t, i, keyScope), i),
              )}
            </ul>
          </div>
        ))}
      </div>
    );
  }

  if (tracklist.length === 0) {
    return <p className="py-5 text-xs text-[rgba(246,241,232,0.55)]">{emptyText}</p>;
  }

  return (
    <ul
      className="tracklist-root divide-y divide-[rgba(246,241,232,0.06)] text-[13.5px]"
      data-suppress-hover={hoverSuppressed ? "true" : undefined}
    >
      {tracklist.map((t, i) =>
        t.type === "heading" ? (
          <li
            key={`h-${i}`}
            className="pb-1 pt-3 font-mono text-[10px] uppercase tracking-[0.09em] text-[var(--detail-accent,var(--accent))]"
          >
            {t.title}
          </li>
        ) : (
          renderRow(t, makeTrackPreviewKey("flat", t, i, keyScope), i)
        ),
      )}
    </ul>
  );
}

const PLACEHOLDER_ROWS = 6;

/** Stand-in tracklist while a release's details load: its titles when known, else shimmer rows. */
export function TracklistLoading({ titles }: { titles: string[] }) {
  const rows = titles.length > 0 ? titles : Array.from({ length: PLACEHOLDER_ROWS }, () => "");
  return (
    <section className="space-y-3" aria-busy="true" data-testid="tracklist-loading">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(246,241,232,0.10)] pb-2">
        <h2 className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent,var(--accent))]">
          <Music2 className="h-3.5 w-3.5" />
          Tracklist{titles.length > 0 ? ` (${titles.length})` : ""}
        </h2>
        <span
          role="status"
          className="inline-flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.56)]"
        >
          <Loader2 className="h-3 w-3 animate-spin" />
          Loading track details…
        </span>
      </div>
      <ul className="divide-y divide-[rgba(246,241,232,0.06)] text-[13.5px]">
        {rows.map((title, i) => (
          <li
            key={i}
            className="grid grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-2 py-1.5 text-[rgba(246,241,232,0.62)]"
          >
            <span className="h-6 w-6 rounded-full border border-[rgba(246,241,232,0.12)]" />
            {title ? (
              <span className="truncate">{title}</span>
            ) : (
              <span
                className="h-3 animate-pulse rounded-[2px] bg-[rgba(246,241,232,0.08)]"
                style={{ width: `${45 + ((i * 23) % 40)}%` }}
              />
            )}
            <span className="h-2.5 w-7 animate-pulse rounded-[2px] bg-[rgba(246,241,232,0.08)]" />
          </li>
        ))}
      </ul>
    </section>
  );
}
