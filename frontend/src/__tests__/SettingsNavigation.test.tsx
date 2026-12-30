import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { SettingsPage } from "../pages/SettingsPage";
import type { AppSettings, PlexStatus, SyncRunRecord, SyncStatus } from "../types";

const BASE_SETTINGS: AppSettings = {
  archive_title: "Vinyl Archive",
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
  telegram_enabled: true,
  telegram_chat_id: "",
  telegram_thread_id: null,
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

function stubAuxApis() {
  vi.spyOn(api, "getShowcaseStatus").mockResolvedValue({
    enabled: false,
    bundle_synced: false,
    record_count: 0,
    cover_count: 0,
    last_exported_at: null,
    last_error: null,
  });
  vi.spyOn(api, "getPreviewStatus").mockResolvedValue({
    total_releases: 2,
    matched_releases: 1,
    partial_releases: 1,
    unmatched_releases: 0,
    unchecked_releases: 0,
    total_tracks: 10,
    matched_tracks: 6,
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
  vi.spyOn(api, "getTriageStatus").mockResolvedValue({
    llm_configured: false,
    llm_model: "",
  });
  vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
    enabled: true,
    llm_configured: false,
    ai_fallback_enabled: false,
    ai_model: "google/gemini-3.5-flash-lite",
    available_models: [
      {
        id: "google/gemini-3.5-flash-lite",
        label: "Gemini 3.5 Flash-Lite",
        short_label: "3.5 Flash-Lite",
        tier: "recommended",
        hint: "Best accuracy (~$0.0016/release)",
      },
      {
        id: "google/gemini-2.5-flash-lite",
        label: "Gemini 2.5 Flash-Lite",
        short_label: "2.5 Flash-Lite",
        tier: "budget",
        hint: "Lower cost (~$0.00025/release)",
      },
    ],
    total_releases: 10,
    with_art: 6,
    ai_scanned: 1,
    missing_or_incomplete: 4,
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
    enabled: true,
    chat_id_source: "none",
    chat_id_masked: null,
    thread_id_source: "none",
    effective_thread_id: null,
    last_sent_at: null,
    last_status: null,
    last_error: null,
  });
  return vi.spyOn(api, "getPlexStatus").mockResolvedValue(PLEX_SIGNED_OUT);
}

const PLEX_SIGNED_OUT: PlexStatus = {
  signed_in: false,
  server_id: null,
  server_name: null,
  public_links: false,
  matched_at: null,
  linked_count: 0,
  release_count: 40,
  album_count: null,
  matching: false,
  last_error: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeRuns(count: number): SyncRunRecord[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: idx + 1,
    job_type: idx % 2 === 0 ? "light" : "prices",
    status: "success",
    started_at: `2026-12-${String(28 - (idx % 20)).padStart(2, "0")}T10:00:00+00:00`,
    finished_at: `2026-12-${String(28 - (idx % 20)).padStart(2, "0")}T10:01:00+00:00`,
    items_synced: 10 + idx,
    deep_fetched: 0,
    prices_refreshed: idx,
    wantlist_synced: 0,
    new_releases: 0,
    error_message: null,
  }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SettingsPage navigation and sticky save bar", () => {
  it("renders all 5 tabs and switches panels cleanly", async () => {
    stubAuxApis();
    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
      />,
    );

    expect(screen.getByRole("tab", { name: /general/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "General" })).toBeInTheDocument();
    expect(screen.getByLabelText("Archive Title")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /sync & pricing/i }));
    expect(screen.getByRole("tabpanel", { name: "Sync & Pricing" })).toBeInTheDocument();
    expect(screen.getByText(/Discogs Sync & Price Refresh/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /wantlist & alerts/i }));
    expect(screen.getByRole("tabpanel", { name: "Wantlist & Alerts" })).toBeInTheDocument();
    expect(screen.getByText(/Wantlist Price Monitor/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /media & ai/i }));
    expect(screen.getByRole("tabpanel", { name: "Media & AI" })).toBeInTheDocument();
    expect(screen.getByTestId("media-ai-kpi-strip")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /track previews/i }));
    expect(await screen.findByText(/Track Previews \(Apple Music\)/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /integrations/i }));
    expect(screen.getByRole("tabpanel", { name: "Integrations" })).toBeInTheDocument();
    expect(screen.getByTestId("keyless-vs-ai-panel")).toBeInTheDocument();
  });

  it("signs in with Plex in a popup and links records on the only server", async () => {
    const statusSpy = stubAuxApis();
    const popup = { location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    vi.spyOn(api, "startPlexSignIn").mockResolvedValue({
      pin_id: 7,
      auth_url: "https://app.plex.tv/auth#?code=abc",
    });
    vi.spyOn(api, "checkPlexSignIn").mockResolvedValue({ signed_in: true });
    vi.spyOn(api, "listPlexServers").mockResolvedValue({
      servers: [{ id: "s1", name: "Home Plex", owned: true }],
    });
    const selectSpy = vi.spyOn(api, "selectPlexServer").mockResolvedValue({
      ...PLEX_SIGNED_OUT,
      signed_in: true,
      server_id: "s1",
      server_name: "Home Plex",
      matched_at: "2026-05-01T00:00:00Z",
      linked_count: 25,
    });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      render(
        <SettingsPage
          syncStatus={BASE_SYNC_STATUS}
          runs={[]}
          onTriggerSync={vi.fn()}
          onRefreshWantlistBaseline={vi.fn()}
          onSettingsSaved={vi.fn()}
          activeSubTab="integrations"
        />,
      );
      await userEvent.click(await screen.findByRole("button", { name: "Sign in with Plex" }));
      await waitFor(() => expect(popup.location.href).toBe("https://app.plex.tv/auth#?code=abc"));
      expect(screen.getByRole("link", { name: "Open Plex sign-in" })).toBeInTheDocument();

      statusSpy.mockResolvedValue({ ...PLEX_SIGNED_OUT, signed_in: true });
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });

      await waitFor(() => expect(selectSpy).toHaveBeenCalledWith("s1"));
      expect(popup.close).toHaveBeenCalled();
      expect(await screen.findByTestId("plex-link-summary")).toHaveTextContent(
        "25 of 40 records link to a Plex album",
      );
      expect(
        screen.getByRole("checkbox", { name: /Show "Play on Plex" on the public showcase/ }),
      ).not.toBeChecked();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows Plex sign-in progress instead of the sign-in button while it finishes", async () => {
    const statusSpy = stubAuxApis();
    vi.spyOn(window, "open").mockReturnValue({
      location: { href: "" },
      close: vi.fn(),
    } as unknown as Window);
    const pin = deferred<{ pin_id: number; auth_url: string }>();
    vi.spyOn(api, "startPlexSignIn").mockReturnValue(pin.promise);
    vi.spyOn(api, "checkPlexSignIn").mockResolvedValue({ signed_in: true });
    const serverList = deferred<{ servers: { id: string; name: string; owned: boolean }[] }>();
    vi.spyOn(api, "listPlexServers").mockReturnValue(serverList.promise);
    vi.spyOn(api, "selectPlexServer").mockResolvedValue({
      ...PLEX_SIGNED_OUT,
      signed_in: true,
      server_id: "s1",
      server_name: "Home Plex",
      matching: true,
    });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      render(
        <SettingsPage
          syncStatus={BASE_SYNC_STATUS}
          runs={[]}
          onTriggerSync={vi.fn()}
          onRefreshWantlistBaseline={vi.fn()}
          onSettingsSaved={vi.fn()}
          activeSubTab="integrations"
        />,
      );
      await userEvent.click(await screen.findByRole("button", { name: "Sign in with Plex" }));
      expect(screen.getByRole("status")).toHaveTextContent("Opening Plex sign-in…");
      expect(screen.queryByRole("button", { name: "Sign in with Plex" })).not.toBeInTheDocument();

      await act(async () => {
        pin.resolve({ pin_id: 7, auth_url: "https://app.plex.tv/auth#?code=abc" });
      });
      expect(screen.getByRole("status")).toHaveTextContent(
        "Finish signing in to Plex in the new window…",
      );

      statusSpy.mockResolvedValue({ ...PLEX_SIGNED_OUT, signed_in: true });
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(await screen.findByRole("status")).toHaveTextContent(
        "Signed in to Plex. Connecting to your server…",
      );
      expect(screen.queryByRole("button", { name: "Sign in with Plex" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("plex-server-picker")).not.toBeInTheDocument();

      await act(async () => {
        serverList.resolve({ servers: [{ id: "s1", name: "Home Plex", owned: true }] });
      });
      expect(await screen.findByTestId("plex-link-summary")).toHaveTextContent(
        "Matching your records to Plex albums…",
      );
      expect(screen.queryByText(/Connecting to your server/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ticks the public Plex links box at once and keeps it ticked through matching polls", async () => {
    const connected: PlexStatus = {
      ...PLEX_SIGNED_OUT,
      signed_in: true,
      server_id: "s1",
      server_name: "Home Plex",
      matching: true,
    };
    const statusSpy = stubAuxApis();
    statusSpy.mockResolvedValue(connected);
    const saved = deferred<PlexStatus>();
    const saveSpy = vi.spyOn(api, "setPlexPublicLinks").mockReturnValue(saved.promise);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      render(
        <SettingsPage
          syncStatus={BASE_SYNC_STATUS}
          runs={[]}
          onTriggerSync={vi.fn()}
          onRefreshWantlistBaseline={vi.fn()}
          onSettingsSaved={vi.fn()}
          activeSubTab="integrations"
        />,
      );
      const box = await screen.findByRole("checkbox", {
        name: /Show "Play on Plex" on the public showcase/,
      });
      await userEvent.click(box);
      expect(saveSpy).toHaveBeenCalledWith(true);
      expect(box).toBeChecked();
      expect(box).toBeEnabled();

      // A matching poll that read the old setting mustn't untick it.
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(statusSpy).toHaveBeenCalledTimes(2);
      expect(box).toBeChecked();

      await act(async () => {
        saved.resolve({ ...connected, public_links: true });
      });
      expect(box).toBeChecked();
    } finally {
      vi.useRealTimers();
    }
  });

  it("defaults to Integrations when Discogs is unconfigured", async () => {
    stubAuxApis();
    render(
      <SettingsPage
        syncStatus={{
          ...BASE_SYNC_STATUS,
          discogs_configured: false,
          discogs_username: "",
          scheduler_active: false,
        }}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
      />,
    );

    expect(screen.getByRole("tab", { name: /integrations/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("keyless-vs-ai-panel")).toBeInTheDocument();
    expect(await screen.findByText(/Optional — Not Configured/i)).toBeInTheDocument();
  });

  it("persists unsaved edits across tab switches, supports discard, and saves from another tab", async () => {
    stubAuxApis();
    const updated: AppSettings = { ...BASE_SETTINGS, archive_title: "Midnight Wax" };
    const updateSpy = vi.spyOn(api, "updateSettings").mockResolvedValue(updated);
    const onSettingsSaved = vi.fn();

    const { rerender } = render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={(next) => {
          onSettingsSaved(next);
          rerender(
            <SettingsPage
              syncStatus={{ ...BASE_SYNC_STATUS, settings: next }}
              runs={[]}
              onTriggerSync={vi.fn()}
              onRefreshWantlistBaseline={vi.fn()}
              onSettingsSaved={onSettingsSaved}
            />,
          );
        }}
      />,
    );

    expect(screen.queryByTestId("settings-sticky-save-bar")).not.toBeInTheDocument();

    const titleInput = screen.getByLabelText("Archive Title") as HTMLInputElement;
    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "Draft Title");

    const bar = screen.getByTestId("settings-sticky-save-bar");
    expect(bar).toHaveTextContent("Unsaved changes");
    expect(bar).toHaveTextContent("General");

    await userEvent.click(screen.getByRole("tab", { name: /integrations/i }));
    expect(screen.getByTestId("settings-sticky-save-bar")).toHaveTextContent("General");

    await userEvent.click(screen.getByRole("button", { name: /discard/i }));
    expect(screen.queryByTestId("settings-sticky-save-bar")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /general/i }));
    const resetInput = screen.getByLabelText("Archive Title") as HTMLInputElement;
    expect(resetInput.value).toBe("Vinyl Archive");

    await userEvent.clear(resetInput);
    await userEvent.type(resetInput, "Midnight Wax");
    expect(screen.getByTestId("settings-sticky-save-bar")).toHaveTextContent("General");

    await userEvent.click(screen.getByRole("tab", { name: /media & ai/i }));
    expect(screen.getByTestId("settings-sticky-save-bar")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /save settings/i }));

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ archive_title: "Midnight Wax" }),
      ),
    );
    await waitFor(() => expect(onSettingsSaved).toHaveBeenCalledWith(updated));
    expect(await screen.findByText("Settings saved")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId("settings-sticky-save-bar")).not.toBeInTheDocument(),
    );
  });

  it("truncates Recent Sync Runs to 10 rows with a Show all toggle when more than 10 exist", async () => {
    stubAuxApis();
    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={makeRuns(14)}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="sync"
      />,
    );

    expect(screen.getAllByRole("row")).toHaveLength(11); // header + 10 rows
    const showAllBtn = screen.getByRole("button", { name: "Show all (14)" });
    await userEvent.click(showAllBtn);
    expect(screen.getAllByRole("row")).toHaveLength(15); // header + 14 rows

    const showFewerBtn = screen.getByRole("button", { name: "Show fewer" });
    await userEvent.click(showFewerBtn);
    expect(screen.getAllByRole("row")).toHaveLength(11);
  });

  it("shows concise LLM note when unconfigured and full AI Photo Assist controls when configured", async () => {
    stubAuxApis();
    const { unmount } = render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="media"
      />,
    );
    const panel = await screen.findByTestId("media-art-ai-panel");
    expect(panel).toHaveTextContent(/LLM_API_KEY/i);
    expect(screen.queryByRole("button", { name: /AI Scan Missing/i })).not.toBeInTheDocument();
    unmount();

    const aiStatusSpy = vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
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
          hint: "Best accuracy (~$0.0016/release)",
        },
        {
          id: "google/gemini-2.5-flash-lite",
          label: "Gemini 2.5 Flash-Lite",
          short_label: "2.5 Flash-Lite",
          tier: "budget",
          hint: "Lower cost (~$0.00025/release)",
        },
      ],
      total_releases: 12,
      with_art: 8,
      ai_scanned: 2,
      missing_or_incomplete: 4,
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
    const startSpy = vi.spyOn(api, "startMediaArtAiAssist").mockResolvedValue({
      enabled: true,
      llm_configured: true,
      ai_fallback_enabled: false,
      ai_model: "google/gemini-2.5-flash-lite",
      available_models: [],
      total_releases: 12,
      with_art: 8,
      ai_scanned: 2,
      missing_or_incomplete: 4,
      ai_running: true,
      ai_current: 0,
      ai_total: 4,
      ai_updated: 0,
      ai_skipped: 0,
      ai_current_title: "Nocturne Echoes",
      ai_model_used: "google/gemini-2.5-flash-lite",
      ai_last_error: null,
      ai_message: "Scanning 4 releases...",
    });
    const cancelSpy = vi.spyOn(api, "cancelMediaArtAiAssist").mockResolvedValue({
      enabled: true,
      llm_configured: true,
      ai_fallback_enabled: false,
      ai_model: "google/gemini-2.5-flash-lite",
      available_models: [],
      total_releases: 12,
      with_art: 8,
      ai_scanned: 2,
      missing_or_incomplete: 4,
      ai_running: false,
      ai_current: 0,
      ai_total: 4,
      ai_updated: 0,
      ai_skipped: 0,
      ai_current_title: null,
      ai_model_used: "google/gemini-2.5-flash-lite",
      ai_last_error: null,
      ai_message: "Cancelled",
    });

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="media"
      />,
    );

    const modelSelect = await screen.findByLabelText("AI Photo Assist Model");
    expect(modelSelect).toHaveValue("google/gemini-3.5-flash-lite");
    const fallbackBox = screen.getByRole("checkbox", {
      name: /Auto-run AI fallback when keyless scan is incomplete/i,
    });
    expect(fallbackBox).not.toBeChecked();

    await userEvent.selectOptions(modelSelect, "google/gemini-2.5-flash-lite");
    await waitFor(() => expect(aiStatusSpy).toHaveBeenCalledWith("google/gemini-2.5-flash-lite"));
    expect(screen.getByTestId("settings-sticky-save-bar")).toHaveTextContent("Media & AI");

    await userEvent.click(screen.getByRole("button", { name: /AI Scan Missing \(4\)/i }));
    await waitFor(() =>
      expect(startSpy).toHaveBeenCalledWith({
        scope: "missing",
        model: "google/gemini-2.5-flash-lite",
      }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("opens Review AI Results panel, filters categories, shows thumbnails, rescans, and toggles Use Drawn", async () => {
    stubAuxApis();
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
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
      total_releases: 6,
      with_art: 2,
      ai_scanned: 3,
      missing_or_incomplete: 4,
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
    const reviewSpy = vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 3,
      found_art_count: 1,
      back_cover_only_count: 1,
      empty_count: 1,
      hidden_count: 0,
      items: [
        {
          release_id: 1001,
          title: "Nocturne Echoes",
          artists: ["Synthetic Quartet"],
          cover_image: "/api/covers/1001/image?w=160",
          model_used: "google/gemini-3.5-flash-lite",
          model_short_label: "3.5 Flash-Lite",
          updated_at: "2026-12-29T20:00:00+00:00",
          hidden: false,
          category: "found_art",
          expected_sides: 2,
          matched_sides: 2,
          back_cover_found: true,
          preview_urls: [
            "/api/covers/1001/media-art/rel_1001_label_0_abcd1234.jpg?v=abc",
            "/api/covers/1001/media-art/rel_1001_label_1_abcd1234.jpg?v=abc",
          ],
          back_cover_url: "https://i.discogs.com/back-1001.jpg",
        },
        {
          release_id: 1002,
          title: "Harbor Geometry",
          artists: ["North Pier Trio"],
          cover_image: null,
          model_used: "google/gemini-2.5-flash-lite",
          model_short_label: "2.5 Flash-Lite",
          updated_at: "2026-12-29T19:00:00+00:00",
          hidden: false,
          category: "back_cover_only",
          expected_sides: 2,
          matched_sides: 0,
          back_cover_found: true,
          preview_urls: [],
          back_cover_url: "https://i.discogs.com/back-1002.jpg",
        },
        {
          release_id: 1003,
          title: "Quiet Almanac",
          artists: ["Cedar Press"],
          cover_image: null,
          model_used: "google/gemini-2.5-flash-lite",
          model_short_label: "2.5 Flash-Lite",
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
    });
    const rescanSpy = vi.spyOn(api, "aiScanReleaseMediaArt").mockResolvedValue({
      release_id: 1001,
      media_art: null,
      media_art_hidden: false,
      back_cover_image: null,
      back_cover_automatic: false,
      model_used: "google/gemini-3.5-flash-lite",
      matched_sides: 2,
      back_cover_found: true,
    });
    const hideSpy = vi.spyOn(api, "setMediaArtHidden").mockResolvedValue({
      release_id: 1001,
      media_art: null,
      media_art_hidden: true,
    });

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="media"
      />,
    );

    const toggle = await screen.findByTestId("toggle-ai-review-btn");
    expect(toggle).toHaveTextContent("Review AI Results (3)");
    await userEvent.click(toggle);

    const panel = await screen.findByTestId("media-art-ai-review-panel");
    expect(reviewSpy).toHaveBeenCalledTimes(1);
    expect(panel).toHaveTextContent("Nocturne Echoes");
    expect(panel).not.toHaveTextContent("Harbor Geometry");
    expect(
      screen.getByAltText("Nocturne Echoes cropped side 1"),
    ).toHaveAttribute("src", "/api/covers/1001/media-art/rel_1001_label_0_abcd1234.jpg?v=abc");

    const customizeLink = within(panel).getByRole("link", { name: "Customize →" });
    expect(customizeLink).toHaveAttribute("href", "#/release/1001?studio=discs");

    const rowDiscogsLink = within(panel).getByRole("link", { name: "Discogs" });
    expect(rowDiscogsLink).toHaveAttribute("href", "https://www.discogs.com/release/1001");
    expect(rowDiscogsLink).toHaveAttribute("target", "_blank");
    expect(rowDiscogsLink).toHaveAttribute("rel", "noopener noreferrer");

    await userEvent.click(screen.getByRole("button", { name: "Re-scan" }));
    await waitFor(() =>
      expect(rescanSpy).toHaveBeenCalledWith(1001, "google/gemini-3.5-flash-lite"),
    );

    await userEvent.click(screen.getByRole("button", { name: "Use Drawn" }));
    await waitFor(() => expect(hideSpy).toHaveBeenCalledWith(1001, true));

    await userEvent.click(screen.getByRole("button", { name: /Back Cover Only \(1\)/i }));
    expect(panel).toHaveTextContent("Harbor Geometry");
    expect(panel).not.toHaveTextContent("Nocturne Echoes");
    expect(within(panel).getByRole("link", { name: "Discogs" })).toHaveAttribute(
      "href",
      "https://www.discogs.com/release/1002",
    );

    await userEvent.click(screen.getByRole("button", { name: /All \(3\)/i }));
    expect(panel).toHaveTextContent("Quiet Almanac");
    expect(within(panel).getAllByRole("link", { name: "Discogs" }).map((a) => a.getAttribute("href"))).toEqual([
      "https://www.discogs.com/release/1001",
      "https://www.discogs.com/release/1002",
      "https://www.discogs.com/release/1003",
    ]);
  });

  it("opens click-to-enlarge AI review lightbox with keyboard nav, crop toggle, Back jump, and actions", async () => {
    stubAuxApis();
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({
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
      total_releases: 2,
      with_art: 1,
      ai_scanned: 1,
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
    const fullItem = {
      release_id: 2001,
      title: "Midnight Meridian",
      artists: ["Glass Harbor"],
      cover_image: "/api/covers/2001/image?w=160",
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      updated_at: "2026-12-29T20:00:00+00:00",
      hidden: false,
      category: "found_art" as const,
      expected_sides: 2,
      matched_sides: 2,
      back_cover_found: true,
      preview_urls: [
        "/api/covers/2001/media-art/side_1.jpg",
        "/api/covers/2001/media-art/side_2.jpg",
      ],
      back_cover_url: "/api/covers/2001/back.jpg",
    };
    const reviewSpy = vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 1,
      found_art_count: 1,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      items: [fullItem],
    });
    const rescanSpy = vi.spyOn(api, "aiScanReleaseMediaArt").mockResolvedValue({
      release_id: 2001,
      media_art: null,
      media_art_hidden: false,
      back_cover_image: null,
      back_cover_automatic: false,
      model_used: "google/gemini-3.5-flash-lite",
      matched_sides: 1,
      back_cover_found: false,
    });
    const hideSpy = vi.spyOn(api, "setMediaArtHidden").mockResolvedValue({
      release_id: 2001,
      media_art: null,
      media_art_hidden: true,
    });

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="media"
      />,
    );

    await userEvent.click(await screen.findByTestId("toggle-ai-review-btn"));
    await screen.findByTestId("media-art-ai-review-panel");

    // Open via cropped side 1 thumbnail
    await userEvent.click(screen.getByRole("button", { name: "Preview Midnight Meridian side 1" }));
    const dialog = await screen.findByTestId("ai-review-lightbox");
    expect(within(dialog).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Side 1 of 3",
    );
    const modalDiscogs = within(dialog).getByRole("link", { name: "Discogs" });
    expect(modalDiscogs).toHaveAttribute("href", "https://www.discogs.com/release/2001");
    expect(modalDiscogs).toHaveAttribute("target", "_blank");
    expect(modalDiscogs).toHaveAttribute("rel", "noopener noreferrer");

    // Stage image defaults to circle
    expect(within(dialog).getByTestId("ai-review-lightbox-image")).toHaveAttribute(
      "data-crop-shape",
      "circle",
    );

    // Toggle Square / Circle crop mask
    await userEvent.click(within(dialog).getByRole("button", { name: "Square" }));
    expect(within(dialog).getByTestId("ai-review-lightbox-image")).toHaveAttribute(
      "data-crop-shape",
      "square",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Circle" }));
    expect(within(dialog).getByTestId("ai-review-lightbox-image")).toHaveAttribute(
      "data-crop-shape",
      "circle",
    );

    // Next / Previous preview buttons
    await userEvent.click(within(dialog).getByRole("button", { name: "Next preview" }));
    expect(within(dialog).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Side 2 of 3",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Previous preview" }));
    expect(within(dialog).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Side 1 of 3",
    );

    // ArrowRight / ArrowLeft keyboard navigation
    await userEvent.keyboard("{ArrowRight}");
    expect(within(dialog).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Side 2 of 3",
    );
    await userEvent.keyboard("{ArrowRight}");
    expect(within(dialog).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Back Cover · 3 of 3",
    );
    expect(within(dialog).getByTestId("ai-review-lightbox-image")).toHaveAttribute(
      "data-crop-shape",
      "square",
    );
    expect(within(dialog).queryByRole("button", { name: "Circle" })).not.toBeInTheDocument();

    await userEvent.keyboard("{ArrowLeft}");
    expect(within(dialog).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Side 2 of 3",
    );

    // Escape closes lightbox
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("ai-review-lightbox")).not.toBeInTheDocument(),
    );

    // Clicking Back badge jumps straight to Back Cover slide
    await userEvent.click(
      screen.getByRole("button", { name: "Preview Midnight Meridian back cover" }),
    );
    const backDialog = await screen.findByTestId("ai-review-lightbox");
    expect(within(backDialog).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
      "Back Cover · 3 of 3",
    );

    // Re-scan reduces slides from 3 to 1 and clamps activeIndex cleanly without closing
    reviewSpy.mockResolvedValueOnce({
      total_ai_scanned: 1,
      found_art_count: 1,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      items: [
        {
          ...fullItem,
          matched_sides: 1,
          back_cover_found: false,
          preview_urls: ["/api/covers/2001/media-art/side_1_rescan.jpg"],
          back_cover_url: null,
        },
      ],
    });
    await userEvent.click(within(backDialog).getByRole("button", { name: "Re-scan" }));
    await waitFor(() =>
      expect(rescanSpy).toHaveBeenCalledWith(2001, "google/gemini-3.5-flash-lite"),
    );
    await waitFor(() =>
      expect(within(backDialog).getByTestId("ai-review-lightbox-counter")).toHaveTextContent(
        "Side 1 of 1",
      ),
    );

    // Use Drawn inside lightbox invokes setMediaArtHidden
    reviewSpy.mockResolvedValueOnce({
      total_ai_scanned: 1,
      found_art_count: 1,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 1,
      items: [
        {
          ...fullItem,
          hidden: true,
          matched_sides: 1,
          back_cover_found: false,
          preview_urls: ["/api/covers/2001/media-art/side_1_rescan.jpg"],
          back_cover_url: null,
        },
      ],
    });
    await userEvent.click(within(backDialog).getByRole("button", { name: "Use Drawn" }));
    await waitFor(() => expect(hideSpy).toHaveBeenCalledWith(2001, true));
    expect(await within(backDialog).findByRole("button", { name: "Show Photos" })).toBeVisible();
  });
});
