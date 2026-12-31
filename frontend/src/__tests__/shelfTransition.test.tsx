import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeRowSweepMetrics,
  getGroupDirection,
} from "../lib/shelfTransition";
import { CollectionPage } from "../pages/CollectionPage";
import type { CollectionFacets, ReleaseSummary } from "../types";

interface MockAnimRecord {
  el: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancelled: boolean;
  resolve: () => void;
}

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

function installMatchMedia(reduced: boolean) {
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

function installAnimateMock() {
  const records: MockAnimRecord[] = [];
  const orig = Element.prototype.animate;

  Element.prototype.animate = vi.fn(function (
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ): Animation {
    let resolveFinished!: () => void;
    const finished = new Promise<Animation>((resolve) => {
      resolveFinished = () => resolve({} as Animation);
    });
    const rec: MockAnimRecord = {
      el: this as HTMLElement,
      keyframes: Array.isArray(keyframes) ? keyframes : [],
      options: typeof options === "object" && options ? options : {},
      cancelled: false,
      resolve: resolveFinished,
    };
    records.push(rec);
    return {
      finished,
      cancel: () => {
        rec.cancelled = true;
      },
      finish: () => resolveFinished(),
      play: vi.fn(),
      pause: vi.fn(),
      onfinish: null,
      oncancel: null,
    } as unknown as Animation;
  });

  return {
    records,
    finishAll: async () => {
      await act(async () => {
        for (const r of records) {
          if (!r.cancelled) r.resolve();
        }
        await Promise.resolve();
        await Promise.resolve();
      });
    },
    restore: () => {
      Element.prototype.animate = orig;
    },
  };
}

function makeItem(
  id: number,
  title: string,
  artist: string,
  seriesName: string | null,
): ReleaseSummary {
  return {
    instance_id: id,
    release_id: id,
    folder_id: 1,
    date_added: `2026-10-${String(id).padStart(2, "0")}T00:00:00Z`,
    rating: 4,
    title,
    artists: [artist],
    year: 2025,
    genres: ["Stage & Screen"],
    styles: ["Soundtrack"],
    labels: [{ name: "Archive", catno: `AR-${id}` }],
    formats: [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }],
    cover_image: null,
    thumb: null,
    master_id: null,
    media_condition: "Mint (M)",
    sleeve_condition: "Mint (M)",
    notes_text: null,
    lowest_price: 50,
    num_for_sale: 4,
    price_updated_at: null,
    track_titles: ["Track 1"],
    series: seriesName
      ? { name: seriesName, media_type: "anime", source: "ai", confidence: "high" }
      : null,
    purchase: null,
    valuation: {
      fallback_value: 50,
      value_source: "marketplace",
      traded_market_value: 50,
      last_known_price: 50,
      gain_usd: null,
      gain_pct: null,
    },
  };
}

const GROUPED_ITEMS: ReleaseSummary[] = [
  makeItem(1, "Demon Slayer Vol 1", "Yuki Kajiura", "Demon Slayer"),
  makeItem(2, "Demon Slayer Vol 2", "Yuki Kajiura", "Demon Slayer"),
  makeItem(3, "NieR Automata LP", "Keiichi Okabe", "NieR:Automata"),
  makeItem(4, "NieR Replicant LP", "Keiichi Okabe", "NieR:Automata"),
  makeItem(5, "Standalone Solo", "Solo Artist", null),
];

const FACETS: CollectionFacets = {
  genres: ["Stage & Screen"],
  styles: ["Soundtrack"],
  retailers: [],
  formats: ["LP"],
  artists: ["Yuki Kajiura", "Keiichi Okabe", "Solo Artist"],
  series: ["Demon Slayer", "NieR:Automata"],
  folders: [{ folder_id: 1, name: "All", count: 5 }],
  fields: [],
};

