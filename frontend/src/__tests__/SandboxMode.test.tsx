import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../lib/api";
import {
  buildPresetReleases,
  cloneReleaseToSandbox,
  createCustomSandboxRelease,
  extractSandboxPalettes,
  getActiveSandboxReleases,
  hasDevUrlFlag,
  loadSandboxState,
  mergeSandboxFacets,
  SANDBOX_STORAGE_KEY,
  saveSandboxState,
} from "../lib/sandbox";
import { ReleaseDetailPage } from "../pages/ReleaseDetailPage";
import { SettingsPage } from "../pages/SettingsPage";
import type { AppSettings, CollectionFacets, PortfolioStats, ReleaseDetail, SyncStatus } from "../types";

const BASE_SETTINGS: AppSettings = {
  archive_title: "Vinyl Archive",
  price_floor_usd: 2,
  fx_rates: { USD: 1, CNY: 0.14, JPY: 0.0068, EUR: 1.08, GBP: 1.27 },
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
};

const BASE_SYNC_STATUS: SyncStatus = {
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
  discogs_username: "demo",
  scheduler_active: true,
  timezone: "UTC",
  settings: BASE_SETTINGS,
};

const BASE_FACETS: CollectionFacets = {
  genres: ["Electronic"],
  styles: ["Ambient"],
  retailers: ["Demo Store"],
  formats: ["LP", "Vinyl"],
  artists: ["Real Artist"],
  series: ["Original Series"],
  folders: [{ folder_id: 1, name: "Uncategorized", count: 1 }],
  fields: [],
};

const REAL_RELEASE_DETAIL: ReleaseDetail = {
  instance_id: 9001,
  release_id: 5001,
  folder_id: 1,
  date_added: "2026-10-01T00:00:00Z",
  rating: 5,
  title: "Real Pressing LP",
  artists: ["Real Artist"],
  year: 2024,
  genres: ["Electronic"],
  styles: ["Ambient"],
  labels: [{ name: "Real Label", catno: "RL-001" }],
  formats: [{ name: "Vinyl", qty: "1", text: "Translucent Blue", descriptions: ["LP", "Album"] }],
  cover_image: "https://img.example/real-cover.jpg",
  thumb: "https://img.example/real-thumb.jpg",
  cover_source: "discogs",
  discogs_cover_image: "https://img.example/real-cover.jpg",
  cover_audit: null,
  master_id: 123,
  media_condition: "Near Mint (NM or M-)",
  sleeve_condition: "Near Mint (NM or M-)",
  notes_text: "Real copy",
  lowest_price: 45,
  num_for_sale: 4,
  price_updated_at: "2026-12-01T00:00:00Z",
  track_titles: ["Alpha", "Beta", "Gamma", "Delta"],
  tracklist: [
    {
      position: "A1",
      title: "Alpha",
      duration: "3:10",
      type: "track",
      preview_url: "https://audio.example/alpha.m4a",
      matched_title: "Alpha",
      matched_artist: "Real Artist",
      match_score: 0.99,
    },
    {
      position: "A2",
      title: "Beta",
      duration: "4:02",
      type: "track",
      preview_url: "https://audio.example/beta.m4a",
      matched_title: "Beta",
      matched_artist: "Real Artist",
      match_score: 0.98,
    },
    {
      position: "B1",
      title: "Gamma",
      duration: "3:44",
      type: "track",
      preview_url: "https://audio.example/gamma.m4a",
      matched_title: "Gamma",
      matched_artist: "Real Artist",
      match_score: 0.97,
    },
    {
      position: "B2",
      title: "Delta",
      duration: "5:00",
      type: "track",
      preview_url: "https://audio.example/delta.m4a",
      matched_title: "Delta",
      matched_artist: "Real Artist",
      match_score: 0.96,
    },
  ],
  identifiers: [],
  community: { have: 120, want: 80, rating: 4.5 },
  videos: [],
  details_fetched_at: "2026-12-01T00:00:00Z",
  synced_at: "2026-12-01T00:00:00Z",
  price_history: [
    { snapshot_date: "2026-10-01", lowest_price: 40, num_for_sale: 5, source: "discogs" },
    { snapshot_date: "2026-12-01", lowest_price: 45, num_for_sale: 4, source: "discogs" },
  ],
  receipts: [],
  cover_palette: {
    primary: "#2a558c",
    secondary: "#16253b",
    accent: "#6ea8e0",
    is_monochrome: false,
  },
  purchase: {
    release_id: 5001,
    price_usd: 35,
    retailer: "Demo Store",
    purchase_date: "2026-10-01",
    currency: "USD",
    original_amount: 35,
    notes: null,
    no_receipt: true,
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-01T00:00:00Z",
  },
  receipt_count: 0,
  series: { name: "Original Series", media_type: "game", source: "manual", confidence: "high" },
  pressing_override: {
    release_id: 5001,
    packaging: "1lp",
    discs: [
      {
        label: "Blue Swirl",
        finish: "swirl",
        base: "#244a8c",
        secondary: "#72a8db",
      },
    ],
    updated_at: "2026-10-01T00:00:00Z",
  },
  edition: null,
  valuation: {
    fallback_value: 45,
    value_source: "marketplace",
    traded_market_value: 45,
    last_known_price: 45,
    gain_usd: 10,
    gain_pct: 28.6,
  },
};

