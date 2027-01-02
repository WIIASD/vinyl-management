import { X } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useCloseDialogOnHostExit } from "../lib/overlayHost";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import { useDiscLightInspection } from "../lib/waxInspection";

export interface ArtworkZoomProps {
  title: string;
  label: string;
  onClose: () => void;
  src?: string;
  children?: ReactNode;
  /** Optional extra toolbar actions (e.g. "Hold to lamp" toggle when inspecting a zoomed disc). */
  extraActions?: ReactNode;
  /** Enables warm tungsten lamp backlight behind a zoomed disc child. */
  lampBacklight?: boolean;
  /** Enables interactive pointer/tilt specular light sweep on a zoomed disc child. */
  enableSpecularLight?: boolean;
}

type ZoomScale = 1 | 2 | 3;

const ZOOM_STEPS: ReadonlyArray<{ scale: ZoomScale; text: string; ariaLabel: string }> = [
  { scale: 1, text: "Fit", ariaLabel: "Fit artwork" },
  { scale: 2, text: "2×", ariaLabel: "Zoom in (2×)" },
  { scale: 3, text: "3×", ariaLabel: "Zoom in (3×)" },
];

const ZOOM_SIZE_CLASS: Record<ZoomScale, string> = {
  1: "h-full w-full",
  2: "h-[200%] w-[200%]",
  3: "h-[300%] w-[300%]",
};

const closeButtonClass =
  "inline-flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-[2px] border border-ink/20 bg-surface text-xs hover:border-accent sm:w-auto sm:px-3";

export function ArtworkZoom({
  title,
  label,
  onClose,
  src,
  children,
  extraActions,
  lampBacklight = false,
  enableSpecularLight = false,
}: ArtworkZoomProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const inspectionTarget = useRef<HTMLDivElement>(null);
  const [zoomScale, setZoomScale] = useState<ZoomScale>(1);
  const [failedSrc, setFailedSrc] = useState<string>();
  const zoomed = zoomScale > 1;
  const showPhoto = src && src !== failedSrc;
  const description = `${title} (${label})`;
  const inspectionActive = Boolean(!showPhoto && children && (enableSpecularLight || lampBacklight));
  useBodyScrollLock(true);
  useCloseDialogOnHostExit(dialog);
  useDiscLightInspection(inspectionTarget, inspectionActive);

  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  // Center on the center label when switching zoom levels, then let the browser handle panning.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    if (zoomScale === 1) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
      return;
    }
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoomScale]);

  return (
    <dialog
      ref={dialog}
      aria-label={description}
      className="artwork-viewer m-auto border-0 bg-transparent p-0 text-ink"
      onClose={onClose}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-serif">{title}</div>
          <div className="truncate font-mono text-[10px] uppercase tracking-wider text-accent">{label}</div>
        </div>
        {extraActions && <div className="flex shrink-0 items-center gap-1.5">{extraActions}</div>}
        {(showPhoto || children) && (
          <div
            role="group"
            aria-label="Zoom level"
            className="inline-flex h-10 shrink-0 items-center rounded-[2px] border border-ink/20 bg-surface p-0.5"
          >
            {ZOOM_STEPS.map(({ scale, text, ariaLabel }) => {
              const active = zoomScale === scale;
              return (
                <button
                  key={scale}
                  type="button"
                  aria-label={ariaLabel}
                  aria-pressed={active}
                  onClick={() => setZoomScale(scale)}
                  className={`inline-flex h-full items-center justify-center rounded-[2px] px-2 font-mono text-xs transition sm:px-2.5 ${
                    active ? "bg-accent/20 text-accent" : "text-ink/75 hover:text-ink"
                  }`}
                >
                  {text}
                </button>
              );
            })}
          </div>
        )}
        <button
          type="button"
          aria-label="Close artwork"
          onClick={() => dialog.current?.close()}
          className={closeButtonClass}
        >
          <X aria-hidden="true" size={16} />
          <span className="hidden sm:inline">Close</span>
        </button>
      </div>
      <div
        ref={viewport}
        role="region"
        aria-label={zoomed ? "Enlarged artwork, scroll to pan" : "Artwork"}
        data-zoom-scale={zoomScale}
        tabIndex={zoomed ? 0 : undefined}
        className="aspect-square overflow-auto overscroll-contain"
      >
        <div className={ZOOM_SIZE_CLASS[zoomScale]}>
          {showPhoto ? (
            <img
              src={src}
              alt={description}
              referrerPolicy="no-referrer"
              onError={() => setFailedSrc(src)}
              className="h-full w-full object-contain"
            />
          ) : children ? (
            <div
              ref={inspectionTarget}
              role="img"
              aria-label={description}
              data-lamp-backlight={lampBacklight ? "true" : undefined}
              data-specular-light={enableSpecularLight ? "true" : undefined}
              className="artwork-zoom-disc relative h-full w-full"
            >
              {lampBacklight && (
                <div
                  aria-hidden="true"
                  data-testid="artwork-zoom-lamp-glow"
                  className="pointer-events-none absolute inset-0 rounded-full"
                  style={{
                    background:
                      "radial-gradient(circle 62% at var(--lamp-x, 50%) var(--lamp-y, 46%), rgba(255, 224, 158, 0.72) 0%, rgba(232, 166, 76, 0.34) 44%, rgba(214, 160, 84, 0) 76%)",
                  }}
                />
              )}
              <div className="relative h-full w-full">{children}</div>
            </div>
          ) : (
            <p role="status" className="grid h-full place-items-center text-sm">
              Artwork is unavailable.
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}
