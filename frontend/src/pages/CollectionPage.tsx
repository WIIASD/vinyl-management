import {
  AlertCircle,
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpNarrowWide,
  ChevronDown,
  ChevronRight,
  Grid3x3,
  ImagePlus,
  Layers,
  List,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { CoverAuditModal } from "../components/CoverAuditModal";
import { ReleaseTable } from "../components/ReleaseTable";
import { SeriesManagerModal } from "../components/SeriesManagerModal";
import { WalnutShelfGrid } from "../components/WalnutShelfGrid";
import {
  extractCleanArtists,
  extractFormatTags,
  formatEditionStamp,
  formatUsd,
  isDiscogsNumberedFormat,
} from "../lib/format";
import { mediaTypeLabel } from "../lib/mediaType";
import { pickRandomReleaseId, rememberRandomPick } from "../lib/randomSpin";
import {
  captureShelfSnapshot,
  getGroupDirection,
  runShelfTransition,
  type ShelfTransitionHandle,
  type ShelfTransitionSnapshot,
} from "../lib/shelfTransition";
import {
  cancelPendingReleaseReveal,
  findVisibleReleaseOrigin,
} from "../lib/transitionOrigin";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { useSlidingPill } from "../lib/useSlidingPill";
import type {
  CollectionEditionFilter,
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
  editionFilter: "ALL",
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

const MOBILE_FILTERS_QUERY = "(max-width: 639px)";

function getShelfCols(): number {
  if (typeof window === "undefined") return 4;
  if (window.innerWidth < 640) return 2;
  if (window.innerWidth < 980) return 3;
  return 4;
}

function getIsMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(MOBILE_FILTERS_QUERY).matches;
  }
  return window.innerWidth < 640;
}

