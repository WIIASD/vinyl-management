import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api, ApiError } from "../lib/api";
import {
  buildPresetReleases,
  cloneReleaseToSandbox,
  cloneReleaseToSandboxFormats,
  createCustomSandboxRelease,
  extractSandboxPalettes,
  getActiveSandboxReleases,
  hasDevUrlFlag,
  importDiscogsReleaseToSandbox,
  loadSandboxState,
  mergeSandboxFacets,
  parseDiscogsRefHint,
  patchSandboxRelease,
  SANDBOX_STORAGE_KEY,
  saveSandboxState,
  type SandboxState,
} from "../lib/sandbox";
import { TracklistView } from "../components/TracklistView";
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

const FOUR_LP_BOX_DETAIL: ReleaseDetail = {
  ...REAL_RELEASE_DETAIL,
  instance_id: 9002,
  release_id: 5002,
  title: "Four-Disc Symphony Box",
  formats: [
    { name: "Vinyl", qty: "4", text: "Colored", descriptions: ["LP", "Box Set"] },
  ],
  pressing_override: null,
  track_titles: ["A-1", "B-1", "C-1", "D-1", "E-1", "F-1", "G-1", "H-1"],
  tracklist: [
    { position: "A1", title: "A-1", duration: "3:00", type: "track", preview_url: "https://audio.example/a1.m4a" },
    { position: "B1", title: "B-1", duration: "3:10", type: "track" },
    { position: "C1", title: "C-1", duration: "3:20", type: "track" },
    { position: "D1", title: "D-1", duration: "3:30", type: "track" },
    { position: "E1", title: "E-1", duration: "3:40", type: "track" },
    { position: "F1", title: "F-1", duration: "3:50", type: "track" },
    { position: "G1", title: "G-1", duration: "4:00", type: "track" },
    { position: "H1", title: "H-1", duration: "4:10", type: "track" },
  ],
};

