import { Check, ChevronRight, Disc3, Images, Loader2, ZoomIn } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { StudioFloatingPanel } from "./StudioFloatingPanel";

// Allow time for the server's 15-second Discogs deadline, but also bound a stalled connection.
const PHOTO_REQUEST_TIMEOUT_MS = 20_000;

interface DiscogsArtworkPickerProps {
  releaseId: number;
  disabled: boolean;
  onSelect: (url: string) => void;
  onZoom?: (url: string, label: string) => void;
  selected?: string | null;
  browseLabel?: string;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  presentation?: "floating" | "inline";
  slotLabel?: string;
  requireConfirm?: boolean;
  zIndexClass?: string;
}

export function DiscogsArtworkPicker({
  releaseId,
  disabled,
  onSelect,
  onZoom,
  selected,
  browseLabel = "Browse this pressing's Discogs photos",
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  presentation,
  slotLabel,
  requireConfirm,
  zIndexClass = "z-[46]",
}: DiscogsArtworkPickerProps) {
  const resolvedPresentation = presentation ?? (defaultOpen ? "inline" : "floating");
  const resolvedRequireConfirm = requireConfirm ?? resolvedPresentation === "floating";

  const [gallery, setGallery] = useState<{
    releaseId: number;
    photos: Awaited<ReturnType<typeof api.getReleaseImages>>;
  }>();
  const [error, setError] = useState<string | null>(null);
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : internalOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );
  const setOpenRef = useRef(setOpen);
  setOpenRef.current = setOpen;
  const [stagedUrl, setStagedUrl] = useState<string | null>(null);
  const photos = gallery?.releaseId === releaseId ? gallery.photos : undefined;
  const loading = open && !photos;

  useEffect(() => {
    setStagedUrl(null);
    setError(null);
  }, [releaseId]);

  useEffect(() => {
    if (!open) setStagedUrl(null);
  }, [open]);

  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      controller.abort();
      setError("Loading Discogs photos timed out.");
      setOpenRef.current(false);
    }, PHOTO_REQUEST_TIMEOUT_MS);
    api
      .getReleaseImages(releaseId, controller.signal)
      .then((nextPhotos) => {
        if (!controller.signal.aborted) setGallery({ releaseId, photos: nextPhotos });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Could not load Discogs photos");
        setOpenRef.current(false);
      });
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loading, releaseId]);

  const closeFloating = () => {
    setStagedUrl(null);
    setOpen(false);
  };

  const handlePhotoClick = (url: string) => {
    if (resolvedPresentation === "floating" && resolvedRequireConfirm) {
      if (url === selected) {
        setStagedUrl(null);
        return;
      }
      setStagedUrl((prev) => (prev === url ? null : url));
      return;
    }
    onSelect(url);
    if (resolvedPresentation === "floating") {
      closeFloating();
    }
  };

  const handleApplyStaged = () => {
    if (!stagedUrl || disabled) return;
    const chosen = stagedUrl;
    setStagedUrl(null);
    setOpen(false);
    onSelect(chosen);
  };

  const stagedIndex =
    stagedUrl && photos ? photos.findIndex((p) => p.url === stagedUrl) : -1;
  const stagedPhoto = stagedIndex >= 0 && photos ? photos[stagedIndex] : null;
  const activeUrl =
    resolvedPresentation === "floating" && resolvedRequireConfirm
      ? stagedUrl ?? selected ?? null
      : selected ?? null;

  const gridContent = !photos ? (
    <div
      role="status"
      className="flex items-center justify-center gap-2 py-8 text-xs text-[#a39686]"
    >
      <Loader2 className="h-4 w-4 animate-spin text-[#d6a054]" />
      <span>Loading photos...</span>
    </div>
  ) : photos.length === 0 ? (
    <p className="py-6 text-center text-xs text-muted">
      No photos available for this pressing.
    </p>
  ) : (
    <div className="space-y-3">
      {resolvedPresentation === "floating" && resolvedRequireConfirm && stagedPhoto && (
        <div
          data-testid="discogs-staged-preview"
          className="flex items-center gap-3 rounded-[2px] border border-[#d6a054]/50 bg-[#15120f] p-2.5"
        >
          <span className="block h-14 w-14 shrink-0 overflow-hidden rounded-[2px] border border-[#d6a054]/60 bg-canvas-deep">
            <img
              src={stagedPhoto.thumbnail}
              referrerPolicy="no-referrer"
              alt={`Selected Discogs photo ${stagedIndex + 1}`}
              className="h-full w-full object-contain"
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#e6c38d]">
              Discogs photo {stagedIndex + 1} selected
            </div>
            <p className="mt-0.5 text-[11px] leading-snug text-[#a39686]">
              Click Apply Photo below to save{slotLabel ? ` to ${slotLabel}` : ""}.
            </p>
          </div>
        </div>
      )}
      <div
        data-testid="discogs-artwork-scroll"
        className={
          resolvedPresentation === "inline"
            ? "max-h-72 overflow-y-auto overscroll-contain p-1"
            : "overflow-y-auto overscroll-contain p-1"
        }
      >
        <div
          data-testid="discogs-artwork-grid"
          className="grid grid-cols-3 gap-2 sm:grid-cols-4"
        >
          {photos.map(({ url, thumbnail }, index) => {
            const label = `Discogs photo ${index + 1}`;
            const isStaged =
              resolvedPresentation === "floating" &&
              resolvedRequireConfirm &&
              stagedUrl === url;
            const isSaved = selected === url && !isStaged;
            return (
              <div key={url} className="relative">
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={activeUrl === url}
                  onClick={() => handlePhotoClick(url)}
                  className={`block w-full overflow-hidden rounded-[2px] border bg-canvas-deep p-0 transition hover:border-accent/55 ${
                    isStaged
                      ? "border-accent ring-2 ring-accent"
                      : isSaved
                        ? "border-accent/70 ring-1 ring-accent/60"
                        : "border-ink/[0.14]"
                  }`}
                >
                  <span className="relative block aspect-square w-full">
                    <img
                      className="absolute inset-0 h-full w-full object-contain"
                      src={thumbnail}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      alt={label}
                    />
                    {isStaged && (
                      <span className="absolute left-1 top-1 inline-flex items-center gap-0.5 rounded-[2px] bg-[#d6a054] px-1.5 py-0.5 font-mono text-[8.5px] font-semibold uppercase tracking-[0.04em] text-[#161310]">
                        <Check className="h-2.5 w-2.5" />
                        Selected
                      </span>
                    )}
                    {isSaved && (
                      <span className="absolute left-1 top-1 rounded-[2px] border border-[#d6a054]/60 bg-[#15120f] px-1.5 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.04em] text-[#e6c38d]">
                        Current
                      </span>
                    )}
                  </span>
                </button>
                {onZoom && (
                  <button
                    type="button"
                    aria-label={`Zoom ${label}`}
                    aria-haspopup="dialog"
                    onClick={(e) => {
                      e.stopPropagation();
                      onZoom(url, label);
                    }}
                    className="absolute bottom-1 right-1 cursor-zoom-in rounded-full border border-ink/20 bg-canvas-deep p-2 text-ink hover:text-accent"
                  >
                    <ZoomIn size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  const triggerText = loading
    ? "Cancel"
    : open && resolvedPresentation === "inline"
      ? "Hide Discogs photos"
      : error
        ? "Retry loading photos"
        : browseLabel;

  return (
    <div className="space-y-2">
      <button
        type="button"
        data-testid="discogs-artwork-trigger"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setError(null);
          if (open) {
            closeFloating();
          } else {
            setStagedUrl(null);
            setOpen(true);
          }
        }}
        className="inline-flex w-full items-center justify-between gap-2.5 rounded-[2px] border border-accent/45 bg-[#15120f] px-3 py-2 text-left font-mono text-[10px] font-medium uppercase tracking-[0.07em] text-[#e6c38d] transition hover:border-accent hover:bg-accent/15 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className="flex min-w-0 items-center gap-2">
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
          ) : (
            <Disc3 className="h-3.5 w-3.5 shrink-0 text-accent" />
          )}
          <span className="truncate">{triggerText}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[#a39686]">
          {!loading && <Images className="h-3.5 w-3.5" />}
          <ChevronRight
            className={`h-3.5 w-3.5 transition-transform ${
              open && resolvedPresentation === "inline" ? "rotate-90" : ""
            }`}
          />
        </span>
      </button>
      {loading && resolvedPresentation === "inline" && (
        <span role="status" className="sr-only">
          Loading photos...
        </span>
      )}
      {error && (
        <p role="alert" className="text-xs text-loss">
          {error}
        </p>
      )}
      {resolvedPresentation === "inline" ? (
        open && photos && gridContent
      ) : (
        <StudioFloatingPanel
          open={open}
          testId="discogs-artwork-floating-panel"
          zIndexClass={zIndexClass}
          eyebrow={slotLabel ? `${slotLabel} · Discogs` : "Discogs Gallery"}
          title="Discogs Pressing Photos"
          subtitle={
            resolvedRequireConfirm
              ? slotLabel
                ? `Select a photo for ${slotLabel}, then click Apply Photo.`
                : "Select a photo, then click Apply Photo to save."
              : "Click a photo to choose it."
          }
          onClose={closeFloating}
          footer={
            resolvedRequireConfirm ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span role="status" className="text-[11px] text-[#a39686]">
                  {loading
                    ? "Loading photos…"
                    : stagedPhoto
                      ? `Ready to apply photo ${stagedIndex + 1}`
                      : "Select a photo to preview"}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={closeFloating}
                    className="rounded-[2px] border border-ink/20 px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f2ece1]/85 transition hover:border-ink/40 hover:text-[#f2ece1] disabled:opacity-45"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={disabled || !stagedUrl}
                    onClick={handleApplyStaged}
                    className="inline-flex items-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#161310] transition hover:bg-[#e1ae64] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    Apply Photo
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={closeFloating}
                  className="rounded-[2px] border border-ink/20 px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f2ece1]/85 transition hover:border-ink/40 hover:text-[#f2ece1] disabled:opacity-45"
                >
                  Cancel
                </button>
              </div>
            )
          }
        >
          {gridContent}
        </StudioFloatingPanel>
      )}
    </div>
  );
}
