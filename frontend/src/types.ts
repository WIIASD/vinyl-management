export type ValueSource = "marketplace" | "history" | "purchase" | "raw";
export type CoverSource =
  | "discogs"
  | "itunes"
  | "deezer"
  | "discogs_master"
  | "shopify"
  | "custom_url"
  | "custom_upload";
export type PreorderStatus = "pending" | "shipped" | "arrived";
export type OrderType = "order" | "preorder";
export type PriceRefreshMode = "daily" | "weekly" | "rolling";
export type WantlistPriority = "high" | "normal" | "paused";
export type WantlistAlertType = "target_hit" | "back_in_stock" | "price_drop" | "new_low";
export type JobType = "light" | "prices" | "full";
export type NavTab = "collection" | "stats" | "purchases" | "wantlist" | "settings";
export type PurchasesSubTab = "receipts" | "orders" | "triage";
export type StatsSubTab = "portfolio" | "dna" | "year";
export type SettingsSubTab = "general" | "sync" | "alerts" | "media" | "integrations";

export type VinylPackagingType = "1lp" | "2lp" | "3lp" | "boxset";
export type VinylSideArtMode = "label" | "full" | "blank";
export type VinylFinishType =
  | "black"
  | "solid"
  | "translucent"
  | "glow"
  | "splatter"
  | "swirl"
  | "striped"
  | "smoke"
  | "split"
  | "metallic"
  | "galaxy"
  | "liquid"
  | "picture";

export interface PressingDiscOverride {
  label: string;
  finish: VinylFinishType;
  base: string;
  secondary: string;
  tertiary?: string | null;
  label_color?: string | null;
  front_image?: string | null;
  back_image?: string | null;
  single_sided?: boolean;
  front_art_mode?: VinylSideArtMode | null;
  back_art_mode?: VinylSideArtMode | null;
}

export interface PressingOverrideInput {
  packaging: VinylPackagingType | null;
  discs: PressingDiscOverride[];
}

export interface PressingOverrideRecord {
  release_id: number;
  packaging: VinylPackagingType | null;
  discs: PressingDiscOverride[];
  updated_at: string;
}

/** Label close-ups, disc faces and tape shells found among the release's Discogs photos. */
export interface MediaArt {
  labels: string[];
  discs: string[];
  shells: string[];
}

export interface MediaArtStateResponse {
  release_id: number;
  media_art: MediaArt | null;
  /** The owner switched this release back to the drawn labels, discs and shells. */
  media_art_hidden: boolean;
}

export type MediaArtCategory = "labels" | "discs" | "shells";

export interface MediaArtSlotInfo {
  slot: number;
  label: string;
  category: MediaArtCategory;
  unused?: boolean;
  filename: string | null;
  url: string | null;
  source_url: string | null;
  cx: number | null;
  cy: number | null;
  r: number | null;
  kind: string | null;
}

export interface InnerSleeve {
  front: string | null;
  back: string | null;
  front_override?: boolean;
  back_override?: boolean;
}

export interface MediaArtSlotsResponse {
  release_id: number;
  inner_sleeves?: InnerSleeve[];
  media_art: MediaArt | null;
  media_art_hidden: boolean;
  manual: boolean;
  slots: MediaArtSlotInfo[];
}

export interface MediaArtCropInput {
  category: MediaArtCategory;
  slot: number;
  source_url: string;
  cx: number;
  cy: number;
  r: number;
}

export interface MediaArtOrderInput {
  category: MediaArtCategory;
  order: Array<number | null>;
}

export type MediaArtAutofitTarget = "label" | "disc";

export interface MediaArtCircleCoords {
  cx: number;
  cy: number;
  r: number;
}

export interface MediaArtAutofitInput {
  source_url: string;
  target: MediaArtAutofitTarget;
  model?: string;
}

export interface MediaArtAutofitResponse {
  source_url: string;
  target: MediaArtAutofitTarget;
  model_used: string;
  model_short_label: string;
  raw: MediaArtCircleCoords;
  snapped: MediaArtCircleCoords | null;
  recommended: "snapped" | "raw";
  edge_coverage: number;
  confidence: number;
  note: string;
}

export interface MediaArtAutofitAllResponse extends MediaArtSlotsResponse {
  recalibrated: number;
  skipped: number;
  model_used: string;
  model_short_label: string;
}

export interface MediaArtAIModelOption {
  id: string;
  label: string;
  short_label: string;
  tier: string;
  hint: string;
}

export type MediaAiTarget = "media" | "back_cover" | "gatefold" | "inner_sleeves";

export type MediaTriageDismissScope = "media" | "cover" | "previews";

export interface MediaTriageDismissResponse {
  release_id: number;
  scopes: MediaTriageDismissScope[];
  triage_dismissals: Record<string, MediaTriageDismissScope[]>;
}

export type MediaArtTargetState =
  | "not_applicable"
  | "manual"
  | "removed"
  | "complete"
  | "partial"
  | "checked_empty"
  | "missing";

export type MediaArtTargetSource = "manual" | "ai" | "cv" | "none";

export interface MediaArtTargetStatus {
  applicable: boolean;
  status: MediaArtTargetState;
  source: MediaArtTargetSource;
  model?: string | null;
  model_short_label?: string | null;
  matched_count: number;
  expected_count: number;
  scanned_at?: string | null;
}

export interface MediaArtTargetCoverage {
  eligible: number;
  found: number;
  missing: number;
  manual: number;
  checked_empty: number;
}

export interface MediaArtStatusResponse {
  enabled: boolean;
  llm_configured: boolean;
  ai_fallback_enabled: boolean;
  ai_model: string;
  effective_default_model?: string;
  media_art_model_override?: string;
  available_models: MediaArtAIModelOption[];
  total_releases: number;
  with_art: number;
  ai_scanned: number;
  missing_or_incomplete: number;
  ai_running: boolean;
  ai_current: number;
  ai_total: number;
  ai_updated: number;
  ai_skipped: number;
  ai_current_title: string | null;
  ai_model_used: string | null;
  ai_last_error: string | null;
  ai_message: string;
  ai_targets?: MediaAiTarget[];
  ai_scope?: string | null;
  ai_found_counts?: Partial<Record<MediaAiTarget, number>>;
  target_coverage?: Partial<Record<MediaAiTarget, MediaArtTargetCoverage>>;
  triage_dismissals?: Record<string, MediaTriageDismissScope[]>;
}

