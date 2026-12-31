import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { makeTrackPreviewKey } from "../components/TracklistView";
import type { TrackItem } from "../types";
import { prefersReducedMotion } from "./useAnimatedMount";
import {
  type DiscFace,
  type DiscSideGroup,
  resolveTrackDiscAndSide,
  type VinylDiscSpec,
} from "./vinylPressing";

export interface PreviewTimeSnapshot {
  currentTime: number;
  duration: number;
  progress: number;
}

export interface TrackPreviewState {
  playingKey: string | null;
  playingTitle: string | null;
  isPlaying: boolean;
  isLoading: boolean;
  progress: number;
  currentTime: number;
  duration: number;
  errorKey: string | null;
  /** `duration` is the track's full length in seconds, when known before its audio loads. */
  toggleTrack: (key: string, url: string, title?: string, duration?: number) => void;
  toggleCurrent: () => void;
  stop: () => void;
  subscribeTime?: (listener: () => void) => () => void;
  getTimeSnapshot?: () => PreviewTimeSnapshot;
  subscribeVolume?: (listener: () => void) => () => void;
  getVolumeSnapshot?: () => PreviewVolumeSnapshot;
  volume?: number;
  muted?: boolean;
  volumeSupported?: boolean;
  setVolume?: (volume: number) => void;
  toggleMute?: () => void;
}

export function usePreviewPlaybackTime(
  preview: TrackPreviewState | null | undefined,
): PreviewTimeSnapshot {
  const fallbackRef = useRef<PreviewTimeSnapshot>({
    currentTime: 0,
    duration: 30,
    progress: 0,
  });

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!preview?.subscribeTime) return () => {};
      return preview.subscribeTime(listener);
    },
    [preview?.subscribeTime],
  );

  const getSnapshot = useCallback((): PreviewTimeSnapshot => {
    if (preview?.getTimeSnapshot) {
      return preview.getTimeSnapshot();
    }
    const currentTime = preview?.currentTime ?? 0;
    const duration = preview?.duration ?? 30;
    const progress = preview?.progress ?? 0;
    const prev = fallbackRef.current;
    if (
      prev.currentTime === currentTime &&
      prev.duration === duration &&
      prev.progress === progress
    ) {
      return prev;
    }
    const next = { currentTime, duration, progress };
    fallbackRef.current = next;
    return next;
  }, [preview?.getTimeSnapshot, preview?.currentTime, preview?.duration, preview?.progress]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePreviewVolume(
  preview: TrackPreviewState | null | undefined,
): PreviewVolumeSnapshot {
  const fallbackRef = useRef<PreviewVolumeSnapshot>({
    volume: 1,
    muted: false,
  });

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!preview?.subscribeVolume) return () => {};
      return preview.subscribeVolume(listener);
    },
    [preview?.subscribeVolume],
  );

  const getSnapshot = useCallback((): PreviewVolumeSnapshot => {
    if (preview?.getVolumeSnapshot) {
      return preview.getVolumeSnapshot();
    }
    const rawVol = preview?.volume;
    const volume =
      typeof rawVol === "number" && Number.isFinite(rawVol) ? clampVolume(rawVol) : 1;
    const muted = Boolean(preview?.muted);
    const prev = fallbackRef.current;
    if (prev.volume === volume && prev.muted === muted) {
      return prev;
    }
    const next = { volume, muted };
    fallbackRef.current = next;
    return next;
  }, [preview?.getVolumeSnapshot, preview?.volume, preview?.muted]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface NowPlayingMeta {
  releaseId: number;
  releaseTitle: string;
  discIdx: number;
  discCount: number;
  disc: VinylDiscSpec;
  face: DiscFace;
  sideLabel: string;
  position: string;
  title: string;
  coverSrc: string | null;
  accentColor: string;
  hasDisc?: boolean;
  unit?: string;
}

export const AUTO_ADVANCE_GAP_MS = 500;
export const PLAYBACK_STORAGE_KEY = "vinyl_preview_playback_v1";
export const PREVIEW_VOLUME_STORAGE_KEY = "vinyl_preview_volume_v1";
const PLAYBACK_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const PERSIST_THROTTLE_MS = 750;
export const VOLUME_PERSIST_DEBOUNCE_MS = 200;

export interface PreviewVolumeSnapshot {
  volume: number;
  muted: boolean;
}

export interface PreviewQueueItem {
  key: string;
  url: string;
  title: string;
  duration?: number;
  meta: NowPlayingMeta;
}

export interface PersistedPlaybackSnapshot {
  version: 1;
  key: string;
  url: string;
  title: string | null;
  meta: NowPlayingMeta;
  queue: PreviewQueueItem[];
  currentTime: number;
  duration: number;
  wasPlaying: boolean;
  savedAt: number;
}

export interface AutoAdvanceEvent {
  seq: number;
  prevDiscIdx: number | null;
  next: NowPlayingMeta;
}

export interface UseTrackPreviewAudioOptions {
  onTrackEnded?: (
    endedKey: string,
  ) => { key: string; url: string; title?: string; duration?: number } | null;
  onAutoAdvanceStart?: (nextKey: string) => void;
  autoAdvanceGapMs?: number;
  initialPlayback?: {
    key: string;
    url: string;
    title: string | null;
    currentTime: number;
    duration: number;
    autoPlay: boolean;
  } | null;
  onPersistTick?: (snap: {
    key: string;
    url: string;
    title: string | null;
    currentTime: number;
    duration: number;
    wasPlaying: boolean;
  }) => void;
}

export interface GlobalTrackPreviewController {
  preview: TrackPreviewState;
  meta: NowPlayingMeta | null;
  setMeta: (meta: NowPlayingMeta | null) => void;
  setQueue?: (items: PreviewQueueItem[]) => void;
  hasNext: boolean;
  skipNext: () => void;
  lastAutoAdvance?: AutoAdvanceEvent | null;
  clear: () => void;
}

const FADE_IN_MS = 420;
const FADE_RESUME_MS = 300;
const FADE_OUT_PAUSE_MS = 280;
const FADE_OUT_SWITCH_MS = 260;
const FADE_OUT_STOP_MS = 320;
const END_TAIL_FADE_SECONDS = 1.2;
const BG_FADE_STEP_MS = 32;
const BG_INITIAL_FADE_IN_VOLUME = 0.05;

const detachedFadeCleanups = new Map<HTMLAudioElement, () => void>();
let activeInstanceStop: (() => void) | null = null;

function isValidNowPlayingMeta(value: unknown): value is NowPlayingMeta {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const meta = value as Record<string, unknown>;
  return (
    typeof meta.releaseId === "number" &&
    Number.isFinite(meta.releaseId) &&
    typeof meta.discIdx === "number" &&
    Number.isFinite(meta.discIdx) &&
    meta.discIdx >= 0 &&
    typeof meta.disc === "object" &&
    meta.disc !== null &&
    !Array.isArray(meta.disc) &&
    (meta.face === "front" || meta.face === "back")
  );
}

export function clearPersistedPlayback(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(PLAYBACK_STORAGE_KEY);
  } catch {
    // Ignore storage access errors (private browsing / restricted contexts)
  }
}

