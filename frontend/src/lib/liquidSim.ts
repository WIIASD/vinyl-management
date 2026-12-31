import type { VinylDiscSpec } from "./vinylPressing";

export interface LiquidMotionInput {
  discAccelX: number;
  discAccelY: number;
  tiltDeg?: number;
  kickX?: number;
  kickY?: number;
}

export interface LiquidSimHandle {
  readonly seed: string;
  step(dtSec: number): void;
  stepAt(frameNowMs: number, dtSec: number): void;
  render(ctx: CanvasRenderingContext2D, size: number): void;
  applyMotion(input: LiquidMotionInput): void;
  getKineticEnergy(): number;
  getTargetFrameIntervalMs(): number;
  isIdleSettled(): boolean;
  wake(): void;
  subscribeWake(cb: () => void): () => void;
  release(): void;
}

// Annular chamber bounds in normalized [-1, 1] disc coordinates.
const R_IN = 0.345;
const R_OUT = 0.938;
const WALL_PAD = 0.018;
const R_PARTICLE_MIN = R_IN + WALL_PAD;
const R_PARTICLE_MAX = R_OUT - WALL_PAD;

// Spatial hash grid (12x12 covers [-1, 1] with cell width 0.1667 >= H).
const GRID_DIM = 12;
const GRID_CELLS = GRID_DIM * GRID_DIM;
const H = 0.166;
const H2 = H * H;
const INV_H = 1 / H;

// Simulation limits and timing.
const MAX_DT = 0.033;
const SUBSTEPS = 2;
const MAX_SPEED = 4.2;
const MAX_INERTIAL_ACCEL = 24;
const MAX_KICK = 5.5;
const GRACE_PERIOD_MS = 400;
const ACTIVE_WINDOW_SEC = 1.2;
const IDLE_SLOW_AFTER_SEC = 3.5;
const IDLE_SLEEP_AFTER_SEC = 5.5;
const FRAME_INTERVAL_ACTIVE_MS = 16;
const FRAME_INTERVAL_IDLE_MS = 33.3;
const FRAME_INTERVAL_CALM_MS = 66.7;

// Particle count for unified cohesive liquid pocket simulation.
const LIQUID_PARTICLE_COUNT = 115;

// Metaball rasterizer grid (offscreen typed-array field upscaled onto target canvas).
const FIELD_RES = 192;
const FIELD_PIXELS = FIELD_RES * FIELD_RES;
const KERNEL_LUT_SIZE = 256;
const KERNEL_RADIUS_NORM = 0.152;
const FIELD_THRESHOLD = 0.94;

interface RGB {
  r: number;
  g: number;
  b: number;
}

interface SimPalette {
  shell: RGB;
  liquid: RGB;
  sheen: RGB;
  isClearShell: boolean;
  isDarkLiquid: boolean;
  isLightLiquid: boolean;
}

interface LiquidParams {
  count: number;
  gravity: number;
  omega: number;
  plateDrag: number;
  rimDragBoost: number;
  restDensity: number;
  stiffness: number;
  nearStiffness: number;
  cohesion: number;
  viscosityLin: number;
  viscosityQuad: number;
  kernelRadius: number;
  threshold: number;
}

interface GridCache {
  res: number;
  mask: Uint8Array;
  edgeAlpha: Float32Array;
  chamberShade: Float32Array;
  rimShade: Float32Array;
}

const LIQUID_PARAMS: LiquidParams = {
  count: LIQUID_PARTICLE_COUNT,
  gravity: 1.95,
  omega: 1.18,
  plateDrag: 1.62,
  rimDragBoost: 1.16,
  restDensity: 0.98,
  stiffness: 170,
  nearStiffness: 240,
  cohesion: 3.25,
  viscosityLin: 1.18,
  viscosityQuad: 0.58,
  kernelRadius: KERNEL_RADIUS_NORM,
  threshold: FIELD_THRESHOLD,
};

// Precomputed C2-smooth Wyvill-like falloff: (1 - u)^3 where u = d^2 / R^2.
const KERNEL_LUT = new Float32Array(KERNEL_LUT_SIZE + 1);
for (let i = 0; i <= KERNEL_LUT_SIZE; i++) {
  const u = i / KERNEL_LUT_SIZE;
  const t = 1 - u;
  KERNEL_LUT[i] = t * t * t;
}

let cachedGrid: GridCache | null = null;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function parseHexRgb(hex: string, fallback: RGB): RGB {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return { r, g, b };
    }
    return fallback;
  }
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return { r, g, b };
    }
  }
  return fallback;
}

function rgbLuminance(c: RGB): number {
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}

function rgbSaturation(c: RGB): number {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  return max === 0 ? 0 : (max - min) / max;
}

function buildPalette(disc: VinylDiscSpec): SimPalette {
  const shell = parseHexRgb(disc.base, { r: 196, g: 201, b: 207 });
  const liquid = parseHexRgb(disc.secondary, { r: 45, g: 95, b: 148 });
  const sheen = disc.tertiary
    ? parseHexRgb(disc.tertiary, {
        r: Math.min(255, Math.round(liquid.r + (255 - liquid.r) * 0.45)),
        g: Math.min(255, Math.round(liquid.g + (255 - liquid.g) * 0.45)),
        b: Math.min(255, Math.round(liquid.b + (255 - liquid.b) * 0.45)),
      })
    : {
        r: Math.min(255, Math.round(liquid.r + (255 - liquid.r) * 0.48)),
        g: Math.min(255, Math.round(liquid.g + (255 - liquid.g) * 0.48)),
        b: Math.min(255, Math.round(liquid.b + (255 - liquid.b) * 0.48)),
      };
  const shellLum = rgbLuminance(shell);
  const shellSat = rgbSaturation(shell);
  const liquidLum = rgbLuminance(liquid);
  return {
    shell,
    liquid,
    sheen,
    isClearShell: shellLum > 0.68 && shellSat < 0.14,
    isDarkLiquid: liquidLum < 0.2,
    isLightLiquid: liquidLum > 0.78,
  };
}

