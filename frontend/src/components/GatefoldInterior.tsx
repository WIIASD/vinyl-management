import { BookOpen, X, ZoomIn, ZoomOut } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useCloseDialogOnHostExit } from "../lib/overlayHost";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import { StageControlButton } from "./StageControls";

interface GatefoldInteriorProps {
  title: string;
  interior: string;
  rightInterior?: string | null;
  cover: string | null;
}

const viewerButtonClass =
  "inline-flex shrink-0 items-center gap-2 rounded-[2px] border border-ink/20 bg-surface px-3 py-2 text-xs hover:border-accent";

export function GatefoldInterior({ title, interior, rightInterior, cover }: GatefoldInteriorProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [loaded, setLoaded] = useState({ left: false, right: false });
  const [failed, setFailed] = useState(false);
  const ready = loaded.right && (!rightInterior || loaded.left);
  const status = failed ? "error" : ready ? "ready" : "loading";
  useBodyScrollLock(open);
  useCloseDialogOnHostExit(dialog);

  // Start on the fold, then let the browser handle touch and keyboard panning.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!zoomed || !el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoomed]);

  return (
    <>
      <StageControlButton
        icon={BookOpen}
        label="Gatefold"
        aria-label="Open gatefold"
        aria-haspopup="dialog"
        onClick={() => {
          setLoaded({ left: false, right: false });
          setFailed(false);
          setZoomed(false);
          setOpen(true);
          dialog.current?.showModal();
        }}
      />
      <dialog
        ref={dialog}
        aria-label={`${title} gatefold interior`}
        className="gatefold-viewer m-auto cursor-default overflow-visible border-0 bg-transparent p-0 text-ink"
        onClose={() => {
          drag.current = null;
          setOpen(false);
          setZoomed(false);
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="min-w-0 flex-1 truncate font-serif">{title}</span>
          {status === "ready" && (
            <button
              type="button"
              aria-label={zoomed ? "Fit gatefold" : "Zoom in (2×)"}
              onClick={() => setZoomed(!zoomed)}
              className={viewerButtonClass}
            >
              {zoomed ? (
                <ZoomOut aria-hidden="true" className="h-4 w-4" />
              ) : (
                <ZoomIn aria-hidden="true" className="h-4 w-4" />
              )}
              {zoomed ? "Fit" : "2×"}
            </button>
          )}
          <button
            type="button"
            aria-label="Close gatefold"
            onClick={() => dialog.current?.close()}
            className={viewerButtonClass}
          >
            <X aria-hidden="true" className="h-4 w-4" />
            Close
          </button>
        </div>
        {open && (
          <div
            ref={viewport}
            role="region"
            aria-label={zoomed ? "Enlarged gatefold, scroll to pan" : "Gatefold"}
            tabIndex={zoomed ? 0 : undefined}
            data-zoomed={zoomed}
            className="gatefold-viewport"
            // Mouse users drag to pan; touch keeps native scrolling.
            onPointerDown={(event) => {
              if (!zoomed || event.pointerType !== "mouse" || event.button !== 0) return;
              const el = event.currentTarget;
              drag.current = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop };
              el.setPointerCapture?.(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start) return;
              event.currentTarget.scrollLeft = start.left - (event.clientX - start.x);
              event.currentTarget.scrollTop = start.top - (event.clientY - start.y);
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onDragStart={(event) => event.preventDefault()}
          >
            <div className="gatefold-spread" data-state={status} data-paired={Boolean(rightInterior)}>
              {status !== "ready" && (
                <p role="status" className="absolute inset-0 grid place-items-center text-sm">
                  {status === "error" ? "Gatefold artwork is unavailable." : "Opening gatefold..."}
                </p>
              )}
              <img
                src={rightInterior || interior}
                alt={rightInterior ? `${title} (right panel)` : `${title} (gatefold interior)`}
                referrerPolicy="no-referrer"
                onLoad={() => setLoaded((cur) => ({ ...cur, right: true }))}
                onError={() => setFailed(true)}
                className="gatefold-right"
              />
              {(rightInterior || status === "ready") && (
                <img
                  src={interior}
                  alt={rightInterior ? `${title} (left panel)` : ""}
                  referrerPolicy="no-referrer"
                  onLoad={() => setLoaded((cur) => ({ ...cur, left: true }))}
                  onError={() => setFailed(true)}
                  className="gatefold-left"
                />
              )}
              {status === "ready" && cover && (
                <img src={cover} alt="" referrerPolicy="no-referrer" className="gatefold-front" />
              )}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
