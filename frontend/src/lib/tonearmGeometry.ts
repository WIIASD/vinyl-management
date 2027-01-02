import type { GrooveBand } from "./grooveBands";
import { PKG_PHYSICS, type VinylPackaging } from "./vinylPressing";

/** Parked stylus virtual radius outside the disc rim (rest clip position). */
export const PARKED_R_NORM = 1.12;
/** Gimbal pivot horizontal offset from disc center as a fraction of scaled disc radius R. */
export const GIMBAL_OFFSET_X_RATIO = 0.92;
/** Gimbal pivot vertical offset above disc center as a fraction of scaled disc radius R. */
export const GIMBAL_OFFSET_Y_RATIO = -0.62;
/** Effective pivot-to-stylus arm length as a fraction of scaled disc radius R (realistic overhang). */
export const TONEARM_ARM_LENGTH_RATIO = 1.18;

interface PackagingDiscAnchor {
  discSize: number;
  left: number;
  top: number;
}

/** Matches `.sleeve-stage.pkg-* .vinyl-disc` geometry in `src/index.css`. */
const PKG_DISC_ANCHOR: Record<VinylPackaging, PackagingDiscAnchor> = {
  "1lp": { discSize: 256, left: 16, top: 8 },
  "2lp": { discSize: 240, left: 16, top: 9 },
  "3lp": { discSize: 228, left: 16, top: 9 },
  boxset: { discSize: 214, left: 30, top: 10 },
};

const FOREGROUND_TRANSLATE_Y = -8;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

