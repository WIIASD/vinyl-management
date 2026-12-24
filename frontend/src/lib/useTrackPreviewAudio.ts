import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { makeTrackPreviewKey } from "../components/TracklistView";
import type { TrackItem } from "../types";
import { prefersReducedMotion } from "./useAnimatedMount";
import {
  type DiscFace,
  type DiscSideGroup,
  resolveTrackDiscAndSide,
  type VinylDiscSpec,
} from "./vinylPressing";

export interface TrackPreviewState {
  playingKey: string | null;
  playingTitle: string | null;
  isPlaying: boolean;
  isLoading: boolean;
  progress: number;
  currentTime: number;
  duration: number;
  errorKey: string | null;
  toggleTrack: (key: string, url: string, title?: string) => void;
  toggleCurrent: () => void;
  stop: () => void;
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
}

export interface NowPlayingHandoff {
  rect: { left: number; top: number; width: number; height: number };
  kind: "bar" | "disc";
}

export const AUTO_ADVANCE_GAP_MS = 500;

export interface PreviewQueueItem {
  key: string;
  url: string;
  title: string;
  meta: NowPlayingMeta;
}

export interface AutoAdvanceEvent {
  seq: number;
  prevDiscIdx: number | null;
  next: NowPlayingMeta;
}

export interface UseTrackPreviewAudioOptions {
  onTrackEnded?: (endedKey: string) => { key: string; url: string; title?: string } | null;
  onAutoAdvanceStart?: (nextKey: string) => void;
  autoAdvanceGapMs?: number;
}

