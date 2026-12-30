import type {
  CoverPaletteInfo,
  CoverPaletteMap,
  CollectionFacets,
  FormatInfo,
  PressingOverrideRecord,
  ReleaseDetail,
  ReleaseEditionRecord,
  ReleaseSummary,
  SeriesMediaType,
  TrackItem,
  VinylFinishType,
} from "../types";
import { extractCleanArtists, extractFormatTags } from "./format";
import { resolveVinylPressing } from "./vinylPressing";

export const SANDBOX_STORAGE_KEY = "vinyl-archive:dev-sandbox:v1";

export type SandboxShelfMode = "append" | "replace";
export type SandboxPresetId = "mixed" | "cd_only" | "edge_cases";

export type SandboxCustomMedium =
  | "vinyl_12"
  | "vinyl_10"
  | "vinyl_7"
  | "vinyl_boxset"
  | "vinyl_plus_cd"
  | "cd_jewel"
  | "cd_digipak"
  | "sacd_jewel"
  | "cassette"
  | "digital"
  | "dvd"
  | "bluray";

export type SandboxCloneFormat =
  | "cd_jewel"
  | "cd_digipak"
  | "cd_2x"
  | "cassette"
  | "digital"
  | "vinyl_7"
  | "vinyl_10"
  | "dvd"
  | "bluray";

export type SandboxCoverStyle =
  | "amber_sun"
  | "cobalt_arc"
  | "crimson_grid"
  | "sage_wave"
  | "velvet_rings"
  | "obsidian_prism"
  | "ochre_stripe"
  | "ivory_mono"
  | "none";

export interface SandboxRelease extends ReleaseDetail {
  sandbox_source: "preset" | "custom" | "clone" | "discogs";
  sandbox_preset?: SandboxPresetId;
  sandbox_label?: string;
}

export interface SandboxState {
  enabled: boolean;
  mode: SandboxShelfMode;
  activePresets: SandboxPresetId[];
  hiddenPresetIds?: number[];
  presetOverrides?: Record<string, Partial<SandboxRelease>>;
  customItems: SandboxRelease[];
  nextId: number;
}

export interface SandboxPresetMeta {
  id: SandboxPresetId;
  title: string;
  description: string;
  chips: string[];
  count: number;
}

export interface SandboxCustomInput {
  medium: SandboxCustomMedium;
  discCount: number;
  finish: VinylFinishType;
  baseColor: string;
  secondaryColor: string;
  title: string;
  artist: string;
  year: number | null;
  seriesName?: string;
  seriesMediaType?: SeriesMediaType;
  editionNumber?: string;
  editionTotal?: number | null;
  coverStyle: SandboxCoverStyle;
  customCoverDataUrl?: string | null;
}

export const SANDBOX_DEFAULT_STATE: SandboxState = {
  enabled: false,
  mode: "append",
  activePresets: [],
  customItems: [],
  nextId: -1001,
};

export const SANDBOX_PRESETS: SandboxPresetMeta[] = [
  {
    id: "mixed",
    title: "Mixed Media Pack",
    description: "Vinyl sizes, optical disc cases, cassette, and digital FLAC across two franchises.",
    chips: ['12" Splatter', '10" EP', '7" Single', "CD Jewel", "Digipak", "2×CD", "Cassette", "FLAC"],
    count: 8,
  },
  {
    id: "cd_only",
    title: "CD-Only Pack",
    description: "Compact disc shelf scaling test in a dedicated franchise group.",
    chips: ["2× Jewel Case", "Digipak", "SACD Sleeve"],
    count: 4,
  },
  {
    id: "edge_cases",
    title: "Edge Cases Pack",
    description: "5×LP box set, ultra-long CJK title with liquid fill, missing cover, and vinyl + CD bundle.",
    chips: ["5×LP Box", "CJK + Liquid", "No Cover", "LP + CD"],
    count: 4,
  },
];

export const SANDBOX_COVER_STYLES: Array<{
  id: SandboxCoverStyle;
  label: string;
  swatch: string;
}> = [
  { id: "amber_sun", label: "Amber Sun", swatch: "#d6a054" },
  { id: "cobalt_arc", label: "Cobalt Arc", swatch: "#3668ad" },
  { id: "crimson_grid", label: "Crimson Grid", swatch: "#a83842" },
  { id: "sage_wave", label: "Sage Wave", swatch: "#4d8a68" },
  { id: "velvet_rings", label: "Velvet Rings", swatch: "#7e52a0" },
  { id: "obsidian_prism", label: "Slate Prism", swatch: "#4e6d7a" },
  { id: "ochre_stripe", label: "Ochre Stripe", swatch: "#c97a2c" },
  { id: "ivory_mono", label: "Ivory Mono", swatch: "#cfc7b8" },
  { id: "none", label: "No Cover", swatch: "#241f1a" },
];

export const SANDBOX_CUSTOM_MEDIUMS: Array<{
  id: SandboxCustomMedium;
  label: string;
  isVinyl: boolean;
  supportsDiscCount: boolean;
}> = [
  { id: "vinyl_12", label: '12" Vinyl LP', isVinyl: true, supportsDiscCount: true },
  { id: "vinyl_10", label: '10" Vinyl EP', isVinyl: true, supportsDiscCount: true },
  { id: "vinyl_7", label: '7" Single', isVinyl: true, supportsDiscCount: true },
  { id: "vinyl_boxset", label: "Vinyl Box Set", isVinyl: true, supportsDiscCount: true },
  { id: "vinyl_plus_cd", label: "Vinyl + CD Bundle", isVinyl: true, supportsDiscCount: true },
  { id: "cd_jewel", label: "CD Jewel Case", isVinyl: false, supportsDiscCount: true },
  { id: "cd_digipak", label: "CD Digipak", isVinyl: false, supportsDiscCount: true },
  { id: "sacd_jewel", label: "SACD Jewel Case", isVinyl: false, supportsDiscCount: true },
  { id: "cassette", label: "Cassette", isVinyl: false, supportsDiscCount: true },
  { id: "digital", label: "Digital FLAC", isVinyl: false, supportsDiscCount: false },
  { id: "dvd", label: "DVD", isVinyl: false, supportsDiscCount: true },
  { id: "bluray", label: "Blu-ray", isVinyl: false, supportsDiscCount: true },
];

export const SANDBOX_CLONE_FORMATS: Array<{
  id: SandboxCloneFormat;
  label: string;
}> = [
  { id: "cd_jewel", label: "CD Jewel" },
  { id: "cd_digipak", label: "CD Digipak" },
  { id: "cd_2x", label: "2×CD" },
  { id: "cassette", label: "Cassette" },
  { id: "digital", label: "Digital" },
  { id: "vinyl_7", label: '7" Single' },
  { id: "vinyl_10", label: '10" EP' },
  { id: "dvd", label: "DVD" },
  { id: "bluray", label: "Blu-ray" },
];

const VALID_PRESETS = new Set<SandboxPresetId>(["mixed", "cd_only", "edge_cases"]);

