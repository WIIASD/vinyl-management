import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Loader2,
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

interface MissingDatesTriageProps {
  releases: ReleaseSummary[];
  onRefresh: () => void;
  onSelectRelease: (releaseId: number) => void;
  focusToken?: number;
}

const GENERIC_RETAILER_RE = /\b(offline|second\s*hand|discount|retail|pax)\b/i;
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_BATCH_FILES = 20;
const MAX_REQUEST_IMAGES = 3;
const MAX_REQUEST_B64_CHARS = 8_000_000;
const POLL_INTERVAL_MS = 1500;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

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

function isValidDateParts(year: number, month: number, day: number): boolean {
  if (year < 1990 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  return true;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatScanCost(costUsd: number | null): string | null {
  if (costUsd === null || !Number.isFinite(costUsd)) return null;
  if (costUsd === 0) return "$0.00";
  if (costUsd < 0.01) return `$${costUsd.toFixed(5)}`;
  return `$${costUsd.toFixed(4)}`;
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

function isValidQueueResponse(data: unknown): data is TriageQueueStateResponse {
  if (!data || typeof data !== "object") return false;
  const obj = data as Partial<TriageQueueStateResponse>;
  return Array.isArray(obj.items) && Array.isArray(obj.matches) && Boolean(obj.counts);
}

export function extractDateHint(
  purchaseNotes: string | null | undefined,
  discogsNotes: string | null | undefined,
): string | null {
  const text = `${purchaseNotes ?? ""} ${discogsNotes ?? ""}`.trim();
  if (!text) return null;

  const isoMatch = text.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (isValidDateParts(year, month, day)) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
  }

  const usMatch = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (usMatch) {
    const month = Number(usMatch[1]);
    const day = Number(usMatch[2]);
    const year = Number(usMatch[3]);
    if (isValidDateParts(year, month, day)) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
  }

  return null;
}

export function extractOrderToken(
  purchaseNotes: string | null | undefined,
  discogsNotes: string | null | undefined,
): string | null {
  const text = `${purchaseNotes ?? ""} ${discogsNotes ?? ""}`.trim();
  if (!text) return null;

  const orderMatch = text.match(/\border\s*(?:no\.?|number|#)?\s*#?\s*([A-Za-z0-9#-]{5,})\b/i);
  if (orderMatch) {
    return orderMatch[1].replace(/^#/, "");
  }

  const prefixedMatch = text.match(/\b(LRUS\d{4,}|MANA#?\d{3,}|SP\d{4,})\b/i);
  if (prefixedMatch) {
    return prefixedMatch[1];
  }

  return null;
}

export function buildGmailSearchUrl(item: ReleaseSummary): string {
  const retailer = (item.purchase?.retailer ?? "").trim();
  const orderToken = extractOrderToken(item.purchase?.notes, item.notes_text);
  const cleanWords = item.title
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4)
    .join(" ");

  let query: string;
  if (orderToken) {
    const isNumericOnly = /^\d+$/.test(orderToken);
    if (isNumericOnly && retailer && !GENERIC_RETAILER_RE.test(retailer)) {
      query = `${retailer} ${orderToken}`;
    } else {
      query = orderToken;
    }
  } else if (retailer && !GENERIC_RETAILER_RE.test(retailer)) {
    query = `${retailer} ${cleanWords}`.trim();
  } else {
    query = cleanWords || retailer || item.title;
  }

  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(query)}`;
}

export function buildRetailerOrdersUrl(
  retailer: string,
  title: string,
): { label: string; url: string } | null {
  const low = retailer.toLowerCase();
  if (low.includes("amazon")) {
    const clean = title
      .replace(/[^\p{L}\p{N}\s]+/gu, " ")
      .trim()
      .split(/\s+/)
      .slice(0, 4)
      .join(" ");
    return {
      label: "Amazon Orders",
      url: `https://www.amazon.com/your-orders/search/ref=ppx_yo2ov_dt_b_search?search=${encodeURIComponent(clean || title)}`,
    };
  }
  if (low.includes("discogs")) {
    return {
      label: "Discogs Orders",
      url: "https://www.discogs.com/sell/purchases",
    };
  }
  return null;
}

export function MissingDatesTriage({
  releases,
  onRefresh,
  onSelectRelease,
  focusToken = 0,
}: MissingDatesTriageProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevConfidenceRef = useRef<Map<number, TriageConfidence>>(new Map());
  const mountedRef = useRef(true);

  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState("");
  const [retailerFilter, setRetailerFilter] = useState("ALL");
  const [groupByRetailer, setGroupByRetailer] = useState(true);
  const [draftDates, setDraftDates] = useState<Record<number, string>>({});
  const [groupDates, setGroupDates] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Persistent screenshot AI triage queue state
  const [scanScope, setScanScope] = useState<TriageScope>("missing_receipts");
  const [llmConfigured, setLlmConfigured] = useState(false);
  const [llmModel, setLlmModel] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [queueState, setQueueState] = useState<TriageQueueStateResponse | null>(null);
  const [matchDates, setMatchDates] = useState<Record<number, string>>({});
  const [selectedMatches, setSelectedMatches] = useState<Record<number, boolean>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyQueueState = useCallback((next: TriageQueueStateResponse) => {
    if (!mountedRef.current) return;
    setQueueState(next);
    setLlmConfigured(Boolean(next.llm_configured));
    setLlmModel(typeof next.llm_model === "string" ? next.llm_model : "");

    const prevConf = prevConfidenceRef.current;
    const nextConf = new Map<number, TriageConfidence>();
    const nextDatesPatch: Record<number, string> = {};
    const nextSelectedPatch: Record<number, boolean> = {};
    const removedIds: number[] = [];

    for (const match of next.matches) {
      nextConf.set(match.release_id, match.confidence);
      const oldConf = prevConf.get(match.release_id);
      if (!oldConf || CONFIDENCE_RANK[match.confidence] > CONFIDENCE_RANK[oldConf]) {
        nextDatesPatch[match.release_id] =
          match.already_dated && match.existing_purchase_date
            ? match.existing_purchase_date
            : match.purchase_date;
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
  }, []);

  const refreshQueue = useCallback(async () => {
    try {
      const res = await api.getTriageQueue();
      if (!isValidQueueResponse(res)) return;
      applyQueueState(res);
    } catch {
      // Silently ignore initial/poll failures so manual triage continues to work
    }
  }, [applyQueueState]);

  useEffect(() => {
    void refreshQueue();
  }, [refreshQueue]);

  useEffect(() => {
    if (!queueState?.running) return;
    const timer = window.setInterval(() => {
      void refreshQueue();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [queueState?.running, refreshQueue]);

  useEffect(() => {
    if (focusToken > 0) {
      setExpanded(true);
      sectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  }, [focusToken]);

  const pricedReleases = useMemo(
    () => releases.filter((r) => r.purchase !== null),
    [releases],
  );

  const pricedById = useMemo(() => {
    const map = new Map<number, ReleaseSummary>();
    for (const item of pricedReleases) {
      map.set(item.release_id, item);
    }
    return map;
  }, [pricedReleases]);

  const missingItems = useMemo(
    () => pricedReleases.filter((r) => !(r.purchase?.purchase_date ?? "").trim()),
    [pricedReleases],
  );

  const totalPriced = pricedReleases.length;
  const datedCount = totalPriced - missingItems.length;
  const datedPct = totalPriced > 0 ? Math.round((datedCount / totalPriced) * 100) : 100;

  const missingRetailers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of missingItems) {
      const ret = item.purchase?.retailer || "Unknown";
      counts.set(ret, (counts.get(ret) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [missingItems]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return missingItems.filter((item) => {
      const ret = item.purchase?.retailer || "Unknown";
      if (retailerFilter !== "ALL" && ret !== retailerFilter) return false;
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
    });
  }, [missingItems, query, retailerFilter]);

  const grouped = useMemo(() => {
    const map = new Map<string, ReleaseSummary[]>();
    for (const item of filtered) {
      const ret = item.purchase?.retailer || "Unknown";
      const list = map.get(ret) ?? [];
      list.push(item);
      map.set(ret, list);
    }
    return Array.from(map.entries())
      .map(([retailer, items]) => ({
        retailer,
        items: [...items].sort((a, b) =>
          (b.date_added ?? "").localeCompare(a.date_added ?? ""),
        ),
      }))
      .sort(
        (a, b) => b.items.length - a.items.length || a.retailer.localeCompare(b.retailer),
      );
  }, [filtered]);

  const flatSorted = useMemo(
    () =>
      [...filtered].sort((a, b) => (b.date_added ?? "").localeCompare(a.date_added ?? "")),
    [filtered],
  );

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
              applyQueueState(nextState);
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
    [llmConfigured, uploading, applyQueueState, scanScope],
  );

  useEffect(() => {
    if (!expanded || !llmConfigured || totalPriced === 0) return;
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
  }, [expanded, llmConfigured, totalPriced, handleScanFiles]);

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
        applyQueueState(next);
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to clear triage queue");
    } finally {
      setSavingKey(null);
    }
  };

  const saveDateForItem = async (item: ReleaseSummary, dateValue: string) => {
    const p = item.purchase;
    const trimmed = dateValue.trim();
    if (!p || !trimmed) return;
    await api.upsertPurchase(item.release_id, {
      price_usd: p.price_usd,
      retailer: p.retailer,
      purchase_date: trimmed,
      currency: p.currency,
      original_amount: p.original_amount,
      notes: p.notes,
    });
  };

  const handleSaveOne = async (item: ReleaseSummary, dateValue: string) => {
    if (!dateValue.trim()) return;
    setSavingKey(`item-${item.release_id}`);
    setError(null);
    try {
      await saveDateForItem(item, dateValue);
      setDraftDates((prev) => {
        const next = { ...prev };
        delete next[item.release_id];
        return next;
      });
      onRefresh();
      void refreshQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save purchase date");
    } finally {
      setSavingKey(null);
    }
  };

  const handleApplyGroup = async (retailer: string, items: ReleaseSummary[]) => {
    const dateValue = (groupDates[retailer] ?? "").trim();
    if (!dateValue) return;
    setSavingKey(`group-${retailer}`);
    setError(null);
    try {
      await Promise.all(items.map((item) => saveDateForItem(item, dateValue)));
      setGroupDates((prev) => {
        const next = { ...prev };
        delete next[retailer];
        return next;
      });
      onRefresh();
      void refreshQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply batch purchase date");
    } finally {
      setSavingKey(null);
    }
  };

  const handleDismissMatch = async (releaseId: number) => {
    setSavingKey(`dismiss-${releaseId}`);
    setScanError(null);
    try {
      await api.dismissTriageMatch(releaseId);
      await refreshQueue();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to dismiss match");
    } finally {
      setSavingKey(null);
    }
  };

  const handleApplySingleMatch = async (match: ScreenshotDateMatch) => {
    const defaultDate =
      match.already_dated && match.existing_purchase_date
        ? match.existing_purchase_date
        : match.purchase_date;
    const dateValue = (matchDates[match.release_id] ?? defaultDate).trim();
    if (!pricedById.has(match.release_id) || !dateValue) return;
    setSavingKey(`scan-${match.release_id}`);
    setScanError(null);
    try {
      const next = await api.applyTriageMatches([
        { release_id: match.release_id, purchase_date: dateValue },
      ]);
      if (isValidQueueResponse(next)) {
        applyQueueState(next);
      } else {
        await refreshQueue();
      }
      onRefresh();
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
  const coverage = queueState?.coverage;
  const isQueueRunning = Boolean(queueState?.running);
  const hasQueueContent = Boolean(
    queueItems.length > 0 || scanMatches.length > 0 || scanUnmatched.length > 0,
  );

  const selectedMatchList = useMemo(() => {
    return scanMatches.filter((m) => {
      if (!selectedMatches[m.release_id]) return false;
      const defaultDate =
        m.already_dated && m.existing_purchase_date
          ? m.existing_purchase_date
          : m.purchase_date;
      const dateValue = (matchDates[m.release_id] ?? defaultDate).trim();
      return Boolean(dateValue && pricedById.has(m.release_id));
    });
  }, [scanMatches, selectedMatches, matchDates, pricedById]);

  const handleApplySelectedMatches = async () => {
    if (selectedMatchList.length === 0) return;
    setSavingKey("scan-batch");
    setScanError(null);
    try {
      const payload = selectedMatchList.map((match) => {
        const defaultDate =
          match.already_dated && match.existing_purchase_date
            ? match.existing_purchase_date
            : match.purchase_date;
        return {
          release_id: match.release_id,
          purchase_date: (matchDates[match.release_id] ?? defaultDate).trim(),
        };
      });
      const next = await api.applyTriageMatches(payload);
      if (isValidQueueResponse(next)) {
        applyQueueState(next);
      } else {
        await refreshQueue();
      }
      onRefresh();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to apply selected dates");
    } finally {
      setSavingKey(null);
    }
  };

  const formattedScanCost = queueState ? formatScanCost(queueState.usage.cost_usd) : null;

  const renderRow = (item: ReleaseSummary) => {
    const purchase = item.purchase;
    if (!purchase) return null;
    const noteHint = extractDateHint(purchase.notes, item.notes_text);
    const inputVal = draftDates[item.release_id] ?? noteHint ?? "";
    const discogsDate = item.date_added ? item.date_added.slice(0, 10) : null;
    const gmailUrl = buildGmailSearchUrl(item);
    const retailerOrders = buildRetailerOrdersUrl(purchase.retailer, item.title);
    const notesPreview = (purchase.notes || item.notes_text || "").trim();
    const isSaving = savingKey === `item-${item.release_id}`;

    return (
      <div
        key={item.release_id}
        className="flex flex-col gap-3 rounded-xl border border-[#263044] bg-[#0f131b] p-3 lg:flex-row lg:items-center"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <CoverArt
            src={item.thumb || item.cover_image}
            title={item.title}
            className="h-12 w-12 shrink-0 rounded-lg ring-1 ring-white/10"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <button
              type="button"
              onClick={() => onSelectRelease(item.release_id)}
              className="block max-w-full truncate text-left text-sm font-semibold text-white hover:text-amber-300"
            >
              {item.title}
            </button>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
              <span className="truncate">{item.artists.join(", ") || "Unknown Artist"}</span>
              <span>·</span>
              <span className="font-mono text-slate-200 tabular-nums">
                {formatUsd(purchase.price_usd)}
              </span>
              <span>·</span>
              <span>{purchase.retailer}</span>
              <span>·</span>
              <span>Added {formatDateShort(item.date_added)}</span>
            </div>
            {notesPreview && (
              <div className="line-clamp-1 text-[11px] text-slate-500" title={notesPreview}>
                {notesPreview}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {noteHint && (
                <button
                  type="button"
                  disabled={savingKey !== null}
                  onClick={() => handleSaveOne(item, noteHint)}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                >
                  <Check className="h-3 w-3" />
                  Note date: {noteHint}
                </button>
              )}
              <a
                href={gmailUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-[#2a3347] bg-[#131720] px-2 py-0.5 text-[11px] text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
              >
                Gmail <ExternalLink className="h-2.5 w-2.5" />
              </a>
              {retailerOrders && (
                <a
                  href={retailerOrders.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-[#2a3347] bg-[#131720] px-2 py-0.5 text-[11px] text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
                >
                  {retailerOrders.label} <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
            </div>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSaveOne(item, inputVal);
          }}
          className="flex shrink-0 flex-wrap items-center gap-2 lg:justify-end"
        >
          <input
            type="date"
            aria-label={`Purchase date for ${item.title}`}
            value={inputVal}
            onChange={(e) =>
              setDraftDates((prev) => ({ ...prev, [item.release_id]: e.target.value }))
            }
            className="rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!inputVal || savingKey !== null}
            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
          >
            <Check className="h-3.5 w-3.5" />
            {isSaving ? "Saving..." : "Save"}
          </button>
          {discogsDate && (
            <button
              type="button"
              disabled={savingKey !== null}
              onClick={() => handleSaveOne(item, discogsDate)}
              className="rounded-lg border border-[#2a3347] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:border-amber-500/40 hover:text-amber-300 disabled:opacity-40"
            >
              Use Discogs Date
            </button>
          )}
        </form>
      </div>
    );
  };

  return (
    <section
      ref={sectionRef}
      className="scroll-mt-20 rounded-2xl border border-[#222938] bg-[#131720] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <CalendarClock className="h-4 w-4 text-amber-400" />
          <h2 className="text-base font-semibold text-white">
            Missing Purchase Dates ({missingItems.length})
          </h2>
          <span className="rounded-full bg-[#1a2030] px-2.5 py-0.5 font-mono text-[11px] text-slate-300 tabular-nums">
            {datedCount} / {totalPriced} dated ({datedPct}%)
          </span>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 rounded-lg border border-[#2a3347] px-2.5 py-1 text-xs text-slate-300 hover:text-white"
        >
          {expanded ? (
            <>
              Hide <ChevronUp className="h-3.5 w-3.5" />
            </>
          ) : (
            <>
              Show <ChevronDown className="h-3.5 w-3.5" />
            </>
          )}
        </button>
      </div>

      {totalPriced > 0 && (
        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#0f131b]">
          <div
            className={`h-full transition-all duration-300 ${
              missingItems.length === 0 ? "bg-emerald-500" : "bg-amber-500"
            }`}
            style={{ width: `${datedPct}%` }}
          />
        </div>
      )}

      {error && (
        <div className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {expanded && (
        <div className="mt-4 space-y-4">
          {totalPriced > 0 && (
              <div className="rounded-xl border border-[#263044] bg-[#0f131b] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Sparkles className="h-4 w-4 text-amber-400" />
                    <h3 className="text-xs font-semibold text-white">
                      Scan Buying-History Screenshots / PDFs (AI)
                    </h3>
                    {llmConfigured ? (
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                        {llmModel || "Vision LLM"}
                      </span>
                    ) : (
                      <span className="rounded-full border border-[#2a3347] bg-[#131720] px-2 py-0.5 text-[10px] text-slate-400">
                        AI not configured
                      </span>
                    )}
                    {coverage && (
                      <span className="rounded-full bg-[#1a2030] px-2 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                        {coverage.with_receipt}/{coverage.total_priced} receipts
                      </span>
                    )}
                  </div>
                  {llmConfigured && (
                    <div className="flex flex-wrap items-center gap-2">
                      <div
                        className="flex rounded-lg border border-[#2a3347] bg-[#131720] p-0.5 text-[11px]"
                        role="group"
                        aria-label="Receipt scan scope"
                      >
                        <button
                          type="button"
                          onClick={() => setScanScope("missing_receipts")}
                          className={`rounded-md px-2 py-1 font-medium ${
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
                          className={`rounded-md px-2 py-1 font-medium ${
                            scanScope === "missing_dates"
                              ? "bg-amber-500 text-slate-950"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          Missing Dates Only ({coverage?.missing_date ?? missingItems.length})
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {!llmConfigured ? (
                  <p className="text-[11px] text-slate-500">
                    Set <code className="text-slate-300">LLM_ENV_FILE</code> or{" "}
                    <code className="text-slate-300">OPENROUTER_API_KEY</code> on the server to
                    extract order dates from buying-history screenshots.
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
                      className={`flex flex-col gap-3 rounded-xl border border-dashed px-4 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                        isDragging
                          ? "border-amber-400 bg-amber-500/10"
                          : "border-[#2a3347] bg-[#131720]"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#2a3347] bg-[#0f131b] text-slate-400">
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
                                  : "Drop order-history screenshots or PDF receipts here"}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            PDFs scan 1 per call; screenshots batch 3 per call. Matched receipts &
                            order details are archived with each record.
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
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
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
                            className={`inline-flex max-w-[180px] items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${ITEM_STATUS_STYLES[item.status] || ITEM_STATUS_STYLES.queued}`}
                          >
                            {item.status === "scanning" && (
                              <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                            )}
                            <span className="truncate">{item.filename}</span>
                            <span className="shrink-0 uppercase opacity-80">{item.status}</span>
                          </span>
                        ))}
                        {queueItems.length > 10 && (
                          <span className="rounded-full border border-[#2a3347] bg-[#131720] px-2 py-0.5 font-mono text-[10px] text-slate-400">
                            +{queueItems.length - 10} more
                          </span>
                        )}
                      </div>
                    )}

                    {scanError && (
                      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                        {scanError}
                      </div>
                    )}

                    {hasQueueContent && (
                      <div className="space-y-2.5 rounded-xl border border-[#2a3347] bg-[#131720] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-white">
                              Extracted Matches ({scanMatches.length})
                            </span>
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
                              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                            >
                              <Check className="h-3.5 w-3.5" />
                              {savingKey === "scan-batch"
                                ? "Applying..."
                                : `Apply Selected (${selectedMatchList.length})`}
                            </button>
                          )}
                        </div>

                        {scanMatches.length === 0 ? (
                          <p className="rounded-lg border border-dashed border-[#2a3347] py-3 text-center text-xs text-slate-400">
                            {isQueueRunning
                              ? "Scanning screenshots for matching purchases..."
                              : "No matching missing-date purchases detected."}
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {scanMatches.map((match) => {
                              const dateVal = matchDates[match.release_id] ?? match.purchase_date;
                              const isChecked = Boolean(selectedMatches[match.release_id]);
                              const isApplying = savingKey === `scan-${match.release_id}`;
                              const isDismissing = savingKey === `dismiss-${match.release_id}`;
                              return (
                                <div
                                  key={match.release_id}
                                  className="flex flex-col gap-2 rounded-lg border border-[#263044] bg-[#0f131b] p-2.5 lg:flex-row lg:items-center"
                                >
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
                                        {match.already_dated && (
                                          <span className="rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                                            Receipt backfill
                                          </span>
                                        )}
                                        {match.already_dated &&
                                          match.existing_purchase_date &&
                                          match.purchase_date !== match.existing_purchase_date && (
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
                                              Receipt date: {match.purchase_date}
                                            </button>
                                          )}
                                      </div>
                                      <div className="text-[11px] text-slate-400">
                                        {match.artists.join(", ") || "Unknown Artist"} ·{" "}
                                        {match.retailer}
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

                                  <div className="flex shrink-0 items-center gap-2 pl-6 lg:pl-0">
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
                              );
                            })}
                          </div>
                        )}

                        {scanUnmatched.length > 0 && (
                          <div className="border-t border-[#222938] pt-2">
                            <div className="mb-1 text-[11px] font-medium text-slate-500">
                              Unmatched Orders Visible in Screenshot ({scanUnmatched.length})
                            </div>
                            <ul className="space-y-1">
                              {scanUnmatched.map((item, idx) => (
                                <li
                                  key={`${item.label}-${idx}`}
                                  className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500"
                                >
                                  <span className="text-slate-400">{item.label}</span>
                                  {item.purchase_date && (
                                    <span className="font-mono text-slate-400">
                                      ({item.purchase_date})
                                    </span>
                                  )}
                                  {item.evidence && <span className="italic">“{item.evidence}”</span>}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
          )}

          {missingItems.length === 0 ? (
            <p className="rounded-xl border border-dashed border-emerald-500/35 bg-emerald-500/5 py-5 text-center text-xs text-emerald-400">
              All {totalPriced} purchases have a purchase date recorded.
            </p>
          ) : (
            <>
              <div className="flex flex-col gap-2 md:flex-row md:items-center">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter missing dates by title, artist, retailer, or notes..."
                    className="w-full rounded-xl border border-[#2a3347] bg-[#0f131b] py-2 pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                  />
                </div>
                <select
                  aria-label="Filter missing dates by retailer"
                  value={retailerFilter}
                  onChange={(e) => setRetailerFilter(e.target.value)}
                  className="rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-slate-300 focus:border-amber-500 focus:outline-none"
                >
                  <option value="ALL">All Retailers ({missingItems.length})</option>
                  {missingRetailers.map(([ret, count]) => (
                    <option key={ret} value={ret}>
                      {ret} ({count})
                    </option>
                  ))}
                </select>
                <div className="flex rounded-xl border border-[#2a3347] bg-[#0f131b] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setGroupByRetailer(true)}
                    className={`rounded-lg px-2.5 py-1.5 font-medium ${
                      groupByRetailer
                        ? "bg-amber-500 text-slate-950"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    Group by Retailer
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupByRetailer(false)}
                    className={`rounded-lg px-2.5 py-1.5 font-medium ${
                      !groupByRetailer
                        ? "bg-amber-500 text-slate-950"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    Flat List
                  </button>
                </div>
              </div>

              {filtered.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[#2a3347] py-6 text-center text-xs text-slate-400">
                  No missing-date purchases match your filter.
                </p>
              ) : groupByRetailer ? (
                <div className="space-y-4">
                  {grouped.map((group) => {
                    const batchVal = groupDates[group.retailer] ?? "";
                    const isBatchSaving = savingKey === `group-${group.retailer}`;
                    return (
                      <div key={group.retailer} className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#222938] bg-[#171c28] px-3 py-2">
                          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                            <span>{group.retailer}</span>
                            <span className="rounded-full bg-[#0f131b] px-2 py-0.5 font-mono text-[10px] text-amber-300 tabular-nums">
                              {group.items.length}
                            </span>
                          </div>
                          {group.items.length >= 2 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="date"
                                aria-label={`Batch purchase date for ${group.retailer}`}
                                value={batchVal}
                                onChange={(e) =>
                                  setGroupDates((prev) => ({
                                    ...prev,
                                    [group.retailer]: e.target.value,
                                  }))
                                }
                                className="rounded-md border border-[#2a3347] bg-[#0f131b] px-2 py-1 font-mono text-[11px] text-white focus:border-amber-500 focus:outline-none"
                              />
                              <button
                                type="button"
                                disabled={!batchVal || savingKey !== null}
                                onClick={() => handleApplyGroup(group.retailer, group.items)}
                                className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
                              >
                                {isBatchSaving
                                  ? "Applying..."
                                  : `Apply to all ${group.items.length}`}
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="space-y-2">{group.items.map(renderRow)}</div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-2">{flatSorted.map(renderRow)}</div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
