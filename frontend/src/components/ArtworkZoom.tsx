import { X, ZoomIn, ZoomOut } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useCloseDialogOnHostExit } from "../lib/overlayHost";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";

interface ArtworkZoomProps {
  title: string;
  label: string;
  onClose: () => void;
  src?: string;
  children?: ReactNode;
}

const viewerButtonClass =
  "inline-flex h-10 items-center gap-2 rounded-[2px] border border-ink/20 bg-surface px-3 text-xs hover:border-accent";

export function ArtworkZoom({ title, label, onClose, src, children }: ArtworkZoomProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoomed, setZoomed] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string>();
  const showPhoto = src && src !== failedSrc;
  const description = `${title} (${label})`;
  useBodyScrollLock(true);
  useCloseDialogOnHostExit(dialog);

  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  // Start on the center label, then let the browser handle touch and keyboard panning.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!zoomed || !el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoomed]);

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
        {(showPhoto || children) && (
          <button
            type="button"
            aria-label={zoomed ? "Fit artwork" : "Zoom in (2×)"}
            onClick={() => setZoomed(!zoomed)}
            className={viewerButtonClass}
          >
            {zoomed ? <ZoomOut aria-hidden="true" size={16} /> : <ZoomIn aria-hidden="true" size={16} />}
            {zoomed ? "Fit" : "2×"}
          </button>
        )}
        <button
          type="button"
          aria-label="Close artwork"
          onClick={() => dialog.current?.close()}
          className={viewerButtonClass}
        >
          <X aria-hidden="true" size={16} />
          Close
        </button>
      </div>
      <div
        ref={viewport}
        role="region"
        aria-label={zoomed ? "Enlarged artwork, scroll to pan" : "Artwork"}
        tabIndex={zoomed ? 0 : undefined}
        className="aspect-square overflow-auto overscroll-contain"
      >
        <div className={zoomed ? "h-[200%] w-[200%]" : "h-full w-full"}>
          {showPhoto ? (
            <img
              src={src}
              alt={description}
              referrerPolicy="no-referrer"
              onError={() => setFailedSrc(src)}
              className="h-full w-full object-contain"
            />
          ) : children ? (
            <div role="img" aria-label={description} className="h-full w-full">
              {children}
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
