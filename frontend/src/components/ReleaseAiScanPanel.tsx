import { Ban, Check, Loader2, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  notifyTriageDismissalsChanged,
  TRIAGE_DISMISSALS_CHANGED_EVENT,
} from "../lib/api";
import type {
  MediaAiTarget,
  MediaArtAIScanResponse,
  MediaArtReleaseAIScanPhase,
  MediaArtStatusResponse,
  MediaTriageDismissScope,
  ReleaseDetail,
} from "../types";
import {
  MEDIA_AI_TARGET_ORDER,
  type MediaAiFormatKind,
  mediaAiTargetShortLabel,
} from "./MediaAiTargetChecklist";

export interface ReleaseAiScanPanelProps {
  releaseId: number;
  detail: ReleaseDetail | null;
  formatKind: MediaAiFormatKind;
  isPictureDisc?: boolean;
  mediaArtStatus: MediaArtStatusResponse | null;
  discogsConfigured: boolean;
  sandboxMode?: boolean;
  onOpenIntegrations?: () => void;
  onJumpToResult?: (target: "back" | "gatefold" | "inner" | "discs") => void;
  onDetailPatched: (patch: Partial<ReleaseDetail>) => void;
  onTriageDismissalsChange?: (dismissals: Record<string, MediaTriageDismissScope[]>) => void;
  onRefreshDetail?: () => void;
  onSlotsRefresh: () => void;
  onChanged: () => void;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
}

const SCAN_POLL_INTERVAL_MS = 1200;
const MAX_CONSECUTIVE_POLL_ERRORS = 5;

