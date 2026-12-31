// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import vinylTextureSource from "../lib/vinylTexture.ts?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import vinylTextureCoreSource from "../lib/vinylTextureCore.ts?raw";
// @ts-expect-error Vite raw import provides source text in Vitest without @types/node
import vinylTextureWorkerSource from "../lib/vinylTexture.worker.ts?raw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GLOW_COLORS, MAX_STAGE_DISCS, type VinylDiscSpec } from "../lib/vinylPressing";
import {
  buildDiscTextureKey,
  canRequestVinylTextureBitmap,
  clearVinylTextureCache,
  getVinylDiscTextureUrl,
  getVinylGroovesOverlayUrl,
  getVinylSheenOverlayUrl,
  peekVinylDiscTextureUrl,
  prefetchReleaseVinylTextures,
  requestVinylDiscTextureBitmap,
  requestVinylDiscTextureUrl,
  requestVinylGroovesOverlayBitmap,
  warmSharedVinylOverlays,
} from "../lib/vinylTexture";
import { renderDiscPixels } from "../lib/vinylTextureCore";

interface MockCanvasRecord {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  digest: string;
}

function hashBytes(bytes: Uint8ClampedArray): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i += 4) {
    h1 ^= bytes[i] ^ (bytes[i + 1] << 8) ^ (bytes[i + 2] << 16) ^ (bytes[i + 3] << 24);
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ bytes[i + 3] ^ (i & 0xff), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`;
}

function installMockCanvas2D() {
  const created: MockCanvasRecord[] = [];
  const spy = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(function (this: HTMLCanvasElement, kind: string) {
      if (kind !== "2d") return null;
      let stored = new Uint8ClampedArray(this.width * this.height * 4);
      const record: MockCanvasRecord = {
        width: this.width,
        height: this.height,
        pixels: stored,
        digest: "",
      };
      created.push(record);
      return {
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
        putImageData: (img: ImageData) => {
          stored = new Uint8ClampedArray(img.data);
          record.pixels = stored;
          record.digest = hashBytes(stored);
        },
      } as unknown as CanvasRenderingContext2D;
    });

  const toDataUrlSpy = vi
    .spyOn(HTMLCanvasElement.prototype, "toDataURL")
    .mockImplementation(function (this: HTMLCanvasElement) {
      const rec = created[created.length - 1];
      return `data:image/png;base64,mock-${rec.width}x${rec.height}-${rec.digest}`;
    });

  return { created, spy, toDataUrlSpy };
}

const ALL_FINISHES: VinylDiscSpec[] = [
  { label: "Black", finish: "black", base: "#151619", secondary: "#2a2d33", labelColor: "#c89648" },
  { label: "Solid", finish: "solid", base: "#a82d31", secondary: "#dc625e", labelColor: "#d4b47c" },
  { label: "Clear", finish: "translucent", base: "#c4c9cf", secondary: "#f0f2f5", labelColor: "#8eaec9" },
  { label: "Glow", finish: "glow", ...DEFAULT_GLOW_COLORS, labelColor: "#d4b47c" },
  { label: "Splatter", finish: "splatter", base: "#c4c9cf", secondary: "#17181c", tertiary: "#a82d31", labelColor: "#c98e7c" },
  { label: "Swirl", finish: "swirl", base: "#dcd4c4", secondary: "#5a6069", tertiary: "#2a7c8c", labelColor: "#9cb89c" },
  { label: "Striped", finish: "striped", base: "#cf6c2b", secondary: "#244a8c", tertiary: "#f7f3eb", labelColor: "#cfad76" },
  { label: "Smoke", finish: "smoke", base: "#c4c9cf", secondary: "#1c2026", tertiary: "#5b626e", labelColor: "#9eb8ae" },
  { label: "Split", finish: "split", base: "#17181c", secondary: "#c4c9cf", labelColor: "#c9a4c4" },
  { label: "Metallic", finish: "metallic", base: "#9aa2ad", secondary: "#f0f2f5", labelColor: "#d6c496" },
  { label: "Galaxy", finish: "galaxy", base: "#242830", secondary: "#5c3480", tertiary: "#4ea4d6", labelColor: "#8eaec9" },
  { label: "Liquid", finish: "liquid", base: "#c4c9cf", secondary: "#2d5f94", tertiary: "#72a8db", labelColor: "#d4b47c" },
  { label: "Picture Disc", finish: "picture", base: "#d8d4cc", secondary: "#23252b", labelColor: "#c89648" },
];

describe("vinylTexture", () => {
  beforeEach(() => {
    clearVinylTextureCache();
  });

  afterEach(() => {
    clearVinylTextureCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns null cleanly when Canvas 2D is unavailable (jsdom default)", () => {
    const spy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(null);

    expect(
      getVinylDiscTextureUrl({
        disc: ALL_FINISHES[0],
        seed: "no-canvas-seed",
      }),
    ).toBeNull();
    expect(getVinylGroovesOverlayUrl()).toBeNull();
    expect(getVinylSheenOverlayUrl(true)).toBeNull();
    expect(getVinylSheenOverlayUrl(false)).toBeNull();
    expect(spy).toHaveBeenCalled();
  });

  it("is deterministic for identical disc + seed inputs across all finishes", () => {
    installMockCanvas2D();

    for (const disc of ALL_FINISHES) {
      const a = getVinylDiscTextureUrl({ disc, seed: "release-42-disc-0", size: 96 });
      clearVinylTextureCache();
      const b = getVinylDiscTextureUrl({ disc, seed: "release-42-disc-0", size: 96 });

      expect(a).toBeTruthy();
      expect(a).toBe(b);
    }
  });

  it("varies procedurally across different seeds for patterned finishes", () => {
    installMockCanvas2D();
    const seededFinishes = ALL_FINISHES.filter((d) =>
      ["glow", "smoke", "splatter", "swirl", "galaxy", "split", "striped", "metallic", "liquid"].includes(
        d.finish,
      ),
    );

    for (const disc of seededFinishes) {
      const s1 = getVinylDiscTextureUrl({ disc, seed: "seed-alpha", size: 96 });
      const s2 = getVinylDiscTextureUrl({ disc, seed: "seed-beta", size: 96 });
      expect(s1).toBeTruthy();
      expect(s2).toBeTruthy();
      expect(s1).not.toBe(s2);
    }
  });

  it("lights the green phosphor and rim without filling the label hole", () => {
    const { created } = installMockCanvas2D();
    const disc = ALL_FINISHES.find((d) => d.finish === "glow")!;
    getVinylDiscTextureUrl({ disc, seed: "glowing", size: 256 });
    const { pixels } = created[0];
    const center = (128 * 256 + 128) * 4;
    const body = center + 80 * 4;
    const rim = center + 125 * 4;
    expect(pixels[center + 3]).toBe(0);
    expect(pixels[body + 1]).toBeGreaterThan(205);
    expect(pixels[body + 1]).toBeGreaterThan(Math.max(pixels[body], pixels[body + 2]) + 20);
    expect(pixels[rim]).toBeGreaterThan(pixels[body] + 35);
    expect(pixels[rim + 3]).toBe(255);
  });

  it("produces translucent alpha ranges on clear/smoke/galaxy/liquid and clean center label holes", () => {
    const { created } = installMockCanvas2D();

    const avgAlphaAt = (pixels: Uint8ClampedArray, size: number, rNorm: number): number => {
      const half = size * 0.5;
      let sum = 0;
      let count = 0;
      for (let i = 0; i < 16; i++) {
        const ang = (i / 16) * Math.PI * 2;
        const x = Math.round(half + Math.cos(ang) * rNorm * half);
        const y = Math.round(half + Math.sin(ang) * rNorm * half);
        sum += pixels[(y * size + x) * 4 + 3] / 255;
        count++;
      }
      return sum / count;
    };

    const translucent = ALL_FINISHES.find((d) => d.finish === "translucent")!;
    getVinylDiscTextureUrl({ disc: translucent, seed: "alpha-check", size: 128 });
    const tRec = created[created.length - 1];
    expect(avgAlphaAt(tRec.pixels, 128, 0.7)).toBeGreaterThan(0.5);
    expect(avgAlphaAt(tRec.pixels, 128, 0.7)).toBeLessThan(0.8);
    expect(avgAlphaAt(tRec.pixels, 128, 0.15)).toBe(0);

    // Tinted translucent discs retain strong chromatic hue (not pale grey clear)
    const tintedCases: Array<{ spec: VinylDiscSpec; check: (r: number, g: number, b: number) => boolean }> = [
      {
        spec: { label: "Clear Purple", finish: "translucent", base: "#5c3480", secondary: "#a675cc", labelColor: "#d4b47c" },
        check: (r, g, b) => b > g + 35 && r > g + 15,
      },
      {
        spec: { label: "Clear Green", finish: "translucent", base: "#2d6e45", secondary: "#6cb582", labelColor: "#d4b47c" },
        check: (r, g, b) => g > r + 35 && g > b + 15,
      },
      {
        spec: { label: "Transparent Red", finish: "translucent", base: "#a82d31", secondary: "#dc625e", labelColor: "#d4b47c" },
        check: (r, g, b) => r > g + 60 && r > b + 60,
      },
    ];
    for (const { spec, check } of tintedCases) {
      getVinylDiscTextureUrl({ disc: spec, seed: `tint-${spec.label}`, size: 128 });
      const rec = created[created.length - 1];
      const idx = (64 * 128 + 108) * 4;
      expect(check(rec.pixels[idx], rec.pixels[idx + 1], rec.pixels[idx + 2]), spec.label).toBe(true);
      expect(rec.pixels[idx + 3] / 255, spec.label).toBeGreaterThan(0.65);
      expect(rec.pixels[idx + 3] / 255, spec.label).toBeLessThan(0.95);
    }

    const smoke = ALL_FINISHES.find((d) => d.finish === "smoke")!;
    getVinylDiscTextureUrl({ disc: smoke, seed: "smoke-alpha", size: 128 });
    const sRec = created[created.length - 1];
    expect(avgAlphaAt(sRec.pixels, 128, 0.68)).toBeGreaterThan(0.65);
    expect(avgAlphaAt(sRec.pixels, 128, 0.68)).toBeLessThan(0.95);

    const galaxy = ALL_FINISHES.find((d) => d.finish === "galaxy")!;
    getVinylDiscTextureUrl({ disc: galaxy, seed: "galaxy-alpha", size: 128 });
    const gRec = created[created.length - 1];
    expect(avgAlphaAt(gRec.pixels, 128, 0.68)).toBeGreaterThan(0.7);
    expect(avgAlphaAt(gRec.pixels, 128, 0.68)).toBeLessThan(0.96);

    const black = ALL_FINISHES.find((d) => d.finish === "black")!;
    getVinylDiscTextureUrl({ disc: black, seed: "black-alpha", size: 128 });
    const bRec = created[created.length - 1];
    expect(avgAlphaAt(bRec.pixels, 128, 0.7)).toBeGreaterThan(0.99);
    expect(avgAlphaAt(bRec.pixels, 128, 0.12)).toBe(0);
  });

  it("caches hits and enforces 240-entry LRU eviction", () => {
    const { created } = installMockCanvas2D();
    const disc = ALL_FINISHES[1];

    const first = getVinylDiscTextureUrl({ disc, seed: "lru-0", size: 64 });
    expect(created.length).toBe(1);
    const second = getVinylDiscTextureUrl({ disc, seed: "lru-0", size: 64 });
    expect(second).toBe(first);
    expect(created.length).toBe(1);

    // Fill cache to 240 entries (lru-0 is already MRU, lru-1..lru-239)
    for (let i = 1; i < 240; i++) {
      getVinylDiscTextureUrl({ disc, seed: `lru-${i}`, size: 64 });
    }
    expect(created.length).toBe(240);

    // Touch lru-0 so it becomes MRU; lru-1 should now be evicted first
    getVinylDiscTextureUrl({ disc, seed: "lru-0", size: 64 });
    expect(created.length).toBe(240);

    // Insert entry #241 -> evicts lru-1
    getVinylDiscTextureUrl({ disc, seed: "lru-240", size: 64 });
    expect(created.length).toBe(241);

    // lru-0 must still hit cache
    getVinylDiscTextureUrl({ disc, seed: "lru-0", size: 64 });
    expect(created.length).toBe(241);

    // lru-1 must re-render
    getVinylDiscTextureUrl({ disc, seed: "lru-1", size: 64 });
    expect(created.length).toBe(242);

    // clearVinylTextureCache resets everything
    clearVinylTextureCache();
    getVinylDiscTextureUrl({ disc, seed: "lru-0", size: 64 });
    expect(created.length).toBe(243);
  });

  it("renders and caches grooves and dark/light sheen overlays with transparent label centers", () => {
    const { created } = installMockCanvas2D();

    const g1 = getVinylGroovesOverlayUrl(96);
    const g2 = getVinylGroovesOverlayUrl(96);
    expect(g1).toBeTruthy();
    expect(g1).toBe(g2);
    const gRec = created[0];
    expect(gRec.pixels[(48 * 96 + 48) * 4 + 3]).toBe(0);

    const sd1 = getVinylSheenOverlayUrl(true, 96);
    const sd2 = getVinylSheenOverlayUrl(true, 96);
    const sl1 = getVinylSheenOverlayUrl(false, 96);
    expect(sd1).toBeTruthy();
    expect(sd1).toBe(sd2);
    expect(sl1).toBeTruthy();
    expect(sd1).not.toBe(sl1);
    const sRec = created[1];
    expect(sRec.pixels[(48 * 96 + 48) * 4 + 3]).toBe(0);
    expect(created.length).toBe(3);
  });

  it("supports zero-cost cache peeks and deduplicates async texture requests", async () => {
    installMockCanvas2D();
    const disc = ALL_FINISHES[1];
    expect(peekVinylDiscTextureUrl({ disc, seed: "async-1", size: 64 })).toBeNull();

    // Without Worker in jsdom, falls back cleanly via setTimeout chunked renderer and deduplicates
    const [u1, u2] = await Promise.all([
      requestVinylDiscTextureUrl({ disc, seed: "async-1", size: 64 }, "high"),
      requestVinylDiscTextureUrl({ disc, seed: "async-1", size: 64 }, "low"),
    ]);
    expect(u1).toBeTruthy();
    expect(u1).toBe(u2);
    expect(peekVinylDiscTextureUrl({ disc, seed: "async-1", size: 64 })).toBe(u1);

    clearVinylTextureCache();
    expect(peekVinylDiscTextureUrl({ disc, seed: "async-1", size: 64 })).toBeNull();
  });

  it("bypasses discTextureCache when cache is false and zeroes temporary canvases", async () => {
    const { created } = installMockCanvas2D();
    const origCreate = document.createElement.bind(document);
    const createdEls: HTMLCanvasElement[] = [];
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "canvas") {
        createdEls.push(el as HTMLCanvasElement);
      }
      return el;
    });
    const disc = ALL_FINISHES[1];

    const u = await requestVinylDiscTextureUrl(
      { disc, seed: "uncached-1", size: 64, cache: false },
      "high",
    );
    expect(u).toBeTruthy();
    expect(peekVinylDiscTextureUrl({ disc, seed: "uncached-1", size: 64 })).toBeNull();
    // 1x1 support probe canvas + 64x64 texture render canvas
    expect(created.filter((c) => c.width === 64).length).toBe(1);
    expect(createdEls.every((el) => el.width === 0 && el.height === 0)).toBe(true);

    const uSync = getVinylDiscTextureUrl({ disc, seed: "uncached-2", size: 64, cache: false });
    expect(uSync).toBeTruthy();
    expect(peekVinylDiscTextureUrl({ disc, seed: "uncached-2", size: 64 })).toBeNull();
    expect(created.filter((c) => c.width === 64).length).toBe(2);
    expect(createdEls.every((el) => el.width === 0 && el.height === 0)).toBe(true);
  });

  it("contains zero blur APIs, zero backdrop-filter, and zero private paths/hosts across core and worker", () => {
    for (const [label, raw] of [
      ["vinylTexture.ts", vinylTextureSource],
      ["vinylTextureCore.ts", vinylTextureCoreSource],
      ["vinylTexture.worker.ts", vinylTextureWorkerSource],
    ] as const) {
      const src = String(raw);
      expect(src, label).not.toMatch(/blur\s*\(/i);
      expect(src, label).not.toMatch(/backdrop-filter/i);
      expect(src, label).not.toMatch(/ctx\.filter/i);
      expect(src, label).not.toMatch(/shadowBlur/i);
      expect(src, label).not.toMatch(/192\.168\.|\.secrets|\/home\//i);
    }
    expect(String(vinylTextureCoreSource)).not.toMatch(/\bdocument\b|\bwindow\b|HTMLCanvasElement/);
  });

  it("distinguishes grooveless cache keys and renders smooth ungrooved pixels cleanly", () => {
    const disc = ALL_FINISHES[1];
    const normal = buildDiscTextureKey({ disc, seed: "gl-test", size: 96 });
    const grooveless = buildDiscTextureKey({ disc, seed: "gl-test", size: 96, grooveless: true });
    expect(normal.key.endsWith("|gl")).toBe(false);
    expect(grooveless.key).toBe(`${normal.key}|gl`);

    const pxNormal = renderDiscPixels({ disc, seed: "gl-test", size: 96, mini: false });
    const pxGrooveless = renderDiscPixels({
      disc,
      seed: "gl-test",
      size: 96,
      mini: false,
      grooveless: true,
    });
    expect(pxGrooveless.length).toBe(96 * 96 * 4);
    expect(hashBytes(pxGrooveless)).not.toBe(hashBytes(pxNormal));
  });

  it("sheds excess workers after 60s idle, keeps 1 warm worker for reuse, and terminates all on clear or pagehide", async () => {
    vi.useFakeTimers();
    installMockCanvas2D();

    interface PostedMessage {
      id: number;
      size: number;
    }

    const mockWorkers: Array<{
      posted: PostedMessage[];
      terminate: ReturnType<typeof vi.fn>;
      onmessage: ((ev: MessageEvent) => void) | null;
      onerror: ((ev: Event) => void) | null;
      respondAll: () => void;
    }> = [];

    class MockWorker {
      posted: PostedMessage[] = [];
      terminate = vi.fn();
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;

      constructor(_url: string | URL, _opts?: WorkerOptions) {
        mockWorkers.push(this);
      }

      postMessage(msg: PostedMessage): void {
        this.posted.push(msg);
      }

      respondAll(): void {
        while (this.posted.length > 0) {
          const msg = this.posted.shift()!;
          const buffer = new Uint8ClampedArray(msg.size * msg.size * 4).buffer;
          this.onmessage?.({
            data: { id: msg.id, buffer, size: msg.size },
          } as MessageEvent);
        }
      }
    }

    vi.stubGlobal("Worker", MockWorker);
    const addListenerSpy = vi.spyOn(window, "addEventListener");
    const disc = ALL_FINISHES[1];

    // Spawn pool and saturate all slots
    const batch1 = [
      requestVinylDiscTextureUrl({ disc, seed: "pool-1", size: 4 }, "high"),
      requestVinylDiscTextureUrl({ disc, seed: "pool-2", size: 4 }, "high"),
      requestVinylDiscTextureUrl({ disc, seed: "pool-3", size: 4 }, "high"),
      requestVinylDiscTextureUrl({ disc, seed: "pool-4", size: 4 }, "high"),
    ];
    const initialCount = mockWorkers.length;
    expect(initialCount).toBeGreaterThanOrEqual(2);
    expect(
      addListenerSpy.mock.calls.filter(([event]) => event === "pagehide").length,
    ).toBeLessThanOrEqual(1);

    for (const w of mockWorkers) w.respondAll();
    const batch1Results = await Promise.all(batch1);
    expect(batch1Results.every(Boolean)).toBe(true);

    // Past the old 15s timeout and just before 60s, no worker should be terminated
    vi.advanceTimersByTime(15_000);
    expect(mockWorkers.every((w) => w.terminate.mock.calls.length === 0)).toBe(true);

    // Activity before 60s resets the idle timer
    vi.advanceTimersByTime(20_000);
    const midReq = requestVinylDiscTextureUrl({ disc, seed: "pool-mid", size: 4 }, "high");
    mockWorkers[0].respondAll();
    expect(await midReq).toBeTruthy();

    vi.advanceTimersByTime(59_999);
    expect(mockWorkers.every((w) => w.terminate.mock.calls.length === 0)).toBe(true);

    // At 60s idle, excess workers are shed while slot 0 remains warm
    vi.advanceTimersByTime(1);
    expect(mockWorkers[0].terminate).not.toHaveBeenCalled();
    for (let i = 1; i < initialCount; i++) {
      expect(mockWorkers[i].terminate).toHaveBeenCalledTimes(1);
    }

    // Subsequent request after >60s idle reuses the warm worker with 0 new Worker calls
    vi.advanceTimersByTime(10_000);
    const warmReq = requestVinylDiscTextureUrl({ disc, seed: "pool-warm", size: 4 }, "high");
    expect(mockWorkers.length).toBe(initialCount);
    expect(mockWorkers[0].posted.length).toBe(1);
    mockWorkers[0].respondAll();
    expect(await warmReq).toBeTruthy();

    // clearVinylTextureCache terminates all remaining workers including the warm slot
    clearVinylTextureCache();
    expect(mockWorkers[0].terminate).toHaveBeenCalledTimes(1);

    // Respawning after cache clear does not register duplicate pagehide listeners
    const respawnReq = requestVinylDiscTextureUrl({ disc, seed: "pool-respawn", size: 4 }, "high");
    expect(mockWorkers.length).toBe(initialCount * 2);
    expect(
      addListenerSpy.mock.calls.filter(([event]) => event === "pagehide").length,
    ).toBeLessThanOrEqual(1);
    const respawnWarm = mockWorkers[initialCount];
    respawnWarm.respondAll();
    expect(await respawnReq).toBeTruthy();

    // pagehide terminates the entire pool
    window.dispatchEvent(new Event("pagehide"));
    for (let i = initialCount; i < mockWorkers.length; i++) {
      expect(mockWorkers[i].terminate).toHaveBeenCalledTimes(1);
    }
  });

  it("supports zero-copy ImageBitmap worker requests, caches grooves bitmaps, and closes bitmaps on clear", async () => {
    installMockCanvas2D();
    const createObjectUrlSpy = vi.fn(() => "blob:should-not-be-called");
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });

    interface BitmapWorkerMsg {
      id: number;
      kind: string;
      format?: string;
      size: number;
    }

    const createdBitmaps: Array<{ width: number; height: number; close: ReturnType<typeof vi.fn> }> =
      [];
    const postedMsgs: BitmapWorkerMsg[] = [];
    const mockWorkers: Array<{
      terminate: ReturnType<typeof vi.fn>;
      onmessage: ((ev: MessageEvent) => void) | null;
      onerror: ((ev: Event) => void) | null;
    }> = [];

    class MockBitmapWorker {
      terminate = vi.fn();
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;

      constructor(_url: string | URL, _opts?: WorkerOptions) {
        mockWorkers.push(this);
      }

      postMessage(msg: BitmapWorkerMsg): void {
        postedMsgs.push(msg);
        const bitmap = { width: msg.size, height: msg.size, close: vi.fn() };
        createdBitmaps.push(bitmap);
        queueMicrotask(() => {
          this.onmessage?.({
            data: { id: msg.id, bitmap },
          } as MessageEvent);
        });
      }
    }

    vi.stubGlobal("Worker", MockBitmapWorker);
    vi.stubGlobal("OffscreenCanvas", class MockOffscreenCanvas {});

    expect(canRequestVinylTextureBitmap()).toBe(true);
    const disc = ALL_FINISHES[4];
    const [discBitmap, groovesA, groovesB] = await Promise.all([
      requestVinylDiscTextureBitmap({ disc, seed: "bmp-1", size: 128, mini: true, cache: false }),
      requestVinylGroovesOverlayBitmap(128),
      requestVinylGroovesOverlayBitmap(128),
    ]);

    expect(discBitmap).toBeTruthy();
    expect(groovesA).toBeTruthy();
    expect(groovesB).toBe(groovesA);
    expect(postedMsgs.every((m) => m.format === "bitmap")).toBe(true);
    expect(postedMsgs.filter((m) => m.kind === "grooves")).toHaveLength(1);
    expect(createObjectUrlSpy).not.toHaveBeenCalled();

    // Clearing the cache closes cached grooves bitmap (uncached disc bitmap is caller-owned)
    const groovesMock = groovesA as unknown as { close: ReturnType<typeof vi.fn> };
    const discMock = discBitmap as unknown as { close: ReturnType<typeof vi.fn> };
    clearVinylTextureCache();
    expect(groovesMock.close).toHaveBeenCalledTimes(1);
    expect(discMock.close).not.toHaveBeenCalled();
  });

  it("warms shared overlays on 1 worker and caps prefetchReleaseVinylTextures to MAX_STAGE_DISCS", () => {
    installMockCanvas2D();
    const workers: Array<{ posted: Array<{ kind: string; seed?: string }>; terminate: ReturnType<typeof vi.fn> }> = [];
    class MockWorker {
      posted: Array<{ kind: string; seed?: string }> = [];
      terminate = vi.fn();
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      constructor() {
        workers.push(this);
      }
      postMessage(msg: { kind: string; seed?: string }) {
        this.posted.push(msg);
      }
    }
    vi.stubGlobal("Worker", MockWorker);

    warmSharedVinylOverlays();
    expect(workers).toHaveLength(1);

    // Clear and verify a 12-LP boxset caps texture prefetch to MAX_STAGE_DISCS discs
    clearVinylTextureCache();
    workers.length = 0;

    const delivered: Array<{ seed?: string; mini?: boolean }> = [];
    class DrainingWorker {
      terminate = vi.fn();
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      postMessage(msg: { id: number; seed?: string; mini?: boolean; size: number }) {
        delivered.push({ seed: msg.seed, mini: msg.mini });
        const buffer = new Uint8ClampedArray(msg.size * msg.size * 4).buffer;
        this.onmessage?.({ data: { id: msg.id, buffer, size: msg.size } } as MessageEvent);
      }
    }
    vi.stubGlobal("Worker", DrainingWorker);

    prefetchReleaseVinylTextures(
      [{ name: "Vinyl", qty: "12", text: "Red Splatter", descriptions: ["LP", "Box Set"] }],
      null,
      555,
    );
    const uniqueSeeds = new Set(delivered.map((d) => d.seed));
    expect(uniqueSeeds.size).toBe(MAX_STAGE_DISCS);
    expect(delivered).toHaveLength(MAX_STAGE_DISCS * 2);
  });

  it("worker transfers ImageBitmap via Transferable list and reuses persistent OffscreenCanvas", async () => {
    const offscreenCreated: Array<{ width: number; height: number }> = [];
    const transferredBatches: Array<{ msg: { id: number; bitmap?: unknown }; transfer?: Transferable[] }> = [];

    class MockWorkerOffscreenCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        offscreenCreated.push(this);
      }
      getContext(kind: string) {
        if (kind !== "2d") return null;
        return { putImageData: vi.fn() };
      }
      transferToImageBitmap() {
        return { width: this.width, height: this.height, close: vi.fn() };
      }
    }

    class MockImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }

    const origPostMessage = globalThis.postMessage;
    const origOnMessage = (globalThis as unknown as { onmessage?: unknown }).onmessage;
    vi.stubGlobal("OffscreenCanvas", MockWorkerOffscreenCanvas);
    vi.stubGlobal("ImageData", MockImageData);
    vi.stubGlobal("postMessage", (msg: { id: number; bitmap?: unknown }, transfer?: Transferable[]) => {
      transferredBatches.push({ msg, transfer });
    });

    try {
      vi.resetModules();
      await import("../lib/vinylTexture.worker");
      const handler = (globalThis as unknown as { onmessage?: (ev: MessageEvent) => Promise<void> })
        .onmessage;
      expect(typeof handler).toBe("function");

      await handler!({
        data: { id: 1, kind: "disc", format: "bitmap", size: 64, disc: ALL_FINISHES[1], seed: "w-1", mini: true },
      } as MessageEvent);
      await handler!({
        data: { id: 2, kind: "grooves", format: "bitmap", size: 64 },
      } as MessageEvent);

      // Reused 1 persistent OffscreenCanvas across both worker messages
      expect(offscreenCreated).toHaveLength(1);
      expect(transferredBatches).toHaveLength(2);
      for (const batch of transferredBatches) {
        expect(batch.msg.bitmap).toBeTruthy();
        expect(batch.transfer).toEqual([batch.msg.bitmap]);
      }
    } finally {
      vi.stubGlobal("postMessage", origPostMessage);
      (globalThis as unknown as { onmessage?: unknown }).onmessage = origOnMessage;
    }
  });
});
