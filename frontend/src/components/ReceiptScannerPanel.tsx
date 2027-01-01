import {
  AlertTriangle,
  Camera,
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
import {
  ALLOWED_RECEIPT_IMAGE_TYPES,
  isAllowedReceiptFile,
  isPdfReceiptFile,
  normalizeImageReceiptDataUrl,
  normalizeMimeType,
  readFileAsDataUrl,
  readPdfReceiptAsDataUrl,
} from "../lib/receiptFile";
import type {
  OrderType,
  ReleaseSummary,
  ReleaseTransitionOrigin,
  ScreenshotDateMatch,
  TriageConfidence,
  TriagePreorderApplyItem,
  TriagePreorderDraftRecord,
  TriageQueueItemRecord,
  TriageQueueStateResponse,
  TriageScope,
} from "../types";
import { ReleaseCoverThumb, ReleaseCoverTrigger } from "./ReleaseCoverTrigger";
import { ReleasePickerModal } from "./ReleasePickerModal";

interface ReceiptScannerPanelProps {
  releases: ReleaseSummary[];
  retailers?: string[];
  queueState: TriageQueueStateResponse | null;
  scanScope?: TriageScope;
  onScanScopeChange?: (scope: TriageScope) => void;
  onQueueStateChange: (next: TriageQueueStateResponse) => void;
  onRefreshQueue: () => Promise<void>;
  onRefreshCollection: () => void;
  onSelectRelease?: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
}

interface LinkTarget {
  receiptId: number;
  filename: string;
  purchaseDate?: string | null;
  orderNumber?: string | null;
  retailerDetected?: string | null;
  currency?: string | null;
  itemPrice?: number | null;
  shippingCost?: number | null;
  taxAmount?: number | null;
  orderTotal?: number | null;
  evidence?: string | null;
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

interface PreorderBundleGroup {
  receiptId: number;
  label: string;
  receiptUrl: string | null;
  orderNumber: string | null;
  currency: string | null;
  orderTotal: number | null;
  drafts: TriagePreorderDraftRecord[];
}

interface DraftInlineEdit {
  orderType: OrderType;
  title: string;
  retailer: string;
  priceUsd: string;
  orderDate: string;
  expectedShipDate: string;
}

const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
const MAX_CAMERA_RAW_BYTES = 25 * 1024 * 1024;
const CAMERA_MAX_DIM = 2200;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_BATCH_FILES = 20;
const MAX_REQUEST_IMAGES = 3;
const MAX_REQUEST_B64_CHARS = 8_000_000;

const CONFIDENCE_RANK: Record<TriageConfidence, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

const CONFIDENCE_STYLES: Record<TriageConfidence, string> = {
  high: "border-gain/40 bg-gain/10 text-gain",
  medium: "border-accent/40 bg-accent/10 text-accent",
  low: "border-ink/[0.18] bg-canvas-deep text-muted",
};

const ITEM_STATUS_STYLES: Record<string, string> = {
  queued: "border-ink/[0.15] bg-surface text-muted",
  scanning: "border-accent/45 bg-accent/10 text-accent",
  done: "border-gain/35 bg-gain/10 text-gain",
  error: "border-loss/40 bg-loss/10 text-loss",
};

const GENERIC_RETAILER_PLACEHOLDERS = new Set([
  "offline second hand",
  "unknown",
  "offline at pax west",
  "discount",
  "retail (original)",
]);

function defaultUpdatePurchaseFlag(match: ScreenshotDateMatch): boolean {
  const existingRetailerNorm = (match.existing_retailer ?? match.retailer ?? "")
    .trim()
    .toLowerCase();
  return GENERIC_RETAILER_PLACEHOLDERS.has(existingRetailerNorm);
}

function defaultMatchSelected(match: ScreenshotDateMatch): boolean {
  return match.confidence === "high" || match.confidence === "medium";
}

function getMatchPurchaseDiff(match: ScreenshotDateMatch): {
  hasDiff: boolean;
  priceDiff: boolean;
  retailerDiff: boolean;
} {
  if (match.has_purchase === false) {
    return { hasDiff: false, priceDiff: false, retailerDiff: false };
  }
  const existingPrice = match.existing_price_usd;
  const suggestedPrice = match.suggested_price_usd;
  const priceDiff =
    suggestedPrice != null &&
    (existingPrice == null || Math.abs(suggestedPrice - existingPrice) >= 0.01);
  const existingRetailer = (match.existing_retailer ?? match.retailer ?? "").trim().toLowerCase();
  const detectedRetailer = (match.retailer_detected ?? "").trim().toLowerCase();
  const retailerDiff = Boolean(detectedRetailer && existingRetailer !== detectedRetailer);
  return { hasDiff: priceDiff || retailerDiff, priceDiff, retailerDiff };
}

function formatQueuePillTooltip(item: TriageQueueItemRecord): string {
  if (item.error_message) return item.error_message;
  const base = `${item.filename} (${item.status})`;
  const summary = item.detected_summary;
  if (!summary) return base;
  const parts: string[] = [];
  if (summary.retailer_detected) parts.push(summary.retailer_detected);
  const amt = summary.order_total ?? summary.item_price;
  if (amt != null) parts.push(formatOrderAmount(amt, summary.currency));
  if (summary.purchase_date) parts.push(summary.purchase_date);
  return parts.length > 0 ? `${base} — ${parts.join(" · ")}` : base;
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

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) return 0;
  const b64 = dataUrl.slice(commaIdx + 1);
  return Math.floor((b64.length * 3) / 4);
}

function ensureJpgExtension(filename: string): string {
  const trimmed = filename.trim();
  if (!trimmed) return "receipt-photo.jpg";
  if (/\.jpe?g$/i.test(trimmed)) return trimmed;
  const dotIdx = trimmed.lastIndexOf(".");
  if (dotIdx > 0) return `${trimmed.slice(0, dotIdx)}.jpg`;
  return `${trimmed}.jpg`;
}

function resizeDataUrlToJpeg(dataUrl: string, maxDim = CAMERA_MAX_DIM): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let canvas: HTMLCanvasElement | null = null;
      try {
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (!srcW || !srcH) {
          reject(new Error("Invalid image dimensions"));
          return;
        }
        const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
        const dstW = Math.max(1, Math.round(srcW * scale));
        const dstH = Math.max(1, Math.round(srcH * scale));
        canvas = document.createElement("canvas");
        canvas.width = dstW;
        canvas.height = dstH;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Canvas 2D context unavailable"));
          return;
        }
        ctx.drawImage(img, 0, 0, dstW, dstH);
        const out = canvas.toDataURL("image/jpeg", 0.86);
        if (!out.startsWith("data:image/jpeg;base64,")) {
          reject(new Error("JPEG encoding unavailable"));
          return;
        }
        resolve(out);
      } catch (err) {
        reject(err instanceof Error ? err : new Error("Failed to resize camera photo"));
      } finally {
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
      }
    };
    img.onerror = () => reject(new Error("Could not decode image"));
    img.src = dataUrl;
  });
}

