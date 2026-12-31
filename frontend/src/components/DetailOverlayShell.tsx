import type { ReactNode, RefObject } from "react";

export type DetailOverlayState = "closed" | "opening" | "open" | "closing";

export interface DetailOverlayShellProps {
  /** Content rendered inside the collapsible header bar (`z-30`, above the backdrop slot). */
  header: ReactNode;
  /** Collapses the header shell (e.g. when a vinyl disc is focused on detail view). */
  hideHeader?: boolean;
  /** Optional ref attached to the `.collapse-inner` header wrapper (e.g. `--app-header-h` sync). */
  headerInnerRef?: RefObject<HTMLDivElement>;
  /** Ref attached to the base `.app-scroll` viewport container. */
  scrollContainerRef?: RefObject<HTMLDivElement>;
  /** Ref attached to the overlay `.app-scroll` viewport container (`layout-overlay-scroll`). */
  overlayScrollRef?: RefObject<HTMLDivElement>;
  /** Active lifecycle state of the detail overlay; controls visibility and scroll-lock. */
  overlayState?: DetailOverlayState;
  /** Optional detail overlay content mounted above the base scroll container (`z-20`). */
  overlay?: ReactNode;
  /** Class list for the base `<main>` element inside `.app-scroll`. */
  baseMainClassName?: string;
  /** Floating viewport chrome rendered alongside base/overlay scroll containers. */
  viewportExtras?: ReactNode;
  /** Base view content rendered inside the base `.app-scroll` `<main>`. */
  children: ReactNode;
}

export function DetailOverlayShell({
  header,
  hideHeader = false,
  headerInnerRef,
  scrollContainerRef,
  overlayScrollRef,
  overlayState = "closed",
  overlay = null,
  baseMainClassName = "mx-auto max-w-[1160px] px-4 pb-10 pt-3 sm:px-9 sm:pt-5",
  viewportExtras = null,
  children,
}: DetailOverlayShellProps) {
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
        <div ref={headerInnerRef} className="collapse-inner">
          {header}
        </div>
      </div>

      <div
        data-testid="detail-overlay-viewport"
        className={`relative flex-1 overflow-hidden ${
          overlayState === "closing" ? "touch-none" : ""
        }`}
      >
        <div
          ref={scrollContainerRef}
          aria-hidden={overlayState !== "closed" || undefined}
          className={`app-scroll h-full overflow-y-auto overflow-x-hidden overscroll-y-contain ${
            overlayState === "opening"
              ? "pointer-events-none opacity-100"
              : overlayState === "open"
                ? "invisible pointer-events-none opacity-0"
                : overlayState === "closing"
                  ? "pointer-events-none touch-none opacity-100"
                  : "opacity-100"
          }`}
        >
          <main
            className={`${baseMainClassName} ${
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
              overlayState === "closing" ? "pointer-events-none touch-none" : ""
            }`}
          >
            <main className="min-h-full">{overlay}</main>
          </div>
        )}
        {viewportExtras}
      </div>
    </div>
  );
}
