import type { InnerSleeve } from "../types";
import {
  computeDiscLayout,
  type DiscLayoutSpec,
  MAX_STAGE_DISCS,
  type VinylDiscSpec,
  type VinylPackaging,
} from "./vinylPressing";

export interface InnerSleeveBoxGeometry {
  /** Square inner sleeve side length in stage px (`discSize + 4px`). */
  size: number;
  /** Top anchor inside `.sleeve-stage` (`discTop - 2px`). */
  top: number;
  /** Left anchor inside `.sleeve-stage` (`discLeft - 2px`). */
  left: number;
  /** Corner radius in px matching `DESIGN.md` sleeve scale (`1.5px`). */
  radius: number;
  /** Cover jacket right edge X in stage px. */
  coverRightX: number;
  /** Paired vinyl disc right edge X at `translateX(0)` in stage px. */
  discBaseRightX: number;
}

export interface InnerSleeveLayoutSpec {
  box: InnerSleeveBoxGeometry;
  /** Resting peeking X-offsets (strictly less than paired disc offsets so stage width stays unchanged). */
  offsets: number[];
  /** Tucked X-offsets when another disc is pulled to foreground (`tuckBase + slot * tuckStep - 12`, clamped `>= 0`). */
  tuckOffsets: number[];
  /** Exposed strip widths on the right edge of each sleeve in the resting fan. */
  exposedWidths: number[];
  /** Gentle peek X-offset (`~28px`) kept behind the foreground disc for the active disc's own sleeve. */
  activePeekOffset: number;
  /** Exposed strip width when this sleeve is gently peeking behind the active foreground disc. */
  activePeekExposedWidth: number;
  /** Desktop hover nudge to the right in px when no disc is pulled out. */
  hoverNudgeX: number;
}

export interface ResolvedInnerSleeveImage {
  /** Preferred peeking artwork URL (`front ?? back`). */
  imageUrl: string;
  /** True when both front and back artwork exist for 3D flip inspection. */
  hasBothFaces: boolean;
  frontUrl: string | null;
  backUrl: string | null;
}

export interface InnerSleeveTargetXParams {
  offsetX: number;
  tuckX: number;
  activePeekOffset?: number;
  hoverNudgeX?: number;
  isActiveDisc: boolean;
  isSomeDiscActive: boolean;
  isRetracted: boolean;
  holdForFlight: boolean;
  isHovered: boolean;
  reducedMotion: boolean;
}

export const INNER_SLEEVE_ACTIVE_PEEK_X = 28;
export const INNER_SLEEVE_HOVER_NUDGE_X = 8;
const MIN_EXPOSED_HIT_WIDTH = 14;

/**
 * Exact square inner sleeve box sizing & anchoring per packaging.
 * Each sleeve is `discSize + 4px` centered symmetrically around its paired `.vinyl-disc`.
 */
export const INNER_SLEEVE_BOX: Readonly<Record<VinylPackaging, InnerSleeveBoxGeometry>> = {
  "1lp": {
    size: 260,
    top: 6,
    left: 14,
    radius: 1.5,
    coverRightX: 272,
    discBaseRightX: 272,
  },
  "2lp": {
    size: 244,
    top: 7,
    left: 14,
    radius: 1.5,
    coverRightX: 258,
    discBaseRightX: 256,
  },
  "3lp": {
    size: 232,
    top: 7,
    left: 14,
    radius: 1.5,
    coverRightX: 246,
    discBaseRightX: 244,
  },
  boxset: {
    size: 218,
    top: 8,
    left: 28,
    radius: 1.5,
    coverRightX: 246,
    discBaseRightX: 244,
  },
};

export function getInnerSleeveBox(packaging: VinylPackaging): InnerSleeveBoxGeometry {
  return INNER_SLEEVE_BOX[packaging];
}

/**
 * Returns the inline `z-index` for a peeking inner sleeve at `slotIdx`.
 * Matches its paired `.vinyl-disc` (`14 - slotIdx`) so DOM-order stacking paints:
 * Jacket (20) -> LP1 Sleeve (14, later DOM) -> LP1 Disc (14, earlier DOM) -> LP2 Sleeve (13) -> LP2 Disc (13)...
 */
export function getInnerSleeveZIndex(slotIdx: number): number {
  return 14 - slotIdx;
}

/** Computes the tucked X-offset for a non-active sleeve when another disc is pulled to foreground. */
export function getInnerSleeveTuckOffset(discLayout: DiscLayoutSpec, slotIdx: number): number {
  return Math.max(0, discLayout.tuckBase + slotIdx * discLayout.tuckStep - 12);
}

/**
 * Computes exact peeking, tuck, active-peek, and exposed-strip geometry for `discCount`
 * visible discs on the stage. Every `offsets[i]` stays strictly less than `discLayout.offsets[i]`
 * so `PKG_PHYSICS.baseW` and mobile `getStageScale` stay untouched.
 */
