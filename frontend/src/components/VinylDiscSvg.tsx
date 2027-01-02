import {
  memo,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  acquireLiquidSim,
  renderStaticLiquidFrame,
} from "../lib/liquidSim";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { withMediaArtWidth } from "../lib/coverUrl";
import { getDiscFaceImage, type VinylDiscSpec } from "../lib/vinylPressing";
import { OpticalDiscSvg } from "./OpticalDiscSvg";
import {
  buildDiscTextureKey,
  buildGroovesOverlayKey,
  buildSheenOverlayKey,
  canRenderCanvasTextures,
  peekVinylDiscTextureUrl,
  peekVinylGroovesOverlayUrl,
  peekVinylSheenOverlayUrl,
  requestVinylDiscTextureUrl,
  requestVinylGroovesOverlayUrl,
  requestVinylSheenOverlayUrl,
} from "../lib/vinylTexture";
import { DEFAULT_MINI_SIZE } from "../lib/vinylTextureCore";

interface VinylDiscSvgProps {
  disc: VinylDiscSpec;
  uid: string;
  mini?: boolean;
  /** Request full saved media-art resolution (omit ?w=256 / ?w=384) for zoom inspection. */
  fullRes?: boolean;
  liveLiquid?: boolean;
  miniSpinState?: "running" | "paused";
  discIdx?: number;
  patternSeed?: string;
  coverSrc?: string | null;
  paused?: boolean;
  playing?: boolean;
  sideLabel?: string;
  isBackFace?: boolean;
  /** Enable pointer/tilt-driven conic specular wedge over the groove annulus. */
  enableSpecularLight?: boolean;
  /** Enable warm tungsten lamp backlight transmission on eligible vinyl finishes. */
  lampBacklight?: boolean;
  onHitClick?: (e: ReactMouseEvent<SVGCircleElement>) => void;
  onHitPointerDown?: (e: ReactPointerEvent<SVGCircleElement>) => void;
  onHitPointerMove?: (e: ReactPointerEvent<SVGCircleElement>) => void;
  onHitPointerLeave?: (e: ReactPointerEvent<SVGCircleElement>) => void;
}

type Pt = [number, number];

interface SwirlRibbon {
  d: string;
  fill: string;
  op: number;
  veinD?: string;
  veinFill?: string;
  veinOp?: number;
}

interface StripeBand {
  d: string;
  bleedD: string;
  fill: string;
  bleedFill: string;
  op: number;
}

interface SplatItem {
  points: string;
  fill: string;
  op: number;
  dots: Array<{ cx: number; cy: number; rx: number; ry: number; rot: number; op: number }>;
}

interface GalaxyCloud {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rot: number;
  col: string;
}

interface GalaxySpeck {
  cx: number;
  cy: number;
  r: number;
  op: number;
}

interface SmokeCloud {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rot: number;
  fx: number;
  fy: number;
  col: string;
  peakOp: number;
  midOp: number;
  outerOp: number;
  layerOp: number;
}

interface LiquidPoolFrame {
  d: string;
  depthD: string;
  highlightD: string;
  specularD: string;
}

interface LiquidPool {
  d: string;
  depthD: string;
  highlightD: string;
  specularD: string;
  frames: LiquidPoolFrame[];
  morphDur: string;
  morphBegin: string;
  gradX1: number;
  gradY1: number;
  gradX2: number;
  gradY2: number;
  fillOp: number;
  depthOp: number;
}

interface LiquidGlobuleFrame {
  d: string;
  specCx: number;
  specCy: number;
  specRot: number;
}

interface LiquidGlobule {
  d: string;
  specCx: number;
  specCy: number;
  specRx: number;
  specRy: number;
  specRot: number;
  frames: LiquidGlobuleFrame[];
  morphDur: string;
  morphBegin: string;
  op: number;
}

interface LiquidBubble {
  cx: number;
  cy: number;
  r: number;
  inPool: boolean;
  dx: number;
  dy: number;
  dur: string;
  begin: string;
}

interface ProceduralData {
  ribbons: SwirlRibbon[];
  stripeRot: number;
  stripeBands: StripeBand[];
  splats: SplatItem[];
  looseDots: Array<{ cx: number; cy: number; r: number; fill: string; op: number }>;
  clouds: GalaxyCloud[];
  specks: GalaxySpeck[];
  smokeClouds: SmokeCloud[];
  liquidPools: LiquidPool[];
  liquidGlobules: LiquidGlobule[];
  bubbles: LiquidBubble[];
}

const EMPTY_PROC: ProceduralData = {
  ribbons: [],
  stripeRot: 0,
  stripeBands: [],
  splats: [],
  looseDots: [],
  clouds: [],
  specks: [],
  smokeClouds: [],
  liquidPools: [],
  liquidGlobules: [],
  bubbles: [],
};

function makeRng(seedStr: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // Extra avalanche so sequential UIDs like "31049534-0" / "31049534-1" diverge cleanly
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = hex.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function shiftHexLuminance(hex: string, factor: number): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return hex;
  const adjust = (ch: number) => {
    const val = factor >= 0 ? ch + (255 - ch) * factor : ch * (1 + factor);
    return Math.max(0, Math.min(255, Math.round(val)));
  };
  return `#${adjust(rgb[0]).toString(16).padStart(2, "0")}${adjust(rgb[1]).toString(16).padStart(2, "0")}${adjust(rgb[2]).toString(16).padStart(2, "0")}`;
}

function hexLuminance(hex: string): number {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0.5;
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function f1(n: number): string {
  return n.toFixed(1);
}

/** Closed smooth Catmull-Rom spline converted to cubic Bezier segments. */
function closedCatmullRomPath(pts: Pt[], tension = 0.18): string {
  const n = pts.length;
  if (n < 3) return "";
  let d = `M ${f1(pts[0][0])} ${f1(pts[0][1])}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    const cp1x = p1[0] + (p2[0] - p0[0]) * tension;
    const cp1y = p1[1] + (p2[1] - p0[1]) * tension;
    const cp2x = p2[0] - (p3[0] - p1[0]) * tension;
    const cp2y = p2[1] - (p3[1] - p1[1]) * tension;
    d += ` C ${f1(cp1x)} ${f1(cp1y)}, ${f1(cp2x)} ${f1(cp2y)}, ${f1(p2[0])} ${f1(p2[1])}`;
  }
  return `${d} Z`;
}

/** Open smooth Catmull-Rom spline for specular highlights and meniscus crests. */
function openCatmullRomPath(pts: Pt[], tension = 0.18): string {
  const n = pts.length;
  if (n < 2) return "";
  if (n === 2) {
    return `M ${f1(pts[0][0])} ${f1(pts[0][1])} L ${f1(pts[1][0])} ${f1(pts[1][1])}`;
  }
  let d = `M ${f1(pts[0][0])} ${f1(pts[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(n - 1, i + 2)];
    const cp1x = p1[0] + (p2[0] - p0[0]) * tension;
    const cp1y = p1[1] + (p2[1] - p0[1]) * tension;
    const cp2x = p2[0] - (p3[0] - p1[0]) * tension;
    const cp2y = p2[1] - (p3[1] - p1[1]) * tension;
    d += ` C ${f1(cp1x)} ${f1(cp1y)}, ${f1(cp2x)} ${f1(cp2y)}, ${f1(p2[0])} ${f1(p2[1])}`;
  }
  return d;
}

/** Organic wavy horizontal band across the rotated 264x264 canvas (with bleed overshoot). */
function buildStripeBandPath(
  yTop: number,
  yBot: number,
  ampTop: number,
  ampBot: number,
  freqTop: number,
  freqBot: number,
  phaseTop: number,
  phaseBot: number,
  skew: number,
  bleedPad: number,
): string {
  const steps = 10;
  const x0 = -36;
  const x1 = 300;
  const topPts: Pt[] = [];
  const botPts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const drift = (t - 0.5) * skew;
    const wTop =
      Math.sin(t * Math.PI * freqTop + phaseTop) * ampTop +
      Math.sin(t * Math.PI * (freqTop * 1.9) + phaseTop * 1.3) * ampTop * 0.3;
    const wBot =
      Math.sin(t * Math.PI * freqBot + phaseBot) * ampBot +
      Math.sin(t * Math.PI * (freqBot * 1.8) + phaseBot * 1.2) * ampBot * 0.3;
    topPts.push([x, yTop - bleedPad + drift + wTop]);
    botPts.push([x, yBot + bleedPad + drift + wBot]);
  }
  let d = openCatmullRomPath(topPts, 0.16);
  const revBot = botPts.slice().reverse();
  d += ` L ${f1(revBot[0][0])} ${f1(revBot[0][1])}`;
  for (let i = 0; i < revBot.length - 1; i++) {
    const p0 = revBot[Math.max(0, i - 1)];
    const p1 = revBot[i];
    const p2 = revBot[i + 1];
    const p3 = revBot[Math.min(revBot.length - 1, i + 2)];
    const cp1x = p1[0] + (p2[0] - p0[0]) * 0.16;
    const cp1y = p1[1] + (p2[1] - p0[1]) * 0.16;
    const cp2x = p2[0] - (p3[0] - p1[0]) * 0.16;
    const cp2y = p2[1] - (p3[1] - p1[1]) * 0.16;
    d += ` C ${f1(cp1x)} ${f1(cp1y)}, ${f1(cp2x)} ${f1(cp2y)}, ${f1(p2[0])} ${f1(p2[1])}`;
  }
  return `${d} Z`;
}

/** Tapered closed curved swirl/marble stream anchored behind label and sweeping off disc rim. */
function buildSwirlStream(
  c: number,
  aStart: number,
  sweep: number,
  rStart: number,
  rEnd: number,
  maxWidth: number,
  rng: () => number,
  offsetFactor = 0,
): string {
  const samples = 11;
  const waveFreq = 1.4 + rng() * 1.8;
  const wavePhase = rng() * Math.PI * 2;
  const flareBias = 0.38 + rng() * 0.34;
  const leftPts: Pt[] = [];
  const rightPts: Pt[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    // Ease radial outward flow with subtle swirl twist
    const r = rStart + (rEnd - rStart) * Math.pow(t, 0.92 + rng() * 0.04);
    const twist = Math.pow(t, 1.08) * sweep;
    const wobble = Math.sin(t * Math.PI * waveFreq + wavePhase) * (0.09 + 0.08 * t);
    const ang = aStart + twist + wobble;
    // Taper gently at label and flare naturally outward like pressed molten PVC
    const profile =
      (0.28 + 0.72 * Math.pow(t, 0.65)) *
      (0.65 + 0.35 * Math.sin(t * Math.PI * (0.85 + flareBias) + wavePhase * 0.4));
    const hw = Math.max(1.2, maxWidth * 0.5 * profile);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    // Tangential/normal vector perpendicular to radial flow
    const nx = -sin;
    const ny = cos;
    const cx = c + cos * r + nx * offsetFactor * hw;
    const cy = c + sin * r + ny * offsetFactor * hw;
    leftPts.push([cx + nx * hw, cy + ny * hw]);
    rightPts.push([cx - nx * hw, cy - ny * hw]);
  }
  return closedCatmullRomPath(leftPts.concat(rightPts.reverse()), 0.16);
}

/** Sample one morph frame of a curved oil/liquid pocket with fixed point counts for smooth SVG interpolation. */
function sampleArcPoolFrame(
  c: number,
  aStart: number,
  aSpan: number,
  anchor: "outer" | "inner" | "bridge",
  thickness: number,
  samples: number,
  lobeFreq: number,
  lobePhase: number,
  driftPhase: number,
  driftAmp: number,
  waistPull: number,
  capPower: number,
  gravitySagY: number,
): LiquidPoolFrame {
  const rInnerWall = 53.5;
  const rOuterWall = 121.2;
  const outerPts: Pt[] = [];
  const innerPts: Pt[] = [];
  const depthOuterPts: Pt[] = [];
  const depthInnerPts: Pt[] = [];
  const highlightPts: Pt[] = [];
  const specPts: Pt[] = [];

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const a = aStart + t * aSpan;
    const env = Math.pow(Math.max(0.0001, Math.sin(t * Math.PI)), capPower);
    const wave = waistPull + (1 - waistPull) * (0.5 + 0.5 * Math.sin(t * Math.PI * lobeFreq + lobePhase));
    const drift = Math.sin(t * Math.PI * (0.85 + (anchor === "bridge" ? 0.65 : 0.3)) + driftPhase) * driftAmp;

    let baseCenterR: number;
    if (anchor === "outer") {
      baseCenterR = 104 - thickness * 0.26 + drift * 0.55;
    } else if (anchor === "inner") {
      baseCenterR = 70 + thickness * 0.28 + drift * 0.5;
    } else {
      baseCenterR = 87 + drift;
    }

    const hw = Math.max(i === 0 || i === samples ? 0.6 : 3.2, thickness * 0.5 * env * wave);
    let rOut = baseCenterR + hw;
    let rIn = baseCenterR - hw;

    // Cling smoothly along the acrylic outer/inner wall for capillary realism
    if (anchor === "outer" && t > 0.1 && t < 0.9) {
      rOut = Math.min(rOuterWall, Math.max(rOut, rOuterWall - 2.2 - (1 - env) * 14));
      rIn = clamp(rIn, rInnerWall + 3.5, rOut - (i === 0 || i === samples ? 1.0 : 5.5));
    } else if (anchor === "inner" && t > 0.1 && t < 0.9) {
      rIn = Math.max(rInnerWall, Math.min(rIn, rInnerWall + 2.2 + (1 - env) * 14));
      rOut = clamp(rOut, rIn + (i === 0 || i === samples ? 1.0 : 5.5), rOuterWall - 3.5);
    } else {
      rOut = clamp(rOut, rInnerWall + 5, rOuterWall);
      rIn = clamp(rIn, rInnerWall, rOut - (i === 0 || i === samples ? 1.0 : 5.5));
    }

    // Gravity sag in polar coordinates keeps rOut > rIn everywhere so pools never pinch or self-intersect
    const gravAngPull = gravitySagY * 0.011 * Math.cos(a) * (0.45 + 0.55 * env);
    const gravRadPull = gravitySagY * 0.65 * Math.sin(a) * (0.35 + 0.65 * env);
    const cos = Math.cos(a + gravAngPull);
    const sin = Math.sin(a + gravAngPull);
    const minSpan = i === 0 || i === samples ? 0.6 : 5.5;
    const gIn = clamp(rIn + gravRadPull, rInnerWall, rOuterWall - minSpan);
    const gOut = clamp(rOut + gravRadPull, gIn + minSpan, rOuterWall);
    const ptAt = (r: number): Pt => [c + cos * r, c + sin * r];

    if (i === 0 || i === samples) {
      outerPts.push(ptAt((gOut + gIn) * 0.5));
    } else {
      outerPts.push(ptAt(gOut));
      innerPts.push(ptAt(gIn));
    }

    // Inner depth core inset ~28% for viscous oil thickness
    if (i >= 1 && i <= samples - 1) {
      const rMid = (gOut + gIn) * 0.5;
      const coreHw = Math.max(1.6, (gOut - gIn) * 0.35);
      depthOuterPts.push(ptAt(Math.min(gOut - 0.8, rMid + coreHw * 1.1)));
      depthInnerPts.push(ptAt(Math.max(gIn + 0.8, rMid - coreHw * 0.78)));

      // Subtle capillary meniscus arc only across the mid-belly so caps stay natural
      if (t >= 0.16 && t <= 0.84) {
        const hR = anchor === "outer" ? gIn + 2.0 : gOut - 2.0;
        highlightPts.push(ptAt(clamp(hR, gIn + 0.8, gOut - 0.8)));
      }
      if (t >= 0.24 && t <= 0.58) {
        const sR = gOut - (gOut - gIn) * 0.26;
        specPts.push(ptAt(clamp(sR, gIn + 0.8, gOut - 0.8)));
      }
    }
  }

  const loopPts = outerPts.concat(innerPts.reverse());
  const depthPts = depthOuterPts.concat(depthInnerPts.reverse());
  return {
    d: closedCatmullRomPath(loopPts, 0.17),
    depthD: depthPts.length >= 4 ? closedCatmullRomPath(depthPts, 0.18) : "",
    highlightD: highlightPts.length >= 3 ? openCatmullRomPath(highlightPts, 0.18) : "",
    specularD: specPts.length >= 2 ? openCatmullRomPath(specPts, 0.18) : "",
  };
}