const EMPTY_STATS: PortfolioStats = {
  total_records: 1,
  records_with_purchase: 1,
  records_missing_purchase: 0,
  records_missing_purchase_date: 0,
  total_cost_usd: 35,
  fallback_value_usd: 45,
  realtime_listings_usd: 45,
  traded_cost_usd: 35,
  traded_market_usd: 45,
  traded_gain_usd: 10,
  traded_gain_pct: 28.6,
  discogs_min_usd: 40,
  discogs_median_usd: 45,
  discogs_max_usd: 55,
  discogs_value_date: "2026-12-01",
  avg_cost_usd: 35,
  avg_value_usd: 45,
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

function mockAppApis() {
  vi.spyOn(api, "getAuthStatus").mockResolvedValue({
    auth_enabled: false,
    authenticated: true,
    username: null,
    auth_method: null,
    password_login_enabled: false,
    read_only: false,
    csrf_token: null,
    archive_title: "Vinyl Archive",
  });
  vi.spyOn(api, "getCollection").mockResolvedValue({
    items: [REAL_RELEASE_DETAIL],
    facets: BASE_FACETS,
    total: 1,
    price_floor_usd: 2,
  });
  vi.spyOn(api, "getStats").mockResolvedValue(EMPTY_STATS);
  vi.spyOn(api, "getInbox").mockResolvedValue([]);
  vi.spyOn(api, "getPreorders").mockResolvedValue([]);
  vi.spyOn(api, "getUnassigned").mockResolvedValue([]);
  vi.spyOn(api, "getRetailers").mockResolvedValue(["Demo Store"]);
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
  vi.spyOn(api, "getSyncStatus").mockResolvedValue(BASE_SYNC_STATUS);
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
    total_tracks: 4,
    matched_tracks: 4,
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

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/#/");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/#/");
});