export interface MediaArtAIScanRequest {
  model?: string;
  targets?: MediaAiTarget[];
  overwrite_manual?: boolean;
}

export interface MediaArtAIAssistRequest {
  scope?: "missing" | "all" | "rescan";
  model?: string;
  targets?: MediaAiTarget[];
  preserve_manual?: boolean;
  only_gatefold_tagged?: boolean;
  release_ids?: number[];
}

export interface MediaArtAIAssistPreviewResponse {
  model: string;
  model_short_label: string;
  estimated_cost_usd: number | null;
  targets: MediaAiTarget[];
  scope: "missing" | "all";
  matching_count: number;
  skipped_manual: number;
  skipped_already_scanned: number;
  skipped_not_applicable: number;
  skipped_hidden_media: number;
  skipped_dismissed?: number;
  per_target_matching: Partial<Record<MediaAiTarget, number>>;
  coverage: Partial<Record<MediaAiTarget, MediaArtTargetCoverage>>;
}

export interface MediaArtAIScanResponse {
  release_id: number;
  inner_sleeves?: InnerSleeve[];
  media_art: MediaArt | null;
  media_art_hidden: boolean;
  back_cover_image: string | null;
  back_cover_automatic: boolean;
  gatefold_image?: string | null;
  gatefold_center_image?: string | null;
  gatefold_right_image?: string | null;
  gatefold_panels?: 2 | 3;
  gatefold_automatic?: boolean;
  model_used: string;
  matched_sides: number;
  back_cover_found: boolean;
  gatefold_found?: boolean;
  inner_sleeves_found?: number;
  scanned_targets?: MediaAiTarget[];
  gallery_photo_count?: number;
  media_art_targets?: Partial<Record<MediaAiTarget, MediaArtTargetStatus>> | null;
}

export type MediaArtReleaseAIScanState = "idle" | "running" | "done" | "error";

export type MediaArtReleaseAIScanPhase =
  | "idle"
  | "fetching_photos"
  | "analyzing"
  | "cropping"
  | "done"
  | "error";

export interface MediaArtReleaseAIScanStatusResponse {
  release_id: number;
  state: MediaArtReleaseAIScanState;
  phase: MediaArtReleaseAIScanPhase;
  model: string | null;
  targets: MediaAiTarget[];
  started_at?: string | null;
  finished_at?: string | null;
  error: string | null;
  result: MediaArtAIScanResponse | null;
}

export type MediaArtAIReviewCategory = "found_art" | "back_cover_only" | "empty";

export interface MediaArtAIReviewItem {
  release_id: number;
  title: string;
  artists: string[];
  cover_image: string | null;
  model_used: string;
  model_short_label: string;
  updated_at: string | null;
  hidden: boolean;
  category: MediaArtAIReviewCategory;
  expected_sides: number;
  matched_sides: number;
  back_cover_found: boolean;
  preview_urls: string[];
  back_cover_url: string | null;
  gatefold_found?: boolean;
  gatefold_url?: string | null;
  gatefold_center_url?: string | null;
  gatefold_right_url?: string | null;
  gatefold_panels?: 2 | 3;
  inner_sleeves_found?: number;
  inner_sleeve_urls?: string[];
  scanned_targets?: MediaAiTarget[];
  targets?: Partial<Record<MediaAiTarget, MediaArtTargetStatus>>;
}

export interface MediaArtAIReviewResponse {
  total_ai_scanned: number;
  found_art_count: number;
  back_cover_only_count: number;
  empty_count: number;
  hidden_count: number;
  gatefold_count?: number;
  inner_sleeves_count?: number;
  items: MediaArtAIReviewItem[];
}

export interface PressingOverrideResponse {
  release_id: number;
  override: PressingOverrideRecord | null;
}

export interface ReleaseEditionRecord {
  release_id: number;
  edition_number: string | null;
  edition_total: number | null;
  edition_note: string | null;
  updated_at: string;
}

export interface ReleaseEditionInput {
  edition_number?: string | null;
  edition_total?: number | null;
  edition_note?: string | null;
}

export interface ReleaseEditionResponse {
  release_id: number;
  edition: ReleaseEditionRecord | null;
}

export interface EditionHint {
  edition_number: string;
  edition_total: number | null;
  source: "discogs_notes" | "purchase_notes";
  matched_text: string;
}

export interface EditionBackfillCandidate {
  release_id: number;
  title: string;
  edition_number: string;
  edition_total: number | null;
  source: "discogs_notes" | "purchase_notes";
  matched_text: string;
}

export interface EditionBackfillResponse {
  dry_run: boolean;
  scanned: number;
  matched: number;
  applied: number;
  candidates: EditionBackfillCandidate[];
}

export interface LabelInfo {
  name: string;
  catno: string | null;
}

export interface FormatInfo {
  name: string | null;
  qty: string | null;
  text: string | null;
  descriptions: string[];
}

export interface TrackItem {
  position: string;
  title: string;
  duration: string;
  type: string;
  preview_url?: string | null;
  plex_stream_url?: string | null;
  matched_title?: string | null;
  matched_artist?: string | null;
  match_score?: number | null;
}

export interface IdentifierItem {
  type: string;
  value: string;
}

export interface CommunityInfo {
  have: number | null;
  want: number | null;
  rating: number | null;
}

export interface VideoItem {
  title: string;
  url: string;
}

export interface PurchaseRecord {
  release_id: number;
  price_usd: number;
  retailer: string;
  purchase_date: string | null;
  currency: string;
  original_amount: number | null;
  notes: string | null;
  no_receipt?: boolean;
  created_at: string;
  updated_at: string;
}

export interface PurchaseInput {
  price_usd: number;
  retailer: string;
  purchase_date?: string | null;
  currency?: string;
  original_amount?: number | null;
  notes?: string | null;
  no_receipt?: boolean;
}

export interface DiscogsUpdateInput {
  rating?: number;
  folder_id?: number;
  media_condition?: string;
  sleeve_condition?: string;
  notes_text?: string;
}