/** Organic curved oil/liquid pocket with gravity-reactive shape-morph frames inside the 360-deg chamber. */
function buildArcPool(
  c: number,
  aStart: number,
  aSpan: number,
  anchor: "outer" | "inner" | "bridge",
  thickness: number,
  rng: () => number,
  mini: boolean,
): LiquidPool {
  const samples = Math.max(8, Math.round(aSpan * 11));
  const lobeFreq = 1.6 + rng() * 2.2;
  const lobePhase = rng() * Math.PI * 2;
  const driftPhase = rng() * Math.PI * 2;
  const driftAmp = anchor === "bridge" ? 13 + rng() * 10 : 4 + rng() * 6;
  const waistPull = 0.5 + rng() * 0.3;
  const capPower = 0.5 + rng() * 0.2;
  const midA = aStart + aSpan * 0.5;
  // Gravity cues: right side pulls clockwise downward; bottom pools spread wider against outer rim
  const gravTang = Math.cos(midA);
  const gravRad = Math.sin(midA);
  const f0 = sampleArcPoolFrame(
    c,
    aStart,
    aSpan,
    anchor,
    thickness,
    samples,
    lobeFreq,
    lobePhase,
    driftPhase,
    driftAmp,
    waistPull,
    capPower,
    0,
  );
  const frames: LiquidPoolFrame[] = mini
    ? [f0]
    : [
        f0,
        sampleArcPoolFrame(
          c,
          aStart + gravTang * 0.08 + 0.025,
          clamp(aSpan * (1.06 + gravRad * 0.06), 0.38, 1.72),
          anchor,
          thickness * (0.94 + Math.max(0, gravRad) * 0.16),
          samples,
          lobeFreq,
          lobePhase + 0.72,
          driftPhase + 0.48,
          driftAmp * 1.12,
          waistPull,
          capPower,
          3.2,
        ),
        sampleArcPoolFrame(
          c,
          aStart + gravTang * 0.12 - 0.035,
          clamp(aSpan * (0.92 - gravRad * 0.04), 0.36, 1.68),
          anchor,
          thickness * (1.12 - Math.max(0, -gravRad) * 0.08),
          samples,
          lobeFreq,
          lobePhase + 1.48,
          driftPhase + 0.96,
          driftAmp * 0.9,
          waistPull,
          capPower,
          5.0,
        ),
        sampleArcPoolFrame(
          c,
          aStart - gravTang * 0.05 - 0.015,
          clamp(aSpan * 1.03, 0.38, 1.7),
          anchor,
          thickness * 0.97,
          samples,
          lobeFreq,
          lobePhase + 2.15,
          driftPhase + 1.42,
          driftAmp * 1.06,
          waistPull,
          capPower,
          1.6,
        ),
      ];
  return {
    ...f0,
    frames,
    morphDur: `${(7.0 + rng() * 3.8).toFixed(1)}s`,
    morphBegin: `${(-rng() * 6.5).toFixed(2)}s`,
    gradX1: clamp(0.5 - Math.cos(midA) * 0.45, 0, 1),
    gradY1: clamp(0.5 - Math.sin(midA) * 0.45, 0, 1),
    gradX2: clamp(0.5 + Math.cos(midA) * 0.45, 0, 1),
    gradY2: clamp(0.5 + Math.sin(midA) * 0.45, 0, 1),
    fillOp: 0.86 + rng() * 0.12,
    depthOp: 0.44 + rng() * 0.28,
  };
}

function sampleGlobuleFrame(
  c: number,
  ang: number,
  rad: number,
  tangLen: number,
  normLen: number,
  h2: number,
  h3: number,
  curveAmt: number,
  tanJitter: number,
  gravitySagY: number,
): LiquidGlobuleFrame {
  const cx = c + Math.cos(ang) * rad;
  const cy = c + Math.sin(ang) * rad + gravitySagY;
  const tangent = ang + Math.PI * 0.5 + tanJitter;
  const cosT = Math.cos(tangent);
  const sinT = Math.sin(tangent);
  const verts = 8;
  const pts: Pt[] = [];
  for (let k = 0; k < verts; k++) {
    const t = (k / verts) * Math.PI * 2;
    const mod = 1 + 0.22 * Math.sin(t * 2 + h2) + 0.12 * Math.cos(t * 3 + h3);
    const lx = Math.cos(t) * tangLen * mod;
    const bend = Math.cos(t) * Math.cos(t) * curveAmt;
    const ly = Math.sin(t) * normLen * mod + bend;
    const px = cx + lx * cosT - ly * sinT;
    const py = cy + lx * sinT + ly * cosT;
    const dx = px - c;
    const dy = py - c;
    const dist = Math.hypot(dx, dy) || 1;
    const cd = clamp(dist, 56.5, 118.5);
    pts.push([c + (dx / dist) * cd, c + (dy / dist) * cd]);
  }
  const cdCenter = clamp(Math.hypot(cx - c, cy - c) || 1, 58, 115);
  const baseAng = Math.atan2(cy - c, cx - c);
  const scx = c + Math.cos(baseAng) * cdCenter;
  const scy = c + Math.sin(baseAng) * cdCenter;
  return {
    d: closedCatmullRomPath(pts, 0.21),
    specCx: scx - cosT * tangLen * 0.24 + sinT * normLen * 0.22,
    specCy: scy - sinT * tangLen * 0.24 - cosT * normLen * 0.22,
    specRot: Math.round((tangent * 180) / Math.PI),
  };
}

/** Smooth deformed curved droplet/globule with gentle squish/stretch morph frames inside the ring. */
function buildGlobule(
  c: number,
  ang: number,
  rad: number,
  tangLen: number,
  normLen: number,
  rng: () => number,
  mini: boolean,
): LiquidGlobule {
  const h2 = rng() * Math.PI * 2;
  const h3 = rng() * Math.PI * 2;
  const curveAmt = (rng() - 0.35) * normLen * 0.65;
  const tanJitter = (rng() - 0.5) * 0.32;
  const gravTang = Math.cos(ang);
  const f0 = sampleGlobuleFrame(c, ang, rad, tangLen, normLen, h2, h3, curveAmt, tanJitter, 0);
  const frames: LiquidGlobuleFrame[] = mini
    ? [f0]
    : [
        f0,
        sampleGlobuleFrame(
          c,
          ang + gravTang * 0.055 + 0.02,
          clamp(rad + 1.8, 62, 113),
          tangLen * 1.12,
          normLen * 0.88,
          h2 + 0.65,
          h3 + 0.82,
          curveAmt * 1.2,
          tanJitter + 0.06,
          2.0,
        ),
        sampleGlobuleFrame(
          c,
          ang + gravTang * 0.09 - 0.025,
          clamp(rad - 1.4, 62, 113),
          tangLen * 0.9,
          normLen * 1.14,
          h2 + 1.38,
          h3 + 1.64,
          curveAmt * 0.65,
          tanJitter - 0.05,
          3.4,
        ),
        sampleGlobuleFrame(
          c,
          ang - gravTang * 0.03,
          clamp(rad + 0.8, 62, 113),
          tangLen * 1.05,
          normLen * 0.95,
          h2 + 2.1,
          h3 + 2.38,
          curveAmt * 1.08,
          tanJitter + 0.03,
          1.1,
        ),
      ];
  return {
    ...f0,
    specRx: Math.max(1.0, tangLen * 0.36),
    specRy: Math.max(0.55, normLen * 0.2),
    frames,
    morphDur: `${(6.2 + rng() * 3.4).toFixed(1)}s`,
    morphBegin: `${(-rng() * 5.5).toFixed(2)}s`,
    op: 0.8 + rng() * 0.18,
  };
}

