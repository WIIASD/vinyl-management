// @ts-expect-error Vitest runs in Node without @types/node in frontend tsconfig
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Vitest runs in Node without @types/node in frontend tsconfig
import { join, relative } from "node:path";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Layout } from "../components/Layout";
import { OverlayModal } from "../components/OverlayPrimitives";
import { OverlayHostProvider, useOverlayHostActive } from "../lib/overlayHost";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useSlidingPill } from "../lib/useSlidingPill";
import { StatsPage } from "../pages/StatsPage";

describe("MotionPrimitives", () => {
  afterEach(() => {
    window.location.hash = "";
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
    expect(result.current).toEqual({ mounted: false, exiting: false, active: false });

    rerender({ open: true });
    expect(result.current).toEqual({ mounted: true, exiting: false, active: true });

    rerender({ open: false });
    expect(result.current).toEqual({ mounted: true, exiting: true, active: false });

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(result.current).toEqual({ mounted: false, exiting: false, active: false });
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
    expect(result.current).toEqual({ mounted: true, exiting: false, active: true });

    rerender({ open: false });
    expect(result.current).toEqual({ mounted: false, exiting: false, active: false });
  });

  it("OverlayHostProvider composes hierarchically and useAnimatedMount exits on frame 0 unless ignoreHost is true", () => {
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

    const Probe = ({ id }: { id: string }) => {
      const hostActive = useOverlayHostActive();
      const hosted = useAnimatedMount(true, 150);
      const ignored = useAnimatedMount(true, 150, { ignoreHost: true });
      return (
        <div
          data-testid={id}
          data-host-active={String(hostActive)}
          data-hosted-mounted={String(hosted.mounted)}
          data-hosted-exiting={String(hosted.exiting)}
          data-hosted-active={String(hosted.active)}
          data-ignored-exiting={String(ignored.exiting)}
          data-ignored-active={String(ignored.active)}
        />
      );
    };

    const { rerender } = render(
      <OverlayHostProvider active={false}>
        <OverlayHostProvider active={true}>
          <Probe id="nested-closed" />
        </OverlayHostProvider>
      </OverlayHostProvider>,
    );
    expect(screen.getByTestId("nested-closed")).toHaveAttribute("data-host-active", "false");
    expect(screen.getByTestId("nested-closed")).toHaveAttribute("data-hosted-mounted", "false");

    rerender(
      <OverlayHostProvider active={true}>
        <OverlayHostProvider active={true}>
          <Probe id="nested-live" />
        </OverlayHostProvider>
      </OverlayHostProvider>,
    );
    const live = screen.getByTestId("nested-live");
    expect(live).toHaveAttribute("data-host-active", "true");
    expect(live).toHaveAttribute("data-hosted-mounted", "true");
    expect(live).toHaveAttribute("data-hosted-exiting", "false");
    expect(live).toHaveAttribute("data-hosted-active", "true");

    rerender(
      <OverlayHostProvider active={false}>
        <OverlayHostProvider active={true}>
          <Probe id="nested-live" />
        </OverlayHostProvider>
      </OverlayHostProvider>,
    );
    expect(live).toHaveAttribute("data-host-active", "false");
    expect(live).toHaveAttribute("data-hosted-mounted", "true");
    expect(live).toHaveAttribute("data-hosted-exiting", "true");
    expect(live).toHaveAttribute("data-hosted-active", "false");
    expect(live).toHaveAttribute("data-ignored-exiting", "false");
    expect(live).toHaveAttribute("data-ignored-active", "true");

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(live).toHaveAttribute("data-hosted-mounted", "false");
    expect(live).toHaveAttribute("data-hosted-exiting", "false");
    expect(live).toHaveAttribute("data-ignored-active", "true");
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

    const { rerender } = render(
      <ConfirmDialog
        open
        title="Delete record?"
        description="Confirm removal."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText("Delete record?")).toBeInTheDocument();
    const initialBackdrop = document.querySelector('[data-testid="confirm-dialog-backdrop"]');
    expect(initialBackdrop?.parentElement).toBe(document.body);
    expect(initialBackdrop?.className).toContain("z-[65]");
    expect(initialBackdrop?.className).not.toContain("z-[54]");

    rerender(
      <ConfirmDialog
        open
        title="Delete record?"
        description="Confirm removal."
        zIndexClass="z-[70]"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(document.querySelector('[data-testid="confirm-dialog-backdrop"]')?.className).toContain(
      "z-[70]",
    );

    rerender(
      <ConfirmDialog
        open={false}
        title="Delete record?"
        description="Confirm removal."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const backdrop = document.querySelector('[data-testid="confirm-dialog-backdrop"]');
    expect(backdrop?.parentElement).toBe(document.body);
    expect(backdrop?.getAttribute("aria-hidden")).toBe("true");
    expect(backdrop?.className).toContain("modal-backdrop-exit");

    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(document.querySelector('[data-testid="confirm-dialog-backdrop"]')).toBeNull();
  });

  it("Layout renders sliding active nav pill when tab button has non-zero offsetWidth", () => {
    const widthSpy = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.tagName === "BUTTON" && this.closest('[role="navigation"]') ? 96 : 0;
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
      expect(screen.getByTestId("nav-active-pill").style.transition).toContain("transform 300ms");
    } finally {
      widthSpy.mockRestore();
      leftSpy.mockRestore();
    }
  });

  it("useSlidingPill snaps on initial paint and animates on active key changes", () => {
    const widthSpy = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(80);
    const leftSpy = vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.dataset.key === "b" ? 88 : 4;
      },
    );

    const Harness = ({ active }: { active: "a" | "b" }) => {
      const { containerRef, setItemRef, pill } = useSlidingPill(active);
      return (
        <div ref={containerRef} data-pill-ready={String(pill.ready)} data-pill-left={pill.left}>
          <button type="button" data-key="a" ref={setItemRef("a")}>
            A
          </button>
          <button type="button" data-key="b" ref={setItemRef("b")}>
            B
          </button>
        </div>
      );
    };

    try {
      const { rerender } = render(<Harness active="a" />);
      const box = document.querySelector("[data-pill-ready]") as HTMLElement;
      expect(box.dataset.pillReady).toBe("false");
      expect(box.dataset.pillLeft).toBe("4");

      rerender(<Harness active="b" />);
      expect(box.dataset.pillReady).toBe("true");
      expect(box.dataset.pillLeft).toBe("88");
    } finally {
      widthSpy.mockRestore();
      leftSpy.mockRestore();
    }
  });

  it("keeps Collection mounted under the detail overlay, preserves closing across hashchange, and skips post-close page-enter", async () => {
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

    const summary = {
      instance_id: 1,
      release_id: 101,
      folder_id: 1,
      date_added: "2026-10-19T00:00:00Z",
      rating: 5,
      title: "The Odyssey OST",
      artists: ["Ludwig Göransson"],
      year: 2026,
      genres: ["Stage & Screen"],
      styles: ["Soundtrack"],
      labels: [{ name: "Mutant", catno: "MUT-1" }],
      formats: [{ name: "Vinyl", qty: "2", text: "", descriptions: ["LP"] }],
      cover_image: null,
      thumb: null,
      master_id: null,
      media_condition: "Mint (M)",
      sleeve_condition: "Mint (M)",
      notes_text: null,
      lowest_price: 80,
      num_for_sale: 5,
      price_updated_at: null,
      track_titles: ["Opening Theme"],
      purchase: null,
      valuation: {
        fallback_value: 80,
        value_source: "marketplace",
        traded_market_value: 80,
        last_known_price: 80,
        gain_usd: null,
        gain_pct: null,
      },
    };

    const detail = {
      ...summary,
      tracklist: [{ position: "A1", title: "Opening Theme", duration: "3:10", type: "track" }],
      identifiers: [],
      community: { have: 10, want: 20, rating: 4.5 },
      videos: [],
      details_fetched_at: "2026-10-19T00:00:00Z",
      synced_at: "2026-10-19T00:00:00Z",
      price_history: [],
      cover_palette: {
        primary: "#1e4b6b",
        secondary: "#192842",
        accent: "#60b8e6",
        is_monochrome: false,
      },
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/auth/status") {
          return new Response(
            JSON.stringify({
              auth_enabled: false,
              authenticated: true,
              username: null,
              auth_method: null,
              password_login_enabled: false,
              read_only: false,
              csrf_token: null,
            }),
            { status: 200 },
          );
        }
        if (url === "/api/collection") {
          return new Response(
            JSON.stringify({
              items: [summary],
              facets: {
                genres: ["Stage & Screen"],
                styles: ["Soundtrack"],
                retailers: [],
                formats: ["2×LP"],
                artists: ["Ludwig Göransson"],
                series: [],
                folders: [{ folder_id: 1, name: "Uncategorized", count: 1 }],
                fields: [],
              },
              total: 1,
              price_floor_usd: 0,
            }),
            { status: 200 },
          );
        }
        if (url === "/api/collection/101") {
          return new Response(JSON.stringify(detail), { status: 200 });
        }
        if (url.startsWith("/api/stats")) {
          return new Response(
            JSON.stringify({
              total_records: 1,
              records_with_purchase: 0,
              records_missing_purchase: 1,
              records_missing_purchase_date: 0,
              total_cost_usd: 0,
              fallback_value_usd: 80,
              realtime_listings_usd: 80,
              traded_cost_usd: 0,
              traded_market_usd: 0,
              traded_gain_usd: 0,
              traded_gain_pct: 0,
              discogs_min_usd: null,
              discogs_median_usd: null,
              discogs_max_usd: null,
              discogs_value_date: null,
              avg_cost_usd: 0,
              avg_value_usd: 80,
              preorders_count: 0,
              preorders_spend_usd: 0,
              unassigned_count: 0,
              unassigned_spend_usd: 0,
              price_floor_usd: 0,
              winners: [],
              losers: [],
              series: [],
              by_style: [],
              by_genre: [],
              by_year: [],
              by_decade: [],
              by_retailer: [],
              by_format: [],
              acquisitions_by_month: [],
              acquisitions_confirmed_by_month: [],
              flatline_start: null,
              flatline_end: null,
            }),
            { status: 200 },
          );
        }
        if (url === "/api/sync/status") {
          return new Response(
            JSON.stringify({
              progress: {
                running: false,
                job_type: null,
                phase: null,
                current: 0,
                total: 0,
                started_at: null,
                message: "",
              },
              last_run: null,
              discogs_configured: false,
              discogs_username: "demo",
              scheduler_active: false,
              timezone: "UTC",
              settings: {
                price_floor_usd: 0,
                fx_rates: { USD: 1 },
                daily_sync_hour: 4,
                daily_sync_minute: 0,
                price_refresh_mode: "rolling",
                price_refresh_weekday: 0,
                rolling_batch_size: 20,
                scheduler_enabled: false,
                wantlist_monitor_enabled: false,
                wantlist_high_interval_minutes: 60,
                wantlist_normal_interval_minutes: 360,
                wantlist_drop_pct_threshold: 10,
                wantlist_alert_cooldown_hours: 24,
              },
            }),
            { status: 200 },
          );
        }
        if (url === "/api/wantlist/status") {
          return new Response(
            JSON.stringify({
              progress: {
                running: false,
                current: 0,
                total: 0,
                silent: false,
                started_at: null,
                message: "",
              },
              monitor_active: false,
              discogs_configured: false,
              unacknowledged_alerts: 0,
              high_priority_count: 0,
              normal_priority_count: 0,
              paused_priority_count: 0,
              priced_count: 0,
              total_count: 0,
              last_checked_at: null,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );

    const makeRect = (top: number, left: number, width: number, height: number): DOMRect =>
      ({
        top,
        left,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("app-scroll")) return makeRect(64, 0, 1024, 704);
        if (this.classList.contains("release-card")) return makeRect(200, 40, 180, 260);
        if (this.hasAttribute("data-transition-cover")) return makeRect(210, 50, 160, 160);
        if (this.getAttribute("data-testid") === "release-hero-cover") {
          return makeRect(90, 40, 256, 256);
        }
        return makeRect(0, 0, 0, 0);
      });

    const user = userEvent.setup();
    try {
      const { container } = render(<App />);
      const cardLabel = await screen.findByText("The Odyssey OST");
      await user.click(cardLabel);

      // Detail opens in overlay scroll while Collection stays mounted underneath
      expect(await screen.findByText("Opening Theme")).toBeInTheDocument();
      expect(screen.getByTestId("layout-overlay-scroll")).toBeInTheDocument();
      const baseScroll = container.querySelector(".app-scroll:not([data-testid])") as HTMLElement;
      expect(baseScroll.querySelector('[data-release-card="101"]')).not.toBeNull();
      expect(baseScroll.querySelector("main")?.className).toContain("base-depth-recede");
      expect(container.querySelector('[class*="backdrop-blur"]')).toBeNull();

      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
      expect(baseScroll.className).toContain("opacity-100");
      expect(baseScroll.className).not.toContain("base-stage-enter");

      // Simulate async hashchange emitted after window.location.hash = "#/"
      act(() => {
        window.dispatchEvent(new Event("hashchange"));
      });
      expect(screen.getByTestId("layout-overlay-scroll")).toBeInTheDocument();
      expect(baseScroll.className).toContain("opacity-100");

      // Wait for close animation to finish and verify NO page-enter flash on Collection wrapper
      await act(async () => {
        await new Promise((r) => setTimeout(r, 450));
      });
      expect(screen.queryByTestId("layout-overlay-scroll")).toBeNull();
      const collectionWrapper = baseScroll.querySelector("main > div") as HTMLElement;
      expect(collectionWrapper.className).not.toContain("page-enter");
      expect(baseScroll.querySelector('[data-release-card="101"]')).not.toBeNull();

      // Open again, then simulate external browser Back / swipe-back (hashchange without in-app Back button)
      await user.click(await screen.findByText("The Odyssey OST"));
      expect(await screen.findByTestId("layout-overlay-scroll")).toBeInTheDocument();
      act(() => {
        window.location.hash = "#/";
        window.dispatchEvent(new Event("hashchange"));
      });
      // Must close IMMEDIATELY with zero reverse close animation
      expect(screen.queryByTestId("layout-overlay-scroll")).toBeNull();
      expect(baseScroll.querySelector('[data-release-card="101"]')).not.toBeNull();
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("StatsPage emits transition origin rects before selecting a Top Winner or Loser", async () => {
    const makeRect = (top: number, left: number, width: number, height: number): DOMRect =>
      ({
        top,
        left,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("data-release-card") === "701") {
          return makeRect(300, 80, 420, 60);
        }
        if (this.hasAttribute("data-transition-cover")) {
          return makeRect(310, 88, 40, 40);
        }
        return makeRect(0, 0, 0, 0);
      });

    const onPrepareTransition = vi.fn();
    const onSelectRelease = vi.fn();
    const user = userEvent.setup();
    try {
      render(
        <StatsPage
          loading={false}
          onSelectRelease={onSelectRelease}
          onPrepareTransition={onPrepareTransition}
          stats={{
            total_records: 1,
            records_with_purchase: 1,
            records_missing_purchase: 0,
            records_missing_purchase_date: 0,
            total_cost_usd: 40,
            fallback_value_usd: 80,
            realtime_listings_usd: 80,
            traded_cost_usd: 40,
            traded_market_usd: 80,
            traded_gain_usd: 40,
            traded_gain_pct: 100,
            discogs_min_usd: null,
            discogs_median_usd: null,
            discogs_max_usd: null,
            discogs_value_date: null,
            avg_cost_usd: 40,
            avg_value_usd: 80,
            preorders_count: 0,
            preorders_spend_usd: 0,
            unassigned_count: 0,
            unassigned_spend_usd: 0,
            price_floor_usd: 0,
            winners: [
              {
                release_id: 701,
                title: "Liquid Champion",
                artists: ["Various Artists"],
                cover_image: null,
                paid: 40,
                current: 80,
                value_source: "marketplace",
                gain_usd: 40,
                gain_pct: 100,
              },
            ],
            losers: [],
            series: [],
            by_style: [],
            by_genre: [],
            by_year: [],
            by_decade: [],
            by_retailer: [],
            by_format: [],
            acquisitions_by_month: [],
            acquisitions_confirmed_by_month: [],
            flatline_start: null,
            flatline_end: null,
          }}
        />,
      );

      await user.click(screen.getByRole("button", { name: /Liquid Champion/i }));
      expect(onPrepareTransition).toHaveBeenCalledWith({
        releaseId: 701,
        cardRect: { top: 300, left: 80, width: 420, height: 60 },
        coverRect: { top: 310, left: 88, width: 40, height: 40 },
      });
      expect(onSelectRelease).toHaveBeenCalledWith(701);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("Layout shows back-to-top button past 320px scroll, scrolls to top, and hides on overlay", async () => {
    const user = userEvent.setup();
    const scrollRef = createRef<HTMLDivElement>();
    const { rerender } = render(
      <Layout
        activeTab="collection"
        onNavigate={vi.fn()}
        inboxCount={0}
        wantlistAlertCount={0}
        syncStatus={null}
        onQuickSync={vi.fn()}
        scrollContainerRef={scrollRef}
        overlayState="closed"
      >
        <div>Collection content</div>
      </Layout>,
    );

    const btn = screen.getByTestId("back-to-top-btn");
    expect(btn).toHaveTextContent("");
    expect(btn).toHaveAttribute("aria-label", "Back to top");
    expect(btn).toHaveAttribute("title", "Back to top");
    expect(btn).toHaveAttribute("data-visible", "false");
    expect(btn).toHaveAttribute("data-lifted", "false");
    expect(btn).toHaveAttribute("aria-hidden", "true");
    expect(btn).toHaveAttribute("tabIndex", "-1");

    const scroller = scrollRef.current!;
    const scrollToSpy = vi.fn();
    scroller.scrollTo = scrollToSpy;
    Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: 500 });
    fireEvent.scroll(scroller);

    expect(btn).toHaveAttribute("data-visible", "true");
    expect(btn).not.toHaveAttribute("aria-hidden");
    expect(btn).toHaveAttribute("tabIndex", "0");

    rerender(
      <Layout
        activeTab="collection"
        onNavigate={vi.fn()}
        inboxCount={0}
        wantlistAlertCount={0}
        syncStatus={null}
        onQuickSync={vi.fn()}
        scrollContainerRef={scrollRef}
        overlayState="closed"
        floatingPlayerVisible
      >
        <div>Collection content</div>
      </Layout>,
    );
    expect(btn).toHaveAttribute("data-lifted", "true");

    await user.click(btn);
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: expect.any(String) });

    rerender(
      <Layout
        activeTab="collection"
        onNavigate={vi.fn()}
        inboxCount={0}
        wantlistAlertCount={0}
        syncStatus={null}
        onQuickSync={vi.fn()}
        scrollContainerRef={scrollRef}
        overlayState="open"
        floatingPlayerVisible
      >
        <div>Collection content</div>
      </Layout>,
    );
    expect(btn).toHaveAttribute("data-visible", "false");
    expect(btn).toHaveAttribute("aria-hidden", "true");
  });

  it("Layout sets --app-header-h from .collapse-inner and avoids rewriting or removing it on hideHeader toggles", () => {
    document.documentElement.style.removeProperty("--app-header-h");
    const makeRect = (height: number): DOMRect =>
      ({
        top: 0,
        left: 0,
        width: 390,
        height,
        right: 390,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("data-testid") === "layout-header-shell") {
          return makeRect(this.getAttribute("data-collapsed") === "true" ? 0 : 84);
        }
        if (
          this.classList.contains("collapse-inner") &&
          this.parentElement?.getAttribute("data-testid") === "layout-header-shell"
        ) {
          return makeRect(84);
        }
        return makeRect(0);
      });
    const setPropSpy = vi.spyOn(document.documentElement.style, "setProperty");
    const removePropSpy = vi.spyOn(document.documentElement.style, "removeProperty");

    try {
      const { rerender, unmount } = render(
        <Layout
          activeTab="collection"
          onNavigate={vi.fn()}
          inboxCount={0}
          wantlistAlertCount={0}
          syncStatus={null}
          onQuickSync={vi.fn()}
          hideHeader={false}
        >
          <div>Body</div>
        </Layout>,
      );

      expect(document.documentElement.style.getPropertyValue("--app-header-h")).toBe("84px");
      expect(
        setPropSpy.mock.calls.filter(([name]) => name === "--app-header-h"),
      ).toEqual([["--app-header-h", "84px"]]);
      expect(
        removePropSpy.mock.calls.filter(([name]) => name === "--app-header-h"),
      ).toHaveLength(0);

      rerender(
        <Layout
          activeTab="collection"
          onNavigate={vi.fn()}
          inboxCount={0}
          wantlistAlertCount={0}
          syncStatus={null}
          onQuickSync={vi.fn()}
          hideHeader
        >
          <div>Body</div>
        </Layout>,
      );

      expect(document.documentElement.style.getPropertyValue("--app-header-h")).toBe("84px");
      expect(
        setPropSpy.mock.calls.filter(([name]) => name === "--app-header-h"),
      ).toHaveLength(1);
      expect(
        removePropSpy.mock.calls.filter(([name]) => name === "--app-header-h"),
      ).toHaveLength(0);

      rerender(
        <Layout
          activeTab="collection"
          onNavigate={vi.fn()}
          inboxCount={0}
          wantlistAlertCount={0}
          syncStatus={null}
          onQuickSync={vi.fn()}
          hideHeader={false}
        >
          <div>Body</div>
        </Layout>,
      );

      expect(document.documentElement.style.getPropertyValue("--app-header-h")).toBe("84px");
      expect(
        setPropSpy.mock.calls.filter(([name]) => name === "--app-header-h"),
      ).toHaveLength(1);
      expect(
        removePropSpy.mock.calls.filter(([name]) => name === "--app-header-h"),
      ).toHaveLength(0);

      unmount();
      expect(
        removePropSpy.mock.calls.filter(([name]) => name === "--app-header-h"),
      ).toHaveLength(1);
    } finally {
      rectSpy.mockRestore();
      document.documentElement.style.removeProperty("--app-header-h");
    }
  });

  it("src/index.css avoids grid-template-rows on focus collapse rules and isolates .mobile-disc-sheet", () => {
    const css = readFileSync("src/index.css", "utf8");
    const focusSliceMatch = css.match(/\.layout-header-collapse,[\s\S]*?\.mobile-sheet-enter\s*\{[^}]*\}/);
    expect(focusSliceMatch).not.toBeNull();
    const focusSlice = focusSliceMatch![0];

    expect(focusSlice).not.toContain("grid-template-rows");
    expect(focusSlice).toMatch(
      /\.layout-header-collapse\[data-collapsed="true"\],\s*\.focus-chrome-collapse\[data-collapsed="true"\]\s*\{[^}]*height:\s*0;/,
    );
    expect(focusSlice).toMatch(
      /\.mobile-focus-collapse\[data-collapsed="true"\]\s*\{[^}]*height:\s*0;/,
    );
    expect(focusSlice).toMatch(/\.mobile-disc-sheet\s*\{[^}]*contain:\s*layout style paint;/);
    expect(css).toMatch(/@keyframes mobileSheetSlideUp\s*\{[\s\S]*?translate3d\(0,\s*24px,\s*0\)/);
  });

  it("useDialogFocus skips text-entry inputs on coarse pointers and focuses them on desktop", async () => {
    const origMatchMedia = window.matchMedia;
    const setPointer = (coarse: boolean) => {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: (query: string) => ({
          matches: coarse && query === "(pointer: coarse)",
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }),
      });
    };

    const Harness = ({ withButton }: { withButton: boolean }) => {
      const ref = createRef<HTMLDivElement>();
      useDialogFocus(true, ref);
      return (
        <div ref={ref} tabIndex={-1} data-testid="focus-dialog">
          <input type="text" aria-label="Text input" />
          <textarea aria-label="Notes textarea" />
          {withButton && (
            <button type="button" aria-label="Close">
              Close
            </button>
          )}
        </div>
      );
    };

    try {
      // Coarse pointer with button: skips input/textarea and focuses Close button
      setPointer(true);
      const view1 = render(<Harness withButton />);
      await act(async () => {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
      view1.unmount();

      // Coarse pointer with only text-entry controls: focuses dialog container
      const view2 = render(<Harness withButton={false} />);
      await act(async () => {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      });
      expect(document.activeElement).toBe(screen.getByTestId("focus-dialog"));
      view2.unmount();

      // Fine pointer (desktop): focuses the first text input as before
      setPointer(false);
      const view3 = render(<Harness withButton />);
      await act(async () => {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      });
      expect(document.activeElement).toBe(screen.getByLabelText("Text input"));
      view3.unmount();
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
    }
  });

  it("OverlayModal tracks visualViewport keyboard shrink and resets when restored", () => {
    const origInnerHeight = window.innerHeight;
    const origDescriptor = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const listeners = new Map<string, Set<EventListener>>();
    const mockVv = {
      height: 768,
      offsetTop: 0,
      addEventListener: (type: string, cb: EventListener) => {
        const set = listeners.get(type) ?? new Set<EventListener>();
        set.add(cb);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, cb: EventListener) => {
        listeners.get(type)?.delete(cb);
      },
    };
    const emit = (type: string) => {
      for (const cb of listeners.get(type) ?? []) {
        cb(new Event(type));
      }
    };

    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 768,
    });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      writable: true,
      value: mockVv,
    });

    try {
      render(
        <OverlayModal
          open
          onClose={vi.fn()}
          ariaLabel="Keyboard Modal"
          backdropTestId="kb-backdrop"
          panelTestId="kb-panel"
        >
          <div>Body</div>
        </OverlayModal>,
      );

      const backdrop = screen.getByTestId("kb-backdrop");
      const panel = screen.getByTestId("kb-panel");
      expect(backdrop.className).toContain("fixed inset-0");
      expect(backdrop.className).toContain("items-center");
      expect(backdrop.style.paddingTop).toBe("");
      expect(backdrop.style.paddingBottom).toBe("");
      expect(backdrop.style.height).toBe("");
      expect(backdrop.style.top).toBe("");
      expect(backdrop.style.bottom).toBe("");
      expect(panel.style.maxHeight).toBe("");

      // Minor chrome shift (< 120px) is ignored
      act(() => {
        mockVv.height = 700;
        mockVv.offsetTop = 0;
        emit("resize");
      });
      expect(backdrop.className).toContain("items-center");
      expect(backdrop.style.paddingTop).toBe("");
      expect(backdrop.style.paddingBottom).toBe("");
      expect(backdrop.style.top).toBe("");
      expect(backdrop.style.height).toBe("");
      expect(backdrop.style.bottom).toBe("");

      // Keyboard open (>= 120px shrink)
      act(() => {
        mockVv.height = 340;
        mockVv.offsetTop = 12;
        emit("resize");
      });
      expect(backdrop.className).toContain("fixed inset-0");
      expect(backdrop.className).toContain("items-start");
      expect(backdrop.className).toContain("overflow-y-auto");
      expect(backdrop.className).not.toContain("items-center");
      expect(backdrop.style.paddingTop).toBe("28px");
      expect(backdrop.style.paddingBottom).toBe("432px");
      expect(backdrop.style.top).toBe("");
      expect(backdrop.style.height).toBe("");
      expect(backdrop.style.bottom).toBe("");
      expect(panel.style.maxHeight).toBe("308px");

      // Keyboard closed (restored to full height)
      act(() => {
        mockVv.height = 768;
        mockVv.offsetTop = 0;
        emit("scroll");
      });
      expect(backdrop.className).toContain("items-center");
      expect(backdrop.className).not.toContain("items-start");
      expect(backdrop.style.paddingTop).toBe("");
      expect(backdrop.style.paddingBottom).toBe("");
      expect(backdrop.style.top).toBe("");
      expect(backdrop.style.height).toBe("");
      expect(backdrop.style.bottom).toBe("");
      expect(panel.style.maxHeight).toBe("");
    } finally {
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        writable: true,
        value: origInnerHeight,
      });
      if (origDescriptor) {
        Object.defineProperty(window, "visualViewport", origDescriptor);
      } else {
        delete (window as unknown as Record<string, unknown>).visualViewport;
      }
    }
  });
});

function walkSourceFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results.sort();
}

describe("Motion & overlay architecture guardrails", () => {
  it("enforces host-exit lifecycle wiring on all portals, nested dialogs, and album detail hosts", () => {
    const portalAllowlist = new Set([
      "pages/ReleaseDetailPage.tsx",
      "components/ShowcaseReleaseDetail.tsx",
      "components/VinylStage.tsx",
    ]);
    const canonicalOverlayPortals = new Set([
      "components/OverlayPrimitives.tsx",
      "components/PressingStudioDrawer.tsx",
    ]);

    const files = walkSourceFiles("src", [".ts", ".tsx"]);
    const unauthorizedRawPortals: string[] = [];
    const missingAnimatedMount: string[] = [];
    const missingHostProvider: string[] = [];
    const missingDialogExitHook: string[] = [];

    for (const file of files) {
      const rel = relative("src", file).replace(/\\/g, "/");
      const src = readFileSync(file, "utf8");
      const hasPortal = src.includes("createPortal(");
      const hasAnimatedMount = src.includes("useAnimatedMount(");

      if (hasPortal && !portalAllowlist.has(rel) && !canonicalOverlayPortals.has(rel)) {
        unauthorizedRawPortals.push(rel);
      }
      if (hasPortal && !portalAllowlist.has(rel) && !hasAnimatedMount) {
        missingAnimatedMount.push(rel);
      }
      if (hasPortal && hasAnimatedMount && src.includes('role="dialog"') && !src.includes("<OverlayHostProvider")) {
        missingHostProvider.push(rel);
      }
      if (/<dialog\b/.test(src) && !src.includes("useCloseDialogOnHostExit(")) {
        missingDialogExitHook.push(rel);
      }
    }

    expect(unauthorizedRawPortals).toEqual([]);
    expect(missingAnimatedMount).toEqual([]);
    expect(missingHostProvider).toEqual([]);
    expect(missingDialogExitHook).toEqual([]);

    for (const host of ["src/pages/ReleaseDetailPage.tsx", "src/components/ShowcaseReleaseDetail.tsx"]) {
      const src = readFileSync(host, "utf8");
      expect(src).toContain("<OverlayHostProvider active={!isClosing}>");
    }
  });

  it("keeps hostable useAnimatedMount exit durations <= 200ms (strictly under 210ms fade-close)", () => {
    const standaloneAllowlist = new Set([
      "components/FloatingVinylPuck.tsx",
      "components/WantlistDrawer.tsx",
    ]);

    const files = walkSourceFiles("src", [".ts", ".tsx"]);
    const violations: string[] = [];

    for (const file of files) {
      const rel = relative("src", file).replace(/\\/g, "/");
      if (rel === "lib/useAnimatedMount.ts" || standaloneAllowlist.has(rel)) continue;
      const src = readFileSync(file, "utf8");
      for (const match of src.matchAll(/useAnimatedMount\([^,]+,\s*(\d+)\b/g)) {
        const exitMs = Number(match[1]);
        if (exitMs > 200) {
          violations.push(`${rel}: ${exitMs}ms`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("disables every CSS enter/exit class under prefers-reduced-motion and animates only GPU properties", () => {
    const css = readFileSync("src/index.css", "utf8");
    const enterExitClasses = Array.from(
      new Set(
        Array.from(css.matchAll(/^\.([a-z0-9_-]+-(?:enter|exit)(?:-[a-z0-9_-]+)?)\b/gm), (m: RegExpMatchArray) => m[1]),
      ),
    ).sort();

    expect(enterExitClasses.length).toBeGreaterThan(0);

    const rmBlocks = Array.from(
      css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?\n)\}/g),
      (m: RegExpMatchArray) => m[1],
    ).join("\n");

    const missingReducedMotion = enterExitClasses.filter((cls) => !rmBlocks.includes(`.${cls}`));
    expect(missingReducedMotion).toEqual([]);

    const keyframeNames = new Set<string>();
    for (const ruleMatch of css.matchAll(
      /\.[a-z0-9_-]+-(?:enter|exit)(?:-[a-z0-9_-]+)?[^{]*\{[^}]+\}/g,
    )) {
      for (const animMatch of ruleMatch[0].matchAll(/animation:\s*([a-zA-Z0-9_-]+)\s/g)) {
        if (animMatch[1] !== "none") {
          keyframeNames.add(animMatch[1]);
        }
      }
    }

    const allowedProps = new Set(["opacity", "transform", "clip-path"]);
    const disallowedProps: string[] = [];

    for (const name of Array.from(keyframeNames).sort()) {
      const kfMatch = css.match(new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?\\n)\\}`));
      expect(kfMatch, `Missing @keyframes ${name}`).not.toBeNull();
      const props = Array.from(kfMatch![1].matchAll(/^\s*([a-z-]+)\s*:/gm), (m: RegExpMatchArray) => m[1]);
      for (const prop of props) {
        if (!allowedProps.has(prop)) {
          disallowedProps.push(`${name}: ${prop}`);
        }
      }
    }

    expect(disallowedProps).toEqual([]);
  });

  it("enforces the zero-blur design contract across non-test src files", () => {
    const blurPattern = /backdrop-filter|backdrop-blur|filter:\s*blur\(|ctx\.filter|shadowBlur|<feGaussianBlur/;
    const files = walkSourceFiles("src", [".ts", ".tsx", ".css"]);
    const hits: string[] = [];

    for (const file of files) {
      const rel = relative("src", file).replace(/\\/g, "/");
      const src = readFileSync(file, "utf8");
      const match = src.match(blurPattern);
      if (match) {
        hits.push(`${rel}: ${match[0]}`);
      }
    }

    expect(hits).toEqual([]);
  });

  it("maintains close-time scroll-lock parity between Layout.tsx and ShowcaseApp.tsx via DetailOverlayShell", () => {
    for (const host of ["src/components/Layout.tsx", "src/ShowcaseApp.tsx"]) {
      const src = readFileSync(host, "utf8");
      expect(src, `${host} adopts shared DetailOverlayShell`).toContain("<DetailOverlayShell");
    }
    const shellSrc = readFileSync("src/components/DetailOverlayShell.tsx", "utf8");
    expect(shellSrc, "DetailOverlayShell base/outer closing touch-none").toMatch(
      /overlayState === "closing" \? "touch-none"/,
    );
    expect(shellSrc, "DetailOverlayShell base scroll closing pointer-events-none touch-none").toMatch(
      /overlayState === "closing"\s*\?\s*"pointer-events-none touch-none opacity-100"/,
    );
    expect(shellSrc, "DetailOverlayShell overlay scroll closing pointer-events-none touch-none").toMatch(
      /overlayState === "closing" \? "pointer-events-none touch-none"/,
    );
  });
});
