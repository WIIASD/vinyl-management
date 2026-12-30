import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

interface DiscogsArtworkPickerProps {
  releaseId: number;
  disabled: boolean;
  onSelect: (url: string) => void;
  selected?: string | null;
  browseLabel?: string;
  defaultOpen?: boolean;
}

export function DiscogsArtworkPicker({
  releaseId,
  disabled,
  onSelect,
  selected,
  browseLabel = "Browse this pressing's Discogs photos",
  defaultOpen = false,
}: DiscogsArtworkPickerProps) {
  const [photos, setPhotos] = useState<Awaited<ReturnType<typeof api.getReleaseImages>>>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(defaultOpen);
  const autoFetchedRef = useRef(false);

  useEffect(() => {
    if (!defaultOpen || autoFetchedRef.current) return;
    autoFetchedRef.current = true;
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getReleaseImages(releaseId)
      .then((res) => {
        if (active) setPhotos(res);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Could not load Discogs photos");
        setOpen(false);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [defaultOpen, releaseId]);

  const toggle = async () => {
    setOpen(!open);
    if (open || photos) return;
    setLoading(true);
    setError(null);
    try {
      setPhotos(await api.getReleaseImages(releaseId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load Discogs photos");
      setOpen(false);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        disabled={disabled || loading}
        onClick={toggle}
        className="text-xs text-accent underline underline-offset-4 transition hover:text-ink disabled:opacity-50"
      >
        {loading ? "Loading photos..." : open ? "Hide Discogs photos" : browseLabel}
      </button>
      {error && <p role="alert" className="text-xs text-loss">{error}</p>}
      {open && photos && (
        photos.length === 0 ? (
          <p className="text-xs text-muted">No photos available for this pressing.</p>
        ) : (
          <div
            data-testid="discogs-artwork-scroll"
            className="max-h-72 overflow-y-auto overscroll-contain p-1"
          >
            <div
              data-testid="discogs-artwork-grid"
              className="grid grid-cols-3 gap-2 sm:grid-cols-4"
            >
              {photos.map(({ url, thumbnail }, index) => (
                <button
                  type="button"
                  key={url}
                  disabled={disabled}
                  aria-pressed={selected === url}
                  onClick={() => onSelect(url)}
                  className="block w-full overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep p-0 transition hover:border-accent/55 aria-pressed:ring-2 aria-pressed:ring-accent"
                >
                  <span className="relative block aspect-square w-full">
                    <img
                      className="absolute inset-0 h-full w-full object-contain"
                      src={thumbnail}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      alt={`Discogs photo ${index + 1}`}
                    />
                  </span>
                </button>
              ))}
            </div>
          </div>
        )
      )}
    </div>
  );
}