function makeRng(seedStr: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  if (h === 0) h = 0x9e3779b9;
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return (h >>> 0) / 4294967296;
  };
}

function getGridCache(): GridCache {
  if (cachedGrid && cachedGrid.res === FIELD_RES) return cachedGrid;
  const mask = new Uint8Array(FIELD_PIXELS);
  const edgeAlpha = new Float32Array(FIELD_PIXELS);
  const chamberShade = new Float32Array(FIELD_PIXELS);
  const rimShade = new Float32Array(FIELD_PIXELS);

  const half = FIELD_RES * 0.5;
  const invHalf = 1 / half;
  const aa = 2.0 * invHalf;

  for (let gy = 0; gy < FIELD_RES; gy++) {
    const y = (gy + 0.5 - half) * invHalf;
    const row = gy * FIELD_RES;
    for (let gx = 0; gx < FIELD_RES; gx++) {
      const x = (gx + 0.5 - half) * invHalf;
      const r = Math.hypot(x, y);
      const idx = row + gx;

      const inInner = smoothstep(R_IN - aa, R_IN + aa * 0.35, r);
      const inOuter = 1 - smoothstep(R_OUT - aa * 0.35, R_OUT + aa, r);
      const cov = inInner * inOuter;
      if (cov > 0.002) {
        mask[idx] = 1;
        edgeAlpha[idx] = cov;

        // Smooth frosted acrylic reflection bands + radial wall refraction (zero Nyquist moire).
        const diag1 = Math.max(0, 1 - Math.abs(x * 0.72 + y * 0.69 + 0.14) * 1.38);
        const diag2 = Math.max(0, 1 - Math.abs(x * 0.54 - y * 0.84) * 1.9);
        const innerWell = Math.exp(-Math.max(0, r - R_IN) * 20);
        const outerWall = Math.exp(-Math.max(0, R_OUT - r) * 18);
        chamberShade[idx] = diag1 * diag1 * 0.38 + diag2 * diag2 * 0.14;
        rimShade[idx] = Math.max(innerWell * 0.68, outerWall * 0.84);
      }
    }
  }

  cachedGrid = {
    res: FIELD_RES,
    mask,
    edgeAlpha,
    chamberShade,
    rimShade,
  };
  return cachedGrid;
}

class LiquidSimCore {
  readonly seed: string;
  readonly count: number;

  private params: LiquidParams;
  private palette: SimPalette;
  private colorSig: string;

  // Particle state (SoA typed arrays for cache-friendly zero-GC steps).
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  private readonly xPrev: Float32Array;
  private readonly yPrev: Float32Array;

  // Spatial hash linked list.
  private readonly cellHead = new Int32Array(GRID_CELLS);
  private readonly next: Int32Array;

  // Pre-allocated neighbor scratch for DDR pass per particle (no heap allocs).
  private readonly neighIdx = new Int32Array(96);
  private readonly neighQ = new Float32Array(96);
  private readonly neighDx = new Float32Array(96);
  private readonly neighDy = new Float32Array(96);

  // Dynamic external forces / drag inertia.
  private tiltRad = 0;
  private extAccelX = 0;
  private extAccelY = 0;
  private pendingKickX = 0;
  private pendingKickY = 0;
  private simTime = 0;
  private quietSimSec = 0;
  private lastStepNow = Number.NEGATIVE_INFINITY;
  private fieldDirty = true;
  private readonly wakeListeners = new Set<() => void>();

  // Offscreen metaball rasterizer buffers (lazily created only when rendering).
  private readonly field = new Float32Array(FIELD_PIXELS);
  private offscreenCanvas: HTMLCanvasElement | null = null;
  private offscreenCtx: CanvasRenderingContext2D | null = null;
  private imageData: ImageData | null = null;
  private bufferUnavailable = false;

  constructor(seed: string, disc: VinylDiscSpec) {
    this.seed = seed;
    this.params = LIQUID_PARAMS;
    this.count = this.params.count;
    this.palette = buildPalette(disc);
    this.colorSig = this.makeColorSig(disc);

    this.x = new Float32Array(this.count);
    this.y = new Float32Array(this.count);
    this.vx = new Float32Array(this.count);
    this.vy = new Float32Array(this.count);
    this.xPrev = new Float32Array(this.count);
    this.yPrev = new Float32Array(this.count);
    this.next = new Int32Array(this.count);

    this.seedParticles();
  }

  private makeColorSig(disc: VinylDiscSpec): string {
    return `${disc.base}|${disc.secondary}|${disc.tertiary ?? ""}`;
  }

  updateDiscColors(disc: VinylDiscSpec): void {
    const sig = this.makeColorSig(disc);
    if (sig !== this.colorSig) {
      this.colorSig = sig;
      this.palette = buildPalette(disc);
      this.fieldDirty = true;
    }
  }

  private seedParticles(): void {
    const rng = makeRng(this.seed);
    this.seedLiquidPockets(rng);
  }

  private seedLiquidPockets(rng: () => number): void {
    // 4 organic separated liquid pockets around the chamber so blobs stretch, split, and merge.
    const baseRot = (rng() - 0.5) * 0.45;
    const pockets = [
      { share: 0.38, aCenter: Math.PI * 0.56 + baseRot, aSpan: 0.86, rLo: 0.48, rHi: 0.90 },
      { share: 0.28, aCenter: Math.PI * 1.12 + baseRot, aSpan: 0.62, rLo: 0.44, rHi: 0.88 },
      { share: 0.2, aCenter: Math.PI * 1.72 + baseRot, aSpan: 0.52, rLo: 0.46, rHi: 0.88 },
      { share: 0.14, aCenter: Math.PI * 0.06 + baseRot, aSpan: 0.38, rLo: 0.56, rHi: 0.90 },
    ];

    let placed = 0;
    for (let p = 0; p < pockets.length; p++) {
      const pk = pockets[p];
      const quota =
        p === pockets.length - 1
          ? this.count - placed
          : Math.min(this.count - placed, Math.round(this.count * pk.share));
      for (let i = 0; i < quota; i++) {
        const u = rng();
        const v = rng();
        // Slight bell clustering toward pocket center makes plump rounded drops immediately.
        const aOffset = ((u + rng()) * 0.5 - 0.5) * pk.aSpan;
        const rFrac = (v + rng()) * 0.5;
        const r = clamp(
          pk.rLo + rFrac * (pk.rHi - pk.rLo),
          R_PARTICLE_MIN,
          R_PARTICLE_MAX,
        );
        const a = pk.aCenter + aOffset;
        this.x[placed] = Math.cos(a) * r;
        this.y[placed] = Math.sin(a) * r;
        this.vx[placed] = 0;
        this.vy[placed] = 0;
        placed++;
      }
    }
  }

