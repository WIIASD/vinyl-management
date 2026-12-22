import { CalendarClock, Check, ExternalLink, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../lib/api";
import { formatDateShort, formatUsd } from "../lib/format";
import { prepareTransitionFromElement } from "../lib/transitionOrigin";
import type { ReleaseSummary, ReleaseTransitionOrigin } from "../types";
import { CoverArt } from "./CoverArt";

interface MissingDatesTriageProps {
  releases: ReleaseSummary[];
  onRefresh: () => void;
  onSelectRelease: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  onDateSaved?: () => void;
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
  onPrepareTransition,
  onDateSaved,
}: MissingDatesTriageProps) {
  const [query, setQuery] = useState("");
  const [retailerFilter, setRetailerFilter] = useState("ALL");
  const [groupByRetailer, setGroupByRetailer] = useState(true);
  const [draftDates, setDraftDates] = useState<Record<number, string>>({});
  const [groupDates, setGroupDates] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pricedReleases = useMemo(() => releases.filter((r) => r.purchase !== null), [releases]);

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
        items: [...items].sort((a, b) => (b.date_added ?? "").localeCompare(a.date_added ?? "")),
      }))
      .sort((a, b) => b.items.length - a.items.length || a.retailer.localeCompare(b.retailer));
  }, [filtered]);

  const flatSorted = useMemo(
    () => [...filtered].sort((a, b) => (b.date_added ?? "").localeCompare(a.date_added ?? "")),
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
      onDateSaved?.();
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
      onDateSaved?.();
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
        data-release-card={item.release_id}
        className="flex flex-col gap-3 py-3.5 lg:flex-row lg:items-center"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            data-transition-cover
            className="h-12 w-12 shrink-0 overflow-hidden rounded-[1.5px] ring-1 ring-ink/10"
          >
            <div data-transition-cover-media className="h-full w-full">
              <CoverArt
                src={item.thumb || item.cover_image}
                title={item.title}
                className="h-full w-full"
              />
            </div>
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <button
              type="button"
              onClick={(e) => {
                prepareTransitionFromElement(
                  e.currentTarget.closest<HTMLElement>("[data-release-card]"),
                  item.release_id,
                  onPrepareTransition,
                );
                onSelectRelease(item.release_id);
              }}
              className="block max-w-full truncate text-left font-serif text-[15px] text-ink transition hover:text-accent"
            >
              {item.title}
            </button>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
              <span className="truncate">{item.artists.join(", ") || "Unknown Artist"}</span>
              <span>·</span>
              <span className="font-mono text-ink tabular-nums">
                {formatUsd(purchase.price_usd)}
              </span>
              <span>·</span>
              <span>{purchase.retailer}</span>
              <span>·</span>
              <span>Added {formatDateShort(item.date_added)}</span>
            </div>
            {notesPreview && (
              <div className="line-clamp-1 text-[11px] text-dim" title={notesPreview}>
                {notesPreview}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {noteHint && (
                <button
                  type="button"
                  disabled={savingKey !== null}
                  onClick={() => handleSaveOne(item, noteHint)}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[10px] font-medium text-accent transition hover:bg-accent/20 disabled:opacity-50"
                >
                  <Check className="h-3 w-3" />
                  Note date: {noteHint}
                </button>
              )}
              <a
                href={gmailUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] px-2 py-0.5 font-mono text-[10px] text-muted transition hover:border-[#89b4c4]/50 hover:text-[#89b4c4]"
              >
                Gmail <ExternalLink className="h-2.5 w-2.5" />
              </a>
              {retailerOrders && (
                <a
                  href={retailerOrders.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] px-2 py-0.5 font-mono text-[10px] text-muted transition hover:border-[#89b4c4]/50 hover:text-[#89b4c4]"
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
            className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            disabled={!inputVal || savingKey !== null}
            className="inline-flex items-center gap-1 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
          >
            <Check className="h-3.5 w-3.5" />
            {isSaving ? "Saving..." : "Save"}
          </button>
          {discogsDate && (
            <button
              type="button"
              disabled={savingKey !== null}
              onClick={() => handleSaveOne(item, discogsDate)}
              className="rounded-[2px] border border-ink/[0.16] px-2.5 py-1.5 font-mono text-[10px] text-muted transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
            >
              Use Discogs Date
            </button>
          )}
        </form>
      </div>
    );
  };

  return (
    <section className="border-t border-ink/[0.12] pt-6">
      <div className="flex flex-wrap items-baseline gap-3">
        <CalendarClock className="h-4 w-4 shrink-0 self-center text-accent" />
        <h2 className="font-serif text-xl font-medium text-ink">
          Missing Purchase Dates ({missingItems.length})
        </h2>
        <span className="font-mono text-[11px] text-muted tabular-nums">
          {datedCount} / {totalPriced} dated ({datedPct}%)
        </span>
      </div>

      {totalPriced > 0 && (
        <div className="mt-3 h-[2px] w-full overflow-hidden bg-ink/[0.12]">
          <div
            className={`h-full transition-all duration-300 ${
              missingItems.length === 0 ? "bg-gain" : "bg-accent"
            }`}
            style={{ width: `${datedPct}%` }}
          />
        </div>
      )}

      {error && (
        <div className="mt-3 rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3 py-2 text-xs text-[#f0b4ab]">
          {error}
        </div>
      )}

      <div className="mt-4 space-y-4">
        {missingItems.length === 0 ? (
          <p className="rounded-[2px] border border-dashed border-gain/35 bg-gain/5 py-5 text-center text-xs text-gain">
            All {totalPriced} purchases have a purchase date recorded.
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-3 md:flex-row md:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-0 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter missing dates by title, artist, retailer, or notes..."
                  className="w-full border-b border-ink/[0.18] bg-transparent py-1.5 pl-6 pr-2 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                />
              </div>
              <select
                aria-label="Filter missing dates by retailer"
                value={retailerFilter}
                onChange={(e) => setRetailerFilter(e.target.value)}
                className="rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-3 py-1.5 text-xs text-ink/90 focus:border-accent focus:outline-none"
              >
                <option value="ALL">All Retailers ({missingItems.length})</option>
                {missingRetailers.map(([ret, count]) => (
                  <option key={ret} value={ret}>
                    {ret} ({count})
                  </option>
                ))}
              </select>
              <div className="flex rounded-[2px] border border-ink/[0.14] bg-canvas-deep p-0.5 font-mono text-[10px]">
                <button
                  type="button"
                  onClick={() => setGroupByRetailer(true)}
                  className={`rounded-[2px] px-2.5 py-1 transition ${
                    groupByRetailer
                      ? "bg-accent font-semibold text-canvas"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  Group by Retailer
                </button>
                <button
                  type="button"
                  onClick={() => setGroupByRetailer(false)}
                  className={`rounded-[2px] px-2.5 py-1 transition ${
                    !groupByRetailer
                      ? "bg-accent font-semibold text-canvas"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  Flat List
                </button>
              </div>
            </div>

            {filtered.length === 0 ? (
              <p className="rounded-[2px] border border-dashed border-ink/[0.16] py-6 text-center text-xs text-dim">
                No missing-date purchases match your filter.
              </p>
            ) : groupByRetailer ? (
              <div className="space-y-6">
                {grouped.map((group) => {
                  const batchVal = groupDates[group.retailer] ?? "";
                  const isBatchSaving = savingKey === `group-${group.retailer}`;
                  return (
                    <div key={group.retailer}>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/[0.14] pb-2">
                        <div className="flex items-baseline gap-2.5">
                          <span className="font-serif text-base font-medium text-ink">
                            {group.retailer}
                          </span>
                          <span className="font-mono text-[10px] text-accent tabular-nums">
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
                              className="rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={!batchVal || savingKey !== null}
                              onClick={() => handleApplyGroup(group.retailer, group.items)}
                              className="rounded-[2px] border border-accent/45 bg-accent/10 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-accent transition hover:bg-accent/20 disabled:opacity-40"
                            >
                              {isBatchSaving
                                ? "Applying..."
                                : `Apply to all ${group.items.length}`}
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="divide-y divide-ink/[0.08]">{group.items.map(renderRow)}</div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="divide-y divide-ink/[0.08]">{flatSorted.map(renderRow)}</div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
