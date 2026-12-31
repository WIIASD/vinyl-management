import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelPendingReleaseReveal,
  computeRevealScrollTop,
  findReleaseCardInSafeViewport,
  findVisibleReleaseOrigin,
  getSafeScrollBounds,
  prepareTransitionFromElement,
  revealAndSelectRelease,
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

function stubReducedMotion(matches: boolean): void {
  vi.stubGlobal("matchMedia", () => ({
    matches,
    media: "(prefers-reduced-motion: reduce)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function buildShelfDom(options?: {
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  withUtilityBar?: boolean;
}) {
  const scrollEl = document.createElement("div");
  scrollEl.className = "app-scroll";
  Object.defineProperty(scrollEl, "scrollTop", {
    configurable: true,
    writable: true,
    value: options?.scrollTop ?? 200,
  });
  Object.defineProperty(scrollEl, "scrollHeight", {
    configurable: true,
    value: options?.scrollHeight ?? 1400,
  });
  Object.defineProperty(scrollEl, "clientHeight", {
    configurable: true,
    value: options?.clientHeight ?? 700,
  });

  let utilityBar: HTMLElement | null = null;
  if (options?.withUtilityBar !== false) {
    utilityBar = document.createElement("div");
    utilityBar.dataset.testid = "collection-utility-bar";
    scrollEl.appendChild(utilityBar);
  }

  const cardEl = document.createElement("button");
  cardEl.dataset.releaseCard = "42";
  const coverEl = document.createElement("div");
  coverEl.dataset.transitionCover = "";
  cardEl.appendChild(coverEl);
  scrollEl.appendChild(cardEl);
  document.body.appendChild(scrollEl);

  return { scrollEl, utilityBar, cardEl, coverEl };
}

describe("transitionOrigin safe viewport helpers", () => {
  beforeEach(() => {
    stubReducedMotion(false);
    document.body.innerHTML = "";
  });

  afterEach(() => {
    cancelPendingReleaseReveal();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("getSafeScrollBounds accounts for the sticky utility bar and 12px padding", () => {
    const { scrollEl, utilityBar } = buildShelfDom();
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 836));
    vi.spyOn(utilityBar!, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 56));

    expect(getSafeScrollBounds(scrollEl)).toEqual({ top: 132, bottom: 888 });
  });

  it("computeRevealScrollTop returns null when clear, decreases scrollTop when hidden behind sticky bar, and increases when clipped at bottom", () => {
    const { scrollEl, utilityBar, coverEl } = buildShelfDom({
      scrollTop: 300,
      scrollHeight: 1600,
      clientHeight: 836,
    });
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 836));
    vi.spyOn(utilityBar!, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 56));

    // safeTop = 132, safeBottom = 888
    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(200, 100, 180, 180));
    expect(computeRevealScrollTop(scrollEl, coverEl)).toBeNull();

    // Top half hidden behind sticky bar (cover top = 60, bottom = 240)
    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(60, 100, 180, 180));
    expect(computeRevealScrollTop(scrollEl, coverEl)).toBe(300 + (60 - 132) - 4);

    // Bottom clipped (cover top = 760, bottom = 940)
    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(760, 100, 180, 180));
    expect(computeRevealScrollTop(scrollEl, coverEl)).toBe(300 + (940 - 888) + 4);
  });

  it("revealAndSelectRelease fires synchronously when clear or under reduced motion", () => {
    const { scrollEl, utilityBar, cardEl, coverEl } = buildShelfDom({ scrollTop: 200 });
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 836));
    vi.spyOn(utilityBar!, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 56));
    vi.spyOn(cardEl, "getBoundingClientRect").mockReturnValue(makeRect(200, 100, 180, 180));
    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(200, 100, 180, 180));

    const onPrepare = vi.fn();
    const onSelect = vi.fn();
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");

    revealAndSelectRelease(cardEl, 42, onPrepare, onSelect);
    expect(rafSpy).not.toHaveBeenCalled();
    expect(onPrepare).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(42);
    expect(onPrepare.mock.invocationCallOrder[0]).toBeLessThan(onSelect.mock.invocationCallOrder[0]);

    // Half-hidden under reduced motion also fires synchronously
    onPrepare.mockClear();
    onSelect.mockClear();
    stubReducedMotion(true);
    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(70, 100, 180, 180));
    revealAndSelectRelease(cardEl, 42, onPrepare, onSelect);
    expect(rafSpy).not.toHaveBeenCalled();
    expect(onPrepare).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(42);
  });

  it("revealAndSelectRelease animates scrollTop first and re-measures freshly revealed rect", () => {
    const initialScrollTop = 300;
    const { scrollEl, utilityBar, cardEl, coverEl } = buildShelfDom({
      scrollTop: initialScrollTop,
    });
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 836));
    vi.spyOn(utilityBar!, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 56));

    // Geometry moves dynamically as scrollEl.scrollTop changes (just like real layout)
    vi.spyOn(cardEl, "getBoundingClientRect").mockImplementation(() =>
      makeRect(60 + (initialScrollTop - scrollEl.scrollTop), 100, 180, 180),
    );
    vi.spyOn(coverEl, "getBoundingClientRect").mockImplementation(() =>
      makeRect(60 + (initialScrollTop - scrollEl.scrollTop), 100, 180, 180),
    );

    const frames: FrameRequestCallback[] = [];
    let nextId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return nextId++;
    });

    const onPrepare = vi.fn();
    const onSelect = vi.fn();

    revealAndSelectRelease(cardEl, 42, onPrepare, onSelect);
    expect(onPrepare).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();

    // Frame 0 establishes start time
    frames.shift()!(1000);
    expect(onPrepare).not.toHaveBeenCalled();
    expect(scrollEl.scrollTop).toBe(300);

    // Mid-flight frame moves scrollTop partway toward target (224)
    frames.shift()!(1050);
    expect(scrollEl.scrollTop).toBeLessThan(300);
    expect(scrollEl.scrollTop).toBeGreaterThan(224);
    expect(onPrepare).not.toHaveBeenCalled();

    // Final frame snaps to targetTop (224), re-measures cover top = 136 (>= safeTop 132), and calls onSelect
    frames.shift()!(1250);
    expect(scrollEl.scrollTop).toBe(224);
    expect(onPrepare).toHaveBeenCalledTimes(1);
    expect(onPrepare).toHaveBeenCalledWith({
      releaseId: 42,
      cardRect: { top: 136, left: 100, width: 180, height: 180 },
      coverRect: { top: 136, left: 100, width: 180, height: 180 },
    });
    expect(onSelect).toHaveBeenCalledWith(42);
    expect(onPrepare.mock.invocationCallOrder[0]).toBeLessThan(onSelect.mock.invocationCallOrder[0]);
  });

  it("findReleaseCardInSafeViewport adjusts scrollTop synchronously on Close when card is half-hidden", () => {
    const initialScrollTop = 300;
    const { scrollEl, utilityBar, cardEl, coverEl } = buildShelfDom({
      scrollTop: initialScrollTop,
    });
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 836));
    vi.spyOn(utilityBar!, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 56));
    vi.spyOn(coverEl, "getBoundingClientRect").mockImplementation(() =>
      makeRect(70 + (initialScrollTop - scrollEl.scrollTop), 100, 180, 180),
    );

    const found = findReleaseCardInSafeViewport(scrollEl, 42, true);
    expect(found).toBe(cardEl);
    expect(scrollEl.scrollTop).toBe(300 + (70 - 132) - 4);
    expect(coverEl.getBoundingClientRect().top).toBe(136);
  });

  it("findVisibleReleaseOrigin excludes covers overlapping the sticky utility bar", () => {
    const { scrollEl, utilityBar, cardEl, coverEl } = buildShelfDom({ scrollTop: 300 });
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 836));
    vi.spyOn(utilityBar!, "getBoundingClientRect").mockReturnValue(makeRect(64, 0, 1280, 56));
    vi.spyOn(cardEl, "getBoundingClientRect").mockReturnValue(makeRect(90, 100, 180, 180));
    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(90, 100, 180, 180));

    // Inside scrollRect (64..900) but overlapping sticky bar (bottom 120, safeTop 132)
    expect(findVisibleReleaseOrigin(42, scrollEl, scrollEl)).toBeNull();

    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(160, 100, 180, 180));
    expect(findVisibleReleaseOrigin(42, scrollEl, scrollEl)).toEqual({
      releaseId: 42,
      cardRect: { top: 90, left: 100, width: 180, height: 180 },
      coverRect: { top: 160, left: 100, width: 180, height: 180 },
    });
  });

  it("prepareTransitionFromElement accepts a cover element directly and ignores hidden or offscreen-parked cards", () => {
    const onPrepare = vi.fn();
    const cardEl = document.createElement("div");
    const coverEl = document.createElement("div");
    coverEl.dataset.transitionCover = "";
    cardEl.appendChild(coverEl);
    document.body.appendChild(cardEl);

    vi.spyOn(cardEl, "getBoundingClientRect").mockReturnValue(makeRect(100, 120, 200, 80));
    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(108, 128, 56, 56));

    // Works when passed [data-transition-cover] directly
    prepareTransitionFromElement(coverEl, 77, onPrepare);
    expect(onPrepare).toHaveBeenCalledTimes(1);
    expect(onPrepare).toHaveBeenLastCalledWith({
      releaseId: 77,
      cardRect: { top: 108, left: 128, width: 56, height: 56 },
      coverRect: { top: 108, left: 128, width: 56, height: 56 },
    });

    // Ignores visibility: hidden card
    onPrepare.mockClear();
    cardEl.style.visibility = "hidden";
    prepareTransitionFromElement(cardEl, 77, onPrepare);
    expect(onPrepare).not.toHaveBeenCalled();

    // Ignores opacity: 0 card
    cardEl.style.visibility = "visible";
    cardEl.style.opacity = "0";
    prepareTransitionFromElement(cardEl, 77, onPrepare);
    expect(onPrepare).not.toHaveBeenCalled();

    // Ignores -9999px parked floating card
    cardEl.style.opacity = "1";
    vi.spyOn(cardEl, "getBoundingClientRect").mockReturnValue(makeRect(-9999, -9999, 288, 56));
    vi.spyOn(coverEl, "getBoundingClientRect").mockReturnValue(makeRect(-9991, -9991, 36, 36));
    prepareTransitionFromElement(cardEl, 77, onPrepare);
    expect(onPrepare).not.toHaveBeenCalled();
  });

  it("findReleaseCardInSafeViewport skips 0x0 desktop duplicates and returns null when only hidden/parked candidates exist", () => {
    const scrollEl = document.createElement("div");
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 390, 844));

    const desktopHidden = document.createElement("aside");
    desktopHidden.dataset.releaseCard = "99";
    const desktopCover = document.createElement("div");
    desktopCover.dataset.transitionCover = "";
    desktopHidden.appendChild(desktopCover);
    vi.spyOn(desktopCover, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 0, 0));

    const mobileDock = document.createElement("div");
    mobileDock.dataset.releaseCard = "99";
    const mobileCover = document.createElement("div");
    mobileCover.dataset.transitionCover = "";
    mobileDock.appendChild(mobileCover);
    vi.spyOn(mobileCover, "getBoundingClientRect").mockReturnValue(makeRect(520, 16, 48, 48));

    scrollEl.appendChild(desktopHidden);
    scrollEl.appendChild(mobileDock);
    document.body.appendChild(scrollEl);

    expect(findReleaseCardInSafeViewport(scrollEl, 99, true)).toBe(mobileDock);

    // When all candidates are visibility: hidden or offscreen-parked, return null
    desktopHidden.style.visibility = "hidden";
    mobileDock.style.visibility = "hidden";
    expect(findReleaseCardInSafeViewport(scrollEl, 99, true)).toBeNull();

    mobileDock.style.visibility = "visible";
    vi.spyOn(mobileCover, "getBoundingClientRect").mockReturnValue(makeRect(-9999, -9999, 48, 48));
    expect(findReleaseCardInSafeViewport(scrollEl, 99, true)).toBeNull();
    expect(findVisibleReleaseOrigin(99, scrollEl, scrollEl)).toBeNull();
  });
});
