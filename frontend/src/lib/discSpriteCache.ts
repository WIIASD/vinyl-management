import { renderStaticLiquidFrame } from "./liquidSim";
import type { VinylDiscSpec } from "./vinylPressing";
import {
  canRequestVinylTextureBitmap,
  requestVinylDiscTextureBitmap,
  requestVinylDiscTextureUrl,
  requestVinylGroovesOverlayBitmap,
  requestVinylGroovesOverlayUrl,
} from "./vinylTexture";

const SPRITE_SIZE = 128;
const CENTER = SPRITE_SIZE / 2;
const OUTER_R = 62;
const LABEL_R = OUTER_R * (46 / 129);
const SPINDLE_R = 2.8;
const MAX_UPGRADED_CACHE_ENTRIES = 600;

export type DiscSpriteSource = ImageBitmap | HTMLImageElement | HTMLCanvasElement;

type Sprite2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface DiscSpriteRequest {
  releaseId: number;
  discIdx: number;
  disc: VinylDiscSpec;
  coverSrc?: string | null;
  cacheKey?: string;
  fallbackKey?: string;
}

const upgradedCache = new Map<string, DiscSpriteSource>();
const fallbackCache = new Map<string, DiscSpriteSource>();
const startedKeys = new Set<string>();
const pendingListeners = new Map<string, Set<() => void>>();

let compositeOffscreen: OffscreenCanvas | null = null;
let compositeOffscreenCtx: OffscreenCanvasRenderingContext2D | null = null;
let liquidQueueRunning = false;
let cleanupTimer: ReturnType<typeof setTimeout> | null = null;
let cacheGeneration = 0;
const liquidQueue: Array<{ key: string; req: DiscSpriteRequest; gen: number }> = [];

function releaseSprite(sprite: DiscSpriteSource): void {
  if ("close" in sprite && typeof (sprite as { close?: unknown }).close === "function") {
    try {
      (sprite as ImageBitmap).close();
    } catch {
      // Ignore already-closed ImageBitmap
    }
    return;
  }
  if (typeof HTMLCanvasElement !== "undefined" && sprite instanceof HTMLCanvasElement) {
    sprite.width = 0;
    sprite.height = 0;
  }
}

function releaseCompositeOffscreen(): void {
  if (compositeOffscreen) {
    compositeOffscreen.width = 0;
    compositeOffscreen.height = 0;
    compositeOffscreen = null;
    compositeOffscreenCtx = null;
  }
}

function ensureCompositeOffscreen(): {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
} | null {
  if (typeof OffscreenCanvas === "undefined") return null;
  try {
    if (!compositeOffscreen) {
      compositeOffscreen = new OffscreenCanvas(SPRITE_SIZE, SPRITE_SIZE);
      if (typeof compositeOffscreen.transferToImageBitmap !== "function") {
        releaseCompositeOffscreen();
        return null;
      }
      compositeOffscreenCtx = compositeOffscreen.getContext("2d");
    } else if (
      compositeOffscreen.width !== SPRITE_SIZE ||
      compositeOffscreen.height !== SPRITE_SIZE
    ) {
      compositeOffscreen.width = SPRITE_SIZE;
      compositeOffscreen.height = SPRITE_SIZE;
      if (!compositeOffscreenCtx) {
        compositeOffscreenCtx = compositeOffscreen.getContext("2d");
      }
    }
    if (!compositeOffscreenCtx) {
      releaseCompositeOffscreen();
      return null;
    }
    return { canvas: compositeOffscreen, ctx: compositeOffscreenCtx };
  } catch {
    releaseCompositeOffscreen();
    return null;
  }
}

function revokeTempBlobUrl(url: string): void {
  if (!url.startsWith("blob:")) return;
  try {
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  } catch {
    // Ignore revoke errors
  }
}

export function buildDiscSpriteKey(req: DiscSpriteRequest): string {
  const d = req.disc;
  return [
    req.releaseId,
    req.discIdx,
    d.finish,
    d.base.toLowerCase(),
    d.secondary.toLowerCase(),
    (d.tertiary ?? "").toLowerCase(),
    d.labelColor.toLowerCase(),
    req.coverSrc ?? "",
  ].join("|");
}

export function buildDiscFallbackKey(disc: VinylDiscSpec): string {
  return [
    disc.finish,
    disc.base.toLowerCase(),
    disc.secondary.toLowerCase(),
    (disc.tertiary ?? "").toLowerCase(),
    disc.labelColor.toLowerCase(),
  ].join("|");
}

function createOffscreenCanvas(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_SIZE;
  canvas.height = SPRITE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  return { canvas, ctx };
}

