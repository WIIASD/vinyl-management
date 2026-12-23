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
    vi.unstubAllGlobals();
  });

  it("formats preview time cleanly", () => {
    expect(formatPreviewTime(0)).toBe("0:00");
    expect(formatPreviewTime(12.9)).toBe("0:12");
    expect(formatPreviewTime(30)).toBe("0:30");
  });

  it("plays, pauses, switches tracks, renders progress, and cleans up on release change", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const user = userEvent.setup();
    const { rerender, container } = render(
      <Harness releaseKey={1} tracks={SAMPLE_TRACKS} />,
    );

    // Track without preview_url renders no play button
    expect(screen.queryByRole("button", { name: /No Preview Cut/i })).not.toBeInTheDocument();

    // Play A1
    await user.click(screen.getByRole("button", { name: "Preview Main Theme" }));
    expect(FakeAudio.instances).toHaveLength(1);
    const audio = FakeAudio.instances[0];
    expect(audio.src).toContain("/a1.m4a");
    expect(screen.getByRole("button", { name: "Pause Main Theme" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(container.querySelector("[data-preview-progress]")).not.toBeNull();

    // Advance timeupdate
    act(() => {
      audio.currentTime = 12;
      audio.emit("timeupdate");
    });
    expect(screen.getByText("0:12 / 0:30")).toBeInTheDocument();

    // Switch to A2
    await user.click(screen.getByRole("button", { name: "Preview Shrine Trial" }));
    expect(audio.src).toContain("/a2.m4a");
    expect(screen.getByRole("button", { name: "Pause Shrine Trial" })).toBeInTheDocument();

    // Pause A2
    await user.click(screen.getByRole("button", { name: "Pause Shrine Trial" }));
    expect(audio.paused).toBe(true);
    expect(screen.getByRole("button", { name: "Preview Shrine Trial" })).toBeInTheDocument();

    // Switch release -> stops & clears src
    rerender(<Harness releaseKey={2} tracks={SAMPLE_TRACKS} />);
    expect(audio.src).toBe("");
    expect(container.querySelector("[data-preview-progress]")).toBeNull();
  });
});
