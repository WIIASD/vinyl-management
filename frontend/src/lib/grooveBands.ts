import { makeTrackPreviewKey } from "../components/TracklistView";
import type { TrackItem } from "../types";
import { isPlayableAudioUrl, parseTrackLength, trackAudioUrl } from "./useTrackPreviewAudio";
import type { DiscFace, DiscSideGroup, VinylDiscSpec, VinylRpm } from "./vinylPressing";

/** Outer lead-in groove normalized radius (matches vinylTextureCore groove zone). */
export const GROOVE_OUTER_R = 0.955;
/** Inner runout groove normalized radius (matches vinylTextureCore groove zone). */
export const GROOVE_INNER_R = 0.435;
/** Fallback duration weight in seconds when a track lacks a parseable duration. */
export const DEFAULT_TRACK_DURATION_SEC = 210;
/** Minimum radial width reserved per track band (scales down gracefully if a side has many tracks). */
export const MIN_BAND_RADIAL_WIDTH = 0.04;
/** Glossy inter-track divider gap width in normalized radius units. */
export const BAND_DIVIDER_WIDTH = 0.008;
/** Base CSS animation period (seconds) of `.disc-rotor` (`vinylSpin 38s linear infinite`). */
export const BASE_ROTOR_PERIOD_SEC = 38;

export interface GrooveBand {
  /** 0-based track index on this side (outermost track is 0). */
  index: number;
  track: TrackItem;
  /** Exact preview key shared with TracklistView & GlobalTrackPreviewController. */
  previewKey: string;
  /** Resolved playable audio URL (Plex stream or preview clip), or null. */
  audioUrl: string | null;
  /** True when audioUrl can be played by the preview audio engine. */
  playable: boolean;
  /** Side label (e.g. "Side A", "Side B"). */
  sideLabel: string;
  /** Normalized outer radius of this track band (closer to disc rim). */
  rOuter: number;
  /** Normalized inner radius of this track band (closer to center label). */
  rInner: number;
  /** Midpoint normalized radius `(rOuter + rInner) / 2`. */
  rMid: number;
  /** Duration weight in seconds used to partition radial width. */
  durationSec: number;
}

export interface BuildGrooveBandsParams {
  tracklist: TrackItem[];
  discSides?: DiscSideGroup[][];
  activeDiscIdx: number;
  activeDiscFace: DiscFace;
  releaseId: number | string;
  /** Optional active disc spec — suppresses grooves for optical discs and single-sided blank backs. */
  disc?: VinylDiscSpec;
  /** Total disc count (defaults to `Math.max(1, discSides?.length ?? 1)`), for 1LP flat fallback. */
  discCount?: number;
}

interface ResolvedFaceTrack {
  track: TrackItem;
  previewKey: string;
  sideLabel: string;
}

function resolveTracksForFace(params: BuildGrooveBandsParams): ResolvedFaceTrack[] {
  const { tracklist, discSides, activeDiscIdx, activeDiscFace, releaseId, disc, discCount } =
    params;

  if (activeDiscIdx < 0) return [];
  if (disc?.optical || disc?.medium) return [];
  if (activeDiscFace === "back" && disc?.singleSided) return [];

  const hasAnyDiscSides = Boolean(discSides && discSides.some((groups) => groups.length > 0));
  if (hasAnyDiscSides && discSides) {
    const groups = discSides[activeDiscIdx];
    if (!groups || groups.length === 0) return [];
    const faceIdx = activeDiscFace === "front" ? 0 : 1;
    const group = groups[faceIdx];
    if (!group || group.tracks.length === 0) return [];

    const resolved: ResolvedFaceTrack[] = [];
    group.tracks.forEach((track, i) => {
      if (track.type === "heading") return;
      resolved.push({
        track,
        previewKey: makeTrackPreviewKey(group.side, track, i, releaseId),
        sideLabel: group.side,
      });
    });
    return resolved;
  }

  // 1LP flat-tracklist fallback when tracks have no side letters / disc partitions.
  const effectiveDiscCount = discCount ?? Math.max(1, discSides?.length ?? 1);
  if (activeDiscIdx === 0 && activeDiscFace === "front" && effectiveDiscCount <= 1) {
    const resolved: ResolvedFaceTrack[] = [];
    tracklist.forEach((track, i) => {
      if (track.type === "heading") return;
      resolved.push({
        track,
        previewKey: makeTrackPreviewKey("flat", track, i, releaseId),
        sideLabel: "Side A",
      });
    });
    return resolved;
  }

  return [];
}

/**
 * Water-filling radial width allocation:
 * Guarantees every band receives at least `minW` while distributing remaining radial span
 * proportionally to track duration so the total sums exactly to `available`.
 */
function allocateBandWidths(weights: readonly number[], available: number, minW: number): number[] {
  const n = weights.length;
  if (n === 0 || available <= 0) return [];
  if (n === 1) return [available];

  const widths = new Array<number>(n).fill(0);
  const fixed = new Array<boolean>(n).fill(false);
  let remaining = available;

  for (let pass = 0; pass < n; pass++) {
    let unfixedWeight = 0;
    let unfixedCount = 0;
    for (let i = 0; i < n; i++) {
      if (!fixed[i]) {
        unfixedWeight += weights[i];
        unfixedCount += 1;
      }
    }
    if (unfixedCount === 0) break;

    let clampedAny = false;
    for (let i = 0; i < n; i++) {
      if (fixed[i]) continue;
      const share =
        unfixedWeight > 0 ? remaining * (weights[i] / unfixedWeight) : remaining / unfixedCount;
      if (share < minW) {
        widths[i] = minW;
        fixed[i] = true;
        remaining -= minW;
        clampedAny = true;
      }
    }
    if (!clampedAny) {
      for (let i = 0; i < n; i++) {
        if (!fixed[i]) {
          widths[i] =
            unfixedWeight > 0 ? remaining * (weights[i] / unfixedWeight) : remaining / unfixedCount;
        }
      }
      break;
    }
  }

  return widths;
}

