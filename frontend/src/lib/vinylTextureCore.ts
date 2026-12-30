import type { VinylDiscSpec } from "./vinylPressing";

export interface VinylDiscPixelOptions {
  disc: VinylDiscSpec;
  seed: string;
  size: number;
  mini: boolean;
  grooveless?: boolean;
}

export const DEFAULT_FULL_SIZE = 384;
export const DEFAULT_MINI_SIZE = 64;
const FULL_LABEL_R = 44 / 129;
const MINI_LABEL_R = 46 / 129;
const GROOVE_INNER_R = 0.418;
const GROOVE_OUTER_R = 0.962;

type RGB = [number, number, number];

interface GradientNoise2D {
  perm: Uint8Array;
  gradX: Float32Array;
  gradY: Float32Array;
}

interface GrooveProfile {
  wave: Float32Array;
  depth: Float32Array;
  passage: Float32Array;
  gap: Float32Array;
  runout: Float32Array;
}

const grooveProfileCache = new Map<string, GrooveProfile>();

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0 || 1e-6));
  return t * t * (3 - 2 * t);
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

function makeRng(seed: string | number): () => number {
  let a = (typeof seed === "number" ? seed : hashString(seed)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createNoise2D(seed: string | number): GradientNoise2D {
  const rng = makeRng(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  const perm = new Uint8Array(512);
  const gradX = new Float32Array(256);
  const gradY = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    perm[i] = p[i];
    perm[i + 256] = p[i];
    const ang = rng() * Math.PI * 2;
    gradX[i] = Math.cos(ang);
    gradY[i] = Math.sin(ang);
  }
  return { perm, gradX, gradY };
}

function noise2d(n: GradientNoise2D, x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = fade(xf);
  const v = fade(yf);
  const X = xi & 255;
  const Y = yi & 255;
  const { perm, gradX, gradY } = n;

  const aa = perm[perm[X] + Y];
  const ab = perm[perm[X] + Y + 1];
  const ba = perm[perm[X + 1] + Y];
  const bb = perm[perm[X + 1] + Y + 1];

  const d00 = gradX[aa] * xf + gradY[aa] * yf;
  const d10 = gradX[ba] * (xf - 1) + gradY[ba] * yf;
  const d01 = gradX[ab] * xf + gradY[ab] * (yf - 1);
  const d11 = gradX[bb] * (xf - 1) + gradY[bb] * (yf - 1);

  return lerp(lerp(d00, d10, u), lerp(d01, d11, u), v);
}

// Rotated fractional Brownian motion, normalized to approximately [0, 1]
function fbm2d(
  n: GradientNoise2D,
  x: number,
  y: number,
  octaves = 4,
  lacunarity = 2.04,
  gain = 0.5,
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = x;
  let py = y;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2d(n, px, py);
    norm += amp;
    const nx = (0.8 * px - 0.6 * py) * lacunarity + 17.3;
    const ny = (0.6 * px + 0.8 * py) * lacunarity + 31.7;
    px = nx;
    py = ny;
    amp *= gain;
  }
  return clamp01(0.5 + (sum / (norm || 1)) * 0.92);
}

// Ridged multifractal noise [0, 1] for crisp smoke filaments and ink tendrils
function ridgedFbm2d(
  n: GradientNoise2D,
  x: number,
  y: number,
  octaves = 4,
): number {
  let sum = 0;
  let amp = 0.52;
  let norm = 0;
  let px = x;
  let py = y;
  for (let i = 0; i < octaves; i++) {
    const v = 1 - Math.abs(noise2d(n, px, py) * 1.45);
    const ridge = v > 0 ? v * v : 0;
    sum += amp * ridge;
    norm += amp;
    const nx = (0.8 * px - 0.6 * py) * 2.11 + 11.4;
    const ny = (0.6 * px + 0.8 * py) * 2.11 + 23.9;
    px = nx;
    py = ny;
    amp *= 0.5;
  }
  return clamp01(sum / (norm || 1));
}

function parseColor(input: string | undefined, fallback: RGB = [136, 136, 136]): RGB {
  if (!input) return fallback;
  const s = input.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16) || 0,
        parseInt(hex[1] + hex[1], 16) || 0,
        parseInt(hex[2] + hex[2], 16) || 0,
      ];
    }
    if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r, g, b];
      }
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m) {
    return [
      clamp(Number(m[1]), 0, 255),
      clamp(Number(m[2]), 0, 255),
      clamp(Number(m[3]), 0, 255),
    ];
  }
  return fallback;
}

function rgbLum(c: RGB): number {
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
}

