import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPersistedPlayback,
  type NowPlayingMeta,
  PLAYBACK_STORAGE_KEY,
  type PreviewQueueItem,
  readPersistedPlayback,
  useGlobalTrackPreview,
} from "../lib/useTrackPreviewAudio";
import type { VinylDiscSpec } from "../lib/vinylPressing";

class FakeAudio {
  static instances: FakeAudio[] = [];
  static blockNextPlay = false;

  src = "";
  preload = "";
  paused = true;
  currentTime = 0;
  duration = 30;
  volume = 1;
  readyState = 4;
  playCalls = 0;
  listeners: Record<string, Array<() => void>> = {};

  constructor() {
    FakeAudio.instances.push(this);
  }

  addEventListener(event: string, cb: () => void) {
    (this.listeners[event] ??= []).push(cb);
  }

  removeEventListener(event: string, cb: () => void) {
    const list = this.listeners[event];
    if (!list) return;
    this.listeners[event] = list.filter((fn) => fn !== cb);
  }

  emit(event: string) {
    if (event === "ended") this.paused = true;
    for (const cb of [...(this.listeners[event] ?? [])]) cb();
  }

  play(): Promise<void> {
    this.playCalls += 1;
    if (FakeAudio.blockNextPlay) {
      FakeAudio.blockNextPlay = false;
      const err = new Error("NotAllowedError: play() failed because the user didn't interact");
      err.name = "NotAllowedError";
      return Promise.reject(err);
    }
    this.paused = false;
    this.emit("playing");
    return Promise.resolve();
  }

  pause() {
    if (!this.paused) {
      this.paused = true;
      this.emit("pause");
    }
  }

  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }

  load() {}
}

const SAMPLE_DISC: VinylDiscSpec = {
  label: "LP 1",
  finish: "solid",
  base: "#1d3557",
  secondary: "#457b9d",
  labelColor: "#f1faee",
};

const META_A1: NowPlayingMeta = {
  releaseId: 101,
  releaseTitle: "Sample Album",
  discIdx: 0,
  discCount: 1,
  disc: SAMPLE_DISC,
  face: "front",
  sideLabel: "A",
  position: "A1",
  title: "Opening Theme",
  coverSrc: null,
  accentColor: "#1d3557",
};

const META_A2: NowPlayingMeta = {
  ...META_A1,
  position: "A2",
  title: "Second Movement",
};

const TRACK_A1_URL = "https://audio-ssl.itunes.apple.com/preview/a1.m4a";
const TRACK_A2_URL = "https://audio-ssl.itunes.apple.com/preview/a2.m4a";

const QUEUE: PreviewQueueItem[] = [
  { key: "A:A1:0", url: TRACK_A1_URL, title: "Opening Theme", meta: META_A1 },
  { key: "A:A2:1", url: TRACK_A2_URL, title: "Second Movement", meta: META_A2 },
];

