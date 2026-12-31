import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingVinylPuck } from "../components/FloatingVinylPuck";
import {
  clearPersistedPlayback,
  formatPreviewTime,
  type NowPlayingMeta,
  PREVIEW_VOLUME_STORAGE_KEY,
  readSavedPreviewVolume,
  type TrackPreviewState,
  useGlobalTrackPreview,
  usePreviewPlaybackTime,
  usePreviewVolume,
  VOLUME_PERSIST_DEBOUNCE_MS,
} from "../lib/useTrackPreviewAudio";
import type { VinylDiscSpec } from "../lib/vinylPressing";

class FakeAudio {
  static instances: FakeAudio[] = [];

  src = "";
  preload = "";
  paused = true;
  currentTime = 0;
  duration = 30;
  volume = 1;
  readyState = 4;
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

const SAMPLE_META: NowPlayingMeta = {
  releaseId: 42,
  releaseTitle: "Time Store LP",
  discIdx: 0,
  discCount: 1,
  disc: SAMPLE_DISC,
  face: "front",
  sideLabel: "A",
  position: "A1",
  title: "First Groove",
  coverSrc: null,
  accentColor: "#1d3557",
};

function TimeSubscriber({
  preview,
  onRender,
}: {
  preview: TrackPreviewState;
  onRender: () => void;
}) {
  onRender();
  const { currentTime, duration, progress } = usePreviewPlaybackTime(preview);
  return (
    <div data-testid="time-leaf">
      {formatPreviewTime(currentTime)}/{formatPreviewTime(duration)}:{progress.toFixed(2)}
    </div>
  );
}

function VolumeSubscriber({
  preview,
  onRender,
}: {
  preview: TrackPreviewState;
  onRender: () => void;
}) {
  onRender();
  const { volume, muted } = usePreviewVolume(preview);
  return (
    <div data-testid="volume-leaf">
      {Math.round(volume * 100)}%:{String(muted)}
    </div>
  );
}

describe("Track preview ref-backed time store", () => {
  const originalAudio = globalThis.Audio;

  beforeEach(() => {
    FakeAudio.instances = [];
    vi.stubGlobal("Audio", FakeAudio);
    clearPersistedPlayback();
  });

  afterEach(() => {
    vi.stubGlobal("Audio", originalAudio);
    vi.restoreAllMocks();
    clearPersistedPlayback();
  });

  it("updates usePreviewPlaybackTime subscribers on timeupdate with 0 parent re-renders and throttled sessionStorage writes", () => {
    let parentRenders = 0;
    let leafRenders = 0;
    let latestController: ReturnType<typeof useGlobalTrackPreview> | null = null;
    let nowValue = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => nowValue);

    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    function Harness() {
      parentRenders += 1;
      const controller = useGlobalTrackPreview();
      latestController = controller;
      return (
        <TimeSubscriber
          preview={controller.preview}
          onRender={() => {
            leafRenders += 1;
          }}
        />
      );
    }

    render(<Harness />);

    act(() => {
      latestController!.setMeta(SAMPLE_META);
      latestController!.preview.toggleTrack(
        "A:A1:0",
        "https://audio-ssl.itunes.apple.com/preview/a1.m4a",
        "First Groove",
      );
    });

    const audio = FakeAudio.instances[0];
    expect(audio).toBeDefined();

    const parentAfterPlay = parentRenders;
    const leafAfterPlay = leafRenders;
    setItemSpy.mockClear();

    // Fire 5 rapid timeupdate ticks across 500ms (all inside the 750ms throttle window after the first tick)
    act(() => {
      audio.duration = 30;
      audio.currentTime = 2;
      audio.emit("timeupdate");
      nowValue = 1100;
      audio.currentTime = 4;
      audio.emit("timeupdate");
      nowValue = 1250;
      audio.currentTime = 6;
      audio.emit("timeupdate");
      nowValue = 1400;
      audio.currentTime = 8;
      audio.emit("timeupdate");
      nowValue = 1500;
      audio.currentTime = 10;
      audio.emit("timeupdate");
    });

    expect(parentRenders).toBe(parentAfterPlay);
    expect(leafRenders).toBeGreaterThan(leafAfterPlay);
    expect(screen.getByTestId("time-leaf")).toHaveTextContent("0:10/0:30:0.33");
    expect(latestController!.preview.currentTime).toBe(10);
    expect(latestController!.preview.duration).toBe(30);
    expect(latestController!.preview.progress).toBeCloseTo(10 / 30, 4);
    // Only the first tick in the throttle window persists (not all 5)
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // Crossing the 750ms throttle window triggers one more write
    act(() => {
      nowValue = 1800;
      audio.currentTime = 15;
      audio.emit("timeupdate");
    });
    expect(parentRenders).toBe(parentAfterPlay);
    expect(setItemSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("time-leaf")).toHaveTextContent("0:15/0:30:0.50");

    // durationchange and seeked notify leaf without parent re-renders
    act(() => {
      audio.duration = 60;
      audio.emit("durationchange");
    });
    expect(parentRenders).toBe(parentAfterPlay);
    expect(screen.getByTestId("time-leaf")).toHaveTextContent("0:15/1:00:0.25");

    act(() => {
      audio.currentTime = 30;
      audio.emit("seeked");
    });
    expect(parentRenders).toBe(parentAfterPlay);
    expect(screen.getByTestId("time-leaf")).toHaveTextContent("0:30/1:00:0.50");
  });

  it("supports plain mock TrackPreviewState objects without subscribeTime without looping", () => {
    const plainMock: TrackPreviewState = {
      playingKey: "A:A1:0",
      playingTitle: "Mock",
      isPlaying: true,
      isLoading: false,
      currentTime: 12,
      duration: 30,
      progress: 0.4,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    let renders = 0;
    const { rerender } = render(
      <TimeSubscriber preview={plainMock} onRender={() => (renders += 1)} />,
    );
    expect(screen.getByTestId("time-leaf")).toHaveTextContent("0:12/0:30:0.40");
    expect(renders).toBe(1);

    rerender(
      <TimeSubscriber
        preview={{ ...plainMock, currentTime: 18, progress: 0.6 }}
        onRender={() => (renders += 1)}
      />,
    );
    expect(screen.getByTestId("time-leaf")).toHaveTextContent("0:18/0:30:0.60");
    expect(renders).toBe(2);
  });

  it("updates usePreviewVolume subscribers and FloatingVinylPuck with 0 parent re-renders and debounced localStorage writes", () => {
    vi.useFakeTimers();
    window.localStorage.clear();

    let parentRenders = 0;
    let volumeLeafRenders = 0;
    let latestController: ReturnType<typeof useGlobalTrackPreview> | null = null;
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    function Harness() {
      parentRenders += 1;
      const controller = useGlobalTrackPreview();
      latestController = controller;
      return (
        <>
          <VolumeSubscriber
            preview={controller.preview}
            onRender={() => {
              volumeLeafRenders += 1;
            }}
          />
          <FloatingVinylPuck
            open={Boolean(controller.meta)}
            meta={controller.meta}
            preview={controller.preview}
          />
        </>
      );
    }

    const { unmount } = render(<Harness />);

    act(() => {
      latestController!.setMeta(SAMPLE_META);
      latestController!.preview.toggleTrack(
        "A:A1:0",
        "https://audio-ssl.itunes.apple.com/preview/a1.m4a",
        "First Groove",
      );
    });

    // Expand puck so the volume controls are live
    fireEvent.click(screen.getByTestId("floating-puck-toggle-btn"));

    const parentAfterPlay = parentRenders;
    const leafAfterPlay = volumeLeafRenders;
    setItemSpy.mockClear();

    // Simulate a 5-step volume slider scrub: 0 parent re-renders, 0 immediate localStorage writes
    const slider = screen.getByTestId("floating-puck-volume-slider");
    act(() => {
      fireEvent.change(slider, { target: { value: "80" } });
      fireEvent.change(slider, { target: { value: "65" } });
      fireEvent.change(slider, { target: { value: "50" } });
      fireEvent.change(slider, { target: { value: "40" } });
      fireEvent.change(slider, { target: { value: "35" } });
    });

    expect(parentRenders).toBe(parentAfterPlay);
    expect(volumeLeafRenders).toBeGreaterThan(leafAfterPlay);
    expect(screen.getByTestId("volume-leaf")).toHaveTextContent("35%:false");
    expect(screen.getByTestId("floating-puck-volume-pct")).toHaveTextContent("35%");
    expect(latestController!.preview.volume).toBeCloseTo(0.35, 4);
    expect(latestController!.preview.muted).toBe(false);
    // Debounced: no synchronous localStorage write for preview volume yet
    expect(
      setItemSpy.mock.calls.filter(([k]) => k === PREVIEW_VOLUME_STORAGE_KEY),
    ).toHaveLength(0);

    // After debounce window elapses, exactly 1 persisted write lands with the final value
    act(() => {
      vi.advanceTimersByTime(VOLUME_PERSIST_DEBOUNCE_MS);
    });
    expect(
      setItemSpy.mock.calls.filter(([k]) => k === PREVIEW_VOLUME_STORAGE_KEY),
    ).toHaveLength(1);
    expect(readSavedPreviewVolume()).toEqual({ volume: 0.35, muted: false });

    // Explicit mute toggle still causes 0 parent re-renders and flushes immediately
    setItemSpy.mockClear();
    act(() => {
      latestController!.preview.toggleMute?.();
    });
    expect(parentRenders).toBe(parentAfterPlay);
    expect(screen.getByTestId("volume-leaf")).toHaveTextContent("35%:true");
    expect(screen.getByTestId("floating-puck-volume-pct")).toHaveTextContent("0%");
    expect(
      setItemSpy.mock.calls.filter(([k]) => k === PREVIEW_VOLUME_STORAGE_KEY),
    ).toHaveLength(1);
    expect(readSavedPreviewVolume()).toEqual({ volume: 0.35, muted: true });

    // Unmute, drag again, and verify pagehide flushes immediately without waiting for timer
    act(() => {
      latestController!.preview.toggleMute?.();
    });
    setItemSpy.mockClear();
    act(() => {
      fireEvent.change(slider, { target: { value: "72" } });
    });
    expect(parentRenders).toBe(parentAfterPlay);
    expect(
      setItemSpy.mock.calls.filter(([k]) => k === PREVIEW_VOLUME_STORAGE_KEY),
    ).toHaveLength(0);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(
      setItemSpy.mock.calls.filter(([k]) => k === PREVIEW_VOLUME_STORAGE_KEY),
    ).toHaveLength(1);
    expect(readSavedPreviewVolume()).toEqual({ volume: 0.72, muted: false });

    unmount();
    vi.useRealTimers();
    window.localStorage.clear();
  });

  it("supports plain mock TrackPreviewState objects without subscribeVolume without looping", () => {
    const plainMock: TrackPreviewState = {
      playingKey: "A:A1:0",
      playingTitle: "Mock",
      isPlaying: true,
      isLoading: false,
      currentTime: 0,
      duration: 30,
      progress: 0,
      volume: 0.6,
      muted: false,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    let renders = 0;
    const { rerender } = render(
      <VolumeSubscriber preview={plainMock} onRender={() => (renders += 1)} />,
    );
    expect(screen.getByTestId("volume-leaf")).toHaveTextContent("60%:false");
    expect(renders).toBe(1);

    rerender(
      <VolumeSubscriber
        preview={{ ...plainMock, volume: 0.25, muted: true }}
        onRender={() => (renders += 1)}
      />,
    );
    expect(screen.getByTestId("volume-leaf")).toHaveTextContent("25%:true");
    expect(renders).toBe(2);
  });
});
