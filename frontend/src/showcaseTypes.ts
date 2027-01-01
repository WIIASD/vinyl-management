import type {
  CoverPaletteInfo,
  FormatInfo,
  InnerSleeve,
  LabelInfo,
  MediaArt,
  PressingOverrideRecord,
  SeriesMediaType,
  TrackItem,
  VideoItem,
  YearInVinylCountItem,
  YearInVinylFootprint,
  YearInVinylFranchiseItem,
  YearInVinylFranchiseSummary,
  YearInVinylListeningSummary,
  YearInVinylPaletteSwatch,
} from "./types";

export type ShowcaseSortKey =
  | "purchase_date"
  | "title"
  | "artist"
  | "artist_last_name"
  | "year"
  | "disc_count";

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
  gatefold_image?: string | null;
  gatefold_center_image?: string | null;
  gatefold_right_image?: string | null;
  gatefold_panels?: 2 | 3;
  inner_sleeves?: InnerSleeve[];
  /** The Discogs photo of the back cover the owner picked, shown when the cover is flipped. */
  back_cover_image?: string | null;
  thumb: string | null;
  cover_thumb_1200?: string | null;
  cover_thumb_512?: string | null;
  cover_thumb_160?: string | null;
  cover_palette: CoverPaletteInfo | null;
  series: ShowcaseSeriesTag | null;
  pressing_override: PressingOverrideRecord | null;
  media_art?: MediaArt | null;
  edition?: ShowcaseEditionInfo | null;
  track_titles: string[];
  tracklist: TrackItem[];
  videos: VideoItem[];
  disc_count: number;
  external_listen_url?: string | null;
  external_listen_label?: string | null;
  plex_url?: string | null;
  plex_app_url?: string | null;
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
  pending_details?: boolean;
  total_discs: number;
  items: ShowcaseRelease[];
  facets: ShowcaseFacets;
  /** Artist name -> MusicBrainz sort name ("Dylan, Bob"), for "Last name" sorting. */
  artist_sort_names?: Record<string, string>;
  /** Artist name -> official website (http/https) listed on MusicBrainz. */
  artist_websites?: Record<string, string>;
}

export type ShowcaseShelfRelease = Omit<ShowcaseRelease, "tracklist" | "videos"> & {
  tracklist?: TrackItem[];
  videos?: VideoItem[];
};

export interface ShowcaseShelfData extends Omit<ShowcaseCollectionData, "items"> {
  items: ShowcaseShelfRelease[];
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

export interface ShowcaseYearNarrative {
  headline: string;
  summary: string;
  highlights: string[];
  created_at: string;
}

export interface ShowcaseYearReleaseRef {
  release_id: number;
  title: string;
  artists: string[];
  year: number | null;
  cover_image: string | null;
  acquired_date: string | null;
  dominant_color: string | null;
  hue_bucket: string | null;
  have: number | null;
  want: number | null;
  want_have_ratio: number | null;
  edition_stamp: string | null;
  pressing_label: string | null;
  is_non_vinyl: boolean;
}

export interface ShowcaseYearMonthPoint {
  month: string;
  label: string;
  count: number;
  discs: number;
}

export interface ShowcaseYearPressingBucket {
  label: string;
  count: number;
  pct: number;
}

export interface ShowcaseYearPressingSummary {
  colored_count: number;
  classic_black_count: number;
  colored_pct: number;
  top_finish: string | null;
  by_finish: ShowcaseYearPressingBucket[];
  by_disc_config: ShowcaseYearPressingBucket[];
}

export interface ShowcaseYearTasteSummary {
  oldest_release: ShowcaseYearReleaseRef | null;
  newest_release: ShowcaseYearReleaseRef | null;
  median_release_year: number | null;
  by_decade: YearInVinylCountItem[];
  top_styles: YearInVinylCountItem[];
  top_genres: YearInVinylCountItem[];
  top_artists: YearInVinylCountItem[];
  top_labels: YearInVinylCountItem[];
  new_artists_count: number;
  returning_artists_count: number;
  new_artists_sample: string[];
}

export interface ShowcaseYearRaritySummary {
  tracked_count: number;
  median_have: number;
  rarest_pickup: ShowcaseYearReleaseRef | null;
  most_wanted_pickup: ShowcaseYearReleaseRef | null;
  off_market_count: number;
  off_market_sample: ShowcaseYearReleaseRef[];
}

export interface ShowcaseYearEditionSummary {
  numbered_count: number;
  tracked_number_count: number;
  lowest_numbered: ShowcaseYearReleaseRef | null;
}

export type {
  YearInVinylCountItem,
  YearInVinylFootprint,
  YearInVinylFranchiseItem,
  YearInVinylFranchiseSummary,
  YearInVinylListeningSummary,
  YearInVinylPaletteSwatch,
};

export interface ShowcaseYearRecap {
  selected_year: number | null;
  available_years: number[];
  footprint: YearInVinylFootprint;
  first_pickup: ShowcaseYearReleaseRef | null;
  last_pickup: ShowcaseYearReleaseRef | null;
  records: ShowcaseYearReleaseRef[];
  months: ShowcaseYearMonthPoint[];
  peak_month: ShowcaseYearMonthPoint | null;
  active_months: number;
  longest_month_streak: number;
  longest_dry_spell_days: number | null;
  palette_swatches: YearInVinylPaletteSwatch[];
  pressing: ShowcaseYearPressingSummary;
  listening: YearInVinylListeningSummary;
  taste: ShowcaseYearTasteSummary;
  rarity: ShowcaseYearRaritySummary | null;
  franchises: YearInVinylFranchiseSummary | null;
  editions: ShowcaseYearEditionSummary | null;
  narrative: ShowcaseYearNarrative | null;
}

export interface ShowcaseYearInVinylData {
  generated_at: string;
  available_years: number[];
  default_year: number | null;
  years: Record<string, ShowcaseYearRecap>;
}