  applyMotion(input: LiquidMotionInput): void {
    const ax = finiteOr(input.discAccelX, 0);
    const ay = finiteOr(input.discAccelY, 0);

    // Inertial force in the disc frame opposes disc acceleration.
    let ix = -ax;
    let iy = -ay;
    const mag = Math.hypot(ix, iy);
    if (mag > MAX_INERTIAL_ACCEL) {
      const scale = MAX_INERTIAL_ACCEL / mag;
      ix *= scale;
      iy *= scale;
    }
    this.extAccelX = ix;
    this.extAccelY = iy;

    let woke = mag > 0.05;

    if (input.tiltDeg !== undefined && Number.isFinite(input.tiltDeg)) {
      const nextTiltRad = (clamp(input.tiltDeg, -180, 180) * Math.PI) / 180;
      if (Math.abs(nextTiltRad - this.tiltRad) > 1e-3) {
        woke = true;
      }
      this.tiltRad = nextTiltRad;
    }

    if (input.kickX !== undefined || input.kickY !== undefined) {
      const kx = finiteOr(input.kickX, 0);
      const ky = finiteOr(input.kickY, 0);
      if (Math.abs(kx) > 1e-3 || Math.abs(ky) > 1e-3) {
        woke = true;
      }
      this.pendingKickX = clamp(this.pendingKickX + kx, -MAX_KICK, MAX_KICK);
      this.pendingKickY = clamp(this.pendingKickY + ky, -MAX_KICK, MAX_KICK);
    }

    if (woke) {
      this.notifyWake();
    }
  }

  flipHorizontal(dir: 1 | -1 = 1, applyImpulse = true): void {
    for (let i = 0; i < this.count; i++) {
      this.x[i] = -this.x[i];
      this.xPrev[i] = -this.xPrev[i];
      this.vx[i] = -this.vx[i];
    }
    this.extAccelX = -this.extAccelX;
    this.pendingKickX = -this.pendingKickX;
    if (applyImpulse) {
      this.pendingKickX = clamp(this.pendingKickX - dir * 0.45, -MAX_KICK, MAX_KICK);
      this.pendingKickY = clamp(this.pendingKickY + 0.25, -MAX_KICK, MAX_KICK);
    }
    this.fieldDirty = true;
    this.notifyWake();
  }

  wake(): void {
    this.notifyWake();
  }

  subscribeWake(cb: () => void): () => void {
    this.wakeListeners.add(cb);
    return () => {
      this.wakeListeners.delete(cb);
    };
  }

  private notifyWake(): void {
    this.quietSimSec = 0;
    for (const cb of this.wakeListeners) {
      cb();
    }
  }

  getKineticEnergy(): number {
    let sumSq = 0;
    for (let i = 0; i < this.count; i++) {
      const vxi = this.vx[i];
      const vyi = this.vy[i];
      sumSq += vxi * vxi + vyi * vyi;
    }
    return this.count > 0 ? sumSq / this.count : 0;
  }

  getTargetFrameIntervalMs(): number {
    if (
      this.extAccelX !== 0 ||
      this.extAccelY !== 0 ||
      this.pendingKickX !== 0 ||
      this.pendingKickY !== 0 ||
      this.quietSimSec < ACTIVE_WINDOW_SEC
    ) {
      return FRAME_INTERVAL_ACTIVE_MS;
    }
    if (this.quietSimSec < IDLE_SLOW_AFTER_SEC) {
      return FRAME_INTERVAL_IDLE_MS;
    }
    return FRAME_INTERVAL_CALM_MS;
  }

  isIdleSettled(): boolean {
    return (
      this.quietSimSec >= IDLE_SLEEP_AFTER_SEC &&
      this.extAccelX === 0 &&
      this.extAccelY === 0 &&
      this.pendingKickX === 0 &&
      this.pendingKickY === 0
    );
  }

  stepAt(frameNowMs: number, dtSec: number): void {
    if (Number.isFinite(frameNowMs) && Math.abs(frameNowMs - this.lastStepNow) < 4) {
      return;
    }
    this.lastStepNow = frameNowMs;
    this.step(dtSec);
  }

  step(dtSec: number): void {
    if (!Number.isFinite(dtSec) || dtSec <= 0) return;
    const clampedDt = Math.min(dtSec, MAX_DT);
    const hadExternalMotion =
      this.extAccelX !== 0 ||
      this.extAccelY !== 0 ||
      this.pendingKickX !== 0 ||
      this.pendingKickY !== 0;
    const hStep = clampedDt / SUBSTEPS;

    for (let s = 0; s < SUBSTEPS; s++) {
      this.substep(hStep);
    }

    // Decay transient inertial acceleration smoothly while keeping single impulses crisp.
    const decay = Math.exp(-clampedDt * 8.5);
    this.extAccelX *= decay;
    this.extAccelY *= decay;
    if (Math.abs(this.extAccelX) < 1e-4) this.extAccelX = 0;
    if (Math.abs(this.extAccelY) < 1e-4) this.extAccelY = 0;
    if (hadExternalMotion || this.extAccelX !== 0 || this.extAccelY !== 0) {
      this.quietSimSec = 0;
    } else {
      this.quietSimSec += clampedDt;
    }
    this.fieldDirty = true;
  }