export interface GlobalTrackPreviewController {
  preview: TrackPreviewState;
  meta: NowPlayingMeta | null;
  setMeta: (meta: NowPlayingMeta | null) => void;
  setQueue?: (items: PreviewQueueItem[]) => void;
  lastAutoAdvance?: AutoAdvanceEvent | null;
  clear: () => void;
  captureDetailToFloating?: (handoff: NowPlayingHandoff | null) => void;
  consumeDetailToFloating?: () => NowPlayingHandoff | null;
  returningToReleaseId?: number | null;
  startFloatingToDetail?: (releaseId: number) => void;
  endFloatingToDetail?: () => void;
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

function setSafeVolume(audio: HTMLAudioElement, value: number): void {
  try {
    audio.volume = clampVolume(value);
  } catch {
    // Ignore engines where HTMLMediaElement.volume is read-only (e.g., iOS Safari)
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
  options: { easeOut?: boolean; onDone?: () => void } = {},
): () => void {
  const rawStartVol = clampVolume(from);
  const targetVol = clampVolume(to);
  const isFadeIn = targetVol > rawStartVol;
  const startVol =
    isDocumentHidden() && isFadeIn && rawStartVol < BG_INITIAL_FADE_IN_VOLUME
      ? Math.min(targetVol, BG_INITIAL_FADE_IN_VOLUME)
      : rawStartVol;
  const hasRaf = typeof requestAnimationFrame !== "undefined";
  const hasWindow = typeof window !== "undefined";
  let cancelled = false;

  if (
    durationMs <= 0 ||
    Math.abs(targetVol - startVol) < 0.001 ||
    (!hasRaf && !hasWindow)
  ) {
    setSafeVolume(audio, targetVol);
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
    setSafeVolume(audio, targetVol);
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
    let nextVol = startVol + (targetVol - startVol) * eased;
    if (isDocumentHidden() && isFadeIn && nextVol < BG_INITIAL_FADE_IN_VOLUME) {
      nextVol = Math.min(targetVol, BG_INITIAL_FADE_IN_VOLUME);
    }
    setSafeVolume(audio, nextVol);
    if (rawT < 1) {
      scheduleNext();
    } else {
      finish();
    }
  };

  setSafeVolume(audio, startVol);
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

export function isExtendedPreviewUrl(url: string | null | undefined): boolean {
  const clean = (url || "").trim();
  if (!clean.startsWith("https://")) return false;
  try {
    return new URL(clean).pathname.toLowerCase().endsWith(".ep.m4a");
  } catch {
    return false;
  }
}

function initialPreviewDuration(url: string): number {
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
}): PreviewQueueItem[] {
  const { releaseId, releaseTitle, sides, tracklist, discs, coverSrc, accentColor, keyScope } =
    params;
  const queue: PreviewQueueItem[] = [];
  const pushIfPlayable = (prefix: string, t: TrackItem, idx: number) => {
    if (t.type === "heading") return;
    const cleanUrl = (t.preview_url || "").trim();
    if (!cleanUrl.startsWith("https://")) return;
    const { discIdx, face, sideLabel } = resolveTrackDiscAndSide(t, discs.length);
    const disc = discs[discIdx] ?? discs[0];
    if (!disc) return;
    queue.push({
      key: makeTrackPreviewKey(prefix, t, idx, keyScope),
      url: cleanUrl,
      title: t.title,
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
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeKeyRef = useRef<string | null>(null);
  const activeUrlRef = useRef<string | null>(null);
  const activeTitleRef = useRef<string | null>(null);
  const cancelActiveFadeRef = useRef<(() => void) | null>(null);
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const fadeTokenRef = useRef(0);
  const isFadingOutRef = useRef(false);
  const onTrackEndedRef = useRef(options?.onTrackEnded);
  onTrackEndedRef.current = options?.onTrackEnded;
  const onAutoAdvanceStartRef = useRef(options?.onAutoAdvanceStart);
  onAutoAdvanceStartRef.current = options?.onAutoAdvanceStart;
  const autoAdvanceGapMsRef = useRef(options?.autoAdvanceGapMs);
  autoAdvanceGapMsRef.current = options?.autoAdvanceGapMs;

  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [playingTitle, setPlayingTitle] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(30);
  const [errorKey, setErrorKey] = useState<string | null>(null);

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

  const stopRef = useRef<(immediate?: boolean) => void>(() => {});
  const selfStop = useCallback(() => {
    stopRef.current(false);
  }, []);

  const stop = useCallback(
    (immediate = false) => {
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
      setPlayingKey(null);
      setPlayingTitle(null);
      setIsPlaying(false);
      setIsLoading(false);
      setCurrentTime(0);
      setDuration(30);
    },
    [cancelAutoAdvance, cancelActiveFade, selfStop],
  );
  stopRef.current = stop;

  const createAudio = useCallback((): HTMLAudioElement | null => {
    if (typeof Audio === "undefined") return null;
    const audio = new Audio();
    audio.preload = "none";

    audio.addEventListener("loadstart", () => {
      if (audioRef.current !== audio) return;
      if (activeKeyRef.current !== null) setIsLoading(true);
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

      cancelActiveFade();
      const token = ++fadeTokenRef.current;
      const startVol = getSafeVolume(audio);
      cancelActiveFadeRef.current = animateAudioVolume(audio, startVol, 1, FADE_IN_MS, {
        easeOut: true,
        onDone: () => {
          if (fadeTokenRef.current === token) {
            cancelActiveFadeRef.current = null;
          }
        },
      });
    });
    audio.addEventListener("waiting", () => {
      if (audioRef.current !== audio) return;
      if (activeKeyRef.current !== null && !isFadingOutRef.current) setIsLoading(true);
    });
    audio.addEventListener("pause", () => {
      if (audioRef.current !== audio) return;
      isFadingOutRef.current = false;
      setIsPlaying(false);
      if (autoAdvanceTimerRef.current === null) {
        setIsLoading(false);
      }
    });
    audio.addEventListener("loadedmetadata", () => {
      if (audioRef.current !== audio) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    });
    audio.addEventListener("timeupdate", () => {
      if (audioRef.current !== audio) return;
      if (activeKeyRef.current === null) return;
      const ct = audio.currentTime || 0;
      setCurrentTime(ct);
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      if (dur > 0) {
        setDuration(dur);
      }
      if (!isFadingOutRef.current && dur > 2 && ct > 1) {
        const remaining = dur - ct;
        if (remaining >= 0 && remaining <= END_TAIL_FADE_SECONDS) {
          cancelActiveFade();
          setSafeVolume(audio, remaining / END_TAIL_FADE_SECONDS);
        }
      }
    });
    audio.addEventListener("ended", () => {
      if (audioRef.current !== audio) return;
      cancelAutoAdvance();
      cancelActiveFade();
      const endedKey = activeKeyRef.current;
      const next = endedKey ? (onTrackEndedRef.current?.(endedKey) ?? null) : null;
      const cleanNextUrl = (next?.url || "").trim();
      if (!next || !cleanNextUrl.startsWith("https://")) {
        if (activeInstanceStop === selfStop) {
          activeInstanceStop = null;
        }
        activeKeyRef.current = null;
        activeUrlRef.current = null;
        activeTitleRef.current = null;
        setPlayingKey(null);
        setPlayingTitle(null);
        setIsPlaying(false);
        setIsLoading(false);
        setCurrentTime(0);
        return;
      }

      activeInstanceStop = selfStop;
      activeKeyRef.current = next.key;
      activeUrlRef.current = cleanNextUrl;
      activeTitleRef.current = next.title ?? null;
      setPlayingKey(next.key);
      setPlayingTitle(next.title ?? null);
      setCurrentTime(0);
      setDuration(initialPreviewDuration(cleanNextUrl));
      setErrorKey(null);
      setIsLoading(true);
      setIsPlaying(false);
      onAutoAdvanceStartRef.current?.(next.key);
      const hidden = isDocumentHidden();
      setSafeVolume(audio, hidden ? BG_INITIAL_FADE_IN_VOLUME : 0);
      audio.src = cleanNextUrl;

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
      }
    });
    audio.addEventListener("error", () => {
      if (audioRef.current !== audio) return;
      if (activeInstanceStop === selfStop) {
        activeInstanceStop = null;
      }
      cancelAutoAdvance();
      cancelActiveFade();
      const failedKey = activeKeyRef.current;
      activeKeyRef.current = null;
      activeUrlRef.current = null;
      activeTitleRef.current = null;
      setIsPlaying(false);
      setIsLoading(false);
      setPlayingKey(null);
      setPlayingTitle(null);
      setCurrentTime(0);
      if (failedKey) setErrorKey(failedKey);
    });

    audioRef.current = audio;
    return audio;
  }, [cancelAutoAdvance, cancelActiveFade, selfStop]);

  const toggleTrack = useCallback(
    (key: string, url: string, title?: string) => {
      const cleanUrl = (url || "").trim();
      if (!cleanUrl.startsWith("https://")) return;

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
          return;
        }
        if (!audio.paused && !isFadingOutRef.current) {
          cancelAutoAdvance();
          cancelActiveFade();
          setIsPlaying(false);
          setIsLoading(false);
          isFadingOutRef.current = true;
          const token = ++fadeTokenRef.current;
          const startVol = getSafeVolume(audio);
          cancelActiveFadeRef.current = animateAudioVolume(
            audio,
            startVol,
            0,
            FADE_OUT_PAUSE_MS,
            {
              easeOut: false,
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
          const token = ++fadeTokenRef.current;
          const startVol = getSafeVolume(audio);
          cancelActiveFadeRef.current = animateAudioVolume(audio, startVol, 1, FADE_RESUME_MS, {
            easeOut: true,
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

      activeKeyRef.current = key;
      activeUrlRef.current = cleanUrl;
      activeTitleRef.current = title ?? null;
      setPlayingKey(key);
      setPlayingTitle(title ?? null);
      setCurrentTime(0);
      setDuration(initialPreviewDuration(cleanUrl));
      setErrorKey(null);
      setIsLoading(true);
      setIsPlaying(false);
      setSafeVolume(audio, 0);
      audio.src = cleanUrl;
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
            setPlayingKey(null);
            setPlayingTitle(null);
            setIsLoading(false);
            setIsPlaying(false);
            setErrorKey(key);
          }
        });
      }
    },
    [cancelAutoAdvance, cancelActiveFade, createAudio, selfStop],
  );

  const toggleCurrent = useCallback(() => {
    if (!activeKeyRef.current || !activeUrlRef.current) return;
    toggleTrack(activeKeyRef.current, activeUrlRef.current, activeTitleRef.current ?? undefined);
  }, [toggleTrack]);

  // Fade out playback when switching releases or closing overlay
  useEffect(() => {
    stop(false);
    setErrorKey(null);
  }, [releaseKey, stop]);

  useEffect(() => {
    if (isClosing) stop(false);
  }, [isClosing, stop]);

  useEffect(() => {
    return () => {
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
  }, [selfStop]);

  const progress = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;

  return {
    playingKey,
    playingTitle,
    isPlaying,
    isLoading,
    progress,
    currentTime,
    duration,
    errorKey,
    toggleTrack,
    toggleCurrent,
    stop,
  };
}

export function useGlobalTrackPreview(): GlobalTrackPreviewController {
  const [meta, setMetaState] = useState<NowPlayingMeta | null>(null);
  const metaRef = useRef<NowPlayingMeta | null>(null);
  const queueRef = useRef<PreviewQueueItem[]>([]);
  const [lastAutoAdvance, setLastAutoAdvance] = useState<AutoAdvanceEvent | null>(null);
  const autoAdvanceSeqRef = useRef(0);

  const setMeta = useCallback((nextMeta: NowPlayingMeta | null) => {
    metaRef.current = nextMeta;
    setMetaState(nextMeta);
  }, []);

  const setQueue = useCallback((items: PreviewQueueItem[]) => {
    queueRef.current = items;
  }, []);

  const handleTrackEnded = useCallback((endedKey: string) => {
    const queue = queueRef.current;
    const idx = queue.findIndex((item) => item.key === endedKey);
    if (idx >= 0 && idx + 1 < queue.length) {
      const nextItem = queue[idx + 1];
      return { key: nextItem.key, url: nextItem.url, title: nextItem.title };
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
  });
  const [returningToReleaseId, setReturningToReleaseId] = useState<number | null>(null);
  const detailToFloatingRef = useRef<NowPlayingHandoff | null>(null);
  const returnSafetyTimerRef = useRef<number | null>(null);

  const endFloatingToDetail = useCallback(() => {
    if (returnSafetyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(returnSafetyTimerRef.current);
      returnSafetyTimerRef.current = null;
    }
    setReturningToReleaseId(null);
  }, []);

  const startFloatingToDetail = useCallback((releaseId: number) => {
    if (returnSafetyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(returnSafetyTimerRef.current);
      returnSafetyTimerRef.current = null;
    }
    setReturningToReleaseId(releaseId);
    if (typeof window !== "undefined") {
      returnSafetyTimerRef.current = window.setTimeout(() => {
        returnSafetyTimerRef.current = null;
        setReturningToReleaseId(null);
      }, 680);
    }
  }, []);

  useEffect(
    () => () => {
      if (returnSafetyTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(returnSafetyTimerRef.current);
        returnSafetyTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (preview.playingKey === null) {
      queueRef.current = [];
      metaRef.current = null;
      setMetaState(null);
      setLastAutoAdvance(null);
      endFloatingToDetail();
    }
  }, [preview.playingKey, endFloatingToDetail]);

  const clear = useCallback(() => {
    queueRef.current = [];
    setLastAutoAdvance(null);
    preview.stop();
    metaRef.current = null;
    setMetaState(null);
    detailToFloatingRef.current = null;
    endFloatingToDetail();
  }, [preview.stop, endFloatingToDetail]);

  const captureDetailToFloating = useCallback((handoff: NowPlayingHandoff | null) => {
    detailToFloatingRef.current = handoff;
  }, []);

  const consumeDetailToFloating = useCallback((): NowPlayingHandoff | null => {
    const next = detailToFloatingRef.current;
    detailToFloatingRef.current = null;
    return next;
  }, []);

  return useMemo(
    () => ({
      preview,
      meta,
      setMeta,
      setQueue,
      lastAutoAdvance,
      clear,
      captureDetailToFloating,
      consumeDetailToFloating,
      returningToReleaseId,
      startFloatingToDetail,
      endFloatingToDetail,
    }),
    [
      preview,
      meta,
      setMeta,
      setQueue,
      lastAutoAdvance,
      clear,
      captureDetailToFloating,
      consumeDetailToFloating,
      returningToReleaseId,
      startFloatingToDetail,
      endFloatingToDetail,
    ],
  );
}