export interface ReleaseValuation {
  fallback_value: number;
  value_source: ValueSource;
  traded_market_value: number | null;
  last_known_price: number | null;
  gain_usd: number | null;
  gain_pct: number | null;
}

export interface CoverAuditInfo {
  status: "ok" | "flagged" | "upgraded";
  issues: string[];
  discogs_width: number | null;
  discogs_height: number | null;
  aspect_ratio: number | null;
  likely_vinyl_exclusive: boolean;
  vinyl_exclusive_reasons: string[];
}

export interface CoverCandidate {
  source: "itunes" | "deezer" | "discogs_master" | "shopify";
  source_url: string;
  preview_url: string;
  title: string;
  artist: string;
  width: number | null;
  height: number | null;
  score: number;
  storefront: string | null;
}

export interface CoverCandidatesResponse {
  release_id: number;
  query_used: string;
  audit: CoverAuditInfo;
  current_source: CoverSource;
  current_cover_url: string | null;
  discogs_cover_url: string | null;
  candidates: CoverCandidate[];
}

export interface CoverPaletteInfo {
  primary: string;
  secondary: string;
  accent: string;
  is_monochrome: boolean;
  raw_primary?: string | null;
  raw_secondary?: string | null;
  raw_accent?: string | null;
}

export interface CoverPaletteResponse {
  release_id: number;
  palette: CoverPaletteInfo | null;
}

export type CoverPaletteMap = Record<string, CoverPaletteInfo>;

export interface CoverPalettesResponse {
  palettes: CoverPaletteMap;
}

export interface CoverOverrideResponse {
  release_id: number;
  source: CoverSource;
  cover_image: string | null;
  source_url: string | null;
  width: number | null;
  height: number | null;
  audit: CoverAuditInfo;
}

