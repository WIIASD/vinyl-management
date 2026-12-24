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
  PreviewStatusResponse,
  PreviewStorefront,
  ReleasePreviewMeta,
  TrackItem,
} from "../types";
import { TracklistView } from "./TracklistView";

type FilterTab = "attention" | "unmatched" | "partial" | "matched" | "unavailable" | "all";
type ApplyMode = "merge" | "replace";

interface PickerTrackTarget {
  trackIndex: number;
  position: string;
  title: string;
}

interface PreviewCurationPanelProps {
  status: PreviewStatusResponse;
  onStatusUpdated: (next: PreviewStatusResponse) => void;
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
}

const CJK_RE = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;
const STOREFRONTS: Array<{ value: PreviewStorefront; label: string }> = [
  { value: "us", label: "US" },
  { value: "jp", label: "JP" },
  { value: "hk", label: "HK" },
  { value: "tw", label: "TW" },
  { value: "gb", label: "GB" },
];

function isValidStorefront(value: string | null | undefined): value is PreviewStorefront {
  return value === "us" || value === "jp" || value === "hk" || value === "tw" || value === "gb";
}

function defaultStorefrontFor(rel: PreviewReleaseOverview): PreviewStorefront {
  const hay = `${rel.title} ${rel.artists.join(" ")}`;
  if (CJK_RE.test(hay)) return "jp";
  if (isValidStorefront(rel.storefront)) return rel.storefront;
  return "us";
}

const GENERIC_ARTIST_RE = /^various(?:\s+artists)?$/i;

function defaultSearchQueryFor(rel: PreviewReleaseOverview): string {
  const cleanTitle = rel.title.split(" = ")[0].trim();
  const rawArtist = rel.artists[0] ?? "";
  const strippedArtist = rawArtist.replace(/\s*\(\d+\)\s*$/, "").trim();
  const cleanArtist = GENERIC_ARTIST_RE.test(strippedArtist) ? "" : strippedArtist;
  return [cleanTitle, cleanArtist].filter(Boolean).join(" ").trim();
}

function defaultSongQueryFor(rel: PreviewReleaseOverview, trackTitle: string): string {
  const cleanTitle = trackTitle.split(" = ")[0].trim();
  const rawArtist = rel.artists[0] ?? "";
  const cleanArtist = rawArtist.replace(/\s*\(\d+\)\s*$/, "").trim();
  return [cleanTitle, cleanArtist].filter(Boolean).join(" ").trim();
}

function defaultSongStorefrontFor(
  rel: PreviewReleaseOverview,
  trackTitle: string,
): PreviewStorefront {
  const hay = `${trackTitle} ${rel.title} ${rel.artists.join(" ")}`;
  if (CJK_RE.test(hay)) return "jp";
  if (isValidStorefront(rel.storefront)) return rel.storefront;
  return "us";
}

function defaultApplyModeFor(rel: PreviewReleaseOverview): ApplyMode {
  if (rel.matched_tracks > 0 && rel.matched_tracks < rel.track_count) {
    return "merge";
  }
  return "replace";
}

