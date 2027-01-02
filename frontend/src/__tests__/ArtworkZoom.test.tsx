import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtworkZoom } from "../components/ArtworkZoom";

describe("ArtworkZoom", () => {
  const origShowModal = HTMLDialogElement.prototype.showModal;
  const origClose = HTMLDialogElement.prototype.close;

  afterEach(() => {
    HTMLDialogElement.prototype.showModal = origShowModal;
    HTMLDialogElement.prototype.close = origClose;
    vi.restoreAllMocks();
  });

  function mockDialogMethods() {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  }

  it("supports Fit, 2×, and 3× zoom levels and auto-centers scroll on the center label", () => {
    mockDialogMethods();
    const onClose = vi.fn();
    render(
      <ArtworkZoom title="Discovery" label="LP 1 · Side A" onClose={onClose}>
        <svg data-testid="whole-disc-child" />
      </ArtworkZoom>,
    );

    const dialog = screen.getByRole("dialog", { name: "Discovery (LP 1 · Side A)" });
    expect(within(dialog).getByTestId("whole-disc-child")).toBeInTheDocument();
    expect(dialog.querySelector("img")).toBeNull();

    const zoomGroup = within(dialog).getByRole("group", { name: "Zoom level" });
    const fitBtn = within(zoomGroup).getByRole("button", { name: "Fit artwork" });
    const twoXBtn = within(zoomGroup).getByRole("button", { name: "Zoom in (2×)" });
    const threeXBtn = within(zoomGroup).getByRole("button", { name: "Zoom in (3×)" });

    const region = within(dialog).getByRole("region", { name: "Artwork" });
    const canvas = region.firstElementChild as HTMLElement;

    // Simulate viewport geometry scaling with 1× (400px), 2× (800px), 3× (1200px)
    Object.defineProperty(region, "clientWidth", { configurable: true, get: () => 400 });
    Object.defineProperty(region, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(region, "scrollWidth", {
      configurable: true,
      get: () => Number(region.dataset.zoomScale || "1") * 400,
    });
    Object.defineProperty(region, "scrollHeight", {
      configurable: true,
      get: () => Number(region.dataset.zoomScale || "1") * 400,
    });

    // Starts at Fit (1×)
    expect(fitBtn).toHaveAttribute("aria-pressed", "true");
    expect(twoXBtn).toHaveAttribute("aria-pressed", "false");
    expect(threeXBtn).toHaveAttribute("aria-pressed", "false");
    expect(region).toHaveAttribute("data-zoom-scale", "1");
    expect(region).not.toHaveAttribute("tabindex");
    expect(canvas).toHaveClass("h-full", "w-full");

    // Step to 2× -> 200% box centered at (800 - 400) / 2 = 200
    fireEvent.click(twoXBtn);
    expect(twoXBtn).toHaveAttribute("aria-pressed", "true");
    expect(fitBtn).toHaveAttribute("aria-pressed", "false");
    expect(region).toHaveAccessibleName("Enlarged artwork, scroll to pan");
    expect(region).toHaveAttribute("data-zoom-scale", "2");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(canvas).toHaveClass("h-[200%]", "w-[200%]");
    expect(region.scrollLeft).toBe(200);
    expect(region.scrollTop).toBe(200);

    // Simulate user panning off-center before switching to 3×
    region.scrollLeft = 12;
    region.scrollTop = 34;

    // Step to 3× -> 300% box re-centered at (1200 - 400) / 2 = 400
    fireEvent.click(threeXBtn);
    expect(threeXBtn).toHaveAttribute("aria-pressed", "true");
    expect(twoXBtn).toHaveAttribute("aria-pressed", "false");
    expect(region).toHaveAttribute("data-zoom-scale", "3");
    expect(canvas).toHaveClass("h-[300%]", "w-[300%]");
    expect(region.scrollLeft).toBe(400);
    expect(region.scrollTop).toBe(400);

    // Return to Fit -> 100% box with scroll reset to 0
    fireEvent.click(fitBtn);
    expect(fitBtn).toHaveAttribute("aria-pressed", "true");
    expect(region).toHaveAccessibleName("Artwork");
    expect(region).toHaveAttribute("data-zoom-scale", "1");
    expect(canvas).toHaveClass("h-full", "w-full");
    expect(region.scrollLeft).toBe(0);
    expect(region.scrollTop).toBe(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "Close artwork" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders raw <img> when src is supplied and reports unavailable on load error without fallback children", () => {
    mockDialogMethods();
    render(
      <ArtworkZoom
        title="Random Access Memories"
        label="Front cover"
        src="/api/covers/7/image"
        onClose={vi.fn()}
      />,
    );

    const img = screen.getByAltText("Random Access Memories (Front cover)");
    expect(img).toHaveAttribute("src", "/api/covers/7/image");
    expect(screen.getByRole("group", { name: "Zoom level" })).toBeInTheDocument();

    fireEvent.error(img);
    expect(screen.getByRole("status")).toHaveTextContent("Artwork is unavailable.");
    expect(screen.queryByRole("group", { name: "Zoom level" })).toBeNull();
  });
});
