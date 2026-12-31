import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __LIQUID_SIM_INTERNALS,
  acquireLiquidSim,
  flipLiquidSim,
  pushLiquidMotion,
  renderStaticLiquidFrame,
  resetLiquidSimRegistry,
} from "../lib/liquidSim";
import type { VinylDiscSpec } from "../lib/vinylPressing";

const CLEAR_WHITE_DISC: VinylDiscSpec = {
  label: "Clear With White Liquid Filled",
  finish: "liquid",
  base: "#c4c9cf",
  secondary: "#f5f6f8",
  tertiary: "#ffffff",
  labelColor: "#d4b47c",
};

const MAGENTA_BLUE_DISC: VinylDiscSpec = {
  label: "Magenta Transparent, Blue Liquid Filled",
  finish: "liquid",
  base: "#a83878",
  secondary: "#2d5f94",
  tertiary: "#72a8db",
  labelColor: "#9cb89c",
};

const F1_OIL_DISC: VinylDiscSpec = {
  label: "Clear With Black Liquid Fill (Oil Effect)",
  finish: "liquid",
  base: "#c4c9cf",
  secondary: "#121418",
  tertiary: "#3e4552",
  labelColor: "#c98e7c",
};

const DARK_NO_LABEL_OIL_DISC: VinylDiscSpec = {
  label: "Custom Liquid",
  finish: "liquid",
  base: "#c4c9cf",
  secondary: "#0f1115",
  labelColor: "#c89648",
};

function makeMockCanvasCtx() {
  const createdCanvases: HTMLCanvasElement[] = [];
  const createdImageData = {
    data: new Uint8ClampedArray(192 * 192 * 4),
    width: 192,
    height: 192,
  };
  const offscreenCtx = {
    createImageData: vi.fn(() => createdImageData),
    putImageData: vi.fn(),
  };
  const origCreate = document.createElement.bind(document);
  const createSpy = vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    const el = origCreate(tag);
    if (tag.toLowerCase() === "canvas") {
      createdCanvases.push(el as HTMLCanvasElement);
      vi.spyOn(el as HTMLCanvasElement, "getContext").mockReturnValue(
        offscreenCtx as unknown as CanvasRenderingContext2D,
      );
    }
    return el;
  });

  const targetCtx = {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    clip: vi.fn(),
    stroke: vi.fn(),
    drawImage: vi.fn(),
    createLinearGradient: vi.fn(() => ({
      addColorStop: vi.fn(),
    })),
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
    strokeStyle: "",
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;

  return { targetCtx, offscreenCtx, createdImageData, createdCanvases, createSpy };
}

function centerOfMass(seed: string): { cx: number; cy: number; count: number } {
  const p = __LIQUID_SIM_INTERNALS.getParticles(seed);
  if (!p) throw new Error(`missing sim for seed ${seed}`);
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < p.x.length; i++) {
    sx += p.x[i];
    sy += p.y[i];
  }
  return { cx: sx / p.x.length, cy: sy / p.x.length, count: p.x.length };
}

