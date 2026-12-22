import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Layout } from "../components/Layout";
import { useAnimatedMount } from "../lib/useAnimatedMount";

describe("MotionPrimitives", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("useAnimatedMount keeps element mounted during exit and unmounts after exitMs", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useAnimatedMount(open, 150),
      { initialProps: { open: false } },
    );
    expect(result.current).toEqual({ mounted: false, exiting: false });

    rerender({ open: true });
    expect(result.current).toEqual({ mounted: true, exiting: false });

    rerender({ open: false });
    expect(result.current).toEqual({ mounted: true, exiting: true });

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(result.current).toEqual({ mounted: false, exiting: false });
  });

  it("useAnimatedMount unmounts immediately under prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useAnimatedMount(open, 150),
      { initialProps: { open: true } },
    );
    expect(result.current).toEqual({ mounted: true, exiting: false });

    rerender({ open: false });
    expect(result.current).toEqual({ mounted: false, exiting: false });
  });

  it("ConfirmDialog hides exiting backdrop from accessibility tree and unmounts after exit", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { container, rerender } = render(
      <ConfirmDialog
        open
        title="Delete record?"
        description="Confirm removal."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText("Delete record?")).toBeInTheDocument();

    rerender(
      <ConfirmDialog
        open={false}
        title="Delete record?"
        description="Confirm removal."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(container.firstElementChild?.className).toContain("modal-backdrop-exit");

    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(container.firstElementChild).toBeNull();
  });

  it("Layout renders sliding active nav pill when tab button has non-zero offsetWidth", () => {
    const widthSpy = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.tagName === "BUTTON" && this.closest("nav") ? 96 : 0;
      },
    );
    const leftSpy = vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.textContent?.includes("Portfolio") ? 104 : 4;
      },
    );

    try {
      const { rerender } = render(
        <Layout
          activeTab="collection"
          onNavigate={vi.fn()}
          inboxCount={0}
          wantlistAlertCount={0}
          syncStatus={null}
          onQuickSync={vi.fn()}
        >
          <div>Body</div>
        </Layout>,
      );

      const pill = screen.getByTestId("nav-active-pill");
      expect(pill.style.width).toBe("96px");
      expect(pill.style.transform).toBe("translate3d(4px, 0, 0)");

      rerender(
        <Layout
          activeTab="stats"
          onNavigate={vi.fn()}
          inboxCount={0}
          wantlistAlertCount={0}
          syncStatus={null}
          onQuickSync={vi.fn()}
        >
          <div>Body</div>
        </Layout>,
      );

      expect(screen.getByTestId("nav-active-pill").style.transform).toBe(
        "translate3d(104px, 0, 0)",
      );
      expect(screen.getByTestId("nav-active-pill").style.transition).toContain("transform 260ms");
    } finally {
      widthSpy.mockRestore();
      leftSpy.mockRestore();
    }
  });
});
