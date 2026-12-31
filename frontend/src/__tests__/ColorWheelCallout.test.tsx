import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColorSpectrumLab } from "../components/ColorSpectrumLab";
import {
  computeFloatingCalloutLayout,
  isPointInTriangle,
} from "../lib/colorWheelCallout";
import type { CoverPaletteMap, ReleaseSummary } from "../types";

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round((v + m) * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function makeRelease(id: number, title: string): ReleaseSummary {
  return {
    instance_id: id * 10,
    release_id: id,
    folder_id: 0,
    date_added: "2026-01-01",
    rating: 0,
    title,
    artists: [`Artist ${id}`],
    year: 2024,
    genres: ["Electronic"],
    styles: [],
    labels: [],
    formats: [{ name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP"] }],
    cover_image: null,
    thumb: null,
    master_id: null,
    media_condition: null,
    sleeve_condition: null,
    notes_text: null,
    lowest_price: 30,
    num_for_sale: 1,
    price_updated_at: null,
    track_titles: [],
    purchase: null,
    valuation: {
      fallback_value: 30,
      value_source: "marketplace",
      traded_market_value: 30,
      last_known_price: 30,
      gain_usd: null,
      gain_pct: null,
    },
  };
}

function buildTwentyFourReleases(): {
  items: ReleaseSummary[];
  palettes: CoverPaletteMap;
} {
  // 24 records evenly distributed around the wheel (15 deg per wedge starting at 12:00)
  // Record 1 is most vivid so it is selected by default at hue 0 deg (12:00).
  const items: ReleaseSummary[] = [];
  const palettes: CoverPaletteMap = {};
  for (let i = 0; i < 24; i++) {
    const id = i + 1;
    const hue = i * 15;
    const sat = i === 0 ? 0.92 : 0.72;
    const hex = hslToHex(hue, sat, 0.52);
    items.push(makeRelease(id, `Album ${String(id).padStart(2, "0")}`));
    palettes[String(id)] = {
      primary: hex,
      secondary: "#1a1612",
      accent: hex,
      is_monochrome: false,
      raw_primary: hex,
      raw_secondary: "#1a1612",
      raw_accent: hex,
    };
  }
  return { items, palettes };
}

function makePointerEvent(
  type: "pointerdown" | "pointermove" | "pointerup" | "pointerleave" | "pointerenter" | "pointerout",
  opts: {
    pointerId?: number;
    pointerType?: string;
    button?: number;
    clientX?: number;
    clientY?: number;
  } = {},
): MouseEvent {
  const evt = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: opts.button ?? 0,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
  });
  Object.defineProperty(evt, "pointerId", { value: opts.pointerId ?? 1 });
  Object.defineProperty(evt, "pointerType", { value: opts.pointerType ?? "mouse" });
  return evt;
}

function rectToWheelDist(
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number,
  wheelCx: number,
  wheelCy: number,
): number {
  const closestX = Math.max(cardX, Math.min(wheelCx, cardX + cardW));
  const closestY = Math.max(cardY, Math.min(wheelCy, cardY + cardH));
  return Math.hypot(closestX - wheelCx, closestY - wheelCy);
}

describe("colorWheelCallout geometry", () => {
  it("evaluates isPointInTriangle for inside, outside, boundary, degenerate, and non-finite inputs", () => {
    // Standard right triangle (0,0)-(10,0)-(0,10)
    expect(isPointInTriangle(2, 2, 0, 0, 10, 0, 0, 10)).toBe(true);
    expect(isPointInTriangle(8, 8, 0, 0, 10, 0, 0, 10)).toBe(false);
    // Boundary edge and vertex
    expect(isPointInTriangle(5, 0, 0, 0, 10, 0, 0, 10)).toBe(true);
    expect(isPointInTriangle(0, 0, 0, 0, 10, 0, 0, 10)).toBe(true);
    // Degenerate zero-area collinear triangle
    expect(isPointInTriangle(5, 5, 0, 0, 5, 5, 10, 10)).toBe(false);
    // Non-finite inputs
    expect(isPointInTriangle(Number.NaN, 2, 0, 0, 10, 0, 0, 10)).toBe(false);
  });

  it("places floating callout cards clear of the wheel rim across clock angles and rings", () => {
    const base = {
      stageW: 1160,
      stageH: 532,
      wheelCx: 580,
      wheelCy: 266,
      wheelW: 492,
      cardW: 268,
      cardH: 300,
    };
    const rimPx = (276 / 560) * base.wheelW;

    const cases: Array<{
      label: string;
      angleRad: number;
      anchorRadiusRatio: number;
      expectedSide: "left" | "right";
    }> = [
      { label: "1:30 right", angleRad: -Math.PI / 4, anchorRadiusRatio: 274 / 560, expectedSide: "right" },
      { label: "4:30 bottom-right", angleRad: Math.PI / 4, anchorRadiusRatio: 274 / 560, expectedSide: "right" },
      { label: "9:00 left", angleRad: Math.PI, anchorRadiusRatio: 274 / 560, expectedSide: "left" },
      { label: "12:00 top", angleRad: -Math.PI / 2, anchorRadiusRatio: 274 / 560, expectedSide: "right" },
      { label: "inner mono 10:30", angleRad: (-3 * Math.PI) / 4, anchorRadiusRatio: 110 / 560, expectedSide: "left" },
    ];

    for (const tc of cases) {
      const layout = computeFloatingCalloutLayout({
        ...base,
        angleRad: tc.angleRad,
        anchorRadiusRatio: tc.anchorRadiusRatio,
      });
      for (const value of Object.values(layout)) {
        if (typeof value === "number") {
          expect(Number.isFinite(value), `${tc.label} has finite coordinate`).toBe(true);
        }
      }
      expect(layout.side, tc.label).toBe(tc.expectedSide);
      expect(layout.cardX, tc.label).toBeGreaterThanOrEqual(4);
      expect(layout.cardX + base.cardW, tc.label).toBeLessThanOrEqual(base.stageW - 4);
      expect(layout.cardY, tc.label).toBeGreaterThanOrEqual(6);
      expect(layout.cardY + base.cardH, tc.label).toBeLessThanOrEqual(base.stageH - 6);
      expect(layout.elbowY, `${tc.label} horizontal entry`).toBeCloseTo(layout.attachY, 4);
      expect(layout.attachX, tc.label).toBeCloseTo(
        tc.expectedSide === "right" ? layout.cardX : layout.cardX + base.cardW,
        4,
      );
      const minDist = rectToWheelDist(
        layout.cardX,
        layout.cardY,
        base.cardW,
        base.cardH,
        base.wheelCx,
        base.wheelCy,
      );
      expect(minDist, `${tc.label} clears rim`).toBeGreaterThanOrEqual(rimPx);
    }
  });

  it("handles zero-sized stage/card inputs without producing NaN", () => {
    const layout = computeFloatingCalloutLayout({
      stageW: 0,
      stageH: 0,
      wheelCx: 0,
      wheelCy: 0,
      wheelW: 0,
      angleRad: Math.PI / 3,
      anchorRadiusRatio: 274 / 560,
      cardW: 0,
      cardH: 0,
    });
    for (const value of Object.values(layout)) {
      if (typeof value === "number") {
        expect(Number.isNaN(value)).toBe(false);
        expect(Number.isFinite(value)).toBe(true);
      }
    }
  });
});

describe("ColorSpectrumLab floating callout & sticky hover", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setupMockedSvgWheel(onOpenRelease = vi.fn()) {
    const { items, palettes } = buildTwentyFourReleases();
    const view = render(
      <ColorSpectrumLab
        items={items}
        palettes={palettes}
        paletteStatus="ready"
        onOpenRelease={onOpenRelease}
      />,
    );
    const svg = screen.getByRole("img", {
      name: "Interactive RGB Color Wheel of collection covers",
    });
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 560,
      bottom: 560,
      width: 560,
      height: 560,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const hitArea = screen.getByTestId("color-wheel-hit-area");
    const floatingCard = screen.getByTestId("color-wheel-floating-card");
    const leaderSvg = screen.getByTestId("color-wheel-leader");
    return { ...view, svg, hitArea, floatingCard, leaderSvg, onOpenRelease };
  }

  it("renders floating card without Open Record button, shows click-to-open hint, and renders bar cue", () => {
    const { floatingCard, leaderSvg } = setupMockedSvgWheel();
    expect(floatingCard).toBeInTheDocument();
    expect(
      within(floatingCard).queryByRole("button", { name: /open record/i }),
    ).not.toBeInTheDocument();
    const clickHint = within(floatingCard).getByTestId("color-wheel-click-hint");
    expect(clickHint).toHaveTextContent("Click highlighted bar to open");
    expect(screen.getByTestId("color-wheel-bar-cue")).toBeInTheDocument();

    const polylines = leaderSvg.querySelectorAll("polyline");
    expect(polylines).toHaveLength(2);
    const pointsAttr = polylines[1].getAttribute("points") ?? "";
    expect(pointsAttr).not.toContain("NaN");
    const pairs = pointsAttr.trim().split(/\s+/);
    expect(pairs).toHaveLength(3);
    for (const pair of pairs) {
      const [x, y] = pair.split(",").map(Number);
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
    }

    fireEvent.click(screen.getByRole("button", { name: "Cover Art" }));
    expect(clickHint).toHaveTextContent("Click highlighted cover to open");
  });

  it("toggles cursor-pointer when hovering a wedge or center hub and resets outside", () => {
    const { hitArea } = setupMockedSvgWheel();
    expect(hitArea).toHaveClass("cursor-default");

    // Hover 3:00 wedge
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: 470, clientY: 280 }));
    expect(hitArea).toHaveClass("cursor-pointer");

    // Move outside wheel
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: 565, clientY: 280 }));
    expect(hitArea).toHaveClass("cursor-default");

    // Hover center hub
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: 280, clientY: 280 }));
    expect(hitArea).toHaveClass("cursor-pointer");

    // Pointer leave
    fireEvent(hitArea, makePointerEvent("pointerout", { pointerType: "mouse", clientX: 600, clientY: 280 }));
    expect(hitArea).toHaveClass("cursor-default");
  });

  it("keeps hovered wedge selected when mouse moves outside the wheel and leaves (no snap-back)", () => {
    const { hitArea, floatingCard } = setupMockedSvgWheel();
    // Default vivid record is Album 01 (at 12:00)
    expect(floatingCard).toHaveTextContent("Album 01");

    // Hover 3:00 wedge (index 6 -> hue 90 deg -> Album 07): (470, 280) is dist 190 from (280, 280)
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: 470, clientY: 280 }));
    expect(floatingCard).toHaveTextContent("Album 07");

    // Move outside wheel radius (dist > 278) -> (565, 280) is dist 285
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: 565, clientY: 280 }));
    expect(floatingCard).toHaveTextContent("Album 07");

    // Pointer leave hit area -> must STILL stay on Album 07 (never snaps back to Album 01)
    fireEvent(hitArea, makePointerEvent("pointerout", { pointerType: "mouse", clientX: 600, clientY: 280 }));
    expect(floatingCard).toHaveTextContent("Album 07");
  });

  it("holds active wedge briefly inside the safe-triangle hover corridor toward the floating card", () => {
    vi.useFakeTimers();
    const { hitArea, floatingCard } = setupMockedSvgWheel();
    vi.spyOn(floatingCard, "getBoundingClientRect").mockReturnValue({
      left: 560,
      top: 120,
      right: 810,
      bottom: 420,
      width: 250,
      height: 300,
      x: 560,
      y: 120,
      toJSON: () => ({}),
    } as DOMRect);

    // Hover 2:30 wedge (index 5 -> 75 deg -> Album 06)
    const r = 190;
    const rad5 = -Math.PI / 2 + ((5 * 15 + 7.5) * Math.PI) / 180;
    const ax = 280 + r * Math.cos(rad5);
    const ay = 280 + r * Math.sin(rad5);
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: ax, clientY: ay }));
    expect(floatingCard).toHaveTextContent("Album 06");

    // Sweep diagonally right toward the floating card crossing wedge 7 (index 6 -> Album 07)
    const rad6 = -Math.PI / 2 + ((6 * 15 + 7.5) * Math.PI) / 180;
    const bx = 280 + 230 * Math.cos(rad6);
    const by = 280 + 230 * Math.sin(rad6);
    expect(bx).toBeGreaterThan(ax);
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: bx, clientY: by }));
    // Still held steady on Album 06 during corridor crossing
    expect(floatingCard).toHaveTextContent("Album 06");

    // Dwelling on Album 07 for 220ms switches selection to Album 07
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(floatingCard).toHaveTextContent("Album 07");

    // Re-enter corridor and enter floating card -> cancels pending switch
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: ax, clientY: ay }));
    expect(floatingCard).toHaveTextContent("Album 06");
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: bx, clientY: by }));
    fireEvent.pointerEnter(floatingCard, { pointerType: "mouse", clientX: 570, clientY: 270 });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(floatingCard).toHaveTextContent("Album 06");
  });

  it("opens a release directly on quick mouse click while keeping touch tap-1 select / tap-2 open", () => {
    const onOpenRelease = vi.fn();
    const { hitArea, floatingCard } = setupMockedSvgWheel(onOpenRelease);
    expect(floatingCard).toHaveTextContent("Album 01");

    // Quick mouse click on 3:00 wedge (Album 07, release_id 7) opens directly without pre-selection
    fireEvent(hitArea, makePointerEvent("pointerdown", { pointerType: "mouse", pointerId: 1, button: 0, clientX: 470, clientY: 280 }));
    fireEvent(hitArea, makePointerEvent("pointerup", { pointerType: "mouse", pointerId: 1, button: 0, clientX: 470, clientY: 280 }));
    expect(onOpenRelease).toHaveBeenCalledTimes(1);
    expect(onOpenRelease).toHaveBeenLastCalledWith(expect.anything(), 7);

    // Touch tap 1 on 9:00 wedge (index 18 -> Album 19, release_id 19) selects only
    fireEvent(hitArea, makePointerEvent("pointerdown", { pointerType: "touch", pointerId: 2, clientX: 90, clientY: 280 }));
    fireEvent(hitArea, makePointerEvent("pointerup", { pointerType: "touch", pointerId: 2, clientX: 90, clientY: 280 }));
    expect(floatingCard).toHaveTextContent("Album 19");
    expect(onOpenRelease).toHaveBeenCalledTimes(1);

    // Touch tap 2 on already-selected Album 19 opens release 19
    fireEvent(hitArea, makePointerEvent("pointerdown", { pointerType: "touch", pointerId: 3, clientX: 90, clientY: 280 }));
    fireEvent(hitArea, makePointerEvent("pointerup", { pointerType: "touch", pointerId: 3, clientX: 90, clientY: 280 }));
    expect(onOpenRelease).toHaveBeenCalledTimes(2);
    expect(onOpenRelease).toHaveBeenLastCalledWith(expect.anything(), 19);
  });

  it("caches SVG bounding rect across hover sweeps and invalidates cleanly on scroll", () => {
    const { svg, hitArea, floatingCard } = setupMockedSvgWheel();
    const rectSpy = vi.spyOn(svg, "getBoundingClientRect");
    rectSpy.mockClear();

    const getScreenCtmSpy = vi.fn(() => null);
    Object.defineProperty(svg, "getScreenCTM", {
      configurable: true,
      value: getScreenCtmSpy,
    });

    // Sweep across 12 wedges on the wheel
    const r = 190;
    for (let i = 0; i < 12; i++) {
      const rad = -Math.PI / 2 + ((i * 30 + 7.5) * Math.PI) / 180;
      fireEvent(
        hitArea,
        makePointerEvent("pointermove", {
          pointerType: "mouse",
          clientX: 280 + r * Math.cos(rad),
          clientY: 280 + r * Math.sin(rad),
        }),
      );
    }

    // Only 1 initial rect read to warm the cache across all 12 pointermove frames, 0 getScreenCTM calls
    expect(rectSpy).toHaveBeenCalledTimes(1);
    expect(getScreenCtmSpy).not.toHaveBeenCalled();

    // After a scroll event shifts the wheel vertically, the next pointermove refreshes the cache once
    rectSpy.mockReturnValue({
      left: 0,
      top: 100,
      right: 560,
      bottom: 660,
      width: 560,
      height: 560,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect);
    window.dispatchEvent(new Event("scroll"));

    // 3:00 wedge in shifted coordinates (clientY = 280 + 100 = 380) -> Album 07
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: 470, clientY: 380 }));
    expect(rectSpy).toHaveBeenCalledTimes(2);
    expect(floatingCard).toHaveTextContent("Album 07");

    // Subsequent move without scroll reuses the refreshed cache
    fireEvent(hitArea, makePointerEvent("pointermove", { pointerType: "mouse", clientX: 90, clientY: 380 }));
    expect(rectSpy).toHaveBeenCalledTimes(2);
    expect(floatingCard).toHaveTextContent("Album 19");
  });
});