describe("liquidSim", () => {
  beforeEach(() => {
    resetLiquidSimRegistry();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetLiquidSimRegistry();
  });

  it("keeps all particles strictly contained inside the annular chamber", () => {
    const handle = acquireLiquidSim("containment-seed", CLEAR_WHITE_DISC);
    for (let i = 0; i < 240; i++) {
      handle.step(1 / 60);
    }
    const p = __LIQUID_SIM_INTERNALS.getParticles("containment-seed")!;
    expect(p.x.length).toBe(__LIQUID_SIM_INTERNALS.LIQUID_PARTICLE_COUNT);
    for (let i = 0; i < p.x.length; i++) {
      const r = Math.hypot(p.x[i], p.y[i]);
      expect(Number.isFinite(p.x[i])).toBe(true);
      expect(Number.isFinite(p.y[i])).toBe(true);
      expect(r).toBeGreaterThanOrEqual(__LIQUID_SIM_INTERNALS.R_PARTICLE_MIN - 1e-4);
      expect(r).toBeLessThanOrEqual(__LIQUID_SIM_INTERNALS.R_PARTICLE_MAX + 1e-4);
    }
    handle.release();
  });

  it("survives extreme drag acceleration impulses and NaN inputs with zero NaN state", () => {
    const handle = acquireLiquidSim("impulse-seed", MAGENTA_BLUE_DISC);
    handle.applyMotion({
      discAccelX: 1e7,
      discAccelY: -1e7,
      tiltDeg: 720,
      kickX: 999,
      kickY: -999,
    });
    handle.step(0.05);
    handle.applyMotion({
      discAccelX: Number.NaN,
      discAccelY: Number.POSITIVE_INFINITY,
      tiltDeg: Number.NaN,
      kickX: Number.NaN,
      kickY: Number.NEGATIVE_INFINITY,
    });
    handle.step(1 / 30);

    for (let i = 0; i < 60; i++) {
      handle.applyMotion({
        discAccelX: i % 2 === 0 ? 5000 : -5000,
        discAccelY: i % 3 === 0 ? 5000 : -5000,
      });
      handle.step(1 / 60);
    }

    const p = __LIQUID_SIM_INTERNALS.getParticles("impulse-seed")!;
    for (let i = 0; i < p.x.length; i++) {
      expect(Number.isFinite(p.x[i])).toBe(true);
      expect(Number.isFinite(p.y[i])).toBe(true);
      const r = Math.hypot(p.x[i], p.y[i]);
      expect(r).toBeGreaterThanOrEqual(__LIQUID_SIM_INTERNALS.R_PARTICLE_MIN - 1e-4);
      expect(r).toBeLessThanOrEqual(__LIQUID_SIM_INTERNALS.R_PARTICLE_MAX + 1e-4);
    }
    handle.release();
  });

  it("settles downward under gravity and climbs asymmetrically up the left wall under clockwise spin", () => {
    const handle = acquireLiquidSim("spin-climb-seed", CLEAR_WHITE_DISC);
    // Run ~2.5s of turntable spin: gravity pulls into bottom half (cy > 0), clockwise drag lifts left wall (cx < 0).
    for (let i = 0; i < 150; i++) {
      handle.step(1 / 60);
    }
    const com = centerOfMass("spin-climb-seed");
    expect(com.cy).toBeGreaterThan(0.15);
    expect(com.cx).toBeLessThan(-0.08);

    // Confirm high particles climbed above the center horizontal axis on the left side
    // and the radial distribution stays comfortably inside the annular chamber (not plastered to the outer rim).
    const p = __LIQUID_SIM_INTERNALS.getParticles("spin-climb-seed")!;
    let highLeftCount = 0;
    const radii: number[] = [];
    for (let i = 0; i < p.x.length; i++) {
      if (p.x[i] < -0.15 && p.y[i] < -0.12) {
        highLeftCount++;
      }
      radii.push(Math.hypot(p.x[i], p.y[i]));
    }
    expect(highLeftCount).toBeGreaterThan(6);
    radii.sort((a, b) => a - b);
    const meanRadius = radii.reduce((sum, r) => sum + r, 0) / radii.length;
    const medianRadius = radii[Math.floor(radii.length / 2)];
    expect(meanRadius).toBeGreaterThan(__LIQUID_SIM_INTERNALS.R_PARTICLE_MIN + 0.1);
    expect(meanRadius).toBeLessThan(__LIQUID_SIM_INTERNALS.R_PARTICLE_MAX - 0.1);
    expect(medianRadius).toBeLessThan(__LIQUID_SIM_INTERNALS.R_PARTICLE_MAX - 0.08);
    handle.release();
  });

  it("sloshes opposite to rightward disc acceleration via pushLiquidMotion", () => {
    const baseSeed = "slosh-base";
    const pushSeed = "slosh-pushed";
    const hBase = acquireLiquidSim(baseSeed, MAGENTA_BLUE_DISC);
    const hPush = acquireLiquidSim(pushSeed, MAGENTA_BLUE_DISC);

    for (let i = 0; i < 40; i++) {
      hBase.step(1 / 60);
      hPush.step(1 / 60);
    }
    // Strong rightward disc acceleration pushes liquid inertia left (-x).
    for (let i = 0; i < 12; i++) {
      pushLiquidMotion(pushSeed, { discAccelX: 22, discAccelY: 0 });
      hBase.step(1 / 60);
      hPush.step(1 / 60);
    }

    const comBase = centerOfMass(baseSeed);
    const comPush = centerOfMass(pushSeed);
    expect(comPush.cx).toBeLessThan(comBase.cx - 0.12);

    hBase.release();
    hPush.release();
  });

  it("uses the unified cohesive pocket physics across all liquid pressings", () => {
    const hClear = acquireLiquidSim("mode-clear", CLEAR_WHITE_DISC);
    const hGta = acquireLiquidSim("mode-gta", MAGENTA_BLUE_DISC);
    const hOilLabel = acquireLiquidSim("mode-oil-label", F1_OIL_DISC);
    const hOilDark = acquireLiquidSim("mode-oil-dark", DARK_NO_LABEL_OIL_DISC);

    expect(__LIQUID_SIM_INTERNALS.getParticles("mode-clear")!.x.length).toBe(
      __LIQUID_SIM_INTERNALS.LIQUID_PARTICLE_COUNT,
    );
    expect(__LIQUID_SIM_INTERNALS.getParticles("mode-gta")!.x.length).toBe(
      __LIQUID_SIM_INTERNALS.LIQUID_PARTICLE_COUNT,
    );
    expect(__LIQUID_SIM_INTERNALS.getParticles("mode-oil-label")!.x.length).toBe(
      __LIQUID_SIM_INTERNALS.LIQUID_PARTICLE_COUNT,
    );
    expect(__LIQUID_SIM_INTERNALS.getParticles("mode-oil-dark")!.x.length).toBe(
      __LIQUID_SIM_INTERNALS.LIQUID_PARTICLE_COUNT,
    );

    hClear.release();
    hGta.release();
    hOilLabel.release();
    hOilDark.release();

    // Stepping different pressings from identical seeds produces identical particle trajectories.
    resetLiquidSimRegistry();
    const sharedSeed = "unified-determinism-seed";
    const hGtaRun = acquireLiquidSim(sharedSeed, MAGENTA_BLUE_DISC);
    for (let i = 0; i < 90; i++) {
      hGtaRun.step(1 / 60);
    }
    const gtaParticles = __LIQUID_SIM_INTERNALS.getParticles(sharedSeed)!;
    const gtaX = Array.from(gtaParticles.x);
    const gtaY = Array.from(gtaParticles.y);
    hGtaRun.release();

    resetLiquidSimRegistry();
    const hF1Run = acquireLiquidSim(sharedSeed, F1_OIL_DISC);
    for (let i = 0; i < 90; i++) {
      hF1Run.step(1 / 60);
    }
    const f1Particles = __LIQUID_SIM_INTERNALS.getParticles(sharedSeed)!;
    expect(Array.from(f1Particles.x)).toEqual(gtaX);
    expect(Array.from(f1Particles.y)).toEqual(gtaY);
    hF1Run.release();
  });

  it("preserves live particle state across release and re-acquire within grace period, including disc color updates", () => {
    vi.useFakeTimers();
    const seed = "registry-handoff";
    const h1 = acquireLiquidSim(seed, CLEAR_WHITE_DISC);
    for (let i = 0; i < 90; i++) {
      h1.step(1 / 60);
    }
    const before = __LIQUID_SIM_INTERNALS.getParticles(seed)!;
    const xSnap = Array.from(before.x);
    const ySnap = Array.from(before.y);

    // Double release should be safe and only drop refCount once.
    h1.release();
    h1.release();

    // Within 400ms grace period, acquiring again with a different disc palette resumes the exact same state.
    vi.advanceTimersByTime(150);
    expect(__LIQUID_SIM_INTERNALS.getRegistrySize()).toBe(1);
    const h2 = acquireLiquidSim(seed, F1_OIL_DISC);
    const after = __LIQUID_SIM_INTERNALS.getParticles(seed)!;
    expect(Array.from(after.x)).toEqual(xSnap);
    expect(Array.from(after.y)).toEqual(ySnap);

    // Release and let grace period expire -> registry entry cleaned up.
    h2.release();
    vi.advanceTimersByTime(__LIQUID_SIM_INTERNALS.GRACE_PERIOD_MS + 10);
    expect(__LIQUID_SIM_INTERNALS.getRegistrySize()).toBe(0);
  });

  it("renders static reduced-motion frames deterministically without polluting live registry and disposes offscreen canvas", () => {
    const { targetCtx, offscreenCtx, createdImageData, createdCanvases } = makeMockCanvasCtx();
    renderStaticLiquidFrame(targetCtx, 320, "static-seed", F1_OIL_DISC);

    expect(__LIQUID_SIM_INTERNALS.getRegistrySize()).toBe(0);
    expect(offscreenCtx.putImageData).toHaveBeenCalledTimes(1);
    expect(targetCtx.drawImage).toHaveBeenCalledTimes(1);
    expect(createdCanvases[0].width).toBe(0);
    expect(createdCanvases[0].height).toBe(0);

    // Verify annular pixels received non-zero alpha while center label stayed transparent.
    const centerIdx = (96 * 192 + 96) * 4 + 3;
    const rimIdx = (172 * 192 + 96) * 4 + 3;
    expect(createdImageData.data[centerIdx]).toBe(0);
    expect(createdImageData.data[rimIdx]).toBeGreaterThan(0);

    // Ensure repeated calls produce identical pixel output.
    const firstSnap = Uint8ClampedArray.from(createdImageData.data);
    renderStaticLiquidFrame(targetCtx, 320, "static-seed", F1_OIL_DISC);
    expect(createdImageData.data).toEqual(firstSnap);
  });

  it("updates tilt gravity direction cleanly", () => {
    const hLeft = acquireLiquidSim("tilt-left", CLEAR_WHITE_DISC);
    const hRight = acquireLiquidSim("tilt-right", CLEAR_WHITE_DISC);
    hLeft.applyMotion({ discAccelX: 0, discAccelY: 0, tiltDeg: -40 });
    hRight.applyMotion({ discAccelX: 0, discAccelY: 0, tiltDeg: 40 });
    for (let i = 0; i < 80; i++) {
      hLeft.step(1 / 60);
      hRight.step(1 / 60);
    }
    const comLeft = centerOfMass("tilt-left");
    const comRight = centerOfMass("tilt-right");
    expect(comRight.cx).toBeGreaterThan(comLeft.cx + 0.15);
    hLeft.release();
    hRight.release();
  });

  it("flips liquid particles horizontally across the Y-axis and tumbles back under gravity", () => {
    const seed = "flip-mirror-seed";
    const handle = acquireLiquidSim(seed, MAGENTA_BLUE_DISC);
    for (let i = 0; i < 150; i++) {
      handle.step(1 / 60);
    }
    const comBefore = centerOfMass(seed);
    expect(comBefore.cx).toBeLessThan(-0.2);

    flipLiquidSim(seed, 1);

    const comAfter = centerOfMass(seed);
    expect(Math.abs(comAfter.cx + comBefore.cx)).toBeLessThan(1e-4);
    expect(comAfter.cx).toBeGreaterThan(0.2);
    expect(Math.abs(comAfter.cy - comBefore.cy)).toBeLessThan(1e-4);

    const p = __LIQUID_SIM_INTERNALS.getParticles(seed)!;
    for (let i = 0; i < p.x.length; i++) {
      const r = Math.hypot(p.x[i], p.y[i]);
      expect(Number.isFinite(p.x[i])).toBe(true);
      expect(Number.isFinite(p.y[i])).toBe(true);
      expect(r).toBeGreaterThanOrEqual(__LIQUID_SIM_INTERNALS.R_PARTICLE_MIN - 1e-4);
      expect(r).toBeLessThanOrEqual(__LIQUID_SIM_INTERNALS.R_PARTICLE_MAX + 1e-4);
    }

    for (let i = 0; i < 180; i++) {
      handle.step(1 / 60);
    }
    const comSettled = centerOfMass(seed);
    expect(comSettled.cx).toBeLessThan(-0.1);
    expect(comSettled.cy).toBeGreaterThan(0.1);
    handle.release();
  });

  it("mirrors static reduced-motion liquid alpha horizontally when mirrorX is true", () => {
    const { targetCtx, createdImageData } = makeMockCanvasCtx();
    renderStaticLiquidFrame(targetCtx, 320, "static-mirror-seed", MAGENTA_BLUE_DISC, false);
    const unmirrored = Uint8ClampedArray.from(createdImageData.data);

    renderStaticLiquidFrame(targetCtx, 320, "static-mirror-seed", MAGENTA_BLUE_DISC, true);
    const mirrored = Uint8ClampedArray.from(createdImageData.data);

    // Compare mirrored alpha values across the annular chamber (horizontal reflection x -> 191 - x)
    // and verify the opaque liquid mass centroid reflects cleanly across the Y-axis.
    let diffFromSelf = 0;
    let maxMirrorDelta = 0;
    let uSum = 0;
    let uCx = 0;
    let uCy = 0;
    let mSum = 0;
    let mCx = 0;
    let mCy = 0;
    for (let gy = 0; gy < 192; gy++) {
      for (let gx = 0; gx < 192; gx++) {
        const aIdx = (gy * 192 + gx) * 4 + 3;
        const mIdx = (gy * 192 + (191 - gx)) * 4 + 3;
        const ua = unmirrored[aIdx];
        const ma = mirrored[aIdx];
        diffFromSelf += Math.abs(ua - ma);
        const delta = Math.abs(ua - mirrored[mIdx]);
        if (delta > maxMirrorDelta) maxMirrorDelta = delta;
        if (ua > 180) {
          uSum += ua;
          uCx += (gx - 95.5) * ua;
          uCy += (gy - 95.5) * ua;
        }
        if (ma > 180) {
          mSum += ma;
          mCx += (gx - 95.5) * ma;
          mCy += (gy - 95.5) * ma;
        }
      }
    }
    expect(diffFromSelf).toBeGreaterThan(1000);
    // Frosted acrylic chamber diagonal sheen is fixed in screen space while the liquid mass mirrors horizontally.
    expect(maxMirrorDelta).toBeLessThanOrEqual(30);
    expect(uSum).toBeGreaterThan(0);
    expect(mSum).toBeGreaterThan(0);
    expect(Math.abs(mCx / mSum + uCx / uSum)).toBeLessThan(0.5);
    expect(Math.abs(mCy / mSum - uCy / uSum)).toBeLessThan(0.5);
  });

  it("deduplicates physics steps per rAF frame across multiple handles sharing a seed", () => {
    const sharedSeed = "shared-dedupe-seed";
    const hA = acquireLiquidSim(sharedSeed, MAGENTA_BLUE_DISC);
    const hB = acquireLiquidSim(sharedSeed, MAGENTA_BLUE_DISC);

    for (let f = 0; f < 60; f++) {
      const now = 1000 + f * 16;
      hA.stepAt(now, 1 / 60);
      hB.stepAt(now + 1.5, 1 / 60);
    }
    const pShared = __LIQUID_SIM_INTERNALS.getParticles(sharedSeed)!;
    const sharedX = Array.from(pShared.x);
    const sharedY = Array.from(pShared.y);
    hA.release();
    hB.release();

    resetLiquidSimRegistry();
    const hSingle = acquireLiquidSim(sharedSeed, MAGENTA_BLUE_DISC);
    for (let f = 0; f < 60; f++) {
      hSingle.stepAt(1000 + f * 16, 1 / 60);
    }
    const pSingle = __LIQUID_SIM_INTERNALS.getParticles(sharedSeed)!;
    expect(sharedX).toEqual(Array.from(pSingle.x));
    expect(sharedY).toEqual(Array.from(pSingle.y));
    hSingle.release();
  });

  it("caps idle frame intervals, settles to sleep after calm period, and wakes immediately on pushLiquidMotion or flipLiquidSim", () => {
    const seed = "idle-sleep-wake-seed";
    const handle = acquireLiquidSim(seed, MAGENTA_BLUE_DISC);
    const onWake = vi.fn();
    const unsub = handle.subscribeWake(onWake);

    // Initially active (60fps window)
    expect(handle.getTargetFrameIntervalMs()).toBe(__LIQUID_SIM_INTERNALS.FRAME_INTERVAL_ACTIVE_MS);
    expect(handle.isIdleSettled()).toBe(false);

    // Advance past active window (~1.5s) -> <= 30fps idle interval
    for (let i = 0; i < 90; i++) {
      handle.step(1 / 60);
    }
    expect(handle.getTargetFrameIntervalMs()).toBeGreaterThanOrEqual(33);
    expect(handle.isIdleSettled()).toBe(false);
    expect(handle.getKineticEnergy()).toBeGreaterThanOrEqual(0);

    // Advance past sleep window (~6s total) -> enters idle sleep
    for (let i = 0; i < 280; i++) {
      handle.step(1 / 60);
    }
    expect(handle.isIdleSettled()).toBe(true);
    expect(handle.getTargetFrameIntervalMs()).toBeGreaterThanOrEqual(66);

    // pushLiquidMotion wakes immediately back into 60fps active window
    pushLiquidMotion(seed, { discAccelX: 4, discAccelY: 0, kickX: 0.4 });
    expect(onWake).toHaveBeenCalledTimes(1);
    expect(handle.isIdleSettled()).toBe(false);
    expect(handle.getTargetFrameIntervalMs()).toBe(__LIQUID_SIM_INTERNALS.FRAME_INTERVAL_ACTIVE_MS);

    // Settle again (decay + 5.5s calm window), then verify flipLiquidSim wakes immediately too
    for (let i = 0; i < 460; i++) {
      handle.step(1 / 60);
    }
    expect(handle.isIdleSettled()).toBe(true);
    flipLiquidSim(seed, 1, true);
    expect(onWake).toHaveBeenCalledTimes(2);
    expect(handle.isIdleSettled()).toBe(false);

    unsub();
    handle.release();
  });
});
