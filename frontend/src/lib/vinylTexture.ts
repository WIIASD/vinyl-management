import type { FormatInfo, PressingOverrideRecord } from "../types";
import { MAX_STAGE_DISCS, resolveVinylPressing, type VinylDiscSpec } from "./vinylPressing";
import {
  DEFAULT_FULL_SIZE,
  DEFAULT_MINI_SIZE,
  normalizeTextureSize,
  renderDiscPixels,
  renderGroovesOverlayPixels,
  renderSheenOverlayPixels,
} from "./vinylTextureCore";

export interface VinylTextureOptions {
  disc: VinylDiscSpec;
  seed: string;
  size?: number;
  mini?: boolean;
  grooveless?: boolean;
  cache?: boolean;
}

export type TexturePriority = "high" | "low";
export type VinylTextureSource = ImageBitmap | HTMLCanvasElement;

const MAX_CACHE_ENTRIES = 240;
const MAX_LOW_QUEUE_DEPTH = 24;
const WARM_WORKER_COUNT = 1;
const EXCESS_WORKER_IDLE_TIMEOUT_MS = 60_000;

const discTextureCache = new Map<string, string>();
const groovesOverlayCache = new Map<string, string>();
const sheenOverlayCache = new Map<string, string>();
const discBitmapCache = new Map<string, VinylTextureSource>();
const groovesBitmapCache = new Map<string, VinylTextureSource>();
const sheenBitmapCache = new Map<string, VinylTextureSource>();

let cachedCanvasSupport: boolean | null = null;
let overlaysWarmed = false;

interface PendingJob {
  id: number;
  cacheKey: string;
  target: "disc" | "grooves" | "sheen";
  output: "url" | "bitmap";
  size: number;
  disc?: VinylDiscSpec;
  seed?: string;
  mini?: boolean;
  grooveless?: boolean;
  isDark?: boolean;
  priority: TexturePriority;
  cache: boolean;
  resolveUrl?: (url: string | null) => void;
  resolveBitmap?: (source: VinylTextureSource | null) => void;
}

interface WorkerSlot {
  worker: Worker;
  busyJob: PendingJob | null;
}

const workerSlots: WorkerSlot[] = [];
let idleShutdownTimer: ReturnType<typeof setTimeout> | null = null;
let pagehideRegistered = false;
let workersUnavailable = false;
let nextJobId = 1;
const highQueue: PendingJob[] = [];
const lowQueue: PendingJob[] = [];
const inFlight = new Map<string, Promise<string | null>>();
const inFlightBitmap = new Map<string, Promise<VinylTextureSource | null>>();

function cancelIdleShutdown(): void {
  if (idleShutdownTimer !== null) {
    clearTimeout(idleShutdownTimer);
    idleShutdownTimer = null;
  }
}

function terminateWorkerPool(): void {
  cancelIdleShutdown();
  for (const slot of workerSlots) {
    slot.busyJob = null;
    try {
      slot.worker.terminate();
    } catch {
      // Ignore worker termination errors
    }
  }
  workerSlots.length = 0;
}

function ensurePagehideListener(): void {
  if (
    pagehideRegistered ||
    typeof window === "undefined" ||
    typeof window.addEventListener !== "function"
  ) {
    return;
  }
  pagehideRegistered = true;
  window.addEventListener("pagehide", () => {
    terminateWorkerPool();
  });
}

function shedExcessWorkers(): void {
  if (workerSlots.length <= WARM_WORKER_COUNT) return;
  for (let i = workerSlots.length - 1; i >= WARM_WORKER_COUNT; i--) {
    const slot = workerSlots[i];
    if (slot.busyJob !== null) continue;
    try {
      slot.worker.terminate();
    } catch {
      // Ignore worker termination errors
    }
    workerSlots.splice(i, 1);
  }
}

