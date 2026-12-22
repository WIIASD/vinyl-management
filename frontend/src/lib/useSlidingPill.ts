import { useCallback, useLayoutEffect, useRef, useState } from "react";

export interface SlidingPillRect {
  left: number;
  width: number;
  ready: boolean;
}

export function useSlidingPill<T extends string>(
  activeKey: T,
  deps: ReadonlyArray<unknown> = [],
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const [pill, setPill] = useState<SlidingPillRect>({ left: 0, width: 0, ready: false });

  const setItemRef = useCallback(
    (key: T) => (el: HTMLButtonElement | null) => {
      itemRefs.current[key] = el;
    },
    [],
  );

  const measure = useCallback(() => {
    const activeEl = itemRefs.current[activeKey];
    if (!activeEl) return;
    const width = activeEl.offsetWidth;
    const left = activeEl.offsetLeft;
    if (width <= 0) return;
    setPill((cur) => {
      if (cur.left === left && cur.width === width && cur.ready) return cur;
      return { left, width, ready: cur.width > 0 };
    });
  }, [activeKey]);

  const depsKey = deps.map((d) => String(d)).join("|");

  useLayoutEffect(() => {
    measure();
    const el = containerRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => measure());
      observer.observe(el);
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, depsKey]);

  return { containerRef, setItemRef, pill };
}
