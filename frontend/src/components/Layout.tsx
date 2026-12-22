import {
  BarChart3,
  Disc3,
  Heart,
  Library,
  LogOut,
  RefreshCw,
  Settings,
  ShoppingBag,
} from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { formatRelativeTime } from "../lib/format";
import type { NavTab, SyncStatus } from "../types";

interface LayoutProps {
  activeTab: NavTab;
  onNavigate: (tab: NavTab) => void;
  inboxCount: number;
  wantlistAlertCount: number;
  syncStatus: SyncStatus | null;
  onQuickSync: () => void;
  scrollContainerRef?: RefObject<HTMLDivElement>;
  overlay?: ReactNode;
  overlayScrollRef?: RefObject<HTMLDivElement>;
  overlayState?: "closed" | "opening" | "open" | "closing";
  authUsername?: string | null;
  showLogout?: boolean;
  onLogout?: () => void;
  readOnly?: boolean;
  children: ReactNode;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Library }> = [
  { id: "collection", label: "Collection", icon: Library },
  { id: "stats", label: "Portfolio", icon: BarChart3 },
  { id: "purchases", label: "Purchases", icon: ShoppingBag },
  { id: "wantlist", label: "Wantlist", icon: Heart },
  { id: "settings", label: "Settings", icon: Settings },
];

