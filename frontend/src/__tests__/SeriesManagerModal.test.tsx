import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SeriesManagerModal } from "../components/SeriesManagerModal";
import { api } from "../lib/api";
import type {
  ReleaseSeriesResponse,
  ReleaseSummary,
  SeriesGroupSummary,
  SeriesRenameResponse,
  SeriesStatusResponse,
} from "../types";

function makeRelease(release_id: number, title: string): ReleaseSummary {
  return {
    instance_id: release_id * 10,
    release_id,
    folder_id: 1,
    date_added: "2026-09-01T00:00:00Z",
    rating: 0,
    title,
    artists: ["Composer"],
    year: 2024,
    genres: ["Stage & Screen"],
    styles: ["Soundtrack"],
    labels: [],
    formats: [],
    cover_image: null,
    thumb: null,
    master_id: null,
    media_condition: null,
    sleeve_condition: null,
    notes_text: null,
    lowest_price: null,
    num_for_sale: null,
    price_updated_at: null,
    track_titles: [],
    purchase: null,
    series: null,
    valuation: {
      fallback_value: 0,
      value_source: "marketplace",
      traded_market_value: null,
      last_known_price: null,
      gain_usd: null,
      gain_pct: null,
    },
  };
}

function makeStatus(series: SeriesGroupSummary[] = []): SeriesStatusResponse {
  return {
    llm_configured: false,
    llm_model: "",
    total_releases: 2,
    tagged_count: series.length,
    standalone_count: 0,
    untagged_count: 2 - series.length,
    manual_count: series.length,
    series,
  };
}

// Mirrors CollectionPage: every save calls onRefresh, which hands the modal a new items array.
function Harness({ initialRenameSeries = null }: { initialRenameSeries?: string | null }) {
  const [items, setItems] = useState<ReleaseSummary[]>(() => [
    {
      ...makeRelease(1, "Alpha OST"),
      series: initialRenameSeries
        ? { name: initialRenameSeries, media_type: "movie", source: "manual", confidence: "high" }
        : null,
    },
    makeRelease(2, "Beta OST"),
  ]);
  return (
    <SeriesManagerModal
      open
      items={items}
      initialRenameSeries={initialRenameSeries}
      onRefresh={() => setItems((prev) => prev.map((item) => ({ ...item })))}
      onClose={() => {}}
    />
  );
}

describe("SeriesManagerModal refresh after saving", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays on All Releases and keeps other drafts after saving one row", async () => {
    vi.spyOn(api, "getSeriesStatus").mockResolvedValue(makeStatus());
    const setReleaseSeries = vi
      .spyOn(api, "setReleaseSeries")
      .mockImplementation(
        async (releaseId): Promise<ReleaseSeriesResponse> => ({ release_id: releaseId, series: null }),
      );
    render(<Harness />);
    await waitFor(() => expect(api.getSeriesStatus).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: /All Releases/ }));

    fireEvent.change(screen.getByLabelText("Franchise for Alpha OST"), {
      target: { value: "Star Wars" },
    });
    fireEvent.change(screen.getByLabelText("Media type for Alpha OST"), {
      target: { value: "movie" },
    });
    fireEvent.change(screen.getByLabelText("Franchise for Beta OST"), { target: { value: "Ori" } });

    const alphaRow = screen.getByLabelText("Franchise for Alpha OST").parentElement!;
    await userEvent.click(within(alphaRow).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(setReleaseSeries).toHaveBeenCalledWith(1, {
        series_name: "Star Wars",
        media_type: "movie",
      }),
    );
    await waitFor(() => expect(api.getSeriesStatus).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("Franchise for Beta OST")).toHaveValue("Ori");
    expect(api.getSeriesStatus).toHaveBeenCalledTimes(2);
  });

  it("closes the rename editor after saving when opened for a franchise", async () => {
    const group: SeriesGroupSummary = {
      name: "Star Wars",
      media_type: "movie",
      count: 1,
      manual_count: 1,
    };
    vi.spyOn(api, "getSeriesStatus").mockResolvedValue(makeStatus([group]));
    const renameSeries = vi.spyOn(api, "renameSeries").mockResolvedValue({
      old_name: "Star Wars",
      new_name: "Star Wars",
      updated: 1,
    } satisfies SeriesRenameResponse);
    render(<Harness initialRenameSeries="Star Wars" />);

    const mediaSelect = await screen.findByLabelText("Media type for Star Wars");
    fireEvent.change(mediaSelect, { target: { value: "tv" } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(renameSeries).toHaveBeenCalledWith({
        old_name: "Star Wars",
        new_name: "Star Wars",
        media_type: "tv",
      }),
    );
    await waitFor(() => expect(api.getSeriesStatus).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText("Media type for Star Wars")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Rename \/ Merge/ })).toBeInTheDocument();
  });
});

