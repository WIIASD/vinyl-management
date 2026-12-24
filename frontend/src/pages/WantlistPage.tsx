import {
  Bell,
  BellOff,
  BellRing,
  CheckCheck,
  ExternalLink,
  Flame,
  Grid3x3,
  List,
  PauseCircle,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CoverArt } from "../components/CoverArt";
import { WantlistDrawer } from "../components/WantlistDrawer";
import { api } from "../lib/api";
import { formatPct, formatRelativeTime, formatUsd } from "../lib/format";
import {
  getBrowserNotificationPermission,
  getBrowserNotificationsEnabled,
  isBrowserNotificationSupported,
  requestBrowserNotificationPermission,
  sendTestBrowserRestockNotification,
  setBrowserNotificationsEnabled,
} from "../lib/restockNotifications";
import {
  formatTrackedLowTooltip,
  type WantlistItemWithTracking,
  wantlistAlertLabel,
} from "../lib/wantlistHelpers";
import type {
  WantlistAlertRecord,
  WantlistMonitorStatus,
  WantlistPriority,
} from "../types";

interface WantlistPageProps {
  items: WantlistItemWithTracking[];
  alerts: WantlistAlertRecord[];
  monitorStatus: WantlistMonitorStatus | null;
  discogsConfigured: boolean;
  focusReleaseId?: number | null;
  onConsumeFocusReleaseId?: () => void;
  onTestRestockToast?: () => void;
  onRefresh: () => void;
  onRefreshAllPrices: (opts?: { silent?: boolean; only_unpriced?: boolean }) => void;
}

type FilterMode =
  | "ALL"
  | "DEALS"
  | "HIGH"
  | "IN_STOCK"
  | "OUT_OF_STOCK"
  | "DROPPED"
  | "HAS_TARGET";

type SortKey =
  | "best_deal"
  | "lowest_price"
  | "biggest_drop"
  | "num_for_sale"
  | "date_added"
  | "title"
  | "year";

const NEXT_PRIORITY: Record<WantlistPriority, WantlistPriority> = {
  normal: "high",
  high: "paused",
  paused: "normal",
};

function priorityBadge(priority: WantlistPriority): {
  label: string;
  className: string;
} {
  if (priority === "high") {
    return {
      label: "Grail",
      className: "border-accent/45 bg-accent/10 text-accent",
    };
  }
  if (priority === "paused") {
    return {
      label: "Paused",
      className: "border-ink/[0.14] bg-canvas-deep text-dim",
    };
  }
  return {
    label: "Normal",
    className: "border-ink/[0.14] bg-transparent text-muted",
  };
}

function alertTypeBadge(type: string): string {
  return wantlistAlertLabel(type);
}

function dealRatio(item: WantlistItemWithTracking): number {
  if (
    item.target_price_usd === null ||
    item.target_price_usd <= 0 ||
    item.lowest_price === null
  ) {
    return Number.POSITIVE_INFINITY;
  }
  return item.lowest_price / item.target_price_usd;
}