/**
 * Maps the active disc & face's tracks to concentric groove bands spanning
 * `[GROOVE_OUTER_R (0.955), GROOVE_INNER_R (0.435)]`, weighted by track duration.
 */
export function buildGrooveBands(params: BuildGrooveBandsParams): GrooveBand[] {
  const resolved = resolveTracksForFace(params);
  const count = resolved.length;
  if (count === 0) return [];

  const totalSpan = GROOVE_OUTER_R - GROOVE_INNER_R;
  const dividerW =
    count > 1 ? Math.min(BAND_DIVIDER_WIDTH, (totalSpan * 0.2) / (count - 1)) : 0;
  const available = totalSpan - dividerW * (count - 1);
  const minW = Math.min(MIN_BAND_RADIAL_WIDTH, available / count);

  const durations = resolved.map(
    ({ track }) => parseTrackLength(track.duration) ?? DEFAULT_TRACK_DURATION_SEC,
  );
  const widths = allocateBandWidths(durations, available, minW);

  const bands: GrooveBand[] = [];
  let cursor = GROOVE_OUTER_R;

  for (let i = 0; i < count; i++) {
    const { track, previewKey, sideLabel } = resolved[i];
    const rOuter = i === 0 ? GROOVE_OUTER_R : cursor;
    const rInner = i === count - 1 ? GROOVE_INNER_R : Math.max(GROOVE_INNER_R, rOuter - widths[i]);
    const rawAudioUrl = trackAudioUrl(track);
    const cleanAudioUrl = rawAudioUrl ? rawAudioUrl.trim() : null;
    const playable = isPlayableAudioUrl(cleanAudioUrl);

    bands.push({
      index: i,
      track,
      previewKey,
      audioUrl: playable ? cleanAudioUrl : null,
      playable,
      sideLabel,
      rOuter,
      rInner,
      rMid: (rOuter + rInner) / 2,
      durationSec: durations[i],
    });

    cursor = rInner - dividerW;
  }

  return bands;
}

/**
 * Hit-tests a normalized disc radius `rNorm` against concentric groove bands.
 * Returns `null` outside `[GROOVE_INNER_R, GROOVE_OUTER_R]` (center label / rim)
 * or when `bands` is empty. Inside thin inter-track divider gaps, snaps to the
 * closer neighboring band so hover/click across grooves never flickers.
 */
export function findGrooveBandAtRadius(
  bands: readonly GrooveBand[],
  rNorm: number,
): GrooveBand | null {
  if (!Number.isFinite(rNorm) || bands.length === 0) return null;
  if (rNorm < GROOVE_INNER_R || rNorm > GROOVE_OUTER_R) return null;

  for (const band of bands) {
    if (rNorm <= band.rOuter && rNorm >= band.rInner) {
      return band;
    }
  }

  let closest: GrooveBand | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const band of bands) {
    const dist =
      rNorm > band.rOuter ? rNorm - band.rOuter : rNorm < band.rInner ? band.rInner - rNorm : 0;
    if (dist < bestDist) {
      bestDist = dist;
      closest = band;
    }
  }
  return closest;
}

/**
 * Converts pointer client coordinates and a disc's bounding rect into a normalized
 * radius (`0` = spindle center, `1` = outer disc rim). Returns `null` for zero-sized
 * rects (such as synthetic jsdom click events without layout).
 */
export function computeNormalizedDiscRadius(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
): number | null {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return null;
  }
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const radius = Math.min(rect.width, rect.height) / 2;
  if (radius <= 0) return null;
  return Math.hypot(clientX - cx, clientY - cy) / radius;
}

/** Formats a compact mono tooltip label such as `"A2 · Midnight Waltz · 3:42"`. */
export function formatGrooveTooltip(band: Pick<GrooveBand, "track">): string {
  const pos = (band.track.position || "").trim();
  const title = (band.track.title || "").trim() || "Untitled";
  const dur = (band.track.duration || "").trim();
  const parts: string[] = [];
  if (pos) parts.push(pos);
  parts.push(title);
  if (dur) parts.push(dur);
  return parts.join(" · ");
}

/** Resolves effective vinyl RPM for a disc (defaults 7in → 45, others → 33). */
export function getDiscRpm(disc?: VinylDiscSpec | null): VinylRpm {
  if (disc?.rpm === "45" || disc?.rpm === "78" || disc?.rpm === "33") {
    return disc.rpm;
  }
  return disc?.size === "7in" ? "45" : "33";
}

/**
 * Computes the Web Animations `playbackRate` for the `38s` base `.disc-rotor` spin
 * so playing vinyl rotates at true turntable RPM:
 * - `33⅓` RPM → `38 / 1.8 ≈ 21.11`
 * - `45` RPM  → `38 / (4/3) = 28.5`
 * - `78` RPM  → `38 / (60/78) = 49.4`
 * - idle (`playing = false`) → `1`
 */
export function getDiscPlayingPlaybackRate(
  disc?: VinylDiscSpec | null,
  playing = true,
): number {
  if (!playing) return 1;
  if (disc?.optical) return 9.5;
  const rpm = getDiscRpm(disc);
  if (rpm === "45") return (BASE_ROTOR_PERIOD_SEC * 45) / 60;
  if (rpm === "78") return (BASE_ROTOR_PERIOD_SEC * 78) / 60;
  return (BASE_ROTOR_PERIOD_SEC * (100 / 3)) / 60;
}
