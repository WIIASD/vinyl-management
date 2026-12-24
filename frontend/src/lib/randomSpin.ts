export interface PickRandomOptions {
  excludeId?: number | null;
  rng?: () => number;
}

export function pickRandomReleaseId(
  ids: readonly number[],
  recentIds: readonly number[],
  options?: PickRandomOptions,
): number | null {
  if (ids.length === 0) return null;
  const uniqueIds = Array.from(new Set(ids));
  if (uniqueIds.length === 1) return uniqueIds[0];

  const excludeId = options?.excludeId ?? null;
  const candidates =
    excludeId !== null ? uniqueIds.filter((id) => id !== excludeId) : uniqueIds;
  const eligible = candidates.length > 0 ? candidates : uniqueIds;

  const windowSize = Math.min(5, Math.max(0, eligible.length - 1));
  const recentSet = windowSize > 0 ? new Set(recentIds.slice(-windowSize)) : null;
  const fresh = recentSet ? eligible.filter((id) => !recentSet.has(id)) : eligible;
  const pool = fresh.length > 0 ? fresh : eligible;

  const raw = (options?.rng ?? Math.random)();
  const clamped = Number.isFinite(raw) ? Math.min(0.999999999999, Math.max(0, raw)) : 0;
  return pool[Math.floor(clamped * pool.length)];
}

export function rememberRandomPick(
  recentIds: readonly number[],
  pickedId: number,
  maxHistory = 6,
): number[] {
  if (maxHistory <= 0) return [];
  const next = [...recentIds.filter((id) => id !== pickedId), pickedId];
  return next.slice(-maxHistory);
}

export function buildShowcaseShareUrl(
  releaseId: number,
  loc?: Pick<Location, "origin" | "pathname">,
): string {
  const targetLoc = loc ?? (typeof window !== "undefined" ? window.location : undefined);
  const origin = targetLoc?.origin ?? "";
  let basePath = targetLoc?.pathname ?? "/";
  basePath = basePath.replace(/\/release\/\d+\/?(?:index\.html)?$/i, "/");
  basePath = basePath.replace(/\/index\.html$/i, "/");
  if (!basePath.startsWith("/")) basePath = `/${basePath}`;
  if (!basePath.endsWith("/")) basePath = `${basePath}/`;
  return `${origin}${basePath}release/${releaseId}/`;
}