export interface TonearmGeometry {
  packaging: VinylPackaging;
  stageW: number;
  stageH: number;
  /** Foreground pulled-out disc center X in `.sleeve-stage` coordinates. */
  cx: number;
  /** Foreground pulled-out disc center Y in `.sleeve-stage` coordinates. */
  cy: number;
  /** Foreground scaled disc radius R in `.sleeve-stage` coordinates. */
  discRadius: number;
  /** Gimbal pivot X inside the upper-right pocket of `.sleeve-stage`. */
  px: number;
  /** Gimbal pivot Y inside the upper-right pocket of `.sleeve-stage`. */
  py: number;
  /** Effective tonearm length L from gimbal pivot `(px, py)` to ruby stylus tip. */
  armLength: number;
  /** Euclidean distance d between gimbal pivot `(px, py)` and disc center `(cx, cy)`. */
  pivotToCenter: number;
  /** Rest clip angle in degrees (clockwise from vertical `+Y`). */
  parkedAngleDeg: number;
  /** Rest clip X coordinate along the parked arm shaft. */
  restClipX: number;
  /** Rest clip Y coordinate along the parked arm shaft. */
  restClipY: number;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Computes exact tonearm anchor geometry inside `.sleeve-stage` for any packaging type.
 * Optional `discScale` (default `1`) supports smaller 10" / 7" vinyl discs inside larger sleeves.
 */
export function computeTonearmGeometry(
  packaging: VinylPackaging,
  discScale = 1,
): TonearmGeometry {
  const phys = PKG_PHYSICS[packaging];
  const anchor = PKG_DISC_ANCHOR[packaging];
  const safeScale = Number.isFinite(discScale) && discScale > 0 ? clamp(discScale, 0.5, 1.2) : 1;

  // Smaller vinyl discs use `margin-left: discSize * (1 - scale)` & `margin-top: discSize * (1 - scale) / 2`.
  const marginLeft = anchor.discSize * (1 - safeScale);
  const marginTop = (anchor.discSize * (1 - safeScale)) / 2;
  const scaledBox = anchor.discSize * safeScale;

  const cx = anchor.left + marginLeft + scaledBox / 2 + phys.frontX;
  const cy = anchor.top + marginTop + scaledBox / 2 + FOREGROUND_TRANSLATE_Y;
  const discRadius = (scaledBox / 2) * phys.frontScale;

  const px = cx + discRadius * GIMBAL_OFFSET_X_RATIO;
  const py = cy + discRadius * GIMBAL_OFFSET_Y_RATIO;
  const armLength = discRadius * TONEARM_ARM_LENGTH_RATIO;
  const pivotToCenter = Math.hypot(px - cx, py - cy);

  const partialGeom: TonearmGeometry = {
    packaging,
    stageW: phys.baseW,
    stageH: phys.baseH,
    cx,
    cy,
    discRadius,
    px,
    py,
    armLength,
    pivotToCenter,
    parkedAngleDeg: 0,
    restClipX: px,
    restClipY: py + armLength * 0.52,
  };

  const parkedAngleDeg = computeTonearmAngleDeg(partialGeom, PARKED_R_NORM);
  const parkedRad = parkedAngleDeg * DEG_TO_RAD;
  const restClipDist = armLength * 0.52;

  return {
    ...partialGeom,
    parkedAngleDeg,
    restClipX: px - restClipDist * Math.sin(parkedRad),
    restClipY: py + restClipDist * Math.cos(parkedRad),
  };
}

/**
 * Computes the exact clockwise rotation angle (in degrees, relative to straight-down `+Y`)
 * at which the tonearm stylus tip `(px - L·sin(θ), py + L·cos(θ))` intersects the concentric
 * groove circle of normalized radius `rNorm` centered at `(cx, cy)`.
 *
 * Strictly monotonic: `parkedAngle < outerGrooveAngle < innerGrooveAngle`.
 */
export function computeTonearmAngleDeg(geom: TonearmGeometry, rNorm: number): number {
  if (!Number.isFinite(rNorm) || rNorm <= 0 || geom.discRadius <= 0 || geom.armLength <= 0) {
    return geom.parkedAngleDeg;
  }

  const d = geom.pivotToCenter;
  const L = geom.armLength;
  const r = rNorm * geom.discRadius;
  const denom = 2 * d * L;
  if (denom <= 1e-6) return 0;

  // Law of cosines in triangle (Pivot P, Disc Center C, Stylus S).
  const rawCos = (d * d + L * L - r * r) / denom;
  const cosAlpha = clamp(rawCos, -1, 1);
  const alpha = Math.acos(cosAlpha);

  // Direction from pivot P to disc center C in SVG screen coordinates (+X right, +Y down).
  const baseAngleRad = Math.atan2(geom.cy - geom.py, geom.cx - geom.px);
  // Lower-right intersection sits at `baseAngleRad - alpha` (4-5 o'clock playback arc).
  const stylusDirFromPlusX = baseAngleRad - alpha;
  // Convert from angle-from-+X to clockwise angle from straight-down (+Y = pi/2).
  const angleDeg = (stylusDirFromPlusX - Math.PI / 2) * RAD_TO_DEG;

  return Number.isFinite(angleDeg) ? angleDeg : 0;
}

/** Computes exact stage `(x, y)` coordinates of the stylus tip for a given clockwise arm angle. */
export function computeStylusPoint(
  geom: TonearmGeometry,
  angleDeg: number,
): { x: number; y: number } {
  const rad = angleDeg * DEG_TO_RAD;
  return {
    x: geom.px - geom.armLength * Math.sin(rad),
    y: geom.py + geom.armLength * Math.cos(rad),
  };
}

/**
 * Linearly interpolates groove radius from `band.rOuter` (track start) inward to `band.rInner`
 * (track end) based on playback `currentTime` and `duration`.
 */
export function interpolateBandRadius(
  band: Pick<GrooveBand, "rOuter" | "rInner">,
  currentTime: number,
  duration: number,
): number {
  if (
    !Number.isFinite(currentTime) ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    currentTime <= 0
  ) {
    return band.rOuter;
  }
  const progress = clamp(currentTime / duration, 0, 1);
  return band.rOuter + (band.rInner - band.rOuter) * progress;
}
