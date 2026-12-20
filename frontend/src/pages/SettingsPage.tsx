import { Check, Download, RefreshCw, Save, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { AppSettings, JobType, PriceRefreshMode, SyncRunRecord, SyncStatus } from "../types";

interface SettingsPageProps {
  syncStatus: SyncStatus | null;
  runs: SyncRunRecord[];
  onTriggerSync: (jobType: JobType) => void;
  onRefreshWantlistBaseline: () => void;
  onSettingsSaved: (next: AppSettings) => void;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function SettingsPage({
  syncStatus,
  runs,
  onTriggerSync,
  onRefreshWantlistBaseline,
  onSettingsSaved,
}: SettingsPageProps) {
  const [form, setForm] = useState<AppSettings | null>(syncStatus?.settings ?? null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (syncStatus?.settings) setForm(syncStatus.settings);
  }, [syncStatus?.settings]);

  const running = syncStatus?.progress.running ?? false;
  const pct =
    running && syncStatus?.progress.total
      ? Math.round((syncStatus.progress.current / syncStatus.progress.total) * 100)
      : 0;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateSettings(form);
      setForm(updated);
      onSettingsSaved(updated);
      setToast("Settings saved");
      setTimeout(() => setToast(null), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Sync Controls */}
      <section className="rounded-2xl border border-[#222938] bg-[#131720] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-white">Discogs Sync &amp; Price Refresh</h2>
            <p className="text-xs text-slate-400">
              Account: <span className="font-mono text-slate-200">{syncStatus?.discogs_username || "—"}</span> ·{" "}
              {syncStatus?.discogs_configured ? (
                <span className="text-emerald-400">Token configured</span>
              ) : (
                <span className="text-rose-400">Token missing</span>
              )}{" "}
              · Scheduler:{" "}
              <span className={syncStatus?.scheduler_active ? "text-emerald-400" : "text-slate-400"}>
                {syncStatus?.scheduler_active ? "Active" : "Paused"}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={running || !syncStatus?.discogs_configured}
              onClick={() => onTriggerSync("light")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/40 hover:text-amber-300 disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
              Light Sync (~5s)
            </button>
            <button
              type="button"
              disabled={running || !syncStatus?.discogs_configured}
              onClick={() => onTriggerSync("prices")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Refresh All Prices (~2m)
            </button>
            <button
              type="button"
              disabled={running || !syncStatus?.discogs_configured}
              onClick={() => onTriggerSync("full")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
              Full Sync + Prices
            </button>
          </div>
        </div>

        {running && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
            <div className="mb-1.5 flex items-center justify-between text-xs text-amber-200">
              <span>{syncStatus?.progress.message || "Running..."}</span>
              <span className="font-mono tabular-nums">
                {syncStatus?.progress.current}/{syncStatus?.progress.total} ({pct}%)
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
      </section>

      {/* Settings Form */}
      {form && (
        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-white">Scheduler &amp; Valuation Settings</h2>
            {toast && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] text-emerald-300">
                <Check className="h-3 w-3" /> {toast}
              </span>
            )}
          </div>
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <label className="flex items-center gap-2.5 rounded-xl border border-[#263044] bg-[#0f131b] px-3 py-2.5 text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={form.scheduler_enabled}
                  onChange={(e) => setForm({ ...form, scheduler_enabled: e.target.checked })}
                  className="accent-amber-500"
                />
                Enable daily auto-sync ({syncStatus?.timezone || "local"})
              </label>

              <label className="block">
                <span className="text-[11px] text-slate-400">Daily Sync Time (HH:MM)</span>
                <div className="mt-1 flex gap-2">
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={form.daily_sync_hour}
                    onChange={(e) =>
                      setForm({ ...form, daily_sync_hour: Number(e.target.value) })
                    }
                    className="w-20 rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white"
                  />
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={form.daily_sync_minute}
                    onChange={(e) =>
                      setForm({ ...form, daily_sync_minute: Number(e.target.value) })
                    }
                    className="w-20 rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white"
                  />
                </div>
              </label>

              <label className="block">
                <span className="text-[11px] text-slate-400">Price Refresh Cadence</span>
                <select
                  value={form.price_refresh_mode}
                  onChange={(e) =>
                    setForm({ ...form, price_refresh_mode: e.target.value as PriceRefreshMode })
                  }
                  className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 text-xs text-white"
                >
                  <option value="daily">Daily full (~1.8 min/day, recommended)</option>
                  <option value="weekly">Weekly full</option>
                  <option value="rolling">Daily rolling batch</option>
                </select>
              </label>

              <label className="block">
                <span className="text-[11px] text-slate-400">Placeholder Floor (USD)</span>
                <input
                  type="number"
                  step="0.25"
                  min="0"
                  value={form.price_floor_usd}
                  onChange={(e) =>
                    setForm({ ...form, price_floor_usd: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white"
                />
              </label>

              {form.price_refresh_mode === "weekly" && (
                <label className="block">
                  <span className="text-[11px] text-slate-400">Weekly Refresh Day</span>
                  <select
                    value={form.price_refresh_weekday}
                    onChange={(e) =>
                      setForm({ ...form, price_refresh_weekday: Number(e.target.value) })
                    }
                    className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 text-xs text-white"
                  >
                    {WEEKDAYS.map((day, idx) => (
                      <option key={day} value={idx}>
                        {day}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {form.price_refresh_mode === "rolling" && (
                <label className="block">
                  <span className="text-[11px] text-slate-400">Rolling Batch Size</span>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={form.rolling_batch_size}
                    onChange={(e) =>
                      setForm({ ...form, rolling_batch_size: Number(e.target.value) })
                    }
                    className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white"
                  />
                </label>
              )}
            </div>

            <div>
              <span className="text-[11px] text-slate-400">FX Rates to USD</span>
              <div className="mt-1.5 grid grid-cols-2 gap-3 sm:grid-cols-5">
                {Object.entries(form.fx_rates).map(([code, rate]) => (
                  <label key={code} className="block">
                    <span className="text-[11px] font-medium text-slate-300">{code}</span>
                    <input
                      type="number"
                      step="0.0001"
                      min="0.0001"
                      disabled={code === "USD"}
                      value={rate}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          fx_rates: {
                            ...form.fx_rates,
                            [code]: Number(e.target.value),
                          },
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-1.5 font-mono text-xs text-white disabled:opacity-50"
                    />
                  </label>
                ))}
              </div>
            </div>

            <div className="border-t border-[#222938] pt-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">Wantlist Price Monitor</h3>
                  <p className="text-[11px] text-slate-400">
                    Tiered background polling via Discogs marketplace stats (change-only history).
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!syncStatus?.discogs_configured}
                  onClick={onRefreshWantlistBaseline}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-40"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Run Silent Baseline Seed
                </button>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <label className="flex items-center gap-2.5 rounded-xl border border-[#263044] bg-[#0f131b] px-3 py-2.5 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={form.wantlist_monitor_enabled}
                    onChange={(e) =>
                      setForm({ ...form, wantlist_monitor_enabled: e.target.checked })
                    }
                    className="accent-amber-500"
                  />
                  Enable monitor
                </label>
                <label className="block">
                  <span className="text-[11px] text-slate-400">High Interval (min)</span>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={form.wantlist_high_interval_minutes}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        wantlist_high_interval_minutes: Number(e.target.value),
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-slate-400">Normal Interval (min)</span>
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    value={form.wantlist_normal_interval_minutes}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        wantlist_normal_interval_minutes: Number(e.target.value),
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-slate-400">Drop Alert Threshold (%)</span>
                  <input
                    type="number"
                    step="1"
                    min={1}
                    max={95}
                    value={form.wantlist_drop_pct_threshold}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        wantlist_drop_pct_threshold: Number(e.target.value),
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-slate-400">Alert Cooldown (hrs)</span>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    value={form.wantlist_alert_cooldown_hours}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        wantlist_alert_cooldown_hours: Number(e.target.value),
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 font-mono text-xs text-white"
                  />
                </label>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? "Saving..." : "Save Settings"}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Backup & Export */}
      <section className="rounded-2xl border border-[#222938] bg-[#131720] p-5">
        <h2 className="mb-1 text-base font-semibold text-white">Backup &amp; Export</h2>
        <p className="mb-3 text-xs text-slate-400">
          Download portable snapshots of your purchase ledger, preorders, unassigned purchases, and price history.
        </p>
        <div className="flex flex-wrap gap-2.5">
          <a
            href="/api/export/json"
            download
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3347] bg-[#0f131b] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/40 hover:text-amber-300"
          >
            <Download className="h-3.5 w-3.5" />
            Download JSON Backup
          </a>
          <a
            href="/api/export/csv"
            download
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3347] bg-[#0f131b] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/40 hover:text-amber-300"
          >
            <Download className="h-3.5 w-3.5" />
            Download Purchases CSV
          </a>
        </div>
      </section>

      {/* Sync Run Log */}
      <section className="rounded-2xl border border-[#222938] bg-[#131720] p-5">
        <h2 className="mb-3 text-base font-semibold text-white">Recent Sync Runs</h2>
        {runs.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">No sync runs recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead>
                <tr className="border-b border-[#222938] text-[11px] uppercase text-slate-500">
                  <th className="py-2 pr-3 font-medium">Job</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Started</th>
                  <th className="px-3 py-2 text-right font-medium">Items</th>
                  <th className="px-3 py-2 text-right font-medium">Deep</th>
                  <th className="px-3 py-2 text-right font-medium">Prices</th>
                  <th className="px-3 py-2 text-right font-medium">New</th>
                  <th className="py-2 pl-3 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1d2433]">
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 pr-3 font-mono text-slate-200">{r.job_type}</td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          r.status === "success"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : r.status === "failed"
                              ? "bg-rose-500/20 text-rose-300"
                              : "bg-amber-500/20 text-amber-300"
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-400">
                      {r.started_at.slice(0, 19).replace("T", " ")}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                      {r.items_synced}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                      {r.deep_fetched}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                      {r.prices_refreshed}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                      {r.new_releases}
                    </td>
                    <td className="max-w-[260px] truncate py-2.5 pl-3 text-[11px] text-slate-400">
                      {r.error_message || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
