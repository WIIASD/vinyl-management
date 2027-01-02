import { Loader2, Music2, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import type {
  MediaAiTarget,
  MediaArtAIAssistPreviewResponse,
  MediaArtStatusResponse,
  PreviewStatusResponse,
} from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  MEDIA_AI_TARGET_ORDER,
  MediaAiTargetChecklist,
  mediaAiTargetShortLabel,
  normalizeTargetSelection,
} from "./MediaAiTargetChecklist";

const STORAGE_KEY = "vinyl_bulk_ai_targets_v1";

function loadSavedTargets(): MediaAiTarget[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [...MEDIA_AI_TARGET_ORDER];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...MEDIA_AI_TARGET_ORDER];
    const valid = normalizeTargetSelection(
      parsed.filter((t): t is MediaAiTarget =>
        (MEDIA_AI_TARGET_ORDER as readonly string[]).includes(t),
      ),
    );
    return valid.length > 0 ? valid : [...MEDIA_AI_TARGET_ORDER];
  } catch {
    return [...MEDIA_AI_TARGET_ORDER];
  }
}

function saveTargets(targets: MediaAiTarget[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(targets));
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

function formatModelShort(
  modelId: string | null | undefined,
  modelById: ReadonlyMap<string, { id: string; short_label: string; label?: string }>,
): string {
  if (!modelId) return "AI";
  const found = modelById.get(modelId)?.short_label;
  if (found) return found;
  const parts = modelId.split("/");
  return (parts[parts.length - 1] || modelId).slice(0, 20);
}

function formatCost(cost: number | null | undefined): string | null {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return null;
  if (cost <= 0) return null;
  if (cost < 0.01) return `~$${cost.toFixed(4)}`;
  return `~$${cost.toFixed(2)}`;
}

export interface BulkAiScanWorkbenchProps {
  mediaArtStatus: MediaArtStatusResponse | null;
  previewStatus: PreviewStatusResponse | null;
  discogsConfigured: boolean;
  defaultAiModel: string | null;
  selectedReleaseIds: number[];
  onClearSelectedReleases: () => void;
  onStartScan: (payload: {
    targets: MediaAiTarget[];
    scope: "missing" | "all";
    model: string;
    preserve_manual: boolean;
    only_gatefold_tagged: boolean;
    release_ids?: number[];
  }) => Promise<void>;
  onCancelScan: () => Promise<void>;
  startingAiScan: boolean;
  startingPreviewScan: boolean;
  pendingPreviewCount: number;
  onScanPreviews: () => Promise<void>;
  onOpenCoverAudit: () => void;
  onOpenIntegrations?: () => void;
  refreshSeq: number;
  error: string | null;
}

export function BulkAiScanWorkbench({
  mediaArtStatus,
  previewStatus,
  discogsConfigured,
  defaultAiModel,
  selectedReleaseIds,
  onClearSelectedReleases,
  onStartScan,
  onCancelScan,
  startingAiScan,
  startingPreviewScan,
  pendingPreviewCount,
  onScanPreviews,
  onOpenCoverAudit,
  onOpenIntegrations,
  refreshSeq,
  error,
}: BulkAiScanWorkbenchProps) {
  const [selectedTargets, setSelectedTargets] = useState<MediaAiTarget[]>(loadSavedTargets);
  const [scope, setScope] = useState<"missing" | "all">("missing");
  const [preserveManual, setPreserveManual] = useState(true);
  const [onlyGatefoldTagged, setOnlyGatefoldTagged] = useState(false);
  const [modelOverride, setModelOverride] = useState("");
  const [preview, setPreview] = useState<MediaArtAIAssistPreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const handleTargetsChange = (next: MediaAiTarget[]) => {
    setSelectedTargets(next);
    if (next.length > 0) saveTargets(next);
  };

  const activeModel =
    modelOverride ||
    defaultAiModel ||
    mediaArtStatus?.ai_model ||
    "google/gemini-3.5-flash-lite";

  const modelById = useMemo(() => {
    const map = new Map<string, { id: string; label: string; short_label: string }>();
    for (const m of mediaArtStatus?.available_models ?? []) {
      map.set(m.id, m);
    }
    return map;
  }, [mediaArtStatus?.available_models]);

  const llmConfigured = Boolean(mediaArtStatus?.llm_configured);
  const mediaArtEnabled = mediaArtStatus ? mediaArtStatus.enabled : true;
  const isRunning = Boolean(mediaArtStatus?.ai_running);
  const hasGatefoldSelected = selectedTargets.includes("gatefold");
  const selectionKey = selectedReleaseIds.join(",");

  useEffect(() => {
    if (!llmConfigured || !mediaArtEnabled || selectedTargets.length === 0) {
      setPreview(null);
      setLoadingPreview(false);
      return undefined;
    }
    const fn = api.previewMediaArtAiAssist;
    if (typeof fn !== "function") return undefined;

    let active = true;
    setLoadingPreview(true);
    const timer = window.setTimeout(() => {
      Promise.resolve(
        fn({
          targets: selectedTargets,
          scope,
          model: activeModel,
          preserve_manual: preserveManual,
          only_gatefold_tagged: hasGatefoldSelected ? onlyGatefoldTagged : false,
          ...(selectedReleaseIds.length > 0 ? { release_ids: selectedReleaseIds } : {}),
        }),
      )
        .then((res) => {
          if (active && res) setPreview(res);
        })
        .catch(() => {
          if (active) setPreview(null);
        })
        .finally(() => {
          if (active) setLoadingPreview(false);
        });
    }, 100);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    llmConfigured,
    mediaArtEnabled,
    selectedTargets.join(","),
    scope,
    activeModel,
    preserveManual,
    hasGatefoldSelected,
    onlyGatefoldTagged,
    selectionKey,
    refreshSeq,
  ]);

  const coverage = preview?.coverage ?? mediaArtStatus?.target_coverage ?? null;
  const matchingCount = preview?.matching_count ?? null;
  const costLabel = formatCost(preview?.estimated_cost_usd);
  const activeModelShort = formatModelShort(activeModel, modelById);
  const activeModelLabel = modelById.get(activeModel)?.label || activeModelShort;

  const untouchedTargets = MEDIA_AI_TARGET_ORDER.filter((t) => !selectedTargets.includes(t));
  const needsConfirm = scope === "all" || !preserveManual;

  const triggerScan = async () => {
    await onStartScan({
      targets: selectedTargets,
      scope,
      model: activeModel,
      preserve_manual: preserveManual,
      only_gatefold_tagged: hasGatefoldSelected ? onlyGatefoldTagged : false,
      ...(selectedReleaseIds.length > 0 ? { release_ids: selectedReleaseIds } : {}),
    });
  };

  const handleClickStart = () => {
    if (selectedTargets.length === 0 || isRunning || startingAiScan || !discogsConfigured) return;
    if (matchingCount === 0) return;
    if (needsConfirm) {
      setConfirmOpen(true);
      return;
    }
    void triggerScan();
  };

  const runningTargetLabels = (mediaArtStatus?.ai_targets ?? []).map((t) =>
    mediaAiTargetShortLabel(t),
  );
  const foundParts = (mediaArtStatus?.ai_targets ?? [])
    .map((t) => {
      const count = mediaArtStatus?.ai_found_counts?.[t] ?? 0;
      if (count <= 0) return null;
      return `+${count} ${mediaAiTargetShortLabel(t)}`;
    })
    .filter((v): v is string => Boolean(v));

  const skipNotes: string[] = [];
  if (preview) {
    if (preview.skipped_manual > 0) skipNotes.push(`${preview.skipped_manual} manual`);
    if (preview.skipped_hidden_media > 0) {
      skipNotes.push(`${preview.skipped_hidden_media} drawn art`);
    }
    if ((preview.skipped_dismissed ?? 0) > 0) {
      skipNotes.push(`${preview.skipped_dismissed} lacking Discogs photos`);
    }
    if (scope === "missing" && preview.skipped_already_scanned > 0) {
      skipNotes.push(`${preview.skipped_already_scanned} already scanned`);
    }
  }

  return (
    <div
      data-testid="media-bulk-scan-bar"
      className="space-y-3 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-3 sm:p-4"
    >
      {llmConfigured && mediaArtEnabled ? (
        <div className="space-y-3">
          {selectedReleaseIds.length > 0 && (
            <div
              data-testid="bulk-selected-releases-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2.5 py-1.5 text-[11px] text-[#e6c38d]"
            >
              <span>
                Targeting <strong className="tabular-nums">{selectedReleaseIds.length}</strong>{" "}
                selected {selectedReleaseIds.length === 1 ? "release" : "releases"} from the queue
                below
              </span>
              <button
                type="button"
                onClick={onClearSelectedReleases}
                className="inline-flex items-center gap-1 rounded-[2px] border border-[#d6a054]/45 px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-[#e6c38d] hover:bg-[#d6a054]/20"
              >
                <X className="h-3 w-3" />
                Clear selection
              </button>
            </div>
          )}

          <MediaAiTargetChecklist
            mode="bulk"
            selected={selectedTargets}
            onChange={handleTargetsChange}
            coverage={coverage}
            perTargetMatching={preview?.per_target_matching ?? null}
            disabled={isRunning || startingAiScan}
          />

          {/* Scope, safety toggles & model picker */}
          <div className="flex flex-col gap-2.5 border-t border-ink/[0.1] pt-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div
                role="group"
                aria-label="Bulk scan scope"
                className="inline-flex rounded-[2px] border border-ink/[0.14] bg-[#1d1915] p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={scope === "missing"}
                  disabled={isRunning || startingAiScan}
                  onClick={() => setScope("missing")}
                  className={`rounded-[1.5px] px-2.5 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] transition ${
                    scope === "missing"
                      ? "bg-[#d6a054] font-semibold text-[#161310]"
                      : "text-[#a39686] hover:text-[#f2ece1]"
                  }`}
                >
                  Missing / Unscanned
                </button>
                <button
                  type="button"
                  aria-pressed={scope === "all"}
                  disabled={isRunning || startingAiScan}
                  onClick={() => setScope("all")}
                  className={`rounded-[1.5px] px-2.5 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] transition ${
                    scope === "all"
                      ? "bg-[#d6a054] font-semibold text-[#161310]"
                      : "text-[#a39686] hover:text-[#f2ece1]"
                  }`}
                >
                  Re-scan Existing
                </button>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-[#f2ece1]/90">
                <input
                  type="checkbox"
                  checked={preserveManual}
                  disabled={isRunning || startingAiScan}
                  onChange={(e) => setPreserveManual(e.target.checked)}
                  className="accent-[#d6a054]"
                />
                Keep manual picks &amp; custom label crops
              </label>

              {hasGatefoldSelected && (
                <label className="flex items-center gap-2 text-[11px] text-[#f2ece1]/90">
                  <input
                    type="checkbox"
                    checked={onlyGatefoldTagged}
                    disabled={isRunning || startingAiScan}
                    onChange={(e) => setOnlyGatefoldTagged(e.target.checked)}
                    className="accent-[#d6a054]"
                  />
                  Only vinyl tagged Gatefold / multi-LP
                </label>
              )}
            </div>

            {mediaArtStatus && mediaArtStatus.available_models.length > 0 && (
              <label className="flex shrink-0 flex-col gap-1 text-[11px] text-[#a39686] lg:items-end">
                <span className="flex w-full items-center justify-between gap-3 font-mono text-[9.5px] uppercase tracking-[0.05em]">
                  <span>Model</span>
                  <span className="normal-case tracking-normal text-[#796d5e]">
                    {modelOverride ? "Temporary override" : "Inherits Settings"}
                  </span>
                </span>
                <select
                  aria-label="Bulk AI scan model"
                  disabled={isRunning || startingAiScan}
                  value={modelOverride}
                  onChange={(e) => setModelOverride(e.target.value)}
                  className="w-full rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2 py-1 font-mono text-[10px] text-[#f2ece1] focus:border-[#d6a054] focus:outline-none disabled:opacity-45 lg:w-auto"
                >
                  <option value="" className="bg-[#171310] text-[#f2ece1]">
                    Inherit default (
                    {formatModelShort(defaultAiModel || mediaArtStatus.ai_model, modelById)})
                  </option>
                  {mediaArtStatus.available_models.map((opt) => (
                    <option
                      key={opt.id}
                      value={opt.id}
                      className="bg-[#171310] text-[#f2ece1]"
                    >
                      {opt.short_label}
                    </option>
                  ))}
                  {modelOverride &&
                    !mediaArtStatus.available_models.some((m) => m.id === modelOverride) && (
                      <option value={modelOverride} className="bg-[#171310] text-[#f2ece1]">
                        {activeModelShort}
                      </option>
                    )}
                </select>
              </label>
            )}
          </div>

          {/* Preflight summary + CTA */}
          <div
            data-testid="bulk-ai-preflight"
            className="flex flex-col gap-2.5 rounded-[2px] border border-ink/[0.1] bg-[#1d1915]/75 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 space-y-0.5 text-[11px] leading-snug text-[#a39686]">
              <p className="text-[#f2ece1]">
                {selectedTargets.length === 0 ? (
                  "Select at least one media type above."
                ) : loadingPreview && preview === null ? (
                  "Calculating matching releases…"
                ) : matchingCount !== null ? (
                  <>
                    <strong className="tabular-nums">{matchingCount}</strong>{" "}
                    {matchingCount === 1 ? "release" : "releases"} to scan
                    {costLabel ? (
                      <span className="ml-1.5 font-mono text-[10px] text-[#e6c38d]">
                        est. {costLabel}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>Ready to scan {selectedTargets.map((t) => mediaAiTargetShortLabel(t)).join(", ")}</>
                )}
              </p>
              {selectedTargets.length > 0 && (
                <p className="text-[10.5px]">
                  Updating:{" "}
                  <span className="text-[#f2ece1]/90">
                    {selectedTargets.map((t) => mediaAiTargetShortLabel(t)).join(", ")}
                  </span>
                  {(untouchedTargets.length > 0 || preserveManual) && (
                    <>
                      {" "}
                      · Untouched:{" "}
                      {[
                        ...untouchedTargets.map((t) => mediaAiTargetShortLabel(t)),
                        ...(preserveManual ? ["manual picks"] : []),
                      ].join(", ")}
                    </>
                  )}
                  {skipNotes.length > 0 && (
                    <span className="text-[#796d5e]"> · Skipped: {skipNotes.join(", ")}</span>
                  )}
                </p>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {isRunning && (
                <button
                  type="button"
                  onClick={() => void onCancelScan()}
                  className="inline-flex items-center justify-center rounded-[2px] border border-[#d98276]/45 px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] text-[#d98276] transition hover:bg-[#d98276]/10"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                data-testid="bulk-ai-scan-start-btn"
                disabled={
                  startingAiScan ||
                  isRunning ||
                  !discogsConfigured ||
                  selectedTargets.length === 0 ||
                  matchingCount === 0
                }
                onClick={handleClickStart}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] bg-[#d6a054] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#161310] transition hover:bg-[#e1ae64] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {startingAiScan || isRunning ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3 shrink-0" />
                )}
                {isRunning
                  ? "Scanning…"
                  : matchingCount !== null
                    ? `Start AI Scan (${matchingCount})`
                    : "Start AI Scan"}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <span className="block font-mono text-[10.5px] text-[#a39686]">
          {mediaArtEnabled ? (
            <>
              AI not configured —{" "}
              {onOpenIntegrations ? (
                <button
                  type="button"
                  onClick={onOpenIntegrations}
                  className="text-[#d6a054] underline-offset-2 transition hover:underline"
                >
                  Configure in Settings → Integrations
                </button>
              ) : (
                <span>configure in Settings → Integrations</span>
              )}
            </>
          ) : (
            "Discogs photos disabled above"
          )}
        </span>
      )}

      {/* Companion non-gallery tools */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink/[0.1] pt-2.5">
        <span className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#796d5e]">
          Other bulk tools
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={startingPreviewScan || Boolean(previewStatus?.progress.running)}
            onClick={() => void onScanPreviews()}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2.5 py-1.5 font-mono text-[9.5px] uppercase tracking-[0.05em] text-[#f2ece1]/90 transition hover:border-[#d6a054]/60 hover:text-[#e6c38d] disabled:cursor-not-allowed disabled:opacity-40 sm:text-[10px]"
          >
            <Music2 className="h-3 w-3 shrink-0 text-[#d6a054]" />
            <span>
              {previewStatus?.progress.running
                ? "Scanning Track Previews…"
                : `Scan Missing Track Previews (${pendingPreviewCount})`}
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenCoverAudit}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2.5 py-1.5 font-mono text-[9.5px] uppercase tracking-[0.05em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054]/20 sm:text-[10px]"
          >
            Bulk Cover Audit
          </button>
        </div>
      </div>

      {/* Live progress bars */}
      {isRunning && mediaArtStatus && (
        <div>
          <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10px] text-[#f2ece1]">
            <span className="truncate">
              AI Scan{runningTargetLabels.length ? ` (${runningTargetLabels.join(", ")})` : ""}:{" "}
              {mediaArtStatus.ai_current_title || "Scanning releases…"}
            </span>
            <span className="shrink-0 text-[#d6a054] tabular-nums">
              {mediaArtStatus.ai_current}/{mediaArtStatus.ai_total}
            </span>
          </div>
          <div className="h-[2px] w-full overflow-hidden bg-ink/[0.12]">
            <div
              className="h-full bg-[#d6a054] transition-all duration-300"
              style={{
                width: `${
                  mediaArtStatus.ai_total > 0
                    ? Math.round((mediaArtStatus.ai_current / mediaArtStatus.ai_total) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
          {foundParts.length > 0 && (
            <p className="mt-1 font-mono text-[9.5px] text-[#85c299] tabular-nums">
              Found so far: {foundParts.join(" · ")}
            </p>
          )}
        </div>
      )}

      {previewStatus?.progress.running && (
        <div>
          <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10px] text-[#f2ece1]">
            <span className="truncate">
              Track Previews: {previewStatus.progress.current_title || "Scanning iTunes…"}
            </span>
            <span className="shrink-0 text-[#d6a054] tabular-nums">
              {previewStatus.progress.processed}/{previewStatus.progress.total}
            </span>
          </div>
          <div className="h-[2px] w-full overflow-hidden bg-ink/[0.12]">
            <div
              className="h-full bg-[#d6a054] transition-all duration-300"
              style={{
                width: `${
                  previewStatus.progress.total > 0
                    ? Math.round(
                        (previewStatus.progress.processed / previewStatus.progress.total) * 100,
                      )
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {(error || mediaArtStatus?.ai_last_error || previewStatus?.progress.last_error) && (
        <p className="text-[11px] text-[#d98276]">
          {error || mediaArtStatus?.ai_last_error || previewStatus?.progress.last_error}
        </p>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title={scope === "all" ? "Re-scan Existing Media?" : "Overwrite Manual Picks?"}
        description={
          `This will run Vision AI (${activeModelLabel}) across ${matchingCount ?? "matching"} release${matchingCount === 1 ? "" : "s"} for: ${selectedTargets.map((t) => mediaAiTargetShortLabel(t)).join(", ")}.` +
          (preserveManual
            ? " Manual picks and custom label crops stay untouched."
            : " WARNING: Manual picks and custom label crops for the checked targets will be replaced.")
        }
        confirmLabel={scope === "all" ? "Re-scan Selected Types" : "Run & Overwrite"}
        danger
        busy={startingAiScan}
        onConfirm={async () => {
          await triggerScan();
          setConfirmOpen(false);
        }}
        onCancel={() => {
          if (!startingAiScan) setConfirmOpen(false);
        }}
      />
    </div>
  );
}
