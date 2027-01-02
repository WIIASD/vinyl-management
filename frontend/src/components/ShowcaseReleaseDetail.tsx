import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ImageDown,
  Link2,
  Music2,
  Play,
  Shuffle,
  Video,
} from "lucide-react";
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  extractCleanArtists,
  extractFormatTags,
  formatEditionStamp,
  pickArtistWebsite,
} from "../lib/format";
import { mediaTypeLabel } from "../lib/mediaType";
import { playNeedleDropSfx } from "../lib/needleDropAudio";
import { OverlayHostProvider } from "../lib/overlayHost";
import {
  buildShowcaseShareUrl,
  pickRandomReleaseId,
  rememberRandomPick,
  type ShowcaseListeningMoment,
} from "../lib/randomSpin";
import { downloadVinylPostcard } from "../lib/vinylPostcard";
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
import { cancelTrackedAnimations, handoffFromLivePose } from "../lib/waapiHandoff";
import {
  type AutoAdvanceEvent,
  buildAlbumPreviewQueue,
  type GlobalTrackPreviewController,
  type NowPlayingMeta,
  plexTrackDuration,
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
  getDiscSideLabels,
  MAX_STAGE_DISCS,
  partitionOtherMediaTracks,
  partitionTracksByDisc,
  PKG_PHYSICS,
  resolveTrackDiscAndSide,
  resolveVinylPressing,
  type VinylPackaging,
} from "../lib/vinylPressing";
import type { ShowcaseRelease } from "../showcaseTypes";
import type { ReleaseTransitionOrigin, TrackItem } from "../types";
import { PlexListenLink } from "./PlexListenLink";
import { makeTrackPreviewKey, TracklistView } from "./TracklistView";
import { VinylDiscSvg } from "./VinylDiscSvg";
import { getStageScale, VinylStage, type VinylStageHandle } from "./VinylStage";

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
  coverEl: HTMLElement,
  packaging: VinylPackaging,
  direction: "open" | "close",
  durationMs: number,
): void {
  if (typeof Element === "undefined" || typeof Element.prototype.animate !== "function") return;
  const isOpen = direction === "open";
  const apply = (selector: string, flatTf: string, fullTf: string, openDelayOffset = 0.22) => {
    const el = coverEl.querySelector<HTMLElement>(selector);
    if (!el || typeof el.animate !== "function") return;
    if (isOpen) {
      cancelTrackedAnimations(el);
      el.style.opacity = "0";
      el.style.transform = flatTf;
      const anim = el.animate(
        [
          { transform: flatTf, opacity: 0, offset: 0 },
          { transform: flatTf, opacity: 0, offset: openDelayOffset },
          { transform: fullTf, opacity: 1, offset: 0.94 },
          { transform: fullTf, opacity: 1, offset: 1 },
        ],
        { duration: durationMs, easing: "linear", fill: "forwards" },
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
          { transform: live.transform, opacity: live.opacity, offset: 0 },
          { transform: flatTf, opacity: 0, offset: 0.72 },
          { transform: flatTf, opacity: 0, offset: 1 },
        ],
        { duration: durationMs, easing: "linear", fill: "forwards" },
        { fallbackTransform: fullTf, fallbackOpacity: 1 },
      );
    }
  };
  if (packaging === "2lp" || packaging === "3lp") {
    apply(".pkg-edge-right", "scaleX(0)", "scaleX(1)");
  } else if (packaging === "boxset") {
    apply(".pkg-spine", "scaleX(0)", "scaleX(1)", 0.2);
    apply(".pkg-top-lid", "scaleY(0)", "scaleY(1)");
  }
}

interface ShowcaseReleaseDetailProps {
  release: ShowcaseRelease;
  siteTitle?: string;
  initialMoment?: ShowcaseListeningMoment | null;
  navReleases: ShowcaseRelease[];
  transitionOrigin?: ReleaseTransitionOrigin | null;
  isClosing?: boolean;
  baseScrollRef?: RefObject<HTMLDivElement>;
  onOpenAnimationEnd?: () => void;
  onCloseAnimationEnd?: () => void;
  onBack: () => void;
  backLabel?: string;
  onDiscFocusChange?: (focused: boolean) => void;
  headerCollapsed?: boolean;
  onSelectRelease: (releaseId: number) => void;
  onFilterSeries?: (seriesName: string) => void;
  onFilterArtist?: (artistName: string) => void;
  artistWebsites?: Record<string, string>;
  globalPreview?: GlobalTrackPreviewController;
  focusPlayingDiscSeq?: number;
  onPlayingDiscFocusedChange?: (focused: boolean) => void;
}

