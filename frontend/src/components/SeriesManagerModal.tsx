import { Check, Layers, Pencil, RefreshCw, Search, Sparkles, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { extractCleanArtists, formatUsd } from "../lib/format";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import type {
  ReleaseSummary,
  SeriesAutoTagResponse,
  SeriesMediaType,
  SeriesStatusResponse,
} from "../types";
import { CoverArt } from "./CoverArt";

interface SeriesManagerModalProps {
  open: boolean;
  items: ReleaseSummary[];
  initialRenameSeries?: string | null;
  onRefresh: () => void;
  onFilterSeries?: (seriesName: string) => void;
  onClose: () => void;
}

const MEDIA_TYPES: Array<{ value: SeriesMediaType; label: string }> = [
  { value: "anime", label: "Anime" },
  { value: "game", label: "Game" },
  { value: "movie", label: "Movie" },
  { value: "tv", label: "TV" },
  { value: "other", label: "Other" },
];

export function mediaTypeLabel(mediaType: SeriesMediaType): string {
  switch (mediaType) {
    case "anime":
      return "Anime";
    case "game":
      return "Game";
    case "movie":
      return "Movie";
    case "tv":
      return "TV";
    default:
      return "Other";
  }
}

export function SeriesManagerModal({
  open,
  items,
  initialRenameSeries = null,
  onRefresh,
  onFilterSeries,
  onClose,
}: SeriesManagerModalProps) {
  const [tab, setTab] = useState<"franchises" | "releases">("franchises");
  const [status, setStatus] = useState<SeriesStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoTagging, setAutoTagging] = useState(false);
  const [lastResult, setLastResult] = useState<SeriesAutoTagResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Rename / merge state
  const [editingOldName, setEditingOldName] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameMediaType, setRenameMediaType] = useState<SeriesMediaType>("other");
  const [renaming, setRenaming] = useState(false);

  // Release list inline editing
  const [releaseQuery, setReleaseQuery] = useState("");
  const [draftNames, setDraftNames] = useState<Record<number, string>>({});
  const [draftMedia, setDraftMedia] = useState<Record<number, SeriesMediaType>>({});
  const [savingReleaseId, setSavingReleaseId] = useState<number | null>(null);

  useBodyScrollLock(open);
  const { mounted, exiting } = useAnimatedMount(open, 150);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getSeriesStatus();
      setStatus(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load franchise status");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setEditingOldName(null);
      setLastResult(null);
      setError(null);
      return;
    }
    setTab("franchises");
    loadStatus();
    if (initialRenameSeries) {
      setEditingOldName(initialRenameSeries);
      setRenameValue(initialRenameSeries);
      const matched = items.find((i) => i.series?.name === initialRenameSeries);
      setRenameMediaType(matched?.series?.media_type ?? "other");
    }
  }, [open, initialRenameSeries, items, loadStatus]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const franchiseOptions = useMemo(
    () => (status?.series ?? []).map((s) => s.name),
    [status?.series],
  );

  const filteredReleases = useMemo(() => {
    const q = releaseQuery.trim().toLowerCase();
    const seen = new Set<number>();
    const unique: ReleaseSummary[] = [];
    for (const item of items) {
      if (seen.has(item.release_id)) continue;
      seen.add(item.release_id);
      if (q) {
        const hay = [
          item.title,
          ...extractCleanArtists(item.artists),
          item.series?.name || "",
          ...item.styles,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }
      unique.push(item);
    }
    return unique.sort((a, b) => a.title.localeCompare(b.title));
  }, [items, releaseQuery]);

  if (!mounted) return null;

  const handleAutoTag = async (mode: "untagged" | "retag_ai") => {
    setAutoTagging(true);
    setError(null);
    setLastResult(null);
    try {
      const result = await api.autoTagSeries(mode);
      setLastResult(result);
      await loadStatus();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auto-tagging failed");
    } finally {
      setAutoTagging(false);
    }
  };

  const handleSaveRename = async (oldName: string, newName: string, mediaType: SeriesMediaType) => {
    setRenaming(true);
    setError(null);
    try {
      await api.renameSeries({
        old_name: oldName,
        new_name: newName.trim(),
        media_type: newName.trim() ? mediaType : null,
      });
      setEditingOldName(null);
      await loadStatus();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update franchise");
    } finally {
      setRenaming(false);
    }
  };

  const handleSaveReleaseTag = async (
    releaseId: number,
    seriesName: string | null,
    mediaType: SeriesMediaType,
  ) => {
    setSavingReleaseId(releaseId);
    setError(null);
    try {
      await api.setReleaseSeries(releaseId, {
        series_name: seriesName && seriesName.trim() ? seriesName.trim() : null,
        media_type: mediaType,
      });
      setDraftNames((prev) => {
        const next = { ...prev };
        delete next[releaseId];
        return next;
      });
      setDraftMedia((prev) => {
        const next = { ...prev };
        delete next[releaseId];
        return next;
      });
      await loadStatus();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save franchise tag");
    } finally {
      setSavingReleaseId(null);
    }
  };

  const primaryLabel =
    status && status.tagged_count === 0 ? "Auto-Tag Collection (AI)" : "Auto-Tag Untagged (AI)";

  return (
    <div
      aria-hidden={exiting || undefined}
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${
        exiting ? "pointer-events-none" : ""
      }`}
    >
      <div
        className={`fixed inset-0 bg-black/75 ${
          exiting ? "modal-backdrop-exit" : "modal-backdrop-enter"
        }`}
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Manage Franchises"
        className={`relative z-10 flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#222938] bg-[#0e121a] shadow-2xl ${
          exiting ? "modal-panel-exit" : "modal-panel-enter"
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#222938] bg-[#131720] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Layers className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-white">Franchise / Series Manager</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close franchise manager"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* AI Auto-Tag Bar */}
        <div className="space-y-2.5 border-b border-[#222938] bg-[#131720]/70 px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {status ? (
                <>
                  <span className="rounded-full bg-sky-500/15 px-2.5 py-0.5 font-mono text-sky-300 tabular-nums">
                    {status.tagged_count} tagged
                  </span>
                  <span className="rounded-full bg-[#1c2333] px-2.5 py-0.5 font-mono text-slate-300 tabular-nums">
                    {status.standalone_count} standalone
                  </span>
                  <span className="rounded-full bg-[#1c2333] px-2.5 py-0.5 font-mono text-amber-300 tabular-nums">
                    {status.untagged_count} untagged
                  </span>
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-emerald-300 tabular-nums">
                    {status.manual_count} manual
                  </span>
                </>
              ) : (
                <span className="text-slate-400">
                  {loading ? "Loading franchise stats..." : "—"}
                </span>
              )}
            </div>

            {status?.llm_configured ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={autoTagging || (status.untagged_count === 0 && status.tagged_count > 0)}
                  onClick={() => handleAutoTag("untagged")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {autoTagging ? "Tagging..." : primaryLabel}
                </button>
                <button
                  type="button"
                  disabled={autoTagging || status.total_releases === 0}
                  onClick={() => handleAutoTag("retag_ai")}
                  title="Re-classify AI-tagged and untagged records while preserving manual edits"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/40 hover:text-amber-300 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${autoTagging ? "animate-spin" : ""}`} />
                  Re-tag AI Entries
                </button>
              </div>
            ) : status ? (
              <span className="text-[11px] text-slate-400">
                Manual tagging works anytime. Set <code className="text-slate-300">LLM_ENV_FILE</code>{" "}
                or <code className="text-slate-300">LLM_API_KEY</code> to unlock AI auto-tagging.
              </span>
            ) : null}
          </div>

          {lastResult && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>
                Processed <strong>{lastResult.processed}</strong> releases: {lastResult.tagged}{" "}
                tagged into {lastResult.series_count} franchises, {lastResult.standalone} standalone
                {lastResult.skipped_manual > 0
                  ? `, ${lastResult.skipped_manual} manual kept`
                  : ""}
                .
              </span>
              {lastResult.usage.total_tokens !== null && (
                <span className="font-mono text-emerald-300/90 tabular-nums">
                  {lastResult.usage.total_tokens.toLocaleString()} tokens
                </span>
              )}
              {lastResult.usage.cost_usd !== null && (
                <span className="font-mono text-emerald-300/90 tabular-nums">
                  ({formatUsd(lastResult.usage.cost_usd)})
                </span>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-2 border-b border-[#222938] bg-[#0f131b] px-5 py-2">
          <button
            type="button"
            onClick={() => setTab("franchises")}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === "franchises"
                ? "bg-amber-500 text-slate-950"
                : "text-slate-400 hover:bg-[#1c2333] hover:text-white"
            }`}
          >
            Franchises ({status?.series.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab("releases")}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === "releases"
                ? "bg-amber-500 text-slate-950"
                : "text-slate-400 hover:bg-[#1c2333] hover:text-white"
            }`}
          >
            All Releases ({items.length})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {tab === "franchises" ? (
            loading && !status ? (
              <div className="py-12 text-center text-xs text-slate-400">Loading franchises...</div>
            ) : !status || status.series.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#2a3347] bg-[#131720]/60 py-14 text-center">
                <p className="text-sm text-slate-300">No franchises tagged yet.</p>
                <p className="mt-1 text-xs text-slate-500">
                  {status?.llm_configured
                    ? "Use Auto-Tag Collection (AI) above or tag records manually in the All Releases tab."
                    : "Switch to the All Releases tab to assign franchise tags manually."}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <datalist id="franchise-merge-options">
                  {franchiseOptions.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                {status.series.map((group) => {
                  const isEditing = editingOldName === group.name;
                  return (
                    <div
                      key={group.name}
                      className="rounded-xl border border-[#222938] bg-[#131720] px-4 py-3"
                    >
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleSaveRename(group.name, renameValue, renameMediaType);
                          }}
                          className="flex flex-wrap items-center gap-2"
                        >
                          <input
                            type="text"
                            list="franchise-merge-options"
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            placeholder="New or existing franchise name to merge..."
                            className="min-w-[200px] flex-1 rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                          />
                          <select
                            aria-label={`Media type for ${group.name}`}
                            value={renameMediaType}
                            onChange={(e) => setRenameMediaType(e.target.value as SeriesMediaType)}
                            className="rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-1.5 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                          >
                            {MEDIA_TYPES.map((mt) => (
                              <option key={mt.value} value={mt.value}>
                                {mt.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="submit"
                            disabled={renaming || !renameValue.trim()}
                            className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            disabled={renaming}
                            onClick={() => handleSaveRename(group.name, "", group.media_type)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            Clear Tag
                          </button>
                          <button
                            type="button"
                            disabled={renaming}
                            onClick={() => setEditingOldName(null)}
                            className="rounded-lg border border-[#2a3347] px-2.5 py-1.5 text-xs text-slate-300 hover:text-white"
                          >
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-white">{group.name}</span>
                            <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/20">
                              {mediaTypeLabel(group.media_type)}
                            </span>
                            <span className="rounded bg-[#1c2333] px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                              {group.count} record{group.count === 1 ? "" : "s"}
                            </span>
                            {group.manual_count > 0 && (
                              <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                {group.manual_count} manual
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {onFilterSeries && (
                              <button
                                type="button"
                                onClick={() => {
                                  onFilterSeries(group.name);
                                  onClose();
                                }}
                                className="rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-1 text-[11px] text-slate-200 hover:border-amber-500/40 hover:text-amber-300"
                              >
                                Filter
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditingOldName(group.name);
                                setRenameValue(group.name);
                                setRenameMediaType(group.media_type);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
                            >
                              <Pencil className="h-3 w-3" />
                              Rename / Merge
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={releaseQuery}
                  onChange={(e) => setReleaseQuery(e.target.value)}
                  placeholder="Filter releases by title, artist, or franchise..."
                  className="w-full rounded-xl border border-[#2a3347] bg-[#0f131b] py-2 pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />
              </div>
              <datalist id="franchise-release-options">
                {franchiseOptions.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <div className="space-y-2">
                {filteredReleases.map((item) => {
                  const rid = item.release_id;
                  const draftName =
                    rid in draftNames ? draftNames[rid] : (item.series?.name ?? "");
                  const draftType =
                    rid in draftMedia ? draftMedia[rid] : (item.series?.media_type ?? "other");
                  const isDirty =
                    draftName.trim() !== (item.series?.name ?? "") ||
                    (draftName.trim() !== "" &&
                      draftType !== (item.series?.media_type ?? "other"));
                  const busy = savingReleaseId === rid;
                  return (
                    <div
                      key={rid}
                      className="flex flex-wrap items-center gap-2.5 rounded-xl border border-[#222938] bg-[#131720] px-3 py-2.5"
                    >
                      <CoverArt
                        src={item.thumb || item.cover_image}
                        title={item.title}
                        className="h-9 w-9 shrink-0 rounded-md ring-1 ring-white/10"
                      />
                      <div className="min-w-[180px] flex-1">
                        <div className="truncate text-xs font-medium text-slate-100">
                          {item.title}
                        </div>
                        <div className="truncate text-[11px] text-slate-400">
                          {extractCleanArtists(item.artists).join(", ") || "Unknown Artist"}
                        </div>
                      </div>
                      <input
                        type="text"
                        list="franchise-release-options"
                        value={draftName}
                        onChange={(e) =>
                          setDraftNames((prev) => ({ ...prev, [rid]: e.target.value }))
                        }
                        placeholder="Standalone / franchise..."
                        aria-label={`Franchise for ${item.title}`}
                        className="w-44 rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                      />
                      <select
                        aria-label={`Media type for ${item.title}`}
                        value={draftType}
                        onChange={(e) =>
                          setDraftMedia((prev) => ({
                            ...prev,
                            [rid]: e.target.value as SeriesMediaType,
                          }))
                        }
                        className="rounded-lg border border-[#2a3347] bg-[#0f131b] px-2 py-1.5 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                      >
                        {MEDIA_TYPES.map((mt) => (
                          <option key={mt.value} value={mt.value}>
                            {mt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={busy || !isDirty}
                        onClick={() =>
                          handleSaveReleaseTag(rid, draftName.trim() || null, draftType)
                        }
                        className="rounded-lg bg-amber-500 px-2.5 py-1.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                      >
                        Save
                      </button>
                      {item.series && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSaveReleaseTag(rid, null, "other")}
                          className="rounded-lg border border-[#2a3347] px-2 py-1.5 text-[11px] text-slate-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
