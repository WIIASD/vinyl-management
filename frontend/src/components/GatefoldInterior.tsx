import { BookOpen, X, ZoomIn, ZoomOut } from "lucide-react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  rightInterior?: string | null;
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
const FOLD_HINGE_MS = 280;
const FOLD_HINGE_SAFETY_MS = 330;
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
): string | null {
  const targetW = spreadRect.width / 2;
  const targetH = spreadRect.height;
  if (targetW <= 0 || targetH <= 0) return null;
  const targetLeft = face === "back" ? spreadRect.left : spreadRect.left + targetW;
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
  rightInterior,
  cover,
  backCover = null,
  initialFace = "front",
  coverRef,
}: GatefoldInteriorProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const spreadRef = useRef<HTMLDivElement>(null);
  const frontRef = useRef<HTMLImageElement>(null);
  const leftRef = useRef<HTMLImageElement>(null);
  const rightRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const hiddenCoverElRef = useRef<HTMLElement | null>(null);
  const originRectRef = useRef<DOMRect | null>(null);
  const flightAnimRef = useRef<Animation | null>(null);
  const hingeFrontAnimRef = useRef<Animation | null>(null);
  const hingePanelAnimRef = useRef<Animation | null>(null);
  const timerRef = useRef<number | null>(null);
  const runTokenRef = useRef(0);

  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<GatefoldPhase>("closed");
  const [activeFace, setActiveFace] = useState<GatefoldFace>("front");
  const [zoomed, setZoomed] = useState(false);
  const [loaded, setLoaded] = useState({ left: false, right: false });
  const [failed, setFailed] = useState(false);

  const activeFaceRef = useRef<GatefoldFace>(activeFace);
  const activeCoverFor = useCallback(
    (face: GatefoldFace) => (face === "back" ? (backCover ?? null) : cover),
    [backCover, cover],
  );
  const activeCover = activeCoverFor(activeFace);

  const ready = loaded.right && (!rightInterior || loaded.left);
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

  const clearLeftStyles = useCallback(() => {
    const el = leftRef.current;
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

  const clearAllAnims = useCallback(() => {
    cancelTrackedAnimations(frontRef.current, {
      trackedOnly: [flightAnimRef.current, hingeFrontAnimRef.current],
    });
    cancelTrackedAnimations(leftRef.current, {
      trackedOnly: [hingePanelAnimRef.current],
    });
    cancelTrackedAnimations(rightRef.current, {
      trackedOnly: [hingePanelAnimRef.current],
    });
    flightAnimRef.current = null;
    hingeFrontAnimRef.current = null;
    hingePanelAnimRef.current = null;
  }, []);

  const commitPhase = useCallback((next: GatefoldPhase) => {
    phaseRef.current = next;
    if (dialog.current) dialog.current.dataset.phase = next;
    if (spreadRef.current) spreadRef.current.dataset.phase = next;
    setPhase(next);
  }, []);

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
    clearLeftStyles();
    clearRightStyles();
  }, [clearAllAnims, clearFrontStyles, clearLeftStyles, clearRightStyles, clearTimer, restoreStageCover]);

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
    clearLeftStyles();
    clearRightStyles();
  }, [clearAllAnims, clearFrontStyles, clearLeftStyles, clearRightStyles, clearTimer, restoreStageCover]);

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
    const targetTf = computeFlightTransform(freshOrigin, spreadRect, face);
    if (!targetTf) {
      closeImmediately();
      return;
    }

    // Hide both interior panels and switch data-phase synchronously BEFORE
    // cancelling the fold animation so neither swinging panel can flash flat.
    if (leftRef.current) leftRef.current.style.visibility = "hidden";
    if (rightRef.current) rightRef.current.style.visibility = "hidden";
    commitPhase("flying-out");

    cancelTrackedAnimations(frontEl, {
      trackedOnly: [hingeFrontAnimRef.current, flightAnimRef.current],
    });
    cancelTrackedAnimations(leftRef.current, {
      trackedOnly: [hingePanelAnimRef.current],
    });
    cancelTrackedAnimations(rightRef.current, {
      trackedOnly: [hingePanelAnimRef.current],
    });
    hingeFrontAnimRef.current = null;
    hingePanelAnimRef.current = null;
    if (leftRef.current) leftRef.current.style.transform = "";
    if (rightRef.current) rightRef.current.style.transform = "";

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
  }, [clearTimer, closeImmediately, commitPhase, coverRef, finishCloseAfterFlight]);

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
      const targetTf = computeFlightTransform(freshOrigin, spreadRect, face);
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
      if (leftRef.current) leftRef.current.style.visibility = "hidden";
      if (rightRef.current) rightRef.current.style.visibility = "hidden";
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
    const swingEl = isBack ? rightRef.current : leftRef.current;
    const coverHingeOrigin = isBack ? "right center" : "left center";
    const coverOpenDeg = isBack ? 180 : -180;
    const panelFoldedDeg = isBack ? -180 : 180;
    const wasOpen = curPhase === "open";
    const startCoverDeg = wasOpen
      ? coverOpenDeg
      : clampHalfTurn(sampleRotateYDeg(frontEl, coverOpenDeg), isBack ? 1 : -1);
    const startPanelDeg = wasOpen
      ? 0
      : clampHalfTurn(sampleRotateYDeg(swingEl, 0), isBack ? -1 : 1);

    const prevFrontHinge = hingeFrontAnimRef.current;
    const prevPanelHinge = hingePanelAnimRef.current;
    clearTimer();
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

    if (swingEl && canAnimateElement(swingEl)) {
      hingePanelAnimRef.current = handoffFromLivePose(
        swingEl,
        [
          { transform: `rotateY(${startPanelDeg.toFixed(2)}deg)` },
          { transform: `rotateY(${panelFoldedDeg}deg)` },
        ],
        { duration: FOLD_HINGE_MS, easing: EASE_FOLD, fill: "forwards" },
        {
          prevAnim: prevPanelHinge,
          trackedOnly: true,
          fallbackTransform: `rotateY(${startPanelDeg.toFixed(2)}deg)`,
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
    finishCloseAfterFlight,
    open,
    startFlyOutFromRest,
    zoomed,
  ]);

  // Beat 1: Fly the active sleeve face (front or back) from the stage jacket rect to its closed half.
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
    const startTf = computeFlightTransform(originRect, spreadRect, face);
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
        if (activeFaceRef.current === "back") {
          if (rightRef.current) rightRef.current.style.transform = "rotateY(-180deg)";
        } else if (leftRef.current) {
          leftRef.current.style.transform = "rotateY(180deg)";
        }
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
  }, [activeCoverFor, clearTimer, commitPhase, coverRef, open, restoreStageCover]);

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
      if (activeFaceRef.current === "back") {
        if (rightRef.current) rightRef.current.style.transform = "rotateY(-180deg)";
      } else if (leftRef.current) {
        leftRef.current.style.transform = "rotateY(180deg)";
      }
      commitPhase("opening");
    }
  }, [clearAllAnims, clearFrontStyles, clearTimer, commitPhase, open, phase, restoreStageCover, status]);

  // Beat 2: Swing the closed sleeve open around its spine once interior artwork is ready.
  useLayoutEffect(() => {
    if (!open || phase !== "opening") return;

    const isBack = activeFaceRef.current === "back";
    const frontEl = frontRef.current;
    const swingEl = isBack ? rightRef.current : leftRef.current;
    const coverHingeOrigin = isBack ? "right center" : "left center";
    const coverOpenDeg = isBack ? 180 : -180;
    const panelFoldedDeg = isBack ? -180 : 180;

    if (!frontEl || !canAnimateElement(frontEl) || prefersReducedMotion()) {
      clearLeftStyles();
      clearRightStyles();
      commitPhase("open");
      return;
    }

    clearLeftStyles();
    clearRightStyles();
    frontEl.style.transformOrigin = coverHingeOrigin;
    const token = ++runTokenRef.current;
    const finishOpen = () => {
      if (runTokenRef.current !== token) return;
      clearTimer();
      const prevFront = hingeFrontAnimRef.current;
      const prevPanel = hingePanelAnimRef.current;
      hingeFrontAnimRef.current = null;
      hingePanelAnimRef.current = null;
      frontEl.style.transform = `rotateY(${coverOpenDeg}deg)`;
      if (swingEl) swingEl.style.transform = "rotateY(0deg)";
      cancelTrackedAnimations(frontEl, { trackedOnly: [prevFront] });
      cancelTrackedAnimations(swingEl, { trackedOnly: [prevPanel] });
      commitPhase("open");
    };

    const frontAnim = frontEl.animate(
      [{ transform: "rotateY(0deg)" }, { transform: `rotateY(${coverOpenDeg}deg)` }],
      { duration: OPEN_HINGE_MS, easing: EASE_OPEN, fill: "forwards" },
    );
    hingeFrontAnimRef.current = frontAnim;
    frontAnim.onfinish = finishOpen;

    if (swingEl && canAnimateElement(swingEl)) {
      hingePanelAnimRef.current = swingEl.animate(
        [{ transform: `rotateY(${panelFoldedDeg}deg)` }, { transform: "rotateY(0deg)" }],
        { duration: OPEN_HINGE_MS, easing: EASE_OPEN, fill: "forwards" },
      );
    }

    clearTimer();
    timerRef.current = window.setTimeout(finishOpen, OPEN_HINGE_SAFETY_MS);
  }, [clearLeftStyles, clearRightStyles, clearTimer, commitPhase, open, phase]);

  // Start on the fold, then let the browser handle touch and keyboard panning.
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
    setLoaded({ left: false, right: false });
    setFailed(false);
    setZoomed(false);
    setPhase("closed");
    setOpen(true);
    dialog.current?.showModal();
  };

  return (
    <>
      <StageControlButton
        icon={BookOpen}
        label="Gatefold"
        aria-label="Open gatefold"
        aria-haspopup="dialog"
        onClick={handleOpen}
      />
      <dialog
        ref={dialog}
        data-phase={phase}
        aria-label={`${title} gatefold interior`}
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
          clearLeftStyles();
          clearRightStyles();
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
              aria-label={zoomed ? "Fit gatefold" : "Zoom in (2×)"}
              onClick={() => setZoomed(!zoomed)}
              className={viewerButtonClass}
            >
              {zoomed ? (
                <ZoomOut aria-hidden="true" className="h-4 w-4" />
              ) : (
                <ZoomIn aria-hidden="true" className="h-4 w-4" />
              )}
              {zoomed ? "Fit" : "2×"}
            </button>
          )}
          <button
            type="button"
            aria-label="Close gatefold"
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
            aria-label={zoomed ? "Enlarged gatefold, scroll to pan" : "Gatefold"}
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
              data-paired={Boolean(rightInterior)}
            >
              {(status === "error" || (status === "loading" && phase !== "flying-in" && phase !== "flying-out")) && (
                <p
                  role="status"
                  className={
                    phase === "waiting-ready"
                      ? activeFace === "back"
                        ? "absolute inset-y-0 left-1/2 right-0 grid place-items-center text-sm"
                        : "absolute inset-y-0 left-0 right-1/2 grid place-items-center text-sm"
                      : "absolute inset-0 grid place-items-center text-sm"
                  }
                >
                  {status === "error" ? "Gatefold artwork is unavailable." : "Opening gatefold..."}
                </p>
              )}
              <img
                ref={rightRef}
                src={rightInterior || interior}
                alt={rightInterior ? `${title} (right panel)` : `${title} (gatefold interior)`}
                referrerPolicy="no-referrer"
                onLoad={() => setLoaded((cur) => ({ ...cur, right: true }))}
                onError={() => setFailed(true)}
                className="gatefold-right"
              />
              {(rightInterior || status === "ready") && (
                <img
                  ref={leftRef}
                  src={interior}
                  alt={rightInterior ? `${title} (left panel)` : ""}
                  referrerPolicy="no-referrer"
                  onLoad={() => setLoaded((cur) => ({ ...cur, left: true }))}
                  onError={() => setFailed(true)}
                  className="gatefold-left"
                />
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
