import {
  AlertCircle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Grid3x3,
  ImagePlus,
  List,
  Search,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CoverAuditModal } from "../components/CoverAuditModal";
import { ReleaseCard } from "../components/ReleaseCard";
import { ReleaseTable } from "../components/ReleaseTable";
import { extractFormatTags, formatPct, formatUsd } from "../lib/format";
import type { CollectionFacets, PortfolioStats, ReleaseSummary } from "../types";

interface CollectionPageProps {
  items: ReleaseSummary[];
  facets: CollectionFacets;
  stats: PortfolioStats | null;
  inboxCount: number;
  loading: boolean;
  onSelectRelease: (releaseId: number) => void;
  onOpenInbox: () => void;
  onRefresh?: () => void;
}

type SortKey =
  | "date_added"
  | "title"
  | "artist"
  | "year"
  | "paid"
  | "value"
  | "gain_usd"
  | "gain_pct"
  | "rating";

export function CollectionPage({
  items,
  facets,
  stats,
  inboxCount,
  loading,
  onSelectRelease,
  onOpenInbox,
  onRefresh,
}: CollectionPageProps) {
  const [query, setQuery] = useState("");
  const [styleFilter, setStyleFilter] = useState("ALL");
  const [genreFilter, setGenreFilter] = useState("ALL");
  const [retailerFilter, setRetailerFilter] = useState("ALL");
  const [formatFilter, setFormatFilter] = useState("ALL");
  const [purchaseFilter, setPurchaseFilter] = useState<
    "ALL" | "PRICED" | "MISSING" | "HAS_RECEIPT" | "MISSING_RECEIPT" | "NO_RECEIPT" | "MISSING_DATE"
  >("ALL");
  const [minRating, setMinRating] = useState(0);
  const [sortBy, setSortBy] = useState<SortKey>("date_added");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");
  const [coverAuditOpen, setCoverAuditOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const flaggedCoversCount = useMemo(
    () => items.filter((item) => item.cover_audit?.status === "flagged").length,
    [items],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (
        e.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA" &&
        document.activeElement?.tagName !== "SELECT"
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const topStyles = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of items) {
      for (const s of r.styles) counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name]) => name);
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (styleFilter !== "ALL" && !item.styles.includes(styleFilter)) return false;
      if (genreFilter !== "ALL" && !item.genres.includes(genreFilter)) return false;
      if (retailerFilter !== "ALL" && item.purchase?.retailer !== retailerFilter) return false;
      if (formatFilter !== "ALL" && !extractFormatTags(item.formats).includes(formatFilter)) {
        return false;
      }
      if (purchaseFilter === "PRICED" && !item.purchase) return false;
      if (purchaseFilter === "MISSING" && item.purchase) return false;
      if (purchaseFilter === "HAS_RECEIPT" && (item.receipt_count ?? 0) === 0) return false;
      if (
        purchaseFilter === "MISSING_RECEIPT" &&
        (!item.purchase || (item.receipt_count ?? 0) > 0 || Boolean(item.purchase.no_receipt))
      ) {
        return false;
      }
      if (purchaseFilter === "NO_RECEIPT" && !item.purchase?.no_receipt) return false;
      if (
        purchaseFilter === "MISSING_DATE" &&
        (!item.purchase || Boolean((item.purchase.purchase_date ?? "").trim()))
      ) {
        return false;
      }
      if (minRating > 0 && item.rating < minRating) return false;

      if (q) {
        const hay = [
          item.title,
          ...item.artists,
          ...item.labels.map((l) => `${l.name} ${l.catno || ""}`),
          ...item.styles,
          ...item.genres,
          ...item.track_titles,
          item.notes_text || "",
          item.purchase?.retailer || "",
          item.purchase?.notes || "",
          String(item.release_id),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dir = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      switch (sortBy) {
        case "title":
          return a.title.localeCompare(b.title) * dir;
        case "artist":
          return (a.artists[0] || "").localeCompare(b.artists[0] || "") * dir;
        case "year":
          return ((a.year ?? 0) - (b.year ?? 0)) * dir;
        case "paid":
          return ((a.purchase?.price_usd ?? -1) - (b.purchase?.price_usd ?? -1)) * dir;
        case "value":
          return (a.valuation.fallback_value - b.valuation.fallback_value) * dir;
        case "gain_usd":
          return ((a.valuation.gain_usd ?? -999999) - (b.valuation.gain_usd ?? -999999)) * dir;
        case "gain_pct":
          return ((a.valuation.gain_pct ?? -999999) - (b.valuation.gain_pct ?? -999999)) * dir;
        case "rating":
          return (a.rating - b.rating) * dir;
        default:
          return (a.date_added || "").localeCompare(b.date_added || "") * dir;
      }
    });
    return list;
  }, [
    items,
    query,
    styleFilter,
    genreFilter,
    retailerFilter,
    formatFilter,
    purchaseFilter,
    minRating,
    sortBy,
    sortDir,
  ]);

  const hasActiveFilters =
    query.trim() !== "" ||
    styleFilter !== "ALL" ||
    genreFilter !== "ALL" ||
    retailerFilter !== "ALL" ||
    formatFilter !== "ALL" ||
    purchaseFilter !== "ALL" ||
    minRating > 0;

  const clearFilters = () => {
    setQuery("");
    setStyleFilter("ALL");
    setGenreFilter("ALL");
    setRetailerFilter("ALL");
    setFormatFilter("ALL");
    setPurchaseFilter("ALL");
    setMinRating(0);
  };

  return (
    <div className="space-y-5">
      {/* KPI strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Records
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-white tabular-nums">
              {stats?.total_records ?? items.length}
            </span>
            <span className="text-xs text-slate-400">
              {stats ? `${stats.records_with_purchase}/${stats.total_records} priced` : ""}
            </span>
          </div>
        </div>
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Portfolio Value
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-white tabular-nums">
              {stats ? formatUsd(stats.fallback_value_usd) : "—"}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {stats?.discogs_median_usd
              ? `Discogs median ${formatUsd(stats.discogs_median_usd)}`
              : stats
                ? `Live listings ${formatUsd(stats.realtime_listings_usd)}`
                : ""}
          </div>
        </div>
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Total Cost Basis
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-slate-100 tabular-nums">
            {stats ? formatUsd(stats.total_cost_usd) : "—"}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {stats ? `Avg ${formatUsd(stats.avg_cost_usd)} / record` : ""}
          </div>
        </div>
        <div className="rounded-2xl border border-[#222938] bg-[#131720] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Net Gain (Traded)
          </div>
          <div
            className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
              !stats
                ? "text-slate-400"
                : stats.traded_gain_usd >= 0
                  ? "text-emerald-400"
                  : "text-rose-400"
            }`}
          >
            {stats ? formatUsd(stats.traded_gain_usd, true) : "—"}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
            {stats ? formatPct(stats.traded_gain_pct) : ""}
          </div>
        </div>
      </div>

      {/* Purchase inbox banner */}
      {inboxCount > 0 && (
        <button
          type="button"
          onClick={onOpenInbox}
          className="flex w-full items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-left transition hover:bg-amber-500/15"
        >
          <div className="flex items-center gap-3">
            <AlertCircle className="h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <div className="text-xs font-semibold text-amber-200">
                {inboxCount} record{inboxCount === 1 ? "" : "s"} need purchase details
              </div>
              <div className="text-[11px] text-amber-300/80">
                Open the Purchase Inbox to confirm auto-parsed prices from your Discogs notes.
              </div>
            </div>
          </div>
          <span className="shrink-0 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950">
            Review Inbox
          </span>
        </button>
      )}

      {/* Search & Controls */}
      <div className="space-y-3 rounded-2xl border border-[#222938] bg-[#131720] p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search title, artist, label, catalog #, track, or notes... (/ or ⌘K)"
              className="w-full rounded-xl border border-[#2a3347] bg-[#0f131b] py-2.5 pl-10 pr-9 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Sort by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
            >
              <option value="date_added">Recently Added</option>
              <option value="title">Title</option>
              <option value="artist">Artist</option>
              <option value="year">Release Year</option>
              <option value="paid">Price Paid</option>
              <option value="value">Market Value</option>
              <option value="gain_usd">Gain ($)</option>
              <option value="gain_pct">Gain (%)</option>
              <option value="rating">Rating</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
              title={`Sort ${sortDir === "asc" ? "ascending" : "descending"}`}
              aria-label="Toggle sort direction"
              className="rounded-xl border border-[#2a3347] bg-[#0f131b] p-2 text-slate-300 hover:border-amber-500/40 hover:text-amber-300"
            >
              {sortDir === "asc" ? (
                <ArrowUpNarrowWide className="h-4 w-4" />
              ) : (
                <ArrowDownWideNarrow className="h-4 w-4" />
              )}
            </button>
            <div className="flex rounded-xl border border-[#2a3347] bg-[#0f131b] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                aria-label="Grid view"
                className={`rounded-lg p-1.5 ${
                  viewMode === "grid" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"
                }`}
              >
                <Grid3x3 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("table")}
                aria-label="Table view"
                className={`rounded-lg p-1.5 ${
                  viewMode === "table" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"
                }`}
              >
                <List className="h-4 w-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => setCoverAuditOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/40 hover:text-amber-300"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              <span>Covers</span>
              {flaggedCoversCount > 0 && (
                <span className="rounded-full bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-slate-950 tabular-nums">
                  {flaggedCoversCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Style pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setStyleFilter("ALL")}
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
              styleFilter === "ALL"
                ? "bg-amber-500 text-slate-950"
                : "border border-[#263044] bg-[#0f131b] text-slate-300 hover:border-amber-500/40"
            }`}
          >
            All Styles
          </button>
          {topStyles.map((style) => (
            <button
              key={style}
              type="button"
              onClick={() => setStyleFilter((cur) => (cur === style ? "ALL" : style))}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                styleFilter === style
                  ? "bg-amber-500 text-slate-950"
                  : "border border-[#263044] bg-[#0f131b] text-slate-300 hover:border-amber-500/40"
              }`}
            >
              {style}
            </button>
          ))}
        </div>

        {/* Secondary dropdown filters */}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <select
            aria-label="Filter by genre"
            value={genreFilter}
            onChange={(e) => setGenreFilter(e.target.value)}
            className="rounded-lg border border-[#263044] bg-[#0f131b] px-2.5 py-1.5 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
          >
            <option value="ALL">All Genres</option>
            {facets.genres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by format"
            value={formatFilter}
            onChange={(e) => setFormatFilter(e.target.value)}
            className="rounded-lg border border-[#263044] bg-[#0f131b] px-2.5 py-1.5 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
          >
            <option value="ALL">All Formats</option>
            {facets.formats.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by retailer"
            value={retailerFilter}
            onChange={(e) => setRetailerFilter(e.target.value)}
            className="rounded-lg border border-[#263044] bg-[#0f131b] px-2.5 py-1.5 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
          >
            <option value="ALL">All Retailers</option>
            {facets.retailers.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by purchase status"
            value={purchaseFilter}
            onChange={(e) =>
              setPurchaseFilter(
                e.target.value as
                  | "ALL"
                  | "PRICED"
                  | "MISSING"
                  | "HAS_RECEIPT"
                  | "MISSING_RECEIPT"
                  | "NO_RECEIPT"
                  | "MISSING_DATE",
              )
            }
            className="rounded-lg border border-[#263044] bg-[#0f131b] px-2.5 py-1.5 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
          >
            <option value="ALL">All Purchase Status</option>
            <option value="PRICED">Has Purchase Data</option>
            <option value="MISSING">Missing Purchase Data</option>
            <option value="MISSING_RECEIPT">Missing Receipt</option>
            <option value="HAS_RECEIPT">Has Archived Receipt</option>
            <option value="NO_RECEIPT">No Receipt (In-Person)</option>
            <option value="MISSING_DATE">Missing Purchase Date</option>
          </select>
          <select
            aria-label="Filter by rating"
            value={minRating}
            onChange={(e) => setMinRating(Number(e.target.value))}
            className="rounded-lg border border-[#263044] bg-[#0f131b] px-2.5 py-1.5 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
          >
            <option value={0}>Any Rating</option>
            <option value={5}>5 Stars</option>
            <option value={4}>4+ Stars</option>
            <option value={3}>3+ Stars</option>
          </select>

          <div className="ml-auto flex items-center gap-3 text-[11px] text-slate-400">
            <span className="font-mono tabular-nums">
              {filtered.length} / {items.length}
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="text-amber-400 hover:text-amber-300"
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Results */}
      {loading ? (
        <div className="py-20 text-center text-sm text-slate-400">Loading collection...</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#2a3347] bg-[#131720]/60 py-16 text-center">
          <p className="text-sm text-slate-300">No records match your current filters.</p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="mt-3 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950"
            >
              Reset filters
            </button>
          )}
        </div>
      ) : viewMode === "grid" ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filtered.map((item) => (
            <ReleaseCard key={item.instance_id} item={item} onSelect={onSelectRelease} />
          ))}
        </div>
      ) : (
        <ReleaseTable items={filtered} onSelect={onSelectRelease} />
      )}

      <CoverAuditModal
        open={coverAuditOpen}
        items={items}
        onRefresh={() => onRefresh?.()}
        onClose={() => setCoverAuditOpen(false)}
      />
    </div>
  );
}
