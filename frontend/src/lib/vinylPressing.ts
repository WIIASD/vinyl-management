import type {
  FormatInfo,
  MediaArt,
  PressingOverrideRecord,
  TrackItem,
  VinylFinishType,
  VinylPackagingType,
  VinylSideArtMode,
} from "../types";
import { isVinylFormat, mediumOfFormat, type Medium } from "./media";

export type VinylPackaging = VinylPackagingType;

export type VinylFinish = VinylFinishType;

export type VinylSize = "12in" | "10in" | "7in";
export type VinylRpm = "33" | "45" | "78";

export interface PressingFinishOption {
  value: VinylFinish;
  label: string;
  primaryLabel: string;
  secondaryLabel: string;
  tertiaryLabel: string;
  showSecondary: boolean;
  showTertiary: boolean;
  hint: string;
}

export interface PressingColorPreset {
  name: string;
  hex: string;
}

export const PRESSING_FINISH_OPTIONS: PressingFinishOption[] = [
  {
    value: "black",
    label: "Classic Black",
    primaryLabel: "Vinyl Base",
    secondaryLabel: "Sheen",
    tertiaryLabel: "Accent",
    showSecondary: false,
    showTertiary: false,
    hint: "Standard obsidian pressing with warm groove sheen",
  },
  {
    value: "solid",
    label: "Solid Color",
    primaryLabel: "Disc Color",
    secondaryLabel: "Center Sheen",
    tertiaryLabel: "Accent",
    showSecondary: true,
    showTertiary: false,
    hint: "Opaque colored vinyl with subtle radial lighting",
  },
  {
    value: "translucent",
    label: "Translucent / Clear",
    primaryLabel: "Body Tint",
    secondaryLabel: "Rim Tint",
    tertiaryLabel: "Accent",
    showSecondary: true,
    showTertiary: false,
    hint: "See-through tinted or crystal clear pressing",
  },
  {
    value: "glow",
    label: "Glow in the Dark",
    primaryLabel: "Body Tint",
    secondaryLabel: "Glow Tint",
    tertiaryLabel: "Accent",
    showSecondary: true,
    showTertiary: false,
    hint: "Phosphorescent vinyl with a luminous rim",
  },
  {
    value: "splatter",
    label: "Splatter",
    primaryLabel: "Base Color",
    secondaryLabel: "Splatter 1",
    tertiaryLabel: "Splatter 2",
    showSecondary: true,
    showTertiary: true,
    hint: "Burst smears and droplets flung across the base",
  },
  {
    value: "swirl",
    label: "Swirl / Marble",
    primaryLabel: "Base Color",
    secondaryLabel: "Swirl 1",
    tertiaryLabel: "Swirl 2",
    showSecondary: true,
    showTertiary: true,
    hint: "Tapered marbled streams flowing from label to rim",
  },
  {
    value: "striped",
    label: "Striped",
    primaryLabel: "Stripe 1",
    secondaryLabel: "Stripe 2",
    tertiaryLabel: "Stripe 3",
    showSecondary: true,
    showTertiary: true,
    hint: "Wavy pressed bi- or tri-color bands",
  },
  {
    value: "smoke",
    label: "Smoke / Haze",
    primaryLabel: "Base Tint",
    secondaryLabel: "Smoke Color",
    tertiaryLabel: "Haze Accent",
    showSecondary: true,
    showTertiary: true,
    hint: "Layered radial smoke plumes inside translucent vinyl",
  },
  {
    value: "split",
    label: "Split (Half/Half)",
    primaryLabel: "Half A",
    secondaryLabel: "Half B",
    tertiaryLabel: "Accent",
    showSecondary: true,
    showTertiary: false,
    hint: "Two distinct colors joined down the center",
  },
  {
    value: "metallic",
    label: "Metallic",
    primaryLabel: "Metal Tone",
    secondaryLabel: "Highlight",
    tertiaryLabel: "Accent",
    showSecondary: true,
    showTertiary: false,
    hint: "Brushed metallic sheen (gold, silver, copper)",
  },
  {
    value: "galaxy",
    label: "Galaxy",
    primaryLabel: "Deep Base",
    secondaryLabel: "Cloud 1",
    tertiaryLabel: "Cloud 2",
    showSecondary: true,
    showTertiary: true,
    hint: "Layered nebula clouds with starlight specks",
  },
  {
    value: "liquid",
    label: "Liquid / Oil Fill",
    primaryLabel: "Shell Tint",
    secondaryLabel: "Liquid Fill",
    tertiaryLabel: "Meniscus Sheen",
    showSecondary: true,
    showTertiary: true,
    hint: "Separated oil/liquid pockets sealed between clear plates",
  },
  {
    value: "picture",
    label: "Picture Disc",
    primaryLabel: "Rim Tint",
    secondaryLabel: "Backing",
    tertiaryLabel: "Accent",
    showSecondary: false,
    showTertiary: false,
    hint: "Full-bleed artwork laminated under clear pressed grooves",
  },
];

export const PRESSING_COLOR_PRESETS: PressingColorPreset[] = [
  { name: "Obsidian Black", hex: "#151619" },
  { name: "Clear Crystal", hex: "#c4c9cf" },
  { name: "Bone Cream", hex: "#dcd4c4" },
  { name: "Smoke Grey", hex: "#5a6069" },
  { name: "Silver Chrome", hex: "#9aa2ad" },
  { name: "Crimson Red", hex: "#8f242c" },
  { name: "Scarlet Red", hex: "#a82d31" },
  { name: "Rose Pink", hex: "#c96288" },
  { name: "Magenta", hex: "#a83878" },
  { name: "Tangerine", hex: "#cf6c2b" },
  { name: "Amber Honey", hex: "#c97a2c" },
  { name: "Metallic Gold", hex: "#b38d38" },
  { name: "Lemon Yellow", hex: "#c9a835" },
  { name: "Acid Lime", hex: "#88a832" },
  { name: "Forest Green", hex: "#2d6e45" },
  { name: "Emerald", hex: "#246e4c" },
  { name: "Teal Cyan", hex: "#2a7c8c" },
  { name: "Sky Blue", hex: "#4ea4d6" },
  { name: "Cobalt Blue", hex: "#244a8c" },
  { name: "Royal Purple", hex: "#5c3480" },
  { name: "Lavender", hex: "#8b72b5" },
  { name: "Copper Bronze", hex: "#9e6b4a" },
];

const FINISH_DEFAULT_LABELS: Record<VinylFinish, string> = {
  black: "Classic Black",
  solid: "Colored Vinyl",
  translucent: "Translucent Vinyl",
  glow: "Glow in the Dark",
  splatter: "Splatter Vinyl",
  swirl: "Swirl Vinyl",
  striped: "Striped Vinyl",
  smoke: "Smoke Vinyl",
  split: "Split Vinyl",
  metallic: "Metallic Vinyl",
  galaxy: "Galaxy Vinyl",
  liquid: "Liquid Filled",
  picture: "Picture Disc",
};

export interface VinylDiscSpec {
  label: string;
  finish: VinylFinish;
  base: string;
  secondary: string;
  tertiary?: string;
  labelColor: string;
  frontImage?: string;
  backImage?: string;
  /** True when the owner marked this LP as single-sided (grooveless / unplayable back). */
  singleSided?: boolean;
  /** Explicit display mode for the front face ("label", "full", or "blank"). */
  frontArtMode?: VinylSideArtMode;
  /** Explicit display mode for the back face ("label", "full", or "blank"). */
  backArtMode?: VinylSideArtMode;
  /** CDs, DVDs and Blu-rays: drawn as a grooveless optical disc instead of vinyl. */
  optical?: boolean;
  /** A CD, DVD or Blu-ray packed with the vinyl ("CD", "DVD"), named by medium instead of "LP n". */
  medium?: string;
  /** Physical disc diameter for vinyl records (omitted for optical discs and legacy overrides). */
  size?: VinylSize;
  /** Pressed playback speed for vinyl center label stamps. */
  rpm?: VinylRpm;
}

