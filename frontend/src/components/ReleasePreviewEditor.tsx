import {
  Ban,
  Check,
  ExternalLink,
  Link2,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { formatPreviewTime, useTrackPreviewAudio } from "../lib/useTrackPreviewAudio";
import type {
  AIAssistProgress,
  AIAssistProposalItem,
  ItunesAlbumCandidate,
  ItunesSongCandidate,
  PreviewMatchMode,
  PreviewReleaseOverview,
  PreviewStatus,
  PreviewStorefront,
  ReleasePreviewMeta,
  TrackItem,
} from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { TracklistView } from "./TracklistView";

type ApplyMode = "merge" | "replace";

interface PickerTrackTarget {
  trackIndex: number;
  position: string;
  title: string;
}

export interface ReleasePreviewEditorProps {
  releaseId: number;
  title: string;
  artists: string[];
  initialRelease?: PreviewReleaseOverview | null;
  llmConfigured?: boolean;
  llmModel?: string | null;
  externalAiAssist?: AIAssistProgress | null;
  onAiAssistChange?: (next: AIAssistProgress | null) => void;
  compact?: boolean;
  onOverviewRefresh?: () => Promise<void> | void;
  onChanged?: () => void;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
}

const CJK_RE = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;
const GENERIC_ARTIST_RE = /^various(?:\s+artists)?$/i;

export const PREVIEW_STOREFRONTS: Array<{ value: PreviewStorefront; label: string }> = [
  { value: "us", label: "US" },
  { value: "jp", label: "JP" },
  { value: "hk", label: "HK" },
  { value: "tw", label: "TW" },
  { value: "gb", label: "GB" },
];

export function isValidStorefront(value: string | null | undefined): value is PreviewStorefront {
  return value === "us" || value === "jp" || value === "hk" || value === "tw" || value === "gb";
}

function defaultStorefrontFor(
  title: string,
  artists: string[],
  hintStorefront?: string | null,
): PreviewStorefront {
  const hay = `${title} ${artists.join(" ")}`;
  if (CJK_RE.test(hay)) return "jp";
  if (isValidStorefront(hintStorefront)) return hintStorefront;
  return "us";
}

function defaultSearchQueryFor(title: string, artists: string[]): string {
  const cleanTitle = title.split(" = ")[0].trim();
  const rawArtist = artists[0] ?? "";
  const strippedArtist = rawArtist.replace(/\s*\(\d+\)\s*$/, "").trim();
  const cleanArtist = GENERIC_ARTIST_RE.test(strippedArtist) ? "" : strippedArtist;
  return [cleanTitle, cleanArtist].filter(Boolean).join(" ").trim();
}

function defaultSongQueryFor(artists: string[], trackTitle: string): string {
  const cleanTitle = trackTitle.split(" = ")[0].trim();
  const rawArtist = artists[0] ?? "";
  const cleanArtist = rawArtist.replace(/\s*\(\d+\)\s*$/, "").trim();
  return [cleanTitle, cleanArtist].filter(Boolean).join(" ").trim();
}

function defaultSongStorefrontFor(
  title: string,
  artists: string[],
  trackTitle: string,
  hintStorefront?: string | null,
): PreviewStorefront {
  const hay = `${trackTitle} ${title} ${artists.join(" ")}`;
  if (CJK_RE.test(hay)) return "jp";
  if (isValidStorefront(hintStorefront)) return hintStorefront;
  return "us";
}

interface ProposalGroup {
  key: string;
  albumName: string;
  artistName: string;
  storefront: string;
  label: string;
  items: AIAssistProposalItem[];
}

function groupProposalMatches(items: AIAssistProposalItem[]): ProposalGroup[] {
  const map = new Map<string, ProposalGroup>();
  for (const item of items) {
    const albumName = (item.source_album_name || "Single Track Matches").trim();
    const artistName = (item.source_artist_name || "").trim();
    const storefront = (item.storefront || "us").toUpperCase();
    const key = `${item.source_album_id ?? "none"}:${albumName}:${artistName}:${storefront}`;
    let group = map.get(key);
    if (!group) {
      const label = [albumName, artistName, storefront].filter(Boolean).join(" · ");
      group = { key, albumName, artistName, storefront, label, items: [] };
      map.set(key, group);
    }
    group.items.push(item);
  }
  return Array.from(map.values());
}

function ProposalGroupCheckbox({
  checked,
  indeterminate,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={checked}
      onChange={onChange}
      className="h-3.5 w-3.5 shrink-0 accent-[#d6a054]"
    />
  );
}

export function ReleasePreviewEditor({
  releaseId,
  title,
  artists,
  initialRelease = null,
  llmConfigured,
  llmModel,
  externalAiAssist,
  onAiAssistChange,
  compact = false,
  onOverviewRefresh,
  onChanged,
  onToast,
  onError,
}: ReleasePreviewEditorProps) {
  const preview = useTrackPreviewAudio(releaseId, false);
  const controlledAi = externalAiAssist !== undefined;

  const [tracksLoading, setTracksLoading] = useState(false);
  const [selectedMeta, setSelectedMeta] = useState<ReleasePreviewMeta | null>(null);
  const [selectedTracklist, setSelectedTracklist] = useState<TrackItem[]>([]);
  const [detectedLlmConfigured, setDetectedLlmConfigured] = useState<boolean>(
    Boolean(llmConfigured),
  );
  const [detectedLlmModel, setDetectedLlmModel] = useState<string | null>(llmModel ?? null);

  const [searchQuery, setSearchQuery] = useState(() =>
    defaultSearchQueryFor(title, artists),
  );
  const [storefront, setStorefront] = useState<PreviewStorefront>(() =>
    defaultStorefrontFor(title, artists, initialRelease?.storefront),
  );
  const [applyMode, setApplyMode] = useState<ApplyMode>("merge");
  const [searching, setSearching] = useState(false);
  const [searchAttempted, setSearchAttempted] = useState(false);
  const [candidates, setCandidates] = useState<ItunesAlbumCandidate[]>([]);

  const [pickerTrack, setPickerTrack] = useState<PickerTrackTarget | null>(null);
  const [songQuery, setSongQuery] = useState("");
  const [songStorefront, setSongStorefront] = useState<PreviewStorefront>("us");
  const [songSearching, setSongSearching] = useState(false);
  const [songSearchAttempted, setSongSearchAttempted] = useState(false);
  const [songCandidates, setSongCandidates] = useState<ItunesSongCandidate[]>([]);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "clear" }
    | { kind: "replace"; candidate: ItunesAlbumCandidate; matchMode: PreviewMatchMode }
    | null
  >(null);
  const [externalLinkDraft, setExternalLinkDraft] = useState(
    initialRelease?.external_listen_url ?? "",
  );
  const [internalAiAssist, setInternalAiAssist] = useState<AIAssistProgress | null>(null);
  const aiAssist = controlledAi ? (externalAiAssist ?? null) : internalAiAssist;

  const setAiAssist = (next: AIAssistProgress | null) => {
    if (!controlledAi) {
      setInternalAiAssist(next);
    }
    onAiAssistChange?.(next);
  };

  const [aiStarting, setAiStarting] = useState(false);
  const [aiCancelling, setAiCancelling] = useState(false);
  const [selectedProposalIndices, setSelectedProposalIndices] = useState<Set<number>>(
    () => new Set(),
  );
  const proposalKeyRef = useRef<string | null>(null);
  const lastAiFinishedRef = useRef<string | null>(aiAssist?.finished_at ?? null);
  const wasAiRunningRef = useRef<boolean>(Boolean(aiAssist?.running));

  const effectiveLlmConfigured =
    llmConfigured !== undefined ? llmConfigured : detectedLlmConfigured;
  const effectiveLlmModel = llmModel !== undefined ? llmModel : detectedLlmModel;

  useEffect(() => {
    if (llmConfigured !== undefined) {
      setDetectedLlmConfigured(llmConfigured);
    }
  }, [llmConfigured]);

  useEffect(() => {
    if (llmModel !== undefined) {
      setDetectedLlmModel(llmModel);
    }
  }, [llmModel]);

  // Self-load LLM availability/model when parent didn't pass them
  useEffect(() => {
    const needConfig = llmConfigured === undefined;
    const needModel = llmModel === undefined && (needConfig || Boolean(llmConfigured));
    if (!needConfig && !needModel) return undefined;
    const fn = api.getPreviewStatus;
    if (typeof fn !== "function") return undefined;
    let active = true;
    Promise.resolve(fn())
      .then((res) => {
        if (!active || !res) return;
        if (needConfig) setDetectedLlmConfigured(Boolean(res.llm_configured));
        if (needModel && res.llm_model) setDetectedLlmModel(res.llm_model);
      })
      .catch(() => {
        // Leave defaults when unavailable
      });
    return () => {
      active = false;
    };
  }, [llmConfigured, llmModel, releaseId]);

  // Self-load AI assist status when mounted standalone (e.g., inside PressingStudioDrawer)
  useEffect(() => {
    if (controlledAi) return undefined;
    const fn = api.getPreviewAIAssistStatus;
    if (typeof fn !== "function") return undefined;
    let active = true;
    Promise.resolve(fn())
      .then((res) => {
        if (!active || !res) return;
        setInternalAiAssist(res);
        wasAiRunningRef.current = Boolean(res.running);
        if (res.finished_at) {
          lastAiFinishedRef.current = res.finished_at;
        }
      })
      .catch(() => {
        // Ignore when unavailable in test stubs
      });
    return () => {
      active = false;
    };
  }, [controlledAi, releaseId]);

  // Sync defaults + fetch tracklist when switching release
  useEffect(() => {
    setSelectedMeta(null);
    setSelectedTracklist([]);
    setSearchQuery(defaultSearchQueryFor(title, artists));
    setStorefront(defaultStorefrontFor(title, artists, initialRelease?.storefront));
    setApplyMode("merge");
    setExternalLinkDraft(initialRelease?.external_listen_url ?? "");
    setCandidates([]);
    setSearchAttempted(false);
    setPickerTrack(null);
    setSongQuery("");
    setSongCandidates([]);
    setSongSearchAttempted(false);

    let active = true;
    setTracksLoading(true);
    api
      .getReleasePreviewTracks(releaseId)
      .then((res) => {
        if (!active) return;
        setSelectedMeta(res.meta);
        setSelectedTracklist(res.tracklist);
        setExternalLinkDraft(res.meta.external_listen_url ?? "");
        if (!initialRelease) {
          setStorefront(defaultStorefrontFor(title, artists, res.meta.storefront));
        }
      })
      .catch((err) => {
        if (!active) return;
        onError(err instanceof Error ? err.message : "Failed to load release tracks");
      })
      .finally(() => {
        if (active) setTracksLoading(false);
      });
    return () => {
      active = false;
    };
  }, [releaseId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep refs updated for controlled AI assist transitions
  useEffect(() => {
    if (!controlledAi) return;
    wasAiRunningRef.current = Boolean(aiAssist?.running);
    if (aiAssist?.finished_at) {
      lastAiFinishedRef.current = aiAssist.finished_at;
    }
  }, [controlledAi, aiAssist?.running, aiAssist?.finished_at]);

  // Default all proposed matches checked on arrival of a new proposal
  useEffect(() => {
    const proposed = aiAssist?.proposed_matches ?? [];
    if (!aiAssist || aiAssist.running || proposed.length === 0) {
      if (!aiAssist || aiAssist.phase === "idle" || proposed.length === 0) {
        proposalKeyRef.current = null;
        setSelectedProposalIndices((prev) => (prev.size === 0 ? prev : new Set()));
      }
      return;
    }
    const key = `${aiAssist.release_id}:${aiAssist.started_at ?? ""}`;
    if (proposalKeyRef.current !== key) {
      proposalKeyRef.current = key;
      setSelectedProposalIndices(new Set(proposed.map((item) => item.track_index)));
    }
  }, [aiAssist]);

  // Poll AI assist status every 1.5s while running (only when uncontrolled; parent polls when controlled)
  useEffect(() => {
    if (controlledAi || !aiAssist?.running) return undefined;
    let active = true;
    let inFlight = false;
    const poll = async () => {
      if (!active || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const next = await api.getPreviewAIAssistStatus();
        if (!active) return;
        setInternalAiAssist(next);
        onAiAssistChange?.(next);
        const justFinished = wasAiRunningRef.current && !next.running;
        if (justFinished) {
          wasAiRunningRef.current = false;
          if (next.finished_at && next.finished_at !== lastAiFinishedRef.current) {
            lastAiFinishedRef.current = next.finished_at;
            if (next.phase === "done") {
              const found = next.proposed_matches?.length ?? 0;
              onToast(
                found > 0
                  ? `AI draft ready: ${found} proposed match${found === 1 ? "" : "es"} to review`
                  : "No reliable Apple Music matches found",
              );
            } else if (next.phase === "error" && next.last_error) {
              onError(next.last_error);
            }
          }
        }
      } catch {
        // Keep polling on transient error
      } finally {
        inFlight = false;
      }
    };
    const intervalId = window.setInterval(() => {
      void poll();
    }, 1500);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [controlledAi, aiAssist?.running, releaseId]); // eslint-disable-line react-hooks/exhaustive-deps

  const notifyMutated = async () => {
    onChanged?.();
    await onOverviewRefresh?.();
  };

  const handleStartAIAssist = async () => {
    const isMerge = applyMode === "merge";
    setAiStarting(true);
    preview.stop();
    try {
      const started = await api.startPreviewAIAssist(releaseId, {
        merge: isMerge,
        max_itunes_calls: 28,
      });
      setAiAssist(started);
      proposalKeyRef.current = null;
      setSelectedProposalIndices(new Set());
      wasAiRunningRef.current = started.running;
      lastAiFinishedRef.current = started.finished_at;
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to start AI assist");
    } finally {
      setAiStarting(false);
    }
  };

  const handleCancelAIAssist = async () => {
    setAiCancelling(true);
    try {
      const next = await api.cancelPreviewAIAssist();
      setAiAssist(next);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to cancel AI assist");
    } finally {
      setAiCancelling(false);
    }
  };

  const handleApplyProposal = async () => {
    if (!aiAssist || selectedProposalIndices.size === 0) return;
    setBusyAction("proposal-apply");
    if (preview.playingKey?.startsWith("proposal:")) preview.stop();
    try {
      const indices = Array.from(selectedProposalIndices).sort((a, b) => a - b);
      const res = await api.applyPreviewAIAssist(releaseId, {
        track_indices: indices,
        merge: aiAssist.merge ?? applyMode === "merge",
      });
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      setAiAssist(null);
      proposalKeyRef.current = null;
      setSelectedProposalIndices(new Set());
      onToast(
        `Applied ${indices.length} match${indices.length === 1 ? "" : "es"} (${res.meta.matched_tracks}/${res.meta.total_tracks} tracks)`,
      );
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to apply proposed matches");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiscardProposal = async () => {
    setBusyAction("proposal-discard");
    if (preview.playingKey?.startsWith("proposal:")) preview.stop();
    try {
      const next = await api.discardPreviewAIAssist();
      setAiAssist(next);
      proposalKeyRef.current = null;
      setSelectedProposalIndices(new Set());
      onToast("Discarded draft matches");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to discard draft matches");
    } finally {
      setBusyAction(null);
    }
  };

  const toggleProposalTrack = (trackIndex: number) => {
    setSelectedProposalIndices((prev) => {
      const next = new Set(prev);
      if (next.has(trackIndex)) next.delete(trackIndex);
      else next.add(trackIndex);
      return next;
    });
  };

  const toggleProposalGroup = (group: ProposalGroup) => {
    setSelectedProposalIndices((prev) => {
      const next = new Set(prev);
      const allSelected = group.items.every((item) => next.has(item.track_index));
      for (const item of group.items) {
        if (allSelected) next.delete(item.track_index);
        else next.add(item.track_index);
      }
      return next;
    });
  };

  const handleToggleUnavailable = async (unavailable: boolean) => {
    setBusyAction("unavailable");
    try {
      const res = await api.setReleasePreviewUnavailable(releaseId, unavailable);
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(
        unavailable
          ? "Marked as Not on Apple Music"
          : "Restored release to Apple Music curation",
      );
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update availability status");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveExternalLink = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = externalLinkDraft.trim();
    setBusyAction("external-link-save");
    try {
      const res = await api.setReleaseExternalListenLink(releaseId, {
        url: trimmed || null,
      });
      setSelectedMeta(res.meta);
      setExternalLinkDraft(res.meta.external_listen_url ?? "");
      onToast(
        res.meta.external_listen_url
          ? `Saved ${res.meta.external_listen_label || "external"} link`
          : "Cleared external listen link",
      );
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save external listen link");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearExternalLink = async () => {
    setBusyAction("external-link-clear");
    try {
      const res = await api.setReleaseExternalListenLink(releaseId, {
        url: "",
      });
      setSelectedMeta(res.meta);
      setExternalLinkDraft("");
      onToast("Cleared external listen link");
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to clear external listen link");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    setSearching(true);
    setSearchAttempted(true);
    try {
      const res = await api.searchPreviewAlbums(q, storefront, 8);
      setStorefront(res.storefront);
      setCandidates(res.candidates);
    } catch (err) {
      onError(err instanceof Error ? err.message : "iTunes search failed");
    } finally {
      setSearching(false);
    }
  };

  const handleApplyCandidate = async (
    candidate: ItunesAlbumCandidate,
    matchMode: PreviewMatchMode,
    modeOverride: ApplyMode = applyMode,
  ) => {
    const isMerge = modeOverride === "merge";
    const actionKey = `apply:${candidate.collection_id}:${matchMode}`;
    setBusyAction(actionKey);
    preview.stop();
    try {
      const res = await api.applyPreviewAlbum(releaseId, {
        itunes_collection_id: candidate.collection_id,
        storefront: candidate.storefront,
        match_mode: matchMode,
        merge: isMerge,
      });
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(
        `${isMerge ? "Filled missing tracks from" : "Applied"} ${candidate.collection_name} (${res.meta.matched_tracks}/${res.meta.total_tracks} tracks)`,
      );
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to apply iTunes album");
    } finally {
      setBusyAction(null);
    }
  };

  const requestApplyCandidate = (
    candidate: ItunesAlbumCandidate,
    matchMode: PreviewMatchMode,
  ) => {
    if (applyMode === "replace") {
      setConfirmAction({ kind: "replace", candidate, matchMode });
      return;
    }
    void handleApplyCandidate(candidate, matchMode, "merge");
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    if (confirmAction.kind === "clear") {
      await handleClear();
    } else {
      await handleApplyCandidate(confirmAction.candidate, confirmAction.matchMode, "replace");
    }
    setConfirmAction(null);
  };

  const openTrackPicker = (track: TrackItem, trackIndex: number) => {
    if (preview.playingKey?.startsWith("song:")) preview.stop();
    setPickerTrack({
      trackIndex,
      position: track.position,
      title: track.title,
    });
    setSongQuery(defaultSongQueryFor(artists, track.title));
    setSongStorefront(
      defaultSongStorefrontFor(
        title,
        artists,
        track.title,
        selectedMeta?.storefront ?? initialRelease?.storefront,
      ),
    );
    setSongCandidates([]);
    setSongSearchAttempted(false);
  };

  const closeTrackPicker = () => {
    if (preview.playingKey?.startsWith("song:")) preview.stop();
    setPickerTrack(null);
    setSongCandidates([]);
    setSongSearchAttempted(false);
  };

  const handleSongSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = songQuery.trim();
    if (!q) return;
    setSongSearching(true);
    setSongSearchAttempted(true);
    try {
      const res = await api.searchPreviewSongs(q, songStorefront, 8);
      setSongStorefront(res.storefront);
      setSongCandidates(res.candidates);
    } catch (err) {
      onError(err instanceof Error ? err.message : "iTunes song search failed");
    } finally {
      setSongSearching(false);
    }
  };

  const handleSetTrackPreview = async (cand: ItunesSongCandidate) => {
    if (!pickerTrack) return;
    const actionKey = `track-set:${pickerTrack.trackIndex}:${cand.track_id}`;
    setBusyAction(actionKey);
    preview.stop();
    try {
      const res = await api.setTrackPreview(releaseId, pickerTrack.trackIndex, {
        preview_url: cand.preview_url,
        itunes_track_id: cand.track_id,
        matched_title: cand.track_name,
        matched_artist: cand.artist_name,
      });
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(`Linked preview for ${pickerTrack.title}`);
      setPickerTrack(null);
      setSongCandidates([]);
      setSongSearchAttempted(false);
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to assign track preview");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearTrack = async (track: TrackItem, trackIndex: number) => {
    const actionKey = `track-clear:${trackIndex}`;
    setBusyAction(actionKey);
    if (preview.playingKey === `flat:${track.position}:${track.title}:${trackIndex}`) {
      preview.stop();
    }
    try {
      const res = await api.clearTrackPreview(releaseId, trackIndex);
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(`Removed preview for ${track.title}`);
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to remove track preview");
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveAuto = async () => {
    setBusyAction("auto");
    preview.stop();
    try {
      const res = await api.resolveReleasePreviews(releaseId);
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(`Auto-matched ${res.meta.matched_tracks}/${res.meta.total_tracks} tracks`);
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Auto-match failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClear = async () => {
    setBusyAction("clear");
    preview.stop();
    try {
      const res = await api.clearReleasePreviews(releaseId);
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast("Cleared release previews");
      await notifyMutated();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to clear previews");
    } finally {
      setBusyAction(null);
    }
  };

  const playableCount = useMemo(
    () => selectedTracklist.filter((t) => t.type !== "heading" && Boolean(t.preview_url)).length,
    [selectedTracklist],
  );
  const totalTrackCount = useMemo(
    () => selectedTracklist.filter((t) => t.type !== "heading" && t.title.trim().length > 0).length,
    [selectedTracklist],
  );
  const selectedStatus: PreviewStatus =
    selectedMeta?.status ?? initialRelease?.status ?? "unchecked";
  const isUnavailable = selectedStatus === "unavailable";
  const savedExternalUrl =
    selectedMeta?.external_listen_url ?? initialRelease?.external_listen_url ?? null;
  const savedExternalLabel =
    selectedMeta?.external_listen_label ?? initialRelease?.external_listen_label ?? null;
  const matchedDisplay = selectedMeta?.matched_tracks ?? initialRelease?.matched_tracks ?? 0;
  const totalDisplay = selectedMeta?.total_tracks ?? initialRelease?.track_count ?? totalTrackCount;
  const linkedAlbumName =
    selectedMeta?.itunes_collection_name || initialRelease?.itunes_collection_name || null;
  const linkedStorefront = selectedMeta?.storefront || initialRelease?.storefront || null;

  const activeProposals = useMemo(
    () =>
      aiAssist && !aiAssist.running && aiAssist.release_id === releaseId
        ? (aiAssist.proposed_matches ?? [])
        : [],
    [aiAssist, releaseId],
  );
  const proposalGroups = useMemo(
    () => groupProposalMatches(activeProposals),
    [activeProposals],
  );

  return (
    <div data-testid="release-preview-editor" className="space-y-4">
      {/* Header & actions */}
      <div
        className={`flex border-b border-ink/[0.1] ${
          compact
            ? "flex-col gap-2.5 pb-3"
            : "flex-wrap items-start justify-between gap-3 pb-3.5"
        }`}
      >
        <div className="min-w-0 max-w-full">
          {!compact && (
            <h3 className="truncate font-serif text-lg font-medium text-ink">{title}</h3>
          )}
          <p className={`${compact ? "" : "mt-0.5"} truncate font-mono text-[11px] text-muted`}>
            {!compact && <>{artists.join(", ") || "Unknown"} · </>}
            <span className="tabular-nums text-ink/90">
              {matchedDisplay}/{totalDisplay} tracks
            </span>
            {linkedAlbumName && (
              <>
                {" "}
                · Linked: <span className="text-ink/85">{linkedAlbumName}</span>
                {linkedStorefront && <> ({linkedStorefront.toUpperCase()})</>}
              </>
            )}
          </p>
          {effectiveLlmConfigured && effectiveLlmModel && (
            <span
              data-testid="preview-ai-model-pill"
              title={`Active AI model: ${effectiveLlmModel}`}
              className="mt-1 inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 font-mono text-[9.5px] text-muted"
            >
              <Sparkles className="h-2.5 w-2.5 text-accent" />
              AI: {effectiveLlmModel}
            </span>
          )}
        </div>
        <div
          className={
            compact
              ? effectiveLlmConfigured
                ? "grid w-full grid-cols-2 gap-1.5"
                : "flex min-w-0 max-w-full flex-wrap items-center gap-1.5"
              : "flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-2"
          }
        >
          {effectiveLlmConfigured && (
            <button
              type="button"
              disabled={
                isUnavailable || busyAction !== null || aiStarting || Boolean(aiAssist?.running)
              }
              title={isUnavailable ? "Marked Not on Apple Music — click Restore first" : undefined}
              onClick={handleStartAIAssist}
              className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-accent/55 bg-accent/15 font-mono text-accent transition hover:bg-accent/25 disabled:opacity-40 ${
                compact ? "px-2 py-1 text-[10px]" : "px-2.5 py-1.5 text-[10.5px]"
              }`}
            >
              {aiStarting || (aiAssist?.running && aiAssist.release_id === releaseId) ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              {applyMode === "merge" ? "AI Find Missing" : "AI Find All"}
            </button>
          )}
          <button
            type="button"
            disabled={isUnavailable || busyAction !== null || Boolean(aiAssist?.running)}
            title={isUnavailable ? "Marked Not on Apple Music — click Restore first" : undefined}
            onClick={handleResolveAuto}
            className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-ink/[0.16] font-mono text-ink/90 transition hover:border-accent/55 hover:text-accent disabled:opacity-40 ${
              compact ? "px-2 py-1 text-[10px]" : "px-2.5 py-1.5 text-[10.5px]"
            }`}
          >
            <RefreshCw className={`h-3 w-3 ${busyAction === "auto" ? "animate-spin" : ""}`} />
            Re-run Auto
          </button>
          <button
            type="button"
            disabled={busyAction !== null || Boolean(aiAssist?.running)}
            onClick={() => handleToggleUnavailable(selectedStatus !== "unavailable")}
            className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-ink/[0.16] font-mono text-muted transition hover:border-ink/[0.34] hover:text-ink disabled:opacity-40 ${
              compact ? "px-2 py-1 text-[10px]" : "px-2.5 py-1.5 text-[10.5px]"
            }`}
          >
            {selectedStatus === "unavailable" ? (
              <>
                <RotateCcw className="h-3 w-3" />
                Restore
              </>
            ) : (
              <>
                <Ban className="h-3 w-3" />
                Not on Apple Music
              </>
            )}
          </button>
          <button
            type="button"
            disabled={busyAction !== null || Boolean(aiAssist?.running)}
            onClick={() => setConfirmAction({ kind: "clear" })}
            className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-ink/[0.14] font-mono text-muted transition hover:border-loss/55 hover:text-loss disabled:opacity-40 ${
              compact ? "px-2 py-1 text-[10px]" : "px-2.5 py-1.5 text-[10.5px]"
            }`}
          >
            <Trash2 className="h-3 w-3" />
            Clear
          </button>
        </div>
      </div>

      {/* External Listen Link Bar */}
      <form
        onSubmit={handleSaveExternalLink}
        className="flex flex-wrap items-center gap-2 rounded-[2px] border border-ink/[0.1] bg-canvas-deep/55 px-2.5 py-2 transition focus-within:border-accent/55"
      >
        <Link2 className="h-3.5 w-3.5 shrink-0 text-dim" />
        <input
          type="url"
          aria-label="External listen link"
          value={externalLinkDraft}
          onChange={(e) => setExternalLinkDraft(e.target.value)}
          placeholder="Paste Spotify, YouTube, or Bandcamp link..."
          className="min-w-0 flex-1 basis-[140px] bg-transparent text-xs text-ink placeholder:text-dim focus:outline-none"
        />
        <button
          type="submit"
          disabled={busyAction !== null || (!externalLinkDraft.trim() && !savedExternalUrl)}
          className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.18] px-2 py-1 font-mono text-[10px] text-ink/90 transition hover:border-accent hover:text-accent disabled:opacity-40"
        >
          <Check className="h-3 w-3" />
          Save
        </button>
        {savedExternalUrl && (
          <>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleClearExternalLink}
              className="rounded-[2px] border border-ink/[0.14] px-2 py-1 font-mono text-[10px] text-muted transition hover:border-loss/55 hover:text-loss disabled:opacity-40"
            >
              Clear
            </button>
            <a
              href={savedExternalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-[2px] border border-accent/40 px-2 py-1 font-mono text-[10px] text-accent transition hover:bg-accent/10"
            >
              <span>Open{savedExternalLabel ? ` ${savedExternalLabel}` : ""}</span>
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          </>
        )}
      </form>

      {/* Apply mode toggle for multi-album boxsets / compilations */}
      <div
        className={
          compact
            ? "flex flex-col gap-1.5"
            : "flex flex-wrap items-center justify-between gap-2"
        }
      >
        <div
          className="inline-flex w-fit overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep"
          role="group"
          aria-label="Apply mode"
        >
          <button
            type="button"
            aria-pressed={applyMode === "merge"}
            onClick={() => setApplyMode("merge")}
            className={`px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] transition ${
              applyMode === "merge" ? "bg-accent/20 text-accent" : "text-muted hover:text-ink"
            }`}
          >
            Fill Missing
          </button>
          <button
            type="button"
            aria-pressed={applyMode === "replace"}
            onClick={() => setApplyMode("replace")}
            className={`border-l border-ink/[0.12] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] transition ${
              applyMode === "replace" ? "bg-accent/20 text-accent" : "text-muted hover:text-ink"
            }`}
          >
            Replace All
          </button>
        </div>
        <span className="font-mono text-[10px] text-dim">
          {applyMode === "merge"
            ? "Keeps matched tracks & fills gaps — ideal for multi-album boxsets."
            : "Replaces all track previews from the chosen album."}
        </span>
      </div>

      {/* Search iTunes / Paste Apple Music URL or ID */}
      <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search iTunes or paste Apple Music album URL / ID..."
          className="min-w-0 flex-1 basis-[170px] rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
        />
        <select
          aria-label="iTunes storefront"
          value={storefront}
          onChange={(e) => setStorefront(e.target.value as PreviewStorefront)}
          className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
        >
          {PREVIEW_STOREFRONTS.map((sf) => (
            <option key={sf.value} value={sf.value}>
              {sf.label}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={searching || !searchQuery.trim()}
          className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-45"
        >
          {searching ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
          Search
        </button>
      </form>

      {/* Candidate albums */}
      {searching ? (
        <p className="py-2 font-mono text-[11px] text-dim">Searching iTunes catalog...</p>
      ) : candidates.length > 0 ? (
        <ul className="max-h-60 divide-y divide-ink/[0.08] overflow-y-auto rounded-[2px] border border-ink/[0.1] bg-canvas-deep/65">
          {candidates.map((cand) => {
            const year = cand.release_date ? cand.release_date.slice(0, 4) : null;
            const smartBusy = busyAction === `apply:${cand.collection_id}:smart`;
            const orderBusy = busyAction === `apply:${cand.collection_id}:order`;
            const aiBusy = busyAction === `apply:${cand.collection_id}:ai`;
            return (
              <li
                key={`${cand.storefront}:${cand.collection_id}`}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  {cand.artwork_url ? (
                    <img
                      src={cand.artwork_url}
                      alt=""
                      loading="lazy"
                      className="h-11 w-11 shrink-0 rounded-[2px] border border-ink/[0.1] object-cover"
                    />
                  ) : (
                    <div className="h-11 w-11 shrink-0 rounded-[2px] border border-ink/[0.1] bg-surface" />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-ink">
                        {cand.collection_name}
                      </span>
                      {cand.collection_view_url && (
                        <a
                          href={cand.collection_view_url}
                          target="_blank"
                          rel="noreferrer"
                          title="Open on Apple Music"
                          className="shrink-0 text-dim transition hover:text-accent"
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    <div className="truncate font-mono text-[10px] text-dim tabular-nums">
                      {cand.artist_name} · {cand.track_count} tracks
                      {year ? ` · ${year}` : ""} · {cand.storefront.toUpperCase()}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => requestApplyCandidate(cand, "smart")}
                    className="rounded-[2px] border border-ink/[0.18] px-2 py-1 font-mono text-[10px] text-ink/90 transition hover:border-accent hover:text-accent disabled:opacity-40"
                  >
                    {smartBusy
                      ? "Applying..."
                      : applyMode === "merge"
                        ? "Fill Smart"
                        : "Replace Smart"}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    title="Pairs tracks 1-to-1 in order — great for JP/English title differences"
                    onClick={() => requestApplyCandidate(cand, "order")}
                    className="rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-1 font-mono text-[10px] text-accent transition hover:bg-accent/20 disabled:opacity-40"
                  >
                    {orderBusy
                      ? "Applying..."
                      : applyMode === "merge"
                        ? "Fill by Order"
                        : "Replace by Order"}
                  </button>
                  {effectiveLlmConfigured && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      title="Smart match first, then align remaining tracks across scripts with AI"
                      onClick={() => requestApplyCandidate(cand, "ai")}
                      className="inline-flex items-center gap-1 rounded-[2px] border border-accent/60 bg-accent/15 px-2 py-1 font-mono text-[10px] text-accent transition hover:bg-accent/25 disabled:opacity-40"
                    >
                      <Sparkles className="h-2.5 w-2.5" />
                      {aiBusy
                        ? "Matching..."
                        : applyMode === "merge"
                          ? "Fill with AI"
                          : "Replace with AI"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : searchAttempted ? (
        <p className="font-mono text-[11px] text-dim">
          No albums found in {storefront.toUpperCase()}. Try switching storefront (e.g., JP) or
          pasting an Apple Music album URL.
        </p>
      ) : null}

      {/* AI Pipeline Activity Panel */}
      {aiAssist &&
        (aiAssist.running || (aiAssist.release_id === releaseId && aiAssist.phase !== "idle")) && (
          <div
            className="space-y-2 rounded-[2px] border border-accent/35 bg-canvas-deep/80 p-3"
            aria-label="AI pipeline activity"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] ${
                    aiAssist.phase === "error"
                      ? "border-loss/45 text-loss"
                      : aiAssist.phase === "done"
                        ? "border-gain/45 text-gain"
                        : "border-accent/45 text-accent"
                  }`}
                >
                  {aiAssist.running && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                  {aiAssist.phase}
                </span>
                {aiAssist.running &&
                  aiAssist.release_id !== releaseId &&
                  aiAssist.release_title && (
                    <span className="truncate font-mono text-[10px] text-muted">
                      {aiAssist.release_title}
                    </span>
                  )}
                {aiAssist.step_message && (
                  <span className="truncate font-mono text-[10.5px] text-ink/90">
                    {aiAssist.step_message}
                  </span>
                )}
              </div>
              {aiAssist.running && (
                <button
                  type="button"
                  disabled={aiCancelling}
                  onClick={handleCancelAIAssist}
                  className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2 py-0.5 font-mono text-[10px] text-muted transition hover:border-loss/55 hover:text-loss disabled:opacity-40"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  Cancel
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-dim tabular-nums">
              <span>
                Matched:{" "}
                <span className="text-ink/90">
                  {aiAssist.matched_now}/{aiAssist.total_tracks}
                </span>
              </span>
              <span>
                iTunes calls:{" "}
                <span className="text-ink/90">
                  {aiAssist.itunes_calls}/{aiAssist.max_itunes_calls}
                </span>
              </span>
              <span>
                Albums: <span className="text-ink/90">{aiAssist.discovered_albums.length}</span>
              </span>
              {aiAssist.cost_usd > 0 && (
                <span>
                  Cost: <span className="text-ink/90">${aiAssist.cost_usd.toFixed(4)}</span>
                </span>
              )}
            </div>

            {aiAssist.discovered_albums.length > 0 && (
              <p className="truncate font-mono text-[10px] text-muted">
                Discovered: {aiAssist.discovered_albums.join(" · ")}
              </p>
            )}

            {aiAssist.last_error && (
              <p className="font-mono text-[10px] text-loss">{aiAssist.last_error}</p>
            )}

            {aiAssist.logs.length > 0 && (
              <ul className="max-h-32 space-y-0.5 overflow-y-auto rounded-[2px] border border-ink/[0.08] bg-canvas/70 px-2.5 py-1.5 font-mono text-[10px] text-muted">
                {aiAssist.logs.map((entry, idx) => (
                  <li key={idx} className="leading-snug">
                    {entry}
                  </li>
                ))}
              </ul>
            )}

            {!aiAssist.running &&
              aiAssist.release_id === releaseId &&
              (aiAssist.phase === "done" || aiAssist.phase === "cancelled") &&
              activeProposals.length === 0 && (
                <p className="font-mono text-[10.5px] text-muted">
                  No reliable Apple Music matches found — consider marking Not on Apple Music
                </p>
              )}
          </div>
        )}

      {/* Draft Match Review Report */}
      {proposalGroups.length > 0 && aiAssist && (
        <div
          aria-label="Review proposed matches"
          className="space-y-3 rounded-[2px] border border-accent/45 bg-canvas-deep/85 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/[0.1] pb-2.5">
            <div>
              <h4 className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-accent">
                Review Proposed Matches
              </h4>
              <p className="mt-0.5 font-mono text-[10px] text-dim tabular-nums">
                Not saved yet · {selectedProposalIndices.size} of {activeProposals.length} selected
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={selectedProposalIndices.size === 0 || busyAction !== null}
                onClick={handleApplyProposal}
                className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
              >
                {busyAction === "proposal-apply" && <Loader2 className="h-3 w-3 animate-spin" />}
                Apply Selected ({selectedProposalIndices.size})
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleDiscardProposal}
                className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-muted transition hover:border-loss/55 hover:text-loss disabled:opacity-40"
              >
                Discard
              </button>
            </div>
          </div>

          <div className="max-h-72 space-y-2.5 overflow-y-auto pr-0.5">
            {proposalGroups.map((group) => {
              const checkedCount = group.items.filter((item) =>
                selectedProposalIndices.has(item.track_index),
              ).length;
              const allChecked = checkedCount === group.items.length;
              const someChecked = checkedCount > 0 && !allChecked;
              return (
                <div
                  key={group.key}
                  className="rounded-[2px] border border-ink/[0.1] bg-canvas/70"
                >
                  <label className="flex cursor-pointer items-center gap-2 border-b border-ink/[0.08] px-2.5 py-1.5 text-[11px]">
                    <ProposalGroupCheckbox
                      checked={allChecked}
                      indeterminate={someChecked}
                      label={`Toggle all tracks from ${group.label}`}
                      onChange={() => toggleProposalGroup(group)}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] font-medium text-ink">
                      {group.label}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-dim tabular-nums">
                      {checkedCount}/{group.items.length}
                    </span>
                  </label>
                  <ul className="divide-y divide-ink/[0.06]">
                    {group.items.map((item) => {
                      const playKey = `proposal:${item.track_index}`;
                      const isActive = preview.playingKey === playKey;
                      const isPlaying = isActive && preview.isPlaying;
                      const isLoading = isActive && preview.isLoading;
                      const isChecked = selectedProposalIndices.has(item.track_index);
                      const draftArtist = (
                        item.matched_artist ||
                        item.source_artist_name ||
                        ""
                      ).trim();
                      return (
                        <li
                          key={item.track_index}
                          className="flex items-center gap-2 px-2.5 py-1.5 text-xs"
                        >
                          <input
                            type="checkbox"
                            aria-label={`Select ${item.track_title}`}
                            checked={isChecked}
                            onChange={() => toggleProposalTrack(item.track_index)}
                            className="h-3.5 w-3.5 shrink-0 accent-[#d6a054]"
                          />
                          <button
                            type="button"
                            aria-label={
                              isPlaying
                                ? `Pause draft ${item.track_title}`
                                : `Preview draft ${item.track_title}`
                            }
                            onClick={() =>
                              preview.toggleTrack(
                                playKey,
                                item.preview_url,
                                item.matched_title || item.track_title,
                              )
                            }
                            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition ${
                              isActive
                                ? "border-accent bg-accent text-canvas"
                                : "border-ink/[0.2] text-ink/85 hover:border-accent hover:text-accent"
                            }`}
                          >
                            {isLoading ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : isPlaying ? (
                              <Pause className="h-3 w-3 fill-current" />
                            ) : (
                              <Play className="ml-0.5 h-3 w-3 fill-current" />
                            )}
                          </button>
                          <span className="w-7 shrink-0 font-mono text-[10px] text-dim tabular-nums">
                            {item.position || `#${item.track_index + 1}`}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs text-ink">{item.track_title}</div>
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10px] leading-tight text-muted">
                              <span className="truncate">
                                → {item.matched_title || item.track_title}
                              </span>
                              {draftArtist && (
                                <span className="truncate font-medium text-ink/90">
                                  by {draftArtist}
                                </span>
                              )}
                              {item.match_source === "ai" && (
                                <span className="shrink-0 rounded-[2px] border border-accent/45 bg-accent/10 px-1 py-px text-[8.5px] uppercase tracking-[0.06em] text-accent">
                                  AI
                                </span>
                              )}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Inline Track Tryout */}
      <div className="border-t border-ink/[0.1] pt-3.5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[10.5px] uppercase tracking-[0.07em] text-muted tabular-nums">
            Track Tryout — {playableCount}/{totalTrackCount} playable
          </span>
          {preview.playingKey && (
            <div className="flex min-w-0 items-center gap-2">
              <span className="max-w-[200px] truncate font-mono text-[10.5px] text-accent">
                {preview.playingTitle || "Playing preview"}
              </span>
              <button
                type="button"
                onClick={() => preview.stop()}
                className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2 py-0.5 font-mono text-[10px] text-ink/90 transition hover:border-accent hover:text-accent"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                Stop
              </button>
            </div>
          )}
        </div>

        {/* Inline per-track song search panel */}
        {pickerTrack && (
          <div className="mb-3 space-y-2.5 rounded-[2px] border border-accent/35 bg-canvas-deep/80 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 truncate font-mono text-[10.5px] text-accent">
                Matching track {pickerTrack.position || `#${pickerTrack.trackIndex + 1}`} ·{" "}
                <span className="text-ink">{pickerTrack.title}</span>
              </span>
              <button
                type="button"
                onClick={closeTrackPicker}
                className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] px-2 py-0.5 font-mono text-[10px] text-muted transition hover:border-ink/[0.28] hover:text-ink"
              >
                <X className="h-3 w-3" />
                Close
              </button>
            </div>

            <form onSubmit={handleSongSearch} className="flex flex-wrap gap-2">
              <input
                type="text"
                aria-label="Song search query"
                value={songQuery}
                onChange={(e) => setSongQuery(e.target.value)}
                placeholder="Search song title, artist, or Apple Music song URL..."
                className="min-w-[160px] flex-1 rounded-[2px] border border-ink/[0.16] bg-canvas px-2.5 py-1 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
              <select
                aria-label="Song storefront"
                value={songStorefront}
                onChange={(e) => setSongStorefront(e.target.value as PreviewStorefront)}
                className="rounded-[2px] border border-ink/[0.16] bg-canvas px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              >
                {PREVIEW_STOREFRONTS.map((sf) => (
                  <option key={sf.value} value={sf.value}>
                    {sf.label}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={songSearching || !songQuery.trim()}
                className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-45"
              >
                {songSearching ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Search className="h-3 w-3" />
                )}
                Search Songs
              </button>
            </form>

            {songSearching ? (
              <p className="py-1 font-mono text-[10.5px] text-dim">Searching iTunes songs...</p>
            ) : songCandidates.length > 0 ? (
              <ul className="max-h-52 divide-y divide-ink/[0.08] overflow-y-auto rounded-[2px] border border-ink/[0.1] bg-canvas/70">
                {songCandidates.map((cand) => {
                  const songKey = `song:${cand.track_id}`;
                  const isActive = preview.playingKey === songKey;
                  const isPlaying = isActive && preview.isPlaying;
                  const isLoading = isActive && preview.isLoading;
                  const assignBusy =
                    busyAction === `track-set:${pickerTrack.trackIndex}:${cand.track_id}`;
                  return (
                    <li
                      key={`${cand.storefront}:${cand.track_id}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <button
                          type="button"
                          aria-label={
                            isPlaying
                              ? `Pause ${cand.track_name}`
                              : `Preview ${cand.track_name}`
                          }
                          onClick={() =>
                            preview.toggleTrack(songKey, cand.preview_url, cand.track_name)
                          }
                          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition ${
                            isActive
                              ? "border-accent bg-accent text-canvas"
                              : "border-ink/[0.2] text-ink/85 hover:border-accent hover:text-accent"
                          }`}
                        >
                          {isLoading ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : isPlaying ? (
                            <Pause className="h-3 w-3 fill-current" />
                          ) : (
                            <Play className="ml-0.5 h-3 w-3 fill-current" />
                          )}
                        </button>
                        {cand.artwork_url ? (
                          <img
                            src={cand.artwork_url}
                            alt=""
                            loading="lazy"
                            className="h-8 w-8 shrink-0 rounded-[2px] border border-ink/[0.1] object-cover"
                          />
                        ) : null}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-ink">
                            {cand.track_name}
                          </div>
                          <div className="truncate font-mono text-[10.5px] font-medium text-accent/90">
                            {cand.artist_name}
                          </div>
                          <div className="truncate font-mono text-[10px] text-dim tabular-nums">
                            {cand.collection_name ? `${cand.collection_name} · ` : ""}
                            {cand.duration_ms
                              ? `${formatPreviewTime(cand.duration_ms / 1000)} · `
                              : ""}
                            {cand.storefront.toUpperCase()}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleSetTrackPreview(cand)}
                        className="shrink-0 rounded-[2px] border border-accent/45 bg-accent/10 px-2.5 py-1 font-mono text-[10px] text-accent transition hover:bg-accent/20 disabled:opacity-40"
                      >
                        {assignBusy ? "Saving..." : "Use"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : songSearchAttempted ? (
              <p className="font-mono text-[10.5px] text-dim">
                No songs found in {songStorefront.toUpperCase()}. Try a different query or
                storefront.
              </p>
            ) : null}
          </div>
        )}

        <div className="max-h-[340px] overflow-y-auto rounded-[2px] border border-ink/[0.08] bg-canvas-deep/55 px-3 py-1">
          {tracksLoading ? (
            <p className="py-5 text-center font-mono text-[11px] text-dim">Loading tracklist...</p>
          ) : (
            <TracklistView
              mode="flat"
              tracklist={selectedTracklist}
              preview={preview}
              showMatchMeta
              emptyText="No playable tracks on this release."
              renderTrackActions={(track, trackIndex) => (
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    aria-label={`Find preview for ${track.title}`}
                    title="Find song preview on iTunes"
                    onClick={() => openTrackPicker(track, trackIndex)}
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-[2px] border transition disabled:opacity-40 ${
                      pickerTrack?.trackIndex === trackIndex
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-ink/[0.14] text-dim hover:border-accent/55 hover:text-accent"
                    }`}
                  >
                    <Search className="h-3 w-3" />
                  </button>
                  {track.preview_url && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      aria-label={`Remove preview for ${track.title}`}
                      title="Remove preview from this track"
                      onClick={() => handleClearTrack(track, trackIndex)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-[2px] border border-ink/[0.12] text-dim transition hover:border-loss/55 hover:text-loss disabled:opacity-40"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </>
              )}
            />
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.kind === "clear"
            ? "Clear All Track Previews?"
            : "Replace All Track Previews?"
        }
        description={
          confirmAction?.kind === "clear"
            ? `This will remove all matched track previews (${matchedDisplay}/${totalDisplay} tracks) from "${title}".`
            : confirmAction
              ? `All existing track previews on "${title}" will be replaced using "${confirmAction.candidate.collection_name}" (${confirmAction.matchMode === "order" ? "by track order" : confirmAction.matchMode === "ai" ? "smart + AI alignment" : "smart match"}).`
              : ""
        }
        confirmLabel={confirmAction?.kind === "clear" ? "Clear All" : "Replace All"}
        danger
        busy={busyAction !== null}
        onConfirm={() => void handleConfirmAction()}
        onCancel={() => {
          if (busyAction === null) setConfirmAction(null);
        }}
      />
    </div>
  );
}