describe("shelfTransition pure geometry", () => {
  it("computes direction across all 6 grouping tab transitions", () => {
    expect(getGroupDirection("none", "series")).toBe(1);
    expect(getGroupDirection("none", "artist")).toBe(1);
    expect(getGroupDirection("series", "artist")).toBe(1);
    expect(getGroupDirection("artist", "series")).toBe(-1);
    expect(getGroupDirection("artist", "none")).toBe(-1);
    expect(getGroupDirection("series", "none")).toBe(-1);
  });

  it("sweeps full 4-col rows left-out / right-in with zero overlap across all progress frames", () => {
    const m = computeRowSweepMetrics({
      dir: 1,
      stageWidth: 1088,
      outLeft: 26,
      outRight: 1062,
      outCount: 4,
      inLeft: 26,
      inRight: 1062,
      inCount: 4,
      rowIdx: 0,
    });
    expect(m.outShifts.every((x) => x < 0)).toBe(true);
    expect(m.inShifts.every((x) => x > 0)).toBe(true);
    // Outgoing cards further right travel farther so the row collapses toward the exit edge
    expect(Math.abs(m.outShifts[3])).toBeGreaterThan(Math.abs(m.outShifts[0]));
    // All outgoing cards launch together so the trailing card never lags into the incoming pack
    expect(m.outDelays.every((d) => d === m.rowDelay)).toBe(true);
    // Incoming cards lead from the left of the incoming pack (index 0 enters first)
    expect(m.inDelays[0]).toBeLessThan(m.inDelays[3]);
    expect(m.captionOutShift).toBeLessThan(0);
    expect(m.captionInShift).toBeGreaterThan(0);
    // Leading incoming card starts off the right stage edge (26 + inShifts[0] >= stageWidth)
    expect(26 + m.inShifts[0]).toBeGreaterThanOrEqual(1088);
    // Coupled zero-collision invariant across p ∈ [0, 0.25, 0.5, 0.75, 1.0]
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      const gapAtP = 26 + (1 - p) * m.inShifts[0] - (1062 + p * m.outShifts[3]);
      expect(gapAtP).toBeGreaterThanOrEqual(56);
    }
  });

  it("mirrors direction cleanly with zero overlap for partial 2-col reverse rows and mobile 2-col rows", () => {
    const revPartial = computeRowSweepMetrics({
      dir: -1,
      stageWidth: 1088,
      outLeft: 26,
      outRight: 520,
      outCount: 2,
      inLeft: 26,
      inRight: 520,
      inCount: 2,
      rowIdx: 1,
    });
    expect(revPartial.outShifts.every((x) => x > 0)).toBe(true);
    expect(revPartial.inShifts.every((x) => x < 0)).toBe(true);
    // All outgoing launch together; rightmost incoming card leads entering from left
    expect(revPartial.outDelays.every((d) => d === revPartial.rowDelay)).toBe(true);
    expect(revPartial.inDelays[1]).toBeLessThan(revPartial.inDelays[0]);
    expect(Math.abs(revPartial.outShifts[0])).toBeGreaterThan(Math.abs(revPartial.outShifts[1]));
    // Trailing incoming card right edge starts off the left stage edge
    expect(520 + revPartial.inShifts[1]).toBeLessThanOrEqual(0);
    expect(revPartial.captionOutShift).toBeGreaterThan(0);
    expect(revPartial.captionInShift).toBeLessThan(0);
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      const gapAtP = 26 + p * revPartial.outShifts[0] - (520 + (1 - p) * revPartial.inShifts[1]);
      expect(gapAtP).toBeGreaterThanOrEqual(56);
    }

    const mobile = computeRowSweepMetrics({
      dir: 1,
      stageWidth: 358,
      outLeft: 8,
      outRight: 350,
      outCount: 2,
      inLeft: 8,
      inRight: 350,
      inCount: 2,
      rowIdx: 0,
    });
    expect(mobile.outShifts.every((x) => x < 0)).toBe(true);
    expect(mobile.inShifts.every((x) => x > 0)).toBe(true);
    expect(8 + mobile.inShifts[0]).toBeGreaterThanOrEqual(358);
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      const gapAtP = 8 + (1 - p) * mobile.inShifts[0] - (350 + p * mobile.outShifts[1]);
      expect(gapAtP).toBeGreaterThanOrEqual(56);
    }
  });
});

