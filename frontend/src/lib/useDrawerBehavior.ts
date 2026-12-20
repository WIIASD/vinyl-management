import { type RefObject, useEffect } from "react";

let lockCount = 0;
let prevOverflow = "";

export function useBodyScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;
    if (lockCount === 0) {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    lockCount += 1;
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) {
        document.body.style.overflow = prevOverflow;
      }
    };
  }, [locked]);
}

export function useScrollPointerGuard(
  scrollRef: RefObject<HTMLElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    if (!active) return;
    const el = scrollRef.current;
    if (!el) return;

    let timer: number | undefined;
    const onScroll = () => {
      if (!el.classList.contains("is-scrolling")) {
        el.classList.add("is-scrolling");
      }
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(() => {
        el.classList.remove("is-scrolling");
        timer = undefined;
      }, 120);
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
      el.classList.remove("is-scrolling");
    };
  }, [scrollRef, active]);
}
