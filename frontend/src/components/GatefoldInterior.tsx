import { BookOpen, X, ZoomIn, ZoomOut } from "lucide-react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type GatefoldPanelCount, normalizeGatefoldPanels } from "../lib/gatefold";
import { useCloseDialogOnHostExit } from "../lib/overlayHost";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import {
  canAnimateElement,
  cancelTrackedAnimations,
  handoffFromLivePose,
  sampleLiveTransform,
  sampleRotateYDeg,
} from "../lib/waapiHandoff";
import { StageControlButton } from "./StageControls";

type GatefoldPhase =
  | "closed"
  | "flying-in"
  | "waiting-ready"
  | "opening"
  | "open"
  | "folding"
  | "flying-out";

export type GatefoldFace = "front" | "back";

interface GatefoldInteriorProps {
  title: string;
  interior: string;
  centerInterior?: string | null;
  rightInterior?: string | null;
  panelCount?: GatefoldPanelCount;
  cover: string | null;
  backCover?: string | null;
  initialFace?: GatefoldFace;
  coverRef?: RefObject<HTMLElement | null>;
}

const viewerButtonClass =
  "inline-flex shrink-0 items-center gap-2 rounded-[2px] border border-ink/20 bg-surface px-3 py-2 text-xs hover:border-accent";

const FLY_IN_MS = 340;
const FLY_IN_SAFETY_MS = 390;
const OPEN_HINGE_MS = 680;
const OPEN_HINGE_SAFETY_MS = 740;
const TRIFOLD_OUTER_OPEN_MS = 620;
const TRIFOLD_INNER_DELAY_MS = 180;
const TRIFOLD_INNER_OPEN_MS = 620;
const TRIFOLD_OPEN_SAFETY_MS = 860;
const FOLD_HINGE_MS = 280;
const FOLD_HINGE_SAFETY_MS = 330;
const TRIFOLD_FOLD_WING_MS = 240;
const TRIFOLD_FOLD_OUTER_DELAY_MS = 120;
const TRIFOLD_FOLD_SAFETY_MS = 410;
const FLY_OUT_MS = 240;
const FLY_OUT_SAFETY_MS = 290;
const FLY_OUT_INTERRUPT_MS = 220;
const FLY_OUT_INTERRUPT_SAFETY_MS = 270;

const EASE_FLIGHT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_OPEN = "cubic-bezier(0.32, 0.08, 0.24, 1)";
const EASE_FOLD = "cubic-bezier(0.4, 0, 0.2, 1)";

const SHADOW_ORIGIN = "0 14px 32px rgba(0,0,0,0.55)";
const SHADOW_LIFTED = "0 24px 60px rgba(0,0,0,0.72)";
const IDENTITY_TRANSFORM = "translate3d(0px, 0px, 0) scale(1, 1)";

function isValidRect(rect: DOMRect | null | undefined): rect is DOMRect {
  return Boolean(rect && rect.width >= 16 && rect.height >= 16);
}