const GroovedDiscSvg = memo(function GroovedDiscSvg({
  disc,
  uid,
  mini = false,
  fullRes = false,
  liveLiquid,
  miniSpinState,
  discIdx = 0,
  patternSeed,
  coverSrc = null,
  paused = false,
  playing = false,
  sideLabel,
  isBackFace = false,
  enableSpecularLight = false,
  lampBacklight = false,
  onHitClick,
  onHitPointerDown,
  onHitPointerMove,
  onHitPointerLeave,
}: VinylDiscSvgProps) {
  const safeId = useMemo(
    () => `vd-${uid.replace(/[^a-zA-Z0-9]/g, "")}-${mini ? "m" : "f"}`,
    [uid, mini],
  );
  const seed = patternSeed ?? uid;
  const reducedMotion = prefersReducedMotion();
  const animateLiquid = !mini && !reducedMotion && liveLiquid !== false;
  const showSpecular = Boolean(enableSpecularLight && !mini && !disc.optical && !reducedMotion);
  const showLampBacklight = Boolean(lampBacklight && !mini && !disc.optical);

  const c = 132;
  const R = 129;
  const discOpacity =
    disc.finish === "translucent" ? 0.74 : disc.finish === "smoke" ? 0.92 : 1;
  const rotorDelay = `${(-discIdx * 4.3).toFixed(1)}s`;
  const sloshDelay = `${(-discIdx * 2.7).toFixed(1)}s`;
  const labelR =
    disc.size === "7in" ? (mini ? 54 : 56) : disc.size === "10in" ? 49 : mini ? 46 : 44;
  const isPicture = disc.finish === "picture";
  const isSingleSidedBack = Boolean(isBackFace && disc.singleSided);
  const activeArtMode = isBackFace ? disc.backArtMode : disc.frontArtMode;
  const isBlankFace = activeArtMode === "blank";
  const [failedArt, setFailedArt] = useState<string | null>(null);
  const selectedArt = getDiscFaceImage(disc, isBackFace ? "back" : "front");
  const sideArt = selectedArt !== failedArt ? selectedArt : undefined;
  const labelArtSrc = sideArt
    ? (!__IS_SHOWCASE__ && !fullRes ? (withMediaArtWidth(sideArt, 256) ?? sideArt) : sideArt)
    : undefined;
  const isFullDiscFaceArt = !isPicture && activeArtMode === "full" && Boolean(sideArt);
  const pictureSrc = isBlankFace
    ? undefined
    : isPicture
      ? sideArt || coverSrc
      : isFullDiscFaceArt
        ? sideArt
        : undefined;
  const pictureArtSrc = pictureSrc
    ? (!__IS_SHOWCASE__ && !fullRes
        ? (withMediaArtWidth(pictureSrc, mini ? 256 : 384) ?? pictureSrc)
        : pictureSrc)
    : undefined;
  const usePictureCover = Boolean(pictureArtSrc);
  const isGrooveless = isSingleSidedBack && !isPicture;
  const isGlow = disc.finish === "glow";
  const showHalo = isGlow && !mini;
  const isLiquid = disc.finish === "liquid";
  const isLiveLiquid = isLiquid && !isFullDiscFaceArt && (liveLiquid ?? !mini);
  const canvasSize = mini ? 144 : 384;
  const isClearShell = isLiquid && disc.base.toLowerCase() === "#c4c9cf";
  const isDarkOil = isLiquid && hexLuminance(disc.secondary) < 0.14;
  const isSmokeDarkBase = disc.finish === "smoke" && hexLuminance(disc.base) < 0.28;
  const labelLum = hexLuminance(disc.labelColor);
  const labelInkLight = labelLum < 0.42;
  const labelInk = (alpha: number) =>
    labelInkLight
      ? `rgba(246,240,228,${alpha})`
      : `rgba(22,18,14,${alpha})`;
  const formattedSide = sideLabel?.trim().toUpperCase() || "";
  const sidePillW = Math.min(54, Math.max(42, formattedSide.length * 5.6 + 10));

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pausedRef = useRef(paused);
  const prevPausedRef = useRef(paused);
  pausedRef.current = paused;
  const activePlaybackRef = useRef(playing || miniSpinState === "running");
  activePlaybackRef.current = playing || miniSpinState === "running";
  const syncLiquidLoopRef = useRef<(wakeIfRunning?: boolean) => void>(() => {});
  const isBackFaceRef = useRef(isBackFace);
  isBackFaceRef.current = isBackFace;
  const prevReducedBackFaceRef = useRef(isBackFace);

  // Non-blocking cache-first async Web Worker textures (canvasSupported is false in jsdom -> SVG fallback stays intact)
  const canvasSupported = canRenderCanvasTextures();
  const needsDiscTexture = canvasSupported && !isLiveLiquid && !usePictureCover;
  const needsGroovesOverlay = canvasSupported && (isLiveLiquid || (usePictureCover && !isGrooveless));
  const groovesSize = mini ? DEFAULT_MINI_SIZE : undefined;
  const sheenIsDark = isLiveLiquid ? false : mini;
  const sheenSize = mini ? DEFAULT_MINI_SIZE : undefined;

  const discTexKey = useMemo(
    () => (needsDiscTexture ? buildDiscTextureKey({ disc, seed, mini, grooveless: isGrooveless }).key : ""),
    [needsDiscTexture, disc.finish, disc.base, disc.secondary, disc.tertiary, seed, mini, isGrooveless],
  );
  const groovesTexKey = useMemo(
    () => (needsGroovesOverlay ? buildGroovesOverlayKey(groovesSize).key : ""),
    [needsGroovesOverlay, groovesSize],
  );
  const sheenTexKey = useMemo(
    () => (canvasSupported ? buildSheenOverlayKey(sheenIsDark, sheenSize).key : ""),
    [canvasSupported, sheenIsDark, sheenSize],
  );

  const [asyncDiscTex, setAsyncDiscTex] = useState<{ key: string; url: string } | null>(null);
  const [asyncGroovesTex, setAsyncGroovesTex] = useState<{ key: string; url: string } | null>(null);
  const [asyncSheenTex, setAsyncSheenTex] = useState<{ key: string; url: string } | null>(null);

  const cachedTextureUrl = needsDiscTexture
    ? peekVinylDiscTextureUrl({ disc, seed, mini, grooveless: isGrooveless })
    : null;
  const textureUrl = needsDiscTexture
    ? cachedTextureUrl ?? (asyncDiscTex?.key === discTexKey ? asyncDiscTex.url : null)
    : null;

  const cachedGroovesUrl = needsGroovesOverlay ? peekVinylGroovesOverlayUrl(groovesSize) : null;
  const groovesOverlayUrl = needsGroovesOverlay
    ? cachedGroovesUrl ?? (asyncGroovesTex?.key === groovesTexKey ? asyncGroovesTex.url : null)
    : null;

  const cachedSheenUrl = canvasSupported ? peekVinylSheenOverlayUrl(sheenIsDark, sheenSize) : null;
  const sheenOverlayUrl = canvasSupported
    ? cachedSheenUrl ?? (asyncSheenTex?.key === sheenTexKey ? asyncSheenTex.url : null)
    : null;

  useEffect(() => {
    if (!needsDiscTexture || textureUrl !== null) return;
    let cancelled = false;
    void requestVinylDiscTextureUrl({ disc, seed, mini, grooveless: isGrooveless }, "high").then((url) => {
      if (!cancelled && url !== null) {
        setAsyncDiscTex({ key: discTexKey, url });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsDiscTexture, textureUrl, discTexKey, disc.finish, disc.base, disc.secondary, disc.tertiary, seed, mini, isGrooveless]);

  useEffect(() => {
    if (!needsGroovesOverlay || groovesOverlayUrl !== null) return;
    let cancelled = false;
    void requestVinylGroovesOverlayUrl(groovesSize, "high").then((url) => {
      if (!cancelled && url !== null) {
        setAsyncGroovesTex({ key: groovesTexKey, url });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsGroovesOverlay, groovesOverlayUrl, groovesTexKey, groovesSize]);

  useEffect(() => {
    if (!canvasSupported || sheenOverlayUrl !== null) return;
    let cancelled = false;
    void requestVinylSheenOverlayUrl(sheenIsDark, sheenSize, "high").then((url) => {
      if (!cancelled && url !== null) {
        setAsyncSheenTex({ key: sheenTexKey, url });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [canvasSupported, sheenOverlayUrl, sheenTexKey, sheenIsDark, sheenSize]);

  const useLiveLiquidCanvas = isLiveLiquid && canvasSupported;
  const waitingForWorkerTexture =
    canvasSupported && !isLiquid && !isGlow && !usePictureCover && textureUrl === null;

  useLayoutEffect(() => {
    const wasPaused = prevPausedRef.current;
    prevPausedRef.current = paused;
    pausedRef.current = paused;
    activePlaybackRef.current = playing || miniSpinState === "running";
    syncLiquidLoopRef.current(wasPaused && !paused);
  }, [paused, playing, miniSpinState]);

  useLayoutEffect(() => {
    if (!isLiveLiquid) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== canvasSize) canvas.width = canvasSize;
    if (canvas.height !== canvasSize) canvas.height = canvasSize;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    const size = canvas.width || canvasSize;
    if (prefersReducedMotion()) {
      prevReducedBackFaceRef.current = isBackFaceRef.current;
      renderStaticLiquidFrame(ctx, size, seed, disc, isBackFaceRef.current);
      return () => {
        canvas.width = 0;
        canvas.height = 0;
      };
    }

    const handle = acquireLiquidSim(seed, disc);
    handle.render(ctx, size);

    let rafId: number | null = null;
    let lastTime = performance.now();
    let lastRenderTime = lastTime;
    const checkDocumentHidden = () =>
      document.hidden || document.visibilityState === "hidden";
    let isHidden = checkDocumentHidden();
    let isInView = true;
    let wasPausedOrSuspended = !(!isHidden && isInView && !pausedRef.current);

    const stopRaf = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (now: number) => {
      if (isHidden || !isInView || pausedRef.current) {
        rafId = null;
        wasPausedOrSuspended = true;
        return;
      }
      const minInterval = handle.getTargetFrameIntervalMs(activePlaybackRef.current);
      if (minInterval > 0 && !wasPausedOrSuspended && now - lastRenderTime < minInterval - 1) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      if (wasPausedOrSuspended) {
        wasPausedOrSuspended = false;
        lastTime = now;
        lastRenderTime = now;
        handle.render(ctx!, size);
      } else {
        const dt = Math.min(0.033, Math.max(0, (now - lastTime) / 1000));
        lastTime = now;
        lastRenderTime = now;
        const t0 = performance.now();
        handle.stepAt(now, dt > 0 ? dt : 1 / 60);
        handle.render(ctx!, size);
        handle.reportFrameCost(performance.now() - t0);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const syncLoop = (wakeIfRunning = false) => {
      if (isHidden || !isInView || pausedRef.current) {
        wasPausedOrSuspended = true;
        stopRaf();
        return;
      }
      if (wakeIfRunning) {
        handle.wake();
      }
      if (wasPausedOrSuspended) {
        // Synchronously draw the latest shared sim frame before browser paint so
        // unpausing/resuming never flashes a stale pre-pause frame for 1-2 ticks.
        wasPausedOrSuspended = false;
        lastTime = performance.now();
        lastRenderTime = lastTime;
        handle.render(ctx!, size);
      }
      if (rafId === null) {
        lastTime = performance.now();
        lastRenderTime = lastTime;
        rafId = window.requestAnimationFrame(tick);
      }
    };
    syncLiquidLoopRef.current = syncLoop;

    const unsubscribeWake = handle.subscribeWake(() => {
      if (isHidden || !isInView) return;
      if (pausedRef.current) {
        handle.render(ctx!, size);
        return;
      }
      syncLoop();
    });

    const onVisibilityChange = () => {
      isHidden = checkDocumentHidden();
      syncLoop();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            const entry = entries[0];
            if (!entry) return;
            isInView = entry.isIntersecting;
            syncLoop();
          })
        : null;
    io?.observe(canvas);

    syncLoop();

    return () => {
      syncLiquidLoopRef.current = () => {};
      unsubscribeWake();
      stopRaf();
      io?.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      handle.release();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [isLiveLiquid, canvasSize, seed, disc.finish, disc.base, disc.secondary, disc.tertiary, reducedMotion]);

  useEffect(() => {
    if (!isLiveLiquid || !prefersReducedMotion()) {
      prevReducedBackFaceRef.current = isBackFace;
      return;
    }
    if (prevReducedBackFaceRef.current === isBackFace) return;
    prevReducedBackFaceRef.current = isBackFace;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    renderStaticLiquidFrame(ctx, canvas.width || canvasSize, seed, disc, isBackFace);
  }, [isLiveLiquid, canvasSize, isBackFace, seed, disc.finish, disc.base, disc.secondary, disc.tertiary, disc.label, reducedMotion]);

  const procedural = useMemo<ProceduralData>(() => {
    // Skip heavy SVG procedural math when Canvas 2D worker/cache or live liquid canvas handles rendering
    if (textureUrl !== null || useLiveLiquidCanvas || usePictureCover || (canvasSupported && !isLiquid)) {
      return EMPTY_PROC;
    }
    const rng = makeRng(seed);

    if (disc.finish === "swirl") {
      // Tapered closed marbled streams anchored behind label and flowing off the disc edge (zero blunt caps)
      const baseRot = rng() * Math.PI * 2;
      const clusterCount = 2 + Math.floor(rng() * 2); // 2 or 3 dominant swirl sectors
      const clusterAngles = Array.from({ length: clusterCount }, (_, k) =>
        baseRot + (k / clusterCount) * Math.PI * 2 + (rng() - 0.5) * 0.72,
      );
      const ribbonCount = mini ? 5 + Math.floor(rng() * 2) : 7 + Math.floor(rng() * 6); // 7..12 full
      const tertiaryBias = 0.26 + rng() * 0.42;
      const globalSpinDir = rng() < 0.5 ? 1 : -1;
      const twistScale = 0.72 + rng() * 1.15;
      const palette = [
        disc.secondary,
        disc.tertiary || shiftHexLuminance(disc.secondary, 0.24),
        shiftHexLuminance(disc.base, -0.28),
      ];

      const ribbons: SwirlRibbon[] = Array.from({ length: ribbonCount }, (_, i) => {
        const useCluster = i < Math.ceil(ribbonCount * 0.72);
        const ang = useCluster
          ? clusterAngles[i % clusterCount] + (rng() - 0.5) * 1.05
          : baseRot + rng() * Math.PI * 2;
        const dir = rng() < 0.9 ? globalSpinDir : -globalSpinDir;
        const rStart = 24 + rng() * 16; // Starts cleanly behind the center label
        const rEnd = 136 + rng() * 16; // Sweeps cleanly past the clipped disc rim
        const sweep = (0.7 + rng() * 1.45) * twistScale * dir;
        const maxWidth = mini ? 30 + rng() * 22 : 16 + rng() * 34;
        const pick = rng();
        const fill =
          pick < tertiaryBias
            ? palette[1]
            : pick < 0.85 || mini
              ? palette[0]
              : palette[2];
        const hasVein = !mini && maxWidth >= 22 && rng() < 0.72;
        const veinFill = fill === palette[0] ? palette[1] : palette[0];
        return {
          d: buildSwirlStream(c, ang, sweep, rStart, rEnd, maxWidth, rng, 0),
          fill,
          op: mini ? 0.74 + rng() * 0.2 : 0.38 + rng() * 0.36,
          veinD: hasVein
            ? buildSwirlStream(c, ang + (rng() - 0.5) * 0.08, sweep * (0.94 + rng() * 0.14), rStart + 4, rEnd, maxWidth * 0.32, rng, rng() < 0.5 ? 0.6 : -0.6)
            : undefined,
          veinFill: hasVein ? veinFill : undefined,
          veinOp: hasVein ? 0.34 + rng() * 0.28 : undefined,
        };
      });
      return { ...EMPTY_PROC, ribbons };
    }

    if (disc.finish === "striped") {
      // Distinct pressed tri-color / bi-color wavy bands at a seeded angle
      const stripeRot = Math.round(rng() * 180);
      const colors = disc.tertiary
        ? [disc.base, disc.secondary, disc.tertiary]
        : [disc.base, disc.secondary, shiftHexLuminance(disc.base, -0.22)];
      // Permute color order per disc so LP 1/2/3 don't stack identically
      const offset = Math.floor(rng() * colors.length);
      const ordered = colors.map((_, k) => colors[(k + offset) % colors.length]);

      const bandCount = mini ? 4 + Math.floor(rng() * 2) : 5 + Math.floor(rng() * 5); // 5..9 full
      const weights = Array.from({ length: bandCount }, (_, idx) => {
        // Mix bold wide slabs and snappy accent stripes
        const isAccent = !mini && idx > 0 && idx < bandCount - 1 && rng() < 0.36;
        return isAccent ? 0.35 + rng() * 0.35 : 0.85 + rng() * 1.15;
      });
      const totalW = weights.reduce((a, b) => a + b, 0);
      const startY = -12;
      const spanY = 288;
      const skew = (rng() - 0.5) * (mini ? 12 : 24);
      let cursorY = startY;
      let prevAmp = (rng() - 0.5) * (mini ? 5 : 10);
      let prevFreq = 1.4 + rng() * 1.8;
      let prevPhase = rng() * Math.PI * 2;
      const stripeBands: StripeBand[] = [];

      for (let i = 0; i < bandCount; i++) {
        const h = (weights[i] / totalW) * spanY;
        const nextAmp = mini ? (rng() - 0.5) * 6 : (rng() < 0.5 ? 1 : -1) * (3 + rng() * 8.5);
        const nextFreq = 1.3 + rng() * 2.2;
        const nextPhase = rng() * Math.PI * 2;
        const yBot = cursorY + h;
        const fill = ordered[i % ordered.length];
        const nextFill = ordered[(i + 1) % ordered.length];
        stripeBands.push({
          d: buildStripeBandPath(cursorY, yBot, prevAmp, nextAmp, prevFreq, nextFreq, prevPhase, nextPhase, skew, 0),
          bleedD: buildStripeBandPath(cursorY, yBot, prevAmp, nextAmp, prevFreq, nextFreq, prevPhase, nextPhase, skew, mini ? 1.5 : 3.2),
          fill,
          bleedFill: nextFill,
          op: 0.94,
        });
        cursorY = yBot;
        prevAmp = nextAmp;
        prevFreq = nextFreq;
        prevPhase = nextPhase;
      }
      return { ...EMPTY_PROC, stripeRot, stripeBands };
    }

    if (disc.finish === "smoke") {
      // Strictly organic multi-scale off-center radialGradient smoke clouds (zero stroke paths)
      const baseAngle = rng() * Math.PI * 2;
      const sectorCount = 1 + Math.floor(rng() * 3); // 1 sweeping bank, 2 opposing plumes, or 3 pockets
      const sectorAngles =
        sectorCount === 1
          ? [baseAngle]
          : sectorCount === 2
            ? [baseAngle, baseAngle + Math.PI * (0.76 + rng() * 0.44)]
            : [
                baseAngle,
                baseAngle + 1.9 + (rng() - 0.5) * 0.55,
                baseAngle + 4.0 + (rng() - 0.5) * 0.65,
              ];
      const sectorSpread = sectorCount === 1 ? 1.35 : sectorCount === 2 ? 0.92 : 0.68;
      const secondaryCol = disc.secondary;
      const tertiaryCol = disc.tertiary || shiftHexLuminance(disc.secondary, 0.22);

      const smokeClouds: SmokeCloud[] = [];
      const pickSectorAng = (spreadMult = 1) =>
        sectorAngles[Math.floor(rng() * sectorAngles.length)] +
        (rng() - 0.5) * sectorSpread * spreadMult;

      if (mini) {
        // Bold smoky haze + concentrated dark core knots unmistakable at 15px
        const miniCount = 4 + Math.floor(rng() * 2);
        for (let i = 0; i < miniCount; i++) {
          const isCore = i >= 2;
          const ang = pickSectorAng(isCore ? 0.72 : 1.05);
          const rad = isCore ? 56 + rng() * 38 : 42 + rng() * 44;
          smokeClouds.push({
            cx: c + Math.cos(ang) * rad,
            cy: c + Math.sin(ang) * rad,
            rx: isCore ? 42 + rng() * 24 : 74 + rng() * 34,
            ry: isCore ? 28 + rng() * 18 : 46 + rng() * 24,
            rot: Math.round((ang * 180) / Math.PI + (rng() - 0.5) * 60),
            fx: Math.round(32 + rng() * 36),
            fy: Math.round(32 + rng() * 36),
            col: i % 3 === 1 ? tertiaryCol : secondaryCol,
            peakOp: isCore ? 0.88 : 0.62,
            midOp: isCore ? 0.58 : 0.34,
            outerOp: isCore ? 0.2 : 0.1,
            layerOp: isCore ? 0.95 : 0.85,
          });
        }
        return { ...EMPTY_PROC, smokeClouds };
      }

      // Tier 1: broad drifting ambient haze clouds
      const hazeCount = 4 + Math.floor(rng() * 4); // 4..7
      for (let i = 0; i < hazeCount; i++) {
        const ang = pickSectorAng(1.18);
        const rad = 52 + rng() * 52;
        smokeClouds.push({
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          rx: 58 + rng() * 44,
          ry: 34 + rng() * 30,
          rot: Math.round((ang * 180) / Math.PI + (rng() - 0.5) * 75),
          fx: Math.round(30 + rng() * 40),
          fy: Math.round(30 + rng() * 40),
          col: rng() < 0.4 ? tertiaryCol : secondaryCol,
          peakOp: 0.42 + rng() * 0.18,
          midOp: 0.22 + rng() * 0.12,
          outerOp: 0.07 + rng() * 0.05,
          layerOp: 0.72 + rng() * 0.2,
        });
      }

      // Tier 2: mid-scale billowing smoke bodies drifting outward from the center puck
      const bodyCount = 10 + Math.floor(rng() * 7); // 10..16
      for (let i = 0; i < bodyCount; i++) {
        const ang = pickSectorAng(0.95);
        const rad = 46 + rng() * 72;
        const elong = 1.3 + rng() * 1.15;
        const ry = 18 + rng() * 20;
        smokeClouds.push({
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          rx: ry * elong,
          ry,
          rot: Math.round((ang * 180) / Math.PI + (rng() - 0.5) * 58),
          fx: Math.round(28 + rng() * 44),
          fy: Math.round(28 + rng() * 44),
          col: rng() < 0.34 ? tertiaryCol : secondaryCol,
          peakOp: 0.56 + rng() * 0.24,
          midOp: 0.32 + rng() * 0.18,
          outerOp: 0.1 + rng() * 0.07,
          layerOp: 0.74 + rng() * 0.22,
        });
      }

      // Tier 3: soft elongated radial veils (no blunt stroke caps, fades smoothly to 0 at every tip)
      const veilCount = 5 + Math.floor(rng() * 5); // 5..9
      for (let i = 0; i < veilCount; i++) {
        const ang = pickSectorAng(1.1);
        const rad = 66 + rng() * 50;
        smokeClouds.push({
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          rx: 38 + rng() * 36,
          ry: 9 + rng() * 10,
          rot: Math.round((ang * 180) / Math.PI + (rng() < 0.5 ? 18 : -18) + (rng() - 0.5) * 32),
          fx: Math.round(26 + rng() * 48),
          fy: Math.round(38 + rng() * 24),
          col: rng() < 0.45 ? tertiaryCol : secondaryCol,
          peakOp: 0.48 + rng() * 0.2,
          midOp: 0.24 + rng() * 0.14,
          outerOp: 0.06 + rng() * 0.04,
          layerOp: 0.68 + rng() * 0.22,
        });
      }

      // Tier 4: dense heavy ink/soot core knots nestled inside the drift clusters
      const coreCount = 6 + Math.floor(rng() * 6); // 6..11
      for (let i = 0; i < coreCount; i++) {
        const ang = pickSectorAng(0.68);
        const rad = 50 + rng() * 64;
        smokeClouds.push({
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          rx: 20 + rng() * 24,
          ry: 13 + rng() * 17,
          rot: Math.round((ang * 180) / Math.PI + (rng() - 0.5) * 65),
          fx: Math.round(32 + rng() * 36),
          fy: Math.round(32 + rng() * 36),
          col: secondaryCol,
          peakOp: 0.78 + rng() * 0.18,
          midOp: 0.5 + rng() * 0.18,
          outerOp: 0.15 + rng() * 0.08,
          layerOp: 0.86 + rng() * 0.13,
        });
      }

      return { ...EMPTY_PROC, smokeClouds };
    }

    if (disc.finish === "splatter") {
      // Seeded burst clusters, sparse gaps, varied inner radii, smear widths & multi-dot trails
      const cols = disc.tertiary ? [disc.secondary, disc.tertiary] : [disc.secondary];
      const clusterCount = 2 + Math.floor(rng() * 3); // 2..4 burst clusters
      const clusterAngles = Array.from({ length: clusterCount }, (_, k) =>
        rng() * 0.45 + (k / clusterCount) * Math.PI * 2 + (rng() - 0.5) * 0.65,
      );
      const count = mini ? 9 + Math.floor(rng() * 6) : 18 + Math.floor(rng() * 24); // 18..41 full
      const primaryBias = 0.42 + rng() * 0.34;
      const splats: SplatItem[] = Array.from({ length: count }, () => {
        const clustered = rng() < 0.74;
        const ang = clustered
          ? clusterAngles[Math.floor(rng() * clusterCount)] + (rng() - 0.5) * (0.48 + rng() * 0.72)
          : rng() * Math.PI * 2;
        const rStart = mini ? 38 + rng() * 10 : 34 + rng() * 34;
        const len = clamp(rStart + 22 + rng() * 76, 56, 134);
        const isThick = rng() < 0.22;
        const baseSpread = isThick ? 3.4 + rng() * 3.8 : 1.2 + rng() * 2.8;
        const tipSpread = isThick ? 0.6 + rng() * 1.6 : 0.2 + rng() * 0.5;
        const bend = (rng() - 0.5) * (mini ? 0.08 : 0.18);
        const rMid = rStart + (len - rStart) * (0.48 + rng() * 0.16);
        const px = -Math.sin(ang);
        const py = Math.cos(ang);
        const x1 = c + Math.cos(ang) * rStart;
        const y1 = c + Math.sin(ang) * rStart;
        const xm = c + Math.cos(ang + bend * 0.5) * rMid;
        const ym = c + Math.sin(ang + bend * 0.5) * rMid;
        const x2 = c + Math.cos(ang + bend) * len;
        const y2 = c + Math.sin(ang + bend) * len;
        const fill = cols.length > 1 && rng() > primaryBias ? cols[1] : cols[0];
        const dotCount = mini ? (rng() < 0.45 ? 1 : 0) : rng() < 0.35 ? 2 : rng() < 0.82 ? 1 : 0;
        const dots = Array.from({ length: dotCount }, (_, dj) => {
          const dist = dj === 0 ? len + 2 + rng() * 12 : rStart + (len - rStart) * (0.35 + rng() * 0.8);
          const dAng = ang + bend + (rng() - 0.5) * 0.14;
          const rDot = mini ? 2.4 + rng() * 2.2 : 1.1 + rng() * 3.4;
          return {
            cx: c + Math.cos(dAng) * clamp(dist, 48, 126),
            cy: c + Math.sin(dAng) * clamp(dist, 48, 126),
            rx: rDot * (1 + rng() * 0.55),
            ry: rDot * (0.72 + rng() * 0.28),
            rot: Math.round((dAng * 180) / Math.PI),
            op: 0.72 + rng() * 0.24,
          };
        });
        return {
          points: [
            `${f1(x1 + px * baseSpread * 0.42)},${f1(y1 + py * baseSpread * 0.42)}`,
            `${f1(xm + px * baseSpread * 0.78)},${f1(ym + py * baseSpread * 0.78)}`,
            `${f1(x2 + px * tipSpread)},${f1(y2 + py * tipSpread)}`,
            `${f1(x2 - px * tipSpread)},${f1(y2 - py * tipSpread)}`,
            `${f1(xm - px * baseSpread * 0.62)},${f1(ym - py * baseSpread * 0.62)}`,
            `${f1(x1 - px * baseSpread * 0.42)},${f1(y1 - py * baseSpread * 0.42)}`,
          ].join(" "),
          fill,
          op: 0.7 + rng() * 0.26,
          dots,
        };
      });

      const looseDotCount = mini ? 3 + Math.floor(rng() * 3) : 10 + Math.floor(rng() * 18);
      const looseDots = Array.from({ length: looseDotCount }, () => {
        const ang =
          rng() < 0.7
            ? clusterAngles[Math.floor(rng() * clusterCount)] + (rng() - 0.5) * 0.9
            : rng() * Math.PI * 2;
        const rad = 52 + rng() * 72;
        return {
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          r: mini ? 2.0 + rng() * 2.0 : 1.0 + rng() * 2.8,
          fill: cols.length > 1 && rng() > primaryBias ? cols[1] : cols[0],
          op: 0.66 + rng() * 0.28,
        };
      });
      return { ...EMPTY_PROC, splats, looseDots };
    }

    if (disc.finish === "galaxy") {
      const clouds = Array.from({ length: 6 }, (_, i) => {
        const ang = (i / 6) * Math.PI * 2 + rng() * 0.5;
        const rad = 52 + rng() * 44;
        return {
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          rx: 52 + rng() * 28,
          ry: 28 + rng() * 22,
          rot: Math.round(rng() * 180),
          col: i % 2 === 0 ? disc.secondary : disc.tertiary || disc.secondary,
        };
      });
      const specks = !mini
        ? Array.from({ length: 34 }, () => {
            const ang = rng() * Math.PI * 2;
            const r = 52 + rng() * 72;
            return {
              cx: c + Math.cos(ang) * r,
              cy: c + Math.sin(ang) * r,
              r: 0.8 + rng() * 1.4,
              op: 0.42 + rng() * 0.45,
            };
          })
        : [];
      return { ...EMPTY_PROC, clouds, specks };
    }

    if (disc.finish === "liquid") {
      // Separated organic oil/liquid pockets, globules & curving immiscible pools around 360 deg
      const poolCount = mini ? 3 : 3 + Math.floor(rng() * 3); // 3..5 major separated pools
      const baseAngle = rng() * Math.PI * 2;
      const sectorWeights = Array.from({ length: poolCount }, () => 0.7 + rng() * 0.78);
      const weightSum = sectorWeights.reduce((a, b) => a + b, 0);
      const anchorCycle: Array<"outer" | "inner" | "bridge"> = ["outer", "bridge", "inner"];
      const anchorOffset = Math.floor(rng() * 3);

      const liquidPools: LiquidPool[] = [];
      const gapAngles: Array<{ start: number; span: number }> = [];
      const poolMeta: Array<{ aStart: number; aSpan: number; anchor: "outer" | "inner" | "bridge" }> = [];
      let cursor = baseAngle;

      for (let i = 0; i < poolCount; i++) {
        const sectorSpan = (sectorWeights[i] / weightSum) * Math.PI * 2;
        const fillFrac = mini ? 0.56 + rng() * 0.14 : 0.42 + rng() * 0.28;
        const aSpan = clamp(sectorSpan * fillFrac, 0.42, 1.62);
        const leadGap = (sectorSpan - aSpan) * (0.25 + rng() * 0.5);
        const aStart = cursor + leadGap;
        const anchor = mini
          ? i % 2 === 0
            ? "outer"
            : "bridge"
          : rng() < 0.72
            ? anchorCycle[(i + anchorOffset) % anchorCycle.length]
            : "outer";
        const thickness = mini ? 34 + rng() * 14 : 18 + rng() * 24;

        liquidPools.push(buildArcPool(c, aStart, aSpan, anchor, thickness, rng, mini));
        poolMeta.push({ aStart, aSpan, anchor });

        const gapStart = aStart + aSpan;
        const gapSpan = Math.max(0.2, cursor + sectorSpan - gapStart);
        gapAngles.push({ start: gapStart, span: gapSpan });
        cursor += sectorSpan;
      }

      // Detached floating globules positioned in clear gaps or opposite open radial lanes
      const globCount = mini ? 2 + Math.floor(rng() * 2) : 5 + Math.floor(rng() * 5); // 5..9 full
      const liquidGlobules: LiquidGlobule[] = Array.from({ length: globCount }, (_, i) => {
        const inGap = i < Math.ceil(globCount * 0.68) && gapAngles.length > 0;
        let ang: number;
        let rad: number;
        if (inGap) {
          const gap = gapAngles[i % gapAngles.length];
          ang = gap.start + gap.span * (0.2 + rng() * 0.6);
          rad = mini ? 80 + rng() * 22 : 66 + rng() * 42;
        } else {
          const pm = poolMeta[i % poolMeta.length];
          ang = pm.aStart + pm.aSpan * (0.2 + rng() * 0.6);
          rad = pm.anchor === "outer" ? 64 + rng() * 10 : pm.anchor === "inner" ? 105 + rng() * 10 : 87 + (rng() - 0.5) * 12;
        }
        const tangLen = mini ? 12 + rng() * 9 : 7 + rng() * 14;
        const normLen = mini ? 5.8 + rng() * 3.8 : 2.8 + rng() * 5.4;
        return buildGlobule(c, ang, rad, tangLen, normLen, rng, mini);
      });

      // Tiny trapped air bubbles inside pools and glossy micro-beads clinging in clear channels
      const bubbleCount = mini ? 0 : 10 + Math.floor(rng() * 9); // 10..18
      const bubbles: LiquidBubble[] = Array.from({ length: bubbleCount }, (_, i) => {
        const inPool = i < Math.ceil(bubbleCount * 0.58);
        const driftDx = (rng() - 0.5) * 4.4;
        const driftDy = -1.2 - rng() * 2.6;
        const dur = `${(3.4 + rng() * 2.8).toFixed(1)}s`;
        const begin = `${(-rng() * 4.2).toFixed(2)}s`;
        if (inPool) {
          const pm = poolMeta[i % poolMeta.length];
          const ang = pm.aStart + pm.aSpan * (0.16 + rng() * 0.68);
          const rad =
            pm.anchor === "outer"
              ? 96 + rng() * 18
              : pm.anchor === "inner"
                ? 59 + rng() * 18
                : 74 + rng() * 24;
          return {
            cx: c + Math.cos(ang) * rad,
            cy: c + Math.sin(ang) * rad,
            r: 1.2 + rng() * 2.5,
            inPool: true,
            dx: driftDx,
            dy: driftDy,
            dur,
            begin,
          };
        }
        const gap = gapAngles[i % gapAngles.length];
        const ang = gap.start + gap.span * (0.15 + rng() * 0.7);
        const rad = 60 + rng() * 54;
        return {
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          r: 1.0 + rng() * 1.9,
          inPool: false,
          dx: driftDx * 1.2,
          dy: driftDy * 1.1,
          dur,
          begin,
        };
      });

      return { ...EMPTY_PROC, liquidPools, liquidGlobules, bubbles };
    }

    return EMPTY_PROC;
  }, [disc.base, disc.finish, disc.secondary, disc.tertiary, mini, seed, textureUrl, useLiveLiquidCanvas, usePictureCover, canvasSupported, isLiquid]);

  const grooveRadii = [122, 116, 110, 104, 98, 92, 86, 80, 74, 68, 62];
  const showCatchArcs =
    !mini &&
    (disc.finish === "black" ||
      disc.finish === "solid" ||
      disc.finish === "translucent" ||
      disc.finish === "striped");

  const grooveLines =
    !mini &&
    grooveRadii.map((r, i) => (
      <circle
        key={r}
        cx={c}
        cy={c}
        r={r}
        fill="none"
        stroke={
          isLiquid
            ? i % 2 === 0
              ? "rgba(255,255,255,0.11)"
              : "rgba(0,0,0,0.14)"
            : i % 2 === 0
              ? "rgba(255,255,255,0.085)"
              : "rgba(0,0,0,0.20)"
        }
        strokeWidth={0.85}
      />
    ));

  const body = (
    <>
      {(disc.finish === "black" || isGlow) && <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />}
      {disc.finish === "solid" && (
        <>
          <circle cx={c} cy={c} r={R} fill={disc.base} />
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} opacity={0.72} />
        </>
      )}
      {disc.finish === "translucent" && (
        <>
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />
          <circle
            cx={c}
            cy={c}
            r={R - 1.5}
            fill="none"
            stroke={disc.secondary || "#ffffff"}
            strokeOpacity={0.48}
            strokeWidth={2.2}
          />
        </>
      )}
      {disc.finish === "split" && (
        <>
          <rect x={0} y={0} width={264} height={264} fill={disc.base} />
          <polygon
            points="0,0 264,0 0,264"
            fill={disc.secondary}
            transform="rotate(14 132 132) scale(1.2) translate(-22 -22)"
          />
        </>
      )}
      {disc.finish === "metallic" && <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />}
      {disc.finish === "picture" && (
        <>
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />
          <circle
            cx={c}
            cy={c}
            r={R - 14}
            fill="none"
            stroke="rgba(214,160,84,0.45)"
            strokeWidth={mini ? 4 : 3}
          />
          <circle
            cx={c}
            cy={c}
            r={R - 34}
            fill="none"
            stroke="rgba(255,255,255,0.2)"
            strokeWidth={mini ? 2.5 : 1.5}
          />
        </>
      )}
      {disc.finish === "swirl" && (
        <>
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />
          {procedural.ribbons.map((rb, idx) => (
            <g key={idx}>
              <path d={rb.d} fill={rb.fill} opacity={rb.op} />
              {rb.veinD && (
                <path d={rb.veinD} fill={rb.veinFill} opacity={rb.veinOp} />
              )}
            </g>
          ))}
        </>
      )}
      {disc.finish === "striped" && (
        <>
          <circle cx={c} cy={c} r={R} fill={disc.base} />
          <g transform={`rotate(${procedural.stripeRot} ${c} ${c})`}>
            {procedural.stripeBands.map((bd, idx) => (
              <path
                key={`st-bl-${idx}`}
                d={bd.bleedD}
                fill={bd.bleedFill}
                opacity={0.34}
              />
            ))}
            {procedural.stripeBands.map((bd, idx) => (
              <path key={`st-${idx}`} d={bd.d} fill={bd.fill} opacity={bd.op} />
            ))}
          </g>
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} opacity={0.36} />
          <circle
            cx={c}
            cy={c}
            r={R - 1.5}
            fill="none"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth={1.8}
          />
        </>
      )}
      {disc.finish === "smoke" && (
        <>
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />
          {procedural.smokeClouds.map((cl, idx) => (
            <ellipse
              key={`sc-${idx}`}
              cx={cl.cx}
              cy={cl.cy}
              rx={cl.rx}
              ry={cl.ry}
              transform={`rotate(${cl.rot} ${f1(cl.cx)} ${f1(cl.cy)})`}
              fill={`url(#${safeId}-sm${idx})`}
              opacity={cl.layerOp}
            />
          ))}
          <circle
            cx={c}
            cy={c}
            r={R - 1.5}
            fill="none"
            stroke="rgba(255,255,255,0.28)"
            strokeWidth={2.0}
          />
        </>
      )}
      {disc.finish === "splatter" && (
        <>
          <circle cx={c} cy={c} r={R} fill={disc.base} opacity={0.9} />
          {procedural.splats.map((sp, idx) => (
            <g key={idx}>
              <polygon points={sp.points} fill={sp.fill} opacity={sp.op} />
              {sp.dots.map((dt, di) => (
                <ellipse
                  key={di}
                  cx={dt.cx}
                  cy={dt.cy}
                  rx={dt.rx}
                  ry={dt.ry}
                  transform={`rotate(${dt.rot} ${f1(dt.cx)} ${f1(dt.cy)})`}
                  fill={sp.fill}
                  opacity={dt.op}
                />
              ))}
            </g>
          ))}
          {procedural.looseDots.map((ld, idx) => (
            <circle key={`ld-${idx}`} cx={ld.cx} cy={ld.cy} r={ld.r} fill={ld.fill} opacity={ld.op} />
          ))}
        </>
      )}
      {disc.finish === "galaxy" && (
        <>
          <circle cx={c} cy={c} r={R} fill={disc.base} />
          {procedural.clouds.map((cl, idx) => (
            <ellipse
              key={idx}
              cx={cl.cx}
              cy={cl.cy}
              rx={cl.rx}
              ry={cl.ry}
              transform={`rotate(${cl.rot} ${cl.cx} ${cl.cy})`}
              fill={`url(#${safeId}-g${idx})`}
            />
          ))}
          {procedural.specks.map((sk, idx) => (
            <circle
              key={idx}
              cx={sk.cx}
              cy={sk.cy}
              r={sk.r}
              fill={disc.tertiary || "#fff"}
              opacity={sk.op}
            />
          ))}
        </>
      )}
      {!isLiquid && !isGrooveless && grooveLines}
      {showCatchArcs && (
        <>
          <circle
            cx={c}
            cy={c}
            r={108}
            fill="none"
            stroke="rgba(255,255,255,0.075)"
            strokeWidth={1.1}
            strokeDasharray="42 180"
          />
          <circle
            cx={c}
            cy={c}
            r={84}
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth={1}
            strokeDasharray="28 140"
            transform="rotate(135 132 132)"
          />
        </>
      )}
    </>
  );

  const liquidEdgeRim = isDarkOil ? "#50647a" : disc.tertiary || "#9dd4ff";
  const liquidDeepTone = isDarkOil ? "#050608" : shiftHexLuminance(disc.secondary, -0.34);

  const drawnLabelDetails = (
    <>
      {/* Pressed label lip & double concentric hairline recess rings */}
      <circle
        cx={c}
        cy={c}
        r={labelR - 0.85}
        fill="none"
        stroke="rgba(255,255,255,0.26)"
        strokeWidth={0.65}
      />
      <circle
        cx={c}
        cy={c}
        r={labelR - 5}
        fill="none"
        stroke={labelInk(0.24)}
        strokeWidth={0.75}
      />
      <circle
        cx={c}
        cy={c}
        r={labelR - 7.4}
        fill="none"
        stroke={labelInk(0.11)}
        strokeWidth={0.5}
      />
      {/* Inner center pressing-ring ridge */}
      <circle
        cx={c}
        cy={c}
        r={16.4}
        fill="none"
        stroke={labelInk(0.14)}
        strokeWidth={0.75}
      />
      <circle
        cx={c}
        cy={c}
        r={15.6}
        fill="none"
        stroke="rgba(255,255,255,0.16)"
        strokeWidth={0.55}
      />
      {/* Archival label typography bars & side rules */}
      {formattedSide ? (
        <>
          {isBackFace && (
            <rect
              x={c - sidePillW / 2}
              y={103.5}
              width={sidePillW}
              height={11.5}
              rx={5.75}
              fill={labelInk(0.14)}
              stroke={labelInk(0.55)}
              strokeWidth={0.8}
              data-face-badge="back"
            />
          )}
          <text
            x={c}
            y={112}
            textAnchor="middle"
            fontSize={7.8}
            fontWeight={700}
            letterSpacing="0.09em"
            fill={labelInk(isBackFace ? 0.9 : 0.82)}
            style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
          >
            {formattedSide}
          </text>
        </>
      ) : (
        <>
          <rect x={111} y={104.5} width={42} height={2.8} rx={0.9} fill={labelInk(0.46)} />
          <rect x={118} y={110} width={28} height={1.7} rx={0.6} fill={labelInk(0.28)} />
        </>
      )}
      <line x1={100} y1={131.5} x2={114} y2={131.5} stroke={labelInk(0.22)} strokeWidth={0.7} />
      <line x1={150} y1={131.5} x2={164} y2={131.5} stroke={labelInk(0.22)} strokeWidth={0.7} />
      {formattedSide ? (
        <>
          <text
            x={c}
            y={152.5}
            textAnchor="middle"
            fontSize={4.9}
            fontWeight={600}
            letterSpacing="0.14em"
            fill={labelInk(0.52)}
            style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
          >
            {disc.size === "7in" ? '7"' : disc.size === "10in" ? '10"' : "LP"}
          </text>
          <text
            x={c}
            y={158.8}
            textAnchor="middle"
            fontSize={4.5}
            fontWeight={600}
            letterSpacing="0.08em"
            fill={labelInk(0.4)}
            style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
          >
            {disc.rpm === "45" ? "45 RPM" : disc.rpm === "78" ? "78 RPM" : "33⅓ RPM"}
          </text>
        </>
      ) : (
        <>
          <rect x={108} y={147.5} width={48} height={1.8} rx={0.6} fill={labelInk(0.32)} />
          <rect x={115} y={152.2} width={34} height={1.5} rx={0.5} fill={labelInk(0.24)} />
          <rect x={122} y={156.5} width={20} height={1.2} rx={0.5} fill={labelInk(0.18)} />
        </>
      )}
    </>
  );

  const drawnLabelMini = (
    <>
      <circle cx={c} cy={c} r={labelR} fill={`url(#${safeId}-lbl-paper)`} />
      <circle
        cx={c}
        cy={c}
        r={labelR}
        fill="none"
        stroke="rgba(255,255,255,0.22)"
        strokeWidth={1.5}
      />
      {isBackFace && (
        <circle
          cx={c}
          cy={c}
          r={labelR * 0.56}
          fill="none"
          stroke={labelInk(0.5)}
          strokeWidth={1.3}
          data-mini-back-ring="true"
        />
      )}
    </>
  );

  const drawnLabelRotating = (
    <>
      <circle cx={c} cy={c} r={labelR} fill={disc.labelColor} />
      {drawnLabelDetails}
    </>
  );

  const blankBackCenterFill = shiftHexLuminance(
    disc.base,
    hexLuminance(disc.base) < 0.2 ? 0.08 : -0.14,
  );
  const blankBackInkLight = hexLuminance(blankBackCenterFill) < 0.42;
  const blankBackInk = (alpha: number) =>
    blankBackInkLight
      ? `rgba(246,240,228,${alpha})`
      : `rgba(22,18,14,${alpha})`;

  const blankBackMini = (
    <g data-blank-back="true">
      <circle cx={c} cy={c} r={labelR} fill={blankBackCenterFill} />
      <circle
        cx={c}
        cy={c}
        r={labelR}
        fill="none"
        stroke="rgba(255,255,255,0.10)"
        strokeWidth={1.4}
      />
    </g>
  );

  const blankBackRotating = (
    <g data-blank-back="true">
      <circle cx={c} cy={c} r={labelR} fill={blankBackCenterFill} />
      <circle
        cx={c}
        cy={c}
        r={labelR - 1}
        fill="none"
        stroke="rgba(0,0,0,0.22)"
        strokeWidth={0.65}
      />
      <circle
        cx={c}
        cy={c}
        r={16.4}
        fill="none"
        stroke={blankBackInk(0.14)}
        strokeWidth={0.75}
      />
      <circle
        cx={c}
        cy={c}
        r={15.6}
        fill="none"
        stroke="rgba(255,255,255,0.10)"
        strokeWidth={0.55}
      />
      <text
        x={c}
        y={112}
        textAnchor="middle"
        fontSize={6.2}
        fontWeight={600}
        letterSpacing="0.11em"
        fill={blankBackInk(0.46)}
        style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
      >
        SINGLE-SIDED
      </text>
      <text
        x={c}
        y={154}
        textAnchor="middle"
        fontSize={5.8}
        fontWeight={600}
        letterSpacing="0.12em"
        fill={blankBackInk(0.38)}
        style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
      >
        BLANK BACK
      </text>
    </g>
  );

  const svgMeta = {
    "data-finish": disc.finish,
    "data-disc-size": disc.size ?? "12in",
    "data-single-sided-back": isSingleSidedBack ? "true" : undefined,
    "data-full-disc-art": isFullDiscFaceArt ? "true" : undefined,
  };

  const liquidFallbackDefs = isLiquid && !useLiveLiquidCanvas && textureUrl === null && (
    <>
      <radialGradient id={`${safeId}-shell`} cx="46%" cy="40%" r="56%">
        <stop
          offset="0%"
          stopColor={isClearShell ? "#edf1f5" : shiftHexLuminance(disc.base, 0.18)}
          stopOpacity={isClearShell ? 0.78 : 0.78}
        />
        <stop
          offset="60%"
          stopColor={isClearShell ? "#cfd6de" : disc.base}
          stopOpacity={isClearShell ? 0.62 : 0.62}
        />
        <stop
          offset="100%"
          stopColor={isClearShell ? "#eef2f6" : shiftHexLuminance(disc.base, -0.14)}
          stopOpacity={isClearShell ? 0.84 : 0.86}
        />
      </radialGradient>
      {procedural.liquidPools.map((pl, idx) => (
        <linearGradient
          key={`lp-${idx}`}
          id={`${safeId}-lp${idx}`}
          x1={pl.gradX1}
          y1={pl.gradY1}
          x2={pl.gradX2}
          y2={pl.gradY2}
        >
          <stop offset="0%" stopColor={isDarkOil ? "#232833" : disc.tertiary || disc.secondary} stopOpacity={0.92} />
          <stop offset="32%" stopColor={disc.secondary} stopOpacity={0.96} />
          <stop offset="80%" stopColor={liquidDeepTone} stopOpacity={0.99} />
          <stop offset="100%" stopColor={disc.secondary} stopOpacity={0.93} />
        </linearGradient>
      ))}
    </>
  );

  const proceduralBodyDefs = textureUrl === null && (
    <>
      {disc.finish === "black" && (
        <radialGradient id={`${safeId}-b`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#1b1c20" />
          <stop offset="48%" stopColor="#090a0c" />
          <stop offset="78%" stopColor="#18191d" />
          <stop offset="100%" stopColor="#060708" />
        </radialGradient>
      )}
      {isGlow && (
        <radialGradient id={`${safeId}-b`}>
          <stop offset="34%" stopColor={shiftHexLuminance(disc.secondary, 0.62)} />
          <stop offset="42%" stopColor={disc.secondary} />
          <stop offset="62%" stopColor={shiftHexLuminance(disc.base, 0.4)} />
          <stop offset="80%" stopColor={shiftHexLuminance(disc.base, 0.32)} />
          <stop offset="95%" stopColor={disc.secondary} />
          <stop offset="99%" stopColor={shiftHexLuminance(disc.secondary, 0.8)} />
        </radialGradient>
      )}
      {disc.finish === "solid" && (
        <radialGradient id={`${safeId}-b`} cx="44%" cy="38%" r="62%">
          <stop offset="0%" stopColor={disc.secondary || disc.base} />
          <stop offset="72%" stopColor={disc.base} />
          <stop offset="100%" stopColor="rgba(0,0,0,0.45)" />
        </radialGradient>
      )}
      {disc.finish === "swirl" && (
        <radialGradient id={`${safeId}-b`} cx="45%" cy="38%" r="64%">
          <stop offset="0%" stopColor={shiftHexLuminance(disc.base, 0.16)} />
          <stop offset="68%" stopColor={disc.base} />
          <stop offset="100%" stopColor={shiftHexLuminance(disc.base, -0.22)} />
        </radialGradient>
      )}
      {disc.finish === "striped" && (
        <radialGradient id={`${safeId}-b`} cx="42%" cy="36%" r="62%">
          <stop offset="0%" stopColor="rgba(255,255,255,0.28)" />
          <stop offset="56%" stopColor="rgba(255,255,255,0)" />
          <stop offset="100%" stopColor="rgba(0,0,0,0.52)" />
        </radialGradient>
      )}
      {disc.finish === "translucent" && (
        <radialGradient id={`${safeId}-b`} cx="50%" cy="50%" r="52%">
          <stop offset="0%" stopColor={disc.base} stopOpacity={0.88} />
          <stop offset="58%" stopColor={disc.base} stopOpacity={0.62} />
          <stop offset="88%" stopColor={disc.secondary || disc.base} stopOpacity={0.78} />
          <stop offset="100%" stopColor={disc.secondary || disc.base} stopOpacity={0.96} />
        </radialGradient>
      )}
      {disc.finish === "smoke" && (
        <>
          <radialGradient id={`${safeId}-b`} cx="46%" cy="40%" r="58%">
            <stop
              offset="0%"
              stopColor={isSmokeDarkBase ? shiftHexLuminance(disc.base, 0.28) : disc.base}
              stopOpacity={0.98}
            />
            <stop
              offset="52%"
              stopColor={isSmokeDarkBase ? shiftHexLuminance(disc.base, 0.14) : disc.base}
              stopOpacity={0.9}
            />
            <stop offset="86%" stopColor={disc.base} stopOpacity={0.8} />
            <stop offset="100%" stopColor={shiftHexLuminance(disc.base, -0.34)} stopOpacity={0.96} />
          </radialGradient>
          {procedural.smokeClouds.map((cl, idx) => (
            <radialGradient
              key={`sm-${idx}`}
              id={`${safeId}-sm${idx}`}
              cx="50%"
              cy="50%"
              fx={`${cl.fx}%`}
              fy={`${cl.fy}%`}
              r="50%"
            >
              <stop offset="0%" stopColor={cl.col} stopOpacity={cl.peakOp} />
              <stop offset="22%" stopColor={cl.col} stopOpacity={cl.peakOp * 0.86} />
              <stop offset="46%" stopColor={cl.col} stopOpacity={cl.midOp} />
              <stop offset="72%" stopColor={cl.col} stopOpacity={cl.outerOp} />
              <stop offset="100%" stopColor={cl.col} stopOpacity={0} />
            </radialGradient>
          ))}
        </>
      )}
      {disc.finish === "metallic" && (
        <linearGradient id={`${safeId}-b`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={disc.base} />
          <stop offset="28%" stopColor={disc.secondary} />
          <stop offset="48%" stopColor="#fff0e0" stopOpacity={0.78} />
          <stop offset="68%" stopColor={disc.base} />
          <stop offset="100%" stopColor={disc.secondary} />
        </linearGradient>
      )}
      {disc.finish === "picture" && (
        <linearGradient id={`${safeId}-b`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={disc.base} />
          <stop offset="52%" stopColor="#3c404a" />
          <stop offset="100%" stopColor={disc.secondary} />
        </linearGradient>
      )}
      {disc.finish === "galaxy" &&
        procedural.clouds.map((cl, idx) => (
          <radialGradient key={idx} id={`${safeId}-g${idx}`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={cl.col} stopOpacity={0.72} />
            <stop offset="62%" stopColor={cl.col} stopOpacity={0.22} />
            <stop offset="100%" stopColor={cl.col} stopOpacity={0} />
          </radialGradient>
        ))}
    </>
  );

  const liquidFallbackBody = (
    <>
      {/* Double-walled translucent acrylic outer shell (jsdom SVG fallback) */}
      <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-shell)`} />

      {/* Separated organic oil/liquid pools & globules drifting inside the 360-deg chamber */}
      <g clipPath={`url(#${safeId}-chamber)`}>
        <g
          className={mini ? undefined : "liquid-slosh"}
          style={mini ? undefined : { animationDelay: sloshDelay }}
        >
          {procedural.liquidPools.map((pl, idx) => (
            <g key={`pool-${idx}`} data-liquid-pool={idx}>
              <path
                d={pl.d}
                fill={`url(#${safeId}-lp${idx})`}
                opacity={pl.fillOp}
              >
                {animateLiquid && pl.frames.length >= 4 && (
                  <animate
                    attributeName="d"
                    values={`${pl.frames[0].d};${pl.frames[1].d};${pl.frames[2].d};${pl.frames[3].d};${pl.frames[0].d}`}
                    dur={pl.morphDur}
                    begin={pl.morphBegin}
                    repeatCount="indefinite"
                    calcMode="spline"
                    keyTimes="0;0.34;0.68;0.88;1"
                    keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
                  />
                )}
              </path>
              {!mini && pl.depthD && (
                <path d={pl.depthD} fill={liquidDeepTone} opacity={pl.depthOp}>
                  {animateLiquid && pl.frames.length >= 4 && pl.frames[1].depthD && (
                    <animate
                      attributeName="d"
                      values={`${pl.frames[0].depthD};${pl.frames[1].depthD};${pl.frames[2].depthD};${pl.frames[3].depthD};${pl.frames[0].depthD}`}
                      dur={pl.morphDur}
                      begin={pl.morphBegin}
                      repeatCount="indefinite"
                      calcMode="spline"
                      keyTimes="0;0.34;0.68;0.88;1"
                      keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
                    />
                  )}
                </path>
              )}
              {!mini && pl.highlightD && (
                <path
                  d={pl.highlightD}
                  fill="none"
                  stroke={liquidEdgeRim}
                  strokeWidth={1.6}
                  strokeLinecap="round"
                  strokeOpacity={isDarkOil ? 0.34 : 0.42}
                >
                  {animateLiquid && pl.frames.length >= 4 && pl.frames[1].highlightD && (
                    <animate
                      attributeName="d"
                      values={`${pl.frames[0].highlightD};${pl.frames[1].highlightD};${pl.frames[2].highlightD};${pl.frames[3].highlightD};${pl.frames[0].highlightD}`}
                      dur={pl.morphDur}
                      begin={pl.morphBegin}
                      repeatCount="indefinite"
                      calcMode="spline"
                      keyTimes="0;0.34;0.68;0.88;1"
                      keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
                    />
                  )}
                </path>
              )}
              {!mini && pl.specularD && (
                <path
                  d={pl.specularD}
                  fill="none"
                  stroke="rgba(255,255,255,0.44)"
                  strokeWidth={1.3}
                  strokeLinecap="round"
                >
                  {animateLiquid && pl.frames.length >= 4 && pl.frames[1].specularD && (
                    <animate
                      attributeName="d"
                      values={`${pl.frames[0].specularD};${pl.frames[1].specularD};${pl.frames[2].specularD};${pl.frames[3].specularD};${pl.frames[0].specularD}`}
                      dur={pl.morphDur}
                      begin={pl.morphBegin}
                      repeatCount="indefinite"
                      calcMode="spline"
                      keyTimes="0;0.34;0.68;0.88;1"
                      keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
                    />
                  )}
                </path>
              )}
            </g>
          ))}
        </g>
        <g
          className={mini ? undefined : "liquid-drift"}
          style={mini ? undefined : { animationDelay: sloshDelay }}
        >
          {procedural.liquidGlobules.map((gl, idx) => (
            <g key={`glob-${idx}`} data-liquid-glob={idx}>
              <path
                d={gl.d}
                fill={disc.secondary}
                opacity={gl.op}
              >
                {animateLiquid && gl.frames.length >= 4 && (
                  <animate
                    attributeName="d"
                    values={`${gl.frames[0].d};${gl.frames[1].d};${gl.frames[2].d};${gl.frames[3].d};${gl.frames[0].d}`}
                    dur={gl.morphDur}
                    begin={gl.morphBegin}
                    repeatCount="indefinite"
                    calcMode="spline"
                    keyTimes="0;0.34;0.68;0.88;1"
                    keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
                  />
                )}
              </path>
              {!mini && (
                <ellipse
                  cx={gl.specCx}
                  cy={gl.specCy}
                  rx={gl.specRx}
                  ry={gl.specRy}
                  transform={`rotate(${gl.specRot} ${f1(gl.specCx)} ${f1(gl.specCy)})`}
                  fill="rgba(255,255,255,0.48)"
                >
                  {animateLiquid && gl.frames.length >= 4 && (
                    <>
                      <animate
                        attributeName="cx"
                        values={`${f1(gl.frames[0].specCx)};${f1(gl.frames[1].specCx)};${f1(gl.frames[2].specCx)};${f1(gl.frames[3].specCx)};${f1(gl.frames[0].specCx)}`}
                        dur={gl.morphDur}
                        begin={gl.morphBegin}
                        repeatCount="indefinite"
                        calcMode="spline"
                        keyTimes="0;0.34;0.68;0.88;1"
                        keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
                      />
                      <animate
                        attributeName="cy"
                        values={`${f1(gl.frames[0].specCy)};${f1(gl.frames[1].specCy)};${f1(gl.frames[2].specCy)};${f1(gl.frames[3].specCy)};${f1(gl.frames[0].specCy)}`}
                        dur={gl.morphDur}
                        begin={gl.morphBegin}
                        repeatCount="indefinite"
                        calcMode="spline"
                        keyTimes="0;0.34;0.68;0.88;1"
                        keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
                      />
                    </>
                  )}
                </ellipse>
              )}
            </g>
          ))}
          {!mini &&
            procedural.bubbles.map((bb, idx) => (
              <g key={`bb-${idx}`}>
                <circle
                  cx={bb.cx}
                  cy={bb.cy}
                  r={bb.r}
                  fill={bb.inPool ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.28)"}
                  stroke="rgba(255,255,255,0.58)"
                  strokeWidth={0.75}
                >
                  {animateLiquid && (
                    <>
                      <animate
                        attributeName="cx"
                        values={`${f1(bb.cx)};${f1(bb.cx + bb.dx)};${f1(bb.cx - bb.dx * 0.5)};${f1(bb.cx)}`}
                        dur={bb.dur}
                        begin={bb.begin}
                        repeatCount="indefinite"
                      />
                      <animate
                        attributeName="cy"
                        values={`${f1(bb.cy)};${f1(bb.cy + bb.dy)};${f1(bb.cy - bb.dy * 0.4)};${f1(bb.cy)}`}
                        dur={bb.dur}
                        begin={bb.begin}
                        repeatCount="indefinite"
                      />
                    </>
                  )}
                </circle>
                <circle
                  cx={bb.cx - bb.r * 0.3}
                  cy={bb.cy - bb.r * 0.3}
                  r={Math.max(0.5, bb.r * 0.28)}
                  fill="rgba(255,255,255,0.88)"
                >
                  {animateLiquid && (
                    <>
                      <animate
                        attributeName="cx"
                        values={`${f1(bb.cx - bb.r * 0.3)};${f1(bb.cx - bb.r * 0.3 + bb.dx)};${f1(bb.cx - bb.r * 0.3 - bb.dx * 0.5)};${f1(bb.cx - bb.r * 0.3)}`}
                        dur={bb.dur}
                        begin={bb.begin}
                        repeatCount="indefinite"
                      />
                      <animate
                        attributeName="cy"
                        values={`${f1(bb.cy - bb.r * 0.3)};${f1(bb.cy - bb.r * 0.3 + bb.dy)};${f1(bb.cy - bb.r * 0.3 - bb.dy * 0.4)};${f1(bb.cy - bb.r * 0.3)}`}
                        dur={bb.dur}
                        begin={bb.begin}
                        repeatCount="indefinite"
                      />
                    </>
                  )}
                </circle>
              </g>
            ))}
        </g>
      </g>
    </>
  );

  const liveLiquidChamberRims = (
    <>
      <circle
        cx={c}
        cy={c}
        r={121.5}
        fill="none"
        stroke="rgba(255,255,255,0.34)"
        strokeWidth={mini ? 2.2 : 1.3}
      />
      <circle
        cx={c}
        cy={c}
        r={126.5}
        fill="none"
        stroke="rgba(255,255,255,0.16)"
        strokeWidth={0.9}
      />
      <circle
        cx={c}
        cy={c}
        r={Math.max(45, labelR + 1)}
        fill="none"
        stroke="rgba(255,255,255,0.34)"
        strokeWidth={mini ? 1.8 : 1.1}
      />
    </>
  );

  const sheenDef = sheenOverlayUrl === null && (
    <linearGradient id={`${safeId}-sheen`} x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stopColor="rgba(255,255,255,0)" />
      <stop offset="30%" stopColor="rgba(255,255,255,0.20)" />
      <stop offset="47%" stopColor="rgba(255,255,255,0.02)" />
      <stop offset="68%" stopColor="rgba(255,255,255,0.16)" />
      <stop offset="100%" stopColor="rgba(255,255,255,0)" />
    </linearGradient>
  );

  const sheenNode =
    sheenOverlayUrl !== null ? (
      <image
        href={sheenOverlayUrl}
        x={3}
        y={3}
        width={258}
        height={258}
        opacity={isLiveLiquid ? 0.78 : 1}
        preserveAspectRatio="xMidYMid meet"
      />
    ) : mini ? (
      <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-sheen)`} />
    ) : (
      <circle
        cx={c}
        cy={c}
        r={R}
        fill={`url(#${safeId}-sheen)`}
        mask={`url(#${safeId}-sheen-mask)`}
      />
    );

  const outerRimStroke = (
    <circle
      cx={c}
      cy={c}
      r={R}
      fill="none"
      stroke={isLiquid ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.18)"}
      strokeWidth={mini ? 2 : 0.9}
    />
  );

  if (mini) {
    const splitMiniLiveLiquid =
      useLiveLiquidCanvas && Boolean(miniSpinState) && groovesOverlayUrl !== null;

    const miniOverlayContent = (
      <>
        <defs>
          <clipPath id={`${safeId}-clip`}>
            <circle cx={c} cy={c} r={R} />
          </clipPath>
          {!isPicture && (
            <radialGradient id={`${safeId}-lbl-paper`} cx="44%" cy="38%" r="64%">
              <stop offset="0%" stopColor={shiftHexLuminance(disc.labelColor, 0.16)} />
              <stop offset="66%" stopColor={disc.labelColor} />
              <stop offset="100%" stopColor={shiftHexLuminance(disc.labelColor, -0.14)} />
            </radialGradient>
          )}
          <radialGradient id={`${safeId}-spindle`} cx="50%" cy="62%" r="58%">
            <stop offset="0%" stopColor="#26201a" />
            <stop offset="56%" stopColor="#120f0c" />
            <stop offset="100%" stopColor="#070605" />
          </radialGradient>
          {!splitMiniLiveLiquid && isLiquid && !useLiveLiquidCanvas && (
            <clipPath id={`${safeId}-chamber`}>
              <path
                fillRule="evenodd"
                d={`M ${c} ${c - 123} A 123 123 0 1 0 ${c} ${c + 123} A 123 123 0 1 0 ${c} ${c - 123} Z M ${c} ${c - 51} A 51 51 0 1 1 ${c} ${c + 51} A 51 51 0 1 1 ${c} ${c - 51} Z`}
              />
            </clipPath>
          )}
          {sheenDef}
          {!splitMiniLiveLiquid && liquidFallbackDefs}
          {!splitMiniLiveLiquid && proceduralBodyDefs}
        </defs>
        <g
          clipPath={`url(#${safeId}-clip)`}
          opacity={textureUrl !== null || useLiveLiquidCanvas || usePictureCover ? 1 : discOpacity}
        >
          {splitMiniLiveLiquid ? (
            liveLiquidChamberRims
          ) : useLiveLiquidCanvas ? (
            <>
              {groovesOverlayUrl !== null && (
                <image
                  href={groovesOverlayUrl}
                  x={3}
                  y={3}
                  width={258}
                  height={258}
                  opacity={0.3}
                  preserveAspectRatio="xMidYMid meet"
                />
              )}
              {liveLiquidChamberRims}
            </>
          ) : usePictureCover ? (
            <>
              <circle cx={c} cy={c} r={R} fill="#181614" />
              <image
                href={pictureArtSrc!}
                onError={sideArt ? () => setFailedArt(sideArt) : undefined}
                x={3}
                y={3}
                width={258}
                height={258}
                preserveAspectRatio="xMidYMid slice"
                data-picture-art="true"
              />
              {!isGrooveless && groovesOverlayUrl !== null && (
                <image
                  href={groovesOverlayUrl}
                  x={3}
                  y={3}
                  width={258}
                  height={258}
                  opacity={0.28}
                  preserveAspectRatio="xMidYMid meet"
                />
              )}
              <circle
                cx={c}
                cy={c}
                r={R - 1.4}
                fill="none"
                stroke="rgba(255,255,255,0.28)"
                strokeWidth={2.4}
              />
            </>
          ) : textureUrl !== null ? (
            <image
              href={textureUrl}
              x={3}
              y={3}
              width={258}
              height={258}
              preserveAspectRatio="xMidYMid meet"
            />
          ) : isLiquid ? (
            <>
              {liquidFallbackBody}
              <circle
                cx={c}
                cy={c}
                r={120}
                fill="none"
                stroke="rgba(255,255,255,0.42)"
                strokeWidth={3.2}
              />
            </>
          ) : waitingForWorkerTexture ? (
            <circle cx={c} cy={c} r={R} fill={disc.base} opacity={discOpacity} />
          ) : (
            body
          )}
          {sheenNode}
        </g>
        {outerRimStroke}
        {isFullDiscFaceArt ? null : sideArt && !isPicture ? (
          <>
            {drawnLabelMini}
            <g>
              <clipPath id={`${safeId}-label-art`}>
                <circle cx={c} cy={c} r={labelR} />
              </clipPath>
              <image
                href={labelArtSrc}
                x={c - labelR}
                y={c - labelR}
                width={labelR * 2}
                height={labelR * 2}
                clipPath={`url(#${safeId}-label-art)`}
                preserveAspectRatio="xMidYMid slice"
                onError={() => setFailedArt(sideArt)}
              />
            </g>
          </>
        ) : isSingleSidedBack && !sideArt && !usePictureCover ? (
          blankBackMini
        ) : isPicture ? null : (
          drawnLabelMini
        )}
        <circle cx={c} cy={c} r={12.4} fill="rgba(0,0,0,0.28)" />
        <circle cx={c} cy={c} r={11.5} fill={`url(#${safeId}-spindle)`} />
      </>
    );

    return (
      <div className="vinyl-disc-surface" data-finish={disc.finish}>
        {isLiveLiquid && (
          <canvas
            ref={canvasRef}
            className="vinyl-liquid-canvas"
            width={canvasSize}
            height={canvasSize}
            aria-hidden="true"
          />
        )}
        {splitMiniLiveLiquid ? (
          <>
            <div
              className="vinyl-disc-layer vinyl-disc-layer-rotor now-playing-mini-spin"
              data-spin-state={miniSpinState}
            >
              <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg" {...svgMeta}>
                <defs>
                  <clipPath id={`${safeId}-gclip`}>
                    <circle cx={c} cy={c} r={R} />
                  </clipPath>
                </defs>
                <image
                  href={groovesOverlayUrl!}
                  x={3}
                  y={3}
                  width={258}
                  height={258}
                  opacity={0.38}
                  clipPath={`url(#${safeId}-gclip)`}
                  preserveAspectRatio="xMidYMid meet"
                />
              </svg>
            </div>
            <div className="vinyl-disc-layer-overlay">
              <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg">
                {miniOverlayContent}
              </svg>
            </div>
          </>
        ) : (
          <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg" {...svgMeta}>
            {miniOverlayContent}
          </svg>
        )}
      </div>
    );
  }

  const showLiquidFallbackSvg = isLiquid && !useLiveLiquidCanvas && textureUrl === null;
  const hasBaseLayer = showHalo || showLiquidFallbackSvg;
  const showDrawnLabelVignette =
    !isFullDiscFaceArt &&
    !(sideArt && !isPicture) &&
    !(isSingleSidedBack && !sideArt && !usePictureCover) &&
    !isPicture;
  const needsBodyDefs =
    !useLiveLiquidCanvas && !usePictureCover && textureUrl === null && !isLiquid && !waitingForWorkerTexture;

  return (
    <div
      className="vinyl-disc-surface"
      data-finish={disc.finish}
      data-lamp-backlight={showLampBacklight ? "true" : undefined}
      style={showHalo ? { overflow: "visible", clipPath: "none" } : undefined}
    >
      {isLiveLiquid && (
        <canvas
          ref={canvasRef}
          className="vinyl-liquid-canvas"
          width={canvasSize}
          height={canvasSize}
          aria-hidden="true"
        />
      )}
      {hasBaseLayer && (
        <div className="vinyl-disc-layer vinyl-disc-layer-base">
          <svg
            viewBox="0 0 264 264"
            xmlns="http://www.w3.org/2000/svg"
            {...svgMeta}
            overflow={showHalo ? "visible" : undefined}
          >
            <defs>
              {showLiquidFallbackSvg && (
                <>
                  <clipPath id={`${safeId}-bclip`}>
                    <circle cx={c} cy={c} r={R} />
                  </clipPath>
                  <clipPath id={`${safeId}-chamber`}>
                    <path
                      fillRule="evenodd"
                      d={`M ${c} ${c - 123} A 123 123 0 1 0 ${c} ${c + 123} A 123 123 0 1 0 ${c} ${c - 123} Z M ${c} ${c - 51} A 51 51 0 1 1 ${c} ${c + 51} A 51 51 0 1 1 ${c} ${c - 51} Z`}
                    />
                  </clipPath>
                </>
              )}
              {showHalo && (
                <radialGradient id={`${safeId}-halo`}>
                  <stop offset="80%" stopColor={disc.secondary} stopOpacity={0.62} />
                  <stop offset="85%" stopColor={disc.secondary} stopOpacity={0.28} />
                  <stop offset="92%" stopColor={disc.secondary} stopOpacity={0.08} />
                  <stop offset="100%" stopColor={disc.secondary} stopOpacity={0} />
                </radialGradient>
              )}
              {showLiquidFallbackSvg && liquidFallbackDefs}
            </defs>
            {showHalo && (
              <circle
                className="vinyl-glow-halo"
                cx={c}
                cy={c}
                r={R * 1.25}
                fill={`url(#${safeId}-halo)`}
                pointerEvents="none"
              />
            )}
            {showLiquidFallbackSvg && (
              <g clipPath={`url(#${safeId}-bclip)`} opacity={discOpacity}>
                {liquidFallbackBody}
              </g>
            )}
          </svg>
        </div>
      )}
      <div
        className="vinyl-disc-layer vinyl-disc-layer-rotor disc-rotor"
        style={{ animationDelay: rotorDelay }}
      >
        <svg
          viewBox="0 0 264 264"
          xmlns="http://www.w3.org/2000/svg"
          {...(!hasBaseLayer ? svgMeta : {})}
        >
          <defs>
            <clipPath id={`${safeId}-clip`}>
              <circle cx={c} cy={c} r={R} />
            </clipPath>
            {sideArt && !isPicture && !isFullDiscFaceArt && (
              <clipPath id={`${safeId}-label-art`}>
                <circle cx={c} cy={c} r={labelR} />
              </clipPath>
            )}
            {needsBodyDefs && proceduralBodyDefs}
          </defs>
          <g
            clipPath={`url(#${safeId}-clip)`}
            opacity={
              textureUrl !== null || useLiveLiquidCanvas || usePictureCover || isLiquid
                ? 1
                : discOpacity
            }
          >
            {useLiveLiquidCanvas ? (
              groovesOverlayUrl !== null && (
                <image
                  href={groovesOverlayUrl}
                  x={3}
                  y={3}
                  width={258}
                  height={258}
                  opacity={0.36}
                  preserveAspectRatio="xMidYMid meet"
                />
              )
            ) : usePictureCover ? (
              <>
                <circle cx={c} cy={c} r={R} fill="#181614" />
                <image
                  href={pictureArtSrc!}
                  onError={sideArt ? () => setFailedArt(sideArt) : undefined}
                  x={3}
                  y={3}
                  width={258}
                  height={258}
                  preserveAspectRatio="xMidYMid slice"
                  data-picture-art="true"
                />
                {!isGrooveless &&
                  (groovesOverlayUrl !== null ? (
                    <image
                      href={groovesOverlayUrl}
                      x={3}
                      y={3}
                      width={258}
                      height={258}
                      opacity={0.62}
                      preserveAspectRatio="xMidYMid meet"
                    />
                  ) : (
                    grooveLines
                  ))}
              </>
            ) : textureUrl !== null ? (
              <image
                href={textureUrl}
                x={3}
                y={3}
                width={258}
                height={258}
                preserveAspectRatio="xMidYMid meet"
              />
            ) : isLiquid ? (
              <>
                {grooveLines}
                <circle
                  cx={c}
                  cy={c}
                  r={104}
                  fill="none"
                  stroke="rgba(255,255,255,0.14)"
                  strokeWidth={1.2}
                  strokeDasharray="36 170"
                />
              </>
            ) : waitingForWorkerTexture ? (
              <circle cx={c} cy={c} r={R} fill={disc.base} opacity={discOpacity} />
            ) : (
              body
            )}
          </g>
          {/* Rotating center label content */}
          {isFullDiscFaceArt ? null : sideArt && !isPicture ? (
            <>
              {/* Flat drawn label stays underneath until the photo loads and covers it. */}
              {drawnLabelRotating}
              <image
                href={labelArtSrc}
                x={c - labelR}
                y={c - labelR}
                width={labelR * 2}
                height={labelR * 2}
                clipPath={`url(#${safeId}-label-art)`}
                preserveAspectRatio="xMidYMid slice"
                onError={() => setFailedArt(sideArt)}
              />
            </>
          ) : isSingleSidedBack && !sideArt && !usePictureCover ? (
            blankBackRotating
          ) : isPicture ? (
            formattedSide ? (
              <>
                <rect
                  x={c - sidePillW / 2}
                  y={101.5}
                  width={sidePillW}
                  height={12.5}
                  rx={6.25}
                  fill="rgba(16,13,10,0.78)"
                  stroke={
                    isBackFace
                      ? "rgba(246,241,232,0.52)"
                      : "rgba(246,241,232,0.28)"
                  }
                  strokeWidth={isBackFace ? 0.95 : 0.7}
                  data-face-badge={isBackFace ? "back" : "front"}
                />
                <text
                  x={c}
                  y={110.3}
                  textAnchor="middle"
                  fontSize={7.2}
                  fontWeight={700}
                  letterSpacing="0.09em"
                  fill="#f6f1e8"
                  style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
                >
                  {formattedSide}
                </text>
              </>
            ) : null
          ) : (
            drawnLabelRotating
          )}
        </svg>
      </div>
      <div className="vinyl-disc-layer-overlay">
        <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <clipPath id={`${safeId}-oclip`}>
              <circle cx={c} cy={c} r={R} />
            </clipPath>
            <radialGradient id={`${safeId}-spindle`} cx="50%" cy="62%" r="58%">
              <stop offset="0%" stopColor="#26201a" />
              <stop offset="56%" stopColor="#120f0c" />
              <stop offset="100%" stopColor="#070605" />
            </radialGradient>
            {sheenDef}
            {sheenOverlayUrl === null && (
              <mask id={`${safeId}-sheen-mask`}>
                <circle cx={c} cy={c} r={R} fill="#ffffff" />
                <circle cx={c} cy={c} r={labelR} fill="#000000" />
              </mask>
            )}
            {showDrawnLabelVignette && (
              <radialGradient id={`${safeId}-lbl-vignette`} cx="44%" cy="38%" r="64%">
                <stop offset="0%" stopColor="rgba(255,255,255,0.14)" />
                <stop offset="58%" stopColor="rgba(255,255,255,0)" />
                <stop offset="100%" stopColor="rgba(0,0,0,0.14)" />
              </radialGradient>
            )}
          </defs>
          <g clipPath={`url(#${safeId}-oclip)`}>
            {useLiveLiquidCanvas ? (
              liveLiquidChamberRims
            ) : isLiquid ? (
              <>
                <circle
                  cx={c}
                  cy={c}
                  r={124}
                  fill="none"
                  stroke="rgba(255,255,255,0.42)"
                  strokeWidth={2.1}
                />
                <circle
                  cx={c}
                  cy={c}
                  r={126.5}
                  fill="none"
                  stroke="rgba(255,255,255,0.18)"
                  strokeWidth={0.9}
                />
                <circle
                  cx={c}
                  cy={c}
                  r={50}
                  fill="none"
                  stroke="rgba(255,255,255,0.38)"
                  strokeWidth={1.8}
                />
              </>
            ) : null}
            {usePictureCover && (
              <circle
                cx={c}
                cy={c}
                r={R - 1.4}
                fill="none"
                stroke="rgba(255,255,255,0.28)"
                strokeWidth={2.1}
              />
            )}
            {isSingleSidedBack && !sideArt && !usePictureCover && (
              <circle
                cx={c}
                cy={c}
                r={78}
                fill="none"
                stroke="rgba(255,255,255,0.06)"
                strokeWidth={0.75}
              />
            )}
            {isGlow && (
              <circle
                className="vinyl-glow-rim"
                cx={c}
                cy={c}
                r={R - 1.2}
                fill="none"
                stroke={disc.secondary}
                strokeWidth={1.6}
              />
            )}
            {sheenNode}
          </g>
          {outerRimStroke}
          {isFullDiscFaceArt ? (
            <circle
              cx={c}
              cy={c}
              r={16.4}
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth={0.75}
            />
          ) : sideArt && !isPicture ? (
            <circle
              cx={c}
              cy={c}
              r={labelR}
              fill="none"
              stroke="rgba(18,14,10,0.26)"
              strokeWidth={0.75}
            />
          ) : isSingleSidedBack && !sideArt && !usePictureCover ? (
            <circle
              cx={c}
              cy={c}
              r={labelR}
              fill="none"
              stroke="rgba(255,255,255,0.10)"
              strokeWidth={0.75}
            />
          ) : isPicture ? (
            <>
              <circle
                cx={c}
                cy={c}
                r={labelR}
                fill="none"
                stroke="rgba(255,255,255,0.26)"
                strokeWidth={0.75}
              />
              <circle
                cx={c}
                cy={c}
                r={16.4}
                fill="none"
                stroke="rgba(255,255,255,0.20)"
                strokeWidth={0.75}
              />
            </>
          ) : (
            <>
              <circle cx={c} cy={c} r={labelR} fill={`url(#${safeId}-lbl-vignette)`} />
              <circle
                cx={c}
                cy={c}
                r={labelR}
                fill="none"
                stroke="rgba(18,14,10,0.26)"
                strokeWidth={0.75}
              />
            </>
          )}
          {/* Stationary 3D recessed center spindle hole */}
          <circle
            cx={c}
            cy={c + 0.55}
            r={6.35}
            fill="none"
            stroke="rgba(255,255,255,0.28)"
            strokeWidth={0.95}
          />
          <circle cx={c} cy={c - 0.35} r={6.15} fill="rgba(16,12,8,0.34)" />
          <circle cx={c} cy={c} r={5.4} fill={`url(#${safeId}-spindle)`} />
          <circle
            cx={c}
            cy={c}
            r={5.4}
            fill="none"
            stroke="rgba(0,0,0,0.56)"
            strokeWidth={0.7}
          />
          <circle
            className="disc-hit"
            cx={c}
            cy={c}
            r={R}
            fill="transparent"
            onClick={onHitClick}
            onPointerDown={onHitPointerDown}
            onPointerMove={onHitPointerMove}
            onPointerLeave={onHitPointerLeave}
          />
        </svg>
      </div>
      {showLampBacklight && (
        <div
          aria-hidden="true"
          data-testid="vinyl-lamp-backlight"
          className="vinyl-lamp-backlight"
        />
      )}
      {showSpecular && (
        <div
          aria-hidden="true"
          data-testid="vinyl-specular-wedge"
          className="vinyl-specular-wedge"
        />
      )}
    </div>
  );
});

/** Vinyl gets grooves and a paper label; CDs, DVDs and Blu-rays get an optical disc. */
export const VinylDiscSvg = memo(function VinylDiscSvg(props: VinylDiscSvgProps) {
  if (props.disc.optical) {
    const {
      enableSpecularLight: _enableSpecularLight,
      lampBacklight: _lampBacklight,
      ...opticalProps
    } = props;
    return <OpticalDiscSvg {...opticalProps} />;
  }
  return <GroovedDiscSvg {...props} />;
});
