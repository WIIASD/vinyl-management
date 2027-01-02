import { type CSSProperties, memo, useEffect, useMemo, useState } from "react";
import {
  computeInnerSleeveLayout,
  computeInnerSleeveTargetX,
  getInnerSleeveZIndex,
  type ResolvedInnerSleeveImage,
} from "../lib/innerSleeveLayout";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { PKG_PHYSICS, type VinylPackaging } from "../lib/vinylPressing";

export interface PeekingInnerSleeveProps {
  /** 0-based global disc index across the release (passed to `onInspect`). */
  globalIdx: number;
  /** 0-based slot index within the current stage page (`zIndex: 14 - slotIdx`). */
  slotIdx: number;
  /** Number of discs rendered on the current stage page. */
  visibleDiscCount: number;
  /** Packaging layout (`1lp` | `2lp` | `3lp` | `boxset`). */
  packaging: VinylPackaging;
  /** Resolved inner sleeve artwork; returns `null` when absent (no fake paper edges). */
  sleeve: ResolvedInnerSleeveImage | null;
  /** Fan-in delay in ms mirroring the paired disc (`delayBase + slotIdx * discStagger`). */
  fanDelayMs?: number;
  /** Fan-in duration in ms (defaults to `PKG_PHYSICS[packaging].discDur`). */
  fanDurationMs?: number;
  /** Mount already fanned without entrance animation (e.g., instant revisit). */
  skipFanEnter?: boolean;
  /** Hide inside the jacket while cover flight is in progress. */
  holdForFlight?: boolean;
  /** Retract into the jacket (`translateX(0)`, `opacity: 0`) during `retractDiscs()` / close. */
  isRetracted?: boolean;
  /** True when this sleeve's paired disc is pulled to foreground (`~28px` gentle peek). */
  isActiveDisc?: boolean;
  /** True when any disc on stage is pulled to foreground (tucks non-active sleeves). */
  isSomeDiscActive?: boolean;
  /** Invoked with `globalIdx` when the user clicks the exposed sleeve strip. */
  onInspect: (globalIdx: number) => void;
}

const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_RETRACT = "cubic-bezier(0.4, 0, 0.85, 0.55)";

