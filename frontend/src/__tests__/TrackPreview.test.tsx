import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTrackPreviewKey, TracklistView } from "../components/TracklistView";
import { FloatingVinylPuck } from "../components/FloatingVinylPuck";
import { NowPlayingBar, NowPlayingSlot } from "../components/NowPlayingBar";
import {
  AUTO_ADVANCE_GAP_MS,
  buildAlbumPreviewQueue,
  formatPreviewTime,
  isExtendedPreviewUrl,
  type TrackPreviewState,
  useTrackPreviewAudio,
} from "../lib/useTrackPreviewAudio";
import { partitionTracksByDisc, type VinylDiscSpec } from "../lib/vinylPressing";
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

  removeEventListener(event: string, cb: () => void) {
    const list = this.listeners[event];
    if (!list) return;
    this.listeners[event] = list.filter((fn) => fn !== cb);
  }

  emit(event: string) {
    if (event === "ended") this.paused = true;
    for (const cb of [...(this.listeners[event] ?? [])]) cb();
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
  isClosing = false,
  showMatchMeta = false,
  onTrackPlay,
}: {
  releaseKey: number;
  tracks: TrackItem[];
  isClosing?: boolean;
  showMatchMeta?: boolean;
  onTrackPlay?: (track: TrackItem, key: string) => void;
}) {
  const preview = useTrackPreviewAudio(releaseKey, isClosing);
  return (
    <TracklistView
      mode="flat"
      tracklist={tracks}
      preview={preview}
      showMatchMeta={showMatchMeta}
      onTrackPlay={onTrackPlay}
    />
  );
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("formats preview time cleanly", () => {
    expect(formatPreviewTime(0)).toBe("0:00");
    expect(formatPreviewTime(12.9)).toBe("0:12");
    expect(formatPreviewTime(30)).toBe("0:30");
    expect(formatPreviewTime(90)).toBe("1:30");
  });

  it("detects extended 90s .ep.m4a preview URLs and initializes duration to 90s", async () => {
    expect(
      isExtendedPreviewUrl("https://audio-ssl.itunes.apple.com/itunes-assets/clip.ep.m4a"),
    ).toBe(true);
    expect(
      isExtendedPreviewUrl("https://audio-ssl.itunes.apple.com/itunes-assets/clip.ep.m4a?t=1"),
    ).toBe(true);
    expect(
      isExtendedPreviewUrl("https://audio-ssl.itunes.apple.com/itunes-assets/clip.p.m4a"),
    ).toBe(false);
    expect(isExtendedPreviewUrl("http://audio-ssl.itunes.apple.com/clip.ep.m4a")).toBe(false);
    expect(isExtendedPreviewUrl(null)).toBe(false);

    vi.stubGlobal("Audio", FakeAudio);
    const user = userEvent.setup();
    const extTracks: TrackItem[] = [
      {
        position: "A1",
        title: "Extended Cut",
        duration: "3:40",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/ext.ep.m4a",
      },
      {
        position: "A2",
        title: "Standard Cut",
        duration: "2:55",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/std.p.m4a",
      },
    ];
    render(<Harness releaseKey={99} tracks={extTracks} />);

    await user.click(screen.getByRole("button", { name: "Preview Extended Cut" }));
    expect(screen.getByText("0:00 / 1:30")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Preview Standard Cut" }));
    expect(screen.getByText("0:00 / 0:30")).toBeInTheDocument();
  });

  it("fades in on start, crossfades on switch, fades out on pause/release change, and tapers tail", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();
    const { rerender, container } = render(
      <Harness releaseKey={1} tracks={SAMPLE_TRACKS} />,
    );

    // Track without preview_url renders a muted aria-disabled button (not native disabled)
    const unavailableBtn = screen.getByRole("button", {
      name: "No Preview Cut — preview not available",
    });
    expect(unavailableBtn).toHaveAttribute("aria-disabled", "true");
    expect(unavailableBtn).toHaveAttribute("data-preview-unavailable", "true");
    expect(unavailableBtn).not.toBeDisabled();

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
    act(() => raf.advance(360, 60));
    expect(audio2.paused).toBe(true);
    expect(audio2.src).toBe("");
  });

  it("shows zero-blur unavailable callout without creating Audio and dismisses cleanly", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const user = userEvent.setup();
    render(<Harness releaseKey={10} tracks={SAMPLE_TRACKS} />);

    const unavailableBtn = screen.getByRole("button", {
      name: "No Preview Cut — preview not available",
    });
    expect(unavailableBtn).toHaveAttribute("aria-disabled", "true");
    expect(unavailableBtn).not.toBeDisabled();

    // First click opens callout and never constructs Audio
    await user.click(unavailableBtn);
    expect(FakeAudio.instances).toHaveLength(0);
    const tip = screen.getByRole("status");
    expect(tip).toHaveAttribute("data-preview-unavailable-tip");
    expect(tip).toHaveTextContent("Preview not available");

    // Second click on same button toggles it off
    await user.click(unavailableBtn);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    // Escape dismisses
    await user.click(unavailableBtn);
    expect(screen.getByRole("status")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    // Outside click dismisses
    await user.click(unavailableBtn);
    expect(screen.getByRole("status")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    // Starting playback on a playable track dismisses
    await user.click(unavailableBtn);
    expect(screen.getByRole("status")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Preview Main Theme" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(FakeAudio.instances).toHaveLength(1);

    // Timeout (~2800ms) auto-dismisses
    vi.useFakeTimers();
    fireEvent.click(unavailableBtn);
    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(2799);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows matched_artist in showMatchMeta even when matched title matches track title", () => {
    const tracks: TrackItem[] = [
      {
        position: "A1",
        title: "Same Title",
        duration: "3:05",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/same.m4a",
        matched_title: "same title",
        matched_artist: "Artist One",
        match_score: 1,
      },
      {
        position: "A2",
        title: "Original Cut",
        duration: "2:40",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/diff.m4a",
        matched_title: "Remastered Cut",
        matched_artist: "Artist Two",
        match_score: 0.92,
      },
    ];

    render(<Harness releaseKey={20} tracks={tracks} showMatchMeta />);
    expect(screen.getByText("by Artist One")).toBeInTheDocument();
    expect(screen.queryByText(/→ same title/i)).not.toBeInTheDocument();
    expect(screen.getByText("→ Remastered Cut")).toBeInTheDocument();
    expect(screen.getByText("by Artist Two")).toBeInTheDocument();
    expect(screen.getByText("AI")).toBeInTheDocument();
  });

  it("fades out smoothly on unmount mid-playback before pausing and clearing src", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();
    const { unmount } = render(<Harness releaseKey={30} tracks={SAMPLE_TRACKS} />);

    await user.click(screen.getByRole("button", { name: "Preview Main Theme" }));
    const audio = FakeAudio.instances[0];
    act(() => raf.advance(480, 120));
    expect(audio.volume).toBeCloseTo(1, 3);
    expect(audio.paused).toBe(false);

    unmount();
    expect(audio.paused).toBe(false);
    expect(audio.src).toContain("/a1.m4a");

    act(() => raf.advance(160, 80));
    expect(audio.paused).toBe(false);
    expect(audio.volume).toBeGreaterThan(0);
    expect(audio.volume).toBeLessThan(1);

    act(() => raf.advance(200, 100));
    expect(audio.volume).toBeCloseTo(0, 3);
    expect(audio.paused).toBe(true);
    expect(audio.src).toBe("");
  });

  it("does not abort an active fade-out when isClosing=true is immediately followed by unmount", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();
    const { rerender, unmount } = render(
      <Harness releaseKey={31} tracks={SAMPLE_TRACKS} isClosing={false} />,
    );

    await user.click(screen.getByRole("button", { name: "Preview Main Theme" }));
    const audio = FakeAudio.instances[0];
    act(() => raf.advance(480, 120));
    expect(audio.volume).toBeCloseTo(1, 3);

    rerender(<Harness releaseKey={31} tracks={SAMPLE_TRACKS} isClosing />);
    unmount();

    expect(audio.paused).toBe(false);
    expect(audio.src).toContain("/a1.m4a");

    act(() => raf.advance(160, 80));
    expect(audio.paused).toBe(false);
    expect(audio.volume).toBeGreaterThan(0);
    expect(audio.volume).toBeLessThan(1);

    act(() => raf.advance(200, 100));
    expect(audio.volume).toBeCloseTo(0, 3);
    expect(audio.paused).toBe(true);
    expect(audio.src).toBe("");
  });

  it("invokes onTrackPlay only when starting or switching playback, not when pausing", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();
    const onTrackPlay = vi.fn();
    render(<Harness releaseKey={40} tracks={SAMPLE_TRACKS} onTrackPlay={onTrackPlay} />);

    // Unavailable track never calls onTrackPlay
    await user.click(screen.getByRole("button", { name: "No Preview Cut — preview not available" }));
    expect(onTrackPlay).not.toHaveBeenCalled();

    // Starting A1 calls onTrackPlay once
    await user.click(screen.getByRole("button", { name: "Preview Main Theme" }));
    expect(onTrackPlay).toHaveBeenCalledTimes(1);
    expect(onTrackPlay).toHaveBeenLastCalledWith(SAMPLE_TRACKS[0], "flat:A1:Main Theme:0");

    // Pausing A1 does NOT call onTrackPlay
    await user.click(screen.getByRole("button", { name: "Pause Main Theme" }));
    expect(onTrackPlay).toHaveBeenCalledTimes(1);

    // Resuming A1 calls onTrackPlay
    await user.click(screen.getByRole("button", { name: "Preview Main Theme" }));
    expect(onTrackPlay).toHaveBeenCalledTimes(2);
    expect(onTrackPlay).toHaveBeenLastCalledWith(SAMPLE_TRACKS[0], "flat:A1:Main Theme:0");

    // Switching straight from playing A1 to A2 calls onTrackPlay for A2
    await user.click(screen.getByRole("button", { name: "Preview Shrine Trial" }));
    expect(onTrackPlay).toHaveBeenCalledTimes(3);
    expect(onTrackPlay).toHaveBeenLastCalledWith(SAMPLE_TRACKS[1], "flat:A2:Shrine Trial:1");

    // Pausing A2 does NOT call onTrackPlay
    await user.click(screen.getByRole("button", { name: "Pause Shrine Trial" }));
    expect(onTrackPlay).toHaveBeenCalledTimes(3);
  });

  it("toggles active track via toggleCurrent() with fade-out pause and fade-in resume", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();

    function ToggleCurrentHarness() {
      const preview = useTrackPreviewAudio(55, false);
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              preview.toggleTrack("k1", SAMPLE_TRACKS[0].preview_url!, SAMPLE_TRACKS[0].title)
            }
          >
            Start A1
          </button>
          <button type="button" onClick={() => preview.toggleCurrent()}>
            Toggle Current
          </button>
          <span data-testid="state">{preview.isPlaying ? "playing" : "paused"}</span>
        </div>
      );
    }

    render(<ToggleCurrentHarness />);
    await user.click(screen.getByRole("button", { name: "Start A1" }));
    const audio = FakeAudio.instances[0];
    act(() => raf.advance(480, 120));
    expect(audio.paused).toBe(false);
    expect(audio.volume).toBeCloseTo(1, 3);
    expect(screen.getByTestId("state")).toHaveTextContent("playing");

    // Pause via toggleCurrent -> fades out before pausing
    await user.click(screen.getByRole("button", { name: "Toggle Current" }));
    expect(screen.getByTestId("state")).toHaveTextContent("paused");
    expect(audio.paused).toBe(false);
    act(() => raf.advance(320, 80));
    expect(audio.paused).toBe(true);
    expect(audio.volume).toBeCloseTo(0, 3);

    // Resume via toggleCurrent -> fades back in
    await user.click(screen.getByRole("button", { name: "Toggle Current" }));
    expect(screen.getByTestId("state")).toHaveTextContent("playing");
    expect(audio.paused).toBe(false);
    act(() => raf.advance(480, 120));
    expect(audio.volume).toBeCloseTo(1, 3);
  });

  it("renders NowPlayingBar metadata, spin state, progress, and keeps focus and toggle buttons independent", async () => {
    const user = userEvent.setup();
    const onFocusPlayingDisc = vi.fn();
    const toggleCurrent = vi.fn();
    const disc: VinylDiscSpec = {
      label: "Ruby Red",
      base: "#8a1f24",
      secondary: "#541115",
      labelColor: "#15120f",
      finish: "solid",
    };

    const makePreview = (overrides: Partial<TrackPreviewState>): TrackPreviewState => ({
      playingKey: "sides:A1:Dawn:0",
      playingTitle: "Dawn",
      isPlaying: true,
      isLoading: false,
      progress: 0.4,
      currentTime: 12,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent,
      stop: vi.fn(),
      ...overrides,
    });

    const { rerender, container } = render(
      <NowPlayingBar
        releaseId={77}
        discIdx={0}
        disc={disc}
        sideLabel="Side A"
        coverSrc={null}
        preview={makePreview({ isPlaying: true })}
        trackTitle="Dawn"
        trackPosition="A1"
        onFocusPlayingDisc={onFocusPlayingDisc}
        variant="stage"
      />,
    );

    const bar = screen.getByTestId("now-playing-bar-stage");
    expect(bar).toHaveAttribute("data-now-playing-disc", "0");
    expect(bar).toHaveAttribute("data-now-playing-state", "playing");
    expect(bar).toHaveTextContent("Playing · LP 1 · Side A");
    expect(bar).toHaveTextContent("A1 · Dawn");
    expect(bar).toHaveTextContent("0:12 / 0:30");

    const miniSpin = container.querySelector<HTMLElement>(".now-playing-mini-spin")!;
    expect(miniSpin).toHaveAttribute("data-spin-state", "running");
    const dot = container.querySelector<HTMLElement>(".now-playing-dot")!;
    expect(dot).toHaveAttribute("data-playing", "true");
    const progressEl = container.querySelector<HTMLElement>('span[style*="scaleX"]')!;
    expect(progressEl.style.transform).toBe("scaleX(0.4000)");

    // Transport button calls toggleCurrent without calling onFocusPlayingDisc
    const toggleBtn = screen.getByTestId("now-playing-toggle-btn");
    expect(toggleBtn).toHaveAttribute("aria-label", "Pause Dawn");
    expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
    await user.click(toggleBtn);
    expect(toggleCurrent).toHaveBeenCalledTimes(1);
    expect(onFocusPlayingDisc).not.toHaveBeenCalled();

    // Focus button calls onFocusPlayingDisc without calling toggleCurrent
    const focusBtn = screen.getByTestId("now-playing-focus-btn");
    expect(focusBtn).toHaveAttribute("aria-label", "Focus playing disc LP 1: Dawn");
    await user.click(focusBtn);
    expect(onFocusPlayingDisc).toHaveBeenCalledTimes(1);
    expect(toggleCurrent).toHaveBeenCalledTimes(1);

    // Paused state updates label, spin-state, dot, and button aria-label
    rerender(
      <NowPlayingBar
        releaseId={77}
        discIdx={0}
        disc={disc}
        sideLabel="Side A"
        coverSrc={null}
        preview={makePreview({ isPlaying: false, progress: 0.5, currentTime: 15 })}
        trackTitle="Dawn"
        trackPosition="A1"
        onFocusPlayingDisc={onFocusPlayingDisc}
        variant="sheet"
      />,
    );
    const sheetBar = screen.getByTestId("now-playing-bar-sheet");
    expect(sheetBar).toHaveAttribute("data-now-playing-state", "paused");
    expect(sheetBar).toHaveTextContent("Paused · LP 1 · Side A");
    expect(sheetBar).toHaveTextContent("0:15 / 0:30");
    expect(container.querySelector(".now-playing-mini-spin")).toHaveAttribute(
      "data-spin-state",
      "paused",
    );
    expect(container.querySelector(".now-playing-dot")).toHaveAttribute("data-playing", "false");
    expect(screen.getByTestId("now-playing-toggle-btn")).toHaveAttribute(
      "aria-label",
      "Resume Dawn",
    );
    expect(screen.getByTestId("now-playing-toggle-btn")).toHaveAttribute("aria-pressed", "false");
  });

  it("supports same-album NowPlayingBar dismiss and NowPlayingSlot pop-in/squeeze-out/skipExit", async () => {
    const user = userEvent.setup();
    const onFocus = vi.fn();
    const onDismiss = vi.fn();
    const disc: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#15120f",
      finish: "translucent",
    };
    const preview: TrackPreviewState = {
      playingKey: "301:Side A:Lumiere:0",
      playingTitle: "Lumiere",
      isPlaying: true,
      isLoading: false,
      progress: 0.25,
      currentTime: 7,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const sheetBarProps = {
      releaseId: 301,
      discIdx: 0,
      disc,
      sideLabel: "Side A",
      coverSrc: null,
      preview,
      trackTitle: "Lumiere",
      trackPosition: "A1",
      onFocusPlayingDisc: onFocus,
      onDismiss,
      variant: "sheet" as const,
    };

    const { rerender } = render(<NowPlayingBar {...sheetBarProps} />);

    const bar = screen.getByTestId("now-playing-bar-sheet");
    expect(bar).toHaveAttribute("data-now-playing-release", "301");
    expect(bar).toHaveTextContent("Playing · LP 1 · Side A");
    expect(bar).toHaveTextContent("A1 · Lumiere");
    expect(bar.querySelector('[data-now-playing-mini-disc="true"]')).not.toBeNull();
    expect(screen.getByTestId("now-playing-focus-btn")).toHaveAttribute(
      "aria-label",
      "Focus playing disc LP 1: Lumiere",
    );
    await user.click(screen.getByTestId("now-playing-dismiss-btn"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onFocus).not.toHaveBeenCalled();

    rerender(<NowPlayingSlot open barProps={sheetBarProps} />);
    const slottedBar = screen.getByTestId("now-playing-bar-sheet");
    expect(slottedBar.parentElement).toHaveClass("now-playing-pop-in");

    // Closing without skipExit runs squeeze-out before unmounting
    rerender(<NowPlayingSlot open={false} barProps={null} />);
    expect(screen.getByTestId("now-playing-bar-sheet").closest(".now-playing-collapse")).toHaveAttribute(
      "data-state",
      "exiting",
    );
    expect(screen.getByTestId("now-playing-bar-sheet").parentElement).toHaveClass(
      "now-playing-squeeze-out",
      "from-bottom",
    );
    await waitFor(() =>
      expect(screen.queryByTestId("now-playing-bar-sheet")).not.toBeInTheDocument(),
    );

    // Reopen then close with skipExit=true unmounts synchronously with zero ghost frame
    rerender(<NowPlayingSlot open barProps={sheetBarProps} />);
    expect(screen.getByTestId("now-playing-bar-sheet")).toBeInTheDocument();
    rerender(<NowPlayingSlot open={false} skipExit barProps={null} />);
    expect(screen.queryByTestId("now-playing-bar-sheet")).not.toBeInTheDocument();
  });

  it("renders FloatingVinylPuck with radial progress, tap pause/resume, latched dismiss, slide-out exit, and handoff isolation", async () => {
    const user = userEvent.setup();
    const toggleCurrent = vi.fn();
    const onDismiss = vi.fn();
    const disc: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#15120f",
      finish: "translucent",
    };
    const meta = {
      releaseId: 301,
      releaseTitle: "Clair Obscur OST",
      discIdx: 0,
      discCount: 2,
      disc,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Lumiere",
      coverSrc: null,
      accentColor: "#9c4a6b",
    };
    const makePreview = (overrides: Partial<TrackPreviewState>): TrackPreviewState => ({
      playingKey: "301:Side A:Lumiere:0",
      playingTitle: "Lumiere",
      isPlaying: true,
      isLoading: false,
      progress: 0.5,
      currentTime: 15,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent,
      stop: vi.fn(),
      ...overrides,
    });

    const { rerender, container } = render(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: true, progress: 0.5 })}
        onDismiss={onDismiss}
      />,
    );

    const puck = screen.getByTestId("floating-vinyl-puck");
    expect(puck).toHaveAttribute("data-playing-release", "301");
    expect(puck).toHaveAttribute("data-playing-disc", "0");
    expect(puck).toHaveAttribute("data-puck-state", "playing");
    expect(puck).toHaveAttribute("data-state", "open");
    expect(puck.style.getPropertyValue("--puck-accent")).toBe("#9c4a6b");
    expect(puck).toHaveClass("floating-puck-pop-in");
    expect(container.querySelector(".now-playing-mini-spin")).toHaveAttribute(
      "data-spin-state",
      "running",
    );

    const progressRing = container.querySelector<SVGCircleElement>("[data-puck-progress]")!;
    expect(progressRing).not.toBeNull();
    const expectedCircumference = 2 * Math.PI * 26.5;
    expect(Number(progressRing.getAttribute("stroke-dashoffset"))).toBeCloseTo(
      expectedCircumference * 0.5,
      2,
    );

    // Dismiss × button is hidden while spinning
    expect(screen.queryByTestId("floating-puck-dismiss-btn")).not.toBeInTheDocument();

    // Tapping puck calls toggleCurrent
    const toggleBtn = screen.getByTestId("floating-puck-toggle-btn");
    expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
    expect(toggleBtn).toHaveAttribute("aria-label", "Pause Lumiere from Clair Obscur OST");
    await user.click(toggleBtn);
    expect(toggleCurrent).toHaveBeenCalledTimes(1);

    // Paused state freezes spin, switches aria-label, and reveals sibling dismiss × badge
    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: false, progress: 0.75, currentTime: 22.5 })}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByTestId("floating-vinyl-puck")).toHaveAttribute("data-puck-state", "paused");
    expect(container.querySelector(".now-playing-mini-spin")).toHaveAttribute(
      "data-spin-state",
      "paused",
    );
    expect(screen.getByTestId("floating-puck-toggle-btn")).toHaveAttribute(
      "aria-label",
      "Resume Lumiere from Clair Obscur OST",
    );
    const dismissBtn = screen.getByTestId("floating-puck-dismiss-btn");
    expect(toggleBtn.contains(dismissBtn)).toBe(false);
    await user.click(dismissBtn);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(toggleCurrent).toHaveBeenCalledTimes(1);

    // Closing from paused triggers right-slide exit with dismiss × latched and unmounts after ~250ms
    const origGetAnimations = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "getAnimations",
    );
    const getAnimationsMock = vi.fn(() => [{ cancel: vi.fn() }] as unknown as Animation[]);
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      writable: true,
      value: getAnimationsMock,
    });
    const origAnimate = Element.prototype.animate;
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    try {
      rerender(
        <FloatingVinylPuck
          open={false}
          meta={null}
          preview={makePreview({ isPlaying: false, playingKey: null })}
          onDismiss={onDismiss}
        />,
      );
      const exitingPuck = screen.getByTestId("floating-vinyl-puck");
      expect(exitingPuck).toHaveAttribute("data-state", "exiting");
      expect(exitingPuck).toHaveClass("floating-puck-slide-out");
      expect(screen.getByTestId("floating-puck-dismiss-btn")).toBeInTheDocument();
      expect(getAnimationsMock).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(screen.queryByTestId("floating-vinyl-puck")).not.toBeInTheDocument(),
      );

      // Exiting from a spinning state never flashes dismiss ×, and only cancels handoffAnimRef (never getAnimations)
      const handoffCancel = vi.fn();
      let capturedOnFinish: (() => void) | null = null;
      Element.prototype.animate = vi.fn(() => {
        const anim = {
          cancel: handoffCancel,
          set onfinish(cb: (() => void) | null) {
            capturedOnFinish = cb;
          },
          get onfinish() {
            return capturedOnFinish;
          },
        };
        return anim as unknown as Animation;
      }) as unknown as typeof Element.prototype.animate;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
        left: 1000,
        top: 800,
        width: 54,
        height: 54,
        right: 1054,
        bottom: 854,
        x: 1000,
        y: 800,
        toJSON: () => ({}),
      }));

      rerender(
        <FloatingVinylPuck
          open
          meta={meta}
          preview={makePreview({ isPlaying: true, progress: 0.25 })}
          onDismiss={onDismiss}
          consumeHandoff={() => ({
            rect: { left: 100, top: 200, width: 32, height: 32 },
            kind: "bar",
          })}
        />,
      );
      expect(screen.getByTestId("floating-vinyl-puck")).toHaveAttribute("data-handoff", "true");
      expect(screen.queryByTestId("floating-puck-dismiss-btn")).not.toBeInTheDocument();

      rerender(
        <FloatingVinylPuck
          open={false}
          meta={null}
          preview={makePreview({ isPlaying: false, playingKey: null })}
          onDismiss={onDismiss}
        />,
      );
      expect(handoffCancel).toHaveBeenCalledTimes(1);
      expect(getAnimationsMock).not.toHaveBeenCalled();
      const spinExitingPuck = screen.getByTestId("floating-vinyl-puck");
      expect(spinExitingPuck).toHaveAttribute("data-state", "exiting");
      expect(spinExitingPuck).toHaveClass("floating-puck-slide-out");
      expect(screen.queryByTestId("floating-puck-dismiss-btn")).not.toBeInTheDocument();
      await waitFor(() =>
        expect(screen.queryByTestId("floating-vinyl-puck")).not.toBeInTheDocument(),
      );
    } finally {
      if (origGetAnimations) {
        Object.defineProperty(HTMLElement.prototype, "getAnimations", origGetAnimations);
      } else {
        delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
      }
      Element.prototype.animate = origAnimate;
      HTMLElement.prototype.getBoundingClientRect = origGetRect;
    }
  });

  it("isolates active track highlights via keyScope and guards single active player across hook instances", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();

    const sharedTracks: TrackItem[] = [
      {
        position: "A1",
        title: "Main Theme",
        duration: "3:00",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/shared.m4a",
      },
    ];
    const activePreview: TrackPreviewState = {
      playingKey: "100:flat:A1:Main Theme:0",
      playingTitle: "Main Theme",
      isPlaying: true,
      isLoading: false,
      progress: 0.3,
      currentTime: 9,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const { rerender } = render(
      <TracklistView mode="flat" keyScope={100} tracklist={sharedTracks} preview={activePreview} />,
    );
    expect(document.querySelector('[data-preview-active="true"]')).toHaveAttribute(
      "data-track-row",
      "100:flat:A1:Main Theme:0",
    );

    // Same track position/title under a different release keyScope must NOT falsely highlight
    rerender(
      <TracklistView mode="flat" keyScope={200} tracklist={sharedTracks} preview={activePreview} />,
    );
    expect(document.querySelector('[data-preview-active="true"]')).toBeNull();

    // Two independent useTrackPreviewAudio instances: starting B fades out A
    function DualHarness() {
      const a = useTrackPreviewAudio("inst-a", false);
      const b = useTrackPreviewAudio("inst-b", false);
      return (
        <div>
          <button
            type="button"
            onClick={() => a.toggleTrack("a1", SAMPLE_TRACKS[0].preview_url!, "Track A")}
          >
            Play A
          </button>
          <button
            type="button"
            onClick={() => b.toggleTrack("b1", SAMPLE_TRACKS[1].preview_url!, "Track B")}
          >
            Play B
          </button>
          <span data-testid="a-key">{a.playingKey ?? "none"}</span>
          <span data-testid="b-key">{b.playingKey ?? "none"}</span>
        </div>
      );
    }
    rerender(<DualHarness />);
    await user.click(screen.getByRole("button", { name: "Play A" }));
    const audioA = FakeAudio.instances[0];
    act(() => raf.advance(480, 120));
    expect(screen.getByTestId("a-key")).toHaveTextContent("a1");
    expect(audioA.paused).toBe(false);

    await user.click(screen.getByRole("button", { name: "Play B" }));
    expect(screen.getByTestId("a-key")).toHaveTextContent("none");
    expect(screen.getByTestId("b-key")).toHaveTextContent("b1");
    act(() => raf.advance(360, 60));
    expect(audioA.paused).toBe(true);
    expect(audioA.src).toBe("");
  });

  it("animates FloatingVinylPuck reverse handoff back into NowPlayingBar mini-disc and falls back cleanly when target is missing", async () => {
    const disc: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#15120f",
      finish: "translucent",
    };
    const meta = {
      releaseId: 301,
      releaseTitle: "Clair Obscur OST",
      discIdx: 0,
      discCount: 2,
      disc,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Lumiere",
      coverSrc: null,
      accentColor: "#9c4a6b",
    };
    const preview: TrackPreviewState = {
      playingKey: "301:Side A:Lumiere:0",
      playingTitle: "Lumiere",
      isPlaying: false,
      isLoading: false,
      progress: 0.4,
      currentTime: 12,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const overlay = document.createElement("div");
    overlay.setAttribute("data-testid", "layout-overlay-scroll");
    const miniDisc = document.createElement("span");
    miniDisc.setAttribute("data-now-playing-mini-disc", "true");
    overlay.appendChild(miniDisc);
    document.body.appendChild(overlay);

    const origAnimate = Element.prototype.animate;
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;

    const rafQueue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    window.cancelAnimationFrame = vi.fn();

    const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const animCancel = vi.fn();
    let capturedKeyframes: Keyframe[] | null = null;
    let capturedOptions: KeyframeAnimationOptions | null = null;
    let capturedOnFinish: (() => void) | null = null;
    const animateMock = vi.fn((keyframes: Keyframe[], options?: KeyframeAnimationOptions) => {
      capturedKeyframes = keyframes;
      capturedOptions = options ?? null;
      return {
        cancel: animCancel,
        set onfinish(cb: (() => void) | null) {
          capturedOnFinish = cb;
        },
        get onfinish() {
          return capturedOnFinish;
        },
      } as unknown as Animation;
    });
    Element.prototype.animate = animateMock as unknown as typeof Element.prototype.animate;
    HTMLElement.prototype.getBoundingClientRect = vi.fn(function (this: HTMLElement) {
      if (this === miniDisc) return makeRect(120, 480, 34, 34);
      if (this.getAttribute("data-testid") === "floating-vinyl-puck") {
        return makeRect(1198, 818, 54, 54);
      }
      return makeRect(0, 0, 0, 0);
    });

    let cancelCallsDuringOnReturnComplete = -1;
    const onReturnComplete = vi.fn(() => {
      cancelCallsDuringOnReturnComplete = animCancel.mock.calls.length;
    });
    const onDismiss = vi.fn();

    try {
      const { rerender } = render(
        <FloatingVinylPuck
          open
          meta={meta}
          preview={preview}
          onDismiss={onDismiss}
        />,
      );
      // Dismiss badge is visible while paused & open
      expect(screen.getByTestId("floating-puck-dismiss-btn")).toBeInTheDocument();

      rerender(
        <FloatingVinylPuck
          open={false}
          returningToDetail
          meta={meta}
          preview={preview}
          onDismiss={onDismiss}
          onReturnComplete={onReturnComplete}
        />,
      );

      const returningPuck = screen.getByTestId("floating-vinyl-puck");
      expect(returningPuck).toHaveAttribute("data-state", "returning");
      expect(returningPuck).toHaveAttribute("data-handoff", "reverse");
      expect(returningPuck).not.toHaveClass("floating-puck-slide-out");
      expect(returningPuck).toHaveClass("pointer-events-none");
      expect(screen.queryByTestId("floating-puck-dismiss-btn")).not.toBeInTheDocument();

      // Launches synchronously on frame 0 when [data-now-playing-mini-disc="true"] is already mounted
      expect(animateMock).toHaveBeenCalledTimes(1);
      expect(rafQueue).toHaveLength(0);
      // dx = (120 + 17) - (1198 + 27) = -1088, dy = (480 + 17) - (818 + 27) = -348, scale = 34/54
      const expectedDx = 120 + 17 - (1198 + 27);
      const expectedDy = 480 + 17 - (818 + 27);
      const expectedScale = 34 / 54;
      expect(capturedKeyframes).not.toBeNull();
      expect(capturedKeyframes![0].easing).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
      expect(capturedKeyframes![1].transform).toBe(
        `translate3d(${expectedDx}px, ${expectedDy}px, 0) scale(${expectedScale})`,
      );
      expect(capturedKeyframes![1].offset).toBe(0.86);
      expect(capturedKeyframes![2].opacity).toBe(0);
      expect(capturedOptions).toMatchObject({ duration: 440, easing: "linear", fill: "forwards" });

      act(() => {
        capturedOnFinish?.();
      });
      // Must NOT cancel fill: "forwards" before onReturnComplete triggers unmount
      expect(animCancel).not.toHaveBeenCalled();
      expect(cancelCallsDuringOnReturnComplete).toBe(0);
      expect(onReturnComplete).toHaveBeenCalledTimes(1);
      expect(returningPuck.style.opacity).toBe("0");
      expect(returningPuck.style.visibility).toBe("hidden");

      // Cleanup cancels the animation and clears inline opacity/visibility once return ends
      rerender(
        <FloatingVinylPuck
          open={false}
          returningToDetail={false}
          meta={meta}
          preview={preview}
          onDismiss={onDismiss}
          onReturnComplete={onReturnComplete}
        />,
      );
      expect(animCancel).toHaveBeenCalledTimes(1);
      expect(returningPuck.style.opacity).toBe("");
      expect(returningPuck.style.visibility).toBe("");

      // Missing target retries 2 rAFs and completes cleanly without throwing or getting stuck
      miniDisc.remove();
      const onMissingComplete = vi.fn();
      rerender(
        <FloatingVinylPuck
          open
          meta={meta}
          preview={preview}
          onDismiss={onDismiss}
        />,
      );
      rerender(
        <FloatingVinylPuck
          open={false}
          returningToDetail
          meta={meta}
          preview={preview}
          onDismiss={onDismiss}
          onReturnComplete={onMissingComplete}
        />,
      );
      for (let i = 0; i < 4 && rafQueue.length > 0; i++) {
        act(() => {
          const batch = rafQueue.splice(0, rafQueue.length);
          for (const cb of batch) cb(16 * (i + 1));
        });
      }
      expect(onMissingComplete).toHaveBeenCalledTimes(1);
    } finally {
      overlay.remove();
      Element.prototype.animate = origAnimate;
      HTMLElement.prototype.getBoundingClientRect = origGetRect;
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
    }
  });

  it("opens NowPlayingSlot immediately with dock-in unfurl on receivingHandoff and never re-triggers pop-in", () => {
    const disc: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#15120f",
      finish: "translucent",
    };
    const preview: TrackPreviewState = {
      playingKey: "301:Side A:Lumiere:0",
      playingTitle: "Lumiere",
      isPlaying: true,
      isLoading: false,
      progress: 0.35,
      currentTime: 10,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };
    const stageBarProps = {
      releaseId: 301,
      discIdx: 0,
      disc,
      sideLabel: "Side A",
      coverSrc: null,
      preview,
      trackTitle: "Lumiere",
      trackPosition: "A1",
      onFocusPlayingDisc: vi.fn(),
      onDismiss: vi.fn(),
      variant: "stage" as const,
    };

    const { rerender } = render(
      <NowPlayingSlot open receivingHandoff barProps={stageBarProps} />,
    );
    const bar = screen.getByTestId("now-playing-bar-stage");
    const slot = bar.closest(".now-playing-collapse")!;
    expect(slot).toHaveAttribute("data-state", "open");
    expect(slot).toHaveAttribute("data-handoff-receiving", "true");
    expect(bar.parentElement).toHaveClass("now-playing-dock-in");
    expect(bar.parentElement).not.toHaveClass("now-playing-pop-in");

    // Flipping receivingHandoff false settles to empty animClass without re-triggering pop-in
    rerender(<NowPlayingSlot open receivingHandoff={false} barProps={stageBarProps} />);
    const settledBar = screen.getByTestId("now-playing-bar-stage");
    expect(settledBar.closest(".now-playing-collapse")).toHaveAttribute("data-state", "open");
    expect(settledBar.closest(".now-playing-collapse")).not.toHaveAttribute(
      "data-handoff-receiving",
    );
    expect(settledBar.parentElement).not.toHaveClass("now-playing-dock-in");
    expect(settledBar.parentElement).not.toHaveClass("now-playing-pop-in");
    expect(settledBar.parentElement!.className).toBe("");
  });

  it("buildAlbumPreviewQueue skips headings and unavailable/non-https tracks and matches makeTrackPreviewKey", () => {
    const discs: VinylDiscSpec[] = [
      {
        label: "Ruby Red",
        finish: "solid",
        base: "#8a1f24",
        secondary: "#541115",
        labelColor: "#d4b47c",
      },
      {
        label: "Cobalt Blue",
        finish: "solid",
        base: "#244a8c",
        secondary: "#628fd4",
        labelColor: "#8eaec9",
      },
    ];
    const sidedTracks: TrackItem[] = [
      { position: "", title: "Disc 1", duration: "", type: "heading" },
      {
        position: "A1",
        title: "Opening",
        duration: "2:00",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/a1.m4a",
      },
      {
        position: "A2",
        title: "Silent Cut",
        duration: "2:30",
        type: "track",
      },
      {
        position: "A3",
        title: "Insecure Cut",
        duration: "2:10",
        type: "track",
        preview_url: "http://audio-ssl.itunes.apple.com/a3.m4a",
      },
      {
        position: "B1",
        title: "Flip Side",
        duration: "3:00",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/b1.ep.m4a",
      },
      {
        position: "C1",
        title: "Disc Two",
        duration: "4:00",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/c1.m4a",
      },
    ];
    const sides = partitionTracksByDisc(sidedTracks, discs.length).flat();
    const queue = buildAlbumPreviewQueue({
      releaseId: 777,
      releaseTitle: "Test LP",
      sides,
      tracklist: sidedTracks,
      discs,
      coverSrc: "https://example.invalid/cover.jpg",
      accentColor: "#d6a054",
      keyScope: 777,
    });

    expect(queue.map((q) => q.title)).toEqual(["Opening", "Flip Side", "Disc Two"]);
    expect(queue[0].key).toBe(makeTrackPreviewKey("Side A", sidedTracks[1], 0, 777));
    expect(queue[1].key).toBe(makeTrackPreviewKey("Side B", sidedTracks[4], 0, 777));
    expect(queue[1].meta).toMatchObject({ discIdx: 0, face: "back", sideLabel: "Side B" });
    expect(queue[2].key).toBe(makeTrackPreviewKey("Side C", sidedTracks[5], 0, 777));
    expect(queue[2].meta).toMatchObject({ discIdx: 1, face: "front", sideLabel: "Side C" });

    // Flat mode preserves original tracklist index across headings and unplayable tracks
    const flatTracks: TrackItem[] = [
      { position: "", title: "Act I", duration: "", type: "heading" },
      {
        position: "1",
        title: "Track One",
        duration: "2:00",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/1.m4a",
      },
      { position: "2", title: "Track Two", duration: "2:00", type: "track" },
      {
        position: "3",
        title: "Track Three",
        duration: "2:00",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/3.m4a",
      },
    ];
    const flatQueue = buildAlbumPreviewQueue({
      releaseId: 888,
      releaseTitle: "Flat Album",
      sides: [],
      tracklist: flatTracks,
      discs: [discs[0]],
      coverSrc: null,
      accentColor: "#d6a054",
      keyScope: 888,
    });
    expect(flatQueue.map((q) => q.key)).toEqual([
      makeTrackPreviewKey("flat", flatTracks[1], 1, 888),
      makeTrackPreviewKey("flat", flatTracks[3], 3, 888),
    ]);
  });

  it("auto-advances on ended reusing the same HTMLAudioElement, stops after last track, cancels on pause during gap, and ignores play rejection", () => {
    vi.useFakeTimers();
    vi.stubGlobal("Audio", FakeAudio);
    const onAutoAdvanceStart = vi.fn();
    const items = [
      { key: "k1", url: "https://audio-ssl.itunes.apple.com/k1.m4a", title: "Track 1" },
      { key: "k2", url: "https://audio-ssl.itunes.apple.com/k2.ep.m4a", title: "Track 2" },
    ];

    function QueueHarness({ enableQueue }: { enableQueue: boolean }) {
      const preview = useTrackPreviewAudio(
        "q-test",
        false,
        enableQueue
          ? {
              onTrackEnded: (endedKey) => {
                const idx = items.findIndex((x) => x.key === endedKey);
                return idx >= 0 && idx + 1 < items.length ? items[idx + 1] : null;
              },
              onAutoAdvanceStart,
            }
          : undefined,
      );
      return (
        <div>
          <button type="button" onClick={() => preview.toggleTrack("k1", items[0].url, "Track 1")}>
            Start
          </button>
          <button type="button" onClick={() => preview.toggleCurrent()}>
            Toggle
          </button>
          <button type="button" onClick={() => preview.stop()}>
            Stop
          </button>
          <span data-testid="key">{preview.playingKey ?? "none"}</span>
          <span data-testid="title">{preview.playingTitle ?? "none"}</span>
          <span data-testid="playing">{String(preview.isPlaying)}</span>
          <span data-testid="loading">{String(preview.isLoading)}</span>
          <span data-testid="duration">{preview.duration}</span>
          <span data-testid="error">{preview.errorKey ?? "none"}</span>
        </div>
      );
    }

    const { rerender } = render(<QueueHarness enableQueue />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(FakeAudio.instances).toHaveLength(1);
    const audio = FakeAudio.instances[0];
    expect(screen.getByTestId("key")).toHaveTextContent("k1");
    expect(screen.getByTestId("playing")).toHaveTextContent("true");

    // End Track 1 -> keeps same HTMLAudioElement, updates UI state immediately during 500ms groove gap
    act(() => {
      audio.emit("ended");
    });
    expect(FakeAudio.instances).toHaveLength(1);
    expect(onAutoAdvanceStart).toHaveBeenCalledWith("k2");
    expect(screen.getByTestId("key")).toHaveTextContent("k2");
    expect(screen.getByTestId("title")).toHaveTextContent("Track 2");
    expect(screen.getByTestId("loading")).toHaveTextContent("true");
    expect(screen.getByTestId("playing")).toHaveTextContent("false");
    expect(screen.getByTestId("duration")).toHaveTextContent("90");
    expect(audio.src).toBe(items[1].url);
    expect(audio.volume).toBe(0);

    // Pause during the 500ms groove gap cancels auto-advance and leaves audio.src loaded
    act(() => {
      vi.advanceTimersByTime(AUTO_ADVANCE_GAP_MS - 200);
    });
    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
    expect(screen.getByTestId("playing")).toHaveTextContent("false");
    expect(audio.src).toBe(items[1].url);
    act(() => {
      vi.advanceTimersByTime(AUTO_ADVANCE_GAP_MS);
    });
    expect(audio.paused).toBe(true);

    // Resume manually plays loaded k2; ending final track stops cleanly
    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    expect(screen.getByTestId("playing")).toHaveTextContent("true");
    act(() => {
      audio.emit("ended");
    });
    expect(screen.getByTestId("key")).toHaveTextContent("none");
    expect(screen.getByTestId("playing")).toHaveTextContent("false");
    expect(screen.getByTestId("loading")).toHaveTextContent("false");

    // Rejected play() after auto-advance stops cleanly without setting errorKey
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const playSpy = vi.spyOn(audio, "play").mockRejectedValueOnce(new Error("Autoplay blocked"));
    act(() => {
      audio.emit("ended");
    });
    expect(screen.getByTestId("key")).toHaveTextContent("k2");
    act(() => {
      vi.advanceTimersByTime(AUTO_ADVANCE_GAP_MS);
    });
    return Promise.resolve().then(() => {
      expect(playSpy).toHaveBeenCalledTimes(1);
    }).then(() => {
      // Flush microtask catch handler
      return act(async () => {
        await Promise.resolve();
      });
    }).then(() => {
      expect(screen.getByTestId("key")).toHaveTextContent("none");
      expect(screen.getByTestId("error")).toHaveTextContent("none");

      // Standalone instance without onTrackEnded (Settings behavior) stops after 1 track
      rerender(<QueueHarness enableQueue={false} />);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      expect(screen.getByTestId("key")).toHaveTextContent("k1");
      act(() => {
        audio.emit("ended");
      });
      expect(screen.getByTestId("key")).toHaveTextContent("none");
      expect(screen.getByTestId("playing")).toHaveTextContent("false");
    });
  });

  it("auto-advances synchronously in background tabs with frozen requestAnimationFrame and audible initial volume", () => {
    const origHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");
    try {
      vi.useFakeTimers();
      vi.spyOn(performance, "now").mockImplementation(() => Date.now());
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      vi.stubGlobal("Audio", FakeAudio);
      vi.stubGlobal("requestAnimationFrame", () => 1);
      vi.stubGlobal("cancelAnimationFrame", () => {});

      const items = [
        { key: "k1", url: "https://audio-ssl.itunes.apple.com/k1.m4a", title: "Track 1" },
        { key: "k2", url: "https://audio-ssl.itunes.apple.com/k2.ep.m4a", title: "Track 2" },
        { key: "k3", url: "https://audio-ssl.itunes.apple.com/k3.m4a", title: "Track 3" },
      ];

      function BgQueueHarness() {
        const preview = useTrackPreviewAudio("bg-q-test", false, {
          onTrackEnded: (endedKey) => {
            const idx = items.findIndex((x) => x.key === endedKey);
            return idx >= 0 && idx + 1 < items.length ? items[idx + 1] : null;
          },
        });
        return (
          <div>
            <button type="button" onClick={() => preview.toggleTrack("k1", items[0].url, "Track 1")}>
              Start
            </button>
            <span data-testid="key">{preview.playingKey ?? "none"}</span>
            <span data-testid="playing">{String(preview.isPlaying)}</span>
            <span data-testid="duration">{preview.duration}</span>
          </div>
        );
      }

      render(<BgQueueHarness />);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      expect(FakeAudio.instances).toHaveLength(1);
      const audio = FakeAudio.instances[0];
      expect(audio.volume).toBeCloseTo(0.05, 5);
      const playSpy = vi.spyOn(audio, "play");

      // Emit ended on Track 1 -> Track 2 starts synchronously without advancing timers
      act(() => {
        audio.emit("ended");
      });
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(audio.volumeAtPlayStart).toBeCloseTo(0.05, 5);
      expect(screen.getByTestId("key")).toHaveTextContent("k2");
      expect(screen.getByTestId("playing")).toHaveTextContent("true");
      expect(screen.getByTestId("duration")).toHaveTextContent("90");

      // Timer-based fade-in completes to 1 with frozen requestAnimationFrame
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(audio.volume).toBeCloseTo(1, 3);
      expect(audio.listeners.timeupdate).toHaveLength(1);

      // Emit ended on Track 2 -> chains synchronously to Track 3
      act(() => {
        audio.emit("ended");
      });
      expect(playSpy).toHaveBeenCalledTimes(2);
      expect(audio.volumeAtPlayStart).toBeCloseTo(0.05, 5);
      expect(screen.getByTestId("key")).toHaveTextContent("k3");
      expect(screen.getByTestId("playing")).toHaveTextContent("true");

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(audio.volume).toBeCloseTo(1, 3);
      expect(audio.listeners.timeupdate).toHaveLength(1);
    } finally {
      if (origHiddenDesc) {
        Object.defineProperty(document, "hidden", origHiddenDesc);
      } else {
        delete (document as { hidden?: unknown }).hidden;
      }
    }
  });

  it("migrates an active fade-in from rAF to timer playback on mid-fade visibilitychange", () => {
    const origHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");
    try {
      let hidden = false;
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      vi.useFakeTimers();
      vi.stubGlobal("Audio", FakeAudio);
      const raf = new FakeRafController();
      raf.install();
      vi.spyOn(performance, "now").mockImplementation(() => Date.now());

      render(<Harness releaseKey={77} tracks={SAMPLE_TRACKS} />);
      fireEvent.click(screen.getByRole("button", { name: "Preview Main Theme" }));
      const audio = FakeAudio.instances[0];
      expect(audio.volume).toBe(0);

      // Advance partway into fade-in while tab is visible (driven by rAF)
      act(() => {
        vi.advanceTimersByTime(60);
        raf.advance(60, 60);
        vi.advanceTimersByTime(60);
        raf.advance(60, 60);
      });
      expect(audio.volume).toBeGreaterThan(0);
      expect(audio.volume).toBeLessThan(1);

      // Switch tab to hidden mid-fade and stop advancing rAF
      act(() => {
        hidden = true;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(raf.callbacks.size).toBe(0);

      // Advance fake timers past FADE_IN_MS -> fade completes cleanly to 1
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(audio.volume).toBeCloseTo(1, 3);
      expect(audio.listeners.timeupdate).toHaveLength(1);
    } finally {
      if (origHiddenDesc) {
        Object.defineProperty(document, "hidden", origHiddenDesc);
      } else {
        delete (document as { hidden?: unknown }).hidden;
      }
    }
  });

  it("flips FloatingVinylPuck in two phases on Side A -> Side B without blinking or cancelling Phase 1 early", () => {
    const disc: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#d6b888",
      finish: "translucent",
    };
    const metaA = {
      releaseId: 301,
      releaseTitle: "Clair Obscur OST",
      discIdx: 0,
      discCount: 2,
      disc,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Lumiere",
      coverSrc: null,
      accentColor: "#9c4a6b",
    };
    const metaB = {
      ...metaA,
      face: "back" as const,
      sideLabel: "Side B",
      position: "B1",
      title: "Nocturne",
    };
    const preview: TrackPreviewState = {
      playingKey: "301:Side A:Lumiere:0",
      playingTitle: "Lumiere",
      isPlaying: true,
      isLoading: false,
      progress: 0.3,
      currentTime: 9,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const origAnimate = Element.prototype.animate;
    const events: string[] = [];
    const calls: Array<{
      keyframes: Keyframe[];
      options: KeyframeAnimationOptions | undefined;
      cancel: ReturnType<typeof vi.fn>;
      getOnFinish: () => (() => void) | null;
    }> = [];
    Element.prototype.animate = vi.fn(function (
      this: Element,
      keyframes: Keyframe[],
      options?: KeyframeAnimationOptions,
    ) {
      const idx = calls.length;
      events.push(`start:${idx}`);
      let onfinish: (() => void) | null = null;
      const cancel = vi.fn(() => {
        events.push(`cancel:${idx}`);
      });
      calls.push({
        keyframes,
        options,
        cancel,
        getOnFinish: () => onfinish,
      });
      return {
        cancel,
        set onfinish(cb: (() => void) | null) {
          onfinish = cb;
        },
        get onfinish() {
          return onfinish;
        },
      } as unknown as Animation;
    }) as unknown as typeof Element.prototype.animate;

    try {
      const { rerender, container } = render(
        <FloatingVinylPuck open meta={metaA} preview={preview} onDismiss={vi.fn()} />,
      );

      expect(calls).toHaveLength(0);
      expect(screen.getByTestId("floating-vinyl-puck")).toHaveAttribute(
        "data-playing-face",
        "front",
      );
      expect(screen.getByTestId("floating-puck-disc-motion")).toHaveAttribute(
        "data-displayed-face",
        "front",
      );
      expect(container.querySelector('[data-mini-back-ring="true"]')).toBeNull();

      rerender(
        <FloatingVinylPuck
          open
          meta={metaB}
          preview={{ ...preview, playingKey: "301:Side B:Nocturne:0", playingTitle: "Nocturne" }}
          onDismiss={vi.fn()}
        />,
      );

      const motion = screen.getByTestId("floating-puck-disc-motion");
      const viewport = screen.getByTestId("floating-puck-disc-viewport");
      expect(screen.getByTestId("floating-vinyl-puck")).toHaveAttribute(
        "data-playing-face",
        "back",
      );
      expect(viewport).toHaveClass("overflow-visible");
      expect(motion).toHaveAttribute("data-disc-transition", "flip");
      expect(motion).toHaveAttribute("data-displayed-face", "front");
      expect(container.querySelector('[data-mini-back-ring="true"]')).toBeNull();

      expect(calls).toHaveLength(1);
      expect(calls[0].keyframes).toEqual([
        { transform: "rotateY(0deg)" },
        { transform: "rotateY(90deg)" },
      ]);
      expect(calls[0].options).toMatchObject({
        duration: 340,
        easing: "cubic-bezier(0.42, 0, 1, 1)",
        fill: "forwards",
      });

      // Midpoint: swap face synchronously, start Phase 2 BEFORE cancelling Phase 1
      act(() => {
        calls[0].getOnFinish()?.();
      });
      expect(calls).toHaveLength(2);
      expect(motion).toHaveAttribute("data-displayed-face", "back");
      expect(container.querySelector('[data-mini-back-ring="true"]')).not.toBeNull();
      expect(events).toEqual(["start:0", "start:1", "cancel:0"]);
      expect(calls[1].keyframes).toEqual([
        { transform: "rotateY(-90deg)" },
        { transform: "rotateY(0deg)" },
      ]);
      expect(calls[1].options).toMatchObject({
        duration: 340,
        easing: "cubic-bezier(0, 0, 0.58, 1)",
        fill: "forwards",
      });

      // Phase 2 finishes -> resets transition state and clears inline transform
      act(() => {
        calls[1].getOnFinish()?.();
      });
      expect(motion).toHaveAttribute("data-disc-transition", "none");
      expect(motion.style.transform).toBe("");
      expect(calls[1].cancel).toHaveBeenCalledTimes(1);
    } finally {
      Element.prototype.animate = origAnimate;
    }
  });

  it("swaps FloatingVinylPuck with clipped two-phase slide on LP 1 -> LP 2", () => {
    const disc1: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#d6b888",
      finish: "translucent",
    };
    const disc2: VinylDiscSpec = {
      label: "Cobalt Blue",
      base: "#244a8c",
      secondary: "#628fd4",
      labelColor: "#d4dce8",
      finish: "solid",
    };
    const meta1 = {
      releaseId: 301,
      releaseTitle: "Clair Obscur OST",
      discIdx: 0,
      discCount: 2,
      disc: disc1,
      face: "back" as const,
      sideLabel: "Side B",
      position: "B2",
      title: "Twilight",
      coverSrc: null,
      accentColor: "#9c4a6b",
    };
    const meta2 = {
      ...meta1,
      discIdx: 1,
      disc: disc2,
      face: "front" as const,
      sideLabel: "Side C",
      position: "C1",
      title: "Dawn Break",
    };
    const preview: TrackPreviewState = {
      playingKey: "301:Side B:Twilight:1",
      playingTitle: "Twilight",
      isPlaying: true,
      isLoading: false,
      progress: 0.45,
      currentTime: 13.5,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const origAnimate = Element.prototype.animate;
    const events: string[] = [];
    const calls: Array<{
      keyframes: Keyframe[];
      options: KeyframeAnimationOptions | undefined;
      getOnFinish: () => (() => void) | null;
    }> = [];
    Element.prototype.animate = vi.fn(function (
      this: Element,
      keyframes: Keyframe[],
      options?: KeyframeAnimationOptions,
    ) {
      const idx = calls.length;
      events.push(`start:${idx}`);
      let onfinish: (() => void) | null = null;
      calls.push({
        keyframes,
        options,
        getOnFinish: () => onfinish,
      });
      return {
        cancel: vi.fn(() => {
          events.push(`cancel:${idx}`);
        }),
        set onfinish(cb: (() => void) | null) {
          onfinish = cb;
        },
        get onfinish() {
          return onfinish;
        },
      } as unknown as Animation;
    }) as unknown as typeof Element.prototype.animate;

    try {
      const { rerender } = render(
        <FloatingVinylPuck open meta={meta1} preview={preview} onDismiss={vi.fn()} />,
      );

      rerender(
        <FloatingVinylPuck
          open
          meta={meta2}
          preview={{ ...preview, playingKey: "301:Side C:Dawn Break:0", playingTitle: "Dawn Break" }}
          onDismiss={vi.fn()}
        />,
      );

      const viewport = screen.getByTestId("floating-puck-disc-viewport");
      const motion = screen.getByTestId("floating-puck-disc-motion");
      expect(viewport).toHaveClass("overflow-hidden");
      expect(motion).toHaveAttribute("data-disc-transition", "swap");
      expect(motion).toHaveAttribute("data-displayed-disc", "0");
      expect(calls).toHaveLength(1);
      expect(calls[0].keyframes).toEqual([
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
        { transform: "translate3d(-110%, 0, 0) scale(0.86)", opacity: 0 },
      ]);
      expect(calls[0].options).toMatchObject({
        duration: 240,
        easing: "cubic-bezier(0.4, 0, 1, 1)",
        fill: "forwards",
      });

      act(() => {
        calls[0].getOnFinish()?.();
      });
      expect(calls).toHaveLength(2);
      expect(motion).toHaveAttribute("data-displayed-disc", "1");
      expect(motion).toHaveAttribute("data-displayed-face", "front");
      expect(events).toEqual(["start:0", "start:1", "cancel:0"]);
      expect(calls[1].keyframes).toEqual([
        { transform: "translate3d(110%, 0, 0) scale(0.86)", opacity: 0 },
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
      ]);
      expect(calls[1].options).toMatchObject({
        duration: 300,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      });

      act(() => {
        calls[1].getOnFinish()?.();
      });
      expect(motion).toHaveAttribute("data-disc-transition", "none");
      expect(viewport).toHaveClass("overflow-visible");
      expect(motion.style.transform).toBe("");
      expect(motion.style.opacity).toBe("");
    } finally {
      Element.prototype.animate = origAnimate;
    }
  });

  it("does not trigger flip or swap animations on same disc/face track advances (A1 -> A2)", () => {
    const disc: VinylDiscSpec = {
      label: "Ruby Red",
      base: "#8a1f24",
      secondary: "#541115",
      labelColor: "#d6b888",
      finish: "solid",
    };
    const meta1 = {
      releaseId: 400,
      releaseTitle: "Sample LP",
      discIdx: 0,
      discCount: 1,
      disc,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Track One",
      coverSrc: null,
      accentColor: "#d6a054",
    };
    const meta2 = {
      ...meta1,
      position: "A2",
      title: "Track Two",
    };
    const preview: TrackPreviewState = {
      playingKey: "400:Side A:Track One:0",
      playingTitle: "Track One",
      isPlaying: true,
      isLoading: false,
      progress: 0.2,
      currentTime: 6,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const origAnimate = Element.prototype.animate;
    const animateMock = vi.fn();
    Element.prototype.animate = animateMock as unknown as typeof Element.prototype.animate;
    try {
      const { rerender } = render(
        <FloatingVinylPuck open meta={meta1} preview={preview} onDismiss={vi.fn()} />,
      );
      rerender(
        <FloatingVinylPuck
          open
          meta={meta2}
          preview={{ ...preview, playingKey: "400:Side A:Track Two:1", playingTitle: "Track Two" }}
          onDismiss={vi.fn()}
        />,
      );
      expect(animateMock).not.toHaveBeenCalled();
      expect(screen.getByTestId("floating-puck-disc-motion")).toHaveAttribute(
        "data-disc-transition",
        "none",
      );
    } finally {
      Element.prototype.animate = origAnimate;
    }
  });

  it("skips flip and swap animations on initial open and when prefers-reduced-motion is active", () => {
    const disc1: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#d6b888",
      finish: "translucent",
    };
    const disc2: VinylDiscSpec = {
      label: "Cobalt Blue",
      base: "#244a8c",
      secondary: "#628fd4",
      labelColor: "#d4dce8",
      finish: "solid",
    };
    const metaA = {
      releaseId: 500,
      releaseTitle: "Motion Test LP",
      discIdx: 0,
      discCount: 2,
      disc: disc1,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Opening",
      coverSrc: null,
      accentColor: "#d6a054",
    };
    const metaB = {
      ...metaA,
      face: "back" as const,
      sideLabel: "Side B",
      position: "B1",
      title: "Flip",
    };
    const metaC = {
      ...metaA,
      discIdx: 1,
      disc: disc2,
      face: "front" as const,
      sideLabel: "Side C",
      position: "C1",
      title: "Next Disc",
    };
    const preview: TrackPreviewState = {
      playingKey: "500:Side A:Opening:0",
      playingTitle: "Opening",
      isPlaying: true,
      isLoading: false,
      progress: 0.25,
      currentTime: 7.5,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const origAnimate = Element.prototype.animate;
    const origMatchMedia = window.matchMedia;
    const animateMock = vi.fn();
    Element.prototype.animate = animateMock as unknown as typeof Element.prototype.animate;
    let reduced = false;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? reduced : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    try {
      // Closed -> open transition must never trigger flip/swap even when meta changed while closed
      const { rerender, container } = render(
        <FloatingVinylPuck open={false} meta={null} preview={preview} onDismiss={vi.fn()} />,
      );
      rerender(<FloatingVinylPuck open meta={metaA} preview={preview} onDismiss={vi.fn()} />);
      expect(animateMock).not.toHaveBeenCalled();
      expect(screen.getByTestId("floating-puck-disc-motion")).toHaveAttribute(
        "data-displayed-face",
        "front",
      );

      // Reduced motion swaps immediately without animating
      reduced = true;
      rerender(<FloatingVinylPuck open meta={metaB} preview={preview} onDismiss={vi.fn()} />);
      expect(animateMock).not.toHaveBeenCalled();
      expect(screen.getByTestId("floating-puck-disc-motion")).toHaveAttribute(
        "data-displayed-face",
        "back",
      );
      expect(container.querySelector('[data-mini-back-ring="true"]')).not.toBeNull();

      rerender(<FloatingVinylPuck open meta={metaC} preview={preview} onDismiss={vi.fn()} />);
      expect(animateMock).not.toHaveBeenCalled();
      expect(screen.getByTestId("floating-puck-disc-motion")).toHaveAttribute(
        "data-displayed-disc",
        "1",
      );
      expect(screen.getByTestId("floating-puck-disc-motion")).toHaveAttribute(
        "data-disc-transition",
        "none",
      );
    } finally {
      Element.prototype.animate = origAnimate;
      window.matchMedia = origMatchMedia;
    }
  });
});
