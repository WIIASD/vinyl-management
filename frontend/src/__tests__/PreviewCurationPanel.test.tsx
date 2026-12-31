import { render, screen, waitFor, within } from "@testing-library/react";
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

    // Apply by Order updates inline tracklist and exposes preview play buttons (defaults to Fill Missing)
    expect(screen.getByRole("button", { name: "Fill Missing" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Fill by Order" }));
    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(201, {
        itunes_collection_id: 1659029354,
        storefront: "jp",
        match_mode: "order",
        merge: true,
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

    // Toggle to Replace All -> button flips, requires ConfirmDialog, and sends merge=false
    await user.click(screen.getByRole("button", { name: "Replace All" }));
    await user.click(screen.getByRole("button", { name: "Replace by Order" }));
    const replaceDialog = await screen.findByRole("dialog");
    expect(replaceDialog).toHaveTextContent("Replace All Track Previews?");
    expect(applySpy).toHaveBeenCalledTimes(1);

    await user.click(within(replaceDialog).getByRole("button", { name: "Cancel" }));
    expect(applySpy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Replace by Order" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace All" }),
    );
    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(2));
    expect(applySpy).toHaveBeenLastCalledWith(202, {
      itunes_collection_id: 777,
      storefront: "us",
      match_mode: "order",
      merge: false,
    });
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
    expect(screen.getByText("Artist X")).toBeInTheDocument();

    // Preview candidate inline with distinct key, then click Use
    await user.click(screen.getByRole("button", { name: "Preview Track Alpha (Single)" }));
    expect(screen.getByRole("button", { name: "Pause Track Alpha (Single)" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Use" }));
    await waitFor(() =>
      expect(setTrackSpy).toHaveBeenCalledWith(201, 1, {
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/alpha.m4a",
        itunes_track_id: 9001,
        matched_title: "Track Alpha (Single)",
        matched_artist: "Artist X",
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

  it("runs AI Find Missing as draft-only review report with group toggle, preview, and apply", async () => {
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
        merge: true,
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
          total_tracks: 3,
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
          { position: "B2", title: "Track Three", duration: "3:30", type: "track" },
        ],
      });

    const startSpy = vi.spyOn(api, "startPreviewAIAssist").mockResolvedValue({
      running: true,
      release_id: 202,
      release_title: "Partial OST",
      phase: "planning",
      step_message: "Planning search strategy...",
      merge: true,
      matched_before: 1,
      matched_now: 1,
      total_tracks: 3,
      itunes_calls: 0,
      max_itunes_calls: 28,
      llm_calls: 0,
      cost_usd: 0,
      discovered_albums: [],
      proposed_matches: [],
      logs: ["Started AI assist for Partial OST (1/3 matched, budget 28)"],
      last_error: null,
      started_at: "2026-12-23T00:01:00Z",
      finished_at: null,
    });

    const pollSpy = vi.spyOn(api, "getPreviewAIAssistStatus").mockResolvedValue({
      running: false,
      release_id: 202,
      release_title: "Partial OST",
      phase: "done",
      step_message: "Ready to review: 2 proposed match(es)",
      merge: true,
      matched_before: 1,
      matched_now: 3,
      total_tracks: 3,
      itunes_calls: 3,
      max_itunes_calls: 28,
      llm_calls: 2,
      cost_usd: 0.0012,
      discovered_albums: ["Bonus OST"],
      proposed_matches: [
        {
          track_index: 1,
          position: "B1",
          track_title: "Track Two",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2.m4a",
          itunes_track_id: 902,
          matched_title: "Track Two Digital",
          match_score: 0.92,
          source_album_id: 777,
          source_album_name: "Bonus OST",
          source_artist_name: "Composer A",
          storefront: "jp",
          match_source: "ai",
        },
        {
          track_index: 2,
          position: "B2",
          track_title: "Track Three",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t3.m4a",
          itunes_track_id: 903,
          matched_title: "Track Three",
          match_score: 0.95,
          source_album_id: 777,
          source_album_name: "Bonus OST",
          source_artist_name: "Composer A",
          storefront: "jp",
          match_source: "deterministic",
        },
      ],
      logs: [
        "Started AI assist for Partial OST (1/3 matched, budget 28)",
        "Anchor 'Track Two' -> 'Bonus OST': +2 draft track(s) (3/3)",
      ],
      last_error: null,
      started_at: "2026-12-23T00:01:00Z",
      finished_at: "2026-12-23T00:01:05Z",
    });

    const applyProposalSpy = vi.spyOn(api, "applyPreviewAIAssist").mockResolvedValue({
      release_id: 202,
      meta: {
        release_id: 202,
        status: "matched",
        provider: "itunes",
        itunes_collection_id: 777,
        itunes_collection_name: "Partial Digital + Bonus OST",
        storefront: "jp",
        matched_tracks: 2,
        total_tracks: 3,
        manual: true,
        checked_at: "2026-12-23T00:01:10Z",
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
        { position: "B2", title: "Track Three", duration: "3:30", type: "track" },
      ],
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
        matched_tracks: 3,
        total_tracks: 3,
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
        {
          position: "B2",
          title: "Track Three",
          duration: "3:30",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t3.m4a",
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

    // Select Partial OST -> button says AI Find Missing (merge=true) and active model pill is visible
    await user.click(screen.getByText("Partial OST"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "AI Find Missing" })).toBeInTheDocument(),
    );
    expect(screen.getByTestId("preview-ai-model-pill")).toHaveTextContent("AI: fake-model");
    const callsAfterSelect = getTracksSpy.mock.calls.length;

    // Click AI Find Missing -> starts job, polls to done WITHOUT refreshing DB tracklist
    await user.click(screen.getByRole("button", { name: "AI Find Missing" }));
    await waitFor(() =>
      expect(startSpy).toHaveBeenCalledWith(202, { merge: true, max_itunes_calls: 28 }),
    );
    expect(screen.getByLabelText("AI pipeline activity")).toBeInTheDocument();

    await waitFor(() => expect(pollSpy).toHaveBeenCalled(), { timeout: 3000 });
    await waitFor(() =>
      expect(screen.getByLabelText("Review proposed matches")).toBeInTheDocument(),
    );
    expect(getTracksSpy).toHaveBeenCalledTimes(callsAfterSelect);
    expect(screen.getByText("Bonus OST · Composer A · JP")).toBeInTheDocument();
    expect(screen.getByText("→ Track Two Digital")).toBeInTheDocument();
    expect(screen.getByText("→ Track Three")).toBeInTheDocument();
    expect(screen.getAllByText("by Composer A")).toHaveLength(2);
    expect(screen.getByText("AI")).toBeInTheDocument();
    expect(screen.getByText("$0.0012")).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith("AI draft ready: 2 proposed matches to review");
    expect(screen.getByRole("button", { name: "Apply Selected (2)" })).toBeInTheDocument();

    // Preview draft audio uses distinct key & plays inline
    await user.click(screen.getByRole("button", { name: "Preview draft Track Two" }));
    expect(screen.getByRole("button", { name: "Pause draft Track Two" })).toBeInTheDocument();

    // Toggle group checkbox off then on, then uncheck Track Three and apply only Track Two
    const groupCheckbox = screen.getByLabelText("Toggle all tracks from Bonus OST · Composer A · JP");
    await user.click(groupCheckbox);
    expect(screen.getByRole("button", { name: "Apply Selected (0)" })).toBeDisabled();
    await user.click(groupCheckbox);
    expect(screen.getByRole("button", { name: "Apply Selected (2)" })).toBeEnabled();
    await user.click(screen.getByLabelText("Select Track Three"));
    expect(screen.getByRole("button", { name: "Apply Selected (1)" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Apply Selected (1)" }));
    await waitFor(() =>
      expect(applyProposalSpy).toHaveBeenCalledWith(202, {
        track_indices: [1],
        merge: true,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText("Review proposed matches")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Track Tryout — 2/3 playable")).toBeInTheDocument();

    // Search candidate album -> Fill with AI button is visible and sends match_mode="ai"
    await user.click(screen.getByRole("button", { name: /^Search$/i }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Fill with AI" })).toBeInTheDocument(),
    );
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

  it("supports discarding draft matches, zero-match hint, Unavailable tab, and external links", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const statusWithUnavailable: PreviewStatusResponse = {
      ...SAMPLE_STATUS,
      unavailable_releases: 1,
      llm_configured: true,
      ai_assist: {
        running: false,
        release_id: 201,
        release_title: "結束バンド",
        phase: "done",
        step_message: "Ready to review: 1 proposed match(es)",
        merge: false,
        matched_before: 0,
        matched_now: 1,
        total_tracks: 2,
        itunes_calls: 2,
        max_itunes_calls: 28,
        llm_calls: 0,
        cost_usd: 0,
        discovered_albums: ["Draft Album"],
        proposed_matches: [
          {
            track_index: 0,
            position: "A1",
            track_title: "青春コンプレックス",
            preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/d1.m4a",
            itunes_track_id: 111,
            matched_title: "Seishun Complex",
            match_score: 0.9,
            source_album_id: 444,
            source_album_name: "Draft Album",
            source_artist_name: "Kessoku",
            storefront: "jp",
            match_source: "deterministic",
          },
        ],
        logs: [],
        last_error: null,
        started_at: "2026-12-23T01:00:00Z",
        finished_at: "2026-12-23T01:00:02Z",
      },
      releases: [
        ...(SAMPLE_STATUS.releases ?? []),
        {
          release_id: 204,
          title: "Vinyl Only Release",
          artists: ["Indie Artist"],
          track_count: 2,
          matched_tracks: 0,
          status: "unavailable",
          itunes_collection_id: null,
          itunes_collection_name: null,
          storefront: null,
          manual: true,
          external_listen_url: "https://open.spotify.com/album/demo123",
          external_listen_label: "Spotify",
          has_youtube_videos: false,
          checked_at: "2026-12-23T00:00:00Z",
        },
      ],
    };

    vi.spyOn(api, "getReleasePreviewTracks").mockImplementation(async (releaseId) => ({
      release_id: releaseId,
      meta: {
        release_id: releaseId,
        status: releaseId === 204 ? "unavailable" : "unmatched",
        provider: "itunes",
        itunes_collection_id: null,
        itunes_collection_name: null,
        storefront: null,
        matched_tracks: 0,
        total_tracks: 2,
        manual: releaseId === 204,
        external_listen_url:
          releaseId === 204 ? "https://open.spotify.com/album/demo123" : null,
        external_listen_label: releaseId === 204 ? "Spotify" : null,
        checked_at: "2026-12-23T00:00:00Z",
      },
      tracklist: [
        { position: "A1", title: "Track One", duration: "3:00", type: "track" },
        { position: "A2", title: "Track Two", duration: "3:00", type: "track" },
      ],
    }));

    const discardSpy = vi.spyOn(api, "discardPreviewAIAssist").mockResolvedValue({
      running: false,
      release_id: 201,
      release_title: "結束バンド",
      phase: "done",
      step_message: "Done: 0 new matches found",
      merge: false,
      matched_before: 0,
      matched_now: 0,
      total_tracks: 2,
      itunes_calls: 2,
      max_itunes_calls: 28,
      llm_calls: 0,
      cost_usd: 0,
      discovered_albums: [],
      proposed_matches: [],
      logs: [],
      last_error: null,
      started_at: "2026-12-23T01:00:00Z",
      finished_at: "2026-12-23T01:00:02Z",
    });

    const unavailSpy = vi.spyOn(api, "setReleasePreviewUnavailable").mockResolvedValue({
      release_id: 201,
      meta: {
        release_id: 201,
        status: "unavailable",
        provider: "itunes",
        itunes_collection_id: null,
        itunes_collection_name: null,
        storefront: null,
        matched_tracks: 0,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T01:01:00Z",
      },
      tracklist: [
        { position: "A1", title: "Track One", duration: "3:00", type: "track" },
        { position: "A2", title: "Track Two", duration: "3:00", type: "track" },
      ],
    });

    const extLinkSpy = vi.spyOn(api, "setReleaseExternalListenLink").mockResolvedValue({
      release_id: 201,
      meta: {
        release_id: 201,
        status: "unavailable",
        provider: "itunes",
        itunes_collection_id: null,
        itunes_collection_name: null,
        storefront: null,
        matched_tracks: 0,
        total_tracks: 2,
        manual: true,
        external_listen_url: "https://open.spotify.com/album/abc999",
        external_listen_label: "Spotify",
        checked_at: "2026-12-23T01:02:00Z",
      },
      tracklist: [
        { position: "A1", title: "Track One", duration: "3:00", type: "track" },
        { position: "A2", title: "Track Two", duration: "3:00", type: "track" },
      ],
    });
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue(statusWithUnavailable);

    const user = userEvent.setup();
    render(
      <PreviewCurationPanel
        status={statusWithUnavailable}
        onStatusUpdated={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    // Unavailable release excluded from Needs Attention tab
    expect(screen.getByRole("tab", { name: /Needs Attention \(2\)/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Unavailable \(1\)/i })).toBeInTheDocument();
    expect(screen.queryByText("Vinyl Only Release")).not.toBeInTheDocument();

    // Discard draft proposal shows zero-match hint
    await waitFor(() =>
      expect(screen.getByLabelText("Review proposed matches")).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(discardSpy).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByText(
          "No reliable Apple Music matches found — consider marking Not on Apple Music",
        ),
      ).toBeInTheDocument(),
    );

    // Mark Not on Apple Music -> flips button to Restore
    await user.click(screen.getByRole("button", { name: "Not on Apple Music" }));
    await waitFor(() => expect(unavailSpy).toHaveBeenCalledWith(201, true));
    expect(await screen.findByRole("button", { name: "Restore" })).toBeInTheDocument();

    // Save external Spotify link -> shows Open Spotify anchor
    await user.type(
      screen.getByLabelText("External listen link"),
      "https://open.spotify.com/album/abc999",
    );
    await user.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(extLinkSpy).toHaveBeenCalledWith(201, {
        url: "https://open.spotify.com/album/abc999",
      }),
    );
    expect(await screen.findByRole("link", { name: /Open Spotify/i })).toHaveAttribute(
      "href",
      "https://open.spotify.com/album/abc999",
    );

    // Unavailable tab lists Vinyl Only Release and disables auto/AI actions until restored
    await user.click(screen.getByRole("tab", { name: /Unavailable \(1\)/i }));
    expect(screen.getByRole("heading", { name: "Vinyl Only Release" })).toBeInTheDocument();
    const expectedTitle = "Marked Not on Apple Music — click Restore first";
    const aiBtn = screen.getByRole("button", { name: /AI Find (All|Missing)/ });
    const rerunBtn = screen.getByRole("button", { name: "Re-run Auto" });
    expect(aiBtn).toBeDisabled();
    expect(aiBtn).toHaveAttribute("title", expectedTitle);
    expect(rerunBtn).toBeDisabled();
    expect(rerunBtn).toHaveAttribute("title", expectedTitle);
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

  it("strips Various / Various Artists from default search query and shows matched_artist in Track Tryout and draft report", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    const compStatus: PreviewStatusResponse = {
      ...SAMPLE_STATUS,
      total_releases: 2,
      unmatched_releases: 2,
      partial_releases: 0,
      matched_releases: 0,
      ai_assist: {
        running: false,
        release_id: 301,
        release_title: "Compilation Vol. 1",
        phase: "done",
        step_message: "Ready to review: 1 proposed match(es)",
        merge: false,
        matched_before: 0,
        matched_now: 1,
        total_tracks: 1,
        itunes_calls: 1,
        max_itunes_calls: 28,
        llm_calls: 0,
        cost_usd: 0,
        discovered_albums: ["Compilation Vol. 1"],
        proposed_matches: [
          {
            track_index: 0,
            position: "A1",
            track_title: "Opening Cut",
            preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/open.m4a",
            itunes_track_id: 501,
            matched_title: "Opening Cut",
            matched_artist: "Guest Performer",
            match_score: 0.95,
            source_album_id: 801,
            source_album_name: "Compilation Vol. 1",
            source_artist_name: "Various Artists",
            storefront: "us",
            match_source: "deterministic",
          },
        ],
        logs: [],
        last_error: null,
        started_at: "2026-12-23T02:00:00Z",
        finished_at: "2026-12-23T02:00:02Z",
      },
      releases: [
        {
          release_id: 301,
          title: "Compilation Vol. 1",
          artists: ["Various Artists"],
          track_count: 1,
          matched_tracks: 1,
          status: "unmatched",
          itunes_collection_id: null,
          itunes_collection_name: null,
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: null,
        },
        {
          release_id: 302,
          title: "Anthology Two",
          artists: ["Various"],
          track_count: 1,
          matched_tracks: 0,
          status: "unmatched",
          itunes_collection_id: null,
          itunes_collection_name: null,
          storefront: "us",
          manual: false,
          has_youtube_videos: false,
          checked_at: null,
        },
      ],
    };

    vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue({
      release_id: 301,
      meta: {
        release_id: 301,
        status: "matched",
        provider: "itunes",
        itunes_collection_id: 801,
        itunes_collection_name: "Compilation Vol. 1",
        storefront: "us",
        matched_tracks: 1,
        total_tracks: 1,
        manual: true,
        checked_at: "2026-12-23T02:00:00Z",
      },
      tracklist: [
        {
          position: "A1",
          title: "Opening Cut",
          duration: "2:55",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/open.m4a",
          matched_title: "Opening Cut",
          matched_artist: "Track Tryout Artist",
          match_score: 0.99,
        },
      ],
    });

    const user = userEvent.setup();
    render(
      <PreviewCurationPanel
        status={compStatus}
        onStatusUpdated={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    const searchInput = screen.getByPlaceholderText(
      "Search iTunes or paste Apple Music album URL / ID...",
    );
    await waitFor(() => expect(searchInput).toHaveValue("Compilation Vol. 1"));

    // Draft report prefers matched_artist over source_artist_name
    expect(screen.getByText("by Guest Performer")).toBeInTheDocument();
    // Track Tryout displays matched_artist even when titles match
    expect(screen.getByText("by Track Tryout Artist")).toBeInTheDocument();

    // Switching to "Various" release strips "Various" too
    await user.click(screen.getByText("Anthology Two"));
    await waitFor(() => expect(searchInput).toHaveValue("Anthology Two"));
  });

  it("gates Clear all previews, Replace Smart, and Replace with AI behind ConfirmDialog while keeping fill mode instant", async () => {
    const llmStatus: PreviewStatusResponse = { ...SAMPLE_STATUS, llm_configured: true };
    const trackResp = {
      release_id: 202,
      meta: {
        release_id: 202,
        status: "partial" as const,
        provider: "itunes" as const,
        itunes_collection_id: 700,
        itunes_collection_name: "Existing Album",
        storefront: "us",
        matched_tracks: 1,
        total_tracks: 2,
        manual: true,
        checked_at: "2026-12-23T00:00:00Z",
      },
      tracklist: [
        {
          position: "A1",
          title: "Track One",
          duration: "3:00",
          type: "track" as const,
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t1.m4a",
        },
        { position: "B1", title: "Track Two", duration: "4:00", type: "track" as const },
      ],
    };
    vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue(trackResp);
    vi.spyOn(api, "getPreviewStatus").mockResolvedValue(llmStatus);
    vi.spyOn(api, "searchPreviewAlbums").mockResolvedValue({
      query: "Partial OST",
      storefront: "us",
      candidates: [
        {
          collection_id: 888,
          collection_name: "Candidate OST",
          artist_name: "Composer",
          track_count: 2,
          release_date: "2025-01-01",
          artwork_url: null,
          storefront: "us",
          collection_view_url: null,
        },
      ],
    });
    const clearSpy = vi.spyOn(api, "clearReleasePreviews").mockResolvedValue({
      ...trackResp,
      meta: { ...trackResp.meta, status: "unchecked", matched_tracks: 0 },
    });
    const applySpy = vi.spyOn(api, "applyPreviewAlbum").mockResolvedValue(trackResp);

    const user = userEvent.setup();
    render(
      <PreviewCurationPanel
        status={llmStatus}
        onStatusUpdated={vi.fn()}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await user.click(screen.getByText("Partial OST"));
    await waitFor(() => expect(screen.getByText("1/2 tracks")).toBeInTheDocument());

    // Clear all previews requires ConfirmDialog
    await user.click(screen.getByRole("button", { name: "Clear" }));
    const clearDialog = await screen.findByRole("dialog");
    expect(clearDialog).toHaveTextContent("Clear All Track Previews?");
    expect(clearSpy).not.toHaveBeenCalled();

    await user.click(within(clearDialog).getByRole("button", { name: "Cancel" }));
    expect(clearSpy).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear All" }));
    await waitFor(() => expect(clearSpy).toHaveBeenCalledTimes(1));

    // Search album candidates
    await user.click(screen.getByRole("button", { name: /^Search$/i }));
    await waitFor(() => expect(screen.getByText("Candidate OST")).toBeInTheDocument());

    // Fill mode remains 1-click instant
    await user.click(screen.getByRole("button", { name: "Fill Smart" }));
    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Switch to Replace All -> Replace Smart & Replace with AI both require ConfirmDialog
    await user.click(screen.getByRole("button", { name: "Replace All" }));

    await user.click(screen.getByRole("button", { name: "Replace Smart" }));
    let dlg = await screen.findByRole("dialog");
    expect(dlg).toHaveTextContent("Replace All Track Previews?");
    expect(applySpy).toHaveBeenCalledTimes(1);
    await user.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(applySpy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Replace Smart" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace All" }));
    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(2));
    expect(applySpy).toHaveBeenLastCalledWith(202, {
      itunes_collection_id: 888,
      storefront: "us",
      match_mode: "smart",
      merge: false,
    });

    await user.click(screen.getByRole("button", { name: "Replace with AI" }));
    dlg = await screen.findByRole("dialog");
    expect(dlg).toHaveTextContent("Replace All Track Previews?");
    expect(applySpy).toHaveBeenCalledTimes(2);
    await user.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(applySpy).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "Replace with AI" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace All" }));
    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(3));
    expect(applySpy).toHaveBeenLastCalledWith(202, {
      itunes_collection_id: 888,
      storefront: "us",
      match_mode: "ai",
      merge: false,
    });
  });
});