const COVER_PALETTES: Record<Exclude<SandboxCoverStyle, "none">, CoverPaletteInfo> = {
  amber_sun: {
    primary: "#c98332",
    secondary: "#5c3318",
    accent: "#e3b366",
    is_monochrome: false,
  },
  cobalt_arc: {
    primary: "#2a558c",
    secondary: "#16253b",
    accent: "#6ea8e0",
    is_monochrome: false,
  },
  crimson_grid: {
    primary: "#8f2c34",
    secondary: "#331418",
    accent: "#de7175",
    is_monochrome: false,
  },
  sage_wave: {
    primary: "#3b7556",
    secondary: "#162b20",
    accent: "#83c49d",
    is_monochrome: false,
  },
  velvet_rings: {
    primary: "#694187",
    secondary: "#241630",
    accent: "#ba8ee0",
    is_monochrome: false,
  },
  obsidian_prism: {
    primary: "#3d6270",
    secondary: "#172429",
    accent: "#85b8c7",
    is_monochrome: false,
  },
  ochre_stripe: {
    primary: "#b86b28",
    secondary: "#3d2210",
    accent: "#e8aa63",
    is_monochrome: false,
  },
  ivory_mono: {
    primary: "#c7bfb0",
    secondary: "#2b2824",
    accent: "#d6a054",
    is_monochrome: true,
  },
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function clampLabel(value: string, maxLen: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

export function buildSandboxCoverSvg(
  style: Exclude<SandboxCoverStyle, "none">,
  title: string,
  subtitle: string,
): { url: string; palette: CoverPaletteInfo } {
  const palette = COVER_PALETTES[style];
  const safeTitle = escapeXml(clampLabel(title, 26));
  const safeSub = escapeXml(clampLabel(subtitle, 30).toUpperCase());

  let artwork = "";
  switch (style) {
    case "amber_sun":
      artwork = `
        <rect width="512" height="512" fill="#211710"/>
        <circle cx="256" cy="212" r="146" fill="#d6a054"/>
        <circle cx="256" cy="212" r="108" fill="#a85e24"/>
        <circle cx="256" cy="212" r="68" fill="#f0c882"/>
        <rect x="0" y="294" width="512" height="218" fill="#18120d"/>
        <line x1="36" y1="312" x2="476" y2="312" stroke="#d6a054" stroke-opacity="0.55" stroke-width="2"/>
        <line x1="36" y1="326" x2="476" y2="326" stroke="#d6a054" stroke-opacity="0.28" stroke-width="1.5"/>
        <line x1="36" y1="340" x2="476" y2="340" stroke="#d6a054" stroke-opacity="0.16" stroke-width="1"/>
      `;
      break;
    case "cobalt_arc":
      artwork = `
        <rect width="512" height="512" fill="#111926"/>
        <path d="M0 330 Q256 90 512 330 L512 512 L0 512 Z" fill="#1c3558"/>
        <circle cx="256" cy="210" r="126" fill="none" stroke="#6ea8e0" stroke-width="20"/>
        <circle cx="256" cy="210" r="76" fill="none" stroke="#d9e6f2" stroke-opacity="0.72" stroke-width="8"/>
        <circle cx="256" cy="210" r="26" fill="#e8b86b"/>
        <rect x="36" y="34" width="64" height="6" fill="#6ea8e0"/>
      `;
      break;
    case "crimson_grid":
      artwork = `
        <rect width="512" height="512" fill="#1f1012"/>
        <rect x="44" y="44" width="196" height="196" fill="#8f2c34"/>
        <rect x="272" y="44" width="196" height="90" fill="#de7175"/>
        <rect x="272" y="150" width="196" height="90" fill="#4f1c22"/>
        <rect x="44" y="256" width="424" height="92" fill="#2e161a"/>
        <circle cx="142" cy="142" r="54" fill="#f2e6dc"/>
        <circle cx="142" cy="142" r="18" fill="#8f2c34"/>
      `;
      break;
    case "sage_wave":
      artwork = `
        <rect width="512" height="512" fill="#121e18"/>
        <path d="M0 190 C128 110 256 270 512 170 L512 512 L0 512 Z" fill="#234535"/>
        <path d="M0 245 C160 170 320 315 512 225 L512 512 L0 512 Z" fill="#3b7556"/>
        <path d="M0 300 C170 250 340 350 512 285 L512 512 L0 512 Z" fill="#16261f"/>
        <circle cx="384" cy="112" r="46" fill="#e6d6aa"/>
      `;
      break;
    case "velvet_rings":
      artwork = `
        <rect width="512" height="512" fill="#181020"/>
        <circle cx="256" cy="212" r="168" fill="#321e44"/>
        <circle cx="256" cy="212" r="134" fill="none" stroke="#ba8ee0" stroke-opacity="0.45" stroke-width="2"/>
        <circle cx="256" cy="212" r="102" fill="none" stroke="#ba8ee0" stroke-opacity="0.7" stroke-width="5"/>
        <circle cx="256" cy="212" r="68" fill="#694187"/>
        <circle cx="256" cy="212" r="24" fill="#e5d4f2"/>
      `;
      break;
    case "obsidian_prism":
      artwork = `
        <rect width="512" height="512" fill="#12191c"/>
        <polygon points="256,58 430,318 82,318" fill="#25414c"/>
        <polygon points="256,112 368,300 144,300" fill="#4f8294"/>
        <polygon points="256,168 312,282 200,282" fill="#d9c698"/>
        <line x1="0" y1="336" x2="512" y2="336" stroke="#85b8c7" stroke-opacity="0.45" stroke-width="2"/>
      `;
      break;
    case "ochre_stripe":
      artwork = `
        <rect width="512" height="512" fill="#1f1610"/>
        <rect x="0" y="54" width="512" height="44" fill="#c97a2c"/>
        <rect x="0" y="114" width="512" height="28" fill="#e8b86b"/>
        <rect x="0" y="158" width="512" height="62" fill="#7d3e1c"/>
        <rect x="0" y="236" width="512" height="24" fill="#d9c8ae"/>
        <circle cx="388" cy="144" r="68" fill="#1f1610"/>
        <circle cx="388" cy="144" r="42" fill="#e8aa63"/>
      `;
      break;
    case "ivory_mono":
      artwork = `
        <rect width="512" height="512" fill="#e4ddd0"/>
        <rect x="34" y="34" width="444" height="444" fill="none" stroke="#1e1b18" stroke-width="3"/>
        <circle cx="256" cy="204" r="108" fill="#1e1b18"/>
        <circle cx="256" cy="204" r="66" fill="#e4ddd0"/>
        <circle cx="256" cy="204" r="26" fill="#d6a054"/>
        <rect x="64" y="350" width="384" height="2" fill="#1e1b18"/>
      `;
      break;
  }

  const textColor = style === "ivory_mono" ? "#1e1b18" : "#f4eee2";
  const subColor = style === "ivory_mono" ? "#595248" : "#cfc4b2";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${artwork}<text x="38" y="424" fill="${textColor}" font-family="Georgia, serif" font-size="30" font-weight="600" letter-spacing="-0.4">${safeTitle}</text><text x="38" y="458" fill="${subColor}" font-family="ui-monospace, monospace" font-size="16" letter-spacing="1.4">${safeSub}</text></svg>`;

  return {
    url: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`,
    palette,
  };
}

export function hasDevUrlFlag(): boolean {
  if (typeof window === "undefined") return false;
  const searchParams = new URLSearchParams(window.location.search);
  const searchVal = (searchParams.get("dev") ?? "").toLowerCase();
  if (searchVal === "1" || searchVal === "true") return true;

  const hash = window.location.hash || "";
  const qIdx = hash.indexOf("?");
  if (qIdx !== -1) {
    const hashParams = new URLSearchParams(hash.slice(qIdx + 1));
    const hashVal = (hashParams.get("dev") ?? "").toLowerCase();
    if (hashVal === "1" || hashVal === "true") return true;
  }
  return false;
}

export function loadSandboxState(): SandboxState {
  if (typeof window === "undefined") return { ...SANDBOX_DEFAULT_STATE };
  try {
    const raw = window.localStorage.getItem(SANDBOX_STORAGE_KEY);
    if (!raw) return { ...SANDBOX_DEFAULT_STATE };
    const parsed = JSON.parse(raw) as Partial<SandboxState> | null;
    if (!parsed || typeof parsed !== "object") return { ...SANDBOX_DEFAULT_STATE };
    const activePresets = Array.isArray(parsed.activePresets)
      ? parsed.activePresets.filter((p): p is SandboxPresetId => VALID_PRESETS.has(p as SandboxPresetId))
      : [];
    const customItems = Array.isArray(parsed.customItems)
      ? parsed.customItems.filter(
          (item): item is SandboxRelease =>
            Boolean(item) &&
            typeof item.release_id === "number" &&
            item.release_id < 0 &&
            typeof item.title === "string",
        )
      : [];
    const mode: SandboxShelfMode = parsed.mode === "replace" ? "replace" : "append";
    const hiddenPresetIds = Array.isArray(parsed.hiddenPresetIds)
      ? Array.from(
          new Set(
            parsed.hiddenPresetIds.filter(
              (id): id is number => typeof id === "number" && Number.isInteger(id) && id < 0,
            ),
          ),
        )
      : [];
    const presetOverrides: Record<string, Partial<SandboxRelease>> = {};
    if (
      parsed.presetOverrides &&
      typeof parsed.presetOverrides === "object" &&
      !Array.isArray(parsed.presetOverrides)
    ) {
      for (const [key, val] of Object.entries(parsed.presetOverrides)) {
        if (val && typeof val === "object" && !Array.isArray(val)) {
          presetOverrides[key] = val as Partial<SandboxRelease>;
        }
      }
    }
    const nextId =
      typeof parsed.nextId === "number" && Number.isFinite(parsed.nextId) && parsed.nextId <= -1001
        ? Math.trunc(parsed.nextId)
        : -1001;
    return {
      enabled: Boolean(parsed.enabled),
      mode,
      activePresets: Array.from(new Set(activePresets)),
      ...(hiddenPresetIds.length > 0 ? { hiddenPresetIds } : {}),
      ...(Object.keys(presetOverrides).length > 0 ? { presetOverrides } : {}),
      customItems,
      nextId,
    };
  } catch {
    return { ...SANDBOX_DEFAULT_STATE };
  }
}

export function saveSandboxState(state: SandboxState): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(SANDBOX_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function resolveInitialSandboxState(): SandboxState {
  const loaded = loadSandboxState();
  if (hasDevUrlFlag() && !loaded.enabled) {
    return { ...loaded, enabled: true };
  }
  return loaded;
}

function makePriceHistory(paidUsd: number, marketUsd: number) {
  const span = marketUsd - paidUsd;
  return [
    { snapshot_date: "2026-09-01", lowest_price: round2(paidUsd), num_for_sale: 8, source: "sandbox" },
    { snapshot_date: "2026-10-01", lowest_price: round2(paidUsd + span * 0.38), num_for_sale: 6, source: "sandbox" },
    { snapshot_date: "2026-11-01", lowest_price: round2(paidUsd + span * 0.72), num_for_sale: 4, source: "sandbox" },
    { snapshot_date: "2026-12-01", lowest_price: round2(marketUsd), num_for_sale: 3, source: "sandbox" },
  ];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function makeTracks(positions: string[], titles: string[]): TrackItem[] {
  return positions.map((position, idx) => ({
    position,
    title: titles[idx] ?? `Movement ${idx + 1}`,
    duration: `${3 + (idx % 3)}:${String(12 + ((idx * 17) % 45)).padStart(2, "0")}`,
    type: "track",
  }));
}

function makePressingOverride(
  releaseId: number,
  packaging: PressingOverrideRecord["packaging"],
  discs: PressingOverrideRecord["discs"],
): PressingOverrideRecord {
  return {
    release_id: releaseId,
    packaging,
    discs,
    updated_at: "2026-12-01T00:00:00Z",
  };
}

function makeSandboxRelease(params: {
  id: number;
  title: string;
  artists: string[];
  year: number | null;
  genres: string[];
  styles: string[];
  label: string;
  catno: string;
  formats: FormatInfo[];
  coverStyle: SandboxCoverStyle;
  subtitle?: string;
  tracklist: TrackItem[];
  paidUsd: number;
  marketUsd: number;
  retailer?: string;
  dateAdded: string;
  rating?: number;
  series?: { name: string; media_type: SeriesMediaType } | null;
  edition?: { number: string; total: number | null; note?: string } | null;
  pressingOverride?: PressingOverrideRecord | null;
  customCoverDataUrl?: string | null;
  sandbox_source: SandboxRelease["sandbox_source"];
  sandbox_preset?: SandboxPresetId;
  sandbox_label?: string;
}): SandboxRelease {
  const coverInfo =
    params.customCoverDataUrl !== undefined
      ? params.customCoverDataUrl
        ? { url: params.customCoverDataUrl, palette: COVER_PALETTES.amber_sun }
        : { url: null, palette: null }
      : params.coverStyle === "none"
        ? { url: null, palette: null }
        : (() => {
            const built = buildSandboxCoverSvg(
              params.coverStyle,
              params.title,
              params.subtitle ?? params.artists[0] ?? "Sandbox",
            );
            return { url: built.url, palette: built.palette };
          })();

  const gainUsd = round2(params.marketUsd - params.paidUsd);
  const gainPct = params.paidUsd > 0 ? round2((gainUsd / params.paidUsd) * 100) : null;
  const edition: ReleaseEditionRecord | null = params.edition
    ? {
        release_id: params.id,
        edition_number: params.edition.number,
        edition_total: params.edition.total,
        edition_note: params.edition.note ?? "Local sandbox edition",
        updated_at: "2026-12-01T00:00:00Z",
      }
    : null;

  return {
    instance_id: params.id,
    release_id: params.id,
    folder_id: 1,
    date_added: params.dateAdded,
    rating: params.rating ?? 4,
    title: params.title,
    artists: params.artists,
    year: params.year,
    genres: params.genres,
    styles: params.styles,
    labels: [{ name: params.label, catno: params.catno }],
    formats: params.formats,
    cover_image: coverInfo.url,
    thumb: coverInfo.url,
    cover_source: "custom_upload",
    discogs_cover_image: null,
    cover_audit: null,
    master_id: null,
    media_condition: "Near Mint (NM or M-)",
    sleeve_condition: "Near Mint (NM or M-)",
    notes_text: "Browser-only developer sandbox item (not persisted to SQLite).",
    lowest_price: round2(params.marketUsd),
    num_for_sale: 3,
    price_updated_at: "2026-12-01T00:00:00Z",
    track_titles: params.tracklist.map((t) => t.title),
    tracklist: params.tracklist,
    identifiers: [{ type: "Sandbox", value: `SB-${Math.abs(params.id)}` }],
    community: { have: 412, want: 189, rating: 4.6 },
    videos: [],
    details_fetched_at: "2026-12-01T00:00:00Z",
    synced_at: "2026-12-01T00:00:00Z",
    price_history: makePriceHistory(params.paidUsd, params.marketUsd),
    receipts: [],
    cover_palette: coverInfo.palette,
    purchase: {
      release_id: params.id,
      price_usd: round2(params.paidUsd),
      retailer: params.retailer ?? "Sandbox Pressing Co.",
      purchase_date: params.dateAdded.slice(0, 10),
      currency: "USD",
      original_amount: round2(params.paidUsd),
      notes: "Synthetic sandbox ledger entry",
      no_receipt: true,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    },
    receipt_count: 0,
    series: params.series
      ? {
          name: params.series.name,
          media_type: params.series.media_type,
          source: "manual",
          confidence: "high",
        }
      : null,
    pressing_override: params.pressingOverride ?? null,
    edition,
    valuation: {
      fallback_value: round2(params.marketUsd),
      value_source: "marketplace",
      traded_market_value: round2(params.marketUsd),
      last_known_price: round2(params.marketUsd),
      gain_usd: gainUsd,
      gain_pct: gainPct,
    },
    sandbox_source: params.sandbox_source,
    sandbox_preset: params.sandbox_preset,
    sandbox_label: params.sandbox_label,
  };
}

export function buildPresetReleases(presetId: SandboxPresetId): SandboxRelease[] {
  if (presetId === "mixed") {
    return [
      makeSandboxRelease({
        id: -101,
        title: "Amber Signal Sessions",
        artists: ["Harbor Quartet"],
        year: 2024,
        genres: ["Jazz", "Electronic"],
        styles: ["Nu-Jazz", "Ambient"],
        label: "Warm Groove",
        catno: "WG-012",
        formats: [{ name: "Vinyl", qty: "1", text: "Translucent Amber w/ Black Splatter", descriptions: ["LP", "Album", "Limited Edition"] }],
        coverStyle: "amber_sun",
        subtitle: '12" Splatter LP',
        tracklist: makeTracks(
          ["A1", "A2", "A3", "B1", "B2", "B3"],
          ["Warm Filament", "Late Ferry", "Copper Horizon", "Rain on Cedar", "Tape Loop IV", "Harbor Exit"],
        ),
        paidUsd: 32,
        marketUsd: 46,
        dateAdded: "2026-12-10T10:00:00Z",
        series: { name: "Analog Sessions", media_type: "other" },
        pressingOverride: makePressingOverride(-101, "1lp", [
          {
            label: "Translucent Amber w/ Black Splatter",
            finish: "splatter",
            base: "#c97a2c",
            secondary: "#151619",
            tertiary: "#f0b458",
          },
        ]),
        sandbox_source: "preset",
        sandbox_preset: "mixed",
        sandbox_label: '12" Splatter',
      }),
      makeSandboxRelease({
        id: -102,
        title: "Cobalt Tides EP",
        artists: ["Mina Takahashi"],
        year: 2023,
        genres: ["Electronic"],
        styles: ["Downtempo"],
        label: "North Pier",
        catno: "NP-010",
        formats: [{ name: "Vinyl", qty: "1", text: "Cobalt Blue", descriptions: ['10"', "EP"] }],
        coverStyle: "cobalt_arc",
        subtitle: '10" Coloured EP',
        tracklist: makeTracks(
          ["A1", "A2", "B1", "B2"],
          ["Breakwater", "Blue Glass", "Harbor Bells", "Low Tide"],
        ),
        paidUsd: 22,
        marketUsd: 29,
        dateAdded: "2026-12-09T10:00:00Z",
        series: { name: "Midnight Drift", media_type: "game" },
        sandbox_source: "preset",
        sandbox_preset: "mixed",
        sandbox_label: '10" EP',
      }),
      makeSandboxRelease({
        id: -103,
        title: "Red Line Runner",
        artists: ["The Signalmen"],
        year: 2022,
        genres: ["Rock"],
        styles: ["Post-Punk"],
        label: "Metro Cut",
        catno: "MC-007",
        formats: [{ name: "Vinyl", qty: "1", text: "Crimson Red", descriptions: ['7"', "Single", "45 RPM"] }],
        coverStyle: "crimson_grid",
        subtitle: '7" Single',
        tracklist: makeTracks(["A1", "B1"], ["Red Line Runner", "Platform Echo (Dub)"]),
        paidUsd: 14,
        marketUsd: 21,
        dateAdded: "2026-12-08T10:00:00Z",
        series: { name: "Midnight Drift", media_type: "game" },
        sandbox_source: "preset",
        sandbox_preset: "mixed",
        sandbox_label: '7" Single',
      }),
      makeSandboxRelease({
        id: -104,
        title: "Greenhouse Nocturnes",
        artists: ["Linden Trio"],
        year: 2024,
        genres: ["Jazz"],
        styles: ["Contemporary Jazz"],
        label: "Glasshouse",
        catno: "GH-104",
        formats: [{ name: "CD", qty: "1", text: "Jewel Case", descriptions: ["Album"] }],
        coverStyle: "sage_wave",
        subtitle: "CD Jewel Case",
        tracklist: makeTracks(
          ["1", "2", "3", "4", "5", "6"],
          ["Morning Mist", "Fern Shadow", "Glass Ceiling", "Warm Soil", "Dusk Chorus", "Closing Latch"],
        ),
        paidUsd: 15,
        marketUsd: 19,
        dateAdded: "2026-12-07T10:00:00Z",
        series: { name: "Analog Sessions", media_type: "other" },
        sandbox_source: "preset",
        sandbox_preset: "mixed",
        sandbox_label: "CD Jewel",
      }),
      makeSandboxRelease({
        id: -105,
        title: "Violet Overpass",
        artists: ["K. Nakamura"],
        year: 2025,
        genres: ["Electronic", "Stage & Screen"],
        styles: ["Synthwave", "Soundtrack"],
        label: "Arcane Audio",
        catno: "AA-205",
        formats: [{ name: "CD", qty: "1", text: "Digipak", descriptions: ["Album", "Digipak"] }],
        coverStyle: "velvet_rings",
        subtitle: "CD Digipak",
        tracklist: makeTracks(
          ["1", "2", "3", "4", "5", "6"],
          ["Overpass Entry", "Sodium Vapor", "Static Bloom", "Night Toll", "Rain Reflector", "Terminal Light"],
        ),
        paidUsd: 18,
        marketUsd: 24,
        dateAdded: "2026-12-06T10:00:00Z",
        series: { name: "Midnight Drift", media_type: "game" },
        sandbox_source: "preset",
        sandbox_preset: "mixed",
        sandbox_label: "CD Digipak",
      }),
      makeSandboxRelease({
        id: -106,
        title: "Prism Observatory (Deluxe)",
        artists: ["Sora Ensemble"],
        year: 2024,
        genres: ["Classical", "Electronic"],
        styles: ["Modern Classical"],
        label: "Meridian",
        catno: "MR-206",
        formats: [{ name: "CD", qty: "2", text: "Double Jewel Case", descriptions: ["Album", "Deluxe Edition"] }],
        coverStyle: "obsidian_prism",
        subtitle: "2×CD Deluxe Set",
        tracklist: makeTracks(
          ["1-1", "1-2", "1-3", "1-4", "2-1", "2-2", "2-3", "2-4"],
          [
            "Aperture I",
            "Refraction Study",
            "Zenith Waltz",
            "Glass Dome",
            "Transit (Live)",
            "Redshift Sketch",
            "Quiet Meridian",
            "Solar Decay",
          ],
        ),
        paidUsd: 26,
        marketUsd: 34,
        dateAdded: "2026-12-05T10:00:00Z",
        series: { name: "Analog Sessions", media_type: "other" },
        sandbox_source: "preset",
        sandbox_preset: "mixed",
        sandbox_label: "2×CD Set",
      }),
      makeSandboxRelease({
        id: -107,
        title: "Ochre Highway Mix",
        artists: ["Desert Radio"],
        year: 2021,
        genres: ["Funk / Soul"],
        styles: ["Instrumental"],
        label: "Chrome Dub",
        catno: "CDT-07",
        formats: [{ name: "Cassette", qty: "1", text: "Amber Shell", descriptions: ["Album"] }],
        coverStyle: "ochre_stripe",
        subtitle: "Cassette Album",
        tracklist: makeTracks(
          ["A1", "A2", "A3", "B1", "B2", "B3"],
          ["Dusty Mile", "Rest Stop", "Warm Asphalt", "Night Mile", "Diner Neon", "Static Out"],
        ),
        paidUsd: 12,
        marketUsd: 18,
        dateAdded: "2026-12-04T10:00:00Z",
        series: { name: "Midnight Drift", media_type: "game" },
        sandbox_source: "preset",
        sandbox_preset: "mixed",
        sandbox_label: "Cassette",
      }),
      makeSandboxRelease({
        id: -108,
        title: "Monolith Lossless Archive",
        artists: ["Studio Boreal"],
        year: 2025,
        genres: ["Electronic"],
        styles: ["Ambient"],
        label: "Self-Released",
        catno: "SB-FLAC",
        formats: [{ name: "File", qty: "1", text: "24-bit / 96kHz", descriptions: ["FLAC", "Album"] }],
        coverStyle: "ivory_mono",
        subtitle: "Digital FLAC",
        tracklist: makeTracks(
          ["1", "2", "3", "4", "5", "6"],
          ["Room Tone", "Soft Pluck", "Concrete Hall", "Wool Felt", "Air Vent", "Close Mic"],
        ),
        paidUsd: 10,
        marketUsd: 10,
        dateAdded: "2026-12-03T10:00:00Z",
        series: { name: "Analog Sessions", media_type: "other" },
        sandbox_source: "preset",
        sandbox_preset: "mixed",
        sandbox_label: "Digital FLAC",
      }),
    ];
  }

  if (presetId === "cd_only") {
    return [
      makeSandboxRelease({
        id: -109,
        title: "Compact Archive Vol. I",
        artists: ["Alder Chamber"],
        year: 2019,
        genres: ["Classical"],
        styles: ["Chamber"],
        label: "Silver Pit",
        catno: "CA-001",
        formats: [{ name: "CD", qty: "1", text: "Jewel Case", descriptions: ["Album"] }],
        coverStyle: "cobalt_arc",
        subtitle: "CD Jewel Case",
        tracklist: makeTracks(["1", "2", "3", "4"], ["Prelude", "Allegro", "Nocturne", "Coda"]),
        paidUsd: 14,
        marketUsd: 18,
        dateAdded: "2026-12-02T10:00:00Z",
        series: { name: "Compact Archive", media_type: "other" },
        sandbox_source: "preset",
        sandbox_preset: "cd_only",
        sandbox_label: "CD Jewel",
      }),
      makeSandboxRelease({
        id: -110,
        title: "Compact Archive Vol. II",
        artists: ["Alder Chamber"],
        year: 2020,
        genres: ["Classical"],
        styles: ["Minimal"],
        label: "Silver Pit",
        catno: "CA-002",
        formats: [{ name: "CD", qty: "1", text: "Jewel Case", descriptions: ["Album"] }],
        coverStyle: "amber_sun",
        subtitle: "CD Jewel Case",
        tracklist: makeTracks(["1", "2", "3", "4"], ["Pulse I", "Pulse II", "Drift", "Rest"]),
        paidUsd: 14,
        marketUsd: 20,
        dateAdded: "2026-12-01T10:00:00Z",
        series: { name: "Compact Archive", media_type: "other" },
        sandbox_source: "preset",
        sandbox_preset: "cd_only",
        sandbox_label: "CD Jewel",
      }),
      makeSandboxRelease({
        id: -111,
        title: "Compact Archive Vol. III",
        artists: ["E. Watanabe"],
        year: 2022,
        genres: ["Jazz"],
        styles: ["Modal"],
        label: "Paperfold",
        catno: "CA-003",
        formats: [{ name: "CD", qty: "1", text: "Digipak", descriptions: ["Album", "Digipak"] }],
        coverStyle: "sage_wave",
        subtitle: "CD Digipak",
        tracklist: makeTracks(["1", "2", "3", "4"], ["Cedar Room", "Brushwork", "Quiet Fifth", "Outro"]),
        paidUsd: 16,
        marketUsd: 22,
        dateAdded: "2026-11-30T10:00:00Z",
        series: { name: "Compact Archive", media_type: "other" },
        sandbox_source: "preset",
        sandbox_preset: "cd_only",
        sandbox_label: "CD Digipak",
      }),
      makeSandboxRelease({
        id: -112,
        title: "Compact Archive Master (SACD)",
        artists: ["S. Lindqvist"],
        year: 2024,
        genres: ["Classical", "Jazz"],
        styles: ["Audiophile"],
        label: "High Density",
        catno: "CA-004",
        formats: [{ name: "SACD", qty: "1", text: "Cardboard Sleeve", descriptions: ["Album", "Cardboard Sleeve"] }],
        coverStyle: "ivory_mono",
        subtitle: "SACD Sleeve",
        tracklist: makeTracks(["1", "2", "3", "4"], ["Ribbon Mic", "Hall Decay", "Double Bass", "Final Chord"]),
        paidUsd: 28,
        marketUsd: 38,
        dateAdded: "2026-11-29T10:00:00Z",
        series: { name: "Compact Archive", media_type: "other" },
        sandbox_source: "preset",
        sandbox_preset: "cd_only",
        sandbox_label: "SACD Sleeve",
      }),
    ];
  }

  return [
    makeSandboxRelease({
      id: -113,
      title: "Five-Disc Anthology Box",
      artists: ["Northstar Collective"],
      year: 2024,
      genres: ["Stage & Screen", "Electronic"],
      styles: ["Soundtrack", "Ambient"],
      label: "Archive Editions",
      catno: "AE-BOX-05",
      formats: [{ name: "Vinyl", qty: "5", text: "Amber / Cobalt / Crimson / Emerald / Clear", descriptions: ["LP", "Box Set", "Numbered"] }],
      coverStyle: "obsidian_prism",
      subtitle: "5×LP Box Set",
      tracklist: makeTracks(
        ["A1", "B1", "C1", "D1", "E1", "F1", "G1", "H1", "I1", "J1"],
        [
          "Volume I Opening",
          "Volume I Finale",
          "Volume II Opening",
          "Volume II Finale",
          "Volume III Opening",
          "Volume III Finale",
          "Volume IV Opening",
          "Volume IV Finale",
          "Volume V Opening",
          "Volume V Epilogue",
        ],
      ),
      paidUsd: 145,
      marketUsd: 195,
      dateAdded: "2026-11-28T10:00:00Z",
      edition: { number: "001", total: 100, note: "Numbered sandbox box set" },
      sandbox_source: "preset",
      sandbox_preset: "edge_cases",
      sandbox_label: "5×LP Box",
    }),
    makeSandboxRelease({
      id: -114,
      title: "交響組曲「クロノ・セッションズ」— Complete Orchestral & Acoustic Collector's Anniversary Edition Vol. IV",
      artists: ["東京アコースティック・アンサンブル"],
      year: 2025,
      genres: ["Classical", "Stage & Screen"],
      styles: ["Soundtrack", "Symphonic"],
      label: "Chrono Works",
      catno: "CW-0404",
      formats: [{ name: "Vinyl", qty: "1", text: "Liquid Filled Clear w/ Teal Oil", descriptions: ["LP", "Album", "Limited Edition"] }],
      coverStyle: "velvet_rings",
      subtitle: "Liquid Fill LP",
      tracklist: makeTracks(
        ["A1", "A2", "A3", "B1", "B2", "B3"],
        [
          "序曲・時の時計 (Overture)",
          "翡翠の回廊 (Jade Corridor)",
          "蒼い残響 (Azure Echo)",
          "琥珀の記憶 (Amber Memory)",
          "星屑の交響 (Starlight Movement)",
          "終曲・新しい朝 (Dawn Finale)",
        ],
      ),
      paidUsd: 88,
      marketUsd: 132,
      dateAdded: "2026-11-27T10:00:00Z",
      pressingOverride: makePressingOverride(-114, "1lp", [
        {
          label: "Clear Shell w/ Teal Oil",
          finish: "liquid",
          base: "#c4c9cf",
          secondary: "#2a7c8c",
          tertiary: "#8ad4e0",
        },
      ]),
      sandbox_source: "preset",
      sandbox_preset: "edge_cases",
      sandbox_label: "CJK + Liquid",
    }),
    makeSandboxRelease({
      id: -115,
      title: "Unpictured Test Pressing",
      artists: ["Anonymous Lathe"],
      year: 2023,
      genres: ["Electronic"],
      styles: ["Dub"],
      label: "White Label",
      catno: "WL-000",
      formats: [{ name: "Vinyl", qty: "1", text: "Classic Black", descriptions: ["LP", "Test Pressing"] }],
      coverStyle: "none",
      tracklist: makeTracks(["A1", "A2", "B1", "B2"], ["Cut 01", "Cut 02", "Cut 03", "Cut 04"]),
      paidUsd: 40,
      marketUsd: 55,
      dateAdded: "2026-11-26T10:00:00Z",
      sandbox_source: "preset",
      sandbox_preset: "edge_cases",
      sandbox_label: "No Cover",
    }),
    makeSandboxRelease({
      id: -116,
      title: "Hybrid LP + Bonus Disc",
      artists: ["Dual Format Band"],
      year: 2024,
      genres: ["Rock", "Electronic"],
      styles: ["Indie Rock"],
      label: "Bundle Press",
      catno: "BP-016",
      formats: [
        { name: "Vinyl", qty: "1", text: "Smoke Grey", descriptions: ["LP"] },
        { name: "CD", qty: "1", text: "Bonus Disc", descriptions: ["Album"] },
      ],
      coverStyle: "ochre_stripe",
      subtitle: "LP + Bonus CD",
      tracklist: makeTracks(
        ["LP-A1", "LP-A2", "LP-B1", "LP-B2", "CD-1", "CD-2", "CD-3"],
        [
          "Side A Opener",
          "Vinyl Drift",
          "Side B Pulse",
          "Runout Groove",
          "Bonus Demo I",
          "Bonus Demo II",
          "Live Radio Session",
        ],
      ),
      paidUsd: 38,
      marketUsd: 48,
      dateAdded: "2026-11-25T10:00:00Z",
      sandbox_source: "preset",
      sandbox_preset: "edge_cases",
      sandbox_label: "LP + CD",
    }),
  ];
}

function buildCustomFormats(medium: SandboxCustomMedium, discCount: number): FormatInfo[] {
  const qty = String(Math.max(1, Math.min(6, discCount)));
  switch (medium) {
    case "vinyl_12":
      return [{ name: "Vinyl", qty, text: "", descriptions: ["LP", "Album"] }];
    case "vinyl_10":
      return [{ name: "Vinyl", qty, text: "", descriptions: ['10"', "EP"] }];
    case "vinyl_7":
      return [{ name: "Vinyl", qty, text: "", descriptions: ['7"', "Single", "45 RPM"] }];
    case "vinyl_boxset":
      return [{ name: "Vinyl", qty: String(Math.max(2, Math.min(6, discCount))), text: "", descriptions: ["LP", "Box Set"] }];
    case "vinyl_plus_cd":
      return [
        { name: "Vinyl", qty, text: "", descriptions: ["LP"] },
        { name: "CD", qty: "1", text: "Bonus Disc", descriptions: ["Album"] },
      ];
    case "cd_jewel":
      return [{ name: "CD", qty, text: "Jewel Case", descriptions: ["Album"] }];
    case "cd_digipak":
      return [{ name: "CD", qty, text: "Digipak", descriptions: ["Album", "Digipak"] }];
    case "sacd_jewel":
      return [{ name: "SACD", qty, text: "Jewel Case", descriptions: ["Album"] }];
    case "cassette":
      return [{ name: "Cassette", qty, text: "Clear Shell", descriptions: ["Album"] }];
    case "digital":
      return [{ name: "File", qty: "1", text: "24-bit FLAC", descriptions: ["FLAC", "Album"] }];
    case "dvd":
      return [{ name: "DVD", qty, text: "", descriptions: ["Album"] }];
    case "bluray":
      return [{ name: "Blu-ray", qty, text: "", descriptions: ["Album"] }];
  }
}

function buildCustomTracklist(medium: SandboxCustomMedium, discCount: number): TrackItem[] {
  const n = Math.max(1, Math.min(6, discCount));
  if (medium === "vinyl_plus_cd") {
    const pos: string[] = [];
    for (let i = 0; i < n; i++) {
      const a = String.fromCharCode(65 + i * 2);
      const b = String.fromCharCode(66 + i * 2);
      pos.push(`LP-${a}1`, `LP-${a}2`, `LP-${b}1`, `LP-${b}2`);
    }
    pos.push("CD-1", "CD-2", "CD-3");
    return makeTracks(pos, pos.map((_, idx) => `Track ${idx + 1}`));
  }
  if (medium === "vinyl_7") {
    const pos: string[] = [];
    for (let i = 0; i < n; i++) {
      pos.push(`${String.fromCharCode(65 + i * 2)}1`, `${String.fromCharCode(66 + i * 2)}1`);
    }
    return makeTracks(pos, pos.map((p, idx) => (idx === 0 ? "A-Side Single" : `Track ${p}`)));
  }
  if (
    medium === "vinyl_12" ||
    medium === "vinyl_10" ||
    medium === "vinyl_boxset" ||
    medium === "cassette"
  ) {
    const perSide = n === 1 ? 3 : 2;
    const pos: string[] = [];
    for (let i = 0; i < n; i++) {
      const a = String.fromCharCode(65 + i * 2);
      const b = String.fromCharCode(66 + i * 2);
      for (let t = 1; t <= perSide; t++) pos.push(`${a}${t}`);
      for (let t = 1; t <= perSide; t++) pos.push(`${b}${t}`);
    }
    return makeTracks(pos, pos.map((_, idx) => `Mock Track ${idx + 1}`));
  }
  if (medium === "digital" || n === 1) {
    return makeTracks(
      ["1", "2", "3", "4", "5", "6"],
      ["Opening", "Signal", "Nocturne", "Interlude", "Echoes", "Closing"],
    );
  }
  const pos: string[] = [];
  for (let d = 1; d <= n; d++) {
    for (let t = 1; t <= 3; t++) {
      pos.push(`${d}-${t}`);
    }
  }
  return makeTracks(pos, pos.map((_, idx) => `Disc Track ${idx + 1}`));
}

export function createCustomSandboxRelease(
  input: SandboxCustomInput,
  id: number,
): SandboxRelease {
  const safeId = id < 0 ? Math.trunc(id) : -Math.max(1001, Math.abs(Math.trunc(id)));
  const mediumMeta = SANDBOX_CUSTOM_MEDIUMS.find((m) => m.id === input.medium);
  const discCount = mediumMeta?.supportsDiscCount
    ? Math.max(1, Math.min(6, Math.trunc(input.discCount || 1)))
    : 1;
  const effectiveCount = input.medium === "vinyl_boxset" ? Math.max(2, discCount) : discCount;
  const formats = buildCustomFormats(input.medium, effectiveCount);
  const isVinyl = Boolean(mediumMeta?.isVinyl);

  let pressingOverride: PressingOverrideRecord | null = null;
  if (isVinyl && (input.finish !== "black" || input.baseColor.toLowerCase() !== "#151619")) {
    const packaging: PressingOverrideRecord["packaging"] =
      input.medium === "vinyl_boxset" || effectiveCount >= 4
        ? "boxset"
        : effectiveCount === 3
          ? "3lp"
          : effectiveCount === 2
            ? "2lp"
            : "1lp";
    const discs = Array.from({ length: effectiveCount }, (_, idx) => ({
      label:
        effectiveCount > 1
          ? `Disc ${idx + 1} · ${input.finish}`
          : input.finish === "black"
            ? "Custom Black"
            : input.finish.charAt(0).toUpperCase() + input.finish.slice(1),
      finish: input.finish,
      base: input.baseColor || "#c97a2c",
      secondary: input.secondaryColor || "#151619",
    }));
    pressingOverride = makePressingOverride(safeId, packaging, discs);
  }

  const trimmedSeries = (input.seriesName ?? "").trim();
  const editionNumber = (input.editionNumber ?? "").trim();
  const editionTotal =
    typeof input.editionTotal === "number" && Number.isFinite(input.editionTotal) && input.editionTotal > 0
      ? Math.trunc(input.editionTotal)
      : null;

  const basePrice = isVinyl ? 28 + effectiveCount * 10 : input.medium === "digital" ? 10 : 16 + (effectiveCount - 1) * 6;

  return makeSandboxRelease({
    id: safeId,
    title: input.title.trim() || "Untitled Mock Release",
    artists: [input.artist.trim() || "Sandbox Artist"],
    year: input.year && Number.isFinite(input.year) ? Math.trunc(input.year) : 2025,
    genres: [isVinyl ? "Electronic" : "Jazz"],
    styles: ["Sandbox Mock"],
    label: "Sandbox Press",
    catno: `SB-${Math.abs(safeId)}`,
    formats,
    coverStyle: input.coverStyle,
    subtitle: mediumMeta?.label ?? "Mock Release",
    customCoverDataUrl: input.customCoverDataUrl,
    tracklist: buildCustomTracklist(input.medium, effectiveCount),
    paidUsd: basePrice,
    marketUsd: round2(basePrice * 1.25),
    dateAdded: new Date().toISOString(),
    series: trimmedSeries
      ? { name: trimmedSeries, media_type: input.seriesMediaType ?? "other" }
      : null,
    edition: editionNumber
      ? { number: editionNumber, total: editionTotal }
      : null,
    pressingOverride,
    sandbox_source: "custom",
    sandbox_label: mediumMeta?.label ?? "Custom",
  });
}

const DISCOGS_RELEASE_URL_RE =
  /^(?:https?:\/\/)?(?:www\.)?discogs\.com\/(?:[a-z]{2}\/)?(?:sell\/)?release\/(\d+)(?:[-/?#].*)?$/i;
const DISCOGS_MASTER_URL_RE =
  /^(?:https?:\/\/)?(?:www\.)?discogs\.com\/(?:[a-z]{2}\/)?master\/(\d+)(?:[-/?#].*)?$/i;
const DISCOGS_BARE_RELEASE_RE = /^(?:\[r(\d+)\]|r(\d+)|(\d+))$/i;
const DISCOGS_BARE_MASTER_RE = /^(?:\[m(\d+)\]|m(\d+))$/i;

export function parseDiscogsRefHint(
  raw: string,
): { kind: "release" | "master"; id: number } | null {
  const text = raw.trim();
  if (!text) return null;
  const patterns: Array<["release" | "master", RegExp]> = [
    ["release", DISCOGS_RELEASE_URL_RE],
    ["master", DISCOGS_MASTER_URL_RE],
    ["release", DISCOGS_BARE_RELEASE_RE],
    ["master", DISCOGS_BARE_MASTER_RE],
  ];
  for (const [kind, re] of patterns) {
    const match = text.match(re);
    if (!match) continue;
    const digits = match.slice(1).find(Boolean);
    if (!digits) return null;
    const id = Number.parseInt(digits, 10);
    return Number.isSafeInteger(id) && id > 0 ? { kind, id } : null;
  }
  return null;
}

export function importDiscogsReleaseToSandbox(
  detail: ReleaseDetail,
  id: number,
): SandboxRelease {
  const safeId = id < 0 ? Math.trunc(id) : -Math.max(1001, Math.abs(Math.trunc(id)));
  const now = new Date().toISOString();
  const fallbackPrice =
    typeof detail.lowest_price === "number" && detail.lowest_price > 0
      ? round2(detail.lowest_price)
      : 20;

  return {
    ...detail,
    instance_id: safeId,
    release_id: safeId,
    formats: (detail.formats ?? []).map((f) => ({
      ...f,
      descriptions: [...(f.descriptions ?? [])],
    })),
    tracklist: (detail.tracklist ?? []).map((t) => ({ ...t })),
    track_titles: [...(detail.track_titles ?? [])],
    pressing_override: null,
    receipts: [],
    receipt_count: 0,
    date_added: now,
    purchase: detail.purchase
      ? { ...detail.purchase, release_id: safeId }
      : {
          release_id: safeId,
          price_usd: fallbackPrice,
          retailer: "Discogs Sandbox",
          purchase_date: now.slice(0, 10),
          currency: "USD",
          original_amount: fallbackPrice,
          notes: `Imported from Discogs release #${detail.release_id}`,
          no_receipt: true,
          created_at: now,
          updated_at: now,
        },
    edition: detail.edition ? { ...detail.edition, release_id: safeId } : null,
    series: detail.series ? { ...detail.series } : null,
    cover_palette: detail.cover_palette ? { ...detail.cover_palette } : null,
    sandbox_source: "discogs",
    sandbox_label: `Discogs #${detail.release_id}`,
  };
}

export function getCloneSourceDiscCount(
  sourceDetail: Pick<ReleaseDetail, "formats" | "pressing_override">,
): number {
  return Math.min(
    8,
    Math.max(
      1,
      resolveVinylPressing(sourceDetail.formats ?? [], sourceDetail.pressing_override ?? null)
        .discCount,
    ),
  );
}

function extractVinylSideLetter(position: string | undefined): string | null {
  const pos = (position || "").trim().toUpperCase();
  const prefixed = pos.match(/^(?:LP|EP|VINYL)\s*\d*\s*[-–.:]\s*([A-P])\d*/);
  if (prefixed) return prefixed[1];
  const plain = pos.match(/^([A-P])\d*/);
  return plain ? plain[1] : null;
}

function distributeEvenly<T>(items: T[], bucketCount: number): Array<{ bucketIdx: number; itemIdx: number; item: T }> {
  const total = items.length;
  const buckets = Math.max(1, bucketCount);
  if (total === 0) return [];
  const base = Math.floor(total / buckets);
  const rem = total % buckets;
  const result: Array<{ bucketIdx: number; itemIdx: number; item: T }> = [];
  let cursor = 0;
  for (let b = 0; b < buckets; b++) {
    const size = base + (b < rem ? 1 : 0);
    for (let i = 0; i < size && cursor < total; i++) {
      result.push({ bucketIdx: b, itemIdx: i, item: items[cursor] });
      cursor += 1;
    }
  }
  return result;
}

function adaptTracklistForClone(
  tracklist: TrackItem[],
  targetFormat: SandboxCloneFormat,
  targetDiscCount: number,
): TrackItem[] {
  const realTracks = (tracklist ?? []).filter((t) => t.type !== "heading");
  const discs = Math.min(8, Math.max(1, Math.trunc(targetDiscCount || 1)));
  const cloneMeta = (t: TrackItem, position: string): TrackItem => ({
    ...t,
    position,
  });

  if (targetFormat === "digital") {
    return realTracks.map((t, idx) => cloneMeta(t, String(idx + 1)));
  }

  const sideLetters = realTracks.map((t) => extractVinylSideLetter(t.position));
  const allHaveSides = realTracks.length > 0 && sideLetters.every((l): l is string => l !== null);
  const letterDiscNumbers = allHaveSides
    ? sideLetters.map((l) => Math.floor((l.charCodeAt(0) - 65) / 2) + 1)
    : [];
  const maxLetterDisc = letterDiscNumbers.length > 0 ? Math.max(...letterDiscNumbers) : 0;

  if (
    targetFormat === "cd_jewel" ||
    targetFormat === "cd_digipak" ||
    targetFormat === "cd_2x" ||
    targetFormat === "dvd" ||
    targetFormat === "bluray"
  ) {
    if (discs === 1) {
      return realTracks.map((t, idx) => cloneMeta(t, String(idx + 1)));
    }
    if (allHaveSides && maxLetterDisc === discs) {
      const counters = new Map<number, number>();
      return realTracks.map((t, idx) => {
        const discNum = letterDiscNumbers[idx];
        const trackNum = (counters.get(discNum) ?? 0) + 1;
        counters.set(discNum, trackNum);
        return cloneMeta(t, `${discNum}-${trackNum}`);
      });
    }
    return distributeEvenly(realTracks, discs).map(({ bucketIdx, itemIdx, item }) =>
      cloneMeta(item, `${bucketIdx + 1}-${itemIdx + 1}`),
    );
  }

  if (targetFormat === "vinyl_7") {
    if (discs === 1) {
      const subset = realTracks.slice(0, 4);
      if (subset.length === 1) return [cloneMeta(subset[0], "A1")];
      if (subset.length === 2) return [cloneMeta(subset[0], "A1"), cloneMeta(subset[1], "B1")];
      if (subset.length === 3) {
        return [
          cloneMeta(subset[0], "A1"),
          cloneMeta(subset[1], "A2"),
          cloneMeta(subset[2], "B1"),
        ];
      }
      return subset.map((t, idx) => cloneMeta(t, idx < 2 ? `A${idx + 1}` : `B${idx - 1}`));
    }
    const sideCount = Math.min(16, discs * 2);
    return distributeEvenly(realTracks, sideCount).map(({ bucketIdx, itemIdx, item }) =>
      cloneMeta(item, `${String.fromCharCode(65 + bucketIdx)}${itemIdx + 1}`),
    );
  }

  // cassette or vinyl_10: keep side letters when disc count matches, else distribute evenly across 2 sides per disc
  if (allHaveSides && maxLetterDisc === discs) {
    return realTracks.map((t) => ({ ...t }));
  }
  const sideCount = Math.min(16, discs * 2);
  return distributeEvenly(realTracks, sideCount).map(({ bucketIdx, itemIdx, item }) =>
    cloneMeta(item, `${String.fromCharCode(65 + bucketIdx)}${itemIdx + 1}`),
  );
}

function buildCloneFormats(
  targetFormat: SandboxCloneFormat,
  targetDiscCount: number,
  sourceHadBoxSet: boolean,
): { formats: FormatInfo[]; label: string; isVinyl: boolean } {
  const discs = Math.min(8, Math.max(1, Math.trunc(targetDiscCount || 1)));
  const qty = String(discs);
  const prefix = discs > 1 ? `${discs}×` : "";
  const maybeBox = discs >= 4 || (sourceHadBoxSet && discs >= 2) ? ["Box Set"] : [];

  switch (targetFormat) {
    case "cd_jewel":
      return {
        formats: [{ name: "CD", qty, text: "Jewel Case", descriptions: ["Album", ...maybeBox] }],
        label: `${prefix}CD Jewel`,
        isVinyl: false,
      };
    case "cd_digipak":
      return {
        formats: [
          { name: "CD", qty, text: "Digipak", descriptions: ["Album", "Digipak", ...maybeBox] },
        ],
        label: `${prefix}CD Digipak`,
        isVinyl: false,
      };
    case "cd_2x":
      return {
        formats: [
          {
            name: "CD",
            qty,
            text: discs >= 4 ? "Multi-Disc Jewel Case" : "Double Jewel Case",
            descriptions: ["Album", "Deluxe Edition", ...maybeBox],
          },
        ],
        label: `${prefix}CD`,
        isVinyl: false,
      };
    case "cassette":
      return {
        formats: [{ name: "Cassette", qty, text: "Clear Shell", descriptions: ["Album", ...maybeBox] }],
        label: `${prefix}Cassette`,
        isVinyl: false,
      };
    case "digital":
      return {
        formats: [{ name: "File", qty: "1", text: "FLAC", descriptions: ["FLAC", "Album"] }],
        label: "Digital",
        isVinyl: false,
      };
    case "vinyl_7":
      return {
        formats: [
          { name: "Vinyl", qty, text: "", descriptions: ['7"', "Single", "45 RPM", ...maybeBox] },
        ],
        label: `${prefix}7" Single`,
        isVinyl: true,
      };
    case "vinyl_10":
      return {
        formats: [{ name: "Vinyl", qty, text: "", descriptions: ['10"', "EP", ...maybeBox] }],
        label: `${prefix}10" EP`,
        isVinyl: true,
      };
    case "dvd":
      return {
        formats: [{ name: "DVD", qty, text: "", descriptions: ["Album", ...maybeBox] }],
        label: `${prefix}DVD`,
        isVinyl: false,
      };
    case "bluray":
      return {
        formats: [{ name: "Blu-ray", qty, text: "", descriptions: ["Album", ...maybeBox] }],
        label: `${prefix}Blu-ray`,
        isVinyl: false,
      };
  }
}

export function resolveCloneTargetDiscCount(
  targetFormat: SandboxCloneFormat,
  sourceDiscCount: number,
  discCountOverride?: number | null,
): number {
  const safeSource = Math.min(8, Math.max(1, Math.trunc(sourceDiscCount || 1)));
  const override =
    typeof discCountOverride === "number" && Number.isFinite(discCountOverride)
      ? Math.min(8, Math.max(1, Math.trunc(discCountOverride)))
      : null;
  if (targetFormat === "digital") return 1;
  if (targetFormat === "cd_2x") return override ?? 2;
  if (targetFormat === "vinyl_7") return override ?? 1;
  return override ?? safeSource;
}

export function cloneReleaseToSandbox(
  sourceDetail: ReleaseDetail,
  targetFormat: SandboxCloneFormat,
  id: number,
  customTitle?: string,
  discCountOverride?: number | null,
): SandboxRelease {
  const safeId = id < 0 ? Math.trunc(id) : -Math.max(1001, Math.abs(Math.trunc(id)));
  const sourceDiscCount = getCloneSourceDiscCount(sourceDetail);
  const targetDiscCount = resolveCloneTargetDiscCount(
    targetFormat,
    sourceDiscCount,
    discCountOverride,
  );
  const sourceHadBoxSet = (sourceDetail.formats ?? []).some(
    (f) =>
      /box\s*set/i.test(f.name || "") ||
      (f.descriptions ?? []).some((d) => /box\s*set/i.test(d)) ||
      /box/i.test(f.text || ""),
  );
  const { formats, label, isVinyl } = buildCloneFormats(
    targetFormat,
    targetDiscCount,
    sourceHadBoxSet,
  );
  const adaptedTracks = adaptTracklistForClone(
    sourceDetail.tracklist ?? [],
    targetFormat,
    targetDiscCount,
  );
  const title = (customTitle ?? "").trim() || `${sourceDetail.title} (${label})`;
  const clonedOverride: PressingOverrideRecord | null =
    isVinyl && sourceDetail.pressing_override && sourceDetail.pressing_override.discs.length > 0
      ? {
          ...sourceDetail.pressing_override,
          release_id: safeId,
          packaging:
            targetDiscCount >= 4
              ? "boxset"
              : targetDiscCount === 3
                ? "3lp"
                : targetDiscCount === 2
                  ? "2lp"
                  : "1lp",
          discs: Array.from({ length: targetDiscCount }, (_, idx) => {
            const srcDisc =
              sourceDetail.pressing_override!.discs[
                idx % sourceDetail.pressing_override!.discs.length
              ];
            return { ...srcDisc };
          }),
        }
      : null;

  return {
    ...sourceDetail,
    instance_id: safeId,
    release_id: safeId,
    title,
    formats,
    tracklist: adaptedTracks,
    track_titles: adaptedTracks.map((t) => t.title),
    pressing_override: clonedOverride,
    receipts: [],
    receipt_count: 0,
    date_added: new Date().toISOString(),
    purchase: sourceDetail.purchase
      ? { ...sourceDetail.purchase, release_id: safeId }
      : {
          release_id: safeId,
          price_usd: 20,
          retailer: "Sandbox Clone",
          purchase_date: new Date().toISOString().slice(0, 10),
          currency: "USD",
          original_amount: 20,
          notes: `Cloned from #${sourceDetail.release_id}`,
          no_receipt: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
    edition: sourceDetail.edition ? { ...sourceDetail.edition, release_id: safeId } : null,
    series: sourceDetail.series ? { ...sourceDetail.series } : null,
    cover_palette: sourceDetail.cover_palette ? { ...sourceDetail.cover_palette } : null,
    sandbox_source: "clone",
    sandbox_label: label,
  };
}

export function cloneReleaseToSandboxFormats(
  sourceDetail: ReleaseDetail,
  targetFormats: SandboxCloneFormat[],
  startId: number,
  customTitle?: string,
  discCountOverride?: number | null,
): SandboxRelease[] {
  const safeStart =
    startId < 0 ? Math.trunc(startId) : -Math.max(1001, Math.abs(Math.trunc(startId)));
  const trimmedCustom = (customTitle ?? "").trim();
  const uniqueFormats = Array.from(new Set(targetFormats));
  const sourceDiscCount = getCloneSourceDiscCount(sourceDetail);
  const sourceHadBoxSet = (sourceDetail.formats ?? []).some(
    (f) =>
      /box\s*set/i.test(f.name || "") ||
      (f.descriptions ?? []).some((d) => /box\s*set/i.test(d)) ||
      /box/i.test(f.text || ""),
  );

  return uniqueFormats.map((fmt, idx) => {
    const targetDiscCount = resolveCloneTargetDiscCount(fmt, sourceDiscCount, discCountOverride);
    const { label } = buildCloneFormats(fmt, targetDiscCount, sourceHadBoxSet);
    const perFormatTitle =
      uniqueFormats.length === 1
        ? trimmedCustom || undefined
        : `${trimmedCustom || sourceDetail.title} (${label})`;
    return cloneReleaseToSandbox(
      sourceDetail,
      fmt,
      safeStart - idx,
      perFormatTitle,
      discCountOverride,
    );
  });
}

export function patchSandboxRelease(
  state: SandboxState,
  releaseId: number,
  patch: Partial<SandboxRelease>,
): SandboxState {
  if (releaseId >= 0) return state;
  const inCustom = state.customItems.some((item) => item.release_id === releaseId);
  if (inCustom) {
    return {
      ...state,
      customItems: state.customItems.map((item) =>
        item.release_id === releaseId
          ? { ...item, ...patch, release_id: item.release_id, instance_id: item.instance_id }
          : item,
      ),
    };
  }
  const key = String(releaseId);
  const prevOverride = state.presetOverrides?.[key] ?? {};
  return {
    ...state,
    presetOverrides: {
      ...(state.presetOverrides ?? {}),
      [key]: { ...prevOverride, ...patch },
    },
  };
}

export function getActiveSandboxReleases(state: SandboxState): SandboxRelease[] {
  if (!state.enabled) return [];
  const hidden = new Set(state.hiddenPresetIds ?? []);
  const overrides = state.presetOverrides ?? {};
  const presetItems = state.activePresets
    .flatMap((presetId) => buildPresetReleases(presetId))
    .filter((item) => !hidden.has(item.release_id))
    .map((item) => {
      const override = overrides[String(item.release_id)];
      return override
        ? { ...item, ...override, release_id: item.release_id, instance_id: item.instance_id }
        : item;
    });
  return [...state.customItems, ...presetItems];
}

export function mergeSandboxFacets(
  baseFacets: CollectionFacets,
  sandboxItems: ReleaseSummary[],
): CollectionFacets {
  if (sandboxItems.length === 0) return baseFacets;
  const genres = new Set(baseFacets.genres);
  const styles = new Set(baseFacets.styles);
  const retailers = new Set(baseFacets.retailers);
  const formats = new Set(baseFacets.formats);
  const artists = new Set(baseFacets.artists ?? []);
  const series = new Set(baseFacets.series ?? []);

  for (const item of sandboxItems) {
    item.genres.forEach((g) => g && genres.add(g));
    item.styles.forEach((s) => s && styles.add(s));
    if (item.purchase?.retailer) retailers.add(item.purchase.retailer);
    extractFormatTags(item.formats).forEach((t) => t && formats.add(t));
    extractCleanArtists(item.artists).forEach((a) => a && artists.add(a));
    if (item.series?.name) series.add(item.series.name);
  }

  return {
    ...baseFacets,
    genres: Array.from(genres).sort(),
    styles: Array.from(styles).sort(),
    retailers: Array.from(retailers).sort(),
    formats: Array.from(formats).sort(),
    artists: Array.from(artists).sort(),
    series: Array.from(series).sort(),
  };
}

export function extractSandboxPalettes(sandboxItems: SandboxRelease[]): CoverPaletteMap {
  const map: CoverPaletteMap = {};
  for (const item of sandboxItems) {
    if (item.cover_palette) {
      map[String(item.release_id)] = item.cover_palette;
    }
  }
  return map;
}

export async function downscaleImageFileToDataUrl(file: File, maxPx = 384): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });
  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const ratio = Math.min(1, maxPx / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(1, Math.round((img.naturalWidth || 1) * ratio));
      const h = Math.max(1, Math.round((img.naturalHeight || 1) * ratio));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(rawUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL("image/jpeg", 0.84));
    };
    img.onerror = () => reject(new Error("Unsupported image format."));
    img.src = rawUrl;
  });
}
