import { Check, ImagePlus, RotateCcw, Search, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import type { CoverCandidate, ReleaseSummary } from "../types";
import { CoverArt } from "./CoverArt";
import { CoverPickerModal } from "./CoverPickerModal";

interface CoverAuditModalProps {
  open: boolean;
  items: ReleaseSummary[];
  onRefresh: () => void;
  onClose: () => void;
}

type AuditTab = "flagged" | "all_discogs" | "upgraded";

function issueText(issue: string, w: number | null, h: number | null): string {
  if (issue === "no_cover") return "Missing";
  if (issue === "non_square") return w && h ? `${w}×${h}` : "Non-square";
  if (issue === "low_res") return w && h ? `Low ${w}×${h}` : "Low res";
  return issue;
}

export function CoverAuditModal({
  open,
  items,
  onRefresh,
  onClose,
}: CoverAuditModalProps) {
  const [tab, setTab] = useState<AuditTab>("flagged");
  const [bestMatches, setBestMatches] = useState<Record<number, CoverCandidate | null>>({});
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ current: 0, total: 0 });
  const [busyId, setBusyId] = useState<number | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [pickerItem, setPickerItem] = useState<ReleaseSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef(false);

  useBodyScrollLock(open);
  const { mounted, exiting } = useAnimatedMount(open, 150);

  useEffect(() => {
    if (!open) {
      stopRef.current = true;
      setScanning(false);
      setPickerItem(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pickerItem) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, pickerItem, onClose]);

  const summary = useMemo(() => {
    let flagged = 0;
    let upgraded = 0;
    let exclusive = 0;
    for (const item of items) {
      if (item.cover_audit?.status === "flagged") flagged += 1;
      if (item.cover_audit?.status === "upgraded") upgraded += 1;
      if (item.cover_audit?.likely_vinyl_exclusive) exclusive += 1;
    }
    return { flagged, upgraded, exclusive };
  }, [items]);

  const visibleItems = useMemo(() => {
    if (tab === "flagged") return items.filter((i) => i.cover_audit?.status === "flagged");
    if (tab === "upgraded") return items.filter((i) => i.cover_audit?.status === "upgraded");
    return items.filter((i) => i.cover_audit?.status !== "upgraded");
  }, [items, tab]);

  const safeMatches = useMemo(
    () =>
      visibleItems
        .map((item) => ({ item, match: bestMatches[item.release_id] ?? null }))
        .filter(
          (row): row is { item: ReleaseSummary; match: CoverCandidate } =>
            row.match !== null &&
            row.match.score >= 0.72 &&
            !row.item.cover_audit?.likely_vinyl_exclusive &&
            row.item.cover_audit?.status !== "upgraded",
        ),
    [visibleItems, bestMatches],
  );

  if (!mounted) return null;

  const handleScanVisible = async () => {
    const queue = visibleItems.filter((i) => !(i.release_id in bestMatches));
    if (queue.length === 0) return;
    stopRef.current = false;
    setScanning(true);
    setError(null);
    setScanProgress({ current: 0, total: queue.length });

    for (let i = 0; i < queue.length; i += 1) {
      if (stopRef.current) break;
      const item = queue[i];
      try {
        const res = await api.getCoverCandidates(item.release_id);
        setBestMatches((prev) => ({
          ...prev,
          [item.release_id]: res.candidates[0] ?? null,
        }));
      } catch (err) {
        setError(
          err instanceof Error ? err.message : `Failed scanning ${item.title}`,
        );
      }
      setScanProgress({ current: i + 1, total: queue.length });
    }
    setScanning(false);
  };

  const handleStopScan = () => {
    stopRef.current = true;
  };

  const handleAccept = async (item: ReleaseSummary, match: CoverCandidate) => {
    setBusyId(item.release_id);
    setError(null);
    try {
      await api.applyCover(item.release_id, {
        source: match.source,
        source_url: match.source_url,
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply cover");
    } finally {
      setBusyId(null);
    }
  };

  const handleReset = async (item: ReleaseSummary) => {
    setBusyId(item.release_id);
    setError(null);
    try {
      await api.resetCover(item.release_id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset cover");
    } finally {
      setBusyId(null);
    }
  };

  const handleAcceptAllSafe = async () => {
    if (safeMatches.length === 0) return;
    setBatchBusy(true);
    setError(null);
    try {
      for (const { item, match } of safeMatches) {
        await api.applyCover(item.release_id, {
          source: match.source,
          source_url: match.source_url,
        });
      }
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed batch cover update");
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <div
      aria-hidden={exiting || undefined}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 ${
        exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter"
      }`}
    >
      <div
        className={`drawer-panel flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#2a3347] bg-[#131720] shadow-2xl ${
          exiting ? "modal-panel-exit" : "modal-panel-enter"
        }`}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222938] px-5 py-4">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-white">
              <ImagePlus className="h-4 w-4 text-amber-400" />
              Cover Art Studio
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Audit Discogs covers, scan iTunes/Deezer/Master, and upgrade side-by-side.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Cover Art Studio"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Summary & Controls */}
        <div className="space-y-3 border-b border-[#222938] bg-[#0f131b] px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2 text-[11px]">
              <span className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-amber-300">
                Flagged: <strong className="font-mono">{summary.flagged}</strong>
              </span>
              <span className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-emerald-300">
                Upgraded: <strong className="font-mono">{summary.upgraded}</strong>
              </span>
              <span className="rounded-lg border border-sky-500/35 bg-sky-500/10 px-2.5 py-1 text-sky-300">
                Vinyl-Exclusive Clues: <strong className="font-mono">{summary.exclusive}</strong>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {scanning ? (
                <button
                  type="button"
                  onClick={handleStopScan}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300"
                >
                  <Square className="h-3 w-3 fill-rose-300" />
                  Stop ({scanProgress.current}/{scanProgress.total})
                </button>
              ) : (
                <button
                  type="button"
                  disabled={visibleItems.length === 0 || tab === "upgraded"}
                  onClick={handleScanVisible}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                >
                  <Search className="h-3.5 w-3.5" />
                  Scan Visible
                </button>
              )}
              {safeMatches.length > 0 && (
                <button
                  type="button"
                  disabled={batchBusy || scanning}
                  onClick={handleAcceptAllSafe}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  {batchBusy
                    ? "Applying..."
                    : `Accept All Safe (${safeMatches.length})`}
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["flagged", `Needs Attention (${summary.flagged})`],
                ["all_discogs", `All Discogs (${items.length - summary.upgraded})`],
                ["upgraded", `Upgraded (${summary.upgraded})`],
              ] as Array<[AuditTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  tab === key
                    ? "bg-amber-500 text-slate-950"
                    : "border border-[#263044] bg-[#131720] text-slate-300 hover:border-amber-500/40"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="mx-5 mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {/* List */}
        <div className="flex-1 space-y-2.5 overflow-y-auto overscroll-contain p-5">
          {visibleItems.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#2a3347] py-12 text-center text-xs text-slate-400">
              No releases in this tab.
            </p>
          ) : (
            visibleItems.map((item) => {
              const audit = item.cover_audit;
              const match = bestMatches[item.release_id];
              const scanned = item.release_id in bestMatches;
              const isUpgraded = audit?.status === "upgraded";
              const isBusy = busyId === item.release_id;

              return (
                <div
                  key={item.release_id}
                  className="flex flex-col gap-3 rounded-xl border border-[#222938] bg-[#0f131b] p-3 lg:flex-row lg:items-center"
                >
                  {/* Side-by-side thumbs */}
                  <div className="flex shrink-0 items-center gap-2.5">
                    <div className="text-center">
                      <CoverArt
                        src={isUpgraded ? item.discogs_cover_image : item.cover_image}
                        title={item.title}
                        className="h-16 w-16 rounded-lg ring-1 ring-white/10"
                      />
                      <span className="mt-0.5 block text-[9px] text-slate-500">Discogs</span>
                    </div>
                    {isUpgraded ? (
                      <div className="text-center">
                        <CoverArt
                          src={item.cover_image}
                          title={`${item.title} upgraded`}
                          className="h-16 w-16 rounded-lg ring-1 ring-emerald-500/50"
                        />
                        <span className="mt-0.5 block text-[9px] text-emerald-400">
                          {item.cover_source}
                        </span>
                      </div>
                    ) : match ? (
                      <div className="text-center">
                        <CoverArt
                          src={match.preview_url}
                          title={match.title}
                          className="h-16 w-16 rounded-lg ring-1 ring-amber-500/50"
                        />
                        <span className="mt-0.5 block font-mono text-[9px] text-amber-300">
                          {Math.round(match.score * 100)}% {match.storefront || match.source}
                        </span>
                      </div>
                    ) : (
                      <div className="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-[#2a3347] text-center text-[9px] text-slate-500">
                        {scanned ? "No match" : "Not scanned"}
                      </div>
                    )}
                  </div>

                  {/* Metadata */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="truncate text-sm font-semibold text-white">{item.title}</div>
                    <div className="truncate text-xs text-slate-400">
                      {item.artists.join(", ") || "Unknown Artist"} · #{item.release_id}
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      {audit?.issues.map((issue) => (
                        <span
                          key={issue}
                          className="rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-300"
                        >
                          {issueText(issue, audit.discogs_width, audit.discogs_height)}
                        </span>
                      ))}
                      {audit?.likely_vinyl_exclusive && (
                        <span
                          title={audit.vinyl_exclusive_reasons.join(" · ")}
                          className="rounded bg-sky-500/15 px-1.5 py-0.5 font-medium text-sky-300"
                        >
                          Vinyl-exclusive clue
                        </span>
                      )}
                      {match && !isUpgraded && (
                        <span className="truncate text-slate-500">
                          Match: {match.title}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {!isUpgraded && match && (
                      <button
                        type="button"
                        disabled={isBusy || batchBusy}
                        onClick={() => handleAccept(item, match)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {isBusy ? "Saving..." : "Accept"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setPickerItem(item)}
                      className="rounded-lg border border-[#2a3347] px-2.5 py-1.5 text-xs text-slate-200 hover:border-amber-500/40 hover:text-amber-300"
                    >
                      Pick / Custom
                    </button>
                    {isUpgraded && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleReset(item)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#2a3347] px-2.5 py-1.5 text-xs text-slate-300 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      <CoverPickerModal
        open={pickerItem !== null}
        release={pickerItem}
        onUpdated={onRefresh}
        onClose={() => setPickerItem(null)}
      />
    </div>
  );
}
