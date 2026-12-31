import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ColorSpectrumLab } from "../components/ColorSpectrumLab";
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

function makeRelease(id: number): ReleaseSummary {
  return {
    instance_id: id * 10,
    release_id: id,
    folder_id: 0,
    date_added: "2026-01-01",
    rating: 0,
    title: `Record ${id}`,
    artists: [`Artist ${id}`],
    year: 2024,
    genres: ["Electronic"],
    styles: [],
    labels: [],
    formats: [{ name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP"] }],
    cover_image: `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="%23${((id * 2654435761) >>> 8 & 0xffffff).toString(16).padStart(6, "0")}"/></svg>`,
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

function buildDataset(count: number, hues: number[], monoCount = 0): {
  items: ReleaseSummary[];
  palettes: CoverPaletteMap;
} {
  const items: ReleaseSummary[] = [];
  const palettes: CoverPaletteMap = {};
  for (let i = 0; i < count; i++) {
    const id = i + 1;
    items.push(makeRelease(id));
    if (i < monoCount) {
      const gray = hslToHex(0, 0.04, 0.18 + (i / Math.max(1, monoCount)) * 0.6);
      palettes[String(id)] = {
        primary: gray,
        secondary: "#181512",
        accent: gray,
        is_monochrome: true,
        raw_primary: gray,
        raw_secondary: "#181512",
        raw_accent: gray,
      };
    } else {
      const h = hues[(i - monoCount) % hues.length];
      const hex = hslToHex(h, 0.78, 0.52);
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
  }
  return { items, palettes };
}

describe("ColorSpectrumLab scaling modes", () => {
  it("renders jewel-dial mode with 360° reference rim and collapses empty mono ring for 5 chromatic records", () => {
    const { items, palettes } = buildDataset(5, [10, 14, 120, 215, 330], 0);
    render(
      <ColorSpectrumLab
        items={items}
        palettes={palettes}
        paletteStatus="ready"
        onOpenRelease={vi.fn()}
      />,
    );

    expect(screen.getByText("5 chromatic · 0 mono")).toBeInTheDocument();
    const svg = screen.getByRole("img", {
      name: "Interactive RGB Color Wheel of collection covers",
    });
    // 72 tiny 5° reference rim segments at r=263
    const rimArcs = svg.querySelectorAll('path[stroke-width="2.5"]');
    expect(rimArcs).toHaveLength(72);

    // No run-out groove divider (stroke-width="6") when monoEntries is empty
    const grooveDivider = svg.querySelector('circle[stroke-width="6"]');
    expect(grooveDivider).toBeNull();

    // Jewel arcs should span inward to r=70 when 0 mono
    const jewelPaths = Array.from(svg.querySelectorAll('path[stroke="#0f0c0a"]:not([fill="none"])'));
    expect(jewelPaths).toHaveLength(5);
    expect(jewelPaths[0].getAttribute("d")).toContain("A 70.00 70.00");
  });

  it("renders 10 records in Cover Art mode on a single generous orbital ring (r=165)", () => {
    const { items, palettes } = buildDataset(10, [0, 35, 70, 120, 170, 220, 260, 310], 2);
    render(
      <ColorSpectrumLab
        items={items}
        palettes={palettes}
        paletteStatus="ready"
        onOpenRelease={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cover Art" }));

    const svg = screen.getByRole("img", {
      name: "Interactive RGB Color Wheel of collection covers",
    });
    // Only 1 ring track circle at r=165 (none of the 4 sparse bands rendered)
    const sparseTracks = svg.querySelectorAll('circle[stroke="rgba(242,236,225,0.06)"]');
    expect(sparseTracks).toHaveLength(0);
    const singleTrack = svg.querySelectorAll('circle[r="165"]');
    expect(singleTrack).toHaveLength(1);

    // 10 static cover circles + 1 active zoomed circle, large tile radius >= 24 and <= 42
    const clipCircles = svg.querySelectorAll('clipPath[id^="wclip-"] circle');
    expect(clipCircles).toHaveLength(10);
    const tileR = Number(clipCircles[0].getAttribute("r"));
    expect(tileR).toBeGreaterThanOrEqual(24);
    expect(tileR).toBeLessThanOrEqual(42);
  });

  it("aggregates 250 chromatic records into 72 hue bins with Prev/Next stepper and caps Cover Art to 96 covers", () => {
    // Cluster multiple records in the same hue bins (only 10 distinct hues across 250 records)
    const { items, palettes } = buildDataset(
      250,
      [12, 48, 82, 124, 162, 198, 232, 268, 304, 342],
      0,
    );
    render(
      <ColorSpectrumLab
        items={items}
        palettes={palettes}
        paletteStatus="ready"
        onOpenRelease={vi.fn()}
      />,
    );

    expect(screen.getByText("72 hue bins · 250 chromatic · 0 mono")).toBeInTheDocument();

    // Active bin has 25 records in hue -> stepper displays "1 of 25 in hue"
    expect(screen.getAllByText("1 of 25 in hue").length).toBeGreaterThan(0);

    const nextButtons = screen.getAllByRole("button", { name: "Next record in bin" });
    fireEvent.click(nextButtons[0]);
    expect(screen.getAllByText("2 of 25 in hue").length).toBeGreaterThan(0);

    const prevButtons = screen.getAllByRole("button", { name: "Previous record in bin" });
    fireEvent.click(prevButtons[0]);
    expect(screen.getAllByText("1 of 25 in hue").length).toBeGreaterThan(0);
    // Wrapping backwards from 1 -> 25
    fireEvent.click(prevButtons[0]);
    expect(screen.getAllByText("25 of 25 in hue").length).toBeGreaterThan(0);

    // Switch to Cover Art mode -> capped to 96 covers + Shuffle button
    fireEvent.click(screen.getByRole("button", { name: "Cover Art" }));
    expect(screen.getByText("Showing 96 of 250 covers")).toBeInTheDocument();

    const svg = screen.getByRole("img", {
      name: "Interactive RGB Color Wheel of collection covers",
    });
    const beforeClips = Array.from(svg.querySelectorAll('clipPath[id^="wclip-"]')).map((el) => el.id);
    expect(beforeClips).toHaveLength(96);

    fireEvent.click(screen.getByRole("button", { name: /Shuffle/i }));
    const afterClips = Array.from(svg.querySelectorAll('clipPath[id^="wclip-"]')).map((el) => el.id);
    expect(afterClips).toHaveLength(96);
    expect(afterClips.join(",")).not.toBe(beforeClips.join(","));
  });

  it("exposes transition origin markers on desktop floating card and mobile Spotlight Dock and passes the card element on click", () => {
    const { items, palettes } = buildDataset(4, [20, 110, 210, 320], 0);
    const onOpenRelease = vi.fn();
    const { container } = render(
      <ColorSpectrumLab
        items={items}
        palettes={palettes}
        paletteStatus="ready"
        onOpenRelease={onOpenRelease}
      />,
    );

    const desktopCard = container.querySelector<HTMLElement>(
      '[data-testid="color-wheel-floating-card"]',
    );
    expect(desktopCard).not.toBeNull();
    const releaseId = Number(desktopCard!.getAttribute("data-release-card"));
    expect(releaseId).toBeGreaterThan(0);
    expect(desktopCard!.querySelector("[data-transition-cover]")).not.toBeNull();
    expect(desktopCard!.querySelector("[data-transition-cover-media]")).not.toBeNull();

    const cards = Array.from(
      container.querySelectorAll<HTMLElement>(`[data-release-card="${releaseId}"]`),
    );
    expect(cards).toHaveLength(2);
    const mobileDock = cards.find((el) => el !== desktopCard)!;
    expect(mobileDock.querySelector("[data-transition-cover]")).not.toBeNull();
    expect(mobileDock.querySelector("[data-transition-cover-media]")).not.toBeNull();

    // Hint button and desktop cover/title button call onOpenRelease with a card containing [data-transition-cover]
    const hintBtn = screen.getByTestId("color-wheel-click-hint");
    expect(hintBtn.tagName).toBe("BUTTON");
    fireEvent.click(hintBtn);
    const hintArg = onOpenRelease.mock.calls[0][0] as HTMLElement | null;
    expect(hintArg?.querySelector("[data-transition-cover]")).not.toBeNull();

    const desktopHeaderBtn = desktopCard!.querySelector<HTMLButtonElement>("button")!;
    fireEvent.click(desktopHeaderBtn);
    const headerArg = onOpenRelease.mock.calls[1][0] as HTMLElement | null;
    expect(headerArg?.querySelector("[data-transition-cover]")).not.toBeNull();

    // Mobile Open button passes the mobile dock element specifically
    const mobileOpenBtn = Array.from(mobileDock.querySelectorAll("button")).find((b) =>
      /^\s*Open\s*$/i.test(b.textContent || ""),
    )!;
    fireEvent.click(mobileOpenBtn);
    expect(onOpenRelease).toHaveBeenLastCalledWith(mobileDock, releaseId);
  });
});
