import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WantlistPage } from "../pages/WantlistPage";
import type { WantlistAlertRecord, WantlistDetail, WantlistItem, WantlistMonitorStatus } from "../types";

const ITEMS: WantlistItem[] = [
  {
    want_id: 101,
    release_id: 101,
    date_added: "2026-01-01T00:00:00Z",
    title: "Grail Soundtrack",
    artists: ["Composer A"],
    year: 2024,
    genres: ["Stage & Screen"],
    styles: ["Soundtrack"],
    labels: [],
    formats: [],
    cover_image: null,
    thumb: null,
    master_id: null,
    resource_url: null,
    lowest_price: 85,
    num_for_sale: 2,
    price_updated_at: "2026-12-20T05:00:00Z",
    prev_lowest_price: 110,
    all_time_low: 85,
    all_time_high: 120,
    blocked_from_sale: false,
    synced_at: null,
    priority: "high",
    target_price_usd: 90,
    alert_on_back_in_stock: true,
    alert_on_drop_pct: null,
    notes: "NM+ with OBI",
    last_alerted_price: 85,
    last_alerted_at: "2026-12-20T05:00:00Z",
    price_delta_usd: -25,
    price_delta_pct: -22.7,
    is_target_hit: true,
    is_all_time_low: true,
  },
  {
    want_id: 202,
    release_id: 202,
    date_added: "2026-02-01T00:00:00Z",
    title: "Passive LP",
    artists: ["Artist B"],
    year: 2021,
    genres: ["Pop"],
    styles: ["J-pop"],
    labels: [],
    formats: [],
    cover_image: null,
    thumb: null,
    master_id: null,
    resource_url: null,
    lowest_price: 140,
    num_for_sale: 0,
    price_updated_at: "2026-12-20T05:00:00Z",
    prev_lowest_price: null,
    all_time_low: 140,
    all_time_high: 140,
    blocked_from_sale: false,
    synced_at: null,
    priority: "normal",
    target_price_usd: null,
    alert_on_back_in_stock: true,
    alert_on_drop_pct: null,
    notes: null,
    last_alerted_price: null,
    last_alerted_at: null,
    price_delta_usd: null,
    price_delta_pct: null,
    is_target_hit: false,
    is_all_time_low: false,
  },
];

const ALERTS: WantlistAlertRecord[] = [
  {
    id: 1,
    release_id: 101,
    title: "Grail Soundtrack",
    alert_type: "target_hit",
    old_price: 110,
    new_price: 85,
    target_price: 90,
    num_for_sale: 2,
    acknowledged: false,
    created_at: "2026-12-20T05:00:00Z",
  },
];

const STATUS: WantlistMonitorStatus = {
  progress: { running: false, current: 0, total: 0, silent: false, started_at: null, message: "" },
  monitor_active: true,
  discogs_configured: true,
  unacknowledged_alerts: 1,
  high_priority_count: 1,
  normal_priority_count: 1,
  paused_priority_count: 0,
  priced_count: 2,
  total_count: 2,
  last_checked_at: "2026-12-20T05:00:00Z",
};

