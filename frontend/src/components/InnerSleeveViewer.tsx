import { ChevronLeft, ChevronRight, FlipHorizontal2, Image as ImageIcon, X } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useCloseDialogOnHostExit } from "../lib/overlayHost";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import type { InnerSleeve } from "../types";
import { StageControlButton } from "./StageControls";

export interface InnerSleeveViewerProps {
  title: string;
  sleeves: InnerSleeve[];
  activeDiscIdx: number;
  /** Controlled 0-based disc index to inspect (`null` when closed). Omit for uncontrolled mode. */
  openIndex?: number | null;
  /** Called whenever the viewer opens, switches LP, or closes (`null`). */
  onOpenChange?: (idx: number | null) => void;
  /** Trigger button label inside `StageControls` (defaults to `"Inner sleeve"`). */
  triggerLabel?: string;
  /** Omit the trigger button when the dialog is driven solely by peeking sleeve clicks. */
  hideTrigger?: boolean;
}

const FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

export function InnerSleeveViewer({
  title,
  sleeves,
  activeDiscIdx,
  openIndex,
  onOpenChange,
  triggerLabel = "Inner sleeve",
  hideTrigger = false,
}: InnerSleeveViewerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [uncontrolledIndex, setUncontrolledIndex] = useState<number | null>(null);
  const [faceOverride, setFaceOverride] = useState<{ disc: number; face: "front" | "back" } | null>(null);
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());

  const available = sleeves.flatMap((s, i) => (s?.front?.trim() || s?.back?.trim() ? [i] : []));
  const isControlled = openIndex !== undefined;
  const rawIndex = isControlled ? openIndex : uncontrolledIndex;
  const resolvedOpenIndex = rawIndex !== null && available.includes(rawIndex) ? rawIndex : null;
  const isOpen = resolvedOpenIndex !== null;

  const hasActiveSleeve = available.includes(activeDiscIdx);
  const showTrigger = !hideTrigger && hasActiveSleeve;

  useBodyScrollLock(isOpen);
  useCloseDialogOnHostExit(dialog);
  useDialogFocus(isOpen, dialog);

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (isOpen) {
      if (!el.open && typeof el.showModal === "function") {
        el.showModal();
      }
    } else if (el.open && typeof el.close === "function") {
      el.close();
    }
  }, [isOpen]);

  const selectDisc = useCallback(
    (nextIdx: number) => {
      if (!available.includes(nextIdx)) return;
      setFaceOverride(null);
      if (!isControlled) {
        setUncontrolledIndex(nextIdx);
      }
      onOpenChange?.(nextIdx);
    },
    [available, isControlled, onOpenChange],
  );

  const handleDialogClose = useCallback(() => {
    setFaceOverride(null);
    if (!isControlled) {
      setUncontrolledIndex(null);
    }
    if (resolvedOpenIndex !== null) {
      onOpenChange?.(null);
    }
  }, [isControlled, onOpenChange, resolvedOpenIndex]);

  const requestClose = useCallback(() => {
    const el = dialog.current;
    if (el?.open && typeof el.close === "function") {
      el.close();
      return;
    }
    handleDialogClose();
  }, [handleDialogClose]);

  const markFailed = useCallback((url: string) => {
    setFailedUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  if (!showTrigger && (!isControlled || available.length === 0)) {
    return null;
  }

  const disc = resolvedOpenIndex;
  const sleeve = disc !== null ? sleeves[disc] : undefined;
  const frontUrl = sleeve?.front?.trim() || null;
  const backUrl = sleeve?.back?.trim() || null;
  const hasBothFaces = Boolean(frontUrl && backUrl);
  const defaultFace: "front" | "back" = frontUrl ? "front" : "back";
  const requestedFace =
    disc !== null && faceOverride?.disc === disc ? faceOverride.face : defaultFace;
  const side: "front" | "back" =
    requestedFace === "front" ? (frontUrl ? "front" : "back") : backUrl ? "back" : "front";

  const reducedMotion = prefersReducedMotion();
  const isFlippedToBack = hasBothFaces && side === "back";

  const flipFace = () => {
    if (disc === null || !hasBothFaces) return;
    setFaceOverride({ disc, face: side === "front" ? "back" : "front" });
  };

  const stepDisc = (delta: -1 | 1) => {
    if (disc === null || available.length <= 1) return;
    const pos = available.indexOf(disc);
    if (pos < 0) return;
    const nextPos = (pos + delta + available.length) % available.length;
    selectDisc(available[nextPos]);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    event.stopPropagation();
    const targetTag = (event.target as HTMLElement | null)?.tagName;

    if (event.key === "Escape") {
      event.preventDefault();
      requestClose();
      return;
    }

    if (
      (event.key === " " || event.code === "Space") &&
      hasBothFaces &&
      targetTag !== "BUTTON" &&
      targetTag !== "SELECT" &&
      targetTag !== "INPUT"
    ) {
      event.preventDefault();
      flipFace();
      return;
    }

    if (available.length > 1 && targetTag !== "SELECT") {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepDisc(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepDisc(1);
      }
    }
  };

  const flipperStyle: CSSProperties = {
    position: "relative",
    width: "100%",
    height: "100%",
    transformStyle: "preserve-3d",
    transform: isFlippedToBack
      ? "perspective(1100px) rotateY(180deg)"
      : "perspective(1100px) rotateY(0deg)",
    transition: reducedMotion ? "none" : `transform 620ms ${FLIP_EASING}`,
  };

  const frontFaceStyle: CSSProperties = {
    position: "absolute",
    inset: 0,
    backfaceVisibility: "hidden",
    WebkitBackfaceVisibility: "hidden",
    transform: "translateZ(0.5px)",
  };

  const backFaceStyle: CSSProperties = {
    position: "absolute",
    inset: 0,
    backfaceVisibility: "hidden",
    WebkitBackfaceVisibility: "hidden",
    transform: "rotateY(180deg) translateZ(0.5px)",
  };

  const renderFaceArtwork = (faceName: "front" | "back", url: string, discIdx: number) => {
    if (failedUrls.has(url)) {
      return (
        <p role="status" className="grid h-full w-full place-items-center text-sm">
          Inner sleeve artwork is unavailable.
        </p>
      );
    }
    return (
      <img
        key={`${discIdx}-${faceName}-${url}`}
        src={url}
        alt={`LP ${discIdx + 1} inner sleeve ${faceName}`}
        onError={() => markFailed(url)}
        referrerPolicy="no-referrer"
        className="h-full w-full rounded-[1.5px] object-contain"
      />
    );
  };

  return (
    <>
      {showTrigger && (
        <StageControlButton
          icon={ImageIcon}
          label={triggerLabel}
          aria-haspopup="dialog"
          onClick={() => {
            selectDisc(activeDiscIdx);
            if (!isControlled && dialog.current && !dialog.current.open) {
              dialog.current.showModal();
            }
          }}
        />
      )}
      <dialog
        ref={dialog}
        tabIndex={-1}
        aria-label={`${title} inner sleeve`}
        className="gatefold-viewer m-auto max-w-[min(92vw,76dvh,800px)] border-0 bg-transparent p-0 text-ink"
        onClose={handleDialogClose}
        onKeyDown={handleKeyDown}
        onClick={(event) => {
          if (event.target === event.currentTarget) requestClose();
        }}
      >
        {disc !== null && (frontUrl || backUrl) && (
          <>
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="truncate font-serif">{title}</span>
              <button
                type="button"
                aria-label="Close inner sleeve"
                onClick={requestClose}
                className="rounded-[2px] p-2 hover:text-accent"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="aspect-square w-full">
              {hasBothFaces && frontUrl && backUrl ? (
                <div
                  data-testid="inner-sleeve-flipper"
                  data-sleeve-face={side}
                  data-reduced-motion={reducedMotion ? "true" : "false"}
                  style={flipperStyle}
                >
                  <div
                    data-testid="inner-sleeve-face-front"
                    aria-hidden={side !== "front"}
                    style={frontFaceStyle}
                  >
                    {renderFaceArtwork("front", frontUrl, disc)}
                  </div>
                  <div
                    data-testid="inner-sleeve-face-back"
                    aria-hidden={side !== "back"}
                    style={backFaceStyle}
                  >
                    {renderFaceArtwork("back", backUrl, disc)}
                  </div>
                </div>
              ) : (
                <div
                  data-testid="inner-sleeve-flipper"
                  data-sleeve-face={side}
                  data-reduced-motion={reducedMotion ? "true" : "false"}
                  className="h-full w-full"
                >
                  {renderFaceArtwork(side, (side === "front" ? frontUrl : backUrl)!, disc)}
                </div>
              )}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 text-xs">
              {available.length > 1 ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Previous inner sleeve"
                    onClick={() => stepDisc(-1)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-[2px] border border-ink/20 bg-surface hover:border-accent"
                  >
                    <ChevronLeft aria-hidden="true" className="h-4 w-4" />
                  </button>
                  <select
                    aria-label="View inner sleeve for"
                    value={disc}
                    onChange={(e) => selectDisc(Number(e.target.value))}
                    className="rounded-[2px] border border-ink/20 bg-surface px-2 py-2"
                  >
                    {available.map((i) => (
                      <option key={i} value={i}>
                        LP {i + 1}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    aria-label="Next inner sleeve"
                    onClick={() => stepDisc(1)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-[2px] border border-ink/20 bg-surface hover:border-accent"
                  >
                    <ChevronRight aria-hidden="true" className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <span>LP {disc + 1}</span>
              )}
              <span className="font-mono uppercase tracking-wider text-muted">{side}</span>
              {hasBothFaces && (
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-[2px] border border-ink/20 bg-surface px-3 py-2 hover:border-accent"
                  onClick={flipFace}
                >
                  <FlipHorizontal2 aria-hidden="true" className="h-4 w-4" /> Flip sleeve
                </button>
              )}
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
