import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { StatsPage } from "../pages/StatsPage";
import type { PortfolioStats, RarityItem, ReleaseSummary } from "../types";

vi.mock("../lib/discSpriteCache", () => ({
  getDiscSprite: () => null,
  buildDiscSpriteKey: (req: { releaseId: number; discIdx: number }) =>
    `${req.releaseId}-${req.discIdx}`,
  buildDiscFallbackKey: (disc: { finish: string; base: string }) =>
    `${disc.finish}|${disc.base}`,
  cancelDiscSpriteCacheCleanup: vi.fn(),
  scheduleDiscSpriteCacheCleanup: vi.fn(),
}));

vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ResponsiveContainer: Pass,
    LineChart: Pass,
    BarChart: Pass,
    ComposedChart: Pass,
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    Legend: () => null,
    ReferenceArea: () => null,
    Line: () => null,
    Bar: () => null,
  };
});

function makeRelease(releaseId: number, title: string, formatText: string): ReleaseSummary {
  return {
    instance_id: releaseId * 10,
    release_id: releaseId,
    folder_id: 0,
    date_added: "2026-01-01",
    rating: 0,
    title,
    artists: [`Artist ${releaseId}`],
    year: 2024,
    genres: ["Stage & Screen"],
    styles: ["Soundtrack"],
    labels: [],
    formats: [{ name: "Vinyl", qty: "1", text: formatText, descriptions: ["LP"] }],
    cover_image: null,
    thumb: null,
    master_id: null,
    media_condition: null,
    sleeve_condition: null,
    notes_text: null,
    lowest_price: 50,
    num_for_sale: 2,
    price_updated_at: null,
    track_titles: [],
    purchase: null,
    valuation: {
      fallback_value: 50,
      value_source: "marketplace",
      traded_market_value: 50,
      last_known_price: 50,
      gain_usd: null,
      gain_pct: null,
    },
  };
}

function makeRarityItem(idx: number, overrides: Partial<RarityItem> = {}): RarityItem {
  return {
    release_id: 100 + idx,
    title: `Rarity Title ${idx}`,
    artists: [`Artist ${idx}`],
    year: 2020 + (idx % 5),
    cover_image: null,
    have: idx * 5,
    want: idx * 10,
    want_have_ratio: 2.0,
    num_for_sale: 2,
    lowest_price: 50,
    display_price: 50,
    pressing_label: "2×LP · Splatter",
    edition_stamp: null,
    ...overrides,
  };
}

const BASE_STATS: PortfolioStats = {
  total_records: 10,
  records_with_purchase: 8,
  records_missing_purchase: 2,
  records_missing_purchase_date: 0,
  total_cost_usd: 400,
  fallback_value_usd: 650,
  realtime_listings_usd: 600,
  traded_cost_usd: 400,
  traded_market_usd: 650,
  traded_gain_usd: 250,
  traded_gain_pct: 62.5,
  discogs_min_usd: 500,
  discogs_median_usd: 650,
  discogs_max_usd: 900,
  discogs_value_date: "2026-12-27",
  avg_cost_usd: 50,
  avg_value_usd: 65,
  preorders_count: 0,
  preorders_spend_usd: 0,
  unassigned_count: 0,
  unassigned_spend_usd: 0,
  price_floor_usd: 2,
  winners: [],
  losers: [],
  series: [
    {
      date: "2026-12-27",
      fallback_value: 650,
      realtime_value: 600,
      cost_basis: 400,
      priced_count: 8,
      item_count: 10,
      discogs_min: 500,
      discogs_median: 650,
      discogs_max: 900,
    },
  ],
  by_style: [{ label: "Soundtrack", count: 6, spend_usd: 250, value_usd: 400 }],
  by_genre: [{ label: "Stage & Screen", count: 6, spend_usd: 250, value_usd: 400 }],
  by_year: [{ label: "2024", count: 4, spend_usd: 150, value_usd: 250 }],
  by_decade: [{ label: "2020s", count: 10, spend_usd: 400, value_usd: 650 }],
  by_retailer: [{ label: "Laced", count: 5, spend_usd: 250, value_usd: 400 }],
  by_format: [{ label: "LP", count: 9, spend_usd: 380, value_usd: 620 }],
  acquisitions_by_month: [{ month: "2026-12", count: 2, spend_usd: 100 }],
  acquisitions_confirmed_by_month: [{ month: "2026-12", count: 2, spend_usd: 100 }],
  flatline_start: null,
  flatline_end: null,
};

