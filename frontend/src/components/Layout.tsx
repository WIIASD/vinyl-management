import { ArrowUp, LogOut, RefreshCw, Sparkles } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useState } from "react";
import { formatPct, formatRelativeTime } from "../lib/format";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { useSlidingPill } from "../lib/useSlidingPill";
import type { NavTab, SyncStatus } from "../types";
import { RoomLightControl } from "./RoomLightControl";

interface LayoutProps {
  activeTab: NavTab;
  onNavigate: (tab: NavTab) => void;
  archiveTitle?: string;
  inboxCount: number;
  wantlistAlertCount: number;
  syncStatus: SyncStatus | null;
  collectionSummary?: string | null;
  collectionGainPct?: number | null;
  onQuickSync: () => void;
  onOpenStudio?: () => void;
  studioBadgeCount?: number;
  studioActive?: boolean;
  scrollContainerRef?: RefObject<HTMLDivElement>;
  overlay?: ReactNode;
  overlayScrollRef?: RefObject<HTMLDivElement>;
  overlayState?: "closed" | "opening" | "open" | "closing";
  hideHeader?: boolean;
  floatingPlayerVisible?: boolean;
  authUsername?: string | null;
  showLogout?: boolean;
  onLogout?: () => void;
  readOnly?: boolean;
  topBanner?: ReactNode;
  children: ReactNode;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string }> = [
  { id: "collection", label: "Collection" },
  { id: "stats", label: "Portfolio" },
  { id: "purchases", label: "Purchases" },
  { id: "wantlist", label: "Wantlist" },
  { id: "settings", label: "Settings" },
];

