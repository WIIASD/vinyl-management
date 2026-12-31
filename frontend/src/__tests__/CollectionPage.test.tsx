import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CollectionPage, DEFAULT_COLLECTION_VIEW_STATE } from "../pages/CollectionPage";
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
  afterEach(() => {
    window.localStorage.removeItem("vinyl-archive:collection-sort:v1");
    window.localStorage.removeItem("vinyl-archive:collection-artist-sort:v1");
    window.localStorage.removeItem("vinyl-archive:collection-view-mode:v1");
    window.localStorage.removeItem("vinyl-archive:collection-group-by:v1");
  });

  it("restores view and grouping after a remount", async () => {
    const user = userEvent.setup();
    const page = () => (
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={() => {}}
        onOpenInbox={() => {}}
      />
    );
    const { unmount } = render(page());
    await user.click(screen.getByRole("button", { name: "Table view" }));
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    unmount();

    const { initialCollectionViewState } = await import("../pages/CollectionPage");
    expect(initialCollectionViewState()).toMatchObject({ viewMode: "table", groupBy: "artist" });
  });

  it("sorts by artist outside Filters, ignoring leading articles and breaking ties by title", async () => {
    const user = userEvent.setup();
    const items = [
      ["Muse", "Origin"],
      ["The Beatles (2)", "Revolver"],
      ["The Beatles", "Abbey Road"],
      ["An Albatross", "Blessphemy"],
      ["A Tribe Called Quest", "Beats"],
      ["Thelonious Monk", "Solo"],
    ].map(([artist, title], i) => ({
      ...SAMPLE_ITEMS[0], title, artists: [artist], release_id: i + 1, instance_id: i + 1,
    }));
    const { container } = render(
      <CollectionPage
        items={items}
        facets={FACETS}
        stats={null}
        loading={false}
        inboxCount={0}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );
    const order = () => Array.from(
      container.querySelectorAll("[data-release-card]"), (el) => el.getAttribute("data-release-card"),
    );
    const sort = screen.getByRole("combobox", { name: "Sort by" });
    expect(sort.closest('[role="dialog"]')).toBeNull();
    await user.selectOptions(sort, "artist");
    expect(order()).toEqual(["4", "3", "2", "1", "6", "5"]);
    await user.click(screen.getByRole("button", { name: /Sort by Artist: A–Z/ }));
    expect(order()).toEqual(["5", "6", "1", "2", "3", "4"]);
    await user.click(screen.getByRole("button", { name: "Table view" }));
    expect(order()).toEqual(["5", "6", "1", "2", "3", "4"]);
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    await user.click(screen.getByRole("button", { name: /Include 1-Record/ }));
    const headings = () =>
      Array.from(container.querySelectorAll(".shelf-section-header h3"), (h) => h.textContent);
    expect(screen.getByLabelText("Sort artists by")).toHaveValue("last_name");
    await user.selectOptions(screen.getByLabelText("Sort artists by"), "artist");
    expect(headings()).toEqual(["An Albatross", "The Beatles", "Muse", "Thelonious Monk", "A Tribe Called Quest"]);
    await user.selectOptions(screen.getByLabelText("Sort artists by"), "count");
    expect(headings()).toEqual(["The Beatles", "An Albatross", "Muse", "Thelonious Monk", "A Tribe Called Quest"]);
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getByLabelText("Sort by")).toHaveValue("artist");
    expect(order()).toEqual(["5", "6", "1", "2", "3", "4"]);
  });

  it("returns to the top of the list when the sort or grouping changes", async () => {
    const user = userEvent.setup();
    const page = (items: ReleaseSummary[]) => (
      <div className="app-scroll">
        <CollectionPage
          items={items}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />
      </div>
    );
    const { container, rerender } = render(page(SAMPLE_ITEMS));
    const scrollEl = container.querySelector<HTMLElement>(".app-scroll")!;
    const scrollDown = () => {
      scrollEl.scrollTop = 600;
    };

    // Re-renders such as coming back from a release keep the reading position.
    scrollDown();
    rerender(page([...SAMPLE_ITEMS]));
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(scrollEl.scrollTop).toBe(600);

    await user.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "title");
    expect(scrollEl.scrollTop).toBe(0);
    scrollDown();
    await user.click(screen.getByRole("button", { name: /Sort by Title: A–Z/ }));
    expect(scrollEl.scrollTop).toBe(0);
    scrollDown();
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    expect(scrollEl.scrollTop).toBe(0);
    scrollDown();
    await user.selectOptions(screen.getByLabelText("Sort artists by"), "artist");
    expect(scrollEl.scrollTop).toBe(0);
  });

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

  it("shows cleaned artist names in table view", async () => {
    const user = userEvent.setup();
    render(
      <CollectionPage
        items={[
          { ...SAMPLE_ITEMS[0], artists: ["Tess Lowell (4)", "Northbound (53)"] },
          { ...SAMPLE_ITEMS[1], artists: [] },
        ]}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    await user.click(screen.getByLabelText("Table view"));
    const row = (title: string) => screen.getByText(title).closest("tr") as HTMLElement;
    expect(within(row("The Odyssey OST")).getByText("Tess Lowell, Northbound")).toBeInTheDocument();
    expect(within(row("Nier Automata Vinyl")).getByText("Unknown")).toBeInTheDocument();
  });

  it("offers a Media filter only when the collection mixes media, and filters by it", async () => {
    const user = userEvent.setup();
    const props = {
      facets: FACETS,
      stats: null,
      inboxCount: 0,
      loading: false,
      onSelectRelease: vi.fn(),
      onOpenInbox: vi.fn(),
    };
    const { unmount } = render(<CollectionPage items={SAMPLE_ITEMS} {...props} />);
    expect(screen.queryByLabelText("Filter by media")).not.toBeInTheDocument();
    unmount();

    const mixed: ReleaseSummary[] = [
      ...SAMPLE_ITEMS,
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 3,
        release_id: 303,
        title: "Born To Die CD",
        formats: [{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }],
      },
    ];
    render(<CollectionPage items={mixed} {...props} />);
    await user.click(screen.getByRole("button", { name: "Filter by media" }));
    const options = within(screen.getByRole("group", { name: "Media options" }));
    expect(options.getByRole("checkbox", { name: "All Media" })).toBeChecked();
    expect(
      options
        .getAllByRole("checkbox")
        .slice(1)
        .map((c) => c.getAttribute("aria-label")),
    ).toEqual(["Vinyl (2)", "CD (1)"]);

    await user.click(options.getByRole("checkbox", { name: "CD (1)" }));
    expect(screen.getByText("Born To Die CD")).toBeInTheDocument();
    expect(screen.queryByText("The Odyssey OST")).not.toBeInTheDocument();

    await user.click(options.getByRole("checkbox", { name: "Vinyl (2)" }));
    expect(screen.getByText("Born To Die CD")).toBeInTheDocument();
    expect(screen.getByText("The Odyssey OST")).toBeInTheDocument();

    await user.click(options.getByRole("checkbox", { name: "CD (1)" }));
    expect(screen.queryByText("Born To Die CD")).not.toBeInTheDocument();
    expect(screen.getByText("The Odyssey OST")).toBeInTheDocument();
    expect(screen.getByText("Nier Automata Vinyl")).toBeInTheDocument();
  });

  it("lists filters as Media, Format, Artist, Genre, Style, Franchise, Retailer, Edition, Rating, Purchase status", () => {
    const props = {
      facets: FACETS,
      stats: null,
      inboxCount: 0,
      loading: false,
      onSelectRelease: vi.fn(),
      onOpenInbox: vi.fn(),
    };
    const filterOrder = () =>
      within(screen.getByRole("dialog", { name: "Filter collection" }))
        .getAllByLabelText(/^Filter by /)
        .map((el) => el.getAttribute("aria-label"));
    const expected = [
      "media",
      "format",
      "artist",
      "genre",
      "style",
      "franchise",
      "retailer",
      "edition",
      "rating",
      "purchase status",
    ].map((name) => `Filter by ${name}`);

    const { unmount } = render(<CollectionPage items={SAMPLE_ITEMS} {...props} />);
    expect(filterOrder()).toEqual(expected.slice(1));
    unmount();

    const mixed: ReleaseSummary[] = [
      ...SAMPLE_ITEMS,
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 3,
        release_id: 303,
        title: "Demo Compact Disc",
        formats: [{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }],
      },
    ];
    render(<CollectionPage items={mixed} {...props} />);
    expect(filterOrder()).toEqual(expected);
  });

  it("toggles data-shelf-scale=cd-only only when every shelf on the page holds CDs", async () => {
    const user = userEvent.setup();
    const cdFmt = [{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }];
    const mixedItems: ReleaseSummary[] = [
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 1,
        release_id: 101,
        title: "Mixed Vinyl LP",
        artists: ["Mixed Artist"],
        series: { name: "Mixed Franchise", media_type: "game", source: "manual", confidence: "high" },
      },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 2,
        release_id: 102,
        title: "Mixed Companion CD",
        artists: ["Mixed Artist"],
        formats: cdFmt,
        series: { name: "Mixed Franchise", media_type: "game", source: "manual", confidence: "high" },
      },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 3,
        release_id: 103,
        title: "Compact Album One",
        artists: ["CD Artist"],
        formats: cdFmt,
        series: { name: "CD Franchise", media_type: "other", source: "manual", confidence: "high" },
      },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 4,
        release_id: 104,
        title: "Compact Album Two",
        artists: ["CD Artist"],
        formats: [{ name: "CD", qty: "1", text: "Digipak", descriptions: ["Album"] }],
        series: { name: "CD Franchise", media_type: "other", source: "manual", confidence: "high" },
      },
    ];

    const { container } = render(
      <CollectionPage
        items={mixedItems}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    // Unfiltered mixed shelf omits cd-only
    expect(container.querySelector('[data-shelf-scale="cd-only"]')).toBeNull();

    // Filtering Media -> CD toggles cd-only on
    await user.click(screen.getByRole("button", { name: "Filter by media" }));
    const options = within(screen.getByRole("group", { name: "Media options" }));
    await user.click(options.getByRole("checkbox", { name: "CD (3)" }));
    expect(container.querySelectorAll('.shelf-row[data-shelf-scale="cd-only"]').length).toBeGreaterThan(0);

    // Re-enabling Vinyl toggles cd-only off
    await user.click(options.getByRole("checkbox", { name: "Vinyl (1)" }));
    expect(container.querySelector('[data-shelf-scale="cd-only"]')).toBeNull();

    // Reset media filter to All Media and inspect grouped shelves
    await user.click(options.getByRole("checkbox", { name: "All Media" }));

    // By Artist: CD Artist's shelf doesn't enlarge while Mixed Artist's LP is on the page
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    expect(screen.getByRole("heading", { name: "CD Artist" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Mixed Artist" })).toBeInTheDocument();
    expect(container.querySelector('[data-shelf-scale="cd-only"]')).toBeNull();

    // By Franchise: same page-wide rule for the CD-only franchise
    await user.click(screen.getByRole("button", { name: "By Franchise" }));
    expect(screen.getByRole("heading", { name: "CD Franchise" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Mixed Franchise" })).toBeInTheDocument();
    expect(container.querySelector('[data-shelf-scale="cd-only"]')).toBeNull();

    // Filtering the grouped page to CDs enlarges every group's shelf
    await user.click(options.getByRole("checkbox", { name: "CD (3)" }));
    for (const name of ["CD Franchise", "Mixed Franchise"]) {
      const rows = screen.getByRole("heading", { name }).closest("section")!.querySelectorAll(".shelf-row");
      expect(rows.length, name).toBeGreaterThan(0);
      expect(
        Array.from(rows).every((r) => r.getAttribute("data-shelf-scale") === "cd-only"),
        name,
      ).toBe(true);
    }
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

  it("filters by cleaned artist and franchise, groups by franchise and artist, and opens franchise manager", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/series/status") {
        return new Response(
          JSON.stringify({
            llm_configured: true,
            llm_model: "google/gemini-2.5-flash-lite",
            total_releases: 5,
            tagged_count: 3,
            standalone_count: 1,
            untagged_count: 1,
            manual_count: 0,
            series: [
              { name: "Demon Slayer", media_type: "anime", count: 2, manual_count: 0 },
              { name: "Celeste", media_type: "game", count: 1, manual_count: 0 },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const groupedItems: ReleaseSummary[] = [
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 1,
        release_id: 1,
        title: "Demon Slayer OST",
        artists: ["Yuki Kajiura", "Go Shiina"],
        series: { name: "Demon Slayer", media_type: "anime", source: "ai", confidence: "high" },
      },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 2,
        release_id: 2,
        title: "Gurenge Single",
        artists: ["Lisa (68)"],
        series: { name: "Demon Slayer", media_type: "anime", source: "ai", confidence: "high" },
      },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 3,
        release_id: 3,
        title: "Celeste OST",
        artists: ["Lena Raine"],
        series: { name: "Celeste", media_type: "game", source: "ai", confidence: "high" },
      },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 4,
        release_id: 4,
        title: "Second Lisa Single",
        artists: ["Lisa (68)"],
        series: null,
      },
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 5,
        release_id: 5,
        title: "Compilation LP",
        artists: ["Various"],
        series: null,
      },
    ];

    render(
      <CollectionPage
        items={groupedItems}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    // Cleaned artist list collapses Lisa (68) -> Lisa (2)
    const artistFilter = screen.getByRole("button", { name: "Filter by artist" });
    await user.click(artistFilter);
    await user.click(screen.getByRole("checkbox", { name: "Lisa (2)" }));
    expect(screen.getByText("Gurenge Single")).toBeInTheDocument();
    expect(screen.getByText("Second Lisa Single")).toBeInTheDocument();
    expect(screen.queryByText("Celeste OST")).not.toBeInTheDocument();

    // Picking a second artist widens the shelf to either artist
    await user.click(screen.getByRole("checkbox", { name: "Lena Raine (1)" }));
    expect(artistFilter).toHaveTextContent("Lisa +1");
    expect(screen.getByText("Gurenge Single")).toBeInTheDocument();
    expect(screen.getByText("Celeste OST")).toBeInTheDocument();
    expect(screen.queryByText("Demon Slayer OST")).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: "All Artists" }));
    expect(artistFilter).toHaveTextContent("All Artists");

    // Franchise list includes Standalone / Untagged and combines with other franchises
    await user.click(screen.getByRole("button", { name: "Filter by franchise" }));
    await user.click(screen.getByRole("checkbox", { name: "Standalone / Untagged" }));
    expect(screen.getByText("Second Lisa Single")).toBeInTheDocument();
    expect(screen.getByText("Compilation LP")).toBeInTheDocument();
    expect(screen.queryByText("Demon Slayer OST")).not.toBeInTheDocument();
    expect(screen.queryByText("Celeste OST")).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: "Celeste (1)" }));
    expect(screen.getByText("Celeste OST")).toBeInTheDocument();
    expect(screen.getByText("Compilation LP")).toBeInTheDocument();
    expect(screen.queryByText("Demon Slayer OST")).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: "All Franchises" }));

    // Group by Franchise shows every franchise, including 1-record Celeste, and collapses untagged
    await user.click(screen.getByRole("button", { name: "By Franchise" }));
    expect(screen.getByRole("heading", { name: "Demon Slayer" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Celeste" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Include 1-Record/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/single-record/)).not.toBeInTheDocument();
    expect(screen.getByText("Standalone / Untagged (2)")).toBeInTheDocument();

    // Expand Standalone / Untagged bucket
    await user.click(screen.getByRole("button", { name: /Standalone \/ Untagged \(2\)/i }));
    expect(screen.getByText("Compilation LP")).toBeInTheDocument();

    // Group by Artist still defaults to 2+ records: clusters Lisa (2), hides 1-record artists,
    // and puts Various in collapsed bucket
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    expect(screen.getByRole("heading", { name: "Lisa" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Lena Raine" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Include 1-Record/i })).toBeInTheDocument();
    expect(screen.getByText("Various Artists (1)")).toBeInTheDocument();

    // Open Franchise Manager modal
    await user.click(screen.getByRole("button", { name: /Franchises/i }));
    expect(await screen.findByText("Franchise / Series Manager")).toBeInTheDocument();
    expect(await screen.findByText("Auto-Tag Untagged (AI)")).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("supports controlled viewState and emits visible release order", async () => {
    const onVisibleOrderChange = vi.fn();
    const onViewStateChange = vi.fn();

    render(
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        viewState={{ ...DEFAULT_COLLECTION_VIEW_STATE, query: "City Ruins" }}
        onViewStateChange={onViewStateChange}
        onVisibleOrderChange={onVisibleOrderChange}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    expect(screen.queryByText("The Odyssey OST")).not.toBeInTheDocument();
    expect(screen.getByText("Nier Automata Vinyl")).toBeInTheDocument();
    expect(onVisibleOrderChange).toHaveBeenLastCalledWith([202]);
  });

  it("captures transition origin on ReleaseCard click while keeping 1-arg onSelectRelease", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onPrepareTransition = vi.fn();

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute("data-transition-cover")) {
          return {
            top: 210,
            left: 50,
            width: 160,
            height: 160,
            right: 210,
            bottom: 370,
            x: 50,
            y: 210,
            toJSON: () => ({}),
          } as DOMRect;
        }
        if (this.hasAttribute("data-transition-title")) {
          return {
            top: 380,
            left: 50,
            width: 160,
            height: 32,
            right: 210,
            bottom: 412,
            x: 50,
            y: 380,
            toJSON: () => ({}),
          } as DOMRect;
        }
        if (this.classList.contains("release-card")) {
          return {
            top: 200,
            left: 40,
            width: 180,
            height: 260,
            right: 220,
            bottom: 460,
            x: 40,
            y: 200,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          top: 0,
          left: 0,
          width: 0,
          height: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      });

    try {
      render(
        <CollectionPage
          items={SAMPLE_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={onSelect}
          onPrepareTransition={onPrepareTransition}
          onOpenInbox={vi.fn()}
        />,
      );

      await user.click(screen.getByText("The Odyssey OST"));
      expect(onPrepareTransition).toHaveBeenCalledTimes(1);
      expect(onPrepareTransition).toHaveBeenCalledWith({
        releaseId: 101,
        cardRect: { top: 200, left: 40, width: 180, height: 260 },
        coverRect: { top: 210, left: 50, width: 160, height: 160 },
      });
      expect(onSelect).toHaveBeenCalledWith(101);
      expect(onSelect.mock.calls[0]).toHaveLength(1);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("captures transition origin on table row click before calling onSelectRelease", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onPrepareTransition = vi.fn();

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute("data-transition-cover")) {
          return {
            top: 128,
            left: 24,
            width: 36,
            height: 36,
            right: 60,
            bottom: 164,
            x: 24,
            y: 128,
            toJSON: () => ({}),
          } as DOMRect;
        }
        if (this.tagName === "TR" && this.getAttribute("data-release-card") === "101") {
          return {
            top: 118,
            left: 16,
            width: 920,
            height: 56,
            right: 936,
            bottom: 174,
            x: 16,
            y: 118,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          top: 0,
          left: 0,
          width: 0,
          height: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      });

    try {
      render(
        <CollectionPage
          items={SAMPLE_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={onSelect}
          onPrepareTransition={onPrepareTransition}
          onOpenInbox={vi.fn()}
        />,
      );

      await user.click(screen.getByLabelText("Table view"));
      const row = screen.getByText("The Odyssey OST").closest("tr");
      expect(row).toHaveAttribute("data-release-card", "101");
      expect(row?.querySelector("[data-transition-cover]")).not.toBeNull();
      expect(row?.querySelector("[data-transition-cover-media]")).not.toBeNull();

      await user.click(screen.getByText("The Odyssey OST"));
      expect(onPrepareTransition).toHaveBeenCalledTimes(1);
      expect(onPrepareTransition).toHaveBeenCalledWith({
        releaseId: 101,
        cardRect: { top: 118, left: 16, width: 920, height: 56 },
        coverRect: { top: 128, left: 24, width: 36, height: 36 },
      });
      expect(onSelect).toHaveBeenCalledWith(101);
      expect(onSelect.mock.calls[0]).toHaveLength(1);
      expect(onPrepareTransition.mock.invocationCallOrder[0]).toBeLessThan(
        onSelect.mock.invocationCallOrder[0],
      );
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("opens Filters as a body-portaled modal dialog on mobile and supports close, Done, Escape, and backdrop dismiss", async () => {
    const user = userEvent.setup();
    const originalInnerWidth = window.innerWidth;
    const originalMatchMedia = window.matchMedia;

    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("639px"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });

    try {
      render(
        <CollectionPage
          items={SAMPLE_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />,
      );

      const trigger = screen.getByRole("button", { name: /^Filters$/i });

      expect(screen.queryByRole("dialog", { name: "Filter collection" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("filter-popover-backdrop")).not.toBeInTheDocument();
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger.querySelector("span")).toHaveClass("hidden", "sm:inline");
      expect(screen.getByRole("button", { name: "By Franchise" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "By Artist" })).toBeInTheDocument();

      // Open via Filters button
      await user.click(trigger);
      const dialog = screen.getByRole("dialog", { name: "Filter collection" });
      const backdrop = screen.getByTestId("filter-popover-backdrop");
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(backdrop.parentElement).toBe(document.body);
      expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(dialog).toHaveClass("modal-panel-enter");
      expect(backdrop).toHaveClass("modal-backdrop-enter");

      // Interacting with a filter inside the portaled dialog keeps it open
      await user.click(screen.getByRole("button", { name: "Filter by format" }));
      await user.click(screen.getByRole("checkbox", { name: "2×LP" }));
      expect(screen.getByRole("dialog", { name: "Filter collection" })).toBeInTheDocument();
      expect(screen.getByText("1 / 2 shown")).toBeInTheDocument();
      expect(trigger).toHaveAttribute("aria-label", "Filters (1 active)");

      // Dismiss via backdrop click (starts animated exit, then unmounts)
      await user.click(backdrop);
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(backdrop).toHaveClass("modal-backdrop-exit");
      expect(backdrop).toHaveAttribute("aria-hidden", "true");
      await waitFor(() =>
        expect(screen.queryByTestId("filter-popover-backdrop")).not.toBeInTheDocument(),
      );

      // Reopen and dismiss via Close button (restores focus to Filters button)
      await user.click(trigger);
      await user.click(screen.getByRole("button", { name: "Close filters" }));
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger).toHaveFocus();

      // Reopen and dismiss via Done button (restores focus to Filters button)
      await user.click(trigger);
      await user.click(screen.getByRole("button", { name: "Done" }));
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger).toHaveFocus();

      // Reopen, clear filters, and dismiss via Escape
      await user.click(trigger);
      await user.click(screen.getByRole("button", { name: "Clear filters" }));
      expect(screen.getByText("2 / 2 shown")).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger).toHaveFocus();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
    }
  });

  it("keeps Filters inline inside the anchor wrapper on desktop", async () => {
    const user = userEvent.setup();
    const originalInnerWidth = window.innerWidth;
    const originalMatchMedia = window.matchMedia;

    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });

    try {
      render(
        <CollectionPage
          items={SAMPLE_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />,
      );

      const trigger = screen.getByRole("button", { name: /^Filters$/i });
      const dialog = screen.getByRole("dialog", { name: "Filter collection" });

      expect(dialog.parentElement).not.toBe(document.body);
      expect(dialog.parentElement).toBe(trigger.parentElement);
      expect(screen.queryByTestId("filter-popover-backdrop")).not.toBeInTheDocument();

      await user.click(trigger);
      expect(dialog).toHaveClass("is-open");
      expect(dialog).not.toHaveAttribute("aria-modal");

      await user.click(document.body);
      expect(dialog).not.toHaveClass("is-open");

      const utilityBar = screen.getByTestId("collection-utility-bar");
      expect(utilityBar).toHaveClass("sticky", "top-0");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
    }
  });

  it("picks a random release respecting active filters and disables Random Spin when empty", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={onSelect}
        onOpenInbox={vi.fn()}
      />,
    );

    const spinBtn = screen.getByRole("button", { name: "Random spin" });
    expect(spinBtn).toBeEnabled();

    const search = screen.getByPlaceholderText(/Search title/i);
    await user.type(search, "City Ruins");
    expect(spinBtn).toHaveAttribute("title", "Random spin from filtered records");
    await user.click(spinBtn);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(202);

    await user.clear(search);
    await user.type(search, "no-such-pressing-xyz");
    expect(spinBtn).toBeDisabled();
  });

  it("lists every style in the filter panel, including in grouped views", async () => {
    const user = userEvent.setup();
    const items = Array.from({ length: 10 }, (_, i) => ({
      ...SAMPLE_ITEMS[0],
      instance_id: 900 + i,
      release_id: 900 + i,
      title: `Demo Record ${i + 1}`,
      styles: [`Test Style ${i + 1}`],
    }));
    const { container } = render(
      <CollectionPage
        items={items}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );
    const shown = () =>
      Array.from(container.querySelectorAll("[data-release-card]"), (el) =>
        el.getAttribute("data-release-card"),
      );

    await user.click(screen.getByRole("button", { name: "By Artist" }));
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.click(screen.getByRole("button", { name: "Filter by style" }));
    const styleOptions = within(screen.getByRole("group", { name: "Style options" }));
    for (let i = 1; i <= 10; i++) {
      expect(styleOptions.getByRole("checkbox", { name: `Test Style ${i} (1)` })).toBeInTheDocument();
    }
    await user.click(styleOptions.getByRole("checkbox", { name: "Test Style 10 (1)" }));
    expect(shown()).toEqual(["909"]);
  });

  it("collapses and expands mobile search inline while preserving active query state", async () => {
    const user = userEvent.setup();

    render(
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    const searchBox = screen.getByTestId("collection-search-box");
    const searchToggle = screen.getByRole("button", { name: "Search collection" });
    const searchInput = screen.getByPlaceholderText(/Search title/i);

    // Default collapsed on mobile (CSS hidden sm:flex), desktop stays flex
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    expect(searchToggle).toHaveClass("sm:hidden");

    // Open mobile search
    await user.click(searchToggle);
    expect(searchBox).toHaveClass("flex");
    expect(searchBox).not.toHaveClass("hidden");

    // Close search when empty via Close search button
    await user.click(screen.getByRole("button", { name: "Close search" }));
    expect(searchBox).toHaveClass("hidden", "sm:flex");

    // Re-open, type a query, and close -> preserves query & updates toggle label/filter
    await user.click(screen.getByRole("button", { name: "Search collection" }));
    await user.type(searchInput, "City Ruins");
    expect(screen.getByText("Nier Automata Vinyl")).toBeInTheDocument();
    expect(screen.queryByText("The Odyssey OST")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close search" }));
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    const activeToggle = screen.getByRole("button", { name: "Search (active: City Ruins)" });
    expect(activeToggle).toHaveClass("text-[#d6a054]");
    expect(screen.getByText("Nier Automata Vinyl")).toBeInTheDocument();
    expect(screen.queryByText("The Odyssey OST")).not.toBeInTheDocument();

    // Re-open via toggle, press Escape -> closes while keeping query active
    await user.click(activeToggle);
    expect(searchBox).not.toHaveClass("hidden");
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    expect(screen.getByRole("button", { name: "Search (active: City Ruins)" })).toBeInTheDocument();

    // Re-open, clear search via Clear search button, then Escape -> clears active state
    await user.click(screen.getByRole("button", { name: "Search (active: City Ruins)" }));
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(searchInput).toHaveValue("");
    expect(screen.getByText("The Odyssey OST")).toBeInTheDocument();
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    expect(screen.getByRole("button", { name: "Search collection" })).toBeInTheDocument();

    // Keyboard shortcut "/" opens mobile search
    fireEvent.keyDown(window, { key: "/" });
    expect(searchBox).toHaveClass("flex");
    expect(searchBox).not.toHaveClass("hidden");

    // Blurring while empty auto-collapses mobile search
    fireEvent.blur(searchInput, { relatedTarget: null });
    expect(searchBox).toHaveClass("hidden", "sm:flex");
  });

  it("renders numbered edition stamps in captions and table cells, searches, and filters by edition", async () => {
    const user = userEvent.setup();
    const editionItems: ReleaseSummary[] = [
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 1,
        release_id: 101,
        title: "Tracked Numbered LP",
        formats: [{ name: "Vinyl", qty: "2", text: "", descriptions: ["LP", "Numbered"] }],
        edition: {
          release_id: 101,
          edition_number: "1311",
          edition_total: 2000,
          edition_note: "Hand-stamped sleeve",
          updated_at: "2026-12-26T00:00:00Z",
        },
      },
      {
        ...SAMPLE_ITEMS[1],
        instance_id: 2,
        release_id: 202,
        title: "Unnumbered Copy LP",
        formats: [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP", "Numbered"] }],
        edition: null,
      },
      {
        ...SAMPLE_ITEMS[1],
        instance_id: 3,
        release_id: 303,
        title: "Standard Pressing LP",
        formats: [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }],
        edition: null,
      },
    ];

    const { container } = render(
      <CollectionPage
        items={editionItems}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    // Sleeve frames stay clean — badge renders only inside shelf captions
    expect(container.querySelector(".sleeve-frame [data-edition-badge]")).toBeNull();
    expect(container.querySelector(".shelf-captions [data-edition-badge]")).toHaveTextContent(
      "#1311 / 2000",
    );

    // Filter by edition options
    const editionSelect = screen.getByLabelText("Filter by edition");
    await user.selectOptions(editionSelect, "NUMBERED");
    expect(screen.getByText("Tracked Numbered LP")).toBeInTheDocument();
    expect(screen.getByText("Unnumbered Copy LP")).toBeInTheDocument();
    expect(screen.queryByText("Standard Pressing LP")).not.toBeInTheDocument();

    await user.selectOptions(editionSelect, "TRACKED");
    expect(screen.getByText("Tracked Numbered LP")).toBeInTheDocument();
    expect(screen.queryByText("Unnumbered Copy LP")).not.toBeInTheDocument();

    await user.selectOptions(editionSelect, "NEEDS_NUMBER");
    expect(screen.getByText("Unnumbered Copy LP")).toBeInTheDocument();
    expect(screen.queryByText("Tracked Numbered LP")).not.toBeInTheDocument();
    expect(screen.queryByText("Standard Pressing LP")).not.toBeInTheDocument();

    // Reset filter and search by copy number & private note
    await user.selectOptions(editionSelect, "ALL");
    const search = screen.getByPlaceholderText(/Search title/i);
    await user.type(search, "1311");
    expect(screen.getByText("Tracked Numbered LP")).toBeInTheDocument();
    expect(screen.queryByText("Unnumbered Copy LP")).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "hand-stamped");
    expect(screen.getByText("Tracked Numbered LP")).toBeInTheDocument();
    expect(screen.queryByText("Standard Pressing LP")).not.toBeInTheDocument();

    // Table view shows edition stamp in Format cell
    await user.clear(search);
    await user.click(screen.getByLabelText("Table view"));
    const tableRow = screen.getByText("Tracked Numbered LP").closest("tr")!;
    expect(tableRow.querySelector("[data-edition-badge]")).toHaveTextContent("#1311 / 2000");
  });

  it("shows each record's cleaned artist names in shelf captions", () => {
    const { container } = render(
      <CollectionPage
        items={[
          { ...SAMPLE_ITEMS[0], instance_id: 1, release_id: 101, title: "Solo", artists: ["Lisa (68)"] },
          {
            ...SAMPLE_ITEMS[1],
            instance_id: 2,
            release_id: 202,
            title: "Duet",
            artists: ["Yuki Kajiura", "Go Shiina"],
          },
          { ...SAMPLE_ITEMS[1], instance_id: 3, release_id: 303, title: "Nobody", artists: [] },
        ]}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    const captions = Object.fromEntries(
      Array.from(container.querySelectorAll(".shelf-caption-btn"), (btn) => [
        btn.firstElementChild?.textContent,
        btn.querySelector("[data-shelf-artist]")?.textContent,
      ]),
    );
    expect(captions).toEqual({ Solo: "Lisa", Duet: "Yuki Kajiura, Go Shiina", Nobody: "Unknown" });
  });

  it("renders Day-0 onboarding checklist when collection is empty and token is missing", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/showcase/status") {
        return new Response(
          JSON.stringify({
            enabled: false,
            bundle_synced: false,
            record_count: 0,
            cover_count: 0,
            last_exported_at: null,
            last_error: null,
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const user = userEvent.setup();
      const onTriggerSync = vi.fn();
      const onOpenSettings = vi.fn();

      render(
        <CollectionPage
          items={[]}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          syncStatus={{
            progress: {
              running: false,
              job_type: null,
              phase: null,
              current: 0,
              total: 0,
              started_at: null,
              message: "",
            },
            last_run: null,
            discogs_configured: false,
            discogs_username: "",
            scheduler_active: false,
            timezone: "UTC",
            settings: {
              price_floor_usd: 1,
              fx_rates: { USD: 1 },
              daily_sync_hour: 4,
              daily_sync_minute: 0,
              price_refresh_mode: "daily",
              price_refresh_weekday: 0,
              rolling_batch_size: 25,
              scheduler_enabled: true,
              wantlist_monitor_enabled: true,
              wantlist_high_interval_minutes: 5,
              wantlist_normal_interval_minutes: 30,
              wantlist_drop_pct_threshold: 15,
              wantlist_alert_cooldown_hours: 24,
            },
          }}
          onTriggerSync={onTriggerSync}
          onOpenSettings={onOpenSettings}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />,
      );

      expect(screen.getByTestId("first-run-onboarding")).toBeInTheDocument();
      expect(screen.getByText("Welcome to Vinyl Archive")).toBeInTheDocument();
      expect(screen.queryByText("No matching pressings")).not.toBeInTheDocument();
      expect(screen.getByText(/DISCOGS_TOKEN=<your-token>/i)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /discogs\.com\/settings\/developers/i })).toHaveAttribute(
        "href",
        "https://www.discogs.com/settings/developers",
      );
      expect(screen.getByRole("button", { name: "Full Sync + Prices" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Light Sync" })).toBeDisabled();
      expect(screen.getByText(/SHOWCASE_EXPORT_DIR=\/data\/showcase-site/i)).toBeInTheDocument();
      expect(screen.getByText(/docker compose --profile showcase up -d/i)).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Open Settings" }));
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows connected state and triggers full sync when collection is empty and token is configured", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/showcase/status") {
        return new Response(
          JSON.stringify({
            enabled: true,
            bundle_synced: true,
            record_count: 0,
            cover_count: 0,
            last_exported_at: null,
            last_error: null,
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const user = userEvent.setup();
      const onTriggerSync = vi.fn();

      render(
        <CollectionPage
          items={[]}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          syncStatus={{
            progress: {
              running: false,
              job_type: null,
              phase: null,
              current: 0,
              total: 0,
              started_at: null,
              message: "",
            },
            last_run: null,
            discogs_configured: true,
            discogs_username: "demo_collector",
            scheduler_active: true,
            timezone: "UTC",
            settings: {
              price_floor_usd: 1,
              fx_rates: { USD: 1 },
              daily_sync_hour: 4,
              daily_sync_minute: 0,
              price_refresh_mode: "daily",
              price_refresh_weekday: 0,
              rolling_batch_size: 25,
              scheduler_enabled: true,
              wantlist_monitor_enabled: true,
              wantlist_high_interval_minutes: 5,
              wantlist_normal_interval_minutes: 30,
              wantlist_drop_pct_threshold: 15,
              wantlist_alert_cooldown_hours: 24,
            },
          }}
          onTriggerSync={onTriggerSync}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />,
      );

      expect(screen.getByText(/Connected · demo_collector/i)).toBeInTheDocument();
      expect(await screen.findByText("Export Enabled")).toBeInTheDocument();

      const fullSyncBtn = screen.getByRole("button", { name: "Full Sync + Prices" });
      expect(fullSyncBtn).toBeEnabled();
      await user.click(fullSyncBtn);
      expect(onTriggerSync).toHaveBeenCalledWith("full");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps 'No matching pressings' empty state when collection has records but filters match none", async () => {
    const user = userEvent.setup();

    render(
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    await user.type(screen.getByPlaceholderText(/Search title/i), "definitely-no-match-zzz");
    expect(screen.getByText("No matching pressings")).toBeInTheDocument();
    expect(screen.queryByTestId("first-run-onboarding")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(screen.getByText("The Odyssey OST")).toBeInTheDocument();
  });

  it("says releases rather than pressings when nothing matches in a collection with CDs", async () => {
    const user = userEvent.setup();
    const withCd = [
      ...SAMPLE_ITEMS,
      {
        ...SAMPLE_ITEMS[0],
        instance_id: 9,
        release_id: 909,
        title: "Optical Only",
        formats: [{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }],
      },
    ];
    render(
      <CollectionPage
        items={withCd}
        facets={FACETS}
        stats={null}
        inboxCount={0}
        loading={false}
        onSelectRelease={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    await user.type(screen.getByPlaceholderText(/Search title/i), "definitely-no-match-zzz");
    expect(screen.getByText("No matching releases")).toBeInTheDocument();
    expect(screen.queryByText("No matching pressings")).not.toBeInTheDocument();
  });

  it("ignores volatile syncStatus and stats updates on memo(CollectionPage) when items are populated", () => {
    let bodyReads = 0;
    const trackedFacets: CollectionFacets = {
      ...FACETS,
      get formats() {
        bodyReads += 1;
        return FACETS.formats;
      },
    };
    const onSelectRelease = vi.fn();
    const onOpenInbox = vi.fn();
    const baseSyncStatus = {
      progress: {
        running: true,
        job_type: "full" as const,
        phase: "collection",
        current: 1,
        total: 10,
        started_at: "2026-12-31T00:00:00Z",
        message: "Syncing 1/10",
      },
      last_run: null,
      discogs_configured: true,
      discogs_username: "demo",
      scheduler_active: true,
      timezone: "UTC",
      settings: {
        price_floor_usd: 1,
        fx_rates: { USD: 1 },
        daily_sync_hour: 4,
        daily_sync_minute: 0,
        price_refresh_mode: "daily" as const,
        price_refresh_weekday: 0,
        rolling_batch_size: 25,
        scheduler_enabled: true,
        wantlist_monitor_enabled: true,
        wantlist_high_interval_minutes: 5,
        wantlist_normal_interval_minutes: 30,
        wantlist_drop_pct_threshold: 15,
        wantlist_alert_cooldown_hours: 24,
      },
    };

    const { rerender } = render(
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={trackedFacets}
        stats={null}
        inboxCount={0}
        loading={false}
        syncStatus={baseSyncStatus}
        onSelectRelease={onSelectRelease}
        onOpenInbox={onOpenInbox}
      />,
    );

    const readsAfterMount = bodyReads;
    expect(readsAfterMount).toBeGreaterThan(0);

    // 1.5s syncStatus poll ticks must not re-render CollectionPage when items.length > 0
    rerender(
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={trackedFacets}
        stats={null}
        inboxCount={0}
        loading={false}
        syncStatus={{
          ...baseSyncStatus,
          progress: { ...baseSyncStatus.progress, current: 5, message: "Syncing 5/10" },
        }}
        onSelectRelease={onSelectRelease}
        onOpenInbox={onOpenInbox}
      />,
    );

    expect(bodyReads).toBe(readsAfterMount);

    // Changing an actual collection prop (inboxCount) still re-renders cleanly
    rerender(
      <CollectionPage
        items={SAMPLE_ITEMS}
        facets={trackedFacets}
        stats={null}
        inboxCount={2}
        loading={false}
        syncStatus={baseSyncStatus}
        onSelectRelease={onSelectRelease}
        onOpenInbox={onOpenInbox}
      />,
    );

    expect(bodyReads).toBeGreaterThan(readsAfterMount);
    expect(screen.getByText(/2 records need purchase details/i)).toBeInTheDocument();
  });

  it("gates CoverAuditModal and SeriesManagerModal until opened and still animates exit cleanly", () => {
    vi.useFakeTimers();
    const origMatchMedia = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      render(
        <CollectionPage
          items={SAMPLE_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />,
      );

      // Closed modals do not mount dialogs in the DOM
      expect(screen.queryByRole("dialog", { name: "Bulk Cover Audit" })).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "Manage Franchises" })).not.toBeInTheDocument();

      // Open Bulk Cover Audit -> dialog mounts
      fireEvent.click(screen.getByRole("button", { name: /Covers/i }));
      const auditDialog = screen.getByRole("dialog", { name: "Bulk Cover Audit" });
      expect(auditDialog).toBeInTheDocument();

      // Close -> stays mounted during 150ms exit animation, then unmounts cleanly
      fireEvent.click(screen.getByRole("button", { name: "Close Bulk Cover Audit" }));
      expect(auditDialog).toHaveClass("modal-panel-exit");
      act(() => {
        vi.advanceTimersByTime(160);
      });
      expect(screen.queryByRole("dialog", { name: "Bulk Cover Audit" })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      vi.stubGlobal("matchMedia", origMatchMedia);
    }
  });
});
