import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useHostedOpen } from "../lib/overlayHost";
import type { MediaArtAIReviewItem } from "../types";
import { OverlayModal } from "./OverlayPrimitives";

interface MediaArtReviewLightboxProps {
  item: MediaArtAIReviewItem;
  initialIndex: number;
  onClose: () => void;
  onOpenRelease?: (releaseId: number, tab?: "discs" | "ai") => void;
  onToggleHidden?: (item: MediaArtAIReviewItem) => void;
  togglingHidden?: boolean;
}

interface ReviewSlide {
  url: string;
  label: string;
  kind: "disc" | "back" | "gatefold" | "inner";
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(index, length - 1));
}

export function MediaArtReviewLightbox({
  item,
  initialIndex,
  onClose,
  onOpenRelease,
  onToggleHidden,
  togglingHidden = false,
}: MediaArtReviewLightboxProps) {
  const slides = useMemo<ReviewSlide[]>(() => {
    const list: ReviewSlide[] = item.preview_urls.map((url, idx) => ({
      url,
      label: `Side ${idx + 1}`,
      kind: "disc",
    }));
    if (item.back_cover_url) {
      list.push({
        url: item.back_cover_url,
        label: "Back Cover",
        kind: "back",
      });
    }
    if (item.gatefold_url) {
      if (item.gatefold_center_url && item.gatefold_right_url) {
        list.push(
          {
            url: item.gatefold_url,
            label: "Trifold (Left)",
            kind: "gatefold",
          },
          {
            url: item.gatefold_center_url,
            label: "Trifold (Center)",
            kind: "gatefold",
          },
          {
            url: item.gatefold_right_url,
            label: "Trifold (Right)",
            kind: "gatefold",
          },
        );
      } else if (item.gatefold_right_url) {
        list.push({
          url: item.gatefold_url,
          label: "Gatefold (Left)",
          kind: "gatefold",
        });
        list.push({
          url: item.gatefold_right_url,
          label: "Gatefold (Right)",
          kind: "gatefold",
        });
      } else {
        list.push({
          url: item.gatefold_url,
          label: item.gatefold_panels === 3 ? "Trifold" : "Gatefold",
          kind: "gatefold",
        });
      }
    }
    for (const [idx, url] of (item.inner_sleeve_urls ?? []).entries()) {
      if (!url) continue;
      list.push({
        url,
        label: `Inner Sleeve ${idx + 1}`,
        kind: "inner",
      });
    }
    return list;
  }, [
    item.preview_urls,
    item.back_cover_url,
    item.gatefold_url,
    item.gatefold_center_url,
    item.gatefold_right_url,
    item.gatefold_panels,
    item.inner_sleeve_urls,
  ]);

  const [activeIndex, setActiveIndex] = useState(() => clampIndex(initialIndex, slides.length));
  const [cropShape, setCropShape] = useState<"circle" | "square">("circle");
  const active = useHostedOpen(true);

  useEffect(() => {
    setActiveIndex(clampIndex(initialIndex, slides.length));
    setCropShape("circle");
    // Reset only when reopening or switching release/target slide, not after a live Re-scan updates slides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.release_id, initialIndex]);

  useEffect(() => {
    setActiveIndex((prev) => clampIndex(prev, slides.length));
  }, [slides.length]);

  useEffect(() => {
    if (!active || slides.length <= 1) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + slides.length) % slides.length);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % slides.length);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, slides.length]);

  const safeIndex = clampIndex(activeIndex, slides.length);
  const activeSlide = slides[safeIndex] ?? null;
  const counterText = activeSlide
    ? activeSlide.kind === "disc"
      ? `${activeSlide.label} of ${slides.length}`
      : `${activeSlide.label} · ${safeIndex + 1} of ${slides.length}`
    : "No previews";
  const showToggleHidden = Boolean(onToggleHidden && (item.matched_sides > 0 || item.hidden));

  const goPrev = () => {
    if (slides.length <= 1) return;
    setActiveIndex((prev) => (prev - 1 + slides.length) % slides.length);
  };

  const goNext = () => {
    if (slides.length <= 1) return;
    setActiveIndex((prev) => (prev + 1) % slides.length);
  };

  return (
    <OverlayModal
      open
      onClose={onClose}
      exitMs={160}
      zIndexClass="z-[56]"
      lockBodyScroll
      ariaLabel={`Preview ${item.title}`}
      backdropTestId="ai-review-lightbox-backdrop"
      panelTestId="ai-review-lightbox"
      backdropClassName="bg-[#0b0907]/90 p-3 sm:p-5"
      panelClassName="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl flex-col overflow-hidden rounded-[3px] border border-ink/[0.16] bg-[#14100c] shadow-[0_24px_60px_rgba(0,0,0,0.75)] sm:max-h-[calc(100dvh-2.5rem)]"
    >
        {/* Header */}
        <div className="border-b border-ink/[0.1] px-3.5 py-3 sm:px-5 sm:py-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="truncate font-serif text-base font-medium text-ink sm:text-lg">
                {item.title}
              </h3>
              <p className="truncate text-xs text-muted">
                {item.artists.join(", ") || "Unknown artist"}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="shrink-0 rounded-[2px] border border-ink/[0.12] p-1.5 text-muted transition hover:border-ink/30 hover:bg-surface-elevated hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                data-testid="ai-review-lightbox-counter"
                className="rounded-[2px] border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-accent tabular-nums"
              >
                {counterText}
              </span>
              <span className="rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 font-mono text-[10px] tracking-[0.03em] text-muted">
                {item.model_short_label}
              </span>
              {item.hidden && (
                <span className="rounded-[2px] border border-accent/35 bg-canvas-deep px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-accent">
                  Drawn (Hidden)
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <a
                href={`https://www.discogs.com/release/${item.release_id}`}
                target="_blank"
                rel="noopener noreferrer"
                title="Open Discogs release page in a new tab"
                className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
              >
                <ExternalLink className="h-3 w-3" />
                Discogs
              </a>
              {onOpenRelease ? (
                <button
                  type="button"
                  onClick={() => onOpenRelease(item.release_id, "discs")}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
                >
                  <ExternalLink className="h-3 w-3" />
                  Open
                </button>
              ) : (
                <a
                  href={`#/release/${item.release_id}`}
                  onClick={onClose}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
                >
                  <ExternalLink className="h-3 w-3" />
                  Open
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Main Stage */}
        <div className="relative flex min-h-[280px] flex-1 items-center justify-center overflow-hidden bg-[#0e0b08] px-2.5 py-4 sm:min-h-[380px] sm:px-14 sm:py-6">
          {slides.length > 1 && (
            <button
              type="button"
              onClick={goPrev}
              aria-label="Previous preview"
              className="absolute left-1.5 top-1/2 z-10 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-ink/20 bg-[#14100c]/90 text-ink/90 transition hover:border-accent/60 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] sm:left-3 sm:h-9 sm:w-9"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}

          {activeSlide ? (
            activeSlide.kind !== "disc" ? (
              <img
                src={activeSlide.url}
                alt={`${item.title} ${activeSlide.label}`}
                data-testid="ai-review-lightbox-image"
                data-crop-shape="square"
                className="max-h-[min(64vh,460px)] max-w-full rounded-[2px] border border-ink/20 bg-[#080604] object-contain shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
              />
            ) : (
              <img
                src={activeSlide.url}
                alt={`${item.title} ${activeSlide.label}`}
                data-testid="ai-review-lightbox-image"
                data-crop-shape={cropShape}
                className={
                  cropShape === "circle"
                    ? "h-[min(72vw,440px)] w-[min(72vw,440px)] rounded-full bg-[#080604] object-cover ring-2 ring-[#d6a054]/55 shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
                    : "h-[min(72vw,440px)] w-[min(72vw,440px)] rounded-[2px] border border-ink/20 bg-[#080604] object-contain shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
                }
              />
            )
          ) : (
            <p className="font-mono text-xs text-muted">No preview images available.</p>
          )}

          {slides.length > 1 && (
            <button
              type="button"
              onClick={goNext}
              aria-label="Next preview"
              className="absolute right-1.5 top-1/2 z-10 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-ink/20 bg-[#14100c]/90 text-ink/90 transition hover:border-accent/60 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] sm:right-3 sm:h-9 sm:w-9"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Controls & Filmstrip Footer */}
        <div className="space-y-3 border-t border-ink/[0.1] bg-[#17120e] px-3.5 py-3 sm:px-5 sm:py-3.5">
          {slides.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {slides.map((slide, idx) => {
                const isActive = idx === safeIndex;
                return (
                  <button
                    key={`${slide.kind}-${slide.url}`}
                    type="button"
                    onClick={() => setActiveIndex(idx)}
                    aria-label={`View ${slide.label}`}
                    aria-current={isActive ? "true" : undefined}
                    title={slide.label}
                    className={`relative h-11 w-11 shrink-0 overflow-hidden border bg-canvas-deep transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] sm:h-12 sm:w-12 ${
                      slide.kind !== "disc" ? "rounded-[2px]" : "rounded-full"
                    } ${
                      isActive
                        ? "border-accent ring-1 ring-accent"
                        : "border-ink/20 opacity-75 hover:border-ink/45 hover:opacity-100"
                    }`}
                  >
                    <img
                      src={slide.url}
                      alt={slide.label}
                      className="h-full w-full object-cover"
                    />
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {activeSlide?.kind === "disc" ? (
              <div
                role="group"
                aria-label="Preview crop shape"
                className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] bg-canvas-deep/80 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={cropShape === "circle"}
                  onClick={() => setCropShape("circle")}
                  className={`rounded-[2px] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                    cropShape === "circle"
                      ? "bg-accent/20 text-accent"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  Circle
                </button>
                <button
                  type="button"
                  aria-pressed={cropShape === "square"}
                  onClick={() => setCropShape("square")}
                  className={`rounded-[2px] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                    cropShape === "square"
                      ? "bg-accent/20 text-accent"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  Square
                </button>
              </div>
            ) : (
              <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-dim">
                {activeSlide?.kind === "gatefold"
                  ? activeSlide.label
                  : activeSlide?.kind === "inner"
                    ? activeSlide.label
                    : "Full Back Cover"}
              </span>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              {onOpenRelease && (
                <button
                  type="button"
                  data-testid="ai-review-lightbox-open-ai-btn"
                  onClick={() => onOpenRelease(item.release_id, "ai")}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054]/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
                >
                  <Sparkles className="h-3 w-3" />
                  Open AI Scan →
                </button>
              )}
              {showToggleHidden && onToggleHidden && (
                <button
                  type="button"
                  disabled={togglingHidden}
                  onClick={() => onToggleHidden(item)}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-40"
                >
                  {item.hidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                  {item.hidden ? "Show Photos" : "Use Drawn"}
                </button>
              )}
            </div>
          </div>
        </div>
    </OverlayModal>
  );
}