export function computeInnerSleeveLayout(
  packaging: VinylPackaging,
  discCount: number,
): InnerSleeveLayoutSpec {
  const box = INNER_SLEEVE_BOX[packaging];
  const activePeekExposedWidth = Math.max(
    18,
    Math.min(box.size, Math.round(box.left + box.size + INNER_SLEEVE_ACTIVE_PEEK_X - box.coverRightX)),
  );

  if (discCount <= 0) {
    return {
      box,
      offsets: [],
      tuckOffsets: [],
      exposedWidths: [],
      activePeekOffset: INNER_SLEEVE_ACTIVE_PEEK_X,
      activePeekExposedWidth,
      hoverNudgeX: INNER_SLEEVE_HOVER_NUDGE_X,
    };
  }

  const n = Math.min(MAX_STAGE_DISCS, discCount);
  const discLayout = computeDiscLayout(packaging, n);

  let offsets: number[];
  if (n === 1) {
    offsets = [56];
  } else if (n === 2) {
    offsets = [36, 132];
  } else if (n === 3) {
    offsets = [30, 114, 172];
  } else {
    const stepX = (discLayout.offsets[n - 1] - discLayout.offsets[0]) / (n - 1);
    const trail = Math.max(16, Math.round(stepX * 0.58));
    offsets = discLayout.offsets.map((discX) => Math.max(0, discX - trail));
  }

  const tuckOffsets = offsets.map((_, slotIdx) => getInnerSleeveTuckOffset(discLayout, slotIdx));

  const exposedWidths = offsets.map((sleeveX, slotIdx) => {
    const sleeveRightX = box.left + box.size + sleeveX;
    const occluderRightX =
      slotIdx === 0
        ? box.coverRightX
        : box.discBaseRightX + discLayout.offsets[slotIdx - 1];
    const rawExposed = sleeveRightX - occluderRightX;
    return Math.max(MIN_EXPOSED_HIT_WIDTH, Math.min(box.size, Math.round(rawExposed)));
  });

  return {
    box,
    offsets,
    tuckOffsets,
    exposedWidths,
    activePeekOffset: INNER_SLEEVE_ACTIVE_PEEK_X,
    activePeekExposedWidth,
    hoverNudgeX: INNER_SLEEVE_HOVER_NUDGE_X,
  };
}

/**
 * Resolves the target translateX (in stage px) for a peeking inner sleeve across
 * flight-hold, retract, active-disc gentle-peek, tucked, resting, and hover states.
 */
export function computeInnerSleeveTargetX({
  offsetX,
  tuckX,
  activePeekOffset = INNER_SLEEVE_ACTIVE_PEEK_X,
  hoverNudgeX = INNER_SLEEVE_HOVER_NUDGE_X,
  isActiveDisc,
  isSomeDiscActive,
  isRetracted,
  holdForFlight,
  isHovered,
  reducedMotion,
}: InnerSleeveTargetXParams): number {
  if (holdForFlight || isRetracted) return 0;
  if (isActiveDisc) return Math.min(offsetX, activePeekOffset);
  if (isSomeDiscActive) return tuckX;
  if (isHovered && !reducedMotion) return offsetX + hoverNudgeX;
  return offsetX;
}

/**
 * Resolves peeking inner sleeve artwork for a 0-based `globalIdx`.
 * Returns `null` when a disc has no inner sleeve photos so no fake paper edges render.
 */
export function resolvePeekingInnerSleeveImage(
  innerSleeves: readonly InnerSleeve[] | null | undefined,
  globalIdx: number,
): ResolvedInnerSleeveImage | null {
  if (!innerSleeves || globalIdx < 0 || globalIdx >= innerSleeves.length) {
    return null;
  }
  const sleeve = innerSleeves[globalIdx];
  if (!sleeve) return null;

  const frontUrl = sleeve.front?.trim() || null;
  const backUrl = sleeve.back?.trim() || null;
  if (!frontUrl && !backUrl) return null;

  return {
    imageUrl: frontUrl ?? backUrl!,
    hasBothFaces: Boolean(frontUrl && backUrl),
    frontUrl,
    backUrl,
  };
}

/**
 * Returns true only for vinyl discs (excluding packed CDs/DVDs and optical discs)
 * that have at least one inner sleeve photo at `globalIdx`.
 */
export function isPeekingInnerSleeveEligible(
  isVinyl: boolean,
  disc: Pick<VinylDiscSpec, "medium" | "optical"> | undefined,
  innerSleeves: readonly InnerSleeve[] | null | undefined,
  globalIdx: number,
): boolean {
  if (!isVinyl || !disc || disc.medium || disc.optical) return false;
  return resolvePeekingInnerSleeveImage(innerSleeves, globalIdx) !== null;
}
