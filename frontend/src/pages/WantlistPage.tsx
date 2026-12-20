import {
  Bell,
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
import { useCallback, useMemo, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CoverArt } from "../components/CoverArt";
import { WantlistDrawer } from "../components/WantlistDrawer";
import { api } from "../lib/api";
import { formatPct, formatRelativeTime, formatUsd } from "../lib/format";
import type {
  WantlistAlertRecord,
  WantlistItem,
  WantlistMonitorStatus,
  WantlistPriority,
} from "../types";

interface WantlistPageProps {
  items: WantlistItem[];
  alerts: WantlistAlertRecord[];
  monitorStatus: WantlistMonitorStatus | null;
  discogsConfigured: boolean;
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
      className: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    };
  }
  if (priority === "paused") {
    return {
      label: "Paused",
      className: "border-slate-600 bg-slate-800/80 text-slate-400",
    };
  }
  return {
    label: "Normal",
    className: "border-[#2a3347] bg-[#0f131b] text-slate-300",
  };
}

function alertTypeBadge(type: string): string {
  switch (type) {
    case "target_hit":
      return "Target Hit";
    case "back_in_stock":
      return "Back in Stock";
    case "price_drop":
      return "Price Drop";
    case "new_low":
      return "All-Time Low";
    default:
      return type;
  }
}

