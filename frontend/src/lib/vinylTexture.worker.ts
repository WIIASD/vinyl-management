import type { VinylDiscSpec } from "./vinylPressing";
import {
  renderDiscPixels,
  renderGroovesOverlayPixels,
  renderSheenOverlayPixels,
} from "./vinylTextureCore";

export interface TextureWorkerRequest {
  id: number;
  kind: "disc" | "grooves" | "sheen";
  format?: "blob" | "bitmap";
  size: number;
  disc?: VinylDiscSpec;
  seed?: string;
  mini?: boolean;
  grooveless?: boolean;
  isDark?: boolean;
}

export interface TextureWorkerResponse {
  id: number;
  bitmap?: ImageBitmap;
  blob?: Blob;
  buffer?: ArrayBuffer;
  size?: number;
  error?: string;
}

interface WorkerScope {
  onmessage: ((ev: MessageEvent<TextureWorkerRequest>) => void) | null;
  postMessage(message: TextureWorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = globalThis as unknown as WorkerScope;

let reusableCanvas: OffscreenCanvas | null = null;
let reusableCtx: OffscreenCanvasRenderingContext2D | null = null;

function ensureOffscreenCanvas(size: number): {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
} | null {
  if (typeof OffscreenCanvas === "undefined") return null;
  try {
    if (!reusableCanvas) {
      reusableCanvas = new OffscreenCanvas(size, size);
      reusableCtx = reusableCanvas.getContext("2d");
    } else if (reusableCanvas.width !== size || reusableCanvas.height !== size) {
      reusableCanvas.width = size;
      reusableCanvas.height = size;
      if (!reusableCtx) {
        reusableCtx = reusableCanvas.getContext("2d");
      }
    }
    if (!reusableCtx) return null;
    return { canvas: reusableCanvas, ctx: reusableCtx };
  } catch {
    reusableCanvas = null;
    reusableCtx = null;
    return null;
  }
}

function toImageData(pixels: Uint8ClampedArray, size: number): ImageData {
  const source =
    pixels.buffer instanceof ArrayBuffer
      ? (pixels as Uint8ClampedArray<ArrayBuffer>)
      : new Uint8ClampedArray(pixels);
  return new ImageData(source, size, size);
}

async function pixelsToBitmap(
  pixels: Uint8ClampedArray,
  size: number,
): Promise<ImageBitmap | null> {
  const offscreen = ensureOffscreenCanvas(size);
  if (offscreen && typeof offscreen.canvas.transferToImageBitmap === "function") {
    try {
      offscreen.ctx.putImageData(toImageData(pixels, size), 0, 0);
      return offscreen.canvas.transferToImageBitmap();
    } catch {
      // Fall through to createImageBitmap / raw buffer transfer
    }
  }
  if (typeof createImageBitmap === "function" && typeof ImageData !== "undefined") {
    try {
      return await createImageBitmap(toImageData(pixels, size));
    } catch {
      return null;
    }
  }
  return null;
}

async function pixelsToBlob(pixels: Uint8ClampedArray, size: number): Promise<Blob | null> {
  const offscreen = ensureOffscreenCanvas(size);
  if (!offscreen || typeof offscreen.canvas.convertToBlob !== "function") return null;
  try {
    offscreen.ctx.putImageData(toImageData(pixels, size), 0, 0);
    return await offscreen.canvas.convertToBlob({ type: "image/png" });
  } catch {
    return null;
  }
}

workerSelf.onmessage = async (ev: MessageEvent<TextureWorkerRequest>) => {
  const req = ev.data;
  try {
    let pixels: Uint8ClampedArray;
    if (req.kind === "disc") {
      if (!req.disc) throw new Error("Missing disc spec");
      pixels = renderDiscPixels({
        disc: req.disc,
        seed: req.seed ?? "",
        size: req.size,
        mini: Boolean(req.mini),
        grooveless: Boolean(req.grooveless),
      });
    } else if (req.kind === "grooves") {
      pixels = renderGroovesOverlayPixels(req.size);
    } else {
      pixels = renderSheenOverlayPixels(Boolean(req.isDark), req.size);
    }

    if (req.format === "bitmap") {
      const bitmap = await pixelsToBitmap(pixels, req.size);
      if (bitmap) {
        workerSelf.postMessage({ id: req.id, bitmap }, [bitmap]);
        return;
      }
    } else {
      const blob = await pixelsToBlob(pixels, req.size);
      if (blob) {
        workerSelf.postMessage({ id: req.id, blob });
        return;
      }
    }

    const transferBuf = pixels.buffer.slice(
      pixels.byteOffset,
      pixels.byteOffset + pixels.byteLength,
    ) as ArrayBuffer;
    workerSelf.postMessage({ id: req.id, buffer: transferBuf, size: req.size }, [transferBuf]);
  } catch (err) {
    workerSelf.postMessage({
      id: req.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