  private substep(dt: number): void {
    const p = this.params;
    const n = this.count;
    const x = this.x;
    const y = this.y;
    const vx = this.vx;
    const vy = this.vy;
    const xPrev = this.xPrev;
    const yPrev = this.yPrev;

    this.simTime += dt;

    // Gravity points down (+y in canvas coordinates) rotated by tiltDeg.
    const gx = p.gravity * Math.sin(this.tiltRad);
    const gy = p.gravity * Math.cos(this.tiltRad);

    // Subtle organic wave breathing keeps steady turntable spin alive and helps crests peel off.
    const waveMod = 1 + 0.16 * Math.sin(this.simTime * 1.15);
    const omegaNow = p.omega * waveMod;

    const kickX = this.pendingKickX;
    const kickY = this.pendingKickY;
    this.pendingKickX = 0;
    this.pendingKickY = 0;

    // 1. Apply external forces, viscous plate drag, and localized kick impulse.
    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = y[i];
      const r = Math.hypot(xi, yi);

      // Clockwise tangent velocity of the rotating acrylic plates: (-omega * y, +omega * x).
      const vPlateX = -omegaNow * yi;
      const vPlateY = omegaNow * xi;
      const nearWall = r > R_OUT - 0.085 || r < R_IN + 0.07;
      const drag = p.plateDrag * (nearWall ? p.rimDragBoost : 1);

      // Slight centrifugal push toward outer wall matches real liquid-filled vinyl behavior.
      const cent = 0.18;
      const centScale = cent * omegaNow * omegaNow;

      let vxi = vx[i] + (gx + this.extAccelX + centScale * xi + (vPlateX - vx[i]) * drag) * dt;
      let vyi = vy[i] + (gy + this.extAccelY + centScale * yi + (vPlateY - vy[i]) * drag) * dt;

      if (kickX !== 0 || kickY !== 0) {
        // Weight kick slightly toward outer fluid for realistic slosh ripple.
        const w = 0.65 + 0.55 * clamp((r - R_IN) / (R_OUT - R_IN), 0, 1);
        vxi += kickX * w;
        vyi += kickY * w;
      }

      // Clamp velocity before advection so impulses stay well-behaved.
      const sp = Math.hypot(vxi, vyi);
      if (sp > MAX_SPEED) {
        const sc = MAX_SPEED / sp;
        vxi *= sc;
        vyi *= sc;
      }
      vx[i] = vxi;
      vy[i] = vyi;
    }

    // 2. Rebuild spatial hash grid from current positions for pairwise viscosity & cohesion.
    this.buildSpatialHash();

    // 3. Pairwise viscosity (smooth sheet motion) & surface-tension cohesion.
    const cellHead = this.cellHead;
    const next = this.next;
    const sigma = p.viscosityLin;
    const beta = p.viscosityQuad;
    const coh = p.cohesion;

    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = y[i];
      const cx = clamp(((xi + 1) * 0.5 * GRID_DIM) | 0, 0, GRID_DIM - 1);
      const cy = clamp(((yi + 1) * 0.5 * GRID_DIM) | 0, 0, GRID_DIM - 1);
      const x0 = cx > 0 ? cx - 1 : 0;
      const x1 = cx < GRID_DIM - 1 ? cx + 1 : GRID_DIM - 1;
      const y0 = cy > 0 ? cy - 1 : 0;
      const y1 = cy < GRID_DIM - 1 ? cy + 1 : GRID_DIM - 1;

