import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  Loader2,
  Music2,
  Pencil,
  Save,
  Shuffle,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Video,
} from "lucide-react";
import {
  type CSSProperties,
  type DragEvent,
  lazy,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DiscogsLinksMenu } from "../components/DiscogsLinksMenu";
import { FxShippingCalc } from "../components/FxShippingCalc";
import { PlexListenLink } from "../components/PlexListenLink";
import type {
  PressingStudioTab,
  StudioQueueSection,
} from "../components/PressingStudioDrawer";
import { TracklistLoading, TracklistView } from "../components/TracklistView";
import { normalizeGatefoldPanels } from "../lib/gatefold";
import { mediaTypeLabel } from "../lib/mediaType";
import { OverlayHostProvider } from "../lib/overlayHost";
import { pickRandomReleaseId, rememberRandomPick } from "../lib/randomSpin";
import { cancelTrackedAnimations, handoffFromLivePose } from "../lib/waapiHandoff";
import {
  ALLOWED_RECEIPT_IMAGE_TYPES,
  isPdfReceiptFile,
  normalizeImageReceiptDataUrl,
  normalizeMimeType,
  readFileAsDataUrl,
  readPdfReceiptAsDataUrl,
} from "../lib/receiptFile";
import { VinylDiscSvg } from "../components/VinylDiscSvg";
import { getStageScale, VinylStage, type VinylStageHandle } from "../components/VinylStage";
import { api } from "../lib/api";
import {
  extractCleanArtists,
  extractFormatTags,
  formatDateShort,
  formatEditionStamp,
  formatPct,
  formatUsd,
  isDiscogsNumberedFormat,
  pickArtistWebsite,
  valueSourceLabel,
} from "../lib/format";
import {
  cachedReleaseDetail,
  loadReleaseDetail,
  prefetchReleaseDetailsWhenIdle,
  rememberReleaseDetail,
  warmReleaseImages,
} from "../lib/releaseDetailCache";
import {
  applyDocumentThemeColor,
  buildMobileSheetGradientStyle,
  buildPackagingThemeVars,
  buildReleaseGradientStyle,
  buildReleaseThemeColor,
  DEFAULT_ROOM_THEME_COLOR,
} from "../lib/releaseGradient";
import { findReleaseCardInSafeViewport } from "../lib/transitionOrigin";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { useSlidingPill } from "../lib/useSlidingPill";
import {
  type AutoAdvanceEvent,
  buildAlbumPreviewQueue,
  type GlobalTrackPreviewController,
  type NowPlayingMeta,
  type PreviewQueueItem,
  trackAudioUrl,
  useTrackPreviewAudio,
} from "../lib/useTrackPreviewAudio";
import {
  allDiscsLabel,
  type DiscFace,
  discName,
  discOfTotal,
  formatDiscCount,
  MAX_STAGE_DISCS,
  partitionOtherMediaTracks,
  partitionTracksByDisc,
  PKG_PHYSICS,
  resolveTrackDiscAndSide,
  resolveVinylPressing,
  type VinylPackaging,
} from "../lib/vinylPressing";
import type {
  CoverPaletteInfo,
  FieldInfo,
  FolderInfo,
  MediaArt,
  MediaArtStatusResponse,
  PressingDiscOverride,
  PressingOverrideRecord,
  ReleaseDetail,
  ReleaseSummary,
  ReleaseTransitionOrigin,
  SeriesMediaType,
  TrackItem,
  VinylPackagingType,
} from "../types";

const DrawerPriceChart = lazy(() =>
  import("../components/DrawerPriceChart").then((m) => ({ default: m.DrawerPriceChart })),
);

const PressingStudioDrawer = lazy(() =>
  import("../components/PressingStudioDrawer").then((m) => ({ default: m.PressingStudioDrawer })),
);
function getEffectiveElementScale(el: HTMLElement, rect: DOMRect): number {
  return el.offsetWidth > 0 && rect.width > 0 ? rect.width / el.offsetWidth : 1;
}

function setCardCoverHidden(
  cardEl: HTMLElement | null,
  hidden: boolean,
  fadeBadgesOnRestore = false,
): void {
  if (!cardEl) return;
  const coverWrapper = cardEl.querySelector<HTMLElement>("[data-transition-cover]");
  const mediaEls = cardEl.querySelectorAll<HTMLElement>("[data-transition-cover-media]");
  const badgeEls = cardEl.querySelectorAll<HTMLElement>("[data-card-badge]");
  if (coverWrapper) {
    coverWrapper.style.visibility = hidden ? "hidden" : "";
  }
  mediaEls.forEach((el) => {
    el.style.visibility = hidden ? "hidden" : "";
  });
  badgeEls.forEach((el) => {
    if (hidden) {
      el.classList.remove("card-badge-reveal");
      el.style.visibility = "hidden";
    } else {
      el.style.visibility = "";
      if (fadeBadgesOnRestore) {
        el.classList.add("card-badge-reveal");
        window.setTimeout(() => el.classList.remove("card-badge-reveal"), 140);
      }
    }
  });
}

function animateThicknessChildren(
  coverEl: HTMLElement | null,
  packaging: VinylPackaging,
  mode: "open" | "close",
  durMs: number,
): void {
  if (!coverEl) return;
  const isOpen = mode === "open";
  const easeEdge = "cubic-bezier(0.42, 0, 0.58, 1)";
  const apply = (el: HTMLElement | null, flatTf: string, fullTf: string) => {
    if (!el || typeof el.animate !== "function") return;
    if (isOpen) {
      cancelTrackedAnimations(el);
      el.style.opacity = "0";
      el.style.transform = flatTf;
      const anim = el.animate(
        [
          { transform: flatTf, opacity: 0, offset: 0 },
          { transform: flatTf, opacity: 0, offset: 0.22, easing: easeEdge },
          { transform: fullTf, opacity: 1, offset: 0.94 },
          { transform: fullTf, opacity: 1, offset: 1 },
        ],
        { duration: durMs, easing: "linear", fill: "forwards" },
      );
      anim.onfinish = () => {
        el.style.opacity = "";
        el.style.transform = "";
        cancelTrackedAnimations(el);
      };
    } else {
      handoffFromLivePose(
        el,
        (live) => [
          { transform: live.transform, opacity: live.opacity, offset: 0, easing: easeEdge },
          { transform: flatTf, opacity: 0, offset: 0.72 },
          { transform: flatTf, opacity: 0, offset: 1 },
        ],
        { duration: durMs, easing: "linear", fill: "forwards" },
        { fallbackTransform: fullTf, fallbackOpacity: 1 },
      );
    }
  };
  if (packaging === "2lp" || packaging === "3lp") {
    apply(coverEl.querySelector<HTMLElement>(".pkg-edge-right"), "scaleX(0)", "scaleX(1)");
  } else if (packaging === "boxset") {
    apply(coverEl.querySelector<HTMLElement>(".pkg-spine"), "scaleX(0)", "scaleX(1)");
    apply(coverEl.querySelector<HTMLElement>(".pkg-top-lid"), "scale(0, 0)", "scale(1, 1)");
  }
}

const formatMonthDay = (value: string) => String(value).slice(5);

function formatReceiptAmount(amount: number, currency: string | null | undefined): string {
  const code = (currency || "USD").toUpperCase();
  if (code === "USD") return formatUsd(amount);
  return `${amount.toFixed(2)} ${code}`;
}

const MAX_RECEIPT_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_RECEIPT_PDF_BYTES = 15 * 1024 * 1024;

interface AttachedReceiptPrompt {
  receiptId: number;
  retailer: string | null;
  priceUsd: number | null;
  purchaseDate: string | null;
  currency: string;
  originalAmount: number | null;
  orderNumber: string | null;
}

interface ReleaseDetailPageProps {
  releaseId: number;
  initialSummary?: ReleaseSummary | null;
  syncRunning?: boolean;
  transitionOrigin?: ReleaseTransitionOrigin | null;
  backLabel: string;
  navReleaseIds?: number[];
  folders: FolderInfo[];
  fields: FieldInfo[];
  retailers: string[];
  seriesOptions?: string[];
  fxRates: Record<string, number>;
  discogsConfigured: boolean;
  onBack: () => void;
  onDiscFocusChange?: (focused: boolean) => void;
  headerCollapsed?: boolean;
  isClosing?: boolean;
  baseScrollRef?: RefObject<HTMLDivElement>;
  onOpenAnimationEnd?: () => void;
  onCloseAnimationEnd?: () => void;
  onSelectRelease: (releaseId: number) => void;
  onChanged: () => void;
  onFilterSeries?: (seriesName: string) => void;
  onFilterArtist?: (artistName: string) => void;
  artistWebsites?: Record<string, string>;
  globalPreview?: GlobalTrackPreviewController;
  focusPlayingDiscSeq?: number;
  onPlayingDiscFocusedChange?: (focused: boolean) => void;
  sandboxDetail?: ReleaseDetail | null;
  onUpdateSandboxItem?: (releaseId: number, patch: Partial<ReleaseDetail>) => void;
  onRemoveSandboxItem?: (releaseId: number) => void;
  initialStudioTab?: PressingStudioTab | "audio" | null;
  onStudioTabConsumed?: () => void;
  studioCloseSeq?: number;
  queueReleaseIds?: number[];
  onSelectQueueRelease?: (releaseId: number, tab: PressingStudioTab) => void;
  onOpenMediaAiQueue?: (section?: StudioQueueSection) => void;
  onPressingDraftChange?: (dirty: boolean) => void;
}

const DEFAULT_MEDIA_OPTS = [
  "Mint (M)",
  "Near Mint (NM or M-)",
  "Very Good Plus (VG+)",
  "Very Good (VG)",
  "Good Plus (G+)",
  "Good (G)",
  "Fair (F)",
  "Poor (P)",
];

const DEFAULT_SLEEVE_OPTS = ["Generic", "No Cover", ...DEFAULT_MEDIA_OPTS];

