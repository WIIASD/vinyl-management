import { type RefObject, useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function isFocusableVisible(el: HTMLElement, boundary: HTMLElement): boolean {
  let node: HTMLElement | null = el;
  while (node) {
    if (node.hasAttribute("hidden") || node.hasAttribute("inert")) return false;
    const style = window.getComputedStyle(node);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }
    if (node === boundary) break;
    node = node.parentElement;
  }
  return true;
}

/**
 * Moves focus into a modal/drawer when it opens and restores focus to the
 * previously focused element when it closes or unmounts.
 */
export function useDialogFocus(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
): void {
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const prev =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    prevFocusRef.current = prev;

    const rafId = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      if (container.contains(document.activeElement)) return;
      const candidates = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      const firstFocusable =
        candidates.find((el) => isFocusableVisible(el, container)) ?? null;
      const target = firstFocusable ?? container;
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      const saved = prevFocusRef.current;
      prevFocusRef.current = null;
      if (saved && saved.isConnected && typeof saved.focus === "function") {
        try {
          saved.focus({ preventScroll: true });
        } catch {
          saved.focus();
        }
      }
    };
  }, [open, containerRef]);
}
