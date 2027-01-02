import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { YearInVinylView } from "../components/YearInVinylView";
import { api } from "../lib/api";
import type { YearInVinylResponse } from "../types";

vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ResponsiveContainer: Pass,
    ComposedChart: Pass,
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    Bar: () => null,
    Line: () => null,
  };
});

const RICH_RESPONSE: YearInVinylResponse = {
  available_years: [2026, 2025],
  selected_year: 2026,
  date_mode: "all",
  undated_count: 1,
  fallback_dated_count: 2,
  fingerprint: "abc123",
  footprint: {
    total_records: 2,
    total_discs: 3,
    vinyl_count: 2,
    non_vinyl_count: 0,
    unit_counts: ["3 LPs"],
    shelf_width_cm: 1.5,
    kallax_cubes: 0.05,
    weight_kg: 0.9,
  },
  first_pickup: {
    release_id: 1,
    title: "Crimson Opening",
    artists: ["Mina Sato"],
    year: 2025,
    cover_image: null,
    acquired_date: "2026-01-12",
    used_fallback_date: false,
    dominant_color: "#c9535c",
    hue_bucket: "crimson",
    price_usd: 52,
    market_value_usd: 110,
    gain_usd: 58,
    gain_pct: 111.5,
    have: 120,
    want: 360,
    want_have_ratio: 3.0,
    edition_stamp: "#014 / 500",
    wait_days: null,
    rating: 5,
    pressing_label: "2×LP · Splatter",
    is_non_vinyl: false,
  },
  last_pickup: {
    release_id: 2,
    title: "Cobalt Closing",
    artists: ["Tomasz K."],
    year: 1998,
    cover_image: null,
    acquired_date: "2026-11-20",
    used_fallback_date: true,
    dominant_color: "#5b89c4",
    hue_bucket: "cobalt",
    price_usd: 28,
    market_value_usd: 40,
    gain_usd: 12,
    gain_pct: 42.9,
    have: 300,
    want: 150,
    want_have_ratio: 0.5,
    edition_stamp: null,
    wait_days: 92,
    rating: 4,
    pressing_label: "1×LP · Classic Black",
    is_non_vinyl: false,
  },
  records: [
    {
      release_id: 1,
      title: "Crimson Opening",
      artists: ["Mina Sato"],
      year: 2025,
      cover_image: null,
      acquired_date: "2026-01-12",
      used_fallback_date: false,
      dominant_color: "#c9535c",
      hue_bucket: "crimson",
      price_usd: 52,
      market_value_usd: 110,
      gain_usd: 58,
      gain_pct: 111.5,
      have: 120,
      want: 360,
      want_have_ratio: 3.0,
      edition_stamp: "#014 / 500",
      wait_days: null,
      rating: 5,
      pressing_label: "2×LP · Splatter",
      is_non_vinyl: false,
    },
    {
      release_id: 2,
      title: "Cobalt Closing",
      artists: ["Tomasz K."],
      year: 1998,
      cover_image: null,
      acquired_date: "2026-11-20",
      used_fallback_date: true,
      dominant_color: "#5b89c4",
      hue_bucket: "cobalt",
      price_usd: 28,
      market_value_usd: 40,
      gain_usd: 12,
      gain_pct: 42.9,
      have: 300,
      want: 150,
      want_have_ratio: 0.5,
      edition_stamp: null,
      wait_days: 92,
      rating: 4,
      pressing_label: "1×LP · Classic Black",
      is_non_vinyl: false,
    },
  ],
  months: Array.from({ length: 12 }, (_, i) => ({
    month: String(i + 1).padStart(2, "0"),
    label: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][i],
    count: i === 0 || i === 10 ? 1 : 0,
    discs: i === 0 ? 2 : i === 10 ? 1 : 0,
    spend_usd: i === 0 ? 52 : i === 10 ? 28 : 0,
    priced_count: i === 0 || i === 10 ? 1 : 0,
  })),
  peak_month: { month: "01", label: "Jan", count: 1, discs: 2, spend_usd: 52, priced_count: 1 },
  peak_spend_month: { month: "01", label: "Jan", count: 1, discs: 2, spend_usd: 52, priced_count: 1 },
  active_months: 2,
  longest_month_streak: 1,
  longest_dry_spell_days: 312,
  palette_swatches: [
    { key: "crimson", hex: "#c9535c", label: "Crimson & Rose", count: 1, pct: 50, release_ids: [1] },
    { key: "cobalt", hex: "#5b89c4", label: "Cobalt & Slate", count: 1, pct: 50, release_ids: [2] },
  ],
  pressing: {
    colored_count: 1,
    classic_black_count: 1,
    colored_pct: 50,
    top_finish: "Splatter",
    by_finish: [
      { label: "Splatter", count: 1, pct: 50, spend_usd: 52, value_usd: 110 },
      { label: "Classic Black", count: 1, pct: 50, spend_usd: 28, value_usd: 40 },
    ],
    by_disc_config: [
      { label: "2×LP", count: 1, pct: 50, spend_usd: 52, value_usd: 110 },
      { label: "1×LP", count: 1, pct: 50, spend_usd: 28, value_usd: 40 },
    ],
  },
  listening: {
    total_tracks: 14,
    timed_tracks: 14,
    total_duration_seconds: 3900,
    total_sides: 6,
  },
  taste: {
    oldest_release: null,
    newest_release: null,
    median_release_year: 2012,
    by_decade: [
      { label: "1990s", count: 1, is_new: false },
      { label: "2020s", count: 1, is_new: false },
    ],
    top_styles: [{ label: "Soundtrack", count: 2, is_new: false }],
    top_genres: [{ label: "Stage & Screen", count: 2, is_new: false }],
    top_artists: [{ label: "Mina Sato", count: 1, is_new: true }],
    top_labels: [{ label: "Cobalt Editions", count: 2, is_new: false }],
    new_artists_count: 2,
    returning_artists_count: 0,
    new_artists_sample: ["Mina Sato", "Tomasz K."],
  },
  rarity: {
    tracked_count: 2,
    median_have: 210,
    rarest_pickup: {
      release_id: 1,
      title: "Crimson Opening",
      artists: ["Mina Sato"],
      year: 2025,
      cover_image: null,
      acquired_date: "2026-01-12",
      used_fallback_date: false,
      dominant_color: "#c9535c",
      hue_bucket: "crimson",
      price_usd: 52,
      market_value_usd: 110,
      gain_usd: 58,
      gain_pct: 111.5,
      have: 120,
      want: 360,
      want_have_ratio: 3.0,
      edition_stamp: "#014 / 500",
      wait_days: null,
      rating: 5,
      pressing_label: "2×LP · Splatter",
      is_non_vinyl: false,
    },
    most_wanted_pickup: null,
    off_market_count: 0,
    off_market_sample: [],
  },
  ledger: {
    priced_count: 2,
    total_spend_usd: 80,
    avg_cost_per_record_usd: 40,
    avg_cost_per_disc_usd: 26.67,
    cohort_traded_count: 2,
    cohort_traded_cost_usd: 80,
    cohort_traded_value_usd: 150,
    cohort_gain_usd: 70,
    cohort_gain_pct: 87.5,
    priciest_pickup: {
      release_id: 1,
      title: "Crimson Opening",
      artists: ["Mina Sato"],
      year: 2025,
      cover_image: null,
      acquired_date: "2026-01-12",
      used_fallback_date: false,
      dominant_color: "#c9535c",
      hue_bucket: "crimson",
      price_usd: 52,
      market_value_usd: 110,
      gain_usd: 58,
      gain_pct: 111.5,
      have: 120,
      want: 360,
      want_have_ratio: 3.0,
      edition_stamp: "#014 / 500",
      wait_days: null,
      rating: 5,
      pressing_label: "2×LP · Splatter",
      is_non_vinyl: false,
    },
    best_bargain: null,
    biggest_gainer: null,
    currencies: [
      { code: "JPY", count: 1, spend_usd: 52 },
      { code: "USD", count: 1, spend_usd: 28 },
    ],
  },
  retailers: {
    total_retailers: 2,
    top_retailers: [
      { label: "Kyoto Press Shop", count: 1, spend_usd: 52, is_new: true },
      { label: "Harbor Wax", count: 1, spend_usd: 28, is_new: false },
    ],
    new_retailers_count: 1,
    new_retailers_sample: ["Kyoto Press Shop"],
  },
  franchises: {
    tagged_count: 1,
    tagged_pct: 50,
    media_split: [{ label: "Anime", count: 1, is_new: false }],
    top_franchises: [{ name: "Starlight Courier", media_type: "anime", count: 1, sample_release_ids: [1] }],
  },
  editions: {
    numbered_count: 1,
    tracked_number_count: 1,
    lowest_numbered: {
      release_id: 1,
      title: "Crimson Opening",
      artists: ["Mina Sato"],
      year: 2025,
      cover_image: null,
      acquired_date: "2026-01-12",
      used_fallback_date: false,
      dominant_color: "#c9535c",
      hue_bucket: "crimson",
      price_usd: 52,
      market_value_usd: 110,
      gain_usd: 58,
      gain_pct: 111.5,
      have: 120,
      want: 360,
      want_have_ratio: 3.0,
      edition_stamp: "#014 / 500",
      wait_days: null,
      rating: 5,
      pressing_label: "2×LP · Splatter",
      is_non_vinyl: false,
    },
  },
  preorders: {
    arrived_count: 1,
    avg_wait_days: 92,
    longest_wait: {
      release_id: 2,
      title: "Cobalt Closing",
      artists: ["Tomasz K."],
      year: 1998,
      cover_image: null,
      acquired_date: "2026-11-20",
      used_fallback_date: true,
      dominant_color: "#5b89c4",
      hue_bucket: "cobalt",
      price_usd: 28,
      market_value_usd: 40,
      gain_usd: 12,
      gain_pct: 42.9,
      have: 300,
      want: 150,
      want_have_ratio: 0.5,
      edition_stamp: null,
      wait_days: 92,
      rating: 4,
      pressing_label: "1×LP · Classic Black",
      is_non_vinyl: false,
    },
  },
  ratings: {
    rated_count: 2,
    avg_rating: 4.5,
    five_star_count: 1,
    top_rated: [],
  },
  narrative: null,
  llm_configured: true,
  llm_model: "synthetic-model",
};

