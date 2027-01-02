import { Copy, Disc3, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import {
  DEFAULT_GLOW_COLORS,
  discName,
  getDiscSideLabels,
  MAX_PRESSING_DISCS,
  MAX_STAGE_DISCS,
  parseVinylPressing,
  PRESSING_COLOR_PRESETS,
  PRESSING_FINISH_OPTIONS,
  type PressingFinishOption,
  resolveVinylPressing,
} from "../lib/vinylPressing";
import type {
  FormatInfo,
  PressingDiscOverride,
  PressingOverrideRecord,
  VinylFinishType,
  VinylPackagingType,
  VinylSideArtMode,
} from "../types";
import { ArtworkZoom } from "./ArtworkZoom";
import { DiscogsArtworkPicker } from "./DiscogsArtworkPicker";
import { VinylDiscSvg } from "./VinylDiscSvg";

type ColorSlot = "base" | "secondary" | "tertiary" | "label_color";

const PACKAGING_OPTIONS: Array<{ value: VinylPackagingType | null; label: string }> = [
  { value: null, label: "Auto" },
  { value: "1lp", label: "1LP" },
  { value: "2lp", label: "2LP" },
  { value: "3lp", label: "3LP" },
  { value: "boxset", label: "Box Set" },
];

const FINISH_OPTION_MAP: Record<VinylFinishType, PressingFinishOption> =
  PRESSING_FINISH_OPTIONS.reduce(
    (acc, opt) => {
      acc[opt.value] = opt;
      return acc;
    },
    {} as Record<VinylFinishType, PressingFinishOption>,
  );

const HEX_RE = /^#[0-9a-f]{6}$/i;

function normalizeHex(raw: string | null | undefined, fallback: string): string {
  const cleaned = (raw ?? "").trim().toLowerCase();
  return HEX_RE.test(cleaned) ? cleaned : fallback;
}

export function sanitizePressingDiscsForSave(
  discs: PressingDiscOverride[],
): PressingDiscOverride[] {
  return discs.slice(0, MAX_PRESSING_DISCS).map((d) => {
    const opt = FINISH_OPTION_MAP[d.finish];
    return {
      label: d.label.trim().slice(0, 120),
      finish: d.finish,
      base: normalizeHex(d.base, "#151619"),
      secondary: normalizeHex(d.secondary, "#2a2d33"),
      tertiary: opt.showTertiary && d.tertiary ? normalizeHex(d.tertiary, "#e0dbd0") : null,
      label_color: d.label_color ? normalizeHex(d.label_color, "#c89648") : null,
      front_image: d.front_image ?? null,
      back_image: d.back_image ?? null,
      single_sided: Boolean(d.single_sided),
      front_art_mode: d.front_art_mode ?? null,
      back_art_mode: d.back_art_mode ?? null,
    };
  });
}

export function seedPressingDiscsFromFormats(formats: FormatInfo[]): PressingDiscOverride[] {
  const parsed = parseVinylPressing(formats);
  return parsed.discs
    .filter((d) => !d.medium)
    .map((d) => ({
      label: d.label,
      finish: d.finish,
      base: normalizeHex(d.base, "#151619"),
      secondary: normalizeHex(d.secondary, "#2a2d33"),
      tertiary: d.tertiary ? normalizeHex(d.tertiary, "#e0dbd0") : null,
      label_color: null,
    }));
}

function cloneDisc(d: PressingDiscOverride): PressingDiscOverride {
  return {
    label: d.label,
    finish: d.finish,
    base: d.base,
    secondary: d.secondary,
    tertiary: d.tertiary ?? null,
    label_color: d.label_color ?? null,
    front_image: d.front_image ?? null,
    back_image: d.back_image ?? null,
    single_sided: Boolean(d.single_sided),
    front_art_mode: d.front_art_mode ?? null,
    back_art_mode: d.back_art_mode ?? null,
  };
}

function buildInitialDraft(
  formats: FormatInfo[],
  savedOverride: PressingOverrideRecord | null,
  draftOverride: PressingOverrideRecord | null,
): { packaging: VinylPackagingType | null; discs: PressingDiscOverride[]; dirty: boolean } {
  if (draftOverride && draftOverride.discs.length > 0) {
    return {
      packaging: draftOverride.packaging ?? null,
      discs: draftOverride.discs.map(cloneDisc),
      dirty: true,
    };
  }
  if (savedOverride && savedOverride.discs.length > 0) {
    return {
      packaging: savedOverride.packaging ?? null,
      discs: savedOverride.discs.map(cloneDisc),
      dirty: false,
    };
  }
  return {
    packaging: null,
    discs: seedPressingDiscsFromFormats(formats),
    dirty: false,
  };
}

interface PressingOverrideEditorProps {
  releaseId: number;
  formats: FormatInfo[];
  coverSrc?: string | null;
  savedOverride: PressingOverrideRecord | null;
  draftOverride: PressingOverrideRecord | null;
  embedded?: boolean;
  hideSidePhotoPicker?: boolean;
  onSaveLocalOverride?: (payload: {
    packaging: VinylPackagingType | null;
    discs: PressingDiscOverride[];
  }) => PressingOverrideRecord | Promise<PressingOverrideRecord>;
  onResetLocalOverride?: () => void | Promise<void>;
  onDraftChange: (draft: PressingOverrideRecord | null) => void;
  onSaved: (record: PressingOverrideRecord) => void;
  onReset: () => void;
  onError: (msg: string | null) => void;
}

export function PressingOverrideEditor({
  releaseId,
  formats,
  coverSrc = null,
  savedOverride,
  draftOverride,
  embedded = false,
  hideSidePhotoPicker = false,
  onSaveLocalOverride,
  onResetLocalOverride,
  onDraftChange,
  onSaved,
  onReset,
  onError,
}: PressingOverrideEditorProps) {
  const initial = buildInitialDraft(formats, savedOverride, draftOverride);
  const [packaging, setPackaging] = useState<VinylPackagingType | null>(initial.packaging);
  const [discs, setDiscs] = useState<PressingDiscOverride[]>(initial.discs);
  const [artSide, setArtSide] = useState(0);
  const [isDirty, setIsDirty] = useState(initial.dirty);
  const [activeSlots, setActiveSlots] = useState<Record<number, ColorSlot>>({});
  const [discPage, setDiscPage] = useState(0);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [preview, setPreview] = useState<{ url: string; label: string } | null>(null);
  const latestRef = useRef<{ packaging: VinylPackagingType | null; discs: PressingDiscOverride[] }>({
    packaging: initial.packaging,
    discs: initial.discs,
  });

  const discogsSpec = useMemo(() => parseVinylPressing(formats), [formats]);
  const discogsVinylDiscs = useMemo(
    () => discogsSpec.discs.filter((d) => !d.medium),
    [discogsSpec.discs],
  );
  const discLabelFor = (idx: number) =>
    idx < discogsVinylDiscs.length
      ? discName({ ...discogsSpec, discs: discogsVinylDiscs }, idx)
      : `LP ${idx + 1}`;

  const previewSpec = useMemo(
    () =>
      resolveVinylPressing(formats, {
        release_id: releaseId,
        packaging,
        discs,
        updated_at: savedOverride?.updated_at ?? "",
      }),
    [formats, releaseId, packaging, discs, savedOverride?.updated_at],
  );

  const pushDraft = (nextPkg: VinylPackagingType | null, nextDiscs: PressingDiscOverride[]) => {
    latestRef.current = { packaging: nextPkg, discs: nextDiscs };
    setPackaging(nextPkg);
    setDiscs(nextDiscs);
    setIsDirty(true);
    onDraftChange({
      release_id: releaseId,
      packaging: nextPkg,
      discs: nextDiscs,
      updated_at: savedOverride?.updated_at ?? "",
    });
  };

  const updateDisc = (idx: number, patch: Partial<PressingDiscOverride>) => {
    const cur = latestRef.current;
    const nextDiscs = cur.discs.map((d, i) => (i === idx ? { ...d, ...patch } : d));
    pushDraft(cur.packaging, nextDiscs);
  };

  const handleFinishChange = (idx: number, finish: VinylFinishType) => {
    const current = latestRef.current.discs[idx];
    if (!current) return;
    const opt = FINISH_OPTION_MAP[finish];
    const patch: Partial<PressingDiscOverride> = { finish };
    if (finish === "glow" && current.finish === "black") {
      patch.base = DEFAULT_GLOW_COLORS.base;
      patch.secondary = DEFAULT_GLOW_COLORS.secondary;
      if (/^(?:classic )?black$/i.test(current.label)) patch.label = "";
    }
    if (!opt.showTertiary && current.tertiary) {
      patch.tertiary = null;
      if ((activeSlots[idx] ?? "base") === "tertiary") {
        setActiveSlots((prev) => ({ ...prev, [idx]: "base" }));
      }
    }
    if (!opt.showSecondary && (activeSlots[idx] ?? "base") === "secondary") {
      setActiveSlots((prev) => ({ ...prev, [idx]: "base" }));
    }
    updateDisc(idx, patch);
  };

  const handleAddDisc = () => {
    const cur = latestRef.current;
    if (cur.discs.length >= MAX_PRESSING_DISCS) return;
    const source = cur.discs[cur.discs.length - 1] ?? {
      label: "",
      finish: "black" as VinylFinishType,
      base: "#151619",
      secondary: "#2a2d33",
      tertiary: null,
      label_color: null,
    };
    const nextDiscs = [
      ...cur.discs,
      {
        ...cloneDisc(source),
        front_image: null,
        back_image: null,
        front_art_mode: null,
        back_art_mode: null,
      },
    ];
    setDiscPage(Math.floor((nextDiscs.length - 1) / MAX_STAGE_DISCS));
    pushDraft(cur.packaging, nextDiscs);
  };

  const handleRemoveDisc = (idx: number) => {
    const cur = latestRef.current;
    if (cur.discs.length <= 1) return;
    const nextDiscs = cur.discs.filter((_, i) => i !== idx);
    setArtSide(0);
    setDiscPage((prev) =>
      Math.min(prev, Math.max(0, Math.ceil(nextDiscs.length / MAX_STAGE_DISCS) - 1)),
    );
    pushDraft(cur.packaging, nextDiscs);
  };

  const handleApplyFirstToAll = () => {
    const cur = latestRef.current;
    if (cur.discs.length <= 1) return;
    const first = cur.discs[0];
    pushDraft(
      cur.packaging,
      cur.discs.map((d) => ({
        ...cloneDisc(first),
        front_image: d.front_image,
        back_image: d.back_image,
        front_art_mode: d.front_art_mode ?? null,
        back_art_mode: d.back_art_mode ?? null,
      })),
    );
  };

  const handleSwatchClick = (idx: number, hex: string) => {
    const cur = latestRef.current;
    const slot = activeSlots[idx] ?? "base";
    const disc = cur.discs[idx];
    if (!disc) return;
    const opt = FINISH_OPTION_MAP[disc.finish];
    if (slot === "tertiary" && !opt.showTertiary) {
      updateDisc(idx, { base: hex });
      return;
    }
    if (slot === "secondary" && !opt.showSecondary) {
      updateDisc(idx, { base: hex });
      return;
    }
    updateDisc(idx, { [slot]: hex });
  };

  const handleSave = async () => {
    setSaving(true);
    onError(null);
    try {
      const cur = latestRef.current;
      const cleanDiscs = sanitizePressingDiscsForSave(cur.discs);
      const savedRecord = onSaveLocalOverride
        ? await onSaveLocalOverride({
            packaging: cur.packaging,
            discs: cleanDiscs,
          })
        : (
            await api.upsertPressingOverride(releaseId, {
              packaging: cur.packaging,
              discs: cleanDiscs,
            })
          ).override;
      if (savedRecord) {
        const nextDiscs = savedRecord.discs.map(cloneDisc);
        const nextPkg = savedRecord.packaging ?? null;
        latestRef.current = { packaging: nextPkg, discs: nextDiscs };
        setPackaging(nextPkg);
        setDiscs(nextDiscs);
        setIsDirty(false);
        onSaved(savedRecord);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save pressing override");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setArtSide(0);
    onError(null);
    if (!savedOverride) {
      const seeded = seedPressingDiscsFromFormats(formats);
      latestRef.current = { packaging: null, discs: seeded };
      setPackaging(null);
      setDiscs(seeded);
      setIsDirty(false);
      onDraftChange(null);
      return;
    }
    setResetting(true);
    try {
      if (onResetLocalOverride) {
        await onResetLocalOverride();
      } else {
        await api.deletePressingOverride(releaseId);
      }
      const seeded = seedPressingDiscsFromFormats(formats);
      latestRef.current = { packaging: null, discs: seeded };
      setPackaging(null);
      setDiscs(seeded);
      setIsDirty(false);
      onReset();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to reset pressing override");
    } finally {
      setResetting(false);
    }
  };

  const busy = saving || resetting;
  const totalDiscPages = Math.max(1, Math.ceil(discs.length / MAX_STAGE_DISCS));
  const safeDiscPage = Math.min(totalDiscPages - 1, Math.max(0, discPage));
  const discPageStart = safeDiscPage * MAX_STAGE_DISCS;
  const discPageEnd = Math.min(discs.length, discPageStart + MAX_STAGE_DISCS);
  const visibleEditorDiscs = discs.slice(discPageStart, discPageEnd);
  const artDisc = Math.floor(artSide / 2);
  const artDiscObj = discs[artDisc];
  const isBackArtField = artSide % 2 === 1;
  const artField = isBackArtField ? "back_image" : "front_image";
  const artModeField = isBackArtField ? "back_art_mode" : "front_art_mode";
  const currentArtMode = artDiscObj?.[artModeField] ?? null;
  const selectedArt = artDiscObj?.[artField];
  const effectiveArtMode: VinylSideArtMode =
    currentArtMode === "blank" ||
    (isBackArtField &&
      Boolean(artDiscObj?.single_sided) &&
      !selectedArt &&
      currentArtMode == null)
      ? "blank"
      : currentArtMode === "full" || artDiscObj?.finish === "picture"
        ? "full"
        : "label";
  const artModeOptions: Array<{ value: VinylSideArtMode; label: string }> =
    artDiscObj?.finish === "picture"
      ? [
          { value: "full", label: "Full disc" },
          { value: "blank", label: "Blank" },
        ]
      : [
          { value: "label", label: "Center label" },
          { value: "full", label: "Full disc" },
          { value: "blank", label: "Blank" },
        ];
  const inputCls =
    "mt-1 w-full rounded-[2px] border border-[rgba(242,236,225,0.16)] bg-[#15120f] px-2.5 py-1.5 text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none";

  return (
    <section
      data-testid="pressing-override-editor"
      className={
        embedded
          ? "border-t border-[rgba(246,241,232,0.12)] pt-5"
          : "border-t border-[rgba(246,241,232,0.12)] pt-6"
      }
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)]">
            <Disc3 className="h-3.5 w-3.5" />
            {embedded ? "Pressing & Disc Finish" : "Vinyl Pressing Appearance (Local Override)"}
          </h2>
          {savedOverride ? (
            <span className="rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/15 px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#d6a054]">
              {embedded ? "Custom" : "Custom local override"}
            </span>
          ) : (
            <span className="rounded-[2px] border border-[rgba(242,236,225,0.16)] bg-[#15120f] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686]">
              {embedded ? "Discogs metadata" : "Using Discogs metadata"}
            </span>
          )}
          {isDirty && (
            <span className="rounded-[2px] border border-[#85c299]/40 bg-[#85c299]/10 px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#85c299]">
              Unsaved preview
            </span>
          )}
        </div>
      </div>

      <div
        className={
          embedded
            ? "space-y-4"
            : "space-y-4 rounded-[3px] border border-[rgba(242,236,225,0.14)] bg-[#1d1915] p-4"
        }
      >
        <p className="font-serif text-[13.5px] italic text-[#a39686]">
          Override incomplete Discogs color or packaging metadata locally. Changes preview immediately
          on the stage without syncing to Discogs.
        </p>

        {/* Packaging & Disc Controls */}
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[rgba(242,236,225,0.10)] pb-3.5">
          <div>
            <div className="mb-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#a39686]">
              Packaging
            </div>
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Packaging override">
              {PACKAGING_OPTIONS.map((opt) => {
                const selected = packaging === opt.value;
                const display =
                  opt.value === null ? `Auto (${discogsSpec.shortPkg})` : opt.label;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => pushDraft(opt.value, latestRef.current.discs)}
                    className={`rounded-[2px] border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.06em] transition disabled:opacity-40 ${
                      selected
                        ? "border-[#d6a054] bg-[#d6a054]/20 text-[#f2ece1]"
                        : "border-[rgba(242,236,225,0.16)] bg-[#15120f] text-[#a39686] hover:border-[rgba(242,236,225,0.32)] hover:text-[#f2ece1]"
                    }`}
                  >
                    {display}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {discs.length > 1 && (
              <button
                type="button"
                disabled={busy}
                onClick={handleApplyFirstToAll}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.18)] bg-[#15120f] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#f2ece1] transition hover:border-[#d6a054] disabled:opacity-40"
              >
                <Copy className="h-3 w-3 text-[#d6a054]" />
                Apply LP 1 to all
              </button>
            )}
            <button
              type="button"
              disabled={busy || discs.length >= MAX_PRESSING_DISCS}
              onClick={handleAddDisc}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/15 px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#d6a054] transition hover:bg-[#d6a054]/25 disabled:opacity-40"
            >
              <Plus className="h-3 w-3" />
              Add Disc ({discs.length}/{MAX_PRESSING_DISCS})
            </button>
          </div>
        </div>

        {!hideSidePhotoPicker && (
          <div className="space-y-2 text-xs">
            <label className="block">
              Side artwork
              <select
                className={inputCls}
                disabled={busy}
                value={artSide}
                onChange={(event) => setArtSide(Number(event.target.value))}
              >
                {discs.flatMap((disc, idx) => {
                  const labels = getDiscSideLabels([], idx, true, previewSpec.discs[idx]);
                  const label = discLabelFor(idx);
                  return [
                    <option key={idx * 2} value={idx * 2}>
                      {label} · {labels.front}{disc.front_image ? " (custom)" : ""}
                    </option>,
                    <option key={idx * 2 + 1} value={idx * 2 + 1}>
                      {label} · {labels.back}{disc.back_image ? " (custom)" : ""}
                    </option>,
                  ];
                })}
              </select>
            </label>
            <div
              role="group"
              aria-label="Side artwork display mode"
              className="flex flex-wrap items-center gap-1"
            >
              {artModeOptions.map((opt) => {
                const selected = effectiveArtMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => {
                      if (opt.value === "blank") {
                        updateDisc(artDisc, { [artModeField]: "blank", [artField]: null });
                      } else if (opt.value === "full") {
                        updateDisc(artDisc, {
                          [artModeField]: artDiscObj?.finish === "picture" ? null : "full",
                        });
                      } else {
                        updateDisc(artDisc, { [artModeField]: "label" });
                      }
                    }}
                    className={`rounded-[2px] border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.06em] transition disabled:opacity-40 ${
                      selected
                        ? "border-[#d6a054] bg-[#d6a054]/20 text-[#f2ece1]"
                        : "border-[rgba(242,236,225,0.16)] bg-[#15120f] text-[#a39686] hover:border-[rgba(242,236,225,0.32)] hover:text-[#f2ece1]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="text-dim">
              {effectiveArtMode === "blank"
                ? "Shows a blank, unlabelled surface with no auto-detected artwork."
                : effectiveArtMode === "full"
                  ? "Choose a full-disc photo for this side (ideal for etched backs or picture discs). Saved artwork is visible in the public showcase."
                  : "Choose a center label photo for this side. Saved artwork is visible in the public showcase."}
            </p>
            {selectedArt && (
              <div className="flex items-center gap-2">
                <img
                  src={selectedArt}
                  referrerPolicy="no-referrer"
                  className="h-14 w-14 rounded-full object-cover"
                  alt="Selected artwork"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    updateDisc(artDisc, {
                      [artField]: null,
                      ...(currentArtMode === "full" ? { [artModeField]: null } : {}),
                    })
                  }
                  className="rounded-[2px] border border-ink/[0.16] px-2 py-1 font-mono text-[10px] text-muted transition hover:border-loss/50 hover:text-loss disabled:opacity-40"
                >
                  Remove side artwork
                </button>
              </div>
            )}
            <DiscogsArtworkPicker
              key={releaseId}
              presentation="floating"
              slotLabel="Side Artwork"
              requireConfirm
              releaseId={releaseId}
              disabled={busy}
              selected={selectedArt}
              onSelect={(url) => {
                if (
                  isBackArtField &&
                  artDiscObj?.single_sided &&
                  (!currentArtMode || currentArtMode === "blank")
                ) {
                  updateDisc(artDisc, { back_image: url, back_art_mode: "full" });
                } else if (currentArtMode === "blank") {
                  updateDisc(artDisc, { [artField]: url, [artModeField]: null });
                } else {
                  updateDisc(artDisc, { [artField]: url });
                }
              }}
              onZoom={(url, label) => setPreview({ url, label })}
            />
          </div>
        )}

        {/* Per-Disc Rows */}
        {totalDiscPages > 1 && (
          <div
            data-testid="editor-disc-pager"
            role="group"
            aria-label="Edit disc range"
            className="flex flex-wrap items-center gap-1.5"
          >
            {Array.from({ length: totalDiscPages }, (_, p) => {
              const pStart = p * MAX_STAGE_DISCS;
              const pEnd = Math.min(discs.length, pStart + MAX_STAGE_DISCS);
              const selected = p === safeDiscPage;
              return (
                <button
                  key={`editor-page-${p}`}
                  type="button"
                  aria-pressed={selected}
                  disabled={busy}
                  onClick={() => setDiscPage(p)}
                  className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] transition disabled:opacity-40 ${
                    selected
                      ? "border-[#d6a054] bg-[#d6a054]/20 text-[#f2ece1]"
                      : "border-[rgba(242,236,225,0.16)] bg-[#15120f] text-[#a39686] hover:border-[rgba(242,236,225,0.32)] hover:text-[#f2ece1]"
                  }`}
                >
                  {pStart + 1}–{pEnd}
                </button>
              );
            })}
          </div>
        )}
        <div className="space-y-3">
          {visibleEditorDiscs.map((disc, localIdx) => {
            const idx = discPageStart + localIdx;
            const finishOpt = FINISH_OPTION_MAP[disc.finish];
            const rawActiveSlot: ColorSlot = activeSlots[idx] ?? "base";
            const activeSlot: ColorSlot =
              disc.finish === "picture" && rawActiveSlot === "label_color"
                ? "base"
                : rawActiveSlot;
            const previewDisc = previewSpec.discs[idx] ?? {
              label: disc.label || finishOpt.label,
              finish: disc.finish,
              base: disc.base,
              secondary: disc.secondary,
              tertiary: disc.tertiary || undefined,
              labelColor: disc.label_color || "#c89648",
              singleSided: Boolean(disc.single_sided) || undefined,
              frontArtMode: disc.front_art_mode || undefined,
              backArtMode: disc.back_art_mode || undefined,
              size: discogsVinylDiscs[idx]?.size,
              rpm: discogsVinylDiscs[idx]?.rpm,
            };

            const slotBtnCls = (slot: ColorSlot) =>
              `flex items-center gap-1.5 rounded-[2px] border px-2 py-1 transition ${
                activeSlot === slot
                  ? "border-[#d6a054] bg-[#d6a054]/15 text-[#f2ece1]"
                  : "border-[rgba(242,236,225,0.14)] bg-[#1d1915] text-[#a39686] hover:border-[rgba(242,236,225,0.28)]"
              }`;

            return (
              <div
                key={`disc-editor-${idx}`}
                data-testid={`pressing-disc-row-${idx}`}
                className="rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#15120f] p-3"
              >
                <div className={embedded ? "flex flex-col gap-3" : "flex flex-col gap-3 sm:flex-row sm:items-start"}>
                  {/* Live 56px disc preview */}
                  <div
                    className={
                      embedded
                        ? "flex items-center justify-between gap-3"
                        : "flex items-center justify-between gap-3 sm:flex-col sm:items-center sm:gap-1.5"
                    }
                  >
                    <div
                      className={
                        embedded
                          ? "flex items-center gap-2.5"
                          : "flex items-center gap-2.5 sm:flex-col sm:gap-1.5"
                      }
                    >
                      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-full ring-1 ring-[rgba(242,236,225,0.18)]">
                        <VinylDiscSvg
                          disc={previewDisc}
                          uid={`override-preview-${releaseId}-${idx}`}
                          isBackFace={idx === artDisc && artField === "back_image"}
                          patternSeed={`${releaseId}-${idx}`}
                          coverSrc={coverSrc}
                          liveLiquid
                          mini
                        />
                      </div>
                      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#f2ece1]">
                        {discLabelFor(idx)}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove LP ${idx + 1}`}
                      disabled={busy || discs.length <= 1}
                      onClick={() => handleRemoveDisc(idx)}
                      className={`inline-flex items-center gap-1 rounded-[2px] border border-[rgba(242,236,225,0.14)] px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686] transition hover:border-[#d98276]/55 hover:text-[#d98276] disabled:cursor-not-allowed disabled:opacity-30 ${
                        embedded ? "" : "sm:hidden"
                      }`}
                    >
                      <Trash2 className="h-3 w-3" />
                      Remove
                    </button>
                  </div>

                  {/* Finish, label, colors & swatch palette */}
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div
                      className={
                        embedded
                          ? "grid grid-cols-1 gap-2.5"
                          : "grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,175px)_minmax(0,1fr)_auto] sm:items-end"
                      }
                    >
                      <label className="block">
                        <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#796d5e]">
                          Finish
                        </span>
                        <select
                          aria-label={`LP ${idx + 1} finish`}
                          value={disc.finish}
                          disabled={busy}
                          onChange={(e) =>
                            handleFinishChange(idx, e.target.value as VinylFinishType)
                          }
                          className={`${inputCls} h-[32px]`}
                        >
                          {PRESSING_FINISH_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block">
                        <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#796d5e]">
                          Variant Label
                        </span>
                        <input
                          type="text"
                          maxLength={120}
                          aria-label={`LP ${idx + 1} variant label`}
                          value={disc.label}
                          disabled={busy}
                          onChange={(e) => updateDisc(idx, { label: e.target.value })}
                          placeholder={finishOpt.label}
                          className={`${inputCls} h-[32px]`}
                        />
                      </label>

                      {!embedded && (
                        <button
                          type="button"
                          aria-label={`Remove LP ${idx + 1}`}
                          title="Remove disc"
                          disabled={busy || discs.length <= 1}
                          onClick={() => handleRemoveDisc(idx)}
                          className="hidden h-[32px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[rgba(242,236,225,0.14)] px-2 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686] transition hover:border-[#d98276]/55 hover:text-[#d98276] disabled:cursor-not-allowed disabled:opacity-30 sm:inline-flex"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-[#796d5e]">{finishOpt.hint}</p>
                      <button
                        type="button"
                        aria-label={`LP ${idx + 1} single-sided`}
                        aria-pressed={Boolean(disc.single_sided)}
                        disabled={busy}
                        onClick={() => {
                          const nextSingleSided = !disc.single_sided;
                          const patch: Partial<PressingDiscOverride> = {
                            single_sided: nextSingleSided,
                          };
                          if (
                            nextSingleSided &&
                            disc.back_image &&
                            disc.back_art_mode == null
                          ) {
                            patch.back_art_mode = "full";
                          }
                          updateDisc(idx, patch);
                        }}
                        className={`rounded-[2px] border px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.06em] transition disabled:opacity-40 ${
                          disc.single_sided
                            ? "border-[#d6a054] bg-[#d6a054]/20 text-[#f2ece1]"
                            : "border-[rgba(242,236,225,0.16)] bg-[#1d1915] text-[#a39686] hover:border-[rgba(242,236,225,0.32)] hover:text-[#f2ece1]"
                        }`}
                      >
                        Single-sided (blank / etched back)
                      </button>
                    </div>

                    {hideSidePhotoPicker && (() => {
                      const sideLabels = getDiscSideLabels([], idx, true, previewSpec.discs[idx]);
                      const rowModes: Array<{ value: VinylSideArtMode; label: string }> =
                        disc.finish === "picture"
                          ? [
                              { value: "full", label: "Full Disc" },
                              { value: "blank", label: "Blank" },
                            ]
                          : [
                              { value: "label", label: "Label" },
                              { value: "full", label: "Full Disc" },
                              { value: "blank", label: "Blank" },
                            ];
                      const sideConfigs = [
                        {
                          isBack: false,
                          name: sideLabels.front,
                          modeField: "front_art_mode" as const,
                          imgField: "front_image" as const,
                          rawMode: disc.front_art_mode ?? null,
                          imgUrl: disc.front_image ?? null,
                        },
                        {
                          isBack: true,
                          name: sideLabels.back,
                          modeField: "back_art_mode" as const,
                          imgField: "back_image" as const,
                          rawMode: disc.back_art_mode ?? null,
                          imgUrl: disc.back_image ?? null,
                        },
                      ];
                      return (
                        <div className="space-y-1.5 rounded-[2px] border border-[rgba(242,236,225,0.08)] bg-[#1d1915]/60 px-2.5 py-2">
                          <p className="font-mono text-[9px] uppercase tracking-[0.06em] text-[#796d5e]">
                            Artwork mode · pick photos in Labels &amp; Photos
                          </p>
                          {sideConfigs.map((sc) => {
                            const eff: VinylSideArtMode =
                              sc.rawMode === "blank" ||
                              (sc.isBack &&
                                Boolean(disc.single_sided) &&
                                !sc.imgUrl &&
                                sc.rawMode == null)
                                ? "blank"
                                : sc.rawMode === "full" || disc.finish === "picture"
                                  ? "full"
                                  : "label";
                            return (
                              <div
                                key={`${idx}-${sc.modeField}`}
                                className="flex flex-wrap items-center justify-between gap-2"
                              >
                                <span className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686]">
                                  {sc.name}
                                </span>
                                <div className="flex flex-wrap items-center gap-1">
                                  <div
                                    role="group"
                                    aria-label={`LP ${idx + 1} ${sc.name} artwork mode`}
                                    className="inline-flex overflow-hidden rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f]"
                                  >
                                    {rowModes.map((opt, oi) => {
                                      const sel = eff === opt.value;
                                      return (
                                        <button
                                          key={opt.value}
                                          type="button"
                                          aria-pressed={sel}
                                          disabled={busy}
                                          onClick={() => {
                                            setArtSide(idx * 2 + (sc.isBack ? 1 : 0));
                                            if (opt.value === "blank") {
                                              updateDisc(idx, {
                                                [sc.modeField]: "blank",
                                                [sc.imgField]: null,
                                              });
                                            } else if (opt.value === "full") {
                                              updateDisc(idx, {
                                                [sc.modeField]:
                                                  disc.finish === "picture" ? null : "full",
                                              });
                                            } else {
                                              updateDisc(idx, { [sc.modeField]: "label" });
                                            }
                                          }}
                                          className={`min-h-[28px] px-2.5 py-1.5 font-mono text-[9px] uppercase tracking-[0.05em] transition disabled:opacity-40 ${
                                            oi > 0 ? "border-l border-[rgba(242,236,225,0.1)]" : ""
                                          } ${
                                            sel
                                              ? "bg-[#d6a054]/25 font-semibold text-[#f2ece1]"
                                              : "text-[#a39686] hover:text-[#f2ece1]"
                                          }`}
                                        >
                                          {opt.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                  {sc.imgUrl && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      aria-label={`Clear LP ${idx + 1} ${sc.name} custom URL`}
                                      onClick={() =>
                                        updateDisc(idx, {
                                          [sc.imgField]: null,
                                          ...(sc.rawMode === "full"
                                            ? { [sc.modeField]: null }
                                            : {}),
                                        })
                                      }
                                      className="min-h-[28px] rounded-[2px] border border-[rgba(242,236,225,0.14)] px-2 py-1 font-mono text-[9px] uppercase text-[#a39686] transition hover:border-[#d98276]/55 hover:text-[#d98276] disabled:opacity-40"
                                    >
                                      Clear URL
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}

                    {/* Active color slot pickers */}
                    <div className="flex flex-wrap items-center gap-2">
                      {/* Primary */}
                      <div className={slotBtnCls("base")}>
                        <span
                          className="relative h-5 w-5 shrink-0 overflow-hidden rounded-[2px] border border-[rgba(242,236,225,0.28)]"
                          style={{ backgroundColor: normalizeHex(disc.base, "#151619") }}
                        >
                          <input
                            type="color"
                            aria-label={`LP ${idx + 1} primary color`}
                            value={normalizeHex(disc.base, "#151619")}
                            disabled={busy}
                            onFocus={() => setActiveSlots((prev) => ({ ...prev, [idx]: "base" }))}
                            onChange={(e) => {
                              setActiveSlots((prev) => ({ ...prev, [idx]: "base" }));
                              updateDisc(idx, { base: e.target.value.toLowerCase() });
                            }}
                            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                          />
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveSlots((prev) => ({ ...prev, [idx]: "base" }))}
                          className="text-left"
                        >
                          <div className="font-mono text-[9px] uppercase tracking-[0.06em] text-[#796d5e]">
                            {finishOpt.primaryLabel}
                          </div>
                          <div className="font-mono text-[10px] tabular-nums text-[#f2ece1]">
                            {normalizeHex(disc.base, "#151619")}
                          </div>
                        </button>
                      </div>

                      {/* Secondary */}
                      {finishOpt.showSecondary && (
                        <div className={slotBtnCls("secondary")}>
                          <span
                            className="relative h-5 w-5 shrink-0 overflow-hidden rounded-[2px] border border-[rgba(242,236,225,0.28)]"
                            style={{ backgroundColor: normalizeHex(disc.secondary, "#2a2d33") }}
                          >
                            <input
                              type="color"
                              aria-label={`LP ${idx + 1} secondary color`}
                              value={normalizeHex(disc.secondary, "#2a2d33")}
                              disabled={busy}
                              onFocus={() =>
                                setActiveSlots((prev) => ({ ...prev, [idx]: "secondary" }))
                              }
                              onChange={(e) => {
                                setActiveSlots((prev) => ({ ...prev, [idx]: "secondary" }));
                                updateDisc(idx, { secondary: e.target.value.toLowerCase() });
                              }}
                              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                            />
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setActiveSlots((prev) => ({ ...prev, [idx]: "secondary" }))
                            }
                            className="text-left"
                          >
                            <div className="font-mono text-[9px] uppercase tracking-[0.06em] text-[#796d5e]">
                              {finishOpt.secondaryLabel}
                            </div>
                            <div className="font-mono text-[10px] tabular-nums text-[#f2ece1]">
                              {normalizeHex(disc.secondary, "#2a2d33")}
                            </div>
                          </button>
                        </div>
                      )}

                      {/* Optional Tertiary */}
                      {finishOpt.showTertiary &&
                        (disc.tertiary ? (
                          <div className={slotBtnCls("tertiary")}>
                            <span
                              className="relative h-5 w-5 shrink-0 overflow-hidden rounded-[2px] border border-[rgba(242,236,225,0.28)]"
                              style={{ backgroundColor: normalizeHex(disc.tertiary, "#e0dbd0") }}
                            >
                              <input
                                type="color"
                                aria-label={`LP ${idx + 1} tertiary color`}
                                value={normalizeHex(disc.tertiary, "#e0dbd0")}
                                disabled={busy}
                                onFocus={() =>
                                  setActiveSlots((prev) => ({ ...prev, [idx]: "tertiary" }))
                                }
                                onChange={(e) => {
                                  setActiveSlots((prev) => ({ ...prev, [idx]: "tertiary" }));
                                  updateDisc(idx, { tertiary: e.target.value.toLowerCase() });
                                }}
                                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                              />
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setActiveSlots((prev) => ({ ...prev, [idx]: "tertiary" }))
                              }
                              className="text-left"
                            >
                              <div className="font-mono text-[9px] uppercase tracking-[0.06em] text-[#796d5e]">
                                {finishOpt.tertiaryLabel}
                              </div>
                              <div className="font-mono text-[10px] tabular-nums text-[#f2ece1]">
                                {normalizeHex(disc.tertiary, "#e0dbd0")}
                              </div>
                            </button>
                            <button
                              type="button"
                              aria-label={`Clear LP ${idx + 1} tertiary color`}
                              disabled={busy}
                              onClick={() => {
                                updateDisc(idx, { tertiary: null });
                                if (activeSlot === "tertiary") {
                                  setActiveSlots((prev) => ({ ...prev, [idx]: "base" }));
                                }
                              }}
                              className="-my-1 -mr-1 ml-0.5 inline-flex h-7 w-7 items-center justify-center rounded-[2px] font-mono text-[11px] text-[#796d5e] transition hover:text-[#d98276]"
                            >
                              ×
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setActiveSlots((prev) => ({ ...prev, [idx]: "tertiary" }));
                              updateDisc(idx, { tertiary: "#e0dbd0" });
                            }}
                            className="rounded-[2px] border border-dashed border-[rgba(242,236,225,0.22)] px-2.5 py-2 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686] transition hover:border-[#d6a054] hover:text-[#f2ece1] disabled:opacity-40"
                          >
                            + {finishOpt.tertiaryLabel}
                          </button>
                        ))}

                      {/* Optional Center Label (unused on full-bleed Picture Discs) */}
                      {disc.finish !== "picture" &&
                        (disc.label_color ? (
                          <div className={slotBtnCls("label_color")}>
                            <span
                              className="relative h-5 w-5 shrink-0 overflow-hidden rounded-[2px] border border-[rgba(242,236,225,0.28)]"
                              style={{ backgroundColor: normalizeHex(disc.label_color, "#c89648") }}
                            >
                              <input
                                type="color"
                                aria-label={`LP ${idx + 1} center label color`}
                                value={normalizeHex(disc.label_color, "#c89648")}
                                disabled={busy}
                                onFocus={() =>
                                  setActiveSlots((prev) => ({ ...prev, [idx]: "label_color" }))
                                }
                                onChange={(e) => {
                                  setActiveSlots((prev) => ({ ...prev, [idx]: "label_color" }));
                                  updateDisc(idx, { label_color: e.target.value.toLowerCase() });
                                }}
                                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                              />
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setActiveSlots((prev) => ({ ...prev, [idx]: "label_color" }))
                              }
                              className="text-left"
                            >
                              <div className="font-mono text-[9px] uppercase tracking-[0.06em] text-[#796d5e]">
                                Center Label
                              </div>
                              <div className="font-mono text-[10px] tabular-nums text-[#f2ece1]">
                                {normalizeHex(disc.label_color, "#c89648")}
                              </div>
                            </button>
                            <button
                              type="button"
                              aria-label={`Reset LP ${idx + 1} center label color`}
                              disabled={busy}
                              onClick={() => {
                                updateDisc(idx, { label_color: null });
                                if (activeSlot === "label_color") {
                                  setActiveSlots((prev) => ({ ...prev, [idx]: "base" }));
                                }
                              }}
                              className="ml-0.5 font-mono text-[9.5px] text-[#796d5e] hover:text-[#d98276]"
                            >
                              ×
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setActiveSlots((prev) => ({ ...prev, [idx]: "label_color" }));
                              updateDisc(idx, { label_color: "#c89648" });
                            }}
                            className="rounded-[2px] border border-dashed border-[rgba(242,236,225,0.22)] px-2.5 py-2 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686] transition hover:border-[#d6a054] hover:text-[#f2ece1] disabled:opacity-40"
                          >
                            + Center Label
                          </button>
                        ))}
                    </div>

                    {/* Quick vinyl color swatch palette targeting active slot */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span className="mr-1 font-mono text-[9px] uppercase tracking-[0.06em] text-[#796d5e]">
                        Swatches →{" "}
                        {activeSlot === "base"
                          ? finishOpt.primaryLabel
                          : activeSlot === "secondary"
                            ? finishOpt.secondaryLabel
                            : activeSlot === "tertiary"
                              ? finishOpt.tertiaryLabel
                              : "Center Label"}
                      </span>
                      {PRESSING_COLOR_PRESETS.map((swatch) => {
                        const currentVal =
                          activeSlot === "base"
                            ? disc.base
                            : activeSlot === "secondary"
                              ? disc.secondary
                              : activeSlot === "tertiary"
                                ? disc.tertiary
                                : disc.label_color;
                        const active =
                          Boolean(currentVal) && currentVal?.toLowerCase() === swatch.hex;
                        return (
                          <button
                            key={swatch.hex}
                            type="button"
                            title={`${swatch.name} (${swatch.hex})`}
                            aria-label={`Apply ${swatch.name} swatch to LP ${idx + 1} ${activeSlot}`}
                            disabled={busy}
                            onClick={() => handleSwatchClick(idx, swatch.hex)}
                            className={`h-6 w-6 rounded-full border transition hover:scale-110 disabled:opacity-40 ${
                              active
                                ? "border-[#d6a054] ring-1 ring-[#d6a054]"
                                : "border-[rgba(242,236,225,0.28)]"
                            }`}
                            style={{ backgroundColor: swatch.hex }}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Save / Reset Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(242,236,225,0.10)] pt-3">
          <button
            type="button"
            disabled={busy || (!savedOverride && !isDirty)}
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.18)] px-3 py-2 font-mono text-[10px] uppercase tracking-[0.07em] text-[#a39686] transition hover:border-[#d98276]/55 hover:text-[#d98276] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {resetting ? "Resetting..." : onResetLocalOverride ? "Reset to Default" : "Reset to Discogs"}
          </button>
          <button
            type="button"
            disabled={busy || (Boolean(savedOverride) && !isDirty)}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3.5 py-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#161310] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "Saving..." : "Save Pressing Override"}
          </button>
        </div>
      </div>
      {preview && (
        <ArtworkZoom
          title={preview.label}
          label="Side Artwork"
          src={preview.url}
          onClose={() => setPreview(null)}
        />
      )}
    </section>
  );
}
