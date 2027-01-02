import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { MediaAiQueuePanel } from "../components/MediaAiQueuePanel";
import { api, notifyTriageDismissalsChanged } from "../lib/api";
import type {
  AppSettings,
  MediaArtAIReviewResponse,
  MediaArtStatusResponse,
  PreviewStatusResponse,
  ReleaseDetail,
  SyncStatus,
} from "../types";

const BASE_SETTINGS: AppSettings = {
  archive_title: "Synthetic Archive",
  price_floor_usd: 2,
  fx_rates: { USD: 1 },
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
  media_art_enabled: true,
  media_art_ai_model: "google/gemini-3.5-flash-lite",
  media_art_ai_fallback: false,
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

function makeRelease(id: number, title: string, flagged = false): ReleaseDetail {
  return {
    instance_id: id,
    release_id: id,
    folder_id: 1,
    date_added: "2026-10-01T00:00:00Z",
    rating: 4,
    title,
    artists: [`Artist ${id}`],
    year: 2026,
    genres: ["Jazz"],
    styles: ["Ambient"],
    labels: [{ name: "Demo", catno: `DM-${id}` }],
    formats: [{ name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP"] }],
    cover_image: `https://example.invalid/${id}.jpg`,
    thumb: `https://example.invalid/${id}.jpg`,
    cover_source: "discogs",
    cover_audit: flagged
      ? {
          status: "flagged",
          issues: ["low_res"],
          discogs_width: 480,
          discogs_height: 480,
          aspect_ratio: 1,
          likely_vinyl_exclusive: false,
          vinyl_exclusive_reasons: [],
        }
      : {
          status: "ok",
          issues: [],
          discogs_width: 1000,
          discogs_height: 1000,
          aspect_ratio: 1,
          likely_vinyl_exclusive: false,
          vinyl_exclusive_reasons: [],
        },
    master_id: null,
    media_condition: null,
    sleeve_condition: null,
    notes_text: null,
    lowest_price: 30,
    num_for_sale: 2,
    price_updated_at: null,
    track_titles: ["Intro", "Outro"],
    purchase: null,
    valuation: {
      fallback_value: 30,
      value_source: "marketplace",
      traded_market_value: 30,
      last_known_price: 30,
      gain_usd: null,
      gain_pct: null,
    },
    tracklist: [
      { position: "A1", title: "Intro", duration: "3:00", type: "track" },
      { position: "B1", title: "Outro", duration: "3:30", type: "track" },
    ],
    identifiers: [],
    community: { have: 10, want: 5, rating: 4.5 },
    videos: [],
    details_fetched_at: "2026-10-01T00:00:00Z",
    synced_at: "2026-10-01T00:00:00Z",
    price_history: [],
    cover_palette: null,
    media_art: null,
    media_art_hidden: false,
  };
}

const REL_1 = makeRelease(1001, "Nocturne Echoes", true);
const REL_2 = makeRelease(1002, "Harbor Geometry", false);
const REL_3 = makeRelease(1003, "Quiet Almanac", false);

const READY_MEDIA_STATUS: MediaArtStatusResponse = {
  enabled: true,
  llm_configured: true,
  ai_fallback_enabled: false,
  ai_model: "google/gemini-3.5-flash-lite",
  available_models: [
    {
      id: "google/gemini-3.5-flash-lite",
      label: "Gemini 3.5 Flash-Lite",
      short_label: "3.5 Flash-Lite",
      tier: "recommended",
      hint: "Best accuracy",
    },
  ],
  total_releases: 3,
  with_art: 1,
  ai_scanned: 3,
  missing_or_incomplete: 2,
  ai_running: false,
  ai_current: 0,
  ai_total: 0,
  ai_updated: 0,
  ai_skipped: 0,
  ai_current_title: null,
  ai_model_used: null,
  ai_last_error: null,
  ai_message: "",
};

const AI_REVIEW: MediaArtAIReviewResponse = {
  total_ai_scanned: 3,
  found_art_count: 1,
  back_cover_only_count: 1,
  empty_count: 1,
  hidden_count: 0,
  items: [
    {
      release_id: 1001,
      title: "Nocturne Echoes",
      artists: ["Artist 1001"],
      cover_image: "https://example.invalid/1001.jpg",
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      updated_at: "2026-12-29T20:00:00+00:00",
      hidden: false,
      category: "found_art",
      expected_sides: 2,
      matched_sides: 2,
      back_cover_found: true,
      preview_urls: [
        "/api/covers/1001/media-art/side_1.jpg",
        "/api/covers/1001/media-art/side_2.jpg",
      ],
      back_cover_url: "/api/covers/1001/back.jpg",
    },
    {
      release_id: 1002,
      title: "Harbor Geometry",
      artists: ["Artist 1002"],
      cover_image: "https://example.invalid/1002.jpg",
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      updated_at: "2026-12-29T19:00:00+00:00",
      hidden: false,
      category: "back_cover_only",
      expected_sides: 2,
      matched_sides: 0,
      back_cover_found: true,
      preview_urls: [],
      back_cover_url: "/api/covers/1002/back.jpg",
    },
    {
      release_id: 1003,
      title: "Quiet Almanac",
      artists: ["Artist 1003"],
      cover_image: "https://example.invalid/1003.jpg",
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      updated_at: "2026-12-29T18:00:00+00:00",
      hidden: false,
      category: "empty",
      expected_sides: 2,
      matched_sides: 0,
      back_cover_found: false,
      preview_urls: [],
      back_cover_url: null,
    },
  ],
};

const PREVIEW_STATUS: PreviewStatusResponse = {
  total_releases: 3,
  matched_releases: 1,
  partial_releases: 1,
  unmatched_releases: 1,
  unchecked_releases: 0,
  total_tracks: 6,
  matched_tracks: 3,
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
  llm_configured: true,
  unmatched: [],
  releases: [
    {
      release_id: 1001,
      title: "Nocturne Echoes",
      artists: ["Artist 1001"],
      track_count: 2,
      matched_tracks: 2,
      status: "matched",
      itunes_collection_id: 11,
      itunes_collection_name: "Nocturne Echoes",
      storefront: "us",
      manual: false,
      has_youtube_videos: false,
      checked_at: "2026-10-01T00:00:00Z",
    },
    {
      release_id: 1002,
      title: "Harbor Geometry",
      artists: ["Artist 1002"],
      track_count: 2,
      matched_tracks: 1,
      status: "partial",
      itunes_collection_id: 12,
      itunes_collection_name: "Harbor Geometry",
      storefront: "us",
      manual: false,
      has_youtube_videos: false,
      checked_at: "2026-10-01T00:00:00Z",
    },
    {
      release_id: 1003,
      title: "Quiet Almanac",
      artists: ["Artist 1003"],
      track_count: 2,
      matched_tracks: 0,
      status: "unmatched",
      itunes_collection_id: null,
      itunes_collection_name: null,
      storefront: null,
      manual: false,
      has_youtube_videos: false,
      checked_at: "2026-10-01T00:00:00Z",
    },
  ],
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
    archive_title: "Synthetic Archive",
  });
  vi.spyOn(api, "getCollection").mockResolvedValue({
    items: [REL_1, REL_2, REL_3],
    facets: {
      genres: [],
      styles: [],
      retailers: [],
      formats: [],
      artists: [],
      series: [],
      folders: [{ folder_id: 1, name: "All", count: 3 }],
      fields: [],
    },
    total: 3,
    price_floor_usd: 2,
  });
  vi.spyOn(api, "getStats").mockResolvedValue({
    total_records: 3,
    records_with_purchase: 0,
    records_missing_purchase: 3,
    records_missing_purchase_date: 0,
    total_cost_usd: 0,
    fallback_value_usd: 90,
    realtime_listings_usd: 90,
    traded_cost_usd: 0,
    traded_market_usd: 0,
    traded_gain_usd: 0,
    traded_gain_pct: 0,
    discogs_min_usd: null,
    discogs_median_usd: null,
    discogs_max_usd: null,
    discogs_value_date: null,
    avg_cost_usd: 0,
    avg_value_usd: 30,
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
  vi.spyOn(api, "getTriageStatus").mockResolvedValue({ llm_configured: true, llm_model: "gemini" });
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
  vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_MEDIA_STATUS);
  vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue(AI_REVIEW);
  vi.spyOn(api, "getPreviewStatus").mockResolvedValue(PREVIEW_STATUS);
  vi.spyOn(api, "getRelease").mockImplementation(async (id) => {
    if (id === 1002) return REL_2;
    if (id === 1003) return REL_3;
    return REL_1;
  });
  vi.spyOn(api, "getCoverPalette").mockImplementation(async (id) => ({
    release_id: id,
    palette: null,
  }));
  vi.spyOn(api, "getMediaArtSlots").mockImplementation(async (id) => ({
    release_id: id,
    media_art: null,
    media_art_hidden: false,
    manual: false,
    slots: [],
  }));
  vi.spyOn(api, "getCoverCandidates").mockImplementation(async (id) => ({
    release_id: id,
    query_used: `Release ${id}`,
    audit: (id === 1001 ? REL_1 : REL_2).cover_audit!,
    current_source: "discogs",
    current_cover_url: `https://example.invalid/${id}.jpg`,
    discogs_cover_url: `https://example.invalid/${id}.jpg`,
    candidates: [],
  }));
  vi.spyOn(api, "getReleasePreviewTracks").mockImplementation(async (id) => ({
    release_id: id,
    meta: {
      release_id: id,
      status: "partial",
      provider: "itunes",
      itunes_collection_id: null,
      itunes_collection_name: null,
      storefront: "us",
      matched_tracks: 1,
      total_tracks: 2,
      manual: false,
      external_listen_url: null,
      external_listen_label: null,
      checked_at: "2026-10-01T00:00:00Z",
    },
    tracklist: REL_2.tracklist,
  }));
  vi.spyOn(api, "getPreviewAIAssistStatus").mockResolvedValue({
    running: false,
    release_id: null,
    release_title: null,
    phase: "idle",
    step_message: "",
    matched_before: 0,
    matched_now: 0,
    total_tracks: 0,
    itunes_calls: 0,
    max_itunes_calls: 28,
    llm_calls: 0,
    cost_usd: 0,
    discovered_albums: [],
    proposed_matches: [],
    logs: [],
    last_error: null,
    started_at: null,
    finished_at: null,
  });
}

describe("Settings → Media & AI Queue Panel & Predictable Top Nav", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, "", "/#/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.history.replaceState({}, "", "/#/");
  });

  it("keeps top nav clean (no header Studio button) and runs inline bulk scans and triage in Settings → Media & AI", async () => {
    mockAppApis();
    const previewSpy = vi.spyOn(api, "previewMediaArtAiAssist").mockImplementation(async (p) => ({
      model: p?.model || "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      estimated_cost_usd: p?.release_ids?.length ? 0.0016 : 0.0032,
      targets: p?.targets || ["media", "back_cover", "gatefold", "inner_sleeves"],
      scope: p?.scope === "all" || p?.scope === "rescan" ? "all" : "missing",
      matching_count: p?.release_ids?.length ? p.release_ids.length : p?.scope === "all" ? 3 : 2,
      skipped_manual: 1,
      skipped_already_scanned: 0,
      skipped_not_applicable: 0,
      skipped_hidden_media: 0,
      per_target_matching: { media: 2, back_cover: 2, gatefold: 1, inner_sleeves: 1 },
      coverage: {
        media: { eligible: 3, found: 1, missing: 2, manual: 0, checked_empty: 0 },
        back_cover: { eligible: 3, found: 2, missing: 1, manual: 0, checked_empty: 0 },
        gatefold: { eligible: 3, found: 0, missing: 3, manual: 0, checked_empty: 0 },
        inner_sleeves: { eligible: 3, found: 0, missing: 3, manual: 0, checked_empty: 0 },
      },
    }));
    const aiScanSpy = vi.spyOn(api, "startMediaArtAiAssist").mockResolvedValue({
      ...READY_MEDIA_STATUS,
      ai_running: true,
      ai_current: 0,
      ai_total: 2,
      ai_targets: ["back_cover", "gatefold"],
      ai_current_title: "Harbor Geometry",
    });
    const cancelAiSpy = vi.spyOn(api, "cancelMediaArtAiAssist").mockResolvedValue({
      ...READY_MEDIA_STATUS,
      ai_running: false,
      ai_message: "Cancelled",
    });
    const previewBackfillSpy = vi.spyOn(api, "triggerPreviewBackfill").mockResolvedValue({
      ...PREVIEW_STATUS,
      progress: {
        ...PREVIEW_STATUS.progress,
        running: true,
        processed: 0,
        total: 2,
        current_title: "Harbor Geometry",
      },
    });
    const hideSpy = vi.spyOn(api, "setMediaArtHidden").mockResolvedValue({
      release_id: 1001,
      media_art: null,
      media_art_hidden: true,
    });
    const user = userEvent.setup();

    render(<App />);

    // Predictable 5-item header nav — no extra Studio button
    const nav = await screen.findByRole("navigation", { name: "Primary" });
    expect(within(nav).getAllByRole("button")).toHaveLength(5);
    expect(screen.queryByTestId("header-studio-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("header-studio-btn-mobile")).not.toBeInTheDocument();

    await user.click(within(nav).getByRole("button", { name: "Settings" }));
    await user.click(await screen.findByRole("tab", { name: /media & ai/i }));

    // Compact Defaults section + inline queue panel (no modal shell, no embedded per-record editors)
    expect(await screen.findByTestId("settings-media-defaults-section")).toBeInTheDocument();
    const panel = await screen.findByTestId("media-ai-queue-panel");
    expect(within(panel).getByTestId("media-queue-model-pill")).toHaveTextContent("3.5 Flash-Lite");
    expect(screen.queryByTestId("release-preview-editor")).not.toBeInTheDocument();
    expect(screen.queryByTestId("studio-queue-modal")).not.toBeInTheDocument();

    // Default Needs Attention shows union (1001 flagged cover, 1002 partial+back-cover-only, 1003 unmatched+empty)
    expect(await within(panel).findByTestId("media-queue-row-1001")).toBeInTheDocument();
    expect(within(panel).getByTestId("media-queue-row-1002")).toBeInTheDocument();
    expect(within(panel).getByTestId("media-queue-row-1003")).toBeInTheDocument();

    // Default workbench collapses Advanced… controls and shows 1 primary Scan Missing Artwork CTA
    const advancedToggle = within(panel).getByTestId("bulk-ai-advanced-toggle");
    expect(advancedToggle).toHaveAttribute("aria-expanded", "false");
    expect(within(panel).queryByTestId("bulk-ai-advanced-panel")).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Back & Gatefold" })).not.toBeInTheDocument();
    expect(within(panel).queryByRole("group", { name: "Bulk scan scope" })).not.toBeInTheDocument();
    expect(
      await within(panel).findByRole("button", { name: /Scan Missing Artwork \(2\)/i }),
    ).toBeInTheDocument();

    // Expanding Advanced… reveals target checklist, scope toggle, and guard checkboxes
    await user.click(advancedToggle);
    expect(advancedToggle).toHaveAttribute("aria-expanded", "true");
    expect(within(panel).getByTestId("bulk-ai-advanced-panel")).toBeInTheDocument();
    expect(
      within(panel).getByLabelText("Keep manual picks & custom label crops"),
    ).toBeChecked();
    expect(
      within(panel).getByLabelText("Only vinyl tagged Gatefold / multi-LP"),
    ).not.toBeChecked();

    // Preset narrows targets to Back & Gatefold, shows live preflight, and runs without destructive confirm
    await user.click(within(panel).getByRole("button", { name: "Back & Gatefold" }));
    await waitFor(() =>
      expect(previewSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          targets: ["back_cover", "gatefold"],
          scope: "missing",
          preserve_manual: true,
        }),
      ),
    );
    await user.click(
      await within(panel).findByRole("button", { name: /Scan Missing Artwork \(2\)/i }),
    );
    await waitFor(() =>
      expect(aiScanSpy).toHaveBeenCalledWith({
        targets: ["back_cover", "gatefold"],
        scope: "missing",
        model: "google/gemini-3.5-flash-lite",
        preserve_manual: true,
        only_gatefold_tagged: false,
      }),
    );
    await user.click(await within(panel).findByRole("button", { name: "Cancel" }));
    expect(cancelAiSpy).toHaveBeenCalledTimes(1);

    // Re-scan Existing prompts confirmation dialog before firing
    await user.click(within(panel).getByRole("button", { name: "Re-scan Existing" }));
    await waitFor(() =>
      expect(within(panel).getByRole("button", { name: /Re-scan Artwork \(3\)/i })).toBeEnabled(),
    );
    await user.click(within(panel).getByRole("button", { name: /Re-scan Artwork \(3\)/i }));
    const rescanDialog = await screen.findByRole("dialog");
    expect(rescanDialog).toHaveTextContent("Re-scan Existing Media?");
    expect(rescanDialog).toHaveTextContent("Back Cover, Gatefold");
    expect(aiScanSpy).toHaveBeenCalledTimes(1);

    await user.click(within(rescanDialog).getByRole("button", { name: "Cancel" }));
    expect(aiScanSpy).toHaveBeenCalledTimes(1);

    await user.click(within(panel).getByRole("button", { name: /Re-scan Artwork \(3\)/i }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Re-scan Selected Types",
      }),
    );
    await waitFor(() => expect(aiScanSpy).toHaveBeenCalledTimes(2));
    expect(aiScanSpy).toHaveBeenLastCalledWith({
      targets: ["back_cover", "gatefold"],
      scope: "all",
      model: "google/gemini-3.5-flash-lite",
      preserve_manual: true,
      only_gatefold_tagged: false,
    });
    await user.click(within(panel).getByRole("button", { name: /Scan Missing Track Previews \(2\)/i }));
    await waitFor(() => expect(previewBackfillSpy).toHaveBeenCalledWith(false));

    // Bulk Cover Audit opens as modal above Settings and Escape closes it cleanly
    await user.click(within(panel).getByRole("button", { name: "Bulk Cover Audit" }));
    expect(await screen.findByRole("dialog", { name: "Bulk Cover Audit" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Bulk Cover Audit" })).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("media-ai-queue-panel")).toBeInTheDocument();

    // AI Photos filter: thumbnails, lightbox Escape, Use Drawn, Discogs link, no blind Re-scan button
    await user.click(within(panel).getByRole("button", { name: /^AI Photos/i }));
    const row1001 = await within(panel).findByTestId("ai-review-item-1001");
    expect(within(row1001).getByRole("link", { name: "Discogs" })).toHaveAttribute(
      "href",
      "https://www.discogs.com/release/1001",
    );
    expect(within(row1001).queryByRole("button", { name: "Re-scan" })).not.toBeInTheDocument();
    await user.click(within(row1001).getByRole("button", { name: "Preview Nocturne Echoes side 1" }));
    const lightbox = await screen.findByTestId("ai-review-lightbox");
    expect(within(lightbox).queryByRole("button", { name: "Re-scan" })).not.toBeInTheDocument();
    expect(within(lightbox).getByTestId("ai-review-lightbox-open-ai-btn")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("ai-review-lightbox")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("media-ai-queue-panel")).toBeInTheDocument();

    await user.click(within(row1001).getByRole("button", { name: "Use Drawn" }));
    await waitFor(() => expect(hideSpy).toHaveBeenCalledWith(1001, true));

    // Sub-filters
    await user.click(within(panel).getByRole("button", { name: /Sleeve Only \(1\)/i }));
    expect(within(panel).getByTestId("ai-review-item-1002")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: /Empty \(1\)/i }));
    expect(within(panel).getByTestId("ai-review-item-1003")).toBeInTheDocument();

    // Covers filter
    await user.click(within(panel).getByRole("button", { name: /^Covers/i }));
    expect(within(panel).getByTestId("media-cover-row-1001")).toBeInTheDocument();
    expect(within(panel).queryByTestId("media-cover-row-1002")).not.toBeInTheDocument();
  });

  it("launches PressingStudioDrawer on matching tab with queue stepper and returns to #/settings/media", async () => {
    mockAppApis();
    window.history.replaceState({}, "", "/#/settings/media");
    const user = userEvent.setup();
    render(<App />);

    const panel = await screen.findByTestId("media-ai-queue-panel");
    const filterGroup = within(panel).getByRole("group", { name: "Media and AI queue filter" });
    await user.click(within(filterGroup).getByRole("button", { name: /^Track Previews/i }));
    const previewRow = await within(panel).findByTestId("media-preview-row-1002");
    await user.click(within(previewRow).getByRole("button", { name: "Open in Studio →" }));

    // PressingStudioDrawer opens on Previews tab with queue [1002, 1003]
    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(within(drawer).getByRole("tab", { name: "Previews" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(drawer).getByTestId("studio-queue-stepper")).toHaveTextContent("1 / 2");

    // Step Next -> 1003
    await user.click(within(drawer).getByRole("button", { name: "Next queued record" }));
    await waitFor(() =>
      expect(
        within(screen.getByTestId("pressing-studio-drawer")).getByTestId("studio-queue-stepper"),
      ).toHaveTextContent("2 / 2"),
    );

    // Media & AI Queue → link returns directly to #/settings/media
    await user.click(within(screen.getByTestId("pressing-studio-drawer")).getByTestId("studio-open-queue-btn"));
    await waitFor(() => expect(window.location.hash).toBe("#/settings/media"));
    expect(await screen.findByTestId("media-ai-queue-panel")).toBeInTheDocument();

    // Opening via Open in Studio → and clicking Back to Settings also returns directly to #/settings/media
    const panelAgain = await screen.findByTestId("media-ai-queue-panel");
    await user.click(within(panelAgain).getByRole("button", { name: /^Covers/i }));
    await user.click(
      within(await within(panelAgain).findByTestId("media-cover-row-1001")).getByRole("button", {
        name: "Open in Studio →",
      }),
    );
    expect(await screen.findByTestId("pressing-studio-drawer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to Settings" }));
    await waitFor(() => expect(window.location.hash).toBe("#/settings/media"));
  });

  it("excludes hidden AI items from Needs Attention and clears stale queue IDs on unrelated navigation", async () => {
    mockAppApis();
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      ...AI_REVIEW,
      hidden_count: 1,
      items: [
        {
          ...AI_REVIEW.items[0],
          matched_sides: 1,
          expected_sides: 2,
          hidden: false,
        },
        {
          ...AI_REVIEW.items[0],
          release_id: 1002,
          title: "Harbor Geometry",
          artists: ["Artist 1002"],
          matched_sides: 2,
          expected_sides: 2,
          hidden: false,
        },
        {
          ...AI_REVIEW.items[2], // empty, no flagged cover; with hidden:true and no preview issue it leaves Needs Attention
          release_id: 1004,
          title: "Hidden Drawn Record",
          hidden: true,
        },
      ],
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      ...PREVIEW_STATUS,
      releases: [
        {
          ...(PREVIEW_STATUS.releases ?? [])[0],
          matched_tracks: 1,
          track_count: 2,
          status: "partial",
        },
      ],
    });
    window.history.replaceState({}, "", "/#/settings/media");
    const user = userEvent.setup();
    render(<App />);

    const panel = await screen.findByTestId("media-ai-queue-panel");
    expect(await within(panel).findByTestId("media-queue-row-1001")).toBeInTheDocument();
    // 1004 is hidden and has no cover/preview issue, so it must NOT stay in Needs Attention
    expect(within(panel).queryByTestId("media-queue-row-1004")).not.toBeInTheDocument();

    // AI Photos tab still shows warning tint on partial Previews chip
    await user.click(within(panel).getByRole("button", { name: /^AI Photos/i }));
    const row1001 = await within(panel).findByTestId("ai-review-item-1001");
    expect(within(row1001).getByText("Previews: 1/2")).toHaveClass("border-[#d6a054]/45");

    // Seed studioQueueIds by opening from queue, then navigate via top-nav to Collection and open a release directly
    await user.click(within(row1001).getByRole("button", { name: /AI Scan →/i }));
    expect(await screen.findByTestId("studio-queue-stepper")).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Primary" });
    await user.click(within(nav).getByRole("button", { name: "Collection" }));
    await waitFor(() =>
      expect(screen.queryByTestId("pressing-studio-drawer")).not.toBeInTheDocument(),
    );

    // Open release directly from Collection -> Studio must NOT show stale queue stepper
    await user.click(await screen.findByText("Nocturne Echoes"));
    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);
    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(within(drawer).queryByTestId("studio-queue-stepper")).not.toBeInTheDocument();
  });

  it("shows consistent plain-English preview issue badges on Needs Attention and matching empty-search copy on all 4 tabs", async () => {
    mockAppApis();
    window.history.replaceState({}, "", "/#/settings/media");
    const user = userEvent.setup();
    render(<App />);

    const panel = await screen.findByTestId("media-ai-queue-panel");
    const row1002 = await within(panel).findByTestId("media-queue-row-1002");
    const partialPreviewPill = within(row1002).getByText("Missing 1 of 2 previews (1/2)");
    expect(partialPreviewPill).toHaveClass("border-[#d6a054]/45");
    expect(partialPreviewPill).toHaveClass("bg-[#d6a054]/10");

    const row1003 = within(panel).getByTestId("media-queue-row-1003");
    expect(within(row1003).getByText("No track previews (0/2)")).toHaveClass(
      "border-[#d98276]/40",
    );

    const search = within(panel).getByLabelText("Filter queue");
    await user.type(search, "zzz-no-match");

    expect(
      within(panel).getByText('No releases match "zzz-no-match".'),
    ).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: /^AI Photos/i }));
    expect(
      within(panel).getByText('No releases match "zzz-no-match".'),
    ).toBeInTheDocument();

    const filterGroup = within(panel).getByRole("group", { name: "Media and AI queue filter" });
    await user.click(within(filterGroup).getByRole("button", { name: /^Covers/i }));
    expect(
      within(panel).getByText('No releases match "zzz-no-match".'),
    ).toBeInTheDocument();

    await user.click(within(filterGroup).getByRole("button", { name: /^Track Previews/i }));
    expect(
      within(panel).getByText('No releases match "zzz-no-match".'),
    ).toBeInTheDocument();
  });

  it("renders transition markers across all 4 tabs and calls onPrepareTransition before opening Studio or from lightbox", async () => {
    mockAppApis();
    const onOpenRecordStudio = vi.fn();
    const onPrepareTransition = vi.fn();
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        top: 120,
        left: 80,
        width: 40,
        height: 40,
        right: 120,
        bottom: 160,
        x: 80,
        y: 120,
        toJSON: () => ({}),
      } as DOMRect);
    const user = userEvent.setup();

    render(
      <MediaAiQueuePanel
        items={[REL_1, REL_2, REL_3]}
        discogsConfigured
        onOpenRecordStudio={onOpenRecordStudio}
        onPrepareTransition={onPrepareTransition}
      />,
    );

    const panel = await screen.findByTestId("media-ai-queue-panel");
    const assertRowAndOpen = async (
      testId: string,
      releaseId: number,
      expectedTab: string,
      buttonName: string | RegExp = "Open in Studio →",
    ) => {
      onPrepareTransition.mockClear();
      onOpenRecordStudio.mockClear();
      const row = await within(panel).findByTestId(testId);
      expect(row).toHaveAttribute("data-release-card", String(releaseId));
      expect(row.querySelector("[data-transition-cover]")).not.toBeNull();
      expect(row.querySelector("[data-transition-cover-media]")).not.toBeNull();
      await user.click(within(row).getByRole("button", { name: buttonName }));
      expect(onPrepareTransition).toHaveBeenCalledTimes(1);
      expect(onPrepareTransition).toHaveBeenCalledWith(
        expect.objectContaining({ releaseId }),
      );
      expect(onOpenRecordStudio).toHaveBeenCalledWith(
        releaseId,
        expectedTab,
        expect.any(Array),
      );
      expect(onPrepareTransition.mock.invocationCallOrder[0]).toBeLessThan(
        onOpenRecordStudio.mock.invocationCallOrder[0],
      );
    };

    // Tab 1: Needs Attention
    await assertRowAndOpen("media-queue-row-1001", 1001, "sleeve", "Fix Cover →");

    // Tab 2: AI Photos + Lightbox Open & Open AI Scan buttons
    await user.click(within(panel).getByRole("button", { name: /^AI Photos/i }));
    await assertRowAndOpen("ai-review-item-1001", 1001, "ai", /AI Scan →/i);
    onPrepareTransition.mockClear();
    onOpenRecordStudio.mockClear();
    const aiRow = within(panel).getByTestId("ai-review-item-1001");
    await user.click(within(aiRow).getByRole("button", { name: "Preview Nocturne Echoes side 1" }));
    const lightbox = await screen.findByTestId("ai-review-lightbox");
    await user.click(within(lightbox).getByRole("button", { name: "Open" }));
    expect(onPrepareTransition).toHaveBeenCalledWith(expect.objectContaining({ releaseId: 1001 }));
    expect(onOpenRecordStudio).toHaveBeenCalledWith(1001, "discs", [1001]);

    // Lightbox Open AI Scan → opens Studio directly on AI Scan tab
    onPrepareTransition.mockClear();
    onOpenRecordStudio.mockClear();
    await user.click(within(aiRow).getByRole("button", { name: "Preview Nocturne Echoes side 1" }));
    const lightbox2 = await screen.findByTestId("ai-review-lightbox");
    await user.click(within(lightbox2).getByTestId("ai-review-lightbox-open-ai-btn"));
    expect(onOpenRecordStudio).toHaveBeenCalledWith(1001, "ai", [1001]);

    // Tab 3: Covers
    const filterGroup = within(panel).getByRole("group", { name: "Media and AI queue filter" });
    await user.click(within(filterGroup).getByRole("button", { name: /^Covers/i }));
    await assertRowAndOpen("media-cover-row-1001", 1001, "sleeve");

    // Tab 4: Track Previews
    await user.click(within(filterGroup).getByRole("button", { name: /^Track Previews/i }));
    await assertRowAndOpen("media-preview-row-1002", 1002, "previews");

    rectSpy.mockRestore();
  });

  it("loads queue thumbnails lazily with async decoding, sizes local covers to 160px, and paginates large queues while preserving full Studio queueIds", async () => {
    mockAppApis();
    const manyItems = Array.from({ length: 62 }, (_, idx) => {
      const id = 2000 + idx;
      const rel = makeRelease(id, `Queued LP ${idx + 1}`, true);
      rel.cover_image = `/api/covers/${id}/image`;
      rel.thumb = `/api/covers/${id}/image`;
      return rel;
    });
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      ...AI_REVIEW,
      total_ai_scanned: 1,
      found_art_count: 1,
      back_cover_only_count: 0,
      empty_count: 0,
      items: [
        {
          ...AI_REVIEW.items[0],
          release_id: 2000,
          title: "Queued LP 1",
          cover_image: "/api/covers/2000/image",
        },
      ],
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      ...PREVIEW_STATUS,
      unmatched_releases: 0,
      partial_releases: 0,
      unchecked_releases: 0,
      releases: [],
    });

    const onOpenRecordStudio = vi.fn();
    const user = userEvent.setup();

    render(
      <MediaAiQueuePanel
        items={manyItems}
        discogsConfigured
        onOpenRecordStudio={onOpenRecordStudio}
      />,
    );

    const panel = await screen.findByTestId("media-ai-queue-panel");
    // Only the first 50 rows are rendered initially, with a Show more button for the remaining 12
    const initialRows = within(panel).getAllByTestId(/^media-queue-row-/);
    expect(initialRows).toHaveLength(50);
    expect(within(panel).getByTestId("media-queue-show-more")).toHaveTextContent("12 remaining");

    // Local cover thumbnails are sized to w=160 and use loading="lazy" + decoding="async"
    const firstCoverImg = initialRows[0].querySelector("img")!;
    expect(firstCoverImg).toHaveAttribute("src", "/api/covers/2000/image?w=160");
    expect(firstCoverImg).toHaveAttribute("loading", "lazy");
    expect(firstCoverImg).toHaveAttribute("decoding", "async");

    // Opening Studio from a paginated row still receives the full 62-item queueIds array
    await user.click(within(initialRows[0]).getByRole("button", { name: "Fix Cover →" }));
    expect(onOpenRecordStudio).toHaveBeenCalledWith(
      2000,
      "sleeve",
      manyItems.map((it) => it.release_id),
    );

    // Clicking Show more reveals the remaining 12 rows
    await user.click(within(panel).getByTestId("media-queue-show-more"));
    expect(within(panel).getAllByTestId(/^media-queue-row-/)).toHaveLength(62);
    expect(within(panel).queryByTestId("media-queue-show-more")).not.toBeInTheDocument();

    // AI Photos cropped side thumbnails also use loading="lazy" and decoding="async"
    await user.click(within(panel).getByRole("button", { name: /^AI Photos/i }));
    const aiRow = await within(panel).findByTestId("ai-review-item-2000");
    const sideImg = within(aiRow).getByAltText("Queued LP 1 cropped side 1");
    expect(sideImg).toHaveAttribute("loading", "lazy");
    expect(sideImg).toHaveAttribute("decoding", "async");
  });

  it("refreshes status and missing count when saved defaultAiModel changes, and links to Integrations when unconfigured", async () => {
    const statusSpy = vi
      .spyOn(api, "getMediaArtStatus")
      .mockResolvedValueOnce({
        ...READY_MEDIA_STATUS,
        ai_model: "google/gemini-3.5-flash-lite",
        missing_or_incomplete: 3,
      })
      .mockResolvedValueOnce({
        ...READY_MEDIA_STATUS,
        ai_model: "openai/gpt-5-mini",
        missing_or_incomplete: 1,
        available_models: [
          ...READY_MEDIA_STATUS.available_models,
          {
            id: "openai/gpt-5-mini",
            label: "GPT-5 Mini",
            short_label: "GPT-5 Mini",
            tier: "balanced",
            hint: "",
          },
        ],
      });
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue(AI_REVIEW);
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue(PREVIEW_STATUS);
    const previewSpy = vi
      .spyOn(api, "previewMediaArtAiAssist")
      .mockImplementation(async (p) => ({
        model: p?.model || "google/gemini-3.5-flash-lite",
        model_short_label: p?.model === "openai/gpt-5-mini" ? "GPT-5 Mini" : "3.5 Flash-Lite",
        estimated_cost_usd: 0.0048,
        targets: p?.targets || ["media", "back_cover", "gatefold", "inner_sleeves"],
        scope: "missing",
        matching_count: p?.model === "openai/gpt-5-mini" ? 1 : 3,
        skipped_manual: 0,
        skipped_already_scanned: 0,
        skipped_not_applicable: 0,
        skipped_hidden_media: 0,
        per_target_matching: {},
        coverage: {},
      }));

    const { rerender, unmount } = render(
      <MediaAiQueuePanel
        items={[makeRelease(10, "Album Ten")]}
        discogsConfigured
        defaultAiModel="google/gemini-3.5-flash-lite"
      />,
    );

    expect(
      await screen.findByRole("button", { name: /Scan Missing Artwork \(3\)/i }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("media-queue-model-pill")).toHaveTextContent("3.5 Flash-Lite");

    rerender(
      <MediaAiQueuePanel
        items={[makeRelease(10, "Album Ten")]}
        discogsConfigured
        defaultAiModel="openai/gpt-5-mini"
      />,
    );

    await waitFor(() => expect(statusSpy).toHaveBeenLastCalledWith("openai/gpt-5-mini"));
    await waitFor(() =>
      expect(previewSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: "openai/gpt-5-mini" }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: /Scan Missing Artwork \(1\)/i }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("media-queue-model-pill")).toHaveTextContent("GPT-5 Mini");
    unmount();

    // Unconfigured state offers direct Integrations link
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
      ...READY_MEDIA_STATUS,
      llm_configured: false,
    });
    const onOpenIntegrations = vi.fn();
    const user = userEvent.setup();
    render(
      <MediaAiQueuePanel
        items={[makeRelease(10, "Album Ten")]}
        discogsConfigured
        onOpenIntegrations={onOpenIntegrations}
      />,
    );
    const linkBtn = await screen.findByRole("button", {
      name: /Configure in Settings → Integrations/i,
    });
    await user.click(linkBtn);
    expect(onOpenIntegrations).toHaveBeenCalledTimes(1);
  });

  it("supports multi-row selection for targeted bulk scanning and opens Gatefold and Inner Sleeve lightbox slides", async () => {
    const richReview = {
      ...AI_REVIEW,
      gatefold_count: 1,
      inner_sleeves_count: 1,
      items: [
        {
          release_id: 1002,
          title: "Harbor Geometry",
          artists: ["Artist 1002"],
          year: 2024,
          cover_image: "https://example.invalid/1002.jpg",
          model_used: "google/gemini-3.5-flash-lite",
          model_short_label: "3.5 Flash-Lite",
          category: "found_art" as const,
          matched_sides: 2,
          preview_urls: ["/api/covers/1002/media-art/side_a.jpg"],
          back_cover_found: true,
          back_cover_url: "https://example.invalid/1002_back.jpg",
          gatefold_found: true,
          gatefold_url: "https://example.invalid/1002_gf.jpg",
          gatefold_right_url: null,
          inner_sleeves_found: 2,
          inner_sleeve_urls: [
            "https://example.invalid/1002_in1.jpg",
            "https://example.invalid/1002_in2.jpg",
          ],
          hidden: false,
          expected_sides: 2,
          updated_at: "2026-10-01T00:00:00Z",
          scanned_at: "2026-10-01T00:00:00Z",
        },
      ],
    };
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_MEDIA_STATUS);
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue(richReview);
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue(PREVIEW_STATUS);
    const previewSpy = vi.spyOn(api, "previewMediaArtAiAssist").mockImplementation(async (p) => ({
      model: p?.model || "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      estimated_cost_usd: 0.0016,
      targets: p?.targets || ["back_cover", "gatefold"],
      scope: "missing",
      matching_count: p?.release_ids?.length ?? 2,
      skipped_manual: 0,
      skipped_already_scanned: 0,
      skipped_not_applicable: 0,
      skipped_hidden_media: 0,
      per_target_matching: {},
      coverage: {},
    }));
    const startSpy = vi.spyOn(api, "startMediaArtAiAssist").mockResolvedValue({
      ...READY_MEDIA_STATUS,
      ai_running: true,
      ai_current: 0,
      ai_total: 1,
    });
    const onOpenRecordStudio = vi.fn();
    const user = userEvent.setup();

    render(
      <MediaAiQueuePanel
        items={[REL_1, REL_2, REL_3]}
        discogsConfigured
        onOpenRecordStudio={onOpenRecordStudio}
      />,
    );

    const panel = await screen.findByTestId("media-ai-queue-panel");
    const row1002 = await within(panel).findByTestId("media-queue-row-1002");

    // Select a single row for targeted bulk AI scanning
    await user.click(
      within(row1002).getByRole("checkbox", {
        name: "Select Harbor Geometry for bulk AI scan",
      }),
    );
    expect(await within(panel).findByTestId("bulk-selected-releases-banner")).toHaveTextContent(
      "Targeting 1 selected release",
    );
    await waitFor(() =>
      expect(previewSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ release_ids: [1002] }),
      ),
    );
    await user.click(
      await within(panel).findByRole("button", { name: /Scan Missing Artwork \(1\)/i }),
    );
    await waitFor(() =>
      expect(startSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
          scope: "missing",
          preserve_manual: true,
          only_gatefold_tagged: false,
          release_ids: [1002],
        }),
      ),
    );

    // Clear selection and switch to AI Photos to preview Gatefold & Inner Sleeve chips in Lightbox
    await user.click(within(panel).getByRole("button", { name: /^AI Photos/i }));
    const aiRow = await within(panel).findByTestId("ai-review-item-1002");
    await user.click(
      within(aiRow).getByRole("button", { name: "Preview Harbor Geometry gatefold" }),
    );
    let lightbox = await screen.findByTestId("ai-review-lightbox");
    expect(within(lightbox).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Gatefold",
    );
    expect(within(lightbox).getByTestId("ai-review-lightbox-image")).toHaveAttribute(
      "src",
      "https://example.invalid/1002_gf.jpg",
    );
    await user.click(within(lightbox).getByTestId("ai-review-lightbox-open-ai-btn"));
    expect(onOpenRecordStudio).toHaveBeenCalledWith(
      1002,
      "ai",
      expect.arrayContaining([1002]),
    );

    // Re-open via Inner (2) chip
    await user.click(
      within(aiRow).getByRole("button", { name: "Preview Harbor Geometry inner sleeves" }),
    );
    lightbox = await screen.findByTestId("ai-review-lightbox");
    expect(within(lightbox).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Inner Sleeve 1",
    );
    expect(within(lightbox).getByTestId("ai-review-lightbox-image")).toHaveAttribute(
      "src",
      "https://example.invalid/1002_in1.jpg",
    );
  });

  it("renders Trifold chips, 3 lightbox slides for triptych trifolds, single Trifold slide for 3:1 spreads, and accurate inner-sleeve slide offsets", async () => {
    const relTriptych = makeRelease(4001, "Triptych Pressing", false);
    const relPanoramic = makeRelease(4002, "Panoramic Pressing", false);
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 2,
      found_art_count: 2,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      gatefold_count: 2,
      inner_sleeves_count: 1,
      items: [
        {
          release_id: 4001,
          title: "Triptych Pressing",
          artists: ["Artist"],
          cover_image: null,
          model_used: "google/gemini-3.5-flash-lite",
          model_short_label: "Gemini 3.5",
          updated_at: "2026-04-01T10:00:00Z",
          hidden: false,
          category: "found_art",
          expected_sides: 2,
          matched_sides: 2,
          back_cover_found: true,
          preview_urls: ["https://example.invalid/4001_a.jpg"],
          back_cover_url: "https://example.invalid/4001_back.jpg",
          gatefold_found: true,
          gatefold_url: "https://example.invalid/4001_l.jpg",
          gatefold_center_url: "https://example.invalid/4001_c.jpg",
          gatefold_right_url: "https://example.invalid/4001_r.jpg",
          gatefold_panels: 3,
          inner_sleeves_found: 1,
          inner_sleeve_urls: ["https://example.invalid/4001_inner1.jpg"],
        },
        {
          release_id: 4002,
          title: "Panoramic Pressing",
          artists: ["Artist"],
          cover_image: null,
          model_used: "google/gemini-3.5-flash-lite",
          model_short_label: "Gemini 3.5",
          updated_at: "2026-04-01T10:00:00Z",
          hidden: false,
          category: "found_art",
          expected_sides: 2,
          matched_sides: 2,
          back_cover_found: false,
          preview_urls: [],
          back_cover_url: null,
          gatefold_found: true,
          gatefold_url: "https://example.invalid/4002_pano.jpg",
          gatefold_center_url: null,
          gatefold_right_url: null,
          gatefold_panels: 3,
          inner_sleeves_found: 0,
          inner_sleeve_urls: [],
        },
      ],
    });

    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_MEDIA_STATUS);
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue(PREVIEW_STATUS);
    const user = userEvent.setup();
    render(
      <MediaAiQueuePanel
        items={[relTriptych, relPanoramic]}
        discogsConfigured
        onOpenRecordStudio={vi.fn()}
      />,
    );

    const panel = await screen.findByTestId("media-ai-queue-panel");
    await user.click(within(panel).getByRole("button", { name: /^AI Photos/i }));
    const triRow = await within(panel).findByTestId("ai-review-item-4001");
    const triBtn = within(triRow).getByRole("button", { name: "Preview Triptych Pressing trifold" });
    expect(triBtn).toHaveTextContent("Trifold");
    await user.click(triBtn);

    let lightbox = await screen.findByTestId("ai-review-lightbox");
    expect(within(lightbox).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Trifold (Left) · 3 of 6",
    );
    await user.click(within(lightbox).getByRole("button", { name: "Next preview" }));
    expect(within(lightbox).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Trifold (Center) · 4 of 6",
    );
    expect(within(lightbox).getByTestId("ai-review-lightbox-image")).toHaveAttribute(
      "src",
      "https://example.invalid/4001_c.jpg",
    );
    await user.click(within(lightbox).getByRole("button", { name: "Next preview" }));
    expect(within(lightbox).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Trifold (Right) · 5 of 6",
    );
    await user.click(within(lightbox).getByRole("button", { name: "Close preview" }));

    // Clicking Inner (1) jumps past all 3 trifold slides directly to slide 6.
    await user.click(
      within(triRow).getByRole("button", { name: "Preview Triptych Pressing inner sleeves" }),
    );
    lightbox = await screen.findByTestId("ai-review-lightbox");
    expect(within(lightbox).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Inner Sleeve 1 · 6 of 6",
    );
    await user.click(within(lightbox).getByRole("button", { name: "Close preview" }));

    // Single panoramic 3:1 trifold renders a single "Trifold" slide.
    const panoRow = await screen.findByTestId("ai-review-item-4002");
    await user.click(
      within(panoRow).getByRole("button", { name: "Preview Panoramic Pressing trifold" }),
    );
    lightbox = await screen.findByTestId("ai-review-lightbox");
    expect(within(lightbox).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Trifold · 1 of 1",
    );
  });

  it("shows plain-English Needs Attention pills with zero healthy clutter, supports reason sub-filters, 1-click Use Drawn, and selective-scan awareness", async () => {
    const relPartial = makeRelease(3001, "Midnight Vinyl", false);
    const relSleeveOnly = makeRelease(3002, "Amber Sleeve", false);
    const relEmpty = makeRelease(3003, "Ghost Pressing", false);
    const relPreviewOnly = makeRelease(3004, "Silent Groove", false);
    const relCoverFlagged = makeRelease(3005, "Tiny Cover", true);
    const relSleeveScanOnly = makeRelease(3006, "Gatefold Scan Only", false);

    let reviewItems: MediaArtAIReviewResponse["items"] = [
      {
        release_id: 3001,
        title: "Midnight Vinyl",
        artists: ["Artist 3001"],
        cover_image: "https://example.invalid/3001.jpg",
        model_used: "google/gemini-3.5-flash-lite",
        model_short_label: "3.5 Flash-Lite",
        updated_at: "2026-12-29T20:00:00+00:00",
        hidden: false,
        category: "found_art",
        expected_sides: 2,
        matched_sides: 1,
        back_cover_found: true,
        preview_urls: ["/api/covers/3001/media-art/side_1.jpg"],
        back_cover_url: "/api/covers/3001/back.jpg",
        scanned_targets: ["media", "back_cover"],
      },
      {
        release_id: 3002,
        title: "Amber Sleeve",
        artists: ["Artist 3002"],
        cover_image: "https://example.invalid/3002.jpg",
        model_used: "google/gemini-3.5-flash-lite",
        model_short_label: "3.5 Flash-Lite",
        updated_at: "2026-12-29T19:00:00+00:00",
        hidden: false,
        category: "back_cover_only",
        expected_sides: 2,
        matched_sides: 0,
        back_cover_found: true,
        preview_urls: [],
        back_cover_url: "/api/covers/3002/back.jpg",
        scanned_targets: ["media", "back_cover"],
      },
      {
        release_id: 3003,
        title: "Ghost Pressing",
        artists: ["Artist 3003"],
        cover_image: "https://example.invalid/3003.jpg",
        model_used: "google/gemini-3.5-flash-lite",
        model_short_label: "3.5 Flash-Lite",
        updated_at: "2026-12-29T18:00:00+00:00",
        hidden: false,
        category: "empty",
        expected_sides: 2,
        matched_sides: 0,
        back_cover_found: false,
        preview_urls: [],
        back_cover_url: null,
        scanned_targets: ["media"],
      },
      {
        release_id: 3005,
        title: "Tiny Cover",
        artists: ["Artist 3005"],
        cover_image: "https://example.invalid/3005.jpg",
        model_used: "google/gemini-3.5-flash-lite",
        model_short_label: "3.5 Flash-Lite",
        updated_at: "2026-12-29T17:00:00+00:00",
        hidden: false,
        category: "found_art",
        expected_sides: 2,
        matched_sides: 2,
        back_cover_found: true,
        preview_urls: [
          "/api/covers/3005/media-art/side_1.jpg",
          "/api/covers/3005/media-art/side_2.jpg",
        ],
        back_cover_url: "/api/covers/3005/back.jpg",
        scanned_targets: ["media", "back_cover"],
      },
      {
        // Intentionally scanned sleeve targets only (no "media") — must NOT be flagged for missing labels
        release_id: 3006,
        title: "Gatefold Scan Only",
        artists: ["Artist 3006"],
        cover_image: "https://example.invalid/3006.jpg",
        model_used: "google/gemini-3.5-flash-lite",
        model_short_label: "3.5 Flash-Lite",
        updated_at: "2026-12-29T16:00:00+00:00",
        hidden: false,
        category: "back_cover_only",
        expected_sides: 2,
        matched_sides: 0,
        back_cover_found: true,
        preview_urls: [],
        back_cover_url: "/api/covers/3006/back.jpg",
        scanned_targets: ["back_cover", "gatefold"],
      },
    ];

    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_MEDIA_STATUS);
    vi.spyOn(api, "getMediaArtAiReview").mockImplementation(async () => ({
      total_ai_scanned: reviewItems.length,
      found_art_count: 2,
      back_cover_only_count: 2,
      empty_count: 1,
      hidden_count: reviewItems.filter((it) => it.hidden).length,
      items: reviewItems,
    }));
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      ...PREVIEW_STATUS,
      total_releases: 6,
      matched_releases: 4,
      partial_releases: 1,
      unmatched_releases: 1,
      unchecked_releases: 0,
      releases: [
        {
          release_id: 3001,
          title: "Midnight Vinyl",
          artists: ["Artist 3001"],
          track_count: 10,
          matched_tracks: 10,
          status: "matched",
          itunes_collection_id: 101,
          itunes_collection_name: "Midnight Vinyl",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
        {
          release_id: 3002,
          title: "Amber Sleeve",
          artists: ["Artist 3002"],
          track_count: 8,
          matched_tracks: 8,
          status: "matched",
          itunes_collection_id: 102,
          itunes_collection_name: "Amber Sleeve",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
        {
          release_id: 3003,
          title: "Ghost Pressing",
          artists: ["Artist 3003"],
          track_count: 2,
          matched_tracks: 0,
          status: "unmatched",
          itunes_collection_id: null,
          itunes_collection_name: null,
          storefront: null,
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
        {
          release_id: 3004,
          title: "Silent Groove",
          artists: ["Artist 3004"],
          track_count: 2,
          matched_tracks: 1,
          status: "partial",
          itunes_collection_id: 104,
          itunes_collection_name: "Silent Groove",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
        {
          release_id: 3005,
          title: "Tiny Cover",
          artists: ["Artist 3005"],
          track_count: 4,
          matched_tracks: 4,
          status: "matched",
          itunes_collection_id: 105,
          itunes_collection_name: "Tiny Cover",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
        {
          release_id: 3006,
          title: "Gatefold Scan Only",
          artists: ["Artist 3006"],
          track_count: 6,
          matched_tracks: 6,
          status: "matched",
          itunes_collection_id: 106,
          itunes_collection_name: "Gatefold Scan Only",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
      ],
    });
    const hideSpy = vi.spyOn(api, "setMediaArtHidden").mockImplementation(async (id, hidden) => {
      reviewItems = reviewItems.map((it) => (it.release_id === id ? { ...it, hidden } : it));
      return { release_id: id, media_art: null, media_art_hidden: hidden };
    });

    const onOpenRecordStudio = vi.fn();
    const user = userEvent.setup();

    render(
      <MediaAiQueuePanel
        items={[
          relPartial,
          relSleeveOnly,
          relEmpty,
          relPreviewOnly,
          relCoverFlagged,
          relSleeveScanOnly,
        ]}
        discogsConfigured
        onOpenRecordStudio={onOpenRecordStudio}
      />,
    );

    const panel = await screen.findByTestId("media-ai-queue-panel");

    // 3006 (sleeve-only selective scan without "media") must NOT appear in Needs Attention
    expect(await within(panel).findByTestId("media-queue-row-3001")).toBeInTheDocument();
    expect(within(panel).queryByTestId("media-queue-row-3006")).not.toBeInTheDocument();

    // 1-line explanation is visible in Needs Attention
    expect(
      within(panel).getByText(
        "Flags releases with low-res/missing front covers, incomplete AI disc/label scans, or missing track previews.",
      ),
    ).toBeInTheDocument();

    // Row 3001: partial labels pill only; healthy 10/10 previews must NOT render
    const row3001 = within(panel).getByTestId("media-queue-row-3001");
    expect(within(row3001).getByText("Missing 1 of 2 label photos")).toHaveClass(
      "border-[#d6a054]/45",
    );
    expect(within(row3001).queryByText(/Previews:/i)).not.toBeInTheDocument();
    expect(within(row3001).queryByRole("button", { name: /Use drawn/i })).not.toBeInTheDocument();
    expect(within(row3001).getByRole("button", { name: "Review Labels →" })).toBeInTheDocument();

    // Row 3002: sleeve-only pill + Use Drawn button + Review Labels CTA; healthy previews hidden
    const row3002 = within(panel).getByTestId("media-queue-row-3002");
    expect(within(row3002).getByText("No disc labels found (sleeve only)")).toHaveClass(
      "border-[#d6a054]/45",
    );
    expect(within(row3002).queryByText(/Previews:/i)).not.toBeInTheDocument();
    expect(
      within(row3002).getByRole("button", { name: "Use drawn art for Amber Sleeve" }),
    ).toBeInTheDocument();

    // Row 3003: empty AI rose pill + unmatched previews rose pill + Use Drawn
    const row3003 = within(panel).getByTestId("media-queue-row-3003");
    expect(within(row3003).getByText("No Discogs photos found")).toHaveClass("border-[#d98276]/40");
    expect(within(row3003).getByText("No track previews (0/2)")).toHaveClass("border-[#d98276]/40");

    // Row 3004: partial previews pill + Fix Previews CTA
    const row3004 = within(panel).getByTestId("media-queue-row-3004");
    expect(within(row3004).getByText("Missing 1 of 2 previews (1/2)")).toHaveClass(
      "border-[#d6a054]/45",
    );
    expect(within(row3004).getByRole("button", { name: "Fix Previews →" })).toBeInTheDocument();

    // Row 3005: low-res cover pill only (healthy AI 2/2 and 4/4 previews hidden) + Fix Cover CTA
    const row3005 = within(panel).getByTestId("media-queue-row-3005");
    expect(within(row3005).getByText("Low-res cover (480px)")).toHaveClass("border-[#d6a054]/45");
    expect(within(row3005).queryByText(/AI 2\/2/i)).not.toBeInTheDocument();
    expect(within(row3005).queryByText(/Previews:/i)).not.toBeInTheDocument();
    expect(within(row3005).getByRole("button", { name: "Fix Cover →" })).toBeInTheDocument();

    // Reason sub-filters filter rows accurately and scope queueIds
    const subFilterGroup = within(panel).getByRole("group", {
      name: "Needs Attention reason filter",
    });
    expect(within(subFilterGroup).getByRole("button", { name: "All (5)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(within(subFilterGroup).getByRole("button", { name: "Partial Labels (1)" }));
    expect(within(panel).getAllByTestId(/^media-queue-row-/)).toHaveLength(1);
    expect(within(panel).getByTestId("media-queue-row-3001")).toBeInTheDocument();
    await user.click(
      within(within(panel).getByTestId("media-queue-row-3001")).getByRole("button", {
        name: "Review Labels →",
      }),
    );
    expect(onOpenRecordStudio).toHaveBeenLastCalledWith(3001, "ai", [3001]);

    await user.click(within(subFilterGroup).getByRole("button", { name: "No Labels Found (2)" }));
    expect(within(panel).getAllByTestId(/^media-queue-row-/)).toHaveLength(2);
    expect(within(panel).getByTestId("media-queue-row-3002")).toBeInTheDocument();
    expect(within(panel).getByTestId("media-queue-row-3003")).toBeInTheDocument();

    await user.click(within(subFilterGroup).getByRole("button", { name: "Missing Previews (2)" }));
    expect(within(panel).getAllByTestId(/^media-queue-row-/)).toHaveLength(2);
    expect(within(panel).getByTestId("media-queue-row-3003")).toBeInTheDocument();
    expect(within(panel).getByTestId("media-queue-row-3004")).toBeInTheDocument();

    await user.click(within(subFilterGroup).getByRole("button", { name: "Flagged Covers (1)" }));
    expect(within(panel).getAllByTestId(/^media-queue-row-/)).toHaveLength(1);
    expect(within(panel).getByTestId("media-queue-row-3005")).toBeInTheDocument();

    await user.click(within(subFilterGroup).getByRole("button", { name: "All (5)" }));
    expect(within(panel).getAllByTestId(/^media-queue-row-/)).toHaveLength(5);

    // 1-click Use Drawn hides 3002 and immediately removes it from Needs Attention
    await user.click(
      within(within(panel).getByTestId("media-queue-row-3002")).getByRole("button", {
        name: "Use drawn art for Amber Sleeve",
      }),
    );
    await waitFor(() => expect(hideSpy).toHaveBeenCalledWith(3002, true));
    await waitFor(() =>
      expect(within(panel).queryByTestId("media-queue-row-3002")).not.toBeInTheDocument(),
    );
    expect(within(subFilterGroup).getByRole("button", { name: "All (4)" })).toBeInTheDocument();
    expect(
      within(subFilterGroup).getByRole("button", { name: "No Labels Found (1)" }),
    ).toBeInTheDocument();
  });

  it("supports scoped triage dismissals (media, cover, previews, multi-scope), keeps Dismissed (N) reachable at 0 active, restores cleanly, and shows skipped_dismissed in bulk preflight", async () => {
    const relMediaOnly = makeRelease(4001, "Partial Vinyl", false);
    const relCoverOnly = makeRelease(4002, "Blurred Jacket", true);
    const relMulti = makeRelease(4003, "Ghost Pressing", false); // empty media + unmatched previews
    const relPreviewOnly = makeRelease(4004, "Silent Side", false);

    let dismissalStore: Record<string, Array<"media" | "cover" | "previews">> = {};

    vi.spyOn(api, "getMediaArtStatus").mockImplementation(async () => ({
      ...READY_MEDIA_STATUS,
      triage_dismissals: { ...dismissalStore },
    }));

    vi.spyOn(api, "previewMediaArtAiAssist").mockResolvedValue({
      model: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      estimated_cost_usd: 0.002,
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      scope: "missing",
      matching_count: 2,
      skipped_manual: 1,
      skipped_already_scanned: 0,
      skipped_not_applicable: 0,
      skipped_hidden_media: 0,
      skipped_dismissed: 3,
      per_target_matching: { media: 2 },
      coverage: {},
    });

    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 2,
      found_art_count: 1,
      back_cover_only_count: 0,
      empty_count: 1,
      hidden_count: 0,
      items: [
        {
          release_id: 4001,
          title: "Partial Vinyl",
          artists: ["Artist 4001"],
          cover_image: "https://example.invalid/4001.jpg",
          model_used: "google/gemini-3.5-flash-lite",
          model_short_label: "3.5 Flash-Lite",
          updated_at: "2026-12-29T20:00:00+00:00",
          hidden: false,
          category: "found_art",
          expected_sides: 2,
          matched_sides: 1,
          back_cover_found: false,
          preview_urls: ["/api/covers/4001/media-art/side_1.jpg"],
          back_cover_url: null,
          scanned_targets: ["media"],
        },
        {
          release_id: 4003,
          title: "Ghost Pressing",
          artists: ["Artist 4003"],
          cover_image: "https://example.invalid/4003.jpg",
          model_used: "google/gemini-3.5-flash-lite",
          model_short_label: "3.5 Flash-Lite",
          updated_at: "2026-12-29T19:00:00+00:00",
          hidden: false,
          category: "empty",
          expected_sides: 2,
          matched_sides: 0,
          back_cover_found: false,
          preview_urls: [],
          back_cover_url: null,
          scanned_targets: ["media"],
        },
      ],
    });

    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      ...PREVIEW_STATUS,
      total_releases: 4,
      matched_releases: 2,
      partial_releases: 1,
      unmatched_releases: 1,
      unchecked_releases: 0,
      releases: [
        {
          release_id: 4001,
          title: "Partial Vinyl",
          artists: ["Artist 4001"],
          track_count: 2,
          matched_tracks: 2,
          status: "matched",
          itunes_collection_id: 1,
          itunes_collection_name: "Partial Vinyl",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
        {
          release_id: 4002,
          title: "Blurred Jacket",
          artists: ["Artist 4002"],
          track_count: 2,
          matched_tracks: 2,
          status: "matched",
          itunes_collection_id: 2,
          itunes_collection_name: "Blurred Jacket",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
        {
          release_id: 4003,
          title: "Ghost Pressing",
          artists: ["Artist 4003"],
          track_count: 2,
          matched_tracks: 0,
          status: "unmatched",
          itunes_collection_id: null,
          itunes_collection_name: null,
          storefront: null,
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
        {
          release_id: 4004,
          title: "Silent Side",
          artists: ["Artist 4004"],
          track_count: 2,
          matched_tracks: 1,
          status: "partial",
          itunes_collection_id: 4,
          itunes_collection_name: "Silent Side",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
      ],
    });

    const dismissSpy = vi
      .spyOn(api, "setMediaTriageDismissed")
      .mockImplementation(async (releaseId, payload) => {
        const key = String(releaseId);
        const cur = new Set<"media" | "cover" | "previews">(dismissalStore[key] ?? []);
        for (const s of payload.scopes) {
          if (payload.dismissed) cur.add(s);
          else cur.delete(s);
        }
        const nextScopes = (["media", "cover", "previews"] as const).filter((s) => cur.has(s));
        const nextStore = { ...dismissalStore };
        if (nextScopes.length > 0) nextStore[key] = nextScopes;
        else delete nextStore[key];
        dismissalStore = nextStore;
        return {
          release_id: releaseId,
          scopes: nextScopes,
          triage_dismissals: nextStore,
        };
      });

    const user = userEvent.setup();
    render(
      <MediaAiQueuePanel
        items={[relMediaOnly, relCoverOnly, relMulti, relPreviewOnly]}
        discogsConfigured
        onOpenRecordStudio={vi.fn()}
      />,
    );

    const panel = await screen.findByTestId("media-ai-queue-panel");
    expect(await within(panel).findByTestId("media-queue-row-4001")).toBeInTheDocument();

    // Bulk preflight shows skipped_dismissed note ("3 lacking Discogs photos")
    const preflight = within(panel).getByTestId("bulk-ai-preflight");
    await waitFor(() =>
      expect(preflight).toHaveTextContent(/3 lacking Discogs photos/i),
    );

    // Verify explicit single-scope vs multi-scope button labels under Needs Attention -> All
    const row4001 = within(panel).getByTestId("media-queue-row-4001");
    expect(within(row4001).getByRole("button", { name: "No Discogs Photos" })).toBeInTheDocument();

    const row4002 = within(panel).getByTestId("media-queue-row-4002");
    expect(within(row4002).getByRole("button", { name: "Skip Cover" })).toBeInTheDocument();

    const row4004 = within(panel).getByTestId("media-queue-row-4004");
    expect(within(row4004).getByRole("button", { name: "Skip Previews" })).toBeInTheDocument();

    // Multi-scope row (4003: media + previews) renders "Dismiss" with tooltip listing exact scopes + retains Use Drawn
    const row4003 = within(panel).getByTestId("media-queue-row-4003");
    const multiDismissBtn = within(row4003).getByRole("button", { name: "Dismiss" });
    expect(multiDismissBtn).toHaveAttribute(
      "title",
      "Mark as lacking metadata (No Discogs Photos, Skip Previews) — removes from triage & bulk scans without hiding existing art",
    );
    expect(
      within(row4003).getByRole("button", { name: "Use drawn art for Ghost Pressing" }),
    ).toBeInTheDocument();

    // Filter to No Labels Found -> dismissing 4003 targets ONLY ["media"], preserving its "previews" issue!
    const subFilterGroup = within(panel).getByRole("group", {
      name: "Needs Attention reason filter",
    });
    await user.click(within(subFilterGroup).getByRole("button", { name: "No Labels Found (1)" }));
    const filtered4003 = within(panel).getByTestId("media-queue-row-4003");
    await user.click(within(filtered4003).getByRole("button", { name: "No Discogs Photos" }));

    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(4003, { dismissed: true, scopes: ["media"] }),
    );
    expect(within(subFilterGroup).getByRole("button", { name: "No Labels Found (0)" })).toBeInTheDocument();

    // Back in All: 4003 is STILL present for its non-dismissed "previews" issue only!
    await user.click(within(subFilterGroup).getByRole("button", { name: "All (4)" }));
    const remaining4003 = within(panel).getByTestId("media-queue-row-4003");
    expect(within(remaining4003).queryByText("No Discogs photos found")).not.toBeInTheDocument();
    expect(within(remaining4003).getByText("No track previews (0/2)")).toBeInTheDocument();
    expect(within(remaining4003).getByRole("button", { name: "Skip Previews" })).toBeInTheDocument();

    // AI Photos archive still shows 4003 with muted "No Discogs Photos" pill
    const mainQueueFilter = within(panel).getByRole("group", {
      name: "Media and AI queue filter",
    });
    await user.click(within(mainQueueFilter).getByRole("button", { name: /AI Photos/i }));
    await user.click(within(panel).getByRole("button", { name: /Empty \(1\)/i }));
    const aiRow4003 = within(panel).getByTestId("ai-review-item-4003");
    expect(within(aiRow4003).getByTestId("ai-review-dismissed-pill-4003")).toHaveTextContent(
      "No Discogs Photos",
    );

    // Covers tab: inline Skip Cover removes 4002 from Covers & Needs Attention
    await user.click(within(mainQueueFilter).getByRole("button", { name: /Covers/i }));
    const coverRow4002 = within(panel).getByTestId("media-cover-row-4002");
    await user.click(within(coverRow4002).getByRole("button", { name: "Skip Cover" }));
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(4002, { dismissed: true, scopes: ["cover"] }),
    );
    expect(within(panel).queryByTestId("media-cover-row-4002")).not.toBeInTheDocument();

    // Track Previews tab: count starts at 2; dismissing 4004 updates both tab and "Scan Missing Track Previews (1)"
    expect(
      within(panel).getByRole("button", { name: /Scan Missing Track Previews \(2\)/i }),
    ).toBeInTheDocument();
    await user.click(within(mainQueueFilter).getByRole("button", { name: /Track Previews/i }));
    const previewRow4004 = within(panel).getByTestId("media-preview-row-4004");
    await user.click(within(previewRow4004).getByRole("button", { name: "Skip Previews" }));
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(4004, { dismissed: true, scopes: ["previews"] }),
    );
    expect(within(panel).queryByTestId("media-preview-row-4004")).not.toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: /Scan Missing Track Previews \(1\)/i }),
    ).toBeInTheDocument();

    // Dismiss the remaining active items (4001 media, 4003 previews) so active Needs Attention drops to 0
    await user.click(within(mainQueueFilter).getByRole("button", { name: /Needs Attention/i }));
    await user.click(
      within(within(panel).getByTestId("media-queue-row-4001")).getByRole("button", {
        name: "No Discogs Photos",
      }),
    );
    await user.click(
      within(within(panel).getByTestId("media-queue-row-4003")).getByRole("button", {
        name: "Skip Previews",
      }),
    );

    // Active Needs Attention is now 0, yet Dismissed (4) pill is still reachable!
    const refreshedSubGroup = within(panel).getByRole("group", {
      name: "Needs Attention reason filter",
    });
    expect(within(refreshedSubGroup).getByRole("button", { name: "All (0)" })).toBeInTheDocument();
    expect(
      within(panel).getByText(
        "All clear — no covers, AI photos, or track previews need attention.",
      ),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: /Scan Missing Track Previews \(0\)/i }),
    ).toBeInTheDocument();

    // Click Dismissed (4): shows explicit muted scope pills + 1-click Restore
    await user.click(within(refreshedSubGroup).getByRole("button", { name: "Dismissed (4)" }));
    const dismissed4003 = within(panel).getByTestId("media-dismissed-row-4003");
    expect(within(dismissed4003).getByText("No Discogs Photos")).toBeInTheDocument();
    expect(within(dismissed4003).getByText("Skip Previews")).toBeInTheDocument();

    const dismissed4002 = within(panel).getByTestId("media-dismissed-row-4002");
    expect(within(dismissed4002).getByText("Skip Cover")).toBeInTheDocument();

    // Restore 4003 -> calls dismissed: false with both ["media", "previews"] and puts it right back in active queue!
    await user.click(within(dismissed4003).getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(4003, {
        dismissed: false,
        scopes: ["media", "previews"],
      }),
    );
    expect(within(panel).queryByTestId("media-dismissed-row-4003")).not.toBeInTheDocument();
    expect(
      within(refreshedSubGroup).getByRole("button", { name: "Dismissed (3)" }),
    ).toBeInTheDocument();
    expect(within(refreshedSubGroup).getByRole("button", { name: "All (1)" })).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: /Scan Missing Track Previews \(1\)/i }),
    ).toBeInTheDocument();
  });

  it("dismisses all active scopes in one click when clicking Dismiss on a multi-issue row under Needs Attention -> All", async () => {
    const relAllThree = makeRelease(4010, "Triple Gap", true); // flagged cover + empty media + unmatched previews
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
      ...READY_MEDIA_STATUS,
      triage_dismissals: {},
    });
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 1,
      found_art_count: 0,
      back_cover_only_count: 0,
      empty_count: 1,
      hidden_count: 0,
      items: [
        {
          release_id: 4010,
          title: "Triple Gap",
          artists: ["Artist 4010"],
          cover_image: "https://example.invalid/4010.jpg",
          model_used: "google/gemini-3.5-flash-lite",
          model_short_label: "3.5 Flash-Lite",
          updated_at: "2026-12-29T19:00:00+00:00",
          hidden: false,
          category: "empty",
          expected_sides: 2,
          matched_sides: 0,
          back_cover_found: false,
          preview_urls: [],
          back_cover_url: null,
          scanned_targets: ["media"],
        },
      ],
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      ...PREVIEW_STATUS,
      total_releases: 1,
      matched_releases: 0,
      partial_releases: 0,
      unmatched_releases: 1,
      unchecked_releases: 0,
      releases: [
        {
          release_id: 4010,
          title: "Triple Gap",
          artists: ["Artist 4010"],
          track_count: 2,
          matched_tracks: 0,
          status: "unmatched",
          itunes_collection_id: null,
          itunes_collection_name: null,
          storefront: null,
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
      ],
    });
    const dismissSpy = vi.spyOn(api, "setMediaTriageDismissed").mockResolvedValue({
      release_id: 4010,
      scopes: ["media", "cover", "previews"],
      triage_dismissals: { "4010": ["media", "cover", "previews"] },
    });

    const user = userEvent.setup();
    render(
      <MediaAiQueuePanel items={[relAllThree]} discogsConfigured onOpenRecordStudio={vi.fn()} />,
    );

    const panel = await screen.findByTestId("media-ai-queue-panel");
    const row = await within(panel).findByTestId("media-queue-row-4010");
    const dismissBtn = within(row).getByRole("button", { name: "Dismiss" });
    expect(dismissBtn).toHaveAttribute(
      "title",
      "Mark as lacking metadata (No Discogs Photos, Skip Cover, Skip Previews) — removes from triage & bulk scans without hiding existing art",
    );

    await user.click(dismissBtn);
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(4010, {
        dismissed: true,
        scopes: ["media", "cover", "previews"],
      }),
    );

    // Active count drops to 0 while Dismissed (1) holds all 3 explicit scope pills
    const subFilterGroup = within(panel).getByRole("group", {
      name: "Needs Attention reason filter",
    });
    expect(within(subFilterGroup).getByRole("button", { name: "All (0)" })).toBeInTheDocument();
    await user.click(within(subFilterGroup).getByRole("button", { name: "Dismissed (1)" }));
    const dismissedRow = within(panel).getByTestId("media-dismissed-row-4010");
    expect(within(dismissedRow).getByText("No Discogs Photos")).toBeInTheDocument();
    expect(within(dismissedRow).getByText("Skip Cover")).toBeInTheDocument();
    expect(within(dismissedRow).getByText("Skip Previews")).toBeInTheDocument();
  });

  it("syncs immediately when triage dismissals change from Release Studio overlay via custom event", async () => {
    const relStudio = makeRelease(4020, "Studio Sync Record", false);
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
      ...READY_MEDIA_STATUS,
      triage_dismissals: {},
    });
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 1,
      found_art_count: 1,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      items: [
        {
          release_id: 4020,
          title: "Studio Sync Record",
          artists: ["Artist 4020"],
          cover_image: "https://example.invalid/4020.jpg",
          model_used: "google/gemini-3.5-flash-lite",
          model_short_label: "3.5 Flash-Lite",
          updated_at: "2026-12-29T19:00:00+00:00",
          hidden: false,
          category: "found_art",
          expected_sides: 2,
          matched_sides: 1,
          back_cover_found: false,
          preview_urls: ["/api/covers/4020/media-art/side_1.jpg"],
          back_cover_url: null,
          scanned_targets: ["media"],
        },
      ],
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      ...PREVIEW_STATUS,
      total_releases: 1,
      matched_releases: 1,
      partial_releases: 0,
      unmatched_releases: 0,
      unchecked_releases: 0,
      releases: [
        {
          release_id: 4020,
          title: "Studio Sync Record",
          artists: ["Artist 4020"],
          track_count: 2,
          matched_tracks: 2,
          status: "matched",
          itunes_collection_id: 20,
          itunes_collection_name: "Studio Sync Record",
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: "2026-10-01T00:00:00Z",
        },
      ],
    });

    const user = userEvent.setup();
    render(
      <MediaAiQueuePanel items={[relStudio]} discogsConfigured onOpenRecordStudio={vi.fn()} />,
    );

    const panel = await screen.findByTestId("media-ai-queue-panel");
    expect(await within(panel).findByTestId("media-queue-row-4020")).toBeInTheDocument();
    const subFilterGroup = within(panel).getByRole("group", {
      name: "Needs Attention reason filter",
    });
    expect(within(subFilterGroup).getByRole("button", { name: "All (1)" })).toBeInTheDocument();
    expect(
      within(subFilterGroup).getByRole("button", { name: "Dismissed (0)" }),
    ).toBeInTheDocument();

    // Simulate Release Studio toggling "No Discogs Photos" while MediaAiQueuePanel stays mounted
    notifyTriageDismissalsChanged({ "4020": ["media"] });

    await waitFor(() =>
      expect(within(panel).queryByTestId("media-queue-row-4020")).not.toBeInTheDocument(),
    );
    expect(within(subFilterGroup).getByRole("button", { name: "All (0)" })).toBeInTheDocument();
    expect(
      within(subFilterGroup).getByRole("button", { name: "Dismissed (1)" }),
    ).toBeInTheDocument();

    await user.click(within(subFilterGroup).getByRole("button", { name: "Dismissed (1)" }));
    const dismissedRow = within(panel).getByTestId("media-dismissed-row-4020");
    expect(within(dismissedRow).getByText("No Discogs Photos")).toBeInTheDocument();

    // Simulate Release Studio restoring the release
    notifyTriageDismissalsChanged({});
    await waitFor(() =>
      expect(within(subFilterGroup).getByRole("button", { name: "All (1)" })).toBeInTheDocument(),
    );
    expect(
      within(subFilterGroup).getByRole("button", { name: "Dismissed (0)" }),
    ).toBeInTheDocument();
  });

  it("BulkAiScanWorkbench defaults to 1 primary Scan Missing Artwork CTA with safe defaults and collapsed Advanced… disclosure", async () => {
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_MEDIA_STATUS);
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue(AI_REVIEW);
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue(PREVIEW_STATUS);
    vi.spyOn(api, "previewMediaArtAiAssist").mockResolvedValue({
      model: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      estimated_cost_usd: 0.0032,
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      scope: "missing",
      matching_count: 2,
      skipped_manual: 1,
      skipped_already_scanned: 0,
      skipped_not_applicable: 0,
      skipped_hidden_media: 0,
      skipped_dismissed: 1,
      per_target_matching: { media: 2, back_cover: 2, gatefold: 1, inner_sleeves: 1 },
      coverage: {},
    });
    const startSpy = vi.spyOn(api, "startMediaArtAiAssist").mockResolvedValue({
      ...READY_MEDIA_STATUS,
      ai_running: false,
    });

    const user = userEvent.setup();
    render(
      <MediaAiQueuePanel
        items={[REL_1, REL_2, REL_3]}
        discogsConfigured
        onOpenRecordStudio={vi.fn()}
      />,
    );

    const bar = await screen.findByTestId("media-bulk-scan-bar");
    const advancedBtn = within(bar).getByTestId("bulk-ai-advanced-toggle");
    expect(advancedBtn).toHaveAttribute("aria-expanded", "false");
    expect(within(bar).queryByTestId("media-ai-checklist-bulk")).not.toBeInTheDocument();
    expect(within(bar).queryByRole("group", { name: "Bulk scan scope" })).not.toBeInTheDocument();
    expect(
      within(bar).queryByLabelText("Keep manual picks & custom label crops"),
    ).not.toBeInTheDocument();
    expect(
      within(bar).queryByLabelText("Only vinyl tagged Gatefold / multi-LP"),
    ).not.toBeInTheDocument();

    // Summary shows matching count, cost estimate, and skipped_dismissed even while collapsed
    const preflight = within(bar).getByTestId("bulk-ai-preflight");
    await waitFor(() => expect(preflight).toHaveTextContent(/2 releases to scan/i));
    expect(preflight).toHaveTextContent(/~\$0\.0032/);
    expect(preflight).toHaveTextContent(/1 lacking Discogs photos/i);

    // 1-click Scan Missing Artwork fires safe defaults immediately without opening Advanced…
    await user.click(within(bar).getByRole("button", { name: /Scan Missing Artwork \(2\)/i }));
    await waitFor(() =>
      expect(startSpy).toHaveBeenCalledWith({
        targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
        scope: "missing",
        model: "google/gemini-3.5-flash-lite",
        preserve_manual: true,
        only_gatefold_tagged: false,
      }),
    );

    // Expanding Advanced… reveals all power-user controls, and toggling again collapses them
    await user.click(advancedBtn);
    expect(advancedBtn).toHaveAttribute("aria-expanded", "true");
    expect(within(bar).getByTestId("media-ai-checklist-bulk")).toBeInTheDocument();
    expect(within(bar).getByRole("group", { name: "Bulk scan scope" })).toBeInTheDocument();
    expect(within(bar).getByLabelText("Keep manual picks & custom label crops")).toBeChecked();
    expect(within(bar).getByLabelText("Only vinyl tagged Gatefold / multi-LP")).not.toBeChecked();

    await user.click(advancedBtn);
    expect(advancedBtn).toHaveAttribute("aria-expanded", "false");
    expect(within(bar).queryByTestId("media-ai-checklist-bulk")).not.toBeInTheDocument();
  });
});