export function ReleaseDetailPage({
  releaseId,
  initialSummary = null,
  syncRunning = false,
  transitionOrigin = null,
  backLabel,
  navReleaseIds = [],
  folders,
  fields,
  retailers,
  seriesOptions = [],
  fxRates,
  discogsConfigured,
  onBack,
  onDiscFocusChange,
  headerCollapsed,
  isClosing = false,
  baseScrollRef,
  onOpenAnimationEnd,
  onCloseAnimationEnd,
  onSelectRelease,
  onChanged,
  onFilterSeries,
  onFilterArtist,
  artistWebsites,
  globalPreview,
  focusPlayingDiscSeq,
  onPlayingDiscFocusedChange,
  sandboxDetail = null,
  onUpdateSandboxItem,
  onRemoveSandboxItem,
  initialStudioTab = null,
  onStudioTabConsumed,
  studioCloseSeq = 0,
  queueReleaseIds,
  onSelectQueueRelease,
  onOpenMediaAiQueue,
  onPressingDraftChange,
}: ReleaseDetailPageProps) {
  const isSandbox = Boolean(sandboxDetail && sandboxDetail.release_id === releaseId);
  const [detail, setDetail] = useState<ReleaseDetail | null>(null);
  const [palette, setPalette] = useState<CoverPaletteInfo | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "manage">("overview");
  const [discSelection, setDiscSelection] = useState<{ releaseId: number; idx: number }>({
    releaseId,
    idx: -1,
  });
  const [draftPressingOverride, setDraftPressingOverride] =
    useState<PressingOverrideRecord | null>(null);
  const [previewDiscIdx, setPreviewDiscIdx] = useState(0);
  const [showAllTracks, setShowAllTracks] = useState(true);
  const [discFace, setDiscFace] = useState<DiscFace>("front");
  const [playingTrackLoc, setPlayingTrackLoc] = useState<{
    discIdx: number;
    face: DiscFace;
    sideLabel: string;
    position: string;
    title: string;
  } | null>(null);
  const [videosOpen, setVideosOpen] = useState(false);
  const [subTabTrack, setSubTabTrack] = useState<{
    tab: "overview" | "manage";
    dir: "left" | "right" | "none";
  }>({ tab: "overview", dir: "none" });
  if (subTabTrack.tab !== activeTab) {
    setSubTabTrack({
      tab: activeTab,
      dir: activeTab === "manage" ? "right" : "left",
    });
  }
  const subTabAnimClass =
    subTabTrack.dir === "right"
      ? "subtab-enter-right"
      : subTabTrack.dir === "left"
        ? "subtab-enter-left"
        : "";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [enterMode, setEnterMode] = useState<
    "none" | "morph" | "soft" | "slide-next" | "slide-prev"
  >(() => {
    if (prefersReducedMotion()) return "none";
    return transitionOrigin && transitionOrigin.releaseId === releaseId ? "morph" : "soft";
  });
  const [coverFlightActive, setCoverFlightActive] = useState<boolean>(
    () =>
      !prefersReducedMotion() &&
      Boolean(transitionOrigin && transitionOrigin.releaseId === releaseId),
  );
  const [gradientVisible, setGradientVisible] = useState(false);
  const [closeKind, setCloseKind] = useState<"none" | "morph" | "fade">("none");
  const [siblingExitDir, setSiblingExitDir] = useState<"prev" | "next" | null>(null);

  const pageRootRef = useRef<HTMLDivElement>(null);
  const ambientRef = useRef<HTMLDivElement>(null);
  const heroCoverRef = useRef<HTMLDivElement>(null);
  const stageColumnRef = useRef<HTMLDivElement>(null);
  const rightGatefoldRef = useRef<HTMLDivElement>(null);
  const studioFlipSnapRef = useRef<{ stage: DOMRect | null; right: DOMRect | null } | null>(null);
  const mobileSheetRef = useRef<HTMLDivElement>(null);
  const mobileStackSnapRef = useRef<{
    coverTop: number;
    sheetTop: number | null;
    wasSheetOpen: boolean;
  } | null>(null);
  const stackFlipCleanupRef = useRef<{
    timer: number | null;
    overlayScrollEl: HTMLElement | null;
    viewportEl: HTMLElement | null;
  } | null>(null);
  const clearStackFlipAttr = useCallback(() => {
    const active = stackFlipCleanupRef.current;
    if (!active) return;
    stackFlipCleanupRef.current = null;
    if (active.timer !== null) {
      window.clearTimeout(active.timer);
    }
    active.overlayScrollEl?.removeAttribute("data-stack-flipping");
    active.viewportEl?.removeAttribute("data-stack-flipping");
  }, []);
  useEffect(() => () => clearStackFlipAttr(), [clearStackFlipAttr]);
  const vinylStageRef = useRef<VinylStageHandle>(null);
  const navDirectionRef = useRef<"prev" | "next" | null>(null);
  const siblingNavSeqRef = useRef(0);
  const recentRandomIdsRef = useRef<number[]>([]);
  const preservePaletteOnSwitchRef = useRef(false);
  const onOpenAnimationEndRef = useRef(onOpenAnimationEnd);
  onOpenAnimationEndRef.current = onOpenAnimationEnd;
  const onCloseAnimationEndRef = useRef(onCloseAnimationEnd);
  onCloseAnimationEndRef.current = onCloseAnimationEnd;
  const globalPreviewRef = useRef(globalPreview);
  globalPreviewRef.current = globalPreview;
  const [autoFocusReleaseId, setAutoFocusReleaseId] = useState<number | null>(() =>
    globalPreview &&
    globalPreview.preview.playingKey !== null &&
    globalPreview.meta?.releaseId === releaseId
      ? releaseId
      : null,
  );
  const autoFocusDoneForReleaseRef = useRef<number | null>(null);

  const activeDetail = detail && detail.release_id === releaseId ? detail : null;
  const localQueueRef = useRef<PreviewQueueItem[]>([]);
  const localPlayingTrackLocRef = useRef<{
    discIdx: number;
    face: DiscFace;
    sideLabel: string;
    position: string;
    title: string;
  } | null>(null);
  const [localLastAutoAdvance, setLocalLastAutoAdvance] = useState<AutoAdvanceEvent | null>(null);
  const localAutoAdvanceSeqRef = useRef(0);
  const lastHandledAutoSeqRef = useRef(0);

  const handleLocalTrackEnded = useCallback((endedKey: string) => {
    const queue = localQueueRef.current;
    const idx = queue.findIndex((item) => item.key === endedKey);
    if (idx >= 0 && idx + 1 < queue.length) {
      const nextItem = queue[idx + 1];
      return {
        key: nextItem.key,
        url: nextItem.url,
        title: nextItem.title,
        duration: nextItem.duration,
      };
    }
    return null;
  }, []);

  const handleLocalAutoAdvanceStart = useCallback((nextKey: string) => {
    const nextItem = localQueueRef.current.find((item) => item.key === nextKey);
    if (!nextItem) return;
    const prevDiscIdx = localPlayingTrackLocRef.current?.discIdx ?? null;
    const nextLoc = {
      discIdx: nextItem.meta.discIdx,
      face: nextItem.meta.face,
      sideLabel: nextItem.meta.sideLabel,
      position: nextItem.meta.position,
      title: nextItem.meta.title,
    };
    localPlayingTrackLocRef.current = nextLoc;
    setPlayingTrackLoc(nextLoc);
    localAutoAdvanceSeqRef.current += 1;
    setLocalLastAutoAdvance({
      seq: localAutoAdvanceSeqRef.current,
      prevDiscIdx,
      next: nextItem.meta,
    });
  }, []);

  const localPreviewAudio = useTrackPreviewAudio(
    globalPreview ? "__disabled__" : releaseId,
    globalPreview ? false : isClosing,
    globalPreview
      ? undefined
      : {
          onTrackEnded: handleLocalTrackEnded,
          onAutoAdvanceStart: handleLocalAutoAdvanceStart,
        },
  );
  const previewAudio = globalPreview ? globalPreview.preview : localPreviewAudio;
  const hasAnyPreview = useMemo(
    () => Boolean(activeDetail?.tracklist.some((t) => Boolean(trackAudioUrl(t)))),
    [activeDetail?.tracklist],
  );
  const audioLabel = activeDetail?.tracklist.some((t) => Boolean(t.plex_stream_url))
    ? "Plays from Plex"
    : "Audio Preview";
  const heroItem: ReleaseSummary | null =
    activeDetail ??
    (initialSummary && initialSummary.release_id === releaseId ? initialSummary : null);
  const heroWebsite = heroItem
    ? pickArtistWebsite(extractCleanArtists(heroItem.artists), artistWebsites)
    : null;

  const activeDraftPressing =
    draftPressingOverride && draftPressingOverride.release_id === releaseId
      ? draftPressingOverride
      : null;

  const hasPressingDraft = Boolean(activeDraftPressing);

  useEffect(() => {
    onPressingDraftChange?.(hasPressingDraft);
  }, [hasPressingDraft, onPressingDraftChange]);

  useEffect(() => {
    return () => {
      onPressingDraftChange?.(false);
    };
  }, [onPressingDraftChange]);

  const pressing = useMemo(
    () =>
      resolveVinylPressing(
        heroItem?.formats ?? [],
        activeDraftPressing ?? heroItem?.pressing_override ?? null,
        activeDetail?.media_art_hidden ? null : activeDetail?.media_art,
      ),
    [
      heroItem?.formats,
      activeDraftPressing,
      heroItem?.pressing_override,
      activeDetail?.media_art_hidden,
      activeDetail?.media_art,
    ],
  );
  const phys = PKG_PHYSICS[pressing.packaging];
  const physRef = useRef(phys);
  physRef.current = phys;
  const packagingRef = useRef(pressing.packaging);
  packagingRef.current = pressing.packaging;
  // Cassettes and digital files have no disc to pull out, so they never enter disc focus.
  const activeDiscIdx =
    pressing.hasDisc && discSelection.releaseId === releaseId ? discSelection.idx : -1;
  const stagePressing = useMemo(
    () => (pressing.hasDisc ? pressing : { ...pressing, discs: [] }),
    [pressing],
  );

  const discSides = useMemo(
    () =>
      partitionTracksByDisc(activeDetail?.tracklist ?? [], pressing.discs.length, {
        isVinyl: pressing.isVinyl,
        unit: pressing.unit,
        discs: pressing.discs,
      }),
    [activeDetail?.tracklist, pressing.discs, pressing.isVinyl, pressing.unit],
  );
  const allSides = useMemo(
    () =>
      discSides.length > 0
        ? pressing.isVinyl
          ? [
              ...discSides.flat(),
              ...partitionOtherMediaTracks(activeDetail?.tracklist ?? [], discSides),
            ]
          : discSides.flat()
        : [],
    [discSides, activeDetail?.tracklist, pressing.isVinyl],
  );

  useEffect(() => {
    if (!globalPreview && localPreviewAudio.playingKey === null) {
      setPlayingTrackLoc(null);
      localPlayingTrackLocRef.current = null;
      localQueueRef.current = [];
      setLocalLastAutoAdvance(null);
    }
  }, [globalPreview, localPreviewAudio.playingKey]);

  // Purchase form
  const [paidUsd, setPaidUsd] = useState("");
  const [retailer, setRetailer] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [purchaseNotes, setPurchaseNotes] = useState("");
  const [purchaseCurrency, setPurchaseCurrency] = useState("USD");
  const [origAmount, setOrigAmount] = useState<number | null>(null);
  const [noReceipt, setNoReceipt] = useState(false);
  const [savingPurchase, setSavingPurchase] = useState(false);

  // Discogs form
  const [rating, setRating] = useState(0);
  const [folderId, setFolderId] = useState(1);
  const [mediaCond, setMediaCond] = useState("");
  const [sleeveCond, setSleeveCond] = useState("");
  const [notesText, setNotesText] = useState("");
  const [savingDiscogs, setSavingDiscogs] = useState(false);

  // Delete / receipts / cover modal
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteAlsoPurchase, setDeleteAlsoPurchase] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmClearPurchase, setConfirmClearPurchase] = useState(false);
  const [confirmClearEdition, setConfirmClearEdition] = useState(false);
  const [confirmRemoveReceipt, setConfirmRemoveReceipt] = useState<{
    receipt_id: number;
    filename: string;
  } | null>(null);
  const [removingReceiptId, setRemovingReceiptId] = useState<number | null>(null);
  const [editingReceiptId, setEditingReceiptId] = useState<number | null>(null);
  const [savingReceiptId, setSavingReceiptId] = useState<number | null>(null);
  const [rcDate, setRcDate] = useState("");
  const [rcCurrency, setRcCurrency] = useState("");
  const [rcItemPrice, setRcItemPrice] = useState("");
  const [rcShipping, setRcShipping] = useState("");
  const [rcTax, setRcTax] = useState("");
  const [rcOrderTotal, setRcOrderTotal] = useState("");
  const [rcOrderNumber, setRcOrderNumber] = useState("");
  const [rcRetailer, setRcRetailer] = useState("");
  const receiptInputRef = useRef<HTMLInputElement>(null);
  const [attachingReceipt, setAttachingReceipt] = useState(false);
  const [autoReadReceiptAi, setAutoReadReceiptAi] = useState(true);
  const [isReceiptDragging, setIsReceiptDragging] = useState(false);
  const [attachedReceiptPrompt, setAttachedReceiptPrompt] =
    useState<AttachedReceiptPrompt | null>(null);
  const [applyingReceiptPrompt, setApplyingReceiptPrompt] = useState(false);
  const [studioOpen, setStudioOpen] = useState<boolean>(() => Boolean(initialStudioTab));
  const [studioEverOpened, setStudioEverOpened] = useState<boolean>(() =>
    Boolean(initialStudioTab),
  );
  const studioOpenRef = useRef(studioOpen);
  studioOpenRef.current = studioOpen;
  const [studioTab, setStudioTab] = useState<PressingStudioTab>(() =>
    initialStudioTab === "audio" ? "previews" : (initialStudioTab ?? "discs"),
  );
  const prevReleaseIdForStudioRef = useRef(releaseId);

  const captureStudioFlipSnapshot = useCallback(() => {
    if (
      typeof window === "undefined" ||
      window.innerWidth < 1024 ||
      prefersReducedMotion()
    ) {
      studioFlipSnapRef.current = null;
      return;
    }
    studioFlipSnapRef.current = {
      stage: stageColumnRef.current ? stageColumnRef.current.getBoundingClientRect() : null,
      right: rightGatefoldRef.current ? rightGatefoldRef.current.getBoundingClientRect() : null,
    };
  }, []);

  const setStudioOpenWithFlip = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) setStudioEverOpened(true);
      if (studioOpenRef.current === nextOpen) return;
      captureStudioFlipSnapshot();
      setStudioOpen(nextOpen);
    },
    [captureStudioFlipSnapshot],
  );

  // Franchise / series inline editor
  const [editingSeries, setEditingSeries] = useState(false);
  const [seriesDraftName, setSeriesDraftName] = useState("");
  const [seriesDraftMedia, setSeriesDraftMedia] = useState<SeriesMediaType>("other");
  const [savingSeries, setSavingSeries] = useState(false);
  const [savingMediaArt, setSavingMediaArt] = useState(false);
  const [mediaArtStatus, setMediaArtStatus] = useState<MediaArtStatusResponse | null>(null);
  const [slotsRefreshSeq, setSlotsRefreshSeq] = useState(0);

  useEffect(() => {
    if (initialStudioTab) {
      setStudioTab(initialStudioTab === "audio" ? "previews" : initialStudioTab);
      setStudioOpenWithFlip(true);
      onStudioTabConsumed?.();
    }
  }, [initialStudioTab, onStudioTabConsumed, setStudioOpenWithFlip]);

  const prevStudioCloseSeqRef = useRef(studioCloseSeq);

  useEffect(() => {
    if (prevStudioCloseSeqRef.current !== studioCloseSeq) {
      prevStudioCloseSeqRef.current = studioCloseSeq;
      setStudioOpenWithFlip(false);
    }
  }, [studioCloseSeq, setStudioOpenWithFlip]);

  useEffect(() => {
    if (prevReleaseIdForStudioRef.current !== releaseId) {
      prevReleaseIdForStudioRef.current = releaseId;
      if (!initialStudioTab) {
        setStudioOpenWithFlip(false);
      }
    }
  }, [releaseId, initialStudioTab, setStudioOpenWithFlip]);

  // Numbered edition local editor
  const [editionNumberDraft, setEditionNumberDraft] = useState("");
  const [editionTotalDraft, setEditionTotalDraft] = useState("");
  const [editionNoteDraft, setEditionNoteDraft] = useState("");
  const [editionValidationError, setEditionValidationError] = useState<string | null>(null);
  const [savingEdition, setSavingEdition] = useState(false);
  const pendingEditionScrollRef = useRef(false);

  const navIndex = useMemo(() => navReleaseIds.indexOf(releaseId), [navReleaseIds, releaseId]);
  const showNav = navReleaseIds.length > 1 && navIndex !== -1;
  const prevReleaseId = showNav && navIndex > 0 ? navReleaseIds[navIndex - 1] : null;
  const nextReleaseId =
    showNav && navIndex < navReleaseIds.length - 1 ? navReleaseIds[navIndex + 1] : null;

  const chartData = useMemo(
    () =>
      (activeDetail?.price_history ?? [])
        .filter((pt): pt is typeof pt & { lowest_price: number } => pt.lowest_price !== null)
        .map((pt) => ({
          date: pt.snapshot_date,
          price: pt.lowest_price,
        })),
    [activeDetail?.price_history],
  );

  // Open FLIP with gravity/mass physics + thickness extrusion
  useLayoutEffect(() => {
    setDiscSelection({ releaseId, idx: -1 });
    setPreviewDiscIdx(0);
    setDraftPressingOverride(null);
    setShowAllTracks(true);
    setDiscFace("front");
    setPlayingTrackLoc(null);
    localPlayingTrackLocRef.current = null;
    localQueueRef.current = [];
    setLocalLastAutoAdvance(null);
    lastHandledAutoSeqRef.current = 0;
    setVideosOpen(false);
    autoFocusDoneForReleaseRef.current = null;
    const gp = globalPreviewRef.current;
    setAutoFocusReleaseId(
      gp && gp.preview.playingKey !== null && gp.meta?.releaseId === releaseId ? releaseId : null,
    );

    const scrollEl = pageRootRef.current?.closest<HTMLElement>(".app-scroll") ?? null;
    if (scrollEl) {
      scrollEl.scrollTop = 0;
    }

    const navDir = navDirectionRef.current;
    navDirectionRef.current = null;

    const coverEl = heroCoverRef.current;
    const currentPhys = physRef.current;
    const currentPkg = packagingRef.current;

    let coverAnim: Animation | null = null;
    const clearFlightStyles = () => {
      if (coverAnim) {
        coverAnim.cancel();
        coverAnim = null;
      }
      if (coverEl) {
        coverEl.style.transform = "";
        coverEl.style.transition = "";
        coverEl.style.transformOrigin = "";
        coverEl.style.opacity = "";
        coverEl.style.willChange = "";
        coverEl.style.zIndex = "";
      }
    };

    if (prefersReducedMotion()) {
      clearFlightStyles();
      setCoverFlightActive(false);
      setEnterMode("none");
      setGradientVisible(true);
      onOpenAnimationEndRef.current?.();
      return;
    }

    const origin =
      transitionOrigin && transitionOrigin.releaseId === releaseId ? transitionOrigin : null;

    if (origin && coverEl) {
      const destCover = coverEl.getBoundingClientRect();
      if (
        destCover.width > 0 &&
        destCover.height > 0 &&
        origin.coverRect.width > 0 &&
        origin.coverRect.height > 0
      ) {
        const sourceCard = findReleaseCardInSafeViewport(baseScrollRef?.current, releaseId, false);
        const effectiveScale = getEffectiveElementScale(coverEl, destCover);
        const dx = (origin.coverRect.left - destCover.left) / effectiveScale;
        const dy = (origin.coverRect.top - destCover.top) / effectiveScale;
        const coverScale = origin.coverRect.width / destCover.width;
        const fromTf = `translate3d(${dx}px, ${dy}px, 0) scale(${coverScale})`;
        const toTf = "translate3d(0, 0, 0) scale(1)";

        setCardCoverHidden(sourceCard, true);
        setCoverFlightActive(true);
        setEnterMode("morph");
        setGradientVisible(false);

        animateThicknessChildren(coverEl, currentPkg, "open", currentPhys.openMs);

        let raf1 = 0;
        let raf2 = 0;
        let landTimer = 0;
        if (typeof coverEl.animate === "function") {
          // Direct compositor-only WAAPI: zero forced reflow, zero 2-frame delay, zero box-shadow repaint.
          coverEl.style.transformOrigin = "top left";
          coverEl.style.willChange = "transform";
          coverEl.style.zIndex = "30";
          coverAnim = coverEl.animate(
            [{ transform: fromTf }, { transform: toTf }],
            { duration: currentPhys.openMs, easing: currentPhys.openEase, fill: "both" },
          );
          landTimer = window.setTimeout(() => {
            setCoverFlightActive(false);
          }, currentPhys.openMs);
        } else {
          coverEl.style.transition = "none";
          coverEl.style.transformOrigin = "top left";
          coverEl.style.transform = fromTf;
          coverEl.style.willChange = "transform";
          coverEl.style.zIndex = "30";
          raf1 = window.requestAnimationFrame(() => {
            raf2 = window.requestAnimationFrame(() => {
              coverEl.style.transition = `transform ${currentPhys.openMs}ms ${currentPhys.openEase}`;
              coverEl.style.transform = toTf;
              landTimer = window.setTimeout(() => {
                setCoverFlightActive(false);
              }, currentPhys.openMs);
            });
          });
        }

        const fallbackTimer = window.setTimeout(() => {
          clearFlightStyles();
          setCoverFlightActive(false);
          setCardCoverHidden(sourceCard, false);
          onOpenAnimationEndRef.current?.();
        }, currentPhys.openMs + 30);
        return () => {
          if (raf1) window.cancelAnimationFrame(raf1);
          if (raf2) window.cancelAnimationFrame(raf2);
          if (landTimer) window.clearTimeout(landTimer);
          window.clearTimeout(fallbackTimer);
          clearFlightStyles();
          setCardCoverHidden(sourceCard, false);
        };
      }
    }

    if (navDir === "next" || navDir === "prev") {
      coverEl?.getAnimations?.().forEach((a) => a.cancel());
      clearFlightStyles();
      const preservePalette = preservePaletteOnSwitchRef.current;

      let landTimer = 0;
      let raf1 = 0;
      let raf2 = 0;
      const dirSign = navDir === "next" ? 1 : -1;
      setCoverFlightActive(true);
      setEnterMode(navDir === "next" ? "slide-next" : "slide-prev");
      if (!preservePalette) {
        setGradientVisible(false);
      }

      if (coverEl) {
        const rect = coverEl.getBoundingClientRect();
        const effectiveScale = getEffectiveElementScale(coverEl, rect);
        const slidePx =
          Math.min(340, Math.round((window.innerWidth || 1024) * 0.44)) / effectiveScale;
        const liftPx = -10 / effectiveScale;
        const fromTf = `translate3d(${dirSign * slidePx}px, ${liftPx}px, 0) scale(0.94)`;
        const toTf = "translate3d(0, 0, 0) scale(1)";

        if (typeof coverEl.animate === "function") {
          coverEl.style.transformOrigin = "center center";
          coverEl.style.willChange = "transform, opacity";
          coverEl.style.zIndex = "30";
          coverAnim = coverEl.animate(
            [
              { transform: fromTf, opacity: 0 },
              { transform: toTf, opacity: 1 },
            ],
            { duration: 340, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
          );
          landTimer = window.setTimeout(() => {
            setCoverFlightActive(false);
          }, 310);
        } else {
          coverEl.style.transition = "none";
          coverEl.style.transformOrigin = "center center";
          coverEl.style.transform = fromTf;
          coverEl.style.opacity = "0";
          coverEl.style.willChange = "transform, opacity";
          coverEl.style.zIndex = "30";
          raf1 = window.requestAnimationFrame(() => {
            raf2 = window.requestAnimationFrame(() => {
              coverEl.style.transition =
                "transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease-out";
              coverEl.style.transform = toTf;
              coverEl.style.opacity = "1";
              landTimer = window.setTimeout(() => {
                setCoverFlightActive(false);
              }, 310);
            });
          });
        }
      } else {
        landTimer = window.setTimeout(() => {
          setCoverFlightActive(false);
        }, 310);
      }

      const cleanupTimer = window.setTimeout(() => {
        clearFlightStyles();
        setCoverFlightActive(false);
        onOpenAnimationEndRef.current?.();
      }, 360);
      return () => {
        if (raf1) window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
        if (landTimer) window.clearTimeout(landTimer);
        window.clearTimeout(cleanupTimer);
        clearFlightStyles();
      };
    }

    clearFlightStyles();
    setCoverFlightActive(false);
    setEnterMode("soft");
    setGradientVisible(false);
    const softTimer = window.setTimeout(() => {
      onOpenAnimationEndRef.current?.();
    }, 300);
    return () => {
      window.clearTimeout(softTimer);
    };
  }, [releaseId]);

  // Reverse close FLIP: retract all discs first, flatten thickness, dissolve ambient world symmetrically
  useLayoutEffect(() => {
    if (!isClosing) {
      setCloseKind("none");
      return undefined;
    }

    if (prefersReducedMotion()) {
      onCloseAnimationEndRef.current?.();
      return undefined;
    }

    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    let doneTimer = 0;
    let closeCoverAnim: Animation | null = null;
    let closeBaseAnim: Animation | null = null;
    const currentPhys = physRef.current;
    const currentPkg = packagingRef.current;
    const baseMain = baseScrollRef?.current?.querySelector<HTMLElement>("main") ?? null;
    const clearBaseMain = () => {
      if (closeCoverAnim) {
        closeCoverAnim.cancel();
        closeCoverAnim = null;
      }
      if (closeBaseAnim) {
        closeBaseAnim.cancel();
        closeBaseAnim = null;
      }
      if (!baseMain) return;
      baseMain.style.transition = "";
      baseMain.style.transform = "";
      baseMain.style.willChange = "";
    };

    const runReverseFlip = () => {
      if (cancelled) return;
      const coverEl = heroCoverRef.current;
      const destCard = findReleaseCardInSafeViewport(baseScrollRef?.current, releaseId, true);
      const destCoverEl = destCard?.querySelector<HTMLElement>("[data-transition-cover]") ?? null;
      const destCoverRect = destCoverEl?.getBoundingClientRect() ?? null;
      const fromCoverRect = coverEl?.getBoundingClientRect() ?? null;
      const overlayScrollEl = pageRootRef.current?.closest<HTMLElement>(".app-scroll") ?? null;
      const overlayRect = overlayScrollEl?.getBoundingClientRect() ?? null;

      const coverVisible = Boolean(
        fromCoverRect &&
          fromCoverRect.width > 0 &&
          fromCoverRect.height > 0 &&
          (!overlayRect ||
            overlayRect.height <= 0 ||
            (fromCoverRect.bottom > overlayRect.top && fromCoverRect.top < overlayRect.bottom)),
      );

      if (
        destCard &&
        coverEl &&
        fromCoverRect &&
        destCoverRect &&
        destCoverRect.width > 0 &&
        destCoverRect.height > 0 &&
        coverVisible
      ) {
        const effectiveScale = getEffectiveElementScale(coverEl, fromCoverRect);
        const dx = (destCoverRect.left - fromCoverRect.left) / effectiveScale;
        const dy = (destCoverRect.top - fromCoverRect.top) / effectiveScale;
        const scale = destCoverRect.width / fromCoverRect.width;
        const toTf = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;

        setCloseKind("morph");
        setCardCoverHidden(destCard, true);
        animateThicknessChildren(coverEl, currentPkg, "close", currentPhys.closeMs);

        if (typeof coverEl.animate === "function") {
          coverEl.style.transformOrigin = "top left";
          coverEl.style.willChange = "transform";
          coverEl.style.zIndex = "30";
          closeCoverAnim = coverEl.animate(
            [{ transform: "translate3d(0, 0, 0) scale(1)" }, { transform: toTf }],
            { duration: currentPhys.closeMs, easing: currentPhys.closeEase, fill: "forwards" },
          );
          if (baseMain && typeof baseMain.animate === "function") {
            baseMain.style.willChange = "transform";
            closeBaseAnim = baseMain.animate(
              [{ transform: "scale(0.978)" }, { transform: "scale(1)" }],
              { duration: currentPhys.closeMs, easing: currentPhys.closeEase, fill: "forwards" },
            );
          }
        } else {
          if (baseMain) {
            baseMain.style.transition = "none";
            baseMain.style.transform = "scale(0.978)";
            baseMain.style.willChange = "transform";
          }
          coverEl.style.transition = "none";
          coverEl.style.transformOrigin = "top left";
          coverEl.style.transform = "translate3d(0, 0, 0) scale(1)";
          coverEl.style.willChange = "transform";
          coverEl.style.zIndex = "30";

          raf1 = window.requestAnimationFrame(() => {
            raf2 = window.requestAnimationFrame(() => {
              coverEl.style.transition = `transform ${currentPhys.closeMs}ms ${currentPhys.closeEase}`;
              coverEl.style.transform = toTf;
              if (baseMain) {
                baseMain.style.transition = `transform ${currentPhys.closeMs}ms ${currentPhys.closeEase}`;
                baseMain.style.transform = "scale(1)";
              }
            });
          });
        }

        doneTimer = window.setTimeout(() => {
          clearBaseMain();
          setCardCoverHidden(destCard, false, true);
          onCloseAnimationEndRef.current?.();
        }, currentPhys.closeMs + 30);
        return;
      }

      setCloseKind("fade");
      doneTimer = window.setTimeout(() => {
        onCloseAnimationEndRef.current?.();
      }, 210);
    };

    const retractHandle = vinylStageRef.current;
    if (retractHandle && typeof document !== "undefined" && typeof Element.prototype.animate === "function") {
      // Wait for real WAAPI retraction in real browsers; jsdom runs synchronously without Element.animate
      void retractHandle.retractDiscs().then(runReverseFlip);
    } else {
      void retractHandle?.retractDiscs();
      runReverseFlip();
    }

    return () => {
      cancelled = true;
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (doneTimer) window.clearTimeout(doneTimer);
      clearBaseMain();
    };
  }, [isClosing, releaseId, baseScrollRef]);

  useEffect(() => {
    if (prefersReducedMotion()) {
      setGradientVisible(true);
      return undefined;
    }
    const delayMs = palette !== null ? 60 : 80;
    const timer = window.setTimeout(() => {
      setGradientVisible(true);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [releaseId, palette, loading, enterMode]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEditingSeries(false);
    setEditingReceiptId(null);
    setAttachedReceiptPrompt(null);
    setConfirmDelete(false);
    setEditionValidationError(null);
    pendingEditionScrollRef.current = false;
    const preservePalette = preservePaletteOnSwitchRef.current;
    preservePaletteOnSwitchRef.current = false;
    if (!preservePalette) {
      setPalette(null);
    }

    if (isSandbox && sandboxDetail) {
      setDetail(sandboxDetail);
      setPalette(sandboxDetail.cover_palette ?? null);
      setActiveTab("overview");
      setPaidUsd(sandboxDetail.purchase ? String(sandboxDetail.purchase.price_usd) : "");
      setRetailer(sandboxDetail.purchase?.retailer ?? "");
      setPurchaseDate(sandboxDetail.purchase?.purchase_date ?? "");
      setPurchaseNotes(sandboxDetail.purchase?.notes ?? "");
      setPurchaseCurrency(sandboxDetail.purchase?.currency ?? "USD");
      setOrigAmount(sandboxDetail.purchase?.original_amount ?? null);
      setNoReceipt(Boolean(sandboxDetail.purchase?.no_receipt));
      setRating(sandboxDetail.rating || 0);
      setFolderId(sandboxDetail.folder_id || 1);
      setMediaCond(sandboxDetail.media_condition ?? "");
      setSleeveCond(sandboxDetail.sleeve_condition ?? "");
      setNotesText(sandboxDetail.notes_text ?? "");
      setSeriesDraftName(sandboxDetail.series?.name ?? "");
      setSeriesDraftMedia(sandboxDetail.series?.media_type ?? "other");
      setEditionNumberDraft(sandboxDetail.edition?.edition_number ?? "");
      setEditionTotalDraft(
        sandboxDetail.edition?.edition_total != null
          ? String(sandboxDetail.edition.edition_total)
          : "",
      );
      setEditionNoteDraft(sandboxDetail.edition?.edition_note ?? "");
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    const applyLoadedDetail = (data: ReleaseDetail) => {
      setDetail(data);
      if (data.cover_palette) {
        setPalette(data.cover_palette);
      } else if (!data.cover_image && !data.thumb) {
        setPalette(null);
      }
      setPaidUsd(data.purchase ? String(data.purchase.price_usd) : "");
      setRetailer(data.purchase?.retailer ?? "");
      setPurchaseDate(data.purchase?.purchase_date ?? "");
      setPurchaseNotes(data.purchase?.notes ?? "");
      setPurchaseCurrency(data.purchase?.currency ?? "USD");
      setOrigAmount(data.purchase?.original_amount ?? null);
      setNoReceipt(Boolean(data.purchase?.no_receipt));

      setRating(data.rating || 0);
      setFolderId(data.folder_id || 1);
      setMediaCond(data.media_condition ?? "");
      setSleeveCond(data.sleeve_condition ?? "");
      setNotesText(data.notes_text ?? "");
      setSeriesDraftName(data.series?.name ?? "");
      setSeriesDraftMedia(data.series?.media_type ?? "other");
      setEditionNumberDraft(data.edition?.edition_number ?? "");
      setEditionTotalDraft(
        data.edition?.edition_total != null ? String(data.edition.edition_total) : "",
      );
      setEditionNoteDraft(data.edition?.edition_note ?? "");

      if (!data.cover_palette && (data.cover_image || data.thumb)) {
        api
          .getCoverPalette(releaseId)
          .then((res) => {
            if (!cancelled && res.palette) {
              setPalette(res.palette);
            }
          })
          .catch(() => {
            // Keep graceful warm fallback when palette extraction is unavailable
          });
      }
    };

    // Show what we already know at once, then refresh it without touching the form drafts.
    const cached = cachedReleaseDetail(releaseId);
    if (cached) {
      applyLoadedDetail(cached);
      setLoading(false);
    }

    loadReleaseDetail(releaseId)
      .then((data) => {
        if (cancelled) return;
        if (!cached) {
          applyLoadedDetail(data);
          return;
        }
        setDetail((cur) => (cur === cached ? data : cur));
        if (data.cover_palette) setPalette(data.cover_palette);
      })
      .catch((err) => {
        if (!cancelled && !cached) {
          setError(err instanceof Error ? err.message : "Failed to load release");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [releaseId, isSandbox, sandboxDetail]);

  useEffect(() => {
    if (!isSandbox && activeDetail) rememberReleaseDetail(activeDetail);
  }, [isSandbox, activeDetail]);

  const detailShown = Boolean(activeDetail);
  // The hero front cover loads first; the record's other images and its neighbours wait for it.
  const [settledCoverSrc, setSettledCoverSrc] = useState<string | null | undefined>(undefined);
  const heroCoverSrc = heroItem ? heroItem.cover_image || heroItem.thumb || null : null;
  const heroCoverSettled = settledCoverSrc !== undefined && settledCoverSrc === heroCoverSrc;
  useEffect(() => {
    if (!isSandbox && heroCoverSettled && activeDetail) warmReleaseImages(activeDetail);
  }, [isSandbox, heroCoverSettled, activeDetail]);

  useEffect(() => {
    if (isSandbox || !detailShown || !heroCoverSettled) return;
    const neighbourIds = [prevReleaseId, nextReleaseId].filter((id): id is number => id !== null);
    if (neighbourIds.length === 0) return;
    return prefetchReleaseDetailsWhenIdle(neighbourIds);
  }, [isSandbox, detailShown, heroCoverSettled, prevReleaseId, nextReleaseId]);

  const prevSyncRunningRef = useRef(syncRunning);
  const needsDetailRefresh = Boolean(activeDetail && !activeDetail.details_fetched_at);
  const hasDetailTracks = Boolean(activeDetail && activeDetail.tracklist.length > 0);
  const summaryHasNewTracks = Boolean(
    initialSummary &&
      initialSummary.release_id === releaseId &&
      initialSummary.track_titles.length > 0 &&
      activeDetail &&
      activeDetail.tracklist.length === 0,
  );

  useEffect(() => {
    const syncEnded = prevSyncRunningRef.current && !syncRunning;
    prevSyncRunningRef.current = syncRunning;
    if (isSandbox || !needsDetailRefresh) return undefined;

    let cancelled = false;
    let inFlight = false;
    let timer: number | null = null;

    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const refresh = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const fresh = await api.getRelease(releaseId);
        if (cancelled) return;
        if (fresh.details_fetched_at || fresh.tracklist.length > 0) {
          stopPolling();
          setDetail(fresh);
          setPalette((prev) => prev ?? fresh.cover_palette ?? null);
        }
      } catch {
        // retry on next poll tick while sync is active
      } finally {
        inFlight = false;
      }
    };

    if (syncEnded || summaryHasNewTracks) {
      void refresh();
    }

    if (syncRunning && !hasDetailTracks) {
      timer = window.setInterval(() => {
        void refresh();
      }, 1500);
    }

    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [releaseId, syncRunning, isSandbox, needsDetailRefresh, hasDetailTracks, summaryHasNewTracks]);

  useEffect(() => {
    if (isSandbox) return undefined;
    const fn = api.getMediaArtStatus;
    if (typeof fn !== "function") return undefined;
    let active = true;
    Promise.resolve(fn())
      .then((res) => {
        if (!active || !res) return;
        setMediaArtStatus(res);
      })
      .catch(() => {
        // Ignore when unavailable in test stubs
      });
    return () => {
      active = false;
    };
  }, [isSandbox]);

  useEffect(() => {
    if (isClosing) {
      siblingNavSeqRef.current += 1;
      setSiblingExitDir(null);
    }
  }, [isClosing]);

  useEffect(
    () => () => {
      siblingNavSeqRef.current += 1;
    },
    [],
  );

  const navigateSibling = useCallback(
    async (id: number, dir: "prev" | "next") => {
      if (isClosing || siblingExitDir !== null) return;
      if (!globalPreview) {
        localPreviewAudio.stop();
      }
      if (
        prefersReducedMotion() ||
        typeof Element === "undefined" ||
        typeof Element.prototype.animate !== "function"
      ) {
        navDirectionRef.current = dir;
        onSelectRelease(id);
        return;
      }

      const seq = ++siblingNavSeqRef.current;
      setSiblingExitDir(dir);
      await vinylStageRef.current?.retractDiscs();
      if (siblingNavSeqRef.current !== seq) return;

      const coverEl = heroCoverRef.current;
      if (coverEl) {
        coverEl.getAnimations?.().forEach((a) => a.cancel());
        const rect = coverEl.getBoundingClientRect();
        const effectiveScale = getEffectiveElementScale(coverEl, rect);
        const dirSign = dir === "next" ? 1 : -1;
        const slidePx =
          Math.min(340, Math.round((window.innerWidth || 1024) * 0.44)) / effectiveScale;
        const liftPx = -10 / effectiveScale;
        coverEl.style.transformOrigin = "center center";
        const anim = coverEl.animate(
          [
            {
              transform: "translate3d(0, 0, 0) scale(1)",
              opacity: 1,
              offset: 0,
            },
            {
              transform: `translate3d(${-dirSign * slidePx * 0.12}px, ${liftPx}px, 0) scale(0.99)`,
              opacity: 1,
              offset: 0.25,
            },
            {
              transform: `translate3d(${-dirSign * slidePx}px, ${liftPx}px, 0) scale(0.94)`,
              opacity: 0,
              offset: 1,
            },
          ],
          { duration: 240, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
        );
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const timer = window.setTimeout(finish, 280);
          anim.finished.then(
            () => {
              window.clearTimeout(timer);
              finish();
            },
            () => {
              window.clearTimeout(timer);
              finish();
            },
          );
        });
        if (siblingNavSeqRef.current !== seq) return;
      }

      preservePaletteOnSwitchRef.current = true;
      navDirectionRef.current = dir;
      setDiscSelection({ releaseId: id, idx: -1 });
      setPreviewDiscIdx(0);
      setDraftPressingOverride(null);
      setShowAllTracks(true);
      setDiscFace("front");
      if (!globalPreview) {
        setPlayingTrackLoc(null);
        localPlayingTrackLocRef.current = null;
        localQueueRef.current = [];
        setLocalLastAutoAdvance(null);
      }
      setVideosOpen(false);
      setCoverFlightActive(true);
      setSiblingExitDir(null);
      onSelectRelease(id);
    },
    [
      isClosing,
      siblingExitDir,
      onSelectRelease,
      globalPreview,
      releaseId,
      localPreviewAudio.stop,
    ],
  );

  const handleRandomSibling = useCallback(() => {
    if (navReleaseIds.length <= 1 || siblingExitDir !== null || isClosing) return;
    const nextId = pickRandomReleaseId(
      navReleaseIds,
      recentRandomIdsRef.current,
      { excludeId: releaseId },
    );
    if (nextId === null || nextId === releaseId) return;
    recentRandomIdsRef.current = rememberRandomPick(recentRandomIdsRef.current, nextId);
    void navigateSibling(nextId, "next");
  }, [navReleaseIds, siblingExitDir, isClosing, releaseId, navigateSibling]);

  const [portalFlightActive, setPortalFlightActive] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1024,
  );
  const [stageScale, setStageScale] = useState<number>(() => getStageScale(pressing.packaging));
  useEffect(() => {
    const update = () => {
      setViewportWidth(window.innerWidth);
      setStageScale(getStageScale(pressing.packaging));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [pressing.packaging]);

  const isMobileViewport = viewportWidth < 640;
  const isDiscFocused = activeDiscIdx !== -1 && activeTab === "overview";
  const targetSheetOpen = isDiscFocused && !isClosing && siblingExitDir === null;
  const targetChromeCollapsed = targetSheetOpen && isMobileViewport;
  const committedSheetOpenRef = useRef(false);
  const committedChromeCollapsedRef = useRef(false);
  if (!portalFlightActive) {
    committedSheetOpenRef.current = targetSheetOpen;
    committedChromeCollapsedRef.current = targetChromeCollapsed;
  }
  const sheetOpen = portalFlightActive ? committedSheetOpenRef.current : targetSheetOpen;
  const sheetOpenRef = useRef(sheetOpen);
  sheetOpenRef.current = sheetOpen;
  const chromeCollapsed = portalFlightActive
    ? committedChromeCollapsedRef.current
    : targetChromeCollapsed;
  const hideOverviewForFocus =
    sheetOpen || (isDiscFocused && (isClosing || siblingExitDir !== null));

  const focusedStageClearPx = chromeCollapsed
    ? Math.ceil(phys.baseH * stageScale) + 54
    : Math.ceil(phys.baseH * stageScale) + (viewportWidth >= 768 ? 216 : 210);

  useLayoutEffect(() => {
    onDiscFocusChange?.(chromeCollapsed);
  }, [chromeCollapsed, onDiscFocusChange]);
  useEffect(() => () => onDiscFocusChange?.(false), [onDiscFocusChange]);
  const shownDiscIdx =
    activeDiscIdx !== -1
      ? Math.min(activeDiscIdx, pressing.discs.length - 1)
      : Math.min(previewDiscIdx, pressing.discs.length - 1);
  const shownDisc = pressing.discs[shownDiscIdx];
  const activeSides =
    discSides.length > 0
      ? showAllTracks
        ? allSides
        : discSides[shownDiscIdx] ?? []
      : [];
  const shownSides = discSides.length > 0 && !showAllTracks ? discSides[shownDiscIdx] ?? [] : [];
  const shownSidesLabel =
    shownSides.length > 0 && shownSides.some((s) => s.side.startsWith("Side "))
      ? shownSides.map((s) => s.side.replace("Side ", "")).join(" & ")
      : "";

  const earlyCoverSrc = heroItem ? heroItem.cover_image || heroItem.thumb : null;
  const earlyAccentColor = palette?.accent || "#d6a054";
  const activeNowPlayingMeta: NowPlayingMeta | null = globalPreview
    ? globalPreview.meta
    : playingTrackLoc && pressing.discs[playingTrackLoc.discIdx]
      ? {
          releaseId,
          releaseTitle: heroItem?.title ?? "",
          discIdx: playingTrackLoc.discIdx,
          discCount: pressing.discs.length,
          disc: pressing.discs[playingTrackLoc.discIdx],
          face: playingTrackLoc.face,
          sideLabel: playingTrackLoc.sideLabel,
          position: playingTrackLoc.position,
          title: playingTrackLoc.title,
          coverSrc: earlyCoverSrc,
          accentColor: earlyAccentColor,
          hasDisc: pressing.hasDisc,
          unit: pressing.unit,
        }
      : null;

  const activeNowPlayingMetaRef = useRef(activeNowPlayingMeta);
  activeNowPlayingMetaRef.current = activeNowPlayingMeta;

  const isPlayingThisRelease = Boolean(
    activeNowPlayingMeta && activeNowPlayingMeta.releaseId === releaseId,
  );
  const playingDiscIdx =
    previewAudio.playingKey !== null && isPlayingThisRelease && activeNowPlayingMeta !== null
      ? activeNowPlayingMeta.discIdx
      : null;
  const playingDiscFace: DiscFace =
    isPlayingThisRelease && activeNowPlayingMeta ? activeNowPlayingMeta.face : "front";
  const isFocusedOnPlayingDisc = Boolean(
    !isClosing &&
      siblingExitDir === null &&
      isPlayingThisRelease &&
      playingDiscIdx !== null &&
      activeDiscIdx === playingDiscIdx &&
      activeTab === "overview",
  );
  useEffect(() => {
    onPlayingDiscFocusedChange?.(isFocusedOnPlayingDisc);
  }, [isFocusedOnPlayingDisc, onPlayingDiscFocusedChange]);
  useEffect(() => () => onPlayingDiscFocusedChange?.(false), [onPlayingDiscFocusedChange]);
  const isFocusedDiscPlaying = Boolean(
    previewAudio.isPlaying && isPlayingThisRelease && activeNowPlayingMeta?.discIdx === shownDiscIdx,
  );

  const captureMobileStackSnapshot = useCallback(() => {
    if (
      typeof window === "undefined" ||
      window.innerWidth >= 1024 ||
      prefersReducedMotion() ||
      !stageColumnRef.current
    ) {
      return;
    }
    mobileStackSnapRef.current = {
      coverTop: (heroCoverRef.current ?? stageColumnRef.current).getBoundingClientRect().top,
      sheetTop: mobileSheetRef.current ? mobileSheetRef.current.getBoundingClientRect().top : null,
      wasSheetOpen: sheetOpenRef.current,
    };
  }, []);

  const handlePortalFlightChange = useCallback(
    (active: boolean) => {
      if (!active) {
        captureMobileStackSnapshot();
      }
      setPortalFlightActive(active);
    },
    [captureMobileStackSnapshot],
  );

  useLayoutEffect(() => {
    if (!sheetOpen || typeof window === "undefined" || window.innerWidth >= 1024) return;
    const scroller = pageRootRef.current?.closest<HTMLElement>(
      '[data-testid="layout-overlay-scroll"], .app-scroll',
    );
    if (scroller) {
      scroller.scrollTop = 0;
    }
  }, [sheetOpen]);

  useLayoutEffect(() => {
    const snap = mobileStackSnapRef.current;
    if (!snap) return;
    if (onDiscFocusChange && headerCollapsed !== undefined && headerCollapsed !== chromeCollapsed) {
      return;
    }
    mobileStackSnapRef.current = null;
    if (typeof window === "undefined" || window.innerWidth >= 1024 || prefersReducedMotion()) {
      return;
    }
    const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
    const stageEl = stageColumnRef.current;
    const isClosingMobileSheet = snap.wasSheetOpen && !sheetOpen;
    if (stageEl && typeof stageEl.animate === "function") {
      stageEl.getAnimations?.().forEach((a) => a.cancel());
      const nextCoverTop = (heroCoverRef.current ?? stageEl).getBoundingClientRect().top;
      const rawDy = snap.coverTop < -40 ? -36 : snap.coverTop - nextCoverTop;
      const dy = Math.max(-460, Math.min(460, rawDy));
      if (Math.abs(dy) >= 1.5) {
        const anim = stageEl.animate(
          [
            { transform: `translate3d(0, ${dy}px, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          { duration: 300, easing: ease },
        );
        if (isClosingMobileSheet) {
          clearStackFlipAttr();
          const overlayScrollEl =
            pageRootRef.current?.closest<HTMLElement>('[data-testid="layout-overlay-scroll"]') ??
            null;
          const viewportEl =
            pageRootRef.current?.closest<HTMLElement>('[data-testid="detail-overlay-viewport"]') ??
            null;
          if (overlayScrollEl || viewportEl) {
            overlayScrollEl?.setAttribute("data-stack-flipping", "true");
            viewportEl?.setAttribute("data-stack-flipping", "true");
            const timer = window.setTimeout(clearStackFlipAttr, 340);
            stackFlipCleanupRef.current = { timer, overlayScrollEl, viewportEl };
            anim.onfinish = () => clearStackFlipAttr();
          }
        }
      } else if (isClosingMobileSheet) {
        clearStackFlipAttr();
      }
    } else if (isClosingMobileSheet) {
      clearStackFlipAttr();
    }
    const sheetEl = mobileSheetRef.current;
    if (snap.sheetTop !== null && sheetOpen && sheetEl && typeof sheetEl.animate === "function") {
      sheetEl.getAnimations?.().forEach((a) => a.cancel());
      const nextSheetTop = sheetEl.getBoundingClientRect().top;
      const dy = snap.sheetTop - nextSheetTop;
      if (Math.abs(dy) >= 1.5 && Math.abs(dy) <= 460) {
        sheetEl.animate(
          [
            { transform: `translate3d(0, ${dy}px, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          { duration: 300, easing: ease },
        );
      }
    }
    const rightEl = rightGatefoldRef.current;
    if (snap.wasSheetOpen && !sheetOpen && rightEl && typeof rightEl.animate === "function") {
      rightEl.getAnimations?.().forEach((a) => a.cancel());
      rightEl.animate(
        [
          { opacity: 0, transform: "translate3d(0, 14px, 0)" },
          { opacity: 1, transform: "translate3d(0, 0, 0)" },
        ],
        { duration: 240, easing: ease },
      );
    }
  }, [
    sheetOpen,
    chromeCollapsed,
    headerCollapsed,
    onDiscFocusChange,
    shownDiscIdx,
    showAllTracks,
    clearStackFlipAttr,
  ]);

  useLayoutEffect(() => {
    const snap = studioFlipSnapRef.current;
    studioFlipSnapRef.current = null;
    if (
      !snap ||
      typeof window === "undefined" ||
      window.innerWidth < 1024 ||
      prefersReducedMotion()
    ) {
      return;
    }
    const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
    const stageEl = stageColumnRef.current;
    if (stageEl && snap.stage && typeof stageEl.animate === "function") {
      // Cancel any in-flight FLIP before measuring post-layout resting rect so rapid toggles never jump.
      cancelTrackedAnimations(stageEl);
      const next = stageEl.getBoundingClientRect();
      const dx = snap.stage.left - next.left;
      const dy = snap.stage.top - next.top;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
        stageEl.animate(
          [
            { transform: `translate3d(${dx}px, ${dy}px, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          { duration: 300, easing: ease },
        );
      }
    }
    const rightEl = rightGatefoldRef.current;
    if (rightEl && snap.right && typeof rightEl.animate === "function") {
      cancelTrackedAnimations(rightEl);
      const next = rightEl.getBoundingClientRect();
      const dx = snap.right.left - next.left;
      const dy = snap.right.top - next.top;
      if (Math.abs(dx) < 600 && Math.abs(dy) < 900 && (Math.abs(dx) >= 1 || Math.abs(dy) >= 1)) {
        rightEl.animate(
          [
            { transform: `translate3d(${dx}px, ${dy}px, 0)`, opacity: 0.55 },
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
          ],
          { duration: 300, easing: ease },
        );
      } else {
        rightEl.animate(
          [
            { transform: "translate3d(0, 12px, 0)", opacity: 0.55 },
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
          ],
          { duration: 300, easing: ease },
        );
      }
    }
  }, [studioOpen]);

  const albumPreviewQueue = useMemo(
    () =>
      buildAlbumPreviewQueue({
        releaseId,
        releaseTitle: heroItem?.title ?? "",
        sides: allSides,
        tracklist: activeDetail?.tracklist ?? [],
        discs: pressing.discs,
        coverSrc: earlyCoverSrc,
        accentColor: earlyAccentColor,
        keyScope: releaseId,
        isVinyl: pressing.isVinyl,
        hasDisc: pressing.hasDisc,
        unit: pressing.unit,
        discSides,
      }),
    [
      releaseId,
      heroItem?.title,
      allSides,
      activeDetail?.tracklist,
      pressing.discs,
      pressing.isVinyl,
      pressing.hasDisc,
      pressing.unit,
      discSides,
      earlyCoverSrc,
      earlyAccentColor,
    ],
  );

  const handleTrackPlay = useCallback(
    (track: TrackItem) => {
      autoFocusDoneForReleaseRef.current = releaseId;
      setAutoFocusReleaseId(null);
      captureMobileStackSnapshot();
      const { discIdx, face, sideLabel } = resolveTrackDiscAndSide(
        track,
        pressing.discs.length,
        pressing.isVinyl,
        discSides,
      );
      const disc = pressing.discs[discIdx] ?? pressing.discs[0];
      const nextMeta: NowPlayingMeta = {
        releaseId,
        releaseTitle: heroItem?.title ?? "",
        discIdx,
        discCount: pressing.discs.length,
        disc,
        face,
        sideLabel,
        position: (track.position || "").trim(),
        title: track.title,
        coverSrc: earlyCoverSrc,
        accentColor: earlyAccentColor,
        hasDisc: pressing.hasDisc,
        unit: pressing.unit,
      };
      if (globalPreview) {
        globalPreview.setQueue?.(albumPreviewQueue);
        globalPreview.setMeta(nextMeta);
      } else {
        localQueueRef.current = albumPreviewQueue;
        const nextLoc = {
          discIdx,
          face,
          sideLabel,
          position: nextMeta.position,
          title: nextMeta.title,
        };
        localPlayingTrackLocRef.current = nextLoc;
        setPlayingTrackLoc(nextLoc);
      }
      setDiscSelection({ releaseId, idx: discIdx });
      setPreviewDiscIdx(discIdx);
      setShowAllTracks(false);
      setDiscFace(face);
    },
    [
      captureMobileStackSnapshot,
      pressing.discs,
      pressing.isVinyl,
      pressing.hasDisc,
      pressing.unit,
      discSides,
      releaseId,
      heroItem?.title,
      earlyCoverSrc,
      earlyAccentColor,
      globalPreview,
      albumPreviewQueue,
    ],
  );

  const activeAutoAdvance = globalPreview ? globalPreview.lastAutoAdvance : localLastAutoAdvance;
  const activeAutoAdvanceRef = useRef(activeAutoAdvance);
  activeAutoAdvanceRef.current = activeAutoAdvance;

  const hasPlayingTrack = playingDiscIdx !== null;
  useEffect(() => {
    if (autoFocusReleaseId !== releaseId || autoFocusDoneForReleaseRef.current === releaseId) {
      return undefined;
    }
    if (isClosing || siblingExitDir !== null || !hasPlayingTrack) {
      autoFocusDoneForReleaseRef.current = releaseId;
      setAutoFocusReleaseId(null);
      return undefined;
    }
    if (coverFlightActive) {
      return undefined;
    }
    if (activeDiscIdx !== -1 || activeTab !== "overview") {
      autoFocusDoneForReleaseRef.current = releaseId;
      setAutoFocusReleaseId(null);
      return undefined;
    }

    const applyFocus = () => {
      if (autoFocusDoneForReleaseRef.current === releaseId) return;
      autoFocusDoneForReleaseRef.current = releaseId;
      setAutoFocusReleaseId(null);
      const meta = activeNowPlayingMetaRef.current;
      if (!meta || meta.releaseId !== releaseId) return;
      const targetIdx = Math.max(0, Math.min(meta.discIdx, pressing.discs.length - 1));
      captureMobileStackSnapshot();
      if (activeAutoAdvanceRef.current) {
        lastHandledAutoSeqRef.current = activeAutoAdvanceRef.current.seq;
      }
      setDiscSelection({ releaseId, idx: targetIdx });
      setPreviewDiscIdx(targetIdx);
      setShowAllTracks(false);
      setDiscFace(meta.face);
    };

    if (prefersReducedMotion()) {
      applyFocus();
      return undefined;
    }

    const enterDelay =
      enterMode === "morph" || enterMode === "slide-next" || enterMode === "slide-prev"
        ? 0
        : 80;
    const lastDiscDelay =
      Math.max(0, Math.min(MAX_STAGE_DISCS, pressing.discs.length) - 1) * phys.discStagger;
    const pullDelayMs = Math.max(
      enterDelay + lastDiscDelay + 100,
      enterDelay + Math.round(phys.discDur * 0.72),
    );
    const timer = window.setTimeout(applyFocus, pullDelayMs);
    return () => window.clearTimeout(timer);
  }, [
    autoFocusReleaseId,
    releaseId,
    isClosing,
    siblingExitDir,
    hasPlayingTrack,
    coverFlightActive,
    activeDiscIdx,
    activeTab,
    enterMode,
    pressing.discs.length,
    phys.discStagger,
    phys.discDur,
    captureMobileStackSnapshot,
  ]);

  useEffect(() => {
    const evt = activeAutoAdvance;
    if (!evt || evt.next.releaseId !== releaseId || isClosing || siblingExitDir !== null) return;
    if (lastHandledAutoSeqRef.current === evt.seq) return;
    lastHandledAutoSeqRef.current = evt.seq;
    if (activeTab !== "overview" || activeDiscIdx === -1) return;

    if (activeDiscIdx === evt.prevDiscIdx) {
      if (evt.next.discIdx === activeDiscIdx) {
        if (evt.next.face !== discFace) {
          setDiscFace(evt.next.face);
        }
      } else {
        captureMobileStackSnapshot();
        setDiscSelection({ releaseId, idx: evt.next.discIdx });
        setPreviewDiscIdx(evt.next.discIdx);
        setShowAllTracks(false);
        setDiscFace(evt.next.face);
      }
    } else if (activeDiscIdx === evt.next.discIdx && evt.next.face !== discFace) {
      setDiscFace(evt.next.face);
    }
  }, [
    activeAutoAdvance,
    releaseId,
    isClosing,
    siblingExitDir,
    activeTab,
    activeDiscIdx,
    discFace,
    captureMobileStackSnapshot,
  ]);

  const handleSelectDisc = useCallback(
    (nextIdx: number) => {
      autoFocusDoneForReleaseRef.current = releaseId;
      setAutoFocusReleaseId(null);
      captureMobileStackSnapshot();
      if (nextIdx === -1) {
        setDiscSelection({ releaseId, idx: -1 });
        setDiscFace("front");
        if (previewAudio.playingKey !== null && isPlayingThisRelease && activeNowPlayingMeta !== null) {
          setPreviewDiscIdx(activeNowPlayingMeta.discIdx);
          setShowAllTracks(false);
        } else {
          setShowAllTracks(true);
        }
      } else {
        setDiscSelection({ releaseId, idx: nextIdx });
        setPreviewDiscIdx(nextIdx);
        setShowAllTracks(false);
        setDiscFace(
          previewAudio.playingKey !== null &&
            isPlayingThisRelease &&
            activeNowPlayingMeta?.discIdx === nextIdx
            ? activeNowPlayingMeta.face
            : "front",
        );
      }
      setActiveTab("overview");
    },
    [
      captureMobileStackSnapshot,
      releaseId,
      previewAudio.playingKey,
      isPlayingThisRelease,
      activeNowPlayingMeta,
    ],
  );

  const handleFlipDisc = useCallback(() => {
    setDiscFace((cur) => (cur === "front" ? "back" : "front"));
  }, []);

  const lastFocusReqSeqRef = useRef(focusPlayingDiscSeq ?? 0);
  useEffect(() => {
    const seq = focusPlayingDiscSeq ?? 0;
    if (seq <= lastFocusReqSeqRef.current) return;
    lastFocusReqSeqRef.current = seq;
    if (!isClosing && siblingExitDir === null && isPlayingThisRelease && activeNowPlayingMeta) {
      handleSelectDisc(activeNowPlayingMeta.discIdx);
    }
  }, [
    focusPlayingDiscSeq,
    isClosing,
    siblingExitDir,
    isPlayingThisRelease,
    activeNowPlayingMeta,
    handleSelectDisc,
  ]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isClosing || studioOpen || confirmDelete || editingSeries) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        if (activeDiscIdx !== -1) {
          handleSelectDisc(-1);
        } else {
          onBack();
        }
      } else if (e.key === "ArrowLeft" && prevReleaseId !== null) {
        e.preventDefault();
        navigateSibling(prevReleaseId, "prev");
      } else if (e.key === "ArrowRight" && nextReleaseId !== null) {
        e.preventDefault();
        navigateSibling(nextReleaseId, "next");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    isClosing,
    studioOpen,
    confirmDelete,
    editingSeries,
    activeDiscIdx,
    handleSelectDisc,
    onBack,
    navigateSibling,
    prevReleaseId,
    nextReleaseId,
  ]);

  const mediaField = fields.find((f) => f.field_id === 1);
  const sleeveField = fields.find((f) => f.field_id === 2);
  const mediaOpts = mediaField?.options?.length ? mediaField.options : DEFAULT_MEDIA_OPTS;
  const sleeveOpts = sleeveField?.options?.length ? sleeveField.options : DEFAULT_SLEEVE_OPTS;
  const writableFolders = folders.filter((f) => f.folder_id !== 0);
  const currentFolderName =
    writableFolders.find((f) => f.folder_id === (heroItem?.folder_id ?? folderId))?.name ??
    "Uncategorized";

  const heroGradientStyle = buildReleaseGradientStyle(palette);
  const mobileSheetGradientStyle = buildMobileSheetGradientStyle(palette);
  const packagingThemeVars = buildPackagingThemeVars(palette);
  const accentColor = palette?.accent || "#d6a054";
  const themeColor = buildReleaseThemeColor(palette);

  useEffect(() => {
    if (isClosing) {
      applyDocumentThemeColor(DEFAULT_ROOM_THEME_COLOR);
      return;
    }
    applyDocumentThemeColor(themeColor);
  }, [isClosing, themeColor]);
  useEffect(() => () => applyDocumentThemeColor(DEFAULT_ROOM_THEME_COLOR), []);

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDetail) return;
    const price = parseFloat(paidUsd);
    if (Number.isNaN(price) || price < 0 || !retailer.trim()) {
      setError("Enter a valid price and retailer name.");
      return;
    }
    setSavingPurchase(true);
    setError(null);
    try {
      await api.upsertPurchase(activeDetail.release_id, {
        price_usd: price,
        retailer: retailer.trim(),
        purchase_date: purchaseDate || null,
        currency: purchaseCurrency,
        original_amount: origAmount ?? price,
        notes: purchaseNotes.trim() || null,
        no_receipt: noReceipt,
      });
      const refreshed = await api.getRelease(activeDetail.release_id);
      setDetail(refreshed);
      onChanged();
      showToast("Purchase saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save purchase");
    } finally {
      setSavingPurchase(false);
    }
  };

  const handleAttachReceiptFile = async (file: File) => {
    if (!activeDetail || attachingReceipt) return;
    const pdf = isPdfReceiptFile(file);
    if (!ALLOWED_RECEIPT_IMAGE_TYPES.has(normalizeMimeType(file.type)) && !pdf) {
      setError("Unsupported receipt format. Use PNG, JPEG, WebP, or PDF.");
      return;
    }
    if (file.size === 0) {
      setError(
        "Receipt file is empty (0 bytes). If it is stored in iCloud or cloud storage, download it locally first and retry.",
      );
      return;
    }
    const maxBytes = pdf ? MAX_RECEIPT_PDF_BYTES : MAX_RECEIPT_IMAGE_BYTES;
    if (file.size > maxBytes) {
      setError(`Receipt file exceeds the ${pdf ? "15" : "10"} MB limit.`);
      return;
    }
    setAttachingReceipt(true);
    setError(null);
    try {
      const dataUrl = pdf
        ? await readPdfReceiptAsDataUrl(file)
        : await normalizeImageReceiptDataUrl(file, await readFileAsDataUrl(file));
      const res = await api.attachReleaseReceipt(activeDetail.release_id, {
        filename: file.name || "receipt",
        image_data_url: dataUrl,
        extract_ai: autoReadReceiptAi,
      });
      const prevPurchase = activeDetail.purchase;
      setDetail((prev) => {
        if (!prev || prev.release_id !== activeDetail.release_id) return prev;
        const others = (prev.receipts ?? []).filter(
          (r) => r.receipt_id !== res.receipt.receipt_id,
        );
        const nextReceipts = [res.receipt, ...others];
        return {
          ...prev,
          receipts: nextReceipts,
          receipt_count: nextReceipts.length,
          purchase: prev.purchase ? { ...prev.purchase, no_receipt: false } : prev.purchase,
        };
      });
      setNoReceipt(false);
      onChanged();

      const rc = res.receipt;
      const suggestedUsd = res.suggested_price_usd;
      const detectedRetailer = (rc.retailer_detected || "").trim() || null;
      const detectedDate = (rc.purchase_date || "").trim() || null;
      const priceDiffers =
        suggestedUsd != null &&
        (!prevPurchase || Math.abs(prevPurchase.price_usd - suggestedUsd) >= 0.01);
      const retailerDiffers =
        Boolean(detectedRetailer) &&
        (!prevPurchase ||
          prevPurchase.retailer.trim().toLowerCase() !== detectedRetailer!.toLowerCase());
      const dateDiffers =
        Boolean(detectedDate) &&
        (!prevPurchase || (prevPurchase.purchase_date || "").trim() !== detectedDate);

      if (priceDiffers || retailerDiffers || dateDiffers) {
        const rawCur = (rc.currency || prevPurchase?.currency || "USD").toUpperCase();
        const rawAmt = rc.order_total ?? rc.item_price ?? suggestedUsd;
        setAttachedReceiptPrompt({
          receiptId: rc.receipt_id,
          retailer: detectedRetailer,
          priceUsd: suggestedUsd,
          purchaseDate: detectedDate,
          currency: rawCur,
          originalAmount: rawAmt ?? null,
          orderNumber: rc.order_number ?? null,
        });
      } else {
        setAttachedReceiptPrompt(null);
      }
      showToast(res.ai_extracted ? "Receipt attached & read" : "Receipt attached");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to attach receipt");
    } finally {
      setAttachingReceipt(false);
      if (receiptInputRef.current) {
        receiptInputRef.current.value = "";
      }
    }
  };

  const handleApplyAttachedPrompt = async () => {
    if (!activeDetail || !attachedReceiptPrompt) return;
    const prev = activeDetail.purchase;
    const effectivePrice = attachedReceiptPrompt.priceUsd ?? prev?.price_usd ?? null;
    const effectiveRetailer =
      attachedReceiptPrompt.retailer ?? (prev?.retailer || "").trim() ?? null;
    const effectiveDate = attachedReceiptPrompt.purchaseDate ?? prev?.purchase_date ?? null;
    if (effectivePrice === null || !effectiveRetailer) {
      if (effectiveRetailer) setRetailer(effectiveRetailer);
      if (effectiveDate) setPurchaseDate(effectiveDate);
      if (effectivePrice !== null) setPaidUsd(effectivePrice.toFixed(2));
      setAttachedReceiptPrompt(null);
      showToast("Pre-filled purchase form — enter price to save");
      return;
    }
    setApplyingReceiptPrompt(true);
    setError(null);
    try {
      const currency = attachedReceiptPrompt.priceUsd != null
        ? attachedReceiptPrompt.currency
        : prev?.currency || "USD";
      const origAmt =
        attachedReceiptPrompt.priceUsd != null
          ? (attachedReceiptPrompt.originalAmount ?? effectivePrice)
          : (prev?.original_amount ?? effectivePrice);
      const saved = await api.upsertPurchase(activeDetail.release_id, {
        price_usd: effectivePrice,
        retailer: effectiveRetailer,
        purchase_date: effectiveDate,
        currency,
        original_amount: origAmt,
        notes:
          prev?.notes ??
          (attachedReceiptPrompt.orderNumber
            ? `Order #${attachedReceiptPrompt.orderNumber}`
            : null),
        no_receipt: false,
      });
      setDetail((cur) =>
        cur && cur.release_id === activeDetail.release_id ? { ...cur, purchase: saved } : cur,
      );
      setPaidUsd(String(saved.price_usd));
      setRetailer(saved.retailer);
      setPurchaseDate(saved.purchase_date ?? "");
      setPurchaseCurrency(saved.currency);
      setOrigAmount(saved.original_amount ?? null);
      setPurchaseNotes(saved.notes ?? "");
      setNoReceipt(false);
      setAttachedReceiptPrompt(null);
      onChanged();
      showToast("Purchase ledger updated");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply receipt details");
    } finally {
      setApplyingReceiptPrompt(false);
    }
  };

  const handleReceiptDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsReceiptDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleAttachReceiptFile(file);
  };

  const handleClearPurchase = async () => {
    if (!activeDetail || !activeDetail.purchase) return;
    setSavingPurchase(true);
    setError(null);
    try {
      await api.deletePurchase(activeDetail.release_id);
      const refreshed = await api.getRelease(activeDetail.release_id);
      setDetail(refreshed);
      setPaidUsd("");
      setRetailer("");
      setPurchaseDate("");
      setPurchaseNotes("");
      setNoReceipt(false);
      onChanged();
      showToast("Purchase cleared");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear purchase");
    } finally {
      setSavingPurchase(false);
      setConfirmClearPurchase(false);
    }
  };

  const handleRemoveReceipt = async () => {
    if (!activeDetail || !confirmRemoveReceipt) return;
    const { receipt_id } = confirmRemoveReceipt;
    setRemovingReceiptId(receipt_id);
    setError(null);
    try {
      await api.deleteReleaseReceipt(activeDetail.release_id, receipt_id);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              receipts: (prev.receipts ?? []).filter((r) => r.receipt_id !== receipt_id),
            }
          : prev,
      );
      if (editingReceiptId === receipt_id) {
        setEditingReceiptId(null);
      }
      showToast("Receipt unlinked");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unlink receipt");
    } finally {
      setRemovingReceiptId(null);
      setConfirmRemoveReceipt(null);
    }
  };

  const handleSaveDiscogs = async () => {
    if (!activeDetail) return;
    setSavingDiscogs(true);
    setError(null);
    try {
      const updated = await api.updateDiscogs(activeDetail.release_id, {
        rating,
        folder_id: folderId,
        media_condition: mediaCond,
        sleeve_condition: sleeveCond,
        notes_text: notesText,
      });
      setDetail(updated);
      onChanged();
      showToast("Saved to Discogs");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update Discogs");
    } finally {
      setSavingDiscogs(false);
    }
  };

  const persistSandboxPatch = useCallback(
    (patch: Partial<ReleaseDetail>) => {
      if (!activeDetail) return;
      const targetId = activeDetail.release_id;
      setDetail((cur) => (cur && cur.release_id === targetId ? { ...cur, ...patch } : cur));
      onUpdateSandboxItem?.(targetId, patch);
    },
    [activeDetail, onUpdateSandboxItem],
  );

  const refreshDetail = useCallback((targetId: number, mode: "full" | "targets" = "targets") => {
    api
      .getRelease(targetId)
      .then((refreshed) => {
        setDetail((cur) => {
          if (!cur || cur.release_id !== targetId) return cur;
          if (mode === "full") return refreshed;
          if (
            refreshed.media_art_targets === undefined &&
            refreshed.media_art_ai_model === undefined
          ) {
            return cur;
          }
          return {
            ...cur,
            ...(refreshed.media_art_targets !== undefined
              ? { media_art_targets: refreshed.media_art_targets }
              : {}),
            ...(refreshed.media_art_ai_model !== undefined
              ? { media_art_ai_model: refreshed.media_art_ai_model }
              : {}),
          };
        });
      })
      .catch(() => {});
  }, []);

  const handleSaveLocalPressing = useCallback(
    (payload: {
      packaging: VinylPackagingType | null;
      discs: PressingDiscOverride[];
    }): PressingOverrideRecord => {
      const targetId = activeDetail?.release_id ?? releaseId;
      const record: PressingOverrideRecord = {
        release_id: targetId,
        packaging: payload.packaging,
        discs: payload.discs,
        updated_at: new Date().toISOString(),
      };
      persistSandboxPatch({ pressing_override: record });
      return record;
    },
    [activeDetail?.release_id, releaseId, persistSandboxPatch],
  );

  const handleResetLocalPressing = useCallback(() => {
    persistSandboxPatch({ pressing_override: null });
  }, [persistSandboxPatch]);

  const handleToggleMediaArt = async () => {
    if (!activeDetail || savingMediaArt) return;
    const targetReleaseId = activeDetail.release_id;
    const hide = !activeDetail.media_art_hidden;
    if (isSandbox) {
      persistSandboxPatch({ media_art_hidden: hide });
      showToast(hide ? "Using drawn art" : "Using custom photos");
      return;
    }
    setSavingMediaArt(true);
    setError(null);
    try {
      const res = await api.setMediaArtHidden(targetReleaseId, hide);
      setDetail((cur) =>
        cur && cur.release_id === targetReleaseId
          ? { ...cur, media_art: res.media_art, media_art_hidden: res.media_art_hidden }
          : cur,
      );
      showToast(hide ? "Using drawn art" : "Using Discogs photos");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update media photos");
    } finally {
      setSavingMediaArt(false);
    }
  };

  const describeAiMatchedMediaArt = (detail: ReleaseDetail | null): string | null => {
    if (!detail) return null;
    const targets = detail.media_art_targets;
    const parts: string[] = [];
    if (targets) {
      if (
        !detail.media_art_hidden &&
        targets.media?.source === "ai" &&
        targets.media.matched_count > 0
      ) {
        if (detail.media_art?.labels?.some(Boolean)) parts.push("Labels");
        else if (detail.media_art?.discs?.some(Boolean)) parts.push("Disc art");
        else if (detail.media_art?.shells?.some(Boolean)) parts.push("Shell art");
      }
      if (
        detail.back_cover_automatic &&
        detail.back_cover_image &&
        targets.back_cover?.source === "ai"
      ) {
        parts.push("Back cover");
      }
      if (
        detail.gatefold_automatic &&
        detail.gatefold_image &&
        targets.gatefold?.source === "ai"
      ) {
        parts.push(detail.gatefold_panels === 3 ? "Trifold" : "Gatefold");
      }
      if (
        targets.inner_sleeves?.source === "ai" &&
        (detail.inner_sleeves ?? []).some(
          (sl) => (sl.front && !sl.front_override) || (sl.back && !sl.back_override),
        )
      ) {
        parts.push("Inner sleeves");
      }
      if (parts.length === 0) return null;
    } else {
      if (!detail.media_art_hidden && detail.media_art?.labels?.some(Boolean)) {
        parts.push("Labels");
      }
      if (!detail.media_art_hidden && detail.media_art?.discs?.some(Boolean)) {
        parts.push("Disc art");
      }
      if (!detail.media_art_hidden && detail.media_art?.shells?.some(Boolean)) {
        parts.push("Shell art");
      }
      if (detail.back_cover_automatic && detail.back_cover_image) parts.push("Back cover");
      if (detail.gatefold_automatic && detail.gatefold_image) {
        parts.push(detail.gatefold_panels === 3 ? "Trifold" : "Gatefold");
      }
      if (parts.length === 0) return null;
    }
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return `${parts[0]} & ${parts[1].toLowerCase()}`;
    if (parts.length === 3) {
      return `${parts[0]}, ${parts[1].toLowerCase()} & ${parts[2].toLowerCase()}`;
    }
    return "Photos & sleeve";
  };

  const formatShortModelLabel = (
    modelId: string,
    models?: { id: string; short_label: string }[],
  ): string => {
    const hit = models?.find((m) => m.id === modelId)?.short_label;
    if (hit) return hit;
    const parts = modelId.split("/");
    return (parts[parts.length - 1] || modelId).slice(0, 24);
  };

  const handleSaveSeries = async (seriesName: string | null, mediaType: SeriesMediaType) => {
    if (!activeDetail) return;
    setSavingSeries(true);
    setError(null);
    try {
      const res = await api.setReleaseSeries(activeDetail.release_id, {
        series_name: seriesName,
        media_type: mediaType,
      });
      setDetail((cur) => (cur ? { ...cur, series: res.series } : cur));
      setEditingSeries(false);
      setSeriesDraftName(res.series?.name ?? "");
      setSeriesDraftMedia(res.series?.media_type ?? "other");
      onChanged();
      showToast(res.series ? "Franchise saved" : "Franchise cleared");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save franchise");
    } finally {
      setSavingSeries(false);
    }
  };

  useEffect(() => {
    if (activeTab !== "manage" || !activeDetail || !pendingEditionScrollRef.current) return;
    pendingEditionScrollRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      const el = document.getElementById("edition-editor-section");
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "center",
        });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeTab, activeDetail]);

  const jumpToEditionEditor = () => {
    pendingEditionScrollRef.current = true;
    if (activeTab === "manage") {
      pendingEditionScrollRef.current = false;
      const el = document.getElementById("edition-editor-section");
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "center",
        });
      }
    } else {
      setActiveTab("manage");
    }
  };

  const handleApplyEditionHint = () => {
    const hint = activeDetail?.edition_hint;
    if (!hint) return;
    setEditionNumberDraft(hint.edition_number);
    setEditionTotalDraft(hint.edition_total != null ? String(hint.edition_total) : "");
    setEditionValidationError(null);
  };

  const parsedEditionDraft = useMemo(() => {
    const strippedNum = editionNumberDraft
      .trim()
      .replace(/^(?:(?:no|num)\.?\s*#?\s*|#\s*)/i, "")
      .trim();
    const rawTotal = editionTotalDraft.trim();
    let totalVal: number | null = null;
    if (rawTotal !== "") {
      if (/^[0-9]+$/.test(rawTotal)) {
        const parsed = Number.parseInt(rawTotal, 10);
        if (parsed >= 1 && parsed <= 1_000_000) {
          totalVal = parsed;
        }
      }
    }
    const numValid =
      strippedNum === "" ||
      (!strippedNum.includes("/") &&
        strippedNum.length <= 24 &&
        (!/^[0-9]+$/.test(strippedNum) || Number.parseInt(strippedNum, 10) >= 1));
    const totalValid = rawTotal === "" || totalVal !== null;
    const rangeValid =
      strippedNum === "" ||
      totalVal === null ||
      !/^[0-9]+$/.test(strippedNum) ||
      Number.parseInt(strippedNum, 10) <= totalVal;
    const stamp =
      numValid && totalValid && rangeValid && (strippedNum !== "" || totalVal !== null)
        ? formatEditionStamp({
            edition_number: strippedNum || null,
            edition_total: totalVal,
          })
        : null;
    return { strippedNum, rawTotal, totalVal, stamp };
  }, [editionNumberDraft, editionTotalDraft]);

  const handleSaveEdition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDetail) return;
    const { strippedNum, rawTotal, totalVal } = parsedEditionDraft;
    if (strippedNum.includes("/")) {
      setEditionValidationError("Enter copy number only and use Edition Size for the total run.");
      return;
    }
    if (strippedNum.length > 24) {
      setEditionValidationError("Copy number must be 24 characters or fewer.");
      return;
    }
    if (strippedNum !== "" && /^[0-9]+$/.test(strippedNum) && Number.parseInt(strippedNum, 10) < 1) {
      setEditionValidationError("Copy number must be at least 1.");
      return;
    }
    if (rawTotal !== "" && totalVal === null) {
      setEditionValidationError("Edition size must be a whole number between 1 and 1,000,000.");
      return;
    }
    if (!strippedNum && totalVal === null) {
      setEditionValidationError("Enter a copy number or edition size.");
      return;
    }
    if (
      strippedNum !== "" &&
      totalVal !== null &&
      /^[0-9]+$/.test(strippedNum) &&
      Number.parseInt(strippedNum, 10) > totalVal
    ) {
      setEditionValidationError("Copy number cannot exceed edition size.");
      return;
    }

    setSavingEdition(true);
    setEditionValidationError(null);
    setError(null);
    try {
      const res = await api.upsertReleaseEdition(activeDetail.release_id, {
        edition_number: strippedNum || null,
        edition_total: totalVal,
        edition_note: editionNoteDraft.trim() || null,
      });
      setDetail((cur) =>
        cur && cur.release_id === activeDetail.release_id
          ? { ...cur, edition: res.edition, edition_hint: null }
          : cur,
      );
      setEditionNumberDraft(res.edition?.edition_number ?? "");
      setEditionTotalDraft(
        res.edition?.edition_total != null ? String(res.edition.edition_total) : "",
      );
      setEditionNoteDraft(res.edition?.edition_note ?? "");
      onChanged();
      showToast("Edition saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save edition");
    } finally {
      setSavingEdition(false);
    }
  };

  const handleClearEdition = async () => {
    if (!activeDetail) return;
    setSavingEdition(true);
    setEditionValidationError(null);
    setError(null);
    try {
      await api.deleteReleaseEdition(activeDetail.release_id);
      setDetail((cur) =>
        cur && cur.release_id === activeDetail.release_id ? { ...cur, edition: null } : cur,
      );
      setEditionNumberDraft("");
      setEditionTotalDraft("");
      setEditionNoteDraft("");
      onChanged();
      showToast("Edition cleared");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear edition");
    } finally {
      setSavingEdition(false);
      setConfirmClearEdition(false);
    }
  };

  const handleDeleteRelease = async () => {
    if (!activeDetail) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteRelease(activeDetail.release_id, deleteAlsoPurchase);
      setConfirmDelete(false);
      onChanged();
      onBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete release");
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const receiptsCount = activeDetail
    ? (activeDetail.receipts ?? []).length
    : (heroItem?.receipt_count ?? 0);
  const {
    containerRef: detailTabPillRef,
    setItemRef: setDetailTabItemRef,
    pill: detailTabPill,
  } = useSlidingPill<"overview" | "manage">(activeTab, [receiptsCount, Boolean(heroItem?.purchase)]);

  const contentExitClass = isClosing ? "release-exit-content" : "";
  const pageExitClass = isClosing && closeKind === "fade" ? "release-exit-page" : "";
  const siblingExitClass =
    siblingExitDir === "next"
      ? "release-exit-sibling-next"
      : siblingExitDir === "prev"
        ? "release-exit-sibling-prev"
        : "";
  const metaAnimClass =
    contentExitClass ||
    siblingExitClass ||
    (enterMode === "morph"
      ? "release-enter-meta"
      : enterMode === "slide-next"
        ? "release-enter-next"
        : enterMode === "slide-prev"
          ? "release-enter-prev"
          : enterMode === "soft"
            ? "release-enter-soft"
            : "");
  const bodyAnimClass =
    contentExitClass ||
    siblingExitClass ||
    (enterMode === "morph"
      ? "release-enter-body"
      : enterMode === "slide-next"
        ? "release-enter-next"
        : enterMode === "slide-prev"
          ? "release-enter-prev"
          : enterMode === "soft"
            ? "release-enter-soft"
            : "");

  const dividerAnimClass =
    isClosing || siblingExitDir !== null
      ? "gatefold-divider-exit"
      : enterMode === "morph"
        ? "gatefold-divider-enter-morph"
        : enterMode !== "none"
          ? "gatefold-divider-enter-soft"
          : "";

  const handleDraftPressingChange = useCallback(
    (draft: PressingOverrideRecord | null) => {
      setDraftPressingOverride(draft);
      if (!draft) {
        onPressingDraftChange?.(false);
      }
      if (draft) {
        setDiscSelection((cur) =>
          cur.releaseId === releaseId && cur.idx >= draft.discs.length
            ? { releaseId, idx: -1 }
            : cur,
        );
      }
    },
    [releaseId, onPressingDraftChange],
  );

  const handleSaveDraftPressing = useCallback(async (): Promise<boolean> => {
    if (!activeDetail || !activeDraftPressing) return true;
    setError(null);
    const { sanitizePressingDiscsForSave } = await import("../components/PressingOverrideEditor");
    const cleanDiscs = sanitizePressingDiscsForSave(activeDraftPressing.discs);
    if (isSandbox) {
      const record: PressingOverrideRecord = {
        release_id: activeDetail.release_id,
        packaging: activeDraftPressing.packaging,
        discs: cleanDiscs,
        updated_at: new Date().toISOString(),
      };
      persistSandboxPatch({ pressing_override: record });
      setDraftPressingOverride(null);
      showToast("Sandbox pressing saved");
      return true;
    }
    try {
      const res = await api.upsertPressingOverride(activeDetail.release_id, {
        packaging: activeDraftPressing.packaging,
        discs: cleanDiscs,
      });
      if (res.override) {
        setDetail((cur) =>
          cur && cur.release_id === activeDetail.release_id
            ? { ...cur, pressing_override: res.override }
            : cur,
        );
      }
      setDraftPressingOverride(null);
      onChanged();
      showToast("Pressing override saved");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save pressing override");
      return false;
    }
  }, [activeDetail, activeDraftPressing, isSandbox, persistSandboxPatch, onChanged, showToast]);

  const inputCls =
    "mt-1 w-full rounded-[2px] border border-[rgba(242,236,225,0.16)] bg-[#15120f]/90 px-2.5 py-2 text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none";

  const coverSrc = heroItem ? heroItem.cover_image || heroItem.thumb : null;

  const renderDiscSwatchDot = (disc: (typeof pressing.discs)[number]) => (
    <span
      aria-hidden="true"
      className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white/25"
      style={{
        background:
          disc.finish === "split"
            ? `linear-gradient(135deg, ${disc.base} 50%, ${disc.secondary} 50%)`
            : disc.finish === "liquid"
              ? `linear-gradient(180deg, ${disc.base} 42%, ${disc.secondary} 52%)`
              : disc.finish === "picture"
                ? `radial-gradient(circle, #181614 26%, var(--detail-accent) 62%, ${disc.base} 100%)`
                : disc.base,
      }}
    />
  );

  const discSwitcherRefs = useRef<Partial<Record<"inline" | "focused-mobile" | "focused-desktop", HTMLDivElement | null>>>({});
  const prevSwitcherStateRef = useRef<{ releaseId: number; showAllTracks: boolean }>({
    releaseId,
    showAllTracks,
  });

  useEffect(() => {
    const prev = prevSwitcherStateRef.current;
    prevSwitcherStateRef.current = { releaseId, showAllTracks };
    if (pressing.discs.length <= 1) return;
    for (const container of Object.values(discSwitcherRefs.current)) {
      if (!container || !container.isConnected) continue;
      if (showAllTracks) {
        if (prev.releaseId !== releaseId || !prev.showAllTracks) {
          container.scrollLeft = 0;
        }
        continue;
      }
      if (prev.releaseId !== releaseId) {
        container.scrollLeft = 0;
        continue;
      }
      if (container.scrollWidth <= container.clientWidth) continue;
      const btn = container.querySelector<HTMLElement>(`[data-tracklist-lp="${shownDiscIdx}"]`);
      if (!btn) continue;
      const cRect = container.getBoundingClientRect();
      const bRect = btn.getBoundingClientRect();
      if (cRect.width <= 0) continue;
      if (bRect.left < cRect.left) {
        container.scrollLeft = Math.max(0, container.scrollLeft + (bRect.left - cRect.left) - 12);
      } else if (bRect.right > cRect.right) {
        container.scrollLeft += bRect.right - cRect.right + 12;
      }
    }
  }, [shownDiscIdx, showAllTracks, activeDiscIdx, pressing.discs.length, releaseId]);

  const renderDiscSwitcher = (
    mode: "inline" | "focused",
    slot: "inline" | "focused-mobile" | "focused-desktop" = mode === "inline" ? "inline" : "focused-desktop",
  ) => {
    if (pressing.discs.length <= 1) return null;
    if (mode === "inline" && discSides.length === 0) return null;
    const isFocusedSwitcher = mode === "focused";
    return (
      <div
        key={`disc-switcher-${slot}-${releaseId}`}
        ref={(el) => {
          discSwitcherRefs.current[slot] = el;
        }}
        role="group"
        aria-label={isFocusedSwitcher ? "Switch active disc" : "Filter tracklist by disc"}
        className={`flex items-center overflow-x-auto pb-0.5 ${
          isFocusedSwitcher ? "gap-1" : "gap-1.5"
        }`}
      >
        {pressing.discs.map((disc, idx) => {
          const selected = !showAllTracks && shownDiscIdx === idx;
          const isLoadedPlaying = playingDiscIdx === idx;
          const isSpinningPlaying = isLoadedPlaying && previewAudio.isPlaying;
          return (
            <button
              key={`lp-pill-${mode}-${releaseId}-${idx}`}
              type="button"
              aria-pressed={selected}
              data-tracklist-lp={idx}
              data-tracklist-lp-playing={
                isSpinningPlaying ? "playing" : isLoadedPlaying ? "paused" : undefined
              }
              onClick={() => handleSelectDisc(idx)}
              style={
                selected
                  ? {
                      borderColor: "var(--detail-accent)",
                      backgroundColor:
                        "color-mix(in srgb, var(--detail-accent) 20%, transparent)",
                    }
                  : isLoadedPlaying
                    ? {
                        borderColor:
                          "color-mix(in srgb, var(--detail-accent) 55%, transparent)",
                        backgroundColor:
                          "color-mix(in srgb, var(--detail-accent) 10%, transparent)",
                      }
                    : undefined
              }
              className={`inline-flex shrink-0 items-center rounded-[2px] border font-mono uppercase tracking-[0.06em] transition ${
                isFocusedSwitcher
                  ? "gap-1 px-1.5 py-1 text-[9.5px]"
                  : "gap-1.5 px-2 py-1 text-[9.8px]"
              } ${
                selected || isLoadedPlaying
                  ? "text-[#f6f1e8]"
                  : "border-[rgba(246,241,232,0.16)] bg-[rgba(15,12,10,0.28)] text-[rgba(246,241,232,0.72)] hover:border-[rgba(246,241,232,0.34)] hover:text-[#f6f1e8]"
              }`}
            >
              {!pressing.hasDisc ? null : isLoadedPlaying ? (
                <span
                  className={`${disc.finish === "liquid" ? "" : "now-playing-mini-spin "}h-3.5 w-3.5 shrink-0 overflow-hidden rounded-full ring-1 ring-[var(--detail-accent)] [&_svg]:block [&_svg]:h-full [&_svg]:w-full`}
                  data-spin-state={isSpinningPlaying ? "running" : "paused"}
                >
                  <VinylDiscSvg
                    disc={disc}
                    uid={`switcher-${mode}-${releaseId}-${idx}`}
                    patternSeed={`${releaseId}-${idx}`}
                    coverSrc={coverSrc}
                    mini
                    liveLiquid
                    miniSpinState={isSpinningPlaying ? "running" : "paused"}
                  />
                </span>
              ) : (
                renderDiscSwatchDot(disc)
              )}
              <span>{discName(pressing, idx)}</span>
            </button>
          );
        })}
        {discSides.length > 0 && (
          <button
            type="button"
            aria-pressed={showAllTracks}
            onClick={() => {
              if (isFocusedSwitcher) {
                captureMobileStackSnapshot();
              }
              setShowAllTracks(true);
            }}
            style={
              showAllTracks
                ? {
                    borderColor: "var(--detail-accent)",
                    backgroundColor:
                      "color-mix(in srgb, var(--detail-accent) 20%, transparent)",
                  }
                : undefined
            }
            className={`inline-flex shrink-0 items-center rounded-[2px] border font-mono uppercase tracking-[0.06em] transition ${
              isFocusedSwitcher ? "px-1.5 py-1 text-[9.5px]" : "px-2 py-1 text-[9.8px]"
            } ${
              showAllTracks
                ? "text-[#f6f1e8]"
                : "border-[rgba(246,241,232,0.16)] bg-[rgba(15,12,10,0.28)] text-[rgba(246,241,232,0.72)] hover:border-[rgba(246,241,232,0.34)] hover:text-[#f6f1e8]"
            }`}
          >
            All
          </button>
        )}
      </div>
    );
  };

  const renderListenLinks = () =>
    activeDetail ? (
      <>
        {activeDetail.external_listen_url && (
          <a
            href={activeDetail.external_listen_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-[2px] border border-[rgba(246,241,232,0.2)] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.78)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
          >
            <span>Listen on {activeDetail.external_listen_label || "External"}</span>
            <ExternalLink className="h-2.5 w-2.5" />
          </a>
        )}
        <PlexListenLink webUrl={activeDetail.plex_url} appUrl={activeDetail.plex_app_url} />
      </>
    ) : null;
  const hasListenLinks = Boolean(activeDetail?.external_listen_url || activeDetail?.plex_url);

  const renderTracklistBody = () => {
    if (!activeDetail) return null;
    if (discSides.length > 0 && shownDisc && !showAllTracks && activeSides.length === 0) {
      return (
        <p className="py-4 text-xs text-[rgba(246,241,232,0.56)]">
          No tracks mapped to {discName(pressing, shownDiscIdx)}.{" "}
          <button
            type="button"
            onClick={() => setShowAllTracks(true)}
            className="text-[var(--detail-accent)] hover:underline"
          >
            Show full tracklist
          </button>
        </p>
      );
    }

    const showUnmappedDiscNote =
      isDiscFocused &&
      discSides.length === 0 &&
      pressing.discs.length > 1 &&
      activeDetail.tracklist.length > 0;

    return (
      <>
        {showUnmappedDiscNote && (
          <p className="mb-2 font-mono text-[10px] tracking-[0.04em] text-[rgba(246,241,232,0.56)]">
            Full tracklist · tracks aren&apos;t split by disc
          </p>
        )}
        <TracklistView
          mode={activeSides.length > 0 ? "sides" : "flat"}
          keyScope={releaseId}
          sides={activeSides}
          tracklist={activeDetail.tracklist}
          preview={previewAudio}
          onTrackPlay={handleTrackPlay}
          emptyText="No tracklist metadata synced yet."
        />
      </>
    );
  };

  const backdropSlot =
    typeof document !== "undefined"
      ? document.querySelector<HTMLElement>('[data-testid="detail-backdrop-slot"]')
      : null;

  const backdropNodes = (
    <>
      {/* Solid dark scrim behind expanding album-world bloom */}
      <div
        aria-hidden="true"
        className={`detail-scrim pointer-events-none fixed inset-0 z-0 bg-[#15120f] transition-opacity ${
          isClosing
            ? "duration-[360ms] ease-out opacity-0"
            : gradientVisible
              ? "duration-[320ms] ease-out opacity-100"
              : "duration-[200ms] ease-out opacity-0"
        }`}
      />
      {/* Seamless 4-layer album-world bloom (inset: 0 opacity-only avoids oversized GPU VRAM backing store) */}
      <div
        ref={ambientRef}
        data-testid="release-hero-gradient"
        aria-hidden="true"
        className={`detail-ambient z-[1] transition-opacity ${
          isClosing
            ? "duration-[480ms] [transition-timing-function:cubic-bezier(0.45,0,0.55,1)] opacity-0"
            : siblingExitDir !== null
              ? "opacity-45 [transition-timing-function:cubic-bezier(0.4,0,0.2,1)]"
              : gradientVisible
                ? "opacity-100 [transition-timing-function:cubic-bezier(0.37,0,0.2,1)]"
                : "opacity-0"
        }`}
        style={{
          ...heroGradientStyle,
          transitionDuration: isClosing
            ? `${phys.closeMs + 140}ms`
            : siblingExitDir !== null
              ? "240ms"
              : `${phys.bgMs}ms`,
        }}
      />
    </>
  );

  return (
    <OverlayHostProvider active={!isClosing}>
    <div
      ref={pageRootRef}
      data-mobile-sheet-open={sheetOpen ? "true" : undefined}
      className="relative min-h-full overflow-x-clip"
      style={{ ["--detail-accent" as string]: accentColor, ...packagingThemeVars }}
    >
      {backdropSlot ? createPortal(backdropNodes, backdropSlot) : backdropNodes}

      <div
        className={`relative z-10 mx-auto flex min-h-full w-full max-w-[1260px] flex-col ${
          studioOpen ? "lg:pr-[420px] xl:pr-[476px]" : ""
        } ${
          sheetOpen ? "min-h-0 flex-1" : ""
        } ${
          chromeCollapsed
            ? studioOpen
              ? "px-3 pt-[calc(20px+env(safe-area-inset-top,0px))] pb-[59dvh] sm:px-8 sm:pt-6 lg:pb-14"
              : "px-3 pt-[calc(20px+env(safe-area-inset-top,0px))] pb-[calc(14px+env(safe-area-inset-bottom,0px))] sm:px-8 sm:pt-6 lg:pb-14"
            : studioOpen
              ? "px-4 pb-[59dvh] pt-4 sm:px-8 sm:pt-6 lg:pb-14"
              : sheetOpen
                ? "px-4 pb-5 pt-4 sm:px-8 sm:pt-6 lg:pb-14"
                : "px-4 pb-14 pt-4 sm:px-8 sm:pt-6"
        } ${pageExitClass}`}
      >
        {/* Editorial Top Action Bar (stays stationary across sibling switches, collapses in disc-focus mode) */}
        <div
          data-testid="detail-top-bar-shell"
          data-collapsed={chromeCollapsed ? "true" : "false"}
          className="focus-chrome-collapse"
        >
          <div className="collapse-inner">
            <div
              aria-hidden={chromeCollapsed || undefined}
              className={`flex flex-wrap items-center justify-between gap-3 pb-4 ${
                contentExitClass || (enterMode === "morph" ? "release-enter-meta" : "")
              }`}
            >
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onBack}
                  className="inline-flex items-center gap-1.5 border-b border-transparent py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.74)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to {backLabel}
                </button>
                <span className="font-mono text-[10px] tracking-[0.06em] text-[rgba(246,241,232,0.48)]">
                  #{releaseId}
                </span>
                {isSandbox && (
                  <span
                    data-testid="sandbox-detail-badge"
                    className="rounded-[2px] border border-[#d6a054]/55 bg-[#d6a054]/15 px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#d6a054]"
                  >
                    Sandbox · Local Only
                  </span>
                )}
                {toast && (
                  <span className="inline-flex items-center gap-1 rounded-[2px] border border-[#85c299]/35 bg-[#85c299]/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#85c299]">
                    <Check className="h-3 w-3" />
                    {toast}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {showNav && (
                  <div className="inline-flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] text-[rgba(246,241,232,0.62)] tabular-nums">
                    <button
                      type="button"
                      aria-label="Previous release"
                      disabled={prevReleaseId === null || siblingExitDir !== null || isClosing}
                      onClick={() => prevReleaseId !== null && navigateSibling(prevReleaseId, "prev")}
                      className="inline-flex items-center rounded-[2px] border border-[rgba(246,241,232,0.18)] px-1.5 py-1 text-[rgba(246,241,232,0.76)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8] disabled:opacity-30"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span>
                      {navIndex + 1} / {navReleaseIds.length}
                    </span>
                    <button
                      type="button"
                      aria-label="Next release"
                      disabled={nextReleaseId === null || siblingExitDir !== null || isClosing}
                      onClick={() => nextReleaseId !== null && navigateSibling(nextReleaseId, "next")}
                      className="inline-flex items-center rounded-[2px] border border-[rgba(246,241,232,0.18)] px-1.5 py-1 text-[rgba(246,241,232,0.76)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8] disabled:opacity-30"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Random spin"
                      title="Spin another random record"
                      disabled={navReleaseIds.length <= 1 || siblingExitDir !== null || isClosing}
                      onClick={handleRandomSibling}
                      className="inline-flex items-center rounded-[2px] border border-[rgba(246,241,232,0.18)] px-1.5 py-1 text-[rgba(246,241,232,0.76)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8] active:scale-[0.97] disabled:opacity-30"
                    >
                      <Shuffle className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                {isSandbox && onRemoveSandboxItem && (
                  <button
                    type="button"
                    onClick={() => onRemoveSandboxItem(releaseId)}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-[#d98276]/45 bg-[#d98276]/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f0b4ab] transition hover:bg-[#d98276]/20"
                  >
                    <Trash2 className="h-3 w-3" />
                    Remove Mock
                  </button>
                )}
                {heroItem && !isSandbox && <DiscogsLinksMenu releaseId={heroItem.release_id} variant="subtle" />}
                {heroWebsite && !isSandbox && (
                  <a
                    href={heroWebsite.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`${heroWebsite.artist} official website`}
                    title={`${heroWebsite.artist} official website`}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-[rgba(246,241,232,0.18)] px-2 py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.82)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
                  >
                    Website <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>

        {error && !studioOpen && (
          <div
            role="alert"
            className="mb-4 rounded-[2px] border border-[#d98276]/45 bg-[#d98276]/15 px-4 py-3 text-xs text-[#f6f1e8]"
          >
            {error}
          </div>
        )}

        {!heroItem && loading && (
          <div className="py-28 text-center font-serif italic text-base text-[rgba(246,241,232,0.68)]">
            Loading record…
          </div>
        )}

        {heroItem && (
          <div
            className={
              sheetOpen
                ? studioOpen
                  ? "flex min-h-0 w-full min-w-0 flex-1 flex-col items-center justify-center gap-5 lg:justify-start"
                  : "flex min-h-0 w-full min-w-0 flex-1 flex-col items-center justify-center gap-5 lg:grid lg:grid-cols-[47%_53%] lg:items-stretch lg:justify-start lg:gap-0"
                : studioOpen
                  ? "grid flex-1 grid-cols-1 gap-6"
                  : "grid flex-1 grid-cols-1 gap-8 lg:grid-cols-[47%_53%] lg:gap-0"
            }
          >
            {/* LEFT GATEFOLD: Multi-LP Spinning Disc Stage + Swatch Chips */}
            <div
              ref={stageColumnRef}
              className={`relative z-[2] flex flex-col items-center justify-start ${
                studioOpen
                  ? sheetOpen
                    ? "shrink-0 gap-0 pt-0 lg:gap-3"
                    : "gap-4 pt-2"
                  : sheetOpen
                    ? "shrink-0 gap-0 pt-0 lg:sticky lg:top-8 lg:self-start lg:gap-5 lg:pr-8 lg:pt-12"
                    : "gap-5 pt-4 lg:sticky lg:top-8 lg:self-start lg:pr-8 lg:pt-12"
              }`}
            >
              <VinylStage
                ref={vinylStageRef}
                releaseId={releaseId}
                title={heroItem.title}
                coverSrc={heroItem.cover_image || heroItem.thumb}
                onCoverSettled={setSettledCoverSrc}
                backCoverSrc={activeDetail?.back_cover_image ?? null}
                gatefoldSrc={activeDetail?.gatefold_image}
                gatefoldCenterSrc={activeDetail?.gatefold_center_image}
                gatefoldRightSrc={activeDetail?.gatefold_right_image}
                gatefoldPanels={activeDetail?.gatefold_panels}
                innerSleeves={activeDetail?.inner_sleeves}
                pressing={stagePressing}
                activeDiscIdx={activeDiscIdx}
                activeDiscFace={discFace}
                playingDiscIdx={playingDiscIdx}
                playingDiscFace={playingDiscFace}
                discSides={discSides}
                onSelectDisc={handleSelectDisc}
                onFlipDisc={handleFlipDisc}
                flipDiscDisabled={isFocusedDiscPlaying}
                heroCoverRef={heroCoverRef}
                enterDelayMs={
                  enterMode === "morph" || enterMode === "slide-next" || enterMode === "slide-prev"
                    ? 0
                    : 80
                }
                skipFanEnter={enterMode === "none"}
                holdForFlight={coverFlightActive}
                isClosing={isClosing || siblingExitDir !== null}
                animateMetaClass={metaAnimClass}
                focusedMode={sheetOpen}
                isPlayingPreview={previewAudio.isPlaying}
                suppressHint={studioOpen}
                onPortalFlightChange={handlePortalFlightChange}
              />

              <div
                data-testid="stage-cover-actions"
                data-collapsed={hideOverviewForFocus ? "true" : "false"}
                className="mobile-focus-collapse"
              >
                <div className="collapse-inner">
                  {(() => {
                    const matchedLabel =
                      !isSandbox &&
                      heroItem.cover_audit?.status !== "flagged" &&
                      Boolean(activeDetail?.media_art_ai_model)
                        ? describeAiMatchedMediaArt(activeDetail)
                        : null;
                    const hasActiveAiMatch = Boolean(matchedLabel);
                    return (
                      <>
                        <div
                          aria-hidden={hideOverviewForFocus || undefined}
                          className={`flex flex-wrap items-center justify-center gap-2 ${metaAnimClass}`}
                        >
                          <button
                            type="button"
                            data-testid="open-pressing-studio-button"
                            disabled={!activeDetail}
                            onClick={() => {
                              const defaultTab: PressingStudioTab =
                                !pressing.hasDisc &&
                                pressing.unit !== "Cassette" &&
                                !activeDetail?.pressing_override
                                  ? "sleeve"
                                  : "discs";
                              setStudioTab(defaultTab);
                              setStudioOpenWithFlip(true);
                            }}
                            className={`inline-flex items-center gap-1.5 rounded-[2px] border px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.09em] transition disabled:cursor-not-allowed disabled:opacity-45 ${
                              studioOpen
                                ? "border-[#d6a054] bg-[#d6a054] text-[#161310]"
                                : "border-[#d6a054]/50 bg-[rgba(15,12,10,0.42)] text-[#e6c38d] hover:border-[#d6a054] hover:bg-[#d6a054]/15 hover:text-[#f6f1e8]"
                            }`}
                          >
                            <Sparkles className="h-3 w-3" />
                            Release Studio
                          </button>
                          {activeDraftPressing && !studioOpen && (
                            <span
                              data-testid="stage-draft-pill"
                              className="rounded-[2px] border border-[#85c299]/45 bg-[#85c299]/15 px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[#85c299]"
                            >
                              Draft
                            </span>
                          )}
                          {!isSandbox &&
                            (heroItem.cover_audit?.status === "flagged" ? (
                              <span
                                data-testid="stage-status-pill"
                                className="rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/15 px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[#d6a054]"
                              >
                                Flagged cover
                              </span>
                            ) : !hasActiveAiMatch &&
                              (heroItem.pressing_override ||
                                (heroItem.cover_source && heroItem.cover_source !== "discogs")) ? (
                              <span
                                data-testid="stage-status-pill"
                                className="rounded-[2px] border border-[#85c299]/40 bg-[#85c299]/15 px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[#85c299]"
                              >
                                Custom
                              </span>
                            ) : null)}
                        </div>
                        {hasActiveAiMatch && matchedLabel && activeDetail?.media_art_ai_model && (
                          <div
                            data-testid="stage-media-art-ai-badge"
                            aria-hidden={hideOverviewForFocus || undefined}
                            title={`${matchedLabel} matched from Discogs photos by ${activeDetail.media_art_ai_model} — adjust in Release Studio`}
                            className={`mt-1.5 flex items-center justify-center gap-1.5 font-mono text-[9.5px] tracking-[0.04em] text-[rgba(246,241,232,0.55)] ${metaAnimClass}`}
                          >
                            <Sparkles
                              aria-hidden="true"
                              className="h-2.5 w-2.5 shrink-0 text-[#d6a054]/75"
                            />
                            <span>
                              {matchedLabel} via AI ·{" "}
                              {formatShortModelLabel(
                                activeDetail.media_art_ai_model,
                                mediaArtStatus?.available_models,
                              )}
                            </span>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            </div>

            {/* Mobile / portrait-tablet coupled tracklist card directly beneath the foreground vinyl */}
            {sheetOpen && activeDetail && shownDisc && !studioOpen && (
              <div
                ref={mobileSheetRef}
                role="region"
                aria-label="Focused disc tracklist"
                data-testid="mobile-disc-tracklist-sheet"
                style={
                  {
                    ...mobileSheetGradientStyle,
                    "--focused-stage-clear": `${focusedStageClearPx}px`,
                  } as CSSProperties
                }
                className="mobile-disc-sheet mobile-sheet-enter relative z-[1] flex min-h-0 w-full max-w-[560px] flex-initial flex-col overflow-hidden rounded-[4px] border border-[rgba(246,241,232,0.14)] border-t-2 border-t-[var(--detail-accent)] bg-[#15120f] shadow-[0_18px_40px_rgba(0,0,0,0.52)] lg:hidden"
              >
                <div className="shrink-0 space-y-2 border-b border-[rgba(246,241,232,0.12)] px-3.5 pb-2.5 pt-2.5">
                  {pressing.discs.length <= 1 ? (
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <div className="h-7 w-7 shrink-0 overflow-hidden rounded-full ring-1 ring-white/20">
                          <VinylDiscSvg
                            disc={shownDisc}
                            uid={`${releaseId}-${shownDiscIdx}-sheet`}
                            patternSeed={`${releaseId}-${shownDiscIdx}`}
                            coverSrc={coverSrc}
                            isBackFace={discFace === "back"}
                            liveLiquid
                            mini
                          />
                        </div>
                        <div className="min-w-0 flex-1 overflow-hidden">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[9.5px] leading-tight uppercase tracking-[0.06em] text-[var(--detail-accent)]">
                            <span className="shrink-0">{discName(pressing, shownDiscIdx)}</span>
                            {shownSidesLabel && (
                              <span className="shrink-0">· Side {shownSidesLabel}</span>
                            )}
                            {shownDisc?.singleSided && (
                              <span className="shrink-0 rounded-[2px] border border-[rgba(246,241,232,0.22)] bg-[rgba(246,241,232,0.06)] px-1 py-px text-[8px] leading-none text-[rgba(246,241,232,0.72)]">
                                Single-sided
                              </span>
                            )}
                          </div>
                          <div className="truncate font-serif text-[14.5px] leading-tight text-[#f6f1e8]">
                            {shownDisc.label}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <div className="h-7 w-7 shrink-0 overflow-hidden rounded-full ring-1 ring-white/20">
                            <VinylDiscSvg
                              disc={shownDisc}
                              uid={`${releaseId}-${shownDiscIdx}-sheet`}
                              patternSeed={`${releaseId}-${shownDiscIdx}`}
                              coverSrc={coverSrc}
                              isBackFace={discFace === "back"}
                              liveLiquid
                              mini
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            {showAllTracks ? (
                              <>
                                <div className="flex min-w-0 items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[var(--detail-accent)]">
                                  <span className="shrink-0">{allDiscsLabel(pressing)}</span>
                                  <span className="truncate normal-case tracking-[0.01em] text-[rgba(246,241,232,0.56)]">
                                    · Inspecting {discName(pressing, shownDiscIdx)}
                                  </span>
                                </div>
                                <div className="truncate font-serif text-[15px] leading-tight text-[#f6f1e8]">
                                  {heroItem?.title ?? activeDetail.title}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[9.5px] leading-tight uppercase tracking-[0.07em] text-[var(--detail-accent)]">
                                  <span className="shrink-0">{discName(pressing, shownDiscIdx)}</span>
                                  {shownSidesLabel && (
                                    <span className="shrink-0">· Side {shownSidesLabel}</span>
                                  )}
                                  {shownDisc?.singleSided && (
                                    <span className="shrink-0 rounded-[2px] border border-[rgba(246,241,232,0.22)] bg-[rgba(246,241,232,0.06)] px-1 py-px text-[8px] leading-none text-[rgba(246,241,232,0.72)]">
                                      Single-sided
                                    </span>
                                  )}
                                  <span className="truncate normal-case tracking-[0.01em] text-[rgba(246,241,232,0.56)]">
                                    · {heroItem?.title ?? activeDetail.title}
                                  </span>
                                </div>
                                <div className="truncate font-serif text-[15px] leading-tight text-[#f6f1e8]">
                                  {shownDisc.label}
                                </div>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="min-w-0">{renderDiscSwitcher("focused", "focused-mobile")}</div>
                    </>
                  )}
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-4 pt-2.5">
                  {renderTracklistBody()}
                </div>
              </div>
            )}

            {/* RIGHT GATEFOLD: Editorial Metadata, Tracklist & Ledger */}
            <div
              ref={rightGatefoldRef}
              className={
                studioOpen
                  ? hideOverviewForFocus
                    ? "hidden lg:relative lg:flex lg:w-full lg:flex-col lg:border-t lg:border-[rgba(246,241,232,0.12)] lg:pt-5"
                    : "relative flex flex-col border-t border-[rgba(246,241,232,0.12)] pt-6"
                  : hideOverviewForFocus
                    ? "hidden lg:relative lg:flex lg:flex-col lg:pl-12 lg:pt-6"
                    : "relative flex flex-col lg:pl-12 lg:pt-6"
              }
            >
              <span
                key={`divider-${releaseId}`}
                aria-hidden="true"
                data-testid="gatefold-divider"
                className={`gatefold-divider pointer-events-none absolute bottom-0 left-0 top-0 hidden w-px bg-[rgba(246,241,232,0.14)] ${
                  studioOpen ? "" : "lg:block"
                } ${dividerAnimClass}`}
              />
              {isDiscFocused && activeDetail && shownDisc && (
                <div
                  data-testid="disc-focus-panel"
                  className={`hidden lg:flex lg:flex-col lg:space-y-3.5 ${
                    contentExitClass || siblingExitClass || "disc-focus-enter"
                  }`}
                >
                  <div className="border-b border-[rgba(246,241,232,0.10)] pb-2.5">
                    <span className="block truncate font-serif text-sm italic text-[rgba(246,241,232,0.68)]">
                      {heroItem.title}
                    </span>
                  </div>

                  <div className="flex items-center gap-3.5">
                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full ring-1 ring-white/20">
                      <VinylDiscSvg
                        disc={shownDisc}
                        uid={`${releaseId}-${shownDiscIdx}-focus`}
                        patternSeed={`${releaseId}-${shownDiscIdx}`}
                        coverSrc={coverSrc}
                        isBackFace={discFace === "back"}
                        liveLiquid
                        mini
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      {showAllTracks && pressing.discs.length > 1 ? (
                        <>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[9.8px] uppercase tracking-[0.09em] text-[var(--detail-accent)]">
                            <span>{allDiscsLabel(pressing)}</span>
                            <span className="rounded-[2px] border border-[rgba(246,241,232,0.2)] bg-[rgba(15,12,10,0.28)] px-1.5 py-px text-[9px] text-[rgba(246,241,232,0.72)]">
                              Inspecting {discName(pressing, shownDiscIdx)}
                            </span>
                          </div>
                          <h2 className="truncate font-serif text-[26px] font-medium leading-tight text-[#f6f1e8]">
                            {heroItem.title}
                          </h2>
                        </>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[9.8px] uppercase tracking-[0.09em] text-[var(--detail-accent)]">
                            <span>
                              {discOfTotal(pressing, shownDiscIdx)}
                            </span>
                            {shownSidesLabel && (
                              <span
                                className="rounded-[2px] border px-1.5 py-px text-[9px]"
                                style={{
                                  borderColor:
                                    "color-mix(in srgb, var(--detail-accent) 40%, transparent)",
                                  backgroundColor:
                                    "color-mix(in srgb, var(--detail-accent) 15%, transparent)",
                                }}
                              >
                                Side {shownSidesLabel}
                              </span>
                            )}
                            {shownDisc?.singleSided && (
                              <span className="rounded-[2px] border border-[rgba(246,241,232,0.22)] bg-[rgba(246,241,232,0.06)] px-1.5 py-px text-[9px] text-[rgba(246,241,232,0.72)]">
                                Single-sided
                              </span>
                            )}
                          </div>
                          <h2 className="truncate font-serif text-[26px] font-medium leading-tight text-[#f6f1e8]">
                            {shownDisc.label}
                          </h2>
                        </>
                      )}
                    </div>
                  </div>

                  {renderDiscSwitcher("focused", "focused-desktop")}

                  {(hasAnyPreview || hasListenLinks) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {hasAnyPreview && (
                        <div className="mr-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[rgba(246,241,232,0.5)]">
                          {audioLabel}
                        </div>
                      )}
                      {renderListenLinks()}
                    </div>
                  )}

                  <div className="border-t border-[rgba(246,241,232,0.12)] pt-3">
                    {renderTracklistBody()}
                  </div>

                  <div className="flex items-center justify-between border-t border-[rgba(246,241,232,0.10)] pt-3 font-mono text-[10px] uppercase tracking-[0.07em]">
                    <button
                      type="button"
                      onClick={() => handleSelectDisc(-1)}
                      className="inline-flex items-center gap-1 text-[rgba(246,241,232,0.7)] transition hover:text-[#f6f1e8]"
                    >
                      <ArrowLeft className="h-3 w-3" />
                      Full Album Overview
                    </button>
                    {!isSandbox && (
                      <button
                        type="button"
                        onClick={() => {
                          autoFocusDoneForReleaseRef.current = releaseId;
                          setAutoFocusReleaseId(null);
                          setActiveTab("manage");
                        }}
                        className="text-[var(--detail-accent)] hover:underline"
                      >
                        Manage &amp; Ledger →
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className={hideOverviewForFocus ? "hidden" : isDiscFocused ? "lg:hidden" : ""}>
              <div
                key={`meta-${releaseId}`}
                data-testid="release-hero-meta"
                className={`space-y-3 ${metaAnimClass}`}
              >
                <div className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--detail-accent)]">
                  {pressing.label} · {formatDiscCount(pressing)}
                </div>

                <h1 className="font-serif text-[30px] font-medium leading-[1.08] tracking-[-0.015em] text-[#f6f1e8] sm:text-[38px]">
                  {heroItem.title}
                </h1>

                <p className="flex flex-wrap items-center gap-x-1 font-serif text-[17px] italic text-[rgba(246,241,232,0.74)]">
                  {(() => {
                    const cleanArtists = extractCleanArtists(heroItem.artists);
                    if (cleanArtists.length === 0) return "Unknown Artist";
                    return cleanArtists.map((artist, idx) => {
                      const isVarious =
                        artist.toLowerCase() === "various" ||
                        artist.toLowerCase() === "various artists";
                      return (
                        <span key={artist} className="inline-flex items-center">
                          {onFilterArtist && !isVarious ? (
                            <button
                              type="button"
                              onClick={() => onFilterArtist(artist)}
                              className="hover:text-[#f6f1e8] hover:underline"
                            >
                              {artist}
                            </button>
                          ) : (
                            <span>{artist}</span>
                          )}
                          {idx < cleanArtists.length - 1 && (
                            <span className="opacity-60">,</span>
                          )}
                        </span>
                      );
                    });
                  })()}
                  {heroItem.year ? (
                    <span className="opacity-70"> · {heroItem.year}</span>
                  ) : null}
                </p>

                {/* Inline Franchise Tag / Editor & Edition Stamp */}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {editingSeries && activeDetail ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSaveSeries(seriesDraftName.trim() || null, seriesDraftMedia);
                      }}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <datalist id="release-series-options">
                        {seriesOptions.map((name) => (
                          <option key={name} value={name} />
                        ))}
                      </datalist>
                      <input
                        type="text"
                        list="release-series-options"
                        value={seriesDraftName}
                        onChange={(e) => setSeriesDraftName(e.target.value)}
                        placeholder="e.g. Demon Slayer, NieR, Gundam"
                        aria-label="Franchise name"
                        className="w-56 rounded-[2px] border border-[rgba(246,241,232,0.22)] bg-[#15120f]/90 px-2.5 py-1.5 text-xs text-[#f6f1e8] placeholder:text-[#796d5e] focus:border-[var(--detail-accent)] focus:outline-none"
                      />
                      <select
                        aria-label="Franchise media type"
                        value={seriesDraftMedia}
                        onChange={(e) => setSeriesDraftMedia(e.target.value as SeriesMediaType)}
                        className="rounded-[2px] border border-[rgba(246,241,232,0.22)] bg-[#15120f]/90 px-2.5 py-1.5 text-xs text-[#f6f1e8] focus:border-[var(--detail-accent)] focus:outline-none"
                      >
                        <option value="anime">Anime</option>
                        <option value="game">Game</option>
                        <option value="movie">Movie</option>
                        <option value="tv">TV</option>
                        <option value="other">Other</option>
                      </select>
                      <button
                        type="submit"
                        disabled={savingSeries}
                        className="rounded-[2px] bg-[#d6a054] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#161310] disabled:opacity-50"
                      >
                        Save
                      </button>
                      {activeDetail.series && (
                        <button
                          type="button"
                          disabled={savingSeries}
                          onClick={() => handleSaveSeries(null, "other")}
                          className="rounded-[2px] border border-[#d98276]/45 px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[#d98276] disabled:opacity-50"
                        >
                          Clear
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={savingSeries}
                        onClick={() => {
                          setEditingSeries(false);
                          setSeriesDraftName(activeDetail.series?.name ?? "");
                          setSeriesDraftMedia(activeDetail.series?.media_type ?? "other");
                        }}
                        className="rounded-[2px] border border-[rgba(246,241,232,0.20)] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.72)]"
                      >
                        Cancel
                      </button>
                    </form>
                  ) : heroItem.series ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {onFilterSeries ? (
                        <button
                          type="button"
                          onClick={() => onFilterSeries(heroItem.series!.name)}
                          className="inline-flex items-center gap-2 rounded-[2px] border border-[rgba(246,241,232,0.20)] bg-[rgba(15,12,10,0.3)] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f6f1e8] transition hover:border-[var(--detail-accent)]"
                        >
                          <span>Franchise: {heroItem.series.name}</span>
                          <span className="text-[var(--detail-accent)]">
                            {mediaTypeLabel(heroItem.series.media_type)}
                          </span>
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-2 rounded-[2px] border border-[rgba(246,241,232,0.20)] bg-[rgba(15,12,10,0.3)] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f6f1e8]">
                          <span>Franchise: {heroItem.series.name}</span>
                          <span className="text-[var(--detail-accent)]">
                            {mediaTypeLabel(heroItem.series.media_type)}
                          </span>
                        </span>
                      )}
                      {!isSandbox && (
                        <button
                          type="button"
                          aria-label="Edit franchise"
                          disabled={!activeDetail}
                          onClick={() => {
                            setSeriesDraftName(heroItem.series?.name ?? "");
                            setSeriesDraftMedia(heroItem.series?.media_type ?? "other");
                            setEditingSeries(true);
                          }}
                          className="rounded-[2px] border border-[rgba(246,241,232,0.16)] p-1 text-[rgba(246,241,232,0.65)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8] disabled:opacity-40"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  ) : !isSandbox ? (
                    <button
                      type="button"
                      disabled={!activeDetail}
                      onClick={() => {
                        setSeriesDraftName("");
                        setSeriesDraftMedia("other");
                        setEditingSeries(true);
                      }}
                      className="rounded-[2px] border border-dashed border-[rgba(246,241,232,0.24)] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.7)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8] disabled:opacity-40"
                    >
                      + Add Franchise
                    </button>
                  ) : null}

                  {formatEditionStamp(heroItem.edition) ? (
                    isSandbox ? (
                      <span
                        data-testid="release-edition-badge"
                        className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2.5 py-1 font-mono text-[10px] tracking-[0.06em] text-[#f6f1e8] tabular-nums"
                      >
                        <span className="uppercase tracking-[0.08em] text-[#d6a054]">Edition</span>
                        <span>{formatEditionStamp(heroItem.edition)}</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        data-testid="release-edition-badge"
                        title="Edit numbered edition"
                        onClick={jumpToEditionEditor}
                        className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2.5 py-1 font-mono text-[10px] tracking-[0.06em] text-[#f6f1e8] transition hover:border-[#d6a054] tabular-nums"
                      >
                        <span className="uppercase tracking-[0.08em] text-[#d6a054]">Edition</span>
                        <span>{formatEditionStamp(heroItem.edition)}</span>
                      </button>
                    )
                  ) : !isSandbox &&
                    activeDetail &&
                    (isDiscogsNumberedFormat(heroItem.formats) || activeDetail.edition_hint) ? (
                    <button
                      type="button"
                      data-testid="release-edition-add-btn"
                      onClick={jumpToEditionEditor}
                      className="rounded-[2px] border border-dashed border-[#d6a054]/40 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] text-[#d6a054] transition hover:border-[#d6a054] hover:bg-[#d6a054]/10"
                    >
                      {activeDetail.edition_hint
                        ? `Hint: #${activeDetail.edition_hint.edition_number} · Add`
                        : "+ Add Edition #"}
                    </button>
                  ) : null}
                </div>

                {/* Hairline Valuation Ledger */}
                <div className="mt-4 border-y border-[rgba(246,241,232,0.16)] py-3 font-mono text-[10.5px] uppercase tracking-[0.06em] text-[rgba(246,241,232,0.82)] tabular-nums sm:text-[11px]">
                  <span>
                    Paid {heroItem.purchase ? formatUsd(heroItem.purchase.price_usd) : "—"}
                  </span>
                  <span className="mx-2 opacity-40">·</span>
                  <span>
                    Market ({valueSourceLabel(heroItem.valuation.value_source)}){" "}
                    {formatUsd(heroItem.valuation.fallback_value)}
                  </span>
                  <span className="mx-2 opacity-40">·</span>
                  <span
                    className={
                      heroItem.valuation.gain_usd === null
                        ? "opacity-60"
                        : heroItem.valuation.gain_usd >= 0
                          ? "text-[#85c299]"
                          : "text-[#d98276]"
                    }
                  >
                    {heroItem.valuation.gain_pct !== null
                      ? formatPct(heroItem.valuation.gain_pct)
                      : "—"}
                  </span>
                  {heroItem.labels[0]?.catno && (
                    <>
                      <span className="mx-2 opacity-40">·</span>
                      <span className="opacity-75">{heroItem.labels[0].catno}</span>
                    </>
                  )}
                </div>

                {/* Quiet format/style/community row */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] tracking-[0.04em] text-[rgba(246,241,232,0.58)] tabular-nums">
                  {heroItem.styles.slice(0, 3).map((s) => (
                    <span key={s} className="text-[var(--detail-accent)]">
                      {s}
                    </span>
                  ))}
                  {extractFormatTags(heroItem.formats).slice(0, 3).map((t) => (
                    <span key={t}>{t}</span>
                  ))}
                  <span>Have {activeDetail?.community.have ?? "—"}</span>
                  <span>Want {activeDetail?.community.want ?? "—"}</span>
                  <span>For sale {heroItem.num_for_sale ?? "—"}</span>
                  <span>Added {formatDateShort(heroItem.date_added)}</span>
                  {heroItem.rating > 0 && (
                    <span className="inline-flex items-center gap-1 text-[var(--detail-accent)]">
                      <Star className="h-3 w-3 fill-current" />
                      {heroItem.rating}/5
                    </span>
                  )}
                </div>
              </div>

              {/* Sliding brass underline sub-tabs */}
              <div className={`mt-5 ${bodyAnimClass}`}>
                <div
                  ref={detailTabPillRef}
                  className="relative flex items-center gap-6 border-b border-[rgba(246,241,232,0.12)]"
                >
                  {detailTabPill.width > 0 && (
                    <span
                      aria-hidden="true"
                      data-testid="detail-subtab-pill"
                      className="nav-pill-indicator pointer-events-none absolute bottom-0 left-0 h-[1.5px] bg-[var(--detail-accent)]"
                      style={{
                        width: `${detailTabPill.width}px`,
                        transform: `translate3d(${detailTabPill.left}px, 0, 0)`,
                        transition: detailTabPill.ready
                          ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), width 280ms cubic-bezier(0.32, 0.72, 0, 1)"
                          : "none",
                      }}
                    />
                  )}
                  <button
                    ref={setDetailTabItemRef("overview")}
                    type="button"
                    onClick={() => setActiveTab("overview")}
                    className={`relative z-10 pb-2.5 pt-1 font-mono text-[10px] uppercase tracking-[0.09em] transition ${
                      activeTab === "overview"
                        ? "text-[#f6f1e8]"
                        : "text-[rgba(246,241,232,0.56)] hover:text-[rgba(246,241,232,0.9)]"
                    }`}
                  >
                    Overview
                  </button>
                  {!isSandbox && (
                    <button
                      ref={setDetailTabItemRef("manage")}
                      type="button"
                      onClick={() => {
                        autoFocusDoneForReleaseRef.current = releaseId;
                        setAutoFocusReleaseId(null);
                        setActiveTab("manage");
                      }}
                      className={`relative z-10 inline-flex items-center gap-2 pb-2.5 pt-1 font-mono text-[10px] uppercase tracking-[0.09em] transition ${
                        activeTab === "manage"
                          ? "text-[#f6f1e8]"
                          : "text-[rgba(246,241,232,0.56)] hover:text-[rgba(246,241,232,0.9)]"
                      }`}
                    >
                      <span>Manage &amp; Ledger</span>
                      {receiptsCount > 0 ? (
                        <span className="rounded-[2px] bg-[rgba(246,241,232,0.12)] px-1.5 py-px font-mono text-[9.5px] text-[#f6f1e8] tabular-nums">
                          {receiptsCount}
                        </span>
                      ) : !heroItem.purchase ? (
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-[#d6a054]"
                          title="Purchase details missing"
                        />
                      ) : null}
                    </button>
                  )}
                </div>

                {!activeDetail && loading && (
                  <div className="mt-5 min-h-[240px]">
                    <TracklistLoading titles={heroItem?.track_titles ?? []} />
                  </div>
                )}

                {/* OVERVIEW PANE */}
                {activeDetail && activeTab === "overview" && (
                  <div key="overview" className={`mt-5 space-y-6 ${subTabAnimClass}`}>
                    {/* Tracklist (filtered by active LP when lettered sides exist) */}
                    <section className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(246,241,232,0.10)] pb-2">
                        {discSides.length > 0 && shownDisc && !showAllTracks ? (
                          <span className="inline-flex min-w-0 items-center gap-2 font-mono text-[9.8px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.74)]">
                            {pressing.hasDisc && renderDiscSwatchDot(shownDisc)}
                            <span className="truncate">
                              {discName(pressing, shownDiscIdx)}
                              {pressing.hasDisc && ` · ${shownDisc.label}`}
                            </span>
                            {shownSidesLabel && (
                              <span className="shrink-0 text-[var(--detail-accent)]">
                                {!pressing.hasDisc && "Side "}
                                {shownSidesLabel}
                              </span>
                            )}
                          </span>
                        ) : (
                          <h2 className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)]">
                            <Music2 className="h-3.5 w-3.5" />
                            Tracklist (
                            {activeDetail.tracklist.filter((t) => t.type !== "heading").length})
                          </h2>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          {hasAnyPreview && (
                            <span className="rounded-[2px] border border-[rgba(246,241,232,0.14)] px-1.5 py-px font-mono text-[8.8px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.56)]">
                              {audioLabel}
                            </span>
                          )}
                          {renderListenLinks()}
                          {pressing.hasDisc && discSides.length > 0 && showAllTracks && pressing.discs.length === 1 && (
                            <button
                              type="button"
                              onClick={() => handleSelectDisc(0)}
                              className="font-mono text-[10px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.62)] hover:text-[#f6f1e8]"
                            >
                              {discName(pressing, shownDiscIdx)} only
                            </button>
                          )}
                        </div>
                      </div>

                      {renderDiscSwitcher("inline")}
                      {renderTracklistBody()}
                    </section>

                    {/* Market Price Trend */}
                    <section className="border-t border-[rgba(246,241,232,0.12)] pt-5">
                      <div className="mb-2 flex items-center justify-between gap-2 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[rgba(246,241,232,0.56)]">
                        <span>Market Price Trend</span>
                        <span className="flex items-center gap-3">
                          <span>
                            {chartData.length} snapshot{chartData.length === 1 ? "" : "s"}
                          </span>
                          {!isSandbox && (
                            <a
                              href={`https://www.discogs.com/sell/history/${heroItem.release_id}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[var(--detail-accent)] transition hover:underline"
                            >
                              Sales History <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </span>
                      </div>
                      {chartData.length >= 2 ? (
                        <Suspense
                          fallback={
                            <div
                              className="drawer-chart-surface flex h-48 w-full items-center justify-center font-serif italic text-xs text-[rgba(246,241,232,0.52)]"
                              aria-busy="true"
                            >
                              Loading price history…
                            </div>
                          }
                        >
                          <DrawerPriceChart
                            data={chartData}
                            gradientId="relPriceGrad"
                            strokeColor={accentColor}
                            referenceValue={activeDetail.purchase?.price_usd ?? null}
                            referenceLabel={
                              activeDetail.purchase
                                ? `Paid ${formatUsd(activeDetail.purchase.price_usd)}`
                                : undefined
                            }
                            formatXAxis={formatMonthDay}
                          />
                        </Suspense>
                      ) : (
                        <p className="py-4 text-xs text-[rgba(246,241,232,0.52)]">
                          Not enough price snapshots yet for a chart.
                        </p>
                      )}
                    </section>

                    {/* Pressing & Ownership Summary */}
                    <section className="space-y-3 border-t border-[rgba(246,241,232,0.12)] pt-5">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[9.5px] uppercase tracking-[0.09em] text-[rgba(246,241,232,0.56)]">
                          {pressing.hasDisc ? "Pressing" : "Edition"} &amp; Ownership
                        </span>
                        {!isSandbox && (
                          <button
                            type="button"
                            onClick={() => {
                              autoFocusDoneForReleaseRef.current = releaseId;
                              setAutoFocusReleaseId(null);
                              setActiveTab("manage");
                            }}
                            className="font-mono text-[10px] uppercase tracking-[0.07em] text-[var(--detail-accent)] hover:underline"
                          >
                            Edit Ledger →
                          </button>
                        )}
                      </div>
                      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-xs">
                        <div>
                          <dt className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.5)]">
                            Media / Sleeve
                          </dt>
                          <dd className="mt-0.5 text-[#f6f1e8]">
                            {activeDetail.media_condition || "Unset"} /{" "}
                            {activeDetail.sleeve_condition || "Unset"}
                          </dd>
                        </div>
                        <div>
                          <dt className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.5)]">
                            Folder
                          </dt>
                          <dd className="mt-0.5 text-[#f6f1e8]">{currentFolderName}</dd>
                        </div>
                        <div>
                          <dt className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.5)]">
                            Retailer &amp; Date
                          </dt>
                          <dd className="mt-0.5 text-[#f6f1e8]">
                            {activeDetail.purchase
                              ? `${activeDetail.purchase.retailer} · ${formatDateShort(activeDetail.purchase.purchase_date)}`
                              : "No purchase logged"}
                          </dd>
                        </div>
                        <div>
                          <dt className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.5)]">
                            Receipts
                          </dt>
                          <dd className="mt-0.5 text-[#f6f1e8]">
                            {receiptsCount > 0
                              ? `${receiptsCount} archived`
                              : activeDetail.purchase?.no_receipt
                                ? "In-person / No receipt"
                                : "None"}
                          </dd>
                        </div>
                        {activeDetail.edition && formatEditionStamp(activeDetail.edition) ? (
                          <div className="col-span-2">
                            <dt className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.5)]">
                              Edition
                            </dt>
                            <dd className="mt-0.5 font-mono text-xs text-[#d6a054] tabular-nums">
                              {formatEditionStamp(activeDetail.edition)}
                            </dd>
                            {activeDetail.edition.edition_note ? (
                              <dd className="mt-0.5 text-[11px] text-[rgba(246,241,232,0.62)]">
                                {activeDetail.edition.edition_note}
                              </dd>
                            ) : null}
                          </div>
                        ) : null}
                      </dl>

                      {receiptsCount > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {(activeDetail.receipts ?? []).map((rc) => (
                            <a
                              key={rc.id}
                              href={rc.file_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[rgba(246,241,232,0.16)] bg-[rgba(15,12,10,0.3)] px-2.5 py-1 font-mono text-[10px] text-[#f6f1e8] hover:border-[var(--detail-accent)]"
                            >
                              <FileText className="h-3 w-3 shrink-0 text-[var(--detail-accent)]" />
                              <span className="max-w-[200px] truncate">{rc.filename}</span>
                              <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-70" />
                            </a>
                          ))}
                        </div>
                      )}

                      {(activeDetail.notes_text || activeDetail.purchase?.notes) && (
                        <div className="space-y-2 border-t border-[rgba(246,241,232,0.08)] pt-3">
                          {activeDetail.purchase?.notes && (
                            <p className="font-serif text-[15px] italic leading-relaxed text-[rgba(246,241,232,0.82)]">
                              “{activeDetail.purchase.notes}”
                            </p>
                          )}
                          {activeDetail.notes_text && (
                            <p className="whitespace-pre-wrap text-xs leading-relaxed text-[rgba(246,241,232,0.68)]">
                              {activeDetail.notes_text}
                            </p>
                          )}
                        </div>
                      )}

                      {activeDetail.videos.length > 0 && (
                        <div className="border-t border-[rgba(246,241,232,0.08)] pt-3">
                          <button
                            type="button"
                            aria-expanded={videosOpen}
                            onClick={() => setVideosOpen((open) => !open)}
                            className="inline-flex w-full items-center justify-between gap-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[rgba(246,241,232,0.62)] transition hover:text-[#f6f1e8]"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <Video className="h-3 w-3 text-[var(--detail-accent)]" />
                              <span>Videos ({activeDetail.videos.length})</span>
                            </span>
                            <ChevronDown
                              className={`h-3.5 w-3.5 shrink-0 text-[rgba(246,241,232,0.5)] transition-transform duration-200 ${
                                videosOpen ? "rotate-180" : ""
                              }`}
                            />
                          </button>
                          {videosOpen && (
                            <ul className="mt-1.5 divide-y divide-[rgba(246,241,232,0.06)] text-xs">
                              {activeDetail.videos.slice(0, 6).map((v, i) => (
                                <li key={`${v.url}-${i}`} className="py-1">
                                  <a
                                    href={v.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="flex items-center justify-between gap-2 text-[rgba(246,241,232,0.78)] transition hover:text-[var(--detail-accent)]"
                                  >
                                    <span className="truncate">{v.title || v.url}</span>
                                    <ExternalLink className="h-3 w-3 shrink-0 opacity-50" />
                                  </a>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {activeDetail.identifiers.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 border-t border-[rgba(246,241,232,0.08)] pt-3 font-mono text-[9.5px] text-[rgba(246,241,232,0.55)]">
                          {activeDetail.identifiers.slice(0, 8).map((ident, idx) => (
                            <span
                              key={`${ident.type}-${ident.value}-${idx}`}
                              className="rounded-[2px] border border-[rgba(246,241,232,0.10)] px-2 py-0.5"
                            >
                              {ident.type}: {ident.value}
                            </span>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                )}

                {/* MANAGE & LEDGER PANE */}
                {activeDetail && !isSandbox && activeTab === "manage" && (
                  <div key="manage" className={`mt-5 space-y-7 ${subTabAnimClass}`}>
                    <section>
                      <h2 className="mb-3 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)]">
                        Purchase Ledger (Local)
                      </h2>
                      <form onSubmit={handleSavePurchase} className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <label className="block">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                              Paid Total (USD)
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              required
                              value={paidUsd}
                              onChange={(e) => setPaidUsd(e.target.value)}
                              className={`${inputCls} font-mono`}
                              placeholder="0.00"
                            />
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                              Retailer
                            </span>
                            <input
                              type="text"
                              required
                              list="retailer-options"
                              value={retailer}
                              onChange={(e) => setRetailer(e.target.value)}
                              className={inputCls}
                              placeholder="e.g. Laced Records"
                            />
                            <datalist id="retailer-options">
                              {retailers.map((r) => (
                                <option key={r} value={r} />
                              ))}
                            </datalist>
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                              Purchase Date
                            </span>
                            <input
                              type="date"
                              value={purchaseDate}
                              onChange={(e) => setPurchaseDate(e.target.value)}
                              className={`${inputCls} font-mono`}
                            />
                          </label>
                        </div>
                        <label className="block">
                          <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                            Purchase Notes
                          </span>
                          <input
                            type="text"
                            value={purchaseNotes}
                            onChange={(e) => setPurchaseNotes(e.target.value)}
                            placeholder="Order #, shipping breakdown, condition..."
                            className={inputCls}
                          />
                        </label>
                        <label className="flex items-center gap-2 text-xs text-[rgba(246,241,232,0.78)]">
                          <input
                            type="checkbox"
                            checked={noReceipt}
                            onChange={(e) => setNoReceipt(e.target.checked)}
                            className="h-3.5 w-3.5 rounded-[2px] border-[rgba(246,241,232,0.25)] bg-[#15120f] accent-[#d6a054]"
                          />
                          In-person / no receipt expected
                        </label>
                        <FxShippingCalc
                          fxRates={fxRates}
                          onApply={(usd, snippet, currency, origAmt) => {
                            setPaidUsd(usd.toFixed(2));
                            setPurchaseCurrency(currency);
                            setOrigAmount(origAmt);
                            if (snippet) {
                              setPurchaseNotes((prev) => (prev ? `${prev} | ${snippet}` : snippet));
                            }
                          }}
                        />
                        <div className="flex items-center justify-between pt-1">
                          {activeDetail.purchase ? (
                            <button
                              type="button"
                              onClick={() => setConfirmClearPurchase(true)}
                              disabled={savingPurchase}
                              className="rounded-[2px] border border-[#d98276]/40 bg-[#d98276]/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.06em] text-[#f0b4ab] transition hover:border-[#d98276] hover:bg-[#d98276]/20 disabled:opacity-50"
                            >
                              Clear purchase entry
                            </button>
                          ) : (
                            <span />
                          )}
                          <button
                            type="submit"
                            disabled={savingPurchase}
                            className="inline-flex items-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3.5 py-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#161310] transition hover:brightness-110 disabled:opacity-50"
                          >
                            <Save className="h-3.5 w-3.5" />
                            {savingPurchase ? "Saving..." : "Save Purchase"}
                          </button>
                        </div>
                      </form>
                    </section>

                    <section
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsReceiptDragging(true);
                      }}
                      onDragLeave={() => setIsReceiptDragging(false)}
                      onDrop={handleReceiptDrop}
                      className={`space-y-3 border-t border-[rgba(246,241,232,0.12)] pt-6 ${
                        isReceiptDragging ? "rounded-[3px] ring-1 ring-[#d6a054]" : ""
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)]">
                          Archived Receipts &amp; Order Details ({(activeDetail.receipts ?? []).length})
                        </h2>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-[10px] text-[#a39686]">
                            <input
                              type="checkbox"
                              checked={autoReadReceiptAi}
                              onChange={(e) => setAutoReadReceiptAi(e.target.checked)}
                              className="h-3.5 w-3.5 rounded-[2px] border-[rgba(242,236,225,0.25)] bg-[#15120f] accent-[#d6a054]"
                            />
                            Auto-read with AI
                          </label>
                          <input
                            ref={receiptInputRef}
                            type="file"
                            accept="image/png,image/jpeg,image/webp,application/pdf,.pdf"
                            aria-label="Attach receipt file"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleAttachReceiptFile(file);
                            }}
                          />
                          <button
                            type="button"
                            disabled={attachingReceipt}
                            onClick={() => receiptInputRef.current?.click()}
                            className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[#d6a054] transition hover:bg-[#d6a054]/25 disabled:opacity-50"
                          >
                            {attachingReceipt ? (
                              <>
                                <Loader2 className="h-3 w-3 animate-spin" />
                                Attaching...
                              </>
                            ) : (
                              <>
                                <Upload className="h-3 w-3" />
                                + Attach Receipt
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      {attachedReceiptPrompt && (
                        <div
                          data-testid="receipt-detected-banner"
                          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[2px] border border-[#d6a054]/35 border-l-2 border-l-[#d6a054] bg-[#1d1915] px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0 text-[rgba(246,241,232,0.88)]">
                            <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#d6a054]">
                              Receipt detected:{" "}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums">
                              {[
                                attachedReceiptPrompt.retailer,
                                attachedReceiptPrompt.priceUsd != null
                                  ? formatUsd(attachedReceiptPrompt.priceUsd)
                                  : null,
                                attachedReceiptPrompt.purchaseDate,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={applyingReceiptPrompt}
                              onClick={() => void handleApplyAttachedPrompt()}
                              className="inline-flex items-center gap-1 rounded-[2px] bg-[#d6a054] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#161310] transition hover:brightness-110 disabled:opacity-50"
                            >
                              {applyingReceiptPrompt ? "Applying..." : "Apply to Purchase Ledger"}
                            </button>
                            <button
                              type="button"
                              disabled={applyingReceiptPrompt}
                              onClick={() => setAttachedReceiptPrompt(null)}
                              className="rounded-[2px] border border-[rgba(242,236,225,0.16)] px-2 py-1 font-mono text-[10px] uppercase text-[#a39686] hover:text-[#f2ece1]"
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      )}

                      {(activeDetail.receipts ?? []).length === 0 ? (
                        <div className="rounded-[3px] border border-dashed border-[rgba(242,236,225,0.18)] bg-[#1d1915]/60 px-4 py-5 text-center text-xs text-[#a39686]">
                          Drop a receipt image or PDF here, or click{" "}
                          <button
                            type="button"
                            disabled={attachingReceipt}
                            onClick={() => receiptInputRef.current?.click()}
                            className="font-medium text-[#d6a054] hover:underline"
                          >
                            + Attach Receipt
                          </button>{" "}
                          to archive it directly with this release.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {(activeDetail.receipts ?? []).map((receipt) => {
                            const isPdf = receipt.content_type === "application/pdf";
                            const isEditingRc = editingReceiptId === receipt.receipt_id;
                            const isSavingRc = savingReceiptId === receipt.receipt_id;
                            const parseOptNum = (raw: string): number | null => {
                              const t = raw.trim();
                              if (!t) return null;
                              const n = Number(t);
                              if (!Number.isFinite(n) || n < 0) {
                                throw new Error("Receipt amounts must be non-negative numbers.");
                              }
                              return Math.round(n * 100) / 100;
                            };
                            return (
                              <div
                                key={receipt.id}
                                className="space-y-2.5 rounded-[3px] border border-[rgba(242,236,225,0.14)] bg-[#1d1915] p-3"
                              >
                                <div className="flex items-start gap-3">
                                  <a
                                    href={receipt.file_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] text-[#d6a054] hover:border-[#d6a054]"
                                  >
                                    {isPdf ? (
                                      <FileText className="h-5 w-5" />
                                    ) : (
                                      <img
                                        src={receipt.file_url}
                                        alt={receipt.filename}
                                        className="h-full w-full object-cover"
                                      />
                                    )}
                                  </a>
                                  <div className="min-w-0 flex-1 space-y-1.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <a
                                        href={receipt.file_url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex min-w-0 items-center gap-1 text-xs font-medium text-[#f2ece1] hover:text-[#d6a054]"
                                      >
                                        <span className="truncate">{receipt.filename}</span>
                                        <ExternalLink className="h-3 w-3 shrink-0" />
                                      </a>
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          aria-label={`Edit receipt ${receipt.filename}`}
                                          disabled={
                                            removingReceiptId !== null || savingReceiptId !== null
                                          }
                                          onClick={() => {
                                            setError(null);
                                            if (isEditingRc) {
                                              setEditingReceiptId(null);
                                              return;
                                            }
                                            setEditingReceiptId(receipt.receipt_id);
                                            setRcDate(receipt.purchase_date ?? "");
                                            setRcCurrency(receipt.currency ?? "");
                                            setRcItemPrice(
                                              receipt.item_price != null
                                                ? String(receipt.item_price)
                                                : "",
                                            );
                                            setRcShipping(
                                              receipt.shipping_cost != null
                                                ? String(receipt.shipping_cost)
                                                : "",
                                            );
                                            setRcTax(
                                              receipt.tax_amount != null
                                                ? String(receipt.tax_amount)
                                                : "",
                                            );
                                            setRcOrderTotal(
                                              receipt.order_total != null
                                                ? String(receipt.order_total)
                                                : "",
                                            );
                                            setRcOrderNumber(receipt.order_number ?? "");
                                            setRcRetailer(receipt.retailer_detected ?? "");
                                          }}
                                          className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] disabled:opacity-40 ${
                                            isEditingRc
                                              ? "border-[#d6a054]/55 bg-[#d6a054]/15 text-[#d6a054]"
                                              : "border-[rgba(242,236,225,0.16)] text-[#a39686] hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
                                          }`}
                                        >
                                          <Pencil className="h-3 w-3" />
                                          Edit
                                        </button>
                                        <button
                                          type="button"
                                          aria-label={`Remove receipt ${receipt.filename}`}
                                          disabled={
                                            removingReceiptId !== null || savingReceiptId !== null
                                          }
                                          onClick={() =>
                                            setConfirmRemoveReceipt({
                                              receipt_id: receipt.receipt_id,
                                              filename: receipt.filename,
                                            })
                                          }
                                          className="inline-flex items-center gap-1 rounded-[2px] border border-[rgba(242,236,225,0.16)] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#a39686] hover:border-[#d98276]/50 hover:text-[#d98276] disabled:opacity-40"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                          Remove
                                        </button>
                                      </div>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#a39686]">
                                      {receipt.order_number && (
                                        <span className="rounded-[2px] bg-[#15120f] px-1.5 py-0.5 text-[#f2ece1]">
                                          Order #{receipt.order_number}
                                        </span>
                                      )}
                                      {receipt.purchase_date && (
                                        <span className="rounded-[2px] bg-[#15120f] px-1.5 py-0.5">
                                          Date {receipt.purchase_date}
                                        </span>
                                      )}
                                      {receipt.retailer_detected && (
                                        <span className="rounded-[2px] bg-[#15120f] px-1.5 py-0.5">
                                          {receipt.retailer_detected}
                                        </span>
                                      )}
                                      {receipt.item_price != null && (
                                        <span className="rounded-[2px] bg-[#15120f] px-1.5 py-0.5">
                                          Item{" "}
                                          {formatReceiptAmount(receipt.item_price, receipt.currency)}
                                        </span>
                                      )}
                                      {receipt.shipping_cost != null && (
                                        <span className="rounded-[2px] bg-[#15120f] px-1.5 py-0.5">
                                          Ship{" "}
                                          {formatReceiptAmount(
                                            receipt.shipping_cost,
                                            receipt.currency,
                                          )}
                                        </span>
                                      )}
                                      {receipt.tax_amount != null && (
                                        <span className="rounded-[2px] bg-[#15120f] px-1.5 py-0.5">
                                          Tax{" "}
                                          {formatReceiptAmount(receipt.tax_amount, receipt.currency)}
                                        </span>
                                      )}
                                      {receipt.order_total != null && (
                                        <span className="rounded-[2px] bg-[#15120f] px-1.5 py-0.5 text-[#85c299]">
                                          Total{" "}
                                          {formatReceiptAmount(
                                            receipt.order_total,
                                            receipt.currency,
                                          )}
                                        </span>
                                      )}
                                    </div>
                                    {receipt.evidence && (
                                      <p className="font-serif text-[12px] italic text-[#796d5e]">
                                        “{receipt.evidence}”
                                      </p>
                                    )}
                                  </div>
                                </div>

                                {isEditingRc && (
                                  <form
                                    onSubmit={async (e) => {
                                      e.preventDefault();
                                      setError(null);
                                      let payload;
                                      try {
                                        payload = {
                                          purchase_date: rcDate.trim() || null,
                                          currency: rcCurrency.trim() || null,
                                          item_price: parseOptNum(rcItemPrice),
                                          shipping_cost: parseOptNum(rcShipping),
                                          tax_amount: parseOptNum(rcTax),
                                          order_total: parseOptNum(rcOrderTotal),
                                          order_number: rcOrderNumber.trim() || null,
                                          retailer_detected: rcRetailer.trim() || null,
                                        };
                                      } catch (err) {
                                        setError(
                                          err instanceof Error
                                            ? err.message
                                            : "Invalid receipt values",
                                        );
                                        return;
                                      }
                                      setSavingReceiptId(receipt.receipt_id);
                                      try {
                                        const updated = await api.updateReleaseReceipt(
                                          activeDetail.release_id,
                                          receipt.receipt_id,
                                          payload,
                                        );
                                        setDetail((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                receipts: (prev.receipts ?? []).map((r) =>
                                                  r.receipt_id === receipt.receipt_id ? updated : r,
                                                ),
                                              }
                                            : prev,
                                        );
                                        setEditingReceiptId(null);
                                        showToast("Receipt details updated");
                                      } catch (err) {
                                        setError(
                                          err instanceof Error
                                            ? err.message
                                            : "Failed to update receipt details",
                                        );
                                      } finally {
                                        setSavingReceiptId(null);
                                      }
                                    }}
                                    className="space-y-2 border-t border-[rgba(242,236,225,0.10)] pt-2.5"
                                  >
                                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                      <label className="block">
                                        <span className="font-mono text-[9.5px] uppercase text-[#796d5e]">
                                          Date
                                        </span>
                                        <input
                                          type="date"
                                          value={rcDate}
                                          onChange={(e) => setRcDate(e.target.value)}
                                          className="mt-0.5 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2 py-1 font-mono text-xs text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
                                        />
                                      </label>
                                      <label className="block">
                                        <span className="font-mono text-[9.5px] uppercase text-[#796d5e]">
                                          Currency
                                        </span>
                                        <input
                                          type="text"
                                          placeholder="USD"
                                          value={rcCurrency}
                                          onChange={(e) => setRcCurrency(e.target.value)}
                                          className="mt-0.5 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2 py-1 font-mono text-xs text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
                                        />
                                      </label>
                                      <label className="block">
                                        <span className="font-mono text-[9.5px] uppercase text-[#796d5e]">
                                          Item Price
                                        </span>
                                        <input
                                          type="number"
                                          step="0.01"
                                          min="0"
                                          value={rcItemPrice}
                                          onChange={(e) => setRcItemPrice(e.target.value)}
                                          className="mt-0.5 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2 py-1 font-mono text-xs text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
                                        />
                                      </label>
                                      <label className="block">
                                        <span className="font-mono text-[9.5px] uppercase text-[#796d5e]">
                                          Shipping
                                        </span>
                                        <input
                                          type="number"
                                          step="0.01"
                                          min="0"
                                          value={rcShipping}
                                          onChange={(e) => setRcShipping(e.target.value)}
                                          className="mt-0.5 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2 py-1 font-mono text-xs text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
                                        />
                                      </label>
                                      <label className="block">
                                        <span className="font-mono text-[9.5px] uppercase text-[#796d5e]">
                                          Tax
                                        </span>
                                        <input
                                          type="number"
                                          step="0.01"
                                          min="0"
                                          value={rcTax}
                                          onChange={(e) => setRcTax(e.target.value)}
                                          className="mt-0.5 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2 py-1 font-mono text-xs text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
                                        />
                                      </label>
                                      <label className="block">
                                        <span className="font-mono text-[9.5px] uppercase text-[#796d5e]">
                                          Order Total
                                        </span>
                                        <input
                                          type="number"
                                          step="0.01"
                                          min="0"
                                          value={rcOrderTotal}
                                          onChange={(e) => setRcOrderTotal(e.target.value)}
                                          className="mt-0.5 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2 py-1 font-mono text-xs text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
                                        />
                                      </label>
                                      <label className="block">
                                        <span className="font-mono text-[9.5px] uppercase text-[#796d5e]">
                                          Order #
                                        </span>
                                        <input
                                          type="text"
                                          value={rcOrderNumber}
                                          onChange={(e) => setRcOrderNumber(e.target.value)}
                                          className="mt-0.5 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2 py-1 font-mono text-xs text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
                                        />
                                      </label>
                                      <label className="block">
                                        <span className="font-mono text-[9.5px] uppercase text-[#796d5e]">
                                          Retailer
                                        </span>
                                        <input
                                          type="text"
                                          value={rcRetailer}
                                          onChange={(e) => setRcRetailer(e.target.value)}
                                          className="mt-0.5 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2 py-1 text-xs text-[#f2ece1] focus:border-[#d6a054] focus:outline-none"
                                        />
                                      </label>
                                    </div>
                                    <div className="flex items-center justify-end gap-2">
                                      <button
                                        type="button"
                                        onClick={() => setEditingReceiptId(null)}
                                        className="rounded-[2px] border border-[rgba(242,236,225,0.16)] px-2.5 py-1 font-mono text-[10px] uppercase text-[#a39686] hover:text-[#f2ece1]"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="submit"
                                        disabled={isSavingRc}
                                        className="inline-flex items-center gap-1 rounded-[2px] bg-[#d6a054] px-3 py-1 font-mono text-[10px] font-semibold uppercase text-[#161310] disabled:opacity-50"
                                      >
                                        <Check className="h-3 w-3" />
                                        {isSavingRc ? "Saving..." : "Save"}
                                      </button>
                                    </div>
                                  </form>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    <section
                      id="edition-editor-section"
                      className="space-y-3 border-t border-[rgba(246,241,232,0.12)] pt-6"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)]">
                          Numbered Edition (Local)
                        </h2>
                        {isDiscogsNumberedFormat(activeDetail.formats) && (
                          <span className="font-mono text-[9.5px] uppercase tracking-[0.07em] text-[#a39686]">
                            Discogs tagged: Numbered
                          </span>
                        )}
                      </div>

                      {!activeDetail.edition && activeDetail.edition_hint && (
                        <div
                          data-testid="edition-hint-banner"
                          className="flex flex-wrap items-center justify-between gap-3 rounded-[2px] border border-[#d6a054]/30 border-l-2 border-l-[#d6a054] bg-[#d6a054]/[0.07] px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-[11px] font-medium text-[#d6a054] tabular-nums">
                                {formatEditionStamp(activeDetail.edition_hint)}
                              </span>
                              <span className="font-mono text-[9.5px] uppercase tracking-[0.07em] text-[#a39686]">
                                Detected in{" "}
                                {activeDetail.edition_hint.source === "discogs_notes"
                                  ? "Discogs notes"
                                  : "Purchase notes"}
                              </span>
                            </div>
                            <div className="truncate font-mono text-[10px] text-[rgba(246,241,232,0.68)]">
                              Matched: &ldquo;{activeDetail.edition_hint.matched_text}&rdquo;
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={handleApplyEditionHint}
                            className="shrink-0 rounded-[2px] border border-[#d6a054]/55 bg-[#d6a054]/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#f6f1e8] transition hover:bg-[#d6a054] hover:text-[#161310]"
                          >
                            Apply Hint
                          </button>
                        </div>
                      )}

                      <form onSubmit={handleSaveEdition} className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <label className="block">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#796d5e]">
                              Copy #
                            </span>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label="Edition copy number"
                              value={editionNumberDraft}
                              onChange={(e) => {
                                setEditionNumberDraft(e.target.value);
                                setEditionValidationError(null);
                              }}
                              placeholder="e.g. 1311 or 0042"
                              className="mt-1 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2.5 py-1.5 font-mono text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none tabular-nums"
                            />
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#796d5e]">
                              Edition Size
                            </span>
                            <input
                              type="number"
                              min="1"
                              step="1"
                              aria-label="Edition size"
                              value={editionTotalDraft}
                              onChange={(e) => {
                                setEditionTotalDraft(e.target.value);
                                setEditionValidationError(null);
                              }}
                              placeholder="e.g. 2000"
                              className="mt-1 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2.5 py-1.5 font-mono text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none tabular-nums"
                            />
                          </label>
                        </div>

                        <label className="block">
                          <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#796d5e]">
                            Edition Note (private)
                          </span>
                          <input
                            type="text"
                            maxLength={300}
                            aria-label="Edition note"
                            value={editionNoteDraft}
                            onChange={(e) => setEditionNoteDraft(e.target.value)}
                            placeholder="Optional provenance note (kept private, never exported)"
                            className="mt-1 w-full rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#15120f] px-2.5 py-1.5 text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none"
                          />
                        </label>

                        {editionValidationError && (
                          <p className="font-mono text-[10.5px] text-[#d98276]">
                            {editionValidationError}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <div className="font-mono text-[10px] text-[#a39686] tabular-nums">
                            {parsedEditionDraft.stamp ? (
                              <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/40 bg-[#d6a054]/10 px-2 py-0.5 text-[#d6a054]">
                                Preview: {parsedEditionDraft.stamp}
                              </span>
                            ) : (
                              <span className="text-[#796d5e]">
                                Local only — never modifies Discogs notes
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            {activeDetail.edition && (
                              <button
                                type="button"
                                disabled={savingEdition}
                                onClick={() => setConfirmClearEdition(true)}
                                className="rounded-[2px] border border-[#d98276]/45 px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[#d98276] transition hover:bg-[#d98276]/10 disabled:opacity-50"
                              >
                                Clear edition
                              </button>
                            )}
                            <button
                              type="submit"
                              disabled={savingEdition}
                              className="inline-flex items-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#161310] transition hover:bg-[#e1ae64] disabled:opacity-50"
                            >
                              <Save className="h-3 w-3" />
                              {savingEdition ? "Saving..." : "Save Edition"}
                            </button>
                          </div>
                        </div>
                      </form>
                    </section>

                    {!isSandbox && (
                      <section
                        data-testid="manage-studio-callout"
                        className="flex flex-wrap items-center justify-between gap-3 border-t border-[rgba(246,241,232,0.12)] pt-5"
                      >
                        <p className="text-xs text-[rgba(246,241,232,0.72)]">
                          {pressing.isVinyl
                            ? "Manage cover & sleeve art, discs & labels, pressing finishes, and track previews in "
                            : pressing.hasDisc
                              ? "Manage cover art, disc artwork, and track previews in "
                              : pressing.unit === "Cassette"
                                ? "Manage cover art, cassette shell photos, and track previews in "
                                : "Manage cover art and track previews in "}
                          <strong className="font-medium text-[#f6f1e8]">Release Studio</strong>.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            const defaultTab: PressingStudioTab =
                              !pressing.hasDisc &&
                              pressing.unit !== "Cassette" &&
                              !activeDetail?.pressing_override
                                ? "sleeve"
                                : "discs";
                            setStudioTab(defaultTab);
                            setStudioOpenWithFlip(true);
                          }}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/15 px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054]/20 hover:text-[#f6f1e8]"
                        >
                          Open Release Studio
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </section>
                    )}

                    <section className="border-t border-[rgba(246,241,232,0.12)] pt-6">
                      <div className="mb-3 flex items-center justify-between">
                        <h2 className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--detail-accent)]">
                          Discogs Entry (Live Sync)
                        </h2>
                        {!discogsConfigured && (
                          <span className="font-mono text-[10px] text-[#d6a054]">
                            Token not configured
                          </span>
                        )}
                      </div>

                      <div className="space-y-3.5">
                        <div>
                          <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                            Rating
                          </span>
                          <div className="mt-1 flex items-center gap-1">
                            {[1, 2, 3, 4, 5].map((star) => (
                              <button
                                key={star}
                                type="button"
                                aria-label={`Rate ${star} stars`}
                                onClick={() => setRating(rating === star ? 0 : star)}
                                className="rounded-[2px] p-1 hover:bg-white/10"
                              >
                                <Star
                                  className={`h-5 w-5 ${
                                    star <= rating
                                      ? "fill-[#d6a054] text-[#d6a054]"
                                      : "text-[#796d5e]"
                                  }`}
                                />
                              </button>
                            ))}
                            {rating > 0 && (
                              <button
                                type="button"
                                onClick={() => setRating(0)}
                                className="ml-2 font-mono text-[10px] uppercase text-[rgba(246,241,232,0.55)] hover:text-[#f6f1e8]"
                              >
                                Clear
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <label className="block">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                              Media Condition
                            </span>
                            <select
                              value={mediaCond}
                              onChange={(e) => setMediaCond(e.target.value)}
                              className={inputCls}
                            >
                              <option value="">Unset</option>
                              {mediaOpts.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                              Sleeve Condition
                            </span>
                            <select
                              value={sleeveCond}
                              onChange={(e) => setSleeveCond(e.target.value)}
                              className={inputCls}
                            >
                              <option value="">Unset</option>
                              {sleeveOpts.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block">
                            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                              Folder
                            </span>
                            <select
                              value={folderId}
                              onChange={(e) => setFolderId(Number(e.target.value))}
                              className={inputCls}
                            >
                              {writableFolders.map((f) => (
                                <option key={f.folder_id} value={f.folder_id}>
                                  {f.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <label className="block">
                          <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                            Discogs Notes (Field 3)
                          </span>
                          <textarea
                            rows={4}
                            value={notesText}
                            onChange={(e) => setNotesText(e.target.value)}
                            className={inputCls}
                          />
                        </label>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(true)}
                            disabled={!discogsConfigured}
                            className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d98276]/40 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.07em] text-[#d98276] hover:bg-[#d98276]/10 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove from Discogs
                          </button>
                          <button
                            type="button"
                            onClick={handleSaveDiscogs}
                            disabled={savingDiscogs || !discogsConfigured}
                            className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-3.5 py-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#d6a054] hover:bg-[#d6a054]/25 disabled:opacity-40"
                          >
                            <Save className="h-3.5 w-3.5" />
                            {savingDiscogs ? "Syncing..." : "Save to Discogs"}
                          </button>
                        </div>
                      </div>
                    </section>
                  </div>
                )}
              </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {heroItem && (studioOpen || studioEverOpened) && (
        <Suspense fallback={null}>
          <PressingStudioDrawer
          open={studioOpen}
          initialTab={studioTab}
          onClose={() => setStudioOpenWithFlip(false)}
          release={heroItem}
          detail={activeDetail}
          coverSrc={coverSrc}
          pressing={pressing}
          mediaArtStatus={isSandbox ? null : mediaArtStatus}
          discogsConfigured={isSandbox ? false : discogsConfigured}
          savingMediaArt={savingMediaArt}
          onToggleMediaArt={() => void handleToggleMediaArt()}
          slotsRefreshKey={`${JSON.stringify(activeDetail?.media_art ?? null)}:${String(Boolean(activeDetail?.media_art_hidden))}:${activeDetail?.media_art_ai_model ?? ""}:${activeDetail?.pressing_override?.updated_at ?? ""}:${slotsRefreshSeq}`}
          onMediaArtUpdated={(res) => {
            if (!activeDetail) return;
            const targetId = activeDetail.release_id;
            const hasLegacySideUrls = Boolean(
              activeDetail.pressing_override?.discs.some(
                (d) => d.front_image || d.back_image,
              ),
            );
            setDetail((cur) =>
              cur && cur.release_id === targetId
                ? {
                    ...cur,
                    media_art: res.media_art,
                    media_art_hidden: res.media_art_hidden,
                  }
                : cur,
            );
            if (!isSandbox && hasLegacySideUrls) {
              refreshDetail(targetId, "full");
            }
            refreshDetail(targetId);
            onChanged();
          }}
          onDetailPatched={(patch) => {
            if (!activeDetail) return;
            const targetId = activeDetail.release_id;
            setDetail((cur) => (cur && cur.release_id === targetId ? { ...cur, ...patch } : cur));
          }}
          onTriageDismissalsChange={(dismissals) => {
            setMediaArtStatus((cur) =>
              cur ? { ...cur, triage_dismissals: dismissals } : cur,
            );
          }}
          onRefreshDetail={() => {
            if (!isSandbox && activeDetail) refreshDetail(activeDetail.release_id, "full");
          }}
          onSlotsRefresh={() => setSlotsRefreshSeq((n) => n + 1)}
          onChanged={onChanged}
          onOpenIntegrations={() => {
            setStudioOpenWithFlip(false);
            window.location.hash = "#/settings/integrations";
          }}
          draftPressing={activeDraftPressing}
          onDraftPressingChange={handleDraftPressingChange}
          onSaveDraftPressing={handleSaveDraftPressing}
          onPressingSaved={(record) => {
            if (!activeDetail) return;
            setDetail((cur) =>
              cur && cur.release_id === activeDetail.release_id
                ? { ...cur, pressing_override: record }
                : cur,
            );
            setDraftPressingOverride(null);
            setSlotsRefreshSeq((n) => n + 1);
            if (isSandbox) {
              showToast("Sandbox pressing saved");
              return;
            }
            onChanged();
            showToast("Pressing override saved");
          }}
          onPressingReset={() => {
            if (!activeDetail) return;
            setDetail((cur) =>
              cur && cur.release_id === activeDetail.release_id
                ? { ...cur, pressing_override: null }
                : cur,
            );
            setDraftPressingOverride(null);
            setSlotsRefreshSeq((n) => n + 1);
            if (isSandbox) {
              showToast("Reset sandbox pressing");
              return;
            }
            onChanged();
            showToast("Reset to Discogs metadata");
          }}
          onCoverUpdated={() => {
            if (isSandbox) return;
            if (activeDetail) {
              api
                .getRelease(activeDetail.release_id)
                .then((refreshed) => {
                  setDetail(refreshed);
                  if (refreshed.cover_palette) {
                    setPalette(refreshed.cover_palette);
                  } else {
                    setPalette(null);
                    api
                      .getCoverPalette(activeDetail.release_id)
                      .then((res) => {
                        if (res.palette) setPalette(res.palette);
                      })
                      .catch(() => {});
                  }
                })
                .catch(() => {});
            }
            onChanged();
            showToast("Cover updated");
          }}
          onInnerSleevesChange={(inner_sleeves) => {
            if (isSandbox) {
              persistSandboxPatch({ inner_sleeves });
            } else {
              const changedId = activeDetail?.release_id ?? releaseId;
              setDetail((cur) =>
                cur && cur.release_id === changedId ? { ...cur, inner_sleeves } : cur,
              );
              refreshDetail(changedId);
            }
          }}
          onGatefoldChange={(url, rightUrl = null, automatic = false, centerUrl = null, panelCount) => {
            const normalized = normalizeGatefoldPanels({
              image: url,
              centerImage: centerUrl,
              rightImage: rightUrl,
              panelCount,
            });
            const gatefold = {
              gatefold_image: normalized.image,
              gatefold_center_image: normalized.centerImage,
              gatefold_right_image: normalized.rightImage,
              gatefold_panels: normalized.panelCount,
              gatefold_automatic: normalized.image ? Boolean(automatic) : false,
            };
            if (isSandbox) {
              persistSandboxPatch(gatefold);
              showToast(
                normalized.image
                  ? normalized.isTrifold
                    ? "Sandbox trifold saved"
                    : "Sandbox gatefold saved"
                  : "Sandbox gatefold removed",
              );
              return;
            }
            const changedId = activeDetail?.release_id;
            setDetail((cur) =>
              cur && cur.release_id === changedId ? { ...cur, ...gatefold } : cur,
            );
            if (changedId !== undefined) refreshDetail(changedId);
            showToast(
              normalized.image
                ? normalized.isTrifold
                  ? "Trifold interior saved"
                  : "Gatefold interior saved"
                : "Gatefold interior removed",
            );
          }}
          onBackCoverChange={(url) => {
            if (isSandbox) {
              persistSandboxPatch({ back_cover_image: url, back_cover_automatic: false });
              showToast(url ? "Sandbox back cover saved" : "Sandbox back cover removed");
              return;
            }
            const changedId = activeDetail?.release_id;
            setDetail((cur) =>
              cur && cur.release_id === changedId
                ? { ...cur, back_cover_image: url, back_cover_automatic: false }
                : cur,
            );
            if (changedId !== undefined) refreshDetail(changedId);
            showToast(url ? "Back cover saved" : "Back cover removed");
          }}
          onPreviewsChanged={() => {
            if (isSandbox || !activeDetail) return;
            refreshDetail(activeDetail.release_id, "full");
            onChanged();
          }}
          queueReleaseIds={isSandbox ? undefined : queueReleaseIds}
          onSelectQueueRelease={isSandbox ? undefined : onSelectQueueRelease}
          onOpenMediaAiQueue={
            !isSandbox && onOpenMediaAiQueue
              ? (section) => {
                  setStudioOpenWithFlip(false);
                  onOpenMediaAiQueue(section);
                }
              : undefined
          }
          sandboxMode={isSandbox}
          onSaveLocalOverride={isSandbox ? handleSaveLocalPressing : undefined}
          onResetLocalOverride={isSandbox ? handleResetLocalPressing : undefined}
          onSandboxFrontCoverChange={
            isSandbox
              ? (url, source) => {
                  if (!activeDetail) return;
                  if (url === null) {
                    const restored = activeDetail.discogs_cover_image ?? null;
                    persistSandboxPatch({
                      cover_image: restored,
                      thumb: restored,
                      cover_source: "discogs",
                    });
                    showToast(restored ? "Reset to Discogs cover" : "Cover removed");
                  } else {
                    persistSandboxPatch({
                      cover_image: url,
                      thumb: url,
                      cover_source: source ?? "custom_url",
                    });
                    showToast("Sandbox cover updated");
                  }
                }
              : undefined
          }
          onSandboxBackCoverChange={
            isSandbox
              ? (url) => {
                  persistSandboxPatch({ back_cover_image: url, back_cover_automatic: false });
                  showToast(url ? "Sandbox back cover saved" : "Sandbox back cover removed");
                }
              : undefined
          }
          onSandboxGatefoldChange={
            isSandbox
              ? (url, panelCount) => {
                  const resolvedPanels: 2 | 3 = panelCount === 3 ? 3 : 2;
                  persistSandboxPatch(
                    url
                      ? {
                          gatefold_image: url,
                          gatefold_center_image: null,
                          gatefold_right_image: null,
                          gatefold_panels: resolvedPanels,
                          gatefold_automatic: false,
                        }
                      : {
                          gatefold_image: null,
                          gatefold_center_image: null,
                          gatefold_right_image: null,
                          gatefold_panels: 2,
                          gatefold_automatic: false,
                        },
                  );
                  showToast(
                    url
                      ? resolvedPanels === 3
                        ? "Sandbox trifold saved"
                        : "Sandbox gatefold saved"
                      : "Sandbox gatefold removed",
                  );
                }
              : undefined
          }
          onSandboxUploadFile={
            isSandbox
              ? (file) =>
                  import("../lib/sandbox").then((m) => m.downscaleImageFileToDataUrl(file, 640))
              : undefined
          }
          onSandboxMediaArtChange={
            isSandbox
              ? (art: MediaArt | null) => {
                  persistSandboxPatch({ media_art: art, media_art_hidden: false });
                  showToast(art ? "Local preview artwork updated" : "Local preview artwork cleared");
                }
              : undefined
          }
          error={error}
          onToast={showToast}
          onError={(msg) => setError(msg)}
        />
        </Suspense>
      )}

      <ConfirmDialog
        open={confirmDelete}
        title="Remove from Discogs Collection?"
        description={`This will permanently remove "${activeDetail?.title ?? heroItem?.title ?? ""}" from your Discogs collection and local cache.`}
        confirmLabel="Remove"
        busy={deleting}
        onConfirm={handleDeleteRelease}
        onCancel={() => setConfirmDelete(false)}
        extra={
          <label className="flex items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={deleteAlsoPurchase}
              onChange={(e) => setDeleteAlsoPurchase(e.target.checked)}
              className="rounded-[2px] border-ink/20 bg-canvas-deep accent-[#d98276]"
            />
            Also delete local purchase ledger record
          </label>
        }
      />

      <ConfirmDialog
        open={confirmClearPurchase}
        title="Clear Purchase Entry?"
        description={
          activeDetail?.purchase
            ? `This will remove the purchase ledger entry (${formatUsd(activeDetail.purchase.price_usd)}${activeDetail.purchase.retailer ? ` from ${activeDetail.purchase.retailer}` : ""}) for "${activeDetail.title}". Discogs collection data and archived receipts will not be affected.`
            : `This will remove the purchase ledger entry for "${activeDetail?.title ?? heroItem?.title ?? ""}".`
        }
        confirmLabel="Clear Entry"
        danger
        busy={savingPurchase}
        onConfirm={() => void handleClearPurchase()}
        onCancel={() => {
          if (!savingPurchase) setConfirmClearPurchase(false);
        }}
      />

      <ConfirmDialog
        open={confirmRemoveReceipt !== null}
        title="Remove Archived Receipt?"
        description={
          confirmRemoveReceipt
            ? `This will unlink "${confirmRemoveReceipt.filename}" from "${activeDetail?.title ?? heroItem?.title ?? ""}".`
            : ""
        }
        confirmLabel="Remove"
        danger
        busy={removingReceiptId !== null}
        onConfirm={() => void handleRemoveReceipt()}
        onCancel={() => {
          if (removingReceiptId === null) setConfirmRemoveReceipt(null);
        }}
      />

      <ConfirmDialog
        open={confirmClearEdition}
        title="Clear Edition Info?"
        description={(() => {
          const stamp = activeDetail?.edition ? formatEditionStamp(activeDetail.edition) : null;
          const releaseTitle = activeDetail?.title ?? heroItem?.title ?? "";
          return stamp
            ? `This will remove the saved edition info (${stamp}) for "${releaseTitle}". Discogs notes will not be modified.`
            : `This will remove the saved edition info for "${releaseTitle}". Discogs notes will not be modified.`;
        })()}
        confirmLabel="Clear Edition"
        danger
        busy={savingEdition}
        onConfirm={() => void handleClearEdition()}
        onCancel={() => {
          if (!savingEdition) setConfirmClearEdition(false);
        }}
      />
    </div>
    </OverlayHostProvider>
  );
}
