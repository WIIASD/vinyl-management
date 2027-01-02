import type { CoverPaletteInfo } from "../types";
import { extractCleanArtists } from "./format";
import type { VinylDiscSpec } from "./vinylPressing";
import { renderDiscPixels, renderSheenOverlayPixels } from "./vinylTextureCore";

export const POSTCARD_WIDTH = 1200;
export const POSTCARD_HEIGHT = 630;

export interface VinylPostcardTrack {
  position?: string | null;
  title: string;
}

export interface VinylPostcardOptions {
  title: string;
  artists?: readonly string[] | string | null;
  year?: number | null;
  label?: string | null;
  catno?: string | null;
  coverUrl?: string | null;
  palette?: CoverPaletteInfo | null;
  disc: VinylDiscSpec;
  discSeed?: string;
  /** Optional side stamp rendered on the center paper label (e.g. "A", "SIDE A"). */
  sideLabel?: string | null;
  /** Optional pressing description override (defaults to `disc.label`). */
  pressingLabel?: string | null;
  /** Optional formatted edition stamp (e.g. "#0412 / 1000"). */
  editionStamp?: string | null;
  /** Optional currently playing or highlighted track for the footer line. */
  nowSpinning?: VinylPostcardTrack | string | null;
  /** Optional collection title eyebrow (defaults to "Vinyl Archive"). */
  siteTitle?: string;
  /** Optional release ID used for default filename and deterministic texture seed. */
  releaseId?: number;
}

type Rgb = [number, number, number];

const ROOM_BG = "#15120f";
const ROOM_INK = "#f2ece1";
const ROOM_MUTED = "#a39686";
const ROOM_DIM = "#796d5e";
const ROOM_BRASS = "#d6a054";
const ROOM_SURFACE = "#1d1915";

const SERIF_STACK =
  '"Newsreader", "Noto Serif JP", "Noto Serif SC", "Hiragino Mincho ProN", Georgia, serif';
const MONO_STACK = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const SANS_STACK = '"Inter", system-ui, -apple-system, sans-serif';

