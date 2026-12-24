import {
  type CSSProperties,
  forwardRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { type LiquidMotionInput, pushLiquidMotion } from "../lib/liquidSim";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import {
  computeDiscLayout,
  type DiscFace,
  type DiscSideGroup,
  getDiscSideLabels,
  PKG_PHYSICS,
  type VinylDiscSpec,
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
  activeDiscFace?: DiscFace;
  playingDiscIdx?: number | null;
  playingDiscFace?: DiscFace;
  holdOutDiscIdx?: number | null;
  discSides?: DiscSideGroup[][];
  onSelectDisc: (nextIdx: number) => void;
  heroCoverRef: RefObject<HTMLDivElement>;
  enterDelayMs?: number;
  skipFanEnter?: boolean;
  holdForFlight?: boolean;
  isClosing?: boolean;
  animateMetaClass?: string;
  focusedMode?: boolean;
  isPlayingPreview?: boolean;
  onPortalFlightChange?: (active: boolean) => void;
}

interface DragPortalState {
  idx: number;
  disc: VinylDiscSpec;
  size: number;
  initialTransform: string;
  initialFilter: string;
  rotorTime: CSSNumberish | null;
  playbackRate: number;
  sideLabel?: string;
  isBackFace?: boolean;
}

const EMPTY_DISC_SIDES: DiscSideGroup[][] = [];

interface ActiveDragState {
  pointerId: number;
  pointerType: string;
  idx: number;
  el: HTMLDivElement;
  hitEl: SVGCircleElement;
  captureEl: HTMLElement | null;
  wasFront: boolean;
  phase: "pending" | "pull" | "portal";
  startClientX: number;
  startClientY: number;
  startTx: number;
  startTy: number;
  startRot: number;
  coverStartX: number;
  liveScale: number;
  baseW: number;
  baseH: number;
  portalSize: number;
  grabOffsetX: number;
  grabOffsetY: number;
  lastCenterX: number;
  lastCenterY: number;
  lastMoveTime: number;
  lastClientX: number;
  lastClientY: number;
  lastVx: number;
  lastVy: number;
  hasVelSample: boolean;
  lastTiltDeg: number;
  captured: boolean;
}

const DRAG_THRESHOLD_PX = 8;
const PORTAL_THRESHOLD_PX = 28;
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_PULL = "cubic-bezier(0.32, 0, 0.68, 1)";
const EASE_RETURN_BEAT1 = "cubic-bezier(0.28, 0.12, 0.35, 1)";
const EASE_RETURN_COVER = "cubic-bezier(0.33, 0, 0.3, 1)";
const EASE_RETURN_BEAT2 = "cubic-bezier(0.22, 0.85, 0.32, 1)";
const EASE_CLICK_PULL_BEAT1 = "cubic-bezier(0.36, 0.05, 0.45, 1)";
const EASE_CLICK_PULL_BEAT2 = "cubic-bezier(0.22, 0.86, 0.30, 1)";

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

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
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

function readLiveTranslateRotate(
  el: HTMLElement,
  fallbackX: number,
  fallbackY: number,
  fallbackRot: number,
): { x: number; y: number; rot: number } {
  const tf = getComputedStyle(el).transform;
  if (!tf || tf === "none" || typeof DOMMatrix === "undefined") {
    return { x: fallbackX, y: fallbackY, rot: fallbackRot };
  }
  try {
    const m = new DOMMatrix(tf);
    return {
      x: m.m41,
      y: m.m42,
      rot: (Math.atan2(m.b, m.a) * 180) / Math.PI,
    };
  } catch {
    return { x: fallbackX, y: fallbackY, rot: fallbackRot };
  }
}

function formatPortalTransform(
  cx: number,
  cy: number,
  size: number,
  scale: number,
  rotDeg: number,
): string {
  const half = size / 2;
  return `translate3d(${(cx - half).toFixed(2)}px, ${(cy - half).toFixed(2)}px, 0) scale(${scale}) rotate(${rotDeg.toFixed(2)}deg)`;
}

function formatDropShadow(
  x: number,
  y: number,
  blur: number,
  alpha: number,
  scale = 1,
): string {
  const sx = Number((x * scale).toFixed(2));
  const sy = Number((y * scale).toFixed(2));
  const sb = Number((blur * scale).toFixed(2));
  return `drop-shadow(${sx}px ${sy}px ${sb}px rgba(0, 0, 0, ${alpha}))`;
}

function readRotorTime(root: HTMLElement | null): CSSNumberish | null {
  if (!root) return null;
  const rotor = root.querySelector<SVGGElement>(".disc-rotor");
  if (!rotor || typeof rotor.getAnimations !== "function") return null;
  const anim = rotor.getAnimations()[0];
  return anim?.currentTime ?? null;
}

function applyDiscPlaybackRate(root: HTMLElement | null, rate: number): void {
  if (!root) return;
  const rotors = root.querySelectorAll<SVGGElement>(".disc-rotor");
  rotors.forEach((rotor) => {
    if (typeof rotor.getAnimations !== "function") return;
    rotor.getAnimations().forEach((anim) => {
      if (typeof anim.updatePlaybackRate === "function") {
        try {
          anim.updatePlaybackRate(rate);
        } catch {
          // Ignore engines rejecting playback rate updates
        }
      }
    });
  });
}

function applyRotorTime(
  root: HTMLElement | null,
  time: CSSNumberish | null,
  playbackRate?: number,
): void {
  if (!root) return;
  const rotors = root.querySelectorAll<SVGGElement>(".disc-rotor");
  rotors.forEach((rotor) => {
    if (typeof rotor.getAnimations !== "function") return;
    rotor.getAnimations().forEach((anim) => {
      if (time !== null) {
        try {
          anim.currentTime = time;
        } catch {
          // Ignore engines that reject CSSNumberish sync on CSS animations
        }
      }
      if (playbackRate !== undefined && typeof anim.updatePlaybackRate === "function") {
        try {
          anim.updatePlaybackRate(playbackRate);
        } catch {
          // Ignore engines rejecting playback rate updates
        }
      }
    });
  });
}

function measureLiveScale(stageEl: HTMLElement | null, fallback: number): number {
  if (!stageEl || stageEl.offsetWidth <= 0) return fallback || 1;
  const w = stageEl.getBoundingClientRect().width;
  return w > 0 ? w / stageEl.offsetWidth : fallback || 1;
}

export const VinylStage = forwardRef<VinylStageHandle, VinylStageProps>(function VinylStage(
  {
    releaseId,
    title,
    coverSrc,
    pressing,
    activeDiscIdx,
    activeDiscFace = "front",
    playingDiscIdx = null,
    playingDiscFace = "front",
    holdOutDiscIdx = null,
    discSides = EMPTY_DISC_SIDES,
    onSelectDisc,
    heroCoverRef,
    enterDelayMs,
    skipFanEnter = false,
    holdForFlight = false,
    isClosing = false,
    animateMetaClass = "",
    focusedMode = false,
    isPlayingPreview = false,
    onPortalFlightChange,
  },
  ref,
) {
  const phys = PKG_PHYSICS[pressing.packaging];
  const layout = useMemo(
    () => computeDiscLayout(pressing.packaging, pressing.discs.length),
    [pressing.packaging, pressing.discs.length],
  );
  const [stageScale, setStageScale] = useState<number>(() => getStageScale(pressing.packaging));
  const [dragPortal, setDragPortal] = useState<DragPortalState | null>(null);
  const [displayedFaces, setDisplayedFaces] = useState<Record<number, DiscFace>>({});

  const stageRef = useRef<HTMLDivElement | null>(null);
  const portalElRef = useRef<HTMLDivElement | null>(null);
  const discRefs = useRef<Array<HTMLDivElement | null>>([]);
  const flipperRefs = useRef<Array<HTMLDivElement | null>>([]);
  const prevDiscIdxRef = useRef<number>(-1);
  const prevHoldOutDiscIdxRef = useRef<number | null>(null);
  const holdReturnTokensRef = useRef<Record<number, number>>({});
  const flipTimersRef = useRef<Record<number, number>>({});
  const flipAnimsRef = useRef<Record<number, Animation | null>>({});
  const flipTokensRef = useRef<Record<number, number>>({});
  const reorientSeqRef = useRef<number>(0);
  const reorientTimersRef = useRef<Record<number, number[]>>({});
  const reorientActiveRef = useRef<Record<number, boolean>>({});
  const lastScheduledFaceRef = useRef<Record<number, DiscFace>>({});
  const prevFlipActiveIdxRef = useRef<number>(-1);
  const prevFlipReleaseIdRef = useRef<number>(releaseId);
  const displayedFacesRef = useRef<Record<number, DiscFace>>(displayedFaces);
  displayedFacesRef.current = displayedFaces;
  const playingDiscIdxRef = useRef<number | null>(playingDiscIdx);
  playingDiscIdxRef.current = playingDiscIdx;
  const playingDiscFaceRef = useRef<DiscFace>(playingDiscFace);
  playingDiscFaceRef.current = playingDiscFace;
  const holdOutDiscIdxRef = useRef<number | null>(holdOutDiscIdx);
  holdOutDiscIdxRef.current = holdOutDiscIdx;
  const isPlayingPreviewRef = useRef<boolean>(isPlayingPreview);
  isPlayingPreviewRef.current = isPlayingPreview;
  const discSidesRef = useRef(discSides);
  discSidesRef.current = discSides;
  const focusSeqRef = useRef<number>(0);
  const enterDelayMsRef = useRef(enterDelayMs);
  enterDelayMsRef.current = enterDelayMs;
  const skipFanEnterRef = useRef(skipFanEnter);
  skipFanEnterRef.current = skipFanEnter;
  const physRef = useRef(phys);
  physRef.current = phys;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const stageScaleRef = useRef(stageScale);
  stageScaleRef.current = stageScale;
  const activeDiscIdxRef = useRef(activeDiscIdx);
  activeDiscIdxRef.current = activeDiscIdx;
  const activeDiscFaceRef = useRef(activeDiscFace);
  activeDiscFaceRef.current = activeDiscFace;
  const isClosingRef = useRef(isClosing);
  isClosingRef.current = isClosing;
  const holdForFlightRef = useRef(holdForFlight);
  holdForFlightRef.current = holdForFlight;
  const discSpecsRef = useRef(pressing.discs);
  discSpecsRef.current = pressing.discs;
  const onSelectDiscRef = useRef(onSelectDisc);
  onSelectDiscRef.current = onSelectDisc;

  const isMountedRef = useRef(true);
  const isRetractingRef = useRef(false);
  const dragLandingIdxRef = useRef(-1);
  const dragReturnIdxRef = useRef(-1);
  const justDraggedRef = useRef(false);
  const justDraggedTimerRef = useRef<number | null>(null);
  const landingSeqRef = useRef(0);
  const isLandingRef = useRef(false);
  const landingDiscIdxRef = useRef(-1);
  const landingWasFrontRef = useRef(false);
  const landingReturningToSleeveRef = useRef(false);
  const portalAnimRef = useRef<Animation | null>(null);
  const portalLandingTimerRef = useRef<number | null>(null);
  const latestPortalTransformRef = useRef("");
  const latestPortalFilterRef = useRef("");
  const dragStateRef = useRef<ActiveDragState | null>(null);
  const detachWindowListenersRef = useRef<(() => void) | null>(null);
  const hoverLiquidRef = useRef<{ idx: number; x: number; y: number; t: number } | null>(null);
  const releaseIdRef = useRef(releaseId);
  releaseIdRef.current = releaseId;

  const pushLiquid = useCallback((idx: number, input: LiquidMotionInput) => {
    if (discSpecsRef.current[idx]?.finish !== "liquid") return;
    pushLiquidMotion(`${releaseIdRef.current}-${idx}`, input);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const portalActive = dragPortal !== null;
  useLayoutEffect(() => {
    onPortalFlightChange?.(portalActive);
  }, [portalActive, onPortalFlightChange]);

  useEffect(() => () => onPortalFlightChange?.(false), [onPortalFlightChange]);

  useEffect(() => {
    const update = () => setStageScale(getStageScale(pressing.packaging));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [pressing.packaging]);

  useEffect(() => {
    for (let i = 0; i < pressing.discs.length; i++) {
      const el = discRefs.current[i];
      if (!el) continue;
      const rate = isPlayingPreview && playingDiscIdx === i ? 9.5 : 1;
      applyDiscPlaybackRate(el, rate);
    }
    if (portalElRef.current && dragPortal) {
      const rate = isPlayingPreview && playingDiscIdx === dragPortal.idx ? 9.5 : 1;
      applyDiscPlaybackRate(portalElRef.current, rate);
    }
  }, [isPlayingPreview, playingDiscIdx, releaseId, activeDiscIdx, pressing.discs.length, dragPortal]);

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
  const playingBehindX = Math.max(-6, phys.frontX - 112);
  const playingBehindTransform = `translateX(${playingBehindX}px) translateY(-10px) rotate(0deg) scale(${Number((phys.frontScale * 0.96).toFixed(3))})`;
  const restTransformRef = useRef(restTransform);
  restTransformRef.current = restTransform;
  const tuckTransformRef = useRef(tuckTransform);
  tuckTransformRef.current = tuckTransform;
  const apexTransformRef = useRef(apexTransform);
  apexTransformRef.current = apexTransform;
  const frontTransformRef = useRef(frontTransform);
  frontTransformRef.current = frontTransform;
  const playingBehindTransformRef = useRef(playingBehindTransform);
  playingBehindTransformRef.current = playingBehindTransform;

  const clearReorientForDisc = useCallback((i: number) => {
    const timers = reorientTimersRef.current[i];
    if (timers && timers.length > 0) {
      timers.forEach((id) => window.clearTimeout(id));
      delete reorientTimersRef.current[i];
    }
    reorientActiveRef.current[i] = false;
    discRefs.current[i]?.removeAttribute("data-disc-reorienting");
  }, []);

  const cancelAllReorients = useCallback(() => {
    reorientSeqRef.current += 1;
    const keys = new Set<number>([
      ...Object.keys(reorientTimersRef.current).map(Number),
      ...Object.keys(reorientActiveRef.current).map(Number),
      ...discRefs.current.map((_, idx) => idx),
    ]);
    keys.forEach((idx) => clearReorientForDisc(idx));
  }, [clearReorientForDisc]);

  const clearFlipForDisc = useCallback(
    (i: number) => {
      clearReorientForDisc(i);
      flipTokensRef.current[i] = (flipTokensRef.current[i] ?? 0) + 1;
      const timer = flipTimersRef.current[i];
      if (timer !== undefined) {
        window.clearTimeout(timer);
        delete flipTimersRef.current[i];
      }
      const anim = flipAnimsRef.current[i];
      if (anim) {
        anim.onfinish = null;
        anim.cancel();
        flipAnimsRef.current[i] = null;
      }
      const flipperEl = flipperRefs.current[i];
      if (flipperEl) {
        flipperEl.style.transform = "";
      }
    },
    [clearReorientForDisc],
  );

  const clearAllFlips = useCallback(() => {
    cancelAllReorients();
    const keys = new Set<number>([
      ...Object.keys(flipTimersRef.current).map(Number),
      ...Object.keys(flipAnimsRef.current).map(Number),
      ...flipperRefs.current.map((_, idx) => idx),
    ]);
    keys.forEach((idx) => clearFlipForDisc(idx));
  }, [cancelAllReorients, clearFlipForDisc]);

  useEffect(() => () => clearAllFlips(), [clearAllFlips]);

  const startTwoPhaseFlip = useCallback(
    (
      discIdx: number,
      toFace: DiscFace,
      token: number,
      options?: { phase1Ms?: number; phase2Ms?: number; onComplete?: () => void },
    ) => {
      if (!isMountedRef.current || flipTokensRef.current[discIdx] !== token) return;
      if (isClosingRef.current || holdForFlightRef.current) return;

      const flipperEl = flipperRefs.current[discIdx];
      const nextRate =
        isPlayingPreviewRef.current && playingDiscIdxRef.current === discIdx ? 9.5 : 1;

      if (prefersReducedMotion() || !flipperEl || typeof flipperEl.animate !== "function") {
        const savedTime = readRotorTime(flipperEl);
        displayedFacesRef.current = { ...displayedFacesRef.current, [discIdx]: toFace };
        setDisplayedFaces((prev) =>
          prev[discIdx] === toFace ? prev : { ...prev, [discIdx]: toFace },
        );
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            if (flipTokensRef.current[discIdx] !== token) return;
            applyRotorTime(flipperRefs.current[discIdx], savedTime, nextRate);
          });
        } else {
          applyRotorTime(flipperEl, savedTime, nextRate);
        }
        options?.onComplete?.();
        return;
      }

      const dir = toFace === "back" ? 1 : -1;
      const phase1Ms = options?.phase1Ms ?? 210;
      const phase2Ms = options?.phase2Ms ?? 240;
      clearElementAnims(flipperEl);
      const p1 = flipperEl.animate(
        [
          { transform: "rotateY(0deg) scale(1)" },
          { transform: `rotateY(${dir * 82}deg) scale(1.035)` },
        ],
        {
          duration: phase1Ms,
          easing: "cubic-bezier(0.32, 0, 0.9, 0.6)",
          fill: "forwards",
        },
      );
      flipAnimsRef.current[discIdx] = p1;

      let p1Finished = false;
      const onP1Finish = () => {
        if (p1Finished) return;
        p1Finished = true;
        if (flipTimersRef.current[discIdx] !== undefined) {
          window.clearTimeout(flipTimersRef.current[discIdx]);
          delete flipTimersRef.current[discIdx];
        }
        if (!isMountedRef.current || flipTokensRef.current[discIdx] !== token) return;

        const savedTime = readRotorTime(flipperEl);
        const rateNow =
          isPlayingPreviewRef.current && playingDiscIdxRef.current === discIdx ? 9.5 : 1;
        displayedFacesRef.current = { ...displayedFacesRef.current, [discIdx]: toFace };
        flushSync(() => {
          setDisplayedFaces((prev) =>
            prev[discIdx] === toFace ? prev : { ...prev, [discIdx]: toFace },
          );
        });
        applyRotorTime(flipperEl, savedTime, rateNow);

        // Start phase 2 BEFORE cancelling phase 1 so the disc never drops to 0px / transform: none
        const p2 = flipperEl.animate(
          [
            { transform: `rotateY(${-dir * 76}deg) scale(1.035)` },
            { transform: "rotateY(0deg) scale(1)" },
          ],
          {
            duration: phase2Ms,
            easing: "cubic-bezier(0.1, 0.4, 0.25, 1)",
            fill: "forwards",
          },
        );
        flipAnimsRef.current[discIdx] = p2;
        p1.onfinish = null;
        p1.cancel();

        let p2Finished = false;
        const onP2Finish = () => {
          if (p2Finished) return;
          p2Finished = true;
          if (flipTimersRef.current[discIdx] !== undefined) {
            window.clearTimeout(flipTimersRef.current[discIdx]);
            delete flipTimersRef.current[discIdx];
          }
          if (flipTokensRef.current[discIdx] !== token) return;
          flipperEl.style.transform = "";
          p2.onfinish = null;
          p2.cancel();
          if (flipAnimsRef.current[discIdx] === p2) {
            flipAnimsRef.current[discIdx] = null;
          }
          options?.onComplete?.();
        };
        p2.onfinish = onP2Finish;
        flipTimersRef.current[discIdx] = window.setTimeout(onP2Finish, phase2Ms + 90);
      };

      p1.onfinish = onP1Finish;
      flipTimersRef.current[discIdx] = window.setTimeout(onP1Finish, phase1Ms + 90);
    },
    [],
  );

  const reorientSleeveDiscToFront = useCallback(
    (discIdx: number, token: number) => {
      const el = discRefs.current[discIdx];
      const flipperEl = flipperRefs.current[discIdx];
      if (prefersReducedMotion() || !el || !canAnimate(el) || !flipperEl || !canAnimate(flipperEl)) {
        startTwoPhaseFlip(discIdx, "front", token);
        return;
      }

      const cancelSeq = reorientSeqRef.current;
      reorientActiveRef.current[discIdx] = true;
      reorientTimersRef.current[discIdx] = [];
      el.setAttribute("data-disc-reorienting", "true");

      const valid = () =>
        isMountedRef.current &&
        flipTokensRef.current[discIdx] === token &&
        reorientSeqRef.current === cancelSeq &&
        !isClosingRef.current &&
        !holdForFlightRef.current &&
        !isRetractingRef.current &&
        activeDiscIdxRef.current !== discIdx &&
        holdOutDiscIdxRef.current !== discIdx;

      const schedule = (ms: number, fn: () => void) => {
        const id = window.setTimeout(() => {
          const list = reorientTimersRef.current[discIdx];
          if (list) {
            reorientTimersRef.current[discIdx] = list.filter((t) => t !== id);
          }
          if (!valid()) return;
          fn();
        }, ms);
        (reorientTimersRef.current[discIdx] ??= []).push(id);
      };

      const step = (
        node: HTMLElement | null,
        fromTf: string,
        toTf: string,
        dur: number,
        easing: string,
        onDone?: () => void,
      ) => {
        if (!node) {
          onDone?.();
          return;
        }
        clearElementAnims(node);
        node.style.transform = fromTf;
        if (!canAnimate(node)) {
          node.style.transform = toTf;
          onDone?.();
          return;
        }
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (!valid()) return;
          node.style.transform = toTf;
          clearElementAnims(node);
          onDone?.();
        };
        const anim = node.animate([{ transform: fromTf }, { transform: toTf }], {
          duration: dur,
          easing,
          fill: "forwards",
        });
        anim.onfinish = finish;
        schedule(dur + 90, finish);
      };

      const coverEl = heroCoverRef.current;
      const apexTf = apexTransformRef.current(discIdx, -1);
      const restTf = restTransformRef.current(discIdx);
      const tuckCoveringDiscs = (dur: number, easing: string) => {
        for (let j = 0; j < discIdx; j++) {
          if (j === activeDiscIdxRef.current || j === holdOutDiscIdxRef.current) continue;
          const other = discRefs.current[j];
          if (!other) continue;
          step(
            other,
            liveTransform(other, restTransformRef.current(j)),
            tuckTransformRef.current(j),
            dur,
            easing,
          );
        }
      };
      const restoreCoveringDiscs = (dur: number, easing: string) => {
        for (let j = 0; j < discIdx; j++) {
          if (j === activeDiscIdxRef.current || j === holdOutDiscIdxRef.current) continue;
          const other = discRefs.current[j];
          if (!other) continue;
          step(
            other,
            liveTransform(other, tuckTransformRef.current(j)),
            restTransformRef.current(j),
            dur,
            easing,
          );
        }
      };

      const beginBeat3 = () => {
        if (!valid()) return;
        schedule(140, () => {
          if (!valid()) return;
          const coverLive = coverEl ? liveTransform(coverEl, "translateX(0px)") : "translateX(0px)";
          step(
            coverEl,
            coverLive,
            `translateX(${-physRef.current.nudge}px)`,
            320,
            EASE_RETURN_COVER,
          );
          tuckCoveringDiscs(320, EASE_RETURN_COVER);
          const beat3StartTf = liveTransform(
            el,
            activeDiscIdxRef.current === -1 ? frontTransformRef.current : apexTf,
          );
          step(el, beat3StartTf, apexTf, 340, EASE_RETURN_BEAT1, () => {
            if (!valid()) return;
            el.style.zIndex = String(14 - discIdx);
            step(
              coverEl,
              `translateX(${-physRef.current.nudge}px)`,
              "translateX(0px)",
              440,
              EASE_RETURN_BEAT2,
              () => {
                if (coverEl) coverEl.style.transform = "";
              },
            );
            restoreCoveringDiscs(440, EASE_RETURN_BEAT2);
            step(el, apexTf, restTf, 440, EASE_RETURN_BEAT2, () => {
              if (!valid()) return;
              clearReorientForDisc(discIdx);
              el.style.transform = restTf;
              el.style.zIndex = String(14 - discIdx);
              clearElementAnims(el);
            });
          });
        });
      };

      const beginBeat2 = () => {
        schedule(80, () => {
          if (!valid()) return;
          startTwoPhaseFlip(discIdx, "front", token, {
            phase1Ms: 290,
            phase2Ms: 310,
            onComplete: beginBeat3,
          });
        });
      };

      // Beat 1: pull smoothly out into open air before flipping
      const coverLive = coverEl ? liveTransform(coverEl, "translateX(0px)") : "translateX(0px)";
      step(
        coverEl,
        coverLive,
        `translateX(${-physRef.current.nudge}px)`,
        340,
        EASE_CLICK_PULL_BEAT1,
      );
      tuckCoveringDiscs(340, EASE_CLICK_PULL_BEAT1);
      step(el, liveTransform(el, restTf), apexTf, 360, EASE_CLICK_PULL_BEAT1, () => {
        if (!valid()) return;
        if (activeDiscIdxRef.current === -1) {
          el.style.zIndex = "28";
          step(
            coverEl,
            `translateX(${-physRef.current.nudge}px)`,
            "translateX(0px)",
            420,
            EASE_CLICK_PULL_BEAT2,
            () => {
              if (coverEl) coverEl.style.transform = "";
            },
          );
          restoreCoveringDiscs(420, EASE_CLICK_PULL_BEAT2);
          step(el, apexTf, frontTransformRef.current, 420, EASE_CLICK_PULL_BEAT2, () => {
            if (!valid()) return;
            beginBeat2();
          });
        } else {
          el.style.zIndex = "24";
          step(
            coverEl,
            `translateX(${-physRef.current.nudge}px)`,
            "translateX(0px)",
            320,
            EASE_OUT,
            () => {
              if (coverEl) coverEl.style.transform = "";
            },
          );
          restoreCoveringDiscs(320, EASE_OUT);
          beginBeat2();
        }
      });
    },
    [clearReorientForDisc, heroCoverRef, startTwoPhaseFlip],
  );

  useEffect(() => {
    const releaseChanged = prevFlipReleaseIdRef.current !== releaseId;
    prevFlipReleaseIdRef.current = releaseId;
    if (releaseChanged) {
      clearAllFlips();
      prevFlipActiveIdxRef.current = -1;
      lastScheduledFaceRef.current = {};
      displayedFacesRef.current = {};
      setDisplayedFaces({});
    }

    if (isClosing || holdForFlight) {
      clearAllFlips();
      prevFlipActiveIdxRef.current = -1;
      lastScheduledFaceRef.current = {};
      displayedFacesRef.current = {};
      setDisplayedFaces({});
      return;
    }

    const prevActiveIdx = prevFlipActiveIdxRef.current;
    prevFlipActiveIdxRef.current = activeDiscIdx;

    const getTargetFace = (i: number): DiscFace => {
      if (i === activeDiscIdx) return activeDiscFace;
      if (playingDiscIdx !== null && i === playingDiscIdx) return playingDiscFace;
      return "front";
    };

    for (let i = 0; i < pressing.discs.length; i++) {
      const target = getTargetFace(i);
      const shown = displayedFacesRef.current[i] ?? "front";
      const scheduled = lastScheduledFaceRef.current[i] ?? shown;
      if (
        target === scheduled &&
        !(
          target !== shown &&
          flipAnimsRef.current[i] == null &&
          flipTimersRef.current[i] === undefined &&
          !reorientActiveRef.current[i]
        )
      ) {
        continue;
      }

      // Leaving playing-behind: staging effect's animateHoldReturn flips in open air first, then glides back
      const isLeavingHoldOut =
        prevHoldOutDiscIdxRef.current === i &&
        prevDiscIdxRef.current !== -1 &&
        prevDiscIdxRef.current !== i &&
        i !== activeDiscIdx &&
        i !== holdOutDiscIdx;
      if (shown === "back" && target === "front" && isLeavingHoldOut) {
        continue;
      }

      clearFlipForDisc(i);
      lastScheduledFaceRef.current[i] = target;
      if (shown === target) {
        continue;
      }

      const token = flipTokensRef.current[i];
      const inSleeve = i !== activeDiscIdx && i !== holdOutDiscIdx && i !== prevActiveIdx;
      if (shown === "back" && target === "front" && inSleeve) {
        reorientSleeveDiscToFront(i, token);
        continue;
      }

      const comingFromSleeveOrSwitch =
        target === "back" && i === activeDiscIdx && prevActiveIdx !== i;
      const delayMs =
        comingFromSleeveOrSwitch &&
        !prefersReducedMotion() &&
        typeof flipperRefs.current[i]?.animate === "function"
          ? 420
          : 0;

      if (delayMs > 0) {
        flipTimersRef.current[i] = window.setTimeout(() => {
          delete flipTimersRef.current[i];
          startTwoPhaseFlip(i, target, token);
        }, delayMs);
      } else {
        startTwoPhaseFlip(i, target, token);
      }
    }
  }, [
    activeDiscIdx,
    activeDiscFace,
    playingDiscIdx,
    playingDiscFace,
    holdOutDiscIdx,
    isClosing,
    holdForFlight,
    releaseId,
    pressing.discs.length,
    clearAllFlips,
    clearFlipForDisc,
    reorientSleeveDiscToFront,
    startTwoPhaseFlip,
  ]);

  const clearJustDraggedTimer = useCallback(() => {
    if (justDraggedTimerRef.current !== null) {
      window.clearTimeout(justDraggedTimerRef.current);
      justDraggedTimerRef.current = null;
    }
  }, []);

  const scheduleClearJustDragged = useCallback(() => {
    clearJustDraggedTimer();
    justDraggedTimerRef.current = window.setTimeout(() => {
      justDraggedRef.current = false;
      justDraggedTimerRef.current = null;
    }, 50);
  }, [clearJustDraggedTimer]);

  const abortActiveDrag = useCallback(
    (restoreDisc: boolean) => {
      landingSeqRef.current += 1;
      if (portalLandingTimerRef.current !== null) {
        window.clearTimeout(portalLandingTimerRef.current);
        portalLandingTimerRef.current = null;
      }
      if (portalElRef.current) {
        portalElRef.current.style.visibility = "hidden";
      }
      if (portalAnimRef.current) {
        portalAnimRef.current.onfinish = null;
        portalAnimRef.current.cancel();
        portalAnimRef.current = null;
      }
      if (detachWindowListenersRef.current) {
        detachWindowListenersRef.current();
        detachWindowListenersRef.current = null;
      }

      const drag = dragStateRef.current;
      dragStateRef.current = null;
      const wasLanding = isLandingRef.current;
      const landingIdx = landingDiscIdxRef.current;
      const wasReturning = landingReturningToSleeveRef.current;
      isLandingRef.current = false;
      landingDiscIdxRef.current = -1;
      landingReturningToSleeveRef.current = false;
      dragLandingIdxRef.current = -1;
      dragReturnIdxRef.current = -1;
      document.body.classList.remove("is-vinyl-dragging");

      if (drag) {
        if (drag.captured && drag.captureEl && typeof drag.captureEl.releasePointerCapture === "function") {
          try {
            drag.captureEl.releasePointerCapture(drag.pointerId);
          } catch {
            // Ignore if capture was already released
          }
        }
        pushLiquid(drag.idx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
        drag.el.classList.remove("is-dragging");
        if (restoreDisc) {
          const isHeldBehind =
            drag.idx === holdOutDiscIdxRef.current &&
            activeDiscIdxRef.current !== -1 &&
            activeDiscIdxRef.current !== drag.idx;
          drag.el.style.visibility = "";
          drag.el.style.opacity = "1";
          drag.el.style.transition = "";
          drag.el.style.transform = drag.wasFront
            ? frontTransformRef.current
            : isHeldBehind
              ? playingBehindTransformRef.current
              : restTransformRef.current(drag.idx);
          if (drag.wasFront) {
            drag.el.style.zIndex = "30";
            drag.el.classList.add("is-fanned", "is-front", "is-focused");
            drag.el.classList.remove("is-playing-behind");
          } else if (isHeldBehind) {
            drag.el.style.zIndex = "24";
            drag.el.classList.add("is-fanned", "is-playing-behind");
            drag.el.classList.remove("is-front", "is-focused");
          } else {
            drag.el.style.zIndex = String(14 - drag.idx);
            drag.el.classList.add("is-fanned");
            drag.el.classList.remove("is-front", "is-focused", "is-playing-behind");
          }
        }
      } else if (wasLanding && landingIdx >= 0 && restoreDisc) {
        const el = discRefs.current[landingIdx];
        if (el) {
          const shouldBeFront =
            !wasReturning &&
            (landingWasFrontRef.current || activeDiscIdxRef.current === landingIdx);
          const isHeldBehind =
            !shouldBeFront &&
            landingIdx === holdOutDiscIdxRef.current &&
            activeDiscIdxRef.current !== -1 &&
            activeDiscIdxRef.current !== landingIdx;
          el.classList.remove("is-dragging");
          el.style.visibility = "";
          el.style.opacity = "1";
          el.style.transition = "";
          el.style.transform = shouldBeFront
            ? frontTransformRef.current
            : isHeldBehind
              ? playingBehindTransformRef.current
              : restTransformRef.current(landingIdx);
          if (shouldBeFront) {
            el.style.zIndex = "30";
            el.classList.add("is-fanned", "is-front", "is-focused");
            el.classList.remove("is-playing-behind");
          } else if (isHeldBehind) {
            el.style.zIndex = "24";
            el.classList.add("is-fanned", "is-playing-behind");
            el.classList.remove("is-front", "is-focused");
          } else {
            el.style.zIndex = String(14 - landingIdx);
            el.classList.add("is-fanned");
            el.classList.remove("is-front", "is-focused", "is-playing-behind");
          }
        }
      }

      if (restoreDisc) {
        const coverEl = heroCoverRef.current;
        if (coverEl) {
          clearElementAnims(coverEl);
          coverEl.style.transform = "";
        }
      }

      if (isMountedRef.current) {
        setDragPortal(null);
      }
    },
    [heroCoverRef, pushLiquid],
  );

  // Sync rotor animation phase, initial transform, and hide in-stage disc atomically when portal mounts
  useLayoutEffect(() => {
    if (!dragPortal || isLandingRef.current) return;
    const portalEl = portalElRef.current;
    const inStageEl = discRefs.current[dragPortal.idx];
    if (portalEl) {
      if (latestPortalTransformRef.current) {
        portalEl.style.transform = latestPortalTransformRef.current;
      }
      if (latestPortalFilterRef.current) {
        portalEl.style.filter = latestPortalFilterRef.current;
      }
      applyRotorTime(portalEl, dragPortal.rotorTime, dragPortal.playbackRate);
    }
    if (inStageEl) {
      inStageEl.style.visibility = "hidden";
    }
  }, [dragPortal]);

  // Reset & fan discs out only when release/packaging/disc count or holdForFlight changes
  useLayoutEffect(() => {
    abortActiveDrag(false);
    isRetractingRef.current = false;
    prevDiscIdxRef.current = -1;
    prevHoldOutDiscIdxRef.current = null;
    for (let i = 0; i < pressing.discs.length; i++) {
      holdReturnTokensRef.current[i] = (holdReturnTokensRef.current[i] ?? 0) + 1;
    }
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
      el.classList.remove("is-front", "is-focused", "is-playing-behind", "is-retracting", "is-dragging");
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
          easing: EASE_OUT,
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
      clearJustDraggedTimer();
      abortActiveDrag(false);
      els.forEach(clearElementAnims);
    };
  }, [
    releaseId,
    pressing.packaging,
    pressing.discs.length,
    holdForFlight,
    abortActiveDrag,
    clearJustDraggedTimer,
  ]);

  // Zero-overlap covered-disc pull-out / put-back / playing-behind / direct-switch choreography
  useEffect(() => {
    const prevIdx = prevDiscIdxRef.current;
    const nextIdx = activeDiscIdx;
    const oldHoldIdx = prevHoldOutDiscIdxRef.current;
    const newHoldIdx = holdOutDiscIdx;
    if (isClosing || holdForFlight) return;
    if (prevIdx === nextIdx && oldHoldIdx === newHoldIdx) return;
    prevDiscIdxRef.current = nextIdx;
    prevHoldOutDiscIdxRef.current = newHoldIdx;

    const animateHoldReturn = (targetIdx: number) => {
      const el = discRefs.current[targetIdx];
      if (!el) return;
      const token = (holdReturnTokensRef.current[targetIdx] ?? 0) + 1;
      holdReturnTokensRef.current[targetIdx] = token;
      el.style.transition = "";
      el.style.opacity = "";
      el.classList.add("is-fanned");
      el.classList.remove("is-front", "is-focused");
      const restTf = restTransform(targetIdx);

      const runGlideOut = () => {
        if (holdReturnTokensRef.current[targetIdx] !== token || !isMountedRef.current) return;
        el.classList.remove("is-playing-behind");
        if (prefersReducedMotion() || !canAnimate(el)) {
          clearElementAnims(el);
          el.style.zIndex = String(14 - targetIdx);
          el.style.transform = restTf;
          return;
        }
        const fromTf = liveTransform(el, playingBehindTransform);
        const apexTf = apexTransform(targetIdx, +1);
        el.style.zIndex = "24";
        clearElementAnims(el);
        el.style.transform = fromTf;
        const p1 = el.animate([{ transform: fromTf }, { transform: apexTf }], {
          duration: 300,
          easing: EASE_RETURN_BEAT1,
          fill: "forwards",
        });
        p1.onfinish = () => {
          if (holdReturnTokensRef.current[targetIdx] !== token || !isMountedRef.current) return;
          el.style.zIndex = String(14 - targetIdx);
          el.style.transform = apexTf;
          clearElementAnims(el);
          const p2 = el.animate([{ transform: apexTf }, { transform: restTf }], {
            duration: 360,
            easing: EASE_RETURN_BEAT2,
            fill: "forwards",
          });
          p2.onfinish = () => {
            if (holdReturnTokensRef.current[targetIdx] !== token || !isMountedRef.current) return;
            el.style.transform = restTf;
            clearElementAnims(el);
          };
        };
      };

      const isShowingBack = (displayedFacesRef.current[targetIdx] ?? "front") === "back";
      clearFlipForDisc(targetIdx);
      lastScheduledFaceRef.current[targetIdx] = "front";

      if (isShowingBack && !prefersReducedMotion() && canAnimate(flipperRefs.current[targetIdx])) {
        el.style.zIndex = "24";
        el.classList.add("is-playing-behind");
        const flipToken = flipTokensRef.current[targetIdx];
        startTwoPhaseFlip(targetIdx, "front", flipToken, {
          onComplete: () => {
            if (holdReturnTokensRef.current[targetIdx] !== token || !isMountedRef.current) return;
            runGlideOut();
          },
        });
        return;
      }

      if (isShowingBack) {
        startTwoPhaseFlip(targetIdx, "front", flipTokensRef.current[targetIdx]);
      }
      runGlideOut();
    };

    // Focus unchanged: only holdOutDiscIdx changed (e.g., track ended or switched externally)
    if (prevIdx === nextIdx) {
      if (oldHoldIdx !== null && oldHoldIdx !== newHoldIdx && oldHoldIdx !== nextIdx && nextIdx !== -1) {
        animateHoldReturn(oldHoldIdx);
      }
      if (newHoldIdx !== null && newHoldIdx !== oldHoldIdx && newHoldIdx !== nextIdx && nextIdx !== -1) {
        const el = discRefs.current[newHoldIdx];
        if (el) {
          const token = (holdReturnTokensRef.current[newHoldIdx] ?? 0) + 1;
          holdReturnTokensRef.current[newHoldIdx] = token;
          el.style.transition = "";
          el.style.opacity = "";
          el.style.zIndex = "24";
          el.classList.add("is-fanned", "is-playing-behind");
          el.classList.remove("is-front", "is-focused");
          if (prefersReducedMotion() || !canAnimate(el)) {
            clearElementAnims(el);
            el.style.transform = playingBehindTransform;
          } else {
            const fromTf = liveTransform(el, restTransform(newHoldIdx));
            clearElementAnims(el);
            el.style.transform = fromTf;
            const anim = el.animate([{ transform: fromTf }, { transform: playingBehindTransform }], {
              duration: 280,
              easing: EASE_OUT,
              fill: "forwards",
            });
            anim.onfinish = () => {
              if (holdReturnTokensRef.current[newHoldIdx] !== token || !isMountedRef.current) return;
              el.style.transform = playingBehindTransform;
              clearElementAnims(el);
            };
          }
        }
      }
      return;
    }

    // If a foreground drag release is returning the disc to the sleeve, it owns that disc's animation
    if (
      dragReturnIdxRef.current === prevIdx &&
      (nextIdx === -1 || (oldHoldIdx !== null && oldHoldIdx !== prevIdx && nextIdx === oldHoldIdx))
    ) {
      dragReturnIdxRef.current = -1;
      cancelAllReorients();
      if (nextIdx === oldHoldIdx && oldHoldIdx !== null) {
        const promotedEl = discRefs.current[nextIdx];
        if (promotedEl) {
          const promoSeq = focusSeqRef.current;
          promotedEl.style.transition = "";
          promotedEl.style.opacity = "";
          promotedEl.classList.add("is-fanned", "is-front", "is-focused");
          promotedEl.classList.remove("is-playing-behind");
          promotedEl.style.zIndex = isLandingRef.current ? "26" : "30";
          if (prefersReducedMotion() || !canAnimate(promotedEl)) {
            clearElementAnims(promotedEl);
            promotedEl.style.transform = frontTransform;
            promotedEl.style.zIndex = "30";
          } else {
            const fromTf = liveTransform(promotedEl, playingBehindTransform);
            clearElementAnims(promotedEl);
            promotedEl.style.transform = fromTf;
            const promoAnim = promotedEl.animate(
              [{ transform: fromTf }, { transform: frontTransform }],
              { duration: 360, delay: 90, easing: EASE_CLICK_PULL_BEAT2, fill: "both" },
            );
            promoAnim.onfinish = () => {
              if (promoSeq !== focusSeqRef.current || !isMountedRef.current) return;
              promotedEl.style.transform = frontTransform;
              if (!isLandingRef.current) {
                promotedEl.style.zIndex = "30";
              }
              clearElementAnims(promotedEl);
            };
          }
        }
      } else if (oldHoldIdx !== null && oldHoldIdx !== prevIdx) {
        animateHoldReturn(oldHoldIdx);
      }
      return;
    }

    // Cancel any in-flight sleeve reorientation when activeDiscIdx changes
    const wasReorienting = { ...reorientActiveRef.current };
    cancelAllReorients();
    for (let i = 0; i < pressing.discs.length; i++) {
      if (!wasReorienting[i]) continue;
      if (
        i !== nextIdx &&
        i !== newHoldIdx &&
        i !== oldHoldIdx &&
        (displayedFacesRef.current[i] ?? "front") === "back" &&
        playingDiscIdxRef.current !== i
      ) {
        clearFlipForDisc(i);
        lastScheduledFaceRef.current[i] = "front";
        displayedFacesRef.current = { ...displayedFacesRef.current, [i]: "front" };
        setDisplayedFaces((prev) =>
          prev[i] === "front" ? prev : { ...prev, [i]: "front" },
        );
      } else if (
        i === nextIdx &&
        activeDiscFaceRef.current === "front" &&
        (displayedFacesRef.current[i] ?? "front") === "back"
      ) {
        clearFlipForDisc(i);
        lastScheduledFaceRef.current[i] = "front";
        startTwoPhaseFlip(i, "front", flipTokensRef.current[i]);
      }
    }

    // If a drag portal just released and is flying disc `nextIdx` to front, only rest/hold the other discs
    const isDragLanding = dragLandingIdxRef.current === nextIdx && nextIdx !== -1;
    if (isDragLanding) {
      dragLandingIdxRef.current = -1;
    } else if (dragStateRef.current || isLandingRef.current) {
      abortActiveDrag(true);
    }

    const seq = ++focusSeqRef.current;
    for (let i = 0; i < pressing.discs.length; i++) {
      holdReturnTokensRef.current[i] = (holdReturnTokensRef.current[i] ?? 0) + 1;
    }
    const els = discRefs.current.slice(0, pressing.discs.length);
    const coverEl = heroCoverRef.current;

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

    if (isDragLanding) {
      els.forEach((el, k) => {
        if (!el || k === nextIdx) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        if (k === newHoldIdx) {
          el.classList.remove("is-front", "is-focused", "is-dragging");
          el.classList.add("is-playing-behind");
          el.style.zIndex = "24";
          animateOne(
            el,
            liveTransform(el, k === prevIdx ? frontTransform : playingBehindTransform),
            playingBehindTransform,
            280,
            EASE_RETURN_COVER,
          );
          return;
        }
        el.classList.remove("is-front", "is-focused", "is-playing-behind", "is-dragging");
        el.style.zIndex = String(14 - k);
        if (k === prevIdx || k === oldHoldIdx || k < nextIdx) {
          animateOne(
            el,
            liveTransform(
              el,
              k === prevIdx
                ? frontTransform
                : k === oldHoldIdx
                  ? playingBehindTransform
                  : restTransform(k),
            ),
            restTransform(k),
            380,
            EASE_CLICK_PULL_BEAT2,
          );
        }
      });
      return;
    }

    if (prefersReducedMotion()) {
      if (coverEl) {
        clearElementAnims(coverEl);
        coverEl.style.transform = "";
      }
      els.forEach((el, i) => {
        if (!el) return;
        clearElementAnims(el);
        const isTarget = i === nextIdx;
        const isBehind = !isTarget && nextIdx !== -1 && i === newHoldIdx;
        el.style.transition = "";
        el.style.zIndex = isTarget ? "30" : isBehind ? "24" : String(14 - i);
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.toggle("is-front", isTarget);
        el.classList.toggle("is-focused", isTarget);
        el.classList.toggle("is-playing-behind", isBehind);
        el.style.transform = isTarget
          ? frontTransform
          : isBehind
            ? playingBehindTransform
            : restTransform(i);
      });
      return;
    }

    const coverLive = coverEl ? liveTransform(coverEl, "translateX(0px)") : "translateX(0px)";

    if (prevIdx === -1 && nextIdx !== -1) {
      els.forEach((el, i) => {
        if (!el) return;
        const isBehind = i === newHoldIdx && i !== nextIdx;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.remove("is-front");
        el.classList.toggle("is-focused", i === nextIdx);
        el.classList.toggle("is-playing-behind", isBehind);
        el.style.zIndex = isBehind ? "24" : String(14 - i);
      });
      animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 290, EASE_CLICK_PULL_BEAT1);
      els.forEach((el, j) => {
        if (!el || j === nextIdx) return;
        if (j === newHoldIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), playingBehindTransform, 280, EASE_OUT);
        } else if (j < nextIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), tuckTransform(j), 280, EASE_CLICK_PULL_BEAT1);
        } else if (j > nextIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), restTransform(j), 280, EASE_OUT);
        }
      });
      const targetEl = els[nextIdx];
      if (targetEl) {
        const apexTf = apexTransform(nextIdx, -1);
        animateOne(targetEl, liveTransform(targetEl, restTransform(nextIdx)), apexTf, 290, EASE_CLICK_PULL_BEAT1, 0, () => {
          targetEl.style.zIndex = "30";
          targetEl.classList.add("is-front");
          targetEl.classList.remove("is-playing-behind");
          animateOne(targetEl, apexTf, frontTransform, 390, EASE_CLICK_PULL_BEAT2);
          animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 390, EASE_CLICK_PULL_BEAT2);
          els.forEach((el, i) => {
            if (!el || i === newHoldIdx) return;
            if (i < nextIdx) animateOne(el, tuckTransform(i), restTransform(i), 390, EASE_CLICK_PULL_BEAT2);
          });
        });
      }
    } else if (nextIdx === -1 && prevIdx !== -1) {
      els.forEach((el) => {
        if (!el) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.remove("is-focused");
      });
      animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 270, EASE_RETURN_COVER);
      els.forEach((el, j) => {
        if (!el || j === prevIdx) return;
        if (j === oldHoldIdx) {
          animateHoldReturn(j);
        } else if (j < prevIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), tuckTransform(j), 260, EASE_RETURN_COVER);
        } else if (j > prevIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), restTransform(j), 260, EASE_OUT);
        }
      });
      const prevEl = els[prevIdx];
      if (prevEl) {
        prevEl.style.zIndex = "30";
        prevEl.classList.add("is-front");
        prevEl.classList.remove("is-playing-behind");
        const apexTf = apexTransform(prevIdx, -1);
        animateOne(prevEl, liveTransform(prevEl, frontTransform), apexTf, 270, EASE_RETURN_BEAT1, 0, () => {
          prevEl.style.zIndex = String(14 - prevIdx);
          prevEl.classList.remove("is-front");
          animateOne(prevEl, apexTf, restTransform(prevIdx), 380, EASE_RETURN_BEAT2);
          animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 380, EASE_RETURN_BEAT2);
          els.forEach((el, j) => {
            if (el && j < prevIdx && j !== oldHoldIdx) {
              animateOne(el, tuckTransform(j), restTransform(j), 380, EASE_RETURN_BEAT2);
            }
          });
        });
      }
    } else if (prevIdx !== -1 && nextIdx !== -1) {
      els.forEach((el, i) => {
        if (!el) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.toggle("is-focused", i === nextIdx);
      });

      const prevEl = els[prevIdx];
      const nextEl = els[nextIdx];
      if (prevEl) {
        if (prevIdx === newHoldIdx) {
          prevEl.style.zIndex = "24";
          prevEl.classList.remove("is-front", "is-focused");
          prevEl.classList.add("is-playing-behind");
          animateOne(
            prevEl,
            liveTransform(prevEl, frontTransform),
            playingBehindTransform,
            320,
            EASE_RETURN_COVER,
          );
        } else {
          prevEl.classList.remove("is-playing-behind");
          const prevReturnApex = apexTransform(prevIdx, +1);
          const prevMidTarget = prevIdx < nextIdx ? tuckTransform(prevIdx) : restTransform(prevIdx);
          const isPromotingOldHold = nextIdx === oldHoldIdx;
          animateOne(prevEl, liveTransform(prevEl, frontTransform), prevReturnApex, 230, EASE_RETURN_BEAT1, 0, () => {
            prevEl.style.zIndex = String(14 - prevIdx);
            prevEl.classList.remove("is-front");
            if (isPromotingOldHold && nextEl) {
              nextEl.style.zIndex = "30";
            }
            animateOne(prevEl, prevReturnApex, prevMidTarget, 260, EASE_RETURN_BEAT2);
          });
        }
      }

      els.forEach((el, j) => {
        if (!el || j === prevIdx || j === nextIdx) return;
        if (j === newHoldIdx) {
          el.style.zIndex = "24";
          el.classList.remove("is-front", "is-focused");
          el.classList.add("is-playing-behind");
          return;
        }
        if (j === oldHoldIdx) {
          animateHoldReturn(j);
          return;
        }
        if (j < nextIdx) {
          animateOne(el, liveTransform(el, restTransform(j)), tuckTransform(j), 270, EASE_RETURN_COVER);
        } else {
          animateOne(el, liveTransform(el, restTransform(j)), restTransform(j), 270, EASE_OUT);
        }
      });

      if (nextEl) {
        if (nextIdx === oldHoldIdx) {
          // Gliding directly right from LEFT middle ground into foreground behind departing prevEl
          nextEl.style.zIndex = prevEl ? "26" : "30";
          nextEl.classList.remove("is-playing-behind");
          nextEl.classList.add("is-front", "is-focused");
          animateOne(
            nextEl,
            liveTransform(nextEl, playingBehindTransform),
            frontTransform,
            360,
            EASE_CLICK_PULL_BEAT2,
            prevEl ? 110 : 0,
            () => {
              nextEl.style.zIndex = "30";
            },
          );
          animateOne(coverEl, coverLive, "translateX(0px)", 320, EASE_OUT);
        } else {
          animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 280, EASE_RETURN_COVER);
          nextEl.style.zIndex = String(14 - nextIdx);
          nextEl.classList.remove("is-front", "is-playing-behind");
          const nextApex = apexTransform(nextIdx, -1);
          animateOne(nextEl, liveTransform(nextEl, restTransform(nextIdx)), nextApex, 280, EASE_CLICK_PULL_BEAT1, 90, () => {
            nextEl.style.zIndex = "30";
            nextEl.classList.add("is-front");
            animateOne(nextEl, nextApex, frontTransform, 390, EASE_CLICK_PULL_BEAT2);
            animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 390, EASE_CLICK_PULL_BEAT2);
            els.forEach((el, i) => {
              if (!el || i === newHoldIdx) return;
              if (i < nextIdx) {
                animateOne(el, liveTransform(el, tuckTransform(i)), restTransform(i), 390, EASE_CLICK_PULL_BEAT2);
              }
            });
          });
        }
      }
    }
  }, [
    activeDiscIdx,
    holdOutDiscIdx,
    isClosing,
    holdForFlight,
    pressing.discs.length,
    phys.nudge,
    heroCoverRef,
    frontTransform,
    playingBehindTransform,
    restTransform,
    tuckTransform,
    apexTransform,
    abortActiveDrag,
    cancelAllReorients,
    clearFlipForDisc,
    startTwoPhaseFlip,
  ]);

  const animateCoverToZero = useCallback(
    (dur: number, easing: string = EASE_OUT) => {
      const coverEl = heroCoverRef.current;
      if (!coverEl) return;
      const from = liveTransform(coverEl, "translateX(0px)");
      clearElementAnims(coverEl);
      if (from === "translateX(0px)" || from === "none" || !canAnimate(coverEl)) {
        coverEl.style.transform = "";
        return;
      }
      const seq = focusSeqRef.current;
      coverEl.style.transform = from;
      const anim = coverEl.animate(
        [{ transform: from }, { transform: "translateX(0px)" }],
        { duration: dur, easing, fill: "forwards" },
      );
      anim.onfinish = () => {
        if (seq !== focusSeqRef.current) return;
        coverEl.style.transform = "";
        clearElementAnims(coverEl);
      };
    },
    [heroCoverRef],
  );

  const enterPortalPhase = useCallback(
    (drag: ActiveDragState, clientX: number, clientY: number, dx: number) => {
      const el = drag.el;
      const curRect = el.getBoundingClientRect();
      const liveScale = measureLiveScale(stageRef.current, drag.liveScale);
      const curPhys = physRef.current;
      const baseW = el.offsetWidth > 0 ? el.offsetWidth : drag.baseW;
      const baseH = el.offsetHeight > 0 ? el.offsetHeight : drag.baseH;
      const portalSize = baseW * liveScale;
      const rectCenterX = curRect.left + curRect.width / 2;
      const rectCenterY = curRect.top + curRect.height / 2;
      const startCenterX = drag.wasFront
        ? rectCenterX + (clientX - drag.startClientX)
        : rectCenterX;
      const startCenterY = drag.wasFront
        ? rectCenterY + (clientY - drag.startClientY)
        : rectCenterY;

      drag.liveScale = liveScale;
      drag.baseW = baseW;
      drag.baseH = baseH;
      drag.portalSize = portalSize;
      drag.grabOffsetX = startCenterX - clientX;
      drag.grabOffsetY = startCenterY - clientY;
      drag.lastCenterX = startCenterX;
      drag.lastCenterY = startCenterY;
      drag.phase = "portal";

      const rotorTime = readRotorTime(el);
      const playbackRate =
        isPlayingPreviewRef.current && playingDiscIdxRef.current === drag.idx ? 9.5 : 1;
      const tilt = clamp(dx * 0.035, -10, 10);
      drag.lastTiltDeg = tilt;
      const initialTransform = formatPortalTransform(
        startCenterX,
        startCenterY,
        portalSize,
        curPhys.frontScale,
        tilt,
      );
      const initialFilter = formatDropShadow(0, 28, 44, 0.78, liveScale);
      latestPortalTransformRef.current = initialTransform;
      latestPortalFilterRef.current = initialFilter;

      const discSpec = discSpecsRef.current[drag.idx];
      if (!discSpec) return;
      const isBackFace = (displayedFacesRef.current[drag.idx] ?? "front") === "back";
      const faces = getDiscSideLabels(discSidesRef.current, drag.idx);
      const sideLabel = isBackFace ? faces.back : faces.front;

      flushSync(() => {
        setDragPortal({
          idx: drag.idx,
          disc: discSpec,
          size: portalSize,
          initialTransform,
          initialFilter,
          rotorTime,
          playbackRate,
          sideLabel,
          isBackFace,
        });
      });
    },
    [],
  );

  const handleDiscPointerDown = useCallback(
    (i: number, e: ReactPointerEvent<SVGCircleElement>) => {
      if (
        isClosingRef.current ||
        holdForFlightRef.current ||
        isRetractingRef.current ||
        prefersReducedMotion() ||
        e.button !== 0
      ) {
        return;
      }

      if (e.pointerType === "mouse" && e.cancelable) {
        e.preventDefault();
      }
      clearJustDraggedTimer();
      justDraggedRef.current = false;

      // Cancel any unfinished prior drag or landing portal cleanly before starting a new drag
      if (dragStateRef.current || isLandingRef.current) {
        abortActiveDrag(true);
      }

      const el = discRefs.current[i];
      if (!el || el.style.visibility === "hidden") return;
      if (reorientActiveRef.current[i]) {
        reorientSeqRef.current += 1;
        clearReorientForDisc(i);
      }

      const curPhys = physRef.current;
      const curLayout = layoutRef.current;
      const wasFront = el.classList.contains("is-front") || el.style.zIndex === "30";
      const wasPlayingBehind = el.classList.contains("is-playing-behind") || el.style.zIndex === "24";
      const liveScale = measureLiveScale(stageRef.current, stageScaleRef.current);
      const rect = el.getBoundingClientRect();
      const baseW =
        el.offsetWidth > 0
          ? el.offsetWidth
          : rect.width > 0
            ? rect.width /
                (wasFront ? curPhys.frontScale : wasPlayingBehind ? curPhys.frontScale * 0.96 : 1) /
                (liveScale || 1)
            : 240;
      const baseH = el.offsetHeight > 0 ? el.offsetHeight : baseW;

      const fallbackX = wasFront
        ? curPhys.frontX
        : wasPlayingBehind
          ? Math.max(-6, curPhys.frontX - 112)
          : (curLayout.offsets[i] ?? 120);
      const fallbackY = wasFront ? -8 : wasPlayingBehind ? -10 : 0;
      const fallbackRot = wasFront || wasPlayingBehind ? 0 : (curLayout.angles[i] ?? 0);
      const startPose = readLiveTranslateRotate(el, fallbackX, fallbackY, fallbackRot);

      const coverEl = heroCoverRef.current;
      const coverStartX = coverEl ? readLiveTranslateRotate(coverEl, 0, 0, 0).x : 0;

      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const drag: ActiveDragState = {
        pointerId: e.pointerId,
        pointerType: e.pointerType || "mouse",
        idx: i,
        el,
        hitEl: e.currentTarget,
        captureEl: null,
        wasFront,
        phase: "pending",
        startClientX: e.clientX,
        startClientY: e.clientY,
        startTx: startPose.x,
        startTy: startPose.y,
        startRot: startPose.rot,
        coverStartX,
        liveScale,
        baseW,
        baseH,
        portalSize: baseW * liveScale,
        grabOffsetX: 0,
        grabOffsetY: 0,
        lastCenterX: rect.left + rect.width / 2,
        lastCenterY: rect.top + rect.height / 2,
        lastMoveTime: nowMs,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        lastVx: 0,
        lastVy: 0,
        hasVelSample: false,
        lastTiltDeg: startPose.rot,
        captured: false,
      };
      dragStateRef.current = drag;

      let touchMoveAttached = false;
      const onWindowTouchMove = (ev: TouchEvent) => {
        const cur = dragStateRef.current;
        if (!cur || cur.pointerType !== "touch") return;
        if (cur.phase !== "pending") {
          if (ev.cancelable) ev.preventDefault();
          return;
        }
        const t = ev.touches?.[0];
        if (
          t &&
          Math.hypot(t.clientX - cur.startClientX, t.clientY - cur.startClientY) > 3 &&
          ev.cancelable
        ) {
          ev.preventDefault();
        }
      };

      const ensureTouchMoveLock = () => {
        if (touchMoveAttached || drag.pointerType !== "touch") return;
        touchMoveAttached = true;
        window.addEventListener("touchmove", onWindowTouchMove, { passive: false });
      };

      const detach = () => {
        window.removeEventListener("pointermove", onWindowPointerMove);
        window.removeEventListener("pointerup", onWindowPointerUp);
        window.removeEventListener("pointercancel", onWindowPointerUp);
        if (touchMoveAttached) {
          touchMoveAttached = false;
          window.removeEventListener("touchmove", onWindowTouchMove);
        }
      };

      const computeMotionSample = (cur: ActiveDragState, clientX: number, clientY: number) => {
        const t = typeof performance !== "undefined" ? performance.now() : Date.now();
        const dt = clamp((t - cur.lastMoveTime) / 1000, 0.01, 0.08);
        const rawVx = (clientX - cur.lastClientX) / dt;
        const rawVy = (clientY - cur.lastClientY) / dt;
        const vx = cur.hasVelSample ? cur.lastVx * 0.45 + rawVx * 0.55 : rawVx * 0.5;
        const vy = cur.hasVelSample ? cur.lastVy * 0.45 + rawVy * 0.55 : rawVy * 0.5;
        const dvx = cur.hasVelSample ? vx - cur.lastVx : vx * 0.4;
        const dvy = cur.hasVelSample ? vy - cur.lastVy : vy * 0.4;
        const ax = dvx / dt;
        const ay = dvy / dt;
        cur.lastMoveTime = t;
        cur.lastClientX = clientX;
        cur.lastClientY = clientY;
        cur.lastVx = vx;
        cur.lastVy = vy;
        cur.hasVelSample = true;
        return {
          discAccelX: clamp(ax / 850, -18, 18),
          discAccelY: clamp(ay / 850, -18, 18),
          kickX: clamp(-dvx / 2200, -0.85, 0.85),
          kickY: clamp(-dvy / 2200, -0.85, 0.85),
        };
      };

      const onWindowPointerMove = (ev: PointerEvent) => {
        const cur = dragStateRef.current;
        if (!cur || ev.pointerId !== cur.pointerId) return;

        const dx = ev.clientX - cur.startClientX;
        const dy = ev.clientY - cur.startClientY;
        const pullDist = Math.hypot(dx, dy);

        if (cur.phase === "pending") {
          if (pullDist <= DRAG_THRESHOLD_PX) return;

          // Capture on always-visible .sleeve-stage so hiding .vinyl-disc during portal handoff never triggers pointercancel
          const captureTarget = stageRef.current;
          if (captureTarget && typeof captureTarget.setPointerCapture === "function") {
            try {
              captureTarget.setPointerCapture(cur.pointerId);
              cur.captureEl = captureTarget;
              cur.captured = true;
            } catch {
              // Fall back cleanly to window listeners
            }
          }
          if (ev.cancelable) ev.preventDefault();

          justDraggedRef.current = true;
          cancelAllReorients();
          focusSeqRef.current += 1;
          clearElementAnims(cur.el);
          cur.el.classList.add("is-dragging");
          document.body.classList.add("is-vinyl-dragging");

          if (cur.wasFront || pullDist >= PORTAL_THRESHOLD_PX) {
            cur.phase = "portal";
            ensureTouchMoveLock();
            const sample = computeMotionSample(cur, ev.clientX, ev.clientY);
            enterPortalPhase(cur, ev.clientX, ev.clientY, dx);
            pushLiquid(cur.idx, { ...sample, tiltDeg: cur.lastTiltDeg });
            return;
          }
          cur.phase = "pull";
          ensureTouchMoveLock();
        }

        if (ev.cancelable) ev.preventDefault();

        if (cur.phase === "pull") {
          const sample = computeMotionSample(cur, ev.clientX, ev.clientY);
          if (pullDist >= PORTAL_THRESHOLD_PX) {
            enterPortalPhase(cur, ev.clientX, ev.clientY, dx);
            pushLiquid(cur.idx, { ...sample, tiltDeg: cur.lastTiltDeg });
            return;
          }
          const scale = cur.liveScale || 1;
          cur.el.style.zIndex = String(14 - cur.idx);
          cur.el.style.transform = `translateX(${cur.startTx + dx / scale}px) translateY(${cur.startTy + dy / scale}px) rotate(${cur.startRot}deg) scale(1)`;
          pushLiquid(cur.idx, { ...sample, tiltDeg: cur.startRot });
          const cov = heroCoverRef.current;
          if (cov) {
            clearElementAnims(cov);
            const nudgeAmt = Math.min(physRef.current.nudge * 0.65, pullDist * 0.45);
            cov.style.transform = `translateX(${cur.coverStartX - nudgeAmt}px)`;
          }
          return;
        }

        if (cur.phase === "portal") {
          const sample = computeMotionSample(cur, ev.clientX, ev.clientY);
          const cx = ev.clientX + cur.grabOffsetX;
          const cy = ev.clientY + cur.grabOffsetY;
          cur.lastCenterX = cx;
          cur.lastCenterY = cy;
          const tilt = clamp(dx * 0.035, -10, 10);
          cur.lastTiltDeg = tilt;
          const tf = formatPortalTransform(
            cx,
            cy,
            cur.portalSize,
            physRef.current.frontScale,
            tilt,
          );
          latestPortalTransformRef.current = tf;
          if (portalElRef.current) {
            portalElRef.current.style.transform = tf;
          }
          pushLiquid(cur.idx, { ...sample, tiltDeg: tilt });
          if (cur.wasFront) {
            const cov = heroCoverRef.current;
            const stEl = stageRef.current;
            if (cov && stEl) {
              const stRect = stEl.getBoundingClientRect();
              const covRect = cov.getBoundingClientRect();
              const liveScaleNow = measureLiveScale(stEl, cur.liveScale);
              const baseLeft = cur.el.offsetLeft;
              const baseWNow = cur.el.offsetWidth > 0 ? cur.el.offsetWidth : cur.baseW;
              const frontCenterX =
                stRect.left + (baseLeft + baseWNow / 2 + physRef.current.frontX) * liveScaleNow;
              const coverRight = covRect.width > 0 ? covRect.right : stRect.left + stRect.width * 0.55;
              const rightReturnThreshold = Math.max(coverRight, frontCenterX) + 36 * liveScaleNow;
              clearElementAnims(cov);
              cov.style.transform =
                cx > rightReturnThreshold
                  ? `translateX(${-physRef.current.nudge * 0.6}px)`
                  : "";
            }
          }
        }
      };

      const onWindowPointerUp = (ev: PointerEvent) => {
        const cur = dragStateRef.current;
        if (!cur || ev.pointerId !== cur.pointerId) return;

        detach();
        detachWindowListenersRef.current = null;
        dragStateRef.current = null;
        document.body.classList.remove("is-vinyl-dragging");

        if (cur.captured && cur.captureEl && typeof cur.captureEl.releasePointerCapture === "function") {
          try {
            cur.captureEl.releasePointerCapture(cur.pointerId);
          } catch {
            // Ignore already released capture
          }
        }

        if (cur.phase === "pending") {
          return;
        }

        scheduleClearJustDragged();
        cur.el.classList.remove("is-dragging");

        // Inertial deceleration kick on release so liquid continues sloshing naturally
        const releaseKickX = clamp(cur.lastVx / 550, -2.5, 2.5);
        const releaseKickY = clamp(cur.lastVy / 550, -2.5, 2.5);
        const releaseAccelX = clamp(-cur.lastVx / 160, -16, 16);
        const releaseAccelY = clamp(-cur.lastVy / 160, -16, 16);

        if (cur.phase === "pull") {
          pushLiquid(cur.idx, {
            discAccelX: releaseAccelX,
            discAccelY: releaseAccelY,
            tiltDeg: 0,
            kickX: releaseKickX,
            kickY: releaseKickY,
          });
          const targetRest = restTransformRef.current(cur.idx);
          const fromTf = liveTransform(cur.el, cur.el.style.transform || targetRest);
          const seq = focusSeqRef.current;
          cur.el.style.zIndex = String(14 - cur.idx);
          clearElementAnims(cur.el);
          cur.el.style.transform = fromTf;
          if (canAnimate(cur.el)) {
            const anim = cur.el.animate(
              [{ transform: fromTf }, { transform: targetRest }],
              { duration: 310, easing: EASE_RETURN_BEAT2, fill: "forwards" },
            );
            anim.onfinish = () => {
              if (seq !== focusSeqRef.current) return;
              cur.el.style.transform = targetRest;
              clearElementAnims(cur.el);
              pushLiquid(cur.idx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
            };
          } else {
            cur.el.style.transform = targetRest;
            pushLiquid(cur.idx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
          }
          animateCoverToZero(310, EASE_RETURN_BEAT2);
          return;
        }

        pushLiquid(cur.idx, {
          discAccelX: releaseAccelX,
          discAccelY: releaseAccelY,
          tiltDeg: 0,
          kickX: releaseKickX,
          kickY: releaseKickY,
        });

        // Phase B release: if dragging a foreground disc to the right side, tuck back into sleeve; otherwise land in front
        const targetIdx = cur.idx;
        const targetEl = cur.el;
        const stageEl = stageRef.current;
        const stageRect = stageEl ? stageEl.getBoundingClientRect() : { left: 0, top: 0, width: 0 };
        const coverRect = heroCoverRef.current?.getBoundingClientRect() ?? null;
        const liveScaleNow = measureLiveScale(stageEl, cur.liveScale);
        const curPhysNow = physRef.current;
        const baseLeft = targetEl.offsetLeft;
        const baseTop = targetEl.offsetTop;
        const baseWNow = targetEl.offsetWidth > 0 ? targetEl.offsetWidth : cur.baseW;
        const baseHNow = targetEl.offsetHeight > 0 ? targetEl.offsetHeight : cur.baseH;
        const portalSize = cur.portalSize;

        const frontCenterX =
          stageRect.left + (baseLeft + baseWNow / 2 + curPhysNow.frontX) * liveScaleNow;
        const frontCenterY =
          stageRect.top + (baseTop + baseHNow / 2 - 8) * liveScaleNow;
        const coverRight =
          coverRect && coverRect.width > 0
            ? coverRect.right
            : stageRect.left + stageRect.width * 0.55;
        const rightReturnThreshold = Math.max(coverRight, frontCenterX) + 36 * liveScaleNow;
        const shouldReturnToSleeve = cur.wasFront && cur.lastCenterX > rightReturnThreshold;

        const liftedFilter =
          latestPortalFilterRef.current || formatDropShadow(0, 28, 44, 0.78, liveScaleNow);
        const releaseTransform =
          latestPortalTransformRef.current ||
          formatPortalTransform(
            frontCenterX,
            frontCenterY,
            portalSize,
            curPhysNow.frontScale,
            0,
          );

        const landSeq = ++landingSeqRef.current;
        isLandingRef.current = true;
        landingDiscIdxRef.current = targetIdx;
        landingWasFrontRef.current = cur.wasFront;
        landingReturningToSleeveRef.current = shouldReturnToSleeve;

        if (shouldReturnToSleeve) {
          const [ax, ay] = layoutRef.current.apex[targetIdx] ?? [220, -24];
          const apexCenterX = stageRect.left + (baseLeft + baseWNow / 2 + ax) * liveScaleNow;
          const apexCenterY =
            stageRect.top + (baseTop + baseHNow / 2 - Math.abs(ay)) * liveScaleNow;
          const apexPortalTf = formatPortalTransform(apexCenterX, apexCenterY, portalSize, 1, 10);
          const apexStageTf = apexTransform(targetIdx, -1);
          const restStageTf = restTransformRef.current(targetIdx);
          const restShadowFilter = formatDropShadow(8, 6, 14, 0.58, liveScaleNow);
          const distToApex = Math.hypot(
            apexCenterX - cur.lastCenterX,
            apexCenterY - cur.lastCenterY,
          );
          const beat1Dur = Math.round(clamp(280 + distToApex * 0.16, 290, 400));

          const cov = heroCoverRef.current;
          if (cov) {
            const covFrom = liveTransform(cov, "translateX(0px)");
            clearElementAnims(cov);
            cov.style.transform = covFrom;
            if (canAnimate(cov)) {
              const covAnim = cov.animate(
                [{ transform: covFrom }, { transform: `translateX(${-curPhysNow.nudge}px)` }],
                { duration: 280, easing: EASE_RETURN_COVER, fill: "forwards" },
              );
              covAnim.onfinish = () => {
                if (landSeq !== landingSeqRef.current) return;
                cov.style.transform = `translateX(${-curPhysNow.nudge}px)`;
                clearElementAnims(cov);
              };
            } else {
              cov.style.transform = `translateX(${-curPhysNow.nudge}px)`;
            }
          }

          const promotedIdx =
            holdOutDiscIdxRef.current !== null && holdOutDiscIdxRef.current !== targetIdx
              ? holdOutDiscIdxRef.current
              : null;
          const allDiscs = discRefs.current.slice(0, discSpecsRef.current.length);
          allDiscs.forEach((other, j) => {
            if (!other || j >= targetIdx || j === promotedIdx) return;
            const from = liveTransform(other, restTransformRef.current(j));
            const to = tuckTransform(j);
            clearElementAnims(other);
            other.style.transform = from;
            if (canAnimate(other)) {
              const a = other.animate([{ transform: from }, { transform: to }], {
                duration: 280,
                easing: EASE_RETURN_COVER,
                fill: "forwards",
              });
              a.onfinish = () => {
                if (landSeq !== landingSeqRef.current) return;
                other.style.transform = to;
                clearElementAnims(other);
              };
            } else {
              other.style.transform = to;
            }
          });

          // Pre-warm hidden target disc at apex slot behind blocking discs before Beat 1 ends
          clearElementAnims(targetEl);
          targetEl.style.transition = "none";
          targetEl.style.transform = apexStageTf;
          targetEl.style.zIndex = String(14 - targetIdx);
          targetEl.classList.add("is-fanned");
          targetEl.classList.remove("is-front", "is-focused", "is-dragging");
          targetEl.style.opacity = "1";

          if (activeDiscIdxRef.current !== -1) {
            dragReturnIdxRef.current = targetIdx;
            onSelectDiscRef.current(-1);
          }

          let beat1Settled = false;
          const finishReturnToSleeve = () => {
            if (beat1Settled || landSeq !== landingSeqRef.current) return;
            beat1Settled = true;
            if (portalLandingTimerRef.current !== null) {
              window.clearTimeout(portalLandingTimerRef.current);
              portalLandingTimerRef.current = null;
            }
            const portalEl = portalElRef.current;
            const liveRotorTime = readRotorTime(portalEl);
            const rateNow =
              isPlayingPreviewRef.current && playingDiscIdxRef.current === targetIdx ? 9.5 : 1;
            if (portalAnimRef.current) {
              portalAnimRef.current.onfinish = null;
            }

            // Synchronous atomic swap at apex to eliminate any shadow/opacity flash
            targetEl.style.transition = "none";
            targetEl.style.transform = apexStageTf;
            targetEl.style.zIndex = String(14 - targetIdx);
            targetEl.classList.add("is-fanned");
            targetEl.classList.remove("is-front", "is-focused", "is-playing-behind", "is-dragging");
            targetEl.style.opacity = "1";
            applyRotorTime(targetEl, liveRotorTime, rateNow);
            targetEl.style.visibility = "";
            if (portalEl) {
              portalEl.style.visibility = "hidden";
            }
            if (portalAnimRef.current) {
              portalAnimRef.current.cancel();
              portalAnimRef.current = null;
            }
            if (prevDiscIdxRef.current === targetIdx) {
              prevDiscIdxRef.current = activeDiscIdxRef.current;
            }
            const promotedEl =
              activeDiscIdxRef.current !== -1 && activeDiscIdxRef.current !== targetIdx
                ? discRefs.current[activeDiscIdxRef.current]
                : null;
            if (promotedEl && promotedEl.style.zIndex === "26") {
              promotedEl.style.zIndex = "30";
            }
            isLandingRef.current = false;
            landingDiscIdxRef.current = -1;
            landingReturningToSleeveRef.current = false;
            dragLandingIdxRef.current = -1;
            if (isMountedRef.current) {
              setDragPortal(null);
            }

            const activeFocusSeq = focusSeqRef.current;
            const restoreTargetStyle = () => {
              if (activeFocusSeq !== focusSeqRef.current) return;
              targetEl.style.opacity = "";
              if (typeof window.requestAnimationFrame === "function") {
                window.requestAnimationFrame(() => {
                  if (activeFocusSeq !== focusSeqRef.current) return;
                  targetEl.style.transition = "";
                });
              } else {
                targetEl.style.transition = "";
              }
            };

            // Beat 2: calm slide behind cover/front discs into resting fanned slot
            if (canAnimate(targetEl)) {
              const slideAnim = targetEl.animate(
                [{ transform: apexStageTf }, { transform: restStageTf }],
                { duration: 420, easing: EASE_RETURN_BEAT2, fill: "forwards" },
              );
              slideAnim.onfinish = () => {
                if (activeFocusSeq !== focusSeqRef.current) return;
                targetEl.style.transform = restStageTf;
                clearElementAnims(targetEl);
                restoreTargetStyle();
                pushLiquid(targetIdx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
              };
            } else {
              targetEl.style.transform = restStageTf;
              restoreTargetStyle();
              pushLiquid(targetIdx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
            }

            animateCoverToZero(420, EASE_RETURN_BEAT2);
            allDiscs.forEach((other, j) => {
              if (
                !other ||
                j >= targetIdx ||
                j === activeDiscIdxRef.current ||
                j === holdOutDiscIdxRef.current
              ) {
                return;
              }
              const from = liveTransform(other, tuckTransform(j));
              const to = restTransformRef.current(j);
              clearElementAnims(other);
              other.style.transform = from;
              if (canAnimate(other)) {
                const a = other.animate([{ transform: from }, { transform: to }], {
                  duration: 420,
                  easing: EASE_RETURN_BEAT2,
                  fill: "forwards",
                });
                a.onfinish = () => {
                  if (activeFocusSeq !== focusSeqRef.current) return;
                  other.style.transform = to;
                  clearElementAnims(other);
                };
              } else {
                other.style.transform = to;
              }
            });
          };

          const portalEl = portalElRef.current;
          if (!portalEl || !canAnimate(portalEl)) {
            finishReturnToSleeve();
            return;
          }
          portalEl.style.transform = releaseTransform;
          portalEl.style.filter = liftedFilter;
          const anim = portalEl.animate(
            [
              { transform: releaseTransform, filter: liftedFilter },
              { transform: apexPortalTf, filter: restShadowFilter },
            ],
            { duration: beat1Dur, easing: EASE_RETURN_BEAT1, fill: "forwards" },
          );
          portalAnimRef.current = anim;
          anim.onfinish = finishReturnToSleeve;
          portalLandingTimerRef.current = window.setTimeout(
            finishReturnToSleeve,
            beat1Dur + 80,
          );
          return;
        }

        const landTransform = formatPortalTransform(
          frontCenterX,
          frontCenterY,
          portalSize,
          curPhysNow.frontScale,
          0,
        );
        const landedFrontFilter = formatDropShadow(0, 24, 36, 0.74, liveScaleNow);
        const dist = Math.hypot(frontCenterX - cur.lastCenterX, frontCenterY - cur.lastCenterY);
        const dur = Math.round(clamp(360 + dist * 0.2, 380, 520));

        // Pre-warm hidden target disc with transition disabled to avoid any shadow/opacity flash on swap
        clearElementAnims(targetEl);
        targetEl.style.transition = "none";
        targetEl.style.transform = frontTransformRef.current;
        targetEl.style.zIndex = "30";
        targetEl.classList.add("is-fanned", "is-front", "is-focused");
        targetEl.classList.remove("is-dragging");
        targetEl.style.opacity = "1";

        animateCoverToZero(380, EASE_CLICK_PULL_BEAT2);

        if (activeDiscIdxRef.current !== targetIdx) {
          dragLandingIdxRef.current = targetIdx;
          onSelectDiscRef.current(targetIdx);
        }

        let settled = false;
        const finishLanding = () => {
          if (settled || landSeq !== landingSeqRef.current) return;
          settled = true;
          if (portalLandingTimerRef.current !== null) {
            window.clearTimeout(portalLandingTimerRef.current);
            portalLandingTimerRef.current = null;
          }
          const portalEl = portalElRef.current;
          const liveRotorTime = readRotorTime(portalEl);
          const rateNow =
            isPlayingPreviewRef.current && playingDiscIdxRef.current === targetIdx ? 9.5 : 1;
          if (portalAnimRef.current) {
            portalAnimRef.current.onfinish = null;
          }

          // Synchronous atomic swap BEFORE clearing portal or cancelling its animation
          targetEl.style.transition = "none";
          targetEl.style.transform = frontTransformRef.current;
          targetEl.style.zIndex = "30";
          targetEl.classList.add("is-fanned", "is-front", "is-focused");
          targetEl.classList.remove("is-playing-behind", "is-dragging");
          targetEl.style.opacity = "1";
          applyRotorTime(targetEl, liveRotorTime, rateNow);
          targetEl.style.visibility = "";
          if (portalEl) {
            portalEl.style.visibility = "hidden";
          }
          if (portalAnimRef.current) {
            portalAnimRef.current.cancel();
            portalAnimRef.current = null;
          }
          prevDiscIdxRef.current = targetIdx;

          const activeFocusSeq = focusSeqRef.current;
          if (typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(() => {
              if (activeFocusSeq !== focusSeqRef.current) return;
              targetEl.style.opacity = "";
              window.requestAnimationFrame(() => {
                if (activeFocusSeq !== focusSeqRef.current) return;
                targetEl.style.transition = "";
              });
            });
          } else {
            targetEl.style.opacity = "";
            targetEl.style.transition = "";
          }

          isLandingRef.current = false;
          landingDiscIdxRef.current = -1;
          landingReturningToSleeveRef.current = false;
          dragLandingIdxRef.current = -1;
          pushLiquid(targetIdx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
          if (isMountedRef.current) {
            setDragPortal(null);
          }
        };

        const portalEl = portalElRef.current;
        if (!portalEl || !canAnimate(portalEl)) {
          finishLanding();
          return;
        }

        portalEl.style.transform = releaseTransform;
        portalEl.style.filter = liftedFilter;
        const anim = portalEl.animate(
          [
            { transform: releaseTransform, filter: liftedFilter },
            { transform: landTransform, filter: landedFrontFilter },
          ],
          { duration: dur, easing: EASE_CLICK_PULL_BEAT2, fill: "forwards" },
        );
        portalAnimRef.current = anim;
        anim.onfinish = finishLanding;
        portalLandingTimerRef.current = window.setTimeout(finishLanding, dur + 80);
      };

      detachWindowListenersRef.current = detach;
      ensureTouchMoveLock();
      window.addEventListener("pointermove", onWindowPointerMove, { passive: false });
      window.addEventListener("pointerup", onWindowPointerUp);
      window.addEventListener("pointercancel", onWindowPointerUp);
    },
    [
      abortActiveDrag,
      animateCoverToZero,
      apexTransform,
      cancelAllReorients,
      clearJustDraggedTimer,
      clearReorientForDisc,
      enterPortalPhase,
      heroCoverRef,
      pushLiquid,
      scheduleClearJustDragged,
      tuckTransform,
    ],
  );

  const handleDiscPointerMove = useCallback(
    (i: number, e: ReactPointerEvent<SVGCircleElement>) => {
      if (dragStateRef.current || e.pointerType === "touch") return;
      if (discSpecsRef.current[i]?.finish !== "liquid") return;
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const prev = hoverLiquidRef.current;
      if (!prev || prev.idx !== i || now - prev.t > 180) {
        hoverLiquidRef.current = { idx: i, x: e.clientX, y: e.clientY, t: now };
        return;
      }
      const dt = clamp((now - prev.t) / 1000, 0.012, 0.12);
      const vx = (e.clientX - prev.x) / dt;
      const vy = (e.clientY - prev.y) / dt;
      hoverLiquidRef.current = { idx: i, x: e.clientX, y: e.clientY, t: now };
      if (Math.hypot(vx, vy) < 18) return;
      pushLiquid(i, {
        discAccelX: clamp(-vx / 360, -4.5, 4.5),
        discAccelY: clamp(-vy / 360, -4.5, 4.5),
        kickX: clamp(vx / 1800, -0.5, 0.5),
        kickY: clamp(vy / 1800, -0.5, 0.5),
      });
    },
    [pushLiquid],
  );

  const retractDiscs = useCallback((): Promise<void> => {
    isRetractingRef.current = true;
    clearAllFlips();
    prevFlipActiveIdxRef.current = -1;
    lastScheduledFaceRef.current = {};
    displayedFacesRef.current = {};
    setDisplayedFaces({});
    for (let i = 0; i < pressing.discs.length; i++) {
      holdReturnTokensRef.current[i] = (holdReturnTokensRef.current[i] ?? 0) + 1;
    }
    clearJustDraggedTimer();
    justDraggedRef.current = false;
    abortActiveDrag(true);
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
        el.classList.remove("is-front", "is-focused", "is-playing-behind", "is-fanned", "is-dragging");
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
          el.classList.remove("is-focused", "is-playing-behind", "is-fanned", "is-dragging");
          el.classList.add("is-retracting");
          clearElementAnims(el);

          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            el.style.transition = "filter 200ms ease";
            el.classList.remove("is-front", "is-playing-behind", "is-fanned");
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
              { duration: 110, easing: EASE_PULL, fill: "both" },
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
  }, [abortActiveDrag, clearAllFlips, clearJustDraggedTimer, heroCoverRef, pressing.discs.length, apexTransform]);

  useImperativeHandle(ref, () => ({ retractDiscs }), [retractDiscs]);

  const isCompact = pressing.discs.length >= 4;
  const readout =
    activeDiscIdx === -1
      ? pressing.discs.length === 1
        ? `LP 1 · ${pressing.discs[0].label} · Click or drag to inspect`
        : `${pressing.discs.length} Discs · Click or drag any disc out to inspect`
      : `LP ${activeDiscIdx + 1} · ${pressing.discs[activeDiscIdx]?.label ?? ""} · Drag right to tuck back`;

  return (
    <div
      className={
        focusedMode
          ? "flex flex-col items-center gap-0 lg:gap-5"
          : "flex flex-col items-center gap-6"
      }
    >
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
          ref={stageRef}
          className={`sleeve-stage pkg-${pressing.packaging}`}
          style={{ isolation: "isolate" }}
        >
          {Array.from({ length: pressing.discs.length }, (_, k) => {
            const i = pressing.discs.length - 1 - k;
            const disc = pressing.discs[i];
            const faces = getDiscSideLabels(discSides, i);
            const shownFace: DiscFace = displayedFaces[i] ?? "front";
            const isFlipped = shownFace === "back";
            const layer =
              i === activeDiscIdx
                ? "foreground"
                : holdOutDiscIdx !== null && activeDiscIdx !== -1 && i === holdOutDiscIdx
                  ? "playing-behind"
                  : "sleeve";
            const spinningState = isPlayingPreview && playingDiscIdx === i ? "fast" : "idle";
            const handleHitClick = () => {
              if (isClosing || isRetractingRef.current) return;
              if (justDraggedRef.current) {
                justDraggedRef.current = false;
                clearJustDraggedTimer();
                return;
              }
              onSelectDisc(activeDiscIdx === i ? -1 : i);
            };
            return (
              <div
                key={`${releaseId}-disc-${i}`}
                ref={(node) => {
                  discRefs.current[i] = node;
                }}
                data-disc-idx={i}
                data-disc-layer={layer}
                data-disc-spinning={spinningState}
                data-testid={i === 0 ? "release-hero-vinyl-peek" : undefined}
                className="vinyl-disc"
                style={{ zIndex: 14 - i }}
              >
                <div className="vinyl-disc-flip-scene">
                  <div
                    ref={(node) => {
                      flipperRefs.current[i] = node;
                    }}
                    className={`vinyl-disc-flipper ${isFlipped ? "is-flipped" : ""}`}
                    data-disc-face={shownFace}
                  >
                    <VinylDiscSvg
                      disc={disc}
                      uid={`${releaseId}-${i}`}
                      patternSeed={`${releaseId}-${i}`}
                      discIdx={i}
                      coverSrc={coverSrc}
                      sideLabel={isFlipped ? faces.back : faces.front}
                      isBackFace={isFlipped}
                      paused={dragPortal?.idx === i}
                      onHitClick={handleHitClick}
                      onHitPointerDown={(e) => handleDiscPointerDown(i, e)}
                      onHitPointerMove={(e) => handleDiscPointerMove(i, e)}
                    />
                  </div>
                </div>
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

      <div
        data-testid="stage-swatch-controls"
        data-collapsed={focusedMode ? "true" : "false"}
        className="mobile-focus-collapse w-full max-w-[492px]"
      >
        <div className="collapse-inner">
          <div className={`flex w-full flex-col items-center gap-2 ${animateMetaClass}`}>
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
                    <VinylDiscSvg disc={disc} uid={`${releaseId}-${i}`} coverSrc={coverSrc} mini />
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
      </div>

      {dragPortal &&
        createPortal(
          <div
            ref={portalElRef}
            data-testid="vinyl-drag-portal"
            data-disc-idx={dragPortal.idx}
            className="vinyl-drag-portal"
            style={{
              left: 0,
              top: 0,
              width: `${dragPortal.size}px`,
              height: `${dragPortal.size}px`,
              transform: latestPortalTransformRef.current || dragPortal.initialTransform,
              filter: latestPortalFilterRef.current || dragPortal.initialFilter,
            }}
          >
            <VinylDiscSvg
              disc={dragPortal.disc}
              uid={`${releaseId}-${dragPortal.idx}-drag`}
              patternSeed={`${releaseId}-${dragPortal.idx}`}
              coverSrc={coverSrc}
              discIdx={dragPortal.idx}
              sideLabel={dragPortal.sideLabel}
              isBackFace={dragPortal.isBackFace}
            />
          </div>,
          document.body,
        )}
    </div>
  );
});