export function ShowcaseReleaseDetail({
  release,
  siteTitle,
  initialMoment = null,
  navReleases,
  transitionOrigin = null,
  isClosing = false,
  baseScrollRef,
  onOpenAnimationEnd,
  onCloseAnimationEnd,
  onBack,
  backLabel = "Collection",
  onDiscFocusChange,
  headerCollapsed,
  onSelectRelease,
  onFilterSeries,
  onFilterArtist,
  artistWebsites,
  globalPreview,
  focusPlayingDiscSeq,
  onPlayingDiscFocusedChange,
}: ShowcaseReleaseDetailProps) {
  const releaseId = release.release_id;
  const [discSelection, setDiscSelection] = useState<{ releaseId: number; idx: number }>({
    releaseId,
    idx: -1,
  });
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
  const [portalFlightActive, setPortalFlightActive] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [postcardState, setPostcardState] = useState<"idle" | "saving" | "saved">("idle");
  const [stageMoment, setStageMoment] = useState<ShowcaseListeningMoment>({});
  const [pendingMomentTrackPos, setPendingMomentTrackPos] = useState<string | null>(
    () => initialMoment?.track?.trim() || null,
  );

  const pageRootRef = useRef<HTMLDivElement>(null);
  const heroCoverRef = useRef<HTMLDivElement>(null);
  const stageColumnRef = useRef<HTMLDivElement>(null);
  const rightGatefoldRef = useRef<HTMLDivElement>(null);
  const mobileSheetRef = useRef<HTMLDivElement>(null);
  const mobileStackSnapRef = useRef<{
    coverTop: number;
    sheetTop: number | null;
    wasSheetOpen: boolean;
  } | null>(null);
  const vinylStageRef = useRef<VinylStageHandle>(null);
  const navDirectionRef = useRef<"prev" | "next" | null>(null);
  const siblingNavSeqRef = useRef(0);
  const recentRandomIdsRef = useRef<number[]>([]);
  const shareTimerRef = useRef<number | null>(null);
  const postcardTimerRef = useRef<number | null>(null);
  const appliedMomentPoseKeyRef = useRef<string | null>(null);
  const consumedMomentTrackKeyRef = useRef<string | null>(null);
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

  const pressing = useMemo(
    () => resolveVinylPressing(release.formats, release.pressing_override, release.media_art),
    [release.formats, release.pressing_override, release.media_art],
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
      partitionTracksByDisc(release.tracklist, pressing.discs.length, {
        isVinyl: pressing.isVinyl,
        unit: pressing.unit,
        discs: pressing.discs,
      }),
    [release.tracklist, pressing.discs, pressing.isVinyl, pressing.unit],
  );
  const allSides = useMemo(
    () =>
      discSides.length > 0
        ? pressing.isVinyl
          ? [
              ...discSides.flat(),
              ...partitionOtherMediaTracks(release.tracklist, discSides),
            ]
          : discSides.flat()
        : [],
    [discSides, release.tracklist, pressing.isVinyl],
  );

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
  useEffect(() => {
    if (!globalPreview && localPreviewAudio.playingKey === null) {
      setPlayingTrackLoc(null);
      localPlayingTrackLocRef.current = null;
      localQueueRef.current = [];
      setLocalLastAutoAdvance(null);
    }
  }, [globalPreview, localPreviewAudio.playingKey]);
  const hasAnyPreview = useMemo(
    () => release.tracklist.some((t) => Boolean(t.preview_url)),
    [release.tracklist],
  );
  const isDiscFocused = activeDiscIdx !== -1;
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

  const earlyCoverSrc = release.cover_image || release.thumb;
  const earlyAccentColor = release.cover_palette?.accent || "#d6a054";
  const activeNowPlayingMeta: NowPlayingMeta | null = globalPreview
    ? globalPreview.meta
    : playingTrackLoc && pressing.discs[playingTrackLoc.discIdx]
      ? {
          releaseId,
          releaseTitle: release.title,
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
      activeDiscIdx === playingDiscIdx,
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
    if (stageEl && typeof stageEl.animate === "function") {
      stageEl.getAnimations?.().forEach((a) => a.cancel());
      const nextCoverTop = (heroCoverRef.current ?? stageEl).getBoundingClientRect().top;
      const rawDy = snap.coverTop < -40 ? -36 : snap.coverTop - nextCoverTop;
      const dy = Math.max(-460, Math.min(460, rawDy));
      if (Math.abs(dy) >= 1.5) {
        stageEl.animate(
          [
            { transform: `translate3d(0, ${dy}px, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          { duration: 300, easing: ease },
        );
      }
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
  }, [sheetOpen, chromeCollapsed, headerCollapsed, onDiscFocusChange, shownDiscIdx, showAllTracks]);

  const albumPreviewQueue = useMemo(
    () =>
      buildAlbumPreviewQueue({
        releaseId,
        releaseTitle: release.title,
        sides: allSides,
        tracklist: release.tracklist,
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
      release.title,
      allSides,
      release.tracklist,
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
      setPendingMomentTrackPos(null);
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
        releaseTitle: release.title,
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
      release.title,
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
    if (activeDiscIdx !== -1) {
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
    if (activeDiscIdx === -1) return;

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

  const navIndex = useMemo(
    () => navReleases.findIndex((r) => r.release_id === releaseId),
    [navReleases, releaseId],
  );
  const showNav = navReleases.length > 1 && navIndex !== -1;
  const prevReleaseId = showNav && navIndex > 0 ? navReleases[navIndex - 1].release_id : null;
  const nextReleaseId =
    showNav && navIndex < navReleases.length - 1 ? navReleases[navIndex + 1].release_id : null;

  useLayoutEffect(() => {
    setDiscSelection({ releaseId, idx: -1 });
    setPreviewDiscIdx(0);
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
    if (scrollEl) scrollEl.scrollTop = 0;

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
      if (!coverEl) return;
      coverEl.style.transform = "";
      coverEl.style.transition = "";
      coverEl.style.transformOrigin = "";
      coverEl.style.opacity = "";
      coverEl.style.willChange = "";
      coverEl.style.zIndex = "";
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
          coverEl.style.transformOrigin = "top left";
          coverEl.style.willChange = "transform";
          coverEl.style.zIndex = "30";
          coverAnim = coverEl.animate(
            [{ transform: fromTf }, { transform: toTf }],
            { duration: currentPhys.openMs, easing: currentPhys.openEase, fill: "both" },
          );
          landTimer = window.setTimeout(() => setCoverFlightActive(false), currentPhys.openMs);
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
              landTimer = window.setTimeout(() => setCoverFlightActive(false), currentPhys.openMs);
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
      const dirSign = navDir === "next" ? 1 : -1;
      setCoverFlightActive(true);
      setEnterMode(navDir === "next" ? "slide-next" : "slide-prev");

      let raf1 = 0;
      let raf2 = 0;
      let landTimer = 0;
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
          landTimer = window.setTimeout(() => setCoverFlightActive(false), 310);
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
              landTimer = window.setTimeout(() => setCoverFlightActive(false), 310);
            });
          });
        }
      } else {
        landTimer = window.setTimeout(() => setCoverFlightActive(false), 310);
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
    const softTimer = window.setTimeout(() => onOpenAnimationEndRef.current?.(), 300);
    return () => window.clearTimeout(softTimer);
  }, [releaseId]);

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
      doneTimer = window.setTimeout(() => onCloseAnimationEndRef.current?.(), 210);
    };

    const retractHandle = vinylStageRef.current;
    if (
      retractHandle &&
      typeof document !== "undefined" &&
      typeof Element.prototype.animate === "function"
    ) {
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
    const timer = window.setTimeout(() => setGradientVisible(true), release.cover_palette ? 60 : 80);
    return () => window.clearTimeout(timer);
  }, [releaseId, release.cover_palette, enterMode]);

  const initialMomentKey = initialMoment
    ? `${releaseId}:${initialMoment.disc ?? ""}:${initialMoment.side ?? ""}:${initialMoment.pulled ? 1 : 0}:${initialMoment.track ?? ""}:${initialMoment.lamp ? 1 : 0}`
    : null;

  const resolvedMoment = useMemo(() => {
    if (!initialMoment) return null;
    const requestedTrack = initialMoment.track?.trim() || "";
    const matchedTrack = requestedTrack
      ? release.tracklist.find(
          (t) =>
            t.type !== "heading" &&
            t.position.trim().toUpperCase() === requestedTrack.toUpperCase(),
        ) ?? null
      : null;

    const requestedSide = initialMoment.side?.trim().toUpperCase() || "";
    const matchesSideLabel = (label: string, badge: string): boolean => {
      const normalized = label.trim().toUpperCase();
      return normalized === badge || normalized === `SIDE ${badge}` || normalized === `DISC ${badge}`;
    };

    let discIdx = 0;
    let face: DiscFace = "front";

    if (matchedTrack && pressing.discs.length > 0) {
      const loc = resolveTrackDiscAndSide(
        matchedTrack,
        pressing.discs.length,
        pressing.isVinyl,
        discSides,
      );
      discIdx = loc.discIdx;
      face = loc.face;
    }

    if (
      typeof initialMoment.disc === "number" &&
      Number.isInteger(initialMoment.disc) &&
      initialMoment.disc >= 1 &&
      pressing.discs.length > 0
    ) {
      discIdx = Math.min(pressing.discs.length - 1, Math.max(0, initialMoment.disc - 1));
    } else if (requestedSide && pressing.discs.length > 0) {
      for (let idx = 0; idx < pressing.discs.length; idx++) {
        const d = pressing.discs[idx];
        const labels = getDiscSideLabels(discSides, idx, pressing.isVinyl && !d.medium, d);
        if (matchesSideLabel(labels.front, requestedSide)) {
          discIdx = idx;
          face = "front";
          break;
        }
        if (matchesSideLabel(labels.back, requestedSide)) {
          discIdx = idx;
          face = "back";
          break;
        }
      }
    }

    if (requestedSide && pressing.discs[discIdx]) {
      const d = pressing.discs[discIdx];
      const labels = getDiscSideLabels(discSides, discIdx, pressing.isVinyl && !d.medium, d);
      if (matchesSideLabel(labels.back, requestedSide)) {
        face = "back";
      } else if (matchesSideLabel(labels.front, requestedSide)) {
        face = "front";
      }
    }

    const shouldPull = Boolean(
      pressing.hasDisc &&
        pressing.discs.length > 0 &&
        (initialMoment.pulled ||
          initialMoment.lamp ||
          Boolean(requestedSide) ||
          (typeof initialMoment.disc === "number" && initialMoment.disc > 1) ||
          Boolean(requestedTrack)),
    );

    let matchedTrackKey: string | null = null;
    if (matchedTrack) {
      for (const group of allSides) {
        const idxInSide = group.tracks.indexOf(matchedTrack);
        if (idxInSide !== -1) {
          matchedTrackKey = makeTrackPreviewKey(group.side, matchedTrack, idxInSide, releaseId);
          break;
        }
      }
      if (!matchedTrackKey) {
        const flatIdx = release.tracklist.indexOf(matchedTrack);
        if (flatIdx !== -1) {
          matchedTrackKey = makeTrackPreviewKey("flat", matchedTrack, flatIdx, releaseId);
        }
      }
    }

    return {
      discIdx,
      face,
      shouldPull,
      matchedTrack,
      matchedTrackKey,
      trackPos: matchedTrack?.position.trim() || requestedTrack || null,
    };
  }, [initialMoment, release.tracklist, pressing.discs, pressing.isVinyl, pressing.hasDisc, discSides, allSides, releaseId]);

  useEffect(() => {
    if (!initialMomentKey || !resolvedMoment) {
      setPendingMomentTrackPos(null);
      return;
    }
    if (isClosing || siblingExitDir !== null || coverFlightActive) return;

    if (appliedMomentPoseKeyRef.current !== initialMomentKey) {
      appliedMomentPoseKeyRef.current = initialMomentKey;
      if (resolvedMoment.shouldPull) {
        setDiscSelection({ releaseId, idx: resolvedMoment.discIdx });
        setPreviewDiscIdx(resolvedMoment.discIdx);
        setShowAllTracks(false);
        setDiscFace(resolvedMoment.face);
      }
    }
    if (
      resolvedMoment.trackPos &&
      consumedMomentTrackKeyRef.current !== initialMomentKey
    ) {
      setPendingMomentTrackPos(resolvedMoment.trackPos);
    }
  }, [initialMomentKey, resolvedMoment, isClosing, siblingExitDir, coverFlightActive, releaseId]);

  const pendingMomentTrack = useMemo(() => {
    if (!pendingMomentTrackPos) return null;
    const upper = pendingMomentTrackPos.trim().toUpperCase();
    return (
      release.tracklist.find(
        (t) => t.type !== "heading" && t.position.trim().toUpperCase() === upper,
      ) ?? null
    );
  }, [pendingMomentTrackPos, release.tracklist]);

  const pendingMomentTrackKey = useMemo(() => {
    if (!pendingMomentTrack) return null;
    for (const group of allSides) {
      const idxInSide = group.tracks.indexOf(pendingMomentTrack);
      if (idxInSide !== -1) {
        return makeTrackPreviewKey(group.side, pendingMomentTrack, idxInSide, releaseId);
      }
    }
    const flatIdx = release.tracklist.indexOf(pendingMomentTrack);
    return flatIdx !== -1
      ? makeTrackPreviewKey("flat", pendingMomentTrack, flatIdx, releaseId)
      : null;
  }, [pendingMomentTrack, allSides, release.tracklist, releaseId]);

  const handlePlayMomentTrack = useCallback(() => {
    if (!pendingMomentTrack || !pendingMomentTrackKey) return;
    const audioUrl = trackAudioUrl(pendingMomentTrack);
    if (!audioUrl) return;
    if (initialMomentKey) {
      consumedMomentTrackKeyRef.current = initialMomentKey;
    }
    setPendingMomentTrackPos(null);
    playNeedleDropSfx();
    previewAudio.toggleTrack(
      pendingMomentTrackKey,
      audioUrl,
      pendingMomentTrack.title,
      plexTrackDuration(pendingMomentTrack),
    );
    handleTrackPlay(pendingMomentTrack);
  }, [pendingMomentTrack, pendingMomentTrackKey, initialMomentKey, previewAudio, handleTrackPlay]);

  useEffect(() => {
    setShareCopied(false);
    setPostcardState("idle");
    setStageMoment({});
    appliedMomentPoseKeyRef.current = null;
    consumedMomentTrackKeyRef.current = null;
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = null;
    }
    if (postcardTimerRef.current !== null) {
      window.clearTimeout(postcardTimerRef.current);
      postcardTimerRef.current = null;
    }
  }, [releaseId]);

  useEffect(
    () => () => {
      siblingNavSeqRef.current += 1;
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
      }
      if (postcardTimerRef.current !== null) {
        window.clearTimeout(postcardTimerRef.current);
      }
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

      navDirectionRef.current = dir;
      setDiscSelection({ releaseId: id, idx: -1 });
      setPreviewDiscIdx(0);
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
    if (navReleases.length <= 1 || siblingExitDir !== null || isClosing) return;
    const nextId = pickRandomReleaseId(
      navReleases.map((r) => r.release_id),
      recentRandomIdsRef.current,
      { excludeId: releaseId },
    );
    if (nextId === null || nextId === releaseId) return;
    recentRandomIdsRef.current = rememberRandomPick(recentRandomIdsRef.current, nextId);
    void navigateSibling(nextId, "next");
  }, [navReleases, siblingExitDir, isClosing, releaseId, navigateSibling]);

  const liveShareMoment = useMemo<ShowcaseListeningMoment | null>(() => {
    const normalizeSide = (raw: string | undefined): string | undefined => {
      if (!raw) return undefined;
      const m = raw.trim().match(/^(?:Side|Disc)\s+([A-Z0-9]+)$/i);
      return m ? m[1].toUpperCase() : raw.trim().toUpperCase() || undefined;
    };

    if (activeDiscIdx !== -1 && pressing.discs[activeDiscIdx]) {
      const activeDisc = pressing.discs[activeDiscIdx];
      const labels = getDiscSideLabels(
        discSides,
        activeDiscIdx,
        pressing.isVinyl && !activeDisc.medium,
        activeDisc,
      );
      const fallbackSide = normalizeSide(labels[discFace]);
      const playingPos =
        isPlayingThisRelease && activeNowPlayingMeta?.discIdx === activeDiscIdx
          ? activeNowPlayingMeta.position.trim() || undefined
          : undefined;
      return {
        disc: stageMoment.disc ?? activeDiscIdx + 1,
        side: stageMoment.side ?? fallbackSide,
        pulled: true,
        track: playingPos ?? stageMoment.track ?? pendingMomentTrackPos ?? undefined,
        lamp: stageMoment.lamp || undefined,
      };
    }

    if (isPlayingThisRelease && activeNowPlayingMeta) {
      return {
        disc: activeNowPlayingMeta.discIdx + 1,
        side: normalizeSide(activeNowPlayingMeta.sideLabel),
        track: activeNowPlayingMeta.position.trim() || undefined,
      };
    }

    if (pendingMomentTrackPos) {
      return { track: pendingMomentTrackPos };
    }

    return null;
  }, [
    activeDiscIdx,
    pressing.discs,
    pressing.isVinyl,
    discSides,
    discFace,
    stageMoment,
    isPlayingThisRelease,
    activeNowPlayingMeta,
    pendingMomentTrackPos,
  ]);

  const handleCopyShareLink = useCallback(async () => {
    const url = buildShowcaseShareUrl(releaseId, window.location, liveShareMoment);
    let copied = false;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied && typeof document !== "undefined") {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      document.body.removeChild(ta);
    }
    if (copied) {
      setShareCopied(true);
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
      }
      shareTimerRef.current = window.setTimeout(() => {
        setShareCopied(false);
        shareTimerRef.current = null;
      }, 1800);
    }
  }, [releaseId, liveShareMoment]);

  const postcardDisc = shownDisc ?? pressing.discs[0] ?? null;
  const handleDownloadPostcard = useCallback(async () => {
    if (!postcardDisc || postcardState === "saving") return;
    setPostcardState("saving");
    try {
      const postcardLabels = getDiscSideLabels(
        discSides,
        shownDiscIdx,
        pressing.isVinyl && !postcardDisc.medium,
        postcardDisc,
      );
      const nowSpinning =
        isPlayingThisRelease && activeNowPlayingMeta
          ? { position: activeNowPlayingMeta.position, title: activeNowPlayingMeta.title }
          : pendingMomentTrack
            ? { position: pendingMomentTrack.position, title: pendingMomentTrack.title }
            : null;
      await downloadVinylPostcard({
        title: release.title,
        artists: release.artists,
        year: release.year,
        label: release.labels[0]?.name ?? null,
        catno: release.labels[0]?.catno ?? null,
        coverUrl: earlyCoverSrc,
        palette: release.cover_palette,
        disc: postcardDisc,
        discSeed: `${releaseId}-${shownDiscIdx}`,
        sideLabel: postcardLabels[discFace],
        pressingLabel: postcardDisc.label,
        editionStamp: formatEditionStamp(release.edition),
        nowSpinning,
        siteTitle: siteTitle || "Vinyl Archive",
        releaseId,
      });
      setPostcardState("saved");
      if (postcardTimerRef.current !== null) {
        window.clearTimeout(postcardTimerRef.current);
      }
      postcardTimerRef.current = window.setTimeout(() => {
        setPostcardState("idle");
        postcardTimerRef.current = null;
      }, 1800);
    } catch {
      setPostcardState("idle");
    }
  }, [
    postcardDisc,
    postcardState,
    discSides,
    shownDiscIdx,
    pressing.isVinyl,
    isPlayingThisRelease,
    activeNowPlayingMeta,
    pendingMomentTrack,
    release.title,
    release.artists,
    release.year,
    release.labels,
    release.cover_palette,
    release.edition,
    earlyCoverSrc,
    releaseId,
    discFace,
    siteTitle,
  ]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isClosing) return;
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
        void navigateSibling(prevReleaseId, "prev");
      } else if (e.key === "ArrowRight" && nextReleaseId !== null) {
        e.preventDefault();
        void navigateSibling(nextReleaseId, "next");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isClosing, activeDiscIdx, handleSelectDisc, onBack, prevReleaseId, nextReleaseId, navigateSibling]);

  const palette = release.cover_palette;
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
  const coverSrc = release.cover_image || release.thumb;
  const cleanArtists = extractCleanArtists(release.artists);
  const artistWebsite = pickArtistWebsite(cleanArtists, artistWebsites);
  const formatTags = extractFormatTags(release.formats);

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

  const renderListenLinks = () => (
    <>
      {release.external_listen_url && (
        <a
          href={release.external_listen_url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-[2px] border border-[rgba(246,241,232,0.2)] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.78)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
        >
          <span>Listen on {release.external_listen_label || "External"}</span>
          <ExternalLink className="h-2.5 w-2.5" />
        </a>
      )}
      <PlexListenLink webUrl={release.plex_url} appUrl={release.plex_app_url} />
    </>
  );
  const hasListenLinks = Boolean(release.external_listen_url || release.plex_url);

  const renderTracklistBody = () => {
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
      release.tracklist.length > 0;

    const momentAudioUrl = pendingMomentTrack ? trackAudioUrl(pendingMomentTrack) : null;
    const isMomentTrackAlreadyPlaying = Boolean(
      pendingMomentTrackKey && previewAudio.playingKey === pendingMomentTrackKey && previewAudio.isPlaying,
    );
    const momentTrackPos = pendingMomentTrack?.position.trim() || "";
    const momentPlayLabel = pendingMomentTrack
      ? momentTrackPos
        ? `Play ${momentTrackPos} · ${pendingMomentTrack.title}`
        : `Play ${pendingMomentTrack.title}`
      : null;

    return (
      <>
        {pendingMomentTrack && !isMomentTrackAlreadyPlaying && (
          <div
            data-testid="moment-play-banner"
            className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2.5 py-1.5"
          >
            {momentAudioUrl && momentPlayLabel ? (
              <button
                type="button"
                data-testid="moment-play-cta"
                onClick={handlePlayMomentTrack}
                className="inline-flex min-w-0 items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.07em] text-[#f6f1e8] transition hover:text-[var(--detail-accent)]"
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--detail-accent)] text-[#15120f]">
                  <Play className="ml-0.5 h-2.5 w-2.5 fill-current" />
                </span>
                <span className="truncate">{momentPlayLabel}</span>
              </button>
            ) : (
              <span className="truncate font-mono text-[10px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.82)]">
                Shared moment · {momentTrackPos ? `${momentTrackPos} · ` : ""}
                {pendingMomentTrack.title}
              </span>
            )}
          </div>
        )}
        {showUnmappedDiscNote && (
          <p className="mb-2 font-mono text-[10px] tracking-[0.04em] text-[rgba(246,241,232,0.56)]">
            Full tracklist · tracks aren&apos;t split by disc
          </p>
        )}
        <TracklistView
          mode={activeSides.length > 0 ? "sides" : "flat"}
          keyScope={releaseId}
          sides={activeSides}
          tracklist={release.tracklist}
          preview={previewAudio}
          highlightedPosition={pendingMomentTrackPos}
          onTrackPlay={handleTrackPlay}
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
      <div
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
          sheetOpen ? "min-h-0 flex-1" : ""
        } ${
          chromeCollapsed
            ? "px-3 pt-[calc(20px+env(safe-area-inset-top,0px))] pb-[calc(14px+env(safe-area-inset-bottom,0px))] sm:px-8 sm:pt-6 lg:pb-14"
            : sheetOpen
              ? "px-4 pb-5 pt-4 sm:px-8 sm:pt-6 lg:pb-14"
              : "px-4 pb-14 pt-4 sm:px-8 sm:pt-6"
        } ${pageExitClass}`}
      >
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
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 border-b border-transparent py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.74)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to {backLabel}
              </button>

              <div className="flex flex-wrap items-center gap-3">
                {showNav && (
                  <div className="inline-flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] text-[rgba(246,241,232,0.62)] tabular-nums">
                    <button
                      type="button"
                      aria-label="Previous release"
                      disabled={prevReleaseId === null || siblingExitDir !== null || isClosing}
                      onClick={() => prevReleaseId !== null && void navigateSibling(prevReleaseId, "prev")}
                      className="inline-flex items-center rounded-[2px] border border-[rgba(246,241,232,0.18)] px-1.5 py-1 text-[rgba(246,241,232,0.76)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8] disabled:opacity-30"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span>
                      {navIndex + 1} / {navReleases.length}
                    </span>
                    <button
                      type="button"
                      aria-label="Next release"
                      disabled={nextReleaseId === null || siblingExitDir !== null || isClosing}
                      onClick={() => nextReleaseId !== null && void navigateSibling(nextReleaseId, "next")}
                      className="inline-flex items-center rounded-[2px] border border-[rgba(246,241,232,0.18)] px-1.5 py-1 text-[rgba(246,241,232,0.76)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8] disabled:opacity-30"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Random spin"
                      title="Spin another random record"
                      disabled={navReleases.length <= 1 || siblingExitDir !== null || isClosing}
                      onClick={handleRandomSibling}
                      className="inline-flex items-center rounded-[2px] border border-[rgba(246,241,232,0.18)] px-1.5 py-1 text-[rgba(246,241,232,0.76)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8] active:scale-[0.97] disabled:opacity-30"
                    >
                      <Shuffle className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  aria-label="Copy share link"
                  title="Copy share link"
                  onClick={() => void handleCopyShareLink()}
                  className={`inline-flex items-center gap-1 border-b py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] transition ${
                    shareCopied
                      ? "border-[var(--detail-accent)] text-[#f6f1e8]"
                      : "border-transparent text-[rgba(246,241,232,0.72)] hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
                  }`}
                >
                  {shareCopied ? (
                    <>
                      <Check className="h-3 w-3 text-[var(--detail-accent)]" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="h-3 w-3" />
                      <span>Share</span>
                    </>
                  )}
                </button>
                {postcardDisc && (
                  <button
                    type="button"
                    aria-label="Download collector postcard"
                    title="Download collector postcard PNG"
                    disabled={postcardState === "saving"}
                    onClick={() => void handleDownloadPostcard()}
                    className={`inline-flex items-center gap-1 border-b py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] transition disabled:opacity-60 ${
                      postcardState === "saved"
                        ? "border-[var(--detail-accent)] text-[#f6f1e8]"
                        : "border-transparent text-[rgba(246,241,232,0.72)] hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
                    }`}
                  >
                    {postcardState === "saved" ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--detail-accent)]" />
                        <span>Saved</span>
                      </>
                    ) : (
                      <>
                        <ImageDown className="h-3 w-3" />
                        <span>{postcardState === "saving" ? "Saving…" : "Postcard"}</span>
                      </>
                    )}
                  </button>
                )}
                <a
                  href={`https://www.discogs.com/release/${release.release_id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 border-b border-transparent py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.72)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
                >
                  Discogs <ExternalLink className="h-3 w-3" />
                </a>
                {artistWebsite && (
                  <a
                    href={artistWebsite.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`${artistWebsite.artist} official website`}
                    title={`${artistWebsite.artist} official website`}
                    className="inline-flex items-center gap-1 border-b border-transparent py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.72)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]"
                  >
                    Website <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>

        <div
          className={
            sheetOpen
              ? "flex min-h-0 w-full min-w-0 flex-1 flex-col items-center justify-center gap-5 lg:grid lg:grid-cols-[47%_53%] lg:items-stretch lg:justify-start lg:gap-0"
              : "grid flex-1 grid-cols-1 gap-8 lg:grid-cols-[47%_53%] lg:gap-0"
          }
        >
          <div
            ref={stageColumnRef}
            className={`relative z-[1] flex flex-col items-center justify-start lg:sticky lg:top-8 lg:self-start lg:pr-8 lg:pt-12 ${
              sheetOpen ? "shrink-0 gap-0 pt-0 lg:gap-5" : "gap-5 pt-4"
            }`}
          >
            <VinylStage
              ref={vinylStageRef}
              releaseId={releaseId}
              title={release.title}
              coverSrc={coverSrc}
              coverPlaceholderSrc={release.cover_thumb_512 ?? null}
              backCoverSrc={release.back_cover_image ?? null}
              gatefoldSrc={release.gatefold_image}
              gatefoldCenterSrc={release.gatefold_center_image}
              gatefoldRightSrc={release.gatefold_right_image}
              gatefoldPanels={release.gatefold_panels}
              innerSleeves={release.inner_sleeves}
              pressing={stagePressing}
              activeDiscIdx={activeDiscIdx}
              activeDiscFace={discFace}
              playingDiscIdx={playingDiscIdx}
              playingDiscFace={playingDiscFace}
              discSides={discSides}
              tracklist={release.tracklist}
              preview={previewAudio}
              onPlayTrack={handleTrackPlay}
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
              initialMoment={initialMoment}
              onMomentChange={setStageMoment}
              onPortalFlightChange={handlePortalFlightChange}
            />
          </div>

          {sheetOpen && shownDisc && (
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
              className="mobile-disc-sheet mobile-sheet-enter flex min-h-0 w-full max-w-[560px] flex-initial flex-col overflow-hidden rounded-[4px] border border-[rgba(246,241,232,0.14)] border-t-2 border-t-[var(--detail-accent)] bg-[#15120f] shadow-[0_18px_40px_rgba(0,0,0,0.52)] lg:hidden"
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
                                {release.title}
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
                                  · {release.title}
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

          <div
            ref={rightGatefoldRef}
            className={
              hideOverviewForFocus
                ? "hidden lg:relative lg:flex lg:flex-col lg:pl-12 lg:pt-6"
                : "relative flex flex-col lg:pl-12 lg:pt-6"
            }
          >
            <span
              key={`divider-${releaseId}`}
              aria-hidden="true"
              data-testid="gatefold-divider"
              className={`gatefold-divider pointer-events-none absolute bottom-0 left-0 top-0 hidden w-px bg-[rgba(246,241,232,0.14)] lg:block ${dividerAnimClass}`}
            />

            {isDiscFocused && shownDisc && (
              <div
                data-testid="disc-focus-panel"
                className={`hidden lg:flex lg:flex-col lg:space-y-3.5 ${
                  contentExitClass || siblingExitClass || "disc-focus-enter"
                }`}
              >
                <div className="border-b border-[rgba(246,241,232,0.10)] pb-2.5">
                  <span className="block truncate font-serif text-sm italic text-[rgba(246,241,232,0.68)]">
                    {release.title}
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
                          {release.title}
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
                        Audio Preview
                      </div>
                    )}
                    {renderListenLinks()}
                  </div>
                )}

                <div className="border-t border-[rgba(246,241,232,0.12)] pt-3">
                  {renderTracklistBody()}
                </div>

                <div className="border-t border-[rgba(246,241,232,0.10)] pt-3 font-mono text-[10px] uppercase tracking-[0.07em]">
                  <button
                    type="button"
                    onClick={() => handleSelectDisc(-1)}
                    className="inline-flex items-center gap-1 text-[rgba(246,241,232,0.7)] transition hover:text-[#f6f1e8]"
                  >
                    <ArrowLeft className="h-3 w-3" />
                    Full Album Details
                  </button>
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
                  {release.title}
                </h1>

                <p className="flex flex-wrap items-center gap-x-1 font-serif text-[17px] italic text-[rgba(246,241,232,0.74)]">
                  {cleanArtists.length === 0
                    ? "Unknown Artist"
                    : cleanArtists.map((artist, idx) => {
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
                            {idx < cleanArtists.length - 1 && <span className="opacity-60">,</span>}
                          </span>
                        );
                      })}
                  {release.year ? <span className="opacity-70"> · {release.year}</span> : null}
                </p>

                {(release.series || formatEditionStamp(release.edition)) && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {release.series && (
                      <button
                        type="button"
                        onClick={() => onFilterSeries?.(release.series!.name)}
                        className="inline-flex items-center gap-1.5 rounded-[2px] border border-[rgba(246,241,232,0.22)] bg-[rgba(15,12,10,0.3)] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f6f1e8] transition hover:border-[var(--detail-accent)] hover:text-[var(--detail-accent)]"
                      >
                        <span>{release.series.name}</span>
                        <span className="text-[var(--detail-accent)]">
                          {mediaTypeLabel(release.series.media_type)}
                        </span>
                      </button>
                    )}
                    {formatEditionStamp(release.edition) && (
                      <span
                        data-testid="release-edition-badge"
                        className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/10 px-2.5 py-1 font-mono text-[10px] tracking-[0.06em] text-[#f6f1e8] tabular-nums"
                      >
                        <span className="uppercase tracking-[0.08em] text-[#d6a054]">Edition</span>
                        <span>{formatEditionStamp(release.edition)}</span>
                      </span>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-y border-[rgba(246,241,232,0.12)] py-2.5 font-mono text-[10.5px] tracking-[0.04em] text-[rgba(246,241,232,0.72)]">
                  {release.labels.slice(0, 2).map((lbl, i) => (
                    <span key={`${lbl.name}-${i}`}>
                      {lbl.name}
                      {lbl.catno ? ` · ${lbl.catno}` : ""}
                    </span>
                  ))}
                  {release.styles.slice(0, 3).map((s) => (
                    <span key={s} className="text-[var(--detail-accent)]">
                      {s}
                    </span>
                  ))}
                  {formatTags.slice(0, 4).map((f) => (
                    <span key={f}>{f}</span>
                  ))}
                </div>
              </div>

              <div className={`mt-6 space-y-6 ${bodyAnimClass}`}>
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(246,241,232,0.10)] pb-2">
                    {!showAllTracks && discSides.length > 0 && shownDisc ? (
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
                        {release.tracklist.filter((t) => t.type !== "heading").length})
                      </h2>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {hasAnyPreview && (
                        <span className="rounded-[2px] border border-[rgba(246,241,232,0.14)] px-1.5 py-px font-mono text-[8.8px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.56)]">
                          Audio Preview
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

                {release.videos.length > 0 && (
                  <section className="border-t border-[rgba(246,241,232,0.10)] pt-4">
                    <button
                      type="button"
                      aria-expanded={videosOpen}
                      onClick={() => setVideosOpen((open) => !open)}
                      className="inline-flex w-full items-center justify-between gap-2 py-1 font-mono text-[10.5px] uppercase tracking-[0.1em] text-[rgba(246,241,232,0.7)] transition hover:text-[#f6f1e8]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <Video className="h-3.5 w-3.5 text-[var(--detail-accent)]" />
                        <span>Videos ({release.videos.length})</span>
                      </span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 shrink-0 text-[rgba(246,241,232,0.52)] transition-transform duration-200 ${
                          videosOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                    {videosOpen && (
                      <ul className="mt-2 divide-y divide-[rgba(246,241,232,0.06)] text-xs">
                        {release.videos.map((v, i) => (
                          <li key={`${v.url}-${i}`} className="py-1.5">
                            <a
                              href={v.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 text-[rgba(246,241,232,0.85)] transition hover:text-[var(--detail-accent)]"
                            >
                              <span className="truncate">{v.title}</span>
                              <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

    </div>
    </OverlayHostProvider>
  );
}
