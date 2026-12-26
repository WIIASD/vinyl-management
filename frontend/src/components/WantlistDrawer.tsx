import { Bell, Check, ExternalLink, RefreshCw, Save, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { formatRelativeTime, formatUsd } from "../lib/format";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useBodyScrollLock, useScrollPointerGuard } from "../lib/useDrawerBehavior";
import {
  formatTrackedLowTooltip,
  formatTrackingContext,
  type WantlistDetailWithTracking,
  wantlistAlertLabel,
} from "../lib/wantlistHelpers";
import type { WantlistPriority } from "../types";
import { CoverArt } from "./CoverArt";
import { DrawerPriceChart } from "./DrawerPriceChart";

interface WantlistDrawerProps {
  releaseId: number | null;
  discogsConfigured: boolean;
  onClose: () => void;
  onChanged: () => void;
}

function alertLabel(type: string): string {
  return wantlistAlertLabel(type);
}

export function WantlistDrawer({
  releaseId,
  discogsConfigured,
  onClose,
  onChanged,
}: WantlistDrawerProps) {
  const [detail, setDetail] = useState<WantlistDetailWithTracking | null>(null);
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

  const scrollRef = useRef<HTMLDivElement>(null);
  useBodyScrollLock(releaseId !== null);
  useScrollPointerGuard(scrollRef, releaseId !== null);
  const { mounted, exiting } = useAnimatedMount(releaseId !== null, 210);
  const lastReleaseIdRef = useRef<number | null>(releaseId);
  if (releaseId !== null) lastReleaseIdRef.current = releaseId;
  const displayReleaseId = releaseId ?? lastReleaseIdRef.current;

  const chartData = useMemo(
    () =>
      (detail?.price_events ?? [])
        .filter((ev): ev is typeof ev & { lowest_price: number } => ev.lowest_price !== null)
        .map((ev) => ({
          date: ev.observed_at.slice(0, 16).replace("T", " "),
          label: ev.observed_at.slice(5, 10),
          price: ev.lowest_price,
        })),
    [detail?.price_events],
  );

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3000);
  };

  useEffect(() => {
    if (releaseId === null) {
      return undefined;
    }
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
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
    if (!mounted) {
      setDetail(null);
      lastReleaseIdRef.current = null;
    }
  }, [mounted]);

  useEffect(() => {
    if (releaseId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [releaseId, onClose]);

  if (!mounted || displayReleaseId === null) return null;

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

  const releaseUrl = `https://www.discogs.com/release/${displayReleaseId}`;
  const buyUrl = `https://www.discogs.com/sell/release/${displayReleaseId}?sort=price%2Casc&ev=rb`;
  const historyUrl = `https://www.discogs.com/sell/history/${displayReleaseId}`;

  return (
    <div
      aria-hidden={exiting || undefined}
      className={`fixed inset-0 z-40 flex justify-end ${exiting ? "pointer-events-none" : ""}`}
    >
      <div
        className={`fixed inset-0 bg-[#0c0a08]/75 ${
          exiting ? "modal-backdrop-exit" : "modal-backdrop-enter"
        }`}
        onClick={onClose}
      />
      <aside
        className={`drawer-panel relative z-10 flex h-full w-full max-w-xl flex-col overflow-hidden border-l border-ink/[0.14] bg-surface shadow-[-12px_0_40px_rgba(0,0,0,0.62)] ${
          exiting ? "drawer-panel-exit" : "drawer-panel-enter"
        }`}
      >
        <div className="flex items-center justify-between border-b border-ink/[0.12] bg-canvas-deep/55 px-5 py-3.5">
          <div className="flex items-center gap-2.5 text-xs text-muted">
            <a
              href={releaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="View release on Discogs"
              title="View release on Discogs"
              className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.06em] text-muted transition hover:text-accent"
            >
              #{displayReleaseId}
              <ExternalLink className="h-3 w-3" />
            </a>
            {toast && (
              <span className="inline-flex items-center gap-1 rounded-[2px] border border-gain/35 bg-gain/10 px-2 py-0.5 font-mono text-[10px] font-medium text-gain">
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
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
            >
              <RefreshCw className={`h-3 w-3 ${checking ? "animate-spin" : ""}`} />
              Check Now
            </button>
            <a
              href={buyUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66]"
            >
              Buy Lowest <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close drawer"
              className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div ref={scrollRef} className="drawer-scroll flex-1 space-y-6 overflow-y-auto p-6">
          {loading && <div className="py-16 text-center text-sm text-muted">Loading...</div>}
          {error && (
            <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-4 py-3 text-xs text-[#f0b4ab]">
              {error}
            </div>
          )}

          {detail && !loading && (
            <>
              <div className="flex gap-4 border-b border-ink/[0.1] pb-5">
                <CoverArt
                  src={detail.cover_image || detail.thumb}
                  title={detail.title}
                  className="h-28 w-28 shrink-0 rounded-[1.5px] shadow-[0_14px_26px_rgba(0,0,0,0.55)] ring-1 ring-ink/10"
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <h2 className="font-serif text-xl font-medium leading-tight text-ink">
                    {detail.title}
                  </h2>
                  <p className="font-serif text-sm italic text-accent">
                    {detail.artists.join(", ") || "Unknown Artist"}
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-1 font-mono text-[10px]">
                    {detail.year && (
                      <span className="rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2 py-0.5 text-muted">
                        {detail.year}
                      </span>
                    )}
                    {detail.styles.slice(0, 3).map((s) => (
                      <span
                        key={s}
                        className="rounded-[2px] border border-accent/30 bg-accent/10 px-2 py-0.5 text-accent"
                      >
                        {s}
                      </span>
                    ))}
                    {detail.is_all_time_low && (
                      <span
                        title={formatTrackedLowTooltip(detail)}
                        className="rounded-[2px] border border-[#89b4c4]/40 bg-[#89b4c4]/15 px-2 py-0.5 font-semibold uppercase tracking-[0.04em] text-[#89b4c4]"
                      >
                        Tracked Low
                      </span>
                    )}
                    {detail.blocked_from_sale && (
                      <span className="rounded-[2px] border border-loss/40 bg-loss/10 px-2 py-0.5 text-loss">
                        Blocked from sale
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 font-mono text-[10px] text-dim">
                    <span>Checked {formatRelativeTime(detail.price_updated_at)}</span>
                    <a
                      href={releaseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.06em] text-accent transition hover:underline"
                    >
                      Discogs <ExternalLink className="h-3 w-3" />
                    </a>
                    <a
                      href={historyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.06em] text-accent transition hover:underline"
                    >
                      Sales History <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              </div>

              <div className="border-b border-ink/[0.1] pb-5">
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                      Lowest Price
                    </div>
                    <div className="mt-1 font-serif text-xl font-medium text-ink tabular-nums">
                      {formatUsd(detail.lowest_price)}
                    </div>
                    <div className="font-mono text-[10px] text-muted">
                      {detail.num_for_sale ?? "—"} for sale
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                      Target
                    </div>
                    <div className="mt-1 font-serif text-xl font-medium text-gain tabular-nums">
                      {formatUsd(detail.target_price_usd)}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                      Tracked Low
                    </div>
                    <div className="mt-1 font-serif text-xl font-medium text-[#89b4c4] tabular-nums">
                      {formatUsd(detail.all_time_low)}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                      Tracked High
                    </div>
                    <div className="mt-1 font-serif text-xl font-medium text-muted tabular-nums">
                      {formatUsd(detail.all_time_high)}
                    </div>
                  </div>
                </div>
                <div className="mt-3 font-mono text-[10px] text-dim tabular-nums">
                  {formatTrackingContext(detail)}
                </div>
              </div>

              {/* Price History */}
              <section className="border-b border-ink/[0.1] pb-5">
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-serif text-base font-medium text-ink">Price Events</h3>
                  <span className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                    <span>
                      {chartData.length} recorded change{chartData.length === 1 ? "" : "s"}
                    </span>
                    <a
                      href={historyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.06em] text-accent transition hover:underline"
                    >
                      Sales History <ExternalLink className="h-3 w-3" />
                    </a>
                  </span>
                </div>
                {chartData.length >= 2 ? (
                  <DrawerPriceChart
                    data={chartData}
                    gradientId="wlPriceGrad"
                    strokeColor="#d6a054"
                    referenceValue={detail.target_price_usd}
                    referenceLabel={
                      detail.target_price_usd !== null
                        ? `Target ${formatUsd(detail.target_price_usd)}`
                        : undefined
                    }
                    xDataKey="label"
                    tooltipLabelFromDate
                  />
                ) : (
                  <p className="py-6 text-center text-xs text-dim">
                    Price history chart appears once at least 2 price changes are recorded.
                  </p>
                )}
              </section>

              {/* Watch Settings */}
              <section className={detail.alerts.length > 0 ? "border-b border-ink/[0.1] pb-5" : ""}>
                <h3 className="mb-3 font-serif text-base font-medium text-ink">
                  Watch &amp; Alert Settings
                </h3>
                <form onSubmit={handleSaveWatch} className="space-y-3.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                        Priority
                      </span>
                      <select
                        value={priority}
                        onChange={(e) => setPriority(e.target.value as WantlistPriority)}
                        className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                      >
                        <option value="high">High (Grail)</option>
                        <option value="normal">Normal</option>
                        <option value="paused">Paused (Daily)</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                        Target Price (USD)
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={targetPrice}
                        onChange={(e) => setTargetPrice(e.target.value)}
                        placeholder="Optional"
                        className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                        Drop Alert (%)
                      </span>
                      <input
                        type="number"
                        step="1"
                        min="1"
                        max="95"
                        value={customDropPct}
                        onChange={(e) => setCustomDropPct(e.target.value)}
                        placeholder="Global default"
                        className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-muted">
                    <input
                      type="checkbox"
                      checked={backInStock}
                      onChange={(e) => setBackInStock(e.target.checked)}
                      className="accent-[#d6a054]"
                    />
                    Alert when back in stock (0 → 1+ listings)
                  </label>
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      Personal Notes
                    </span>
                    <textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="e.g. NM+ with OBI, skip picture disc..."
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-2 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                    />
                  </label>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-4 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {saving ? "Saving..." : "Save Watch"}
                    </button>
                  </div>
                </form>
              </section>

              {/* Recent Alerts */}
              {detail.alerts.length > 0 && (
                <section>
                  <h3 className="mb-3 flex items-center gap-2 font-serif text-base font-medium text-ink">
                    <Bell className="h-4 w-4 text-gain" />
                    Recent Alerts ({detail.alerts.length})
                  </h3>
                  <div className="divide-y divide-ink/[0.08] text-xs">
                    {detail.alerts.map((al) => (
                      <div key={al.id} className="flex items-center justify-between py-2.5">
                        <div>
                          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-gain">
                            {alertLabel(al.alert_type)}
                          </span>{" "}
                          <span className="ml-1 font-mono text-ink tabular-nums">
                            {formatUsd(al.new_price)}
                          </span>
                          {al.old_price !== null && (
                            <span className="text-dim"> (was {formatUsd(al.old_price)})</span>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-dim">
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
