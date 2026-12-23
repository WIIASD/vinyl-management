import {
  type CSSProperties,
  forwardRef,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import {
  computeDiscLayout,
  PKG_PHYSICS,
  type VinylPackaging,
  type VinylPressingSpec,
} from "../lib/vinylPressing";
import { CoverArt } from "./CoverArt";
import { VinylDiscSvg } from "./VinylDiscSvg";

export interface VinylStageHandle {
  retractDiscs: () => Promise<void>;
}

interface VinylStageProps {
  releaseId: number;
  title: string;
  coverSrc: string | null;
  pressing: VinylPressingSpec;
  activeDiscIdx: number;
  onSelectDisc: (nextIdx: number) => void;
  heroCoverRef: RefObject<HTMLDivElement>;
  enterDelayMs?: number;
  skipFanEnter?: boolean;
  holdForFlight?: boolean;
  isClosing?: boolean;
  animateMetaClass?: string;
}

export function PackagingThickness({ packaging }: { packaging: VinylPackaging }) {
  if (packaging === "2lp" || packaging === "3lp") {
    return <span className="pkg-edge-right" aria-hidden="true" />;
  }
  if (packaging === "boxset") {
    return (
      <>
        <span className="pkg-spine" aria-hidden="true" />
        <span className="pkg-top-lid" aria-hidden="true" />
      </>
    );
  }
  return null;
}

export function getStageScale(packaging: VinylPackaging): number {
  if (typeof window === "undefined" || window.innerWidth >= 640) return 1;
  const phys = PKG_PHYSICS[packaging];
  const avail = Math.max(280, window.innerWidth - 24);
  return Math.min(1, avail / phys.maxSwing);
}

function clearElementAnims(el: HTMLElement | null): void {
  if (!el || typeof el.getAnimations !== "function") return;
  el.getAnimations().forEach((a) => a.cancel());
}

function canAnimate(el: HTMLElement | null): boolean {
  return Boolean(el && typeof el.animate === "function");
}

function liveTransform(el: HTMLElement, fallback: string): string {
  const cs = getComputedStyle(el);
  return cs.transform && cs.transform !== "none" ? cs.transform : fallback;
}

export const VinylStage = forwardRef<VinylStageHandle, VinylStageProps>(function VinylStage(
  {
    releaseId,
    title,
    coverSrc,
    pressing,
    activeDiscIdx,
    onSelectDisc,
    heroCoverRef,
    enterDelayMs,
    skipFanEnter = false,
    holdForFlight = false,
    isClosing = false,
    animateMetaClass = "",
  },
  ref,
) {
  const phys = PKG_PHYSICS[pressing.packaging];
  const layout = useMemo(
    () => computeDiscLayout(pressing.packaging, pressing.discs.length),
    [pressing.packaging, pressing.discs.length],
  );
  const [stageScale, setStageScale] = useState<number>(() => getStageScale(pressing.packaging));
  const discRefs = useRef<Array<HTMLDivElement | null>>([]);
  const prevDiscIdxRef = useRef<number>(-1);
  const focusSeqRef = useRef<number>(0);
  const enterDelayMsRef = useRef(enterDelayMs);
  enterDelayMsRef.current = enterDelayMs;
  const skipFanEnterRef = useRef(skipFanEnter);
  skipFanEnterRef.current = skipFanEnter;
  const physRef = useRef(phys);
  physRef.current = phys;

  useEffect(() => {
    const update = () => setStageScale(getStageScale(pressing.packaging));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [pressing.packaging]);

  const restTransform = useCallback(
    (i: number) =>
      `translateX(${layout.offsets[i] ?? 120}px) translateY(0px) rotate(${layout.angles[i] ?? 0}deg) scale(1)`,
    [layout],
  );

  const tuckTransform = useCallback(
    (j: number) =>
      `translateX(${layout.tuckBase + j * layout.tuckStep}px) translateY(0px) rotate(${Math.round((layout.angles[j] ?? 0) * 0.5)}deg) scale(1)`,
    [layout],
  );

  const apexTransform = useCallback(
    (i: number, ySign = -1) => {
      const [ax, ay] = layout.apex[i] ?? [220, -24];
      return `translateX(${ax}px) translateY(${ySign * Math.abs(ay)}px) rotate(${ySign < 0 ? 10 : -8}deg) scale(1)`;
    },
    [layout],
  );

  const frontTransform = `translateX(${phys.frontX}px) translateY(-8px) rotate(0deg) scale(${phys.frontScale})`;
  const restTransformRef = useRef(restTransform);
  restTransformRef.current = restTransform;

  // Reset & fan discs out only when release/packaging/disc count or holdForFlight changes
  useLayoutEffect(() => {
    prevDiscIdxRef.current = -1;
    const runSeq = ++focusSeqRef.current;
    const els = discRefs.current.slice(0, pressing.discs.length);
    const curPhys = physRef.current;
    const curRestTransform = restTransformRef.current;
    const delayBase = enterDelayMsRef.current ?? curPhys.discDelay;
    const shouldSkip = skipFanEnterRef.current;
    const reduced = prefersReducedMotion();

    els.forEach((el, i) => {
      if (!el) return;
      const restTf = curRestTransform(i);
      el.style.transition = "filter 200ms ease";
      el.classList.remove("is-front", "is-focused", "is-dimmed", "is-retracting");
      el.style.zIndex = String(14 - i);

      if (reduced || (shouldSkip && !holdForFlight)) {
        el.style.visibility = "";
        el.style.opacity = "1";
        el.style.transform = restTf;
        el.classList.add("is-fanned");
        clearElementAnims(el);
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            if (runSeq !== focusSeqRef.current) return;
            el.style.opacity = "";
            el.style.transition = "";
          });
        } else {
          el.style.opacity = "";
          el.style.transition = "";
        }
        return;
      }

      if (holdForFlight) {
        el.style.transition = "none";
        el.classList.remove("is-fanned");
        el.style.visibility = "hidden";
        el.style.opacity = "0";
        el.style.transform = "translateX(0) rotate(-32deg)";
        clearElementAnims(el);
        return;
      }

      if (!canAnimate(el)) {
        el.style.visibility = "";
        el.style.opacity = "1";
        el.style.transform = restTf;
        el.classList.add("is-fanned");
        clearElementAnims(el);
        el.style.opacity = "";
        el.style.transition = "";
        return;
      }

      const d = delayBase + i * curPhys.discStagger;
      el.classList.remove("is-fanned");
      el.style.visibility = "";
      el.style.opacity = "0";
      el.style.transform = "translateX(0) rotate(-32deg)";
      clearElementAnims(el);
      el.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 60,
        delay: Math.max(0, d),
        easing: "ease-out",
        fill: "both",
      });
      const anim = el.animate(
        [
          { transform: "translateX(0) rotate(-32deg)" },
          { transform: restTf },
        ],
        {
          duration: curPhys.discDur,
          delay: d,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "both",
        },
      );
      anim.onfinish = () => {
        if (runSeq !== focusSeqRef.current) return;
        // Commit final resting state before cancelling WAAPI to avoid WebKit 1-frame opacity drop
        el.style.transform = restTf;
        el.style.opacity = "1";
        el.classList.add("is-fanned");
        clearElementAnims(el);
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            if (runSeq !== focusSeqRef.current) return;
            el.style.opacity = "";
            window.requestAnimationFrame(() => {
              if (runSeq !== focusSeqRef.current) return;
              el.style.transition = "";
            });
          });
        }
      };
    });

    return () => {
      focusSeqRef.current += 1;
      els.forEach(clearElementAnims);
    };
  }, [releaseId, pressing.packaging, pressing.discs.length, holdForFlight]);

  // Zero-overlap covered-disc pull-out / put-back / direct-switch choreography
  useEffect(() => {
    const prevIdx = prevDiscIdxRef.current;
    const nextIdx = activeDiscIdx;
    if (prevIdx === nextIdx || isClosing || holdForFlight) return;
    prevDiscIdxRef.current = nextIdx;

    const seq = ++focusSeqRef.current;
    const els = discRefs.current.slice(0, pressing.discs.length);
    const coverEl = heroCoverRef.current;
    const easeOut = "cubic-bezier(0.22, 1, 0.36, 1)";
    const easePull = "cubic-bezier(0.32, 0, 0.68, 1)";

    const animateOne = (
      el: HTMLElement | null,
      fromTf: string,
      toTf: string,
      dur: number,
      easing: string,
      delay = 0,
      onDone?: () => void,
    ) => {
      if (!el) return;
      clearElementAnims(el);
      el.style.transform = fromTf;
      if (!canAnimate(el)) {
        el.style.transform = toTf;
        if (onDone) onDone();
        return;
      }
      const anim = el.animate([{ transform: fromTf }, { transform: toTf }], {
        duration: dur,
        delay,
        easing,
        fill: delay > 0 ? "both" : "forwards",
      });
      anim.onfinish = () => {
        if (seq !== focusSeqRef.current) return;
        el.style.transform = toTf;
        clearElementAnims(el);
        if (onDone) onDone();
      };
    };

    if (prefersReducedMotion()) {
      if (coverEl) {
        clearElementAnims(coverEl);
        coverEl.style.transform = "";
      }
      els.forEach((el, i) => {
        if (!el) return;
        clearElementAnims(el);
        const isTarget = i === nextIdx;
        el.style.transition = "";
        el.style.zIndex = isTarget ? "30" : String(14 - i);
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.toggle("is-front", isTarget);
        el.classList.toggle("is-focused", isTarget);
        el.classList.toggle("is-dimmed", nextIdx !== -1 && !isTarget);
        el.style.transform = isTarget ? frontTransform : restTransform(i);
      });
      return;
    }

    const coverLive = coverEl ? liveTransform(coverEl, "translateX(0px)") : "translateX(0px)";

    if (prevIdx === -1 && nextIdx !== -1) {
      els.forEach((el, i) => {
        if (!el) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.remove("is-dimmed", "is-front");
        el.classList.toggle("is-focused", i === nextIdx);
        el.style.zIndex = String(14 - i);
      });
      animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 210, easePull);
      els.forEach((el, j) => {
        if (!el) return;
        if (j < nextIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), tuckTransform(j), 200, easePull);
        } else if (j > nextIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), restTransform(j), 200, easeOut);
        }
      });
      const targetEl = els[nextIdx];
      if (targetEl) {
        const apexTf = apexTransform(nextIdx, -1);
        animateOne(targetEl, liveTransform(targetEl, restTransform(nextIdx)), apexTf, 210, easePull, 0, () => {
          targetEl.style.zIndex = "30";
          targetEl.classList.add("is-front");
          animateOne(targetEl, apexTf, frontTransform, 290, easeOut);
          animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 290, easeOut);
          els.forEach((el, i) => {
            if (!el) return;
            if (i !== nextIdx) el.classList.add("is-dimmed");
            if (i < nextIdx) animateOne(el, tuckTransform(i), restTransform(i), 290, easeOut);
          });
        });
      }
    } else if (nextIdx === -1 && prevIdx !== -1) {
      els.forEach((el) => {
        if (!el) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.remove("is-dimmed", "is-focused");
      });
      animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 180, easePull);
      els.forEach((el, j) => {
        if (!el) return;
        if (j < prevIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), tuckTransform(j), 170, easePull);
        } else if (j > prevIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), restTransform(j), 170, easeOut);
        }
      });
      const prevEl = els[prevIdx];
      if (prevEl) {
        prevEl.style.zIndex = "30";
        prevEl.classList.add("is-front");
        const apexTf = apexTransform(prevIdx, -1);
        animateOne(prevEl, liveTransform(prevEl, frontTransform), apexTf, 180, easePull, 0, () => {
          prevEl.style.zIndex = String(14 - prevIdx);
          prevEl.classList.remove("is-front");
          animateOne(prevEl, apexTf, restTransform(prevIdx), 230, easeOut);
          animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 230, easeOut);
          els.forEach((el, j) => {
            if (el && j < prevIdx) animateOne(el, tuckTransform(j), restTransform(j), 230, easeOut);
          });
        });
      }
    } else if (prevIdx !== -1 && nextIdx !== -1) {
      els.forEach((el, i) => {
        if (!el) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.remove("is-dimmed");
        el.classList.toggle("is-focused", i === nextIdx);
      });
      animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 190, easePull);
      const prevEl = els[prevIdx];
      if (prevEl) {
        const prevReturnApex = apexTransform(prevIdx, +1);
        const prevMidTarget = prevIdx < nextIdx ? tuckTransform(prevIdx) : restTransform(prevIdx);
        animateOne(prevEl, liveTransform(prevEl, frontTransform), prevReturnApex, 140, easePull, 0, () => {
          prevEl.style.zIndex = String(14 - prevIdx);
          prevEl.classList.remove("is-front");
          animateOne(prevEl, prevReturnApex, prevMidTarget, 120, easeOut);
        });
      }
      els.forEach((el, j) => {
        if (!el || j === prevIdx || j === nextIdx) return;
        if (j < nextIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), tuckTransform(j), 190, easePull);
        } else {
          animateOne(el, liveTransform(el, restTransform(j)), restTransform(j), 190, easeOut);
        }
      });
      const nextEl = els[nextIdx];
      if (nextEl) {
        nextEl.style.zIndex = String(14 - nextIdx);
        nextEl.classList.remove("is-front");
        const nextApex = apexTransform(nextIdx, -1);
        animateOne(nextEl, liveTransform(nextEl, restTransform(nextIdx)), nextApex, 210, easePull, 55, () => {
          nextEl.style.zIndex = "30";
          nextEl.classList.add("is-front");
          animateOne(nextEl, nextApex, frontTransform, 285, easeOut);
          animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 285, easeOut);
          els.forEach((el, i) => {
            if (!el) return;
            if (i !== nextIdx) el.classList.add("is-dimmed");
            if (i < nextIdx) animateOne(el, liveTransform(el, tuckTransform(i)), restTransform(i), 285, easeOut);
          });
        });
      }
    }
  }, [activeDiscIdx, isClosing, holdForFlight, pressing.discs.length, phys.nudge, heroCoverRef, frontTransform, restTransform, tuckTransform, apexTransform]);

  const retractDiscs = useCallback((): Promise<void> => {
    focusSeqRef.current += 1;
    const coverEl = heroCoverRef.current;
    if (coverEl) {
      clearElementAnims(coverEl);
      coverEl.style.transform = "";
    }
    const els = discRefs.current.slice(0, pressing.discs.length).filter((e): e is HTMLDivElement => Boolean(e));
    if (els.length === 0 || prefersReducedMotion()) {
      els.forEach((el, i) => {
        el.style.transition = "none";
        el.classList.remove("is-front", "is-focused", "is-dimmed", "is-fanned");
        el.style.zIndex = String(14 - i);
        el.style.visibility = "hidden";
        el.style.opacity = "0";
        el.style.transform = "translate3d(0%, 0, 0)";
        clearElementAnims(el);
      });
      return Promise.resolve();
    }

    const promises = els.map(
      (el, i) =>
        new Promise<void>((resolve) => {
          const cs = getComputedStyle(el);
          const startTransform = cs.transform && cs.transform !== "none" ? cs.transform : "translateX(0px)";
          const startOpacity = Number(cs.opacity || "1");
          const wasInFront = el.classList.contains("is-front") || el.style.zIndex === "30";
          // Disable CSS opacity transition before dropping .is-fanned so delayed discs never flash to 0
          el.style.transition = "filter 200ms ease";
          el.style.opacity = String(startOpacity);
          el.style.transform = startTransform;
          if (!wasInFront) {
            el.style.zIndex = String(14 - i);
          }
          el.classList.remove("is-focused", "is-dimmed", "is-fanned");
          el.classList.add("is-retracting");
          clearElementAnims(el);

          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            el.style.transition = "filter 200ms ease";
            el.classList.remove("is-front", "is-fanned");
            el.style.zIndex = String(14 - i);
            el.style.visibility = "hidden";
            el.style.opacity = "0";
            el.style.transform = "translateX(0) rotate(-26deg)";
            clearElementAnims(el);
            resolve();
          };

          if (!canAnimate(el)) {
            done();
            return;
          }

          if (wasInFront) {
            const apexTf = apexTransform(i, -1);
            const p1 = el.animate(
              [
                { transform: startTransform, opacity: startOpacity },
                { transform: apexTf, opacity: 1 },
              ],
              { duration: 110, easing: "cubic-bezier(0.32, 0, 0.68, 1)", fill: "both" },
            );
            p1.onfinish = () => {
              if (settled) return;
              el.style.transform = apexTf;
              el.style.opacity = "1";
              el.classList.remove("is-front");
              el.style.zIndex = String(14 - i);
              const p2 = el.animate(
                [
                  { transform: apexTf, opacity: 1, offset: 0 },
                  { transform: "translateX(0) rotate(-26deg)", opacity: 0, offset: 0.84 },
                  { transform: "translateX(0) rotate(-26deg)", opacity: 0, offset: 1 },
                ],
                { duration: 140, easing: "cubic-bezier(0.4, 0, 0.85, 0.55)", fill: "both" },
              );
              p1.cancel();
              p2.onfinish = done;
            };
            window.setTimeout(done, 340);
            return;
          }

          const revDelay = (els.length - 1 - i) * 10;
          const anim = el.animate(
            [
              { transform: startTransform, opacity: startOpacity, offset: 0 },
              { transform: "translateX(0) rotate(-26deg)", opacity: 0, offset: 0.82 },
              { transform: "translateX(0) rotate(-26deg)", opacity: 0, offset: 1 },
            ],
            { duration: 155, delay: revDelay, easing: "cubic-bezier(0.4, 0, 0.85, 0.55)", fill: "both" },
          );
          anim.onfinish = done;
          window.setTimeout(done, 155 + revDelay + 40);
        }),
    );

    return Promise.all(promises).then(() => undefined);
  }, [heroCoverRef, pressing.discs.length, apexTransform]);

  useImperativeHandle(ref, () => ({ retractDiscs }), [retractDiscs]);

  const isCompact = pressing.discs.length >= 4;
  const readout =
    activeDiscIdx === -1
      ? pressing.discs.length === 1
        ? `LP 1 · ${pressing.discs[0].label}`
        : `${pressing.discs.length} Discs · Click any disc or chip to inspect its sides`
      : `LP ${activeDiscIdx + 1} · ${pressing.discs[activeDiscIdx]?.label ?? ""} · ${pressing.label}`;

  return (
    <div className="flex flex-col items-center gap-6">
      <div
        className="sleeve-stage-sizer"
        style={
          {
            "--base-w": `${phys.baseW}px`,
            "--base-h": `${phys.baseH}px`,
            "--s": String(stageScale),
          } as CSSProperties
        }
      >
        <div
          className={`sleeve-stage pkg-${pressing.packaging}`}
          style={{ isolation: "isolate" }}
        >
          {Array.from({ length: pressing.discs.length }, (_, k) => {
            const i = pressing.discs.length - 1 - k;
            const disc = pressing.discs[i];
            return (
              <div
                key={`${releaseId}-disc-${i}`}
                ref={(node) => {
                  discRefs.current[i] = node;
                }}
                data-disc-idx={i}
                data-testid={i === 0 ? "release-hero-vinyl-peek" : undefined}
                className="vinyl-disc"
                style={{ zIndex: 14 - i }}
              >
                <VinylDiscSvg
                  disc={disc}
                  uid={`${releaseId}-${i}`}
                  discIdx={i}
                  onHitClick={() => {
                    if (isClosing) return;
                    onSelectDisc(activeDiscIdx === i ? -1 : i);
                  }}
                />
              </div>
            );
          })}
          <div
            ref={heroCoverRef}
            data-testid="release-hero-cover"
            className="hero-cover"
            onClick={() => {
              if (isClosing || activeDiscIdx === -1) return;
              onSelectDisc(-1);
            }}
          >
            <PackagingThickness packaging={pressing.packaging} />
            <div className="hero-cover-clip">
              <CoverArt eager src={coverSrc} title={title} className="h-full w-full" />
            </div>
          </div>
        </div>
      </div>

      <div className={`flex w-full max-w-[492px] flex-col items-center gap-2 ${animateMetaClass}`}>
        <div className="flex flex-wrap justify-center gap-1.5">
          {pressing.discs.map((disc, i) => (
            <button
              key={`${releaseId}-swatch-${i}`}
              type="button"
              data-swatch-idx={i}
              aria-label={`Highlight LP ${i + 1}: ${disc.label}`}
              aria-pressed={activeDiscIdx === i}
              onClick={() => {
                if (isClosing) return;
                onSelectDisc(activeDiscIdx === i ? -1 : i);
              }}
              className={`disc-swatch-btn ${isCompact ? "compact" : ""} ${
                activeDiscIdx === i ? "active" : ""
              }`}
            >
              <span className="swatch-mini">
                <VinylDiscSvg disc={disc} uid={`${releaseId}-${i}`} mini />
              </span>
              <span>{isCompact ? `LP ${i + 1}` : `LP ${i + 1} · ${disc.label}`}</span>
            </button>
          ))}
        </div>
        <div className="min-h-[15px] text-center font-mono text-[10px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.62)]">
          {readout}
        </div>
      </div>
    </div>
  );
});
