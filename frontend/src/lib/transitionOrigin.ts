import { type MouseEvent, useCallback } from "react";
import type { RectSnapshot, ReleaseTransitionOrigin } from "../types";
import { prefersReducedMotion } from "./useAnimatedMount";

const UTILITY_BAR_SELECTOR =
  '[data-testid="collection-utility-bar"], [data-testid="wantlist-utility-bar"]';
const SAFE_VIEWPORT_PADDING_PX = 12;

interface PendingRevealState {
  rafId: number;
  cardEl: HTMLElement | null;
  releaseId: number;
}

let pendingReveal: PendingRevealState | null = null;

function snapshotRect(rect: DOMRect): RectSnapshot {
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

function isElementHiddenForTransition(el: HTMLElement): boolean {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return false;
  }
  const style = window.getComputedStyle(el);
  return style.visibility === "hidden" || style.opacity === "0";
}

function resolveCoverElement(cardEl: HTMLElement): HTMLElement | null {
  return cardEl.matches("[data-transition-cover]")
    ? cardEl
    : cardEl.querySelector<HTMLElement>("[data-transition-cover]");
}

export function getSafeScrollBounds(scrollEl: HTMLElement): { top: number; bottom: number } | null {
  const scrollRect = scrollEl.getBoundingClientRect();
  if (scrollRect.height <= 0) return null;
  const stickyBar = scrollEl.querySelector<HTMLElement>(UTILITY_BAR_SELECTOR);
  const stickyBottom = stickyBar ? stickyBar.getBoundingClientRect().bottom : scrollRect.top;
  const safeTop = Math.max(scrollRect.top, stickyBottom) + SAFE_VIEWPORT_PADDING_PX;
  const safeBottom = scrollRect.bottom - SAFE_VIEWPORT_PADDING_PX;
  return { top: safeTop, bottom: safeBottom };
}

export function computeRevealScrollTop(
  scrollEl: HTMLElement,
  coverEl: HTMLElement,
): number | null {
  const bounds = getSafeScrollBounds(scrollEl);
  const vr = coverEl.getBoundingClientRect();
  if (!bounds || vr.width <= 0 || vr.height <= 0) return null;
  if (vr.top < bounds.top) {
    const target = Math.max(0, Math.round(scrollEl.scrollTop + (vr.top - bounds.top) - 4));
    return Math.abs(target - scrollEl.scrollTop) >= 2 ? target : null;
  }
  if (vr.bottom > bounds.bottom && vr.height <= Math.max(0, bounds.bottom - bounds.top)) {
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const target = Math.min(
      maxScroll,
      Math.round(scrollEl.scrollTop + (vr.bottom - bounds.bottom) + 4),
    );
    return Math.abs(target - scrollEl.scrollTop) >= 2 ? target : null;
  }
  return null;
}

export function cancelPendingReleaseReveal(): void {
  if (!pendingReveal) return;
  if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(pendingReveal.rafId);
  }
  pendingReveal = null;
}

export function prepareTransitionFromElement(
  cardEl: HTMLElement | null,
  releaseId: number,
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void,
): void {
  if (!cardEl || !onPrepareTransition || isElementHiddenForTransition(cardEl)) return;
  const coverEl = resolveCoverElement(cardEl);
  const cardRect = snapshotRect(cardEl.getBoundingClientRect());
  const coverRect = coverEl ? snapshotRect(coverEl.getBoundingClientRect()) : null;
  if (
    cardRect.width > 0 &&
    cardRect.height > 0 &&
    coverRect &&
    coverRect.width > 0 &&
    coverRect.height > 0 &&
    coverRect.left + coverRect.width > -2000 &&
    coverRect.top + coverRect.height > -2000
  ) {
    onPrepareTransition({
      releaseId,
      cardRect,
      coverRect,
    });
  }
}

