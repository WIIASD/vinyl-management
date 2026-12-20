import { Bell, Check, ExternalLink, RefreshCw, Save, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "../lib/api";
import { formatRelativeTime, formatUsd } from "../lib/format";
import type { WantlistDetail, WantlistPriority } from "../types";
import { CoverArt } from "./CoverArt";

interface WantlistDrawerProps {
  releaseId: number | null;
  discogsConfigured: boolean;
  onClose: () => void;
  onChanged: () => void;
}

function alertLabel(type: string): string {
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

export function WantlistDrawer({
  releaseId,
  discogsConfigured,
  onClose,
  onChanged,
}: WantlistDrawerProps) {
  const [detail, setDetail] = useState<WantlistDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [priority, setPriority] = useState<WantlistPriority>("normal");
  const [targetPrice, setTargetPrice] = useState("");
  const [backInStock, setBackInStock] = useState(true);
  const [customDropPct, setCustomDropPct] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3000);
  };

  useEffect(() => {
    if (releaseId === null) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getWantlistDetail(releaseId)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        setPriority(data.priority);
        setTargetPrice(data.target_price_usd !== null ? String(data.target_price_usd) : "");
        setBackInStock(data.alert_on_back_in_stock);
        setCustomDropPct(data.alert_on_drop_pct !== null ? String(data.alert_on_drop_pct) : "");
        setNotes(data.notes ?? "");
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load wantlist item");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [releaseId]);

  useEffect(() => {
    if (releaseId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [releaseId, onClose]);

  if (releaseId === null) return null;

  const handleSaveWatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateWantlistWatch(detail.release_id, {
        priority,
        target_price_usd: targetPrice.trim() ? Number(targetPrice) : null,
        alert_on_back_in_stock: backInStock,
        alert_on_drop_pct: customDropPct.trim() ? Number(customDropPct) : null,
        notes: notes.trim() || null,
      });
      setDetail(updated);
      onChanged();
      showToast("Watch settings saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save watch settings");
    } finally {
      setSaving(false);
    }
  };

  const handleCheckNow = async () => {
    if (!detail) return;
    setChecking(true);
    setError(null);
    try {
      const updated = await api.refreshWantlistItem(detail.release_id);
      setDetail(updated);
      onChanged();
      showToast("Price updated");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refresh price");
    } finally {
      setChecking(false);
    }
  };

  const chartData = (detail?.price_events ?? [])
    .filter((ev) => ev.lowest_price !== null)
    .map((ev) => ({
      date: ev.observed_at.slice(0, 16).replace("T", " "),
      shortDate: ev.observed_at.slice(5, 10),
      price: ev.lowest_price,
      forSale: ev.num_for_sale,
    }));

  const buyUrl = `https://www.discogs.com/sell/release/${releaseId}?sort=price%2Casc&ev=rb`;

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="fixed inset-0 bg-black/65 backdrop-blur-[2px]" onClick={onClose} />
      <aside className="relative z-10 flex h-full w-full max-w-xl flex-col overflow-hidden border-l border-[#222938] bg-[#0e121a] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#222938] bg-[#131720] px-5 py-3.5">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span className="font-mono">#{releaseId}</span>
            {toast && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                <Check className="h-3 w-3" />
                {toast}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!discogsConfigured || checking}
              onClick={handleCheckNow}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3347] px-2.5 py-1.5 text-xs text-slate-300 hover:border-amber-500/40 hover:text-amber-300 disabled:opacity-40"
            >
              <RefreshCw className={`h-3 w-3 ${checking ? "animate-spin" : ""}`} />
              Check Now
            </button>
            <a
              href={buyUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              Buy Lowest <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close drawer"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {loading && <div className="py-16 text-center text-sm text-slate-400">Loading...</div>}
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
              {error}
            </div>
          )}

          {detail && !loading && (
            <>
              <div className="flex gap-4">
                <CoverArt
                  src={detail.cover_image || detail.thumb}
                  title={detail.title}
                  className="h-32 w-32 shrink-0 rounded-xl shadow-xl ring-1 ring-white/10"
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <h2 className="text-lg font-bold leading-tight text-white">{detail.title}</h2>
                  <p className="text-xs font-medium text-amber-300">
                    {detail.artists.join(", ") || "Unknown Artist"}
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                    {detail.year && (
                      <span className="rounded bg-[#1c2333] px-2 py-0.5 font-mono text-slate-300">
                        {detail.year}
                      </span>
                    )}
                    {detail.styles.slice(0, 3).map((s) => (
                      <span
                        key={s}
                        className="rounded border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-amber-300"
                      >
                        {s}
                      </span>
                    ))}
                    {detail.blocked_from_sale && (
                      <span className="rounded bg-rose-500/20 px-2 py-0.5 text-rose-300">
                        Blocked from sale
                      </span>
                    )}
                  </div>
                  <div className="pt-1 text-[11px] text-slate-500">
                    Checked {formatRelativeTime(detail.price_updated_at)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-xl border border-[#222938] bg-[#131720] p-2.5">
                  <div className="text-[10px] uppercase text-slate-500">Lowest Price</div>
                  <div className="font-mono text-sm font-bold text-white tabular-nums">
                    {formatUsd(detail.lowest_price)}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {detail.num_for_sale ?? "—"} for sale
                  </div>
                </div>
                <div className="rounded-xl border border-[#222938] bg-[#131720] p-2.5">
                  <div className="text-[10px] uppercase text-slate-500">Target</div>
                  <div className="font-mono text-sm font-bold text-emerald-400 tabular-nums">
                    {formatUsd(detail.target_price_usd)}
                  </div>
                </div>
                <div className="rounded-xl border border-[#222938] bg-[#131720] p-2.5">
                  <div className="text-[10px] uppercase text-slate-500">All-Time Low</div>
                  <div className="font-mono text-sm font-bold text-sky-400 tabular-nums">
                    {formatUsd(detail.all_time_low)}
                  </div>
                </div>
                <div className="rounded-xl border border-[#222938] bg-[#131720] p-2.5">
                  <div className="text-[10px] uppercase text-slate-500">All-Time High</div>
                  <div className="font-mono text-sm font-bold text-slate-300 tabular-nums">
                    {formatUsd(detail.all_time_high)}
                  </div>
                </div>
              </div>

              {/* Price History */}
              <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Price Events</h3>
                  <span className="text-[11px] text-slate-400">
                    {chartData.length} recorded change{chartData.length === 1 ? "" : "s"}
                  </span>
                </div>
                {chartData.length >= 2 ? (
                  <div className="h-48 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                        <defs>
                          <linearGradient id="wlPriceGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.35} />
                            <stop offset="95%" stopColor="#38bdf8" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="#1e2536" />
                        <XAxis
                          dataKey="shortDate"
                          tick={{ fill: "#64748b", fontSize: 10 }}
                          minTickGap={20}
                        />
                        <YAxis
                          tick={{ fill: "#64748b", fontSize: 10 }}
                          tickFormatter={(v) => `$${v}`}
                          width={48}
                          domain={["auto", "auto"]}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: "#0f131b",
                            borderColor: "#2a3347",
                            borderRadius: 10,
                            fontSize: 12,
                          }}
                          formatter={(val: number) => [formatUsd(val), "Lowest Price"]}
                          labelFormatter={(_, payload) => payload?.[0]?.payload?.date || ""}
                        />
                        {detail.target_price_usd !== null && (
                          <ReferenceLine
                            y={detail.target_price_usd}
                            stroke="#10b981"
                            strokeDasharray="4 4"
                            label={{
                              value: `Target ${formatUsd(detail.target_price_usd)}`,
                              fill: "#10b981",
                              fontSize: 10,
                              position: "insideTopRight",
                            }}
                          />
                        )}
                        <Area
                          type="monotone"
                          dataKey="price"
                          stroke="#38bdf8"
                          strokeWidth={2}
                          fill="url(#wlPriceGrad)"
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="py-6 text-center text-xs text-slate-500">
                    Price history chart appears once at least 2 price changes are recorded.
                  </p>
                )}
              </section>

              {/* Watch Settings */}
              <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                <h3 className="mb-3 text-sm font-semibold text-white">Watch &amp; Alert Settings</h3>
                <form onSubmit={handleSaveWatch} className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Priority</span>
                      <select
                        value={priority}
                        onChange={(e) => setPriority(e.target.value as WantlistPriority)}
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                      >
                        <option value="high">High (Grail)</option>
                        <option value="normal">Normal</option>
                        <option value="paused">Paused (Daily)</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Target Price (USD)</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={targetPrice}
                        onChange={(e) => setTargetPrice(e.target.value)}
                        placeholder="Optional"
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Drop Alert (%)</span>
                      <input
                        type="number"
                        step="1"
                        min="1"
                        max="95"
                        value={customDropPct}
                        onChange={(e) => setCustomDropPct(e.target.value)}
                        placeholder="Global default"
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={backInStock}
                      onChange={(e) => setBackInStock(e.target.checked)}
                      className="accent-amber-500"
                    />
                    Alert when back in stock (0 → 1+ listings)
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-slate-400">Personal Notes</span>
                    <textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="e.g. NM+ with OBI, skip picture disc..."
                      className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {saving ? "Saving..." : "Save Watch"}
                    </button>
                  </div>
                </form>
              </section>

              {/* Recent Alerts */}
              {detail.alerts.length > 0 && (
                <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
                    <Bell className="h-4 w-4 text-emerald-400" />
                    Recent Alerts ({detail.alerts.length})
                  </h3>
                  <div className="space-y-2 text-xs">
                    {detail.alerts.map((al) => (
                      <div
                        key={al.id}
                        className="flex items-center justify-between rounded-lg bg-[#0f131b] px-3 py-2"
                      >
                        <div>
                          <span className="font-semibold text-emerald-300">
                            {alertLabel(al.alert_type)}
                          </span>{" "}
                          <span className="font-mono text-white">
                            {formatUsd(al.new_price)}
                          </span>
                          {al.old_price !== null && (
                            <span className="text-slate-500"> (was {formatUsd(al.old_price)})</span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-500">
                          {formatRelativeTime(al.created_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
