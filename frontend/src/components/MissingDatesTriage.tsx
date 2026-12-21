import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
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
  ScreenshotTriageResponse,
  TriageConfidence,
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
const MAX_BATCH_FILES = 20;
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

interface ScreenshotPreviewItem {
  id: string;
  name: string;
  url: string;
  status: "queued" | "scanning" | "done" | "error";
}

function sumOptionalNumber(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}

export function mergeTriageResults(
  prev: ScreenshotTriageResponse | null,
  incoming: ScreenshotTriageResponse,
): ScreenshotTriageResponse {
  if (!prev) {
    return {
      ...incoming,
      matches: [...incoming.matches].sort(
        (a, b) =>
          CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
          a.title.localeCompare(b.title),
      ),
      unmatched: incoming.unmatched.slice(0, 30),
    };
  }

  const matchesById = new Map<number, ScreenshotDateMatch>();
  for (const m of prev.matches) {
    matchesById.set(m.release_id, m);
  }
  for (const m of incoming.matches) {
    const existing = matchesById.get(m.release_id);
    if (!existing || CONFIDENCE_RANK[m.confidence] > CONFIDENCE_RANK[existing.confidence]) {
      matchesById.set(m.release_id, m);
    }
  }

  const unmatchedKeys = new Set<string>();
  const unmatched = [];
  for (const item of [...prev.unmatched, ...incoming.unmatched]) {
    const key = `${item.label.toLowerCase()}|${item.purchase_date ?? ""}`;
    if (unmatchedKeys.has(key)) continue;
    unmatchedKeys.add(key);
    unmatched.push(item);
    if (unmatched.length >= 30) break;
  }

  return {
    matches: Array.from(matchesById.values()).sort(
      (a, b) =>
        CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
        a.title.localeCompare(b.title),
    ),
    unmatched,
    usage: {
      model: incoming.usage.model || prev.usage.model,
      prompt_tokens: sumOptionalNumber(prev.usage.prompt_tokens, incoming.usage.prompt_tokens),
      completion_tokens: sumOptionalNumber(
        prev.usage.completion_tokens,
        incoming.usage.completion_tokens,
      ),
      total_tokens: sumOptionalNumber(prev.usage.total_tokens, incoming.usage.total_tokens),
      cost_usd: sumOptionalNumber(prev.usage.cost_usd, incoming.usage.cost_usd),
    },
    candidates_considered: Math.max(prev.candidates_considered, incoming.candidates_considered),
  };
}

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
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState("");
  const [retailerFilter, setRetailerFilter] = useState("ALL");
  const [groupByRetailer, setGroupByRetailer] = useState(true);
  const [draftDates, setDraftDates] = useState<Record<number, string>>({});
  const [groupDates, setGroupDates] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Screenshot AI triage state
  const scanResultRef = useRef<ScreenshotTriageResponse | null>(null);
  const [llmConfigured, setLlmConfigured] = useState(false);
  const [llmModel, setLlmModel] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{
    current: number;
    total: number;
    filename: string;
  } | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [previews, setPreviews] = useState<ScreenshotPreviewItem[]>([]);
  const [scanResult, setScanResult] = useState<ScreenshotTriageResponse | null>(null);
  const [matchDates, setMatchDates] = useState<Record<number, string>>({});
  const [selectedMatches, setSelectedMatches] = useState<Record<number, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    api
      .getTriageStatus()
      .then((res) => {
        if (cancelled) return;
        setLlmConfigured(Boolean(res?.llm_configured));
        setLlmModel(typeof res?.llm_model === "string" ? res.llm_model : "");
      })
      .catch(() => {
        if (cancelled) return;
        setLlmConfigured(false);
        setLlmModel("");
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  const missingItems = useMemo(
    () => pricedReleases.filter((r) => !(r.purchase?.purchase_date ?? "").trim()),
    [pricedReleases],
  );

  const missingById = useMemo(() => {
    const map = new Map<number, ReleaseSummary>();
    for (const item of missingItems) {
      map.set(item.release_id, item);
    }
    return map;
  }, [missingItems]);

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
      if (!llmConfigured || scanning || fileList.length === 0) return;
      const errors: string[] = [];
      let queue = fileList;
      if (queue.length > MAX_BATCH_FILES) {
        errors.push(`Only the first ${MAX_BATCH_FILES} screenshots were queued.`);
        queue = queue.slice(0, MAX_BATCH_FILES);
      }

      const validFiles: File[] = [];
      for (const file of queue) {
        const label = file.name || "screenshot";
        if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
          errors.push(`${label}: unsupported format (use PNG, JPEG, or WebP).`);
          continue;
        }
        if (file.size > MAX_SCREENSHOT_BYTES) {
          errors.push(`${label}: exceeds the 10 MB limit.`);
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
      setScanning(true);
      try {
        const batchEntries: ScreenshotPreviewItem[] = [];
        for (let i = 0; i < validFiles.length; i += 1) {
          const file = validFiles[i];
          const label = file.name || `screenshot-${i + 1}`;
          try {
            const url = await readFileAsDataUrl(file);
            batchEntries.push({
              id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
              name: label,
              url,
              status: "queued",
            });
          } catch (err) {
            errors.push(`${label}: ${err instanceof Error ? err.message : "Could not read file"}`);
          }
        }

        if (batchEntries.length === 0) {
          setScanError(errors.join(" "));
          return;
        }

        setPreviews((prev) => [...prev, ...batchEntries]);
        let runningResult = scanResultRef.current;

        for (let i = 0; i < batchEntries.length; i += 1) {
          const entry = batchEntries[i];
          setScanProgress({
            current: i + 1,
            total: batchEntries.length,
            filename: entry.name,
          });
          setPreviews((prev) =>
            prev.map((p) => (p.id === entry.id ? { ...p, status: "scanning" } : p)),
          );
          try {
            const incoming = await api.triageScreenshot(entry.url);
            const prevById = new Map((runningResult?.matches ?? []).map((m) => [m.release_id, m]));
            const merged = mergeTriageResults(runningResult, incoming);
            runningResult = merged;
            scanResultRef.current = merged;
            setScanResult(merged);

            const updatesDates: Record<number, string> = {};
            const updatesSelected: Record<number, boolean> = {};
            for (const m of merged.matches) {
              const prevMatch = prevById.get(m.release_id);
              if (
                !prevMatch ||
                CONFIDENCE_RANK[m.confidence] > CONFIDENCE_RANK[prevMatch.confidence]
              ) {
                updatesDates[m.release_id] = m.purchase_date;
                updatesSelected[m.release_id] =
                  m.confidence === "high" || m.confidence === "medium";
              }
            }
            if (Object.keys(updatesDates).length > 0) {
              setMatchDates((prev) => ({ ...prev, ...updatesDates }));
              setSelectedMatches((prev) => ({ ...prev, ...updatesSelected }));
            }

            setPreviews((prev) =>
              prev.map((p) => (p.id === entry.id ? { ...p, status: "done" } : p)),
            );
          } catch (err) {
            setPreviews((prev) =>
              prev.map((p) => (p.id === entry.id ? { ...p, status: "error" } : p)),
            );
            errors.push(
              `${entry.name}: ${err instanceof Error ? err.message : "Failed to scan screenshot"}`,
            );
          }
        }

        if (errors.length > 0) {
          setScanError(errors.join(" "));
        }
      } finally {
        setScanning(false);
        setScanProgress(null);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    },
    [llmConfigured, scanning],
  );

  useEffect(() => {
    if (!expanded || !llmConfigured || missingItems.length === 0) return;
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
  }, [expanded, llmConfigured, missingItems.length, handleScanFiles]);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      void handleScanFiles(files);
    }
  };

  const clearScan = () => {
    scanResultRef.current = null;
    setScanResult(null);
    setPreviews([]);
    setScanProgress(null);
    setScanError(null);
    setMatchDates({});
    setSelectedMatches({});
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply batch purchase date");
    } finally {
      setSavingKey(null);
    }
  };

  const removeAppliedFromScan = (appliedIds: Set<number>) => {
    const prev = scanResultRef.current;
    const next = prev
      ? {
          ...prev,
          matches: prev.matches.filter((m) => !appliedIds.has(m.release_id)),
        }
      : null;
    scanResultRef.current = next;
    setScanResult(next);
    setMatchDates((prevDates) => {
      const nextDates = { ...prevDates };
      appliedIds.forEach((id) => delete nextDates[id]);
      return nextDates;
    });
    setSelectedMatches((prevSelected) => {
      const nextSelected = { ...prevSelected };
      appliedIds.forEach((id) => delete nextSelected[id]);
      return nextSelected;
    });
  };

  const handleApplySingleMatch = async (match: ScreenshotDateMatch) => {
    const release = missingById.get(match.release_id);
    const dateValue = (matchDates[match.release_id] ?? match.purchase_date).trim();
    if (!release || !dateValue) return;
    setSavingKey(`scan-${match.release_id}`);
    setScanError(null);
    try {
      await saveDateForItem(release, dateValue);
      removeAppliedFromScan(new Set([match.release_id]));
      onRefresh();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to apply scanned purchase date");
    } finally {
      setSavingKey(null);
    }
  };

  const selectedMatchList = useMemo(() => {
    if (!scanResult) return [];
    return scanResult.matches.filter((m) => {
      if (!selectedMatches[m.release_id]) return false;
      const dateValue = (matchDates[m.release_id] ?? m.purchase_date).trim();
      return Boolean(dateValue && missingById.has(m.release_id));
    });
  }, [scanResult, selectedMatches, matchDates, missingById]);

  const handleApplySelectedMatches = async () => {
    if (selectedMatchList.length === 0) return;
    setSavingKey("scan-batch");
    setScanError(null);
    try {
      const appliedIds = new Set<number>();
      await Promise.all(
        selectedMatchList.map(async (match) => {
          const release = missingById.get(match.release_id);
          const dateValue = (matchDates[match.release_id] ?? match.purchase_date).trim();
          if (!release || !dateValue) return;
          await saveDateForItem(release, dateValue);
          appliedIds.add(match.release_id);
        }),
      );
      removeAppliedFromScan(appliedIds);
      onRefresh();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Failed to apply selected dates");
    } finally {
      setSavingKey(null);
    }
  };

  const formattedScanCost = scanResult ? formatScanCost(scanResult.usage.cost_usd) : null;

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
          {missingItems.length === 0 ? (
            <p className="rounded-xl border border-dashed border-emerald-500/35 bg-emerald-500/5 py-5 text-center text-xs text-emerald-400">
              All {totalPriced} purchases have a purchase date recorded.
            </p>
          ) : (
            <>
              {/* AI Screenshot Triage Panel */}
              <div className="rounded-xl border border-[#263044] bg-[#0f131b] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-amber-400" />
                    <h3 className="text-xs font-semibold text-white">
                      Scan Buying-History Screenshot (AI)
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
                  </div>
                  {llmConfigured && (
                    <span className="text-[11px] text-slate-500">
                      Paste with Ctrl+V / ⌘V, drag & drop, or choose one or more PNG/JPEG/WebP files
                      (max 10 MB each)
                    </span>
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
                        {previews.length > 0 ? (
                          <div className="flex shrink-0 items-center gap-1.5">
                            {previews.slice(0, 6).map((preview) => {
                              const ringClass =
                                preview.status === "scanning"
                                  ? "ring-2 ring-amber-400"
                                  : preview.status === "done"
                                    ? "ring-2 ring-emerald-500/80"
                                    : preview.status === "error"
                                      ? "ring-2 ring-rose-500/80"
                                      : "ring-1 ring-[#2a3347]";
                              return (
                                <img
                                  key={preview.id}
                                  src={preview.url}
                                  alt={preview.name}
                                  title={`${preview.name} (${preview.status})`}
                                  className={`h-10 w-10 rounded-lg object-cover ${ringClass}`}
                                />
                              );
                            })}
                            {previews.length > 6 && (
                              <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#2a3347] bg-[#0f131b] font-mono text-[11px] font-semibold text-slate-300">
                                +{previews.length - 6}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#2a3347] bg-[#0f131b] text-slate-400">
                            <Upload className="h-4 w-4" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-slate-200">
                            {scanning && scanProgress
                              ? scanProgress.total > 1
                                ? `Scanning ${scanProgress.current}/${scanProgress.total}: ${scanProgress.filename}...`
                                : `Scanning ${scanProgress.filename}...`
                              : previews.length > 0
                                ? `${previews.length} screenshot${previews.length === 1 ? "" : "s"} scanned`
                                : "Drop one or more order-history screenshots here"}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Detects original order/purchase dates (EN / JA / ZH) for review before
                            saving.
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <input
                          ref={fileInputRef}
                          type="file"
                          multiple
                          accept="image/png,image/jpeg,image/webp"
                          aria-label="Upload buying-history screenshots"
                          className="hidden"
                          onChange={(e) => {
                            const files = Array.from(e.target.files ?? []);
                            if (files.length > 0) void handleScanFiles(files);
                          }}
                        />
                        <button
                          type="button"
                          disabled={scanning}
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                        >
                          {scanning ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              {scanProgress && scanProgress.total > 1
                                ? `Scanning ${scanProgress.current}/${scanProgress.total}...`
                                : "Scanning..."}
                            </>
                          ) : (
                            <>
                              <Upload className="h-3.5 w-3.5" />
                              Upload Screenshots
                            </>
                          )}
                        </button>
                        {(previews.length > 0 || scanResult) && !scanning && (
                          <button
                            type="button"
                            onClick={clearScan}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#2a3347] px-2.5 py-1.5 text-xs text-slate-400 hover:text-white"
                          >
                            <X className="h-3.5 w-3.5" />
                            Clear
                          </button>
                        )}
                      </div>
                    </div>

                    {scanError && (
                      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                        {scanError}
                      </div>
                    )}

                    {scanResult && (
                      <div className="space-y-2.5 rounded-xl border border-[#2a3347] bg-[#131720] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-white">
                              Extracted Matches ({scanResult.matches.length})
                            </span>
                            {scanResult.usage.total_tokens !== null && (
                              <span className="rounded-full bg-[#0f131b] px-2 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                                {scanResult.usage.total_tokens} tok
                              </span>
                            )}
                            {formattedScanCost && (
                              <span className="rounded-full bg-[#0f131b] px-2 py-0.5 font-mono text-[10px] text-emerald-300 tabular-nums">
                                {formattedScanCost}
                              </span>
                            )}
                          </div>
                          {scanResult.matches.length > 0 && (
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

                        {scanResult.matches.length === 0 ? (
                          <p className="rounded-lg border border-dashed border-[#2a3347] py-3 text-center text-xs text-slate-400">
                            No matching missing-date purchases detected in this screenshot.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {scanResult.matches.map((match) => {
                              const dateVal = matchDates[match.release_id] ?? match.purchase_date;
                              const isChecked = Boolean(selectedMatches[match.release_id]);
                              const isApplying = savingKey === `scan-${match.release_id}`;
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
                                      </div>
                                      <div className="text-[11px] text-slate-400">
                                        {match.artists.join(", ") || "Unknown Artist"} ·{" "}
                                        {match.retailer}
                                      </div>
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
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {scanResult.unmatched.length > 0 && (
                          <div className="border-t border-[#222938] pt-2">
                            <div className="mb-1 text-[11px] font-medium text-slate-500">
                              Unmatched Orders Visible in Screenshot ({scanResult.unmatched.length})
                            </div>
                            <ul className="space-y-1">
                              {scanResult.unmatched.map((item, idx) => (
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
