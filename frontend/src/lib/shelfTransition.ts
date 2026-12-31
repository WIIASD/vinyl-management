import type { CollectionGroupMode } from "../types";

export type ShelfGroupDirection = 1 | -1;

export const GROUP_ORDER: readonly CollectionGroupMode[] = ["none", "series", "artist"];

export const SWEEP_DUR = 520;
export const SWEEP_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
export const CAPTION_OUT_DUR = 130;
export const CAPTION_IN_DELAY = 210;
export const CAPTION_IN_DUR = 280;
export const HEADER_OUT_DUR = 170;
export const HEADER_IN_DELAY = 165;
export const HEADER_IN_DUR = 300;
export const SAFETY_TIMEOUT_MS = 740;
const HEADER_IN_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const MAX_SNAPSHOT_BLOCKS = 8;

export interface RowSweepInput {
  dir: ShelfGroupDirection;
  stageWidth: number;
  outLeft: number;
  outRight: number;
  outCount: number;
  inLeft: number;
  inRight: number;
  inCount: number;
  rowIdx: number;
}

export interface RowSweepMetrics {
  outShifts: number[];
  inShifts: number[];
  outDelays: number[];
  inDelays: number[];
  captionOutShift: number;
  captionInShift: number;
  rowDelay: number;
}

interface CapturedCardState {
  transform: string;
  opacity: string;
}

interface CapturedShelfBlock {
  blockRect: DOMRect;
  plankRect: DOMRect;
  rowHeight: number;
  rowLeft: number;
  rowRight: number;
  shelfCols: string;
  rowClone: HTMLElement;
  plankClone: HTMLElement | null;
  captionsClone: HTMLElement | null;
  cardStates: CapturedCardState[];
  captionStates: CapturedCardState[];
}

interface CapturedFloatingElement {
  rect: DOMRect;
  clone: HTMLElement;
  transform: string;
  opacity: string;
}

export interface ShelfTransitionSnapshot {
  dir: ShelfGroupDirection;
  stageRect: DOMRect;
  vpTop: number;
  vpBottom: number;
  vpHeight: number;
  blocks: CapturedShelfBlock[];
  headers: CapturedFloatingElement[];
  subfilterBar: CapturedFloatingElement | null;
}

export interface ShelfTransitionHandle {
  cancel: () => void;
}

export function getGroupDirection(
  from: CollectionGroupMode,
  to: CollectionGroupMode,
): ShelfGroupDirection {
  const fromIdx = GROUP_ORDER.indexOf(from);
  const toIdx = GROUP_ORDER.indexOf(to);
  return toIdx >= fromIdx ? 1 : -1;
}

export function computeRowSweepMetrics({
  dir,
  stageWidth,
  outLeft,
  outRight,
  outCount,
  inLeft,
  inRight,
  inCount,
  rowIdx,
}: RowSweepInput): RowSweepMetrics {
  const safeOutCount = Math.max(0, outCount);
  const safeInCount = Math.max(0, inCount);
  const safeStageWidth = Math.max(1, stageWidth);
  const rowDelay = Math.min(Math.max(0, rowIdx), 3) * 18;
  const gap = Math.round(Math.max(56, Math.min(96, safeStageWidth * 0.08)));
  const collapseStep = Math.round(Math.max(8, Math.min(26, safeStageWidth * 0.024)));
  const fanStep = Math.round(Math.max(8, Math.min(24, safeStageWidth * 0.022)));

  const outShifts: number[] = [];
  const inShifts: number[] = [];
  const outDelays: number[] = [];
  const inDelays: number[] = [];

  if (dir === 1) {
    const inTravel =
      safeInCount > 0
        ? Math.max(
            safeStageWidth - inLeft + 24,
            safeOutCount > 0 ? outRight - inLeft + gap : 0,
          )
        : 0;
    const outTravel =
      safeOutCount > 0
        ? Math.max(outRight + 32, safeInCount > 0 ? inTravel : safeStageWidth * 0.85)
        : 0;
    for (let i = 0; i < safeOutCount; i += 1) {
      outShifts.push(-Math.round(outTravel + i * collapseStep));
      outDelays.push(rowDelay);
    }
    for (let i = 0; i < safeInCount; i += 1) {
      inShifts.push(Math.round(inTravel + i * fanStep));
      inDelays.push(rowDelay + 12 + i * 16);
    }
  } else {
    const inTravel =
      safeInCount > 0
        ? Math.max(
            inRight + 24,
            safeOutCount > 0 ? inRight - outLeft + gap : 0,
          )
        : 0;
    const outTravel =
      safeOutCount > 0
        ? Math.max(
            safeStageWidth - outLeft + 32,
            safeInCount > 0 ? inTravel : safeStageWidth * 0.85,
          )
        : 0;
    for (let i = 0; i < safeOutCount; i += 1) {
      const collapseIdx = safeOutCount - 1 - i;
      outShifts.push(Math.round(outTravel + collapseIdx * collapseStep));
      outDelays.push(rowDelay);
    }
    for (let i = 0; i < safeInCount; i += 1) {
      const leadIdx = safeInCount - 1 - i;
      inShifts.push(-Math.round(inTravel + leadIdx * fanStep));
      inDelays.push(rowDelay + 12 + leadIdx * 16);
    }
  }

  return {
    outShifts,
    inShifts,
    outDelays,
    inDelays,
    captionOutShift: -dir * 36,
    captionInShift: dir * 24,
    rowDelay,
  };
}