export function CollectionPage({
  items,
  facets,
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
    editionFilter,
    minRating,
    sortBy,
    sortDir,
    viewMode,
  } = viewState;

  const setQuery = (value: string) => {
    updateViewState((s) => ({ ...s, query: value }));
    const scrollEl = searchRef.current?.closest<HTMLElement>(".app-scroll");
    if (scrollEl && scrollEl.scrollTop > 80) {
      if (typeof scrollEl.scrollTo === "function") {
        scrollEl.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      } else {
        scrollEl.scrollTop = 0;
      }
    }
  };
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
  const setEditionFilter = (value: CollectionEditionFilter) =>
    updateViewState((s) => ({ ...s, editionFilter: value }));
  const setMinRating = (value: number) => updateViewState((s) => ({ ...s, minRating: value }));
  const setSortBy = (value: SortKey) => updateViewState((s) => ({ ...s, sortBy: value }));
  const setSortDir = (value: "asc" | "desc" | ((cur: "asc" | "desc") => "asc" | "desc")) =>
    updateViewState((s) => ({
      ...s,
      sortDir: typeof value === "function" ? value(s.sortDir) : value,
    }));
  const setViewMode = (value: "grid" | "table") =>
    updateViewState((s) => ({ ...s, viewMode: value }));

  const [shelfCols, setShelfCols] = useState<number>(() => getShelfCols());
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => getIsMobileViewport());
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [coverAuditOpen, setCoverAuditOpen] = useState(false);
  const [seriesModalOpen, setSeriesModalOpen] = useState(false);
  const [seriesModalFocus, setSeriesModalFocus] = useState<string | null>(null);
  const [tableSwitchDir, setTableSwitchDir] = useState<"left" | "right" | "none">("none");
  const [isShelfTransitioning, setIsShelfTransitioning] = useState(false);
  const searchBarRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const filterAnchorRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const shelfStageRef = useRef<HTMLDivElement>(null);
  const pendingShelfTransitionRef = useRef<ShelfTransitionSnapshot | null>(null);
  const activeShelfTransitionRef = useRef<ShelfTransitionHandle | null>(null);
  const transitionSeqRef = useRef(0);
  const isShelfTransitioningRef = useRef(false);
  const recentRandomIdsRef = useRef<number[]>([]);

  const cancelActiveShelfTransition = useCallback((unlock = true) => {
    transitionSeqRef.current += 1;
    pendingShelfTransitionRef.current = null;
    if (activeShelfTransitionRef.current) {
      const handle = activeShelfTransitionRef.current;
      activeShelfTransitionRef.current = null;
      handle.cancel();
    }
    if (unlock) {
      isShelfTransitioningRef.current = false;
      setIsShelfTransitioning(false);
    }
  }, []);

  const guardedSelectRelease = useCallback(
    (releaseId: number) => {
      if (isShelfTransitioningRef.current) return;
      onSelectRelease(releaseId);
    },
    [onSelectRelease],
  );

  const guardedPrepareTransition = useCallback(
    (origin: ReleaseTransitionOrigin) => {
      if (isShelfTransitioningRef.current) return;
      onPrepareTransition?.(origin);
    },
    [onPrepareTransition],
  );

  const handleGroupSwitch = (nextGroup: GroupMode) => {
    if (nextGroup === groupBy) return;
    cancelPendingReleaseReveal();
    const dir = getGroupDirection(groupBy, nextGroup);
    if (viewMode === "grid" && !loading && !prefersReducedMotion() && shelfStageRef.current) {
      const snap = captureShelfSnapshot(shelfStageRef.current, dir);
      cancelActiveShelfTransition(false);
      if (snap) {
        pendingShelfTransitionRef.current = snap;
        isShelfTransitioningRef.current = true;
        setIsShelfTransitioning(true);
      } else {
        isShelfTransitioningRef.current = false;
        setIsShelfTransitioning(false);
      }
    } else {
      cancelActiveShelfTransition(true);
      if (viewMode === "table") {
        setTableSwitchDir(dir === 1 ? "right" : "left");
      }
    }
    setGroupBy(nextGroup);
    setShowOtherBucket(false);
  };

  useEffect(
    () => () => {
      cancelPendingReleaseReveal();
      cancelActiveShelfTransition(false);
    },
    [cancelActiveShelfTransition],
  );

  const {
    containerRef: groupPillRef,
    setItemRef: setGroupItemRef,
    pill: groupPill,
  } = useSlidingPill<GroupMode>(groupBy, [mobileSearchOpen]);

  useEffect(() => {
    const syncViewport = () => {
      setShelfCols(getShelfCols());
      setIsMobileViewport(getIsMobileViewport());
    };
    syncViewport();
    window.addEventListener("resize", syncViewport);
    const mq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(MOBILE_FILTERS_QUERY)
        : null;
    if (mq?.addEventListener) {
      mq.addEventListener("change", syncViewport);
    }
    return () => {
      window.removeEventListener("resize", syncViewport);
      if (mq?.removeEventListener) {
        mq.removeEventListener("change", syncViewport);
      }
    };
  }, []);

  const openMobileSearch = useCallback(() => {
    setMobileSearchOpen(true);
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }, []);

  const closeFilters = useCallback((restoreFocus = false) => {
    setFilterOpen(false);
    if (restoreFocus) {
      filterButtonRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (!filterOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        (filterAnchorRef.current && filterAnchorRef.current.contains(target)) ||
        (filterPanelRef.current && filterPanelRef.current.contains(target))
      ) {
        return;
      }
      setFilterOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeFilters(true);
    };
    document.addEventListener("click", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [filterOpen, closeFilters]);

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
        setMobileSearchOpen(true);
        searchRef.current?.focus();
        window.requestAnimationFrame(() => searchRef.current?.focus());
      } else if (
        e.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA" &&
        document.activeElement?.tagName !== "SELECT"
      ) {
        e.preventDefault();
        setMobileSearchOpen(true);
        searchRef.current?.focus();
        window.requestAnimationFrame(() => searchRef.current?.focus());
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
      if (
        editionFilter === "NUMBERED" &&
        !item.edition &&
        !isDiscogsNumberedFormat(item.formats)
      ) {
        return false;
      }
      if (editionFilter === "TRACKED" && !item.edition) {
        return false;
      }
      if (
        editionFilter === "NEEDS_NUMBER" &&
        (!isDiscogsNumberedFormat(item.formats) || Boolean(item.edition))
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
          formatEditionStamp(item.edition) || "",
          item.edition?.edition_number || "",
          item.edition?.edition_total ? String(item.edition.edition_total) : "",
          item.edition?.edition_note || "",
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
    editionFilter,
    minRating,
    sortBy,
    sortDir,
  ]);

  const handleRandomSpin = useCallback(() => {
    if (isShelfTransitioningRef.current || filtered.length === 0) return;
    const pickedId = pickRandomReleaseId(
      filtered.map((r) => r.release_id),
      recentRandomIdsRef.current,
    );
    if (pickedId === null) return;
    recentRandomIdsRef.current = rememberRandomPick(recentRandomIdsRef.current, pickedId);
    if (onPrepareTransition) {
      const scrollEl = shelfStageRef.current?.closest<HTMLElement>(".app-scroll") ?? null;
      const origin = findVisibleReleaseOrigin(pickedId, shelfStageRef.current, scrollEl);
      if (origin) {
        onPrepareTransition(origin);
      }
    }
    onSelectRelease(pickedId);
  }, [filtered, onPrepareTransition, onSelectRelease]);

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

  const activeFilterCount =
    (styleFilter !== "ALL" ? 1 : 0) +
    (genreFilter !== "ALL" ? 1 : 0) +
    (retailerFilter !== "ALL" ? 1 : 0) +
    (formatFilter !== "ALL" ? 1 : 0) +
    (seriesFilter !== "ALL" ? 1 : 0) +
    (artistFilter !== "ALL" ? 1 : 0) +
    (mediaTypeFilter !== "ALL" ? 1 : 0) +
    (purchaseFilter !== "ALL" ? 1 : 0) +
    (editionFilter !== "ALL" ? 1 : 0) +
    (minRating > 0 ? 1 : 0) +
    (sortBy !== "date_added" || sortDir !== "desc" ? 1 : 0);

  const hasActiveFilters = query.trim() !== "" || activeFilterCount > 0;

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

  useLayoutEffect(() => {
    if (pendingShelfTransitionRef.current && shelfStageRef.current) {
      const snap = pendingShelfTransitionRef.current;
      pendingShelfTransitionRef.current = null;
      const seq = ++transitionSeqRef.current;
      activeShelfTransitionRef.current = runShelfTransition(
        shelfStageRef.current,
        snap,
        () => {
          if (transitionSeqRef.current === seq) {
            activeShelfTransitionRef.current = null;
            isShelfTransitioningRef.current = false;
            setIsShelfTransitioning(false);
          }
        },
      );
      return;
    }
    if (activeShelfTransitionRef.current) {
      cancelActiveShelfTransition(true);
    }
  }, [
    groupBy,
    viewMode,
    filtered,
    groupedSections,
    shelfCols,
    mediaTypeFilter,
    onlyMultiGroups,
    cancelActiveShelfTransition,
  ]);

  const selectCls =
    "w-full min-w-0 rounded-[2px] border border-[rgba(242,236,225,0.13)] bg-[#15120f] px-2.5 py-1.5 text-[11.5px] text-[#f2ece1] focus:border-[#d6a054] focus:outline-none";

  const filterDialogNode = (
    <div
      ref={filterPanelRef}
      role="dialog"
      aria-label="Filter and sort collection"
      aria-modal={isMobileViewport && filterOpen ? true : undefined}
      onClick={(e) => e.stopPropagation()}
      className={`filter-popover ${filterOpen ? "is-open" : ""}`}
    >
      <div className="filter-popover-header">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-[#f2ece1]">
          Filters &amp; Sort
        </span>
        <button
          type="button"
          aria-label="Close filters"
          onClick={() => closeFilters(true)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[2px] border border-[rgba(242,236,225,0.13)] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="filter-popover-body">
        {groupBy === "none" && topStyles.length > 0 && (
          <div>
            <div className="mb-2 font-mono text-[9.5px] uppercase tracking-[0.1em] text-[#796d5e]">
              Style
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setStyleFilter("ALL")}
                className={`rounded-[2px] border px-2 py-0.5 text-[11.5px] transition ${
                  styleFilter === "ALL"
                    ? "border-[#d6a054] bg-[#d6a054] font-medium text-[#161310]"
                    : "border-[rgba(242,236,225,0.13)] text-[#a39686] hover:text-[#f2ece1]"
                }`}
              >
                All Styles
              </button>
              {topStyles.map((style) => (
                <button
                  key={style}
                  type="button"
                  onClick={() => setStyleFilter((cur) => (cur === style ? "ALL" : style))}
                  className={`rounded-[2px] border px-2 py-0.5 text-[11.5px] transition ${
                    styleFilter === style
                      ? "border-[#d6a054] bg-[#d6a054] font-medium text-[#161310]"
                      : "border-[rgba(242,236,225,0.13)] text-[#a39686] hover:text-[#f2ece1]"
                  }`}
                >
                  {style}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Franchise
            </div>
            <select
              aria-label="Filter by franchise"
              value={seriesFilter}
              onChange={(e) => setSeriesFilter(e.target.value)}
              className={selectCls}
            >
              <option value="ALL">All Franchises</option>
              <option value="__UNTAGGED__">Standalone / Untagged</option>
              {seriesCounts.map(([name, count]) => (
                <option key={name} value={name}>
                  {name} ({count})
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Artist
            </div>
            <select
              aria-label="Filter by artist"
              value={artistFilter}
              onChange={(e) => setArtistFilter(e.target.value)}
              className={selectCls}
            >
              <option value="ALL">All Artists</option>
              {artistCounts.map((entry) => (
                <option key={entry.display} value={entry.display}>
                  {entry.display} ({entry.count})
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Genre
            </div>
            <select
              aria-label="Filter by genre"
              value={genreFilter}
              onChange={(e) => setGenreFilter(e.target.value)}
              className={selectCls}
            >
              <option value="ALL">All Genres</option>
              {facets.genres.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Format
            </div>
            <select
              aria-label="Filter by format"
              value={formatFilter}
              onChange={(e) => setFormatFilter(e.target.value)}
              className={selectCls}
            >
              <option value="ALL">All Formats</option>
              {facets.formats.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Retailer
            </div>
            <select
              aria-label="Filter by retailer"
              value={retailerFilter}
              onChange={(e) => setRetailerFilter(e.target.value)}
              className={selectCls}
            >
              <option value="ALL">All Retailers</option>
              {facets.retailers.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Rating
            </div>
            <select
              aria-label="Filter by rating"
              value={minRating}
              onChange={(e) => setMinRating(Number(e.target.value))}
              className={selectCls}
            >
              <option value={0}>Any Rating</option>
              <option value={5}>5 Stars</option>
              <option value={4}>4+ Stars</option>
              <option value={3}>3+ Stars</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Purchase Status
            </div>
            <select
              aria-label="Filter by purchase status"
              value={purchaseFilter}
              onChange={(e) =>
                setPurchaseFilter(e.target.value as CollectionPurchaseFilter)
              }
              className={selectCls}
            >
              <option value="ALL">All Purchase Status</option>
              <option value="PRICED">Has Purchase Data</option>
              <option value="MISSING">Missing Purchase Data</option>
              <option value="MISSING_RECEIPT">Missing Receipt</option>
              <option value="HAS_RECEIPT">Has Archived Receipt</option>
              <option value="NO_RECEIPT">No Receipt (In-Person)</option>
              <option value="MISSING_DATE">Missing Purchase Date</option>
            </select>
          </div>
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Edition
            </div>
            <select
              aria-label="Filter by edition"
              value={editionFilter}
              onChange={(e) =>
                setEditionFilter(e.target.value as CollectionEditionFilter)
              }
              className={selectCls}
            >
              <option value="ALL">All Editions</option>
              <option value="NUMBERED">Numbered Editions</option>
              <option value="TRACKED">Tracked Copy #</option>
              <option value="NEEDS_NUMBER">Numbered (Missing #)</option>
            </select>
          </div>
        </div>

        <div className="min-w-0">
          <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
            Sort Order
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <select
              aria-label="Sort by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className={`${selectCls} flex-1`}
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
              className="shrink-0 rounded-[2px] border border-[rgba(242,236,225,0.13)] bg-[#15120f] p-1.5 text-[#a39686] hover:border-[#d6a054]/50 hover:text-[#d6a054]"
            >
              {sortDir === "asc" ? (
                <ArrowUpNarrowWide className="h-3.5 w-3.5" />
              ) : (
                <ArrowDownWideNarrow className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>

      <div className="filter-popover-footer font-mono text-[10px] text-[#796d5e] tabular-nums">
        <span>
          {filtered.length} / {items.length} shown
        </span>
        <div className="flex items-center gap-3">
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="uppercase tracking-[0.07em] text-[#d6a054] hover:text-[#f2ece1]"
            >
              Clear filters
            </button>
          )}
          <button
            type="button"
            onClick={() => closeFilters(true)}
            className="filter-popover-done rounded-[2px] bg-[#d6a054] px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[#161310] hover:bg-[#e1ae64]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Compact editorial utility bar (sticky for instant search while browsing) */}
      <div
        data-testid="collection-utility-bar"
        className="sticky-utility-bar sticky top-0 z-10 -mx-4 -mt-3 flex flex-col gap-2 border-b border-[rgba(242,236,225,0.10)] px-4 pb-2 pt-2 sm:-mx-9 sm:-mt-5 sm:gap-2.5 sm:px-9 sm:pb-2.5 sm:pt-4 md:flex-row md:items-center md:justify-between md:gap-5"
      >
        <div
          ref={searchBarRef}
          data-testid="collection-search-box"
          className={`${
            mobileSearchOpen ? "flex" : "hidden sm:flex"
          } h-[28px] flex-none items-center gap-2 border-b border-transparent transition focus-within:border-[#d6a054]/55 sm:h-auto sm:flex-1 sm:py-0.5 md:max-w-[340px]`}
        >
          <button
            type="button"
            onClick={() => setMobileSearchOpen(false)}
            aria-label="Close search"
            title="Close search"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] text-[#a39686] transition hover:text-[#f2ece1] sm:hidden"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <Search className="h-3.5 w-3.5 shrink-0 text-[#796d5e]" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.currentTarget.blur();
                setMobileSearchOpen(false);
              }
            }}
            onBlur={(e) => {
              if (
                mobileSearchOpen &&
                query.trim() === "" &&
                !searchBarRef.current?.contains(e.relatedTarget as Node | null)
              ) {
                setMobileSearchOpen(false);
              }
            }}
            placeholder="Search title, artist, label, catalog #, track, or notes... (/ or ⌘K)"
            className="w-full bg-transparent text-[13px] text-[#f2ece1] placeholder:text-[#796d5e] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
              aria-label="Clear search"
              className="text-[#796d5e] hover:text-[#f2ece1]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div
          className={`${
            mobileSearchOpen ? "hidden sm:flex" : "flex"
          } flex-wrap items-center justify-between gap-x-1.5 gap-y-2 sm:gap-3 md:justify-end md:gap-5`}
        >
          {/* Sliding brass underline group switcher */}
          <div ref={groupPillRef} className="relative flex items-center gap-2 sm:gap-4">
            {groupPill.width > 0 && (
              <span
                aria-hidden="true"
                data-testid="collection-group-pill"
                className="nav-pill-indicator pointer-events-none absolute -bottom-[3px] left-0 h-[1.5px] bg-[#d6a054]"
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
                { value: "none", label: "All", prefix: null, text: "All" },
                { value: "series", label: "By Franchise", prefix: "By ", text: "Franchise" },
                { value: "artist", label: "By Artist", prefix: "By ", text: "Artist" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                ref={setGroupItemRef(opt.value)}
                type="button"
                aria-label={opt.label}
                onClick={() => handleGroupSwitch(opt.value)}
                className={`relative z-10 whitespace-nowrap py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] transition active:scale-[0.97] sm:text-[10.5px] sm:tracking-[0.08em] ${
                  groupBy === opt.value
                    ? "text-[#f2ece1]"
                    : "text-[#796d5e] hover:text-[#d8ccb9]"
                }`}
              >
                {opt.prefix && <span className="hidden sm:inline">{opt.prefix}</span>}
                {opt.text}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 sm:gap-2">
            <button
              type="button"
              onClick={openMobileSearch}
              aria-label={
                query.trim() ? `Search (active: ${query.trim()})` : "Search collection"
              }
              title={query.trim() ? `Search: ${query.trim()}` : "Search collection"}
              className={`relative inline-flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[2px] border p-0 transition active:scale-[0.97] sm:hidden ${
                query.trim()
                  ? "border-[#d6a054]/55 bg-[#d6a054]/10 text-[#d6a054]"
                  : "border-[rgba(242,236,225,0.13)] text-[#a39686] hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
              }`}
            >
              <Search className="h-3.5 w-3.5" />
              {query.trim() && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-[2px] bg-[#d6a054]"
                />
              )}
            </button>

            <div className="flex items-center rounded-[2px] border border-[rgba(242,236,225,0.13)]">
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                aria-label="Grid view"
                className={`p-1.5 transition ${
                  viewMode === "grid"
                    ? "bg-[#d6a054]/15 text-[#d6a054]"
                    : "text-[#796d5e] hover:text-[#f2ece1]"
                }`}
              >
                <Grid3x3 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("table")}
                aria-label="Table view"
                className={`border-l border-[rgba(242,236,225,0.13)] p-1.5 transition ${
                  viewMode === "table"
                    ? "bg-[#d6a054]/15 text-[#d6a054]"
                    : "text-[#796d5e] hover:text-[#f2ece1]"
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              disabled={filtered.length === 0 || isShelfTransitioning}
              onClick={handleRandomSpin}
              aria-label="Random spin"
              title={hasActiveFilters ? "Random spin from filtered records" : "Random spin"}
              className="inline-flex h-[28px] w-[28px] items-center justify-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.13)] p-0 font-mono text-[10px] uppercase tracking-[0.08em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 sm:h-auto sm:w-auto sm:px-2.5 sm:py-1"
            >
              <Shuffle className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
              <span className="hidden sm:inline lg:hidden">Spin</span>
              <span className="hidden lg:inline">Random Spin</span>
            </button>

            <button
              type="button"
              aria-label="Franchises"
              title={taggedCount > 0 ? `Franchises (${taggedCount} tagged)` : "Manage franchises"}
              onClick={() => {
                setSeriesModalFocus(null);
                setSeriesModalOpen(true);
              }}
              className="relative inline-flex h-[28px] w-[28px] items-center justify-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.13)] p-0 font-mono text-[10px] uppercase tracking-[0.07em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1] sm:h-auto sm:w-auto sm:px-2.5 sm:py-1"
            >
              <Layers className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
              <span className="hidden sm:inline">Franchises</span>
              {taggedCount > 0 ? (
                <span className="hidden text-[#d6a054] tabular-nums sm:inline">{taggedCount}</span>
              ) : (
                <span className="absolute -right-1 -top-1 rounded-[2px] bg-[#d6a054] px-1 py-px text-[9px] font-semibold leading-none text-[#161310] sm:static">
                  AI
                </span>
              )}
            </button>

            <button
              type="button"
              aria-label={flaggedCoversCount > 0 ? `Covers (${flaggedCoversCount} flagged)` : "Covers"}
              title="Cover audit"
              onClick={() => setCoverAuditOpen(true)}
              className="relative inline-flex h-[28px] w-[28px] items-center justify-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.13)] p-0 font-mono text-[10px] uppercase tracking-[0.07em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1] sm:h-auto sm:w-auto sm:px-2.5 sm:py-1"
            >
              <ImagePlus className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
              <span className="hidden sm:inline">Covers</span>
              {flaggedCoversCount > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute -right-1 -top-1 rounded-[2px] bg-[#d6a054] px-1 py-px text-[9px] font-semibold leading-none text-[#161310] tabular-nums sm:static"
                >
                  {flaggedCoversCount}
                </span>
              )}
            </button>

            {/* Collapsible #1d1915 Filters Popover (mounted for keyboard & a11y testability) */}
            <div ref={filterAnchorRef} className="relative">
              <button
                ref={filterButtonRef}
                type="button"
                aria-label={
                  activeFilterCount > 0 ? `Filters (${activeFilterCount} active)` : "Filters"
                }
                title="Filters & sort"
                aria-expanded={filterOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setFilterOpen((cur) => !cur);
                }}
                className={`relative inline-flex h-[28px] w-[28px] items-center justify-center gap-1.5 rounded-[2px] border p-0 font-mono text-[10px] uppercase tracking-[0.08em] transition sm:h-auto sm:w-auto sm:px-2.5 sm:py-1 ${
                  filterOpen
                    ? "border-[#d6a054]/55 bg-[#d6a054]/10 text-[#f2ece1]"
                    : "border-[rgba(242,236,225,0.13)] text-[#a39686] hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                <span className="hidden sm:inline">Filters</span>
                {activeFilterCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -right-1 -top-1 rounded-[2px] bg-[#d6a054] px-1 py-px text-[9px] font-semibold leading-none text-[#161310] tabular-nums sm:static"
                  >
                    {activeFilterCount}
                  </span>
                )}
              </button>

              {isMobileViewport && typeof document !== "undefined"
                ? createPortal(
                    <>
                      <div
                        aria-hidden="true"
                        data-testid="filter-popover-backdrop"
                        onClick={() => closeFilters(false)}
                        className={`filter-popover-backdrop ${filterOpen ? "is-open" : ""}`}
                      />
                      {filterDialogNode}
                    </>,
                    document.body,
                  )
                : filterDialogNode}
            </div>
          </div>
        </div>
      </div>

      {/* Quiet Purchase Inbox Banner */}
      {inboxCount > 0 && (
        <button
          type="button"
          onClick={onOpenInbox}
          className="flex w-full flex-wrap items-center justify-between gap-3 rounded-[2px] border border-[#d6a054]/30 border-l-2 border-l-[#d6a054] bg-[#d6a054]/[0.06] px-4 py-2.5 text-left transition hover:bg-[#d6a054]/[0.10]"
        >
          <div className="flex items-center gap-2.5 text-xs text-[#f2ece1]">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#d6a054]" />
            <span>
              {inboxCount} record{inboxCount === 1 ? "" : "s"} need purchase details
            </span>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#d6a054]">
            Review Inbox →
          </span>
        </button>
      )}

      <div
        ref={shelfStageRef}
        data-testid="collection-shelf-stage"
        data-shelf-transitioning={isShelfTransitioning ? "true" : "false"}
        className={`relative space-y-6 ${isShelfTransitioning ? "shelf-stage-transitioning" : ""}`}
      >
        {/* Contextual Franchise / Artist sub-filter strip */}
        {(groupBy === "series" || groupBy === "artist") && (
          <div key={`pills-${groupBy}`} className="shelf-subfilter-bar flex flex-wrap items-center gap-1.5">
            {groupBy === "series" &&
              MEDIA_TYPE_PILLS.map((pill) => (
                <button
                  key={pill.value}
                  type="button"
                  onClick={() => setMediaTypeFilter(pill.value)}
                  className={`rounded-[2px] border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.06em] transition ${
                    mediaTypeFilter === pill.value
                      ? "border-[#d6a054] bg-[#d6a054] font-semibold text-[#161310]"
                      : "border-[rgba(242,236,225,0.13)] text-[#a39686] hover:text-[#f2ece1]"
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            {groupedSections.hasMultiGroup && totalSingletonGroups > 0 && (
              <button
                type="button"
                onClick={() => setOnlyMultiGroups((cur) => !cur)}
                className={`rounded-[2px] border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.06em] transition ${
                  onlyMultiGroups
                    ? "border-[rgba(242,236,225,0.13)] text-[#a39686] hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
                    : "border-[#d6a054]/45 bg-[#d6a054]/12 text-[#d6a054]"
                }`}
              >
                {onlyMultiGroups
                  ? `Include 1-Record (${totalSingletonGroups})`
                  : "2+ Records Only"}
              </button>
            )}
          </div>
        )}

        {/* Results */}
        {loading ? (
          <div className="py-24 text-center font-serif italic text-base text-[#a39686]">
            Loading shelves…
          </div>
        ) : filtered.length === 0 ? (
          <div className="shelf-empty-state border-b border-[rgba(242,236,225,0.08)] py-16 text-center">
            <p className="font-serif text-xl text-[#f2ece1]">No matching pressings</p>
            <p className="mt-1 text-xs text-[#a39686]">
              Try clearing your search or active filter selection.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 rounded-[2px] bg-[#d6a054] px-4 py-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#161310]"
              >
                Reset filters
              </button>
            )}
          </div>
        ) : groupBy === "series" && taggedCount === 0 ? (
          <div className="shelf-empty-state border-b border-[rgba(242,236,225,0.08)] py-16 text-center">
            <Sparkles className="mx-auto h-6 w-6 text-[#d6a054]" />
            <p className="mt-3 font-serif text-xl text-[#f2ece1]">No franchises tagged yet</p>
            <p className="mt-1 text-xs text-[#a39686]">
              Let AI group your soundtracks, theme singles, and series albums together, or tag them
              manually.
            </p>
            <button
              type="button"
              onClick={() => {
                setSeriesModalFocus(null);
                setSeriesModalOpen(true);
              }}
              className="mt-4 inline-flex items-center gap-1.5 rounded-[2px] bg-[#d6a054] px-4 py-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#161310]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Auto-Tag Franchises with AI
            </button>
          </div>
        ) : groupBy !== "none" ? (
          <div
            key={`results-${groupBy}`}
            className={`space-y-9 ${
              viewMode === "table"
                ? tableSwitchDir === "right"
                  ? "subtab-enter-right"
                  : tableSwitchDir === "left"
                    ? "subtab-enter-left"
                    : ""
                : ""
            }`}
          >
            {groupedSections.visibleGroups.map((group) => {
              const gain = group.totalValue - group.totalPaid;
              return (
                <section key={group.key} className="space-y-4">
                  <div className="shelf-section-header flex flex-wrap items-baseline justify-between gap-2 border-b border-[rgba(242,236,225,0.13)] pb-2">
                    <div className="flex flex-wrap items-baseline gap-3">
                      <h3 className="font-serif text-[20px] font-medium text-[#f2ece1]">
                        {group.title}
                      </h3>
                      {group.mediaType && (
                        <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#d6a054]">
                          {mediaTypeLabel(group.mediaType)}
                        </span>
                      )}
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#796d5e] tabular-nums">
                        {group.items.length} record{group.items.length === 1 ? "" : "s"} ·{" "}
                        {formatUsd(group.totalValue)}
                      </span>
                      {group.pricedCount > 0 && (
                        <span
                          className={`font-mono text-[10px] tabular-nums ${
                            gain >= 0 ? "text-[#85c299]" : "text-[#d98276]"
                          }`}
                        >
                          {formatUsd(gain, true)}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.07em]">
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
                        className="text-[#a39686] hover:text-[#d6a054]"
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
                          className="text-[#a39686] hover:text-[#d6a054]"
                        >
                          Rename
                        </button>
                      )}
                    </div>
                  </div>
                  {viewMode === "grid" ? (
                    <WalnutShelfGrid
                      items={group.items}
                      cols={shelfCols}
                      onSelect={guardedSelectRelease}
                      onPrepareTransition={onPrepareTransition ? guardedPrepareTransition : undefined}
                      interactionLocked={isShelfTransitioning}
                    />
                  ) : (
                    <ReleaseTable
                      items={group.items}
                      onSelect={guardedSelectRelease}
                      onPrepareTransition={onPrepareTransition ? guardedPrepareTransition : undefined}
                      interactionLocked={isShelfTransitioning}
                    />
                  )}
                </section>
              );
            })}

            {groupedSections.hiddenSingletons > 0 && (
              <div className="shelf-footer-block text-center font-mono text-[10.5px] text-[#a39686]">
                <span>
                  {groupedSections.hiddenSingletons} single-record{" "}
                  {groupBy === "series" ? "franchise" : "artist"}
                  {groupedSections.hiddenSingletons === 1 ? "" : "s"} hidden.{" "}
                </span>
                <button
                  type="button"
                  onClick={() => setOnlyMultiGroups(false)}
                  className="uppercase tracking-[0.07em] text-[#d6a054] hover:text-[#f2ece1]"
                >
                  Show all
                </button>
              </div>
            )}

            {groupedSections.otherItems.length > 0 && (
              <section className="shelf-footer-block border-t border-[rgba(242,236,225,0.08)] pt-4">
                <button
                  type="button"
                  onClick={() => setShowOtherBucket((cur) => !cur)}
                  className="flex w-full items-center justify-between py-2 text-left text-xs text-[#a39686] transition hover:text-[#f2ece1]"
                >
                  <span className="flex items-center gap-2 font-serif text-[17px]">
                    {showOtherBucket || groupedSections.visibleGroups.length === 0 ? (
                      <ChevronDown className="h-4 w-4 text-[#796d5e]" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-[#796d5e]" />
                    )}
                    <span>
                      {groupedSections.otherLabel} ({groupedSections.otherItems.length})
                    </span>
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#796d5e]">
                    {showOtherBucket || groupedSections.visibleGroups.length === 0
                      ? "Hide"
                      : "Expand"}
                  </span>
                </button>
                {(showOtherBucket || groupedSections.visibleGroups.length === 0) && (
                  <div className="pt-4">
                    {viewMode === "grid" ? (
                      <WalnutShelfGrid
                        items={groupedSections.otherItems}
                        cols={shelfCols}
                        onSelect={guardedSelectRelease}
                        onPrepareTransition={onPrepareTransition ? guardedPrepareTransition : undefined}
                        interactionLocked={isShelfTransitioning}
                      />
                    ) : (
                      <ReleaseTable
                        items={groupedSections.otherItems}
                        onSelect={guardedSelectRelease}
                        onPrepareTransition={onPrepareTransition ? guardedPrepareTransition : undefined}
                        interactionLocked={isShelfTransitioning}
                      />
                    )}
                  </div>
                )}
              </section>
            )}
          </div>
        ) : viewMode === "grid" ? (
          <div key={`grid-${groupBy}`}>
            <WalnutShelfGrid
              items={filtered}
              cols={shelfCols}
              onSelect={guardedSelectRelease}
              onPrepareTransition={onPrepareTransition ? guardedPrepareTransition : undefined}
              interactionLocked={isShelfTransitioning}
            />
          </div>
        ) : (
          <div
            key={`table-${groupBy}`}
            className={
              tableSwitchDir === "right"
                ? "subtab-enter-right"
                : tableSwitchDir === "left"
                  ? "subtab-enter-left"
                  : ""
            }
          >
            <ReleaseTable
              items={filtered}
              onSelect={guardedSelectRelease}
              onPrepareTransition={onPrepareTransition ? guardedPrepareTransition : undefined}
              interactionLocked={isShelfTransitioning}
            />
          </div>
        )}
      </div>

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
