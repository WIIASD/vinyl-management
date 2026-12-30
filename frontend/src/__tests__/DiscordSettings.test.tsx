import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { SettingsPage } from "../pages/SettingsPage";
import type {
  AppSettings,
  DiscordNotificationStatus,
  SyncStatus,
  TelegramNotificationStatus,
} from "../types";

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
  discord_enabled: true,
  discord_channel_id: "",
  discord_thread_id: "",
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

function stubAuxApis(discord: DiscordNotificationStatus) {
  const notifStatus: TelegramNotificationStatus = {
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
    discord,
  };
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

describe("Discord Alerts in SettingsPage", () => {
  it("shows unconfigured env hint and disables Send Test Embed when unconfigured", async () => {
    stubAuxApis({
      webhook_configured: false,
      ready: false,
      enabled: true,
      webhook_id_masked: null,
      thread_id_source: "none",
      effective_thread_id: null,
      bot_configured: false,
      channel_configured: false,
      channel_id_source: "none",
      effective_channel_id: null,
      delivery_mode: "none",
      interactive_dismiss_ready: false,
      gateway_connected: false,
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

    expect(await screen.findByText("Discord Alerts")).toBeInTheDocument();
    expect(screen.getByText("Not Configured")).toBeInTheDocument();
    expect(screen.getByText(/DISCORD_BOT_TOKEN/)).toBeInTheDocument();
    expect(screen.getByText(/DISCORD_WEBHOOK_URL/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send test embed/i })).toBeDisabled();
  });

  it("shows Bot · 1-Tap Dismiss mode, Gateway status, and enables Send Test Embed in bot mode", async () => {
    stubAuxApis({
      webhook_configured: false,
      ready: true,
      enabled: true,
      webhook_id_masked: null,
      thread_id_source: "none",
      effective_thread_id: null,
      bot_configured: true,
      channel_configured: true,
      channel_id_source: "env",
      effective_channel_id: "111222333444555666",
      delivery_mode: "bot",
      interactive_dismiss_ready: true,
      gateway_connected: true,
      last_sent_at: "2026-12-30T10:00:00+00:00",
      last_status: "sent",
      last_error: null,
    });
    const testSpy = vi.spyOn(api, "sendTestDiscordAlert").mockResolvedValueOnce({
      ok: true,
      used_photo: true,
      detail: "Test embed sent with cover thumbnail.",
      sent_at: "2026-12-30T10:05:00+00:00",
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

    expect(await screen.findByText("Bot · 1-Tap Dismiss")).toBeInTheDocument();
    expect(screen.getByText("Gateway connected")).toBeInTheDocument();
    expect(screen.getByText(/Env Channel ID: 111222333444555666/)).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: /send test embed/i });
    expect(btn).toBeEnabled();
    await userEvent.click(btn);
    expect(await screen.findByText(/Test embed sent with cover thumbnail\./)).toBeInTheDocument();
    expect(testSpy).toHaveBeenCalledTimes(1);
  });

  it("sends test embed when ready and displays success and error banners", async () => {
    stubAuxApis({
      webhook_configured: true,
      ready: true,
      enabled: true,
      webhook_id_masked: "…4321",
      thread_id_source: "env",
      effective_thread_id: "1234567890123456789",
      last_sent_at: "2026-12-28T20:00:00+00:00",
      last_status: "sent",
      last_error: null,
    });
    const testSpy = vi
      .spyOn(api, "sendTestDiscordAlert")
      .mockResolvedValueOnce({
        ok: true,
        used_photo: true,
        detail: "Test embed sent with cover thumbnail.",
        sent_at: "2026-12-28T20:05:00+00:00",
      })
      .mockRejectedValueOnce(new Error("HTTP 502: Discord unavailable"));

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
    expect(screen.getByText(/Webhook ID: …4321/)).toBeInTheDocument();
    expect(screen.getByText(/Env Thread ID: 1234567890123456789/)).toBeInTheDocument();

    const btn = screen.getByRole("button", { name: /send test embed/i });
    expect(btn).toBeEnabled();

    await userEvent.click(btn);
    expect(await screen.findByText(/Test embed sent with cover thumbnail\./)).toBeInTheDocument();
    expect(testSpy).toHaveBeenCalledTimes(1);

    await userEvent.click(btn);
    expect(await screen.findByText("HTTP 502: Discord unavailable")).toBeInTheDocument();
    expect(testSpy).toHaveBeenCalledTimes(2);
  });

  it("preserves 19-digit snowflake channel and thread IDs, disables test when dirty, and saves", async () => {
    const channelId = "1112223334445556667";
    const snowflake = "9876543210987654321";
    const statusSpy = stubAuxApis({
      webhook_configured: true,
      ready: true,
      enabled: true,
      webhook_id_masked: "…4321",
      thread_id_source: "none",
      effective_thread_id: null,
      delivery_mode: "webhook",
      last_sent_at: null,
      last_status: null,
      last_error: null,
    });
    const updated: AppSettings = {
      ...BASE_SETTINGS,
      discord_enabled: false,
      discord_channel_id: channelId,
      discord_thread_id: snowflake,
    };
    const updateSpy = vi.spyOn(api, "updateSettings").mockResolvedValue(updated);
    const onSettingsSaved = vi.fn();

    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={onSettingsSaved}
        activeSubTab="alerts"
      />,
    );

    await screen.findByText("Ready");
    expect(screen.getByText("Webhook")).toBeInTheDocument();
    const enabledBox = screen.getByLabelText(/enable discord wantlist alerts/i);
    const channelInput = screen.getByLabelText(/^channel id/i) as HTMLInputElement;
    const threadInput = screen.getByLabelText(/forum \/ thread id/i) as HTMLInputElement;
    expect(channelInput.type).toBe("text");
    expect(threadInput.type).toBe("text");

    await userEvent.click(enabledBox);
    await userEvent.type(channelInput, channelId);
    await userEvent.type(threadInput, snowflake);

    expect(screen.getByText("Save settings first to test changes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send test embed/i })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: /save settings/i }));

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          discord_enabled: false,
          discord_channel_id: channelId,
          discord_thread_id: snowflake,
        }),
      ),
    );
    await waitFor(() => expect(onSettingsSaved).toHaveBeenCalledWith(updated));
    await waitFor(() => expect(statusSpy.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("displays Discord Alerts status card on the Integrations tab", async () => {
    stubAuxApis({
      webhook_configured: true,
      ready: true,
      enabled: true,
      webhook_id_masked: "…4321",
      thread_id_source: "settings",
      effective_thread_id: "1234567890123456789",
      delivery_mode: "webhook",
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
        activeSubTab="integrations"
      />,
    );

    expect(await screen.findByText("Discord Alerts")).toBeInTheDocument();
    expect(screen.getByText("Webhook …4321")).toBeInTheDocument();
    expect(screen.getByText("Webhook · Thread #1234567890123456789")).toBeInTheDocument();
  });
});
