import {
  Check,
  ChevronDown,
  ChevronUp,
  Divide,
  ExternalLink,
  FileText,
  Loader2,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { api } from "../lib/api";
import { formatDateShort, formatUsd } from "../lib/format";
import type {
  ReleaseSummary,
  ScreenshotDateMatch,
  TriageConfidence,
  TriageQueueStateResponse,
  TriageScope,
} from "../types";
import { CoverArt } from "./CoverArt";
import { ReleasePickerModal } from "./ReleasePickerModal";

interface ReceiptScannerPanelProps {
  releases: ReleaseSummary[];
  queueState: TriageQueueStateResponse | null;
  onQueueStateChange: (next: TriageQueueStateResponse) => void;
  onRefreshQueue: () => Promise<void>;
  onRefreshCollection: () => void;
  onSelectRelease?: (releaseId: number) => void;
}

interface LinkTarget {
  receiptId: number;
  filename: string;
  purchaseDate?: string | null;
  orderNumber?: string | null;
  retailerDetected?: string | null;
  currency?: string | null;
  orderTotal?: number | null;
}

interface BundleGroup {
  receiptId: number;
  label: string;
  receiptUrl: string | null;
  purchaseDate: string | null;
  retailerDetected: string | null;
  orderNumber: string | null;
  currency: string | null;
  orderTotal: number | null;
  matches: ScreenshotDateMatch[];
}

const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_BATCH_FILES = 20;
const MAX_REQUEST_IMAGES = 3;
const MAX_REQUEST_B64_CHARS = 8_000_000;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const CONFIDENCE_RANK: Record<TriageConfidence, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

const CONFIDENCE_STYLES: Record<TriageConfidence, string> = {
  high: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  medium: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  low: "border-slate-500/40 bg-slate-500/15 text-slate-300",
};

const ITEM_STATUS_STYLES: Record<string, string> = {
  queued: "border-[#2a3347] bg-[#131720] text-slate-300",
  scanning: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  done: "border-emerald-500/35 bg-emerald-500/10 text-emerald-300",
  error: "border-rose-500/40 bg-rose-500/10 text-rose-300",
};

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || (file.name || "").toLowerCase().endsWith(".pdf");
}

function isAllowedReceiptFile(file: File): boolean {
  return ALLOWED_IMAGE_TYPES.has(file.type) || isPdfFile(file);
}

function formatOrderAmount(amount: number, currency: string | null | undefined): string {
  const code = (currency || "USD").toUpperCase();
  if (code === "USD") return formatUsd(amount);
  return `${amount.toFixed(2)} ${code}`;
}

function formatScanCost(costUsd: number | null): string | null {
  if (costUsd === null || !Number.isFinite(costUsd)) return null;
  if (costUsd === 0) return "$0.00";
  if (costUsd < 0.01) return `$${costUsd.toFixed(5)}`;
  return `$${costUsd.toFixed(4)}`;
}

