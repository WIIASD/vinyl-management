import {
  AlertCircle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  ChevronDown,
  ChevronRight,
  Grid3x3,
  ImagePlus,
  Layers,
  List,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CoverAuditModal } from "../components/CoverAuditModal";
import { ReleaseCard } from "../components/ReleaseCard";
import { ReleaseTable } from "../components/ReleaseTable";
import { mediaTypeLabel, SeriesManagerModal } from "../components/SeriesManagerModal";
import { extractCleanArtists, extractFormatTags, formatPct, formatUsd } from "../lib/format";
import { useSlidingPill } from "../lib/useSlidingPill";
import type {
  CollectionFacets,
  CollectionGroupMode,
  CollectionPurchaseFilter,
  CollectionSortKey,
  CollectionViewState,
  PortfolioStats,
  ReleaseSummary,
  ReleaseTransitionOrigin,
  SeriesMediaType,
} from "../types";

export const DEFAULT_COLLECTION_VIEW_STATE: CollectionViewState = {
  query: "",
  styleFilter: "ALL",
  genreFilter: "ALL",
  retailerFilter: "ALL",
  formatFilter: "ALL",
  seriesFilter: "ALL",
  artistFilter: "ALL",
  mediaTypeFilter: "ALL",
  groupBy: "none",
  onlyMultiGroups: true,
  showOtherBucket: false,
  purchaseFilter: "ALL",
  minRating: 0,
  sortBy: "date_added",
  sortDir: "desc",
  viewMode: "grid",
};

interface CollectionPageProps {
  items: ReleaseSummary[];
  facets: CollectionFacets;
  stats: PortfolioStats | null;
  inboxCount: number;
  loading: boolean;
  viewState?: CollectionViewState;
  onViewStateChange?: (updater: (prev: CollectionViewState) => CollectionViewState) => void;
  onVisibleOrderChange?: (releaseIds: number[]) => void;
  externalFilter?: { kind: "series" | "artist"; value: string; seq: number } | null;
  onSelectRelease: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  onOpenInbox: () => void;
  onRefresh?: () => void;
}

type SortKey = CollectionSortKey;
type GroupMode = CollectionGroupMode;

interface GroupedSection {
  key: string;
  title: string;
  mediaType?: SeriesMediaType;
  items: ReleaseSummary[];
  totalValue: number;
  totalPaid: number;
  pricedCount: number;
}

const VARIOUS_ARTIST_NAMES = new Set(["various", "various artists"]);
const MEDIA_TYPE_PILLS: Array<{ value: "ALL" | SeriesMediaType; label: string }> = [
  { value: "ALL", label: "All Types" },
  { value: "anime", label: "Anime" },
  { value: "game", label: "Game" },
  { value: "movie", label: "Movie" },
  { value: "tv", label: "TV" },
  { value: "other", label: "Other" },
];

