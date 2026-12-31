import { render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DetailOverlayShell, type DetailOverlayState } from "../components/DetailOverlayShell";
import { ReleaseCoverThumb, ReleaseCoverTrigger } from "../components/ReleaseCoverTrigger";
import {
  cancelPendingReleaseReveal,
  useReleaseCoverOrigin,
} from "../lib/transitionOrigin";

function makeRect(top: number, left: number, width: number, height: number): DOMRect {
  return {
    top,
    left,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe("DetailOverlayShell", () => {
  it("enforces exact DOM structure, refs, and scroll-lock classes across closed/opening/open/closing states", () => {
    const headerInnerRef = createRef<HTMLDivElement>();
    const scrollContainerRef = createRef<HTMLDivElement>();
    const overlayScrollRef = createRef<HTMLDivElement>();

    const renderShell = (overlayState: DetailOverlayState, withOverlay: boolean, hideHeader = false) => (
      <DetailOverlayShell
        header={<header>Header Chrome</header>}
        hideHeader={hideHeader}
        headerInnerRef={headerInnerRef}
        scrollContainerRef={scrollContainerRef}
        overlayScrollRef={overlayScrollRef}
        overlayState={overlayState}
        overlay={withOverlay ? <section>Release Detail</section> : null}
        viewportExtras={<div data-testid="extra-chrome">Extras</div>}
      >
        <div>Base Shelf</div>
      </DetailOverlayShell>
    );

    const { container, rerender } = render(renderShell("closed", false));

    // Backdrop slot and header shell
    const backdropSlot = screen.getByTestId("detail-backdrop-slot");
    expect(backdropSlot).toHaveClass("detail-backdrop-slot", "fixed", "inset-0", "z-[18]");
    expect(backdropSlot).toHaveAttribute("aria-hidden", "true");

    const headerShell = screen.getByTestId("layout-header-shell");
    expect(headerShell).toHaveAttribute("data-collapsed", "false");
    expect(headerInnerRef.current).toHaveClass("collapse-inner");

    // Base .app-scroll MUST NOT have a data-testid (contract with ShowcaseApp & MotionPrimitives tests)
    const baseScroll = container.querySelector<HTMLElement>(".app-scroll:not([data-testid])")!;
    expect(baseScroll).toBe(scrollContainerRef.current);
    expect(baseScroll).not.toHaveAttribute("data-testid");
    expect(baseScroll).not.toHaveAttribute("aria-hidden");
    expect(baseScroll).toHaveClass("opacity-100");
    expect(baseScroll).not.toHaveClass("pointer-events-none", "touch-none", "invisible");
    expect(baseScroll.parentElement).not.toHaveClass("touch-none");
    expect(baseScroll.querySelector("main")).not.toHaveClass("base-depth-recede");
    expect(screen.queryByTestId("layout-overlay-scroll")).toBeNull();
    expect(screen.getByTestId("extra-chrome")).toBeInTheDocument();

    // opening: base recedes, pointer-events locked, overlay mounted at z-20
    rerender(renderShell("opening", true));
    const overlayScroll = screen.getByTestId("layout-overlay-scroll");
    expect(overlayScroll).toBe(overlayScrollRef.current);
    expect(overlayScroll).toHaveClass("app-scroll", "z-20");
    expect(overlayScroll).not.toHaveClass("pointer-events-none", "touch-none");
    expect(baseScroll).toHaveAttribute("aria-hidden", "true");
    expect(baseScroll).toHaveClass("pointer-events-none", "opacity-100");
    expect(baseScroll).not.toHaveClass("invisible", "touch-none");
    expect(baseScroll.querySelector("main")).toHaveClass("base-depth-recede");

    // open: base hidden & inert, header collapsible
    rerender(renderShell("open", true, true));
    expect(headerShell).toHaveAttribute("data-collapsed", "true");
    expect(baseScroll).toHaveAttribute("aria-hidden", "true");
    expect(baseScroll).toHaveClass("invisible", "pointer-events-none", "opacity-0");
    expect(baseScroll.querySelector("main")).not.toHaveClass("base-depth-recede");
    expect(overlayScroll).not.toHaveClass("pointer-events-none", "touch-none");

    // closing: outer wrapper + base scroll + overlay scroll ALL enforce touch-none & pointer-events-none
    rerender(renderShell("closing", true, false));
    expect(headerShell).toHaveAttribute("data-collapsed", "false");
    expect(baseScroll.parentElement).toHaveClass("touch-none");
    expect(baseScroll).toHaveAttribute("aria-hidden", "true");
    expect(baseScroll).toHaveClass("pointer-events-none", "touch-none", "opacity-100");
    expect(baseScroll).not.toHaveClass("invisible");
    expect(overlayScroll).toHaveClass("pointer-events-none", "touch-none");

    // back to closed: overlay unmounted, all locks cleared
    rerender(renderShell("closed", false, false));
    expect(screen.queryByTestId("layout-overlay-scroll")).toBeNull();
    expect(baseScroll.parentElement).not.toHaveClass("touch-none");
    expect(baseScroll).not.toHaveAttribute("aria-hidden");
    expect(baseScroll).not.toHaveClass("pointer-events-none", "touch-none", "invisible");
  });
});

describe("ReleaseCoverTrigger & useReleaseCoverOrigin", () => {
  afterEach(() => {
    cancelPendingReleaseReveal();
    vi.restoreAllMocks();
  });

  it("ReleaseCoverTrigger captures card and cover rects and invokes onPrepareTransition before onSelectRelease", async () => {
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("data-release-card") === "512") {
          return makeRect(140, 60, 320, 64);
        }
        if (this.hasAttribute("data-transition-cover")) {
          return makeRect(150, 72, 40, 40);
        }
        return makeRect(0, 0, 0, 0);
      });

    const onPrepareTransition = vi.fn();
    const onSelectRelease = vi.fn();
    const user = userEvent.setup();

    try {
      render(
        <ReleaseCoverTrigger
          releaseId={512}
          onSelectRelease={onSelectRelease}
          onPrepareTransition={onPrepareTransition}
        >
          <ReleaseCoverThumb src={null} title="Hollow Knight OST" />
          <span>Hollow Knight OST</span>
        </ReleaseCoverTrigger>,
      );

      const trigger = screen.getByRole("button", { name: /Hollow Knight OST/i });
      expect(trigger).toHaveAttribute("data-release-card", "512");
      expect(trigger.querySelector("[data-transition-cover]")).not.toBeNull();
      expect(trigger.querySelector("[data-transition-cover-media]")).not.toBeNull();

      await user.click(trigger);

      expect(onPrepareTransition).toHaveBeenCalledWith({
        releaseId: 512,
        cardRect: { top: 140, left: 60, width: 320, height: 64 },
        coverRect: { top: 150, left: 72, width: 40, height: 40 },
      });
      expect(onSelectRelease).toHaveBeenCalledWith(512);
      expect(onPrepareTransition.mock.invocationCallOrder[0]).toBeLessThan(
        onSelectRelease.mock.invocationCallOrder[0],
      );
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("ReleaseCoverTrigger with ownCardOrigin=false resolves ancestor [data-release-card] without duplicating attribute", async () => {
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("data-release-card") === "808") {
          return makeRect(200, 40, 500, 72);
        }
        if (this.hasAttribute("data-transition-cover")) {
          return makeRect(212, 48, 48, 48);
        }
        return makeRect(0, 0, 0, 0);
      });

    const onPrepareTransition = vi.fn();
    const onSelectRelease = vi.fn();
    const user = userEvent.setup();

    try {
      render(
        <div data-release-card={808}>
          <ReleaseCoverThumb src={null} title="NieR Automata OST" />
          <ReleaseCoverTrigger
            releaseId={808}
            ownCardOrigin={false}
            onSelectRelease={onSelectRelease}
            onPrepareTransition={onPrepareTransition}
          >
            Edit
          </ReleaseCoverTrigger>
        </div>,
      );

      const editBtn = screen.getByRole("button", { name: "Edit" });
      expect(editBtn).not.toHaveAttribute("data-release-card");

      await user.click(editBtn);

      expect(onPrepareTransition).toHaveBeenCalledWith({
        releaseId: 808,
        cardRect: { top: 200, left: 40, width: 500, height: 72 },
        coverRect: { top: 212, left: 48, width: 48, height: 48 },
      });
      expect(onSelectRelease).toHaveBeenCalledWith(808);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("useReleaseCoverOrigin supports scoped lookup and respects disabled lock", () => {
    const scope = document.createElement("div");
    const row = document.createElement("div");
    row.dataset.releaseCard = "909";
    const cover = document.createElement("div");
    cover.dataset.transitionCover = "";
    row.appendChild(cover);
    scope.appendChild(row);
    document.body.appendChild(scope);

    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(makeRect(80, 20, 400, 56));
    vi.spyOn(cover, "getBoundingClientRect").mockReturnValue(makeRect(88, 28, 40, 40));

    const onPrepareTransition = vi.fn();
    const onSelectRelease = vi.fn();

    const { result, rerender } = renderHook(
      ({ disabled }: { disabled: boolean }) =>
        useReleaseCoverOrigin({ onSelectRelease, onPrepareTransition, disabled }),
      { initialProps: { disabled: true } },
    );

    result.current.openFromElement(null, 909, scope);
    expect(onPrepareTransition).not.toHaveBeenCalled();
    expect(onSelectRelease).not.toHaveBeenCalled();

    rerender({ disabled: false });
    result.current.openFromElement(null, 909, scope);
    expect(onPrepareTransition).toHaveBeenCalledWith({
      releaseId: 909,
      cardRect: { top: 80, left: 20, width: 400, height: 56 },
      coverRect: { top: 88, left: 28, width: 40, height: 40 },
    });
    expect(onSelectRelease).toHaveBeenCalledWith(909);

    document.body.removeChild(scope);
  });
});
