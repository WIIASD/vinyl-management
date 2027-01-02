import {
  Ban,
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  RotateCcw,
  Search,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  notifyTriageDismissalsChanged,
  TRIAGE_DISMISSALS_CHANGED_EVENT,
} from "../lib/api";
import { withCoverWidth, withMediaArtWidth } from "../lib/coverUrl";
import { useReleaseCoverOrigin } from "../lib/transitionOrigin";
import type {
  MediaAiTarget,
  MediaArtAIReviewItem,
  MediaArtAIReviewResponse,
  MediaArtStatusResponse,
  MediaTriageDismissScope,
  PreviewReleaseOverview,
  PreviewStatusResponse,
  ReleaseSummary,
  ReleaseTransitionOrigin,
} from "../types";
import { BulkAiScanWorkbench } from "./BulkAiScanWorkbench";
import { CoverAuditModal } from "./CoverAuditModal";
import { MediaArtReviewLightbox } from "./MediaArtReviewLightbox";
import type { PressingStudioTab, StudioQueueSection } from "./PressingStudioDrawer";
import { ReleaseCoverThumb } from "./ReleaseCoverTrigger";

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

type AiReviewSubFilter =
  | "found_art"
  | "has_gatefold"
  | "has_inner"
  | "back_cover_only"
  | "empty"
  | "all";

type AttentionSubFilter =
  | "all"
  | "partial_labels"
  | "no_labels"
  | "previews"
  | "covers"
  | "dismissed";
type AiAttentionIssueKind = "empty" | "no_labels" | "partial";
type AttentionPillTone = "rose" | "amber";

const TRIAGE_SCOPE_ORDER: readonly MediaTriageDismissScope[] = ["media", "cover", "previews"];

export function triageScopeLabel(scope: MediaTriageDismissScope): string {
  switch (scope) {
    case "media":
      return "No Discogs Photos";
    case "cover":
      return "Skip Cover";
    case "previews":
      return "Skip Previews";
  }
}

function normalizeTriageScopes(
  scopes: readonly MediaTriageDismissScope[] | undefined,
): MediaTriageDismissScope[] {
  if (!scopes || scopes.length === 0) return [];
  const set = new Set(scopes);
  return TRIAGE_SCOPE_ORDER.filter((s) => set.has(s));
}

function dismissActionLabel(scopes: readonly MediaTriageDismissScope[]): string {
  if (scopes.length === 1) return triageScopeLabel(scopes[0]);
  return "Dismiss";
}

function dismissActionTooltip(scopes: readonly MediaTriageDismissScope[]): string {
  const labels = normalizeTriageScopes(scopes).map(triageScopeLabel).join(", ");
  return `Mark as lacking metadata (${labels}) — removes from triage & bulk scans without hiding existing art`;
}

interface AttentionIssuePill {
  label: string;
  tone: AttentionPillTone;
  title?: string;
}

interface UnifiedAttentionRow {
  releaseId: number;
  title: string;
  artists: string[];
  coverImage: string | null;
  coverFlagged: boolean;
  coverPill: AttentionIssuePill | null;
  aiNeedsAttention: boolean;
  aiIssueKind: AiAttentionIssueKind | null;
  aiPill: AttentionIssuePill | null;
  aiItem: MediaArtAIReviewItem | null;
  previewIncomplete: boolean;
  previewPill: AttentionIssuePill | null;
  activeScopes: MediaTriageDismissScope[];
  defaultTab: PressingStudioTab;
}

interface DismissedAttentionRow {
  releaseId: number;
  title: string;
  artists: string[];
  coverImage: string | null;
  dismissedScopes: MediaTriageDismissScope[];
}

const ATTENTION_PILL_CLASSES: Record<AttentionPillTone, string> = {
  rose: "border-[#d98276]/40 bg-[#d98276]/10 text-[#f0b4ab]",
  amber: "border-[#d6a054]/45 bg-[#d6a054]/10 text-[#e6c38d]",
};

function isAiMediaScanned(ai: MediaArtAIReviewItem): boolean {
  return (
    !ai.scanned_targets ||
    ai.scanned_targets.length === 0 ||
    ai.scanned_targets.includes("media")
  );
}