function scheduleIdleShutdownIfIdle(): void {
  if (workerSlots.length <= WARM_WORKER_COUNT) return;
  if (highQueue.length > 0 || lowQueue.length > 0) return;
  if (workerSlots.some((slot) => slot.busyJob !== null)) return;
  if (idleShutdownTimer !== null) return;
  idleShutdownTimer = setTimeout(() => {
    idleShutdownTimer = null;
    if (
      highQueue.length === 0 &&
      lowQueue.length === 0 &&
      workerSlots.every((slot) => slot.busyJob === null)
    ) {
      shedExcessWorkers();
    }
  }, EXCESS_WORKER_IDLE_TIMEOUT_MS);
}

function getTargetCache(target: "disc" | "grooves" | "sheen"): Map<string, string> {
  if (target === "grooves") return groovesOverlayCache;
  if (target === "sheen") return sheenOverlayCache;
  return discTextureCache;
}

function getTargetBitmapCache(
  target: "disc" | "grooves" | "sheen",
): Map<string, VinylTextureSource> {
  if (target === "grooves") return groovesBitmapCache;
  if (target === "sheen") return sheenBitmapCache;
  return discBitmapCache;
}

function closeTextureSource(source: VinylTextureSource): void {
  if ("close" in source && typeof (source as { close?: unknown }).close === "function") {
    try {
      (source as ImageBitmap).close();
    } catch {
      // Ignore already-closed ImageBitmap
    }
    return;
  }
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) {
    source.width = 0;
    source.height = 0;
  }
}

