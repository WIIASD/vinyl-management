import { act, render, screen, waitFor } from "@testing-library/react";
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
  vi.spyOn(api, "getLlmStatus").mockResolvedValue({
    configured: false,
    key_source: null,
    provider_label: "OpenRouter",
    base_url: "https://openrouter.ai/api/v1",
    is_openrouter: true,
    env_default_model: "google/gemini-2.5-flash-lite",
    saved_default_model: "",
    effective_default_model: "google/gemini-2.5-flash-lite",
    media_art_model_override: "",
    effective_media_art_model: "google/gemini-2.5-flash-lite",
    media_art_ai_fallback: false,
    timeout_seconds: 45,
    available_models: [],
    features: [],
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
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 0,
      found_art_count: 0,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      items: [],
    });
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
    expect(screen.queryByTestId("settings-media-defaults-section")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /sync & pricing/i }));
    expect(screen.getByRole("tabpanel", { name: "Sync & Pricing" })).toBeInTheDocument();
    expect(screen.getByText(/Discogs Sync & Price Refresh/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /wantlist & alerts/i }));
    expect(screen.getByRole("tabpanel", { name: "Wantlist & Alerts" })).toBeInTheDocument();
    expect(screen.getByText(/Wantlist Price Monitor/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /media & ai/i }));
    expect(screen.getByRole("tabpanel", { name: "Media & AI" })).toBeInTheDocument();
    expect(screen.getByTestId("settings-media-defaults-section")).toBeInTheDocument();
    expect(screen.getByTestId("media-ai-queue-panel")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /integrations/i }));
    expect(screen.getByRole("tabpanel", { name: "Integrations" })).toBeInTheDocument();
    expect(screen.getByTestId("llm-settings-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("keyless-vs-ai-panel")).not.toBeInTheDocument();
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
    expect(screen.getByTestId("llm-settings-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("keyless-vs-ai-panel")).not.toBeInTheDocument();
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

    await userEvent.click(screen.getByRole("tab", { name: /sync & pricing/i }));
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

  it("shows concise LLM note when unconfigured and slim AI summary + Bulk AI Scan workbench when configured in Media & AI", async () => {
    stubAuxApis();
    vi.spyOn(api, "getMediaArtAiReview").mockResolvedValue({
      total_ai_scanned: 0,
      found_art_count: 0,
      back_cover_only_count: 0,
      empty_count: 0,
      hidden_count: 0,
      items: [],
    });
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
    const panel = await screen.findByTestId("settings-media-defaults-section");
    expect(panel).toHaveTextContent(/LLM_API_KEY/i);
    expect(screen.queryByTestId("bulk-ai-scan-start-btn")).not.toBeInTheDocument();
    unmount();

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
    vi.spyOn(api, "previewMediaArtAiAssist").mockResolvedValue({
      model: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      estimated_cost_usd: 0.0064,
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      scope: "missing",
      matching_count: 4,
      skipped_manual: 0,
      skipped_already_scanned: 0,
      skipped_not_applicable: 0,
      skipped_hidden_media: 0,
      per_target_matching: { media: 4, back_cover: 4, gatefold: 4, inner_sleeves: 4 },
      coverage: {},
    });

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        onOpenRecordStudio={vi.fn()}
        activeSubTab="media"
      />,
    );

    // Duplicated model dropdown / fallback toggle moved out to Integrations; read-only summary shown here.
    expect(await screen.findByTestId("media-ai-config-summary")).toHaveTextContent(
      /Vision:\s*2\.5 Flash-Lite/i,
    );
    expect(screen.queryByLabelText("Discogs Photo Vision model")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /Scan Missing Artwork \(4\)/i }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("bulk-ai-advanced-toggle")).toHaveAttribute("aria-expanded", "false");

    // Toggling media_art_enabled still marks Media & AI dirty
    await userEvent.click(
      screen.getByRole("checkbox", {
        name: /Use label, disc, tape-shell, back-cover, gatefold & inner-sleeve photos/i,
      }),
    );
    expect(screen.getByTestId("settings-sticky-save-bar")).toHaveTextContent("Media & AI");
  });
});
