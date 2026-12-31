import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTrackPreviewKey, TracklistView } from "../components/TracklistView";
import {
  FloatingVinylPuck,
  PUCK_CORNER_STORAGE_KEY,
  PUCK_DOCKED_STORAGE_KEY,
  readSavedPuckCorner,
  readSavedPuckDocked,
  writeSavedPuckDocked,
} from "../components/FloatingVinylPuck";
import * as liquidSim from "../lib/liquidSim";
import {
  AUTO_ADVANCE_GAP_MS,
  buildAlbumPreviewQueue,
  detectAudioVolumeSupport,
  formatPreviewTime,
  isExtendedPreviewUrl,
  PREVIEW_VOLUME_STORAGE_KEY,
  readSavedPreviewVolume,
  type TrackPreviewState,
  usePreviewVolume,
  useTrackPreviewAudio,
  volumeToGain,
  writeSavedPreviewVolume,
} from "../lib/useTrackPreviewAudio";
import { partitionTracksByDisc, type VinylDiscSpec } from "../lib/vinylPressing";
import type { TrackItem } from "../types";

class FakeAudio {
  static instances: FakeAudio[] = [];
  src = "";
  preload = "";
  paused = true;
  muted = false;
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
    window.localStorage.clear();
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

  it("shows a full Plex track's listed length from the first click, not a preview's 0:30", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const user = userEvent.setup();
    const plexTracks: TrackItem[] = [
      {
        position: "A1",
        title: "Harbor Lights",
        duration: "4:05",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/h1.m4a",
        plex_stream_url: "/api/plex/tracks/900001/0/stream",
      },
      {
        position: "A2",
        title: "Unlisted Length",
        duration: "",
        type: "track",
        plex_stream_url: "/api/plex/tracks/900001/1/stream",
      },
    ];
    render(<Harness releaseKey={98} tracks={plexTracks} />);

    await user.click(screen.getByRole("button", { name: "Play Harbor Lights" }));
    expect(screen.getByText("0:00 / 4:05")).toBeInTheDocument();
    const audio = FakeAudio.instances[FakeAudio.instances.length - 1];
    act(() => {
      audio.duration = 244.6;
      audio.emit("loadedmetadata");
    });
    expect(screen.getByText("0:00 / 4:04")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Play Unlisted Length" }));
    expect(screen.queryByText("0:00 / 0:30")).toBeNull();
    expect(screen.getByText("0:00")).toBeInTheDocument();

    const queue = buildAlbumPreviewQueue({
      releaseId: 900001,
      releaseTitle: "Demo Album",
      sides: [],
      tracklist: plexTracks,
      discs: [
        {
          label: "Black",
          finish: "solid",
          base: "#111111",
          secondary: "#222222",
          labelColor: "#d4b47c",
        },
      ],
      coverSrc: null,
      accentColor: "#d6a054",
    });
    expect(queue.map((q) => q.duration)).toEqual([245, undefined]);
  });

