import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelTrackedAnimations,
  commitAndCancelAnimations,
  handoffFromLivePose,
  isCssAnimation,
  parseRotateYDegFromTransform,
  sampleAnimationProgress,
  sampleLiveOpacity,
  sampleLiveTransform,
  sampleLiveTranslate2D,
  sampleRotateYDeg,
  sampleTrackedFlipPose,
} from "../lib/waapiHandoff";

function makeFakeAnim(overrides: Record<string, unknown> = {}): Animation {
  return {
    cancel: vi.fn(),
    commitStyles: vi.fn(),
    finish: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    onfinish: null,
    oncancel: null,
    currentTime: 0,
    effect: null,
    ...overrides,
  } as unknown as Animation;
}

describe("waapiHandoff", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("samples live transform and opacity with clean fallbacks", () => {
    expect(sampleLiveTransform(null, "translateX(0px)")).toBe("translateX(0px)");
    expect(sampleLiveOpacity(null, 0.8)).toBe(0.8);

    const el = document.createElement("div");
    el.style.transform = "translate3d(24px, -8px, 0)";
    el.style.opacity = "0.65";
    document.body.appendChild(el);

    try {
      expect(sampleLiveTransform(el, "none")).toBe("translate3d(24px, -8px, 0)");
      expect(sampleLiveOpacity(el, 1)).toBeCloseTo(0.65, 5);

      el.style.transform = "none";
      el.style.opacity = "";
      expect(sampleLiveTransform(el, "translateX(10px)")).toBe("translateX(10px)");
      expect(sampleLiveOpacity(el, 0.5)).toBe(0.5);
    } finally {
      el.remove();
    }
  });

  it("parses rotateY degrees from matrix3d (scaled & signed), rotateY(), and 2D matrix()", () => {
    const degToMatrix3d = (deg: number, scale = 1) => {
      const rad = (deg * Math.PI) / 180;
      const c = Math.cos(rad) * scale;
      const s = Math.sin(rad) * scale;
      return `matrix3d(${c}, 0, ${-s}, 0, 0, ${scale}, 0, 0, ${s}, 0, ${c}, 0, 0, 0, 0, 1)`;
    };

    expect(parseRotateYDegFromTransform(degToMatrix3d(42, 1.03))).toBeCloseTo(42, 3);
    expect(parseRotateYDegFromTransform(degToMatrix3d(-67.5, 1.02))).toBeCloseTo(-67.5, 3);
    expect(parseRotateYDegFromTransform(degToMatrix3d(0, 1))).toBeCloseTo(0, 3);
    expect(parseRotateYDegFromTransform("rotateY(35.5deg) scale(1.02)")).toBeCloseTo(35.5, 3);
    expect(parseRotateYDegFromTransform("rotateY(-0.5rad)")).toBeCloseTo((-0.5 * 180) / Math.PI, 3);
    expect(parseRotateYDegFromTransform("rotateY(0.25turn)")).toBeCloseTo(90, 3);
    expect(parseRotateYDegFromTransform("matrix(1, 0, 0, 1, 10, 20)")).toBe(0);
    expect(parseRotateYDegFromTransform("none")).toBeNull();
    expect(parseRotateYDegFromTransform("")).toBeNull();

    const el = document.createElement("div");
    el.style.transform = degToMatrix3d(-52, 1.01);
    document.body.appendChild(el);
    try {
      expect(sampleRotateYDeg(el, 0)).toBeCloseTo(-52, 3);
      el.style.transform = "";
      expect(sampleRotateYDeg(el, 15)).toBe(15);
      expect(sampleRotateYDeg(null, 22)).toBe(22);
    } finally {
      el.remove();
    }
  });

  it("samples live 2D translate/scale/rotate from matrices and CSS transform strings", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    try {
      el.style.transform = "translate3d(-120px, 45px, 0) scale(1.06)";
      expect(sampleLiveTranslate2D(el)).toMatchObject({ x: -120, y: 45, scale: 1.06, rotDeg: 0 });

      el.style.transform = "translateX(110px) translateY(-1.5px) rotate(2.4deg) scale(1)";
      const tugged = sampleLiveTranslate2D(el);
      expect(tugged.x).toBeCloseTo(110, 3);
      expect(tugged.y).toBeCloseTo(-1.5, 3);
      expect(tugged.rotDeg).toBeCloseTo(2.4, 3);

      el.style.transform = "matrix(1, 0, 0, 1, 32, -18)";
      expect(sampleLiveTranslate2D(el)).toMatchObject({ x: 32, y: -18, scale: 1, rotDeg: 0 });

      el.style.transform = "none";
      expect(sampleLiveTranslate2D(el, { x: 92, y: -4, rotDeg: 3 })).toEqual({
        x: 92,
        y: -4,
        scale: 1,
        rotDeg: 3,
      });
    } finally {
      el.remove();
    }
  });

  it("samples animation progress and tracked flip pose using computed timing, currentTime, or wall clock", () => {
    const animWithTiming = makeFakeAnim({
      currentTime: 205,
      effect: { getComputedTiming: () => ({ progress: 0.62 }) },
    });
    expect(sampleAnimationProgress(animWithTiming, 0, 410, "ease-in")).toBeCloseTo(0.62, 5);

    const animWithCurrentTime = makeFakeAnim({ currentTime: 205 });
    // t = 0.5 -> ease-in = 0.25, ease-out = 0.75, linear = 0.5
    expect(sampleAnimationProgress(animWithCurrentTime, 0, 410, "ease-in")).toBeCloseTo(0.25, 5);
    expect(sampleAnimationProgress(animWithCurrentTime, 0, 410, "ease-out")).toBeCloseTo(0.75, 5);
    expect(sampleAnimationProgress(animWithCurrentTime, 0, 410, "linear")).toBeCloseTo(0.5, 5);

    const pose = sampleTrackedFlipPose(null, animWithCurrentTime, {
      phase: 1,
      fromDeg: 0,
      toDeg: 89,
      fromScale: 1,
      toScale: 1.03,
      startPerfMs: 0,
      durationMs: 410,
    });
    expect(pose).not.toBeNull();
    expect(pose!.deg).toBeCloseTo(22.25, 3);
    expect(pose!.scale).toBeCloseTo(1.0075, 4);

    // Falls back to live matrix3d when neither computed timing nor positive currentTime is present
    const el = document.createElement("div");
    const rad = (50 * Math.PI) / 180;
    el.style.transform = `matrix3d(${Math.cos(rad)}, 0, ${-Math.sin(rad)}, 0, 0, 1, 0, 0, ${Math.sin(rad)}, 0, ${Math.cos(rad)}, 0, 0, 0, 0, 1)`;
    document.body.appendChild(el);
    try {
      const matrixPose = sampleTrackedFlipPose(el, makeFakeAnim({ currentTime: 0 }), {
        phase: 1,
        fromDeg: 0,
        toDeg: 90,
        fromScale: 1,
        toScale: 1,
        startPerfMs: performance.now(),
        durationMs: 340,
      });
      expect(matrixPose!.deg).toBeCloseTo(50, 2);
    } finally {
      el.remove();
    }
  });

  it("cancelTrackedAnimations preserves CSS animations/transitions by default and honors exclude & trackedOnly", () => {
    const waapi1 = makeFakeAnim();
    const waapi2 = makeFakeAnim();
    const cssAnim = makeFakeAnim({ animationName: "floatingPuckSlideOut" });
    const cssTrans = makeFakeAnim({ transitionProperty: "transform" });

    expect(isCssAnimation(waapi1)).toBe(false);
    expect(isCssAnimation(cssAnim)).toBe(true);
    expect(isCssAnimation(cssTrans)).toBe(true);

    const el = document.createElement("div");
    const getAnimations = vi.fn(() => [waapi1, waapi2, cssAnim, cssTrans]);
    el.getAnimations = getAnimations;

    // Default: cancels only imperative WAAPI animations except excluded handle
    cancelTrackedAnimations(el, { exclude: waapi2 });
    expect(waapi1.cancel).toHaveBeenCalledTimes(1);
    expect(waapi2.cancel).not.toHaveBeenCalled();
    expect(cssAnim.cancel).not.toHaveBeenCalled();
    expect(cssTrans.cancel).not.toHaveBeenCalled();

    // trackedOnly: never calls el.getAnimations()
    getAnimations.mockClear();
    const trackedA = makeFakeAnim();
    const trackedB = makeFakeAnim();
    cancelTrackedAnimations(el, { trackedOnly: [trackedA, trackedB], exclude: trackedB });
    expect(getAnimations).not.toHaveBeenCalled();
    expect(trackedA.cancel).toHaveBeenCalledTimes(1);
    expect(trackedB.cancel).not.toHaveBeenCalled();

    // includeCssAnimations: true opts in to cancelling CSS animations
    cancelTrackedAnimations(el, { includeCssAnimations: true, exclude: new Set([waapi2]) });
    expect(cssAnim.cancel).toHaveBeenCalledTimes(1);
    expect(cssTrans.cancel).toHaveBeenCalledTimes(1);
    expect(waapi2.cancel).not.toHaveBeenCalled();
  });

  it("commitAndCancelAnimations commits live styles BEFORE cancelling and tolerates throwing commitStyles()", () => {
    const el = document.createElement("div");
    el.style.transform = "translate3d(40px, 0px, 0)";
    el.style.opacity = "0.7";
    document.body.appendChild(el);

    const order: string[] = [];
    const oldAnim = makeFakeAnim({
      commitStyles: vi.fn(() => {
        order.push("commitStyles");
        throw new Error("InvalidStateError");
      }),
      cancel: vi.fn(() => {
        order.push(`cancel:${el.style.transform}:${el.style.opacity}`);
      }),
    });
    const cssAnim = makeFakeAnim({ animationName: "spin" });
    el.getAnimations = () => [oldAnim, cssAnim];

    try {
      const live = commitAndCancelAnimations(el, {
        commitTransform: "translate3d(40px, 0px, 0)",
        commitOpacity: true,
        useCommitStyles: true,
      });
      expect(live).toEqual({ transform: "translate3d(40px, 0px, 0)", opacity: 0.7 });
      expect(order).toEqual(["commitStyles", "cancel:translate3d(40px, 0px, 0):0.7"]);
      expect(cssAnim.cancel).not.toHaveBeenCalled();
    } finally {
      el.remove();
    }
  });

  it("handoffFromLivePose starts replacement animation BEFORE cancelling superseded animations and preserves CSS animations", () => {
    const el = document.createElement("div");
    el.style.transform = "rotateY(45deg)";
    document.body.appendChild(el);

    const events: string[] = [];
    const prevAnim = makeFakeAnim({
      cancel: vi.fn(() => events.push("cancel:prev")),
    });
    const otherWaapi = makeFakeAnim({
      cancel: vi.fn(() => events.push("cancel:other")),
    });
    const cssSpin = makeFakeAnim({
      animationName: "spin",
      cancel: vi.fn(() => events.push("cancel:css")),
    });
    const nextAnim = makeFakeAnim();

    el.getAnimations = () => [prevAnim, otherWaapi, cssSpin, nextAnim];
    el.animate = vi.fn(() => {
      events.push("start:next");
      return nextAnim;
    }) as unknown as typeof el.animate;

    try {
      const res = handoffFromLivePose(
        el,
        (live) => [{ transform: live.transform }, { transform: "rotateY(0deg)" }],
        { duration: 200, fill: "forwards" },
        { prevAnim },
      );
      expect(res).toBe(nextAnim);
      expect(events).toEqual(["start:next", "cancel:prev", "cancel:other"]);
      expect(cssSpin.cancel).not.toHaveBeenCalled();
      expect(el.animate).toHaveBeenCalledWith(
        [{ transform: "rotateY(45deg)" }, { transform: "rotateY(0deg)" }],
        { duration: 200, fill: "forwards" },
      );

      // trackedOnly: true never calls el.getAnimations()
      const getAnimsSpy = vi.fn(() => [otherWaapi, cssSpin]);
      el.getAnimations = getAnimsSpy;
      const prev2 = makeFakeAnim();
      handoffFromLivePose(
        el,
        [{ transform: "rotateY(20deg)" }, { transform: "rotateY(90deg)" }],
        { duration: 150 },
        { prevAnim: prev2, trackedOnly: true },
      );
      expect(getAnimsSpy).not.toHaveBeenCalled();
      expect(prev2.cancel).toHaveBeenCalledTimes(1);
    } finally {
      el.remove();
    }
  });

  it("handoffFromLivePose commits final keyframe and calls onFinish cleanly when Element.animate is unavailable", () => {
    const el = document.createElement("div");
    const prevAnim = makeFakeAnim();
    const onFinish = vi.fn();
    Object.defineProperty(el, "animate", { value: undefined, configurable: true });

    const res = handoffFromLivePose(
      el,
      [
        { transform: "scaleX(1)", opacity: 1 },
        { transform: "scaleX(0)", opacity: 0 },
      ],
      { duration: 200 },
      { prevAnim, trackedOnly: true, onFinish },
    );
    expect(res).toBeNull();
    expect(prevAnim.cancel).toHaveBeenCalledTimes(1);
    expect(el.style.transform).toBe("scaleX(0)");
    expect(el.style.opacity).toBe("0");
    expect(onFinish).toHaveBeenCalledTimes(1);
  });
});
