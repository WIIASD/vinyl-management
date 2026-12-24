import type {
  FormatInfo,
  PressingOverrideRecord,
  TrackItem,
  VinylFinishType,
  VinylPackagingType,
} from "../types";

export type VinylPackaging = VinylPackagingType;

export type VinylFinish = VinylFinishType;

export type VinylSize = "12in" | "10in" | "7in";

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
}

export interface VinylPressingSpec {
  packaging: VinylPackaging;
  size: VinylSize;
  shortPkg: string;
  label: string;
  discCount: number;
  isBoxSet: boolean;
  discs: VinylDiscSpec[];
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

export function computeDiscLayout(packaging: VinylPackaging, discCount: number): DiscLayoutSpec {
  const n = Math.max(1, Math.min(8, discCount));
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
  const label = cleanColorLabel(rawText);
  const colors = extractMatchedColors(rawText);
  const finish = options?.isPictureDisc ? "picture" : detectFinish(rawText, colors.length);
  const labelColor = LABEL_COLORS[index % LABEL_COLORS.length];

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
  const trimmed = rawText.replace(/\([^)]*\)/g, "").trim();
  // Avoid splitting single-disc multi-color descriptions like "Red w/ Yellow Splatter" or "Red/Black/White Striped"
  if (/\b(with|w\/)\b/i.test(trimmed)) return null;
  const parts = trimmed
    .split(/\s*(?:\/|&|\band\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2 || !parts.every((p) => extractMatchedColors(p).length > 0)) {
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

function inferPackaging(discCount: number, isBoxSetHint: boolean): VinylPackaging {
  if (isBoxSetHint || discCount >= 4) return "boxset";
  if (discCount === 3) return "3lp";
  if (discCount === 2) return "2lp";
  return "1lp";
}

export function inferVinylSize(formats: FormatInfo[]): VinylSize {
  const vinylEntries = formats.filter(
    (f) => !f.name || /vinyl|lp|12"|10"|7"/i.test(f.name),
  );
  if (vinylEntries.length === 0) return "12in";

  let has12 = false;
  let has10 = false;
  let has7 = false;

  for (const entry of vinylEntries) {
    const tokens = [entry.name, ...(entry.descriptions ?? []), entry.text]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(" ");
    const is12 = /\b12(?:"|\s*-?\s*inch|\s*in\b)|\bLP\b/i.test(tokens);
    const is10 = /\b10(?:"|\s*-?\s*inch|\s*in\b)/i.test(tokens);
    const is7 = /\b7(?:"|\s*-?\s*inch|\s*in\b)/i.test(tokens);
    if (is12) {
      has12 = true;
    } else if (is10) {
      has10 = true;
    } else if (is7) {
      has7 = true;
    } else {
      has12 = true;
    }
  }

  if (has12) return "12in";
  if (has10) return "10in";
  if (has7) return "7in";
  return "12in";
}

function buildPressingSpec(
  packaging: VinylPackaging,
  discs: VinylDiscSpec[],
  size: VinylSize = "12in",
): VinylPressingSpec {
  const discCount = discs.length;
  let shortPkg: string;
  let label: string;
  if (size === "7in") {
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
  return { packaging, size, shortPkg, label, discCount, isBoxSet: packaging === "boxset", discs };
}

export function parseVinylPressing(formats: FormatInfo[]): VinylPressingSpec {
  const isBoxSet = hasBoxSetHint(formats);
  const size = inferVinylSize(formats);

  const vinylEntries = formats.filter(
    (f) => !f.name || /vinyl|lp|12"|10"|7"/i.test(f.name),
  );

  const expanded: VinylDiscSpec[] = [];
  for (const entry of vinylEntries) {
    const qtyRaw = Number.parseInt(entry.qty || "1", 10);
    const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
    const text = (entry.text || "").trim();
    const isPictureDisc =
      (entry.descriptions ?? []).some((d) => /picture\s*disc/i.test(d)) ||
      /\bpicture\s*disc\b/i.test(text);

    if (!text) {
      for (let i = 0; i < qty; i++) {
        const labelColor = LABEL_COLORS[expanded.length % LABEL_COLORS.length];
        if (isPictureDisc) {
          expanded.push({
            label: "Picture Disc",
            finish: "picture",
            base: "#d8d4cc",
            secondary: "#23252b",
            labelColor,
          });
        } else {
          expanded.push({ ...CLASSIC_BLACK_DISC, labelColor });
        }
      }
      continue;
    }

    const perDisc = splitMultiDiscColorString(text, qty);
    if (perDisc) {
      for (const part of perDisc) {
        expanded.push(buildDiscFromText(part, expanded.length, { isPictureDisc }));
      }
      continue;
    }

    for (let i = 0; i < qty; i++) {
      expanded.push(buildDiscFromText(text, expanded.length, { isPictureDisc }));
    }
  }

  const discs =
    expanded.length > 0 ? expanded.slice(0, 8) : [{ ...CLASSIC_BLACK_DISC }];
  const packaging = inferPackaging(discs.length, isBoxSet);
  return buildPressingSpec(packaging, discs, size);
}

export function resolveVinylPressing(
  formats: FormatInfo[],
  override?: PressingOverrideRecord | null,
): VinylPressingSpec {
  if (!override || !Array.isArray(override.discs) || override.discs.length === 0) {
    return parseVinylPressing(formats);
  }
  const discs: VinylDiscSpec[] = override.discs.slice(0, 8).map((d, idx) => ({
    label: d.label.trim() || FINISH_DEFAULT_LABELS[d.finish] || "Colored Vinyl",
    finish: d.finish,
    base: d.base,
    secondary: d.secondary,
    tertiary: d.tertiary || undefined,
    labelColor: d.label_color || LABEL_COLORS[idx % LABEL_COLORS.length],
  }));
  const packaging = override.packaging ?? inferPackaging(discs.length, hasBoxSetHint(formats));
  return buildPressingSpec(packaging, discs, inferVinylSize(formats));
}

export function partitionTracksByDisc(
  tracklist: TrackItem[],
  discCount: number,
): DiscSideGroup[][] {
  const count = Math.max(1, discCount);
  const sideBuckets: Map<string, TrackItem[]>[] = Array.from(
    { length: count },
    () => new Map<string, TrackItem[]>(),
  );
  let matchedAny = false;

  for (const t of tracklist) {
    if (t.type === "heading") continue;
    const pos = (t.position || "").trim().toUpperCase();
    const m = pos.match(/^([A-P])\d*/);
    if (!m) continue;
    const letterIdx = m[1].charCodeAt(0) - 65; // A=0, B=1, C=2, ...
    const discIdx = Math.min(count - 1, Math.floor(letterIdx / 2));
    const sideKey = `Side ${m[1]}`;
    const map = sideBuckets[discIdx];
    if (!map.has(sideKey)) map.set(sideKey, []);
    map.get(sideKey)!.push(t);
    matchedAny = true;
  }

  if (!matchedAny) return [];
  return sideBuckets.map((map) =>
    Array.from(map.entries()).map(([side, tracks]) => ({ side, tracks })),
  );
}

export function getDiscSideLabels(
  discSides: DiscSideGroup[][],
  discIdx: number,
): { front: string; back: string } {
  const safeIdx = Math.max(0, discIdx);
  const fallbackFront = `Side ${String.fromCharCode(65 + safeIdx * 2)}`;
  const fallbackBack = `Side ${String.fromCharCode(66 + safeIdx * 2)}`;
  const groups = discSides[safeIdx];
  const front = groups?.[0]?.side?.trim() || fallbackFront;
  const back = groups?.[1]?.side?.trim() || fallbackBack;
  return { front, back };
}

export function resolveTrackDiscAndSide(
  track: TrackItem,
  discCount: number,
): { discIdx: number; face: DiscFace; sideLabel: string } {
  const pos = (track.position || "").trim().toUpperCase();
  const m = pos.match(/^([A-P])\d*/);
  if (!m) {
    return { discIdx: 0, face: "front", sideLabel: "Side A" };
  }
  const letterIdx = m[1].charCodeAt(0) - 65; // A=0, B=1, C=2, ...
  const discIdx = Math.min(Math.max(1, discCount) - 1, Math.floor(letterIdx / 2));
  const face: DiscFace = letterIdx % 2 === 0 ? "front" : "back";
  return { discIdx, face, sideLabel: `Side ${m[1]}` };
}
