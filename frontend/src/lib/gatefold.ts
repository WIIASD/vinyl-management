export type GatefoldPanelCount = 2 | 3;

export interface NormalizedGatefold {
  image: string | null;
  centerImage: string | null;
  rightImage: string | null;
  panelCount: GatefoldPanelCount;
  isPaired: boolean;
  isTrifold: boolean;
}

export const TRIFOLD_ASPECT_THRESHOLD = 2.55;

/**
 * Normalizes gatefold / trifold interior fields across legacy 2-panel payloads,
 * static showcase JSONs (where gatefold_panels may be omitted), and 3-panel trifold data.
 */
export function normalizeGatefoldPanels(input: {
  image?: string | null;
  centerImage?: string | null;
  rightImage?: string | null;
  panelCount?: 2 | 3 | number | null;
}): NormalizedGatefold {
  const image = input.image?.trim() || null;
  if (!image) {
    return {
      image: null,
      centerImage: null,
      rightImage: null,
      panelCount: 2,
      isPaired: false,
      isTrifold: false,
    };
  }
  const rawCenter = input.centerImage?.trim() || null;
  const rawRight = input.rightImage?.trim() || null;

  // Complete 3-photo triptych requires left (image), center, and right.
  if (rawCenter && rawRight) {
    return {
      image,
      centerImage: rawCenter,
      rightImage: rawRight,
      panelCount: 3,
      isPaired: true,
      isTrifold: true,
    };
  }

  // 2-photo paired gatefold (left + right, no center).
  if (rawRight && !rawCenter) {
    return {
      image,
      centerImage: null,
      rightImage: rawRight,
      panelCount: 2,
      isPaired: true,
      isTrifold: false,
    };
  }

  // Single panoramic spread (either 2:1 gatefold or 3:1 trifold).
  const panelCount: GatefoldPanelCount = input.panelCount === 3 ? 3 : 2;
  return {
    image,
    centerImage: null,
    rightImage: null,
    panelCount,
    isPaired: false,
    isTrifold: panelCount === 3,
  };
}

/**
 * Extracts width/height ratio from Discogs CDN URLs like `/w:1800/h:600/` if present.
 */
export function inferAspectRatioFromUrl(url: string | null | undefined): number | null {
  if (!url) return null;
  const wMatch = url.match(/\/w:(\d+)/i);
  const hMatch = url.match(/\/h:(\d+)/i);
  if (!wMatch || !hMatch) return null;
  const w = Number(wMatch[1]);
  const h = Number(hMatch[1]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return w / h;
}