export function revealAndSelectRelease(
  cardEl: HTMLElement | null,
  releaseId: number,
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void,
  onSelect?: (releaseId: number) => void,
): void {
  if (
    cardEl &&
    pendingReveal &&
    pendingReveal.cardEl === cardEl &&
    pendingReveal.releaseId === releaseId
  ) {
    return;
  }
  cancelPendingReleaseReveal();

  const scrollEl = cardEl?.closest<HTMLElement>(".app-scroll") ?? null;
  const coverEl = cardEl?.querySelector<HTMLElement>("[data-transition-cover]") ?? null;
  const targetTop =
    !prefersReducedMotion() && scrollEl && coverEl && onPrepareTransition
      ? computeRevealScrollTop(scrollEl, coverEl)
      : null;

  if (
    targetTop === null ||
    !cardEl ||
    !scrollEl ||
    typeof window === "undefined" ||
    typeof window.requestAnimationFrame !== "function"
  ) {
    prepareTransitionFromElement(cardEl, releaseId, onPrepareTransition);
    onSelect?.(releaseId);
    return;
  }

  const startTop = scrollEl.scrollTop;
  const delta = targetTop - startTop;
  const durMs = Math.min(180, Math.max(100, Math.round(Math.abs(delta) * 0.9)));
  let startTime: number | null = null;

  const step = (now: number) => {
    if (!pendingReveal || pendingReveal.cardEl !== cardEl || pendingReveal.releaseId !== releaseId) {
      return;
    }
    if (!cardEl.isConnected || !scrollEl.isConnected) {
      pendingReveal = null;
      return;
    }
    if (startTime === null) {
      startTime = now;
    }
    const elapsed = Math.max(0, now - startTime);
    const t = Math.min(1, elapsed / durMs);
    if (t >= 1) {
      scrollEl.scrollTop = targetTop;
      pendingReveal = null;
      prepareTransitionFromElement(cardEl, releaseId, onPrepareTransition);
      onSelect?.(releaseId);
      return;
    }
    const eased = 1 - (1 - t) ** 3;
    scrollEl.scrollTop = startTop + delta * eased;
    pendingReveal.rafId = window.requestAnimationFrame(step);
  };

  pendingReveal = {
    rafId: window.requestAnimationFrame(step),
    cardEl,
    releaseId,
  };
}

export function findReleaseCardInSafeViewport(
  baseScrollEl: HTMLElement | null | undefined,
  releaseId: number,
  scrollIntoViewIfHidden: boolean,
): HTMLElement | null {
  if (!baseScrollEl) return null;
  const rawCandidates = Array.from(
    baseScrollEl.querySelectorAll<HTMLElement>(`[data-release-card="${releaseId}"]`),
  );
  if (rawCandidates.length === 0) return null;

  const scrollRect = baseScrollEl.getBoundingClientRect();
  const bounds = getSafeScrollBounds(baseScrollEl);
  const hasViewport = scrollRect.width > 0 && scrollRect.height > 0;
  const safeTop = bounds ? bounds.top : scrollRect.top;
  const safeBottom = bounds ? bounds.bottom : scrollRect.bottom;

  const candidates = rawCandidates.filter((el) => {
    if (isElementHiddenForTransition(el)) return false;
    const coverEl = resolveCoverElement(el) ?? el;
    const r = coverEl.getBoundingClientRect();
    if (r.right < -2000 || r.bottom < -2000) return false;
    if (hasViewport && (r.width <= 0 || r.height <= 0)) return false;
    return true;
  });
  if (candidates.length === 0) return null;

  for (const el of candidates) {
    const coverEl = resolveCoverElement(el) ?? el;
    const r = coverEl.getBoundingClientRect();
    if (
      r.width > 0 &&
      r.height > 0 &&
      (!hasViewport || (r.top >= safeTop - 4 && r.bottom <= safeBottom + 4))
    ) {
      return el;
    }
  }

  const fallback = candidates[0];
  if (scrollIntoViewIfHidden) {
    const coverEl = resolveCoverElement(fallback) ?? fallback;
    const vr = coverEl.getBoundingClientRect();
    if (bounds && vr.width > 0 && vr.height > 0) {
      const partiallyVisible = vr.bottom > scrollRect.top && vr.top < scrollRect.bottom;
      if (partiallyVisible) {
        const revealTop = computeRevealScrollTop(baseScrollEl, coverEl);
        if (revealTop !== null) {
          baseScrollEl.scrollTop = revealTop;
        }
      } else {
        const safeCenter = (bounds.top + bounds.bottom) / 2;
        const coverCenter = (vr.top + vr.bottom) / 2;
        const maxScroll = Math.max(0, baseScrollEl.scrollHeight - baseScrollEl.clientHeight);
        baseScrollEl.scrollTop = Math.max(
          0,
          Math.min(maxScroll, Math.round(baseScrollEl.scrollTop + (coverCenter - safeCenter))),
        );
      }
    } else if (typeof fallback.scrollIntoView === "function") {
      fallback.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
    }
  }
  return fallback;
}

