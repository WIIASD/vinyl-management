import {
  ArrowRight,
  Disc3,
  Image as ImageIcon,
  Loader2,
  Music2,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { trackAudioUrl } from "../lib/useTrackPreviewAudio";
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

export type PressingStudioTab = "sleeve" | "discs" | "audio";
export type MediaHubSection = "photos" | "covers" | "previews";

export interface PressingStudioDrawerProps {
  open: boolean;
  initialTab: PressingStudioTab;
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
  onPressingSaved: (record: PressingOverrideRecord) => void;
  onPressingReset: () => void;
  onCoverUpdated: () => void;
  onBackCoverChange: (url: string | null) => void;
  onGatefoldChange: (url: string | null) => void;
  onOpenMediaHub: (section: MediaHubSection) => void;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function formatShortModelLabel(
  modelId: string,
  models?: { id: string; short_label: string }[],
): string {
  const hit = models?.find((m) => m.id === modelId)?.short_label;
  if (hit) return hit;
  const parts = modelId.split("/");
  return (parts[parts.length - 1] || modelId).slice(0, 24);
}

function coverSourceLabel(source?: string | null): string {
  if (source === "itunes") return "iTunes";
  if (source === "deezer") return "Deezer";
  if (source === "shopify") return "Vinyl Store";
  if (source === "discogs_master") return "Discogs Master";
  if (source === "custom_url") return "Custom URL";
  if (source === "custom_upload") return "Local Upload";
  return "Discogs";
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
  onPressingSaved,
  onPressingReset,
  onCoverUpdated,
  onBackCoverChange,
  onGatefoldChange,
  onOpenMediaHub,
  onToast,
  onError,
}: PressingStudioDrawerProps) {
  const [activeTab, setActiveTab] = useState<PressingStudioTab>(initialTab);
  const drawerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    }
  }, [open, initialTab]);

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
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const previewSummary = useMemo(() => {
    const playable = (detail?.tracklist ?? []).filter((t) => t.type !== "heading");
    let plexCount = 0;
    let appleCount = 0;
    const missing: Array<{ position: string; title: string }> = [];
    for (const track of playable) {
      if (track.plex_stream_url) {
        plexCount += 1;
      } else if (track.preview_url || trackAudioUrl(track)) {
        appleCount += 1;
      } else {
        missing.push({ position: track.position, title: track.title });
      }
    }
    return {
      total: playable.length,
      matched: plexCount + appleCount,
      plexCount,
      appleCount,
      missing,
    };
  }, [detail?.tracklist]);

  if (!open) return null;

  const supportsMediaPhotos = pressing.hasDisc || pressing.unit === "Cassette";
  const supportsPressing = pressing.hasDisc || Boolean(detail?.pressing_override);
  const hasMediaArtState = Boolean(detail && (detail.media_art || detail.media_art_hidden));
  const llmReady = Boolean(mediaArtStatus?.llm_configured);
  const canAiScan = Boolean(
    detail && discogsConfigured && llmReady && mediaArtStatus?.enabled && supportsMediaPhotos,
  );
  const canAutoCropAll = Boolean(
    detail && llmReady && detail.media_art && !detail.media_art_hidden,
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

  const currentCoverSource = release.cover_source ?? detail?.cover_source ?? "discogs";
  const coverAudit = detail?.cover_audit ?? release.cover_audit ?? null;

  const tabBtnClass = (tab: PressingStudioTab) =>
    `inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap border-b-2 px-2 py-2.5 font-mono text-[10px] uppercase tracking-[0.08em] transition ${
      activeTab === tab
        ? "border-[#d6a054] text-[#f2ece1]"
        : "border-transparent text-[#a39686] hover:text-[#f2ece1]"
    }`;

  const drawerNode = (
    <div className="fixed inset-0 z-[40] pointer-events-none">
      {/* Light click-to-dismiss top scrim on phone only (leaves live stage peeking above) */}
      <button
        type="button"
        aria-label="Close Pressing Studio"
        onClick={onClose}
        className="pointer-events-auto fixed inset-x-0 bottom-[74dvh] top-0 bg-[#0c0a08]/55 md:hidden"
      />

      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="false"
        aria-label="Pressing Studio"
        data-testid="pressing-studio-drawer"
        className="drawer-panel pointer-events-auto fixed inset-x-0 bottom-0 flex h-[74dvh] flex-col overflow-hidden rounded-t-[3px] border-t border-ink/[0.18] bg-[#1d1915] shadow-[0_-16px_44px_rgba(0,0,0,0.72)] md:inset-y-0 md:left-auto md:h-auto md:w-[424px] md:rounded-none md:border-l md:border-t-0 md:border-ink/[0.15] md:shadow-[-18px_0_48px_rgba(0,0,0,0.65)] lg:w-[476px]"
      >
        {/* Drawer Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-ink/[0.12] bg-[#15120f] px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#d6a054]">
                <Sparkles className="h-3 w-3" />
                Pressing Studio
              </span>
              {draftPressing && (
                <span
                  data-testid="studio-draft-pill"
                  className="rounded-[2px] border border-[#85c299]/45 bg-[#85c299]/12 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-[#85c299]"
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
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Pressing Studio"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.14] text-[#a39686] transition hover:border-[#d6a054]/60 hover:text-[#f2ece1]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div
          role="tablist"
          aria-label="Pressing Studio sections"
          className="flex shrink-0 border-b border-ink/[0.12] bg-[#191512] px-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "sleeve"}
            onClick={() => setActiveTab("sleeve")}
            className={tabBtnClass("sleeve")}
          >
            <ImageIcon className="h-3 w-3 shrink-0" />
            <span>Sleeve</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "discs"}
            onClick={() => setActiveTab("discs")}
            className={tabBtnClass("discs")}
          >
            <Disc3 className="h-3 w-3 shrink-0" />
            <span>Discs &amp; Labels</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "audio"}
            onClick={() => setActiveTab("audio")}
            className={tabBtnClass("audio")}
          >
            <Music2 className="h-3 w-3 shrink-0" />
            <span>Audio &amp; AI</span>
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 pb-[calc(18px+env(safe-area-inset-bottom,0px))]">
          {activeTab === "sleeve" && (
            <div role="tabpanel" aria-label="Sleeve">
              <CoverPickerBody
                embedded
                release={detail ?? release}
                backCoverImage={detail?.back_cover_image ?? null}
                backCoverAutomatic={detail?.back_cover_automatic ?? false}
                gatefoldImage={detail?.gatefold_image ?? null}
                onUpdated={onCoverUpdated}
                onBackCoverChange={onBackCoverChange}
                onGatefoldChange={onGatefoldChange}
              />
            </div>
          )}

          {activeTab === "discs" && (
            <div role="tabpanel" aria-label="Discs & Labels" className="space-y-5">
              {/* Unified top action bar */}
              <div
                data-testid="studio-media-action-bar"
                className="space-y-2.5 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-3"
              >
                {hasMediaArtState && (
                  <div
                    role="group"
                    aria-label="Disc art source"
                    className="grid grid-cols-2 gap-1 rounded-[2px] border border-ink/[0.12] bg-[#1d1915] p-0.5"
                  >
                    <button
                      type="button"
                      disabled={anyMediaBusy}
                      aria-pressed={!detail?.media_art_hidden}
                      onClick={() => {
                        if (detail?.media_art_hidden) onToggleMediaArt();
                      }}
                      className={`rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] transition disabled:opacity-45 ${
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
                      className={`rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] transition disabled:opacity-45 ${
                        detail?.media_art_hidden
                          ? "bg-[#d6a054] font-semibold text-[#161310]"
                          : "text-[#a39686] hover:text-[#f2ece1]"
                      }`}
                    >
                      Drawn Art
                    </button>
                  </div>
                )}

                {showModelSelect && mediaArtStatus && (
                  <label className="block">
                    <span className="sr-only">AI scan model</span>
                    <select
                      aria-label="AI scan model"
                      disabled={anyMediaBusy}
                      value={selectedAiModel || mediaArtStatus.ai_model}
                      onChange={(e) => onSelectAiModel(e.target.value)}
                      className="w-full rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2.5 py-1.5 font-mono text-[10.5px] text-[#f2ece1] focus:border-[#d6a054] focus:outline-none disabled:opacity-45"
                    >
                      {mediaArtStatus.available_models.map((opt) => (
                        <option key={opt.id} value={opt.id} className="bg-[#171310] text-[#f2ece1]">
                          {opt.label} ({opt.short_label})
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {(canAiScan || canAutoCropAll || canRescanCv) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {canAiScan && (
                      <button
                        type="button"
                        data-testid="studio-ai-scan-button"
                        disabled={anyMediaBusy}
                        onClick={onAiScanMediaArt}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] bg-[#d6a054] px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#161310] transition hover:bg-[#e1ae64] disabled:cursor-not-allowed disabled:opacity-45"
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
                        className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[#d6a054]/55 bg-[#1b150f] px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:text-[#f2ece1] disabled:cursor-not-allowed disabled:opacity-45"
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
                        className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-ink/[0.18] bg-[#1d1915] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#f2ece1]/85 transition hover:border-[#d6a054]/60 hover:text-[#f2ece1] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${rescanningMediaArt ? "animate-spin" : ""}`}
                        />
                        {rescanningMediaArt ? "Re-detecting…" : "Re-detect (CV)"}
                      </button>
                    )}
                  </div>
                )}

                {activeAiBadge && (
                  <p
                    data-testid="studio-media-art-provenance"
                    className="flex items-center gap-1.5 font-mono text-[10px] text-[#e6c38d]"
                  >
                    <Sparkles className="h-3 w-3 shrink-0" />
                    <span>AI Photos · {activeAiBadge}</span>
                  </p>
                )}

                {!hasMediaArtState && !canAiScan && !canRescanCv && (
                  <p className="text-[11px] text-[#a39686]">
                    {supportsMediaPhotos
                      ? "Configure Discogs credentials to scan gallery photos for labels and discs."
                      : "Label & photo detection applies to vinyl, CD, and cassette pressings."}
                  </p>
                )}
              </div>

              {!detail ? (
                <p className="py-6 text-center font-serif text-sm italic text-[#a39686]">
                  Loading release details…
                </p>
              ) : supportsPressing ? (
                <>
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
                </>
              ) : (
                <div className="rounded-[2px] border border-dashed border-ink/[0.16] p-4 text-xs text-[#a39686]">
                  Physical disc and vinyl appearance controls aren&apos;t available for this format.
                  Switch to <strong className="text-[#f2ece1]">Sleeve</strong> to manage cover art.
                </div>
              )}
            </div>
          )}

          {activeTab === "audio" && (
            <div role="tabpanel" aria-label="Audio & AI" className="space-y-5">
              {/* Track Previews Summary */}
              <section className="space-y-3 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#d6a054]">
                    <Music2 className="h-3.5 w-3.5" />
                    Track Previews
                  </h3>
                  <span className="font-mono text-[11px] tabular-nums text-[#f2ece1]">
                    {previewSummary.matched} / {previewSummary.total} matched
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 border-y border-ink/[0.08] py-2.5 font-mono text-[10px] tabular-nums">
                  <div>
                    <div className="uppercase tracking-[0.06em] text-[#796d5e]">Plex</div>
                    <div className="mt-0.5 text-sm text-[#85c299]">{previewSummary.plexCount}</div>
                  </div>
                  <div>
                    <div className="uppercase tracking-[0.06em] text-[#796d5e]">Apple Music</div>
                    <div className="mt-0.5 text-sm text-[#f2ece1]">{previewSummary.appleCount}</div>
                  </div>
                  <div>
                    <div className="uppercase tracking-[0.06em] text-[#796d5e]">Missing</div>
                    <div
                      className={`mt-0.5 text-sm ${
                        previewSummary.missing.length > 0 ? "text-[#d6a054]" : "text-[#a39686]"
                      }`}
                    >
                      {previewSummary.missing.length}
                    </div>
                  </div>
                </div>

                {previewSummary.missing.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#a39686]">
                      Missing previews
                    </div>
                    <ul className="max-h-40 space-y-1 overflow-y-auto pr-1 text-xs text-[#f2ece1]/85">
                      {previewSummary.missing.map((track, idx) => (
                        <li
                          key={`${track.position}-${track.title}-${idx}`}
                          className="flex items-baseline gap-2 border-b border-ink/[0.06] py-1 last:border-b-0"
                        >
                          <span className="w-7 shrink-0 font-mono text-[10px] text-[#796d5e] tabular-nums">
                            {track.position || "—"}
                          </span>
                          <span className="min-w-0 truncate">{track.title}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => onOpenMediaHub("previews")}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054]/20 hover:text-[#f2ece1]"
                >
                  Open Track Previews in Media &amp; AI
                  <ArrowRight className="h-3 w-3" />
                </button>
              </section>

              {/* AI & Media Provenance */}
              <section className="space-y-3 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-4">
                <h3 className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[#d6a054]">
                  <Sparkles className="h-3.5 w-3.5" />
                  AI &amp; Media Provenance
                </h3>

                <dl className="divide-y divide-ink/[0.08] text-xs">
                  <div className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-[#a39686]">Front cover source</dt>
                    <dd className="font-mono text-[11px] text-[#f2ece1]">
                      {coverSourceLabel(currentCoverSource)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-[#a39686]">Cover audit</dt>
                    <dd className="font-mono text-[11px] uppercase tracking-[0.05em]">
                      {coverAudit?.status === "flagged" ? (
                        <span className="text-[#d6a054]">
                          Flagged{coverAudit.issues.length ? ` (${coverAudit.issues.join(", ")})` : ""}
                        </span>
                      ) : coverAudit?.status === "upgraded" ? (
                        <span className="text-[#85c299]">Upgraded</span>
                      ) : (
                        <span className="text-[#f2ece1]/80">OK</span>
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-[#a39686]">Back cover</dt>
                    <dd className="font-mono text-[11px] text-[#f2ece1]">
                      {detail?.back_cover_image
                        ? detail.back_cover_automatic
                          ? "Auto (barcode)"
                          : "Manual"
                        : "None"}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-[#a39686]">Gatefold interior</dt>
                    <dd className="font-mono text-[11px] text-[#f2ece1]">
                      {detail?.gatefold_image ? "Set" : "None"}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-[#a39686]">Disc / label photos</dt>
                    <dd className="font-mono text-[11px] text-[#f2ece1]">
                      {detail?.media_art_hidden
                        ? "Hidden (Drawn Art)"
                        : activeAiBadge
                          ? `AI · ${activeAiBadge}`
                          : detail?.media_art
                            ? "CV (Keyless)"
                            : "None"}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={() => onOpenMediaHub("photos")}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-[2px] border border-ink/[0.18] bg-[#1d1915] px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#f2ece1]/90 transition hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
                >
                  Open Media &amp; AI Hub
                  <ArrowRight className="h-3 w-3" />
                </button>
              </section>
            </div>
          )}
        </div>
      </aside>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(drawerNode, document.body) : drawerNode;
}
