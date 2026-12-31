import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Grid3x3,
  ImagePlus,
  Layers,
  List,
  RefreshCw,
  Search,
  Settings,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CoverAuditModal } from "../components/CoverAuditModal";
import { MultiSelectFilter } from "../components/MultiSelectFilter";
import { OverlayModal } from "../components/OverlayPrimitives";
import { ReleaseTable } from "../components/ReleaseTable";
import { SeriesManagerModal } from "../components/SeriesManagerModal";
import { ShelfSortControls } from "../components/ShelfSortControls";
import { WalnutShelfGrid } from "../components/WalnutShelfGrid";
import { mergeIdenticalArtistGroups } from "../lib/artistGroups";
import { withCoverWidth } from "../lib/coverUrl";
import {
  countMediaTypes,
  extractCleanArtists,
  extractFormatTags,
  extractMediaTypes,
  formatEditionStamp,
  formatUsd,
  isDiscogsNumberedFormat,
} from "../lib/format";
import { mediaTypeLabel } from "../lib/mediaType";
import { isNonVinylRelease } from "../lib/media";
import { pickRandomReleaseId, rememberRandomPick } from "../lib/randomSpin";
import {
  ARTIST_SORT_FIELDS,
  compareAlphabetically,
  compareArtistGroups,
  readShelfSort,
  toArtistSortNames,
} from "../lib/shelfSort";
import { GROUP_MODES, VIEW_MODES, readViewPref, saveViewPref } from "../lib/viewPrefs";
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
import { api } from "../lib/api";
import type { ShowcaseStatusResponse } from "../showcaseTypes";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { useSlidingPill } from "../lib/useSlidingPill";
import { inferShelfScale } from "../lib/vinylPressing";
import type {
  CollectionEditionFilter,
  CollectionFacets,
  CollectionGroupMode,
  CollectionPurchaseFilter,
  CollectionSortKey,
  CollectionViewState,
  JobType,
  PortfolioStats,
  ReleaseSummary,
  ReleaseTransitionOrigin,
  SeriesMediaType,
  SyncStatus,
} from "../types";

export const DEFAULT_COLLECTION_VIEW_STATE: CollectionViewState = {
  query: "",
  styleFilter: [],
  genreFilter: [],
  retailerFilter: [],
  formatFilter: [],
  mediumFilter: [],
  seriesFilter: [],
  artistFilter: [],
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
  /** Artist name -> MusicBrainz sort name, for "Last name" sorting. */
  artistSortNames?: Record<string, string>;
  stats: PortfolioStats | null;
  inboxCount: number;
  loading: boolean;
  archiveTitle?: string;
  syncStatus?: SyncStatus | null;
  readOnly?: boolean;
  onTriggerSync?: (jobType: JobType) => void;
  onOpenSettings?: () => void;
  viewState?: CollectionViewState;
  onViewStateChange?: (updater: (prev: CollectionViewState) => CollectionViewState) => void;
  onVisibleOrderChange?: (releaseIds: number[]) => void;
  externalFilter?: { kind: "series" | "artist"; value: string; seq: number } | null;
  onSelectRelease: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  onOpenInbox: () => void;
  onRefresh?: () => void;
  sandboxReplaceEmpty?: boolean;
  onOpenSandboxDrawer?: () => void;
}

const SORT_STORAGE_KEY = "vinyl-archive:collection-sort:v1";
const ARTIST_SORT_KEY = "vinyl-archive:collection-artist-sort:v1";
const VIEW_MODE_KEY = "vinyl-archive:collection-view-mode:v1";
const GROUP_BY_KEY = "vinyl-archive:collection-group-by:v1";
const SORT_FIELDS: Record<CollectionSortKey, string> = {
  date_added: "Recently Added",
  title: "Title",
  artist: "Artist",
  artist_last_name: "Artist Last Name",
  year: "Release Year",
  paid: "Price Paid",
  value: "Market Value",
  gain_usd: "Gain ($)",
  gain_pct: "Gain (%)",
  rating: "Rating",
};

export function initialCollectionViewState(): CollectionViewState {
  return {
    ...DEFAULT_COLLECTION_VIEW_STATE,
    ...readShelfSort(SORT_STORAGE_KEY, SORT_FIELDS, "date_added"),
    viewMode: readViewPref(VIEW_MODE_KEY, VIEW_MODES, "grid"),
    groupBy: readViewPref(GROUP_BY_KEY, GROUP_MODES, "none"),
  };
}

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