export function findVisibleReleaseOrigin(
  releaseId: number,
  root?: ParentNode | null,
  viewportEl?: HTMLElement | null,
): ReleaseTransitionOrigin | null {
  const scope = root ?? (typeof document !== "undefined" ? document : null);
  if (!scope) return null;
  const candidates = Array.from(
    scope.querySelectorAll<HTMLElement>(`[data-release-card="${releaseId}"]`),
  );
  if (candidates.length === 0) return null;

  const vh = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
  const vw = typeof window !== "undefined" ? window.innerWidth || 0 : 0;
  const vRect = viewportEl ? viewportEl.getBoundingClientRect() : null;
  const safeBounds = viewportEl ? getSafeScrollBounds(viewportEl) : null;
  const topBound = safeBounds
    ? Math.max(0, safeBounds.top)
    : vRect && vRect.height > 0
      ? Math.max(0, vRect.top)
      : 0;
  const bottomBound = safeBounds
    ? Math.min(vh || safeBounds.bottom, safeBounds.bottom)
    : vRect && vRect.height > 0
      ? Math.min(vh || vRect.bottom, vRect.bottom)
      : vh;
  const leftBound = vRect && vRect.width > 0 ? Math.max(0, vRect.left) : 0;
  const rightBound =
    vRect && vRect.width > 0 ? Math.min(vw || vRect.right, vRect.right) : vw;

  for (const cardEl of candidates) {
    if (isElementHiddenForTransition(cardEl)) continue;
    const coverEl = resolveCoverElement(cardEl);
    if (!coverEl) continue;
    const cardRect = snapshotRect(cardEl.getBoundingClientRect());
    const coverRect = snapshotRect(coverEl.getBoundingClientRect());
    if (
      cardRect.width <= 0 ||
      cardRect.height <= 0 ||
      coverRect.width <= 0 ||
      coverRect.height <= 0 ||
      coverRect.left + coverRect.width < -2000 ||
      coverRect.top + coverRect.height < -2000
    ) {
      continue;
    }
    const vertOk =
      bottomBound <= 0 ||
      (coverRect.top >= topBound && coverRect.top + coverRect.height <= bottomBound);
    const horizOk =
      rightBound <= 0 ||
      (coverRect.left >= leftBound && coverRect.left + coverRect.width <= rightBound);
    if (vertOk && horizOk) {
      return { releaseId, cardRect, coverRect };
    }
  }
  return null;
}

export function resolveReleaseCardElement(
  triggerEl: HTMLElement | null,
  releaseId?: number,
  scope?: ParentNode | null,
): HTMLElement | null {
  if (triggerEl) {
    if (triggerEl.matches("[data-release-card]")) return triggerEl;
    const ancestor = triggerEl.closest<HTMLElement>("[data-release-card]");
    if (ancestor) return ancestor;
  }
  if (scope && releaseId !== undefined) {
    const scoped = scope.querySelector<HTMLElement>(`[data-release-card="${releaseId}"]`);
    if (scoped) return scoped;
  }
  return triggerEl;
}

export interface OpenReleaseFromElementOptions {
  /** Scroll partially occluded covers into the safe viewport before morphing. */
  reveal?: boolean;
  /** Fallback container queried for `[data-release-card="${releaseId}"]` when no trigger element is inside a card. */
  scope?: ParentNode | null;
}

export function openReleaseFromElement(
  el: HTMLElement | null,
  releaseId: number,
  onSelectRelease?: (releaseId: number) => void,
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void,
  options?: OpenReleaseFromElementOptions,
): void {
  const cardEl = resolveReleaseCardElement(el, releaseId, options?.scope);
  if (options?.reveal) {
    revealAndSelectRelease(cardEl, releaseId, onPrepareTransition, onSelectRelease);
    return;
  }
  prepareTransitionFromElement(cardEl, releaseId, onPrepareTransition);
  onSelectRelease?.(releaseId);
}

export interface UseReleaseCoverOriginOptions {
  onSelectRelease?: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  /** Scroll partially occluded covers into the safe viewport before morphing. */
  reveal?: boolean;
  /** Ignore open attempts while a shelf or view transition is locked. */
  disabled?: boolean;
}

export function useReleaseCoverOrigin({
  onSelectRelease,
  onPrepareTransition,
  reveal = false,
  disabled = false,
}: UseReleaseCoverOriginOptions) {
  const prepareFromElement = useCallback(
    (el: HTMLElement | null, releaseId: number, scope?: ParentNode | null) => {
      if (disabled) return;
      const cardEl = resolveReleaseCardElement(el, releaseId, scope);
      prepareTransitionFromElement(cardEl, releaseId, onPrepareTransition);
    },
    [disabled, onPrepareTransition],
  );

  const openFromElement = useCallback(
    (el: HTMLElement | null, releaseId: number, scope?: ParentNode | null) => {
      if (disabled) return;
      openReleaseFromElement(el, releaseId, onSelectRelease, onPrepareTransition, {
        reveal,
        scope,
      });
    },
    [disabled, onPrepareTransition, onSelectRelease, reveal],
  );

  const openFromEvent = useCallback(
    (event: Pick<MouseEvent<HTMLElement>, "currentTarget">, releaseId: number) => {
      openFromElement(event.currentTarget, releaseId);
    },
    [openFromElement],
  );

  return {
    prepareFromElement,
    openFromElement,
    openFromEvent,
  };
}