export interface VinylPressingSpec {
  packaging: VinylPackaging;
  size: VinylSize;
  shortPkg: string;
  label: string;
  discCount: number;
  isBoxSet: boolean;
  discs: VinylDiscSpec[];
  /** False for releases with no vinyl (CD, cassette, …), which have no A/B sides. */
  isVinyl: boolean;
  /** False for cassettes, digital files and other media with no disc to pull out of the sleeve. */
  hasDisc: boolean;
  /** What one disc/item is called: "LP", "CD", "Cassette", … */
  unit: string;
  /** Photos of the tape shells, side by side per tape, for cassettes. */
  shellImages?: string[];
}

export interface PackagingPhysics {
  label: string;
  baseW: number;
  baseH: number;
  maxSwing: number;
  openMs: number;
  openEase: string;
  closeMs: number;
  closeEase: string;
  sagY: number;
  discDelay: number;
  discDur: number;
  discStagger: number;
  bgMs: number;
  closeBgTail: number;
  nudge: number;
  frontX: number;
  frontScale: number;
}

export interface DiscLayoutSpec {
  offsets: number[];
  angles: number[];
  tuckBase: number;
  tuckStep: number;
  apex: Array<[number, number]>;
}

export interface DiscSideGroup {
  side: string;
  tracks: TrackItem[];
}

export type DiscFace = "front" | "back";

export const PKG_PHYSICS: Record<VinylPackaging, PackagingPhysics> = {
  "1lp": {
    label: "Single LP",
    baseW: 416,
    baseH: 272,
    maxSwing: 430,
    openMs: 350,
    openEase: "cubic-bezier(0.24, 0.86, 0.24, 1)",
    closeMs: 270,
    closeEase: "cubic-bezier(0.28, 0.82, 0.24, 1)",
    sagY: 0,
    discDelay: 350,
    discDur: 420,
    discStagger: 0,
    bgMs: 620,
    closeBgTail: 120,
    nudge: 22,
    frontX: 94,
    frontScale: 1.06,
  },
  "2lp": {
    label: "2LP Gatefold",
    baseW: 432,
    baseH: 258,
    maxSwing: 454,
    openMs: 420,
    openEase: "cubic-bezier(0.30, 0.74, 0.12, 1)",
    closeMs: 330,
    closeEase: "cubic-bezier(0.32, 0.72, 0, 1)",
    sagY: 2,
    discDelay: 420,
    discDur: 470,
    discStagger: 48,
    bgMs: 700,
    closeBgTail: 140,
    nudge: 22,
    frontX: 102,
    frontScale: 1.08,
  },
  "3lp": {
    label: "3LP Trifold",
    baseW: 452,
    baseH: 246,
    maxSwing: 480,
    openMs: 500,
    openEase: "cubic-bezier(0.36, 0.64, 0.10, 1)",
    closeMs: 395,
    closeEase: "cubic-bezier(0.34, 0.66, 0.08, 1)",
    sagY: 4,
    discDelay: 500,
    discDur: 510,
    discStagger: 54,
    bgMs: 780,
    closeBgTail: 155,
    nudge: 22,
    frontX: 108,
    frontScale: 1.09,
  },
  boxset: {
    label: "Deluxe Box Set",
    baseW: 492,
    baseH: 236,
    maxSwing: 522,
    openMs: 610,
    openEase: "cubic-bezier(0.42, 0.56, 0.12, 1)",
    closeMs: 475,
    closeEase: "cubic-bezier(0.38, 0.60, 0.08, 1)",
    sagY: 7,
    discDelay: 610,
    discDur: 550,
    discStagger: 56,
    bgMs: 880,
    closeBgTail: 180,
    nudge: 22,
    frontX: 124,
    frontScale: 1.12,
  },
};

export const MAX_STAGE_DISCS = 8;
export const MAX_PRESSING_DISCS = 64;

export function computeDiscLayout(packaging: VinylPackaging, discCount: number): DiscLayoutSpec {
  const n = Math.max(1, Math.min(MAX_STAGE_DISCS, discCount));
  if (n === 1) {
    return { offsets: [144], angles: [0], tuckBase: 8, tuckStep: 0, apex: [[238, -24]] };
  }
  if (n === 2) {
    return {
      offsets: [106, 174],
      angles: [-12, 8],
      tuckBase: 8,
      tuckStep: 24,
      apex: [
        [224, -24],
        [238, -80],
      ],
    };
  }
  if (n === 3) {
    return {
      offsets: [92, 150, 208],
      angles: [-18, 0, 14],
      tuckBase: 8,
      tuckStep: 26,
      apex: [
        [212, -24],
        [226, -78],
        [242, -100],
      ],
    };
  }
  if (n === 6 && packaging === "boxset") {
    return {
      offsets: [66, 102, 138, 174, 210, 246],
      angles: [-24, -14, -5, 4, 13, 22],
      tuckBase: -6,
      tuckStep: 14,
      apex: [
        [198, -22],
        [210, -60],
        [224, -68],
        [236, -72],
        [248, -72],
        [258, -72],
      ],
    };
  }
  // Smooth zero-overlap fan/tuck/apex layout for 4, 5, 7, 8 LP sets
  const startX = 68;
  const endX = 248;
  const stepX = n > 1 ? (endX - startX) / (n - 1) : 0;
  const tuckBase = -6;
  const tuckStep = n > 1 ? Math.min(18, Math.floor(76 / (n - 1))) : 0;
  const offsets: number[] = [];
  const angles: number[] = [];
  const apex: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    offsets.push(Math.round(startX + i * stepX));
    angles.push(Math.round(-24 + (i / (n - 1)) * 46));
    const ax = Math.round(198 + Math.min(72, i * 11));
    const ay = i === 0 ? -22 : -Math.min(82, 54 + i * 6);
    apex.push([ax, ay]);
  }
  return { offsets, angles, tuckBase, tuckStep, apex };
}

const COLOR_MAP: Array<[RegExp, string, string]> = [
  [/\b(?:rose\s*quartz|magenta)\b/i, "#a83878", "#e589be"],
  [/\b(?:crimson|ruby|blood|oxblood|burgundy|wine)\b/i, "#8f242c", "#d65a62"],
  [/\b(?:red|scarlet|cherry|apple)\b/i, "#a82d31", "#dc625e"],
  [/\b(?:coral|salmon)\b/i, "#d67d65", "#f5b8a4"],
  [/\b(?:pink|blush|rose)\b/i, "#c96288", "#f0aac2"],
  [/\b(?:infected\s+orange|orange|tangerine|peach|apricot)\b/i, "#cf6c2b", "#f2a75c"],
  [/\b(?:amber|honey|ochre)\b/i, "#c97a2c", "#f0b458"],
  [/\b(?:gold|golden)\b/i, "#b38d38", "#e6c970"],
  [/\b(?:lime)\b/i, "#88a832", "#c8e06c"],
  [/\b(?:yellow|lemon|sunlight|sand)\b/i, "#c9a835", "#f0d978"],
  [/\b(?:emerald|jade)\b/i, "#246e4c", "#64b88e"],
  [/\b(?:sage|moss|olive)\b/i, "#587d63", "#a2bfa7"],
  [/\b(?:green|forest|pine|mint)\b/i, "#2d6e45", "#6cb582"],
  [/\b(?:turquoise|aqua|teal|cyan|marine|sea)\b/i, "#2a7c8c", "#74c2cf"],
  [/\b(?:sky\s*blue|light\s*blue|baby\s*blue|ice\s*blue|cerulean)\b/i, "#4ea4d6", "#a6dcfa"],
  [/\b(?:cobalt|royal\s*blue|deep\s*blue|navy|indigo)\b/i, "#244a8c", "#628fd4"],
  [/\b(?:blue)\b/i, "#2d5f94", "#72a8db"],
  [/\b(?:lavender|lilac)\b/i, "#8b72b5", "#c8b3e6"],
  [/\b(?:purple|violet|plum|velvet)\b/i, "#5c3480", "#a675cc"],
  [/\b(?:copper|bronze)\b/i, "#9e6b4a", "#e3b694"],
  [/\b(?:brown|umber|chocolate|walnut)\b/i, "#5c3f28", "#a87e5a"],
  [/\b(?:silver|chrome|grey|gray|ash|slate|smoke)\b/i, "#727882", "#c3c9d1"],
  [/\b(?:cream|ivory|bone|chalk)\b/i, "#dcd4c4", "#f7f3eb"],
  [/\b(?:white)\b/i, "#e0dbd0", "#f7f4ee"],
  [/\b(?:clear|crystal)\b/i, "#c4c9cf", "#f0f2f5"],
  [/\b(?:black)\b/i, "#17181c", "#343740"],
];

