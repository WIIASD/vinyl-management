import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaArtSlotsManager } from "../components/MediaArtSlotsManager";
import { api } from "../lib/api";
import type { MediaArtSlotsResponse } from "../types";

const BASE_SLOTS: MediaArtSlotsResponse = {
  release_id: 700,
  media_art: {
    labels: [
      "/api/covers/700/media-art/rel_700_label_0_aaaaaaaa.jpg?v=1",
      "/api/covers/700/media-art/rel_700_label_1_bbbbbbbb.jpg?v=1",
      "/api/covers/700/media-art/rel_700_label_2_cccccccc.jpg?v=1",
      "/api/covers/700/media-art/rel_700_label_3_dddddddd.jpg?v=1",
    ],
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
      filename: "rel_700_label_0_aaaaaaaa.jpg",
      url: "/api/covers/700/media-art/rel_700_label_0_aaaaaaaa.jpg?v=1",
      source_url: "https://i.discogs.com/side_a.jpg",
      cx: 0.48,
      cy: 0.52,
      r: 0.4,
      kind: "round_label_closeup",
    },
    {
      slot: 1,
      label: "LP 1 · Side B",
      category: "labels",
      filename: "rel_700_label_1_bbbbbbbb.jpg",
      url: "/api/covers/700/media-art/rel_700_label_1_bbbbbbbb.jpg?v=1",
      source_url: "https://i.discogs.com/side_b.jpg",
      cx: 0.5,
      cy: 0.5,
      r: 0.42,
      kind: "round_label_closeup",
    },
    {
      slot: 2,
      label: "LP 2 · Side C",
      category: "labels",
      filename: "rel_700_label_2_cccccccc.jpg",
      url: "/api/covers/700/media-art/rel_700_label_2_cccccccc.jpg?v=1",
      source_url: null,
      cx: null,
      cy: null,
      r: null,
      kind: null,
    },
    {
      slot: 3,
      label: "LP 2 · Side D",
      category: "labels",
      filename: "rel_700_label_3_dddddddd.jpg",
      url: "/api/covers/700/media-art/rel_700_label_3_dddddddd.jpg?v=1",
      source_url: "https://i.discogs.com/side_d.jpg",
      cx: 0.5,
      cy: 0.5,
      r: 0.38,
      kind: "round_vinyl_disc",
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MediaArtSlotsManager & MediaArtCircleCropModal", () => {
  it("supports adjacent move, swap mode, clear, and displays Manually tuned badge", async () => {
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(BASE_SLOTS);
    const reorderSpy = vi.spyOn(api, "reorderMediaArtSlots").mockImplementation(
      async (_id, payload) => ({
        ...BASE_SLOTS,
        manual: true,
        slots: BASE_SLOTS.slots.map((s, i) => ({
          ...s,
          filename: payload.order[i] === null ? null : s.filename,
          url: payload.order[i] === null ? null : s.url,
        })),
      }),
    );
    const onUpdated = vi.fn();

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="initial"
        onUpdated={onUpdated}
      />,
    );

    expect(await screen.findByText("LP 1 · Side A")).toBeInTheDocument();
    expect(screen.getByText("LP 2 · Side D")).toBeInTheDocument();
    expect(screen.queryByTestId("media-art-manual-badge")).not.toBeInTheDocument();

    // Move Side A right -> swaps 0 and 1
    await userEvent.click(screen.getByLabelText("Move LP 1 · Side A right"));
    await waitFor(() =>
      expect(reorderSpy).toHaveBeenCalledWith(700, {
        category: "labels",
        order: [1, 0, 2, 3],
      }),
    );
    expect(await screen.findByTestId("media-art-manual-badge")).toBeInTheDocument();
    expect(onUpdated).toHaveBeenCalledTimes(1);

    // Swap mode: Side A <-> Side D
    await userEvent.click(screen.getByLabelText("Swap LP 1 · Side A"));
    expect(screen.getByText(/Tap another side to swap with LP 1 · Side A/i)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("media-art-slot-3"));
    await waitFor(() =>
      expect(reorderSpy).toHaveBeenLastCalledWith(700, {
        category: "labels",
        order: [3, 1, 2, 0],
      }),
    );

    // Clear Side B
    await userEvent.click(screen.getByLabelText("Clear LP 1 · Side B"));
    await waitFor(() =>
      expect(reorderSpy).toHaveBeenLastCalledWith(700, {
        category: "labels",
        order: [0, null, 2, 3],
      }),
    );
  });

  it("opens circle crop modal, adjusts slider & center, applies crop, and handles Escape cleanly", async () => {
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(BASE_SLOTS);
    const cropSpy = vi.spyOn(api, "cropMediaArtSlot").mockResolvedValue({
      ...BASE_SLOTS,
      manual: true,
    });
    const onUpdated = vi.fn();
    const parentEsc = vi.fn();
    window.addEventListener("keydown", parentEsc);

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="initial"
        onUpdated={onUpdated}
      />,
    );

    await userEvent.click(await screen.findByLabelText("Adjust circle for LP 1 · Side A"));
    expect(screen.getByTestId("media-art-crop-modal")).toBeInTheDocument();
    expect(screen.getByTestId("crop-numeric-readout")).toHaveTextContent(
      "cx 0.480 · cy 0.520 · r 0.400",
    );

    // Pressing Escape stops propagation so parent drawer doesn't close
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("media-art-crop-modal")).not.toBeInTheDocument(),
    );
    expect(parentEsc).not.toHaveBeenCalled();
    window.removeEventListener("keydown", parentEsc);

    // Reopen, click Center, adjust Circle Size slider, Apply Crop
    await userEvent.click(screen.getByLabelText("Adjust circle for LP 1 · Side A"));
    await userEvent.click(screen.getByRole("button", { name: "Center" }));
    expect(screen.getByTestId("crop-numeric-readout")).toHaveTextContent(
      "cx 0.500 · cy 0.500 · r 0.400",
    );

    const slider = screen.getByLabelText("Circle Size");
    fireEvent.change(slider, { target: { value: "0.35" } });
    expect(screen.getByTestId("crop-numeric-readout")).toHaveTextContent(
      "cx 0.500 · cy 0.500 · r 0.350",
    );

    const previewImg = screen
      .getByTestId("crop-live-preview")
      .querySelector("img") as HTMLImageElement;
    // With default square 1000x1000 natural size and r=0.35 -> cropSide=700
    expect(previewImg.style.width).toBe(`${(1000 / 700) * 100}%`);

    await userEvent.click(screen.getByRole("button", { name: "Apply Crop" }));
    await waitFor(() =>
      expect(cropSpy).toHaveBeenCalledWith(700, {
        category: "labels",
        slot: 0,
        source_url: "https://i.discogs.com/side_a.jpg",
        cx: 0.5,
        cy: 0.5,
        r: 0.35,
      }),
    );
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("media-art-crop-modal")).not.toBeInTheDocument();
  });

  it("opens photo picker automatically when a slot has no provenance", async () => {
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(BASE_SLOTS);
    const getImagesSpy = vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url: "https://i.discogs.com/picked.jpg", thumbnail: "https://i.discogs.com/picked_t.jpg" },
    ]);

    render(
      <StrictMode>
        <MediaArtSlotsManager
          releaseId={700}
          refreshKey="initial"
          onUpdated={vi.fn()}
        />
      </StrictMode>,
    );

    await userEvent.click(await screen.findByLabelText("Adjust circle for LP 2 · Side C"));
    expect(screen.getByRole("button", { name: "Apply Crop" })).toBeDisabled();
    // defaultOpen fetches and displays photos automatically with no extra click
    await waitFor(() => expect(getImagesSpy).toHaveBeenCalledWith(700));
    expect(await screen.findByAltText("Discogs photo 1")).toBeInTheDocument();
    // Legacy crop with url but no source_url renders current crop preview + hint
    expect(screen.getByAltText("Current crop for LP 2 · Side C")).toBeInTheDocument();
    expect(screen.getByTestId("crop-legacy-hint")).toHaveTextContent(
      "Current crop · pick original photo below to re-crop",
    );

    await userEvent.click(screen.getByAltText("Discogs photo 1"));
    expect(screen.getByRole("button", { name: "Apply Crop" })).toBeEnabled();
  });

  it("hides preview spindle dot when a slot has neither source_url nor existing crop", async () => {
    const emptySlotResponse: MediaArtSlotsResponse = {
      ...BASE_SLOTS,
      slots: [
        {
          slot: 0,
          label: "LP 1 · Side A",
          category: "labels",
          filename: null,
          url: null,
          source_url: null,
          cx: null,
          cy: null,
          r: null,
          kind: null,
        },
      ],
    };
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(emptySlotResponse);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([]);

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="empty-slot"
        onUpdated={vi.fn()}
      />,
    );

    await userEvent.click(await screen.findByLabelText("Adjust circle for LP 1 · Side A"));
    expect(screen.getByText("No photo")).toBeInTheDocument();
    expect(screen.queryByTestId("crop-preview-spindle")).not.toBeInTheDocument();
  });

  it("runs free CV re-detect from header button and updates live state", async () => {
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({ ...BASE_SLOTS, manual: true });
    const rescanSpy = vi.spyOn(api, "rescanMediaArt").mockResolvedValue({
      ...BASE_SLOTS,
      manual: false,
    });
    const onUpdated = vi.fn();
    const onToast = vi.fn();

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="rescan"
        onUpdated={onUpdated}
        onToast={onToast}
      />,
    );

    await userEvent.click(await screen.findByTestId("media-art-rescan-cv"));
    await waitFor(() => expect(rescanSpy).toHaveBeenCalledWith(700));
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith("CV re-detect found 4 sides");
    expect(screen.queryByTestId("media-art-manual-badge")).not.toBeInTheDocument();
  });

  it("hides AI Auto-Fit when llmConfigured is false", async () => {
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(BASE_SLOTS);
    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="no-llm"
        llmConfigured={false}
        onUpdated={vi.fn()}
      />,
    );
    await userEvent.click(await screen.findByLabelText("Adjust circle for LP 1 · Side A"));
    expect(screen.queryByTestId("crop-ai-autofit-panel")).not.toBeInTheDocument();
  });

  it("runs AI Auto-Fit, defaults target from slot category, toggles Edge Snap vs Raw AI, and applies", async () => {
    const discSlots: MediaArtSlotsResponse = {
      ...BASE_SLOTS,
      slots: [
        {
          ...BASE_SLOTS.slots[0],
          category: "discs",
        },
        BASE_SLOTS.slots[1],
      ],
    };
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(discSlots);
    const autofitSpy = vi.spyOn(api, "aiAutofitMediaArt").mockResolvedValueOnce({
      source_url: "https://i.discogs.com/side_a.jpg",
      target: "disc",
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      raw: { cx: 0.51, cy: 0.49, r: 0.46 },
      snapped: { cx: 0.52, cy: 0.48, r: 0.45 },
      recommended: "snapped",
      edge_coverage: 0.86,
      confidence: 0.94,
      note: "Full disc rim detected",
    });
    const cropSpy = vi.spyOn(api, "cropMediaArtSlot").mockResolvedValue({
      ...discSlots,
      manual: true,
    });

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="llm-disc"
        llmConfigured
        aiModel="google/gemini-3.5-flash-lite"
        onUpdated={vi.fn()}
      />,
    );

    await userEvent.click(await screen.findByLabelText("Adjust circle for LP 1 · Side A"));
    // Disc slot defaults target to Full Disc
    expect(screen.getByRole("button", { name: "Full Disc" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await userEvent.click(screen.getByTestId("crop-ai-autofit-button"));
    await waitFor(() =>
      expect(autofitSpy).toHaveBeenCalledWith(700, {
        source_url: "https://i.discogs.com/side_a.jpg",
        target: "disc",
        model: "google/gemini-3.5-flash-lite",
      }),
    );

    // Recommended snapped circle applied immediately
    expect(screen.getByTestId("crop-numeric-readout")).toHaveTextContent(
      "cx 0.520 · cy 0.480 · r 0.450",
    );
    expect(screen.getByTestId("crop-autofit-mode-snapped")).toHaveTextContent("Edge Snap · 86%");
    expect(screen.getByTestId("crop-autofit-model-badge")).toHaveTextContent("3.5 Flash-Lite");

    // Toggle to Raw AI -> instant switch with zero extra API calls
    await userEvent.click(screen.getByTestId("crop-autofit-mode-raw"));
    expect(screen.getByTestId("crop-numeric-readout")).toHaveTextContent(
      "cx 0.510 · cy 0.490 · r 0.460",
    );
    expect(autofitSpy).toHaveBeenCalledTimes(1);

    // Manual slider adjustment clears active AI pill while keeping toggle clickable
    fireEvent.change(screen.getByLabelText("Circle Size"), { target: { value: "0.44" } });
    expect(screen.getByTestId("crop-autofit-mode-raw")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("crop-autofit-mode-snapped")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // Click Edge Snap pill to jump right back and Apply Crop
    await userEvent.click(screen.getByTestId("crop-autofit-mode-snapped"));
    await userEvent.click(screen.getByRole("button", { name: "Apply Crop" }));
    await waitFor(() =>
      expect(cropSpy).toHaveBeenCalledWith(700, {
        category: "discs",
        slot: 0,
        source_url: "https://i.discogs.com/side_a.jpg",
        cx: 0.52,
        cy: 0.48,
        r: 0.45,
      }),
    );
  });

  it("handles snapped: null low-contrast AI Auto-Fit results gracefully", async () => {
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(BASE_SLOTS);
    const autofitSpy = vi.spyOn(api, "aiAutofitMediaArt").mockResolvedValue({
      source_url: "https://i.discogs.com/side_a.jpg",
      target: "label",
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
      raw: { cx: 0.49, cy: 0.51, r: 0.22 },
      snapped: null,
      recommended: "raw",
      edge_coverage: 0.34,
      confidence: 0.72,
      note: "Dark label on dark vinyl",
    });

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="llm-low"
        llmConfigured
        onUpdated={vi.fn()}
      />,
    );

    await userEvent.click(await screen.findByLabelText("Adjust circle for LP 1 · Side A"));
    expect(screen.getByRole("button", { name: "Center Label" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(screen.getByTestId("crop-ai-autofit-button"));
    await waitFor(() =>
      expect(autofitSpy).toHaveBeenCalledWith(700, {
        source_url: "https://i.discogs.com/side_a.jpg",
        target: "label",
      }),
    );
    expect(await screen.findByTestId("crop-autofit-low-contrast")).toHaveTextContent(
      "Raw AI (low edge contrast)",
    );
    expect(screen.getByTestId("crop-numeric-readout")).toHaveTextContent(
      "cx 0.490 · cy 0.510 · r 0.220",
    );
  });
});
