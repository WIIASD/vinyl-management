import { ExternalLink, Loader2, RefreshCw, Search, Square, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { useTrackPreviewAudio } from "../lib/useTrackPreviewAudio";
import type {
  ItunesAlbumCandidate,
  PreviewMatchMode,
  PreviewReleaseOverview,
  PreviewStatusResponse,
  PreviewStorefront,
  ReleasePreviewMeta,
  TrackItem,
} from "../types";
import { TracklistView } from "./TracklistView";

type FilterTab = "attention" | "unmatched" | "partial" | "matched" | "all";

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

function defaultSearchQueryFor(rel: PreviewReleaseOverview): string {
  const cleanTitle = rel.title.split(" = ")[0].trim();
  const rawArtist = rel.artists[0] ?? "";
  const cleanArtist = rawArtist.replace(/\s*\(\d+\)\s*$/, "").trim();
  return [cleanTitle, cleanArtist].filter(Boolean).join(" ").trim();
}

function statusBadgeClass(status: PreviewReleaseOverview["status"]): string {
  if (status === "matched") return "border-gain/40 text-gain";
  if (status === "partial") return "border-accent/45 text-accent";
  if (status === "unmatched") return "border-loss/45 text-loss";
  return "border-ink/[0.16] text-dim";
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
  const [searching, setSearching] = useState(false);
  const [searchAttempted, setSearchAttempted] = useState(false);
  const [candidates, setCandidates] = useState<ItunesAlbumCandidate[]>([]);

  const [busyAction, setBusyAction] = useState<string | null>(null);

  const counts = useMemo(() => {
    let attention = 0;
    let unmatched = 0;
    let partial = 0;
    let matched = 0;
    for (const r of releases) {
      if (r.status === "matched") {
        matched += 1;
      } else {
        attention += 1;
        if (r.status === "unmatched") unmatched += 1;
        if (r.status === "partial") partial += 1;
      }
    }
    return { attention, unmatched, partial, matched, all: releases.length };
  }, [releases]);

  const filteredReleases = useMemo(() => {
    const q = releaseFilter.trim().toLowerCase();
    return releases.filter((r) => {
      if (filterTab === "attention" && r.status === "matched") return false;
      if (filterTab === "unmatched" && r.status !== "unmatched") return false;
      if (filterTab === "partial" && r.status !== "partial") return false;
      if (filterTab === "matched" && r.status !== "matched") return false;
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

  // Sync default search query & storefront + fetch tracklist when switching selected release
  useEffect(() => {
    if (!selectedRelease) {
      setSelectedMeta(null);
      setSelectedTracklist([]);
      return;
    }
    setSearchQuery(defaultSearchQueryFor(selectedRelease));
    setStorefront(defaultStorefrontFor(selectedRelease));
    setCandidates([]);
    setSearchAttempted(false);

    let active = true;
    setTracksLoading(true);
    api
      .getReleasePreviewTracks(selectedRelease.release_id)
      .then((res) => {
        if (!active) return;
        setSelectedMeta(res.meta);
        setSelectedTracklist(res.tracklist);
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
    const actionKey = `apply:${candidate.collection_id}:${matchMode}`;
    setBusyAction(actionKey);
    preview.stop();
    try {
      const res = await api.applyPreviewAlbum(selectedRelease.release_id, {
        itunes_collection_id: candidate.collection_id,
        storefront: candidate.storefront,
        match_mode: matchMode,
      });
      setSelectedMeta(res.meta);
      setSelectedTracklist(res.tracklist);
      onToast(
        `Applied ${candidate.collection_name} (${res.meta.matched_tracks}/${res.meta.total_tracks} tracks)`,
      );
      await refreshOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to apply iTunes album");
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
                  disabled={busyAction !== null}
                  onClick={handleResolveAuto}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[10.5px] text-ink/90 transition hover:border-accent/55 hover:text-accent disabled:opacity-40"
                >
                  <RefreshCw className={`h-3 w-3 ${busyAction === "auto" ? "animate-spin" : ""}`} />
                  Re-run Auto
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleClear}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.14] px-2.5 py-1.5 font-mono text-[10.5px] text-muted transition hover:border-loss/55 hover:text-loss disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear
                </button>
              </div>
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
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => handleApplyCandidate(cand, "smart")}
                          className="rounded-[2px] border border-ink/[0.18] px-2 py-1 font-mono text-[10px] text-ink/90 transition hover:border-accent hover:text-accent disabled:opacity-40"
                        >
                          {smartBusy ? "Applying..." : "Apply Smart"}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          title="Pairs tracks 1-to-1 in order — great for JP/English title differences"
                          onClick={() => handleApplyCandidate(cand, "order")}
                          className="rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-1 font-mono text-[10px] text-accent transition hover:bg-accent/20 disabled:opacity-40"
                        >
                          {orderBusy ? "Applying..." : "Apply by Order"}
                        </button>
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
                    emptyText="No playable tracks on this release."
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
