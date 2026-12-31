import { ArrowRight, ChevronLeft, ChevronRight, MousePointerClick, Palette, Shuffle } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  computeFloatingCalloutLayout,
  isPointInTriangle,
} from "../lib/colorWheelCallout";
import { ReleaseCoverThumb } from "./ReleaseCoverTrigger";
import { extractCleanArtists } from "../lib/format";
import type { CoverPaletteInfo, CoverPaletteMap } from "../types";

export interface ColorSpectrumItem {
  release_id: number;
  title: string;
  artists: string[];
  year?: number | null;
  cover_image: string | null;
  thumb?: string | null;
}

interface ColorSpectrumLabProps {
  items: ColorSpectrumItem[];
  palettes: CoverPaletteMap;
  paletteStatus: "loading" | "ready" | "error";
  onOpenRelease: (el: HTMLElement | null, releaseId: number) => void;
  formatCoverSrc?: (url: string | null) => string | null;
}

type FaceMode = "color" | "cover";
type HueSource = "accent" | "primary";

interface HslColor {
  h: number;
  s: number;
  l: number;
}

interface SpectrumEntry {
  item: ColorSpectrumItem;
  palette: CoverPaletteInfo | null;
  swatchHex: string;
  wheelHex: string;
  primaryHex: string;
  secondaryHex: string;
  accentHex: string;
  hsl: HslColor | null;
  isMono: boolean;
  isMissing: boolean;
  vividness: number;
  monogram: string;
}

interface WheelCell {
  entry: SpectrumEntry;
  wheelHex: string;
  cx: number;
  cy: number;
  midR: number;
  angleRad: number;
  startAngle: number;
  endAngle: number;
  innerR: number;
  outerR: number;
  tileR: number;
  wedgePath: string;
  ringType: "mono" | "main" | "cover";
}

interface WheelBin {
  key: string;
  ringType: "mono" | "main";
  binIdx: number;
  entries: SpectrumEntry[];
  representative: SpectrumEntry;
  wheelHex: string;
  startAngle: number;
  endAngle: number;
  angleRad: number;
  innerR: number;
  outerR: number;
  wedgePath: string;
}

const TWO_PI = Math.PI * 2;
const WHEEL_SIZE = 560;
const WHEEL_CENTER = WHEEL_SIZE / 2;
const WHEEL_HUB_R = 64;
const WHEEL_RING_BANDS: ReadonlyArray<readonly [number, number]> = [
  [68, 114],
  [114, 163],
  [163, 213],
  [213, 264],
];

