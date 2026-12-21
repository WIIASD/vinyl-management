import { useCallback, useEffect, useState } from "react";
import { Layout } from "./components/Layout";
import { LoginScreen } from "./components/LoginScreen";
import { ReleaseDrawer } from "./components/ReleaseDrawer";
import { api, setUnauthorizedHandler } from "./lib/api";
import { CollectionPage } from "./pages/CollectionPage";
import { PurchasesPage } from "./pages/PurchasesPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StatsPage } from "./pages/StatsPage";
import { WantlistPage } from "./pages/WantlistPage";
import type {
  AuthStatusResponse,
  CollectionFacets,
  InboxItem,
  JobType,
  NavTab,
  PortfolioStats,
  PreorderRecord,
  PurchasesSubTab,
  ReleaseSummary,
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

const DEFAULT_FX_RATES: Record<string, number> = {
  USD: 1,
  CNY: 0.1436,
  JPY: 0.0068,
  EUR: 1.08,
  GBP: 1.27,
};

function parseHashRoute(): { tab: NavTab; purchasesSubTab: PurchasesSubTab } {
  const parts = window.location.hash
    .replace(/^#\/?/, "")
    .split("?")[0]
    .toLowerCase()
    .split("/");
  const head = parts[0] || "";
  const sub = parts[1] || "";

  if (head === "stats" || head === "portfolio") {
    return { tab: "stats", purchasesSubTab: "receipts" };
  }
  if (head === "wantlist") {
    return { tab: "wantlist", purchasesSubTab: "receipts" };
  }
  if (head === "settings") {
    return { tab: "settings", purchasesSubTab: "receipts" };
  }
  if (head === "preorders") {
    return { tab: "purchases", purchasesSubTab: "orders" };
  }
  if (head === "inbox") {
    return { tab: "purchases", purchasesSubTab: "triage" };
  }
  if (head === "purchases") {
    if (sub === "orders" || sub === "preorders") {
      return { tab: "purchases", purchasesSubTab: "orders" };
    }
    if (sub === "triage" || sub === "inbox" || sub === "dates") {
      return { tab: "purchases", purchasesSubTab: "triage" };
    }
    return { tab: "purchases", purchasesSubTab: "receipts" };
  }
  return { tab: "collection", purchasesSubTab: "receipts" };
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
  const [selectedReleaseId, setSelectedReleaseId] = useState<number | null>(null);
  const [pendingCollectionFilter, setPendingCollectionFilter] = useState<{
    kind: "series" | "artist";
    value: string;
    seq: number;
  } | null>(null);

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

  useEffect(() => {
    const onHash = () => {
      const next = parseHashRoute();
      setActiveTab(next.tab);
      if (next.tab === "purchases") {
        setPurchasesSubTab(next.purchasesSubTab);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigatePurchasesSubTab = useCallback((subTab: PurchasesSubTab) => {
    const path = `#/purchases/${subTab}`;
    if (window.location.hash !== path) window.location.hash = path;
    setActiveTab("purchases");
    setPurchasesSubTab(subTab);
  }, []);

  const navigate = useCallback(
    (tab: NavTab) => {
      if (tab === "purchases") {
        navigatePurchasesSubTab("receipts");
        return;
      }
      const path = tab === "collection" ? "#/" : `#/${tab}`;
      if (window.location.hash !== path) window.location.hash = path;
      setActiveTab(tab);
    },
    [navigatePurchasesSubTab],
  );

  const handleCloseDrawer = useCallback(() => setSelectedReleaseId(null), []);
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
      navigate("collection");
      setPendingCollectionFilter((cur) => ({
        kind: "series",
        value: seriesName,
        seq: (cur?.seq ?? 0) + 1,
      }));
    },
    [navigate],
  );
  const handleFilterArtist = useCallback(
    (artistName: string) => {
      navigate("collection");
      setPendingCollectionFilter((cur) => ({
        kind: "artist",
        value: artistName,
        seq: (cur?.seq ?? 0) + 1,
      }));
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
    <Layout
      activeTab={activeTab}
      onNavigate={navigate}
      inboxCount={inbox.length}
      wantlistAlertCount={wantlistStatus?.unacknowledged_alerts ?? 0}
      syncStatus={syncStatus}
      onQuickSync={() => handleTriggerSync("light")}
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

      {activeTab === "collection" && (
        <CollectionPage
          items={items}
          facets={facets}
          stats={stats}
          inboxCount={inbox.length}
          loading={loading}
          externalFilter={pendingCollectionFilter}
          onSelectRelease={setSelectedReleaseId}
          onOpenInbox={handleOpenInbox}
          onRefresh={loadAll}
        />
      )}

      {activeTab === "stats" && (
        <StatsPage
          stats={stats}
          loading={loading}
          onSelectRelease={setSelectedReleaseId}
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
          onSelectRelease={setSelectedReleaseId}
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

      <ReleaseDrawer
        releaseId={selectedReleaseId}
        folders={facets.folders}
        fields={facets.fields}
        retailers={retailers}
        seriesOptions={facets.series ?? []}
        fxRates={syncStatus?.settings.fx_rates ?? DEFAULT_FX_RATES}
        discogsConfigured={syncStatus?.discogs_configured ?? false}
        onClose={handleCloseDrawer}
        onChanged={loadAll}
        onFilterSeries={handleFilterSeries}
        onFilterArtist={handleFilterArtist}
      />
    </Layout>
  );
}
export default App;
