import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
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

    // Cleaned artist dropdown collapses Lisa (68) -> Lisa (2)
    const artistSelect = screen.getByLabelText("Filter by artist");
    await user.selectOptions(artistSelect, "Lisa");
    expect(screen.getByText("Gurenge Single")).toBeInTheDocument();
    expect(screen.getByText("Second Lisa Single")).toBeInTheDocument();
    expect(screen.queryByText("Celeste OST")).not.toBeInTheDocument();

    await user.selectOptions(artistSelect, "ALL");

    // Franchise dropdown includes Standalone / Untagged
    const seriesSelect = screen.getByLabelText("Filter by franchise");
    await user.selectOptions(seriesSelect, "__UNTAGGED__");
    expect(screen.getByText("Second Lisa Single")).toBeInTheDocument();
    expect(screen.getByText("Compilation LP")).toBeInTheDocument();
    expect(screen.queryByText("Demon Slayer OST")).not.toBeInTheDocument();

    await user.selectOptions(seriesSelect, "ALL");

    // Group by Franchise defaults to 2+ groups, hides 1-record Celeste until toggled, collapses untagged
    await user.click(screen.getByRole("button", { name: "By Franchise" }));
    expect(screen.getByRole("heading", { name: "Demon Slayer" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Celeste" })).not.toBeInTheDocument();
    expect(screen.getByText("Standalone / Untagged (2)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Include 1-Record/i }));
    expect(screen.getByRole("heading", { name: "Celeste" })).toBeInTheDocument();

    // Expand Standalone / Untagged bucket
    await user.click(screen.getByRole("button", { name: /Standalone \/ Untagged \(2\)/i }));
    expect(screen.getByText("Compilation LP")).toBeInTheDocument();

    // Group by Artist clusters Lisa (2) and puts Various in collapsed bucket
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    await user.click(screen.getByRole("button", { name: "2+ Records Only" }));
    expect(screen.getByRole("heading", { name: "Lisa" })).toBeInTheDocument();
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
      const dialog = screen.getByRole("dialog", { name: "Filter and sort collection" });
      const backdrop = screen.getByTestId("filter-popover-backdrop");

      expect(dialog.parentElement).toBe(document.body);
      expect(dialog).not.toHaveClass("is-open");
      expect(backdrop).not.toHaveClass("is-open");
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger.querySelector("span")).toHaveClass("hidden", "sm:inline");
      expect(screen.getByRole("button", { name: "By Franchise" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "By Artist" })).toBeInTheDocument();

      // Open via Filters button
      await user.click(trigger);
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(dialog).toHaveClass("is-open");
      expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(backdrop).toHaveClass("is-open");

      // Interacting with a filter inside the portaled dialog keeps it open
      await user.selectOptions(screen.getByLabelText("Filter by format"), "2×LP");
      expect(dialog).toHaveClass("is-open");
      expect(screen.getByText("1 / 2 shown")).toBeInTheDocument();
      expect(trigger).toHaveAttribute("aria-label", "Filters (1 active)");

      // Dismiss via backdrop click
      await user.click(backdrop);
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(dialog).not.toHaveClass("is-open");
      expect(backdrop).not.toHaveClass("is-open");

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
      const dialog = screen.getByRole("dialog", { name: "Filter and sort collection" });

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
});
