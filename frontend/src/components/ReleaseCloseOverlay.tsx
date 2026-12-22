import { type CSSProperties, type RefObject, useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import type { CoverPaletteInfo, RectSnapshot, ReleaseCloseSnapshot } from "../types";
import { CoverArt } from "./CoverArt";

export function buildReleaseGradientStyle(palette: CoverPaletteInfo | null): CSSProperties {
  if (palette) {
    return {
      backgroundImage: `radial-gradient(ellipse 72% 540px at 18% 110px, ${palette.primary} 0%, transparent 72%), radial-gradient(ellipse 64% 500px at 84% 70px, ${palette.secondary} 0%, transparent 74%), linear-gradient(180deg, ${palette.primary}4d 0%, ${palette.secondary}26 360px, rgba(11, 13, 18, 0.92) 740px, #0b0d12 100%)`,
    };
  }
  return {
    backgroundImage:
      "radial-gradient(ellipse 70% 480px at 18% 100px, rgba(245, 158, 11, 0.14) 0%, transparent 70%), radial-gradient(ellipse 60% 420px at 84% 80px, rgba(51, 65, 85, 0.30) 0%, transparent 72%), linear-gradient(180deg, rgba(21, 27, 40, 0.65) 0%, #0b0d12 720px, #0b0d12 100%)",
  };
}

function snapshotRect(rect: DOMRect): RectSnapshot {
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

function readPxFontSize(el: HTMLElement | null, fallback: number): number {
  if (!el) return fallback;
  const raw = window.getComputedStyle(el).fontSize;
  return raw.endsWith("px") ? Number.parseFloat(raw) || fallback : fallback;
}

interface ReleaseCloseOverlayProps {
  snapshot: ReleaseCloseSnapshot;
  scrollContainerRef: RefObject<HTMLDivElement>;
  onDone: () => void;
}

export function ReleaseCloseOverlay({
  snapshot,
  scrollContainerRef,
  onDone,
}: ReleaseCloseOverlayProps) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const cardVeilRef = useRef<HTMLDivElement>(null);
  const coverRef = useRef<HTMLDivElement>(null);
  const discRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useLayoutEffect(() => {
    const scrollEl = scrollContainerRef.current;
    if (scrollEl && snapshot.restoreScrollY != null) {
      scrollEl.scrollTop = snapshot.restoreScrollY;
    }

    if (prefersReducedMotion()) {
      onDoneRef.current();
      return undefined;
    }

    const backdropEl = backdropRef.current;
    const cardVeilEl = cardVeilRef.current;
    const coverEl = coverRef.current;
    const discEl = discRef.current;
    const titleEl = titleRef.current;

    const rawScrollRect = scrollEl?.getBoundingClientRect();
    const vpRect: RectSnapshot =
      snapshot.fromViewportRect.width > 0 && snapshot.fromViewportRect.height > 0
        ? snapshot.fromViewportRect
        : rawScrollRect && rawScrollRect.width > 0 && rawScrollRect.height > 0
          ? snapshotRect(rawScrollRect)
          : {
              top: 0,
              left: 0,
              width: window.innerWidth || 1,
              height: window.innerHeight || 1,
            };
    const scrollRect: RectSnapshot =
      rawScrollRect && rawScrollRect.width > 0 && rawScrollRect.height > 0
        ? snapshotRect(rawScrollRect)
        : vpRect;

    const candidates = scrollEl
      ? Array.from(
          scrollEl.querySelectorAll<HTMLElement>(`[data-release-card="${snapshot.releaseId}"]`),
        )
      : [];

    let cardEl: HTMLElement | null = null;
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (
        r.width > 0 &&
        r.height > 0 &&
        r.bottom > scrollRect.top &&
        r.top < scrollRect.top + scrollRect.height
      ) {
        cardEl = el;
        break;
      }
    }
    if (!cardEl && candidates.length > 0) {
      cardEl = candidates[0];
      cardEl.scrollIntoView?.({ block: "center", behavior: "instant" as ScrollBehavior });
    }

    const destCard = cardEl ? snapshotRect(cardEl.getBoundingClientRect()) : null;
    const destCoverEl = cardEl?.querySelector<HTMLElement>("[data-transition-cover]") ?? null;
    const destTitleEl = cardEl?.querySelector<HTMLElement>("[data-transition-title]") ?? null;
    const destCover = destCoverEl ? snapshotRect(destCoverEl.getBoundingClientRect()) : null;
    const rawDestTitle = destTitleEl ? snapshotRect(destTitleEl.getBoundingClientRect()) : null;
    const destTitle =
      rawDestTitle && rawDestTitle.width > 0 && rawDestTitle.height > 0 ? rawDestTitle : null;
    const destTitleFontSize = readPxFontSize(destTitleEl, 13);

    const canMorph =
      Boolean(cardEl) &&
      destCard !== null &&
      destCard.width > 0 &&
      destCard.height > 0 &&
      destCover !== null &&
      destCover.width > 0 &&
      destCover.height > 0 &&
      snapshot.fromCoverRect.width > 0 &&
      snapshot.fromCoverRect.height > 0;

    if (canMorph && cardEl && destCard && destCover) {
      const prevOpacity = cardEl.style.opacity;
      cardEl.style.opacity = "0";

      if (backdropEl) {
        backdropEl.style.transition = "none";
        backdropEl.style.opacity = "1";
        backdropEl.style.willChange = "opacity";
      }

      if (cardVeilEl) {
        cardVeilEl.style.display = "block";
        cardVeilEl.style.top = `${vpRect.top}px`;
        cardVeilEl.style.left = `${vpRect.left}px`;
        cardVeilEl.style.width = `${vpRect.width}px`;
        cardVeilEl.style.height = `${vpRect.height}px`;
        cardVeilEl.style.transition = "none";
        cardVeilEl.style.transformOrigin = "top left";
        cardVeilEl.style.transform = "translate3d(0, 0, 0) scale(1, 1)";
        cardVeilEl.style.opacity = "0.45";
        cardVeilEl.style.willChange = "transform, opacity";
      }

      if (coverEl && snapshot.coverVisible) {
        coverEl.style.display = "block";
        coverEl.style.transition = "none";
        coverEl.style.transformOrigin = "top left";
        coverEl.style.transform = "translate3d(0, 0, 0) scale(1)";
        coverEl.style.opacity = "1";
        coverEl.style.willChange = "transform";
      }

      if (discEl && snapshot.coverVisible) {
        discEl.style.transition = "none";
        discEl.style.transform = "translate3d(22%, 0, 0)";
        discEl.style.opacity = "1";
        discEl.style.willChange = "transform, opacity";
      }

      const animateTitle = Boolean(
        titleEl && snapshot.coverVisible && snapshot.fromTitleRect && destTitle,
      );
      if (titleEl) {
        if (animateTitle) {
          titleEl.style.display = "block";
          titleEl.style.transition = "none";
          titleEl.style.transformOrigin = "top left";
          titleEl.style.transform = "translate3d(0, 0, 0) scale(1)";
          titleEl.style.opacity = "1";
          titleEl.style.willChange = "transform, opacity";
        } else {
          titleEl.style.display = "none";
        }
      }

      if (backdropEl) {
        void backdropEl.offsetWidth;
      }

      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (backdropEl) {
            backdropEl.style.transition = "opacity 340ms cubic-bezier(0.32, 0.72, 0, 1)";
            backdropEl.style.opacity = "0";
          }

          if (cardVeilEl) {
            const vx = destCard.left - vpRect.left;
            const vy = destCard.top - vpRect.top;
            const vsx = destCard.width / vpRect.width;
            const vsy = destCard.height / vpRect.height;
            cardVeilEl.style.transition =
              "transform 420ms cubic-bezier(0.32, 0.72, 0, 1), opacity 260ms ease-out";
            cardVeilEl.style.transform = `translate3d(${vx}px, ${vy}px, 0) scale(${vsx}, ${vsy})`;
            cardVeilEl.style.opacity = "1";
          }

          if (coverEl && snapshot.coverVisible) {
            const dx = destCover.left - snapshot.fromCoverRect.left;
            const dy = destCover.top - snapshot.fromCoverRect.top;
            const coverScale = destCover.width / snapshot.fromCoverRect.width;
            coverEl.style.transition = "transform 420ms cubic-bezier(0.32, 0.72, 0, 1)";
            coverEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${coverScale})`;
          }

          if (discEl && snapshot.coverVisible) {
            discEl.style.transition =
              "transform 220ms cubic-bezier(0.32, 0.72, 0, 1), opacity 180ms ease-in";
            discEl.style.transform = "translate3d(0%, 0, 0)";
            discEl.style.opacity = "0";
          }

          if (animateTitle && titleEl && snapshot.fromTitleRect && destTitle) {
            const tx = destTitle.left - snapshot.fromTitleRect.left;
            const ty = destTitle.top - snapshot.fromTitleRect.top;
            const tScale = Math.min(
              0.85,
              Math.max(0.35, destTitleFontSize / snapshot.fromTitleFontSize),
            );
            titleEl.style.transition =
              "transform 380ms cubic-bezier(0.32, 0.72, 0, 1), opacity 180ms ease-out 200ms";
            titleEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${tScale})`;
            titleEl.style.opacity = "0";
          }
        });
      });

      const doneTimer = window.setTimeout(() => {
        cardEl.style.opacity = prevOpacity;
        onDoneRef.current();
      }, 440);

      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
        window.clearTimeout(doneTimer);
        cardEl.style.opacity = prevOpacity;
      };
    }

    // Fallback fade-out when card is absent (e.g., table view or filtered out)
    if (cardVeilEl) cardVeilEl.style.display = "none";
    if (titleEl) titleEl.style.display = "none";
    if (backdropEl) {
      backdropEl.style.transition = "none";
      backdropEl.style.opacity = "1";
      backdropEl.style.willChange = "opacity";
    }
    if (coverEl && snapshot.coverVisible) {
      coverEl.style.display = "block";
      coverEl.style.transition = "none";
      coverEl.style.transformOrigin = "center center";
      coverEl.style.transform = "translate3d(0, 0, 0) scale(1)";
      coverEl.style.opacity = "1";
      coverEl.style.willChange = "transform, opacity";
    }
    if (discEl && snapshot.coverVisible) {
      discEl.style.transition = "none";
      discEl.style.transform = "translate3d(22%, 0, 0)";
      discEl.style.opacity = "1";
      discEl.style.willChange = "transform, opacity";
    }

    if (backdropEl) {
      void backdropEl.offsetWidth;
    }

    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        if (backdropEl) {
          backdropEl.style.transition = "opacity 240ms cubic-bezier(0.32, 0.72, 0, 1)";
          backdropEl.style.opacity = "0";
        }
        if (coverEl && snapshot.coverVisible) {
          coverEl.style.transition =
            "transform 240ms cubic-bezier(0.32, 0.72, 0, 1), opacity 220ms ease-out";
          coverEl.style.transform = "translate3d(0, 0, 0) scale(0.95)";
          coverEl.style.opacity = "0";
        }
        if (discEl && snapshot.coverVisible) {
          discEl.style.transition =
            "transform 200ms cubic-bezier(0.32, 0.72, 0, 1), opacity 180ms ease-in";
          discEl.style.transform = "translate3d(0%, 0, 0)";
          discEl.style.opacity = "0";
        }
      });
    });

    const doneTimer = window.setTimeout(() => {
      onDoneRef.current();
    }, 260);

    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      window.clearTimeout(doneTimer);
    };
  }, [snapshot, scrollContainerRef]);

  return (
    <div data-testid="release-close-overlay" aria-hidden="true" className="pointer-events-none">
      <div
        ref={backdropRef}
        data-testid="release-close-backdrop"
        className="pointer-events-none fixed z-[18] bg-[#0b0d12]"
        style={{
          top: snapshot.fromViewportRect.top,
          left: snapshot.fromViewportRect.left,
          width: snapshot.fromViewportRect.width,
          height: snapshot.fromViewportRect.height,
          ...buildReleaseGradientStyle(snapshot.palette),
        }}
      />
      <div
        ref={cardVeilRef}
        data-testid="release-close-card"
        className="pointer-events-none fixed z-[19] rounded-2xl border border-[#222938] bg-[#131720] shadow-2xl"
        style={{ display: "none" }}
      />
      {snapshot.coverVisible && (
        <div
          ref={coverRef}
          data-testid="release-close-cover"
          className="pointer-events-none fixed z-[21]"
          style={{
            top: snapshot.fromCoverRect.top,
            left: snapshot.fromCoverRect.left,
            width: snapshot.fromCoverRect.width,
            height: snapshot.fromCoverRect.height,
          }}
        >
          <div ref={discRef} data-testid="release-close-disc" className="vinyl-peek vinyl-peek-hero" />
          <div
            className="relative h-full w-full overflow-hidden rounded-2xl bg-[#0d1017] ring-1 ring-white/15"
            style={{
              boxShadow: snapshot.palette
                ? `0 22px 50px -12px ${snapshot.palette.primary}`
                : "0 22px 50px -12px rgba(0, 0, 0, 0.7)",
            }}
          >
            <CoverArt src={snapshot.coverSrc} title={snapshot.title} className="h-full w-full" />
          </div>
        </div>
      )}
      {snapshot.coverVisible && snapshot.fromTitleRect && (
        <div
          ref={titleRef}
          data-testid="release-close-title"
          className="pointer-events-none fixed z-[22] font-bold leading-tight tracking-tight text-white"
          style={{
            top: snapshot.fromTitleRect.top,
            left: snapshot.fromTitleRect.left,
            width: snapshot.fromTitleRect.width,
            height: snapshot.fromTitleRect.height,
            fontSize: `${snapshot.fromTitleFontSize}px`,
          }}
        >
          {snapshot.title}
        </div>
      )}
    </div>
  );
}
