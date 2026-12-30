import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { ShowcaseApp } from "../ShowcaseApp";
import { ShowcaseReleaseDetail } from "../components/ShowcaseReleaseDetail";
import { api } from "../lib/api";
import type { ShowcaseCollectionData, ShowcaseRelease } from "../showcaseTypes";
import type {
  AppSettings,
  CollectionFacets,
  PortfolioStats,
  ReleaseDetail,
  SyncStatus,
} from "../types";

const SYNTHETIC_SETTINGS: AppSettings = {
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

const SYNTHETIC_SYNC_STATUS: SyncStatus = {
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
  settings: SYNTHETIC_SETTINGS,
};

const SYNTHETIC_FACETS: CollectionFacets = {
  genres: ["Electronic"],
  styles: ["Synthwave"],
  retailers: ["Demo Shop"],
  formats: ["LP", "Vinyl"],
  artists: ["Example Artist"],
  series: ["Demo Suite"],
  folders: [{ folder_id: 1, name: "Uncategorized", count: 1 }],
  fields: [],
};

const SYNTHETIC_RELEASE: ReleaseDetail = {
  instance_id: 7001,
  release_id: 7001,
  folder_id: 1,
  date_added: "2026-09-01T00:00:00Z",
  rating: 4,
  title: "Geometric Horizon LP",
  artists: ["Example Artist"],
  year: 2025,
  genres: ["Electronic"],
  styles: ["Synthwave"],
  labels: [{ name: "Test Pressing Co", catno: "TPC-001" }],
  formats: [{ name: "Vinyl", qty: "1", text: "Amber", descriptions: ["LP", "Album"] }],
  cover_image: "https://example.invalid/synth-cover.jpg",
  thumb: "https://example.invalid/synth-thumb.jpg",
  cover_source: "discogs",
  discogs_cover_image: "https://example.invalid/synth-cover.jpg",
  cover_audit: null,
  master_id: 777,
  media_condition: "Near Mint (NM or M-)",
  sleeve_condition: "Near Mint (NM or M-)",
  notes_text: "Synthetic pressing fixture",
  lowest_price: 42,
  num_for_sale: 3,
  price_updated_at: "2026-11-01T00:00:00Z",
  track_titles: ["Dawn Signal", "Pulse Study"],
  tracklist: [
    { position: "A1", title: "Dawn Signal", duration: "3:40", type: "track" },
    { position: "B1", title: "Pulse Study", duration: "4:15", type: "track" },
  ],
  identifiers: [],
  community: { have: 90, want: 45, rating: 4.4 },
  videos: [],
  details_fetched_at: "2026-11-01T00:00:00Z",
  synced_at: "2026-11-01T00:00:00Z",
  price_history: [
    { snapshot_date: "2026-09-01", lowest_price: 38, num_for_sale: 4, source: "discogs" },
    { snapshot_date: "2026-11-01", lowest_price: 42, num_for_sale: 3, source: "discogs" },
  ],
  receipts: [],
  cover_palette: {
    primary: "#8a5a32",
    secondary: "#241911",
    accent: "#d6a054",
    is_monochrome: false,
  },
  purchase: {
    release_id: 7001,
    price_usd: 30,
    retailer: "Demo Shop",
    purchase_date: "2026-09-01",
    currency: "USD",
    original_amount: 30,
    notes: null,
    no_receipt: true,
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
  },
  receipt_count: 0,
  series: { name: "Demo Suite", media_type: "other", source: "manual", confidence: "high" },
  pressing_override: null,
  edition: null,
  valuation: {
    fallback_value: 42,
    value_source: "marketplace",
    traded_market_value: 42,
    last_known_price: 42,
    gain_usd: 12,
    gain_pct: 40,
  },
};

const SYNTHETIC_STATS: PortfolioStats = {
  total_records: 1,
  records_with_purchase: 1,
  records_missing_purchase: 0,
  records_missing_purchase_date: 0,
  total_cost_usd: 30,
  fallback_value_usd: 42,
  realtime_listings_usd: 42,
  traded_cost_usd: 30,
  traded_market_usd: 42,
  traded_gain_usd: 12,
  traded_gain_pct: 40,
  discogs_min_usd: 36,
  discogs_median_usd: 42,
  discogs_max_usd: 50,
  discogs_value_date: "2026-11-01",
  avg_cost_usd: 30,
  avg_value_usd: 42,
  preorders_count: 0,
  preorders_spend_usd: 0,
  unassigned_count: 0,
  unassigned_spend_usd: 0,
  price_floor_usd: 2,
  winners: [],
  losers: [],
  series: [],
  by_style: [{ label: "Synthwave", count: 1, spend_usd: 30, value_usd: 42 }],
  by_genre: [{ label: "Electronic", count: 1, spend_usd: 30, value_usd: 42 }],
  by_year: [{ label: "2025", count: 1, spend_usd: 30, value_usd: 42 }],
  by_decade: [{ label: "2020s", count: 1, spend_usd: 30, value_usd: 42 }],
  by_retailer: [{ label: "Demo Shop", count: 1, spend_usd: 30, value_usd: 42 }],
  by_format: [{ label: "LP", count: 1, spend_usd: 30, value_usd: 42 }],
  acquisitions_by_month: [],
  acquisitions_confirmed_by_month: [],
  flatline_start: null,
  flatline_end: null,
};

const SYNTHETIC_SHOWCASE_ITEM: ShowcaseRelease = {
  release_id: 8001,
  title: "Amber Meridian LP",
  artists: ["Sample Trio"],
  year: 2024,
  genres: ["Electronic"],
  styles: ["Ambient"],
  labels: [{ name: "Demo Label", catno: "DL-08" }],
  formats: [{ name: "Vinyl", qty: "1", text: "Amber", descriptions: ["LP"] }],
  cover_image: "https://example.invalid/showcase-8001.jpg",
  thumb: "https://example.invalid/showcase-8001.jpg",
  cover_palette: {
    primary: "#6a482d",
    secondary: "#1d1510",
    accent: "#d6a054",
    is_monochrome: false,
  },
  series: null,
  pressing_override: null,
  track_titles: ["Opening Pulse"],
  tracklist: [{ position: "A1", title: "Opening Pulse", duration: "3:20", type: "track" }],
  videos: [],
  disc_count: 1,
  purchase_date: "2026-06-15",
};

const SYNTHETIC_SHOWCASE_DATA: ShowcaseCollectionData = {
  title: "Demo Vinyl Showcase",
  generated_at: "2026-12-01T00:00:00Z",
  total_records: 1,
  total_discs: 1,
  items: [SYNTHETIC_SHOWCASE_ITEM],
  facets: {
    genres: ["Electronic"],
    styles: ["Ambient"],
    formats: ["LP"],
    artists: ["Sample Trio"],
    series: [],
  },
};

function mockAppApis() {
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
    items: [SYNTHETIC_RELEASE],
    facets: SYNTHETIC_FACETS,
    total: 1,
    price_floor_usd: 2,
  });
  vi.spyOn(api, "getRelease").mockResolvedValue(SYNTHETIC_RELEASE);
  vi.spyOn(api, "getStats").mockResolvedValue(SYNTHETIC_STATS);
  vi.spyOn(api, "getInbox").mockResolvedValue([]);
  vi.spyOn(api, "getPreorders").mockResolvedValue([]);
  vi.spyOn(api, "getUnassigned").mockResolvedValue([]);
  vi.spyOn(api, "getRetailers").mockResolvedValue(["Demo Shop"]);
  vi.spyOn(api, "getWantlist").mockResolvedValue([]);
  vi.spyOn(api, "getWantlistAlerts").mockResolvedValue([]);
  vi.spyOn(api, "getWantlistStatus").mockResolvedValue({
    progress: { running: false, current: 0, total: 0, silent: false, started_at: null, message: "" },
    monitor_active: false,
    discogs_configured: true,
    unacknowledged_alerts: 0,
    high_priority_count: 0,
    normal_priority_count: 0,
    paused_priority_count: 0,
    priced_count: 0,
    total_count: 0,
    last_checked_at: null,
  });
  vi.spyOn(api, "getSyncStatus").mockResolvedValue(SYNTHETIC_SYNC_STATUS);
  vi.spyOn(api, "getSyncRuns").mockResolvedValue([]);
  vi.spyOn(api, "getShowcaseStatus").mockResolvedValue({
    enabled: false,
    bundle_synced: false,
    record_count: 0,
    cover_count: 0,
    last_exported_at: null,
    last_error: null,
  });
  vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
    total_releases: 1,
    matched_releases: 1,
    partial_releases: 0,
    unmatched_releases: 0,
    unchecked_releases: 0,
    total_tracks: 2,
    matched_tracks: 2,
    progress: {
      running: false,
      processed: 0,
      total: 0,
      matched_releases: 0,
      partial_releases: 0,
      unmatched_releases: 0,
      current_title: null,
      last_error: null,
      started_at: null,
      finished_at: null,
    },
    unmatched: [],
  });
  vi.spyOn(api, "getTriageStatus").mockResolvedValue({ llm_configured: false, llm_model: "" });
  vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
    enabled: true,
    llm_configured: false,
    ai_fallback_enabled: false,
    ai_model: "google/gemini-3.5-flash-lite",
    available_models: [],
    total_releases: 1,
    with_art: 0,
    ai_scanned: 0,
    missing_or_incomplete: 1,
    ai_running: false,
    ai_current: 0,
    ai_total: 0,
    ai_updated: 0,
    ai_skipped: 0,
    ai_current_title: null,
    ai_model_used: null,
    ai_last_error: null,
    ai_message: "",
  });
  vi.spyOn(api, "getWantlistNotificationStatus").mockResolvedValue({
    bot_configured: false,
    chat_configured: false,
    ready: false,
    enabled: false,
    chat_id_source: "none",
    chat_id_masked: null,
    thread_id_source: "none",
    effective_thread_id: null,
    last_sent_at: null,
    last_status: null,
    last_error: null,
  });
}

