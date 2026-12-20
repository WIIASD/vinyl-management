import { useCallback, useEffect, useState } from "react";
import { Layout } from "./components/Layout";
import { ReleaseDrawer } from "./components/ReleaseDrawer";
import { api } from "./lib/api";
import { CollectionPage } from "./pages/CollectionPage";
import { PurchasesPage } from "./pages/PurchasesPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StatsPage } from "./pages/StatsPage";
import { WantlistPage } from "./pages/WantlistPage";
import type {
  CollectionFacets,
  InboxItem,
  JobType,
  NavTab,
  PortfolioStats,
  PreorderRecord,
  ReleaseSummary,
  SyncRunRecord,
  SyncStatus,
  UnassignedRecord,
  WantlistItem,
} from "./types";

const EMPTY_FACETS: CollectionFacets = {
  genres: [],
  styles: [],
  retailers: [],
  formats: [],
  folders: [],
  fields: [],
};

function parseHashTab(): NavTab {
  const raw = window.location.hash.replace(/^#\/?/, "").split("?")[0].toLowerCase();
  if (raw === "stats" || raw === "portfolio") return "stats";
  if (raw === "purchases" || raw === "preorders" || raw === "inbox") return "purchases";
  if (raw === "wantlist") return "wantlist";
  if (raw === "settings") return "settings";
  return "collection";
}

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(parseHashTab);
  const [items, setItems] = useState<ReleaseSummary[]>([]);
  const [facets, setFacets] = useState<CollectionFacets>(EMPTY_FACETS);
  const [stats, setStats] = useState<PortfolioStats | null>(null);
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [preorders, setPreorders] = useState<PreorderRecord[]>([]);
  const [unassigned, setUnassigned] = useState<UnassignedRecord[]>([]);
  const [retailers, setRetailers] = useState<string[]>([]);
  const [wantlist, setWantlist] = useState<WantlistItem[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncRuns, setSyncRuns] = useState<SyncRunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedReleaseId, setSelectedReleaseId] = useState<number | null>(null);

  useEffect(() => {
    const onHash = () => setActiveTab(parseHashTab());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = (tab: NavTab) => {
    const path = tab === "collection" ? "#/" : `#/${tab}`;
    if (window.location.hash !== path) window.location.hash = path;
    setActiveTab(tab);
  };

  const loadAll = useCallback(async () => {
    try {
      const [col, st, ib, po, ua, ret, wl, ss, sr] = await Promise.all([
        api.getCollection(),
        api.getStats(10),
        api.getInbox(),
        api.getPreorders(),
        api.getUnassigned(),
        api.getRetailers(),
        api.getWantlist(),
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
    loadAll();
  }, [loadAll]);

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

  const handleTriggerSync = async (jobType: JobType) => {
    try {
      await api.triggerSync(jobType);
      const next = await api.getSyncStatus();
      setSyncStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start sync");
    }
  };

  return (
    <Layout
      activeTab={activeTab}
      onNavigate={navigate}
      inboxCount={inbox.length}
      syncStatus={syncStatus}
      onQuickSync={() => handleTriggerSync("light")}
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
          onSelectRelease={setSelectedReleaseId}
          onOpenInbox={() => navigate("purchases")}
        />
      )}

      {activeTab === "stats" && (
        <StatsPage stats={stats} loading={loading} onSelectRelease={setSelectedReleaseId} />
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
        />
      )}

      {activeTab === "wantlist" && (
        <WantlistPage
          items={wantlist}
          discogsConfigured={syncStatus?.discogs_configured ?? false}
          onRefresh={loadAll}
        />
      )}

      {activeTab === "settings" && (
        <SettingsPage
          syncStatus={syncStatus}
          runs={syncRuns}
          onTriggerSync={handleTriggerSync}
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
        fxRates={syncStatus?.settings.fx_rates ?? { USD: 1, CNY: 0.1436, JPY: 0.0068, EUR: 1.08, GBP: 1.27 }}
        discogsConfigured={syncStatus?.discogs_configured ?? false}
        onClose={() => setSelectedReleaseId(null)}
        onChanged={loadAll}
      />
    </Layout>
  );
}
export default App;
