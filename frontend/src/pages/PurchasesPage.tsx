import {
  Check,
  CheckCircle2,
  ClipboardList,
  Inbox,
  Loader2,
  Package,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoverArt } from "../components/CoverArt";
import { MissingDatesTriage } from "../components/MissingDatesTriage";
import { OrdersPanel } from "../components/OrdersPanel";
import { ReceiptScannerPanel, isValidQueueResponse } from "../components/ReceiptScannerPanel";
import { api } from "../lib/api";
import { formatDateShort, formatUsd } from "../lib/format";
import { useSlidingPill } from "../lib/useSlidingPill";
import type {
  InboxItem,
  PreorderRecord,
  PurchasesSubTab,
  ReleaseSummary,
  TriageQueueStateResponse,
  UnassignedRecord,
} from "../types";

interface PurchasesPageProps {
  inbox: InboxItem[];
  preorders: PreorderRecord[];
  unassigned: UnassignedRecord[];
  releases: ReleaseSummary[];
  retailers: string[];
  onRefresh: () => void;
  onSelectRelease: (releaseId: number) => void;
  activeSubTab?: PurchasesSubTab;
  onSelectSubTab?: (tab: PurchasesSubTab) => void;
}

const POLL_INTERVAL_MS = 1500;
const SUBTAB_ORDER: PurchasesSubTab[] = ["receipts", "orders", "triage"];

