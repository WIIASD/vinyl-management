import type { RectSnapshot, ReleaseTransitionOrigin } from "../types";

function snapshotRect(rect: DOMRect): RectSnapshot {
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

export function prepareTransitionFromElement(
  cardEl: HTMLElement | null,
  releaseId: number,
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void,
): void {
  if (!cardEl || !onPrepareTransition) return;
  const coverEl = cardEl.querySelector<HTMLElement>("[data-transition-cover]");
  const cardRect = snapshotRect(cardEl.getBoundingClientRect());
  const coverRect = coverEl ? snapshotRect(coverEl.getBoundingClientRect()) : null;
  if (
    cardRect.width > 0 &&
    cardRect.height > 0 &&
    coverRect &&
    coverRect.width > 0 &&
    coverRect.height > 0
  ) {
    onPrepareTransition({
      releaseId,
      cardRect,
      coverRect,
    });
  }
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
  const topBound = vRect && vRect.height > 0 ? Math.max(0, vRect.top) : 0;
  const bottomBound =
    vRect && vRect.height > 0 ? Math.min(vh || vRect.bottom, vRect.bottom) : vh;
  const leftBound = vRect && vRect.width > 0 ? Math.max(0, vRect.left) : 0;
  const rightBound =
    vRect && vRect.width > 0 ? Math.min(vw || vRect.right, vRect.right) : vw;

  for (const cardEl of candidates) {
    const coverEl = cardEl.querySelector<HTMLElement>("[data-transition-cover]");
    if (!coverEl) continue;
    const cardRect = snapshotRect(cardEl.getBoundingClientRect());
    const coverRect = snapshotRect(coverEl.getBoundingClientRect());
    if (
      cardRect.width <= 0 ||
      cardRect.height <= 0 ||
      coverRect.width <= 0 ||
      coverRect.height <= 0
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