function getViewportBounds(stageEl: HTMLElement): {
  vpTop: number;
  vpBottom: number;
  vpHeight: number;
} {
  const scrollEl = stageEl.closest<HTMLElement>(".app-scroll");
  if (scrollEl) {
    const sr = scrollEl.getBoundingClientRect();
    const h = sr.height || window.innerHeight || 800;
    return { vpTop: sr.top - 180, vpBottom: sr.bottom + 260, vpHeight: h };
  }
  const h = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
  return { vpTop: -180, vpBottom: h + 260, vpHeight: h };
}

function isInViewport(rect: DOMRect, vpTop: number, vpBottom: number): boolean {
  return rect.bottom >= vpTop && rect.top <= vpBottom;
}

function readLiveState(el: HTMLElement): CapturedCardState {
  const cs = window.getComputedStyle(el);
  const rawTransform = cs.transform;
  const rawOpacity = cs.opacity;
  return {
    transform:
      rawTransform && rawTransform !== "none" ? rawTransform : "translate3d(0, 0, 0) scale(1)",
    opacity: rawOpacity !== "" ? rawOpacity : "1",
  };
}

function sanitizeGhostClone(root: HTMLElement): HTMLElement {
  const nodes: HTMLElement[] = [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))];
  for (const node of nodes) {
    node.removeAttribute("data-release-card");
    node.removeAttribute("data-transition-cover");
    node.removeAttribute("data-transition-cover-media");
    node.removeAttribute("id");
    node.setAttribute("aria-hidden", "true");
    if (
      node.tagName === "BUTTON" ||
      node.tagName === "A" ||
      node.tagName === "INPUT" ||
      node.tagName === "SELECT" ||
      node.tagName === "TEXTAREA"
    ) {
      node.tabIndex = -1;
    }
    if (node.tagName === "IMG") {
      node.setAttribute("loading", "eager");
      node.setAttribute("decoding", "sync");
    }
  }
  root.style.pointerEvents = "none";
  return root;
}

function queryRealShelfBlocks(stageEl: HTMLElement): HTMLElement[] {
  return Array.from(stageEl.querySelectorAll<HTMLElement>(".walnut-shelf-block")).filter(
    (el) => !el.closest(".shelf-stage-ghosts") && !el.closest(".shelf-outgoing-overlay"),
  );
}

function queryRealHeaders(stageEl: HTMLElement): HTMLElement[] {
  return Array.from(stageEl.querySelectorAll<HTMLElement>(".shelf-section-header")).filter(
    (el) => !el.closest(".shelf-stage-ghosts") && !el.closest(".shelf-outgoing-overlay"),
  );
}

function queryRealSubfilterBar(stageEl: HTMLElement): HTMLElement | null {
  const found = Array.from(stageEl.querySelectorAll<HTMLElement>(".shelf-subfilter-bar")).find(
    (el) => !el.closest(".shelf-stage-ghosts") && !el.closest(".shelf-outgoing-overlay"),
  );
  return found ?? null;
}