export function PurchasesPage({
  inbox,
  preorders,
  unassigned,
  releases,
  retailers,
  onRefresh,
  onSelectRelease,
  activeSubTab,
  onSelectSubTab,
}: PurchasesPageProps) {
  const mountedRef = useRef(true);
  const [internalSubTab, setInternalSubTab] = useState<PurchasesSubTab>("receipts");
  const [queueState, setQueueState] = useState<TriageQueueStateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const currentSubTab = activeSubTab ?? internalSubTab;
  const [subTabTrack, setSubTabTrack] = useState<{
    tab: PurchasesSubTab;
    dir: "left" | "right" | "none";
  }>({ tab: currentSubTab, dir: "none" });
  if (subTabTrack.tab !== currentSubTab) {
    const prevIdx = SUBTAB_ORDER.indexOf(subTabTrack.tab);
    const nextIdx = SUBTAB_ORDER.indexOf(currentSubTab);
    setSubTabTrack({ tab: currentSubTab, dir: nextIdx > prevIdx ? "right" : "left" });
  }
  const subTabAnimClass =
    subTabTrack.dir === "right"
      ? "subtab-enter-right"
      : subTabTrack.dir === "left"
        ? "subtab-enter-left"
        : "subtab-enter";

  const selectSubTab = useCallback(
    (tab: PurchasesSubTab) => {
      if (onSelectSubTab) {
        onSelectSubTab(tab);
      } else {
        setInternalSubTab(tab);
      }
    },
    [onSelectSubTab],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshQueue = useCallback(async () => {
    try {
      const res = await api.getTriageQueue();
      if (!mountedRef.current || !isValidQueueResponse(res)) return;
      setQueueState(res);
    } catch {
      // Silently ignore initial/poll failures so other Purchases tabs remain usable
    }
  }, []);

  useEffect(() => {
    void refreshQueue();
  }, [refreshQueue]);

  useEffect(() => {
    if (!queueState?.running) return;
    const timer = window.setInterval(() => {
      void refreshQueue();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [queueState?.running, refreshQueue]);

  const handleConfirmInbox = async (item: InboxItem) => {
    if (item.hint.suggested_price_usd === null || !item.hint.suggested_retailer) {
      onSelectRelease(item.release_id);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.upsertPurchase(item.release_id, {
        price_usd: item.hint.suggested_price_usd,
        retailer: item.hint.suggested_retailer,
        currency: item.hint.detected_currency || "USD",
        original_amount: item.hint.detected_amount ?? item.hint.suggested_price_usd,
        notes: item.notes_text || null,
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save inbox item");
    } finally {
      setBusy(false);
    }
  };

  const { totalPriced, datedCount, missingDatesCount } = useMemo(() => {
    const priced = releases.filter((r) => r.purchase !== null);
    const missing = priced.filter((r) => !(r.purchase?.purchase_date ?? "").trim()).length;
    return {
      totalPriced: priced.length,
      datedCount: priced.length - missing,
      missingDatesCount: missing,
    };
  }, [releases]);

  const activePreorders = useMemo(
    () => preorders.filter((p) => p.status !== "arrived"),
    [preorders],
  );
  const activePreordersTotal = useMemo(
    () => activePreorders.reduce((acc, p) => acc + p.price_usd, 0),
    [activePreorders],
  );

  const ordersBadgeCount = activePreorders.length + unassigned.length;
  const triageBadgeCount = inbox.length + missingDatesCount;
  const pendingMatchesCount = queueState?.matches.length ?? 0;
  const isQueueRunning = Boolean(queueState?.running);
  const coverage = queueState?.coverage;
  const {
    containerRef: subTabPillRef,
    setItemRef: setSubTabItemRef,
    pill: subTabPill,
  } = useSlidingPill<PurchasesSubTab>(currentSubTab, [
    ordersBadgeCount,
    triageBadgeCount,
    pendingMatchesCount,
    isQueueRunning,
  ]);

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {inbox.length > 0 && currentSubTab !== "triage" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <span className="flex items-center gap-2 font-medium">
            <Inbox className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            {inbox.length} newly synced {inbox.length === 1 ? "record" : "records"} missing
            purchase info
          </span>
          <button
            type="button"
            onClick={() => selectSubTab("triage")}
            className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
          >
            Open Triage
          </button>
        </div>
      )}

      {/* Sub-tab bar + compact summary strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          ref={subTabPillRef}
          role="tablist"
          aria-label="Purchases sections"
          className="relative flex items-center gap-1 overflow-x-auto rounded-xl border border-[#222938] bg-[#131720] p-1"
        >
          {subTabPill.width > 0 && (
            <span
              aria-hidden="true"
              data-testid="purchases-subtab-pill"
              className="nav-pill-indicator pointer-events-none absolute inset-y-1 left-0 rounded-lg bg-amber-500 shadow-sm"
              style={{
                width: `${subTabPill.width}px`,
                transform: `translate3d(${subTabPill.left}px, 0, 0)`,
                transition: subTabPill.ready
                  ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), width 280ms cubic-bezier(0.32, 0.72, 0, 1)"
                  : "none",
              }}
            />
          )}
          <button
            ref={setSubTabItemRef("receipts")}
            type="button"
            role="tab"
            aria-selected={currentSubTab === "receipts"}
            onClick={() => selectSubTab("receipts")}
            className={`relative z-10 flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
              currentSubTab === "receipts"
                ? subTabPill.width > 0
                  ? "text-slate-950"
                  : "bg-amber-500 text-slate-950 shadow-sm"
                : "text-slate-300 hover:bg-[#1c2231] hover:text-white"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Receipt Intake</span>
            {isQueueRunning ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : pendingMatchesCount > 0 ? (
              <span
                className={`ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                  currentSubTab === "receipts"
                    ? "bg-slate-950 text-amber-400"
                    : "bg-amber-500 text-slate-950"
                }`}
              >
                {pendingMatchesCount}
              </span>
            ) : null}
          </button>

          <button
            ref={setSubTabItemRef("orders")}
            type="button"
            role="tab"
            aria-selected={currentSubTab === "orders"}
            onClick={() => selectSubTab("orders")}
            className={`relative z-10 flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
              currentSubTab === "orders"
                ? subTabPill.width > 0
                  ? "text-slate-950"
                  : "bg-amber-500 text-slate-950 shadow-sm"
                : "text-slate-300 hover:bg-[#1c2231] hover:text-white"
            }`}
          >
            <Package className="h-3.5 w-3.5" />
            <span>Preorders &amp; Unassigned</span>
            {ordersBadgeCount > 0 && (
              <span
                className={`ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                  currentSubTab === "orders"
                    ? "bg-slate-950 text-amber-400"
                    : "bg-[#222938] text-slate-200"
                }`}
              >
                {ordersBadgeCount}
              </span>
            )}
          </button>

          <button
            ref={setSubTabItemRef("triage")}
            type="button"
            role="tab"
            aria-selected={currentSubTab === "triage"}
            onClick={() => selectSubTab("triage")}
            className={`relative z-10 flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
              currentSubTab === "triage"
                ? subTabPill.width > 0
                  ? "text-slate-950"
                  : "bg-amber-500 text-slate-950 shadow-sm"
                : "text-slate-300 hover:bg-[#1c2231] hover:text-white"
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5" />
            <span>Triage</span>
            {triageBadgeCount > 0 && (
              <span
                className={`ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                  currentSubTab === "triage"
                    ? "bg-slate-950 text-amber-400"
                    : inbox.length > 0
                      ? "bg-amber-500 text-slate-950"
                      : "bg-[#222938] text-slate-200"
                }`}
              >
                {triageBadgeCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 font-mono tabular-nums">
          {coverage && coverage.total_priced > 0 && (
            <span>
              Receipts {coverage.with_receipt}/
              {Math.max(0, coverage.total_priced - (coverage.no_receipt ?? 0))}
              {(coverage.no_receipt ?? 0) > 0 ? ` (${coverage.no_receipt} no receipt)` : ""}
            </span>
          )}
          {totalPriced > 0 && (
            <span>
              Dated {datedCount}/{totalPriced}
            </span>
          )}
          {activePreordersTotal > 0 && (
            <span className="text-amber-300">Active PO {formatUsd(activePreordersTotal)}</span>
          )}
        </div>
      </div>

      {/* Tab panels */}
      <div key={currentSubTab} className={subTabAnimClass}>
      {currentSubTab === "receipts" && (
        <div role="tabpanel" aria-label="Receipt Intake">
          <ReceiptScannerPanel
            releases={releases}
            queueState={queueState}
            onQueueStateChange={setQueueState}
            onRefreshQueue={refreshQueue}
            onRefreshCollection={onRefresh}
            onSelectRelease={onSelectRelease}
          />
        </div>
      )}

      {currentSubTab === "orders" && (
        <div role="tabpanel" aria-label="Preorders and Unassigned">
          <OrdersPanel
            preorders={preorders}
            unassigned={unassigned}
            releases={releases}
            retailers={retailers}
            onRefresh={onRefresh}
          />
        </div>
      )}

      {currentSubTab === "triage" && (
        <div role="tabpanel" aria-label="Triage" className="space-y-4">
          {inbox.length === 0 ? (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-2.5 text-xs text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                Purchase Inbox clear — all {totalPriced} records have purchase data.
              </span>
            </div>
          ) : (
            <section className="rounded-2xl border border-[#222938] bg-[#131720] p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-semibold text-white">
                  <Inbox className="h-4 w-4 text-amber-400" />
                  Purchase Inbox ({inbox.length})
                </h2>
                <span className="text-xs text-slate-400">
                  Synced releases missing a local purchase record
                </span>
              </div>
              <div className="space-y-2.5">
                {inbox.map((item) => (
                  <div
                    key={item.release_id}
                    className="flex flex-col gap-3 rounded-xl border border-[#263044] bg-[#0f131b] p-3.5 sm:flex-row sm:items-center"
                  >
                    <CoverArt
                      src={item.cover_image}
                      title={item.title}
                      className="h-14 w-14 shrink-0 rounded-lg"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="truncate text-sm font-semibold text-white">{item.title}</div>
                      <div className="text-xs text-slate-400">
                        {item.artists.join(", ")} · Added {formatDateShort(item.date_added)}
                      </div>
                      {item.notes_text && (
                        <div className="rounded bg-[#131720] px-2 py-1 text-[11px] text-slate-300">
                          Discogs note: “{item.notes_text}”
                        </div>
                      )}
                      {(item.hint.suggested_price_usd !== null ||
                        item.hint.suggested_retailer) && (
                        <div className="text-[11px] text-amber-300">
                          Suggested:{" "}
                          <strong className="font-mono">
                            {item.hint.suggested_price_usd !== null
                              ? formatUsd(item.hint.suggested_price_usd)
                              : "?"}
                          </strong>{" "}
                          from <strong>{item.hint.suggested_retailer || "?"}</strong> (
                          {item.hint.confidence} confidence)
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectRelease(item.release_id)}
                        className="rounded-lg border border-[#2a3347] px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                      >
                        Edit
                      </button>
                      {item.hint.suggested_price_usd !== null &&
                        item.hint.suggested_retailer && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleConfirmInbox(item)}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Confirm
                          </button>
                        )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <MissingDatesTriage
            releases={releases}
            onRefresh={onRefresh}
            onSelectRelease={onSelectRelease}
            onDateSaved={() => {
              void refreshQueue();
            }}
          />
        </div>
      )}
      </div>
    </div>
  );
}
