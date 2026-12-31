import { useCallback, useEffect, useMemo, useRef } from "react";

export const HOVER_INTENT_MS = 110;

let prefetcher: ((releaseId: number) => void) | null = null;

/**
 * The dashboard installs the real prefetch from `releaseDetailCache`. The static showcase never loads that
 * module, so the shared grid and table stay free of the collection API there.
 */
export function setReleaseDetailPrefetcher(prefetch: ((releaseId: number) => void) | null): void {
  prefetcher = prefetch;
}

/**
 * Pointer and focus handlers that prefetch a release's detail (and optional texture work) once the
 * user shows intent to open it: after a short hover delay (~110ms, cancelled on pointerleave/blur/
 * click), or right away on focus or press (touch screens have no hover).
 */
export function useReleaseDetailPrefetch(detailEnabled = true, intentEnabled = detailEnabled) {
  const timerRef = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  useEffect(() => cancel, [cancel]);

  return useMemo(
    () => ({
      hoverStart: (releaseId: number, onIntent?: () => void) => {
        cancel();
        if (!detailEnabled && !intentEnabled) return;
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          if (detailEnabled) prefetcher?.(releaseId);
          if (intentEnabled) onIntent?.();
        }, HOVER_INTENT_MS);
      },
      hoverEnd: cancel,
      now: (releaseId: number, onIntent?: () => void) => {
        cancel();
        if (detailEnabled) prefetcher?.(releaseId);
        if (intentEnabled) onIntent?.();
      },
    }),
    [detailEnabled, intentEnabled, cancel],
  );
}