      for (let gyCell = y0; gyCell <= y1; gyCell++) {
        const rowOff = gyCell * GRID_DIM;
        for (let gxCell = x0; gxCell <= x1; gxCell++) {
          let j = cellHead[rowOff + gxCell];
          while (j !== -1) {
            if (j > i) {
              const dx = x[j] - xi;
              const dy = y[j] - yi;
              const d2 = dx * dx + dy * dy;
              if (d2 < H2 && d2 > 1e-10) {
                const dist = Math.sqrt(d2);
                const q = dist * INV_H;
                const invD = 1 / dist;
                const nx = dx * invD;
                const ny = dy * invD;

                // Approaching viscosity impulse (Clavet et al. 2005).
                const rvx = vx[i] - vx[j];
                const rvy = vy[i] - vy[j];
                const u = rvx * nx + rvy * ny;
                if (u > 0) {
                  const visc = (1 - q) * (sigma * u + beta * u * u) * 0.5 * dt;
                  const ix = visc * nx;
                  const iy = visc * ny;
                  vx[i] -= ix;
                  vy[i] -= iy;
                  vx[j] += ix;
                  vy[j] += iy;
                }

                // Mid-range surface-tension cohesion pulls air cavities rounded and forms oil blobs.
                if (q > 0.36) {
                  const cq = (q - 0.36) / 0.64;
                  const pull = coh * 4 * cq * (1 - cq) * (1 - cq) * dt * 0.5;
                  const px = pull * nx;
                  const py = pull * ny;
                  vx[i] += px;
                  vy[i] += py;
                  vx[j] -= px;
                  vy[j] -= py;
                }
              }
            }
            j = next[j];
          }
        }
      }
    }

    // 4. Save previous positions and predict.
    for (let i = 0; i < n; i++) {
      xPrev[i] = x[i];
      yPrev[i] = y[i];
      x[i] += vx[i] * dt;
      y[i] += vy[i] * dt;
    }

    // 5. Rebuild spatial hash on predicted positions and run Double Density Relaxation.
    this.buildSpatialHash();
    const dt2 = dt * dt;
    const rho0 = p.restDensity;
    const k = p.stiffness;
    const kNear = p.nearStiffness;
    const nIdx = this.neighIdx;
    const nQ = this.neighQ;
    const nDx = this.neighDx;
    const nDy = this.neighDy;

    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = y[i];
      const cx = clamp(((xi + 1) * 0.5 * GRID_DIM) | 0, 0, GRID_DIM - 1);
      const cy = clamp(((yi + 1) * 0.5 * GRID_DIM) | 0, 0, GRID_DIM - 1);
      const x0 = cx > 0 ? cx - 1 : 0;
      const x1 = cx < GRID_DIM - 1 ? cx + 1 : GRID_DIM - 1;
      const y0 = cy > 0 ? cy - 1 : 0;
      const y1 = cy < GRID_DIM - 1 ? cy + 1 : GRID_DIM - 1;

      let rho = 0;
      let rhoNear = 0;
      let nc = 0;

      for (let gyCell = y0; gyCell <= y1; gyCell++) {
        const rowOff = gyCell * GRID_DIM;
        for (let gxCell = x0; gxCell <= x1; gxCell++) {
          let j = cellHead[rowOff + gxCell];
          while (j !== -1) {
            if (j !== i) {
              const dx = x[j] - xi;
              const dy = y[j] - yi;
              const d2 = dx * dx + dy * dy;
              if (d2 < H2 && d2 > 1e-10) {
                const dist = Math.sqrt(d2);
                const q = dist * INV_H;
                const omq = 1 - q;
                const omq2 = omq * omq;
                rho += omq2;
                rhoNear += omq2 * omq;
                if (nc < nIdx.length) {
                  const invD = 1 / dist;
                  nIdx[nc] = j;
                  nQ[nc] = omq;
                  nDx[nc] = dx * invD;
                  nDy[nc] = dy * invD;
                  nc++;
                }
              }
            }
            j = next[j];
          }
        }
      }

      // Floor negative pressure near zero so fill volume stays lush and incompressible (no collapse).
      const pressure = Math.max(k * (rho - rho0), -k * rho0 * 0.14);
      const pressureNear = kNear * rhoNear;
      let dispXi = 0;
      let dispYi = 0;

      for (let m = 0; m < nc; m++) {
        const omq = nQ[m];
        const j = nIdx[m];
        const dMag = Math.min(0.036, dt2 * (pressure * omq + pressureNear * omq * omq) * 0.5);
        const dxN = dMag * nDx[m];
        const dyN = dMag * nDy[m];
        x[j] += dxN;
        y[j] += dyN;
        dispXi -= dxN;
        dispYi -= dyN;
      }
      x[i] += dispXi;
      y[i] += dispYi;
    }

    // 6. Annular chamber confinement + velocity update from position delta.
    const invDt = 1 / dt;
    for (let i = 0; i < n; i++) {
      let xi = x[i];
      let yi = y[i];
      if (!Number.isFinite(xi) || !Number.isFinite(yi)) {
        xi = 0;
        yi = (R_PARTICLE_MIN + R_PARTICLE_MAX) * 0.5;
        xPrev[i] = xi;
        yPrev[i] = yi;
      }
      const r = Math.hypot(xi, yi);
      if (r < 1e-6) {
        xi = 0;
        yi = R_PARTICLE_MIN;
      } else if (r < R_PARTICLE_MIN) {
        const sc = R_PARTICLE_MIN / r;
        xi *= sc;
        yi *= sc;
      } else if (r > R_PARTICLE_MAX) {
        const sc = R_PARTICLE_MAX / r;
        xi *= sc;
        yi *= sc;
      }
      x[i] = xi;
      y[i] = yi;

      let vxi = (xi - xPrev[i]) * invDt;
      let vyi = (yi - yPrev[i]) * invDt;
      if (!Number.isFinite(vxi) || !Number.isFinite(vyi)) {
        vxi = 0;
        vyi = 0;
      }
      const sp = Math.hypot(vxi, vyi);
      if (sp > MAX_SPEED) {
        const sc = MAX_SPEED / sp;
        vxi *= sc;
        vyi *= sc;
      }
      vx[i] = vxi;
      vy[i] = vyi;
    }
  }

  private buildSpatialHash(): void {
    const cellHead = this.cellHead;
    cellHead.fill(-1);
    const next = this.next;
    const x = this.x;
    const y = this.y;
    const n = this.count;

    for (let i = 0; i < n; i++) {
      const cx = clamp(((x[i] + 1) * 0.5 * GRID_DIM) | 0, 0, GRID_DIM - 1);
      const cy = clamp(((y[i] + 1) * 0.5 * GRID_DIM) | 0, 0, GRID_DIM - 1);
      const cell = cy * GRID_DIM + cx;
      next[i] = cellHead[cell];
      cellHead[cell] = i;
    }
  }

  private ensureOffscreen(): boolean {
    if (this.offscreenCtx && this.imageData && this.offscreenCanvas) return true;
    if (this.bufferUnavailable || typeof document === "undefined") return false;
    const canvas = document.createElement("canvas");
    canvas.width = FIELD_RES;
    canvas.height = FIELD_RES;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function") {
      this.bufferUnavailable = true;
      return false;
    }
    this.offscreenCanvas = canvas;
    this.offscreenCtx = ctx;
    this.imageData = ctx.createImageData(FIELD_RES, FIELD_RES);
    return true;
  }

  private rasterizeMetaballs(): void {
    const field = this.field;
    field.fill(0);

    const grid = getGridCache();
    const res = grid.res;
    const half = res * 0.5;
    const rNorm = this.params.kernelRadius;
    const rGrid = rNorm * half;
    const rGridCeil = Math.ceil(rGrid);
    const invR2 = 1 / (rGrid * rGrid);
    const lutScale = KERNEL_LUT_SIZE;
    const x = this.x;
    const y = this.y;
    const n = this.count;

    // 1. Splat smooth radial kernel lookup table into scalar field (zero sqrt in inner loop).
    for (let i = 0; i < n; i++) {
      const gxC = (x[i] + 1) * half - 0.5;
      const gyC = (y[i] + 1) * half - 0.5;
      const x0 = Math.max(0, Math.floor(gxC - rGridCeil));
      const x1 = Math.min(res - 1, Math.ceil(gxC + rGridCeil));
      const y0 = Math.max(0, Math.floor(gyC - rGridCeil));
      const y1 = Math.min(res - 1, Math.ceil(gyC + rGridCeil));

      for (let gy = y0; gy <= y1; gy++) {
        const dy = gy - gyC;
        const dy2 = dy * dy;
        const rowOff = gy * res;
        for (let gx = x0; gx <= x1; gx++) {
          const dx = gx - gxC;
          const u = (dx * dx + dy2) * invR2;
          if (u < 1) {
            field[rowOff + gx] += KERNEL_LUT[(u * lutScale) | 0];
          }
        }
      }
    }

    // 2. Shade translucent acrylic shell + anti-aliased liquid isosurface + meniscus lighting.
    const data = this.imageData!.data;
    const mask = grid.mask;
    const edgeAlpha = grid.edgeAlpha;
    const chamberShade = grid.chamberShade;
    const rimShade = grid.rimShade;

    const pal = this.palette;
    const shellR = pal.shell.r;
    const shellG = pal.shell.g;
    const shellB = pal.shell.b;
    const liqR = pal.liquid.r;
    const liqG = pal.liquid.g;
    const liqB = pal.liquid.b;
    const shR = pal.sheen.r;
    const shG = pal.sheen.g;
    const shB = pal.sheen.b;

    const T = this.params.threshold;
    const tSkip = T - 0.18;
    const tShadow = T - 0.14;

    // Upper-left key light direction normalized.
    const lx = -0.58;
    const ly = -0.78;
    const lz = 0.24;

    // Base acrylic opacity lets cover art show through clearly like a frosted clear shell.
    const baseShellA = pal.isClearShell ? 0.18 : 0.32;
    const liquidMaxA = pal.isDarkLiquid ? 0.96 : pal.isLightLiquid ? 0.99 : 0.93;

    for (let gy = 0; gy < res; gy++) {
      const row = gy * res;
      const gyUp = gy > 0 ? row - res : row;
      const gyDn = gy < res - 1 ? row + res : row;

      for (let gx = 0; gx < res; gx++) {
        const idx = row + gx;
        const p4 = idx * 4;
        if (mask[idx] === 0) {
          data[p4 + 3] = 0;
          continue;
        }

        const phi = field[idx];
        const eCov = edgeAlpha[idx];
        const cShade = chamberShade[idx];
        const rShade = rimShade[idx];

        // Silky frosted acrylic chamber background color & alpha.
        let sA = baseShellA + cShade * 0.22 + rShade * 0.2;
        let sR = pal.isClearShell
          ? 218 + cShade * 38 - rShade * 24
          : shellR + cShade * 54 - rShade * 22;
        let sG = pal.isClearShell
          ? 222 + cShade * 36 - rShade * 24
          : shellG + cShade * 52 - rShade * 22;
        let sB = pal.isClearShell
          ? 228 + cShade * 32 - rShade * 20
          : shellB + cShade * 48 - rShade * 20;

        if (phi <= tSkip) {
          data[p4] = clamp(sR, 0, 255);
          data[p4 + 1] = clamp(sG, 0, 255);
          data[p4 + 2] = clamp(sB, 0, 255);
          data[p4 + 3] = clamp(sA * eCov * 255, 0, 255);
          continue;
        }

        // Gradient from scalar field provides both sub-pixel anti-aliasing and 3D meniscus normal.
        const gxL = gx > 0 ? idx - 1 : idx;
        const gxR = gx < res - 1 ? idx + 1 : idx;
        const dPhiX = (field[gxR] - field[gxL]) * 0.5;
        const dPhiY = (field[gyDn + gx] - field[gyUp + gx]) * 0.5;
        const gradMag = Math.hypot(dPhiX, dPhiY);
        const aaHalf = Math.max(0.02, Math.min(0.088, gradMag * 0.92));
        const tLow = T - aaHalf;

        // Subtle contact refraction ring right along the outside of the liquid-air interface.
        if (phi > tShadow && phi < tLow) {
          const contact = smoothstep(tShadow, tLow, phi);
          const darken = pal.isLightLiquid ? 0.85 : 0.79;
          sR *= 1 - contact * (1 - darken);
          sG *= 1 - contact * (1 - darken);
          sB *= 1 - contact * (1 - darken);
          sA += contact * 0.09;
        }

        if (phi <= tLow) {
          data[p4] = clamp(sR, 0, 255);
          data[p4 + 1] = clamp(sG, 0, 255);
          data[p4 + 2] = clamp(sB, 0, 255);
          data[p4 + 3] = clamp(sA * eCov * 255, 0, 255);
          continue;
        }

        // Crisp sub-pixel coverage along liquid isosurface.
        const cov = smoothstep(tLow, T + aaHalf, phi);

        // Surface normal points from high phi inward toward empty air (-grad phi).
        // Keep full meniscus curvature for dark oil & colored liquid; softly flatten deep white core.
        const rimFactor = pal.isLightLiquid
          ? 1 - 0.85 * smoothstep(T + 0.08, T + 0.58, phi)
          : 1 - 0.35 * smoothstep(T + 0.22, T + 0.92, phi);
        const nScale = pal.isDarkLiquid ? 14 : pal.isLightLiquid ? 8.5 : 11;
        const nxRaw = -dPhiX * nScale * rimFactor;
        const nyRaw = -dPhiY * nScale * rimFactor;
        const nzRaw = 0.56;
        const invN = 1 / Math.hypot(nxRaw, nyRaw, nzRaw);
        const nx = nxRaw * invN;
        const ny = nyRaw * invN;
        const nz = nzRaw * invN;

        const ndotl = nx * lx + ny * ly + nz * lz;
        const slope = 1 - nz; // crisp curvature peak along liquid-air meniscus
        const depth = smoothstep(T, T + 0.75, phi);

        // Specular highlight along curved meniscus facing upper-left light.
        const specBase = Math.max(0, ndotl);
        const specBroad = Math.pow(specBase, pal.isDarkLiquid ? 9 : 6) * slope;
        const specTight = Math.pow(specBase, pal.isDarkLiquid ? 24 : 18) * slope;
        const rimBounce = Math.pow(Math.max(0, -nx * lx - ny * ly + nz * 0.25), 4.5) * slope;

        let lR: number;
        let lG: number;
        let lB: number;

        if (pal.isLightLiquid) {
          // Luminous smooth creamy-white interior with crisp cool-silver meniscus contour.
          const edgeCool = (1 - depth) * 0.38 + slope * 0.42;
          const underShadow = Math.max(0, -ndotl) * slope * 0.32;
          lR = liqR * 0.996 - edgeCool * 26 - underShadow * 32 + specBroad * 34 + rimBounce * 18;
          lG = liqG * 0.998 - edgeCool * 20 - underShadow * 26 + specBroad * 35 + rimBounce * 19;
          lB = liqB - edgeCool * 10 - underShadow * 16 + specBroad * 36 + rimBounce * 21;
        } else if (pal.isDarkLiquid) {
          // Wet glossy obsidian oil with graphite meniscus bevel and razor-sharp specular glints.
          const meniscusMix = clamp((1 - depth) * 0.55 + slope * 0.58, 0, 0.88);
          lR = liqR * (0.72 + depth * 0.28) + (shR - liqR) * meniscusMix * 0.52 + specBroad * 88 + specTight * 175 + rimBounce * 36;
          lG = liqG * (0.72 + depth * 0.28) + (shG - liqG) * meniscusMix * 0.54 + specBroad * 94 + specTight * 184 + rimBounce * 39;
          lB = liqB * (0.74 + depth * 0.26) + (shB - liqB) * meniscusMix * 0.58 + specBroad * 108 + specTight * 196 + rimBounce * 46;
        } else {
          // Vibrant colored liquid: clean rich interior, bright luminous meniscus edge, crisp sheen.
          const edgeBright = (1 - depth) * 0.42 + slope * 0.4;
          const innerShade = 0.86 + depth * 0.16;
          const coreShade = Math.max(0, -ndotl) * slope * 0.24;
          lR = liqR * innerShade + (shR - liqR) * edgeBright * 0.68 - coreShade * 28 + specBroad * 66 + specTight * 124 + rimBounce * 24;
          lG = liqG * innerShade + (shG - liqG) * edgeBright * 0.68 - coreShade * 26 + specBroad * 68 + specTight * 128 + rimBounce * 26;
          lB = liqB * innerShade + (shB - liqB) * edgeBright * 0.68 - coreShade * 20 + specBroad * 72 + specTight * 134 + rimBounce * 28;
        }

        // Subtle acrylic sheen crosses softly over liquid so it sits physically behind the clear plate.
        lR += cShade * (pal.isLightLiquid ? 6 : 12);
        lG += cShade * (pal.isLightLiquid ? 6 : 12);
        lB += cShade * (pal.isLightLiquid ? 6 : 14);

        const lA = liquidMaxA * (0.88 + 0.12 * depth);
        const outA = lA * cov + sA * (1 - cov);
        const mixWeight = outA > 1e-4 ? (lA * cov) / outA : 0;
        const outR = lR * mixWeight + sR * (1 - mixWeight);
        const outG = lG * mixWeight + sG * (1 - mixWeight);
        const outB = lB * mixWeight + sB * (1 - mixWeight);

        data[p4] = clamp(outR, 0, 255);
        data[p4 + 1] = clamp(outG, 0, 255);
        data[p4 + 2] = clamp(outB, 0, 255);
        data[p4 + 3] = clamp(outA * eCov * 255, 0, 255);
      }
    }

    this.offscreenCtx!.putImageData(this.imageData!, 0, 0);
  }

  private drawSealedRims(ctx: CanvasRenderingContext2D, size: number): void {
    const cx = size * 0.5;
    const cy = size * 0.5;
    const half = size * 0.5;
    const pal = this.palette;

    // Outer sealed acrylic lip (rOut -> 0.968).
    const outerR = half * R_OUT;
    const lipMid = half * (R_OUT + 0.015);
    const lipW = Math.max(1.2, half * 0.03);

    const outerGrad = ctx.createLinearGradient(0, 0, size, size);
    if (pal.isClearShell) {
      outerGrad.addColorStop(0, "rgba(255,255,255,0.55)");
      outerGrad.addColorStop(0.45, "rgba(202,208,216,0.28)");
      outerGrad.addColorStop(1, "rgba(244,247,252,0.48)");
    } else {
      outerGrad.addColorStop(
        0,
        `rgba(${Math.min(255, pal.shell.r + 70)},${Math.min(255, pal.shell.g + 70)},${Math.min(255, pal.shell.b + 70)},0.58)`,
      );
      outerGrad.addColorStop(0.5, `rgba(${pal.shell.r},${pal.shell.g},${pal.shell.b},0.34)`);
      outerGrad.addColorStop(
        1,
        `rgba(${Math.min(255, pal.shell.r + 45)},${Math.min(255, pal.shell.g + 45)},${Math.min(255, pal.shell.b + 45)},0.48)`,
      );
    }

    ctx.beginPath();
    ctx.arc(cx, cy, lipMid, 0, Math.PI * 2);
    ctx.strokeStyle = outerGrad;
    ctx.lineWidth = lipW;
    ctx.stroke();

    // Crisp hairline seals at inner edge of outer rim and outer edge of label well.
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = pal.isClearShell
      ? "rgba(255,255,255,0.46)"
      : "rgba(255,255,255,0.26)";
    ctx.lineWidth = Math.max(0.75, size * 0.0028);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, half * (R_OUT + 0.028), 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(18,22,28,0.24)";
    ctx.lineWidth = Math.max(0.75, size * 0.0028);
    ctx.stroke();

    // Inner center-label acrylic seal ring.
    const innerR = half * R_IN;
    const innerRingW = Math.max(1.1, half * 0.018);
    ctx.beginPath();
    ctx.arc(cx, cy, innerR - innerRingW * 0.28, 0, Math.PI * 2);
    ctx.strokeStyle = pal.isClearShell
      ? "rgba(225,230,238,0.5)"
      : `rgba(${pal.shell.r},${pal.shell.g},${pal.shell.b},0.42)`;
    ctx.lineWidth = innerRingW;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255,255,255,0.34)";
    ctx.lineWidth = Math.max(0.7, size * 0.0025);
    ctx.stroke();
  }

  render(ctx: CanvasRenderingContext2D, size: number): void {
    if (!Number.isFinite(size) || size <= 0) return;
    if (typeof ctx.clearRect === "function") {
      ctx.clearRect(0, 0, size, size);
    }
    if (!this.ensureOffscreen()) return;

    if (this.fieldDirty) {
      this.rasterizeMetaballs();
      this.fieldDirty = false;
    }

    const cx = size * 0.5;
    const cy = size * 0.5;
    const half = size * 0.5;

    ctx.save();
    // Clip strictly to the annular chamber so upscaled metaballs have razor-sharp circular bounds.
    ctx.beginPath();
    ctx.arc(cx, cy, half * (R_OUT + 0.004), 0, Math.PI * 2);
    ctx.arc(cx, cy, half * (R_IN - 0.004), 0, Math.PI * 2, true);
    ctx.clip("evenodd");

    ctx.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in ctx) {
      ctx.imageSmoothingQuality = size <= 144 ? "medium" : "high";
    }
    ctx.drawImage(this.offscreenCanvas!, 0, 0, size, size);
    ctx.restore();

    this.drawSealedRims(ctx, size);
  }

  dispose(): void {
    if (this.offscreenCanvas) {
      this.offscreenCanvas.width = 0;
      this.offscreenCanvas.height = 0;
      this.offscreenCanvas = null;
    }
    this.offscreenCtx = null;
    this.imageData = null;
  }
}

