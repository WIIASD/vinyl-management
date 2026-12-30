import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { SettingsPage } from "../pages/SettingsPage";
import type { AppSettings, SyncStatus, TelegramNotificationStatus } from "../types";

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

function stubAuxApis(notifStatus: TelegramNotificationStatus) {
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
  vi.spyOn(api, "getTriageStatus").mockResolvedValue({
    llm_configured: false,
    llm_model: "",
  });
  return vi.spyOn(api, "getWantlistNotificationStatus").mockResolvedValue(notifStatus);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Telegram Push Alerts in SettingsPage", () => {
  it("shows unconfigured env setup hint and disables test alert when bot token is missing", async () => {
    stubAuxApis({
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

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="alerts"
      />,
    );

    expect(await screen.findByText("Bot Token Needed")).toBeInTheDocument();
    expect(screen.getByText(/TELEGRAM_ENV_FILE/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send test alert/i })).toBeDisabled();
  });

  it("sends test alert when ready and surfaces success and delivery errors", async () => {
    stubAuxApis({
      bot_configured: true,
      chat_configured: true,
      ready: true,
      enabled: true,
      chat_id_source: "env",
      chat_id_masked: "…7890",
      thread_id_source: "none",
      effective_thread_id: null,
      last_sent_at: "2026-12-28T20:00:00+00:00",
      last_status: "sent",
      last_error: null,
    });
    const testSpy = vi
      .spyOn(api, "sendTestTelegramAlert")
      .mockResolvedValueOnce({
        ok: true,
        used_photo: true,
        detail: "Test alert sent with cover art photo.",
        sent_at: "2026-12-28T20:05:00+00:00",
      })
      .mockRejectedValueOnce(new Error("HTTP 502: Telegram unavailable"));

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="alerts"
      />,
    );

    expect(await screen.findByText("Ready")).toBeInTheDocument();
    expect(screen.getByText(/Env Chat ID: …7890/)).toBeInTheDocument();

    const btn = screen.getByRole("button", { name: /send test alert/i });
    expect(btn).toBeEnabled();

    await userEvent.click(btn);
    expect(await screen.findByText(/Test alert sent with cover art photo\./)).toBeInTheDocument();
    expect(testSpy).toHaveBeenCalledTimes(1);

    await userEvent.click(btn);
    expect(await screen.findByText("HTTP 502: Telegram unavailable")).toBeInTheDocument();
    expect(testSpy).toHaveBeenCalledTimes(2);
  });

  it("disables test button with dirty hint on unsaved edits and saves telegram settings", async () => {
    const statusSpy = stubAuxApis({
      bot_configured: true,
      chat_configured: true,
      ready: true,
      enabled: true,
      chat_id_source: "settings",
      chat_id_masked: "…1234",
      thread_id_source: "settings",
      effective_thread_id: 9,
      last_sent_at: null,
      last_status: null,
      last_error: null,
    });
    const updated: AppSettings = {
      ...BASE_SETTINGS,
      telegram_enabled: false,
      telegram_chat_id: "-100555666777",
      telegram_thread_id: null,
    };
    const updateSpy = vi.spyOn(api, "updateSettings").mockResolvedValue(updated);
    const onSettingsSaved = vi.fn();

    render(
      <SettingsPage
        syncStatus={{
          ...BASE_SYNC_STATUS,
          settings: {
            ...BASE_SETTINGS,
            telegram_chat_id: "-100111221234",
            telegram_thread_id: 9,
          },
        }}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={onSettingsSaved}
        activeSubTab="alerts"
      />,
    );

    const enabledBox = screen.getByLabelText(/enable telegram wantlist alerts/i);
    const chatInput = screen.getByLabelText(/^chat id/i);
    const threadInput = screen.getByLabelText(/topic \/ thread id/i);

    await screen.findByText("Ready");
    await userEvent.click(enabledBox);
    await userEvent.clear(chatInput);
    await userEvent.type(chatInput, "-100555666777");
    await userEvent.clear(threadInput);

    expect(screen.getByText("Save settings first to test changes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send test alert/i })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: /save settings/i }));

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          telegram_enabled: false,
          telegram_chat_id: "-100555666777",
          telegram_thread_id: null,
        }),
      ),
    );
    await waitFor(() => expect(onSettingsSaved).toHaveBeenCalledWith(updated));
    await waitFor(() => expect(statusSpy.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("shows 1-Tap Dismiss pill when poller is active and Poller waiting otherwise", async () => {
    stubAuxApis({
      bot_configured: true,
      chat_configured: true,
      ready: true,
      enabled: true,
      chat_id_source: "env",
      chat_id_masked: "…7890",
      thread_id_source: "none",
      effective_thread_id: null,
      interactive_dismiss_ready: true,
      poller_active: true,
      last_sent_at: null,
      last_status: null,
      last_error: null,
    });

    const { unmount } = render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="alerts"
      />,
    );

    expect(await screen.findByText("1-Tap Dismiss")).toBeInTheDocument();
    unmount();

    stubAuxApis({
      bot_configured: true,
      chat_configured: true,
      ready: true,
      enabled: true,
      chat_id_source: "env",
      chat_id_masked: "…7890",
      thread_id_source: "none",
      effective_thread_id: null,
      interactive_dismiss_ready: false,
      poller_active: false,
      last_sent_at: null,
      last_status: null,
      last_error: null,
    });

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
        activeSubTab="alerts"
      />,
    );

    expect(await screen.findByText("Poller waiting")).toBeInTheDocument();
  });
});
