import { type RefObject, useEffect } from "react";
import { prefersReducedMotion } from "./useAnimatedMount";
import type { VinylDiscSpec, VinylFinish } from "./vinylPressing";

/**
 * Vinyl finishes that visibly transmit or refract warm tungsten backlight
 * when held up to a lamp (excludes opaque black, solid, picture, striped,
 * split, optical CDs/DVDs, and non-disc media such as cassettes).
 */
export const BACKLIGHT_ELIGIBLE_FINISHES: ReadonlySet<VinylFinish> = new Set<VinylFinish>([
  "translucent",
  "splatter",
  "swirl",
  "smoke",
  "galaxy",
  "metallic",
  "liquid",
  "glow",
]);

export const DEFAULT_SPECULAR_ANGLE_DEG = 318;
export const DEFAULT_LAMP_X_PERCENT = 50;
export const DEFAULT_LAMP_Y_PERCENT = 46;

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface LampPercent {
  x: number;
  y: number;
}

export interface DiscLightSample {
  angleDeg: number;
  lampX: number;
  lampY: number;
}

export interface DiscInspectionOptions {
  /** Enable passive mobile `deviceorientation` tilt tracking when available. Defaults to true. */
  enableDeviceOrientation?: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeDeg(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

/**
 * Returns true when a disc is eligible for the "Hold up to the lamp" backlight toggle.
 * Optical discs (CD/DVD/Blu-ray) and non-vinyl media (e.g. Cassette) are always excluded.
 */
export function isBacklightEligible(disc: VinylDiscSpec | null | undefined): boolean {
  if (!disc) return false;
  if (disc.optical) return false;
  if (disc.medium && disc.medium.trim().length > 0) return false;
  return BACKLIGHT_ELIGIBLE_FINISHES.has(disc.finish);
}

/**
 * Computes the clockwise-from-top specular wedge angle in degrees [0, 360)
 * matching CSS `conic-gradient(from var(--specular-angle))`.
 */
export function computeSpecularAngleDeg(
  clientX: number,
  clientY: number,
  rect: RectLike,
): number {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    return DEFAULT_SPECULAR_ANGLE_DEG;
  }
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return DEFAULT_SPECULAR_ANGLE_DEG;
  }
  const cx = rect.left + rect.width * 0.5;
  const cy = rect.top + rect.height * 0.5;
  const dx = clientX - cx;
  const dy = clientY - cy;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
    return DEFAULT_SPECULAR_ANGLE_DEG;
  }
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  return normalizeDeg(rawDeg);
}

/**
 * Computes the normalized [0, 100] percentage coordinates for the warm lamp backdrop
 * relative to the inspected disc bounding box.
 */
export function computeLampPercent(
  clientX: number,
  clientY: number,
  rect: RectLike,
): LampPercent {
  if (
    !rect ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY)
  ) {
    return { x: DEFAULT_LAMP_X_PERCENT, y: DEFAULT_LAMP_Y_PERCENT };
  }
  const x = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
  const y = clamp(((clientY - rect.top) / rect.height) * 100, 0, 100);
  return { x, y };
}

/**
 * Converts mobile deviceorientation tilt angles (gamma = left/right, beta = front/back)
 * into specular angle and lamp coordinates.
 */
export function computeOrientationSpecular(
  gamma: number | null | undefined,
  beta: number | null | undefined,
): DiscLightSample | null {
  if (typeof gamma !== "number" || typeof beta !== "number") return null;
  if (!Number.isFinite(gamma) || !Number.isFinite(beta)) return null;
  const nx = clamp(gamma / 45, -1, 1);
  // Natural handheld viewing pitch sits around ~45deg beta.
  const ny = clamp((beta - 45) / 45, -1, 1);
  const lampX = clamp(50 + nx * 35, 10, 90);
  const lampY = clamp(46 + ny * 35, 10, 90);
  const angleDeg =
    Math.hypot(nx, ny) < 0.04
      ? DEFAULT_SPECULAR_ANGLE_DEG
      : normalizeDeg((Math.atan2(ny, nx) * 180) / Math.PI + 90);
  return { angleDeg, lampX, lampY };
}

/** Imperatively writes `--specular-angle`, `--lamp-x`, and `--lamp-y` with zero React re-renders. */
export function applyDiscLightVars(
  el: HTMLElement,
  angleDeg: number,
  lampX: number,
  lampY: number,
): void {
  el.style.setProperty("--specular-angle", `${angleDeg.toFixed(1)}deg`);
  el.style.setProperty("--lamp-x", `${lampX.toFixed(1)}%`);
  el.style.setProperty("--lamp-y", `${lampY.toFixed(1)}%`);
}

/** Clears imperative inspection CSS custom properties so CSS defaults resume. */
export function resetDiscLightVars(el: HTMLElement): void {
  el.style.removeProperty("--specular-angle");
  el.style.removeProperty("--lamp-x");
  el.style.removeProperty("--lamp-y");
}

/**
 * Attaches passive pointer and optional mobile `deviceorientation` handlers that
 * imperatively update `--specular-angle`, `--lamp-x`, and `--lamp-y` on `el`
 * with zero React re-renders. Automatically a no-op under `prefers-reduced-motion`.
 */
export function attachDiscInspectionPointerHandlers(
  el: HTMLElement,
  options?: DiscInspectionOptions,
): () => void {
  if (prefersReducedMotion()) {
    resetDiscLightVars(el);
    return () => {
      resetDiscLightVars(el);
    };
  }

  let lastPointerTs = 0;

  const handlePointerMove = (event: PointerEvent) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    lastPointerTs = Date.now();
    const angleDeg = computeSpecularAngleDeg(event.clientX, event.clientY, rect);
    const { x, y } = computeLampPercent(event.clientX, event.clientY, rect);
    applyDiscLightVars(el, angleDeg, x, y);
  };

  const handlePointerLeave = () => {
    resetDiscLightVars(el);
  };

  el.addEventListener("pointermove", handlePointerMove, { passive: true });
  el.addEventListener("pointerleave", handlePointerLeave, { passive: true });

  const enableTilt = options?.enableDeviceOrientation !== false;
  let handleOrientation: ((event: DeviceOrientationEvent) => void) | null = null;

  if (
    enableTilt &&
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    handleOrientation = (event: DeviceOrientationEvent) => {
      // Let active pointer movement win on desktop/hybrid devices.
      if (Date.now() - lastPointerTs < 1200) return;
      const sample = computeOrientationSpecular(event.gamma, event.beta);
      if (!sample) return;
      applyDiscLightVars(el, sample.angleDeg, sample.lampX, sample.lampY);
    };
    window.addEventListener("deviceorientation", handleOrientation, { passive: true });
  }

  return () => {
    el.removeEventListener("pointermove", handlePointerMove);
    el.removeEventListener("pointerleave", handlePointerLeave);
    if (handleOrientation && typeof window !== "undefined") {
      window.removeEventListener("deviceorientation", handleOrientation);
    }
    resetDiscLightVars(el);
  };
}

/**
 * React hook wrapping `attachDiscInspectionPointerHandlers` on a target ref.
 * Drives `--specular-angle`, `--lamp-x`, and `--lamp-y` imperatively with zero re-renders.
 */
export function useDiscLightInspection(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  options?: DiscInspectionOptions,
): void {
  const enableDeviceOrientation = options?.enableDeviceOrientation;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) {
      if (el) resetDiscLightVars(el);
      return;
    }
    return attachDiscInspectionPointerHandlers(el, { enableDeviceOrientation });
  }, [ref, enabled, enableDeviceOrientation]);
}
