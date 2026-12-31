export type CoverThumbWidth = 160 | 512 | 1200;
export type MediaArtWidth = 256 | 384;

function splitUrl(url: string): { path: string; query: string; hash: string } {
  const hashIdx = url.indexOf("#");
  const hash = hashIdx === -1 ? "" : url.slice(hashIdx);
  const noHash = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const qIdx = noHash.indexOf("?");
  const path = qIdx === -1 ? noHash : noHash.slice(0, qIdx);
  const query = qIdx === -1 ? "" : noHash.slice(qIdx + 1);
  return { path, query, hash };
}

function isLocalCoversPath(path: string): boolean {
  return (
    path.startsWith("/api/covers/") || /^https?:\/\/[^/]+\/api\/covers\//i.test(path)
  );
}

export function withCoverWidth(
  url: string | null | undefined,
  width: CoverThumbWidth,
): string | null {
  if (!url) return null;
  if (!url.includes("/api/covers/")) return url;

  const { path, query, hash } = splitUrl(url);
  if (!isLocalCoversPath(path) || !path.endsWith("/image")) return url;

  const params = new URLSearchParams(query);
  params.set("w", String(width));
  return `${path}?${params.toString()}${hash}`;
}

export function withMediaArtWidth(
  url: string | null | undefined,
  width: MediaArtWidth,
): string | null {
  if (!url) return null;
  if (!url.includes("/api/covers/")) return url;

  const { path, query, hash } = splitUrl(url);
  if (!isLocalCoversPath(path)) return url;
  if (!/\/api\/covers\/\d+\/media-art\/[^/]+$/i.test(path)) return url;

  const params = new URLSearchParams(query);
  params.set("w", String(width));
  return `${path}?${params.toString()}${hash}`;
}
