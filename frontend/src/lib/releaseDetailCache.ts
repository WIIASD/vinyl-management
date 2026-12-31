import type { ReleaseDetail } from "../types";
import { api } from "./api";
import { withMediaArtWidth } from "./coverUrl";
import { setReleaseDetailPrefetcher } from "./releaseDetailPrefetch";

const MAX_CACHED_DETAILS = 200;
const PREFETCH_FRESH_MS = 60_000;
const MAX_WARMED_IMAGES_PER_RELEASE = 8;
const MAX_WARMED_IMAGES = 400;
const IDLE_TIMEOUT_MS = 2_000;
const IDLE_FALLBACK_MS = 300;
const SLOW_CONNECTION_TYPES = new Set(["slow-2g", "2g", "3g"]);

interface CachedDetail {
  detail: ReleaseDetail;
  storedAt: number;
}

const details = new Map<number, CachedDetail>();
const inFlight = new Map<number, Promise<ReleaseDetail>>();
const warmedImages = new Set<string>();
let generation = 0;

export function cachedReleaseDetail(releaseId: number): ReleaseDetail | null {
  return details.get(releaseId)?.detail ?? null;
}

export function rememberReleaseDetail(detail: ReleaseDetail): void {
  const id = detail.release_id;
  if (details.get(id)?.detail === detail) return;
  details.delete(id);
  details.set(id, { detail, storedAt: Date.now() });
  while (details.size > MAX_CACHED_DETAILS) {
    const oldest = details.keys().next().value;
    if (oldest === undefined) break;
    details.delete(oldest);
  }
}

/** Fetches a release's detail, joining a request for the same release that is already on its way. */
export function loadReleaseDetail(releaseId: number): Promise<ReleaseDetail> {
  const pending = inFlight.get(releaseId);
  if (pending) return pending;
  const startedIn = generation;
  const request = api
    .getRelease(releaseId)
    .then((detail) => {
      if (startedIn === generation) rememberReleaseDetail(detail);
      return detail;
    })
    .finally(() => {
      if (inFlight.get(releaseId) === request) inFlight.delete(releaseId);
    });
  inFlight.set(releaseId, request);
  return request;
}

function connectionIsConstrained(): boolean {
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  return Boolean(
    connection &&
      (connection.saveData || SLOW_CONNECTION_TYPES.has(connection.effectiveType ?? "")),
  );
}

/**
 * Warms the browser cache with the back cover and side art the stage shows as soon as the record
 * opens (gatefolds and inner sleeves only open on demand). Skipped on Save-Data and slow connections.
 */
export function warmReleaseImages(detail: ReleaseDetail): void {
  if (typeof Image === "undefined" || typeof navigator === "undefined") return;
  if (connectionIsConstrained()) return;
  const art = detail.media_art_hidden ? null : detail.media_art;
  const urls = [
    detail.back_cover_image,
    ...(art?.labels ?? []).map((u) => withMediaArtWidth(u, 256) ?? u),
    ...(art?.discs ?? []).map((u) => withMediaArtWidth(u, 384) ?? u),
    ...(art?.shells ?? []),
  ].filter((url): url is string => Boolean(url));
  for (const url of [...new Set(urls)].slice(0, MAX_WARMED_IMAGES_PER_RELEASE)) {
    if (warmedImages.has(url)) continue;
    warmedImages.add(url);
    if (warmedImages.size > MAX_WARMED_IMAGES) {
      warmedImages.delete(warmedImages.values().next().value as string);
    }
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.decoding = "async";
    img.src = url;
  }
}

/** Loads a release's detail ahead of opening it (no images); resolves to null when it can't be loaded. */
export function prefetchReleaseDetail(releaseId: number): Promise<ReleaseDetail | null> {
  // Sandbox releases use negative ids and never come from the server.
  if (!Number.isInteger(releaseId) || releaseId <= 0) return Promise.resolve(null);
  const cached = details.get(releaseId);
  if (cached && Date.now() - cached.storedAt < PREFETCH_FRESH_MS) {
    return Promise.resolve(cached.detail);
  }
  // Opening the record retries and reports a failure.
  return loadReleaseDetail(releaseId).catch(() => null);
}

/**
 * Once the browser is idle, loads the given releases' details and then warms their stage images.
 * Returns a function that cancels whatever has not started yet.
 */
export function prefetchReleaseDetailsWhenIdle(releaseIds: number[]): () => void {
  let cancelled = false;
  const run = () => {
    for (const id of releaseIds) {
      void prefetchReleaseDetail(id).then((detail) => {
        if (!cancelled && detail) warmReleaseImages(detail);
      });
    }
  };
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    return () => {
      cancelled = true;
      window.cancelIdleCallback(handle);
    };
  }
  const handle = window.setTimeout(run, IDLE_FALLBACK_MS);
  return () => {
    cancelled = true;
    window.clearTimeout(handle);
  };
}

export function forgetReleaseDetails(): void {
  generation += 1;
  details.clear();
  inFlight.clear();
  warmedImages.clear();
}

setReleaseDetailPrefetcher(prefetchReleaseDetail);