interface RegistryEntry {
  sim: LiquidSimCore;
  refCount: number;
  disposeTimer: ReturnType<typeof setTimeout> | null;
}

const simRegistry = new Map<string, RegistryEntry>();

export function acquireLiquidSim(seed: string, disc: VinylDiscSpec): LiquidSimHandle {
  const existing = simRegistry.get(seed);
  let entry: RegistryEntry;

  if (existing) {
    if (existing.disposeTimer !== null) {
      clearTimeout(existing.disposeTimer);
      existing.disposeTimer = null;
    }
    existing.sim.updateDiscColors(disc);
    existing.refCount += 1;
    entry = existing;
  } else {
    entry = {
      sim: new LiquidSimCore(seed, disc),
      refCount: 1,
      disposeTimer: null,
    };
    simRegistry.set(seed, entry);
  }

  let released = false;
  return {
    seed,
    step(dtSec: number): void {
      entry.sim.step(dtSec);
    },
    stepAt(frameNowMs: number, dtSec: number): void {
      entry.sim.stepAt(frameNowMs, dtSec);
    },
    render(ctx: CanvasRenderingContext2D, size: number): void {
      entry.sim.render(ctx, size);
    },
    applyMotion(input: LiquidMotionInput): void {
      entry.sim.applyMotion(input);
    },
    getKineticEnergy(): number {
      return entry.sim.getKineticEnergy();
    },
    getTargetFrameIntervalMs(): number {
      return entry.sim.getTargetFrameIntervalMs();
    },
    isIdleSettled(): boolean {
      return entry.sim.isIdleSettled();
    },
    wake(): void {
      entry.sim.wake();
    },
    subscribeWake(cb: () => void): () => void {
      return entry.sim.subscribeWake(cb);
    },
    release(): void {
      if (released) return;
      released = true;
      entry.refCount = Math.max(0, entry.refCount - 1);
      if (entry.refCount === 0 && simRegistry.get(seed) === entry) {
        entry.disposeTimer = setTimeout(() => {
          const cur = simRegistry.get(seed);
          if (cur === entry && cur.refCount === 0) {
            cur.disposeTimer = null;
            cur.sim.dispose();
            simRegistry.delete(seed);
          }
        }, GRACE_PERIOD_MS);
      }
    },
  };
}

