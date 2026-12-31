/**
 * Shared interruptible Web Animations API (WAAPI) pose-handoff primitives.
 *
 * Pure DOM/TypeScript with zero API imports (safe for static showcase builds).
 * Keeps multi-phase WAAPI motion (disc flips, puck flips/swaps, drag snaps,
 * FLIP layout shifts, and micro-peeks) glitch-free across Chromium, WebKit,
 * and jsdom.
 */

export interface LivePose {
  transform: string;
  opacity: number;
}

export interface LiveTranslate2D {
  x: number;
  y: number;
  scale: number;
  rotDeg: number;
}

export interface TrackedFlipRun {
  phase: 1 | 2;
  fromDeg: number;
  toDeg: number;
  fromScale: number;
  toScale: number;
  startPerfMs: number;
  durationMs: number;
}

export type ProgressEasingFallback = "ease-in" | "ease-out" | "linear";

export interface CancelAnimationsOptions {
  /** Animation(s) to preserve while cancelling superseded animations. */
  exclude?: Animation | ReadonlySet<Animation> | null;
  /**
   * When provided, cancel ONLY these tracked Animation handles without calling
   * `el.getAnimations()`. Ideal for elements that also host CSS `@keyframes`
   * (e.g., `FloatingVinylPuck` slide-out / pop-in / spin).
   */
  trackedOnly?: ReadonlyArray<Animation | null | undefined>;
  /**
   * Include CSS `@keyframes` (`CSSAnimation`) and CSS transitions (`CSSTransition`)
   * when enumerating `el.getAnimations()`. Defaults to `false` so unrelated CSS
   * animations are never cancelled on handoff.
   */
  includeCssAnimations?: boolean;
}

export interface CommitAndCancelOptions extends CancelAnimationsOptions {
  /** Commit the sampled transform (or an explicit transform string) before cancelling. */
  commitTransform?: boolean | string;
  /** Commit the sampled opacity (or an explicit opacity value) before cancelling. */
  commitOpacity?: boolean | number | string;
  /** Attempt `anim.commitStyles()` inside a try/catch before cancelling. */
  useCommitStyles?: boolean;
  fallbackTransform?: string;
  fallbackOpacity?: number;
}

export interface HandoffFromLivePoseOptions {
  /** Previously tracked animation handle to supersede after starting the new one. */
  prevAnim?: Animation | null;
  /**
   * When `true`, cancel only `prevAnim` instead of scanning `el.getAnimations()`.
   * Preserves unrelated CSS animations on the same element.
   */
  trackedOnly?: boolean;
  includeCssAnimations?: boolean;
  fallbackTransform?: string;
  fallbackOpacity?: number;
  /** Commit sampled live transform to `el.style.transform` before cancelling superseded anims. */
  commitBeforeCancel?: boolean;
  onFinish?: () => void;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Returns `true` if `anim` is a CSS `@keyframes` animation (`CSSAnimation`) or
 * CSS transition (`CSSTransition`) rather than an imperative `el.animate()` handle.
 */
export function isCssAnimation(anim: Animation): boolean {
  if (typeof CSSAnimation !== "undefined" && anim instanceof CSSAnimation) {
    return true;
  }
  if (typeof CSSTransition !== "undefined" && anim instanceof CSSTransition) {
    return true;
  }
  return "animationName" in anim || "transitionProperty" in anim;
}

export function canAnimateElement(el: Element | null | undefined): boolean {
  return Boolean(el && typeof (el as HTMLElement).animate === "function");
}

/**
 * Reads the live computed `transform` string of `el`, falling back cleanly when
 * `el` is missing, unstyled (`"none"`), or running in jsdom without computed matrices.
 */
export function sampleLiveTransform(
  el: HTMLElement | null | undefined,
  fallback = "none",
): string {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return fallback;
  }
  const tf = window.getComputedStyle(el).transform;
  return tf && tf !== "none" ? tf : fallback;
}

/**
 * Reads the live computed `opacity` of `el`, falling back cleanly if empty or non-finite.
 */
export function sampleLiveOpacity(
  el: HTMLElement | null | undefined,
  fallback = 1,
): number {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return fallback;
  }
  const raw = window.getComputedStyle(el).opacity;
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Extracts a Y-axis rotation angle in degrees from a CSS transform string
 * (`matrix3d(...)`, `rotateY(...)`, or 2D `matrix(...)`). Returns `null` if
 * no recognizable transform is present.
 */