export function readPersistedPlayback(): PersistedPlaybackSnapshot | null {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(PLAYBACK_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearPersistedPlayback();
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    clearPersistedPlayback();
    return null;
  }

  const snap = parsed as Record<string, unknown>;
  const savedAt = snap.savedAt;
  const isSavedAtValid = typeof savedAt === "number" && Number.isFinite(savedAt) && savedAt > 0;
  if (!isSavedAtValid || Date.now() - savedAt > PLAYBACK_MAX_AGE_MS) {
    clearPersistedPlayback();
    return null;
  }

  const cleanUrl = typeof snap.url === "string" ? snap.url.trim() : "";
  const isValidCore =
    snap.version === 1 &&
    typeof snap.key === "string" &&
    snap.key.trim().length > 0 &&
    isPlayableAudioUrl(cleanUrl) &&
    (snap.title === null || typeof snap.title === "string") &&
    isValidNowPlayingMeta(snap.meta) &&
    typeof snap.currentTime === "number" &&
    Number.isFinite(snap.currentTime) &&
    snap.currentTime >= 0 &&
    typeof snap.duration === "number" &&
    Number.isFinite(snap.duration) &&
    snap.duration > 0 &&
    typeof snap.wasPlaying === "boolean";

  if (!isValidCore) {
    clearPersistedPlayback();
    return null;
  }

  const sanitizedQueue: PreviewQueueItem[] = [];
  if (Array.isArray(snap.queue)) {
    for (const item of snap.queue) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const entryUrl = typeof entry.url === "string" ? entry.url.trim() : "";
      if (
        typeof entry.key === "string" &&
        entry.key.trim().length > 0 &&
        isPlayableAudioUrl(entryUrl) &&
        typeof entry.title === "string" &&
        isValidNowPlayingMeta(entry.meta)
      ) {
        sanitizedQueue.push({
          key: entry.key,
          url: entryUrl,
          title: entry.title,
          meta: entry.meta,
        });
      }
    }
  }

  return {
    version: 1,
    key: snap.key as string,
    url: cleanUrl,
    title: snap.title as string | null,
    meta: snap.meta as NowPlayingMeta,
    queue: sanitizedQueue,
    currentTime: snap.currentTime as number,
    duration: snap.duration as number,
    wasPlaying: snap.wasPlaying as boolean,
    savedAt: savedAt as number,
  };
}

export function writePersistedPlayback(snapshot: PersistedPlaybackSnapshot): void {
  if (typeof window === "undefined") return;
  const cleanUrl = (snapshot.url || "").trim();
  if (!snapshot.key.trim() || !isPlayableAudioUrl(cleanUrl)) return;
  try {
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({ ...snapshot, url: cleanUrl }),
    );
  } catch {
    // Ignore quota or storage access errors
  }
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

export function volumeToGain(volume: number): number {
  return Math.pow(clampVolume(volume), 1.6);
}

export function readSavedPreviewVolume(): PreviewVolumeSnapshot {
  const fallback: PreviewVolumeSnapshot = { volume: 1, muted: false };
  if (typeof window === "undefined") return fallback;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(PREVIEW_VOLUME_STORAGE_KEY);
  } catch {
    return fallback;
  }
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return fallback;
    }
    const obj = parsed as Record<string, unknown>;
    const volume =
      typeof obj.volume === "number" && Number.isFinite(obj.volume)
        ? clampVolume(obj.volume)
        : 1;
    const muted = typeof obj.muted === "boolean" ? obj.muted : false;
    return { volume, muted };
  } catch {
    return fallback;
  }
}

export function writeSavedPreviewVolume(snapshot: PreviewVolumeSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      PREVIEW_VOLUME_STORAGE_KEY,
      JSON.stringify({
        volume: clampVolume(snapshot.volume),
        muted: Boolean(snapshot.muted),
      }),
    );
  } catch {
    // Ignore storage quota or access errors
  }
}

function isAppleTouchDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const platform = navigator.platform || "";
  const maxTouchPoints =
    typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : 0;
  return /iPad|iPhone|iPod/.test(ua) || (platform === "MacIntel" && maxTouchPoints > 1);
}

