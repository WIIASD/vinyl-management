import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Heart,
  Link2,
  Package,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../lib/api";
import { formatDateShort, formatUsd } from "../lib/format";
import type {
  DiscogsReleasePreview,
  FolderInfo,
  OrderType,
  PreorderArriveInput,
  PreorderRecord,
  PreorderStatus,
  ReleaseSummary,
  UnassignedRecord,
} from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { CoverArt } from "./CoverArt";
import { OrderArriveModal } from "./OrderArriveModal";
import { OrderDiscogsLinkModal } from "./OrderDiscogsLinkModal";
import { ReleasePickerModal } from "./ReleasePickerModal";

function resolveOrderType(po: PreorderRecord): OrderType {
  return po.order_type === "order" ? "order" : "preorder";
}

interface OrdersPanelProps {
  preorders: PreorderRecord[];
  unassigned: UnassignedRecord[];
  releases: ReleaseSummary[];
  retailers: string[];
  folders?: FolderInfo[];
  onRefresh: () => void;
  onScanPreorderReceipt?: () => void;
}

export function OrdersPanel({
  preorders,
  unassigned,
  releases,
  retailers,
  folders = [],
  onRefresh,
  onScanPreorderReceipt,
}: OrdersPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ message: string; warnings: string[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const [showPreorderForm, setShowPreorderForm] = useState(false);
  const [poOrderType, setPoOrderType] = useState<OrderType>("order");
  const [poTitle, setPoTitle] = useState("");
  const [poPrice, setPoPrice] = useState("");
  const [poRetailer, setPoRetailer] = useState("");
  const [poDate, setPoDate] = useState("");
  const [poExpectedShip, setPoExpectedShip] = useState("");
  const [poNotes, setPoNotes] = useState("");
  const [poDraftLink, setPoDraftLink] = useState<DiscogsReleasePreview | null>(null);
  const [typeFilter, setTypeFilter] = useState<"all" | OrderType>("all");
  const [archiveExpanded, setArchiveExpanded] = useState(false);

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
  const [linkTarget, setLinkTarget] = useState<
    | { kind: "draft" }
    | { kind: "preorder"; item: PreorderRecord }
    | null
  >(null);
  const [arriveTarget, setArriveTarget] = useState<PreorderRecord | null>(null);
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<
    | { kind: "preorder"; item: PreorderRecord }
    | { kind: "unassigned"; item: UnassignedRecord }
    | null
  >(null);

  const [editingOrderId, setEditingOrderId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editPrice, setEditPrice] = useState("");
  const [editRetailer, setEditRetailer] = useState("");
  const [editOrderDate, setEditOrderDate] = useState("");
  const [editExpectedShip, setEditExpectedShip] = useState("");
  const [editOrderNumber, setEditOrderNumber] = useState("");
  const [editNotes, setEditNotes] = useState("");

  const collectionReleaseIds = useMemo(
    () => new Set(releases.map((r) => r.release_id)),
    [releases],
  );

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
        expected_ship_date: poExpectedShip.trim() || null,
        order_type: poOrderType,
        notes: poNotes.trim() || null,
        ...(poDraftLink
          ? {
              linked_release_id: poDraftLink.release_id,
              linked_release_meta: {
                release_id: poDraftLink.release_id,
                title: poDraftLink.title,
                artists: poDraftLink.artists,
                year: poDraftLink.year,
                thumb: poDraftLink.thumb,
                cover_image: poDraftLink.cover_image,
                format_summary: poDraftLink.format_summary,
                catno: poDraftLink.catno,
                label: poDraftLink.label,
              },
            }
          : {}),
      });
      setPoOrderType("order");
      setPoTitle("");
      setPoPrice("");
      setPoRetailer("");
      setPoDate("");
      setPoExpectedShip("");
      setPoNotes("");
      setPoDraftLink(null);
      setShowPreorderForm(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add order");
    } finally {
      setBusy(false);
    }
  };

  const handlePreorderType = async (id: number, orderType: OrderType) => {
    setBusy(true);
    setError(null);
    try {
      await api.updatePreorder(id, { order_type: orderType });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update order type");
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
      setError(err instanceof Error ? err.message : "Failed to update order");
    } finally {
      setBusy(false);
    }
  };

  const openOrderEditor = (po: PreorderRecord) => {
    setError(null);
    if (editingOrderId === po.id) {
      setEditingOrderId(null);
      return;
    }
    setEditingOrderId(po.id);
    setEditTitle(po.title);
    setEditPrice(String(po.price_usd));
    setEditRetailer(po.retailer);
    setEditOrderDate(po.order_date ?? "");
    setEditExpectedShip(po.expected_ship_date ?? "");
    setEditOrderNumber(po.order_number ?? "");
    setEditNotes(po.notes ?? "");
  };

  const handleSaveOrderEdit = async (e: React.FormEvent, po: PreorderRecord) => {
    e.preventDefault();
    const title = editTitle.trim();
    const retailer = editRetailer.trim();
    const price = Number(editPrice.trim());
    if (!title) {
      setError("Order title cannot be empty.");
      return;
    }
    if (!retailer) {
      setError("Retailer cannot be empty.");
      return;
    }
    if (!editPrice.trim() || !Number.isFinite(price) || price < 0) {
      setError("Price USD must be a non-negative number.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.updatePreorder(po.id, {
        title,
        price_usd: Math.round(price * 100) / 100,
        retailer,
        order_date: editOrderDate.trim() || null,
        expected_ship_date: editExpectedShip.trim() || null,
        order_number: editOrderNumber.trim() || null,
        notes: editNotes.trim() || null,
      });
      setEditingOrderId(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update order");
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePreorder = async (id: number) => {
    setBusy(true);
    setError(null);
    try {
      await api.deletePreorder(id);
      if (editingOrderId === id) {
        setEditingOrderId(null);
      }
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete order");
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

  const handleConfirmDelete = async () => {
    if (!confirmDeleteTarget) return;
    if (confirmDeleteTarget.kind === "preorder") {
      await handleDeletePreorder(confirmDeleteTarget.item.id);
    } else {
      await handleDeleteUnassigned(confirmDeleteTarget.item.id);
    }
    setConfirmDeleteTarget(null);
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

  const handleSelectDiscogsLink = async (preview: DiscogsReleasePreview) => {
    if (!linkTarget) return;
    if (linkTarget.kind === "draft") {
      setPoDraftLink(preview);
      if (!poTitle.trim()) {
        setPoTitle(
          preview.artists.length > 0
            ? `${preview.artists.join(", ")} — ${preview.title}`
            : preview.title,
        );
      }
      setLinkTarget(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.linkPreorderDiscogs(linkTarget.item.id, {
        release_id: preview.release_id,
        preview,
      });
      setLinkTarget(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to link Discogs release");
    } finally {
      setBusy(false);
    }
  };

  const handleUnlinkPreorder = async (id: number) => {
    setBusy(true);
    setError(null);
    try {
      await api.linkPreorderDiscogs(id, { release_id: null, url_or_id: null });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unlink Discogs release");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmArrive = async (payload: PreorderArriveInput) => {
    if (!arriveTarget) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.arrivePreorder(arriveTarget.id, payload);
      const parts = [
        res.added_to_discogs
          ? `Added "${arriveTarget.title}" to Discogs (#${res.release_id})`
          : `Linked "${arriveTarget.title}" locally (#${res.release_id})`,
      ];
      if (res.removed_from_wantlist) parts.push("and removed from Wantlist");
      setNotice({
        message: `${parts.join(" ")}.`,
        warnings: res.warnings || [],
      });
      setArriveTarget(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to mark order arrived");
    } finally {
      setBusy(false);
    }
  };

  const activePreorders = preorders.filter((p) => p.status !== "arrived");
  const arrivedPreorders = preorders.filter((p) => p.status === "arrived");
  const activeOrderCount = activePreorders.filter((p) => resolveOrderType(p) === "order").length;
  const activePreorderCount = activePreorders.length - activeOrderCount;
  const filteredActivePreorders =
    typeFilter === "all"
      ? activePreorders
      : activePreorders.filter((p) => resolveOrderType(p) === typeFilter);
  const activePreordersTotal = activePreorders.reduce((acc, p) => acc + p.price_usd, 0);
  const arrivedPreordersTotal = arrivedPreorders.reduce((acc, p) => acc + p.price_usd, 0);
  const unassignedTotal = unassigned.reduce((acc, u) => acc + u.price_usd, 0);

  const renderOrderRow = (po: PreorderRecord, archived = false) => {
    const poType = resolveOrderType(po);
    const isPreorder = poType === "preorder";
    const isEditing = editingOrderId === po.id;
    return (
      <div
        key={po.id}
        className={`py-2.5 sm:py-3.5 ${
          archived ? "opacity-80 transition-opacity hover:opacity-100" : ""
        }`}
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-serif text-[15px] text-ink">{po.title}</span>
              <span
                className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] ${
                  isPreorder
                    ? "border-accent/45 bg-accent/15 text-accent"
                    : "border-ink/[0.18] bg-canvas-deep text-muted"
                }`}
              >
                {isPreorder ? "PRE-ORDER" : "ORDER"}
              </span>
              <span
                className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] ${
                  po.status === "arrived"
                    ? "border-gain/35 bg-gain/10 text-gain"
                    : po.status === "shipped"
                      ? "border-[#89b4c4]/35 bg-[#89b4c4]/10 text-[#89b4c4]"
                      : "border-accent/35 bg-accent/10 text-accent"
                }`}
              >
                {po.status}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
              <span className="font-mono text-ink tabular-nums">
                {formatUsd(po.price_usd)}
              </span>
              <span>· {po.retailer}</span>
              <span>· {formatDateShort(po.order_date)}</span>
              {po.expected_ship_date && (
                <span
                  className={`font-mono text-[11px] ${
                    isPreorder ? "text-accent" : "text-[#89b4c4]"
                  }`}
                >
                  · {isPreorder ? "Est. ship:" : "Est. delivery:"} {po.expected_ship_date}
                </span>
              )}
            </div>
            {(po.order_number || po.receipt_url) && (
              <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                {po.order_number && (
                  <span className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                    Order #{po.order_number}
                  </span>
                )}
                {po.receipt_url && (
                  <a
                    href={po.receipt_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 text-[#89b4c4] transition hover:border-[#89b4c4]/50"
                  >
                    <FileText className="h-2.5 w-2.5" />
                    View Receipt
                  </a>
                )}
              </div>
            )}
            {po.notes && <div className="mt-1 text-[11px] text-dim">{po.notes}</div>}
            {po.linked_release && (
              <div className="mt-2 flex flex-col gap-2 rounded-[2px] border border-ink/[0.11] bg-canvas-deep px-2.5 py-2 sm:flex-row sm:items-center sm:py-1.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <CoverArt
                    src={po.linked_release.thumb || po.linked_release.cover_image}
                    title={po.linked_release.title}
                    className="h-9 w-9 shrink-0 rounded-[1.5px] ring-1 ring-ink/10"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-serif text-[12.5px] text-ink">
                        {po.linked_release.title}
                      </span>
                      {po.linked_release.in_collection && (
                        <span className="rounded-[2px] border border-gain/40 bg-gain/10 px-1.5 py-0.5 font-mono text-[8.5px] font-semibold uppercase tracking-[0.04em] text-gain">
                          In Collection
                        </span>
                      )}
                      {po.linked_release.in_wantlist && (
                        <span className="inline-flex items-center gap-0.5 rounded-[2px] border border-accent/45 bg-accent/15 px-1.5 py-0.5 font-mono text-[8.5px] font-semibold uppercase tracking-[0.04em] text-accent">
                          <Heart className="h-2.5 w-2.5" />
                          In Wantlist
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10px] text-muted">
                      {[po.linked_release.format_summary, po.linked_release.catno]
                        .filter(Boolean)
                        .join(" · ") && (
                        <span className="min-w-0 break-words">
                          {[po.linked_release.format_summary, po.linked_release.catno]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      )}
                      <a
                        href={`https://www.discogs.com/release/${po.linked_release.release_id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex shrink-0 items-center gap-0.5 text-[#89b4c4] hover:underline"
                      >
                        Discogs #{po.linked_release.release_id}
                        <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    </div>
                  </div>
                </div>
                {po.status !== "arrived" && (
                  <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-ink/[0.08] pt-1.5 font-mono text-[9.5px] uppercase tracking-[0.04em] sm:border-t-0 sm:pt-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setLinkTarget({ kind: "preorder", item: po })}
                      className="rounded-[2px] border border-ink/[0.14] px-2 py-1 text-muted transition hover:border-ink/30 hover:text-ink disabled:opacity-50"
                    >
                      Change
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUnlinkPreorder(po.id)}
                      className="rounded-[2px] border border-ink/[0.12] px-2 py-1 text-dim transition hover:border-loss/40 hover:text-loss disabled:opacity-50"
                    >
                      Unlink
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={`Order type for ${po.title}`}
              value={poType}
              onChange={(e) => handlePreorderType(po.id, e.target.value as OrderType)}
              className="rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-2 py-1 text-[11px] text-ink/90 focus:border-accent focus:outline-none"
            >
              <option value="order">Order</option>
              <option value="preorder">Pre-order</option>
            </select>
            <select
              aria-label={`Status for ${po.title}`}
              value={po.status}
              onChange={(e) => handlePreorderStatus(po.id, e.target.value as PreorderStatus)}
              className="rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-2 py-1 text-[11px] text-ink/90 focus:border-accent focus:outline-none"
            >
              <option value="pending">Pending</option>
              <option value="shipped">Shipped</option>
              <option value="arrived">Arrived</option>
            </select>
            {po.status !== "arrived" && po.linked_release && (
              <button
                type="button"
                onClick={() => setArriveTarget(po)}
                className="inline-flex items-center gap-1 rounded-[2px] border border-gain/45 bg-gain/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-gain transition hover:bg-gain/25"
              >
                <Package className="h-3 w-3" />
                {po.linked_release.in_collection
                  ? "Arrived → Link"
                  : "Arrived → Add to Collection"}
              </button>
            )}
            {po.status !== "arrived" && !po.linked_release && (
              <>
                <button
                  type="button"
                  onClick={() => setLinkTarget({ kind: "preorder", item: po })}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/10 px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-[0.04em] text-accent transition hover:bg-accent/20"
                >
                  <Link2 className="h-3 w-3" />
                  Link Discogs
                </button>
                <button
                  type="button"
                  onClick={() => setPickerTarget({ kind: "preorder", item: po })}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-gain/40 bg-gain/10 px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-[0.04em] text-gain transition hover:bg-gain/20"
                >
                  <Link2 className="h-3 w-3" />
                  Arrived → Link
                </button>
              </>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => openOrderEditor(po)}
              aria-label={`Edit order ${po.title}`}
              aria-expanded={isEditing}
              className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-[10px] font-medium transition disabled:opacity-50 ${
                isEditing
                  ? "border-accent/55 bg-accent/15 text-accent"
                  : "border-ink/[0.16] text-muted hover:border-accent/50 hover:text-ink"
              }`}
            >
              <Pencil className="h-3 w-3" />
              Edit
            </button>
            <button
              type="button"
              onClick={() => setConfirmDeleteTarget({ kind: "preorder", item: po })}
              aria-label={`Delete order ${po.title}`}
              className="rounded-[2px] p-1.5 text-dim transition hover:bg-loss/10 hover:text-loss"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {isEditing && (
          <form
            onSubmit={(e) => void handleSaveOrderEdit(e, po)}
            className="mt-2.5 space-y-2.5 rounded-[3px] border border-accent/35 bg-surface p-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
              <label className="block min-w-0 sm:col-span-2">
                <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                  Title
                </span>
                <input
                  type="text"
                  required
                  autoComplete="off"
                  aria-label={`Edit title for ${po.title}`}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="mt-0.5 block h-7 w-full min-w-0 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </label>
              <label className="block min-w-0">
                <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                  Price USD
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  aria-label={`Edit price USD for ${po.title}`}
                  value={editPrice}
                  onChange={(e) => setEditPrice(e.target.value)}
                  className="mt-0.5 block h-7 w-full min-w-0 rounded-[2px] border border-accent/40 bg-canvas-deep px-2 py-1 font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                />
              </label>
              <label className="block min-w-0">
                <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                  Retailer
                </span>
                <input
                  type="text"
                  required
                  list="global-retailers"
                  autoComplete="off"
                  aria-label={`Edit retailer for ${po.title}`}
                  value={editRetailer}
                  onChange={(e) => setEditRetailer(e.target.value)}
                  className="mt-0.5 block h-7 w-full min-w-0 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </label>
              <label className="block min-w-0">
                <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                  Order Date
                </span>
                <input
                  type="date"
                  aria-label={`Edit order date for ${po.title}`}
                  value={editOrderDate}
                  onChange={(e) => setEditOrderDate(e.target.value)}
                  className="mt-0.5 block h-7 w-full min-w-0 max-w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
              </label>
              <label className="block min-w-0">
                <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                  {isPreorder ? "Est. Ship" : "Est. Delivery"}
                </span>
                <input
                  type="text"
                  autoComplete="off"
                  aria-label={
                    isPreorder
                      ? `Edit estimated ship for ${po.title}`
                      : `Edit estimated delivery for ${po.title}`
                  }
                  placeholder={isPreorder ? "e.g. 2027-Q2" : "optional"}
                  value={editExpectedShip}
                  onChange={(e) => setEditExpectedShip(e.target.value)}
                  className="mt-0.5 block h-7 w-full min-w-0 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
              <label className="block min-w-0 sm:col-span-2">
                <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                  Order #
                </span>
                <input
                  type="text"
                  autoComplete="off"
                  aria-label={`Edit order number for ${po.title}`}
                  value={editOrderNumber}
                  onChange={(e) => setEditOrderNumber(e.target.value)}
                  className="mt-0.5 block h-7 w-full min-w-0 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
              </label>
              <label className="block min-w-0 sm:col-span-4">
                <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                  Notes
                </span>
                <input
                  type="text"
                  autoComplete="off"
                  aria-label={`Edit notes for ${po.title}`}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="mt-0.5 block h-7 w-full min-w-0 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditingOrderId(null)}
                className="rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] font-medium text-muted transition hover:text-ink disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-[2px] bg-accent px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
              >
                <Check className="h-3 w-3" />
                Save Changes
              </button>
            </div>
          </form>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      {error && (
        <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-4 py-3 text-xs text-[#f0b4ab]">
          {error}
        </div>
      )}

      {notice && (
        <div className="space-y-1.5 rounded-[2px] border border-gain/40 border-l-2 border-l-gain bg-gain/10 px-4 py-3 text-xs text-ink">
          <div className="flex items-start justify-between gap-2">
            <span className="flex items-center gap-2 text-gain">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>{notice.message}</span>
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notice"
              className="rounded-[2px] p-0.5 text-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {notice.warnings.length > 0 && (
            <ul className="space-y-1 pl-5 text-[11px] text-accent">
              {notice.warnings.map((w, i) => (
                <li key={i} className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <datalist id="global-retailers">
        {retailers.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>

      {/* Orders & Pre-orders */}
      <section>
        <div className="flex items-center justify-between gap-2 border-b border-ink/[0.12] pb-2 sm:gap-3 sm:pb-3">
          <div className="flex min-w-0 flex-col sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-3">
            <h2 className="flex items-center gap-2 font-serif text-lg font-medium text-ink sm:text-xl">
              <Package className="h-4 w-4 text-accent" />
              Orders &amp; Pre-orders ({activePreorders.length})
            </h2>
            <span className="font-mono text-[10.5px] text-accent tabular-nums sm:text-[11px]">
              Active spend: {formatUsd(activePreordersTotal)}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {onScanPreorderReceipt && (
              <button
                type="button"
                aria-label="Scan Receipt"
                onClick={onScanPreorderReceipt}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.04em] text-accent transition hover:bg-accent/20 sm:px-3 sm:text-[11px]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  Scan<span className="hidden sm:inline"> Receipt</span>
                </span>
              </button>
            )}
            <button
              type="button"
              aria-label={showPreorderForm ? "Cancel" : "Add Order"}
              onClick={() => setShowPreorderForm((v) => !v)}
              className={
                showPreorderForm
                  ? "shrink-0 rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[10.5px] text-muted transition hover:text-ink sm:px-3 sm:text-[11px]"
                  : "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] bg-accent px-2.5 py-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] sm:px-3 sm:text-[11px]"
              }
            >
              {showPreorderForm ? (
                "Cancel"
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" /> Add<span className="hidden sm:inline"> Order</span>
                </>
              )}
            </button>
          </div>
        </div>

        {activePreorders.length > 0 && (
          <div
            className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-ink/[0.08] font-mono text-[10px] uppercase tracking-[0.05em]"
            role="group"
            aria-label="Filter by order type"
          >
            {(
              [
                ["all", `All (${activePreorders.length})`],
                ["order", `Orders (${activeOrderCount})`],
                ["preorder", `Pre-orders (${activePreorderCount})`],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={typeFilter === value}
                onClick={() => setTypeFilter(value)}
                className={`border-b-2 pb-1.5 transition ${
                  typeFilter === value
                    ? "border-accent text-ink"
                    : "border-transparent text-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {showPreorderForm && (
          <form
            onSubmit={handleAddPreorder}
            className="mt-4 grid grid-cols-1 gap-2.5 rounded-[3px] border border-ink/[0.13] bg-surface p-4 md:grid-cols-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 md:col-span-6">
              <div
                className="inline-flex rounded-[2px] border border-ink/[0.14] bg-canvas-deep p-0.5 font-mono text-[10px]"
                role="group"
                aria-label="New order type"
              >
                {(
                  [
                    ["order", "Order"],
                    ["preorder", "Pre-order"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={poOrderType === value}
                    onClick={() => setPoOrderType(value)}
                    className={`rounded-[2px] px-2.5 py-1 uppercase tracking-[0.04em] transition ${
                      poOrderType === value
                        ? "bg-accent font-semibold text-canvas"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {poDraftLink ? (
                <div className="flex min-w-0 items-center gap-2 rounded-[2px] border border-accent/40 bg-canvas-deep px-2 py-1 text-[11px]">
                  <CoverArt
                    src={poDraftLink.thumb || poDraftLink.cover_image}
                    title={poDraftLink.title}
                    className="h-5 w-5 shrink-0 rounded-[1.5px]"
                  />
                  <span className="max-w-[200px] truncate font-serif text-ink">
                    {poDraftLink.title}
                  </span>
                  <span className="font-mono text-[10px] text-dim">
                    #{poDraftLink.release_id}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPoDraftLink(null)}
                    aria-label="Remove linked Discogs release"
                    className="rounded-[2px] p-0.5 text-muted hover:text-ink"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setLinkTarget({ kind: "draft" })}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-muted transition hover:border-accent/50 hover:text-ink"
                >
                  <Link2 className="h-3 w-3 text-accent" />
                  Link Discogs
                </button>
              )}
            </div>
            <input
              type="text"
              required
              placeholder="Album / boxset title"
              value={poTitle}
              onChange={(e) => setPoTitle(e.target.value)}
              className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none md:col-span-2"
            />
            <input
              type="number"
              step="0.01"
              min="0"
              required
              placeholder="Price USD"
              value={poPrice}
              onChange={(e) => setPoPrice(e.target.value)}
              className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
            />
            <input
              type="text"
              required
              list="global-retailers"
              placeholder="Retailer"
              value={poRetailer}
              onChange={(e) => setPoRetailer(e.target.value)}
              className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
            />
            <input
              type="date"
              value={poDate}
              onChange={(e) => setPoDate(e.target.value)}
              className="w-full min-w-0 max-w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center justify-center gap-1 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
            <input
              type="text"
              placeholder={
                poOrderType === "preorder"
                  ? "Est. ship (e.g. 2027-Q2)"
                  : "Est. delivery (optional)"
              }
              aria-label={
                poOrderType === "preorder"
                  ? "Estimated ship window"
                  : "Estimated delivery window"
              }
              value={poExpectedShip}
              onChange={(e) => setPoExpectedShip(e.target.value)}
              className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none md:col-span-2"
            />
            <input
              type="text"
              placeholder="Optional order notes..."
              value={poNotes}
              onChange={(e) => setPoNotes(e.target.value)}
              className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none md:col-span-4"
            />
          </form>
        )}

        <div className="divide-y divide-ink/[0.08]">
          {filteredActivePreorders.map((po) => renderOrderRow(po, false))}
          {preorders.length === 0 && !showPreorderForm && (
            <p className="py-4 text-xs text-dim">No orders or pre-orders tracked.</p>
          )}
          {activePreorders.length === 0 && arrivedPreorders.length > 0 && !showPreorderForm && (
            <p className="py-4 text-xs text-dim">All orders have arrived.</p>
          )}
          {activePreorders.length > 0 && filteredActivePreorders.length === 0 && (
            <p className="py-4 text-xs text-dim">No active orders match this filter.</p>
          )}
        </div>

        {arrivedPreorders.length > 0 && (
          <div className="mt-3 border-t border-ink/[0.1] pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-2.5 sm:gap-3">
                <h3 className="flex items-center gap-1.5 font-serif text-[15px] font-medium text-muted">
                  <Archive className="h-3.5 w-3.5 text-muted" />
                  Arrived Archive ({arrivedPreorders.length})
                </h3>
                <span className="font-mono text-[10.5px] text-dim tabular-nums">
                  Arrived total: {formatUsd(arrivedPreordersTotal)}
                </span>
              </div>
              <button
                type="button"
                aria-expanded={archiveExpanded}
                aria-label="Toggle arrived orders archive"
                onClick={() => setArchiveExpanded((v) => !v)}
                className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-muted transition hover:text-ink"
              >
                {archiveExpanded ? (
                  <>
                    Hide Archive <ChevronUp className="h-3.5 w-3.5" />
                  </>
                ) : (
                  <>
                    Show Archive <ChevronDown className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            </div>
            {archiveExpanded && (
              <div className="mt-1 divide-y divide-ink/[0.08]">
                {arrivedPreorders.map((po) => renderOrderRow(po, true))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Unassigned Purchases */}
      {unassigned.length === 0 && !showUnassignedForm ? (
        <section className="flex items-center justify-between gap-2 border-t border-ink/[0.12] pt-4 sm:gap-3 sm:pt-5">
          <div className="flex min-w-0 flex-col sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-3">
            <h2 className="flex items-center gap-2 font-serif text-lg font-medium text-ink">
              <Unlink className="h-4 w-4 text-accent" />
              Unassigned Purchases (0)
            </h2>
            <span className="text-xs text-dim">No unassigned purchases</span>
          </div>
          <button
            type="button"
            aria-label="Add Unassigned"
            onClick={() => setShowUnassignedForm(true)}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-accent/45 bg-accent/10 px-2.5 py-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.04em] text-accent transition hover:bg-accent/20 sm:px-3 sm:text-[11px]"
          >
            <Plus className="h-3.5 w-3.5" /> Add<span className="hidden sm:inline"> Unassigned</span>
          </button>
        </section>
      ) : (
        <section className="border-t border-ink/[0.12] pt-4 sm:pt-5">
          <div className="flex items-center justify-between gap-2 border-b border-ink/[0.08] pb-2 sm:gap-3 sm:pb-3">
            <div className="flex min-w-0 flex-col sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-3">
              <h2 className="flex items-center gap-2 font-serif text-lg font-medium text-ink sm:text-xl">
                <Unlink className="h-4 w-4 text-accent" />
                Unassigned Purchases ({unassigned.length})
              </h2>
              <span className="font-mono text-[10.5px] text-accent tabular-nums sm:text-[11px]">
                Total: {formatUsd(unassignedTotal)}
              </span>
            </div>
            <button
              type="button"
              aria-label={showUnassignedForm ? "Cancel" : "Add Unassigned"}
              onClick={() => setShowUnassignedForm((v) => !v)}
              className={
                showUnassignedForm
                  ? "shrink-0 rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[10.5px] text-muted transition hover:text-ink sm:px-3 sm:text-[11px]"
                  : "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] bg-accent px-2.5 py-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] sm:px-3 sm:text-[11px]"
              }
            >
              {showUnassignedForm ? (
                "Cancel"
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" /> Add<span className="hidden sm:inline"> Unassigned</span>
                </>
              )}
            </button>
          </div>

          {showUnassignedForm && (
            <form
              onSubmit={handleAddUnassigned}
              className="mt-4 grid grid-cols-1 gap-2.5 rounded-[3px] border border-ink/[0.13] bg-surface p-4 md:grid-cols-6"
            >
              <input
                type="text"
                required
                placeholder="Release title"
                value={uaTitle}
                onChange={(e) => setUaTitle(e.target.value)}
                className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none md:col-span-2"
              />
              <input
                type="number"
                step="0.01"
                min="0"
                required
                placeholder="Price USD"
                value={uaPrice}
                onChange={(e) => setUaPrice(e.target.value)}
                className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
              <input
                type="text"
                required
                list="global-retailers"
                placeholder="Retailer"
                value={uaRetailer}
                onChange={(e) => setUaRetailer(e.target.value)}
                className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
              <input
                type="date"
                value={uaDate}
                onChange={(e) => setUaDate(e.target.value)}
                className="w-full min-w-0 max-w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center justify-center gap-1 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
              <input
                type="text"
                placeholder="Optional notes..."
                value={uaNotes}
                onChange={(e) => setUaNotes(e.target.value)}
                className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none md:col-span-6"
              />
            </form>
          )}

          {unassigned.length > 0 && (
            <div className="divide-y divide-ink/[0.08]">
              {unassigned.map((ua) => (
                <div
                  key={ua.id}
                  className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:gap-3 sm:py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-serif text-[15px] text-ink">{ua.title}</div>
                    <div className="mt-0.5 text-xs text-muted">
                      <span className="font-mono text-ink tabular-nums">
                        {formatUsd(ua.price_usd)}
                      </span>{" "}
                      · {ua.retailer} · {formatDateShort(ua.purchase_date)}
                    </div>
                    {ua.notes && <div className="mt-1 text-[11px] text-dim">{ua.notes}</div>}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPickerTarget({ kind: "unassigned", item: ua })}
                      className="inline-flex items-center gap-1 rounded-[2px] border border-gain/40 bg-gain/10 px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-[0.04em] text-gain transition hover:bg-gain/20"
                    >
                      <Link2 className="h-3 w-3" />
                      Match to Release
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteTarget({ kind: "unassigned", item: ua })}
                      aria-label={`Delete unassigned ${ua.title}`}
                      className="rounded-[2px] p-1.5 text-dim transition hover:bg-loss/10 hover:text-loss"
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
            ? resolveOrderType(pickerTarget.item) === "preorder"
              ? "Mark Pre-order Arrived & Link Release"
              : "Mark Order Arrived & Link Release"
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

      <OrderDiscogsLinkModal
        open={linkTarget !== null}
        orderTitle={
          linkTarget?.kind === "preorder"
            ? linkTarget.item.title
            : poTitle
        }
        collectionReleaseIds={collectionReleaseIds}
        busy={busy}
        onSelect={handleSelectDiscogsLink}
        onClose={() => setLinkTarget(null)}
      />

      <OrderArriveModal
        open={arriveTarget !== null}
        preorder={arriveTarget}
        folders={folders}
        busy={busy}
        onConfirm={handleConfirmArrive}
        onChangeRelease={() => {
          if (!arriveTarget) return;
          const target = arriveTarget;
          setArriveTarget(null);
          setLinkTarget({ kind: "preorder", item: target });
        }}
        onClose={() => setArriveTarget(null)}
      />

      <ConfirmDialog
        open={confirmDeleteTarget !== null}
        title={
          confirmDeleteTarget?.kind === "preorder"
            ? resolveOrderType(confirmDeleteTarget.item) === "preorder"
              ? "Delete Pre-order?"
              : "Delete Order?"
            : "Delete Unassigned Purchase?"
        }
        description={
          confirmDeleteTarget
            ? confirmDeleteTarget.kind === "preorder"
              ? `This will permanently remove "${confirmDeleteTarget.item.title}" (${formatUsd(confirmDeleteTarget.item.price_usd)} · ${confirmDeleteTarget.item.retailer}) from your orders list.`
              : `This will permanently remove "${confirmDeleteTarget.item.title}" (${formatUsd(confirmDeleteTarget.item.price_usd)} · ${confirmDeleteTarget.item.retailer}) from unassigned purchases.`
            : ""
        }
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!busy) setConfirmDeleteTarget(null);
        }}
      />
    </div>
  );
}