function drawGrooveRings(ctx: Sprite2DContext): void {
  ctx.save();
  for (let r = LABEL_R + 4; r < OUTER_R - 2; r += 3.2) {
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, r, 0, Math.PI * 2);
    ctx.strokeStyle = r % 6.4 < 3.2 ? "rgba(0,0,0,0.2)" : "rgba(255,255,255,0.06)";
    ctx.lineWidth = 0.7;
    ctx.stroke();
  }
  ctx.restore();
}

function drawLabelAndRim(
  ctx: Sprite2DContext,
  labelColor: string,
  includeFullLabel = true,
): void {
  if (includeFullLabel) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, LABEL_R, 0, Math.PI * 2);
    ctx.fillStyle = labelColor || "#d6a054";
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.45)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Inner decorative groove ring on label
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, LABEL_R * 0.74, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(242,236,225,0.22)";
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.save();
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, 8.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(21,18,15,0.45)";
    ctx.fill();
    ctx.restore();
  }

  // Spindle hole
  ctx.save();
  ctx.beginPath();
  ctx.arc(CENTER, CENTER, SPINDLE_R, 0, Math.PI * 2);
  ctx.fillStyle = "#15120f";
  ctx.fill();
  ctx.strokeStyle = "rgba(242,236,225,0.3)";
  ctx.lineWidth = 0.6;
  ctx.stroke();

  // Crisp 1px outer rim ring
  ctx.beginPath();
  ctx.arc(CENTER, CENTER, OUTER_R, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(242,236,225,0.24)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function buildFallbackSprite(disc: VinylDiscSpec): HTMLCanvasElement | null {
  const built = createOffscreenCanvas();
  if (!built) return null;
  const { canvas, ctx } = built;

  ctx.save();
  ctx.beginPath();
  ctx.arc(CENTER, CENTER, OUTER_R, 0, Math.PI * 2);
  ctx.clip();

  // Base fill
  ctx.fillStyle = disc.base || "#221e1b";
  ctx.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);

  // Subtle finish hint so frame 1 is already expressive
  if (disc.finish === "split") {
    ctx.fillStyle = disc.secondary || disc.base;
    ctx.fillRect(CENTER, 0, CENTER, SPRITE_SIZE);
  } else if (disc.finish === "striped") {
    ctx.fillStyle = disc.secondary || disc.base;
    ctx.fillRect(0, SPRITE_SIZE * 0.34, SPRITE_SIZE, SPRITE_SIZE * 0.32);
    if (disc.tertiary) {
      ctx.fillStyle = disc.tertiary;
      ctx.fillRect(0, SPRITE_SIZE * 0.66, SPRITE_SIZE, SPRITE_SIZE * 0.34);
    }
  } else if (disc.finish === "splatter" || disc.finish === "swirl" || disc.finish === "galaxy") {
    const colorA = disc.secondary || "#f2ece1";
    const colorB = disc.tertiary || colorA;
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(CENTER, CENTER);
      ctx.arc(CENTER, CENTER, OUTER_R, ang, ang + 0.22);
      ctx.closePath();
      ctx.fillStyle = i % 2 === 0 ? colorA : colorB;
      ctx.globalAlpha = 0.55;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else if (disc.finish !== "black") {
    const grad = ctx.createRadialGradient(
      CENTER - 14,
      CENTER - 16,
      LABEL_R * 0.4,
      CENTER,
      CENTER,
      OUTER_R,
    );
    grad.addColorStop(0, disc.secondary || disc.base);
    grad.addColorStop(1, disc.base);
    ctx.fillStyle = grad;
    ctx.globalAlpha = disc.finish === "translucent" ? 0.85 : 0.72;
    ctx.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
    ctx.globalAlpha = 1;
  }

  // Diagonal warm overhead vinyl sheen band (zero blur)
  ctx.beginPath();
  ctx.moveTo(CENTER, CENTER);
  ctx.arc(CENTER, CENTER, OUTER_R, -2.55, -1.95);
  ctx.closePath();
  ctx.fillStyle = "rgba(255,255,255,0.12)";
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(CENTER, CENTER);
  ctx.arc(CENTER, CENTER, OUTER_R, 0.58, 1.18);
  ctx.closePath();
  ctx.fillStyle = "rgba(255,255,255,0.09)";
  ctx.fill();

  drawGrooveRings(ctx);
  ctx.restore();

  drawLabelAndRim(ctx, disc.labelColor, true);
  return canvas;
}

function finishUpgrade(key: string, sprite: DiscSpriteSource): void {
  const existing = upgradedCache.get(key);
  if (existing && existing !== sprite) {
    releaseSprite(existing);
    upgradedCache.delete(key);
  } else if (!existing && upgradedCache.size >= MAX_UPGRADED_CACHE_ENTRIES) {
    const oldestKey = upgradedCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestSprite = upgradedCache.get(oldestKey);
      if (oldestSprite) releaseSprite(oldestSprite);
      upgradedCache.delete(oldestKey);
      startedKeys.delete(oldestKey);
    }
  }
  upgradedCache.set(key, sprite);
  const listeners = pendingListeners.get(key);
  pendingListeners.delete(key);
  if (listeners) {
    listeners.forEach((cb) => cb());
  }
}