function dealRatio(item: WantlistItem): number {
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
  onRefresh,
  onRefreshAllPrices,
}: WantlistPageProps) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("ALL");
  const [styleFilter, setStyleFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState<SortKey>("date_added");
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [removeTarget, setRemoveTarget] = useState<WantlistItem | null>(null);
  const [checkingId, setCheckingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const handleCyclePriority = async (item: WantlistItem) => {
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
    <div className="space-y-5">
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Wanted</div>
          <div className="mt-1 font-mono text-2xl font-bold text-white tabular-nums">
            {items.length}
          </div>
          <div className="text-[11px] text-slate-500">
            {monitorStatus?.priced_count ?? 0}/{items.length} priced
          </div>
        </div>
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">In Stock</div>
          <div className="mt-1 font-mono text-2xl font-bold text-sky-400 tabular-nums">
            {kpis.inStock}
          </div>
          <div className="text-[11px] text-slate-500">Active Discogs listings</div>
        </div>
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Target Hits</div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-400 tabular-nums">
            {kpis.deals}
          </div>
          <div className="text-[11px] text-slate-500">At or below target</div>
        </div>
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Grails (High)</div>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-400 tabular-nums">
            {kpis.highCount}
          </div>
          <div className="text-[11px] text-slate-500">
            Monitor {monitorStatus?.monitor_active ? "active" : "paused"}
          </div>
        </div>
        <div className="col-span-2 flex flex-col justify-between rounded-2xl border border-[#222938] bg-[#131720] p-4 lg:col-span-1">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-slate-400">Last Checked</div>
            <div className="mt-1 text-sm font-medium text-slate-200">
              {formatRelativeTime(monitorStatus?.last_checked_at)}
            </div>
          </div>
          <button
            type="button"
            disabled={running || !discogsConfigured}
            onClick={() => onRefreshAllPrices({ silent: false })}
            className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
            {running ? `Checking ${pct}%` : "Refresh Prices"}
          </button>
        </div>
      </div>

      {running && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
          <div className="mb-1.5 flex items-center justify-between text-xs text-amber-200">
            <span>{monitorStatus?.progress.message || "Checking wantlist prices..."}</span>
            <span className="font-mono tabular-nums">
              {monitorStatus?.progress.current}/{monitorStatus?.progress.total} ({pct}%)
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1a2030]">
            <div
              className="h-full bg-amber-500 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Active Deal Alerts Banner */}
      {activeAlerts.length > 0 && (
        <section className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-emerald-200">
              <Bell className="h-4 w-4 text-emerald-400" />
              Active Deal Alerts ({activeAlerts.length})
            </h2>
            <button
              type="button"
              onClick={handleAckAll}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Dismiss All
            </button>
          </div>
          <div className="space-y-2">
            {activeAlerts.slice(0, 6).map((al) => (
              <div
                key={al.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-[#0e1518] px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <span className="mr-2 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                    {alertTypeBadge(al.alert_type)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedId(al.release_id)}
                    className="font-semibold text-white hover:text-amber-300"
                  >
                    {al.title}
                  </button>
                  <span className="ml-2 font-mono text-emerald-300 tabular-nums">
                    {formatUsd(al.new_price)}
                  </span>
                  {al.old_price !== null && (
                    <span className="ml-1 font-mono text-slate-400 tabular-nums">
                      (was {formatUsd(al.old_price)})
                    </span>
                  )}
                  {al.target_price !== null && (
                    <span className="ml-1 font-mono text-slate-400 tabular-nums">
                      · target {formatUsd(al.target_price)}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <a
                    href={`https://www.discogs.com/sell/release/${al.release_id}?sort=price%2Casc&ev=rb`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400"
                  >
                    Buy Lowest <ExternalLink className="h-3 w-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => handleAck(al.id)}
                    aria-label={`Dismiss alert for ${al.title}`}
                    className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Search & Filters */}
      <div className="space-y-3 rounded-2xl border border-[#222938] bg-[#131720] p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search wantlist by title, artist, notes, or ID..."
              className="w-full rounded-xl border border-[#2a3347] bg-[#0f131b] py-2 pl-9 pr-3 text-xs text-white focus:border-amber-500 focus:outline-none"
            />
          </div>
          <select
            aria-label="Filter by style"
            value={styleFilter}
            onChange={(e) => setStyleFilter(e.target.value)}
            className="rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-slate-300"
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
            className="rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-slate-300"
          >
            <option value="date_added">Recently Added</option>
            <option value="best_deal">Best Deal vs Target</option>
            <option value="lowest_price">Lowest Price</option>
            <option value="biggest_drop">Biggest Drop %</option>
            <option value="num_for_sale"># For Sale</option>
            <option value="title">Title</option>
            <option value="year">Year</option>
          </select>
          <div className="flex rounded-xl border border-[#2a3347] bg-[#0f131b] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              aria-label="Grid view"
              className={`rounded-lg p-1.5 ${
                viewMode === "grid"
                  ? "bg-amber-500 text-slate-950"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Grid3x3 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              aria-label="Table view"
              className={`rounded-lg p-1.5 ${
                viewMode === "table"
                  ? "bg-amber-500 text-slate-950"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <List className="h-4 w-4" />
            </button>
          </div>
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            {filtered.length}/{items.length}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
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
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                filterMode === mode
                  ? "bg-amber-500 text-slate-950"
                  : "border border-[#263044] bg-[#0f131b] text-slate-300 hover:border-amber-500/40"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Items */}
      {viewMode === "grid" ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filtered.map((item) => {
            const pBadge = priorityBadge(item.priority);
            const hasDrop = item.price_delta_usd !== null && item.price_delta_usd < 0;
            return (
              <div
                key={item.want_id}
                className="flex flex-col rounded-2xl border border-[#222938] bg-[#131720] p-2.5 transition hover:border-amber-500/40"
              >
                <button
                  type="button"
                  onClick={() => setSelectedId(item.release_id)}
                  className="text-left"
                >
                  <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-xl bg-[#0d1017] ring-1 ring-white/5">
                    <CoverArt
                      src={item.cover_image || item.thumb}
                      title={item.title}
                      className="h-full w-full"
                    />
                    <div className="absolute left-2 top-2 flex flex-col gap-1">
                      {item.is_target_hit && (
                        <span className="rounded bg-emerald-500 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-950 shadow">
                          Target Hit
                        </span>
                      )}
                      {!item.is_target_hit && item.is_all_time_low && (
                        <span className="rounded bg-sky-500 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-950 shadow">
                          All-Time Low
                        </span>
                      )}
                    </div>
                    {item.price_delta_usd !== null && item.price_delta_usd !== 0 && (
                      <span
                        className={`absolute right-2 top-2 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums shadow ${
                          hasDrop
                            ? "bg-emerald-500/90 text-slate-950"
                            : "bg-rose-500/90 text-white"
                        }`}
                      >
                        {formatUsd(item.price_delta_usd, true)}
                      </span>
                    )}
                  </div>
                  <h3 className="line-clamp-2 text-[13px] font-semibold leading-snug text-slate-100 hover:text-amber-300">
                    {item.title}
                  </h3>
                  <p className="mt-0.5 line-clamp-1 text-xs text-slate-400">
                    {item.artists.join(", ") || "Unknown Artist"}
                  </p>
                </button>

                <div className="mt-2 flex items-baseline justify-between gap-1">
                  <div>
                    <span className="font-mono text-xs font-bold text-white tabular-nums">
                      {item.lowest_price !== null ? formatUsd(item.lowest_price) : "—"}
                    </span>
                    <span className="ml-1.5 text-[10px] text-slate-500">
                      {item.num_for_sale === 0
                        ? "0 listed"
                        : item.num_for_sale !== null
                          ? `${item.num_for_sale} for sale`
                          : "untracked"}
                    </span>
                  </div>
                  {item.target_price_usd !== null && (
                    <span className="font-mono text-[10px] text-emerald-400 tabular-nums">
                      ≤{formatUsd(item.target_price_usd)}
                    </span>
                  )}
                </div>

                <div className="mt-auto flex items-center justify-between gap-1 pt-2.5">
                  <button
                    type="button"
                    onClick={() => handleCyclePriority(item)}
                    title="Cycle priority (Normal → Grail → Paused)"
                    className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${pBadge.className}`}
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
                      className="rounded-md p-1 text-slate-400 hover:bg-[#1d2433] hover:text-amber-300 disabled:opacity-40"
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
                      className="rounded-md p-1 text-slate-400 hover:bg-[#1d2433] hover:text-amber-300"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      disabled={!discogsConfigured}
                      onClick={() => setRemoveTarget(item)}
                      title="Remove from Discogs wantlist"
                      className="rounded-md p-1 text-slate-400 hover:bg-rose-500/10 hover:text-rose-400 disabled:opacity-40"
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
        <div className="overflow-x-auto rounded-2xl border border-[#222938] bg-[#131720]">
          <table className="w-full min-w-[840px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#222938] bg-[#0f131b] text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-3 pl-4 pr-3 font-medium">Release</th>
                <th className="px-3 py-3 font-medium">Priority</th>
                <th className="px-3 py-3 text-right font-medium">Lowest</th>
                <th className="px-3 py-3 text-right font-medium">Delta</th>
                <th className="px-3 py-3 text-right font-medium">Target</th>
                <th className="px-3 py-3 text-center font-medium">For Sale</th>
                <th className="px-3 py-3 font-medium">Checked</th>
                <th className="px-3 py-3 pr-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d2433]">
              {filtered.map((item) => {
                const pBadge = priorityBadge(item.priority);
                return (
                  <tr
                    key={item.want_id}
                    className="transition hover:bg-[#1a2030]"
                  >
                    <td className="py-2.5 pl-4 pr-3">
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.release_id)}
                        className="flex items-center gap-3 text-left"
                      >
                        <CoverArt
                          src={item.thumb || item.cover_image}
                          title={item.title}
                          className="h-10 w-10 shrink-0 rounded-md ring-1 ring-white/10"
                        />
                        <div className="min-w-0">
                          <div className="max-w-[320px] truncate font-medium text-slate-100">
                            {item.title}
                          </div>
                          <div className="max-w-[320px] truncate text-[11px] text-slate-400">
                            {item.artists.join(", ") || "Unknown"} · {item.year ?? "—"}
                          </div>
                        </div>
                      </button>
                    </td>
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => handleCyclePriority(item)}
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${pBadge.className}`}
                      >
                        {pBadge.label}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-white tabular-nums">
                      {formatUsd(item.lowest_price)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      {item.price_delta_usd !== null && item.price_delta_usd !== 0 ? (
                        <span
                          className={
                            item.price_delta_usd < 0 ? "text-emerald-400" : "text-rose-400"
                          }
                        >
                          {formatUsd(item.price_delta_usd, true)} ({formatPct(item.price_delta_pct)})
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-emerald-400 tabular-nums">
                      {formatUsd(item.target_price_usd)}
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono text-slate-300 tabular-nums">
                      {item.num_for_sale ?? "—"}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-500">
                      {formatRelativeTime(item.price_updated_at)}
                    </td>
                    <td className="px-3 py-2.5 pr-4">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          disabled={!discogsConfigured || checkingId === item.release_id}
                          onClick={() => handleCheckOne(item.release_id)}
                          className="rounded-md p-1 text-slate-400 hover:bg-[#1d2433] hover:text-amber-300 disabled:opacity-40"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${checkingId === item.release_id ? "animate-spin" : ""}`}
                          />
                        </button>
                        <a
                          href={`https://www.discogs.com/sell/release/${item.release_id}?sort=price%2Casc&ev=rb`}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-md p-1 text-slate-400 hover:bg-[#1d2433] hover:text-amber-300"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          disabled={!discogsConfigured}
                          onClick={() => setRemoveTarget(item)}
                          className="rounded-md p-1 text-slate-400 hover:bg-rose-500/10 hover:text-rose-400 disabled:opacity-40"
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