function rgbSat(c: RGB): number {
  const max = Math.max(c[0], c[1], c[2]);
  const min = Math.min(c[0], c[1], c[2]);
  return max > 0 ? (max - min) / max : 0;
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const k = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

function shiftRgb(c: RGB, delta: number): RGB {
  const target: RGB = delta >= 0 ? [255, 255, 255] : [0, 0, 0];
  return mixRgb(c, target, Math.abs(delta));
}

export function normalizeTextureSize(size: number | undefined, fallback: number): number {
  const raw = typeof size === "number" && Number.isFinite(size) ? size : fallback;
  return Math.max(32, Math.min(1024, Math.round(raw)));
}

const TRACK_GAP_CENTERS = [0.518, 0.625, 0.742, 0.858];
const TRACK_GAP_WIDTHS = [0.0085, 0.0075, 0.0095, 0.007];

function getGrooveProfile(size: number, mini: boolean): GrooveProfile {
  const cacheKey = `${size}|${mini ? 1 : 0}`;
  const cached = grooveProfileCache.get(cacheKey);
  if (cached) return cached;

  const lutLen = Math.max(512, Math.ceil(size * 1.25));
  const wave = new Float32Array(lutLen);
  const depth = new Float32Array(lutLen);
  const passage = new Float32Array(lutLen);
  const gap = new Float32Array(lutLen);
  const runout = new Float32Array(lutLen);

  const rng = makeRng("vinyl-groove-profile-v1");
  const passageNoise = createNoise2D("vinyl-passage-v1");
  const grooveJitter = new Float32Array(18);
  for (let i = 0; i < grooveJitter.length; i++) {
    grooveJitter[i] = rng() * Math.PI * 2;
  }

  const radialPx = (GROOVE_OUTER_R - GROOVE_INNER_R) * (size * 0.5);
  const nyquistFine = mini ? 0 : smoothstep(55, 130, radialPx);
  const nyquistMicro = mini ? 0 : smoothstep(85, 170, radialPx);

  for (let i = 0; i < lutLen; i++) {
    const r = i / (lutLen - 1);

    let gapFactor = 0;
    if (r >= GROOVE_INNER_R && r <= GROOVE_OUTER_R) {
      for (let g = 0; g < TRACK_GAP_CENTERS.length; g++) {
        const d = Math.abs(r - TRACK_GAP_CENTERS[g]);
        const w = TRACK_GAP_WIDTHS[g];
        if (d < w * 1.8) {
          const k = 1 - smoothstep(w * 0.25, w * 1.55, d);
          if (k > gapFactor) gapFactor = k;
        }
      }
    }
    gap[i] = gapFactor;

    if (r >= FULL_LABEL_R && r < GROOVE_INNER_R) {
      const r1 = 1 - smoothstep(0.001, 0.0045, Math.abs(r - 0.376));
      const r2 = 1 - smoothstep(0.001, 0.004, Math.abs(r - 0.398));
      runout[i] = Math.max(r1 * 0.75, r2 * 0.5);
    }

    if (r < GROOVE_INNER_R || r > GROOVE_OUTER_R) {
      wave[i] = 0;
      depth[i] = 0;
      passage[i] = 0;
      continue;
    }

    const zoneMask =
      smoothstep(GROOVE_INNER_R, GROOVE_INNER_R + 0.012, r) *
      (1 - smoothstep(GROOVE_OUTER_R - 0.012, GROOVE_OUTER_R, r));
    const grooveDepth = zoneMask * (1 - gapFactor * 0.88);
    depth[i] = grooveDepth;

    const pLo = noise2d(passageNoise, r * 36 + 2.1, 0.5);
    const pMid = noise2d(passageNoise, r * 92 + 11.4, 3.7);
    const pHi = noise2d(passageNoise, r * 184 + 27.8, 7.2);
    passage[i] = (pLo * 0.52 + pMid * 0.33 + pHi * 0.15) * 1.5 * grooveDepth;

    let wAcc = 0;
    const dr = 0.65 / (size * 0.5);
    const samples = mini ? 1 : 4;
    for (let s = 0; s < samples; s++) {
      const rs = r + ((s + 0.5) / samples - 0.5) * dr;
      const u = rs - GROOVE_INNER_R;
      const macroRing = Math.sin(u * 2 * Math.PI * (mini ? 28 : 68) + grooveJitter[0]);
      const midRing = Math.sin(u * 2 * Math.PI * (mini ? 0 : 124) + grooveJitter[1]);
      const fineRing = Math.sin(u * 2 * Math.PI * 168 + grooveJitter[2]);
      const ultraRing = Math.sin(u * 2 * Math.PI * 246 + grooveJitter[3]);
      wAcc += mini
        ? macroRing * 0.72
        : macroRing * 0.34 +
          midRing * 0.38 * nyquistFine +
          fineRing * 0.24 * nyquistMicro +
          ultraRing * 0.14 * nyquistMicro;
    }
    wave[i] = clamp((wAcc / samples) * grooveDepth, -1, 1);
  }

  const profile: GrooveProfile = { wave, depth, passage, gap, runout };
  grooveProfileCache.set(cacheKey, profile);
  return profile;
}

function sampleLut(lut: Float32Array, r: number): number {
  const idx = clamp(r, 0, 1) * (lut.length - 1);
  const i0 = Math.floor(idx);
  const i1 = i0 + 1 < lut.length ? i0 + 1 : i0;
  return lut[i0] + (lut[i1] - lut[i0]) * (idx - i0);
}

// ---------- Splatter trajectory generator (hot-press beaded streaks) ----------

interface SplatterRay {
  angle: number;
  rStart: number;
  rEnd: number;
  baseWidth: number;
  wobbleAmp: number;
  wobbleFreq: number;
  wobblePhase: number;
  beadFreq: number;
  beadPhase: number;
  beadSharpness: number;
  breakupCutoff: number;
  colorIdx: 0 | 1;
  alpha: number;
}

interface SplatterDroplet {
  angle: number;
  r: number;
  rHalf: number;
  tHalf: number;
  colorIdx: 0 | 1;
  alpha: number;
}

interface SplatterField {
  rayBins: SplatterRay[][];
  dropBins: SplatterDroplet[][];
  binCount: number;
  mistAngle: number;
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function buildSplatterField(seed: string, hasTertiary: boolean, mini: boolean): SplatterField {
  const rng = makeRng(`${seed}|splatter-field`);
  const binCount = 64;
  const rayBins: SplatterRay[][] = Array.from({ length: binCount }, () => []);
  const dropBins: SplatterDroplet[][] = Array.from({ length: binCount }, () => []);

  const rayCount = mini ? 22 + Math.floor(rng() * 8) : 28 + Math.floor(rng() * 18);
  const clusterCount = 3 + Math.floor(rng() * 3);
  const clusters = Array.from({ length: clusterCount }, () => rng() * Math.PI * 2);

  for (let i = 0; i < rayCount; i++) {
    const useCluster = i < Math.floor(rayCount * 0.55);
    let angle = useCluster
      ? clusters[i % clusterCount] + (rng() - 0.5) * 0.85
      : (i / rayCount) * Math.PI * 2 + (rng() - 0.5) * 0.28;
    while (angle < 0) angle += Math.PI * 2;
    while (angle >= Math.PI * 2) angle -= Math.PI * 2;

    const rStart = 0.28 + rng() * 0.11;
    const isLong = rng() < 0.7;
    const rEnd = isLong ? 0.86 + rng() * 0.17 : 0.56 + rng() * 0.28;
    const baseWidth = mini
      ? 0.015 + rng() * 0.022
      : 0.009 + Math.pow(rng(), 1.35) * 0.026;
    const colorIdx: 0 | 1 = hasTertiary && rng() < 0.36 ? 1 : 0;

    const ray: SplatterRay = {
      angle,
      rStart,
      rEnd,
      baseWidth,
      wobbleAmp: 0.005 + rng() * 0.016,
      wobbleFreq: 6 + rng() * 11,
      wobblePhase: rng() * Math.PI * 2,
      beadFreq: 14 + rng() * 24,
      beadPhase: rng() * Math.PI * 2,
      beadSharpness: 1.1 + rng() * 1.9,
      breakupCutoff: rng() < 0.34 ? 0.14 + rng() * 0.2 : 0.0,
      colorIdx,
      alpha: 0.86 + rng() * 0.13,
    };

    const marginRad = Math.max(0.08, (ray.baseWidth * 3.4) / 0.34 + ray.wobbleAmp * 1.8);
    const minBin = Math.floor(((angle - marginRad) / (Math.PI * 2)) * binCount);
    const maxBin = Math.floor(((angle + marginRad) / (Math.PI * 2)) * binCount);
    for (let b = minBin; b <= maxBin; b++) {
      const wrapped = ((b % binCount) + binCount) % binCount;
      rayBins[wrapped].push(ray);
    }

    const extraDrops = rng() < 0.58 ? 1 + (rng() < 0.35 ? 1 : 0) : 0;
    for (let d = 0; d < extraDrops; d++) {
      const dr = Math.min(0.975, rEnd + (rng() - 0.35) * 0.18);
      if (dr < 0.4) continue;
      let da = angle + (rng() - 0.5) * 0.09;
      while (da < 0) da += Math.PI * 2;
      while (da >= Math.PI * 2) da -= Math.PI * 2;
      const drop: SplatterDroplet = {
        angle: da,
        r: dr,
        rHalf: 0.014 + rng() * 0.032,
        tHalf: 0.008 + rng() * 0.014,
        colorIdx: hasTertiary && rng() < 0.38 ? 1 : colorIdx,
        alpha: 0.72 + rng() * 0.25,
      };
      const dMargin = (drop.tHalf * 3.0) / Math.max(0.32, dr);
      const b0 = Math.floor(((da - dMargin) / (Math.PI * 2)) * binCount);
      const b1 = Math.floor(((da + dMargin) / (Math.PI * 2)) * binCount);
      for (let b = b0; b <= b1; b++) {
        dropBins[((b % binCount) + binCount) % binCount].push(drop);
      }
    }
  }

  const strayCount = mini ? 12 : 28;
  for (let i = 0; i < strayCount; i++) {
    const angle = rng() * Math.PI * 2;
    const r = 0.42 + Math.pow(rng(), 0.75) * 0.54;
    const drop: SplatterDroplet = {
      angle,
      r,
      rHalf: 0.01 + rng() * 0.024,
      tHalf: 0.006 + rng() * 0.013,
      colorIdx: hasTertiary && rng() < 0.36 ? 1 : 0,
      alpha: 0.58 + rng() * 0.36,
    };
    const dMargin = (drop.tHalf * 3.0) / Math.max(0.35, r);
    const b0 = Math.floor(((angle - dMargin) / (Math.PI * 2)) * binCount);
    const b1 = Math.floor(((angle + dMargin) / (Math.PI * 2)) * binCount);
    for (let b = b0; b <= b1; b++) {
      dropBins[((b % binCount) + binCount) % binCount].push(drop);
    }
  }

  return { rayBins, dropBins, binCount, mistAngle: rng() * Math.PI * 2 };
}

// ---------- Seamless circular radial-fiber LUTs for metallic finish ----------

interface MetallicLuts {
  fine: Float32Array;
  wedges: Float32Array;
  breaks: Float32Array;
  iridShift: Float32Array;
}

function buildMetallicLuts(seed: string): MetallicLuts {
  const len = 2048;
  const rng = makeRng(`${seed}|metallic-luts`);
  const fine = new Float32Array(len);
  const wedges = new Float32Array(len);
  const breaks = new Float32Array(len);
  const iridShift = new Float32Array(len);

  const fiberCount = 340;
  for (let f = 0; f < fiberCount; f++) {
    const center = Math.floor(rng() * len);
    const halfW = 1 + Math.floor(rng() * 5);
    const amp = (rng() < 0.52 ? 1 : -0.65) * (0.28 + rng() * 0.72);
    const rBias = rng();
    const irid = (rng() - 0.5) * 1.4;
    for (let dx = -halfW; dx <= halfW; dx++) {
      const idx = (((center + dx) % len) + len) % len;
      const w = 1 - Math.abs(dx) / (halfW + 0.6);
      fine[idx] += amp * w * w;
      breaks[idx] += (rBias - breaks[idx]) * w * 0.45;
      iridShift[idx] += irid * w * 0.35;
    }
  }

  const wedgeCount = 64;
  for (let k = 0; k < wedgeCount; k++) {
    const center = Math.floor(rng() * len);
    const halfW = 8 + Math.floor(rng() * 26);
    const amp = (rng() - 0.42) * 1.1;
    for (let dx = -halfW; dx <= halfW; dx++) {
      const idx = (((center + dx) % len) + len) % len;
      const t = 1 - Math.abs(dx) / halfW;
      wedges[idx] += amp * t * t * (3 - 2 * t);
    }
  }

  for (let i = 0; i < len; i++) {
    fine[i] = clamp(fine[i] * 0.52, -1, 1);
    wedges[i] = clamp(wedges[i] * 0.5, -1, 1);
    iridShift[i] = clamp(iridShift[i], -2, 2);
  }
  return { fine, wedges, breaks, iridShift };
}

function sampleCircularLut(lut: Float32Array, angle: number): number {
  const len = lut.length;
  let u = angle / (Math.PI * 2);
  u -= Math.floor(u);
  const f = u * len;
  const i0 = Math.floor(f) % len;
  const i1 = (i0 + 1) % len;
  return lut[i0] + (lut[i1] - lut[i0]) * (f - Math.floor(f));
}

// ---------- Direct sub-pixel glitter flake splatting for galaxy finish ----------

function splatGalaxyGlitter(
  data: Uint8ClampedArray,
  size: number,
  seed: string,
  labelR: number,
  secondary: RGB,
  tertiary: RGB | null,
  mini: boolean,
): void {
  const rng = makeRng(`${seed}|galaxy-glitter`);
  const flakeCount = mini
    ? 140 + Math.floor(rng() * 60)
    : 920 + Math.floor(rng() * 300);
  const half = size * 0.5;
  const scale = size / 512;

  for (let i = 0; i < flakeCount; i++) {
    const u = rng();
    const r = Math.sqrt(lerp(labelR * labelR * 1.04, 0.985 * 0.985, u));
    const theta = rng() * Math.PI * 2;
    const cx = half + Math.cos(theta) * r * half;
    const cy = half + Math.sin(theta) * r * half;

    const roll = rng();
    const isHero = !mini && roll > 0.955;
    const isMedium = roll > 0.72;
    const radius = isHero
      ? (1.35 + rng() * 0.95) * scale
      : isMedium
        ? (0.75 + rng() * 0.65) * scale
        : (0.42 + rng() * 0.48) * scale;
    const brightness = isHero
      ? 0.94 + rng() * 0.06
      : isMedium
        ? 0.56 + rng() * 0.42
        : 0.32 + rng() * 0.48;

    const tintRoll = rng();
    let fr = 248;
    let fg = 250;
    let fb = 255;
    if (tintRoll < 0.16) {
      fr = lerp(225, secondary[0], 0.42);
      fg = lerp(230, secondary[1], 0.42);
      fb = lerp(240, secondary[2], 0.42);
    } else if (tintRoll < 0.26 && tertiary) {
      fr = lerp(225, tertiary[0], 0.4);
      fg = lerp(230, tertiary[1], 0.4);
      fb = lerp(240, tertiary[2], 0.4);
    } else if (tintRoll < 0.36) {
      fr = 212;
      fg = 232;
      fb = 255;
    }

    const pad = Math.ceil(radius + 1);
    const x0 = Math.max(0, Math.floor(cx - pad));
    const x1 = Math.min(size - 1, Math.ceil(cx + pad));
    const y0 = Math.max(0, Math.floor(cy - pad));
    const y1 = Math.min(size - 1, Math.ceil(cy + pad));

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const dy = py + 0.5 - cy;
        const d = Math.hypot(dx, dy);
        if (d > radius + 0.75) continue;

        let cov = 1 - smoothstep(radius * 0.15, radius + 0.55, d);
        if (isHero) {
          const ax = Math.max(0, 1 - Math.abs(dx) / (0.65 * scale));
          const ay = Math.max(0, 1 - Math.abs(dy) / (0.65 * scale));
          const cross = Math.max(
            ax * Math.max(0, 1 - Math.abs(dy) / (radius * 1.45)),
            ay * Math.max(0, 1 - Math.abs(dx) / (radius * 1.45)),
          );
          cov = Math.max(cov, cross * 0.48);
        }

        const idx = (py * size + px) * 4;
        const dstA = data[idx + 3];
        if (dstA < 20) continue;

        const a = cov * brightness;
        data[idx] = clamp(data[idx] + (fr - data[idx]) * a * 0.96 + a * 18, 0, 255);
        data[idx + 1] = clamp(data[idx + 1] + (fg - data[idx + 1]) * a * 0.96 + a * 18, 0, 255);
        data[idx + 2] = clamp(data[idx + 2] + (fb - data[idx + 2]) * a * 0.96 + a * 20, 0, 255);
        data[idx + 3] = clamp(dstA + a * 58, 0, 255);
      }
    }
  }
}

