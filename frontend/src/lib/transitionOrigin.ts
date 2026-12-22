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
