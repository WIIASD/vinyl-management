// @ts-expect-error Vitest runs in Node without @types/node in frontend tsconfig
import { readFileSync } from "node:fs";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import bulkAiScanWorkbenchSource from "../components/BulkAiScanWorkbench.tsx?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import mediaAiQueuePanelSource from "../components/MediaAiQueuePanel.tsx?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import mediaAiTargetChecklistSource from "../components/MediaAiTargetChecklist.tsx?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import mediaArtCircleCropModalSource from "../components/MediaArtCircleCropModal.tsx?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import pressingOverrideEditorSource from "../components/PressingOverrideEditor.tsx?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import pressingStudioDrawerSource from "../components/PressingStudioDrawer.tsx?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import releaseAiScanPanelSource from "../components/ReleaseAiScanPanel.tsx?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import releasePreviewEditorSource from "../components/ReleasePreviewEditor.tsx?raw";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../lib/api";
import { useDialogFocus } from "../lib/useDialogFocus";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import releaseDetailPageSource from "../pages/ReleaseDetailPage.tsx?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import settingsPageSource from "../pages/SettingsPage.tsx?raw";
import { PressingStudioDrawer } from "../components/PressingStudioDrawer";
import { parseVinylPressing } from "../lib/vinylPressing";
import { ReleaseDetailPage } from "../pages/ReleaseDetailPage";
import { SettingsPage } from "../pages/SettingsPage";
import type {
  AppSettings,
  MediaArtSlotsResponse,
  MediaArtStatusResponse,
  ReleaseDetail,
  ResolvePreviewResponse,
  SyncStatus,
} from "../types";

const BASE_DETAIL: ReleaseDetail = {
  instance_id: 1,
  release_id: 901,
  folder_id: 1,
  date_added: "2026-10-01T00:00:00Z",
  rating: 5,
  title: "Velvet Meridian",
  artists: ["Studio Quartet"],
  year: 2026,
  genres: ["Jazz"],
  styles: ["Ambient"],
  labels: [{ name: "Demo Pressing", catno: "DP-9" }],
  formats: [{ name: "Vinyl", qty: "1", text: "Amber", descriptions: ["LP"] }],
  cover_image: "https://example.invalid/cover.jpg",
  thumb: "https://example.invalid/cover.jpg",
  cover_source: "discogs",
  cover_audit: {
    status: "flagged",
    issues: ["low_res"],
    discogs_width: 400,
    discogs_height: 400,
    aspect_ratio: 1,
    likely_vinyl_exclusive: false,
    vinyl_exclusive_reasons: [],
  },
  master_id: null,
  media_condition: null,
  sleeve_condition: null,
  notes_text: null,
  lowest_price: 38,
  num_for_sale: 2,
  price_updated_at: null,
  track_titles: ["Dawn", "Dusk"],
  purchase: null,
  valuation: {
    fallback_value: 38,
    value_source: "marketplace",
    traded_market_value: 38,
    last_known_price: 38,
    gain_usd: null,
    gain_pct: null,
  },
  tracklist: [
    {
      position: "A1",
      title: "Dawn",
      duration: "3:15",
      type: "track",
      preview_url: "https://example.invalid/dawn.m4a",
    },
    {
      position: "B1",
      title: "Dusk",
      duration: "4:02",
      type: "track",
    },
  ],
  identifiers: [],
  community: { have: 20, want: 10, rating: 4.7 },
  videos: [],
  details_fetched_at: "2026-10-01T00:00:00Z",
  synced_at: "2026-10-01T00:00:00Z",
  price_history: [],
  cover_palette: null,
  media_art: {
    labels: [
      "/api/covers/901/media-art/side_a.jpg?v=1",
      "/api/covers/901/media-art/side_b.jpg?v=1",
    ],
    discs: [],
    shells: [],
  },
  media_art_hidden: false,
  media_art_ai_model: "google/gemini-3.5-flash-lite",
};

const READY_STATUS: MediaArtStatusResponse = {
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
  total_releases: 4,
  with_art: 3,
  ai_scanned: 2,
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
};

const SLOTS_RESPONSE: MediaArtSlotsResponse = {
  release_id: 901,
  media_art: BASE_DETAIL.media_art!,
  media_art_hidden: false,
  manual: false,
  slots: [
    {
      slot: 0,
      label: "LP 1 · Side A",
      category: "labels",
      filename: "side_a.jpg",
      url: "/api/covers/901/media-art/side_a.jpg?v=1",
      source_url: "https://i.discogs.com/side_a.jpg",
      cx: 0.5,
      cy: 0.5,
      r: 0.4,
      kind: "round_label_closeup",
    },
    {
      slot: 1,
      label: "LP 1 · Side B",
      category: "labels",
      filename: "side_b.jpg",
      url: "/api/covers/901/media-art/side_b.jpg?v=1",
      source_url: "https://i.discogs.com/side_b.jpg",
      cx: 0.5,
      cy: 0.5,
      r: 0.4,
      kind: "round_label_closeup",
    },
  ],
};

const PREVIEW_TRACKS_RESPONSE: ResolvePreviewResponse = {
  release_id: 901,
  meta: {
    release_id: 901,
    status: "partial",
    provider: "itunes",
    itunes_collection_id: 555,
    itunes_collection_name: "Velvet Meridian LP",
    storefront: "us",
    matched_tracks: 1,
    total_tracks: 2,
    manual: false,
    external_listen_url: null,
    external_listen_label: null,
    checked_at: "2026-10-01T00:00:00Z",
  },
  tracklist: BASE_DETAIL.tracklist,
};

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

function stubDetailApis() {
  vi.spyOn(api, "getRelease").mockResolvedValue(BASE_DETAIL);
  vi.spyOn(api, "getCoverPalette").mockResolvedValue({ release_id: 901, palette: null });
  vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_STATUS);
  vi.spyOn(api, "getReleaseMediaArtAIScanStatus").mockResolvedValue({
    release_id: 901,
    state: "idle",
    phase: "idle",
    model: null,
    targets: [],
    error: null,
    result: null,
  });
  vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(SLOTS_RESPONSE);
  vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue(PREVIEW_TRACKS_RESPONSE);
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
  vi.spyOn(api, "getCoverCandidates").mockResolvedValue({
    release_id: 901,
    query_used: "Velvet Meridian",
    audit: BASE_DETAIL.cover_audit!,
    current_source: "discogs",
    current_cover_url: BASE_DETAIL.cover_image,
    discogs_cover_url: BASE_DETAIL.cover_image,
    candidates: [],
  });
}