export const PeekingInnerSleeve = memo(function PeekingInnerSleeve({
  globalIdx,
  slotIdx,
  visibleDiscCount,
  packaging,
  sleeve,
  fanDelayMs = 0,
  fanDurationMs,
  skipFanEnter = false,
  holdForFlight = false,
  isRetracted = false,
  isActiveDisc = false,
  isSomeDiscActive = false,
  onInspect,
}: PeekingInnerSleeveProps) {
  const reducedMotion = prefersReducedMotion();
  const [entered, setEntered] = useState(
    () => !holdForFlight && !isRetracted && (skipFanEnter || reducedMotion),
  );
  const [fanSettled, setFanSettled] = useState(
    () => !holdForFlight && !isRetracted && (skipFanEnter || reducedMotion),
  );
  const [hovered, setHovered] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const durationMs = fanDurationMs ?? PKG_PHYSICS[packaging].discDur;

  const layout = useMemo(
    () => computeInnerSleeveLayout(packaging, visibleDiscCount),
    [packaging, visibleDiscCount],
  );

  useEffect(() => {
    if (holdForFlight || isRetracted) {
      setEntered(false);
      setFanSettled(false);
      setHovered(false);
      return undefined;
    }
    if (skipFanEnter || reducedMotion) {
      setEntered(true);
      setFanSettled(true);
      return undefined;
    }
    const rafId = window.requestAnimationFrame(() => {
      setEntered(true);
    });
    const settleTimer = window.setTimeout(() => {
      setFanSettled(true);
    }, Math.max(0, fanDelayMs) + durationMs);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
    };
  }, [holdForFlight, isRetracted, skipFanEnter, reducedMotion, fanDelayMs, durationMs]);

  useEffect(() => {
    if (isSomeDiscActive || isRetracted || holdForFlight) {
      setHovered(false);
    }
  }, [isSomeDiscActive, isRetracted, holdForFlight]);

  if (!sleeve || slotIdx < 0 || slotIdx >= layout.offsets.length) {
    return null;
  }

  const { box } = layout;
  const offsetX = layout.offsets[slotIdx];
  const tuckX = layout.tuckOffsets[slotIdx];
  const canHoverNudge = hovered && !isSomeDiscActive && !isRetracted && !holdForFlight;
  const isInteractive = !holdForFlight && !isRetracted && (!isSomeDiscActive || isActiveDisc);

  const targetX = entered
    ? computeInnerSleeveTargetX({
        offsetX,
        tuckX,
        activePeekOffset: layout.activePeekOffset,
        hoverNudgeX: layout.hoverNudgeX,
        isActiveDisc,
        isSomeDiscActive,
        isRetracted,
        holdForFlight,
        isHovered: canHoverNudge,
        reducedMotion,
      })
    : 0;

  const hitWidth = isActiveDisc
    ? layout.activePeekExposedWidth
    : layout.exposedWidths[slotIdx];

  const isVisible = !holdForFlight && !isRetracted && entered;
  const zIndex = getInnerSleeveZIndex(slotIdx);
  const imgFailed = failedUrl === sleeve.imageUrl;

  let transition = "none";
  if (!reducedMotion && !holdForFlight) {
    if (isRetracted) {
      transition = `transform 155ms ${EASE_RETRACT}, opacity 130ms ease-in`;
    } else if (!fanSettled) {
      const safeDelay = Math.max(0, fanDelayMs);
      transition = `transform ${durationMs}ms ${EASE_OUT} ${safeDelay}ms, opacity 80ms ease-out ${safeDelay}ms`;
    } else if (canHoverNudge || (!isSomeDiscActive && hovered)) {
      transition = "transform 180ms ease-out, opacity 140ms ease-out";
    } else if (isSomeDiscActive) {
      transition = `transform 320ms ${EASE_OUT}, opacity 180ms ease-out`;
    } else {
      transition = "transform 180ms ease-out, opacity 180ms ease-out";
    }
  }

  const stateLabel = holdForFlight
    ? "held"
    : isRetracted
      ? "retracted"
      : isActiveDisc
        ? "active-peek"
        : isSomeDiscActive
          ? "tucked"
          : "fanned";

  const containerStyle: CSSProperties = {
    position: "absolute",
    top: `${box.top}px`,
    left: `${box.left}px`,
    width: `${box.size}px`,
    height: `${box.size}px`,
    zIndex,
    borderRadius: `${box.radius}px`,
    backgroundColor: "#1b1713",
    boxShadow: "4px 4px 12px rgba(0, 0, 0, 0.52)",
    overflow: "hidden",
    pointerEvents: "none",
    visibility: holdForFlight ? "hidden" : "visible",
    opacity: isVisible ? 1 : 0,
    transform: `translate3d(${targetX}px, 0px, 0)`,
    transition,
  };

  const rightHairlineColor =
    hovered && isInteractive
      ? "var(--detail-accent, #d6a054)"
      : "rgba(214, 160, 84, 0.42)";

  const lpNum = globalIdx + 1;

  return (
    <div
      data-testid={`peeking-inner-sleeve-${globalIdx}`}
      data-inner-sleeve-idx={globalIdx}
      data-slot-idx={slotIdx}
      data-state={stateLabel}
      data-hovered={canHoverNudge ? "true" : undefined}
      data-target-x={targetX}
      className="vinyl-inner-sleeve select-none"
      style={containerStyle}
    >
      {!imgFailed && (
        <img
          src={sleeve.imageUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(sleeve.imageUrl)}
          className="pointer-events-none block h-full w-full object-cover object-right"
        />
      )}

      {/* Crisp 1px paper edge highlight + subtle inner spine shading (zero blur) */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          borderRadius: `${box.radius}px`,
          boxShadow:
            "inset 0 0 0 1px rgba(246, 241, 232, 0.16), inset -3px 0 6px rgba(0, 0, 0, 0.24)",
        }}
      />

      {/* Subtle brass hairline along the peeking right edge */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 right-0 top-0 w-[1px]"
        style={{
          backgroundColor: rightHairlineColor,
          transition: reducedMotion ? "none" : "background-color 180ms ease-out",
        }}
      />

      {/* Delicate die-cut thumb notch hint at mid-right opening (zero blur) */}
      <svg
        aria-hidden="true"
        width="5"
        height="18"
        viewBox="0 0 5 18"
        className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2"
      >
        <path
          d="M5 0.5 C1.5 2.5 1.5 15.5 5 17.5 Z"
          fill="#15120f"
          stroke="rgba(246, 241, 232, 0.22)"
          strokeWidth="0.75"
        />
      </svg>

      {/* Interactive hit target strictly bounded to the exposed right sleeve strip */}
      <button
        type="button"
        data-testid={`peeking-inner-sleeve-btn-${globalIdx}`}
        aria-label={`Inspect LP ${lpNum} inner sleeve`}
        title={`LP ${lpNum} inner sleeve — click to view`}
        aria-haspopup="dialog"
        tabIndex={isInteractive ? 0 : -1}
        disabled={!isInteractive}
        onPointerEnter={() => {
          if (!isSomeDiscActive && !isRetracted && !holdForFlight) setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => {
          if (!isSomeDiscActive && !isRetracted && !holdForFlight) setHovered(true);
        }}
        onBlur={() => setHovered(false)}
        onClick={(event) => {
          event.stopPropagation();
          if (!isInteractive) return;
          onInspect(globalIdx);
        }}
        className="absolute bottom-0 right-0 top-0 cursor-pointer border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent disabled:cursor-default"
        style={{
          width: `${hitWidth}px`,
          pointerEvents: isInteractive ? "auto" : "none",
        }}
      />
    </div>
  );
});