export function detectAudioVolumeSupport(): boolean {
  if (typeof window === "undefined" || typeof Audio === "undefined") return true;
  if (isAppleTouchDevice()) return false;
  try {
    // Prefer document.createElement("audio") to avoid triggering test Audio mocks on mount.
    const testAudio =
      typeof document !== "undefined" && typeof document.createElement === "function"
        ? document.createElement("audio")
        : new Audio();
    testAudio.volume = 0.5;
    if (typeof testAudio.volume !== "number" || Math.abs(testAudio.volume - 0.5) > 0.05) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

function setSafeVolume(audio: HTMLAudioElement, value: number): void {
  // iOS/iPadOS ignore volume writes, and writing 0 before play() makes WebKit collapse the
  // duration and fire "ended" immediately, which skipped every track.
  if (isAppleTouchDevice()) return;
  try {
    audio.volume = clampVolume(value);
  } catch {
    // Ignore engines where HTMLMediaElement.volume is read-only (e.g., iOS Safari)
  }
}

function setSafeMuted(audio: HTMLAudioElement, muted: boolean): void {
  try {
    audio.muted = muted;
  } catch {
    // Ignore engines where muted assignment fails
  }
}

function getSafeVolume(audio: HTMLAudioElement): number {
  try {
    return clampVolume(audio.volume);
  } catch {
    return 1;
  }
}

function hardDiscardAudio(audio: HTMLAudioElement): void {
  try {
    audio.pause();
  } catch {
    // Ignore pause failures during teardown
  }
  try {
    audio.currentTime = 0;
  } catch {
    // Ignore engines rejecting currentTime reset before metadata loads
  }
  try {
    audio.removeAttribute("src");
    audio.load();
  } catch {
    // Ignore teardown failures
  }
}

function animateAudioVolume(
  audio: HTMLAudioElement,
  from: number,
  to: number,
  durationMs: number,
  options: {
    easeOut?: boolean;
    onDone?: () => void;
    getScale?: () => number;
    onEnvelope?: (env: number) => void;
  } = {},
): () => void {
  const rawStartEnv = clampVolume(from);
  const targetEnv = clampVolume(to);
  const isFadeIn = targetEnv > rawStartEnv;
  const startEnv =
    isDocumentHidden() && isFadeIn && rawStartEnv < BG_INITIAL_FADE_IN_VOLUME
      ? Math.min(targetEnv, BG_INITIAL_FADE_IN_VOLUME)
      : rawStartEnv;
  const applyEnv = (env: number) => {
    const clampedEnv = clampVolume(env);
    options.onEnvelope?.(clampedEnv);
    const scale = options.getScale ? options.getScale() : 1;
    setSafeVolume(audio, clampedEnv * scale);
  };
  const hasRaf = typeof requestAnimationFrame !== "undefined";
  const hasWindow = typeof window !== "undefined";
  let cancelled = false;

  if (
    durationMs <= 0 ||
    Math.abs(targetEnv - startEnv) < 0.001 ||
    (!hasRaf && !hasWindow)
  ) {
    applyEnv(targetEnv);
    options.onDone?.();
    return () => {
      cancelled = true;
    };
  }

  const canAttachAudioEvents =
    typeof audio.addEventListener === "function" &&
    typeof audio.removeEventListener === "function";
  const canAttachDocEvents =
    typeof document !== "undefined" &&
    typeof document.addEventListener === "function";

  const startTime = nowMs();
  let finished = false;
  let rafId: number | null = null;
  let timerId: number | null = null;
  let timeupdateAttached = false;
  let visibilityAttached = false;

  const clearScheduled = () => {
    if (rafId !== null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null && hasWindow) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const onTimeUpdate = () => {
    if (cancelled || finished || !isDocumentHidden()) return;
    step();
  };

  const detachTimeupdate = () => {
    if (timeupdateAttached && canAttachAudioEvents) {
      audio.removeEventListener("timeupdate", onTimeUpdate);
      timeupdateAttached = false;
    }
  };

  const attachTimeupdate = () => {
    if (!timeupdateAttached && canAttachAudioEvents) {
      audio.addEventListener("timeupdate", onTimeUpdate);
      timeupdateAttached = true;
    }
  };

  const onVisibilityChange = () => {
    if (cancelled || finished) return;
    step();
  };

  const cleanupListeners = () => {
    clearScheduled();
    detachTimeupdate();
    if (
      visibilityAttached &&
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      visibilityAttached = false;
    }
  };

  const finish = () => {
    if (cancelled || finished) return;
    finished = true;
    cleanupListeners();
    applyEnv(targetEnv);
    options.onDone?.();
  };

  const scheduleNext = () => {
    if (cancelled || finished) return;
    clearScheduled();
    const hidden = isDocumentHidden();
    if (hidden || !hasRaf) {
      if (hidden) {
        attachTimeupdate();
      } else {
        detachTimeupdate();
      }
      if (hasWindow) {
        timerId = window.setTimeout(() => {
          timerId = null;
          step();
        }, BG_FADE_STEP_MS);
      } else {
        finish();
      }
    } else {
      detachTimeupdate();
      rafId = requestAnimationFrame(step);
    }
  };

  const step = () => {
    if (cancelled || finished) return;
    const elapsed = Math.max(0, nowMs() - startTime);
    const rawT = Math.min(1, elapsed / durationMs);
    const eased = options.easeOut ? 1 - (1 - rawT) * (1 - rawT) : rawT;
    let nextEnv = startEnv + (targetEnv - startEnv) * eased;
    if (isDocumentHidden() && isFadeIn && nextEnv < BG_INITIAL_FADE_IN_VOLUME) {
      nextEnv = Math.min(targetEnv, BG_INITIAL_FADE_IN_VOLUME);
    }
    applyEnv(nextEnv);
    if (rawT < 1) {
      scheduleNext();
    } else {
      finish();
    }
  };

  applyEnv(startEnv);
  if (canAttachDocEvents) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    visibilityAttached = true;
  }
  scheduleNext();

  return () => {
    cancelled = true;
    cleanupListeners();
  };
}

function detachAndFadeOutAudio(audio: HTMLAudioElement, durationMs: number): void {
  if (audio.paused) {
    hardDiscardAudio(audio);
    return;
  }
  if (detachedFadeCleanups.has(audio)) return;

  let finished = false;
  let cancelFade: (() => void) | null = null;
  let fallbackTimer: number | null = null;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (fallbackTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    cancelFade?.();
    cancelFade = null;
    detachedFadeCleanups.delete(audio);
    hardDiscardAudio(audio);
  };

  detachedFadeCleanups.set(audio, cleanup);
  const startVol = getSafeVolume(audio);
  cancelFade = animateAudioVolume(audio, startVol, 0, durationMs, {
    easeOut: false,
    onDone: cleanup,
  });
  if (!finished && typeof window !== "undefined") {
    fallbackTimer = window.setTimeout(cleanup, durationMs + 250);
  }
}

export function formatPreviewTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

const PLEX_STREAM_PATH = /^\/api\/plex\/tracks\/\d+\/\d+\/stream$/;

// Apple previews are https URLs; the owner's full tracks stream from Plex through the server.
export function isPlayableAudioUrl(url: string | null | undefined): boolean {
  const clean = (url || "").trim();
  return clean.startsWith("https://") || PLEX_STREAM_PATH.test(clean);
}

export function trackAudioUrl(
  t: Pick<TrackItem, "plex_stream_url" | "preview_url">,
): string | null {
  return t.plex_stream_url || t.preview_url || null;
}

export function isExtendedPreviewUrl(url: string | null | undefined): boolean {
  const clean = (url || "").trim();
  if (!clean.startsWith("https://")) return false;
  try {
    return new URL(clean).pathname.toLowerCase().endsWith(".ep.m4a");
  } catch {
    return false;
  }
}

/** "m:ss" or "h:mm:ss" from a tracklist, in seconds. */
export function parseTrackLength(text: string | null | undefined): number | undefined {
  const parts = (text || "").trim().split(":");
  if (parts.length < 2 || parts.length > 3 || !parts.every((p) => /^\d+$/.test(p))) {
    return undefined;
  }
  const seconds = parts.reduce((total, p) => total * 60 + Number(p), 0);
  return seconds > 0 ? seconds : undefined;
}

/** The listed length of a track that plays in full from Plex; previews don't use it. */
export function plexTrackDuration(
  t: Pick<TrackItem, "plex_stream_url" | "duration">,
): number | undefined {
  return t.plex_stream_url ? parseTrackLength(t.duration) : undefined;
}

/** "0:12 / 4:05", or just "0:12" while a full track's length is still unknown. */
export function formatPreviewTimer(currentTime: number, duration: number): string {
  const elapsed = formatPreviewTime(currentTime);
  return duration > 0 ? `${elapsed} / ${formatPreviewTime(duration)}` : elapsed;
}

// Apple previews are clips of a known length. A full track from Plex is as long as its
// tracklist says until the audio reports its own length; 0 when the tracklist doesn't say.
function initialPreviewDuration(url: string, knownDuration?: number): number {
  if (PLEX_STREAM_PATH.test(url)) {
    return knownDuration && knownDuration > 0 ? knownDuration : 0;
  }
  return isExtendedPreviewUrl(url) ? 90 : 30;
}

export function buildAlbumPreviewQueue(params: {
  releaseId: number;
  releaseTitle: string;
  sides: DiscSideGroup[];
  tracklist: TrackItem[];
  discs: VinylDiscSpec[];
  coverSrc: string | null;
  accentColor: string;
  keyScope?: string | number;
  isVinyl?: boolean;
  hasDisc?: boolean;
  unit?: string;
  discSides?: DiscSideGroup[][];
}): PreviewQueueItem[] {
  const {
    releaseId,
    releaseTitle,
    sides,
    tracklist,
    discs,
    coverSrc,
    accentColor,
    keyScope,
    discSides,
  } = params;
  const isVinyl = params.isVinyl ?? true;
  const hasDisc = params.hasDisc ?? true;
  const unit = params.unit ?? "LP";
  const queue: PreviewQueueItem[] = [];
  const pushIfPlayable = (prefix: string, t: TrackItem, idx: number) => {
    if (t.type === "heading") return;
    const cleanUrl = (trackAudioUrl(t) || "").trim();
    if (!isPlayableAudioUrl(cleanUrl)) return;
    const { discIdx, face, sideLabel } = resolveTrackDiscAndSide(
      t,
      discs.length,
      isVinyl,
      discSides,
    );
    const disc = discs[discIdx] ?? discs[0];
    if (!disc) return;
    queue.push({
      key: makeTrackPreviewKey(prefix, t, idx, keyScope),
      url: cleanUrl,
      title: t.title,
      duration: plexTrackDuration(t),
      meta: {
        releaseId,
        releaseTitle,
        discIdx,
        discCount: discs.length,
        disc,
        face,
        sideLabel,
        position: (t.position || "").trim(),
        title: t.title,
        coverSrc,
        accentColor,
        hasDisc,
        unit,
      },
    });
  };

  if (sides.length > 0) {
    for (const group of sides) {
      group.tracks.forEach((t, i) => pushIfPlayable(group.side, t, i));
    }
  } else {
    tracklist.forEach((t, i) => pushIfPlayable("flat", t, i));
  }

  return queue;
}

export function useTrackPreviewAudio(
  releaseKey: string | number,
  isClosing = false,
  options?: UseTrackPreviewAudioOptions,
): TrackPreviewState {
  const initialPlaybackRef = useRef<
    | {
        key: string;
        url: string;
        title: string | null;
        currentTime: number;
        duration: number;
        autoPlay: boolean;
      }
    | null
    | undefined
  >(undefined);
  if (initialPlaybackRef.current === undefined) {
    const candidate = options?.initialPlayback;
    const cleanUrl = candidate && typeof candidate.url === "string" ? candidate.url.trim() : "";
    if (
      candidate &&
      typeof candidate.key === "string" &&
      candidate.key.trim().length > 0 &&
      isPlayableAudioUrl(cleanUrl) &&
      Number.isFinite(candidate.currentTime) &&
      candidate.currentTime >= 0 &&
      Number.isFinite(candidate.duration) &&
      candidate.duration > 0
    ) {
      const safeSeek = Math.max(
        0,
        Math.min(candidate.currentTime, Math.max(0, candidate.duration - 1.5)),
      );
      initialPlaybackRef.current = {
        key: candidate.key,
        url: cleanUrl,
        title: candidate.title ?? null,
        currentTime: safeSeek,
        duration: candidate.duration,
        autoPlay: Boolean(candidate.autoPlay),
      };
    } else {
      initialPlaybackRef.current = null;
    }
  }
  const validInitial = initialPlaybackRef.current;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeKeyRef = useRef<string | null>(validInitial?.key ?? null);
  const activeUrlRef = useRef<string | null>(validInitial?.url ?? null);
  const activeTitleRef = useRef<string | null>(validInitial?.title ?? null);
  const activeDurationRef = useRef<number>(validInitial?.duration ?? 30);
  const cancelActiveFadeRef = useRef<(() => void) | null>(null);
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const fadeTokenRef = useRef(0);
  const isFadingOutRef = useRef(false);
  const prevReleaseKeyRef = useRef(releaseKey);
  const restoredOnceRef = useRef(false);
  const userMutatedRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const pendingAutoResumeRef = useRef(false);
  const gestureCleanupRef = useRef<(() => void) | null>(null);
  const lastPersistMsRef = useRef(-Infinity);
  const onTrackEndedRef = useRef(options?.onTrackEnded);
  onTrackEndedRef.current = options?.onTrackEnded;
  const onAutoAdvanceStartRef = useRef(options?.onAutoAdvanceStart);
  onAutoAdvanceStartRef.current = options?.onAutoAdvanceStart;
  const autoAdvanceGapMsRef = useRef(options?.autoAdvanceGapMs);
  autoAdvanceGapMsRef.current = options?.autoAdvanceGapMs;
  const onPersistTickRef = useRef(options?.onPersistTick);
  onPersistTickRef.current = options?.onPersistTick;

  const [playingKey, setPlayingKey] = useState<string | null>(validInitial?.key ?? null);
  const [playingTitle, setPlayingTitle] = useState<string | null>(validInitial?.title ?? null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const initialVolumeRef = useRef<PreviewVolumeSnapshot | null>(null);
  if (initialVolumeRef.current === null) {
    initialVolumeRef.current = readSavedPreviewVolume();
  }
  const initialVolumeSupportedRef = useRef<boolean | null>(null);
  if (initialVolumeSupportedRef.current === null) {
    initialVolumeSupportedRef.current = detectAudioVolumeSupport();
  }
  const volumeSupported = initialVolumeSupportedRef.current;

  const userVolumeRef = useRef<number>(initialVolumeRef.current.volume);
  const mutedRef = useRef<boolean>(initialVolumeRef.current.muted);
  const volumeSupportedRef = useRef<boolean>(volumeSupported);
  const lastNonZeroVolumeRef = useRef<number>(
    initialVolumeRef.current.volume > 0 ? initialVolumeRef.current.volume : 1,
  );
  const fadeEnvelopeRef = useRef<number>(1);
  const volumeSnapshotRef = useRef<PreviewVolumeSnapshot>({
    volume: initialVolumeRef.current.volume,
    muted: initialVolumeRef.current.muted,
  });
  const volumeListenersRef = useRef(new Set<() => void>());
  const volumePersistTimerRef = useRef<number | null>(null);
  const pendingVolumePersistRef = useRef(false);

  const subscribeVolume = useCallback((listener: () => void) => {
    volumeListenersRef.current.add(listener);
    return () => {
      volumeListenersRef.current.delete(listener);
    };
  }, []);

  const getVolumeSnapshot = useCallback(
    (): PreviewVolumeSnapshot => volumeSnapshotRef.current,
    [],
  );

  const notifyVolumeListeners = useCallback((nextVolume: number, nextMuted: boolean) => {
    const prev = volumeSnapshotRef.current;
    if (prev.volume === nextVolume && prev.muted === nextMuted) return;
    volumeSnapshotRef.current = { volume: nextVolume, muted: nextMuted };
    for (const listener of volumeListenersRef.current) {
      listener();
    }
  }, []);

  const flushVolumePersist = useCallback(() => {
    if (volumePersistTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(volumePersistTimerRef.current);
      volumePersistTimerRef.current = null;
    }
    if (!pendingVolumePersistRef.current) return;
    pendingVolumePersistRef.current = false;
    writeSavedPreviewVolume({
      volume: userVolumeRef.current,
      muted: mutedRef.current,
    });
  }, []);

  const scheduleVolumePersist = useCallback(
    (immediate = false) => {
      pendingVolumePersistRef.current = true;
      if (immediate || typeof window === "undefined") {
        flushVolumePersist();
        return;
      }
      if (volumePersistTimerRef.current !== null) {
        window.clearTimeout(volumePersistTimerRef.current);
      }
      volumePersistTimerRef.current = window.setTimeout(() => {
        volumePersistTimerRef.current = null;
        flushVolumePersist();
      }, VOLUME_PERSIST_DEBOUNCE_MS);
    },
    [flushVolumePersist],
  );

  const getEffectiveGain = useCallback(
    () => (mutedRef.current ? 0 : volumeToGain(userVolumeRef.current)),
    [],
  );

  const setVolume = useCallback(
    (next: number) => {
      const clamped = clampVolume(next);
      const prevMuted = mutedRef.current;
      userVolumeRef.current = clamped;
      if (clamped > 0) {
        lastNonZeroVolumeRef.current = clamped;
        if (mutedRef.current) {
          mutedRef.current = false;
        }
      }
      notifyVolumeListeners(userVolumeRef.current, mutedRef.current);
      if (audioRef.current) {
        setSafeMuted(audioRef.current, mutedRef.current);
        setSafeVolume(audioRef.current, fadeEnvelopeRef.current * getEffectiveGain());
      }
      // Flush immediately when auto-unmuting; debounce continuous slider drags.
      scheduleVolumePersist(prevMuted !== mutedRef.current);
    },
    [getEffectiveGain, notifyVolumeListeners, scheduleVolumePersist],
  );

  const toggleMute = useCallback(() => {
    const currentlyMuted =
      mutedRef.current || (volumeSupportedRef.current && userVolumeRef.current === 0);
    if (currentlyMuted) {
      mutedRef.current = false;
      if (volumeSupportedRef.current && userVolumeRef.current === 0) {
        const restored = lastNonZeroVolumeRef.current > 0 ? lastNonZeroVolumeRef.current : 1;
        userVolumeRef.current = restored;
      }
    } else {
      if (userVolumeRef.current > 0) {
        lastNonZeroVolumeRef.current = userVolumeRef.current;
      }
      mutedRef.current = true;
    }
    notifyVolumeListeners(userVolumeRef.current, mutedRef.current);
    if (audioRef.current) {
      setSafeMuted(audioRef.current, mutedRef.current);
      setSafeVolume(audioRef.current, fadeEnvelopeRef.current * getEffectiveGain());
    }
    scheduleVolumePersist(true);
  }, [getEffectiveGain, notifyVolumeListeners, scheduleVolumePersist]);

  const initialDuration = validInitial?.duration ?? 30;
  const initialCurrentTime = validInitial?.currentTime ?? 0;
  const timeSnapshotRef = useRef<PreviewTimeSnapshot>({
    currentTime: initialCurrentTime,
    duration: initialDuration,
    progress:
      initialDuration > 0 ? Math.min(1, Math.max(0, initialCurrentTime / initialDuration)) : 0,
  });
  const timeListenersRef = useRef(new Set<() => void>());

  const subscribeTime = useCallback((listener: () => void) => {
    timeListenersRef.current.add(listener);
    return () => {
      timeListenersRef.current.delete(listener);
    };
  }, []);

  const getTimeSnapshot = useCallback((): PreviewTimeSnapshot => timeSnapshotRef.current, []);

  const updateTimeSnapshot = useCallback((nextCt?: number, nextDur?: number) => {
    const prev = timeSnapshotRef.current;
    const ct = nextCt !== undefined ? nextCt : prev.currentTime;
    const dur = nextDur !== undefined ? nextDur : prev.duration;
    const progress = dur > 0 ? Math.min(1, Math.max(0, ct / dur)) : 0;
    if (
      prev.currentTime === ct &&
      prev.duration === dur &&
      prev.progress === progress
    ) {
      return;
    }
    timeSnapshotRef.current = { currentTime: ct, duration: dur, progress };
    for (const listener of timeListenersRef.current) {
      listener();
    }
  }, []);

  const disarmGestureResume = useCallback(() => {
    pendingAutoResumeRef.current = false;
    gestureCleanupRef.current?.();
    gestureCleanupRef.current = null;
  }, []);

  const cancelAutoAdvance = useCallback(() => {
    if (autoAdvanceTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  }, []);

  const cancelActiveFade = useCallback(() => {
    fadeTokenRef.current += 1;
    cancelActiveFadeRef.current?.();
    cancelActiveFadeRef.current = null;
    isFadingOutRef.current = false;
  }, []);

  const emitPersistTick = useCallback((audioOverride?: HTMLAudioElement | null) => {
    const cb = onPersistTickRef.current;
    const key = activeKeyRef.current;
    const url = activeUrlRef.current;
    const audio = audioOverride ?? audioRef.current;
    if (!cb || !key || !url || !audio) return;
    const rawDur =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : activeDurationRef.current;
    const ct =
      pendingSeekRef.current !== null
        ? pendingSeekRef.current
        : Number.isFinite(audio.currentTime) && audio.currentTime >= 0
          ? audio.currentTime
          : 0;
    const wasPlaying =
      (!audio.paused && !isFadingOutRef.current) ||
      autoAdvanceTimerRef.current !== null ||
      pendingAutoResumeRef.current;
    cb({
      key,
      url,
      title: activeTitleRef.current,
      currentTime: ct,
      duration: rawDur > 0 ? rawDur : 30,
      wasPlaying,
    });
  }, []);

  const armGestureResume = useCallback(
    (audio: HTMLAudioElement, key: string) => {
      disarmGestureResume();
      if (typeof window === "undefined") return;
      pendingAutoResumeRef.current = true;

      const resumeFromGesture = () => {
        if (audioRef.current !== audio || activeKeyRef.current !== key) {
          disarmGestureResume();
          return;
        }
        disarmGestureResume();
        cancelAutoAdvance();
        cancelActiveFade();
        setErrorKey(null);
        setIsLoading(true);
        fadeEnvelopeRef.current = isDocumentHidden() ? BG_INITIAL_FADE_IN_VOLUME : 0;
        setSafeMuted(audio, mutedRef.current);
        setSafeVolume(audio, fadeEnvelopeRef.current * getEffectiveGain());
        const p = audio.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            if (audioRef.current === audio && activeKeyRef.current === key) {
              setIsLoading(false);
              setIsPlaying(false);
              emitPersistTick(audio);
            }
          });
        }
      };

      const onClick = (event: Event) => {
        const target = event.target;
        if (
          typeof Element !== "undefined" &&
          target instanceof Element &&
          target.closest(
            '[data-testid="floating-vinyl-puck"], [data-preview-btn], [data-track-preview-control]',
          )
        ) {
          disarmGestureResume();
          emitPersistTick(audio);
          return;
        }
        resumeFromGesture();
      };

      const onKeyDown = () => {
        resumeFromGesture();
      };

      const cleanup = () => {
        window.removeEventListener("click", onClick, true);
        window.removeEventListener("keydown", onKeyDown, true);
      };

      gestureCleanupRef.current = cleanup;
      window.addEventListener("click", onClick, { capture: true });
      window.addEventListener("keydown", onKeyDown, { capture: true });
      emitPersistTick(audio);
    },
    [cancelActiveFade, cancelAutoAdvance, disarmGestureResume, emitPersistTick, getEffectiveGain],
  );

  const applyPendingSeek = useCallback((audio: HTMLAudioElement) => {
    const pending = pendingSeekRef.current;
    if (pending === null || audioRef.current !== audio) return;
    const rawDur =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : activeDurationRef.current;
    const target = Math.max(0, Math.min(pending, Math.max(0, rawDur - 1)));
    try {
      audio.currentTime = target;
      const ready = typeof audio.readyState !== "number" || audio.readyState >= 1;
      if (ready) {
        pendingSeekRef.current = null;
        updateTimeSnapshot(target, undefined);
      }
    } catch {
      // Retry on loadedmetadata / canplay
    }
  }, [updateTimeSnapshot]);

  const stopRef = useRef<(immediate?: boolean) => void>(() => {});
  const selfStop = useCallback(() => {
    stopRef.current(false);
  }, []);

  const stop = useCallback(
    (immediate = false) => {
      userMutatedRef.current = true;
      disarmGestureResume();
      pendingSeekRef.current = null;
      if (activeInstanceStop === selfStop) {
        activeInstanceStop = null;
      }
      cancelAutoAdvance();
      cancelActiveFade();
      const audio = audioRef.current;
      if (audio) {
        if (!immediate && !audio.paused) {
          audioRef.current = null;
          detachAndFadeOutAudio(audio, FADE_OUT_STOP_MS);
        } else {
          hardDiscardAudio(audio);
        }
      }
      if (immediate) {
        for (const cleanup of Array.from(detachedFadeCleanups.values())) {
          cleanup();
        }
      }
      activeKeyRef.current = null;
      activeUrlRef.current = null;
      activeTitleRef.current = null;
      activeDurationRef.current = 30;
      fadeEnvelopeRef.current = 1;
      lastPersistMsRef.current = -Infinity;
      setPlayingKey(null);
      setPlayingTitle(null);
      setIsPlaying(false);
      setIsLoading(false);
      updateTimeSnapshot(0, 30);
    },
    [cancelAutoAdvance, cancelActiveFade, disarmGestureResume, selfStop, updateTimeSnapshot],
  );
  stopRef.current = stop;

  const createAudio = useCallback((): HTMLAudioElement | null => {
    if (typeof Audio === "undefined") return null;
    const audio = new Audio();
    audio.preload = "none";
    setSafeMuted(audio, mutedRef.current);

    audio.addEventListener("loadstart", () => {
      if (audioRef.current !== audio) return;
      if (
        activeKeyRef.current !== null &&
        !isFadingOutRef.current &&
        (!audio.paused || autoAdvanceTimerRef.current !== null)
      ) {
        setIsLoading(true);
      }
    });
    audio.addEventListener("playing", () => {
      if (audioRef.current !== audio) {
        if (!detachedFadeCleanups.has(audio)) {
          hardDiscardAudio(audio);
        }
        return;
      }
      if (activeKeyRef.current === null || isFadingOutRef.current) return;
      setIsLoading(false);
      setIsPlaying(true);
      setErrorKey(null);
      emitPersistTick(audio);

      cancelActiveFade();
      const token = ++fadeTokenRef.current;
      const startEnv = fadeEnvelopeRef.current;
      cancelActiveFadeRef.current = animateAudioVolume(audio, startEnv, 1, FADE_IN_MS, {
        easeOut: true,
        getScale: getEffectiveGain,
        onEnvelope: (env) => {
          fadeEnvelopeRef.current = env;
        },
        onDone: () => {
          if (fadeTokenRef.current === token) {
            cancelActiveFadeRef.current = null;
          }
        },
      });
    });
    audio.addEventListener("waiting", () => {
      if (audioRef.current !== audio) return;
      if (activeKeyRef.current !== null && !isFadingOutRef.current && !audio.paused) {
        setIsLoading(true);
      }
    });
    audio.addEventListener("pause", () => {
      if (audioRef.current !== audio) return;
      isFadingOutRef.current = false;
      setIsPlaying(false);
      if (autoAdvanceTimerRef.current === null) {
        setIsLoading(false);
      }
      emitPersistTick(audio);
    });
    audio.addEventListener("loadedmetadata", () => {
      if (audioRef.current !== audio) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        activeDurationRef.current = audio.duration;
        updateTimeSnapshot(undefined, audio.duration);
      }
      applyPendingSeek(audio);
      if (audio.paused && autoAdvanceTimerRef.current === null) {
        setIsLoading(false);
      }
    });
    audio.addEventListener("durationchange", () => {
      if (audioRef.current !== audio) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        activeDurationRef.current = audio.duration;
        updateTimeSnapshot(undefined, audio.duration);
      }
    });
    audio.addEventListener("seeked", () => {
      if (audioRef.current !== audio) return;
      if (activeKeyRef.current === null) return;
      const ct =
        Number.isFinite(audio.currentTime) && audio.currentTime >= 0 ? audio.currentTime : 0;
      const dur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : activeDurationRef.current;
      if (dur > 0) {
        activeDurationRef.current = dur;
      }
      if (pendingSeekRef.current === null) {
        updateTimeSnapshot(ct, dur > 0 ? dur : undefined);
      }
    });
    audio.addEventListener("canplay", () => {
      if (audioRef.current !== audio) return;
      applyPendingSeek(audio);
      if (audio.paused && autoAdvanceTimerRef.current === null) {
        setIsLoading(false);
      }
    });
    audio.addEventListener("suspend", () => {
      if (audioRef.current === audio && audio.paused && autoAdvanceTimerRef.current === null) {
        setIsLoading(false);
      }
    });
    audio.addEventListener("timeupdate", () => {
      if (audioRef.current !== audio) return;
      if (activeKeyRef.current === null) return;
      const ct = audio.currentTime || 0;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      if (dur > 0) {
        activeDurationRef.current = dur;
      }
      if (pendingSeekRef.current === null) {
        updateTimeSnapshot(ct, dur > 0 ? dur : undefined);
        const now = nowMs();
        if (now - lastPersistMsRef.current >= PERSIST_THROTTLE_MS) {
          lastPersistMsRef.current = now;
          emitPersistTick(audio);
        }
      } else if (dur > 0) {
        updateTimeSnapshot(undefined, dur);
      }
      if (!isFadingOutRef.current && dur > 2 && ct > 1) {
        const remaining = dur - ct;
        if (remaining >= 0 && remaining <= END_TAIL_FADE_SECONDS) {
          cancelActiveFade();
          const env = clampVolume(remaining / END_TAIL_FADE_SECONDS);
          fadeEnvelopeRef.current = env;
          setSafeVolume(audio, env * getEffectiveGain());
        }
      }
    });
    audio.addEventListener("ended", () => {
      if (audioRef.current !== audio) return;
      disarmGestureResume();
      pendingSeekRef.current = null;
      cancelAutoAdvance();
      cancelActiveFade();
      const endedKey = activeKeyRef.current;
      const next = endedKey ? (onTrackEndedRef.current?.(endedKey) ?? null) : null;
      const cleanNextUrl = (next?.url || "").trim();
      if (!next || !isPlayableAudioUrl(cleanNextUrl)) {
        userMutatedRef.current = true;
        if (activeInstanceStop === selfStop) {
          activeInstanceStop = null;
        }
        activeKeyRef.current = null;
        activeUrlRef.current = null;
        activeTitleRef.current = null;
        activeDurationRef.current = 30;
        lastPersistMsRef.current = -Infinity;
        setPlayingKey(null);
        setPlayingTitle(null);
        setIsPlaying(false);
        setIsLoading(false);
        updateTimeSnapshot(0, undefined);
        return;
      }

      const nextDur = initialPreviewDuration(cleanNextUrl, next.duration);
      activeInstanceStop = selfStop;
      activeKeyRef.current = next.key;
      activeUrlRef.current = cleanNextUrl;
      activeTitleRef.current = next.title ?? null;
      activeDurationRef.current = nextDur;
      lastPersistMsRef.current = -Infinity;
      setPlayingKey(next.key);
      setPlayingTitle(next.title ?? null);
      updateTimeSnapshot(0, nextDur);
      setErrorKey(null);
      setIsLoading(true);
      setIsPlaying(false);
      onAutoAdvanceStartRef.current?.(next.key);
      const hidden = isDocumentHidden();
      fadeEnvelopeRef.current = hidden ? BG_INITIAL_FADE_IN_VOLUME : 0;
      setSafeMuted(audio, mutedRef.current);
      setSafeVolume(audio, fadeEnvelopeRef.current * getEffectiveGain());
      audio.src = cleanNextUrl;
      emitPersistTick(audio);

      const startNextPlayback = () => {
        if (audioRef.current !== audio || activeKeyRef.current !== next.key) return;
        const p = audio.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            if (audioRef.current === audio && activeKeyRef.current === next.key) {
              stopRef.current(true);
            }
          });
        }
      };

      if (hidden) {
        startNextPlayback();
      } else if (typeof window !== "undefined") {
        const gapMs = prefersReducedMotion()
          ? 0
          : (autoAdvanceGapMsRef.current ?? AUTO_ADVANCE_GAP_MS);
        autoAdvanceTimerRef.current = window.setTimeout(() => {
          autoAdvanceTimerRef.current = null;
          startNextPlayback();
        }, gapMs);
        emitPersistTick(audio);
      }
    });
    audio.addEventListener("error", () => {
      if (audioRef.current !== audio) return;
      userMutatedRef.current = true;
      disarmGestureResume();
      pendingSeekRef.current = null;
      if (activeInstanceStop === selfStop) {
        activeInstanceStop = null;
      }
      cancelAutoAdvance();
      cancelActiveFade();
      const failedKey = activeKeyRef.current;
      activeKeyRef.current = null;
      activeUrlRef.current = null;
      activeTitleRef.current = null;
      activeDurationRef.current = 30;
      fadeEnvelopeRef.current = 1;
      lastPersistMsRef.current = -Infinity;
      setIsPlaying(false);
      setIsLoading(false);
      setPlayingKey(null);
      setPlayingTitle(null);
      updateTimeSnapshot(0, undefined);
      if (failedKey) setErrorKey(failedKey);
    });

    audioRef.current = audio;
    return audio;
  }, [
    applyPendingSeek,
    cancelAutoAdvance,
    cancelActiveFade,
    disarmGestureResume,
    emitPersistTick,
    getEffectiveGain,
    selfStop,
    updateTimeSnapshot,
  ]);

  const toggleTrack = useCallback(
    (key: string, url: string, title?: string, duration?: number) => {
      const cleanUrl = (url || "").trim();
      if (!isPlayableAudioUrl(cleanUrl)) return;
      userMutatedRef.current = true;
      disarmGestureResume();

      if (activeKeyRef.current === key && audioRef.current) {
        const audio = audioRef.current;
        if (autoAdvanceTimerRef.current !== null) {
          cancelAutoAdvance();
          cancelActiveFade();
          if (activeInstanceStop === selfStop) {
            activeInstanceStop = null;
          }
          setIsLoading(false);
          setIsPlaying(false);
          emitPersistTick(audio);
          return;
        }
        if (!audio.paused && !isFadingOutRef.current) {
          cancelAutoAdvance();
          cancelActiveFade();
          setIsPlaying(false);
          setIsLoading(false);
          isFadingOutRef.current = true;
          emitPersistTick(audio);
          const token = ++fadeTokenRef.current;
          const startEnv = fadeEnvelopeRef.current;
          cancelActiveFadeRef.current = animateAudioVolume(
            audio,
            startEnv,
            0,
            FADE_OUT_PAUSE_MS,
            {
              easeOut: false,
              getScale: getEffectiveGain,
              onEnvelope: (env) => {
                fadeEnvelopeRef.current = env;
              },
              onDone: () => {
                if (fadeTokenRef.current !== token || audioRef.current !== audio) return;
                isFadingOutRef.current = false;
                cancelActiveFadeRef.current = null;
                audio.pause();
              },
            },
          );
          return;
        }
        if (activeInstanceStop && activeInstanceStop !== selfStop) {
          const prevStop = activeInstanceStop;
          activeInstanceStop = null;
          prevStop();
        }
        activeInstanceStop = selfStop;
        if (!audio.paused && isFadingOutRef.current) {
          cancelAutoAdvance();
          cancelActiveFade();
          setIsPlaying(true);
          setErrorKey(null);
          emitPersistTick(audio);
          const token = ++fadeTokenRef.current;
          const startEnv = fadeEnvelopeRef.current;
          cancelActiveFadeRef.current = animateAudioVolume(audio, startEnv, 1, FADE_RESUME_MS, {
            easeOut: true,
            getScale: getEffectiveGain,
            onEnvelope: (env) => {
              fadeEnvelopeRef.current = env;
            },
            onDone: () => {
              if (fadeTokenRef.current === token) {
                cancelActiveFadeRef.current = null;
              }
            },
          });
          return;
        }

        cancelAutoAdvance();
        cancelActiveFade();
        setErrorKey(null);
        setIsLoading(true);
        fadeEnvelopeRef.current = 0;
        setSafeMuted(audio, mutedRef.current);
        setSafeVolume(audio, 0);
        const p = audio.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            if (audioRef.current === audio && activeKeyRef.current === key) {
              if (activeInstanceStop === selfStop) {
                activeInstanceStop = null;
              }
              cancelActiveFade();
              setIsLoading(false);
              setIsPlaying(false);
              setErrorKey(key);
              emitPersistTick(audio);
            }
          });
        }
        return;
      }

      if (activeInstanceStop && activeInstanceStop !== selfStop) {
        const prevStop = activeInstanceStop;
        activeInstanceStop = null;
        prevStop();
      }
      activeInstanceStop = selfStop;

      cancelAutoAdvance();
      cancelActiveFade();
      pendingSeekRef.current = null;
      const prev = audioRef.current;
      let audio: HTMLAudioElement | null = null;
      if (prev && !prev.paused) {
        audioRef.current = null;
        detachAndFadeOutAudio(prev, FADE_OUT_SWITCH_MS);
        audio = createAudio();
      } else if (prev) {
        audio = prev;
      } else {
        audio = createAudio();
      }
      if (!audio) return;

      const nextDur = initialPreviewDuration(cleanUrl, duration);
      activeKeyRef.current = key;
      activeUrlRef.current = cleanUrl;
      activeTitleRef.current = title ?? null;
      activeDurationRef.current = nextDur;
      lastPersistMsRef.current = -Infinity;
      setPlayingKey(key);
      setPlayingTitle(title ?? null);
      updateTimeSnapshot(0, nextDur);
      setErrorKey(null);
      setIsLoading(true);
      setIsPlaying(false);
      fadeEnvelopeRef.current = 0;
      setSafeMuted(audio, mutedRef.current);
      setSafeVolume(audio, 0);
      audio.src = cleanUrl;
      emitPersistTick(audio);
      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          if (audioRef.current === audio && activeKeyRef.current === key) {
            if (activeInstanceStop === selfStop) {
              activeInstanceStop = null;
            }
            cancelActiveFade();
            activeKeyRef.current = null;
            activeUrlRef.current = null;
            activeTitleRef.current = null;
            activeDurationRef.current = 30;
            lastPersistMsRef.current = -Infinity;
            setPlayingKey(null);
            setPlayingTitle(null);
            setIsLoading(false);
            setIsPlaying(false);
            setErrorKey(key);
          }
        });
      }
    },
    [
      cancelAutoAdvance,
      cancelActiveFade,
      createAudio,
      disarmGestureResume,
      emitPersistTick,
      getEffectiveGain,
      selfStop,
      updateTimeSnapshot,
    ],
  );

  const toggleCurrent = useCallback(() => {
    if (!activeKeyRef.current || !activeUrlRef.current) return;
    toggleTrack(
      activeKeyRef.current,
      activeUrlRef.current,
      activeTitleRef.current ?? undefined,
      activeDurationRef.current,
    );
  }, [toggleTrack]);

  // Restore persisted playback once on mount (StrictMode-safe)
  useEffect(() => {
    if (!validInitial || restoredOnceRef.current || userMutatedRef.current || audioRef.current) {
      return;
    }
    restoredOnceRef.current = true;
    activeKeyRef.current = validInitial.key;
    activeUrlRef.current = validInitial.url;
    activeTitleRef.current = validInitial.title;
    activeDurationRef.current = validInitial.duration;
    activeInstanceStop = selfStop;

    const audio = createAudio();
    if (!audio) return;

    const safeSeek = validInitial.currentTime;
    pendingSeekRef.current = safeSeek > 0.25 ? safeSeek : null;
    audio.preload = validInitial.autoPlay ? "auto" : "metadata";
    audio.src = validInitial.url;
    if (safeSeek > 0.25) {
      try {
        audio.currentTime = safeSeek;
      } catch {
        // Will retry on loadedmetadata / canplay
      }
    }

    if (!validInitial.autoPlay) {
      setIsLoading(false);
      setIsPlaying(false);
      return;
    }

    setIsLoading(true);
    fadeEnvelopeRef.current = isDocumentHidden() ? BG_INITIAL_FADE_IN_VOLUME : 0;
    setSafeMuted(audio, mutedRef.current);
    setSafeVolume(audio, fadeEnvelopeRef.current * getEffectiveGain());
    const p = audio.play();
    if (p && typeof p.catch === "function") {
      p.catch(() => {
        if (audioRef.current !== audio || activeKeyRef.current !== validInitial.key) return;
        setIsLoading(false);
        setIsPlaying(false);
        armGestureResume(audio, validInitial.key);
      });
    }
  }, [armGestureResume, createAudio, getEffectiveGain, selfStop, validInitial]);

  // Flush playback and debounced volume snapshots immediately before reload/navigation
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleUnload = () => {
      emitPersistTick();
      flushVolumePersist();
    };
    window.addEventListener("pagehide", handleUnload);
    window.addEventListener("beforeunload", handleUnload);
    return () => {
      window.removeEventListener("pagehide", handleUnload);
      window.removeEventListener("beforeunload", handleUnload);
    };
  }, [emitPersistTick, flushVolumePersist]);

  // Fade out playback when switching releases or closing overlay
  useEffect(() => {
    if (prevReleaseKeyRef.current === releaseKey) return;
    prevReleaseKeyRef.current = releaseKey;
    stop(false);
    setErrorKey(null);
  }, [releaseKey, stop]);

  useEffect(() => {
    if (isClosing) stop(false);
  }, [isClosing, stop]);

  useEffect(() => {
    return () => {
      flushVolumePersist();
      disarmGestureResume();
      if (!userMutatedRef.current) {
        restoredOnceRef.current = false;
      }
      if (activeInstanceStop === selfStop) {
        activeInstanceStop = null;
      }
      cancelAutoAdvance();
      fadeTokenRef.current += 1;
      cancelActiveFadeRef.current?.();
      cancelActiveFadeRef.current = null;
      isFadingOutRef.current = false;
      const audio = audioRef.current;
      audioRef.current = null;
      activeKeyRef.current = null;
      activeUrlRef.current = null;
      activeTitleRef.current = null;
      if (audio) {
        detachAndFadeOutAudio(audio, FADE_OUT_STOP_MS);
      }
    };
  }, [cancelAutoAdvance, disarmGestureResume, flushVolumePersist, selfStop]);

  return useMemo<TrackPreviewState>(() => {
    return {
      playingKey,
      playingTitle,
      isPlaying,
      isLoading,
      get progress() {
        return timeSnapshotRef.current.progress;
      },
      get currentTime() {
        return timeSnapshotRef.current.currentTime;
      },
      get duration() {
        return timeSnapshotRef.current.duration;
      },
      errorKey,
      toggleTrack,
      toggleCurrent,
      stop,
      subscribeTime,
      getTimeSnapshot,
      subscribeVolume,
      getVolumeSnapshot,
      get volume() {
        return volumeSnapshotRef.current.volume;
      },
      get muted() {
        return volumeSnapshotRef.current.muted;
      },
      volumeSupported,
      setVolume,
      toggleMute,
    };
  }, [
    playingKey,
    playingTitle,
    isPlaying,
    isLoading,
    errorKey,
    toggleTrack,
    toggleCurrent,
    stop,
    subscribeTime,
    getTimeSnapshot,
    subscribeVolume,
    getVolumeSnapshot,
    volumeSupported,
    setVolume,
    toggleMute,
  ]);
}