describe("CollectionPage shelf transitions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("moves planks vertically, locks album clicks during flight, and unlocks cleanly on finish", async () => {
    installMatchMedia(false);
    const animMock = installAnimateMock();
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onPrepare = vi.fn();

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === "collection-shelf-stage") {
          return makeRect(120, 40, 1088, 900);
        }
        const isGrouped = Boolean(this.closest(".shelf-section-header") || this.closest("section"));
        const baseOffset = isGrouped ? 110 : 0;
        if (this.classList.contains("walnut-shelf-block")) {
          const all = Array.from(
            document.querySelectorAll(".walnut-shelf-block"),
          ).filter((el) => !el.closest(".shelf-stage-ghosts"));
          const idx = Math.max(0, all.indexOf(this));
          return makeRect(140 + baseOffset + idx * 290, 40, 1088, 260);
        }
        if (this.classList.contains("shelf-row")) {
          return makeRect(140 + baseOffset, 40, 1088, 198);
        }
        if (this.classList.contains("walnut-plank")) {
          const block = this.closest(".walnut-shelf-block");
          const all = Array.from(
            document.querySelectorAll(".walnut-shelf-block"),
          ).filter((el) => !el.closest(".shelf-stage-ghosts"));
          const idx = block ? Math.max(0, all.indexOf(block)) : 0;
          return makeRect(337 + baseOffset + idx * 290, 40, 1088, 16);
        }
        if (this.classList.contains("shelf-captions")) {
          return makeRect(353 + baseOffset, 40, 1088, 46);
        }
        if (this.classList.contains("shelf-section-header")) {
          return makeRect(150, 40, 1088, 40);
        }
        if (this.classList.contains("shelf-subfilter-bar")) {
          return makeRect(120, 40, 1088, 30);
        }
        if (this.classList.contains("release-card") || this.hasAttribute("data-transition-cover")) {
          return makeRect(140 + baseOffset, 66, 198, 198);
        }
        return makeRect(140, 40, 200, 40);
      });

    try {
      const { container } = render(
        <CollectionPage
          items={GROUPED_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={onSelect}
          onPrepareTransition={onPrepare}
          onOpenInbox={vi.fn()}
        />,
      );

      const stage = screen.getByTestId("collection-shelf-stage");
      expect(stage.dataset.shelfTransitioning).toBe("false");

      await user.click(screen.getByRole("button", { name: "By Franchise" }));

      expect(stage.dataset.shelfTransitioning).toBe("true");
      expect(container.querySelectorAll(".shelf-outgoing-overlay").length).toBeGreaterThan(0);

      // Matched plank 0 moved from 337 -> 447 (dy = -110px)
      const plankAnim = animMock.records.find(
        (r) =>
          r.el.classList.contains("walnut-shelf-block") &&
          !r.cancelled &&
          r.keyframes[0]?.transform === "translate3d(0, -110px, 0)",
      );
      expect(plankAnim).toBeDefined();

      // Ghost clones must never expose data-release-card
      expect(container.querySelectorAll(".shelf-outgoing-overlay [data-release-card]").length).toBe(0);

      // Both sleeve and caption clicks are blocked during flight
      const sleeve = container.querySelector('[data-release-card="1"]') as HTMLButtonElement;
      const caption = container.querySelector(".shelf-caption-btn") as HTMLButtonElement;
      expect(sleeve.getAttribute("aria-disabled")).toBe("true");
      expect(sleeve.getAttribute("tabindex")).toBe("-1");
      expect(caption.getAttribute("aria-disabled")).toBe("true");
      sleeve.click();
      caption.click();
      expect(onSelect).not.toHaveBeenCalled();
      expect(onPrepare).not.toHaveBeenCalled();

      // Completing animations unlocks interaction and removes all ghost overlays
      await animMock.finishAll();
      expect(stage.dataset.shelfTransitioning).toBe("false");
      expect(container.querySelectorAll(".shelf-outgoing-overlay").length).toBe(0);
      expect(container.querySelectorAll(".shelf-stage-ghosts").length).toBe(0);

      const unlockedSleeve = container.querySelector('[data-release-card="1"]') as HTMLButtonElement;
      expect(unlockedSleeve.getAttribute("aria-disabled")).toBeNull();
      await user.click(unlockedSleeve);
      expect(onPrepare).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(1);
    } finally {
      rectSpy.mockRestore();
      animMock.restore();
    }
  });

  it("handles rapid re-clicks cleanly with zero orphan ghost nodes", async () => {
    installMatchMedia(false);
    const animMock = installAnimateMock();
    const user = userEvent.setup();
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === "collection-shelf-stage") {
          return makeRect(100, 40, 1088, 700);
        }
        return makeRect(160, 66, 198, 198);
      });

    try {
      const { container } = render(
        <CollectionPage
          items={GROUPED_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />,
      );

      await user.click(screen.getByRole("button", { name: "By Franchise" }));
      await user.click(screen.getByRole("button", { name: "By Artist" }));
      await user.click(screen.getByRole("button", { name: "All" }));

      expect(screen.getByTestId("collection-shelf-stage").dataset.shelfTransitioning).toBe("true");
      await animMock.finishAll();

      expect(screen.getByTestId("collection-shelf-stage").dataset.shelfTransitioning).toBe("false");
      expect(container.querySelectorAll(".shelf-outgoing-overlay").length).toBe(0);
      expect(container.querySelectorAll(".shelf-stage-ghosts").length).toBe(0);
    } finally {
      rectSpy.mockRestore();
      animMock.restore();
    }
  });

  it("bypasses shelf animations and click-lock under prefers-reduced-motion", async () => {
    installMatchMedia(true);
    const animMock = installAnimateMock();
    const user = userEvent.setup();

    try {
      const { container } = render(
        <CollectionPage
          items={GROUPED_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />,
      );

      await user.click(screen.getByRole("button", { name: "By Franchise" }));
      expect(screen.getByTestId("collection-shelf-stage").dataset.shelfTransitioning).toBe("false");
      expect(container.querySelectorAll(".shelf-outgoing-overlay").length).toBe(0);
      expect(container.querySelectorAll(".shelf-stage-ghosts").length).toBe(0);
      expect(animMock.records.length).toBe(0);
    } finally {
      animMock.restore();
    }
  });

  it("batches all getBoundingClientRect reads before any live DOM mutations in runShelfTransition (F-09)", async () => {
    window.localStorage.clear();
    installMatchMedia(false);
    const animMock = installAnimateMock();
    const user = userEvent.setup();
    const events: string[] = [];

    const origAppendChild = Node.prototype.appendChild;
    const appendSpy = vi.spyOn(Node.prototype, "appendChild").mockImplementation(function <T extends Node>(
      this: Node,
      child: T,
    ): T {
      if (
        child instanceof HTMLElement &&
        (child.classList.contains("shelf-outgoing-overlay") ||
          child.classList.contains("shelf-stage-ghosts"))
      ) {
        events.push(`write:${child.className}`);
      }
      return origAppendChild.call(this, child) as T;
    });

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (events.length > 0 && this.closest('[data-testid="collection-shelf-stage"]')) {
          events.push(`read:${this.className || this.tagName}`);
        }
        if (this.dataset.testid === "collection-shelf-stage") {
          return makeRect(120, 40, 1088, 900);
        }
        if (this.classList.contains("walnut-shelf-block")) {
          return makeRect(140, 40, 1088, 260);
        }
        if (this.classList.contains("walnut-plank")) {
          return makeRect(337, 40, 1088, 16);
        }
        return makeRect(140, 66, 198, 198);
      });

    try {
      render(
        <CollectionPage
          items={GROUPED_ITEMS}
          facets={FACETS}
          stats={null}
          inboxCount={0}
          loading={false}
          onSelectRelease={vi.fn()}
          onOpenInbox={vi.fn()}
        />,
      );

      events.length = 0;
      await user.click(screen.getByRole("button", { name: "By Franchise" }));

      // Once runShelfTransition starts writing overlays/ghosts, ZERO getBoundingClientRect reads may follow.
      const firstWriteIdx = events.findIndex((e) => e.startsWith("write:"));
      expect(firstWriteIdx).toBeGreaterThanOrEqual(0);
      const readsAfterWrite = events.slice(firstWriteIdx).filter((e) => e.startsWith("read:"));
      expect(readsAfterWrite).toEqual([]);

      await animMock.finishAll();
    } finally {
      appendSpy.mockRestore();
      rectSpy.mockRestore();
      animMock.restore();
    }
  });
});
