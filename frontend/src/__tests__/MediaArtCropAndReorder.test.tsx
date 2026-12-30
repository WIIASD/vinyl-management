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
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url: "https://i.discogs.com/picked.jpg", thumbnail: "https://i.discogs.com/picked_t.jpg" },
    ]);

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="initial"
        onUpdated={vi.fn()}
      />,
    );

    await userEvent.click(await screen.findByLabelText("Adjust circle for LP 2 · Side C"));
    expect(screen.getByRole("button", { name: "Apply Crop" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Browse this pressing's Discogs photos" }),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Browse this pressing's Discogs photos" }),
    );
    await userEvent.click(await screen.findByAltText("Discogs photo 1"));
    expect(screen.getByRole("button", { name: "Apply Crop" })).toBeEnabled();
  });
});
