// @ts-expect-error Vitest runs in Node without @types/node in frontend tsconfig
import { readFileSync } from "node:fs";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../lib/api";
import type {
  AppSettings,
  CollectionFacets,
  PortfolioStats,
  ReleaseDetail,
  SyncStatus,
  WantlistMonitorStatus,
} from "../types";

const TEST_SETTINGS: AppSettings = {
  archive_title: "Synthetic Vinyl Test",
  price_floor_usd: 2,
  fx_rates: { USD: 1, CNY: 0.1436, JPY: 0.0068, EUR: 1.08, GBP: 1.27 },
  daily_sync_hour: 3,
  daily_sync_minute: 0,
  price_refresh_mode: "daily",
  price_refresh_weekday: 6,
  rolling_batch_size: 20,
  scheduler_enabled: true,
  wantlist_monitor_enabled: true,
  wantlist_restock_only_alerts: true,
  wantlist_grail_tracked_low_alerts: true,
  wantlist_high_interval_minutes: 5,
  wantlist_normal_interval_minutes: 30,
  wantlist_drop_pct_threshold: 15,
  wantlist_alert_cooldown_hours: 24,
  show_non_vinyl: false,
};

const TEST_SYNC_STATUS: SyncStatus = {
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
  discogs_username: "synth-user",
  scheduler_active: true,
  timezone: "UTC",
  settings: TEST_SETTINGS,
};

const TEST_FACETS: CollectionFacets = {
  genres: ["Electronic"],
  styles: ["Ambient"],
  retailers: ["Demo Shop"],
  formats: ["LP", "Vinyl"],
  artists: ["Sample Artist"],
  series: [],
  folders: [{ folder_id: 1, name: "Uncategorized", count: 1 }],
  fields: [],
};

