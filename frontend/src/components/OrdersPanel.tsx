import { Link2, Package, Plus, Trash2, Unlink } from "lucide-react";
import { useState } from "react";
import { api } from "../lib/api";
import { formatDateShort, formatUsd } from "../lib/format";
import type {
  PreorderRecord,
  PreorderStatus,
  ReleaseSummary,
  UnassignedRecord,
} from "../types";
import { ReleasePickerModal } from "./ReleasePickerModal";

interface OrdersPanelProps {
  preorders: PreorderRecord[];
  unassigned: UnassignedRecord[];
  releases: ReleaseSummary[];
  retailers: string[];
  onRefresh: () => void;
}

export function OrdersPanel({
  preorders,
  unassigned,
  releases,
  retailers,
  onRefresh,
}: OrdersPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [showPreorderForm, setShowPreorderForm] = useState(false);
  const [poTitle, setPoTitle] = useState("");
  const [poPrice, setPoPrice] = useState("");
  const [poRetailer, setPoRetailer] = useState("");
  const [poDate, setPoDate] = useState("");
  const [poNotes, setPoNotes] = useState("");

  const [showUnassignedForm, setShowUnassignedForm] = useState(false);
  const [uaTitle, setUaTitle] = useState("");
  const [uaPrice, setUaPrice] = useState("");
  const [uaRetailer, setUaRetailer] = useState("");
  const [uaDate, setUaDate] = useState("");
  const [uaNotes, setUaNotes] = useState("");

  const [pickerTarget, setPickerTarget] = useState<
    | { kind: "preorder"; item: PreorderRecord }
    | { kind: "unassigned"; item: UnassignedRecord }
    | null
  >(null);

  const handleAddPreorder = async (e: React.FormEvent) => {
    e.preventDefault();
    const price = parseFloat(poPrice);
    if (!poTitle.trim() || !poRetailer.trim() || Number.isNaN(price)) return;
    setBusy(true);
    setError(null);
    try {
      await api.createPreorder({
        title: poTitle.trim(),
        price_usd: price,
        retailer: poRetailer.trim(),
        order_date: poDate || null,
        notes: poNotes.trim() || null,
      });
      setPoTitle("");
      setPoPrice("");
      setPoRetailer("");
      setPoDate("");
      setPoNotes("");
      setShowPreorderForm(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add preorder");
    } finally {
      setBusy(false);
    }
  };

  const handlePreorderStatus = async (id: number, status: PreorderStatus) => {
    setBusy(true);
    setError(null);
    try {
      await api.updatePreorder(id, { status });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update preorder");
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePreorder = async (id: number) => {
    setBusy(true);
    setError(null);
    try {
      await api.deletePreorder(id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete preorder");
    } finally {
      setBusy(false);
    }
  };

  const handleAddUnassigned = async (e: React.FormEvent) => {
    e.preventDefault();
    const price = parseFloat(uaPrice);
    if (!uaTitle.trim() || !uaRetailer.trim() || Number.isNaN(price)) return;
    setBusy(true);
    setError(null);
    try {
      await api.createUnassigned({
        title: uaTitle.trim(),
        price_usd: price,
        retailer: uaRetailer.trim(),
        purchase_date: uaDate || null,
        notes: uaNotes.trim() || null,
      });
      setUaTitle("");
      setUaPrice("");
      setUaRetailer("");
      setUaDate("");
      setUaNotes("");
      setShowUnassignedForm(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add unassigned purchase");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteUnassigned = async (id: number) => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteUnassigned(id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete unassigned purchase");
    } finally {
      setBusy(false);
    }
  };

  const handlePickRelease = async (rel: ReleaseSummary) => {
    if (!pickerTarget) return;
    setBusy(true);
    setError(null);
    try {
      if (pickerTarget.kind === "preorder") {
        await api.arrivePreorder(pickerTarget.item.id, {
          release_id: rel.release_id,
          remove_preorder: false,
        });
      } else {
        await api.assignUnassigned(pickerTarget.item.id, {
          release_id: rel.release_id,
        });
      }
      setPickerTarget(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to assign purchase");
    } finally {
      setBusy(false);
    }
  };

  const activePreordersTotal = preorders
    .filter((p) => p.status !== "arrived")
    .reduce((acc, p) => acc + p.price_usd, 0);
  const unassignedTotal = unassigned.reduce((acc, u) => acc + u.price_usd, 0);

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      <datalist id="global-retailers">
        {retailers.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>

      {/* Preorders */}
      <section className="rounded-2xl border border-[#222938] bg-[#131720] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <Package className="h-4 w-4 text-amber-400" />
              Preorders ({preorders.length})
            </h2>
            <span className="rounded-full bg-[#1a2030] px-2.5 py-0.5 font-mono text-[11px] text-amber-300 tabular-nums">
              Active spend: {formatUsd(activePreordersTotal)}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowPreorderForm((v) => !v)}
            className={
              showPreorderForm
                ? "rounded-lg border border-[#2a3347] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white"
                : "inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            }
          >
            {showPreorderForm ? (
              "Cancel"
            ) : (
              <>
                <Plus className="h-3.5 w-3.5" /> Add Preorder
              </>
            )}
          </button>
        </div>

        {showPreorderForm && (
          <form
            onSubmit={handleAddPreorder}
            className="mt-4 grid grid-cols-1 gap-2 rounded-xl border border-[#263044] bg-[#0f131b] p-3 md:grid-cols-6"
          >
            <input
              type="text"
              required
              placeholder="Album / boxset title"
              value={poTitle}
              onChange={(e) => setPoTitle(e.target.value)}
              className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none md:col-span-2"
            />
            <input
              type="number"
              step="0.01"
              min="0"
              required
              placeholder="Price USD"
              value={poPrice}
              onChange={(e) => setPoPrice(e.target.value)}
              className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
            />
            <input
              type="text"
              required
              list="global-retailers"
              placeholder="Retailer"
              value={poRetailer}
              onChange={(e) => setPoRetailer(e.target.value)}
              className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
            />
            <input
              type="date"
              value={poDate}
              onChange={(e) => setPoDate(e.target.value)}
              className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
            <input
              type="text"
              placeholder="Optional order notes..."
              value={poNotes}
              onChange={(e) => setPoNotes(e.target.value)}
              className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none md:col-span-6"
            />
          </form>
        )}

        <div className="mt-4 space-y-2">
          {preorders.map((po) => (
            <div
              key={po.id}
              className="flex flex-col gap-3 rounded-xl border border-[#263044] bg-[#0f131b] p-3.5 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-white">{po.title}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                      po.status === "arrived"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : po.status === "shipped"
                          ? "bg-sky-500/20 text-sky-300"
                          : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    {po.status}
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-slate-400">
                  <span className="font-mono text-slate-200 tabular-nums">
                    {formatUsd(po.price_usd)}
                  </span>{" "}
                  · {po.retailer} · {formatDateShort(po.order_date)}
                </div>
                {po.notes && <div className="mt-1 text-[11px] text-slate-500">{po.notes}</div>}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={`Status for ${po.title}`}
                  value={po.status}
                  onChange={(e) => handlePreorderStatus(po.id, e.target.value as PreorderStatus)}
                  className="rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 text-[11px] text-slate-300"
                >
                  <option value="pending">Pending</option>
                  <option value="shipped">Shipped</option>
                  <option value="arrived">Arrived</option>
                </select>
                {po.status !== "arrived" && (
                  <button
                    type="button"
                    onClick={() => setPickerTarget({ kind: "preorder", item: po })}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <Link2 className="h-3 w-3" />
                    Arrived → Link
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleDeletePreorder(po.id)}
                  aria-label={`Delete preorder ${po.title}`}
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/10 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
          {preorders.length === 0 && !showPreorderForm && (
            <p className="py-2 text-xs text-slate-500">No preorders tracked.</p>
          )}
        </div>
      </section>

      {/* Unassigned Purchases */}
      {unassigned.length === 0 && !showUnassignedForm ? (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#222938] bg-[#131720] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Unlink className="h-4 w-4 text-amber-400" />
              Unassigned Purchases (0)
            </h2>
            <span className="text-xs text-slate-500">No unassigned purchases</span>
          </div>
          <button
            type="button"
            onClick={() => setShowUnassignedForm(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
          >
            <Plus className="h-3.5 w-3.5" /> Add Unassigned
          </button>
        </section>
      ) : (
        <section className="rounded-2xl border border-[#222938] bg-[#131720] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="flex items-center gap-2 text-base font-semibold text-white">
                <Unlink className="h-4 w-4 text-amber-400" />
                Unassigned Purchases ({unassigned.length})
              </h2>
              <span className="rounded-full bg-[#1a2030] px-2.5 py-0.5 font-mono text-[11px] text-amber-300 tabular-nums">
                Total: {formatUsd(unassignedTotal)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowUnassignedForm((v) => !v)}
              className={
                showUnassignedForm
                  ? "rounded-lg border border-[#2a3347] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white"
                  : "inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              }
            >
              {showUnassignedForm ? (
                "Cancel"
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" /> Add Unassigned
                </>
              )}
            </button>
          </div>

          {showUnassignedForm && (
            <form
              onSubmit={handleAddUnassigned}
              className="mt-4 grid grid-cols-1 gap-2 rounded-xl border border-[#263044] bg-[#0f131b] p-3 md:grid-cols-6"
            >
              <input
                type="text"
                required
                placeholder="Release title"
                value={uaTitle}
                onChange={(e) => setUaTitle(e.target.value)}
                className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none md:col-span-2"
              />
              <input
                type="number"
                step="0.01"
                min="0"
                required
                placeholder="Price USD"
                value={uaPrice}
                onChange={(e) => setUaPrice(e.target.value)}
                className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
              />
              <input
                type="text"
                required
                list="global-retailers"
                placeholder="Retailer"
                value={uaRetailer}
                onChange={(e) => setUaRetailer(e.target.value)}
                className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
              />
              <input
                type="date"
                value={uaDate}
                onChange={(e) => setUaDate(e.target.value)}
                className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
              <input
                type="text"
                placeholder="Optional notes..."
                value={uaNotes}
                onChange={(e) => setUaNotes(e.target.value)}
                className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none md:col-span-6"
              />
            </form>
          )}

          {unassigned.length > 0 && (
            <div className="mt-4 space-y-2">
              {unassigned.map((ua) => (
                <div
                  key={ua.id}
                  className="flex flex-col gap-3 rounded-xl border border-[#263044] bg-[#0f131b] p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-white">{ua.title}</div>
                    <div className="mt-0.5 text-xs text-slate-400">
                      <span className="font-mono text-slate-200 tabular-nums">
                        {formatUsd(ua.price_usd)}
                      </span>{" "}
                      · {ua.retailer} · {formatDateShort(ua.purchase_date)}
                    </div>
                    {ua.notes && <div className="mt-1 text-[11px] text-slate-500">{ua.notes}</div>}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPickerTarget({ kind: "unassigned", item: ua })}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <Link2 className="h-3 w-3" />
                      Match to Release
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteUnassigned(ua.id)}
                      aria-label={`Delete unassigned ${ua.title}`}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/10 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <ReleasePickerModal
        open={pickerTarget !== null}
        title={
          pickerTarget?.kind === "preorder"
            ? "Mark Preorder Arrived & Link Release"
            : "Match Unassigned Purchase to Release"
        }
        subtitle={
          pickerTarget
            ? `${pickerTarget.item.title} (${formatUsd(pickerTarget.item.price_usd)} · ${pickerTarget.item.retailer})`
            : undefined
        }
        releases={releases}
        onPick={handlePickRelease}
        onClose={() => setPickerTarget(null)}
      />
    </div>
  );
}