export interface RectSnapshot {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface ReleaseTransitionOrigin {
  releaseId: number;
  cardRect: RectSnapshot;
  coverRect: RectSnapshot;
}

export interface ReleaseSummary {
  instance_id: number;
  release_id: number;
  folder_id: number;
  date_added: string | null;
  rating: number;
  title: string;
  artists: string[];
  year: number | null;
  genres: string[];
  styles: string[];
  labels: LabelInfo[];
  formats: FormatInfo[];
  cover_image: string | null;
  thumb: string | null;
  cover_source?: CoverSource;
  discogs_cover_image?: string | null;
  cover_audit?: CoverAuditInfo | null;
  master_id: number | null;
  media_condition: string | null;
  sleeve_condition: string | null;
  notes_text: string | null;
  lowest_price: number | null;
  num_for_sale: number | null;
  price_updated_at: string | null;
  track_titles: string[];
  purchase: PurchaseRecord | null;
  receipt_count?: number;
  series?: SeriesTag | null;
  pressing_override?: PressingOverrideRecord | null;
  edition?: ReleaseEditionRecord | null;
  valuation: ReleaseValuation;
}

export interface PriceSnapshotPoint {
  snapshot_date: string;
  lowest_price: number | null;
  num_for_sale: number | null;
  source: string;
}

export interface ReleaseReceiptRecord {
  id: number;
  release_id: number;
  receipt_id: number;
  filename: string;
  content_type: string;
  byte_size: number;
  file_url: string;
  purchase_date: string | null;
  order_number: string | null;
  retailer_detected: string | null;
  currency: string | null;
  item_price: number | null;
  shipping_cost: number | null;
  tax_amount: number | null;
  order_total: number | null;
  confidence: TriageConfidence;
  evidence: string;
  created_at: string;
  updated_at: string;
}

export interface ReleaseDetail extends ReleaseSummary {
  tracklist: TrackItem[];
  identifiers: IdentifierItem[];
  community: CommunityInfo;
  videos: VideoItem[];
  details_fetched_at: string | null;
  synced_at: string | null;
  price_history: PriceSnapshotPoint[];
  receipts?: ReleaseReceiptRecord[];
  cover_palette?: CoverPaletteInfo | null;
  gatefold_image?: string | null;
  gatefold_center_image?: string | null;
  gatefold_right_image?: string | null;
  gatefold_panels?: 2 | 3;
  /** The gatefold interior was matched automatically rather than picked by the owner. */
  gatefold_automatic?: boolean;
  inner_sleeves?: InnerSleeve[];
  external_listen_url?: string | null;
  external_listen_label?: string | null;
  plex_url?: string | null;
  plex_app_url?: string | null;
  edition_hint?: EditionHint | null;
  media_art?: MediaArt | null;
  media_art_hidden?: boolean;
  media_art_ai_model?: string | null;
  media_art_targets?: Partial<Record<MediaAiTarget, MediaArtTargetStatus>> | null;
  /** The Discogs photo of the back cover, shown when the cover is flipped. */
  back_cover_image?: string | null;
  /** The back cover was found by the barcode on the photo rather than picked by the owner. */
  back_cover_automatic?: boolean;
}

export interface PlexStatus {
  signed_in: boolean;
  server_id: string | null;
  server_name: string | null;
  public_links: boolean;
  matched_at: string | null;
  linked_count: number;
  release_count: number;
  album_count: number | null;
  matching: boolean;
  last_error: string | null;
}

export interface PlexServer {
  id: string;
  name: string;
  owned: boolean;
}

export type CollectionSortKey =
  | "date_added"
  | "title"
  | "artist"
  | "artist_last_name"
  | "year"
  | "paid"
  | "value"
  | "gain_usd"
  | "gain_pct"
  | "rating";

export type CollectionGroupMode = "none" | "series" | "artist";

export type CollectionPurchaseFilter =
  | "ALL"
  | "PRICED"
  | "MISSING"
  | "HAS_RECEIPT"
  | "MISSING_RECEIPT"
  | "NO_RECEIPT"
  | "MISSING_DATE";

export type CollectionEditionFilter = "ALL" | "NUMBERED" | "TRACKED" | "NEEDS_NUMBER";

export interface CollectionViewState {
  query: string;
  /** Multi-select filters: an empty list means "all". */
  styleFilter: string[];
  genreFilter: string[];
  retailerFilter: string[];
  formatFilter: string[];
  mediumFilter: string[];
  seriesFilter: string[];
  artistFilter: string[];
  mediaTypeFilter: "ALL" | SeriesMediaType;
  groupBy: CollectionGroupMode;
  onlyMultiGroups: boolean;
  showOtherBucket: boolean;
  purchaseFilter: CollectionPurchaseFilter;
  editionFilter: CollectionEditionFilter;
  minRating: number;
  sortBy: CollectionSortKey;
  sortDir: "asc" | "desc";
  viewMode: "grid" | "table";
}

export interface FolderInfo {
  folder_id: number;
  name: string;
  count: number;
}

export interface FieldInfo {
  field_id: number;
  name: string;
  field_type: string;
  options: string[];
  position: number;
}

export interface CollectionFacets {
  genres: string[];
  styles: string[];
  retailers: string[];
  formats: string[];
  artists?: string[];
  series?: string[];
  folders: FolderInfo[];
  fields: FieldInfo[];
}

export interface CollectionResponse {
  items: ReleaseSummary[];
  facets: CollectionFacets;
  total: number;
  price_floor_usd: number;
  /** Artist name -> MusicBrainz sort name ("Dylan, Bob"), for "Last name" sorting. */
  artist_sort_names?: Record<string, string>;
  /** Artist name -> official website (http/https) listed on MusicBrainz. */
  artist_websites?: Record<string, string>;
}

export interface PortfolioSeriesPoint {
  date: string;
  fallback_value: number;
  realtime_value: number;
  cost_basis: number;
  priced_count: number;
  item_count: number;
  discogs_min: number | null;
  discogs_median: number | null;
  discogs_max: number | null;
}

export interface MoverItem {
  release_id: number;
  title: string;
  artists: string[];
  cover_image: string | null;
  paid: number;
  current: number;
  gain_usd: number;
  gain_pct: number;
  value_source: ValueSource;
}

export interface BreakdownItem {
  label: string;
  count: number;
  spend_usd: number;
  value_usd: number;
}

export interface AcquisitionPoint {
  month: string;
  count: number;
  spend_usd: number;
}

export interface RarityItem {
  release_id: number;
  title: string;
  artists: string[];
  year: number | null;
  cover_image: string | null;
  have: number;
  want: number;
  want_have_ratio: number;
  num_for_sale: number | null;
  lowest_price: number | null;
  display_price: number | null;
  pressing_label: string | null;
  edition_stamp: string | null;
}

export interface RaritySummary {
  tracked_count: number;
  median_have: number;
  high_demand_count: number;
  off_market_count: number;
  numbered_count: number;
}

export interface PressingBucket {
  label: string;
  count: number;
  pct: number;
  spend_usd: number;
  value_usd: number;
}

export interface PressingBreakdown {
  total_discs: number;
  colored_count: number;
  standard_black_count: number;
  by_finish: PressingBucket[];
  by_disc_config: PressingBucket[];
  by_edition_trait: PressingBucket[];
}

export interface PortfolioStats {
  total_records: number;
  records_with_purchase: number;
  records_missing_purchase: number;
  records_missing_purchase_date: number;
  total_cost_usd: number;
  fallback_value_usd: number;
  realtime_listings_usd: number;
  traded_cost_usd: number;
  traded_market_usd: number;
  traded_gain_usd: number;
  traded_gain_pct: number;
  discogs_min_usd: number | null;
  discogs_median_usd: number | null;
  discogs_max_usd: number | null;
  discogs_value_date: string | null;
  avg_cost_usd: number;
  avg_value_usd: number;
  preorders_count: number;
  preorders_spend_usd: number;
  unassigned_count: number;
  unassigned_spend_usd: number;
  price_floor_usd: number;
  winners: MoverItem[];
  losers: MoverItem[];
  series: PortfolioSeriesPoint[];
  by_style: BreakdownItem[];
  by_genre: BreakdownItem[];
  by_year: BreakdownItem[];
  by_decade: BreakdownItem[];
  by_retailer: BreakdownItem[];
  by_format: BreakdownItem[];
  acquisitions_by_month: AcquisitionPoint[];
  acquisitions_confirmed_by_month: AcquisitionPoint[];
  flatline_start: string | null;
  flatline_end: string | null;
  rarest_pressings?: RarityItem[];
  highest_demand?: RarityItem[];
  rarity_summary?: RaritySummary;
  pressing_breakdown?: PressingBreakdown;
}

export interface ParsedNoteHint {
  suggested_price_usd: number | null;
  detected_currency: string | null;
  detected_amount: number | null;
  suggested_retailer: string | null;
  confidence: "high" | "medium" | "low";
}

export interface InboxItem {
  release_id: number;
  title: string;
  artists: string[];
  year: number | null;
  cover_image: string | null;
  date_added: string | null;
  notes_text: string | null;
  hint: ParsedNoteHint;
}

export interface DiscogsReleasePreview {
  release_id: number;
  title: string;
  artists: string[];
  year: number | null;
  thumb: string | null;
  cover_image: string | null;
  format_summary: string | null;
  catno: string | null;
  label: string | null;
  in_collection: boolean;
  in_wantlist: boolean;
}

export interface DiscogsSearchResult {
  release_id: number;
  title: string;
  year: number | null;
  thumb: string | null;
  cover_image: string | null;
  format_summary: string | null;
  catno: string | null;
  label: string | null;
  country: string | null;
  in_collection: boolean;
  in_wantlist: boolean;
}

export interface PreorderLinkInput {
  release_id?: number | null;
  url_or_id?: string | null;
  preview?: DiscogsReleasePreview | null;
}

export interface PreorderArriveInput {
  release_id?: number;
  price_usd?: number;
  retailer?: string;
  purchase_date?: string | null;
  notes?: string | null;
  remove_preorder?: boolean;
  add_to_discogs?: boolean;
  folder_id?: number;
  remove_from_wantlist?: boolean;
  allow_duplicate?: boolean;
}

export interface PreorderArriveResponse extends PurchaseRecord {
  added_to_discogs: boolean;
  discogs_instance_id: number | null;
  removed_from_wantlist: boolean;
  warnings: string[];
}

export interface PreorderRecord {
  id: number;
  title: string;
  price_usd: number;
  retailer: string;
  order_date: string | null;
  expected_ship_date?: string | null;
  order_number?: string | null;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  receipt_id?: number | null;
  receipt_filename?: string | null;
  receipt_url?: string | null;
  order_type?: OrderType;
  status: PreorderStatus;
  notes: string | null;
  linked_release_id: number | null;
  linked_release?: DiscogsReleasePreview | null;
  created_at: string;
  updated_at: string;
}

export interface UnassignedRecord {
  id: number;
  title: string;
  price_usd: number;
  retailer: string;
  purchase_date: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface WantlistItem {
  want_id: number;
  release_id: number;
  date_added: string | null;
  title: string;
  artists: string[];
  year: number | null;
  genres: string[];
  styles: string[];
  labels: LabelInfo[];
  formats: FormatInfo[];
  cover_image: string | null;
  thumb: string | null;
  cover_source?: CoverSource;
  discogs_cover_image?: string | null;
  cover_audit?: CoverAuditInfo | null;
  master_id: number | null;
  resource_url: string | null;
  lowest_price: number | null;
  num_for_sale: number | null;
  price_updated_at: string | null;
  prev_lowest_price: number | null;
  all_time_low: number | null;
  all_time_high: number | null;
  blocked_from_sale: boolean;
  synced_at: string | null;
  priority: WantlistPriority;
  target_price_usd: number | null;
  alert_on_back_in_stock: boolean;
  alert_on_drop_pct: number | null;
  notes: string | null;
  last_alerted_price: number | null;
  last_alerted_at: string | null;
  price_delta_usd: number | null;
  price_delta_pct: number | null;
  is_target_hit: boolean;
  is_all_time_low: boolean;
  price_event_count?: number;
  tracking_since?: string | null;
}

export interface WantlistWatchUpdate {
  priority?: WantlistPriority;
  target_price_usd?: number | null;
  alert_on_back_in_stock?: boolean;
  alert_on_drop_pct?: number | null;
  notes?: string | null;
}

export interface WantlistPriceEvent {
  id: number;
  observed_at: string;
  release_id: number;
  lowest_price: number | null;
  num_for_sale: number | null;
}

export interface WantlistAlertRecord {
  id: number;
  release_id: number;
  title: string;
  alert_type: WantlistAlertType;
  old_price: number | null;
  new_price: number | null;
  target_price: number | null;
  num_for_sale: number | null;
  acknowledged: boolean;
  created_at: string;
  notify_status?: string | null;
  notified_at?: string | null;
  notify_error?: string | null;
}

export interface DiscordNotificationStatus {
  webhook_configured: boolean;
  ready: boolean;
  enabled: boolean;
  webhook_id_masked: string | null;
  thread_id_source: "env" | "settings" | "none";
  effective_thread_id: string | null;
  bot_configured?: boolean;
  channel_configured?: boolean;
  channel_id_source?: "env" | "settings" | "none";
  effective_channel_id?: string | null;
  delivery_mode?: "bot" | "webhook" | "none";
  interactive_dismiss_ready?: boolean;
  gateway_connected?: boolean;
  last_sent_at: string | null;
  last_status: string | null;
  last_error: string | null;
}

export interface TelegramNotificationStatus {
  bot_configured: boolean;
  chat_configured: boolean;
  ready: boolean;
  enabled: boolean;
  chat_id_source: "env" | "settings" | "none";
  chat_id_masked: string | null;
  thread_id_source: "env" | "settings" | "none";
  effective_thread_id: number | null;
  interactive_dismiss_ready?: boolean;
  poller_active?: boolean;
  last_sent_at: string | null;
  last_status: string | null;
  last_error: string | null;
  discord?: DiscordNotificationStatus | null;
}

export interface TelegramTestResponse {
  ok: boolean;
  used_photo: boolean;
  detail: string;
  sent_at: string | null;
}

export interface WantlistDetail extends WantlistItem {
  price_events: WantlistPriceEvent[];
  alerts: WantlistAlertRecord[];
}

export interface WantlistMonitorProgress {
  running: boolean;
  current: number;
  total: number;
  silent: boolean;
  started_at: string | null;
  message: string;
}

export interface WantlistMonitorStatus {
  progress: WantlistMonitorProgress;
  monitor_active: boolean;
  discogs_configured: boolean;
  unacknowledged_alerts: number;
  high_priority_count: number;
  normal_priority_count: number;
  paused_priority_count: number;
  priced_count: number;
  total_count: number;
  last_checked_at: string | null;
}

export interface WantlistSyncResponse {
  total: number;
  added: number;
  removed: number;
  pricing_started: boolean;
  synced_at: string;
}

export interface SyncRunRecord {
  id: number;
  job_type: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  items_synced: number;
  deep_fetched: number;
  prices_refreshed: number;
  wantlist_synced: number;
  new_releases: number;
  error_message: string | null;
}

export interface SyncProgress {
  running: boolean;
  job_type: string | null;
  phase: string | null;
  current: number;
  total: number;
  started_at: string | null;
  message: string;
}

export interface AppSettings {
  archive_title?: string;
  price_floor_usd: number;
  fx_rates: Record<string, number>;
  daily_sync_hour: number;
  daily_sync_minute: number;
  price_refresh_mode: PriceRefreshMode;
  price_refresh_weekday: number;
  rolling_batch_size: number;
  scheduler_enabled: boolean;
  wantlist_monitor_enabled: boolean;
  wantlist_restock_only_alerts?: boolean;
  wantlist_grail_tracked_low_alerts?: boolean;
  wantlist_high_interval_minutes: number;
  wantlist_normal_interval_minutes: number;
  wantlist_drop_pct_threshold: number;
  wantlist_alert_cooldown_hours: number;
  show_non_vinyl?: boolean;
  llm_model?: string;
  media_art_enabled?: boolean;
  media_art_ai_fallback?: boolean;
  media_art_ai_model?: string;
  telegram_enabled?: boolean;
  telegram_chat_id?: string;
  telegram_thread_id?: number | null;
  discord_enabled?: boolean;
  discord_channel_id?: string;
  discord_thread_id?: string;
}

export interface SyncStatus {
  progress: SyncProgress;
  last_run: SyncRunRecord | null;
  discogs_configured: boolean;
  discogs_username: string;
  scheduler_active: boolean;
  timezone: string;
  settings: AppSettings;
}

export interface AuthStatusResponse {
  auth_enabled: boolean;
  authenticated: boolean;
  username: string | null;
  auth_method: string | null;
  password_login_enabled: boolean;
  read_only: boolean;
  csrf_token: string | null;
  archive_title?: string;
}

export type TriageConfidence = "high" | "medium" | "low";

export interface TriageStatusResponse {
  llm_configured: boolean;
  llm_model: string;
}

export interface ScreenshotDateMatch {
  release_id: number;
  title: string;
  artists: string[];
  retailer: string;
  purchase_date: string;
  confidence: TriageConfidence;
  evidence: string;
  receipt_id?: number | null;
  receipt_filename?: string | null;
  receipt_url?: string | null;
  order_number?: string | null;
  retailer_detected?: string | null;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  existing_purchase_date?: string | null;
  existing_price_usd?: number | null;
  existing_retailer?: string | null;
  already_dated?: boolean;
  has_purchase?: boolean;
  suggested_price_usd?: number | null;
}

export interface ScreenshotUnmatchedOrder {
  id?: number;
  label: string;
  purchase_date: string | null;
  evidence: string;
  receipt_id?: number | null;
  receipt_filename?: string | null;
  receipt_url?: string | null;
  retailer_detected?: string | null;
  order_number?: string | null;
  expected_ship_date?: string | null;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  suggested_price_usd?: number | null;
}

export interface ScreenshotTriageUsage {
  model: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  cost_usd: number | null;
}

export interface ScreenshotTriageResponse {
  matches: ScreenshotDateMatch[];
  unmatched: ScreenshotUnmatchedOrder[];
  usage: ScreenshotTriageUsage;
  candidates_considered: number;
}

export type TriageQueueItemStatus = "queued" | "scanning" | "done" | "error";
export type TriageScope = "missing_dates" | "missing_receipts" | "new_preorders";

export interface TriageReceiptCoverage {
  total_priced: number;
  with_receipt: number;
  no_receipt?: number;
  missing_receipt: number;
  missing_date: number;
  unpriced_missing_receipt?: number;
}

export interface TriageReceiptSummary {
  purchase_date?: string | null;
  order_number?: string | null;
  retailer_detected?: string | null;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  evidence?: string;
}

export interface DirectReceiptAttachInput {
  filename?: string;
  image_data_url: string;
  extract_ai?: boolean;
  purchase_date?: string | null;
  order_number?: string | null;
  retailer_detected?: string | null;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  evidence?: string | null;
}

export interface DirectReceiptAttachResponse {
  receipt: ReleaseReceiptRecord;
  suggested_price_usd: number | null;
  ai_extracted: boolean;
  usage?: ScreenshotTriageUsage | null;
}

export interface TriageQueueItemRecord {
  id: number;
  filename: string;
  status: TriageQueueItemStatus;
  scope?: TriageScope;
  receipt_id?: number | null;
  content_type?: string | null;
  receipt_url?: string | null;
  match_count: number;
  unmatched_count: number;
  total_tokens: number | null;
  cost_usd: number | null;
  model: string | null;
  error_message: string | null;
  detected_summary?: TriageReceiptSummary | null;
  created_at: string;
  updated_at: string;
}

export interface TriageQueueCounts {
  queued: number;
  scanning: number;
  done: number;
  error: number;
  total: number;
}

export interface TriagePreorderDraftRecord {
  id: number;
  title: string;
  retailer: string;
  order_date: string | null;
  expected_ship_date?: string | null;
  order_number?: string | null;
  order_type?: OrderType;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  price_usd: number | null;
  confidence: TriageConfidence;
  evidence: string;
  notes?: string | null;
  source_item_id?: number | null;
  receipt_id?: number | null;
  receipt_filename?: string | null;
  receipt_url?: string | null;
  duplicate_preorder_id?: number | null;
  duplicate_preorder_title?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TriagePreorderDraftUpdateInput {
  title?: string;
  retailer?: string;
  order_date?: string | null;
  expected_ship_date?: string | null;
  order_number?: string | null;
  order_type?: OrderType;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  price_usd?: number | null;
  evidence?: string | null;
  notes?: string | null;
}

export interface TriagePreorderDraftCreateInput {
  receipt_id?: number | null;
  source_item_id?: number | null;
  title?: string | null;
  retailer?: string | null;
  order_date?: string | null;
  expected_ship_date?: string | null;
  order_number?: string | null;
  order_type?: OrderType | null;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  price_usd?: number | null;
  notes?: string | null;
}

export interface TriagePreorderDraftSplitInput {
  count?: number;
  title?: string;
  retailer?: string;
  order_date?: string | null;
  expected_ship_date?: string | null;
  order_type?: OrderType;
  price_usd?: number | null;
}

export interface TriagePreorderApplyItem {
  draft_id: number;
  title?: string;
  retailer?: string;
  price_usd?: number;
  order_date?: string | null;
  expected_ship_date?: string | null;
  order_number?: string | null;
  order_type?: OrderType;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  notes?: string | null;
}

export interface TriageQueueStateResponse {
  llm_configured: boolean;
  llm_model: string;
  running: boolean;
  counts: TriageQueueCounts;
  coverage?: TriageReceiptCoverage;
  items: TriageQueueItemRecord[];
  matches: ScreenshotDateMatch[];
  unmatched: ScreenshotUnmatchedOrder[];
  preorder_drafts?: TriagePreorderDraftRecord[];
  usage: ScreenshotTriageUsage;
}

export interface ReceiptDetailsUpdateInput {
  purchase_date?: string | null;
  order_number?: string | null;
  retailer_detected?: string | null;
  currency?: string | null;
  item_price?: number | null;
  shipping_cost?: number | null;
  tax_amount?: number | null;
  order_total?: number | null;
  evidence?: string | null;
}

export interface ManualTriageMatchInput extends ReceiptDetailsUpdateInput {
  release_id: number;
  receipt_id: number;
}

export type SeriesMediaType = "anime" | "game" | "movie" | "tv" | "other";
export type SeriesSource = "ai" | "manual";

export interface SeriesTag {
  name: string;
  media_type: SeriesMediaType;
  source: SeriesSource;
  confidence: TriageConfidence;
}

export interface SeriesGroupSummary {
  name: string;
  media_type: SeriesMediaType;
  count: number;
  manual_count: number;
}

export interface SeriesStatusResponse {
  llm_configured: boolean;
  llm_model: string;
  total_releases: number;
  tagged_count: number;
  standalone_count: number;
  untagged_count: number;
  manual_count: number;
  series: SeriesGroupSummary[];
}

export interface SeriesAssignmentItem {
  release_id: number;
  title: string;
  series_name: string | null;
  media_type: SeriesMediaType;
  confidence: TriageConfidence;
}

export interface SeriesAutoTagResponse {
  processed: number;
  tagged: number;
  standalone: number;
  skipped_manual: number;
  series_count: number;
  usage: ScreenshotTriageUsage;
  assignments: SeriesAssignmentItem[];
}

export interface ReleaseSeriesResponse {
  release_id: number;
  series: SeriesTag | null;
}

export interface SeriesRenameResponse {
  old_name: string;
  new_name: string | null;
  updated: number;
}

export type PreviewStatus = "matched" | "partial" | "unmatched" | "unchecked" | "unavailable";
export type PreviewStorefront = "us" | "jp" | "hk" | "tw" | "gb";
export type PreviewMatchMode = "smart" | "order" | "ai";

export interface ReleasePreviewMeta {
  release_id: number;
  status: PreviewStatus;
  provider: string;
  itunes_collection_id: number | null;
  itunes_collection_name: string | null;
  storefront: string | null;
  matched_tracks: number;
  total_tracks: number;
  manual?: boolean;
  external_listen_url?: string | null;
  external_listen_label?: string | null;
  checked_at: string;
}

export interface UnmatchedPreviewRelease {
  release_id: number;
  title: string;
  artists: string[];
  track_count: number;
  matched_tracks: number;
  status: "unmatched" | "unchecked";
  has_youtube_videos: boolean;
}

export interface PreviewReleaseOverview {
  release_id: number;
  title: string;
  artists: string[];
  track_count: number;
  matched_tracks: number;
  status: PreviewStatus;
  itunes_collection_id: number | null;
  itunes_collection_name: string | null;
  storefront: string | null;
  manual: boolean;
  external_listen_url?: string | null;
  external_listen_label?: string | null;
  has_youtube_videos: boolean;
  checked_at: string | null;
}

export interface ItunesAlbumCandidate {
  collection_id: number;
  collection_name: string;
  artist_name: string;
  track_count: number;
  artwork_url: string | null;
  release_date: string | null;
  storefront: PreviewStorefront;
  collection_view_url: string | null;
}

export interface PreviewSearchResponse {
  query: string;
  storefront: PreviewStorefront;
  candidates: ItunesAlbumCandidate[];
}

export interface ItunesSongCandidate {
  track_id: number;
  track_name: string;
  artist_name: string;
  collection_name: string | null;
  duration_ms: number | null;
  artwork_url: string | null;
  preview_url: string;
  storefront: PreviewStorefront;
}

export interface PreviewSongSearchResponse {
  query: string;
  storefront: PreviewStorefront;
  candidates: ItunesSongCandidate[];
}

export interface SetTrackPreviewInput {
  preview_url: string;
  itunes_track_id?: number | null;
  matched_title?: string | null;
  matched_artist?: string | null;
}

export interface ApplyPreviewAlbumInput {
  itunes_collection_id: number;
  storefront: PreviewStorefront;
  match_mode: PreviewMatchMode;
  merge?: boolean;
}

export interface PreviewBackfillProgress {
  running: boolean;
  processed: number;
  total: number;
  matched_releases: number;
  partial_releases: number;
  unmatched_releases: number;
  current_title: string | null;
  last_error: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface AIAssistRequest {
  merge?: boolean;
  max_itunes_calls?: number;
}

export interface AIAssistProposalItem {
  track_index: number;
  position: string;
  track_title: string;
  preview_url: string;
  itunes_track_id: number | null;
  matched_title: string | null;
  matched_artist?: string | null;
  match_score: number;
  source_album_id: number | null;
  source_album_name: string | null;
  source_artist_name: string | null;
  storefront: string;
  match_source: "deterministic" | "ai";
}

export interface AIAssistProgress {
  running: boolean;
  release_id: number | null;
  release_title: string | null;
  phase: string;
  step_message: string | null;
  merge?: boolean;
  matched_before: number;
  matched_now: number;
  total_tracks: number;
  itunes_calls: number;
  max_itunes_calls: number;
  llm_calls: number;
  cost_usd: number;
  discovered_albums: string[];
  proposed_matches?: AIAssistProposalItem[];
  logs: string[];
  last_error: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface PreviewStatusResponse {
  total_releases: number;
  matched_releases: number;
  partial_releases: number;
  unmatched_releases: number;
  unchecked_releases: number;
  unavailable_releases?: number;
  total_tracks: number;
  matched_tracks: number;
  progress: PreviewBackfillProgress;
  llm_configured?: boolean;
  llm_model?: string | null;
  ai_assist?: AIAssistProgress;
  unmatched: UnmatchedPreviewRelease[];
  releases?: PreviewReleaseOverview[];
}

export interface ResolvePreviewResponse {
  release_id: number;
  meta: ReleasePreviewMeta;
  tracklist: TrackItem[];
}

export interface YearInVinylNarrative {
  year: number;
  date_mode: "all" | "confirmed";
  fingerprint: string;
  headline: string;
  summary: string;
  highlights: string[];
  model: string | null;
  created_at: string;
  stale: boolean;
}

export interface YearInVinylReleaseRef {
  release_id: number;
  title: string;
  artists: string[];
  year: number | null;
  cover_image: string | null;
  acquired_date: string | null;
  used_fallback_date: boolean;
  dominant_color: string | null;
  hue_bucket: string | null;
  price_usd: number | null;
  market_value_usd: number | null;
  gain_usd: number | null;
  gain_pct: number | null;
  have: number | null;
  want: number | null;
  want_have_ratio: number | null;
  edition_stamp: string | null;
  wait_days: number | null;
  rating: number | null;
  pressing_label: string | null;
  is_non_vinyl: boolean;
}

export interface YearInVinylMonthPoint {
  month: string;
  label: string;
  count: number;
  discs: number;
  spend_usd: number;
  priced_count: number;
}

export interface YearInVinylPaletteSwatch {
  key: string;
  hex: string;
  label: string;
  count: number;
  pct: number;
  release_ids: number[];
}

export interface YearInVinylFootprint {
  total_records: number;
  total_discs: number;
  vinyl_count: number;
  non_vinyl_count: number;
  unit_counts: string[];
  shelf_width_cm: number;
  kallax_cubes: number;
  weight_kg: number;
}

export interface YearInVinylPressingSummary {
  colored_count: number;
  classic_black_count: number;
  colored_pct: number;
  top_finish: string | null;
  by_finish: PressingBucket[];
  by_disc_config: PressingBucket[];
}

export interface YearInVinylListeningSummary {
  total_tracks: number;
  timed_tracks: number;
  total_duration_seconds: number;
  total_sides: number;
}

export interface YearInVinylCountItem {
  label: string;
  count: number;
  is_new: boolean;
}

export interface YearInVinylTasteSummary {
  oldest_release: YearInVinylReleaseRef | null;
  newest_release: YearInVinylReleaseRef | null;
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

export interface YearInVinylRaritySummary {
  tracked_count: number;
  median_have: number;
  rarest_pickup: YearInVinylReleaseRef | null;
  most_wanted_pickup: YearInVinylReleaseRef | null;
  off_market_count: number;
  off_market_sample: YearInVinylReleaseRef[];
}

export interface YearInVinylCurrencyItem {
  code: string;
  count: number;
  spend_usd: number;
}

export interface YearInVinylLedger {
  priced_count: number;
  total_spend_usd: number;
  avg_cost_per_record_usd: number;
  avg_cost_per_disc_usd: number;
  cohort_traded_count: number;
  cohort_traded_cost_usd: number;
  cohort_traded_value_usd: number;
  cohort_gain_usd: number;
  cohort_gain_pct: number;
  priciest_pickup: YearInVinylReleaseRef | null;
  best_bargain: YearInVinylReleaseRef | null;
  biggest_gainer: YearInVinylReleaseRef | null;
  currencies: YearInVinylCurrencyItem[];
}

export interface YearInVinylRetailerItem {
  label: string;
  count: number;
  spend_usd: number;
  is_new: boolean;
}

export interface YearInVinylRetailerSummary {
  total_retailers: number;
  top_retailers: YearInVinylRetailerItem[];
  new_retailers_count: number;
  new_retailers_sample: string[];
}

export interface YearInVinylFranchiseItem {
  name: string;
  media_type: string;
  count: number;
  sample_release_ids: number[];
}

export interface YearInVinylFranchiseSummary {
  tagged_count: number;
  tagged_pct: number;
  media_split: YearInVinylCountItem[];
  top_franchises: YearInVinylFranchiseItem[];
}

export interface YearInVinylEditionSummary {
  numbered_count: number;
  tracked_number_count: number;
  lowest_numbered: YearInVinylReleaseRef | null;
}

export interface YearInVinylPreorderSummary {
  arrived_count: number;
  avg_wait_days: number;
  longest_wait: YearInVinylReleaseRef | null;
}

export interface YearInVinylRatingsSummary {
  rated_count: number;
  avg_rating: number;
  five_star_count: number;
  top_rated: YearInVinylReleaseRef[];
}

export interface YearInVinylResponse {
  available_years: number[];
  selected_year: number | null;
  date_mode: "all" | "confirmed";
  undated_count: number;
  fallback_dated_count: number;
  fingerprint: string;
  footprint: YearInVinylFootprint;
  first_pickup: YearInVinylReleaseRef | null;
  last_pickup: YearInVinylReleaseRef | null;
  records: YearInVinylReleaseRef[];
  months: YearInVinylMonthPoint[];
  peak_month: YearInVinylMonthPoint | null;
  peak_spend_month: YearInVinylMonthPoint | null;
  active_months: number;
  longest_month_streak: number;
  longest_dry_spell_days: number | null;
  palette_swatches: YearInVinylPaletteSwatch[];
  pressing: YearInVinylPressingSummary;
  listening: YearInVinylListeningSummary;
  taste: YearInVinylTasteSummary;
  rarity: YearInVinylRaritySummary | null;
  ledger: YearInVinylLedger | null;
  retailers: YearInVinylRetailerSummary | null;
  franchises: YearInVinylFranchiseSummary | null;
  editions: YearInVinylEditionSummary | null;
  preorders: YearInVinylPreorderSummary | null;
  ratings: YearInVinylRatingsSummary | null;
  narrative: YearInVinylNarrative | null;
  llm_configured: boolean;
  llm_model: string | null;
}

export type LlmFeatureId =
  | "media_art_scan"
  | "media_art_autofit"
  | "receipt_ocr"
  | "series_tagging"
  | "track_previews"
  | "year_in_vinyl";

export interface LlmFeatureStatus {
  id: LlmFeatureId;
  label: string;
  active_model: string;
  uses_override: boolean;
}

export interface LlmModelOption {
  id: string;
  label: string;
  short_label: string;
}

export interface LlmStatusResponse {
  configured: boolean;
  key_source: "env_file" | "LLM_API_KEY" | "OPENROUTER_API_KEY" | null;
  provider_label: string;
  base_url: string;
  is_openrouter: boolean;
  env_default_model: string;
  saved_default_model: string;
  effective_default_model: string;
  media_art_model_override: string;
  effective_media_art_model: string;
  media_art_ai_fallback: boolean;
  timeout_seconds: number;
  available_models: LlmModelOption[];
  features: LlmFeatureStatus[];
}

export interface LlmSettingsUpdateInput {
  llm_model?: string;
  media_art_ai_model?: string;
  media_art_ai_fallback?: boolean;
}

export interface LlmTestResponse {
  ok: boolean;
  model: string;
  provider_label: string;
  latency_ms: number;
  message: string;
}
