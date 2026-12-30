import type { VinylDiscSpec } from "./vinylPressing";
import {
  renderDiscPixels,
  renderGroovesOverlayPixels,
  renderSheenOverlayPixels,
} from "./vinylTextureCore";

export interface TextureWorkerRequest {
  id: number;
  kind: "disc" | "grooves" | "sheen";
  size: number;
  disc?: VinylDiscSpec;
  seed?: string;
  mini?: boolean;
  grooveless?: boolean;
  isDark?: boolean;
}

export interface TextureWorkerResponse {
  id: number;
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

async function pixelsToBlob(pixels: Uint8ClampedArray, size: number): Promise<Blob | null> {
  if (typeof OffscreenCanvas === "undefined") return null;
  let canvas: OffscreenCanvas | null = null;
  try {
    canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const source =
      pixels.buffer instanceof ArrayBuffer
        ? (pixels as Uint8ClampedArray<ArrayBuffer>)
        : new Uint8ClampedArray(pixels);
    ctx.putImageData(new ImageData(source, size, size), 0, 0);
    if (typeof canvas.convertToBlob !== "function") return null;
    return await canvas.convertToBlob({ type: "image/png" });
  } catch {
    return null;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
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

    const blob = await pixelsToBlob(pixels, req.size);
    if (blob) {
      workerSelf.postMessage({ id: req.id, blob });
      return;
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