function classifyAiAttention(ai: MediaArtAIReviewItem | undefined): AiAttentionIssueKind | null {
  if (!ai || ai.hidden || !isAiMediaScanned(ai)) return null;
  const needs =
    ai.category === "empty" ||
    ai.category === "back_cover_only" ||
    (ai.expected_sides > 0 && ai.matched_sides < ai.expected_sides);
  if (!needs) return null;
  if (ai.category === "empty") return "empty";
  if (ai.matched_sides === 0) return "no_labels";
  return "partial";
}

function coverAttentionPill(item: ReleaseSummary): AttentionIssuePill | null {
  const audit = item.cover_audit;
  if (!audit || audit.status !== "flagged") return null;
  if (audit.issues.includes("no_cover")) {
    return { label: "Missing front cover", tone: "rose" };
  }
  if (audit.issues.includes("non_square")) {
    return {
      label:
        audit.discogs_width && audit.discogs_height
          ? `Non-square cover (${audit.discogs_width}×${audit.discogs_height})`
          : "Non-square cover",
      tone: "amber",
    };
  }
  if (audit.issues.includes("low_res")) {
    return {
      label: audit.discogs_width ? `Low-res cover (${audit.discogs_width}px)` : "Low-res cover",
      tone: "amber",
    };
  }
  return { label: "Flagged front cover", tone: "amber" };
}

function aiAttentionPill(
  ai: MediaArtAIReviewItem,
  kind: AiAttentionIssueKind,
): AttentionIssuePill {
  if (kind === "empty") {
    return {
      label: "No Discogs photos found",
      tone: "rose",
      title: `Scanned with ${ai.model_short_label} (0/${ai.expected_sides} sides)`,
    };
  }
  if (kind === "no_labels") {
    return {
      label: "No disc labels found (sleeve only)",
      tone: "amber",
      title: `Scanned with ${ai.model_short_label} (0/${ai.expected_sides} sides)`,
    };
  }
  const expected = ai.expected_sides;
  const missing = Math.max(0, expected - ai.matched_sides);
  return {
    label: `Missing ${missing} of ${expected} label photo${expected === 1 ? "" : "s"}`,
    tone: "amber",
    title: `${ai.matched_sides}/${expected} matched · ${ai.model_short_label}`,
  };
}

function previewAttentionPill(prev: PreviewReleaseOverview): AttentionIssuePill {
  if (prev.status === "unchecked") {
    return { label: "Track previews not scanned", tone: "amber" };
  }
  if (prev.track_count > 0 && prev.matched_tracks === 0) {
    return { label: `No track previews (0/${prev.track_count})`, tone: "rose" };
  }
  if (prev.track_count > 0 && prev.matched_tracks < prev.track_count) {
    const missing = prev.track_count - prev.matched_tracks;
    return {
      label: `Missing ${missing} of ${prev.track_count} previews (${prev.matched_tracks}/${prev.track_count})`,
      tone: "amber",
    };
  }
  return { label: "No track previews", tone: "rose" };
}

