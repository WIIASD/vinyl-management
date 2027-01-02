import {
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Grid3x3,
  List,
  Search,
  Shuffle,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DetailOverlayShell, type DetailOverlayState } from "./components/DetailOverlayShell";
import type { PuckCorner } from "./components/FloatingVinylPuck";
import { MultiSelectFilter } from "./components/MultiSelectFilter";
import { NewVersionBanner } from "./components/NewVersionBanner";
import { OverlayModal } from "./components/OverlayPrimitives";
import { ReleaseTable } from "./components/ReleaseTable";
import { RoomLightControl } from "./components/RoomLightControl";
import { ShelfSortControls } from "./components/ShelfSortControls";
import { WalnutShelfGrid } from "./components/WalnutShelfGrid";
import { mergeIdenticalArtistGroups } from "./lib/artistGroups";
import {
  countMediaTypes,
  extractCleanArtists,
  extractFormatTags,
  extractMediaTypes,
  formatEditionStamp,
  isDiscogsNumberedFormat,
} from "./lib/format";
import { isNonVinylRelease, mediaUnitCounts } from "./lib/media";
import { mediaTypeLabel } from "./lib/mediaType";
import {
  MOMENT_QUERY_KEYS,
  parseShowcaseListeningMoment,
  pickRandomReleaseId,
  rememberRandomPick,
  type ShowcaseListeningMoment,
  stripMomentQueryParams,
} from "./lib/randomSpin";
import {
  ARTIST_SORT_FIELDS,
  type ArtistGroupSort,
  compareAlphabetically,
  compareArtistGroups,
  isAlphabetical,
  readShelfSort,
  type ShelfSort,
  toArtistSortNames,
} from "./lib/shelfSort";
import { GROUP_MODES, VIEW_MODES, readViewPref, saveViewPref } from "./lib/viewPrefs";
import {
  captureShelfSnapshot,
  getGroupDirection,
  runShelfTransition,
  type ShelfTransitionHandle,
  type ShelfTransitionSnapshot,
} from "./lib/shelfTransition";
import {
  cancelPendingReleaseReveal,
  findVisibleReleaseOrigin,
  useReleaseCoverOrigin,
} from "./lib/transitionOrigin";
import { prefersReducedMotion } from "./lib/useAnimatedMount";
import { useSlidingPill } from "./lib/useSlidingPill";
import { useGlobalTrackPreview } from "./lib/useTrackPreviewAudio";
import { inferShelfScale } from "./lib/vinylPressing";
import { warmSharedVinylOverlays } from "./lib/vinylTexture";
import type {
  ShowcaseCollectionData,
  ShowcaseRelease,
  ShowcaseShelfData,
  ShowcaseSortKey,
  ShowcaseYearInVinylData,
} from "./showcaseTypes";
import type { CollectionGroupMode, ReleaseTransitionOrigin, SeriesMediaType } from "./types";

const ShowcaseDnaView = lazy(() => import("./components/ShowcaseDnaView"));
const ShowcaseYearView = lazy(() => import("./components/ShowcaseYearView"));

type ShowcaseReleaseDetailModule = {
  default: typeof import("./components/ShowcaseReleaseDetail").ShowcaseReleaseDetail;
};
let showcaseDetailChunkPromise: Promise<ShowcaseReleaseDetailModule> | null = null;
function preloadShowcaseReleaseDetail(): Promise<ShowcaseReleaseDetailModule> {
  if (!showcaseDetailChunkPromise) {
    showcaseDetailChunkPromise = import("./components/ShowcaseReleaseDetail").then((m) => ({
      default: m.ShowcaseReleaseDetail,
    }));
  }
  return showcaseDetailChunkPromise;
}
const ShowcaseReleaseDetail = lazy(preloadShowcaseReleaseDetail);
const FloatingVinylPuck = lazy(() =>
  import("./components/FloatingVinylPuck").then((m) => ({ default: m.FloatingVinylPuck })),
);

const PUCK_CORNER_STORAGE_KEY = "vinyl_puck_corner_v1";
const PUCK_DOCKED_STORAGE_KEY = "vinyl_puck_docked_v1";
const VALID_PUCK_CORNERS: ReadonlySet<string> = new Set<PuckCorner>([
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left",
]);
const HOVER_PREFETCH_MS = 100;

function readSavedPuckCorner(): PuckCorner {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "bottom-right";
    const raw = window.localStorage.getItem(PUCK_CORNER_STORAGE_KEY);
    return raw && VALID_PUCK_CORNERS.has(raw) ? (raw as PuckCorner) : "bottom-right";
  } catch {
    return "bottom-right";
  }
}

function readSavedPuckDocked(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    return window.localStorage.getItem(PUCK_DOCKED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeSavedPuckDocked(docked: boolean): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(PUCK_DOCKED_STORAGE_KEY, docked ? "1" : "0");
  } catch {
    // ignore storage quota/privacy mode failures
  }
}

function normalizeShelfPayload(raw: ShowcaseShelfData): {
  collection: ShowcaseCollectionData;
  needsDetailIds: Set<number>;
} {
  const needsDetailIds = new Set<number>();
  const items: ShowcaseRelease[] = raw.items.map((item) => {
    if (item.tracklist === undefined || item.videos === undefined) {
      needsDetailIds.add(item.release_id);
    }
    return {
      ...item,
      tracklist: item.tracklist ?? [],
      videos: item.videos ?? [],
    };
  });
  return {
    collection: { ...raw, items },
    needsDetailIds,
  };
}

