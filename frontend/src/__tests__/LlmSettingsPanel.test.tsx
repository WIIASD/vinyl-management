import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LlmSettingsPanel } from "../components/LlmSettingsPanel";
import { api } from "../lib/api";
import { SettingsPage } from "../pages/SettingsPage";
import type { AppSettings, LlmStatusResponse, SyncStatus } from "../types";

const AVAILABLE_MODELS = [
  { id: "google/gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite", short_label: "2.5 Flash-Lite" },
  { id: "google/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", short_label: "3.5 Flash-Lite" },
  { id: "openai/gpt-5-mini", label: "GPT-5 Mini", short_label: "GPT-5 Mini" },
];

const ALL_SIX_FEATURES: LlmStatusResponse["features"] = [
  {
    id: "media_art_scan",
    label: "Discogs Photo Scan",
    active_model: "google/gemini-3.5-flash-lite",
    uses_override: true,
  },
  {
    id: "media_art_autofit",
    label: "Discogs Photo Auto-Fit",
    active_model: "google/gemini-3.5-flash-lite",
    uses_override: true,
  },
  {
    id: "receipt_ocr",
    label: "Receipt Intake & OCR",
    active_model: "google/gemini-2.5-flash-lite",
    uses_override: false,
  },
  {
    id: "series_tagging",
    label: "Franchise Auto-Tagging",
    active_model: "google/gemini-2.5-flash-lite",
    uses_override: false,
  },
  {
    id: "track_previews",
    label: "Track Preview AI Fallback",
    active_model: "google/gemini-2.5-flash-lite",
    uses_override: false,
  },
  {
    id: "year_in_vinyl",
    label: "Year in Vinyl AI Liner Notes",
    active_model: "google/gemini-2.5-flash-lite",
    uses_override: false,
  },
];

const CONFIGURED_STATUS: LlmStatusResponse = {
  configured: true,
  key_source: "env_file",
  provider_label: "OpenRouter",
  base_url: "https://openrouter.ai/api/v1",
  is_openrouter: true,
  env_default_model: "google/gemini-2.5-flash-lite",
  saved_default_model: "",
  effective_default_model: "google/gemini-2.5-flash-lite",
  media_art_model_override: "google/gemini-3.5-flash-lite",
  effective_media_art_model: "google/gemini-3.5-flash-lite",
  media_art_ai_fallback: false,
  timeout_seconds: 45,
  available_models: AVAILABLE_MODELS,
  features: ALL_SIX_FEATURES,
};

const UNCONFIGURED_STATUS: LlmStatusResponse = {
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
  available_models: AVAILABLE_MODELS,
  features: ALL_SIX_FEATURES.map((f) => ({
    ...f,
    active_model: "google/gemini-2.5-flash-lite",
    uses_override: false,
  })),
};

