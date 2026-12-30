import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../lib/api";
import type { WantlistAlertRecord, WantlistMonitorStatus } from "../types";

const BASE_STATUS: WantlistMonitorStatus = {
  progress: { running: false, current: 0, total: 0, silent: false, started_at: null, message: "" },
  monitor_active: false,
  discogs_configured: true,
  unacknowledged_alerts: 1,
  high_priority_count: 0,
  normal_priority_count: 0,
  paused_priority_count: 0,
  priced_count: 0,
  total_count: 0,
  last_checked_at: "2026-12-30T10:00:00+00:00",
};

const ACTIVE_ALERT: WantlistAlertRecord = {
  id: 42,
  release_id: 555001,
  title: "Night Signal LP",
  alert_type: "back_in_stock",
  old_price: 80,
  new_price: 45,
  target_price: 50,
  num_for_sale: 2,
  acknowledged: false,
  created_at: "2026-12-30T10:00:00+00:00",
};

function stubAppApis() {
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
  vi.spyOn(api, "getCollection").mockResolvedValue({
    items: [],
    facets: {
      genres: [],
      styles: [],
      retailers: [],
      formats: [],
      artists: [],
      series: [],
      folders: [],
      fields: [],
    },
    total: 0,
    price_floor_usd: 2,
  });
  vi.spyOn(api, "getStats").mockResolvedValue({
    total_records: 0,
    records_with_purchase: 0,
    records_missing_purchase: 0,
    records_missing_purchase_date: 0,
    total_cost_usd: 0,
    fallback_value_usd: 0,
    realtime_listings_usd: 0,
    traded_cost_usd: 0,
    traded_market_usd: 0,
    traded_gain_usd: 0,
    traded_gain_pct: 0,
    discogs_min_usd: null,
    discogs_median_usd: null,
    discogs_max_usd: null,
    discogs_value_date: null,
    avg_cost_usd: 0,
    avg_value_usd: 0,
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
  });
  vi.spyOn(api, "getInbox").mockResolvedValue([]);
  vi.spyOn(api, "getPreorders").mockResolvedValue([]);
  vi.spyOn(api, "getUnassigned").mockResolvedValue([]);
  vi.spyOn(api, "getRetailers").mockResolvedValue([]);
  vi.spyOn(api, "getWantlist").mockResolvedValue([]);
  vi.spyOn(api, "getSyncStatus").mockResolvedValue({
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
    settings: {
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
    },
  });
  vi.spyOn(api, "getSyncRuns").mockResolvedValue([]);
  vi.spyOn(api, "getShowcaseStatus").mockResolvedValue({
    enabled: false,
    bundle_synced: false,
    record_count: 0,
    cover_count: 0,
    last_exported_at: null,
    last_error: null,
  });
  vi.spyOn(api, "getTriageStatus").mockResolvedValue({
    llm_configured: false,
    llm_model: "",
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  window.location.hash = "";
});

describe("Wantlist alert visibilitychange refresh", () => {
  it("refreshes wantlist alerts on visibilitychange so externally dismissed alerts disappear", async () => {
    window.location.hash = "#/wantlist";
    stubAppApis();
    const statusSpy = vi
      .spyOn(api, "getWantlistStatus")
      .mockResolvedValueOnce(BASE_STATUS)
      .mockResolvedValueOnce({ ...BASE_STATUS, unacknowledged_alerts: 0 });
    const alertsSpy = vi
      .spyOn(api, "getWantlistAlerts")
      .mockResolvedValueOnce([ACTIVE_ALERT])
      .mockResolvedValueOnce([{ ...ACTIVE_ALERT, acknowledged: true }]);

    render(<App />);

    expect(await screen.findByText(/Night Signal LP/)).toBeInTheDocument();

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => expect(statusSpy.mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(alertsSpy.mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() =>
      expect(screen.queryByText(/Night Signal LP/)).not.toBeInTheDocument(),
    );
  });
});