describe("sandbox helpers", () => {
  it("builds deterministic preset packs with strictly negative IDs and clean facets/palettes", () => {
    const mixed = buildPresetReleases("mixed");
    const cdOnly = buildPresetReleases("cd_only");
    const edgeCases = buildPresetReleases("edge_cases");

    expect(mixed).toHaveLength(8);
    expect(cdOnly).toHaveLength(4);
    expect(edgeCases).toHaveLength(4);

    const all = [...mixed, ...cdOnly, ...edgeCases];
    const ids = all.map((r) => r.release_id);
    expect(new Set(ids).size).toBe(all.length);
    expect(ids.every((id) => id < 0)).toBe(true);
    expect(all.every((r) => r.instance_id === r.release_id)).toBe(true);
    expect(edgeCases.some((r) => r.cover_image === null && r.thumb === null)).toBe(true);
    expect(edgeCases.some((r) => r.pressing_override?.discs[0]?.finish === "liquid")).toBe(true);
    expect(edgeCases.some((r) => r.formats.length === 2)).toBe(true);

    const mergedFacets = mergeSandboxFacets(BASE_FACETS, mixed);
    expect(mergedFacets.series).toContain("Analog Sessions");
    expect(mergedFacets.formats).toContain("CD");
    expect(mergedFacets.formats).toContain("Cassette");

    const decodedCover = decodeURIComponent(mixed[0].cover_image ?? "");
    expect(decodedCover).toContain("&quot;");
    expect(decodedCover).not.toContain("&QUOT;");
    expect(decodedCover).not.toContain("&AMP;");

    const palettes = extractSandboxPalettes(mixed);
    expect(palettes["-101"]?.accent).toBeTruthy();
  });

  it("persists state in localStorage and handles corrupted JSON safely", () => {
    const state = {
      enabled: true,
      mode: "replace" as const,
      activePresets: ["mixed" as const],
      customItems: [],
      nextId: -1005,
    };
    saveSandboxState(state);
    expect(loadSandboxState()).toEqual(state);
    expect(getActiveSandboxReleases(state)).toHaveLength(8);

    window.localStorage.setItem(SANDBOX_STORAGE_KEY, "{not-valid-json");
    expect(loadSandboxState().enabled).toBe(false);
  });

  it("creates custom releases across media with appropriate tracks and pressing overrides", () => {
    const cdJewel = createCustomSandboxRelease(
      {
        medium: "cd_jewel",
        discCount: 1,
        finish: "splatter",
        baseColor: "#c97a2c",
        secondaryColor: "#151619",
        title: "Jewel Mock",
        artist: "Tester",
        year: 2025,
        coverStyle: "sage_wave",
      },
      -1001,
    );
    expect(cdJewel.pressing_override).toBeNull();
    expect(cdJewel.tracklist.map((t) => t.position)).toEqual(["1", "2", "3", "4", "5", "6"]);

    const cdDigipak = createCustomSandboxRelease(
      {
        medium: "cd_digipak",
        discCount: 2,
        finish: "black",
        baseColor: "#151619",
        secondaryColor: "#151619",
        title: "Digipak 2xCD",
        artist: "Tester",
        year: 2025,
        coverStyle: "cobalt_arc",
      },
      -1002,
    );
    expect(cdDigipak.formats[0].descriptions).toContain("Digipak");
    expect(cdDigipak.tracklist[0].position).toBe("1-1");
    expect(cdDigipak.tracklist[3].position).toBe("2-1");

    const cassette = createCustomSandboxRelease(
      {
        medium: "cassette",
        discCount: 1,
        finish: "black",
        baseColor: "#151619",
        secondaryColor: "#151619",
        title: "Tape Mock",
        artist: "Tester",
        year: 2025,
        coverStyle: "ochre_stripe",
      },
      -1003,
    );
    expect(cassette.tracklist[0].position).toBe("A1");
    expect(cassette.tracklist[3].position).toBe("B1");

    const digital = createCustomSandboxRelease(
      {
        medium: "digital",
        discCount: 1,
        finish: "black",
        baseColor: "#151619",
        secondaryColor: "#151619",
        title: "FLAC Mock",
        artist: "Tester",
        year: 2025,
        coverStyle: "ivory_mono",
      },
      -1004,
    );
    expect(digital.formats[0].name).toBe("File");
    expect(digital.tracklist[0].position).toBe("1");

    const vinyl7 = createCustomSandboxRelease(
      {
        medium: "vinyl_7",
        discCount: 1,
        finish: "solid",
        baseColor: "#8f242c",
        secondaryColor: "#8f242c",
        title: "Seven Inch",
        artist: "Tester",
        year: 2025,
        coverStyle: "crimson_grid",
      },
      -1005,
    );
    expect(vinyl7.formats[0].descriptions).toContain('7"');
    expect(vinyl7.tracklist.map((t) => t.position)).toEqual(["A1", "B1"]);

    const vinyl12 = createCustomSandboxRelease(
      {
        medium: "vinyl_12",
        discCount: 1,
        finish: "splatter",
        baseColor: "#c97a2c",
        secondaryColor: "#151619",
        title: "Splatter 12",
        artist: "Tester",
        year: 2025,
        coverStyle: "amber_sun",
        editionNumber: "007",
        editionTotal: 250,
      },
      -1006,
    );
    expect(vinyl12.pressing_override?.discs[0].finish).toBe("splatter");
    expect(vinyl12.edition?.edition_number).toBe("007");
    expect(vinyl12.edition?.edition_total).toBe(250);
  });

  it("clones real albums cleanly across formats while preserving artwork and previews", () => {
    const asCd = cloneReleaseToSandbox(REAL_RELEASE_DETAIL, "cd_jewel", -1010);
    expect(asCd.release_id).toBe(-1010);
    expect(asCd.cover_image).toBe(REAL_RELEASE_DETAIL.cover_image);
    expect(asCd.pressing_override).toBeNull();
    expect(asCd.tracklist.map((t) => t.position)).toEqual(["1", "2", "3", "4"]);
    expect(asCd.tracklist[0].preview_url).toBe("https://audio.example/alpha.m4a");

    const asDigital = cloneReleaseToSandbox(REAL_RELEASE_DETAIL, "digital", -1011, "Custom Lossless");
    expect(asDigital.title).toBe("Custom Lossless");
    expect(asDigital.pressing_override).toBeNull();
    expect(asDigital.tracklist.map((t) => t.position)).toEqual(["1", "2", "3", "4"]);

    const as2xCd = cloneReleaseToSandbox(REAL_RELEASE_DETAIL, "cd_2x", -1012);
    expect(as2xCd.tracklist.map((t) => t.position)).toEqual(["1-1", "1-2", "2-1", "2-2"]);
    expect(as2xCd.pressing_override).toBeNull();

    const asCassette = cloneReleaseToSandbox(REAL_RELEASE_DETAIL, "cassette", -1013);
    expect(asCassette.tracklist.map((t) => t.position)).toEqual(["A1", "A2", "B1", "B2"]);
    expect(asCassette.pressing_override).toBeNull();
  });

  it("detects ?dev=1 and hash query ?dev=true flags", () => {
    expect(hasDevUrlFlag()).toBe(false);
    window.history.replaceState({}, "", "/?dev=1#/");
    expect(hasDevUrlFlag()).toBe(true);
    window.history.replaceState({}, "", "/#/?dev=true");
    expect(hasDevUrlFlag()).toBe(true);
  });
});

