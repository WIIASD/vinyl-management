import type { CSSProperties } from "react";
import type { CoverPaletteInfo } from "../types";

type Rgb = [number, number, number];
type Hsl = [number, number, number];

function parseHex(hex: string): Rgb | null {
  const m = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(m)) {
    return [
      Number.parseInt(m[0] + m[0], 16),
      Number.parseInt(m[1] + m[1], 16),
      Number.parseInt(m[2] + m[2], 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(m)) {
    return [
      Number.parseInt(m.slice(0, 2), 16),
      Number.parseInt(m.slice(2, 4), 16),
      Number.parseInt(m.slice(4, 6), 16),
    ];
  }
  return null;
}

function toHex([r, g, b]: Rgb): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${clampByte(r).toString(16).padStart(2, "0")}${clampByte(g).toString(16).padStart(2, "0")}${clampByte(b).toString(16).padStart(2, "0")}`;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function rgbToHsl([r0, g0, b0]: Rgb): Hsl {
  const r = r0 / 255;
  const g = g0 / 255;
  const b = b0 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb([h, s, l]: Hsl): Rgb {
  if (s === 0) {
    const v = l * 255;
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t0: number) => {
    let t = t0;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [hue2rgb(h + 1 / 3) * 255, hue2rgb(h) * 255, hue2rgb(h - 1 / 3) * 255];
}

function clampLightness(rgb: Rgb, minL: number, maxL: number): Rgb {
  const [h, s, l] = rgbToHsl(rgb);
  return hslToRgb([h, s, Math.max(minL, Math.min(maxL, l))]);
}

export const DEFAULT_ROOM_THEME_COLOR = "#171411";

export function buildReleaseThemeColor(palette: CoverPaletteInfo | null): string {
  const primary = palette ? parseHex(palette.primary) : null;
  if (!primary) return "#221b14";
  return toHex(mixRgb(primary, [0x15, 0x12, 0x0f], 0.24));
}

export function applyDocumentThemeColor(color: string): void {
  if (typeof document === "undefined") return;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta && document.head) {
    meta = document.createElement("meta");
    meta.setAttribute("name", "theme-color");
    document.head.appendChild(meta);
  }
  if (meta) {
    meta.setAttribute("content", color);
  }
  if (document.documentElement) {
    document.documentElement.style.backgroundColor = color;
  }
  if (document.body) {
    document.body.style.backgroundColor = color;
  }
}

export function buildReleaseGradientStyle(palette: CoverPaletteInfo | null): CSSProperties {
  if (palette) {
    return {
      backgroundImage: [
        "radial-gradient(ellipse 98% 96% at 50% 45%, transparent 42%, rgba(8, 7, 6, 0.48) 100%)",
        `radial-gradient(ellipse 68% 68% at 26% 48%, ${palette.primary}a6 0%, transparent 72%)`,
        `radial-gradient(ellipse 62% 58% at 86% 16%, ${palette.secondary}66 0%, transparent 66%)`,
        `linear-gradient(135deg, ${palette.primary} 0%, ${palette.secondary} 58%, #15120f 100%)`,
      ].join(", "),
    };
  }
  return {
    backgroundImage: [
      "radial-gradient(ellipse 98% 96% at 50% 45%, transparent 42%, rgba(8, 7, 6, 0.48) 100%)",
      "radial-gradient(ellipse 68% 68% at 26% 48%, rgba(214, 160, 84, 0.34) 0%, transparent 72%)",
      "radial-gradient(ellipse 62% 58% at 86% 16%, rgba(148, 107, 69, 0.20) 0%, transparent 66%)",
      "linear-gradient(135deg, #2b2117 0%, #15120f 100%)",
    ].join(", "),
  };
}

export function buildMobileSheetGradientStyle(palette: CoverPaletteInfo | null): CSSProperties {
  if (palette) {
    return {
      backgroundColor: "#15120f",
      backgroundImage: [
        "linear-gradient(180deg, rgba(10, 9, 8, 0.16) 0%, rgba(10, 9, 8, 0.36) 100%)",
        `radial-gradient(ellipse 84% 72% at 22% 18%, ${palette.primary}99 0%, transparent 72%)`,
        `radial-gradient(ellipse 76% 68% at 88% 78%, ${palette.secondary}66 0%, transparent 68%)`,
        `linear-gradient(155deg, ${palette.primary} 0%, ${palette.secondary} 62%, #15120f 100%)`,
      ].join(", "),
    };
  }
  return {
    backgroundColor: "#15120f",
    backgroundImage: [
      "linear-gradient(180deg, rgba(10, 9, 8, 0.16) 0%, rgba(10, 9, 8, 0.36) 100%)",
      "radial-gradient(ellipse 84% 72% at 22% 18%, rgba(214, 160, 84, 0.30) 0%, transparent 72%)",
      "radial-gradient(ellipse 76% 68% at 88% 78%, rgba(148, 107, 69, 0.18) 0%, transparent 68%)",
      "linear-gradient(155deg, #2b2117 0%, #15120f 100%)",
    ].join(", "),
  };
}

export function buildPackagingThemeVars(palette: CoverPaletteInfo | null): CSSProperties {
  const defaultVars = {
    "--pkg-dark": "#1b1612",
    "--pkg-mid": "#473b2f",
    "--pkg-lit": "#6b5946",
    "--pkg-rim": "rgba(214, 160, 84, 0.48)",
  } as CSSProperties;
  if (!palette) return defaultVars;

  const primary = parseHex(palette.primary);
  const secondary = parseHex(palette.secondary);
  const accent = parseHex(palette.accent);
  if (!primary || !secondary || !accent) return defaultVars;

  const dark = mixRgb(secondary, [9, 8, 7], 0.58);
  const mid = clampLightness(primary, palette.is_monochrome ? 0.28 : 0.24, 0.40);
  const litBlend = mixRgb(primary, accent, 0.5);
  const lit = palette.is_monochrome
    ? clampLightness(litBlend, 0.38, 0.48)
    : clampLightness(litBlend, 0.42, 0.58);
  const rim = mixRgb(accent, [246, 241, 232], 0.45);

  return {
    "--pkg-dark": toHex(dark),
    "--pkg-mid": toHex(mid),
    "--pkg-lit": toHex(lit),
    "--pkg-rim": `rgba(${Math.round(rim[0])}, ${Math.round(rim[1])}, ${Math.round(rim[2])}, 0.58)`,
  } as CSSProperties;
}