export function Layout({
  activeTab,
  onNavigate,
  inboxCount,
  wantlistAlertCount,
  syncStatus,
  onQuickSync,
  scrollContainerRef,
  overlay = null,
  overlayScrollRef,
  overlayState = "closed",
  authUsername,
  showLogout = false,
  onLogout,
  readOnly = false,
  children,
}: LayoutProps) {
  const running = syncStatus?.progress.running ?? false;
  const pct =
    running && syncStatus?.progress.total
      ? Math.round((syncStatus.progress.current / syncStatus.progress.total) * 100)
      : 0;
  const lastFinished = syncStatus?.last_run?.finished_at;
  const navRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Partial<Record<NavTab, HTMLButtonElement | null>>>({});
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measurePill = useCallback(() => {
    const activeBtn = tabRefs.current[activeTab];
    if (!activeBtn) return;
    const width = activeBtn.offsetWidth;
    const left = activeBtn.offsetLeft;
    if (width <= 0) return;
    setPill((cur) => {
      if (cur.left === left && cur.width === width && cur.ready) return cur;
      return { left, width, ready: cur.width > 0 };
    });
  }, [activeTab]);

  useLayoutEffect(() => {
    measurePill();
    const navEl = navRef.current;
    let observer: ResizeObserver | null = null;
    if (navEl && typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => measurePill());
      observer.observe(navEl);
    }
    window.addEventListener("resize", measurePill);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measurePill);
    };
  }, [measurePill, inboxCount, wantlistAlertCount]);

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-[#0b0d12] text-slate-100">
      <header className="relative z-30 shrink-0 border-b border-[#222938] bg-[#0b0d12]">
        <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-2 px-3 py-2.5 sm:gap-4 sm:px-6 sm:py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate("collection")}
              className="flex items-center gap-2.5 text-left"
            >
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 ring-1 ring-amber-500/30">
                <Disc3 className={`h-5 w-5 text-amber-400 ${running ? "animate-spin" : ""}`} />
              </div>
              <div className="hidden sm:block">
                <div className="text-sm font-semibold tracking-tight text-white">Vinyl Dashboard</div>
                <div className="text-[11px] text-slate-400">
                  {syncStatus?.discogs_username || "Discogs"} Collection
                </div>
              </div>
            </button>
          </div>

          <nav
            ref={navRef}
            className="relative flex min-w-0 items-center gap-1 overflow-x-auto rounded-xl border border-[#222938] bg-[#131720] p-1"
          >
            {pill.width > 0 && (
              <span
                aria-hidden="true"
                data-testid="nav-active-pill"
                className="nav-pill-indicator pointer-events-none absolute inset-y-1 left-0 rounded-lg bg-amber-500 shadow-sm"
                style={{
                  width: `${pill.width}px`,
                  transform: `translate3d(${pill.left}px, 0, 0)`,
                  transition: pill.ready
                    ? "transform 320ms cubic-bezier(0.32, 0.72, 0, 1), width 320ms cubic-bezier(0.32, 0.72, 0, 1)"
                    : "none",
                }}
              />
            )}
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    tabRefs.current[item.id] = el;
                  }}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`relative z-10 flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
                    active
                      ? pill.width > 0
                        ? "text-slate-950"
                        : "bg-amber-500 text-slate-950 shadow-sm"
                      : "text-slate-300 hover:bg-[#1c2231] hover:text-white"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden md:inline">{item.label}</span>
                  {item.id === "purchases" && inboxCount > 0 && (
                    <span
                      className={`ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                        active ? "bg-slate-950 text-amber-400" : "bg-amber-500 text-slate-950"
                      }`}
                    >
                      {inboxCount}
                    </span>
                  )}
                  {item.id === "wantlist" && wantlistAlertCount > 0 && (
                    <span
                      className={`ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                        active ? "bg-slate-950 text-emerald-400" : "bg-emerald-500 text-slate-950"
                      }`}
                    >
                      {wantlistAlertCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2.5">
            {running ? (
              <div className="hidden items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-[11px] font-medium text-amber-300 lg:flex">
                <RefreshCw className="h-3 w-3 animate-spin" />
                <span className="max-w-[180px] truncate">{syncStatus?.progress.message || "Syncing..."}</span>
                {syncStatus?.progress.total ? <span className="font-mono tabular-nums">{pct}%</span> : null}
              </div>
            ) : (
              <div className="hidden items-center gap-1.5 rounded-full border border-[#222938] bg-[#131720] px-2.5 py-1 text-[11px] text-slate-400 lg:flex">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    syncStatus?.last_run?.status === "failed"
                      ? "bg-rose-400"
                      : syncStatus?.last_run?.status === "success"
                        ? "bg-emerald-400"
                        : "bg-slate-500"
                  }`}
                />
                <span>Synced {formatRelativeTime(lastFinished)}</span>
              </div>
            )}
            {readOnly && (
              <span className="hidden rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-300 sm:inline-flex">
                Read-only
              </span>
            )}
            <button
              type="button"
              onClick={onQuickSync}
              disabled={running || readOnly || !syncStatus?.discogs_configured}
              title="Run quick collection sync"
              className="flex items-center gap-1.5 rounded-lg border border-[#2a3347] bg-[#131720] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-amber-500/50 hover:text-amber-300 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">{running ? "Syncing" : "Sync"}</span>
            </button>
            {showLogout && onLogout && (
              <button
                type="button"
                onClick={onLogout}
                title={authUsername ? `Sign out (${authUsername})` : "Sign out"}
                className="flex items-center gap-1.5 rounded-lg border border-[#2a3347] bg-[#131720] px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/50 hover:text-rose-200"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">Sign out</span>
              </button>
            )}
          </div>
        </div>
        {running && syncStatus?.progress.total ? (
          <div className="absolute inset-x-0 bottom-0 h-0.5 w-full bg-[#1a2030]">
            <div
              className="h-full bg-amber-500 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
        ) : null}
      </header>

      <div className="relative flex-1 overflow-hidden">
        <div
          ref={scrollContainerRef}
          aria-hidden={overlayState !== "closed" || undefined}
          className={`app-scroll h-full overflow-y-auto overflow-x-hidden overscroll-y-contain ${
            overlayState === "opening"
              ? "pointer-events-none base-stage-exit"
              : overlayState === "open"
                ? "invisible pointer-events-none opacity-0"
                : overlayState === "closing"
                  ? "pointer-events-none base-stage-enter"
                  : "opacity-100"
          }`}
        >
          <main className="mx-auto max-w-[1600px] px-4 py-5 sm:px-6 sm:py-6">{children}</main>
        </div>
        {overlay && (
          <div
            ref={overlayScrollRef}
            data-testid="layout-overlay-scroll"
            className={`app-scroll absolute inset-0 z-20 overflow-y-auto overflow-x-hidden overscroll-y-contain ${
              overlayState === "closing" ? "pointer-events-none" : ""
            }`}
          >
            <main className="min-h-full">{overlay}</main>
          </div>
        )}
      </div>
    </div>
  );
}