export function parseRotateYDegFromTransform(tf: string | null | undefined): number | null {
  if (!tf || tf === "none") return null;
  const trimmed = tf.trim();

  const m3d = /^matrix3d\(([^)]+)\)$/i.exec(trimmed);
  if (m3d) {
    const nums = m3d[1].split(",").map((s) => Number.parseFloat(s.trim()));
    if (nums.length === 16 && nums.every(Number.isFinite)) {
      const m11 = nums[0];
      const m31 = nums[8];
      if (Math.hypot(m11, m31) > 1e-6) {
        return (Math.atan2(m31, m11) * 180) / Math.PI;
      }
      const m13 = nums[2];
      if (Math.hypot(m11, m13) > 1e-6) {
        return (Math.atan2(-m13, m11) * 180) / Math.PI;
      }
      return 0;
    }
  }

  const rotY = /rotateY\(\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*(deg|rad|turn)?\s*\)/i.exec(trimmed);
  if (rotY) {
    const val = Number.parseFloat(rotY[1]);
    if (Number.isFinite(val)) {
      const unit = (rotY[2] || "deg").toLowerCase();
      if (unit === "rad") return (val * 180) / Math.PI;
      if (unit === "turn") return val * 360;
      return val;
    }
  }

  if (/^matrix\(/i.test(trimmed)) {
    return 0;
  }

  return null;
}

/**
 * Samples the live `rotateY` angle (in degrees) of `el` from its computed or
 * inline transform, falling back to `fallbackDeg` when identity or unavailable.
 */
export function sampleRotateYDeg(
  el: HTMLElement | null | undefined,
  fallbackDeg = 0,
): number {
  if (!el) return fallbackDeg;
  const computed = sampleLiveTransform(el, "");
  const fromComputed = parseRotateYDegFromTransform(computed);
  if (fromComputed !== null) return fromComputed;

  const fromInline = parseRotateYDegFromTransform(el.style.transform);
  if (fromInline !== null) return fromInline;

  return fallbackDeg;
}

/**
 * Reads live 2D translation, uniform scale, and Z-rotation (in degrees) from `el`.
 * Works with `DOMMatrix` in real browsers AND with CSS transform function strings
 * (`translate3d`, `translateX`, `translateY`, `scale`, `rotate`) in jsdom.
 */
export function sampleLiveTranslate2D(
  el: HTMLElement | null | undefined,
  fallback: Partial<LiveTranslate2D> = {},
): LiveTranslate2D {
  const base: LiveTranslate2D = {
    x: fallback.x ?? 0,
    y: fallback.y ?? 0,
    scale: fallback.scale ?? 1,
    rotDeg: fallback.rotDeg ?? 0,
  };
  if (!el) return base;

  const computed = sampleLiveTransform(el, "");
  const tf = computed || (el.style.transform && el.style.transform !== "none" ? el.style.transform : "");
  if (!tf) return base;

  if (typeof DOMMatrix !== "undefined") {
    try {
      const m = new DOMMatrix(tf);
      if (
        Number.isFinite(m.m41) &&
        Number.isFinite(m.m42) &&
        Number.isFinite(m.a) &&
        Number.isFinite(m.b)
      ) {
        const scale = Math.hypot(m.a, m.b);
        return {
          x: m.m41,
          y: m.m42,
          scale: scale > 1e-6 ? scale : base.scale,
          rotDeg: (Math.atan2(m.b, m.a) * 180) / Math.PI,
        };
      }
    } catch {
      // Fall through to string parsing below
    }
  }

  const m2d = /^matrix\(([^)]+)\)$/i.exec(tf.trim());
  if (m2d) {
    const nums = m2d[1].split(",").map((s) => Number.parseFloat(s.trim()));
    if (nums.length === 6 && nums.every(Number.isFinite)) {
      const [a, b, , , tx, ty] = nums;
      const scale = Math.hypot(a, b);
      return {
        x: tx,
        y: ty,
        scale: scale > 1e-6 ? scale : base.scale,
        rotDeg: (Math.atan2(b, a) * 180) / Math.PI,
      };
    }
  }

  const m3d = /^matrix3d\(([^)]+)\)$/i.exec(tf.trim());
  if (m3d) {
    const nums = m3d[1].split(",").map((s) => Number.parseFloat(s.trim()));
    if (nums.length === 16 && nums.every(Number.isFinite)) {
      const scale = Math.hypot(nums[0], nums[1]);
      return {
        x: nums[12],
        y: nums[13],
        scale: scale > 1e-6 ? scale : base.scale,
        rotDeg: (Math.atan2(nums[1], nums[0]) * 180) / Math.PI,
      };
    }
  }

  let x = base.x;
  let y = base.y;
  let scale = base.scale;
  let rotDeg = base.rotDeg;

  const t3d = /translate3d\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px/i.exec(tf);
  if (t3d) {
    x = Number.parseFloat(t3d[1]);
    y = Number.parseFloat(t3d[2]);
  } else {
    const txMatch = /translateX\(\s*(-?[\d.]+)px\s*\)/i.exec(tf);
    if (txMatch) x = Number.parseFloat(txMatch[1]);
    const tyMatch = /translateY\(\s*(-?[\d.]+)px\s*\)/i.exec(tf);
    if (tyMatch) y = Number.parseFloat(tyMatch[1]);
  }

  const scMatch = /scale\(\s*(-?[\d.]+)/i.exec(tf);
  if (scMatch) {
    const parsed = Number.parseFloat(scMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) scale = parsed;
  }

  const rotMatch = /rotate\(\s*(-?[\d.]+)deg\s*\)/i.exec(tf);
  if (rotMatch) {
    const parsed = Number.parseFloat(rotMatch[1]);
    if (Number.isFinite(parsed)) rotDeg = parsed;
  }

  return { x, y, scale, rotDeg };
}

