import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReleasePreviewEditor } from "../components/ReleasePreviewEditor";
import { api } from "../lib/api";
import type { AIAssistProgress } from "../types";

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

const BASE_TRACKS = {
  release_id: 202,
  meta: {
    release_id: 202,
    status: "partial" as const,
    provider: "itunes" as const,
    itunes_collection_id: 55,
    itunes_collection_name: "Partial Digital",
    storefront: "us" as const,
    matched_tracks: 1,
    total_tracks: 3,
    manual: false,
    external_listen_url: null,
    external_listen_label: null,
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
    { position: "B2", title: "Track Three", duration: "3:30", type: "track" as const },
  ],
};

const RUNNING_AI: AIAssistProgress = {
  running: true,
  release_id: 202,
  release_title: "Partial OST",
  phase: "searching",
  step_message: "Searching Apple Music for missing tracks…",
  merge: true,
  matched_before: 1,
  matched_now: 1,
  total_tracks: 3,
  itunes_calls: 4,
  max_itunes_calls: 28,
  llm_calls: 1,
  cost_usd: 0.0012,
  discovered_albums: ["Bonus OST"],
  proposed_matches: [],
  logs: ["Query 1: Bonus OST (jp)", "Query 2: Track Two Composer A"],
  last_error: null,
  started_at: "2026-12-23T00:01:00Z",
  finished_at: null,
};

const DONE_WITH_PROPOSALS: AIAssistProgress = {
  ...RUNNING_AI,
  running: false,
  phase: "done",
  step_message: "Ready to review: 2 proposed matches",
  matched_now: 3,
  proposed_matches: [
    {
      track_index: 1,
      position: "B1",
      track_title: "Track Two",
      preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2.m4a",
      itunes_track_id: 901,
      matched_title: "Track Two Digital",
      matched_artist: "Composer A",
      match_score: 0.91,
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
      itunes_track_id: 902,
      matched_title: "Track Three",
      matched_artist: "Composer A",
      match_score: 0.98,
      source_album_id: 777,
      source_album_name: "Bonus OST",
      source_artist_name: "Composer A",
      storefront: "jp",
      match_source: "deterministic",
    },
  ],
  finished_at: "2026-12-23T00:01:04Z",
};