const PRISM_HUB_R = 66;
const PRISM_MONO_IN = 70;
const PRISM_MONO_OUT = 101;
const PRISM_GROOVE_IN = 101;
const PRISM_GROOVE_OUT = 107;
const PRISM_MAIN_IN = 107;
const PRISM_MAIN_OUT = 260;
const JEWEL_OUTER_R = 257;
const JEWEL_RIM_R = 263;
const SMALL_COLOR_LIMIT = 16;
const BINNED_COLOR_THRESHOLD = 180;
const SMALL_COVER_LIMIT = 12;
const LARGE_COVER_THRESHOLD = 120;
const COVER_SAMPLE_CAP = 96;
const MONO_BIN_THRESHOLD = 36;
const HUE_BIN_COUNT = 72;
const MONO_BIN_COUNT = 24;
const CORRIDOR_WINDOW_MS = 420;
const CORRIDOR_DWELL_MS = 220;
const CORRIDOR_EDGE_PAD_PX = 14;
const PRISM_MICRO_GROOVES: ReadonlyArray<number> = [118, 140, 162, 184, 206, 228, 250];
const FULL_MICRO_GROOVES: ReadonlyArray<number> = [
  82, 98, 114, 130, 146, 162, 178, 194, 210, 226, 242, 254,
];
const PRISM_SHEEN_PATHS: ReadonlyArray<string> = [
  buildAnnularWedgePath(WHEEL_CENTER, WHEEL_CENTER, PRISM_MAIN_IN, PRISM_MAIN_OUT, -2.48, -1.9),
  buildAnnularWedgePath(WHEEL_CENTER, WHEEL_CENTER, PRISM_MAIN_IN, PRISM_MAIN_OUT, 0.66, 1.24),
];
const FULL_SHEEN_PATHS: ReadonlyArray<string> = [
  buildAnnularWedgePath(WHEEL_CENTER, WHEEL_CENTER, PRISM_MONO_IN, PRISM_MAIN_OUT, -2.48, -1.9),
  buildAnnularWedgePath(WHEEL_CENTER, WHEEL_CENTER, PRISM_MONO_IN, PRISM_MAIN_OUT, 0.66, 1.24),
];
const JEWEL_TICK_ANGLES: ReadonlyArray<number> = Array.from({ length: 24 }, (_, i) => i * 15);
const JEWEL_RIM_SEGMENTS: ReadonlyArray<{ d: string; color: string; key: number }> = Array.from(
  { length: 72 },
  (_, i) => {
    const startRad = -Math.PI / 2 + ((i * 5) * Math.PI) / 180;
    const endRad = -Math.PI / 2 + (((i + 1) * 5 + 0.15) * Math.PI) / 180;
    const x1 = WHEEL_CENTER + JEWEL_RIM_R * Math.cos(startRad);
    const y1 = WHEEL_CENTER + JEWEL_RIM_R * Math.sin(startRad);
    const x2 = WHEEL_CENTER + JEWEL_RIM_R * Math.cos(endRad);
    const y2 = WHEEL_CENTER + JEWEL_RIM_R * Math.sin(endRad);
    return {
      key: i,
      color: hslToHex(i * 5 + 2.5, 0.72, 0.52),
      d: `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${JEWEL_RIM_R} ${JEWEL_RIM_R} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    };
  },
);
const DENSITY_TICK_SEGMENTS: ReadonlyArray<{
  key: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}> = Array.from({ length: HUE_BIN_COUNT }, (_, i) => {
  const rad = -Math.PI / 2 + ((i * 5) * Math.PI) / 180;
  const isMajor = i % 6 === 0;
  const r0 = isMajor ? 252 : 256;
  return {
    key: i,
    x1: WHEEL_CENTER + r0 * Math.cos(rad),
    y1: WHEEL_CENTER + r0 * Math.sin(rad),
    x2: WHEEL_CENTER + PRISM_MAIN_OUT * Math.cos(rad),
    y2: WHEEL_CENTER + PRISM_MAIN_OUT * Math.sin(rad),
  };
});

function makeSeededRng(seed: number): () => number {
  let state = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0) || 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shortestSignedDeg(fromDeg: number, toDeg: number): number {
  return (((toDeg - fromDeg + 540) % 360) - 180);
}

function layoutJewelAngles(sortedTargetDegs: number[], minGapDeg: number): number[] {
  const n = sortedTargetDegs.length;
  if (n <= 1) return sortedTargetDegs.map((d) => ((d % 360) + 360) % 360);
  const effectiveGap = Math.min(minGapDeg, 360 / n);
  const u = sortedTargetDegs.map((d) => ((d % 360) + 360) % 360);
  for (let iter = 0; iter < 56; iter++) {
    let adjusted = false;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const isWrap = next === 0;
      const delta = isWrap ? u[0] + 360 - u[n - 1] : u[next] - u[i];
      if (delta < effectiveGap) {
        const push = (effectiveGap - delta) * 0.5;
        u[i] -= push;
        u[next] += push;
        adjusted = true;
      }
    }
    if (!adjusted) break;
  }
  return u.map((d) => ((d % 360) + 360) % 360);
}

function stratifiedSample<T>(items: T[], targetCount: number, seed: number): T[] {
  if (targetCount <= 0 || items.length === 0) return [];
  if (items.length <= targetCount) return [...items];
  const out: T[] = [];
  if (seed === 0) {
    for (let i = 0; i < targetCount; i++) {
      const idx = Math.min(
        items.length - 1,
        Math.floor(((i + 0.5) * items.length) / targetCount),
      );
      out.push(items[idx]);
    }
    return out;
  }
  const rng = makeSeededRng(seed);
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor((i * items.length) / targetCount);
    const end = Math.max(start + 1, Math.floor(((i + 1) * items.length) / targetCount));
    const idx = Math.min(items.length - 1, start + Math.floor(rng() * (end - start)));
    out.push(items[idx]);
  }
  return out;
}

function sampleCoverEntries(
  mono: SpectrumEntry[],
  chromatic: SpectrumEntry[],
  cap: number,
  seed: number,
): { monoSample: SpectrumEntry[]; chromaticSample: SpectrumEntry[] } {
  const total = mono.length + chromatic.length;
  if (total <= cap) {
    return { monoSample: mono, chromaticSample: chromatic };
  }
  let monoTarget =
    mono.length === 0
      ? 0
      : Math.min(mono.length, Math.max(8, Math.round((mono.length / total) * cap)));
  let chromTarget = Math.min(chromatic.length, cap - monoTarget);
  if (monoTarget + chromTarget < cap && mono.length > monoTarget) {
    monoTarget = Math.min(mono.length, cap - chromTarget);
  }
  const sortedChromatic = sortChromaticByHueSmooth(chromatic);
  return {
    monoSample: stratifiedSample(mono, monoTarget, seed === 0 ? 0 : seed * 3 + 1),
    chromaticSample: stratifiedSample(
      sortedChromatic,
      chromTarget,
      seed === 0 ? 0 : seed * 7 + 2,
    ),
  };
}

function sortChromaticByHueSmooth(entries: SpectrumEntry[]): SpectrumEntry[] {
  if (entries.length <= 1) return [...entries];
  const byHue = [...entries].sort(
    (a, b) =>
      (a.hsl?.h ?? 0) - (b.hsl?.h ?? 0) ||
      (a.hsl?.l ?? 0) - (b.hsl?.l ?? 0) ||
      a.item.title.localeCompare(b.item.title),
  );
  const out: SpectrumEntry[] = [];
  let clusterStart = 0;
  let clusterIdx = 0;
  while (clusterStart < byHue.length) {
    const baseHue = byHue[clusterStart].hsl?.h ?? 0;
    let clusterEnd = clusterStart + 1;
    while (clusterEnd < byHue.length && (byHue[clusterEnd].hsl?.h ?? 0) - baseHue < 4) {
      clusterEnd += 1;
    }
    const slice = byHue.slice(clusterStart, clusterEnd);
    const asc = clusterIdx % 2 === 0;
    slice.sort((a, b) => {
      const dl = (a.hsl?.l ?? 0) - (b.hsl?.l ?? 0);
      if (Math.abs(dl) > 0.001) return asc ? dl : -dl;
      return a.item.title.localeCompare(b.item.title);
    });
    out.push(...slice);
    clusterStart = clusterEnd;
    clusterIdx += 1;
  }
  return out;
}

function hexToHsl(hex: string): HslColor {
  const cleaned = hex.trim().replace(/^#/, "");
  const full =
    cleaned.length === 3
      ? cleaned
          .split("")
          .map((c) => c + c)
          .join("")
      : cleaned;
  if (full.length !== 6) return { h: 0, s: 0, l: 0 };
  const r = Number.parseInt(full.slice(0, 2), 16) / 255;
  const g = Number.parseInt(full.slice(2, 4), 16) / 255;
  const b = Number.parseInt(full.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return { h: 0, s: 0, l: 0 };
  }
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  } else if (max === g) {
    h = ((b - r) / d + 2) / 6;
  } else {
    h = ((r - g) / d + 4) / 6;
  }
  return { h: h * 360, s, l };
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c;
    g = x;
    b = 0;
  } else if (hue < 120) {
    r = x;
    g = c;
    b = 0;
  } else if (hue < 180) {
    r = 0;
    g = c;
    b = x;
  } else if (hue < 240) {
    r = 0;
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    g = 0;
    b = c;
  } else {
    r = c;
    g = 0;
    b = x;
  }
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round((v + m) * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function getMonogram(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "LP";
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function buildAnnularWedgePath(
  cx: number,
  cy: number,
  rIn: number,
  rOut: number,
  startRad: number,
  endRad: number,
): string {
  const span = endRad - startRad;
  // Handle single-item full ring cleanly without degenerate arc
  const safeSpan = span >= Math.PI * 1.999 ? Math.PI * 1.999 : span;
  const end = startRad + safeSpan;
  const largeArc = safeSpan > Math.PI ? 1 : 0;

  const x1 = cx + rOut * Math.cos(startRad);
  const y1 = cy + rOut * Math.sin(startRad);
  const x2 = cx + rOut * Math.cos(end);
  const y2 = cy + rOut * Math.sin(end);
  const x3 = cx + rIn * Math.cos(end);
  const y3 = cy + rIn * Math.sin(end);
  const x4 = cx + rIn * Math.cos(startRad);
  const y4 = cy + rIn * Math.sin(startRad);

  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${rOut.toFixed(2)} ${rOut.toFixed(2)} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${rIn.toFixed(2)} ${rIn.toFixed(2)} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    "Z",
  ].join(" ");
}

function splitIntoChromaticTiers(entries: SpectrumEntry[], tierCount: number): SpectrumEntry[][] {
  if (tierCount <= 0) return [];
  if (entries.length === 0) return Array.from({ length: tierCount }, () => []);
  // Sort by vividness ascending so inner rings are softer and outermost ring is most vivid
  const byVivid = [...entries].sort(
    (a, b) => a.vividness - b.vividness || a.item.title.localeCompare(b.item.title),
  );
  // Proportions roughly scale with ring circumference
  const weights =
    tierCount === 3
      ? [0.24, 0.34, 0.42]
      : tierCount === 4
        ? [0.16, 0.23, 0.29, 0.32]
        : Array.from({ length: tierCount }, () => 1 / tierCount);
  const weightSum = weights.reduce((a, b) => a + b, 0);

  const buckets: SpectrumEntry[][] = [];
  let cursor = 0;
  for (let i = 0; i < tierCount; i++) {
    const remaining = byVivid.length - cursor;
    const target =
      i === tierCount - 1
        ? remaining
        : Math.max(0, Math.min(remaining, Math.round((weights[i] / weightSum) * byVivid.length)));
    const slice = byVivid.slice(cursor, cursor + target);
    slice.sort(
      (a, b) =>
        (a.hsl?.h ?? 0) - (b.hsl?.h ?? 0) ||
        b.vividness - a.vividness ||
        a.item.title.localeCompare(b.item.title),
    );
    buckets.push(slice);
    cursor += target;
  }
  return buckets;
}

export function ColorSpectrumLab({
  items,
  palettes,
  paletteStatus,
  onOpenRelease,
  formatCoverSrc,
}: ColorSpectrumLabProps) {
  const resolveCoverSrc = useCallback(
    (url: string | null) => (formatCoverSrc ? formatCoverSrc(url) : url),
    [formatCoverSrc],
  );
  const [faceMode, setFaceMode] = useState<FaceMode>("color");
  const [hueSource, setHueSource] = useState<HueSource>("accent");
  const [coverShuffleSeed, setCoverShuffleSeed] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [hoverId, setHoverId] = useState<number | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [isOverClickable, setIsOverClickable] = useState(false);
  const [isOverHub, setIsOverHub] = useState(false);
  const [isBarPressed, setIsBarPressed] = useState(false);
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());

  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const wheelWrapRef = useRef<HTMLDivElement | null>(null);
  const floatingCardRef = useRef<HTMLElement | null>(null);
  const mobileDockCardRef = useRef<HTMLDivElement | null>(null);
  const hitAreaRef = useRef<HTMLDivElement | null>(null);
  const cachedStageRectRef = useRef<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const cachedSvgRectRef = useRef<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const cachedCardRectRef = useRef<{
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } | null>(null);
  const svgRectDirtyRef = useRef(true);
  const cardRectDirtyRef = useRef(true);
  const cardVisibleOnDesktopRef = useRef(false);
  const getVisibleOriginCard = useCallback((): HTMLElement | null => {
    const desktopCard = floatingCardRef.current;
    if (desktopCard && desktopCard.getBoundingClientRect().width > 0) {
      return desktopCard;
    }
    const mobileCard = mobileDockCardRef.current;
    if (mobileCard && mobileCard.getBoundingClientRect().width > 0) {
      return mobileCard;
    }
    return desktopCard ?? mobileCard ?? wheelWrapRef.current;
  }, []);
  const hasItems = items.length > 0;
  const [calloutMetrics, setCalloutMetrics] = useState({
    stageW: 1088,
    stageH: 532,
    wheelCx: 544,
    wheelCy: 266,
    wheelW: 492,
    cardW: 268,
    cardH: 300,
  });

  const safeCorridorRef = useRef<{
    originX: number;
    originY: number;
    lastX: number;
    lastY: number;
    timestamp: number;
    pendingHitId: number | null;
    dwellTimer: ReturnType<typeof setTimeout> | null;
  }>({
    originX: 0,
    originY: 0,
    lastX: 0,
    lastY: 0,
    timestamp: -Infinity,
    pendingHitId: null,
    dwellTimer: null,
  });

  const clearPendingDwell = useCallback(() => {
    const sc = safeCorridorRef.current;
    if (sc.dwellTimer !== null) {
      clearTimeout(sc.dwellTimer);
      sc.dwellTimer = null;
    }
    sc.pendingHitId = null;
  }, []);

  useEffect(() => {
    return () => {
      clearPendingDwell();
    };
  }, [clearPendingDwell]);

  useEffect(() => {
    const el = hitAreaRef.current;
    if (!el) return;
    const handleTouchMove = (e: TouchEvent) => {
      if (e.cancelable) {
        e.preventDefault();
      }
    };
    el.addEventListener("touchmove", handleTouchMove, { passive: false });
    return () => {
      el.removeEventListener("touchmove", handleTouchMove);
    };
  }, [hasItems]);
  const pointerStateRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    startTime: number;
    moved: number;
    wasAlreadySelected: boolean;
    downReleaseId: number | null;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    startTime: 0,
    moved: 0,
    wasAlreadySelected: false,
    downReleaseId: null,
  });

  const markImageFailed = useCallback((url: string) => {
    setFailedImages((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  const { entries, monoEntries, chromaticEntries, defaultVividId, monoCount, missingCount } =
    useMemo(() => {
      const all: SpectrumEntry[] = items.map((item) => {
        const palette = palettes[String(item.release_id)] ?? null;
        const primaryHex = palette ? (palette.raw_primary ?? palette.primary) : "#2d2620";
        const secondaryHex = palette ? (palette.raw_secondary ?? palette.secondary) : "#1d1814";
        const accentHex = palette ? (palette.raw_accent ?? palette.accent) : "#2d2620";
        const swatchHex = palette ? (hueSource === "accent" ? accentHex : primaryHex) : "#2d2620";
        const hsl = palette ? hexToHsl(swatchHex) : null;
        const isMissing = !palette;
        const isMono = !palette || !hsl || Boolean(palette.is_monochrome) || hsl.s < 0.22;
        const wheelHex =
          !palette || !hsl
            ? "#2d2620"
            : isMono
              ? hsl.l < 0.14
                ? hslToHex(hsl.h, hsl.s, 0.14)
                : swatchHex
              : hslToHex(
                  hsl.h,
                  Math.min(0.96, Math.max(0.42, hsl.s)),
                  Math.min(0.72, Math.max(0.36, hsl.l)),
                );
        const vividness = hsl && !isMono ? hsl.s * (1 - Math.abs(hsl.l - 0.52) * 0.45) : 0;
        return {
          item,
          palette,
          swatchHex,
          wheelHex,
          primaryHex,
          secondaryHex,
          accentHex,
          hsl,
          isMono,
          isMissing,
          vividness,
          monogram: getMonogram(item.title),
        };
      });

      const mono = all
        .filter((e) => e.isMono)
        .sort((a, b) => {
          if (a.isMissing !== b.isMissing) return a.isMissing ? 1 : -1;
          return (b.hsl?.l ?? 0) - (a.hsl?.l ?? 0) || a.item.title.localeCompare(b.item.title);
        });

      const chromatic = all.filter((e) => !e.isMono);
      const topVivid = [...chromatic].sort((a, b) => b.vividness - a.vividness)[0] ?? all[0] ?? null;

      return {
        entries: all,
        monoEntries: mono,
        chromaticEntries: chromatic,
        defaultVividId: topVivid?.item.release_id ?? null,
        monoCount: mono.filter((e) => !e.isMissing).length,
        missingCount: mono.filter((e) => e.isMissing).length,
      };
    }, [items, palettes, hueSource]);

  useEffect(() => {
    if (entries.length === 0 || paletteStatus === "loading") return;
    setSelectedId((cur) => {
      if (cur !== null && entries.some((e) => e.item.release_id === cur)) {
        return cur;
      }
      return defaultVividId;
    });
  }, [entries, defaultVividId, paletteStatus]);

  const hasMono = monoEntries.length > 0;
  const hasChromatic = chromaticEntries.length > 0;
  const isSmallColorMode =
    hasChromatic &&
    chromaticEntries.length < SMALL_COLOR_LIMIT &&
    entries.length < SMALL_COLOR_LIMIT;
  const isBinnedColorMode = chromaticEntries.length > BINNED_COLOR_THRESHOLD;
  const isMonoBinned = isBinnedColorMode && monoEntries.length > MONO_BIN_THRESHOLD;
  const isSmallCoverMode = entries.length <= SMALL_COVER_LIMIT;
  const isLargeCoverMode = entries.length > LARGE_COVER_THRESHOLD;
  const colorMainIn = hasMono ? PRISM_MAIN_IN : PRISM_MONO_IN;
  const colorMonoOut = hasChromatic ? PRISM_MONO_OUT : PRISM_MAIN_OUT;

  const { prismMonoCells, prismMainCells, prismWheelCells, prismMonoBins, prismHueBins } =
    useMemo((): {
      prismMonoCells: WheelCell[];
      prismMainCells: WheelCell[];
      prismWheelCells: WheelCell[];
      prismMonoBins: WheelBin[];
      prismHueBins: WheelBin[];
    } => {
      const buildRing = (
        ringEntries: SpectrumEntry[],
        innerR: number,
        outerR: number,
        ringType: "mono" | "main",
        gapDeg = 0,
      ): WheelCell[] => {
        if (ringEntries.length === 0) return [];
        const midR = (innerR + outerR) / 2;
        const stepRad = TWO_PI / ringEntries.length;
        const gapRad = gapDeg > 0 ? Math.min(stepRad * 0.35, (gapDeg * Math.PI) / 180) : 0;
        return ringEntries.map((entry, idx) => {
          const startAngle = -Math.PI / 2 + idx * stepRad + gapRad / 2;
          const endAngle = -Math.PI / 2 + (idx + 1) * stepRad - gapRad / 2;
          const angleRad = (startAngle + endAngle) / 2;
          return {
            entry,
            wheelHex: entry.wheelHex,
            cx: WHEEL_CENTER + midR * Math.cos(angleRad),
            cy: WHEEL_CENTER + midR * Math.sin(angleRad),
            midR,
            angleRad,
            startAngle,
            endAngle,
            innerR,
            outerR,
            tileR: 0,
            wedgePath: buildAnnularWedgePath(
              WHEEL_CENTER,
              WHEEL_CENTER,
              innerR,
              outerR,
              startAngle,
              endAngle,
            ),
            ringType,
          };
        });
      };

      if (isSmallColorMode) {
        const sorted = [...chromaticEntries].sort(
          (a, b) =>
            (a.hsl?.h ?? 0) - (b.hsl?.h ?? 0) ||
            (a.hsl?.l ?? 0) - (b.hsl?.l ?? 0) ||
            a.item.title.localeCompare(b.item.title),
        );
        const spanDeg = Math.max(16, Math.min(26, 24 - sorted.length * 0.5));
        const placedDegs = layoutJewelAngles(
          sorted.map((e) => e.hsl?.h ?? 0),
          spanDeg + 3,
        );
        const halfSpanRad = ((spanDeg * 0.5) * Math.PI) / 180;
        const innerR = colorMainIn;
        const outerR = JEWEL_OUTER_R;
        const midR = (innerR + outerR) / 2;

        const mainCells: WheelCell[] = sorted.map((entry, idx) => {
          const angleRad = -Math.PI / 2 + (placedDegs[idx] * Math.PI) / 180;
          const startAngle = angleRad - halfSpanRad;
          const endAngle = angleRad + halfSpanRad;
          return {
            entry,
            wheelHex: entry.wheelHex,
            cx: WHEEL_CENTER + midR * Math.cos(angleRad),
            cy: WHEEL_CENTER + midR * Math.sin(angleRad),
            midR,
            angleRad,
            startAngle,
            endAngle,
            innerR,
            outerR,
            tileR: 0,
            wedgePath: buildAnnularWedgePath(
              WHEEL_CENTER,
              WHEEL_CENTER,
              innerR,
              outerR,
              startAngle,
              endAngle,
            ),
            ringType: "main",
          };
        });

        const monoCells = buildRing(monoEntries, PRISM_MONO_IN, PRISM_MONO_OUT, "mono", 3);
        return {
          prismMonoCells: monoCells,
          prismMainCells: mainCells,
          prismWheelCells: [...monoCells, ...mainCells],
          prismMonoBins: [],
          prismHueBins: [],
        };
      }

      if (isBinnedColorMode) {
        const hueBuckets: SpectrumEntry[][] = Array.from({ length: HUE_BIN_COUNT }, () => []);
        for (const entry of chromaticEntries) {
          const h = (((entry.hsl?.h ?? 0) % 360) + 360) % 360;
          const binIdx = Math.min(HUE_BIN_COUNT - 1, Math.floor(h / (360 / HUE_BIN_COUNT)));
          hueBuckets[binIdx].push(entry);
        }
        let maxHueCount = 1;
        for (const bucket of hueBuckets) {
          bucket.sort(
            (a, b) =>
              b.vividness - a.vividness ||
              (b.hsl?.l ?? 0) - (a.hsl?.l ?? 0) ||
              a.item.title.localeCompare(b.item.title),
          );
          if (bucket.length > maxHueCount) maxHueCount = bucket.length;
        }
        const hueStepRad = TWO_PI / HUE_BIN_COUNT;
        const hueBins: WheelBin[] = [];
        for (let binIdx = 0; binIdx < HUE_BIN_COUNT; binIdx++) {
          const bucket = hueBuckets[binIdx];
          if (bucket.length === 0) continue;
          const representative = bucket[0];
          const startAngle = -Math.PI / 2 + binIdx * hueStepRad;
          const endAngle = startAngle + hueStepRad;
          const outerR = 192 + 68 * Math.sqrt(bucket.length / maxHueCount);
          hueBins.push({
            key: `hbin-${binIdx}`,
            ringType: "main",
            binIdx,
            entries: bucket,
            representative,
            wheelHex: representative.wheelHex,
            startAngle,
            endAngle,
            angleRad: (startAngle + endAngle) / 2,
            innerR: colorMainIn,
            outerR,
            wedgePath: buildAnnularWedgePath(
              WHEEL_CENTER,
              WHEEL_CENTER,
              colorMainIn,
              outerR,
              startAngle,
              endAngle,
            ),
          });
        }

        const monoBins: WheelBin[] = [];
        let monoCells: WheelCell[] = [];
        if (isMonoBinned) {
          const monoBuckets: SpectrumEntry[][] = Array.from({ length: MONO_BIN_COUNT }, () => []);
          for (const entry of monoEntries) {
            const lightness = entry.isMissing ? 0 : Math.max(0, Math.min(0.9999, entry.hsl?.l ?? 0));
            const binIdx = Math.min(
              MONO_BIN_COUNT - 1,
              Math.floor((1 - lightness) * MONO_BIN_COUNT),
            );
            monoBuckets[binIdx].push(entry);
          }
          const monoStepRad = TWO_PI / MONO_BIN_COUNT;
          for (let binIdx = 0; binIdx < MONO_BIN_COUNT; binIdx++) {
            const bucket = monoBuckets[binIdx];
            if (bucket.length === 0) continue;
            bucket.sort(
              (a, b) =>
                (a.isMissing === b.isMissing ? 0 : a.isMissing ? 1 : -1) ||
                (b.hsl?.l ?? 0) - (a.hsl?.l ?? 0) ||
                a.item.title.localeCompare(b.item.title),
            );
            const representative = bucket[0];
            const startAngle = -Math.PI / 2 + binIdx * monoStepRad;
            const endAngle = startAngle + monoStepRad;
            monoBins.push({
              key: `mbin-${binIdx}`,
              ringType: "mono",
              binIdx,
              entries: bucket,
              representative,
              wheelHex: representative.wheelHex,
              startAngle,
              endAngle,
              angleRad: (startAngle + endAngle) / 2,
              innerR: PRISM_MONO_IN,
              outerR: PRISM_MONO_OUT,
              wedgePath: buildAnnularWedgePath(
                WHEEL_CENTER,
                WHEEL_CENTER,
                PRISM_MONO_IN,
                PRISM_MONO_OUT,
                startAngle,
                endAngle,
              ),
            });
          }
        } else {
          monoCells = buildRing(monoEntries, PRISM_MONO_IN, PRISM_MONO_OUT, "mono");
        }

        return {
          prismMonoCells: monoCells,
          prismMainCells: [],
          prismWheelCells: monoCells,
          prismMonoBins: monoBins,
          prismHueBins: hueBins,
        };
      }

      const monoCells = buildRing(monoEntries, PRISM_MONO_IN, colorMonoOut, "mono");
      const mainSorted = sortChromaticByHueSmooth(chromaticEntries);
      const mainCells = buildRing(mainSorted, colorMainIn, PRISM_MAIN_OUT, "main");
      return {
        prismMonoCells: monoCells,
        prismMainCells: mainCells,
        prismWheelCells: [...monoCells, ...mainCells],
        prismMonoBins: [],
        prismHueBins: [],
      };
    }, [
      monoEntries,
      chromaticEntries,
      isSmallColorMode,
      isBinnedColorMode,
      isMonoBinned,
      colorMainIn,
      colorMonoOut,
    ]);

  const coverWheelCells = useMemo((): WheelCell[] => {
    if (entries.length === 0) return [];
    const cells: WheelCell[] = [];

    if (isSmallCoverMode) {
      const ordered = [...sortChromaticByHueSmooth(chromaticEntries), ...monoEntries];
      const midR = 165;
      const stepRad = TWO_PI / ordered.length;
      const tileR = Math.max(
        24,
        Math.min(42, ((Math.PI * midR) / ordered.length) * 0.82),
      );
      ordered.forEach((entry, idx) => {
        const startAngle = -Math.PI / 2 + idx * stepRad;
        const endAngle = startAngle + stepRad;
        const angleRad = (startAngle + endAngle) / 2;
        const cx = WHEEL_CENTER + midR * Math.cos(angleRad);
        const cy = WHEEL_CENTER + midR * Math.sin(angleRad);
        cells.push({
          entry,
          wheelHex: entry.wheelHex,
          cx,
          cy,
          midR,
          angleRad,
          startAngle,
          endAngle,
          innerR: midR - tileR,
          outerR: midR + tileR,
          tileR,
          wedgePath: buildAnnularWedgePath(
            WHEEL_CENTER,
            WHEEL_CENTER,
            midR - tileR,
            midR + tileR,
            startAngle,
            endAngle,
          ),
          ringType: "cover",
        });
      });
      return cells;
    }

    const { monoSample, chromaticSample } = isLargeCoverMode
      ? sampleCoverEntries(monoEntries, chromaticEntries, COVER_SAMPLE_CAP, coverShuffleSeed)
      : { monoSample: monoEntries, chromaticSample: chromaticEntries };

    const hasSampleMono = monoSample.length > 0;
    const hasSampleChromatic = chromaticSample.length > 0;
    let ringData: SpectrumEntry[][];
    if (!hasSampleChromatic) {
      // Distribute all-monochrome collections across the 4 orbital bands
      const weights = [0.16, 0.23, 0.29, 0.32];
      ringData = [];
      let cursor = 0;
      for (let i = 0; i < 4; i++) {
        const remaining = monoSample.length - cursor;
        const take =
          i === 3 ? remaining : Math.max(0, Math.min(remaining, Math.round(weights[i] * monoSample.length)));
        ringData.push(monoSample.slice(cursor, cursor + take));
        cursor += take;
      }
    } else if (hasSampleMono) {
      ringData = [monoSample, ...splitIntoChromaticTiers(chromaticSample, 3)];
    } else {
      ringData = splitIntoChromaticTiers(chromaticSample, 4);
    }

    ringData.forEach((ringEntries, ringIdx) => {
      if (ringEntries.length === 0) return;
      const [innerR, outerR] = WHEEL_RING_BANDS[ringIdx];
      const midR = (innerR + outerR) / 2;
      const bandH = outerR - innerR;
      const stepRad = TWO_PI / ringEntries.length;
      const tileR = Math.max(
        9,
        Math.min(bandH * 0.45, ((Math.PI * midR) / ringEntries.length) * 0.9),
      );

      ringEntries.forEach((entry, idx) => {
        const startAngle = -Math.PI / 2 + idx * stepRad;
        const endAngle = startAngle + stepRad;
        const angleRad = (startAngle + endAngle) / 2;
        const cx = WHEEL_CENTER + midR * Math.cos(angleRad);
        const cy = WHEEL_CENTER + midR * Math.sin(angleRad);
        cells.push({
          entry,
          wheelHex: entry.wheelHex,
          cx,
          cy,
          midR,
          angleRad,
          startAngle,
          endAngle,
          innerR,
          outerR,
          tileR,
          wedgePath: buildAnnularWedgePath(
            WHEEL_CENTER,
            WHEEL_CENTER,
            innerR,
            outerR,
            startAngle,
            endAngle,
          ),
          ringType: "cover",
        });
      });
    });

    return cells;
  }, [entries.length, monoEntries, chromaticEntries, isSmallCoverMode, isLargeCoverMode, coverShuffleSeed]);

  const activeId = hoverId ?? selectedId ?? defaultVividId;
  const activeEntry = useMemo(
    () => entries.find((e) => e.item.release_id === activeId) ?? entries[0] ?? null,
    [entries, activeId],
  );

  const activeBinInfo = useMemo((): { bin: WheelBin; index: number } | null => {
    if (!isBinnedColorMode || activeId === null) return null;
    for (const bin of prismHueBins) {
      const idx = bin.entries.findIndex((e) => e.item.release_id === activeId);
      if (idx !== -1) return { bin, index: idx };
    }
    for (const bin of prismMonoBins) {
      const idx = bin.entries.findIndex((e) => e.item.release_id === activeId);
      if (idx !== -1) return { bin, index: idx };
    }
    return null;
  }, [isBinnedColorMode, activeId, prismHueBins, prismMonoBins]);

  const stepActiveBin = useCallback(
    (delta: number) => {
      if (!activeBinInfo || activeBinInfo.bin.entries.length <= 1) return;
      const list = activeBinInfo.bin.entries;
      const nextIdx = (activeBinInfo.index + delta + list.length) % list.length;
      setHoverId(null);
      setSelectedId(list[nextIdx].item.release_id);
    },
    [activeBinInfo],
  );

  const activeWheelCells = faceMode === "color" ? prismWheelCells : coverWheelCells;
  const activeWheelCell = useMemo(
    () => activeWheelCells.find((c) => c.entry.item.release_id === activeId) ?? null,
    [activeWheelCells, activeId],
  );

  const measureCalloutStage = useCallback(() => {
    const stage = stageRef.current;
    const wheel = wheelWrapRef.current;
    if (!stage || !wheel) return;
    const stageRect = stage.getBoundingClientRect();
    const wheelRect = wheel.getBoundingClientRect();
    const svg = svgRef.current;
    const svgRect = svg ? svg.getBoundingClientRect() : null;
    if (svgRect && svgRect.width > 0 && svgRect.height > 0) {
      cachedSvgRectRef.current = {
        left: svgRect.left,
        top: svgRect.top,
        width: svgRect.width,
        height: svgRect.height,
      };
      svgRectDirtyRef.current = false;
    } else {
      cachedSvgRectRef.current = null;
      svgRectDirtyRef.current = true;
    }
    const card = floatingCardRef.current;
    const cardRect = card ? card.getBoundingClientRect() : null;
    if (cardRect && cardRect.width > 0 && cardRect.height > 0) {
      cachedCardRectRef.current = {
        left: cardRect.left,
        top: cardRect.top,
        right: cardRect.right,
        bottom: cardRect.bottom,
        width: cardRect.width,
        height: cardRect.height,
      };
      cardRectDirtyRef.current = false;
      cardVisibleOnDesktopRef.current = true;
    } else {
      cachedCardRectRef.current = null;
      cardRectDirtyRef.current = true;
      cardVisibleOnDesktopRef.current = false;
    }
    if (stageRect.width <= 0 || stageRect.height <= 0 || wheelRect.width <= 0) {
      cachedStageRectRef.current = null;
      return;
    }
    cachedStageRectRef.current = {
      left: stageRect.left,
      top: stageRect.top,
      width: stageRect.width,
      height: stageRect.height,
    };
    const fallbackCardW = stageRect.width >= 1100 ? 268 : 248;
    const next = {
      stageW: stageRect.width,
      stageH: stageRect.height,
      wheelCx: wheelRect.left - stageRect.left + wheelRect.width / 2,
      wheelCy: wheelRect.top - stageRect.top + wheelRect.height / 2,
      wheelW: wheelRect.width,
      cardW: cardRect && cardRect.width > 0 ? cardRect.width : fallbackCardW,
      cardH: cardRect && cardRect.height > 0 ? cardRect.height : 300,
    };
    setCalloutMetrics((prev) => {
      if (
        Math.abs(prev.stageW - next.stageW) < 0.5 &&
        Math.abs(prev.stageH - next.stageH) < 0.5 &&
        Math.abs(prev.wheelCx - next.wheelCx) < 0.5 &&
        Math.abs(prev.wheelCy - next.wheelCy) < 0.5 &&
        Math.abs(prev.wheelW - next.wheelW) < 0.5 &&
        Math.abs(prev.cardW - next.cardW) < 0.5 &&
        Math.abs(prev.cardH - next.cardH) < 0.5
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const hasBinStepper = Boolean(
    faceMode === "color" && activeBinInfo && activeBinInfo.bin.entries.length > 1,
  );
  const hasActiveEntry = Boolean(activeEntry);
  const hasSwatches = Boolean(activeEntry?.palette);

  useLayoutEffect(() => {
    measureCalloutStage();
  }, [
    measureCalloutStage,
    hasItems,
    hasActiveEntry,
    hasBinStepper,
    hasSwatches,
    faceMode,
    items.length,
  ]);

  useEffect(() => {
    if (!hasItems) return;
    const markGeomDirty = () => {
      svgRectDirtyRef.current = true;
      cardRectDirtyRef.current = true;
      cachedStageRectRef.current = null;
    };
    const handleResize = () => {
      markGeomDirty();
      measureCalloutStage();
    };
    window.addEventListener("scroll", markGeomDirty, { capture: true, passive: true });
    window.addEventListener("resize", handleResize, { passive: true });

    if (typeof ResizeObserver === "undefined") {
      return () => {
        window.removeEventListener("scroll", markGeomDirty, { capture: true });
        window.removeEventListener("resize", handleResize);
      };
    }
    const ro = new ResizeObserver(() => {
      measureCalloutStage();
    });
    if (stageRef.current) ro.observe(stageRef.current);
    if (wheelWrapRef.current) ro.observe(wheelWrapRef.current);
    if (floatingCardRef.current) ro.observe(floatingCardRef.current);
    return () => {
      window.removeEventListener("scroll", markGeomDirty, { capture: true });
      window.removeEventListener("resize", handleResize);
      ro.disconnect();
    };
  }, [measureCalloutStage, hasItems, hasActiveEntry]);

  const prismMonoPaths = useMemo(
    () =>
      prismMonoCells.map((cell) => {
        const relId = cell.entry.item.release_id;
        return (
          <path
            key={`pmono-${relId}`}
            d={cell.wedgePath}
            fill={cell.wheelHex}
            stroke={isSmallColorMode ? "#0f0c0a" : cell.wheelHex}
            strokeWidth={isSmallColorMode ? 1.0 : 0.55}
            strokeLinejoin="round"
          />
        );
      }),
    [prismMonoCells, isSmallColorMode],
  );

  const prismMainPaths = useMemo(
    () =>
      prismMainCells.map((cell) => {
        const relId = cell.entry.item.release_id;
        return (
          <path
            key={`pmain-${relId}`}
            d={cell.wedgePath}
            fill={cell.wheelHex}
            stroke={isSmallColorMode ? "#0f0c0a" : cell.wheelHex}
            strokeWidth={isSmallColorMode ? 1.2 : 0.55}
            strokeLinejoin="round"
          />
        );
      }),
    [prismMainCells, isSmallColorMode],
  );

  const prismBinPaths = useMemo(
    () => ({
      mono: prismMonoBins.map((bin) => (
        <path
          key={bin.key}
          d={bin.wedgePath}
          fill={bin.wheelHex}
          stroke="#15120f"
          strokeWidth={0.6}
          strokeLinejoin="round"
        />
      )),
      hue: prismHueBins.map((bin) => (
        <path
          key={bin.key}
          d={bin.wedgePath}
          fill={bin.wheelHex}
          stroke="#15120f"
          strokeWidth={0.55}
          strokeLinejoin="round"
        />
      )),
    }),
    [prismMonoBins, prismHueBins],
  );

  const coverClipPaths = useMemo(
    () =>
      coverWheelCells.map((cell) => (
        <clipPath
          key={`wclip-${cell.entry.item.release_id}`}
          id={`wclip-${cell.entry.item.release_id}`}
        >
          <circle cx={cell.cx} cy={cell.cy} r={cell.tileR} />
        </clipPath>
      )),
    [coverWheelCells],
  );

  const coverStaticTiles = useMemo(
    () =>
      coverWheelCells.map((cell) => {
        const relId = cell.entry.item.release_id;
        const coverUrl = cell.entry.item.cover_image;
        const thumbUrl = coverUrl ? resolveCoverSrc(coverUrl) : null;
        const canShowCover = Boolean(coverUrl && thumbUrl && !failedImages.has(coverUrl));
        return (
          <g key={`wcell-${relId}`}>
            <circle
              cx={cell.cx}
              cy={cell.cy}
              r={cell.tileR}
              fill={cell.entry.swatchHex}
              stroke="#15120f"
              strokeWidth={1.2}
            />
            {canShowCover && coverUrl && thumbUrl ? (
              <image
                href={thumbUrl}
                x={cell.cx - cell.tileR}
                y={cell.cy - cell.tileR}
                width={cell.tileR * 2}
                height={cell.tileR * 2}
                preserveAspectRatio="xMidYMid slice"
                clipPath={`url(#wclip-${relId})`}
                onError={() => markImageFailed(coverUrl)}
              />
            ) : (
              <text
                x={cell.cx}
                y={cell.cy}
                textAnchor="middle"
                dominantBaseline="central"
                fill="#f2ece1"
                fillOpacity={0.9}
                fontSize={Math.max(6.5, cell.tileR * 0.68)}
                fontFamily="monospace"
              >
                {cell.entry.monogram}
              </text>
            )}
          </g>
        );
      }),
    [coverWheelCells, failedImages, markImageFailed, resolveCoverSrc],
  );

  const getCachedSvgRect = useCallback(() => {
    const cached = cachedSvgRectRef.current;
    if (cached && !svgRectDirtyRef.current && cached.width > 0 && cached.height > 0) {
      return cached;
    }
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const next = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    cachedSvgRectRef.current = next;
    svgRectDirtyRef.current = false;
    return next;
  }, []);

  const getCachedCardRect = useCallback(() => {
    const cached = cachedCardRectRef.current;
    if (cached && !cardRectDirtyRef.current && cached.width > 0 && cached.height > 0) {
      return cached;
    }
    const cardEl = floatingCardRef.current;
    if (!cardEl) return null;
    const rect = cardEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      cachedCardRectRef.current = null;
      return null;
    }
    const next = {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
    cachedCardRectRef.current = next;
    cardRectDirtyRef.current = false;
    return next;
  }, []);

  const clientToSvgPoint = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const rect = getCachedSvgRect();
      if (!rect) return null;
      // Match SVG viewBox="0 0 560 560" xMidYMid meet mapping without calling getScreenCTM()
      const scale = Math.min(rect.width, rect.height) / WHEEL_SIZE;
      if (scale <= 0) return null;
      const offsetX = rect.left + (rect.width - WHEEL_SIZE * scale) * 0.5;
      const offsetY = rect.top + (rect.height - WHEEL_SIZE * scale) * 0.5;
      return {
        x: (clientX - offsetX) / scale,
        y: (clientY - offsetY) / scale,
      };
    },
    [getCachedSvgRect],
  );

  const hitTestCell = useCallback(
    (vx: number, vy: number): number | null => {
      const dx = vx - WHEEL_CENTER;
      const dy = vy - WHEEL_CENTER;
      const dist = Math.hypot(dx, dy);
      if (faceMode === "color") {
        if (dist < 68 || dist > 278) return null;
        let normAng = Math.atan2(dy, dx);
        if (normAng < -Math.PI / 2) normAng += TWO_PI;
        const relAngle = normAng + Math.PI / 2;
        const isMonoZone = hasMono && (!hasChromatic || dist <= 105);

        if (isBinnedColorMode) {
          if (isMonoZone && isMonoBinned) {
            const binIdx = Math.min(
              MONO_BIN_COUNT - 1,
              Math.max(0, Math.floor(relAngle / (TWO_PI / MONO_BIN_COUNT))),
            );
            const hitBin = prismMonoBins.find((b) => b.binIdx === binIdx);
            if (!hitBin) return null;
            if (selectedId !== null && hitBin.entries.some((e) => e.item.release_id === selectedId)) {
              return selectedId;
            }
            return hitBin.representative.item.release_id;
          }
          if (isMonoZone) {
            if (prismMonoCells.length === 0) return null;
            const stepRad = TWO_PI / prismMonoCells.length;
            const idx = Math.min(
              prismMonoCells.length - 1,
              Math.max(0, Math.floor(relAngle / stepRad)),
            );
            return prismMonoCells[idx].entry.item.release_id;
          }
          const binIdx = Math.min(
            HUE_BIN_COUNT - 1,
            Math.max(0, Math.floor(relAngle / (TWO_PI / HUE_BIN_COUNT))),
          );
          const hitBin = prismHueBins.find((b) => b.binIdx === binIdx);
          if (!hitBin) return null;
          if (selectedId !== null && hitBin.entries.some((e) => e.item.release_id === selectedId)) {
            return selectedId;
          }
          return hitBin.representative.item.release_id;
        }

        if (isSmallColorMode && !isMonoZone) {
          if (prismMainCells.length === 0) return null;
          const relDeg = (relAngle * 180) / Math.PI;
          let bestId: number | null = null;
          let bestDeg = Infinity;
          for (const cell of prismMainCells) {
            const cellDeg = (((cell.angleRad + Math.PI / 2) * 180) / Math.PI + 360) % 360;
            const diff = Math.abs(shortestSignedDeg(relDeg, cellDeg));
            if (diff < bestDeg) {
              bestDeg = diff;
              bestId = cell.entry.item.release_id;
            }
          }
          return bestId;
        }

        const ring = isMonoZone ? prismMonoCells : prismMainCells;
        if (ring.length === 0) return null;
        const stepRad = TWO_PI / ring.length;
        const idx = Math.min(ring.length - 1, Math.max(0, Math.floor(relAngle / stepRad)));
        return ring[idx].entry.item.release_id;
      }
      if (dist < WHEEL_HUB_R || dist > 272) return null;
      // Cover art circle tiles: nearest center
      let bestId: number | null = null;
      let bestDist = Infinity;
      let bestTileR = 0;
      for (const cell of coverWheelCells) {
        const d = Math.hypot(vx - cell.cx, vy - cell.cy);
        if (d < bestDist) {
          bestDist = d;
          bestId = cell.entry.item.release_id;
          bestTileR = cell.tileR;
        }
      }
      return bestDist < Math.max(42, bestTileR + 10) ? bestId : null;
    },
    [
      faceMode,
      hasMono,
      hasChromatic,
      isBinnedColorMode,
      isMonoBinned,
      isSmallColorMode,
      prismMonoBins,
      prismHueBins,
      prismMonoCells,
      prismMainCells,
      coverWheelCells,
      selectedId,
    ],
  );

  const handleWheelPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      clearPendingDwell();
      const pt = clientToSvgPoint(e.clientX, e.clientY);
      if (!pt) return;
      const hitId = hitTestCell(pt.x, pt.y);
      if (hitId === null) {
        // Check center hub tap on wheel -> opens active record
        const hubR = faceMode === "color" ? PRISM_HUB_R : WHEEL_HUB_R;
        const d = Math.hypot(pt.x - WHEEL_CENTER, pt.y - WHEEL_CENTER);
        if (d <= hubR && activeEntry) {
          onOpenRelease(getVisibleOriginCard(), activeEntry.item.release_id);
        }
        return;
      }

      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore if engine rejects pointer capture
      }
      const wasAlreadySelected = selectedId === hitId;
      pointerStateRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startTime: performance.now(),
        moved: 0,
        wasAlreadySelected,
        downReleaseId: hitId,
      };
      safeCorridorRef.current.originX = e.clientX;
      safeCorridorRef.current.originY = e.clientY;
      safeCorridorRef.current.lastX = e.clientX;
      safeCorridorRef.current.lastY = e.clientY;
      safeCorridorRef.current.timestamp = performance.now();
      setIsScrubbing(true);
      setIsBarPressed(true);
      setHoverId(e.pointerType === "mouse" ? null : hitId);
      setSelectedId(hitId);
    },
    [clearPendingDwell, clientToSvgPoint, hitTestCell, faceMode, activeEntry, getVisibleOriginCard, onOpenRelease, selectedId],
  );

  const handleWheelPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const pt = clientToSvgPoint(e.clientX, e.clientY);
      if (!pt) return;
      const ps = pointerStateRef.current;

      if (ps.active && ps.pointerId === e.pointerId) {
        const dist = Math.hypot(e.clientX - ps.startX, e.clientY - ps.startY);
        if (dist > ps.moved) ps.moved = dist;
        const hitId = hitTestCell(pt.x, pt.y);
        if (hitId !== null) {
          setHoverId(e.pointerType === "mouse" ? null : hitId);
          setSelectedId(hitId);
        }
        return;
      }

      if (e.pointerType === "mouse") {
        const hitId = hitTestCell(pt.x, pt.y);
        const hubR = faceMode === "color" ? PRISM_HUB_R : WHEEL_HUB_R;
        const distFromCenter = Math.hypot(pt.x - WHEEL_CENTER, pt.y - WHEEL_CENTER);
        const overHub = distFromCenter <= hubR && Boolean(activeEntry);
        setIsOverHub(overHub);
        setIsOverClickable(hitId !== null || overHub);

        if (hitId === null) {
          clearPendingDwell();
          setIsScrubbing(false);
          setHoverId(null);
          return;
        }

        const now = performance.now();
        const sc = safeCorridorRef.current;
        setIsScrubbing(true);
        setHoverId(null);

        if (selectedId === null || hitId === selectedId) {
          clearPendingDwell();
          if (selectedId === null) {
            setSelectedId(hitId);
          }
          sc.originX = e.clientX;
          sc.originY = e.clientY;
          sc.lastX = e.clientX;
          sc.lastY = e.clientY;
          sc.timestamp = now;
          return;
        }

        const cardRect = getCachedCardRect();
        const elapsed = now - sc.timestamp;
        let shouldHoldCorridor = false;

        if (cardRect && cardRect.width > 0 && elapsed >= 0 && elapsed < CORRIDOR_WINDOW_MS) {
          const cardCx = cardRect.left + cardRect.width * 0.5;
          const originIsLeft = sc.originX <= cardCx;
          const originOutsideCard = originIsLeft
            ? sc.originX < cardRect.left
            : sc.originX > cardRect.right;

          if (originOutsideCard) {
            const facingX = originIsLeft ? cardRect.left : cardRect.right;
            const c1x = facingX;
            const c1y = cardRect.top - CORRIDOR_EDGE_PAD_PX;
            const c2x = facingX;
            const c2y = cardRect.bottom + CORRIDOR_EDGE_PAD_PX;
            const insideTriangle = isPointInTriangle(
              e.clientX,
              e.clientY,
              sc.originX,
              sc.originY,
              c1x,
              c1y,
              c2x,
              c2y,
            );
            const prevDist = Math.abs(facingX - sc.lastX);
            const curDist = Math.abs(facingX - e.clientX);
            const movingCloser = curDist < prevDist;
            shouldHoldCorridor = insideTriangle && movingCloser;
          }
        }

        sc.lastX = e.clientX;
        sc.lastY = e.clientY;

        if (shouldHoldCorridor) {
          if (sc.pendingHitId !== hitId) {
            clearPendingDwell();
            sc.pendingHitId = hitId;
            sc.dwellTimer = setTimeout(() => {
              const targetId = sc.pendingHitId;
              sc.dwellTimer = null;
              sc.pendingHitId = null;
              if (targetId !== null) {
                sc.originX = sc.lastX;
                sc.originY = sc.lastY;
                sc.timestamp = performance.now();
                setSelectedId(targetId);
              }
            }, CORRIDOR_DWELL_MS);
          }
          return;
        }

        clearPendingDwell();
        sc.originX = e.clientX;
        sc.originY = e.clientY;
        sc.timestamp = now;
        setSelectedId(hitId);
      }
    },
    [activeEntry, clearPendingDwell, clientToSvgPoint, faceMode, getCachedCardRect, hitTestCell, selectedId],
  );

  const handleWheelPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const ps = pointerStateRef.current;
      if (!ps.active || ps.pointerId !== e.pointerId) return;
      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      } catch {
        // Ignore if engine rejects pointer capture release
      }
      const elapsed = performance.now() - ps.startTime;
      const isQuickTap = ps.moved < 8 && elapsed < 350;
      const isMouseClick = e.pointerType === "mouse";
      const shouldOpen =
        isQuickTap &&
        ps.downReleaseId !== null &&
        (isMouseClick || ps.wasAlreadySelected);
      const openId = ps.downReleaseId;

      pointerStateRef.current = {
        active: false,
        pointerId: null,
        startX: 0,
        startY: 0,
        startTime: 0,
        moved: 0,
        wasAlreadySelected: false,
        downReleaseId: null,
      };
      setIsBarPressed(false);
      setIsScrubbing(false);
      setHoverId(null);

      if (shouldOpen && openId !== null) {
        onOpenRelease(getVisibleOriginCard(), openId);
      }
    },
    [getVisibleOriginCard, onOpenRelease],
  );

  const handleWheelPointerLeave = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "mouse" && !pointerStateRef.current.active) {
        clearPendingDwell();
        setHoverId(null);
        setIsScrubbing(false);
        setIsOverClickable(false);
        setIsOverHub(false);
        setIsBarPressed(false);
      }
    },
    [clearPendingDwell],
  );

  const handleWheelPointerCancel = useCallback(() => {
    clearPendingDwell();
    pointerStateRef.current.active = false;
    pointerStateRef.current.pointerId = null;
    setIsScrubbing(false);
    setHoverId(null);
    setIsOverClickable(false);
    setIsOverHub(false);
    setIsBarPressed(false);
  }, [clearPendingDwell]);

  const nonActiveOpacity = isScrubbing ? 0.4 : 0.78;
  const activeArtists = activeEntry
    ? extractCleanArtists(activeEntry.item.artists).join(", ") || "Unknown Artist"
    : "";

  const swatchChips = activeEntry?.palette
    ? [
        {
          label: "Dominant",
          hex: activeEntry.primaryHex,
        },
        {
          label: "Secondary",
          hex: activeEntry.secondaryHex,
        },
        {
          label: "Vibrant",
          hex: activeEntry.accentHex,
        },
      ]
    : [];

  const activeCalloutTarget =
    faceMode === "color" ? (activeBinInfo?.bin ?? activeWheelCell) : activeWheelCell;
  const activeColorIsMonoRing =
    faceMode === "color" && activeCalloutTarget?.ringType === "mono" && hasChromatic;
  const activePinOuterR = activeColorIsMonoRing
    ? isScrubbing && !isBarPressed
      ? 113
      : 110
    : isScrubbing && !isBarPressed
      ? 277
      : 274;
  const calloutAngleRad = activeCalloutTarget ? activeCalloutTarget.angleRad : -Math.PI / 4;
  const calloutAnchorRadiusRatio = activeCalloutTarget
    ? faceMode === "color"
      ? activePinOuterR / WHEEL_SIZE
      : activeWheelCell
        ? (activeWheelCell.midR + activeWheelCell.tileR * 1.42) / WHEEL_SIZE
        : 274 / WHEEL_SIZE
    : 274 / WHEEL_SIZE;
  const calloutLayout = useMemo(
    () =>
      computeFloatingCalloutLayout({
        ...calloutMetrics,
        angleRad: calloutAngleRad,
        anchorRadiusRatio: calloutAnchorRadiusRatio,
      }),
    [calloutMetrics, calloutAngleRad, calloutAnchorRadiusRatio],
  );

  // Keep cached viewport cardRect synced with calloutLayout transforms without DOM reflows
  useEffect(() => {
    const stageRect = cachedStageRectRef.current;
    if (stageRect && cardVisibleOnDesktopRef.current) {
      const left = stageRect.left + Math.round(calloutLayout.cardX);
      const top = stageRect.top + Math.round(calloutLayout.cardY);
      const width = calloutMetrics.cardW;
      const height = calloutMetrics.cardH;
      cachedCardRectRef.current = {
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
      };
      cardRectDirtyRef.current = false;
    } else {
      cardRectDirtyRef.current = true;
    }
  }, [calloutLayout.cardX, calloutLayout.cardY, calloutMetrics.cardW, calloutMetrics.cardH]);
  const leaderPoints = `${calloutLayout.anchorX.toFixed(1)},${calloutLayout.anchorY.toFixed(1)} ${calloutLayout.elbowX.toFixed(1)},${calloutLayout.elbowY.toFixed(1)} ${calloutLayout.attachX.toFixed(1)},${calloutLayout.attachY.toFixed(1)}`;

  return (
    <section className="space-y-3 border-b border-ink/[0.12] pb-6 sm:space-y-4 sm:pb-8">
      {/* Compact header + toggle groups */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.1em] text-accent">
            <Palette className="h-3 w-3 shrink-0" />
            <span>Chromatic Spectrum</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
              RGB Color Wheel
            </h2>
            <p className="font-mono text-[10px] text-muted tabular-nums">
              {paletteStatus === "loading"
                ? "Loading palettes..."
                : paletteStatus === "error"
                  ? "Palette load failed"
                  : isBinnedColorMode
                    ? `${HUE_BIN_COUNT} hue bins · ${chromaticEntries.length.toLocaleString()} chromatic · ${monoCount.toLocaleString()} mono${
                        missingCount > 0 ? ` · ${missingCount.toLocaleString()} missing` : ""
                      }`
                    : `${chromaticEntries.length} chromatic · ${monoCount} mono${
                        missingCount > 0 ? ` · ${missingCount} missing` : ""
                      }`}
            </p>
            {faceMode === "cover" && isLargeCoverMode && (
              <span className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-1.5 py-0.5 font-mono text-[9.5px] text-dim tabular-nums">
                Showing {coverWheelCells.length} of {entries.length.toLocaleString()} covers
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {faceMode === "cover" && isLargeCoverMode && (
            <button
              type="button"
              onClick={() => setCoverShuffleSeed((s) => s + 1)}
              className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] bg-surface/70 px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] text-ink/90 transition hover:border-accent/50 hover:text-accent sm:px-2.5 sm:py-1.5"
            >
              <Shuffle className="h-3 w-3" />
              <span>Shuffle</span>
            </button>
          )}
          {/* Face toggle */}
          <div
            role="group"
            aria-label="Cell face style"
            className="inline-flex overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep font-mono text-[9.5px] uppercase tracking-[0.05em]"
          >
            <button
              type="button"
              aria-pressed={faceMode === "color"}
              onClick={() => setFaceMode("color")}
              className={`px-2 py-1 transition sm:px-2.5 sm:py-1.5 ${
                faceMode === "color" ? "bg-accent/15 text-accent" : "text-muted hover:text-ink"
              }`}
            >
              Filled Color
            </button>
            <button
              type="button"
              aria-pressed={faceMode === "cover"}
              onClick={() => setFaceMode("cover")}
              className={`border-l border-ink/[0.12] px-2 py-1 transition sm:px-2.5 sm:py-1.5 ${
                faceMode === "cover" ? "bg-accent/15 text-accent" : "text-muted hover:text-ink"
              }`}
            >
              Cover Art
            </button>
          </div>

          {/* Hue source toggle */}
          <div
            role="group"
            aria-label="Palette hue source"
            className="inline-flex overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep font-mono text-[9.5px] uppercase tracking-[0.05em]"
          >
            <button
              type="button"
              aria-pressed={hueSource === "accent"}
              onClick={() => setHueSource("accent")}
              className={`px-2 py-1 transition sm:px-2.5 sm:py-1.5 ${
                hueSource === "accent" ? "bg-accent/15 text-accent" : "text-muted hover:text-ink"
              }`}
            >
              Vibrant Hue
            </button>
            <button
              type="button"
              aria-pressed={hueSource === "primary"}
              onClick={() => setHueSource("primary")}
              className={`border-l border-ink/[0.12] px-2 py-1 transition sm:px-2.5 sm:py-1.5 ${
                hueSource === "primary" ? "bg-accent/15 text-accent" : "text-muted hover:text-ink"
              }`}
            >
              Dominant Hue
            </button>
          </div>
        </div>
      </div>

      {/* Centered wheel stage with floating callout (lg+) / compact Spotlight Dock (< lg) */}
      <div ref={stageRef} className="relative w-full space-y-3 lg:space-y-0">
        {/* SVG container with outer native-scroll thumb gutters around circular hit area */}
        <div className="my-1 flex justify-center py-1 lg:my-0 lg:py-5">
          {items.length === 0 ? (
            <div className="flex aspect-square w-full max-w-[330px] items-center justify-center rounded-[2px] border border-dashed border-ink/[0.14] font-serif text-sm italic text-muted sm:max-w-[400px]">
              No releases to display.
            </div>
          ) : (
            <div
              ref={wheelWrapRef}
              className="relative aspect-square w-full max-w-[330px] select-none sm:max-w-[388px] lg:w-[424px] lg:max-w-[424px] xl:w-[492px] xl:max-w-[492px]"
              style={{ touchAction: "auto" }}
            >
              <svg
                ref={svgRef}
                viewBox={`0 0 ${WHEEL_SIZE} ${WHEEL_SIZE}`}
                role="img"
                aria-label="Interactive RGB Color Wheel of collection covers"
                style={{ touchAction: "auto", pointerEvents: "none" }}
                className="block h-full w-full select-none"
              >
              <defs>
                <clipPath id="wheel-hub-clip">
                  <circle
                    cx={WHEEL_CENTER}
                    cy={WHEEL_CENTER}
                    r={(faceMode === "color" ? PRISM_HUB_R : WHEEL_HUB_R) - 3}
                  />
                </clipPath>
                {faceMode === "cover" && coverClipPaths}
              </defs>

              {/* Ambient dial plate (non-interactive so outer corners always scroll) */}
              <circle
                cx={WHEEL_CENTER}
                cy={WHEEL_CENTER}
                r={269}
                fill="#15120f"
                stroke="rgba(242,236,225,0.08)"
                strokeWidth={1}
                pointerEvents="none"
              />

              {/* Subtle ring tracks for Cover Art mode */}
              {faceMode === "cover" &&
                (isSmallCoverMode ? (
                  <circle
                    cx={WHEEL_CENTER}
                    cy={WHEEL_CENTER}
                    r={165}
                    fill="none"
                    stroke="rgba(242,236,225,0.08)"
                    strokeWidth={1}
                  />
                ) : (
                  WHEEL_RING_BANDS.map(([rIn, rOut], idx) => (
                    <circle
                      key={`track-${idx}`}
                      cx={WHEEL_CENTER}
                      cy={WHEEL_CENTER}
                      r={(rIn + rOut) / 2}
                      fill="none"
                      stroke="rgba(242,236,225,0.06)"
                      strokeWidth={1}
                    />
                  ))
                ))}

              {faceMode === "color" ? (
                <>
                  {/* Matte obsidian LP platter base for small jewel dial & binned density modes */}
                  {(isSmallColorMode || isBinnedColorMode) && (
                    <g pointerEvents="none">
                      <circle
                        cx={WHEEL_CENTER}
                        cy={WHEEL_CENTER}
                        r={PRISM_MAIN_OUT}
                        fill="#17130f"
                        stroke="rgba(242,236,225,0.12)"
                        strokeWidth={0.9}
                      />
                      {FULL_MICRO_GROOVES.map((gr) => (
                        <circle
                          key={`platter-groove-${gr}`}
                          cx={WHEEL_CENTER}
                          cy={WHEEL_CENTER}
                          r={gr}
                          fill="none"
                          stroke="rgba(255,255,255,0.045)"
                          strokeWidth={0.6}
                        />
                      ))}
                      {FULL_SHEEN_PATHS.map((d, idx) => (
                        <path
                          key={`platter-sheen-${idx}`}
                          d={d}
                          fill="rgba(255,255,255,0.032)"
                        />
                      ))}
                    </g>
                  )}

                  {/* Small Jewel Dial: perimeter degree ticks + subtle 2.5px reference hue rim */}
                  {isSmallColorMode && (
                    <g pointerEvents="none">
                      {JEWEL_TICK_ANGLES.map((deg) => {
                        const rad = -Math.PI / 2 + (deg * Math.PI) / 180;
                        const major = deg % 90 === 0;
                        const r0 = major ? 250 : 254;
                        return (
                          <line
                            key={`jtick-${deg}`}
                            x1={WHEEL_CENTER + r0 * Math.cos(rad)}
                            y1={WHEEL_CENTER + r0 * Math.sin(rad)}
                            x2={WHEEL_CENTER + PRISM_MAIN_OUT * Math.cos(rad)}
                            y2={WHEEL_CENTER + PRISM_MAIN_OUT * Math.sin(rad)}
                            stroke={major ? "rgba(242,236,225,0.28)" : "rgba(242,236,225,0.14)"}
                            strokeWidth={major ? 1.1 : 0.75}
                          />
                        );
                      })}
                      {JEWEL_RIM_SEGMENTS.map((seg) => (
                        <path
                          key={`jrim-${seg.key}`}
                          d={seg.d}
                          fill="none"
                          stroke={seg.color}
                          strokeOpacity={0.58}
                          strokeWidth={2.5}
                        />
                      ))}
                    </g>
                  )}

                  {/* Inner Monochrome Ring (skipped when 0 mono) */}
                  {hasMono && <g>{isMonoBinned ? prismBinPaths.mono : prismMonoPaths}</g>}

                  {/* Run-Out Groove Separator (only when both rings are present) */}
                  {hasMono && hasChromatic && (
                    <>
                      <circle
                        cx={WHEEL_CENTER}
                        cy={WHEEL_CENTER}
                        r={(PRISM_GROOVE_IN + PRISM_GROOVE_OUT) / 2}
                        fill="none"
                        stroke="#120e0b"
                        strokeWidth={PRISM_GROOVE_OUT - PRISM_GROOVE_IN}
                        pointerEvents="none"
                      />
                      <circle
                        cx={WHEEL_CENTER}
                        cy={WHEEL_CENTER}
                        r={(PRISM_GROOVE_IN + PRISM_GROOVE_OUT) / 2}
                        fill="none"
                        stroke="rgba(242,236,225,0.10)"
                        strokeWidth={0.75}
                        pointerEvents="none"
                      />
                    </>
                  )}

                  {/* Chromatic Main Ring (full wedges, jewel arcs, or 72 5° density bins) */}
                  {hasChromatic && (
                    <g>{isBinnedColorMode ? prismBinPaths.hue : prismMainPaths}</g>
                  )}

                  {/* Vinyl Micro-Groove & Specular Sheen Overlay (zero blur) */}
                  <g pointerEvents="none">
                    {(isSmallColorMode || isBinnedColorMode ? FULL_MICRO_GROOVES : PRISM_MICRO_GROOVES).map((gr) => (
                      <circle
                        key={`groove-${gr}`}
                        cx={WHEEL_CENTER}
                        cy={WHEEL_CENTER}
                        r={gr}
                        fill="none"
                        stroke={
                          isSmallColorMode || isBinnedColorMode
                            ? "rgba(255,255,255,0.04)"
                            : "rgba(255,255,255,0.065)"
                        }
                        strokeWidth={0.6}
                      />
                    ))}
                    {isBinnedColorMode &&
                      DENSITY_TICK_SEGMENTS.map((tick) => (
                        <line
                          key={`dtick-${tick.key}`}
                          x1={tick.x1}
                          y1={tick.y1}
                          x2={tick.x2}
                          y2={tick.y2}
                          stroke="rgba(242,236,225,0.12)"
                          strokeWidth={0.6}
                        />
                      ))}
                    <circle
                      cx={WHEEL_CENTER}
                      cy={WHEEL_CENTER}
                      r={255}
                      fill="none"
                      stroke="rgba(0,0,0,0.28)"
                      strokeWidth={1.1}
                    />
                    {!isSmallColorMode &&
                      !isBinnedColorMode &&
                      PRISM_SHEEN_PATHS.map((d, idx) => (
                        <path key={`sheen-${idx}`} d={d} fill="rgba(255,255,255,0.05)" />
                      ))}
                    <circle
                      cx={WHEEL_CENTER}
                      cy={WHEEL_CENTER}
                      r={PRISM_MAIN_OUT}
                      fill="none"
                      stroke="rgba(242,236,225,0.14)"
                      strokeWidth={0.85}
                    />
                  </g>

                  {/* Subtle dim veil (stronger only when actively scrubbing) */}
                  <circle
                    cx={WHEEL_CENTER}
                    cy={WHEEL_CENTER}
                    r={PRISM_MAIN_OUT}
                    fill="#0f0c0a"
                    fillOpacity={isScrubbing ? 0.24 : 0.06}
                    pointerEvents="none"
                    style={{ transition: "fill-opacity 140ms ease" }}
                  />
                </>
              ) : (
                <g style={{ opacity: nonActiveOpacity, transition: "opacity 140ms ease" }}>
                  {coverStaticTiles}
                </g>
              )}

              {/* Center Hub live cover medallion */}
              {(() => {
                const hubR = faceMode === "color" ? PRISM_HUB_R : WHEEL_HUB_R;
                const innerHubR = hubR - 3;
                return (
                  <g>
                    <circle
                      cx={WHEEL_CENTER}
                      cy={WHEEL_CENTER}
                      r={hubR}
                      fill="#15120f"
                      stroke={isOverHub ? "#f4c26b" : "#d6a054"}
                      strokeWidth={isOverHub ? 2.5 : 2}
                    />
                    {activeEntry && (
                      <>
                        <circle
                          cx={WHEEL_CENTER}
                          cy={WHEEL_CENTER}
                          r={innerHubR}
                          fill={activeEntry.swatchHex}
                        />
                        {activeEntry.item.cover_image &&
                        !failedImages.has(activeEntry.item.cover_image) ? (
                          <image
                            href={
                              resolveCoverSrc(activeEntry.item.cover_image) ??
                              activeEntry.item.cover_image
                            }
                            x={WHEEL_CENTER - innerHubR}
                            y={WHEEL_CENTER - innerHubR}
                            width={innerHubR * 2}
                            height={innerHubR * 2}
                            preserveAspectRatio="xMidYMid slice"
                            clipPath="url(#wheel-hub-clip)"
                            onError={() => {
                              if (activeEntry.item.cover_image) {
                                markImageFailed(activeEntry.item.cover_image);
                              }
                            }}
                          />
                        ) : (
                          <text
                            x={WHEEL_CENTER}
                            y={WHEEL_CENTER}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#f2ece1"
                            fontSize={22}
                            fontFamily="serif"
                          >
                            {activeEntry.monogram}
                          </text>
                        )}
                      </>
                    )}
                    <circle
                      cx={WHEEL_CENTER}
                      cy={WHEEL_CENTER}
                      r={innerHubR}
                      fill="none"
                      stroke="rgba(242,236,225,0.28)"
                      strokeWidth={1}
                    />
                    {faceMode === "color" && (
                      <circle
                        cx={WHEEL_CENTER}
                        cy={WHEEL_CENTER}
                        r={4.2}
                        fill="#15120f"
                        stroke="#d6a054"
                        strokeWidth={1.1}
                        pointerEvents="none"
                      />
                    )}
                  </g>
                );
              })()}

              {/* Thin brass radial pointer line to active cell / bin */}
              {(() => {
                const activeHighlight =
                  faceMode === "color"
                    ? (activeBinInfo?.bin ?? activeWheelCell)
                    : activeWheelCell;
                if (!activeHighlight) return null;
                const hubR = faceMode === "color" ? PRISM_HUB_R : WHEEL_HUB_R;
                const targetR =
                  faceMode === "color"
                    ? activeHighlight.ringType === "mono"
                      ? 68
                      : hasMono
                        ? 104
                        : 68
                    : activeHighlight.innerR;
                return (
                  <line
                    pointerEvents="none"
                    x1={WHEEL_CENTER + hubR * Math.cos(activeHighlight.angleRad)}
                    y1={WHEEL_CENTER + hubR * Math.sin(activeHighlight.angleRad)}
                    x2={WHEEL_CENTER + targetR * Math.cos(activeHighlight.angleRad)}
                    y2={WHEEL_CENTER + targetR * Math.sin(activeHighlight.angleRad)}
                    stroke="#d6a054"
                    strokeWidth={1.8}
                    strokeLinecap="round"
                  />
                );
              })()}

              {/* Active cell / bin rendered LAST on top */}
              {faceMode === "color"
                ? (() => {
                    const activeTarget = activeBinInfo?.bin ?? activeWheelCell;
                    if (!activeTarget) return null;
                    const halfSlice = (activeTarget.endAngle - activeTarget.startAngle) / 2;
                    const isMonoRing = activeTarget.ringType === "mono";
                    const isBinTarget = Boolean(activeBinInfo);
                    const pinHalf = isBinTarget
                      ? halfSlice
                      : Math.max(halfSlice, ((isMonoRing ? 5.0 : 4.2) * Math.PI) / 180);
                    const pinInnerR = isMonoRing ? 68 : hasMono ? 104 : 68;
                    const pinOuterR = activePinOuterR;
                    const pinPath = buildAnnularWedgePath(
                      WHEEL_CENTER,
                      WHEEL_CENTER,
                      pinInnerR,
                      pinOuterR,
                      activeTarget.angleRad - pinHalf,
                      activeTarget.angleRad + pinHalf,
                    );
                    const isCompactCue = isMonoRing && hasChromatic;
                    const badgeR = isCompactCue
                      ? Math.min(pinOuterR - 11, (pinInnerR + pinOuterR) / 2 + 8)
                      : pinOuterR - 15;
                    const badgeX = WHEEL_CENTER + badgeR * Math.cos(activeTarget.angleRad);
                    const badgeY = WHEEL_CENTER + badgeR * Math.sin(activeTarget.angleRad);
                    const cueDeg = (activeTarget.angleRad * 180) / Math.PI;
                    const accentStroke = isScrubbing ? "#f4c26b" : "#d6a054";
                    const cueRadius = isCompactCue ? 6.5 : 8.5;
                    const chevronScale = isCompactCue ? 0.78 : 1;
                    return (
                      <g pointerEvents="none">
                        <path
                          d={pinPath}
                          fill="none"
                          stroke="#0f0c0a"
                          strokeWidth={6.5}
                          strokeLinejoin="round"
                        />
                        <path
                          d={pinPath}
                          fill="none"
                          stroke="#f2ece1"
                          strokeWidth={3.8}
                          strokeLinejoin="round"
                        />
                        <path
                          d={pinPath}
                          fill={activeTarget.wheelHex}
                          stroke={accentStroke}
                          strokeWidth={1.8}
                          strokeLinejoin="round"
                        />
                        <g
                          data-testid="color-wheel-bar-cue"
                          transform={`translate(${badgeX.toFixed(2)} ${badgeY.toFixed(2)})`}
                        >
                          <circle
                            r={cueRadius}
                            fill="#15120f"
                            stroke={isScrubbing ? "#f4c26b" : "#f2ece1"}
                            strokeWidth={1.3}
                          />
                          <path
                            d="M -2.1 -3.2 L 2.2 0 L -2.1 3.2"
                            fill="none"
                            stroke={isScrubbing ? "#f4c26b" : "#f2ece1"}
                            strokeWidth={1.6}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            transform={`rotate(${cueDeg.toFixed(1)}) scale(${chevronScale})`}
                          />
                        </g>
                      </g>
                    );
                  })()
                : activeWheelCell && (
                    <g
                      pointerEvents="none"
                      transform={`translate(${activeWheelCell.cx.toFixed(2)} ${activeWheelCell.cy.toFixed(2)}) scale(1.42) translate(${(-activeWheelCell.cx).toFixed(2)} ${(-activeWheelCell.cy).toFixed(2)})`}
                    >
                      <circle
                        cx={activeWheelCell.cx}
                        cy={activeWheelCell.cy}
                        r={activeWheelCell.tileR}
                        fill={activeWheelCell.entry.swatchHex}
                      />
                      {activeWheelCell.entry.item.cover_image &&
                      !failedImages.has(activeWheelCell.entry.item.cover_image) ? (
                        <image
                          href={
                            resolveCoverSrc(activeWheelCell.entry.item.cover_image) ??
                            activeWheelCell.entry.item.cover_image
                          }
                          x={activeWheelCell.cx - activeWheelCell.tileR}
                          y={activeWheelCell.cy - activeWheelCell.tileR}
                          width={activeWheelCell.tileR * 2}
                          height={activeWheelCell.tileR * 2}
                          preserveAspectRatio="xMidYMid slice"
                          clipPath={`url(#wclip-${activeWheelCell.entry.item.release_id})`}
                        />
                      ) : (
                        <text
                          x={activeWheelCell.cx}
                          y={activeWheelCell.cy}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill="#f2ece1"
                          fontSize={Math.max(6.5, activeWheelCell.tileR * 0.68)}
                          fontFamily="monospace"
                        >
                          {activeWheelCell.entry.monogram}
                        </text>
                      )}
                      <circle
                        cx={activeWheelCell.cx}
                        cy={activeWheelCell.cy}
                        r={activeWheelCell.tileR + 1}
                        fill="none"
                        stroke="#f2ece1"
                        strokeWidth={2.8}
                      />
                      <circle
                        cx={activeWheelCell.cx}
                        cy={activeWheelCell.cy}
                        r={activeWheelCell.tileR + 1}
                        fill="none"
                        stroke="#d6a054"
                        strokeWidth={1.3}
                      />
                    </g>
                  )}
              </svg>
              {/* Circular HTML hit-target overlay: native touch-action:none & pointer capture */}
              <div
                ref={hitAreaRef}
                data-testid="color-wheel-hit-area"
                aria-hidden="true"
                className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 select-none rounded-full ${
                  isOverClickable ? "cursor-pointer" : "cursor-default"
                }`}
                style={{
                  width: "98.57%",
                  height: "98.57%",
                  touchAction: "none",
                  pointerEvents: "auto",
                }}
                onPointerDown={handleWheelPointerDown}
                onPointerMove={handleWheelPointerMove}
                onPointerUp={handleWheelPointerUp}
                onPointerLeave={handleWheelPointerLeave}
                onPointerCancel={handleWheelPointerCancel}
              />
            </div>
          )}
        </div>

        {/* Brass leader line SVG connecting active wedge to floating info window (lg+) */}
        {activeEntry && items.length > 0 && (
          <svg
            data-testid="color-wheel-leader"
            className="pointer-events-none absolute inset-0 z-10 hidden h-full w-full overflow-visible lg:block"
            aria-hidden="true"
          >
            <polyline
              points={leaderPoints}
              fill="none"
              stroke="#0f0c0a"
              strokeWidth={4}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <polyline
              points={leaderPoints}
              fill="none"
              stroke="#d6a054"
              strokeWidth={1.8}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <circle
              cx={calloutLayout.anchorX}
              cy={calloutLayout.anchorY}
              r={3.2}
              fill="#d6a054"
              stroke="#f2ece1"
              strokeWidth={1}
            />
            <circle
              cx={calloutLayout.attachX}
              cy={calloutLayout.attachY}
              r={2.5}
              fill="#d6a054"
            />
          </svg>
        )}

        {/* Floating Callout Info Window (desktop lg+) */}
        {activeEntry && (
          <aside
            ref={floatingCardRef}
            data-testid="color-wheel-floating-card"
            data-release-card={activeEntry.item.release_id}
            data-side={calloutLayout.side}
            onPointerEnter={clearPendingDwell}
            className="hidden lg:block absolute left-0 top-0 z-20 w-[248px] xl:w-[268px]"
            style={{
              transform: `translate3d(${Math.round(calloutLayout.cardX)}px, ${Math.round(calloutLayout.cardY)}px, 0)`,
              transition:
                isScrubbing && pointerStateRef.current.active
                  ? "none"
                  : "transform 150ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            <div className="space-y-3 rounded-[3px] border border-[#d6a054]/55 bg-[#19140f] p-3.5 shadow-[0_6px_0_rgba(0,0,0,0.35)]">
              <button
                type="button"
                onClick={() => onOpenRelease(getVisibleOriginCard(), activeEntry.item.release_id)}
                className="flex w-full items-start gap-3 text-left"
              >
                <ReleaseCoverThumb
                  src={resolveCoverSrc(activeEntry.item.cover_image)}
                  title={activeEntry.item.title}
                  className="h-14 w-14 shrink-0 overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep"
                  eager
                />
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[9px] uppercase tracking-[0.09em] text-accent">
                    {activeEntry.isMissing
                      ? "No Palette"
                      : activeEntry.isMono
                        ? "Neutral / Mono"
                        : "Chromatic Match"}
                  </div>
                  <h3 className="mt-0.5 line-clamp-2 font-serif text-[15px] leading-snug text-ink">
                    {activeEntry.item.title}
                  </h3>
                  <p className="mt-0.5 line-clamp-1 font-mono text-[10px] text-muted">
                    {activeArtists}
                  </p>
                </div>
              </button>

              {/* Hue / Saturation readout */}
              <div className="flex items-center justify-between border-y border-ink/[0.1] py-2 font-mono text-[9.5px] tabular-nums">
                <span className="uppercase tracking-[0.06em] text-dim">
                  {hueSource === "accent" ? "Vibrant" : "Dominant"} Readout
                </span>
                <span className="text-ink">
                  {activeEntry.palette && activeEntry.hsl
                    ? activeEntry.isMono
                      ? `Mono · L${Math.round(activeEntry.hsl.l * 100)}%`
                      : `H ${Math.round(activeEntry.hsl.h)}° · S ${Math.round(
                          activeEntry.hsl.s * 100,
                        )}%`
                    : "Pending extraction"}
                </span>
              </div>

              {/* 3-swatch palette hex chips */}
              {swatchChips.length > 0 && (
                <div className="grid grid-cols-3 gap-1.5">
                  {swatchChips.map((chip) => (
                    <div
                      key={chip.label}
                      className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep p-1.5"
                    >
                      <div
                        className="h-4 w-full rounded-[1px] ring-1 ring-ink/15"
                        style={{ backgroundColor: chip.hex }}
                      />
                      <div className="mt-1 font-mono text-[8px] uppercase tracking-[0.05em] text-dim">
                        {chip.label}
                      </div>
                      <div className="font-mono text-[9.5px] text-ink/90 tabular-nums">
                        {chip.hex.toUpperCase()}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Bin stepper for dense hue / tone bins */}
              {faceMode === "color" && activeBinInfo && activeBinInfo.bin.entries.length > 1 && (
                <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-1.5 py-1 font-mono text-[9.5px] tabular-nums">
                  <button
                    type="button"
                    aria-label="Previous record in bin"
                    onClick={() => stepActiveBin(-1)}
                    className="inline-flex items-center gap-0.5 rounded-[2px] border border-ink/[0.14] px-1.5 py-0.5 uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/55 hover:text-accent"
                  >
                    <ChevronLeft className="h-3 w-3" />
                    <span>Prev</span>
                  </button>
                  <span className="truncate text-dim">
                    {activeBinInfo.index + 1} of {activeBinInfo.bin.entries.length} in{" "}
                    {activeBinInfo.bin.ringType === "main" ? "hue" : "tone"}
                  </span>
                  <button
                    type="button"
                    aria-label="Next record in bin"
                    onClick={() => stepActiveBin(1)}
                    className="inline-flex items-center gap-0.5 rounded-[2px] border border-ink/[0.14] px-1.5 py-0.5 uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/55 hover:text-accent"
                  >
                    <span>Next</span>
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              )}

              <button
                type="button"
                data-testid="color-wheel-click-hint"
                onClick={() => onOpenRelease(getVisibleOriginCard(), activeEntry.item.release_id)}
                className="flex w-full items-center justify-center gap-1.5 rounded-[2px] border border-accent/35 bg-accent/[0.09] px-2.5 py-1.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-accent transition hover:border-accent/60 hover:bg-accent/15"
              >
                <MousePointerClick className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                  {faceMode === "color"
                    ? "Click highlighted bar to open"
                    : "Click highlighted cover to open"}
                </span>
              </button>
            </div>
          </aside>
        )}

        {/* Mobile / iPad compact horizontal Spotlight Dock (< lg) */}
        {activeEntry && (
          <div
            ref={mobileDockCardRef}
            data-release-card={activeEntry.item.release_id}
            className="space-y-2 rounded-[3px] border border-ink/[0.14] bg-surface/85 p-2.5 lg:hidden"
          >
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  onOpenRelease(
                    mobileDockCardRef.current ?? getVisibleOriginCard(),
                    activeEntry.item.release_id,
                  )
                }
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              >
                <ReleaseCoverThumb
                  src={resolveCoverSrc(activeEntry.item.cover_image)}
                  title={activeEntry.item.title}
                  className="h-12 w-12 shrink-0 overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep"
                  eager
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-serif text-[14px] leading-tight text-ink">
                    {activeEntry.item.title}
                  </div>
                  <div className="truncate font-mono text-[10px] text-muted">{activeArtists}</div>
                  <div className="mt-1 flex items-center gap-1.5">
                    {swatchChips.map((chip) => (
                      <span
                        key={`dock-${chip.label}`}
                        className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-ink/20"
                        style={{ backgroundColor: chip.hex }}
                        aria-hidden="true"
                      />
                    ))}
                    <span className="truncate font-mono text-[9px] text-dim tabular-nums">
                      {activeEntry.palette && activeEntry.hsl
                        ? activeEntry.isMono
                          ? `Mono L${Math.round(activeEntry.hsl.l * 100)}%`
                          : `H${Math.round(activeEntry.hsl.h)}° S${Math.round(
                              activeEntry.hsl.s * 100,
                            )}%`
                        : "No palette"}
                    </span>
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() =>
                  onOpenRelease(
                    mobileDockCardRef.current ?? getVisibleOriginCard(),
                    activeEntry.item.release_id,
                  )
                }
                className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-accent/55 bg-accent/15 px-2.5 py-2 font-mono text-[10px] uppercase tracking-[0.06em] text-accent transition hover:bg-accent/25"
              >
                <span>Open</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
            {faceMode === "color" && activeBinInfo && activeBinInfo.bin.entries.length > 1 && (
              <div className="flex items-center justify-between gap-2 border-t border-ink/[0.1] pt-2 font-mono text-[9.5px] tabular-nums">
                <button
                  type="button"
                  aria-label="Previous record in bin"
                  onClick={() => stepActiveBin(-1)}
                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-ink/[0.14] px-2 py-1 uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/55 hover:text-accent"
                >
                  <ChevronLeft className="h-3 w-3" />
                  <span>Prev</span>
                </button>
                <span className="truncate text-dim">
                  {activeBinInfo.index + 1} of {activeBinInfo.bin.entries.length} in{" "}
                  {activeBinInfo.bin.ringType === "main" ? "hue" : "tone"}
                </span>
                <button
                  type="button"
                  aria-label="Next record in bin"
                  onClick={() => stepActiveBin(1)}
                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-ink/[0.14] px-2 py-1 uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/55 hover:text-accent"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
