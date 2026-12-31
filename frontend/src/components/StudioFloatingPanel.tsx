import { X } from "lucide-react";
import { type ReactNode, useCallback } from "react";
import { OverlayDrawer } from "./OverlayPrimitives";

export interface StudioFloatingPanelProps {
  open: boolean;
  title: string;
  eyebrow?: string;
  subtitle?: string;
  onClose: () => void;
  zIndexClass?: string;
  canCloseOnEscape?: boolean;
  footer?: ReactNode;
  testId?: string;
  ariaLabel?: string;
  children: ReactNode;
}

export function StudioFloatingPanel({
  open,
  title,
  eyebrow,
  subtitle,
  onClose,
  zIndexClass = "z-[46]",
  canCloseOnEscape = true,
  footer,
  testId,
  ariaLabel,
  children,
}: StudioFloatingPanelProps) {
  const centered = zIndexClass === "z-[60]";

  const checkEscapeAllowed = useCallback(
    () => canCloseOnEscape && !document.querySelector("dialog[open]"),
    [canCloseOnEscape],
  );

  const wrapperDataAttributes = useCallback(
    ({ exiting }: { exiting: boolean }) => ({
      "data-floating-panel": "true",
      "data-floating-panel-blocking": centered && !exiting ? "true" : undefined,
    }),
    [centered],
  );

  const panelClass = centered
    ? "relative z-10 flex w-full max-w-[540px] max-h-[86dvh] flex-col overflow-hidden rounded-[3px] border border-[#d6a054]/45 bg-[#1a1612] text-[#f2ece1] shadow-[0_20px_54px_rgba(0,0,0,0.78)]"
    : "relative z-10 flex w-full max-w-[460px] max-h-[86dvh] flex-col overflow-hidden rounded-[3px] border border-[#d6a054]/45 bg-[#1a1612] text-[#f2ece1] shadow-[0_20px_54px_rgba(0,0,0,0.78)] lg:fixed lg:right-[436px] xl:right-[492px] lg:top-[calc(var(--app-header-h,72px)+16px)] lg:max-h-[calc(100dvh-var(--app-header-h,72px)-32px)] lg:w-[392px] xl:w-[440px] lg:max-w-[calc(100vw-452px)] xl:max-w-[calc(100vw-508px)]";

  const wrapperClass = centered
    ? `fixed inset-0 ${zIndexClass} flex items-center justify-center p-3 sm:p-5`
    : `fixed inset-0 ${zIndexClass} pointer-events-none flex items-center justify-center p-3 sm:p-4 lg:block lg:p-0`;

  const backdropClass = centered
    ? "fixed inset-0 bg-[#0c0a08]/75"
    : "fixed inset-0 bg-[#0c0a08]/75 lg:hidden";

  const enterClass = `${centered ? "studio-floating-centered " : ""}studio-floating-enter pointer-events-auto`;
  const exitClass = `${centered ? "studio-floating-centered " : ""}studio-floating-exit pointer-events-none`;

  return (
    <OverlayDrawer
      open={open}
      onClose={onClose}
      exitMs={150}
      zIndexClass={zIndexClass}
      modal={centered}
      as="div"
      canCloseOnEscape={checkEscapeAllowed}
      ariaLabel={ariaLabel ?? title}
      backdropTestId={testId ? `${testId}-backdrop` : undefined}
      panelTestId={testId}
      wrapperClassName={wrapperClass}
      backdropClassName={backdropClass}
      panelClassName={panelClass}
      enterClassName={enterClass}
      exitClassName={exitClass}
      wrapperDataAttributes={wrapperDataAttributes}
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-ink/[0.12] bg-[#15120f] px-4 py-3">
        <div className="min-w-0 flex-1">
          {eyebrow && (
            <div className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[#d6a054]">
              {eyebrow}
            </div>
          )}
          <h3 className="truncate font-serif text-[17px] font-medium leading-snug text-[#f2ece1]">
            {title}
          </h3>
          {subtitle && (
            <p className="mt-0.5 text-[11px] leading-snug text-[#a39686]">{subtitle}</p>
          )}
        </div>
        <button
          type="button"
          aria-label={`Close ${title}`}
          onClick={onClose}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.14] text-[#a39686] transition hover:border-[#d6a054]/60 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3.5">
        {children}
      </div>

      {footer && (
        <div className="shrink-0 border-t border-ink/[0.12] bg-[#15120f] px-4 py-3">
          {footer}
        </div>
      )}
    </OverlayDrawer>
  );
}