export function pushLiquidMotion(seed: string, input: LiquidMotionInput): void {
  const entry = simRegistry.get(seed);
  if (entry) {
    entry.sim.applyMotion(input);
  }
}

export function flipLiquidSim(seed: string, dir: 1 | -1 = 1, applyImpulse = true): void {
  const entry = simRegistry.get(seed);
  if (entry) {
    entry.sim.flipHorizontal(dir, applyImpulse);
  }
}

export function renderStaticLiquidFrame(
  ctx: CanvasRenderingContext2D,
  size: number,
  seed: string,
  disc: VinylDiscSpec,
  mirrorX = false,
): void {
  const sim = new LiquidSimCore(seed, disc);
  try {
    // Advance briefly so reduced-motion frames show settled asymmetric menisci and natural curvature.
    for (let i = 0; i < 48; i++) {
      sim.step(1 / 60);
    }
    if (mirrorX) {
      sim.flipHorizontal(1, false);
    }
    sim.render(ctx, size);
  } finally {
    sim.dispose();
  }
}

export function resetLiquidSimRegistry(): void {
  for (const entry of simRegistry.values()) {
    if (entry.disposeTimer !== null) {
      clearTimeout(entry.disposeTimer);
      entry.disposeTimer = null;
    }
    entry.sim.dispose();
  }
  simRegistry.clear();
}

// Export internal constants for deterministic physics unit testing without widening public API.
export const __LIQUID_SIM_INTERNALS = {
  R_IN,
  R_OUT,
  R_PARTICLE_MIN,
  R_PARTICLE_MAX,
  LIQUID_PARTICLE_COUNT,
  GRACE_PERIOD_MS,
  ACTIVE_WINDOW_SEC,
  IDLE_SLOW_AFTER_SEC,
  IDLE_SLEEP_AFTER_SEC,
  FRAME_INTERVAL_ACTIVE_MS,
  FRAME_INTERVAL_IDLE_MS,
  FRAME_INTERVAL_CALM_MS,
  getRegistrySize(): number {
    return simRegistry.size;
  },
  getParticles(seed: string): { x: Float32Array; y: Float32Array } | null {
    const entry = simRegistry.get(seed);
    if (!entry) return null;
    return { x: entry.sim.x, y: entry.sim.y };
  },
};