  it("never writes volume on iPad, where volume 0 before play() made WebKit end every track", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const origUA = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (iPad; CPU OS 27_2 like Mac OS X) AppleWebKit/605.1.15",
      configurable: true,
    });
    try {
      const user = userEvent.setup();
      render(<Harness releaseKey={1} tracks={SAMPLE_TRACKS} />);
      await user.click(screen.getByRole("button", { name: "Preview Main Theme" }));
      const audio = FakeAudio.instances[0];
      expect(audio.volumeAtPlayStart).toBe(1);
      expect(audio.volume).toBe(1);
    } finally {
      Object.defineProperty(navigator, "userAgent", { value: origUA, configurable: true });
    }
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

  it("plays full Plex tracks before Apple previews and queues them for auto-advance", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();
    const tracks: TrackItem[] = [
      {
        position: "1",
        title: "Harbor Lights",
        duration: "4:05",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/h1.m4a",
        plex_stream_url: "/api/plex/tracks/900001/0/stream",
        matched_artist: "Another Artist",
      },
      {
        position: "2",
        title: "Paper Kites",
        duration: "3:20",
        type: "track",
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/h2.m4a",
      },
      {
        position: "3",
        title: "Low Tide",
        duration: "5:12",
        type: "track",
        plex_stream_url: "/api/plex/tracks/900001/2/stream",
      },
    ];
    render(<Harness releaseKey={41} tracks={tracks} showMatchMeta />);

    expect(screen.queryByText("by Another Artist")).toBeNull();
    expect(screen.getByRole("button", { name: "Preview Paper Kites" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Play Low Tide" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Play Harbor Lights" }));
    expect(FakeAudio.instances[FakeAudio.instances.length - 1].src).toBe("/api/plex/tracks/900001/0/stream");
    expect(screen.getByRole("button", { name: "Pause Harbor Lights" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Preview Paper Kites" }));
    expect(FakeAudio.instances[FakeAudio.instances.length - 1].src).toBe(
      "https://audio-ssl.itunes.apple.com/itunes-assets/h2.m4a",
    );

    const disc: VinylDiscSpec = {
      label: "Black",
      finish: "solid",
      base: "#111111",
      secondary: "#222222",
      labelColor: "#d4b47c",
    };
    const queue = buildAlbumPreviewQueue({
      releaseId: 900001,
      releaseTitle: "Demo Album",
      sides: [],
      tracklist: [
        ...tracks,
        { position: "4", title: "Elsewhere", duration: "1:00", type: "track", plex_stream_url: "/api/other" },
      ],
      discs: [disc],
      coverSrc: null,
      accentColor: "#d6a054",
    });
    expect(queue.map((q) => q.url)).toEqual([
      "/api/plex/tracks/900001/0/stream",
      "https://audio-ssl.itunes.apple.com/itunes-assets/h2.m4a",
      "/api/plex/tracks/900001/2/stream",
    ]);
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

  it("renders FloatingVinylPuck collapsed by default, expands leftward with controls and metadata, resets on close, and keeps radial progress & latched tuck badge", async () => {
    const user = userEvent.setup();
    const toggleCurrent = vi.fn();
    const onNext = vi.fn();
    const onJump = vi.fn();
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
        preview={makePreview({ isPlaying: true, progress: 0.5, currentTime: 15, duration: 30 })}
        hasNext
        onNext={onNext}
        canJump
        jumpLabel="Open Clair Obscur OST"
        onJump={onJump}
        onDismiss={onDismiss}
      />,
    );

    // Starts collapsed with tray controls non-focusable
    const puck = screen.getByTestId("floating-vinyl-puck");
    expect(puck).toHaveAttribute("data-playing-release", "301");
    expect(puck).toHaveAttribute("data-playing-disc", "0");
    expect(puck).toHaveAttribute("data-puck-state", "playing");
    expect(puck).toHaveAttribute("data-state", "open");
    expect(puck).toHaveAttribute("data-expanded", "false");
    expect(puck).toHaveAttribute("data-docked", "false");
    expect(puck.style.getPropertyValue("--puck-accent")).toBe("#9c4a6b");
    expect(puck).toHaveClass("floating-puck-pop-in");
    expect(container.querySelector(".now-playing-mini-spin")).toHaveAttribute(
      "data-spin-state",
      "running",
    );
    expect(screen.getByTestId("floating-puck-play-btn")).toHaveAttribute("tabindex", "-1");
    expect(screen.getByTestId("floating-puck-next-btn")).toHaveAttribute("tabindex", "-1");
    expect(screen.getByTestId("floating-puck-jump-btn")).toHaveAttribute("tabindex", "-1");
    expect(screen.getByTestId("floating-puck-tray-tuck-btn")).toHaveAttribute("tabindex", "-1");
    expect(screen.queryByTestId("floating-puck-stop-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-puck-dismiss-btn")).not.toBeInTheDocument();

    const progressRing = container.querySelector<SVGCircleElement>("[data-puck-progress]")!;
    expect(progressRing).not.toBeNull();
    const expectedCircumference = 2 * Math.PI * 26.5;
    expect(Number(progressRing.getAttribute("stroke-dashoffset"))).toBeCloseTo(
      expectedCircumference * 0.5,
      2,
    );

    // Tuck badge is visible while playing AND collapsed
    const playingTuckBadge = screen.getByTestId("floating-puck-tuck-btn");
    expect(playingTuckBadge).toHaveAttribute("aria-label", "Tuck mini player to edge");

    // Clicking vinyl expands leftward without calling toggleCurrent
    const toggleBtn = screen.getByTestId("floating-puck-toggle-btn");
    expect(toggleBtn.contains(playingTuckBadge)).toBe(false);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(toggleBtn).toHaveAttribute("aria-label", "Expand mini player");
    await user.click(toggleBtn);
    expect(toggleCurrent).not.toHaveBeenCalled();
    expect(puck).toHaveAttribute("data-expanded", "true");
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(toggleBtn).toHaveAttribute("aria-label", "Collapse mini player");
    expect(screen.queryByTestId("floating-puck-tuck-btn")).not.toBeInTheDocument();

    // Expanded strip shows metadata, timestamps, linear progress bar, and focusable controls
    expect(puck).toHaveTextContent("A1 · Lumiere");
    expect(puck).toHaveTextContent("LP 1 · Side A");
    expect(puck).toHaveTextContent("0:15 / 0:30");
    expect(screen.getByTestId("floating-puck-linear-progress").style.width).toBe("50%");
    const playBtn = screen.getByTestId("floating-puck-play-btn");
    const nextBtn = screen.getByTestId("floating-puck-next-btn");
    const jumpBtn = screen.getByTestId("floating-puck-jump-btn");
    const trayTuckBtn = screen.getByTestId("floating-puck-tray-tuck-btn");
    expect(playBtn).toHaveAttribute("tabindex", "0");
    expect(nextBtn).toHaveAttribute("tabindex", "0");
    expect(jumpBtn).toHaveAttribute("tabindex", "0");
    expect(trayTuckBtn).toHaveAttribute("tabindex", "0");

    await user.click(playBtn);
    expect(toggleCurrent).toHaveBeenCalledTimes(1);
    await user.click(nextBtn);
    expect(onNext).toHaveBeenCalledTimes(1);
    await user.click(jumpBtn);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(jumpBtn).toHaveAttribute("aria-label", "Open Clair Obscur OST");

    // Disabled Next & hidden Jump when !hasNext and !canJump
    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: false, progress: 0.75, currentTime: 22.5 })}
        hasNext={false}
        onNext={onNext}
        canJump={false}
        onJump={onJump}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByTestId("floating-puck-next-btn")).toBeDisabled();
    expect(screen.queryByTestId("floating-puck-jump-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-puck-tuck-btn")).not.toBeInTheDocument();
    expect(screen.getByTestId("floating-puck-play-btn")).toHaveAttribute(
      "aria-label",
      "Resume preview",
    );
    expect(screen.getByTestId("floating-puck-linear-progress").style.width).toBe("75%");

    // Collapsing while paused reveals corner tuck badge
    await user.click(screen.getByTestId("floating-puck-toggle-btn"));
    expect(puck).toHaveAttribute("data-expanded", "false");
    expect(container.querySelector(".now-playing-mini-spin")).toHaveAttribute(
      "data-spin-state",
      "paused",
    );
    const pausedTuckBadge = screen.getByTestId("floating-puck-tuck-btn");
    expect(toggleBtn.contains(pausedTuckBadge)).toBe(false);
    expect(onDismiss).not.toHaveBeenCalled();

    // Closing from collapsed paused latches tuck badge during slide-out and unmounts cleanly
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
    expect(screen.getByTestId("floating-puck-tuck-btn")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId("floating-vinyl-puck")).not.toBeInTheDocument(),
    );

    // Reopening after expand -> close resets expanded back to false
    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: true, progress: 0.2 })}
        hasNext
        onNext={onNext}
        onDismiss={onDismiss}
      />,
    );
    const reopenedPuck = screen.getByTestId("floating-vinyl-puck");
    expect(reopenedPuck).toHaveAttribute("data-expanded", "false");
    await user.click(screen.getByTestId("floating-puck-toggle-btn"));
    expect(reopenedPuck).toHaveAttribute("data-expanded", "true");

    rerender(
      <FloatingVinylPuck
        open={false}
        meta={null}
        preview={makePreview({ isPlaying: false, playingKey: null })}
        onDismiss={onDismiss}
      />,
    );
    // Closing from expanded never flashes collapsed corner tuck badge
    expect(screen.queryByTestId("floating-puck-tuck-btn")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId("floating-vinyl-puck")).not.toBeInTheDocument(),
    );

    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: true, progress: 0.1 })}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByTestId("floating-vinyl-puck")).toHaveAttribute("data-expanded", "false");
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

  it("renders live upright liquid FloatingVinylPuck and pushes impulses on expand, hover, swap, and non-stage flip", async () => {
    const pushSpy = vi.spyOn(liquidSim, "pushLiquidMotion").mockImplementation(() => {});
    const flipSpy = vi.spyOn(liquidSim, "flipLiquidSim").mockImplementation(() => {});
    const perfSpy = vi.spyOn(performance, "now");
    let nowMs = 1000;
    perfSpy.mockImplementation(() => nowMs);

    const liquidDisc1: VinylDiscSpec = {
      label: "Magenta Transparent, Blue Liquid Filled",
      finish: "liquid",
      base: "#a83878",
      secondary: "#2d5f94",
      tertiary: "#72a8db",
      labelColor: "#9cb89c",
    };
    const liquidDisc2: VinylDiscSpec = {
      ...liquidDisc1,
      label: "Clear With Black Liquid Fill (Oil Effect)",
      base: "#c4c9cf",
      secondary: "#121418",
      tertiary: "#3e4552",
    };
    const metaA = {
      releaseId: 777,
      releaseTitle: "Liquid LP",
      discIdx: 0,
      discCount: 2,
      disc: liquidDisc1,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Opening Ripple",
      coverSrc: null,
      accentColor: "#72a8db",
    };
    const metaB = { ...metaA, face: "back" as const, sideLabel: "Side B", position: "B1", title: "Flip Wave" };
    const metaC = { ...metaA, discIdx: 1, disc: liquidDisc2, face: "front" as const, sideLabel: "Side C", position: "C1", title: "Second Oil" };
    const preview: TrackPreviewState = {
      playingKey: "777:Side A:Opening Ripple:0",
      playingTitle: "Opening Ripple",
      isPlaying: true,
      isLoading: false,
      progress: 0.4,
      currentTime: 12,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const origAnimate = Element.prototype.animate;
    const calls: Array<{ getOnFinish: () => (() => void) | null }> = [];
    Element.prototype.animate = vi.fn(function () {
      let onfinish: (() => void) | null = null;
      calls.push({ getOnFinish: () => onfinish });
      return {
        cancel: vi.fn(),
        set onfinish(cb: (() => void) | null) {
          onfinish = cb;
        },
        get onfinish() {
          return onfinish;
        },
      } as unknown as Animation;
    }) as unknown as typeof Element.prototype.animate;

    try {
      const user = userEvent.setup();
      const { container, rerender } = render(
        <FloatingVinylPuck
          open
          meta={metaA}
          preview={preview}
          isViewingPlayingAlbum={false}
          onDismiss={vi.fn()}
        />,
      );

      // Liquid canvas renders upright (outer wrapper omits .now-playing-mini-spin, keeps data-spin-state)
      const canvas = container.querySelector<HTMLCanvasElement>(".vinyl-liquid-canvas");
      expect(canvas).not.toBeNull();
      expect(canvas?.getAttribute("width")).toBe("144");
      expect(canvas?.getAttribute("height")).toBe("144");
      const spinWrapper = container.querySelector<HTMLElement>("[data-spin-state]");
      expect(spinWrapper).toHaveAttribute("data-spin-state", "running");
      expect(spinWrapper).not.toHaveClass("now-playing-mini-spin");

      // Expand / collapse toggle pushes opposing slosh impulses
      const toggleBtn = screen.getByTestId("floating-puck-toggle-btn");
      await user.click(toggleBtn);
      expect(pushSpy).toHaveBeenLastCalledWith("777-0", {
        discAccelX: -6.5,
        discAccelY: 0,
        kickX: -1.3,
      });
      await user.click(toggleBtn);
      expect(pushSpy).toHaveBeenLastCalledWith("777-0", {
        discAccelX: 6.5,
        discAccelY: 0,
        kickX: 1.3,
      });

      // Hover pointerMove pushes throttled velocity impulse + tiltDeg
      fireEvent.pointerLeave(toggleBtn);
      pushSpy.mockClear();
      const emitPointerMove = (clientX: number, clientY: number) => {
        const evt = new MouseEvent("pointermove", { bubbles: true, cancelable: true, clientX, clientY });
        toggleBtn.dispatchEvent(evt);
      };
      emitPointerMove(100, 100);
      nowMs = 1032;
      emitPointerMove(132, 116);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(pushSpy).toHaveBeenCalledWith("777-0", {
        discAccelX: 3.8,
        discAccelY: 1.9,
        tiltDeg: 2.5,
      });
      fireEvent.pointerLeave(toggleBtn);
      expect(pushSpy).toHaveBeenLastCalledWith("777-0", {
        discAccelX: 0,
        discAccelY: 0,
        tiltDeg: 0,
      });

      // Flip when NOT viewing playing album flips the liquid sim once at midpoint
      rerender(
        <FloatingVinylPuck
          open
          meta={metaB}
          preview={preview}
          isViewingPlayingAlbum={false}
          onDismiss={vi.fn()}
        />,
      );
      expect(calls).toHaveLength(1);
      act(() => calls[0].getOnFinish()?.());
      expect(flipSpy).toHaveBeenCalledTimes(1);
      expect(flipSpy).toHaveBeenCalledWith("777-0", 1, true);
      act(() => calls[1].getOnFinish()?.());

      // Flip when viewing playing album skips flipLiquidSim (VinylStage owns the flip)
      flipSpy.mockClear();
      rerender(
        <FloatingVinylPuck
          open
          meta={metaA}
          preview={preview}
          isViewingPlayingAlbum
          onDismiss={vi.fn()}
        />,
      );
      act(() => calls[2].getOnFinish()?.());
      expect(flipSpy).not.toHaveBeenCalled();
      act(() => calls[3].getOnFinish()?.());

      // Disc swap pushes horizontal slosh impulse onto the incoming liquid disc
      pushSpy.mockClear();
      rerender(
        <FloatingVinylPuck
          open
          meta={metaC}
          preview={preview}
          isViewingPlayingAlbum={false}
          onDismiss={vi.fn()}
        />,
      );
      act(() => calls[4].getOnFinish()?.());
      expect(pushSpy).toHaveBeenCalledWith("777-1", {
        discAccelX: -7.5,
        discAccelY: 0,
        kickX: -1.5,
      });
      act(() => calls[5].getOnFinish()?.());
    } finally {
      Element.prototype.animate = origAnimate;
      pushSpy.mockRestore();
      flipSpy.mockRestore();
      perfSpy.mockRestore();
    }
  });

  it("unifies center icon badge styling across loading, paused, expanded, and hover-expand states", async () => {
    const user = userEvent.setup();
    const disc: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#15120f",
      finish: "translucent",
    };
    const meta = {
      releaseId: 888,
      releaseTitle: "Badge Test LP",
      discIdx: 0,
      discCount: 1,
      disc,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Opening",
      coverSrc: null,
      accentColor: "#d6a054",
    };
    const basePreview: TrackPreviewState = {
      playingKey: "888:Side A:Opening:0",
      playingTitle: "Opening",
      isPlaying: true,
      isLoading: false,
      progress: 0.4,
      currentTime: 12,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const { rerender } = render(
      <FloatingVinylPuck open meta={meta} preview={basePreview} onDismiss={vi.fn()} />,
    );
    const toggleBtn = screen.getByTestId("floating-puck-toggle-btn");
    const getBadge = () => toggleBtn.querySelector<HTMLElement>("span[aria-hidden='true'] > span")!;

    // Playing + collapsed: unobstructed at rest (opacity-0), fades in on hover with unified dark ring badge
    const collapsedPlayingBadge = getBadge();
    expect(collapsedPlayingBadge).toHaveClass("bg-[#15120f]/90");
    expect(collapsedPlayingBadge).toHaveClass("ring-[var(--puck-accent)]");
    expect(collapsedPlayingBadge).toHaveClass("text-[var(--puck-accent)]");
    expect(collapsedPlayingBadge).toHaveClass("opacity-0");
    expect(collapsedPlayingBadge).toHaveClass("group-hover:opacity-100");
    expect(toggleBtn.innerHTML).not.toContain("/82");

    // Playing + expanded: always visible (not opacity-0) with unified badge
    await user.click(toggleBtn);
    const expandedPlayingBadge = getBadge();
    expect(expandedPlayingBadge).toHaveClass("bg-[#15120f]/90");
    expect(expandedPlayingBadge).toHaveClass("ring-[var(--puck-accent)]");
    expect(expandedPlayingBadge).toHaveClass("text-[var(--puck-accent)]");
    expect(expandedPlayingBadge).toHaveClass("opacity-95");
    expect(expandedPlayingBadge).not.toHaveClass("opacity-0");
    expect(toggleBtn.innerHTML).not.toContain("/82");

    // Paused + expanded: still shows unified visible retract badge
    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={{ ...basePreview, isPlaying: false }}
        onDismiss={vi.fn()}
      />,
    );
    const expandedPausedBadge = getBadge();
    expect(expandedPausedBadge).toHaveClass("bg-[#15120f]/90");
    expect(expandedPausedBadge).toHaveClass("ring-[var(--puck-accent)]");
    expect(expandedPausedBadge).toHaveClass("opacity-95");
    expect(expandedPausedBadge).not.toHaveClass("opacity-0");

    // Loading: unified badge with full ring (no /70 modifier)
    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={{ ...basePreview, isLoading: true }}
        onDismiss={vi.fn()}
      />,
    );
    const loadingBadge = getBadge();
    expect(loadingBadge).toHaveClass("bg-[#15120f]/90");
    expect(loadingBadge).toHaveClass("ring-[var(--puck-accent)]");
    expect(loadingBadge).toHaveClass("text-[var(--puck-accent)]");
    expect(toggleBtn.innerHTML).not.toContain("/70");
  });

  it("drags across quadrants to snap to all 4 corners, mirrors left corners, persists storage, and keeps small taps working", () => {
    window.localStorage.setItem(PUCK_CORNER_STORAGE_KEY, "invalid-corner");
    expect(readSavedPuckCorner()).toBe("bottom-right");
    window.localStorage.removeItem(PUCK_CORNER_STORAGE_KEY);

    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;
    const origPointerEvent = window.PointerEvent;
    class TestPointerEvent extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? "mouse";
      }
    }
    vi.stubGlobal("PointerEvent", TestPointerEvent);
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });

    const disc: VinylDiscSpec = {
      label: "Cobalt Blue",
      base: "#244a8c",
      secondary: "#628fd4",
      labelColor: "#d4dce8",
      finish: "solid",
    };
    const meta = {
      releaseId: 901,
      releaseTitle: "Drag Test LP",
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
    const preview: TrackPreviewState = {
      playingKey: "901:Side A:Track One:0",
      playingTitle: "Track One",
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
    const onCornerChange = vi.fn();

    try {
      render(
        <FloatingVinylPuck
          open
          meta={meta}
          preview={preview}
          onDismiss={vi.fn()}
          onCornerChange={onCornerChange}
        />,
      );
      const puck = screen.getByTestId("floating-vinyl-puck");
      const toggleBtn = screen.getByTestId("floating-puck-toggle-btn");
      expect(puck).toHaveAttribute("data-corner", "bottom-right");
      expect(puck).toHaveAttribute("data-dragging", "false");
      expect(puck).not.toHaveClass("flex-row-reverse");
      expect(puck.style.getPropertyValue("--puck-exit-x")).toBe("76px");

      const mockOriginRect = (corner: string) => {
        const left = corner.endsWith("-left") ? 28 : 1198;
        const top = corner.startsWith("top-") ? 28 : 818;
        return () => ({
          left,
          top,
          right: left + 54,
          bottom: top + 54,
          width: 54,
          height: 54,
          x: left,
          y: top,
          toJSON: () => {},
        });
      };

      const dragTo = (fromCorner: string, startX: number, startY: number, endX: number, endY: number, expectedCorner: string) => {
        vi.spyOn(toggleBtn, "getBoundingClientRect").mockImplementation(mockOriginRect(fromCorner));
        fireEvent.pointerDown(toggleBtn, { button: 0, clientX: startX, clientY: startY });
        fireEvent.pointerMove(window, { clientX: endX, clientY: endY });
        expect(puck).toHaveAttribute("data-dragging", "true");
        const dropTarget = screen.getByTestId("floating-puck-drop-target");
        expect(dropTarget).toHaveAttribute("data-corner", expectedCorner);
        fireEvent.pointerUp(window, { clientX: endX, clientY: endY });
        // Immediately following synthetic click must NOT expand the puck
        fireEvent.click(toggleBtn);
        expect(puck).toHaveAttribute("data-expanded", "false");
        expect(puck).toHaveAttribute("data-dragging", "false");
        expect(screen.queryByTestId("floating-puck-drop-target")).not.toBeInTheDocument();
        expect(puck).toHaveAttribute("data-corner", expectedCorner);
        expect(window.localStorage.getItem(PUCK_CORNER_STORAGE_KEY)).toBe(expectedCorner);
        expect(onCornerChange).toHaveBeenLastCalledWith(expectedCorner);
        expect(readSavedPuckCorner()).toBe(expectedCorner);
        const isLeft = expectedCorner.endsWith("-left");
        if (isLeft) {
          expect(puck).toHaveClass("flex-row-reverse");
          expect(puck.style.getPropertyValue("--puck-exit-x")).toBe("-76px");
        } else {
          expect(puck).not.toHaveClass("flex-row-reverse");
          expect(puck.style.getPropertyValue("--puck-exit-x")).toBe("76px");
        }
      };

      dragTo("bottom-right", 1225, 845, 100, 100, "top-left");
      dragTo("top-left", 55, 55, 1180, 100, "top-right");
      dragTo("top-right", 1225, 55, 100, 800, "bottom-left");
      dragTo("bottom-left", 55, 845, 1180, 800, "bottom-right");

      // Small pointer jitter (< 6px) must NOT drag and must toggle expand on click
      vi.spyOn(toggleBtn, "getBoundingClientRect").mockImplementation(mockOriginRect("bottom-right"));
      onCornerChange.mockClear();
      fireEvent.pointerDown(toggleBtn, { button: 0, clientX: 1225, clientY: 845 });
      fireEvent.pointerMove(window, { clientX: 1228, clientY: 842 });
      expect(puck).toHaveAttribute("data-dragging", "false");
      expect(screen.queryByTestId("floating-puck-drop-target")).not.toBeInTheDocument();
      fireEvent.pointerUp(window, { clientX: 1228, clientY: 842 });
      fireEvent.click(toggleBtn);
      expect(onCornerChange).not.toHaveBeenCalled();
      expect(puck).toHaveAttribute("data-expanded", "true");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origInnerW, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origInnerH, configurable: true });
      if (origPointerEvent === undefined) {
        delete (window as { PointerEvent?: typeof PointerEvent }).PointerEvent;
      } else {
        Object.defineProperty(window, "PointerEvent", { value: origPointerEvent, configurable: true });
      }
    }
  });

  it("reads, clamps, persists, and falls back preview volume settings cleanly", () => {
    window.localStorage.clear();
    expect(readSavedPreviewVolume()).toEqual({ volume: 1, muted: false });
    expect(volumeToGain(0)).toBe(0);
    expect(volumeToGain(1)).toBe(1);
    expect(volumeToGain(0.5)).toBeCloseTo(Math.pow(0.5, 1.6), 6);

    writeSavedPreviewVolume({ volume: 0.42, muted: true });
    expect(JSON.parse(window.localStorage.getItem(PREVIEW_VOLUME_STORAGE_KEY) ?? "{}")).toEqual({
      volume: 0.42,
      muted: true,
    });
    expect(readSavedPreviewVolume()).toEqual({ volume: 0.42, muted: true });

    window.localStorage.setItem(PREVIEW_VOLUME_STORAGE_KEY, JSON.stringify({ volume: 2.5, muted: false }));
    expect(readSavedPreviewVolume()).toEqual({ volume: 1, muted: false });

    window.localStorage.setItem(PREVIEW_VOLUME_STORAGE_KEY, JSON.stringify({ volume: -0.3, muted: "bad" }));
    expect(readSavedPreviewVolume()).toEqual({ volume: 0, muted: false });

    window.localStorage.setItem(PREVIEW_VOLUME_STORAGE_KEY, "{not-valid-json");
    expect(readSavedPreviewVolume()).toEqual({ volume: 1, muted: false });

    const origUA = navigator.userAgent;
    const origPlatform = navigator.platform;
    const origTouch = navigator.maxTouchPoints;
    try {
      Object.defineProperty(navigator, "userAgent", { value: "iPhone OS 18", configurable: true });
      expect(detectAudioVolumeSupport()).toBe(false);
      Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 Macintosh", configurable: true });
      Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
      Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
      expect(detectAudioVolumeSupport()).toBe(false);
    } finally {
      Object.defineProperty(navigator, "userAgent", { value: origUA, configurable: true });
      Object.defineProperty(navigator, "platform", { value: origPlatform, configurable: true });
      Object.defineProperty(navigator, "maxTouchPoints", { value: origTouch, configurable: true });
    }
  });

  it("decouples fade envelope from master gain, handles mute/unmute, and restores saved volume on mount", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const raf = new FakeRafController();
    raf.install();
    const user = userEvent.setup();

    writeSavedPreviewVolume({ volume: 0.5, muted: false });
    const halfGain = volumeToGain(0.5);

    function VolumeHarness() {
      const preview = useTrackPreviewAudio(91, false, {
        autoAdvanceGapMs: 0,
        onTrackEnded: (endedKey) =>
          endedKey === "k1"
            ? { key: "k2", url: SAMPLE_TRACKS[1].preview_url!, title: SAMPLE_TRACKS[1].title }
            : null,
      });
      const { volume, muted } = usePreviewVolume(preview);
      return (
        <div>
          <button
            type="button"
            onClick={() => preview.toggleTrack("k1", SAMPLE_TRACKS[0].preview_url!, "Track 1")}
          >
            Play K1
          </button>
          <button type="button" onClick={() => preview.setVolume?.(0.4)}>
            Set 40
          </button>
          <button type="button" onClick={() => preview.setVolume?.(0)}>
            Set 0
          </button>
          <button type="button" onClick={() => preview.setVolume?.(0.5)}>
            Set 50
          </button>
          <button type="button" onClick={() => preview.toggleMute?.()}>
            Toggle Mute
          </button>
          <span data-testid="vol">{volume}</span>
          <span data-testid="muted">{String(muted)}</span>
        </div>
      );
    }

    render(<VolumeHarness />);
    expect(screen.getByTestId("vol")).toHaveTextContent("0.5");
    expect(screen.getByTestId("muted")).toHaveTextContent("false");

    // Initial fade-in caps at volumeToGain(0.5)
    await user.click(screen.getByRole("button", { name: "Play K1" }));
    const audio = FakeAudio.instances[0];
    expect(audio.muted).toBe(false);
    expect(audio.volume).toBe(0);
    act(() => raf.advance(500, 100));
    expect(audio.volume).toBeCloseTo(halfGain, 3);

    // Tail fade scales by master gain instead of jumping toward 1.0
    act(() => {
      audio.currentTime = 29.4;
      audio.emit("timeupdate");
    });
    expect(audio.volume).toBeCloseTo(0.5 * halfGain, 2);

    // Auto-advance fades in capped at volumeToGain(0.5)
    act(() => {
      audio.emit("ended");
    });
    await waitFor(() => expect(audio.src).toContain("/a2.m4a"));
    act(() => raf.advance(500, 100));
    expect(audio.volume).toBeCloseTo(halfGain, 3);

    // Mute sets audio.muted=true and volume=0; unmute restores prior non-zero volume
    await user.click(screen.getByRole("button", { name: "Toggle Mute" }));
    expect(audio.muted).toBe(true);
    expect(audio.volume).toBe(0);
    expect(readSavedPreviewVolume()).toEqual({ volume: 0.5, muted: true });

    // Setting positive volume while muted auto-unmutes and updates audio live
    await user.click(screen.getByRole("button", { name: "Set 40" }));
    expect(audio.muted).toBe(false);
    expect(audio.volume).toBeCloseTo(volumeToGain(0.4), 3);
    expect(readSavedPreviewVolume()).toEqual({ volume: 0.4, muted: false });

    // Setting volume to 0 and toggling mute restores last non-zero volume (0.4)
    await user.click(screen.getByRole("button", { name: "Set 0" }));
    expect(audio.volume).toBe(0);
    await user.click(screen.getByRole("button", { name: "Toggle Mute" }));
    expect(screen.getByTestId("vol")).toHaveTextContent("0.4");
    expect(audio.volume).toBeCloseTo(volumeToGain(0.4), 3);

    // Live setVolume during active pause/resume keeps fade envelope capped at new master gain
    await user.click(screen.getByRole("button", { name: "Set 50" }));
    expect(audio.volume).toBeCloseTo(halfGain, 3);
    await user.click(screen.getByRole("button", { name: "Play K1" }));
    const audio2 = FakeAudio.instances[1];
    act(() => raf.advance(500, 100));
    expect(audio2.volume).toBeCloseTo(halfGain, 3);
  });

  it("supports mouse, touch, wheel, M shortcut, corner placement, and iOS mute-only volume UI on FloatingVinylPuck", async () => {
    const origPointerEvent = window.PointerEvent;
    class TestPointerEvent extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? "mouse";
      }
    }
    vi.stubGlobal("PointerEvent", TestPointerEvent);

    const disc: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#15120f",
      finish: "translucent",
    };
    const meta = {
      releaseId: 950,
      releaseTitle: "Volume UI LP",
      discIdx: 0,
      discCount: 1,
      disc,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Level Check",
      coverSrc: null,
      accentColor: "#d6a054",
    };
    const setVolume = vi.fn();
    const toggleMute = vi.fn();
    const makePreview = (overrides: Partial<TrackPreviewState> = {}): TrackPreviewState => ({
      playingKey: "950:Side A:Level Check:0",
      playingTitle: "Level Check",
      isPlaying: true,
      isLoading: false,
      progress: 0.3,
      currentTime: 9,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
      volume: 0.6,
      muted: false,
      volumeSupported: true,
      setVolume,
      toggleMute,
      ...overrides,
    });

    try {
      const { rerender } = render(
        <div>
          <input data-testid="search-input" type="text" />
          <FloatingVinylPuck
            open
            corner="bottom-right"
            meta={meta}
            preview={makePreview()}
            onDismiss={vi.fn()}
          />
        </div>,
      );

      // Expand puck
      fireEvent.click(screen.getByTestId("floating-puck-toggle-btn"));
      const volumeBtn = screen.getByTestId("floating-puck-volume-btn");
      const popover = screen.getByTestId("floating-puck-volume-popover");
      const slider = screen.getByTestId("floating-puck-volume-slider");
      const popoverMuteBtn = screen.getByTestId("floating-puck-popover-mute-btn");

      // Closed by default with aria-hidden and non-focusable controls
      expect(popover).toHaveAttribute("data-open", "false");
      expect(popover).toHaveAttribute("aria-hidden", "true");
      expect(slider).toHaveAttribute("tabindex", "-1");
      expect(popoverMuteBtn).toHaveAttribute("tabindex", "-1");

      // Mouse hover opens popover upward on bottom-right corner
      fireEvent.pointerEnter(volumeBtn, { pointerType: "mouse" });
      expect(popover).toHaveAttribute("data-open", "true");
      expect(popover).toHaveAttribute("aria-hidden", "false");
      expect(popover).toHaveAttribute("data-placement", "top");
      expect(slider).toHaveAttribute("tabindex", "0");
      expect(popoverMuteBtn).toHaveAttribute("tabindex", "0");
      expect(screen.getByTestId("floating-puck-volume-pct")).toHaveTextContent("60%");

      // Slider change invokes setVolume
      fireEvent.change(slider, {
        target: { value: "35" },
      });
      expect(setVolume).toHaveBeenCalledWith(0.35);

      // Wheel nudges volume by ±0.05
      fireEvent.wheel(volumeBtn, { deltaY: -100 });
      expect(setVolume).toHaveBeenLastCalledWith(0.65);
      fireEvent.wheel(popover, { deltaY: 100 });
      expect(setVolume).toHaveBeenLastCalledWith(0.55);

      // Mouse click toggles mute immediately
      fireEvent.pointerDown(volumeBtn, { pointerType: "mouse" });
      fireEvent.click(volumeBtn, { detail: 1 });
      expect(toggleMute).toHaveBeenCalledTimes(1);

      // Global M shortcut toggles mute, ignored inside <input>
      const input = screen.getByTestId("search-input");
      fireEvent.keyDown(input, { key: "m" });
      expect(toggleMute).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(window, { key: "M" });
      expect(toggleMute).toHaveBeenCalledTimes(2);

      // Top corner flips popover downward
      rerender(
        <div>
          <input data-testid="search-input" type="text" />
          <FloatingVinylPuck
            open
            corner="top-right"
            meta={meta}
            preview={makePreview()}
            onDismiss={vi.fn()}
          />
        </div>,
      );
      expect(screen.getByTestId("floating-puck-volume-popover")).toHaveAttribute(
        "data-placement",
        "bottom",
      );

      // Close popover via outside pointerdown
      fireEvent.pointerDown(document.body);
      expect(popover).toHaveAttribute("data-open", "false");
      expect(popover).toHaveAttribute("aria-hidden", "true");
      expect(slider).toHaveAttribute("tabindex", "-1");
      expect(popoverMuteBtn).toHaveAttribute("tabindex", "-1");

      // Touch model: 1st tap opens popover without muting; 2nd tap closes popover without muting; popover mute button toggles mute
      toggleMute.mockClear();
      fireEvent.pointerDown(volumeBtn, { pointerType: "touch" });
      fireEvent.click(volumeBtn, { detail: 1 });
      expect(toggleMute).not.toHaveBeenCalled();
      expect(popover).toHaveAttribute("data-open", "true");
      expect(popover).toHaveAttribute("aria-hidden", "false");
      expect(slider).toHaveAttribute("tabindex", "0");
      expect(popoverMuteBtn).toHaveAttribute("tabindex", "0");

      fireEvent.click(popoverMuteBtn);
      expect(toggleMute).toHaveBeenCalledTimes(1);

      fireEvent.pointerDown(volumeBtn, { pointerType: "touch" });
      fireEvent.click(volumeBtn, { detail: 1 });
      expect(toggleMute).toHaveBeenCalledTimes(1);
      expect(popover).toHaveAttribute("data-open", "false");
      expect(popover).toHaveAttribute("aria-hidden", "true");
      expect(slider).toHaveAttribute("tabindex", "-1");
      expect(popoverMuteBtn).toHaveAttribute("tabindex", "-1");

      // Collapsing puck closes popover
      fireEvent.pointerDown(volumeBtn, { pointerType: "touch" });
      fireEvent.click(volumeBtn, { detail: 1 });
      expect(popover).toHaveAttribute("data-open", "true");
      fireEvent.click(screen.getByTestId("floating-puck-toggle-btn"));
      expect(popover).toHaveAttribute("data-open", "false");
      expect(popover).toHaveAttribute("aria-hidden", "true");

      // iOS / read-only volume: click toggles mute immediately and never renders popover
      fireEvent.click(screen.getByTestId("floating-puck-toggle-btn"));
      rerender(
        <div>
          <input data-testid="search-input" type="text" />
          <FloatingVinylPuck
            open
            corner="bottom-right"
            meta={meta}
            preview={makePreview({ volumeSupported: false })}
            onDismiss={vi.fn()}
          />
        </div>,
      );
      toggleMute.mockClear();
      const iosBtn = screen.getByTestId("floating-puck-volume-btn");
      expect(iosBtn).toHaveAttribute("aria-label", "Mute preview");
      fireEvent.pointerEnter(iosBtn, { pointerType: "mouse" });
      expect(screen.queryByTestId("floating-puck-volume-popover")).not.toBeInTheDocument();
      fireEvent.pointerDown(iosBtn, { pointerType: "touch" });
      fireEvent.click(iosBtn, { detail: 1 });
      expect(toggleMute).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("floating-puck-volume-popover")).not.toBeInTheDocument();
    } finally {
      if (origPointerEvent === undefined) {
        delete (window as { PointerEvent?: typeof PointerEvent }).PointerEvent;
      } else {
        Object.defineProperty(window, "PointerEvent", { value: origPointerEvent, configurable: true });
      }
    }
  });

  it("renders optical disc for CDs and static cover-art medallion for non-disc media in FloatingVinylPuck", () => {
    const preview: TrackPreviewState = {
      playingKey: "p1",
      playingTitle: "Track 1",
      isPlaying: true,
      isLoading: false,
      currentTime: 5,
      duration: 30,
      progress: 0.16,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const cdDisc: VinylDiscSpec = {
      label: "Compact Disc",
      finish: "metallic",
      base: "#b9bfc7",
      secondary: "#e2e6ec",
      labelColor: "#d9dde2",
      optical: true,
    };
    const { container, rerender } = render(
      <FloatingVinylPuck
        open
        meta={{
          releaseId: 901,
          releaseTitle: "Two Disc CD",
          discIdx: 0,
          discCount: 2,
          disc: cdDisc,
          face: "front",
          sideLabel: "CD 1",
          position: "1-1",
          title: "Overture",
          coverSrc: "https://example.com/cd.jpg",
          accentColor: "#d6a054",
          hasDisc: true,
          unit: "CD",
        }}
        preview={preview}
        onDismiss={vi.fn()}
      />,
    );

    expect(container.querySelector('svg[data-finish="optical"]')).toBeInTheDocument();
    expect(container.querySelector('[data-spin-state="running"]')).toBeInTheDocument();
    expect(screen.getByTestId("floating-puck-meta-label")).toHaveTextContent("CD 1");
    expect(screen.getByTestId("floating-puck-meta-label")).not.toHaveTextContent("CD 1 · CD 1");
    expect(screen.getByTestId("floating-puck-meta-label")).not.toHaveTextContent("LP 1");

    // 2xCD track on disc 2 with empty sideLabel still displays "CD 2"
    rerender(
      <FloatingVinylPuck
        open
        meta={{
          releaseId: 901,
          releaseTitle: "Two Disc CD",
          discIdx: 1,
          discCount: 2,
          disc: cdDisc,
          face: "front",
          sideLabel: "",
          position: "2-1",
          title: "Encore",
          coverSrc: "https://example.com/cd.jpg",
          accentColor: "#d6a054",
          hasDisc: true,
          unit: "CD",
        }}
        preview={preview}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByTestId("floating-puck-meta-label")).toHaveTextContent("CD 2");
    expect(screen.getByTestId("floating-puck-meta-label")).not.toHaveTextContent("Two Disc CD");

    // A CD packed with an LP is named by its medium, not "LP 2"
    rerender(
      <FloatingVinylPuck
        open
        meta={{
          releaseId: 902,
          releaseTitle: "LP And CD",
          discIdx: 1,
          discCount: 2,
          disc: { ...cdDisc, medium: "CD" },
          face: "front",
          sideLabel: "CD",
          position: "CD-1",
          title: "Bonus Demo",
          coverSrc: "https://example.com/cd.jpg",
          accentColor: "#d6a054",
          hasDisc: true,
          unit: "LP",
        }}
        preview={preview}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByTestId("floating-puck-meta-label").textContent).toBe("CD");

    const cassetteDisc: VinylDiscSpec = {
      label: "Cassette",
      finish: "black",
      base: "#1a1816",
      secondary: "#3d3730",
      labelColor: "#d8c5a1",
    };
    rerender(
      <FloatingVinylPuck
        open
        meta={{
          releaseId: 902,
          releaseTitle: "Night Tape",
          discIdx: 0,
          discCount: 2,
          disc: cassetteDisc,
          face: "front",
          sideLabel: "Side A",
          position: "A1",
          title: "Intro Tape",
          coverSrc: "https://example.com/tape.jpg",
          accentColor: "#d6a054",
          hasDisc: false,
          unit: "Cassette",
        }}
        preview={preview}
        onDismiss={vi.fn()}
      />,
    );

    const coverBadge = screen.getByTestId("floating-puck-cover-art");
    expect(coverBadge).toHaveAttribute("data-puck-media", "cover");
    expect(coverBadge).toHaveAttribute("data-spin-state", "static");
    expect(coverBadge.className).not.toContain("now-playing-mini-spin");
    expect(container.querySelector("svg[data-finish]")).toBeNull();
    const img = coverBadge.querySelector("img");
    expect(img).toHaveAttribute("src", "https://example.com/tape.jpg");
    expect(screen.getByTestId("floating-puck-meta-label")).toHaveTextContent("Cassette 1 · Side A");
    expect(screen.getByTestId("floating-puck-meta-label")).not.toHaveTextContent("LP 1");

    // Broken cover falls back to icon without crashing
    fireEvent.error(img!);
    expect(coverBadge.querySelector("img")).toBeNull();
    expect(coverBadge.querySelector("svg")).toBeInTheDocument();

    // buildAlbumPreviewQueue propagates hasDisc and unit onto queued metadata
    const queue = buildAlbumPreviewQueue({
      releaseId: 902,
      releaseTitle: "Night Tape",
      sides: [],
      tracklist: [
        {
          position: "A1",
          type: "track",
          title: "Intro Tape",
          duration: "2:00",
          preview_url: "https://audio-ssl.itunes.apple.com/tape.m4a",
        },
      ],
      discs: [cassetteDisc],
      coverSrc: "https://example.com/tape.jpg",
      accentColor: "#d6a054",
      isVinyl: false,
      hasDisc: false,
      unit: "Cassette",
    });
    expect(queue).toHaveLength(1);
    expect(queue[0].meta.hasDisc).toBe(false);
    expect(queue[0].meta.unit).toBe("Cassette");
  });

  it("tucks to edge pull-tab while playing or paused, restores exact play state, mirrors left corners, and persists vinyl_puck_docked_v1", async () => {
    const user = userEvent.setup();
    const toggleCurrent = vi.fn();
    const stop = vi.fn();
    const onDismiss = vi.fn();
    const disc: VinylDiscSpec = {
      label: "Cobalt Translucent",
      base: "#244a8c",
      secondary: "#628fd4",
      labelColor: "#15120f",
      finish: "translucent",
    };
    const meta = {
      releaseId: 777,
      releaseTitle: "Harbor Echoes",
      discIdx: 0,
      discCount: 1,
      disc,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Evening Bell",
      coverSrc: null,
      accentColor: "#89b4c4",
    };
    const makePreview = (overrides: Partial<TrackPreviewState>): TrackPreviewState => ({
      playingKey: "777:Side A:Evening Bell:0",
      playingTitle: "Evening Bell",
      isPlaying: true,
      isLoading: false,
      progress: 0.4,
      currentTime: 12,
      duration: 30,
      errorKey: null,
      toggleTrack: vi.fn(),
      toggleCurrent,
      stop,
      ...overrides,
    });

    // Storage helpers round-trip safely
    expect(readSavedPuckDocked()).toBe(false);
    writeSavedPuckDocked(true);
    expect(window.localStorage.getItem(PUCK_DOCKED_STORAGE_KEY)).toBe("1");
    expect(readSavedPuckDocked()).toBe(true);
    writeSavedPuckDocked(false);
    expect(readSavedPuckDocked()).toBe(false);

    // 1. Tucking while playing keeps the real spinning disc half-tucked with peek chevron (no separate edge tab)
    const { container, rerender, unmount } = render(
      <FloatingVinylPuck open meta={meta} preview={makePreview({ isPlaying: true })} onDismiss={onDismiss} />,
    );
    const puck = screen.getByTestId("floating-vinyl-puck");
    const toggleBtn = screen.getByTestId("floating-puck-toggle-btn");
    const dockShell = puck.parentElement as HTMLElement;
    expect(puck).toHaveAttribute("data-docked", "false");
    expect(dockShell).toHaveAttribute("data-docked", "false");
    expect(dockShell).not.toHaveAttribute("aria-hidden");
    expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-puck-peek-chevron")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("floating-puck-tuck-btn"));
    expect(stop).not.toHaveBeenCalled();
    expect(toggleCurrent).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(puck).toHaveAttribute("data-docked", "true");
    expect(puck).toHaveAttribute("data-puck-state", "playing");
    expect(dockShell).toHaveAttribute("data-docked", "true");
    expect(dockShell).toHaveAttribute("data-side", "right");
    expect(dockShell).not.toHaveAttribute("aria-hidden");
    expect(toggleBtn).toHaveAttribute("data-docked", "true");
    expect(toggleBtn).toHaveAttribute("data-side", "right");
    expect(toggleBtn).toHaveAttribute("data-corner", "bottom-right");
    expect(toggleBtn).toHaveAttribute("data-puck-state", "playing");
    expect(toggleBtn).toHaveAttribute("aria-label", "Show mini player");
    expect(toggleBtn).not.toHaveAttribute("aria-expanded");
    expect(toggleBtn).not.toHaveAttribute("tabindex", "-1");
    expect(toggleBtn).toHaveClass("cursor-pointer");
    expect(toggleBtn).not.toHaveClass("hover:scale-[1.03]");
    expect(container.querySelector(".now-playing-mini-spin")).toHaveAttribute(
      "data-spin-state",
      "running",
    );
    expect(screen.queryByTestId("floating-puck-tuck-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();
    expect(window.localStorage.getItem(PUCK_DOCKED_STORAGE_KEY)).toBe("1");

    const rightChevron = screen.getByTestId("floating-puck-peek-chevron");
    expect(rightChevron).toHaveClass("left-[4px]");
    expect(rightChevron.querySelector("svg")).toHaveClass("lucide-chevron-left");

    // Dragging is disabled while docked
    fireEvent.pointerDown(toggleBtn, { pointerId: 1, button: 0, clientX: 1250, clientY: 840, pointerType: "mouse" });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(puck).toHaveAttribute("data-dragging", "false");
    expect(screen.queryByTestId("floating-puck-drop-target")).not.toBeInTheDocument();
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(puck).toHaveAttribute("data-corner", "bottom-right");

    // Clicking the peeking half-disc restores puck still playing without expanding the tray
    await user.click(toggleBtn);
    expect(toggleCurrent).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(puck).toHaveAttribute("data-docked", "false");
    expect(puck).toHaveAttribute("data-expanded", "false");
    expect(puck).toHaveAttribute("data-puck-state", "playing");
    expect(toggleBtn).toHaveAttribute("data-docked", "false");
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(toggleBtn).toHaveAttribute("aria-label", "Expand mini player");
    expect(screen.queryByTestId("floating-puck-peek-chevron")).not.toBeInTheDocument();
    expect(window.localStorage.getItem(PUCK_DOCKED_STORAGE_KEY)).toBe("0");

    // Dragging works again once restored (and consumes the post-drag suppressed click)
    fireEvent.pointerDown(toggleBtn, { pointerId: 2, button: 0, clientX: 1220, clientY: 840, pointerType: "mouse" });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 1200, clientY: 840 });
    expect(puck).toHaveAttribute("data-dragging", "true");
    expect(screen.getByTestId("floating-puck-drop-target")).toBeInTheDocument();
    fireEvent.pointerCancel(window, { pointerId: 2, clientX: 1220, clientY: 840 });
    expect(puck).toHaveAttribute("data-dragging", "false");
    fireEvent.click(toggleBtn);
    expect(puck).toHaveAttribute("data-expanded", "false");

    // 2. Loading state also keeps peek chevron on the exposed half (no separate edge tab)
    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: false, isLoading: true })}
        onDismiss={onDismiss}
      />,
    );
    await user.click(screen.getByTestId("floating-puck-tuck-btn"));
    expect(puck).toHaveAttribute("data-docked", "true");
    expect(screen.getByTestId("floating-puck-peek-chevron")).toBeInTheDocument();
    expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("floating-puck-toggle-btn"));
    expect(puck).toHaveAttribute("data-docked", "false");

    // 3. Expanded tray tuck button collapses tray & docks while paused with disc spin paused
    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: false, isLoading: false })}
        onDismiss={onDismiss}
      />,
    );
    await user.click(screen.getByTestId("floating-puck-toggle-btn"));
    expect(puck).toHaveAttribute("data-expanded", "true");
    await user.click(screen.getByTestId("floating-puck-tray-tuck-btn"));
    expect(stop).not.toHaveBeenCalled();
    expect(toggleCurrent).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(puck).toHaveAttribute("data-expanded", "false");
    expect(puck).toHaveAttribute("data-docked", "true");
    expect(puck).toHaveAttribute("data-puck-state", "paused");
    expect(dockShell).toHaveAttribute("data-docked", "true");
    expect(toggleBtn).toHaveAttribute("data-docked", "true");
    expect(container.querySelector(".now-playing-mini-spin")).toHaveAttribute(
      "data-spin-state",
      "paused",
    );
    expect(screen.getByTestId("floating-puck-peek-chevron")).toBeInTheDocument();
    expect(screen.queryByTestId("floating-puck-tuck-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();

    // Restore from peeking half-disc keeps paused state intact without expanding tray
    await user.click(toggleBtn);
    expect(toggleCurrent).not.toHaveBeenCalled();
    expect(puck).toHaveAttribute("data-docked", "false");
    expect(puck).toHaveAttribute("data-expanded", "false");
    expect(puck).toHaveAttribute("data-puck-state", "paused");

    // 4. Left-edge corners set data-side="left" and place peek chevron on right-[4px] with inward ChevronRight
    rerender(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: false })}
        corner="top-left"
        onDismiss={onDismiss}
      />,
    );
    const leftTuckBtn = screen.getByTestId("floating-puck-tuck-btn");
    expect(leftTuckBtn).toHaveClass("-left-1");
    expect(leftTuckBtn.querySelector("svg")).toHaveClass("lucide-chevron-left");
    await user.click(leftTuckBtn);
    expect(dockShell).toHaveAttribute("data-docked", "true");
    expect(dockShell).toHaveAttribute("data-side", "left");
    expect(toggleBtn).toHaveAttribute("data-docked", "true");
    expect(toggleBtn).toHaveAttribute("data-side", "left");
    expect(toggleBtn).toHaveAttribute("data-corner", "top-left");
    expect(toggleBtn).toHaveAttribute("aria-label", "Show mini player");
    const leftChevron = screen.getByTestId("floating-puck-peek-chevron");
    expect(leftChevron).toHaveClass("right-[4px]");
    expect(leftChevron.querySelector("svg")).toHaveClass("lucide-chevron-right");
    expect(screen.queryByTestId("floating-puck-tuck-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();

    // 5. Fresh mount hydrates saved docked=true when open=true, and resets to false on open true -> false
    unmount();
    expect(readSavedPuckDocked()).toBe(true);
    const { rerender: rerenderHydrated } = render(
      <FloatingVinylPuck
        open
        meta={meta}
        preview={makePreview({ isPlaying: false })}
        corner="bottom-left"
      />,
    );
    expect(screen.getByTestId("floating-vinyl-puck")).toHaveAttribute("data-docked", "true");
    expect(screen.getByTestId("floating-puck-toggle-btn")).toHaveAttribute("data-docked", "true");
    expect(screen.getByTestId("floating-puck-peek-chevron")).toHaveClass("right-[4px]");
    expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();

    // Playback ending (open: true -> false) keeps puck half-tucked during exit & resets storage to "0"
    rerenderHydrated(
      <FloatingVinylPuck
        open={false}
        meta={null}
        preview={makePreview({ isPlaying: false, playingKey: null })}
        corner="bottom-left"
      />,
    );
    expect(screen.getByTestId("floating-vinyl-puck")).toHaveAttribute("data-docked", "true");
    expect(screen.getByTestId("floating-puck-toggle-btn")).toHaveAttribute("data-docked", "true");
    expect(readSavedPuckDocked()).toBe(false);
    await waitFor(() =>
      expect(screen.queryByTestId("floating-vinyl-puck")).not.toBeInTheDocument(),
    );
  });

  it("smoothly unwinds or reverses FloatingVinylPuck flips and swaps when interrupted mid-flight without touching CSS animations", () => {
    const flipSpy = vi.spyOn(liquidSim, "flipLiquidSim").mockImplementation(() => {});
    const disc1: VinylDiscSpec = {
      label: "Clear w/ Blue Liquid",
      base: "#c4c9cf",
      secondary: "#2d5f94",
      labelColor: "#d8ccb8",
      finish: "liquid",
    };
    const disc2: VinylDiscSpec = {
      label: "Cobalt Blue",
      base: "#244a8c",
      secondary: "#628fd4",
      labelColor: "#d4dce8",
      finish: "solid",
    };
    const disc3: VinylDiscSpec = {
      label: "Amber Swirl",
      base: "#c97a2c",
      secondary: "#f0b458",
      labelColor: "#c98e7c",
      finish: "swirl",
    };
    const metaA = {
      releaseId: 401,
      releaseTitle: "Interrupt LP",
      discIdx: 0,
      discCount: 3,
      disc: disc1,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Track A",
      coverSrc: null,
      accentColor: "#d6a054",
    };
    const metaB = { ...metaA, face: "back" as const, sideLabel: "Side B", position: "B1", title: "Track B" };
    const metaDisc2 = { ...metaA, discIdx: 1, disc: disc2, face: "front" as const, sideLabel: "Side C", position: "C1", title: "Track C" };
    const metaDisc3 = { ...metaA, discIdx: 2, disc: disc3, face: "front" as const, sideLabel: "Side E", position: "E1", title: "Track E" };

    const preview: TrackPreviewState = {
      playingKey: "401:A1",
      playingTitle: "Track A",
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
    const events: string[] = [];
    const calls: Array<{
      keyframes: Keyframe[];
      options: KeyframeAnimationOptions | undefined;
      anim: Animation;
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
      const anim = {
        cancel,
        currentTime: 0,
        set onfinish(cb: (() => void) | null) {
          onfinish = cb;
        },
        get onfinish() {
          return onfinish;
        },
      } as unknown as Animation;
      calls.push({ keyframes, options, anim, cancel, getOnFinish: () => onfinish });
      return anim;
    }) as unknown as typeof Element.prototype.animate;

    const parseDeg = (tf: unknown) => {
      const m = /rotateY\((-?[\d.]+)deg\)/.exec(String(tf ?? ""));
      return m ? Number(m[1]) : 0;
    };
    const parseXPct = (tf: unknown) => {
      const m = /translate3d\((-?[\d.]+)%,/.exec(String(tf ?? ""));
      return m ? Number(m[1]) : 0;
    };

    try {
      const { rerender } = render(
        <FloatingVinylPuck open meta={metaA} preview={preview} onDismiss={vi.fn()} />,
      );
      const puck = screen.getByTestId("floating-vinyl-puck");
      const motion = screen.getByTestId("floating-puck-disc-motion");
      const puckGetAnimsSpy = vi.fn(() => []);
      puck.getAnimations = puckGetAnimsSpy;

      // 1. Mid-Phase-1 flip reversal (A -> B -> A): unwinds smoothly from live angle without flipping to B
      rerender(<FloatingVinylPuck open meta={metaB} preview={preview} onDismiss={vi.fn()} />);
      expect(calls).toHaveLength(1);
      (calls[0].anim as unknown as { currentTime: number }).currentTime = 170;

      rerender(<FloatingVinylPuck open meta={metaA} preview={preview} onDismiss={vi.fn()} />);
      expect(calls).toHaveLength(2);
      // Unwind starts BEFORE cancelling Phase 1
      expect(events).toEqual(["start:0", "start:1", "cancel:0"]);
      const unwindDeg = parseDeg(calls[1].keyframes[0].transform);
      expect(unwindDeg).toBeGreaterThan(10);
      expect(unwindDeg).toBeLessThan(90);
      expect(calls[1].keyframes[1].transform).toBe("rotateY(0deg)");
      expect(motion).toHaveAttribute("data-displayed-face", "front");
      expect(flipSpy).not.toHaveBeenCalled();

      // 2. Triple-switch mid-unwind (A -> B -> A -> B): resumes toward +90deg from live unwind angle
      (calls[1].anim as unknown as { currentTime: number }).currentTime = 40;
      rerender(<FloatingVinylPuck open meta={metaB} preview={preview} onDismiss={vi.fn()} />);
      expect(calls).toHaveLength(3);
      expect(events).toEqual(["start:0", "start:1", "cancel:0", "start:2", "cancel:1"]);
      const resumeDeg = parseDeg(calls[2].keyframes[0].transform);
      expect(resumeDeg).toBeGreaterThan(0.5);
      expect(resumeDeg).toBeLessThan(unwindDeg);
      expect(calls[2].keyframes[1].transform).toBe("rotateY(90deg)");
      expect(Number(calls[2].options?.duration)).toBeLessThan(340);

      // Complete resumed Phase 1 -> now showing Side B in Phase 2 (-90deg -> 0deg)
      act(() => {
        calls[2].getOnFinish()?.();
      });
      expect(calls).toHaveLength(4);
      expect(motion).toHaveAttribute("data-displayed-face", "back");
      expect(flipSpy).toHaveBeenCalledTimes(1);

      // 3. Mid-Phase-2 reversal (B -> A at -45deg): reverses from live negative angle toward -90deg
      (calls[3].anim as unknown as { currentTime: number }).currentTime = 120;
      rerender(<FloatingVinylPuck open meta={metaA} preview={preview} onDismiss={vi.fn()} />);
      expect(calls).toHaveLength(5);
      const revDeg = parseDeg(calls[4].keyframes[0].transform);
      expect(revDeg).toBeLessThan(-10);
      expect(revDeg).toBeGreaterThan(-90);
      expect(calls[4].keyframes[1].transform).toBe("rotateY(-90deg)");
      expect(Number(calls[4].options?.duration)).toBeLessThan(340);

      // Finish back to Side A idle
      act(() => {
        calls[4].getOnFinish()?.();
      });
      act(() => {
        calls[5].getOnFinish()?.();
      });
      expect(motion).toHaveAttribute("data-displayed-face", "front");
      expect(motion).toHaveAttribute("data-disc-transition", "none");

      // 4. Mid-Phase-1 swap reversal (LP 1 -> LP 2 -> LP 1): unwinds smoothly from live translateX% without swapping out/in
      const beforeSwap = calls.length;
      rerender(<FloatingVinylPuck open meta={metaDisc2} preview={preview} onDismiss={vi.fn()} />);
      expect(calls).toHaveLength(beforeSwap + 1);
      (calls[beforeSwap].anim as unknown as { currentTime: number }).currentTime = 120;

      rerender(<FloatingVinylPuck open meta={metaA} preview={preview} onDismiss={vi.fn()} />);
      expect(calls).toHaveLength(beforeSwap + 2);
      const unwindX = parseXPct(calls[beforeSwap + 1].keyframes[0].transform);
      expect(unwindX).toBeLessThan(-10);
      expect(unwindX).toBeGreaterThan(-110);
      expect(calls[beforeSwap + 1].keyframes[1]).toEqual({
        transform: "translate3d(0, 0, 0) scale(1)",
        opacity: 1,
      });
      expect(motion).toHaveAttribute("data-displayed-disc", "0");

      // 5. Mid-unwind swap redirect (LP 1 -> LP 3): redirects from live swap pose toward -110%
      (calls[beforeSwap + 1].anim as unknown as { currentTime: number }).currentTime = 30;
      rerender(<FloatingVinylPuck open meta={metaDisc3} preview={preview} onDismiss={vi.fn()} />);
      expect(calls).toHaveLength(beforeSwap + 3);
      const redirectX = parseXPct(calls[beforeSwap + 2].keyframes[0].transform);
      expect(redirectX).toBeLessThan(-1);
      expect(redirectX).toBeGreaterThan(unwindX);
      expect(calls[beforeSwap + 2].keyframes[1].transform).toBe("translate3d(-110%, 0, 0) scale(0.86)");

      // §10 invariant: never called getAnimations() on outer puckRef
      expect(puckGetAnimsSpy).not.toHaveBeenCalled();
    } finally {
      Element.prototype.animate = origAnimate;
      flipSpy.mockRestore();
    }
  });

  it("grabbing FloatingVinylPuck mid-corner-snap preserves snap on simple taps and hands off live offset without teleporting on drag", () => {
    const origPointerEvent = window.PointerEvent;
    class TestPointerEvent extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? "mouse";
      }
    }
    vi.stubGlobal("PointerEvent", TestPointerEvent);

    const disc: VinylDiscSpec = {
      label: "Amber Translucent",
      base: "#b5742c",
      secondary: "#543414",
      labelColor: "#15120f",
      finish: "translucent",
    };
    const meta = {
      releaseId: 402,
      releaseTitle: "Snap Grab LP",
      discIdx: 0,
      discCount: 1,
      disc,
      face: "front" as const,
      sideLabel: "Side A",
      position: "A1",
      title: "Track 1",
      coverSrc: null,
      accentColor: "#d6a054",
    };
    const preview: TrackPreviewState = {
      playingKey: "402:A1",
      playingTitle: "Track 1",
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
    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });

    let latestSnapCancel: ReturnType<typeof vi.fn> | null = null;
    Element.prototype.animate = vi.fn(function () {
      const cancel = vi.fn();
      latestSnapCancel = cancel;
      return {
        cancel,
        onfinish: null,
      } as unknown as Animation;
    }) as unknown as typeof Element.prototype.animate;

    try {
      const { container } = render(
        <FloatingVinylPuck open meta={meta} preview={preview} />,
      );
      const toggleBtn = screen.getByTestId("floating-puck-toggle-btn");
      const puck = screen.getByTestId("floating-vinyl-puck");
      const wrapper = container.querySelector<HTMLElement>(".floating-puck-dock-shell")!.parentElement!;

      let overrideRect: { left: number; top: number } | null = null;
      vi.spyOn(toggleBtn, "getBoundingClientRect").mockImplementation(() => {
        if (overrideRect) {
          return {
            left: overrideRect.left,
            top: overrideRect.top,
            width: 54,
            height: 54,
            right: overrideRect.left + 54,
            bottom: overrideRect.top + 54,
            x: overrideRect.left,
            y: overrideRect.top,
            toJSON: () => ({}),
          } as DOMRect;
        }
        const corner = puck.getAttribute("data-corner") || "bottom-right";
        const baseLeft = corner.endsWith("-left") ? 28 : 1198;
        const baseTop = corner.startsWith("top-") ? 28 : 818;
        const tfMatch = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(wrapper.style.transform || "");
        const left = baseLeft + (tfMatch ? Number(tfMatch[1]) : 0);
        const top = baseTop + (tfMatch ? Number(tfMatch[2]) : 0);
        return {
          left,
          top,
          width: 54,
          height: 54,
          right: left + 54,
          bottom: top + 54,
          x: left,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      });

      // First drag from bottom-right toward top-left to create an active snap animation
      fireEvent.pointerDown(toggleBtn, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 1220, clientY: 840 });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 200 });
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 200 });
      expect(latestSnapCancel).not.toBeNull();
      const firstSnapCancel = latestSnapCancel!;

      // Simple tap (pointerdown + pointerup < 6px) must NOT cancel the in-flight snap animation
      fireEvent.pointerDown(toggleBtn, { pointerId: 2, pointerType: "mouse", button: 0, clientX: 220, clientY: 220 });
      expect(firstSnapCancel).not.toHaveBeenCalled();
      fireEvent.pointerUp(window, { pointerId: 2, pointerType: "mouse", clientX: 222, clientY: 220 });
      expect(firstSnapCancel).not.toHaveBeenCalled();

      // Simulate live mid-snap offset on wrapper (e.g. +400px from top-left layout slot 28 -> visual left 428)
      overrideRect = { left: 428, top: 28 };
      const origGetComputedStyle = window.getComputedStyle;
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
        const cs = origGetComputedStyle(el, pseudo);
        if (el === wrapper) {
          return new Proxy(cs, {
            get(target, prop) {
              if (prop === "transform") return "translate3d(400px, 0px, 0)";
              const v = Reflect.get(target, prop);
              return typeof v === "function" ? v.bind(target) : v;
            },
          });
        }
        return cs;
      });

      // Grab mid-snap and move +20px right -> commits live offset (400 + 20 = 420px) BEFORE cancelling snap
      let committedTransformAtCancel = "";
      firstSnapCancel.mockImplementation(() => {
        committedTransformAtCancel = wrapper.style.transform;
      });
      fireEvent.pointerDown(toggleBtn, { pointerId: 3, pointerType: "mouse", button: 0, clientX: 450, clientY: 50 });
      expect(firstSnapCancel).not.toHaveBeenCalled();
      fireEvent.pointerMove(window, { pointerId: 3, pointerType: "mouse", clientX: 470, clientY: 50 });
      expect(firstSnapCancel).toHaveBeenCalledTimes(1);
      expect(committedTransformAtCancel).toBe("translate3d(420px, 0px, 0) scale(1.06)");
      fireEvent.pointerUp(window, { pointerId: 3, pointerType: "mouse", clientX: 470, clientY: 50 });
    } finally {
      Element.prototype.animate = origAnimate;
      Object.defineProperty(window, "innerWidth", { value: origInnerW, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origInnerH, configurable: true });
      if (origPointerEvent === undefined) {
        delete (window as { PointerEvent?: typeof PointerEvent }).PointerEvent;
      } else {
        Object.defineProperty(window, "PointerEvent", { value: origPointerEvent, configurable: true });
      }
    }
  });
});