async function normalizeImageDataUrlForUpload(
  file: File,
  fallbackIndex: number,
  fromCamera: boolean,
): Promise<{ filename: string; dataUrl: string }> {
  const defaultName = fromCamera ? "receipt-photo.jpg" : `receipt-${fallbackIndex}`;
  const rawName = (file.name || "").trim() || defaultName;
  if (isPdfReceiptFile(file)) {
    const url = await readPdfReceiptAsDataUrl(file);
    return { filename: rawName, dataUrl: url };
  }

  const rawUrl = await readFileAsDataUrl(file);
  const mime = normalizeMimeType(file.type);
  const needsResize = file.size > 2_500_000 || !ALLOWED_RECEIPT_IMAGE_TYPES.has(mime);
  if (needsResize) {
    try {
      const resizedUrl = await resizeDataUrlToJpeg(rawUrl, CAMERA_MAX_DIM);
      if (estimateDataUrlBytes(resizedUrl) > MAX_SCREENSHOT_BYTES) {
        throw new Error("exceeds the 10 MB limit after resizing.");
      }
      return { filename: ensureJpgExtension(rawName), dataUrl: resizedUrl };
    } catch (err) {
      if (ALLOWED_RECEIPT_IMAGE_TYPES.has(mime) && file.size <= MAX_SCREENSHOT_BYTES) {
        return { filename: rawName, dataUrl: await normalizeImageReceiptDataUrl(file, rawUrl) };
      }
      throw err instanceof Error ? err : new Error("Could not process camera image.");
    }
  }

  return { filename: rawName, dataUrl: await normalizeImageReceiptDataUrl(file, rawUrl) };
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
  retailers = [],
  queueState,
  scanScope: controlledScanScope,
  onScanScopeChange,
  onQueueStateChange,
  onRefreshQueue,
  onRefreshCollection,
  onSelectRelease,
  onPrepareTransition,
}: ReceiptScannerPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const prevConfidenceRef = useRef<Map<number, TriageConfidence>>(new Map());
  const prevDraftUpdatedRef = useRef<Map<number, string>>(new Map());
  const prevDraftOrderTypeRef = useRef<Map<number, OrderType>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);
  const draftHighlightTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const [internalScanScope, setInternalScanScope] = useState<TriageScope>("missing_receipts");
  const scanScope = controlledScanScope ?? internalScanScope;
  const setScanScope = useCallback(
    (next: TriageScope) => {
      if (onScanScopeChange) {
        onScanScopeChange(next);
      } else {
        setInternalScanScope(next);
      }
    },
    [onScanScopeChange],
  );
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [matchDates, setMatchDates] = useState<Record<number, string>>({});
  const [matchPrices, setMatchPrices] = useState<Record<number, string>>({});
  const [matchRetailers, setMatchRetailers] = useState<Record<number, string>>({});
  const [updatePurchaseFlags, setUpdatePurchaseFlags] = useState<Record<number, boolean>>({});
  const [selectedMatches, setSelectedMatches] = useState<Record<number, boolean>>({});

  // Preorder draft inline state & breakdown editor
  const [draftEdits, setDraftEdits] = useState<Record<number, DraftInlineEdit>>({});
  const [selectedDrafts, setSelectedDrafts] = useState<Record<number, boolean>>({});
  const [editingDraftId, setEditingDraftId] = useState<number | null>(null);
  const [draftEditCurrency, setDraftEditCurrency] = useState("");
  const [draftEditItemPrice, setDraftEditItemPrice] = useState("");
  const [draftEditShipping, setDraftEditShipping] = useState("");
  const [draftEditTax, setDraftEditTax] = useState("");
  const [draftEditOrderTotal, setDraftEditOrderTotal] = useState("");
  const [draftEditOrderNumber, setDraftEditOrderNumber] = useState("");
  const [draftEditNotes, setDraftEditNotes] = useState("");
  const [highlightedDraftId, setHighlightedDraftId] = useState<number | null>(null);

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
      if (draftHighlightTimerRef.current !== null) {
        window.clearTimeout(draftHighlightTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!queueState) return;
    const prevConf = prevConfidenceRef.current;
    const nextConf = new Map<number, TriageConfidence>();
    const nextDatesPatch: Record<number, string> = {};
    const nextPricesPatch: Record<number, string> = {};
    const nextRetailersPatch: Record<number, string> = {};
    const nextUpdateFlagsPatch: Record<number, boolean> = {};
    const nextSelectedPatch: Record<number, boolean> = {};
    const removedIds: number[] = [];

    for (const match of queueState.matches) {
      nextConf.set(match.release_id, match.confidence);
      const oldConf = prevConf.get(match.release_id);
      if (!oldConf || CONFIDENCE_RANK[match.confidence] > CONFIDENCE_RANK[oldConf]) {
        nextDatesPatch[match.release_id] = match.purchase_date;
        const defaultPrice = match.suggested_price_usd ?? match.existing_price_usd;
        nextPricesPatch[match.release_id] = defaultPrice != null ? defaultPrice.toFixed(2) : "";
        nextRetailersPatch[match.release_id] =
          match.retailer_detected || match.existing_retailer || match.retailer || "";
        nextUpdateFlagsPatch[match.release_id] = defaultUpdatePurchaseFlag(match);
        nextSelectedPatch[match.release_id] = defaultMatchSelected(match);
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
      setMatchPrices((prev) => {
        const updated = { ...prev, ...nextPricesPatch };
        for (const id of removedIds) delete updated[id];
        return updated;
      });
      setMatchRetailers((prev) => {
        const updated = { ...prev, ...nextRetailersPatch };
        for (const id of removedIds) delete updated[id];
        return updated;
      });
      setUpdatePurchaseFlags((prev) => {
        const updated = { ...prev, ...nextUpdateFlagsPatch };
        for (const id of removedIds) delete updated[id];
        return updated;
      });
      setSelectedMatches((prev) => {
        const updated = { ...prev, ...nextSelectedPatch };
        for (const id of removedIds) delete updated[id];
        return updated;
      });
    }

    // Sync preorder drafts state (new drafts initialize edits; duplicate drafts default unchecked)
    const drafts = queueState.preorder_drafts ?? [];
    const prevDrafts = prevDraftUpdatedRef.current;
    const prevDraftOrderTypes = prevDraftOrderTypeRef.current;
    const nextDraftsMap = new Map<number, string>();
    const nextDraftOrderTypes = new Map<number, OrderType>();
    const draftEditsPatch: Record<number, DraftInlineEdit> = {};
    const draftOrderTypeKeepLocal = new Set<number>();
    const draftSelectedPatch: Record<number, boolean> = {};
    const removedDraftIds: number[] = [];

    for (const draft of drafts) {
      const serverOrderType: OrderType = draft.order_type === "preorder" ? "preorder" : "order";
      nextDraftsMap.set(draft.id, draft.updated_at);
      nextDraftOrderTypes.set(draft.id, serverOrderType);
      const prevStamp = prevDrafts.get(draft.id);
      const prevServerOrderType = prevDraftOrderTypes.get(draft.id);
      if (prevStamp === undefined || prevStamp !== draft.updated_at) {
        if (prevStamp !== undefined && prevServerOrderType === serverOrderType) {
          draftOrderTypeKeepLocal.add(draft.id);
        }
        draftEditsPatch[draft.id] = {
          orderType: serverOrderType,
          title: draft.title,
          retailer: draft.retailer || "",
          priceUsd: draft.price_usd != null ? draft.price_usd.toFixed(2) : "",
          orderDate: draft.order_date || "",
          expectedShipDate: draft.expected_ship_date || "",
        };
      }
      if (prevStamp === undefined) {
        draftSelectedPatch[draft.id] = draft.duplicate_preorder_id == null;
      }
    }
    for (const oldId of prevDrafts.keys()) {
      if (!nextDraftsMap.has(oldId)) {
        removedDraftIds.push(oldId);
      }
    }
    prevDraftUpdatedRef.current = nextDraftsMap;
    prevDraftOrderTypeRef.current = nextDraftOrderTypes;

    if (Object.keys(draftEditsPatch).length > 0 || removedDraftIds.length > 0) {
      setDraftEdits((prev) => {
        const updated: Record<number, DraftInlineEdit> = { ...prev };
        for (const [idStr, patch] of Object.entries(draftEditsPatch)) {
          const id = Number(idStr);
          updated[id] =
            draftOrderTypeKeepLocal.has(id) && prev[id]
              ? { ...patch, orderType: prev[id].orderType }
              : patch;
        }
        for (const id of removedDraftIds) delete updated[id];
        return updated;
      });
    }
    if (Object.keys(draftSelectedPatch).length > 0 || removedDraftIds.length > 0) {
      setSelectedDrafts((prev) => {
        const updated = { ...prev, ...draftSelectedPatch };
        for (const id of removedDraftIds) delete updated[id];
        return updated;
      });
    }
  }, [queueState]);

  const releaseById = useMemo(() => {
    const map = new Map<number, ReleaseSummary>();
    for (const item of releases) {
      map.set(item.release_id, item);
    }
    return map;
  }, [releases]);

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

  const missingReceiptsFallbackCount = useMemo(
    () =>
      releases.filter((r) => (r.receipt_count ?? 0) === 0 && !Boolean(r.purchase?.no_receipt))
        .length,
    [releases],
  );

  const scopeItems = useMemo(() => {
    if (scanScope === "missing_dates") {
      return pricedReleases.filter((r) => !(r.purchase?.purchase_date ?? "").trim());
    }
    return releases.filter(
      (r) => (r.receipt_count ?? 0) === 0 && !Boolean(r.purchase?.no_receipt),
    );
  }, [pricedReleases, releases, scanScope]);

  const unpricedScopeCount = useMemo(
    () => scopeItems.filter((r) => r.purchase === null).length,
    [scopeItems],
  );

  const scopeRetailers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of scopeItems) {
      const ret = item.purchase ? item.purchase.retailer || "Unknown" : "Unpriced";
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
        const ret = item.purchase ? item.purchase.retailer || "Unknown" : "Unpriced";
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
      .sort((a, b) => {
        if (scanScope === "missing_receipts") {
          const aUnpriced = a.purchase === null ? 0 : 1;
          const bUnpriced = b.purchase === null ? 0 : 1;
          if (aUnpriced !== bUnpriced) return aUnpriced - bUnpriced;
        }
        return (b.date_added ?? "").localeCompare(a.date_added ?? "");
      });
  }, [scopeItems, scopeQuery, scopeRetailer, scanScope]);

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
    async (fileList: File[], options?: { fromCamera?: boolean }) => {
      if (!llmConfigured || uploading || fileList.length === 0) return;
      const fromCamera = Boolean(options?.fromCamera);
      const errors: string[] = [];
      let queue = fileList;
      if (queue.length > MAX_BATCH_FILES) {
        errors.push(`Only the first ${MAX_BATCH_FILES} screenshots were queued.`);
        queue = queue.slice(0, MAX_BATCH_FILES);
      }

      const validFiles: File[] = [];
      for (const file of queue) {
        const label = file.name || (fromCamera ? "receipt-photo.jpg" : "receipt");
        const allowed = fromCamera
          ? normalizeMimeType(file.type).startsWith("image/") || isAllowedReceiptFile(file)
          : isAllowedReceiptFile(file);
        if (!allowed) {
          errors.push(`${label}: unsupported format (use PNG, JPEG, WebP, or PDF).`);
          continue;
        }
        if (file.size === 0) {
          errors.push(
            `${label}: file is empty (0 bytes). If it is stored in iCloud or cloud storage, download it locally first and retry.`,
          );
          continue;
        }
        const pdf = isPdfReceiptFile(file);
        const maxBytes = pdf
          ? MAX_PDF_BYTES
          : fromCamera
            ? MAX_CAMERA_RAW_BYTES
            : MAX_SCREENSHOT_BYTES;
        if (file.size > maxBytes) {
          const limitMb = pdf ? "15" : fromCamera ? "25" : "10";
          errors.push(`${label}: exceeds the ${limitMb} MB limit.`);
          continue;
        }
        validFiles.push(file);
      }

      if (validFiles.length === 0) {
        setScanError(errors.join(" "));
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
        if (cameraInputRef.current) {
          cameraInputRef.current.value = "";
        }
        return;
      }

      setScanError(null);
      setUploading(true);
      try {
        const encoded: Array<{ filename: string; image_data_url: string }> = [];
        for (let i = 0; i < validFiles.length; i += 1) {
          const file = validFiles[i];
          const label = file.name || (fromCamera ? "receipt-photo.jpg" : `receipt-${i + 1}`);
          try {
            const normalized = await normalizeImageDataUrlForUpload(file, i + 1, fromCamera);
            encoded.push({ filename: normalized.filename, image_data_url: normalized.dataUrl });
          } catch (err) {
            errors.push(`${label}: ${err instanceof Error ? err.message : "Could not read file"}`);
          }
        }

        if (encoded.length > 0) {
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
        if (cameraInputRef.current) {
          cameraInputRef.current.value = "";
        }
      }
    },
    [llmConfigured, uploading, onQueueStateChange, scanScope],
  );

  useEffect(() => {
    if (!llmConfigured || (releases.length === 0 && scanScope !== "new_preorders")) return;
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
  }, [llmConfigured, releases.length, scanScope, handleScanFiles]);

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
      setEditingDraftId(null);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to clear triage queue");
    } finally {
      setSavingKey(null);
    }
  };

  const handleJumpToDraft = (draftId: number) => {
    setHighlightedDraftId(draftId);
    if (draftHighlightTimerRef.current !== null) {
      window.clearTimeout(draftHighlightTimerRef.current);
    }
    draftHighlightTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setHighlightedDraftId((cur) => (cur === draftId ? null : cur));
      }
    }, 2500);
    window.setTimeout(() => {
      document
        .getElementById(`preorder-draft-${draftId}`)
        ?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }, 40);
  };

  const getDraftEdit = useCallback(
    (draft: TriagePreorderDraftRecord): DraftInlineEdit =>
      draftEdits[draft.id] ?? {
        orderType: draft.order_type === "preorder" ? "preorder" : "order",
        title: draft.title,
        retailer: draft.retailer || "",
        priceUsd: draft.price_usd != null ? draft.price_usd.toFixed(2) : "",
        orderDate: draft.order_date || "",
        expectedShipDate: draft.expected_ship_date || "",
      },
    [draftEdits],
  );

  const patchDraftInline = (draft: TriagePreorderDraftRecord, patch: Partial<DraftInlineEdit>) => {
    setDraftEdits((prev) => ({
      ...prev,
      [draft.id]: { ...getDraftEdit(draft), ...patch },
    }));
  };

  const parseDraftPriceUsd = useCallback(
    (draft: TriagePreorderDraftRecord): number | null => {
      const raw = getDraftEdit(draft).priceUsd.trim();
      if (!raw) return null;
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) return null;
      return Math.round(num * 100) / 100;
    },
    [getDraftEdit],
  );

  const buildDraftApplyItem = useCallback(
    (draft: TriagePreorderDraftRecord): TriagePreorderApplyItem | null => {
      const edit = getDraftEdit(draft);
      const title = edit.title.trim();
      const retailer = edit.retailer.trim();
      const priceUsd = parseDraftPriceUsd(draft);
      if (!title || !retailer || priceUsd === null) return null;
      return {
        draft_id: draft.id,
        order_type: edit.orderType,
        title,
        retailer,
        price_usd: priceUsd,
        order_date: edit.orderDate.trim() || null,
        expected_ship_date: edit.expectedShipDate.trim() || null,
      };
    },
    [getDraftEdit, parseDraftPriceUsd],
  );

  const openDraftEditor = (draft: TriagePreorderDraftRecord) => {
    setScanError(null);
    if (editingDraftId === draft.id) {
      setEditingDraftId(null);
      return;
    }
    setEditingDraftId(draft.id);
    setDraftEditCurrency(draft.currency ?? "");
    setDraftEditItemPrice(draft.item_price != null ? String(draft.item_price) : "");
    setDraftEditShipping(draft.shipping_cost != null ? String(draft.shipping_cost) : "");
    setDraftEditTax(draft.tax_amount != null ? String(draft.tax_amount) : "");
    setDraftEditOrderTotal(draft.order_total != null ? String(draft.order_total) : "");
    setDraftEditOrderNumber(draft.order_number ?? "");
    setDraftEditNotes(draft.notes ?? "");
  };

  const handleSaveDraftDetails = async (draft: TriagePreorderDraftRecord) => {
    setScanError(null);
    const edit = getDraftEdit(draft);
    let payload;
    try {
      payload = {
        order_type: edit.orderType,
        title: edit.title.trim() || undefined,
        retailer: edit.retailer.trim(),
        order_date: edit.orderDate.trim() || null,
        expected_ship_date: edit.expectedShipDate.trim() || null,
        price_usd: parseOptionalNonNegFloat(edit.priceUsd, "Landed USD"),
        currency: draftEditCurrency.trim() || null,
        item_price: parseOptionalNonNegFloat(draftEditItemPrice, "Item price"),
        shipping_cost: parseOptionalNonNegFloat(draftEditShipping, "Shipping"),
        tax_amount: parseOptionalNonNegFloat(draftEditTax, "Tax"),
        order_total: parseOptionalNonNegFloat(draftEditOrderTotal, "Order total"),
        order_number: draftEditOrderNumber.trim() || null,
        notes: draftEditNotes.trim() || null,
      };
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Invalid preorder field value");
      return;
    }
    setSavingKey(`draft-edit-${draft.id}`);
    try {
      const next = await api.updateTriagePreorderDraft(draft.id, payload);
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
      }
      setEditingDraftId(null);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to save preorder draft details");
    } finally {
      setSavingKey(null);
    }
  };

  const handleDismissDraft = async (draftId: number) => {
    setSavingKey(`draft-dismiss-${draftId}`);
    setScanError(null);
    try {
      await api.dismissTriagePreorderDraft(draftId);
      if (editingDraftId === draftId) {
        setEditingDraftId(null);
      }
      await onRefreshQueue();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to dismiss preorder draft");
    } finally {
      setSavingKey(null);
    }
  };

  const handleApplySingleDraft = async (draft: TriagePreorderDraftRecord) => {
    const item = buildDraftApplyItem(draft);
    if (!item) return;
    setSavingKey(`draft-apply-${draft.id}`);
    setScanError(null);
    try {
      const next = await api.applyTriagePreorderDrafts([item]);
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
      }
      if (editingDraftId === draft.id) {
        setEditingDraftId(null);
      }
      onRefreshCollection();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to add preorder");
    } finally {
      setSavingKey(null);
    }
  };

  const handleSplitDraft = async (draft: TriagePreorderDraftRecord) => {
    setScanError(null);
    const edit = getDraftEdit(draft);
    let priceUsd: number | null;
    try {
      priceUsd = parseOptionalNonNegFloat(edit.priceUsd, "Landed USD");
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Invalid Landed USD value");
      return;
    }
    const existingIds = new Set((queueState?.preorder_drafts ?? []).map((d) => d.id));
    setSavingKey(`draft-split-${draft.id}`);
    try {
      const next = await api.splitTriagePreorderDraft(draft.id, {
        count: 2,
        title: edit.title.trim() || undefined,
        retailer: edit.retailer.trim(),
        order_date: edit.orderDate.trim() || null,
        expected_ship_date: edit.expectedShipDate.trim() || null,
        order_type: edit.orderType,
        price_usd: priceUsd,
      });
      if (isValidQueueResponse(next)) {
        setDraftEdits((prev) => {
          if (!(draft.id in prev)) return prev;
          const copy = { ...prev };
          delete copy[draft.id];
          return copy;
        });
        onQueueStateChange(next);
        if (editingDraftId === draft.id) {
          setEditingDraftId(null);
        }
        const created = (next.preorder_drafts ?? []).find((d) => !existingIds.has(d.id));
        if (created) {
          handleJumpToDraft(created.id);
        }
      } else {
        await onRefreshQueue();
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to split order draft");
    } finally {
      setSavingKey(null);
    }
  };

  const handleAddOrderDraft = async (source: {
    receiptId: number;
    sourceItemId?: number | null;
    detectedSummary?: TriageQueueItemRecord["detected_summary"];
  }) => {
    setScanError(null);
    const existingDrafts = queueState?.preorder_drafts ?? [];
    const existingIds = new Set(existingDrafts.map((d) => d.id));
    const hasSibling = existingDrafts.some((d) => d.receipt_id === source.receiptId);
    const summary = !hasSibling ? source.detectedSummary : null;
    setSavingKey(`draft-add-${source.receiptId}`);
    try {
      const next = await api.createTriagePreorderDraft({
        receipt_id: source.receiptId,
        ...(source.sourceItemId != null ? { source_item_id: source.sourceItemId } : {}),
        ...(summary
          ? {
              ...(summary.retailer_detected ? { retailer: summary.retailer_detected } : {}),
              ...(summary.purchase_date ? { order_date: summary.purchase_date } : {}),
              ...(summary.order_number ? { order_number: summary.order_number } : {}),
              ...(summary.currency ? { currency: summary.currency } : {}),
              ...(summary.order_total != null ? { order_total: summary.order_total } : {}),
            }
          : {}),
      });
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
        const created = (next.preorder_drafts ?? []).find((d) => !existingIds.has(d.id));
        if (created) {
          handleJumpToDraft(created.id);
        }
      } else {
        await onRefreshQueue();
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to add order draft");
    } finally {
      setSavingKey(null);
    }
  };

  const handleSplitPreorderBundle = async (bundle: PreorderBundleGroup) => {
    const count = bundle.drafts.length;
    if (count < 2) return;
    const itemTotal = resolveBundleTotal(
      bundle.drafts.map((d) => d.item_price),
      bundle.orderTotal,
      true,
    );
    const shipNums = bundle.drafts
      .map((d) => d.shipping_cost)
      .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
    const taxNums = bundle.drafts
      .map((d) => d.tax_amount)
      .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
    const shipSum = shipNums.reduce((a, b) => a + b, 0);
    const taxSum = taxNums.reduce((a, b) => a + b, 0);
    const shipAllEqual =
      shipNums.length > 1 && shipNums.every((v) => Math.abs(v - shipNums[0]) < 0.005);
    const taxAllEqual =
      taxNums.length > 1 && taxNums.every((v) => Math.abs(v - taxNums[0]) < 0.005);
    const expectedExtras =
      bundle.orderTotal !== null && itemTotal !== null && bundle.orderTotal >= itemTotal - 0.01
        ? bundle.orderTotal - itemTotal
        : null;
    const extrasAlreadySplit =
      expectedExtras !== null && Math.abs(shipSum + taxSum - expectedExtras) < 0.05;
    const shippingTotal =
      shipNums.length === 0
        ? null
        : extrasAlreadySplit
          ? shipSum
          : shipAllEqual
            ? shipNums[0]
            : shipSum;
    const taxTotal =
      taxNums.length === 0
        ? null
        : extrasAlreadySplit
          ? taxSum
          : taxAllEqual
            ? taxNums[0]
            : taxSum;
    if (itemTotal === null && shippingTotal === null && taxTotal === null) {
      setScanError("No item price, shipping, tax, or order total available to split.");
      return;
    }

    const itemShares = itemTotal !== null ? splitAmountEqually(itemTotal, count) : null;
    const shippingShares = shippingTotal !== null ? splitAmountEqually(shippingTotal, count) : null;
    const taxShares = taxTotal !== null ? splitAmountEqually(taxTotal, count) : null;

    const origCombined =
      (itemTotal ?? 0) + (shippingTotal ?? 0) + (taxTotal ?? 0) || bundle.orderTotal || 0;
    const currency = (bundle.currency || "USD").toUpperCase();
    const totalUsdExisting = bundle.drafts.reduce((acc, d) => acc + (d.price_usd ?? 0), 0);
    const derivedRate =
      currency === "USD"
        ? 1.0
        : totalUsdExisting > 0 && origCombined > 0
          ? totalUsdExisting / origCombined
          : null;

    setSavingKey(`po-split-${bundle.receiptId}`);
    setScanError(null);
    try {
      let latestState: TriageQueueStateResponse | null = null;
      for (let i = 0; i < bundle.drafts.length; i += 1) {
        const draft = bundle.drafts[i];
        const shareSum =
          (itemShares ? itemShares[i] : 0) +
          (shippingShares ? shippingShares[i] : 0) +
          (taxShares ? taxShares[i] : 0);
        const patch: {
          item_price?: number;
          shipping_cost?: number;
          tax_amount?: number;
          price_usd?: number;
        } = {};
        if (itemShares) patch.item_price = itemShares[i];
        if (shippingShares) patch.shipping_cost = shippingShares[i];
        if (taxShares) patch.tax_amount = taxShares[i];
        if (derivedRate !== null && shareSum > 0) {
          patch.price_usd = Math.round(shareSum * derivedRate * 100) / 100;
        }
        const next = await api.updateTriagePreorderDraft(draft.id, patch);
        if (isValidQueueResponse(next)) {
          latestState = next;
        }
      }
      if (latestState) {
        onQueueStateChange(latestState);
      } else {
        await onRefreshQueue();
      }
      if (editingDraftId !== null && bundle.drafts.some((d) => d.id === editingDraftId)) {
        setEditingDraftId(null);
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to split preorder bundle");
    } finally {
      setSavingKey(null);
    }
  };

  const handlePromoteUnmatched = async (unmatchedId: number) => {
    const existingIds = new Set((queueState?.preorder_drafts ?? []).map((d) => d.id));
    setSavingKey(`promote-${unmatchedId}`);
    setScanError(null);
    try {
      const next = await api.promoteUnmatchedToPreorderDraft(unmatchedId);
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
        const created = (next.preorder_drafts ?? []).find((d) => !existingIds.has(d.id));
        if (created) {
          handleJumpToDraft(created.id);
        }
      } else {
        await onRefreshQueue();
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to save unmatched order as preorder");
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
      const payload: {
        release_id: number;
        receipt_id: number;
        purchase_date?: string;
        order_number: string | null;
        retailer_detected: string | null;
        currency: string | null;
        item_price?: number;
        shipping_cost?: number;
        tax_amount?: number;
        order_total: number | null;
        evidence: string;
      } = {
        release_id: rel.release_id,
        receipt_id: linkTarget.receiptId,
        purchase_date: linkTarget.purchaseDate ?? undefined,
        order_number: linkTarget.orderNumber ?? null,
        retailer_detected: linkTarget.retailerDetected ?? null,
        currency: linkTarget.currency ?? null,
        order_total: linkTarget.orderTotal ?? null,
        evidence: linkTarget.evidence?.trim() || "Manually linked to receipt",
      };
      if (linkTarget.itemPrice != null) payload.item_price = linkTarget.itemPrice;
      if (linkTarget.shippingCost != null) payload.shipping_cost = linkTarget.shippingCost;
      if (linkTarget.taxAmount != null) payload.tax_amount = linkTarget.taxAmount;
      const next = await api.createTriageMatch(payload);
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

  const parseMatchPriceUsd = useCallback(
    (match: ScreenshotDateMatch): number | null => {
      const fallback = match.suggested_price_usd ?? match.existing_price_usd;
      const raw = matchPrices[match.release_id] ?? (fallback != null ? fallback.toFixed(2) : "");
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num < 0) return null;
      return Math.round(num * 100) / 100;
    },
    [matchPrices],
  );

  const handleApplySingleMatch = async (match: ScreenshotDateMatch) => {
    const isUnpriced = match.has_purchase === false;
    const dateValue = (matchDates[match.release_id] ?? match.purchase_date).trim();
    if (!dateValue) return;
    if (isUnpriced ? !releaseById.has(match.release_id) : !pricedById.has(match.release_id)) return;
    const itemPayload: {
      release_id: number;
      purchase_date: string;
      price_usd?: number;
      retailer?: string;
    } = {
      release_id: match.release_id,
      purchase_date: dateValue,
    };
    const shouldUpdatePurchase =
      !isUnpriced &&
      (updatePurchaseFlags[match.release_id] ?? defaultUpdatePurchaseFlag(match)) &&
      getMatchPurchaseDiff(match).hasDiff;
    if (isUnpriced) {
      const parsedPrice = parseMatchPriceUsd(match);
      if (parsedPrice === null) return;
      itemPayload.price_usd = parsedPrice;
      const retailerVal = (
        matchRetailers[match.release_id] ??
        match.retailer_detected ??
        match.retailer ??
        ""
      ).trim();
      if (retailerVal) itemPayload.retailer = retailerVal;
    } else if (shouldUpdatePurchase) {
      const parsedPrice = parseMatchPriceUsd(match);
      if (parsedPrice !== null) itemPayload.price_usd = parsedPrice;
      const retailerVal = (
        matchRetailers[match.release_id] ??
        match.retailer_detected ??
        match.existing_retailer ??
        match.retailer ??
        ""
      ).trim();
      if (retailerVal) itemPayload.retailer = retailerVal;
    }
    setSavingKey(`scan-${match.release_id}`);
    setScanError(null);
    try {
      const next = await api.applyTriageMatches([itemPayload]);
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
  const preorderDrafts = queueState?.preorder_drafts ?? [];
  const queueItems = queueState?.items ?? [];
  const queueCounts = queueState?.counts;
  const isQueueRunning = Boolean(queueState?.running);
  const hasQueueContent = Boolean(
    queueItems.length > 0 ||
      scanMatches.length > 0 ||
      scanUnmatched.length > 0 ||
      preorderDrafts.length > 0,
  );
  const hasCollectionSection = Boolean(
    scanMatches.length > 0 ||
      scanUnmatched.length > 0 ||
      (isQueueRunning && scanScope !== "new_preorders") ||
      queueItems.some((item) => item.scope !== "new_preorders"),
  );

  const preorderBundles = useMemo<PreorderBundleGroup[]>(() => {
    const grouped = new Map<number, TriagePreorderDraftRecord[]>();
    for (const draft of preorderDrafts) {
      if (draft.receipt_id == null) continue;
      const list = grouped.get(draft.receipt_id) ?? [];
      list.push(draft);
      grouped.set(draft.receipt_id, list);
    }
    const result: PreorderBundleGroup[] = [];
    for (const [receiptId, drafts] of grouped.entries()) {
      if (drafts.length < 2) continue;
      const first = drafts[0];
      result.push({
        receiptId,
        label: first.receipt_filename || `Receipt #${receiptId}`,
        receiptUrl: drafts.find((d) => d.receipt_url)?.receipt_url ?? null,
        orderNumber: drafts.find((d) => d.order_number)?.order_number ?? null,
        currency: drafts.find((d) => d.currency)?.currency ?? null,
        orderTotal: drafts.find((d) => d.order_total != null)?.order_total ?? null,
        drafts,
      });
    }
    return result;
  }, [preorderDrafts]);

  const selectedDraftItems = useMemo(() => {
    const items: TriagePreorderApplyItem[] = [];
    for (const draft of preorderDrafts) {
      if (!selectedDrafts[draft.id]) continue;
      const built = buildDraftApplyItem(draft);
      if (built) items.push(built);
    }
    return items;
  }, [preorderDrafts, selectedDrafts, buildDraftApplyItem]);

  const handleApplySelectedDrafts = async () => {
    if (selectedDraftItems.length === 0) return;
    setSavingKey("draft-batch");
    setScanError(null);
    try {
      const next = await api.applyTriagePreorderDrafts(selectedDraftItems);
      if (isValidQueueResponse(next)) {
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
      }
      setEditingDraftId(null);
      onRefreshCollection();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to add selected preorders");
    } finally {
      setSavingKey(null);
    }
  };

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
    const rank = (r: ReleaseSummary) => {
      if (!r.purchase && (r.receipt_count ?? 0) === 0) return 0;
      if (!r.purchase) return 1;
      return 2;
    };
    return releases
      .filter((r) => !linkedIds.has(r.release_id))
      .sort((a, b) => rank(a) - rank(b) || (b.date_added ?? "").localeCompare(a.date_added ?? ""));
  }, [linkTarget, releases, scanMatches]);

  const selectedMatchList = useMemo(() => {
    return scanMatches.filter((m) => {
      if (!(selectedMatches[m.release_id] ?? defaultMatchSelected(m))) return false;
      const dateValue = (matchDates[m.release_id] ?? m.purchase_date).trim();
      if (!dateValue) return false;
      if (m.has_purchase === false) {
        return releaseById.has(m.release_id) && parseMatchPriceUsd(m) !== null;
      }
      return pricedById.has(m.release_id);
    });
  }, [scanMatches, selectedMatches, matchDates, pricedById, releaseById, parseMatchPriceUsd]);

  const handleApplySelectedMatches = async () => {
    if (selectedMatchList.length === 0) return;
    setSavingKey("scan-batch");
    setScanError(null);
    try {
      const payload = selectedMatchList.map((match) => {
        const base: {
          release_id: number;
          purchase_date: string;
          price_usd?: number;
          retailer?: string;
        } = {
          release_id: match.release_id,
          purchase_date: (matchDates[match.release_id] ?? match.purchase_date).trim(),
        };
        if (match.has_purchase === false) {
          const parsedPrice = parseMatchPriceUsd(match);
          if (parsedPrice !== null) base.price_usd = parsedPrice;
          const retailerVal = (
            matchRetailers[match.release_id] ??
            match.retailer_detected ??
            match.retailer ??
            ""
          ).trim();
          if (retailerVal) base.retailer = retailerVal;
        } else if (
          (updatePurchaseFlags[match.release_id] ?? defaultUpdatePurchaseFlag(match)) &&
          getMatchPurchaseDiff(match).hasDiff
        ) {
          const parsedPrice = parseMatchPriceUsd(match);
          if (parsedPrice !== null) base.price_usd = parsedPrice;
          const retailerVal = (
            matchRetailers[match.release_id] ??
            match.retailer_detected ??
            match.existing_retailer ??
            match.retailer ??
            ""
          ).trim();
          if (retailerVal) base.retailer = retailerVal;
        }
        return base;
      });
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
    <div className="space-y-4 sm:space-y-6">
      <section className="space-y-3 sm:space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2.5">
            <Sparkles className="h-4 w-4 text-accent" />
            <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
              Receipt Intake (AI)
            </h2>
            {llmConfigured ? (
              <span className="rounded-[2px] border border-gain/35 bg-gain/10 px-2 py-0.5 font-mono text-[10px] text-gain">
                {llmModel || "Vision LLM"}
              </span>
            ) : (
              <span className="rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-2 py-0.5 font-mono text-[10px] text-dim">
                AI not configured
              </span>
            )}
            {coverage && (
              <>
                <span className="font-mono text-[11px] text-muted tabular-nums">
                  {coverage.with_receipt}/{onlineTarget} receipts
                </span>
                {noReceiptCount > 0 && (
                  <span className="font-mono text-[11px] text-dim tabular-nums">
                    {noReceiptCount} no receipt
                  </span>
                )}
              </>
            )}
          </div>

          {llmConfigured && (
            <div
              className="flex flex-wrap rounded-[2px] border border-ink/[0.14] bg-canvas-deep p-0.5 font-mono text-[10px]"
              role="group"
              aria-label="Receipt scan scope"
            >
              <button
                type="button"
                onClick={() => setScanScope("missing_receipts")}
                className={`rounded-[2px] px-2 py-1 text-[9.5px] transition sm:px-2.5 sm:text-[10px] ${
                  scanScope === "missing_receipts"
                    ? "bg-accent font-semibold text-canvas"
                    : "text-muted hover:text-ink"
                }`}
              >
                Collection Receipts (
                {coverage
                  ? (coverage.missing_receipt ?? 0) + (coverage.unpriced_missing_receipt ?? 0)
                  : missingReceiptsFallbackCount}
                )
              </button>
              <button
                type="button"
                onClick={() => setScanScope("missing_dates")}
                className={`rounded-[2px] px-2 py-1 text-[9.5px] transition sm:px-2.5 sm:text-[10px] ${
                  scanScope === "missing_dates"
                    ? "bg-accent font-semibold text-canvas"
                    : "text-muted hover:text-ink"
                }`}
              >
                Missing Dates ({coverage?.missing_date ?? missingDateFallbackCount})
              </button>
              <button
                type="button"
                onClick={() => setScanScope("new_preorders")}
                className={`rounded-[2px] px-2 py-1 text-[9.5px] transition sm:px-2.5 sm:text-[10px] ${
                  scanScope === "new_preorders"
                    ? "bg-accent font-semibold text-canvas"
                    : "text-muted hover:text-ink"
                }`}
              >
                Orders &amp; Pre-orders
              </button>
            </div>
          )}
        </div>

        {coverage && coverage.total_priced > 0 && (
          <div className="h-[2px] w-full overflow-hidden bg-ink/[0.12]">
            <div
              className={`h-full transition-all duration-300 ${
                coverage.missing_receipt === 0 ? "bg-gain" : "bg-accent"
              }`}
              style={{ width: `${coveragePct}%` }}
            />
          </div>
        )}

        <datalist id="preorder-draft-retailers">
          {retailers.map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>

        {releases.length === 0 && scanScope !== "new_preorders" ? (
          <p className="rounded-[2px] border border-dashed border-ink/[0.16] py-6 text-center text-xs text-dim">
            No releases in collection yet. Sync your collection to scan receipts, or switch to Orders &amp; Pre-orders.
          </p>
        ) : !llmConfigured ? (
          <p className="text-xs text-muted">
            Set <code className="text-ink">LLM_API_KEY</code> or{" "}
            <code className="text-ink">LLM_ENV_FILE</code> (check{" "}
            <span className="text-ink/90">Settings → Integrations</span>) to extract order dates
            and archive details from buying-history screenshots or PDF receipts.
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
              className={`flex flex-col gap-2.5 rounded-[3px] border border-dashed px-3 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4 sm:py-4 ${
                isDragging
                  ? "border-accent bg-accent/10"
                  : "border-accent/45 bg-surface"
              }`}
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.14] bg-canvas-deep text-accent">
                  {isQueueRunning || uploading ? (
                    <Loader2 className="h-4 w-4 animate-spin text-accent" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-ink">
                    {uploading
                      ? "Uploading receipts..."
                      : isQueueRunning && queueCounts
                        ? `Processing queue: ${queueCounts.done}/${queueCounts.total} done (${queueCounts.scanning} scanning, ${queueCounts.queued} queued)...`
                        : queueItems.length > 0 && queueCounts
                          ? `${queueCounts.done} scanned${queueCounts.error > 0 ? ` · ${queueCounts.error} failed` : ""}`
                          : scanScope === "new_preorders"
                            ? "Drop order or pre-order confirmation screenshots or PDFs here (or paste an image)"
                            : "Drop order-history screenshots or PDF receipts here (or paste an image)"}
                  </div>
                  <div className="text-[11px] text-muted">
                    {scanScope === "new_preorders"
                      ? "Extracts vinyl items, order dates, estimated delivery/ship windows, and FX landed USD into editable order drafts."
                      : "PDFs scan 1 per call; screenshots batch 3 per call. Matched receipts & order details are archived with each record."}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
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
                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  aria-label="Capture receipt photo with camera"
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void handleScanFiles(files, { fromCamera: true });
                  }}
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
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
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => cameraInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-accent/45 bg-canvas-deep px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-accent transition hover:bg-accent/15 disabled:opacity-50"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Open Camera
                </button>
                {hasQueueContent && (
                  <button
                    type="button"
                    disabled={savingKey === "scan-clear"}
                    title="Resets this workbench queue and unapplied drafts. Saved receipts remain permanently archived."
                    onClick={() => void clearScan()}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[11px] text-muted transition hover:text-ink disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    Clear Workbench
                  </button>
                )}
              </div>
            </div>

            {queueItems.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {queueItems.slice(0, 10).map((item) => (
                    <span
                      key={item.id}
                      title={formatQueuePillTooltip(item)}
                      className={`inline-flex max-w-[220px] items-center gap-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] ${ITEM_STATUS_STYLES[item.status] || ITEM_STATUS_STYLES.queued}`}
                    >
                      {item.status === "scanning" && (
                        <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                      )}
                      <span className="truncate">{item.filename}</span>
                      <span className="shrink-0 uppercase opacity-80">{item.status}</span>
                      {item.status === "done" && item.receipt_id != null && item.scope === "new_preorders" && (
                        <button
                          type="button"
                          aria-label={`Add order draft to ${item.filename}`}
                          title="Add another order item from this receipt"
                          disabled={savingKey !== null}
                          onClick={() =>
                            void handleAddOrderDraft({
                              receiptId: item.receipt_id as number,
                              sourceItemId: item.id,
                              detectedSummary: item.detected_summary,
                            })
                          }
                          className="ml-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] bg-ink/10 text-current transition hover:bg-accent hover:text-canvas disabled:opacity-40"
                        >
                          <Plus className="h-2.5 w-2.5" />
                        </button>
                      )}
                      {item.status === "done" && item.receipt_id != null && item.scope !== "new_preorders" && (
                        <button
                          type="button"
                          aria-label={`Link record to ${item.filename}`}
                          onClick={() => {
                            const existing = scanMatches.find((m) => m.receipt_id === item.receipt_id);
                            const summary = item.detected_summary;
                            setLinkTarget({
                              receiptId: item.receipt_id as number,
                              filename: item.filename,
                              purchaseDate: existing?.purchase_date ?? summary?.purchase_date ?? null,
                              orderNumber: existing?.order_number ?? summary?.order_number ?? null,
                              retailerDetected:
                                existing?.retailer_detected ?? summary?.retailer_detected ?? null,
                              currency: existing?.currency ?? summary?.currency ?? null,
                              itemPrice: existing?.item_price ?? summary?.item_price ?? null,
                              shippingCost: existing?.shipping_cost ?? summary?.shipping_cost ?? null,
                              taxAmount: existing?.tax_amount ?? summary?.tax_amount ?? null,
                              orderTotal: existing?.order_total ?? summary?.order_total ?? null,
                              evidence: existing ? null : (summary?.evidence ?? null),
                            });
                          }}
                          className="ml-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] bg-ink/10 text-current transition hover:bg-accent hover:text-canvas"
                        >
                          <Plus className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </span>
                  ))}
                  {queueItems.length > 10 && (
                    <span className="rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2 py-0.5 font-mono text-[10px] text-dim">
                      +{queueItems.length - 10} more
                    </span>
                  )}
                </div>
                {!isQueueRunning &&
                  scanMatches.length === 0 &&
                  preorderDrafts.length === 0 &&
                  scanUnmatched.length === 0 && (
                    <p className="font-mono text-[10.5px] text-dim">
                      All items processed — saved receipts stay archived; Clear Workbench only resets this scratchpad.
                    </p>
                  )}
              </div>
            )}

            {scanError && (
              <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3 py-2 text-xs text-[#f0b4ab]">
                {scanError}
              </div>
            )}
          </>
        )}
      </section>

      {hasQueueContent &&
        preorderDrafts.length === 0 &&
        !hasCollectionSection &&
        scanScope === "new_preorders" && (
          <section className="border-t border-ink/[0.12] pt-5">
            <p className="rounded-[2px] border border-dashed border-ink/[0.16] py-4 text-center text-xs text-dim">
              {isQueueRunning
                ? "Scanning receipts for orders & pre-orders..."
                : "No order or pre-order items detected in uploaded receipts."}
            </p>
          </section>
        )}

      {preorderDrafts.length > 0 && (
        <section className="space-y-3 border-t border-ink/[0.12] pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <h3 className="font-serif text-lg font-medium text-ink">
                Extracted Order Drafts ({preorderDrafts.length})
              </h3>
              {!hasCollectionSection &&
                queueState?.usage.total_tokens !== null &&
                queueState?.usage.total_tokens !== undefined && (
                  <span className="font-mono text-[10px] text-muted tabular-nums">
                    {queueState.usage.total_tokens} tok
                  </span>
                )}
              {!hasCollectionSection && formattedScanCost && (
                <span className="font-mono text-[10px] text-gain tabular-nums">
                  {formattedScanCost}
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={selectedDraftItems.length === 0 || savingKey !== null}
              onClick={() => void handleApplySelectedDrafts()}
              className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              {savingKey === "draft-batch"
                ? "Adding..."
                : `Add Selected (${selectedDraftItems.length})`}
            </button>
          </div>

          {preorderBundles.length > 0 && (
            <div className="space-y-2.5">
              {preorderBundles.map((bundle) => {
                const isSplitting = savingKey === `po-split-${bundle.receiptId}`;
                return (
                  <div
                    key={bundle.receiptId}
                    className="space-y-2.5 rounded-[3px] border border-accent/35 border-l-2 border-l-accent bg-surface p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-ink">
                        {bundle.receiptUrl ? (
                          <a
                            href={bundle.receiptUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open preorder receipt ${bundle.label}`}
                            className="inline-flex items-center gap-1 font-medium text-accent underline decoration-accent/45 underline-offset-2 hover:text-ink"
                          >
                            <FileText className="h-3.5 w-3.5 shrink-0 text-accent" />
                            <span>{bundle.label}</span>
                            <ExternalLink className="h-3 w-3 shrink-0 opacity-80" />
                          </a>
                        ) : (
                          <span className="font-medium text-accent">{bundle.label}</span>
                        )}
                        <span className="rounded-[2px] border border-accent/30 bg-canvas-deep px-2 py-0.5 font-mono text-[10px] text-accent">
                          {bundle.drafts.length} items
                        </span>
                        {bundle.orderNumber && (
                          <span className="font-mono text-[10px] text-muted">
                            Order #{bundle.orderNumber}
                          </span>
                        )}
                        {bundle.orderTotal != null && (
                          <span className="font-mono text-[10px] text-gain">
                            Total {formatOrderAmount(bundle.orderTotal, bundle.currency)}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={`Add another order item to bundle ${bundle.label}`}
                          disabled={savingKey !== null}
                          onClick={() =>
                            void handleAddOrderDraft({
                              receiptId: bundle.receiptId,
                              sourceItemId: bundle.drafts[0]?.source_item_id ?? null,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.18] bg-canvas-deep px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/55 hover:text-accent disabled:opacity-40"
                        >
                          {savingKey === `draft-add-${bundle.receiptId}` ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Plus className="h-3 w-3" />
                          )}
                          Add Item
                        </button>
                        <button
                          type="button"
                          aria-label={`Split preorder bundle equally for ${bundle.label}`}
                          disabled={savingKey !== null}
                          onClick={() => void handleSplitPreorderBundle(bundle)}
                          className="inline-flex items-center gap-1.5 rounded-[2px] border border-accent/45 bg-canvas-deep px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-accent transition hover:bg-accent/15 disabled:opacity-40"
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
                      {bundle.drafts.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          aria-label={`Jump to draft ${d.title}`}
                          onClick={() => handleJumpToDraft(d.id)}
                          className="inline-flex max-w-full items-center gap-1.5 rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2.5 py-0.5 text-[11px] text-ink/90 transition hover:border-accent hover:text-ink"
                        >
                          <span className="truncate">{d.title}</span>
                          <span className="shrink-0 font-mono text-[10px] text-accent tabular-nums">
                            {d.price_usd != null ? formatUsd(d.price_usd) : "no USD"}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-2.5">
            {preorderDrafts.map((draft) => {
              const edit = getDraftEdit(draft);
              const isChecked = Boolean(selectedDrafts[draft.id]);
              const isEditing = editingDraftId === draft.id;
              const isApplying = savingKey === `draft-apply-${draft.id}`;
              const isDismissing = savingKey === `draft-dismiss-${draft.id}`;
              const isSavingEdit = savingKey === `draft-edit-${draft.id}`;
              const isHighlighted = highlightedDraftId === draft.id;
              const canApply = buildDraftApplyItem(draft) !== null;
              return (
                <div
                  id={`preorder-draft-${draft.id}`}
                  key={draft.id}
                  className={`space-y-2.5 rounded-[3px] border bg-surface p-3.5 transition ${
                    isHighlighted
                      ? "border-accent ring-2 ring-amber-400/40"
                      : "border-ink/[0.13]"
                  }`}
                >
                  <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <input
                        type="checkbox"
                        aria-label={`Select preorder draft for ${draft.title}`}
                        checked={isChecked}
                        onChange={(e) =>
                          setSelectedDrafts((prev) => ({
                            ...prev,
                            [draft.id]: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 shrink-0 accent-[#d6a054]"
                      />
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <input
                          type="text"
                          aria-label={`Draft title for ${draft.title}`}
                          value={edit.title}
                          onChange={(e) => patchDraftInline(draft, { title: e.target.value })}
                          className="min-w-[180px] flex-1 rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2 py-1 font-serif text-[14px] text-ink focus:border-accent focus:outline-none"
                        />
                        <span
                          className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] ${CONFIDENCE_STYLES[draft.confidence]}`}
                        >
                          {draft.confidence}
                        </span>
                        {draft.duplicate_preorder_id != null && (
                          <span className="inline-flex items-center gap-1 rounded-[2px] border border-accent/55 bg-accent/15 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-accent">
                            <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                            Possible duplicate: {draft.duplicate_preorder_title}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-6 lg:pl-0">
                      <div
                        className="inline-flex rounded-[2px] border border-ink/[0.14] bg-canvas-deep p-0.5 font-mono text-[9.5px]"
                        role="group"
                        aria-label={`Order type for ${draft.title}`}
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
                            aria-pressed={edit.orderType === value}
                            onClick={() => patchDraftInline(draft, { orderType: value })}
                            className={`rounded-[2px] px-1.5 py-0.5 uppercase tracking-[0.03em] transition ${
                              edit.orderType === value
                                ? "bg-accent font-semibold text-canvas"
                                : "text-muted hover:text-ink"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        aria-label={`Split draft for ${draft.title}`}
                        title="Split into 2 order items sharing this receipt"
                        disabled={savingKey !== null}
                        onClick={() => void handleSplitDraft(draft)}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2 py-1 font-mono text-[10px] font-medium text-muted transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
                      >
                        {savingKey === `draft-split-${draft.id}` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Divide className="h-3 w-3" />
                        )}
                        Split
                      </button>
                      <button
                        type="button"
                        aria-label={`Edit breakdown for ${draft.title}`}
                        disabled={savingKey !== null}
                        onClick={() => openDraftEditor(draft)}
                        className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-[10px] font-medium transition disabled:opacity-40 ${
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
                        disabled={!canApply || savingKey !== null}
                        onClick={() => void handleApplySingleDraft(draft)}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-accent transition hover:bg-accent/25 disabled:opacity-40"
                      >
                        {isApplying
                          ? "Adding..."
                          : edit.orderType === "preorder"
                            ? "Add Pre-order"
                            : "Add Order"}
                      </button>
                      <button
                        type="button"
                        aria-label={`Dismiss preorder draft for ${draft.title}`}
                        disabled={savingKey !== null}
                        onClick={() => void handleDismissDraft(draft.id)}
                        className="inline-flex items-center justify-center rounded-[2px] border border-ink/[0.14] p-1 text-dim transition hover:border-loss/50 hover:text-loss disabled:opacity-40"
                      >
                        {isDismissing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <X className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 pl-6">
                    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                      <label className="block min-w-0">
                        <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                          Retailer
                        </span>
                        <input
                          type="text"
                          list="preorder-draft-retailers"
                          aria-label={`Draft retailer for ${draft.title}`}
                          placeholder="Storefront"
                          value={edit.retailer}
                          onChange={(e) =>
                            patchDraftInline(draft, { retailer: e.target.value })
                          }
                          className="mt-0.5 block h-7 w-full min-w-0 max-w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="block min-w-0">
                        <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                          Landed USD
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          aria-label={`Draft landed USD for ${draft.title}`}
                          placeholder="0.00"
                          value={edit.priceUsd}
                          onChange={(e) =>
                            patchDraftInline(draft, { priceUsd: e.target.value })
                          }
                          className="mt-0.5 block h-7 w-full min-w-0 max-w-full rounded-[2px] border border-accent/40 bg-canvas-deep px-2 py-1 font-mono text-xs text-ink tabular-nums placeholder:text-dim focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="block min-w-0">
                        <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                          Order Date
                        </span>
                        <input
                          type="date"
                          aria-label={`Draft order date for ${draft.title}`}
                          value={edit.orderDate}
                          onChange={(e) =>
                            patchDraftInline(draft, { orderDate: e.target.value })
                          }
                          className="mt-0.5 block h-7 w-full min-w-0 max-w-full appearance-none rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        />
                      </label>
                      <label className="block min-w-0">
                        <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                          {edit.orderType === "preorder" ? "Est. Ship" : "Est. Delivery"}
                        </span>
                        <input
                          type="text"
                          aria-label={
                            edit.orderType === "preorder"
                              ? `Draft estimated ship for ${draft.title}`
                              : `Draft estimated delivery for ${draft.title}`
                          }
                          placeholder={edit.orderType === "preorder" ? "e.g. 2027-Q2" : "optional"}
                          value={edit.expectedShipDate}
                          onChange={(e) =>
                            patchDraftInline(draft, { expectedShipDate: e.target.value })
                          }
                          className="mt-0.5 block h-7 w-full min-w-0 max-w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                        />
                      </label>
                    </div>

                    {(draft.order_number ||
                      draft.item_price != null ||
                      draft.shipping_cost != null ||
                      draft.tax_amount != null ||
                      draft.order_total != null ||
                      draft.receipt_url) && (
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        {draft.order_number && (
                          <span className="rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                            Order #{draft.order_number}
                          </span>
                        )}
                        {draft.item_price != null && (
                          <span className="rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                            Item {formatOrderAmount(draft.item_price, draft.currency)}
                          </span>
                        )}
                        {draft.shipping_cost != null && (
                          <span className="rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                            Ship {formatOrderAmount(draft.shipping_cost, draft.currency)}
                          </span>
                        )}
                        {draft.tax_amount != null && (
                          <span className="rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                            Tax {formatOrderAmount(draft.tax_amount, draft.currency)}
                          </span>
                        )}
                        {draft.order_total != null && (
                          <span className="rounded-[2px] border border-gain/25 bg-canvas-deep px-1.5 py-0.5 text-gain">
                            Total {formatOrderAmount(draft.order_total, draft.currency)}
                          </span>
                        )}
                        {draft.receipt_url && (
                          <a
                            href={draft.receipt_url}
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
                    {draft.evidence && (
                      <div className="text-[11px] italic text-dim">“{draft.evidence}”</div>
                    )}
                  </div>

                  {isEditing && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleSaveDraftDetails(draft);
                      }}
                      className="space-y-2.5 border-t border-ink/[0.1] pt-3"
                    >
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                        <label className="block">
                          <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                            Currency
                          </span>
                          <input
                            type="text"
                            placeholder="USD"
                            aria-label={`Draft currency for ${draft.title}`}
                            value={draftEditCurrency}
                            onChange={(e) => setDraftEditCurrency(e.target.value)}
                            className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                          />
                        </label>
                        <label className="block">
                          <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                            Item Price
                          </span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            aria-label={`Draft item price for ${draft.title}`}
                            value={draftEditItemPrice}
                            onChange={(e) => setDraftEditItemPrice(e.target.value)}
                            className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                          />
                        </label>
                        <label className="block">
                          <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                            Shipping
                          </span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            aria-label={`Draft shipping for ${draft.title}`}
                            value={draftEditShipping}
                            onChange={(e) => setDraftEditShipping(e.target.value)}
                            className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                          />
                        </label>
                        <label className="block">
                          <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                            Tax
                          </span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            aria-label={`Draft tax for ${draft.title}`}
                            value={draftEditTax}
                            onChange={(e) => setDraftEditTax(e.target.value)}
                            className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                          />
                        </label>
                        <label className="block">
                          <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                            Order Total
                          </span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            aria-label={`Draft order total for ${draft.title}`}
                            value={draftEditOrderTotal}
                            onChange={(e) => setDraftEditOrderTotal(e.target.value)}
                            className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                          />
                        </label>
                        <label className="block">
                          <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                            Order #
                          </span>
                          <input
                            type="text"
                            aria-label={`Draft order number for ${draft.title}`}
                            value={draftEditOrderNumber}
                            onChange={(e) => setDraftEditOrderNumber(e.target.value)}
                            className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                          />
                        </label>
                      </div>
                      <label className="block">
                        <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">
                          Notes
                        </span>
                        <input
                          type="text"
                          aria-label={`Draft notes for ${draft.title}`}
                          value={draftEditNotes}
                          onChange={(e) => setDraftEditNotes(e.target.value)}
                          className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 text-xs text-ink focus:border-accent focus:outline-none"
                        />
                      </label>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingDraftId(null)}
                          className="rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] text-muted transition hover:text-ink"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={isSavingEdit}
                          className="inline-flex items-center gap-1 rounded-[2px] bg-accent px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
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
        </section>
      )}

      {hasCollectionSection && (
        <section className="space-y-3 border-t border-ink/[0.12] pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <h3 className="font-serif text-lg font-medium text-ink">
                Extracted Matches ({scanMatches.length})
              </h3>
              {queueState?.usage.total_tokens !== null &&
                queueState?.usage.total_tokens !== undefined && (
                  <span className="font-mono text-[10px] text-muted tabular-nums">
                    {queueState.usage.total_tokens} tok
                  </span>
                )}
              {formattedScanCost && (
                <span className="font-mono text-[10px] text-gain tabular-nums">
                  {formattedScanCost}
                </span>
              )}
            </div>
            {scanMatches.length > 0 && (
              <button
                type="button"
                disabled={selectedMatchList.length === 0 || savingKey !== null}
                onClick={handleApplySelectedMatches}
                className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                {savingKey === "scan-batch"
                  ? "Applying..."
                  : `Apply Selected (${selectedMatchList.length})`}
              </button>
            )}
          </div>

          {sharedBundles.length > 0 && (
            <div className="space-y-2.5">
              {sharedBundles.map((bundle) => {
                const isSplitting = savingKey === `split-${bundle.receiptId}`;
                return (
                  <div
                    key={bundle.receiptId}
                    className="space-y-2.5 rounded-[3px] border border-accent/35 border-l-2 border-l-accent bg-surface p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-ink">
                        {bundle.receiptUrl ? (
                          <a
                            href={bundle.receiptUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open receipt ${bundle.label}`}
                            className="inline-flex items-center gap-1 font-medium text-accent underline decoration-accent/45 underline-offset-2 hover:text-ink"
                          >
                            <FileText className="h-3.5 w-3.5 shrink-0 text-accent" />
                            <span>{bundle.label}</span>
                            <ExternalLink className="h-3 w-3 shrink-0 opacity-80" />
                          </a>
                        ) : (
                          <span className="font-medium text-accent">{bundle.label}</span>
                        )}
                        <span className="rounded-[2px] border border-accent/30 bg-canvas-deep px-2 py-0.5 font-mono text-[10px] text-accent">
                          {bundle.matches.length} records linked
                        </span>
                        {bundle.orderNumber && (
                          <span className="font-mono text-[10px] text-muted">
                            Order #{bundle.orderNumber}
                          </span>
                        )}
                        {bundle.orderTotal != null && (
                          <span className="font-mono text-[10px] text-gain">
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
                          className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-[10px] text-ink/90 transition hover:border-gain/50 hover:text-gain disabled:opacity-40"
                        >
                          <Plus className="h-3 w-3" />
                          Add Record
                        </button>
                        <button
                          type="button"
                          aria-label={`Split bundle equally for ${bundle.label}`}
                          disabled={savingKey !== null}
                          onClick={() => void handleSplitBundle(bundle)}
                          className="inline-flex items-center gap-1.5 rounded-[2px] border border-accent/45 bg-canvas-deep px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-accent transition hover:bg-accent/15 disabled:opacity-40"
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
                          className="inline-flex max-w-full items-center gap-1.5 rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2.5 py-0.5 text-[11px] text-ink/90 transition hover:border-accent hover:text-ink"
                        >
                          <span className="truncate">{m.title}</span>
                          <span className="shrink-0 font-mono text-[10px] text-accent tabular-nums">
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
            <p className="rounded-[2px] border border-dashed border-ink/[0.16] py-4 text-center text-xs text-dim">
              {isQueueRunning
                ? "Scanning receipts for matching purchases..."
                : "No matching purchases detected in uploaded receipts."}
            </p>
          ) : (
            <div className="space-y-2.5">
              {scanMatches.map((match) => {
                const isUnpriced = match.has_purchase === false;
                const purchaseDiff = getMatchPurchaseDiff(match);
                const updatePurchaseChecked =
                  updatePurchaseFlags[match.release_id] ?? defaultUpdatePurchaseFlag(match);
                const dateVal = matchDates[match.release_id] ?? match.purchase_date;
                const defaultPriceVal = match.suggested_price_usd ?? match.existing_price_usd;
                const priceInputVal =
                  matchPrices[match.release_id] ??
                  (defaultPriceVal != null ? defaultPriceVal.toFixed(2) : "");
                const retailerInputVal =
                  matchRetailers[match.release_id] ??
                  match.retailer_detected ??
                  match.existing_retailer ??
                  match.retailer ??
                  "";
                const parsedPrice = isUnpriced ? parseMatchPriceUsd(match) : null;
                const isChecked = selectedMatches[match.release_id] ?? defaultMatchSelected(match);
                const isApplying = savingKey === `scan-${match.release_id}`;
                const isDismissing = savingKey === `dismiss-${match.release_id}`;
                const isEditing = editingMatchId === match.release_id;
                const isSavingEdit = savingKey === `edit-${match.release_id}`;
                const isHighlighted = highlightedMatchId === match.release_id;
                const isInSharedBundle =
                  match.receipt_id != null && sharedBundleReceiptIds.has(match.receipt_id);
                const subtitleText = [
                  match.artists.join(", ") || "Unknown Artist",
                  match.retailer || (isUnpriced ? match.retailer_detected : ""),
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <div
                    id={`triage-match-${match.release_id}`}
                    key={match.release_id}
                    className={`space-y-2.5 rounded-[3px] border bg-surface p-3.5 transition ${
                      isHighlighted
                        ? "border-accent ring-2 ring-amber-400/40"
                        : "border-ink/[0.13]"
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
                          className="mt-1 h-4 w-4 accent-[#d6a054]"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-serif text-[15px] text-ink">
                              {match.title}
                            </span>
                            <span
                              className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] ${CONFIDENCE_STYLES[match.confidence]}`}
                            >
                              {match.confidence}
                            </span>
                            {isInSharedBundle && (
                              <span className="rounded-[2px] border border-accent/35 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                                {match.receipt_filename || `Receipt #${match.receipt_id}`}
                              </span>
                            )}
                            {isUnpriced && (
                              <span className="rounded-[2px] border border-accent/45 bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-accent">
                                New Purchase
                              </span>
                            )}
                            {match.already_dated && (
                              <span className="rounded-[2px] border border-[#89b4c4]/40 bg-[#89b4c4]/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#89b4c4]">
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
                                      className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-0.5 font-mono text-[10px] text-muted transition hover:text-ink"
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
                                      className="rounded-[2px] border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[10px] text-accent transition hover:bg-accent/20"
                                    >
                                      Use receipt: {match.purchase_date}
                                    </button>
                                  )}
                                </>
                              )}
                          </div>
                          <div className="text-[11px] text-muted">{subtitleText}</div>
                          {(match.order_number ||
                            match.item_price != null ||
                            match.shipping_cost != null ||
                            match.tax_amount != null ||
                            match.order_total != null ||
                            match.receipt_url) && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5 font-mono text-[10px]">
                              {match.order_number && (
                                <span className="rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                                  Order #{match.order_number}
                                </span>
                              )}
                              {match.item_price != null && (
                                <span className="rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                                  Item {formatOrderAmount(match.item_price, match.currency)}
                                </span>
                              )}
                              {match.shipping_cost != null && (
                                <span className="rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                                  Ship {formatOrderAmount(match.shipping_cost, match.currency)}
                                </span>
                              )}
                              {match.tax_amount != null && (
                                <span className="rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-1.5 py-0.5 text-ink/90">
                                  Tax {formatOrderAmount(match.tax_amount, match.currency)}
                                </span>
                              )}
                              {match.order_total != null && (
                                <span className="rounded-[2px] border border-gain/25 bg-canvas-deep px-1.5 py-0.5 text-gain">
                                  Total {formatOrderAmount(match.order_total, match.currency)}
                                </span>
                              )}
                              {match.receipt_url && (
                                <a
                                  href={match.receipt_url}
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
                          {match.evidence && (
                            <div className="text-[11px] italic text-dim">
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
                          className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={`Edit details for ${match.title}`}
                          disabled={savingKey !== null}
                          onClick={() => openMatchEditor(match)}
                          className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-[10px] font-medium transition disabled:opacity-40 ${
                            isEditing
                              ? "border-accent/55 bg-accent/15 text-accent"
                              : "border-ink/[0.16] text-muted hover:border-accent/50 hover:text-ink"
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
                            className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2 py-1 font-mono text-[10px] font-medium text-muted transition hover:border-gain/50 hover:text-gain disabled:opacity-40"
                          >
                            <Plus className="h-3 w-3" />
                            Add Record
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={
                            !dateVal ||
                            (isUnpriced && parsedPrice === null) ||
                            savingKey !== null
                          }
                          onClick={() => handleApplySingleMatch(match)}
                          className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-accent transition hover:bg-accent/25 disabled:opacity-40"
                        >
                          {isApplying ? "Applying..." : "Apply"}
                        </button>
                        <button
                          type="button"
                          aria-label={`Dismiss match for ${match.title}`}
                          disabled={savingKey !== null}
                          onClick={() => void handleDismissMatch(match.release_id)}
                          className="inline-flex items-center justify-center rounded-[2px] border border-ink/[0.14] p-1 text-dim transition hover:border-loss/50 hover:text-loss disabled:opacity-40"
                        >
                          {isDismissing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <X className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {!isUnpriced && purchaseDiff.hasDiff && (
                      <div className="space-y-2 border-t border-ink/[0.1] pt-2.5 pl-6">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-[10px] font-medium text-accent">
                            <input
                              type="checkbox"
                              aria-label={`Update purchase for ${match.title}`}
                              checked={updatePurchaseChecked}
                              onChange={(e) =>
                                setUpdatePurchaseFlags((prev) => ({
                                  ...prev,
                                  [match.release_id]: e.target.checked,
                                }))
                              }
                              className="h-3.5 w-3.5 accent-[#d6a054]"
                            />
                            Update purchase
                          </label>
                          {purchaseDiff.priceDiff && match.suggested_price_usd != null && (
                            <span className="font-mono text-[10px] text-muted tabular-nums">
                              {match.existing_price_usd != null
                                ? `${formatUsd(match.existing_price_usd)} → ${formatUsd(match.suggested_price_usd)}`
                                : `→ ${formatUsd(match.suggested_price_usd)}`}
                            </span>
                          )}
                          {purchaseDiff.retailerDiff && match.retailer_detected && (
                            <span className="font-mono text-[10px] text-muted">
                              {(match.existing_retailer ?? match.retailer) || "Unset"} →{" "}
                              {match.retailer_detected}
                            </span>
                          )}
                        </div>
                        {updatePurchaseChecked && (
                          <div className="flex flex-wrap items-end gap-2">
                            <label className="block">
                              <span className="block font-mono text-[9px] uppercase tracking-[0.05em] text-accent">
                                Paid (USD)
                              </span>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                aria-label={`Paid (USD) for ${match.title}`}
                                placeholder="0.00"
                                value={priceInputVal}
                                onChange={(e) =>
                                  setMatchPrices((prev) => ({
                                    ...prev,
                                    [match.release_id]: e.target.value,
                                  }))
                                }
                                className="mt-0.5 w-28 rounded-[2px] border border-accent/40 bg-canvas-deep px-2 py-1 font-mono text-xs text-ink tabular-nums placeholder:text-dim focus:border-accent focus:outline-none"
                              />
                            </label>
                            <label className="block min-w-[160px] flex-1 max-w-[260px]">
                              <span className="block font-mono text-[9px] uppercase tracking-[0.05em] text-accent">
                                Retailer
                              </span>
                              <input
                                type="text"
                                aria-label={`Retailer for ${match.title}`}
                                placeholder="e.g. Bandcamp, PlayAsia"
                                value={retailerInputVal}
                                onChange={(e) =>
                                  setMatchRetailers((prev) => ({
                                    ...prev,
                                    [match.release_id]: e.target.value,
                                  }))
                                }
                                className="mt-0.5 w-full rounded-[2px] border border-accent/40 bg-canvas-deep px-2 py-1 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    )}

                    {isUnpriced && (
                      <div className="flex flex-wrap items-end gap-2 border-t border-ink/[0.1] pt-2.5 pl-6">
                        <label className="block">
                          <span className="block font-mono text-[9px] uppercase tracking-[0.05em] text-accent">
                            Paid (USD)
                          </span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            aria-label={`Paid (USD) for ${match.title}`}
                            placeholder="0.00"
                            value={priceInputVal}
                            onChange={(e) =>
                              setMatchPrices((prev) => ({
                                ...prev,
                                [match.release_id]: e.target.value,
                              }))
                            }
                            className="mt-0.5 w-28 rounded-[2px] border border-accent/40 bg-canvas-deep px-2 py-1 font-mono text-xs text-ink tabular-nums placeholder:text-dim focus:border-accent focus:outline-none"
                          />
                        </label>
                        <label className="block min-w-[160px] flex-1 max-w-[260px]">
                          <span className="block font-mono text-[9px] uppercase tracking-[0.05em] text-accent">
                            Retailer
                          </span>
                          <input
                            type="text"
                            aria-label={`Retailer for ${match.title}`}
                            placeholder="e.g. Xianyu, PlayAsia"
                            value={retailerInputVal}
                            onChange={(e) =>
                              setMatchRetailers((prev) => ({
                                ...prev,
                                [match.release_id]: e.target.value,
                              }))
                            }
                            className="mt-0.5 w-full rounded-[2px] border border-accent/40 bg-canvas-deep px-2 py-1 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                          />
                        </label>
                      </div>
                    )}

                    {isEditing && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleSaveMatchDetails(match.release_id);
                        }}
                        className="space-y-2.5 border-t border-ink/[0.1] pt-3"
                      >
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
                          <label className="block">
                            <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">Currency</span>
                            <input
                              type="text"
                              placeholder="USD"
                              value={editCurrency}
                              onChange={(e) => setEditCurrency(e.target.value)}
                              className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">Item Price</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editItemPrice}
                              onChange={(e) => setEditItemPrice(e.target.value)}
                              className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">Shipping</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editShipping}
                              onChange={(e) => setEditShipping(e.target.value)}
                              className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">Tax</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editTax}
                              onChange={(e) => setEditTax(e.target.value)}
                              className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">Order Total</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editOrderTotal}
                              onChange={(e) => setEditOrderTotal(e.target.value)}
                              className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">Order #</span>
                            <input
                              type="text"
                              value={editOrderNumber}
                              onChange={(e) => setEditOrderNumber(e.target.value)}
                              className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9px] uppercase tracking-[0.05em] text-dim">Retailer</span>
                            <input
                              type="text"
                              value={editRetailer}
                              onChange={(e) => setEditRetailer(e.target.value)}
                              className="mt-0.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 text-xs text-ink focus:border-accent focus:outline-none"
                            />
                          </label>
                        </div>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingMatchId(null)}
                            className="rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] text-muted transition hover:text-ink"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={isSavingEdit}
                            className="inline-flex items-center gap-1 rounded-[2px] bg-accent px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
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
            <div className="border-t border-ink/[0.1] pt-3.5">
              <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                Unmatched Orders Visible in Receipts ({scanUnmatched.length})
              </div>
              <ul className="space-y-2">
                {scanUnmatched.map((item, idx) => {
                  const displayAmount = item.order_total ?? item.item_price;
                  const isPromoting = item.id != null && savingKey === `promote-${item.id}`;
                  return (
                    <li
                      key={item.id ?? `${item.label}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-ink/[0.08] bg-surface/60 px-2.5 py-2 text-[11px] text-dim"
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-medium text-ink/90">{item.label}</span>
                        {item.retailer_detected && (
                          <span className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-1.5 py-0.5 font-mono text-[10px] text-muted">
                            {item.retailer_detected}
                          </span>
                        )}
                        {item.purchase_date && (
                          <span className="font-mono text-muted">({item.purchase_date})</span>
                        )}
                        {item.expected_ship_date && (
                          <span className="font-mono text-[10px] text-accent">
                            Est. ship: {item.expected_ship_date}
                          </span>
                        )}
                        {item.order_number && (
                          <span className="font-mono text-[10px] text-muted">
                            Order #{item.order_number}
                          </span>
                        )}
                        {displayAmount != null && (
                          <span className="font-mono text-[10px] text-ink/90 tabular-nums">
                            {formatOrderAmount(displayAmount, item.currency)}
                            {item.suggested_price_usd != null &&
                            (item.currency || "USD").toUpperCase() !== "USD"
                              ? ` (≈ ${formatUsd(item.suggested_price_usd)})`
                              : ""}
                          </span>
                        )}
                        {item.receipt_url && (
                          <a
                            href={item.receipt_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 font-mono text-[10px] text-[#89b4c4] transition hover:border-[#89b4c4]/50"
                          >
                            <FileText className="h-2.5 w-2.5" />
                            View Receipt
                          </a>
                        )}
                        {item.evidence && <span className="italic">“{item.evidence}”</span>}
                      </div>
                      {item.id != null && (
                        <button
                          type="button"
                          disabled={savingKey !== null}
                          onClick={() => void handlePromoteUnmatched(item.id!)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-1 font-mono text-[10px] font-medium text-accent transition hover:bg-accent/20 disabled:opacity-40"
                        >
                          {isPromoting ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Plus className="h-3 w-3" />
                          )}
                          Save as Order
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>
      )}

      {releases.length > 0 && scanScope !== "new_preorders" && (
        <section className="space-y-3 border-t border-ink/[0.12] pt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-baseline gap-2.5">
              <h3 className="font-serif text-lg font-medium text-ink">
                {scanScope === "missing_dates"
                  ? `Missing Dates Scope (${scopeItems.length})`
                  : `Missing Receipts Scope (${scopeItems.length})`}
              </h3>
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim tabular-nums">
                of {totalPriced} priced
                {scanScope === "missing_receipts" && unpricedScopeCount > 0
                  ? ` · ${unpricedScopeCount} unpriced`
                  : ""}
              </span>
            </div>
            <button
              type="button"
              aria-label="Toggle missing scope list"
              onClick={() => setScopeExpanded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-muted transition hover:text-ink"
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
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[10px] uppercase tracking-[0.04em]">
              <button
                type="button"
                onClick={() => {
                  setScopeRetailer("ALL");
                  setScopeExpanded(true);
                }}
                className={`border-b-2 pb-1 transition ${
                  scopeRetailer === "ALL" && scopeExpanded
                    ? "border-accent text-ink"
                    : "border-transparent text-muted hover:text-ink"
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
                  className={`border-b-2 pb-1 transition ${
                    scopeRetailer === ret
                      ? "border-accent text-ink"
                      : "border-transparent text-muted hover:text-ink"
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
                <p className="rounded-[2px] border border-dashed border-gain/35 bg-gain/5 py-4 text-center text-xs text-gain">
                  {scanScope === "missing_dates"
                    ? `All ${totalPriced} priced records have purchase dates.`
                    : noReceiptCount > 0
                      ? `All ${onlineTarget} online purchases have archived receipts (${noReceiptCount} marked no receipt).`
                      : `All ${totalPriced} priced records have archived receipts.`}
                </p>
              ) : (
                <>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-0 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
                      <input
                        type="text"
                        value={scopeQuery}
                        onChange={(e) => setScopeQuery(e.target.value)}
                        placeholder="Filter missing records by title, artist, retailer, or notes..."
                        className="w-full border-b border-ink/[0.18] bg-transparent py-1.5 pl-6 pr-2 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                      />
                    </div>
                    <select
                      aria-label="Filter scope by retailer"
                      value={scopeRetailer}
                      onChange={(e) => setScopeRetailer(e.target.value)}
                      className="rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-3 py-1.5 text-xs text-ink/90 focus:border-accent focus:outline-none"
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
                    <p className="rounded-[2px] border border-dashed border-ink/[0.16] py-4 text-center text-xs text-dim">
                      No missing records match your filter.
                    </p>
                  ) : (
                    <div className="max-h-[420px] divide-y divide-ink/[0.08] overflow-y-auto overscroll-contain pr-1">
                      {filteredScopeItems.map((item) => {
                        const purchase = item.purchase;
                        const hasDate = Boolean((purchase?.purchase_date ?? "").trim());
                        const scopeSubtitle = [
                          item.artists.join(", ") || "Unknown Artist",
                          purchase?.retailer ?? "",
                        ]
                          .filter(Boolean)
                          .join(" · ");
                        return (
                          <div
                            key={item.release_id}
                            data-release-card={item.release_id}
                            className="flex items-center gap-3 py-2.5"
                          >
                            <ReleaseCoverThumb
                              src={item.thumb || item.cover_image}
                              title={item.title}
                              className="h-9 w-9 shrink-0 overflow-hidden rounded-[1.5px] ring-1 ring-ink/10"
                            />
                            <div className="min-w-0 flex-1">
                              <ReleaseCoverTrigger
                                releaseId={item.release_id}
                                ownCardOrigin={false}
                                onSelectRelease={onSelectRelease}
                                onPrepareTransition={onPrepareTransition}
                                className="block max-w-full truncate text-left font-serif text-[14px] text-ink transition hover:text-accent"
                              >
                                {item.title}
                              </ReleaseCoverTrigger>
                              <div className="truncate text-[11px] text-muted">
                                {scopeSubtitle}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2 text-[11px]">
                              {purchase ? (
                                <>
                                  <span className="font-mono text-ink tabular-nums">
                                    {formatUsd(purchase.price_usd)}
                                  </span>
                                  {hasDate ? (
                                    <span className="font-mono text-muted tabular-nums">
                                      {formatDateShort(purchase.purchase_date)}
                                    </span>
                                  ) : (
                                    <span className="rounded-[2px] border border-accent/35 bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase text-accent">
                                      No date
                                    </span>
                                  )}
                                  {scanScope === "missing_receipts" && (
                                    <button
                                      type="button"
                                      aria-label={`Mark ${item.title} as no receipt`}
                                      disabled={savingKey !== null}
                                      onClick={() => void handleMarkNoReceipt(item)}
                                      className="rounded-[2px] border border-ink/[0.16] px-2 py-0.5 font-mono text-[10px] text-muted transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
                                    >
                                      {savingKey === `noreceipt-${item.release_id}`
                                        ? "Saving..."
                                        : "No receipt"}
                                    </button>
                                  )}
                                </>
                              ) : (
                                <span className="rounded-[2px] border border-accent/45 bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase text-accent">
                                  No Cost
                                </span>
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
