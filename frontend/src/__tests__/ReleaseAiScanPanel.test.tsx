import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReleaseAiScanPanel } from "../components/ReleaseAiScanPanel";
import { api } from "../lib/api";
import type {
  MediaArtAIScanResponse,
  MediaArtReleaseAIScanStatusResponse,
  MediaArtStatusResponse,
  ReleaseDetail,
} from "../types";

const BASE_DETAIL: ReleaseDetail = {
  instance_id: 1,
  release_id: 501,
  folder_id: 1,
  date_added: "2026-10-01T00:00:00Z",
  rating: 4,
  title: "Boxset Echoes",
  artists: ["Synthetic Ensemble"],
  year: 2026,
  genres: ["Electronic"],
  styles: ["Ambient"],
  labels: [{ name: "Demo Press", catno: "DP-501" }],
  formats: [{ name: "Vinyl", qty: "2", text: "Black", descriptions: ["LP"] }],
  cover_image: "https://example.invalid/cover.jpg",
  thumb: "https://example.invalid/cover.jpg",
  master_id: null,
  media_condition: null,
  sleeve_condition: null,
  notes_text: null,
  lowest_price: null,
  num_for_sale: null,
  price_updated_at: null,
  track_titles: ["Track 1"],
  purchase: null,
  valuation: {
    fallback_value: 0,
    value_source: "raw",
    traded_market_value: null,
    last_known_price: null,
    gain_usd: null,
    gain_pct: null,
  },
  tracklist: [{ position: "A1", title: "Track 1", duration: "4:00", type: "track" }],
  identifiers: [],
  community: { have: 10, want: 5, rating: 4.5 },
  videos: [],
  details_fetched_at: "2026-10-01T00:00:00Z",
  synced_at: "2026-10-01T00:00:00Z",
  price_history: [],
  cover_palette: null,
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
};

const IDLE_JOB: MediaArtReleaseAIScanStatusResponse = {
  release_id: 501,
  state: "idle",
  phase: "idle",
  model: null,
  targets: [],
  error: null,
  result: null,
};

