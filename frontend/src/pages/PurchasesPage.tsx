import {
  Check,
  CheckCircle2,
  ClipboardList,
  Inbox,
  Loader2,
  Package,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CoverArt } from "../components/CoverArt";
import { MissingDatesTriage } from "../components/MissingDatesTriage";
import { OrdersPanel } from "../components/OrdersPanel";
import { ReceiptScannerPanel, isValidQueueResponse } from "../components/ReceiptScannerPanel";
import { api } from "../lib/api";
import { formatDateShort, formatUsd } from "../lib/format";
import {
  capturePageSnapshot,
  type PageSlideDirection,
  type PageTransitionHandle,
  type PageTransitionSnapshot,
  runPageTransition,
} from "../lib/pageTransition";
import { prepareTransitionFromElement } from "../lib/transitionOrigin";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { useSlidingPill } from "../lib/useSlidingPill";
import type {
  InboxItem,
  PreorderRecord,
  PurchasesSubTab,
  ReleaseSummary,
  ReleaseTransitionOrigin,
  TriageQueueStateResponse,
  TriageScope,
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
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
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
  onPrepareTransition,
  activeSubTab,
  onSelectSubTab,
}: PurchasesPageProps) {
  const mountedRef = useRef(true);
  const subTabStageRef = useRef<HTMLDivElement>(null);
  const subTabBodyRef = useRef<HTMLDivElement>(null);
  const pendingSubTabTransitionRef = useRef<PageTransitionSnapshot | null>(null);
  const activeSubTabTransitionRef = useRef<PageTransitionHandle | null>(null);
  const [internalSubTab, setInternalSubTab] = useState<PurchasesSubTab>("receipts");
  const [receiptScanScope, setReceiptScanScope] = useState<TriageScope>("missing_receipts");
  const [queueState, setQueueState] = useState<TriageQueueStateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const cancelSubTabTransition = useCallback(() => {
    pendingSubTabTransitionRef.current = null;
    if (activeSubTabTransitionRef.current) {
      const handle = activeSubTabTransitionRef.current;
      activeSubTabTransitionRef.current = null;
      handle.cancel();
    }
  }, []);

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
        : "";

  const selectSubTab = useCallback(
    (tab: PurchasesSubTab) => {
      if (
        tab !== currentSubTab &&
        !prefersReducedMotion() &&
        subTabStageRef.current &&
        subTabBodyRef.current
      ) {
        const dir: PageSlideDirection =
          SUBTAB_ORDER.indexOf(tab) > SUBTAB_ORDER.indexOf(currentSubTab) ? 1 : -1;
        const snap = capturePageSnapshot(subTabStageRef.current, subTabBodyRef.current, dir, {
          resetScroll: false,
        });
        cancelSubTabTransition();
        if (snap) {
          pendingSubTabTransitionRef.current = snap;
          setSubTabTrack({ tab, dir: "none" });
        }
      } else {
        cancelSubTabTransition();
      }
      if (onSelectSubTab) {
        onSelectSubTab(tab);
      } else {
        setInternalSubTab(tab);
      }
    },
    [currentSubTab, onSelectSubTab, cancelSubTabTransition],
  );

  useLayoutEffect(() => {
    if (
      pendingSubTabTransitionRef.current &&
      subTabStageRef.current &&
      subTabBodyRef.current
    ) {
      const snap = pendingSubTabTransitionRef.current;
      pendingSubTabTransitionRef.current = null;
      activeSubTabTransitionRef.current = runPageTransition(
        subTabStageRef.current,
        subTabBodyRef.current,
        snap,
        () => {
          activeSubTabTransitionRef.current = null;
        },
      );
      return;
    }
    if (activeSubTabTransitionRef.current) {
      cancelSubTabTransition();
    }
  }, [currentSubTab, cancelSubTabTransition]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelSubTabTransition();
    };
  }, [cancelSubTabTransition]);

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
    let active = true;
    const poll = () => {
      if (!active || document.hidden) return;
      void refreshQueue();
    };
    const timer = window.setInterval(poll, POLL_INTERVAL_MS);
    const onVisibility = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [queueState?.running, refreshQueue]);

  const handleConfirmInbox = async (item: InboxItem, cardEl: HTMLElement | null) => {
    if (item.hint.suggested_price_usd === null || !item.hint.suggested_retailer) {
      prepareTransitionFromElement(cardEl, item.release_id, onPrepareTransition);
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
  const pendingMatchesCount =
    (queueState?.matches.length ?? 0) + (queueState?.preorder_drafts?.length ?? 0);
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
    <div className="space-y-4 pb-8 sm:space-y-6">
      {error && (
        <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-4 py-3 text-xs text-[#f0b4ab]">
          {error}
        </div>
      )}

      {inbox.length > 0 && currentSubTab !== "triage" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-accent/25 border-l-2 border-l-accent bg-surface/65 px-4 py-2.5 text-xs text-ink">
          <span className="flex items-center gap-2 font-medium">
            <Inbox className="h-3.5 w-3.5 shrink-0 text-accent" />
            {inbox.length} newly synced {inbox.length === 1 ? "record" : "records"} missing
            purchase info
          </span>
          <button
            type="button"
            onClick={() => selectSubTab("triage")}
            className="rounded-[2px] bg-accent px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66]"
          >
            Open Triage
          </button>
        </div>
      )}

      {/* Sub-tab bar + flat hairline summary strip */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1.5 border-b border-ink/[0.12] sm:gap-4">
        <div
          ref={subTabPillRef}
          role="tablist"
          aria-label="Purchases sections"
          className="relative flex items-center gap-3.5 overflow-x-auto sm:gap-6"
        >
          {subTabPill.width > 0 && (
            <span
              aria-hidden="true"
              data-testid="purchases-subtab-pill"
              className="nav-pill-indicator pointer-events-none absolute bottom-0 left-0 h-[2px] bg-accent"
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
            className={`relative z-10 flex items-center gap-1.5 whitespace-nowrap pb-2 font-mono text-[10px] uppercase tracking-[0.03em] transition active:scale-[0.97] sm:pb-2.5 sm:text-[11px] sm:tracking-[0.05em] ${
              currentSubTab === "receipts"
                ? subTabPill.width > 0
                  ? "text-ink"
                  : "border-b-2 border-accent text-ink"
                : "text-muted hover:text-ink"
            }`}
          >
            <Sparkles className="hidden h-3.5 w-3.5 text-accent sm:block" />
            <span>Receipt Intake</span>
            {isQueueRunning ? (
              <Loader2 className="h-3 w-3 animate-spin text-accent" />
            ) : pendingMatchesCount > 0 ? (
              <span
                className={`ml-0.5 rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none tabular-nums ${
                  currentSubTab === "receipts"
                    ? "bg-accent text-canvas"
                    : "border border-accent/40 bg-accent/15 text-accent"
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
            className={`relative z-10 flex items-center gap-1.5 whitespace-nowrap pb-2 font-mono text-[10px] uppercase tracking-[0.03em] transition active:scale-[0.97] sm:pb-2.5 sm:text-[11px] sm:tracking-[0.05em] ${
              currentSubTab === "orders"
                ? subTabPill.width > 0
                  ? "text-ink"
                  : "border-b-2 border-accent text-ink"
                : "text-muted hover:text-ink"
            }`}
          >
            <Package className="hidden h-3.5 w-3.5 sm:block" />
            <span>
              Orders<span className="hidden sm:inline"> &amp; Pre-orders</span>
              <span className="sr-only sm:hidden"> &amp; Pre-orders</span>
            </span>
            {ordersBadgeCount > 0 && (
              <span
                className={`ml-0.5 rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none tabular-nums ${
                  currentSubTab === "orders"
                    ? "bg-accent text-canvas"
                    : "border border-ink/[0.15] bg-surface text-muted"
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
            className={`relative z-10 flex items-center gap-1.5 whitespace-nowrap pb-2 font-mono text-[10px] uppercase tracking-[0.03em] transition active:scale-[0.97] sm:pb-2.5 sm:text-[11px] sm:tracking-[0.05em] ${
              currentSubTab === "triage"
                ? subTabPill.width > 0
                  ? "text-ink"
                  : "border-b-2 border-accent text-ink"
                : "text-muted hover:text-ink"
            }`}
          >
            <ClipboardList className="hidden h-3.5 w-3.5 sm:block" />
            <span>Triage</span>
            {triageBadgeCount > 0 && (
              <span
                className={`ml-0.5 rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none tabular-nums ${
                  currentSubTab === "triage"
                    ? "bg-accent text-canvas"
                    : inbox.length > 0
                      ? "bg-accent text-canvas"
                      : "border border-ink/[0.15] bg-surface text-muted"
                }`}
              >
                {triageBadgeCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pb-2 font-mono text-[9.5px] uppercase tracking-[0.06em] text-dim tabular-nums sm:pb-2.5 sm:text-[10px]">
          {coverage && coverage.total_priced > 0 && (
            <span>
              Receipts{" "}
              <span className="text-muted">
                {coverage.with_receipt}/
                {Math.max(0, coverage.total_priced - (coverage.no_receipt ?? 0))}
              </span>
              {(coverage.no_receipt ?? 0) > 0 ? ` (${coverage.no_receipt} no receipt)` : ""}
            </span>
          )}
          {totalPriced > 0 && (
            <span>
              Dated{" "}
              <span className="text-muted">
                {datedCount}/{totalPriced}
              </span>
            </span>
          )}
          {activePreordersTotal > 0 && (
            <span className="text-accent">Active PO {formatUsd(activePreordersTotal)}</span>
          )}
        </div>
      </div>

      {/* Tab panels */}
      <div ref={subTabStageRef} data-testid="purchases-subtab-stage" className="relative">
        <div key={currentSubTab} ref={subTabBodyRef} className={subTabAnimClass}>
        {currentSubTab === "receipts" && (
          <div role="tabpanel" aria-label="Receipt Intake">
            <ReceiptScannerPanel
              releases={releases}
              retailers={retailers}
              queueState={queueState}
              scanScope={receiptScanScope}
              onScanScopeChange={setReceiptScanScope}
              onQueueStateChange={setQueueState}
              onRefreshQueue={refreshQueue}
              onRefreshCollection={onRefresh}
              onSelectRelease={onSelectRelease}
              onPrepareTransition={onPrepareTransition}
            />
          </div>
        )}

        {currentSubTab === "orders" && (
          <div role="tabpanel" aria-label="Orders and Pre-orders">
            <OrdersPanel
              preorders={preorders}
              unassigned={unassigned}
              releases={releases}
              retailers={retailers}
              onRefresh={onRefresh}
              onScanPreorderReceipt={() => {
                setReceiptScanScope("new_preorders");
                selectSubTab("receipts");
              }}
            />
          </div>
        )}

        {currentSubTab === "triage" && (
          <div role="tabpanel" aria-label="Triage" className="space-y-6">
            {inbox.length === 0 ? (
              <div className="flex items-center gap-2 border-y border-gain/25 border-l-2 border-l-gain bg-surface/55 px-4 py-2.5 text-xs text-gain">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  Purchase Inbox clear — all {totalPriced} records have purchase data.
                </span>
              </div>
            ) : (
              <section className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink/[0.12] pb-2">
                  <h2 className="flex items-center gap-2 font-serif text-lg font-medium text-ink">
                    <Inbox className="h-4 w-4 text-accent" />
                    Purchase Inbox ({inbox.length})
                  </h2>
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                    Synced releases missing a local purchase record
                  </span>
                </div>
                <div className="divide-y divide-ink/[0.08]">
                  {inbox.map((item) => (
                    <div
                      key={item.release_id}
                      data-release-card={item.release_id}
                      className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center"
                    >
                      <button
                        type="button"
                        aria-label={`Open ${item.title}`}
                        onClick={(e) => {
                          prepareTransitionFromElement(
                            e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                            item.release_id,
                            onPrepareTransition,
                          );
                          onSelectRelease(item.release_id);
                        }}
                        className="h-14 w-14 shrink-0 overflow-hidden rounded-[1.5px] ring-1 ring-ink/10 transition hover:ring-accent/55 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <div data-transition-cover className="h-full w-full">
                          <div data-transition-cover-media className="h-full w-full">
                            <CoverArt
                              src={item.cover_image}
                              title={item.title}
                              className="h-full w-full"
                            />
                          </div>
                        </div>
                      </button>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="truncate font-serif text-[15px] text-ink">
                          {item.title}
                        </div>
                        <div className="text-xs text-muted">
                          {item.artists.join(", ")} · Added {formatDateShort(item.date_added)}
                        </div>
                        {item.notes_text && (
                          <div className="border-l border-ink/[0.16] pl-2.5 text-[11px] italic text-muted">
                            Discogs note: “{item.notes_text}”
                          </div>
                        )}
                        {(item.hint.suggested_price_usd !== null ||
                          item.hint.suggested_retailer) && (
                          <div className="text-[11px] text-accent">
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
                          onClick={(e) => {
                            prepareTransitionFromElement(
                              e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                              item.release_id,
                              onPrepareTransition,
                            );
                            onSelectRelease(item.release_id);
                          }}
                          className="rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[11px] text-muted transition hover:border-ink/30 hover:text-ink"
                        >
                          Edit
                        </button>
                        {item.hint.suggested_price_usd !== null &&
                          item.hint.suggested_retailer && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) =>
                                handleConfirmInbox(
                                  item,
                                  e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66]"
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
              onPrepareTransition={onPrepareTransition}
              onDateSaved={() => {
                void refreshQueue();
              }}
            />
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
