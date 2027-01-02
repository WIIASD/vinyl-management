import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useState,
} from "react";
import { withMediaArtWidth } from "../lib/coverUrl";
import { getDiscFaceImage, type VinylDiscSpec } from "../lib/vinylPressing";

interface OpticalDiscSvgProps {
  disc: VinylDiscSpec;
  uid: string;
  mini?: boolean;
  fullRes?: boolean;
  discIdx?: number;
  coverSrc?: string | null;
  isBackFace?: boolean;
  onHitClick?: (e: ReactMouseEvent<SVGCircleElement>) => void;
  onHitPointerDown?: (e: ReactPointerEvent<SVGCircleElement>) => void;
  onHitPointerMove?: (e: ReactPointerEvent<SVGCircleElement>) => void;
  onHitPointerLeave?: (e: ReactPointerEvent<SVGCircleElement>) => void;
}

// Same 264-unit footprint as the vinyl disc, proportioned like a 120 mm CD.
const C = 132;
const R = 129;
const HOLE_R = 16;
const STACK_R = 29;
const HUB_R = 35;
const PRINT_IN = 44;
const DATA_IN = 47;
const DATA_OUT = 114;
const EDGE_R = 126;

function ring(outer: number, inner: number): string {
  const circle = (r: number) =>
    `M ${C} ${C - r} A ${r} ${r} 0 1 0 ${C} ${C + r} A ${r} ${r} 0 1 0 ${C} ${C - r} Z`;
  return `${circle(outer)} ${circle(inner)}`;
}

/**
 * A CD, DVD or Blu-ray: clear polycarbonate hub and rim around an open centre hole,
 * a printed label face that spins, and a mirrored play side whose rainbow stays put
 * as the disc turns, the way diffraction does under a fixed light.
 */
