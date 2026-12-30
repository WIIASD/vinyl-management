import { ArrowLeft, ArrowLeftRight, ArrowRight, ChevronDown, ChevronUp, Crop, Loader2, RefreshCw, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type {
  MediaArtCategory,
  MediaArtSlotInfo,
  MediaArtSlotsResponse,
} from "../types";
import { MediaArtCircleCropModal } from "./MediaArtCircleCropModal";

interface MediaArtSlotsManagerProps {
  releaseId: number;
  refreshKey: string;
  llmConfigured?: boolean;
  aiModel?: string | null;
  embedded?: boolean;
  onUpdated: (res: MediaArtSlotsResponse) => void;
  onToast?: (msg: string) => void;
  onError?: (msg: string | null) => void;
}

function buildCategoryOrder(
  slots: MediaArtSlotInfo[],
  category: MediaArtCategory,
): Array<number | null> {
  const maxSlot = slots
    .filter((s) => s.category === category)
    .reduce((acc, s) => Math.max(acc, s.slot), -1);
  if (maxSlot < 0) return [];
  return Array.from({ length: maxSlot + 1 }, (_, i) => i);
}

export function MediaArtSlotsManager({
  releaseId,
  refreshKey,
  llmConfigured = false,
  aiModel = null,
  embedded = false,
  onUpdated,
  onToast,
  onError,
}: MediaArtSlotsManagerProps) {
  const [data, setData] = useState<MediaArtSlotsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [autoCropping, setAutoCropping] = useState(false);
  const [swapSource, setSwapSource] = useState<MediaArtSlotInfo | null>(null);
  const [editingSlot, setEditingSlot] = useState<MediaArtSlotInfo | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [slotsExpanded, setSlotsExpanded] = useState(true);

  useEffect(() => {
    setSlotsExpanded(true);
  }, [releaseId]);

  useEffect(() => {
    const fn = api.getMediaArtSlots;
    if (typeof fn !== "function") return undefined;
    let active = true;
    setLoading(true);
    setSwapSource(null);
    setLocalError(null);
    Promise.resolve(fn(releaseId))
      .then((res) => {
        if (!active || !res) return;
        setData(res);
      })
      .catch(() => {
        // Ignore when unavailable in older unit test stubs
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [releaseId, refreshKey]);

  const slots = data?.slots ?? [];
  if (!loading && slots.length === 0) return null;
  if (loading && slots.length === 0) return null;

  const busy = saving || rescanning || autoCropping;

  const applyOrder = async (
    category: MediaArtCategory,
    order: Array<number | null>,
    toastMsg: string,
  ) => {
    if (busy) return;
    setSaving(true);
    setLocalError(null);
    onError?.(null);
    try {
      const res = await api.reorderMediaArtSlots(releaseId, { category, order });
      setData(res);
      setSwapSource(null);
      onUpdated(res);
      onToast?.(toastMsg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update side artwork";
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleAutoCropAll = async () => {
    if (busy) return;
    setAutoCropping(true);
    setLocalError(null);
    onError?.(null);
    try {
      const res = await api.aiAutofitAllMediaArt(
        releaseId,
        aiModel ? { model: aiModel } : {},
      );
      setData(res);
      setSwapSource(null);
      onUpdated(res);
      if (res.recalibrated === 0 && res.skipped === 0) {
        onToast?.("No label photos to auto-crop");
      } else if (res.skipped > 0) {
        onToast?.(
          `AI auto-cropped ${res.recalibrated} ${res.recalibrated === 1 ? "side" : "sides"} (${res.skipped} skipped)`,
        );
      } else {
        onToast?.(
          `AI auto-cropped ${res.recalibrated} ${res.recalibrated === 1 ? "side" : "sides"} (${res.model_short_label})`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI Auto-Crop failed";
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setAutoCropping(false);
    }
  };

  const handleRescan = async () => {
    if (busy) return;
    setRescanning(true);
    setLocalError(null);
    onError?.(null);
    try {
      const res = await api.rescanMediaArt(releaseId);
      setData(res);
      setSwapSource(null);
      onUpdated(res);
      const count = res.slots.filter((s) => Boolean(s.url)).length;
      onToast?.(`CV re-detect found ${count} ${count === 1 ? "side" : "sides"}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "CV re-detect failed";
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setRescanning(false);
    }
  };

  const findSibling = (slot: MediaArtSlotInfo, dir: -1 | 1): MediaArtSlotInfo | null => {
    const pos = slots.findIndex(
      (s) => s.slot === slot.slot && s.category === slot.category,
    );
    if (pos < 0) return null;
    for (let i = pos + dir; i >= 0 && i < slots.length; i += dir) {
      if (slots[i].category === slot.category) return slots[i];
    }
    return null;
  };

  const handleSwapPair = (a: MediaArtSlotInfo, b: MediaArtSlotInfo) => {
    if (a.category !== b.category || a.slot === b.slot) return;
    const order = buildCategoryOrder(slots, a.category);
    if (a.slot >= order.length || b.slot >= order.length) return;
    const tmp = order[a.slot];
    order[a.slot] = order[b.slot];
    order[b.slot] = tmp;
    void applyOrder(a.category, order, `Swapped ${a.label} ↔ ${b.label}`);
  };

  const handleClear = (slot: MediaArtSlotInfo) => {
    const order = buildCategoryOrder(slots, slot.category);
    if (slot.slot >= order.length) return;
    order[slot.slot] = null;
    void applyOrder(slot.category, order, `Cleared ${slot.label}`);
  };

  const hasMixedVinylCategories =
    slots.some((s) => s.category === "labels") &&
    slots.some((s) => s.category === "discs");
  const slotsHeading = slots.every((s) => s.category === "shells")
    ? "Shell Artwork Slots"
    : slots.every((s) => s.category === "discs" && !s.label.startsWith("LP "))
      ? "Disc Artwork Slots"
      : "Side Artwork Slots";

  const denseGrid = embedded && slots.length >= 6;
  const slotBtnSize = denseGrid
    ? "h-7 w-7"
    : embedded
      ? "h-[30px] w-[30px] md:h-8 md:w-8 lg:h-9 lg:w-9"
      : "h-7 w-7";

  return (
    <section
      data-testid="media-art-slots-manager"
      className={embedded ? "" : "border-t border-[rgba(246,241,232,0.12)] pt-6"}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {denseGrid ? (
            <button
              type="button"
              data-testid="media-art-slots-collapse-toggle"
              aria-expanded={slotsExpanded}
              onClick={() => setSlotsExpanded((v) => !v)}
              className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)] transition hover:text-[#f6f1e8]"
            >
              <span>{slotsHeading}</span>
              <span className="rounded-[2px] border border-[rgba(246,241,232,0.18)] bg-[#14100c] px-1.5 py-px text-[9px] text-[#e6c38d] tabular-nums">
                {slots.length}
              </span>
              {slotsExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          ) : (
            <h2 className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)]">
              {slotsHeading}
            </h2>
          )}
          {data?.manual && (
            <span
              data-testid="media-art-manual-badge"
              className="rounded-[2px] border border-[#d6a054]/60 bg-[#14100c]/90 px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#e6c38d]"
            >
              Manually tuned
            </span>
          )}
          {data?.media_art_hidden && (
            <span className="rounded-[2px] bg-[#14100c]/80 px-1.5 py-0.5 font-mono text-[9.5px] text-[rgba(246,241,232,0.75)]">
              Hidden on stage
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {swapSource && (
            <div className="flex items-center gap-2 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2.5 py-1">
              <span className="font-mono text-[10px] text-[#e6c38d]">
                Tap another side to swap with {swapSource.label}
              </span>
              <button
                type="button"
                onClick={() => setSwapSource(null)}
                className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-[rgba(246,241,232,0.75)] underline underline-offset-2 hover:text-[#f6f1e8]"
              >
                Cancel
              </button>
            </div>
          )}
          {!embedded && llmConfigured && (
            <button
              type="button"
              data-testid="media-art-autofit-all"
              disabled={busy}
              onClick={() => void handleAutoCropAll()}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/55 bg-[#1b150f] px-2.5 py-1 font-mono text-[9.5px] font-semibold uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054]/20 hover:text-[#f6f1e8] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {autoCropping ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              {autoCropping ? "Auto-Cropping…" : "AI Auto-Crop All"}
            </button>
          )}
          {!embedded && (
            <button
              type="button"
              data-testid="media-art-rescan-cv"
              disabled={busy}
              onClick={() => void handleRescan()}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[rgba(246,241,232,0.2)] bg-[#14100c]/90 px-2.5 py-1 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[rgba(246,241,232,0.82)] transition hover:border-[#d6a054]/60 hover:text-[#f6f1e8] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RefreshCw className={`h-3 w-3 ${rescanning ? "animate-spin" : ""}`} />
              {rescanning ? "Re-detecting…" : "Re-detect (CV)"}
            </button>
          )}
        </div>
      </div>

      {(!denseGrid || slotsExpanded) && (
      <div
        className={
          denseGrid
            ? "grid grid-cols-2 gap-1.5 md:grid-cols-3 lg:grid-cols-2"
            : embedded
              ? "grid grid-cols-2 gap-2"
              : "grid grid-cols-2 gap-2.5 sm:grid-cols-4"
        }
      >
        {slots.map((slot) => {
          const leftSibling = findSibling(slot, -1);
          const rightSibling = findSibling(slot, 1);
          const isSwapSource =
            swapSource?.slot === slot.slot && swapSource?.category === slot.category;
          const isSwapTarget =
            swapSource !== null &&
            !isSwapSource &&
            swapSource.category === slot.category;
          const isSwapIncompatible =
            swapSource !== null && swapSource.category !== slot.category;

          const isShell = slot.category === "shells";
          return (
            <div
              key={`${slot.category}-${slot.slot}`}
              data-testid={`media-art-slot-${slot.slot}`}
              onClick={() => {
                if (isSwapTarget && swapSource && !busy) {
                  handleSwapPair(swapSource, slot);
                }
              }}
              className={`flex flex-col items-center rounded-[2px] border transition ${
                denseGrid ? "px-1 py-2" : embedded ? "px-1 py-2.5 lg:px-1.5 lg:py-3" : "p-2"
              } ${
                isSwapSource
                  ? "border-[#d6a054] bg-[#1b150f] ring-1 ring-[#d6a054]"
                  : isSwapTarget
                    ? "cursor-pointer border-[#d6a054]/65 bg-[#1b150f] hover:border-[#d6a054]"
                    : "border-[rgba(246,241,232,0.16)] bg-[#14100c]/95"
              } ${isSwapIncompatible ? "opacity-45" : ""}`}
            >
              <div
                className={`relative overflow-hidden border border-[rgba(246,241,232,0.2)] bg-[#11100e] ${
                  isShell
                    ? "h-11 w-[70px] rounded-[2px]"
                    : `rounded-full ${denseGrid ? "h-12 w-12" : "h-16 w-16"}`
                }`}
              >
                {slot.url ? (
                  <img
                    src={slot.url}
                    alt={slot.label}
                    className="h-full w-full object-cover"
                    draggable={false}
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center font-mono text-[9px] uppercase tracking-[0.06em] text-[rgba(246,241,232,0.36)]">
                    Empty
                  </div>
                )}
              </div>

              <div className={`${denseGrid ? "mt-1.5" : "mt-2"} flex max-w-full items-center gap-1`}>
                <span className={`truncate font-mono uppercase tracking-[0.05em] text-[rgba(246,241,232,0.82)] ${denseGrid ? "text-[9px]" : "text-[9.5px]"}`}>
                  {slot.label}
                </span>
                {hasMixedVinylCategories && slot.category === "discs" && (
                  <span className="rounded-[2px] border border-[rgba(246,241,232,0.2)] px-1 font-mono text-[8px] uppercase text-[rgba(246,241,232,0.58)]">
                    Pic
                  </span>
                )}
              </div>

              <div
                className={`${denseGrid ? "mt-1.5 flex-nowrap gap-[2px]" : embedded ? "mt-2 flex-nowrap gap-[3px] lg:gap-1" : "mt-2 flex-wrap gap-1"} flex w-full items-center justify-center`}
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  title="Move left"
                  aria-label={`Move ${slot.label} left`}
                  disabled={busy || !leftSibling}
                  onClick={() => leftSibling && handleSwapPair(slot, leftSibling)}
                  className={`inline-flex ${slotBtnSize} items-center justify-center rounded-[2px] border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.78)] transition hover:border-[#d6a054]/60 hover:text-[#f6f1e8] disabled:cursor-not-allowed disabled:opacity-30`}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title="Move right"
                  aria-label={`Move ${slot.label} right`}
                  disabled={busy || !rightSibling}
                  onClick={() => rightSibling && handleSwapPair(slot, rightSibling)}
                  className={`inline-flex ${slotBtnSize} items-center justify-center rounded-[2px] border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.78)] transition hover:border-[#d6a054]/60 hover:text-[#f6f1e8] disabled:cursor-not-allowed disabled:opacity-30`}
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title={isSwapSource ? "Cancel swap" : "Swap with another side"}
                  aria-label={`Swap ${slot.label}`}
                  aria-pressed={isSwapSource}
                  disabled={busy}
                  onClick={() => {
                    if (isSwapSource) {
                      setSwapSource(null);
                    } else if (isSwapTarget && swapSource) {
                      handleSwapPair(swapSource, slot);
                    } else {
                      setSwapSource(slot);
                    }
                  }}
                  className={`inline-flex ${slotBtnSize} items-center justify-center rounded-[2px] border transition disabled:cursor-not-allowed disabled:opacity-30 ${
                    isSwapSource
                      ? "border-[#d6a054] bg-[#d6a054] text-[#161310]"
                      : "border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.78)] hover:border-[#d6a054]/60 hover:text-[#f6f1e8]"
                  }`}
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                </button>
                {!isShell && (
                  <button
                    type="button"
                    title="Adjust circle crop"
                    aria-label={`Adjust circle for ${slot.label}`}
                    disabled={busy}
                    onClick={() => setEditingSlot(slot)}
                    className={`inline-flex ${slotBtnSize} items-center justify-center rounded-[2px] border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.78)] transition hover:border-[#d6a054]/60 hover:text-[#f6f1e8] disabled:cursor-not-allowed disabled:opacity-30`}
                  >
                    <Crop className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  title="Clear slot"
                  aria-label={`Clear ${slot.label}`}
                  disabled={busy || !slot.url}
                  onClick={() => handleClear(slot)}
                  className={`inline-flex ${slotBtnSize} items-center justify-center rounded-[2px] border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.72)] transition hover:border-[#d98276]/60 hover:text-[#d98276] disabled:cursor-not-allowed disabled:opacity-30`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      )}

      {localError && (
        <p role="alert" className="mt-2.5 text-xs text-[#d98276]">
          {localError}
        </p>
      )}

      {editingSlot && (
        <MediaArtCircleCropModal
          releaseId={releaseId}
          slot={editingSlot}
          llmConfigured={llmConfigured}
          aiModel={aiModel}
          onClose={() => setEditingSlot(null)}
          onApplied={(res) => {
            setData(res);
            onUpdated(res);
            onToast?.(`Updated crop for ${editingSlot.label}`);
          }}
        />
      )}
    </section>
  );
}