const formatShelfCoverSrc = (url: string | null) => withCoverWidth(url, 512);
const formatTableCoverSrc = (url: string | null) => withCoverWidth(url, 160);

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

function areCollectionPagePropsEqual(
  prev: CollectionPageProps,
  next: CollectionPageProps,
): boolean {
  const bothPopulated = prev.items.length > 0 && next.items.length > 0;
  const keys = new Set([
    ...Object.keys(prev),
    ...Object.keys(next),
  ]) as Set<keyof CollectionPageProps>;
  for (const key of keys) {
    if (key === "stats") continue;
    // syncStatus is only rendered in the empty-collection onboarding checklist.
    if (key === "syncStatus" && bothPopulated) continue;
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
}

export const CollectionPage = memo(function CollectionPage({
  items,
  facets,
  artistSortNames: artistSortNameRecord,
  inboxCount,
  loading,
  archiveTitle = "Vinyl Archive",
  syncStatus = null,
  readOnly = false,
  onTriggerSync,
  onOpenSettings,
  viewState: controlledViewState,
  onViewStateChange,
  onVisibleOrderChange,
  externalFilter = null,
  onSelectRelease,
  onPrepareTransition,
  onOpenInbox,
  onRefresh,
  sandboxReplaceEmpty = false,
  onOpenSandboxDrawer,
}: CollectionPageProps) {
  const [localViewState, setLocalViewState] = useState<CollectionViewState>(
    initialCollectionViewState,
  );
  const viewState = controlledViewState ?? localViewState;
  const [artistSort, setArtistSort] = useState(() =>
    readShelfSort(ARTIST_SORT_KEY, ARTIST_SORT_FIELDS, "last_name"),
  );
  const artistSortNames = useMemo(
    () => toArtistSortNames(artistSortNameRecord),
    [artistSortNameRecord],
  );
  const updateViewState = onViewStateChange ?? setLocalViewState;

  const {
    query,
    styleFilter,
    genreFilter,
    retailerFilter,
    formatFilter,
    mediumFilter,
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
  const setStyleFilter = useCallback(
    (value: string[] | ((cur: string[]) => string[])) =>
      updateViewState((s) => ({
        ...s,
        styleFilter: typeof value === "function" ? value(s.styleFilter) : value,
      })),
    [updateViewState],
  );
  const setGenreFilter = useCallback(
    (value: string[]) => updateViewState((s) => ({ ...s, genreFilter: value })),
    [updateViewState],
  );
  const setRetailerFilter = useCallback(
    (value: string[]) => updateViewState((s) => ({ ...s, retailerFilter: value })),
    [updateViewState],
  );
  const setFormatFilter = useCallback(
    (value: string[]) => updateViewState((s) => ({ ...s, formatFilter: value })),
    [updateViewState],
  );
  const setMediumFilter = useCallback(
    (value: string[]) => updateViewState((s) => ({ ...s, mediumFilter: value })),
    [updateViewState],
  );
  const setSeriesFilter = useCallback(
    (value: string[]) => updateViewState((s) => ({ ...s, seriesFilter: value })),
    [updateViewState],
  );
  const setArtistFilter = useCallback(
    (value: string[]) => updateViewState((s) => ({ ...s, artistFilter: value })),
    [updateViewState],
  );
  const setMediaTypeFilter = useCallback(
    (value: "ALL" | SeriesMediaType) => updateViewState((s) => ({ ...s, mediaTypeFilter: value })),
    [updateViewState],
  );
  const setGroupBy = useCallback(
    (value: GroupMode) => updateViewState((s) => ({ ...s, groupBy: value })),
    [updateViewState],
  );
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
  const setViewMode = (value: "grid" | "table") => {
    saveViewPref(VIEW_MODE_KEY, value);
    updateViewState((s) => ({ ...s, viewMode: value }));
  };

  const [shelfCols, setShelfCols] = useState<number>(() => getShelfCols());
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => getIsMobileViewport());
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [coverAuditOpen, setCoverAuditOpen] = useState(false);
  const [seriesModalOpen, setSeriesModalOpen] = useState(false);
  const [seriesModalFocus, setSeriesModalFocus] = useState<string | null>(null);
  const [showcaseStatus, setShowcaseStatus] = useState<ShowcaseStatusResponse | null>(null);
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
  const scrollResetPendingRef = useRef(false);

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
    saveViewPref(GROUP_BY_KEY, nextGroup);
    if (nextGroup === groupBy) return;
    cancelPendingReleaseReveal();
    scrollResetPendingRef.current = true;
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
      seriesFilter: externalFilter.kind === "series" ? [externalFilter.value] : [],
      artistFilter: externalFilter.kind === "artist" ? [externalFilter.value] : [],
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

  const styleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of items) {
      for (const s of r.styles) counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);

  const mediumCounts = useMemo(() => countMediaTypes(items), [items]);
  const hasNonVinyl = useMemo(() => items.some((item) => isNonVinylRelease(item.formats)), [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const artistKeys = new Set(artistFilter.map((a) => a.toLowerCase()));
    const list = items.filter((item) => {
      if (styleFilter.length && !item.styles.some((s) => styleFilter.includes(s))) return false;
      if (genreFilter.length && !item.genres.some((g) => genreFilter.includes(g))) return false;
      if (retailerFilter.length && !retailerFilter.includes(item.purchase?.retailer ?? "")) {
        return false;
      }
      if (
        formatFilter.length &&
        !extractFormatTags(item.formats).some((f) => formatFilter.includes(f))
      ) {
        return false;
      }
      if (
        mediumFilter.length &&
        !extractMediaTypes(item.formats).some((m) => mediumFilter.includes(m))
      ) {
        return false;
      }
      if (seriesFilter.length && !seriesFilter.includes(item.series?.name || "__UNTAGGED__")) {
        return false;
      }
      if (
        artistKeys.size &&
        !extractCleanArtists(item.artists).some((a) => artistKeys.has(a.toLowerCase()))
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
        case "artist":
        case "artist_last_name":
          return compareAlphabetically(a, b, sortBy, artistSortNames) * dir;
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
    mediumFilter,
    seriesFilter,
    artistFilter,
    mediaTypeFilter,
    groupBy,
    purchaseFilter,
    editionFilter,
    minRating,
    sortBy,
    sortDir,
    artistSortNames,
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
        totalSingletonGroups: 0,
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

    const buckets = Array.from(bucketMap.values());
    const mergedBuckets =
      groupBy === "artist" ? mergeIdenticalArtistGroups(buckets) : buckets;
    const allGroups = mergedBuckets.sort((a, b) => {
      if (groupBy === "artist") return compareArtistGroups(a, b, artistSort, artistSortNames);
      return (
        b.items.length - a.items.length ||
        b.totalValue - a.totalValue ||
        a.title.localeCompare(b.title)
      );
    });
    const hasMultiGroup = allGroups.some((g) => g.items.length >= 2);
    const hasFocusFilter =
      query.trim() !== "" || seriesFilter.length > 0 || artistFilter.length > 0;
    // Every franchise keeps its own shelf; only artist grouping can hide 1-record groups.
    const applyMultiFilter =
      groupBy === "artist" && onlyMultiGroups && !hasFocusFilter && hasMultiGroup;
    const visibleGroups = applyMultiFilter
      ? allGroups.filter((g) => g.items.length >= 2)
      : allGroups;
    const hiddenSingletons = applyMultiFilter ? allGroups.length - visibleGroups.length : 0;
    const totalSingletonGroups =
      groupBy === "artist"
        ? allGroups.reduce((sum, g) => (g.items.length === 1 ? sum + 1 : sum), 0)
        : 0;

    return {
      visibleGroups,
      hiddenSingletons,
      totalSingletonGroups,
      otherItems,
      otherLabel: groupBy === "series" ? "Standalone / Untagged" : "Various Artists",
      hasMultiGroup,
    };
  }, [
    filtered,
    groupBy,
    onlyMultiGroups,
    query,
    seriesFilter,
    artistFilter,
    artistSort,
    artistSortNames,
  ]);

  // Every group shares one scale so a CD-only group doesn't outgrow CDs beside LPs elsewhere on the page.
  const pageShelfScale = useMemo(() => inferShelfScale(filtered), [filtered]);
  const totalSingletonGroups = groupedSections.totalSingletonGroups;

  const activeFilterCount =
    (styleFilter.length ? 1 : 0) +
    (genreFilter.length ? 1 : 0) +
    (retailerFilter.length ? 1 : 0) +
    (formatFilter.length ? 1 : 0) +
    (mediumFilter.length ? 1 : 0) +
    (seriesFilter.length ? 1 : 0) +
    (artistFilter.length ? 1 : 0) +
    (mediaTypeFilter !== "ALL" ? 1 : 0) +
    (purchaseFilter !== "ALL" ? 1 : 0) +
    (editionFilter !== "ALL" ? 1 : 0) +
    (minRating > 0 ? 1 : 0);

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

  const discogsConfigured = Boolean(syncStatus?.discogs_configured);
  const syncRunning = Boolean(syncStatus?.progress.running);
  const syncPct =
    syncRunning && syncStatus?.progress.total
      ? Math.round((syncStatus.progress.current / syncStatus.progress.total) * 100)
      : 0;

  useEffect(() => {
    if (loading || items.length > 0) return;
    let active = true;
    api
      .getShowcaseStatus()
      .then((res) => {
        if (active) setShowcaseStatus(res);
      })
      .catch(() => {
        // Ignore in minimal test environments without showcase API mock
      });
    return () => {
      active = false;
    };
  }, [loading, items.length]);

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

  // A new sort or pivot starts from the top. Runs before the shelf transition below
  // so the sweep measures the reset viewport.
  useLayoutEffect(() => {
    if (!scrollResetPendingRef.current) return;
    scrollResetPendingRef.current = false;
    const scrollEl = searchRef.current?.closest<HTMLElement>(".app-scroll");
    if (scrollEl) scrollEl.scrollTop = 0;
  });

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

  const recordSortControls = (
    <ShelfSortControls
      label={groupBy === "artist" ? "Sort records by" : "Sort by"}
      fields={SORT_FIELDS}
      storageKey={SORT_STORAGE_KEY}
      sortBy={sortBy}
      sortDir={sortDir}
      onChange={(sort) => {
        scrollResetPendingRef.current = true;
        updateViewState((s) => ({ ...s, ...sort }));
      }}
    />
  );

  const mediumOptions = useMemo(
    () => mediumCounts.map(([name, count]) => ({ value: name, label: name, count })),
    [mediumCounts],
  );
  const formatOptions = useMemo(
    () => facets.formats.map((f) => ({ value: f, label: f })),
    [facets.formats],
  );
  const artistOptions = useMemo(
    () =>
      artistCounts.map((entry) => ({
        value: entry.display,
        label: entry.display,
        count: entry.count,
      })),
    [artistCounts],
  );
  const genreOptions = useMemo(
    () => facets.genres.map((g) => ({ value: g, label: g })),
    [facets.genres],
  );
  const styleOptions = useMemo(
    () => styleCounts.map(([name, count]) => ({ value: name, label: name, count })),
    [styleCounts],
  );
  const seriesOptions = useMemo(
    () => [
      { value: "__UNTAGGED__", label: "Standalone / Untagged" },
      ...seriesCounts.map(([name, count]) => ({ value: name, label: name, count })),
    ],
    [seriesCounts],
  );
  const retailerOptions = useMemo(
    () => facets.retailers.map((r) => ({ value: r, label: r })),
    [facets.retailers],
  );

  const handleModalRefresh = useCallback(() => {
    onRefresh?.();
  }, [onRefresh]);

  const handleCloseCoverAudit = useCallback(() => {
    setCoverAuditOpen(false);
  }, []);

  const handleCloseSeriesModal = useCallback(() => {
    setSeriesModalOpen(false);
    setSeriesModalFocus(null);
  }, []);

  const handleFilterSeriesFromModal = useCallback(
    (name: string) => {
      setSeriesFilter([name]);
      setArtistFilter([]);
      setGroupBy("none");
    },
    [setSeriesFilter, setArtistFilter, setGroupBy],
  );

  const filterDialogContent = (
    <>
      <div className="filter-popover-header">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-[#f2ece1]">
          Filters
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
        <div className="flex flex-col gap-2.5">
          {(mediumCounts.length > 1 || mediumFilter.length > 0) && (
            <MultiSelectFilter
              label="Media"
              ariaLabel="Filter by media"
              allLabel="All Media"
              options={mediumOptions}
              selected={mediumFilter}
              onChange={setMediumFilter}
            />
          )}
          <MultiSelectFilter
            label="Format"
            ariaLabel="Filter by format"
            allLabel="All Formats"
            options={formatOptions}
            selected={formatFilter}
            onChange={setFormatFilter}
          />
          <MultiSelectFilter
            label="Artist"
            ariaLabel="Filter by artist"
            allLabel="All Artists"
            options={artistOptions}
            selected={artistFilter}
            onChange={setArtistFilter}
          />
          <MultiSelectFilter
            label="Genre"
            ariaLabel="Filter by genre"
            allLabel="All Genres"
            options={genreOptions}
            selected={genreFilter}
            onChange={setGenreFilter}
          />
          <MultiSelectFilter
            label="Style"
            ariaLabel="Filter by style"
            allLabel="All Styles"
            options={styleOptions}
            selected={styleFilter}
            onChange={setStyleFilter}
          />
          <MultiSelectFilter
            label="Franchise"
            ariaLabel="Filter by franchise"
            allLabel="All Franchises"
            options={seriesOptions}
            selected={seriesFilter}
            onChange={setSeriesFilter}
          />
          <MultiSelectFilter
            label="Retailer"
            ariaLabel="Filter by retailer"
            allLabel="All Retailers"
            options={retailerOptions}
            selected={retailerFilter}
            onChange={setRetailerFilter}
          />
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

        <div className="grid grid-cols-2 gap-2.5">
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
    </>
  );

  const filterDialogNode = (
    <div
      ref={filterPanelRef}
      role="dialog"
      aria-label="Filter collection"
      onClick={(e) => e.stopPropagation()}
      className={`filter-popover ${filterOpen ? "is-open" : ""}`}
    >
      {filterDialogContent}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Compact editorial utility bar (sticky for instant search while browsing) */}
      <div
        data-testid="collection-utility-bar"
        className="sticky-utility-bar sticky top-0 z-10 -mx-4 -mt-3 flex flex-col gap-2 border-b border-[rgba(242,236,225,0.10)] px-4 pb-2 pt-2 sm:-mx-9 sm:-mt-5 sm:gap-2.5 sm:px-9 sm:pb-2.5 sm:pt-4"
      >
        <div
          ref={searchBarRef}
          data-testid="collection-search-box"
          className={`${
            mobileSearchOpen ? "flex" : "hidden sm:flex"
          } h-8 flex-none items-center gap-2 rounded-[2px] border border-[rgba(242,236,225,0.13)] px-2.5 transition focus-within:border-[#d6a054]/55`}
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
          } flex-wrap items-center justify-end gap-x-1.5 gap-y-2 sm:gap-3 md:gap-5`}
        >
          {/* Sliding brass underline group switcher */}
          <div ref={groupPillRef} className="relative mr-auto flex items-center gap-2 sm:gap-4">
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

          {groupBy === "artist" ? (
            <ShelfSortControls
              label="Sort artists by"
              fields={ARTIST_SORT_FIELDS}
              storageKey={ARTIST_SORT_KEY}
              {...artistSort}
              onChange={(sort) => {
                scrollResetPendingRef.current = true;
                setArtistSort(sort);
              }}
            />
          ) : recordSortControls}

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
              className="inline-flex h-[28px] w-[28px] items-center justify-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.13)] p-0 font-mono text-[10px] uppercase tracking-[0.08em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto sm:px-2.5"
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
              className="relative inline-flex h-[28px] w-[28px] items-center justify-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.13)] p-0 font-mono text-[10px] uppercase tracking-[0.07em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1] sm:w-auto sm:px-2.5"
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
              className="relative inline-flex h-[28px] w-[28px] items-center justify-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.13)] p-0 font-mono text-[10px] uppercase tracking-[0.07em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1] sm:w-auto sm:px-2.5"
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
                title="Filters"
                aria-expanded={filterOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setFilterOpen((cur) => !cur);
                }}
                className={`relative inline-flex h-[28px] w-[28px] items-center justify-center gap-1.5 rounded-[2px] border p-0 font-mono text-[10px] uppercase tracking-[0.08em] transition sm:w-auto sm:px-2.5 ${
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

              {isMobileViewport ? (
                <OverlayModal
                  open={filterOpen}
                  onClose={() => closeFilters(false)}
                  onEscape={() => closeFilters(true)}
                  exitMs={160}
                  zIndexClass="z-[55]"
                  ariaLabel="Filter collection"
                  backdropTestId="filter-popover-backdrop"
                  backdropClassName="bg-[rgba(12,10,8,0.74)] p-4 overscroll-contain"
                  panelRef={filterPanelRef}
                  panelClassName="flex w-full max-w-[420px] max-h-[min(620px,calc(100dvh-32px-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)))] flex-col overflow-hidden rounded-[3px] border border-[rgba(242,236,225,0.16)] bg-[#1d1915] shadow-[0_22px_44px_rgba(0,0,0,0.72),0_0_0_1px_rgba(0,0,0,0.45)]"
                >
                  {filterDialogContent}
                </OverlayModal>
              ) : (
                filterDialogNode
              )}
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
            {groupBy === "artist" && recordSortControls}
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
                    : "border-[#d6a054]/45 bg-[#d6a054]/15 text-[#d6a054]"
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
          items.length === 0 ? (
            sandboxReplaceEmpty ? (
              <section
                data-testid="sandbox-empty-shelf"
                aria-label="Empty sandbox shelf"
                className="shelf-empty-state border-b border-[rgba(242,236,225,0.08)] py-16 text-center"
              >
                <Layers className="mx-auto h-6 w-6 text-accent" />
                <h2 className="mt-3 font-serif text-xl text-[#f2ece1]">
                  Sandbox shelf is empty
                </h2>
                <p className="mx-auto mt-1 max-w-md text-xs text-[#a39686]">
                  Hide-my-collection mode is active with no mock releases loaded yet. Add a preset pack, import a Discogs URL, or switch back to your collection.
                </p>
                {onOpenSandboxDrawer && (
                  <button
                    type="button"
                    onClick={onOpenSandboxDrawer}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-[2px] bg-[#d6a054] px-4 py-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#161310] transition hover:bg-[#e1ae64]"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    Open Sandbox Drawer
                  </button>
                )}
              </section>
            ) : (
            <section
              data-testid="first-run-onboarding"
              aria-label="Getting started checklist"
              className="mx-auto max-w-3xl rounded-[3px] border border-ink/[0.12] bg-surface/60 px-5 py-6 sm:px-8 sm:py-8"
            >
              <div className="border-b border-ink/[0.1] pb-5">
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-accent">
                  Day-0 Setup
                </p>
                <h2 className="mt-1.5 font-serif text-2xl font-medium text-ink sm:text-[28px]">
                  Welcome to {archiveTitle}
                </h2>
                <p className="mt-1.5 text-sm text-muted">
                  Four quick steps to turn your Discogs collection into an interactive listening room.
                </p>
              </div>

              <ol className="divide-y divide-ink/[0.08]">
                {/* Step 1: Connect Discogs Token */}
                <li className="flex items-start gap-3.5 py-5 sm:gap-4">
                  <span
                    className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border font-mono text-[11px] font-semibold ${
                      discogsConfigured
                        ? "border-gain/40 bg-gain/10 text-gain"
                        : "border-accent/45 bg-accent/10 text-accent"
                    }`}
                    aria-hidden="true"
                  >
                    {discogsConfigured ? <Check className="h-3.5 w-3.5" /> : "1"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-serif text-[17px] font-medium text-ink">
                        Connect Discogs Token
                      </h3>
                      {discogsConfigured ? (
                        <span className="inline-flex items-center gap-1 rounded-[2px] border border-gain/35 bg-gain/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-gain">
                          Connected
                          {syncStatus?.discogs_username
                            ? ` · ${syncStatus.discogs_username}`
                            : ""}
                        </span>
                      ) : (
                        <span className="rounded-[2px] border border-accent/35 bg-accent/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-accent">
                          Required
                        </span>
                      )}
                    </div>
                    {discogsConfigured ? (
                      <p className="mt-1 text-xs leading-relaxed text-muted">
                        Your Discogs Personal Access Token is active. You are ready to pull your collection and marketplace prices.
                      </p>
                    ) : (
                      <p className="mt-1 text-xs leading-relaxed text-muted">
                        Generate a Personal Access Token at{" "}
                        <a
                          href="https://www.discogs.com/settings/developers"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-accent underline decoration-accent/40 underline-offset-2 hover:text-ink"
                        >
                          discogs.com/settings/developers
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        , set{" "}
                        <code className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-1.5 py-0.5 font-mono text-[11px] text-ink">
                          DISCOGS_TOKEN=&lt;your-token&gt;
                        </code>{" "}
                        in{" "}
                        <code className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-1.5 py-0.5 font-mono text-[11px] text-ink">
                          .env
                        </code>
                        , and restart the container.
                      </p>
                    )}
                  </div>
                </li>

                {/* Step 2: Run Your First Sync */}
                <li className="flex items-start gap-3.5 py-5 sm:gap-4">
                  <span
                    className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border font-mono text-[11px] font-semibold ${
                      syncRunning
                        ? "border-accent/45 bg-accent/10 text-accent"
                        : "border-ink/[0.16] bg-canvas-deep text-muted"
                    }`}
                    aria-hidden="true"
                  >
                    {syncRunning ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      "2"
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-serif text-[17px] font-medium text-ink">
                      Run Your First Sync
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-muted">
                      Import your releases, tracklists, formats, and baseline marketplace valuations into local SQLite storage.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!discogsConfigured || readOnly || syncRunning || !onTriggerSync}
                        onClick={() => onTriggerSync?.("full")}
                        className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3.5 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${syncRunning ? "animate-spin" : ""}`} />
                        Full Sync + Prices
                      </button>
                      <button
                        type="button"
                        disabled={!discogsConfigured || readOnly || syncRunning || !onTriggerSync}
                        onClick={() => onTriggerSync?.("light")}
                        className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[11px] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Light Sync
                      </button>
                    </div>
                    {readOnly && (
                      <p className="mt-2 font-mono text-[10px] text-dim">
                        Read-only mode is enabled (VINYL_READ_ONLY=true); sync controls are disabled.
                      </p>
                    )}
                    {syncRunning && (
                      <div className="mt-3 border-l-2 border-accent bg-canvas-deep/80 px-3.5 py-2.5">
                        <div className="mb-1 flex items-center justify-between gap-2 text-xs text-ink">
                          <span className="truncate">
                            {syncStatus?.progress.message || "Syncing collection..."}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-accent tabular-nums">
                            {syncStatus?.progress.current ?? 0}/{syncStatus?.progress.total ?? 0} ({syncPct}%)
                          </span>
                        </div>
                        <div className="h-[2px] w-full overflow-hidden bg-ink/[0.12]">
                          <div
                            className="h-full bg-accent transition-all duration-300"
                            style={{ width: `${syncPct}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </li>

                {/* Step 3: Enrich Covers & Audio Previews (Keyless) */}
                <li className="flex items-start gap-3.5 py-5 sm:gap-4">
                  <span
                    className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.16] bg-canvas-deep font-mono text-[11px] font-semibold text-muted"
                    aria-hidden="true"
                  >
                    3
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-serif text-[17px] font-medium text-ink">
                        Enrich Covers &amp; Audio Previews
                      </h3>
                      <span className="rounded-[2px] border border-gain/30 bg-gain/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-gain">
                        Keyless
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted">
                      HD cover upgrades (iTunes, Deezer, Discogs Master) and 30s/90s Apple Music track previews work out of the box with{" "}
                      <span className="text-ink">zero AI keys</span>.
                    </p>
                    {onOpenSettings && (
                      <button
                        type="button"
                        onClick={onOpenSettings}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[11px] text-ink/90 transition hover:border-accent/50 hover:text-accent"
                      >
                        <Settings className="h-3.5 w-3.5" />
                        Open Settings
                      </button>
                    )}
                  </div>
                </li>

                {/* Step 4: Optional Static Showcase */}
                <li className="flex items-start gap-3.5 pt-5 sm:gap-4">
                  <span
                    className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border font-mono text-[11px] font-semibold ${
                      showcaseStatus?.enabled
                        ? "border-gain/40 bg-gain/10 text-gain"
                        : "border-ink/[0.16] bg-canvas-deep text-muted"
                    }`}
                    aria-hidden="true"
                  >
                    {showcaseStatus?.enabled ? <Check className="h-3.5 w-3.5" /> : "4"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-serif text-[17px] font-medium text-ink">
                        Publish Zero-API Static Showcase
                      </h3>
                      {showcaseStatus?.enabled ? (
                        <span className="rounded-[2px] border border-gain/35 bg-gain/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-gain">
                          Export Enabled
                        </span>
                      ) : (
                        <span className="rounded-[2px] border border-ink/[0.14] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                          Optional
                        </span>
                      )}
                    </div>
                    {showcaseStatus?.enabled ? (
                      <p className="mt-1 text-xs leading-relaxed text-muted">
                        Static export is active ({showcaseStatus.record_count} records · Bundle{" "}
                        {showcaseStatus.bundle_synced ? "synced" : "pending"}). Prices, notes, and receipts are stripped automatically.
                      </p>
                    ) : (
                      <div className="mt-1 space-y-2 text-xs leading-relaxed text-muted">
                        <p>
                          Share a public, read-only catalog with zero database, secrets, or API endpoints exposed. Uncomment{" "}
                          <code className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-1.5 py-0.5 font-mono text-[11px] text-ink">
                            SHOWCASE_EXPORT_DIR=/data/showcase-site
                          </code>{" "}
                          in <code className="font-mono text-[11px] text-ink">.env</code> and run:
                        </p>
                        <pre className="overflow-x-auto rounded-[2px] border border-ink/[0.1] bg-canvas-deep px-3 py-2 font-mono text-[11px] text-ink/90">
                          docker compose --profile showcase up -d
                        </pre>
                      </div>
                    )}
                  </div>
                </li>
              </ol>
            </section>
            )
          ) : (
            <div className="shelf-empty-state border-b border-[rgba(242,236,225,0.08)] py-16 text-center">
              <p className="font-serif text-xl text-[#f2ece1]">
                {hasNonVinyl ? "No matching releases" : "No matching pressings"}
              </p>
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
          )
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
                            setSeriesFilter([group.title]);
                            setArtistFilter([]);
                          } else {
                            const targetArtist = group.key.includes("|")
                              ? (extractCleanArtists(group.items[0]?.artists).find(
                                  (a) => a.toLowerCase() === group.key.split("|")[0],
                                ) ?? group.title)
                              : group.title;
                            setArtistFilter([targetArtist]);
                            setSeriesFilter([]);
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
                      formatCoverSrc={formatShelfCoverSrc}
                      shelfScale={pageShelfScale}
                    />
                  ) : (
                    <ReleaseTable
                      items={group.items}
                      onSelect={guardedSelectRelease}
                      onPrepareTransition={onPrepareTransition ? guardedPrepareTransition : undefined}
                      interactionLocked={isShelfTransitioning}
                      formatCoverSrc={formatTableCoverSrc}
                    />
                  )}
                </section>
              );
            })}

            {groupedSections.hiddenSingletons > 0 && (
              <div className="shelf-footer-block text-center font-mono text-[10.5px] text-[#a39686]">
                <span>
                  {groupedSections.hiddenSingletons} single-record artist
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
                        formatCoverSrc={formatShelfCoverSrc}
                        shelfScale={pageShelfScale}
                      />
                    ) : (
                      <ReleaseTable
                        items={groupedSections.otherItems}
                        onSelect={guardedSelectRelease}
                        onPrepareTransition={onPrepareTransition ? guardedPrepareTransition : undefined}
                        interactionLocked={isShelfTransitioning}
                        formatCoverSrc={formatTableCoverSrc}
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
              formatCoverSrc={formatShelfCoverSrc}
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
              formatCoverSrc={formatTableCoverSrc}
            />
          </div>
        )}
      </div>

      <CoverAuditModal
        open={coverAuditOpen}
        items={items}
        onRefresh={handleModalRefresh}
        onClose={handleCloseCoverAudit}
      />
      <SeriesManagerModal
        open={seriesModalOpen}
        items={items}
        initialRenameSeries={seriesModalFocus}
        onRefresh={handleModalRefresh}
        onFilterSeries={handleFilterSeriesFromModal}
        onClose={handleCloseSeriesModal}
      />
    </div>
  );
}, areCollectionPagePropsEqual);