export function Layout({
  activeTab,
  onNavigate,
  archiveTitle = "Vinyl Archive",
  inboxCount,
  wantlistAlertCount,
  syncStatus,
  collectionSummary = null,
  collectionGainPct = null,
  onQuickSync,
  onOpenStudio,
  studioBadgeCount = 0,
  studioActive = false,
  scrollContainerRef,
  overlay = null,
  overlayScrollRef,
  overlayState = "closed",
  hideHeader = false,
  floatingPlayerVisible = false,
  authUsername,
  showLogout = false,
  onLogout,
  readOnly = false,
  topBanner = null,
  children,
}: LayoutProps) {
  const running = syncStatus?.progress.running ?? false;
  const pct =
    running && syncStatus?.progress.total
      ? Math.round((syncStatus.progress.current / syncStatus.progress.total) * 100)
      : 0;
  const lastFinished = syncStatus?.last_run?.finished_at;
  const { containerRef: navRef, setItemRef: setNavItemRef, pill } = useSlidingPill(activeTab, [
    inboxCount,
    wantlistAlertCount,
  ]);
  const [showBackToTop, setShowBackToTop] = useState(false);

  useEffect(() => {
    setShowBackToTop(false);
    const el = scrollContainerRef?.current;
    if (!el) return;
    const onScroll = () => {
      const next = el.scrollTop > 320;
      setShowBackToTop((cur) => (cur === next ? cur : next));
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scrollContainerRef, activeTab, overlayState]);

  const backToTopVisible = showBackToTop && overlayState === "closed";
  const immersiveHeader = overlayState === "opening" || overlayState === "open";
  const mutedChromeText = immersiveHeader
    ? "text-[rgba(246,241,232,0.72)]"
    : "text-[#796d5e]";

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
          {topBanner}
          <header
            aria-hidden={hideHeader || undefined}
            data-immersive={immersiveHeader ? "true" : "false"}
            className="relative z-30 px-4 transition-colors duration-300 sm:px-9"
          >
        <div className="mx-auto flex max-w-[1160px] flex-col gap-2 border-b border-[rgba(242,236,225,0.13)] pb-2 pt-2.5 transition-colors duration-300 md:flex-row md:items-baseline md:justify-between md:gap-5 md:pb-3.5 md:pt-5">
          <div className="flex min-w-0 items-baseline justify-between gap-4 md:justify-start">
            <button
              type="button"
              onClick={() => onNavigate("collection")}
              className="min-w-0 max-w-[210px] truncate font-serif text-[20px] font-medium tracking-[-0.012em] text-[#f2ece1] transition hover:text-[#d6a054] sm:max-w-[300px] sm:text-[23px] md:max-w-[360px] md:text-[25px]"
            >
              {archiveTitle}
            </button>
            <div className="flex shrink-0 items-center gap-2.5 md:hidden">
              {readOnly && (
                <span className="rounded-[2px] border border-[#d6a054]/35 bg-[#d6a054]/10 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#d6a054]">
                  Read-only
                </span>
              )}
              {onOpenStudio && (
                <button
                  type="button"
                  data-testid="header-studio-btn-mobile"
                  onClick={onOpenStudio}
                  aria-label={
                    studioBadgeCount > 0 ? `Open Studio (${studioBadgeCount})` : "Open Studio"
                  }
                  aria-pressed={studioActive}
                  title="Studio"
                  className={`relative inline-flex items-center justify-center rounded-[2px] p-1 transition-colors duration-300 ${
                    studioActive
                      ? "bg-[#d6a054]/20 text-[#d6a054]"
                      : `${mutedChromeText} hover:text-[#e6c38d]`
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {studioBadgeCount > 0 && (
                    <span
                      data-testid="header-studio-badge-mobile"
                      className="ml-0.5 rounded-[2px] bg-[#d6a054] px-1 py-px font-mono text-[8.5px] font-semibold leading-none text-[#161310] tabular-nums"
                    >
                      {studioBadgeCount}
                    </span>
                  )}
                </button>
              )}
              <RoomLightControl toneClassName={mutedChromeText} />
              <button
                type="button"
                onClick={onQuickSync}
                disabled={running || readOnly || !syncStatus?.discogs_configured}
                title={
                  running
                    ? syncStatus?.progress.message || "Syncing..."
                    : `Synced ${formatRelativeTime(lastFinished)} — click to run quick sync`
                }
                className={`flex items-center gap-1.5 whitespace-nowrap py-1 font-mono text-[10.5px] uppercase tracking-[0.07em] transition-colors duration-300 hover:text-[#f2ece1] disabled:cursor-not-allowed disabled:opacity-50 ${mutedChromeText}`}
              >
                <RefreshCw className={`h-3 w-3 ${running ? "animate-spin text-[#d6a054]" : ""}`} />
                <span>
                  {running ? (syncStatus?.progress.total ? `${pct}%` : "Syncing") : "Sync"}
                </span>
              </button>
              {showLogout && onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title={authUsername ? `Sign out (${authUsername})` : "Sign out"}
                  aria-label="Sign out"
                  className={`flex items-center gap-1 whitespace-nowrap py-1 font-mono text-[10.5px] uppercase tracking-[0.07em] transition-colors duration-300 hover:text-[#d98276] ${mutedChromeText}`}
                >
                  <LogOut className="h-3 w-3" />
                </button>
              )}
            </div>
            {collectionSummary && (
              <div
                className={`hidden truncate font-mono text-[10.5px] tracking-[0.05em] tabular-nums transition-colors duration-300 xl:block ${
                  immersiveHeader ? "text-[rgba(246,241,232,0.72)]" : "text-[#a39686]"
                }`}
              >
                <span>{collectionSummary}</span>
                {collectionGainPct !== null && (
                  <>
                    {" · "}
                    <span className={collectionGainPct >= 0 ? "text-[#85c299]" : "text-[#d98276]"}>
                      {formatPct(collectionGainPct)}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-baseline justify-between gap-4 md:justify-end md:gap-6">
            <div
              ref={navRef}
              role="navigation"
              aria-label="Primary"
              className="relative flex min-w-0 w-full items-center justify-between gap-3 overflow-x-auto sm:gap-6 md:w-auto md:justify-start"
            >
              {pill.width > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="nav-active-pill"
                  className="nav-pill-indicator pointer-events-none absolute bottom-0 left-0 h-[2px] bg-[#d6a054]"
                  style={{
                    width: `${pill.width}px`,
                    transform: `translate3d(${pill.left}px, 0, 0)`,
                    transition: pill.ready
                      ? "transform 300ms cubic-bezier(0.32, 0.72, 0, 1), width 300ms cubic-bezier(0.32, 0.72, 0, 1)"
                      : "none",
                  }}
                />
              )}
              {NAV_ITEMS.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    ref={setNavItemRef(item.id)}
                    type="button"
                    onClick={() => onNavigate(item.id)}
                    className={`relative z-10 flex items-center gap-1.5 whitespace-nowrap pb-1.5 pt-0.5 text-[12.5px] transition-colors duration-300 sm:text-[13.5px] ${
                      active
                        ? "font-medium text-[#f2ece1]"
                        : immersiveHeader
                          ? "text-[rgba(246,241,232,0.72)] hover:text-[#f6f1e8]"
                          : "text-[#9e9181] hover:text-[#e2d9c8]"
                    }`}
                  >
                    <span>{item.label}</span>
                    {item.id === "purchases" && inboxCount > 0 && (
                      <span className="rounded-[2px] bg-[#d6a054] px-1 py-px font-mono text-[9.5px] font-semibold leading-none text-[#161310] tabular-nums">
                        {inboxCount}
                      </span>
                    )}
                    {item.id === "wantlist" && wantlistAlertCount > 0 && (
                      <span className="rounded-[2px] bg-[#85c299] px-1 py-px font-mono text-[9.5px] font-semibold leading-none text-[#161310] tabular-nums">
                        {wantlistAlertCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="hidden shrink-0 items-center gap-3 md:flex">
              {readOnly && (
                <span className="inline-flex rounded-[2px] border border-[#d6a054]/35 bg-[#d6a054]/10 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#d6a054]">
                  Read-only
                </span>
              )}
              {onOpenStudio && (
                <button
                  type="button"
                  data-testid="header-studio-btn"
                  onClick={onOpenStudio}
                  aria-pressed={studioActive}
                  title="Open Studio"
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.07em] transition-colors duration-300 ${
                    studioActive
                      ? "border-[#d6a054] bg-[#d6a054]/18 text-[#e6c38d]"
                      : `border-[rgba(242,236,225,0.14)] hover:border-[#d6a054]/55 hover:text-[#e6c38d] ${mutedChromeText}`
                  }`}
                >
                  <Sparkles className="h-3 w-3 text-[#d6a054]" />
                  <span>Studio</span>
                  {studioBadgeCount > 0 && (
                    <span
                      data-testid="header-studio-badge"
                      className="rounded-[2px] bg-[#d6a054] px-1 py-px font-mono text-[9px] font-semibold leading-none text-[#161310] tabular-nums"
                    >
                      {studioBadgeCount}
                    </span>
                  )}
                </button>
              )}
              <RoomLightControl toneClassName={mutedChromeText} />
              <button
                type="button"
                onClick={onQuickSync}
                disabled={running || readOnly || !syncStatus?.discogs_configured}
                title={
                  running
                    ? syncStatus?.progress.message || "Syncing..."
                    : `Synced ${formatRelativeTime(lastFinished)} — click to run quick sync`
                }
                className={`flex items-center gap-1.5 whitespace-nowrap py-1 font-mono text-[10.5px] uppercase tracking-[0.07em] transition-colors duration-300 hover:text-[#f2ece1] disabled:cursor-not-allowed disabled:opacity-50 ${mutedChromeText}`}
              >
                <RefreshCw className={`h-3 w-3 ${running ? "animate-spin text-[#d6a054]" : ""}`} />
                <span>
                  {running ? (syncStatus?.progress.total ? `${pct}%` : "Syncing") : "Sync"}
                </span>
              </button>
              {showLogout && onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title={authUsername ? `Sign out (${authUsername})` : "Sign out"}
                  aria-label="Sign out"
                  className={`flex items-center gap-1 whitespace-nowrap py-1 font-mono text-[10.5px] uppercase tracking-[0.07em] transition-colors duration-300 hover:text-[#d98276] ${mutedChromeText}`}
                >
                  <LogOut className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        </div>
        {running && syncStatus?.progress.total ? (
          <div className="mx-auto h-[1.5px] max-w-[1160px] bg-[rgba(242,236,225,0.08)]">
            <div
              className="h-full bg-[#d6a054] transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
        ) : null}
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
                : overlayState === "closing"
                  ? "pointer-events-none opacity-100"
                  : "opacity-100"
          }`}
        >
          <main
            className={`mx-auto max-w-[1160px] px-4 pb-10 pt-3 sm:px-9 sm:pt-5 ${
              overlayState === "opening" ? "base-depth-recede" : ""
            }`}
          >
            {children}
          </main>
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
        <button
          type="button"
          data-testid="back-to-top-btn"
          data-lifted={floatingPlayerVisible ? "true" : "false"}
          data-visible={backToTopVisible ? "true" : "false"}
          aria-label="Back to top"
          title="Back to top"
          aria-hidden={!backToTopVisible || undefined}
          tabIndex={backToTopVisible ? 0 : -1}
          onClick={() => {
            const el = scrollContainerRef?.current;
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