function formatScanPhaseLabel(phase: MediaArtReleaseAIScanPhase | null): string {
  switch (phase) {
    case "fetching_photos":
      return "Fetching photos…";
    case "analyzing":
      return "Analyzing with AI…";
    case "cropping":
      return "Cropping artwork…";
    default:
      return "Scanning…";
  }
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

function computeMissingTargets(
  detail: ReleaseDetail | null,
  formatKind: MediaAiFormatKind,
): MediaAiTarget[] {
  const applicable: MediaAiTarget[] =
    formatKind === "vinyl" ? [...MEDIA_AI_TARGET_ORDER] : ["media", "back_cover"];
  const targets = detail?.media_art_targets;
  const hidden = Boolean(detail?.media_art_hidden);
  if (!targets) {
    return applicable.filter((t) => !(t === "media" && hidden));
  }
  return applicable.filter((t) => {
    if (t === "media" && hidden) return false;
    const st = targets[t];
    if (!st) return true;
    return st.applicable && (st.status === "missing" || st.status === "partial");
  });
}

function computeNonManualTargets(
  detail: ReleaseDetail | null,
  formatKind: MediaAiFormatKind,
): MediaAiTarget[] {
  const applicable: MediaAiTarget[] =
    formatKind === "vinyl" ? [...MEDIA_AI_TARGET_ORDER] : ["media", "back_cover"];
  const targets = detail?.media_art_targets;
  const hidden = Boolean(detail?.media_art_hidden);
  if (!targets) {
    return applicable.filter((t) => !(t === "media" && hidden));
  }
  return applicable.filter((t) => {
    if (t === "media" && hidden) return false;
    const st = targets[t];
    if (!st) return true;
    return st.applicable && st.status !== "manual" && st.status !== "removed";
  });
}

export function ReleaseAiScanPanel({
  releaseId,
  detail,
  formatKind,
  isPictureDisc = false,
  mediaArtStatus,
  discogsConfigured,
  sandboxMode = false,
  onOpenIntegrations,
  onJumpToResult,
  onDetailPatched,
  onTriageDismissalsChange,
  onRefreshDetail,
  onSlotsRefresh,
  onChanged,
  onToast,
  onError,
}: ReleaseAiScanPanelProps) {
  const missingTargets = useMemo(
    () => computeMissingTargets(detail, formatKind),
    [detail, formatKind],
  );
  const nonManualTargets = useMemo(
    () => computeNonManualTargets(detail, formatKind),
    [detail, formatKind],
  );
  const scanTargets = missingTargets.length > 0 ? missingTargets : nonManualTargets;

  const [startingScan, setStartingScan] = useState(false);
  const [pollingScan, setPollingScan] = useState(false);
  const [scanPhase, setScanPhase] = useState<MediaArtReleaseAIScanPhase | null>(null);
  const [rescanningCv, setRescanningCv] = useState(false);
  const [togglingDismiss, setTogglingDismiss] = useState(false);
  const [dismissalsOverride, setDismissalsOverride] = useState<
    Record<string, MediaTriageDismissScope[]> | null
  >(null);
  const [lastResult, setLastResult] = useState<MediaArtAIScanResponse | null>(null);

  useEffect(() => {
    setDismissalsOverride(null);
  }, [mediaArtStatus?.triage_dismissals]);

  useEffect(() => {
    const onDismissalsChanged = (ev: Event) => {
      const payload = (ev as CustomEvent<Record<string, MediaTriageDismissScope[]>>).detail;
      if (!payload || typeof payload !== "object") return;
      setDismissalsOverride(payload);
    };
    window.addEventListener(TRIAGE_DISMISSALS_CHANGED_EVENT, onDismissalsChanged);
    return () => {
      window.removeEventListener(TRIAGE_DISMISSALS_CHANGED_EVENT, onDismissalsChanged);
    };
  }, []);

  const effectiveDismissals = dismissalsOverride ?? mediaArtStatus?.triage_dismissals ?? {};
  const isMediaDismissed = Boolean(effectiveDismissals[String(releaseId)]?.includes("media"));

  const scanning = startingScan || pollingScan;

  const pollTimerRef = useRef<number | null>(null);
  const pollInFlightRef = useRef(false);
  const pollErrorCountRef = useRef(0);
  const activeReleaseIdRef = useRef(releaseId);
  const scanTargetsRef = useRef<MediaAiTarget[]>(scanTargets);
  const mountedRef = useRef(true);

  const llmReady = Boolean(mediaArtStatus?.llm_configured);
  const mediaArtEnabled = mediaArtStatus ? mediaArtStatus.enabled : true;

  const labelOpts = useMemo(
    () => ({ formatKind, isPictureDisc }),
    [formatKind, isPictureDisc],
  );

  const callbacksRef = useRef({
    onDetailPatched,
    onRefreshDetail,
    onSlotsRefresh,
    onChanged,
    onToast,
    onError,
    availableModels: mediaArtStatus?.available_models,
  });
  callbacksRef.current = {
    onDetailPatched,
    onRefreshDetail,
    onSlotsRefresh,
    onChanged,
    onToast,
    onError,
    availableModels: mediaArtStatus?.available_models,
  };

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const applyScanResult = useCallback(
    (res: MediaArtAIScanResponse, fallbackTargets: MediaAiTarget[]) => {
      const cb = callbacksRef.current;
      const scannedSet = new Set<MediaAiTarget>(
        res.scanned_targets && res.scanned_targets.length > 0
          ? res.scanned_targets
          : fallbackTargets,
      );
      const patch: Partial<ReleaseDetail> = {
        media_art_ai_model: res.model_used,
      };
      if (scannedSet.has("media")) {
        patch.media_art = res.media_art;
        patch.media_art_hidden = res.media_art_hidden;
      }
      if (scannedSet.has("back_cover")) {
        patch.back_cover_image = res.back_cover_image;
        patch.back_cover_automatic = res.back_cover_automatic;
      }
      if (scannedSet.has("gatefold")) {
        if (res.gatefold_image !== undefined) patch.gatefold_image = res.gatefold_image;
        if (res.gatefold_center_image !== undefined) {
          patch.gatefold_center_image = res.gatefold_center_image;
        }
        if (res.gatefold_right_image !== undefined) {
          patch.gatefold_right_image = res.gatefold_right_image;
        }
        if (res.gatefold_panels !== undefined) {
          patch.gatefold_panels = res.gatefold_panels;
        }
        if (res.gatefold_automatic !== undefined) {
          patch.gatefold_automatic = res.gatefold_automatic;
        }
      }
      if (scannedSet.has("inner_sleeves") && res.inner_sleeves) {
        patch.inner_sleeves = res.inner_sleeves;
      }
      if (res.media_art_targets) {
        patch.media_art_targets = res.media_art_targets;
      }
      cb.onDetailPatched(patch);
      if (scannedSet.has("media")) {
        cb.onSlotsRefresh();
      }
      setLastResult(res);

      const shortModel = formatShortModelLabel(res.model_used, cb.availableModels);
      if (res.gallery_photo_count === 0) {
        cb.onToast("No secondary gallery photos on Discogs");
      } else {
        const parts: string[] = [];
        if (scannedSet.has("media")) {
          parts.push(
            res.matched_sides === 1 ? "1 side" : `${res.matched_sides} sides`,
          );
        }
        if (scannedSet.has("back_cover") && res.back_cover_found) {
          parts.push("back cover");
        }
        if (scannedSet.has("gatefold") && res.gatefold_found) {
          parts.push(res.gatefold_panels === 3 ? "trifold" : "gatefold");
        }
        if (scannedSet.has("inner_sleeves") && (res.inner_sleeves_found ?? 0) > 0) {
          const n = res.inner_sleeves_found ?? 0;
          parts.push(n === 1 ? "1 inner sleeve" : `${n} inner sleeves`);
        }
        cb.onToast(
          parts.length > 0
            ? `AI scan found ${parts.join(" + ")} (${shortModel})`
            : `AI scan complete — no new matches (${shortModel})`,
        );
      }
      cb.onChanged();
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPollTimer();
    };
  }, [clearPollTimer]);

  useEffect(() => {
    activeReleaseIdRef.current = releaseId;
    clearPollTimer();
    pollInFlightRef.current = false;
    pollErrorCountRef.current = 0;
    setStartingScan(false);
    setPollingScan(false);
    setScanPhase(null);
    setLastResult(null);

    if (!llmReady || !discogsConfigured || !mediaArtEnabled) {
      return;
    }
    let cancelled = false;
    void api
      .getReleaseMediaArtAIScanStatus(releaseId)
      .then((status) => {
        if (cancelled || !mountedRef.current || activeReleaseIdRef.current !== releaseId) {
          return;
        }
        if (status && status.state === "running") {
          if (status.targets?.length) {
            scanTargetsRef.current = status.targets;
          }
          setScanPhase(status.phase);
          setPollingScan(true);
        }
      })
      .catch(() => {
        // Ignore silent mount-time status check errors.
      });

    return () => {
      cancelled = true;
    };
  }, [releaseId, llmReady, discogsConfigured, mediaArtEnabled, clearPollTimer]);

  useEffect(() => {
    if (!pollingScan) {
      clearPollTimer();
      return;
    }
    let cancelled = false;
    const targetReleaseId = releaseId;

    const scheduleNext = () => {
      if (cancelled || !mountedRef.current || activeReleaseIdRef.current !== targetReleaseId) {
        return;
      }
      clearPollTimer();
      pollTimerRef.current = window.setTimeout(() => {
        void pollOnce();
      }, SCAN_POLL_INTERVAL_MS);
    };

    const pollOnce = async () => {
      if (
        cancelled ||
        !mountedRef.current ||
        activeReleaseIdRef.current !== targetReleaseId ||
        pollInFlightRef.current
      ) {
        return;
      }
      pollInFlightRef.current = true;
      try {
        const status = await api.getReleaseMediaArtAIScanStatus(targetReleaseId);
        if (cancelled || !mountedRef.current || activeReleaseIdRef.current !== targetReleaseId) {
          return;
        }
        pollErrorCountRef.current = 0;
        if (status.state === "running") {
          setScanPhase(status.phase);
          if (status.targets?.length) {
            scanTargetsRef.current = status.targets;
          }
          scheduleNext();
        } else if (status.state === "done") {
          clearPollTimer();
          setPollingScan(false);
          setScanPhase(null);
          if (status.result) {
            applyScanResult(
              status.result,
              status.targets?.length ? status.targets : scanTargetsRef.current,
            );
          } else {
            callbacksRef.current.onRefreshDetail?.();
            callbacksRef.current.onSlotsRefresh();
            callbacksRef.current.onChanged();
          }
        } else if (status.state === "error") {
          clearPollTimer();
          setPollingScan(false);
          setScanPhase(null);
          callbacksRef.current.onError(status.error || "Failed to run AI photo scan");
        } else {
          clearPollTimer();
          setPollingScan(false);
          setScanPhase(null);
          callbacksRef.current.onError(
            "AI photo scan status was lost. Refresh to check results or try again.",
          );
        }
      } catch {
        if (cancelled || !mountedRef.current || activeReleaseIdRef.current !== targetReleaseId) {
          return;
        }
        pollErrorCountRef.current += 1;
        if (pollErrorCountRef.current >= MAX_CONSECUTIVE_POLL_ERRORS) {
          clearPollTimer();
          setPollingScan(false);
          setScanPhase(null);
          callbacksRef.current.onError(
            "Connection interrupted while checking AI scan progress. Refresh to see if it finished or try again.",
          );
        } else {
          scheduleNext();
        }
      } finally {
        pollInFlightRef.current = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" && !cancelled && !pollInFlightRef.current) {
        clearPollTimer();
        void pollOnce();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    scheduleNext();

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearPollTimer();
    };
  }, [pollingScan, releaseId, clearPollTimer, applyScanResult]);

  const busy = scanning || rescanningCv;

  const handleAutoFindMissing = async () => {
    if (busy || !detail || !llmReady || !discogsConfigured || scanTargets.length === 0) {
      return;
    }
    pollErrorCountRef.current = 0;
    scanTargetsRef.current = scanTargets;
    setStartingScan(true);
    setScanPhase("fetching_photos");
    onError(null);
    const targetModel = mediaArtStatus?.ai_model || undefined;
    try {
      const started = await api.startReleaseMediaArtAIScan(detail.release_id, {
        targets: scanTargets,
        ...(targetModel ? { model: targetModel } : {}),
        overwrite_manual: false,
      });
      if (!mountedRef.current || activeReleaseIdRef.current !== detail.release_id) {
        return;
      }
      setStartingScan(false);
      if (started.state === "done" && started.result) {
        setPollingScan(false);
        setScanPhase(null);
        applyScanResult(
          started.result,
          started.targets?.length ? started.targets : scanTargets,
        );
      } else if (started.state === "error") {
        setPollingScan(false);
        setScanPhase(null);
        onError(started.error || "Failed to run AI photo scan");
      } else {
        setScanPhase(started.phase || "fetching_photos");
        if (started.targets?.length) {
          scanTargetsRef.current = started.targets;
        }
        setPollingScan(true);
      }
    } catch (err) {
      if (!mountedRef.current || activeReleaseIdRef.current !== detail.release_id) {
        return;
      }
      setStartingScan(false);
      setPollingScan(false);
      setScanPhase(null);
      onError(err instanceof Error ? err.message : "Failed to run AI photo scan");
    }
  };

  const handleRescanCv = async () => {
    if (busy || !detail || !discogsConfigured) return;
    setRescanningCv(true);
    onError(null);
    try {
      const res = await api.rescanMediaArt(detail.release_id);
      onDetailPatched({
        media_art: res.media_art,
        media_art_hidden: res.media_art_hidden,
        ...(res.inner_sleeves ? { inner_sleeves: res.inner_sleeves } : {}),
      });
      onSlotsRefresh();
      onRefreshDetail?.();
      const count = res.slots.filter((s) => !s.unused && s.url).length;
      onToast(`Keyless CV found ${count} ${count === 1 ? "side" : "sides"}`);
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Keyless CV scan failed");
    } finally {
      setRescanningCv(false);
    }
  };

  const handleToggleMediaDismiss = async () => {
    if (togglingDismiss || sandboxMode) return;
    const nextDismissed = !isMediaDismissed;
    setTogglingDismiss(true);
    onError(null);
    try {
      const res = await api.setMediaTriageDismissed(releaseId, {
        dismissed: nextDismissed,
        scopes: ["media"],
      });
      const nextMap: Record<string, MediaTriageDismissScope[]> = res?.triage_dismissals
        ? res.triage_dismissals
        : (() => {
            const copy = { ...effectiveDismissals };
            const key = String(releaseId);
            const nextScopes = new Set<MediaTriageDismissScope>(copy[key] ?? []);
            if (nextDismissed) nextScopes.add("media");
            else nextScopes.delete("media");
            if (nextScopes.size > 0) copy[key] = Array.from(nextScopes);
            else delete copy[key];
            return copy;
          })();
      setDismissalsOverride(nextMap);
      onTriageDismissalsChange?.(nextMap);
      notifyTriageDismissalsChanged(nextMap);
      onToast(
        nextDismissed ? "Marked as lacking Discogs photos" : "Restored to triage queue",
      );
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update triage status");
    } finally {
      setTogglingDismiss(false);
    }
  };

  const showAiPrimary = llmReady && mediaArtEnabled && discogsConfigured;
  const primaryIdleLabel =
    missingTargets.length > 0 || scanTargets.length === 0
      ? "Auto-Find Missing Photos"
      : "Re-scan Photos";
  const primaryTitle =
    scanTargets.length === 0
      ? "All photo slots are manually set"
      : missingTargets.length > 0
        ? `Scan Discogs gallery for missing ${missingTargets.map((t) => mediaAiTargetShortLabel(t, labelOpts)).join(", ")}`
        : "Re-scan non-manual Discogs gallery photos";

  return (
    <div
      data-testid="release-ai-scan-panel"
      className="space-y-2 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-2.5"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {showAiPrimary && (
          <button
            type="button"
            data-testid="studio-ai-scan-button"
            disabled={busy || !detail || scanTargets.length === 0}
            title={primaryTitle}
            onClick={() => void handleAutoFindMissing()}
            className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] bg-[#d6a054] px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#161310] transition hover:bg-[#e1ae64] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {scanning ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            {scanning ? formatScanPhaseLabel(scanPhase) : primaryIdleLabel}
          </button>
        )}

        {discogsConfigured && (
          <button
            type="button"
            data-testid="studio-rescan-cv-button"
            disabled={busy || !detail}
            onClick={() => void handleRescanCv()}
            title="Run free local computer-vision detection for labels and barcode back cover (keeps AI gatefolds)"
            className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-45 ${
              showAiPrimary
                ? "border-ink/[0.16] bg-[#1d1915] text-[#f2ece1]/85 hover:border-[#d6a054]/60 hover:text-[#f2ece1]"
                : "flex-1 border-[#d6a054]/50 bg-[#d6a054]/10 font-semibold text-[#e6c38d] hover:bg-[#d6a054]/20"
            }`}
          >
            <RefreshCw className={`h-3 w-3 ${rescanningCv ? "animate-spin" : ""}`} />
            {rescanningCv ? "Scanning…" : "Keyless CV"}
          </button>
        )}

        {!sandboxMode && (
          <button
            type="button"
            data-testid="studio-triage-dismiss-toggle"
            aria-pressed={isMediaDismissed}
            disabled={togglingDismiss}
            onClick={() => void handleToggleMediaDismiss()}
            title={
              isMediaDismissed
                ? "Return this release to the label triage queue and bulk AI scans"
                : "Mark as lacking Discogs photos — removes from triage & bulk scans without hiding existing art"
            }
            className={`inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-45 ${
              isMediaDismissed
                ? "border-[#d6a054]/50 bg-[#d6a054]/15 font-semibold text-[#e6c38d] hover:border-[#d6a054] hover:bg-[#d6a054]/25"
                : "border-ink/[0.16] bg-[#1d1915] text-[#a39686] hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
            }`}
          >
            {togglingDismiss ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : isMediaDismissed ? (
              <RotateCcw className="h-3 w-3" />
            ) : (
              <Ban className="h-3 w-3" />
            )}
            {isMediaDismissed ? "Restore" : "No Discogs Photos"}
          </button>
        )}
      </div>

      {(detail?.media_art_ai_model || isMediaDismissed) && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[9.5px] text-[#a39686]">
          {detail?.media_art_ai_model && (
            <span
              data-testid="studio-media-art-provenance"
              className="inline-flex items-center gap-1 text-[#e6c38d]"
            >
              <Sparkles className="h-2.5 w-2.5 shrink-0" />
              <span>
                Last AI ·{" "}
                {formatShortModelLabel(
                  detail.media_art_ai_model,
                  mediaArtStatus?.available_models,
                )}
              </span>
            </span>
          )}
          {isMediaDismissed && (
            <span
              data-testid="studio-triage-dismissed-badge"
              className="rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-1.5 py-0.5 text-[9px] text-[#a39686]"
            >
              Excluded from triage · No Discogs Photos
            </span>
          )}
        </div>
      )}

      {!llmReady && (
        <p className="text-[10.5px] leading-snug text-[#a39686]">
          Vision AI not configured — use free Keyless CV or{" "}
          {onOpenIntegrations ? (
            <button
              type="button"
              onClick={onOpenIntegrations}
              className="text-[#d6a054] underline-offset-2 hover:underline"
            >
              configure in Settings → Integrations
            </button>
          ) : (
            <span>configure in Settings → Integrations</span>
          )}
          .
        </p>
      )}

      {!mediaArtEnabled && (
        <p className="text-[10.5px] leading-snug text-[#a39686]">
          Discogs photos are disabled globally in Settings → Media &amp; AI.
        </p>
      )}

      {lastResult && (
        <div
          data-testid="studio-ai-scan-result"
          className="flex flex-wrap items-center gap-1.5 border-t border-ink/[0.1] pt-2"
        >
          <span className="inline-flex items-center gap-1 font-mono text-[9.5px] font-semibold uppercase tracking-[0.06em] text-[#85c299]">
            <Check className="h-3 w-3 shrink-0" />
            <span>Scan</span>
          </span>
          {lastResult.gallery_photo_count === 0 ? (
            <span className="text-[10.5px] text-[#a39686]">
              No secondary gallery photos on Discogs.
            </span>
          ) : (
            <>
              {(lastResult.scanned_targets ?? scanTargets).includes("media") && (
                <button
                  type="button"
                  onClick={() => onJumpToResult?.("discs")}
                  className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#f2ece1] transition hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
                >
                  {mediaAiTargetShortLabel("media", labelOpts)}: {lastResult.matched_sides}
                </button>
              )}
              {(lastResult.scanned_targets ?? scanTargets).includes("back_cover") && (
                <button
                  type="button"
                  onClick={() => onJumpToResult?.("back")}
                  className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#f2ece1] transition hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
                >
                  Back Cover: {lastResult.back_cover_found ? "Found" : "None"}
                </button>
              )}
              {(lastResult.scanned_targets ?? scanTargets).includes("gatefold") && (
                <button
                  type="button"
                  onClick={() => onJumpToResult?.("gatefold")}
                  className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#f2ece1] transition hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
                >
                  {lastResult.gatefold_found && lastResult.gatefold_panels === 3
                    ? "Trifold: Found"
                    : `Gatefold: ${lastResult.gatefold_found ? "Found" : "None"}`}
                </button>
              )}
              {(lastResult.scanned_targets ?? scanTargets).includes("inner_sleeves") && (
                <button
                  type="button"
                  onClick={() => onJumpToResult?.("inner")}
                  className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#f2ece1] transition hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
                >
                  Inner Sleeves: {lastResult.inner_sleeves_found ?? 0}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
