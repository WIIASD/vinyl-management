import { Check, Layers, Pencil, RefreshCw, Search, Sparkles, Trash2, X } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { extractCleanArtists, formatUsd } from "../lib/format";
import { useHostedOpen } from "../lib/overlayHost";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import type {
  ReleaseSummary,
  SeriesAutoTagResponse,
  SeriesMediaType,
  SeriesStatusResponse,
} from "../types";
import { mediaTypeLabel } from "../lib/mediaType";
import { ConfirmDialog } from "./ConfirmDialog";
import { CoverArt } from "./CoverArt";
import { OverlayModal } from "./OverlayPrimitives";
export { mediaTypeLabel };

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

const SERIES_MODAL_EXIT_MS = 150;

export const SeriesManagerModal = memo(function SeriesManagerModal(
  props: SeriesManagerModalProps,
) {
  const { mounted } = useAnimatedMount(props.open, SERIES_MODAL_EXIT_MS);
  if (!mounted) return null;
  return <SeriesManagerModalContent {...props} />;
});

function SeriesManagerModalContent({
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
  const [savingAll, setSavingAll] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "retag_ai" }
    | { kind: "clear_group"; name: string; mediaType: SeriesMediaType; count: number }
    | null
  >(null);

  const active = useHostedOpen(open);

  // Saves refresh `items`; read them through a ref so a refresh doesn't re-run the open reset.
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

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
    if (!active) {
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
      const matched = itemsRef.current.find((i) => i.series?.name === initialRenameSeries);
      setRenameMediaType(matched?.series?.media_type ?? "other");
    }
  }, [active, initialRenameSeries, loadStatus]);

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

  const releaseDraft = useCallback(
    (item: ReleaseSummary) => {
      const rid = item.release_id;
      const name = rid in draftNames ? draftNames[rid] : (item.series?.name ?? "");
      const mediaType = rid in draftMedia ? draftMedia[rid] : (item.series?.media_type ?? "other");
      const dirty =
        name.trim() !== (item.series?.name ?? "") ||
        (name.trim() !== "" && mediaType !== (item.series?.media_type ?? "other"));
      return { name, mediaType, dirty };
    },
    [draftNames, draftMedia],
  );

  const pendingReleases = useMemo(() => {
    const seenPending = new Set<number>();
    return items.filter((item) => {
      if (seenPending.has(item.release_id)) return false;
      seenPending.add(item.release_id);
      return releaseDraft(item).dirty;
    });
  }, [items, releaseDraft]);

  const clearReleaseDrafts = (releaseIds: number[]) => {
    const drop = <T,>(prev: Record<number, T>) => {
      const next = { ...prev };
      for (const rid of releaseIds) delete next[rid];
      return next;
    };
    setDraftNames(drop);
    setDraftMedia(drop);
  };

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
      clearReleaseDrafts([releaseId]);
      await loadStatus();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save franchise tag");
    } finally {
      setSavingReleaseId(null);
    }
  };

  const handleSaveAllReleaseTags = async () => {
    const pending = pendingReleases.map((item) => ({
      releaseId: item.release_id,
      ...releaseDraft(item),
    }));
    if (pending.length === 0) return;
    setSavingAll(true);
    setError(null);
    const saved: number[] = [];
    let firstError: string | null = null;
    try {
      for (const { releaseId, name, mediaType } of pending) {
        try {
          await api.setReleaseSeries(releaseId, {
            series_name: name.trim() || null,
            media_type: mediaType,
          });
          saved.push(releaseId);
        } catch (err) {
          firstError ??= err instanceof Error ? err.message : "Failed to save franchise tag";
        }
      }
      clearReleaseDrafts(saved);
      if (saved.length > 0) {
        await loadStatus();
        onRefresh();
      }
      if (firstError) {
        setError(`Saved ${saved.length} of ${pending.length}. ${firstError}`);
      }
    } finally {
      setSavingAll(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    if (confirmAction.kind === "retag_ai") {
      await handleAutoTag("retag_ai");
    } else {
      await handleSaveRename(confirmAction.name, "", confirmAction.mediaType);
    }
    setConfirmAction(null);
  };

  const nonManualCount = status ? Math.max(0, status.total_releases - status.manual_count) : 0;
  const manualKeptCount = status?.manual_count ?? 0;

  const primaryLabel =
    status && status.tagged_count === 0 ? "Auto-Tag Collection (AI)" : "Auto-Tag Untagged (AI)";

  const confirmDialogNode = (
    <ConfirmDialog
      open={confirmAction !== null}
      title={
        confirmAction?.kind === "retag_ai"
          ? "Re-tag AI Entries?"
          : "Clear Franchise Tag?"
      }
      description={
        confirmAction?.kind === "retag_ai"
          ? `This will re-classify ${nonManualCount} AI-tagged or untagged release${nonManualCount === 1 ? "" : "s"} with AI${manualKeptCount > 0 ? ` (${manualKeptCount} manual tag${manualKeptCount === 1 ? "" : "s"} will be preserved)` : ""}.`
          : confirmAction
            ? `This will remove the "${confirmAction.name}" franchise tag from ${confirmAction.count} release${confirmAction.count === 1 ? "" : "s"}.`
            : ""
      }
      confirmLabel={confirmAction?.kind === "retag_ai" ? "Re-tag AI" : "Clear Tag"}
      danger
      busy={autoTagging || renaming}
      onConfirm={() => void handleConfirmAction()}
      onCancel={() => {
        if (!autoTagging && !renaming) setConfirmAction(null);
      }}
    />
  );

  return (
    <OverlayModal
      open={open}
      onClose={onClose}
      exitMs={SERIES_MODAL_EXIT_MS}
      zIndexClass="z-50"
      lockBodyScroll
      focusEnabled={!confirmAction}
      canCloseOnEscape={!confirmAction}
      canCloseOnBackdrop={!confirmAction}
      ariaLabel="Manage Franchises"
      panelClassName="relative z-10 flex max-h-[88dvh] w-full max-w-4xl flex-col overflow-hidden rounded-[3px] border border-ink/[0.15] bg-surface shadow-[0_24px_60px_rgba(0,0,0,0.72)]"
      siblings={confirmDialogNode}
    >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-ink/[0.12] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Layers className="h-4 w-4 text-accent" />
            <h2 className="font-serif text-lg font-medium text-ink">Franchise / Series Manager</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close franchise manager"
            className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* AI Auto-Tag Bar */}
        <div className="space-y-2.5 border-b border-ink/[0.12] bg-canvas-deep/65 px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] uppercase tracking-[0.06em]">
              {status ? (
                <>
                  <span className="text-[#89b4c4] tabular-nums">
                    {status.tagged_count} tagged
                  </span>
                  <span className="text-muted tabular-nums">
                    {status.standalone_count} standalone
                  </span>
                  <span className="text-accent tabular-nums">
                    {status.untagged_count} untagged
                  </span>
                  <span className="text-gain tabular-nums">
                    {status.manual_count} manual
                  </span>
                </>
              ) : (
                <span className="text-muted">
                  {loading ? "Loading franchise stats..." : "—"}
                </span>
              )}
            </div>

            {status?.llm_configured ? (
              <div className="flex flex-wrap items-center gap-2">
                {status.llm_model && (
                  <span
                    data-testid="series-ai-model-pill"
                    title={`Active model: ${status.llm_model}`}
                    className="rounded-[2px] border border-ink/[0.14] bg-surface px-2 py-1 font-mono text-[10px] text-muted"
                  >
                    Model: {status.llm_model}
                  </span>
                )}
                <button
                  type="button"
                  disabled={autoTagging || (status.untagged_count === 0 && status.tagged_count > 0)}
                  onClick={() => handleAutoTag("untagged")}
                  className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {autoTagging ? "Tagging..." : primaryLabel}
                </button>
                <button
                  type="button"
                  disabled={autoTagging || status.total_releases === 0}
                  onClick={() => setConfirmAction({ kind: "retag_ai" })}
                  title="Re-classify AI-tagged and untagged records while preserving manual edits"
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[11px] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${autoTagging ? "animate-spin" : ""}`} />
                  Re-tag AI Entries
                </button>
              </div>
            ) : status ? (
              <span className="text-[11px] text-muted">
                Manual tagging works anytime. Set <code className="text-ink">LLM_API_KEY</code>{" "}
                or <code className="text-ink">LLM_ENV_FILE</code> (check{" "}
                <span className="text-ink/90">Settings → Integrations</span>) to unlock AI
                auto-tagging.
              </span>
            ) : null}
          </div>

          {lastResult && (
            <div className="flex flex-wrap items-center gap-2 rounded-[2px] border border-gain/30 border-l-2 border-l-gain bg-gain/10 px-3 py-2 text-[11px] text-[#c5e5cf]">
              <Check className="h-3.5 w-3.5 shrink-0 text-gain" />
              <span>
                Processed <strong>{lastResult.processed}</strong> releases: {lastResult.tagged}{" "}
                tagged into {lastResult.series_count} franchises, {lastResult.standalone} standalone
                {lastResult.skipped_manual > 0
                  ? `, ${lastResult.skipped_manual} manual kept`
                  : ""}
                .
              </span>
              {lastResult.usage.total_tokens !== null && (
                <span className="font-mono text-gain tabular-nums">
                  {lastResult.usage.total_tokens.toLocaleString()} tokens
                </span>
              )}
              {lastResult.usage.cost_usd !== null && (
                <span className="font-mono text-gain tabular-nums">
                  ({formatUsd(lastResult.usage.cost_usd)})
                </span>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3 py-2 text-xs text-[#f0b4ab]">
              {error}
            </div>
          )}
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-5 border-b border-ink/[0.12] px-5 pt-2.5">
          <button
            type="button"
            onClick={() => setTab("franchises")}
            className={`border-b-2 pb-2 font-mono text-[11px] uppercase tracking-[0.06em] transition ${
              tab === "franchises"
                ? "border-accent text-ink"
                : "border-transparent text-muted hover:text-ink"
            }`}
          >
            Franchises ({status?.series.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab("releases")}
            className={`border-b-2 pb-2 font-mono text-[11px] uppercase tracking-[0.06em] transition ${
              tab === "releases"
                ? "border-accent text-ink"
                : "border-transparent text-muted hover:text-ink"
            }`}
          >
            All Releases ({items.length})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {tab === "franchises" ? (
            loading && !status ? (
              <div className="py-12 text-center text-xs text-muted">Loading franchises...</div>
            ) : !status || status.series.length === 0 ? (
              <div className="my-2 rounded-[2px] border border-dashed border-ink/[0.18] py-14 text-center">
                <p className="font-serif text-base text-ink">No franchises tagged yet.</p>
                <p className="mt-1 text-xs text-dim">
                  {status?.llm_configured
                    ? "Use Auto-Tag Collection (AI) above or tag records manually in the All Releases tab."
                    : "Switch to the All Releases tab to assign franchise tags manually."}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-ink/[0.08]">
                <datalist id="franchise-merge-options">
                  {franchiseOptions.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                {status.series.map((group) => {
                  const isEditing = editingOldName === group.name;
                  return (
                    <div key={group.name} className="py-3">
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
                            className="min-w-[200px] flex-1 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                          />
                          <select
                            aria-label={`Media type for ${group.name}`}
                            value={renameMediaType}
                            onChange={(e) => setRenameMediaType(e.target.value as SeriesMediaType)}
                            className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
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
                            className="rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            disabled={renaming}
                            onClick={() =>
                              setConfirmAction({
                                kind: "clear_group",
                                name: group.name,
                                mediaType: group.media_type,
                                count: group.count,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-[2px] border border-loss/40 bg-loss/10 px-2.5 py-1.5 font-mono text-[11px] text-loss transition hover:bg-loss/20 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            Clear Tag
                          </button>
                          <button
                            type="button"
                            disabled={renaming}
                            onClick={() => setEditingOldName(null)}
                            className="rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[11px] text-muted transition hover:text-ink"
                          >
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <span className="font-serif text-[15px] text-ink">{group.name}</span>
                            <span className="rounded-[2px] border border-[#89b4c4]/30 bg-[#89b4c4]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#89b4c4]">
                              {mediaTypeLabel(group.media_type)}
                            </span>
                            <span className="font-mono text-[10px] text-muted tabular-nums">
                              {group.count} record{group.count === 1 ? "" : "s"}
                            </span>
                            {group.manual_count > 0 && (
                              <span className="font-mono text-[10px] text-gain">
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
                                className="rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent"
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
                              className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-muted transition hover:border-accent/50 hover:text-accent"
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
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
                  <input
                    type="text"
                    value={releaseQuery}
                    onChange={(e) => setReleaseQuery(e.target.value)}
                    placeholder="Filter releases by title, artist, or franchise..."
                    className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep py-2 pl-9 pr-3 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={savingAll || savingReleaseId !== null || pendingReleases.length === 0}
                  onClick={handleSaveAllReleaseTags}
                  className="shrink-0 rounded-[2px] bg-accent px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
                >
                  {savingAll
                    ? "Saving..."
                    : pendingReleases.length > 0
                      ? `Save all (${pendingReleases.length})`
                      : "Save all"}
                </button>
              </div>
              <datalist id="franchise-release-options">
                {franchiseOptions.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <div className="divide-y divide-ink/[0.08]">
                {filteredReleases.map((item) => {
                  const rid = item.release_id;
                  const {
                    name: draftName,
                    mediaType: draftType,
                    dirty: isDirty,
                  } = releaseDraft(item);
                  const busy = savingAll || savingReleaseId === rid;
                  return (
                    <div
                      key={rid}
                      className="flex flex-wrap items-center gap-2.5 py-2.5"
                    >
                      <CoverArt
                        src={item.thumb || item.cover_image}
                        title={item.title}
                        className="h-9 w-9 shrink-0 rounded-[1.5px] ring-1 ring-ink/10"
                      />
                      <div className="min-w-[180px] flex-1">
                        <div className="truncate font-serif text-[13px] text-ink">
                          {item.title}
                        </div>
                        <div className="truncate text-[11px] text-muted">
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
                        className="w-44 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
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
                        className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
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
                        className="rounded-[2px] bg-accent px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
                      >
                        Save
                      </button>
                      {item.series && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSaveReleaseTag(rid, null, "other")}
                          className="rounded-[2px] border border-ink/[0.16] px-2 py-1.5 font-mono text-[10px] text-muted transition hover:border-loss/50 hover:text-loss disabled:opacity-40"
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
    </OverlayModal>
  );
}
