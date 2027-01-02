from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_EDITION_PREFIX_RE = re.compile(r"^(?:(?:no|num)\.?\s*#?\s*|#\s*)", re.IGNORECASE)
_ASCII_DIGITS_RE = re.compile(r"^[0-9]+$")

ValueSource = Literal["marketplace", "history", "purchase", "raw"]
PreorderStatus = Literal["pending", "shipped", "arrived"]
OrderType = Literal["order", "preorder"]
PriceRefreshMode = Literal["daily", "weekly", "rolling"]
JobType = Literal["light", "prices", "full"]
CoverSource = Literal[
    "discogs",
    "itunes",
    "deezer",
    "discogs_master",
    "shopify",
    "custom_url",
    "custom_upload",
]
VinylPackagingType = Literal["1lp", "2lp", "3lp", "boxset"]
VinylSideArtMode = Literal["label", "full", "blank"]
VinylFinishType = Literal[
    "black",
    "solid",
    "translucent",
    "glow",
    "splatter",
    "swirl",
    "striped",
    "smoke",
    "split",
    "metallic",
    "galaxy",
    "liquid",
    "picture",
]


def discogs_image_url(value: object) -> str | None:
    """Only public Discogs CDN paths can be embedded in a pressing or showcase."""
    if isinstance(value, str) and re.fullmatch(r"https://i\.discogs\.com/[\w./%+:=-]+", value):
        return value
    return None


