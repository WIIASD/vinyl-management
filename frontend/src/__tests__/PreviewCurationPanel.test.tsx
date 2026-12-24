import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreviewCurationPanel } from "../components/PreviewCurationPanel";
import { api } from "../lib/api";
import type { PreviewStatusResponse } from "../types";

class FakeAudio {
  src = "";
  preload = "";
  paused = true;
  currentTime = 0;
  duration = 30;
  volume = 1;
  listeners: Record<string, Array<() => void>> = {};

  addEventListener(event: string, cb: () => void) {
    (this.listeners[event] ??= []).push(cb);
  }
  emit(event: string) {
    for (const cb of this.listeners[event] ?? []) cb();
  }
  play() {
    this.paused = false;
    this.emit("playing");
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.emit("pause");
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  load() {}
}

const SAMPLE_STATUS: PreviewStatusResponse = {
  total_releases: 3,
  matched_releases: 1,
  partial_releases: 1,
  unmatched_releases: 1,
  unchecked_releases: 0,
  total_tracks: 5,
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
  unmatched: [
    {
      release_id: 201,
      title: "結束バンド",
      artists: ["結束バンド"],
      track_count: 2,
      matched_tracks: 0,
      status: "unmatched",
      has_youtube_videos: true,
    },
  ],
  releases: [
    {
      release_id: 201,
      title: "結束バンド",
      artists: ["結束バンド"],
      track_count: 2,
      matched_tracks: 0,
      status: "unmatched",
      itunes_collection_id: null,
      itunes_collection_name: null,
      storefront: "jp",
      manual: false,
      has_youtube_videos: true,
      checked_at: "2026-12-23T00:00:00Z",
    },
    {
      release_id: 202,
      title: "Partial OST",
      artists: ["Composer A"],
      track_count: 2,
      matched_tracks: 1,
      status: "partial",
      itunes_collection_id: 55,
      itunes_collection_name: "Partial Digital",
      storefront: "us",
      manual: false,
      has_youtube_videos: false,
      checked_at: "2026-12-23T00:00:00Z",
    },
    {
      release_id: 203,
      title: "Complete Album",
      artists: ["Composer B"],
      track_count: 1,
      matched_tracks: 1,
      status: "matched",
      itunes_collection_id: 66,
      itunes_collection_name: "Complete Digital",
      storefront: "us",
      manual: false,
      has_youtube_videos: false,
      checked_at: "2026-12-23T00:00:00Z",
    },
  ],
};

describe("PreviewCurationPanel", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("filters releases, searches iTunes, applies by order, and plays track inline", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const getTracksSpy = vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue({
      release_id: 201,
      meta: {
        release_id: 201,
        status: "unmatched",
        provider: "itunes",
        itunes_collection_id: null,
        itunes_collection_name: null,
        storefront: "jp",
        matched_tracks: 0,
        total_tracks: 2,
        manual: false,
        checked_at: "2026-12-23T00:00:00Z",
      },
      tracklist: [
        { position: "A1", title: "青春コンプレックス", duration: "3:23", type: "track" },
        { position: "A2", title: "ひとりぼっち東京", duration: "3:52", type: "track" },
      ],
    });
    const searchSpy = vi.spyOn(api, "searchPreviewAlbums").mockResolvedValue({
      query: "結束バンド 結束バンド",
      storefront: "jp",
      candidates: [
        {
          collection_id: 1659029354,
          collection_name: "Kessoku Band",
          artist_name: "Kessoku Band",
          track_count: 14,
          artwork_url: "https://is1-ssl.mzstatic.com/art/k.jpg",
          release_date: "2022-12-25T00:00:00Z",
          storefront: "jp",
          collection_view_url: "https://music.apple.com/jp/album/1659029354",
        },
      ],
    });
    const applySpy = vi.spyOn(api, "applyPreviewAlbum").mockResolvedValue({
      release_id: 201,
      meta: {
        release_id: 201,
        status: "matched",
        provider: "itunes",
        itunes_collection_id: 1659029354,
        itunes_collection_name: "Kessoku Band",
        storefront: "jp",
        matched_tracks: 2,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T00:01:00Z",
      },
      tracklist: [
        {
          position: "A1",
          title: "青春コンプレックス",
          duration: "3:23",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/k1.m4a",
        },
        {
          position: "A2",
          title: "ひとりぼっち東京",
          duration: "3:52",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/k2.m4a",
        },
      ],
    });
    const statusSpy = vi.spyOn(api, "getPreviewStatus").mockResolvedValue(SAMPLE_STATUS);
    const onStatusUpdated = vi.fn();
    const onToast = vi.fn();
    const onError = vi.fn();

    const user = userEvent.setup();
    render(
      <PreviewCurationPanel
        status={SAMPLE_STATUS}
        onStatusUpdated={onStatusUpdated}
        onToast={onToast}
        onError={onError}
      />,
    );

    // Default tab is Needs Attention -> shows unmatched + partial, hides matched
    await waitFor(() => expect(getTracksSpy).toHaveBeenCalledWith(201));
    expect(screen.getByText("Partial OST")).toBeInTheDocument();
    expect(screen.queryByText("Complete Album")).not.toBeInTheDocument();

    // CJK title defaults storefront to JP
    expect(screen.getByLabelText("iTunes storefront")).toHaveValue("jp");

    // Search iTunes
    await user.click(screen.getByRole("button", { name: /^Search$/i }));
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Kessoku Band")).toBeInTheDocument();

    // Apply by Order updates inline tracklist and exposes preview play buttons (0/2 -> Replace All)
    expect(screen.getByRole("button", { name: "Replace All" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Replace by Order" }));
    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(201, {
        itunes_collection_id: 1659029354,
        storefront: "jp",
        match_mode: "order",
        merge: false,
      }),
    );
    await waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(1));
    expect(onStatusUpdated).toHaveBeenCalledWith(SAMPLE_STATUS);
    expect(screen.getByText("Track Tryout — 2/2 playable")).toBeInTheDocument();

    // Inline tryout play works directly inside Settings curation panel
    await user.click(screen.getByRole("button", { name: "Preview 青春コンプレックス" }));
    expect(screen.getByRole("button", { name: "Pause 青春コンプレックス" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Stop/i })).toBeInTheDocument();
  });

  it("defaults partial releases to Fill Missing (merge=true) and toggles to Replace All", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    vi.spyOn(api, "getReleasePreviewTracks").mockImplementation(async (releaseId) => ({
      release_id: releaseId,
      meta: {
        release_id: releaseId,
        status: releaseId === 202 ? "partial" : "unmatched",
        provider: "itunes",
        itunes_collection_id: releaseId === 202 ? 55 : null,
        itunes_collection_name: releaseId === 202 ? "Partial Digital" : null,
        storefront: "us",
        matched_tracks: releaseId === 202 ? 1 : 0,
        total_tracks: 2,
        manual: false,
        checked_at: "2026-12-23T00:00:00Z",
      },
      tracklist: [
        {
          position: "A1",
          title: "Track One",
          duration: "3:00",
          type: "track",
          preview_url:
            releaseId === 202 ? "https://audio-ssl.itunes.apple.com/itunes-assets/t1.m4a" : null,
        },
        { position: "B1", title: "Track Two", duration: "4:00", type: "track" },
      ],
    }));
    vi.spyOn(api, "searchPreviewAlbums").mockResolvedValue({
      query: "Partial OST Composer A",
      storefront: "us",
      candidates: [
        {
          collection_id: 777,
          collection_name: "Bonus Disc OST",
          artist_name: "Composer A",
          track_count: 1,
          artwork_url: null,
          release_date: "2024-01-01T00:00:00Z",
          storefront: "us",
          collection_view_url: null,
        },
      ],
    });
    const applySpy = vi.spyOn(api, "applyPreviewAlbum").mockResolvedValue({
      release_id: 202,
      meta: {
        release_id: 202,
        status: "matched",
        provider: "itunes",
        itunes_collection_id: 777,
        itunes_collection_name: "Partial Digital + Bonus Disc OST",
        storefront: "us",
        matched_tracks: 2,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T00:01:00Z",
      },
      tracklist: [
        {
          position: "A1",
          title: "Track One",
          duration: "3:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t1.m4a",
        },
        {
          position: "B1",
          title: "Track Two",
          duration: "4:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2.m4a",
        },
      ],
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue(SAMPLE_STATUS);

    const user = userEvent.setup();
    render(
      <PreviewCurationPanel
        status={SAMPLE_STATUS}
        onStatusUpdated={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    // Switch to Partial OST -> auto-selects Fill Missing
    await user.click(screen.getByText("Partial OST"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Fill Missing" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );

    await user.click(screen.getByRole("button", { name: /^Search$/i }));
    await waitFor(() => expect(screen.getByText("Bonus Disc OST")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Fill Smart" }));
    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(202, {
        itunes_collection_id: 777,
        storefront: "us",
        match_mode: "smart",
        merge: true,
      }),
    );

    // Toggle to Replace All -> button flips and merge=false is sent
    await user.click(screen.getByRole("button", { name: "Replace All" }));
    await user.click(screen.getByRole("button", { name: "Replace by Order" }));
    await waitFor(() =>
      expect(applySpy).toHaveBeenLastCalledWith(202, {
        itunes_collection_id: 777,
        storefront: "us",
        match_mode: "order",
        merge: false,
      }),
    );
  });

  it("supports per-track song search, assign, and remove", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue({
      release_id: 201,
      meta: {
        release_id: 201,
        status: "unmatched",
        provider: "itunes",
        itunes_collection_id: null,
        itunes_collection_name: null,
        storefront: "jp",
        matched_tracks: 0,
        total_tracks: 2,
        manual: false,
        checked_at: "2026-12-23T00:00:00Z",
      },
      tracklist: [
        { position: "", title: "Side A", duration: "", type: "heading" },
        { position: "A1", title: "Track Alpha", duration: "3:10", type: "track" },
        { position: "A2", title: "Track Beta", duration: "4:05", type: "track" },
      ],
    });
    const searchSongsSpy = vi.spyOn(api, "searchPreviewSongs").mockResolvedValue({
      query: "Track Alpha 結束バンド",
      storefront: "jp",
      candidates: [
        {
          track_id: 9001,
          track_name: "Track Alpha (Single)",
          artist_name: "Artist X",
          collection_name: "Single EP",
          duration_ms: 190000,
          artwork_url: "https://is1-ssl.mzstatic.com/art/a.jpg",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/alpha.m4a",
          storefront: "jp",
        },
      ],
    });
    const setTrackSpy = vi.spyOn(api, "setTrackPreview").mockResolvedValue({
      release_id: 201,
      meta: {
        release_id: 201,
        status: "partial",
        provider: "itunes",
        itunes_collection_id: null,
        itunes_collection_name: null,
        storefront: "jp",
        matched_tracks: 1,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T00:02:00Z",
      },
      tracklist: [
        { position: "", title: "Side A", duration: "", type: "heading" },
        {
          position: "A1",
          title: "Track Alpha",
          duration: "3:10",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/alpha.m4a",
        },
        { position: "A2", title: "Track Beta", duration: "4:05", type: "track" },
      ],
    });
    const clearTrackSpy = vi.spyOn(api, "clearTrackPreview").mockResolvedValue({
      release_id: 201,
      meta: {
        release_id: 201,
        status: "unmatched",
        provider: "itunes",
        itunes_collection_id: null,
        itunes_collection_name: null,
        storefront: "jp",
        matched_tracks: 0,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T00:03:00Z",
      },
      tracklist: [
        { position: "", title: "Side A", duration: "", type: "heading" },
        { position: "A1", title: "Track Alpha", duration: "3:10", type: "track" },
        { position: "A2", title: "Track Beta", duration: "4:05", type: "track" },
      ],
    });
    const statusSpy = vi.spyOn(api, "getPreviewStatus").mockResolvedValue(SAMPLE_STATUS);

    const user = userEvent.setup();
    render(
      <PreviewCurationPanel
        status={SAMPLE_STATUS}
        onStatusUpdated={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Find preview for Track Alpha" })).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("button", { name: "Remove preview for Track Alpha" }),
    ).not.toBeInTheDocument();

    // Open single-track song picker for Track Alpha (index 1 because index 0 is Side A heading)
    await user.click(screen.getByRole("button", { name: "Find preview for Track Alpha" }));
    expect(screen.getByText(/Matching track A1/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Search Songs/i }));
    await waitFor(() => expect(searchSongsSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Track Alpha (Single)")).toBeInTheDocument();

    // Preview candidate inline with distinct key, then click Use
    await user.click(screen.getByRole("button", { name: "Preview Track Alpha (Single)" }));
    expect(screen.getByRole("button", { name: "Pause Track Alpha (Single)" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Use" }));
    await waitFor(() =>
      expect(setTrackSpy).toHaveBeenCalledWith(201, 1, {
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/alpha.m4a",
        itunes_track_id: 9001,
        matched_title: "Track Alpha (Single)",
      }),
    );
    await waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Track Tryout — 1/2 playable")).toBeInTheDocument();

    // Now Remove preview button appears -> click it to unlink single track
    await user.click(screen.getByRole("button", { name: "Remove preview for Track Alpha" }));
    await waitFor(() => expect(clearTrackSpy).toHaveBeenCalledWith(201, 1));
    await waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Track Tryout — 0/2 playable")).toBeInTheDocument();
  });

  it("runs AI Find Missing with live polling log and supports Fill with AI on candidates", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const statusWithLLM: PreviewStatusResponse = {
      ...SAMPLE_STATUS,
      llm_configured: true,
      llm_model: "fake-model",
      ai_assist: {
        running: false,
        release_id: null,
        release_title: null,
        phase: "idle",
        step_message: null,
        matched_before: 0,
        matched_now: 0,
        total_tracks: 0,
        itunes_calls: 0,
        max_itunes_calls: 28,
        llm_calls: 0,
        cost_usd: 0,
        discovered_albums: [],
        logs: [],
        last_error: null,
        started_at: null,
        finished_at: null,
      },
    };

    const getTracksSpy = vi
      .spyOn(api, "getReleasePreviewTracks")
      .mockResolvedValue({
        release_id: 202,
        meta: {
          release_id: 202,
          status: "partial",
          provider: "itunes",
          itunes_collection_id: 55,
          itunes_collection_name: "Partial Digital",
          storefront: "us",
          matched_tracks: 1,
          total_tracks: 2,
          manual: false,
          checked_at: "2026-12-23T00:00:00Z",
        },
        tracklist: [
          {
            position: "A1",
            title: "Track One",
            duration: "3:00",
            type: "track",
            preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t1.m4a",
          },
          { position: "B1", title: "Track Two", duration: "4:00", type: "track" },
        ],
      });

    const startSpy = vi.spyOn(api, "startPreviewAIAssist").mockResolvedValue({
      running: true,
      release_id: 202,
      release_title: "Partial OST",
      phase: "planning",
      step_message: "Planning search strategy...",
      matched_before: 1,
      matched_now: 1,
      total_tracks: 2,
      itunes_calls: 0,
      max_itunes_calls: 28,
      llm_calls: 0,
      cost_usd: 0,
      discovered_albums: [],
      logs: ["Started AI assist for Partial OST (1/2 matched, budget 28)"],
      last_error: null,
      started_at: "2026-12-23T00:01:00Z",
      finished_at: null,
    });

    const pollSpy = vi.spyOn(api, "getPreviewAIAssistStatus").mockResolvedValue({
      running: false,
      release_id: 202,
      release_title: "Partial OST",
      phase: "done",
      step_message: "Done: 2/2 tracks matched",
      matched_before: 1,
      matched_now: 2,
      total_tracks: 2,
      itunes_calls: 3,
      max_itunes_calls: 28,
      llm_calls: 2,
      cost_usd: 0.0012,
      discovered_albums: ["Bonus OST"],
      logs: [
        "Started AI assist for Partial OST (1/2 matched, budget 28)",
        "Anchor 'Track Two' -> 'Bonus OST': +1 track(s) (2/2)",
      ],
      last_error: null,
      started_at: "2026-12-23T00:01:00Z",
      finished_at: "2026-12-23T00:01:05Z",
    });

    vi.spyOn(api, "searchPreviewAlbums").mockResolvedValue({
      query: "Partial OST Composer A",
      storefront: "us",
      candidates: [
        {
          collection_id: 777,
          collection_name: "Bonus OST",
          artist_name: "Composer A",
          track_count: 2,
          artwork_url: null,
          release_date: "2024-01-01T00:00:00Z",
          storefront: "us",
          collection_view_url: null,
        },
      ],
    });

    const applySpy = vi.spyOn(api, "applyPreviewAlbum").mockResolvedValue({
      release_id: 202,
      meta: {
        release_id: 202,
        status: "matched",
        provider: "itunes",
        itunes_collection_id: 777,
        itunes_collection_name: "Partial Digital + Bonus OST",
        storefront: "us",
        matched_tracks: 2,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T00:02:00Z",
      },
      tracklist: [
        {
          position: "A1",
          title: "Track One",
          duration: "3:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t1.m4a",
        },
        {
          position: "B1",
          title: "Track Two",
          duration: "4:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2.m4a",
        },
      ],
    });

    vi.spyOn(api, "getPreviewStatus").mockResolvedValue(statusWithLLM);
    const onToast = vi.fn();

    const user = userEvent.setup();
    render(
      <PreviewCurationPanel
        status={statusWithLLM}
        onStatusUpdated={vi.fn()}
        onToast={onToast}
        onError={vi.fn()}
      />,
    );

    // Select Partial OST -> button says AI Find Missing (merge=true)
    await user.click(screen.getByText("Partial OST"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "AI Find Missing" })).toBeInTheDocument(),
    );

    // Click AI Find Missing -> starts job, shows activity panel, polls to done
    await user.click(screen.getByRole("button", { name: "AI Find Missing" }));
    await waitFor(() =>
      expect(startSpy).toHaveBeenCalledWith(202, { merge: true, max_itunes_calls: 28 }),
    );
    expect(screen.getByLabelText("AI pipeline activity")).toBeInTheDocument();
    expect(
      screen.getByText("Started AI assist for Partial OST (1/2 matched, budget 28)"),
    ).toBeInTheDocument();

    // Update tracks mock before poll completes to verify tracklist refresh
    getTracksSpy.mockResolvedValue({
      release_id: 202,
      meta: {
        release_id: 202,
        status: "matched",
        provider: "itunes",
        itunes_collection_id: 777,
        itunes_collection_name: "Partial Digital + Bonus OST",
        storefront: "us",
        matched_tracks: 2,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T00:01:05Z",
      },
      tracklist: [
        {
          position: "A1",
          title: "Track One",
          duration: "3:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t1.m4a",
        },
        {
          position: "B1",
          title: "Track Two",
          duration: "4:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2.m4a",
        },
      ],
    });

    await waitFor(() => expect(pollSpy).toHaveBeenCalled(), { timeout: 3000 });
    await waitFor(() =>
      expect(screen.getByText("Track Tryout — 2/2 playable")).toBeInTheDocument(),
    );
    expect(
      screen.getByText("Anchor 'Track Two' -> 'Bonus OST': +1 track(s) (2/2)"),
    ).toBeInTheDocument();
    expect(screen.getByText("$0.0012")).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith("AI assist done: 2/2 tracks matched");

    // Search candidate album -> Fill with AI button is visible and sends match_mode="ai"
    await user.click(screen.getByRole("button", { name: /^Search$/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Fill with AI" })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Fill with AI" }));
    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(202, {
        itunes_collection_id: 777,
        storefront: "us",
        match_mode: "ai",
        merge: true,
      }),
    );
  });

  it("shows matched_title sub-line and AI badge only when matched title differs", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue({
      release_id: 201,
      meta: {
        release_id: 201,
        status: "matched",
        provider: "itunes",
        itunes_collection_id: 123,
        itunes_collection_name: "Your Name",
        storefront: "jp",
        matched_tracks: 2,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T00:00:00Z",
      },
      tracklist: [
        {
          position: "A1",
          title: "夢灯籠",
          duration: "2:10",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/dl.m4a",
          matched_title: "Dream Lantern",
          match_score: 0.92,
        },
        {
          position: "A2",
          title: "Zenzenzense",
          duration: "4:45",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/zz.m4a",
          matched_title: "zenzenzense",
          match_score: 0.92,
        },
      ],
    });

    render(
      <PreviewCurationPanel
        status={SAMPLE_STATUS}
        onStatusUpdated={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByText("→ Dream Lantern")).toBeInTheDocument());
    expect(screen.getByText("AI")).toBeInTheDocument();
    expect(screen.queryByText(/→ zenzenzense/i)).not.toBeInTheDocument();
  });
});
