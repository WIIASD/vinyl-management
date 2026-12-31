import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoverArt } from "../components/CoverArt";
import { VinylStage } from "../components/VinylStage";
import type { VinylPressingSpec } from "../lib/vinylPressing";

const SINGLE_LP: VinylPressingSpec = {
  packaging: "1lp",
  size: "12in",
  shortPkg: "1LP",
  label: "Standard LP",
  discCount: 1,
  isBoxSet: false,
  isVinyl: true,
  hasDisc: true,
  unit: "LP",
  discs: [
    {
      label: "Classic Black",
      finish: "solid",
      base: "#171411",
      secondary: "#171411",
      labelColor: "#d6a054",
    },
  ],
};

describe("CoverArt", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders a single plain img with async decoding when placeholderSrc is omitted or matches src", () => {
    const warnSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container, rerender } = render(
      <CoverArt
        src="/api/covers/42/image?v=1"
        title="Test Album"
        className="h-40 w-40"
        eager
        fetchPriority="high"
      />,
    );

    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toHaveAttribute("src", "/api/covers/42/image?v=1");
    expect(imgs[0]).toHaveAttribute("loading", "eager");
    expect(imgs[0]).toHaveAttribute("decoding", "async");
    expect(imgs[0]).toHaveAttribute("fetchpriority", "high");
    expect(warnSpy).not.toHaveBeenCalled();

    rerender(
      <CoverArt
        src="https://i.discogs.com/abc/cover.jpeg"
        placeholderSrc="https://i.discogs.com/abc/cover.jpeg"
        title="Test Album"
        className="h-40 w-40"
      />,
    );

    const sameImgs = container.querySelectorAll("img");
    expect(sameImgs).toHaveLength(1);
    expect(sameImgs[0]).toHaveAttribute("src", "https://i.discogs.com/abc/cover.jpeg");
    expect(sameImgs[0]).toHaveAttribute("loading", "lazy");
    expect(sameImgs[0]).toHaveAttribute("decoding", "async");
    expect(sameImgs[0]).not.toHaveAttribute("fetchpriority");
  });

  it("shows placeholder immediately and swaps to a single full-res img on load", () => {
    const { container } = render(
      <CoverArt
        src="/api/covers/42/image?v=1"
        placeholderSrc="/api/covers/42/image?v=1&w=512"
        title="Kind of Blue"
        className="h-full w-full"
        eager
        fetchPriority="high"
      />,
    );

    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toHaveAttribute("src", "/api/covers/42/image?v=1&w=512");
    expect(imgs[0]).toHaveAttribute("alt", "");
    expect(imgs[0]).toHaveAttribute("aria-hidden", "true");
    expect(imgs[0]).toHaveAttribute("loading", "eager");
    expect(imgs[0]).toHaveAttribute("decoding", "async");

    expect(imgs[1]).toHaveAttribute("src", "/api/covers/42/image?v=1");
    expect(imgs[1]).toHaveAttribute("alt", "Kind of Blue");
    expect(imgs[1]).toHaveAttribute("decoding", "async");
    expect(imgs[1]).toHaveAttribute("fetchpriority", "high");
    expect(imgs[1].className).toContain("opacity-0");

    fireEvent.load(imgs[1]);

    const afterImgs = container.querySelectorAll("img");
    expect(afterImgs).toHaveLength(1);
    expect(afterImgs[0]).toHaveAttribute("src", "/api/covers/42/image?v=1");
    expect(afterImgs[0]).toHaveAttribute("alt", "Kind of Blue");
    expect(afterImgs[0].className).not.toContain("opacity-0");
  });

  it("falls back to placeholder when full-res errors, and to SVG if placeholder also errors", () => {
    const { container } = render(
      <CoverArt
        src="/api/covers/42/image?v=1"
        placeholderSrc="/api/covers/42/image?v=1&w=512"
        title="Fallback Album"
        className="h-40 w-40"
        eager
      />,
    );

    const fullImg = screen.getByAltText("Fallback Album");
    fireEvent.error(fullImg);

    const fallbackImgs = container.querySelectorAll("img");
    expect(fallbackImgs).toHaveLength(1);
    expect(fallbackImgs[0]).toHaveAttribute("src", "/api/covers/42/image?v=1&w=512");
    expect(fallbackImgs[0]).toHaveAttribute("alt", "Fallback Album");
    expect(fallbackImgs[0]).not.toHaveAttribute("aria-hidden");
    expect(fallbackImgs[0]).toHaveAttribute("decoding", "async");

    fireEvent.error(fallbackImgs[0]);

    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(screen.getByLabelText("Fallback Album").querySelector("svg")).not.toBeNull();
  });

  it("drops placeholder cleanly if placeholder fails while full-res is loading", () => {
    const { container } = render(
      <CoverArt
        src="/api/covers/42/image?v=1"
        placeholderSrc="/api/covers/42/image?v=1&w=512"
        title="Resilient Album"
        className="h-40 w-40"
        eager
      />,
    );

    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    fireEvent.error(imgs[0]);

    const afterImgs = container.querySelectorAll("img");
    expect(afterImgs).toHaveLength(1);
    expect(afterImgs[0]).toHaveAttribute("src", "/api/covers/42/image?v=1");
  });

  it("skips placeholder immediately when full-res is already complete in cache", () => {
    const origComplete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete");
    const origNaturalWidth = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      "naturalWidth",
    );
    Object.defineProperty(HTMLImageElement.prototype, "complete", {
      configurable: true,
      get: function (this: HTMLImageElement) {
        return this.getAttribute("src") === "/api/covers/99/image?v=2";
      },
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
      configurable: true,
      get: function (this: HTMLImageElement) {
        return this.getAttribute("src") === "/api/covers/99/image?v=2" ? 1200 : 0;
      },
    });

    try {
      const { container } = render(
        <CoverArt
          src="/api/covers/99/image?v=2"
          placeholderSrc="/api/covers/99/image?v=2&w=512"
          title="Cached Album"
          eager
        />,
      );

      const imgs = container.querySelectorAll("img");
      expect(imgs).toHaveLength(1);
      expect(imgs[0]).toHaveAttribute("src", "/api/covers/99/image?v=2");
    } finally {
      if (origComplete) {
        Object.defineProperty(HTMLImageElement.prototype, "complete", origComplete);
      }
      if (origNaturalWidth) {
        Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", origNaturalWidth);
      }
    }
  });

  it("resets loaded and failed states cleanly when src changes", () => {
    const { container, rerender } = render(
      <CoverArt
        src="/api/covers/1/image?v=1"
        placeholderSrc="/api/covers/1/image?v=1&w=512"
        title="First"
        eager
      />,
    );

    fireEvent.load(screen.getByAltText("First"));
    expect(container.querySelectorAll("img")).toHaveLength(1);

    rerender(
      <CoverArt
        src="/api/covers/2/image?v=1"
        placeholderSrc="/api/covers/2/image?v=1&w=512"
        title="Second"
        eager
      />,
    );

    const nextImgs = container.querySelectorAll("img");
    expect(nextImgs).toHaveLength(2);
    expect(nextImgs[0]).toHaveAttribute("src", "/api/covers/2/image?v=1&w=512");
    expect(nextImgs[1]).toHaveAttribute("src", "/api/covers/2/image?v=1");

    fireEvent.error(nextImgs[1]);
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(screen.getByAltText("Second")).toHaveAttribute("src", "/api/covers/2/image?v=1&w=512");

    rerender(
      <CoverArt
        src="/api/covers/3/image?v=1"
        placeholderSrc="/api/covers/3/image?v=1&w=512"
        title="Third"
        eager
      />,
    );

    const thirdImgs = container.querySelectorAll("img");
    expect(thirdImgs).toHaveLength(2);
    expect(thirdImgs[1]).toHaveAttribute("src", "/api/covers/3/image?v=1");
  });
});

