import { Check, ImagePlus, RotateCcw, Search, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { OverlayHostProvider } from "../lib/overlayHost";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import type { CoverCandidate, ReleaseSummary } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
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
  const [confirmAcceptAllOpen, setConfirmAcceptAllOpen] = useState(false);
  const [pickerItem, setPickerItem] = useState<ReleaseSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const { mounted, exiting, active } = useAnimatedMount(open, 150);
  useBodyScrollLock(active);
  useDialogFocus(active && !pickerItem && !confirmAcceptAllOpen, dialogRef);

  useEffect(() => {
    if (!active) {
      stopRef.current = true;
      setScanning(false);
      setPickerItem(null);
      setConfirmAcceptAllOpen(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pickerItem && !confirmAcceptAllOpen) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, pickerItem, confirmAcceptAllOpen, onClose]);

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

  const sampleSafeTitles = safeMatches
    .slice(0, 4)
    .map(({ item }) => item.title)
    .join(", ");
  const remainingSafeCount = Math.max(0, safeMatches.length - 4);
  const acceptAllDescription = `Apply high-confidence replacement covers to ${safeMatches.length} release${safeMatches.length === 1 ? "" : "s"}: ${sampleSafeTitles}${remainingSafeCount > 0 ? ` + ${remainingSafeCount} more` : ""}.`;

  const modalNode = (
    <div
      aria-hidden={exiting || undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget && !exiting && !pickerItem) onClose();
      }}
      className={`fixed inset-0 z-[55] flex items-center justify-center bg-[#0c0a08]/80 p-4 ${
        exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter"
      }`}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Bulk Cover Audit"
        tabIndex={-1}
        className={`drawer-panel flex max-h-[90dvh] w-full max-w-5xl flex-col overflow-hidden rounded-[3px] border border-ink/[0.15] bg-surface shadow-[0_24px_60px_rgba(0,0,0,0.72)] focus:outline-none ${
          exiting ? "modal-panel-exit" : "modal-panel-enter"
        }`}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.12] px-5 py-4">
          <div>
            <h3 className="flex items-center gap-2 font-serif text-lg font-medium text-ink">
              <ImagePlus className="h-4 w-4 text-accent" />
              Bulk Cover Audit
            </h3>
            <p className="mt-0.5 text-xs text-muted">
              Audit Discogs covers, scan iTunes/Deezer/Master, and upgrade side-by-side.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Bulk Cover Audit"
            className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Summary & Controls */}
        <div className="space-y-3 border-b border-ink/[0.12] bg-canvas-deep/65 px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-3 font-mono text-[10px] uppercase tracking-[0.06em]">
              <span className="text-accent">
                Flagged: <strong className="tabular-nums">{summary.flagged}</strong>
              </span>
              <span className="text-gain">
                Upgraded: <strong className="tabular-nums">{summary.upgraded}</strong>
              </span>
              <span className="text-[#89b4c4]">
                Vinyl-Exclusive Clues: <strong className="tabular-nums">{summary.exclusive}</strong>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {scanning ? (
                <button
                  type="button"
                  onClick={handleStopScan}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-loss/45 bg-loss/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-loss"
                >
                  <Square className="h-3 w-3 fill-loss" />
                  Stop ({scanProgress.current}/{scanProgress.total})
                </button>
              ) : (
                <button
                  type="button"
                  disabled={visibleItems.length === 0 || tab === "upgraded"}
                  onClick={handleScanVisible}
                  className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
                >
                  <Search className="h-3.5 w-3.5" />
                  Scan Visible
                </button>
              )}
              {safeMatches.length > 0 && (
                <button
                  type="button"
                  disabled={batchBusy || scanning}
                  onClick={() => setConfirmAcceptAllOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-gain/45 bg-gain/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-gain transition hover:bg-gain/20 disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  {batchBusy
                    ? "Applying..."
                    : `Accept All Safe (${safeMatches.length})`}
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-4 border-t border-ink/[0.08] pt-2.5">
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
                className={`border-b-2 pb-1 font-mono text-[11px] uppercase tracking-[0.05em] transition ${
                  tab === key
                    ? "border-accent text-ink"
                    : "border-transparent text-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="mx-5 mt-3 rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2 text-xs text-[#f0b4ab]">
            {error}
          </div>
        )}

        {/* List */}
        <div className="flex-1 divide-y divide-ink/[0.08] overflow-y-auto overscroll-contain px-5 py-2">
          {visibleItems.length === 0 ? (
            <p className="my-4 rounded-[2px] border border-dashed border-ink/[0.16] py-12 text-center text-xs text-dim">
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
                  className="flex flex-col gap-3 py-3.5 lg:flex-row lg:items-center"
                >
                  {/* Side-by-side thumbs */}
                  <div className="flex shrink-0 items-center gap-2.5">
                    <div className="text-center">
                      <CoverArt
                        src={isUpgraded ? item.discogs_cover_image : item.cover_image}
                        title={item.title}
                        className="h-16 w-16 rounded-[1.5px] ring-1 ring-ink/10"
                      />
                      <span className="mt-1 block font-mono text-[9px] uppercase text-dim">Discogs</span>
                    </div>
                    {isUpgraded ? (
                      <div className="text-center">
                        <CoverArt
                          src={item.cover_image}
                          title={`${item.title} upgraded`}
                          className="h-16 w-16 rounded-[1.5px] ring-1 ring-gain/60"
                        />
                        <span className="mt-1 block font-mono text-[9px] uppercase text-gain">
                          {item.cover_source}
                        </span>
                      </div>
                    ) : match ? (
                      <div className="text-center">
                        <CoverArt
                          src={match.preview_url}
                          title={match.title}
                          className="h-16 w-16 rounded-[1.5px] ring-1 ring-accent/60"
                        />
                        <span className="mt-1 block font-mono text-[9px] text-accent">
                          {Math.round(match.score * 100)}% {match.storefront || match.source}
                        </span>
                      </div>
                    ) : (
                      <div className="flex h-16 w-16 items-center justify-center rounded-[1.5px] border border-dashed border-ink/[0.16] text-center font-mono text-[9px] text-dim">
                        {scanned ? "No match" : "Pending"}
                      </div>
                    )}
                  </div>

                  {/* Metadata */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="truncate font-serif text-[15px] text-ink">{item.title}</div>
                    <div className="truncate font-mono text-[10px] text-muted">
                      {item.artists.join(", ") || "Unknown Artist"} · #{item.release_id}
                    </div>
                    <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                      {audit?.issues.map((issue) => (
                        <span
                          key={issue}
                          className="rounded-[2px] border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-accent"
                        >
                          {issueText(issue, audit.discogs_width, audit.discogs_height)}
                        </span>
                      ))}
                      {audit?.likely_vinyl_exclusive && (
                        <span
                          title={audit.vinyl_exclusive_reasons.join(" · ")}
                          className="rounded-[2px] border border-[#89b4c4]/30 bg-[#89b4c4]/10 px-1.5 py-0.5 text-[#89b4c4]"
                        >
                          Vinyl-exclusive clue
                        </span>
                      )}
                      {match && !isUpgraded && (
                        <span className="truncate font-sans text-dim">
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
                        className="inline-flex items-center gap-1 rounded-[2px] bg-gain px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#97cfa8] disabled:opacity-40"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {isBusy ? "Saving..." : "Accept"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setPickerItem(item)}
                      className="rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[11px] text-ink/90 transition hover:border-accent/50 hover:text-accent"
                    >
                      Pick / Custom
                    </button>
                    {isUpgraded && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleReset(item)}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[11px] text-muted transition hover:border-loss/50 hover:text-loss disabled:opacity-40"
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
    </div>
  );

  return (
    <OverlayHostProvider active={active}>
      {typeof document !== "undefined" ? createPortal(modalNode, document.body) : modalNode}
      <CoverPickerModal
        open={pickerItem !== null}
        release={pickerItem}
        onUpdated={onRefresh}
        onClose={() => setPickerItem(null)}
      />
      <ConfirmDialog
        open={confirmAcceptAllOpen}
        title={`Apply ${safeMatches.length} Safe Cover${safeMatches.length === 1 ? "" : "s"}?`}
        description={acceptAllDescription}
        confirmLabel={`Apply ${safeMatches.length}`}
        danger
        busy={batchBusy}
        onConfirm={async () => {
          await handleAcceptAllSafe();
          setConfirmAcceptAllOpen(false);
        }}
        onCancel={() => {
          if (!batchBusy) setConfirmAcceptAllOpen(false);
        }}
      />
    </OverlayHostProvider>
  );
}
