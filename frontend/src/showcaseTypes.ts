import type {
  CoverPaletteInfo,
  FormatInfo,
  LabelInfo,
  PressingOverrideRecord,
  SeriesMediaType,
  TrackItem,
  VideoItem,
} from "./types";

export type ShowcaseSortKey = "purchase_date" | "title" | "artist" | "year" | "disc_count";

export interface ShowcaseSeriesTag {
  name: string;
  media_type: SeriesMediaType;
}

export interface ShowcaseEditionInfo {
  edition_number: string | null;
  edition_total: number | null;
}

export interface ShowcaseRelease {
  release_id: number;
  title: string;
  artists: string[];
  year: number | null;
  genres: string[];
  styles: string[];
  labels: LabelInfo[];
  formats: FormatInfo[];
  cover_image: string | null;
  thumb: string | null;
  cover_palette: CoverPaletteInfo | null;
  series: ShowcaseSeriesTag | null;
  pressing_override: PressingOverrideRecord | null;
  edition?: ShowcaseEditionInfo | null;
  track_titles: string[];
  tracklist: TrackItem[];
  videos: VideoItem[];
  disc_count: number;
  external_listen_url?: string | null;
  external_listen_label?: string | null;
  purchase_date?: string | null;
}

export interface ShowcaseFacets {
  genres: string[];
  styles: string[];
  formats: string[];
  artists: string[];
  series: string[];
}

export interface ShowcaseCollectionData {
  title: string;
  github_url?: string | null;
  generated_at: string;
  total_records: number;
  total_discs: number;
  items: ShowcaseRelease[];
  facets: ShowcaseFacets;
}

export interface ShowcaseStatusResponse {
  enabled: boolean;
  bundle_synced: boolean;
  record_count: number;
  cover_count: number;
  stub_count?: number;
  last_exported_at: string | null;
  last_error: string | null;
}
