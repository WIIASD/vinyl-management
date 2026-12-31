import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Music2,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { withCoverWidth, withMediaArtWidth } from "../lib/coverUrl";
import { useReleaseCoverOrigin } from "../lib/transitionOrigin";
import type {
  MediaArtAIReviewCategory,
  MediaArtAIReviewItem,
  MediaArtAIReviewResponse,
  MediaArtStatusResponse,
  PreviewReleaseOverview,
  PreviewStatusResponse,
  ReleaseSummary,
  ReleaseTransitionOrigin,
} from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { ReleaseCoverThumb } from "./ReleaseCoverTrigger";
import { CoverAuditModal } from "./CoverAuditModal";
import { MediaArtReviewLightbox } from "./MediaArtReviewLightbox";
import type { PressingStudioTab, StudioQueueSection } from "./PressingStudioDrawer";

export interface MediaAiQueuePanelProps {
  initialSection?: StudioQueueSection;
  items: ReleaseSummary[];
  discogsConfigured: boolean;
  defaultAiModel?: string | null;
  onOpenIntegrations?: () => void;
  onOpenRecordStudio?: (releaseId: number, tab: PressingStudioTab, queueIds: number[]) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  onChanged?: () => void;
}

interface UnifiedAttentionRow {
  releaseId: number;
  title: string;
  artists: string[];
  coverImage: string | null;
  coverFlagged: boolean;
  coverChip: string | null;
  aiNeedsAttention: boolean;
  aiChip: string | null;
  aiHidden: boolean;
  previewIncomplete: boolean;
  previewMatched: number;
  previewTotal: number;
  previewChip: string | null;
  defaultTab: PressingStudioTab;
}

function previewBadgeClass(matched: number, total: number): string {
  if (total > 0 && matched === 0) {
    return "border-[#d98276]/40 bg-[#d98276]/10 text-[#f0b4ab]";
  }
  if (matched < total) {
    return "border-[#d6a054]/45 bg-[#d6a054]/10 text-[#e6c38d]";
  }
  return "border-ink/[0.14] bg-[#1d1915] text-[#a39686]";
}

function coverIssueChip(item: ReleaseSummary): string | null {
  const audit = item.cover_audit;
  if (!audit || audit.status !== "flagged") return null;
  if (audit.issues.includes("no_cover")) return "Cover: Missing";
  if (audit.issues.includes("non_square") && audit.discogs_width && audit.discogs_height) {
    return `Cover: ${audit.discogs_width}×${audit.discogs_height}`;
  }
  if (audit.issues.includes("low_res") && audit.discogs_width) {
    return `Cover: ${audit.discogs_width}px`;
  }
  return "Cover: Flagged";
}

const QUEUE_PAGE_SIZE = 50;

function formatModelShort(
  modelId: string | null | undefined,
  modelById?: ReadonlyMap<string, { id: string; short_label: string; label?: string }>,
): string {
  if (!modelId) return "AI";
  const found = modelById?.get(modelId)?.short_label;
  if (found) return found;
  const parts = modelId.split("/");
  return (parts[parts.length - 1] || modelId).slice(0, 20);
}