export function OpticalDiscSvg({
  disc,
  uid,
  mini = false,
  fullRes = false,
  discIdx = 0,
  coverSrc = null,
  isBackFace = false,
  onHitClick,
  onHitPointerDown,
  onHitPointerMove,
  onHitPointerLeave,
}: OpticalDiscSvgProps) {
  const id = `od-${uid.replace(/[^a-zA-Z0-9]/g, "")}-${mini ? "m" : "f"}`;
  const [failedArt, setFailedArt] = useState<string[]>([]);
  const frontArt = getDiscFaceImage(disc, "front");
  const art = (disc.frontArtMode === "blank" ? [] : [frontArt, coverSrc]).find(
    (src): src is string => Boolean(src) && !failedArt.includes(src as string),
  );
  const artSrc = art
    ? (!__IS_SHOWCASE__ && !fullRes
        ? (withMediaArtWidth(art, mini ? 256 : 384) ?? art)
        : art)
    : undefined;
  const rotorDelay = `${(-discIdx * 4.3).toFixed(1)}s`;

  const hitCircle = !mini && (
    <circle
      className="disc-hit"
      cx={C}
      cy={C}
      r={R}
      fill="transparent"
      onClick={onHitClick}
      onPointerDown={onHitPointerDown}
      onPointerMove={onHitPointerMove}
      onPointerLeave={onHitPointerLeave}
    />
  );

  const concentricStrokes = (
    <>
      <circle
        cx={C}
        cy={C}
        r={R}
        fill="none"
        stroke="rgba(255,255,255,0.32)"
        strokeWidth={mini ? 2 : 0.9}
      />
      <circle cx={C} cy={C} r={EDGE_R} fill="none" stroke="rgba(40,46,54,0.28)" strokeWidth={0.6} />
      <circle cx={C} cy={C} r={HUB_R} fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth={0.8} />
      <circle
        cx={C}
        cy={C}
        r={STACK_R}
        fill="none"
        stroke="rgba(255,255,255,0.34)"
        strokeWidth={mini ? 2 : 1.4}
      />
      <circle
        cx={C}
        cy={C}
        r={STACK_R - 1.6}
        fill="none"
        stroke="rgba(20,24,30,0.18)"
        strokeWidth={0.6}
      />
      <circle
        cx={C}
        cy={C}
        r={HOLE_R}
        fill="none"
        stroke="rgba(255,255,255,0.5)"
        strokeWidth={mini ? 2 : 0.9}
      />
    </>
  );

  const labelContent = art && artSrc ? (
    <image
      href={artSrc}
      x={C - EDGE_R}
      y={C - EDGE_R}
      width={EDGE_R * 2}
      height={EDGE_R * 2}
      preserveAspectRatio="xMidYMid slice"
      onError={() => setFailedArt((cur) => [...cur, art])}
    />
  ) : (
    <>
      <circle cx={C} cy={C} r={EDGE_R} fill="#ece7dc" />
      <rect x={104} y={72} width={56} height={4} rx={1.2} fill="rgba(28,22,16,0.55)" />
      <rect
        x={114}
        y={81}
        width={36}
        height={2.4}
        rx={0.8}
        fill="rgba(28,22,16,0.34)"
      />
    </>
  );

  return (
    <div
      className="vinyl-disc-surface optical-disc"
      data-optical-face={isBackFace ? "play" : "label"}
    >
      {mini || isBackFace ? (
        <>
          <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg" data-finish="optical">
            <defs>
              <radialGradient id={`${id}-metal`} cx="50%" cy="50%" r="50%">
                <stop offset="28%" stopColor="#f2f4f6" />
                <stop offset="52%" stopColor="#c3c9d0" />
                <stop offset="78%" stopColor="#e7eaed" />
                <stop offset="100%" stopColor="#a9b0b8" />
              </radialGradient>
              {isBackFace ? (
                <radialGradient id={`${id}-data`} cx="50%" cy="50%" r="50%">
                  <stop offset="40%" stopColor="#b7bec7" />
                  <stop offset="75%" stopColor="#9fa8b3" />
                  <stop offset="100%" stopColor="#b3bac3" />
                </radialGradient>
              ) : (
                <>
                  <linearGradient id={`${id}-gloss`} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="rgba(255,255,255,0)" />
                    <stop offset="32%" stopColor="rgba(255,255,255,0.22)" />
                    <stop offset="48%" stopColor="rgba(255,255,255,0.03)" />
                    <stop offset="70%" stopColor="rgba(255,255,255,0.14)" />
                    <stop offset="100%" stopColor="rgba(255,255,255,0)" />
                  </linearGradient>
                  <clipPath id={`${id}-print`}>
                    <path d={ring(EDGE_R, PRINT_IN)} clipRule="evenodd" />
                  </clipPath>
                </>
              )}
            </defs>

            <path d={ring(R, HOLE_R)} fillRule="evenodd" fill="rgba(222,230,238,0.18)" />
            <path d={ring(EDGE_R, HUB_R)} fillRule="evenodd" fill={`url(#${id}-metal)`} />

            {isBackFace ? (
              <path
                d={ring(DATA_OUT, DATA_IN)}
                fillRule="evenodd"
                fill={`url(#${id}-data)`}
                data-optical-data="true"
              />
            ) : (
              <>
                <g clipPath={`url(#${id}-print)`}>{labelContent}</g>
                <path d={ring(EDGE_R, PRINT_IN)} fillRule="evenodd" fill={`url(#${id}-gloss)`} />
              </>
            )}

            {concentricStrokes}
            {hitCircle}
          </svg>
          {isBackFace && <div className="optical-disc-rainbow" aria-hidden="true" />}
        </>
      ) : (
        <>
          <div className="vinyl-disc-layer vinyl-disc-layer-base">
            <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg" data-finish="optical">
              <defs>
                <radialGradient id={`${id}-metal`} cx="50%" cy="50%" r="50%">
                  <stop offset="28%" stopColor="#f2f4f6" />
                  <stop offset="52%" stopColor="#c3c9d0" />
                  <stop offset="78%" stopColor="#e7eaed" />
                  <stop offset="100%" stopColor="#a9b0b8" />
                </radialGradient>
              </defs>
              <path d={ring(R, HOLE_R)} fillRule="evenodd" fill="rgba(222,230,238,0.18)" />
              <path d={ring(EDGE_R, HUB_R)} fillRule="evenodd" fill={`url(#${id}-metal)`} />
            </svg>
          </div>
          <div
            className="vinyl-disc-layer vinyl-disc-layer-rotor disc-rotor"
            style={{ animationDelay: rotorDelay }}
          >
            <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <clipPath id={`${id}-print`}>
                  <path d={ring(EDGE_R, PRINT_IN)} clipRule="evenodd" />
                </clipPath>
              </defs>
              <g clipPath={`url(#${id}-print)`}>{labelContent}</g>
            </svg>
          </div>
          <div className="vinyl-disc-layer-overlay">
            <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id={`${id}-gloss`} x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="rgba(255,255,255,0)" />
                  <stop offset="32%" stopColor="rgba(255,255,255,0.22)" />
                  <stop offset="48%" stopColor="rgba(255,255,255,0.03)" />
                  <stop offset="70%" stopColor="rgba(255,255,255,0.14)" />
                  <stop offset="100%" stopColor="rgba(255,255,255,0)" />
                </linearGradient>
              </defs>
              <path d={ring(EDGE_R, PRINT_IN)} fillRule="evenodd" fill={`url(#${id}-gloss)`} />
              {concentricStrokes}
              {hitCircle}
            </svg>
          </div>
        </>
      )}
    </div>
  );
}