describe("WantlistPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows deal alert banner, filters by deals, cycles priority, and opens drawer", async () => {
    const detail: WantlistDetail = { ...ITEMS[0], price_events: [], alerts: ALERTS };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/wantlist/alerts/1/ack" && init?.method === "POST") {
        return new Response(JSON.stringify({ acknowledged: true }), { status: 200 });
      }
      if (url === "/api/wantlist/101/watch" && init?.method === "PATCH") {
        return new Response(JSON.stringify({ ...detail, priority: "paused" }), { status: 200 });
      }
      if (url === "/api/wantlist/101") {
        return new Response(JSON.stringify(detail), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const user = userEvent.setup();

    render(
      <WantlistPage
        items={ITEMS}
        alerts={ALERTS}
        monitorStatus={STATUS}
        discogsConfigured
        onRefresh={onRefresh}
        onRefreshAllPrices={vi.fn()}
      />,
    );

    expect(screen.getByText(/Active Alerts \(1\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Deals / Target Hit" }));
    expect(screen.queryByText("Passive LP")).not.toBeInTheDocument();

    await user.click(screen.getByLabelText("Dismiss alert for Grail Soundtrack"));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/wantlist/alerts/1/ack",
        expect.objectContaining({ method: "POST" }),
      );
    });

    await user.click(screen.getByRole("button", { name: "Table view" }));
    await user.click(screen.getByRole("button", { name: "Grail" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/wantlist/101/watch",
        expect.objectContaining({
          method: "PATCH",
          body: expect.stringContaining('"priority":"paused"'),
        }),
      );
    });

    const rowBtns = screen.getAllByRole("button", { name: /Grail Soundtrack/i });
    await user.click(rowBtns[rowBtns.length - 1]);
    expect(await screen.findByText(/Watch & Alert Settings/i)).toBeInTheDocument();
  });

  it("renders Tracked Low labels, omits badge on flat items, and shows drawer tracking context", async () => {
    const trackedLowItem = {
      ...ITEMS[1],
      want_id: 303,
      release_id: 303,
      title: "Dropped Soundtrack",
      artists: ["Composer C"],
      lowest_price: 78,
      prev_lowest_price: 95,
      all_time_low: 78,
      all_time_high: 95,
      num_for_sale: 3,
      price_delta_usd: -17,
      price_delta_pct: -17.9,
      is_target_hit: false,
      is_all_time_low: true,
      price_event_count: 4,
      tracking_since: "2026-10-12T00:00:00Z",
    };
    const flatItem = {
      ...ITEMS[1],
      want_id: 202,
      release_id: 202,
      title: "Static Price LP",
      is_all_time_low: false,
      price_event_count: 1,
      tracking_since: "2026-12-01T00:00:00Z",
    };
    const newLowAlert: WantlistAlertRecord = {
      id: 2,
      release_id: 303,
      title: "Dropped Soundtrack",
      alert_type: "new_low",
      old_price: 95,
      new_price: 78,
      target_price: null,
      num_for_sale: 3,
      acknowledged: false,
      created_at: "2026-12-20T05:00:00Z",
    };
    const detail: WantlistDetail & { price_event_count?: number; tracking_since?: string | null } = {
      ...trackedLowItem,
      price_events: [
        { id: 1, observed_at: "2026-10-12T00:00:00Z", release_id: 303, lowest_price: 95, num_for_sale: 3 },
        { id: 2, observed_at: "2026-12-20T05:00:00Z", release_id: 303, lowest_price: 78, num_for_sale: 3 },
      ],
      alerts: [newLowAlert],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/wantlist/303") {
          return new Response(JSON.stringify(detail), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const user = userEvent.setup();
    render(
      <WantlistPage
        items={[trackedLowItem, flatItem]}
        alerts={[newLowAlert]}
        monitorStatus={STATUS}
        discogsConfigured
        onRefresh={vi.fn()}
        onRefreshAllPrices={vi.fn()}
      />,
    );

    // No misleading All-Time labels anywhere
    expect(screen.queryByText(/All-Time/i)).not.toBeInTheDocument();

    // Only one card badge (Dropped Soundtrack) + one alert banner badge = 2
    const trackedLowLabels = screen.getAllByText("Tracked Low");
    expect(trackedLowLabels).toHaveLength(2);
    const cardBadge = trackedLowLabels.find((el) => el.hasAttribute("title"));
    expect(cardBadge).toHaveAttribute(
      "title",
      expect.stringContaining("$78.00–$95.00"),
    );
    expect(cardBadge).toHaveAttribute(
      "title",
      expect.stringContaining("2026-10-12"),
    );

    // Flat item card does not show Tracked Low badge
    const flatCard = screen.getByText("Static Price LP").closest("button");
    expect(flatCard).not.toHaveTextContent("Tracked Low");

    // Open drawer and verify Tracked Low / Tracked High labels + tracking context
    await user.click(screen.getByText("Dropped Soundtrack", { selector: "h3" }));
    expect(await screen.findByText("Tracked High")).toBeInTheDocument();
    expect(screen.getByText("Tracking since 2026-10-12 · 4 price obs")).toBeInTheDocument();
    // Drawer adds Tracked Low pill (title attr) + Tracked Low stat label
    expect(await screen.findByText("Tracked Low", { selector: "div" })).toBeInTheDocument();
    expect(screen.queryByText(/All-Time/i)).not.toBeInTheDocument();
  });

  it("shows Restock Alerts heading with listing count and handles focusReleaseId", async () => {
    const restockAlert: WantlistAlertRecord = {
      id: 9,
      release_id: 202,
      title: "Passive LP",
      alert_type: "back_in_stock",
      old_price: null,
      new_price: null,
      target_price: null,
      num_for_sale: 3,
      acknowledged: false,
      created_at: "2026-12-24T08:00:00Z",
    };
    const detail: WantlistDetail = { ...ITEMS[1], num_for_sale: 3, price_events: [], alerts: [restockAlert] };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/wantlist/202") {
          return new Response(JSON.stringify(detail), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const onConsume = vi.fn();
    render(
      <WantlistPage
        items={ITEMS}
        alerts={[restockAlert]}
        monitorStatus={STATUS}
        discogsConfigured
        focusReleaseId={202}
        onConsumeFocusReleaseId={onConsume}
        onRefresh={vi.fn()}
        onRefreshAllPrices={vi.fn()}
      />,
    );

    expect(screen.getByText("Restock Alerts (1)")).toBeInTheDocument();
    expect(screen.getByText("3 listed")).toBeInTheDocument();
    expect(screen.queryByText("—", { selector: "span.text-gain" })).not.toBeInTheDocument();
    expect(onConsume).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Watch & Alert Settings/i)).toBeInTheDocument();
  });

  it("omits browser notification buttons from the KPI header while keeping Sync, Refresh, and in-app alert banners intact", () => {
    render(
      <WantlistPage
        items={ITEMS}
        alerts={ALERTS}
        monitorStatus={STATUS}
        discogsConfigured
        onRefresh={vi.fn()}
        onRefreshAllPrices={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Sync Wantlist" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh Prices" })).toBeInTheDocument();
    expect(screen.getByText(/Active Alerts \(1\)/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Enable Browser Alerts/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Browser Alerts: On/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Browser Alerts Blocked/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Test$/i })).not.toBeInTheDocument();
  });

  it("renders direct Discogs release and marketplace links in grid cards and table rows", async () => {
    const user = userEvent.setup();
    render(
      <WantlistPage
        items={ITEMS}
        alerts={[]}
        monitorStatus={STATUS}
        discogsConfigured
        onRefresh={vi.fn()}
        onRefreshAllPrices={vi.fn()}
      />,
    );

    const assertLinks = () => {
      for (const item of ITEMS) {
        const releaseLink = screen.getByRole("link", { name: `View ${item.title} on Discogs` });
        expect(releaseLink).toHaveAttribute(
          "href",
          `https://www.discogs.com/release/${item.release_id}`,
        );
        expect(releaseLink).toHaveAttribute("target", "_blank");
        expect(releaseLink).toHaveAttribute("rel", "noopener noreferrer");

        const marketLink = screen.getByRole("link", {
          name: `Open Discogs Marketplace for ${item.title}`,
        });
        expect(marketLink).toHaveAttribute(
          "href",
          `https://www.discogs.com/sell/release/${item.release_id}?sort=price%2Casc&ev=rb`,
        );
        expect(marketLink).toHaveAttribute("target", "_blank");
        expect(marketLink).toHaveAttribute("rel", "noopener noreferrer");
      }
    };

    assertLinks();
    await user.click(screen.getByRole("button", { name: "Table view" }));
    assertLinks();
  });

  it("collapses WantlistDrawer Discogs links into a header dropdown and removes duplicate hero links", async () => {
    const detail: WantlistDetail = { ...ITEMS[0], price_events: [], alerts: [] };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/wantlist/101") {
          return new Response(JSON.stringify(detail), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const user = userEvent.setup();
    render(
      <WantlistPage
        items={ITEMS}
        alerts={[]}
        monitorStatus={STATUS}
        discogsConfigured
        onRefresh={vi.fn()}
        onRefreshAllPrices={vi.fn()}
      />,
    );

    await user.click(screen.getByText("Grail Soundtrack", { selector: "h3" }));
    expect(await screen.findByText(/Watch & Alert Settings/i)).toBeInTheDocument();

    expect(screen.getByText("#101")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "View release on Discogs" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Discogs$/i })).not.toBeInTheDocument();
    expect(screen.getByText(/^Checked /)).toBeInTheDocument();

    const priceEventsSection = screen.getByText("Price Events").closest("section");
    expect(priceEventsSection).not.toBeNull();
    const historyLinks = screen.getAllByRole("link", { name: /^Sales History$/i });
    expect(historyLinks).toHaveLength(1);
    expect(priceEventsSection).toContainElement(historyLinks[0]);
    expect(historyLinks[0]).toHaveAttribute("href", "https://www.discogs.com/sell/history/101");
    expect(historyLinks[0]).toHaveAttribute("target", "_blank");
    expect(historyLinks[0]).toHaveAttribute("rel", "noopener noreferrer");

    const trigger = screen.getByRole("button", { name: "Discogs links" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "Discogs links" });

    const menuItems = within(menu).getAllByRole("menuitem");
    expect(menuItems.map((el) => el.textContent?.trim())).toEqual([
      "Buy Lowest",
      "Release Page",
      "Sales History",
    ]);

    const buyItem = within(menu).getByRole("menuitem", { name: "Buy Lowest" });
    expect(buyItem).toHaveAttribute(
      "href",
      "https://www.discogs.com/sell/release/101?sort=price%2Casc&ev=rb",
    );
    expect(buyItem).toHaveAttribute("target", "_blank");
    expect(buyItem).toHaveAttribute("rel", "noopener noreferrer");

    const releaseItem = within(menu).getByRole("menuitem", { name: "Release Page" });
    expect(releaseItem).toHaveAttribute("href", "https://www.discogs.com/release/101");
    expect(releaseItem).toHaveAttribute("target", "_blank");
    expect(releaseItem).toHaveAttribute("rel", "noopener noreferrer");

    const historyItem = within(menu).getByRole("menuitem", { name: "Sales History" });
    expect(historyItem).toHaveAttribute("href", "https://www.discogs.com/sell/history/101");
    expect(historyItem).toHaveAttribute("target", "_blank");
    expect(historyItem).toHaveAttribute("rel", "noopener noreferrer");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Discogs links" })).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(screen.getByText(/Watch & Alert Settings/i)).toBeInTheDocument();
  });

  it("collapses and expands mobile search inline while preserving and clearing query", async () => {
    const user = userEvent.setup();
    render(
      <WantlistPage
        items={ITEMS}
        alerts={[]}
        monitorStatus={STATUS}
        discogsConfigured
        onRefresh={vi.fn()}
        onRefreshAllPrices={vi.fn()}
      />,
    );

    const searchBox = screen.getByTestId("wantlist-search-box");
    const searchToggle = screen.getByRole("button", { name: "Search wantlist" });
    const searchInput = screen.getByPlaceholderText(/Search wantlist/i);

    expect(searchBox).toHaveClass("hidden", "sm:flex");
    expect(searchToggle).toHaveClass("sm:hidden");

    // Expand and close cleanly when empty
    await user.click(searchToggle);
    expect(searchBox).toHaveClass("flex");
    expect(searchBox).not.toHaveClass("hidden");

    await user.click(screen.getByRole("button", { name: "Close search" }));
    expect(searchBox).toHaveClass("hidden", "sm:flex");

    // Re-open, type query, close -> preserves active filter & accessible name
    await user.click(screen.getByRole("button", { name: "Search wantlist" }));
    await user.type(searchInput, "Passive");
    expect(screen.getByText("Passive LP")).toBeInTheDocument();
    expect(screen.queryByText("Grail Soundtrack")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close search" }));
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    const activeToggle = screen.getByRole("button", {
      name: "Search wantlist (active: Passive)",
    });
    expect(activeToggle).toBeInTheDocument();
    expect(screen.getByText("Passive LP")).toBeInTheDocument();
    expect(screen.queryByText("Grail Soundtrack")).not.toBeInTheDocument();

    // Re-open and clear query
    await user.click(activeToggle);
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(searchInput).toHaveValue("");
    expect(screen.getByText("Grail Soundtrack")).toBeInTheDocument();
    expect(screen.getByText("Passive LP")).toBeInTheDocument();

    // Escape closes mobile search cleanly
    await user.keyboard("{Escape}");
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    expect(screen.getByRole("button", { name: "Search wantlist" })).toBeInTheDocument();
  });

  it("syncs wantlist membership, displays summaries, dismisses notice, and handles errors", async () => {
    const responses = [
      new Response(
        JSON.stringify({
          total: 3,
          added: 1,
          removed: 1,
          pricing_started: true,
          synced_at: "2026-12-28T02:30:00Z",
        }),
        { status: 200 },
      ),
      new Response(
        JSON.stringify({
          total: 3,
          added: 0,
          removed: 0,
          pricing_started: false,
          synced_at: "2026-12-28T02:31:00Z",
        }),
        { status: 200 },
      ),
      new Response(JSON.stringify({ detail: "Discogs unavailable" }), { status: 502 }),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/wantlist/sync" && init?.method === "POST") {
        return responses.shift() ?? new Response("Unexpected", { status: 500 });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const user = userEvent.setup();
    render(
      <WantlistPage
        items={ITEMS}
        alerts={[]}
        monitorStatus={STATUS}
        discogsConfigured
        onRefresh={onRefresh}
        onRefreshAllPrices={vi.fn()}
      />,
    );

    const syncBtn = screen.getByRole("button", { name: "Sync Wantlist" });
    await user.click(syncBtn);

    expect(
      await screen.findByText(
        "Wantlist synced: +1 added, 1 removed — fetching baseline prices...",
      ),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/wantlist/sync",
      expect.objectContaining({ method: "POST" }),
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Dismiss sync notice" }));
    expect(
      screen.queryByText(/Wantlist synced:/i),
    ).not.toBeInTheDocument();

    await user.click(syncBtn);
    expect(await screen.findByText("Wantlist up to date (3 items).")).toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledTimes(2);

    await user.click(syncBtn);
    expect(await screen.findByText("Discogs unavailable")).toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });
});
