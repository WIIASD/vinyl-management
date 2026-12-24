import { useCallback, useEffect, useRef, useState } from "react";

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

const FADE_IN_MS = 420;
const FADE_RESUME_MS = 300;
const FADE_OUT_PAUSE_MS = 280;
const FADE_OUT_SWITCH_MS = 260;
const FADE_OUT_STOP_MS = 320;
const END_TAIL_FADE_SECONDS = 1.2;

const detachedFadeCleanups = new Map<HTMLAudioElement, () => void>();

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
  const startVol = clampVolume(from);
  const targetVol = clampVolume(to);
  let cancelled = false;
  let rafId: number | null = null;

  if (
    durationMs <= 0 ||
    Math.abs(targetVol - startVol) < 0.001 ||
    typeof requestAnimationFrame === "undefined"
  ) {
    setSafeVolume(audio, targetVol);
    options.onDone?.();
    return () => {
      cancelled = true;
    };
  }

  const startTime = nowMs();
  setSafeVolume(audio, startVol);

  const step = () => {
    if (cancelled) return;
    const elapsed = Math.max(0, nowMs() - startTime);
    const rawT = Math.min(1, elapsed / durationMs);
    const eased = options.easeOut ? 1 - (1 - rawT) * (1 - rawT) : rawT;
    setSafeVolume(audio, startVol + (targetVol - startVol) * eased);
    if (rawT < 1) {
      rafId = requestAnimationFrame(step);
    } else {
      rafId = null;
      options.onDone?.();
    }
  };

  rafId = requestAnimationFrame(step);

  return () => {
    cancelled = true;
    if (rafId !== null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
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

export function useTrackPreviewAudio(
  releaseKey: string | number,
  isClosing = false,
): TrackPreviewState {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeKeyRef = useRef<string | null>(null);
  const activeUrlRef = useRef<string | null>(null);
  const activeTitleRef = useRef<string | null>(null);
  const cancelActiveFadeRef = useRef<(() => void) | null>(null);
  const fadeTokenRef = useRef(0);
  const isFadingOutRef = useRef(false);

  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [playingTitle, setPlayingTitle] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(30);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const cancelActiveFade = useCallback(() => {
    fadeTokenRef.current += 1;
    cancelActiveFadeRef.current?.();
    cancelActiveFadeRef.current = null;
    isFadingOutRef.current = false;
  }, []);

  const stop = useCallback(
    (immediate = false) => {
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
    [cancelActiveFade],
  );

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
      setIsLoading(false);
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
      cancelActiveFade();
      activeKeyRef.current = null;
      activeUrlRef.current = null;
      activeTitleRef.current = null;
      setPlayingKey(null);
      setPlayingTitle(null);
      setIsPlaying(false);
      setIsLoading(false);
      setCurrentTime(0);
    });
    audio.addEventListener("error", () => {
      if (audioRef.current !== audio) return;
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
  }, [cancelActiveFade]);

  const toggleTrack = useCallback(
    (key: string, url: string, title?: string) => {
      const cleanUrl = (url || "").trim();
      if (!cleanUrl.startsWith("https://")) return;

      if (activeKeyRef.current === key && audioRef.current) {
        const audio = audioRef.current;
        if (!audio.paused && !isFadingOutRef.current) {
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
        if (!audio.paused && isFadingOutRef.current) {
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

        cancelActiveFade();
        setErrorKey(null);
        setIsLoading(true);
        setSafeVolume(audio, 0);
        const p = audio.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            if (audioRef.current === audio && activeKeyRef.current === key) {
              cancelActiveFade();
              setIsLoading(false);
              setIsPlaying(false);
              setErrorKey(key);
            }
          });
        }
        return;
      }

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
      setDuration(30);
      setErrorKey(null);
      setIsLoading(true);
      setIsPlaying(false);
      setSafeVolume(audio, 0);
      audio.src = cleanUrl;
      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          if (audioRef.current === audio && activeKeyRef.current === key) {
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
    [cancelActiveFade, createAudio],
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
  }, []);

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
