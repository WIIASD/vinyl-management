export interface PickRandomOptions {
  excludeId?: number | null;
  rng?: () => number;
}

export function pickRandomReleaseId(
  ids: readonly number[],
  recentIds: readonly number[],
  options?: PickRandomOptions,
): number | null {
  if (ids.length === 0) return null;
  const uniqueIds = Array.from(new Set(ids));
  if (uniqueIds.length === 1) return uniqueIds[0];

  const excludeId = options?.excludeId ?? null;
  const candidates =
    excludeId !== null ? uniqueIds.filter((id) => id !== excludeId) : uniqueIds;
  const eligible = candidates.length > 0 ? candidates : uniqueIds;

  const windowSize = Math.min(5, Math.max(0, eligible.length - 1));
  const recentSet = windowSize > 0 ? new Set(recentIds.slice(-windowSize)) : null;
  const fresh = recentSet ? eligible.filter((id) => !recentSet.has(id)) : eligible;
  const pool = fresh.length > 0 ? fresh : eligible;

  const raw = (options?.rng ?? Math.random)();
  const clamped = Number.isFinite(raw) ? Math.min(0.999999999999, Math.max(0, raw)) : 0;
  return pool[Math.floor(clamped * pool.length)];
}

export function rememberRandomPick(
  recentIds: readonly number[],
  pickedId: number,
  maxHistory = 6,
): number[] {
  if (maxHistory <= 0) return [];
  const next = [...recentIds.filter((id) => id !== pickedId), pickedId];
  return next.slice(-maxHistory);
}

export interface ShowcaseListeningMoment {
  /** 1-based disc number (default 1 is omitted from share URLs). */
  disc?: number;
  /** Side badge (e.g. "A", "B", "C", "D"). Default front face for the disc is omitted. */
  side?: string;
  /** Whether the disc is pulled out on the platter. */
  pulled?: boolean;
  /** Highlighted or playing track position (e.g. "A2", "C1"). */
  track?: string;
  /** Whether the "Hold to lamp" backlight is enabled. */
  lamp?: boolean;
}

export const MOMENT_QUERY_KEYS = ["disc", "side", "pulled", "track", "lamp"] as const;

const MOMENT_KEY_SET: ReadonlySet<string> = new Set(MOMENT_QUERY_KEYS);
const MAX_MOMENT_DISC = 64;
const VALID_SIDE_RE = /^[A-Z0-9]{1,4}$/i;

function defaultFrontSideForDisc(disc: number): string | null {
  if (!Number.isInteger(disc) || disc < 1 || disc > 13) return null;
  return String.fromCharCode(65 + (disc - 1) * 2);
}

function extractRawQuery(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const qIdx = trimmed.indexOf("?");
  if (qIdx !== -1) {
    return trimmed.slice(qIdx + 1);
  }
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) {
    return null;
  }
  return trimmed;
}

/**
 * Parses listening-moment query parameters (`disc`, `side`, `pulled`, `track`, `lamp`)
 * from a URL search string or hash fragment. Returns `null` when no moment params exist.
 */
export function parseShowcaseListeningMoment(search: string): ShowcaseListeningMoment | null {
  const rawQuery = extractRawQuery(search);
  if (!rawQuery) return null;
  const params = new URLSearchParams(rawQuery);
  const moment: ShowcaseListeningMoment = {};
  let hasAny = false;

  const rawDisc = (params.get("disc") ?? "").trim();
  if (/^\d+$/.test(rawDisc)) {
    const parsedDisc = Number.parseInt(rawDisc, 10);
    if (parsedDisc >= 1 && parsedDisc <= MAX_MOMENT_DISC) {
      moment.disc = parsedDisc;
      hasAny = true;
    }
  }

  const rawSide = (params.get("side") ?? "").trim();
  if (rawSide && VALID_SIDE_RE.test(rawSide)) {
    moment.side = rawSide.toUpperCase();
    hasAny = true;
  }

  const rawPulled = (params.get("pulled") ?? "").trim().toLowerCase();
  if (rawPulled === "1" || rawPulled === "true") {
    moment.pulled = true;
    hasAny = true;
  }

  const rawTrack = (params.get("track") ?? "").trim();
  if (rawTrack && rawTrack.length <= 24) {
    moment.track = rawTrack;
    hasAny = true;
  }

  const rawLamp = (params.get("lamp") ?? "").trim().toLowerCase();
  if (rawLamp === "1" || rawLamp === "true") {
    moment.lamp = true;
    hasAny = true;
  }

  return hasAny ? moment : null;
}

/**
 * Removes listening-moment query parameters (`disc`, `side`, `pulled`, `track`, `lamp`)
 * from a search string while preserving all shelf/filter query parameters.
 * Returns the remaining query string without a leading `?`.
 */
export function stripMomentQueryParams(search: string): string {
  const rawQuery = extractRawQuery(search);
  if (!rawQuery) return "";
  const params = new URLSearchParams(rawQuery);
  const kept = new URLSearchParams();
  for (const [key, value] of params.entries()) {
    if (!MOMENT_KEY_SET.has(key)) {
      kept.append(key, value);
    }
  }
  return kept.toString();
}

export function buildShowcaseShareUrl(
  releaseId: number,
  loc?: Pick<Location, "origin" | "pathname">,
  moment?: ShowcaseListeningMoment | null,
): string {
  const targetLoc = loc ?? (typeof window !== "undefined" ? window.location : undefined);
  const origin = targetLoc?.origin ?? "";
  let basePath = targetLoc?.pathname ?? "/";
  basePath = basePath.replace(/\/release\/\d+\/?(?:index\.html)?$/i, "/");
  basePath = basePath.replace(/\/index\.html$/i, "/");
  if (!basePath.startsWith("/")) basePath = `/${basePath}`;
  if (!basePath.endsWith("/")) basePath = `${basePath}/`;
  const baseUrl = `${origin}${basePath}release/${releaseId}/`;

  if (!moment) return baseUrl;

  const params = new URLSearchParams();
  const effectiveDisc =
    typeof moment.disc === "number" &&
    Number.isInteger(moment.disc) &&
    moment.disc >= 1 &&
    moment.disc <= MAX_MOMENT_DISC
      ? moment.disc
      : 1;

  if (effectiveDisc > 1) {
    params.set("disc", String(effectiveDisc));
  }

  const rawSide = (moment.side ?? "").trim().toUpperCase();
  if (rawSide && VALID_SIDE_RE.test(rawSide)) {
    const defaultSide = defaultFrontSideForDisc(effectiveDisc);
    if (rawSide !== defaultSide) {
      params.set("side", rawSide);
    }
  }

  if (moment.pulled === true) {
    params.set("pulled", "1");
  }

  const rawTrack = (moment.track ?? "").trim();
  if (rawTrack && rawTrack.length <= 24) {
    params.set("track", rawTrack);
  }

  if (moment.lamp === true) {
    params.set("lamp", "1");
  }

  const qs = params.toString();
  return qs ? `${baseUrl}?${qs}` : baseUrl;
}
