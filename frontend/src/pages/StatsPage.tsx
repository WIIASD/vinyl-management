import { Info, TrendingDown, TrendingUp } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CoverArt } from "../components/CoverArt";
import { formatPct, formatUsd } from "../lib/format";
import { useSlidingPill } from "../lib/useSlidingPill";
import type { PortfolioStats } from "../types";

interface StatsPageProps {
  stats: PortfolioStats | null;
  loading: boolean;
  onSelectRelease: (releaseId: number) => void;
  onOpenTriage?: () => void;
}

type RangeKey = "30D" | "90D" | "6M" | "ALL";

export function StatsPage({ stats, loading, onSelectRelease, onOpenTriage }: StatsPageProps) {
  const [range, setRange] = useState<RangeKey>("ALL");
  const {
    containerRef: rangePillRef,
    setItemRef: setRangeItemRef,
    pill: rangePill,
  } = useSlidingPill<RangeKey>(range);
  const [showFallback, setShowFallback] = useState(true);
  const [showRealtime, setShowRealtime] = useState(false);
  const [showCost, setShowCost] = useState(true);
  const [showDiscogsMedian, setShowDiscogsMedian] = useState(true);
  const [confirmedDatesOnly, setConfirmedDatesOnly] = useState(false);

  const visibleSeries = useMemo(() => {
    if (!stats) return [];
    const s = stats.series;
    if (range === "30D") return s.slice(-30);
    if (range === "90D") return s.slice(-90);
    if (range === "6M") return s.slice(-180);
    return s;
  }, [stats, range]);

  const hasDiscogsMedian = useMemo(
    () => visibleSeries.some((p) => p.discogs_median !== null),
    [visibleSeries],
  );

  const flatlineMeta = useMemo(() => {
    if (!stats?.flatline_start || !stats?.flatline_end || visibleSeries.length === 0) {
      return { inView: false, isCurrentStall: false, x1: undefined, x2: undefined };
    }
    const firstVisible = visibleSeries[0].date;
    const lastVisible = visibleSeries[visibleSeries.length - 1].date;
    const latestDate = stats.series[stats.series.length - 1]?.date ?? null;
    const inView = stats.flatline_end >= firstVisible && stats.flatline_start <= lastVisible;
    const isCurrentStall = Boolean(latestDate && stats.flatline_end === latestDate);
    return {
      inView,
      isCurrentStall,
      x1: stats.flatline_start < firstVisible ? firstVisible : stats.flatline_start,
      x2: stats.flatline_end > lastVisible ? lastVisible : stats.flatline_end,
    };
  }, [stats, visibleSeries]);

  if (loading || !stats) {
    return <div className="py-20 text-center text-sm text-slate-400">Loading portfolio metrics...</div>;
  }

  return (
    <div className="space-y-6">
      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Total Cost</div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-white tabular-nums">
            {formatUsd(stats.total_cost_usd)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Avg {formatUsd(stats.avg_cost_usd)} · {stats.records_with_purchase}/{stats.total_records} priced
          </div>
        </div>

        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Portfolio Value (Fallback)
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-amber-400 tabular-nums">
            {formatUsd(stats.fallback_value_usd)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Real-time listings: {formatUsd(stats.realtime_listings_usd)}
          </div>
        </div>

        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Net Gain (Traded)
          </div>
          <div
            className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
              stats.traded_gain_usd >= 0 ? "text-emerald-400" : "text-rose-400"
            }`}
          >
            {formatUsd(stats.traded_gain_usd, true)}
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {formatPct(stats.traded_gain_pct)} on {formatUsd(stats.traded_cost_usd)} basis
          </div>
        </div>

        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Discogs Official Value
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-sky-400 tabular-nums">
            {stats.discogs_median_usd ? formatUsd(stats.discogs_median_usd) : "Run Sync"}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {stats.discogs_min_usd !== null && stats.discogs_max_usd !== null
              ? `Min ${formatUsd(stats.discogs_min_usd)} · Max ${formatUsd(stats.discogs_max_usd)}`
              : "Median from /collection/value"}
          </div>
        </div>
      </div>

      {/* Portfolio value over time */}
      <section className="rounded-2xl border border-[#222938] bg-[#131720] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">Portfolio Value Over Time</h2>
            <p className="text-xs text-slate-400">
              {stats.series.length} daily snapshots (ignores junk listings ≤ $
              {stats.price_floor_usd.toFixed(2)})
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              ref={rangePillRef}
              className="relative flex rounded-lg border border-[#2a3347] bg-[#0f131b] p-0.5 text-[11px]"
            >
              {rangePill.width > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="stats-range-pill"
                  className="nav-pill-indicator pointer-events-none absolute inset-y-0.5 left-0 rounded-md bg-amber-500"
                  style={{
                    width: `${rangePill.width}px`,
                    transform: `translate3d(${rangePill.left}px, 0, 0)`,
                    transition: rangePill.ready
                      ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), width 280ms cubic-bezier(0.32, 0.72, 0, 1)"
                      : "none",
                  }}
                />
              )}
              {(["30D", "90D", "6M", "ALL"] as RangeKey[]).map((k) => (
                <button
                  key={k}
                  ref={setRangeItemRef(k)}
                  type="button"
                  onClick={() => setRange(k)}
                  className={`relative z-10 rounded-md px-2.5 py-1 font-medium transition active:scale-[0.96] ${
                    range === k
                      ? rangePill.width > 0
                        ? "text-slate-950"
                        : "bg-amber-500 text-slate-950"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px]">
          <button
            type="button"
            onClick={() => setShowFallback((v) => !v)}
            className={`rounded-full border px-2.5 py-1 ${
              showFallback
                ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                : "border-[#2a3347] text-slate-500"
            }`}
          >
            Fallback Value
          </button>
          <button
            type="button"
            onClick={() => setShowRealtime((v) => !v)}
            className={`rounded-full border px-2.5 py-1 ${
              showRealtime
                ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                : "border-[#2a3347] text-slate-500"
            }`}
          >
            Real-Time Listings
          </button>
          <button
            type="button"
            onClick={() => setShowCost((v) => !v)}
            className={`rounded-full border px-2.5 py-1 ${
              showCost
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                : "border-[#2a3347] text-slate-500"
            }`}
          >
            Cost Basis
          </button>
          {hasDiscogsMedian && (
            <button
              type="button"
              onClick={() => setShowDiscogsMedian((v) => !v)}
              className={`rounded-full border px-2.5 py-1 ${
                showDiscogsMedian
                  ? "border-purple-500/50 bg-purple-500/15 text-purple-300"
                  : "border-[#2a3347] text-slate-500"
              }`}
            >
              Discogs Median
            </button>
          )}
        </div>

        {stats.flatline_start && stats.flatline_end && flatlineMeta.inView && (
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-slate-700/70 bg-[#0f131b] px-3 py-2 text-[11px] text-slate-400">
            <Info
              className={`h-3.5 w-3.5 shrink-0 ${
                flatlineMeta.isCurrentStall ? "text-amber-400" : "text-slate-500"
              }`}
            />
            {flatlineMeta.isCurrentStall ? (
              <span>
                Market prices have remained unchanged from{" "}
                <span className="font-mono text-slate-200">{stats.flatline_start}</span> to{" "}
                <span className="font-mono text-slate-200">{stats.flatline_end}</span>. Run{" "}
                <strong className="text-amber-300">Refresh All Prices</strong> in Settings to record
                live snapshots.
              </span>
            ) : (
              <span>
                Historical note: recorded market snapshots were unchanged from{" "}
                <span className="font-mono text-slate-300">{stats.flatline_start}</span> to{" "}
                <span className="font-mono text-slate-300">{stats.flatline_end}</span> (shaded).
              </span>
            )}
          </div>
        )}

        <div className="h-80 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={visibleSeries} margin={{ top: 10, right: 16, left: 4, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e2536" />
              <XAxis
                dataKey="date"
                tick={{ fill: "#64748b", fontSize: 11 }}
                tickFormatter={(v) => String(v).slice(5)}
                minTickGap={30}
              />
              <YAxis
                tick={{ fill: "#64748b", fontSize: 11 }}
                tickFormatter={(v) => `$${(v / 1000).toFixed(1)}k`}
                width={52}
                domain={["auto", "auto"]}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#0f131b",
                  borderColor: "#2a3347",
                  borderRadius: 12,
                  fontSize: 12,
                }}
                formatter={(val: number, name: string) => [formatUsd(val), name]}
              />
              {flatlineMeta.inView && flatlineMeta.x1 && flatlineMeta.x2 && (
                <ReferenceArea
                  x1={flatlineMeta.x1}
                  x2={flatlineMeta.x2}
                  fill="#64748b"
                  fillOpacity={0.08}
                />
              )}
              {showFallback && (
                <Line
                  type="monotone"
                  dataKey="fallback_value"
                  name="Fallback Value"
                  stroke="#f59e0b"
                  strokeWidth={2.5}
                  dot={false}
                />
              )}
              {showRealtime && (
                <Line
                  type="monotone"
                  dataKey="realtime_value"
                  name="Real-Time Listings"
                  stroke="#38bdf8"
                  strokeWidth={2}
                  dot={false}
                />
              )}
              {showCost && (
                <Line
                  type="monotone"
                  dataKey="cost_basis"
                  name="Cost Basis"
                  stroke="#10b981"
                  strokeWidth={1.8}
                  strokeDasharray="5 5"
                  dot={false}
                />
              )}
              {showDiscogsMedian && hasDiscogsMedian && (
                <Line
                  type="monotone"
                  dataKey="discogs_median"
                  name="Discogs Median"
                  stroke="#c084fc"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  connectNulls
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Winners & Losers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
            <TrendingUp className="h-4 w-4 text-emerald-400" />
            Top Winners
          </h3>
          <div className="space-y-1.5">
            {stats.winners.map((w) => (
              <button
                key={w.release_id}
                type="button"
                onClick={() => onSelectRelease(w.release_id)}
                className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#1a2030]"
              >
                <CoverArt
                  src={w.cover_image}
                  title={w.title}
                  className="h-10 w-10 shrink-0 rounded-md ring-1 ring-white/10"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-slate-100">{w.title}</div>
                  <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                    Paid {formatUsd(w.paid)} → {formatUsd(w.current)}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div className="text-xs font-semibold text-emerald-400">
                    {formatUsd(w.gain_usd, true)}
                  </div>
                  <div className="text-[10px] text-emerald-400/80">{formatPct(w.gain_pct)}</div>
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
            <TrendingDown className="h-4 w-4 text-rose-400" />
            Top Losers
          </h3>
          <div className="space-y-1.5">
            {stats.losers.map((l) => (
              <button
                key={l.release_id}
                type="button"
                onClick={() => onSelectRelease(l.release_id)}
                className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#1a2030]"
              >
                <CoverArt
                  src={l.cover_image}
                  title={l.title}
                  className="h-10 w-10 shrink-0 rounded-md ring-1 ring-white/10"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-slate-100">{l.title}</div>
                  <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                    Paid {formatUsd(l.paid)} → {formatUsd(l.current)}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div
                    className={`text-xs font-semibold ${
                      l.gain_usd >= 0 ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {formatUsd(l.gain_usd, true)}
                  </div>
                  <div
                    className={`text-[10px] ${
                      l.gain_usd >= 0 ? "text-emerald-400/80" : "text-rose-400/80"
                    }`}
                  >
                    {formatPct(l.gain_pct)}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* Breakdown Charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <h3 className="mb-3 text-sm font-semibold text-white">Top Styles</h3>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stats.by_style} layout="vertical" margin={{ left: 16, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e2536" horizontal={false} />
                <XAxis type="number" tick={{ fill: "#64748b", fontSize: 10 }} />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={118}
                  tick={{ fill: "#cbd5e1", fontSize: 11 }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f131b",
                    borderColor: "#2a3347",
                    borderRadius: 10,
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="count" name="Records" fill="#f59e0b" radius={[0, 6, 6, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <h3 className="mb-3 text-sm font-semibold text-white">Spend by Retailer (USD)</h3>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stats.by_retailer} layout="vertical" margin={{ left: 16, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e2536" horizontal={false} />
                <XAxis
                  type="number"
                  tick={{ fill: "#64748b", fontSize: 10 }}
                  tickFormatter={(v) => `$${v}`}
                />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={126}
                  tick={{ fill: "#cbd5e1", fontSize: 11 }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f131b",
                    borderColor: "#2a3347",
                    borderRadius: 10,
                    fontSize: 12,
                  }}
                  formatter={(v: number) => [formatUsd(v), "Spend"]}
                />
                <Bar dataKey="spend_usd" name="Spend" fill="#38bdf8" radius={[0, 6, 6, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <h3 className="mb-3 text-sm font-semibold text-white">Release Year Distribution</h3>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stats.by_year} margin={{ left: 0, right: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e2536" vertical={false} />
                <XAxis dataKey="label" tick={{ fill: "#64748b", fontSize: 10 }} minTickGap={16} />
                <YAxis tick={{ fill: "#64748b", fontSize: 10 }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f131b",
                    borderColor: "#2a3347",
                    borderRadius: 10,
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="count" name="Records" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">Acquisitions &amp; Spend by Month</h3>
            <div className="flex rounded-lg border border-[#2a3347] bg-[#0f131b] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setConfirmedDatesOnly(false)}
                className={`rounded-md px-2 py-1 font-medium ${
                  !confirmedDatesOnly
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                All (w/ fallback)
              </button>
              <button
                type="button"
                onClick={() => setConfirmedDatesOnly(true)}
                className={`rounded-md px-2 py-1 font-medium ${
                  confirmedDatesOnly
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Confirmed dates
              </button>
            </div>
          </div>
          {stats.records_missing_purchase_date > 0 && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
              <span className="flex items-center gap-1.5">
                <Info className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                {stats.records_missing_purchase_date} purchase
                {stats.records_missing_purchase_date === 1 ? " is" : "s are"} missing a purchase
                date (using Discogs added date).
              </span>
              {onOpenTriage && (
                <button
                  type="button"
                  onClick={onOpenTriage}
                  className="shrink-0 font-semibold text-amber-300 underline-offset-2 hover:underline"
                >
                  Triage dates →
                </button>
              )}
            </div>
          )}
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={
                  confirmedDatesOnly
                    ? stats.acquisitions_confirmed_by_month
                    : stats.acquisitions_by_month
                }
                margin={{ left: 0, right: 8 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1e2536" vertical={false} />
                <XAxis dataKey="month" tick={{ fill: "#64748b", fontSize: 10 }} minTickGap={20} />
                <YAxis
                  yAxisId="left"
                  tick={{ fill: "#64748b", fontSize: 10 }}
                  tickFormatter={(v) => `$${v}`}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  tick={{ fill: "#64748b", fontSize: 10 }}
                  allowDecimals={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f131b",
                    borderColor: "#2a3347",
                    borderRadius: 10,
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar
                  yAxisId="left"
                  dataKey="spend_usd"
                  name="Spend (USD)"
                  fill="#f59e0b"
                  radius={[4, 4, 0, 0]}
                />
                <Line
                  yAxisId="right"
                  type="monotone"
                  dataKey="count"
                  name="Records Added"
                  stroke="#a78bfa"
                  strokeWidth={2}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      {/* Format & Genre tags */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <h3 className="mb-3 text-sm font-semibold text-white">Formats &amp; Editions</h3>
          <div className="flex flex-wrap gap-2">
            {stats.by_format.map((f) => (
              <div
                key={f.label}
                className="flex items-center gap-2 rounded-xl border border-[#263044] bg-[#0f131b] px-3 py-1.5 text-xs"
              >
                <span className="text-slate-200">{f.label}</span>
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300 tabular-nums">
                  {f.count}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <h3 className="mb-3 text-sm font-semibold text-white">Genres</h3>
          <div className="flex flex-wrap gap-2">
            {stats.by_genre.map((g) => (
              <div
                key={g.label}
                className="flex items-center gap-2 rounded-xl border border-[#263044] bg-[#0f131b] px-3 py-1.5 text-xs"
              >
                <span className="text-slate-200">{g.label}</span>
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300 tabular-nums">
                  {g.count}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