// ---------- Core pure pixel-buffer renderers (zero DOM deps) ----------

export function renderDiscPixels(opts: VinylDiscPixelOptions): Uint8ClampedArray {
  const mini = Boolean(opts.mini);
  const size = normalizeTextureSize(opts.size, mini ? DEFAULT_MINI_SIZE : DEFAULT_FULL_SIZE);
  const { disc, seed } = opts;
  const finish = disc.finish;

  const data = new Uint8ClampedArray(size * size * 4);
  const half = size * 0.5;
  const labelR = mini ? MINI_LABEL_R : FULL_LABEL_R;
  const holeEdge = labelR - 0.014;

  const baseRaw = parseColor(disc.base, [196, 201, 207]);
  const secondaryRaw = parseColor(disc.secondary, shiftRgb(baseRaw, 0.25));
  const hasTertiary = Boolean(disc.tertiary);
  const tertiaryRaw = hasTertiary
    ? parseColor(disc.tertiary, shiftRgb(secondaryRaw, 0.22))
    : null;

  const baseLum = rgbLum(baseRaw);
  const baseSat = rgbSat(baseRaw);
  const isPaleBase = baseLum > 0.62 && baseSat < 0.22;

  const nMain = createNoise2D(`${seed}|main`);
  const nWarp = createNoise2D(`${seed}|warp`);
  const nFine = createNoise2D(`${seed}|fine`);
  const rng = makeRng(`${seed}|params`);
  const rot = rng() * Math.PI * 2;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const seedOffX = (rng() - 0.5) * 14;
  const seedOffY = (rng() - 0.5) * 14;
  const swirlDir = rng() < 0.5 ? 1 : -1;
  const swirlTwist = 1.15 + rng() * 1.45;
  const driftX = (rng() - 0.5) * 0.14;
  const driftY = (rng() - 0.5) * 0.14;
  const splitAngle = rng() * Math.PI * 2;
  const splitCos = Math.cos(splitAngle);
  const splitSin = Math.sin(splitAngle);
  const stripeAngle = rng() * Math.PI * 2;
  const stripeCos = Math.cos(stripeAngle);
  const stripeSin = Math.sin(stripeAngle);
  const stripeCount = 3 + Math.floor(rng() * 3);
  const liquidTilt = (rng() - 0.5) * 0.28;
  const liquidLevel = -0.02 + (rng() - 0.5) * 0.12;
  const liquidPhase = rng() * Math.PI * 2;
  const bubble1 = {
    x: (rng() - 0.5) * 0.72,
    y: liquidLevel + 0.18 + rng() * 0.34,
    r: 0.036 + rng() * 0.028,
  };
  const bubble2 = {
    x: bubble1.x + (bubble1.x > 0 ? -1 : 1) * (0.28 + rng() * 0.26),
    y: liquidLevel + 0.12 + rng() * 0.26,
    r: 0.02 + rng() * 0.018,
  };
  const hasSecondBubble = rng() < 0.75;

  const grooves = getGrooveProfile(size, mini);
  const splatter =
    finish === "splatter" ? buildSplatterField(seed, hasTertiary, mini) : null;
  const metallicLuts = finish === "metallic" ? buildMetallicLuts(seed) : null;

  const clearTint: RGB =
    isPaleBase &&
    (finish === "translucent" ||
      finish === "smoke" ||
      finish === "splatter" ||
      finish === "swirl")
      ? mixRgb(baseRaw, [242, 245, 248], 0.52)
      : baseRaw;

  const smokeTone =
    rgbLum(secondaryRaw) < 0.32 ? secondaryRaw : mixRgb(secondaryRaw, [28, 32, 38], 0.35);
  const smokeHaze = tertiaryRaw ?? mixRgb(secondaryRaw, clearTint, 0.35);

  const nebula1 = secondaryRaw;
  const nebula2 = tertiaryRaw ?? shiftRgb(secondaryRaw, 0.26);
  const galaxyBase =
    baseLum > 0.35 ? mixRgb(baseRaw, [26, 29, 36], 0.62) : mixRgb(baseRaw, [20, 22, 28], 0.25);

  const splitA =
    baseLum > 0.66 && baseSat < 0.2
      ? mixRgb(baseRaw, [238, 241, 244], 0.45)
      : finish === "split" && baseLum < 0.14
        ? mixRgb(baseRaw, [16, 17, 21], 0.35)
        : baseRaw;
  const splitB =
    rgbLum(secondaryRaw) > 0.66 && rgbSat(secondaryRaw) < 0.2
      ? mixRgb(secondaryRaw, [238, 241, 244], 0.45)
      : secondaryRaw;

  const aaWidth = 1.6 / half;

  for (let py = 0; py < size; py++) {
    const ny = (py + 0.5 - half) / half;
    const ny2 = ny * ny;
    for (let px = 0; px < size; px++) {
      const nx = (px + 0.5 - half) / half;
      const r2 = nx * nx + ny2;
      if (r2 > 1.004) continue;

      const r = Math.sqrt(r2);
      if (r < holeEdge - aaWidth) continue;

      const outerMask = 1 - smoothstep(0.996 - aaWidth, 1.0, r);
      const innerMask = smoothstep(holeEdge - aaWidth, holeEdge + 0.008, r);
      const discMask = outerMask * innerMask;
      if (discMask <= 0.001) continue;

      const idx = (py * size + px) * 4;
      const theta = Math.atan2(ny, nx);
      const rx = nx * cosR - ny * sinR + seedOffX;
      const ry = nx * sinR + ny * cosR + seedOffY;

      let rgb: RGB = clearTint;
      let alpha = 1;
      let applyGrooves = !opts.grooveless;
      let grooveStrength = 1;

      if (finish === "translucent") {
        // Frosted pearl-clear or tinted stained-glass translucent resin with delicate cloudy fBm & rim refraction
        const qx = fbm2d(nWarp, rx * 1.9, ry * 1.9, 3);
        const qy = fbm2d(nWarp, rx * 1.9 + 5.2, ry * 1.9 + 1.3, 3);
        const cloud = fbm2d(nMain, rx * 2.5 + qx * 1.15, ry * 2.5 + qy * 1.15, 4);
        const milky = smoothstep(0.32, 0.88, cloud);
        const microCloud = noise2d(nFine, rx * 9.0, ry * 9.0) * 0.5 + 0.5;
        const rimThick = smoothstep(0.86, 0.996, r);
        const puckThick = 1 - smoothstep(labelR, labelR + 0.075, r);
        const thickness = clamp01(rimThick * 0.9 + puckThick * 0.55);

        if (isPaleBase) {
          const frostBase = mixRgb(clearTint, [246, 248, 251], 0.55);
          const cloudColor: RGB = [252, 253, 255];
          rgb = mixRgb(frostBase, cloudColor, milky * 0.28 + microCloud * 0.04);
          rgb = mixRgb(rgb, [232, 236, 242], thickness * 0.28);
          alpha = clamp(
            lerp(0.58, 0.72, milky * 0.65 + microCloud * 0.1) + thickness * 0.12,
            0.56,
            0.86,
          );
        } else {
          const deepTint = shiftRgb(baseRaw, -0.24);
          const glowTint = mixRgb(baseRaw, shiftRgb(secondaryRaw, 0.14), 0.34);
          rgb = mixRgb(baseRaw, glowTint, milky * 0.28 + microCloud * 0.05);
          rgb = mixRgb(rgb, deepTint, thickness * 0.4);
          alpha = clamp(
            lerp(0.68, 0.8, milky * 0.55 + microCloud * 0.1) + thickness * 0.14,
            0.66,
            0.9,
          );
        }
        grooveStrength = 0.98;
      } else if (finish === "picture") {
        // Fallback radial art-disc graphic when release cover artwork is unavailable
        const artAngle = theta + rot;
        const spoke = 0.5 + 0.5 * Math.cos(artAngle * 6 + r * 3.2);
        const innerBand = smoothstep(labelR + 0.06, 0.72, r) * (1 - smoothstep(0.72, 0.93, r));
        const halftone = 0.5 + 0.5 * Math.sin(r * 54 + Math.cos(artAngle * 3) * 1.4);
        const warmPaper = isPaleBase ? baseRaw : mixRgb(baseRaw, [222, 214, 198], 0.42);
        const inkTone = mixRgb(secondaryRaw, [38, 42, 52], 0.35);
        const accentTone = mixRgb(warmPaper, [214, 160, 84], 0.38);
        rgb = mixRgb(warmPaper, inkTone, spoke * 0.42 + innerBand * 0.22);
        rgb = mixRgb(rgb, accentTone, halftone * innerBand * 0.28);
        rgb = mixRgb(rgb, [238, 240, 244], smoothstep(0.92, 0.996, r) * 0.35);
        alpha = 0.96;
        grooveStrength = 1.02;
      } else if (finish === "smoke") {
        // Frosted translucent resin infused with crisp radial/turbulent wispy smoke tendrils
        const radLen = Math.max(0.18, r);
        const uDirX = nx / radLen;
        const uDirY = ny / radLen;
        const radStretch = 0.62 + r * 0.72;
        const sx = uDirX * radStretch * 1.45 + rx * 0.36;
        const sy = uDirY * radStretch * 1.45 + ry * 0.36;

        const qx = fbm2d(nWarp, rx * 1.85, ry * 1.85, 3);
        const qy = fbm2d(nWarp, rx * 1.85 + 5.7, ry * 1.85 + 2.3, 3);
        const wx = fbm2d(nMain, sx * 2.2 + qx * 2.1, sy * 2.2 + qy * 2.1, 3);
        const wy = fbm2d(nMain, sx * 2.2 + qx * 2.1 + 8.1, sy * 2.2 + qy * 2.1 + 3.4, 3);

        const pocketField = fbm2d(nMain, rx * 2.0 + qx * 2.2, ry * 2.0 + qy * 2.2, 3);
        const haze = smoothstep(0.46, 0.84, pocketField);
        const clusterMask = smoothstep(
          0.26,
          0.76,
          fbm2d(nWarp, rx * 1.65 + 3.2, ry * 1.65 + 9.4, 3),
        );

        const r1 = ridgedFbm2d(nMain, sx * 3.9 + wx * 2.6, sy * 3.9 + wy * 2.6, 4);
        const r2 = ridgedFbm2d(
          nFine,
          sx * 8.1 + wx * 3.2 + 6.4,
          sy * 8.1 + wy * 3.2 + 12.1,
          3,
        );
        const r3 = ridgedFbm2d(
          nWarp,
          rx * 5.2 + qx * 3.8 + 14.3,
          ry * 5.2 + qy * 3.8 + 4.9,
          3,
        );

        const vein1 = Math.pow(clamp01(r1), 3.8) * (0.28 + clusterMask * 0.72);
        const vein2 = Math.pow(clamp01(r2), 5.2) * (0.22 + clusterMask * 0.78);
        const vein3 = Math.pow(clamp01(r3), 4.8) * 0.55;
        const wispy = clamp01(vein1 * 0.88 + vein2 * 0.82 + vein3 * 0.58);

        const baseClean = isPaleBase ? mixRgb(clearTint, [242, 245, 248], 0.48) : clearTint;
        const cloudLight = fbm2d(nFine, rx * 3.1, ry * 3.1, 3);
        rgb = mixRgb(
          baseClean,
          isPaleBase ? [249, 250, 252] : shiftRgb(baseClean, 0.22),
          cloudLight * 0.22,
        );
        rgb = mixRgb(rgb, smokeHaze, haze * (tertiaryRaw ? 0.34 : 0.24));
        rgb = mixRgb(rgb, smokeTone, wispy * 0.94);

        const rimThick = smoothstep(0.88, 0.996, r);
        alpha = lerp(0.7, 0.86, haze * 0.36 + wispy * 0.62 + rimThick * 0.22);
        grooveStrength = 0.92;
      } else if (finish === "swirl") {
        // Long continuous concentric/spiral molten color-in-color ribbons with cloudy milky diffusion
        const dx = nx - driftX * 0.65;
        const dy = ny - driftY * 0.65;
        const dr = Math.hypot(dx, dy);
        const twistAng = swirlDir * (swirlTwist * 1.15 * Math.log(dr + 0.32) + rot * 0.35);
        const tc = Math.cos(twistAng);
        const ts = Math.sin(twistAng);
        const spx = dx * tc - dy * ts + seedOffX * 0.18;
        const spy = dx * ts + dy * tc + seedOffY * 0.18;

        const qx = fbm2d(nWarp, spx * 1.25, spy * 1.25, 3);
        const qy = fbm2d(nWarp, spx * 1.25 + 4.3, spy * 1.25 + 1.9, 3);
        const wx = fbm2d(nMain, spx * 1.55 + qx * 1.9, spy * 1.55 + qy * 1.9, 2);
        const wy = fbm2d(nMain, spx * 1.55 + qx * 1.9 + 7.1, spy * 1.55 + qy * 1.9 + 3.3, 2);

        const bandPhase = dr * 7.2 + (qx - 0.5) * 6.8 + (wy - 0.5) * 5.2 + (wx - 0.5) * 2.2;
        const ribbon1 = 0.5 + 0.5 * Math.sin(bandPhase);
        const ribbon2 = 0.5 + 0.5 * Math.sin(bandPhase * 1.85 + 1.4 + (qy - 0.5) * 2.8);
        const flowMacro = fbm2d(nMain, spx * 1.35 + wx * 1.65, spy * 1.35 + wy * 1.65, 3);

        const blend1 = smoothstep(0.38, 0.78, ribbon1 * 0.62 + flowMacro * 0.42);
        const silk = smoothstep(0.58, 0.9, ribbon2 * 0.58 + flowMacro * 0.42);
        const fineVeil = 0.5 + 0.5 * Math.sin(bandPhase * 4.5 + qx * 4.0);
        const milky = smoothstep(0.3, 0.85, fbm2d(nFine, rx * 2.6, ry * 2.6, 2));

        const swirlBase = isPaleBase
          ? mixRgb(clearTint, [249, 250, 253], 0.44 + milky * 0.32)
          : mixRgb(clearTint, shiftRgb(clearTint, 0.2), milky * 0.2);
        const swirlMid = isPaleBase ? mixRgb(secondaryRaw, [130, 136, 144], 0.14) : secondaryRaw;
        const swirlHi = tertiaryRaw ?? shiftRgb(secondaryRaw, -0.2);

        rgb = mixRgb(swirlBase, swirlMid, blend1 * 0.78);
        rgb = mixRgb(rgb, swirlHi, silk * (tertiaryRaw ? 0.48 : 0.34));
        rgb = mixRgb(rgb, swirlHi, fineVeil * blend1 * 0.16);
        const creamVeil = (1 - blend1) * milky * (isPaleBase ? 0.48 : 0.14);
        rgb = mixRgb(rgb, [247, 249, 252], creamVeil);

        if (isPaleBase) {
          alpha = lerp(
            0.7,
            0.92,
            blend1 * 0.64 + silk * 0.24 + smoothstep(0.88, 0.995, r) * 0.16,
          );
        } else {
          alpha = lerp(0.9, 0.99, blend1 * 0.55 + 0.35);
        }
        grooveStrength = 0.96;
      } else if (finish === "splatter" && splatter) {
        const baseCloud = fbm2d(nMain, rx * 2.4, ry * 2.4, 3);
        const baseRim = smoothstep(0.86, 0.995, r);
        rgb = isPaleBase
          ? mixRgb(mixRgb(clearTint, [244, 247, 250], 0.42), [250, 252, 254], baseCloud * 0.28)
          : mixRgb(clearTint, shiftRgb(clearTint, 0.14), baseCloud * 0.18);
        rgb = mixRgb(
          rgb,
          isPaleBase ? [226, 230, 236] : shiftRgb(clearTint, -0.14),
          baseRim * 0.22,
        );

        alpha = isPaleBase ? lerp(0.66, 0.79, baseCloud * 0.45 + baseRim * 0.34) : 0.96;

        let angPos = theta;
        if (angPos < 0) angPos += Math.PI * 2;
        const bin = Math.floor((angPos / (Math.PI * 2)) * splatter.binCount) % splatter.binCount;

        const mistAng = angPos + splatter.mistAngle;
        const mistNoise = fbm2d(nWarp, Math.cos(mistAng) * 5.2, Math.sin(mistAng) * 5.2, 3);
        const mistFade =
          (1 - smoothstep(labelR + 0.04, 0.72, r)) * smoothstep(0.54, 0.88, mistNoise);
        if (mistFade > 0.01) {
          rgb = mixRgb(rgb, secondaryRaw, mistFade * 0.22);
          alpha = Math.min(1, alpha + mistFade * 0.08);
        }

        const edgeNoise =
          noise2d(nFine, nx * 24 + seedOffX, ny * 24 + seedOffY) * 0.5 + 0.5 - 0.5;
        let splat0Cov = 0;
        let splat1Cov = 0;
        let splat0Halo = 0;
        let splat1Halo = 0;

        const rays = splatter.rayBins[bin];
        for (let i = 0; i < rays.length; i++) {
          const ray = rays[i];
          if (r < ray.rStart - 0.03 || r > ray.rEnd + 0.04) continue;
          const wobble =
            Math.sin(r * ray.wobbleFreq + ray.wobblePhase) * ray.wobbleAmp + edgeNoise * 0.004;
          const dAng = angleDiff(angPos, ray.angle);
          const dist = Math.abs(dAng * r - wobble);

          const progress = clamp01((r - ray.rStart) / (ray.rEnd - ray.rStart || 0.01));
          const env = smoothstep(0, 0.08, progress) * (1 - smoothstep(0.84, 1.0, progress));
          const beadWave =
            0.5 + 0.5 * Math.sin(r * ray.beadFreq + ray.beadPhase + edgeNoise * 1.4);
          const pinch = Math.pow(beadWave, ray.beadSharpness);
          const breakup =
            ray.breakupCutoff > 0
              ? smoothstep(ray.breakupCutoff, ray.breakupCutoff + 0.22, pinch)
              : 1;
          const tipBulb =
            smoothstep(0.76, 0.9, progress) * (1 - smoothstep(0.92, 1.0, progress)) * 0.65;
          const halfW =
            ray.baseWidth *
            (0.28 + pinch * 0.92 + tipBulb) *
            (0.45 + 0.55 * env) *
            (0.85 + 0.3 * breakup);
          if (halfW <= 0.0005 || dist > halfW * 2.9) continue;

          const core = (1 - smoothstep(halfW * 0.44, halfW * 1.28, dist)) * breakup * ray.alpha;
          const halo =
            (1 - smoothstep(halfW * 0.6, halfW * 2.55, dist)) * (0.14 * (0.4 + 0.6 * breakup));
          if (ray.colorIdx === 0) {
            if (core > splat0Cov) splat0Cov = core;
            if (halo > splat0Halo) splat0Halo = halo;
          } else {
            if (core > splat1Cov) splat1Cov = core;
            if (halo > splat1Halo) splat1Halo = halo;
          }
        }

        const drops = splatter.dropBins[bin];
        for (let i = 0; i < drops.length; i++) {
          const drop = drops[i];
          const dr = (r - drop.r) / drop.rHalf;
          if (dr < -1.8 || dr > 1.8) continue;
          const dt = (angleDiff(angPos, drop.angle) * r) / drop.tHalf;
          const ed = Math.hypot(dr, dt) + edgeNoise * 0.14;
          if (ed > 2.2) continue;
          const core = (1 - smoothstep(0.5, 1.16, ed)) * drop.alpha;
          const halo = (1 - smoothstep(0.7, 2.0, ed)) * 0.16;
          if (drop.colorIdx === 0) {
            if (core > splat0Cov) splat0Cov = core;
            if (halo > splat0Halo) splat0Halo = halo;
          } else {
            if (core > splat1Cov) splat1Cov = core;
            if (halo > splat1Halo) splat1Halo = halo;
          }
        }

        if (splat0Halo > 0.005) {
          rgb = mixRgb(rgb, secondaryRaw, splat0Halo * 0.7);
          alpha = Math.min(1, alpha + splat0Halo * 0.18);
        }
        if (splat1Halo > 0.005 && tertiaryRaw) {
          rgb = mixRgb(rgb, tertiaryRaw, splat1Halo * 0.7);
          alpha = Math.min(1, alpha + splat1Halo * 0.18);
        }
        if (splat0Cov > 0.005) {
          rgb = mixRgb(rgb, secondaryRaw, splat0Cov * 0.96);
          alpha = lerp(alpha, 0.97, splat0Cov * 0.88);
        }
        if (splat1Cov > 0.005 && tertiaryRaw) {
          rgb = mixRgb(rgb, tertiaryRaw, splat1Cov * 0.94);
          alpha = lerp(alpha, 0.97, splat1Cov * 0.85);
        }
        grooveStrength = 0.96;
      } else if (finish === "split") {
        const along = nx * splitCos + ny * splitSin;
        const perp = -nx * splitSin + ny * splitCos;
        const seamWarp =
          (fbm2d(nWarp, along * 2.8 + seedOffX, perp * 2.8 + seedOffY, 4) - 0.5) * 0.07 +
          noise2d(nFine, along * 11.5, perp * 4.5) * 0.016;
        const side = smoothstep(-0.026, 0.026, perp + seamWarp);
        const grain = (noise2d(nFine, nx * 28, ny * 28) * 0.5 + 0.5 - 0.5) * 0.04;
        const subtleCloud = (fbm2d(nMain, rx * 2.4, ry * 2.4, 3) - 0.5) * 0.08;

        const cA = shiftRgb(splitA, grain + subtleCloud * 0.5);
        const cB = shiftRgb(splitB, grain + subtleCloud * 0.5);
        rgb = mixRgb(cA, cB, side);
        const aIsPale = rgbLum(splitA) > 0.66 && rgbSat(splitA) < 0.2;
        const bIsPale = rgbLum(splitB) > 0.66 && rgbSat(splitB) < 0.2;
        alpha = lerp(aIsPale ? 0.88 : 0.99, bIsPale ? 0.88 : 0.99, side);
        grooveStrength = 1.05;
      } else if (finish === "metallic" && metallicLuts) {
        const fBase = sampleCircularLut(metallicLuts.fine, theta + rot * 0.25);
        const fRad = sampleCircularLut(metallicLuts.fine, theta + rot * 0.25 + r * 0.016);
        const fBreak = sampleCircularLut(metallicLuts.breaks, theta + rot * 0.25);
        const wedge = sampleCircularLut(metallicLuts.wedges, theta + rot * 0.25);
        const iridOff = sampleCircularLut(metallicLuts.iridShift, theta + rot * 0.25);

        const radialFade = smoothstep(0.0, 0.35, 1 - Math.abs(r - (0.42 + fBreak * 0.54)));
        const fiber = clamp(
          fBase * 0.65 + fRad * 0.38 * (0.4 + 0.6 * radialFade) + wedge * 0.5,
          -1,
          1,
        );
        const fiberGlow = smoothstep(-0.35, 0.95, fiber);

        const phase = theta * 3.0 + r * 4.8 + fiber * 2.2 + iridOff * 1.4 + rot;
        const rainbow: RGB = [
          127.5 + 127.5 * Math.cos(phase),
          127.5 + 127.5 * Math.cos(phase + 2.094),
          127.5 + 127.5 * Math.cos(phase + 4.188),
        ];
        const softPastel = mixRgb(rainbow, [248, 249, 252], 0.44);

        const isSilver = baseLum > 0.48 && baseSat < 0.22;
        const metalBase = isSilver ? mixRgb(baseRaw, [224, 228, 234], 0.52) : baseRaw;
        const metalHi: RGB = isSilver ? [252, 253, 255] : shiftRgb(secondaryRaw, 0.28);

        const sharpFiber = Math.pow(fiberGlow, 0.82);
        rgb = mixRgb(shiftRgb(metalBase, isSilver ? -0.18 : -0.14), metalHi, sharpFiber * 0.9);
        const iridStrength = (isSilver ? 0.32 : 0.19) * (0.28 + 0.72 * Math.abs(fiber));
        rgb = mixRgb(rgb, softPastel, iridStrength);
        const spike = smoothstep(0.58, 0.98, fiberGlow);
        rgb = mixRgb(rgb, [255, 255, 255], spike * 0.58);
        alpha = isSilver ? 0.93 : 0.98;
        grooveStrength = 0.86;
      } else if (finish === "galaxy") {
        const qx = fbm2d(nWarp, rx * 1.8, ry * 1.8, 3);
        const qy = fbm2d(nWarp, rx * 1.8 + 4.7, ry * 1.8 + 2.1, 3);
        const c1 = smoothstep(
          0.32,
          0.82,
          fbm2d(nMain, rx * 2.3 + qx * 2.2, ry * 2.3 + qy * 2.2, 4),
        );
        const c2 = smoothstep(
          0.42,
          0.86,
          fbm2d(nFine, rx * 3.1 + qy * 2.1 + 9.2, ry * 3.1 + qx * 2.1 + 3.8, 3),
        );
        const smoky = fbm2d(nMain, rx * 1.6 + 6.4, ry * 1.6 + 1.5, 3);
        const rimThick = smoothstep(0.84, 0.995, r);

        rgb = mixRgb(galaxyBase, nebula1, c1 * (rgbLum(nebula1) < 0.28 ? 0.52 : 0.36));
        rgb = mixRgb(rgb, nebula2, c2 * (tertiaryRaw ? 0.34 : 0.22));
        const dust = (noise2d(nFine, nx * 38, ny * 38) * 0.5 + 0.5 - 0.5) * 0.05;
        rgb = shiftRgb(rgb, dust);
        alpha = lerp(0.76, 0.9, smoky * 0.4 + c1 * 0.3 + c2 * 0.16 + rimThick * 0.28);
        grooveStrength = 0.95;
      } else if (finish === "striped") {
        const sAlong = nx * stripeCos + ny * stripeSin;
        const sPerp = -nx * stripeSin + ny * stripeCos;
        const warp =
          (fbm2d(nWarp, sAlong * 2.2 + seedOffX, sPerp * 1.8 + seedOffY, 4) - 0.5) * 0.34 +
          Math.sin(sPerp * 4.2 + rot) * 0.05;
        const u = clamp01((sAlong + warp + 1.0) * 0.5);
        const pos = u * stripeCount;
        const bandIdx = Math.floor(pos);
        const frac = pos - bandIdx;

        const palette: RGB[] = tertiaryRaw
          ? [baseRaw, secondaryRaw, tertiaryRaw]
          : [baseRaw, secondaryRaw];
        const curr = palette[((bandIdx % palette.length) + palette.length) % palette.length];
        const next =
          palette[(((bandIdx + 1) % palette.length) + palette.length) % palette.length];
        const seamMix = smoothstep(0.9, 1.0, frac);
        const compound = (fbm2d(nFine, rx * 4.2, ry * 4.2, 3) - 0.5) * 0.07;
        rgb = shiftRgb(mixRgb(curr, next, seamMix), compound);
        const currPale = rgbLum(curr) > 0.66 && rgbSat(curr) < 0.2;
        const nextPale = rgbLum(next) > 0.66 && rgbSat(next) < 0.2;
        alpha = lerp(currPale ? 0.85 : 0.98, nextPale ? 0.85 : 0.98, seamMix);
        grooveStrength = 1.0;
      } else if (finish === "black") {
        const grain =
          (noise2d(nFine, nx * 42 + seedOffX, ny * 42 + seedOffY) * 0.5 + 0.5 - 0.5) * 0.024;
        const warmth = (fbm2d(nMain, rx * 2.1, ry * 2.1, 3) - 0.5) * 0.022;
        const obsidian: RGB = [19, 20, 24];
        rgb = [
          clamp(obsidian[0] + (grain + warmth) * 255 + 2, 10, 42),
          clamp(obsidian[1] + (grain + warmth * 0.85) * 255 + 1, 10, 42),
          clamp(obsidian[2] + (grain + warmth * 0.7) * 255 + 1, 12, 46),
        ];
        alpha = 1.0;
        grooveStrength = 1.15;
      } else if (finish === "solid") {
        const grain =
          (noise2d(nFine, nx * 36 + seedOffX, ny * 36 + seedOffY) * 0.5 + 0.5 - 0.5) * 0.028;
        const tone = (fbm2d(nMain, rx * 2.2, ry * 2.2, 3) - 0.5) * 0.045;
        const edgeDepth = smoothstep(0.55, 0.99, r);
        rgb = mixRgb(baseRaw, shiftRgb(secondaryRaw, 0.06), (1 - edgeDepth) * 0.14);
        rgb = shiftRgb(rgb, grain + tone - edgeDepth * 0.06);
        alpha = 1.0;
        grooveStrength = 1.04;
      } else if (finish === "glow") {
        // Phosphor grains in milky resin, brightest at the rim and the pressed label lip.
        const cloud = fbm2d(nMain, rx * 3.6, ry * 3.6, 3);
        const grain = noise2d(nFine, rx * 84, ry * 84);
        const rim = smoothstep(0.8, 0.96, r);
        const lip = 1 - smoothstep(labelR, labelR + 0.12, r);
        const edge = rim + lip * 0.7;
        const resin = mixRgb(baseRaw, secondaryRaw, 0.3 + edge * 0.7);
        rgb = shiftRgb(resin, 0.26 + cloud * 0.22 + grain * 0.16 - edge * 0.25);
        rgb = shiftRgb(rgb, 0.76 * smoothstep(0.95, 0.985, r) + 0.55 * lip ** 4);
        grooveStrength = 1.2;
      } else if (finish === "liquid") {
        applyGrooves = false;
        const ly = ny + Math.sin(nx * 2.4 + liquidPhase) * 0.055 + nx * liquidTilt;
        const meniscusDist = ly - liquidLevel;
        const inLiquid = smoothstep(-0.014, 0.014, meniscusDist);
        const rimWall = smoothstep(0.915, 0.985, r);
        const outerLip = 1 - smoothstep(0.955, 0.995, r);

        const isClearAcrylic = baseLum > 0.62 && baseSat < 0.22;
        const shellRgb: RGB = isClearAcrylic
          ? [226, 232, 238]
          : mixRgb(baseRaw, [240, 244, 248], 0.35);
        const shellAlpha = isClearAcrylic ? 0.28 + rimWall * 0.36 : 0.36 + rimWall * 0.32;

        const liqDeep = shiftRgb(secondaryRaw, -0.24);
        const liqGlow = tertiaryRaw ?? shiftRgb(secondaryRaw, 0.32);
        const liqDepth = clamp01((ly - liquidLevel) / 0.95);
        const liqCaustic = fbm2d(nMain, nx * 3.2 + seedOffX, ny * 3.2 + seedOffY, 3);
        let liqRgb = mixRgb(secondaryRaw, liqDeep, liqDepth * 0.68);
        liqRgb = mixRgb(liqRgb, liqGlow, (1 - liqDepth) * 0.42 + (liqCaustic - 0.5) * 0.16);
        const liqAlpha = 0.86 + liqDepth * 0.1;

        rgb = mixRgb(shellRgb, liqRgb, inLiquid);
        alpha = lerp(shellAlpha, liqAlpha, inLiquid);

        const meniscusBand = 1 - smoothstep(0.002, 0.022, Math.abs(meniscusDist));
        if (meniscusBand > 0.01 && r < 0.955) {
          rgb = mixRgb(rgb, mixRgb(liqGlow, [255, 255, 255], 0.68), meniscusBand * 0.78);
          alpha = Math.min(1, alpha + meniscusBand * 0.24);
        }

        const bubbles = hasSecondBubble ? [bubble1, bubble2] : [bubble1];
        for (let b = 0; b < bubbles.length; b++) {
          const bub = bubbles[b];
          const bDist = Math.hypot(nx - bub.x, ny - bub.y);
          if (bDist < bub.r * 1.25 && inLiquid > 0.5) {
            const bInside = 1 - smoothstep(bub.r * 0.82, bub.r * 1.06, bDist);
            const bRim = 1 - smoothstep(0.001, bub.r * 0.28, Math.abs(bDist - bub.r * 0.88));
            const specDist = Math.hypot(
              nx - (bub.x - bub.r * 0.34),
              ny - (bub.y - bub.r * 0.34),
            );
            const bSpec = 1 - smoothstep(0.001, bub.r * 0.26, specDist);
            rgb = mixRgb(rgb, shellRgb, bInside * 0.55);
            alpha = lerp(alpha, 0.48, bInside * 0.6);
            rgb = mixRgb(rgb, [255, 255, 255], Math.max(bRim * 0.52, bSpec * 0.92));
            alpha = Math.min(1, alpha + Math.max(bRim, bSpec) * 0.3);
          }
        }

        const wallHighlight = rimWall * outerLip;
        rgb = mixRgb(rgb, [255, 255, 255], wallHighlight * 0.42);
      }

      if (applyGrooves) {
        const gWave = sampleLut(grooves.wave, r);
        const gPass = sampleLut(grooves.passage, r);
        const gGap = sampleLut(grooves.gap, r);
        const gRun = sampleLut(grooves.runout, r);

        const pixLum = rgbLum(rgb);
        const lightDelta = pixLum < 0.35 ? 16 : pixLum < 0.65 ? 12 : 10;
        const gMod = (gWave * 0.72 + (gPass - 0.5) * 0.34) * lightDelta * grooveStrength;
        const gapGloss = gGap * (pixLum < 0.4 ? -7 : -6);
        const runoutGlint = gRun * 11;

        const leadInRim = 1 - smoothstep(0.002, 0.011, Math.abs(r - 0.971));
        const bevelDark = smoothstep(0.986, 0.999, r);
        const delta = gMod + gapGloss + runoutGlint + leadInRim * 11 - bevelDark * 26;

        rgb = [
          clamp(rgb[0] + delta, 0, 255),
          clamp(rgb[1] + delta, 0, 255),
          clamp(rgb[2] + delta, 0, 255),
        ];

        if (alpha < 0.92 && gWave > 0) {
          alpha = clamp01(alpha + gWave * 0.025 + leadInRim * 0.05);
        }
      } else {
        const leadInRim = 1 - smoothstep(0.002, 0.01, Math.abs(r - 0.972));
        const bevelDark = smoothstep(0.988, 0.999, r);
        const delta = leadInRim * 16 - bevelDark * 22;
        rgb = [
          clamp(rgb[0] + delta, 0, 255),
          clamp(rgb[1] + delta, 0, 255),
          clamp(rgb[2] + delta, 0, 255),
        ];
      }

      data[idx] = Math.round(rgb[0]);
      data[idx + 1] = Math.round(rgb[1]);
      data[idx + 2] = Math.round(rgb[2]);
      data[idx + 3] = Math.round(clamp01(alpha) * discMask * 255);
    }
  }

  if (finish === "galaxy") {
    splatGalaxyGlitter(data, size, seed, labelR, nebula1, tertiaryRaw, mini);
  }

  return data;
}