export function WantlistPage({
  items,
  alerts,
  monitorStatus,
  discogsConfigured,
  focusReleaseId,
  onConsumeFocusReleaseId,
  onTestRestockToast,
  onRefresh,
  onRefreshAllPrices,
}: WantlistPageProps) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("ALL");
  const [styleFilter, setStyleFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState<SortKey>("date_added");
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [removeTarget, setRemoveTarget] = useState<WantlistItemWithTracking | null>(null);
  const [checkingId, setCheckingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const browserNotifSupported = isBrowserNotificationSupported();
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | "unsupported">(
    () => getBrowserNotificationPermission(),
  );
  const [notifEnabled, setNotifEnabled] = useState<boolean>(() =>
    getBrowserNotificationsEnabled(),
  );

  useEffect(() => {
    if (focusReleaseId != null) {
      setSelectedId(focusReleaseId);
      onConsumeFocusReleaseId?.();
    }
  }, [focusReleaseId, onConsumeFocusReleaseId]);

  const handleToggleBrowserAlerts = async () => {
    if (notifEnabled) {
      setBrowserNotificationsEnabled(false);
      setNotifEnabled(false);
      return;
    }
    let perm = getBrowserNotificationPermission();
    if (perm !== "granted") {
      perm = await requestBrowserNotificationPermission();
    }
    setNotifPermission(perm);
    if (perm === "granted") {
      setBrowserNotificationsEnabled(true);
      setNotifEnabled(true);
    } else {
      setBrowserNotificationsEnabled(false);
      setNotifEnabled(false);
    }
  };

  const handleTestBrowserAlerts = () => {
    sendTestBrowserRestockNotification(() => onTestRestockToast?.());
    onTestRestockToast?.();
  };

  const handleCloseDrawer = useCallback(() => setSelectedId(null), []);

  const running = monitorStatus?.progress.running ?? false;
  const pct =
    running && monitorStatus?.progress.total
      ? Math.round((monitorStatus.progress.current / monitorStatus.progress.total) * 100)
      : 0;

  const activeAlerts = useMemo(
    () => alerts.filter((a) => !a.acknowledged),
    [alerts],
  );
  const allActiveRestocks = useMemo(
    () =>
      activeAlerts.length > 0 && activeAlerts.every((a) => a.alert_type === "back_in_stock"),
    [activeAlerts],
  );

  const styles = useMemo(() => {
    const s = new Set<string>();
    for (const item of items) item.styles.forEach((st) => s.add(st));
    return Array.from(s).sort();
  }, [items]);

  const kpis = useMemo(() => {
    const inStock = items.filter((i) => (i.num_for_sale ?? 0) > 0).length;
    const deals = items.filter((i) => i.is_target_hit).length;
    const highCount = items.filter((i) => i.priority === "high").length;
    return { inStock, deals, highCount };
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (styleFilter !== "ALL" && !item.styles.includes(styleFilter)) return false;
      if (filterMode === "DEALS" && !item.is_target_hit) return false;
      if (filterMode === "HIGH" && item.priority !== "high") return false;
      if (filterMode === "IN_STOCK" && (item.num_for_sale ?? 0) <= 0) return false;
      if (filterMode === "OUT_OF_STOCK" && (item.num_for_sale ?? 0) > 0) return false;
      if (filterMode === "DROPPED" && (item.price_delta_usd === null || item.price_delta_usd >= 0)) {
        return false;
      }
      if (filterMode === "HAS_TARGET" && item.target_price_usd === null) return false;
      if (q) {
        const hay =
          `${item.title} ${item.artists.join(" ")} ${item.styles.join(" ")} ${item.release_id} ${item.notes || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      switch (sortBy) {
        case "best_deal":
          return dealRatio(a) - dealRatio(b);
        case "lowest_price":
          return (
            (a.lowest_price ?? Number.POSITIVE_INFINITY) -
            (b.lowest_price ?? Number.POSITIVE_INFINITY)
          );
        case "biggest_drop":
          return (
            (a.price_delta_pct ?? Number.POSITIVE_INFINITY) -
            (b.price_delta_pct ?? Number.POSITIVE_INFINITY)
          );
        case "num_for_sale":
          return (b.num_for_sale ?? -1) - (a.num_for_sale ?? -1);
        case "title":
          return a.title.localeCompare(b.title);
        case "year":
          return (b.year ?? 0) - (a.year ?? 0);
        default:
          return (b.date_added || "").localeCompare(a.date_added || "");
      }
    });
    return list;
  }, [items, query, filterMode, styleFilter, sortBy]);

  const handleCyclePriority = async (item: WantlistItemWithTracking) => {
    setError(null);
    try {
      await api.updateWantlistWatch(item.release_id, {
        priority: NEXT_PRIORITY[item.priority],
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update priority");
    }
  };

  const handleCheckOne = async (releaseId: number) => {
    setCheckingId(releaseId);
    setError(null);
    try {
      await api.refreshWantlistItem(releaseId);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to check price");
    } finally {
      setCheckingId(null);
    }
  };

  const handleAck = async (alertId: number) => {
    setError(null);
    try {
      await api.ackWantlistAlert(alertId);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to dismiss alert");
    }
  };

  const handleAckAll = async () => {
    setError(null);
    try {
      await api.ackAllWantlistAlerts();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to dismiss alerts");
    }
  };

  const handleRemove = async () => {
    if (!removeTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteWantlistItem(removeTarget.release_id);
      setRemoveTarget(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove wantlist item");
      setRemoveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 pb-8">
      {error && (
        <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-4 py-3 text-xs text-[#f0b4ab]">
          {error}
        </div>
      )}

      {/* Flat hairline KPI strip */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-b border-ink/[0.12] pb-5 lg:grid-cols-5">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">Wanted</div>
          <div className="mt-1 font-serif text-3xl font-medium text-ink tabular-nums">
            {items.length}
          </div>
          <div className="font-mono text-[10px] text-muted tabular-nums">
            {monitorStatus?.priced_count ?? 0}/{items.length} priced
          </div>
        </div>
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">In Stock</div>
          <div className="mt-1 font-serif text-3xl font-medium text-[#89b4c4] tabular-nums">
            {kpis.inStock}
          </div>
          <div className="font-mono text-[10px] text-muted">Active Discogs listings</div>
        </div>
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">
            Target Hits
          </div>
          <div className="mt-1 font-serif text-3xl font-medium text-gain tabular-nums">
            {kpis.deals}
          </div>
          <div className="font-mono text-[10px] text-muted">At or below target</div>
        </div>
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">
            Grails (High)
          </div>
          <div className="mt-1 font-serif text-3xl font-medium text-accent tabular-nums">
            {kpis.highCount}
          </div>
          <div className="font-mono text-[10px] text-muted">
            Monitor {monitorStatus?.monitor_active ? "active" : "paused"}
          </div>
        </div>
        <div className="col-span-2 flex flex-col justify-between lg:col-span-1">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">
              Last Checked
            </div>
            <div className="mt-1 font-mono text-xs text-ink">
              {formatRelativeTime(monitorStatus?.last_checked_at)}
            </div>
          </div>
          <div className="mt-2 flex flex-col gap-1.5">
            <button
              type="button"
              disabled={running || !discogsConfigured}
              onClick={() => onRefreshAllPrices({ silent: false })}
              className="inline-flex items-center justify-center gap-1.5 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
              {running ? `Checking ${pct}%` : "Refresh Prices"}
            </button>
            {browserNotifSupported &&
              (notifPermission === "denied" ? (
                <button
                  type="button"
                  disabled
                  title="Browser notifications are blocked in your site settings."
                  className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-ink/[0.1] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-dim opacity-70"
                >
                  <BellOff className="h-3 w-3" />
                  Browser Alerts Blocked
                </button>
              ) : notifEnabled ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleToggleBrowserAlerts}
                    aria-label="Browser Alerts: On"
                    title="Browser alerts are on — click to turn off"
                    className="inline-flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-gain/40 bg-gain/10 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-gain transition hover:bg-gain/15"
                  >
                    <BellRing className="h-3 w-3 shrink-0" />
                    <span>Alerts: On</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleTestBrowserAlerts}
                    className="shrink-0 rounded-[2px] border border-ink/[0.16] px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-muted transition hover:border-accent/50 hover:text-ink"
                  >
                    Test
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleToggleBrowserAlerts}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-muted transition hover:border-accent/50 hover:text-ink"
                >
                  <Bell className="h-3 w-3" />
                  Enable Browser Alerts
                </button>
              ))}
          </div>
        </div>
      </div>

      {running && (
        <div className="border-l-2 border-accent bg-surface/65 px-4 py-3">
          <div className="mb-1.5 flex items-center justify-between text-xs text-ink">
            <span>{monitorStatus?.progress.message || "Checking wantlist prices..."}</span>
            <span className="font-mono text-accent tabular-nums">
              {monitorStatus?.progress.current}/{monitorStatus?.progress.total} ({pct}%)
            </span>
          </div>
          <div className="h-[2px] w-full overflow-hidden bg-ink/[0.12]">
            <div
              className="h-full bg-accent transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Quiet sage left-accented Active / Restock Alerts */}
      {activeAlerts.length > 0 && (
        <section className="border-y border-gain/25 border-l-2 border-l-gain bg-surface/65 px-4 py-3.5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-serif text-base font-medium text-ink">
              <Bell className="h-4 w-4 text-gain" />
              {allActiveRestocks ? "Restock Alerts" : "Active Alerts"} ({activeAlerts.length})
            </h2>
            <button
              type="button"
              onClick={handleAckAll}
              className="inline-flex items-center gap-1 rounded-[2px] border border-gain/35 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-gain transition hover:bg-gain/15"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Dismiss All
            </button>
          </div>
          <div className="divide-y divide-ink/[0.08]">
            {activeAlerts.slice(0, 6).map((al) => (
              <div
                key={al.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
              >
                <div className="min-w-0 flex-1 leading-relaxed">
                  <span className="mr-2 inline-block rounded-[2px] border border-gain/35 bg-gain/10 px-1.5 py-0.5 align-middle font-mono text-[9px] font-semibold uppercase tracking-[0.04em] text-gain">
                    {alertTypeBadge(al.alert_type)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedId(al.release_id)}
                    className="font-serif text-[14px] text-ink transition hover:text-accent"
                  >
                    {al.title}
                  </button>
                  {al.alert_type === "back_in_stock" && (
                    <span className="ml-2 font-mono text-[#89b4c4] tabular-nums">
                      {al.num_for_sale !== null ? `${al.num_for_sale} listed` : "Back in stock"}
                    </span>
                  )}
                  {al.new_price !== null && (
                    <span className="ml-2 font-mono text-gain tabular-nums">
                      {formatUsd(al.new_price)}
                    </span>
                  )}
                  {al.old_price !== null && (
                    <span className="ml-1 font-mono text-dim tabular-nums">
                      (was {formatUsd(al.old_price)})
                    </span>
                  )}
                  {al.target_price !== null && (
                    <span className="ml-1 font-mono text-muted tabular-nums">
                      · target {formatUsd(al.target_price)}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <a
                    href={`https://www.discogs.com/sell/release/${al.release_id}?sort=price%2Casc&ev=rb`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-[2px] bg-gain px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#97cfa8]"
                  >
                    Buy Lowest <ExternalLink className="h-3 w-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => handleAck(al.id)}
                    aria-label={`Dismiss alert for ${al.title}`}
                    className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Flat editorial utility strip */}
      <div
        data-testid="wantlist-utility-bar"
        className="sticky-utility-bar sticky top-0 z-10 -mx-4 space-y-3 border-b border-ink/[0.1] px-4 pb-3 pt-2.5 sm:-mx-9 sm:px-9"
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-0 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search wantlist by title, artist, notes, or ID..."
              className="w-full border-b border-ink/[0.18] bg-transparent py-1.5 pl-6 pr-2 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by style"
              value={styleFilter}
              onChange={(e) => setStyleFilter(e.target.value)}
              className="rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink/90 focus:border-accent focus:outline-none"
            >
              <option value="ALL">All Styles</option>
              {styles.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              aria-label="Sort wantlist"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink/90 focus:border-accent focus:outline-none"
            >
              <option value="date_added">Recently Added</option>
              <option value="best_deal">Best Deal vs Target</option>
              <option value="lowest_price">Lowest Price</option>
              <option value="biggest_drop">Biggest Drop %</option>
              <option value="num_for_sale"># For Sale</option>
              <option value="title">Title</option>
              <option value="year">Year</option>
            </select>
            <div className="flex rounded-[2px] border border-ink/[0.15] bg-canvas-deep p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                aria-label="Grid view"
                className={`rounded-[2px] p-1.5 transition ${
                  viewMode === "grid"
                    ? "bg-accent text-canvas"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Grid3x3 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("table")}
                aria-label="Table view"
                className={`rounded-[2px] p-1.5 transition ${
                  viewMode === "table"
                    ? "bg-accent text-canvas"
                    : "text-muted hover:text-ink"
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>
            <span className="font-mono text-[11px] text-dim tabular-nums">
              {filtered.length}/{items.length}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 font-mono text-[10px] uppercase tracking-[0.06em]">
          {(
            [
              ["ALL", "All"],
              ["DEALS", "Deals / Target Hit"],
              ["HIGH", "High Priority"],
              ["IN_STOCK", "In Stock"],
              ["OUT_OF_STOCK", "Out of Stock (0)"],
              ["DROPPED", "Dropped Recently"],
              ["HAS_TARGET", "Has Target"],
            ] as Array<[FilterMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setFilterMode(mode)}
              className={`border-b-2 pb-1 transition ${
                filterMode === mode
                  ? "border-accent text-ink"
                  : "border-transparent text-muted hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Items — flat editorial catalog (never on walnut planks) */}
      {viewMode === "grid" ? (
        <div className="grid grid-cols-2 gap-x-5 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filtered.map((item) => {
            const pBadge = priorityBadge(item.priority);
            const hasDrop = item.price_delta_usd !== null && item.price_delta_usd < 0;
            return (
              <div
                key={item.want_id}
                className="flex flex-col border-b border-ink/[0.1] pb-3.5"
              >
                <button
                  type="button"
                  onClick={() => setSelectedId(item.release_id)}
                  className="group text-left"
                >
                  <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-[1.5px] bg-canvas-deep ring-1 ring-ink/10 transition group-hover:ring-accent/40">
                    <CoverArt
                      src={item.cover_image || item.thumb}
                      title={item.title}
                      className="h-full w-full"
                    />
                    <div className="absolute left-1.5 top-1.5 flex flex-col gap-1">
                      {item.is_target_hit && (
                        <span className="rounded-[2px] bg-gain px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-canvas">
                          Target Hit
                        </span>
                      )}
                      {!item.is_target_hit && item.is_all_time_low && (
                        <span
                          title={formatTrackedLowTooltip(item)}
                          className="rounded-[2px] bg-[#89b4c4] px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-canvas"
                        >
                          Tracked Low
                        </span>
                      )}
                    </div>
                    {item.price_delta_usd !== null && item.price_delta_usd !== 0 && (
                      <span
                        className={`absolute right-1.5 top-1.5 rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                          hasDrop
                            ? "bg-gain/95 text-canvas"
                            : "bg-[#b04a3f] text-ink"
                        }`}
                      >
                        {formatUsd(item.price_delta_usd, true)}
                      </span>
                    )}
                  </div>
                  <h3 className="line-clamp-2 font-serif text-[14px] leading-snug text-ink transition group-hover:text-accent">
                    {item.title}
                  </h3>
                  <p className="mt-0.5 line-clamp-1 text-xs text-muted">
                    {item.artists.join(", ") || "Unknown Artist"}
                  </p>
                </button>

                <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <div className="whitespace-nowrap">
                    <span className="font-mono text-xs font-semibold text-ink tabular-nums">
                      {item.lowest_price !== null ? formatUsd(item.lowest_price) : "—"}
                    </span>
                    <span className="ml-1.5 font-mono text-[10px] text-dim">
                      {item.num_for_sale === 0
                        ? "0 listed"
                        : item.num_for_sale !== null
                          ? `${item.num_for_sale} listed`
                          : "untracked"}
                    </span>
                  </div>
                  {item.target_price_usd !== null && (
                    <span className="whitespace-nowrap font-mono text-[10px] text-gain tabular-nums">
                      ≤{formatUsd(item.target_price_usd)}
                    </span>
                  )}
                </div>

                <div className="mt-auto flex items-center justify-between gap-1 pt-2.5">
                  <button
                    type="button"
                    onClick={() => handleCyclePriority(item)}
                    title="Cycle priority (Normal → Grail → Paused)"
                    className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[0.04em] transition hover:border-accent/60 ${pBadge.className}`}
                  >
                    {item.priority === "high" && <Flame className="h-2.5 w-2.5" />}
                    {item.priority === "paused" && <PauseCircle className="h-2.5 w-2.5" />}
                    {pBadge.label}
                  </button>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      disabled={!discogsConfigured || checkingId === item.release_id}
                      onClick={() => handleCheckOne(item.release_id)}
                      title="Check price now"
                      aria-label={`Check price for ${item.title}`}
                      className="rounded-[2px] p-1 text-dim transition hover:bg-surface hover:text-accent disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${checkingId === item.release_id ? "animate-spin" : ""}`}
                      />
                    </button>
                    <a
                      href={`https://www.discogs.com/sell/release/${item.release_id}?sort=price%2Casc&ev=rb`}
                      target="_blank"
                      rel="noreferrer"
                      title="Open Discogs Marketplace (Lowest First)"
                      className="rounded-[2px] p-1 text-dim transition hover:bg-surface hover:text-accent"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      disabled={!discogsConfigured}
                      onClick={() => setRemoveTarget(item)}
                      title="Remove from Discogs wantlist"
                      className="rounded-[2px] p-1 text-dim transition hover:bg-loss/10 hover:text-loss disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[840px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-ink/[0.14] font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                <th className="py-2.5 pr-3 font-medium">Release</th>
                <th className="px-3 py-2.5 font-medium">Priority</th>
                <th className="px-3 py-2.5 text-right font-medium">Lowest</th>
                <th className="px-3 py-2.5 text-right font-medium">Delta</th>
                <th className="px-3 py-2.5 text-right font-medium">Target</th>
                <th className="px-3 py-2.5 text-center font-medium">For Sale</th>
                <th className="px-3 py-2.5 font-medium">Checked</th>
                <th className="py-2.5 pl-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/[0.08]">
              {filtered.map((item) => {
                const pBadge = priorityBadge(item.priority);
                return (
                  <tr key={item.want_id} className="transition hover:bg-surface/55">
                    <td className="py-2.5 pr-3">
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.release_id)}
                        className="flex items-center gap-3 text-left"
                      >
                        <CoverArt
                          src={item.thumb || item.cover_image}
                          title={item.title}
                          className="h-10 w-10 shrink-0 rounded-[1.5px] ring-1 ring-ink/10"
                        />
                        <div className="min-w-0">
                          <div className="max-w-[320px] truncate font-serif text-[14px] text-ink">
                            {item.title}
                          </div>
                          <div className="max-w-[320px] truncate text-[11px] text-muted">
                            {item.artists.join(", ") || "Unknown"} · {item.year ?? "—"}
                          </div>
                        </div>
                      </button>
                    </td>
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => handleCyclePriority(item)}
                        className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[0.04em] transition hover:border-accent/60 ${pBadge.className}`}
                      >
                        {pBadge.label}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-ink tabular-nums">
                      {formatUsd(item.lowest_price)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      {item.price_delta_usd !== null && item.price_delta_usd !== 0 ? (
                        <span
                          className={
                            item.price_delta_usd < 0 ? "text-gain" : "text-loss"
                          }
                        >
                          {formatUsd(item.price_delta_usd, true)} ({formatPct(item.price_delta_pct)})
                        </span>
                      ) : (
                        <span className="text-dim">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-gain tabular-nums">
                      {formatUsd(item.target_price_usd)}
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono text-muted tabular-nums">
                      {item.num_for_sale ?? "—"}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[10px] text-dim">
                      {formatRelativeTime(item.price_updated_at)}
                    </td>
                    <td className="py-2.5 pl-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          disabled={!discogsConfigured || checkingId === item.release_id}
                          onClick={() => handleCheckOne(item.release_id)}
                          className="rounded-[2px] p-1 text-dim transition hover:bg-surface hover:text-accent disabled:opacity-40"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${checkingId === item.release_id ? "animate-spin" : ""}`}
                          />
                        </button>
                        <a
                          href={`https://www.discogs.com/sell/release/${item.release_id}?sort=price%2Casc&ev=rb`}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-[2px] p-1 text-dim transition hover:bg-surface hover:text-accent"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          disabled={!discogsConfigured}
                          onClick={() => setRemoveTarget(item)}
                          className="rounded-[2px] p-1 text-dim transition hover:bg-loss/10 hover:text-loss disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <WantlistDrawer
        releaseId={selectedId}
        discogsConfigured={discogsConfigured}
        onClose={handleCloseDrawer}
        onChanged={onRefresh}
      />

      <ConfirmDialog
        open={removeTarget !== null}
        title="Remove from Discogs Wantlist?"
        description={`Remove "${removeTarget?.title ?? ""}" from your Discogs wantlist?`}
        confirmLabel="Remove"
        busy={busy}
        onConfirm={handleRemove}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}
