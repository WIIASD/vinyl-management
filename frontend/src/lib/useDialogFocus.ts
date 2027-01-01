import { type RefObject, useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
  "file",
]);

/** Returns true when the primary pointing device is coarse (e.g. touch). */
export function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

function isTextEntryControl(el: HTMLElement): boolean {
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const type = ((el as HTMLInputElement).type || el.getAttribute("type") || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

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
      const skipTextEntry = isCoarsePointer();
      const candidates = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      const firstFocusable =
        candidates.find(
          (el) =>
            isFocusableVisible(el, container) &&
            !(skipTextEntry && isTextEntryControl(el)),
        ) ?? null;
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
