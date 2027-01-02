import {
  ArrowRight,
  Check,
  Crop,
  Disc3,
  Loader2,
  Trash2,
  ZoomIn,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { MediaArtSlotInfo, MediaArtSlotsResponse } from "../types";
import { ArtworkZoom } from "./ArtworkZoom";
import { DiscogsArtworkPicker } from "./DiscogsArtworkPicker";
import { MediaArtCircleCropModal } from "./MediaArtCircleCropModal";
import { StudioFloatingPanel } from "./StudioFloatingPanel";

interface MediaArtSlotsManagerProps {
  releaseId: number;
  refreshKey: string;
  llmConfigured?: boolean;
  aiModel?: string | null;
  aiModelLabel?: string | null;
  embedded?: boolean;
  isVinyl?: boolean;
  discPictureFlags?: boolean[];
  togglingDiscIndex?: number | null;
  onTogglePictureDisc?: (discIndex: number, nextIsPicture: boolean) => void;
  onUpdated: (res: MediaArtSlotsResponse) => void;
  onToast?: (msg: string) => void;
  onError?: (msg: string | null) => void;
}

type PendingSlotChange =
  | {
      kind: "assign";
      image: string;
      previewUrl: string;
      label: string;
      note: string;
      sourceUrl: string | null;
      cx: number | null;
      cy: number | null;
      r: number | null;
    }
  | { kind: "clear" }
  | null;

type SourceTab = "detected" | "discogs";

function getChoicesForSlot(allSlots: MediaArtSlotInfo[], selected: MediaArtSlotInfo): MediaArtSlotInfo[] {
  const options = new Map<string, MediaArtSlotInfo>();
  for (const slot of allSlots) {
    if (slot.category !== selected.category || !slot.filename || !slot.url) continue;
    if (slot === selected || !options.has(slot.filename)) options.set(slot.filename, slot);
  }
  return [...options.values()].sort((a, b) => Number(Boolean(b.unused)) - Number(Boolean(a.unused)));
}

function ArtworkTile({
  slot,
  action,
  selected,
  staged = false,
  disabled,
  candidate = false,
  emptyLabel = "Empty",
  onClick,
  onZoom,
}: {
  slot: MediaArtSlotInfo;
  action: string;
  selected: boolean;
  staged?: boolean;
  disabled: boolean;
  candidate?: boolean;
  emptyLabel?: string;
  onClick: () => void;
  onZoom: (url: string, label: string) => void;
}) {
  const label = candidate ? `Option: ${slot.label}` : slot.label;
  const tileStateClass = candidate
    ? staged
      ? "border-accent bg-accent/15 ring-2 ring-accent"
      : selected
        ? "border-accent/70 bg-accent/10 ring-1 ring-accent/60"
        : "border-ink/15 bg-canvas-deep hover:border-accent/70"
    : selected
      ? "border-accent bg-accent/15 ring-1 ring-accent/70"
      : "border-ink/15 bg-canvas-deep hover:border-accent/70";

  return (
    <div className="relative min-w-0" data-testid={candidate ? undefined : `media-art-slot-${slot.slot}`}>
      <button
        type="button"
        aria-label={action}
        aria-pressed={candidate ? staged || selected : selected}
        disabled={disabled}
        onClick={onClick}
        className={`flex h-full w-full flex-col items-center justify-center gap-2 rounded-[2px] border px-1.5 py-3 text-ink transition focus-visible:outline-accent ${tileStateClass}`}
      >
        <span
          className={`block overflow-hidden border border-ink/20 ${
            slot.category === "shells"
              ? "h-11 w-[70px] rounded-[2px]"
              : "h-16 w-16 rounded-full"
          }`}
        >
          {slot.url ? (
            <img src={slot.url} alt={label} className="h-full w-full object-cover" draggable={false} />
          ) : (
            <span className="flex h-full items-center justify-center px-1 text-center text-[10px] leading-tight text-muted">
              {emptyLabel}
            </span>
          )}
        </span>
        <span className="font-mono text-[10px] uppercase tracking-wide">
          {candidate && !slot.unused && !selected ? "On " : ""}
          {slot.label}
        </span>
        {!candidate && (
          <span
            className={
              selected
                ? "rounded-[2px] border border-accent/60 bg-accent/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-accent"
                : "text-xs text-accent"
            }
          >
            {selected ? "Editing" : "Configure"}
          </span>
        )}
        {candidate && staged && (
          <span className="inline-flex items-center gap-1 rounded-[2px] bg-accent px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-[#161310]">
            <Check size={11} /> Selected
          </span>
        )}
        {candidate && selected && !staged && (
          <span className="inline-flex items-center gap-1 text-xs text-accent">
            <Check size={13} /> Current
          </span>
        )}
      </button>
      {slot.url && (
        <button
          type="button"
          aria-label={`Zoom ${label}`}
          aria-haspopup="dialog"
          onClick={(e) => {
            e.stopPropagation();
            if (slot.url) onZoom(slot.url, slot.label);
          }}
          className="absolute right-1 top-1 cursor-zoom-in rounded-full border border-ink/20 bg-canvas-deep p-2 text-ink hover:border-accent hover:text-accent"
        >
          <ZoomIn aria-hidden="true" size={14} />
        </button>
      )}
    </div>
  );
}

export function MediaArtSlotsManager(props: MediaArtSlotsManagerProps) {
  return <ArtworkSlots key={props.releaseId} {...props} />;
}

function ArtworkSlots({
  releaseId,
  refreshKey,
  llmConfigured = false,
  aiModel = null,
  aiModelLabel = null,
  embedded = false,
  isVinyl = false,
  discPictureFlags,
  togglingDiscIndex = null,
  onTogglePictureDisc,
  onUpdated,
  onToast,
  onError,
}: MediaArtSlotsManagerProps) {
  const [data, setData] = useState<MediaArtSlotsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [target, setTarget] = useState<number | null>(null);
  const [sourceTab, setSourceTab] = useState<SourceTab>("detected");
  const [pendingChange, setPendingChange] = useState<PendingSlotChange>(null);
  const [preview, setPreview] = useState<{ url: string; label: string } | null>(null);
  const [editingState, setEditingState] = useState<{
    slot: MediaArtSlotInfo;
    sourceLabel?: string;
  } | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const lastSelectedRef = useRef<MediaArtSlotInfo | null>(null);

  useEffect(() => {
    setPendingChange(null);
    setLocalError(null);
  }, [target]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLocalError(null);
    api
      .getMediaArtSlots(releaseId)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setLocalError(err instanceof Error ? err.message : "Could not load artwork");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [releaseId, refreshKey]);

  const slots = data?.slots.filter((s) => !s.unused) ?? [];
  const selected = slots.find((s) => s.slot === target);
  if (selected) {
    lastSelectedRef.current = selected;
  }
  const displaySlot = selected ?? lastSelectedRef.current;

  useEffect(() => {
    if (selected) return undefined;
    const timer = window.setTimeout(() => {
      lastSelectedRef.current = null;
    }, 160);
    return () => window.clearTimeout(timer);
  }, [selected]);

  if (!data || !slots.length) {
    return localError ? (
      <p role="alert" className="text-xs text-loss">
        {localError}
      </p>
    ) : null;
  }

  const choices = displaySlot ? getChoicesForSlot(data.slots, displaySlot) : [];
  const busy = loading || saving;
  const zoom = (url: string, label: string) => setPreview({ url, label });

  const selectSlot = (slot: MediaArtSlotInfo) => {
    if (busy) return;
    setLocalError(null);
    setPendingChange(null);
    if (target === slot.slot) {
      setTarget(null);
      return;
    }
    const nextChoices = getChoicesForSlot(data.slots, slot);
    setSourceTab(nextChoices.length === 0 ? "discogs" : "detected");
    setTarget(slot.slot);
  };

  const closeFloatingPanel = () => {
    if (busy) return;
    setPendingChange(null);
    setLocalError(null);
    setTarget(null);
  };

  const assign = async (image: string | null) => {
    if (busy || !selected) return;
    setSaving(true);
    setLocalError(null);
    onError?.(null);
    try {
      const res = await api.assignMediaArtSlot(releaseId, {
        category: selected.category,
        slot: selected.slot,
        image,
      });
      setData(res);
      setPendingChange(null);
      onUpdated(res);
      onToast?.(`${image ? "Updated" : "Cleared"} ${selected.label}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update side artwork";
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmPending = () => {
    if (!pendingChange || busy) return;
    if (pendingChange.kind === "clear") {
      void assign(null);
    } else {
      void assign(pendingChange.image);
    }
  };

  const slotsHeading = slots.every((s) => s.category === "shells")
    ? "Shell Artwork Slots"
    : slots.every((s) => s.category === "discs" && !s.label.startsWith("LP "))
      ? "Disc Artwork Slots"
      : "Side Artwork Slots";

  const detectedTabLabel =
    displaySlot?.category === "shells"
      ? `Detected Shells (${choices.length})`
      : displaySlot?.category === "discs" && !displaySlot.label.startsWith("LP ")
        ? `Detected Discs (${choices.length})`
        : `Detected Sides (${choices.length})`;

  const grid = embedded ? "grid grid-cols-2 gap-2" : "grid grid-cols-2 gap-2 sm:grid-cols-4";
  const thumbShapeClass =
    displaySlot?.category === "shells"
      ? "h-14 w-[88px] rounded-[2px]"
      : "h-16 w-16 rounded-full";
  const zoomUrl =
    pendingChange?.kind === "assign" ? pendingChange.previewUrl : displaySlot?.url ?? null;
  const zoomLabel =
    pendingChange?.kind === "assign"
      ? `${pendingChange.label} (preview)`
      : displaySlot?.label ?? "";

  const isStagedAssign = pendingChange?.kind === "assign";
  const handleOpenCrop = () => {
    if (!selected || busy || pendingChange?.kind === "clear") return;
    if (pendingChange?.kind === "assign") {
      setEditingState({
        slot: {
          ...selected,
          source_url: pendingChange.sourceUrl ?? selected.source_url,
          cx: pendingChange.sourceUrl ? (pendingChange.cx ?? null) : selected.cx,
          cy: pendingChange.sourceUrl ? (pendingChange.cy ?? null) : selected.cy,
          r: pendingChange.sourceUrl ? (pendingChange.r ?? null) : selected.r,
        },
        sourceLabel: pendingChange.label,
      });
    } else {
      setEditingState({ slot: selected });
    }
  };

  const statusText = saving
    ? "Saving artwork…"
    : pendingChange?.kind === "assign"
      ? "Previewing replacement"
      : pendingChange?.kind === "clear"
        ? "Ready to clear"
        : "No unsaved changes";

  const lpGroups = isVinyl
    ? (() => {
        const grouped = new Map<number, MediaArtSlotInfo[]>();
        for (const slot of slots) {
          const discIndex = Math.floor(slot.slot / 2);
          const list = grouped.get(discIndex);
          if (list) list.push(slot);
          else grouped.set(discIndex, [slot]);
        }
        return [...grouped.entries()];
      })()
    : null;

  return (
    <section
      data-testid="media-art-slots-manager"
      className={embedded ? "" : "border-t border-ink/15 pt-6"}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)]">
            {slotsHeading}
          </h2>
          {slots.length >= 6 && (
            <span className="rounded-[2px] border border-ink/20 bg-canvas-deep px-1.5 py-px font-mono text-[9px] text-accent tabular-nums">
              {slots.length}
            </span>
          )}
          {data.manual && (
            <span
              data-testid="media-art-manual-badge"
              className="rounded-[2px] border border-accent/60 bg-canvas-deep px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-accent"
            >
              Manually tuned
            </span>
          )}
          {data.media_art_hidden && (
            <span className="rounded-[2px] bg-canvas-deep px-1.5 py-0.5 font-mono text-[9.5px] text-muted">
              Hidden on stage
            </span>
          )}
        </div>
      </div>

      {lpGroups && lpGroups.length > 0 ? (
        <div className="space-y-2.5">
          {lpGroups.map(([discIndex, discSlots]) => {
            const isPic =
              discPictureFlags && discIndex < discPictureFlags.length
                ? Boolean(discPictureFlags[discIndex])
                : discSlots.some((s) => s.category === "discs");
            const isToggling = togglingDiscIndex === discIndex;
            return (
              <div
                key={`lp-group-${discIndex}`}
                data-testid={`media-art-lp-group-${discIndex}`}
                className="space-y-2 rounded-[2px] border border-ink/15 bg-[#15120f]/70 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[#f2ece1]">
                      LP {discIndex + 1}
                    </span>
                    <span className="truncate text-[10.5px] text-[#a39686]">
                      {isPic ? "Full disc art" : "Center labels"}
                    </span>
                  </div>
                  {onTogglePictureDisc && (
                    <button
                      type="button"
                      aria-pressed={isPic}
                      aria-label={`Toggle LP ${discIndex + 1} Picture Disc mode`}
                      data-testid={`lp-picture-disc-toggle-${discIndex}`}
                      disabled={busy || togglingDiscIndex !== null}
                      onClick={() => onTogglePictureDisc(discIndex, !isPic)}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-[2px] border px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] transition disabled:cursor-not-allowed disabled:opacity-50 ${
                        isPic
                          ? "border-[#d6a054]/70 bg-[#d6a054]/20 text-[#e6c38d] hover:bg-[#d6a054]/30"
                          : "border-ink/20 bg-canvas-deep text-[#a39686] hover:border-[#d6a054]/60 hover:text-[#f2ece1]"
                      }`}
                    >
                      {isToggling && <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />}
                      Picture Disc
                    </button>
                  )}
                </div>
                <div className={grid}>
                  {discSlots.map((slot) => (
                    <ArtworkTile
                      key={slot.slot}
                      slot={slot}
                      action={`Choose image for ${slot.label}`}
                      selected={selected === slot}
                      disabled={busy || togglingDiscIndex !== null}
                      emptyLabel={isPic ? "Cover fallback" : "Empty"}
                      onClick={() => selectSlot(slot)}
                      onZoom={zoom}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={grid}>
          {slots.map((slot) => (
            <ArtworkTile
              key={slot.slot}
              slot={slot}
              action={`Choose image for ${slot.label}`}
              selected={selected === slot}
              disabled={busy}
              onClick={() => selectSlot(slot)}
              onZoom={zoom}
            />
          ))}
        </div>
      )}

      {!selected && localError && (
        <p role="alert" className="mt-2.5 text-xs text-loss">
          {localError}
        </p>
      )}

      {displaySlot && (
        <StudioFloatingPanel
          open={Boolean(selected)}
          testId="media-art-slot-floating-panel"
          ariaLabel={`Configure ${displaySlot.label}`}
          eyebrow="Slot Artwork Configuration"
          title={displaySlot.label}
          subtitle={
            displaySlot.kind
              ? displaySlot.kind.replace(/_/g, " ")
              : displaySlot.category === "shells"
                ? "Cassette shell photo"
                : displaySlot.category === "discs"
                  ? displaySlot.label.startsWith("LP ")
                    ? "Full-disc picture art"
                    : "Disc face photo"
                  : "Center label photo"
          }
          canCloseOnEscape={!editingState && !preview}
          onClose={closeFloatingPanel}
          footer={
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span role="status" className="text-[11px] text-[#a39686]">
                {statusText}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={closeFloatingPanel}
                  className="rounded-[2px] border border-ink/20 px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f2ece1]/85 transition hover:border-ink/40 hover:text-[#f2ece1] disabled:opacity-45"
                >
                  {pendingChange ? "Cancel" : "Done"}
                </button>
                <button
                  type="button"
                  disabled={busy || !pendingChange}
                  onClick={handleConfirmPending}
                  className={`inline-flex items-center gap-1.5 rounded-[2px] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#161310] transition disabled:cursor-not-allowed disabled:opacity-45 ${
                    pendingChange?.kind === "clear"
                      ? "bg-[#d98276] hover:bg-[#e5958a]"
                      : "bg-[#d6a054] hover:bg-[#e1ae64]"
                  }`}
                >
                  {saving && <Loader2 className="h-3 w-3 animate-spin" />}
                  {pendingChange?.kind === "clear"
                    ? `Clear ${displaySlot.label}`
                    : `Apply to ${displaySlot.label}`}
                </button>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            {/* Selected Slot Header & Prominent Actions Card */}
            <div
              data-testid="slot-actions-card"
              className="space-y-3 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-3"
            >
              <div className="flex items-center gap-3">
                <div className="flex flex-col items-center gap-1">
                  <span
                    className={`block overflow-hidden border border-ink/20 bg-canvas-deep ${thumbShapeClass}`}
                  >
                    {displaySlot.url ? (
                      <img
                        src={displaySlot.url}
                        alt={`Current artwork for ${displaySlot.label}`}
                        className="h-full w-full object-cover"
                        draggable={false}
                      />
                    ) : (
                      <span className="flex h-full items-center justify-center text-[11px] text-muted">
                        Empty
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-[9px] uppercase tracking-[0.06em] text-[#a39686]">
                    Current
                  </span>
                </div>

                {pendingChange && (
                  <>
                    <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-[#d6a054]" />
                    <div className="flex flex-col items-center gap-1">
                      {pendingChange.kind === "assign" ? (
                        <span
                          data-testid="slot-staged-preview"
                          className={`block overflow-hidden border border-accent bg-canvas-deep ring-1 ring-accent/70 ${thumbShapeClass}`}
                        >
                          <img
                            src={pendingChange.previewUrl}
                            alt={`Selected replacement for ${displaySlot.label}`}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                            draggable={false}
                          />
                        </span>
                      ) : (
                        <span
                          data-testid="slot-staged-clear"
                          className={`flex items-center justify-center border border-dashed border-loss/70 bg-loss/10 font-mono text-[10px] uppercase tracking-[0.06em] text-loss ${thumbShapeClass}`}
                        >
                          Empty
                        </span>
                      )}
                      <span
                        className={`font-mono text-[9px] uppercase tracking-[0.06em] ${
                          pendingChange.kind === "clear" ? "text-loss" : "text-accent"
                        }`}
                      >
                        {pendingChange.kind === "clear" ? "Cleared" : "Selected"}
                      </span>
                    </div>
                  </>
                )}
              </div>

              <p className="text-[11px] leading-snug text-[#a39686]">
                {pendingChange?.kind === "assign"
                  ? pendingChange.note
                  : pendingChange?.kind === "clear"
                    ? `Will clear artwork from ${displaySlot.label}.`
                    : "Preview an image below, then click Apply to save. Other sides stay unchanged."}
              </p>

              <div className="flex flex-wrap items-center gap-2 border-t border-ink/[0.1] pt-2.5">
                {displaySlot.category !== "shells" && (
                  <button
                    type="button"
                    aria-label={
                      isStagedAssign
                        ? `Crop selected image for ${displaySlot.label}`
                        : `Adjust circle for ${displaySlot.label}`
                    }
                    disabled={busy || pendingChange?.kind === "clear"}
                    onClick={handleOpenCrop}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-accent/55 bg-accent/10 px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-accent transition hover:border-accent hover:bg-accent/20 hover:text-[#f2ece1] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Crop className="h-3.5 w-3.5" />
                    {isStagedAssign ? "Crop Selected" : "Adjust Crop"}
                  </button>
                )}
                {zoomUrl && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => zoom(zoomUrl, zoomLabel)}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/20 bg-canvas-deep px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-[#f2ece1] transition hover:border-accent/60 hover:text-accent disabled:opacity-45"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                    Zoom
                  </button>
                )}
                {displaySlot.url && (
                  <button
                    type="button"
                    aria-label={`Clear ${displaySlot.label}`}
                    aria-pressed={pendingChange?.kind === "clear"}
                    disabled={busy}
                    onClick={() => {
                      if (!selected || busy) return;
                      setPendingChange((cur) => (cur?.kind === "clear" ? null : { kind: "clear" }));
                    }}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/20 bg-canvas-deep px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-muted transition hover:border-loss/60 hover:bg-loss/10 hover:text-loss aria-pressed:border-loss/70 aria-pressed:bg-loss/15 aria-pressed:text-loss disabled:opacity-45"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear Image
                  </button>
                )}
              </div>
            </div>

            {localError && (
              <p role="alert" className="rounded-[2px] border border-loss/45 bg-loss/10 px-3 py-2 text-xs text-loss">
                {localError}
              </p>
            )}

            {/* Source Tabs */}
            <div
              role="tablist"
              aria-label="Artwork image sources"
              data-testid="slot-source-tabs"
              className="grid grid-cols-2 gap-1 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sourceTab === "detected"}
                onClick={() => setSourceTab("detected")}
                className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                  sourceTab === "detected"
                    ? "bg-[#d6a054] font-semibold text-[#161310]"
                    : "text-[#a39686] hover:text-[#f2ece1]"
                }`}
              >
                <span>{detectedTabLabel}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sourceTab === "discogs"}
                onClick={() => setSourceTab("discogs")}
                className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                  sourceTab === "discogs"
                    ? "bg-[#d6a054] font-semibold text-[#161310]"
                    : "text-[#a39686] hover:text-[#f2ece1]"
                }`}
              >
                <Disc3 className="h-3 w-3 shrink-0" />
                <span>Discogs Photos</span>
              </button>
            </div>

            {sourceTab === "detected" ? (
              choices.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-ink/20 bg-[#15120f] px-3 py-6 text-center text-xs text-[#a39686]">
                  No detected crops yet. Switch to <strong className="text-[#f2ece1]">Discogs Photos</strong> to pick an original pressing photo.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {choices.map((option) => {
                    const isCurrent = option.filename === displaySlot.filename;
                    const isStaged =
                      pendingChange?.kind === "assign" && pendingChange.image === option.filename;
                    return (
                      <ArtworkTile
                        key={option.filename}
                        slot={option}
                        action={`Use ${option.label} for ${displaySlot.label}`}
                        selected={isCurrent}
                        staged={isStaged}
                        disabled={busy}
                        candidate
                        onClick={() => {
                          if (!selected || busy || !option.filename || !option.url) return;
                          if (isCurrent) {
                            setPendingChange(null);
                            return;
                          }
                          setPendingChange({
                            kind: "assign",
                            image: option.filename,
                            previewUrl: option.url,
                            label: option.label,
                            note: `Copies image from ${option.label} — other sides stay unchanged.`,
                            sourceUrl: option.source_url ?? null,
                            cx: option.cx ?? null,
                            cy: option.cy ?? null,
                            r: option.r ?? null,
                          });
                        }}
                        onZoom={zoom}
                      />
                    );
                  })}
                </div>
              )
            ) : (
              <DiscogsArtworkPicker
                key={releaseId}
                releaseId={releaseId}
                presentation="inline"
                defaultOpen
                requireConfirm={false}
                disabled={busy}
                selected={
                  pendingChange?.kind === "assign" ? pendingChange.image : displaySlot.source_url
                }
                onSelect={(url) => {
                  if (!selected || busy) return;
                  if (url === selected.source_url) {
                    setPendingChange(null);
                    return;
                  }
                  setPendingChange({
                    kind: "assign",
                    image: url,
                    previewUrl: url,
                    label: "Discogs photo",
                    note: `Will apply selected Discogs photo to ${selected.label} — other sides stay unchanged.`,
                    sourceUrl: url,
                    cx: null,
                    cy: null,
                    r: null,
                  });
                }}
                onZoom={zoom}
              />
            )}
          </div>
        </StudioFloatingPanel>
      )}

      {preview && (
        <ArtworkZoom
          title={preview.label}
          label={slotsHeading}
          src={preview.url}
          onClose={() => setPreview(null)}
        />
      )}
      {editingState && (
        <MediaArtCircleCropModal
          releaseId={releaseId}
          slot={editingState.slot}
          sourceLabel={editingState.sourceLabel}
          llmConfigured={llmConfigured}
          aiModel={aiModel}
          aiModelLabel={aiModelLabel}
          onClose={() => setEditingState(null)}
          onApplied={(res) => {
            setData(res);
            setPendingChange(null);
            onUpdated(res);
            onToast?.(
              editingState.sourceLabel
                ? `Cropped and applied to ${editingState.slot.label}`
                : `Updated crop for ${editingState.slot.label}`,
            );
          }}
        />
      )}
    </section>
  );
}