function lruBitmapGet(
  cache: Map<string, VinylTextureSource>,
  key: string,
): VinylTextureSource | undefined {
  const hit = cache.get(key);
  if (hit === undefined) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function lruBitmapSet(
  cache: Map<string, VinylTextureSource>,
  key: string,
  value: VinylTextureSource,
): void {
  const existing = cache.get(key);
  if (existing !== undefined) {
    if (existing !== value) closeTextureSource(existing);
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestVal = cache.get(oldestKey);
      if (oldestVal !== undefined) closeTextureSource(oldestVal);
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function pixelsToCanvas(pixels: Uint8ClampedArray, size: number): HTMLCanvasElement | null {
  const built = createCanvas(size);
  if (!built) return null;
  const { canvas, ctx } = built;
  const img = ctx.createImageData(size, size);
  img.data.set(pixels);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function revokeBlobUrl(url: string): void {
  if (!url.startsWith("blob:")) return;
  try {
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  } catch {
    // Ignore revoke errors
  }
}

function lruGet(cache: Map<string, string>, key: string): string | undefined {
  const hit = cache.get(key);
  if (hit === undefined) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function lruSet(cache: Map<string, string>, key: string, value: string): void {
  const existing = cache.get(key);
  if (existing !== undefined) {
    if (existing !== value) revokeBlobUrl(existing);
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestVal = cache.get(oldestKey);
      if (oldestVal !== undefined) revokeBlobUrl(oldestVal);
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function createCanvas(size: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    if (!canvas || typeof canvas.getContext !== "function") return null;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function") return null;
    return { canvas, ctx };
  } catch {
    return null;
  }
}

function canvasToUrl(canvas: HTMLCanvasElement): string | null {
  try {
    if (typeof canvas.toDataURL !== "function") return null;
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

function pixelsToDataUrl(pixels: Uint8ClampedArray, size: number): string | null {
  const built = createCanvas(size);
  if (!built) return null;
  const { canvas, ctx } = built;
  try {
    const img = ctx.createImageData(size, size);
    img.data.set(pixels);
    ctx.putImageData(img, 0, 0);
    return canvasToUrl(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function canRenderCanvasTextures(): boolean {
  if (cachedCanvasSupport === true) return true;
  if (typeof document === "undefined") return false;
  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = document.createElement("canvas");
    if (!canvas || typeof canvas.getContext !== "function") return false;
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function") return false;
    cachedCanvasSupport = true;
    return true;
  } catch {
    return false;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

export function buildDiscTextureKey(opts: VinylTextureOptions): {
  key: string;
  size: number;
  mini: boolean;
} {
  const mini = Boolean(opts.mini);
  const size = normalizeTextureSize(opts.size, mini ? DEFAULT_MINI_SIZE : DEFAULT_FULL_SIZE);
  const { disc, seed } = opts;
  const baseKey = [
    disc.finish,
    disc.base.toLowerCase(),
    disc.secondary.toLowerCase(),
    (disc.tertiary ?? "").toLowerCase(),
    seed,
    size,
    mini ? 1 : 0,
  ].join("|");
  const key = opts.grooveless ? `${baseKey}|gl` : baseKey;
  return { key, size, mini };
}

export function buildGroovesOverlayKey(size?: number): { key: string; size: number } {
  const s = normalizeTextureSize(size, DEFAULT_FULL_SIZE);
  return { key: String(s), size: s };
}

export function buildSheenOverlayKey(
  isDark = true,
  size?: number,
): { key: string; size: number } {
  const s = normalizeTextureSize(size, DEFAULT_FULL_SIZE);
  return { key: `${isDark ? 1 : 0}|${s}`, size: s };
}

// ---------- 0.0ms Cache Peek Helpers ----------

export function peekVinylDiscTextureUrl(opts: VinylTextureOptions): string | null {
  const { key } = buildDiscTextureKey(opts);
  return lruGet(discTextureCache, key) ?? null;
}

export function peekVinylGroovesOverlayUrl(size?: number): string | null {
  const { key } = buildGroovesOverlayKey(size);
  return groovesOverlayCache.get(key) ?? null;
}

export function peekVinylSheenOverlayUrl(isDark = true, size?: number): string | null {
  const { key } = buildSheenOverlayKey(isDark, size);
  return sheenOverlayCache.get(key) ?? null;
}

// ---------- Synchronous Compatibility API (kept for tests & non-worker fallback) ----------

export function getVinylDiscTextureUrl(opts: VinylTextureOptions): string | null {
  const useCache = opts.cache !== false;
  const { key, size, mini } = buildDiscTextureKey(opts);
  if (useCache) {
    const cached = lruGet(discTextureCache, key);
    if (cached !== undefined) return cached;
  }
  const built = createCanvas(size);
  if (!built) return null;
  cachedCanvasSupport = true;

  let url: string | null = null;
  try {
    const pixels = renderDiscPixels({
      disc: opts.disc,
      seed: opts.seed,
      size,
      mini,
      grooveless: Boolean(opts.grooveless),
    });
    const img = built.ctx.createImageData(size, size);
    img.data.set(pixels);
    built.ctx.putImageData(img, 0, 0);
    url = canvasToUrl(built.canvas);
  } finally {
    built.canvas.width = 0;
    built.canvas.height = 0;
  }
  if (url !== null && useCache) lruSet(discTextureCache, key, url);
  return url;
}

export function getVinylGroovesOverlayUrl(size?: number): string | null {
  const { key, size: s } = buildGroovesOverlayKey(size);
  const cached = groovesOverlayCache.get(key);
  if (cached !== undefined) return cached;
  const built = createCanvas(s);
  if (!built) return null;
  cachedCanvasSupport = true;

  let url: string | null = null;
  try {
    const pixels = renderGroovesOverlayPixels(s);
    const img = built.ctx.createImageData(s, s);
    img.data.set(pixels);
    built.ctx.putImageData(img, 0, 0);
    url = canvasToUrl(built.canvas);
  } finally {
    built.canvas.width = 0;
    built.canvas.height = 0;
  }
  if (url !== null) groovesOverlayCache.set(key, url);
  return url;
}

export function getVinylSheenOverlayUrl(isDark = true, size?: number): string | null {
  const { key, size: s } = buildSheenOverlayKey(isDark, size);
  const cached = sheenOverlayCache.get(key);
  if (cached !== undefined) return cached;
  const built = createCanvas(s);
  if (!built) return null;
  cachedCanvasSupport = true;

  let url: string | null = null;
  try {
    const pixels = renderSheenOverlayPixels(isDark, s);
    const img = built.ctx.createImageData(s, s);
    img.data.set(pixels);
    built.ctx.putImageData(img, 0, 0);
    url = canvasToUrl(built.canvas);
  } finally {
    built.canvas.width = 0;
    built.canvas.height = 0;
  }
  if (url !== null) sheenOverlayCache.set(key, url);
  return url;
}

// ---------- Parallel Priority Web Worker Pool ----------

function completeUrlJob(job: PendingJob, url: string | null): void {
  if (job.cache) {
    const fullKey = `${job.target}:${job.cacheKey}`;
    if (url !== null) {
      const cache = getTargetCache(job.target);
      if (job.target === "disc") {
        lruSet(cache, job.cacheKey, url);
      } else {
        cache.set(job.cacheKey, url);
      }
    }
    inFlight.delete(fullKey);
  }
  job.resolveUrl?.(url);
}

function completeBitmapJob(job: PendingJob, source: VinylTextureSource | null): void {
  if (job.cache) {
    const fullKey = `${job.target}:${job.cacheKey}`;
    if (source !== null) {
      const cache = getTargetBitmapCache(job.target);
      if (job.target === "disc") {
        lruBitmapSet(cache, job.cacheKey, source);
      } else {
        const existing = cache.get(job.cacheKey);
        if (existing && existing !== source) closeTextureSource(existing);
        cache.set(job.cacheKey, source);
      }
    }
    inFlightBitmap.delete(fullKey);
  }
  job.resolveBitmap?.(source);
}

function handleWorkerMessage(slot: WorkerSlot, ev: MessageEvent): void {
  const job = slot.busyJob;
  const data = ev.data as {
    id: number;
    bitmap?: ImageBitmap;
    blob?: Blob;
    buffer?: ArrayBuffer;
    size?: number;
    error?: string;
  };
  if (!job) {
    if (data?.bitmap) closeTextureSource(data.bitmap);
    return;
  }
  slot.busyJob = null;

  if (job.output === "bitmap") {
    let source: VinylTextureSource | null = null;
    if (!data?.error) {
      if (data.bitmap) {
        source = data.bitmap;
      } else if (data.buffer && data.size) {
        source = pixelsToCanvas(new Uint8ClampedArray(data.buffer), data.size);
      }
    } else if (data.bitmap) {
      closeTextureSource(data.bitmap);
    }
    completeBitmapJob(job, source);
    pumpQueues();
    return;
  }

  let url: string | null = null;
  if (!data?.error) {
    if (data.blob && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      try {
        url = URL.createObjectURL(data.blob);
      } catch {
        url = null;
      }
    } else if (data.buffer && data.size) {
      url = pixelsToDataUrl(new Uint8ClampedArray(data.buffer), data.size);
    }
  }
  if (data?.bitmap) closeTextureSource(data.bitmap);
  completeUrlJob(job, url);
  pumpQueues();
}

function handleWorkerError(slot: WorkerSlot): void {
  const job = slot.busyJob;
  slot.busyJob = null;
  if (job) {
    // Graceful chunked main-thread fallback if worker runtime fails unexpectedly
    scheduleMainThreadFallback(job);
  }
  pumpQueues();
}

function getMaxPoolSize(): number {
  const concurrency =
    typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number"
      ? navigator.hardwareConcurrency
      : 4;
  return Math.min(4, Math.max(2, Math.floor(concurrency / 2)));
}

function spawnWorkersUpTo(targetCount: number): boolean {
  if (workersUnavailable) return false;
  if (typeof Worker === "undefined") {
    workersUnavailable = true;
    return false;
  }
  const desired = Math.min(getMaxPoolSize(), Math.max(WARM_WORKER_COUNT, targetCount));
  if (workerSlots.length >= desired) return true;

  try {
    while (workerSlots.length < desired) {
      const worker = new Worker(new URL("./vinylTexture.worker.ts", import.meta.url), {
        type: "module",
      });
      const slot: WorkerSlot = { worker, busyJob: null };
      worker.onmessage = (ev) => handleWorkerMessage(slot, ev);
      worker.onerror = () => handleWorkerError(slot);
      workerSlots.push(slot);
    }
    ensurePagehideListener();
    return true;
  } catch {
    if (workerSlots.length > 0) return true;
    workersUnavailable = true;
    return false;
  }
}

function ensureWorkerPool(priority: TexturePriority): boolean {
  if (workersUnavailable) return false;
  const maxPool = getMaxPoolSize();
  if (workerSlots.length === 0) {
    // Warm cold-boot low-priority work (shared overlays / hover prefetch) on 1 worker;
    // scale straight to the full pool for high-priority active views.
    return spawnWorkersUpTo(priority === "high" ? maxPool : WARM_WORKER_COUNT);
  }
  if (priority === "high" && workerSlots.length < maxPool) {
    const freeSlots = workerSlots.filter((slot) => slot.busyJob === null).length;
    if (freeSlots === 0) {
      return spawnWorkersUpTo(maxPool);
    }
  }
  return true;
}

function renderBitmapOnMainThread(job: PendingJob): VinylTextureSource | null {
  try {
    if (job.target === "disc" && job.disc) {
      const pixels = renderDiscPixels({
        disc: job.disc,
        seed: job.seed ?? "",
        size: job.size,
        mini: Boolean(job.mini),
        grooveless: Boolean(job.grooveless),
      });
      return pixelsToCanvas(pixels, job.size);
    }
    if (job.target === "grooves") {
      return pixelsToCanvas(renderGroovesOverlayPixels(job.size), job.size);
    }
    return pixelsToCanvas(renderSheenOverlayPixels(Boolean(job.isDark), job.size), job.size);
  } catch {
    return null;
  }
}

function scheduleMainThreadFallback(job: PendingJob): void {
  const run = () => {
    if (job.output === "bitmap") {
      completeBitmapJob(job, renderBitmapOnMainThread(job));
      return;
    }
    let url: string | null = null;
    try {
      if (job.target === "disc" && job.disc) {
        url = getVinylDiscTextureUrl({
          disc: job.disc,
          seed: job.seed ?? "",
          size: job.size,
          mini: job.mini,
          grooveless: Boolean(job.grooveless),
          cache: job.cache,
        });
      } else if (job.target === "grooves") {
        url = getVinylGroovesOverlayUrl(job.size);
      } else {
        url = getVinylSheenOverlayUrl(Boolean(job.isDark), job.size);
      }
    } catch {
      url = null;
    }
    completeUrlJob(job, url);
  };
  if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
    window.setTimeout(run, 0);
  } else {
    setTimeout(run, 0);
  }
}

function pumpQueues(): void {
  for (const slot of workerSlots) {
    if (slot.busyJob !== null) continue;
    const nextJob = highQueue.shift() ?? lowQueue.shift();
    if (!nextJob) break;
    cancelIdleShutdown();
    slot.busyJob = nextJob;
    slot.worker.postMessage({
      id: nextJob.id,
      kind: nextJob.target,
      format: nextJob.output === "bitmap" ? "bitmap" : "blob",
      size: nextJob.size,
      disc: nextJob.disc,
      seed: nextJob.seed,
      mini: nextJob.mini,
      grooveless: Boolean(nextJob.grooveless),
      isDark: nextJob.isDark,
    });
  }
  scheduleIdleShutdownIfIdle();
}

function enqueueJob(
  spec: Omit<PendingJob, "id" | "output" | "resolveUrl" | "resolveBitmap">,
): Promise<string | null> {
  if (spec.cache) {
    const cache = getTargetCache(spec.target);
    const hit = spec.target === "disc" ? lruGet(cache, spec.cacheKey) : cache.get(spec.cacheKey);
    if (hit !== undefined) return Promise.resolve(hit);
  }
  if (!canRenderCanvasTextures()) return Promise.resolve(null);

  const fullKey = `${spec.target}:${spec.cacheKey}`;
  if (spec.cache) {
    const existing = inFlight.get(fullKey);
    if (existing) {
      if (spec.priority === "high") {
        // Promote queued low-priority request straight to the front of highQueue
        const idx = lowQueue.findIndex(
          (j) => j.output === "url" && j.cache && `${j.target}:${j.cacheKey}` === fullKey,
        );
        if (idx !== -1) {
          const [promoted] = lowQueue.splice(idx, 1);
          promoted.priority = "high";
          highQueue.push(promoted);
          ensureWorkerPool("high");
          pumpQueues();
        }
      }
      return existing;
    }
  }

  let resolveFn!: (url: string | null) => void;
  const promise = new Promise<string | null>((resolve) => {
    resolveFn = resolve;
  });
  if (spec.cache) {
    inFlight.set(fullKey, promise);
  }

  const job: PendingJob = {
    ...spec,
    output: "url",
    id: nextJobId++,
    resolveUrl: resolveFn,
  };

  if (!ensureWorkerPool(job.priority)) {
    scheduleMainThreadFallback(job);
    return promise;
  }

  if (job.priority === "high") {
    highQueue.push(job);
  } else {
    lowQueue.push(job);
    while (lowQueue.length > MAX_LOW_QUEUE_DEPTH) {
      const dropped = lowQueue.shift();
      if (dropped) {
        if (dropped.cache) {
          if (dropped.output === "bitmap") {
            inFlightBitmap.delete(`${dropped.target}:${dropped.cacheKey}`);
          } else {
            inFlight.delete(`${dropped.target}:${dropped.cacheKey}`);
          }
        }
        dropped.resolveUrl?.(null);
        dropped.resolveBitmap?.(null);
      }
    }
  }
  pumpQueues();
  return promise;
}

function enqueueBitmapJob(
  spec: Omit<PendingJob, "id" | "output" | "resolveUrl" | "resolveBitmap">,
): Promise<VinylTextureSource | null> {
  if (spec.cache) {
    const cache = getTargetBitmapCache(spec.target);
    const hit =
      spec.target === "disc" ? lruBitmapGet(cache, spec.cacheKey) : cache.get(spec.cacheKey);
    if (hit !== undefined) return Promise.resolve(hit);
  }
  if (!canRenderCanvasTextures()) return Promise.resolve(null);

  const fullKey = `${spec.target}:${spec.cacheKey}`;
  if (spec.cache) {
    const existing = inFlightBitmap.get(fullKey);
    if (existing) {
      if (spec.priority === "high") {
        const idx = lowQueue.findIndex(
          (j) => j.output === "bitmap" && j.cache && `${j.target}:${j.cacheKey}` === fullKey,
        );
        if (idx !== -1) {
          const [promoted] = lowQueue.splice(idx, 1);
          promoted.priority = "high";
          highQueue.push(promoted);
          ensureWorkerPool("high");
          pumpQueues();
        }
      }
      return existing;
    }
  }

  let resolveFn!: (source: VinylTextureSource | null) => void;
  const promise = new Promise<VinylTextureSource | null>((resolve) => {
    resolveFn = resolve;
  });
  if (spec.cache) {
    inFlightBitmap.set(fullKey, promise);
  }

  const job: PendingJob = {
    ...spec,
    output: "bitmap",
    id: nextJobId++,
    resolveBitmap: resolveFn,
  };

  if (!ensureWorkerPool(job.priority)) {
    scheduleMainThreadFallback(job);
    return promise;
  }

  if (job.priority === "high") {
    highQueue.push(job);
  } else {
    lowQueue.push(job);
    while (lowQueue.length > MAX_LOW_QUEUE_DEPTH) {
      const dropped = lowQueue.shift();
      if (dropped) {
        if (dropped.cache) {
          if (dropped.output === "bitmap") {
            inFlightBitmap.delete(`${dropped.target}:${dropped.cacheKey}`);
          } else {
            inFlight.delete(`${dropped.target}:${dropped.cacheKey}`);
          }
        }
        dropped.resolveUrl?.(null);
        dropped.resolveBitmap?.(null);
      }
    }
  }
  pumpQueues();
  return promise;
}

export function canRequestVinylTextureBitmap(): boolean {
  if (workersUnavailable || typeof Worker === "undefined") return false;
  return (
    (typeof OffscreenCanvas !== "undefined" || typeof createImageBitmap === "function") &&
    canRenderCanvasTextures()
  );
}

export function requestVinylDiscTextureBitmap(
  opts: VinylTextureOptions,
  priority: TexturePriority = "high",
): Promise<VinylTextureSource | null> {
  const { key, size, mini } = buildDiscTextureKey(opts);
  return enqueueBitmapJob({
    target: "disc",
    cacheKey: key,
    size,
    disc: opts.disc,
    seed: opts.seed,
    mini,
    grooveless: Boolean(opts.grooveless),
    priority,
    cache: opts.cache !== false,
  });
}

export function requestVinylGroovesOverlayBitmap(
  size?: number,
  priority: TexturePriority = "high",
): Promise<VinylTextureSource | null> {
  const { key, size: s } = buildGroovesOverlayKey(size);
  return enqueueBitmapJob({
    target: "grooves",
    cacheKey: key,
    size: s,
    priority,
    cache: true,
  });
}

export function requestVinylDiscTextureUrl(
  opts: VinylTextureOptions,
  priority: TexturePriority = "high",
): Promise<string | null> {
  const { key, size, mini } = buildDiscTextureKey(opts);
  return enqueueJob({
    target: "disc",
    cacheKey: key,
    size,
    disc: opts.disc,
    seed: opts.seed,
    mini,
    grooveless: Boolean(opts.grooveless),
    priority,
    cache: opts.cache !== false,
  });
}

export function requestVinylGroovesOverlayUrl(
  size?: number,
  priority: TexturePriority = "high",
): Promise<string | null> {
  const { key, size: s } = buildGroovesOverlayKey(size);
  return enqueueJob({
    target: "grooves",
    cacheKey: key,
    size: s,
    priority,
    cache: true,
  });
}

export function requestVinylSheenOverlayUrl(
  isDark = true,
  size?: number,
  priority: TexturePriority = "high",
): Promise<string | null> {
  const { key, size: s } = buildSheenOverlayKey(isDark, size);
  return enqueueJob({
    target: "sheen",
    cacheKey: key,
    size: s,
    isDark,
    priority,
    cache: true,
  });
}

export function warmSharedVinylOverlays(): void {
  if (overlaysWarmed || !canRenderCanvasTextures()) return;
  overlaysWarmed = true;
  void requestVinylSheenOverlayUrl(true, DEFAULT_FULL_SIZE, "low");
  void requestVinylSheenOverlayUrl(true, DEFAULT_MINI_SIZE, "low");
  void requestVinylSheenOverlayUrl(false, DEFAULT_FULL_SIZE, "low");
  void requestVinylGroovesOverlayUrl(DEFAULT_FULL_SIZE, "low");
}

export function prefetchReleaseVinylTextures(
  formats: FormatInfo[],
  override?: PressingOverrideRecord | null,
  releaseId?: number,
): void {
  if (!canRenderCanvasTextures() || releaseId === undefined) return;
  const spec = resolveVinylPressing(formats, override);
  spec.discs.slice(0, MAX_STAGE_DISCS).forEach((disc, idx) => {
    if (disc.finish === "liquid" || disc.finish === "picture") return;
    const seed = `${releaseId}-${idx}`;
    void requestVinylDiscTextureUrl({ disc, seed, mini: false }, "low");
    void requestVinylDiscTextureUrl({ disc, seed, mini: true }, "low");
  });
}

export function clearVinylTextureCache(): void {
  terminateWorkerPool();
  for (const url of discTextureCache.values()) revokeBlobUrl(url);
  for (const url of groovesOverlayCache.values()) revokeBlobUrl(url);
  for (const url of sheenOverlayCache.values()) revokeBlobUrl(url);
  for (const src of discBitmapCache.values()) closeTextureSource(src);
  for (const src of groovesBitmapCache.values()) closeTextureSource(src);
  for (const src of sheenBitmapCache.values()) closeTextureSource(src);
  discTextureCache.clear();
  groovesOverlayCache.clear();
  sheenOverlayCache.clear();
  discBitmapCache.clear();
  groovesBitmapCache.clear();
  sheenBitmapCache.clear();
  highQueue.length = 0;
  lowQueue.length = 0;
  inFlight.clear();
  inFlightBitmap.clear();
  cachedCanvasSupport = null;
  overlaysWarmed = false;
  workersUnavailable = false;
}
