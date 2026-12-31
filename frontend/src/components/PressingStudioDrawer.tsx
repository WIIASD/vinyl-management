import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Disc3,
  Image as ImageIcon,
  LayoutList,
  Link2,
  Loader2,
  Music2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { OverlayHostProvider } from "../lib/overlayHost";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useDialogFocus } from "../lib/useDialogFocus";
import type { VinylPressingSpec } from "../lib/vinylPressing";
import type {
  InnerSleeve,
  MediaArt,
  MediaArtCategory,
  MediaArtSlotsResponse,
  MediaArtStatusResponse,
  PressingDiscOverride,
  PressingOverrideRecord,
  ReleaseDetail,
  ReleaseSummary,
  VinylPackagingType,
} from "../types";
import { CoverArt } from "./CoverArt";
import { CoverPickerBody } from "./CoverPickerModal";
import { InnerSleeveEditor } from "./InnerSleeveEditor";
import { MediaArtSlotsManager } from "./MediaArtSlotsManager";
import { PressingOverrideEditor } from "./PressingOverrideEditor";
import { ReleasePreviewEditor } from "./ReleasePreviewEditor";

export type PressingStudioTab = "sleeve" | "discs" | "previews";
export type StudioQueueSection = "attention" | "photos" | "covers" | "previews";

export function normalizePressingStudioTab(
  raw: PressingStudioTab | "audio" | null | undefined,
): PressingStudioTab {
  if (raw === "sleeve" || raw === "discs" || raw === "previews") return raw;
  if (raw === "audio") return "previews";
  return "discs";
}

export interface PressingStudioDrawerProps {
  open: boolean;
  initialTab: PressingStudioTab | "audio";
  onClose: () => void;
  release: ReleaseSummary;
  detail: ReleaseDetail | null;
  coverSrc: string | null;
  pressing: VinylPressingSpec;
  mediaArtStatus: MediaArtStatusResponse | null;
  selectedAiModel: string;
  onSelectAiModel: (modelId: string) => void;
  discogsConfigured: boolean;
  savingMediaArt: boolean;
  scanningMediaArt: boolean;
  autoCroppingMediaArt: boolean;
  rescanningMediaArt: boolean;
  onToggleMediaArt: () => void;
  onAiScanMediaArt: () => void;
  onAiAutoCropMediaArt: () => void;
  onRescanMediaArt: () => void;
  slotsRefreshKey: string;
  onMediaArtUpdated: (res: MediaArtSlotsResponse) => void;
  draftPressing: PressingOverrideRecord | null;
  onDraftPressingChange: (draft: PressingOverrideRecord | null) => void;
  onSaveDraftPressing?: () => Promise<boolean>;
  onPressingSaved: (record: PressingOverrideRecord) => void;
  onPressingReset: () => void;
  onCoverUpdated: () => void;
  onBackCoverChange: (url: string | null) => void;
  onGatefoldChange: (url: string | null, rightUrl?: string | null, automatic?: boolean) => void;
  onInnerSleevesChange: (sleeves: InnerSleeve[]) => void;
  onPreviewsChanged?: () => void;
  queueReleaseIds?: number[];
  onSelectQueueRelease?: (releaseId: number, tab: PressingStudioTab) => void;
  onOpenMediaAiQueue?: (section?: StudioQueueSection) => void;
  error?: string | null;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
  sandboxMode?: boolean;
  onSaveLocalOverride?: (payload: {
    packaging: VinylPackagingType | null;
    discs: PressingDiscOverride[];
  }) => PressingOverrideRecord | Promise<PressingOverrideRecord>;
  onResetLocalOverride?: () => void | Promise<void>;
  onSandboxFrontCoverChange?: (
    url: string | null,
    source?: "custom_url" | "custom_upload",
  ) => void;
  onSandboxBackCoverChange?: (url: string | null) => void;
  onSandboxGatefoldChange?: (url: string | null) => void;
  onSandboxUploadFile?: (file: File) => Promise<string>;
  onSandboxMediaArtChange?: (art: MediaArt | null) => void;
}

type PendingStudioNav =
  | { kind: "queue-step"; releaseId: number; tab: PressingStudioTab }
  | { kind: "open-queue"; section: StudioQueueSection };

function formatShortModelLabel(
  modelId: string,
  models?: { id: string; short_label: string }[],
): string {
  const hit = models?.find((m) => m.id === modelId)?.short_label;
  if (hit) return hit;
  const parts = modelId.split("/");
  return (parts[parts.length - 1] || modelId).slice(0, 24);
}

function formatModelOptionLabel(opt: { label: string; short_label: string }): string {
  const label = opt.label.trim();
  const short = opt.short_label.trim();
  if (!short || label.toLowerCase().includes(short.toLowerCase())) {
    return label;
  }
  return `${label} (${short})`;
}

const MAX_LOCAL_UPLOAD_BYTES = 10 * 1024 * 1024;
const SAFE_IMAGE_URL_RE = /^(?:https?:\/\/|data:image\/)/i;

function isValidLocalImageUrl(raw: string): boolean {
  return SAFE_IMAGE_URL_RE.test(raw.trim());
}

function updateMediaArtPool(
  current: MediaArt | null | undefined,
  category: MediaArtCategory,
  index: number,
  url: string | null,
): MediaArt | null {
  const next: MediaArt = {
    labels: [...(current?.labels ?? [])],
    discs: [...(current?.discs ?? [])],
    shells: [...(current?.shells ?? [])],
  };
  const arr = next[category];
  if (url) {
    while (arr.length <= index) arr.push("");
    arr[index] = url;
  } else if (index < arr.length) {
    arr[index] = "";
  }
  while (arr.length > 0 && !arr[arr.length - 1]) {
    arr.pop();
  }
  if (next.labels.length === 0 && next.discs.length === 0 && next.shells.length === 0) {
    return null;
  }
  return next;
}

interface LocalArtSlotOption {
  key: string;
  category: MediaArtCategory;
  index: number;
  label: string;
  url: string | null;
}

function buildLocalArtSlots(
  pressing: VinylPressingSpec,
  mediaArt: MediaArt | null | undefined,
  isVinyl: boolean,
  isOptical: boolean,
  isCassette: boolean,
): LocalArtSlotOption[] {
  if (isCassette) {
    const count = Math.max(2, mediaArt?.shells.length ?? 0);
    return Array.from({ length: count }, (_, i) => ({
      key: `shells:${i}`,
      category: "shells" as const,
      index: i,
      label: `Shell ${String.fromCharCode(65 + i)}`,
      url: mediaArt?.shells[i] || null,
    }));
  }
  if (isOptical) {
    const discCount = Math.max(1, pressing.discs.filter((d) => !d.medium).length);
    return Array.from({ length: discCount }, (_, i) => ({
      key: `discs:${i}`,
      category: "discs" as const,
      index: i,
      label: `${pressing.unit} ${i + 1}`,
      url: mediaArt?.discs[i] || null,
    }));
  }
  if (isVinyl) {
    const vinylDiscs = pressing.discs.filter((d) => !d.medium && !d.optical);
    const slots: LocalArtSlotOption[] = [];
    vinylDiscs.forEach((disc, i) => {
      const category: MediaArtCategory = disc.finish === "picture" ? "discs" : "labels";
      const pool = category === "discs" ? mediaArt?.discs : mediaArt?.labels;
      const sideA = 2 * i < 26 ? `Side ${String.fromCharCode(65 + 2 * i)}` : "Front";
      const sideB = 2 * i + 1 < 26 ? `Side ${String.fromCharCode(65 + 2 * i + 1)}` : "Back";
      slots.push({
        key: `${category}:${2 * i}`,
        category,
        index: 2 * i,
        label: `LP ${i + 1} · ${sideA}`,
        url: pool?.[2 * i] || null,
      });
      slots.push({
        key: `${category}:${2 * i + 1}`,
        category,
        index: 2 * i + 1,
        label: `LP ${i + 1} · ${sideB}`,
        url: pool?.[2 * i + 1] || null,
      });
    });
    return slots;
  }
  return [];
}