function statusBadgeClass(status: PreviewReleaseOverview["status"]): string {
  if (status === "matched") return "border-gain/40 text-gain";
  if (status === "partial") return "border-accent/45 text-accent";
  if (status === "unmatched") return "border-loss/45 text-loss";
  if (status === "unavailable") return "border-ink/[0.22] text-muted";
  return "border-ink/[0.16] text-dim";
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

export function PreviewCurationPanel({
  status,
  onStatusUpdated,
  onToast,
  onError,
}: PreviewCurationPanelProps) {
  const releases = useMemo<PreviewReleaseOverview[]>(() => status.releases ?? [], [status.releases]);

  const [filterTab, setFilterTab] = useState<FilterTab>("attention");
  const [releaseFilter, setReleaseFilter] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const [tracksLoading, setTracksLoading] = useState(false);
  const [selectedMeta, setSelectedMeta] = useState<ReleasePreviewMeta | null>(null);
  const [selectedTracklist, setSelectedTracklist] = useState<TrackItem[]>([]);

  const [searchQuery, setSearchQuery] = useState("");
  const [storefront, setStorefront] = useState<PreviewStorefront>("us");
  const [applyMode, setApplyMode] = useState<ApplyMode>("replace");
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
  const [externalLinkDraft, setExternalLinkDraft] = useState("");
  const [aiAssist, setAiAssist] = useState<AIAssistProgress | null>(status.ai_assist ?? null);
  const [aiStarting, setAiStarting] = useState(false);
  const [aiCancelling, setAiCancelling] = useState(false);
  const [selectedProposalIndices, setSelectedProposalIndices] = useState<Set<number>>(
    () => new Set(),
  );
  const proposalKeyRef = useRef<string | null>(null);
  const lastAiFinishedRef = useRef<string | null>(status.ai_assist?.finished_at ?? null);
  const wasAiRunningRef = useRef<boolean>(Boolean(status.ai_assist?.running));

  const counts = useMemo(() => {
    let attention = 0;
    let unmatched = 0;
    let partial = 0;
    let matched = 0;
    let unavailable = 0;
    for (const r of releases) {
      if (r.status === "matched") {
        matched += 1;
      } else if (r.status === "unavailable") {
        unavailable += 1;
      } else {
        attention += 1;
        if (r.status === "unmatched") unmatched += 1;
        if (r.status === "partial") partial += 1;
      }
    }
    return { attention, unmatched, partial, matched, unavailable, all: releases.length };
  }, [releases]);

  const filteredReleases = useMemo(() => {
    const q = releaseFilter.trim().toLowerCase();
    return releases.filter((r) => {
      if (filterTab === "attention" && (r.status === "matched" || r.status === "unavailable")) {
        return false;
      }
      if (filterTab === "unmatched" && r.status !== "unmatched") return false;
      if (filterTab === "partial" && r.status !== "partial") return false;
      if (filterTab === "matched" && r.status !== "matched") return false;
      if (filterTab === "unavailable" && r.status !== "unavailable") return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.artists.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [filterTab, releaseFilter, releases]);

  const selectedRelease = useMemo(() => {
    if (selectedId !== null) {
      const match = releases.find((r) => r.release_id === selectedId);
      if (match) return match;
    }
    return filteredReleases[0] ?? null;
  }, [filteredReleases, releases, selectedId]);

  const activeReleaseId = selectedRelease?.release_id ?? 0;
  const preview = useTrackPreviewAudio(activeReleaseId, false);

  // Sync default search query, storefront, apply mode + fetch tracklist when switching release
  useEffect(() => {
    if (!selectedRelease) {
      setSelectedMeta(null);
      setSelectedTracklist([]);
      setExternalLinkDraft("");
      setPickerTrack(null);
      setSongCandidates([]);
      setSongSearchAttempted(false);
      return;
    }
    setSearchQuery(defaultSearchQueryFor(selectedRelease));
    setStorefront(defaultStorefrontFor(selectedRelease));
    setApplyMode(defaultApplyModeFor(selectedRelease));
    setExternalLinkDraft(selectedRelease.external_listen_url ?? "");
    setCandidates([]);
    setSearchAttempted(false);
    setPickerTrack(null);
    setSongQuery("");
    setSongCandidates([]);
    setSongSearchAttempted(false);

    let active = true;
    setTracksLoading(true);
    api
      .getReleasePreviewTracks(selectedRelease.release_id)
      .then((res) => {
        if (!active) return;
        setSelectedMeta(res.meta);
        setSelectedTracklist(res.tracklist);
        setExternalLinkDraft(res.meta.external_listen_url ?? "");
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
  }, [selectedRelease?.release_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshOverview = async () => {
    try {
      const next = await api.getPreviewStatus();
      onStatusUpdated(next);
    } catch {
      // Keep local tracklist state even if overview refresh briefly fails
    }
  };

  // Sync external ai_assist snapshot when parent status refreshes
  useEffect(() => {
    if (!status.ai_assist) return;
    if (status.ai_assist.running || aiAssist === null) {
      setAiAssist(status.ai_assist);
      wasAiRunningRef.current = status.ai_assist.running;
      if (status.ai_assist.finished_at) {
        lastAiFinishedRef.current = status.ai_assist.finished_at;
      }
    }
  }, [status.ai_assist]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // Poll AI assist status every 1.5s while running (draft-only — zero DB refreshes)
  useEffect(() => {
    if (!aiAssist?.running) return;
    let active = true;
    const intervalId = window.setInterval(async () => {
      try {
        const next = await api.getPreviewAIAssistStatus();
        if (!active) return;
        setAiAssist(next);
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
      }
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [aiAssist?.running, selectedRelease?.release_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleStartAIAssist = async () => {
    if (!selectedRelease) return;
    const isMerge = applyMode === "merge";
    setAiStarting(true);
    preview.stop();
    try {
      const started = await api.startPreviewAIAssist(selectedRelease.release_id, {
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
    if (!selectedRelease || !aiAssist || selectedProposalIndices.size === 0) return;
    setBusyAction("proposal-apply");
    if (preview.playingKey?.startsWith("proposal:")) preview.stop();
    try {
      const indices = Array.from(selectedProposalIndices).sort((a, b) => a - b);
      const res = await api.applyPreviewAIAssist(selectedRelease.release_id, {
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
      await refreshOverview();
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
    if (!selectedRelease) return;
    setBusyAction("unavailable");
    try {
      const res = await api.setReleasePreviewUnavailable(selectedRelease.release_id, unavailable);
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(
        unavailable
          ? "Marked as Not on Apple Music"
          : "Restored release to Apple Music curation",
      );
      await refreshOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update availability status");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveExternalLink = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedRelease) return;
    const trimmed = externalLinkDraft.trim();
    setBusyAction("external-link-save");
    try {
      const res = await api.setReleaseExternalListenLink(selectedRelease.release_id, {
        url: trimmed || null,
      });
      setSelectedMeta(res.meta);
      setExternalLinkDraft(res.meta.external_listen_url ?? "");
      onToast(
        res.meta.external_listen_url
          ? `Saved ${res.meta.external_listen_label || "external"} link`
          : "Cleared external listen link",
      );
      await refreshOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save external listen link");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearExternalLink = async () => {
    if (!selectedRelease) return;
    setBusyAction("external-link-clear");
    try {
      const res = await api.setReleaseExternalListenLink(selectedRelease.release_id, {
        url: "",
      });
      setSelectedMeta(res.meta);
      setExternalLinkDraft("");
      onToast("Cleared external listen link");
      await refreshOverview();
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
  ) => {
    if (!selectedRelease) return;
    const isMerge = applyMode === "merge";
    const actionKey = `apply:${candidate.collection_id}:${matchMode}`;
    setBusyAction(actionKey);
    preview.stop();
    try {
      const res = await api.applyPreviewAlbum(selectedRelease.release_id, {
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
      await refreshOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to apply iTunes album");
    } finally {
      setBusyAction(null);
    }
  };

  const openTrackPicker = (track: TrackItem, trackIndex: number) => {
    if (!selectedRelease) return;
    if (preview.playingKey?.startsWith("song:")) preview.stop();
    setPickerTrack({
      trackIndex,
      position: track.position,
      title: track.title,
    });
    setSongQuery(defaultSongQueryFor(selectedRelease, track.title));
    setSongStorefront(defaultSongStorefrontFor(selectedRelease, track.title));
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
    if (!selectedRelease || !pickerTrack) return;
    const actionKey = `track-set:${pickerTrack.trackIndex}:${cand.track_id}`;
    setBusyAction(actionKey);
    preview.stop();
    try {
      const res = await api.setTrackPreview(
        selectedRelease.release_id,
        pickerTrack.trackIndex,
        {
          preview_url: cand.preview_url,
          itunes_track_id: cand.track_id,
          matched_title: cand.track_name,
          matched_artist: cand.artist_name,
        },
      );
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(`Linked preview for ${pickerTrack.title}`);
      setPickerTrack(null);
      setSongCandidates([]);
      setSongSearchAttempted(false);
      await refreshOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to assign track preview");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearTrack = async (track: TrackItem, trackIndex: number) => {
    if (!selectedRelease) return;
    const actionKey = `track-clear:${trackIndex}`;
    setBusyAction(actionKey);
    if (preview.playingKey === `flat:${track.position}:${track.title}:${trackIndex}`) {
      preview.stop();
    }
    try {
      const res = await api.clearTrackPreview(selectedRelease.release_id, trackIndex);
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(`Removed preview for ${track.title}`);
      await refreshOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to remove track preview");
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveAuto = async () => {
    if (!selectedRelease) return;
    setBusyAction("auto");
    preview.stop();
    try {
      const res = await api.resolveReleasePreviews(selectedRelease.release_id);
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(
        `Auto-matched ${res.meta.matched_tracks}/${res.meta.total_tracks} tracks`,
      );
      await refreshOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Auto-match failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClear = async () => {
    if (!selectedRelease) return;
    setBusyAction("clear");
    preview.stop();
    try {
      const res = await api.clearReleasePreviews(selectedRelease.release_id);
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast("Cleared release previews");
      await refreshOverview();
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
  const selectedStatus = selectedMeta?.status ?? selectedRelease?.status ?? "unchecked";
  const isUnavailable = selectedStatus === "unavailable";
  const savedExternalUrl =
    selectedMeta?.external_listen_url ?? selectedRelease?.external_listen_url ?? null;
  const savedExternalLabel =
    selectedMeta?.external_listen_label ?? selectedRelease?.external_listen_label ?? null;
  const activeProposals = useMemo(
    () =>
      aiAssist &&
      !aiAssist.running &&
      selectedRelease &&
      aiAssist.release_id === selectedRelease.release_id
        ? (aiAssist.proposed_matches ?? [])
        : [],
    [aiAssist, selectedRelease],
  );
  const proposalGroups = useMemo(
    () => groupProposalMatches(activeProposals),
    [activeProposals],
  );

  if (releases.length === 0) {
    return (
      <p className="mt-4 text-xs text-dim">
        No releases available yet. Sync your collection and run a preview scan first.
      </p>
    );
  }

  const tabs: Array<{ id: FilterTab; label: string; count: number }> = [
    { id: "attention", label: "Needs Attention", count: counts.attention },
    { id: "unmatched", label: "Unmatched", count: counts.unmatched },
    { id: "partial", label: "Partial", count: counts.partial },
    { id: "matched", label: "Matched", count: counts.matched },
    { id: "unavailable", label: "Unavailable", count: counts.unavailable },
    { id: "all", label: "All", count: counts.all },
  ];

  return (
    <div className="mt-5 grid grid-cols-1 gap-5 border-t border-ink/[0.1] pt-5 lg:grid-cols-[minmax(0,330px)_minmax(0,1fr)]">
      {/* Left: Release Browser */}
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Preview status filter">
          {tabs.map((tab) => {
            const active = filterTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilterTab(tab.id)}
                className={`rounded-[2px] border px-2 py-1 font-mono text-[10px] uppercase tracking-[0.05em] transition ${
                  active
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-ink/[0.12] text-muted hover:border-ink/[0.26] hover:text-ink"
                }`}
              >
                {tab.label} <span className="tabular-nums opacity-80">({tab.count})</span>
              </button>
            );
          })}
        </div>

        <label className="relative block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
          <input
            type="text"
            value={releaseFilter}
            onChange={(e) => setReleaseFilter(e.target.value)}
            placeholder="Filter releases..."
            className="w-full rounded-[2px] border border-ink/[0.14] bg-canvas-deep py-1.5 pl-8 pr-2.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
          />
        </label>

        <ul className="max-h-[520px] divide-y divide-ink/[0.08] overflow-y-auto rounded-[2px] border border-ink/[0.12] bg-surface/25">
          {filteredReleases.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-dim">No matching releases.</li>
          ) : (
            filteredReleases.map((item) => {
              const isSelected = selectedRelease?.release_id === item.release_id;
              return (
                <li key={item.release_id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(item.release_id)}
                    className={`w-full px-3 py-2.5 text-left transition ${
                      isSelected
                        ? "border-l-2 border-l-accent bg-accent/[0.09]"
                        : "border-l-2 border-l-transparent hover:bg-ink/[0.03]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-xs font-medium text-ink">{item.title}</span>
                      <span className="shrink-0 font-mono text-[10px] text-muted tabular-nums">
                        {item.matched_tracks}/{item.track_count}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[10px] text-dim">
                        {item.artists.join(", ") || "Unknown"}
                      </span>
                      <div className="flex shrink-0 items-center gap-1 font-mono text-[9px] uppercase tracking-[0.05em]">
                        {item.manual && (
                          <span className="rounded-[2px] border border-accent/45 px-1 py-px text-accent">
                            Manual
                          </span>
                        )}
                        {item.storefront && (
                          <span className="rounded-[2px] border border-ink/[0.12] px-1 py-px text-muted">
                            {item.storefront}
                          </span>
                        )}
                        <span
                          className={`rounded-[2px] border px-1 py-px ${statusBadgeClass(item.status)}`}
                        >
                          {item.status}
                        </span>
                      </div>
                    </div>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>

      {/* Right: iTunes Search & Inline Track Tryout */}
      <div className="min-w-0 rounded-[2px] border border-ink/[0.12] bg-surface/25 p-4">
        {!selectedRelease ? (
          <p className="py-10 text-center text-xs text-dim">Select a release to curate previews.</p>
        ) : (
          <div className="space-y-4">
            {/* Selected release header */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ink/[0.1] pb-3.5">
              <div className="min-w-0">
                <h3 className="truncate font-serif text-lg font-medium text-ink">
                  {selectedRelease.title}
                </h3>
                <p className="mt-0.5 truncate font-mono text-[11px] text-muted">
                  {selectedRelease.artists.join(", ") || "Unknown"} ·{" "}
                  <span className="tabular-nums text-ink/90">
                    {selectedMeta?.matched_tracks ?? selectedRelease.matched_tracks}/
                    {selectedMeta?.total_tracks ?? selectedRelease.track_count} tracks
                  </span>
                  {(selectedMeta?.itunes_collection_name ||
                    selectedRelease.itunes_collection_name) && (
                    <>
                      {" "}
                      · Linked:{" "}
                      <span className="text-ink/85">
                        {selectedMeta?.itunes_collection_name ||
                          selectedRelease.itunes_collection_name}
                      </span>
                      {(selectedMeta?.storefront || selectedRelease.storefront) && (
                        <> ({(selectedMeta?.storefront || selectedRelease.storefront)?.toUpperCase()})</>
                      )}
                    </>
                  )}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isUnavailable || busyAction !== null || aiStarting || Boolean(aiAssist?.running)}
                  title={isUnavailable ? "Marked Not on Apple Music — click Restore first" : undefined}
                  onClick={handleStartAIAssist}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-accent/55 bg-accent/12 px-2.5 py-1.5 font-mono text-[10.5px] text-accent transition hover:bg-accent/22 disabled:opacity-40"
                >
                  {aiStarting ||
                  (aiAssist?.running && aiAssist.release_id === selectedRelease.release_id) ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  {applyMode === "merge" ? "AI Find Missing" : "AI Find All"}
                </button>
                <button
                  type="button"
                  disabled={isUnavailable || busyAction !== null || Boolean(aiAssist?.running)}
                  title={isUnavailable ? "Marked Not on Apple Music — click Restore first" : undefined}
                  onClick={handleResolveAuto}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[10.5px] text-ink/90 transition hover:border-accent/55 hover:text-accent disabled:opacity-40"
                >
                  <RefreshCw className={`h-3 w-3 ${busyAction === "auto" ? "animate-spin" : ""}`} />
                  Re-run Auto
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || Boolean(aiAssist?.running)}
                  onClick={() => handleToggleUnavailable(selectedStatus !== "unavailable")}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[10.5px] text-muted transition hover:border-ink/[0.34] hover:text-ink disabled:opacity-40"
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
                  onClick={handleClear}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.14] px-2.5 py-1.5 font-mono text-[10.5px] text-muted transition hover:border-loss/55 hover:text-loss disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear
                </button>
              </div>
            </div>

            {/* External Listen Link Bar */}
            <form
              onSubmit={handleSaveExternalLink}
              className="flex flex-wrap items-center gap-2 rounded-[2px] border border-ink/[0.1] bg-canvas-deep/55 px-2.5 py-2"
            >
              <Link2 className="h-3.5 w-3.5 shrink-0 text-dim" />
              <input
                type="url"
                aria-label="External listen link"
                value={externalLinkDraft}
                onChange={(e) => setExternalLinkDraft(e.target.value)}
                placeholder="Paste Spotify, YouTube, or Bandcamp link..."
                className="min-w-[180px] flex-1 bg-transparent text-xs text-ink placeholder:text-dim focus:outline-none"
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep"
                role="group"
                aria-label="Apply mode"
              >
                <button
                  type="button"
                  aria-pressed={applyMode === "merge"}
                  onClick={() => setApplyMode("merge")}
                  className={`px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] transition ${
                    applyMode === "merge"
                      ? "bg-accent/20 text-accent"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  Fill Missing
                </button>
                <button
                  type="button"
                  aria-pressed={applyMode === "replace"}
                  onClick={() => setApplyMode("replace")}
                  className={`border-l border-ink/[0.12] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] transition ${
                    applyMode === "replace"
                      ? "bg-accent/20 text-accent"
                      : "text-muted hover:text-ink"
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
                className="min-w-[200px] flex-1 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
              <select
                aria-label="iTunes storefront"
                value={storefront}
                onChange={(e) => setStorefront(e.target.value as PreviewStorefront)}
                className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              >
                {STOREFRONTS.map((sf) => (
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
                          onClick={() => handleApplyCandidate(cand, "smart")}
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
                          onClick={() => handleApplyCandidate(cand, "order")}
                          className="rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-1 font-mono text-[10px] text-accent transition hover:bg-accent/20 disabled:opacity-40"
                        >
                          {orderBusy
                            ? "Applying..."
                            : applyMode === "merge"
                              ? "Fill by Order"
                              : "Replace by Order"}
                        </button>
                        {status.llm_configured && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            title="Smart match first, then align remaining tracks across scripts with AI"
                            onClick={() => handleApplyCandidate(cand, "ai")}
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
                No albums found in {storefront.toUpperCase()}. Try switching storefront (e.g., JP)
                or pasting an Apple Music album URL.
              </p>
            ) : null}

            {/* AI Pipeline Activity Panel */}
            {aiAssist &&
              (aiAssist.running ||
                (aiAssist.release_id === selectedRelease.release_id &&
                  aiAssist.phase !== "idle")) && (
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
                        aiAssist.release_id !== selectedRelease.release_id &&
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
                      Albums:{" "}
                      <span className="text-ink/90">{aiAssist.discovered_albums.length}</span>
                    </span>
                    {aiAssist.cost_usd > 0 && (
                      <span>
                        Cost:{" "}
                        <span className="text-ink/90">${aiAssist.cost_usd.toFixed(4)}</span>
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
                    aiAssist.release_id === selectedRelease.release_id &&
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
                      Not saved yet · {selectedProposalIndices.size} of {activeProposals.length}{" "}
                      selected
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={selectedProposalIndices.size === 0 || busyAction !== null}
                      onClick={handleApplyProposal}
                      className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
                    >
                      {busyAction === "proposal-apply" && (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      )}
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
                                {(() => {
                                  const draftArtist = (
                                    item.matched_artist ||
                                    item.source_artist_name ||
                                    ""
                                  ).trim();
                                  return (
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate text-xs text-ink">
                                        {item.track_title}
                                      </div>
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
                                  );
                                })()}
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
                      className="min-w-[180px] flex-1 rounded-[2px] border border-ink/[0.16] bg-canvas px-2.5 py-1 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                    />
                    <select
                      aria-label="Song storefront"
                      value={songStorefront}
                      onChange={(e) => setSongStorefront(e.target.value as PreviewStorefront)}
                      className="rounded-[2px] border border-ink/[0.16] bg-canvas px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    >
                      {STOREFRONTS.map((sf) => (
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
                    <p className="py-1 font-mono text-[10.5px] text-dim">
                      Searching iTunes songs...
                    </p>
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
                  <p className="py-5 text-center font-mono text-[11px] text-dim">
                    Loading tracklist...
                  </p>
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
          </div>
        )}
      </div>
    </div>
  );
}