function getRowHorizontalExtent(
  rowEl: HTMLElement,
  blockLeft: number,
  fallbackWidth: number,
): { rowLeft: number; rowRight: number; cards: HTMLElement[] } {
  const cards = Array.from(rowEl.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement,
  );
  if (cards.length === 0) {
    return { rowLeft: 0, rowRight: fallbackWidth, cards: [] };
  }
  let minLeft = Infinity;
  let maxRight = -Infinity;
  for (const card of cards) {
    const r = card.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) continue;
    minLeft = Math.min(minLeft, r.left - blockLeft);
    maxRight = Math.max(maxRight, r.right - blockLeft);
  }
  if (!Number.isFinite(minLeft) || !Number.isFinite(maxRight)) {
    return { rowLeft: 0, rowRight: fallbackWidth, cards };
  }
  return { rowLeft: minLeft, rowRight: maxRight, cards };
}

export function captureShelfSnapshot(
  stageEl: HTMLElement,
  dir: ShelfGroupDirection,
): ShelfTransitionSnapshot | null {
  const stageRect = stageEl.getBoundingClientRect();
  if (stageRect.width <= 0) return null;

  const { vpTop, vpBottom, vpHeight } = getViewportBounds(stageEl);
  const blocks: CapturedShelfBlock[] = [];

  for (const blockEl of queryRealShelfBlocks(stageEl)) {
    if (blocks.length >= MAX_SNAPSHOT_BLOCKS) break;
    const blockRect = blockEl.getBoundingClientRect();
    if (!isInViewport(blockRect, vpTop, vpBottom)) continue;

    const rowEl = blockEl.querySelector<HTMLElement>(":scope > .shelf-row");
    const plankEl = blockEl.querySelector<HTMLElement>(":scope > .walnut-plank");
    const captionsEl = blockEl.querySelector<HTMLElement>(":scope > .shelf-captions");
    if (!rowEl || !plankEl) continue;

    const rowRect = rowEl.getBoundingClientRect();
    const plankRect = plankEl.getBoundingClientRect();
    const cs = window.getComputedStyle(blockEl);
    const shelfCols =
      cs.getPropertyValue("--shelf-cols").trim() ||
      blockEl.parentElement?.style.getPropertyValue("--shelf-cols").trim() ||
      "4";

    const { rowLeft, rowRight, cards } = getRowHorizontalExtent(
      rowEl,
      blockRect.left,
      blockRect.width,
    );
    const captionItems = captionsEl
      ? Array.from(captionsEl.children).filter(
          (child): child is HTMLElement => child instanceof HTMLElement,
        )
      : [];

    const rowClone = sanitizeGhostClone(rowEl.cloneNode(true) as HTMLElement);
    rowClone.style.setProperty("--shelf-cols", shelfCols);

    const plankClone = sanitizeGhostClone(plankEl.cloneNode(true) as HTMLElement);

    let captionsClone: HTMLElement | null = null;
    if (captionsEl) {
      captionsClone = sanitizeGhostClone(captionsEl.cloneNode(true) as HTMLElement);
      captionsClone.style.setProperty("--shelf-cols", shelfCols);
    }

    blocks.push({
      blockRect,
      plankRect,
      rowHeight: rowRect.height,
      rowLeft,
      rowRight,
      shelfCols,
      rowClone,
      plankClone,
      captionsClone,
      cardStates: cards.map(readLiveState),
      captionStates: captionItems.map(readLiveState),
    });
  }

  const headers: CapturedFloatingElement[] = [];
  for (const headerEl of queryRealHeaders(stageEl)) {
    const rect = headerEl.getBoundingClientRect();
    if (!isInViewport(rect, vpTop, vpBottom)) continue;
    const state = readLiveState(headerEl);
    headers.push({
      rect,
      clone: sanitizeGhostClone(headerEl.cloneNode(true) as HTMLElement),
      transform: state.transform,
      opacity: state.opacity,
    });
  }

  let subfilterBar: CapturedFloatingElement | null = null;
  const subEl = queryRealSubfilterBar(stageEl);
  if (subEl) {
    const rect = subEl.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      const state = readLiveState(subEl);
      subfilterBar = {
        rect,
        clone: sanitizeGhostClone(subEl.cloneNode(true) as HTMLElement),
        transform: state.transform,
        opacity: state.opacity,
      };
    }
  }

  if (blocks.length === 0 && headers.length === 0 && !subfilterBar) {
    return null;
  }

  return {
    dir,
    stageRect,
    vpTop,
    vpBottom,
    vpHeight,
    blocks,
    headers,
    subfilterBar,
  };
}

