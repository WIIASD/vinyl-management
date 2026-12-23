export type PageSlideDirection = 1 | -1;

export const PAGE_OUT_DUR = 220;
export const PAGE_OUT_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";
export const PAGE_IN_DUR = 360;
export const PAGE_IN_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
export const PAGE_IN_DELAY = 25;
export const PAGE_SAFETY_TIMEOUT_MS = 460;

export interface PageTransitionSnapshot {
  dir: PageSlideDirection;
  ghostEl: HTMLElement;
  startTransform: string;
  startOpacity: number;
}

export interface PageTransitionHandle {
  cancel: () => void;
}

export function computePageSlideTravel(stageWidth: number): number {
  return Math.round(Math.max(48, Math.min(84, stageWidth * 0.08)));
}

function parseOpacity(raw: string): number {
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 1;
}

export function capturePageSnapshot(
  stageEl: HTMLElement,
  bodyEl: HTMLElement,
  dir: PageSlideDirection,
  opts?: { resetScroll?: boolean },
): PageTransitionSnapshot | null {
  const stageRect = stageEl.getBoundingClientRect();
  if (stageRect.width <= 0) return null;

  const bodyRect = bodyEl.getBoundingClientRect();
  const scrollEl = stageEl.closest<HTMLElement>(".app-scroll");
  const vpHeight = scrollEl
    ? scrollEl.getBoundingClientRect().height || window.innerHeight || 800
    : window.innerHeight || 800;
  const prevScrollTop = opts?.resetScroll && scrollEl ? scrollEl.scrollTop : 0;

  const cs = window.getComputedStyle(bodyEl);
  const startTransform =
    cs.transform && cs.transform !== "none" ? cs.transform : "translate3d(0, 0, 0)";
  const startOpacity = parseOpacity(cs.opacity);

  const origImgs = Array.from(bodyEl.querySelectorAll<HTMLImageElement>("img"));
  const clone = bodyEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".page-ghost-layer").forEach((el) => el.remove());

  const cloneImgs = Array.from(clone.querySelectorAll<HTMLImageElement>("img"));
  cloneImgs.forEach((img, idx) => {
    const orig = origImgs[idx];
    if (orig && orig.complete && orig.naturalWidth > 0) {
      img.setAttribute("loading", "eager");
      img.setAttribute("decoding", "sync");
    }
  });

  const nodes: HTMLElement[] = [clone, ...Array.from(clone.querySelectorAll<HTMLElement>("*"))];
  for (const node of nodes) {
    node.removeAttribute("id");
    node.removeAttribute("data-testid");
    node.removeAttribute("data-release-card");
    node.removeAttribute("data-transition-cover");
    node.removeAttribute("data-transition-cover-media");
    node.removeAttribute("role");
    node.removeAttribute("aria-label");
    node.removeAttribute("name");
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
  }

  if (prevScrollTop > 0) {
    clone.style.transform = `translate3d(0, ${-Math.round(prevScrollTop)}px, 0)`;
  } else {
    clone.style.transform = "";
  }
  clone.style.opacity = "";

  const ghostEl = document.createElement("div");
  ghostEl.className = "page-ghost-layer";
  ghostEl.setAttribute("aria-hidden", "true");
  ghostEl.style.height = `${Math.ceil(Math.min(Math.max(bodyRect.height, 120), vpHeight + 80))}px`;
  ghostEl.style.overflow = "hidden";
  ghostEl.appendChild(clone);

  return { dir, ghostEl, startTransform, startOpacity };
}

export function runPageTransition(
  stageEl: HTMLElement,
  incomingEl: HTMLElement,
  snapshot: PageTransitionSnapshot,
  onComplete?: () => void,
): PageTransitionHandle {
  if (typeof Element === "undefined" || typeof Element.prototype.animate !== "function") {
    onComplete?.();
    return { cancel: () => {} };
  }

  const { dir, ghostEl, startTransform, startOpacity } = snapshot;
  const travel = computePageSlideTravel(stageEl.getBoundingClientRect().width || 1024);
  const anims: Animation[] = [];
  let cleaned = false;
  let safetyTimer: number | null = null;

  stageEl.appendChild(ghostEl);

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
    ghostEl.remove();
  };

  const finishOnce = () => {
    if (cleaned) return;
    cleanup();
    onComplete?.();
  };

  if (typeof ghostEl.animate === "function") {
    anims.push(
      ghostEl.animate(
        [
          { transform: startTransform, opacity: startOpacity },
          { transform: `translate3d(${-dir * travel}px, 0, 0)`, opacity: 0 },
        ],
        { duration: PAGE_OUT_DUR, easing: PAGE_OUT_EASE, fill: "both" },
      ),
    );
  }

  if (typeof incomingEl.animate === "function") {
    anims.push(
      incomingEl.animate(
        [
          { transform: `translate3d(${dir * travel}px, 0, 0)`, opacity: 0, offset: 0 },
          { opacity: 1, offset: 0.45 },
          { transform: "translate3d(0, 0, 0)", opacity: 1, offset: 1 },
        ],
        {
          duration: PAGE_IN_DUR,
          delay: PAGE_IN_DELAY,
          easing: PAGE_IN_EASE,
          fill: "both",
        },
      ),
    );
  }

  if (anims.length === 0) {
    finishOnce();
    return { cancel: () => {} };
  }

  safetyTimer = window.setTimeout(finishOnce, PAGE_SAFETY_TIMEOUT_MS);
  Promise.allSettled(anims.map((a) => a.finished)).then(() => {
    finishOnce();
  });

  return { cancel: cleanup };
}