function triggerHashRelease(releaseId: number) {
  window.location.hash = `#/release/${releaseId}`;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

describe("accurate back navigation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/#/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/#/");
  });

  it("remembers Settings when opening #/release/:id via hash and restores #/settings", async () => {
    mockAppApis();
    window.history.replaceState({}, "", "/#/settings");
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole("tab", { name: /general/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /media & ai/i })).toBeInTheDocument();
    triggerHashRelease(SYNTHETIC_RELEASE.release_id);

    const backBtn = await screen.findByRole("button", { name: "Back to Settings" });
    await user.click(backBtn);
    await waitFor(() => expect(window.location.hash).toBe("#/settings"));
  });

  it("maps #/settings/previews to Settings → Media & AI with Previews filter and restores #/settings/media on back", async () => {
    mockAppApis();
    window.history.replaceState({}, "", "/#/settings/previews");
    const user = userEvent.setup();
    render(<App />);

    const mediaTab = await screen.findByRole("tab", { name: /media & ai/i });
    expect(mediaTab).toHaveAttribute("aria-selected", "true");
    const panel = await screen.findByTestId("media-ai-queue-panel");
    const filterGroup = within(panel).getByRole("group", { name: "Media and AI queue filter" });
    expect(within(filterGroup).getByRole("button", { name: /^Track Previews/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    triggerHashRelease(SYNTHETIC_RELEASE.release_id);

    const backBtn = await screen.findByRole("button", { name: "Back to Settings" });
    await user.click(backBtn);
    await waitFor(() => expect(window.location.hash).toBe("#/settings/media"));
  });

  it("remembers Wantlist when opening #/release/:id via hash and restores #/wantlist", async () => {
    mockAppApis();
    window.history.replaceState({}, "", "/#/wantlist");
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole("button", { name: "Refresh Prices" })).toBeInTheDocument();
    triggerHashRelease(SYNTHETIC_RELEASE.release_id);

    const backBtn = await screen.findByRole("button", { name: "Back to Wantlist" });
    await user.click(backBtn);
    await waitFor(() => expect(window.location.hash).toBe("#/wantlist"));
  });

  it("remembers Collector DNA when opening #/release/:id via hash and restores #/stats/dna", async () => {
    mockAppApis();
    window.history.replaceState({}, "", "/#/stats/dna");
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole("tab", { name: /collector dna/i })).toBeInTheDocument();
    triggerHashRelease(SYNTHETIC_RELEASE.release_id);

    const backBtn = await screen.findByRole("button", { name: "Back to Collector DNA" });
    await user.click(backBtn);
    await waitFor(() => expect(window.location.hash).toBe("#/stats/dna"));
  });

  it("defaults cold-loaded #/release/:id to Back to Collection and closes to #/", async () => {
    mockAppApis();
    window.history.replaceState({}, "", `/#/release/${SYNTHETIC_RELEASE.release_id}`);
    const user = userEvent.setup();
    render(<App />);

    const backBtn = await screen.findByRole("button", { name: "Back to Collection" });
    await user.click(backBtn);
    await waitFor(() => expect(window.location.hash).toBe("#/"));
  });

  it("renders Back to Collector DNA from #/dna and Back to Collection from #/ in ShowcaseApp", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => SYNTHETIC_SHOWCASE_DATA,
    } as Response);
    window.history.replaceState({}, "", "/#/dna");
    const user = userEvent.setup();
    render(<ShowcaseApp />);

    expect(await screen.findByText("Demo Vinyl Showcase")).toBeInTheDocument();
    triggerHashRelease(SYNTHETIC_SHOWCASE_ITEM.release_id);

    const dnaBackBtn = await screen.findByRole("button", { name: "Back to Collector DNA" });
    await user.click(dnaBackBtn);
    await waitFor(() => expect(window.location.hash).toBe("#/dna"));

    await user.click(screen.getByRole("button", { name: "Shelf" }));
    await waitFor(() => expect(window.location.hash).toBe("#/"));
    triggerHashRelease(SYNTHETIC_SHOWCASE_ITEM.release_id);

    const shelfBackBtn = await screen.findByRole("button", { name: "Back to Collection" });
    await user.click(shelfBackBtn);
    await waitFor(() => expect(window.location.hash).toBe("#/"));
  });

  it("defaults ShowcaseReleaseDetail backLabel to Collection when omitted", () => {
    render(
      <ShowcaseReleaseDetail
        release={SYNTHETIC_SHOWCASE_ITEM}
        navReleases={[SYNTHETIC_SHOWCASE_ITEM]}
        onBack={() => {}}
        onSelectRelease={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Back to Collection" })).toBeInTheDocument();
  });
});