const LABEL_COLORS = [
  "#d4b47c",
  "#c98e7c",
  "#8eaec9",
  "#9cb89c",
  "#c9a4c4",
  "#cfad76",
  "#9eb8ae",
  "#d6c496",
];

const CLASSIC_BLACK_DISC: VinylDiscSpec = {
  label: "Classic Black",
  finish: "black",
  base: "#151619",
  secondary: "#2a2d33",
  labelColor: "#c89648",
};

export const DEFAULT_GLOW_COLORS = { base: "#82dc76", secondary: "#98ff70" };
export const GLOW_RE = /\b(?:glows?[\s-]+in[\s-]+the[\s-]+dark|gitd)\b/i;

export function pressingFinishText(format: FormatInfo, text = String(format?.text ?? "")): string {
  const glow = format?.descriptions?.find((d) => GLOW_RE.test(d));
  return (glow && !GLOW_RE.test(text) ? `${text} ${glow}` : text).trim();
}

const NON_COLOR_NOISE_RE =
  /\b(180\s*g|180\s*gram|140\s*g|150\s*g|200\s*g|gatefold|trifold|first\s+pressing|unofficial\s+release|lenticular\s+cover|parallel\s+grooves|special\s+cut|45\s*rpm|33\s*[⅓1/3]*\s*rpm|5th\s+anniversary|gift\s+box\s+edition|colored\s+vinyl|coloured\s+vinyl|transparant\s+colored|opaque\s+vinyl|edition)\b/gi;

function extractMatchedColors(text: string): Array<{ base: string; secondary: string }> {
  const hits: Array<{ idx: number; base: string; secondary: string }> = [];
  const lower = text.toLowerCase();
  for (const [re, base, secondary] of COLOR_MAP) {
    const m = lower.match(re);
    if (m && m.index !== undefined) {
      hits.push({ idx: m.index, base, secondary });
    }
  }
  hits.sort((a, b) => a.idx - b.idx);
  const deduped: Array<{ base: string; secondary: string }> = [];
  for (const h of hits) {
    if (!deduped.some((d) => d.base === h.base)) {
      deduped.push({ base: h.base, secondary: h.secondary });
    }
  }
  return deduped;
}

