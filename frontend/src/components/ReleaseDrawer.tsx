import {
  Check,
  ExternalLink,
  FileText,
  ImagePlus,
  Music2,
  Pencil,
  Save,
  Star,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import {
  extractCleanArtists,
  extractFormatTags,
  formatDateShort,
  formatPct,
  formatUsd,
  valueSourceLabel,
} from "../lib/format";
import { useBodyScrollLock, useScrollPointerGuard } from "../lib/useDrawerBehavior";
import type { FieldInfo, FolderInfo, ReleaseDetail, SeriesMediaType } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { CoverArt } from "./CoverArt";
import { CoverPickerModal } from "./CoverPickerModal";
import { DrawerPriceChart } from "./DrawerPriceChart";
import { FxShippingCalc } from "./FxShippingCalc";
import { mediaTypeLabel } from "./SeriesManagerModal";

const formatMonthDay = (value: string) => String(value).slice(5);

function formatReceiptAmount(amount: number, currency: string | null | undefined): string {
  const code = (currency || "USD").toUpperCase();
  if (code === "USD") return formatUsd(amount);
  return `${amount.toFixed(2)} ${code}`;
}

interface ReleaseDrawerProps {
  releaseId: number | null;
  folders: FolderInfo[];
  fields: FieldInfo[];
  retailers: string[];
  seriesOptions?: string[];
  fxRates: Record<string, number>;
  discogsConfigured: boolean;
  onClose: () => void;
  onChanged: () => void;
  onFilterSeries?: (seriesName: string) => void;
  onFilterArtist?: (artistName: string) => void;
}

const DEFAULT_MEDIA_OPTS = [
  "Mint (M)",
  "Near Mint (NM or M-)",
  "Very Good Plus (VG+)",
  "Very Good (VG)",
  "Good Plus (G+)",
  "Good (G)",
  "Fair (F)",
  "Poor (P)",
];

const DEFAULT_SLEEVE_OPTS = ["Generic", "No Cover", ...DEFAULT_MEDIA_OPTS];

export function ReleaseDrawer({
  releaseId,
  folders,
  fields,
  retailers,
  seriesOptions = [],
  fxRates,
  discogsConfigured,
  onClose,
  onChanged,
  onFilterSeries,
  onFilterArtist,
}: ReleaseDrawerProps) {
  const [detail, setDetail] = useState<ReleaseDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Purchase form
  const [paidUsd, setPaidUsd] = useState("");
  const [retailer, setRetailer] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [purchaseNotes, setPurchaseNotes] = useState("");
  const [purchaseCurrency, setPurchaseCurrency] = useState("USD");
  const [origAmount, setOrigAmount] = useState<number | null>(null);
  const [noReceipt, setNoReceipt] = useState(false);
  const [savingPurchase, setSavingPurchase] = useState(false);

  // Discogs form
  const [rating, setRating] = useState(0);
  const [folderId, setFolderId] = useState(1);
  const [mediaCond, setMediaCond] = useState("");
  const [sleeveCond, setSleeveCond] = useState("");
  const [notesText, setNotesText] = useState("");
  const [savingDiscogs, setSavingDiscogs] = useState(false);

  // Delete confirmation
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteAlsoPurchase, setDeleteAlsoPurchase] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removingReceiptId, setRemovingReceiptId] = useState<number | null>(null);
  const [editingReceiptId, setEditingReceiptId] = useState<number | null>(null);
  const [savingReceiptId, setSavingReceiptId] = useState<number | null>(null);
  const [rcDate, setRcDate] = useState("");
  const [rcCurrency, setRcCurrency] = useState("");
  const [rcItemPrice, setRcItemPrice] = useState("");
  const [rcShipping, setRcShipping] = useState("");
  const [rcTax, setRcTax] = useState("");
  const [rcOrderTotal, setRcOrderTotal] = useState("");
  const [rcOrderNumber, setRcOrderNumber] = useState("");
  const [rcRetailer, setRcRetailer] = useState("");
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);

  // Franchise / series inline editor
  const [editingSeries, setEditingSeries] = useState(false);
  const [seriesDraftName, setSeriesDraftName] = useState("");
  const [seriesDraftMedia, setSeriesDraftMedia] = useState<SeriesMediaType>("other");
  const [savingSeries, setSavingSeries] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  useBodyScrollLock(releaseId !== null);
  useScrollPointerGuard(scrollRef, releaseId !== null);

  const chartData = useMemo(
    () =>
      (detail?.price_history ?? [])
        .filter((pt): pt is typeof pt & { lowest_price: number } => pt.lowest_price !== null)
        .map((pt) => ({
          date: pt.snapshot_date,
          price: pt.lowest_price,
        })),
    [detail?.price_history],
  );

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  useEffect(() => {
    if (releaseId === null) {
      setDetail(null);
      return;
    }
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getRelease(releaseId)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        setPaidUsd(data.purchase ? String(data.purchase.price_usd) : "");
        setRetailer(data.purchase?.retailer ?? "");
        setPurchaseDate(data.purchase?.purchase_date ?? "");
        setPurchaseNotes(data.purchase?.notes ?? "");
        setPurchaseCurrency(data.purchase?.currency ?? "USD");
        setOrigAmount(data.purchase?.original_amount ?? null);
        setNoReceipt(Boolean(data.purchase?.no_receipt));

        setRating(data.rating || 0);
        setFolderId(data.folder_id || 1);
        setMediaCond(data.media_condition ?? "");
        setSleeveCond(data.sleeve_condition ?? "");
        setNotesText(data.notes_text ?? "");
        setEditingSeries(false);
        setSeriesDraftName(data.series?.name ?? "");
        setSeriesDraftMedia(data.series?.media_type ?? "other");
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load release");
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

  const mediaField = fields.find((f) => f.field_id === 1);
  const sleeveField = fields.find((f) => f.field_id === 2);
  const mediaOpts = mediaField?.options?.length ? mediaField.options : DEFAULT_MEDIA_OPTS;
  const sleeveOpts = sleeveField?.options?.length ? sleeveField.options : DEFAULT_SLEEVE_OPTS;
  const writableFolders = folders.filter((f) => f.folder_id !== 0);

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const price = parseFloat(paidUsd);
    if (Number.isNaN(price) || price < 0 || !retailer.trim()) {
      setError("Enter a valid price and retailer name.");
      return;
    }
    setSavingPurchase(true);
    setError(null);
    try {
      await api.upsertPurchase(detail.release_id, {
        price_usd: price,
        retailer: retailer.trim(),
        purchase_date: purchaseDate || null,
        currency: purchaseCurrency,
        original_amount: origAmount ?? price,
        notes: purchaseNotes.trim() || null,
        no_receipt: noReceipt,
      });
      const refreshed = await api.getRelease(detail.release_id);
      setDetail(refreshed);
      onChanged();
      showToast("Purchase saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save purchase");
    } finally {
      setSavingPurchase(false);
    }
  };

  const handleClearPurchase = async () => {
    if (!detail || !detail.purchase) return;
    setSavingPurchase(true);
    setError(null);
    try {
      await api.deletePurchase(detail.release_id);
      const refreshed = await api.getRelease(detail.release_id);
      setDetail(refreshed);
      setPaidUsd("");
      setRetailer("");
      setPurchaseDate("");
      setPurchaseNotes("");
      setNoReceipt(false);
      onChanged();
      showToast("Purchase cleared");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear purchase");
    } finally {
      setSavingPurchase(false);
    }
  };

  const handleSaveDiscogs = async () => {
    if (!detail) return;
    setSavingDiscogs(true);
    setError(null);
    try {
      const updated = await api.updateDiscogs(detail.release_id, {
        rating,
        folder_id: folderId,
        media_condition: mediaCond,
        sleeve_condition: sleeveCond,
        notes_text: notesText,
      });
      setDetail(updated);
      onChanged();
      showToast("Saved to Discogs");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update Discogs");
    } finally {
      setSavingDiscogs(false);
    }
  };

  const handleSaveSeries = async (seriesName: string | null, mediaType: SeriesMediaType) => {
    if (!detail) return;
    setSavingSeries(true);
    setError(null);
    try {
      const res = await api.setReleaseSeries(detail.release_id, {
        series_name: seriesName,
        media_type: mediaType,
      });
      setDetail((cur) => (cur ? { ...cur, series: res.series } : cur));
      setEditingSeries(false);
      setSeriesDraftName(res.series?.name ?? "");
      setSeriesDraftMedia(res.series?.media_type ?? "other");
      onChanged();
      showToast(res.series ? "Franchise saved" : "Franchise cleared");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save franchise");
    } finally {
      setSavingSeries(false);
    }
  };

  const handleDeleteRelease = async () => {
    if (!detail) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteRelease(detail.release_id, deleteAlsoPurchase);
      setConfirmDelete(false);
      onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete release");
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="fixed inset-0 bg-black/70" onClick={onClose} />
      <aside className="drawer-panel relative z-10 flex h-full w-full max-w-2xl flex-col overflow-hidden border-l border-[#222938] bg-[#0e121a] shadow-[-8px_0_24px_rgba(0,0,0,0.45)]">
        {/* Top bar */}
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
            {detail && (
              <a
                href={`https://www.discogs.com/release/${detail.release_id}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3347] px-2.5 py-1.5 text-xs text-slate-300 hover:border-amber-500/40 hover:text-amber-300"
              >
                Discogs <ExternalLink className="h-3 w-3" />
              </a>
            )}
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

        {/* Body */}
        <div ref={scrollRef} className="drawer-scroll flex-1 space-y-6 overflow-y-auto p-5">
          {loading && <div className="py-16 text-center text-sm text-slate-400">Loading release...</div>}
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
              {error}
            </div>
          )}

          {detail && !loading && (
            <>
              {/* Hero */}
              <div className="flex flex-col gap-5 sm:flex-row">
                <div className="flex shrink-0 flex-col gap-2">
                  <CoverArt
                    src={detail.cover_image || detail.thumb}
                    title={detail.title}
                    className="h-44 w-44 shrink-0 rounded-xl shadow-lg ring-1 ring-white/10"
                  />
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCoverPickerOpen(true)}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:border-amber-500/40 hover:text-amber-300"
                    >
                      <ImagePlus className="h-3 w-3" />
                      Change Cover
                    </button>
                    {detail.cover_audit?.status === "flagged" && (
                      <span className="rounded-md bg-amber-500/20 px-1.5 py-1 text-[10px] font-semibold text-amber-300">
                        Flag
                      </span>
                    )}
                    {detail.cover_source && detail.cover_source !== "discogs" && (
                      <span className="rounded-md bg-emerald-500/20 px-1.5 py-1 text-[10px] font-semibold text-emerald-300">
                        HD
                      </span>
                    )}
                  </div>
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <h2 className="text-xl font-bold leading-tight text-white">{detail.title}</h2>
                  <p className="flex flex-wrap items-center gap-x-1 text-sm font-medium text-amber-300">
                    {(() => {
                      const cleanArtists = extractCleanArtists(detail.artists);
                      if (cleanArtists.length === 0) return "Unknown Artist";
                      return cleanArtists.map((artist, idx) => {
                        const isVarious =
                          artist.toLowerCase() === "various" ||
                          artist.toLowerCase() === "various artists";
                        return (
                          <span key={artist} className="inline-flex items-center">
                            {idx > 0 && <span className="mr-1 text-amber-300/60">,</span>}
                            {onFilterArtist && !isVarious ? (
                              <button
                                type="button"
                                onClick={() => {
                                  onFilterArtist(artist);
                                  onClose();
                                }}
                                className="hover:text-amber-200 hover:underline"
                              >
                                {artist}
                              </button>
                            ) : (
                              <span>{artist}</span>
                            )}
                          </span>
                        );
                      });
                    })()}
                  </p>
                  {/* Franchise / Series chip & inline editor */}
                  <div className="pt-0.5">
                    {editingSeries ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleSaveSeries(seriesDraftName.trim() || null, seriesDraftMedia);
                        }}
                        className="flex flex-wrap items-center gap-1.5"
                      >
                        <datalist id="drawer-series-options">
                          {seriesOptions.map((name) => (
                            <option key={name} value={name} />
                          ))}
                        </datalist>
                        <input
                          type="text"
                          list="drawer-series-options"
                          value={seriesDraftName}
                          onChange={(e) => setSeriesDraftName(e.target.value)}
                          placeholder="e.g. Demon Slayer, NieR, Mobile Suit Gundam"
                          aria-label="Franchise name"
                          className="w-48 rounded-md border border-[#2a3347] bg-[#0f131b] px-2 py-1 text-[11px] text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                        />
                        <select
                          aria-label="Franchise media type"
                          value={seriesDraftMedia}
                          onChange={(e) => setSeriesDraftMedia(e.target.value as SeriesMediaType)}
                          className="rounded-md border border-[#2a3347] bg-[#0f131b] px-2 py-1 text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
                        >
                          <option value="anime">Anime</option>
                          <option value="game">Game</option>
                          <option value="movie">Movie</option>
                          <option value="tv">TV</option>
                          <option value="other">Other</option>
                        </select>
                        <button
                          type="submit"
                          disabled={savingSeries}
                          className="rounded-md bg-amber-500 px-2 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                        >
                          Save
                        </button>
                        {detail.series && (
                          <button
                            type="button"
                            disabled={savingSeries}
                            onClick={() => handleSaveSeries(null, "other")}
                            className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            Clear
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={savingSeries}
                          onClick={() => {
                            setEditingSeries(false);
                            setSeriesDraftName(detail.series?.name ?? "");
                            setSeriesDraftMedia(detail.series?.media_type ?? "other");
                          }}
                          className="rounded-md border border-[#2a3347] px-2 py-1 text-[11px] text-slate-400 hover:text-white"
                        >
                          Cancel
                        </button>
                      </form>
                    ) : detail.series ? (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {onFilterSeries ? (
                          <button
                            type="button"
                            onClick={() => {
                              onFilterSeries(detail.series!.name);
                              onClose();
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-medium text-sky-300 hover:bg-sky-500/20"
                          >
                            <span>Franchise: {detail.series.name}</span>
                            <span className="text-[10px] text-sky-400/80">
                              {mediaTypeLabel(detail.series.media_type)}
                            </span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-medium text-sky-300">
                            <span>Franchise: {detail.series.name}</span>
                            <span className="text-[10px] text-sky-400/80">
                              {mediaTypeLabel(detail.series.media_type)}
                            </span>
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label="Edit franchise"
                          onClick={() => {
                            setSeriesDraftName(detail.series?.name ?? "");
                            setSeriesDraftMedia(detail.series?.media_type ?? "other");
                            setEditingSeries(true);
                          }}
                          className="rounded p-1 text-slate-500 hover:bg-[#1c2333] hover:text-sky-300"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setSeriesDraftName("");
                          setSeriesDraftMedia("other");
                          setEditingSeries(true);
                        }}
                        className="rounded-md border border-dashed border-[#2a3347] px-2 py-0.5 text-[11px] text-slate-400 hover:border-sky-500/40 hover:text-sky-300"
                      >
                        + Add Franchise
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                    {detail.year && (
                      <span className="rounded-md bg-[#1c2333] px-2 py-0.5 font-mono text-slate-300">
                        {detail.year}
                      </span>
                    )}
                    {detail.labels.slice(0, 2).map((lbl, idx) => (
                      <span
                        key={`${lbl.name}-${idx}`}
                        className="rounded-md bg-[#1c2333] px-2 py-0.5 text-slate-300"
                      >
                        {lbl.name}
                        {lbl.catno ? ` · ${lbl.catno}` : ""}
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {detail.styles.map((s) => (
                      <span
                        key={s}
                        className="rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-amber-300"
                      >
                        {s}
                      </span>
                    ))}
                    {extractFormatTags(detail.formats).slice(0, 4).map((t) => (
                      <span
                        key={t}
                        className="rounded-md border border-[#2a3347] bg-[#131720] px-2 py-0.5 text-slate-400"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2">
                    <div className="rounded-lg border border-[#222938] bg-[#131720] p-2">
                      <div className="text-[10px] uppercase text-slate-500">Paid</div>
                      <div className="font-mono text-sm font-semibold text-white tabular-nums">
                        {detail.purchase ? formatUsd(detail.purchase.price_usd) : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#222938] bg-[#131720] p-2">
                      <div className="text-[10px] uppercase text-slate-500">
                        Market ({valueSourceLabel(detail.valuation.value_source)})
                      </div>
                      <div className="font-mono text-sm font-semibold text-white tabular-nums">
                        {formatUsd(detail.valuation.fallback_value)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#222938] bg-[#131720] p-2">
                      <div className="text-[10px] uppercase text-slate-500">Gain / Loss</div>
                      <div
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          detail.valuation.gain_usd === null
                            ? "text-slate-500"
                            : detail.valuation.gain_usd >= 0
                              ? "text-emerald-400"
                              : "text-rose-400"
                        }`}
                      >
                        {detail.valuation.gain_pct !== null
                          ? formatPct(detail.valuation.gain_pct)
                          : "—"}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-4 pt-1 text-[11px] text-slate-400">
                    <span>Have: {detail.community.have ?? "—"}</span>
                    <span>Want: {detail.community.want ?? "—"}</span>
                    <span>
                      Community: {detail.community.rating ? detail.community.rating.toFixed(2) : "—"}
                    </span>
                    <span>For sale: {detail.num_for_sale ?? "—"}</span>
                    <span>Added: {formatDateShort(detail.date_added)}</span>
                  </div>
                </div>
              </div>

              {/* Price History */}
              <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Price History</h3>
                  <span className="text-[11px] text-slate-400">
                    {chartData.length} snapshot{chartData.length === 1 ? "" : "s"}
                  </span>
                </div>
                {chartData.length >= 2 ? (
                  <DrawerPriceChart
                    data={chartData}
                    gradientId="relPriceGrad"
                    strokeColor="#f59e0b"
                    referenceValue={detail.purchase?.price_usd ?? null}
                    referenceLabel={
                      detail.purchase ? `Paid ${formatUsd(detail.purchase.price_usd)}` : undefined
                    }
                    formatXAxis={formatMonthDay}
                  />
                ) : (
                  <p className="py-6 text-center text-xs text-slate-500">
                    Not enough price snapshots yet for a chart.
                  </p>
                )}
              </section>

              {/* Purchase Ledger Editor */}
              <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                <h3 className="mb-3 text-sm font-semibold text-white">Purchase Ledger (Local)</h3>
                <form onSubmit={handleSavePurchase} className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Paid Total (USD)</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={paidUsd}
                        onChange={(e) => setPaidUsd(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-2 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                        placeholder="0.00"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Retailer</span>
                      <input
                        type="text"
                        required
                        list="retailer-options"
                        value={retailer}
                        onChange={(e) => setRetailer(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                        placeholder="e.g. Laced Records"
                      />
                      <datalist id="retailer-options">
                        {retailers.map((r) => (
                          <option key={r} value={r} />
                        ))}
                      </datalist>
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Purchase Date</span>
                      <input
                        type="date"
                        value={purchaseDate}
                        onChange={(e) => setPurchaseDate(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-2 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                      />
                    </label>
                  </div>
                  <label className="block">
                    <span className="text-[11px] text-slate-400">Purchase Notes</span>
                    <input
                      type="text"
                      value={purchaseNotes}
                      onChange={(e) => setPurchaseNotes(e.target.value)}
                      placeholder="Order #, shipping breakdown, condition..."
                      className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={noReceipt}
                      onChange={(e) => setNoReceipt(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-[#2a3347] bg-[#0f131b] accent-amber-500"
                    />
                    In-person / no receipt expected
                  </label>
                  <FxShippingCalc
                    fxRates={fxRates}
                    onApply={(usd, snippet, currency, origAmt) => {
                      setPaidUsd(usd.toFixed(2));
                      setPurchaseCurrency(currency);
                      setOrigAmount(origAmt);
                      if (snippet) {
                        setPurchaseNotes((prev) => (prev ? `${prev} | ${snippet}` : snippet));
                      }
                    }}
                  />
                  <div className="flex items-center justify-between pt-1">
                    {detail.purchase ? (
                      <button
                        type="button"
                        onClick={handleClearPurchase}
                        disabled={savingPurchase}
                        className="text-xs text-rose-400 hover:text-rose-300"
                      >
                        Clear purchase entry
                      </button>
                    ) : (
                      <span />
                    )}
                    <button
                      type="submit"
                      disabled={savingPurchase}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {savingPurchase ? "Saving..." : "Save Purchase"}
                    </button>
                  </div>
                </form>
              </section>

              {/* Archived Receipts & Order Details */}
              {(detail.receipts ?? []).length > 0 && (
                <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-white">
                      Archived Receipts & Order Details ({(detail.receipts ?? []).length})
                    </h3>
                  </div>
                  <div className="space-y-2.5">
                    {(detail.receipts ?? []).map((receipt) => {
                      const isPdf = receipt.content_type === "application/pdf";
                      const isEditingRc = editingReceiptId === receipt.receipt_id;
                      const isSavingRc = savingReceiptId === receipt.receipt_id;
                      const parseOptNum = (raw: string): number | null => {
                        const t = raw.trim();
                        if (!t) return null;
                        const n = Number(t);
                        if (!Number.isFinite(n) || n < 0) {
                          throw new Error("Receipt amounts must be non-negative numbers.");
                        }
                        return Math.round(n * 100) / 100;
                      };
                      return (
                        <div
                          key={receipt.id}
                          className="space-y-2.5 rounded-xl border border-[#263044] bg-[#0f131b] p-3"
                        >
                          <div className="flex items-start gap-3">
                            <a
                              href={receipt.file_url}
                              target="_blank"
                              rel="noreferrer"
                              className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#2a3347] bg-[#131720] text-amber-300 hover:border-amber-400"
                            >
                              {isPdf ? (
                                <FileText className="h-5 w-5" />
                              ) : (
                                <img
                                  src={receipt.file_url}
                                  alt={receipt.filename}
                                  className="h-full w-full object-cover"
                                />
                              )}
                            </a>
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <a
                                  href={receipt.file_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex min-w-0 items-center gap-1 text-xs font-semibold text-sky-300 hover:text-sky-200"
                                >
                                  <span className="truncate">{receipt.filename}</span>
                                  <ExternalLink className="h-3 w-3 shrink-0" />
                                </a>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    aria-label={`Edit receipt ${receipt.filename}`}
                                    disabled={removingReceiptId !== null || savingReceiptId !== null}
                                    onClick={() => {
                                      setError(null);
                                      if (isEditingRc) {
                                        setEditingReceiptId(null);
                                        return;
                                      }
                                      setEditingReceiptId(receipt.receipt_id);
                                      setRcDate(receipt.purchase_date ?? "");
                                      setRcCurrency(receipt.currency ?? "");
                                      setRcItemPrice(
                                        receipt.item_price != null ? String(receipt.item_price) : "",
                                      );
                                      setRcShipping(
                                        receipt.shipping_cost != null
                                          ? String(receipt.shipping_cost)
                                          : "",
                                      );
                                      setRcTax(
                                        receipt.tax_amount != null ? String(receipt.tax_amount) : "",
                                      );
                                      setRcOrderTotal(
                                        receipt.order_total != null
                                          ? String(receipt.order_total)
                                          : "",
                                      );
                                      setRcOrderNumber(receipt.order_number ?? "");
                                      setRcRetailer(receipt.retailer_detected ?? "");
                                    }}
                                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] disabled:opacity-40 ${
                                      isEditingRc
                                        ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                                        : "border-[#2a3347] text-slate-300 hover:border-amber-500/40 hover:text-white"
                                    }`}
                                  >
                                    <Pencil className="h-3 w-3" />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Remove receipt ${receipt.filename}`}
                                    disabled={removingReceiptId !== null || savingReceiptId !== null}
                                    onClick={async () => {
                                      setRemovingReceiptId(receipt.receipt_id);
                                      setError(null);
                                      try {
                                        await api.deleteReleaseReceipt(
                                          detail.release_id,
                                          receipt.receipt_id,
                                        );
                                        setDetail((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                receipts: (prev.receipts ?? []).filter(
                                                  (r) => r.receipt_id !== receipt.receipt_id,
                                                ),
                                              }
                                            : prev,
                                        );
                                        if (editingReceiptId === receipt.receipt_id) {
                                          setEditingReceiptId(null);
                                        }
                                        showToast("Receipt unlinked");
                                      } catch (err) {
                                        setError(
                                          err instanceof Error
                                            ? err.message
                                            : "Failed to unlink receipt",
                                        );
                                      } finally {
                                        setRemovingReceiptId(null);
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md border border-[#2a3347] px-2 py-0.5 text-[10px] text-slate-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    Remove
                                  </button>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                {receipt.order_number && (
                                  <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-200">
                                    Order #{receipt.order_number}
                                  </span>
                                )}
                                {receipt.purchase_date && (
                                  <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                    Date {receipt.purchase_date}
                                  </span>
                                )}
                                {receipt.retailer_detected && (
                                  <span className="rounded bg-[#171c28] px-1.5 py-0.5 text-slate-300">
                                    {receipt.retailer_detected}
                                  </span>
                                )}
                                {receipt.item_price != null && (
                                  <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                    Item {formatReceiptAmount(receipt.item_price, receipt.currency)}
                                  </span>
                                )}
                                {receipt.shipping_cost != null && (
                                  <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                    Ship {formatReceiptAmount(receipt.shipping_cost, receipt.currency)}
                                  </span>
                                )}
                                {receipt.tax_amount != null && (
                                  <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                    Tax {formatReceiptAmount(receipt.tax_amount, receipt.currency)}
                                  </span>
                                )}
                                {receipt.order_total != null && (
                                  <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-emerald-300">
                                    Total {formatReceiptAmount(receipt.order_total, receipt.currency)}
                                  </span>
                                )}
                              </div>
                              {receipt.evidence && (
                                <p className="text-[11px] italic text-slate-500">
                                  “{receipt.evidence}”
                                </p>
                              )}
                            </div>
                          </div>

                          {isEditingRc && (
                            <form
                              onSubmit={async (e) => {
                                e.preventDefault();
                                setError(null);
                                let payload;
                                try {
                                  payload = {
                                    purchase_date: rcDate.trim() || null,
                                    currency: rcCurrency.trim() || null,
                                    item_price: parseOptNum(rcItemPrice),
                                    shipping_cost: parseOptNum(rcShipping),
                                    tax_amount: parseOptNum(rcTax),
                                    order_total: parseOptNum(rcOrderTotal),
                                    order_number: rcOrderNumber.trim() || null,
                                    retailer_detected: rcRetailer.trim() || null,
                                  };
                                } catch (err) {
                                  setError(
                                    err instanceof Error ? err.message : "Invalid receipt values",
                                  );
                                  return;
                                }
                                setSavingReceiptId(receipt.receipt_id);
                                try {
                                  const updated = await api.updateReleaseReceipt(
                                    detail.release_id,
                                    receipt.receipt_id,
                                    payload,
                                  );
                                  setDetail((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          receipts: (prev.receipts ?? []).map((r) =>
                                            r.receipt_id === receipt.receipt_id ? updated : r,
                                          ),
                                        }
                                      : prev,
                                  );
                                  setEditingReceiptId(null);
                                  showToast("Receipt details updated");
                                } catch (err) {
                                  setError(
                                    err instanceof Error
                                      ? err.message
                                      : "Failed to update receipt details",
                                  );
                                } finally {
                                  setSavingReceiptId(null);
                                }
                              }}
                              className="space-y-2 border-t border-[#222938] pt-2.5"
                            >
                              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                <label className="block">
                                  <span className="text-[10px] text-slate-400">Date</span>
                                  <input
                                    type="date"
                                    value={rcDate}
                                    onChange={(e) => setRcDate(e.target.value)}
                                    className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[10px] text-slate-400">Currency</span>
                                  <input
                                    type="text"
                                    placeholder="USD"
                                    value={rcCurrency}
                                    onChange={(e) => setRcCurrency(e.target.value)}
                                    className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[10px] text-slate-400">Item Price</span>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={rcItemPrice}
                                    onChange={(e) => setRcItemPrice(e.target.value)}
                                    className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[10px] text-slate-400">Shipping</span>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={rcShipping}
                                    onChange={(e) => setRcShipping(e.target.value)}
                                    className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[10px] text-slate-400">Tax</span>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={rcTax}
                                    onChange={(e) => setRcTax(e.target.value)}
                                    className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[10px] text-slate-400">Order Total</span>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={rcOrderTotal}
                                    onChange={(e) => setRcOrderTotal(e.target.value)}
                                    className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[10px] text-slate-400">Order #</span>
                                  <input
                                    type="text"
                                    value={rcOrderNumber}
                                    onChange={(e) => setRcOrderNumber(e.target.value)}
                                    className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[10px] text-slate-400">Retailer</span>
                                  <input
                                    type="text"
                                    value={rcRetailer}
                                    onChange={(e) => setRcRetailer(e.target.value)}
                                    className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 text-xs text-white focus:border-amber-500 focus:outline-none"
                                  />
                                </label>
                              </div>
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingReceiptId(null)}
                                  className="rounded-lg border border-[#2a3347] px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="submit"
                                  disabled={isSavingRc}
                                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                                >
                                  <Check className="h-3 w-3" />
                                  {isSavingRc ? "Saving..." : "Save"}
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Discogs Live Editor */}
              <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Discogs Entry (Live Sync)</h3>
                  {!discogsConfigured && (
                    <span className="text-[11px] text-amber-400">Token not configured</span>
                  )}
                </div>

                <div className="space-y-3">
                  <div>
                    <span className="text-[11px] text-slate-400">Rating</span>
                    <div className="mt-1 flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          aria-label={`Rate ${star} stars`}
                          onClick={() => setRating(rating === star ? 0 : star)}
                          className="rounded p-1 hover:bg-[#1e2536]"
                        >
                          <Star
                            className={`h-5 w-5 ${
                              star <= rating
                                ? "fill-amber-400 text-amber-400"
                                : "text-slate-600"
                            }`}
                          />
                        </button>
                      ))}
                      {rating > 0 && (
                        <button
                          type="button"
                          onClick={() => setRating(0)}
                          className="ml-2 text-[11px] text-slate-500 hover:text-slate-300"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Media Condition</span>
                      <select
                        value={mediaCond}
                        onChange={(e) => setMediaCond(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                      >
                        <option value="">Unset</option>
                        {mediaOpts.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Sleeve Condition</span>
                      <select
                        value={sleeveCond}
                        onChange={(e) => setSleeveCond(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                      >
                        <option value="">Unset</option>
                        {sleeveOpts.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Folder</span>
                      <select
                        value={folderId}
                        onChange={(e) => setFolderId(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                      >
                        {writableFolders.map((f) => (
                          <option key={f.folder_id} value={f.folder_id}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="block">
                    <span className="text-[11px] text-slate-400">Discogs Notes (Field 3)</span>
                    <textarea
                      rows={3}
                      value={notesText}
                      onChange={(e) => setNotesText(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                    />
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      disabled={!discogsConfigured}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 px-3 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/10 disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove from Discogs
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveDiscogs}
                      disabled={savingDiscogs || !discogsConfigured}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {savingDiscogs ? "Syncing..." : "Save to Discogs"}
                    </button>
                  </div>
                </div>
              </section>

              {/* Tracklist */}
              {detail.tracklist.length > 0 && (
                <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
                    <Music2 className="h-4 w-4 text-amber-400" />
                    Tracklist ({detail.tracklist.filter((t) => t.type !== "heading").length})
                  </h3>
                  <div className="divide-y divide-[#1d2433] text-xs">
                    {detail.tracklist.map((t, i) =>
                      t.type === "heading" ? (
                        <div key={i} className="pb-1 pt-3 font-semibold text-amber-300">
                          {t.title}
                        </div>
                      ) : (
                        <div key={i} className="flex items-center justify-between gap-3 py-1.5">
                          <div className="flex min-w-0 items-center gap-3">
                            <span className="w-8 shrink-0 font-mono text-[11px] text-slate-500">
                              {t.position}
                            </span>
                            <span className="truncate text-slate-200">{t.title}</span>
                          </div>
                          <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                            {t.duration}
                          </span>
                        </div>
                      ),
                    )}
                  </div>
                </section>
              )}

              {/* Videos */}
              {detail.videos.length > 0 && (
                <section className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
                    <Video className="h-4 w-4 text-amber-400" />
                    Videos ({detail.videos.length})
                  </h3>
                  <div className="space-y-1.5 text-xs">
                    {detail.videos.slice(0, 12).map((v, i) => (
                      <a
                        key={i}
                        href={v.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-slate-300 hover:bg-[#1c2333] hover:text-amber-300"
                      >
                        <span className="truncate">{v.title || v.url}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                      </a>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </aside>

      <CoverPickerModal
        open={coverPickerOpen}
        release={detail}
        onUpdated={() => {
          if (detail) {
            api
              .getRelease(detail.release_id)
              .then((refreshed) => setDetail(refreshed))
              .catch(() => {});
          }
          onChanged();
          showToast("Cover updated");
        }}
        onClose={() => setCoverPickerOpen(false)}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="Remove from Discogs Collection?"
        description={`This will permanently remove "${detail?.title ?? ""}" from your Discogs collection and local cache.`}
        confirmLabel="Remove"
        busy={deleting}
        onConfirm={handleDeleteRelease}
        onCancel={() => setConfirmDelete(false)}
        extra={
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={deleteAlsoPurchase}
              onChange={(e) => setDeleteAlsoPurchase(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 accent-rose-500"
            />
            Also delete local purchase ledger record
          </label>
        }
      />
    </div>
  );
}
