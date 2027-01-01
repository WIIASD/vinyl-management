import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileText,
  Heart,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatDateShort, formatUsd } from "../lib/format";
import type { FolderInfo, PreorderArriveInput, PreorderRecord } from "../types";
import { CoverArt } from "./CoverArt";
import { OverlayModal } from "./OverlayPrimitives";

interface OrderArriveModalProps {
  open: boolean;
  preorder: PreorderRecord | null;
  folders: FolderInfo[];
  busy?: boolean;
  onConfirm: (payload: PreorderArriveInput) => Promise<void> | void;
  onChangeRelease: () => void;
  onClose: () => void;
}

export function OrderArriveModal({
  open,
  preorder,
  folders,
  busy = false,
  onConfirm,
  onChangeRelease,
  onClose,
}: OrderArriveModalProps) {
  const usableFolders = useMemo(() => {
    const filtered = folders.filter((f) => f.folder_id !== 0);
    if (filtered.length > 0) return filtered;
    return [{ folder_id: 1, name: "Uncategorized", count: 0 }];
  }, [folders]);

  const defaultFolderId = useMemo(() => {
    const uncat = usableFolders.find((f) => f.folder_id === 1);
    return uncat ? uncat.folder_id : usableFolders[0].folder_id;
  }, [usableFolders]);

  const [folderId, setFolderId] = useState<number>(defaultFolderId);
  const [removeFromWantlist, setRemoveFromWantlist] = useState<boolean>(false);
  const [allowDuplicate, setAllowDuplicate] = useState<boolean>(false);

  const release = preorder?.linked_release ?? null;
  const inCollection = Boolean(release?.in_collection);
  const inWantlist = Boolean(release?.in_wantlist);

  useEffect(() => {
    if (!open || !preorder) return;
    setFolderId(defaultFolderId);
    setRemoveFromWantlist(Boolean(preorder.linked_release?.in_wantlist));
    setAllowDuplicate(false);
  }, [open, preorder, defaultFolderId]);

  if (!preorder || !release) return null;

  const shouldAddToDiscogs = !inCollection || allowDuplicate;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConfirm({
      release_id: release.release_id,
      add_to_discogs: shouldAddToDiscogs,
      folder_id: folderId,
      remove_from_wantlist: shouldAddToDiscogs && inWantlist ? removeFromWantlist : false,
      allow_duplicate: inCollection && allowDuplicate,
      remove_preorder: false,
    });
  };

  const ctaLabel = !inCollection
    ? "Add to Discogs & Mark Arrived"
    : allowDuplicate
      ? "Add Duplicate & Mark Arrived"
      : "Link Locally (No Duplicate)";

  return (
    <OverlayModal
      open={open}
      onClose={onClose}
      busy={busy}
      lockBodyScroll
      exitMs={150}
      zIndexClass="z-50"
      ariaLabel="Confirm Order Arrival"
      panelClassName="flex max-h-[85dvh] w-full max-w-lg flex-col overflow-hidden rounded-[3px] border border-ink/[0.15] bg-surface shadow-[0_24px_60px_rgba(0,0,0,0.75)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-ink/[0.12] px-5 py-4">
        <div className="min-w-0">
          <h3 className="font-serif text-lg font-medium text-ink">
            {inCollection ? "Mark Order Arrived" : "Arrived → Add to Collection"}
          </h3>
          <p className="mt-0.5 text-xs text-muted">
            {inCollection
              ? "This pressing is already on your shelf."
              : "Review the Discogs pressing and folder before confirming."}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          aria-label="Close"
          className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink disabled:opacity-50"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain p-5">
          {/* Linked Discogs Release Preview */}
          <div className="flex gap-3.5 rounded-[3px] border border-ink/[0.12] bg-canvas-deep p-3.5">
            <CoverArt
              src={release.thumb || release.cover_image}
              title={release.title}
              className="h-20 w-20 shrink-0 rounded-[2px] ring-1 ring-ink/10"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-serif text-[15px] leading-snug text-ink">
                  {release.title}
                </span>
                {inCollection && (
                  <span className="rounded-[2px] border border-gain/40 bg-gain/10 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase text-gain">
                    In Collection
                  </span>
                )}
                {inWantlist && (
                  <span className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/15 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase text-accent">
                    <Heart className="h-2.5 w-2.5" />
                    In Wantlist
                  </span>
                )}
              </div>
              <div className="text-xs text-muted">
                {[
                  release.artists.join(", "),
                  release.year ? String(release.year) : null,
                  release.format_summary,
                ]
                  .filter(Boolean)
                  .join(" · ") || `Release #${release.release_id}`}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10.5px] text-dim">
                {(release.label || release.catno) && (
                  <span>{[release.label, release.catno].filter(Boolean).join(" · ")}</span>
                )}
                <a
                  href={`https://www.discogs.com/release/${release.release_id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#89b4c4] hover:underline"
                >
                  Discogs #{release.release_id}
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              </div>
            </div>
          </div>

          {/* Order Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-ink/[0.1] bg-surface-elevated/60 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted">
              <span className="font-mono font-semibold text-ink tabular-nums">
                {formatUsd(preorder.price_usd)}
              </span>
              <span>· {preorder.retailer}</span>
              <span>· {formatDateShort(preorder.order_date)}</span>
            </div>
            {preorder.receipt_url && (
              <span className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 font-mono text-[10px] text-[#89b4c4]">
                <FileText className="h-2.5 w-2.5" />
                Receipt attached
              </span>
            )}
          </div>

          {/* Duplicate Guard */}
          {inCollection && (
            <div className="space-y-3 rounded-[3px] border border-accent/45 border-l-2 border-l-accent bg-accent/10 px-3.5 py-3 text-xs">
              <div className="flex items-start gap-2 text-ink">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                <div>
                  <p className="font-medium">Already in your collection.</p>
                  <p className="mt-0.5 text-muted">
                    By default, this will record your purchase price
                    {preorder.receipt_url ? " and carry over the receipt" : ""} locally without
                    adding a duplicate copy on Discogs.
                  </p>
                </div>
              </div>
              <label className="flex cursor-pointer items-start gap-2 pt-0.5 text-ink/90">
                <input
                  type="checkbox"
                  checked={allowDuplicate}
                  onChange={(e) => setAllowDuplicate(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-[#d6a054]"
                />
                <span>
                  I bought another copy — also add a duplicate instance on Discogs
                </span>
              </label>
            </div>
          )}

          {/* Discogs Folder & Options */}
          {shouldAddToDiscogs && (
            <div className="space-y-3">
              <label className="block space-y-1.5">
                <span className="font-mono text-[10.5px] uppercase tracking-[0.05em] text-muted">
                  Discogs Folder
                </span>
                <select
                  aria-label="Discogs Folder"
                  value={folderId}
                  onChange={(e) => setFolderId(Number(e.target.value))}
                  className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  {usableFolders.map((folder) => (
                    <option key={folder.folder_id} value={folder.folder_id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </label>

              {inWantlist && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-3 py-2.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={removeFromWantlist}
                    onChange={(e) => setRemoveFromWantlist(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-[#d6a054]"
                  />
                  <span>
                    <strong className="font-medium">Also remove from Discogs Wantlist</strong>
                    <span className="mt-0.5 block text-[11px] text-muted">
                      Removes #{release.release_id} from your Discogs wantlist after adding it to
                      your collection.
                    </span>
                  </span>
                </label>
              )}

              <div className="flex items-start gap-2 rounded-[2px] border border-ink/[0.1] bg-canvas-deep/70 px-3 py-2.5 text-[11px] text-muted">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                <span>
                  This will add release #{release.release_id} to your Discogs collection, insert it
                  on your local shelf immediately
                  {preorder.receipt_url
                    ? ", record the cost basis, and carry over the attached receipt."
                    : ", and record the cost basis."}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col-reverse gap-2 border-t border-ink/[0.12] bg-canvas-deep/60 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            disabled={busy}
            onClick={onChangeRelease}
            className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3 py-2 font-mono text-[10.5px] uppercase tracking-[0.04em] text-muted transition hover:border-ink/30 hover:text-ink disabled:opacity-50"
          >
            <RefreshCw className="h-3 w-3" />
            Change Release
          </button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-[2px] border border-ink/[0.14] px-3 py-2 font-mono text-[10.5px] uppercase tracking-[0.04em] text-muted transition hover:text-ink disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className={`inline-flex items-center justify-center gap-1.5 rounded-[2px] px-4 py-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.05em] transition disabled:opacity-50 ${
                shouldAddToDiscogs
                  ? "bg-accent text-canvas hover:bg-[#e0ae66]"
                  : "border border-gain/50 bg-gain/15 text-gain hover:bg-gain/25"
              }`}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {ctaLabel}
            </button>
          </div>
        </div>
      </form>
    </OverlayModal>
  );
}