const DISCOGS_ONLY_RESPONSE: YearInVinylResponse = {
  ...RICH_RESPONSE,
  ledger: null,
  retailers: null,
  franchises: null,
  editions: null,
  preorders: null,
  ratings: null,
  rarity: null,
  narrative: null,
  llm_configured: false,
  llm_model: null,
};

describe("YearInVinylView", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("renders rich recap, toggles Hide $ with localStorage persistence, and filters Cover Wall by hue swatch", async () => {
    vi.spyOn(api, "getYearInVinyl").mockResolvedValue(RICH_RESPONSE);
    const genSpy = vi.spyOn(api, "generateYearInVinylNarrative");
    const onSelectRelease = vi.fn();

    render(<YearInVinylView onSelectRelease={onSelectRelease} />);

    await waitFor(() => expect(screen.getByText("2026 in Vinyl")).toBeInTheDocument());
    expect(genSpy).not.toHaveBeenCalled();

    // Rich sections visible (including active model pill before generating narrative)
    const narrativeCard = screen.getByTestId("yiv-narrative-card");
    expect(narrativeCard).toBeInTheDocument();
    expect(within(narrativeCard).getByTestId("yiv-llm-model-pill")).toHaveTextContent(
      RICH_RESPONSE.llm_model!,
    );
    expect(screen.getByTestId("yiv-ledger-section")).toBeInTheDocument();
    expect(screen.getByTestId("yiv-retailers-section")).toBeInTheDocument();
    expect(screen.getByTestId("yiv-franchises-section")).toBeInTheDocument();
    expect(screen.getByText("Kyoto Press Shop")).toBeInTheDocument();
    expect(screen.getByText("JPY · 1 ($52.00)")).toBeInTheDocument();

    // Palette swatch filters Cover Wall
    const wallSection = screen.getByRole("heading", { name: "2026 Cover Wall" }).closest("section")!;
    expect(within(wallSection).getByText("Crimson Opening")).toBeInTheDocument();
    expect(within(wallSection).getByText("Cobalt Closing")).toBeInTheDocument();

    const paletteGroup = screen.getByRole("group", { name: "Filter Cover Wall by sleeve palette" });
    fireEvent.click(within(paletteGroup).getByTitle("Crimson & Rose: 1 (50%)"));
    expect(within(wallSection).getByText("Crimson Opening")).toBeInTheDocument();
    expect(within(wallSection).queryByText("Cobalt Closing")).not.toBeInTheDocument();

    // Clicking a Cover Wall card calls onSelectRelease
    fireEvent.click(within(wallSection).getByText("Crimson Opening").closest("button")!);
    expect(onSelectRelease).toHaveBeenCalledWith(1);

    // Hide $ privacy toggle hides Ledger & retailer spend and persists
    fireEvent.click(screen.getByRole("button", { name: "Hide $" }));
    expect(screen.queryByTestId("yiv-ledger-section")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("yiv-retailers-section")).queryByText(/\$52\.00/)).not.toBeInTheDocument();
    expect(screen.getByText("Listening Time")).toBeInTheDocument();
    expect(window.localStorage.getItem("vinyl.yearInVinyl.hideMoney")).toBe("1");
  });

  it("auto-hides empty optional modules for a Discogs-only year and shows footer discovery note", async () => {
    vi.spyOn(api, "getYearInVinyl").mockResolvedValue(DISCOGS_ONLY_RESPONSE);

    render(<YearInVinylView onSelectRelease={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("2026 in Vinyl")).toBeInTheDocument());

    expect(screen.queryByTestId("yiv-ledger-section")).not.toBeInTheDocument();
    expect(screen.queryByTestId("yiv-retailers-section")).not.toBeInTheDocument();
    expect(screen.queryByTestId("yiv-franchises-section")).not.toBeInTheDocument();
    expect(screen.queryByTestId("yiv-narrative-card")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Hide \$/i })).not.toBeInTheDocument();

    const note = screen.getByTestId("yiv-discovery-note");
    expect(note.textContent).toMatch(/purchase prices/);
    expect(note.textContent).toMatch(/retailers/);
    expect(note.textContent).toMatch(/franchise tags/);
  });

  it("omits Customize popover, hides date-source toggle when no fallback dates exist, and supports year switcher, Confirmed dates toggle, and AI narrative flow", async () => {
    const getSpy = vi
      .spyOn(api, "getYearInVinyl")
      .mockResolvedValue({
        ...RICH_RESPONSE,
        narrative: {
          year: 2026,
          date_mode: "all",
          fingerprint: "old-fp",
          headline: "Old Headline",
          summary: "Old summary text.",
          highlights: ["First highlight"],
          model: "synthetic-model",
          created_at: "2026-12-01T00:00:00Z",
          stale: true,
        },
      });
    const genSpy = vi.spyOn(api, "generateYearInVinylNarrative").mockResolvedValue({
      year: 2026,
      date_mode: "all",
      fingerprint: "abc123",
      headline: "Fresh Headline",
      summary: "Fresh summary text.",
      highlights: ["Updated highlight"],
      model: "synthetic-model",
      created_at: "2026-12-29T00:00:00Z",
      stale: false,
    });

    const { unmount } = render(<YearInVinylView onSelectRelease={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/Old Headline/)).toBeInTheDocument());
    expect(screen.getByText("Collection updated")).toBeInTheDocument();

    // Customize section-hider popover is removed while Hide $ stays available
    expect(screen.queryByRole("button", { name: "Customize" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide $" })).toBeInTheDocument();

    // Regenerate stale narrative passes force: true
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(genSpy).toHaveBeenCalledWith(2026, { confirmed_only: false, force: true }));
    expect(screen.getByText(/Fresh Headline/)).toBeInTheDocument();

    // Year switcher & Confirmed dates toggle re-fetch (shown because fallback_dated_count > 0)
    fireEvent.click(screen.getByRole("button", { name: "2025" }));
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(2025, false));

    fireEvent.click(screen.getByRole("button", { name: "Confirmed dates" }));
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(2025, true));
    unmount();

    // When fallback_dated_count === 0, date-source toggle chrome is hidden
    getSpy.mockResolvedValue({
      ...RICH_RESPONSE,
      fallback_dated_count: 0,
      undated_count: 0,
    });
    render(<YearInVinylView onSelectRelease={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("2026 in Vinyl")).toBeInTheDocument());
    expect(screen.queryByRole("group", { name: "Date source" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All (w/ fallback)" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmed dates" })).not.toBeInTheDocument();
  });
});