const DISCOGS_IMPORT_DETAIL: ReleaseDetail = {
  ...REAL_RELEASE_DETAIL,
  instance_id: 13803602,
  release_id: 13803602,
  folder_id: 0,
  date_added: null,
  rating: 0,
  title: "Celeste Piano Collections",
  artists: ["Lena Raine"],
  year: 2019,
  formats: [{ name: "CD", qty: "2", text: "Digipak", descriptions: ["Album", "Digipak"] }],
  cover_image: "https://i.discogs.com/celeste.jpg",
  thumb: "https://i.discogs.com/celeste-thumb.jpg",
  cover_source: "discogs",
  discogs_cover_image: "https://i.discogs.com/celeste.jpg",
  lowest_price: 29.5,
  purchase: null,
  pressing_override: null,
  track_titles: ["First Steps", "Resurrections"],
  tracklist: [
    { position: "1-1", title: "First Steps", duration: "3:12", type: "track" },
    { position: "2-1", title: "Resurrections", duration: "4:20", type: "track" },
  ],
  price_history: [],
  receipts: [],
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
    expect(mergedFacets.formats).toContain("Limited Edition");
    expect(mergedFacets.formats).not.toContain("CD");
    expect(mergedFacets.formats).not.toContain("Cassette");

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

  it("mirrors source disc count, supports overrides, and batch-clones multiple formats", () => {
    const as4CdJewel = cloneReleaseToSandbox(FOUR_LP_BOX_DETAIL, "cd_jewel", -1020);
    expect(as4CdJewel.formats[0].qty).toBe("4");
    expect(as4CdJewel.formats[0].descriptions).toContain("Box Set");

    const as1CdFromBox = cloneReleaseToSandbox(FOUR_LP_BOX_DETAIL, "cd_jewel", -1022, undefined, 1);
    expect(as1CdFromBox.formats[0].qty).toBe("1");
    expect(as1CdFromBox.formats[0].descriptions).not.toContain("Box Set");

    const as2CdFromBox = cloneReleaseToSandbox(FOUR_LP_BOX_DETAIL, "cd_jewel", -1023, undefined, 2);
    expect(as2CdFromBox.formats[0].qty).toBe("2");
    expect(as2CdFromBox.formats[0].descriptions).toContain("Box Set");
    expect(as4CdJewel.sandbox_label).toBe("4×CD Jewel");
    expect(as4CdJewel.tracklist.map((t) => t.position)).toEqual([
      "1-1",
      "1-2",
      "2-1",
      "2-2",
      "3-1",
      "3-2",
      "4-1",
      "4-2",
    ]);
    expect(as4CdJewel.tracklist[0].preview_url).toBe("https://audio.example/a1.m4a");

    const asOverride3Cd = cloneReleaseToSandbox(
      REAL_RELEASE_DETAIL,
      "cd_jewel",
      -1021,
      undefined,
      3,
    );
    expect(asOverride3Cd.formats[0].qty).toBe("3");
    expect(asOverride3Cd.tracklist.map((t) => t.position)).toEqual(["1-1", "1-2", "2-1", "3-1"]);

    const batch = cloneReleaseToSandboxFormats(
      FOUR_LP_BOX_DETAIL,
      ["cd_jewel", "cd_digipak", "cassette"],
      -1030,
      "My Box",
    );
    expect(batch).toHaveLength(3);
    expect(batch.map((r) => r.release_id)).toEqual([-1030, -1031, -1032]);
    expect(batch.map((r) => r.title)).toEqual([
      "My Box (4×CD Jewel)",
      "My Box (4×CD Digipak)",
      "My Box (4×Cassette)",
    ]);
    expect(batch[2].tracklist.map((t) => t.position)).toEqual([
      "A1",
      "B1",
      "C1",
      "D1",
      "E1",
      "F1",
      "G1",
      "H1",
    ]);
  });

  it("parses Discogs references strictly and imports releases with negative IDs", () => {
    expect(
      parseDiscogsRefHint("https://www.discogs.com/release/13803602-Lena-Raine-Celeste?foo=1"),
    ).toEqual({ kind: "release", id: 13803602 });
    expect(parseDiscogsRefHint("https://www.discogs.com/zh/release/13803602")).toEqual({
      kind: "release",
      id: 13803602,
    });
    expect(parseDiscogsRefHint("https://www.discogs.com/sell/release/13803602")).toEqual({
      kind: "release",
      id: 13803602,
    });
    expect(parseDiscogsRefHint("https://www.discogs.com/master/42-Album")).toEqual({
      kind: "master",
      id: 42,
    });
    expect(parseDiscogsRefHint("13803602")).toEqual({ kind: "release", id: 13803602 });
    expect(parseDiscogsRefHint("[r13803602]")).toEqual({ kind: "release", id: 13803602 });
    expect(parseDiscogsRefHint("[m42]")).toEqual({ kind: "master", id: 42 });
    expect(parseDiscogsRefHint("https://evil.example/release/123")).toBeNull();
    expect(parseDiscogsRefHint("0")).toBeNull();

    const imported = importDiscogsReleaseToSandbox(DISCOGS_IMPORT_DETAIL, -1040);
    expect(imported.release_id).toBe(-1040);
    expect(imported.instance_id).toBe(-1040);
    expect(imported.sandbox_source).toBe("discogs");
    expect(imported.sandbox_label).toBe("Discogs #13803602");
    expect(imported.formats[0].qty).toBe("2");
    expect(imported.purchase?.price_usd).toBe(29.5);
    expect(imported.purchase?.no_receipt).toBe(true);
    expect(imported.purchase?.retailer).toBe("Discogs Sandbox");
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

    // Switch to Hide my collection mode
    await userEvent.click(within(drawer).getByRole("button", { name: /hide my collection/i }));
    expect(screen.getByTestId("sandbox-top-banner")).toHaveTextContent(/sandbox only/i);

    // Clone Real tab (read-only api.getRelease; multi-select formats adds in one call)
    await userEvent.click(within(drawer).getByRole("tab", { name: /clone real/i }));
    await userEvent.click(within(drawer).getByRole("button", { name: /real pressing lp/i }));
    await userEvent.click(within(drawer).getByRole("button", { name: /cd digipak/i }));
    await userEvent.click(within(drawer).getByRole("button", { name: /^cassette$/i }));
    await userEvent.click(within(drawer).getByRole("button", { name: /clone 3 formats to shelf/i }));

    await waitFor(() => expect(getReleaseSpy).toHaveBeenCalledTimes(1));
    expect(getReleaseSpy).toHaveBeenCalledWith(5001);
    await waitFor(() => expect(within(drawer).getByText("11 active")).toBeInTheDocument());

    // Switch back to Show with mine mode
    await userEvent.click(within(drawer).getByRole("button", { name: /show with mine/i }));
    expect(screen.getByTestId("sandbox-top-banner")).toHaveTextContent(/appended to shelf/i);

    // Reset clears mock items and reverts to Show with mine mode
    await userEvent.click(within(drawer).getByRole("button", { name: /^reset$/i }));
    expect(within(drawer).getByText("0 active")).toBeInTheDocument();
    expect(screen.getByTestId("sandbox-top-banner")).toHaveTextContent(/appended to shelf/i);

    // Exit closes drawer and removes banner
    await userEvent.click(within(screen.getByTestId("sandbox-top-banner")).getByRole("button", { name: /exit/i }));
    expect(screen.queryByTestId("sandbox-top-banner")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sandbox-drawer")).not.toBeInTheDocument();
  });

  it("imports a Discogs URL read-only in drawer and renders cloned 4LP->4xCD switcher", async () => {
    mockAppApis();
    vi.spyOn(api, "getCollection").mockResolvedValue({
      items: [FOUR_LP_BOX_DETAIL],
      facets: BASE_FACETS,
      total: 1,
      price_floor_usd: 2,
    });
    const lookupSpy = vi
      .spyOn(api, "lookupSandboxDiscogs")
      .mockResolvedValue(DISCOGS_IMPORT_DETAIL);
    const getReleaseSpy = vi.spyOn(api, "getRelease").mockResolvedValue(FOUR_LP_BOX_DETAIL);

    window.history.replaceState({}, "", "/#/?dev=1");
    render(<App />);

    const drawer = await screen.findByTestId("sandbox-drawer");
    await userEvent.click(within(drawer).getByRole("tab", { name: /discogs url/i }));

    // Client-side rejection triggers zero API calls
    const refInput = within(drawer).getByLabelText("Discogs URL or Release ID");
    await userEvent.type(refInput, "https://evil.example/release/123");
    await userEvent.click(within(drawer).getByRole("button", { name: /import to shelf/i }));
    expect(lookupSpy).not.toHaveBeenCalled();
    expect(within(drawer).getByRole("alert")).toBeInTheDocument();

    // Valid Discogs URL imports into sandbox and opens without calling getRelease
    await userEvent.clear(refInput);
    await userEvent.type(refInput, "https://www.discogs.com/release/13803602-Lena-Raine-Celeste");
    await userEvent.click(within(drawer).getByRole("button", { name: /import to shelf/i }));
    await waitFor(() =>
      expect(lookupSpy).toHaveBeenCalledWith(
        "https://www.discogs.com/release/13803602-Lena-Raine-Celeste",
      ),
    );
    const confirmation = await within(drawer).findByTestId("discogs-import-confirmation");
    expect(confirmation).toHaveTextContent("Celeste Piano Collections");
    await userEvent.click(within(confirmation).getByRole("button", { name: /open/i }));
    expect(await screen.findByTestId("sandbox-detail-badge")).toBeInTheDocument();
    expect(getReleaseSpy).not.toHaveBeenCalled();
  });

  it("renders CD 1 | CD 2 | CD 3 | CD 4 | All switcher for a cloned 4LP->4xCD release", async () => {
    const cloned4Cd = cloneReleaseToSandbox(FOUR_LP_BOX_DETAIL, "cd_jewel", -1099);
    render(
      <ReleaseDetailPage
        releaseId={cloned4Cd.release_id}
        initialSummary={cloned4Cd}
        backLabel="Collection"
        folders={BASE_FACETS.folders}
        fields={BASE_FACETS.fields}
        retailers={BASE_FACETS.retailers}
        fxRates={BASE_SETTINGS.fx_rates}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        sandboxDetail={cloned4Cd}
        onRemoveSandboxItem={vi.fn()}
      />,
    );
    expect(await screen.findByRole("button", { name: "CD 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "CD 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "CD 3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "CD 4" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Highlight CD 1:/i })).toBeInTheDocument();
  });

  it("hides individual preset items via hiddenPresetIds and keeps the pack until all are removed", () => {
    const cdPack = buildPresetReleases("cd_only");
    const firstId = cdPack[0].release_id;
    const partial = getActiveSandboxReleases({
      enabled: true,
      mode: "append",
      activePresets: ["cd_only"],
      hiddenPresetIds: [firstId],
      customItems: [],
      nextId: -1001,
    });
    expect(partial).toHaveLength(cdPack.length - 1);
    expect(partial.some((r) => r.release_id === firstId)).toBe(false);
  });

  it("shows empty sandbox shelf and hides live portfolio/DNA stats in replace mode", async () => {
    mockAppApis();
    saveSandboxState({
      enabled: true,
      mode: "replace",
      activePresets: [],
      customItems: [],
      nextId: -1001,
    });
    const user = userEvent.setup();
    render(<App />);

    const emptyShelf = await screen.findByTestId("sandbox-empty-shelf");
    expect(emptyShelf).toHaveTextContent(/sandbox shelf is empty/i);
    expect(screen.queryByTestId("first-run-onboarding")).not.toBeInTheDocument();

    await user.click(within(emptyShelf).getByRole("button", { name: /open sandbox drawer/i }));
    const drawer = await screen.findByTestId("sandbox-drawer");
    await user.click(within(drawer).getByRole("button", { name: /cd-only pack/i }));
    await user.click(within(drawer).getByRole("button", { name: /close sandbox drawer/i }));

    await user.click(screen.getByRole("button", { name: /^portfolio$/i }));
    expect(await screen.findByTestId("sandbox-portfolio-hidden")).toBeInTheDocument();
    expect(screen.queryByText(/Portfolio Value \(Fallback\)/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /collector dna/i }));
    // The CD-only pack is profiled as CDs, while live rarity and style stats stay hidden.
    expect(await screen.findByText("Format & Edition Breakdowns")).toBeInTheDocument();
    expect(screen.queryByTestId("dna-vinyl-only-empty")).not.toBeInTheDocument();
    expect(screen.queryByText(/Rarity & Demand Insights/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Top Styles/i)).not.toBeInTheDocument();
  });

  it("removes only one preset item, resets hash from real release, and activates via hashchange", async () => {
    mockAppApis();
    window.history.replaceState({}, "", "/#/release/5001");
    const user = userEvent.setup();
    render(<App />);

    // In-app hashchange to #/?dev=1 activates sandbox mode and opens drawer when empty
    window.history.replaceState({}, "", "/#/?dev=1");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    const drawer = await screen.findByTestId("sandbox-drawer");
    await user.click(within(drawer).getByRole("button", { name: /cd-only pack/i }));
    expect(within(drawer).getByText("4 active")).toBeInTheDocument();

    // Opening a sandbox item clears stale #/release/5001 hash back to #/
    window.history.replaceState({}, "", "/#/release/5001");
    const activeItems = within(drawer).getAllByRole("button", { name: /open/i });
    await user.click(activeItems[0]);
    expect(await screen.findByTestId("sandbox-detail-badge")).toBeInTheDocument();
    expect(window.location.hash).toBe("#/");

    // Removing a preset item hides only that single item (3 remain in pack)
    await user.click(screen.getByRole("button", { name: /remove mock/i }));
    await waitFor(() => expect(screen.getByTestId("sandbox-top-banner")).toHaveTextContent("· 3"));
  });

  it("keeps prefixed track positions on one line and notes unmapped multi-disc tracklists", async () => {
    const { container } = render(
      <TracklistView
        mode="flat"
        tracklist={[{ position: "LP-A1", title: "Side A Opener", duration: "3:12", type: "track" }]}
      />,
    );
    const pos = screen.getByText("LP-A1");
    expect(pos).toHaveClass("whitespace-nowrap");
    expect(container.querySelector("li")?.className).toContain("minmax(28px,auto)");

    const unmapped2Cd: ReleaseDetail = {
      ...REAL_RELEASE_DETAIL,
      instance_id: -2001,
      release_id: -2001,
      title: "Unmapped Double CD",
      formats: [{ name: "CD", qty: "2", text: "Jewel Case", descriptions: ["Album"] }],
      pressing_override: null,
      track_titles: ["Track One", "Track Two"],
      tracklist: [
        { position: "1", title: "Track One", duration: "3:00", type: "track" },
        { position: "2", title: "Track Two", duration: "3:30", type: "track" },
      ],
    };
    const user = userEvent.setup();
    render(
      <ReleaseDetailPage
        releaseId={unmapped2Cd.release_id}
        initialSummary={unmapped2Cd}
        backLabel="Collection"
        folders={BASE_FACETS.folders}
        fields={BASE_FACETS.fields}
        retailers={BASE_FACETS.retailers}
        fxRates={BASE_SETTINGS.fx_rates}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        sandboxDetail={unmapped2Cd}
        onRemoveSandboxItem={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole("button", { name: /^Highlight CD 1:/i }));
    expect(
      (await screen.findAllByText(/Full tracklist · tracks aren't split by disc/i)).length,
    ).toBeGreaterThan(0);
  });
});

describe("sync button", () => {
  it("shows the progress of a sync that is already running when Sync is refused as busy", async () => {
    mockAppApis();
    const running: SyncStatus = {
      ...BASE_SYNC_STATUS,
      progress: {
        running: true,
        job_type: "full",
        phase: "prices",
        current: 12,
        total: 48,
        started_at: "2026-01-01T03:00:00Z",
        message: "Refreshing prices...",
      },
    };
    // The page loaded before the scheduler started its daily sync.
    vi.spyOn(api, "getSyncStatus")
      .mockResolvedValueOnce(BASE_SYNC_STATUS)
      .mockResolvedValue(running);
    vi.spyOn(api, "triggerSync").mockRejectedValue(
      new ApiError("A sync job is already running", 409),
    );
    const user = userEvent.setup();
    render(<App />);

    const [syncButton] = await screen.findAllByRole("button", { name: /^sync$/i });
    await user.click(syncButton);

    expect((await screen.findAllByText("25%")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/already running/i)).not.toBeInTheDocument();
  });

  it("reloads the collection when the sync that refused Sync has already finished", async () => {
    mockAppApis();
    const finished: SyncStatus = {
      ...BASE_SYNC_STATUS,
      last_run: {
        id: 7,
        job_type: "light",
        status: "success",
        started_at: "2026-01-01T03:00:00Z",
        finished_at: "2026-01-01T03:02:00Z",
        items_synced: 2,
        deep_fetched: 1,
        prices_refreshed: 0,
        wantlist_synced: 0,
        new_releases: 1,
        error_message: null,
      },
    };
    vi.spyOn(api, "getSyncStatus")
      .mockResolvedValueOnce(BASE_SYNC_STATUS)
      .mockResolvedValue(finished);
    vi.spyOn(api, "getCollection")
      .mockResolvedValueOnce({ items: [REAL_RELEASE_DETAIL], facets: BASE_FACETS, total: 1, price_floor_usd: 2 })
      .mockResolvedValue({
        items: [REAL_RELEASE_DETAIL, DISCOGS_IMPORT_DETAIL],
        facets: BASE_FACETS,
        total: 2,
        price_floor_usd: 2,
      });
    vi.spyOn(api, "triggerSync").mockRejectedValue(
      new ApiError("A sync job is already running", 409),
    );
    const user = userEvent.setup();
    render(<App />);

    const [syncButton] = await screen.findAllByRole("button", { name: /^sync$/i });
    expect(screen.queryByText("Celeste Piano Collections")).not.toBeInTheDocument();
    await user.click(syncButton);

    expect((await screen.findAllByText("Celeste Piano Collections")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/already running/i)).not.toBeInTheDocument();
  });
});

describe("sandbox Release Studio", () => {
  it("patches custom items and presetOverrides, persists in localStorage, and merges cleanly", () => {
    const presetItem = buildPresetReleases("mixed")[0]; // -101
    const customItem = createCustomSandboxRelease(
      {
        medium: "vinyl_12",
        discCount: 1,
        finish: "black",
        baseColor: "#151619",
        secondaryColor: "#2a2d33",
        title: "Custom Test LP",
        artist: "Tester",
        year: 2025,
        coverStyle: "amber_sun",
      },
      -1001,
    );
    let state: SandboxState = {
      enabled: true,
      mode: "append",
      activePresets: ["mixed"],
      customItems: [customItem],
      nextId: -1002,
    };

    state = patchSandboxRelease(state, presetItem.release_id, {
      back_cover_image: "https://img.example/back-preset.jpg",
      back_cover_automatic: false,
    });
    state = patchSandboxRelease(state, customItem.release_id, {
      cover_image: "https://img.example/custom-front.jpg",
      thumb: "https://img.example/custom-front.jpg",
      cover_source: "custom_url",
    });
    saveSandboxState(state);

    const reloaded = loadSandboxState();
    expect(reloaded.presetOverrides?.[String(presetItem.release_id)]?.back_cover_image).toBe(
      "https://img.example/back-preset.jpg",
    );
    const active = getActiveSandboxReleases(reloaded);
    expect(active.find((r) => r.release_id === presetItem.release_id)?.back_cover_image).toBe(
      "https://img.example/back-preset.jpg",
    );
    expect(active.find((r) => r.release_id === customItem.release_id)?.cover_image).toBe(
      "https://img.example/custom-front.jpg",
    );
  });

  it("opens Release Studio on sandbox vinyl with zero /api calls, edits/persists/resets pressing & covers & local label art", async () => {
    mockAppApis();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const user = userEvent.setup();
    saveSandboxState({
      enabled: true,
      mode: "replace",
      activePresets: ["mixed"],
      customItems: [],
      nextId: -1001,
    });

    const { unmount } = render(<App />);
    const card = await screen.findByText("Amber Signal Sessions");
    fetchSpy.mockClear();

    await user.click(card);
    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    expect(studioBtn).toBeEnabled();
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(within(drawer).getByTestId("studio-sandbox-pill")).toHaveTextContent(
      /Sandbox · Local Only/i,
    );
    expect(within(drawer).queryByTestId("studio-open-queue-btn")).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("studio-ai-scan-button")).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("media-art-slots-manager")).not.toBeInTheDocument();
    expect(within(drawer).getByTestId("sandbox-local-media-art")).toBeInTheDocument();

    // Edit pressing finish and save to localStorage (presetOverrides)
    const discSubTabs = within(drawer).getByTestId("discs-sub-tabs");
    await user.click(within(discSubTabs).getByRole("tab", { name: /Discs & Finish/i }));
    const finishSelect = within(drawer).getByLabelText("LP 1 finish");
    await user.selectOptions(finishSelect, "swirl");
    await user.click(within(drawer).getByRole("button", { name: /save pressing override/i }));
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.pressing_override?.discs[0]?.finish).toBe(
        "swirl",
      ),
    );

    // Add local label photo and toggle Drawn Art <-> Custom Photos
    await user.click(within(discSubTabs).getByRole("tab", { name: "Labels & Photos" }));
    const artInput = within(drawer).getByLabelText("Local artwork URL for LP 1 · Side A");
    await user.type(artInput, "https://img.example/label-a.png");
    await user.click(
      within(within(drawer).getByTestId("sandbox-local-media-art")).getByRole("button", {
        name: /apply url/i,
      }),
    );
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.media_art?.labels).toEqual([
        "https://img.example/label-a.png",
      ]),
    );
    const displayCard = await within(drawer).findByTestId("studio-art-display-card");
    await user.click(within(displayCard).getByRole("button", { name: "Drawn Art" }));
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.media_art_hidden).toBe(true),
    );
    await user.click(within(displayCard).getByRole("button", { name: "Custom Photos" }));
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.media_art_hidden).toBe(false),
    );

    // Edit Front / Back / Gatefold cover URLs
    const tablist = within(drawer).getByRole("tablist", { name: "Release Studio sections" });
    await user.click(within(tablist).getByRole("tab", { name: "Sleeve" }));
    const subTabs = within(drawer).getByTestId("sleeve-sub-tabs");
    await user.type(
      within(drawer).getByLabelText("Paste Image URL"),
      "https://img.example/front-vinyl.jpg",
    );
    await user.click(within(drawer).getByRole("button", { name: /apply url/i }));
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.cover_image).toBe(
        "https://img.example/front-vinyl.jpg",
      ),
    );
    await user.click(within(subTabs).getByRole("tab", { name: "Back Cover" }));
    await user.type(
      within(drawer).getByLabelText("Paste Image URL"),
      "https://img.example/back-vinyl.jpg",
    );
    await user.click(within(drawer).getByRole("button", { name: /apply url/i }));
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.back_cover_image).toBe(
        "https://img.example/back-vinyl.jpg",
      ),
    );
    await user.click(within(subTabs).getByRole("tab", { name: "Gatefold" }));
    await user.type(
      within(drawer).getByLabelText("Paste Image URL"),
      "https://img.example/gatefold-vinyl.jpg",
    );
    await user.click(within(drawer).getByRole("button", { name: /apply url/i }));
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.gatefold_image).toBe(
        "https://img.example/gatefold-vinyl.jpg",
      ),
    );

    // Track Previews shows local summary with zero preview API calls
    await user.click(within(tablist).getByRole("tab", { name: "Track Previews" }));
    const previewSummary = await within(drawer).findByTestId("sandbox-previews-summary");
    expect(previewSummary).toHaveTextContent("0 / 6 tracks carry playable preview URLs");

    // Re-mount App to confirm persistence across reload, then reset pressing override
    unmount();
    render(<App />);
    await user.click(await screen.findByText("Amber Signal Sessions"));
    await user.click(await screen.findByTestId("open-pressing-studio-button"));
    const reloadedDrawer = await screen.findByTestId("pressing-studio-drawer");
    const reloadedSubTabs = within(reloadedDrawer).getByTestId("discs-sub-tabs");
    await user.click(within(reloadedSubTabs).getByRole("tab", { name: /Discs & Finish/i }));
    expect(within(reloadedDrawer).getByLabelText("LP 1 finish")).toHaveValue("swirl");
    await user.click(within(reloadedDrawer).getByRole("button", { name: /reset to default/i }));
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.pressing_override).toBeNull(),
    );

    // Clear mock label art
    await user.click(within(reloadedSubTabs).getByRole("tab", { name: "Labels & Photos" }));
    await user.click(
      within(within(reloadedDrawer).getByTestId("sandbox-local-media-art")).getByRole("button", {
        name: "Clear all",
      }),
    );
    await waitFor(() =>
      expect(loadSandboxState().presetOverrides?.["-101"]?.media_art).toBeNull(),
    );

    // Verify no /api/ call fired while opening/editing sandbox vinyl after initial collection load
    const apiUrls = fetchSpy.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/api/"));
    const postLoadStudioCalls = apiUrls.filter(
      (url) =>
        url.includes("/covers/") ||
        url.includes("/pressing") ||
        url.includes("/previews/") ||
        url.includes("/media-art") ||
        url.includes("/releases/-101"),
    );
    expect(postLoadStudioCalls).toEqual([]);
  });

  it("adapts Release Studio tabs cleanly for sandbox CD, Cassette, and Digital with zero /api calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const mixed = buildPresetReleases("mixed");
    const cdItem = mixed.find((r) => r.release_id === -104)!;
    const cassetteItem = mixed.find((r) => r.release_id === -107)!;
    const digitalItem = mixed.find((r) => r.release_id === -108)!;
    const user = userEvent.setup();

    // CD: Cover | Disc Art | Track Previews + local disc photo
    const onUpdateCd = vi.fn();
    const { unmount: unmountCd } = render(
      <ReleaseDetailPage
        releaseId={cdItem.release_id}
        initialSummary={cdItem}
        backLabel="Collection"
        folders={BASE_FACETS.folders}
        fields={BASE_FACETS.fields}
        retailers={BASE_FACETS.retailers}
        fxRates={BASE_SETTINGS.fx_rates}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        sandboxDetail={cdItem}
        onUpdateSandboxItem={onUpdateCd}
      />,
    );
    await user.click(await screen.findByTestId("open-pressing-studio-button"));
    const cdDrawer = await screen.findByTestId("pressing-studio-drawer");
    const cdTablist = within(cdDrawer).getByRole("tablist", { name: "Release Studio sections" });
    expect(within(cdTablist).getByRole("tab", { name: "Disc Art" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(cdDrawer).getByTestId("sandbox-local-media-art")).toHaveTextContent(
      /Local Disc Artwork Preview/i,
    );
    await user.type(
      within(cdDrawer).getByLabelText("Local artwork URL for CD 1"),
      "https://img.example/cd-face.png",
    );
    await user.click(
      within(within(cdDrawer).getByTestId("sandbox-local-media-art")).getByRole("button", {
        name: /apply url/i,
      }),
    );
    expect(onUpdateCd).toHaveBeenCalledWith(cdItem.release_id, {
      media_art: { labels: [], discs: ["https://img.example/cd-face.png"], shells: [] },
      media_art_hidden: false,
    });
    unmountCd();

    // Cassette: Cover | Cassette Art | Track Previews + no Gatefold + local shell photo
    const onUpdateCassette = vi.fn();
    const { unmount: unmountCass } = render(
      <ReleaseDetailPage
        releaseId={cassetteItem.release_id}
        initialSummary={cassetteItem}
        backLabel="Collection"
        folders={BASE_FACETS.folders}
        fields={BASE_FACETS.fields}
        retailers={BASE_FACETS.retailers}
        fxRates={BASE_SETTINGS.fx_rates}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        sandboxDetail={cassetteItem}
        onUpdateSandboxItem={onUpdateCassette}
      />,
    );
    await user.click(await screen.findByTestId("open-pressing-studio-button"));
    const cassDrawer = await screen.findByTestId("pressing-studio-drawer");
    const cassTablist = within(cassDrawer).getByRole("tablist", { name: "Release Studio sections" });
    expect(within(cassTablist).getByRole("tab", { name: "Cover" })).toBeInTheDocument();
    expect(within(cassTablist).getByRole("tab", { name: "Cassette Art" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(cassTablist).getByRole("tab", { name: "Track Previews" })).toBeInTheDocument();
    await user.type(
      within(cassDrawer).getByLabelText("Local artwork URL for Shell A"),
      "https://img.example/shell-a.png",
    );
    await user.click(
      within(within(cassDrawer).getByTestId("sandbox-local-media-art")).getByRole("button", {
        name: /apply url/i,
      }),
    );
    expect(onUpdateCassette).toHaveBeenCalledWith(cassetteItem.release_id, {
      media_art: { labels: [], discs: [], shells: ["https://img.example/shell-a.png"] },
      media_art_hidden: false,
    });
    await user.click(within(cassTablist).getByRole("tab", { name: "Cover" }));
    const cassSubTabs = within(cassDrawer).getByTestId("sleeve-sub-tabs");
    expect(within(cassSubTabs).getByRole("tab", { name: "Back Cover" })).toBeInTheDocument();
    expect(within(cassSubTabs).queryByRole("tab", { name: "Gatefold" })).not.toBeInTheDocument();
    unmountCass();

    // Digital: opens directly to Cover, Cover | Track Previews only, no sub-tab bar
    render(
      <ReleaseDetailPage
        releaseId={digitalItem.release_id}
        initialSummary={digitalItem}
        backLabel="Collection"
        folders={BASE_FACETS.folders}
        fields={BASE_FACETS.fields}
        retailers={BASE_FACETS.retailers}
        fxRates={BASE_SETTINGS.fx_rates}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        sandboxDetail={digitalItem}
        onUpdateSandboxItem={vi.fn()}
      />,
    );
    await user.click(await screen.findByTestId("open-pressing-studio-button"));
    const digDrawer = await screen.findByTestId("pressing-studio-drawer");
    const digTablist = within(digDrawer).getByRole("tablist", { name: "Release Studio sections" });
    expect(within(digTablist).getAllByRole("tab")).toHaveLength(2);
    expect(within(digTablist).getByRole("tab", { name: "Cover" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(digTablist).getByRole("tab", { name: "Track Previews" })).toBeInTheDocument();
    expect(within(digDrawer).queryByTestId("sleeve-sub-tabs")).not.toBeInTheDocument();
    await user.click(within(digTablist).getByRole("tab", { name: "Track Previews" }));
    expect(within(digDrawer).getByTestId("sandbox-previews-summary")).toBeInTheDocument();

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("prunes presetOverrides when toggling a preset pack off and clears on Reset", async () => {
    mockAppApis();
    const user = userEvent.setup();
    saveSandboxState({
      enabled: true,
      mode: "replace",
      activePresets: ["mixed"],
      presetOverrides: {
        "-101": { back_cover_image: "https://img.example/back.jpg" },
      },
      customItems: [],
      nextId: -1001,
    });
    render(<App />);

    await user.click(
      within(await screen.findByTestId("sandbox-top-banner")).getByRole("button", {
        name: /sandbox drawer/i,
      }),
    );
    const drawer = await screen.findByTestId("sandbox-drawer");
    await user.click(within(drawer).getByRole("button", { name: /mixed media pack/i }));
    await waitFor(() => expect(loadSandboxState().presetOverrides).toBeUndefined());
  });
});