function attentionCtaLabel(tab: PressingStudioTab): string {
  if (tab === "sleeve") return "Fix Cover →";
  if (tab === "ai") return "Review Labels →";
  return "Fix Previews →";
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
  const [attentionFilter, setAttentionFilter] = useState<AttentionSubFilter>("all");
  const [aiReviewFilter, setAiReviewFilter] = useState<AiReviewSubFilter>("found_art");
  const [visibleLimit, setVisibleLimit] = useState(QUEUE_PAGE_SIZE);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const [mediaArtStatus, setMediaArtStatus] = useState<MediaArtStatusResponse | null>(null);
  const [triageDismissals, setTriageDismissals] = useState<
    Record<string, MediaTriageDismissScope[]>
  >({});
  const [aiReview, setAiReview] = useState<MediaArtAIReviewResponse | null>(null);
  const [loadingAiReview, setLoadingAiReview] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<PreviewStatusResponse | null>(null);

  const [startingAiScan, setStartingAiScan] = useState(false);
  const [startingPreviewScan, setStartingPreviewScan] = useState(false);
  const [togglingHiddenReleaseId, setTogglingHiddenReleaseId] = useState<number | null>(null);
  const [dismissingReleaseId, setDismissingReleaseId] = useState<number | null>(null);
  const [coverAuditOpen, setCoverAuditOpen] = useState(false);
  const [lightboxState, setLightboxState] = useState<{ releaseId: number; index: number } | null>(
    null,
  );
  const [previewRefreshSeq, setPreviewRefreshSeq] = useState(0);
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
  }, [section, attentionFilter, aiReviewFilter, searchQuery]);

  const fetchMediaArtStatus = useCallback(async () => {
    const fn = api.getMediaArtStatus;
    if (typeof fn !== "function") return;
    try {
      const res = await fn(defaultAiModel || undefined);
      if (res) {
        setMediaArtStatus(res);
        if (res.triage_dismissals !== undefined) {
          setTriageDismissals(res.triage_dismissals);
        }
      }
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

  // Stay in sync immediately when triage dismissals change inside Release Studio overlay
  useEffect(() => {
    const onDismissalsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<Record<string, MediaTriageDismissScope[]>>).detail;
      if (!detail || typeof detail !== "object") return;
      setTriageDismissals(detail);
      setMediaArtStatus((cur) => (cur ? { ...cur, triage_dismissals: detail } : cur));
      setPreviewRefreshSeq((n) => n + 1);
    };
    window.addEventListener(TRIAGE_DISMISSALS_CHANGED_EVENT, onDismissalsChanged);
    return () => {
      window.removeEventListener(TRIAGE_DISMISSALS_CHANGED_EVENT, onDismissalsChanged);
    };
  }, []);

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
          if (res.triage_dismissals !== undefined) {
            setTriageDismissals(res.triage_dismissals);
          }
          if (!res.ai_running) {
            active = false;
            window.clearInterval(timer);
            showNotice(res.ai_message || "AI photo scan finished");
            void fetchAiReview();
            setPreviewRefreshSeq((n) => n + 1);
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

  const dismissedScopesFor = useCallback(
    (releaseId: number): MediaTriageDismissScope[] =>
      normalizeTriageScopes(triageDismissals[String(releaseId)]),
    [triageDismissals],
  );

  const flaggedCoverItems = useMemo(
    () =>
      items.filter(
        (i) =>
          i.cover_audit?.status === "flagged" &&
          !dismissedScopesFor(i.release_id).includes("cover"),
      ),
    [items, dismissedScopesFor],
  );

  const pendingPreviewReleases = useMemo<PreviewReleaseOverview[]>(() => {
    const list = previewStatus?.releases ?? [];
    return list.filter(
      (r) =>
        (r.status === "unmatched" || r.status === "partial" || r.status === "unchecked") &&
        !dismissedScopesFor(r.release_id).includes("previews"),
    );
  }, [previewStatus, dismissedScopesFor]);

  const pendingPreviewCount = useMemo(() => {
    if (!previewStatus) return 0;
    if ((previewStatus.releases?.length ?? 0) > 0) {
      return pendingPreviewReleases.length;
    }
    return (
      previewStatus.unmatched_releases +
      previewStatus.partial_releases +
      previewStatus.unchecked_releases
    );
  }, [previewStatus, pendingPreviewReleases]);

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
      if (!dismissedScopesFor(r.release_id).includes("media") && classifyAiAttention(r) !== null) {
        ids.add(r.release_id);
      }
    }

    const rows: UnifiedAttentionRow[] = [];
    for (const id of ids) {
      const dismissed = dismissedScopesFor(id);
      const item = itemById.get(id);
      const ai = aiById.get(id);
      const prev = previewById.get(id);
      const coverFlagged =
        Boolean(item && item.cover_audit?.status === "flagged") && !dismissed.includes("cover");
      const previewIncomplete =
        Boolean(
          prev &&
            (prev.status === "unmatched" ||
              prev.status === "partial" ||
              prev.status === "unchecked"),
        ) && !dismissed.includes("previews");
      const aiIssueKind = dismissed.includes("media") ? null : classifyAiAttention(ai);
      const aiNeedsAttention = aiIssueKind !== null;
      if (!coverFlagged && !aiNeedsAttention && !previewIncomplete) continue;

      const activeScopes: MediaTriageDismissScope[] = [];
      if (aiNeedsAttention) activeScopes.push("media");
      if (coverFlagged) activeScopes.push("cover");
      if (previewIncomplete) activeScopes.push("previews");

      const defaultTab: PressingStudioTab = coverFlagged
        ? "sleeve"
        : aiNeedsAttention
          ? "ai"
          : "previews";

      rows.push({
        releaseId: id,
        title: item?.title ?? ai?.title ?? prev?.title ?? `Release #${id}`,
        artists: item?.artists ?? ai?.artists ?? prev?.artists ?? [],
        coverImage: item?.cover_image ?? item?.thumb ?? ai?.cover_image ?? null,
        coverFlagged,
        coverPill: coverFlagged && item ? coverAttentionPill(item) : null,
        aiNeedsAttention,
        aiIssueKind,
        aiPill: aiNeedsAttention && ai && aiIssueKind ? aiAttentionPill(ai, aiIssueKind) : null,
        aiItem: ai ?? null,
        previewIncomplete,
        previewPill: previewIncomplete && prev ? previewAttentionPill(prev) : null,
        activeScopes,
        defaultTab,
      });
    }
    return rows;
  }, [
    flaggedCoverItems,
    pendingPreviewReleases,
    aiItems,
    itemById,
    aiById,
    previewById,
    dismissedScopesFor,
  ]);

  const dismissedRows = useMemo<DismissedAttentionRow[]>(() => {
    const orderedIds: number[] = [];
    const seen = new Set<number>();
    for (const it of items) {
      if (dismissedScopesFor(it.release_id).length > 0 && !seen.has(it.release_id)) {
        seen.add(it.release_id);
        orderedIds.push(it.release_id);
      }
    }
    for (const rawId of Object.keys(triageDismissals)) {
      const id = Number(rawId);
      if (!Number.isFinite(id) || seen.has(id)) continue;
      if (dismissedScopesFor(id).length > 0) {
        seen.add(id);
        orderedIds.push(id);
      }
    }
    return orderedIds.map((id) => {
      const item = itemById.get(id);
      const ai = aiById.get(id);
      const prev = previewById.get(id);
      return {
        releaseId: id,
        title: item?.title ?? ai?.title ?? prev?.title ?? `Release #${id}`,
        artists: item?.artists ?? ai?.artists ?? prev?.artists ?? [],
        coverImage: item?.cover_image ?? item?.thumb ?? ai?.cover_image ?? null,
        dismissedScopes: dismissedScopesFor(id),
      };
    });
  }, [items, triageDismissals, itemById, aiById, previewById, dismissedScopesFor]);

  const attentionCounts = useMemo(() => {
    let partialLabels = 0;
    let noLabels = 0;
    let previews = 0;
    let covers = 0;
    for (const r of attentionRows) {
      if (r.aiIssueKind === "partial") partialLabels += 1;
      if (r.aiIssueKind === "empty" || r.aiIssueKind === "no_labels") noLabels += 1;
      if (r.previewIncomplete) previews += 1;
      if (r.coverFlagged) covers += 1;
    }
    return { partialLabels, noLabels, previews, covers };
  }, [attentionRows]);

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
    () =>
      attentionRows.filter((r) => {
        if (attentionFilter === "partial_labels" && r.aiIssueKind !== "partial") return false;
        if (
          attentionFilter === "no_labels" &&
          r.aiIssueKind !== "empty" &&
          r.aiIssueKind !== "no_labels"
        ) {
          return false;
        }
        if (attentionFilter === "previews" && !r.previewIncomplete) return false;
        if (attentionFilter === "covers" && !r.coverFlagged) return false;
        return matchesQuery(r.title, r.artists);
      }),
    [attentionRows, attentionFilter, matchesQuery],
  );

  const filteredDismissedRows = useMemo(
    () => dismissedRows.filter((r) => matchesQuery(r.title, r.artists)),
    [dismissedRows, matchesQuery],
  );

  const filteredAiItems = useMemo(
    () =>
      aiItems.filter((r) => {
        if (aiReviewFilter === "has_gatefold" && !r.gatefold_found) return false;
        if (aiReviewFilter === "has_inner" && (r.inner_sleeves_found ?? 0) <= 0) return false;
        if (
          aiReviewFilter !== "all" &&
          aiReviewFilter !== "has_gatefold" &&
          aiReviewFilter !== "has_inner" &&
          r.category !== aiReviewFilter
        ) {
          return false;
        }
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
  const visibleDismissedRows = useMemo(
    () => filteredDismissedRows.slice(0, visibleLimit),
    [filteredDismissedRows, visibleLimit],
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

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const toggleSelected = (releaseId: number) => {
    setSelectedIds((cur) =>
      cur.includes(releaseId) ? cur.filter((id) => id !== releaseId) : [...cur, releaseId],
    );
  };

  const handleStartBulkScan = async (payload: {
    targets: MediaAiTarget[];
    scope: "missing" | "all";
    model: string;
    preserve_manual: boolean;
    only_gatefold_tagged: boolean;
    release_ids?: number[];
  }) => {
    setStartingAiScan(true);
    setError(null);
    try {
      const next = await api.startMediaArtAiAssist(payload);
      setMediaArtStatus(next);
      if (next.ai_running) {
        showNotice(`AI scan started (${next.ai_total})`);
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
      setPreviewRefreshSeq((n) => n + 1);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update photo display");
    } finally {
      setTogglingHiddenReleaseId(null);
    }
  };

  const handleSetTriageDismissed = async (
    releaseId: number,
    dismissed: boolean,
    scopes: MediaTriageDismissScope[],
  ) => {
    const normalizedScopes = normalizeTriageScopes(scopes);
    if (dismissingReleaseId !== null || normalizedScopes.length === 0) return;
    setDismissingReleaseId(releaseId);
    setError(null);
    try {
      const res = await api.setMediaTriageDismissed(releaseId, {
        dismissed,
        scopes: normalizedScopes,
      });
      const nextMap: Record<string, MediaTriageDismissScope[]> = res?.triage_dismissals
        ? res.triage_dismissals
        : (() => {
            const key = String(releaseId);
            const nextSet = new Set(triageDismissals[key] ?? []);
            for (const s of normalizedScopes) {
              if (dismissed) nextSet.add(s);
              else nextSet.delete(s);
            }
            const nextList = normalizeTriageScopes(Array.from(nextSet));
            const copy = { ...triageDismissals };
            if (nextList.length > 0) copy[key] = nextList;
            else delete copy[key];
            return copy;
          })();
      setTriageDismissals(nextMap);
      setMediaArtStatus((cur) => (cur ? { ...cur, triage_dismissals: nextMap } : cur));
      notifyTriageDismissalsChanged(nextMap);
      showNotice(
        dismissed
          ? normalizedScopes.length === 1
            ? `Dismissed (${triageScopeLabel(normalizedScopes[0])})`
            : "Dismissed from triage queue"
          : "Restored to triage queue",
      );
      setPreviewRefreshSeq((n) => n + 1);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update triage dismissal");
    } finally {
      setDismissingReleaseId(null);
    }
  };

  const llmConfigured = Boolean(mediaArtStatus?.llm_configured);
  const activeModelShort = formatModelShort(activeModel, modelById);
  const handleRefreshFromCoverAudit = useCallback(() => onChanged?.(), [onChanged]);
  const handleCloseCoverAudit = useCallback(() => setCoverAuditOpen(false), []);

  const gatefoldCount =
    aiReview?.gatefold_count ?? aiItems.filter((it) => Boolean(it.gatefold_found)).length;
  const innerCount =
    aiReview?.inner_sleeves_count ??
    aiItems.filter((it) => (it.inner_sleeves_found ?? 0) > 0).length;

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
            Bulk AI Scan &amp; Triage Queue
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            Choose exact media types to scan across your library (or check specific rows below),
            then review or fine-tune in Release Studio.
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

      <BulkAiScanWorkbench
        mediaArtStatus={mediaArtStatus}
        previewStatus={previewStatus}
        discogsConfigured={discogsConfigured}
        defaultAiModel={defaultAiModel}
        selectedReleaseIds={selectedIds}
        onClearSelectedReleases={() => setSelectedIds([])}
        onStartScan={handleStartBulkScan}
        onCancelScan={handleCancelAiScan}
        startingAiScan={startingAiScan}
        startingPreviewScan={startingPreviewScan}
        pendingPreviewCount={pendingPreviewCount}
        onScanPreviews={handleScanPreviews}
        onOpenCoverAudit={() => setCoverAuditOpen(true)}
        onOpenIntegrations={onOpenIntegrations}
        refreshSeq={previewRefreshSeq}
        error={error}
      />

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

      {/* Needs Attention reason sub-filter */}
      {section === "attention" && (
        <div className="space-y-1.5">
          <div
            role="group"
            aria-label="Needs Attention reason filter"
            className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center"
          >
            {(
              [
                { key: "all" as const, label: "All", count: attentionRows.length },
                {
                  key: "partial_labels" as const,
                  label: "Partial Labels",
                  count: attentionCounts.partialLabels,
                },
                {
                  key: "no_labels" as const,
                  label: "No Labels Found",
                  count: attentionCounts.noLabels,
                },
                {
                  key: "previews" as const,
                  label: "Missing Previews",
                  count: attentionCounts.previews,
                },
                {
                  key: "covers" as const,
                  label: "Flagged Covers",
                  count: attentionCounts.covers,
                },
                {
                  key: "dismissed" as const,
                  label: "Dismissed",
                  count: dismissedRows.length,
                },
              ] as const
            ).map((sub) => {
              const active = attentionFilter === sub.key;
              return (
                <button
                  key={sub.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setAttentionFilter(sub.key)}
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
          <p className="text-[11px] text-[#a39686]">
            {attentionFilter === "dismissed"
              ? "Dismissed releases are excluded from active triage queues and bulk scans without hiding existing art."
              : "Flags releases with low-res/missing front covers, incomplete AI disc/label scans, or missing track previews."}
          </p>
        </div>
      )}

      {/* AI Photos sub-filter */}
      {section === "photos" && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
            {(
              [
                {
                  key: "found_art" as const,
                  label: "Found Labels",
                  count: aiReview?.found_art_count ?? 0,
                },
                {
                  key: "has_gatefold" as const,
                  label: "Has Gatefold",
                  count: gatefoldCount,
                },
                {
                  key: "has_inner" as const,
                  label: "Has Inner",
                  count: innerCount,
                },
                {
                  key: "back_cover_only" as const,
                  label: "Sleeve Only",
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
          attentionFilter === "dismissed" &&
          (filteredDismissedRows.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#a39686]">
              {queryNorm
                ? `No dismissed releases match "${searchQuery.trim()}".`
                : "No dismissed releases."}
            </p>
          ) : (
            <div className="divide-y divide-ink/[0.08]">
              {visibleDismissedRows.map((row) => (
                <div
                  key={row.releaseId}
                  data-testid={`media-dismissed-row-${row.releaseId}`}
                  data-release-card={row.releaseId}
                  className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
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
                        {row.dismissedScopes.map((scope) => (
                          <span
                            key={scope}
                            className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#a39686]"
                          >
                            {triageScopeLabel(scope)}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                    <button
                      type="button"
                      data-testid={`restore-triage-btn-${row.releaseId}`}
                      disabled={dismissingReleaseId === row.releaseId}
                      onClick={() =>
                        void handleSetTriageDismissed(row.releaseId, false, row.dismissedScopes)
                      }
                      title="Restore this release to active triage queues and bulk scans"
                      className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054] hover:text-[#161310] disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Restore
                    </button>
                  </div>
                </div>
              ))}
              {filteredDismissedRows.length > visibleDismissedRows.length && (
                <div className="py-3 text-center">
                  <button
                    type="button"
                    data-testid="media-queue-show-more"
                    onClick={() => setVisibleLimit((n) => n + QUEUE_PAGE_SIZE)}
                    className="rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:text-[#f2ece1]"
                  >
                    Show more ({filteredDismissedRows.length - visibleDismissedRows.length}{" "}
                    remaining)
                  </button>
                </div>
              )}
            </div>
          ))}

        {section === "attention" &&
          attentionFilter !== "dismissed" &&
          (filteredAttentionRows.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#a39686]">
              {queryNorm
                ? `No releases match "${searchQuery.trim()}".`
                : attentionFilter !== "all"
                  ? "No releases in this filter."
                  : "All clear — no covers, AI photos, or track previews need attention."}
            </p>
          ) : (
            <div className="divide-y divide-ink/[0.08]">
              {visibleAttentionRows.map((row) => {
                const canUseDrawn = Boolean(
                  row.aiItem &&
                    (row.aiIssueKind === "empty" || row.aiIssueKind === "no_labels"),
                );
                const targetScopes: MediaTriageDismissScope[] =
                  attentionFilter === "partial_labels" || attentionFilter === "no_labels"
                    ? ["media"]
                    : attentionFilter === "covers"
                      ? ["cover"]
                      : attentionFilter === "previews"
                        ? ["previews"]
                        : row.activeScopes;
                const dismissLabel = dismissActionLabel(targetScopes);
                const dismissTooltip = dismissActionTooltip(targetScopes);
                return (
                  <div
                    key={row.releaseId}
                    data-testid={`media-queue-row-${row.releaseId}`}
                    data-release-card={row.releaseId}
                    className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${row.title} for bulk AI scan`}
                        checked={selectedIdSet.has(row.releaseId)}
                        onChange={() => toggleSelected(row.releaseId)}
                        className="h-3.5 w-3.5 shrink-0 accent-[#d6a054]"
                      />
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
                          {row.coverPill && (
                            <span
                              title={row.coverPill.title}
                              className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${ATTENTION_PILL_CLASSES[row.coverPill.tone]}`}
                            >
                              {row.coverPill.label}
                            </span>
                          )}
                          {row.aiPill && (
                            <span
                              title={row.aiPill.title}
                              className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${ATTENTION_PILL_CLASSES[row.aiPill.tone]}`}
                            >
                              {row.aiPill.label}
                            </span>
                          )}
                          {row.previewPill && (
                            <span
                              title={row.previewPill.title}
                              className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${ATTENTION_PILL_CLASSES[row.previewPill.tone]}`}
                            >
                              {row.previewPill.label}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {(canUseDrawn || targetScopes.length > 0 || onOpenRecordStudio) && (
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                        {canUseDrawn && row.aiItem && (
                          <button
                            type="button"
                            aria-label={`Use drawn art for ${row.title}`}
                            title="Switch disc art to procedural drawn vinyl and clear this label warning"
                            disabled={togglingHiddenReleaseId === row.releaseId}
                            onClick={() => row.aiItem && void handleToggleHidden(row.aiItem)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-ink/[0.16] bg-[#15120f] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-[#f2ece1]/85 transition hover:border-[#d6a054]/50 hover:text-[#e6c38d] disabled:opacity-40"
                          >
                            <EyeOff className="h-3 w-3" />
                            Use Drawn
                          </button>
                        )}
                        {targetScopes.length > 0 && (
                          <button
                            type="button"
                            data-testid={`dismiss-triage-btn-${row.releaseId}`}
                            title={dismissTooltip}
                            disabled={dismissingReleaseId === row.releaseId}
                            onClick={() =>
                              void handleSetTriageDismissed(row.releaseId, true, targetScopes)
                            }
                            className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-ink/[0.16] bg-[#15120f] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#e6c38d] disabled:opacity-40"
                          >
                            <Ban className="h-3 w-3" />
                            {dismissLabel}
                          </button>
                        )}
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
                            {attentionCtaLabel(row.defaultTab)}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {filteredAttentionRows.length > visibleAttentionRows.length && (
                <div className="py-3 text-center">
                  <button
                    type="button"
                    data-testid="media-queue-show-more"
                    onClick={() => setVisibleLimit((n) => n + QUEUE_PAGE_SIZE)}
                    className="rounded-[2px] border border-ink/[0.16] bg-[#1d1915] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#e6c38d] transition hover:border-[#d6a054] hover:text-[#f2ece1]"
                  >
                    Show more ({filteredAttentionRows.length - visibleAttentionRows.length}{" "}
                    remaining)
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
                const toggling = togglingHiddenReleaseId === item.release_id;
                const shownPreviews = item.preview_urls.slice(0, 8);
                const extraCount = item.preview_urls.length - shownPreviews.length;
                const prevMeta = previewById.get(item.release_id);
                const collectionItem = itemById.get(item.release_id);
                const coverChip = collectionItem ? coverIssueChip(collectionItem) : null;

                const backSlideIdx = item.preview_urls.length;
                const gatefoldSlideIdx = backSlideIdx + (item.back_cover_url ? 1 : 0);
                const isTrifold =
                  item.gatefold_panels === 3 ||
                  Boolean(item.gatefold_center_url && item.gatefold_right_url);
                const gatefoldSlideCount = item.gatefold_url
                  ? item.gatefold_center_url && item.gatefold_right_url
                    ? 3
                    : item.gatefold_right_url
                      ? 2
                      : 1
                  : 0;
                const innerSlideIdx = gatefoldSlideIdx + gatefoldSlideCount;

                return (
                  <div
                    key={item.release_id}
                    data-testid={`ai-review-item-${item.release_id}`}
                    data-release-card={item.release_id}
                    className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <input
                        type="checkbox"
                        aria-label={`Select ${item.title} for bulk AI scan`}
                        checked={selectedIdSet.has(item.release_id)}
                        onChange={() => toggleSelected(item.release_id)}
                        className="mt-2.5 h-3.5 w-3.5 shrink-0 accent-[#d6a054]"
                      />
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
                                    index: backSlideIdx,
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
                          {item.gatefold_found &&
                            (item.gatefold_url ? (
                              <button
                                type="button"
                                aria-label={`Preview ${item.title} ${isTrifold ? "trifold" : "gatefold"}`}
                                title={`Click to enlarge ${isTrifold ? "trifold" : "gatefold"} interior`}
                                onClick={() =>
                                  setLightboxState({
                                    releaseId: item.release_id,
                                    index: gatefoldSlideIdx,
                                  })
                                }
                                className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#f2ece1]/80 transition hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
                              >
                                {isTrifold ? "Trifold" : "Gatefold"}
                              </button>
                            ) : (
                              <span className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#f2ece1]/80">
                                {isTrifold ? "Trifold" : "Gatefold"}
                              </span>
                            ))}
                          {(item.inner_sleeves_found ?? 0) > 0 &&
                            ((item.inner_sleeve_urls?.length ?? 0) > 0 ? (
                              <button
                                type="button"
                                aria-label={`Preview ${item.title} inner sleeves`}
                                title="Click to enlarge inner sleeves"
                                onClick={() =>
                                  setLightboxState({
                                    releaseId: item.release_id,
                                    index: innerSlideIdx,
                                  })
                                }
                                className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#f2ece1]/80 tabular-nums transition hover:border-[#d6a054]/60 hover:text-[#e6c38d]"
                              >
                                Inner ({item.inner_sleeves_found})
                              </button>
                            ) : (
                              <span className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#f2ece1]/80 tabular-nums">
                                Inner ({item.inner_sleeves_found})
                              </span>
                            ))}
                          {item.hidden && (
                            <span className="rounded-[2px] border border-[#d6a054]/35 bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[#e6c38d]">
                              Drawn (Hidden)
                            </span>
                          )}
                          {dismissedScopesFor(item.release_id).includes("media") && (
                            <span
                              data-testid={`ai-review-dismissed-pill-${item.release_id}`}
                              className="rounded-[2px] border border-ink/[0.14] bg-[#1d1915] px-1.5 py-0.5 font-mono text-[9.5px] text-[#a39686]"
                            >
                              {triageScopeLabel("media")}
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
                              "ai",
                              aiQueueIds,
                              e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054] hover:text-[#161310]"
                        >
                          <Sparkles className="h-3 w-3" />
                          AI Scan →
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
                    className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${item.title} for bulk AI scan`}
                        checked={selectedIdSet.has(item.release_id)}
                        onChange={() => toggleSelected(item.release_id)}
                        className="h-3.5 w-3.5 shrink-0 accent-[#d6a054]"
                      />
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

                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        data-testid={`dismiss-cover-btn-${item.release_id}`}
                        title={dismissActionTooltip(["cover"])}
                        disabled={dismissingReleaseId === item.release_id}
                        onClick={() =>
                          void handleSetTriageDismissed(item.release_id, true, ["cover"])
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-ink/[0.16] bg-[#15120f] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#e6c38d] disabled:opacity-40"
                      >
                        <Ban className="h-3 w-3" />
                        {triageScopeLabel("cover")}
                      </button>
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
                    className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${rel.title} for bulk AI scan`}
                        checked={selectedIdSet.has(rel.release_id)}
                        onChange={() => toggleSelected(rel.release_id)}
                        className="h-3.5 w-3.5 shrink-0 accent-[#d6a054]"
                      />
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

                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        data-testid={`dismiss-preview-btn-${rel.release_id}`}
                        title={dismissActionTooltip(["previews"])}
                        disabled={dismissingReleaseId === rel.release_id}
                        onClick={() =>
                          void handleSetTriageDismissed(rel.release_id, true, ["previews"])
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-ink/[0.16] bg-[#15120f] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#e6c38d] disabled:opacity-40"
                      >
                        <Ban className="h-3 w-3" />
                        {triageScopeLabel("previews")}
                      </button>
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
                    Show more ({filteredPreviewReleases.length - visiblePreviewReleases.length}{" "}
                    remaining)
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
      {lightboxState && lightboxItem && (
        <MediaArtReviewLightbox
          item={lightboxItem}
          initialIndex={lightboxState.index}
          onClose={() => setLightboxState(null)}
          onOpenRelease={
            onOpenRecordStudio
              ? (releaseId, tab = "discs") => {
                  const rowEl =
                    panelRef.current?.querySelector<HTMLElement>(
                      `[data-release-card="${releaseId}"]`,
                    ) ?? null;
                  setLightboxState(null);
                  openStudioFromRow(releaseId, tab, aiQueueIds, rowEl);
                }
              : undefined
          }
          onToggleHidden={(it) => void handleToggleHidden(it)}
          togglingHidden={togglingHiddenReleaseId === lightboxItem.release_id}
        />
      )}
    </section>
  );
}