/**
 * Samples normalized eased progress (`[0, 1]`) for a tracked WAAPI animation.
 * Prefers `effect.getComputedTiming().progress` in real browsers and falls back
 * cleanly to `anim.currentTime` or `performance.now() - startPerfMs` in jsdom.
 */
export function sampleAnimationProgress(
  anim: Animation | null | undefined,
  startPerfMs: number,
  durationMs: number,
  easingFallback: ProgressEasingFallback = "linear",
): number {
  const effect = anim?.effect as
    | (AnimationEffect & { getComputedTiming?: () => ComputedEffectTiming })
    | null
    | undefined;
  const computedProgress = effect?.getComputedTiming?.()?.progress;
  if (typeof computedProgress === "number" && Number.isFinite(computedProgress)) {
    return clamp01(computedProgress);
  }

  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const elapsed =
    anim && typeof anim.currentTime === "number" && Number.isFinite(anim.currentTime)
      ? anim.currentTime
      : now - startPerfMs;
  const t = clamp01(elapsed / Math.max(1, durationMs));

  if (easingFallback === "ease-in") return t * t;
  if (easingFallback === "ease-out") return 1 - (1 - t) * (1 - t);
  return t;
}

/**
 * Samples the live `{ deg, scale }` pose of a tracked 2-phase `rotateY` flip animation.
 * Works identically in Chromium/WebKit (using computed timing progress or 3D matrix)
 * and jsdom (using `anim.currentTime` / `performance.now()`).
 */
export function sampleTrackedFlipPose(
  el: HTMLElement | null | undefined,
  anim: Animation | null | undefined,
  run: TrackedFlipRun | null | undefined,
): { deg: number; scale: number } | null {
  if (!run) return null;
  const progress = sampleAnimationProgress(
    anim,
    run.startPerfMs,
    run.durationMs,
    run.phase === 1 ? "ease-in" : "ease-out",
  );
  const interpolatedDeg = run.fromDeg + (run.toDeg - run.fromDeg) * progress;
  const interpolatedScale = run.fromScale + (run.toScale - run.fromScale) * progress;

  // If no computed timing AND no explicit currentTime elapsed, check real DOM 3D matrix
  const hasExplicitTiming =
    typeof (anim?.effect as { getComputedTiming?: () => ComputedEffectTiming } | null)
      ?.getComputedTiming?.()?.progress === "number" ||
    (typeof anim?.currentTime === "number" && anim.currentTime > 0);
  if (!hasExplicitTiming && el) {
    const computedDeg = parseRotateYDegFromTransform(sampleLiveTransform(el, ""));
    if (computedDeg !== null && Math.abs(computedDeg - run.fromDeg) > 0.05) {
      return { deg: computedDeg, scale: interpolatedScale };
    }
  }

  return { deg: interpolatedDeg, scale: interpolatedScale };
}

function isExcluded(
  anim: Animation,
  exclude: Animation | ReadonlySet<Animation> | null | undefined,
): boolean {
  if (!exclude) return false;
  if (exclude instanceof Set || typeof (exclude as ReadonlySet<Animation>).has === "function") {
    return (exclude as ReadonlySet<Animation>).has(anim);
  }
  return exclude === anim;
}

function cancelAnimSafely(anim: Animation): void {
  try {
    anim.onfinish = null;
    anim.cancel();
  } catch {
    // Ignore engines rejecting cancellation on already-idle animations
  }
}

/**
 * Cancels ONLY superseded WAAPI animations.
 *
 * By default:
 * - Never cancels CSS `@keyframes` (`CSSAnimation`) or CSS transitions (`CSSTransition`)
 *   unless `includeCssAnimations: true` is explicitly passed.
 * - When `trackedOnly` is provided, cancels only those handles without touching
 *   `el.getAnimations()`.
 */