const TEST_RELEASE: ReleaseDetail = {
  instance_id: 9101,
  release_id: 9101,
  folder_id: 1,
  date_added: "2026-09-01T00:00:00Z",
  rating: 4,
  title: "Cold Load Test LP",
  artists: ["Sample Artist"],
  year: 2025,
  genres: ["Electronic"],
  styles: ["Ambient"],
  labels: [{ name: "Test Label", catno: "TL-001" }],
  formats: [{ name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP", "Album"] }],
  cover_image: "https://example.invalid/cold-load.jpg",
  thumb: "https://example.invalid/cold-load.jpg",
  cover_source: "discogs",
  discogs_cover_image: "https://example.invalid/cold-load.jpg",
  cover_audit: null,
  master_id: 501,
  media_condition: "Near Mint (NM or M-)",
  sleeve_condition: "Near Mint (NM or M-)",
  notes_text: null,
  lowest_price: 40,
  num_for_sale: 2,
  price_updated_at: "2026-11-01T00:00:00Z",
  track_titles: ["Track One"],
  tracklist: [{ position: "A1", title: "Track One", duration: "3:15", type: "track" }],
  identifiers: [],
  community: { have: 50, want: 25, rating: 4.5 },
  videos: [],
  details_fetched_at: "2026-11-01T00:00:00Z",
  synced_at: "2026-11-01T00:00:00Z",
  price_history: [],
  receipts: [],
  cover_palette: null,
  purchase: null,
  receipt_count: 0,
  series: null,
  pressing_override: null,
  edition: null,
  valuation: {
    fallback_value: 40,
    value_source: "marketplace",
    traded_market_value: 40,
    last_known_price: 40,
    gain_usd: null,
    gain_pct: null,
  },
};

const TEST_STATS: PortfolioStats = {
  total_records: 1,
  records_with_purchase: 0,
  records_missing_purchase: 1,
  records_missing_purchase_date: 1,
  total_cost_usd: 0,
  fallback_value_usd: 40,
  realtime_listings_usd: 40,
  traded_cost_usd: 0,
  traded_market_usd: 40,
  traded_gain_usd: 0,
  traded_gain_pct: 0,
  discogs_min_usd: 35,
  discogs_median_usd: 40,
  discogs_max_usd: 45,
  discogs_value_date: "2026-11-01",
  avg_cost_usd: 0,
  avg_value_usd: 40,
  preorders_count: 0,
  preorders_spend_usd: 0,
  unassigned_count: 0,
  unassigned_spend_usd: 0,
  price_floor_usd: 2,
  winners: [],
  losers: [],
  series: [],
  by_style: [],
  by_genre: [],
  by_year: [],
  by_decade: [],
  by_retailer: [],
  by_format: [],
  acquisitions_by_month: [],
  acquisitions_confirmed_by_month: [],
  flatline_start: null,
  flatline_end: null,
};

const TEST_WANTLIST_STATUS: WantlistMonitorStatus = {
  progress: { running: false, current: 0, total: 0, silent: false, started_at: null, message: "" },
  monitor_active: false,
  discogs_configured: true,
  unacknowledged_alerts: 0,
  high_priority_count: 0,
  normal_priority_count: 0,
  paused_priority_count: 0,
  priced_count: 0,
  total_count: 0,
  last_checked_at: "2026-12-30T10:00:00+00:00",
};

function stubDashboardApis() {
  vi.spyOn(api, "getAuthStatus").mockResolvedValue({
    auth_enabled: false,
    authenticated: true,
    username: null,
    auth_method: null,
    password_login_enabled: false,
    read_only: false,
    csrf_token: null,
    archive_title: "Synthetic Vinyl Test",
  });
  const getCollection = vi.spyOn(api, "getCollection").mockResolvedValue({
    items: [TEST_RELEASE],
    facets: TEST_FACETS,
    total: 1,
    price_floor_usd: 2,
  });
  const getSyncStatus = vi.spyOn(api, "getSyncStatus").mockResolvedValue(TEST_SYNC_STATUS);
  const getStats = vi.spyOn(api, "getStats").mockResolvedValue(TEST_STATS);
  const getInbox = vi.spyOn(api, "getInbox").mockResolvedValue([]);
  const getPreorders = vi.spyOn(api, "getPreorders").mockResolvedValue([]);
  const getUnassigned = vi.spyOn(api, "getUnassigned").mockResolvedValue([]);
  const getRetailers = vi.spyOn(api, "getRetailers").mockResolvedValue(["Demo Shop"]);
  const getWantlist = vi.spyOn(api, "getWantlist").mockResolvedValue([]);
  const getWantlistAlerts = vi.spyOn(api, "getWantlistAlerts").mockResolvedValue([]);
  const getWantlistStatus = vi.spyOn(api, "getWantlistStatus").mockResolvedValue(TEST_WANTLIST_STATUS);
  const getSyncRuns = vi.spyOn(api, "getSyncRuns").mockResolvedValue([]);
  return {
    getCollection,
    getSyncStatus,
    getStats,
    getInbox,
    getPreorders,
    getUnassigned,
    getRetailers,
    getWantlist,
    getWantlistAlerts,
    getWantlistStatus,
    getSyncRuns,
  };
}

describe("Perf: Non-blocking Fonts (F-04), Deferred Cold-Load APIs (F-12), and Hidden-Tab Polls (F-19)", () => {
  const origRic = window.requestIdleCallback;
  const origCic = window.cancelIdleCallback;

  beforeEach(() => {
    window.location.hash = "#/";
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.location.hash = "";
    Object.defineProperty(window, "requestIdleCallback", {
      configurable: true,
      writable: true,
      value: origRic,
    });
    Object.defineProperty(window, "cancelIdleCallback", {
      configurable: true,
      writable: true,
      value: origCic,
    });
  });

  it("loads Google Fonts non-render-blocking with preload, media=print swap, noscript fallback, and trimmed Inter weights in both HTML shells (F-04)", () => {
    for (const file of ["index.html", "showcase.html"]) {
      const html = readFileSync(file, "utf8");
      expect(html).toContain('rel="preload"');
      expect(html).toContain('as="style"');
      expect(html).toContain('media="print"');
      expect(html).toContain("onload=\"this.media='all'\"");
      expect(html).toContain("<noscript>");
      // Inter trims unused 700 weight while keeping all 5 families intact
      expect(html).toContain("family=Inter:wght@400;500;600&");
      expect(html).not.toContain("family=Inter:wght@400;500;600;700");
      for (const fam of ["Inter", "JetBrains+Mono", "Newsreader", "Noto+Serif+JP", "Noto+Serif+SC"]) {
        expect(html).toContain(`family=${fam}`);
      }
    }
  });

  it("renders Collection shelf after only critical APIs and defers secondary tab APIs until idle or tab switch (F-12)", async () => {
    const idleCallbacks: IdleRequestCallback[] = [];
    Object.defineProperty(window, "requestIdleCallback", {
      configurable: true,
      writable: true,
      value: (cb: IdleRequestCallback) => {
        idleCallbacks.push(cb);
        return idleCallbacks.length;
      },
    });
    Object.defineProperty(window, "cancelIdleCallback", {
      configurable: true,
      writable: true,
      value: () => {},
    });

    const spies = stubDashboardApis();
    const user = userEvent.setup();
    render(<App />);

    // Shelf renders immediately from critical Collection + SyncStatus calls alone
    expect(await screen.findByText("Cold Load Test LP")).toBeInTheDocument();
    expect(spies.getCollection).toHaveBeenCalledTimes(1);
    expect(spies.getSyncStatus).toHaveBeenCalledTimes(1);

    // Secondary endpoints have NOT been fetched yet before idle or tab switch
    expect(spies.getStats).not.toHaveBeenCalled();
    expect(spies.getInbox).not.toHaveBeenCalled();
    expect(spies.getPreorders).not.toHaveBeenCalled();
    expect(spies.getUnassigned).not.toHaveBeenCalled();
    expect(spies.getRetailers).not.toHaveBeenCalled();
    expect(spies.getWantlist).not.toHaveBeenCalled();
    expect(spies.getWantlistAlerts).not.toHaveBeenCalled();
    expect(spies.getWantlistStatus).not.toHaveBeenCalled();
    expect(spies.getSyncRuns).not.toHaveBeenCalled();

    // Switching to Wantlist before idle fires triggers wantlist APIs immediately on demand
    await user.click(screen.getByRole("button", { name: /Wantlist/i }));
    await waitFor(() => expect(spies.getWantlist).toHaveBeenCalledTimes(1));
    expect(spies.getWantlistAlerts).toHaveBeenCalledTimes(1);
    expect(spies.getWantlistStatus).toHaveBeenCalledTimes(1);
    expect(spies.getStats).not.toHaveBeenCalled();

    // Once idle fires, remaining unhydrated domains load cleanly without double-fetching wantlist
    await act(async () => {
      idleCallbacks.forEach((cb) => cb({ didTimeout: false, timeRemaining: () => 50 }));
    });
    await waitFor(() => expect(spies.getStats).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(spies.getSyncRuns).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(spies.getInbox).toHaveBeenCalledTimes(1));
    expect(spies.getWantlist).toHaveBeenCalledTimes(1);
  });

  it("pauses background wantlist polling while the tab is hidden and resumes on becoming visible (F-19)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.location.hash = "#/wantlist";
    const spies = stubDashboardApis();

    render(<App />);
    await waitFor(() => expect(spies.getWantlistStatus).toHaveBeenCalledTimes(1));

    // Hide the tab and advance past multiple 60s poll intervals: zero background polls should fire
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => {
      vi.advanceTimersByTime(180_000);
    });
    expect(spies.getWantlistStatus).toHaveBeenCalledTimes(1);

    // Returning visible triggers a clean refresh
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(spies.getWantlistStatus).toHaveBeenCalledTimes(2));
  });
});