describe("VinylStage cover placeholder derivation", () => {
  afterEach(() => {
    cleanup();
  });

  it("auto-derives w=512 placeholder and w=1200 stage cover for local /api/covers URLs on both front-cover paths", () => {
    const heroCoverRef = createRef<HTMLDivElement>();
    const { container, rerender } = render(
      <VinylStage
        releaseId={42}
        title="Local Cover"
        coverSrc="/api/covers/42/image?v=1"
        pressing={SINGLE_LP}
        activeDiscIdx={-1}
        onSelectDisc={() => {}}
        heroCoverRef={heroCoverRef}
        skipFanEnter
      />,
    );

    const plainClipImgs = container.querySelectorAll(".hero-cover-clip img");
    expect(plainClipImgs).toHaveLength(2);
    expect(plainClipImgs[0]).toHaveAttribute("src", "/api/covers/42/image?v=1&w=512");
    expect(plainClipImgs[1]).toHaveAttribute("src", "/api/covers/42/image?v=1&w=1200");
    expect(plainClipImgs[1]).toHaveAttribute("fetchpriority", "high");
    expect(plainClipImgs[1]).toHaveAttribute("decoding", "async");

    rerender(
      <VinylStage
        releaseId={42}
        title="Local Cover"
        coverSrc="/api/covers/42/image?v=1"
        backCoverSrc="/api/covers/42/back?v=1"
        pressing={SINGLE_LP}
        activeDiscIdx={-1}
        onSelectDisc={() => {}}
        heroCoverRef={heroCoverRef}
        skipFanEnter
      />,
    );

    const frontFaceImgs = container.querySelectorAll(".hero-cover-face:not(.hero-cover-back) img");
    expect(frontFaceImgs).toHaveLength(2);
    expect(frontFaceImgs[0]).toHaveAttribute("src", "/api/covers/42/image?v=1&w=512");
    expect(frontFaceImgs[1]).toHaveAttribute("src", "/api/covers/42/image?v=1&w=1200");
    expect(frontFaceImgs[1]).toHaveAttribute("fetchpriority", "high");
    expect(frontFaceImgs[1]).toHaveAttribute("decoding", "async");
  });

  it("uses a single img for hotlinked Discogs URLs and respects explicit coverPlaceholderSrc", () => {
    const heroCoverRef = createRef<HTMLDivElement>();
    const { container, rerender } = render(
      <VinylStage
        releaseId={7}
        title="Discogs Cover"
        coverSrc="https://i.discogs.com/abc/h:600/w:600/cover.jpeg"
        pressing={SINGLE_LP}
        activeDiscIdx={-1}
        onSelectDisc={() => {}}
        heroCoverRef={heroCoverRef}
        skipFanEnter
      />,
    );

    const discogsImgs = container.querySelectorAll(".hero-cover-clip img");
    expect(discogsImgs).toHaveLength(1);
    expect(discogsImgs[0]).toHaveAttribute("src", "https://i.discogs.com/abc/h:600/w:600/cover.jpeg");
    expect(discogsImgs[0]).toHaveAttribute("fetchpriority", "high");

    rerender(
      <VinylStage
        releaseId={7}
        title="Showcase Cover"
        coverSrc="covers/7.jpg"
        coverPlaceholderSrc="covers/7_512.jpg"
        pressing={SINGLE_LP}
        activeDiscIdx={-1}
        onSelectDisc={() => {}}
        heroCoverRef={heroCoverRef}
        skipFanEnter
      />,
    );

    const showcaseImgs = container.querySelectorAll(".hero-cover-clip img");
    expect(showcaseImgs).toHaveLength(2);
    expect(showcaseImgs[0]).toHaveAttribute("src", "covers/7_512.jpg");
    expect(showcaseImgs[1]).toHaveAttribute("src", "covers/7.jpg");
  });
});