function parseOptionalNonNegFloat(raw: string, label: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${label} must be a non-negative number.`);
  }
  return Math.round(num * 100) / 100;
}

export function splitAmountEqually(total: number, count: number): number[] {
  if (count <= 0) return [];
  const cents = Math.round(total * 100);
  const base = Math.floor(cents / count);
  const rem = cents - base * count;
  return Array.from({ length: count }, (_, idx) => (base + (idx < rem ? 1 : 0)) / 100);
}

function resolveBundleTotal(
  values: Array<number | null | undefined>,
  orderTotal: number | null,
  fallbackToOrderTotal: boolean,
): number | null {
  const nums = values.filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
  if (nums.length === 0) {
    return fallbackToOrderTotal && orderTotal !== null && Number.isFinite(orderTotal)
      ? orderTotal
      : null;
  }
  if (nums.length === 1) {
    return nums[0];
  }
  const sum = nums.reduce((acc, v) => acc + v, 0);
  const allEqual = nums.every((v) => Math.abs(v - nums[0]) < 0.005);
  if (allEqual && orderTotal !== null && orderTotal > 0 && sum > orderTotal + 0.01) {
    return nums[0];
  }
  return sum;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Could not read screenshot file"));
      }
    };
    reader.onerror = () => reject(new Error("Could not read screenshot file"));
    reader.readAsDataURL(file);
  });
}

function chunkUploadImages(
  images: Array<{ filename: string; image_data_url: string }>,
): Array<Array<{ filename: string; image_data_url: string }>> {
  const chunks: Array<Array<{ filename: string; image_data_url: string }>> = [];
  let current: Array<{ filename: string; image_data_url: string }> = [];
  let currentSize = 0;

  for (const img of images) {
    const len = img.image_data_url.length;
    if (
      current.length > 0 &&
      (current.length >= MAX_REQUEST_IMAGES || currentSize + len > MAX_REQUEST_B64_CHARS)
    ) {
      chunks.push(current);
      current = [];
      currentSize = 0;
    }
    current.push(img);
    currentSize += len;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

export function isValidQueueResponse(data: unknown): data is TriageQueueStateResponse {
  if (!data || typeof data !== "object") return false;
  const obj = data as Partial<TriageQueueStateResponse>;
  return Array.isArray(obj.items) && Array.isArray(obj.matches) && Boolean(obj.counts);
}

export function ReceiptScannerPanel({
  releases,
  queueState,
  onQueueStateChange,
  onRefreshQueue,
  onRefreshCollection,
  onSelectRelease,
}: ReceiptScannerPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevConfidenceRef = useRef<Map<number, TriageConfidence>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const [scanScope, setScanScope] = useState<TriageScope>("missing_receipts");
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [matchDates, setMatchDates] = useState<Record<number, string>>({});
  const [selectedMatches, setSelectedMatches] = useState<Record<number, boolean>>({});

  // Inline match detail editor
  const [editingMatchId, setEditingMatchId] = useState<number | null>(null);
  const [editCurrency, setEditCurrency] = useState("");
  const [editItemPrice, setEditItemPrice] = useState("");
  const [editShipping, setEditShipping] = useState("");
  const [editTax, setEditTax] = useState("");
  const [editOrderTotal, setEditOrderTotal] = useState("");
  const [editOrderNumber, setEditOrderNumber] = useState("");
  const [editRetailer, setEditRetailer] = useState("");

  // Manual bundle / missed-match linking modal
  const [linkTarget, setLinkTarget] = useState<LinkTarget | null>(null);

  // Highlight state for jumping from yellow bundle box to a match row
  const [highlightedMatchId, setHighlightedMatchId] = useState<number | null>(null);

  // Collapsible missing receipts / missing dates scope browser
  const [scopeExpanded, setScopeExpanded] = useState(false);
  const [scopeQuery, setScopeQuery] = useState("");
  const [scopeRetailer, setScopeRetailer] = useState("ALL");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!queueState) return;
    const prevConf = prevConfidenceRef.current;
    const nextConf = new Map<number, TriageConfidence>();
    const nextDatesPatch: Record<number, string> = {};
    const nextSelectedPatch: Record<number, boolean> = {};
    const removedIds: number[] = [];

    for (const match of queueState.matches) {
      nextConf.set(match.release_id, match.confidence);
      const oldConf = prevConf.get(match.release_id);
      if (!oldConf || CONFIDENCE_RANK[match.confidence] > CONFIDENCE_RANK[oldConf]) {
        nextDatesPatch[match.release_id] = match.purchase_date;
        nextSelectedPatch[match.release_id] =
          match.confidence === "high" || match.confidence === "medium";
      }
    }
    for (const oldId of prevConf.keys()) {
      if (!nextConf.has(oldId)) {
        removedIds.push(oldId);
      }
    }
    prevConfidenceRef.current = nextConf;

    if (Object.keys(nextDatesPatch).length > 0 || removedIds.length > 0) {
      setMatchDates((prev) => {
        const updated = { ...prev, ...nextDatesPatch };
        for (const id of removedIds) delete updated[id];
        return updated;
      });
      setSelectedMatches((prev) => {
        const updated = { ...prev, ...nextSelectedPatch };
        for (const id of removedIds) delete updated[id];
        return updated;
      });
    }
  }, [queueState]);

  const pricedReleases = useMemo(() => releases.filter((r) => r.purchase !== null), [releases]);

  const pricedById = useMemo(() => {
    const map = new Map<number, ReleaseSummary>();
    for (const item of pricedReleases) {
      map.set(item.release_id, item);
    }
    return map;
  }, [pricedReleases]);

  const totalPriced = pricedReleases.length;
  const missingDateFallbackCount = useMemo(
    () => pricedReleases.filter((r) => !(r.purchase?.purchase_date ?? "").trim()).length,
    [pricedReleases],
  );

  const scopeItems = useMemo(() => {
    if (scanScope === "missing_dates") {
      return pricedReleases.filter((r) => !(r.purchase?.purchase_date ?? "").trim());
    }
    return pricedReleases.filter(
      (r) => (r.receipt_count ?? 0) === 0 && !Boolean(r.purchase?.no_receipt),
    );
  }, [pricedReleases, scanScope]);

  const scopeRetailers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of scopeItems) {
      const ret = item.purchase?.retailer || "Unknown";
      counts.set(ret, (counts.get(ret) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
  }, [scopeItems]);

  useEffect(() => {
    if (scopeRetailer !== "ALL" && !scopeRetailers.some(([ret]) => ret === scopeRetailer)) {
      setScopeRetailer("ALL");
    }
  }, [scopeRetailer, scopeRetailers]);

  const filteredScopeItems = useMemo(() => {
    const q = scopeQuery.trim().toLowerCase();
    return scopeItems
      .filter((item) => {
        const ret = item.purchase?.retailer || "Unknown";
        if (scopeRetailer !== "ALL" && ret !== scopeRetailer) return false;
        if (!q) return true;
        const hay = [
          item.title,
          ...item.artists,
          ret,
          item.purchase?.notes ?? "",
          item.notes_text ?? "",
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => (b.date_added ?? "").localeCompare(a.date_added ?? ""));
  }, [scopeItems, scopeQuery, scopeRetailer]);

  const handleJumpToMatch = (releaseId: number) => {
    setHighlightedMatchId(releaseId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setHighlightedMatchId((cur) => (cur === releaseId ? null : cur));
      }
    }, 2500);
    document
      .getElementById(`triage-match-${releaseId}`)
      ?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  };

  const llmConfigured = Boolean(queueState?.llm_configured);
  const llmModel = typeof queueState?.llm_model === "string" ? queueState.llm_model : "";
  const coverage = queueState?.coverage;
  const noReceiptCount =
    coverage?.no_receipt ??
    pricedReleases.filter((r) => (r.receipt_count ?? 0) === 0 && Boolean(r.purchase?.no_receipt))
      .length;
  const onlineTarget = Math.max(0, (coverage?.total_priced ?? totalPriced) - noReceiptCount);
  const coveredCount = (coverage?.with_receipt ?? 0) + noReceiptCount;
  const coveragePct =
    coverage && coverage.total_priced > 0
      ? Math.round((coveredCount / coverage.total_priced) * 100)
      : 0;

  const handleMarkNoReceipt = async (item: ReleaseSummary) => {
    const p = item.purchase;
    if (!p) return;
    setSavingKey(`noreceipt-${item.release_id}`);
    setScanError(null);
    try {
      await api.upsertPurchase(item.release_id, {
        price_usd: p.price_usd,
        retailer: p.retailer,
        purchase_date: p.purchase_date,
        currency: p.currency,
        original_amount: p.original_amount,
        notes: p.notes,
        no_receipt: true,
      });
      onRefreshCollection();
      await onRefreshQueue();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to mark record as no receipt");
    } finally {
      setSavingKey(null);
    }
  };

  const handleScanFiles = useCallback(
    async (fileList: File[]) => {
      if (!llmConfigured || uploading || fileList.length === 0) return;
      const errors: string[] = [];
      let queue = fileList;
      if (queue.length > MAX_BATCH_FILES) {
        errors.push(`Only the first ${MAX_BATCH_FILES} screenshots were queued.`);
        queue = queue.slice(0, MAX_BATCH_FILES);
      }

      const validFiles: File[] = [];
      for (const file of queue) {
        const label = file.name || "receipt";
        if (!isAllowedReceiptFile(file)) {
          errors.push(`${label}: unsupported format (use PNG, JPEG, WebP, or PDF).`);
          continue;
        }
        const pdf = isPdfFile(file);
        const maxBytes = pdf ? MAX_PDF_BYTES : MAX_SCREENSHOT_BYTES;
        if (file.size > maxBytes) {
          errors.push(`${label}: exceeds the ${pdf ? "15" : "10"} MB limit.`);
          continue;
        }
        validFiles.push(file);
      }

      if (validFiles.length === 0) {
        setScanError(errors.join(" "));
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
        return;
      }

      setScanError(null);
      setUploading(true);
      try {
        const encoded: Array<{ filename: string; image_data_url: string }> = [];
        for (let i = 0; i < validFiles.length; i += 1) {
          const file = validFiles[i];
          const label = file.name || `receipt-${i + 1}`;
          try {
            let url = await readFileAsDataUrl(file);
            if (isPdfFile(file) && !url.toLowerCase().startsWith("data:application/pdf;")) {
              const commaIdx = url.indexOf(",");
              if (commaIdx !== -1) {
                url = `data:application/pdf;base64,${url.slice(commaIdx + 1)}`;
              }
            }
            encoded.push({ filename: label, image_data_url: url });
          } catch (err) {
            errors.push(`${label}: ${err instanceof Error ? err.message : "Could not read file"}`);
          }
        }

        const chunks = chunkUploadImages(encoded);
        for (const chunk of chunks) {
          try {
            const nextState = await api.enqueueTriageScreenshots(chunk, scanScope);
            if (isValidQueueResponse(nextState)) {
              onQueueStateChange(nextState);
            }
          } catch (err) {
            errors.push(
              err instanceof Error ? err.message : "Failed to enqueue screenshots for scanning",
            );
          }
        }

        if (errors.length > 0 && mountedRef.current) {
          setScanError(errors.join(" "));
        }
      } finally {
        if (mountedRef.current) {
          setUploading(false);
        }
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    },
    [llmConfigured, uploading, onQueueStateChange, scanScope],
  );

  useEffect(() => {
    if (!llmConfigured || totalPriced === 0) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void handleScanFiles(imageFiles);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [llmConfigured, totalPriced, handleScanFiles]);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      void handleScanFiles(files);
    }
  };

  const clearScan = async () => {
    setSavingKey("scan-clear");
    setScanError(null);
    try {
      const next = await api.clearTriageQueue();
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
      }
      setEditingMatchId(null);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to clear triage queue");
    } finally {
      setSavingKey(null);
    }
  };

  const openMatchEditor = (match: ScreenshotDateMatch) => {
    setScanError(null);
    if (editingMatchId === match.release_id) {
      setEditingMatchId(null);
      return;
    }
    setEditingMatchId(match.release_id);
    setEditCurrency(match.currency ?? "");
    setEditItemPrice(match.item_price != null ? String(match.item_price) : "");
    setEditShipping(match.shipping_cost != null ? String(match.shipping_cost) : "");
    setEditTax(match.tax_amount != null ? String(match.tax_amount) : "");
    setEditOrderTotal(match.order_total != null ? String(match.order_total) : "");
    setEditOrderNumber(match.order_number ?? "");
    setEditRetailer(match.retailer_detected ?? "");
  };

  const handleSaveMatchDetails = async (releaseId: number) => {
    setScanError(null);
    let payload;
    try {
      payload = {
        currency: editCurrency.trim() || null,
        item_price: parseOptionalNonNegFloat(editItemPrice, "Item price"),
        shipping_cost: parseOptionalNonNegFloat(editShipping, "Shipping"),
        tax_amount: parseOptionalNonNegFloat(editTax, "Tax"),
        order_total: parseOptionalNonNegFloat(editOrderTotal, "Order total"),
        order_number: editOrderNumber.trim() || null,
        retailer_detected: editRetailer.trim() || null,
      };
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Invalid numeric value");
      return;
    }

    setSavingKey(`edit-${releaseId}`);
    try {
      const next = await api.updateTriageMatch(releaseId, payload);
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
      }
      setEditingMatchId(null);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to save match details");
    } finally {
      setSavingKey(null);
    }
  };

  const handleLinkRecordToReceipt = async (rel: ReleaseSummary) => {
    if (!linkTarget) return;
    setSavingKey(`link-${linkTarget.receiptId}`);
    setScanError(null);
    try {
      const next = await api.createTriageMatch({
        release_id: rel.release_id,
        receipt_id: linkTarget.receiptId,
        purchase_date: linkTarget.purchaseDate ?? undefined,
        order_number: linkTarget.orderNumber ?? null,
        retailer_detected: linkTarget.retailerDetected ?? null,
        currency: linkTarget.currency ?? null,
        order_total: linkTarget.orderTotal ?? null,
        evidence: "Manually linked to receipt",
      });
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
      }
      setLinkTarget(null);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to link record to receipt");
    } finally {
      setSavingKey(null);
    }
  };

  const handleSplitBundle = async (bundle: BundleGroup) => {
    const count = bundle.matches.length;
    if (count < 2) return;
    const itemTotal = resolveBundleTotal(
      bundle.matches.map((m) => m.item_price),
      bundle.orderTotal,
      true,
    );
    const shippingTotal = resolveBundleTotal(
      bundle.matches.map((m) => m.shipping_cost),
      bundle.orderTotal,
      false,
    );
    const taxTotal = resolveBundleTotal(
      bundle.matches.map((m) => m.tax_amount),
      bundle.orderTotal,
      false,
    );

    if (itemTotal === null && shippingTotal === null && taxTotal === null) {
      setScanError("No item price, shipping, tax, or order total available to split.");
      return;
    }

    const itemShares = itemTotal !== null ? splitAmountEqually(itemTotal, count) : null;
    const shippingShares = shippingTotal !== null ? splitAmountEqually(shippingTotal, count) : null;
    const taxShares = taxTotal !== null ? splitAmountEqually(taxTotal, count) : null;

    setSavingKey(`split-${bundle.receiptId}`);
    setScanError(null);
    try {
      let latestState: TriageQueueStateResponse | null = null;
      for (let i = 0; i < bundle.matches.length; i += 1) {
        const match = bundle.matches[i];
        const patch: {
          item_price?: number;
          shipping_cost?: number;
          tax_amount?: number;
        } = {};
        if (itemShares) patch.item_price = itemShares[i];
        if (shippingShares) patch.shipping_cost = shippingShares[i];
        if (taxShares) patch.tax_amount = taxShares[i];
        const next = await api.updateTriageMatch(match.release_id, patch);
        if (isValidQueueResponse(next)) {
          latestState = next;
        }
      }
      if (latestState) {
        onQueueStateChange(latestState);
      } else {
        await onRefreshQueue();
      }
      if (editingMatchId !== null && bundle.matches.some((m) => m.release_id === editingMatchId)) {
        setEditingMatchId(null);
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to split bundle amounts");
    } finally {
      setSavingKey(null);
    }
  };

  const handleDismissMatch = async (releaseId: number) => {
    setSavingKey(`dismiss-${releaseId}`);
    setScanError(null);
    try {
      await api.dismissTriageMatch(releaseId);
      if (editingMatchId === releaseId) {
        setEditingMatchId(null);
      }
      await onRefreshQueue();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to dismiss match");
    } finally {
      setSavingKey(null);
    }
  };

  const handleApplySingleMatch = async (match: ScreenshotDateMatch) => {
    const dateValue = (matchDates[match.release_id] ?? match.purchase_date).trim();
    if (!pricedById.has(match.release_id) || !dateValue) return;
    setSavingKey(`scan-${match.release_id}`);
    setScanError(null);
    try {
      const next = await api.applyTriageMatches([
        { release_id: match.release_id, purchase_date: dateValue },
      ]);
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
      }
      if (editingMatchId === match.release_id) {
        setEditingMatchId(null);
      }
      onRefreshCollection();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to apply scanned purchase date");
    } finally {
      setSavingKey(null);
    }
  };

  const scanMatches = queueState?.matches ?? [];
  const scanUnmatched = queueState?.unmatched ?? [];
  const queueItems = queueState?.items ?? [];
  const queueCounts = queueState?.counts;
  const isQueueRunning = Boolean(queueState?.running);
  const hasQueueContent = Boolean(
    queueItems.length > 0 || scanMatches.length > 0 || scanUnmatched.length > 0,
  );

  const sharedBundles = useMemo<BundleGroup[]>(() => {
    const grouped = new Map<number, ScreenshotDateMatch[]>();
    for (const match of scanMatches) {
      if (match.receipt_id == null) continue;
      const list = grouped.get(match.receipt_id) ?? [];
      list.push(match);
      grouped.set(match.receipt_id, list);
    }
    const result: BundleGroup[] = [];
    for (const [receiptId, matches] of grouped.entries()) {
      if (matches.length < 2) continue;
      const first = matches[0];
      result.push({
        receiptId,
        label: first.receipt_filename || `Receipt #${receiptId}`,
        receiptUrl: matches.find((m) => m.receipt_url)?.receipt_url ?? null,
        purchaseDate: first.purchase_date ?? null,
        retailerDetected: matches.find((m) => m.retailer_detected)?.retailer_detected ?? null,
        orderNumber: matches.find((m) => m.order_number)?.order_number ?? null,
        currency: matches.find((m) => m.currency)?.currency ?? null,
        orderTotal: matches.find((m) => m.order_total != null)?.order_total ?? null,
        matches,
      });
    }
    return result;
  }, [scanMatches]);

  const sharedBundleReceiptIds = useMemo(
    () => new Set(sharedBundles.map((b) => b.receiptId)),
    [sharedBundles],
  );

  const linkableReleases = useMemo(() => {
    if (!linkTarget) return [];
    const linkedIds = new Set(
      scanMatches.filter((m) => m.receipt_id === linkTarget.receiptId).map((m) => m.release_id),
    );
    return pricedReleases.filter((r) => !linkedIds.has(r.release_id));
  }, [linkTarget, pricedReleases, scanMatches]);

  const selectedMatchList = useMemo(() => {
    return scanMatches.filter((m) => {
      if (!selectedMatches[m.release_id]) return false;
      const dateValue = (matchDates[m.release_id] ?? m.purchase_date).trim();
      return Boolean(dateValue && pricedById.has(m.release_id));
    });
  }, [scanMatches, selectedMatches, matchDates, pricedById]);

  const handleApplySelectedMatches = async () => {
    if (selectedMatchList.length === 0) return;
    setSavingKey("scan-batch");
    setScanError(null);
    try {
      const payload = selectedMatchList.map((match) => ({
        release_id: match.release_id,
        purchase_date: (matchDates[match.release_id] ?? match.purchase_date).trim(),
      }));
      const next = await api.applyTriageMatches(payload);
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
      }
      setEditingMatchId(null);
      onRefreshCollection();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to apply selected dates");
    } finally {
      setSavingKey(null);
    }
  };

  const formattedScanCost = queueState ? formatScanCost(queueState.usage.cost_usd) : null;

  return (
    <div className="space-y-4">
      <section className="space-y-4 rounded-2xl border border-[#222938] bg-[#131720] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-400" />
            <h2 className="text-base font-semibold text-white">Receipt Intake (AI)</h2>
            {llmConfigured ? (
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                {llmModel || "Vision LLM"}
              </span>
            ) : (
              <span className="rounded-full border border-[#2a3347] bg-[#0f131b] px-2 py-0.5 text-[10px] text-slate-400">
                AI not configured
              </span>
            )}
            {coverage && (
              <>
                <span className="rounded-full bg-[#1a2030] px-2.5 py-0.5 font-mono text-[11px] text-slate-300 tabular-nums">
                  {coverage.with_receipt}/{onlineTarget} receipts
                </span>
                {noReceiptCount > 0 && (
                  <span className="rounded-full border border-[#2a3347] bg-[#0f131b] px-2.5 py-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                    {noReceiptCount} no receipt
                  </span>
                )}
              </>
            )}
          </div>

          {llmConfigured && totalPriced > 0 && (
            <div
              className="flex rounded-lg border border-[#2a3347] bg-[#0f131b] p-0.5 text-[11px]"
              role="group"
              aria-label="Receipt scan scope"
            >
              <button
                type="button"
                onClick={() => setScanScope("missing_receipts")}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  scanScope === "missing_receipts"
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                All Missing Receipts ({coverage?.missing_receipt ?? totalPriced})
              </button>
              <button
                type="button"
                onClick={() => setScanScope("missing_dates")}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  scanScope === "missing_dates"
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Missing Dates Only ({coverage?.missing_date ?? missingDateFallbackCount})
              </button>
            </div>
          )}
        </div>

        {coverage && coverage.total_priced > 0 && (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0f131b]">
            <div
              className={`h-full transition-all duration-300 ${
                coverage.missing_receipt === 0 ? "bg-emerald-500" : "bg-amber-500"
              }`}
              style={{ width: `${coveragePct}%` }}
            />
          </div>
        )}

        {totalPriced === 0 ? (
          <p className="rounded-xl border border-dashed border-[#2a3347] py-6 text-center text-xs text-slate-400">
            No priced purchases yet. Add purchase entries or sync your collection to scan receipts.
          </p>
        ) : !llmConfigured ? (
          <p className="text-xs text-slate-400">
            Set <code className="text-slate-200">LLM_ENV_FILE</code> or{" "}
            <code className="text-slate-200">OPENROUTER_API_KEY</code> on the server to extract
            order dates and archive details from buying-history screenshots or PDF receipts.
          </p>
        ) : (
          <>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`flex flex-col gap-3 rounded-xl border border-dashed px-4 py-4 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                isDragging
                  ? "border-amber-400 bg-amber-500/10"
                  : "border-[#2a3347] bg-[#0f131b]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#2a3347] bg-[#131720] text-slate-400">
                  {isQueueRunning || uploading ? (
                    <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-slate-200">
                    {uploading
                      ? "Uploading receipts..."
                      : isQueueRunning && queueCounts
                        ? `Processing queue: ${queueCounts.done}/${queueCounts.total} done (${queueCounts.scanning} scanning, ${queueCounts.queued} queued)...`
                        : queueItems.length > 0 && queueCounts
                          ? `${queueCounts.done} scanned${queueCounts.error > 0 ? ` · ${queueCounts.error} failed` : ""}`
                          : "Drop order-history screenshots or PDF receipts here (or paste an image)"}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    PDFs scan 1 per call; screenshots batch 3 per call. Matched receipts &amp; order
                    details are archived with each record.
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,application/pdf,.pdf"
                  aria-label="Upload buying-history screenshots or PDFs"
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void handleScanFiles(files);
                  }}
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Uploading...
                    </>
                  ) : (
                    <>
                      <Upload className="h-3.5 w-3.5" />
                      Upload Screenshots / PDFs
                    </>
                  )}
                </button>
                {hasQueueContent && (
                  <button
                    type="button"
                    disabled={savingKey === "scan-clear"}
                    onClick={() => void clearScan()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#2a3347] px-2.5 py-1.5 text-xs text-slate-400 hover:text-white disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    Clear
                  </button>
                )}
              </div>
            </div>

            {queueItems.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {queueItems.slice(0, 10).map((item) => (
                  <span
                    key={item.id}
                    title={item.error_message || `${item.filename} (${item.status})`}
                    className={`inline-flex max-w-[220px] items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${ITEM_STATUS_STYLES[item.status] || ITEM_STATUS_STYLES.queued}`}
                  >
                    {item.status === "scanning" && (
                      <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                    )}
                    <span className="truncate">{item.filename}</span>
                    <span className="shrink-0 uppercase opacity-80">{item.status}</span>
                    {item.status === "done" && item.receipt_id != null && (
                      <button
                        type="button"
                        aria-label={`Link record to ${item.filename}`}
                        onClick={() => {
                          const existing = scanMatches.find((m) => m.receipt_id === item.receipt_id);
                          setLinkTarget({
                            receiptId: item.receipt_id as number,
                            filename: item.filename,
                            purchaseDate: existing?.purchase_date ?? null,
                            orderNumber: existing?.order_number ?? null,
                            retailerDetected: existing?.retailer_detected ?? null,
                            currency: existing?.currency ?? null,
                            orderTotal: existing?.order_total ?? null,
                          });
                        }}
                        className="ml-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-white/10 text-current hover:bg-amber-500 hover:text-slate-950"
                      >
                        <Plus className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </span>
                ))}
                {queueItems.length > 10 && (
                  <span className="rounded-full border border-[#2a3347] bg-[#0f131b] px-2 py-0.5 font-mono text-[10px] text-slate-400">
                    +{queueItems.length - 10} more
                  </span>
                )}
              </div>
            )}

            {scanError && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {scanError}
              </div>
            )}
          </>
        )}
      </section>

      {hasQueueContent && (
        <section className="space-y-3 rounded-2xl border border-[#222938] bg-[#131720] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <h3 className="text-sm font-semibold text-white">
                Extracted Matches ({scanMatches.length})
              </h3>
              {queueState?.usage.total_tokens !== null &&
                queueState?.usage.total_tokens !== undefined && (
                  <span className="rounded-full bg-[#0f131b] px-2 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                    {queueState.usage.total_tokens} tok
                  </span>
                )}
              {formattedScanCost && (
                <span className="rounded-full bg-[#0f131b] px-2 py-0.5 font-mono text-[10px] text-emerald-300 tabular-nums">
                  {formattedScanCost}
                </span>
              )}
            </div>
            {scanMatches.length > 0 && (
              <button
                type="button"
                disabled={selectedMatchList.length === 0 || savingKey !== null}
                onClick={handleApplySelectedMatches}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                {savingKey === "scan-batch"
                  ? "Applying..."
                  : `Apply Selected (${selectedMatchList.length})`}
              </button>
            )}
          </div>

          {sharedBundles.length > 0 && (
            <div className="space-y-2">
              {sharedBundles.map((bundle) => {
                const isSplitting = savingKey === `split-${bundle.receiptId}`;
                return (
                  <div
                    key={bundle.receiptId}
                    className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-amber-200">
                        {bundle.receiptUrl ? (
                          <a
                            href={bundle.receiptUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open receipt ${bundle.label}`}
                            className="inline-flex items-center gap-1 font-semibold text-amber-100 underline decoration-amber-400/50 underline-offset-2 hover:text-white"
                          >
                            <FileText className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                            <span>{bundle.label}</span>
                            <ExternalLink className="h-3 w-3 shrink-0 opacity-80" />
                          </a>
                        ) : (
                          <span className="font-semibold">{bundle.label}</span>
                        )}
                        <span className="rounded-full bg-[#0f131b] px-2 py-0.5 font-mono text-[10px] text-amber-300">
                          {bundle.matches.length} records linked
                        </span>
                        {bundle.orderNumber && (
                          <span className="font-mono text-[10px] text-slate-300">
                            Order #{bundle.orderNumber}
                          </span>
                        )}
                        {bundle.orderTotal != null && (
                          <span className="font-mono text-[10px] text-emerald-300">
                            Total {formatOrderAmount(bundle.orderTotal, bundle.currency)}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={`Add another record to bundle ${bundle.label}`}
                          disabled={savingKey !== null}
                          onClick={() =>
                            setLinkTarget({
                              receiptId: bundle.receiptId,
                              filename: bundle.label,
                              purchaseDate: bundle.purchaseDate,
                              orderNumber: bundle.orderNumber,
                              retailerDetected: bundle.retailerDetected,
                              currency: bundle.currency,
                              orderTotal: bundle.orderTotal,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-[#0f131b] px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
                        >
                          <Plus className="h-3 w-3" />
                          Add Record
                        </button>
                        <button
                          type="button"
                          aria-label={`Split bundle equally for ${bundle.label}`}
                          disabled={savingKey !== null}
                          onClick={() => void handleSplitBundle(bundle)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-[#0f131b] px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-40"
                        >
                          {isSplitting ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Divide className="h-3 w-3" />
                          )}
                          Split equally
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {bundle.matches.map((m) => (
                        <button
                          key={m.release_id}
                          type="button"
                          aria-label={`Jump to ${m.title}`}
                          onClick={() => handleJumpToMatch(m.release_id)}
                          className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-amber-500/30 bg-[#0f131b]/90 px-2.5 py-0.5 text-[11px] text-slate-200 transition hover:border-amber-300 hover:text-white"
                        >
                          <span className="truncate">{m.title}</span>
                          <span className="shrink-0 font-mono text-[10px] text-amber-300 tabular-nums">
                            {m.item_price != null
                              ? formatOrderAmount(m.item_price, m.currency)
                              : "no price"}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {scanMatches.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#2a3347] py-4 text-center text-xs text-slate-400">
              {isQueueRunning
                ? "Scanning receipts for matching purchases..."
                : "No matching purchases detected in uploaded receipts."}
            </p>
          ) : (
            <div className="space-y-2">
              {scanMatches.map((match) => {
                const dateVal = matchDates[match.release_id] ?? match.purchase_date;
                const isChecked = Boolean(selectedMatches[match.release_id]);
                const isApplying = savingKey === `scan-${match.release_id}`;
                const isDismissing = savingKey === `dismiss-${match.release_id}`;
                const isEditing = editingMatchId === match.release_id;
                const isSavingEdit = savingKey === `edit-${match.release_id}`;
                const isHighlighted = highlightedMatchId === match.release_id;
                const isInSharedBundle =
                  match.receipt_id != null && sharedBundleReceiptIds.has(match.receipt_id);
                return (
                  <div
                    id={`triage-match-${match.release_id}`}
                    key={match.release_id}
                    className={`space-y-2.5 rounded-xl border bg-[#0f131b] p-3 transition ${
                      isHighlighted
                        ? "border-amber-400/80 ring-2 ring-amber-400/40"
                        : "border-[#263044]"
                    }`}
                  >
                    <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <input
                          type="checkbox"
                          aria-label={`Select match for ${match.title}`}
                          checked={isChecked}
                          onChange={(e) =>
                            setSelectedMatches((prev) => ({
                              ...prev,
                              [match.release_id]: e.target.checked,
                            }))
                          }
                          className="mt-1 h-4 w-4 rounded border-[#2a3347] bg-[#131720] accent-amber-500"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-xs font-semibold text-white">
                              {match.title}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${CONFIDENCE_STYLES[match.confidence]}`}
                            >
                              {match.confidence}
                            </span>
                            {isInSharedBundle && (
                              <span className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                                {match.receipt_filename || `Receipt #${match.receipt_id}`}
                              </span>
                            )}
                            {match.already_dated && (
                              <span className="rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                                Receipt backfill
                              </span>
                            )}
                            {match.already_dated &&
                              match.existing_purchase_date &&
                              match.purchase_date !== match.existing_purchase_date && (
                                <>
                                  {dateVal !== match.existing_purchase_date && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setMatchDates((prev) => ({
                                          ...prev,
                                          [match.release_id]: match.existing_purchase_date!,
                                        }))
                                      }
                                      className="rounded-full border border-slate-500/40 bg-slate-500/10 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:bg-slate-500/20"
                                    >
                                      Keep existing: {match.existing_purchase_date}
                                    </button>
                                  )}
                                  {dateVal !== match.purchase_date && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setMatchDates((prev) => ({
                                          ...prev,
                                          [match.release_id]: match.purchase_date,
                                        }))
                                      }
                                      className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300 hover:bg-amber-500/20"
                                    >
                                      Use receipt: {match.purchase_date}
                                    </button>
                                  )}
                                </>
                              )}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {match.artists.join(", ") || "Unknown Artist"} · {match.retailer}
                          </div>
                          {(match.order_number ||
                            match.item_price != null ||
                            match.shipping_cost != null ||
                            match.tax_amount != null ||
                            match.order_total != null ||
                            match.receipt_url) && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px]">
                              {match.order_number && (
                                <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                  Order #{match.order_number}
                                </span>
                              )}
                              {match.item_price != null && (
                                <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                  Item {formatOrderAmount(match.item_price, match.currency)}
                                </span>
                              )}
                              {match.shipping_cost != null && (
                                <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                  Ship {formatOrderAmount(match.shipping_cost, match.currency)}
                                </span>
                              )}
                              {match.tax_amount != null && (
                                <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                  Tax {formatOrderAmount(match.tax_amount, match.currency)}
                                </span>
                              )}
                              {match.order_total != null && (
                                <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-emerald-300">
                                  Total {formatOrderAmount(match.order_total, match.currency)}
                                </span>
                              )}
                              {match.receipt_url && (
                                <a
                                  href={match.receipt_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 rounded border border-[#2a3347] bg-[#131720] px-1.5 py-0.5 text-sky-300 hover:border-sky-500/40"
                                >
                                  <FileText className="h-2.5 w-2.5" />
                                  View Receipt
                                </a>
                              )}
                            </div>
                          )}
                          {match.evidence && (
                            <div className="text-[11px] italic text-slate-500">
                              “{match.evidence}”
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-6 lg:pl-0">
                        <input
                          type="date"
                          aria-label={`Scanned date for ${match.title}`}
                          value={dateVal}
                          onChange={(e) =>
                            setMatchDates((prev) => ({
                              ...prev,
                              [match.release_id]: e.target.value,
                            }))
                          }
                          className="rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={`Edit details for ${match.title}`}
                          disabled={savingKey !== null}
                          onClick={() => openMatchEditor(match)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium disabled:opacity-40 ${
                            isEditing
                              ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                              : "border-[#2a3347] text-slate-300 hover:border-amber-500/40 hover:text-white"
                          }`}
                        >
                          <Pencil className="h-3 w-3" />
                          Edit
                        </button>
                        {match.receipt_id != null && (
                          <button
                            type="button"
                            aria-label={`Add another record to receipt for ${match.title}`}
                            disabled={savingKey !== null}
                            onClick={() =>
                              setLinkTarget({
                                receiptId: match.receipt_id as number,
                                filename: match.receipt_filename || `Receipt #${match.receipt_id}`,
                                purchaseDate: match.purchase_date,
                                orderNumber: match.order_number ?? null,
                                retailerDetected: match.retailer_detected ?? null,
                                currency: match.currency ?? null,
                                orderTotal: match.order_total ?? null,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[#2a3347] px-2 py-1 text-[11px] font-medium text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
                          >
                            <Plus className="h-3 w-3" />
                            Add Record
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!dateVal || savingKey !== null}
                          onClick={() => handleApplySingleMatch(match)}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
                        >
                          {isApplying ? "Applying..." : "Apply"}
                        </button>
                        <button
                          type="button"
                          aria-label={`Dismiss match for ${match.title}`}
                          disabled={savingKey !== null}
                          onClick={() => void handleDismissMatch(match.release_id)}
                          className="inline-flex items-center justify-center rounded-lg border border-[#2a3347] p-1 text-slate-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                        >
                          {isDismissing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <X className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {isEditing && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleSaveMatchDetails(match.release_id);
                        }}
                        className="space-y-2 border-t border-[#222938] pt-2.5"
                      >
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Currency</span>
                            <input
                              type="text"
                              placeholder="USD"
                              value={editCurrency}
                              onChange={(e) => setEditCurrency(e.target.value)}
                              className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Item Price</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editItemPrice}
                              onChange={(e) => setEditItemPrice(e.target.value)}
                              className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Shipping</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editShipping}
                              onChange={(e) => setEditShipping(e.target.value)}
                              className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Tax</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editTax}
                              onChange={(e) => setEditTax(e.target.value)}
                              className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Order Total</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editOrderTotal}
                              onChange={(e) => setEditOrderTotal(e.target.value)}
                              className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Order #</span>
                            <input
                              type="text"
                              value={editOrderNumber}
                              onChange={(e) => setEditOrderNumber(e.target.value)}
                              className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Retailer</span>
                            <input
                              type="text"
                              value={editRetailer}
                              onChange={(e) => setEditRetailer(e.target.value)}
                              className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 text-xs text-white focus:border-amber-500 focus:outline-none"
                            />
                          </label>
                        </div>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingMatchId(null)}
                            className="rounded-lg border border-[#2a3347] px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={isSavingEdit}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                          >
                            <Check className="h-3 w-3" />
                            {isSavingEdit ? "Saving..." : "Save Details"}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {scanUnmatched.length > 0 && (
            <div className="border-t border-[#222938] pt-3">
              <div className="mb-1.5 text-[11px] font-medium text-slate-400">
                Unmatched Orders Visible in Receipts ({scanUnmatched.length})
              </div>
              <ul className="space-y-1">
                {scanUnmatched.map((item, idx) => (
                  <li
                    key={`${item.label}-${idx}`}
                    className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500"
                  >
                    <span className="text-slate-300">{item.label}</span>
                    {item.purchase_date && (
                      <span className="font-mono text-slate-400">({item.purchase_date})</span>
                    )}
                    {item.evidence && <span className="italic">“{item.evidence}”</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {totalPriced > 0 && (
        <section className="space-y-3 rounded-2xl border border-[#222938] bg-[#131720] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-white">
                {scanScope === "missing_dates"
                  ? `Missing Dates Scope (${scopeItems.length})`
                  : `Missing Receipts Scope (${scopeItems.length})`}
              </h3>
              <span className="rounded-full bg-[#0f131b] px-2 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                of {totalPriced} priced
              </span>
            </div>
            <button
              type="button"
              aria-label="Toggle missing scope list"
              onClick={() => setScopeExpanded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#2a3347] px-2.5 py-1 text-xs text-slate-300 hover:text-white"
            >
              {scopeExpanded ? (
                <>
                  Hide List <ChevronUp className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  Show List <ChevronDown className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>

          {scopeRetailers.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setScopeRetailer("ALL");
                  setScopeExpanded(true);
                }}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                  scopeRetailer === "ALL" && scopeExpanded
                    ? "bg-amber-500 text-slate-950"
                    : "border border-[#263044] bg-[#0f131b] text-slate-300 hover:border-amber-500/40"
                }`}
              >
                All ({scopeItems.length})
              </button>
              {scopeRetailers.slice(0, 8).map(([ret, count]) => (
                <button
                  key={ret}
                  type="button"
                  onClick={() => {
                    setScopeRetailer(ret);
                    setScopeExpanded(true);
                  }}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    scopeRetailer === ret
                      ? "bg-amber-500 text-slate-950"
                      : "border border-[#263044] bg-[#0f131b] text-slate-300 hover:border-amber-500/40"
                  }`}
                >
                  {ret} ({count})
                </button>
              ))}
            </div>
          )}

          {scopeExpanded && (
            <div className="space-y-3 pt-1">
              {scopeItems.length === 0 ? (
                <p className="rounded-xl border border-dashed border-emerald-500/35 bg-emerald-500/5 py-4 text-center text-xs text-emerald-400">
                  {scanScope === "missing_dates"
                    ? `All ${totalPriced} priced records have purchase dates.`
                    : noReceiptCount > 0
                      ? `All ${onlineTarget} online purchases have archived receipts (${noReceiptCount} marked no receipt).`
                      : `All ${totalPriced} priced records have archived receipts.`}
                </p>
              ) : (
                <>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                      <input
                        type="text"
                        value={scopeQuery}
                        onChange={(e) => setScopeQuery(e.target.value)}
                        placeholder="Filter missing records by title, artist, retailer, or notes..."
                        className="w-full rounded-xl border border-[#2a3347] bg-[#0f131b] py-2 pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                    <select
                      aria-label="Filter scope by retailer"
                      value={scopeRetailer}
                      onChange={(e) => setScopeRetailer(e.target.value)}
                      className="rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-slate-300 focus:border-amber-500 focus:outline-none"
                    >
                      <option value="ALL">All Retailers ({scopeItems.length})</option>
                      {scopeRetailers.map(([ret, count]) => (
                        <option key={ret} value={ret}>
                          {ret} ({count})
                        </option>
                      ))}
                    </select>
                  </div>

                  {filteredScopeItems.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-[#2a3347] py-4 text-center text-xs text-slate-400">
                      No missing records match your filter.
                    </p>
                  ) : (
                    <div className="max-h-[420px] space-y-1.5 overflow-y-auto overscroll-contain pr-1">
                      {filteredScopeItems.map((item) => {
                        const purchase = item.purchase;
                        if (!purchase) return null;
                        const hasDate = Boolean((purchase.purchase_date ?? "").trim());
                        return (
                          <div
                            key={item.release_id}
                            className="flex items-center gap-3 rounded-xl border border-[#263044] bg-[#0f131b] px-3 py-2"
                          >
                            <CoverArt
                              src={item.thumb || item.cover_image}
                              title={item.title}
                              className="h-9 w-9 shrink-0 rounded-md ring-1 ring-white/10"
                            />
                            <div className="min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() => onSelectRelease?.(item.release_id)}
                                className="block max-w-full truncate text-left text-xs font-semibold text-white hover:text-amber-300"
                              >
                                {item.title}
                              </button>
                              <div className="truncate text-[11px] text-slate-400">
                                {item.artists.join(", ") || "Unknown Artist"} · {purchase.retailer}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2 text-[11px]">
                              <span className="font-mono text-slate-200 tabular-nums">
                                {formatUsd(purchase.price_usd)}
                              </span>
                              {hasDate ? (
                                <span className="font-mono text-slate-400 tabular-nums">
                                  {formatDateShort(purchase.purchase_date)}
                                </span>
                              ) : (
                                <span className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                                  No date
                                </span>
                              )}
                              {scanScope === "missing_receipts" && (
                                <button
                                  type="button"
                                  aria-label={`Mark ${item.title} as no receipt`}
                                  disabled={savingKey !== null}
                                  onClick={() => void handleMarkNoReceipt(item)}
                                  className="rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:border-amber-500/40 hover:text-amber-300 disabled:opacity-40"
                                >
                                  {savingKey === `noreceipt-${item.release_id}`
                                    ? "Saving..."
                                    : "No receipt"}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      )}

      <ReleasePickerModal
        open={linkTarget !== null}
        title="Link Record to Receipt"
        subtitle={
          linkTarget
            ? `${linkTarget.filename}${linkTarget.orderNumber ? ` · Order #${linkTarget.orderNumber}` : ""}`
            : undefined
        }
        releases={linkableReleases}
        onPick={(rel) => void handleLinkRecordToReceipt(rel)}
        onClose={() => setLinkTarget(null)}
      />
    </div>
  );
}