function parseHexRgb(hex: string | null | undefined, fallback: Rgb): Rgb {
  if (!hex) return fallback;
  const cleaned = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    return [
      Number.parseInt(cleaned[0] + cleaned[0], 16),
      Number.parseInt(cleaned[1] + cleaned[1], 16),
      Number.parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    return [
      Number.parseInt(cleaned.slice(0, 2), 16),
      Number.parseInt(cleaned.slice(2, 4), 16),
      Number.parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return fallback;
}

function rgba(rgb: Rgb, alpha: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${alpha})`;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function rgbLuminance(rgb: Rgb): number {
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

function formatArtistLine(artists: VinylPostcardOptions["artists"]): string {
  if (!artists) return "";
  if (typeof artists === "string") return artists.trim();
  return extractCleanArtists([...artists]).join(", ");
}

function formatNowSpinning(nowSpinning: VinylPostcardOptions["nowSpinning"]): string | null {
  if (!nowSpinning) return null;
  if (typeof nowSpinning === "string") {
    const trimmed = nowSpinning.trim();
    return trimmed || null;
  }
  const title = nowSpinning.title.trim();
  if (!title) return null;
  const pos = (nowSpinning.position ?? "").trim();
  return pos ? `${pos} · ${title}` : title;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const cleaned = text.trim().replace(/\s+/g, " ");
  if (!cleaned || maxLines <= 0) return [];
  const words = cleaned.split(" ");
  const lines: string[] = [];
  let current = "";

  const measure = (value: string) => {
    const m = ctx.measureText(value);
    return typeof m?.width === "number" && Number.isFinite(m.width) ? m.width : value.length * 10;
  };

  const truncateToFit = (value: string): string => {
    if (measure(value) <= maxWidth) return value;
    let lo = 0;
    let hi = value.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (measure(`${value.slice(0, mid).trimEnd()}…`) <= maxWidth) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return `${value.slice(0, Math.max(1, lo)).trimEnd()}…`;
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (lines.length === maxLines - 1) {
      const rest = [current, ...words.slice(i)].filter(Boolean).join(" ");
      lines.push(truncateToFit(rest));
      return lines;
    }
    if (current) {
      lines.push(current);
      current = word;
    } else {
      lines.push(truncateToFit(word));
      current = "";
    }
  }
  if (current) {
    lines.push(measure(current) <= maxWidth ? current : truncateToFit(current));
  }
  return lines.slice(0, maxLines);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function isImageSafeForExport(img: HTMLImageElement): boolean {
  if (typeof document === "undefined") return false;
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const pctx = probe.getContext("2d");
    if (!pctx) return true;
    pctx.drawImage(img, 0, 0, 1, 1);
    if (typeof pctx.getImageData === "function") {
      pctx.getImageData(0, 0, 1, 1);
    }
    return true;
  } catch {
    return false;
  }
}

function loadCoverImageSafe(url: string | null | undefined): Promise<HTMLImageElement | null> {
  if (!url || typeof Image === "undefined") return Promise.resolve(null);
  const cleaned = url.trim();
  if (!cleaned) return Promise.resolve(null);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const timeout = setTimeout(() => finish(null), 5000);
    img.onload = () => {
      clearTimeout(timeout);
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w <= 0 || h <= 0) {
        finish(null);
        return;
      }
      finish(isImageSafeForExport(img) ? img : null);
    };
    img.onerror = () => {
      clearTimeout(timeout);
      finish(null);
    };
    img.src = cleaned;
  });
}

function pixelsToCanvas(pixels: Uint8ClampedArray, size: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const off = document.createElement("canvas");
  off.width = size;
  off.height = size;
  const octx = off.getContext("2d");
  if (!octx || typeof octx.createImageData !== "function") return null;
  const imageData = octx.createImageData(size, size);
  imageData.data.set(pixels);
  octx.putImageData(imageData, 0, 0);
  return off;
}

function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  palette: CoverPaletteInfo | null | undefined,
): void {
  const primary = parseHexRgb(palette?.primary, [43, 33, 23]);
  const secondary = parseHexRgb(palette?.secondary, [26, 21, 17]);
  const accent = parseHexRgb(palette?.accent, [214, 160, 84]);
  const darkBase: Rgb = [21, 18, 15];

  const diag = ctx.createLinearGradient(0, 0, POSTCARD_WIDTH, POSTCARD_HEIGHT);
  diag.addColorStop(0, rgba(mixRgb(primary, darkBase, 0.32), 1));
  diag.addColorStop(0.56, rgba(mixRgb(secondary, darkBase, 0.48), 1));
  diag.addColorStop(1, ROOM_BG);
  ctx.fillStyle = diag;
  ctx.fillRect(0, 0, POSTCARD_WIDTH, POSTCARD_HEIGHT);

  // Warm overhead lamp wash behind the sleeve & peeking disc
  const leftWash = ctx.createRadialGradient(340, 315, 24, 340, 315, 520);
  leftWash.addColorStop(0, rgba(primary, 0.5));
  leftWash.addColorStop(0.55, rgba(primary, 0.16));
  leftWash.addColorStop(1, "rgba(21, 18, 15, 0)");
  ctx.fillStyle = leftWash;
  ctx.fillRect(0, 0, POSTCARD_WIDTH, POSTCARD_HEIGHT);

  // Subtle brass accent bloom top-right
  const rightWash = ctx.createRadialGradient(1040, 96, 10, 1040, 96, 460);
  rightWash.addColorStop(0, rgba(accent, 0.18));
  rightWash.addColorStop(0.6, rgba(accent, 0.05));
  rightWash.addColorStop(1, "rgba(21, 18, 15, 0)");
  ctx.fillStyle = rightWash;
  ctx.fillRect(0, 0, POSTCARD_WIDTH, POSTCARD_HEIGHT);

  // Listening-room edge vignette
  const vig = ctx.createRadialGradient(
    POSTCARD_WIDTH * 0.5,
    POSTCARD_HEIGHT * 0.48,
    260,
    POSTCARD_WIDTH * 0.5,
    POSTCARD_HEIGHT * 0.48,
    760,
  );
  vig.addColorStop(0, "rgba(8, 7, 6, 0)");
  vig.addColorStop(1, "rgba(8, 7, 6, 0.56)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, POSTCARD_WIDTH, POSTCARD_HEIGHT);
}

function drawProceduralDisc(
  ctx: CanvasRenderingContext2D,
  disc: VinylDiscSpec,
  seed: string,
  cx: number,
  cy: number,
  radius: number,
  sideLabel: string | null | undefined,
): void {
  // Grounded concentric contact shadow behind disc (gradient only, no canvas blur)
  const dropShadow = ctx.createRadialGradient(
    cx + 10,
    cy + 14,
    radius * 0.72,
    cx + 10,
    cy + 14,
    radius * 1.13,
  );
  dropShadow.addColorStop(0, "rgba(6, 5, 4, 0.66)");
  dropShadow.addColorStop(0.68, "rgba(6, 5, 4, 0.34)");
  dropShadow.addColorStop(1, "rgba(6, 5, 4, 0)");
  ctx.fillStyle = dropShadow;
  ctx.beginPath();
  ctx.arc(cx + 10, cy + 14, radius * 1.13, 0, Math.PI * 2);
  ctx.fill();

  const diameter = Math.round(radius * 2);
  const texSize = 352;

  if (disc.optical) {
    // Smooth silver/iridescent optical disc rendering for CDs/DVDs/Blu-rays
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();

    const silver = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    silver.addColorStop(0, "#e5e9ef");
    silver.addColorStop(0.35, "#b7c1ce");
    silver.addColorStop(0.65, "#eef1f6");
    silver.addColorStop(1, "#9aa5b5");
    ctx.fillStyle = silver;
    ctx.fillRect(cx - radius, cy - radius, diameter, diameter);

    const irid = ctx.createLinearGradient(cx - radius, cy + radius * 0.5, cx + radius, cy - radius * 0.5);
    irid.addColorStop(0, "rgba(130, 195, 255, 0.28)");
    irid.addColorStop(0.5, "rgba(255, 210, 150, 0.22)");
    irid.addColorStop(1, "rgba(220, 155, 255, 0.26)");
    ctx.fillStyle = irid;
    ctx.fillRect(cx - radius, cy - radius, diameter, diameter);
    ctx.restore();
  } else {
    const discPixels = renderDiscPixels({
      disc,
      seed,
      size: texSize,
      mini: false,
    });
    const baseRgb = parseHexRgb(disc.base, [21, 22, 25]);
    const isDark = rgbLuminance(baseRgb) < 0.42;
    const sheenPixels = renderSheenOverlayPixels(isDark, texSize);

    const discCanvas = pixelsToCanvas(discPixels, texSize);
    const sheenCanvas = pixelsToCanvas(sheenPixels, texSize);

    if (discCanvas) {
      ctx.drawImage(discCanvas, cx - radius, cy - radius, diameter, diameter);
    } else {
      ctx.fillStyle = disc.base || "#151619";
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    if (sheenCanvas) {
      ctx.drawImage(sheenCanvas, cx - radius, cy - radius, diameter, diameter);
    }
  }

  // Crisp outer vinyl rim highlight
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 0.75, 0, Math.PI * 2);
  ctx.stroke();

  // Center paper label
  const labelR = radius * (44 / 129);
  const labelColor = disc.labelColor || ROOM_BRASS;
  const labelRgb = parseHexRgb(labelColor, [214, 160, 84]);
  const lightLabel = rgbLuminance(labelRgb) > 0.52;

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, labelR, 0, Math.PI * 2);
  ctx.fillStyle = labelColor;
  ctx.fill();

  // Subtle paper vignette over center label
  const lblGrad = ctx.createRadialGradient(cx, cy, labelR * 0.25, cx, cy, labelR);
  lblGrad.addColorStop(0, "rgba(255, 255, 255, 0.10)");
  lblGrad.addColorStop(1, "rgba(18, 14, 10, 0.28)");
  ctx.fillStyle = lblGrad;
  ctx.fill();

  ctx.strokeStyle = "rgba(18, 14, 10, 0.32)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Inner concentric label ring
  ctx.strokeStyle = lightLabel ? "rgba(21, 18, 15, 0.22)" : "rgba(242, 236, 225, 0.24)";
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  ctx.arc(cx, cy, labelR * 0.78, 0, Math.PI * 2);
  ctx.stroke();

  // Side stamp & RPM micro-label
  const labelInk = lightLabel ? "#1a1612" : "#f4eee4";
  const cleanedSide = (sideLabel || "").trim();
  const displaySide = cleanedSide
    ? /^side\b/i.test(cleanedSide)
      ? cleanedSide.toUpperCase()
      : `SIDE ${cleanedSide.toUpperCase()}`
    : disc.optical
      ? (disc.medium || "CD").toUpperCase()
      : "SIDE A";

  ctx.fillStyle = labelInk;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 10px ${MONO_STACK}`;
  ctx.fillText(displaySide, cx, cy - labelR * 0.44);

  const rpmText = disc.optical ? "DIGITAL" : `${disc.rpm ?? "33"} RPM`;
  ctx.font = `500 8.5px ${MONO_STACK}`;
  ctx.fillText(rpmText, cx, cy + labelR * 0.48);

  // Recessed center spindle hole
  ctx.beginPath();
  ctx.arc(cx, cy, 8.2, 0, Math.PI * 2);
  ctx.fillStyle = ROOM_BG;
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawGeometricFallbackJacket(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  title: string,
  palette: CoverPaletteInfo | null | undefined,
): void {
  const primary = parseHexRgb(palette?.primary, [62, 46, 33]);
  const secondary = parseHexRgb(palette?.secondary, [28, 22, 18]);
  const accent = parseHexRgb(palette?.accent, [214, 160, 84]);

  const bg = ctx.createLinearGradient(x, y, x + size, y + size);
  bg.addColorStop(0, rgba(primary, 1));
  bg.addColorStop(1, rgba(secondary, 1));
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, size, size);

  // Diagonal architectural geometric plane
  ctx.fillStyle = rgba(accent, 0.14);
  ctx.beginPath();
  ctx.moveTo(x, y + size * 0.62);
  ctx.lineTo(x + size, y + size * 0.26);
  ctx.lineTo(x + size, y + size);
  ctx.lineTo(x, y + size);
  ctx.closePath();
  ctx.fill();

  // Concentric brass geometric record rings
  const cx = x + size * 0.5;
  const cy = y + size * 0.5;
  ctx.strokeStyle = rgba(accent, 0.42);
  ctx.lineWidth = 1.25;
  for (const frac of [0.36, 0.28, 0.14]) {
    ctx.beginPath();
    ctx.arc(cx, cy, size * frac, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Monogram initial
  const initial = (title.trim().charAt(0) || "V").toUpperCase();
  ctx.fillStyle = ROOM_INK;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `500 54px ${SERIF_STACK}`;
  ctx.fillText(initial, cx, cy + 2);
}

function drawJacketCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  x: number,
  y: number,
  size: number,
  title: string,
  palette: CoverPaletteInfo | null | undefined,
): void {
  // Directional shadow cast onto the peeking vinyl disc (gradient strips, zero blur)
  const rightShadow = ctx.createLinearGradient(x + size, y, x + size + 30, y);
  rightShadow.addColorStop(0, "rgba(6, 5, 4, 0.62)");
  rightShadow.addColorStop(0.55, "rgba(6, 5, 4, 0.22)");
  rightShadow.addColorStop(1, "rgba(6, 5, 4, 0)");
  ctx.fillStyle = rightShadow;
  ctx.fillRect(x + size, y + 6, 30, size - 4);

  const bottomShadow = ctx.createLinearGradient(x, y + size, x, y + size + 26);
  bottomShadow.addColorStop(0, "rgba(6, 5, 4, 0.56)");
  bottomShadow.addColorStop(1, "rgba(6, 5, 4, 0)");
  ctx.fillStyle = bottomShadow;
  ctx.fillRect(x + 8, y + size, size, 26);

  ctx.save();
  drawRoundedRectPath(ctx, x, y, size, size, 2);
  ctx.clip();

  if (img) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const side = Math.min(iw, ih);
    const sx = (iw - side) * 0.5;
    const sy = (ih - side) * 0.5;
    ctx.drawImage(img, sx, sy, side, side, x, y, size, size);
  } else {
    drawGeometricFallbackJacket(ctx, x, y, size, title, palette);
  }

  // Subtle overhead listening-room sheen + left spine fold crease
  const lampSheen = ctx.createLinearGradient(x, y, x + size * 0.8, y + size);
  lampSheen.addColorStop(0, "rgba(255, 245, 224, 0.10)");
  lampSheen.addColorStop(0.45, "rgba(255, 245, 224, 0)");
  lampSheen.addColorStop(1, "rgba(0, 0, 0, 0.14)");
  ctx.fillStyle = lampSheen;
  ctx.fillRect(x, y, size, size);

  const spineCrease = ctx.createLinearGradient(x, y, x + 16, y);
  spineCrease.addColorStop(0, "rgba(0, 0, 0, 0.28)");
  spineCrease.addColorStop(0.4, "rgba(255, 255, 255, 0.08)");
  spineCrease.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = spineCrease;
  ctx.fillRect(x, y, 16, size);
  ctx.restore();

  // Crisp 1px sleeve border hairline
  ctx.strokeStyle = "rgba(242, 236, 225, 0.18)";
  ctx.lineWidth = 1;
  drawRoundedRectPath(ctx, x + 0.5, y + 0.5, size - 1, size - 1, 2);
  ctx.stroke();
}

function drawPressingChip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  maxWidth: number,
  disc: VinylDiscSpec,
  pressingLabel: string,
): number {
  const chipHeight = 36;
  ctx.font = `500 13px ${MONO_STACK}`;
  const labelText = pressingLabel.trim() || disc.label || "Vinyl Pressing";
  const measured = ctx.measureText(labelText)?.width ?? labelText.length * 8;
  const chipWidth = Math.min(maxWidth, Math.max(124, Math.ceil(measured) + 52));

  ctx.save();
  drawRoundedRectPath(ctx, x, y, chipWidth, chipHeight, 2);
  ctx.fillStyle = ROOM_SURFACE;
  ctx.fill();
  ctx.strokeStyle = "rgba(242, 236, 225, 0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Miniature circular dual-tone disc swatch
  const swCx = x + 19;
  const swCy = y + chipHeight * 0.5;
  const swR = 9;
  ctx.beginPath();
  ctx.arc(swCx, swCy, swR, 0, Math.PI * 2);
  ctx.fillStyle = disc.base || "#151619";
  ctx.fill();

  if (disc.secondary && disc.secondary !== disc.base) {
    ctx.beginPath();
    ctx.moveTo(swCx, swCy);
    ctx.arc(swCx, swCy, swR, -Math.PI * 0.25, Math.PI * 0.75);
    ctx.closePath();
    ctx.fillStyle = disc.secondary;
    ctx.fill();
  }

  ctx.beginPath();
  ctx.arc(swCx, swCy, 2.8, 0, Math.PI * 2);
  ctx.fillStyle = disc.labelColor || ROOM_BRASS;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(swCx, swCy, swR, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(242, 236, 225, 0.28)";
  ctx.lineWidth = 0.85;
  ctx.stroke();

  // Swatch label text (clipped safely inside chip)
  ctx.fillStyle = ROOM_INK;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const textMax = chipWidth - 46;
  const [line] = wrapTextLines(ctx, labelText, textMax, 1);
  ctx.fillText(line ?? labelText, x + 36, swCy + 0.5);
  ctx.restore();

  return chipHeight;
}

/**
 * Renders a 1200x630 listening-room collector postcard onto an offscreen HTMLCanvasElement.
 * Pure client-side Canvas 2D with zero network API calls and zero blur primitives.
 */
export async function renderVinylPostcardCanvas(
  opts: VinylPostcardOptions,
): Promise<HTMLCanvasElement> {
  if (typeof document === "undefined") {
    throw new Error("Vinyl postcard rendering requires a browser document.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = POSTCARD_WIDTH;
  canvas.height = POSTCARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not acquire 2D rendering context for vinyl postcard.");
  }

  const coverImg = await loadCoverImageSafe(opts.coverUrl);

  // 1. Rich cover-palette backdrop
  drawBackdrop(ctx, opts.palette);

  // 2. Crisp 1px brass frame inset 24px
  ctx.strokeStyle = "rgba(214, 160, 84, 0.44)";
  ctx.lineWidth = 1;
  ctx.strokeRect(24.5, 24.5, POSTCARD_WIDTH - 49, POSTCARD_HEIGHT - 49);

  // Subtle corner brass accents
  ctx.strokeStyle = ROOM_BRASS;
  ctx.lineWidth = 1.5;
  const cornerLen = 14;
  const corners: Array<[number, number, number, number]> = [
    [24.5, 24.5, 1, 1],
    [POSTCARD_WIDTH - 24.5, 24.5, -1, 1],
    [24.5, POSTCARD_HEIGHT - 24.5, 1, -1],
    [POSTCARD_WIDTH - 24.5, POSTCARD_HEIGHT - 24.5, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * cornerLen, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * cornerLen);
    ctx.stroke();
  }

  // 3. Procedural vinyl disc peeking right behind jacket
  const jacketX = 76;
  const jacketY = 131;
  const jacketSize = 368;
  const discR = 176;
  const discCx = jacketX + jacketSize + 60;
  const discCy = jacketY + jacketSize * 0.5;
  const seed = opts.discSeed || `postcard-${opts.releaseId ?? 0}-${opts.title}`;

  drawProceduralDisc(ctx, opts.disc, seed, discCx, discCy, discR, opts.sideLabel);

  // 4. Square album jacket cover (or geometric fallback)
  drawJacketCover(ctx, coverImg, jacketX, jacketY, jacketSize, opts.title, opts.palette);

  // 5. Editorial right column
  const colX = 720;
  const colW = 424;
  let cursorY = 104;

  // Eyebrow + optional edition stamp
  const siteTitle = (opts.siteTitle || "Vinyl Archive").trim().toUpperCase();
  ctx.fillStyle = ROOM_BRASS;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = `600 12px ${MONO_STACK}`;
  ctx.fillText(siteTitle, colX, cursorY);

  const editionStamp = (opts.editionStamp || "").trim();
  if (editionStamp) {
    ctx.font = `600 11px ${MONO_STACK}`;
    const stampW = Math.min(180, (ctx.measureText(editionStamp)?.width ?? editionStamp.length * 7) + 18);
    const pillX = colX + colW - stampW;
    const pillY = cursorY - 16;
    drawRoundedRectPath(ctx, pillX, pillY, stampW, 22, 2);
    ctx.fillStyle = "rgba(214, 160, 84, 0.12)";
    ctx.fill();
    ctx.strokeStyle = "rgba(214, 160, 84, 0.55)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = ROOM_BRASS;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(editionStamp, pillX + stampW * 0.5, pillY + 11.5);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  cursorY += 46;

  // Album Title (editorial Newsreader serif, auto-scaled for long titles)
  const titleText = opts.title.trim() || "Untitled Pressing";
  const titleSize = titleText.length > 44 ? 30 : titleText.length > 26 ? 36 : 42;
  const titleLineH = Math.round(titleSize * 1.16);
  ctx.fillStyle = ROOM_INK;
  ctx.font = `500 ${titleSize}px ${SERIF_STACK}`;
  const titleLines = wrapTextLines(ctx, titleText, colW, 3);
  for (const line of titleLines) {
    ctx.fillText(line, colX, cursorY);
    cursorY += titleLineH;
  }

  // Artist subtitle
  const artistText = formatArtistLine(opts.artists);
  if (artistText) {
    cursorY += 4;
    ctx.fillStyle = "#c8bdb0";
    ctx.font = `italic 400 22px ${SERIF_STACK}`;
    const artistLines = wrapTextLines(ctx, artistText, colW, 2);
    for (const line of artistLines) {
      ctx.fillText(line, colX, cursorY);
      cursorY += 29;
    }
  }

  // Year · Label · Catno metadata
  const metaParts: string[] = [];
  if (typeof opts.year === "number" && opts.year > 0) metaParts.push(String(opts.year));
  if (opts.label && opts.label.trim()) metaParts.push(opts.label.trim());
  if (opts.catno && opts.catno.trim()) metaParts.push(opts.catno.trim());
  if (metaParts.length > 0) {
    cursorY += 10;
    ctx.fillStyle = ROOM_MUTED;
    ctx.font = `400 13px ${MONO_STACK}`;
    const [metaLine] = wrapTextLines(ctx, metaParts.join(" · "), colW, 1);
    ctx.fillText(metaLine ?? metaParts.join(" · "), colX, cursorY);
    cursorY += 22;
  }

  // Hairline divider
  cursorY += 10;
  ctx.strokeStyle = "rgba(242, 236, 225, 0.14)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(colX, cursorY);
  ctx.lineTo(colX + colW, cursorY);
  ctx.stroke();

  // Pressing color swatch pill
  cursorY += 20;
  const pressingLabel = opts.pressingLabel || opts.disc.label;
  const chipH = drawPressingChip(ctx, colX, cursorY, colW, opts.disc, pressingLabel);
  cursorY += chipH + 16;

  // Optional "Now Spinning" footer block
  const nowSpinningLine = formatNowSpinning(opts.nowSpinning);
  const footerY = Math.max(cursorY + 12, POSTCARD_HEIGHT - 116);
  if (nowSpinningLine) {
    ctx.strokeStyle = "rgba(242, 236, 225, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(colX, footerY - 14);
    ctx.lineTo(colX + colW, footerY - 14);
    ctx.stroke();

    // Brass indicator dot + NOW SPINNING eyebrow
    ctx.fillStyle = ROOM_BRASS;
    ctx.beginPath();
    ctx.arc(colX + 4, footerY + 5, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = `600 10.5px ${MONO_STACK}`;
    ctx.fillText("NOW SPINNING", colX + 15, footerY + 9);

    ctx.fillStyle = ROOM_INK;
    ctx.font = `500 16px ${SANS_STACK}`;
    const [trackLine] = wrapTextLines(ctx, nowSpinningLine, colW, 1);
    ctx.fillText(trackLine ?? nowSpinningLine, colX, footerY + 34);
  } else {
    ctx.fillStyle = ROOM_DIM;
    ctx.font = `500 10.5px ${MONO_STACK}`;
    ctx.fillText("COLLECTOR POSTCARD · LISTENING ROOM", colX, POSTCARD_HEIGHT - 64);
  }

  return canvas;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, encoded] = dataUrl.split(",");
  const mimeMatch = header.match(/data:([^;]+)/);
  const mime = mimeMatch ? mimeMatch[1] : "image/png";
  const binStr = typeof atob === "function" ? atob(encoded || "") : "";
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Generates a client-side 1200x630 PNG Blob of the collector postcard.
 */
export async function renderVinylPostcardBlob(opts: VinylPostcardOptions): Promise<Blob> {
  const canvas = await renderVinylPostcardCanvas(opts);

  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), "image/png");
    });
    if (blob) return blob;
  }

  if (typeof canvas.toDataURL === "function") {
    return dataUrlToBlob(canvas.toDataURL("image/png"));
  }

  throw new Error("Browser canvas could not encode PNG postcard.");
}

/** Builds a clean filesystem-safe `.png` filename for a downloaded postcard. */
export function buildPostcardFilename(
  opts: Pick<VinylPostcardOptions, "title" | "artists" | "releaseId">,
): string {
  const artist = formatArtistLine(opts.artists);
  const raw = [artist, opts.title].filter(Boolean).join("-") || `release-${opts.releaseId ?? "vinyl"}`;
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `${slug || "vinyl-postcard"}-postcard.png`;
}

/**
 * Renders and downloads a 1200x630 collector postcard PNG in the browser.
 */
export async function downloadVinylPostcard(opts: VinylPostcardOptions): Promise<Blob> {
  const blob = await renderVinylPostcardBlob(opts);
  if (typeof document !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = buildPostcardFilename(opts);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      setTimeout(() => {
        if (typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(objectUrl);
        }
      }, 1000);
    }
  }
  return blob;
}
