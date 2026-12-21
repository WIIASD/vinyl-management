import { Check, FileText, Loader2, Sparkles, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { api } from "../lib/api";
import { formatUsd } from "../lib/format";
import type {
  ReleaseSummary,
  ScreenshotDateMatch,
  TriageConfidence,
  TriageQueueStateResponse,
  TriageScope,
} from "../types";

interface ReceiptScannerPanelProps {
  releases: ReleaseSummary[];
  queueState: TriageQueueStateResponse | null;
  onQueueStateChange: (next: TriageQueueStateResponse) => void;
  onRefreshQueue: () => Promise<void>;
  onRefreshCollection: () => void;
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
}: ReceiptScannerPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevConfidenceRef = useRef<Map<number, TriageConfidence>>(new Map());
  const mountedRef = useRef(true);

  const [scanScope, setScanScope] = useState<TriageScope>("missing_receipts");
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [matchDates, setMatchDates] = useState<Record<number, string>>({});
  const [selectedMatches, setSelectedMatches] = useState<Record<number, boolean>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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

  const llmConfigured = Boolean(queueState?.llm_configured);
  const llmModel = typeof queueState?.llm_model === "string" ? queueState.llm_model : "";
  const coverage = queueState?.coverage;
  const coveragePct =
    coverage && coverage.total_priced > 0
      ? Math.round((coverage.with_receipt / coverage.total_priced) * 100)
      : 0;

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
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to clear triage queue");
    } finally {
      setSavingKey(null);
    }
  };

  const handleDismissMatch = async (releaseId: number) => {
    setSavingKey(`dismiss-${releaseId}`);
    setScanError(null);
    try {
      await api.dismissTriageMatch(releaseId);
      await onRefreshQueue();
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
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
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
        onQueueStateChange(next);
      } else {
        await onRefreshQueue();
      }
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
              <span className="rounded-full bg-[#1a2030] px-2.5 py-0.5 font-mono text-[11px] text-slate-300 tabular-nums">
                {coverage.with_receipt}/{coverage.total_priced} receipts
              </span>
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
                return (
                  <div
                    key={match.release_id}
                    className="flex flex-col gap-2.5 rounded-xl border border-[#263044] bg-[#0f131b] p-3 lg:flex-row lg:items-center"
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
                          <div className="text-[11px] italic text-slate-500">“{match.evidence}”</div>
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
    </div>
  );
}