function compositeDiscTexture(
  texSource: DiscSpriteSource,
  groovesSource: DiscSpriteSource | null,
  labelColor: string,
): DiscSpriteSource | null {
  const drawInto = (ctx: Sprite2DContext, clearFirst: boolean) => {
    if (clearFirst && typeof ctx.clearRect === "function") {
      ctx.clearRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
    }
    ctx.save();
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, OUTER_R, 0, Math.PI * 2);
    ctx.clip();

    ctx.drawImage(
      texSource,
      CENTER - OUTER_R,
      CENTER - OUTER_R,
      OUTER_R * 2,
      OUTER_R * 2,
    );
    if (groovesSource) {
      ctx.drawImage(
        groovesSource,
        CENTER - OUTER_R,
        CENTER - OUTER_R,
        OUTER_R * 2,
        OUTER_R * 2,
      );
    }

    // Crisp warm sheen wedge for physical vinyl dimensionality (zero blur)
    ctx.beginPath();
    ctx.moveTo(CENTER, CENTER);
    ctx.arc(CENTER, CENTER, OUTER_R, -2.55, -1.98);
    ctx.closePath();
    ctx.fillStyle = "rgba(255,255,255,0.1)";
    ctx.fill();

    ctx.restore();
    drawLabelAndRim(ctx, labelColor, true);
  };

  const offscreen = ensureCompositeOffscreen();
  if (offscreen) {
    try {
      drawInto(offscreen.ctx, true);
      return offscreen.canvas.transferToImageBitmap();
    } catch {
      releaseCompositeOffscreen();
    }
  }

  const built = createOffscreenCanvas();
  if (!built) return null;
  drawInto(built.ctx, false);
  return built.canvas;
}

function addListener(key: string, onReady?: () => void): void {
  if (!onReady) return;
  let set = pendingListeners.get(key);
  if (!set) {
    set = new Set();
    pendingListeners.set(key, set);
  }
  set.add(onReady);
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image load failed"));
    img.src = url;
  });
}

function pumpLiquidQueue(): void {
  if (liquidQueueRunning) return;
  const next = liquidQueue.shift();
  if (!next) return;
  liquidQueueRunning = true;

  window.setTimeout(() => {
    try {
      if (next.gen !== cacheGeneration) return;
      const built = createOffscreenCanvas();
      if (built) {
        const { canvas, ctx } = built;
        const seed = `${next.req.releaseId}-${next.req.discIdx}`;
        ctx.save();
        ctx.beginPath();
        ctx.arc(CENTER, CENTER, OUTER_R, 0, Math.PI * 2);
        ctx.clip();
        ctx.translate(CENTER - OUTER_R, CENTER - OUTER_R);
        renderStaticLiquidFrame(ctx, OUTER_R * 2, seed, next.req.disc);
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.arc(CENTER, CENTER, OUTER_R, 0, Math.PI * 2);
        ctx.clip();
        drawGrooveRings(ctx);
        ctx.restore();

        drawLabelAndRim(ctx, next.req.disc.labelColor, true);
        if (next.gen !== cacheGeneration) {
          releaseSprite(canvas);
          return;
        }
        finishUpgrade(next.key, canvas);
      }
    } catch {
      pendingListeners.delete(next.key);
    } finally {
      liquidQueueRunning = false;
      if (liquidQueue.length > 0) {
        pumpLiquidQueue();
      }
    }
  }, 0);
}