describe("StatsPage Portfolio & Collector DNA sub-tabs", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("defaults to Portfolio tab with financial KPIs and charts", () => {
    const paletteSpy = vi.spyOn(api, "getCoverPalettes").mockResolvedValue({ palettes: {} });

    render(
      <StatsPage
        items={[makeRelease(1, "Crimson Tide", "Red Splatter")]}
        stats={BASE_STATS}
        loading={false}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(screen.getByRole("tab", { name: "Portfolio" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Collector DNA" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(screen.getByText("Total Cost")).toBeInTheDocument();
    expect(screen.getByText("Portfolio Value (Fallback)")).toBeInTheDocument();
    expect(screen.getByText("Net Gain (Traded)")).toBeInTheDocument();
    expect(screen.getByText("Discogs Official Value")).toBeInTheDocument();
    expect(screen.getByText("Portfolio Value Over Time")).toBeInTheDocument();
    expect(screen.getByText("Top Winners")).toBeInTheDocument();
    expect(screen.getByText("Top Losers")).toBeInTheDocument();
    expect(screen.getByText("Spend by Retailer (USD)")).toBeInTheDocument();
    expect(screen.getByText("Acquisitions & Spend by Month")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All (w/ fallback)" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmed dates" })).not.toBeInTheDocument();
    expect(screen.queryByText("RGB Color Wheel")).not.toBeInTheDocument();
    expect(paletteSpy).not.toHaveBeenCalled();
  });

  it("shows date-source toggle and missing-date note only when records_missing_purchase_date > 0", () => {
    const onOpenTriage = vi.fn();
    render(
      <StatsPage
        items={[makeRelease(1, "Crimson Tide", "Red Splatter")]}
        stats={{ ...BASE_STATS, records_missing_purchase_date: 3 }}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenTriage={onOpenTriage}
      />,
    );

    expect(screen.getByRole("button", { name: "All (w/ fallback)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmed dates" })).toBeInTheDocument();
    expect(screen.getByText(/3 purchases are missing a purchase date/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Triage dates/i }));
    expect(onOpenTriage).toHaveBeenCalledTimes(1);
  });

  it("switches to Collector DNA, lazy-fetches palettes once, and renders wheel, crate, rarity, and breakdowns", async () => {
    const paletteSpy = vi.spyOn(api, "getCoverPalettes").mockResolvedValue({
      palettes: {
        "1": {
          primary: "#c0392b",
          secondary: "#2c1e1a",
          accent: "#e74c3c",
          is_monochrome: false,
          raw_primary: "#c0392b",
          raw_secondary: "#2c1e1a",
          raw_accent: "#e74c3c",
        },
      },
    });
    const onSelectRelease = vi.fn();
    const onPrepareTransition = vi.fn();
    const rarest = Array.from({ length: 6 }, (_, i) =>
      makeRarityItem(i + 1, {
        title: `Rare LP ${i + 1}`,
        num_for_sale: i === 0 ? 0 : 3,
        edition_stamp: i === 0 ? "#42 / 500" : null,
      }),
    );
    const demand = Array.from({ length: 6 }, (_, i) =>
      makeRarityItem(i + 10, {
        title: `Demand LP ${i + 1}`,
        want_have_ratio: 6 - i * 0.5,
      }),
    );

    render(
      <StatsPage
        items={[
          makeRelease(1, "Crimson Tide", "Red Splatter"),
          makeRelease(2, "Midnight Pressing", "Black"),
        ]}
        stats={{
          ...BASE_STATS,
          rarest_pressings: rarest,
          highest_demand: demand,
          rarity_summary: {
            tracked_count: 113,
            median_have: 142,
            high_demand_count: 19,
            off_market_count: 9,
            numbered_count: 12,
          },
          pressing_breakdown: {
            total_discs: 24,
            colored_count: 8,
            standard_black_count: 2,
            by_finish: [
              { label: "Liquid-Filled", count: 1, pct: 10, spend_usd: 80, value_usd: 150 },
              { label: "Picture Disc", count: 1, pct: 10, spend_usd: 40, value_usd: 60 },
              { label: "Splatter", count: 2, pct: 20, spend_usd: 90, value_usd: 140 },
              { label: "Marble / Swirl / Galaxy", count: 1, pct: 10, spend_usd: 50, value_usd: 80 },
              { label: "Translucent / Clear", count: 2, pct: 20, spend_usd: 70, value_usd: 100 },
              { label: "Solid Colored", count: 1, pct: 10, spend_usd: 30, value_usd: 40 },
              { label: "Classic Black", count: 2, pct: 20, spend_usd: 40, value_usd: 80 },
            ],
            by_disc_config: [
              { label: "Box Set", count: 1, pct: 10, spend_usd: 100, value_usd: 200 },
              { label: "2×LP", count: 5, pct: 50, spend_usd: 200, value_usd: 320 },
              { label: "1×LP", count: 4, pct: 40, spend_usd: 100, value_usd: 130 },
            ],
            by_edition_trait: [
              { label: "Limited Edition", count: 6, pct: 60, spend_usd: 260, value_usd: 450 },
              { label: "Gatefold", count: 4, pct: 40, spend_usd: 180, value_usd: 280 },
            ],
          },
        }}
        loading={false}
        onSelectRelease={onSelectRelease}
        onPrepareTransition={onPrepareTransition}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Collector DNA" }));

    expect(screen.getByRole("tab", { name: "Collector DNA" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitFor(() => expect(paletteSpy).toHaveBeenCalledTimes(1));

    // Wheel & Pressing Crate sections
    expect(screen.getByText("Chromatic Spectrum")).toBeInTheDocument();
    expect(screen.getByText("RGB Color Wheel")).toBeInTheDocument();
    const wheelSvg = screen.getByRole("img", {
      name: "Interactive RGB Color Wheel of collection covers",
    });
    expect(wheelSvg.style.touchAction).not.toBe("none");
    expect(wheelSvg.style.pointerEvents).toBe("none");
    const touchGroups = Array.from(wheelSvg.querySelectorAll("g")).filter(
      (g) => g.style.touchAction === "none",
    );
    expect(touchGroups).toHaveLength(0);
    const hitArea = screen.getByTestId("color-wheel-hit-area");
    expect(hitArea.tagName).toBe("DIV");
    expect(hitArea).toHaveClass("rounded-full");
    expect(hitArea.style.touchAction).toBe("none");
    expect(hitArea.style.pointerEvents).toBe("auto");
    expect(screen.queryByText("Chromatic Hive")).not.toBeInTheDocument();
    expect(screen.getByText("Interactive Wax Crate")).toBeInTheDocument();
    expect(screen.getByText("Pressing Crate")).toBeInTheDocument();

    // Rarity & Demand Insights
    expect(screen.getByText("Rarity & Demand Insights")).toBeInTheDocument();
    expect(screen.getByText("Median Owners")).toBeInTheDocument();
    expect(screen.getByText("142")).toBeInTheDocument();
    expect(screen.getByText("High Demand (>1×)")).toBeInTheDocument();
    expect(screen.getByText("Off-Market (0 Listed)")).toBeInTheDocument();
    expect(screen.getByText("Numbered Editions")).toBeInTheDocument();

    // Top 5 visible by default
    expect(screen.getByText("Rare LP 1")).toBeInTheDocument();
    expect(screen.getByText("Rare LP 5")).toBeInTheDocument();
    expect(screen.queryByText("Rare LP 6")).not.toBeInTheDocument();
    expect(screen.getByText("#42 / 500")).toBeInTheDocument();
    expect(screen.getByText("Off-market")).toBeInTheDocument();

    // Toggle Show all on Rarest card
    const toggleButtons = screen.getAllByRole("button", { name: "Show all (6)" });
    fireEvent.click(toggleButtons[0]);
    expect(screen.getByText("Rare LP 6")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();

    // Click row triggers transition & navigation
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute("data-transition-cover")) {
          return {
            top: 210,
            left: 50,
            right: 90,
            bottom: 250,
            width: 40,
            height: 40,
            x: 50,
            y: 210,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          top: 200,
          left: 40,
          right: 440,
          bottom: 260,
          width: 400,
          height: 60,
          x: 40,
          y: 200,
          toJSON: () => ({}),
        } as DOMRect;
      });
    try {
      fireEvent.click(screen.getByText("Rare LP 1").closest("button")!);
      expect(onPrepareTransition).toHaveBeenCalledTimes(1);
      expect(onPrepareTransition).toHaveBeenCalledWith({
        releaseId: 101,
        cardRect: { top: 200, left: 40, width: 400, height: 60 },
        coverRect: { top: 210, left: 50, width: 40, height: 40 },
      });
      expect(onSelectRelease).toHaveBeenCalledWith(101);
    } finally {
      rectSpy.mockRestore();
    }

    // Pressing & Variant Breakdowns + Styles / Year / Genres
    expect(screen.getByText("Pressing & Variant Breakdowns")).toBeInTheDocument();
    expect(screen.getByText(/24 total discs · 80% colored \(8\/10\)/)).toBeInTheDocument();
    const finishBar = screen.getByRole("img", { name: "Vinyl finish mix bar" });
    expect(within(finishBar).getAllByTitle(/\(\d+\.\d%\)/)).toHaveLength(7);
    expect(screen.getByTitle("Liquid-Filled: 1 (10.0%)")).toHaveStyle({
      backgroundColor: "#6eb5c0",
    });
    expect(screen.getByTitle("Classic Black: 2 (20.0%)")).toHaveStyle({
      backgroundColor: "#4a423a",
    });
    expect(screen.getByText("Disc Configurations")).toBeInTheDocument();
    expect(screen.getByText("Collector Traits")).toBeInTheDocument();
    expect(screen.getByText("Limited Edition")).toBeInTheDocument();
    expect(screen.getByText("Top Styles")).toBeInTheDocument();
    expect(screen.getByText("Release Year Distribution")).toBeInTheDocument();
    expect(screen.getByText("Genres")).toBeInTheDocument();
    expect(screen.queryByText("Formats & Editions")).not.toBeInTheDocument();

    // Switching back and forth reuses cached palettes
    fireEvent.click(screen.getByRole("tab", { name: "Portfolio" }));
    fireEvent.click(screen.getByRole("tab", { name: "Collector DNA" }));
    expect(paletteSpy).toHaveBeenCalledTimes(1);
  });

  it("warms colors for covers without a palette once, then refreshes the wheel", async () => {
    const red = {
      primary: "#c0392b",
      secondary: "#2c1e1a",
      accent: "#e74c3c",
      is_monochrome: false,
    };
    const blue = { primary: "#2b59c0", secondary: "#1a1e2c", accent: "#3c6ee7", is_monochrome: false };
    const paletteSpy = vi
      .spyOn(api, "getCoverPalettes")
      .mockResolvedValueOnce({ palettes: { "1": red } })
      .mockResolvedValueOnce({ palettes: { "1": red, "2": blue } });
    const warmSpy = vi
      .spyOn(api, "warmCoverPalettes")
      .mockResolvedValue({ total: 2, cached: 1, newly_extracted: 1, failed: 0 });
    const withCover = (id: number, title: string) => ({
      ...makeRelease(id, title, "Black"),
      cover_image: `https://example.invalid/${id}.jpg`,
    });

    render(
      <StatsPage
        items={[withCover(1, "Crimson Tide"), withCover(2, "Blue Note")]}
        stats={BASE_STATS}
        loading={false}
        onSelectRelease={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Collector DNA" }));

    await waitFor(() => expect(paletteSpy).toHaveBeenCalledTimes(2));
    expect(warmSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText(/\d+ missing/)).not.toBeInTheDocument());
    expect(screen.getByText(/2 chromatic/)).toBeInTheDocument();
  });

  it("scrubs across angles on the circular HTML color-wheel hit area and prevents native touchmove", async () => {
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

    const paletteSpy = vi.spyOn(api, "getCoverPalettes").mockResolvedValue({
      palettes: {
        "1": {
          primary: "#c0392b",
          secondary: "#2c1e1a",
          accent: "#e74c3c",
          is_monochrome: false,
          raw_primary: "#c0392b",
          raw_secondary: "#2c1e1a",
          raw_accent: "#e74c3c",
        },
        "2": {
          primary: "#2980b9",
          secondary: "#12202b",
          accent: "#3498db",
          is_monochrome: false,
          raw_primary: "#2980b9",
          raw_secondary: "#12202b",
          raw_accent: "#3498db",
        },
      },
    });
    const onSelectRelease = vi.fn();
    let rectSpy: ReturnType<typeof vi.spyOn> | undefined;

    try {
      render(
        <StatsPage
          items={[
            makeRelease(1, "Crimson Tide", "Red Splatter"),
            makeRelease(2, "Azure Sky", "Blue Marble"),
          ]}
          stats={BASE_STATS}
          activeSubTab="dna"
          loading={false}
          onSelectRelease={onSelectRelease}
        />,
      );

      await waitFor(() => expect(paletteSpy).toHaveBeenCalledTimes(1));

      const wheelSvg = screen.getByRole("img", {
        name: "Interactive RGB Color Wheel of collection covers",
      });
      const hitArea = screen.getByTestId("color-wheel-hit-area");
      rectSpy = vi.spyOn(wheelSvg, "getBoundingClientRect").mockReturnValue({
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

      const wheelSection = screen.getByRole("heading", { name: "RGB Color Wheel" }).closest("section")!;
      const wheelScope = within(wheelSection);

      const touchMove = new Event("touchmove", { bubbles: true, cancelable: true });
      hitArea.dispatchEvent(touchMove);
      expect(touchMove.defaultPrevented).toBe(true);

      fireEvent.pointerDown(hitArea, {
        pointerId: 1,
        button: 0,
        pointerType: "touch",
        clientX: 480,
        clientY: 280,
      });
      expect(wheelScope.getAllByText("Crimson Tide").length).toBeGreaterThan(0);
      expect(wheelScope.queryByText("Azure Sky")).not.toBeInTheDocument();

      fireEvent.pointerMove(hitArea, {
        pointerId: 1,
        pointerType: "touch",
        clientX: 80,
        clientY: 280,
      });
      expect(wheelScope.getAllByText("Azure Sky").length).toBeGreaterThan(0);
      expect(wheelScope.queryByText("Crimson Tide")).not.toBeInTheDocument();

      fireEvent.pointerMove(hitArea, {
        pointerId: 1,
        pointerType: "touch",
        clientX: 480,
        clientY: 280,
      });
      expect(wheelScope.getAllByText("Crimson Tide").length).toBeGreaterThan(0);
      expect(wheelScope.queryByText("Azure Sky")).not.toBeInTheDocument();

      fireEvent.pointerUp(hitArea, {
        pointerId: 1,
        pointerType: "touch",
        clientX: 480,
        clientY: 280,
      });
      expect(onSelectRelease).not.toHaveBeenCalled();
    } finally {
      rectSpy?.mockRestore();
      if (origPointerEvent === undefined) {
        delete (window as { PointerEvent?: typeof PointerEvent }).PointerEvent;
      } else {
        Object.defineProperty(window, "PointerEvent", {
          value: origPointerEvent,
          configurable: true,
        });
      }
    }
  });

  it("gracefully omits interactive labs and falls back to Formats & Editions when items and pressing_breakdown are absent", () => {
    const paletteSpy = vi.spyOn(api, "getCoverPalettes").mockResolvedValue({ palettes: {} });

    render(
      <StatsPage
        stats={BASE_STATS}
        activeSubTab="dna"
        loading={false}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(screen.queryByText("RGB Color Wheel")).not.toBeInTheDocument();
    expect(screen.queryByText("Pressing Crate")).not.toBeInTheDocument();
    expect(screen.queryByText("Rarity & Demand Insights")).not.toBeInTheDocument();
    expect(screen.queryByText("Pressing & Variant Breakdowns")).not.toBeInTheDocument();
    expect(screen.getByText("Formats & Editions")).toBeInTheDocument();
    expect(screen.getByText("Top Styles")).toBeInTheDocument();
    expect(screen.getByText("Release Year Distribution")).toBeInTheDocument();
    expect(screen.getByText("Genres")).toBeInTheDocument();
    expect(paletteSpy).not.toHaveBeenCalled();
  });

  it("keeps CDs and other non-vinyl releases out of the Pressing Crate", () => {
    vi.spyOn(api, "getCoverPalettes").mockResolvedValue({ palettes: {} });
    const cd = {
      ...makeRelease(2, "Compact Edition", "Silver"),
      formats: [{ name: "CD", qty: "2", text: "", descriptions: ["Album"] }],
    };

    render(
      <StatsPage
        items={[makeRelease(1, "Crimson Tide", "Red Splatter"), cd]}
        stats={BASE_STATS}
        activeSubTab="dna"
        loading={false}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: /All Discs\s*1/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /All Colored\s*1/i })).toBeInTheDocument();
  });

  it("scopes Collector DNA to vinyl by default and switches to CD or all media", () => {
    vi.spyOn(api, "getCoverPalettes").mockResolvedValue({ palettes: {} });
    const cd = {
      ...makeRelease(2, "Compact Edition", "Silver"),
      formats: [{ name: "CD", qty: "2", text: "", descriptions: ["Album", "Limited Edition"] }],
    };

    const { rerender } = render(
      <StatsPage
        items={[makeRelease(1, "Crimson Tide", "Red Splatter"), cd]}
        stats={BASE_STATS}
        activeSubTab="dna"
        loading={false}
        onSelectRelease={vi.fn()}
      />,
    );

    const media = screen.getByRole("radiogroup", { name: "Collector DNA media" });
    expect(within(media).getAllByRole("radio").map((r) => r.textContent)).toEqual([
      "Vinyl",
      "CD",
      "All",
    ]);
    expect(within(media).getByRole("radio", { name: "Vinyl" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("button", { name: /All Discs\s*1/i })).toBeInTheDocument();
    expect(screen.getByText("Formats & Editions")).toBeInTheDocument();
    expect(screen.queryByText("Format & Edition Breakdowns")).not.toBeInTheDocument();

    fireEvent.click(within(media).getByRole("radio", { name: "CD" }));
    expect(within(media).getByRole("radio", { name: "CD" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByRole("button", { name: /All Discs/i })).not.toBeInTheDocument();
    expect(screen.getByText("Format & Edition Breakdowns")).toBeInTheDocument();
    expect(screen.getByText("1 release · 2 CDs")).toBeInTheDocument();
    expect(screen.getByText("2×CD")).toBeInTheDocument();
    expect(screen.getByText("Limited Edition")).toBeInTheDocument();
    expect(screen.queryByText("Media Mix")).not.toBeInTheDocument();
    expect(screen.queryByText("Formats & Editions")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Shelf facts" })).not.toBeInTheDocument();

    fireEvent.click(within(media).getByRole("radio", { name: "All" }));
    expect(screen.getByText("Media Mix")).toBeInTheDocument();
    expect(screen.getByText("2 releases · 1 LP · 2 CDs")).toBeInTheDocument();
    // The crate still holds only the record.
    expect(screen.getByRole("button", { name: /All Discs\s*1/i })).toBeInTheDocument();

    rerender(
      <StatsPage
        items={[makeRelease(1, "Crimson Tide", "Red Splatter")]}
        stats={BASE_STATS}
        activeSubTab="dna"
        loading={false}
        onSelectRelease={vi.fn()}
      />,
    );
    expect(screen.queryByRole("radiogroup", { name: "Collector DNA media" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /All Discs\s*1/i })).toBeInTheDocument();
  });

  it("shows shelf facts as physical estimates and switches to exact counts", () => {
    vi.spyOn(api, "getCoverPalettes").mockResolvedValue({ palettes: {} });
    const tagged = {
      ...makeRelease(1, "Crimson Tide", "Red Splatter, Gatefold"),
      labels: [{ name: "Tiny Press (3)", catno: "TP-1" }],
      series: { name: "Neon Saga", media_type: "anime" as const, source: "manual" as const, confidence: "high" as const },
      track_titles: ["One", "Two"],
      num_for_sale: 0,
    };
    const plain = {
      ...makeRelease(2, "Night Run", "Black"),
      labels: [{ name: "Tiny Press", catno: "TP-2" }],
    };

    render(
      <StatsPage
        items={[tagged, plain]}
        stats={BASE_STATS}
        activeSubTab="dna"
        loading={false}
        onSelectRelease={vi.fn()}
      />,
    );

    const facts = within(screen.getByRole("region", { name: "Shelf facts" }));
    expect(facts.getByRole("radio", { name: "Physical Estimates" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(facts.getByText("Shelf Width")).toBeInTheDocument();
    expect(facts.getByText("0.6 kg")).toBeInTheDocument();
    expect(facts.queryByText("Top Labels")).not.toBeInTheDocument();

    fireEvent.click(facts.getByRole("radio", { name: "Exact Counts" }));

    expect(facts.queryByText("Shelf Width")).not.toBeInTheDocument();
    expect(facts.getByText("50%")).toBeInTheDocument();
    expect(facts.getByText("Off-Market")).toBeInTheDocument();
    expect(facts.getByText("Media Split")).toBeInTheDocument();
    expect(facts.getByText("Neon Saga")).toBeInTheDocument();
    expect(facts.getByText("Tiny Press")).toBeInTheDocument();
  });

  it("lazy-loads Year in Vinyl only when the 3rd sub-tab is selected", async () => {
    const yearSpy = vi.spyOn(api, "getYearInVinyl").mockResolvedValue({
      available_years: [2026],
      selected_year: 2026,
      date_mode: "all",
      undated_count: 0,
      fallback_dated_count: 0,
      fingerprint: "fp",
      footprint: {
        total_records: 0,
        total_discs: 0,
        vinyl_count: 0,
        non_vinyl_count: 0,
        unit_counts: [],
        shelf_width_cm: 0,
        kallax_cubes: 0,
        weight_kg: 0,
      },
      first_pickup: null,
      last_pickup: null,
      records: [],
      months: [],
      peak_month: null,
      peak_spend_month: null,
      active_months: 0,
      longest_month_streak: 0,
      longest_dry_spell_days: null,
      palette_swatches: [],
      pressing: {
        colored_count: 0,
        classic_black_count: 0,
        colored_pct: 0,
        top_finish: null,
        by_finish: [],
        by_disc_config: [],
      },
      listening: {
        total_tracks: 0,
        timed_tracks: 0,
        total_duration_seconds: 0,
        total_sides: 0,
      },
      taste: {
        oldest_release: null,
        newest_release: null,
        median_release_year: null,
        by_decade: [],
        top_styles: [],
        top_genres: [],
        top_artists: [],
        top_labels: [],
        new_artists_count: 0,
        returning_artists_count: 0,
        new_artists_sample: [],
      },
      rarity: null,
      ledger: null,
      retailers: null,
      franchises: null,
      editions: null,
      preorders: null,
      ratings: null,
      narrative: null,
      llm_configured: false,
      llm_model: null,
    });

    render(
      <StatsPage
        items={[makeRelease(1, "Crimson Tide", "Red Splatter")]}
        stats={BASE_STATS}
        loading={false}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(yearSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "Year in Vinyl" }));
    await waitFor(() => expect(yearSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("tab", { name: "Year in Vinyl" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});
