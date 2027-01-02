import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InnerSleeveViewer } from "../components/InnerSleeveViewer";
import { PeekingInnerSleeve } from "../components/PeekingInnerSleeve";
import {
  computeInnerSleeveLayout,
  computeInnerSleeveTargetX,
  getInnerSleeveBox,
  getInnerSleeveZIndex,
  INNER_SLEEVE_ACTIVE_PEEK_X,
  INNER_SLEEVE_HOVER_NUDGE_X,
  isPeekingInnerSleeveEligible,
  resolvePeekingInnerSleeveImage,
} from "../lib/innerSleeveLayout";
import { OverlayHostProvider } from "../lib/overlayHost";
import { computeDiscLayout, PKG_PHYSICS, type VinylPackaging } from "../lib/vinylPressing";
import type { InnerSleeve } from "../types";

function stubReducedMotion(reduced: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query === "(prefers-reduced-motion: reduce)",
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function mockDialogPolyfill() {
  const origShowModal = HTMLDialogElement.prototype.showModal;
  const origClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function showModalMock(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function closeMock(this: HTMLDialogElement) {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  return () => {
    HTMLDialogElement.prototype.showModal = origShowModal;
    HTMLDialogElement.prototype.close = origClose;
  };
}

describe("innerSleeveLayout", () => {
  it("returns exact square box sizing and anchoring for all four packaging types", () => {
    expect(getInnerSleeveBox("1lp")).toMatchObject({ size: 260, top: 6, left: 14, radius: 1.5 });
    expect(getInnerSleeveBox("2lp")).toMatchObject({ size: 244, top: 7, left: 14, radius: 1.5 });
    expect(getInnerSleeveBox("3lp")).toMatchObject({ size: 232, top: 7, left: 14, radius: 1.5 });
    expect(getInnerSleeveBox("boxset")).toMatchObject({ size: 218, top: 8, left: 28, radius: 1.5 });
  });

  it("computes exact peeking X-offsets for n=1..6 strictly inside disc offsets without widening stage", () => {
    const cases: Array<{ pkg: VinylPackaging; n: number; expected?: number[] }> = [
      { pkg: "1lp", n: 1, expected: [56] },
      { pkg: "2lp", n: 2, expected: [36, 132] },
      { pkg: "3lp", n: 3, expected: [30, 114, 172] },
      { pkg: "boxset", n: 4, expected: [33, 93, 153, 213] },
      { pkg: "boxset", n: 5, expected: [42, 87, 132, 177, 222] },
      { pkg: "boxset", n: 6, expected: [45, 81, 117, 153, 189, 225] },
    ];

    for (const { pkg, n, expected } of cases) {
      const layout = computeInnerSleeveLayout(pkg, n);
      const discLayout = computeDiscLayout(pkg, n);
      const phys = PKG_PHYSICS[pkg];

      expect(layout.offsets).toEqual(expected);
      expect(layout.tuckOffsets).toHaveLength(n);
      expect(layout.exposedWidths).toHaveLength(n);
      expect(layout.activePeekOffset).toBe(INNER_SLEEVE_ACTIVE_PEEK_X);
      expect(layout.hoverNudgeX).toBe(INNER_SLEEVE_HOVER_NUDGE_X);

      for (let i = 0; i < n; i += 1) {
        expect(layout.offsets[i]).toBeGreaterThanOrEqual(0);
        expect(layout.offsets[i]).toBeLessThan(discLayout.offsets[i]);
        // Sleeve right edge stays within base stage width so PKG_PHYSICS.baseW stays untouched
        expect(layout.box.left + layout.box.size + layout.offsets[i]).toBeLessThan(phys.baseW);
        expect(layout.tuckOffsets[i]).toBeGreaterThanOrEqual(0);
        expect(layout.tuckOffsets[i]).toBeLessThan(layout.offsets[i]);
        expect(layout.exposedWidths[i]).toBeGreaterThanOrEqual(14);
      }
    }
  });

  it("handles zero discs gracefully and clamps tuck offsets at 0", () => {
    const empty = computeInnerSleeveLayout("1lp", 0);
    expect(empty.offsets).toEqual([]);
    expect(empty.tuckOffsets).toEqual([]);
    expect(empty.exposedWidths).toEqual([]);

    const twoLp = computeInnerSleeveLayout("2lp", 2);
    expect(twoLp.tuckOffsets).toEqual([0, 20]);

    const box6 = computeInnerSleeveLayout("boxset", 6);
    expect(box6.tuckOffsets).toEqual([0, 0, 10, 24, 38, 52]);
  });

  it("computes target X across resting, hover, reduced-motion, active-peek, tucked, and retracted states", () => {
    const base = {
      offsetX: 56,
      tuckX: 20,
      isActiveDisc: false,
      isSomeDiscActive: false,
      isRetracted: false,
      holdForFlight: false,
      isHovered: false,
      reducedMotion: false,
    };

    expect(computeInnerSleeveTargetX(base)).toBe(56);
    expect(computeInnerSleeveTargetX({ ...base, isHovered: true })).toBe(64);
    expect(computeInnerSleeveTargetX({ ...base, isHovered: true, reducedMotion: true })).toBe(56);
    expect(computeInnerSleeveTargetX({ ...base, isActiveDisc: true, isSomeDiscActive: true })).toBe(28);
    expect(computeInnerSleeveTargetX({ ...base, isSomeDiscActive: true })).toBe(20);
    expect(computeInnerSleeveTargetX({ ...base, isRetracted: true })).toBe(0);
    expect(computeInnerSleeveTargetX({ ...base, holdForFlight: true })).toBe(0);
  });

  it("resolves inner sleeve artwork with null fallback when photos are absent", () => {
    const sleeves: InnerSleeve[] = [
      { front: null, back: null },
      { front: "  ", back: "" },
      { front: "https://example.test/lp3-front.jpg", back: null },
      { front: null, back: "https://example.test/lp4-back.jpg" },
      { front: "https://example.test/lp5-front.jpg", back: "https://example.test/lp5-back.jpg" },
    ];

    expect(resolvePeekingInnerSleeveImage(undefined, 0)).toBeNull();
    expect(resolvePeekingInnerSleeveImage(sleeves, -1)).toBeNull();
    expect(resolvePeekingInnerSleeveImage(sleeves, 0)).toBeNull();
    expect(resolvePeekingInnerSleeveImage(sleeves, 1)).toBeNull();
    expect(resolvePeekingInnerSleeveImage(sleeves, 9)).toBeNull();

    expect(resolvePeekingInnerSleeveImage(sleeves, 2)).toEqual({
      imageUrl: "https://example.test/lp3-front.jpg",
      hasBothFaces: false,
      frontUrl: "https://example.test/lp3-front.jpg",
      backUrl: null,
    });
    expect(resolvePeekingInnerSleeveImage(sleeves, 3)).toEqual({
      imageUrl: "https://example.test/lp4-back.jpg",
      hasBothFaces: false,
      frontUrl: null,
      backUrl: "https://example.test/lp4-back.jpg",
    });
    expect(resolvePeekingInnerSleeveImage(sleeves, 4)).toEqual({
      imageUrl: "https://example.test/lp5-front.jpg",
      hasBothFaces: true,
      frontUrl: "https://example.test/lp5-front.jpg",
      backUrl: "https://example.test/lp5-back.jpg",
    });

    expect(isPeekingInnerSleeveEligible(true, {}, sleeves, 4)).toBe(true);
    expect(isPeekingInnerSleeveEligible(false, {}, sleeves, 4)).toBe(false);
    expect(isPeekingInnerSleeveEligible(true, { medium: "CD" }, sleeves, 4)).toBe(false);
    expect(isPeekingInnerSleeveEligible(true, { optical: true }, sleeves, 4)).toBe(false);
    expect(isPeekingInnerSleeveEligible(true, {}, sleeves, 0)).toBe(false);
  });

  it("enforces equal z-index contract (14 - slotIdx) with paired vinyl discs", () => {
    expect(getInnerSleeveZIndex(0)).toBe(14);
    expect(getInnerSleeveZIndex(1)).toBe(13);
    expect(getInnerSleeveZIndex(2)).toBe(12);
    expect(getInnerSleeveZIndex(5)).toBe(9);
  });
});

describe("PeekingInnerSleeve", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders nothing when sleeve is null (no fake paper edges)", () => {
    stubReducedMotion(false);
    const { container } = render(
      <PeekingInnerSleeve
        globalIdx={0}
        slotIdx={0}
        visibleDiscCount={2}
        packaging="2lp"
        sleeve={null}
        onInspect={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("honors equal-zIndex contract, right-edge artwork framing, bounded hit strip, and click -> onInspect", () => {
    stubReducedMotion(false);
    const onInspect = vi.fn();
    const sleeve = {
      imageUrl: "https://example.test/lp2-front.jpg",
      hasBothFaces: true,
      frontUrl: "https://example.test/lp2-front.jpg",
      backUrl: "https://example.test/lp2-back.jpg",
    };

    const { container } = render(
      <PeekingInnerSleeve
        globalIdx={1}
        slotIdx={1}
        visibleDiscCount={2}
        packaging="2lp"
        sleeve={sleeve}
        skipFanEnter
        onInspect={onInspect}
      />,
    );

    const root = screen.getByTestId("peeking-inner-sleeve-1");
    expect(root.style.zIndex).toBe("13");
    expect(root.style.width).toBe("244px");
    expect(root.style.height).toBe("244px");
    expect(root.style.top).toBe("7px");
    expect(root.style.left).toBe("14px");
    expect(root.style.borderRadius).toBe("1.5px");
    expect(root.style.pointerEvents).toBe("none");
    expect(root.style.transform).toBe("translate3d(132px, 0px, 0)");

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", "https://example.test/lp2-front.jpg");
    expect(img?.className).toContain("object-cover");
    expect(img?.className).toContain("object-right");

    const btn = screen.getByRole("button", { name: "Inspect LP 2 inner sleeve" });
    expect(btn).toHaveAttribute("title", "LP 2 inner sleeve — click to view");
    expect(btn.style.pointerEvents).toBe("auto");
    expect(btn.style.width).toBe("28px");

    fireEvent.click(btn);
    expect(onInspect).toHaveBeenCalledTimes(1);
    expect(onInspect).toHaveBeenCalledWith(1);
  });

  it("nudges +8px on hover when idle and disables hover nudge under reduced motion or active disc", () => {
    stubReducedMotion(false);
    const sleeve = {
      imageUrl: "https://example.test/lp1-front.jpg",
      hasBothFaces: false,
      frontUrl: "https://example.test/lp1-front.jpg",
      backUrl: null,
    };

    const { rerender } = render(
      <PeekingInnerSleeve
        globalIdx={0}
        slotIdx={0}
        visibleDiscCount={1}
        packaging="1lp"
        sleeve={sleeve}
        skipFanEnter
        onInspect={vi.fn()}
      />,
    );

    const root = screen.getByTestId("peeking-inner-sleeve-0");
    const btn = screen.getByTestId("peeking-inner-sleeve-btn-0");
    expect(root.style.transform).toBe("translate3d(56px, 0px, 0)");

    fireEvent.pointerEnter(btn);
    expect(root.style.transform).toBe("translate3d(64px, 0px, 0)");
    expect(root).toHaveAttribute("data-hovered", "true");

    fireEvent.pointerLeave(btn);
    expect(root.style.transform).toBe("translate3d(56px, 0px, 0)");

    // Active disc keeps its own sleeve gently peeking at 28px
    rerender(
      <PeekingInnerSleeve
        globalIdx={0}
        slotIdx={0}
        visibleDiscCount={1}
        packaging="1lp"
        sleeve={sleeve}
        skipFanEnter
        isActiveDisc
        isSomeDiscActive
        onInspect={vi.fn()}
      />,
    );
    expect(root.style.transform).toBe("translate3d(28px, 0px, 0)");
    expect(root).toHaveAttribute("data-state", "active-peek");

    // Non-active sleeve tucks and disables pointer events when another disc is active
    rerender(
      <PeekingInnerSleeve
        globalIdx={0}
        slotIdx={0}
        visibleDiscCount={2}
        packaging="2lp"
        sleeve={sleeve}
        skipFanEnter
        isActiveDisc={false}
        isSomeDiscActive
        onInspect={vi.fn()}
      />,
    );
    expect(root.style.transform).toBe("translate3d(0px, 0px, 0)");
    expect(root).toHaveAttribute("data-state", "tucked");
    expect(btn.style.pointerEvents).toBe("none");

    // Retracted hides cleanly
    rerender(
      <PeekingInnerSleeve
        globalIdx={0}
        slotIdx={0}
        visibleDiscCount={1}
        packaging="1lp"
        sleeve={sleeve}
        skipFanEnter
        isRetracted
        onInspect={vi.fn()}
      />,
    );
    expect(root.style.transform).toBe("translate3d(0px, 0px, 0)");
    expect(root.style.opacity).toBe("0");
    expect(btn.style.pointerEvents).toBe("none");
  });

  it("disables hover nudge under prefers-reduced-motion", () => {
    stubReducedMotion(true);
    const sleeve = {
      imageUrl: "https://example.test/lp1-front.jpg",
      hasBothFaces: false,
      frontUrl: "https://example.test/lp1-front.jpg",
      backUrl: null,
    };

    render(
      <PeekingInnerSleeve
        globalIdx={0}
        slotIdx={0}
        visibleDiscCount={1}
        packaging="1lp"
        sleeve={sleeve}
        onInspect={vi.fn()}
      />,
    );

    const root = screen.getByTestId("peeking-inner-sleeve-0");
    const btn = screen.getByTestId("peeking-inner-sleeve-btn-0");
    expect(root.style.transform).toBe("translate3d(56px, 0px, 0)");
    expect(root.style.transition).toBe("none");

    fireEvent.pointerEnter(btn);
    expect(root.style.transform).toBe("translate3d(56px, 0px, 0)");
  });
});

describe("InnerSleeveViewer", () => {
  let restoreDialog: (() => void) | null = null;

  afterEach(() => {
    restoreDialog?.();
    restoreDialog = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const SLEEVES: InnerSleeve[] = [
    {
      front: "https://example.test/lp1-front.jpg",
      back: "https://example.test/lp1-back.jpg",
    },
    {
      front: null,
      back: "https://example.test/lp2-back.jpg",
    },
    {
      front: null,
      back: null,
    },
  ];

  it("supports controlled openIndex/onOpenChange and smooth 3D front/back flip", () => {
    stubReducedMotion(false);
    restoreDialog = mockDialogPolyfill();
    const onOpenChange = vi.fn();

    const { rerender } = render(
      <InnerSleeveViewer
        title="Test Album"
        sleeves={SLEEVES}
        activeDiscIdx={-1}
        openIndex={null}
        onOpenChange={onOpenChange}
        hideTrigger
      />,
    );

    expect(screen.queryByRole("button", { name: "Inner sleeve" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    // Open directly to LP 1 via controlled openIndex
    rerender(
      <InnerSleeveViewer
        title="Test Album"
        sleeves={SLEEVES}
        activeDiscIdx={-1}
        openIndex={0}
        onOpenChange={onOpenChange}
        hideTrigger
      />,
    );

    const dialog = screen.getByRole<HTMLDialogElement>("dialog", { name: "Test Album inner sleeve" });
    expect(dialog.open).toBe(true);

    const flipper = screen.getByTestId("inner-sleeve-flipper");
    expect(flipper).toHaveAttribute("data-sleeve-face", "front");
    expect(flipper.style.transform).toBe("perspective(1100px) rotateY(0deg)");
    expect(flipper.style.transition).toContain("620ms");
    expect(screen.getByAltText("LP 1 inner sleeve front")).toHaveAttribute(
      "src",
      "https://example.test/lp1-front.jpg",
    );
    expect(screen.getByAltText("LP 1 inner sleeve back")).toHaveAttribute(
      "src",
      "https://example.test/lp1-back.jpg",
    );

    // Flip to back via button
    fireEvent.click(screen.getByRole("button", { name: /Flip sleeve/i }));
    expect(flipper).toHaveAttribute("data-sleeve-face", "back");
    expect(flipper.style.transform).toBe("perspective(1100px) rotateY(180deg)");

    // Flip back via Space key on dialog
    fireEvent.keyDown(dialog, { key: " ", code: "Space" });
    expect(flipper).toHaveAttribute("data-sleeve-face", "front");
    expect(flipper.style.transform).toBe("perspective(1100px) rotateY(0deg)");

    // Switch to LP 2 via ArrowRight -> notifies controlled parent
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(onOpenChange).toHaveBeenCalledWith(1);

    // Close via Escape -> notifies controlled parent with null
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(null);
  });

  it("swaps faces instantaneously under prefers-reduced-motion and closes on OverlayHost exit", () => {
    stubReducedMotion(true);
    restoreDialog = mockDialogPolyfill();
    const onOpenChange = vi.fn();

    const { rerender } = render(
      <OverlayHostProvider active>
        <InnerSleeveViewer
          title="Reduced Album"
          sleeves={SLEEVES}
          activeDiscIdx={0}
          openIndex={0}
          onOpenChange={onOpenChange}
        />
      </OverlayHostProvider>,
    );

    const flipper = screen.getByTestId("inner-sleeve-flipper");
    expect(flipper).toHaveAttribute("data-reduced-motion", "true");
    expect(flipper.style.transition).toBe("none");

    fireEvent.click(screen.getByRole("button", { name: /Flip sleeve/i }));
    expect(flipper).toHaveAttribute("data-sleeve-face", "back");
    expect(flipper.style.transform).toBe("perspective(1100px) rotateY(180deg)");

    // Host overlay exit closes dialog automatically
    act(() => {
      rerender(
        <OverlayHostProvider active={false}>
          <InnerSleeveViewer
            title="Reduced Album"
            sleeves={SLEEVES}
            activeDiscIdx={0}
            openIndex={0}
            onOpenChange={onOpenChange}
          />
        </OverlayHostProvider>,
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(null);
  });

  it("stays 100% backwards-compatible in uncontrolled mode with custom triggerLabel", () => {
    stubReducedMotion(false);
    restoreDialog = mockDialogPolyfill();

    render(
      <InnerSleeveViewer
        title="Legacy Album"
        sleeves={SLEEVES}
        activeDiscIdx={0}
        triggerLabel="View inner sleeve"
      />,
    );

    const trigger = screen.getByRole("button", { name: "View inner sleeve" });
    fireEvent.click(trigger);

    const dialog = screen.getByRole<HTMLDialogElement>("dialog", { name: "Legacy Album inner sleeve" });
    expect(dialog.open).toBe(true);
    expect(screen.getByAltText("LP 1 inner sleeve front")).toHaveAttribute(
      "src",
      "https://example.test/lp1-front.jpg",
    );

    // ArrowRight navigates to LP 2 (back-only)
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(screen.getByAltText("LP 2 inner sleeve back")).toHaveAttribute(
      "src",
      "https://example.test/lp2-back.jpg",
    );
    expect(screen.queryByRole("button", { name: /Flip sleeve/i })).toBeNull();

    // ArrowLeft navigates back to LP 1
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(screen.getByAltText("LP 1 inner sleeve front")).toBeInTheDocument();

    // Close button closes dialog
    fireEvent.click(screen.getByRole("button", { name: "Close inner sleeve" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