export function CollectionPage({
  items,
  facets,
  stats,
  inboxCount,
  loading,
  viewState: controlledViewState,
  onViewStateChange,
  onVisibleOrderChange,
  externalFilter = null,
  onSelectRelease,
  onPrepareTransition,
  onOpenInbox,
  onRefresh,
}: CollectionPageProps) {
  const [localViewState, setLocalViewState] = useState<CollectionViewState>(
    DEFAULT_COLLECTION_VIEW_STATE,
  );
  const viewState = controlledViewState ?? localViewState;
  const updateViewState = onViewStateChange ?? setLocalViewState;

  const {
    query,
    styleFilter,
    genreFilter,
    retailerFilter,
    formatFilter,
    seriesFilter,
    artistFilter,
    mediaTypeFilter,
    groupBy,
    onlyMultiGroups,
    showOtherBucket,
    purchaseFilter,
    minRating,
    sortBy,
    sortDir,
    viewMode,
  } = viewState;

  const setQuery = (value: string) => updateViewState((s) => ({ ...s, query: value }));
  const setStyleFilter = (value: string | ((cur: string) => string)) =>
    updateViewState((s) => ({
      ...s,
      styleFilter: typeof value === "function" ? value(s.styleFilter) : value,
    }));
  const setGenreFilter = (value: string) => updateViewState((s) => ({ ...s, genreFilter: value }));
  const setRetailerFilter = (value: string) =>
    updateViewState((s) => ({ ...s, retailerFilter: value }));
  const setFormatFilter = (value: string) =>
    updateViewState((s) => ({ ...s, formatFilter: value }));
  const setSeriesFilter = (value: string) =>
    updateViewState((s) => ({ ...s, seriesFilter: value }));
  const setArtistFilter = (value: string) =>
    updateViewState((s) => ({ ...s, artistFilter: value }));
  const setMediaTypeFilter = (value: "ALL" | SeriesMediaType) =>
    updateViewState((s) => ({ ...s, mediaTypeFilter: value }));
  const setGroupBy = (value: GroupMode) => updateViewState((s) => ({ ...s, groupBy: value }));
  const setOnlyMultiGroups = (value: boolean | ((cur: boolean) => boolean)) =>
    updateViewState((s) => ({
      ...s,
      onlyMultiGroups: typeof value === "function" ? value(s.onlyMultiGroups) : value,
    }));
  const setShowOtherBucket = (value: boolean | ((cur: boolean) => boolean)) =>
    updateViewState((s) => ({
      ...s,
      showOtherBucket: typeof value === "function" ? value(s.showOtherBucket) : value,
    }));
  const setPurchaseFilter = (value: CollectionPurchaseFilter) =>
    updateViewState((s) => ({ ...s, purchaseFilter: value }));
  const setMinRating = (value: number) => updateViewState((s) => ({ ...s, minRating: value }));
  const setSortBy = (value: SortKey) => updateViewState((s) => ({ ...s, sortBy: value }));
  const setSortDir = (value: "asc" | "desc" | ((cur: "asc" | "desc") => "asc" | "desc")) =>
    updateViewState((s) => ({
      ...s,
      sortDir: typeof value === "function" ? value(s.sortDir) : value,
    }));
  const setViewMode = (value: "grid" | "table") =>
    updateViewState((s) => ({ ...s, viewMode: value }));

  const [coverAuditOpen, setCoverAuditOpen] = useState(false);
  const [seriesModalOpen, setSeriesModalOpen] = useState(false);
  const [seriesModalFocus, setSeriesModalFocus] = useState<string | null>(null);
  const [hasSwitchedGroup, setHasSwitchedGroup] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const {
    containerRef: groupPillRef,
    setItemRef: setGroupItemRef,
    pill: groupPill,
  } = useSlidingPill<GroupMode>(groupBy);

  const flaggedCoversCount = useMemo(
    () => items.filter((item) => item.cover_audit?.status === "flagged").length,
    [items],
  );

  const seriesCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) {
      if (item.series?.name) {
        map.set(item.series.name, (map.get(item.series.name) ?? 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);

  const taggedCount = useMemo(
    () => items.filter((item) => Boolean(item.series?.name)).length,
    [items],
  );

  const artistCounts = useMemo(() => {
    const map = new Map<string, { display: string; count: number }>();
    for (const item of items) {
      for (const artist of extractCleanArtists(item.artists)) {
        const key = artist.toLowerCase();
        const existing = map.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          map.set(key, { display: artist, count: 1 });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.display.localeCompare(b.display));
  }, [items]);

  useEffect(() => {
    if (!externalFilter) return;
    updateViewState((s) => ({
      ...s,
      seriesFilter: externalFilter.kind === "series" ? externalFilter.value : "ALL",
      artistFilter: externalFilter.kind === "artist" ? externalFilter.value : "ALL",
      mediaTypeFilter: "ALL",
      groupBy: "none",
    }));
  }, [externalFilter?.seq]);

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
      if (seriesFilter === "__UNTAGGED__" && item.series?.name) return false;
      if (
        seriesFilter !== "ALL" &&
        seriesFilter !== "__UNTAGGED__" &&
        item.series?.name !== seriesFilter
      ) {
        return false;
      }
      if (
        artistFilter !== "ALL" &&
        !extractCleanArtists(item.artists).some(
          (a) => a.toLowerCase() === artistFilter.toLowerCase(),
        )
      ) {
        return false;
      }
      if (
        groupBy === "series" &&
        mediaTypeFilter !== "ALL" &&
        item.series?.media_type !== mediaTypeFilter
      ) {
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
          ...extractCleanArtists(item.artists),
          item.series?.name || "",
          item.series?.media_type || "",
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
    seriesFilter,
    artistFilter,
    mediaTypeFilter,
    groupBy,
    purchaseFilter,
    minRating,
    sortBy,
    sortDir,
  ]);

  const groupedSections = useMemo(() => {
    if (groupBy === "none") {
      return {
        visibleGroups: [] as GroupedSection[],
        hiddenSingletons: 0,
        otherItems: [] as ReleaseSummary[],
        otherLabel: "",
        hasMultiGroup: false,
      };
    }

    const bucketMap = new Map<string, GroupedSection>();
    const otherItems: ReleaseSummary[] = [];

    const addToBucket = (
      key: string,
      title: string,
      item: ReleaseSummary,
      mediaType?: SeriesMediaType,
    ) => {
      let bucket = bucketMap.get(key);
      if (!bucket) {
        bucket = {
          key,
          title,
          mediaType,
          items: [],
          totalValue: 0,
          totalPaid: 0,
          pricedCount: 0,
        };
        bucketMap.set(key, bucket);
      }
      bucket.items.push(item);
      bucket.totalValue += item.valuation.fallback_value;
      if (item.purchase) {
        bucket.totalPaid += item.purchase.price_usd;
        bucket.pricedCount += 1;
      }
    };

    if (groupBy === "series") {
      for (const item of filtered) {
        if (item.series?.name) {
          addToBucket(item.series.name, item.series.name, item, item.series.media_type);
        } else {
          otherItems.push(item);
        }
      }
    } else {
      for (const item of filtered) {
        const cleanArtists = extractCleanArtists(item.artists);
        const nonVarious = cleanArtists.filter(
          (a) => !VARIOUS_ARTIST_NAMES.has(a.toLowerCase()),
        );
        if (nonVarious.length === 0) {
          otherItems.push(item);
        } else {
          for (const artist of nonVarious) {
            addToBucket(artist.toLowerCase(), artist, item);
          }
        }
      }
    }

    const allGroups = Array.from(bucketMap.values()).sort(
      (a, b) =>
        b.items.length - a.items.length ||
        b.totalValue - a.totalValue ||
        a.title.localeCompare(b.title),
    );
    const hasMultiGroup = allGroups.some((g) => g.items.length >= 2);
    const hasFocusFilter =
      query.trim() !== "" || seriesFilter !== "ALL" || artistFilter !== "ALL";
    const applyMultiFilter = onlyMultiGroups && !hasFocusFilter && hasMultiGroup;
    const visibleGroups = applyMultiFilter
      ? allGroups.filter((g) => g.items.length >= 2)
      : allGroups;
    const hiddenSingletons = applyMultiFilter ? allGroups.length - visibleGroups.length : 0;

    return {
      visibleGroups,
      hiddenSingletons,
      otherItems,
      otherLabel: groupBy === "series" ? "Standalone / Untagged" : "Various Artists",
      hasMultiGroup,
    };
  }, [filtered, groupBy, onlyMultiGroups, query, seriesFilter, artistFilter]);

  const totalSingletonGroups = useMemo(() => {
    if (groupBy === "none") return 0;
    const counts = new Map<string, number>();
    if (groupBy === "series") {
      for (const item of filtered) {
        if (item.series?.name) {
          counts.set(item.series.name, (counts.get(item.series.name) ?? 0) + 1);
        }
      }
    } else {
      for (const item of filtered) {
        const nonVarious = extractCleanArtists(item.artists).filter(
          (a) => !VARIOUS_ARTIST_NAMES.has(a.toLowerCase()),
        );
        for (const artist of nonVarious) {
          const key = artist.toLowerCase();
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    }
    let singletons = 0;
    for (const c of counts.values()) {
      if (c === 1) singletons += 1;
    }
    return singletons;
  }, [filtered, groupBy]);

  const hasActiveFilters =
    query.trim() !== "" ||
    styleFilter !== "ALL" ||
    genreFilter !== "ALL" ||
    retailerFilter !== "ALL" ||
    formatFilter !== "ALL" ||
    seriesFilter !== "ALL" ||
    artistFilter !== "ALL" ||
    mediaTypeFilter !== "ALL" ||
    purchaseFilter !== "ALL" ||
    minRating > 0;

  const clearFilters = () => {
    updateViewState((s) => ({
      ...DEFAULT_COLLECTION_VIEW_STATE,
      groupBy: s.groupBy,
      onlyMultiGroups: s.onlyMultiGroups,
      showOtherBucket: s.showOtherBucket,
      sortBy: s.sortBy,
      sortDir: s.sortDir,
      viewMode: s.viewMode,
    }));
  };

  useEffect(() => {
    if (!onVisibleOrderChange) return;
    const seen = new Set<number>();
    const ids: number[] = [];
    for (const item of filtered) {
      if (seen.has(item.release_id)) continue;
      seen.add(item.release_id);
      ids.push(item.release_id);
    }
    onVisibleOrderChange(ids);
  }, [filtered, onVisibleOrderChange]);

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
              onClick={() => {
                setSeriesModalFocus(null);
                setSeriesModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-500/40 hover:text-sky-300"
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Franchises</span>
              {taggedCount > 0 ? (
                <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-sky-300 tabular-nums">
                  {taggedCount}
                </span>
              ) : (
                <span className="rounded-full bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-slate-950">
                  AI
                </span>
              )}
            </button>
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

        {/* Group By + contextual pills */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            ref={groupPillRef}
            className="relative flex rounded-xl border border-[#2a3347] bg-[#0f131b] p-0.5"
          >
            {groupPill.width > 0 && (
              <span
                aria-hidden="true"
                data-testid="collection-group-pill"
                className="nav-pill-indicator pointer-events-none absolute inset-y-0.5 left-0 rounded-lg bg-amber-500"
                style={{
                  width: `${groupPill.width}px`,
                  transform: `translate3d(${groupPill.left}px, 0, 0)`,
                  transition: groupPill.ready
                    ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), width 280ms cubic-bezier(0.32, 0.72, 0, 1)"
                    : "none",
                }}
              />
            )}
            {(
              [
                { value: "none", label: "All" },
                { value: "series", label: "By Franchise" },
                { value: "artist", label: "By Artist" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                ref={setGroupItemRef(opt.value)}
                type="button"
                onClick={() => {
                  if (opt.value !== groupBy) setHasSwitchedGroup(true);
                  setGroupBy(opt.value);
                  setShowOtherBucket(false);
                }}
                className={`relative z-10 rounded-lg px-2.5 py-1 text-[11px] font-medium transition active:scale-[0.96] ${
                  groupBy === opt.value
                    ? groupPill.width > 0
                      ? "text-slate-950"
                      : "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div
            key={`pills-${groupBy}`}
            className={`flex flex-wrap items-center gap-1.5 ${
              hasSwitchedGroup ? "subtab-enter" : ""
            }`}
          >

          {groupBy === "none" && (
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
          )}

          {groupBy === "series" && (
            <div className="flex flex-wrap items-center gap-1.5">
              {MEDIA_TYPE_PILLS.map((pill) => (
                <button
                  key={pill.value}
                  type="button"
                  onClick={() => setMediaTypeFilter(pill.value)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    mediaTypeFilter === pill.value
                      ? "bg-sky-500 text-slate-950"
                      : "border border-[#263044] bg-[#0f131b] text-slate-300 hover:border-sky-500/40"
                  }`}
                >
                  {pill.label}
                </button>
              ))}
              {groupedSections.hasMultiGroup && totalSingletonGroups > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyMultiGroups((cur) => !cur)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    onlyMultiGroups
                      ? "border border-[#263044] bg-[#0f131b] text-slate-300 hover:border-amber-500/40"
                      : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/30"
                  }`}
                >
                  {onlyMultiGroups
                    ? `Include 1-Record (${totalSingletonGroups})`
                    : "2+ Records Only"}
                </button>
              )}
            </div>
          )}

          {groupBy === "artist" && groupedSections.hasMultiGroup && totalSingletonGroups > 0 && (
            <button
              type="button"
              onClick={() => setOnlyMultiGroups((cur) => !cur)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                onlyMultiGroups
                  ? "border border-[#263044] bg-[#0f131b] text-slate-300 hover:border-amber-500/40"
                  : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/30"
              }`}
            >
              {onlyMultiGroups
                ? `Include 1-Record (${totalSingletonGroups})`
                : "2+ Records Only"}
            </button>
          )}
          </div>
        </div>

        {/* Secondary dropdown filters */}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <select
            aria-label="Filter by franchise"
            value={seriesFilter}
            onChange={(e) => setSeriesFilter(e.target.value)}
            className="rounded-lg border border-[#263044] bg-[#0f131b] px-2.5 py-1.5 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
          >
            <option value="ALL">All Franchises</option>
            <option value="__UNTAGGED__">Standalone / Untagged</option>
            {seriesCounts.map(([name, count]) => (
              <option key={name} value={name}>
                {name} ({count})
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by artist"
            value={artistFilter}
            onChange={(e) => setArtistFilter(e.target.value)}
            className="rounded-lg border border-[#263044] bg-[#0f131b] px-2.5 py-1.5 text-[11px] text-slate-300 focus:border-amber-500 focus:outline-none"
          >
            <option value="ALL">All Artists</option>
            {artistCounts.map((entry) => (
              <option key={entry.display} value={entry.display}>
                {entry.display} ({entry.count})
              </option>
            ))}
          </select>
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
      ) : groupBy === "series" && taggedCount === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#2a3347] bg-[#131720]/70 py-16 text-center">
          <Sparkles className="mx-auto h-7 w-7 text-amber-400" />
          <p className="mt-3 text-sm font-medium text-slate-200">No franchises tagged yet</p>
          <p className="mt-1 text-xs text-slate-400">
            Let AI group your soundtracks, theme singles, and series albums together, or tag them
            manually.
          </p>
          <button
            type="button"
            onClick={() => {
              setSeriesModalFocus(null);
              setSeriesModalOpen(true);
            }}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Auto-Tag Franchises with AI
          </button>
        </div>
      ) : groupBy !== "none" ? (
        <div
          key={`results-${groupBy}`}
          className={`space-y-5 ${hasSwitchedGroup ? "subtab-enter" : ""}`}
        >
          {groupedSections.visibleGroups.map((group) => {
            const gain = group.totalValue - group.totalPaid;
            return (
              <section
                key={group.key}
                className="space-y-3 rounded-2xl border border-[#222938] bg-[#131720]/70 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-white">{group.title}</h3>
                    {group.mediaType && (
                      <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/20">
                        {mediaTypeLabel(group.mediaType)}
                      </span>
                    )}
                    <span className="rounded bg-[#1c2333] px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                      {group.items.length} record{group.items.length === 1 ? "" : "s"}
                    </span>
                    <span className="font-mono text-[11px] font-medium text-slate-200 tabular-nums">
                      {formatUsd(group.totalValue)}
                    </span>
                    {group.pricedCount > 0 && (
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        Paid {formatUsd(group.totalPaid)}{" "}
                        <span className={gain >= 0 ? "text-emerald-400" : "text-rose-400"}>
                          ({formatUsd(gain, true)})
                        </span>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (groupBy === "series") {
                          setSeriesFilter(group.title);
                          setArtistFilter("ALL");
                        } else {
                          setArtistFilter(group.title);
                          setSeriesFilter("ALL");
                        }
                        setGroupBy("none");
                      }}
                      className="rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-1 text-[11px] text-slate-300 hover:border-amber-500/40 hover:text-amber-300"
                    >
                      Filter
                    </button>
                    {groupBy === "series" && (
                      <button
                        type="button"
                        onClick={() => {
                          setSeriesModalFocus(group.title);
                          setSeriesModalOpen(true);
                        }}
                        className="rounded-lg border border-[#2a3347] bg-[#0f131b] px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
                      >
                        Rename
                      </button>
                    )}
                  </div>
                </div>
                {viewMode === "grid" ? (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                    {group.items.map((item) => (
                      <ReleaseCard
                        key={`${group.key}-${item.instance_id}`}
                        item={item}
                        onSelect={onSelectRelease}
                        onPrepareTransition={onPrepareTransition}
                        hideSeriesBadge={groupBy === "series"}
                      />
                    ))}
                  </div>
                ) : (
                  <ReleaseTable items={group.items} onSelect={onSelectRelease} />
                )}
              </section>
            );
          })}

          {groupedSections.hiddenSingletons > 0 && (
            <div className="text-center text-xs text-slate-400">
              <span>
                {groupedSections.hiddenSingletons} single-record{" "}
                {groupBy === "series" ? "franchise" : "artist"}
                {groupedSections.hiddenSingletons === 1 ? "" : "s"} hidden.{" "}
              </span>
              <button
                type="button"
                onClick={() => setOnlyMultiGroups(false)}
                className="font-medium text-amber-400 hover:text-amber-300"
              >
                Show all
              </button>
            </div>
          )}

          {groupedSections.otherItems.length > 0 && (
            <section className="rounded-2xl border border-[#222938] bg-[#131720]/50">
              <button
                type="button"
                onClick={() => setShowOtherBucket((cur) => !cur)}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-slate-300 hover:text-white"
              >
                <span className="flex items-center gap-2">
                  {showOtherBucket || groupedSections.visibleGroups.length === 0 ? (
                    <ChevronDown className="h-4 w-4 text-slate-500" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-slate-500" />
                  )}
                  <span>
                    {groupedSections.otherLabel} ({groupedSections.otherItems.length})
                  </span>
                </span>
                <span className="text-[11px] text-slate-500">
                  {showOtherBucket || groupedSections.visibleGroups.length === 0
                    ? "Hide"
                    : "Expand"}
                </span>
              </button>
              {(showOtherBucket || groupedSections.visibleGroups.length === 0) && (
                <div className="border-t border-[#222938] p-4">
                  {viewMode === "grid" ? (
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                      {groupedSections.otherItems.map((item) => (
                        <ReleaseCard
                          key={`other-${item.instance_id}`}
                          item={item}
                          onSelect={onSelectRelease}
                          onPrepareTransition={onPrepareTransition}
                          hideSeriesBadge={groupBy === "series"}
                        />
                      ))}
                    </div>
                  ) : (
                    <ReleaseTable items={groupedSections.otherItems} onSelect={onSelectRelease} />
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      ) : viewMode === "grid" ? (
        <div
          key={`grid-${groupBy}`}
          className={`grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 ${
            hasSwitchedGroup ? "subtab-enter" : ""
          }`}
        >
          {filtered.map((item) => (
            <ReleaseCard
              key={item.instance_id}
              item={item}
              onSelect={onSelectRelease}
              onPrepareTransition={onPrepareTransition}
            />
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
      <SeriesManagerModal
        open={seriesModalOpen}
        items={items}
        initialRenameSeries={seriesModalFocus}
        onRefresh={() => onRefresh?.()}
        onFilterSeries={(name) => {
          setSeriesFilter(name);
          setArtistFilter("ALL");
          setGroupBy("none");
        }}
        onClose={() => {
          setSeriesModalOpen(false);
          setSeriesModalFocus(null);
        }}
      />
    </div>
  );
}