function cleanColorLabel(raw: string): string {
  const cleaned = raw
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(NON_COLOR_NOISE_RE, " ")
    .replace(/\bvinyl\b/gi, " ")
    .replace(/^[\s,/+&-]+|[\s,/+&-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((w) => (w.length <= 2 ? w : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

function detectFinish(text: string, colorCount: number): VinylFinish {
  const l = text.toLowerCase();
  if (/\b(liquid[\s-]*fill(?:ed)?|liquid|oil\s+effect|water[\s-]*fill(?:ed)?|sand[\s-]*fill(?:ed)?)\b/.test(l)) {
    return "liquid";
  }
  if (/\bpicture\s*disc\b/.test(l)) return "picture";
  if (GLOW_RE.test(l)) return "glow";
  if (/\bgalaxy\b/.test(l)) return "galaxy";
  if (/\bsplatter\b/.test(l)) return "splatter";
  if (/\b(smok(?:e|y)|haze|fog)\b/.test(l)) return "smoke";
  if (/\bstriped\b/.test(l)) return "striped";
  if (/\b(swirl|marbled?)\b/.test(l)) return "swirl";
  if (/\bsplit\b/.test(l)) return "split";
  if (/\b(metallic|gold\s+metallic|silver\s+nugget|brushed|copper)\b/.test(l)) return "metallic";
  if (/\b(translucent|transparent|transparant|clear)\b/.test(l)) return "translucent";
  if (colorCount === 0 || (/\bblack\b/.test(l) && colorCount === 1)) return "black";
  return "solid";
}

function buildDiscFromText(
  rawText: string,
  index: number,
  options?: { isPictureDisc?: boolean },
): VinylDiscSpec {
  const labelColor = LABEL_COLORS[index % LABEL_COLORS.length];
  if (!rawText && !options?.isPictureDisc) return { ...CLASSIC_BLACK_DISC, labelColor };

  const label = cleanColorLabel(rawText);
  const colors = extractMatchedColors(rawText);
  const finish = options?.isPictureDisc ? "picture" : detectFinish(rawText, colors.length);

  if (finish === "glow") {
    const tint = colors.find((color) => color.base !== "#c4c9cf") ?? DEFAULT_GLOW_COLORS;
    return { label: label || FINISH_DEFAULT_LABELS.glow, finish, ...tint, labelColor };
  }

  if (finish === "picture") {
    const cleanPicText = rawText.replace(/\bpicture\s*disc\b/gi, " ");
    const picLabel = cleanColorLabel(cleanPicText);
    const picColors = extractMatchedColors(cleanPicText);
    return {
      label: picLabel
        ? /picture\s*disc/i.test(picLabel)
          ? picLabel
          : `${picLabel} · Picture Disc`
        : "Picture Disc",
      finish: "picture",
      base: picColors[0]?.base ?? "#d8d4cc",
      secondary: picColors[1]?.base ?? "#23252b",
      labelColor,
    };
  }

  if (finish === "liquid") {
    const liquidColors = extractMatchedColors(
      rawText.replace(/\b(transparent|translucent|transparant)\b/gi, " "),
    );
    const hasOil = /\boil\s+effect\b/i.test(rawText);
    const liquidLabel = label
      ? hasOil && !/oil\s+effect/i.test(label)
        ? `${label} (Oil Effect)`
        : label
      : hasOil
        ? "Liquid Fill (Oil Effect)"
        : "Liquid Filled";

    if (liquidColors.length >= 2) {
      const isBlackOil = liquidColors[1].base === "#17181c";
      return {
        label: liquidLabel,
        finish: "liquid",
        base: liquidColors[0].base,
        secondary: isBlackOil ? "#121418" : liquidColors[1].base,
        tertiary: isBlackOil ? "#3e4552" : liquidColors[1].secondary,
        labelColor,
      };
    }
    if (liquidColors.length === 1) {
      const isBlackOil = liquidColors[0].base === "#17181c";
      return {
        label: liquidLabel,
        finish: "liquid",
        base: "#c4c9cf",
        secondary: isBlackOil ? "#121418" : liquidColors[0].base,
        tertiary: isBlackOil ? "#3e4552" : liquidColors[0].secondary,
        labelColor,
      };
    }
    return {
      label: liquidLabel,
      finish: "liquid",
      base: "#c4c9cf",
      secondary: "#2d5f94",
      tertiary: "#72a8db",
      labelColor,
    };
  }

  if (finish === "smoke") {
    const smokeColors = extractMatchedColors(
      rawText.replace(/\b(heavy|light|smok(?:e|y)|haze|fog)\b/gi, " "),
    );
    if (smokeColors.length >= 2) {
      const isBlackSmoke = smokeColors[1].base === "#17181c";
      return {
        label: label || "Smoke Vinyl",
        finish: "smoke",
        base: smokeColors[0].base,
        secondary: isBlackSmoke ? "#0f1115" : smokeColors[1].base,
        tertiary: isBlackSmoke ? "#2c313a" : smokeColors[1].secondary,
        labelColor,
      };
    }
    if (smokeColors.length === 1) {
      if (smokeColors[0].base === "#c4c9cf") {
        return {
          label: label || "Clear Smoke",
          finish: "smoke",
          base: "#c4c9cf",
          secondary: "#2c313a",
          tertiary: "#636b78",
          labelColor,
        };
      }
      return {
        label: label || "Smoke Vinyl",
        finish: "smoke",
        base: smokeColors[0].base,
        secondary: "#16181e",
        tertiary: smokeColors[0].secondary,
        labelColor,
      };
    }
    return {
      label: label || "Smoke Vinyl",
      finish: "smoke",
      base: "#b8bec6",
      secondary: "#252930",
      tertiary: "#5b626e",
      labelColor,
    };
  }

  if (finish === "translucent") {
    const tintedColors = extractMatchedColors(
      rawText.replace(/\b(clear|transparent|transparant|translucent|crystal)\b/gi, " "),
    );
    if (tintedColors.length >= 1) {
      const t0 = tintedColors[0];
      const t1 = tintedColors[1];
      const t2 = tintedColors[2];
      return {
        label: label || "Translucent Vinyl",
        finish: "translucent",
        base: t0.base,
        secondary: t1 ? t1.base : t0.secondary,
        tertiary: t2 ? t2.base : t1 ? t1.secondary : undefined,
        labelColor,
      };
    }
    return {
      label: label || (/\bcolou?red\b/i.test(rawText) ? "Translucent Colored" : "Clear Vinyl"),
      finish: "translucent",
      base: "#c4c9cf",
      secondary: "#f0f2f5",
      labelColor,
    };
  }

  if (finish === "black" && !label && /\bcolou?red\b/i.test(rawText)) {
    return {
      label: "Colored Vinyl",
      finish: "solid",
      base: "#4f5565",
      secondary: "#8c93a6",
      labelColor,
    };
  }

  if (finish === "black" && !label) {
    return { ...CLASSIC_BLACK_DISC, labelColor };
  }
  if (finish === "black" && /\bblack\b/i.test(rawText) && colors.length <= 1) {
    return { ...CLASSIC_BLACK_DISC, label: label || "Classic Black", labelColor };
  }

  const c0 = colors[0] ?? { base: "#1d1e24", secondary: "#40434e" };
  const c1 = colors[1];
  const c2 = colors[2];

  return {
    label: label || (finish === "black" ? "Classic Black" : "Colored Vinyl"),
    finish,
    base: c0.base,
    secondary: c1 ? c1.base : c0.secondary,
    tertiary: c2 ? c2.base : c1 ? c1.secondary : undefined,
    labelColor,
  };
}

function splitMultiDiscColorString(rawText: string, qty: number): string[] | null {
  if (qty <= 1) return null;
  const trimmed = rawText.replace(/\([^)]*\)/g, (part) => GLOW_RE.test(part) ? part : "").trim();
  // Avoid splitting single-disc multi-color descriptions like "Red w/ Yellow Splatter" or "Red/Black/White Striped"
  if (/\b(with|w\/)\b/i.test(trimmed)) return null;
  const parts = trimmed
    .split(/\s*(?:\/|&|\band\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (
    parts.length < 2 ||
    !parts.every((p) => GLOW_RE.test(p) || extractMatchedColors(p).length > 0)
  ) {
    return null;
  }
  const finishRe = /\b(splatter|swirl|striped|marbled?|galaxy|split|smoke|liquid)\b/i;
  if (finishRe.test(trimmed)) {
    // Allow splitting when every segment declares its own finish (e.g. "Yellow Marble / Blue Marble")
    if (!parts.every((p) => finishRe.test(p))) return null;
  }
  const leadingOpacity = trimmed.match(/^(translucent|transparent|transparant|clear)\s+/i)?.[1] ?? null;
  const opacityRe = /\b(translucent|transparent|transparant|clear|opaque)\b/i;
  const normalizedParts = leadingOpacity
    ? parts.map((p) => (opacityRe.test(p) ? p : `${leadingOpacity} ${p}`))
    : parts;
  return Array.from({ length: qty }, (_, idx) => normalizedParts[idx % normalizedParts.length]);
}

function hasBoxSetHint(formats: FormatInfo[]): boolean {
  return formats.some(
    (f) =>
      /box\s*set/i.test(f.name || "") ||
      f.descriptions.some((d) => /box\s*set/i.test(d)) ||
      /box/i.test(f.text || ""),
  );
}

const OPTICAL_DISC_COLORS = {
  finish: "metallic" as VinylFinish,
  base: "#b9bfc7",
  secondary: "#eef1f4",
  labelColor: "#d9dde2",
};

/** The release's medium when it has no vinyl at all (e.g. a CD-only release). */
function detectOtherMedia(formats: FormatInfo[]): Medium | null {
  if (formats.some(isVinylFormat)) return null;
  for (const f of formats) {
    const media = mediumOfFormat(f.name);
    if (media) return media;
  }
  return null;
}

function inferPackaging(discCount: number, isBoxSetHint: boolean): VinylPackaging {
  if (isBoxSetHint || discCount >= 4) return "boxset";
  if (discCount === 3) return "3lp";
  if (discCount === 2) return "2lp";
  return "1lp";
}

export function inferFormatEntryVinylSize(entry: FormatInfo): VinylSize {
  const tokens = [entry.name, ...(entry.descriptions ?? []), entry.text]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(" ");
  const is12 = /\b12(?:"|\s*-?\s*inch|\s*in\b)|\bLP\b/i.test(tokens);
  const is10 = /\b10(?:"|\s*-?\s*inch|\s*in\b)/i.test(tokens);
  const is7 = /\b7(?:"|\s*-?\s*inch|\s*in\b)/i.test(tokens);
  if (is12) return "12in";
  if (is10) return "10in";
  if (is7) return "7in";
  return "12in";
}

export function inferFormatEntryRpm(entry: FormatInfo, size: VinylSize): VinylRpm {
  const tokens = [entry.name, ...(entry.descriptions ?? []), entry.text]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(" ");
  if (/\b45\s*rpm\b/i.test(tokens)) return "45";
  if (/\b78\s*rpm\b/i.test(tokens)) return "78";
  if (/\b33(?:\s*[⅓]|(?:\s*1\/3))?\s*rpm\b/i.test(tokens)) return "33";
  return size === "7in" ? "45" : "33";
}

export function inferVinylSize(formats: FormatInfo[]): VinylSize {
  const vinylEntries = formats.filter(isVinylFormat);
  if (vinylEntries.length === 0) return "12in";

  let has12 = false;
  let has10 = false;
  let has7 = false;

  for (const entry of vinylEntries) {
    const entrySize = inferFormatEntryVinylSize(entry);
    if (entrySize === "12in") has12 = true;
    else if (entrySize === "10in") has10 = true;
    else has7 = true;
  }

  if (has12) return "12in";
  if (has10) return "10in";
  if (has7) return "7in";
  return "12in";
}

/** True when a set combines vinyl discs of two or more physical sizes (missing size counts as 12in). */
export function hasMixedVinylSizes(discs: VinylDiscSpec[]): boolean {
  const sizes = new Set<VinylSize>();
  for (const d of discs) {
    if (d.medium) continue;
    sizes.add(d.size ?? "12in");
    if (sizes.size >= 2) return true;
  }
  return false;
}

/** Relative CSS sizing token when a smaller vinyl disc shares a larger sleeve (never for optical discs). */
export function relativeDiscSize(
  disc: VinylDiscSpec,
  sleeveSize: VinylSize,
): "10in" | "7in" | undefined {
  if (disc.medium) return undefined;
  if (disc.size === "10in" && sleeveSize === "12in") return "10in";
  if (disc.size === "7in" && (sleeveSize === "12in" || sleeveSize === "10in")) return "7in";
  return undefined;
}

export type ShelfSize = VinylSize | "cd" | "cassette";
export type CdCase = "jewel" | "digipak";

const CD_CASE_MEDIA = new Set(["CD", "SACD"]);
const DIGIPAK_RE = /digi-?pac?k|card(?:board)?\s*sleeve/i;

/** How big a release stands on the shelf: its vinyl sleeve, a CD case, or a cassette case. */
export function inferShelfSize(formats: FormatInfo[]): ShelfSize {
  const media = detectOtherMedia(formats);
  if (media && CD_CASE_MEDIA.has(media.type)) return "cd";
  if (media?.type === "Cassette") return "cassette";
  return inferVinylSize(formats);
}

export type ShelfScale = "cd-only" | "cassette-only";

/** CDs or cassettes stand enlarged only when every release on the shelf shares that small case. */
export function inferShelfScale(items: ReadonlyArray<{ formats: FormatInfo[] }>): ShelfScale | null {
  const sizes = items.map((item) => inferShelfSize(item.formats));
  if (sizes.length > 0 && sizes.every((s) => s === "cd")) return "cd-only";
  if (sizes.length > 0 && sizes.every((s) => s === "cassette")) return "cassette-only";
  return null;
}

/** A CD comes in a jewel case unless Discogs notes a card digipak or sleeve. */
export function inferCdCase(formats: FormatInfo[]): CdCase {
  const isCard = formats.some((f) => DIGIPAK_RE.test([f.text, ...(f.descriptions ?? [])].join(" ")));
  return isCard ? "digipak" : "jewel";
}

function buildPressingSpec(
  packaging: VinylPackaging,
  discs: VinylDiscSpec[],
  size: VinylSize = "12in",
  media: Medium | null = null,
): VinylPressingSpec {
  const discCount = discs.length;
  const isBoxSet = packaging === "boxset";
  if (media) {
    const { unit } = media;
    const shortPkg = isBoxSet
      ? `${discCount}×${unit} BOX`
      : discCount === 1
        ? media.type
        : `${discCount}×${unit}`;
    const label = isBoxSet
      ? `${discCount}×${unit} Box Set`
      : discCount === 1
        ? media.name
        : `${discCount}×${unit} Set`;
    return {
      packaging,
      size,
      shortPkg,
      label,
      discCount,
      isBoxSet,
      discs,
      isVinyl: false,
      hasDisc: media.optical,
      unit,
    };
  }
  let shortPkg: string;
  let label: string;
  if (hasMixedVinylSizes(discs)) {
    const counts: Record<VinylSize, number> = { "12in": 0, "10in": 0, "7in": 0 };
    for (const d of discs) {
      if (d.medium) continue;
      counts[d.size ?? "12in"] += 1;
    }
    const parts: string[] = [];
    if (counts["12in"] > 0) parts.push(`${counts["12in"]}LP`);
    if (counts["10in"] > 0) parts.push(counts["10in"] === 1 ? '10"' : `${counts["10in"]}×10"`);
    if (counts["7in"] > 0) parts.push(counts["7in"] === 1 ? '7"' : `${counts["7in"]}×7"`);
    const joined = parts.join(" + ");
    shortPkg = isBoxSet ? `${joined} BOX` : joined;
    label = isBoxSet ? `${joined} Box Set` : joined;
  } else if (size === "7in") {
    shortPkg =
      packaging === "boxset"
        ? `${discCount}×7" BOX`
        : discCount === 1
          ? '7"'
          : `${discCount}×7"`;
    label =
      packaging === "boxset"
        ? `${discCount}×7" Box Set`
        : discCount === 1
          ? '7" Single'
          : `${discCount}×7" Set`;
  } else if (size === "10in") {
    shortPkg =
      packaging === "boxset"
        ? `${discCount}×10" BOX`
        : discCount === 1
          ? '10"'
          : `${discCount}×10"`;
    label =
      packaging === "boxset"
        ? `${discCount}×10" Box Set`
        : discCount === 1
          ? '10" Record'
          : `${discCount}×10" Set`;
  } else {
    shortPkg = packaging === "boxset" ? `${discCount}LP BOX` : `${discCount}LP`;
    label =
      packaging === "boxset"
        ? `${discCount}LP Box Set`
        : packaging === "3lp"
          ? "3LP Trifold"
          : packaging === "2lp"
            ? "2LP Gatefold"
            : "Single LP";
  }
  return {
    packaging,
    size,
    shortPkg,
    label,
    discCount,
    isBoxSet,
    discs,
    isVinyl: true,
    hasDisc: true,
    unit: "LP",
  };
}

/** "1 Vinyl", "2 Vinyls", "1 CD", "3 Cassettes", "1 Vinyl + 1 CD + 1 DVD". */
export function formatDiscCount(spec: VinylPressingSpec): string {
  const n = spec.discCount;
  if (!spec.isVinyl) return `${n} ${spec.unit}${n === 1 ? "" : "s"}`;
  const parts = [`${n} ${n === 1 ? "Vinyl" : "Vinyls"}`];
  const packed = new Map<string, number>();
  for (const d of spec.discs) {
    if (d.medium) packed.set(d.medium, (packed.get(d.medium) ?? 0) + 1);
  }
  for (const [medium, count] of packed) parts.push(`${count} ${medium}${count === 1 ? "" : "s"}`);
  return parts.join(" + ");
}

function nameAmong(discs: VinylDiscSpec[], idx: number, unit: string): string {
  const medium = discs[idx]?.medium;
  if (medium) {
    const same = discs.flatMap((d, i) => (d.medium === medium ? [i] : []));
    return same.length > 1 ? `${medium} ${same.indexOf(idx) + 1}` : medium;
  }
  if (hasMixedVinylSizes(discs)) {
    const discSize = discs[idx]?.size ?? "12in";
    const sizeLabel = discSize === "7in" ? '7"' : discSize === "10in" ? '10"' : unit;
    const same = discs.flatMap((d, i) =>
      !d.medium && (d.size ?? "12in") === discSize ? [i] : [],
    );
    return same.length > 1 ? `${sizeLabel} ${same.indexOf(idx) + 1}` : sizeLabel;
  }
  return `${unit} ${idx + 1}`;
}

/** "LP 2", "7\"", or "CD" / "DVD 2" for a disc packed with the vinyl. */
export function discName(spec: VinylPressingSpec, idx: number): string {
  return nameAmong(spec.discs, idx, spec.unit);
}

/** "LP 2 of 3"; unique sizes in mixed sets ("7\"") and packed discs ("CD") omit "of N". */
export function discOfTotal(spec: VinylPressingSpec, idx: number): string {
  if (spec.discs[idx]?.medium) return discName(spec, idx);
  if (hasMixedVinylSizes(spec.discs)) {
    const discSize = spec.discs[idx]?.size ?? "12in";
    const sameCount = spec.discs.filter(
      (d) => !d.medium && (d.size ?? "12in") === discSize,
    ).length;
    return sameCount <= 1 ? discName(spec, idx) : `${discName(spec, idx)} of ${sameCount}`;
  }
  return `${discName(spec, idx)} of ${spec.discCount}`;
}

/** "All 3 LPs", or "All 3 Discs" when mixed vinyl sizes or CDs/DVDs are present. */
export function allDiscsLabel(spec: VinylPressingSpec): string {
  const n = spec.discs.length;
  return spec.discs.some((d) => d.medium) || hasMixedVinylSizes(spec.discs)
    ? `All ${n} Discs`
    : `All ${n} ${spec.unit}s`;
}

/** CDs, DVDs and Blu-rays listed next to the vinyl, so a mixed box shows every disc. */
function packedOpticalDiscs(formats: FormatInfo[], room: number): VinylDiscSpec[] {
  const discs: VinylDiscSpec[] = [];
  for (const f of formats) {
    if (isVinylFormat(f)) continue;
    const media = mediumOfFormat(f.name);
    if (!media?.optical) continue;
    const qtyRaw = Number.parseInt(f.qty || "1", 10);
    const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
    for (let i = 0; i < qty && discs.length < room; i++) {
      discs.push({ label: media.name, ...OPTICAL_DISC_COLORS, optical: true, medium: media.unit });
    }
  }
  return discs;
}

/** "1LP + CD", "2LP + 2×CD + DVD BOX": the vinyl caption followed by the discs packed with it. */
function withPackedMedia(shortPkg: string, packed: VinylDiscSpec[]): string {
  const counts = new Map<string, number>();
  for (const d of packed) if (d.medium) counts.set(d.medium, (counts.get(d.medium) ?? 0) + 1);
  const box = shortPkg.endsWith(" BOX");
  const parts = [box ? shortPkg.slice(0, -" BOX".length) : shortPkg];
  for (const [medium, n] of counts) parts.push(n === 1 ? medium : `${n}×${medium}`);
  return parts.join(" + ") + (box ? " BOX" : "");
}

function withPackedDiscs(spec: VinylPressingSpec, formats: FormatInfo[]): VinylPressingSpec {
  if (!spec.isVinyl) return spec;
  const packed = packedOpticalDiscs(formats, MAX_PRESSING_DISCS - spec.discs.length);
  if (packed.length === 0) return spec;
  return {
    ...spec,
    shortPkg: withPackedMedia(spec.shortPkg, packed),
    discs: [...spec.discs, ...packed],
  };
}

export function parseVinylPressing(formats: FormatInfo[]): VinylPressingSpec {
  const isBoxSet = hasBoxSetHint(formats);
  const size = inferVinylSize(formats);

  const media = detectOtherMedia(formats);
  if (media) {
    const qty = formats
      .filter((f) => mediumOfFormat(f.name) === media)
      .reduce((sum, f) => {
        const n = Number.parseInt(f.qty || "1", 10);
        return sum + (Number.isFinite(n) && n > 0 ? n : 1);
      }, 0);
    const disc: VinylDiscSpec = media.optical
      ? { label: media.name, ...OPTICAL_DISC_COLORS, optical: true }
      : { ...CLASSIC_BLACK_DISC, label: media.name };
    const discs = Array.from(
      { length: Math.min(MAX_PRESSING_DISCS, Math.max(1, qty)) },
      () => ({ ...disc }),
    );
    return buildPressingSpec(inferPackaging(discs.length, isBoxSet), discs, "12in", media);
  }

  const vinylEntries = formats.filter(isVinylFormat);

  const expanded: VinylDiscSpec[] = [];
  for (const entry of vinylEntries) {
    const qtyRaw = Number.parseInt(entry.qty || "1", 10);
    const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
    const text = (entry.text || "").trim();
    const isPictureDisc =
      (entry.descriptions ?? []).some((d) => /picture\s*disc/i.test(d)) ||
      /\bpicture\s*disc\b/i.test(text);
    const entrySize = inferFormatEntryVinylSize(entry);
    const entryRpm = inferFormatEntryRpm(entry, entrySize);

    const perDisc = splitMultiDiscColorString(text, qty);
    for (let i = 0; i < qty; i++) {
      const part = pressingFinishText(entry, perDisc?.[i] ?? text);
      expanded.push({
        ...buildDiscFromText(part, expanded.length, { isPictureDisc }),
        size: entrySize,
        rpm: entryRpm,
      });
    }
  }

  const discs =
    expanded.length > 0
      ? expanded.slice(0, MAX_PRESSING_DISCS)
      : [{ ...CLASSIC_BLACK_DISC, size: "12in" as VinylSize, rpm: "33" as VinylRpm }];
  const packaging = inferPackaging(discs.length, isBoxSet);
  return withPackedDiscs(buildPressingSpec(packaging, discs, size), formats);
}

export function resolveVinylPressing(
  formats: FormatInfo[],
  override?: PressingOverrideRecord | null,
  mediaArt?: MediaArt | null,
): VinylPressingSpec {
  return withMediaArt(resolveOverride(formats, override), mediaArt);
}

/**
 * Fills the sides an override leaves blank with label, disc and shell photos found on Discogs:
 * non-picture LPs read from `art.labels`, picture discs from `art.discs` (indexed by overall
 * vinyl position when that pool holds a pair for every vinyl disc, or by its own counter when
 * sparse), CDs get disc face n, and tapes get their shell photos. CDs packed with vinyl are
 * skipped, as their photos can't be told apart from the labels.
 */
function withMediaArt(spec: VinylPressingSpec, art?: MediaArt | null): VinylPressingSpec {
  if (!art) return spec;
  const totalVinylDiscs = spec.discs.filter((disc) => !disc.medium && !disc.optical).length;
  const fullDiscs = art.discs.length >= 2 * totalVinylDiscs;
  const fullLabels = art.labels.length >= 2 * totalVinylDiscs;
  const indexedDiscs = fullDiscs || art.discs.includes("");
  const indexedLabels = fullLabels || art.labels.includes("");
  let vinylIdx = 0;
  let nonPicIdx = 0;
  let picIdx = 0;
  let opticalIdx = 0;
  const discs = spec.discs.map((disc) => {
    if (disc.medium) return disc;
    let front: string | undefined;
    let back: string | undefined;
    if (disc.optical) {
      front = art.discs[opticalIdx++] || undefined;
    } else if (disc.finish === "picture") {
      const i = indexedDiscs ? vinylIdx : picIdx;
      front = art.discs[2 * i] || undefined;
      back = art.discs[2 * i + 1] || undefined;
      picIdx += 1;
      vinylIdx += 1;
    } else {
      const i = indexedLabels ? vinylIdx : nonPicIdx;
      front = art.labels[2 * i] || undefined;
      back = art.labels[2 * i + 1] || undefined;
      nonPicIdx += 1;
      vinylIdx += 1;
    }
    const frontSuppressed = disc.frontArtMode === "blank";
    const backSuppressed = disc.backArtMode === "blank" || Boolean(disc.singleSided);
    return {
      ...disc,
      frontImage: frontSuppressed ? undefined : disc.frontImage || front || undefined,
      backImage:
        disc.backArtMode === "blank"
          ? undefined
          : backSuppressed
            ? disc.backImage || undefined
            : disc.backImage || back || undefined,
    };
  });
  const shellImages = art.shells.filter(Boolean);
  return {
    ...spec,
    discs,
    ...(shellImages.length > 0 ? { shellImages } : {}),
  };
}

function resolveOverride(
  formats: FormatInfo[],
  override?: PressingOverrideRecord | null,
): VinylPressingSpec {
  if (!override || !Array.isArray(override.discs) || override.discs.length === 0) {
    return parseVinylPressing(formats);
  }
  const media = detectOtherMedia(formats);
  const fallbackSize = inferVinylSize(formats);
  const fallbackRpm: VinylRpm = fallbackSize === "7in" ? "45" : "33";
  const parsedVinyl = media ? [] : parseVinylPressing(formats).discs.filter((d) => !d.medium);
  const discs: VinylDiscSpec[] = override.discs.slice(0, MAX_PRESSING_DISCS).map((d, idx) => ({
    label: d.label.trim() || FINISH_DEFAULT_LABELS[d.finish] || "Colored Vinyl",
    finish: d.finish,
    base: d.base,
    secondary: d.secondary,
    tertiary: d.tertiary || undefined,
    labelColor: d.label_color || LABEL_COLORS[idx % LABEL_COLORS.length],
    frontImage: d.front_image || undefined,
    backImage: d.back_image || undefined,
    singleSided: Boolean(d.single_sided) || undefined,
    frontArtMode: d.front_art_mode || undefined,
    backArtMode: d.back_art_mode || undefined,
    ...(media?.optical
      ? { optical: true }
      : !media
        ? {
            size: parsedVinyl[idx]?.size ?? fallbackSize,
            rpm: parsedVinyl[idx]?.rpm ?? fallbackRpm,
          }
        : {}),
  }));
  const packaging = override.packaging ?? inferPackaging(discs.length, hasBoxSetHint(formats));
  return withPackedDiscs(buildPressingSpec(packaging, discs, fallbackSize, media), formats);
}

const VINYL_MEDIUM_PREFIXES = new Set(["LP", "EP", "VINYL"]);
const OTHER_MEDIUM_PREFIXES = new Set([
  "CD",
  "CDR",
  "SACD",
  "HDCD",
  "DVD",
  "BD",
  "BLURAY",
  "VHS",
  "MC",
  "CS",
  "CASS",
  "CASSETTE",
  "MD",
  "DAT",
  "FILE",
  "DL",
  "DIGITAL",
]);

type TrackPositionKind =
  | { kind: "side"; letter: string }
  | { kind: "disc-side"; discNum: number; sideLetter: string }
  | { kind: "medium"; medium: string };

/** Bijective base-26 side label: 0->"A", 25->"Z", 26->"AA", 31->"AF", 51->"AZ", 52->"BA", 91->"CN". */
export function sideIndexToLabel(index: number): string {
  if (!Number.isFinite(index) || index < 0) return "A";
  let n = Math.floor(index) + 1;
  let label = "";
  while (n > 0) {
    n -= 1;
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26);
  }
  return label;
}

/** Converts side letter(s) to a 0-based side index (bijective base-26 or doubled-letter AA/BB/CC...). */
export function sideLettersToIndex(letters: string, doubledMode = false): number {
  const upper = (letters || "").trim().toUpperCase();
  if (!/^[A-Z]+$/.test(upper)) return 0;
  if (upper.length === 1) return upper.charCodeAt(0) - 65;
  if (doubledMode && upper.length === 2 && upper[0] === upper[1]) {
    return 26 + (upper.charCodeAt(0) - 65);
  }
  let acc = 0;
  for (let i = 0; i < upper.length; i++) {
    acc = acc * 26 + (upper.charCodeAt(i) - 64);
  }
  return acc - 1;
}

function isValidSideToken(token: string): boolean {
  if (OTHER_MEDIUM_PREFIXES.has(token) || VINYL_MEDIUM_PREFIXES.has(token)) return false;
  if (token.length === 1) return /^[A-Z]$/.test(token);
  if (token.length === 2) return /^[A-D][A-Z]$/.test(token);
  return false;
}

function detectDoubledSideMode(twoLetterSides: Iterable<string>): boolean {
  let sawDoubled = false;
  let sawBeyondAA = false;
  for (const s of twoLetterSides) {
    if (s.length !== 2) continue;
    if (s[0] !== s[1]) return false;
    sawDoubled = true;
    if (s !== "AA") sawBeyondAA = true;
  }
  return sawDoubled && sawBeyondAA;
}

const NUMERIC_DISC_TRACK_RE = /^(\d{1,2})\s*[-–.:]\s*\d+[A-Z]?$/i;
const MEDIUM_DISC_TRACK_RE =
  /^(?:BLU-?RAY|DISC|DISK|CD|CDR|SACD|HDCD|DVD|BD|MD|MC|CS|CASS|CASSETTE)\s*(\d{1,2})\s*[-–.:]\s*(.+)$/i;
const DISC_HEADING_RE =
  /^(?:cd|disc|disk|sacd|dvd|blu-?ray|tape|cassette)\s*(\d{1,2}|one|two|three|four|five|six|seven|eight)\b/i;
const DISC_WORD_TO_NUM: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
};

function parseExplicitDiscNumber(position: string | undefined, isVinyl: boolean): number | null {
  const pos = (position || "").trim();
  const numeric = pos.match(NUMERIC_DISC_TRACK_RE);
  if (numeric) return Number.parseInt(numeric[1], 10);
  if (!isVinyl) {
    const medium = pos.match(MEDIUM_DISC_TRACK_RE);
    if (medium) return Number.parseInt(medium[1], 10);
  }
  return null;
}

function parseDiscHeadingNumber(title: string | undefined): number | null {
  const m = (title || "").trim().match(DISC_HEADING_RE);
  if (!m) return null;
  const token = m[1].toLowerCase();
  if (token in DISC_WORD_TO_NUM) return DISC_WORD_TO_NUM[token];
  return Number.parseInt(token, 10);
}

// Box sets on Discogs prefix positions with their medium ("LP-A1", "LP15-A1",
// "CD-3", "CD2-1", "DVD-1"), so a bare first-letter match would misread "CD-3"
// as Side C or "Disc 2-1" as Side D.
function classifyTrackPosition(position: string | undefined): TrackPositionKind | null {
  const pos = (position || "").trim().toUpperCase();
  const prefixed = pos.match(/^(BLU-?RAY|[A-Z]+)\s*(\d*)\s*[-–.:]\s*(.+)$/);
  if (prefixed && prefixed[1].length > 1) {
    const prefix = prefixed[1].replace("-", "");
    if (prefix === "DISC" || prefix === "DISK") return null;
    if (OTHER_MEDIUM_PREFIXES.has(prefix)) {
      const medium = prefix === "BLURAY" ? "Blu-ray" : prefix;
      return { kind: "medium", medium: prefixed[2] ? `${medium} ${prefixed[2]}` : medium };
    }
    if (VINYL_MEDIUM_PREFIXES.has(prefix)) {
      const side = prefixed[3].match(/^([A-Z]{1,2})(?:\d+|$)/);
      if (!side || !isValidSideToken(side[1])) return null;
      if (prefixed[2]) {
        const discNum = Number.parseInt(prefixed[2], 10);
        if (Number.isFinite(discNum) && discNum >= 1) {
          return { kind: "disc-side", discNum, sideLetter: side[1] };
        }
      }
      return { kind: "side", letter: side[1] };
    }
  }
  const numSepSide = pos.match(/^(\d{1,2})\s*[-–.:]\s*([A-Z]{1,2})(?:\d+|$)/);
  if (numSepSide && isValidSideToken(numSepSide[2])) {
    const discNum = Number.parseInt(numSepSide[1], 10);
    if (Number.isFinite(discNum) && discNum >= 1) {
      return { kind: "disc-side", discNum, sideLetter: numSepSide[2] };
    }
  }
  const numTightSide = pos.match(/^(\d{1,2})([A-Z]{1,2})\d+$/);
  if (numTightSide && isValidSideToken(numTightSide[2])) {
    const discNum = Number.parseInt(numTightSide[1], 10);
    if (Number.isFinite(discNum) && discNum >= 1) {
      return { kind: "disc-side", discNum, sideLetter: numTightSide[2] };
    }
  }
  const m = pos.match(/^([A-Z]{1,2})(?:\d+|$)/);
  if (m && isValidSideToken(m[1])) {
    return { kind: "side", letter: m[1] };
  }
  return null;
}

const TRACK_MEDIUM_UNITS: Record<string, string> = {
  CD: "CD",
  CDR: "CD",
  HDCD: "CD",
  SACD: "SACD",
  DVD: "DVD",
  BD: "Blu-ray",
  "BLU-RAY": "Blu-ray",
  MD: "MiniDisc",
};

/** The packed disc a "CD-3" / "CD2-1" / "DVD-1" track plays from, or -1. */
function packedDiscIndex(discs: VinylDiscSpec[], trackMedium: string): number {
  const m = trackMedium.match(/^(.+?)(?: (\d+))?$/);
  const unit = TRACK_MEDIUM_UNITS[(m?.[1] ?? "").toUpperCase()];
  const matches = discs.flatMap((d, i) => (unit && d.medium === unit ? [i] : []));
  if (matches.length === 0) return -1;
  const n = Number.parseInt(m?.[2] ?? "1", 10);
  return matches[Math.min(matches.length, Math.max(1, n)) - 1];
}

export function partitionTracksByDisc(
  tracklist: TrackItem[],
  discCount: number,
  options?: { isVinyl?: boolean; unit?: string; discs?: VinylDiscSpec[] },
): DiscSideGroup[][] {
  const isVinyl = options?.isVinyl ?? true;
  const discs = isVinyl ? (options?.discs ?? []) : [];
  const firstPacked = discs.findIndex((d) => d.medium);
  // Side letters and disc numbers only count the vinyl; packed CDs/DVDs follow it.
  const count = Math.max(1, firstPacked > 0 ? firstPacked : discCount);
  const unit = options?.unit || (isVinyl ? "LP" : "Disc");
  const sideBuckets: Map<string, TrackItem[]>[] = Array.from(
    { length: firstPacked > 0 ? discs.length : count },
    () => new Map<string, TrackItem[]>(),
  );
  let matchedAny = false;

  const classified = tracklist.map((t) =>
    t.type === "heading" ? null : classifyTrackPosition(t.position),
  );
  const twoLetterSides: string[] = [];
  for (const parsed of classified) {
    if (parsed?.kind === "side" && parsed.letter.length === 2) {
      twoLetterSides.push(parsed.letter);
    }
  }
  const doubledMode = detectDoubledSideMode(twoLetterSides);
  const allSingleSided =
    isVinyl &&
    count > 1 &&
    discs.length >= count &&
    discs.slice(0, count).every((d) => Boolean(d.singleSided));
  let oneSidePerDisc = false;
  if (allSingleSided) {
    const distinctIndices = new Set<number>();
    for (const parsed of classified) {
      if (parsed?.kind === "side") {
        distinctIndices.add(sideLettersToIndex(parsed.letter, doubledMode));
      }
    }
    const k = distinctIndices.size;
    if (k >= 2 && k <= count) {
      oneSidePerDisc = Array.from({ length: k }, (_, idx) => idx).every((idx) =>
        distinctIndices.has(idx),
      );
    }
  }

  for (let i = 0; i < tracklist.length; i++) {
    const t = tracklist[i];
    const parsed = classified[i];
    if (!parsed) continue;
    if (parsed.kind === "medium" && firstPacked > 0) {
      const idx = packedDiscIndex(discs, parsed.medium);
      if (idx < 0) continue;
      const key = nameAmong(discs, idx, unit);
      const map = sideBuckets[idx];
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(t);
      continue;
    }
    if (parsed.kind === "disc-side") {
      const discIdx = Math.min(count - 1, Math.max(0, parsed.discNum - 1));
      const sideKey = `Side ${parsed.sideLetter}`;
      const map = sideBuckets[discIdx];
      if (!map.has(sideKey)) map.set(sideKey, []);
      map.get(sideKey)!.push(t);
      matchedAny = true;
      continue;
    }
    if (parsed.kind !== "side") continue;
    const letterIdx = sideLettersToIndex(parsed.letter, doubledMode);
    const discIdx = oneSidePerDisc
      ? Math.min(count - 1, letterIdx)
      : Math.min(count - 1, Math.floor(letterIdx / 2));
    const sideKey = `Side ${parsed.letter}`;
    const map = sideBuckets[discIdx];
    if (!map.has(sideKey)) map.set(sideKey, []);
    map.get(sideKey)!.push(t);
    matchedAny = true;
  }

  if (matchedAny) {
    return sideBuckets.map((map) =>
      Array.from(map.entries()).map(([side, tracks]) => ({ side, tracks })),
    );
  }
  if (firstPacked > 0) sideBuckets.length = count;

  if (count <= 1) return [];

  // Pass 2 (multi-disc non-side-lettered tracklists): numeric ("1-1", "2.04")
  // and medium+disc prefixes ("CD1-1", "Disc 2-1" when !isVinyl).
  const discBuckets: TrackItem[][] = Array.from({ length: count }, () => []);
  let matchedExplicitDisc = false;
  for (const t of tracklist) {
    if (t.type === "heading") continue;
    const discNum = parseExplicitDiscNumber(t.position, isVinyl);
    if (discNum === null) continue;
    const discIdx = Math.min(count - 1, Math.max(0, discNum - 1));
    discBuckets[discIdx].push(t);
    matchedExplicitDisc = true;
  }
  if (matchedExplicitDisc) {
    return discBuckets.map((tracks, idx) =>
      tracks.length > 0 ? [{ side: `${unit} ${idx + 1}`, tracks }] : [],
    );
  }

  // Notation C: disc heading dividers ("Disc 1", "CD 2", "Disc One", ...).
  const headingBuckets: TrackItem[][] = Array.from({ length: count }, () => []);
  let currentDiscIdx = 0;
  let matchedHeading = false;
  for (const t of tracklist) {
    if (t.type === "heading") {
      const headingDisc = parseDiscHeadingNumber(t.title);
      if (headingDisc !== null) {
        currentDiscIdx = Math.min(count - 1, Math.max(0, headingDisc - 1));
        matchedHeading = true;
      }
      continue;
    }
    headingBuckets[currentDiscIdx].push(t);
  }
  if (!matchedHeading) return [];
  return headingBuckets.map((tracks, idx) =>
    tracks.length > 0 ? [{ side: `${unit} ${idx + 1}`, tracks }] : [],
  );
}

/** Tracks on a non-vinyl medium in a mixed set ("CD-1", "DVD-2") not already on a disc, grouped by medium. */
export function partitionOtherMediaTracks(
  tracklist: TrackItem[],
  placed: DiscSideGroup[][] = [],
): DiscSideGroup[] {
  const onDisc = new Set(placed.flat().flatMap((g) => g.tracks));
  const groups = new Map<string, TrackItem[]>();
  for (const t of tracklist) {
    if (t.type === "heading" || onDisc.has(t)) continue;
    const parsed = classifyTrackPosition(t.position);
    if (parsed?.kind !== "medium") continue;
    if (!groups.has(parsed.medium)) groups.set(parsed.medium, []);
    groups.get(parsed.medium)!.push(t);
  }
  return Array.from(groups.entries()).map(([side, tracks]) => ({ side, tracks }));
}

/** A CD's two faces: the printed label on top and the rainbow play side underneath. */
export const OPTICAL_FACE_LABELS = { front: "Label Side", back: "Play Side" } as const;

export function getDiscSideLabels(
  discSides: DiscSideGroup[][],
  discIdx: number,
  isVinyl = true,
  disc?: VinylDiscSpec,
): { front: string; back: string } {
  if (!isVinyl) return { ...OPTICAL_FACE_LABELS };
  const safeIdx = Math.max(0, discIdx);
  const fallbackFront = `Side ${sideIndexToLabel(safeIdx * 2)}`;
  const fallbackBack = `Side ${sideIndexToLabel(safeIdx * 2 + 1)}`;
  const groups = discSides[safeIdx];
  const front = groups?.[0]?.side?.trim() || fallbackFront;
  if (disc?.singleSided) {
    return {
      front,
      back: disc.backImage && disc.backArtMode !== "blank" ? "Back Art" : "Blank Side",
    };
  }
  const back = groups?.[1]?.side?.trim() || fallbackBack;
  return { front, back };
}

export function resolveTrackDiscAndSide(
  track: TrackItem,
  discCount: number,
  isVinyl = true,
  discSides?: DiscSideGroup[][],
): { discIdx: number; face: DiscFace; sideLabel: string } {
  const count = Math.max(1, discCount);
  const parsed = classifyTrackPosition(track.position);
  if (parsed?.kind === "disc-side") {
    const discIdx = Math.min(count - 1, Math.max(0, parsed.discNum - 1));
    const sideIdx = sideLettersToIndex(parsed.sideLetter, false);
    const face: DiscFace = sideIdx % 2 === 0 ? "front" : "back";
    return { discIdx, face, sideLabel: `Side ${parsed.sideLetter}` };
  }
  if (parsed?.kind === "side") {
    const sideLabel = `Side ${parsed.letter}`;
    const twoLetterSides: string[] = [];
    if (discSides) {
      for (const groups of discSides) {
        for (const group of groups) {
          const tok = group.side.replace(/^Side\s+/i, "").trim().toUpperCase();
          if (tok.length === 2 && /^[A-D][A-Z]$/.test(tok)) twoLetterSides.push(tok);
        }
      }
    }
    const doubledMode = detectDoubledSideMode(twoLetterSides);
    const letterIdx = sideLettersToIndex(parsed.letter, doubledMode);
    const defaultDiscIdx = Math.min(count - 1, Math.floor(letterIdx / 2));
    if (discSides) {
      const soloIdx = discSides.findIndex(
        (groups) => groups.length === 1 && groups[0].side === sideLabel,
      );
      if (soloIdx >= 0 && soloIdx !== defaultDiscIdx) {
        return { discIdx: Math.min(count - 1, soloIdx), face: "front", sideLabel };
      }
    }
    const face: DiscFace = letterIdx % 2 === 0 ? "front" : "back";
    return { discIdx: defaultDiscIdx, face, sideLabel };
  }
  if (parsed?.kind === "medium") {
    if (isVinyl && discSides) {
      const d = discSides.findIndex((groups) => groups.some((g) => g.tracks.includes(track)));
      const group = d >= 0 ? discSides[d].find((g) => g.tracks.includes(track)) : undefined;
      if (group) return { discIdx: Math.min(count - 1, d), face: "front", sideLabel: group.side };
    }
    if (!isVinyl && count > 1) {
      const explicitDisc = parseExplicitDiscNumber(track.position, isVinyl);
      if (explicitDisc !== null) {
        return {
          discIdx: Math.min(count - 1, Math.max(0, explicitDisc - 1)),
          face: "front",
          sideLabel: "",
        };
      }
    }
    return { discIdx: 0, face: "front", sideLabel: parsed.medium };
  }
  if (count > 1) {
    const explicitDisc = parseExplicitDiscNumber(track.position, isVinyl);
    if (explicitDisc !== null) {
      return {
        discIdx: Math.min(count - 1, Math.max(0, explicitDisc - 1)),
        face: "front",
        sideLabel: isVinyl ? "Side A" : "",
      };
    }
  }
  if (discSides && discSides.length > 0) {
    for (let d = 0; d < discSides.length; d += 1) {
      for (const group of discSides[d]) {
        if (group.tracks.includes(track)) {
          return {
            discIdx: Math.min(count - 1, Math.max(0, d)),
            face: "front",
            sideLabel: isVinyl ? group.side : "",
          };
        }
      }
    }
    const targetPos = (track.position || "").trim();
    for (let d = 0; d < discSides.length; d += 1) {
      for (const group of discSides[d]) {
        if (
          group.tracks.some(
            (t) => (t.position || "").trim() === targetPos && t.title === track.title,
          )
        ) {
          return {
            discIdx: Math.min(count - 1, Math.max(0, d)),
            face: "front",
            sideLabel: isVinyl ? group.side : "",
          };
        }
      }
    }
  }
  return { discIdx: 0, face: "front", sideLabel: isVinyl ? "Side A" : "" };
}
