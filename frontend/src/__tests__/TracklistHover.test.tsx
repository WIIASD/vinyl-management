import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearTrackHoverSuppression,
  TracklistView,
} from "../components/TracklistView";
import type { TrackPreviewState } from "../lib/useTrackPreviewAudio";
import type { DiscSideGroup } from "../lib/vinylPressing";
import type { TrackItem } from "../types";

const SAMPLE_TRACKS: TrackItem[] = [
  {
    type: "track",
    position: "A1",
    title: "Opening Track",
    duration: "3:12",
    preview_url: "https://example.com/a1.m4a",
  },
  {
    type: "track",
    position: "A2",
    title: "Second Track",
    duration: "4:01",
    preview_url: "https://example.com/a2.m4a",
  },
  {
    type: "track",
    position: "A3",
    title: "Unavailable Track",
    duration: "2:45",
  },
];

const SAMPLE_SIDES: DiscSideGroup[] = [
  { side: "Side A", tracks: SAMPLE_TRACKS },
];

function makePreviewStub(
  overrides: Partial<TrackPreviewState> = {},
): TrackPreviewState {
  return {
    playingKey: null,
    playingTitle: null,
    isPlaying: false,
    isLoading: false,
    progress: 0,
    currentTime: 0,
    duration: 30,
    errorKey: null,
    toggleTrack: vi.fn(),
    toggleCurrent: vi.fn(),
    stop: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  clearTrackHoverSuppression();
});

describe("TracklistView hover suppression after play", () => {
  it("uses scoped hover classes instead of raw Tailwind hover accent classes", () => {
    const preview = makePreviewStub();
    render(
      <TracklistView mode="sides" sides={SAMPLE_SIDES} preview={preview} />,
    );

    const inactiveBtn = screen.getByRole("button", {
      name: "Preview Opening Track",
    });
    expect(inactiveBtn.classList.contains("track-preview-btn")).toBe(true);
    expect(inactiveBtn.className).not.toContain(
      "hover:border-[var(--detail-accent",
    );
    expect(inactiveBtn.className).not.toContain(
      "hover:text-[var(--detail-accent",
    );

    const unavailableBtn = screen.getByRole("button", {
      name: "Unavailable Track — preview not available",
    });
    expect(
      unavailableBtn.classList.contains("track-preview-unavailable-btn"),
    ).toBe(true);
    expect(unavailableBtn.className).not.toContain(
      "hover:border-[rgba(246,241,232,0.22)]",
    );
  });

  it("sets data-suppress-hover on click and persists across unmount and remount", () => {
    const preview = makePreviewStub();
    const { container, unmount } = render(
      <TracklistView mode="sides" sides={SAMPLE_SIDES} preview={preview} />,
    );

    const root = container.querySelector(".tracklist-root");
    expect(root).not.toBeNull();
    expect(root?.getAttribute("data-suppress-hover")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Preview Opening Track" }),
      { clientX: 200, clientY: 300 },
    );

    expect(root?.getAttribute("data-suppress-hover")).toBe("true");
    expect(preview.toggleTrack).toHaveBeenCalledTimes(1);

    // Simulate Overview unmounting and Disc-Focused mounting a fresh TracklistView.
    unmount();
    const remounted = render(
      <TracklistView mode="flat" tracklist={SAMPLE_TRACKS} preview={preview} />,
    );
    const freshRoot = remounted.container.querySelector(".tracklist-root");
    expect(freshRoot?.getAttribute("data-suppress-hover")).toBe("true");
  });

  it("stays suppressed on < 6px pointer jitter and clears on >= 6px pointer move", () => {
    const preview = makePreviewStub();
    const { container } = render(
      <TracklistView mode="sides" sides={SAMPLE_SIDES} preview={preview} />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Preview Opening Track" }),
      { clientX: 100, clientY: 100 },
    );
    const root = container.querySelector(".tracklist-root");
    expect(root?.getAttribute("data-suppress-hover")).toBe("true");

    // 1px diagonal jitter (dx^2 + dy^2 = 2 < 36)
    fireEvent.mouseMove(window, { clientX: 101, clientY: 101 });
    expect(root?.getAttribute("data-suppress-hover")).toBe("true");

    // (5, 3) jitter (dx^2 + dy^2 = 34 < 36)
    fireEvent.mouseMove(window, { clientX: 105, clientY: 103 });
    expect(root?.getAttribute("data-suppress-hover")).toBe("true");

    // Exact 6px threshold (dx^2 + dy^2 = 36 >= 36)
    fireEvent.mouseMove(window, { clientX: 106, clientY: 100 });
    expect(root?.getAttribute("data-suppress-hover")).toBeNull();
  });

  it("clears suppression on >= 6px pointermove event and on window blur", () => {
    const preview = makePreviewStub();
    const { container } = render(
      <TracklistView mode="flat" tracklist={SAMPLE_TRACKS} preview={preview} />,
    );
    const root = container.querySelector(".tracklist-root");

    fireEvent.click(
      screen.getByRole("button", { name: "Preview Opening Track" }),
      { clientX: 50, clientY: 50 },
    );
    expect(root?.getAttribute("data-suppress-hover")).toBe("true");

    // Diagonal (2, 2) pointermove (dx^2 + dy^2 = 8 < 36) stays suppressed.
    act(() => {
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 52, clientY: 52 }),
      );
    });
    expect(root?.getAttribute("data-suppress-hover")).toBe("true");

    // Diagonal (5, 4) pointermove (dx^2 + dy^2 = 41 >= 36) clears suppression.
    act(() => {
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 55, clientY: 54 }),
      );
    });
    expect(root?.getAttribute("data-suppress-hover")).toBeNull();

    // Re-suppress and confirm window blur clears suppression.
    fireEvent.click(
      screen.getByRole("button", { name: "Preview Second Track" }),
      { clientX: 80, clientY: 90 },
    );
    expect(root?.getAttribute("data-suppress-hover")).toBe("true");

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(root?.getAttribute("data-suppress-hover")).toBeNull();
  });
});
