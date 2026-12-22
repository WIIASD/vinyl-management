import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Layout } from "./components/Layout";
import { LoginScreen } from "./components/LoginScreen";
import { ReleaseCloseOverlay } from "./components/ReleaseCloseOverlay";
import { api, setUnauthorizedHandler } from "./lib/api";
import { CollectionPage, DEFAULT_COLLECTION_VIEW_STATE } from "./pages/CollectionPage";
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
  ReleaseCloseSnapshot,
  ReleaseSummary,
  ReleaseTransitionOrigin,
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

function parseHashRoute(): {
  tab: NavTab;
  purchasesSubTab: PurchasesSubTab;
  releaseId: number | null;
} {
  const parts = window.location.hash
    .replace(/^#\/?/, "")
    .split("?")[0]
    .toLowerCase()
    .split("/");
  const head = parts[0] || "";
  const sub = parts[1] || "";

  if (head === "release") {
    const parsed = Number.parseInt(sub, 10);
    if (Number.isInteger(parsed) && parsed > 0 && String(parsed) === sub) {
      return { tab: "collection", purchasesSubTab: "receipts", releaseId: parsed };
    }
  }
  if (head === "stats" || head === "portfolio") {
    return { tab: "stats", purchasesSubTab: "receipts", releaseId: null };
  }
  if (head === "wantlist") {
    return { tab: "wantlist", purchasesSubTab: "receipts", releaseId: null };
  }
  if (head === "settings") {
    return { tab: "settings", purchasesSubTab: "receipts", releaseId: null };
  }
  if (head === "preorders") {
    return { tab: "purchases", purchasesSubTab: "orders", releaseId: null };
  }
  if (head === "inbox") {
    return { tab: "purchases", purchasesSubTab: "triage", releaseId: null };
  }
  if (head === "purchases") {
    if (sub === "orders" || sub === "preorders") {
      return { tab: "purchases", purchasesSubTab: "orders", releaseId: null };
    }
    if (sub === "triage" || sub === "inbox" || sub === "dates") {
      return { tab: "purchases", purchasesSubTab: "triage", releaseId: null };
    }
    return { tab: "purchases", purchasesSubTab: "receipts", releaseId: null };
  }
  return { tab: "collection", purchasesSubTab: "receipts", releaseId: null };
}

export function App() {
  const initialRoute = parseHashRoute();
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [purchasesSubTab, setPurchasesSubTab] = useState<PurchasesSubTab>(
    initialRoute.purchasesSubTab,
  );
  const [items, setItems] = useState<ReleaseSummary[]>([]);
  const [facets, setFacets] = useState<CollectionFacets>(EMPTY_FACETS);
  const [stats, setStats] = useState<PortfolioStats | null>(null);
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [preorders, setPreorders] = useState<PreorderRecord[]>([]);
  const [unassigned, setUnassigned] = useState<UnassignedRecord[]>([]);
  const [retailers, setRetailers] = useState<string[]>([]);
  const [wantlist, setWantlist] = useState<WantlistItem[]>([]);
  const [wantlistAlerts, setWantlistAlerts] = useState<WantlistAlertRecord[]>([]);
  const [wantlistStatus, setWantlistStatus] = useState<WantlistMonitorStatus | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncRuns, setSyncRuns] = useState<SyncRunRecord[]>([]);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedReleaseId, setSelectedReleaseId] = useState<number | null>(initialRoute.releaseId);
  const [returnTab, setReturnTab] = useState<"collection" | "stats" | "purchases">("collection");
  const [collectionViewState, setCollectionViewState] = useState<CollectionViewState>(
    DEFAULT_COLLECTION_VIEW_STATE,
  );
  const [collectionNavIds, setCollectionNavIds] = useState<number[]>([]);
  const [transitionOrigin, setTransitionOrigin] = useState<ReleaseTransitionOrigin | null>(null);
  const pendingOriginRef = useRef<ReleaseTransitionOrigin | null>(null);
  const [closingTransition, setClosingTransition] = useState<ReleaseCloseSnapshot | null>(null);
  const pendingCloseRef = useRef<ReleaseCloseSnapshot | null>(null);
  const lastWrittenHashRef = useRef<string | null>(null);
  const captureCloseSnapshotRef = useRef<(() => ReleaseCloseSnapshot | null) | null>(null);
  const selectedReleaseIdRef = useRef<number | null>(selectedReleaseId);
  selectedReleaseIdRef.current = selectedReleaseId;
  const activeTabRef = useRef<NavTab>(activeTab);
  activeTabRef.current = activeTab;
  const [pageDirection, setPageDirection] = useState<"left" | "right" | "none">("none");
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const savedScrollYRef = useRef<number>(0);
  const pendingScrollRestoreRef = useRef<number | null>(null);

  const authRequired = Boolean(authStatus?.auth_enabled && !authStatus.authenticated);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthStatus((cur) =>
        cur ? { ...cur, authenticated: false, username: null, auth_method: null, csrf_token: null } : cur,
      );
    });
    return () => setUnauthorizedHandler(null);
  }, []);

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

  const updatePeerTabDirection = useCallback((nextTab: NavTab) => {
    if (selectedReleaseIdRef.current === null && nextTab !== activeTabRef.current) {
      const prevIdx = TAB_ORDER.indexOf(activeTabRef.current);
      const nextIdx = TAB_ORDER.indexOf(nextTab);
      setPageDirection(nextIdx > prevIdx ? "right" : "left");
      pendingScrollRestoreRef.current = 0;
      return;
    }
    setPageDirection("none");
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
      pendingCloseRef.current = null;

      const next = parseHashRoute();
      if (next.releaseId !== null) {
        setClosingTransition(null);
        setSelectedReleaseId(next.releaseId);
        return;
      }
      if (
        selectedReleaseIdRef.current === null &&
        next.tab === "collection" &&
        activeTabRef.current === "collection"
      ) {
        return;
      }
      if (selectedReleaseIdRef.current !== null && next.tab === "collection") {
        const snap = captureCloseSnapshotRef.current?.() ?? null;
        if (snap) {
          setPageDirection("none");
          setClosingTransition({ ...snap, restoreScrollY: savedScrollYRef.current });
          setSelectedReleaseId(null);
          setActiveTab("collection");
          return;
        }
        pendingScrollRestoreRef.current = savedScrollYRef.current;
      } else if (selectedReleaseIdRef.current === null && next.tab !== activeTabRef.current) {
        const prevIdx = TAB_ORDER.indexOf(activeTabRef.current);
        const nextIdx = TAB_ORDER.indexOf(next.tab);
        setPageDirection(nextIdx > prevIdx ? "right" : "left");
        pendingScrollRestoreRef.current = 0;
      } else {
        setPageDirection("none");
      }
      setClosingTransition(null);
      setSelectedReleaseId(null);
      setActiveTab(next.tab);
      if (next.tab === "purchases") {
        setPurchasesSubTab(next.purchasesSubTab);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useLayoutEffect(() => {
    if (selectedReleaseId !== null) {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
      return;
    }
    if (pendingScrollRestoreRef.current === null) return;
    const y = pendingScrollRestoreRef.current;
    pendingScrollRestoreRef.current = null;
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = y;
    }
  }, [selectedReleaseId, activeTab]);

  const navigatePurchasesSubTab = useCallback(
    (subTab: PurchasesSubTab) => {
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      pendingCloseRef.current = null;
      setClosingTransition(null);
      updatePeerTabDirection("purchases");
      setHashSilently(`#/purchases/${subTab}`);
      setSelectedReleaseId(null);
      setActiveTab("purchases");
      setPurchasesSubTab(subTab);
    },
    [updatePeerTabDirection, setHashSilently],
  );

  const navigate = useCallback(
    (tab: NavTab) => {
      if (tab === "purchases") {
        navigatePurchasesSubTab("receipts");
        return;
      }
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      pendingCloseRef.current = null;
      if (tab === "collection" && selectedReleaseIdRef.current !== null) {
        const snap = captureCloseSnapshotRef.current?.() ?? null;
        if (snap) {
          setPageDirection("none");
          setClosingTransition({ ...snap, restoreScrollY: savedScrollYRef.current });
          setHashSilently("#/");
          setSelectedReleaseId(null);
          setActiveTab("collection");
          return;
        }
        pendingScrollRestoreRef.current = savedScrollYRef.current;
      } else {
        updatePeerTabDirection(tab);
      }
      setClosingTransition(null);
      const path = tab === "collection" ? "#/" : `#/${tab}`;
      setHashSilently(path);
      setSelectedReleaseId(null);
      setActiveTab(tab);
    },
    [navigatePurchasesSubTab, updatePeerTabDirection, setHashSilently],
  );

  const handlePrepareTransition = useCallback((origin: ReleaseTransitionOrigin) => {
    pendingOriginRef.current = origin;
  }, []);

  const handlePrepareCloseTransition = useCallback((snapshot: ReleaseCloseSnapshot) => {
    pendingCloseRef.current = snapshot;
  }, []);

  const handleRegisterCloseSnapshot = useCallback(
    (fn: (() => ReleaseCloseSnapshot | null) | null) => {
      captureCloseSnapshotRef.current = fn;
    },
    [],
  );

  const openRelease = useCallback(
    (releaseId: number, fromTab?: "collection" | "stats" | "purchases") => {
      const pending = pendingOriginRef.current;
      pendingOriginRef.current = null;
      setTransitionOrigin(pending && pending.releaseId === releaseId ? pending : null);
      pendingCloseRef.current = null;
      setClosingTransition(null);
      if (selectedReleaseId === null) {
        savedScrollYRef.current = scrollContainerRef.current?.scrollTop ?? 0;
        const resolvedReturn =
          fromTab ?? (activeTab === "stats" || activeTab === "purchases" ? activeTab : "collection");
        setReturnTab(resolvedReturn);
      }
      setHashSilently(`#/release/${releaseId}`);
      setSelectedReleaseId(releaseId);
    },
    [selectedReleaseId, activeTab, setHashSilently],
  );

  const selectedSummary = useMemo(
    () =>
      selectedReleaseId !== null
        ? items.find((i) => i.release_id === selectedReleaseId) ?? null
        : null,
    [items, selectedReleaseId],
  );

  const handleBackFromRelease = useCallback(() => {
    const pendingSnap = pendingCloseRef.current;
    pendingCloseRef.current = null;
    const closeSnap =
      returnTab === "collection"
        ? (pendingSnap ?? captureCloseSnapshotRef.current?.() ?? null)
        : null;
    if (returnTab === "collection" && closeSnap) {
      pendingOriginRef.current = null;
      setTransitionOrigin(null);
      setPageDirection("none");
      setClosingTransition({ ...closeSnap, restoreScrollY: savedScrollYRef.current });
      setHashSilently("#/");
      setSelectedReleaseId(null);
      setActiveTab("collection");
      return;
    }
    pendingScrollRestoreRef.current = savedScrollYRef.current;
    if (returnTab === "purchases") {
      navigatePurchasesSubTab(purchasesSubTab);
      return;
    }
    navigate(returnTab);
  }, [returnTab, purchasesSubTab, navigatePurchasesSubTab, navigate, setHashSilently]);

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
        seriesFilter: seriesName,
        artistFilter: "ALL",
        mediaTypeFilter: "ALL",
        groupBy: "none",
      }));
      pendingScrollRestoreRef.current = 0;
      navigate("collection");
    },
    [navigate],
  );
  const handleFilterArtist = useCallback(
    (artistName: string) => {
      setCollectionViewState((s) => ({
        ...s,
        artistFilter: artistName,
        seriesFilter: "ALL",
        mediaTypeFilter: "ALL",
        groupBy: "none",
      }));
      pendingScrollRestoreRef.current = 0;
      navigate("collection");
    },
    [navigate],
  );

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
      setStats(st);
      setInbox(ib);
      setPreorders(po);
      setUnassigned(ua);
      setRetailers(ret);
      setWantlist(wl);
      setWantlistAlerts(wla);
      setWantlistStatus(wls);
      setSyncStatus(ss);
      setSyncRuns(sr);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load dashboard data");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authChecked || authRequired) return;
    loadAll();
  }, [authChecked, authRequired, loadAll]);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // still re-check auth state below
    }
    await checkAuth();
  }, [checkAuth]);

  // Poll sync progress while a sync job is active
  useEffect(() => {
    if (!syncStatus?.progress.running) return;
    const timer = window.setInterval(async () => {
      try {
        const next = await api.getSyncStatus();
        setSyncStatus(next);
        if (!next.progress.running) {
          await loadAll();
        }
      } catch {
        // retry on next tick
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [syncStatus?.progress.running, loadAll]);

  // Poll wantlist monitor progress while active
  useEffect(() => {
    if (!wantlistStatus?.progress.running) return;
    const timer = window.setInterval(async () => {
      try {
        const next = await api.getWantlistStatus();
        setWantlistStatus(next);
        if (!next.progress.running) {
          await loadAll();
        }
      } catch {
        // retry on next tick
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [wantlistStatus?.progress.running, loadAll]);

  const handleTriggerSync = async (jobType: JobType) => {
    try {
      await api.triggerSync(jobType);
      const next = await api.getSyncStatus();
      setSyncStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start sync");
    }
  };

  const handleRefreshWantlistAll = async (
    opts: { silent?: boolean; only_unpriced?: boolean } = {},
  ) => {
    try {
      await api.refreshWantlistAll(opts);
      const next = await api.getWantlistStatus();
      setWantlistStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start wantlist price check");
    }
  };

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0b0d12] text-sm text-slate-400">
        Loading...
      </div>
    );
  }

  if (authRequired) {
    return (
      <LoginScreen
        passwordLoginEnabled={Boolean(authStatus?.password_login_enabled)}
        onSuccess={(next) => {
          setLoading(true);
          setError(null);
          setAuthStatus(next);
        }}
      />
    );
  }

  return (
    <>
    <Layout
      activeTab={activeTab}
      onNavigate={navigate}
      inboxCount={inbox.length}
      wantlistAlertCount={wantlistStatus?.unacknowledged_alerts ?? 0}
      syncStatus={syncStatus}
      onQuickSync={() => handleTriggerSync("light")}
      scrollContainerRef={scrollContainerRef}
      fullBleed={selectedReleaseId !== null}
      authUsername={authStatus?.username}
      showLogout={Boolean(authStatus?.auth_enabled && authStatus?.auth_method === "session")}
      onLogout={handleLogout}
      readOnly={Boolean(authStatus?.read_only)}
    >
      {error && (
        <div className="mb-4 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {selectedReleaseId !== null ? (
        <ReleaseDetailPage
          releaseId={selectedReleaseId}
          initialSummary={selectedSummary}
          transitionOrigin={transitionOrigin}
          backLabel={
            returnTab === "stats"
              ? "Portfolio"
              : returnTab === "purchases"
                ? "Purchases"
                : "Collection"
          }
          navReleaseIds={returnTab === "collection" ? collectionNavIds : []}
          folders={facets.folders}
          fields={facets.fields}
          retailers={retailers}
          seriesOptions={facets.series ?? []}
          fxRates={syncStatus?.settings.fx_rates ?? DEFAULT_FX_RATES}
          discogsConfigured={syncStatus?.discogs_configured ?? false}
          onBack={handleBackFromRelease}
          onPrepareCloseTransition={
            returnTab === "collection" ? handlePrepareCloseTransition : undefined
          }
          registerCloseSnapshot={handleRegisterCloseSnapshot}
          onSelectRelease={(id) => openRelease(id, returnTab)}
          onChanged={loadAll}
          onFilterSeries={handleFilterSeries}
          onFilterArtist={handleFilterArtist}
        />
      ) : (
        <div
          key={activeTab}
          className={
            closingTransition
              ? ""
              : pageDirection === "right"
                ? "page-enter-right"
                : pageDirection === "left"
                  ? "page-enter-left"
                  : "page-enter"
          }
        >
          {activeTab === "collection" && (
            <CollectionPage
              items={items}
              facets={facets}
              stats={stats}
              inboxCount={inbox.length}
              loading={loading}
              viewState={collectionViewState}
              onViewStateChange={setCollectionViewState}
              onVisibleOrderChange={setCollectionNavIds}
              onSelectRelease={(id) => openRelease(id, "collection")}
              onPrepareTransition={handlePrepareTransition}
              onOpenInbox={handleOpenInbox}
              onRefresh={loadAll}
            />
          )}

          {activeTab === "stats" && (
            <StatsPage
              stats={stats}
              loading={loading}
              onSelectRelease={(id) => openRelease(id, "stats")}
              onOpenTriage={handleOpenTriage}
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
              onSelectRelease={(id) => openRelease(id, "purchases")}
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
              onRefresh={loadAll}
              onRefreshAllPrices={handleRefreshWantlistAll}
            />
          )}

          {activeTab === "settings" && (
            <SettingsPage
              syncStatus={syncStatus}
              runs={syncRuns}
              onTriggerSync={handleTriggerSync}
              onRefreshWantlistBaseline={() =>
                handleRefreshWantlistAll({ silent: true, only_unpriced: true })
              }
              onSettingsSaved={(next) =>
                setSyncStatus((cur) => (cur ? { ...cur, settings: next } : cur))
              }
            />
          )}
        </div>
      )}
    </Layout>
    {closingTransition && (
      <ReleaseCloseOverlay
        snapshot={closingTransition}
        scrollContainerRef={scrollContainerRef}
        onDone={() => setClosingTransition(null)}
      />
    )}
    </>
  );
}
export default App;
