import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUp,
  ArrowUpNarrowWide,
  ChevronDown,
  ChevronRight,
  Grid3x3,
  List,
  Search,
  Shuffle,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  FloatingVinylPuck,
  type PuckCorner,
  readSavedPuckCorner,
} from "./components/FloatingVinylPuck";
import { ReleaseTable } from "./components/ReleaseTable";
import { ShowcaseReleaseDetail } from "./components/ShowcaseReleaseDetail";
import { WalnutShelfGrid } from "./components/WalnutShelfGrid";
import {
  extractCleanArtists,
  extractFormatTags,
  formatEditionStamp,
  isDiscogsNumberedFormat,
} from "./lib/format";
import { mediaTypeLabel } from "./lib/mediaType";
import { pickRandomReleaseId, rememberRandomPick } from "./lib/randomSpin";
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
} from "./lib/transitionOrigin";
import { prefersReducedMotion } from "./lib/useAnimatedMount";
import { useSlidingPill } from "./lib/useSlidingPill";
import { useGlobalTrackPreview } from "./lib/useTrackPreviewAudio";
import { warmSharedVinylOverlays } from "./lib/vinylTexture";
import type {
  ShowcaseCollectionData,
  ShowcaseRelease,
  ShowcaseSortKey,
} from "./showcaseTypes";
import type { CollectionGroupMode, ReleaseTransitionOrigin, SeriesMediaType } from "./types";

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

