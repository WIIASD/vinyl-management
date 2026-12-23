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
  stop: () => void;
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

  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [playingTitle, setPlayingTitle] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(30);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const stop = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore engines rejecting currentTime reset before metadata loads
      }
      audio.removeAttribute("src");
      audio.load();
    }
    activeKeyRef.current = null;
    setPlayingKey(null);
    setPlayingTitle(null);
    setIsPlaying(false);
    setIsLoading(false);
    setCurrentTime(0);
    setDuration(30);
  }, []);

  const ensureAudio = useCallback((): HTMLAudioElement | null => {
    if (audioRef.current) return audioRef.current;
    if (typeof Audio === "undefined") return null;
    const audio = new Audio();
    audio.preload = "none";

    audio.addEventListener("loadstart", () => {
      if (activeKeyRef.current !== null) setIsLoading(true);
    });
    audio.addEventListener("playing", () => {
      if (activeKeyRef.current === null) return;
      setIsLoading(false);
      setIsPlaying(true);
      setErrorKey(null);
    });
    audio.addEventListener("waiting", () => {
      if (activeKeyRef.current !== null) setIsLoading(true);
    });
    audio.addEventListener("pause", () => {
      setIsPlaying(false);
      setIsLoading(false);
    });
    audio.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    });
    audio.addEventListener("timeupdate", () => {
      if (activeKeyRef.current === null) return;
      setCurrentTime(audio.currentTime || 0);
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    });
    audio.addEventListener("ended", () => {
      activeKeyRef.current = null;
      setPlayingKey(null);
      setPlayingTitle(null);
      setIsPlaying(false);
      setIsLoading(false);
      setCurrentTime(0);
    });
    audio.addEventListener("error", () => {
      const failedKey = activeKeyRef.current;
      activeKeyRef.current = null;
      setIsPlaying(false);
      setIsLoading(false);
      setPlayingKey(null);
      setPlayingTitle(null);
      setCurrentTime(0);
      if (failedKey) setErrorKey(failedKey);
    });

    audioRef.current = audio;
    return audio;
  }, []);

  const toggleTrack = useCallback(
    (key: string, url: string, title?: string) => {
      const cleanUrl = (url || "").trim();
      if (!cleanUrl.startsWith("https://")) return;
      const audio = ensureAudio();
      if (!audio) return;

      if (activeKeyRef.current === key) {
        if (!audio.paused) {
          audio.pause();
        } else {
          setErrorKey(null);
          setIsLoading(true);
          const p = audio.play();
          if (p && typeof p.catch === "function") {
            p.catch(() => {
              if (activeKeyRef.current === key) {
                setIsLoading(false);
                setIsPlaying(false);
                setErrorKey(key);
              }
            });
          }
        }
        return;
      }

      audio.pause();
      activeKeyRef.current = key;
      setPlayingKey(key);
      setPlayingTitle(title ?? null);
      setCurrentTime(0);
      setDuration(30);
      setErrorKey(null);
      setIsLoading(true);
      setIsPlaying(false);
      audio.src = cleanUrl;
      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          if (activeKeyRef.current === key) {
            activeKeyRef.current = null;
            setPlayingKey(null);
            setPlayingTitle(null);
            setIsLoading(false);
            setIsPlaying(false);
            setErrorKey(key);
          }
        });
      }
    },
    [ensureAudio],
  );

  // Stop playback when switching releases or closing overlay
  useEffect(() => {
    stop();
    setErrorKey(null);
  }, [releaseKey, stop]);

  useEffect(() => {
    if (isClosing) stop();
  }, [isClosing, stop]);

  useEffect(() => {
    return () => {
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
      audioRef.current = null;
      activeKeyRef.current = null;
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
    stop,
  };
}