describe("Track preview playback persistence", () => {
  const originalAudio = globalThis.Audio;

  beforeEach(() => {
    FakeAudio.instances = [];
    FakeAudio.blockNextPlay = false;
    vi.stubGlobal("Audio", FakeAudio);
    clearPersistedPlayback();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal("Audio", originalAudio);
    clearPersistedPlayback();
  });

  it("saves active playback on timeupdate/pagehide and seamlessly auto-resumes on remount", async () => {
    const first = renderHook(() => useGlobalTrackPreview());

    act(() => {
      first.result.current.setQueue?.(QUEUE);
      first.result.current.setMeta(META_A1);
      first.result.current.preview.toggleTrack("A:A1:0", TRACK_A1_URL, "Opening Theme");
    });

    const firstAudio = FakeAudio.instances[0];
    expect(firstAudio).toBeDefined();

    act(() => {
      firstAudio.currentTime = 18.4;
      firstAudio.emit("timeupdate");
      window.dispatchEvent(new Event("pagehide"));
    });

    const saved = readPersistedPlayback();
    expect(saved).not.toBeNull();
    expect(saved).toMatchObject({
      version: 1,
      key: "A:A1:0",
      url: TRACK_A1_URL,
      title: "Opening Theme",
      meta: META_A1,
      currentTime: 18.4,
      duration: 30,
      wasPlaying: true,
    });
    expect(saved?.queue).toHaveLength(2);

    // Unmounting must NOT clear persisted playback (simulates browser refresh)
    first.unmount();
    expect(window.sessionStorage.getItem(PLAYBACK_STORAGE_KEY)).not.toBeNull();

    const beforeRemountCount = FakeAudio.instances.length;
    const second = renderHook(() => useGlobalTrackPreview());

    expect(second.result.current.preview.playingKey).toBe("A:A1:0");
    expect(second.result.current.meta).toEqual(META_A1);
    expect(second.result.current.hasNext).toBe(true);

    const restoredAudio = FakeAudio.instances[beforeRemountCount];
    expect(restoredAudio).toBeDefined();
    expect(restoredAudio.src).toBe(TRACK_A1_URL);
    expect(restoredAudio.currentTime).toBeCloseTo(18.4, 1);
    expect(restoredAudio.playCalls).toBe(1);
    expect(second.result.current.preview.isPlaying).toBe(true);

    // Verify StrictMode double-mount cleanly re-creates audio and resumes
    const beforeStrictCount = FakeAudio.instances.length;
    const strict = renderHook(() => useGlobalTrackPreview(), { wrapper: StrictMode });
    const strictAudio = FakeAudio.instances[FakeAudio.instances.length - 1];
    expect(FakeAudio.instances.length).toBeGreaterThan(beforeStrictCount);
    expect(strictAudio.src).toBe(TRACK_A1_URL);
    expect(strictAudio.playCalls).toBe(1);
    expect(strict.result.current.preview.playingKey).toBe("A:A1:0");
  });

  it("restores paused track at saved timestamp without calling audio.play()", () => {
    const first = renderHook(() => useGlobalTrackPreview());

    act(() => {
      first.result.current.setQueue?.(QUEUE);
      first.result.current.setMeta(META_A1);
      first.result.current.preview.toggleTrack("A:A1:0", TRACK_A1_URL, "Opening Theme");
    });

    const firstAudio = FakeAudio.instances[0];
    act(() => {
      firstAudio.currentTime = 12.0;
      firstAudio.pause();
      firstAudio.emit("timeupdate");
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(readPersistedPlayback()?.wasPlaying).toBe(false);
    expect(readPersistedPlayback()?.currentTime).toBeCloseTo(12.0, 1);

    first.unmount();

    const beforeRemountCount = FakeAudio.instances.length;
    const second = renderHook(() => useGlobalTrackPreview());
    const restoredAudio = FakeAudio.instances[beforeRemountCount];

    expect(second.result.current.preview.playingKey).toBe("A:A1:0");
    expect(second.result.current.preview.isPlaying).toBe(false);
    expect(second.result.current.preview.isLoading).toBe(false);
    expect(second.result.current.preview.currentTime).toBeCloseTo(12.0, 1);
    expect(restoredAudio.currentTime).toBeCloseTo(12.0, 1);
    expect(restoredAudio.preload).toBe("metadata");
    expect(restoredAudio.playCalls).toBe(0);
  });

  it("falls back cleanly on NotAllowedError and resumes on first outside gesture without hijacking puck clicks", async () => {
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        key: "A:A1:0",
        url: TRACK_A1_URL,
        title: "Opening Theme",
        meta: META_A1,
        queue: QUEUE,
        currentTime: 14.5,
        duration: 30,
        wasPlaying: true,
        savedAt: Date.now(),
      }),
    );

    FakeAudio.blockNextPlay = true;
    const hook = renderHook(() => useGlobalTrackPreview());
    const audio = FakeAudio.instances[0];

    await act(async () => {
      await Promise.resolve();
    });

    expect(hook.result.current.preview.playingKey).toBe("A:A1:0");
    expect(hook.result.current.preview.errorKey).toBeNull();
    expect(hook.result.current.preview.isPlaying).toBe(false);
    expect(hook.result.current.preview.isLoading).toBe(false);
    expect(hook.result.current.preview.currentTime).toBeCloseTo(14.5, 1);
    expect(readPersistedPlayback()?.wasPlaying).toBe(true);
    expect(audio.playCalls).toBe(1);

    // Refreshing again while waiting for first gesture must keep wasPlaying: true
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(readPersistedPlayback()?.wasPlaying).toBe(true);
    expect(readPersistedPlayback()?.currentTime).toBeCloseTo(14.5, 1);

    // pointerdown alone (e.g. start of a scroll on mobile) must NOT call play() or disarm
    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(audio.playCalls).toBe(1);
    expect(hook.result.current.preview.isPlaying).toBe(false);
    expect(readPersistedPlayback()?.wasPlaying).toBe(true);

    // First outside click resumes playback
    act(() => {
      document.body.dispatchEvent(new Event("click", { bubbles: true }));
    });
    expect(audio.playCalls).toBe(2);
    expect(hook.result.current.preview.isPlaying).toBe(true);
    hook.unmount();

    // Verify click inside floating-vinyl-puck disarms without calling play() and persists wasPlaying: false
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        key: "A:A1:0",
        url: TRACK_A1_URL,
        title: "Opening Theme",
        meta: META_A1,
        queue: QUEUE,
        currentTime: 9.2,
        duration: 30,
        wasPlaying: true,
        savedAt: Date.now(),
      }),
    );

    FakeAudio.blockNextPlay = true;
    const hook2 = renderHook(() => useGlobalTrackPreview());
    const audio2 = FakeAudio.instances[FakeAudio.instances.length - 1];

    await act(async () => {
      await Promise.resolve();
    });
    expect(audio2.playCalls).toBe(1);

    const puck = document.createElement("div");
    puck.setAttribute("data-testid", "floating-vinyl-puck");
    const innerBtn = document.createElement("button");
    puck.appendChild(innerBtn);
    document.body.appendChild(puck);
    try {
      act(() => {
        innerBtn.dispatchEvent(new Event("click", { bubbles: true }));
      });
      expect(audio2.playCalls).toBe(1);
      expect(readPersistedPlayback()?.wasPlaying).toBe(false);
      // Listener was disarmed, so a subsequent body click also does not fire
      act(() => {
        document.body.dispatchEvent(new Event("click", { bubbles: true }));
      });
      expect(audio2.playCalls).toBe(1);
    } finally {
      puck.remove();
    }
    hook2.unmount();
  });

  it("keeps isLoading false when async loadstart, waiting, or suspend fire after NotAllowedError", async () => {
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        key: "A:A1:0",
        url: TRACK_A1_URL,
        title: "Opening Theme",
        meta: META_A1,
        queue: QUEUE,
        currentTime: 11.2,
        duration: 30,
        wasPlaying: true,
        savedAt: Date.now(),
      }),
    );

    FakeAudio.blockNextPlay = true;
    const hook = renderHook(() => useGlobalTrackPreview());
    const audio = FakeAudio.instances[0];

    await act(async () => {
      await Promise.resolve();
    });

    expect(hook.result.current.preview.isPlaying).toBe(false);
    expect(hook.result.current.preview.isLoading).toBe(false);
    expect(audio.paused).toBe(true);

    act(() => {
      audio.emit("loadstart");
      audio.emit("waiting");
      audio.emit("suspend");
    });

    expect(hook.result.current.preview.isPlaying).toBe(false);
    expect(hook.result.current.preview.isLoading).toBe(false);
    hook.unmount();
  });

  it("keeps isLoading false when async loadstart fires during a paused reload", () => {
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        key: "A:A1:0",
        url: TRACK_A1_URL,
        title: "Opening Theme",
        meta: META_A1,
        queue: QUEUE,
        currentTime: 7.5,
        duration: 30,
        wasPlaying: false,
        savedAt: Date.now(),
      }),
    );

    const hook = renderHook(() => useGlobalTrackPreview());
    const audio = FakeAudio.instances[0];

    expect(audio.playCalls).toBe(0);
    expect(audio.paused).toBe(true);
    expect(hook.result.current.preview.isLoading).toBe(false);

    act(() => {
      audio.emit("loadstart");
      audio.emit("waiting");
      audio.emit("suspend");
    });

    expect(hook.result.current.preview.isPlaying).toBe(false);
    expect(hook.result.current.preview.isLoading).toBe(false);
    hook.unmount();
  });

  it("disarms gesture resume without calling play() when clicking a [data-preview-btn] element", async () => {
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        key: "A:A1:0",
        url: TRACK_A1_URL,
        title: "Opening Theme",
        meta: META_A1,
        queue: QUEUE,
        currentTime: 8.4,
        duration: 30,
        wasPlaying: true,
        savedAt: Date.now(),
      }),
    );

    FakeAudio.blockNextPlay = true;
    const hook = renderHook(() => useGlobalTrackPreview());
    const audio = FakeAudio.instances[0];

    await act(async () => {
      await Promise.resolve();
    });
    expect(audio.playCalls).toBe(1);
    expect(readPersistedPlayback()?.wasPlaying).toBe(true);

    const previewBtn = document.createElement("button");
    previewBtn.setAttribute("data-preview-btn", "");
    document.body.appendChild(previewBtn);
    try {
      act(() => {
        previewBtn.dispatchEvent(new Event("click", { bubbles: true }));
      });
      expect(audio.playCalls).toBe(1);
      expect(readPersistedPlayback()?.wasPlaying).toBe(false);
      // Disarmed: subsequent outside click must not call play()
      act(() => {
        document.body.dispatchEvent(new Event("click", { bubbles: true }));
      });
      expect(audio.playCalls).toBe(1);
    } finally {
      previewBtn.remove();
    }
    hook.unmount();
  });

  it("clears persisted playback on explicit clear() and when the last track ends", () => {
    const first = renderHook(() => useGlobalTrackPreview());

    act(() => {
      first.result.current.setQueue?.([QUEUE[0]]);
      first.result.current.setMeta(META_A1);
      first.result.current.preview.toggleTrack("A:A1:0", TRACK_A1_URL, "Opening Theme");
    });

    expect(readPersistedPlayback()).not.toBeNull();

    act(() => {
      first.result.current.clear();
    });

    expect(window.sessionStorage.getItem(PLAYBACK_STORAGE_KEY)).toBeNull();
    first.unmount();

    const afterClear = renderHook(() => useGlobalTrackPreview());
    expect(afterClear.result.current.preview.playingKey).toBeNull();
    expect(afterClear.result.current.meta).toBeNull();

    // Start again and let the last track end naturally
    act(() => {
      afterClear.result.current.setQueue?.([QUEUE[0]]);
      afterClear.result.current.setMeta(META_A1);
      afterClear.result.current.preview.toggleTrack("A:A1:0", TRACK_A1_URL, "Opening Theme");
    });

    const audio = FakeAudio.instances[FakeAudio.instances.length - 1];
    expect(readPersistedPlayback()).not.toBeNull();

    act(() => {
      audio.emit("ended");
    });

    expect(window.sessionStorage.getItem(PLAYBACK_STORAGE_KEY)).toBeNull();
    afterClear.unmount();

    const afterEnded = renderHook(() => useGlobalTrackPreview());
    expect(afterEnded.result.current.preview.playingKey).toBeNull();
  });

  it("safely ignores and clears corrupt, insecure, invalid-meta, or expired snapshots", () => {
    // Corrupt JSON
    window.sessionStorage.setItem(PLAYBACK_STORAGE_KEY, "{not valid json");
    expect(readPersistedPlayback()).toBeNull();
    expect(window.sessionStorage.getItem(PLAYBACK_STORAGE_KEY)).toBeNull();

    // Expired (>2 hours)
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        key: "A:A1:0",
        url: TRACK_A1_URL,
        title: "Opening Theme",
        meta: META_A1,
        queue: QUEUE,
        currentTime: 5,
        duration: 30,
        wasPlaying: true,
        savedAt: Date.now() - 2 * 60 * 60 * 1000 - 1000,
      }),
    );
    expect(readPersistedPlayback()).toBeNull();
    expect(window.sessionStorage.getItem(PLAYBACK_STORAGE_KEY)).toBeNull();

    // Non-HTTPS url
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        key: "A:A1:0",
        url: "http://insecure.example/a1.m4a",
        title: "Opening Theme",
        meta: META_A1,
        queue: [],
        currentTime: 5,
        duration: 30,
        wasPlaying: true,
        savedAt: Date.now(),
      }),
    );
    expect(readPersistedPlayback()).toBeNull();
    expect(window.sessionStorage.getItem(PLAYBACK_STORAGE_KEY)).toBeNull();

    // Sanitizes invalid queue entries while preserving valid snapshot
    window.sessionStorage.setItem(
      PLAYBACK_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        key: "A:A1:0",
        url: TRACK_A1_URL,
        title: "Opening Theme",
        meta: META_A1,
        queue: [
          QUEUE[0],
          { key: "bad", url: "http://evil.example/x.m4a", title: "Bad", meta: META_A2 },
          { key: "bad-meta", url: TRACK_A2_URL, title: "Bad Meta", meta: { releaseId: "nope" } },
        ],
        currentTime: 6,
        duration: 30,
        wasPlaying: false,
        savedAt: Date.now(),
      }),
    );
    const sanitized = readPersistedPlayback();
    expect(sanitized).not.toBeNull();
    expect(sanitized?.queue).toHaveLength(1);
    expect(sanitized?.queue[0].key).toBe("A:A1:0");

    // Corrupt snapshot must not throw when mounting hook
    window.sessionStorage.setItem(PLAYBACK_STORAGE_KEY, "null");
    const hook = renderHook(() => useGlobalTrackPreview());
    expect(hook.result.current.preview.playingKey).toBeNull();
    expect(window.sessionStorage.getItem(PLAYBACK_STORAGE_KEY)).toBeNull();
  });
});
