import type { FormatInfo } from "../types";
import { isVinylFormat, mediumOfFormat } from "./media";

export function formatUsd(value: number | null | undefined, showSign = false): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value < 0) return `-$${formatted}`;
  if (showSign && value > 0) return `+$${formatted}`;
  return `$${formatted}`;
}

export function formatPct(value: number | null | undefined, showSign = true): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  const sign = showSign && value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  return iso.slice(0, 10);
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const diffSec = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay}d ago`;
}

export function extractFormatTags(formats: FormatInfo[]): string[] {
  const tags = new Set<string>();
  for (const fmt of formats || []) {
    const name = (fmt.name || "").trim();
    const text = (fmt.text || "").trim();
    const descs = (fmt.descriptions || []).map((d) => String(d).trim()).filter(Boolean);
    if (name === "Box Set" || descs.includes("Box Set")) tags.add("Box Set");
    if (name === "Vinyl") {
      const qty = parseInt(fmt.qty || "1", 10);
      if (Number.isFinite(qty) && qty >= 2) tags.add(`${qty}×LP`);
    }
    const isVinyl = isVinylFormat(fmt);
    for (const d of descs) {
      if (
        [
          "LP",
          "Limited Edition",
          "Reissue",
          "Compilation",
          "Numbered",
          "Deluxe Edition",
          "Single",
          "45 RPM",
          "Picture Disc",
          "EP",
          '12"',
          '7"',
          '10"',
        ].includes(d)
      ) {
        if (d === "Picture Disc" && !isVinyl) continue;
        tags.add(d);
      }
    }
    const low = text.toLowerCase();
    if (isVinyl) {
      if (
        [
          "color",
          "colour",
          "splatter",
          "marble",
          "clear",
          "translucent",
          "transparent",
          "blue",
          "red",
          "green",
          "pink",
          "gold",
          "silver",
          "white",
          "orange",
          "purple",
          "yellow",
          "smoke",
        ].some((w) => low.includes(w))
      ) {
        tags.add("Colored Vinyl");
      }
      if (low.includes("picture")) tags.add("Picture Disc");
    }
    if (low.includes("unofficial")) tags.add("Unofficial");
  }
  if (tags.size === 0) tags.add("Other");
  return Array.from(tags).sort();
}

// Discogs packaging entries that hold other media rather than being a medium themselves.
const MEDIA_WRAPPER_NAMES = new Set(["box set", "all media"]);

/** Physical media in a release ("Vinyl", "CD", "Cassette", …); a mixed box set lists each one. */
export function extractMediaTypes(formats: FormatInfo[]): string[] {
  const media = new Set<string>();
  for (const fmt of formats || []) {
    const name = (fmt.name || "").trim();
    if (!name || MEDIA_WRAPPER_NAMES.has(name.toLowerCase())) continue;
    media.add(mediumOfFormat(name)?.type ?? name);
  }
  if (media.size === 0) media.add("Other");
  return Array.from(media);
}

/** Media types with release counts, vinyl first, then most common. */
export function countMediaTypes(items: Array<{ formats: FormatInfo[] }>): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const m of extractMediaTypes(item.formats)) counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  return Array.from(counts.entries()).sort(
    (a, b) =>
      Number(b[0] === "Vinyl") - Number(a[0] === "Vinyl") || b[1] - a[1] || a[0].localeCompare(b[0]),
  );
}

export function convertCurrencyToUsd(
  amount: number,
  currency: string,
  fxRates: Record<string, number>,
): number {
  const rate = fxRates[currency.toUpperCase()] ?? (currency.toUpperCase() === "USD" ? 1 : 0);
  return Math.round(amount * rate * 100) / 100;
}

export function computeProportionalLoadedPrice(
  itemRawPrice: number,
  orderSubtotal: number,
  shippingAndTax: number,
  copiesKept = 1,
  copiesTotal = 1,
): number {
  if (orderSubtotal <= 0 || itemRawPrice < 0) return 0;
  const allocatedExtras = (itemRawPrice / orderSubtotal) * shippingAndTax;
  const loadedLine = itemRawPrice + allocatedExtras;
  const perCopy = copiesTotal > 0 ? loadedLine / copiesTotal : loadedLine;
  return Math.round(perCopy * copiesKept * 100) / 100;
}

export function valueSourceLabel(source: string): string {
  switch (source) {
    case "marketplace":
      return "Live";
    case "history":
      return "Last known";
    case "purchase":
      return "Cost basis";
    default:
      return "Unlisted";
  }
}

const DISCOGS_ARTIST_NUM_RE = /\s*\(\d+\)\s*$/;

export function cleanArtistName(name: string): string {
  return String(name || "")
    .replace(DISCOGS_ARTIST_NUM_RE, "")
    .trim();
}

export function extractCleanArtists(artists: string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of artists || []) {
    const cleaned = cleanArtistName(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export interface ArtistWebsite {
  artist: string;
  url: string;
}

/** The first credited artist (skipping "Various") with an http(s) official website. */
export function pickArtistWebsite(
  artists: string[],
  websites: Record<string, string> | null | undefined,
): ArtistWebsite | null {
  if (!websites) return null;
  const byName = new Map(
    Object.entries(websites).map(([name, url]) => [name.toLowerCase(), url] as const),
  );
  for (const artist of artists) {
    const key = artist.toLowerCase();
    if (key === "various" || key === "various artists") continue;
    const url = byName.get(key);
    if (url && /^https?:\/\//i.test(url)) return { artist, url };
  }
  return null;
}

export interface EditionStampLike {
  edition_number?: string | null;
  edition_total?: number | null;
}

export function formatEditionStamp(
  edition: EditionStampLike | null | undefined,
  options?: { compact?: boolean },
): string | null {
  if (!edition) return null;
  const num = String(edition.edition_number ?? "").trim();
  const total =
    typeof edition.edition_total === "number" &&
    Number.isFinite(edition.edition_total) &&
    edition.edition_total > 0
      ? edition.edition_total
      : null;
  const compact = Boolean(options?.compact);
  if (num && total !== null) {
    return compact ? `#${num}/${total}` : `#${num} / ${total}`;
  }
  if (num) return `#${num}`;
  if (total !== null) return compact ? `/${total}` : `Ltd. ${total}`;
  return null;
}

export function isDiscogsNumberedFormat(formats: FormatInfo[] | null | undefined): boolean {
  for (const fmt of formats || []) {
    for (const desc of fmt.descriptions || []) {
      if (String(desc).trim().toLowerCase() === "numbered") {
        return true;
      }
    }
  }
  return false;
}