function computeFlightTransform(
  originRect: DOMRect,
  spreadRect: DOMRect,
  face: GatefoldFace,
  panelCount: GatefoldPanelCount,
): string | null {
  const targetW = spreadRect.width / panelCount;
  const targetH = spreadRect.height;
  if (targetW <= 0 || targetH <= 0) return null;
  const targetLeft =
    panelCount === 3
      ? spreadRect.left + targetW
      : face === "back"
        ? spreadRect.left
        : spreadRect.left + targetW;
  const targetTop = spreadRect.top;
  const sx = originRect.width / targetW;
  const sy = originRect.height / targetH;
  const dx = originRect.left - targetLeft;
  const dy = originRect.top - targetTop;
  return `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
}

function clampHalfTurn(deg: number, sign: 1 | -1): number {
  if (sign === 1) {
    const norm = deg < -90 ? deg + 360 : deg;
    return Math.max(0, Math.min(180, norm));
  }
  const norm = deg > 90 ? deg - 360 : deg;
  return Math.max(-180, Math.min(0, norm));
}

export function GatefoldInterior({
  title,
  interior,
  centerInterior = null,
  rightInterior = null,
  panelCount,
  cover,
  backCover = null,
  initialFace = "front",
  coverRef,
}: GatefoldInteriorProps) {
  const normalized = normalizeGatefoldPanels({
    image: interior,
    centerImage: centerInterior,
    rightImage: rightInterior,
    panelCount,
  });
  const effectivePanelCount = normalized.panelCount;
  const isTrifold = normalized.isTrifold;
  const isPaired = normalized.isPaired;
  const effectiveCenter = normalized.centerImage;
  const effectiveRight = normalized.rightImage;

  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const spreadRef = useRef<HTMLDivElement>(null);
  const frontRef = useRef<HTMLImageElement>(null);
  const flapBackRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLImageElement>(null);
  const centerRef = useRef<HTMLImageElement>(null);
  const rightRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const hiddenCoverElRef = useRef<HTMLElement | null>(null);
  const originRectRef = useRef<DOMRect | null>(null);
  const flightAnimRef = useRef<Animation | null>(null);
  const hingeFrontAnimRef = useRef<Animation | null>(null);
  const hingePanelAnimRef = useRef<Animation | null>(null);
  const hingeFlapAnimRef = useRef<Animation | null>(null);
  const hingeInnerPanelAnimRef = useRef<Animation | null>(null);
  const timerRef = useRef<number | null>(null);
  const runTokenRef = useRef(0);

  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<GatefoldPhase>("closed");
  const [activeFace, setActiveFace] = useState<GatefoldFace>("front");
  const [zoomed, setZoomed] = useState(false);
  const [loaded, setLoaded] = useState({ left: false, center: false, right: false });
  const [failed, setFailed] = useState(false);

  const activeFaceRef = useRef<GatefoldFace>(activeFace);
  const activeCoverFor = useCallback(
    (face: GatefoldFace) => (face === "back" ? (backCover ?? null) : cover),
    [backCover, cover],
  );
  const activeCover = activeCoverFor(activeFace);

  const ready = isTrifold
    ? isPaired
      ? loaded.left && loaded.center && loaded.right
      : loaded.center
    : loaded.right && (!effectiveRight || loaded.left);
  const status: "loading" | "ready" | "error" = failed ? "error" : ready ? "ready" : "loading";

  const phaseRef = useRef<GatefoldPhase>(phase);
  phaseRef.current = phase;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const statusRef = useRef(status);
  statusRef.current = status;

  useBodyScrollLock(open);
  useCloseDialogOnHostExit(dialog);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const restoreStageCover = useCallback(() => {
    const el = hiddenCoverElRef.current;
    if (el) {
      el.style.visibility = "";
      hiddenCoverElRef.current = null;
    }
  }, []);

  const clearFrontStyles = useCallback(() => {
    const el = frontRef.current;
    if (!el) return;
    el.style.transform = "";
    el.style.transformOrigin = "";
    el.style.boxShadow = "";
  }, []);

  const clearFlapStyles = useCallback(() => {
    const el = flapBackRef.current;
    if (!el) return;
    el.style.transform = "";
    el.style.transformOrigin = "";
    el.style.visibility = "";
  }, []);

  const clearLeftStyles = useCallback(() => {
    const el = leftRef.current;
    if (!el) return;
    el.style.transform = "";
    el.style.visibility = "";
  }, []);

  const clearCenterStyles = useCallback(() => {
    const el = centerRef.current;
    if (!el) return;
    el.style.transform = "";
    el.style.visibility = "";
  }, []);

  const clearRightStyles = useCallback(() => {
    const el = rightRef.current;
    if (!el) return;
    el.style.transform = "";
    el.style.visibility = "";
  }, []);

  const clearAllPanelStyles = useCallback(() => {
    clearFlapStyles();
    clearLeftStyles();
    clearCenterStyles();
    clearRightStyles();
  }, [clearCenterStyles, clearFlapStyles, clearLeftStyles, clearRightStyles]);

  const hideAllInteriorPanels = useCallback(() => {
    if (leftRef.current) leftRef.current.style.visibility = "hidden";
    if (centerRef.current) centerRef.current.style.visibility = "hidden";
    if (rightRef.current) rightRef.current.style.visibility = "hidden";
    if (flapBackRef.current) flapBackRef.current.style.visibility = "hidden";
  }, []);

  const clearAllAnims = useCallback(() => {
    cancelTrackedAnimations(frontRef.current, {
      trackedOnly: [flightAnimRef.current, hingeFrontAnimRef.current],
    });
    cancelTrackedAnimations(flapBackRef.current, {
      trackedOnly: [hingeFlapAnimRef.current],
    });
    cancelTrackedAnimations(leftRef.current, {
      trackedOnly: [hingePanelAnimRef.current, hingeInnerPanelAnimRef.current],
    });
    cancelTrackedAnimations(rightRef.current, {
      trackedOnly: [hingePanelAnimRef.current, hingeInnerPanelAnimRef.current],
    });
    flightAnimRef.current = null;
    hingeFrontAnimRef.current = null;
    hingePanelAnimRef.current = null;
    hingeFlapAnimRef.current = null;
    hingeInnerPanelAnimRef.current = null;
  }, []);

  const commitPhase = useCallback((next: GatefoldPhase) => {
    phaseRef.current = next;
    if (dialog.current) dialog.current.dataset.phase = next;
    if (spreadRef.current) spreadRef.current.dataset.phase = next;
    setPhase(next);
  }, []);

  const primePreOpenPose = useCallback(() => {
    if (isTrifold) {
      if (leftRef.current) leftRef.current.style.transform = "rotateY(180deg)";
      if (rightRef.current) rightRef.current.style.transform = "rotateY(-180deg)";
      if (flapBackRef.current) flapBackRef.current.style.transform = "rotateY(0deg)";
      return;
    }
    if (activeFaceRef.current === "back") {
      if (rightRef.current) rightRef.current.style.transform = "rotateY(-180deg)";
    } else if (leftRef.current) {
      leftRef.current.style.transform = "rotateY(180deg)";
    }
  }, [isTrifold]);

  const closeImmediately = useCallback(() => {
    runTokenRef.current += 1;
    clearTimer();
    restoreStageCover();
    if (dialog.current) dialog.current.dataset.phase = "closed";
    if (spreadRef.current) spreadRef.current.dataset.phase = "closed";
    phaseRef.current = "closed";
    dialog.current?.close();
    clearAllAnims();
    clearFrontStyles();
    clearAllPanelStyles();
  }, [clearAllAnims, clearAllPanelStyles, clearFrontStyles, clearTimer, restoreStageCover]);

  const finishCloseAfterFlight = useCallback(() => {
    runTokenRef.current += 1;
    clearTimer();
    restoreStageCover();
    if (dialog.current) dialog.current.dataset.phase = "closed";
    if (spreadRef.current) spreadRef.current.dataset.phase = "closed";
    phaseRef.current = "closed";
    dialog.current?.close();
    clearAllAnims();
    clearFrontStyles();
    clearAllPanelStyles();
  }, [clearAllAnims, clearAllPanelStyles, clearFrontStyles, clearTimer, restoreStageCover]);

  const startFlyOutFromRest = useCallback(() => {
    const frontEl = frontRef.current;
    const spreadEl = spreadRef.current;
    const freshOrigin = coverRef?.current?.getBoundingClientRect() ?? null;
    if (
      !frontEl ||
      !spreadEl ||
      !canAnimateElement(frontEl) ||
      !isValidRect(freshOrigin)
    ) {
      closeImmediately();
      return;
    }

    const face = activeFaceRef.current;
    const spreadRect = spreadEl.getBoundingClientRect();
    const targetTf = computeFlightTransform(freshOrigin, spreadRect, face, effectivePanelCount);
    if (!targetTf) {
      closeImmediately();
      return;
    }

    // Hide all interior layers and switch data-phase synchronously BEFORE
    // cancelling the fold animation so no swinging panel can flash flat.
    hideAllInteriorPanels();
    commitPhase("flying-out");

    cancelTrackedAnimations(frontEl, {
      trackedOnly: [hingeFrontAnimRef.current, flightAnimRef.current],
    });
    cancelTrackedAnimations(flapBackRef.current, {
      trackedOnly: [hingeFlapAnimRef.current],
    });
    cancelTrackedAnimations(leftRef.current, {
      trackedOnly: [hingePanelAnimRef.current, hingeInnerPanelAnimRef.current],
    });
    cancelTrackedAnimations(rightRef.current, {
      trackedOnly: [hingePanelAnimRef.current, hingeInnerPanelAnimRef.current],
    });
    hingeFrontAnimRef.current = null;
    hingePanelAnimRef.current = null;
    hingeFlapAnimRef.current = null;
    hingeInnerPanelAnimRef.current = null;
    if (leftRef.current) leftRef.current.style.transform = "";
    if (centerRef.current) centerRef.current.style.transform = "";
    if (rightRef.current) rightRef.current.style.transform = "";
    if (flapBackRef.current) {
      flapBackRef.current.style.transform = "";
      flapBackRef.current.style.transformOrigin = "";
    }

    frontEl.style.transformOrigin = "top left";
    frontEl.style.transform = IDENTITY_TRANSFORM;

    const token = ++runTokenRef.current;
    const done = () => {
      if (runTokenRef.current !== token) return;
      finishCloseAfterFlight();
    };

    const anim = frontEl.animate(
      [
        { transform: IDENTITY_TRANSFORM, boxShadow: SHADOW_LIFTED },
        { transform: targetTf, boxShadow: SHADOW_ORIGIN },
      ],
      { duration: FLY_OUT_MS, easing: EASE_FLIGHT, fill: "forwards" },
    );
    flightAnimRef.current = anim;
    anim.onfinish = done;
    clearTimer();
    timerRef.current = window.setTimeout(done, FLY_OUT_SAFETY_MS);
  }, [
    clearTimer,
    closeImmediately,
    commitPhase,
    coverRef,
    effectivePanelCount,
    finishCloseAfterFlight,
    hideAllInteriorPanels,
  ]);

  const requestClose = useCallback(() => {
    const curPhase = phaseRef.current;
    if (!open || curPhase === "folding" || curPhase === "flying-out") return;

    const face = activeFaceRef.current;
    const currentCover = activeCoverFor(face);
    const frontEl = frontRef.current;
    const spreadEl = spreadRef.current;
    if (
      prefersReducedMotion() ||
      !currentCover ||
      zoomed ||
      statusRef.current === "error" ||
      !frontEl ||
      !spreadEl ||
      !canAnimateElement(frontEl)
    ) {
      closeImmediately();
      return;
    }

    const freshOrigin = coverRef?.current?.getBoundingClientRect() ?? null;
    if (!isValidRect(freshOrigin)) {
      closeImmediately();
      return;
    }

    if (curPhase === "flying-in" || curPhase === "waiting-ready") {
      const spreadRect = spreadEl.getBoundingClientRect();
      const targetTf = computeFlightTransform(freshOrigin, spreadRect, face, effectivePanelCount);
      if (!targetTf) {
        closeImmediately();
        return;
      }

      const liveTf = sampleLiveTransform(frontEl, IDENTITY_TRANSFORM);
      const liveShadow =
        typeof window !== "undefined" && typeof window.getComputedStyle === "function"
          ? window.getComputedStyle(frontEl).boxShadow || SHADOW_LIFTED
          : SHADOW_LIFTED;
      const prevFlight = flightAnimRef.current;
      clearTimer();
      hideAllInteriorPanels();
      frontEl.style.transformOrigin = "top left";
      commitPhase("flying-out");

      const token = ++runTokenRef.current;
      const done = () => {
        if (runTokenRef.current !== token) return;
        finishCloseAfterFlight();
      };

      const anim = handoffFromLivePose(
        frontEl,
        [
          { transform: liveTf, boxShadow: liveShadow },
          { transform: targetTf, boxShadow: SHADOW_ORIGIN },
        ],
        { duration: FLY_OUT_INTERRUPT_MS, easing: EASE_FLIGHT, fill: "forwards" },
        {
          prevAnim: prevFlight,
          trackedOnly: true,
          fallbackTransform: IDENTITY_TRANSFORM,
          onFinish: done,
        },
      );
      flightAnimRef.current = anim;
      timerRef.current = window.setTimeout(done, FLY_OUT_INTERRUPT_SAFETY_MS);
      return;
    }

    // Close from "open" or mid-"opening": Beat 1 folds shut, Beat 2 flies back.
    const isBack = face === "back";
    const outerPanelEl = isBack ? rightRef.current : leftRef.current;
    const coverHingeOrigin = isBack ? "right center" : "left center";
    const coverOpenDeg = isBack ? 180 : -180;
    const outerPanelFoldedDeg = isBack ? -180 : 180;
    const wasOpen = curPhase === "open";
    const startCoverDeg = wasOpen
      ? coverOpenDeg
      : clampHalfTurn(sampleRotateYDeg(frontEl, coverOpenDeg), isBack ? 1 : -1);
    const startOuterPanelDeg = wasOpen
      ? 0
      : clampHalfTurn(sampleRotateYDeg(outerPanelEl, 0), isBack ? -1 : 1);

    const prevFrontHinge = hingeFrontAnimRef.current;
    const prevPanelHinge = hingePanelAnimRef.current;
    const prevFlapHinge = hingeFlapAnimRef.current;
    const prevInnerPanelHinge = hingeInnerPanelAnimRef.current;
    clearTimer();

    if (isTrifold) {
      const flapEl = flapBackRef.current;
      const innerPanelEl = isBack ? leftRef.current : rightRef.current;
      const flapHingeOrigin = isBack ? "left center" : "right center";
      const flapOpenDeg = isBack ? -180 : 180;
      const innerPanelFoldedDeg = isBack ? 180 : -180;
      const startFlapDeg = wasOpen
        ? flapOpenDeg
        : clampHalfTurn(sampleRotateYDeg(flapEl, flapOpenDeg), isBack ? -1 : 1);
      const startInnerPanelDeg = wasOpen
        ? 0
        : clampHalfTurn(sampleRotateYDeg(innerPanelEl, 0), isBack ? 1 : -1);

      // If interrupted before the inner wing began swinging, fold the outer wing immediately.
      const innerUnopened =
        Math.abs(startFlapDeg) < 1 && Math.abs(startInnerPanelDeg - innerPanelFoldedDeg) < 1;
      const outerDelay = innerUnopened ? 0 : TRIFOLD_FOLD_OUTER_DELAY_MS;

      frontEl.style.transformOrigin = coverHingeOrigin;
      if (flapEl) flapEl.style.transformOrigin = flapHingeOrigin;
      commitPhase("folding");

      const token = ++runTokenRef.current;
      const finishFold = () => {
        if (runTokenRef.current !== token) return;
        clearTimer();
        startFlyOutFromRest();
      };

      // Inner wing folds first (0..240ms) so it tucks cleanly inside the outer cover wing.
      if (flapEl && canAnimateElement(flapEl)) {
        hingeFlapAnimRef.current = handoffFromLivePose(
          flapEl,
          [
            { transform: `rotateY(${startFlapDeg.toFixed(2)}deg)` },
            { transform: "rotateY(0deg)" },
          ],
          { duration: TRIFOLD_FOLD_WING_MS, easing: EASE_FOLD, fill: "forwards" },
          {
            prevAnim: prevFlapHinge,
            trackedOnly: true,
            fallbackTransform: `rotateY(${startFlapDeg.toFixed(2)}deg)`,
          },
        );
      }
      if (innerPanelEl && canAnimateElement(innerPanelEl)) {
        hingeInnerPanelAnimRef.current = handoffFromLivePose(
          innerPanelEl,
          [
            { transform: `rotateY(${startInnerPanelDeg.toFixed(2)}deg)` },
            { transform: `rotateY(${innerPanelFoldedDeg}deg)` },
          ],
          { duration: TRIFOLD_FOLD_WING_MS, easing: EASE_FOLD, fill: "forwards" },
          {
            prevAnim: prevInnerPanelHinge,
            trackedOnly: true,
            fallbackTransform: `rotateY(${startInnerPanelDeg.toFixed(2)}deg)`,
          },
        );
      }

      // Outer wing folds second (120..360ms when inner wing was open) over the tucked inner wing.
      hingeFrontAnimRef.current = handoffFromLivePose(
        frontEl,
        [
          { transform: `rotateY(${startCoverDeg.toFixed(2)}deg)` },
          { transform: "rotateY(0deg)" },
        ],
        {
          duration: TRIFOLD_FOLD_WING_MS,
          delay: outerDelay,
          easing: EASE_FOLD,
          fill: "both",
        },
        {
          prevAnim: prevFrontHinge,
          trackedOnly: true,
          fallbackTransform: `rotateY(${startCoverDeg.toFixed(2)}deg)`,
          onFinish: finishFold,
        },
      );

      if (outerPanelEl && canAnimateElement(outerPanelEl)) {
        hingePanelAnimRef.current = handoffFromLivePose(
          outerPanelEl,
          [
            { transform: `rotateY(${startOuterPanelDeg.toFixed(2)}deg)` },
            { transform: `rotateY(${outerPanelFoldedDeg}deg)` },
          ],
          {
            duration: TRIFOLD_FOLD_WING_MS,
            delay: outerDelay,
            easing: EASE_FOLD,
            fill: "both",
          },
          {
            prevAnim: prevPanelHinge,
            trackedOnly: true,
            fallbackTransform: `rotateY(${startOuterPanelDeg.toFixed(2)}deg)`,
          },
        );
      }

      timerRef.current = window.setTimeout(finishFold, TRIFOLD_FOLD_SAFETY_MS);
      return;
    }

    frontEl.style.transformOrigin = coverHingeOrigin;
    commitPhase("folding");

    const token = ++runTokenRef.current;
    const finishFold = () => {
      if (runTokenRef.current !== token) return;
      clearTimer();
      startFlyOutFromRest();
    };

    hingeFrontAnimRef.current = handoffFromLivePose(
      frontEl,
      [
        { transform: `rotateY(${startCoverDeg.toFixed(2)}deg)` },
        { transform: "rotateY(0deg)" },
      ],
      { duration: FOLD_HINGE_MS, easing: EASE_FOLD, fill: "forwards" },
      {
        prevAnim: prevFrontHinge,
        trackedOnly: true,
        fallbackTransform: `rotateY(${startCoverDeg.toFixed(2)}deg)`,
        onFinish: finishFold,
      },
    );

    if (outerPanelEl && canAnimateElement(outerPanelEl)) {
      hingePanelAnimRef.current = handoffFromLivePose(
        outerPanelEl,
        [
          { transform: `rotateY(${startOuterPanelDeg.toFixed(2)}deg)` },
          { transform: `rotateY(${outerPanelFoldedDeg}deg)` },
        ],
        { duration: FOLD_HINGE_MS, easing: EASE_FOLD, fill: "forwards" },
        {
          prevAnim: prevPanelHinge,
          trackedOnly: true,
          fallbackTransform: `rotateY(${startOuterPanelDeg.toFixed(2)}deg)`,
        },
      );
    }

    timerRef.current = window.setTimeout(finishFold, FOLD_HINGE_SAFETY_MS);
  }, [
    activeCoverFor,
    clearTimer,
    closeImmediately,
    commitPhase,
    coverRef,
    effectivePanelCount,
    finishCloseAfterFlight,
    hideAllInteriorPanels,
    isTrifold,
    open,
    startFlyOutFromRest,
    zoomed,
  ]);

  // Beat 1: Fly the active sleeve face (front or back) from the stage jacket rect to its closed panel.
  useLayoutEffect(() => {
    if (!open || phaseRef.current !== "closed") return;

    const face = activeFaceRef.current;
    const currentCover = activeCoverFor(face);
    const frontEl = frontRef.current;
    const spreadEl = spreadRef.current;
    const originRect = originRectRef.current;
    const canFloat = Boolean(
      currentCover &&
        isValidRect(originRect) &&
        !prefersReducedMotion() &&
        canAnimateElement(frontEl) &&
        spreadEl,
    );

    if (!canFloat || !frontEl || !spreadEl || !originRect) {
      commitPhase("open");
      return;
    }

    const spreadRect = spreadEl.getBoundingClientRect();
    const startTf = computeFlightTransform(originRect, spreadRect, face, effectivePanelCount);
    if (!startTf) {
      commitPhase("open");
      return;
    }

    const coverEl = coverRef?.current ?? null;
    if (coverEl) {
      coverEl.style.visibility = "hidden";
      hiddenCoverElRef.current = coverEl;
    }

    frontEl.style.transformOrigin = "top left";
    commitPhase("flying-in");

    const token = ++runTokenRef.current;
    const finishFlight = () => {
      if (runTokenRef.current !== token) return;
      clearTimer();
      const flight = flightAnimRef.current;
      flightAnimRef.current = null;
      frontEl.style.transform = IDENTITY_TRANSFORM;
      cancelTrackedAnimations(frontEl, { trackedOnly: [flight] });
      frontEl.style.transformOrigin = "";
      frontEl.style.boxShadow = "";
      frontEl.style.transform = "";

      if (statusRef.current === "error") {
        restoreStageCover();
        commitPhase("open");
      } else if (readyRef.current) {
        primePreOpenPose();
        commitPhase("opening");
      } else {
        commitPhase("waiting-ready");
      }
    };

    const anim = frontEl.animate(
      [
        { transform: startTf, boxShadow: SHADOW_ORIGIN },
        { transform: IDENTITY_TRANSFORM, boxShadow: SHADOW_LIFTED },
      ],
      { duration: FLY_IN_MS, easing: EASE_FLIGHT, fill: "forwards" },
    );
    flightAnimRef.current = anim;
    anim.onfinish = finishFlight;
    clearTimer();
    timerRef.current = window.setTimeout(finishFlight, FLY_IN_SAFETY_MS);
  }, [
    activeCoverFor,
    clearTimer,
    commitPhase,
    coverRef,
    effectivePanelCount,
    open,
    primePreOpenPose,
    restoreStageCover,
  ]);

  // Advance out of waiting-ready or recover cleanly if artwork fails mid-flight.
  useEffect(() => {
    if (!open) return;
    if ((phase === "flying-in" || phase === "waiting-ready") && status === "error") {
      runTokenRef.current += 1;
      clearTimer();
      clearAllAnims();
      clearFrontStyles();
      restoreStageCover();
      commitPhase("open");
      return;
    }
    if (phase === "waiting-ready" && status === "ready") {
      primePreOpenPose();
      commitPhase("opening");
    }
  }, [
    clearAllAnims,
    clearFrontStyles,
    clearTimer,
    commitPhase,
    open,
    phase,
    primePreOpenPose,
    restoreStageCover,
    status,
  ]);

  // Beat 2: Swing the closed sleeve open around its spine(s) once interior artwork is ready.
  useLayoutEffect(() => {
    if (!open || phase !== "opening") return;

    const isBack = activeFaceRef.current === "back";
    const frontEl = frontRef.current;
    const outerPanelEl = isBack ? rightRef.current : leftRef.current;
    const coverHingeOrigin = isBack ? "right center" : "left center";
    const coverOpenDeg = isBack ? 180 : -180;
    const outerPanelFoldedDeg = isBack ? -180 : 180;

    if (!frontEl || !canAnimateElement(frontEl) || prefersReducedMotion()) {
      clearAllPanelStyles();
      commitPhase("open");
      return;
    }

    clearAllPanelStyles();
    frontEl.style.transformOrigin = coverHingeOrigin;

    if (isTrifold) {
      const flapEl = flapBackRef.current;
      const innerPanelEl = isBack ? leftRef.current : rightRef.current;
      const flapHingeOrigin = isBack ? "left center" : "right center";
      const flapOpenDeg = isBack ? -180 : 180;
      const innerPanelFoldedDeg = isBack ? 180 : -180;

      if (flapEl) flapEl.style.transformOrigin = flapHingeOrigin;

      const token = ++runTokenRef.current;
      const finishOpen = () => {
        if (runTokenRef.current !== token) return;
        clearTimer();
        const prevFront = hingeFrontAnimRef.current;
        const prevOuter = hingePanelAnimRef.current;
        const prevFlap = hingeFlapAnimRef.current;
        const prevInner = hingeInnerPanelAnimRef.current;
        hingeFrontAnimRef.current = null;
        hingePanelAnimRef.current = null;
        hingeFlapAnimRef.current = null;
        hingeInnerPanelAnimRef.current = null;
        frontEl.style.transform = `rotateY(${coverOpenDeg}deg)`;
        if (flapEl) flapEl.style.transform = `rotateY(${flapOpenDeg}deg)`;
        if (outerPanelEl) outerPanelEl.style.transform = "rotateY(0deg)";
        if (innerPanelEl) innerPanelEl.style.transform = "rotateY(0deg)";
        cancelTrackedAnimations(frontEl, { trackedOnly: [prevFront] });
        cancelTrackedAnimations(flapEl, { trackedOnly: [prevFlap] });
        cancelTrackedAnimations(outerPanelEl, { trackedOnly: [prevOuter] });
        cancelTrackedAnimations(innerPanelEl, { trackedOnly: [prevInner] });
        commitPhase("open");
      };

      const frontAnim = frontEl.animate(
        [{ transform: "rotateY(0deg)" }, { transform: `rotateY(${coverOpenDeg}deg)` }],
        { duration: TRIFOLD_OUTER_OPEN_MS, easing: EASE_OPEN, fill: "forwards" },
      );
      hingeFrontAnimRef.current = frontAnim;

      if (outerPanelEl && canAnimateElement(outerPanelEl)) {
        hingePanelAnimRef.current = outerPanelEl.animate(
          [{ transform: `rotateY(${outerPanelFoldedDeg}deg)` }, { transform: "rotateY(0deg)" }],
          { duration: TRIFOLD_OUTER_OPEN_MS, easing: EASE_OPEN, fill: "forwards" },
        );
      }

      let lastAnim: Animation = frontAnim;
      if (flapEl && canAnimateElement(flapEl)) {
        const flapAnim = flapEl.animate(
          [{ transform: "rotateY(0deg)" }, { transform: `rotateY(${flapOpenDeg}deg)` }],
          {
            duration: TRIFOLD_INNER_OPEN_MS,
            delay: TRIFOLD_INNER_DELAY_MS,
            easing: EASE_OPEN,
            fill: "both",
          },
        );
        hingeFlapAnimRef.current = flapAnim;
        lastAnim = flapAnim;
      }

      if (innerPanelEl && canAnimateElement(innerPanelEl)) {
        const innerAnim = innerPanelEl.animate(
          [{ transform: `rotateY(${innerPanelFoldedDeg}deg)` }, { transform: "rotateY(0deg)" }],
          {
            duration: TRIFOLD_INNER_OPEN_MS,
            delay: TRIFOLD_INNER_DELAY_MS,
            easing: EASE_OPEN,
            fill: "both",
          },
        );
        hingeInnerPanelAnimRef.current = innerAnim;
        if (lastAnim === frontAnim) lastAnim = innerAnim;
      }

      lastAnim.onfinish = finishOpen;
      clearTimer();
      timerRef.current = window.setTimeout(finishOpen, TRIFOLD_OPEN_SAFETY_MS);
      return;
    }

    const token = ++runTokenRef.current;
    const finishOpen = () => {
      if (runTokenRef.current !== token) return;
      clearTimer();
      const prevFront = hingeFrontAnimRef.current;
      const prevPanel = hingePanelAnimRef.current;
      hingeFrontAnimRef.current = null;
      hingePanelAnimRef.current = null;
      frontEl.style.transform = `rotateY(${coverOpenDeg}deg)`;
      if (outerPanelEl) outerPanelEl.style.transform = "rotateY(0deg)";
      cancelTrackedAnimations(frontEl, { trackedOnly: [prevFront] });
      cancelTrackedAnimations(outerPanelEl, { trackedOnly: [prevPanel] });
      commitPhase("open");
    };

    const frontAnim = frontEl.animate(
      [{ transform: "rotateY(0deg)" }, { transform: `rotateY(${coverOpenDeg}deg)` }],
      { duration: OPEN_HINGE_MS, easing: EASE_OPEN, fill: "forwards" },
    );
    hingeFrontAnimRef.current = frontAnim;
    frontAnim.onfinish = finishOpen;

    if (outerPanelEl && canAnimateElement(outerPanelEl)) {
      hingePanelAnimRef.current = outerPanelEl.animate(
        [{ transform: `rotateY(${outerPanelFoldedDeg}deg)` }, { transform: "rotateY(0deg)" }],
        { duration: OPEN_HINGE_MS, easing: EASE_OPEN, fill: "forwards" },
      );
    }

    clearTimer();
    timerRef.current = window.setTimeout(finishOpen, OPEN_HINGE_SAFETY_MS);
  }, [clearAllPanelStyles, clearTimer, commitPhase, isTrifold, open, phase]);

  // Start on the center/fold, then let the browser handle touch and keyboard panning.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!zoomed || !el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoomed]);

  // Always restore stage cover visibility and cancel animations on unmount.
  useEffect(() => {
    return () => {
      runTokenRef.current += 1;
      clearTimer();
      clearAllAnims();
      restoreStageCover();
    };
  }, [clearAllAnims, clearTimer, restoreStageCover]);

  const handleOpen = () => {
    runTokenRef.current += 1;
    clearTimer();
    clearAllAnims();
    restoreStageCover();

    const nextFace: GatefoldFace = initialFace === "back" && backCover ? "back" : "front";
    const rect = coverRef?.current?.getBoundingClientRect() ?? null;
    originRectRef.current = isValidRect(rect) ? rect : null;
    activeFaceRef.current = nextFace;
    readyRef.current = false;
    statusRef.current = "loading";
    phaseRef.current = "closed";

    setActiveFace(nextFace);
    setLoaded({ left: false, center: false, right: false });
    setFailed(false);
    setZoomed(false);
    setPhase("closed");
    setOpen(true);
    dialog.current?.showModal();
  };

  const foldNoun = isTrifold ? "trifold" : "gatefold";
  const foldTitle = isTrifold ? "Trifold" : "Gatefold";
  const zoomFactorLabel = isTrifold ? "3×" : "2×";

  return (
    <>
      <StageControlButton
        icon={BookOpen}
        label={foldTitle}
        aria-label={`Open ${foldNoun}`}
        aria-haspopup="dialog"
        onClick={handleOpen}
      />
      <dialog
        ref={dialog}
        data-phase={phase}
        data-panels={effectivePanelCount}
        aria-label={`${title} ${foldNoun} interior`}
        className="gatefold-viewer m-auto cursor-default overflow-visible border-0 bg-transparent p-0 text-ink"
        onCancel={(event) => {
          event.preventDefault();
          requestClose();
        }}
        onClose={() => {
          runTokenRef.current += 1;
          drag.current = null;
          originRectRef.current = null;
          clearTimer();
          clearAllAnims();
          clearFrontStyles();
          clearAllPanelStyles();
          restoreStageCover();
          activeFaceRef.current = "front";
          phaseRef.current = "closed";
          setActiveFace("front");
          setOpen(false);
          setZoomed(false);
          setPhase("closed");
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          if (event.target === event.currentTarget) requestClose();
        }}
      >
        <div className="gatefold-header mb-2 flex items-center justify-between gap-3">
          <span className="min-w-0 flex-1 truncate font-serif">{title}</span>
          {status === "ready" && (
            <button
              type="button"
              aria-label={zoomed ? `Fit ${foldNoun}` : `Zoom in (${zoomFactorLabel})`}
              onClick={() => setZoomed(!zoomed)}
              className={viewerButtonClass}
            >
              {zoomed ? (
                <ZoomOut aria-hidden="true" className="h-4 w-4" />
              ) : (
                <ZoomIn aria-hidden="true" className="h-4 w-4" />
              )}
              {zoomed ? "Fit" : zoomFactorLabel}
            </button>
          )}
          <button
            type="button"
            aria-label={`Close ${foldNoun}`}
            onClick={requestClose}
            className={viewerButtonClass}
          >
            <X aria-hidden="true" className="h-4 w-4" />
            Close
          </button>
        </div>
        {open && (
          <div
            ref={viewport}
            role="region"
            aria-label={zoomed ? `Enlarged ${foldNoun}, scroll to pan` : foldTitle}
            tabIndex={zoomed ? 0 : undefined}
            data-zoomed={zoomed}
            className="gatefold-viewport"
            // Mouse users drag to pan; touch keeps native scrolling.
            onPointerDown={(event) => {
              if (!zoomed || event.pointerType !== "mouse" || event.button !== 0) return;
              const el = event.currentTarget;
              drag.current = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop };
              el.setPointerCapture?.(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start) return;
              event.currentTarget.scrollLeft = start.left - (event.clientX - start.x);
              event.currentTarget.scrollTop = start.top - (event.clientY - start.y);
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onDragStart={(event) => event.preventDefault()}
          >
            <div
              ref={spreadRef}
              className="gatefold-spread"
              data-state={status}
              data-phase={phase}
              data-face={activeFace}
              data-panels={effectivePanelCount}
              data-paired={isPaired}
            >
              {(status === "error" || (status === "loading" && phase !== "flying-in" && phase !== "flying-out")) && (
                <p
                  role="status"
                  className={
                    phase === "waiting-ready"
                      ? isTrifold
                        ? activeFace === "back"
                          ? "absolute inset-y-0 left-2/3 right-0 grid place-items-center text-sm"
                          : "absolute inset-y-0 left-0 right-2/3 grid place-items-center text-sm"
                        : activeFace === "back"
                          ? "absolute inset-y-0 left-1/2 right-0 grid place-items-center text-sm"
                          : "absolute inset-y-0 left-0 right-1/2 grid place-items-center text-sm"
                      : "absolute inset-0 grid place-items-center text-sm"
                  }
                >
                  {status === "error"
                    ? `${foldTitle} artwork is unavailable.`
                    : `Opening ${foldNoun}...`}
                </p>
              )}
              {isTrifold ? (
                <>
                  <img
                    ref={centerRef}
                    src={effectiveCenter || interior}
                    alt={isPaired ? `${title} (center panel)` : `${title} (trifold interior)`}
                    referrerPolicy="no-referrer"
                    onLoad={() => setLoaded((cur) => ({ ...cur, center: true }))}
                    onError={() => setFailed(true)}
                    className="gatefold-center"
                  />
                  {(isPaired || status === "ready") && (
                    <img
                      ref={rightRef}
                      src={effectiveRight || interior}
                      alt={isPaired ? `${title} (right panel)` : ""}
                      referrerPolicy="no-referrer"
                      onLoad={() => setLoaded((cur) => ({ ...cur, right: true }))}
                      onError={() => setFailed(true)}
                      className="gatefold-right"
                    />
                  )}
                  {(isPaired || status === "ready") && (
                    <img
                      ref={leftRef}
                      src={interior}
                      alt={isPaired ? `${title} (left panel)` : ""}
                      referrerPolicy="no-referrer"
                      onLoad={() => setLoaded((cur) => ({ ...cur, left: true }))}
                      onError={() => setFailed(true)}
                      className="gatefold-left"
                    />
                  )}
                  {open && activeCover && status !== "error" && (
                    <div
                      ref={flapBackRef}
                      aria-hidden="true"
                      className="gatefold-flap-back"
                    />
                  )}
                </>
              ) : (
                <>
                  <img
                    ref={rightRef}
                    src={effectiveRight || interior}
                    alt={effectiveRight ? `${title} (right panel)` : `${title} (gatefold interior)`}
                    referrerPolicy="no-referrer"
                    onLoad={() => setLoaded((cur) => ({ ...cur, right: true }))}
                    onError={() => setFailed(true)}
                    className="gatefold-right"
                  />
                  {(effectiveRight || status === "ready") && (
                    <img
                      ref={leftRef}
                      src={interior}
                      alt={effectiveRight ? `${title} (left panel)` : ""}
                      referrerPolicy="no-referrer"
                      onLoad={() => setLoaded((cur) => ({ ...cur, left: true }))}
                      onError={() => setFailed(true)}
                      className="gatefold-left"
                    />
                  )}
                </>
              )}
              {open && activeCover && status !== "error" && (
                <img
                  ref={frontRef}
                  src={activeCover}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="gatefold-front"
                />
              )}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
