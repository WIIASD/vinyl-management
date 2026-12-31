import { ExternalLink, Layers, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { Layout } from "./components/Layout";
import { LoginScreen } from "./components/LoginScreen";
import { NewVersionBanner } from "./components/NewVersionBanner";
import { SandboxDrawer } from "./components/SandboxDrawer";
import {
  FloatingVinylPuck,
  type PuckCorner,
  readSavedPuckCorner,
  readSavedPuckDocked,
  writeSavedPuckDocked,
} from "./components/FloatingVinylPuck";
import type { PressingStudioTab, StudioQueueSection } from "./components/PressingStudioDrawer";
import { api, ApiError, setUnauthorizedHandler } from "./lib/api";
import { formatUsd } from "./lib/format";
import { forgetReleaseDetails } from "./lib/releaseDetailCache";
import {
  buildPresetReleases,
  extractSandboxPalettes,
  getActiveSandboxReleases,
  hasDevUrlFlag,
  mergeSandboxFacets,
  patchSandboxRelease,
  resolveInitialSandboxState,
  type SandboxPresetId,
  type SandboxRelease,
  type SandboxShelfMode,
  type SandboxState,
  saveSandboxState,
} from "./lib/sandbox";
import {
  getBrowserNotificationsEnabled,
  getLastNotifiedRestockId,
  sendBrowserRestockNotification,
  setLastNotifiedRestockId,
} from "./lib/restockNotifications";
import { wantlistAlertLabel } from "./lib/wantlistHelpers";
import {
  capturePageSnapshot,
  type PageSlideDirection,
  type PageTransitionHandle,
  type PageTransitionSnapshot,
  runPageTransition,
} from "./lib/pageTransition";
import { findVisibleReleaseOrigin } from "./lib/transitionOrigin";
import { prefersReducedMotion } from "./lib/useAnimatedMount";
import { useGlobalTrackPreview } from "./lib/useTrackPreviewAudio";
import { warmSharedVinylOverlays } from "./lib/vinylTexture";
import { CollectionPage, initialCollectionViewState } from "./pages/CollectionPage";
import { PurchasesPage } from "./pages/PurchasesPage";
import { ReleaseDetailPage } from "./pages/ReleaseDetailPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StatsPage } from "./pages/StatsPage";
import { WantlistPage } from "./pages/WantlistPage";
import type {
  AuthStatusResponse,
  CollectionFacets,
  CollectionViewState,
  InboxItem,
  JobType,
  NavTab,
  PortfolioStats,
  PreorderRecord,
  PurchasesSubTab,
  ReleaseDetail,
  ReleaseSummary,
  ReleaseTransitionOrigin,
  SettingsSubTab,
  StatsSubTab,
  SyncRunRecord,
  SyncStatus,
  UnassignedRecord,
  WantlistAlertRecord,
  WantlistItem,
  WantlistMonitorStatus,
} from "./types";

const EMPTY_FACETS: CollectionFacets = {
  genres: [],
  styles: [],
  retailers: [],
  formats: [],
  artists: [],
  series: [],
  folders: [],
  fields: [],
};

const TAB_ORDER: NavTab[] = ["collection", "stats", "purchases", "wantlist", "settings"];

const DEFAULT_FX_RATES: Record<string, number> = {
  USD: 1,
  CNY: 0.1436,
  JPY: 0.0068,
  EUR: 1.08,
  GBP: 1.27,
};

function parseStudioTabParam(rawQuery: string | undefined): PressingStudioTab | null {
  if (!rawQuery) return null;
  const params = new URLSearchParams(rawQuery);
  const val = params.get("studio")?.toLowerCase();
  if (val === "sleeve" || val === "discs" || val === "previews") {
    return val;
  }
  if (val === "audio") {
    return "previews";
  }
  return null;
}

function parseHashRoute(): {
  tab: NavTab;
  purchasesSubTab: PurchasesSubTab;
  statsSubTab: StatsSubTab;
  settingsSubTab: SettingsSubTab | null;
  releaseId: number | null;
  studioTab: PressingStudioTab | null;
  mediaQueueSection: StudioQueueSection | null;
} {
  const rawHash = window.location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = rawHash.split("?");
  const parts = pathPart.toLowerCase().split("/");
  const head = parts[0] || "";
  const sub = parts[1] || "";

  if (head === "release") {
    const parsed = Number.parseInt(sub, 10);
    if (Number.isInteger(parsed) && parsed > 0 && String(parsed) === sub) {
      return {
        tab: "collection",
        purchasesSubTab: "receipts",
        statsSubTab: "portfolio",
        settingsSubTab: null,
        releaseId: parsed,
        studioTab: parseStudioTabParam(queryPart),
        mediaQueueSection: null,
      };
    }
  }
  if (head === "stats-lab") {
    return {
      tab: "stats",
      purchasesSubTab: "receipts",
      statsSubTab: "dna",
      settingsSubTab: null,
      releaseId: null,
      studioTab: null,
      mediaQueueSection: null,
    };
  }
  if (head === "stats" || head === "portfolio") {
    if (sub === "dna" || sub === "collector-dna") {
      return {
        tab: "stats",
        purchasesSubTab: "receipts",
        statsSubTab: "dna",
        settingsSubTab: null,
        releaseId: null,
        studioTab: null,
        mediaQueueSection: null,
      };
    }
    if (sub === "year" || sub === "year-in-review" || sub === "year-in-vinyl") {
      return {
        tab: "stats",
        purchasesSubTab: "receipts",
        statsSubTab: "year",
        settingsSubTab: null,
        releaseId: null,
        studioTab: null,
        mediaQueueSection: null,
      };
    }
    return {
      tab: "stats",
      purchasesSubTab: "receipts",
      statsSubTab: "portfolio",
      settingsSubTab: null,
      releaseId: null,
      studioTab: null,
      mediaQueueSection: null,
    };
  }
  if (head === "wantlist") {
    return {
      tab: "wantlist",
      purchasesSubTab: "receipts",
      statsSubTab: "portfolio",
      settingsSubTab: null,
      releaseId: null,
      studioTab: null,
      mediaQueueSection: null,
    };
  }
  if (head === "settings") {
    let settingsSubTab: SettingsSubTab | null = null;
    let mediaQueueSection: StudioQueueSection | null = null;
    if (sub === "general") {
      settingsSubTab = "general";
    } else if (sub === "sync" || sub === "pricing" || sub === "valuation") {
      settingsSubTab = "sync";
    } else if (
      sub === "alerts" ||
      sub === "wantlist" ||
      sub === "telegram" ||
      sub === "notifications"
    ) {
      settingsSubTab = "alerts";
    } else if (sub === "previews" || sub === "audio") {
      settingsSubTab = "media";
      mediaQueueSection = "previews";
    } else if (sub === "media") {
      settingsSubTab = "media";
      mediaQueueSection = "attention";
    } else if (sub === "integrations" || sub === "setup" || sub === "ai") {
      settingsSubTab = "integrations";
    }
    return {
      tab: "settings",
      purchasesSubTab: "receipts",
      statsSubTab: "portfolio",
      settingsSubTab,
      releaseId: null,
      studioTab: null,
      mediaQueueSection,
    };
  }
  if (head === "preorders") {
    return {
      tab: "purchases",
      purchasesSubTab: "orders",
      statsSubTab: "portfolio",
      settingsSubTab: null,
      releaseId: null,
      studioTab: null,
      mediaQueueSection: null,
    };
  }
  if (head === "inbox") {
    return {
      tab: "purchases",
      purchasesSubTab: "triage",
      statsSubTab: "portfolio",
      settingsSubTab: null,
      releaseId: null,
      studioTab: null,
      mediaQueueSection: null,
    };
  }
  if (head === "purchases") {
    if (sub === "orders" || sub === "preorders") {
      return {
        tab: "purchases",
        purchasesSubTab: "orders",
        statsSubTab: "portfolio",
        settingsSubTab: null,
        releaseId: null,
        studioTab: null,
        mediaQueueSection: null,
      };
    }
    if (sub === "triage" || sub === "inbox" || sub === "dates") {
      return {
        tab: "purchases",
        purchasesSubTab: "triage",
        statsSubTab: "portfolio",
        settingsSubTab: null,
        releaseId: null,
        studioTab: null,
        mediaQueueSection: null,
      };
    }
    return {
      tab: "purchases",
      purchasesSubTab: "receipts",
      statsSubTab: "portfolio",
      settingsSubTab: null,
      releaseId: null,
      studioTab: null,
      mediaQueueSection: null,
    };
  }
  return {
    tab: "collection",
    purchasesSubTab: "receipts",
    statsSubTab: "portfolio",
    settingsSubTab: null,
    releaseId: null,
    studioTab: null,
    mediaQueueSection: null,
  };
}

export function App() {
  const initialRoute = parseHashRoute();
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [statsSubTab, setStatsSubTab] = useState<StatsSubTab>(initialRoute.statsSubTab);
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab | null>(
    initialRoute.settingsSubTab,
  );
  const [initialStudioTab, setInitialStudioTab] = useState<PressingStudioTab | null>(
    initialRoute.studioTab,
  );
  const [studioCloseSeq, setStudioCloseSeq] = useState(0);
  const hashHadStudioParamRef = useRef<boolean>(Boolean(initialRoute.studioTab));
  const [mediaQueueSection, setMediaQueueSection] = useState<StudioQueueSection>(
    initialRoute.mediaQueueSection ?? "attention",
  );
  const [studioQueueIds, setStudioQueueIds] = useState<number[]>([]);
  const [hasPressingDraft, setHasPressingDraft] = useState(false);
  const hasPressingDraftRef = useRef(false);
  hasPressingDraftRef.current = hasPressingDraft;
  const [pendingTopNav, setPendingTopNav] = useState<
    | { kind: "tab"; tab: NavTab }
    | { kind: "stats"; subTab: StatsSubTab }
    | { kind: "purchases"; subTab: PurchasesSubTab }
    | { kind: "settings"; subTab: SettingsSubTab }
    | null
  >(null);
  const handlePressingDraftChange = useCallback((dirty: boolean) => {
    hasPressingDraftRef.current = dirty;
    setHasPressingDraft(dirty);
    if (!dirty) {
      setPendingTopNav(null);
    }
  }, []);
  const [purchasesSubTab, setPurchasesSubTab] = useState<PurchasesSubTab>(
    initialRoute.purchasesSubTab,
  );
  const [items, setItems] = useState<ReleaseSummary[]>([]);
  const [facets, setFacets] = useState<CollectionFacets>(EMPTY_FACETS);
  const [artistSortNames, setArtistSortNames] = useState<Record<string, string>>({});
  const [artistWebsites, setArtistWebsites] = useState<Record<string, string>>({});
  const [stats, setStats] = useState<PortfolioStats | null>(null);
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [preorders, setPreorders] = useState<PreorderRecord[]>([]);
  const [unassigned, setUnassigned] = useState<UnassignedRecord[]>([]);
  const [retailers, setRetailers] = useState<string[]>([]);
  const [wantlist, setWantlist] = useState<WantlistItem[]>([]);
  const [wantlistAlerts, setWantlistAlerts] = useState<WantlistAlertRecord[]>([]);
  const [wantlistStatus, setWantlistStatus] = useState<WantlistMonitorStatus | null>(null);
  const [restockToasts, setRestockToasts] = useState<WantlistAlertRecord[]>([]);
  const [wantlistFocusReleaseId, setWantlistFocusReleaseId] = useState<number | null>(null);
  const seenAlertIdsRef = useRef<Set<number> | null>(null);
  const wantlistAlertsRef = useRef<WantlistAlertRecord[]>([]);
  const wantlistCountRef = useRef<number>(0);
  const lastCheckedRef = useRef<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const syncStatusRef = useRef<SyncStatus | null>(syncStatus);
  syncStatusRef.current = syncStatus;
  const [syncRuns, setSyncRuns] = useState<SyncRunRecord[]>([]);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const archiveTitle =
    (syncStatus?.settings.archive_title || authStatus?.archive_title || "Vinyl Archive").trim() ||
    "Vinyl Archive";
  const archiveTitleRef = useRef(archiveTitle);
  archiveTitleRef.current = archiveTitle;

  useEffect(() => {
    document.title = archiveTitle;
  }, [archiveTitle]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedReleaseId, setSelectedReleaseId] = useState<number | null>(initialRoute.releaseId);
  const [returnTab, setReturnTab] = useState<NavTab>("collection");
  const [collectionViewState, setCollectionViewState] = useState<CollectionViewState>(
    initialCollectionViewState,
  );
  const [sandboxState, setSandboxState] = useState<SandboxState>(() => resolveInitialSandboxState());
  const sandboxStateRef = useRef<SandboxState>(sandboxState);
  sandboxStateRef.current = sandboxState;
  const [sandboxDrawerOpen, setSandboxDrawerOpen] = useState<boolean>(() => {
    if (!hasDevUrlFlag()) return false;
    return getActiveSandboxReleases(resolveInitialSandboxState()).length === 0;
  });
  const devFlagPersistedRef = useRef(false);
  useEffect(() => {
    if (!devFlagPersistedRef.current && hasDevUrlFlag() && sandboxState.enabled) {
      devFlagPersistedRef.current = true;
      saveSandboxState(sandboxState);
    }
  }, [sandboxState]);

  const updateSandboxState = useCallback((updater: (prev: SandboxState) => SandboxState) => {
    setSandboxState((prev) => {
      const next = updater(prev);
      saveSandboxState(next);
      return next;
    });
  }, []);

  const sandboxReleases = useMemo(
    () => getActiveSandboxReleases(sandboxState),
    [sandboxState],
  );
  const sandboxReplaceMode = sandboxState.enabled && sandboxState.mode === "replace";
  const handleOpenSandboxDrawer = useCallback(() => setSandboxDrawerOpen(true), []);
  const effectiveItems = useMemo(() => {
    if (!sandboxState.enabled) return items;
    if (sandboxState.mode === "replace") return sandboxReleases;
    return [...sandboxReleases, ...items];
  }, [sandboxState.enabled, sandboxState.mode, sandboxReleases, items]);
  const effectiveFacets = useMemo(
    () => (sandboxState.enabled ? mergeSandboxFacets(facets, sandboxReleases) : facets),
    [sandboxState.enabled, facets, sandboxReleases],
  );
  const sandboxPalettes = useMemo(
    () => (sandboxState.enabled ? extractSandboxPalettes(sandboxReleases) : undefined),
    [sandboxState.enabled, sandboxReleases],
  );
  const [collectionNavIds, setCollectionNavIds] = useState<number[]>([]);
  const [transitionOrigin, setTransitionOrigin] = useState<ReleaseTransitionOrigin | null>(null);
  const pendingOriginRef = useRef<ReleaseTransitionOrigin | null>(null);
  const [overlayState, setOverlayState] = useState<"closed" | "opening" | "open" | "closing">(
    initialRoute.releaseId !== null ? "open" : "closed",
  );
  const [discFocused, setDiscFocused] = useState(false);
  const [playingDiscFocused, setPlayingDiscFocused] = useState(false);
  const [focusPlayingDiscSeq, setFocusPlayingDiscSeq] = useState(0);
  const [puckCorner, setPuckCorner] = useState<PuckCorner>(() => readSavedPuckCorner());
  const [puckDocked, setPuckDocked] = useState<boolean>(() => readSavedPuckDocked());
  const handlePuckDockedChange = useCallback((nextDocked: boolean) => {
    setPuckDocked(nextDocked);
    writeSavedPuckDocked(nextDocked);
  }, []);
  const globalPreview = useGlobalTrackPreview();
  const clearGlobalPreview = globalPreview.clear;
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

    if (previewPlayingKey !== prevKey && previewAutoAdvanceSeq === prevSeq) {
      handlePuckDockedChange(false);
    }
  }, [previewPlayingKey, previewAutoAdvanceSeq, handlePuckDockedChange]);
  const overlayStateRef = useRef(overlayState);
  overlayStateRef.current = overlayState;
  const lastWrittenHashRef = useRef<string | null>(null);
  const selectedReleaseIdRef = useRef<number | null>(selectedReleaseId);
  selectedReleaseIdRef.current = selectedReleaseId;
  const activeTabRef = useRef<NavTab>(activeTab);
  activeTabRef.current = activeTab;
  const statsSubTabRef = useRef<StatsSubTab>(statsSubTab);
  statsSubTabRef.current = statsSubTab;
  const settingsSubTabRef = useRef<SettingsSubTab | null>(settingsSubTab);
  settingsSubTabRef.current = settingsSubTab;
  const [pageDirection, setPageDirection] = useState<"left" | "right" | "fade" | "none">("none");
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const overlayScrollRef = useRef<HTMLDivElement>(null);
  const pageStageRef = useRef<HTMLDivElement>(null);
  const pageBodyRef = useRef<HTMLDivElement>(null);
  const pendingPageTransitionRef = useRef<PageTransitionSnapshot | null>(null);
  const activePageTransitionRef = useRef<PageTransitionHandle | null>(null);

  const cancelPageTransition = useCallback(() => {
    pendingPageTransitionRef.current = null;
    if (activePageTransitionRef.current) {
      const handle = activePageTransitionRef.current;
      activePageTransitionRef.current = null;
      handle.cancel();
    }
  }, []);

  useEffect(() => () => cancelPageTransition(), [cancelPageTransition]);

  const authRequired = Boolean(authStatus?.auth_enabled && !authStatus.authenticated);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearGlobalPreview();
      setAuthStatus((cur) =>
        cur ? { ...cur, authenticated: false, username: null, auth_method: null, csrf_token: null } : cur,
      );
    });
    return () => setUnauthorizedHandler(null);
  }, [clearGlobalPreview]);

  const checkAuth = useCallback(async () => {
    try {
      const next = await api.getAuthStatus();
      setAuthStatus(next);
    } catch {
      setAuthStatus({
        auth_enabled: false,
        authenticated: true,
        username: null,
        auth_method: null,
        password_login_enabled: false,
        read_only: false,
        csrf_token: null,
      });
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  const setHashSilently = useCallback((path: string) => {
    if (window.location.hash === path) return;
    lastWrittenHashRef.current = path;
    window.location.hash = path;
  }, []);

  const updatePeerTabDirection = useCallback(
    (nextTab: NavTab) => {
      if (selectedReleaseIdRef.current === null && nextTab !== activeTabRef.current) {
        const prevIdx = TAB_ORDER.indexOf(activeTabRef.current);
        const nextIdx = TAB_ORDER.indexOf(nextTab);
        const dir: PageSlideDirection = nextIdx > prevIdx ? 1 : -1;
        let captured = false;
        if (!prefersReducedMotion() && pageStageRef.current && pageBodyRef.current) {
          const snap = capturePageSnapshot(pageStageRef.current, pageBodyRef.current, dir, {
            resetScroll: true,
          });
          cancelPageTransition();
          if (snap) {
            pendingPageTransitionRef.current = snap;
            captured = true;
          }
        } else {
          cancelPageTransition();
        }
        setPageDirection(
          captured || prefersReducedMotion() ? "none" : dir === 1 ? "right" : "left",
        );
        if (scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop = 0;
        }
        return;
      }
      cancelPageTransition();
      setPageDirection("none");
    },
    [cancelPageTransition],
  );

  const getReturnHash = useCallback(
    (tab: NavTab) => {
      if (tab === "stats") {
        return statsSubTabRef.current === "dna"
          ? "#/stats/dna"
          : statsSubTabRef.current === "year"
            ? "#/stats/year"
            : "#/stats";
      }
      if (tab === "purchases") {
        return `#/purchases/${purchasesSubTab}`;
      }
      if (tab === "wantlist") {
        return "#/wantlist";
      }
      if (tab === "settings") {
        return settingsSubTabRef.current && settingsSubTabRef.current !== "general"
          ? `#/settings/${settingsSubTabRef.current}`
          : "#/settings";
      }
      return "#/";
    },
    [purchasesSubTab],
  );

  const requestCloseRelease = useCallback(() => {
    if (selectedReleaseIdRef.current === null || overlayStateRef.current === "closing") return;
    hashHadStudioParamRef.current = false;
    setStudioQueueIds([]);
    setPageDirection("none");
    setOverlayState("closing");
    setHashSilently(getReturnHash(returnTab));
  }, [returnTab, getReturnHash, setHashSilently]);

  const finishCloseRelease = useCallback(() => {
    lastWrittenHashRef.current = null;
    hashHadStudioParamRef.current = false;
    setStudioQueueIds([]);
    setDiscFocused(false);
    setSelectedReleaseId(null);
    setOverlayState("closed");
    setTransitionOrigin(null);
    setPageDirection("none");
  }, []);

  const handleOpenAnimationEnd = useCallback(() => {
    setOverlayState((cur) => (cur === "opening" ? "open" : cur));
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

      if (hasDevUrlFlag()) {
        const cur = sandboxStateRef.current;
        if (!cur.enabled) {
          updateSandboxState((prev) => (prev.enabled ? prev : { ...prev, enabled: true }));
        }
        if (getActiveSandboxReleases({ ...cur, enabled: true }).length === 0) {
          setSandboxDrawerOpen(true);
        }
      }

      const next = parseHashRoute();
      if (next.releaseId !== null) {
        const sameRelease = selectedReleaseIdRef.current === next.releaseId;
        if (sameRelease && hashHadStudioParamRef.current && !next.studioTab) {
          setStudioCloseSeq((s) => s + 1);
        }
        if (!next.studioTab && !sameRelease) {
          setStudioQueueIds([]);
        }
        hashHadStudioParamRef.current = Boolean(next.studioTab);
        if (selectedReleaseIdRef.current === null) {
          setReturnTab(activeTabRef.current);
          setOverlayState("opening");
        } else {
          setOverlayState("open");
        }
        setInitialStudioTab(next.studioTab);
        setSelectedReleaseId(next.releaseId);
        return;
      }
      hashHadStudioParamRef.current = false;
      setStudioQueueIds([]);
      if (
        selectedReleaseIdRef.current === null &&
        next.tab === activeTabRef.current &&
        (next.tab !== "stats" || next.statsSubTab === statsSubTabRef.current) &&
        (next.tab !== "purchases" || next.purchasesSubTab === purchasesSubTab) &&
        (next.tab !== "settings" || next.settingsSubTab === settingsSubTabRef.current)
      ) {
        return;
      }
      if (selectedReleaseIdRef.current !== null && next.tab === activeTabRef.current) {
        if (overlayStateRef.current !== "closing") {
          setPageDirection("none");
          setTransitionOrigin(null);
          setDiscFocused(false);
          setOverlayState("closed");
          setSelectedReleaseId(null);
          if (next.tab === "stats") {
            setStatsSubTab(next.statsSubTab);
          }
          if (next.tab === "settings") {
            setSettingsSubTab(next.settingsSubTab);
          }
        }
        return;
      }
      if (selectedReleaseIdRef.current === null && next.tab !== activeTabRef.current) {
        updatePeerTabDirection(next.tab);
      } else {
        cancelPageTransition();
        setPageDirection("none");
      }
      setDiscFocused(false);
      setOverlayState("closed");
      setSelectedReleaseId(null);
      if (next.tab === "stats") {
        setStatsSubTab(next.statsSubTab);
      }
      if (next.tab === "settings") {
        setSettingsSubTab(next.settingsSubTab);
        if (next.mediaQueueSection) {
          setMediaQueueSection(next.mediaQueueSection);
        }
      }
      setActiveTab(next.tab);
      if (next.tab === "purchases") {
        setPurchasesSubTab(next.purchasesSubTab);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [purchasesSubTab, updatePeerTabDirection, cancelPageTransition, updateSandboxState]);

  useLayoutEffect(() => {
    if (pendingPageTransitionRef.current && pageStageRef.current && pageBodyRef.current) {
      const snap = pendingPageTransitionRef.current;
      pendingPageTransitionRef.current = null;
      activePageTransitionRef.current = runPageTransition(
        pageStageRef.current,
        pageBodyRef.current,
        snap,
        () => {
          activePageTransitionRef.current = null;
        },
      );
      return;
    }
    if (activePageTransitionRef.current) {
      cancelPageTransition();
    }
  }, [activeTab, cancelPageTransition]);

  const performNavigateStatsSubTab = useCallback(
    (subTab: StatsSubTab) => {
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      hashHadStudioParamRef.current = false;
      setStudioQueueIds([]);
      updatePeerTabDirection("stats");
      const hash =
        subTab === "dna"
          ? "#/stats/dna"
          : subTab === "year"
            ? "#/stats/year"
            : "#/stats";
      setHashSilently(hash);
      setOverlayState("closed");
      setSelectedReleaseId(null);
      setActiveTab("stats");
      setStatsSubTab(subTab);
    },
    [updatePeerTabDirection, setHashSilently],
  );

  const navigateStatsSubTab = useCallback(
    (subTab: StatsSubTab) => {
      if (selectedReleaseIdRef.current !== null && hasPressingDraftRef.current) {
        setPendingTopNav({ kind: "stats", subTab });
        return;
      }
      performNavigateStatsSubTab(subTab);
    },
    [performNavigateStatsSubTab],
  );

  const performNavigatePurchasesSubTab = useCallback(
    (subTab: PurchasesSubTab) => {
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      hashHadStudioParamRef.current = false;
      setStudioQueueIds([]);
      updatePeerTabDirection("purchases");
      setHashSilently(`#/purchases/${subTab}`);
      setOverlayState("closed");
      setSelectedReleaseId(null);
      setActiveTab("purchases");
      setPurchasesSubTab(subTab);
    },
    [updatePeerTabDirection, setHashSilently],
  );

  const navigatePurchasesSubTab = useCallback(
    (subTab: PurchasesSubTab) => {
      if (selectedReleaseIdRef.current !== null && hasPressingDraftRef.current) {
        setPendingTopNav({ kind: "purchases", subTab });
        return;
      }
      performNavigatePurchasesSubTab(subTab);
    },
    [performNavigatePurchasesSubTab],
  );

  const performNavigateSettingsSubTab = useCallback(
    (subTab: SettingsSubTab) => {
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      hashHadStudioParamRef.current = false;
      setStudioQueueIds([]);
      updatePeerTabDirection("settings");
      setHashSilently(subTab === "general" ? "#/settings" : `#/settings/${subTab}`);
      setOverlayState("closed");
      setSelectedReleaseId(null);
      setActiveTab("settings");
      setSettingsSubTab(subTab);
    },
    [updatePeerTabDirection, setHashSilently],
  );

  const navigateSettingsSubTab = useCallback(
    (subTab: SettingsSubTab) => {
      if (selectedReleaseIdRef.current !== null && hasPressingDraftRef.current) {
        setPendingTopNav({ kind: "settings", subTab });
        return;
      }
      performNavigateSettingsSubTab(subTab);
    },
    [performNavigateSettingsSubTab],
  );

  const performNavigate = useCallback(
    (tab: NavTab) => {
      if (selectedReleaseIdRef.current !== null && tab === activeTabRef.current) {
        pendingOriginRef.current = null;
        setTransitionOrigin(null);
        requestCloseRelease();
        return;
      }
      if (tab === "purchases") {
        performNavigatePurchasesSubTab("receipts");
        return;
      }
      if (tab === "stats") {
        performNavigateStatsSubTab("portfolio");
        return;
      }
      if (tab === "settings") {
        setSettingsSubTab(null);
      }
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      hashHadStudioParamRef.current = false;
      setStudioQueueIds([]);
      updatePeerTabDirection(tab);
      setOverlayState("closed");
      setHashSilently(tab === "collection" ? "#/" : `#/${tab}`);
      setSelectedReleaseId(null);
      setActiveTab(tab);
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    },
    [
      performNavigatePurchasesSubTab,
      performNavigateStatsSubTab,
      requestCloseRelease,
      updatePeerTabDirection,
      setHashSilently,
    ],
  );

  const navigate = useCallback(
    (tab: NavTab) => {
      if (selectedReleaseIdRef.current !== null && hasPressingDraftRef.current) {
        setPendingTopNav({ kind: "tab", tab });
        return;
      }
      performNavigate(tab);
    },
    [performNavigate],
  );

  const handleConfirmPendingTopNav = useCallback(() => {
    const target = pendingTopNav;
    setPendingTopNav(null);
    hasPressingDraftRef.current = false;
    setHasPressingDraft(false);
    if (!target) return;
    if (target.kind === "stats") {
      performNavigateStatsSubTab(target.subTab);
    } else if (target.kind === "purchases") {
      performNavigatePurchasesSubTab(target.subTab);
    } else if (target.kind === "settings") {
      performNavigateSettingsSubTab(target.subTab);
    } else {
      performNavigate(target.tab);
    }
  }, [
    pendingTopNav,
    performNavigate,
    performNavigateStatsSubTab,
    performNavigatePurchasesSubTab,
    performNavigateSettingsSubTab,
  ]);

  const handlePrepareTransition = useCallback((origin: ReleaseTransitionOrigin) => {
    pendingOriginRef.current = origin;
  }, []);

  const openRelease = useCallback(
    (releaseId: number, fromTab?: NavTab, studioTabOverride?: PressingStudioTab) => {
      const pending = pendingOriginRef.current;
      pendingOriginRef.current = null;
      setTransitionOrigin(pending && pending.releaseId === releaseId ? pending : null);
      const resolvedReturn =
        fromTab ?? (selectedReleaseIdRef.current !== null ? returnTab : activeTabRef.current);
      if (selectedReleaseIdRef.current === null) {
        setReturnTab(resolvedReturn);
        setOverlayState("opening");
      } else {
        setOverlayState("open");
      }
      if (releaseId >= 0) {
        hashHadStudioParamRef.current = Boolean(studioTabOverride);
        setHashSilently(
          studioTabOverride
            ? `#/release/${releaseId}?studio=${studioTabOverride}`
            : `#/release/${releaseId}`,
        );
      } else if (window.location.hash.toLowerCase().startsWith("#/release/")) {
        hashHadStudioParamRef.current = false;
        setHashSilently(getReturnHash(resolvedReturn));
      }
      setSelectedReleaseId(releaseId);
    },
    [setHashSilently, returnTab, getReturnHash],
  );

  const selectedSandboxDetail = useMemo(
    () =>
      sandboxState.enabled && selectedReleaseId !== null && selectedReleaseId < 0
        ? sandboxReleases.find((r) => r.release_id === selectedReleaseId) ?? null
        : null,
    [sandboxState.enabled, selectedReleaseId, sandboxReleases],
  );

  const selectedSummary = useMemo(
    () =>
      selectedReleaseId !== null
        ? effectiveItems.find((i) => i.release_id === selectedReleaseId) ?? null
        : null,
    [effectiveItems, selectedReleaseId],
  );

  const closeSandboxOverlayIfOpen = useCallback(() => {
    if (selectedReleaseIdRef.current !== null && selectedReleaseIdRef.current < 0) {
      setDiscFocused(false);
      setSelectedReleaseId(null);
      setOverlayState("closed");
      setTransitionOrigin(null);
    }
  }, []);

  const handleToggleSandbox = useCallback(
    (enabled: boolean) => {
      updateSandboxState((prev) => ({ ...prev, enabled }));
      if (!enabled) {
        setSandboxDrawerOpen(false);
        closeSandboxOverlayIfOpen();
        setCollectionViewState((prev) =>
          prev.mediumFilter.length > 0 ? { ...prev, mediumFilter: [] } : prev,
        );
      }
    },
    [updateSandboxState, closeSandboxOverlayIfOpen],
  );

  const handleSandboxModeChange = useCallback(
    (mode: SandboxShelfMode) => {
      updateSandboxState((prev) => ({ ...prev, mode }));
    },
    [updateSandboxState],
  );

  const handleToggleSandboxPreset = useCallback(
    (presetId: SandboxPresetId) => {
      const packIdSet = new Set(buildPresetReleases(presetId).map((r) => r.release_id));
      updateSandboxState((prev) => {
        const exists = prev.activePresets.includes(presetId);
        const nextHidden = (prev.hiddenPresetIds ?? []).filter((id) => !packIdSet.has(id));
        const nextOverrides = { ...(prev.presetOverrides ?? {}) };
        if (exists) {
          for (const id of packIdSet) {
            delete nextOverrides[String(id)];
          }
        }
        return {
          ...prev,
          activePresets: exists
            ? prev.activePresets.filter((p) => p !== presetId)
            : [...prev.activePresets, presetId],
          ...(nextHidden.length > 0 ? { hiddenPresetIds: nextHidden } : { hiddenPresetIds: [] }),
          ...(Object.keys(nextOverrides).length > 0
            ? { presetOverrides: nextOverrides }
            : { presetOverrides: undefined }),
        };
      });
    },
    [updateSandboxState],
  );

  const handleUpdateSandboxItem = useCallback(
    (releaseId: number, patch: Partial<ReleaseDetail>) => {
      updateSandboxState((prev) => patchSandboxRelease(prev, releaseId, patch));
    },
    [updateSandboxState],
  );

  const handleAddSandboxItems = useCallback(
    (newItems: SandboxRelease[]) => {
      if (newItems.length === 0) return;
      updateSandboxState((prev) => {
        const minId = newItems.reduce((acc, item) => Math.min(acc, item.release_id), prev.nextId);
        return {
          ...prev,
          enabled: true,
          customItems: [...newItems, ...prev.customItems],
          nextId: minId - 1,
        };
      });
    },
    [updateSandboxState],
  );

  const handleRemoveSandboxItem = useCallback(
    (releaseId: number) => {
      const target = sandboxReleases.find((r) => r.release_id === releaseId);
      if (target?.sandbox_source === "preset" && target.sandbox_preset) {
        const presetId = target.sandbox_preset;
        const packIds = buildPresetReleases(presetId).map((r) => r.release_id);
        const packIdSet = new Set(packIds);
        updateSandboxState((prev) => {
          const nextHiddenSet = new Set([...(prev.hiddenPresetIds ?? []), releaseId]);
          const allHidden = packIds.every((id) => nextHiddenSet.has(id));
          const nextHidden = allHidden
            ? Array.from(nextHiddenSet).filter((id) => !packIdSet.has(id))
            : Array.from(nextHiddenSet);
          const nextOverrides = { ...(prev.presetOverrides ?? {}) };
          if (allHidden) {
            for (const id of packIdSet) {
              delete nextOverrides[String(id)];
            }
          }
          return {
            ...prev,
            activePresets: allHidden
              ? prev.activePresets.filter((p) => p !== presetId)
              : prev.activePresets,
            hiddenPresetIds: nextHidden,
            ...(Object.keys(nextOverrides).length > 0
              ? { presetOverrides: nextOverrides }
              : { presetOverrides: undefined }),
          };
        });
      } else {
        updateSandboxState((prev) => ({
          ...prev,
          customItems: prev.customItems.filter((item) => item.release_id !== releaseId),
        }));
      }
      if (selectedReleaseIdRef.current === releaseId) {
        finishCloseRelease();
      }
    },
    [sandboxReleases, updateSandboxState, finishCloseRelease],
  );

  const handleResetSandbox = useCallback(() => {
    updateSandboxState(() => ({
      enabled: true,
      mode: "append",
      activePresets: [],
      hiddenPresetIds: [],
      customItems: [],
      nextId: -1001,
    }));
    closeSandboxOverlayIfOpen();
    setCollectionViewState((prev) =>
      prev.mediumFilter.length > 0 ? { ...prev, mediumFilter: [] } : prev,
    );
  }, [updateSandboxState, closeSandboxOverlayIfOpen]);

  const handleOpenSandboxItem = useCallback(
    (releaseId: number) => {
      if (typeof window !== "undefined" && window.innerWidth < 640) {
        setSandboxDrawerOpen(false);
      }
      if (selectedReleaseIdRef.current === null && activeTabRef.current === "collection") {
        pendingOriginRef.current = findVisibleReleaseOrigin(
          releaseId,
          scrollContainerRef.current,
          scrollContainerRef.current,
        );
      }
      setStudioQueueIds([]);
      openRelease(releaseId, "collection");
    },
    [openRelease],
  );

  const handleOpenInbox = useCallback(
    () => navigatePurchasesSubTab("triage"),
    [navigatePurchasesSubTab],
  );
  const handleOpenTriage = useCallback(
    () => navigatePurchasesSubTab("triage"),
    [navigatePurchasesSubTab],
  );
  const handleFilterSeries = useCallback(
    (seriesName: string) => {
      setCollectionViewState((s) => ({
        ...s,
        seriesFilter: [seriesName],
        artistFilter: [],
        mediaTypeFilter: "ALL",
        groupBy: "none",
      }));
      setSelectedReleaseId(null);
      setOverlayState("closed");
      setTransitionOrigin(null);
      setPageDirection("none");
      setActiveTab("collection");
      setHashSilently("#/");
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    },
    [setHashSilently],
  );
  const handleFilterArtist = useCallback(
    (artistName: string) => {
      setCollectionViewState((s) => ({
        ...s,
        artistFilter: [artistName],
        seriesFilter: [],
        mediaTypeFilter: "ALL",
        groupBy: "none",
      }));
      setSelectedReleaseId(null);
      setOverlayState("closed");
      setTransitionOrigin(null);
      setPageDirection("none");
      setActiveTab("collection");
      setHashSilently("#/");
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    },
    [setHashSilently],
  );

  const dismissRestockToast = useCallback((id: number) => {
    setRestockToasts((cur) => cur.filter((t) => t.id !== id));
  }, []);

  const processFreshWantlistAlerts = useCallback(
    (alerts: WantlistAlertRecord[], wantlistItems: WantlistItem[]) => {
      if (seenAlertIdsRef.current === null) {
        seenAlertIdsRef.current = new Set(alerts.map((a) => a.id));
        return;
      }
      const fresh = alerts.filter(
        (a) =>
          !a.acknowledged &&
          (a.alert_type === "back_in_stock" || a.alert_type === "new_low") &&
          !seenAlertIdsRef.current!.has(a.id),
      );
      for (const a of alerts) {
        seenAlertIdsRef.current.add(a.id);
      }
      if (fresh.length === 0) return;

      setRestockToasts((cur) => {
        const existingIds = new Set(cur.map((t) => t.id));
        const uniqueFresh = fresh.filter((a) => !existingIds.has(a.id));
        return [...uniqueFresh, ...cur].slice(0, 3);
      });

      if (getBrowserNotificationsEnabled()) {
        const lastId = getLastNotifiedRestockId();
        let maxId = lastId;
        const byRelease = new Map(wantlistItems.map((i) => [i.release_id, i]));
        for (const al of fresh) {
          if (al.id > lastId) {
            const wlItem = byRelease.get(al.release_id);
            const sent = sendBrowserRestockNotification(al, {
              icon: wlItem?.thumb || wlItem?.cover_image || null,
              archiveTitle: archiveTitleRef.current,
              onClick: () => {
                dismissRestockToast(al.id);
                navigate("wantlist");
                setWantlistFocusReleaseId(al.release_id);
              },
            });
            if (sent && al.id > maxId) {
              maxId = al.id;
            }
          }
        }
        if (maxId > lastId) {
          setLastNotifiedRestockId(maxId);
        }
      }
    },
    [dismissRestockToast, navigate],
  );

  const handleTestRestockToast = useCallback(() => {
    const sample = wantlist[0];
    const synthetic: WantlistAlertRecord = {
      id: -Date.now(),
      release_id: sample?.release_id ?? 0,
      title: sample?.title ?? "Sample Grail LP",
      alert_type: "back_in_stock",
      old_price: null,
      new_price: sample?.lowest_price ?? 48.0,
      target_price: sample?.target_price_usd ?? null,
      num_for_sale: 2,
      acknowledged: false,
      created_at: new Date().toISOString(),
    };
    setRestockToasts((cur) => [synthetic, ...cur].slice(0, 3));
  }, [wantlist]);

  const loadAll = useCallback(async () => {
    try {
      const [col, st, ib, po, ua, ret, wl, wla, wls, ss, sr] = await Promise.all([
        api.getCollection(),
        api.getStats(10),
        api.getInbox(),
        api.getPreorders(),
        api.getUnassigned(),
        api.getRetailers(),
        api.getWantlist(),
        api.getWantlistAlerts(false, 100),
        api.getWantlistStatus(),
        api.getSyncStatus(),
        api.getSyncRuns(30),
      ]);
      setItems(col.items);
      setFacets(col.facets);
      setArtistSortNames(col.artist_sort_names ?? {});
      setArtistWebsites(col.artist_websites ?? {});
      setStats(st);
      setInbox(ib);
      setPreorders(po);
      setUnassigned(ua);
      setRetailers(ret);
      setWantlist(wl);
      wantlistCountRef.current = wl.length;
      wantlistAlertsRef.current = wla;
      setWantlistAlerts(wla);
      lastCheckedRef.current = wls.last_checked_at;
      setWantlistStatus(wls);
      setSyncStatus(ss);
      setSyncRuns(sr);
      processFreshWantlistAlerts(wla, wl);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load dashboard data");
    } finally {
      setLoading(false);
    }
  }, [processFreshWantlistAlerts]);

  useEffect(() => {
    if (!authChecked || authRequired) return;
    loadAll();
  }, [authChecked, authRequired, loadAll]);

  useEffect(() => {
    if (items.length === 0) return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(() => warmSharedVinylOverlays());
      return () => {
        win.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(() => warmSharedVinylOverlays(), 400);
    return () => window.clearTimeout(timer);
  }, [items.length]);

  const handleLogout = useCallback(async () => {
    clearGlobalPreview();
    forgetReleaseDetails();
    try {
      await api.logout();
    } catch {
      // still re-check auth state below
    }
    await checkAuth();
  }, [clearGlobalPreview, checkAuth]);

  // Poll sync progress while a sync job is active
  useEffect(() => {
    if (!syncStatus?.progress.running) return;
    let active = true;
    let inFlight = false;
    const poll = async () => {
      if (!active || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const next = await api.getSyncStatus();
        if (!active) return;
        setSyncStatus(next);
        if (!next.progress.running) {
          await loadAll();
        } else if (
          !items.length && next.progress.job_type !== "prices" && next.progress.current > 0
        ) {
          const [col, st] = await Promise.all([api.getCollection(), api.getStats(10)]);
          if (!active) return;
          setItems(col.items);
          setFacets(col.facets);
          setStats(st);
        }
      } catch {
        // retry on next tick
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1500);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [syncStatus?.progress.running, items.length, loadAll]);

  // Poll wantlist monitor progress while active
  useEffect(() => {
    if (!wantlistStatus?.progress.running) return;
    let active = true;
    let inFlight = false;
    const poll = async () => {
      if (!active || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const next = await api.getWantlistStatus();
        if (!active) return;
        setWantlistStatus(next);
        if (!next.progress.running) {
          await loadAll();
        }
      } catch {
        // retry on next tick
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1500);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [wantlistStatus?.progress.running, loadAll]);

  // Lightweight background poll for fresh restock alerts across all tabs
  useEffect(() => {
    if (!authChecked || authRequired) return;
    let inFlight = false;
    const checkWantlist = async (force = false) => {
      if (inFlight || document.visibilityState !== "visible" || seenAlertIdsRef.current === null) {
        return;
      }
      inFlight = true;
      try {
        const nextStatus = await api.getWantlistStatus();
        setWantlistStatus(nextStatus);
        const localUnack = wantlistAlertsRef.current.filter((a) => !a.acknowledged).length;
        const statusChanged =
          force ||
          nextStatus.unacknowledged_alerts !== localUnack ||
          nextStatus.total_count !== wantlistCountRef.current ||
          (nextStatus.unacknowledged_alerts > 0 &&
            nextStatus.last_checked_at !== lastCheckedRef.current);
        lastCheckedRef.current = nextStatus.last_checked_at;
        if (statusChanged) {
          const [wla, wl] = await Promise.all([
            api.getWantlistAlerts(false, 100),
            api.getWantlist(),
          ]);
          wantlistAlertsRef.current = wla;
          wantlistCountRef.current = wl.length;
          setWantlistAlerts(wla);
          setWantlist(wl);
          processFreshWantlistAlerts(wla, wl);
        }
      } catch {
        // retry on next tick
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => {
      void checkWantlist();
    }, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void checkWantlist(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [authChecked, authRequired, processFreshWantlistAlerts]);

  // Syncs started by the scheduler or another tab are not watched by this page: follow one
  // that is running, and reload once one has finished so its changes show.
  const refreshSyncStatus = useCallback(async () => {
    const knownRunId = syncStatusRef.current?.last_run?.id;
    const next = await api.getSyncStatus();
    setSyncStatus(next);
    if (!next.progress.running && next.last_run && next.last_run.id !== knownRunId) {
      await loadAll();
    }
  }, [loadAll]);

  useEffect(() => {
    if (!authChecked || authRequired) return;
    const onVisibility = () => {
      const known = syncStatusRef.current;
      if (document.visibilityState !== "visible" || !known || known.progress.running) return;
      refreshSyncStatus().catch(() => {
        // retry when the tab is shown again
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [authChecked, authRequired, refreshSyncStatus]);

  const handleTriggerSync = useCallback(
    async (jobType: JobType) => {
      let startError: unknown = null;
      try {
        await api.triggerSync(jobType);
      } catch (err) {
        startError = err;
      }
      // Refused as busy: the sync already under way is followed instead.
      const busy = startError instanceof ApiError && startError.status === 409;
      try {
        await refreshSyncStatus();
        if (busy) return;
      } catch {
        // keep the last known status
      }
      if (startError) {
        setError(startError instanceof Error ? startError.message : "Could not start sync");
      }
    },
    [refreshSyncStatus],
  );

  const handleQuickSync = useCallback(() => {
    void handleTriggerSync("light");
  }, [handleTriggerSync]);

  const handleConsumeStudioTab = useCallback(() => setInitialStudioTab(null), []);
  const handleOpenMediaAiQueue = useCallback(
    (section: StudioQueueSection = "attention") => {
      hasPressingDraftRef.current = false;
      setHasPressingDraft(false);
      setPendingTopNav(null);
      setMediaQueueSection(section);
      performNavigateSettingsSubTab("media");
    },
    [performNavigateSettingsSubTab],
  );
  const handleOpenRecordStudio = useCallback(
    (releaseId: number, tab: PressingStudioTab, queueIds: number[]) => {
      setStudioQueueIds(queueIds);
      setInitialStudioTab(tab);
      setSettingsSubTab("media");
      openRelease(releaseId, "settings", tab);
    },
    [openRelease],
  );
  const handleSelectQueueRelease = useCallback(
    (nextReleaseId: number, tab: PressingStudioTab) => {
      setInitialStudioTab(tab);
      openRelease(nextReleaseId, returnTab, tab);
    },
    [openRelease, returnTab],
  );
  const handleOpenSettings = useCallback(() => navigate("settings"), [navigate]);
  const handleSelectCollectionRelease = useCallback(
    (id: number) => {
      setStudioQueueIds([]);
      openRelease(id, "collection");
    },
    [openRelease],
  );
  const handleSelectStatsRelease = useCallback(
    (id: number) => {
      setStudioQueueIds([]);
      openRelease(id, "stats");
    },
    [openRelease],
  );
  const handleSelectPurchasesRelease = useCallback(
    (id: number) => {
      setStudioQueueIds([]);
      openRelease(id, "purchases");
    },
    [openRelease],
  );
  const handleSelectDetailRelease = useCallback(
    (id: number) => {
      setStudioQueueIds([]);
      openRelease(id, returnTab);
    },
    [openRelease, returnTab],
  );
  const handleConsumeWantlistFocus = useCallback(() => setWantlistFocusReleaseId(null), []);

  const handleRefreshWantlistAll = useCallback(
    async (opts: { silent?: boolean; only_unpriced?: boolean } = {}) => {
      try {
        await api.refreshWantlistAll(opts);
        const next = await api.getWantlistStatus();
        setWantlistStatus(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not start wantlist price check");
      }
    },
    [],
  );

  const handleRefreshWantlistBaseline = useCallback(
    () => handleRefreshWantlistAll({ silent: true, only_unpriced: true }),
    [handleRefreshWantlistAll],
  );

  const handleSettingsSaved = useCallback(
    (next: SyncStatus["settings"]) => {
      const nonVinylChanged =
        Boolean(syncStatus?.settings.show_non_vinyl) !== Boolean(next.show_non_vinyl);
      setSyncStatus((cur) => (cur ? { ...cur, settings: next } : cur));
      if (next.archive_title) {
        setAuthStatus((cur) => (cur ? { ...cur, archive_title: next.archive_title } : cur));
      }
      if (nonVinylChanged) void loadAll();
    },
    [syncStatus?.settings.show_non_vinyl, loadAll],
  );

  const collectionSummary = useMemo(() => {
    if (sandboxState.enabled && sandboxState.mode === "replace") {
      return `${effectiveItems.length} Sandbox Releases`;
    }
    if (!stats && items.length === 0) return null;
    const count = stats?.total_records ?? items.length;
    const noun = count === 1 ? "Release" : "Releases";
    const val = stats ? formatUsd(stats.fallback_value_usd) : null;
    return val ? `${count} ${noun} · ${val}` : `${count} ${noun}`;
  }, [sandboxState.enabled, sandboxState.mode, effectiveItems.length, stats, items.length]);

  if (!authChecked) {
    return (
      <div className="listening-stage flex min-h-screen items-center justify-center text-sm text-[#a39686]">
        Loading...
      </div>
    );
  }

  if (authRequired) {
    return (
      <LoginScreen
        passwordLoginEnabled={Boolean(authStatus?.password_login_enabled)}
        archiveTitle={archiveTitle}
        onSuccess={(next) => {
          setLoading(true);
          setError(null);
          setAuthStatus(next);
        }}
      />
    );
  }

  const pageAnimClass =
    pageDirection === "right"
      ? "page-enter-right"
      : pageDirection === "left"
        ? "page-enter-left"
        : pageDirection === "fade"
          ? "page-enter"
          : "";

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
      const fallbackTab: NavTab =
        selectedReleaseId !== null ? returnTab : activeTabRef.current;
      setStudioQueueIds([]);
      openRelease(globalPreview.meta.releaseId, fallbackTab);
    }
  };

  const hideHeader = discFocused && selectedReleaseId !== null && overlayState !== "closing";

  const releaseOverlay =
    selectedReleaseId !== null ? (
      <ReleaseDetailPage
        releaseId={selectedReleaseId}
        headerCollapsed={hideHeader}
        initialSummary={selectedSummary}
        syncRunning={Boolean(syncStatus?.progress.running)}
        transitionOrigin={transitionOrigin}
        isClosing={overlayState === "closing"}
        baseScrollRef={scrollContainerRef}
        onOpenAnimationEnd={handleOpenAnimationEnd}
        onCloseAnimationEnd={finishCloseRelease}
        backLabel={
          returnTab === "stats"
            ? statsSubTab === "dna"
              ? "Collector DNA"
              : statsSubTab === "year"
                ? "Year in Vinyl"
                : "Portfolio"
            : returnTab === "purchases"
              ? "Purchases"
              : returnTab === "wantlist"
                ? "Wantlist"
                : returnTab === "settings"
                  ? "Settings"
                  : "Collection"
        }
        navReleaseIds={returnTab === "collection" ? collectionNavIds : []}
        folders={facets.folders}
        fields={facets.fields}
        retailers={retailers}
        seriesOptions={facets.series ?? []}
        fxRates={syncStatus?.settings.fx_rates ?? DEFAULT_FX_RATES}
        discogsConfigured={syncStatus?.discogs_configured ?? false}
        onBack={requestCloseRelease}
        onDiscFocusChange={setDiscFocused}
        onSelectRelease={handleSelectDetailRelease}
        onChanged={loadAll}
        onFilterSeries={handleFilterSeries}
        onFilterArtist={handleFilterArtist}
        artistWebsites={artistWebsites}
        globalPreview={globalPreview}
        focusPlayingDiscSeq={focusPlayingDiscSeq}
        onPlayingDiscFocusedChange={setPlayingDiscFocused}
        sandboxDetail={selectedSandboxDetail}
        onUpdateSandboxItem={handleUpdateSandboxItem}
        onRemoveSandboxItem={handleRemoveSandboxItem}
        initialStudioTab={initialStudioTab}
        onStudioTabConsumed={handleConsumeStudioTab}
        studioCloseSeq={studioCloseSeq}
        queueReleaseIds={studioQueueIds}
        onSelectQueueRelease={handleSelectQueueRelease}
        onOpenMediaAiQueue={handleOpenMediaAiQueue}
        onPressingDraftChange={handlePressingDraftChange}
      />
    ) : null;

  const sandboxBanner = sandboxState.enabled ? (
    <div
      data-testid="sandbox-top-banner"
      className="border-b border-[#d6a054]/40 bg-[#231a11] px-3 py-1.5 sm:px-9"
    >
      <div className="mx-auto flex max-w-[1160px] flex-nowrap items-center justify-between gap-1.5 font-mono text-[10px] uppercase tracking-[0.05em] sm:gap-2 sm:tracking-[0.07em]">
        <div className="flex min-w-0 items-center gap-1.5 text-[#f2ece1] sm:gap-2">
          <span className="shrink-0 rounded-[2px] bg-[#d6a054] px-1.5 py-0.5 text-[9px] font-semibold leading-none text-[#161310]">
            Sandbox
          </span>
          <span className="hidden truncate text-[#e6c999] sm:inline">
            {sandboxState.mode === "replace" ? "Sandbox only" : "Appended to shelf"}
          </span>
          <span className="truncate text-[#e6c999] sm:hidden">
            {sandboxState.mode === "replace" ? "Only" : "Mix"}
          </span>
          <span className="shrink-0 text-[#a39686] tabular-nums">
            · {sandboxReleases.length}
            <span className="hidden sm:inline"> mock</span>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            onClick={() => setSandboxDrawerOpen(true)}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#d6a054] transition hover:bg-[#d6a054]/25 sm:px-2"
          >
            <Layers className="h-3 w-3 shrink-0" />
            <span className="sm:hidden">Drawer</span>
            <span className="hidden sm:inline">Sandbox Drawer</span>
          </button>
          <button
            type="button"
            onClick={handleResetSandbox}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[rgba(242,236,225,0.16)] px-1.5 py-0.5 text-[9.5px] text-[#cfc4b2] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1] sm:px-2"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            Reset
          </button>
          <button
            type="button"
            onClick={() => handleToggleSandbox(false)}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[rgba(242,236,225,0.16)] px-1.5 py-0.5 text-[9.5px] text-[#cfc4b2] transition hover:border-[#d98276]/60 hover:text-[#f0b4ab] sm:px-2"
          >
            <X className="h-2.5 w-2.5 shrink-0" />
            Exit
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
    <Layout
      activeTab={activeTab}
      onNavigate={navigate}
      archiveTitle={archiveTitle}
      inboxCount={inbox.length}
      wantlistAlertCount={wantlistStatus?.unacknowledged_alerts ?? 0}
      syncStatus={syncStatus}
      collectionSummary={collectionSummary}
      collectionGainPct={
        sandboxState.enabled && sandboxState.mode === "replace"
          ? null
          : stats
            ? stats.traded_gain_pct
            : null
      }
      onQuickSync={handleQuickSync}
      scrollContainerRef={scrollContainerRef}
      overlay={releaseOverlay}
      overlayScrollRef={overlayScrollRef}
      overlayState={overlayState}
      hideHeader={hideHeader}
      floatingPlayerVisible={showFloatingVinylPuck && puckCorner === "bottom-right"}
      authUsername={authStatus?.username}
      showLogout={Boolean(authStatus?.auth_enabled && authStatus?.auth_method === "session")}
      onLogout={handleLogout}
      readOnly={Boolean(authStatus?.read_only)}
      topBanner={sandboxBanner}
    >
      {error && (
        <div
          role="alert"
          className="sticky top-2 z-[16] mb-4 flex items-start gap-3 rounded-[2px] border border-[#d98276]/40 bg-[#2a1f1b] py-3 pl-4 pr-2 text-xs text-[#f2ece1] shadow-[0_10px_26px_rgba(0,0,0,0.5)]"
        >
          <span className="min-w-0 flex-1 self-center">{error}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setError(null)}
            className="shrink-0 rounded-[2px] p-1 text-[#f2ece1]/60 transition hover:text-[#f2ece1]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div ref={pageStageRef} data-testid="app-page-stage" className="relative">
        <div key={activeTab} ref={pageBodyRef} className={pageAnimClass}>
          {activeTab === "collection" && (
            <CollectionPage
              items={effectiveItems}
              facets={effectiveFacets}
              artistSortNames={artistSortNames}
              stats={stats}
              inboxCount={inbox.length}
              loading={loading}
              archiveTitle={archiveTitle}
              syncStatus={syncStatus}
              readOnly={Boolean(authStatus?.read_only)}
              onTriggerSync={handleTriggerSync}
              onOpenSettings={handleOpenSettings}
              viewState={collectionViewState}
              onViewStateChange={setCollectionViewState}
              onVisibleOrderChange={setCollectionNavIds}
              onSelectRelease={handleSelectCollectionRelease}
              onPrepareTransition={handlePrepareTransition}
              onOpenInbox={handleOpenInbox}
              onRefresh={loadAll}
              sandboxReplaceEmpty={sandboxReplaceMode && sandboxReleases.length === 0}
              onOpenSandboxDrawer={handleOpenSandboxDrawer}
            />
          )}

          {activeTab === "stats" && (
            <StatsPage
              items={effectiveItems}
              stats={stats}
              loading={loading}
              onSelectRelease={handleSelectStatsRelease}
              onPrepareTransition={handlePrepareTransition}
              onOpenTriage={handleOpenTriage}
              activeSubTab={statsSubTab}
              onSelectSubTab={navigateStatsSubTab}
              overlayOpen={overlayState !== "closed"}
              extraPalettes={sandboxPalettes}
              sandboxReplaceMode={sandboxReplaceMode}
              onOpenSandboxDrawer={handleOpenSandboxDrawer}
            />
          )}

          {activeTab === "purchases" && (
            <PurchasesPage
              inbox={inbox}
              preorders={preorders}
              unassigned={unassigned}
              releases={items}
              retailers={retailers}
              onRefresh={loadAll}
              onSelectRelease={handleSelectPurchasesRelease}
              onPrepareTransition={handlePrepareTransition}
              activeSubTab={purchasesSubTab}
              onSelectSubTab={navigatePurchasesSubTab}
            />
          )}

          {activeTab === "wantlist" && (
            <WantlistPage
              items={wantlist}
              alerts={wantlistAlerts}
              monitorStatus={wantlistStatus}
              discogsConfigured={syncStatus?.discogs_configured ?? false}
              archiveTitle={archiveTitle}
              focusReleaseId={wantlistFocusReleaseId}
              onConsumeFocusReleaseId={handleConsumeWantlistFocus}
              onTestRestockToast={handleTestRestockToast}
              onRefresh={loadAll}
              onRefreshAllPrices={handleRefreshWantlistAll}
            />
          )}

          {activeTab === "settings" && (
            <SettingsPage
              syncStatus={syncStatus}
              runs={syncRuns}
              items={items}
              onTriggerSync={handleTriggerSync}
              onRefreshWantlistBaseline={handleRefreshWantlistBaseline}
              onSettingsSaved={handleSettingsSaved}
              activeSubTab={settingsSubTab}
              onSelectSubTab={navigateSettingsSubTab}
              initialMediaQueueSection={mediaQueueSection}
              onOpenRecordStudio={handleOpenRecordStudio}
              onPrepareTransition={handlePrepareTransition}
              onChanged={loadAll}
              sandboxEnabled={sandboxState.enabled}
              sandboxCount={sandboxReleases.length}
              onToggleSandbox={handleToggleSandbox}
              onOpenSandboxDrawer={() => setSandboxDrawerOpen(true)}
            />
          )}
        </div>
      </div>
    </Layout>
    {sandboxState.enabled && sandboxDrawerOpen && (
      <SandboxDrawer
        open={sandboxDrawerOpen}
        state={sandboxState}
        activeItems={sandboxReleases}
        realItems={items}
        onClose={() => setSandboxDrawerOpen(false)}
        onModeChange={handleSandboxModeChange}
        onTogglePreset={handleToggleSandboxPreset}
        onAddItems={handleAddSandboxItems}
        onRemoveItem={handleRemoveSandboxItem}
        onReset={handleResetSandbox}
        onOpenItem={handleOpenSandboxItem}
      />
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
      isViewingPlayingAlbum={isViewingPlayingAlbum}
      corner={puckCorner}
      onCornerChange={setPuckCorner}
      docked={puckDocked}
      onDockedChange={handlePuckDockedChange}
    />
    <NewVersionBanner indexUrl="/" />
    <ConfirmDialog
      open={pendingTopNav !== null}
      title="Discard unsaved pressing changes?"
      description="You have unsaved pressing override changes in Release Studio. Leaving this release will discard them."
      confirmLabel="Discard & Leave"
      danger={false}
      onConfirm={handleConfirmPendingTopNav}
      onCancel={() => setPendingTopNav(null)}
    />
    {restockToasts.length > 0 && (
      <div
        role="region"
        aria-label="Restock and tracked low notifications"
        aria-live="polite"
        data-testid="restock-toast-stack"
        className="fixed bottom-[calc(20px+env(safe-area-inset-bottom,0px))] left-4 right-4 z-[60] flex max-w-[390px] flex-col gap-2 sm:right-auto"
      >
        {restockToasts.map((alert) => {
          const isNewLow = alert.alert_type === "new_low";
          return (
            <div
              key={alert.id}
              data-testid="restock-toast"
              className={`rounded-[3px] border border-l-2 bg-[#1d1915] px-3.5 py-3 shadow-[0_14px_34px_rgba(0,0,0,0.68)] ${
                isNewLow
                  ? "border-[#89b4c4]/35 border-l-[#89b4c4]"
                  : "border-gain/35 border-l-gain"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <span
                    className={`inline-block rounded-[2px] border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.06em] ${
                      isNewLow
                        ? "border-[#89b4c4]/35 bg-[#89b4c4]/10 text-[#89b4c4]"
                        : "border-gain/35 bg-gain/10 text-gain"
                    }`}
                  >
                    {wantlistAlertLabel(alert.alert_type)}
                  </span>
                  <p className="mt-1.5 truncate font-serif text-[14px] font-medium leading-snug text-ink">
                    {alert.title}
                  </p>
                  {isNewLow ? (
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums">
                      {alert.new_price !== null && (
                        <span className="text-[#89b4c4]">{formatUsd(alert.new_price)}</span>
                      )}
                      {alert.old_price !== null && (
                        <span className="ml-1.5 text-muted">
                          (was {formatUsd(alert.old_price)})
                        </span>
                      )}
                      {alert.num_for_sale !== null && alert.num_for_sale > 0 && (
                        <span className="ml-2 text-dim">· {alert.num_for_sale} listed</span>
                      )}
                    </p>
                  ) : (
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums">
                      <span className="text-[#89b4c4]">
                        {alert.num_for_sale !== null ? `${alert.num_for_sale} listed` : "Available"}
                      </span>
                      {alert.new_price !== null && (
                        <span className="ml-2 text-gain">{formatUsd(alert.new_price)}</span>
                      )}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismissRestockToast(alert.id)}
                  aria-label={`Dismiss notification for ${alert.title}`}
                  className="rounded-[2px] p-1 text-dim transition hover:bg-surface-elevated hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    dismissRestockToast(alert.id);
                    navigate("wantlist");
                    if (alert.release_id > 0) {
                      setWantlistFocusReleaseId(alert.release_id);
                    }
                  }}
                  className={`rounded-[2px] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-canvas transition ${
                    isNewLow
                      ? "bg-[#89b4c4] hover:bg-[#9fc4d1]"
                      : "bg-gain hover:bg-[#97cfa8]"
                  }`}
                >
                  View
                </button>
                {alert.release_id > 0 && (
                  <a
                    href={`https://www.discogs.com/sell/release/${alert.release_id}?sort=price%2Casc&ev=rb`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-ink/90 transition hover:border-accent/50 hover:text-accent"
                  >
                    Discogs <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          );
        })}
      </div>
    )}
    </>
  );
}
export default App;
