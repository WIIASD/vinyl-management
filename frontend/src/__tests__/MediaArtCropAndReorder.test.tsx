import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaArtSlotsManager } from "../components/MediaArtSlotsManager";
import { StudioFloatingPanel } from "../components/StudioFloatingPanel";
import { api } from "../lib/api";
import { OverlayHostProvider } from "../lib/overlayHost";
import { ReleaseDetailPage } from "../pages/ReleaseDetailPage";
import type { MediaArtSlotsResponse, MediaArtStatusResponse, ReleaseDetail } from "../types";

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
  it("zooms the saved side crop without changing artwork or opening the crop editor", async () => {
    const { showModal } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    try {
      const empty = { ...BASE_SLOTS.slots[0], url: null };
      const side = BASE_SLOTS.slots[1];
      vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({ ...BASE_SLOTS, slots: [empty, side] });
      const onUpdated = vi.fn();
      render(<MediaArtSlotsManager embedded releaseId={700} refreshKey="initial" onUpdated={onUpdated} />);
      const zoom = await screen.findByRole("button", { name: "Zoom LP 1 · Side B" });
      expect(screen.queryByRole("button", { name: "Zoom LP 1 · Side A" })).toBeNull();
      await userEvent.click(zoom);
      const dialog = screen.getByRole("dialog", { name: /LP 1 · Side B/ });
      expect(dialog.querySelector("img")).toHaveAttribute("src", side.url);
      await userEvent.click(screen.getByRole("button", { name: /Zoom in/ }));
      expect(screen.getByRole("region", { name: /scroll to pan/ })).toBeInTheDocument();
      fireEvent(dialog, new Event("close"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(onUpdated).not.toHaveBeenCalled();
    } finally {
      HTMLDialogElement.prototype.showModal = showModal;
    }
  });

  it("renders all 6+ slots without nested max-h-80 scroll or collapse toggle", async () => {
    const sixSlots = Array.from({ length: 6 }, (_, i) => ({
      ...BASE_SLOTS.slots[0],
      slot: i,
      label: `LP ${Math.floor(i / 2) + 1} · Side ${String.fromCharCode(65 + i)}`,
      filename: `rel_700_label_${i}.jpg`,
      url: `/api/covers/700/media-art/rel_700_label_${i}.jpg?v=1`,
    }));
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({ ...BASE_SLOTS, slots: sixSlots });
    render(<MediaArtSlotsManager embedded releaseId={700} refreshKey="six" onUpdated={vi.fn()} />);
    const manager = await screen.findByTestId("media-art-slots-manager");
    expect(screen.queryByTestId("media-art-slots-collapse-toggle")).not.toBeInTheDocument();
    expect(manager.innerHTML).not.toContain("max-h-80");
    for (let i = 0; i < 6; i += 1) {
      expect(screen.getByTestId(`media-art-slot-${i}`)).toBeInTheDocument();
    }
  });

  it("fills an empty side from a cached label only after confirming Apply, and Cancel/Escape discards staged changes", async () => {
    const [a, b, c, d] = BASE_SLOTS.slots;
    const empty = { ...c, url: null, filename: null };
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({ ...BASE_SLOTS, slots: [a, b, empty, d] });
    const assign = vi.spyOn(api, "assignMediaArtSlot").mockResolvedValue({
      ...BASE_SLOTS, manual: true, slots: [a, b, { ...c, url: a.url, filename: a.filename }, d],
    });
    const onUpdated = vi.fn();
    render(<MediaArtSlotsManager releaseId={700} refreshKey="initial" onUpdated={onUpdated} />);
    const tileBtn = await screen.findByLabelText(`Choose image for ${c.label}`);
    await userEvent.click(tileBtn);
    expect(tileBtn).toHaveClass("border-accent", "bg-accent/15", "ring-1", "ring-accent/70");
    expect(tileBtn).toHaveTextContent("Editing");
    expect(screen.getByTestId("media-art-slot-floating-panel")).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();

    // Selecting a candidate stages it without auto-saving
    await userEvent.click(screen.getByLabelText(`Use ${a.label} for ${c.label}`));
    expect(screen.getByTestId("slot-staged-preview")).toBeInTheDocument();
    expect(screen.getByText(`Copies image from ${a.label} — other sides stay unchanged.`)).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();

    // Cancel discards without saving and plays exit animation before unmounting
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const exitingPanel = screen.getByTestId("media-art-slot-floating-panel");
    expect(exitingPanel).toHaveClass("studio-floating-exit", "pointer-events-none");
    expect(exitingPanel.parentElement).toHaveAttribute("aria-hidden", "true");
    await waitFor(() =>
      expect(screen.queryByTestId("media-art-slot-floating-panel")).not.toBeInTheDocument(),
    );
    expect(assign).not.toHaveBeenCalled();

    // Reopen, stage, Escape discards and closes cleanly
    await userEvent.click(tileBtn);
    await userEvent.click(screen.getByLabelText(`Use ${a.label} for ${c.label}`));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("media-art-slot-floating-panel")).not.toBeInTheDocument(),
    );
    expect(assign).not.toHaveBeenCalled();

    // Reopen, stage, and Apply commits the assignment and keeps panel open for crop/Done
    await userEvent.click(tileBtn);
    await userEvent.click(screen.getByLabelText(`Use ${a.label} for ${c.label}`));
    await userEvent.click(screen.getByRole("button", { name: `Apply to ${c.label}` }));
    expect(assign).toHaveBeenCalledWith(700, { category: "labels", slot: 2, image: a.filename });
    expect(await screen.findByTestId("media-art-manual-badge")).toBeInTheDocument();
    expect(screen.getByTestId("media-art-slot-floating-panel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
    expect(screen.getByAltText(a.label)).toHaveAttribute("src", a.url);
    expect(screen.getByAltText(c.label)).toHaveAttribute("src", a.url);
    expect(onUpdated).toHaveBeenCalledTimes(1);
  });

  it("offers spare CD artwork, keeps displaced crop available, and requires confirmation to Clear Image", async () => {
    const disc = { ...BASE_SLOTS.slots[0], label: "Disc 1", category: "discs" as const };
    const spare = { ...disc, slot: 3, label: "Unused 1", unused: true, filename: "alternate.jpg", url: "/alternate.jpg" };
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({ ...BASE_SLOTS, slots: [disc, spare] });
    const assign = vi.spyOn(api, "assignMediaArtSlot").mockResolvedValue({
      ...BASE_SLOTS,
      slots: [{ ...disc, url: spare.url, filename: spare.filename }, { ...spare, url: disc.url, filename: disc.filename }],
    });
    render(<MediaArtSlotsManager releaseId={700} refreshKey="cd" onUpdated={vi.fn()} />);

    await userEvent.click(await screen.findByLabelText("Choose image for Disc 1"));
    await userEvent.click(screen.getByText("Unused 1"));
    expect(assign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Apply to Disc 1" }));
    expect(assign).toHaveBeenCalledWith(700, { category: "discs", slot: 0, image: spare.filename });
    expect(screen.getByAltText("Disc 1")).toHaveAttribute("src", spare.url);
    expect(screen.getByAltText("Option: Unused 1")).toHaveAttribute("src", disc.url);
    expect(screen.queryByLabelText("Clear Unused 1")).not.toBeInTheDocument();

    // Clear Image stages first and only calls assignMediaArtSlot(null) after confirming footer button
    await userEvent.click(screen.getByLabelText("Clear Disc 1"));
    expect(assign).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("slot-staged-clear")).toBeInTheDocument();
    expect(screen.getByText("Will clear artwork from Disc 1.")).toBeInTheDocument();
    const confirmClear = screen
      .getAllByRole("button", { name: "Clear Disc 1" })
      .find((btn) => !btn.hasAttribute("aria-pressed"))!;
    await userEvent.click(confirmClear);
    expect(assign).toHaveBeenLastCalledWith(700, { category: "discs", slot: 0, image: null });
  });

  it("stages a Discogs original from the Discogs Photos tab, preserves errors, and resets on release change", async () => {
    const url = "https://i.discogs.com/missing-side.jpg";
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([{ url, thumbnail: "/tiny.jpg" }]);
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(BASE_SLOTS);
    const assign = vi.spyOn(api, "assignMediaArtSlot").mockRejectedValue(new Error("Photo unavailable"));
    const onUpdated = vi.fn();
    const { rerender } = render(<MediaArtSlotsManager releaseId={700} refreshKey="a" onUpdated={onUpdated} />);
    await userEvent.click(await screen.findByLabelText("Choose image for LP 2 · Side C"));
    await userEvent.click(screen.getByRole("tab", { name: /Discogs Photos/i }));
    await userEvent.click(await screen.findByAltText("Discogs photo 1"));
    expect(assign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Apply to LP 2 · Side C" }));
    expect(assign).toHaveBeenCalledWith(700, { category: "labels", slot: 2, image: url });
    expect(await screen.findByRole("alert")).toHaveTextContent("Photo unavailable");
    expect(screen.queryByTestId("media-art-crop-modal")).toBeNull();
    expect(onUpdated).not.toHaveBeenCalled();
    rerender(<MediaArtSlotsManager releaseId={701} refreshKey="b" onUpdated={onUpdated} />);
    await screen.findByLabelText("Choose image for LP 2 · Side C");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByAltText("Discogs photo 1")).toBeNull();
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

    await userEvent.click(await screen.findByLabelText("Choose image for LP 1 · Side A"));
    await userEvent.click(screen.getByLabelText("Adjust circle for LP 1 · Side A"));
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

    await userEvent.click(await screen.findByLabelText("Choose image for LP 2 · Side C"));
    await userEvent.click(screen.getByLabelText("Adjust circle for LP 2 · Side C"));
    expect(screen.getByRole("button", { name: "Apply Crop" })).toBeDisabled();
    // defaultOpen fetches and displays photos automatically with no extra click
    await waitFor(() => expect(getImagesSpy).toHaveBeenCalledWith(700, expect.any(AbortSignal)));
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

    await userEvent.click(await screen.findByLabelText("Choose image for LP 1 · Side A"));
    await userEvent.click(screen.getByLabelText("Adjust circle for LP 1 · Side A"));
    expect(screen.getByText("No photo")).toBeInTheDocument();
    expect(screen.queryByTestId("crop-preview-spindle")).not.toBeInTheDocument();
  });

  it("runs free CV re-detect from header button and updates live state", async () => {
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({ ...BASE_SLOTS, manual: true });
    const rescanSpy = vi.spyOn(api, "rescanMediaArt").mockResolvedValue({
      ...BASE_SLOTS,
      slots: [
        ...BASE_SLOTS.slots,
        { ...BASE_SLOTS.slots[0], slot: 5, label: "Unused 1", unused: true },
      ],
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
    await userEvent.click(await screen.findByLabelText("Choose image for LP 1 · Side A"));
    await userEvent.click(screen.getByLabelText("Adjust circle for LP 1 · Side A"));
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

    await userEvent.click(await screen.findByLabelText("Choose image for LP 1 · Side A"));
    await userEvent.click(screen.getByLabelText("Adjust circle for LP 1 · Side A"));
    // Active model badge is visible BEFORE clicking AI Auto-Fit
    expect(screen.getByTestId("crop-autofit-model-badge")).toHaveTextContent(
      "gemini-3.5-flash-lite",
    );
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

    await userEvent.click(await screen.findByLabelText("Choose image for LP 1 · Side A"));
    await userEvent.click(screen.getByLabelText("Adjust circle for LP 1 · Side A"));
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

  it("runs AI Auto-Crop All from MediaArtSlotsManager header and updates toast & live state", async () => {
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(BASE_SLOTS);
    const autofitAllSpy = vi.spyOn(api, "aiAutofitAllMediaArt").mockResolvedValue({
      ...BASE_SLOTS,
      manual: true,
      recalibrated: 3,
      skipped: 1,
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
    });
    const onUpdated = vi.fn();
    const onToast = vi.fn();

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="autofit-all"
        llmConfigured
        aiModel="google/gemini-3.5-flash-lite"
        onUpdated={onUpdated}
        onToast={onToast}
      />,
    );

    await userEvent.click(await screen.findByTestId("media-art-autofit-all"));
    await waitFor(() =>
      expect(autofitAllSpy).toHaveBeenCalledWith(700, {
        model: "google/gemini-3.5-flash-lite",
      }),
    );
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith("AI auto-cropped 3 sides (1 skipped)");
    expect(await screen.findByTestId("media-art-manual-badge")).toBeInTheDocument();
  });

  it("renders record-level AI Auto-Crop button on ReleaseDetailPage beside AI Scan Photos", async () => {
    const detail: ReleaseDetail = {
      instance_id: 1,
      release_id: 700,
      folder_id: 1,
      date_added: "2026-10-01T00:00:00Z",
      rating: 4,
      title: "Prism Quartet",
      artists: ["Geometric Ensemble"],
      year: 2026,
      genres: ["Electronic"],
      styles: ["Ambient"],
      labels: [{ name: "Demo", catno: "D-1" }],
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
      track_titles: ["Track A"],
      purchase: null,
      valuation: {
        fallback_value: 0,
        value_source: "raw",
        traded_market_value: null,
        last_known_price: null,
        gain_usd: null,
        gain_pct: null,
      },
      tracklist: [{ position: "A1", title: "Track A", duration: "4:00", type: "track" }],
      identifiers: [],
      community: { have: 5, want: 2, rating: 4.0 },
      videos: [],
      details_fetched_at: "2026-10-01T00:00:00Z",
      synced_at: "2026-10-01T00:00:00Z",
      price_history: [],
      cover_palette: null,
      media_art: BASE_SLOTS.media_art,
      media_art_hidden: false,
    };
    const status: MediaArtStatusResponse = {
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
      total_releases: 1,
      with_art: 1,
      ai_scanned: 0,
      missing_or_incomplete: 0,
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

    vi.spyOn(api, "getRelease").mockResolvedValue(detail);
    vi.spyOn(api, "getCoverPalette").mockResolvedValue({ release_id: 700, palette: null });
    vi.spyOn(api, "getMediaArtStatus").mockResolvedValue(status);
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue(BASE_SLOTS);
    const autofitAllSpy = vi.spyOn(api, "aiAutofitAllMediaArt").mockResolvedValue({
      ...BASE_SLOTS,
      manual: true,
      recalibrated: 4,
      skipped: 0,
      model_used: "google/gemini-3.5-flash-lite",
      model_short_label: "3.5 Flash-Lite",
    });
    const onChanged = vi.fn();

    render(
      <ReleaseDetailPage
        releaseId={700}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "All", count: 1 }]}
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

    const btn = await screen.findByTestId("studio-ai-autocrop-button");
    expect(btn).toHaveTextContent("AI Auto-Crop All");
    await userEvent.click(btn);
    await waitFor(() =>
      expect(autofitAllSpy).toHaveBeenCalledWith(700, {
        model: "google/gemini-3.5-flash-lite",
      }),
    );
    expect(
      await screen.findByText(/AI auto-cropped 4 sides \(3\.5 Flash-Lite\)/i),
    ).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("exits StudioFloatingPanel immediately when OverlayHostProvider transitions true to false (including 3-level nesting)", async () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <OverlayHostProvider active={true}>
        <OverlayHostProvider active={true}>
          <StudioFloatingPanel open testId="test-floating" title="Configure Side A" onClose={onClose}>
            <StudioFloatingPanel open testId="test-nested-floating" title="Nested Panel" onClose={onClose}>
              <p>Nested content</p>
            </StudioFloatingPanel>
          </StudioFloatingPanel>
        </OverlayHostProvider>
      </OverlayHostProvider>,
    );

    const panel = screen.getByTestId("test-floating");
    const backdrop = screen.getByTestId("test-floating-backdrop");
    const nested = screen.getByTestId("test-nested-floating");
    expect(panel).toHaveClass("studio-floating-enter", "pointer-events-auto");
    expect(backdrop).toHaveClass("modal-backdrop-enter", "pointer-events-auto");
    expect(nested).toHaveClass("studio-floating-enter", "pointer-events-auto");
    expect(panel.parentElement).not.toHaveAttribute("aria-hidden");

    // Closing the outermost host (page) cascades immediately through studio -> floating panel -> nested panel
    rerender(
      <OverlayHostProvider active={false}>
        <OverlayHostProvider active={true}>
          <StudioFloatingPanel open testId="test-floating" title="Configure Side A" onClose={onClose}>
            <StudioFloatingPanel open testId="test-nested-floating" title="Nested Panel" onClose={onClose}>
              <p>Nested content</p>
            </StudioFloatingPanel>
          </StudioFloatingPanel>
        </OverlayHostProvider>
      </OverlayHostProvider>,
    );

    expect(panel.parentElement).toHaveAttribute("aria-hidden", "true");
    expect(panel).toHaveClass("studio-floating-exit", "pointer-events-none");
    expect(backdrop).toHaveClass("modal-backdrop-exit", "pointer-events-none");
    expect(nested.parentElement).toHaveAttribute("aria-hidden", "true");
    expect(nested).toHaveClass("studio-floating-exit", "pointer-events-none");

    // While exiting, Escape must not trigger onClose
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.queryByTestId("test-floating")).not.toBeInTheDocument();
      expect(screen.queryByTestId("test-nested-floating")).not.toBeInTheDocument();
    });
  });

  it("supports one-pass Crop Selected for Detected Sides and Discogs Photos, preserving pendingChange on cancel", async () => {
    const unusedSlot = {
      slot: 9,
      label: "Unused 1",
      category: "labels" as const,
      filename: "unused_1.jpg",
      url: "/api/covers/700/media-art/unused_1.jpg?v=1",
      source_url: "https://i.discogs.com/unused_1.jpg",
      cx: 0.44,
      cy: 0.56,
      r: 0.36,
      kind: "round_label_closeup",
      unused: true,
    };
    const discogsUrl = "https://i.discogs.com/fresh-photo.jpg";
    vi.spyOn(api, "getMediaArtSlots").mockResolvedValue({
      ...BASE_SLOTS,
      slots: [...BASE_SLOTS.slots, unusedSlot],
    });
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url: discogsUrl, thumbnail: "https://i.discogs.com/fresh-thumb.jpg" },
    ]);
    const cropSpy = vi.spyOn(api, "cropMediaArtSlot").mockResolvedValue({
      ...BASE_SLOTS,
      manual: true,
    });
    const onUpdated = vi.fn();
    const onToast = vi.fn();

    render(
      <MediaArtSlotsManager
        releaseId={700}
        refreshKey="crop-selected"
        onUpdated={onUpdated}
        onToast={onToast}
      />,
    );

    await userEvent.click(await screen.findByLabelText("Choose image for LP 2 · Side D"));
    expect(screen.getByRole("button", { name: "Adjust circle for LP 2 · Side D" })).toHaveTextContent(
      "Adjust Crop",
    );

    // Clear Image disables crop button
    await userEvent.click(screen.getByLabelText("Clear LP 2 · Side D"));
    expect(screen.getByRole("button", { name: "Adjust circle for LP 2 · Side D" })).toBeDisabled();
    // Toggle clear off
    await userEvent.click(screen.getByLabelText("Clear LP 2 · Side D"));

    // Stage Unused 1 from Detected Sides
    await userEvent.click(screen.getByLabelText("Use Unused 1 for LP 2 · Side D"));
    const cropBtn = screen.getByRole("button", { name: "Crop selected image for LP 2 · Side D" });
    expect(cropBtn).toHaveTextContent("Crop Selected");
    expect(cropBtn).toBeEnabled();

    await userEvent.click(cropBtn);
    const modal = screen.getByTestId("media-art-crop-modal");
    expect(modal).toHaveTextContent("LP 2 · Side D · Cropping Unused 1");
    expect(screen.getByTestId("crop-numeric-readout")).toHaveTextContent(
      "cx 0.440 · cy 0.560 · r 0.360",
    );

    // Cancelling preserves pendingChange
    await userEvent.click(within(modal).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("media-art-crop-modal")).not.toBeInTheDocument();
    expect(screen.getByTestId("slot-staged-preview")).toBeInTheDocument();
    expect(cropSpy).not.toHaveBeenCalled();

    // Reopen and apply crop -> clears pendingChange and toasts Cropped and applied
    await userEvent.click(screen.getByRole("button", { name: "Crop selected image for LP 2 · Side D" }));
    await userEvent.click(screen.getByRole("button", { name: "Apply Crop" }));
    await waitFor(() =>
      expect(cropSpy).toHaveBeenCalledWith(700, {
        category: "labels",
        slot: 3,
        source_url: unusedSlot.source_url,
        cx: 0.44,
        cy: 0.56,
        r: 0.36,
      }),
    );
    expect(screen.queryByTestId("slot-staged-preview")).not.toBeInTheDocument();
    expect(onToast).toHaveBeenLastCalledWith("Cropped and applied to LP 2 · Side D");
    expect(onUpdated).toHaveBeenCalledTimes(1);

    // Stage Discogs photo -> resets crop coordinates to default and applies staged url
    await userEvent.click(screen.getByRole("tab", { name: /Discogs Photos/i }));
    await userEvent.click(await screen.findByAltText("Discogs photo 1"));
    await userEvent.click(screen.getByRole("button", { name: "Crop selected image for LP 2 · Side D" }));
    expect(screen.getByTestId("media-art-crop-modal")).toHaveTextContent(
      "LP 2 · Side D · Cropping Discogs photo",
    );
    expect(screen.getByTestId("crop-numeric-readout")).toHaveTextContent(
      "cx 0.500 · cy 0.500 · r 0.450",
    );
    await userEvent.click(screen.getByRole("button", { name: "Apply Crop" }));
    await waitFor(() =>
      expect(cropSpy).toHaveBeenLastCalledWith(700, {
        category: "labels",
        slot: 3,
        source_url: discogsUrl,
        cx: 0.5,
        cy: 0.5,
        r: 0.45,
      }),
    );
    expect(screen.queryByTestId("slot-staged-preview")).not.toBeInTheDocument();
    expect(onToast).toHaveBeenLastCalledWith("Cropped and applied to LP 2 · Side D");
  });
});