export function cancelTrackedAnimations(
  el: HTMLElement | null | undefined,
  opts: CancelAnimationsOptions = {},
): void {
  const { exclude, trackedOnly, includeCssAnimations = false } = opts;

  if (trackedOnly) {
    for (const anim of trackedOnly) {
      if (!anim || isExcluded(anim, exclude)) continue;
      cancelAnimSafely(anim);
    }
    return;
  }

  if (!el || typeof el.getAnimations !== "function") return;
  for (const anim of el.getAnimations()) {
    if (isExcluded(anim, exclude)) continue;
    if (!includeCssAnimations && isCssAnimation(anim)) continue;
    cancelAnimSafely(anim);
  }
}

/**
 * Samples the live computed pose of `el`, commits requested style properties
 * (and/or invokes `commitStyles()` safely), and THEN cancels superseded WAAPI
 * animations so neither Chromium nor WebKit flashes a 1-frame snap.
 */
export function commitAndCancelAnimations(
  el: HTMLElement | null | undefined,
  opts: CommitAndCancelOptions = {},
): LivePose {
  const live: LivePose = {
    transform: sampleLiveTransform(el, opts.fallbackTransform ?? "none"),
    opacity: sampleLiveOpacity(el, opts.fallbackOpacity ?? 1),
  };

  if (el) {
    if (opts.useCommitStyles) {
      const targets = opts.trackedOnly
        ? opts.trackedOnly.filter((a): a is Animation => Boolean(a))
        : typeof el.getAnimations === "function"
          ? el.getAnimations()
          : [];
      for (const anim of targets) {
        if (isExcluded(anim, opts.exclude)) continue;
        if (!opts.trackedOnly && !opts.includeCssAnimations && isCssAnimation(anim)) continue;
        if (typeof anim.commitStyles === "function") {
          try {
            anim.commitStyles();
          } catch {
            // Detached / display:none / jsdom elements may reject commitStyles()
          }
        }
      }
    }

    if (typeof opts.commitTransform === "string") {
      el.style.transform = opts.commitTransform;
    } else if (opts.commitTransform === true && live.transform !== "none") {
      el.style.transform = live.transform;
    }

    if (typeof opts.commitOpacity === "string" || typeof opts.commitOpacity === "number") {
      el.style.opacity = String(opts.commitOpacity);
    } else if (opts.commitOpacity === true) {
      el.style.opacity = String(live.opacity);
    }
  }

  cancelTrackedAnimations(el, opts);
  return live;
}

/**
 * Smoothly hands off an element from its exact live pose to a new WAAPI animation.
 *
 * Starts the replacement animation BEFORE cancelling superseded animations so
 * there is zero 1-frame gap or blink on Chromium/WebKit, and preserves unrelated
 * CSS animations by default.
 */
export function handoffFromLivePose(
  el: HTMLElement | null | undefined,
  keyframesOrFactory: Keyframe[] | ((live: LivePose) => Keyframe[]),
  options: KeyframeAnimationOptions,
  opts: HandoffFromLivePoseOptions = {},
): Animation | null {
  const live: LivePose = {
    transform: sampleLiveTransform(el, opts.fallbackTransform ?? "none"),
    opacity: sampleLiveOpacity(el, opts.fallbackOpacity ?? 1),
  };
  const keyframes =
    typeof keyframesOrFactory === "function" ? keyframesOrFactory(live) : keyframesOrFactory;

  if (!el || !canAnimateElement(el)) {
    if (opts.trackedOnly) {
      cancelTrackedAnimations(el, { trackedOnly: [opts.prevAnim] });
    } else {
      if (opts.prevAnim) cancelAnimSafely(opts.prevAnim);
      cancelTrackedAnimations(el, { includeCssAnimations: opts.includeCssAnimations });
    }
    if (el && keyframes.length > 0) {
      const last = keyframes[keyframes.length - 1];
      if (typeof last.transform === "string") el.style.transform = last.transform;
      if (last.opacity !== undefined) el.style.opacity = String(last.opacity);
    }
    opts.onFinish?.();
    return null;
  }

  if (opts.commitBeforeCancel && live.transform !== "none") {
    el.style.transform = live.transform;
  }

  const nextAnim = el.animate(keyframes, options);

  if (opts.trackedOnly) {
    cancelTrackedAnimations(el, {
      exclude: nextAnim,
      trackedOnly: [opts.prevAnim],
    });
  } else {
    if (opts.prevAnim && opts.prevAnim !== nextAnim) {
      cancelAnimSafely(opts.prevAnim);
    }
    cancelTrackedAnimations(el, {
      exclude: opts.prevAnim ? new Set([nextAnim, opts.prevAnim]) : nextAnim,
      includeCssAnimations: opts.includeCssAnimations,
    });
  }

  if (opts.onFinish) {
    nextAnim.onfinish = opts.onFinish;
  }

  return nextAnim;
}