const DONE_RESULT: MediaArtAIScanResponse = {
  release_id: 501,
  media_art: {
    labels: ["/api/covers/501/media-art/rel_501_label_0_abcd1234.jpg", "", "", ""],
    discs: [],
    shells: [],
  },
  media_art_hidden: false,
  back_cover_image: "https://i.discogs.com/back.jpg",
  back_cover_automatic: true,
  model_used: "google/gemini-3.5-flash-lite",
  matched_sides: 1,
  back_cover_found: true,
  gatefold_found: false,
  inner_sleeves_found: 0,
  scanned_targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
  gallery_photo_count: 10,
};

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ReleaseAiScanPanel async polling & resilience", () => {
  it("starts async scan, steps through live phase labels, and completes cleanly", async () => {
    vi.useFakeTimers();
    const startSpy = vi.spyOn(api, "startReleaseMediaArtAIScan").mockResolvedValue({
      release_id: 501,
      state: "running",
      phase: "fetching_photos",
      model: "google/gemini-3.5-flash-lite",
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      error: null,
      result: null,
    });
    const statusSpy = vi
      .spyOn(api, "getReleaseMediaArtAIScanStatus")
      .mockResolvedValueOnce(IDLE_JOB) // mount check
      .mockResolvedValueOnce({
        release_id: 501,
        state: "running",
        phase: "analyzing",
        model: "google/gemini-3.5-flash-lite",
        targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
        error: null,
        result: null,
      })
      .mockResolvedValueOnce({
        release_id: 501,
        state: "running",
        phase: "cropping",
        model: "google/gemini-3.5-flash-lite",
        targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
        error: null,
        result: null,
      })
      .mockResolvedValueOnce({
        release_id: 501,
        state: "done",
        phase: "done",
        model: "google/gemini-3.5-flash-lite",
        targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
        error: null,
        result: DONE_RESULT,
      });

    const onDetailPatched = vi.fn();
    const onSlotsRefresh = vi.fn();
    const onChanged = vi.fn();
    const onToast = vi.fn();
    const onError = vi.fn();

    render(
      <ReleaseAiScanPanel
        releaseId={501}
        detail={BASE_DETAIL}
        formatKind="vinyl"
        mediaArtStatus={READY_STATUS}
        discogsConfigured
        onJumpToResult={vi.fn()}
        onDetailPatched={onDetailPatched}
        onSlotsRefresh={onSlotsRefresh}
        onChanged={onChanged}
        onToast={onToast}
        onError={onError}
      />,
    );

    await act(async () => {
      await flushMicrotasks();
    });

    expect(screen.getByTestId("studio-ai-scan-button")).toHaveTextContent(
      "Auto-Find Missing Photos",
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("studio-ai-scan-button"));
      await flushMicrotasks();
    });

    expect(startSpy).toHaveBeenCalledWith(501, {
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      model: "google/gemini-3.5-flash-lite",
      overwrite_manual: false,
    });
    expect(screen.getByTestId("studio-ai-scan-button")).toHaveTextContent("Fetching photos…");
    expect(screen.getByTestId("studio-ai-scan-button")).toBeDisabled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
      await flushMicrotasks();
    });
    expect(screen.getByTestId("studio-ai-scan-button")).toHaveTextContent("Analyzing with AI…");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
      await flushMicrotasks();
    });
    expect(screen.getByTestId("studio-ai-scan-button")).toHaveTextContent("Cropping artwork…");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
      await flushMicrotasks();
    });
    expect(statusSpy).toHaveBeenCalledTimes(4);
    expect(onDetailPatched).toHaveBeenCalledTimes(1);
    expect(onSlotsRefresh).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith(
      "AI scan found 1 side + back cover (3.5 Flash-Lite)",
    );
    expect(screen.getByTestId("studio-ai-scan-result")).toBeInTheDocument();
    expect(screen.getByTestId("studio-ai-scan-button")).toHaveTextContent(
      "Auto-Find Missing Photos",
    );
  });

  it("retries through transient poll Load failed errors and still completes", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "startReleaseMediaArtAIScan").mockResolvedValue({
      release_id: 501,
      state: "running",
      phase: "analyzing",
      model: "google/gemini-3.5-flash-lite",
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      error: null,
      result: null,
    });
    vi.spyOn(api, "getReleaseMediaArtAIScanStatus")
      .mockResolvedValueOnce(IDLE_JOB) // mount check
      .mockRejectedValueOnce(new TypeError("Load failed"))
      .mockRejectedValueOnce(new TypeError("Load failed"))
      .mockResolvedValueOnce({
        release_id: 501,
        state: "done",
        phase: "done",
        model: "google/gemini-3.5-flash-lite",
        targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
        error: null,
        result: DONE_RESULT,
      });

    const onError = vi.fn();
    const onToast = vi.fn();

    render(
      <ReleaseAiScanPanel
        releaseId={501}
        detail={BASE_DETAIL}
        formatKind="vinyl"
        mediaArtStatus={READY_STATUS}
        discogsConfigured
        onJumpToResult={vi.fn()}
        onDetailPatched={vi.fn()}
        onSlotsRefresh={vi.fn()}
        onChanged={vi.fn()}
        onToast={onToast}
        onError={onError}
      />,
    );

    await act(async () => {
      await flushMicrotasks();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("studio-ai-scan-button"));
      await flushMicrotasks();
    });

    // Two transient poll failures must NOT abort or report an error
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
      await flushMicrotasks();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
      await flushMicrotasks();
    });
    expect(screen.getByTestId("studio-ai-scan-button")).toHaveTextContent("Analyzing with AI…");
    expect(onError).toHaveBeenLastCalledWith(null);

    // Third poll succeeds and completes
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
      await flushMicrotasks();
    });
    expect(onToast).toHaveBeenCalledWith(
      "AI scan found 1 side + back cover (3.5 Flash-Lite)",
    );
    expect(screen.getByTestId("studio-ai-scan-result")).toBeInTheDocument();
  });

  it("surfaces a friendly error after 5 consecutive poll failures", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "startReleaseMediaArtAIScan").mockResolvedValue({
      release_id: 501,
      state: "running",
      phase: "analyzing",
      model: "google/gemini-3.5-flash-lite",
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      error: null,
      result: null,
    });
    vi.spyOn(api, "getReleaseMediaArtAIScanStatus")
      .mockResolvedValueOnce(IDLE_JOB) // mount check
      .mockRejectedValue(new TypeError("Load failed"));

    const onError = vi.fn();

    render(
      <ReleaseAiScanPanel
        releaseId={501}
        detail={BASE_DETAIL}
        formatKind="vinyl"
        mediaArtStatus={READY_STATUS}
        discogsConfigured
        onJumpToResult={vi.fn()}
        onDetailPatched={vi.fn()}
        onSlotsRefresh={vi.fn()}
        onChanged={vi.fn()}
        onToast={vi.fn()}
        onError={onError}
      />,
    );

    await act(async () => {
      await flushMicrotasks();
      fireEvent.click(screen.getByTestId("studio-ai-scan-button"));
      await flushMicrotasks();
    });

    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
        await flushMicrotasks();
      });
    }

    expect(onError).toHaveBeenLastCalledWith(
      expect.stringMatching(/Connection interrupted while checking AI scan progress/i),
    );
    expect(screen.getByTestId("studio-ai-scan-button")).not.toBeDisabled();
  });

  it("surfaces backend error state and handles start rejection cleanly", async () => {
    vi.useFakeTimers();
    const startSpy = vi
      .spyOn(api, "startReleaseMediaArtAIScan")
      .mockResolvedValueOnce({
        release_id: 501,
        state: "running",
        phase: "fetching_photos",
        model: "google/gemini-3.5-flash-lite",
        targets: ["media"],
        error: null,
        result: null,
      })
      .mockRejectedValueOnce(new Error("Vision AI is not configured"));
    vi.spyOn(api, "getReleaseMediaArtAIScanStatus")
      .mockResolvedValueOnce(IDLE_JOB)
      .mockResolvedValueOnce({
        release_id: 501,
        state: "error",
        phase: "error",
        model: "google/gemini-3.5-flash-lite",
        targets: ["media"],
        error: "OpenRouter timed out",
        result: null,
      });

    const onError = vi.fn();

    render(
      <ReleaseAiScanPanel
        releaseId={501}
        detail={BASE_DETAIL}
        formatKind="vinyl"
        mediaArtStatus={READY_STATUS}
        discogsConfigured
        onJumpToResult={vi.fn()}
        onDetailPatched={vi.fn()}
        onSlotsRefresh={vi.fn()}
        onChanged={vi.fn()}
        onToast={vi.fn()}
        onError={onError}
      />,
    );

    await act(async () => {
      await flushMicrotasks();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("studio-ai-scan-button"));
      await flushMicrotasks();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
      await flushMicrotasks();
    });

    expect(onError).toHaveBeenLastCalledWith("OpenRouter timed out");
    expect(screen.getByTestId("studio-ai-scan-button")).not.toBeDisabled();

    // Immediate start rejection also surfaces error and resets button
    await act(async () => {
      fireEvent.click(screen.getByTestId("studio-ai-scan-button"));
      await flushMicrotasks();
    });
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenLastCalledWith("Vision AI is not configured");
    expect(screen.getByTestId("studio-ai-scan-button")).not.toBeDisabled();
  });

  it("resumes an already-running scan on mount and polls immediately on visibilitychange", async () => {
    const statusSpy = vi
      .spyOn(api, "getReleaseMediaArtAIScanStatus")
      .mockResolvedValueOnce({
        release_id: 501,
        state: "running",
        phase: "cropping",
        model: "google/gemini-3.5-flash-lite",
        targets: ["media"],
        error: null,
        result: null,
      })
      .mockResolvedValueOnce({
        release_id: 501,
        state: "done",
        phase: "done",
        model: "google/gemini-3.5-flash-lite",
        targets: ["media"],
        error: null,
        result: { ...DONE_RESULT, scanned_targets: ["media"] },
      });

    const onToast = vi.fn();
    render(
      <ReleaseAiScanPanel
        releaseId={501}
        detail={BASE_DETAIL}
        formatKind="vinyl"
        mediaArtStatus={READY_STATUS}
        discogsConfigured
        onJumpToResult={vi.fn()}
        onDetailPatched={vi.fn()}
        onSlotsRefresh={vi.fn()}
        onChanged={vi.fn()}
        onToast={onToast}
        onError={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("studio-ai-scan-button")).toHaveTextContent(
      "Cropping artwork…",
    );

    // Returning to the tab triggers an immediate re-poll without waiting for the 1200ms timer
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    fireEvent(document, new Event("visibilitychange"));

    await waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith("AI scan found 1 side (3.5 Flash-Lite)"),
    );
  });

  it("toggles No Discogs Photos / Restore in non-sandbox mode and hides it in sandbox mode", async () => {
    vi.spyOn(api, "getReleaseMediaArtAIScanStatus").mockResolvedValue(IDLE_JOB);
    const dismissSpy = vi
      .spyOn(api, "setMediaTriageDismissed")
      .mockResolvedValueOnce({
        release_id: 501,
        scopes: ["media"],
        triage_dismissals: { "501": ["media"] },
      })
      .mockResolvedValueOnce({
        release_id: 501,
        scopes: [],
        triage_dismissals: {},
      });

    const onTriageDismissalsChange = vi.fn();
    const onChanged = vi.fn();
    const onToast = vi.fn();
    const onError = vi.fn();

    const { rerender } = render(
      <ReleaseAiScanPanel
        releaseId={501}
        detail={BASE_DETAIL}
        formatKind="vinyl"
        mediaArtStatus={{ ...READY_STATUS, triage_dismissals: {} }}
        discogsConfigured
        onJumpToResult={vi.fn()}
        onDetailPatched={vi.fn()}
        onTriageDismissalsChange={onTriageDismissalsChange}
        onSlotsRefresh={vi.fn()}
        onChanged={onChanged}
        onToast={onToast}
        onError={onError}
      />,
    );

    const toggle = screen.getByTestId("studio-triage-dismiss-toggle");
    expect(toggle).toHaveTextContent("No Discogs Photos");
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(501, { dismissed: true, scopes: ["media"] }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("studio-triage-dismiss-toggle")).toHaveTextContent("Restore"),
    );
    expect(screen.getByTestId("studio-triage-dismiss-toggle")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("studio-triage-dismissed-badge")).toHaveTextContent(
      "No Discogs Photos",
    );
    expect(onTriageDismissalsChange).toHaveBeenCalledWith({ "501": ["media"] });
    expect(onToast).toHaveBeenCalledWith("Marked as lacking Discogs photos");
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Click again to restore
    fireEvent.click(screen.getByTestId("studio-triage-dismiss-toggle"));
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(501, { dismissed: false, scopes: ["media"] }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("studio-triage-dismiss-toggle")).toHaveTextContent(
        "No Discogs Photos",
      ),
    );
    expect(screen.getByTestId("studio-triage-dismiss-toggle")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.queryByTestId("studio-triage-dismissed-badge")).not.toBeInTheDocument();
    expect(onTriageDismissalsChange).toHaveBeenLastCalledWith({});
    expect(onToast).toHaveBeenLastCalledWith("Restored to triage queue");
    expect(onChanged).toHaveBeenCalledTimes(2);

    // Sandbox mode must hide the triage dismissal toggle completely
    rerender(
      <ReleaseAiScanPanel
        releaseId={501}
        detail={BASE_DETAIL}
        formatKind="vinyl"
        mediaArtStatus={{ ...READY_STATUS, triage_dismissals: {} }}
        discogsConfigured={false}
        sandboxMode
        onJumpToResult={vi.fn()}
        onDetailPatched={vi.fn()}
        onTriageDismissalsChange={onTriageDismissalsChange}
        onSlotsRefresh={vi.fn()}
        onChanged={onChanged}
        onToast={onToast}
        onError={onError}
      />,
    );
    expect(screen.queryByTestId("studio-triage-dismiss-toggle")).not.toBeInTheDocument();
  });

  it("offers free Keyless CV and a concise hint when Vision AI is not configured", async () => {
    const rescanSpy = vi.spyOn(api, "rescanMediaArt").mockResolvedValue({
      release_id: 501,
      media_art: {
        labels: ["/api/covers/501/media-art/rel_501_label_0_abcd1234.jpg"],
        discs: [],
        shells: [],
      },
      media_art_hidden: false,
      manual: false,
      slots: [
        {
          slot: 0,
          label: "LP 1 · Side A",
          category: "labels",
          filename: "rel_501_label_0_abcd1234.jpg",
          url: "/api/covers/501/media-art/rel_501_label_0_abcd1234.jpg",
          source_url: "https://i.discogs.com/label-a.jpg",
          cx: 0.5,
          cy: 0.5,
          r: 0.45,
          kind: "round_vinyl_disc",
        },
      ],
    });
    const onToast = vi.fn();
    const onOpenIntegrations = vi.fn();

    render(
      <ReleaseAiScanPanel
        releaseId={501}
        detail={BASE_DETAIL}
        formatKind="vinyl"
        mediaArtStatus={{ ...READY_STATUS, llm_configured: false }}
        discogsConfigured
        onOpenIntegrations={onOpenIntegrations}
        onDetailPatched={vi.fn()}
        onSlotsRefresh={vi.fn()}
        onChanged={vi.fn()}
        onToast={onToast}
        onError={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("studio-ai-scan-button")).not.toBeInTheDocument();
    expect(screen.getByText(/Vision AI not configured/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /configure in Settings/i }));
    expect(onOpenIntegrations).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("studio-rescan-cv-button"));
    await waitFor(() => expect(rescanSpy).toHaveBeenCalledWith(501));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith("Keyless CV found 1 side"));
  });
});