export function MediaAiQueuePanel({
  initialSection = "attention",
  items,
  discogsConfigured,
  defaultAiModel = null,
  onOpenIntegrations,
  onOpenRecordStudio,
  onPrepareTransition,
  onChanged,
}: MediaAiQueuePanelProps) {
  const [section, setSection] = useState<StudioQueueSection>(initialSection);
  const [searchQuery, setSearchQuery] = useState("");
  const [aiReviewFilter, setAiReviewFilter] = useState<MediaArtAIReviewCategory | "all">(
    "found_art",
  );
  const [visibleLimit, setVisibleLimit] = useState(QUEUE_PAGE_SIZE);

  const [mediaArtStatus, setMediaArtStatus] = useState<MediaArtStatusResponse | null>(null);
  const [aiReview, setAiReview] = useState<MediaArtAIReviewResponse | null>(null);
  const [loadingAiReview, setLoadingAiReview] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<PreviewStatusResponse | null>(null);

  const [startingAiScan, setStartingAiScan] = useState(false);
  const [confirmRescanAllOpen, setConfirmRescanAllOpen] = useState(false);
  const [startingPreviewScan, setStartingPreviewScan] = useState(false);
  const [rescanningReleaseId, setRescanningReleaseId] = useState<number | null>(null);
  const [togglingHiddenReleaseId, setTogglingHiddenReleaseId] = useState<number | null>(null);
  const [coverAuditOpen, setCoverAuditOpen] = useState(false);
  const [lightboxState, setLightboxState] = useState<{ releaseId: number; index: number } | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const panelRef = useRef<HTMLElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const { prepareFromElement: prepareStudioOrigin } = useReleaseCoverOrigin({
    onPrepareTransition,
  });
  const openStudioFromRow = useCallback(
    (
      releaseId: number,
      tab: PressingStudioTab,
      queueIds: number[],
      sourceEl?: HTMLElement | null,
    ) => {
      if (!onOpenRecordStudio) return;
      prepareStudioOrigin(sourceEl ?? null, releaseId, panelRef.current);
      onOpenRecordStudio(releaseId, tab, queueIds);
    },
    [onOpenRecordStudio, prepareStudioOrigin],
  );
  const activeModel =
    defaultAiModel || mediaArtStatus?.ai_model || "google/gemini-3.5-flash-lite";
  const activeModelRef = useRef(activeModel);
  activeModelRef.current = activeModel;

  const showNotice = useCallback((msg: string) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setNotice(msg);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    setVisibleLimit(QUEUE_PAGE_SIZE);
  }, [section, aiReviewFilter, searchQuery]);

  const fetchMediaArtStatus = useCallback(async () => {
    const fn = api.getMediaArtStatus;
    if (typeof fn !== "function") return;
    try {
      const res = await fn(defaultAiModel || undefined);
      if (res) setMediaArtStatus(res);
    } catch {
      // Ignore in partial test stubs
    }
  }, [defaultAiModel]);

  const fetchAiReview = useCallback(async () => {
    const fn = api.getMediaArtAiReview;
    if (typeof fn !== "function") return;
    setLoadingAiReview(true);
    try {
      const res = await fn();
      if (res) setAiReview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load AI photo results");
    } finally {
      setLoadingAiReview(false);
    }
  }, []);

  const fetchPreviewStatus = useCallback(async () => {
    const fn = api.getPreviewStatus;
    if (typeof fn !== "function") return;
    try {
      const res = await fn();
      if (res) setPreviewStatus(res);
    } catch {
      // Ignore in partial test stubs
    }
  }, []);

  useEffect(() => {
    void fetchMediaArtStatus();
  }, [fetchMediaArtStatus]);

  useEffect(() => {
    void fetchAiReview();
    void fetchPreviewStatus();
  }, [fetchAiReview, fetchPreviewStatus]);

  // Poll AI photo scan progress while active
  useEffect(() => {
    if (!mediaArtStatus?.ai_running) return undefined;
    let active = true;
    let inFlight = false;
    let timer = 0;
    const poll = () => {
      if (!active || inFlight || document.hidden) return;
      const fn = api.getMediaArtStatus;
      if (typeof fn !== "function") return;
      inFlight = true;
      Promise.resolve(fn(activeModelRef.current))
        .then((res) => {
          if (!active || !res) return;
          setMediaArtStatus(res);
          if (!res.ai_running) {
            active = false;
            window.clearInterval(timer);
            showNotice(res.ai_message || "AI photo scan finished");
            void fetchAiReview();
            onChanged?.();
          }
        })
        .catch(() => {
          // Keep polling silently
        })
        .finally(() => {
          inFlight = false;
        });
    };
    timer = window.setInterval(poll, 2000);
    const onVisibility = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [mediaArtStatus?.ai_running, showNotice, fetchAiReview, onChanged]);

  // Poll track preview backfill progress while active
  useEffect(() => {
    if (!previewStatus?.progress.running) return undefined;
    let active = true;
    let inFlight = false;
    let timer = 0;
    const poll = () => {
      if (!active || inFlight || document.hidden) return;
      const fn = api.getPreviewStatus;
      if (typeof fn !== "function") return;
      inFlight = true;
      Promise.resolve(fn())
        .then((res) => {
          if (!active || !res) return;
          setPreviewStatus(res);
          if (!res.progress.running) {
            active = false;
            window.clearInterval(timer);
            showNotice("Track preview scan finished");
            onChanged?.();
          }
        })
        .catch(() => {
          // Keep polling silently
        })
        .finally(() => {
          inFlight = false;
        });
    };
    timer = window.setInterval(poll, 3000);
    const onVisibility = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [previewStatus?.progress.running, showNotice, onChanged]);

  const itemById = useMemo(() => {
    const map = new Map<number, ReleaseSummary>();
    for (const it of items) {
      map.set(it.release_id, it);
    }
    return map;
  }, [items]);

  const flaggedCoverItems = useMemo(
    () => items.filter((i) => i.cover_audit?.status === "flagged"),
    [items],
  );

  const pendingPreviewReleases = useMemo<PreviewReleaseOverview[]>(() => {
    const list = previewStatus?.releases ?? [];
    return list.filter(
      (r) => r.status === "unmatched" || r.status === "partial" || r.status === "unchecked",
    );
  }, [previewStatus]);

  const pendingPreviewCount = useMemo(() => {
    if (!previewStatus) return 0;
    return (
      previewStatus.unmatched_releases +
      previewStatus.partial_releases +
      previewStatus.unchecked_releases
    );
  }, [previewStatus]);

  const aiItems = useMemo<MediaArtAIReviewItem[]>(() => aiReview?.items ?? [], [aiReview]);

  const aiById = useMemo(() => {
    const map = new Map<number, MediaArtAIReviewItem>();
    for (const r of aiItems) map.set(r.release_id, r);
    return map;
  }, [aiItems]);

  const previewById = useMemo(() => {
    const map = new Map<number, PreviewReleaseOverview>();
    for (const r of previewStatus?.releases ?? []) map.set(r.release_id, r);
    return map;
  }, [previewStatus]);

  const attentionRows = useMemo<UnifiedAttentionRow[]>(() => {
    const ids = new Set<number>();
    for (const it of flaggedCoverItems) ids.add(it.release_id);
    for (const r of pendingPreviewReleases) ids.add(r.release_id);
    for (const r of aiItems) {
      const needs =
        !r.hidden &&
        (r.category === "empty" ||
          r.category === "back_cover_only" ||
          (r.expected_sides > 0 && r.matched_sides < r.expected_sides));
      if (needs) ids.add(r.release_id);
    }

    const rows: UnifiedAttentionRow[] = [];
    for (const id of ids) {
      const item = itemById.get(id);
      const ai = aiById.get(id);
      const prev = previewById.get(id);
      const coverFlagged = Boolean(item && item.cover_audit?.status === "flagged");
      const previewIncomplete = Boolean(
        prev &&
          (prev.status === "unmatched" ||
            prev.status === "partial" ||
            prev.status === "unchecked"),
      );
      const aiNeedsAttention = Boolean(
        ai &&
          !ai.hidden &&
          (ai.category === "empty" ||
            ai.category === "back_cover_only" ||
            (ai.expected_sides > 0 && ai.matched_sides < ai.expected_sides)),
      );
      const defaultTab: PressingStudioTab = coverFlagged
        ? "sleeve"
        : aiNeedsAttention
          ? "discs"
          : "previews";

      rows.push({
        releaseId: id,
        title: item?.title ?? ai?.title ?? prev?.title ?? `Release #${id}`,
        artists: item?.artists ?? ai?.artists ?? prev?.artists ?? [],
        coverImage: item?.cover_image ?? item?.thumb ?? ai?.cover_image ?? null,
        coverFlagged,
        coverChip: item ? coverIssueChip(item) : null,
        aiNeedsAttention,
        aiChip: ai ? `AI ${ai.matched_sides}/${ai.expected_sides} · ${ai.model_short_label}` : null,
        aiHidden: Boolean(ai?.hidden),
        previewIncomplete,
        previewMatched: prev?.matched_tracks ?? 0,
        previewTotal: prev?.track_count ?? 0,
        previewChip: prev ? `Previews: ${prev.matched_tracks}/${prev.track_count}` : null,
        defaultTab,
      });
    }
    return rows;
  }, [flaggedCoverItems, pendingPreviewReleases, aiItems, itemById, aiById, previewById]);

  const queryNorm = searchQuery.trim().toLowerCase();

  const matchesQuery = useCallback(
    (title: string, artists: string[]) => {
      if (!queryNorm) return true;
      return (
        title.toLowerCase().includes(queryNorm) ||
        artists.some((a) => a.toLowerCase().includes(queryNorm))
      );
    },
    [queryNorm],
  );

  const filteredAttentionRows = useMemo(
    () => attentionRows.filter((r) => matchesQuery(r.title, r.artists)),
    [attentionRows, matchesQuery],
  );

  const filteredAiItems = useMemo(
    () =>
      aiItems.filter((r) => {
        if (aiReviewFilter !== "all" && r.category !== aiReviewFilter) return false;
        return matchesQuery(r.title, r.artists);
      }),
    [aiItems, aiReviewFilter, matchesQuery],
  );

  const filteredCoverItems = useMemo(
    () => flaggedCoverItems.filter((it) => matchesQuery(it.title, it.artists)),
    [flaggedCoverItems, matchesQuery],
  );

  const filteredPreviewReleases = useMemo(
    () => pendingPreviewReleases.filter((r) => matchesQuery(r.title, r.artists)),
    [pendingPreviewReleases, matchesQuery],
  );

  const attentionQueueIds = useMemo(
    () => filteredAttentionRows.map((r) => r.releaseId),
    [filteredAttentionRows],
  );
  const aiQueueIds = useMemo(
    () => filteredAiItems.map((it) => it.release_id),
    [filteredAiItems],
  );
  const coverQueueIds = useMemo(
    () => filteredCoverItems.map((it) => it.release_id),
    [filteredCoverItems],
  );
  const previewQueueIds = useMemo(
    () => filteredPreviewReleases.map((r) => r.release_id),
    [filteredPreviewReleases],
  );

  const visibleAttentionRows = useMemo(
    () => filteredAttentionRows.slice(0, visibleLimit),
    [filteredAttentionRows, visibleLimit],
  );
  const visibleAiItems = useMemo(
    () => filteredAiItems.slice(0, visibleLimit),
    [filteredAiItems, visibleLimit],
  );
  const visibleCoverItems = useMemo(
    () => filteredCoverItems.slice(0, visibleLimit),
    [filteredCoverItems, visibleLimit],
  );
  const visiblePreviewReleases = useMemo(
    () => filteredPreviewReleases.slice(0, visibleLimit),
    [filteredPreviewReleases, visibleLimit],
  );

  const modelById = useMemo(() => {
    const map = new Map<string, { id: string; label: string; short_label: string }>();
    for (const m of mediaArtStatus?.available_models ?? []) {
      map.set(m.id, m);
    }
    return map;
  }, [mediaArtStatus?.available_models]);

  const lightboxItem = useMemo(
    () => (lightboxState ? (aiById.get(lightboxState.releaseId) ?? null) : null),
    [aiById, lightboxState],
  );

  const handleStartAiScan = async (scope: "missing" | "all") => {
    setStartingAiScan(true);
    setError(null);
    try {
      const next = await api.startMediaArtAiAssist({
        scope,
        model: activeModel,
      });
      setMediaArtStatus(next);
      if (next.ai_running) {
        showNotice(`AI photo scan started (${next.ai_total})`);
      } else if (next.ai_message) {
        showNotice(next.ai_message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start AI photo scan");
    } finally {
      setStartingAiScan(false);
    }
  };

  const handleCancelAiScan = async () => {
    setError(null);
    try {
      const next = await api.cancelMediaArtAiAssist();
      setMediaArtStatus(next);
      void fetchMediaArtStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel AI photo scan");
    }
  };

  const handleScanPreviews = async () => {
    setStartingPreviewScan(true);
    setError(null);
    try {
      const next = await api.triggerPreviewBackfill(false);
      setPreviewStatus(next);
      if (next.progress.running) {
        showNotice(`Scanning ${next.progress.total} missing/partial releases…`);
      } else if (next.progress.total === 0) {
        showNotice("All non-manual releases are already matched");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start preview scan");
    } finally {
      setStartingPreviewScan(false);
    }
  };

  const handleRescanRelease = async (releaseId: number) => {
    if (rescanningReleaseId !== null) return;
    setRescanningReleaseId(releaseId);
    setError(null);
    try {
      const res = await api.aiScanReleaseMediaArt(releaseId, activeModel);
      const sideText = res.matched_sides === 1 ? "1 side" : `${res.matched_sides} sides`;
      const bcText = res.back_cover_found ? " + back cover" : "";
      showNotice(`Re-scanned: found ${sideText}${bcText}`);
      await fetchAiReview();
      void fetchMediaArtStatus();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to re-scan release");
    } finally {
      setRescanningReleaseId(null);
    }
  };

  const handleToggleHidden = async (item: MediaArtAIReviewItem) => {
    if (togglingHiddenReleaseId !== null) return;
    setTogglingHiddenReleaseId(item.release_id);
    setError(null);
    try {
      const nextHidden = !item.hidden;
      await api.setMediaArtHidden(item.release_id, nextHidden);
      showNotice(nextHidden ? "Switched to drawn art" : "Showing Discogs photos");
      await fetchAiReview();
      void fetchMediaArtStatus();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update photo display");
    } finally {
      setTogglingHiddenReleaseId(null);
    }
  };

  const llmConfigured = Boolean(mediaArtStatus?.llm_configured);
  const mediaArtEnabled = mediaArtStatus ? mediaArtStatus.enabled : true;
  const missingArtCount = mediaArtStatus?.missing_or_incomplete ?? 0;
  const activeModelShort = formatModelShort(activeModel, modelById);
  const activeModelLabel = modelById.get(activeModel)?.label || activeModelShort;
  const handleRefreshFromCoverAudit = useCallback(() => onChanged?.(), [onChanged]);
  const handleCloseCoverAudit = useCallback(() => setCoverAuditOpen(false), []);
  const totalReleasesCount = mediaArtStatus?.total_releases ?? items.length;

  const filterPills: Array<{ id: StudioQueueSection; label: string; count: number }> = [
    { id: "attention", label: "Needs Attention", count: attentionRows.length },
    { id: "photos", label: "AI Photos", count: aiReview?.total_ai_scanned ?? aiItems.length },
    { id: "covers", label: "Covers", count: flaggedCoverItems.length },
    { id: "previews", label: "Track Previews", count: pendingPreviewReleases.length },
  ];

  return (
    <section
      ref={panelRef}
      data-testid="media-ai-queue-panel"
      aria-label="Bulk Scans & Triage Queue"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
            Bulk Scans &amp; Triage Queue
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            Scan missing photos, covers, or track previews, then jump straight into any record&apos;s
            Release Studio.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {llmConfigured && (
            <span
              data-testid="media-queue-model-pill"
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.14] bg-surface/60 px-2 py-0.5 font-mono text-[10px] text-[#a39686]"
            >
              Model: {activeModelShort}
            </span>
          )}
          {notice && (
            <span
              role="status"
              aria-live="polite"
              className="inline-flex items-center gap-1 rounded-[2px] border border-[#85c299]/35 bg-[#85c299]/10 px-2 py-0.5 font-mono text-[10px] text-[#85c299]"
            >
              <Check className="h-3 w-3" />
              {notice}
            </span>
          )}
        </div>
      </div>

      {/* Compact Bulk Scan Bar */}
      <div
        data-testid="media-bulk-scan-bar"
        className="space-y-2.5 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-3"
      >
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          {/* Discogs Photos / AI */}
          {llmConfigured && mediaArtEnabled ? (
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
              <button
                type="button"
                disabled={
                  startingAiScan ||
                  Boolean(mediaArtStatus?.ai_running) ||
                  !discogsConfigured ||
                  missingArtCount === 0
                }
                onClick={() => void handleStartAiScan("missing")}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] bg-[#d6a054] px-2 py-1.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.04em] text-[#161310] transition hover:bg-[#e1ae64] disabled:cursor-not-allowed disabled:opacity-40 sm:px-2.5 sm:text-[10.5px] sm:tracking-[0.05em]"
              >
                {startingAiScan || mediaArtStatus?.ai_running ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3 shrink-0" />
                )}
                <span className="sm:hidden">AI Scan ({missingArtCount})</span>
                <span className="hidden sm:inline">AI Scan Missing Photos ({missingArtCount})</span>
              </button>
              <button
                type="button"
                title="Re-scan every release's Discogs gallery with Vision AI"
                disabled={
                  startingAiScan ||
                  Boolean(mediaArtStatus?.ai_running) ||
                  !discogsConfigured ||
                  (mediaArtStatus?.total_releases ?? 0) === 0
                }
                onClick={() => setConfirmRescanAllOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2 py-1.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-[#f2ece1]/85 transition hover:border-[#d6a054]/60 hover:text-[#e6c38d] disabled:cursor-not-allowed disabled:opacity-40 sm:px-2.5 sm:text-[10.5px] sm:tracking-[0.05em]"
              >
                <RefreshCw className="h-3 w-3 shrink-0" />
                <span className="sm:hidden">AI Re-scan Photos</span>
                <span className="hidden sm:inline">AI Re-scan All Photos</span>
              </button>
              {mediaArtStatus?.ai_running && (
                <button
                  type="button"
                  onClick={() => void handleCancelAiScan()}
                  className="col-span-2 inline-flex items-center justify-center gap-1 rounded-[2px] border border-[#d98276]/45 px-2.5 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.05em] text-[#d98276] transition hover:bg-[#d98276]/10 sm:col-span-1"
                >
                  Cancel
                </button>
              )}
            </div>
          ) : (
            <span className="font-mono text-[10.5px] text-[#a39686]">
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

          {/* Track Previews & Bulk Cover Audit */}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <button
              type="button"
              disabled={startingPreviewScan || Boolean(previewStatus?.progress.running)}
              onClick={() => void handleScanPreviews()}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-2 py-1.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-[#f2ece1]/90 transition hover:border-[#d6a054]/60 hover:text-[#e6c38d] disabled:cursor-not-allowed disabled:opacity-40 sm:px-2.5 sm:text-[10.5px] sm:tracking-[0.05em]"
            >
              <Music2 className="h-3 w-3 shrink-0 text-[#d6a054]" />
              <span className="sm:hidden">
                {previewStatus?.progress.running
                  ? "Scanning…"
                  : `Track Previews (${pendingPreviewCount})`}
              </span>
              <span className="hidden sm:inline">
                {previewStatus?.progress.running
                  ? "Scanning Track Previews…"
                  : `Scan Missing Track Previews (${pendingPreviewCount})`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setCoverAuditOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2 py-1.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054]/20 sm:px-2.5 sm:text-[10.5px] sm:tracking-[0.05em]"
            >
              Bulk Cover Audit
            </button>
          </div>
        </div>

        {/* Live progress bars */}
        {mediaArtStatus?.ai_running && (
          <div>
            <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10px] text-[#f2ece1]">
              <span className="truncate">
                AI Photos: {mediaArtStatus.ai_current_title || "Scanning releases…"}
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
      </div>

      {/* Filter pills + search */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="group"
          aria-label="Media and AI queue filter"
          className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:items-center"
        >
          {filterPills.map((pill) => {
            const active = section === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={active}
                onClick={() => setSection(pill.id)}
                className={`inline-flex items-center justify-between gap-1.5 whitespace-nowrap rounded-[2px] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] transition tabular-nums sm:justify-start ${
                  active
                    ? "bg-[#d6a054] font-semibold text-[#161310]"
                    : "border border-ink/[0.14] bg-[#15120f] text-[#a39686] hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
                }`}
              >
                <span>{pill.label}</span>
                <span
                  className={`rounded-[2px] px-1 py-px text-[9px] ${
                    active ? "bg-[#161310]/20 text-[#161310]" : "bg-ink/[0.08] text-[#e6c38d]"
                  }`}
                >
                  {pill.count}
                </span>
              </button>
            );
          })}
        </div>

        <label className="relative block w-full lg:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#796d5e]" />
          <input
            type="text"
            aria-label="Filter queue"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search title or artist…"
            className="w-full rounded-[2px] border border-ink/[0.16] bg-[#15120f] py-1.5 pl-8 pr-2.5 text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none"
          />
        </label>
      </div>

      {/* AI Photos sub-filter */}
      {section === "photos" && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
            {(
              [
                {
                  key: "found_art" as const,
                  label: "Found Art",
                  count: aiReview?.found_art_count ?? 0,
                },
                {
                  key: "back_cover_only" as const,
                  label: "Back Cover Only",
                  count: aiReview?.back_cover_only_count ?? 0,
                },
                {
                  key: "empty" as const,
                  label: "Empty",
                  count: aiReview?.empty_count ?? 0,
                },
                {
                  key: "all" as const,
                  label: "All",
                  count: aiReview?.total_ai_scanned ?? aiItems.length,
                },
              ] as const
            ).map((sub) => {
              const active = aiReviewFilter === sub.key;
              return (
                <button
                  key={sub.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setAiReviewFilter(sub.key)}
                  className={`rounded-[2px] border px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] transition tabular-nums ${
                    active
                      ? "border-[#d6a054]/60 bg-[#d6a054]/15 text-[#e6c38d]"
                      : "border-ink/[0.14] bg-[#15120f] text-[#a39686] hover:border-ink/30 hover:text-[#f2ece1]"
                  }`}
                >
                  {sub.label} ({sub.count})
                </button>
              );
            })}
          </div>
          {aiReview && aiReview.hidden_count > 0 && (
            <span className="font-mono text-[10px] text-[#a39686] tabular-nums">
              {aiReview.hidden_count} hidden
            </span>
          )}
        </div>
      )}

      {/* Unified Queue List */}
      <div className="rounded-[2px] border border-ink/[0.12] bg-[#15120f]/60 px-3 py-1 sm:px-4">
        {section === "attention" &&
          (filteredAttentionRows.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#a39686]">
              {queryNorm
                ? `No releases match "${searchQuery.trim()}".`
                : "All clear — no covers, AI photos, or track previews need attention."}
            </p>
          ) : (
            <div className="divide-y divide-ink/[0.08]">
              {visibleAttentionRows.map((row) => (
                  <div
                    key={row.releaseId}
                    data-testid={`media-queue-row-${row.releaseId}`}
                    data-release-card={row.releaseId}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <ReleaseCoverThumb
                        src={withCoverWidth(row.coverImage, 160)}
                        title={row.title}
                        className="h-10 w-10 shrink-0 overflow-hidden rounded-[2px] ring-1 ring-ink/10"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium text-[#f2ece1]">{row.title}</p>
                        <p className="truncate text-[11px] text-[#a39686]">
                          {row.artists.join(", ") || "Unknown artist"}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {row.coverChip && (
                            <span className="rounded-[2px] border border-[#d6a054]/40 bg-[#d6a054]/10 px-1.5 py-0.5 font-mono text-[9.5px] text-[#e6c38d]">
                              {row.coverChip}
                            </span>
                          )}
                          {row.aiChip && (
                            <span className="whitespace-nowrap rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#f2ece1]/80 tabular-nums">
                              {row.aiChip}
                            </span>
                          )}
                          {row.aiHidden && (
                            <span className="rounded-[2px] border border-[#d6a054]/35 bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#e6c38d]">
                              Drawn
                            </span>
                          )}
                          {row.previewChip && (
                            <span
                              className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${previewBadgeClass(row.previewMatched, row.previewTotal)}`}
                            >
                              {row.previewChip}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {onOpenRecordStudio && (
                      <button
                        type="button"
                        onClick={(e) =>
                          openStudioFromRow(
                            row.releaseId,
                            row.defaultTab,
                            attentionQueueIds,
                            e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054] hover:text-[#161310]"
                      >
                        Open in Studio →
                      </button>
                    )}
                  </div>
              ))}
              {filteredAttentionRows.length > visibleAttentionRows.length && (
                <div className="py-3 text-center">
                  <button
                    type="button"
                    data-testid="media-queue-show-more"
                    onClick={() => setVisibleLimit((n) => n + QUEUE_PAGE_SIZE)}
                    className="rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:text-[#f2ece1]"
                  >
                    Show more ({filteredAttentionRows.length - visibleAttentionRows.length} remaining)
                  </button>
                </div>
              )}
            </div>
          ))}

        {section === "photos" &&
          (loadingAiReview && !aiReview ? (
            <div className="flex items-center justify-center gap-2 py-10 font-mono text-xs text-[#a39686]">
              <Loader2 className="h-4 w-4 animate-spin text-[#d6a054]" />
              Loading AI photo results…
            </div>
          ) : filteredAiItems.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#a39686]">
              {queryNorm
                ? `No releases match "${searchQuery.trim()}".`
                : "No AI-scanned releases in this filter."}
            </p>
          ) : (
            <div className="divide-y divide-ink/[0.08]">
              {visibleAiItems.map((item) => {
                const complete =
                  item.expected_sides > 0 && item.matched_sides >= item.expected_sides;
                const rescanning = rescanningReleaseId === item.release_id;
                const toggling = togglingHiddenReleaseId === item.release_id;
                const shownPreviews = item.preview_urls.slice(0, 8);
                const extraCount = item.preview_urls.length - shownPreviews.length;
                const prevMeta = previewById.get(item.release_id);
                const collectionItem = itemById.get(item.release_id);
                const coverChip = collectionItem ? coverIssueChip(collectionItem) : null;

                return (
                  <div
                    key={item.release_id}
                    data-testid={`ai-review-item-${item.release_id}`}
                    data-release-card={item.release_id}
                    className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <ReleaseCoverThumb
                        src={withCoverWidth(item.cover_image, 160)}
                        title={item.title}
                        className="h-10 w-10 shrink-0 overflow-hidden rounded-[2px] ring-1 ring-ink/10"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium text-[#f2ece1]">{item.title}</p>
                        <p className="truncate text-[11px] text-[#a39686]">
                          {item.artists.join(", ") || "Unknown artist"}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span
                            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${
                              complete
                                ? "border-[#85c299]/35 bg-[#85c299]/10 text-[#85c299]"
                                : "border-[#d6a054]/40 bg-[#d6a054]/10 text-[#e6c38d]"
                            }`}
                          >
                            AI {item.matched_sides}/{item.expected_sides} · {item.model_short_label}
                          </span>
                          {coverChip && (
                            <span className="rounded-[2px] border border-[#d6a054]/40 bg-[#d6a054]/10 px-1.5 py-0.5 font-mono text-[9.5px] text-[#e6c38d]">
                              {coverChip}
                            </span>
                          )}
                          {prevMeta && (
                            <span
                              className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${previewBadgeClass(prevMeta.matched_tracks, prevMeta.track_count)}`}
                            >
                              Previews: {prevMeta.matched_tracks}/{prevMeta.track_count}
                            </span>
                          )}
                          {item.back_cover_found &&
                            (item.back_cover_url ? (
                              <button
                                type="button"
                                aria-label={`Preview ${item.title} back cover`}
                                title="Click to enlarge back cover"
                                onClick={() =>
                                  setLightboxState({
                                    releaseId: item.release_id,
                                    index: item.preview_urls.length,
                                  })
                                }
                                className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#f2ece1]/80 transition hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
                              >
                                Back
                              </button>
                            ) : (
                              <span className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#f2ece1]/80">
                                Back
                              </span>
                            ))}
                          {item.hidden && (
                            <span className="rounded-[2px] border border-[#d6a054]/35 bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#e6c38d]">
                              Drawn (Hidden)
                            </span>
                          )}
                        </div>

                        {shownPreviews.length > 0 && (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {shownPreviews.map((url, idx) => (
                              <button
                                key={url}
                                type="button"
                                aria-label={`Preview ${item.title} side ${idx + 1}`}
                                title="Click to enlarge"
                                onClick={() =>
                                  setLightboxState({
                                    releaseId: item.release_id,
                                    index: idx,
                                  })
                                }
                                className={`h-11 w-11 shrink-0 overflow-hidden rounded-full border border-ink/20 bg-[#0e0b08] transition hover:scale-105 hover:border-[#d6a054] focus:outline-none focus:ring-1 focus:ring-[#d6a054] ${
                                  item.hidden ? "opacity-60" : ""
                                }`}
                              >
                                <img
                                  src={withMediaArtWidth(url, 256) ?? url}
                                  alt={`${item.title} cropped side ${idx + 1}`}
                                  loading="lazy"
                                  decoding="async"
                                  className="h-full w-full object-cover"
                                />
                              </button>
                            ))}
                            {extraCount > 0 && (
                              <button
                                type="button"
                                aria-label={`Preview remaining sides for ${item.title}`}
                                onClick={() =>
                                  setLightboxState({
                                    releaseId: item.release_id,
                                    index: 8,
                                  })
                                }
                                className="inline-flex h-11 min-w-11 items-center justify-center rounded-full border border-ink/[0.16] bg-[#1d1915] px-2 font-mono text-[10px] text-[#a39686] tabular-nums transition hover:border-[#d6a054] hover:text-[#e6c38d]"
                              >
                                +{extraCount}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
                      <a
                        href={`https://www.discogs.com/release/${item.release_id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open Discogs release page in a new tab"
                        className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-[#f2ece1]/85 transition hover:border-[#d6a054]/50 hover:text-[#e6c38d]"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Discogs
                      </a>
                      <button
                        type="button"
                        disabled={rescanning || !discogsConfigured || !llmConfigured}
                        onClick={() => void handleRescanRelease(item.release_id)}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-[#f2ece1]/85 transition hover:border-[#d6a054]/50 hover:text-[#e6c38d] disabled:opacity-40"
                      >
                        {rescanning ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        Re-scan
                      </button>
                      {(item.matched_sides > 0 || item.hidden) && (
                        <button
                          type="button"
                          disabled={toggling}
                          onClick={() => void handleToggleHidden(item)}
                          className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-[#f2ece1]/85 transition hover:border-[#d6a054]/50 hover:text-[#e6c38d] disabled:opacity-40"
                        >
                          {item.hidden ? (
                            <Eye className="h-3 w-3" />
                          ) : (
                            <EyeOff className="h-3 w-3" />
                          )}
                          {item.hidden ? "Show Photos" : "Use Drawn"}
                        </button>
                      )}
                      {onOpenRecordStudio && (
                        <button
                          type="button"
                          onClick={(e) =>
                            openStudioFromRow(
                              item.release_id,
                              "discs",
                              aiQueueIds,
                              e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054] hover:text-[#161310]"
                        >
                          Open in Studio →
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {filteredAiItems.length > visibleAiItems.length && (
                <div className="py-3 text-center">
                  <button
                    type="button"
                    data-testid="media-queue-show-more"
                    onClick={() => setVisibleLimit((n) => n + QUEUE_PAGE_SIZE)}
                    className="rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:text-[#f2ece1]"
                  >
                    Show more ({filteredAiItems.length - visibleAiItems.length} remaining)
                  </button>
                </div>
              )}
            </div>
          ))}

        {section === "covers" &&
          (filteredCoverItems.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#a39686]">
              {queryNorm
                ? `No releases match "${searchQuery.trim()}".`
                : "No flagged covers detected across your collection."}
            </p>
          ) : (
            <div className="divide-y divide-ink/[0.08]">
              {visibleCoverItems.map((item) => {
                const chip = coverIssueChip(item);
                const aiMeta = aiById.get(item.release_id);
                const prevMeta = previewById.get(item.release_id);
                return (
                  <div
                    key={item.release_id}
                    data-testid={`media-cover-row-${item.release_id}`}
                    data-release-card={item.release_id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <ReleaseCoverThumb
                        src={withCoverWidth(item.cover_image || item.thumb, 160)}
                        title={item.title}
                        className="h-10 w-10 shrink-0 overflow-hidden rounded-[2px] ring-1 ring-ink/10"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium text-[#f2ece1]">{item.title}</p>
                        <p className="truncate text-[11px] text-[#a39686]">
                          {item.artists.join(", ") || "Unknown artist"}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {chip && (
                            <span className="rounded-[2px] border border-[#d6a054]/40 bg-[#d6a054]/10 px-1.5 py-0.5 font-mono text-[9.5px] text-[#e6c38d]">
                              {chip}
                            </span>
                          )}
                          {item.cover_audit?.likely_vinyl_exclusive && (
                            <span className="rounded-[2px] border border-[#89b4c4]/35 bg-[#89b4c4]/10 px-1.5 py-0.5 font-mono text-[9.5px] text-[#89b4c4]">
                              Vinyl-exclusive
                            </span>
                          )}
                          {aiMeta && (
                            <span className="whitespace-nowrap rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#a39686] tabular-nums">
                              AI {aiMeta.matched_sides}/{aiMeta.expected_sides} ·{" "}
                              {aiMeta.model_short_label}
                            </span>
                          )}
                          {prevMeta && (
                            <span
                              className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${previewBadgeClass(prevMeta.matched_tracks, prevMeta.track_count)}`}
                            >
                              Previews: {prevMeta.matched_tracks}/{prevMeta.track_count}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {onOpenRecordStudio && (
                      <button
                        type="button"
                        onClick={(e) =>
                          openStudioFromRow(
                            item.release_id,
                            "sleeve",
                            coverQueueIds,
                            e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054] hover:text-[#161310]"
                      >
                        Open in Studio →
                      </button>
                    )}
                  </div>
                );
              })}
              {filteredCoverItems.length > visibleCoverItems.length && (
                <div className="py-3 text-center">
                  <button
                    type="button"
                    data-testid="media-queue-show-more"
                    onClick={() => setVisibleLimit((n) => n + QUEUE_PAGE_SIZE)}
                    className="rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:text-[#f2ece1]"
                  >
                    Show more ({filteredCoverItems.length - visibleCoverItems.length} remaining)
                  </button>
                </div>
              )}
            </div>
          ))}

        {section === "previews" &&
          (filteredPreviewReleases.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#a39686]">
              {queryNorm
                ? `No releases match "${searchQuery.trim()}".`
                : "All track previews are matched (or no scan results loaded yet)."}
            </p>
          ) : (
            <div className="divide-y divide-ink/[0.08]">
              {visiblePreviewReleases.map((rel) => {
                const item = itemById.get(rel.release_id);
                const coverChip = item ? coverIssueChip(item) : null;
                const aiMeta = aiById.get(rel.release_id);
                return (
                  <div
                    key={rel.release_id}
                    data-testid={`media-preview-row-${rel.release_id}`}
                    data-release-card={rel.release_id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <ReleaseCoverThumb
                        src={withCoverWidth(item?.cover_image ?? item?.thumb ?? null, 160)}
                        title={rel.title}
                        className="h-10 w-10 shrink-0 overflow-hidden rounded-[2px] ring-1 ring-ink/10"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium text-[#f2ece1]">{rel.title}</p>
                        <p className="truncate text-[11px] text-[#a39686]">
                          {rel.artists.join(", ") || "Unknown artist"}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          <span
                            className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${
                              rel.status === "unmatched"
                                ? "border-[#d98276]/40 bg-[#d98276]/10 text-[#f0b4ab]"
                                : rel.status === "partial"
                                  ? "border-[#d6a054]/40 bg-[#d6a054]/10 text-[#e6c38d]"
                                  : "border-ink/[0.14] bg-[#1d1915] text-[#a39686]"
                            }`}
                          >
                            Previews: {rel.matched_tracks}/{rel.track_count}
                          </span>
                          {coverChip && (
                            <span className="rounded-[2px] border border-[#d6a054]/40 bg-[#d6a054]/10 px-1.5 py-0.5 font-mono text-[9.5px] text-[#e6c38d]">
                              {coverChip}
                            </span>
                          )}
                          {aiMeta && (
                            <span className="whitespace-nowrap rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#a39686] tabular-nums">
                              AI {aiMeta.matched_sides}/{aiMeta.expected_sides} ·{" "}
                              {aiMeta.model_short_label}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {onOpenRecordStudio && (
                      <button
                        type="button"
                        onClick={(e) =>
                          openStudioFromRow(
                            rel.release_id,
                            "previews",
                            previewQueueIds,
                            e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054] hover:text-[#161310]"
                      >
                        Open in Studio →
                      </button>
                    )}
                  </div>
                );
              })}
              {filteredPreviewReleases.length > visiblePreviewReleases.length && (
                <div className="py-3 text-center">
                  <button
                    type="button"
                    data-testid="media-queue-show-more"
                    onClick={() => setVisibleLimit((n) => n + QUEUE_PAGE_SIZE)}
                    className="rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:text-[#f2ece1]"
                  >
                    Show more ({filteredPreviewReleases.length - visiblePreviewReleases.length} remaining)
                  </button>
                </div>
              )}
            </div>
          ))}
      </div>

      <CoverAuditModal
        open={coverAuditOpen}
        items={items}
        onRefresh={handleRefreshFromCoverAudit}
        onClose={handleCloseCoverAudit}
      />
      <ConfirmDialog
        open={confirmRescanAllOpen}
        title="AI Re-scan All Photos?"
        description={`This will re-run Vision AI (${activeModelLabel}) across all ${totalReleasesCount} release${totalReleasesCount === 1 ? "" : "s"} in your collection, replacing previously scanned Discogs gallery picks.`}
        confirmLabel="Re-scan All"
        danger
        busy={startingAiScan}
        onConfirm={async () => {
          await handleStartAiScan("all");
          setConfirmRescanAllOpen(false);
        }}
        onCancel={() => {
          if (!startingAiScan) setConfirmRescanAllOpen(false);
        }}
      />
      {lightboxState && lightboxItem && (
        <MediaArtReviewLightbox
          item={lightboxItem}
          initialIndex={lightboxState.index}
          onClose={() => setLightboxState(null)}
          onOpenRelease={
            onOpenRecordStudio
              ? (releaseId) => {
                  const rowEl =
                    panelRef.current?.querySelector<HTMLElement>(
                      `[data-release-card="${releaseId}"]`,
                    ) ?? null;
                  setLightboxState(null);
                  openStudioFromRow(releaseId, "discs", aiQueueIds, rowEl);
                }
              : undefined
          }
          onRescan={(releaseId) => void handleRescanRelease(releaseId)}
          rescanning={rescanningReleaseId === lightboxItem.release_id}
          canRescan={Boolean(discogsConfigured && llmConfigured)}
          onToggleHidden={(it) => void handleToggleHidden(it)}
          togglingHidden={togglingHiddenReleaseId === lightboxItem.release_id}
        />
      )}
    </section>
  );
}
