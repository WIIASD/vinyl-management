import { useEffect, useState } from "react";
import { useOverlayHostActive } from "./overlayHost";

export interface UseAnimatedMountOptions {
  ignoreHost?: boolean;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function useAnimatedMount(
  open: boolean,
  exitMs = 150,
  options?: UseAnimatedMountOptions,
): { mounted: boolean; exiting: boolean; active: boolean } {
  const hostActive = useOverlayHostActive();
  const effectiveOpen = options?.ignoreHost ? open : open && hostActive;
  const [mounted, setMounted] = useState(effectiveOpen);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    if (effectiveOpen) {
      setMounted(true);
      setExiting(false);
      return undefined;
    }
    if (!mounted) {
      return undefined;
    }
    if (exitMs <= 0 || prefersReducedMotion()) {
      setMounted(false);
      setExiting(false);
      return undefined;
    }
    setExiting(true);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setExiting(false);
    }, exitMs);
    return () => window.clearTimeout(timer);
  }, [effectiveOpen, mounted, exitMs]);

  const shouldAnimateExit = !effectiveOpen && mounted && exitMs > 0 && !prefersReducedMotion();

  return {
    mounted: effectiveOpen || mounted,
    exiting: !effectiveOpen && mounted && (exiting || shouldAnimateExit),
    active: effectiveOpen,
  };
}