function parseReleaseHash(): number | null {
  const parts = window.location.hash
    .replace(/^#\/?/, "")
    .split("?")[0]
    .toLowerCase()
    .split("/");
  if (parts[0] === "release" && parts[1]) {
    const parsed = Number.parseInt(parts[1], 10);
    if (Number.isInteger(parsed) && parsed > 0 && String(parsed) === parts[1]) {
      return parsed;
    }
  }
  return null;
}

export function ShowcaseApp() {
  const [data, setData] = useState<ShowcaseCollectionData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [styleFilter, setStyleFilter] = useState("ALL");
  const [genreFilter, setGenreFilter] = useState("ALL");
  const [formatFilter, setFormatFilter] = useState("ALL");
  const [editionFilter, setEditionFilter] = useState<"ALL" | "NUMBERED" | "TRACKED">("ALL");
  const [seriesFilter, setSeriesFilter] = useState("ALL");
  const [artistFilter, setArtistFilter] = useState("ALL");
  const [mediaTypeFilter, setMediaTypeFilter] = useState<"ALL" | SeriesMediaType>("ALL");
  const [groupBy, setGroupBy] = useState<CollectionGroupMode>("none");
  const [onlyMultiGroups, setOnlyMultiGroups] = useState(true);
  const [showOtherBucket, setShowOtherBucket] = useState(false);
  const [sortBy, setSortBy] = useState<ShowcaseSortKey>("purchase_date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");

  const [shelfCols, setShelfCols] = useState<number>(() => getShelfCols());
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => getIsMobileViewport());
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [isShelfTransitioning, setIsShelfTransitioning] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);

  const [selectedReleaseId, setSelectedReleaseId] = useState<number | null>(() =>
    parseReleaseHash(),
  );
  const [overlayState, setOverlayState] = useState<"closed" | "opening" | "open" | "closing">(
    () => (parseReleaseHash() !== null ? "open" : "closed"),
  );
  const [transitionOrigin, setTransitionOrigin] = useState<ReleaseTransitionOrigin | null>(null);
  const [discFocused, setDiscFocused] = useState(false);
  const [playingDiscFocused, setPlayingDiscFocused] = useState(false);
  const [focusPlayingDiscSeq, setFocusPlayingDiscSeq] = useState(0);
  const [puckCorner, setPuckCorner] = useState<PuckCorner>(() => readSavedPuckCorner());
  const globalPreview = useGlobalTrackPreview();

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
  const selectedReleaseIdRef = useRef<number | null>(selectedReleaseId);
  selectedReleaseIdRef.current = selectedReleaseId;
  const overlayStateRef = useRef(overlayState);
  overlayStateRef.current = overlayState;
  const transitionSeqRef = useRef(0);
  const isShelfTransitioningRef = useRef(false);
  const recentRandomIdsRef = useRef<number[]>([]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch("./data/collection.json", { cache: "no-cache" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Could not load collection (${res.status})`);
        return (await res.json()) as ShowcaseCollectionData;
      })
      .then((payload) => {
        if (cancelled) return;
        setData(payload);
        if (payload.title) document.title = payload.title;
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load collection");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const items = data?.items ?? [];

  useEffect(() => {
    if (items.length === 0) return;
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      const id = (
        window as Window & {
          requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
          cancelIdleCallback: (id: number) => void;
        }
      ).requestIdleCallback(() => warmSharedVinylOverlays(), { timeout: 1000 });
      return () => {
        (window as Window & { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(id);
      };
    }
    const timer = globalThis.setTimeout(() => warmSharedVinylOverlays(), 400);
    return () => globalThis.clearTimeout(timer);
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
  }, [overlayState]);

  const setHashSilently = useCallback((path: string) => {
    if (window.location.hash === path) return;
    lastWrittenHashRef.current = path;
    window.location.hash = path;
  }, []);

  const openRelease = useCallback(
    (releaseId: number) => {
      const origin = pendingOriginRef.current;
      pendingOriginRef.current = null;
      const isAlreadyOpen = selectedReleaseIdRef.current !== null;
      setTransitionOrigin(
        !isAlreadyOpen && origin && origin.releaseId === releaseId ? origin : null,
      );
      setHashSilently(`#/release/${releaseId}`);
      setOverlayState(isAlreadyOpen ? "open" : "opening");
      setSelectedReleaseId(releaseId);
    },
    [setHashSilently],
  );

  const requestCloseRelease = useCallback(() => {
    if (selectedReleaseIdRef.current === null || overlayStateRef.current === "closing") return;
    setOverlayState("closing");
    setHashSilently("#/");
  }, [setHashSilently]);

  const finishCloseRelease = useCallback(() => {
    lastWrittenHashRef.current = null;
    setDiscFocused(false);
    setSelectedReleaseId(null);
    setOverlayState("closed");
    setTransitionOrigin(null);
  }, []);

  useEffect(() => {
    const onHash = () => {
      if (
        lastWrittenHashRef.current !== null &&
        window.location.hash === lastWrittenHashRef.current
      ) {
        lastWrittenHashRef.current = null;
        return;
      }
      lastWrittenHashRef.current = null;
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      const nextId = parseReleaseHash();
      if (nextId !== null) {
        setOverlayState(selectedReleaseIdRef.current === null ? "opening" : "open");
        setSelectedReleaseId(nextId);
        return;
      }
      if (overlayStateRef.current !== "closing") {
        setDiscFocused(false);
        setOverlayState("closed");
        setSelectedReleaseId(null);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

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
    if (nextGroup === groupBy) return;
    cancelPendingReleaseReveal();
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
      if (selectedReleaseIdRef.current !== null) return;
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (styleFilter !== "ALL" && !item.styles.includes(styleFilter)) return false;
      if (genreFilter !== "ALL" && !item.genres.includes(genreFilter)) return false;
      if (formatFilter !== "ALL" && !extractFormatTags(item.formats).includes(formatFilter)) {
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
          return (a.artists[0] || "").localeCompare(b.artists[0] || "") * dir;
        case "year":
          return ((a.year ?? 0) - (b.year ?? 0)) * dir;
        case "disc_count":
          return (a.disc_count - b.disc_count) * dir;
        default:
          return a.title.localeCompare(b.title) * dir;
      }
    });
    return list;
  }, [
    items,
    query,
    styleFilter,
    genreFilter,
    formatFilter,
    editionFilter,
    seriesFilter,
    artistFilter,
    groupBy,
    mediaTypeFilter,
    sortBy,
    sortDir,
  ]);

  const groupedSections = useMemo(() => {
    if (groupBy === "none") {
      return {
        visibleGroups: [] as GroupedSection[],
        otherItems: [] as ShowcaseRelease[],
        otherLabel: "",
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

    const allGroups = Array.from(bucketMap.values()).sort(
      (a, b) => b.items.length - a.items.length || a.title.localeCompare(b.title),
    );
    const visibleGroups: GroupedSection[] = [];
    for (const grp of allGroups) {
      if (onlyMultiGroups && grp.items.length < 2) {
        otherItems.push(...grp.items);
      } else {
        visibleGroups.push(grp);
      }
    }
    const dedupedOther = Array.from(
      new Map(otherItems.map((it) => [it.release_id, it])).values(),
    );
    return {
      visibleGroups,
      otherItems: dedupedOther,
      otherLabel: groupBy === "series" ? "Standalone / Untagged" : "Single / Various Artists",
    };
  }, [filtered, groupBy, onlyMultiGroups]);

  const activeFilterCount =
    (styleFilter !== "ALL" ? 1 : 0) +
    (genreFilter !== "ALL" ? 1 : 0) +
    (formatFilter !== "ALL" ? 1 : 0) +
    (editionFilter !== "ALL" ? 1 : 0) +
    (seriesFilter !== "ALL" ? 1 : 0) +
    (artistFilter !== "ALL" ? 1 : 0) +
    (groupBy === "series" && mediaTypeFilter !== "ALL" ? 1 : 0) +
    (sortBy !== "purchase_date" || sortDir !== "desc" ? 1 : 0);

  const hasActiveFilters = activeFilterCount > 0 || query.trim().length > 0;

  const clearFilters = () => {
    setQuery("");
    setStyleFilter("ALL");
    setGenreFilter("ALL");
    setFormatFilter("ALL");
    setEditionFilter("ALL");
    setSeriesFilter("ALL");
    setArtistFilter("ALL");
    setMediaTypeFilter("ALL");
    setSortBy("purchase_date");
    setSortDir("desc");
  };

  const {
    containerRef: groupPillRef,
    setItemRef: setGroupItemRef,
    pill: groupPill,
  } = useSlidingPill<CollectionGroupMode>(groupBy, [items.length, mobileSearchOpen]);

  const selectedRelease = useMemo(
    () =>
      selectedReleaseId !== null
        ? items.find((r) => r.release_id === selectedReleaseId) ?? null
        : null,
    [items, selectedReleaseId],
  );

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
    globalPreview.meta !== null && !(isViewingPlayingAlbum && playingDiscFocused),
  );
  const jumpLabel = isViewingPlayingAlbum
    ? "Focus playing vinyl"
    : `Open ${globalPreview.meta?.releaseTitle || "playing album"}`;
  const handleJumpToPlaying = () => {
    if (!globalPreview.meta) return;
    if (isViewingPlayingAlbum) {
      setFocusPlayingDiscSeq((s) => s + 1);
    } else {
      pendingOriginRef.current = null;
      openRelease(globalPreview.meta.releaseId);
    }
  };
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
              {(data?.facets.genres ?? []).map((g) => (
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
              {(data?.facets.formats ?? []).map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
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

        <div className="min-w-0">
          <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
            Sort Order
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <select
              aria-label="Sort by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as ShowcaseSortKey)}
              className={`${selectCls} flex-1`}
            >
              <option value="purchase_date">Recently Purchased</option>
              <option value="title">Title</option>
              <option value="artist">Artist</option>
              <option value="year">Release Year</option>
              <option value="disc_count">Disc Count</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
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

  const hideHeader = discFocused && selectedRelease !== null && overlayState !== "closing";
  const immersiveHeader = overlayState === "opening" || overlayState === "open";
  const rawGithubUrl = data?.github_url?.trim() || "";
  const safeGithubUrl =
    rawGithubUrl.startsWith("https://") || rawGithubUrl.startsWith("http://")
      ? rawGithubUrl
      : null;

  return (
    <div className="listening-stage relative flex h-[100dvh] flex-col overflow-hidden text-[#f2ece1]">
      <div
        data-testid="detail-backdrop-slot"
        aria-hidden="true"
        className="detail-backdrop-slot pointer-events-none fixed inset-0 z-[18] overflow-hidden"
      />
      <div
        data-testid="layout-header-shell"
        data-collapsed={hideHeader ? "true" : "false"}
        className="layout-header-collapse relative z-30 shrink-0"
      >
        <div className="collapse-inner">
          <header
            aria-hidden={hideHeader || undefined}
            data-immersive={immersiveHeader ? "true" : "false"}
            className="relative z-30 px-4 transition-colors duration-300 sm:px-9"
          >
            <div className="mx-auto flex max-w-[1160px] items-baseline justify-between gap-4 border-b border-[rgba(242,236,225,0.13)] pb-3 pt-4 transition-colors duration-300 md:pb-3.5 md:pt-5">
              <button
                type="button"
                onClick={() => {
                  clearFilters();
                  setGroupBy("none");
                  setMobileSearchOpen(false);
                  if (selectedReleaseId !== null) requestCloseRelease();
                  scrollContainerRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
                }}
                className="whitespace-nowrap font-serif text-[23px] font-medium tracking-[-0.012em] text-[#f2ece1] transition hover:text-[#d6a054] md:text-[25px]"
              >
                {data?.title || "Vinyl Archive"}
              </button>
              <div className="flex min-w-0 items-center gap-3 sm:gap-4">
                {data && (
                  <div
                    className={`truncate font-mono text-[10.5px] tracking-[0.05em] tabular-nums transition-colors duration-300 ${
                      immersiveHeader ? "text-[rgba(246,241,232,0.72)]" : "text-[#a39686]"
                    }`}
                  >
                    {data.total_records} Records · {data.total_discs} LPs
                  </div>
                )}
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
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden">
        <div
          ref={scrollContainerRef}
          aria-hidden={overlayState !== "closed" || undefined}
          className={`app-scroll h-full overflow-y-auto overflow-x-hidden overscroll-y-contain ${
            overlayState === "opening"
              ? "pointer-events-none opacity-100"
              : overlayState === "open"
                ? "invisible pointer-events-none opacity-0"
                : "opacity-100"
          }`}
        >
          <main
            className={`mx-auto max-w-[1160px] px-4 pb-10 pt-4 sm:px-9 sm:pt-5 ${
              overlayState === "opening" ? "base-depth-recede" : ""
            }`}
          >
            {error && (
              <div className="mb-4 rounded-[2px] border border-[#d98276]/40 bg-[#d98276]/10 px-4 py-3 text-xs text-[#f2ece1]">
                {error}
              </div>
            )}

            <div className="space-y-6">
              <div
                data-testid="collection-utility-bar"
                className="sticky-utility-bar sticky top-0 z-10 -mx-4 -mt-4 flex flex-col gap-2 border-b border-[rgba(242,236,225,0.10)] px-4 pb-2 pt-2 sm:-mx-9 sm:-mt-5 sm:gap-2.5 sm:px-9 sm:pb-2.5 sm:pt-4 md:flex-row md:items-center md:justify-between md:gap-5"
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
                  } flex-wrap items-center justify-between gap-x-2 gap-y-2 sm:gap-3 md:justify-end md:gap-5`}
                >
                  <div ref={groupPillRef} className="relative flex items-center gap-2.5 sm:gap-4">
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

              {groupBy === "series" && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(242,236,225,0.08)] pb-3">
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
                  <button
                    type="button"
                    onClick={() => setOnlyMultiGroups((cur) => !cur)}
                    className="font-mono text-[10px] uppercase tracking-[0.07em] text-[#a39686] hover:text-[#f2ece1]"
                  >
                    {onlyMultiGroups ? "2+ Records Only" : "Showing All Groups"}
                  </button>
                </div>
              )}

              {loading ? (
                <div className="py-24 text-center font-serif italic text-base text-[#a39686]">
                  Loading collection…
                </div>
              ) : filtered.length === 0 ? (
                <div className="py-20 text-center">
                  <p className="font-serif text-lg text-[#f2ece1]">No matching pressings</p>
                  <p className="mt-1 text-xs text-[#796d5e]">
                    Try clearing your search or active filter selection.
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
                                  setSeriesFilter(group.title);
                                  setArtistFilter("ALL");
                                } else {
                                  setArtistFilter(group.title);
                                  setSeriesFilter("ALL");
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
                            />
                          ) : (
                            <ReleaseTable
                              items={group.items}
                              onSelect={guardedSelectRelease}
                              onPrepareTransition={guardedPrepareTransition}
                              interactionLocked={isShelfTransitioning}
                              showcase
                            />
                          )}
                        </section>
                      ))}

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
                                  onPrepareTransition={guardedPrepareTransition}
                                  interactionLocked={isShelfTransitioning}
                                  captionMode="showcase"
                                />
                              ) : (
                                <ReleaseTable
                                  items={groupedSections.otherItems}
                                  onSelect={guardedSelectRelease}
                                  onPrepareTransition={guardedPrepareTransition}
                                  interactionLocked={isShelfTransitioning}
                                  showcase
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
                    />
                  ) : (
                    <ReleaseTable
                      items={filtered}
                      onSelect={guardedSelectRelease}
                      onPrepareTransition={guardedPrepareTransition}
                      interactionLocked={isShelfTransitioning}
                      showcase
                    />
                  )}
                </div>
              )}
            </div>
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
          </main>
        </div>

        {selectedRelease && (
          <div
            ref={overlayScrollRef}
            data-testid="layout-overlay-scroll"
            className={`app-scroll absolute inset-0 z-20 overflow-y-auto overflow-x-hidden overscroll-y-contain ${
              overlayState === "closing" ? "pointer-events-none" : ""
            }`}
          >
            <main className="min-h-full">
              <ShowcaseReleaseDetail
                release={selectedRelease}
                navReleases={filtered}
                transitionOrigin={transitionOrigin}
                isClosing={overlayState === "closing"}
                baseScrollRef={scrollContainerRef}
                onOpenAnimationEnd={() =>
                  setOverlayState((cur) => (cur === "opening" ? "open" : cur))
                }
                onCloseAnimationEnd={finishCloseRelease}
                onBack={requestCloseRelease}
                onDiscFocusChange={setDiscFocused}
                onSelectRelease={openRelease}
                onFilterSeries={(name) => {
                  requestCloseRelease();
                  setSeriesFilter(name);
                  setArtistFilter("ALL");
                  setGroupBy("none");
                }}
                onFilterArtist={(artist) => {
                  requestCloseRelease();
                  setArtistFilter(artist);
                  setSeriesFilter("ALL");
                  setGroupBy("none");
                }}
                globalPreview={globalPreview}
                focusPlayingDiscSeq={focusPlayingDiscSeq}
                onPlayingDiscFocusedChange={setPlayingDiscFocused}
              />
            </main>
          </div>
        )}

        <FloatingVinylPuck
          open={showFloatingVinylPuck}
          meta={globalPreview.meta}
          preview={globalPreview.preview}
          hasNext={globalPreview.hasNext}
          onNext={globalPreview.skipNext}
          canJump={canJumpToPlaying}
          jumpLabel={jumpLabel}
          onJump={handleJumpToPlaying}
          onDismiss={globalPreview.clear}
          isViewingPlayingAlbum={isViewingPlayingAlbum}
          corner={puckCorner}
          onCornerChange={setPuckCorner}
        />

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
      </div>
    </div>
  );
}

export default ShowcaseApp;
