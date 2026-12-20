import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { formatDateShort, formatUsd } from "../lib/format";
import type { ReleaseSummary } from "../types";
import { CoverArt } from "./CoverArt";

interface MissingDatesTriageProps {
  releases: ReleaseSummary[];
  onRefresh: () => void;
  onSelectRelease: (releaseId: number) => void;
  focusToken?: number;
}

const GENERIC_RETAILER_RE = /\b(offline|second\s*hand|discount|retail|pax)\b/i;

function isValidDateParts(year: number, month: number, day: number): boolean {
  if (year < 1990 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  return true;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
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
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState("");
  const [retailerFilter, setRetailerFilter] = useState("ALL");
  const [groupByRetailer, setGroupByRetailer] = useState(true);
  const [draftDates, setDraftDates] = useState<Record<number, string>>({});
  const [groupDates, setGroupDates] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