describe("PressingStudioDrawer (Option B hybrid)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, "", "/#/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.history.replaceState({}, "", "/#/");
  });

  it("picks, hides and restores the back of LP 2 without reloading the gallery", async () => {
    stubDetailApis();
    const url = "https://i.discogs.com/demo/inner.jpg";
    const empty = { front: null, back: null };
    vi.mocked(api.getRelease).mockResolvedValue({
      ...BASE_DETAIL,
      formats: [{ ...BASE_DETAIL.formats[0], qty: "2" }],
    });
    const gallery = vi.spyOn(api, "getReleaseImages").mockResolvedValue([{ url, thumbnail: url }]);
    const save = vi.spyOn(api, "setInnerSleeve")
      .mockResolvedValueOnce([empty, { ...empty, back: url, back_override: true }])
      .mockResolvedValueOnce([empty, { ...empty, back_override: true }])
      .mockResolvedValueOnce([empty, { ...empty, back: url }]);
    const user = userEvent.setup();
    render(
      <ReleaseDetailPage
        releaseId={901} backLabel="Collection" folders={[]} fields={[]} retailers={[]}
        fxRates={{ USD: 1 }} discogsConfigured onBack={vi.fn()} onSelectRelease={vi.fn()} onChanged={vi.fn()}
      />,
    );
    const studio = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studio).toBeEnabled());
    await user.click(studio);
    const drawer = within(await screen.findByTestId("pressing-studio-drawer"));
    await user.click(drawer.getByRole("tab", { name: "Sleeve" }));
    await user.click(drawer.getByRole("tab", { name: "Inner sleeves" }));
    await user.selectOptions(drawer.getByLabelText("Inner sleeve disc"), "2");
    await user.click(drawer.getByRole("button", { name: "LP 2 inner sleeve back" }));
    await user.click(drawer.getByRole("button", { name: /Choose from Discogs photos/i }));
    await user.click(await screen.findByAltText("Discogs photo 1"));
    expect(save).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Apply Photo" }));
    expect(save).toHaveBeenCalledWith(901, 2, "back", url, false);
    const back = drawer.getByRole("button", { name: "LP 2 inner sleeve back" });
    await waitFor(() => expect(back.querySelector("img")).toHaveAttribute("src", url));
    expect(drawer.getByTestId("inner-sleeve-provenance")).toHaveTextContent(
      /Custom photo selected/i,
    );
    await user.click(drawer.getByText("Remove back"));
    expect(save).toHaveBeenLastCalledWith(901, 2, "back", null, false);
    expect(back.querySelector("img")).toBeNull();
    expect(drawer.queryByTestId("inner-sleeve-provenance")).not.toBeInTheDocument();
    await user.click(drawer.getByText("Use automatic back"));
    expect(save).toHaveBeenLastCalledWith(901, 2, "back", null, true);
    expect(drawer.getByText(/back · Auto/)).toBeInTheDocument();
    expect(drawer.getByTestId("inner-sleeve-provenance")).toHaveTextContent(
      /Matched automatically — pick another photo to change/i,
    );
    expect(gallery).toHaveBeenCalledTimes(1);
  });

  it("opens Sleeve | Discs & Labels | Previews with a real inline preview editor and live refresh", async () => {
    stubDetailApis();
    const rescanSpy = vi.spyOn(api, "rescanMediaArt").mockResolvedValue({
      ...SLOTS_RESPONSE,
      manual: false,
    });
    const searchSpy = vi.spyOn(api, "searchPreviewAlbums").mockResolvedValue({
      query: "Velvet Meridian Studio Quartet",
      storefront: "us",
      candidates: [
        {
          collection_id: 777,
          collection_name: "Velvet Meridian (Deluxe)",
          artist_name: "Studio Quartet",
          track_count: 2,
          release_date: "2026-01-01",
          artwork_url: "https://example.invalid/art.jpg",
          collection_view_url: "https://music.apple.com/album/777",
          storefront: "us",
        },
      ],
    });
    const applySpy = vi.spyOn(api, "applyPreviewAlbum").mockResolvedValue({
      ...PREVIEW_TRACKS_RESPONSE,
      meta: { ...PREVIEW_TRACKS_RESPONSE.meta, matched_tracks: 2, status: "matched" },
      tracklist: [
        BASE_DETAIL.tracklist[0],
        {
          ...BASE_DETAIL.tracklist[1],
          preview_url: "https://example.invalid/dusk.m4a",
        },
      ],
    });
    const extSpy = vi.spyOn(api, "setReleaseExternalListenLink").mockResolvedValue({
      ...PREVIEW_TRACKS_RESPONSE,
      meta: {
        ...PREVIEW_TRACKS_RESPONSE.meta,
        external_listen_url: "https://bandcamp.example/album",
        external_listen_label: "Bandcamp",
      },
    });
    const onChanged = vi.fn();
    const onSelectQueueRelease = vi.fn();
    const onOpenMediaAiQueue = vi.fn();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={onChanged}
        queueReleaseIds={[900, 901, 902]}
        onSelectQueueRelease={onSelectQueueRelease}
        onOpenMediaAiQueue={onOpenMediaAiQueue}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());

    // Manage & Ledger no longer embeds MediaArtSlotsManager, PressingOverrideEditor, or redundant studio callout
    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
    expect(screen.queryByTestId("media-art-slots-manager")).not.toBeInTheDocument();
    expect(screen.queryByTestId("pressing-override-editor")).not.toBeInTheDocument();
    expect(screen.queryByTestId("manage-studio-callout")).not.toBeInTheDocument();
    await user.click(studioBtn);

    // Drawer opens on Discs & Labels with queue stepper + Media & AI Queue button
    const drawer = await screen.findByTestId("pressing-studio-drawer");
    const stepper = within(drawer).getByTestId("studio-queue-stepper");
    expect(stepper).toHaveTextContent("2 / 3");
    await user.click(within(stepper).getByRole("button", { name: "Next queued record" }));
    expect(onSelectQueueRelease).toHaveBeenCalledWith(902, "discs");

    await user.click(within(drawer).getByTestId("studio-open-queue-btn"));
    expect(onOpenMediaAiQueue).toHaveBeenCalledWith("photos");

    // Reopen drawer after navigating away closed it
    await user.click(studioBtn);
    const reopened = await screen.findByTestId("pressing-studio-drawer");

    // Compact 1-click Photo Scan strip (including Keyless CV) lives directly inside Discs & Sleeve
    expect(await within(reopened).findByTestId("media-art-slots-manager")).toBeInTheDocument();
    expect(within(reopened).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();
    await user.click(within(reopened).getByTestId("studio-rescan-cv-button"));
    await waitFor(() => expect(rescanSpy).toHaveBeenCalledWith(901));

    // Switch to Sleeve tab (compact Photo Scan strip remains visible)
    await user.click(within(reopened).getByRole("tab", { name: "Sleeve" }));
    expect(within(reopened).getByTestId("release-ai-scan-panel")).toBeInTheDocument();
    expect(await within(reopened).findByLabelText("Upload cover image")).toBeInTheDocument();

    // Switch to Previews tab and verify REAL inline ReleasePreviewEditor (zero Settings redirect!)
    await user.click(within(reopened).getByRole("tab", { name: "Previews" }));
    expect(within(reopened).queryByTestId("release-ai-scan-panel")).not.toBeInTheDocument();
    expect(await within(reopened).findByTestId("release-preview-editor")).toBeInTheDocument();
    expect(
      within(reopened).queryByRole("button", { name: /Open Track Previews in Media & AI/i }),
    ).not.toBeInTheDocument();
    expect(within(reopened).getByRole("button", { name: /AI Find Missing/i })).toBeInTheDocument();

    // Save external link inline
    const extInput = within(reopened).getByLabelText("External listen link");
    await user.type(extInput, "https://bandcamp.example/album");
    await user.click(within(reopened).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(extSpy).toHaveBeenCalledWith(901, { url: "https://bandcamp.example/album" }),
    );

    // Search and apply Apple Music album inline
    await user.click(within(reopened).getByRole("button", { name: "Search" }));
    await waitFor(() => expect(searchSpy).toHaveBeenCalled());
    await user.click(await within(reopened).findByRole("button", { name: /^(Apply|Fill Smart)$/ }));
    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(901, {
        itunes_collection_id: 777,
        storefront: "us",
        match_mode: expect.stringMatching(/^(smart|ai)$/),
        merge: true,
      }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("handles layered Escape: closes crop modal first, then floating slot panel, then drawer, without closing release page", async () => {
    stubDetailApis();
    const onBack = vi.fn();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={onBack}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);
    await screen.findByTestId("pressing-studio-drawer");

    // Open floating slot panel then Circle Crop modal above it
    await user.click(await screen.findByLabelText("Choose image for LP 1 · Side A"));
    expect(screen.getByTestId("media-art-slot-floating-panel")).toBeInTheDocument();
    await user.click(await screen.findByLabelText("Adjust circle for LP 1 · Side A"));
    expect(screen.getByTestId("media-art-crop-modal")).toBeInTheDocument();

    // First Escape closes crop modal only
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("media-art-crop-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("media-art-slot-floating-panel")).toBeInTheDocument();
    expect(screen.getByTestId("pressing-studio-drawer")).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    // Second Escape closes floating slot panel only
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("media-art-slot-floating-panel")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("pressing-studio-drawer")).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    // Third Escape closes drawer only
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("pressing-studio-drawer")).not.toBeInTheDocument(),
    );
    expect(onBack).not.toHaveBeenCalled();
  });

  it("exits an open floating slot panel immediately when Release Studio begins closing", async () => {
    stubDetailApis();
    const user = userEvent.setup();
    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);
    const drawer = await screen.findByTestId("pressing-studio-drawer");

    await user.click(await screen.findByLabelText("Choose image for LP 1 · Side A"));
    const floatingPanel = screen.getByTestId("media-art-slot-floating-panel");
    expect(floatingPanel).toHaveClass("studio-floating-enter");

    await user.click(within(drawer).getByRole("button", { name: "Close Release Studio" }));
    expect(floatingPanel).toHaveClass("studio-floating-exit", "pointer-events-none");
    expect(floatingPanel.parentElement).toHaveAttribute("aria-hidden", "true");
    await waitFor(() =>
      expect(screen.queryByTestId("media-art-slot-floating-panel")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("pressing-studio-drawer")).not.toBeInTheDocument(),
    );
  });

  it("opens Find Front Cover Online as a floating panel from Sleeve -> Front Cover and exits cleanly on Escape or host close", async () => {
    stubDetailApis();
    const candidatesSpy = vi.mocked(api.getCoverCandidates).mockResolvedValue({
      release_id: 901,
      query_used: "Velvet Meridian Studio Quartet",
      audit: BASE_DETAIL.cover_audit!,
      current_source: "discogs",
      current_cover_url: BASE_DETAIL.cover_image,
      discogs_cover_url: BASE_DETAIL.cover_image,
      candidates: [
        {
          source: "itunes",
          source_url: "https://is1-ssl.mzstatic.com/us/1200x1200bb.jpg",
          preview_url: "https://is1-ssl.mzstatic.com/us/400x400bb.jpg",
          title: "Velvet Meridian (Master)",
          artist: "Studio Quartet",
          width: 1200,
          height: 1200,
          score: 0.94,
          storefront: "US",
        },
      ],
    });
    const user = userEvent.setup();
    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);
    const drawer = await screen.findByTestId("pressing-studio-drawer");

    await user.click(within(drawer).getByRole("tab", { name: "Sleeve" }));
    const onlineTrigger = await within(drawer).findByTestId("front-cover-online-trigger");
    expect(within(drawer).queryByTestId("online-cover-grid")).not.toBeInTheDocument();
    expect(candidatesSpy).not.toHaveBeenCalled();

    // Open popup -> fetches candidates and renders floating panel
    await user.click(onlineTrigger);
    const onlinePanel = await screen.findByTestId("front-cover-online-panel");
    expect(onlinePanel).toHaveClass("studio-floating-enter");
    expect(await within(onlinePanel).findByText("Velvet Meridian (Master)")).toBeInTheDocument();

    // Escape closes only the floating panel, leaving Release Studio open
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("pressing-studio-drawer")).toBeInTheDocument();

    // Reopen popup and close Release Studio -> floating panel exits immediately via OverlayHostProvider
    await user.click(onlineTrigger);
    const reopenedPanel = await screen.findByTestId("front-cover-online-panel");
    expect(reopenedPanel).toHaveClass("studio-floating-enter");
    await user.click(within(drawer).getByRole("button", { name: "Close Release Studio" }));
    expect(reopenedPanel).toHaveClass("studio-floating-exit", "pointer-events-none");
    expect(reopenedPanel.parentElement).toHaveAttribute("aria-hidden", "true");
    await waitFor(() =>
      expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("pressing-studio-drawer")).not.toBeInTheDocument(),
    );
  });

  it("supports ?studio=sleeve|discs|previews|audio deep-linking via App hash routing", async () => {
    stubDetailApis();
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
      items: [BASE_DETAIL],
      facets: {
        genres: [],
        styles: [],
        retailers: [],
        formats: [],
        artists: [],
        series: [],
        folders: [{ folder_id: 1, name: "All", count: 1 }],
        fields: [],
      },
      total: 1,
      price_floor_usd: 2,
    });
    vi.spyOn(api, "getStats").mockResolvedValue({
      total_records: 1,
      records_with_purchase: 0,
      records_missing_purchase: 1,
      records_missing_purchase_date: 0,
      total_cost_usd: 0,
      fallback_value_usd: 38,
      realtime_listings_usd: 38,
      traded_cost_usd: 0,
      traded_market_usd: 0,
      traded_gain_usd: 0,
      traded_gain_pct: 0,
      discogs_min_usd: null,
      discogs_median_usd: null,
      discogs_max_usd: null,
      discogs_value_date: null,
      avg_cost_usd: 0,
      avg_value_usd: 38,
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
      progress: {
        running: false,
        current: 0,
        total: 0,
        silent: false,
        started_at: null,
        message: "",
      },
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

    window.history.replaceState({}, "", "/#/release/901?studio=audio");
    render(<App />);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    const tablist = within(drawer).getByRole("tablist", { name: "Release Studio sections" });
    expect(within(tablist).getAllByRole("tab")).toHaveLength(3);
    expect(within(tablist).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();
    expect(within(drawer).getByRole("tab", { name: "Previews" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await within(drawer).findByTestId("release-preview-editor")).toBeInTheDocument();

    // Deep link ?studio=ai maps cleanly to Discs with the compact 1-click Photo Scan strip
    window.history.replaceState({}, "", "/#/release/901?studio=ai");
    fireEvent(window, new HashChangeEvent("hashchange"));
    await waitFor(() =>
      expect(within(drawer).getByRole("tab", { name: "Discs" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(await within(drawer).findByTestId("release-ai-scan-panel")).toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-ai-scan-button")).toHaveTextContent(
      "Auto-Find Missing Photos",
    );
    expect(within(drawer).getByTestId("studio-rescan-cv-button")).toHaveTextContent("Keyless CV");
    expect(within(drawer).getByTestId("studio-triage-dismiss-toggle")).toHaveTextContent(
      "No Discogs Photos",
    );

    // Sleeve tab shows the compact strip directly and removes old tab-teleporting "Find with AI →" banners
    const user = userEvent.setup();
    await user.click(within(drawer).getByRole("tab", { name: "Sleeve" }));
    expect(within(drawer).getByTestId("release-ai-scan-panel")).toBeInTheDocument();
    await user.click(within(drawer).getByRole("tab", { name: "Back Cover" }));
    expect(within(drawer).queryByTestId("sleeve-back-find-ai-btn")).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole("tab", { name: "Gatefold" }));
    expect(within(drawer).queryByTestId("sleeve-gatefold-find-ai-btn")).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole("tab", { name: "Inner sleeves" }));
    expect(within(drawer).queryByTestId("sleeve-inner-find-ai-btn")).not.toBeInTheDocument();
  });

  it("renders compact Defaults and inline MediaAiQueuePanel in Settings -> Media & AI", async () => {
    vi.spyOn(api, "getShowcaseStatus").mockResolvedValue({
      enabled: false,
      bundle_synced: false,
      record_count: 0,
      cover_count: 0,
      last_exported_at: null,
      last_error: null,
    });
    vi.spyOn(api, "getTriageStatus").mockResolvedValue({ llm_configured: true, llm_model: "gemini" });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_STATUS);
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 0,
      found_art_count: 0,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      items: [],
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      total_releases: 1,
      matched_releases: 0,
      partial_releases: 1,
      unmatched_releases: 0,
      unchecked_releases: 0,
      total_tracks: 2,
      matched_tracks: 1,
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
      releases: [],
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

    vi.spyOn(api, "previewMediaArtAiAssist").mockResolvedValue({
      model: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      estimated_cost_usd: 0.0016,
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      scope: "missing",
      matching_count: 1,
      skipped_manual: 0,
      skipped_already_scanned: 0,
      skipped_not_applicable: 0,
      skipped_hidden_media: 0,
      per_target_matching: { media: 1, back_cover: 1, gatefold: 1, inner_sleeves: 1 },
      coverage: {},
    });
    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        items={[BASE_DETAIL]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        onOpenRecordStudio={vi.fn()}
        activeSubTab="media"
      />,
    );

    const defaults = await screen.findByTestId("settings-media-defaults-section");
    expect(within(defaults).getByText("Defaults")).toBeInTheDocument();
    expect(within(defaults).queryByLabelText("Discogs Photo Vision model")).not.toBeInTheDocument();
    expect(await within(defaults).findByTestId("media-ai-config-summary")).toHaveTextContent(
      "Vision: 3.5 Flash-Lite",
    );
    const panel = await screen.findByTestId("media-ai-queue-panel");
    expect(
      await within(panel).findByRole("button", { name: /(Scan Missing Artwork|Start AI Scan) \(1\)/i }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("release-preview-editor")).not.toBeInTheDocument();
  });

  it("deduplicates AI model label, toggles sheet expand, and guards unsaved DRAFT changes on queue stepping", async () => {
    stubDetailApis();
    const saveSpy = vi.spyOn(api, "upsertPressingOverride").mockResolvedValue({
      release_id: 901,
      override: {
        release_id: 901,
        packaging: "2lp",
        discs: [
          {
            label: "Amber",
            finish: "solid",
            base: "#151619",
            secondary: "#2a2d33",
            tertiary: null,
            label_color: null,
            front_image: null,
            back_image: null,
            single_sided: false,
            front_art_mode: null,
            back_art_mode: null,
          },
        ],
        updated_at: "2026-12-30T10:00:00Z",
      },
    });
    const onSelectQueueRelease = vi.fn();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        queueReleaseIds={[900, 901, 902]}
        onSelectQueueRelease={onSelectQueueRelease}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    // Compact Photo Scan strip uses configured global model (no per-run model dropdown) while keeping Keyless CV
    expect(within(drawer).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();
    expect(within(drawer).queryByLabelText("AI scan model")).not.toBeInTheDocument();
    expect(await within(drawer).findByTestId("studio-rescan-cv-button")).toBeInTheDocument();

    // Sheet opens expanded full-screen by default on mobile/portrait; toggle collapses and re-expands
    const expandBtn = within(drawer).getByTestId("studio-sheet-expand-btn");
    const scrim = screen.getByTestId("studio-sheet-scrim");
    expect(drawer).toHaveAttribute("data-sheet-expanded", "true");
    expect(drawer).toHaveClass("h-[100dvh]", "rounded-none", "border-t-0", "lg:h-auto", "lg:top-[var(--app-header-h,72px)]");
    expect(scrim).toHaveAttribute("aria-hidden", "true");
    expect(scrim).toHaveAttribute("tabindex", "-1");
    expect(scrim).toHaveClass("opacity-0", "pointer-events-none");
    expect(expandBtn).toHaveAttribute("aria-expanded", "true");
    expect(expandBtn).toHaveAttribute("aria-label", "Compact sheet");
    await user.click(expandBtn);
    expect(drawer).toHaveAttribute("data-sheet-expanded", "false");
    expect(drawer).toHaveClass("h-[57dvh]", "rounded-t-[4px]", "border-t");
    expect(scrim).not.toHaveAttribute("aria-hidden");
    expect(scrim).not.toHaveAttribute("tabindex");
    expect(scrim).toHaveClass("pointer-events-auto");
    expect(expandBtn).toHaveAttribute("aria-expanded", "false");
    expect(expandBtn).toHaveAttribute("aria-label", "Expand sheet");
    await user.click(expandBtn);
    expect(drawer).toHaveAttribute("data-sheet-expanded", "true");
    expect(drawer).toHaveClass("h-[100dvh]", "rounded-none", "border-t-0");
    expect(expandBtn).toHaveAttribute("aria-expanded", "true");
    expect(expandBtn).toHaveAttribute("aria-label", "Compact sheet");

    // Dirty the pressing override draft via the collapsible Edit Vinyl Color / Finish expander
    await user.click(within(drawer).getByTestId("studio-pressing-expander-btn"));
    await user.click(within(drawer).getByRole("button", { name: "2LP" }));
    expect(within(drawer).getByTestId("studio-draft-pill")).toBeInTheDocument();

    // Stepping Next triggers unsaved confirmation banner instead of silently discarding
    const stepper = within(drawer).getByTestId("studio-queue-stepper");
    await user.click(within(stepper).getByRole("button", { name: "Next queued record" }));
    const banner = await within(drawer).findByTestId("studio-unsaved-banner");
    expect(onSelectQueueRelease).not.toHaveBeenCalled();

    // Cancel keeps draft and stays put
    await user.click(within(banner).getByRole("button", { name: "Cancel" }));
    expect(within(drawer).queryByTestId("studio-unsaved-banner")).not.toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-draft-pill")).toBeInTheDocument();

    // Save & Continue persists draft (even while switched to Sleeve tab!) and advances
    await user.click(within(drawer).getByRole("tab", { name: "Sleeve" }));
    await user.click(within(stepper).getByRole("button", { name: "Next queued record" }));
    const bannerAgain = await within(drawer).findByTestId("studio-unsaved-banner");
    await user.click(within(bannerAgain).getByRole("button", { name: "Save & Continue" }));
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onSelectQueueRelease).toHaveBeenCalledWith(902, "sleeve"));

    // Discard & Continue clears draft and advances without saving
    await user.click(within(drawer).getByRole("tab", { name: "Discs" }));
    const expanderAgain = within(drawer).getByTestId("studio-pressing-expander-btn");
    if (expanderAgain.getAttribute("aria-expanded") !== "true") {
      await user.click(expanderAgain);
    }
    await user.click(within(drawer).getByRole("button", { name: "3LP" }));
    await user.click(within(stepper).getByRole("button", { name: "Previous queued record" }));
    const discardBanner = await within(drawer).findByTestId("studio-unsaved-banner");
    await user.click(within(discardBanner).getByRole("button", { name: "Discard & Continue" }));
    expect(onSelectQueueRelease).toHaveBeenLastCalledWith(900, "discs");
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(within(drawer).queryByTestId("studio-draft-pill")).not.toBeInTheDocument();
  });

  it("hides AI Find Missing in Previews tab when llm_configured is false", async () => {
    stubDetailApis();
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
      ...READY_STATUS,
      llm_configured: false,
    });
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    await user.click(within(drawer).getByRole("tab", { name: "Previews" }));
    expect(await within(drawer).findByTestId("release-preview-editor")).toBeInTheDocument();
    expect(
      within(drawer).queryByRole("button", { name: /AI Find Missing|AI Find All/i }),
    ).not.toBeInTheDocument();
  });

  it("closes PressingStudioDrawer when ?studio= is stripped from the hash on the same releaseId", async () => {
    stubDetailApis();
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
      items: [BASE_DETAIL],
      facets: {
        genres: [],
        styles: [],
        retailers: [],
        formats: [],
        artists: [],
        series: [],
        folders: [{ folder_id: 1, name: "All", count: 1 }],
        fields: [],
      },
      total: 1,
      price_floor_usd: 2,
    });
    vi.spyOn(api, "getStats").mockResolvedValue({
      total_records: 1,
      records_with_purchase: 0,
      records_missing_purchase: 1,
      records_missing_purchase_date: 0,
      total_cost_usd: 0,
      fallback_value_usd: 38,
      realtime_listings_usd: 38,
      traded_cost_usd: 0,
      traded_market_usd: 0,
      traded_gain_usd: 0,
      traded_gain_pct: 0,
      discogs_min_usd: null,
      discogs_median_usd: null,
      discogs_max_usd: null,
      discogs_value_date: null,
      avg_cost_usd: 0,
      avg_value_usd: 38,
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
      progress: {
        running: false,
        current: 0,
        total: 0,
        silent: false,
        started_at: null,
        message: "",
      },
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

    window.history.replaceState({}, "", "/#/release/901?studio=discs");
    render(<App />);

    expect(await screen.findByTestId("pressing-studio-drawer")).toBeInTheDocument();

    // Simulate Browser Back stripping ?studio= on the same releaseId
    window.history.replaceState({}, "", "/#/release/901");
    fireEvent(window, new HashChangeEvent("hashchange"));

    await waitFor(() =>
      expect(screen.queryByTestId("pressing-studio-drawer")).not.toBeInTheDocument(),
    );
  });

  it("keeps live model pill bound to saved settings until Save Settings and deduplicates keyless copy", async () => {
    vi.spyOn(api, "getShowcaseStatus").mockResolvedValue({
      enabled: false,
      bundle_synced: false,
      record_count: 0,
      cover_count: 0,
      last_exported_at: null,
      last_error: null,
    });
    vi.spyOn(api, "getTriageStatus").mockResolvedValue({ llm_configured: true, llm_model: "gemini" });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
      ...READY_STATUS,
      available_models: [
        ...READY_STATUS.available_models,
        {
          id: "openai/gpt-5-mini",
          label: "GPT-5 Mini",
          short_label: "GPT-5 Mini",
          tier: "alt",
          hint: "Alternative",
        },
      ],
    });
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 0,
      found_art_count: 0,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      items: [],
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
      releases: [],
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
    const user = userEvent.setup();

    const { unmount } = render(
      <SettingsPage
        syncStatus={{
          ...BASE_SYNC_STATUS,
          settings: { ...BASE_SETTINGS, media_art_ai_model: "google/gemini-3.5-flash-lite" },
        }}
        runs={[]}
        items={[BASE_DETAIL]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        onOpenRecordStudio={vi.fn()}
        activeSubTab="media"
      />,
    );

    const summary = await screen.findByTestId("media-ai-config-summary");
    expect(summary).toHaveTextContent("Vision: 3.5 Flash-Lite");
    expect(screen.getByTestId("media-queue-model-pill")).toHaveTextContent("3.5 Flash-Lite");
    await user.click(screen.getByRole("checkbox", { name: /Use label, disc, tape-shell/i }));
    expect(screen.getByRole("button", { name: "Discard" })).toHaveClass("uppercase");
    unmount();

    // Keyless mode has single callout in Defaults, no redundant "Keyless Mode" badge
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
      ...READY_STATUS,
      llm_configured: false,
    });
    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        items={[BASE_DETAIL]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        onOpenRecordStudio={vi.fn()}
        activeSubTab="media"
      />,
    );
    const defaults = await screen.findByTestId("settings-media-defaults-section");
    expect(within(defaults).queryByText("Keyless Mode")).not.toBeInTheDocument();
    expect(within(defaults).getByText(/to unlock Vision AI scanning/i)).toHaveTextContent(
      "LLM_API_KEY",
    );
    expect(screen.getByTestId("media-bulk-scan-bar")).not.toHaveTextContent("LLM_API_KEY");
  });

  it("uses only valid Tailwind v3 opacity steps in Option A Studio and Media & AI files", () => {
    const optionAFiles: Array<[string, string]> = [
      ["components/PressingStudioDrawer.tsx", pressingStudioDrawerSource],
      ["components/PressingOverrideEditor.tsx", pressingOverrideEditorSource],
      ["components/MediaAiQueuePanel.tsx", mediaAiQueuePanelSource],
      ["components/MediaAiTargetChecklist.tsx", mediaAiTargetChecklistSource],
      ["components/ReleaseAiScanPanel.tsx", releaseAiScanPanelSource],
      ["components/BulkAiScanWorkbench.tsx", bulkAiScanWorkbenchSource],
      ["components/MediaArtCircleCropModal.tsx", mediaArtCircleCropModalSource],
      ["components/ReleasePreviewEditor.tsx", releasePreviewEditorSource],
      ["pages/SettingsPage.tsx", settingsPageSource],
      ["pages/ReleaseDetailPage.tsx", releaseDetailPageSource],
    ];
    const deadOpacityRe =
      /(?:bg|text|border|ring|from|to|via|divide|placeholder|outline|decoration|fill|stroke|shadow|accent|caret)-[^\s"'`]+\/(?:8|12|16|18|22|24|28|32|36|38|42|48|52|62|68|72|78|82|88|92)(?=[\s"'`]|$)/g;
    const hits: string[] = [];
    for (const [rel, content] of optionAFiles) {
      const matches = content.match(deadOpacityRe) ?? [];
      if (matches.length > 0) {
        hits.push(`${rel}: ${matches.join(", ")}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("useDialogFocus skips display:none and visibility:hidden controls", async () => {
    function FocusHarness() {
      const ref = useRef<HTMLDivElement | null>(null);
      useDialogFocus(true, ref);
      return (
        <div ref={ref} tabIndex={-1} data-testid="focus-dialog">
          <button type="button" style={{ display: "none" }}>
            Hidden Expand
          </button>
          <button type="button" style={{ visibility: "hidden" }}>
            Invisible Button
          </button>
          <button type="button">Visible Close</button>
        </div>
      );
    }

    render(<FocusHarness />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Visible Close" })).toHaveFocus(),
    );
  });

  it("guards Media & AI Queue → with unsaved banner, clears banner on Escape, and shows API errors inside drawer", async () => {
    stubDetailApis();
    vi.spyOn(api, "upsertPressingOverride").mockRejectedValue(new Error("Server rejected save"));
    const onOpenMediaAiQueue = vi.fn();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        onOpenMediaAiQueue={onOpenMediaAiQueue}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    // Dirty the pressing override draft via the Edit Vinyl Color / Finish expander
    await user.click(within(drawer).getByTestId("studio-pressing-expander-btn"));
    await user.click(within(drawer).getByRole("button", { name: "2LP" }));
    expect(within(drawer).getByTestId("studio-draft-pill")).toBeInTheDocument();

    // Clicking Media & AI Queue → opens unsaved confirmation banner instead of leaving immediately
    await user.click(within(drawer).getByTestId("studio-open-queue-btn"));
    expect(await within(drawer).findByTestId("studio-unsaved-banner")).toBeInTheDocument();
    expect(onOpenMediaAiQueue).not.toHaveBeenCalled();

    // Escape clears the banner only, leaving the drawer open with the draft intact
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(within(drawer).queryByTestId("studio-unsaved-banner")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("pressing-studio-drawer")).toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-draft-pill")).toBeInTheDocument();

    // Save failure surfaces inline role="alert" inside the drawer
    await user.click(within(drawer).getByRole("button", { name: "Save Pressing Override" }));
    const inlineAlert = await within(drawer).findByTestId("studio-inline-error");
    expect(inlineAlert).toHaveAttribute("role", "alert");
    expect(inlineAlert).toHaveTextContent("Server rejected save");

    // Dismissing the alert clears it
    await user.click(within(inlineAlert).getByRole("button", { name: "Dismiss error" }));
    await waitFor(() =>
      expect(within(drawer).queryByTestId("studio-inline-error")).not.toBeInTheDocument(),
    );

    // Discard & Continue from Media & AI Queue → clears draft and invokes callback
    await user.click(within(drawer).getByTestId("studio-open-queue-btn"));
    const banner = await within(drawer).findByTestId("studio-unsaved-banner");
    await user.click(within(banner).getByRole("button", { name: "Discard & Continue" }));
    expect(onOpenMediaAiQueue).toHaveBeenCalledWith("photos");
  });

  it("confirms before discarding dirty Settings on Open in Studio → and omits dash when model hint is empty", async () => {
    vi.spyOn(api, "getShowcaseStatus").mockResolvedValue({
      enabled: false,
      bundle_synced: false,
      record_count: 0,
      cover_count: 0,
      last_exported_at: null,
      last_error: null,
    });
    vi.spyOn(api, "getTriageStatus").mockResolvedValue({ llm_configured: true, llm_model: "gemini" });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
      ...READY_STATUS,
      available_models: [
        {
          id: "google/gemini-3.5-flash-lite",
          label: "Gemini 3.5 Flash-Lite",
          short_label: "3.5 Flash-Lite",
          tier: "recommended",
          hint: "",
        },
        {
          id: "openai/gpt-5-mini",
          label: "GPT-5 Mini",
          short_label: "GPT-5 Mini",
          tier: "alt",
          hint: "Alternative",
        },
      ],
    });
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 0,
      found_art_count: 0,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      items: [],
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
      total_releases: 1,
      matched_releases: 0,
      partial_releases: 1,
      unmatched_releases: 0,
      unchecked_releases: 0,
      total_tracks: 2,
      matched_tracks: 1,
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
      releases: [],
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
    const onOpenRecordStudio = vi.fn();
    const user = userEvent.setup();

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        items={[BASE_DETAIL]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        onOpenRecordStudio={onOpenRecordStudio}
        activeSubTab="media"
      />,
    );

    const summary = await screen.findByTestId("media-ai-config-summary");
    expect(summary).toHaveTextContent("Vision: 3.5 Flash-Lite");
    expect(summary).not.toHaveTextContent("—");

    // Make Settings dirty via media_art_enabled toggle, then click Open in Studio →
    await user.click(screen.getByRole("checkbox", { name: /Use label, disc, tape-shell/i }));
    expect(screen.getByTestId("settings-sticky-save-bar")).toBeInTheDocument();

    const row = await screen.findByTestId("media-queue-row-901");
    await user.click(within(row).getByRole("button", { name: "Fix Cover →" }));
    const confirmDialog = await screen.findByRole("dialog");
    expect(confirmDialog).toHaveTextContent("Discard unsaved settings?");
    expect(onOpenRecordStudio).not.toHaveBeenCalled();

    // Cancel preserves dirty state
    await user.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("settings-sticky-save-bar")).toBeInTheDocument();

    // Confirm discards and calls onOpenRecordStudio
    await user.click(within(row).getByRole("button", { name: "Fix Cover →" }));
    const confirmAgain = await screen.findByRole("dialog");
    await user.click(within(confirmAgain).getByRole("button", { name: "Discard & Open Studio" }));
    expect(onOpenRecordStudio).toHaveBeenCalledWith(901, "sleeve", [901]);
  });

  it("shows single studio-inline-error (hiding page-level alert) when Studio API fails", async () => {
    stubDetailApis();
    vi.spyOn(api, "upsertPressingOverride").mockRejectedValue(new Error("Studio save failed"));
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    await user.click(within(drawer).getByTestId("studio-pressing-expander-btn"));
    await user.click(within(drawer).getByRole("button", { name: "2LP" }));
    await user.click(within(drawer).getByRole("button", { name: "Save Pressing Override" }));

    await waitFor(() => {
      const alerts = screen.getAllByRole("alert");
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toHaveAttribute("data-testid", "studio-inline-error");
      expect(alerts[0]).toHaveTextContent("Studio save failed");
    });
  });

  it("renders Media & AI Queue inline with eyebrow when !showQueueStepper and with stepper row when showQueueStepper", async () => {
    stubDetailApis();
    const user = userEvent.setup();

    const { unmount } = render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        onOpenMediaAiQueue={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    const inlineQueueBtn = within(drawer).getByTestId("studio-open-queue-btn");
    expect(within(drawer).queryByTestId("studio-queue-stepper")).not.toBeInTheDocument();
    expect(inlineQueueBtn.parentElement).toHaveTextContent("Release Studio");
    unmount();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        queueReleaseIds={[900, 901, 902]}
        onSelectQueueRelease={vi.fn()}
        onOpenMediaAiQueue={vi.fn()}
      />,
    );

    const studioBtn2 = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn2).toBeEnabled());
    await user.click(studioBtn2);

    const drawer2 = await screen.findByTestId("pressing-studio-drawer");
    const stepper = within(drawer2).getByTestId("studio-queue-stepper");
    const stepperQueueBtn = within(drawer2).getByTestId("studio-open-queue-btn");
    expect(stepper.parentElement).toContainElement(stepperQueueBtn);
    expect(stepper.parentElement).not.toHaveTextContent("Release Studio");
  });

  it("confirms before discarding unsaved pressing draft on top-nav tab click in App", async () => {
    stubDetailApis();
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
      items: [BASE_DETAIL],
      facets: {
        genres: [],
        styles: [],
        retailers: [],
        formats: [],
        artists: [],
        series: [],
        folders: [{ folder_id: 1, name: "All", count: 1 }],
        fields: [],
      },
      total: 1,
      price_floor_usd: 2,
    });
    vi.spyOn(api, "getStats").mockResolvedValue({
      total_records: 1,
      records_with_purchase: 0,
      records_missing_purchase: 1,
      records_missing_purchase_date: 0,
      total_cost_usd: 0,
      fallback_value_usd: 38,
      realtime_listings_usd: 38,
      traded_cost_usd: 0,
      traded_market_usd: 0,
      traded_gain_usd: 0,
      traded_gain_pct: 0,
      discogs_min_usd: null,
      discogs_median_usd: null,
      discogs_max_usd: null,
      discogs_value_date: null,
      avg_cost_usd: 0,
      avg_value_usd: 38,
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
      progress: {
        running: false,
        current: 0,
        total: 0,
        silent: false,
        started_at: null,
        message: "",
      },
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

    const user = userEvent.setup();
    window.history.replaceState({}, "", "/#/release/901?studio=discs");
    render(<App />);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    await user.click(within(drawer).getByTestId("studio-pressing-expander-btn"));
    await user.click(within(drawer).getByRole("button", { name: "2LP" }));
    expect(within(drawer).getByTestId("studio-draft-pill")).toBeInTheDocument();

    // Clicking top-nav Portfolio shows ConfirmDialog instead of silently discarding
    const header = document.querySelector("header")!;
    await user.click(within(header).getByRole("button", { name: "Portfolio" }));
    const confirmDialog = await screen.findByRole("dialog", { name: "" }).catch(() =>
      screen.getByText("Discard unsaved pressing changes?").closest('[role="dialog"]') as HTMLElement,
    );
    expect(confirmDialog).toHaveTextContent("Discard unsaved pressing changes?");

    // Cancel keeps user on release with draft intact
    await user.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByText("Discard unsaved pressing changes?")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("pressing-studio-drawer")).toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-draft-pill")).toBeInTheDocument();
    expect(window.location.hash).toContain("#/release/901");

    // Discard & Leave navigates to Portfolio and clears the draft guard
    await user.click(within(header).getByRole("button", { name: "Portfolio" }));
    const confirmAgain = (await screen.findByText("Discard unsaved pressing changes?")).closest(
      '[role="dialog"]',
    ) as HTMLElement;
    await user.click(within(confirmAgain).getByRole("button", { name: "Discard & Leave" }));
    await waitFor(() =>
      expect(screen.queryByTestId("pressing-studio-drawer")).not.toBeInTheDocument(),
    );
    expect(window.location.hash).toBe("#/stats");
  });

  it("includes Studio puck clearance rules for desktop top-right and mobile expanded sheet", () => {
    const indexCssSource = readFileSync("src/index.css", "utf8");
    const tailwindConfigSource = readFileSync("tailwind.config.js", "utf8");
    expect(indexCssSource).toMatch(
      /body\[data-studio-open="true"\]\s+\[data-testid="floating-vinyl-puck"\]\[data-corner="top-right"\]\[data-dragging="false"\]\s*\{[^}]*margin-top:\s*max\(0px,\s*calc\(var\(--app-header-h,\s*72px\)\s*\+\s*32px\)\)/,
    );
    expect(indexCssSource).toMatch(
      /body\[data-studio-open="true"\]\[data-studio-sheet="expanded"\]\s+\[data-testid="floating-vinyl-puck"\]\[data-corner\^="bottom-"\]\[data-dragging="false"\]\s*\{[^}]*opacity:\s*0\s*!important;[^}]*visibility:\s*hidden;[^}]*pointer-events:\s*none;/,
    );
    expect(indexCssSource).toMatch(
      /body\[data-studio-open="true"\]\[data-studio-sheet="expanded"\]\s+\[data-testid="floating-vinyl-puck"\]\[data-corner\^="top-"\]\[data-dragging="false"\]\s*\{[^}]*opacity:\s*0\s*!important;[^}]*visibility:\s*hidden;[^}]*pointer-events:\s*none;/,
    );
    expect(tailwindConfigSource).toContain("!./src/__tests__/**");
  });

  it("renders Discs tab directly without nested sub-tabs, supports compact Disc Art toggle + AI Auto-Crop All, and expands Edit Vinyl Color / Finish on click", async () => {
    stubDetailApis();
    let currentHidden = false;
    vi.spyOn(api, "setMediaArtHidden").mockImplementation(async (_id, hidden) => {
      currentHidden = hidden;
      return {
        release_id: 901,
        media_art: BASE_DETAIL.media_art ?? null,
        media_art_hidden: currentHidden,
      };
    });
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(within(drawer).queryByTestId("discs-sub-tabs")).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("discs-open-ai-scan-link")).not.toBeInTheDocument();
    expect(within(drawer).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();

    const displayCard = within(drawer).getByTestId("studio-art-display-card");
    expect(within(displayCard).getByText("Disc Art")).toBeInTheDocument();
    expect(within(displayCard).getByTestId("studio-ai-autocrop-button")).toBeInTheDocument();
    expect(await within(drawer).findByTestId("media-art-slots-manager")).toBeInTheDocument();

    // Edit Vinyl Color / Finish expander is collapsed by default
    const expanderBtn = within(drawer).getByTestId("studio-pressing-expander-btn");
    expect(expanderBtn).toHaveAttribute("aria-expanded", "false");
    expect(within(drawer).queryByTestId("pressing-override-editor")).not.toBeInTheDocument();

    // Switch to Drawn Art -> hides slots & AI Auto-Crop All while keeping Photo Scan strip accessible
    await user.click(within(displayCard).getByRole("button", { name: "Drawn Art" }));
    await waitFor(() =>
      expect(within(displayCard).getByRole("button", { name: "Drawn Art" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    expect(within(displayCard).getByTestId("studio-drawn-art-note")).toBeInTheDocument();
    expect(within(drawer).queryByTestId("media-art-slots-manager")).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("studio-ai-autocrop-button")).not.toBeInTheDocument();
    expect(within(drawer).getByTestId("release-ai-scan-panel")).toBeInTheDocument();

    // Clicking Edit Vinyl Color / Finish reveals PressingOverrideEditor inline
    await user.click(expanderBtn);
    expect(expanderBtn).toHaveAttribute("aria-expanded", "true");
    expect(within(drawer).getByTestId("pressing-override-editor")).toBeInTheDocument();
  });

  it("shows Custom/Draft pill on Edit Vinyl Color / Finish expander, stays collapsed by default, auto-expands with draft, and resets on release change", async () => {
    stubDetailApis();
    const overrideDetail: ReleaseDetail = {
      ...BASE_DETAIL,
      pressing_override: {
        release_id: 901,
        packaging: "2lp",
        discs: [
          {
            label: "Amber",
            finish: "solid",
            base: "#d6a054",
            secondary: "#2a2d33",
            tertiary: null,
            label_color: null,
            front_image: null,
            back_image: null,
            single_sided: false,
            front_art_mode: null,
            back_art_mode: null,
          },
        ],
        updated_at: "2026-12-30T10:00:00Z",
      },
    };
    vi.mocked(api.getRelease).mockImplementation(async (id) =>
      id === 901 ? overrideDetail : { ...BASE_DETAIL, release_id: id, pressing_override: null },
    );
    const user = userEvent.setup();

    const { rerender, unmount } = render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    const expander = within(drawer).getByTestId("studio-pressing-expander-btn");
    expect(expander).toHaveAttribute("aria-expanded", "false");
    expect(within(expander).getByTestId("studio-pressing-status-pill")).toHaveTextContent(
      "Custom",
    );
    await user.click(expander);
    expect(expander).toHaveAttribute("aria-expanded", "true");
    expect(within(drawer).getByTestId("pressing-override-editor")).toBeInTheDocument();

    rerender(
      <ReleaseDetailPage
        releaseId={905}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    const studioBtn2 = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn2).toBeEnabled());
    await user.click(studioBtn2);
    const drawer2 = await screen.findByTestId("pressing-studio-drawer");
    const expander2 = within(drawer2).getByTestId("studio-pressing-expander-btn");
    expect(expander2).toHaveAttribute("aria-expanded", "false");
    expect(within(expander2).queryByTestId("studio-pressing-status-pill")).not.toBeInTheDocument();
    unmount();

    // Auto-expands and shows Draft pill when draftPressing exists
    render(
      <PressingStudioDrawer
        open
        initialTab="discs"
        onClose={vi.fn()}
        release={BASE_DETAIL}
        detail={BASE_DETAIL}
        coverSrc={BASE_DETAIL.cover_image ?? null}
        pressing={parseVinylPressing(BASE_DETAIL.formats)}
        mediaArtStatus={READY_STATUS}
        discogsConfigured
        savingMediaArt={false}
        onToggleMediaArt={vi.fn()}
        slotsRefreshKey="k1"
        onMediaArtUpdated={vi.fn()}
        draftPressing={overrideDetail.pressing_override!}
        onDraftPressingChange={vi.fn()}
        onPressingSaved={vi.fn()}
        onPressingReset={vi.fn()}
        onCoverUpdated={vi.fn()}
        onBackCoverChange={vi.fn()}
        onGatefoldChange={vi.fn()}
        onInnerSleevesChange={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );
    const draftDrawer = await screen.findByTestId("pressing-studio-drawer");
    const draftExpander = within(draftDrawer).getByTestId("studio-pressing-expander-btn");
    expect(draftExpander).toHaveAttribute("aria-expanded", "true");
    expect(within(draftExpander).getByTestId("studio-pressing-status-pill")).toHaveTextContent(
      "Draft",
    );
    expect(within(draftDrawer).getByTestId("pressing-override-editor")).toBeInTheDocument();
  });

  it("keeps disc-focus-panel rendered on lg+ when Studio is open and keeps Flip / Put disc back in the stage controls", async () => {
    stubDetailApis();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);
    await screen.findByTestId("pressing-studio-drawer");

    // Pull out LP 1 via swatch/stage control
    const pullBtn = screen.getByRole("button", { name: "Highlight LP 1: Amber" });
    await user.click(pullBtn);

    const focusPanel = await screen.findByTestId("disc-focus-panel");
    // Parent right-gatefold wrapper must remain visible on lg+ (not unconditional "hidden")
    expect(focusPanel.parentElement?.className).toContain("lg:flex");
    expect(focusPanel.parentElement?.className).not.toBe("hidden");

    // Flip / put-back stay reachable from the stage controls while Studio is open
    const discControls = within(screen.getByTestId("stage-controls-disc"));
    expect(discControls.getByRole("button", { name: "Flip to Side B" })).toBeInTheDocument();
    expect(discControls.getByRole("button", { name: "Put disc back" })).toBeInTheDocument();
    expect(
      within(focusPanel).queryByRole("button", { name: /Flip to|Put disc back/i }),
    ).not.toBeInTheDocument();

    // Mobile disc tracklist sheet must NOT stack behind Studio bottom sheet
    expect(screen.queryByTestId("mobile-disc-tracklist-sheet")).not.toBeInTheDocument();
  });

  it("applies enter/exit animation classes when opening and closing PressingStudioDrawer", async () => {
    stubDetailApis();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(drawer).toHaveClass("studio-drawer-enter");
    expect(drawer).not.toHaveClass("studio-drawer-exit");

    // Closing starts exit animation with aria-hidden + pointer-events-none, then unmounts
    await user.click(within(drawer).getByRole("button", { name: "Close Release Studio" }));
    expect(drawer).toHaveClass("studio-drawer-exit");
    expect(drawer).toHaveClass("pointer-events-none");
    expect(drawer.parentElement).toHaveAttribute("aria-hidden", "true");
    await waitFor(() =>
      expect(screen.queryByTestId("pressing-studio-drawer")).not.toBeInTheDocument(),
    );
  });

  it("adapts Release Studio for CD/Optical releases with Disc Art tab, Back Cover only, Disc Artwork Slots, and no vinyl editor unless overridden", async () => {
    const cdDetail: ReleaseDetail = {
      ...BASE_DETAIL,
      release_id: 902,
      title: "Glass Signal CD",
      formats: [{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }],
      media_art: {
        labels: [],
        discs: ["/api/covers/902/media-art/disc_1.jpg?v=1"],
        shells: [],
      },
      media_art_hidden: false,
      pressing_override: null,
    };
    const cdSlots: MediaArtSlotsResponse = {
      release_id: 902,
      media_art: cdDetail.media_art!,
      media_art_hidden: false,
      manual: false,
      slots: [
        {
          slot: 0,
          label: "CD 1",
          category: "discs",
          filename: "disc_1.jpg",
          url: "/api/covers/902/media-art/disc_1.jpg?v=1",
          source_url: "https://i.discogs.com/disc_1.jpg",
          cx: 0.5,
          cy: 0.5,
          r: 0.45,
          kind: "disc_face",
        },
      ],
    };
    stubDetailApis();
    vi.spyOn(api, "getRelease").mockResolvedValue(cdDetail);
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(cdSlots);
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={902}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    expect(studioBtn).toHaveTextContent("Release Studio");
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(drawer).toHaveAttribute("aria-label", "Release Studio");
    const tablist = within(drawer).getByRole("tablist", { name: "Release Studio sections" });
    expect(within(tablist).getAllByRole("tab")).toHaveLength(3);
    expect(within(tablist).getByRole("tab", { name: "Cover" })).toBeInTheDocument();
    expect(within(tablist).getByRole("tab", { name: "Disc Art" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(tablist).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();
    expect(within(tablist).getByRole("tab", { name: "Previews" })).toBeInTheDocument();

    // Compact Photo Scan strip + Disc Art toggle + AI Auto-Crop All + Disc Artwork Slots, NO discs-sub-tabs, NO vinyl editor
    expect(within(drawer).queryByTestId("discs-sub-tabs")).not.toBeInTheDocument();
    expect(within(drawer).getByTestId("release-ai-scan-panel")).toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-art-display-card")).toHaveTextContent("Disc Art");
    expect(within(drawer).getByTestId("studio-ai-autocrop-button")).toBeInTheDocument();
    const slotsMgr = await within(drawer).findByTestId("media-art-slots-manager");
    expect(within(slotsMgr).getByText("Disc Artwork Slots")).toBeInTheDocument();
    await user.click(within(slotsMgr).getByLabelText("Choose image for CD 1"));
    const floatingPanel = await screen.findByTestId("media-art-slot-floating-panel");
    expect(within(floatingPanel).getByRole("button", { name: "Adjust circle for CD 1" })).toBeInTheDocument();
    expect(within(drawer).queryByTestId("studio-pressing-expander")).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("pressing-override-editor")).not.toBeInTheDocument();

    // Cover tab has Front Cover + Back Cover, NO Gatefold
    await user.click(within(tablist).getByRole("tab", { name: "Cover" }));
    const subTabs = within(drawer).getByTestId("sleeve-sub-tabs");
    expect(within(subTabs).getByRole("tab", { name: "Front Cover" })).toBeInTheDocument();
    expect(within(subTabs).getByRole("tab", { name: "Back Cover" })).toBeInTheDocument();
    expect(within(subTabs).queryByRole("tab", { name: "Gatefold" })).not.toBeInTheDocument();
    expect(within(subTabs).queryByRole("tab", { name: "Inner sleeves" })).not.toBeInTheDocument();

    // Manage & Ledger omits redundant Release Studio callout
    await user.click(within(drawer).getByRole("button", { name: "Close Release Studio" }));
    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
    expect(screen.queryByTestId("manage-studio-callout")).not.toBeInTheDocument();
  });

  it("adapts Release Studio for Cassette releases with Shell Artwork Slots, rectangular previews, no Crop/Auto-Crop, and no vinyl editor", async () => {
    const cassetteDetail: ReleaseDetail = {
      ...BASE_DETAIL,
      release_id: 903,
      title: "Synthetic Tape",
      formats: [{ name: "Cassette", qty: "1", text: "", descriptions: ["Album"] }],
      media_art: {
        labels: [],
        discs: [],
        shells: [
          "/api/covers/903/media-art/shell_a.jpg?v=1",
          "/api/covers/903/media-art/shell_b.jpg?v=1",
        ],
      },
      media_art_hidden: false,
      pressing_override: null,
    };
    const cassetteSlots: MediaArtSlotsResponse = {
      release_id: 903,
      media_art: cassetteDetail.media_art!,
      media_art_hidden: false,
      manual: false,
      slots: [
        {
          slot: 0,
          label: "Side A",
          category: "shells",
          filename: "shell_a.jpg",
          url: "/api/covers/903/media-art/shell_a.jpg?v=1",
          source_url: "https://i.discogs.com/shell_a.jpg",
          cx: 0.5,
          cy: 0.5,
          r: 0.5,
          kind: "cassette_shell",
        },
        {
          slot: 1,
          label: "Side B",
          category: "shells",
          filename: "shell_b.jpg",
          url: "/api/covers/903/media-art/shell_b.jpg?v=1",
          source_url: "https://i.discogs.com/shell_b.jpg",
          cx: 0.5,
          cy: 0.5,
          r: 0.5,
          kind: "cassette_shell",
        },
      ],
    };
    stubDetailApis();
    vi.spyOn(api, "getRelease").mockResolvedValue(cassetteDetail);
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(cassetteSlots);
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={903}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    const tablist = within(drawer).getByRole("tablist", { name: "Release Studio sections" });
    expect(within(tablist).getAllByRole("tab")).toHaveLength(3);
    expect(within(tablist).getByRole("tab", { name: "Cover" })).toBeInTheDocument();
    expect(within(tablist).getByRole("tab", { name: "Cassette" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(tablist).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();
    expect(within(tablist).getByRole("tab", { name: "Previews" })).toBeInTheDocument();

    // Compact Photo Scan strip (Auto-Find + Keyless CV), Shell Art toggle, NO circular AI Auto-Crop All, NO discs-sub-tabs
    expect(within(drawer).queryByTestId("discs-sub-tabs")).not.toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-ai-scan-button")).toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-rescan-cv-button")).toBeInTheDocument();
    expect(within(drawer).queryByTestId("studio-ai-autocrop-button")).not.toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-art-display-card")).toHaveTextContent("Shell Art");
    expect(within(drawer).getByRole("group", { name: "Shell art source" })).toBeInTheDocument();

    // Shell Artwork Slots rendered rectangularly without circular Crop button
    const slotsMgr = await within(drawer).findByTestId("media-art-slots-manager");
    expect(within(slotsMgr).getByText("Shell Artwork Slots")).toBeInTheDocument();
    const slot0 = within(slotsMgr).getByTestId("media-art-slot-0");
    const thumbWrapper = within(slot0).getByRole("img", { name: "Side A" }).parentElement;
    expect(thumbWrapper?.className).toContain("h-11");
    expect(thumbWrapper?.className).toContain("w-[70px]");
    expect(thumbWrapper?.className).toContain("rounded-[2px]");
    expect(thumbWrapper?.className).not.toContain("rounded-full");
    expect(within(slot0).queryByRole("button", { name: /Adjust circle/i })).not.toBeInTheDocument();
    await user.click(within(slot0).getByLabelText("Choose image for Side A"));
    const floatingPanel = await screen.findByTestId("media-art-slot-floating-panel");
    expect(within(floatingPanel).getByLabelText("Use Side B for Side A")).toBeEnabled();
    expect(within(floatingPanel).getByLabelText("Clear Side A")).toBeEnabled();
    expect(within(floatingPanel).queryByText("Adjust Crop")).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("studio-pressing-expander")).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("pressing-override-editor")).not.toBeInTheDocument();

    // Cover tab has Front Cover + Back Cover, NO Gatefold
    await user.click(within(tablist).getByRole("tab", { name: "Cover" }));
    const subTabs = within(drawer).getByTestId("sleeve-sub-tabs");
    expect(within(subTabs).getByRole("tab", { name: "Back Cover" })).toBeInTheDocument();
    expect(within(subTabs).queryByRole("tab", { name: "Gatefold" })).not.toBeInTheDocument();

    // Manage & Ledger omits redundant Release Studio callout
    await user.click(within(drawer).getByRole("button", { name: "Close Release Studio" }));
    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
    expect(screen.queryByTestId("manage-studio-callout")).not.toBeInTheDocument();
  });

  it("adapts Release Studio for Digital releases with Cover | Track Previews only, no sub-tab bar, and deep-link fallback", async () => {
    const digitalDetail: ReleaseDetail = {
      ...BASE_DETAIL,
      release_id: 904,
      title: "Midnight Download",
      formats: [{ name: "File", qty: "1", text: "FLAC", descriptions: ["Album"] }],
      media_art: null,
      media_art_hidden: false,
      back_cover_image: null,
      gatefold_image: null,
      pressing_override: null,
    };
    stubDetailApis();
    vi.spyOn(api, "getRelease").mockResolvedValue(digitalDetail);
    const user = userEvent.setup();

    const { unmount } = render(
      <ReleaseDetailPage
        releaseId={904}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    const tablist = within(drawer).getByRole("tablist", { name: "Release Studio sections" });
    expect(within(tablist).getAllByRole("tab")).toHaveLength(2);
    expect(within(tablist).getByRole("tab", { name: "Cover" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(tablist).getByRole("tab", { name: "Previews" })).toBeInTheDocument();
    expect(within(tablist).queryByRole("tab", { name: /Discs|Disc Art|Cassette|AI Scan/i })).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("sleeve-sub-tabs")).not.toBeInTheDocument();
    expect(within(drawer).getByRole("tabpanel", { name: "Cover" })).toBeInTheDocument();
    expect(within(drawer).queryByTestId("pressing-override-editor")).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: "Close Release Studio" }));
    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
    expect(screen.queryByTestId("manage-studio-callout")).not.toBeInTheDocument();
    unmount();

    // Deep link ?studio=discs also lands gracefully on Cover
    render(
      <ReleaseDetailPage
        releaseId={904}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        initialStudioTab="discs"
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    const deepDrawer = await screen.findByTestId("pressing-studio-drawer");
    const deepTablist = within(deepDrawer).getByRole("tablist", {
      name: "Release Studio sections",
    });
    expect(within(deepTablist).getAllByRole("tab")).toHaveLength(2);
    expect(within(deepTablist).getByRole("tab", { name: "Cover" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(deepDrawer).queryByTestId("sleeve-sub-tabs")).not.toBeInTheDocument();
  });

  it("cascades host close immediately to Studio drawer, floating panel, crop modal, and Discogs menu while preserving FLIP padding", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const mediaArtDetail = {
      ...BASE_DETAIL,
      media_art: {
        labels: ["/api/covers/901/media-art/rel_901_label_0.jpg?v=1"],
        discs: [],
        shells: [],
      },
      media_art_hidden: false,
    };
    vi.spyOn(api, "getRelease").mockResolvedValue(mediaArtDetail);
    vi.spyOn(api, "getCoverPalette").mockResolvedValue({ release_id: 901, palette: null });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_STATUS);
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({
      release_id: 901,
      media_art: mediaArtDetail.media_art,
      media_art_hidden: false,
      manual: false,
      slots: [
        {
          slot: 0,
          label: "LP 1 · Side A",
          category: "labels",
          filename: "rel_901_label_0.jpg",
          url: "/api/covers/901/media-art/rel_901_label_0.jpg?v=1",
          source_url: "https://i.discogs.com/side_a.jpg",
          cx: 0.5,
          cy: 0.5,
          r: 0.4,
          kind: "round_label_closeup",
        },
      ],
    });
    const user = userEvent.setup();
    const onCloseAnimationEnd = vi.fn();

    const { rerender, container } = render(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        initialStudioTab="discs"
        onBack={vi.fn()}
        onCloseAnimationEnd={onCloseAnimationEnd}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(document.body.dataset.studioOpen).toBe("true");
    const contentColumn = container.querySelector('[class*="lg:pr-[420px]"]') as HTMLElement;
    expect(contentColumn).not.toBeNull();

    // Open Discogs links popover menu inside ReleaseDetailPage
    const discogsBtn = screen.getByRole("button", { name: "Discogs links" });
    await user.click(discogsBtn);
    const discogsMenu = await screen.findByRole("menu", { name: "Discogs links" });
    expect(discogsMenu).toHaveClass("popover-panel-enter");

    // Open floating slot panel and nested circle crop modal inside Studio
    await user.click(await screen.findByLabelText("Choose image for LP 1 · Side A"));
    const floatingPanel = await screen.findByTestId("media-art-slot-floating-panel");
    await user.click(screen.getByLabelText("Adjust circle for LP 1 · Side A"));
    const cropModal = await screen.findByTestId("media-art-crop-modal");

    // Begin host close
    rerender(
      <ReleaseDetailPage
        releaseId={901}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        initialStudioTab="discs"
        isClosing
        onBack={vi.fn()}
        onCloseAnimationEnd={onCloseAnimationEnd}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    // Frame-0 exit state: all portaled overlays animate out immediately, dataset cleared, FLIP padding kept
    expect(drawer).toHaveClass("studio-drawer-exit", "pointer-events-none");
    expect(floatingPanel).toHaveClass("studio-floating-exit", "pointer-events-none");
    expect(cropModal).toHaveClass("modal-panel-exit");
    expect(discogsMenu).toHaveClass("popover-panel-exit", "pointer-events-none");
    expect(document.body.dataset.studioOpen).toBeUndefined();
    expect(contentColumn.className).toContain("lg:pr-[420px]");

    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "Discogs links" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("media-art-slot-floating-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("media-art-crop-modal")).not.toBeInTheDocument();
      expect(screen.queryByTestId("pressing-studio-drawer")).not.toBeInTheDocument();
    });
  });

  it("groups vinyl slots by LP with 1-click Picture Disc toggles and Cover fallback labels", async () => {
    const detail: ReleaseDetail = {
      ...BASE_DETAIL,
      release_id: 202,
      formats: [
        { name: "Vinyl", qty: "1", text: "Red", descriptions: ["LP"] },
        { name: "Vinyl", qty: "1", text: "", descriptions: ["LP", "Picture Disc"] },
      ],
      pressing_override: null,
    };
    const saveOverrideSpy = vi.spyOn(api, "upsertPressingOverride").mockResolvedValue({
      release_id: 202,
      override: {
        release_id: 202,
        packaging: null,
        discs: [
          {
            label: "LP 1",
            finish: "solid",
            base: "#aa2222",
            secondary: "#220000",
            tertiary: null,
            label_color: null,
          },
          {
            label: "LP 2",
            finish: "picture",
            base: "#151619",
            secondary: "#2a2d33",
            tertiary: null,
            label_color: null,
          },
        ],
        updated_at: "2027-01-02T01:00:00Z",
      },
    });
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({
      release_id: 202,
      media_art: null,
      manual: false,
      media_art_hidden: false,
      slots: [
        {
          slot: 0,
          label: "LP 1 · Side A",
          category: "labels",
          filename: "a.jpg",
          url: "/api/covers/202/media-art/a.jpg",
          unused: false,
          source_url: null,
          cx: null,
          cy: null,
          r: null,
          kind: "round_vinyl_disc",
        },
        {
          slot: 1,
          label: "LP 1 · Side B",
          category: "labels",
          filename: null,
          url: null,
          unused: false,
          source_url: null,
          cx: null,
          cy: null,
          r: null,
          kind: null,
        },
        {
          slot: 2,
          label: "LP 2 · Side C",
          category: "discs",
          filename: "c.jpg",
          url: "/api/covers/202/media-art/c.jpg",
          unused: false,
          source_url: null,
          cx: null,
          cy: null,
          r: null,
          kind: "picture_disc",
        },
        {
          slot: 3,
          label: "LP 2 · Side D",
          category: "discs",
          filename: null,
          url: null,
          unused: false,
          source_url: null,
          cx: null,
          cy: null,
          r: null,
          kind: null,
        },
      ],
    });
    const onPressingSaved = vi.fn();
    const onSlotsRefresh = vi.fn();
    render(
      <PressingStudioDrawer
        open
        initialTab="discs"
        onClose={vi.fn()}
        release={detail}
        detail={detail}
        coverSrc={detail.cover_image ?? null}
        pressing={parseVinylPressing(detail.formats)}
        mediaArtStatus={null}
        discogsConfigured
        savingMediaArt={false}
        onToggleMediaArt={vi.fn()}
        slotsRefreshKey="k1"
        onMediaArtUpdated={vi.fn()}
        onSlotsRefresh={onSlotsRefresh}
        draftPressing={null}
        onDraftPressingChange={vi.fn()}
        onPressingSaved={onPressingSaved}
        onPressingReset={vi.fn()}
        onCoverUpdated={vi.fn()}
        onBackCoverChange={vi.fn()}
        onGatefoldChange={vi.fn()}
        onInnerSleevesChange={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    const lp0 = await screen.findByTestId("media-art-lp-group-0");
    const lp1 = await screen.findByTestId("media-art-lp-group-1");
    expect(within(lp0).getByText("Center labels")).toBeInTheDocument();
    expect(within(lp0).getByText("Empty")).toBeInTheDocument();
    expect(within(lp1).getByText("Full disc art")).toBeInTheDocument();
    expect(within(lp1).getByText("Cover fallback")).toBeInTheDocument();

    const toggle0 = within(lp0).getByTestId("lp-picture-disc-toggle-0");
    const toggle1 = within(lp1).getByTestId("lp-picture-disc-toggle-1");
    expect(toggle0).toHaveAttribute("aria-pressed", "false");
    expect(toggle1).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(toggle0);
    await waitFor(() => {
      expect(saveOverrideSpy).toHaveBeenCalledTimes(1);
    });
    expect(saveOverrideSpy.mock.calls[0][0]).toBe(202);
    expect(saveOverrideSpy.mock.calls[0][1].discs[0].finish).toBe("picture");
    expect(onPressingSaved).toHaveBeenCalledTimes(1);
    expect(onSlotsRefresh).toHaveBeenCalledTimes(1);

    // Expand Edit Vinyl Color / Finish: stale copy updated and + Center Label hidden for Picture Disc
    fireEvent.click(screen.getByTestId("studio-pressing-expander-btn"));
    expect(
      await screen.findAllByText(/Artwork mode · pick photos in Labels & Photos/i),
    ).toHaveLength(2);
    const discRow1 = screen.getByTestId("pressing-disc-row-1");
    expect(within(discRow1).queryByRole("button", { name: /\+ Center Label/i })).toBeNull();
    const discRow0 = screen.getByTestId("pressing-disc-row-0");
    expect(
      within(discRow0).getByRole("button", { name: /\+ Center Label/i }),
    ).toBeInTheDocument();
  });
});