const BASE_SETTINGS: AppSettings = {
  archive_title: "Vinyl Archive",
  price_floor_usd: 2,
  fx_rates: { USD: 1 },
  daily_sync_hour: 3,
  daily_sync_minute: 0,
  price_refresh_mode: "daily",
  price_refresh_weekday: 6,
  rolling_batch_size: 20,
  scheduler_enabled: true,
  wantlist_monitor_enabled: true,
  wantlist_high_interval_minutes: 5,
  wantlist_normal_interval_minutes: 30,
  wantlist_drop_pct_threshold: 15,
  wantlist_alert_cooldown_hours: 24,
  llm_model: "",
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LlmSettingsPanel", () => {
  it("renders configured status, key source pill, safe host, and all 6 AI features with Override vs Global default badges", async () => {
    vi.spyOn(api, "getLlmStatus").mockResolvedValue({
      ...CONFIGURED_STATUS,
      key_source: "OPENROUTER_API_KEY",
      base_url: "https://user:secret@openrouter.ai/api/v1",
    });

    render(<LlmSettingsPanel />);

    expect(await screen.findByTestId("llm-status-pill")).toHaveTextContent("Configured");
    expect(screen.getByTestId("llm-key-source-pill")).toHaveTextContent(
      "OPENROUTER_API_KEY (legacy)",
    );
    const meta = screen.getByTestId("llm-provider-meta");
    expect(meta).toHaveTextContent("OpenRouter");
    expect(meta).toHaveTextContent("openrouter.ai");
    expect(meta).not.toHaveTextContent("secret");
    expect(meta).toHaveTextContent("45s timeout");

    const overview = screen.getByTestId("llm-features-overview");
    expect(overview).toHaveTextContent("AI Features Overview (6)");
    for (const feat of ALL_SIX_FEATURES) {
      const row = within(overview).getByTestId(`llm-feature-row-${feat.id}`);
      expect(row).toHaveTextContent(feat.label);
      expect(row).toHaveTextContent(feat.active_model);
      expect(row).toHaveTextContent(feat.uses_override ? "Override" : "Global default");
    }
  });

  it("renders unconfigured state with disabled Test Connection button and setup hint", async () => {
    vi.spyOn(api, "getLlmStatus").mockResolvedValue(UNCONFIGURED_STATUS);

    render(<LlmSettingsPanel />);

    expect(await screen.findByTestId("llm-status-pill")).toHaveTextContent(
      "Optional — Not Configured",
    );
    expect(screen.getByTestId("llm-test-connection-btn")).toBeDisabled();
    const hint = screen.getByTestId("llm-unconfigured-hint");
    expect(hint).toHaveTextContent("LLM_API_KEY");
    expect(hint).toHaveTextContent("LLM_ENV_FILE");
    expect(hint).toHaveTextContent(/OpenRouter, Ollama, or any OpenAI-compatible/i);
    expect(screen.queryByLabelText("Global Default Model")).not.toBeInTheDocument();
  });

  it("saves global default model selection and notifies parent", async () => {
    vi.spyOn(api, "getLlmStatus").mockResolvedValue(CONFIGURED_STATUS);
    const updated: LlmStatusResponse = {
      ...CONFIGURED_STATUS,
      saved_default_model: "openai/gpt-5-mini",
      effective_default_model: "openai/gpt-5-mini",
      features: ALL_SIX_FEATURES.map((f) =>
        f.uses_override ? f : { ...f, active_model: "openai/gpt-5-mini" },
      ),
    };
    const updateSpy = vi.spyOn(api, "updateLlmSettings").mockResolvedValue(updated);
    const onStatusUpdated = vi.fn();
    const user = userEvent.setup();

    render(<LlmSettingsPanel onStatusUpdated={onStatusUpdated} />);

    const globalSelect = await screen.findByLabelText("Global Default Model");
    expect(globalSelect).toHaveValue("");
    expect(globalSelect.querySelector('option[value=""]')?.textContent).toContain(
      "Server default (google/gemini-2.5-flash-lite)",
    );

    const saveBtn = screen.getByTestId("llm-save-btn");
    expect(saveBtn).toBeDisabled();

    await user.selectOptions(globalSelect, "openai/gpt-5-mini");
    expect(saveBtn).toBeEnabled();
    await user.click(saveBtn);

    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith({
        llm_model: "openai/gpt-5-mini",
        media_art_ai_model: "google/gemini-3.5-flash-lite",
        media_art_ai_fallback: false,
      }),
    );
    expect(onStatusUpdated).toHaveBeenCalledWith(updated);
    expect(await screen.findByText("AI settings saved")).toBeInTheDocument();
    expect(screen.getByTestId("llm-feature-row-receipt_ocr")).toHaveTextContent(
      "openai/gpt-5-mini",
    );
  });

  it("supports custom Ollama model ID input for global default and Discogs photo override", async () => {
    vi.spyOn(api, "getLlmStatus").mockResolvedValue({
      ...CONFIGURED_STATUS,
      key_source: "LLM_API_KEY",
      provider_label: "Ollama",
      base_url: "http://host.docker.internal:11434/v1",
      is_openrouter: false,
      media_art_model_override: "",
      effective_media_art_model: "google/gemini-2.5-flash-lite",
    });
    const updateSpy = vi.spyOn(api, "updateLlmSettings").mockResolvedValue({
      ...CONFIGURED_STATUS,
      saved_default_model: "llama3.2-vision",
      effective_default_model: "llama3.2-vision",
      media_art_model_override: "qwen2.5vl:7b",
      effective_media_art_model: "qwen2.5vl:7b",
      media_art_ai_fallback: true,
    });
    const user = userEvent.setup();

    render(<LlmSettingsPanel />);

    const globalSelect = await screen.findByLabelText("Global Default Model");
    await user.selectOptions(globalSelect, "__custom__");
    const customGlobalInput = screen.getByLabelText("Custom global model ID");
    expect(screen.getByTestId("llm-save-btn")).toBeDisabled();
    await user.type(customGlobalInput, "llama3.2-vision");

    const mediaSelect = screen.getByLabelText("Discogs Photo Vision Override");
    expect(mediaSelect.querySelector('option[value=""]')?.textContent).toContain(
      "Inherit global AI default (google/gemini-2.5-flash-lite)",
    );
    await user.selectOptions(mediaSelect, "__custom__");
    const customMediaInput = screen.getByLabelText("Custom Discogs photo vision model ID");
    await user.type(customMediaInput, "qwen2.5vl:7b");

    const fallbackBox = screen.getByRole("checkbox", {
      name: /Auto-fallback to AI when CV misses/i,
    });
    await user.click(fallbackBox);

    await user.click(screen.getByTestId("llm-save-btn"));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith({
        llm_model: "llama3.2-vision",
        media_art_ai_model: "qwen2.5vl:7b",
        media_art_ai_fallback: true,
      }),
    );
  });

  it("tests connection and shows inline latency & model on success or error on failure", async () => {
    vi.spyOn(api, "getLlmStatus").mockResolvedValue(CONFIGURED_STATUS);
    const testSpy = vi
      .spyOn(api, "testLlmConnection")
      .mockResolvedValueOnce({
        ok: true,
        model: "google/gemini-2.5-flash-lite",
        provider_label: "OpenRouter",
        latency_ms: 412,
        message: "Connected to OpenRouter",
      })
      .mockRejectedValueOnce(new Error("401 Unauthorized: invalid API key"));
    const user = userEvent.setup();

    render(<LlmSettingsPanel />);

    const testBtn = await screen.findByTestId("llm-test-connection-btn");
    expect(testBtn).toBeEnabled();
    await user.click(testBtn);

    await waitFor(() => expect(testSpy).toHaveBeenCalledWith(undefined));
    const result = await screen.findByTestId("llm-test-result");
    expect(result).toHaveTextContent("Connected to OpenRouter");
    expect(result).toHaveTextContent("google/gemini-2.5-flash-lite");
    expect(result).toHaveTextContent("412 ms");

    await user.click(testBtn);
    const err = await screen.findByTestId("llm-test-error");
    expect(err).toHaveTextContent("401 Unauthorized: invalid API key");
  });

  it("degrades gracefully when getLlmStatus rejects", async () => {
    vi.spyOn(api, "getLlmStatus").mockRejectedValue(new Error("Network error"));
    render(<LlmSettingsPanel />);
    expect(await screen.findByTestId("llm-status-pill")).toHaveTextContent(
      "Optional — Not Configured",
    );
    expect(screen.getByTestId("llm-unconfigured-hint")).toBeInTheDocument();
  });

  it("navigates from Settings → Media & AI to Settings → Integrations via Manage AI & provider settings button", async () => {
    vi.spyOn(api, "getShowcaseStatus").mockResolvedValue({
      enabled: false,
      bundle_synced: false,
      record_count: 0,
      cover_count: 0,
      last_exported_at: null,
      last_error: null,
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
    vi.spyOn(api, "getPlexStatus").mockResolvedValue({
      signed_in: false,
      server_id: null,
      server_name: null,
      public_links: false,
      matched_at: null,
      linked_count: 0,
      release_count: 0,
      album_count: null,
      matching: false,
      last_error: null,
    });
    vi.spyOn(api, "getLlmStatus").mockResolvedValue(CONFIGURED_STATUS);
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
          hint: "",
        },
      ],
      total_releases: 4,
      with_art: 2,
      ai_scanned: 1,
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
      releases: [],
    });

    const user = userEvent.setup();
    render(
      <SettingsPage
        syncStatus={BASE_SYNC_STATUS}
        runs={[]}
        onTriggerSync={vi.fn()}
        onRefreshWantlistBaseline={vi.fn()}
        onSettingsSaved={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("tab", { name: /media & ai/i }));
    const select = await screen.findByLabelText("Discogs Photo Vision model");
    expect(select.querySelector('option[value=""]')?.textContent).toBe(
      "Use global AI default (google/gemini-2.5-flash-lite)",
    );

    await user.click(screen.getByTestId("media-manage-ai-settings-btn"));
    expect(screen.getByRole("tab", { name: /integrations/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("llm-settings-panel")).toBeInTheDocument();
  });
});