function SandboxCoverEditor({
  release,
  innerSleeveEditor,
  detail,
  showBack,
  showGatefold,
  onFrontCoverChange,
  onBackCoverChange,
  onGatefoldChange,
  onUploadFile,
  onError,
}: {
  release: ReleaseSummary;
  detail: ReleaseDetail | null;
  showBack: boolean;
  showGatefold: boolean;
  innerSleeveEditor?: ReactNode;
  onFrontCoverChange?: (url: string | null, source?: "custom_url" | "custom_upload") => void;
  onBackCoverChange?: (url: string | null) => void;
  onGatefoldChange?: (url: string | null) => void;
  onUploadFile?: (file: File) => Promise<string>;
  onError: (msg: string | null) => void;
}) {
  const showSleeveSubTabs = showBack || showGatefold;
  const [sleeveTab, setSleeveTab] = useState<"front" | "back" | "gatefold" | "inner">("front");
  const [frontUrl, setFrontUrl] = useState("");
  const [backUrl, setBackUrl] = useState("");
  const [gatefoldUrl, setGatefoldUrl] = useState("");
  const [uploading, setUploading] = useState<string | null>(null);
  const frontFileRef = useRef<HTMLInputElement | null>(null);
  const backFileRef = useRef<HTMLInputElement | null>(null);
  const gatefoldFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSleeveTab("front");
    setFrontUrl("");
    setBackUrl("");
    setGatefoldUrl("");
  }, [release.release_id]);

  useEffect(() => {
    if ((sleeveTab === "back" && !showBack) || (sleeveTab === "gatefold" && !showGatefold)) {
      setSleeveTab("front");
    }
  }, [sleeveTab, showBack, showGatefold]);

  const effectiveTab = !showSleeveSubTabs || (sleeveTab === "inner" && !innerSleeveEditor)
    ? "front"
    : sleeveTab === "back" && !showBack
      ? "front"
      : sleeveTab === "gatefold" && !showGatefold
        ? "front"
        : sleeveTab;

  const frontImage = detail?.cover_image ?? release.cover_image ?? null;
  const backImage = detail?.back_cover_image ?? null;
  const gatefoldImage = detail?.gatefold_image ?? null;
  const discogsCover = detail?.discogs_cover_image ?? null;
  const coverSource = detail?.cover_source ?? release.cover_source ?? "discogs";
  const sourceBadge =
    coverSource === "custom_upload"
      ? "Local Upload"
      : coverSource === "custom_url"
        ? "Custom URL"
        : "Sandbox Default";

  const applyUrl = (
    e: React.FormEvent,
    raw: string,
    onApply: (url: string) => void,
    clearInput: () => void,
  ) => {
    e.preventDefault();
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!isValidLocalImageUrl(trimmed)) {
      onError("Enter an https://, http://, or data:image/ URL.");
      return;
    }
    onError(null);
    onApply(trimmed);
    clearInput();
  };

  const handleUpload = async (
    kind: "front" | "back" | "gatefold",
    e: React.ChangeEvent<HTMLInputElement>,
    onApply: (dataUrl: string) => void,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !onUploadFile) return;
    if (file.size > MAX_LOCAL_UPLOAD_BYTES) {
      onError("Image exceeds maximum allowed size (10 MB).");
      return;
    }
    setUploading(kind);
    onError(null);
    try {
      const dataUrl = await onUploadFile(file);
      onApply(dataUrl);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not read image file.");
    } finally {
      setUploading(null);
    }
  };

  const subTabColsClass = showBack && showGatefold && !innerSleeveEditor ? "grid-cols-3" : "grid-cols-2";
  const inputCls =
    "min-w-0 flex-1 rounded-[2px] border border-ink/[0.16] bg-[#15120f] px-3 py-1.5 text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none";

  return (
    <div data-testid="sandbox-cover-editor" className="space-y-4">
      {showSleeveSubTabs && (
        <div
          role="tablist"
          aria-label="Sleeve artwork sections"
          data-testid="sleeve-sub-tabs"
          className={`grid ${subTabColsClass} gap-1 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-0.5`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === "front"}
            onClick={() => setSleeveTab("front")}
            className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
              effectiveTab === "front"
                ? "bg-[#d6a054] font-semibold text-[#161310]"
                : "text-[#a39686] hover:text-[#f2ece1]"
            }`}
          >
            <span>Front Cover</span>
          </button>
          {showBack && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === "back"}
              onClick={() => setSleeveTab("back")}
              className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                effectiveTab === "back"
                  ? "bg-[#d6a054] font-semibold text-[#161310]"
                  : "text-[#a39686] hover:text-[#f2ece1]"
              }`}
            >
              <span>Back Cover</span>
              {backImage && (
                <span
                  aria-label="Back cover set"
                  data-testid="sleeve-tab-back-dot"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#85c299]"
                />
              )}
            </button>
          )}
          {showGatefold && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === "gatefold"}
              onClick={() => setSleeveTab("gatefold")}
              className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                effectiveTab === "gatefold"
                  ? "bg-[#d6a054] font-semibold text-[#161310]"
                  : "text-[#a39686] hover:text-[#f2ece1]"
              }`}
            >
              <span>Gatefold</span>
              {gatefoldImage && (
                <span
                  aria-label="Gatefold set"
                  data-testid="sleeve-tab-gatefold-dot"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#85c299]"
                />
              )}
            </button>
          )}
          {innerSleeveEditor && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === "inner"}
              onClick={() => setSleeveTab("inner")}
              className="rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] text-muted hover:text-ink aria-selected:bg-accent aria-selected:font-semibold aria-selected:text-canvas"
            >
              Inner sleeves
            </button>
          )}
        </div>
      )}

      {effectiveTab === "inner" && innerSleeveEditor}
      {effectiveTab === "front" && (
        <div role="tabpanel" aria-label="Front Cover" className="space-y-4">
          <div className="flex items-center gap-3.5 border-b border-ink/[0.1] pb-4">
            <CoverArt
              src={frontImage}
              title={release.title}
              className="h-24 w-24 shrink-0 rounded-[1.5px] ring-1 ring-ink/10"
            />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.05em]">
                <span className="rounded-[2px] border border-ink/[0.14] bg-[#15120f] px-2 py-0.5 text-[#f2ece1]">
                  {sourceBadge}
                </span>
              </div>
              <p className="text-[11px] leading-snug text-[#a39686]">
                Changes save only in this browser&apos;s sandbox storage. Online cover search and
                Discogs gallery browsing apply only to synced releases.
              </p>
              {(frontImage || coverSource !== "discogs") && onFrontCoverChange && (
                <button
                  type="button"
                  disabled={uploading !== null}
                  onClick={() => onFrontCoverChange(null)}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 text-xs text-[#a39686] transition hover:border-[#d98276]/55 hover:text-[#f0b4ab] disabled:opacity-45"
                >
                  <RotateCcw className="h-3 w-3" />
                  {discogsCover ? "Reset to Discogs" : "Remove Cover"}
                </button>
              )}
            </div>
          </div>

          <form
            onSubmit={(e) =>
              applyUrl(
                e,
                frontUrl,
                (url) => onFrontCoverChange?.(url, "custom_url"),
                () => setFrontUrl(""),
              )
            }
            className="space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={`sandbox-front-url-${release.release_id}`}
                className="flex items-center gap-1.5 text-xs font-medium text-[#f2ece1]"
              >
                <Link2 className="h-3.5 w-3.5 text-[#89b4c4]" />
                Paste Image URL
              </label>
              {onUploadFile && (
                <>
                  <input
                    ref={frontFileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    aria-label="Upload front cover image"
                    onChange={(e) =>
                      void handleUpload("front", e, (dataUrl) =>
                        onFrontCoverChange?.(dataUrl, "custom_upload"),
                      )
                    }
                  />
                  <button
                    type="button"
                    disabled={uploading !== null}
                    onClick={() => frontFileRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2 py-0.5 text-[11px] font-medium text-[#e6c38d] transition hover:bg-[#d6a054]/20 disabled:opacity-45"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    {uploading === "front" ? "Reading…" : "Upload Image"}
                  </button>
                </>
              )}
            </div>
            <div className="flex gap-2">
              <input
                id={`sandbox-front-url-${release.release_id}`}
                type="text"
                inputMode="url"
                value={frontUrl}
                onChange={(e) => setFrontUrl(e.target.value)}
                placeholder="https://... or data:image/..."
                className={inputCls}
              />
              <button
                type="submit"
                disabled={uploading !== null || !frontUrl.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                Apply URL
              </button>
            </div>
          </form>
        </div>
      )}

      {effectiveTab === "back" && showBack && (
        <div role="tabpanel" aria-label="Back Cover" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-[#f2ece1]">
              <RotateCw className="h-3.5 w-3.5 text-[#d6a054]" />
              Back Cover
            </span>
            {backImage && onBackCoverChange && (
              <button
                type="button"
                disabled={uploading !== null}
                onClick={() => onBackCoverChange(null)}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 text-xs text-[#a39686] transition hover:border-[#d98276]/55 hover:text-[#f0b4ab] disabled:opacity-45"
              >
                <X className="h-3 w-3" />
                Remove Back Cover
              </button>
            )}
          </div>
          <p className="text-[11px] leading-snug text-[#a39686]">
            Set a local image URL or upload to preview flipping this sandbox sleeve over on stage.
          </p>
          {backImage && (
            <div className="flex items-center gap-3 rounded-[2px] border border-ink/[0.1] bg-[#15120f] p-2.5">
              <img
                src={backImage}
                alt="Sandbox back cover"
                referrerPolicy="no-referrer"
                className="h-20 w-20 shrink-0 rounded-[1.5px] bg-[#1d1915] object-contain ring-1 ring-ink/10"
              />
              <span className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-[#f2ece1]">
                Custom back cover
              </span>
            </div>
          )}
          <form
            onSubmit={(e) =>
              applyUrl(e, backUrl, (url) => onBackCoverChange?.(url), () => setBackUrl(""))
            }
            className="space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={`sandbox-back-url-${release.release_id}`}
                className="flex items-center gap-1.5 text-xs font-medium text-[#f2ece1]"
              >
                <Link2 className="h-3.5 w-3.5 text-[#89b4c4]" />
                Paste Image URL
              </label>
              {onUploadFile && (
                <>
                  <input
                    ref={backFileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    aria-label="Upload back cover image"
                    onChange={(e) =>
                      void handleUpload("back", e, (dataUrl) => onBackCoverChange?.(dataUrl))
                    }
                  />
                  <button
                    type="button"
                    disabled={uploading !== null}
                    onClick={() => backFileRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2 py-0.5 text-[11px] font-medium text-[#e6c38d] transition hover:bg-[#d6a054]/20 disabled:opacity-45"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    {uploading === "back" ? "Reading…" : "Upload Image"}
                  </button>
                </>
              )}
            </div>
            <div className="flex gap-2">
              <input
                id={`sandbox-back-url-${release.release_id}`}
                type="text"
                inputMode="url"
                value={backUrl}
                onChange={(e) => setBackUrl(e.target.value)}
                placeholder="https://... or data:image/..."
                className={inputCls}
              />
              <button
                type="submit"
                disabled={uploading !== null || !backUrl.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                Apply URL
              </button>
            </div>
          </form>
        </div>
      )}

      {effectiveTab === "gatefold" && showGatefold && (
        <div role="tabpanel" aria-label="Gatefold" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-[#f2ece1]">
              <BookOpen className="h-3.5 w-3.5 text-[#d6a054]" />
              Gatefold Interior
            </span>
            {gatefoldImage && onGatefoldChange && (
              <button
                type="button"
                disabled={uploading !== null}
                onClick={() => onGatefoldChange(null)}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 text-xs text-[#a39686] transition hover:border-[#d98276]/55 hover:text-[#f0b4ab] disabled:opacity-45"
              >
                <X className="h-3 w-3" />
                Remove Gatefold Interior
              </button>
            )}
          </div>
          <p className="text-[11px] leading-snug text-[#a39686]">
            Set a local spread image URL or upload to preview Open Gatefold on this sandbox sleeve.
          </p>
          {gatefoldImage && (
            <div className="rounded-[2px] border border-ink/[0.1] bg-[#15120f] p-2.5">
              <img
                src={gatefoldImage}
                alt="Sandbox gatefold interior"
                referrerPolicy="no-referrer"
                className="max-h-36 w-full object-contain"
              />
            </div>
          )}
          <form
            onSubmit={(e) =>
              applyUrl(
                e,
                gatefoldUrl,
                (url) => onGatefoldChange?.(url),
                () => setGatefoldUrl(""),
              )
            }
            className="space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={`sandbox-gatefold-url-${release.release_id}`}
                className="flex items-center gap-1.5 text-xs font-medium text-[#f2ece1]"
              >
                <Link2 className="h-3.5 w-3.5 text-[#89b4c4]" />
                Paste Image URL
              </label>
              {onUploadFile && (
                <>
                  <input
                    ref={gatefoldFileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    aria-label="Upload gatefold image"
                    onChange={(e) =>
                      void handleUpload("gatefold", e, (dataUrl) => onGatefoldChange?.(dataUrl))
                    }
                  />
                  <button
                    type="button"
                    disabled={uploading !== null}
                    onClick={() => gatefoldFileRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2 py-0.5 text-[11px] font-medium text-[#e6c38d] transition hover:bg-[#d6a054]/20 disabled:opacity-45"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    {uploading === "gatefold" ? "Reading…" : "Upload Image"}
                  </button>
                </>
              )}
            </div>
            <div className="flex gap-2">
              <input
                id={`sandbox-gatefold-url-${release.release_id}`}
                type="text"
                inputMode="url"
                value={gatefoldUrl}
                onChange={(e) => setGatefoldUrl(e.target.value)}
                placeholder="https://... or data:image/..."
                className={inputCls}
              />
              <button
                type="submit"
                disabled={uploading !== null || !gatefoldUrl.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                Apply URL
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function SandboxLocalMediaArtCard({
  releaseId,
  pressing,
  mediaArt,
  isVinyl,
  isOptical,
  isCassette,
  onMediaArtChange,
  onUploadFile,
  onError,
}: {
  releaseId: number;
  pressing: VinylPressingSpec;
  mediaArt: MediaArt | null | undefined;
  isVinyl: boolean;
  isOptical: boolean;
  isCassette: boolean;
  onMediaArtChange?: (art: MediaArt | null) => void;
  onUploadFile?: (file: File) => Promise<string>;
  onError: (msg: string | null) => void;
}) {
  const slots = buildLocalArtSlots(pressing, mediaArt, isVinyl, isOptical, isCassette);
  const [selectedKey, setSelectedKey] = useState<string>(slots[0]?.key ?? "");
  const [urlInput, setUrlInput] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSelectedKey(slots[0]?.key ?? "");
    setUrlInput("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [releaseId]);

  const activeSlot = slots.find((s) => s.key === selectedKey) ?? slots[0];
  if (!activeSlot) return null;

  const populatedSlots = slots.filter((s) => Boolean(s.url));
  const heading = isCassette
    ? "Local Shell Artwork Preview"
    : isOptical
      ? "Local Disc Artwork Preview"
      : "Local Label Artwork Preview";

  const applySlotUrl = (url: string) => {
    const next = updateMediaArtPool(mediaArt, activeSlot.category, activeSlot.index, url);
    onMediaArtChange?.(next);
  };

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    if (!isValidLocalImageUrl(trimmed)) {
      onError("Enter an https://, http://, or data:image/ URL.");
      return;
    }
    onError(null);
    applySlotUrl(trimmed);
    setUrlInput("");
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !onUploadFile) return;
    if (file.size > MAX_LOCAL_UPLOAD_BYTES) {
      onError("Image exceeds maximum allowed size (10 MB).");
      return;
    }
    setUploading(true);
    onError(null);
    try {
      const dataUrl = await onUploadFile(file);
      applySlotUrl(dataUrl);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not read image file.");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      data-testid="sandbox-local-media-art"
      className="space-y-3 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#d6a054]">
          {heading}
        </h3>
        {populatedSlots.length > 0 && onMediaArtChange && (
          <button
            type="button"
            disabled={uploading}
            onClick={() => onMediaArtChange(null)}
            className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686] transition hover:text-[#f0b4ab] disabled:opacity-45"
          >
            Clear all
          </button>
        )}
      </div>

      <p className="text-[11px] leading-snug text-[#a39686]">
        Discogs gallery scans and Vision AI apply only to synced library releases. Preview mock{" "}
        {isCassette ? "shell" : isOptical ? "disc face" : "label"} photos locally below.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <label className="min-w-0 flex-1">
          <span className="sr-only">Artwork slot</span>
          <select
            aria-label="Local artwork slot"
            value={activeSlot.key}
            onChange={(e) => setSelectedKey(e.target.value)}
            className="w-full rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2.5 py-1.5 font-mono text-[10.5px] text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
          >
            {slots.map((s) => (
              <option key={s.key} value={s.key} className="bg-[#171310] text-[#f2ece1]">
                {s.label}
                {s.url ? " (set)" : ""}
              </option>
            ))}
          </select>
        </label>
        {activeSlot.url && onMediaArtChange && (
          <button
            type="button"
            disabled={uploading}
            onClick={() =>
              onMediaArtChange(
                updateMediaArtPool(mediaArt, activeSlot.category, activeSlot.index, null),
              )
            }
            className="rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] text-[#a39686] transition hover:border-[#d98276]/55 hover:text-[#f0b4ab] disabled:opacity-45"
          >
            Clear
          </button>
        )}
      </div>

      <form onSubmit={handleApply} className="space-y-2">
        <div className="flex gap-2">
          <input
            type="text"
            inputMode="url"
            aria-label={`Local artwork URL for ${activeSlot.label}`}
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://... or data:image/..."
            className="min-w-0 flex-1 rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2.5 py-1.5 text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none"
          />
          <button
            type="submit"
            disabled={uploading || !urlInput.trim()}
            className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40"
          >
            Apply URL
          </button>
        </div>
        {onUploadFile && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              aria-label="Upload local preview artwork"
              onChange={(e) => void handleUpload(e)}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-[0.05em] text-[#e6c38d] transition hover:bg-[#d6a054]/20 disabled:opacity-45"
            >
              <Upload className="h-3 w-3" />
              {uploading ? "Reading…" : `Upload ${activeSlot.label}`}
            </button>
          </>
        )}
      </form>

      {populatedSlots.length > 0 && (
        <div className="flex flex-wrap gap-2 border-t border-ink/[0.1] pt-2.5">
          {populatedSlots.map((slot) => (
            <div
              key={slot.key}
              className="flex items-center gap-2 rounded-[2px] border border-ink/[0.12] bg-[#1d1915] px-2 py-1.5"
            >
              <div
                className={
                  isCassette
                    ? "h-8 w-12 shrink-0 overflow-hidden rounded-[2px] bg-[#15120f] ring-1 ring-ink/10"
                    : "h-8 w-8 shrink-0 overflow-hidden rounded-full bg-[#15120f] ring-1 ring-ink/10"
                }
              >
                <img
                  src={slot.url ?? ""}
                  alt={slot.label}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
              <span className="font-mono text-[9.5px] uppercase tracking-[0.05em] text-[#f2ece1]">
                {slot.label}
              </span>
              {onMediaArtChange && (
                <button
                  type="button"
                  aria-label={`Remove ${slot.label}`}
                  onClick={() =>
                    onMediaArtChange(
                      updateMediaArtPool(mediaArt, slot.category, slot.index, null),
                    )
                  }
                  className="inline-flex h-5 w-5 items-center justify-center rounded-[2px] text-[#a39686] transition hover:text-[#f0b4ab]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function PressingStudioDrawer({
  open,
  initialTab,
  onClose,
  release,
  detail,
  coverSrc,
  pressing,
  mediaArtStatus,
  selectedAiModel,
  onSelectAiModel,
  discogsConfigured,
  savingMediaArt,
  scanningMediaArt,
  autoCroppingMediaArt,
  rescanningMediaArt,
  onToggleMediaArt,
  onAiScanMediaArt,
  onAiAutoCropMediaArt,
  onRescanMediaArt,
  slotsRefreshKey,
  onMediaArtUpdated,
  draftPressing,
  onDraftPressingChange,
  onSaveDraftPressing,
  onPressingSaved,
  onPressingReset,
  onCoverUpdated,
  onBackCoverChange,
  onGatefoldChange,
  onInnerSleevesChange,
  onPreviewsChanged,
  queueReleaseIds,
  onSelectQueueRelease,
  onOpenMediaAiQueue,
  error = null,
  onToast,
  onError,
  sandboxMode = false,
  onSaveLocalOverride,
  onResetLocalOverride,
  onSandboxFrontCoverChange,
  onSandboxBackCoverChange,
  onSandboxGatefoldChange,
  onSandboxUploadFile,
  onSandboxMediaArtChange,
}: PressingStudioDrawerProps) {
  const [activeTab, setActiveTab] = useState<PressingStudioTab>(() =>
    normalizePressingStudioTab(initialTab),
  );
  const [discSubTab, setDiscSubTab] = useState<"labels" | "finish">("labels");
  const [sheetExpanded, setSheetExpanded] = useState(true);
  const [pendingNav, setPendingNav] = useState<PendingStudioNav | null>(null);
  const [savingDraftForNav, setSavingDraftForNav] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const { mounted, exiting, active: effectiveOpen } = useAnimatedMount(open, 195);

  useDialogFocus(effectiveOpen, drawerRef);

  useEffect(() => {
    if (effectiveOpen) {
      setActiveTab(normalizePressingStudioTab(initialTab));
      setSheetExpanded(true);
      setPendingNav(null);
    }
  }, [effectiveOpen, initialTab]);

  useEffect(() => {
    setPendingNav(null);
    setDiscSubTab("labels");
  }, [release.release_id]);

  useEffect(() => {
    if (!draftPressing) {
      setPendingNav(null);
    }
  }, [draftPressing]);

  useEffect(() => {
    if (!effectiveOpen || typeof document === "undefined") return undefined;
    document.body.dataset.studioOpen = "true";
    return () => {
      delete document.body.dataset.studioOpen;
      delete document.body.dataset.studioSheet;
    };
  }, [effectiveOpen]);

  useEffect(() => {
    if (!effectiveOpen || typeof document === "undefined") return;
    document.body.dataset.studioSheet = sheetExpanded
      ? "expanded"
      : pendingNav
        ? "banner"
        : "compact";
  }, [effectiveOpen, sheetExpanded, pendingNav]);

  useEffect(() => {
    if (!effectiveOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const openDialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      const hasHigherDialog = Array.from(openDialogs).some(
        (el) => el !== drawerRef.current && !drawerRef.current?.contains(el),
      );
      if (hasHigherDialog) return;
      e.stopPropagation();
      if (pendingNav) {
        setPendingNav(null);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [effectiveOpen, onClose, pendingNav]);

  const isVinyl = pressing.isVinyl;
  const isOptical = pressing.hasDisc && !pressing.isVinyl;
  const isCassette = !pressing.hasDisc && pressing.unit === "Cassette";
  const supportsMediaPhotos = pressing.hasDisc || isCassette;
  const supportsPressing = isVinyl || Boolean(detail?.pressing_override);
  const hasMediaTab = supportsMediaPhotos || supportsPressing;
  const showDiscSubTabs = Boolean(supportsMediaPhotos && supportsPressing);
  const effectiveDiscSubTab: "labels" | "finish" = showDiscSubTabs
    ? discSubTab
    : supportsMediaPhotos
      ? "labels"
      : "finish";
  const resolvedTab: PressingStudioTab =
    activeTab === "discs" && !hasMediaTab ? "sleeve" : activeTab;
  const sleeveTabLabel = isVinyl ? "Sleeve" : "Cover";
  const mediaTabLabel = isVinyl
    ? "Discs & Labels"
    : isOptical
      ? "Disc Art"
      : isCassette
        ? "Cassette Art"
        : "Pressing";

  useEffect(() => {
    if (detail && activeTab === "discs" && !hasMediaTab) {
      setActiveTab("sleeve");
    }
  }, [detail, activeTab, hasMediaTab]);

  if (!mounted) return null;

  const innerSleeveEditor = isVinyl && detail && (
    <InnerSleeveEditor
      key={`${detail.release_id}:${pressing.discCount}`}
      releaseId={detail.release_id}
      count={pressing.discCount}
      sleeves={detail.inner_sleeves ?? []}
      onChange={(sleeves) => {
        onInnerSleevesChange(sleeves);
        onToast("Inner sleeve updated");
      }}
      sandbox={sandboxMode}
      onUploadFile={onSandboxUploadFile}
    />
  );
  const hasMediaArtState = Boolean(
    detail && supportsMediaPhotos && (detail.media_art || detail.media_art_hidden),
  );
  const llmReady = Boolean(mediaArtStatus?.llm_configured);
  const canAiScan = Boolean(
    detail && discogsConfigured && llmReady && mediaArtStatus?.enabled && supportsMediaPhotos,
  );
  const canAutoCropAll = Boolean(
    detail && llmReady && pressing.hasDisc && detail.media_art && !detail.media_art_hidden,
  );
  const canRescanCv = Boolean(detail && discogsConfigured && supportsMediaPhotos);
  const showModelSelect = Boolean(detail && llmReady && discogsConfigured && supportsMediaPhotos);
  const anyMediaBusy =
    savingMediaArt || scanningMediaArt || autoCroppingMediaArt || rescanningMediaArt;
  const activeAiBadge =
    detail?.media_art_ai_model &&
    !detail.media_art_hidden &&
    (detail.media_art || detail.back_cover_automatic || detail.gatefold_automatic)
      ? formatShortModelLabel(detail.media_art_ai_model, mediaArtStatus?.available_models)
      : null;

  const queueIndex =
    queueReleaseIds && queueReleaseIds.length > 1 ? queueReleaseIds.indexOf(release.release_id) : -1;
  const showQueueStepper = Boolean(onSelectQueueRelease && queueReleaseIds && queueIndex >= 0);

  const tabBtnClass = (tab: PressingStudioTab) =>
    `inline-flex flex-1 items-center justify-center gap-1 whitespace-nowrap border-b-2 px-1.5 py-2.5 font-mono text-[9.5px] uppercase tracking-[0.06em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#d6a054] sm:gap-1.5 sm:px-2 sm:text-[10px] sm:tracking-[0.08em] ${
      resolvedTab === tab
        ? "border-[#d6a054] text-[#f2ece1]"
        : "border-transparent text-[#a39686] hover:text-[#f2ece1]"
    }`;

  const executePendingNav = (target: PendingStudioNav) => {
    if (target.kind === "queue-step") {
      onSelectQueueRelease?.(target.releaseId, target.tab);
    } else {
      onOpenMediaAiQueue?.(target.section);
    }
  };

  const requestQueueStep = (nextId: number) => {
    if (!onSelectQueueRelease) return;
    if (draftPressing) {
      setPendingNav({ kind: "queue-step", releaseId: nextId, tab: resolvedTab });
      return;
    }
    onSelectQueueRelease(nextId, resolvedTab);
  };

  const requestOpenQueue = () => {
    if (!onOpenMediaAiQueue) return;
    const section: StudioQueueSection =
      resolvedTab === "sleeve"
        ? "covers"
        : resolvedTab === "discs"
          ? "photos"
          : "previews";
    if (draftPressing) {
      setPendingNav({ kind: "open-queue", section });
      return;
    }
    onOpenMediaAiQueue(section);
  };

  const handleSaveAndContinue = async () => {
    if (!pendingNav || savingDraftForNav) return;
    if (!onSaveDraftPressing) {
      const target = pendingNav;
      setPendingNav(null);
      executePendingNav(target);
      return;
    }
    setSavingDraftForNav(true);
    try {
      const ok = await onSaveDraftPressing();
      if (ok) {
        const target = pendingNav;
        setPendingNav(null);
        executePendingNav(target);
      }
    } finally {
      setSavingDraftForNav(false);
    }
  };

  const handleDiscardAndContinue = () => {
    if (!pendingNav) return;
    const target = pendingNav;
    setPendingNav(null);
    onDraftPressingChange(null);
    executePendingNav(target);
  };

  const scrimBottomClass = sheetExpanded
    ? "bottom-[100dvh]"
    : pendingNav
      ? "bottom-[70dvh]"
      : "bottom-[57dvh] md:bottom-[52dvh]";

  const drawerHeightClass = sheetExpanded
    ? "h-[100dvh]"
    : pendingNav
      ? "h-[70dvh]"
      : "h-[57dvh] md:h-[52dvh]";

  const drawerChromeClass = sheetExpanded
    ? "rounded-none border-t-0"
    : "rounded-t-[4px] border-t border-ink/[0.22]";

  const pairAiButtons = canAiScan && canAutoCropAll;

  // Specialized responsive mobile-sheet / desktop-drawer choreography (dynamic scrim
  // geometry, body dataset coordination, and draft-guard Escape handling) stays local
  // while preserving the canonical useAnimatedMount + OverlayHostProvider + useDialogFocus contract.
  const drawerNode = (
    <OverlayHostProvider active={effectiveOpen}>
    <div
      aria-hidden={exiting || undefined}
      className="fixed inset-0 z-[40] pointer-events-none"
    >
      {/* Dismiss scrim active in compact mode below <header> below lg (hidden when expanded full-screen) */}
      <button
        type="button"
        data-testid="studio-sheet-scrim"
        aria-label="Close Release Studio"
        aria-hidden={sheetExpanded || undefined}
        tabIndex={sheetExpanded ? -1 : undefined}
        onClick={exiting ? undefined : onClose}
        className={`fixed inset-x-0 top-[var(--app-header-h,72px)] bg-[#0c0a08]/35 transition-[bottom,opacity] duration-200 lg:hidden ${scrimBottomClass} ${
          sheetExpanded
            ? "opacity-0 pointer-events-none"
            : exiting
              ? "modal-backdrop-exit pointer-events-none"
              : "modal-backdrop-enter pointer-events-auto"
        }`}
      />

      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="false"
        aria-label="Release Studio"
        tabIndex={-1}
        data-testid="pressing-studio-drawer"
        data-sheet-expanded={sheetExpanded ? "true" : "false"}
        className={`drawer-panel fixed inset-x-0 bottom-0 flex flex-col overflow-hidden ${drawerChromeClass} bg-[#1d1915] shadow-[0_-18px_46px_rgba(0,0,0,0.72)] transition-[height] duration-200 ease-out focus:outline-none lg:bottom-0 lg:left-auto lg:right-0 lg:top-[var(--app-header-h,72px)] lg:h-auto lg:w-[420px] lg:rounded-none lg:border-l lg:border-t-0 lg:border-ink/[0.15] lg:shadow-[-18px_0_48px_rgba(0,0,0,0.65)] lg:transition-none xl:w-[476px] ${drawerHeightClass} ${
          exiting ? "studio-drawer-exit pointer-events-none" : "studio-drawer-enter pointer-events-auto"
        }`}
      >
        {/* Drawer Header */}
        <div
          className={`shrink-0 border-b border-ink/[0.12] bg-[#15120f] px-4 pb-3 ${
            sheetExpanded ? "pt-[calc(12px+env(safe-area-inset-top,0px))] lg:pt-3" : "pt-3"
          }`}
        >
          {!sandboxMode && !showQueueStepper && onOpenMediaAiQueue ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#d6a054]">
                    <Sparkles className="h-3 w-3" />
                    Release Studio
                  </span>
                  {sandboxMode && (
                    <span
                      data-testid="studio-sandbox-pill"
                      className="rounded-[2px] border border-[#d6a054]/55 bg-[#d6a054]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[#d6a054]"
                    >
                      Sandbox · Local Only
                    </span>
                  )}
                  {draftPressing && (
                    <span
                      data-testid="studio-draft-pill"
                      className="rounded-[2px] border border-[#85c299]/45 bg-[#85c299]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[#85c299]"
                    >
                      Draft
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="studio-open-queue-btn"
                  disabled={savingDraftForNav}
                  onClick={requestOpenQueue}
                  className="-mx-1 -my-0.5 inline-flex min-h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] px-1 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#a39686] transition hover:text-[#e6c38d] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45"
                >
                  <LayoutList className="h-3 w-3" />
                  Media &amp; AI Queue →
                </button>
              </div>
              <div className="mt-1 flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="truncate font-serif text-[17px] font-medium leading-snug text-[#f2ece1]">
                    {release.title}
                  </h2>
                  <p className="truncate text-[11px] text-[#a39686]">
                    {release.artists.join(", ") || "Unknown Artist"}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="studio-sheet-expand-btn"
                    aria-expanded={sheetExpanded}
                    aria-label={sheetExpanded ? "Compact sheet" : "Expand sheet"}
                    title={sheetExpanded ? "Compact sheet" : "Expand sheet"}
                    onClick={() => setSheetExpanded((v) => !v)}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.14] text-[#a39686] transition hover:border-[#d6a054]/60 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] lg:hidden"
                  >
                    {sheetExpanded ? (
                      <ChevronDown className="h-4 w-4" />
                    ) : (
                      <ChevronUp className="h-4 w-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close Release Studio"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.14] text-[#a39686] transition hover:border-[#d6a054]/60 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#d6a054]">
                    <Sparkles className="h-3 w-3" />
                    Release Studio
                  </span>
                  {sandboxMode && (
                    <span
                      data-testid="studio-sandbox-pill"
                      className="rounded-[2px] border border-[#d6a054]/55 bg-[#d6a054]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[#d6a054]"
                    >
                      Sandbox · Local Only
                    </span>
                  )}
                  {draftPressing && (
                    <span
                      data-testid="studio-draft-pill"
                      className="rounded-[2px] border border-[#85c299]/45 bg-[#85c299]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[#85c299]"
                    >
                      Draft
                    </span>
                  )}
                </div>
                <h2 className="mt-1 truncate font-serif text-[17px] font-medium leading-snug text-[#f2ece1]">
                  {release.title}
                </h2>
                <p className="truncate text-[11px] text-[#a39686]">
                  {release.artists.join(", ") || "Unknown Artist"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="studio-sheet-expand-btn"
                  aria-expanded={sheetExpanded}
                  aria-label={sheetExpanded ? "Compact sheet" : "Expand sheet"}
                  title={sheetExpanded ? "Compact sheet" : "Expand sheet"}
                  onClick={() => setSheetExpanded((v) => !v)}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.14] text-[#a39686] transition hover:border-[#d6a054]/60 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] lg:hidden"
                >
                  {sheetExpanded ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronUp className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close Release Studio"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.14] text-[#a39686] transition hover:border-[#d6a054]/60 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {pendingNav && (
            <div
              data-testid="studio-unsaved-banner"
              role="region"
              aria-label="Unsaved pressing changes"
              className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[#d6a054]/50 bg-[#231b12] px-2.5 py-2"
            >
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.05em] text-[#e6c38d]">
                Unsaved pressing changes
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {onSaveDraftPressing && (
                  <button
                    type="button"
                    disabled={savingDraftForNav}
                    onClick={() => void handleSaveAndContinue()}
                    className="inline-flex items-center gap-1 rounded-[2px] bg-[#d6a054] px-2 py-1 font-mono text-[9.5px] font-semibold uppercase tracking-[0.05em] text-[#161310] transition hover:bg-[#e1ae64] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45"
                  >
                    {savingDraftForNav && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                    Save &amp; Continue
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingDraftForNav}
                  onClick={handleDiscardAndContinue}
                  className="rounded-[2px] border border-[#d98276]/50 px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] text-[#f0b4ab] transition hover:bg-[#d98276]/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45"
                >
                  Discard &amp; Continue
                </button>
                <button
                  type="button"
                  disabled={savingDraftForNav}
                  onClick={() => setPendingNav(null)}
                  className="rounded-[2px] border border-ink/[0.16] px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] text-[#a39686] transition hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {!sandboxMode && showQueueStepper && queueReleaseIds && onSelectQueueRelease && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-ink/[0.08] pt-2">
              <div
                data-testid="studio-queue-stepper"
                className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.06em]"
              >
                <button
                  type="button"
                  disabled={queueIndex <= 0 || savingDraftForNav}
                  onClick={() => requestQueueStep(queueReleaseIds[queueIndex - 1])}
                  aria-label="Previous queued record"
                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 text-[#f2ece1]/85 transition hover:border-[#d6a054]/60 hover:text-[#e6c38d] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ChevronLeft className="h-3 w-3" />
                  Prev
                </button>
                <span className="px-1.5 text-[#a39686] tabular-nums">
                  {queueIndex + 1} / {queueReleaseIds.length}
                </span>
                <button
                  type="button"
                  disabled={queueIndex >= queueReleaseIds.length - 1 || savingDraftForNav}
                  onClick={() => requestQueueStep(queueReleaseIds[queueIndex + 1])}
                  aria-label="Next queued record"
                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 text-[#f2ece1]/85 transition hover:border-[#d6a054]/60 hover:text-[#e6c38d] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-35"
                >
                  Next
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>

              {onOpenMediaAiQueue && (
                <button
                  type="button"
                  data-testid="studio-open-queue-btn"
                  disabled={savingDraftForNav}
                  onClick={requestOpenQueue}
                  className="-mx-1.5 -my-1 inline-flex min-h-[28px] items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-1 font-mono text-[10px] uppercase tracking-[0.06em] text-[#a39686] transition hover:text-[#e6c38d] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45"
                >
                  <LayoutList className="h-3 w-3" />
                  Media &amp; AI Queue →
                </button>
              )}
            </div>
          )}
        </div>

        {/* Sub-tabs */}
        <div
          role="tablist"
          aria-label="Release Studio sections"
          className="flex shrink-0 border-b border-ink/[0.12] bg-[#191512] px-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={resolvedTab === "sleeve"}
            onClick={() => setActiveTab("sleeve")}
            className={tabBtnClass("sleeve")}
          >
            <ImageIcon className="h-3 w-3 shrink-0" />
            <span>{sleeveTabLabel}</span>
          </button>
          {hasMediaTab && (
            <button
              type="button"
              role="tab"
              aria-selected={resolvedTab === "discs"}
              onClick={() => setActiveTab("discs")}
              className={tabBtnClass("discs")}
            >
              <Disc3 className="h-3 w-3 shrink-0" />
              <span>{mediaTabLabel}</span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={resolvedTab === "previews"}
            onClick={() => setActiveTab("previews")}
            className={tabBtnClass("previews")}
          >
            <Music2 className="h-3 w-3 shrink-0" />
            <span>Track Previews</span>
          </button>
        </div>

        {/* Pinned Inline API Error */}
        {error && (
          <div
            role="alert"
            data-testid="studio-inline-error"
            className="flex shrink-0 items-start justify-between gap-2 border-b border-[#d98276]/45 bg-[#2a1917] px-4 py-2.5 text-xs text-[#f6e3df]"
          >
            <span className="min-w-0 flex-1 leading-snug">{error}</span>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => onError(null)}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] text-[#f0b4ab] transition hover:text-[#f6f1e8] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-4 pb-[calc(18px+env(safe-area-inset-bottom,0px))]">
          {resolvedTab === "sleeve" && (
            <div role="tabpanel" aria-label={sleeveTabLabel}>
              {sandboxMode ? (
                <SandboxCoverEditor
                  release={release}
                  innerSleeveEditor={innerSleeveEditor}
                  detail={detail}
                  showBack={supportsMediaPhotos || Boolean(detail?.back_cover_image)}
                  showGatefold={isVinyl || Boolean(detail?.gatefold_image)}
                  onFrontCoverChange={onSandboxFrontCoverChange}
                  onBackCoverChange={onSandboxBackCoverChange}
                  onGatefoldChange={onSandboxGatefoldChange}
                  onUploadFile={onSandboxUploadFile}
                  onError={onError}
                />
              ) : (
                <CoverPickerBody
                  embedded
                  innerSleeveEditor={innerSleeveEditor}
                  onInnerSleevesRefresh={onInnerSleevesChange}
                  release={detail ?? release}
                  backCoverImage={detail?.back_cover_image ?? null}
                  backCoverAutomatic={detail?.back_cover_automatic ?? false}
                  gatefoldImage={detail?.gatefold_image ?? null}
                  gatefoldRightImage={detail?.gatefold_right_image ?? null}
                  gatefoldAutomatic={detail?.gatefold_automatic ?? false}
                  gatefoldAiModel={detail?.media_art_ai_model ?? null}
                  onUpdated={onCoverUpdated}
                  onBackCoverChange={
                    supportsMediaPhotos || Boolean(detail?.back_cover_image)
                      ? onBackCoverChange
                      : undefined
                  }
                  onGatefoldChange={
                    isVinyl || Boolean(detail?.gatefold_image) ? onGatefoldChange : undefined
                  }
                />
              )}
            </div>
          )}

          {resolvedTab === "discs" && hasMediaTab && (
            <div role="tabpanel" aria-label={mediaTabLabel} className="space-y-4">
              {showDiscSubTabs && (
                <div
                  role="tablist"
                  aria-label="Discs and labels sections"
                  data-testid="discs-sub-tabs"
                  className="grid grid-cols-2 gap-1 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={effectiveDiscSubTab === "labels"}
                    onClick={() => setDiscSubTab("labels")}
                    className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                      effectiveDiscSubTab === "labels"
                        ? "bg-[#d6a054] font-semibold text-[#161310]"
                        : "text-[#a39686] hover:text-[#f2ece1]"
                    }`}
                  >
                    <span>Labels &amp; Photos</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={effectiveDiscSubTab === "finish"}
                    onClick={() => setDiscSubTab("finish")}
                    className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                      effectiveDiscSubTab === "finish"
                        ? "bg-[#d6a054] font-semibold text-[#161310]"
                        : "text-[#a39686] hover:text-[#f2ece1]"
                    }`}
                  >
                    <span>Discs &amp; Finish</span>
                    {detail?.pressing_override && (
                      <span
                        aria-label="Custom pressing override set"
                        data-testid="discs-tab-finish-dot"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#85c299]"
                      />
                    )}
                  </button>
                </div>
              )}

              {effectiveDiscSubTab === "labels" && (
                <div
                  role={showDiscSubTabs ? "tabpanel" : undefined}
                  aria-label={showDiscSubTabs ? "Labels & Photos" : undefined}
                  className="space-y-5"
                >
                  {/* Section 1: Artwork Display (decoupled from AI detection) */}
                  {hasMediaArtState && (
                    <div
                      data-testid="studio-art-display-card"
                      className="space-y-2.5 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-3"
                    >
                      <div className="space-y-0.5">
                        <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#d6a054]">
                          {isCassette ? "Shell Artwork Display" : "Disc Artwork Display"}
                        </h3>
                        <p className="text-[11px] leading-snug text-[#a39686]">
                          {sandboxMode
                            ? isCassette
                              ? "Preview local cassette shell photos on stage, or switch to procedural drawn cassette."
                              : isOptical
                                ? "Preview local disc face photos on stage, or switch to procedural drawn disc."
                                : "Preview local label & disc photos on stage, or switch to procedural drawn vinyl."
                            : isCassette
                              ? "Show real Discogs cassette shell photos on stage, or switch to procedural drawn cassette."
                              : isOptical
                                ? "Show real Discogs disc face photos on stage, or switch to procedural drawn disc."
                                : "Show real Discogs label & disc photos on stage, or switch to procedural drawn vinyl."}
                        </p>
                      </div>

                      <div
                        role="group"
                        aria-label={isCassette ? "Shell art source" : "Disc art source"}
                        className="grid grid-cols-2 gap-1 rounded-[2px] border border-ink/[0.12] bg-[#1d1915] p-0.5"
                      >
                        <button
                          type="button"
                          disabled={anyMediaBusy}
                          aria-pressed={!detail?.media_art_hidden}
                          onClick={() => {
                            if (detail?.media_art_hidden) onToggleMediaArt();
                          }}
                          className={`rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45 ${
                            !detail?.media_art_hidden
                              ? "bg-[#d6a054] font-semibold text-[#161310]"
                              : "text-[#a39686] hover:text-[#f2ece1]"
                          }`}
                        >
                          {sandboxMode ? "Custom Photos" : "Discogs Photos"}
                        </button>
                        <button
                          type="button"
                          disabled={anyMediaBusy}
                          aria-pressed={Boolean(detail?.media_art_hidden)}
                          onClick={() => {
                            if (!detail?.media_art_hidden) onToggleMediaArt();
                          }}
                          className={`rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45 ${
                            detail?.media_art_hidden
                              ? "bg-[#d6a054] font-semibold text-[#161310]"
                              : "text-[#a39686] hover:text-[#f2ece1]"
                          }`}
                        >
                          Drawn Art
                        </button>
                      </div>

                      {detail?.media_art_hidden && (
                        <div className="space-y-2.5">
                          <p
                            data-testid="studio-drawn-art-note"
                            className="text-[11px] leading-snug text-[#a39686]"
                          >
                            {sandboxMode
                              ? supportsPressing && isVinyl
                                ? "Using procedural drawn vinyl art. Customize colors and finishes in Discs & Finish, or switch to Custom Photos to preview local images."
                                : isCassette
                                  ? "Using procedural drawn cassette art. Switch to Custom Photos to preview local shell images."
                                  : isOptical
                                    ? "Using procedural drawn disc art. Switch to Custom Photos to preview local disc face images."
                                    : "Using procedural drawn art. Switch to Custom Photos to show local preview images."
                              : supportsPressing && isVinyl
                                ? "Using procedural drawn vinyl art. Customize colors and finishes in Discs & Finish, or switch to Discogs Photos to scan or crop label photos."
                                : supportsPressing
                                  ? "Using procedural drawn art. Adjust the legacy pressing override in Discs & Finish, or switch to Discogs Photos to scan photos."
                                  : isCassette
                                    ? "Using procedural drawn cassette art. Switch to Discogs Photos to scan shell photos."
                                    : isOptical
                                      ? "Using procedural drawn disc art. Switch to Discogs Photos to scan or crop disc face photos."
                                      : "Using procedural drawn art. Switch to Discogs Photos to show scanned artwork."}
                          </p>
                          {showDiscSubTabs && (
                            <button
                              type="button"
                              onClick={() => setDiscSubTab("finish")}
                              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/10 px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054]/20 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
                            >
                              Customize in Discs &amp; Finish →
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Section 2: Discogs Photo Detection (only for synced releases when photos are active) */}
                  {!sandboxMode &&
                    !detail?.media_art_hidden &&
                    (showModelSelect || canAiScan || canAutoCropAll || canRescanCv || supportsMediaPhotos) && (
                      <div
                        data-testid="studio-media-action-bar"
                        className="space-y-2.5 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#d6a054]">
                            Discogs Photo Detection
                          </h3>
                          {activeAiBadge && (
                            <span
                              data-testid="studio-media-art-provenance"
                              className="inline-flex items-center gap-1 font-mono text-[10px] text-[#e6c38d]"
                            >
                              <Sparkles className="h-3 w-3 shrink-0" />
                              <span>AI Photos · {activeAiBadge}</span>
                            </span>
                          )}
                        </div>

                        {showModelSelect && mediaArtStatus && (
                          <label className="block space-y-1">
                            <span className="flex items-center justify-between gap-2 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686]">
                              <span>Vision AI model (this session)</span>
                              <span className="normal-case tracking-normal text-[#796d5e]">
                                {selectedAiModel ? "Temporary override" : "Inherits Settings"}
                              </span>
                            </span>
                            <select
                              aria-label="AI scan model"
                              disabled={anyMediaBusy}
                              value={selectedAiModel}
                              onChange={(e) => onSelectAiModel(e.target.value)}
                              className="w-full rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2.5 py-1.5 font-mono text-[10.5px] text-[#f2ece1] focus:border-[#d6a054] focus:outline-none disabled:opacity-45"
                            >
                              <option value="" className="bg-[#171310] text-[#f2ece1]">
                                Inherit default (
                                {formatShortModelLabel(
                                  mediaArtStatus.ai_model,
                                  mediaArtStatus.available_models,
                                )}
                                )
                              </option>
                              {mediaArtStatus.available_models.map((opt) => (
                                <option key={opt.id} value={opt.id} className="bg-[#171310] text-[#f2ece1]">
                                  {formatModelOptionLabel(opt)}
                                </option>
                              ))}
                              {selectedAiModel &&
                                !mediaArtStatus.available_models.some(
                                  (m) => m.id === selectedAiModel,
                                ) && (
                                  <option
                                    value={selectedAiModel}
                                    className="bg-[#171310] text-[#f2ece1]"
                                  >
                                    {selectedAiModel} (custom)
                                  </option>
                                )}
                            </select>
                          </label>
                        )}

                        {(canAiScan || canAutoCropAll || canRescanCv) && (
                          <div
                            className={
                              pairAiButtons
                                ? "grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center"
                                : "flex flex-wrap items-center gap-2"
                            }
                          >
                            {canAiScan && (
                              <button
                                type="button"
                                data-testid="studio-ai-scan-button"
                                disabled={anyMediaBusy}
                                onClick={onAiScanMediaArt}
                                className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] bg-[#d6a054] px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#161310] transition hover:bg-[#e1ae64] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                {scanningMediaArt ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Sparkles className="h-3 w-3" />
                                )}
                                {scanningMediaArt ? "Scanning…" : "AI Scan"}
                              </button>
                            )}
                            {canAutoCropAll && (
                              <button
                                type="button"
                                data-testid="studio-ai-autocrop-button"
                                disabled={anyMediaBusy}
                                onClick={onAiAutoCropMediaArt}
                                className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[#d6a054]/55 bg-[#1b150f] px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                {autoCroppingMediaArt ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Sparkles className="h-3 w-3" />
                                )}
                                {autoCroppingMediaArt ? "Cropping…" : "AI Auto-Crop All"}
                              </button>
                            )}
                            {canRescanCv && (
                              <button
                                type="button"
                                data-testid="studio-rescan-cv-button"
                                disabled={anyMediaBusy}
                                onClick={onRescanMediaArt}
                                className={`${
                                  pairAiButtons ? "col-span-2 w-full sm:col-span-1 sm:w-auto" : "w-full sm:w-auto"
                                } inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-ink/[0.18] bg-[#1d1915] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#f2ece1]/85 transition hover:border-[#d6a054]/60 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-45`}
                              >
                                <RefreshCw
                                  className={`h-3 w-3 ${rescanningMediaArt ? "animate-spin" : ""}`}
                                />
                                {rescanningMediaArt ? "Re-detecting…" : "Re-detect (CV)"}
                              </button>
                            )}
                          </div>
                        )}

                        {!canAiScan && !canAutoCropAll && !canRescanCv && (
                          <p className="text-[11px] text-[#a39686]">
                            {isCassette
                              ? "Configure Discogs credentials to scan gallery photos for cassette shells."
                              : isOptical
                                ? "Configure Discogs credentials to scan gallery photos for disc artwork."
                                : "Configure Discogs credentials to scan gallery photos for labels and discs."}
                          </p>
                        )}
                      </div>
                    )}

                  {!detail ? (
                    <p className="py-6 text-center font-serif text-sm italic text-[#a39686]">
                      Loading release details…
                    </p>
                  ) : supportsMediaPhotos && !detail.media_art_hidden ? (
                    sandboxMode ? (
                      <SandboxLocalMediaArtCard
                        releaseId={detail.release_id}
                        pressing={pressing}
                        mediaArt={detail.media_art}
                        isVinyl={isVinyl}
                        isOptical={isOptical}
                        isCassette={isCassette}
                        onMediaArtChange={onSandboxMediaArtChange}
                        onUploadFile={onSandboxUploadFile}
                        onError={onError}
                      />
                    ) : (
                      <MediaArtSlotsManager
                        embedded
                        releaseId={detail.release_id}
                        refreshKey={slotsRefreshKey}
                        llmConfigured={llmReady}
                        aiModel={selectedAiModel || mediaArtStatus?.ai_model || null}
                        aiModelLabel={
                          selectedAiModel || mediaArtStatus?.ai_model
                            ? formatShortModelLabel(
                                selectedAiModel || mediaArtStatus?.ai_model || "",
                                mediaArtStatus?.available_models,
                              )
                            : null
                        }
                        onUpdated={onMediaArtUpdated}
                        onToast={onToast}
                        onError={onError}
                      />
                    )
                  ) : !supportsMediaPhotos && !supportsPressing ? (
                    <div className="rounded-[2px] border border-dashed border-ink/[0.16] p-4 text-xs text-[#a39686]">
                      Physical disc and vinyl appearance controls aren&apos;t available for this format.
                      Switch to <strong className="text-[#f2ece1]">Cover</strong> to manage cover art.
                    </div>
                  ) : null}
                </div>
              )}

              {effectiveDiscSubTab === "finish" && supportsPressing && (
                <div
                  role={showDiscSubTabs ? "tabpanel" : undefined}
                  aria-label={showDiscSubTabs ? "Discs & Finish" : undefined}
                >
                  {!detail ? (
                    <p className="py-6 text-center font-serif text-sm italic text-[#a39686]">
                      Loading release details…
                    </p>
                  ) : (
                    <PressingOverrideEditor
                      key={`studio-pressing-${detail.release_id}-${detail.pressing_override?.updated_at ?? "none"}`}
                      embedded
                      hideSidePhotoPicker={Boolean(pressing.hasDisc || sandboxMode)}
                      releaseId={detail.release_id}
                      formats={detail.formats}
                      coverSrc={coverSrc}
                      savedOverride={detail.pressing_override ?? null}
                      draftOverride={draftPressing}
                      onSaveLocalOverride={sandboxMode ? onSaveLocalOverride : undefined}
                      onResetLocalOverride={sandboxMode ? onResetLocalOverride : undefined}
                      onDraftChange={onDraftPressingChange}
                      onSaved={onPressingSaved}
                      onReset={onPressingReset}
                      onError={onError}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {resolvedTab === "previews" && (
            <div role="tabpanel" aria-label="Track Previews">
              {sandboxMode ? (
                (() => {
                  const tracks = (detail?.tracklist ?? []).filter((t) => t.type !== "heading");
                  const playableCount = tracks.filter((t) =>
                    Boolean(t.preview_url || t.plex_stream_url),
                  ).length;
                  return (
                    <div
                      data-testid="sandbox-previews-summary"
                      className="space-y-3 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#d6a054]">
                          Track Previews
                        </h3>
                        <span className="rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-[#e6c38d]">
                          Local Only
                        </span>
                      </div>
                      <p className="font-mono text-xs tabular-nums text-[#f2ece1]">
                        {tracks.length === 0
                          ? "No tracks on this sandbox release."
                          : `${playableCount} / ${tracks.length} tracks carry playable preview URLs`}
                      </p>
                      <p className="text-[11px] leading-snug text-[#a39686]">
                        Apple Music and AI preview matching require a synced Discogs release.
                        Cloned sandbox items retain any preview URLs copied from the source record.
                      </p>
                    </div>
                  );
                })()
              ) : (
                <ReleasePreviewEditor
                  releaseId={detail?.release_id ?? release.release_id}
                  title={release.title}
                  artists={release.artists}
                  llmConfigured={mediaArtStatus ? mediaArtStatus.llm_configured : undefined}
                  compact
                  onChanged={onPreviewsChanged}
                  onToast={onToast}
                  onError={onError}
                />
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
    </OverlayHostProvider>
  );

  return typeof document !== "undefined" ? createPortal(drawerNode, document.body) : drawerNode;
}
