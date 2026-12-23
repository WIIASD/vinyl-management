import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TracklistView } from "../components/TracklistView";
import { formatPreviewTime, useTrackPreviewAudio } from "../lib/useTrackPreviewAudio";
import type { TrackItem } from "../types";

class FakeAudio {
  static instances: FakeAudio[] = [];
  src = "";
  preload = "";
  paused = true;
  currentTime = 0;
  duration = 30;
  volume = 1;
  volumeAtPlayStart: number | null = null;
  listeners: Record<string, Array<() => void>> = {};

  constructor() {
    FakeAudio.instances.push(this);
  }

  addEventListener(event: string, cb: () => void) {
    (this.listeners[event] ??= []).push(cb);
  }

  emit(event: string) {
    for (const cb of this.listeners[event] ?? []) cb();
  }

  play() {
    this.volumeAtPlayStart = this.volume;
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

class FakeRafController {
  now = 1000;
  nextId = 1;
  callbacks = new Map<number, FrameRequestCallback>();

  install() {
    vi.spyOn(performance, "now").mockImplementation(() => this.now);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = this.nextId++;
      this.callbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      this.callbacks.delete(id);
    });
  }

  advance(ms: number, stepMs = 60) {
    const target = this.now + ms;
    while (this.now < target && this.callbacks.size > 0) {
      this.now = Math.min(target, this.now + stepMs);
      const pending = Array.from(this.callbacks.entries());
      this.callbacks.clear();
      for (const [, cb] of pending) cb(this.now);
    }
  }
}

function Harness({
  releaseKey,
  tracks,
}: {
  releaseKey: number;
  tracks: TrackItem[];
}) {
  const preview = useTrackPreviewAudio(releaseKey, false);
  return <TracklistView mode="flat" tracklist={tracks} preview={preview} />;
}

const SAMPLE_TRACKS: TrackItem[] = [
  {
    position: "A1",
    title: "Main Theme",
    duration: "2:10",
    type: "track",
    preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/a1.m4a",
  },
  {
    position: "A2",
    title: "Shrine Trial",
    duration: "3:12",
    type: "track",
    preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/a2.m4a",
  },
  {
    position: "A3",
    title: "No Preview Cut",
    duration: "1:45",
    type: "track",
  },
];

describe("TrackPreview", () => {
  afterEach(() => {
    FakeAudio.instances = [];
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("formats preview time cleanly", () => {
    expect(formatPreviewTime(0)).toBe("0:00");
    expect(formatPreviewTime(12.9)).toBe("0:12");
    expect(formatPreviewTime(30)).toBe("0:30");
  });

  it("fades in on start, crossfades on switch, fades out on pause/release change, and tapers tail", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();
    const { rerender, container } = render(
      <Harness releaseKey={1} tracks={SAMPLE_TRACKS} />,
    );

    // Track without preview_url renders no play button
    expect(screen.queryByRole("button", { name: /No Preview Cut/i })).not.toBeInTheDocument();

    // Play A1 -> starts silent (0) and ramps up smoothly to 1
    await user.click(screen.getByRole("button", { name: "Preview Main Theme" }));
    expect(FakeAudio.instances).toHaveLength(1);
    const audio1 = FakeAudio.instances[0];
    expect(audio1.src).toContain("/a1.m4a");
    expect(audio1.volumeAtPlayStart).toBe(0);
    expect(audio1.volume).toBe(0);
    expect(screen.getByRole("button", { name: "Pause Main Theme" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(container.querySelector("[data-preview-progress]")).not.toBeNull();

    act(() => raf.advance(200, 100));
    expect(audio1.volume).toBeGreaterThan(0);
    expect(audio1.volume).toBeLessThan(1);

    act(() => raf.advance(300, 100));
    expect(audio1.volume).toBeCloseTo(1, 3);

    // Advance timeupdate normally
    act(() => {
      audio1.currentTime = 12;
      audio1.emit("timeupdate");
    });
    expect(screen.getByText("0:12 / 0:30")).toBeInTheDocument();
    expect(audio1.volume).toBeCloseTo(1, 3);

    // Near natural 30s end -> tapers volume downward smoothly
    act(() => {
      audio1.currentTime = 29.4;
      audio1.emit("timeupdate");
    });
    expect(audio1.volume).toBeLessThan(0.6);
    expect(audio1.volume).toBeGreaterThan(0);

    // Restore volume to test switch crossfade
    act(() => {
      audio1.volume = 1;
    });

    // Switch to A2 -> detaches A1 to fade out while A2 starts synchronously at volume 0
    await user.click(screen.getByRole("button", { name: "Preview Shrine Trial" }));
    expect(FakeAudio.instances).toHaveLength(2);
    const audio2 = FakeAudio.instances[1];
    expect(audio2.src).toContain("/a2.m4a");
    expect(audio2.volumeAtPlayStart).toBe(0);
    expect(audio1.paused).toBe(false);
    expect(screen.getByRole("button", { name: "Pause Shrine Trial" })).toBeInTheDocument();

    act(() => raf.advance(120, 60));
    expect(audio1.volume).toBeLessThan(1);
    expect(audio1.volume).toBeGreaterThan(0);
    expect(audio2.volume).toBeGreaterThan(0);

    act(() => raf.advance(360, 60));
    expect(audio1.paused).toBe(true);
    expect(audio1.src).toBe("");
    expect(audio2.volume).toBeCloseTo(1, 3);

    // Pause A2 -> button flips immediately, fades volume to 0 before calling pause()
    await user.click(screen.getByRole("button", { name: "Pause Shrine Trial" }));
    expect(screen.getByRole("button", { name: "Preview Shrine Trial" })).toBeInTheDocument();
    expect(audio2.paused).toBe(false);

    act(() => raf.advance(120, 60));
    expect(audio2.volume).toBeLessThan(1);
    expect(audio2.volume).toBeGreaterThan(0);

    act(() => raf.advance(200, 60));
    expect(audio2.paused).toBe(true);
    expect(audio2.volume).toBeCloseTo(0, 3);

    // Resume A2 and test rapid pause-then-resume cancellation during fade-out
    await user.click(screen.getByRole("button", { name: "Preview Shrine Trial" }));
    act(() => raf.advance(450, 90));
    expect(audio2.volume).toBeCloseTo(1, 3);

    await user.click(screen.getByRole("button", { name: "Pause Shrine Trial" }));
    act(() => raf.advance(100, 50));
    expect(audio2.paused).toBe(false);
    expect(audio2.volume).toBeLessThan(1);

    // Resume mid-fade cancels pause and ramps back up to 1
    await user.click(screen.getByRole("button", { name: "Preview Shrine Trial" }));
    expect(screen.getByRole("button", { name: "Pause Shrine Trial" })).toBeInTheDocument();
    act(() => raf.advance(360, 60));
    expect(audio2.paused).toBe(false);
    expect(audio2.volume).toBeCloseTo(1, 3);

    // Switch release -> fades out and cleans up src
    rerender(<Harness releaseKey={2} tracks={SAMPLE_TRACKS} />);
    expect(container.querySelector("[data-preview-progress]")).toBeNull();
    act(() => raf.advance(260, 65));
    expect(audio2.paused).toBe(true);
    expect(audio2.src).toBe("");
  });
});
