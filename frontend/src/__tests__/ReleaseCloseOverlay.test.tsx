import { act, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReleaseCloseOverlay } from "../components/ReleaseCloseOverlay";
import type { ReleaseCloseSnapshot } from "../types";

const BASE_SNAPSHOT: ReleaseCloseSnapshot = {
  releaseId: 500,
  title: "Aria OST",
  coverSrc: null,
  palette: {
    primary: "#1e4b6b",
    secondary: "#192842",
    accent: "#60b8e6",
    is_monochrome: false,
  },
  fromViewportRect: { top: 64, left: 0, width: 1024, height: 704 },
  fromCoverRect: { top: 100, left: 40, width: 256, height: 256 },
  fromTitleRect: { top: 140, left: 340, width: 400, height: 44 },
  fromTitleFontSize: 32,
  coverVisible: true,
  restoreScrollY: 240,
};

function makeRect(top: number, left: number, width: number, height: number): DOMRect {
  return {
    top,
    left,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe("ReleaseCloseOverlay", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("restores scrollTop, hides target card, runs reverse FLIP with disc tuck, and cleans up", () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const scrollEl = document.createElement("div");
    scrollEl.className = "app-scroll";
    const cardEl = document.createElement("button");
    cardEl.setAttribute("data-release-card", "500");
    const coverEl = document.createElement("div");
    coverEl.setAttribute("data-transition-cover", "");
    const titleEl = document.createElement("h3");
    titleEl.setAttribute("data-transition-title", "");
    cardEl.appendChild(coverEl);
    cardEl.appendChild(titleEl);
    scrollEl.appendChild(cardEl);
    document.body.appendChild(scrollEl);

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === scrollEl) return makeRect(64, 0, 1024, 704);
        if (this === cardEl) return makeRect(220, 48, 180, 260);
        if (this === coverEl) return makeRect(230, 58, 160, 160);
        if (this === titleEl) return makeRect(400, 58, 160, 32);
        return makeRect(0, 0, 0, 0);
      });

    const scrollRef = createRef<HTMLDivElement>();
    (scrollRef as { current: HTMLDivElement | null }).current = scrollEl;
    const onDone = vi.fn();

    try {
      const { container } = render(
        <ReleaseCloseOverlay
          snapshot={BASE_SNAPSHOT}
          scrollContainerRef={scrollRef}
          onDone={onDone}
        />,
      );

      expect(scrollEl.scrollTop).toBe(240);
      expect(cardEl.style.opacity).toBe("0");
      expect(container.querySelector('[class*="backdrop-blur"]')).toBeNull();

      const backdrop = screen.getByTestId("release-close-backdrop");
      const cardVeil = screen.getByTestId("release-close-card");
      const cover = screen.getByTestId("release-close-cover");
      const disc = screen.getByTestId("release-close-disc");
      const title = screen.getByTestId("release-close-title");

      expect(backdrop.style.opacity).toBe("1");
      expect(cardVeil.style.display).toBe("block");
      expect(cardVeil.style.opacity).toBe("0.45");
      expect(disc.style.transform).toBe("translate3d(22%, 0, 0)");

      // First rAF pass only schedules the second rAF so Frame 0 stays painted
      act(() => {
        const firstBatch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const cb of firstBatch) cb(16);
      });
      expect(backdrop.style.opacity).toBe("1");
      expect(cardVeil.style.opacity).toBe("0.45");

      // Second rAF pass starts the fluid GPU transitions
      act(() => {
        const secondBatch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const cb of secondBatch) cb(32);
      });

      expect(backdrop.style.opacity).toBe("0");
      expect(backdrop.style.transition).toContain("cubic-bezier(0.32, 0.72, 0, 1)");
      expect(cardVeil.style.opacity).toBe("1");
      expect(cardVeil.style.transform).toContain("translate3d(48px, 156px, 0)");
      expect(cardVeil.style.transition).toContain("cubic-bezier(0.32, 0.72, 0, 1)");
      expect(cover.style.transform).toContain("translate3d(18px, 130px, 0)");
      expect(cover.style.transition).toContain("cubic-bezier(0.32, 0.72, 0, 1)");
      expect(disc.style.transform).toBe("translate3d(0%, 0, 0)");
      expect(disc.style.opacity).toBe("0");
      expect(title.style.opacity).toBe("0");
      expect(title.style.transition).toContain("cubic-bezier(0.32, 0.72, 0, 1)");

      act(() => {
        vi.advanceTimersByTime(460);
      });

      expect(cardEl.style.opacity).toBe("");
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      rectSpy.mockRestore();
      scrollEl.remove();
    }
  });

  it("fades out cleanly when target card is missing (e.g., table view)", () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const scrollEl = document.createElement("div");
    const scrollRef = createRef<HTMLDivElement>();
    (scrollRef as { current: HTMLDivElement | null }).current = scrollEl;
    const onDone = vi.fn();

    render(
      <ReleaseCloseOverlay
        snapshot={BASE_SNAPSHOT}
        scrollContainerRef={scrollRef}
        onDone={onDone}
      />,
    );

    expect(screen.getByTestId("release-close-card").style.display).toBe("none");
    expect(screen.getByTestId("release-close-title").style.display).toBe("none");

    act(() => {
      let guard = 0;
      while (rafCallbacks.length > 0 && guard < 10) {
        guard += 1;
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const cb of batch) cb(guard * 16);
      }
    });
    expect(screen.getByTestId("release-close-backdrop").style.opacity).toBe("0");
    expect(screen.getByTestId("release-close-disc").style.transform).toBe("translate3d(0%, 0, 0)");

    act(() => {
      vi.advanceTimersByTime(280);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("restores scrollTop and completes immediately under prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const scrollEl = document.createElement("div");
    const scrollRef = createRef<HTMLDivElement>();
    (scrollRef as { current: HTMLDivElement | null }).current = scrollEl;
    const onDone = vi.fn();

    render(
      <ReleaseCloseOverlay
        snapshot={BASE_SNAPSHOT}
        scrollContainerRef={scrollRef}
        onDone={onDone}
      />,
    );

    expect(scrollEl.scrollTop).toBe(240);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
