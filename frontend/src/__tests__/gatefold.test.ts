import { describe, expect, it } from "vitest";
import { inferAspectRatioFromUrl, normalizeGatefoldPanels } from "../lib/gatefold";

describe("gatefold normalization helpers", () => {
  it("normalizes empty, 2-panel, and 3-panel gatefold/trifold payloads cleanly", () => {
    expect(normalizeGatefoldPanels({})).toEqual({
      image: null,
      centerImage: null,
      rightImage: null,
      panelCount: 2,
      isPaired: false,
      isTrifold: false,
    });

    // Legacy / showcase payload omitting panelCount defaults to 2-panel spread.
    expect(
      normalizeGatefoldPanels({ image: "https://example.invalid/spread.jpg" }),
    ).toEqual({
      image: "https://example.invalid/spread.jpg",
      centerImage: null,
      rightImage: null,
      panelCount: 2,
      isPaired: false,
      isTrifold: false,
    });

    // 2-panel paired gatefold.
    expect(
      normalizeGatefoldPanels({
        image: "https://example.invalid/left.jpg",
        rightImage: "https://example.invalid/right.jpg",
      }),
    ).toEqual({
      image: "https://example.invalid/left.jpg",
      centerImage: null,
      rightImage: "https://example.invalid/right.jpg",
      panelCount: 2,
      isPaired: true,
      isTrifold: false,
    });

    // 3-panel panoramic spread.
    expect(
      normalizeGatefoldPanels({
        image: "https://example.invalid/trifold-panoramic.jpg",
        panelCount: 3,
      }),
    ).toEqual({
      image: "https://example.invalid/trifold-panoramic.jpg",
      centerImage: null,
      rightImage: null,
      panelCount: 3,
      isPaired: false,
      isTrifold: true,
    });

    // 3-photo triptych auto-infers panelCount = 3 even when omitted.
    expect(
      normalizeGatefoldPanels({
        image: "https://example.invalid/l.jpg",
        centerImage: "https://example.invalid/c.jpg",
        rightImage: "https://example.invalid/r.jpg",
      }),
    ).toEqual({
      image: "https://example.invalid/l.jpg",
      centerImage: "https://example.invalid/c.jpg",
      rightImage: "https://example.invalid/r.jpg",
      panelCount: 3,
      isPaired: true,
      isTrifold: true,
    });

    // Partial triple (center without right) safely drops orphan center.
    expect(
      normalizeGatefoldPanels({
        image: "https://example.invalid/l.jpg",
        centerImage: "https://example.invalid/c.jpg",
        panelCount: 3,
      }),
    ).toEqual({
      image: "https://example.invalid/l.jpg",
      centerImage: null,
      rightImage: null,
      panelCount: 3,
      isPaired: false,
      isTrifold: true,
    });

    // panelCount=3 with only left+right degrades to 2-panel paired.
    expect(
      normalizeGatefoldPanels({
        image: "https://example.invalid/l.jpg",
        rightImage: "https://example.invalid/r.jpg",
        panelCount: 3,
      }),
    ).toEqual({
      image: "https://example.invalid/l.jpg",
      centerImage: null,
      rightImage: "https://example.invalid/r.jpg",
      panelCount: 2,
      isPaired: true,
      isTrifold: false,
    });
  });

  it("extracts aspect ratios from Discogs CDN URLs when dimensions are encoded", () => {
    expect(
      inferAspectRatioFromUrl("https://i.discogs.com/abc/rs:fit/g:sm/q:90/h:600/w:1800/img.jpg"),
    ).toBeCloseTo(3.0);
    expect(
      inferAspectRatioFromUrl("https://i.discogs.com/abc/w:1200/h:600/img.jpg"),
    ).toBeCloseTo(2.0);
    expect(inferAspectRatioFromUrl("https://i.discogs.com/demo/plain.jpg")).toBeNull();
    expect(inferAspectRatioFromUrl(null)).toBeNull();
  });
});