function startAsyncUpgrade(key: string, req: DiscSpriteRequest): void {
  if (startedKeys.has(key) || upgradedCache.has(key)) return;
  startedKeys.add(key);
  const gen = cacheGeneration;

  if (req.disc.finish === "liquid") {
    liquidQueue.push({ key, req, gen });
    pumpLiquidQueue();
    return;
  }

  if (req.disc.finish === "picture") {
    const picSrc = req.coverSrc ?? null;
    if (!picSrc) return;
    // Display-only canvas (never calls toDataURL/getImageData), so omit crossOrigin
    // to render Discogs/CDN picture discs without CORS console errors.
    loadImage(picSrc)
      .then((img) => {
        if (gen !== cacheGeneration) return;
        const built = createOffscreenCanvas();
        if (!built) return;
        const { canvas, ctx } = built;

        ctx.save();
        ctx.beginPath();
        ctx.arc(CENTER, CENTER, OUTER_R, 0, Math.PI * 2);
        ctx.clip();

        // Center-crop image into square
        const iw = img.naturalWidth || img.width || 1;
        const ih = img.naturalHeight || img.height || 1;
        const side = Math.min(iw, ih);
        const sx = (iw - side) / 2;
        const sy = (ih - side) / 2;
        ctx.drawImage(
          img,
          sx,
          sy,
          side,
          side,
          CENTER - OUTER_R,
          CENTER - OUTER_R,
          OUTER_R * 2,
          OUTER_R * 2,
        );
        drawGrooveRings(ctx);
        ctx.restore();

        drawLabelAndRim(ctx, req.disc.labelColor, false);
        finishUpgrade(key, canvas);
      })
      .catch(() => {
        // Keep fast colored vinyl fallback sprite on CORS / network failure
        pendingListeners.delete(key);
      });
    return;
  }

  const seed = `${req.releaseId}-${req.discIdx}`;
  if (canRequestVinylTextureBitmap()) {
    Promise.all([
      requestVinylDiscTextureBitmap({
        disc: req.disc,
        seed,
        size: SPRITE_SIZE,
        mini: true,
        cache: false,
      }),
      requestVinylGroovesOverlayBitmap(SPRITE_SIZE),
    ])
      .then(([texSource, groovesSource]) => {
        try {
          if (!texSource || gen !== cacheGeneration) return;
          const sprite = compositeDiscTexture(texSource, groovesSource, req.disc.labelColor);
          if (!sprite) return;
          if (gen !== cacheGeneration) {
            releaseSprite(sprite);
            return;
          }
          finishUpgrade(key, sprite);
        } finally {
          // texSource was requested uncached (cache: false), so release it once composited.
          // groovesSource is cached/shared by vinylTexture.ts and must stay alive.
          if (texSource) {
            releaseSprite(texSource);
          }
        }
      })
      .catch(() => {
        pendingListeners.delete(key);
      });
    return;
  }

  Promise.all([
    requestVinylDiscTextureUrl({
      disc: req.disc,
      seed,
      size: SPRITE_SIZE,
      mini: true,
      cache: false,
    }),
    requestVinylGroovesOverlayUrl(SPRITE_SIZE),
  ])
    .then(async ([texUrl, groovesUrl]) => {
      if (!texUrl) return;
      try {
        if (gen !== cacheGeneration) return;
        const [texImg, groovesImg] = await Promise.all([
          loadImage(texUrl),
          groovesUrl ? loadImage(groovesUrl).catch(() => null) : Promise.resolve(null),
        ]);
        if (gen !== cacheGeneration) return;
        const sprite = compositeDiscTexture(texImg, groovesImg, req.disc.labelColor);
        if (!sprite) return;
        if (gen !== cacheGeneration) {
          releaseSprite(sprite);
          return;
        }
        finishUpgrade(key, sprite);
      } finally {
        revokeTempBlobUrl(texUrl);
      }
    })
    .catch(() => {
      pendingListeners.delete(key);
    });
}

export function getDiscSprite(
  req: DiscSpriteRequest,
  onSpriteReady?: () => void,
): DiscSpriteSource | null {
  const fallbackKey = req.fallbackKey ?? buildDiscFallbackKey(req.disc);
  const isPatternFree = req.disc.finish === "black" || req.disc.finish === "solid";
  const key = isPatternFree ? fallbackKey : (req.cacheKey ?? buildDiscSpriteKey(req));
  const upgraded = upgradedCache.get(key);
  if (upgraded) {
    // Refresh LRU order on hit
    upgradedCache.delete(key);
    upgradedCache.set(key, upgraded);
    return upgraded;
  }

  let fallback = fallbackCache.get(fallbackKey);
  if (!fallback) {
    fallback = buildFallbackSprite(req.disc) ?? undefined;
    if (fallback) {
      fallbackCache.set(fallbackKey, fallback);
    }
  }

  addListener(key, onSpriteReady);
  startAsyncUpgrade(key, req);
  return fallback ?? null;
}

export function cancelDiscSpriteCacheCleanup(): void {
  if (cleanupTimer !== null) {
    clearTimeout(cleanupTimer);
    cleanupTimer = null;
  }
}

export function scheduleDiscSpriteCacheCleanup(delayMs = 12_000): void {
  cancelDiscSpriteCacheCleanup();
  cleanupTimer = setTimeout(() => {
    cleanupTimer = null;
    clearDiscSpriteCache();
  }, delayMs);
}

export function clearDiscSpriteCache(): void {
  cancelDiscSpriteCacheCleanup();
  cacheGeneration += 1;
  for (const sprite of upgradedCache.values()) {
    releaseSprite(sprite);
  }
  for (const sprite of fallbackCache.values()) {
    releaseSprite(sprite);
  }
  releaseCompositeOffscreen();
  upgradedCache.clear();
  fallbackCache.clear();
  startedKeys.clear();
  pendingListeners.clear();
  liquidQueue.length = 0;
  liquidQueueRunning = false;
}
