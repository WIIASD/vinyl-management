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
  gatefold_right_image?: string | null;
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
