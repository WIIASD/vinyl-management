import {
  createContext,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { OverlayHostProvider } from "../lib/overlayHost";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";

function renderBodyPortal(node: ReactNode): ReactNode {
  return typeof document !== "undefined" ? createPortal(node, document.body) : node;
}

const OverlayDepthContext = createContext(0);

interface EscapeStackEntry {
  depth: number;
  priority: number;
  seq: number;
  handle: (e: KeyboardEvent) => boolean;
}

const escapeStack: EscapeStackEntry[] = [];
let escapeSeq = 0;
let escapeListenerAttached = false;

function onGlobalEscape(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  const ordered = [...escapeStack].sort(
    (a, b) => b.depth - a.depth || b.priority - a.priority || b.seq - a.seq,
  );
  for (const entry of ordered) {
    if (entry.handle(e)) {
      return;
    }
  }
}

/**
 * Registers an active overlay on a shared Escape stack ordered by nesting depth,
 * overlay tier (popover > modal > drawer), and open order so the topmost overlay
 * always handles Escape first even when parent and child mount in the same commit.
 */
function useEscapeStack(
  active: boolean,
  depth: number,
  priority: number,
  handle: (e: KeyboardEvent) => boolean,
): void {
  const handleRef = useRef(handle);
  handleRef.current = handle;

  useEffect(() => {
    if (!active) return undefined;
    const entry: EscapeStackEntry = {
      depth,
      priority,
      seq: ++escapeSeq,
      handle: (e) => handleRef.current(e),
    };
    escapeStack.push(entry);
    if (!escapeListenerAttached && typeof window !== "undefined") {
      window.addEventListener("keydown", onGlobalEscape, true);
      escapeListenerAttached = true;
    }
    return () => {
      const idx = escapeStack.indexOf(entry);
      if (idx !== -1) escapeStack.splice(idx, 1);
      if (escapeStack.length === 0 && escapeListenerAttached && typeof window !== "undefined") {
        window.removeEventListener("keydown", onGlobalEscape, true);
        escapeListenerAttached = false;
      }
    };
  }, [active, depth, priority]);
}

const KEYBOARD_VIEWPORT_DELTA_PX = 120;

interface KeyboardViewportRect {
  top: number;
  height: number;
}

export interface OverlayModalProps {
  open: boolean;
  onClose: () => void;
  /** Optional handler invoked specifically on Escape (defaults to onClose). */
  onEscape?: () => void;
  /** Exit animation duration in ms (default 150). */
  exitMs?: number;
  /** Tailwind z-index class applied to the backdrop layer (default "z-50"). */
  zIndexClass?: string;
  /** Blocks Escape and backdrop dismissal while busy/submitting. */
  busy?: boolean;
  /** Optional additional guard for Escape dismissal (default true). */
  canCloseOnEscape?: boolean | (() => boolean);
  /** Optional additional guard for backdrop click dismissal (default true). */
  canCloseOnBackdrop?: boolean;
  /** Lock document.body scrolling while active (default false). */
  lockBodyScroll?: boolean;
  /** Enable automatic focus move/restore via useDialogFocus (default true). */
  focusEnabled?: boolean;
  /** Accessible name for the dialog panel. */
  ariaLabel?: string;
  /** Accessible labelledby ID for the dialog panel. */
  ariaLabelledBy?: string;
  /** data-testid applied to the backdrop element. */
  backdropTestId?: string;
  /** data-testid applied to the dialog panel element. */
  panelTestId?: string;
  /** Surface and padding classes for the backdrop (default "bg-[#0c0a08]/80 p-4"). */
  backdropClassName?: string;
  /** Classes applied to the dialog panel. */
  panelClassName?: string;
  /** Optional ref forwarded to the dialog panel. */
  panelRef?: RefObject<HTMLDivElement>;
  /** Called once after exit animation completes and the modal unmounts. */
  onExited?: () => void;
  /** Sibling overlays (e.g. nested portals) that share this modal's OverlayHostProvider. */
  siblings?: ReactNode;
  children: ReactNode;
}

export function OverlayModal({
  open,
  onClose,
  onEscape,
  exitMs = 150,
  zIndexClass = "z-50",
  busy = false,
  canCloseOnEscape = true,
  canCloseOnBackdrop = true,
  lockBodyScroll = false,
  focusEnabled = true,
  ariaLabel,
  ariaLabelledBy,
  backdropTestId,
  panelTestId,
  backdropClassName = "bg-[#0c0a08]/80 p-4",
  panelClassName = "",
  panelRef,
  onExited,
  siblings,
  children,
}: OverlayModalProps) {
  const depth = useContext(OverlayDepthContext);
  const internalPanelRef = useRef<HTMLDivElement>(null);
  const resolvedPanelRef = panelRef ?? internalPanelRef;
  const { mounted, exiting, active } = useAnimatedMount(open, exitMs);

  useBodyScrollLock(lockBodyScroll && active);
  useDialogFocus(active && focusEnabled, resolvedPanelRef);

  const [keyboardRect, setKeyboardRect] = useState<KeyboardViewportRect | null>(null);

  useEffect(() => {
    if (!active || typeof window === "undefined" || !window.visualViewport) {
      setKeyboardRect(null);
      return undefined;
    }
    const vv = window.visualViewport;
    const update = () => {
      const next: KeyboardViewportRect | null =
        vv.height > 0 && window.innerHeight - vv.height >= KEYBOARD_VIEWPORT_DELTA_PX
          ? { top: Math.max(0, vv.offsetTop), height: vv.height }
          : null;
      setKeyboardRect((prev) => {
        if (next === null) return prev === null ? prev : null;
        if (prev && prev.top === next.top && prev.height === next.height) return prev;
        return next;
      });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [active]);

  const wasMountedRef = useRef(mounted);
  useEffect(() => {
    if (wasMountedRef.current && !mounted) {
      onExited?.();
    }
    wasMountedRef.current = mounted;
  }, [mounted, onExited]);

  useEscapeStack(active, depth, 20, (e) => {
    if (busy) {
      e.stopPropagation();
      return true;
    }
    const allowed =
      typeof canCloseOnEscape === "function" ? canCloseOnEscape() : canCloseOnEscape;
    if (!allowed) return false;
    e.stopPropagation();
    (onEscape ?? onClose)();
    return true;
  });

  if (!mounted) return null;

  const backdropStyle: CSSProperties | undefined = keyboardRect
    ? {
        paddingTop: `${Math.max(16, keyboardRect.top + 16)}px`,
        paddingBottom: `${Math.max(
          16,
          window.innerHeight - keyboardRect.top - keyboardRect.height + 16,
        )}px`,
      }
    : undefined;
  const panelStyle: CSSProperties | undefined = keyboardRect
    ? { maxHeight: `${Math.max(180, keyboardRect.height - 32)}px` }
    : undefined;
  const alignmentClass = keyboardRect ? "items-start overflow-y-auto" : "items-center";

  const modalNode = (
    <OverlayDepthContext.Provider value={depth + 1}>
      <OverlayHostProvider active={active}>
        <div
          data-testid={backdropTestId}
          aria-hidden={exiting || undefined}
          style={backdropStyle}
          onClick={(e) => {
            if (e.target === e.currentTarget && !exiting && !busy && canCloseOnBackdrop) {
              onClose();
            }
          }}
          className={`fixed inset-0 ${zIndexClass} flex ${alignmentClass} justify-center ${backdropClassName} ${
            exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter"
          }`}
        >
          <div
            ref={resolvedPanelRef}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            tabIndex={-1}
            data-testid={panelTestId}
            style={panelStyle}
            onClick={(e) => e.stopPropagation()}
            className={`focus:outline-none ${panelClassName} ${exiting ? "modal-panel-exit" : "modal-panel-enter"}`}
          >
            {children}
          </div>
        </div>
        {siblings}
      </OverlayHostProvider>
    </OverlayDepthContext.Provider>
  );

  return renderBodyPortal(modalNode);
}

export interface OverlayDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Exit animation duration in ms (default 195). */
  exitMs?: number;
  /** Tailwind z-index class applied to the outer wrapper (default "z-40"). */
  zIndexClass?: string;
  /** Whether the drawer is modal for assistive technology (default true). */
  modal?: boolean;
  /** Semantic tag for the drawer surface (default "aside"). */
  as?: "aside" | "div";
  /** Blocks Escape and backdrop dismissal while busy. */
  busy?: boolean;
  /** Optional additional guard for Escape dismissal (default true). */
  canCloseOnEscape?: boolean | (() => boolean);
  /** Optional additional guard for scrim click dismissal (default true). */
  canCloseOnBackdrop?: boolean;
  /** Lock document.body scrolling while active (default false). */
  lockBodyScroll?: boolean;
  /** Enable automatic focus move/restore via useDialogFocus (default true). */
  focusEnabled?: boolean;
  /** Accessible name for the drawer dialog. */
  ariaLabel?: string;
  /** Accessible labelledby ID for the drawer dialog. */
  ariaLabelledBy?: string;
  /** data-testid applied to the scrim element. */
  backdropTestId?: string;
  /** data-testid applied to the drawer panel element. */
  panelTestId?: string;
  /** Outer fixed wrapper classes (defaults to right-aligned side drawer container). */
  wrapperClassName?: string;
  /** Scrim base classes (default "fixed inset-0 bg-[#0c0a08]/75"). */
  backdropClassName?: string;
  /** Panel base classes. */
  panelClassName?: string;
  /** GPU enter animation class(es) for the panel (default "drawer-panel-enter"). */
  enterClassName?: string;
  /** GPU exit animation class(es) for the panel (default "drawer-panel-exit"). */
  exitClassName?: string;
  /** Optional ref forwarded to the drawer panel. */
  panelRef?: RefObject<HTMLElement>;
  /** Optional data-* attributes computed from overlay state for the outer wrapper. */
  wrapperDataAttributes?: (state: {
    exiting: boolean;
    active: boolean;
  }) => Record<string, string | undefined>;
  /** Called once after exit animation completes and the drawer unmounts. */
  onExited?: () => void;
  children: ReactNode;
}

export function OverlayDrawer({
  open,
  onClose,
  exitMs = 195,
  zIndexClass = "z-40",
  modal = true,
  as = "aside",
  busy = false,
  canCloseOnEscape = true,
  canCloseOnBackdrop = true,
  lockBodyScroll = false,
  focusEnabled = true,
  ariaLabel,
  ariaLabelledBy,
  backdropTestId,
  panelTestId,
  wrapperClassName,
  backdropClassName = "fixed inset-0 bg-[#0c0a08]/75",
  panelClassName = "",
  enterClassName = "drawer-panel-enter",
  exitClassName = "drawer-panel-exit",
  panelRef,
  wrapperDataAttributes,
  onExited,
  children,
}: OverlayDrawerProps) {
  const depth = useContext(OverlayDepthContext);
  const internalPanelRef = useRef<HTMLElement>(null);
  const resolvedPanelRef = panelRef ?? internalPanelRef;
  const { mounted, exiting, active } = useAnimatedMount(open, exitMs);

  useBodyScrollLock(lockBodyScroll && active);
  useDialogFocus(active && focusEnabled, resolvedPanelRef);

  const wasMountedRef = useRef(mounted);
  useEffect(() => {
    if (wasMountedRef.current && !mounted) {
      onExited?.();
    }
    wasMountedRef.current = mounted;
  }, [mounted, onExited]);

  useEscapeStack(active, depth, 10, (e) => {
    if (busy) {
      e.stopPropagation();
      return true;
    }
    const allowed =
      typeof canCloseOnEscape === "function" ? canCloseOnEscape() : canCloseOnEscape;
    if (!allowed) return false;
    e.preventDefault();
    e.stopPropagation();
    onClose();
    return true;
  });

  if (!mounted) return null;

  const extraWrapperAttrs = wrapperDataAttributes ? wrapperDataAttributes({ exiting, active }) : undefined;
  const baseWrapperClass = wrapperClassName ?? `fixed inset-0 ${zIndexClass} flex justify-end`;
  const resolvedWrapperClass =
    exiting && !baseWrapperClass.includes("pointer-events-none")
      ? `${baseWrapperClass} pointer-events-none`
      : baseWrapperClass;

  const panelSharedProps = {
    role: "dialog" as const,
    "aria-modal": modal ? ("true" as const) : ("false" as const),
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    "data-testid": panelTestId,
  };
  const panelClass = `focus:outline-none ${panelClassName} ${exiting ? exitClassName : enterClassName}`;

  const drawerNode = (
    <OverlayDepthContext.Provider value={depth + 1}>
      <OverlayHostProvider active={active}>
        <div
          {...extraWrapperAttrs}
          aria-hidden={exiting || undefined}
          className={resolvedWrapperClass}
        >
          <div
            aria-hidden="true"
            data-testid={backdropTestId}
            onClick={exiting || busy || !canCloseOnBackdrop ? undefined : onClose}
            className={`${backdropClassName} ${
              exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter pointer-events-auto"
            }`}
          />
          {as === "div" ? (
            <div
              ref={resolvedPanelRef as RefObject<HTMLDivElement>}
              {...panelSharedProps}
              tabIndex={-1}
              className={panelClass}
            >
              {children}
            </div>
          ) : (
            <aside
              ref={resolvedPanelRef as RefObject<HTMLElement>}
              {...panelSharedProps}
              tabIndex={-1}
              className={panelClass}
            >
              {children}
            </aside>
          )}
        </div>
      </OverlayHostProvider>
    </OverlayDepthContext.Provider>
  );

  return renderBodyPortal(drawerNode);
}

export interface OverlayPopoverProps {
  open: boolean;
  onClose?: () => void;
  /** Exit animation duration in ms (default 140). */
  exitMs?: number;
  /** Tailwind z-index class applied to the floating panel (default "z-[120]"). */
  zIndexClass?: string;
  /** Wrap children in OverlayHostProvider (default false). */
  provideHost?: boolean;
  /** Trigger element excluded from outside-click dismiss and restored on Escape. */
  triggerRef?: RefObject<HTMLElement>;
  /** Optional ref forwarded to the popover panel. */
  panelRef?: RefObject<HTMLDivElement>;
  /** Dismiss on Escape key when onClose is provided (default true). */
  closeOnEscape?: boolean;
  /** Call stopPropagation on Escape keydown (default true). */
  stopEscapePropagation?: boolean;
  /** Dismiss on outside pointerdown when onClose is provided (default true). */
  closeOnOutsidePointerDown?: boolean;
  /** Dismiss on scroll outside the popover when onClose is provided (default true). */
  closeOnScroll?: boolean;
  /** Dismiss on window resize when onClose is provided (default true). */
  closeOnResize?: boolean;
  /** ARIA role (default "menu"). */
  role?: string;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  testId?: string;
  style?: CSSProperties;
  className?: string;
  children: ReactNode;
}

export function OverlayPopover({
  open,
  onClose,
  exitMs = 140,
  zIndexClass = "z-[120]",
  provideHost = false,
  triggerRef,
  panelRef,
  closeOnEscape = true,
  stopEscapePropagation = true,
  closeOnOutsidePointerDown = true,
  closeOnScroll = true,
  closeOnResize = true,
  role = "menu",
  id,
  ariaLabel,
  ariaLabelledBy,
  testId,
  style,
  className = "",
  children,
}: OverlayPopoverProps) {
  const depth = useContext(OverlayDepthContext);
  const internalPanelRef = useRef<HTMLDivElement>(null);
  const resolvedPanelRef = panelRef ?? internalPanelRef;
  const { mounted, exiting, active } = useAnimatedMount(open, exitMs);

  useEscapeStack(Boolean(active && onClose && closeOnEscape), depth, 30, (e) => {
    e.preventDefault();
    if (stopEscapePropagation) {
      e.stopPropagation();
    }
    onClose?.();
    triggerRef?.current?.focus();
    return true;
  });

  useEffect(() => {
    if (!active || !onClose) return undefined;

    const onPointerDown = (e: PointerEvent) => {
      if (!closeOnOutsidePointerDown) return;
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef?.current?.contains(target) || resolvedPanelRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    const onScroll = (e: Event) => {
      if (!closeOnScroll) return;
      const target = e.target;
      if (target instanceof Node && resolvedPanelRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    const onResize = () => {
      if (!closeOnResize) return;
      onClose();
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [
    active,
    onClose,
    triggerRef,
    resolvedPanelRef,
    closeOnOutsidePointerDown,
    closeOnScroll,
    closeOnResize,
  ]);

  if (!mounted) return null;

  const panel = (
    <div
      ref={resolvedPanelRef}
      id={id}
      role={role}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-hidden={exiting || undefined}
      data-testid={testId}
      style={style}
      className={`fixed ${zIndexClass} ${className} ${
        exiting ? "popover-panel-exit pointer-events-none" : "popover-panel-enter"
      }`}
    >
      {children}
    </div>
  );

  const popoverNode = (
    <OverlayDepthContext.Provider value={depth + 1}>
      {provideHost ? (
        <OverlayHostProvider active={active}>{panel}</OverlayHostProvider>
      ) : (
        panel
      )}
    </OverlayDepthContext.Provider>
  );

  return renderBodyPortal(popoverNode);
}