export function useGlobalTrackPreview(): GlobalTrackPreviewController {
  const initialSnapshotRef = useRef<PersistedPlaybackSnapshot | null | undefined>(undefined);
  if (initialSnapshotRef.current === undefined) {
    initialSnapshotRef.current = readPersistedPlayback();
  }
  const initialSnapshot = initialSnapshotRef.current;

  const [meta, setMetaState] = useState<NowPlayingMeta | null>(() => initialSnapshot?.meta ?? null);
  const metaRef = useRef<NowPlayingMeta | null>(initialSnapshot?.meta ?? null);
  const queueRef = useRef<PreviewQueueItem[]>(initialSnapshot?.queue ?? []);
  const [queueVersion, setQueueVersion] = useState(0);
  const [lastAutoAdvance, setLastAutoAdvance] = useState<AutoAdvanceEvent | null>(null);
  const autoAdvanceSeqRef = useRef(0);

  const lastSavedKeyRef = useRef<string | null>(initialSnapshot?.key ?? null);
  const lastSavedUrlRef = useRef<string | null>(initialSnapshot?.url ?? null);
  const lastSavedTitleRef = useRef<string | null>(initialSnapshot?.title ?? null);
  const lastSavedTimeRef = useRef<number>(initialSnapshot?.currentTime ?? 0);
  const lastSavedDurationRef = useRef<number>(initialSnapshot?.duration ?? 30);
  const lastWasPlayingRef = useRef<boolean>(initialSnapshot?.wasPlaying ?? false);

  const initialPlayback = useMemo(
    () =>
      initialSnapshot
        ? {
            key: initialSnapshot.key,
            url: initialSnapshot.url,
            title: initialSnapshot.title,
            currentTime: initialSnapshot.currentTime,
            duration: initialSnapshot.duration,
            autoPlay: initialSnapshot.wasPlaying,
          }
        : null,
    [initialSnapshot],
  );

  const persistSnapshot = useCallback(
    (overrides?: {
      key?: string;
      url?: string;
      title?: string | null;
      currentTime?: number;
      duration?: number;
      wasPlaying?: boolean;
    }) => {
      const activeMeta = metaRef.current;
      const key = overrides?.key ?? lastSavedKeyRef.current;
      const url = overrides?.url ?? lastSavedUrlRef.current;
      if (!activeMeta || !key || !url) return;
      const snapshot: PersistedPlaybackSnapshot = {
        version: 1,
        key,
        url,
        title: overrides?.title !== undefined ? overrides.title : lastSavedTitleRef.current,
        meta: activeMeta,
        queue: queueRef.current,
        currentTime: overrides?.currentTime ?? lastSavedTimeRef.current,
        duration: overrides?.duration ?? lastSavedDurationRef.current,
        wasPlaying: overrides?.wasPlaying ?? lastWasPlayingRef.current,
        savedAt: Date.now(),
      };
      writePersistedPlayback(snapshot);
    },
    [],
  );

  const handlePersistTick = useCallback(
    (tick: {
      key: string;
      url: string;
      title: string | null;
      currentTime: number;
      duration: number;
      wasPlaying: boolean;
    }) => {
      lastSavedKeyRef.current = tick.key;
      lastSavedUrlRef.current = tick.url;
      lastSavedTitleRef.current = tick.title;
      lastSavedTimeRef.current = tick.currentTime;
      lastSavedDurationRef.current = tick.duration;
      lastWasPlayingRef.current = tick.wasPlaying;
      persistSnapshot(tick);
    },
    [persistSnapshot],
  );

  const setMeta = useCallback((nextMeta: NowPlayingMeta | null) => {
    metaRef.current = nextMeta;
    setMetaState(nextMeta);
  }, []);

  const setQueue = useCallback((items: PreviewQueueItem[]) => {
    queueRef.current = items;
    setQueueVersion((v) => v + 1);
  }, []);

  const handleTrackEnded = useCallback((endedKey: string) => {
    const queue = queueRef.current;
    const idx = queue.findIndex((item) => item.key === endedKey);
    if (idx >= 0 && idx + 1 < queue.length) {
      const nextItem = queue[idx + 1];
      return {
        key: nextItem.key,
        url: nextItem.url,
        title: nextItem.title,
        duration: nextItem.duration,
      };
    }
    return null;
  }, []);

  const handleAutoAdvanceStart = useCallback((nextKey: string) => {
    const nextItem = queueRef.current.find((item) => item.key === nextKey);
    if (!nextItem) return;
    const prevDiscIdx = metaRef.current?.discIdx ?? null;
    metaRef.current = nextItem.meta;
    setMetaState(nextItem.meta);
    autoAdvanceSeqRef.current += 1;
    setLastAutoAdvance({
      seq: autoAdvanceSeqRef.current,
      prevDiscIdx,
      next: nextItem.meta,
    });
  }, []);

  const preview = useTrackPreviewAudio("global", false, {
    onTrackEnded: handleTrackEnded,
    onAutoAdvanceStart: handleAutoAdvanceStart,
    initialPlayback,
    onPersistTick: handlePersistTick,
  });

  const hasNext = useMemo(() => {
    void queueVersion;
    const currentKey = preview.playingKey;
    if (!currentKey) return false;
    const idx = queueRef.current.findIndex((item) => item.key === currentKey);
    return idx >= 0 && idx + 1 < queueRef.current.length;
  }, [preview.playingKey, queueVersion]);

  const skipNext = useCallback(() => {
    const currentKey = preview.playingKey;
    if (!currentKey) return;
    const queue = queueRef.current;
    const idx = queue.findIndex((item) => item.key === currentKey);
    if (idx < 0 || idx + 1 >= queue.length) return;
    const nextItem = queue[idx + 1];
    const prevDiscIdx = metaRef.current?.discIdx ?? null;
    metaRef.current = nextItem.meta;
    setMetaState(nextItem.meta);
    autoAdvanceSeqRef.current += 1;
    setLastAutoAdvance({
      seq: autoAdvanceSeqRef.current,
      prevDiscIdx,
      next: nextItem.meta,
    });
    preview.toggleTrack(nextItem.key, nextItem.url, nextItem.title, nextItem.duration);
  }, [preview.playingKey, preview.toggleTrack]);

  useEffect(() => {
    if (preview.playingKey === null) {
      queueRef.current = [];
      setQueueVersion((v) => v + 1);
      metaRef.current = null;
      setMetaState(null);
      setLastAutoAdvance(null);
      lastSavedKeyRef.current = null;
      lastSavedUrlRef.current = null;
      lastSavedTitleRef.current = null;
      lastSavedTimeRef.current = 0;
      lastSavedDurationRef.current = 30;
      lastWasPlayingRef.current = false;
      clearPersistedPlayback();
    }
  }, [preview.playingKey]);

  useEffect(() => {
    if (
      preview.playingKey !== null &&
      meta !== null &&
      lastSavedKeyRef.current === preview.playingKey &&
      lastSavedUrlRef.current
    ) {
      const currentTime = preview.currentTime > 0 ? preview.currentTime : lastSavedTimeRef.current;
      const duration = preview.duration > 0 ? preview.duration : lastSavedDurationRef.current;
      const wasPlaying = preview.isPlaying ? true : lastWasPlayingRef.current;
      persistSnapshot({
        key: preview.playingKey,
        url: lastSavedUrlRef.current,
        title: lastSavedTitleRef.current,
        currentTime,
        duration,
        wasPlaying,
      });
    }
  }, [
    meta,
    persistSnapshot,
    preview.isPlaying,
    preview.isLoading,
    preview.playingKey,
    queueVersion,
  ]);

  const clear = useCallback(() => {
    queueRef.current = [];
    setQueueVersion((v) => v + 1);
    setLastAutoAdvance(null);
    lastSavedKeyRef.current = null;
    lastSavedUrlRef.current = null;
    lastSavedTitleRef.current = null;
    lastSavedTimeRef.current = 0;
    lastSavedDurationRef.current = 30;
    lastWasPlayingRef.current = false;
    clearPersistedPlayback();
    preview.stop();
    metaRef.current = null;
    setMetaState(null);
  }, [preview.stop]);

  return useMemo(
    () => ({
      preview,
      meta,
      setMeta,
      setQueue,
      hasNext,
      skipNext,
      lastAutoAdvance,
      clear,
    }),
    [preview, meta, setMeta, setQueue, hasNext, skipNext, lastAutoAdvance, clear],
  );
}
