import type {
  CollectionFacets,
  CoverPaletteMap,
  ReleaseDetail,
  ReleaseSummary,
  SeriesMediaType,
  VinylFinishType,
} from "../types";
import { extractCleanArtists, extractFormatTags } from "./format";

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

const VALID_PRESETS = new Set<SandboxPresetId>(["mixed", "cd_only", "edge_cases"]);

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
      ? parsed.activePresets.filter((p): p is SandboxPresetId =>
          VALID_PRESETS.has(p as SandboxPresetId),
        )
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
