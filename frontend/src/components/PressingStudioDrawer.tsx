import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Disc3,
  Image as ImageIcon,
  LayoutList,
  Loader2,
  Music2,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useDialogFocus } from "../lib/useDialogFocus";
import type { VinylPressingSpec } from "../lib/vinylPressing";
import type {
  MediaArtSlotsResponse,
  MediaArtStatusResponse,
  PressingOverrideRecord,
  ReleaseDetail,
  ReleaseSummary,
} from "../types";
import { CoverPickerBody } from "./CoverPickerModal";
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
  onGatefoldChange: (url: string | null) => void;
  onPreviewsChanged?: () => void;
  queueReleaseIds?: number[];
  onSelectQueueRelease?: (releaseId: number, tab: PressingStudioTab) => void;
  onOpenMediaAiQueue?: (section?: StudioQueueSection) => void;
  error?: string | null;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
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
  onPreviewsChanged,
  queueReleaseIds,
  onSelectQueueRelease,
  onOpenMediaAiQueue,
  error = null,
  onToast,
  onError,
}: PressingStudioDrawerProps) {
  const [activeTab, setActiveTab] = useState<PressingStudioTab>(() =>
    normalizePressingStudioTab(initialTab),
  );
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const [pendingNav, setPendingNav] = useState<PendingStudioNav | null>(null);
  const [savingDraftForNav, setSavingDraftForNav] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const { mounted, exiting } = useAnimatedMount(open, 240);

  useDialogFocus(open, drawerRef);

  useEffect(() => {
    if (open) {
      setActiveTab(normalizePressingStudioTab(initialTab));
      setSheetExpanded(false);
      setPendingNav(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    setPendingNav(null);
  }, [release.release_id]);

  useEffect(() => {
    if (!draftPressing) {
      setPendingNav(null);
    }
  }, [draftPressing]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return undefined;
    document.body.dataset.studioOpen = "true";
    return () => {
      delete document.body.dataset.studioOpen;
      delete document.body.dataset.studioSheet;
    };
  }, [open]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    document.body.dataset.studioSheet = sheetExpanded
      ? "expanded"
      : pendingNav
        ? "banner"
        : "compact";
  }, [open, sheetExpanded, pendingNav]);

  useEffect(() => {
    if (!open) return undefined;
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
  }, [open, onClose, pendingNav]);

  const isVinyl = pressing.isVinyl;
  const isOptical = pressing.hasDisc && !pressing.isVinyl;
  const isCassette = !pressing.hasDisc && pressing.unit === "Cassette";
  const supportsMediaPhotos = pressing.hasDisc || isCassette;
  const supportsPressing = isVinyl || Boolean(detail?.pressing_override);
  const hasMediaTab = supportsMediaPhotos || supportsPressing;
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
    (detail.media_art || detail.back_cover_automatic)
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
    ? "bottom-[86dvh]"
    : pendingNav
      ? "bottom-[70dvh]"
      : "bottom-[57dvh] md:bottom-[52dvh]";

  const drawerHeightClass = sheetExpanded
    ? "h-[86dvh]"
    : pendingNav
      ? "h-[70dvh]"
      : "h-[57dvh] md:h-[52dvh]";

  const pairAiButtons = canAiScan && canAutoCropAll;

  const drawerNode = (
    <div
      aria-hidden={exiting || undefined}
      className="fixed inset-0 z-[40] pointer-events-none"
    >
      {/* Dismiss scrim below <header> below lg (leaves header nav clickable and stage inspectable) */}
      <button
        type="button"
        aria-label="Close Release Studio"
        onClick={onClose}
        className={`fixed inset-x-0 top-[var(--app-header-h,72px)] bg-[#0c0a08]/35 transition-[bottom] duration-200 lg:hidden ${scrimBottomClass} ${
          exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter pointer-events-auto"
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
        className={`drawer-panel fixed inset-x-0 bottom-0 flex flex-col overflow-hidden rounded-t-[4px] border-t border-ink/[0.22] bg-[#1d1915] shadow-[0_-18px_46px_rgba(0,0,0,0.72)] transition-[height] duration-200 ease-out focus:outline-none lg:bottom-0 lg:left-auto lg:right-0 lg:top-[var(--app-header-h,72px)] lg:h-auto lg:w-[420px] lg:rounded-none lg:border-l lg:border-t-0 lg:border-ink/[0.15] lg:shadow-[-18px_0_48px_rgba(0,0,0,0.65)] lg:transition-none xl:w-[476px] ${drawerHeightClass} ${
          exiting ? "studio-drawer-exit pointer-events-none" : "studio-drawer-enter pointer-events-auto"
        }`}
      >
        {/* Drawer Header */}
        <div className="shrink-0 border-b border-ink/[0.12] bg-[#15120f] px-4 py-3">
          {!showQueueStepper && onOpenMediaAiQueue ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#d6a054]">
                    <Sparkles className="h-3 w-3" />
                    Release Studio
                  </span>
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

          {showQueueStepper && queueReleaseIds && onSelectQueueRelease && (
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
              <CoverPickerBody
                embedded
                release={detail ?? release}
                backCoverImage={detail?.back_cover_image ?? null}
                backCoverAutomatic={detail?.back_cover_automatic ?? false}
                gatefoldImage={detail?.gatefold_image ?? null}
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
            </div>
          )}

          {resolvedTab === "discs" && hasMediaTab && (
            <div role="tabpanel" aria-label={mediaTabLabel} className="space-y-5">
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
                      {isCassette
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
                      Discogs Photos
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
                    <p
                      data-testid="studio-drawn-art-note"
                      className="text-[11px] leading-snug text-[#a39686]"
                    >
                      {supportsPressing && isVinyl
                        ? "Using procedural drawn vinyl art. Customize colors and finishes below, or switch to Discogs Photos to scan or crop label photos."
                        : supportsPressing
                          ? "Using procedural drawn art. Adjust the legacy pressing override below, or switch to Discogs Photos to scan photos."
                          : isCassette
                            ? "Using procedural drawn cassette art. Switch to Discogs Photos to scan shell photos."
                            : isOptical
                              ? "Using procedural drawn disc art. Switch to Discogs Photos to scan or crop disc face photos."
                              : "Using procedural drawn art. Switch to Discogs Photos to show scanned artwork."}
                    </p>
                  )}
                </div>
              )}

              {/* Section 2: Discogs Photo Detection (only when Discogs Photos are active) */}
              {!detail?.media_art_hidden &&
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
                        <span className="block font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#a39686]">
                          Vision AI model
                        </span>
                        <select
                          aria-label="AI scan model"
                          disabled={anyMediaBusy}
                          value={selectedAiModel || mediaArtStatus.ai_model}
                          onChange={(e) => onSelectAiModel(e.target.value)}
                          className="w-full rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2.5 py-1.5 font-mono text-[10.5px] text-[#f2ece1] focus:border-[#d6a054] focus:outline-none disabled:opacity-45"
                        >
                          {mediaArtStatus.available_models.map((opt) => (
                            <option key={opt.id} value={opt.id} className="bg-[#171310] text-[#f2ece1]">
                              {formatModelOptionLabel(opt)}
                            </option>
                          ))}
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
              ) : supportsMediaPhotos || supportsPressing ? (
                <>
                  {supportsMediaPhotos && !detail.media_art_hidden && (
                    <MediaArtSlotsManager
                      embedded
                      releaseId={detail.release_id}
                      refreshKey={slotsRefreshKey}
                      llmConfigured={llmReady}
                      aiModel={selectedAiModel || mediaArtStatus?.ai_model || null}
                      onUpdated={onMediaArtUpdated}
                      onToast={onToast}
                      onError={onError}
                    />
                  )}
                  {supportsPressing && (
                    <PressingOverrideEditor
                      key={`studio-pressing-${detail.release_id}-${detail.pressing_override?.updated_at ?? "none"}`}
                      embedded
                      hideSidePhotoPicker={Boolean(pressing.hasDisc)}
                      releaseId={detail.release_id}
                      formats={detail.formats}
                      coverSrc={coverSrc}
                      savedOverride={detail.pressing_override ?? null}
                      draftOverride={draftPressing}
                      onDraftChange={onDraftPressingChange}
                      onSaved={onPressingSaved}
                      onReset={onPressingReset}
                      onError={onError}
                    />
                  )}
                </>
              ) : (
                <div className="rounded-[2px] border border-dashed border-ink/[0.16] p-4 text-xs text-[#a39686]">
                  Physical disc and vinyl appearance controls aren&apos;t available for this format.
                  Switch to <strong className="text-[#f2ece1]">Cover</strong> to manage cover art.
                </div>
              )}
            </div>
          )}

          {resolvedTab === "previews" && (
            <div role="tabpanel" aria-label="Track Previews">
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
            </div>
          )}
        </div>
      </aside>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(drawerNode, document.body) : drawerNode;
}
