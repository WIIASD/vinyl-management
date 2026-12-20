import { render, screen, waitFor } from "@testing-library/react";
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

    expect(screen.getByText(/Active Deal Alerts \(1\)/i)).toBeInTheDocument();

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
});
