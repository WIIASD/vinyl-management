import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { parseVinylPressing } from "../lib/vinylPressing";
import { PressingStudioDrawer } from "../components/PressingStudioDrawer";
import { ReleaseAiScanPanel } from "../components/ReleaseAiScanPanel";
import { ReleaseDetailPage } from "../pages/ReleaseDetailPage";
import type { MediaArtStatusResponse, ReleaseDetail } from "../types";

const BASE_DETAIL: ReleaseDetail = {
  instance_id: 1,
  release_id: 500,
  folder_id: 1,
  date_added: "2026-10-01T00:00:00Z",
  rating: 4,
  title: "Nocturne Echoes",
  artists: ["Synthetic Quartet"],
  year: 2026,
  genres: ["Electronic"],
  styles: ["Ambient"],
  labels: [{ name: "Paper Moon", catno: "PM-1" }],
  formats: [{ name: "Vinyl", qty: "2", text: "Black", descriptions: ["LP"] }],
  cover_image: "https://example.com/cover.jpg",
  thumb: "https://example.com/cover.jpg",
  master_id: null,
  media_condition: null,
  sleeve_condition: null,
  notes_text: null,
  lowest_price: null,
  num_for_sale: null,
  price_updated_at: null,
  track_titles: ["Midnight Drift"],
  purchase: null,
  valuation: {
    fallback_value: 0,
    value_source: "raw",
    traded_market_value: null,
    last_known_price: null,
    gain_usd: null,
    gain_pct: null,
  },
  tracklist: [{ position: "A1", title: "Midnight Drift", duration: "4:12", type: "track" }],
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ReleaseDetailPage compact Photo Scan strip", () => {
  it("runs 1-click Auto-Find Missing Photos for missing targets only (protecting manual) and updates detail state", async () => {
    vi.spyOn(api, "getRelease").mockResolvedValue({
      ...BASE_DETAIL,
      media_art_targets: {
        media: {
          applicable: true,
          status: "manual",
          source: "manual",
          matched_count: 4,
          expected_count: 4,
        },
        back_cover: {
          applicable: true,
          status: "missing",
          source: "none",
          matched_count: 0,
          expected_count: 1,
        },
        gatefold: {
          applicable: true,
          status: "missing",
          source: "none",
          matched_count: 0,
          expected_count: 1,
        },
        inner_sleeves: {
          applicable: true,
          status: "complete",
          source: "ai",
          model: "google/gemini-3.5-flash-lite",
          model_short_label: "3.5 Flash-Lite",
          matched_count: 2,
          expected_count: 4,
        },
      },
    });
    vi.spyOn(api, "getCoverPalette").mockResolvedValue({ release_id: 500, palette: null });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_STATUS);
    vi.spyOn(api, "getReleaseMediaArtAIScanStatus").mockResolvedValue({
      release_id: 500,
      state: "idle",
      phase: "idle",
      model: null,
      targets: [],
      error: null,
      result: null,
    });
    const scanSpy = vi.spyOn(api, "startReleaseMediaArtAIScan").mockResolvedValue({
      release_id: 500,
      state: "done",
      phase: "done",
      model: "google/gemini-3.5-flash-lite",
      targets: ["back_cover", "gatefold"],
      error: null,
      result: {
        release_id: 500,
        media_art: {
          labels: ["/api/covers/500/media-art/rel_500_label_0_abcd1234.jpg", "", "", ""],
          discs: [],
          shells: [],
        },
        media_art_hidden: false,
        back_cover_image: "https://i.discogs.com/back.jpg",
        back_cover_automatic: true,
        gatefold_image: "https://i.discogs.com/gf.jpg",
        gatefold_automatic: true,
        model_used: "google/gemini-3.5-flash-lite",
        matched_sides: 0,
        back_cover_found: true,
        gatefold_found: true,
        scanned_targets: ["back_cover", "gatefold"],
        gallery_photo_count: 6,
        media_art_targets: {
          media: {
            applicable: true,
            status: "manual",
            source: "manual",
            matched_count: 4,
            expected_count: 4,
          },
          back_cover: {
            applicable: true,
            status: "complete",
            source: "ai",
            model: "google/gemini-3.5-flash-lite",
            model_short_label: "3.5 Flash-Lite",
            matched_count: 1,
            expected_count: 1,
          },
          gatefold: {
            applicable: true,
            status: "complete",
            source: "ai",
            model: "google/gemini-3.5-flash-lite",
            model_short_label: "3.5 Flash-Lite",
            matched_count: 1,
            expected_count: 1,
          },
          inner_sleeves: {
            applicable: true,
            status: "complete",
            source: "ai",
            model: "google/gemini-3.5-flash-lite",
            model_short_label: "3.5 Flash-Lite",
            matched_count: 2,
            expected_count: 4,
          },
        },
      },
    });
    const onChanged = vi.fn();

    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={onChanged}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await userEvent.click(studioBtn);

    // Opens directly on Discs with compact 1-click Photo Scan strip (no AI Scan tab or checklist)
    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(within(drawer).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();
    expect(within(drawer).queryByLabelText("Disc Labels")).not.toBeInTheDocument();
    expect(within(drawer).queryByLabelText("AI scan model")).not.toBeInTheDocument();

    const scanBtn = await within(drawer).findByTestId("studio-ai-scan-button");
    expect(scanBtn).toHaveTextContent("Auto-Find Missing Photos");
    await userEvent.click(scanBtn);
    await waitFor(() =>
      expect(scanSpy).toHaveBeenCalledWith(500, {
        targets: ["back_cover", "gatefold"],
        model: "google/gemini-3.5-flash-lite",
        overwrite_manual: false,
      }),
    );
    expect(
      await screen.findByText(/AI scan found back cover \+ gatefold \(3\.5 Flash-Lite\)/i),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("stage-media-art-ai-badge")).not.toBeInTheDocument();
    expect(await screen.findByTestId("studio-media-art-provenance")).toHaveTextContent(
      "Last AI · 3.5 Flash-Lite",
    );
    expect(await screen.findByTestId("studio-ai-scan-result")).toHaveTextContent(
      /Gatefold: Found/i,
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("disables Auto-Find Missing Photos when all applicable targets are manual/removed while keeping Keyless CV available", async () => {
    vi.spyOn(api, "getRelease").mockResolvedValue({
      ...BASE_DETAIL,
      media_art_targets: {
        media: {
          applicable: true,
          status: "manual",
          source: "manual",
          matched_count: 4,
          expected_count: 4,
        },
        back_cover: {
          applicable: true,
          status: "removed",
          source: "manual",
          matched_count: 0,
          expected_count: 1,
        },
        gatefold: {
          applicable: true,
          status: "manual",
          source: "manual",
          matched_count: 1,
          expected_count: 1,
        },
        inner_sleeves: {
          applicable: true,
          status: "removed",
          source: "manual",
          matched_count: 0,
          expected_count: 4,
        },
      },
    });
    vi.spyOn(api, "getCoverPalette").mockResolvedValue({ release_id: 500, palette: null });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_STATUS);
    vi.spyOn(api, "getReleaseMediaArtAIScanStatus").mockResolvedValue({
      release_id: 500,
      state: "idle",
      phase: "idle",
      model: null,
      targets: [],
      error: null,
      result: null,
    });
    const scanSpy = vi.spyOn(api, "startReleaseMediaArtAIScan");

    const user = userEvent.setup();
    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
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
    expect(within(drawer).getByTestId("studio-ai-scan-button")).toBeDisabled();
    expect(within(drawer).getByTestId("studio-rescan-cv-button")).toBeEnabled();
    expect(scanSpy).not.toHaveBeenCalled();
  });

  it("omits AI model provenance pill below the hero stage even when media_art_ai_model is present", async () => {
    vi.spyOn(api, "getCoverPalette").mockResolvedValue({ release_id: 500, palette: null });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_STATUS);
    vi.spyOn(api, "getRelease").mockResolvedValue({
      ...BASE_DETAIL,
      media_art: {
        labels: ["/api/covers/500/media-art/rel_500_label_0_abcd1234.jpg"],
        discs: [],
        shells: [],
      },
      media_art_hidden: false,
      media_art_ai_model: "google/gemini-3.5-flash-lite",
    });

    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Nocturne Echoes" })).toBeInTheDocument();
    expect(screen.queryByTestId("stage-media-art-ai-badge")).not.toBeInTheDocument();
  });

  it("hides AI Scan button when LLM is unconfigured and omits Photo Scan strip for digital-only releases", async () => {
    vi.spyOn(api, "getRelease").mockResolvedValue(BASE_DETAIL);
    vi.spyOn(api, "getCoverPalette").mockResolvedValue({ release_id: 500, palette: null });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue({ ...READY_STATUS, llm_configured: false });

    const { unmount } = render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Nocturne Echoes" })).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("open-pressing-studio-button"));
    const drawer = await screen.findByTestId("pressing-studio-drawer");
    expect(within(drawer).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId("studio-ai-scan-button")).not.toBeInTheDocument();
    expect(within(drawer).getByTestId("studio-rescan-cv-button")).toBeInTheDocument();
    unmount();

    vi.spyOn(api, "getRelease").mockResolvedValue({
      ...BASE_DETAIL,
      formats: [{ name: "File", qty: "1", text: "", descriptions: ["MP3"] }],
    });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_STATUS);
    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Nocturne Echoes" })).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("open-pressing-studio-button"));
    const digitalDrawer = await screen.findByTestId("pressing-studio-drawer");
    expect(within(digitalDrawer).queryByRole("tab", { name: "AI Scan" })).not.toBeInTheDocument();
    expect(within(digitalDrawer).queryByTestId("release-ai-scan-panel")).not.toBeInTheDocument();
  });

  it("propagates AI-detected gatefold and inner sleeves onto the live stage and clears provenance on remove", async () => {
    const gatefoldLeft = "https://i.discogs.com/gatefold-left.jpg";
    const gatefoldRight = "https://i.discogs.com/gatefold-right.jpg";
    const innerFront = "https://i.discogs.com/inner-front.jpg";
    vi.spyOn(api, "getRelease").mockResolvedValue(BASE_DETAIL);
    vi.spyOn(api, "getCoverPalette").mockResolvedValue({ release_id: 500, palette: null });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(READY_STATUS);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([]);
    vi.spyOn(api, "getReleaseMediaArtAIScanStatus").mockResolvedValue({
      release_id: 500,
      state: "idle",
      phase: "idle",
      model: null,
      targets: [],
      error: null,
      result: null,
    });
    vi.spyOn(api, "startReleaseMediaArtAIScan").mockResolvedValue({
      release_id: 500,
      state: "done",
      phase: "done",
      model: "google/gemini-3.5-flash-lite",
      targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
      error: null,
      result: {
        release_id: 500,
        media_art: null,
        media_art_hidden: false,
        back_cover_image: null,
        back_cover_automatic: false,
        gatefold_image: gatefoldLeft,
        gatefold_right_image: gatefoldRight,
        gatefold_automatic: true,
        inner_sleeves: [{ front: innerFront, back: null }, { front: null, back: null }],
        model_used: "google/gemini-3.5-flash-lite",
        matched_sides: 0,
        back_cover_found: false,
        gatefold_found: true,
        inner_sleeves_found: 1,
        scanned_targets: ["media", "back_cover", "gatefold", "inner_sleeves"],
        gallery_photo_count: 5,
      },
    });
    const setGatefoldSpy = vi.spyOn(api, "setGatefold").mockResolvedValue({
      release_id: 500,
      gatefold_image: null,
      gatefold_right_image: null,
      gatefold_automatic: false,
    });

    const user = userEvent.setup();
    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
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
    expect(screen.queryByRole("button", { name: /Open Gatefold/i })).not.toBeInTheDocument();

    await user.click(studioBtn);
    await user.click(await screen.findByTestId("studio-ai-scan-button"));

    expect(
      await screen.findByText(/AI scan found 0 sides \+ gatefold \+ 1 inner sleeve \(3\.5 Flash-Lite\)/i),
    ).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Open Gatefold/i })).toBeInTheDocument();
    expect(screen.queryByTestId("stage-media-art-ai-badge")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Highlight LP 1/i }));
    expect(await screen.findByRole("button", { name: /^Inner sleeve$/i })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Sleeve" }));
    await user.click(screen.getByRole("tab", { name: /Gatefold/i }));
    expect(await screen.findByTestId("gatefold-provenance-badge")).toHaveTextContent(
      "Auto-matched (AI)",
    );
    expect(screen.getByTestId("gatefold-provenance")).toHaveTextContent(
      /Matched by AI — pick another photo to change/i,
    );

    await user.click(screen.getByRole("tab", { name: "Inner sleeves" }));
    expect(await screen.findByText(/front · Auto/i)).toBeInTheDocument();
    expect(screen.getByTestId("inner-sleeve-provenance")).toHaveTextContent(
      /Matched automatically — pick another photo to change/i,
    );

    await user.click(screen.getByRole("tab", { name: /Gatefold/i }));
    await user.click(screen.getByRole("button", { name: "Remove Gatefold Interior" }));
    await waitFor(() => expect(setGatefoldSpy).toHaveBeenCalledWith(500, null, undefined));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Open Gatefold/i })).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId("gatefold-provenance")).not.toBeInTheDocument();
    expect(screen.queryByTestId("stage-media-art-ai-badge")).not.toBeInTheDocument();
  });

  it("invokes onRefreshDetail after Keyless CV and AI Auto-Crop All succeed", async () => {
    vi.spyOn(api, "getReleaseMediaArtAIScanStatus").mockResolvedValue({
      release_id: 500,
      state: "idle",
      phase: "idle",
      model: null,
      targets: [],
      error: null,
      result: null,
    });
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({
      release_id: 500,
      media_art: {
        labels: ["/api/covers/500/media-art/rel_500_label_0_abcd1234.jpg"],
        discs: [],
        shells: [],
      },
      media_art_hidden: false,
      manual: false,
      slots: [],
    });
    vi.spyOn(api, "rescanMediaArt").mockResolvedValue({
      release_id: 500,
      media_art: {
        labels: ["/api/covers/500/media-art/rel_500_label_0_abcd1234.jpg"],
        discs: [],
        shells: [],
      },
      media_art_hidden: false,
      manual: false,
      slots: [],
    });
    vi.spyOn(api, "aiAutofitAllMediaArt").mockResolvedValue({
      release_id: 500,
      media_art: {
        labels: ["/api/covers/500/media-art/rel_500_label_0_abcd1234.jpg"],
        discs: [],
        shells: [],
      },
      media_art_hidden: false,
      manual: false,
      slots: [],
      recalibrated: 1,
      skipped: 0,
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
    });
    const detailWithLabels: ReleaseDetail = {
      ...BASE_DETAIL,
      media_art: {
        labels: ["/api/covers/500/media-art/rel_500_label_0_abcd1234.jpg"],
        discs: [],
        shells: [],
      },
      media_art_hidden: false,
    };
    const onRefreshDetail = vi.fn();
    const user = userEvent.setup();

    const { unmount } = render(
      <ReleaseAiScanPanel
        releaseId={500}
        detail={detailWithLabels}
        formatKind="vinyl"
        mediaArtStatus={READY_STATUS}
        discogsConfigured
        onJumpToResult={vi.fn()}
        onDetailPatched={vi.fn()}
        onRefreshDetail={onRefreshDetail}
        onSlotsRefresh={vi.fn()}
        onChanged={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId("studio-rescan-cv-button"));
    await waitFor(() => expect(onRefreshDetail).toHaveBeenCalledTimes(1));
    unmount();

    render(
      <PressingStudioDrawer
        open
        initialTab="discs"
        onClose={vi.fn()}
        release={detailWithLabels}
        detail={detailWithLabels}
        coverSrc={detailWithLabels.cover_image ?? null}
        pressing={parseVinylPressing(detailWithLabels.formats)}
        mediaArtStatus={READY_STATUS}
        discogsConfigured
        savingMediaArt={false}
        onToggleMediaArt={vi.fn()}
        slotsRefreshKey="k1"
        onMediaArtUpdated={vi.fn()}
        onRefreshDetail={onRefreshDetail}
        onSlotsRefresh={vi.fn()}
        onChanged={vi.fn()}
        draftPressing={null}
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

    await user.click(await screen.findByTestId("studio-ai-autocrop-button"));
    await waitFor(() => expect(onRefreshDetail).toHaveBeenCalledTimes(2));
  });
});