class PressingDiscOverride(BaseModel):
    label: str = Field(default="", max_length=120)
    finish: VinylFinishType = "solid"
    base: str
    secondary: str
    tertiary: str | None = None
    label_color: str | None = None
    front_image: str | None = Field(default=None, max_length=2048)
    back_image: str | None = Field(default=None, max_length=2048)
    single_sided: bool = False
    front_art_mode: VinylSideArtMode | None = None
    back_art_mode: VinylSideArtMode | None = None

    @field_validator("front_image", "back_image")
    @classmethod
    def _validate_image(cls, value: str | None) -> str | None:
        if value is not None and not discogs_image_url(value):
            raise ValueError("Choose a public Discogs release image")
        return value

    @field_validator("base", "secondary")
    @classmethod
    def _validate_required_hex(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if not _HEX_COLOR_RE.match(cleaned):
            raise ValueError("Color must be a #rrggbb hex string")
        return cleaned

    @field_validator("tertiary", "label_color")
    @classmethod
    def _validate_optional_hex(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip().lower()
        if not cleaned:
            return None
        if not _HEX_COLOR_RE.match(cleaned):
            raise ValueError("Color must be a #rrggbb hex string")
        return cleaned


class PressingOverrideInput(BaseModel):
    packaging: VinylPackagingType | None = None
    discs: list[PressingDiscOverride] = Field(min_length=1, max_length=64)


class PressingOverrideRecord(BaseModel):
    release_id: int
    packaging: VinylPackagingType | None = None
    discs: list[PressingDiscOverride]
    updated_at: str


class PressingOverrideResponse(BaseModel):
    release_id: int
    override: PressingOverrideRecord | None = None


class ReleaseEditionRecord(BaseModel):
    release_id: int
    edition_number: str | None = None
    edition_total: int | None = None
    edition_note: str | None = None
    updated_at: str


class ReleaseEditionInput(BaseModel):
    edition_number: str | None = Field(default=None, max_length=32)
    edition_total: int | None = Field(default=None, ge=1, le=1_000_000)
    edition_note: str | None = Field(default=None, max_length=300)

    @field_validator("edition_number")
    @classmethod
    def _validate_edition_number(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = _EDITION_PREFIX_RE.sub("", value.strip()).strip()
        if not cleaned:
            return None
        if "/" in cleaned:
            raise ValueError("Enter copy number only and use Edition Size for the total run")
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
            raise ValueError("Copy number contains invalid control characters")
        if len(cleaned) > 24:
            raise ValueError("Copy number must be 24 characters or fewer")
        if _ASCII_DIGITS_RE.match(cleaned) and int(cleaned) < 1:
            raise ValueError("Copy number must be at least 1")
        return cleaned

    @field_validator("edition_note")
    @classmethod
    def _validate_edition_note(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @model_validator(mode="after")
    def _validate_edition_fields(self) -> ReleaseEditionInput:
        if self.edition_number is None and self.edition_total is None:
            raise ValueError("Enter a copy number or edition size")
        if (
            self.edition_number is not None
            and _ASCII_DIGITS_RE.match(self.edition_number)
            and self.edition_total is not None
            and int(self.edition_number) > self.edition_total
        ):
            raise ValueError("Copy number cannot exceed edition size")
        return self


class ReleaseEditionResponse(BaseModel):
    release_id: int
    edition: ReleaseEditionRecord | None = None


class EditionHint(BaseModel):
    edition_number: str
    edition_total: int | None = None
    source: Literal["discogs_notes", "purchase_notes"]
    matched_text: str


class EditionBackfillCandidate(BaseModel):
    release_id: int
    title: str
    edition_number: str
    edition_total: int | None = None
    source: Literal["discogs_notes", "purchase_notes"]
    matched_text: str


class EditionBackfillResponse(BaseModel):
    dry_run: bool
    scanned: int
    matched: int
    applied: int
    candidates: list[EditionBackfillCandidate] = Field(default_factory=list)


class CoverAuditInfo(BaseModel):
    status: Literal["ok", "flagged", "upgraded"]
    issues: list[str] = Field(default_factory=list)
    discogs_width: int | None = None
    discogs_height: int | None = None
    aspect_ratio: float | None = None
    likely_vinyl_exclusive: bool = False
    vinyl_exclusive_reasons: list[str] = Field(default_factory=list)


class CoverCandidate(BaseModel):
    source: Literal["itunes", "deezer", "discogs_master", "shopify"]
    source_url: str
    preview_url: str
    title: str
    artist: str = ""
    width: int | None = None
    height: int | None = None
    score: float = 0.0
    storefront: str | None = None


class CoverCandidatesResponse(BaseModel):
    release_id: int
    query_used: str
    audit: CoverAuditInfo
    current_source: CoverSource
    current_cover_url: str | None = None
    discogs_cover_url: str | None = None
    candidates: list[CoverCandidate]


class CoverApplyInput(BaseModel):
    source: Literal["itunes", "deezer", "discogs_master", "shopify", "custom_url"]
    source_url: str = Field(min_length=8, max_length=2000)


class CoverUploadInput(BaseModel):
    image_data_url: str = Field(min_length=24, max_length=14_500_000)
    filename: str | None = Field(default=None, max_length=200)


class CoverPaletteInfo(BaseModel):
    primary: str
    secondary: str
    accent: str
    is_monochrome: bool = False


class CoverPaletteResponse(BaseModel):
    release_id: int
    palette: CoverPaletteInfo | None = None


class CoverOverrideResponse(BaseModel):
    release_id: int
    source: CoverSource
    cover_image: str | None = None
    source_url: str | None = None
    width: int | None = None
    height: int | None = None
    audit: CoverAuditInfo


class LabelInfo(BaseModel):
    name: str
    catno: str | None = None


class FormatInfo(BaseModel):
    name: str | None = None
    qty: str | None = None
    text: str | None = None
    descriptions: list[str] = Field(default_factory=list)


class TrackItem(BaseModel):
    position: str = ""
    title: str = ""
    duration: str = ""
    type: str = "track"
    preview_url: str | None = None
    plex_stream_url: str | None = None
    matched_title: str | None = None
    matched_artist: str | None = None
    match_score: float | None = None


class IdentifierItem(BaseModel):
    type: str = ""
    value: str = ""


class CommunityInfo(BaseModel):
    have: int | None = None
    want: int | None = None
    rating: float | None = None


class VideoItem(BaseModel):
    title: str = ""
    url: str = ""


class PurchaseRecord(BaseModel):
    release_id: int
    price_usd: float
    retailer: str
    purchase_date: str | None = None
    currency: str = "USD"
    original_amount: float | None = None
    notes: str | None = None
    no_receipt: bool = False
    created_at: str
    updated_at: str


class PurchaseInput(BaseModel):
    price_usd: float = Field(ge=0)
    retailer: str = Field(min_length=1, max_length=200)
    purchase_date: str | None = None
    currency: str = "USD"
    original_amount: float | None = None
    notes: str | None = None
    no_receipt: bool | None = None


class DiscogsUpdateInput(BaseModel):
    rating: int | None = Field(default=None, ge=0, le=5)
    folder_id: int | None = Field(default=None, ge=1)
    media_condition: str | None = None
    sleeve_condition: str | None = None
    notes_text: str | None = None


class ReleaseValuationModel(BaseModel):
    fallback_value: float
    value_source: ValueSource
    traded_market_value: float | None = None
    last_known_price: float | None = None
    gain_usd: float | None = None
    gain_pct: float | None = None


class ReleaseSummary(BaseModel):
    instance_id: int
    release_id: int
    folder_id: int
    date_added: str | None = None
    rating: int = 0
    title: str
    artists: list[str]
    year: int | None = None
    genres: list[str]
    styles: list[str]
    labels: list[LabelInfo]
    formats: list[FormatInfo]
    cover_image: str | None = None
    thumb: str | None = None
    cover_source: CoverSource = "discogs"
    discogs_cover_image: str | None = None
    cover_audit: CoverAuditInfo | None = None
    master_id: int | None = None
    media_condition: str | None = None
    sleeve_condition: str | None = None
    notes_text: str | None = None
    lowest_price: float | None = None
    num_for_sale: int | None = None
    price_updated_at: str | None = None
    track_titles: list[str] = Field(default_factory=list)
    purchase: PurchaseRecord | None = None
    receipt_count: int = 0
    series: SeriesTag | None = None
    pressing_override: PressingOverrideRecord | None = None
    edition: ReleaseEditionRecord | None = None
    valuation: ReleaseValuationModel


class PriceSnapshotPoint(BaseModel):
    snapshot_date: str
    lowest_price: float | None = None
    num_for_sale: int | None = None
    source: str = "discogs"


class MediaArtInfo(BaseModel):
    """Label close-ups, disc faces and tape shells found among the release's Discogs photos."""

    labels: list[str] = Field(default_factory=list)
    discs: list[str] = Field(default_factory=list)
    shells: list[str] = Field(default_factory=list)


class MediaArtStateInput(BaseModel):
    """hidden=True draws this release's labels, discs and shells instead of using its photos."""

    hidden: bool


class MediaArtStateResponse(BaseModel):
    release_id: int
    media_art: MediaArtInfo | None = None
    media_art_hidden: bool = False


MediaArtCategory = Literal["labels", "discs", "shells"]


class MediaArtSlotInfo(BaseModel):
    slot: int
    label: str
    category: MediaArtCategory
    unused: bool = False
    filename: str | None = None
    url: str | None = None
    source_url: str | None = None
    cx: float | None = None
    cy: float | None = None
    r: float | None = None
    kind: str | None = None


class InnerSleeve(BaseModel):
    front: str | None = None
    back: str | None = None
    front_override: bool = False
    back_override: bool = False


class MediaArtSlotsResponse(BaseModel):
    release_id: int
    media_art: MediaArtInfo | None = None
    media_art_hidden: bool = False
    manual: bool = False
    slots: list[MediaArtSlotInfo] = Field(default_factory=list)


class MediaArtRescanResponse(MediaArtSlotsResponse):
    inner_sleeves: list[InnerSleeve]


class MediaArtCropInput(BaseModel):
    category: MediaArtCategory
    slot: int
    source_url: str = Field(max_length=2048)
    cx: float
    cy: float
    r: float


class MediaArtAssignment(BaseModel):
    category: MediaArtCategory
    slot: int = Field(ge=0, lt=128, strict=True)
    # Required, even when clearing. A missing field must never clear an assignment.
    image: str | None = Field(min_length=1, max_length=2048)


class MediaArtOrderInput(BaseModel):
    category: MediaArtCategory
    order: list[int | None] = Field(max_length=128)


class MediaArtAutofitInput(BaseModel):
    source_url: str = Field(max_length=2048)
    target: str = "label"
    model: str | None = Field(default=None, max_length=200)


class MediaArtCircleCoords(BaseModel):
    cx: float
    cy: float
    r: float


class MediaArtAutofitResponse(BaseModel):
    source_url: str
    target: Literal["label", "disc"]
    model_used: str
    model_short_label: str
    raw: MediaArtCircleCoords
    snapped: MediaArtCircleCoords | None = None
    recommended: Literal["snapped", "raw"]
    edge_coverage: float = 0.0
    confidence: float = 0.0
    note: str = ""


class MediaArtAutofitAllInput(BaseModel):
    model: str | None = Field(default=None, max_length=200)


class MediaArtAutofitAllResponse(MediaArtSlotsResponse):
    recalibrated: int = 0
    skipped: int = 0
    model_used: str
    model_short_label: str


class MediaArtAIModelOption(BaseModel):
    id: str
    label: str
    short_label: str
    tier: str
    hint: str


MediaAiTarget = Literal["media", "back_cover", "gatefold", "inner_sleeves"]
MediaTriageDismissScope = Literal["media", "cover", "previews"]


class MediaTriageDismissRequest(BaseModel):
    dismissed: bool
    scopes: list[MediaTriageDismissScope] = Field(min_length=1)
    reason: str = Field(default="lacks_discogs_metadata", max_length=200)


class MediaTriageDismissResponse(BaseModel):
    release_id: int
    scopes: list[MediaTriageDismissScope]
    triage_dismissals: dict[int, list[MediaTriageDismissScope]]


class MediaArtTargetStatus(BaseModel):
    applicable: bool = True
    status: Literal[
        "not_applicable",
        "manual",
        "removed",
        "complete",
        "partial",
        "checked_empty",
        "missing",
    ]
    source: Literal["manual", "ai", "cv", "none"] = "none"
    model: str | None = None
    model_short_label: str | None = None
    matched_count: int = 0
    expected_count: int = 0
    scanned_at: str | None = None


class MediaArtTargetCoverage(BaseModel):
    eligible: int = 0
    found: int = 0
    missing: int = 0
    manual: int = 0
    checked_empty: int = 0


class MediaArtStatusResponse(BaseModel):
    enabled: bool
    llm_configured: bool
    ai_fallback_enabled: bool
    ai_model: str
    effective_default_model: str = ""
    media_art_model_override: str = ""
    available_models: list[MediaArtAIModelOption] = Field(default_factory=list)
    total_releases: int = 0
    with_art: int = 0
    ai_scanned: int = 0
    missing_or_incomplete: int = 0
    ai_running: bool = False
    ai_current: int = 0
    ai_total: int = 0
    ai_updated: int = 0
    ai_skipped: int = 0
    ai_current_title: str | None = None
    ai_model_used: str | None = None
    ai_last_error: str | None = None
    ai_message: str = ""
    ai_targets: list[MediaAiTarget] = Field(default_factory=list)
    ai_scope: str | None = None
    ai_found_counts: dict[MediaAiTarget, int] = Field(default_factory=dict)
    target_coverage: dict[MediaAiTarget, MediaArtTargetCoverage] = Field(default_factory=dict)
    triage_dismissals: dict[int, list[MediaTriageDismissScope]] = Field(default_factory=dict)


class MediaArtAIScanRequest(BaseModel):
    model: str | None = Field(default=None, max_length=200)
    targets: list[MediaAiTarget] | None = None
    overwrite_manual: bool = False


class MediaArtAIScanResponse(BaseModel):
    release_id: int
    inner_sleeves: list[InnerSleeve] = Field(default_factory=list)
    media_art: MediaArtInfo | None = None
    media_art_hidden: bool = False
    back_cover_image: str | None = None
    back_cover_automatic: bool = False
    gatefold_image: str | None = None
    gatefold_center_image: str | None = None
    gatefold_right_image: str | None = None
    gatefold_panels: Literal[2, 3] = 2
    gatefold_automatic: bool = False
    model_used: str
    matched_sides: int = 0
    back_cover_found: bool = False
    gatefold_found: bool = False
    inner_sleeves_found: int = 0
    scanned_targets: list[MediaAiTarget] = Field(default_factory=list)
    gallery_photo_count: int = 0
    media_art_targets: dict[MediaAiTarget, MediaArtTargetStatus] | None = None


MediaArtReleaseAIScanState = Literal["idle", "running", "done", "error"]
MediaArtReleaseAIScanPhase = Literal[
    "idle",
    "fetching_photos",
    "analyzing",
    "cropping",
    "done",
    "error",
]


class MediaArtReleaseAIScanStatusResponse(BaseModel):
    release_id: int
    state: MediaArtReleaseAIScanState = "idle"
    phase: MediaArtReleaseAIScanPhase = "idle"
    model: str | None = None
    targets: list[MediaAiTarget] = Field(default_factory=list)
    started_at: str | None = None
    finished_at: str | None = None
    error: str | None = None
    result: MediaArtAIScanResponse | None = None


class MediaArtAIReviewItem(BaseModel):
    release_id: int
    title: str
    artists: list[str]
    cover_image: str | None = None
    model_used: str
    model_short_label: str
    updated_at: str | None = None
    hidden: bool = False
    category: Literal["found_art", "back_cover_only", "empty"]
    expected_sides: int = 0
    matched_sides: int = 0
    back_cover_found: bool = False
    preview_urls: list[str] = Field(default_factory=list)
    back_cover_url: str | None = None
    gatefold_found: bool = False
    gatefold_url: str | None = None
    gatefold_center_url: str | None = None
    gatefold_right_url: str | None = None
    gatefold_panels: Literal[2, 3] = 2
    inner_sleeves_found: int = 0
    inner_sleeve_urls: list[str] = Field(default_factory=list)
    scanned_targets: list[MediaAiTarget] = Field(default_factory=list)
    targets: dict[MediaAiTarget, MediaArtTargetStatus] = Field(default_factory=dict)


class MediaArtAIReviewResponse(BaseModel):
    total_ai_scanned: int = 0
    found_art_count: int = 0
    back_cover_only_count: int = 0
    empty_count: int = 0
    hidden_count: int = 0
    gatefold_count: int = 0
    inner_sleeves_count: int = 0
    items: list[MediaArtAIReviewItem] = Field(default_factory=list)


class MediaArtAIAssistRequest(BaseModel):
    scope: Literal["missing", "all", "rescan"] = "missing"
    model: str | None = Field(default=None, max_length=200)
    targets: list[MediaAiTarget] | None = None
    preserve_manual: bool = True
    only_gatefold_tagged: bool = False
    release_ids: list[int] | None = Field(default=None, max_length=5000)


class MediaArtAIAssistPreviewResponse(BaseModel):
    model: str
    model_short_label: str
    estimated_cost_usd: float | None = None
    targets: list[MediaAiTarget]
    scope: Literal["missing", "all"]
    matching_count: int = 0
    skipped_manual: int = 0
    skipped_already_scanned: int = 0
    skipped_not_applicable: int = 0
    skipped_hidden_media: int = 0
    skipped_dismissed: int = 0
    per_target_matching: dict[MediaAiTarget, int] = Field(default_factory=dict)
    coverage: dict[MediaAiTarget, MediaArtTargetCoverage] = Field(default_factory=dict)


class SleevePhotoInput(BaseModel):
    """A Discogs photo of the sleeve, or None to forget it."""

    image_url: str | None = Field(default=None, max_length=2048)

    @field_validator("image_url")
    @classmethod
    def _validate_image(cls, value: str | None) -> str | None:
        if value is not None and not discogs_image_url(value):
            raise ValueError("Choose a public Discogs release image")
        return value


class GatefoldInput(SleevePhotoInput):
    """image_url is the full spread unless separate interior panels are supplied."""

    center_image_url: str | None = Field(default=None, max_length=2048)
    right_image_url: str | None = Field(default=None, max_length=2048)
    panel_count: Literal[2, 3] | None = None

    @model_validator(mode="after")
    def _validate_panels(self) -> GatefoldInput:
        if self.center_image_url is not None:
            self._validate_image(self.center_image_url)
        if self.right_image_url is not None:
            self._validate_image(self.right_image_url)

        if self.image_url is None:
            if self.center_image_url is not None or self.right_image_url is not None:
                raise ValueError("Choose a left panel photo before adding center or right panels")
            self.panel_count = 2
            return self

        if self.center_image_url is not None and self.right_image_url is None:
            raise ValueError("Choose left, center, and right photos for a 3-panel trifold")

        inferred: Literal[2, 3] = 3 if self.center_image_url is not None else 2
        resolved: Literal[2, 3] = inferred if self.panel_count is None else self.panel_count

        if resolved == 2 and self.center_image_url is not None:
            raise ValueError("A 2-panel gatefold cannot include a center panel photo")
        if resolved == 3 and self.right_image_url is not None and self.center_image_url is None:
            raise ValueError("Choose a center panel photo for a 3-panel trifold")

        urls = [
            u
            for u in (self.image_url, self.center_image_url, self.right_image_url)
            if u is not None
        ]
        if len(urls) != len(set(urls)):
            raise ValueError("Choose distinct photos for each gatefold panel")

        self.panel_count = resolved
        return self


class InnerSleeveInput(SleevePhotoInput):
    automatic: bool = False


class BackCoverResponse(BaseModel):
    release_id: int
    back_cover_image: str | None = None
    inner_sleeves: list[InnerSleeve]


class GatefoldResponse(BaseModel):
    release_id: int
    gatefold_image: str | None = None
    gatefold_center_image: str | None = None
    gatefold_right_image: str | None = None
    gatefold_panels: Literal[2, 3] = 2
    gatefold_automatic: bool = False
    inner_sleeves: list[InnerSleeve]


class ReleaseDetail(ReleaseSummary):
    inner_sleeves: list[InnerSleeve] = Field(default_factory=list)
    tracklist: list[TrackItem]
    identifiers: list[IdentifierItem]
    community: CommunityInfo
    videos: list[VideoItem]
    details_fetched_at: str | None = None
    synced_at: str | None = None
    price_history: list[PriceSnapshotPoint] = Field(default_factory=list)
    receipts: list[ReleaseReceiptRecord] = Field(default_factory=list)
    cover_palette: CoverPaletteInfo | None = None
    external_listen_url: str | None = None
    external_listen_label: str | None = None
    gatefold_image: str | None = None
    gatefold_center_image: str | None = None
    gatefold_right_image: str | None = None
    gatefold_panels: Literal[2, 3] = 2
    gatefold_automatic: bool = False
    plex_url: str | None = None
    plex_app_url: str | None = None
    edition_hint: EditionHint | None = None
    media_art: MediaArtInfo | None = None
    media_art_hidden: bool = False
    media_art_ai_model: str | None = None
    media_art_targets: dict[MediaAiTarget, MediaArtTargetStatus] | None = None
    back_cover_image: str | None = None
    # Found by the barcode on a Discogs photo rather than picked by the owner.
    back_cover_automatic: bool = False


class FolderInfo(BaseModel):
    folder_id: int
    name: str
    count: int = 0


class FieldInfo(BaseModel):
    field_id: int
    name: str
    field_type: str
    options: list[str] = Field(default_factory=list)
    position: int = 0


class CollectionFacets(BaseModel):
    genres: list[str]
    styles: list[str]
    retailers: list[str]
    formats: list[str]
    artists: list[str] = Field(default_factory=list)
    series: list[str] = Field(default_factory=list)
    folders: list[FolderInfo]
    fields: list[FieldInfo]


class CollectionResponse(BaseModel):
    items: list[ReleaseSummary]
    facets: CollectionFacets
    total: int
    price_floor_usd: float
    # Artist name -> MusicBrainz sort name ("Dylan, Bob"), for "Last name" sorting.
    artist_sort_names: dict[str, str] = Field(default_factory=dict)
    # Artist name -> official website (http/https) listed on MusicBrainz.
    artist_websites: dict[str, str] = Field(default_factory=dict)


class PortfolioSeriesPoint(BaseModel):
    date: str
    fallback_value: float
    realtime_value: float
    cost_basis: float
    priced_count: int
    item_count: int
    discogs_min: float | None = None
    discogs_median: float | None = None
    discogs_max: float | None = None


class MoverItem(BaseModel):
    release_id: int
    title: str
    artists: list[str]
    cover_image: str | None = None
    paid: float
    current: float
    gain_usd: float
    gain_pct: float
    value_source: ValueSource


class BreakdownItem(BaseModel):
    label: str
    count: int
    spend_usd: float = 0.0
    value_usd: float = 0.0


class AcquisitionPoint(BaseModel):
    month: str
    count: int
    spend_usd: float


class RarityItem(BaseModel):
    release_id: int
    title: str
    artists: list[str]
    year: int | None = None
    cover_image: str | None = None
    have: int
    want: int
    want_have_ratio: float
    num_for_sale: int | None = None
    lowest_price: float | None = None
    display_price: float | None = None
    pressing_label: str | None = None
    edition_stamp: str | None = None


class RaritySummary(BaseModel):
    tracked_count: int = 0
    median_have: int = 0
    high_demand_count: int = 0
    off_market_count: int = 0
    numbered_count: int = 0


class PressingBucket(BaseModel):
    label: str
    count: int
    pct: float = 0.0
    spend_usd: float = 0.0
    value_usd: float = 0.0


class PressingBreakdown(BaseModel):
    total_discs: int = 0
    colored_count: int = 0
    standard_black_count: int = 0
    by_finish: list[PressingBucket] = Field(default_factory=list)
    by_disc_config: list[PressingBucket] = Field(default_factory=list)
    by_edition_trait: list[PressingBucket] = Field(default_factory=list)


class PortfolioStats(BaseModel):
    total_records: int
    records_with_purchase: int
    records_missing_purchase: int
    records_missing_purchase_date: int = 0
    total_cost_usd: float
    fallback_value_usd: float
    realtime_listings_usd: float
    traded_cost_usd: float
    traded_market_usd: float
    traded_gain_usd: float
    traded_gain_pct: float
    discogs_min_usd: float | None = None
    discogs_median_usd: float | None = None
    discogs_max_usd: float | None = None
    discogs_value_date: str | None = None
    avg_cost_usd: float
    avg_value_usd: float
    preorders_count: int
    preorders_spend_usd: float
    unassigned_count: int
    unassigned_spend_usd: float
    price_floor_usd: float
    winners: list[MoverItem]
    losers: list[MoverItem]
    series: list[PortfolioSeriesPoint]
    by_style: list[BreakdownItem]
    by_genre: list[BreakdownItem]
    by_year: list[BreakdownItem]
    by_decade: list[BreakdownItem]
    by_retailer: list[BreakdownItem]
    by_format: list[BreakdownItem]
    acquisitions_by_month: list[AcquisitionPoint]
    acquisitions_confirmed_by_month: list[AcquisitionPoint] = Field(default_factory=list)
    flatline_start: str | None = None
    flatline_end: str | None = None
    rarest_pressings: list[RarityItem] = Field(default_factory=list)
    highest_demand: list[RarityItem] = Field(default_factory=list)
    rarity_summary: RaritySummary = Field(default_factory=RaritySummary)
    pressing_breakdown: PressingBreakdown = Field(default_factory=PressingBreakdown)


class ParsedNoteHint(BaseModel):
    suggested_price_usd: float | None = None
    detected_currency: str | None = None
    detected_amount: float | None = None
    suggested_retailer: str | None = None
    confidence: Literal["high", "medium", "low"] = "low"


class InboxItem(BaseModel):
    release_id: int
    title: str
    artists: list[str]
    year: int | None = None
    cover_image: str | None = None
    date_added: str | None = None
    notes_text: str | None = None
    hint: ParsedNoteHint


class DiscogsReleasePreview(BaseModel):
    release_id: int
    title: str
    artists: list[str] = Field(default_factory=list)
    year: int | None = None
    thumb: str | None = None
    cover_image: str | None = None
    format_summary: str | None = None
    catno: str | None = None
    label: str | None = None
    in_collection: bool = False
    in_wantlist: bool = False


class DiscogsSearchResult(BaseModel):
    release_id: int
    title: str
    year: int | None = None
    thumb: str | None = None
    cover_image: str | None = None
    format_summary: str | None = None
    catno: str | None = None
    label: str | None = None
    country: str | None = None
    in_collection: bool = False
    in_wantlist: bool = False


class PreorderLinkInput(BaseModel):
    release_id: int | None = None
    url_or_id: str | None = None
    preview: DiscogsReleasePreview | None = None


class PreorderRecord(BaseModel):
    id: int
    title: str
    price_usd: float
    retailer: str
    order_date: str | None = None
    expected_ship_date: str | None = None
    order_number: str | None = None
    currency: str | None = None
    item_price: float | None = None
    shipping_cost: float | None = None
    tax_amount: float | None = None
    order_total: float | None = None
    receipt_id: int | None = None
    receipt_filename: str | None = None
    receipt_url: str | None = None
    order_type: OrderType = "preorder"
    status: PreorderStatus = "pending"
    notes: str | None = None
    linked_release_id: int | None = None
    linked_release: DiscogsReleasePreview | None = None
    created_at: str
    updated_at: str


class PreorderInput(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    price_usd: float = Field(ge=0)
    retailer: str = Field(min_length=1, max_length=200)
    order_date: str | None = None
    expected_ship_date: str | None = Field(default=None, max_length=40)
    order_number: str | None = Field(default=None, max_length=120)
    currency: str | None = Field(default=None, max_length=12)
    item_price: float | None = Field(default=None, ge=0)
    shipping_cost: float | None = Field(default=None, ge=0)
    tax_amount: float | None = Field(default=None, ge=0)
    order_total: float | None = Field(default=None, ge=0)
    receipt_id: int | None = None
    order_type: OrderType = "order"
    status: PreorderStatus = "pending"
    notes: str | None = None
    linked_release_id: int | None = None
    linked_release_meta: dict[str, Any] | None = None


class PreorderUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    price_usd: float | None = Field(default=None, ge=0)
    retailer: str | None = Field(default=None, min_length=1, max_length=200)
    order_date: str | None = None
    expected_ship_date: str | None = Field(default=None, max_length=40)
    order_number: str | None = Field(default=None, max_length=120)
    currency: str | None = Field(default=None, max_length=12)
    item_price: float | None = Field(default=None, ge=0)
    shipping_cost: float | None = Field(default=None, ge=0)
    tax_amount: float | None = Field(default=None, ge=0)
    order_total: float | None = Field(default=None, ge=0)
    receipt_id: int | None = None
    order_type: OrderType | None = None
    status: PreorderStatus | None = None
    notes: str | None = None
    linked_release_id: int | None = None
    linked_release_meta: dict[str, Any] | None = None


class PreorderArriveInput(BaseModel):
    release_id: int | None = None
    price_usd: float | None = Field(default=None, ge=0)
    retailer: str | None = None
    purchase_date: str | None = None
    notes: str | None = None
    remove_preorder: bool = False
    add_to_discogs: bool = False
    folder_id: int = Field(default=1, ge=1)
    remove_from_wantlist: bool = False
    allow_duplicate: bool = False


class PreorderArriveResponse(PurchaseRecord):
    added_to_discogs: bool = False
    discogs_instance_id: int | None = None
    removed_from_wantlist: bool = False
    warnings: list[str] = Field(default_factory=list)


class UnassignedRecord(BaseModel):
    id: int
    title: str
    price_usd: float
    retailer: str
    purchase_date: str | None = None
    notes: str | None = None
    created_at: str
    updated_at: str


class UnassignedInput(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    price_usd: float = Field(ge=0)
    retailer: str = Field(min_length=1, max_length=200)
    purchase_date: str | None = None
    notes: str | None = None


class UnassignedUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    price_usd: float | None = Field(default=None, ge=0)
    retailer: str | None = Field(default=None, min_length=1, max_length=200)
    purchase_date: str | None = None
    notes: str | None = None


class UnassignedAssignInput(BaseModel):
    release_id: int
    price_usd: float | None = Field(default=None, ge=0)
    retailer: str | None = None
    purchase_date: str | None = None
    notes: str | None = None


WantlistPriority = Literal["high", "normal", "paused"]
WantlistAlertType = Literal["target_hit", "back_in_stock", "price_drop", "new_low"]


class WantlistItem(BaseModel):
    want_id: int
    release_id: int
    date_added: str | None = None
    title: str
    artists: list[str]
    year: int | None = None
    genres: list[str]
    styles: list[str]
    labels: list[LabelInfo]
    formats: list[FormatInfo]
    cover_image: str | None = None
    thumb: str | None = None
    cover_source: CoverSource = "discogs"
    discogs_cover_image: str | None = None
    cover_audit: CoverAuditInfo | None = None
    master_id: int | None = None
    resource_url: str | None = None
    lowest_price: float | None = None
    num_for_sale: int | None = None
    price_updated_at: str | None = None
    prev_lowest_price: float | None = None
    all_time_low: float | None = None
    all_time_high: float | None = None
    blocked_from_sale: bool = False
    synced_at: str | None = None
    priority: WantlistPriority = "normal"
    target_price_usd: float | None = None
    alert_on_back_in_stock: bool = True
    alert_on_drop_pct: float | None = None
    notes: str | None = None
    last_alerted_price: float | None = None
    last_alerted_at: str | None = None
    price_delta_usd: float | None = None
    price_delta_pct: float | None = None
    is_target_hit: bool = False
    is_all_time_low: bool = False


class WantlistWatchUpdate(BaseModel):
    priority: WantlistPriority | None = None
    target_price_usd: float | None = Field(default=None, ge=0)
    alert_on_back_in_stock: bool | None = None
    alert_on_drop_pct: float | None = Field(default=None, ge=1.0, le=95.0)
    notes: str | None = None


class WantlistPriceEvent(BaseModel):
    id: int
    observed_at: str
    release_id: int
    lowest_price: float | None = None
    num_for_sale: int | None = None


class WantlistAlertRecord(BaseModel):
    id: int
    release_id: int
    title: str
    alert_type: WantlistAlertType
    old_price: float | None = None
    new_price: float | None = None
    target_price: float | None = None
    num_for_sale: int | None = None
    acknowledged: bool = False
    created_at: str
    notify_status: str | None = None
    notified_at: str | None = None
    notify_error: str | None = None


class DiscordNotificationStatus(BaseModel):
    webhook_configured: bool
    ready: bool
    enabled: bool
    webhook_id_masked: str | None = None
    thread_id_source: Literal["env", "settings", "none"]
    effective_thread_id: str | None = None
    bot_configured: bool = False
    channel_configured: bool = False
    channel_id_source: Literal["env", "settings", "none"] = "none"
    effective_channel_id: str | None = None
    delivery_mode: Literal["bot", "webhook", "none"] = "none"
    interactive_dismiss_ready: bool = False
    gateway_connected: bool = False
    last_sent_at: str | None = None
    last_status: str | None = None
    last_error: str | None = None


class TelegramNotificationStatus(BaseModel):
    bot_configured: bool
    chat_configured: bool
    ready: bool
    enabled: bool
    chat_id_source: Literal["env", "settings", "none"]
    chat_id_masked: str | None = None
    thread_id_source: Literal["env", "settings", "none"]
    effective_thread_id: int | None = None
    interactive_dismiss_ready: bool = False
    poller_active: bool = False
    last_sent_at: str | None = None
    last_status: str | None = None
    last_error: str | None = None
    discord: DiscordNotificationStatus | None = None


class TelegramTestResponse(BaseModel):
    ok: bool
    used_photo: bool = False
    detail: str
    sent_at: str | None = None


class WantlistDetail(WantlistItem):
    price_events: list[WantlistPriceEvent] = Field(default_factory=list)
    alerts: list[WantlistAlertRecord] = Field(default_factory=list)


class WantlistRefreshRequest(BaseModel):
    silent: bool = False
    only_unpriced: bool = False


class WantlistSyncResponse(BaseModel):
    total: int
    added: int
    removed: int
    pricing_started: bool
    synced_at: str


class WantlistMonitorProgress(BaseModel):
    running: bool = False
    current: int = 0
    total: int = 0
    silent: bool = False
    started_at: str | None = None
    message: str = ""


class WantlistMonitorStatus(BaseModel):
    progress: WantlistMonitorProgress
    monitor_active: bool
    discogs_configured: bool
    unacknowledged_alerts: int = 0
    high_priority_count: int = 0
    normal_priority_count: int = 0
    paused_priority_count: int = 0
    priced_count: int = 0
    total_count: int = 0
    last_checked_at: str | None = None


class SyncRunRecord(BaseModel):
    id: int
    job_type: str
    status: str
    started_at: str
    finished_at: str | None = None
    items_synced: int = 0
    deep_fetched: int = 0
    prices_refreshed: int = 0
    wantlist_synced: int = 0
    new_releases: int = 0
    error_message: str | None = None


class SyncProgress(BaseModel):
    running: bool = False
    job_type: str | None = None
    phase: str | None = None
    current: int = 0
    total: int = 0
    started_at: str | None = None
    message: str = ""


class AppSettings(BaseModel):
    archive_title: str = "Vinyl Archive"
    price_floor_usd: float = 2.0
    fx_rates: dict[str, float]
    daily_sync_hour: int = Field(ge=0, le=23)
    daily_sync_minute: int = Field(ge=0, le=59)
    price_refresh_mode: PriceRefreshMode = "daily"
    price_refresh_weekday: int = Field(ge=0, le=6)
    rolling_batch_size: int = Field(ge=1, le=500)
    scheduler_enabled: bool = True
    wantlist_monitor_enabled: bool = True
    wantlist_restock_only_alerts: bool = True
    wantlist_grail_tracked_low_alerts: bool = True
    wantlist_high_interval_minutes: int = Field(default=5, ge=1, le=1440)
    wantlist_normal_interval_minutes: int = Field(default=30, ge=5, le=1440)
    wantlist_drop_pct_threshold: float = Field(default=15.0, ge=1.0, le=95.0)
    wantlist_alert_cooldown_hours: int = Field(default=24, ge=1, le=720)
    show_non_vinyl: bool = False
    llm_model: str = ""
    media_art_enabled: bool = True
    media_art_ai_fallback: bool = False
    media_art_ai_model: str = ""
    telegram_enabled: bool = True
    telegram_chat_id: str = ""
    telegram_thread_id: int | None = Field(default=None, ge=1, le=2_147_483_647)
    discord_enabled: bool = True
    discord_channel_id: str = ""
    discord_thread_id: str = ""


class SettingsUpdate(BaseModel):
    archive_title: str | None = Field(default=None, max_length=80)
    price_floor_usd: float | None = Field(default=None, ge=0)
    fx_rates: dict[str, float] | None = None
    daily_sync_hour: int | None = Field(default=None, ge=0, le=23)
    daily_sync_minute: int | None = Field(default=None, ge=0, le=59)
    price_refresh_mode: PriceRefreshMode | None = None
    price_refresh_weekday: int | None = Field(default=None, ge=0, le=6)
    rolling_batch_size: int | None = Field(default=None, ge=1, le=500)
    scheduler_enabled: bool | None = None
    wantlist_monitor_enabled: bool | None = None
    wantlist_restock_only_alerts: bool | None = None
    wantlist_grail_tracked_low_alerts: bool | None = None
    wantlist_high_interval_minutes: int | None = Field(default=None, ge=1, le=1440)
    wantlist_normal_interval_minutes: int | None = Field(default=None, ge=5, le=1440)
    wantlist_drop_pct_threshold: float | None = Field(default=None, ge=1.0, le=95.0)
    wantlist_alert_cooldown_hours: int | None = Field(default=None, ge=1, le=720)
    show_non_vinyl: bool | None = None
    llm_model: str | None = Field(default=None, max_length=200)
    media_art_enabled: bool | None = None
    media_art_ai_fallback: bool | None = None
    media_art_ai_model: str | None = Field(default=None, max_length=200)
    telegram_enabled: bool | None = None
    telegram_chat_id: str | None = None
    telegram_thread_id: int | None = Field(default=None, ge=1, le=2_147_483_647)
    discord_enabled: bool | None = None
    discord_channel_id: str | None = None
    discord_thread_id: str | None = None


class SyncStatus(BaseModel):
    progress: SyncProgress
    last_run: SyncRunRecord | None = None
    discogs_configured: bool
    discogs_username: str | None = None
    scheduler_active: bool
    timezone: str
    settings: AppSettings


class SyncTriggerRequest(BaseModel):
    job_type: JobType = "full"


class HealthResponse(BaseModel):
    status: str
    db_ready: bool
    discogs_configured: bool
    discogs_username: str | None = None
    total_records: int
    last_sync_at: str | None = None


class ImportSummary(BaseModel):
    releases_imported: int = 0
    purchases_imported: int = 0
    price_snapshots_imported: int = 0
    wantlist_imported: int = 0
    preorders_imported: int = 0
    unassigned_imported: int = 0
    portfolio_snapshots_created: int = 0
    details: dict[str, Any] = Field(default_factory=dict)


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=1, max_length=500)


class AuthStatusResponse(BaseModel):
    auth_enabled: bool
    authenticated: bool
    username: str | None = None
    auth_method: str | None = None
    password_login_enabled: bool = False
    read_only: bool = False
    csrf_token: str | None = None
    archive_title: str = "Vinyl Archive"


TriageConfidence = Literal["high", "medium", "low"]


class TriageStatusResponse(BaseModel):
    llm_configured: bool
    llm_model: str


class ScreenshotTriageInput(BaseModel):
    image_data_url: str = Field(min_length=20, max_length=22_000_000)


class ReleaseReceiptRecord(BaseModel):
    id: int
    release_id: int
    receipt_id: int
    filename: str
    content_type: str
    byte_size: int
    file_url: str
    purchase_date: str | None = None
    order_number: str | None = None
    retailer_detected: str | None = None
    currency: str | None = None
    item_price: float | None = None
    shipping_cost: float | None = None
    tax_amount: float | None = None
    order_total: float | None = None
    confidence: TriageConfidence = "medium"
    evidence: str = ""
    created_at: str
    updated_at: str


class ScreenshotDateMatch(BaseModel):
    release_id: int
    title: str
    artists: list[str] = Field(default_factory=list)
    retailer: str
    purchase_date: str
    confidence: TriageConfidence = "medium"
    evidence: str = ""
    receipt_id: int | None = None
    receipt_filename: str | None = None
    receipt_url: str | None = None
    order_number: str | None = None
    retailer_detected: str | None = None
    currency: str | None = None
    item_price: float | None = None
    shipping_cost: float | None = None
    tax_amount: float | None = None
    order_total: float | None = None
    existing_purchase_date: str | None = None
    existing_price_usd: float | None = None
    existing_retailer: str | None = None
    already_dated: bool = False
    has_purchase: bool = True
    suggested_price_usd: float | None = None


class ScreenshotUnmatchedOrder(BaseModel):
    id: int | None = None
    label: str
    purchase_date: str | None = None
    evidence: str = ""
    receipt_id: int | None = None
    receipt_filename: str | None = None
    receipt_url: str | None = None
    retailer_detected: str | None = None
    order_number: str | None = None
    expected_ship_date: str | None = None
    currency: str | None = None
    item_price: float | None = None
    shipping_cost: float | None = None
    tax_amount: float | None = None
    order_total: float | None = None
    suggested_price_usd: float | None = None


class ScreenshotTriageUsage(BaseModel):
    model: str
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None
    cost_usd: float | None = None


class ScreenshotTriageResponse(BaseModel):
    matches: list[ScreenshotDateMatch] = Field(default_factory=list)
    unmatched: list[ScreenshotUnmatchedOrder] = Field(default_factory=list)
    usage: ScreenshotTriageUsage
    candidates_considered: int = 0


TriageQueueItemStatus = Literal["queued", "scanning", "done", "error"]
TriageScope = Literal["missing_dates", "missing_receipts", "new_preorders"]


class TriageReceiptCoverage(BaseModel):
    total_priced: int = 0
    with_receipt: int = 0
    no_receipt: int = 0
    missing_receipt: int = 0
    missing_date: int = 0
    unpriced_missing_receipt: int = 0


class TriageQueueImageInput(BaseModel):
    filename: str = Field(default="receipt", max_length=200)
    image_data_url: str = Field(min_length=20, max_length=22_000_000)


class TriageQueueEnqueueInput(BaseModel):
    images: list[TriageQueueImageInput] = Field(min_length=1, max_length=20)
    scope: TriageScope = "missing_receipts"


class TriageQueueApplyItem(BaseModel):
    release_id: int
    purchase_date: str = Field(min_length=8, max_length=32)
    price_usd: float | None = Field(default=None, ge=0)
    retailer: str | None = Field(default=None, max_length=200)
    notes: str | None = Field(default=None, max_length=1000)


class TriageQueueApplyInput(BaseModel):
    items: list[TriageQueueApplyItem] = Field(min_length=1, max_length=100)


class TriageMatchUpdateInput(BaseModel):
    purchase_date: str | None = Field(default=None, max_length=32)
    order_number: str | None = Field(default=None, max_length=120)
    retailer_detected: str | None = Field(default=None, max_length=120)
    currency: str | None = Field(default=None, max_length=12)
    item_price: float | None = Field(default=None, ge=0)
    shipping_cost: float | None = Field(default=None, ge=0)
    tax_amount: float | None = Field(default=None, ge=0)
    order_total: float | None = Field(default=None, ge=0)
    evidence: str | None = Field(default=None, max_length=240)


class TriageMatchCreateInput(TriageMatchUpdateInput):
    release_id: int
    receipt_id: int


class ReleaseReceiptUpdateInput(TriageMatchUpdateInput):
    pass


class TriageReceiptSummary(BaseModel):
    purchase_date: str | None = None
    order_number: str | None = None
    retailer_detected: str | None = None
    currency: str | None = None
    item_price: float | None = None
    shipping_cost: float | None = None
    tax_amount: float | None = None
    order_total: float | None = None
    evidence: str = ""


class DirectReceiptAttachInput(BaseModel):
    filename: str = Field(default="receipt", max_length=200)
    image_data_url: str = Field(min_length=20, max_length=22_000_000)
    extract_ai: bool = True
    purchase_date: str | None = Field(default=None, max_length=32)
    order_number: str | None = Field(default=None, max_length=120)
    retailer_detected: str | None = Field(default=None, max_length=120)
    currency: str | None = Field(default=None, max_length=12)
    item_price: float | None = Field(default=None, ge=0)
    shipping_cost: float | None = Field(default=None, ge=0)
    tax_amount: float | None = Field(default=None, ge=0)
    order_total: float | None = Field(default=None, ge=0)
    evidence: str | None = Field(default=None, max_length=240)


class DirectReceiptAttachResponse(BaseModel):
    receipt: ReleaseReceiptRecord
    suggested_price_usd: float | None = None
    ai_extracted: bool = False
    usage: ScreenshotTriageUsage | None = None


class TriageQueueItemRecord(BaseModel):
    id: int
    filename: str
    status: TriageQueueItemStatus
    scope: TriageScope = "missing_dates"
    receipt_id: int | None = None
    content_type: str | None = None
    receipt_url: str | None = None
    match_count: int = 0
    unmatched_count: int = 0
    total_tokens: int | None = None
    cost_usd: float | None = None
    model: str | None = None
    error_message: str | None = None
    detected_summary: TriageReceiptSummary | None = None
    created_at: str
    updated_at: str


class TriageQueueCounts(BaseModel):
    queued: int = 0
    scanning: int = 0
    done: int = 0
    error: int = 0
    total: int = 0


class TriagePreorderDraftRecord(BaseModel):
    id: int
    title: str
    retailer: str = ""
    order_date: str | None = None
    expected_ship_date: str | None = None
    order_number: str | None = None
    order_type: OrderType = "order"
    currency: str | None = None
    item_price: float | None = None
    shipping_cost: float | None = None
    tax_amount: float | None = None
    order_total: float | None = None
    price_usd: float | None = None
    confidence: TriageConfidence = "medium"
    evidence: str = ""
    notes: str | None = None
    source_item_id: int | None = None
    receipt_id: int | None = None
    receipt_filename: str | None = None
    receipt_url: str | None = None
    duplicate_preorder_id: int | None = None
    duplicate_preorder_title: str | None = None
    created_at: str
    updated_at: str


class TriagePreorderDraftUpdateInput(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    retailer: str | None = Field(default=None, max_length=200)
    order_date: str | None = Field(default=None, max_length=32)
    expected_ship_date: str | None = Field(default=None, max_length=40)
    order_number: str | None = Field(default=None, max_length=120)
    order_type: OrderType | None = None
    currency: str | None = Field(default=None, max_length=12)
    item_price: float | None = Field(default=None, ge=0)
    shipping_cost: float | None = Field(default=None, ge=0)
    tax_amount: float | None = Field(default=None, ge=0)
    order_total: float | None = Field(default=None, ge=0)
    price_usd: float | None = Field(default=None, ge=0)
    evidence: str | None = Field(default=None, max_length=240)
    notes: str | None = Field(default=None, max_length=1000)


class TriagePreorderDraftCreateInput(BaseModel):
    receipt_id: int | None = None
    source_item_id: int | None = None
    title: str | None = Field(default=None, max_length=300)
    retailer: str | None = Field(default=None, max_length=200)
    order_date: str | None = Field(default=None, max_length=32)
    expected_ship_date: str | None = Field(default=None, max_length=40)
    order_number: str | None = Field(default=None, max_length=120)
    order_type: OrderType | None = None
    currency: str | None = Field(default=None, max_length=12)
    item_price: float | None = Field(default=None, ge=0)
    shipping_cost: float | None = Field(default=None, ge=0)
    tax_amount: float | None = Field(default=None, ge=0)
    order_total: float | None = Field(default=None, ge=0)
    price_usd: float | None = Field(default=None, ge=0)
    notes: str | None = Field(default=None, max_length=1000)


class TriagePreorderDraftSplitInput(BaseModel):
    count: int = Field(default=2, ge=2, le=10)
    title: str | None = Field(default=None, min_length=1, max_length=300)
    retailer: str | None = Field(default=None, max_length=200)
    order_date: str | None = Field(default=None, max_length=32)
    expected_ship_date: str | None = Field(default=None, max_length=40)
    order_type: OrderType | None = None
    price_usd: float | None = Field(default=None, ge=0)


class TriagePreorderApplyItem(BaseModel):
    draft_id: int
    title: str | None = Field(default=None, min_length=1, max_length=300)
    retailer: str | None = Field(default=None, max_length=200)
    price_usd: float | None = Field(default=None, ge=0)
    order_date: str | None = Field(default=None, max_length=32)
    expected_ship_date: str | None = Field(default=None, max_length=40)
    order_number: str | None = Field(default=None, max_length=120)
    order_type: OrderType | None = None
    currency: str | None = Field(default=None, max_length=12)
    item_price: float | None = Field(default=None, ge=0)
    shipping_cost: float | None = Field(default=None, ge=0)
    tax_amount: float | None = Field(default=None, ge=0)
    order_total: float | None = Field(default=None, ge=0)
    notes: str | None = Field(default=None, max_length=1000)


class TriagePreorderApplyInput(BaseModel):
    items: list[TriagePreorderApplyItem] = Field(min_length=1, max_length=100)


class TriageQueueStateResponse(BaseModel):
    llm_configured: bool
    llm_model: str
    running: bool = False
    counts: TriageQueueCounts
    coverage: TriageReceiptCoverage = Field(default_factory=TriageReceiptCoverage)
    items: list[TriageQueueItemRecord] = Field(default_factory=list)
    matches: list[ScreenshotDateMatch] = Field(default_factory=list)
    unmatched: list[ScreenshotUnmatchedOrder] = Field(default_factory=list)
    preorder_drafts: list[TriagePreorderDraftRecord] = Field(default_factory=list)
    usage: ScreenshotTriageUsage


SeriesMediaType = Literal["anime", "game", "movie", "tv", "other"]
SeriesSource = Literal["ai", "manual"]


class SeriesTag(BaseModel):
    name: str
    media_type: SeriesMediaType = "other"
    source: SeriesSource = "manual"
    confidence: TriageConfidence = "high"


class SeriesGroupSummary(BaseModel):
    name: str
    media_type: SeriesMediaType = "other"
    count: int
    manual_count: int = 0


class SeriesStatusResponse(BaseModel):
    llm_configured: bool
    llm_model: str
    total_releases: int
    tagged_count: int
    standalone_count: int
    untagged_count: int
    manual_count: int
    series: list[SeriesGroupSummary] = Field(default_factory=list)


class SeriesAutoTagInput(BaseModel):
    mode: Literal["untagged", "retag_ai"] = "untagged"


class SeriesAssignmentItem(BaseModel):
    release_id: int
    title: str
    series_name: str | None = None
    media_type: SeriesMediaType = "other"
    confidence: TriageConfidence = "medium"


class SeriesAutoTagResponse(BaseModel):
    processed: int
    tagged: int
    standalone: int
    skipped_manual: int
    series_count: int
    usage: ScreenshotTriageUsage
    assignments: list[SeriesAssignmentItem] = Field(default_factory=list)


class ReleaseSeriesInput(BaseModel):
    series_name: str | None = Field(default=None, max_length=120)
    media_type: SeriesMediaType = "other"


class ReleaseSeriesResponse(BaseModel):
    release_id: int
    series: SeriesTag | None = None


class SeriesRenameInput(BaseModel):
    old_name: str = Field(min_length=1, max_length=120)
    new_name: str = Field(default="", max_length=120)
    media_type: SeriesMediaType | None = None


class SeriesRenameResponse(BaseModel):
    old_name: str
    new_name: str | None = None
    updated: int


PreviewStatus = Literal["matched", "partial", "unmatched", "unchecked", "unavailable"]
PreviewStorefront = Literal["us", "jp", "hk", "tw", "gb"]
PreviewMatchMode = Literal["smart", "order", "ai"]


class ReleasePreviewMeta(BaseModel):
    release_id: int
    status: PreviewStatus
    provider: str = "itunes"
    itunes_collection_id: int | None = None
    itunes_collection_name: str | None = None
    storefront: str | None = None
    matched_tracks: int = 0
    total_tracks: int = 0
    manual: bool = False
    external_listen_url: str | None = None
    external_listen_label: str | None = None
    checked_at: str


class UnmatchedPreviewRelease(BaseModel):
    release_id: int
    title: str
    artists: list[str] = Field(default_factory=list)
    track_count: int = 0
    matched_tracks: int = 0
    status: Literal["unmatched", "unchecked"] = "unmatched"
    has_youtube_videos: bool = False


class PreviewReleaseOverview(BaseModel):
    release_id: int
    title: str
    artists: list[str] = Field(default_factory=list)
    track_count: int = 0
    matched_tracks: int = 0
    status: PreviewStatus = "unchecked"
    itunes_collection_id: int | None = None
    itunes_collection_name: str | None = None
    storefront: str | None = None
    manual: bool = False
    external_listen_url: str | None = None
    external_listen_label: str | None = None
    has_youtube_videos: bool = False
    checked_at: str | None = None


class ItunesAlbumCandidate(BaseModel):
    collection_id: int
    collection_name: str
    artist_name: str
    track_count: int = 0
    artwork_url: str | None = None
    release_date: str | None = None
    storefront: PreviewStorefront = "us"
    collection_view_url: str | None = None


class PreviewSearchResponse(BaseModel):
    query: str
    storefront: PreviewStorefront = "us"
    candidates: list[ItunesAlbumCandidate] = Field(default_factory=list)


class ItunesSongCandidate(BaseModel):
    track_id: int
    track_name: str
    artist_name: str = ""
    collection_name: str | None = None
    duration_ms: int | None = None
    artwork_url: str | None = None
    preview_url: str
    storefront: PreviewStorefront = "us"


class PreviewSongSearchResponse(BaseModel):
    query: str
    storefront: PreviewStorefront = "us"
    candidates: list[ItunesSongCandidate] = Field(default_factory=list)


class SetTrackPreviewInput(BaseModel):
    preview_url: str = Field(min_length=12, max_length=600)
    itunes_track_id: int | None = None
    matched_title: str | None = Field(default=None, max_length=240)
    matched_artist: str | None = Field(default=None, max_length=240)


class ApplyPreviewAlbumInput(BaseModel):
    itunes_collection_id: int = Field(ge=1)
    storefront: PreviewStorefront = "us"
    match_mode: PreviewMatchMode = "smart"
    merge: bool = False


class PreviewBackfillProgress(BaseModel):
    running: bool = False
    processed: int = 0
    total: int = 0
    matched_releases: int = 0
    partial_releases: int = 0
    unmatched_releases: int = 0
    current_title: str | None = None
    last_error: str | None = None
    started_at: str | None = None
    finished_at: str | None = None


class AIAssistRequest(BaseModel):
    merge: bool = True
    max_itunes_calls: int = Field(default=28, ge=4, le=50)


class AIAssistProposalItem(BaseModel):
    track_index: int
    position: str = ""
    track_title: str
    preview_url: str
    itunes_track_id: int | None = None
    matched_title: str | None = None
    matched_artist: str | None = None
    match_score: float = 0.0
    source_album_id: int | None = None
    source_album_name: str | None = None
    source_artist_name: str | None = None
    storefront: str = "us"
    match_source: Literal["deterministic", "ai"] = "deterministic"


class AIAssistProgress(BaseModel):
    running: bool = False
    release_id: int | None = None
    release_title: str | None = None
    phase: str = "idle"
    step_message: str | None = None
    merge: bool = True
    matched_before: int = 0
    matched_now: int = 0
    total_tracks: int = 0
    itunes_calls: int = 0
    max_itunes_calls: int = 28
    llm_calls: int = 0
    cost_usd: float = 0.0
    discovered_albums: list[str] = Field(default_factory=list)
    proposed_matches: list[AIAssistProposalItem] = Field(default_factory=list)
    logs: list[str] = Field(default_factory=list)
    last_error: str | None = None
    started_at: str | None = None
    finished_at: str | None = None


class ApplyAIAssistInput(BaseModel):
    track_indices: list[int] = Field(default_factory=list)
    merge: bool = True


class SetUnavailableInput(BaseModel):
    unavailable: bool = True


class SetExternalLinkInput(BaseModel):
    url: str | None = Field(default=None, max_length=600)
    label: str | None = Field(default=None, max_length=60)


class PreviewStatusResponse(BaseModel):
    total_releases: int = 0
    matched_releases: int = 0
    partial_releases: int = 0
    unmatched_releases: int = 0
    unchecked_releases: int = 0
    unavailable_releases: int = 0
    total_tracks: int = 0
    matched_tracks: int = 0
    progress: PreviewBackfillProgress = Field(default_factory=PreviewBackfillProgress)
    llm_configured: bool = False
    llm_model: str | None = None
    ai_assist: AIAssistProgress = Field(default_factory=AIAssistProgress)
    unmatched: list[UnmatchedPreviewRelease] = Field(default_factory=list)
    releases: list[PreviewReleaseOverview] = Field(default_factory=list)


class PreviewUpgradeExtendedResponse(BaseModel):
    checked: int = 0
    already_extended: int = 0
    upgraded: int = 0
    unchanged: int = 0
    albums_fetched: int = 0


class PlexStatusResponse(BaseModel):
    signed_in: bool = False
    server_id: str | None = None
    server_name: str | None = None
    public_links: bool = False
    matched_at: str | None = None
    linked_count: int = 0
    release_count: int = 0
    album_count: int | None = None
    matching: bool = False
    last_error: str | None = None


class PlexPinResponse(BaseModel):
    pin_id: int
    auth_url: str


class PlexPinCheckResponse(BaseModel):
    signed_in: bool


class PlexServer(BaseModel):
    id: str
    name: str
    owned: bool


class PlexServersResponse(BaseModel):
    servers: list[PlexServer]


class PlexServerInput(BaseModel):
    server_id: str = Field(min_length=1, max_length=128)


class PlexSettingsInput(BaseModel):
    public_links: bool


class ResolvePreviewResponse(BaseModel):
    release_id: int
    meta: ReleasePreviewMeta
    tracklist: list[TrackItem] = Field(default_factory=list)


class YearInVinylNarrative(BaseModel):
    year: int
    date_mode: Literal["all", "confirmed"] = "all"
    fingerprint: str
    headline: str
    summary: str
    highlights: list[str] = Field(default_factory=list)
    model: str | None = None
    created_at: str
    stale: bool = False


class YearInVinylNarrativeRequest(BaseModel):
    confirmed_only: bool = False
    force: bool = False


class YearInVinylReleaseRef(BaseModel):
    release_id: int
    title: str
    artists: list[str] = Field(default_factory=list)
    year: int | None = None
    cover_image: str | None = None
    acquired_date: str | None = None
    used_fallback_date: bool = False
    dominant_color: str | None = None
    hue_bucket: str | None = None
    price_usd: float | None = None
    market_value_usd: float | None = None
    gain_usd: float | None = None
    gain_pct: float | None = None
    have: int | None = None
    want: int | None = None
    want_have_ratio: float | None = None
    edition_stamp: str | None = None
    wait_days: int | None = None
    rating: int | None = None
    pressing_label: str | None = None
    is_non_vinyl: bool = False


class YearInVinylMonthPoint(BaseModel):
    month: str
    label: str
    count: int = 0
    discs: int = 0
    spend_usd: float = 0.0
    priced_count: int = 0


class YearInVinylPaletteSwatch(BaseModel):
    key: str
    hex: str
    label: str
    count: int = 0
    pct: float = 0.0
    release_ids: list[int] = Field(default_factory=list)


class YearInVinylFootprint(BaseModel):
    total_records: int = 0
    total_discs: int = 0
    vinyl_count: int = 0
    non_vinyl_count: int = 0
    unit_counts: list[str] = Field(default_factory=list)
    shelf_width_cm: float = 0.0
    kallax_cubes: float = 0.0
    weight_kg: float = 0.0


class YearInVinylPressingSummary(BaseModel):
    colored_count: int = 0
    classic_black_count: int = 0
    colored_pct: float = 0.0
    top_finish: str | None = None
    by_finish: list[PressingBucket] = Field(default_factory=list)
    by_disc_config: list[PressingBucket] = Field(default_factory=list)


class YearInVinylListeningSummary(BaseModel):
    total_tracks: int = 0
    timed_tracks: int = 0
    total_duration_seconds: int = 0
    total_sides: int = 0


class YearInVinylCountItem(BaseModel):
    label: str
    count: int
    is_new: bool = False


class YearInVinylTasteSummary(BaseModel):
    oldest_release: YearInVinylReleaseRef | None = None
    newest_release: YearInVinylReleaseRef | None = None
    median_release_year: int | None = None
    by_decade: list[YearInVinylCountItem] = Field(default_factory=list)
    top_styles: list[YearInVinylCountItem] = Field(default_factory=list)
    top_genres: list[YearInVinylCountItem] = Field(default_factory=list)
    top_artists: list[YearInVinylCountItem] = Field(default_factory=list)
    top_labels: list[YearInVinylCountItem] = Field(default_factory=list)
    new_artists_count: int = 0
    returning_artists_count: int = 0
    new_artists_sample: list[str] = Field(default_factory=list)


class YearInVinylRaritySummary(BaseModel):
    tracked_count: int = 0
    median_have: int = 0
    rarest_pickup: YearInVinylReleaseRef | None = None
    most_wanted_pickup: YearInVinylReleaseRef | None = None
    off_market_count: int = 0
    off_market_sample: list[YearInVinylReleaseRef] = Field(default_factory=list)


class YearInVinylCurrencyItem(BaseModel):
    code: str
    count: int
    spend_usd: float = 0.0


class YearInVinylLedger(BaseModel):
    priced_count: int = 0
    total_spend_usd: float = 0.0
    avg_cost_per_record_usd: float = 0.0
    avg_cost_per_disc_usd: float = 0.0
    cohort_traded_count: int = 0
    cohort_traded_cost_usd: float = 0.0
    cohort_traded_value_usd: float = 0.0
    cohort_gain_usd: float = 0.0
    cohort_gain_pct: float = 0.0
    priciest_pickup: YearInVinylReleaseRef | None = None
    best_bargain: YearInVinylReleaseRef | None = None
    biggest_gainer: YearInVinylReleaseRef | None = None
    currencies: list[YearInVinylCurrencyItem] = Field(default_factory=list)


class YearInVinylRetailerItem(BaseModel):
    label: str
    count: int
    spend_usd: float = 0.0
    is_new: bool = False


class YearInVinylRetailerSummary(BaseModel):
    total_retailers: int = 0
    top_retailers: list[YearInVinylRetailerItem] = Field(default_factory=list)
    new_retailers_count: int = 0
    new_retailers_sample: list[str] = Field(default_factory=list)


class YearInVinylFranchiseItem(BaseModel):
    name: str
    media_type: str
    count: int
    sample_release_ids: list[int] = Field(default_factory=list)


class YearInVinylFranchiseSummary(BaseModel):
    tagged_count: int = 0
    tagged_pct: float = 0.0
    media_split: list[YearInVinylCountItem] = Field(default_factory=list)
    top_franchises: list[YearInVinylFranchiseItem] = Field(default_factory=list)


class YearInVinylEditionSummary(BaseModel):
    numbered_count: int = 0
    tracked_number_count: int = 0
    lowest_numbered: YearInVinylReleaseRef | None = None


class YearInVinylPreorderSummary(BaseModel):
    arrived_count: int = 0
    avg_wait_days: float = 0.0
    longest_wait: YearInVinylReleaseRef | None = None


class YearInVinylRatingsSummary(BaseModel):
    rated_count: int = 0
    avg_rating: float = 0.0
    five_star_count: int = 0
    top_rated: list[YearInVinylReleaseRef] = Field(default_factory=list)


class YearInVinylResponse(BaseModel):
    available_years: list[int] = Field(default_factory=list)
    selected_year: int | None = None
    date_mode: Literal["all", "confirmed"] = "all"
    undated_count: int = 0
    fallback_dated_count: int = 0
    fingerprint: str
    footprint: YearInVinylFootprint = Field(default_factory=YearInVinylFootprint)
    first_pickup: YearInVinylReleaseRef | None = None
    last_pickup: YearInVinylReleaseRef | None = None
    records: list[YearInVinylReleaseRef] = Field(default_factory=list)
    months: list[YearInVinylMonthPoint] = Field(default_factory=list)
    peak_month: YearInVinylMonthPoint | None = None
    peak_spend_month: YearInVinylMonthPoint | None = None
    active_months: int = 0
    longest_month_streak: int = 0
    longest_dry_spell_days: int | None = None
    palette_swatches: list[YearInVinylPaletteSwatch] = Field(default_factory=list)
    pressing: YearInVinylPressingSummary = Field(default_factory=YearInVinylPressingSummary)
    listening: YearInVinylListeningSummary = Field(default_factory=YearInVinylListeningSummary)
    taste: YearInVinylTasteSummary = Field(default_factory=YearInVinylTasteSummary)
    rarity: YearInVinylRaritySummary | None = None
    ledger: YearInVinylLedger | None = None
    retailers: YearInVinylRetailerSummary | None = None
    franchises: YearInVinylFranchiseSummary | None = None
    editions: YearInVinylEditionSummary | None = None
    preorders: YearInVinylPreorderSummary | None = None
    ratings: YearInVinylRatingsSummary | None = None
    narrative: YearInVinylNarrative | None = None
    llm_configured: bool = False
    llm_model: str | None = None


LLMKeySource = Literal["env_file", "LLM_API_KEY", "OPENROUTER_API_KEY"]
LLMProviderLabel = Literal["OpenRouter", "Ollama", "OpenAI-compatible"]
LLMFeatureId = Literal[
    "media_art_scan",
    "media_art_autofit",
    "receipt_ocr",
    "series_tagging",
    "track_previews",
    "year_in_vinyl",
]


class LLMAvailableModel(BaseModel):
    id: str
    label: str
    short_label: str
    tier: str | None = None
    hint: str | None = None


class LLMFeatureStatus(BaseModel):
    id: LLMFeatureId
    label: str
    active_model: str
    uses_override: bool = False


class LLMStatusResponse(BaseModel):
    configured: bool
    key_source: LLMKeySource | None = None
    provider_label: LLMProviderLabel
    base_url: str
    is_openrouter: bool
    env_default_model: str
    saved_default_model: str = ""
    effective_default_model: str
    media_art_model_override: str = ""
    effective_media_art_model: str
    media_art_ai_fallback: bool = False
    timeout_seconds: float
    available_models: list[LLMAvailableModel] = Field(default_factory=list)
    features: list[LLMFeatureStatus] = Field(default_factory=list)


class LLMSettingsUpdate(BaseModel):
    llm_model: str | None = Field(default=None, max_length=200)
    media_art_ai_model: str | None = Field(default=None, max_length=200)
    media_art_ai_fallback: bool | None = None


class LLMTestRequest(BaseModel):
    model: str | None = Field(default=None, max_length=200)


class LLMTestResponse(BaseModel):
    ok: bool
    model: str
    provider_label: LLMProviderLabel
    latency_ms: int = Field(ge=0)
    message: str