export function renderGroovesOverlayPixels(size: number): Uint8ClampedArray {
  const s = normalizeTextureSize(size, DEFAULT_FULL_SIZE);
  const data = new Uint8ClampedArray(s * s * 4);
  const half = s * 0.5;
  const mini = s <= 160;
  const labelR = mini ? MINI_LABEL_R : FULL_LABEL_R;
  const grooves = getGrooveProfile(s, mini);
  const aaWidth = 1.6 / half;

  for (let py = 0; py < s; py++) {
    const ny = (py + 0.5 - half) / half;
    const ny2 = ny * ny;
    for (let px = 0; px < s; px++) {
      const nx = (px + 0.5 - half) / half;
      const r2 = nx * nx + ny2;
      if (r2 > 1.004) continue;
      const r = Math.sqrt(r2);
      if (r < labelR - aaWidth) continue;

      const discMask =
        (1 - smoothstep(0.996 - aaWidth, 1.0, r)) *
        smoothstep(labelR - aaWidth, labelR + 0.004, r);
      if (discMask <= 0.001) continue;

      const gWave = sampleLut(grooves.wave, r);
      const gPass = sampleLut(grooves.passage, r);
      const gGap = sampleLut(grooves.gap, r);
      const gRun = sampleLut(grooves.runout, r);
      const leadInRim = 1 - smoothstep(0.002, 0.011, Math.abs(r - 0.972));
      const bevelDark = smoothstep(0.986, 0.999, r);

      const signed =
        gWave * 0.72 +
        (gPass - 0.5) * 0.24 -
        gGap * 0.34 +
        gRun * 0.42 +
        leadInRim * 0.55 -
        bevelDark * 0.7;
      const isLight = signed >= 0;
      const alpha = clamp01(Math.abs(signed) * (isLight ? 0.22 : 0.28)) * discMask;

      const idx = (py * s + px) * 4;
      data[idx] = isLight ? 255 : 10;
      data[idx + 1] = isLight ? 255 : 12;
      data[idx + 2] = isLight ? 255 : 16;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }

  return data;
}

export function renderSheenOverlayPixels(isDark: boolean, size: number): Uint8ClampedArray {
  const s = normalizeTextureSize(size, DEFAULT_FULL_SIZE);
  const data = new Uint8ClampedArray(s * s * 4);
  const half = s * 0.5;
  const mini = s <= 160;
  const labelR = mini ? MINI_LABEL_R : FULL_LABEL_R;
  const grooves = getGrooveProfile(s, mini);
  const aaWidth = 1.6 / half;

  const axisAngle = (-132 * Math.PI) / 180;
  const flankAngle = (-156 * Math.PI) / 180;
  const axCos = Math.cos(axisAngle);
  const axSin = Math.sin(axisAngle);
  const flCos = Math.cos(flankAngle);
  const flSin = Math.sin(flankAngle);
  const valCos = -axSin;
  const valSin = axCos;

  for (let py = 0; py < s; py++) {
    const ny = (py + 0.5 - half) / half;
    const ny2 = ny * ny;
    for (let px = 0; px < s; px++) {
      const nx = (px + 0.5 - half) / half;
      const r2 = nx * nx + ny2;
      if (r2 > 1.004) continue;
      const r = Math.sqrt(r2);
      if (r < labelR - aaWidth) continue;

      const discMask =
        (1 - smoothstep(0.996 - aaWidth, 1.0, r)) *
        smoothstep(labelR - aaWidth, labelR + 0.004, r);
      if (discMask <= 0.001) continue;

      const ux = nx / (r || 1);
      const uy = ny / (r || 1);

      const cMain = Math.abs(ux * axCos + uy * axSin);
      const cFlank = Math.abs(ux * flCos + uy * flSin);
      const cValley = Math.abs(ux * valCos + uy * valSin);
      const upperLeftBias = clamp01(0.84 + 0.2 * (ux * axCos + uy * axSin));

      const broadWedge = Math.pow(cMain, 6) * 0.28;
      const midLobe = Math.pow(cMain, 22) * 0.44;
      const sharpBeam = Math.pow(cMain, 84) * 0.32;
      const flankLobe = Math.pow(cFlank, 16) * 0.18;

      const gWave = sampleLut(grooves.wave, r);
      const gPass = sampleLut(grooves.passage, r);
      const gGap = sampleLut(grooves.gap, r);
      const inDeadWax = r < GROOVE_INNER_R ? 1 : 0;
      const sparkle = inDeadWax ? 1.12 : 0.72 + gWave * 0.3 + gPass * 0.22 + gGap * 0.24;

      const radialFade =
        smoothstep(labelR, labelR + 0.028, r) * (1 - smoothstep(0.962, 1.0, r) * 0.22);
      const whiteSpec =
        (broadWedge + midLobe + sharpBeam + flankLobe) * upperLeftBias * sparkle * radialFade;

      const fresnelZone = smoothstep(0.955, 0.992, r) * (1 - smoothstep(0.992, 1.0, r));
      const fresnelLight = fresnelZone * (0.18 + 0.3 * Math.pow(cMain, 3));
      const outerBevel = smoothstep(0.988, 0.999, r) * (isDark ? 0.38 : 0.3);

      const labelRecess =
        (1 - smoothstep(labelR, labelR + 0.036, r)) *
        smoothstep(labelR - 0.002, labelR + 0.002, r);
      const labelShadow = labelRecess * labelRecess * (isDark ? 0.38 : 0.26);
      const labelLipLight =
        (1 - smoothstep(0.001, 0.01, Math.abs(r - (labelR + 0.005)))) *
        (0.18 + 0.2 * upperLeftBias);

      const valleyShadow = Math.pow(cValley, 4.5) * (isDark ? 0.16 : 0.08) * radialFade;

      const lightAmt = whiteSpec * (isDark ? 0.94 : 0.98) + fresnelLight + labelLipLight;
      const darkAmt = valleyShadow + labelShadow + outerBevel;

      const netAlpha = clamp01(lightAmt + darkAmt - lightAmt * darkAmt) * discMask;
      const idx = (py * s + px) * 4;
      if (netAlpha <= 0.002) {
        data[idx + 3] = 0;
        continue;
      }

      const lightWeight = lightAmt / (lightAmt + darkAmt || 1e-6);
      const lum = Math.round(lerp(isDark ? 8 : 14, 255, lightWeight));
      data[idx] = lum;
      data[idx + 1] = lum;
      data[idx + 2] = clamp(lum + Math.round(lightWeight * 3), 0, 255);
      data[idx + 3] = Math.round(netAlpha * 255);
    }
  }

  return data;
}