function findCardReleaseId(target: EventTarget | null): number | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>("[data-release-card]");
  if (!el) return null;
  const parsed = Number.parseInt(el.dataset.releaseCard || "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

type ShowcaseTab = "shelf" | "dna" | "year";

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
const SORT_STORAGE_KEY = "vinyl-archive:showcase-sort:v1";
const ARTIST_SORT_KEY = "vinyl-archive:showcase-artist-sort:v1";
const VIEW_MODE_KEY = "vinyl-archive:showcase-view-mode:v1";
const GROUP_BY_KEY = "vinyl-archive:showcase-group-by:v1";
const SORT_FIELDS: Record<ShowcaseSortKey, string> = {
  purchase_date: "Recently Purchased",
  title: "Title",
  artist: "Artist",
  artist_last_name: "Artist Last Name",
  year: "Release Year",
  disc_count: "Disc Count",
};
const DEFAULT_SORT: ShelfSort<ShowcaseSortKey> = { sortBy: "purchase_date", sortDir: "desc" };
const DEFAULT_ARTIST_SORT: ArtistGroupSort = { sortBy: "last_name", sortDir: "asc" };

type EditionFilter = "ALL" | "NUMBERED" | "TRACKED";

interface ShowcaseView {
  query: string;
  styleFilter: string[];
  genreFilter: string[];
  formatFilter: string[];
  mediumFilter: string[];
  editionFilter: EditionFilter;
  seriesFilter: string[];
  artistFilter: string[];
  mediaTypeFilter: "ALL" | SeriesMediaType;
  groupBy: CollectionGroupMode;
  onlyMultiGroups: boolean;
  sort: ShelfSort<ShowcaseSortKey>;
  artistSort: ArtistGroupSort;
  viewMode: "grid" | "table";
}

interface GroupedSection {
  key: string;
  title: string;
  mediaType?: SeriesMediaType;
  items: ShowcaseRelease[];
}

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

function parseShowcaseHash(currentTab: ShowcaseTab = "shelf"): {
  tab: ShowcaseTab;
  releaseId: number | null;
  year: number | null;
  moment: ShowcaseListeningMoment | null;
} {
  const rawHash = window.location.hash;
  const parts = rawHash
    .replace(/^#\/?/, "")
    .split("?")[0]
    .toLowerCase()
    .split("/");
  if (parts[0] === "release" && parts[1]) {
    const parsed = Number.parseInt(parts[1], 10);
    if (Number.isInteger(parsed) && parsed > 0 && String(parsed) === parts[1]) {
      return {
        tab: currentTab,
        releaseId: parsed,
        year: null,
        moment: parseShowcaseListeningMoment(rawHash),
      };
    }
  }
  if (parts[0] === "dna" || (parts[0] === "stats" && parts[1] === "dna")) {
    return { tab: "dna", releaseId: null, year: null, moment: null };
  }
  if (parts[0] === "year") {
    const parsedYear = parts[1] ? Number.parseInt(parts[1], 10) : NaN;
    const validYear =
      Number.isInteger(parsedYear) &&
      parsedYear >= 1900 &&
      parsedYear <= 2100 &&
      String(parsedYear) === parts[1]
        ? parsedYear
        : null;
    return { tab: "year", releaseId: null, year: validYear, moment: null };
  }
  return { tab: "shelf", releaseId: null, year: null, moment: null };
}

function hashPath(hash: string): string {
  const at = hash.indexOf("?");
  return at === -1 ? hash : hash.slice(0, at);
}

function mergeViewAndMomentQuery(hash: string, viewQuery: string): string {
  const params = new URLSearchParams(viewQuery);
  const path = hashPath(hash);
  if (path.toLowerCase().startsWith("#/release/")) {
    const at = hash.indexOf("?");
    if (at !== -1) {
      const current = new URLSearchParams(hash.slice(at + 1));
      for (const key of MOMENT_QUERY_KEYS) {
        const val = current.get(key);
        if (val !== null && val.trim() !== "") {
          params.set(key, val);
        }
      }
    }
  }
  return params.toString();
}

function readSortParam<K extends string>(
  params: URLSearchParams,
  fields: Record<K, string>,
  sortKey: string,
  dirKey: string,
  fallback: ShelfSort<K>,
): ShelfSort<K> {
  const sortBy = params.get(sortKey);
  if (!sortBy || !Object.prototype.hasOwnProperty.call(fields, sortBy)) return fallback;
  const sortDir = params.get(dirKey);
  if (sortDir === "asc" || sortDir === "desc") return { sortBy: sortBy as K, sortDir };
  return { sortBy: sortBy as K, sortDir: isAlphabetical(sortBy) ? "asc" : "desc" };
}

// Multi-select filters repeat their key (genre=Rock&genre=Pop); blank values are ignored.
function listParam(params: URLSearchParams, key: string): string[] {
  return [...new Set(params.getAll(key).filter(Boolean))];
}

// The shelf view lives after "?" in the hash, so a copied or shared link opens the same view.
function readShowcaseView(): ShowcaseView {
  const hash = window.location.hash;
  const at = hash.indexOf("?");
  const shelfQuery = at === -1 ? "" : stripMomentQueryParams(hash.slice(at + 1));
  const params = new URLSearchParams(shelfQuery);
  // A link without view settings keeps the visitor's own saved sort and layout.
  const shared = shelfQuery.length > 0;
  const group = params.get("group");
  const edition = params.get("edition");
  const mediaType = params.get("type");
  return {
    query: params.get("q") ?? "",
    styleFilter: listParam(params, "style"),
    genreFilter: listParam(params, "genre"),
    formatFilter: listParam(params, "format"),
    mediumFilter: listParam(params, "media"),
    editionFilter: edition === "numbered" ? "NUMBERED" : edition === "tracked" ? "TRACKED" : "ALL",
    seriesFilter: listParam(params, "franchise"),
    artistFilter: listParam(params, "artist"),
    mediaTypeFilter:
      MEDIA_TYPE_PILLS.find((pill) => pill.value !== "ALL" && pill.value === mediaType)?.value ??
      "ALL",
    groupBy: shared
      ? group === "franchise"
        ? "series"
        : group === "artist"
          ? "artist"
          : "none"
      : readViewPref(GROUP_BY_KEY, GROUP_MODES, "none"),
    onlyMultiGroups: params.get("singles") !== "show",
    sort: shared
      ? readSortParam(params, SORT_FIELDS, "sort", "dir", DEFAULT_SORT)
      : readShelfSort(SORT_STORAGE_KEY, SORT_FIELDS, "purchase_date"),
    artistSort: shared
      ? readSortParam(params, ARTIST_SORT_FIELDS, "artist_sort", "artist_dir", DEFAULT_ARTIST_SORT)
      : readShelfSort(ARTIST_SORT_KEY, ARTIST_SORT_FIELDS, DEFAULT_ARTIST_SORT.sortBy),
    viewMode: shared
      ? params.get("view") === "list"
        ? "table"
        : "grid"
      : readViewPref(VIEW_MODE_KEY, VIEW_MODES, "grid"),
  };
}

function showcaseViewQuery(view: ShowcaseView): string {
  const params = new URLSearchParams();
  const differs = <K extends string>(a: ShelfSort<K>, b: ShelfSort<K>) =>
    a.sortBy !== b.sortBy || a.sortDir !== b.sortDir;
  if (view.groupBy !== "none") {
    params.set("group", view.groupBy === "series" ? "franchise" : "artist");
  }
  if (differs(view.sort, DEFAULT_SORT)) {
    params.set("sort", view.sort.sortBy);
    params.set("dir", view.sort.sortDir);
  }
  if (view.groupBy === "artist") {
    if (differs(view.artistSort, DEFAULT_ARTIST_SORT)) {
      params.set("artist_sort", view.artistSort.sortBy);
      params.set("artist_dir", view.artistSort.sortDir);
    }
    if (!view.onlyMultiGroups) params.set("singles", "show");
  }
  if (view.groupBy === "series" && view.mediaTypeFilter !== "ALL") {
    params.set("type", view.mediaTypeFilter);
  }
  if (view.viewMode === "table") params.set("view", "list");
  if (view.query.trim()) params.set("q", view.query.trim());
  for (const value of view.styleFilter) params.append("style", value);
  for (const value of view.genreFilter) params.append("genre", value);
  for (const value of view.formatFilter) params.append("format", value);
  for (const value of view.mediumFilter) params.append("media", value);
  if (view.editionFilter !== "ALL") params.set("edition", view.editionFilter.toLowerCase());
  for (const value of view.seriesFilter) params.append("franchise", value);
  for (const value of view.artistFilter) params.append("artist", value);
  return params.toString();
}

export function ShowcaseApp() {
  const [data, setData] = useState<ShowcaseCollectionData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [initialView] = useState(readShowcaseView);
  const [query, setQuery] = useState(initialView.query);
  const [styleFilter, setStyleFilter] = useState(initialView.styleFilter);
  const [genreFilter, setGenreFilter] = useState(initialView.genreFilter);
  const [formatFilter, setFormatFilter] = useState(initialView.formatFilter);
  const [mediumFilter, setMediumFilter] = useState(initialView.mediumFilter);
  const [editionFilter, setEditionFilter] = useState<EditionFilter>(initialView.editionFilter);
  const [seriesFilter, setSeriesFilter] = useState(initialView.seriesFilter);
  const [artistFilter, setArtistFilter] = useState(initialView.artistFilter);
  const [mediaTypeFilter, setMediaTypeFilter] = useState(initialView.mediaTypeFilter);
  const [groupBy, setGroupBy] = useState(initialView.groupBy);
  const [onlyMultiGroups, setOnlyMultiGroups] = useState(initialView.onlyMultiGroups);
  const [showOtherBucket, setShowOtherBucket] = useState(false);
  const [{ sortBy, sortDir }, setSort] = useState(initialView.sort);
  const [artistSort, setArtistSort] = useState(initialView.artistSort);
  const [viewMode, setViewMode] = useState(initialView.viewMode);
  const handleViewSwitch = (value: "grid" | "table") => {
    saveViewPref(VIEW_MODE_KEY, value);
    setViewMode(value);
  };
  const viewQuery = showcaseViewQuery({
    query,
    styleFilter,
    genreFilter,
    formatFilter,
    mediumFilter,
    editionFilter,
    seriesFilter,
    artistFilter,
    mediaTypeFilter,
    groupBy,
    onlyMultiGroups,
    sort: { sortBy, sortDir },
    artistSort,
    viewMode,
  });
  const viewQueryRef = useRef(viewQuery);
  viewQueryRef.current = viewQuery;

  const [shelfCols, setShelfCols] = useState<number>(() => getShelfCols());
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => getIsMobileViewport());
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [isShelfTransitioning, setIsShelfTransitioning] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);

  const initialRoute = useMemo(() => parseShowcaseHash("shelf"), []);
  const [activeTab, setActiveTab] = useState<ShowcaseTab>(initialRoute.tab);
  const [selectedYear, setSelectedYear] = useState<number | null>(initialRoute.year);
  const [yearData, setYearData] = useState<ShowcaseYearInVinylData | null>(null);
  const [selectedReleaseId, setSelectedReleaseId] = useState<number | null>(
    initialRoute.releaseId,
  );
  const [initialMoment, setInitialMoment] = useState<ShowcaseListeningMoment | null>(
    initialRoute.moment,
  );
  const [overlayState, setOverlayState] = useState<DetailOverlayState>(
    initialRoute.releaseId !== null ? "open" : "closed",
  );
  const [transitionOrigin, setTransitionOrigin] = useState<ReleaseTransitionOrigin | null>(null);
  const [discFocused, setDiscFocused] = useState(false);
  const [playingDiscFocused, setPlayingDiscFocused] = useState(false);
  const [focusPlayingDiscSeq, setFocusPlayingDiscSeq] = useState(0);
  const [puckCorner, setPuckCorner] = useState<PuckCorner>(() => readSavedPuckCorner());
  const [puckDocked, setPuckDocked] = useState<boolean>(() => readSavedPuckDocked());
  const [puckEverActive, setPuckEverActive] = useState(false);
  const [hydratedDetails, setHydratedDetails] = useState<Record<number, ShowcaseRelease>>({});
  const handlePuckDockedChange = useCallback((nextDocked: boolean) => {
    setPuckDocked(nextDocked);
    writeSavedPuckDocked(nextDocked);
  }, []);
  const globalPreview = useGlobalTrackPreview();
  const previewPlayingKey = globalPreview.preview.playingKey;
  const previewAutoAdvanceSeq = globalPreview.lastAutoAdvance?.seq ?? 0;
  const prevPlayingKeyRef = useRef<string | null>(previewPlayingKey);
  const prevAutoAdvanceSeqRef = useRef<number>(previewAutoAdvanceSeq);

  useEffect(() => {
    const prevKey = prevPlayingKeyRef.current;
    const prevSeq = prevAutoAdvanceSeqRef.current;
    prevPlayingKeyRef.current = previewPlayingKey;
    prevAutoAdvanceSeqRef.current = previewAutoAdvanceSeq;

    if (previewPlayingKey === null) {
      setPuckDocked((cur) => {
        if (cur) writeSavedPuckDocked(false);
        return false;
      });
      return;
    }

    setPuckEverActive(true);
    if (previewPlayingKey !== prevKey && previewAutoAdvanceSeq === prevSeq) {
      handlePuckDockedChange(false);
    }
  }, [previewPlayingKey, previewAutoAdvanceSeq, handlePuckDockedChange]);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const overlayScrollRef = useRef<HTMLDivElement>(null);
  const searchBarRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const filterAnchorRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const shelfStageRef = useRef<HTMLDivElement>(null);
  const pendingShelfTransitionRef = useRef<ShelfTransitionSnapshot | null>(null);
  const activeShelfTransitionRef = useRef<ShelfTransitionHandle | null>(null);
  const pendingOriginRef = useRef<ReleaseTransitionOrigin | null>(null);
  const lastWrittenHashRef = useRef<string | null>(null);
  const activeTabRef = useRef<ShowcaseTab>(activeTab);
  activeTabRef.current = activeTab;
  const selectedYearRef = useRef<number | null>(selectedYear);
  selectedYearRef.current = selectedYear;
  const selectedReleaseIdRef = useRef<number | null>(selectedReleaseId);
  selectedReleaseIdRef.current = selectedReleaseId;
  const overlayStateRef = useRef(overlayState);
  overlayStateRef.current = overlayState;
  const transitionSeqRef = useRef(0);
  const isShelfTransitioningRef = useRef(false);
  const recentRandomIdsRef = useRef<number[]>([]);
  const scrollResetPendingRef = useRef(false);
  const needsDetailIdsRef = useRef<Set<number>>(new Set());
  const detailCacheRef = useRef<Map<number, ShowcaseRelease>>(new Map());
  const detailInFlightRef = useRef<Map<number, Promise<ShowcaseRelease | null>>>(new Map());
  const generatedAtRef = useRef<string>("");
  const hoverPrefetchTimerRef = useRef<number | null>(null);
  const hoverPrefetchIdRef = useRef<number | null>(null);

  const fetchReleaseDetail = useCallback(
    (releaseId: number): Promise<ShowcaseRelease | null> => {
      if (!needsDetailIdsRef.current.has(releaseId)) {
        return Promise.resolve(null);
      }
      const cached = detailCacheRef.current.get(releaseId);
      if (cached) {
        setHydratedDetails((cur) => (cur[releaseId] === cached ? cur : { ...cur, [releaseId]: cached }));
        return Promise.resolve(cached);
      }
      const pending = detailInFlightRef.current.get(releaseId);
      if (pending) return pending;

      const startedGeneratedAt = generatedAtRef.current;
      const version = startedGeneratedAt.replace(/[^0-9A-Za-z]/g, "");
      const url = version
        ? `./data/releases/${releaseId}.json?v=${version}`
        : `./data/releases/${releaseId}.json`;

      const promise = (async (): Promise<ShowcaseRelease | null> => {
        try {
          const res = await fetch(url);
          if (!res.ok) return null;
          const raw: ShowcaseRelease = await res.json();
          if (generatedAtRef.current !== startedGeneratedAt) return null;
          const normalized: ShowcaseRelease = {
            ...raw,
            tracklist: raw.tracklist ?? [],
            videos: raw.videos ?? [],
          };
          detailCacheRef.current.set(releaseId, normalized);
          setHydratedDetails((cur) =>
            cur[releaseId] === normalized ? cur : { ...cur, [releaseId]: normalized },
          );
          return normalized;
        } catch {
          return null;
        } finally {
          detailInFlightRef.current.delete(releaseId);
        }
      })();

      detailInFlightRef.current.set(releaseId, promise);
      return promise;
    },
    [],
  );

  const cancelHoverPrefetch = useCallback(() => {
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
    hoverPrefetchIdRef.current = null;
  }, []);

  useEffect(() => cancelHoverPrefetch, [cancelHoverPrefetch]);

  const prefetchCardIntent = useCallback(
    (releaseId: number, immediate: boolean) => {
      if (isShelfTransitioningRef.current) return;
      if (immediate) {
        cancelHoverPrefetch();
        void preloadShowcaseReleaseDetail();
        void fetchReleaseDetail(releaseId);
        return;
      }
      if (hoverPrefetchIdRef.current === releaseId) return;
      cancelHoverPrefetch();
      hoverPrefetchIdRef.current = releaseId;
      hoverPrefetchTimerRef.current = window.setTimeout(() => {
        hoverPrefetchTimerRef.current = null;
        void preloadShowcaseReleaseDetail();
        void fetchReleaseDetail(releaseId);
      }, HOVER_PREFETCH_MS);
    },
    [cancelHoverPrefetch, fetchReleaseDetail],
  );

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    // A static showcase has no sync API. Revalidate only an empty or provisional
    // export, with a bound for genuinely empty collections and interrupted imports.
    const deadline = Date.now() + 15 * 60_000;
    const load = async () => {
      try {
        let res = await fetch("./data/shelf.json", { cache: "no-cache" });
        if (res.status === 404) {
          res = await fetch("./data/collection.json", { cache: "no-cache" });
        }
        if (!res.ok) throw new Error(`Could not load collection (${res.status})`);
        const rawPayload: ShowcaseShelfData = await res.json();
        if (cancelled) return;
        const { collection: payload, needsDetailIds } = normalizeShelfPayload(rawPayload);
        const versionChanged =
          Boolean(generatedAtRef.current) && generatedAtRef.current !== payload.generated_at;
        generatedAtRef.current = payload.generated_at || "";
        needsDetailIdsRef.current = needsDetailIds;
        if (versionChanged) {
          detailCacheRef.current.clear();
          detailInFlightRef.current.clear();
          setHydratedDetails({});
        }
        setData((prev) => (prev && prev.generated_at === payload.generated_at ? prev : payload));
        if (payload.title) document.title = payload.title;
        if (Date.now() < deadline && (!payload.items.length || payload.pending_details)) {
          timer = window.setTimeout(load, payload.items.length ? 30_000 : 5_000);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load collection");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const items = data?.items ?? [];
  const hasNonVinyl = useMemo(
    () => items.some((item) => isNonVinylRelease(item.formats)),
    [items],
  );
  const mediaUnits = useMemo(
    () => (hasNonVinyl ? mediaUnitCounts(items).join(" · ") : ""),
    [hasNonVinyl, items],
  );
  const artistSortNames = useMemo(
    () => toArtistSortNames(data?.artist_sort_names),
    [data?.artist_sort_names],
  );

  const { formatShelfCoverSrc, formatSmallCoverSrc } = useMemo(() => {
    const map512 = new Map<string, string>();
    const map160 = new Map<string, string>();
    for (const item of data?.items ?? []) {
      if (item.cover_image && item.cover_thumb_512) {
        map512.set(item.cover_image, item.cover_thumb_512);
      }
      if (item.cover_image && item.cover_thumb_160) {
        map160.set(item.cover_image, item.cover_thumb_160);
      }
      if (item.thumb && item.cover_thumb_160) {
        map160.set(item.thumb, item.cover_thumb_160);
      }
    }
    return {
      formatShelfCoverSrc: (url: string | null) => (url ? (map512.get(url) ?? url) : null),
      formatSmallCoverSrc: (url: string | null) => (url ? (map160.get(url) ?? url) : null),
    };
  }, [data?.items]);

  useEffect(() => {
    if (items.length === 0) return;
    let idleId: number | null = null;
    const saveData =
      typeof navigator !== "undefined" &&
      (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData ===
        true;
    const prefetchDetailChunk = () => {
      if (!saveData) void preloadShowcaseReleaseDetail();
    };
    const detailWarmTimer = globalThis.setTimeout(() => {
      if (typeof window !== "undefined" && "requestIdleCallback" in window) {
        idleId = (
          window as Window & {
            requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
          }
        ).requestIdleCallback(prefetchDetailChunk, { timeout: 4000 });
      } else {
        prefetchDetailChunk();
      }
    }, 2000);

    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      const id = (
        window as Window & {
          requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
          cancelIdleCallback: (id: number) => void;
        }
      ).requestIdleCallback(() => warmSharedVinylOverlays(), { timeout: 1000 });
      return () => {
        globalThis.clearTimeout(detailWarmTimer);
        const cancelIdle = (window as Window & { cancelIdleCallback: (id: number) => void })
          .cancelIdleCallback;
        cancelIdle(id);
        if (idleId !== null) cancelIdle(idleId);
      };
    }
    const timer = globalThis.setTimeout(() => warmSharedVinylOverlays(), 400);
    return () => {
      globalThis.clearTimeout(detailWarmTimer);
      globalThis.clearTimeout(timer);
    };
  }, [items.length]);

  useEffect(() => {
    const onResize = () => {
      setShelfCols(getShelfCols());
      setIsMobileViewport(getIsMobileViewport());
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    setShowBackToTop(false);
    const el = scrollContainerRef.current;
    if (!el) return;
    const onScroll = () => {
      const next = el.scrollTop > 320;
      setShowBackToTop((cur) => (cur === next ? cur : next));
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [overlayState, activeTab]);

  const setHashSilently = useCallback((path: string) => {
    const next = viewQueryRef.current ? `${path}?${viewQueryRef.current}` : path;
    if (window.location.hash === next) return;
    lastWrittenHashRef.current = next;
    window.location.hash = next;
  }, []);

  useEffect(() => {
    const hash = window.location.hash;
    const path = hashPath(hash);
    const mergedQuery = mergeViewAndMomentQuery(hash, viewQuery);
    const next = mergedQuery ? `${path || "#/"}?${mergedQuery}` : path;
    if (next === hash) return;
    window.history.replaceState(
      window.history.state,
      "",
      next || `${window.location.pathname}${window.location.search}`,
    );
  }, [viewQuery]);

  const applyView = useCallback((view: ShowcaseView) => {
    setQuery(view.query);
    setStyleFilter(view.styleFilter);
    setGenreFilter(view.genreFilter);
    setFormatFilter(view.formatFilter);
    setMediumFilter(view.mediumFilter);
    setEditionFilter(view.editionFilter);
    setSeriesFilter(view.seriesFilter);
    setArtistFilter(view.artistFilter);
    setMediaTypeFilter(view.mediaTypeFilter);
    setGroupBy(view.groupBy);
    setOnlyMultiGroups(view.onlyMultiGroups);
    setSort(view.sort);
    setArtistSort(view.artistSort);
    setViewMode(view.viewMode);
  }, []);

  const openRelease = useCallback(
    (releaseId: number) => {
      const origin = pendingOriginRef.current;
      pendingOriginRef.current = null;
      const isAlreadyOpen = selectedReleaseIdRef.current !== null;
      void preloadShowcaseReleaseDetail();
      void fetchReleaseDetail(releaseId);
      setTransitionOrigin(
        !isAlreadyOpen && origin && origin.releaseId === releaseId ? origin : null,
      );
      setInitialMoment(null);
      setHashSilently(`#/release/${releaseId}`);
      setOverlayState(isAlreadyOpen ? "open" : "opening");
      setSelectedReleaseId(releaseId);
    },
    [setHashSilently, fetchReleaseDetail],
  );

  useEffect(() => {
    if (selectedReleaseId === null || !data) return;
    void preloadShowcaseReleaseDetail();
    void fetchReleaseDetail(selectedReleaseId);
  }, [selectedReleaseId, data, fetchReleaseDetail]);

  const tabHashPath = useCallback((tab: ShowcaseTab, yearOverride?: number | null) => {
    if (tab === "dna") return "#/dna";
    if (tab === "year") {
      const targetYear = yearOverride !== undefined ? yearOverride : selectedYearRef.current;
      return targetYear !== null ? `#/year/${targetYear}` : "#/year";
    }
    return "#/";
  }, []);

  const requestCloseRelease = useCallback(() => {
    if (selectedReleaseIdRef.current === null || overlayStateRef.current === "closing") return;
    setOverlayState("closing");
    setHashSilently(tabHashPath(activeTabRef.current));
  }, [setHashSilently, tabHashPath]);

  const handleTabSwitch = useCallback(
    (nextTab: ShowcaseTab) => {
      setFilterOpen(false);
      setMobileSearchOpen(false);
      if (selectedReleaseIdRef.current !== null || overlayStateRef.current !== "closed") {
        lastWrittenHashRef.current = null;
        pendingOriginRef.current = null;
        setDiscFocused(false);
        setSelectedReleaseId(null);
        setInitialMoment(null);
        setOverlayState("closed");
        setTransitionOrigin(null);
      }
      activeTabRef.current = nextTab;
      setActiveTab(nextTab);
      setHashSilently(tabHashPath(nextTab));
      const scrollEl = scrollContainerRef.current;
      if (scrollEl) scrollEl.scrollTop = 0;
    },
    [setHashSilently, tabHashPath],
  );

  const handleSelectYear = useCallback(
    (year: number) => {
      selectedYearRef.current = year;
      setSelectedYear(year);
      if (activeTabRef.current === "year") {
        setHashSilently(`#/year/${year}`);
      }
    },
    [setHashSilently],
  );

  const handleYearDataLoaded = useCallback((payload: ShowcaseYearInVinylData) => {
    setYearData(payload);
    setSelectedYear((cur) => {
      if (cur !== null && payload.years[String(cur)]) return cur;
      const fallback = payload.default_year ?? payload.available_years[0] ?? null;
      selectedYearRef.current = fallback;
      return fallback;
    });
  }, []);

  const finishCloseRelease = useCallback(() => {
    lastWrittenHashRef.current = null;
    setDiscFocused(false);
    setSelectedReleaseId(null);
    setInitialMoment(null);
    setOverlayState("closed");
    setTransitionOrigin(null);
  }, []);

  useEffect(() => {
    const onHash = () => {
      // View changes may rewrite the query before this event arrives, so compare paths only.
      if (
        lastWrittenHashRef.current !== null &&
        hashPath(window.location.hash) === hashPath(lastWrittenHashRef.current)
      ) {
        lastWrittenHashRef.current = null;
        return;
      }
      lastWrittenHashRef.current = null;
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      applyView(readShowcaseView());
      const next = parseShowcaseHash(activeTabRef.current);
      if (next.releaseId !== null) {
        setInitialMoment(next.moment);
        setOverlayState(selectedReleaseIdRef.current === null ? "opening" : "open");
        setSelectedReleaseId(next.releaseId);
        return;
      }
      setInitialMoment(null);
      activeTabRef.current = next.tab;
      setActiveTab(next.tab);
      if (next.tab === "year" && next.year !== null) {
        selectedYearRef.current = next.year;
        setSelectedYear(next.year);
      }
      if (overlayStateRef.current !== "closing") {
        setDiscFocused(false);
        setOverlayState("closed");
        setSelectedReleaseId(null);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [applyView]);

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

  useEffect(
    () => () => {
      cancelPendingReleaseReveal();
      cancelActiveShelfTransition(false);
    },
    [cancelActiveShelfTransition],
  );

  // A new sort or pivot starts from the top. Runs before the shelf transition below
  // so the sweep measures the reset viewport.
  useLayoutEffect(() => {
    if (!scrollResetPendingRef.current) return;
    scrollResetPendingRef.current = false;
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  });

  useLayoutEffect(() => {
    const snap = pendingShelfTransitionRef.current;
    if (!snap || !shelfStageRef.current) return;
    pendingShelfTransitionRef.current = null;
    const seq = ++transitionSeqRef.current;
    const handle = runShelfTransition(shelfStageRef.current, snap, () => {
      if (transitionSeqRef.current !== seq) return;
      activeShelfTransitionRef.current = null;
      isShelfTransitioningRef.current = false;
      setIsShelfTransitioning(false);
    });
    activeShelfTransitionRef.current = handle;
  }, [groupBy, viewMode]);

  const handleGroupSwitch = (nextGroup: CollectionGroupMode) => {
    saveViewPref(GROUP_BY_KEY, nextGroup);
    if (nextGroup === groupBy) return;
    cancelPendingReleaseReveal();
    scrollResetPendingRef.current = true;
    if (viewMode === "grid" && shelfStageRef.current && !prefersReducedMotion()) {
      const dir = getGroupDirection(groupBy, nextGroup);
      const snap = captureShelfSnapshot(shelfStageRef.current, dir);
      cancelActiveShelfTransition(false);
      if (snap) {
        pendingShelfTransitionRef.current = snap;
        isShelfTransitioningRef.current = true;
        setIsShelfTransitioning(true);
      }
    } else {
      cancelActiveShelfTransition();
    }
    setGroupBy(nextGroup);
  };

  const handleSearchChange = (value: string) => {
    setQuery(value);
    const scrollEl = scrollContainerRef.current;
    if (scrollEl && scrollEl.scrollTop > 80) {
      if (typeof scrollEl.scrollTo === "function") {
        scrollEl.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      } else {
        scrollEl.scrollTop = 0;
      }
    }
  };

  const openMobileSearch = useCallback(() => {
    setMobileSearchOpen(true);
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }, []);

  const closeFilters = useCallback((restoreFocus = false) => {
    setFilterOpen(false);
    if (restoreFocus) {
      window.setTimeout(() => filterButtonRef.current?.focus(), 0);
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (selectedReleaseIdRef.current !== null || activeTabRef.current !== "shelf") return;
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

  const seriesCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) {
      if (item.series?.name) {
        map.set(item.series.name, (map.get(item.series.name) ?? 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);

  const artistCounts = useMemo(() => {
    const map = new Map<string, { display: string; count: number }>();
    for (const item of items) {
      for (const artist of extractCleanArtists(item.artists)) {
        const key = artist.toLowerCase();
        const existing = map.get(key);
        if (existing) existing.count += 1;
        else map.set(key, { display: artist, count: 1 });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.display.localeCompare(b.display));
  }, [items]);

  const mediumCounts = useMemo(() => countMediaTypes(items), [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const artistKeys = new Set(artistFilter.map((a) => a.toLowerCase()));
    const list = items.filter((item) => {
      if (styleFilter.length && !item.styles.some((s) => styleFilter.includes(s))) return false;
      if (genreFilter.length && !item.genres.some((g) => genreFilter.includes(g))) return false;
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
          formatEditionStamp(item.edition) || "",
          item.edition?.edition_number || "",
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
        case "purchase_date": {
          const da = a.purchase_date || "";
          const db = b.purchase_date || "";
          const cmp = da.localeCompare(db) * dir;
          return cmp !== 0 ? cmp : a.title.localeCompare(b.title);
        }
        case "artist":
        case "artist_last_name":
        case "title":
          return compareAlphabetically(a, b, sortBy, artistSortNames) * dir;
        case "year":
          return ((a.year ?? 0) - (b.year ?? 0)) * dir;
        case "disc_count":
          return (a.disc_count - b.disc_count) * dir;
      }
    });
    return list;
  }, [
    items,
    query,
    styleFilter,
    genreFilter,
    formatFilter,
    mediumFilter,
    editionFilter,
    seriesFilter,
    artistFilter,
    groupBy,
    mediaTypeFilter,
    sortBy,
    sortDir,
    artistSortNames,
  ]);

  const groupedSections = useMemo(() => {
    if (groupBy === "none") {
      return {
        visibleGroups: [] as GroupedSection[],
        otherItems: [] as ShowcaseRelease[],
        otherLabel: "",
        foldedArtists: 0,
        singleArtistCount: 0,
      };
    }

    const bucketMap = new Map<string, GroupedSection>();
    const otherItems: ShowcaseRelease[] = [];

    for (const item of filtered) {
      if (groupBy === "series") {
        const sName = item.series?.name?.trim();
        if (!sName) {
          otherItems.push(item);
          continue;
        }
        const key = sName.toLowerCase();
        const existing = bucketMap.get(key);
        if (existing) {
          existing.items.push(item);
        } else {
          bucketMap.set(key, {
            key,
            title: sName,
            mediaType: item.series?.media_type ?? "other",
            items: [item],
          });
        }
      } else {
        const artists = extractCleanArtists(item.artists).filter(
          (a) => !VARIOUS_ARTIST_NAMES.has(a.toLowerCase()),
        );
        if (artists.length === 0) {
          otherItems.push(item);
          continue;
        }
        for (const artist of artists) {
          const key = artist.toLowerCase();
          const existing = bucketMap.get(key);
          if (existing) {
            existing.items.push(item);
          } else {
            bucketMap.set(key, { key, title: artist, items: [item] });
          }
        }
      }
    }

    const buckets = Array.from(bucketMap.values());
    const mergedBuckets =
      groupBy === "artist" ? mergeIdenticalArtistGroups(buckets) : buckets;
    const allGroups = mergedBuckets.sort((a, b) => {
      if (groupBy === "artist") return compareArtistGroups(a, b, artistSort, artistSortNames);
      return b.items.length - a.items.length || a.title.localeCompare(b.title);
    });
    const visibleGroups: GroupedSection[] = [];
    let foldedArtists = 0;
    for (const grp of allGroups) {
      // Every franchise keeps its own shelf; only artist grouping can fold 1-record groups.
      if (groupBy === "artist" && onlyMultiGroups && grp.items.length < 2) {
        otherItems.push(...grp.items);
        foldedArtists += 1;
      } else {
        visibleGroups.push(grp);
      }
    }
    // Keep the original shelf order and show each release only once across singleton credits.
    const otherIds = new Set(otherItems.map((it) => it.release_id));
    return {
      visibleGroups,
      otherItems: filtered.filter((it) => otherIds.delete(it.release_id)),
      otherLabel:
        groupBy === "series"
          ? "Standalone / Untagged"
          : foldedArtists > 0
            ? "1-Record & Various Artists"
            : "Various Artists",
      foldedArtists,
      singleArtistCount:
        groupBy === "artist" ? allGroups.filter((grp) => grp.items.length < 2).length : 0,
    };
  }, [filtered, groupBy, onlyMultiGroups, artistSort, artistSortNames]);

  // Every group shares one scale so a CD-only group doesn't outgrow CDs beside LPs elsewhere on the page.
  const pageShelfScale = useMemo(() => inferShelfScale(filtered), [filtered]);

  const activeFilterCount =
    (styleFilter.length ? 1 : 0) +
    (genreFilter.length ? 1 : 0) +
    (formatFilter.length ? 1 : 0) +
    (mediumFilter.length ? 1 : 0) +
    (editionFilter !== "ALL" ? 1 : 0) +
    (seriesFilter.length ? 1 : 0) +
    (artistFilter.length ? 1 : 0) +
    (groupBy === "series" && mediaTypeFilter !== "ALL" ? 1 : 0);

  const hasActiveFilters = activeFilterCount > 0 || query.trim().length > 0;

  const clearFilters = () => {
    setQuery("");
    setStyleFilter([]);
    setGenreFilter([]);
    setFormatFilter([]);
    setMediumFilter([]);
    setEditionFilter("ALL");
    setSeriesFilter([]);
    setArtistFilter([]);
    setMediaTypeFilter("ALL");
  };

  const {
    containerRef: groupPillRef,
    setItemRef: setGroupItemRef,
    pill: groupPill,
  } = useSlidingPill<CollectionGroupMode>(groupBy, [items.length, mobileSearchOpen]);

  const selectedRelease = useMemo(() => {
    if (selectedReleaseId === null) return null;
    const base = items.find((r) => r.release_id === selectedReleaseId) ?? null;
    if (!base) return null;
    const hydrated = hydratedDetails[selectedReleaseId];
    return hydrated ? { ...base, ...hydrated } : base;
  }, [items, selectedReleaseId, hydratedDetails]);

  const guardedSelectRelease = useCallback(
    (releaseId: number) => {
      if (isShelfTransitioningRef.current) return;
      openRelease(releaseId);
    },
    [openRelease],
  );

  const guardedPrepareTransition = useCallback((origin: ReleaseTransitionOrigin) => {
    if (isShelfTransitioningRef.current) return;
    pendingOriginRef.current = origin;
  }, []);

  const { openFromElement: handleOpenDnaRelease } = useReleaseCoverOrigin({
    onSelectRelease: openRelease,
    onPrepareTransition: guardedPrepareTransition,
  });

  const handleOpenYearRelease = handleOpenDnaRelease;

  const yearNavReleases = useMemo(() => {
    if (!yearData || selectedYear === null) return items;
    const recap = yearData.years[String(selectedYear)];
    if (!recap || recap.records.length === 0) return items;
    const byId = new Map(items.map((it) => [it.release_id, it]));
    const matched = recap.records
      .map((r) => byId.get(r.release_id))
      .filter((it): it is ShowcaseRelease => it !== undefined);
    return matched.length > 0 ? matched : items;
  }, [items, yearData, selectedYear]);

  const handleRandomSpin = useCallback(() => {
    if (isShelfTransitioningRef.current || filtered.length === 0) return;
    const pickedId = pickRandomReleaseId(
      filtered.map((r) => r.release_id),
      recentRandomIdsRef.current,
    );
    if (pickedId === null) return;
    recentRandomIdsRef.current = rememberRandomPick(recentRandomIdsRef.current, pickedId);
    pendingOriginRef.current = findVisibleReleaseOrigin(
      pickedId,
      shelfStageRef.current,
      scrollContainerRef.current,
    );
    openRelease(pickedId);
  }, [filtered, openRelease]);

  const backToTopVisible = showBackToTop && overlayState === "closed";
  const isViewingPlayingAlbum = Boolean(
    selectedReleaseId !== null &&
      globalPreview.meta !== null &&
      selectedReleaseId === globalPreview.meta.releaseId &&
      (overlayState === "opening" || overlayState === "open"),
  );
  const showFloatingVinylPuck = Boolean(
    globalPreview.meta !== null && globalPreview.preview.playingKey !== null,
  );
  const canJumpToPlaying = Boolean(
    globalPreview.meta !== null &&
      !(
        isViewingPlayingAlbum &&
        (playingDiscFocused || globalPreview.meta.hasDisc === false)
      ),
  );
  const jumpLabel = isViewingPlayingAlbum
    ? `Focus playing ${globalPreview.meta?.unit || "disc"}`
    : `Open ${globalPreview.meta?.releaseTitle || "playing album"}`;
  const handleJumpToPlaying = () => {
    if (!globalPreview.meta) return;
    if (isViewingPlayingAlbum) {
      setFocusPlayingDiscSeq((s) => s + 1);
    } else {
      pendingOriginRef.current =
        selectedReleaseIdRef.current === null
          ? findVisibleReleaseOrigin(
              globalPreview.meta.releaseId,
              scrollContainerRef.current,
              scrollContainerRef.current,
            )
          : null;
      openRelease(globalPreview.meta.releaseId);
    }
  };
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
        setSort(sort);
      }}
    />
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
              options={mediumCounts.map(([name, count]) => ({ value: name, label: name, count }))}
              selected={mediumFilter}
              onChange={setMediumFilter}
            />
          )}
          <MultiSelectFilter
            label="Format"
            ariaLabel="Filter by format"
            allLabel="All Formats"
            options={(data?.facets.formats ?? []).map((f) => ({ value: f, label: f }))}
            selected={formatFilter}
            onChange={setFormatFilter}
          />
          <MultiSelectFilter
            label="Artist"
            ariaLabel="Filter by artist"
            allLabel="All Artists"
            options={artistCounts.map((entry) => ({
              value: entry.display,
              label: entry.display,
              count: entry.count,
            }))}
            selected={artistFilter}
            onChange={setArtistFilter}
          />
          <MultiSelectFilter
            label="Genre"
            ariaLabel="Filter by genre"
            allLabel="All Genres"
            options={(data?.facets.genres ?? []).map((g) => ({ value: g, label: g }))}
            selected={genreFilter}
            onChange={setGenreFilter}
          />
          <MultiSelectFilter
            label="Style"
            ariaLabel="Filter by style"
            allLabel="All Styles"
            options={styleCounts.map(([name, count]) => ({ value: name, label: name, count }))}
            selected={styleFilter}
            onChange={setStyleFilter}
          />
          <MultiSelectFilter
            label="Franchise"
            ariaLabel="Filter by franchise"
            allLabel="All Franchises"
            options={[
              { value: "__UNTAGGED__", label: "Standalone / Untagged" },
              ...seriesCounts.map(([name, count]) => ({ value: name, label: name, count })),
            ]}
            selected={seriesFilter}
            onChange={setSeriesFilter}
          />
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
              Edition
            </div>
            <select
              aria-label="Filter by edition"
              value={editionFilter}
              onChange={(e) =>
                setEditionFilter(e.target.value as "ALL" | "NUMBERED" | "TRACKED")
              }
              className={selectCls}
            >
              <option value="ALL">All Editions</option>
              <option value="NUMBERED">Numbered Editions</option>
              <option value="TRACKED">Tracked Copy #</option>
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

  const hideHeader = discFocused && selectedRelease !== null && overlayState !== "closing";
  const immersiveHeader = overlayState === "opening" || overlayState === "open";
  const rawGithubUrl = data?.github_url?.trim() || "";
  const safeGithubUrl =
    rawGithubUrl.startsWith("https://") || rawGithubUrl.startsWith("http://")
      ? rawGithubUrl
      : null;

  const {
    containerRef: navPillRef,
    setItemRef: setNavItemRef,
    pill: navPill,
  } = useSlidingPill<ShowcaseTab>(activeTab, [Boolean(safeGithubUrl), Boolean(data)]);

  return (
    <DetailOverlayShell
      hideHeader={hideHeader}
      scrollContainerRef={scrollContainerRef}
      overlayScrollRef={overlayScrollRef}
      overlayState={overlayState}
      baseMainClassName="mx-auto max-w-[1160px] px-4 pb-10 pt-4 sm:px-9 sm:pt-5"
      header={
          <header
            aria-hidden={hideHeader || undefined}
            data-immersive={immersiveHeader ? "true" : "false"}
            className="relative z-30 px-4 transition-colors duration-300 sm:px-9"
          >
            <div className="mx-auto flex max-w-[1160px] items-baseline justify-between gap-2 border-b border-[rgba(242,236,225,0.13)] pb-3 pt-4 transition-colors duration-300 sm:gap-4 md:pb-3.5 md:pt-5">
              <div className="flex min-w-0 items-baseline gap-2.5 sm:gap-4">
                <button
                  type="button"
                  onClick={() => {
                    clearFilters();
                    setGroupBy("none");
                    setMobileSearchOpen(false);
                    setFilterOpen(false);
                    activeTabRef.current = "shelf";
                    setActiveTab("shelf");
                    if (selectedReleaseIdRef.current !== null) {
                      requestCloseRelease();
                    } else {
                      setHashSilently("#/");
                    }
                    scrollContainerRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
                  }}
                  className="truncate whitespace-nowrap font-serif text-[19px] font-medium tracking-[-0.012em] text-[#f2ece1] transition hover:text-[#d6a054] sm:text-[23px] md:text-[25px]"
                >
                  {data?.title || "Vinyl Archive"}
                </button>
                {data && (
                  <div
                    className={`hidden shrink-0 font-mono text-[10.5px] tracking-[0.05em] tabular-nums transition-colors duration-300 sm:block ${
                      immersiveHeader ? "text-[rgba(246,241,232,0.72)]" : "text-[#a39686]"
                    }`}
                  >
                    {data.total_records}{" "}
                    {hasNonVinyl
                      ? data.total_records === 1
                        ? "Release"
                        : "Releases"
                      : data.total_records === 1
                        ? "Record"
                        : "Records"}{" "}
                    ·{" "}
                    {hasNonVinyl
                      ? mediaUnits
                      : `${data.total_discs} ${data.total_discs === 1 ? "LP" : "LPs"}`}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2 sm:gap-5">
                <nav
                  ref={navPillRef}
                  aria-label="Primary"
                  className="relative flex items-center gap-2.5 sm:gap-5"
                >
                  {navPill.width > 0 && (
                    <span
                      aria-hidden="true"
                      data-testid="showcase-nav-pill"
                      className="nav-pill-indicator pointer-events-none absolute -bottom-[3px] left-0 h-[1.5px] bg-[#d6a054]"
                      style={{
                        width: `${navPill.width}px`,
                        transform: `translate3d(${navPill.left}px, 0, 0)`,
                        transition: navPill.ready
                          ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), width 280ms cubic-bezier(0.32, 0.72, 0, 1)"
                          : "none",
                      }}
                    />
                  )}
                  <button
                    ref={setNavItemRef("shelf")}
                    type="button"
                    aria-current={activeTab === "shelf" ? "page" : undefined}
                    onClick={() => handleTabSwitch("shelf")}
                    className={`relative z-10 whitespace-nowrap py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] transition active:scale-[0.97] sm:text-[10.5px] sm:tracking-[0.08em] ${
                      activeTab === "shelf"
                        ? immersiveHeader
                          ? "text-[#f6f1e8]"
                          : "text-[#f2ece1]"
                        : immersiveHeader
                          ? "text-[rgba(246,241,232,0.68)] hover:text-[#f6f1e8]"
                          : "text-[#a39686] hover:text-[#f2ece1]"
                    }`}
                  >
                    Shelf
                  </button>
                  <button
                    ref={setNavItemRef("dna")}
                    type="button"
                    aria-label="Collector DNA"
                    aria-current={activeTab === "dna" ? "page" : undefined}
                    onClick={() => handleTabSwitch("dna")}
                    className={`relative z-10 whitespace-nowrap py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] transition active:scale-[0.97] sm:text-[10.5px] sm:tracking-[0.08em] ${
                      activeTab === "dna"
                        ? immersiveHeader
                          ? "text-[#f6f1e8]"
                          : "text-[#f2ece1]"
                        : immersiveHeader
                          ? "text-[rgba(246,241,232,0.68)] hover:text-[#f6f1e8]"
                          : "text-[#a39686] hover:text-[#f2ece1]"
                    }`}
                  >
                    <span className="sm:hidden">DNA</span>
                    <span className="hidden sm:inline">Collector DNA</span>
                  </button>
                  <button
                    ref={setNavItemRef("year")}
                    type="button"
                    aria-label="Year in Vinyl"
                    aria-current={activeTab === "year" ? "page" : undefined}
                    onClick={() => handleTabSwitch("year")}
                    className={`relative z-10 whitespace-nowrap py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] transition active:scale-[0.97] sm:text-[10.5px] sm:tracking-[0.08em] ${
                      activeTab === "year"
                        ? immersiveHeader
                          ? "text-[#f6f1e8]"
                          : "text-[#f2ece1]"
                        : immersiveHeader
                          ? "text-[rgba(246,241,232,0.68)] hover:text-[#f6f1e8]"
                          : "text-[#a39686] hover:text-[#f2ece1]"
                    }`}
                  >
                    <span className="sm:hidden">Year</span>
                    <span className="hidden sm:inline">Year in Vinyl</span>
                  </button>
                </nav>
                <RoomLightControl
                  toneClassName={
                    immersiveHeader ? "text-[rgba(246,241,232,0.72)]" : "text-[#a39686]"
                  }
                />
                {safeGithubUrl && (
                  <a
                    href={safeGithubUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="View source on GitHub"
                    title="View source on GitHub"
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border px-2 py-1 font-mono text-[10px] uppercase tracking-[0.08em] transition-colors duration-300 hover:border-[#d6a054]/55 hover:text-[#f2ece1] ${
                      immersiveHeader
                        ? "border-[rgba(246,241,232,0.22)] text-[rgba(246,241,232,0.72)]"
                        : "border-[rgba(242,236,225,0.14)] text-[#a39686]"
                    }`}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 16 16"
                      className="h-3.5 w-3.5 fill-current"
                    >
                      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
                    </svg>
                    <span className="hidden sm:inline">GitHub</span>
                  </a>
                )}
              </div>
            </div>
          </header>
      }
      overlay={
        selectedRelease ? (
          <Suspense fallback={null}>
            <ShowcaseReleaseDetail
              release={selectedRelease}
              siteTitle={data?.title}
              initialMoment={initialMoment}
              headerCollapsed={hideHeader}
              navReleases={
                activeTab === "dna"
                  ? items
                  : activeTab === "year"
                    ? yearNavReleases
                    : filtered
              }
              transitionOrigin={transitionOrigin}
              isClosing={overlayState === "closing"}
              baseScrollRef={scrollContainerRef}
              onOpenAnimationEnd={() =>
                setOverlayState((cur) => (cur === "opening" ? "open" : cur))
              }
              onCloseAnimationEnd={finishCloseRelease}
              onBack={requestCloseRelease}
              backLabel={
                activeTab === "dna"
                  ? "Collector DNA"
                  : activeTab === "year"
                    ? "Year in Vinyl"
                    : "Collection"
              }
              onDiscFocusChange={setDiscFocused}
              onSelectRelease={openRelease}
              onFilterSeries={(name) => {
                activeTabRef.current = "shelf";
                setActiveTab("shelf");
                requestCloseRelease();
                setSeriesFilter([name]);
                setArtistFilter([]);
                setGroupBy("none");
              }}
              onFilterArtist={(artist) => {
                activeTabRef.current = "shelf";
                setActiveTab("shelf");
                requestCloseRelease();
                setArtistFilter([artist]);
                setSeriesFilter([]);
                setGroupBy("none");
              }}
              artistWebsites={data?.artist_websites}
              globalPreview={globalPreview}
              focusPlayingDiscSeq={focusPlayingDiscSeq}
              onPlayingDiscFocusedChange={setPlayingDiscFocused}
            />
          </Suspense>
        ) : null
      }
      viewportExtras={
        <>
          {puckEverActive || showFloatingVinylPuck ? (
            <Suspense fallback={null}>
              <FloatingVinylPuck
                open={showFloatingVinylPuck}
                meta={globalPreview.meta}
                preview={globalPreview.preview}
                hasNext={globalPreview.hasNext}
                onNext={globalPreview.skipNext}
                canJump={canJumpToPlaying}
                jumpLabel={jumpLabel}
                onJump={handleJumpToPlaying}
                isViewingPlayingAlbum={isViewingPlayingAlbum}
                corner={puckCorner}
                onCornerChange={setPuckCorner}
                docked={puckDocked}
                onDockedChange={handlePuckDockedChange}
              />
            </Suspense>
          ) : null}

          <NewVersionBanner indexUrl="./index.html" />

          <button
            type="button"
            data-testid="back-to-top-btn"
            data-lifted={showFloatingVinylPuck && puckCorner === "bottom-right" ? "true" : "false"}
            data-visible={backToTopVisible ? "true" : "false"}
            aria-label="Back to top"
            title="Back to top"
            aria-hidden={!backToTopVisible || undefined}
            tabIndex={backToTopVisible ? 0 : -1}
            onClick={() => {
              const el = scrollContainerRef.current;
              if (!el) return;
              if (typeof el.scrollTo === "function") {
                el.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
              } else {
                el.scrollTop = 0;
              }
            }}
            className="back-to-top-btn fixed bottom-[calc(20px+env(safe-area-inset-bottom,0px))] right-[22px] z-[15] inline-flex h-[38px] w-[38px] items-center justify-center rounded-[3px] border border-[rgba(242,236,225,0.22)] bg-[#1d1915] text-[#f2ece1] shadow-[0_10px_28px_rgba(0,0,0,0.62)] hover:border-[#d6a054] hover:text-[#d6a054] sm:bottom-7 sm:right-[35px] sm:h-10 sm:w-10"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </>
      }
    >
            {error && (
              <div className="mb-4 rounded-[2px] border border-[#d98276]/40 bg-[#d98276]/10 px-4 py-3 text-xs text-[#f2ece1]">
                {error}
              </div>
            )}

            {activeTab === "dna" ? (
              loading ? (
                <div className="py-24 text-center font-serif italic text-base text-[#a39686]">
                  Loading collection…
                </div>
              ) : (
                <Suspense
                  fallback={
                    <div className="py-24 text-center font-serif italic text-base text-[#a39686]">
                      Loading Collector DNA…
                    </div>
                  }
                >
                  <ShowcaseDnaView
                    items={items}
                    totalRecords={data?.total_records ?? items.length}
                    overlayOpen={overlayState !== "closed"}
                    onOpenRelease={handleOpenDnaRelease}
                    formatCoverSrc={formatSmallCoverSrc}
                  />
                </Suspense>
              )
            ) : activeTab === "year" ? (
              <Suspense
                fallback={
                  <div className="py-24 text-center font-serif italic text-base text-[#a39686]">
                    Loading Year in Vinyl…
                  </div>
                }
              >
                <ShowcaseYearView
                  selectedYear={selectedYear}
                  onSelectYear={handleSelectYear}
                  cachedData={yearData}
                  onDataLoaded={handleYearDataLoaded}
                  onOpenRelease={handleOpenYearRelease}
                  formatCoverSrc={formatSmallCoverSrc}
                />
              </Suspense>
            ) : (
              <div className="space-y-6">
              <div
                data-testid="collection-utility-bar"
                className="sticky-utility-bar sticky top-0 z-10 -mx-4 -mt-4 flex flex-col gap-2 border-b border-[rgba(242,236,225,0.10)] px-4 pb-2 pt-2 sm:-mx-9 sm:-mt-5 sm:gap-2.5 sm:px-9 sm:pb-2.5 sm:pt-4"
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
                    onChange={(e) => handleSearchChange(e.target.value)}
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
                    placeholder="Search title, artist, label, catalog #, or track... (/ or ⌘K)"
                    className="w-full bg-transparent text-[13px] text-[#f2ece1] placeholder:text-[#796d5e] focus:outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => {
                        handleSearchChange("");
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
                  } flex-wrap items-center justify-end gap-x-2 gap-y-2 sm:gap-3 md:gap-5`}
                >
                  <div ref={groupPillRef} className="relative mr-auto flex items-center gap-2.5 sm:gap-4">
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

                  <div className="flex items-center gap-1.5 sm:gap-2">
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
                        onClick={() => handleViewSwitch("grid")}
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
                        onClick={() => handleViewSwitch("table")}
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
                      <span className="hidden sm:inline">Random Spin</span>
                    </button>

                    <div ref={filterAnchorRef} className="relative">
                      <button
                        ref={filterButtonRef}
                        type="button"
                        aria-label={
                          activeFilterCount > 0
                            ? `Filters (${activeFilterCount} active)`
                            : "Filters"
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

              {groupBy !== "none" && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(242,236,225,0.08)] pb-3">
                  {groupBy === "artist" && recordSortControls}
                  {groupBy === "series" && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {MEDIA_TYPE_PILLS.map((pill) => (
                        <button
                          key={pill.value}
                          type="button"
                          onClick={() => setMediaTypeFilter(pill.value)}
                          className={`rounded-[2px] border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] transition ${
                            mediaTypeFilter === pill.value
                              ? "border-[#d6a054] bg-[#d6a054] font-semibold text-[#161310]"
                              : "border-[rgba(242,236,225,0.13)] text-[#a39686] hover:text-[#f2ece1]"
                          }`}
                        >
                          {pill.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {groupBy === "artist" && groupedSections.singleArtistCount > 0 && (
                    <button
                      type="button"
                      aria-pressed={!onlyMultiGroups}
                      onClick={() => setOnlyMultiGroups((cur) => !cur)}
                      className={`rounded-[2px] border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] transition ${
                        onlyMultiGroups
                          ? "border-[rgba(242,236,225,0.13)] text-[#a39686] hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
                          : "border-[#d6a054]/45 bg-[#d6a054]/15 text-[#d6a054]"
                      }`}
                    >
                      {onlyMultiGroups
                        ? `Include 1-Record (${groupedSections.singleArtistCount})`
                        : "2+ Records Only"}
                    </button>
                  )}
                </div>
              )}

              {loading ? (
                <div className="py-24 text-center font-serif italic text-base text-[#a39686]">
                  Loading collection…
                </div>
              ) : filtered.length === 0 ? (
                <div className="py-20 text-center">
                  <p className="font-serif text-lg text-[#f2ece1]">
                    {items.length
                      ? hasNonVinyl
                        ? "No matching releases"
                        : "No matching pressings"
                      : "No records yet"}
                  </p>
                  <p className="mt-1 text-xs text-[#796d5e]">
                    {items.length
                      ? "Try clearing your search or active filter selection."
                      : "Records will appear here after the first collection overview is imported."}
                  </p>
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="mt-4 rounded-[2px] border border-[#d6a054]/50 px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[#d6a054] hover:bg-[#d6a054]/10"
                    >
                      Clear Filters
                    </button>
                  )}
                </div>
              ) : (
                <div
                  ref={shelfStageRef}
                  data-shelf-transitioning={isShelfTransitioning ? "true" : undefined}
                  onPointerOver={(e) => {
                    const id = findCardReleaseId(e.target);
                    if (id !== null) prefetchCardIntent(id, false);
                    else cancelHoverPrefetch();
                  }}
                  onPointerLeave={cancelHoverPrefetch}
                  onPointerDownCapture={(e) => {
                    const id = findCardReleaseId(e.target);
                    if (id !== null) prefetchCardIntent(id, true);
                  }}
                  onFocusCapture={(e) => {
                    const id = findCardReleaseId(e.target);
                    if (id !== null) prefetchCardIntent(id, true);
                  }}
                  className={isShelfTransitioning ? "shelf-stage-transitioning relative" : "relative"}
                >
                  {groupBy !== "none" ? (
                    <div className="space-y-10">
                      {groupedSections.visibleGroups.map((group) => (
                        <section key={group.key} className="space-y-5">
                          <div className="shelf-group-header flex flex-wrap items-baseline justify-between gap-2 border-b border-[rgba(242,236,225,0.12)] pb-2">
                            <div className="flex flex-wrap items-baseline gap-2.5">
                              <h2 className="font-serif text-[22px] font-medium text-[#f2ece1]">
                                {group.title}
                              </h2>
                              {group.mediaType && (
                                <span className="font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#d6a054]">
                                  {mediaTypeLabel(group.mediaType)}
                                </span>
                              )}
                              <span className="font-mono text-[10px] tracking-[0.05em] text-[#796d5e] tabular-nums">
                                {group.items.length}{" "}
                                {group.items.length === 1 ? "record" : "records"}
                              </span>
                            </div>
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
                              className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#a39686] transition hover:text-[#d6a054]"
                            >
                              Filter
                            </button>
                          </div>
                          {viewMode === "grid" ? (
                            <WalnutShelfGrid
                              items={group.items}
                              cols={shelfCols}
                              onSelect={guardedSelectRelease}
                              onPrepareTransition={guardedPrepareTransition}
                              interactionLocked={isShelfTransitioning}
                              captionMode="showcase"
                              formatCoverSrc={formatShelfCoverSrc}
                              shelfScale={pageShelfScale}
                            />
                          ) : (
                            <ReleaseTable
                              items={group.items}
                              onSelect={guardedSelectRelease}
                              onPrepareTransition={guardedPrepareTransition}
                              interactionLocked={isShelfTransitioning}
                              showcase
                              formatCoverSrc={formatSmallCoverSrc}
                            />
                          )}
                        </section>
                      ))}

                      {groupedSections.otherItems.length > 0 && (
                        <section className="shelf-footer-block border-t border-[rgba(242,236,225,0.08)] pt-4">
                          <div className="flex items-center gap-4">
                            <button
                              type="button"
                              onClick={() => setShowOtherBucket((cur) => !cur)}
                              className="flex min-w-0 flex-1 items-center justify-between py-2 text-left text-xs text-[#a39686] transition hover:text-[#f2ece1]"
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
                            {groupedSections.foldedArtists > 0 && (
                              <button
                                type="button"
                                onClick={() => setOnlyMultiGroups(false)}
                                className="shrink-0 font-mono text-[10px] uppercase tracking-[0.08em] text-[#d6a054] hover:text-[#f2ece1]"
                              >
                                Give each artist a shelf
                              </button>
                            )}
                          </div>
                          {(showOtherBucket || groupedSections.visibleGroups.length === 0) && (
                            <div className="pt-4">
                              {viewMode === "grid" ? (
                                <WalnutShelfGrid
                                  items={groupedSections.otherItems}
                                  cols={shelfCols}
                                  onSelect={guardedSelectRelease}
                                  onPrepareTransition={guardedPrepareTransition}
                                  interactionLocked={isShelfTransitioning}
                                  captionMode="showcase"
                                  formatCoverSrc={formatShelfCoverSrc}
                                  shelfScale={pageShelfScale}
                                />
                              ) : (
                                <ReleaseTable
                                  items={groupedSections.otherItems}
                                  onSelect={guardedSelectRelease}
                                  onPrepareTransition={guardedPrepareTransition}
                                  interactionLocked={isShelfTransitioning}
                                  showcase
                                  formatCoverSrc={formatSmallCoverSrc}
                                />
                              )}
                            </div>
                          )}
                        </section>
                      )}
                    </div>
                  ) : viewMode === "grid" ? (
                    <WalnutShelfGrid
                      items={filtered}
                      cols={shelfCols}
                      onSelect={guardedSelectRelease}
                      onPrepareTransition={guardedPrepareTransition}
                      interactionLocked={isShelfTransitioning}
                      captionMode="showcase"
                      formatCoverSrc={formatShelfCoverSrc}
                    />
                  ) : (
                    <ReleaseTable
                      items={filtered}
                      onSelect={guardedSelectRelease}
                      onPrepareTransition={guardedPrepareTransition}
                      interactionLocked={isShelfTransitioning}
                      showcase
                      formatCoverSrc={formatSmallCoverSrc}
                    />
                  )}
                </div>
              )}
              </div>
            )}
            {safeGithubUrl && !loading && (
              <footer className="mt-14 flex flex-wrap items-center justify-between gap-3 border-t border-[rgba(242,236,225,0.09)] pt-5 font-mono text-[10px] tracking-[0.06em] text-[#796d5e]">
                <span>Static read-only showcase · Self-hosted vinyl archive</span>
                <a
                  href={safeGithubUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 uppercase tracking-[0.08em] text-[#a39686] transition hover:text-[#d6a054]"
                >
                  <span>Built with open source · GitHub</span>
                </a>
              </footer>
            )}
    </DetailOverlayShell>
  );
}

export default ShowcaseApp;
