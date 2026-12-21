import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CollectionPage } from "../pages/CollectionPage";
import type { CollectionFacets, ReleaseSummary } from "../types";

const SAMPLE_ITEMS: ReleaseSummary[] = [
  {
    instance_id: 1,
    release_id: 101,
    folder_id: 1,
    date_added: "2026-10-19T00:00:00Z",
    rating: 5,
    title: "The Odyssey OST",
    artists: ["Ludwig Göransson"],
    year: 2026,
    genres: ["Stage & Screen"],
    styles: ["Soundtrack"],
    labels: [{ name: "Mutant", catno: "MUT-1" }],
    formats: [{ name: "Vinyl", qty: "2", text: "", descriptions: ["LP"] }],
    cover_image: null,
    thumb: null,
    master_id: null,
    media_condition: "Mint (M)",
    sleeve_condition: "Mint (M)",
    notes_text: null,
    lowest_price: 80,
    num_for_sale: 5,
    price_updated_at: null,
    track_titles: ["Opening Theme"],
    purchase: {
      release_id: 101,
      price_usd: 65.11,
      retailer: "Mutant",
      purchase_date: "2026-10-19",
      currency: "USD",
      original_amount: 65.11,
      notes: null,
      created_at: "",
      updated_at: "",
    },
    valuation: {
      fallback_value: 80,
      value_source: "marketplace",
      traded_market_value: 80,
      last_known_price: 80,
      gain_usd: 14.89,
      gain_pct: 22.9,
    },
  },
  {
    instance_id: 2,
    release_id: 202,
    folder_id: 1,
    date_added: "2026-09-01T00:00:00Z",
    rating: 0,
    title: "Nier Automata Vinyl",
    artists: ["Keiichi Okabe"],
    year: 2025,
    genres: ["Stage & Screen"],
    styles: ["Video Game Music"],
    labels: [{ name: "Square Enix", catno: "SQEX-1" }],
    formats: [{ name: "Vinyl", qty: "3", text: "", descriptions: ["LP", "Box Set"] }],
    cover_image: null,
    thumb: null,
    master_id: null,
    media_condition: null,
    sleeve_condition: null,
    notes_text: null,
    lowest_price: 120,
    num_for_sale: 3,
    price_updated_at: null,
    track_titles: ["City Ruins"],
    purchase: null,
    valuation: {
      fallback_value: 120,
      value_source: "marketplace",
      traded_market_value: 120,
      last_known_price: 120,
      gain_usd: null,
      gain_pct: null,
    },
  },
];

const FACETS: CollectionFacets = {
  genres: ["Stage & Screen"],
  styles: ["Soundtrack", "Video Game Music"],
  retailers: ["Mutant"],
  formats: ["2×LP", "3×LP", "Box Set", "LP"],
  folders: [{ folder_id: 1, name: "Uncategorized", count: 2 }],
  fields: [],
};

describe("CollectionPage", () => {
  it("filters by search, switches to table view, and selects a release", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={FACETS}
        stats={null}
        inboxCount={1}
        loading={false}
        onSelectRelease={onSelect}
        onOpenInbox={vi.fn()}
      />,
    );

    expect(screen.getByText("The Odyssey OST")).toBeInTheDocument();
    expect(screen.getByText("Nier Automata Vinyl")).toBeInTheDocument();

    const search = screen.getByPlaceholderText(/Search title/i);
    await user.type(search, "City Ruins");
    expect(screen.queryByText("The Odyssey OST")).not.toBeInTheDocument();
    expect(screen.getByText("Nier Automata Vinyl")).toBeInTheDocument();

    await user.clear(search);
    await user.click(screen.getByLabelText("Table view"));
    await user.click(screen.getByText("The Odyssey OST"));
    expect(onSelect).toHaveBeenCalledWith(101);
  });

  it("filters by archived receipt and missing receipt status", async () => {
    const user = userEvent.setup();
    const withReceipts: ReleaseSummary[] = [
      { ...SAMPLE_ITEMS[0], receipt_count: 1 },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 3,
        release_id: 303,
        title: "Missing Receipt LP",
        purchase: {
          ...SAMPLE_ITEMS[0].purchase!,
          release_id: 303,
          purchase_date: "2026-08-01",
        },
        receipt_count: 0,
      },
      { ...SAMPLE_ITEMS[1], receipt_count: 0 },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 4,
        release_id: 404,
        title: "Offline Vinyl LP",
        purchase: {
          ...SAMPLE_ITEMS[0].purchase!,
          release_id: 404,
          retailer: "Offline Second Hand",
          no_receipt: true,
        },
        receipt_count: 0,
      },
    ];

    render(
      <CollectionPage
        items={withReceipts}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    const statusSelect = screen.getByLabelText("Filter by purchase status");
    await user.selectOptions(statusSelect, "MISSING_RECEIPT");
    expect(screen.getByText("Missing Receipt LP")).toBeInTheDocument();
    expect(screen.queryByText("The Odyssey OST")).not.toBeInTheDocument();
    expect(screen.queryByText("Offline Vinyl LP")).not.toBeInTheDocument();
    expect(screen.queryByText("Nier Automata Vinyl")).not.toBeInTheDocument();

    await user.selectOptions(statusSelect, "NO_RECEIPT");
    expect(screen.getByText("Offline Vinyl LP")).toBeInTheDocument();
    expect(screen.queryByText("Missing Receipt LP")).not.toBeInTheDocument();
    expect(screen.queryByText("The Odyssey OST")).not.toBeInTheDocument();

    await user.selectOptions(statusSelect, "HAS_RECEIPT");
    expect(screen.getByText("The Odyssey OST")).toBeInTheDocument();
    expect(screen.queryByText("Missing Receipt LP")).not.toBeInTheDocument();
    expect(screen.queryByText("Offline Vinyl LP")).not.toBeInTheDocument();
    expect(screen.queryByText("Nier Automata Vinyl")).not.toBeInTheDocument();
  });
});