describe("sandbox UI integration", () => {
  it("opens sandbox ReleaseDetailPage without calling getRelease or showing mutating controls", async () => {
    const getReleaseSpy = vi.spyOn(api, "getRelease");
    const getPaletteSpy = vi.spyOn(api, "getCoverPalette");
    const onRemoveSandboxItem = vi.fn();
    const mockItem = buildPresetReleases("mixed")[0];

    render(
      <ReleaseDetailPage
        releaseId={mockItem.release_id}
        initialSummary={mockItem}
        backLabel="Collection"
        folders={BASE_FACETS.folders}
        fields={BASE_FACETS.fields}
        retailers={BASE_FACETS.retailers}
        fxRates={BASE_SETTINGS.fx_rates}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        sandboxDetail={mockItem}
        onRemoveSandboxItem={onRemoveSandboxItem}
      />,
    );

    expect(await screen.findByTestId("sandbox-detail-badge")).toBeInTheDocument();
    expect(getReleaseSpy).not.toHaveBeenCalled();
    expect(getPaletteSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /manage & ledger/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /change cover/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /edit franchise/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /edit ledger/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /remove mock/i }));
    expect(onRemoveSandboxItem).toHaveBeenCalledWith(mockItem.release_id);
  });

  it("toggling Developer Sandbox in Settings does NOT dirty backend save bar", async () => {
    vi.spyOn(api, "getShowcaseStatus").mockResolvedValue({
      enabled: false,
      bundle_synced: false,
      record_count: 0,
      cover_count: 0,
      last_exported_at: null,
      last_error: null,
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      total_releases: 0,
      matched_releases: 0,
      partial_releases: 0,
      unmatched_releases: 0,
      unchecked_releases: 0,
      total_tracks: 0,
      matched_tracks: 0,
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
    const onToggleSandbox = vi.fn();
    const onOpenSandboxDrawer = vi.fn();

    const { rerender } = render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        sandboxEnabled={false}
        sandboxCount={0}
        onToggleSandbox={onToggleSandbox}
        onOpenSandboxDrawer={onOpenSandboxDrawer}
      />,
    );

    const checkbox = screen.getByLabelText("Enable Developer Sandbox Mode");
    await userEvent.click(checkbox);
    expect(onToggleSandbox).toHaveBeenCalledWith(true);
    expect(screen.queryByTestId("settings-sticky-save-bar")).not.toBeInTheDocument();

    rerender(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        sandboxEnabled
        sandboxCount={8}
        onToggleSandbox={onToggleSandbox}
        onOpenSandboxDrawer={onOpenSandboxDrawer}
      />,
    );
    expect(screen.getByText("8 active")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /open sandbox drawer/i }));
    expect(onOpenSandboxDrawer).toHaveBeenCalled();
    expect(screen.queryByTestId("settings-sticky-save-bar")).not.toBeInTheDocument();
  });

  it("auto-activates on /#/?dev=1, toggles presets, switches append/replace, clones real, resets and exits", async () => {
    mockAppApis();
    const getReleaseSpy = vi.spyOn(api, "getRelease").mockResolvedValue(REAL_RELEASE_DETAIL);
    window.history.replaceState({}, "", "/#/?dev=1");

    render(<App />);

    expect(await screen.findByTestId("sandbox-top-banner")).toBeInTheDocument();
    const drawer = await screen.findByTestId("sandbox-drawer");

    // Toggle Mixed Media Pack on
    await userEvent.click(within(drawer).getByRole("button", { name: /mixed media pack/i }));
    expect(within(drawer).getByText("8 active")).toBeInTheDocument();

    // Switch to Sandbox only mode
    await userEvent.click(within(drawer).getByRole("button", { name: /sandbox only/i }));
    expect(screen.getByTestId("sandbox-top-banner")).toHaveTextContent(/sandbox only/i);

    // Clone Real tab (read-only api.getRelease)
    await userEvent.click(within(drawer).getByRole("tab", { name: /clone real/i }));
    await userEvent.click(within(drawer).getByRole("button", { name: /real pressing lp/i }));
    await userEvent.click(within(drawer).getByRole("button", { name: /cd digipak/i }));
    await userEvent.click(within(drawer).getByRole("button", { name: /clone to shelf/i }));

    await waitFor(() => expect(getReleaseSpy).toHaveBeenCalledWith(5001));
    await waitFor(() => expect(within(drawer).getByText("9 active")).toBeInTheDocument());

    // Reset clears mock items and reverts to Append mode
    await userEvent.click(within(drawer).getByRole("button", { name: /^reset$/i }));
    expect(within(drawer).getByText("0 active")).toBeInTheDocument();
    expect(screen.getByTestId("sandbox-top-banner")).toHaveTextContent(/appended to shelf/i);

    // Exit closes drawer and removes banner
    await userEvent.click(within(screen.getByTestId("sandbox-top-banner")).getByRole("button", { name: /exit/i }));
    expect(screen.queryByTestId("sandbox-top-banner")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sandbox-drawer")).not.toBeInTheDocument();
  });
});