describe("ReleasePreviewEditor", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows a clean 1-line AI progress bar + Cancel button without raw logs or telemetry", async () => {
    vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue(BASE_TRACKS);
    vi.spyOn(api, "getPreviewAIAssistStatus").mockResolvedValue(RUNNING_AI);
    const startSpy = vi.spyOn(api, "startPreviewAIAssist").mockResolvedValue(RUNNING_AI);
    const cancelSpy = vi.spyOn(api, "cancelPreviewAIAssist").mockResolvedValue({
      ...RUNNING_AI,
      running: false,
      phase: "cancelled",
      step_message: "Cancelled",
      finished_at: "2026-12-23T00:01:03Z",
    });

    const user = userEvent.setup();
    render(
      <ReleasePreviewEditor
        releaseId={202}
        title="Partial OST"
        artists={["Composer A"]}
        llmConfigured
        llmModel="google/gemini-3.5-flash-lite"
        externalAiAssist={null}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByText("1/3 tracks")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "AI Find Missing" }));
    await waitFor(() =>
      expect(startSpy).toHaveBeenCalledWith(202, { merge: true, max_itunes_calls: 28 }),
    );

    // Render with running AI state to inspect progress UI
    const { rerender } = render(
      <ReleasePreviewEditor
        releaseId={202}
        title="Partial OST"
        artists={["Composer A"]}
        llmConfigured
        llmModel="google/gemini-3.5-flash-lite"
        externalAiAssist={RUNNING_AI}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    const progress = screen.getByTestId("preview-ai-progress");
    expect(progress).toHaveTextContent("Searching Apple Music for missing tracks…");
    expect(within(progress).getByRole("button", { name: "Cancel" })).toBeInTheDocument();

    // Raw scrollable pipeline logs and iTunes/Cost telemetry must be absent
    expect(screen.queryByLabelText("AI pipeline activity")).not.toBeInTheDocument();
    expect(screen.queryByText(/iTunes calls:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cost:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\$0\.0012/)).not.toBeInTheDocument();
    expect(screen.queryByText("Query 1: Bonus OST (jp)")).not.toBeInTheDocument();

    await user.click(within(progress).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1));

    // When done with zero proposals, shows concise zero-match hint (still no telemetry/logs)
    rerender(
      <ReleasePreviewEditor
        releaseId={202}
        title="Partial OST"
        artists={["Composer A"]}
        llmConfigured
        llmModel="google/gemini-3.5-flash-lite"
        externalAiAssist={{
          ...RUNNING_AI,
          running: false,
          phase: "done",
          proposed_matches: [],
          finished_at: "2026-12-23T00:01:05Z",
        }}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("preview-ai-progress")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "No reliable Apple Music matches found — consider marking Not on Apple Music",
      ),
    ).toBeInTheDocument();
  });

  it("reviews, previews, and applies selected AI proposed matches cleanly without activity clutter", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue(BASE_TRACKS);
    const applyProposalSpy = vi.spyOn(api, "applyPreviewAIAssist").mockResolvedValue({
      ...BASE_TRACKS,
      meta: { ...BASE_TRACKS.meta, matched_tracks: 2 },
      tracklist: [
        BASE_TRACKS.tracklist[0],
        {
          ...BASE_TRACKS.tracklist[1],
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2.m4a",
        },
        BASE_TRACKS.tracklist[2],
      ],
    });
    const onToast = vi.fn();
    const user = userEvent.setup();

    render(
      <ReleasePreviewEditor
        releaseId={202}
        title="Partial OST"
        artists={["Composer A"]}
        llmConfigured
        llmModel="google/gemini-3.5-flash-lite"
        externalAiAssist={DONE_WITH_PROPOSALS}
        onToast={onToast}
        onError={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("preview-ai-progress")).not.toBeInTheDocument();
    expect(screen.queryByText(/iTunes calls:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\$0\.0012/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Review proposed matches")).toBeInTheDocument();
    expect(screen.getByText("Bonus OST · Composer A · JP")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Preview draft Track Two" }));
    expect(screen.getByRole("button", { name: "Pause draft Track Two" })).toBeInTheDocument();

    await user.click(screen.getByLabelText("Select Track Three"));
    await user.click(screen.getByRole("button", { name: "Apply Selected (1)" }));
    await waitFor(() =>
      expect(applyProposalSpy).toHaveBeenCalledWith(202, {
        track_indices: [1],
        merge: true,
      }),
    );
    expect(onToast).toHaveBeenCalledWith("Applied 1 match (2/3 tracks)");
  });

  it("removes global Fill Missing / Replace All toggle, shows a single Apply button per candidate, and keeps Clear behind ConfirmDialog", async () => {
    vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue(BASE_TRACKS);
    vi.spyOn(api, "searchPreviewAlbums").mockResolvedValue({
      query: "Partial OST Composer A",
      storefront: "us",
      candidates: [
        {
          collection_id: 888,
          collection_name: "Candidate OST",
          artist_name: "Composer A",
          track_count: 3,
          release_date: "2025-01-01",
          artwork_url: null,
          storefront: "us",
          collection_view_url: null,
        },
      ],
    });
    const clearSpy = vi.spyOn(api, "clearReleasePreviews").mockResolvedValue({
      ...BASE_TRACKS,
      meta: { ...BASE_TRACKS.meta, status: "unchecked", matched_tracks: 0 },
    });
    const applySpy = vi.spyOn(api, "applyPreviewAlbum").mockResolvedValue(BASE_TRACKS);

    const user = userEvent.setup();
    const { rerender } = render(
      <ReleasePreviewEditor
        releaseId={202}
        title="Partial OST"
        artists={["Composer A"]}
        llmConfigured
        externalAiAssist={null}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByText("1/3 tracks")).toBeInTheDocument());

    // Global Fill Missing / Replace All mode switch is gone
    expect(screen.queryByRole("group", { name: "Apply mode" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fill Missing" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Replace All" })).not.toBeInTheDocument();

    // Clear still requires confirmation
    await user.click(screen.getByRole("button", { name: "Clear" }));
    const clearDlg = await screen.findByRole("dialog");
    expect(clearDlg).toHaveTextContent("Clear All Track Previews?");
    await user.click(within(clearDlg).getByRole("button", { name: "Clear All" }));
    await waitFor(() => expect(clearSpy).toHaveBeenCalledWith(202));

    // Candidate row shows exactly 1 Apply button (no Fill Smart / Fill by Order / Fill with AI)
    await user.click(screen.getByRole("button", { name: /^Search$/i }));
    await waitFor(() => expect(screen.getByText("Candidate OST")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Fill Smart/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Fill by Order/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Fill with AI/i })).not.toBeInTheDocument();

    const applyButtons = screen.getAllByRole("button", { name: "Apply" });
    expect(applyButtons).toHaveLength(1);

    // With LLM configured, Apply uses smart-first + AI alignment while preserving existing tracks
    await user.click(applyButtons[0]);
    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith(202, {
        itunes_collection_id: 888,
        storefront: "us",
        match_mode: "ai",
        merge: true,
      }),
    );

    // Without LLM configured, Apply uses deterministic smart matching while preserving existing tracks
    rerender(
      <ReleasePreviewEditor
        releaseId={202}
        title="Partial OST"
        artists={["Composer A"]}
        llmConfigured={false}
        externalAiAssist={null}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(applySpy).toHaveBeenLastCalledWith(202, {
        itunes_collection_id: 888,
        storefront: "us",
        match_mode: "smart",
        merge: true,
      }),
    );
  });

  it("keeps manual per-track song picker, audio tryout, External Listen Link, Not on Apple Music, and Re-run Auto working", async () => {
    vi.stubGlobal("Audio", FakeAudio);
    vi.spyOn(api, "getReleasePreviewTracks").mockResolvedValue(BASE_TRACKS);
    const searchSongsSpy = vi.spyOn(api, "searchPreviewSongs").mockResolvedValue({
      query: "Track Two Composer A",
      storefront: "us",
      candidates: [
        {
          track_id: 505,
          track_name: "Track Two (Single)",
          artist_name: "Composer A",
          collection_name: "Single EP",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2-single.m4a",
          artwork_url: null,
          duration_ms: 240000,
          storefront: "us",
        },
      ],
    });
    const setTrackSpy = vi.spyOn(api, "setTrackPreview").mockResolvedValue({
      ...BASE_TRACKS,
      meta: { ...BASE_TRACKS.meta, matched_tracks: 2 },
      tracklist: [
        BASE_TRACKS.tracklist[0],
        {
          ...BASE_TRACKS.tracklist[1],
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2-single.m4a",
        },
        BASE_TRACKS.tracklist[2],
      ],
    });
    const extLinkSpy = vi.spyOn(api, "setReleaseExternalListenLink").mockResolvedValue({
      ...BASE_TRACKS,
      meta: {
        ...BASE_TRACKS.meta,
        external_listen_url: "https://bandcamp.example/partial-ost",
        external_listen_label: "Bandcamp",
      },
    });
    const autoSpy = vi.spyOn(api, "resolveReleasePreviews").mockResolvedValue(BASE_TRACKS);
    const unavailSpy = vi.spyOn(api, "setReleasePreviewUnavailable").mockResolvedValue({
      ...BASE_TRACKS,
      meta: { ...BASE_TRACKS.meta, status: "unavailable" },
    });

    const user = userEvent.setup();
    render(
      <ReleasePreviewEditor
        releaseId={202}
        title="Partial OST"
        artists={["Composer A"]}
        llmConfigured
        externalAiAssist={null}
        onToast={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByText("1/3 tracks")).toBeInTheDocument());

    // Manual per-track song picker + audio tryout + assign
    await user.click(screen.getByRole("button", { name: "Find preview for Track Two" }));
    await user.click(screen.getByRole("button", { name: /Search Songs/i }));
    await waitFor(() => expect(searchSongsSpy).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "Preview Track Two (Single)" }));
    expect(screen.getByRole("button", { name: "Pause Track Two (Single)" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use" }));
    await waitFor(() =>
      expect(setTrackSpy).toHaveBeenCalledWith(202, 1, {
        preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/t2-single.m4a",
        itunes_track_id: 505,
        matched_title: "Track Two (Single)",
        matched_artist: "Composer A",
      }),
    );

    // External Listen Link save
    await user.type(
      screen.getByLabelText("External listen link"),
      "https://bandcamp.example/partial-ost",
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(extLinkSpy).toHaveBeenCalledWith(202, {
        url: "https://bandcamp.example/partial-ost",
      }),
    );

    // Re-run Auto and Not on Apple Music
    await user.click(screen.getByRole("button", { name: "Re-run Auto" }));
    await waitFor(() => expect(autoSpy).toHaveBeenCalledWith(202));

    await user.click(screen.getByRole("button", { name: "Not on Apple Music" }));
    await waitFor(() => expect(unavailSpy).toHaveBeenCalledWith(202, true));
  });
});