describe("SeriesManagerModal Save all", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function editBothRows() {
    vi.spyOn(api, "getSeriesStatus").mockResolvedValue(makeStatus());
    render(<Harness />);
    await waitFor(() => expect(api.getSeriesStatus).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: /All Releases/ }));
    expect(screen.getByRole("button", { name: "Save all" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Franchise for Alpha OST"), {
      target: { value: "Star Wars" },
    });
    fireEvent.change(screen.getByLabelText("Media type for Alpha OST"), {
      target: { value: "movie" },
    });
    fireEvent.change(screen.getByLabelText("Franchise for Beta OST"), {
      target: { value: "Cuphead" },
    });
    fireEvent.change(screen.getByLabelText("Media type for Beta OST"), {
      target: { value: "game" },
    });
  }

  it("saves every edited row", async () => {
    const setReleaseSeries = vi
      .spyOn(api, "setReleaseSeries")
      .mockImplementation(
        async (releaseId): Promise<ReleaseSeriesResponse> => ({ release_id: releaseId, series: null }),
      );
    await editBothRows();
    await userEvent.click(screen.getByRole("button", { name: "Save all (2)" }));

    await waitFor(() => expect(setReleaseSeries).toHaveBeenCalledTimes(2));
    expect(setReleaseSeries).toHaveBeenCalledWith(1, { series_name: "Star Wars", media_type: "movie" });
    expect(setReleaseSeries).toHaveBeenCalledWith(2, { series_name: "Cuphead", media_type: "game" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save all" })).toBeDisabled());
    expect(api.getSeriesStatus).toHaveBeenCalledTimes(2);
  });

  it("keeps failed rows pending and reports how many saved", async () => {
    vi.spyOn(api, "setReleaseSeries").mockImplementation(
      async (releaseId): Promise<ReleaseSeriesResponse> => {
        if (releaseId === 2) throw new Error("Release 2 not found in collection");
        return { release_id: releaseId, series: null };
      },
    );
    await editBothRows();
    await userEvent.click(screen.getByRole("button", { name: "Save all (2)" }));

    expect(
      await screen.findByText("Saved 1 of 2. Release 2 not found in collection"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Franchise for Alpha OST")).toHaveValue("");
    expect(screen.getByLabelText("Franchise for Beta OST")).toHaveValue("Cuphead");
    expect(screen.getByRole("button", { name: "Save all (1)" })).toBeEnabled();
  });
});

describe("SeriesManagerModal confirmation guards", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("gates Re-tag AI Entries behind ConfirmDialog showing affected scope", async () => {
    vi.spyOn(api, "getSeriesStatus").mockResolvedValue({
      ...makeStatus(),
      llm_configured: true,
      llm_model: "test-model",
      total_releases: 5,
      tagged_count: 3,
      manual_count: 2,
      untagged_count: 2,
    });
    const autoTagSpy = vi.spyOn(api, "autoTagSeries").mockResolvedValue({
      processed: 3,
      tagged: 2,
      standalone: 1,
      skipped_manual: 2,
      series_count: 2,
      assignments: [],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 10,
        total_tokens: 20,
        cost_usd: 0.001,
        model: "test-model",
      },
    });

    const user = userEvent.setup();
    render(<Harness />);

    const retagBtn = await screen.findByRole("button", { name: "Re-tag AI Entries" });
    expect(screen.getByTestId("series-ai-model-pill")).toHaveTextContent("Model: test-model");
    await user.click(retagBtn);
    await waitFor(() =>
      expect(
        screen.getAllByRole("dialog").find((d) => d.textContent?.includes("Re-tag AI Entries?")),
      ).toBeTruthy(),
    );
    const dialog = screen
      .getAllByRole("dialog")
      .find((d) => d.textContent?.includes("Re-tag AI Entries?"))!;
    expect(dialog).toHaveTextContent("Re-tag AI Entries?");
    expect(dialog).toHaveTextContent("3 AI-tagged or untagged releases");
    expect(dialog).toHaveTextContent("2 manual tags will be preserved");
    expect(autoTagSpy).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(autoTagSpy).not.toHaveBeenCalled();

    await user.click(retagBtn);
    const confirmDialog = (await screen.findAllByRole("dialog")).find((d) =>
      d.textContent?.includes("Re-tag AI Entries?"),
    )!;
    await user.click(within(confirmDialog).getByRole("button", { name: "Re-tag AI" }));
    await waitFor(() => expect(autoTagSpy).toHaveBeenCalledTimes(1));
    expect(autoTagSpy).toHaveBeenCalledWith("retag_ai");
  });

  it("gates group Clear Tag behind ConfirmDialog showing series name and count", async () => {
    const group: SeriesGroupSummary = {
      name: "Star Wars",
      media_type: "movie",
      count: 3,
      manual_count: 1,
    };
    vi.spyOn(api, "getSeriesStatus").mockResolvedValue(makeStatus([group]));
    const renameSpy = vi.spyOn(api, "renameSeries").mockResolvedValue({
      old_name: "Star Wars",
      new_name: "",
      updated: 3,
    } satisfies SeriesRenameResponse);

    const user = userEvent.setup();
    render(<Harness initialRenameSeries="Star Wars" />);

    const clearTagBtn = await screen.findByRole("button", { name: "Clear Tag" });
    await user.click(clearTagBtn);
    const confirmDialog = (await screen.findAllByRole("dialog")).find((d) =>
      d.textContent?.includes("Clear Franchise Tag?"),
    )!;
    expect(confirmDialog).toHaveTextContent("Star Wars");
    expect(confirmDialog).toHaveTextContent("3 releases");
    expect(renameSpy).not.toHaveBeenCalled();

    await user.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));
    expect(renameSpy).not.toHaveBeenCalled();

    await user.click(clearTagBtn);
    const reopened = (await screen.findAllByRole("dialog")).find((d) =>
      d.textContent?.includes("Clear Franchise Tag?"),
    )!;
    await user.click(within(reopened).getByRole("button", { name: "Clear Tag" }));
    await waitFor(() => expect(renameSpy).toHaveBeenCalledTimes(1));
    expect(renameSpy).toHaveBeenCalledWith({
      old_name: "Star Wars",
      new_name: "",
      media_type: null,
    });
  });
});
