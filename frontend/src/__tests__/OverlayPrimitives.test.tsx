// @ts-expect-error Vitest runs in Node without @types/node in frontend tsconfig
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OverlayDrawer,
  OverlayModal,
  OverlayPopover,
} from "../components/OverlayPrimitives";
import { OverlayHostProvider, useOverlayHostActive } from "../lib/overlayHost";

function stubMotionPreference(reduced: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches: reduced,
    media: "(prefers-reduced-motion: reduce)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function HostProbe({ testId }: { testId: string }) {
  const active = useOverlayHostActive();
  return <span data-testid={testId} data-host-active={String(active)} />;
}

describe("OverlayPrimitives", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.style.overflow = "";
  });

  it("OverlayModal portals to body, guards Escape & backdrop clicks, exits smoothly, and propagates host exit", () => {
    vi.useFakeTimers();
    stubMotionPreference(false);

    const onClose = vi.fn();
    const onEscape = vi.fn();
    const onExited = vi.fn();

    const { rerender } = render(
      <OverlayModal
        open
        onClose={onClose}
        onEscape={onEscape}
        onExited={onExited}
        exitMs={150}
        zIndexClass="z-[58]"
        ariaLabel="Sample modal"
        backdropTestId="sample-backdrop"
        panelTestId="sample-panel"
        siblings={<HostProbe testId="sibling-host-probe" />}
      >
        <HostProbe testId="child-host-probe" />
        <button type="button">Action</button>
      </OverlayModal>,
    );

    const backdrop = screen.getByTestId("sample-backdrop");
    const panel = screen.getByTestId("sample-panel");
    expect(backdrop.parentElement).toBe(document.body);
    expect(backdrop.className).toContain("z-[58]");
    expect(backdrop).toHaveClass("modal-backdrop-enter");
    expect(panel).toHaveClass("modal-panel-enter");
    expect(panel).toHaveAttribute("role", "dialog");
    expect(panel).toHaveAttribute("aria-modal", "true");
    expect(panel).toHaveAttribute("aria-label", "Sample modal");
    expect(screen.getByTestId("child-host-probe")).toHaveAttribute("data-host-active", "true");
    expect(screen.getByTestId("sibling-host-probe")).toHaveAttribute("data-host-active", "true");

    // Clicking inside panel must not dismiss
    fireEvent.click(panel);
    expect(onClose).not.toHaveBeenCalled();

    // Backdrop click calls onClose
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape calls onEscape when provided
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);

    // Busy blocks both Escape and backdrop click
    rerender(
      <OverlayModal
        open
        busy
        onClose={onClose}
        onEscape={onEscape}
        onExited={onExited}
        exitMs={150}
        zIndexClass="z-[58]"
        ariaLabel="Sample modal"
        backdropTestId="sample-backdrop"
        panelTestId="sample-panel"
        siblings={<HostProbe testId="sibling-host-probe" />}
      >
        <HostProbe testId="child-host-probe" />
        <button type="button">Action</button>
      </OverlayModal>,
    );
    fireEvent.click(backdrop);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onEscape).toHaveBeenCalledTimes(1);

    // Closing enters exit state immediately and propagates host active=false on frame 0
    rerender(
      <OverlayModal
        open={false}
        onClose={onClose}
        onEscape={onEscape}
        onExited={onExited}
        exitMs={150}
        zIndexClass="z-[58]"
        ariaLabel="Sample modal"
        backdropTestId="sample-backdrop"
        panelTestId="sample-panel"
        siblings={<HostProbe testId="sibling-host-probe" />}
      >
        <HostProbe testId="child-host-probe" />
        <button type="button">Action</button>
      </OverlayModal>,
    );
    expect(backdrop).toHaveAttribute("aria-hidden", "true");
    expect(backdrop).toHaveClass("modal-backdrop-exit", "pointer-events-none");
    expect(panel).toHaveClass("modal-panel-exit");
    expect(screen.getByTestId("child-host-probe")).toHaveAttribute("data-host-active", "false");
    expect(screen.getByTestId("sibling-host-probe")).toHaveAttribute("data-host-active", "false");

    // While exiting, Escape & backdrop clicks are ignored
    fireEvent.click(backdrop);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onExited).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByTestId("sample-backdrop")).toBeNull();
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("OverlayModal exits on frame 0 when outer OverlayHostProvider becomes inactive and locks body scroll", () => {
    vi.useFakeTimers();
    stubMotionPreference(false);

    const { rerender } = render(
      <OverlayHostProvider active={true}>
        <OverlayModal
          open
          lockBodyScroll
          onClose={vi.fn()}
          ariaLabel="Hosted modal"
          backdropTestId="hosted-backdrop"
          panelTestId="hosted-panel"
        >
          <p>Inside</p>
        </OverlayModal>
      </OverlayHostProvider>,
    );

    expect(document.body.style.overflow).toBe("hidden");
    expect(screen.getByTestId("hosted-backdrop")).toHaveClass("modal-backdrop-enter");

    rerender(
      <OverlayHostProvider active={false}>
        <OverlayModal
          open
          lockBodyScroll
          onClose={vi.fn()}
          ariaLabel="Hosted modal"
          backdropTestId="hosted-backdrop"
          panelTestId="hosted-panel"
        >
          <p>Inside</p>
        </OverlayModal>
      </OverlayHostProvider>,
    );

    expect(document.body.style.overflow).toBe("");
    expect(screen.getByTestId("hosted-backdrop")).toHaveClass("modal-backdrop-exit");
    expect(screen.getByTestId("hosted-backdrop")).toHaveAttribute("aria-hidden", "true");

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByTestId("hosted-backdrop")).toBeNull();
  });

  it("OverlayDrawer manages scrim click, Escape, GPU drawer classes, and host exit", () => {
    vi.useFakeTimers();
    stubMotionPreference(false);

    const onClose = vi.fn();
    const onExited = vi.fn();
    const { rerender } = render(
      <OverlayDrawer
        open
        onClose={onClose}
        onExited={onExited}
        exitMs={195}
        zIndexClass="z-40"
        ariaLabel="Test drawer"
        backdropTestId="drawer-scrim"
        panelTestId="drawer-panel"
      >
        <HostProbe testId="drawer-host-probe" />
        <button type="button">Close</button>
      </OverlayDrawer>,
    );

    const scrim = screen.getByTestId("drawer-scrim");
    const panel = screen.getByTestId("drawer-panel");
    expect(panel.tagName).toBe("ASIDE");
    expect(panel).toHaveAttribute("role", "dialog");
    expect(panel).toHaveAttribute("aria-modal", "true");
    expect(panel).toHaveClass("drawer-panel-enter");
    expect(scrim).toHaveClass("modal-backdrop-enter");
    expect(screen.getByTestId("drawer-host-probe")).toHaveAttribute("data-host-active", "true");

    fireEvent.click(scrim);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(
      <OverlayDrawer
        open={false}
        onClose={onClose}
        onExited={onExited}
        exitMs={195}
        zIndexClass="z-40"
        ariaLabel="Test drawer"
        backdropTestId="drawer-scrim"
        panelTestId="drawer-panel"
      >
        <HostProbe testId="drawer-host-probe" />
        <button type="button">Close</button>
      </OverlayDrawer>,
    );

    expect(panel.parentElement).toHaveAttribute("aria-hidden", "true");
    expect(panel).toHaveClass("drawer-panel-exit");
    expect(scrim).toHaveClass("modal-backdrop-exit", "pointer-events-none");
    expect(screen.getByTestId("drawer-host-probe")).toHaveAttribute("data-host-active", "false");

    // Scrim click and Escape ignored while exiting
    fireEvent.click(scrim);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);

    act(() => {
      vi.advanceTimersByTime(195);
    });
    expect(screen.queryByTestId("drawer-panel")).toBeNull();
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("OverlayPopover handles outside pointerdown, Escape focus restore, exit classes, and optional OverlayHostProvider", () => {
    vi.useFakeTimers();
    stubMotionPreference(false);

    const onClose = vi.fn();

    function PopoverHarness({ open }: { open: boolean }) {
      const triggerRef = useRef<HTMLButtonElement>(null);
      return (
        <div>
          <button ref={triggerRef} type="button">
            Open menu
          </button>
          <button type="button">Outside target</button>
          <OverlayPopover
            open={open}
            onClose={onClose}
            triggerRef={triggerRef}
            provideHost
            ariaLabel="Actions"
            testId="test-popover"
            style={{ top: 48, right: 16 }}
          >
            <HostProbe testId="popover-host-probe" />
            <button type="button" role="menuitem">
              Item 1
            </button>
          </OverlayPopover>
        </div>
      );
    }

    const { rerender } = render(<PopoverHarness open />);
    const popover = screen.getByTestId("test-popover");
    expect(popover.parentElement).toBe(document.body);
    expect(popover).toHaveClass("popover-panel-enter");
    expect(popover).not.toHaveAttribute("aria-hidden");
    expect(screen.getByTestId("popover-host-probe")).toHaveAttribute("data-host-active", "true");

    // Pointerdown inside popover or trigger must not dismiss
    fireEvent.pointerDown(screen.getByRole("menuitem", { name: "Item 1" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Open menu" }));
    expect(onClose).not.toHaveBeenCalled();

    // Pointerdown outside dismisses
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside target" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape dismisses and focuses triggerRef
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Open menu" })).toHaveFocus();

    // Closing applies popover-panel-exit, aria-hidden, pointer-events-none, and unmounts after 140ms
    rerender(<PopoverHarness open={false} />);
    expect(popover).toHaveClass("popover-panel-exit", "pointer-events-none");
    expect(popover).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("popover-host-probe")).toHaveAttribute("data-host-active", "false");

    act(() => {
      vi.advanceTimersByTime(140);
    });
    expect(screen.queryByTestId("test-popover")).toBeNull();
  });

  it("prioritizes Escape in LIFO order across stacked drawers, modals, and popovers", () => {
    vi.useFakeTimers();
    stubMotionPreference(false);

    const onCloseDrawer = vi.fn();
    const onClosePopover = vi.fn();

    function StackedHarness({ popoverOpen }: { popoverOpen: boolean }) {
      const triggerRef = useRef<HTMLButtonElement>(null);
      return (
        <OverlayDrawer open onClose={onCloseDrawer} ariaLabel="Stacked drawer" panelTestId="stacked-drawer">
          <button ref={triggerRef} type="button">
            Menu trigger
          </button>
          <OverlayPopover
            open={popoverOpen}
            onClose={onClosePopover}
            triggerRef={triggerRef}
            ariaLabel="Stacked menu"
            testId="stacked-popover"
          >
            <button type="button" role="menuitem">
              Action
            </button>
          </OverlayPopover>
        </OverlayDrawer>
      );
    }

    const { rerender } = render(<StackedHarness popoverOpen />);

    // First Escape closes only the topmost popover and returns focus to its trigger
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClosePopover).toHaveBeenCalledTimes(1);
    expect(onCloseDrawer).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Menu trigger" })).toHaveFocus();

    // Second Escape (once popover is inactive) closes the underlying drawer
    rerender(<StackedHarness popoverOpen={false} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseDrawer).toHaveBeenCalledTimes(1);
  });

  it("keeps OverlayPrimitives.tsx 100% static-showcase safe (no api.ts or sandbox imports)", () => {
    const src = readFileSync("src/components/OverlayPrimitives.tsx", "utf8");
    expect(src).not.toMatch(/from\s+["'][^"']*\/api(?:\.ts)?["']/);
    expect(src).not.toMatch(/from\s+["'][^"']*sandbox/i);
    expect(src).not.toContain("/api/");
  });
});