function forceEagerImages(root: HTMLElement): void {
  const imgs = root.querySelectorAll<HTMLImageElement>("img");
  imgs.forEach((img) => {
    img.loading = "eager";
    img.decoding = "sync";
  });
}

function parseOpacity(raw: string): number {
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 1;
}

function animateSafe(
  anims: Animation[],
  el: HTMLElement,
  keyframes: Keyframe[] | PropertyIndexedKeyframes,
  options: KeyframeAnimationOptions,
): void {
  if (typeof el.animate !== "function") return;
  const anim = el.animate(keyframes, options);
  if (anim) anims.push(anim);
}

export function runShelfTransition(
  stageEl: HTMLElement,
  snapshot: ShelfTransitionSnapshot,
  onComplete: () => void,
): ShelfTransitionHandle {
  if (typeof Element.prototype.animate !== "function") {
    onComplete();
    return { cancel: () => {} };
  }

  const { dir, vpTop, vpBottom, vpHeight } = snapshot;
  const stageRect = stageEl.getBoundingClientRect();
  const stageWidth = stageRect.width || snapshot.stageRect.width || 1;
  const anims: Animation[] = [];
  const createdNodes: HTMLElement[] = [];
  const modifiedBlocks: Array<{
    blockEl: HTMLElement;
    rowEl: HTMLElement | null;
    captionsEl: HTMLElement | null;
    prevZIndex: string;
  }> = [];

  let cleaned = false;
  let safetyTimer: number | null = null;
  const prevMinHeight = stageEl.style.minHeight;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (safetyTimer !== null) {
      window.clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    for (const anim of anims) {
      try {
        anim.cancel();
      } catch {
        // ignore already-finished animations
      }
    }
    for (const node of createdNodes) {
      node.remove();
    }
    for (const entry of modifiedBlocks) {
      entry.blockEl.classList.remove("shelf-block-transitioning");
      if (entry.rowEl) {
        entry.rowEl.classList.remove("shelf-track-masked");
        entry.rowEl.style.zIndex = entry.prevZIndex;
      }
      if (entry.captionsEl) {
        entry.captionsEl.classList.remove("shelf-track-masked");
      }
    }
    stageEl.style.minHeight = prevMinHeight;
  };

  const finishOnce = () => {
    if (cleaned) return;
    cleanup();
    onComplete();
  };

  // Phase 1: Pure read-only measurement pass (zero live DOM mutations before all geometric reads complete).
  const visibleNewBlocks: Array<{
    blockEl: HTMLElement;
    blockRect: DOMRect;
    plankEl: HTMLElement;
    plankRect: DOMRect;
    plankOffsetTop: number;
    plankHeight: number;
    rowEl: HTMLElement;
    rowLeft: number;
    rowRight: number;
    inCards: HTMLElement[];
    captionsEl: HTMLElement | null;
    inCaptions: HTMLElement[];
  }> = [];

  for (const blockEl of queryRealShelfBlocks(stageEl)) {
    if (visibleNewBlocks.length >= MAX_SNAPSHOT_BLOCKS) break;
    const blockRect = blockEl.getBoundingClientRect();
    if (!isInViewport(blockRect, vpTop, vpBottom)) continue;
    const rowEl = blockEl.querySelector<HTMLElement>(":scope > .shelf-row");
    const plankEl = blockEl.querySelector<HTMLElement>(":scope > .walnut-plank");
    if (!rowEl || !plankEl) continue;
    const plankRect = plankEl.getBoundingClientRect();
    const plankOffsetTop =
      plankRect.top !== 0 || blockRect.top !== 0
        ? plankRect.top - blockRect.top
        : plankEl.offsetTop;
    const plankHeight = plankRect.height || plankEl.offsetHeight || 16;
    const { rowLeft, rowRight, cards: inCards } = getRowHorizontalExtent(
      rowEl,
      blockRect.left,
      blockRect.width || stageWidth,
    );
    const captionsEl = blockEl.querySelector<HTMLElement>(":scope > .shelf-captions");
    const inCaptions = captionsEl
      ? Array.from(captionsEl.children).filter(
          (child): child is HTMLElement => child instanceof HTMLElement,
        )
      : [];
    visibleNewBlocks.push({
      blockEl,
      blockRect,
      plankEl,
      plankRect,
      plankOffsetTop,
      plankHeight,
      rowEl,
      rowLeft,
      rowRight,
      inCards,
      captionsEl,
      inCaptions,
    });
  }

  const visibleNewHeaders: HTMLElement[] = [];
  for (const headerEl of queryRealHeaders(stageEl)) {
    const rect = headerEl.getBoundingClientRect();
    if (isInViewport(rect, vpTop, vpBottom)) {
      visibleNewHeaders.push(headerEl);
    }
  }
  const newSubEl = queryRealSubfilterBar(stageEl);
  const emptyStateEls = Array.from(stageEl.querySelectorAll<HTMLElement>(".shelf-empty-state"));
  const footerBlockEls = Array.from(stageEl.querySelectorAll<HTMLElement>(".shelf-footer-block"));

  // Phase 2: Pure DOM mutation & WAAPI launch pass (zero layout reads below this line).
  for (const newB of visibleNewBlocks) {
    forceEagerImages(newB.rowEl);
  }

  // Match contiguous leading shelf blocks whose plank vertical displacement stays within clamp
  let matchedCount = 0;
  const maxPairs = Math.min(snapshot.blocks.length, visibleNewBlocks.length);
  for (let k = 0; k < maxPairs; k += 1) {
    const dy = snapshot.blocks[k].plankRect.top - visibleNewBlocks[k].plankRect.top;
    if (Math.abs(dy) > vpHeight * 0.85) break;
    matchedCount += 1;
  }

  // Animate matched blocks: walnut plank + incoming + outgoing ride together
  for (let k = 0; k < matchedCount; k += 1) {
    const oldB = snapshot.blocks[k];
    const newB = visibleNewBlocks[k];
    const dy = oldB.plankRect.top - newB.plankRect.top;
    const plankOffsetTop = newB.plankOffsetTop;
    const plankBottom = plankOffsetTop + newB.plankHeight;

    const prevZIndex = newB.rowEl.style.zIndex;
    modifiedBlocks.push({
      blockEl: newB.blockEl,
      rowEl: newB.rowEl,
      captionsEl: newB.captionsEl,
      prevZIndex,
    });

    newB.blockEl.classList.add("shelf-block-transitioning");
    newB.rowEl.classList.add("shelf-track-masked");
    newB.rowEl.style.zIndex = "3";
    newB.captionsEl?.classList.add("shelf-track-masked");

    if (Math.abs(dy) >= 0.5) {
      animateSafe(
        anims,
        newB.blockEl,
        [
          { transform: `translate3d(0, ${Math.round(dy)}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ],
        {
          duration: SWEEP_DUR,
          delay: Math.min(k, 3) * 16,
          easing: SWEEP_EASE,
          fill: "both",
        },
      );
    }

    // Outgoing overlay anchored inside the moving walnut shelf block
    const overlay = document.createElement("div");
    overlay.className = "shelf-outgoing-overlay";
    overlay.setAttribute("aria-hidden", "true");

    oldB.rowClone.classList.add("shelf-track-masked");
    oldB.rowClone.style.position = "absolute";
    oldB.rowClone.style.left = "0";
    oldB.rowClone.style.right = "0";
    oldB.rowClone.style.top = `${Math.round(plankOffsetTop - oldB.rowHeight + 1)}px`;
    overlay.appendChild(oldB.rowClone);

    if (oldB.captionsClone) {
      oldB.captionsClone.classList.add("shelf-track-masked");
      oldB.captionsClone.style.position = "absolute";
      oldB.captionsClone.style.left = "0";
      oldB.captionsClone.style.right = "0";
      oldB.captionsClone.style.top = `${Math.round(plankBottom)}px`;
      overlay.appendChild(oldB.captionsClone);
    }

    newB.blockEl.appendChild(overlay);
    createdNodes.push(overlay);

    const outCards = Array.from(oldB.rowClone.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement,
    );
    const inCards = newB.inCards;
    const metrics = computeRowSweepMetrics({
      dir,
      stageWidth,
      outLeft: oldB.rowLeft,
      outRight: oldB.rowRight,
      outCount: outCards.length,
      inLeft: newB.rowLeft,
      inRight: newB.rowRight,
      inCount: inCards.length,
      rowIdx: k,
    });

    outCards.forEach((card, i) => {
      const start = oldB.cardStates[i] ?? {
        transform: "translate3d(0, 0, 0) scale(1)",
        opacity: "1",
      };
      const startOpacity = parseOpacity(start.opacity);
      animateSafe(
        anims,
        card,
        [
          { transform: start.transform, opacity: startOpacity, offset: 0 },
          { opacity: Math.min(1, startOpacity), offset: 0.42 },
          { opacity: 0, offset: 0.85 },
          {
            transform: `translate3d(${metrics.outShifts[i]}px, 0, 0) scale(0.96)`,
            opacity: 0,
            offset: 1,
          },
        ],
        {
          duration: SWEEP_DUR,
          delay: metrics.outDelays[i],
          easing: SWEEP_EASE,
          fill: "both",
        },
      );
    });

    if (oldB.captionsClone) {
      const outCaptions = Array.from(oldB.captionsClone.children).filter(
        (child): child is HTMLElement => child instanceof HTMLElement,
      );
      outCaptions.forEach((cap, i) => {
        const start = oldB.captionStates[i] ?? {
          transform: "translate3d(0, 0, 0) scale(1)",
          opacity: "1",
        };
        animateSafe(
          anims,
          cap,
          [
            { transform: start.transform, opacity: parseOpacity(start.opacity) },
            {
              transform: `translate3d(${metrics.captionOutShift}px, 0, 0)`,
              opacity: 0,
            },
          ],
          {
            duration: CAPTION_OUT_DUR,
            delay: metrics.rowDelay,
            easing: "cubic-bezier(0.4, 0, 0.2, 1)",
            fill: "both",
          },
        );
      });
    }

    inCards.forEach((card, i) => {
      animateSafe(
        anims,
        card,
        [
          {
            transform: `translate3d(${metrics.inShifts[i]}px, 0, 0) scale(0.97)`,
            opacity: 0,
            offset: 0,
          },
          { opacity: 1, offset: 0.18 },
          { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, offset: 1 },
        ],
        {
          duration: SWEEP_DUR,
          delay: metrics.inDelays[i],
          easing: SWEEP_EASE,
          fill: "both",
        },
      );
    });

    if (newB.inCaptions.length > 0) {
      const inCaptions = newB.inCaptions;
      inCaptions.forEach((cap, i) => {
        const leadIdx = dir === 1 ? i : Math.max(0, inCaptions.length - 1 - i);
        animateSafe(
          anims,
          cap,
          [
            { transform: `translate3d(${metrics.captionInShift}px, 0, 0)`, opacity: 0 },
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
          ],
          {
            duration: CAPTION_IN_DUR,
            delay: CAPTION_IN_DELAY + metrics.rowDelay + leadIdx * 18,
            easing: HEADER_IN_EASE,
            fill: "both",
          },
        );
      });
    }
  }

  // Unmatched new blocks glide up and sweep in from +dir
  for (let k = matchedCount; k < visibleNewBlocks.length; k += 1) {
    const newB = visibleNewBlocks[k];
    const prevZIndex = newB.rowEl.style.zIndex;
    modifiedBlocks.push({
      blockEl: newB.blockEl,
      rowEl: newB.rowEl,
      captionsEl: newB.captionsEl,
      prevZIndex,
    });

    newB.blockEl.classList.add("shelf-block-transitioning");
    newB.rowEl.classList.add("shelf-track-masked");
    newB.rowEl.style.zIndex = "3";
    newB.captionsEl?.classList.add("shelf-track-masked");

    const extraIdx = k - matchedCount;
    animateSafe(
      anims,
      newB.plankEl,
      [
        { transform: "translate3d(0, 18px, 0)", opacity: 0 },
        { transform: "translate3d(0, 0, 0)", opacity: 1 },
      ],
      {
        duration: 420,
        delay: 40 + extraIdx * 30,
        easing: SWEEP_EASE,
        fill: "both",
      },
    );

    const inCards = newB.inCards;
    const inMetrics = computeRowSweepMetrics({
      dir,
      stageWidth,
      outLeft: stageWidth,
      outRight: 0,
      outCount: 0,
      inLeft: newB.rowLeft,
      inRight: newB.rowRight,
      inCount: inCards.length,
      rowIdx: k,
    });

    inCards.forEach((card, i) => {
      animateSafe(
        anims,
        card,
        [
          {
            transform: `translate3d(${inMetrics.inShifts[i]}px, 0, 0) scale(0.97)`,
            opacity: 0,
            offset: 0,
          },
          { opacity: 1, offset: 0.18 },
          { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, offset: 1 },
        ],
        {
          duration: SWEEP_DUR,
          delay: inMetrics.inDelays[i],
          easing: SWEEP_EASE,
          fill: "both",
        },
      );
    });

    if (newB.inCaptions.length > 0) {
      const inCaptions = newB.inCaptions;
      inCaptions.forEach((cap, i) => {
        const leadIdx = dir === 1 ? i : Math.max(0, inCaptions.length - 1 - i);
        animateSafe(
          anims,
          cap,
          [
            { transform: `translate3d(${inMetrics.captionInShift}px, 0, 0)`, opacity: 0 },
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
          ],
          {
            duration: CAPTION_IN_DUR,
            delay: CAPTION_IN_DELAY + inMetrics.rowDelay + leadIdx * 18,
            easing: HEADER_IN_EASE,
            fill: "both",
          },
        );
      });
    }
  }

  // Stage-level ghosts for unmatched old blocks, old headers, and old sub-filter bar
  const hasStageGhosts =
    matchedCount < snapshot.blocks.length ||
    snapshot.headers.length > 0 ||
    snapshot.subfilterBar !== null;

  if (hasStageGhosts) {
    const ghostLayer = document.createElement("div");
    ghostLayer.className = "shelf-stage-ghosts";
    ghostLayer.setAttribute("aria-hidden", "true");
    let maxGhostBottom = stageRect.height;

    for (let k = matchedCount; k < snapshot.blocks.length; k += 1) {
      const oldB = snapshot.blocks[k];
      const top = oldB.blockRect.top - stageRect.top;
      const left = oldB.blockRect.left - stageRect.left;
      const bottom = top + oldB.blockRect.height;
      maxGhostBottom = Math.max(maxGhostBottom, bottom);

      const ghostBlock = document.createElement("div");
      ghostBlock.style.position = "absolute";
      ghostBlock.style.top = `${Math.round(top)}px`;
      ghostBlock.style.left = `${Math.round(left)}px`;
      ghostBlock.style.width = `${Math.round(oldB.blockRect.width)}px`;
      ghostBlock.style.setProperty("--shelf-cols", oldB.shelfCols);

      oldB.rowClone.classList.add("shelf-track-masked");
      ghostBlock.appendChild(oldB.rowClone);
      if (oldB.plankClone) {
        ghostBlock.appendChild(oldB.plankClone);
      }
      if (oldB.captionsClone) {
        oldB.captionsClone.classList.add("shelf-track-masked");
        ghostBlock.appendChild(oldB.captionsClone);
      }
      ghostLayer.appendChild(ghostBlock);

      const outCards = Array.from(oldB.rowClone.children).filter(
        (child): child is HTMLElement => child instanceof HTMLElement,
      );
      const outMetrics = computeRowSweepMetrics({
        dir,
        stageWidth,
        outLeft: oldB.rowLeft,
        outRight: oldB.rowRight,
        outCount: outCards.length,
        inLeft: 0,
        inRight: 0,
        inCount: 0,
        rowIdx: k,
      });

      outCards.forEach((card, i) => {
        const start = oldB.cardStates[i] ?? {
          transform: "translate3d(0, 0, 0) scale(1)",
          opacity: "1",
        };
        const startOpacity = parseOpacity(start.opacity);
        animateSafe(
          anims,
          card,
          [
            { transform: start.transform, opacity: startOpacity, offset: 0 },
            { opacity: Math.min(1, startOpacity), offset: 0.42 },
            { opacity: 0, offset: 0.85 },
            {
              transform: `translate3d(${outMetrics.outShifts[i]}px, 0, 0) scale(0.96)`,
              opacity: 0,
              offset: 1,
            },
          ],
          {
            duration: SWEEP_DUR,
            delay: outMetrics.outDelays[i],
            easing: SWEEP_EASE,
            fill: "both",
          },
        );
      });

      if (oldB.plankClone) {
        animateSafe(
          anims,
          oldB.plankClone,
          [
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
            { transform: "translate3d(0, 14px, 0)", opacity: 0 },
          ],
          {
            duration: 300,
            delay: Math.min(k - matchedCount, 3) * 18,
            easing: SWEEP_EASE,
            fill: "both",
          },
        );
      }

      if (oldB.captionsClone) {
        const outCaptions = Array.from(oldB.captionsClone.children).filter(
          (child): child is HTMLElement => child instanceof HTMLElement,
        );
        outCaptions.forEach((cap, i) => {
          const start = oldB.captionStates[i] ?? {
            transform: "translate3d(0, 0, 0) scale(1)",
            opacity: "1",
          };
          animateSafe(
            anims,
            cap,
            [
              { transform: start.transform, opacity: parseOpacity(start.opacity) },
              {
                transform: `translate3d(${outMetrics.captionOutShift}px, 0, 0)`,
                opacity: 0,
              },
            ],
            {
              duration: CAPTION_OUT_DUR,
              delay: outMetrics.rowDelay,
              easing: "cubic-bezier(0.4, 0, 0.2, 1)",
              fill: "both",
            },
          );
        });
      }
    }

    for (const oldH of snapshot.headers) {
      const top = oldH.rect.top - stageRect.top;
      const left = oldH.rect.left - stageRect.left;
      oldH.clone.style.position = "absolute";
      oldH.clone.style.top = `${Math.round(top)}px`;
      oldH.clone.style.left = `${Math.round(left)}px`;
      oldH.clone.style.width = `${Math.round(oldH.rect.width)}px`;
      oldH.clone.style.margin = "0";
      ghostLayer.appendChild(oldH.clone);
      animateSafe(
        anims,
        oldH.clone,
        [
          { transform: oldH.transform, opacity: parseOpacity(oldH.opacity) },
          { transform: `translate3d(${-dir * 32}px, 0, 0)`, opacity: 0 },
        ],
        { duration: HEADER_OUT_DUR, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "both" },
      );
    }

    if (snapshot.subfilterBar) {
      const oldS = snapshot.subfilterBar;
      const top = oldS.rect.top - stageRect.top;
      const left = oldS.rect.left - stageRect.left;
      oldS.clone.style.position = "absolute";
      oldS.clone.style.top = `${Math.round(top)}px`;
      oldS.clone.style.left = `${Math.round(left)}px`;
      oldS.clone.style.width = `${Math.round(oldS.rect.width)}px`;
      oldS.clone.style.margin = "0";
      ghostLayer.appendChild(oldS.clone);
      animateSafe(
        anims,
        oldS.clone,
        [
          { transform: oldS.transform, opacity: parseOpacity(oldS.opacity) },
          { transform: `translate3d(${-dir * 22}px, 0, 0)`, opacity: 0 },
        ],
        { duration: 170, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "both" },
      );
    }

    if (maxGhostBottom > stageRect.height + 1) {
      stageEl.style.minHeight = `${Math.ceil(maxGhostBottom)}px`;
    }
    stageEl.appendChild(ghostLayer);
    createdNodes.push(ghostLayer);
  }

  // Incoming headers, sub-filter bar, empty state, and footer blocks (pre-queried in Phase 1)
  visibleNewHeaders.forEach((headerEl, idx) => {
    animateSafe(
      anims,
      headerEl,
      [
        { transform: `translate3d(${dir * 20}px, -8px, 0)`, opacity: 0 },
        { transform: "translate3d(0, 0, 0)", opacity: 1 },
      ],
      {
        duration: HEADER_IN_DUR,
        delay: HEADER_IN_DELAY + Math.min(idx, 4) * 32,
        easing: HEADER_IN_EASE,
        fill: "both",
      },
    );
  });

  if (newSubEl) {
    animateSafe(
      anims,
      newSubEl,
      [
        { transform: `translate3d(${dir * 22}px, 0, 0)`, opacity: 0 },
        { transform: "translate3d(0, 0, 0)", opacity: 1 },
      ],
      { duration: 260, easing: HEADER_IN_EASE, fill: "both" },
    );
  }

  emptyStateEls.forEach((el) => {
    animateSafe(
      anims,
      el,
      [
        { transform: `translate3d(${dir * 28}px, 0, 0)`, opacity: 0 },
        { transform: "translate3d(0, 0, 0)", opacity: 1 },
      ],
      { duration: 340, delay: 60, easing: HEADER_IN_EASE, fill: "both" },
    );
  });

  footerBlockEls.forEach((el) => {
    animateSafe(anims, el, [{ opacity: 0 }, { opacity: 1 }], {
      duration: 240,
      delay: 180,
      easing: "ease-out",
      fill: "both",
    });
  });

  if (anims.length === 0) {
    finishOnce();
    return { cancel: () => {} };
  }

  safetyTimer = window.setTimeout(finishOnce, SAFETY_TIMEOUT_MS);
  Promise.allSettled(anims.map((a) => a.finished)).then(() => {
    finishOnce();
  });

  return { cancel: cleanup };
}
