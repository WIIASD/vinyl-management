import { ArrowRight, Image as ImageIcon, Lamp, RotateCw, Volume2, VolumeX, X, ZoomIn } from "lucide-react";
import {
  type CSSProperties,
  forwardRef,
  Fragment,
  memo,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { withCoverWidth } from "../lib/coverUrl";
import {
  buildGrooveBands,
  computeNormalizedDiscRadius,
  findGrooveBandAtRadius,
  getDiscPlayingPlaybackRate,
  type GrooveBand,
} from "../lib/grooveBands";
import {
  isPeekingInnerSleeveEligible,
  resolvePeekingInnerSleeveImage,
} from "../lib/innerSleeveLayout";
import {
  flipLiquidSim,
  type LiquidMotionInput,
  pushLiquidMotion,
  renderLiquidSimFrame,
} from "../lib/liquidSim";
import {
  isNeedleDropSfxEnabled,
  playNeedleDropSfx,
  setNeedleDropSfxEnabled,
} from "../lib/needleDropAudio";
import type { ShowcaseListeningMoment } from "../lib/randomSpin";
import { prefersReducedMotion, useAnimatedMount } from "../lib/useAnimatedMount";
import { isBacklightEligible, useDiscLightInspection } from "../lib/waxInspection";
import {
  plexTrackDuration,
  type TrackPreviewState,
} from "../lib/useTrackPreviewAudio";
import {
  canAnimateElement,
  cancelTrackedAnimations,
  commitAndCancelAnimations,
  handoffFromLivePose,
  sampleLiveTransform,
  sampleLiveTranslate2D,
  sampleTrackedFlipPose,
  type TrackedFlipRun,
} from "../lib/waapiHandoff";
import {
  computeDiscLayout,
  type DiscFace,
  type DiscSideGroup,
  discName,
  getDiscSideLabels,
  hasMixedVinylSizes,
  MAX_STAGE_DISCS,
  PKG_PHYSICS,
  relativeDiscSize,
  type VinylDiscSpec,
  type VinylPackaging,
  type VinylPressingSpec,
} from "../lib/vinylPressing";
import type { InnerSleeve, TrackItem } from "../types";
import { ArtworkZoom } from "./ArtworkZoom";
import { CoverArt } from "./CoverArt";
import { GatefoldInterior } from "./GatefoldInterior";
import { InnerSleeveViewer } from "./InnerSleeveViewer";
import { PeekingInnerSleeve } from "./PeekingInnerSleeve";
import { GrooveBandOverlay, PlatterTonearm } from "./PlatterTonearm";
import { StageControlButton, StageControlGroup } from "./StageControls";
import {
  CassetteCase,
  CassetteShells,
  cassetteStageGeometry,
  cassetteStageVars,
  type CassetteStageGeometry,
} from "./CassetteShell";
import { VinylDiscSvg } from "./VinylDiscSvg";

export interface VinylStageHandle {
  retractDiscs: () => Promise<void>;
}

interface VinylStageProps {
  releaseId: number;
  title: string;
  coverSrc: string | null;
  /** Low-res cached cover shown immediately while full-res coverSrc loads. */
  coverPlaceholderSrc?: string | null;
  /** A photo of the back cover; when set, the cover gets a button that flips it over. */
  backCoverSrc?: string | null;
  /** Called once the full-size front cover has loaded or failed (null when there is none). */
  onCoverSettled?: (coverSrc: string | null) => void;
  gatefoldSrc?: string | null;
  gatefoldCenterSrc?: string | null;
  gatefoldRightSrc?: string | null;
  gatefoldPanels?: 2 | 3;
  innerSleeves?: InnerSleeve[];
  pressing: VinylPressingSpec;
  activeDiscIdx: number;
  activeDiscFace?: DiscFace;
  playingDiscIdx?: number | null;
  playingDiscFace?: DiscFace;
  discSides?: DiscSideGroup[][];
  tracklist?: TrackItem[];
  preview?: TrackPreviewState | null;
  onPlayTrack?: (track: TrackItem, previewKey: string) => void;
  onSelectDisc: (nextIdx: number) => void;
  /** Turns the pulled-out disc over; omit to hide the flip action. */
  onFlipDisc?: () => void;
  /** Greys out the flip button, e.g. while that disc is playing a preview. */
  flipDiscDisabled?: boolean;
  heroCoverRef: RefObject<HTMLDivElement>;
  enterDelayMs?: number;
  skipFanEnter?: boolean;
  holdForFlight?: boolean;
  isClosing?: boolean;
  animateMetaClass?: string;
  focusedMode?: boolean;
  isPlayingPreview?: boolean;
  suppressHint?: boolean;
  /** Optional initial "Hold to lamp" backlight state (controlled/initial hydration). */
  initialLampBacklight?: boolean;
  /** Optional listening moment deep-link pose hydrated cleanly on mount without fighting FLIP. */
  initialMoment?: ShowcaseListeningMoment | null;
  /** Called whenever the live physical pose (`disc`, `side`, `pulled`, `track`, `lamp`) changes. */
  onMomentChange?: (moment: ShowcaseListeningMoment) => void;
  onPortalFlightChange?: (active: boolean) => void;
}

interface DragPortalState {
  idx: number;
  disc: VinylDiscSpec;
  size: number;
  initialTransform: string;
  initialFilter: string;
  rotorTime: CSSNumberish | null;
  playbackRate: number;
  sideLabel?: string;
  isBackFace?: boolean;
}

const EMPTY_DISC_SIDES: DiscSideGroup[][] = [];
const EMPTY_TRACKLIST: TrackItem[] = [];

interface ActiveDragState {
  pointerId: number;
  pointerType: string;
  idx: number;
  slotIdx: number;
  el: HTMLDivElement;
  hitEl: SVGCircleElement;
  captureEl: HTMLElement | null;
  wasFront: boolean;
  phase: "pending" | "pull" | "portal";
  startClientX: number;
  startClientY: number;
  startTx: number;
  startTy: number;
  startRot: number;
  coverStartX: number;
  liveScale: number;
  baseW: number;
  baseH: number;
  portalSize: number;
  grabOffsetX: number;
  grabOffsetY: number;
  rightReturnThreshold: number;
  coverNudgedForReturn: boolean;
  lastCenterX: number;
  lastCenterY: number;
  lastMoveTime: number;
  lastClientX: number;
  lastClientY: number;
  lastVx: number;
  lastVy: number;
  hasVelSample: boolean;
  lastTiltDeg: number;
  captured: boolean;
  portalLiftStartTime: number;
  portalStartScale: number;
  portalStartRot: number;
  stageOriginCenterX: number;
  stageOriginCenterY: number;
}

const DRAG_THRESHOLD_PX = 8;
const PORTAL_THRESHOLD_PX = 28;
const PORTAL_LIFT_DURATION_MS = 180;
const PORTAL_DECODE_TIMEOUT_MS = 60;
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_PULL = "cubic-bezier(0.32, 0, 0.68, 1)";
const EASE_RETURN_BEAT1 = "cubic-bezier(0.28, 0.12, 0.35, 1)";
const EASE_RETURN_COVER = "cubic-bezier(0.33, 0, 0.3, 1)";
const EASE_RETURN_BEAT2 = "cubic-bezier(0.22, 0.85, 0.32, 1)";
const EASE_CLICK_PULL_BEAT1 = "cubic-bezier(0.36, 0.05, 0.45, 1)";
const EASE_CLICK_PULL_BEAT2 = "cubic-bezier(0.22, 0.86, 0.30, 1)";
const STAGE_HINT_STORAGE_KEY = "vinyl_stage_interact_hint_v1";
let memoryStageHintSeen = false;

function hasSeenStageHint(): boolean {
  if (memoryStageHintSeen) return true;
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(STAGE_HINT_STORAGE_KEY) === "1";
  } catch {
    return memoryStageHintSeen;
  }
}

function markStageHintSeen(): void {
  memoryStageHintSeen = true;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STAGE_HINT_STORAGE_KEY, "1");
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export function resetStageHintSeenForTest(): void {
  memoryStageHintSeen = false;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STAGE_HINT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function PackagingThickness({ packaging }: { packaging: VinylPackaging }) {
  if (packaging === "2lp" || packaging === "3lp") {
    return <span className="pkg-edge-right" aria-hidden="true" />;
  }
  if (packaging === "boxset") {
    return (
      <>
        <span className="pkg-spine" aria-hidden="true" />
        <span className="pkg-top-lid" aria-hidden="true" />
      </>
    );
  }
  return null;
}

export function getStageScale(packaging: VinylPackaging, swingWidth?: number): number {
  if (typeof window === "undefined" || window.innerWidth >= 640) return 1;
  const swing = swingWidth ?? PKG_PHYSICS[packaging].maxSwing;
  const avail = Math.max(280, window.innerWidth - 24);
  return Math.min(1, avail / swing);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function getSleevePortalThreshold(cur: Pick<ActiveDragState, "baseW" | "liveScale">): number {
  return Math.max(PORTAL_THRESHOLD_PX, Math.min(56, Math.round(cur.baseW * cur.liveScale * 0.2)));
}

function collectDecodableUrls(root: HTMLElement): string[] {
  const urls = new Set<string>();
  root.querySelectorAll("image").forEach((el) => {
    const href = el.getAttribute("href") || el.getAttribute("xlink:href") || "";
    if (href) urls.add(href);
  });
  root.querySelectorAll("img").forEach((el) => {
    const src = el.currentSrc || el.getAttribute("src") || "";
    if (src) urls.add(src);
  });
  return Array.from(urls);
}

function clearElementAnims(el: HTMLElement | null): void {
  cancelTrackedAnimations(el);
}

function canAnimate(el: HTMLElement | null): boolean {
  return canAnimateElement(el);
}

const CASSETTE_SINK_MS = 230;
const JEWEL_HINGE_PX = 40;

/** Slides the stage's standing tape shells straight back down into their case before it flies off. */
function sinkCassetteShells(stageEl: HTMLElement | null, g: CassetteStageGeometry): Promise<void> {
  const allShells = Array.from(stageEl?.querySelectorAll<HTMLElement>(".cassette-shell") ?? []);
  if (allShells.length === 0 || prefersReducedMotion()) return Promise.resolve();
  // Batch all style reads before launching WAAPI animations.
  const entries = allShells
    .filter((el) => canAnimate(el))
    .map((el) => {
      const cs = getComputedStyle(el);
      return {
        el,
        hidden: cs.visibility === "hidden",
        opacity: Number(cs.opacity || "1"),
        startTf: liveTransform(el, "translateY(0px)"),
        i: Number(el.dataset.shellIdx) || 0,
      };
    })
    .filter((entry) => !entry.hidden);
  if (entries.length === 0) return Promise.resolve();
  return Promise.all(
    entries.map(
      ({ el, opacity, startTf, i }) =>
        new Promise<void>((resolve) => {
          const sunk = `translateY(${g.rise + i * g.step}px)`;
          const anim = el.animate(
            [
              { transform: startTf, opacity },
              { transform: sunk, opacity: 1, offset: 0.85 },
              { transform: sunk, opacity: 0 },
            ],
            { duration: CASSETTE_SINK_MS, delay: i * 25, easing: "cubic-bezier(0.4, 0, 0.85, 0.55)", fill: "forwards" },
          );
          anim.onfinish = () => resolve();
          window.setTimeout(resolve, CASSETTE_SINK_MS + i * 25 + 40);
        }),
    ),
  ).then(() => undefined);
}

function liveTransform(el: HTMLElement, fallback: string): string {
  return sampleLiveTransform(el, fallback);
}

function readLiveTranslateRotate(
  el: HTMLElement,
  fallbackX: number,
  fallbackY: number,
  fallbackRot: number,
): { x: number; y: number; rot: number } {
  const sampled = sampleLiveTranslate2D(el, { x: fallbackX, y: fallbackY, rotDeg: fallbackRot });
  return { x: sampled.x, y: sampled.y, rot: sampled.rotDeg };
}

function formatPortalTransform(
  cx: number,
  cy: number,
  size: number,
  scale: number,
  rotDeg: number,
): string {
  const half = size / 2;
  return `translate3d(${(cx - half).toFixed(2)}px, ${(cy - half).toFixed(2)}px, 0) scale(${scale}) rotate(${rotDeg.toFixed(2)}deg)`;
}

function formatDropShadow(
  x: number,
  y: number,
  blur: number,
  alpha: number,
  scale = 1,
): string {
  const sx = Number((x * scale).toFixed(2));
  const sy = Number((y * scale).toFixed(2));
  const sb = Number((blur * scale).toFixed(2));
  return `drop-shadow(${sx}px ${sy}px ${sb}px rgba(0, 0, 0, ${alpha}))`;
}

function readRotorTime(root: HTMLElement | null): CSSNumberish | null {
  if (!root) return null;
  const rotor = root.querySelector<HTMLElement | SVGElement>(".disc-rotor");
  if (!rotor || typeof rotor.getAnimations !== "function") return null;
  const anim = rotor.getAnimations()[0];
  return anim?.currentTime ?? null;
}

function applyDiscPlaybackRate(root: HTMLElement | null, rate: number): void {
  if (!root) return;
  const rotors = root.querySelectorAll<HTMLElement | SVGElement>(".disc-rotor");
  rotors.forEach((rotor) => {
    if (typeof rotor.getAnimations !== "function") return;
    rotor.getAnimations().forEach((anim) => {
      if (typeof anim.updatePlaybackRate === "function") {
        try {
          anim.updatePlaybackRate(rate);
        } catch {
          // Ignore engines rejecting playback rate updates
        }
      }
    });
  });
}

function applyRotorTime(
  root: HTMLElement | null,
  time: CSSNumberish | null,
  playbackRate?: number,
): void {
  if (!root) return;
  const rotors = root.querySelectorAll<HTMLElement | SVGElement>(".disc-rotor");
  rotors.forEach((rotor) => {
    if (typeof rotor.getAnimations !== "function") return;
    rotor.getAnimations().forEach((anim) => {
      if (time !== null) {
        try {
          anim.currentTime = time;
        } catch {
          // Ignore engines that reject CSSNumberish sync on CSS animations
        }
      }
      if (playbackRate !== undefined && typeof anim.updatePlaybackRate === "function") {
        try {
          anim.updatePlaybackRate(playbackRate);
        } catch {
          // Ignore engines rejecting playback rate updates
        }
      }
    });
  });
}

function measureLiveScale(stageEl: HTMLElement | null, fallback: number): number {
  if (!stageEl || stageEl.offsetWidth <= 0) return fallback || 1;
  const w = stageEl.getBoundingClientRect().width;
  return w > 0 ? w / stageEl.offsetWidth : fallback || 1;
}

export const VinylStage = memo(forwardRef<VinylStageHandle, VinylStageProps>(function VinylStage(
  {
    releaseId,
    title,
    coverSrc,
    coverPlaceholderSrc,
    backCoverSrc = null,
    onCoverSettled,
    gatefoldSrc,
    gatefoldCenterSrc,
    gatefoldRightSrc,
    gatefoldPanels,
    innerSleeves,
    pressing,
    activeDiscIdx,
    activeDiscFace = "front",
    playingDiscIdx = null,
    playingDiscFace = "front",
    discSides = EMPTY_DISC_SIDES,
    tracklist = EMPTY_TRACKLIST,
    preview = null,
    onPlayTrack,
    onSelectDisc,
    onFlipDisc,
    flipDiscDisabled = false,
    heroCoverRef,
    enterDelayMs,
    skipFanEnter = false,
    holdForFlight = false,
    isClosing = false,
    animateMetaClass = "",
    focusedMode = false,
    isPlayingPreview = false,
    suppressHint = false,
    initialLampBacklight = false,
    initialMoment = null,
    onMomentChange,
    onPortalFlightChange,
  },
  ref,
) {
  const phys = PKG_PHYSICS[pressing.packaging];
  // Keyed by release so the next record opens on its front; closing turns the cover back over.
  const backCoverKey = backCoverSrc ? `${releaseId}:${backCoverSrc}` : null;
  const [flippedCoverKey, setFlippedCoverKey] = useState<string | null>(null);
  const [requestedBackCoverKey, setRequestedBackCoverKey] = useState<string | null>(null);
  const [zoom, setZoom] = useState<"cover" | "disc" | null>(null);
  const showingBackCover = backCoverKey !== null && flippedCoverKey === backCoverKey && !isClosing;
  const backCoverMounted =
    backCoverKey !== null && (showingBackCover || requestedBackCoverKey === backCoverKey);
  const isCassette = !pressing.hasDisc && pressing.unit === "Cassette";
  const cassette = useMemo(
    () =>
      isCassette
        ? cassetteStageGeometry(pressing.discCount, pressing.discCount > 1 || pressing.isBoxSet)
        : null,
    [isCassette, pressing.discCount, pressing.isBoxSet],
  );
  const cassetteWidth = cassette?.width;
  // A jewel case's hinge stands out left of the cover, so the stage makes room for it.
  const jewelHinge = pressing.cdCase === "jewel" ? JEWEL_HINGE_PX : 0;
  const swingWidth = cassetteWidth ?? (jewelHinge ? phys.maxSwing + jewelHinge : undefined);
  const totalDiscs = pressing.discs.length;
  const totalPages = Math.max(1, Math.ceil(totalDiscs / MAX_STAGE_DISCS));
  const [manualPageState, setManualPageState] = useState<{
    releaseId: number;
    page: number;
    forActiveIdx: number;
    pageSwitched: boolean;
  }>({
    releaseId,
    page: 0,
    forActiveIdx: -1,
    pageSwitched: false,
  });
  const effectivePage = useMemo(() => {
    if (totalPages <= 1) return 0;
    const activePage = activeDiscIdx >= 0 ? Math.floor(activeDiscIdx / MAX_STAGE_DISCS) : -1;
    const clampPage = (p: number) => Math.min(totalPages - 1, Math.max(0, p));
    if (manualPageState.releaseId === releaseId && manualPageState.forActiveIdx === activeDiscIdx) {
      return clampPage(manualPageState.page);
    }
    if (activePage >= 0) return clampPage(activePage);
    return manualPageState.releaseId === releaseId ? clampPage(manualPageState.page) : 0;
  }, [totalPages, activeDiscIdx, manualPageState, releaseId]);
  const pageStart = effectivePage * MAX_STAGE_DISCS;
  const pageEnd = Math.min(totalDiscs, pageStart + MAX_STAGE_DISCS);
  const visibleDiscs = useMemo(
    () => pressing.discs.slice(pageStart, pageEnd),
    [pressing.discs, pageStart, pageEnd],
  );
  const localActiveIdx =
    activeDiscIdx >= pageStart && activeDiscIdx < pageEnd ? activeDiscIdx - pageStart : -1;
  const localPlayingIdx =
    playingDiscIdx !== null && playingDiscIdx >= pageStart && playingDiscIdx < pageEnd
      ? playingDiscIdx - pageStart
      : null;
  const pagerUnitPlural = useMemo(
    () =>
      pressing.discs.some((d) => d.medium) || hasMixedVinylSizes(pressing.discs)
        ? "Discs"
        : pressing.isVinyl
          ? "LPs"
          : `${pressing.unit}s`,
    [pressing.discs, pressing.isVinyl, pressing.unit],
  );
  const hasSmallVinyl = useMemo(
    () => pressing.discs.some((d) => relativeDiscSize(d, pressing.size) === "7in"),
    [pressing.discs, pressing.size],
  );
  const layout = useMemo(
    () => computeDiscLayout(pressing.packaging, visibleDiscs.length),
    [pressing.packaging, visibleDiscs.length],
  );
  const [stageScale, setStageScale] = useState<number>(() =>
    getStageScale(pressing.packaging, swingWidth),
  );
  const [dragPortal, setDragPortal] = useState<DragPortalState | null>(null);
  const [portalReady, setPortalReady] = useState(false);
  const [displayedFaces, setDisplayedFaces] = useState<Record<number, DiscFace>>({});
  const [innerSleeveOpenIdx, setInnerSleeveOpenIdx] = useState<number | null>(null);
  const [sleevesRetracted, setSleevesRetracted] = useState(false);
  const [hoveredGrooveBandKey, setHoveredGrooveBandKey] = useState<string | null>(null);
  const [needleSfxEnabled, setNeedleSfxEnabled] = useState<boolean>(() => isNeedleDropSfxEnabled());
  const [lampBacklight, setLampBacklight] = useState<boolean>(() =>
    Boolean(initialLampBacklight || initialMoment?.lamp),
  );
  const [showInteractHint, setShowInteractHint] = useState(false);
  const { mounted: hintMounted, exiting: hintExiting } = useAnimatedMount(showInteractHint, 200);
  const isCoarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;

  const stageRef = useRef<HTMLDivElement | null>(null);
  const portalElRef = useRef<HTMLDivElement | null>(null);
  const discRefs = useRef<Array<HTMLDivElement | null>>([]);
  const flipperRefs = useRef<Array<HTMLDivElement | null>>([]);
  const prevDiscIdxRef = useRef<number>(-1);
  const flipTimersRef = useRef<Record<number, number>>({});
  const flipAnimsRef = useRef<Record<number, Animation | null>>({});
  const flipTokensRef = useRef<Record<number, number>>({});
  const flipRunsRef = useRef<Record<number, TrackedFlipRun>>({});
  const lastScheduledFaceRef = useRef<Record<number, DiscFace>>({});
  const prevFlipActiveIdxRef = useRef<number>(-1);
  const prevFlipReleaseIdRef = useRef<number>(releaseId);
  const displayedFacesRef = useRef<Record<number, DiscFace>>(displayedFaces);
  displayedFacesRef.current = displayedFaces;
  const playingDiscIdxRef = useRef<number | null>(playingDiscIdx);
  playingDiscIdxRef.current = playingDiscIdx;
  const isPlayingPreviewRef = useRef<boolean>(isPlayingPreview);
  isPlayingPreviewRef.current = isPlayingPreview;
  const discSidesRef = useRef(discSides);
  discSidesRef.current = discSides;
  const isVinylRef = useRef(pressing.isVinyl);
  isVinylRef.current = pressing.isVinyl;
  const focusSeqRef = useRef<number>(0);
  const enterDelayMsRef = useRef(enterDelayMs);
  enterDelayMsRef.current = enterDelayMs;
  const skipFanEnterRef = useRef(skipFanEnter);
  skipFanEnterRef.current = skipFanEnter;
  const physRef = useRef(phys);
  physRef.current = phys;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const stageScaleRef = useRef(stageScale);
  stageScaleRef.current = stageScale;
  const activeDiscIdxRef = useRef(activeDiscIdx);
  activeDiscIdxRef.current = activeDiscIdx;
  const localActiveIdxRef = useRef(localActiveIdx);
  localActiveIdxRef.current = localActiveIdx;
  const pageStartRef = useRef(pageStart);
  pageStartRef.current = pageStart;
  const visibleCountRef = useRef(visibleDiscs.length);
  visibleCountRef.current = visibleDiscs.length;
  const prevFanContextRef = useRef<{
    releaseId: number;
    packaging: VinylPackaging;
    totalDiscs: number;
    page: number;
  }>({
    releaseId,
    packaging: pressing.packaging,
    totalDiscs,
    page: effectivePage,
  });
  const isClosingRef = useRef(isClosing);
  isClosingRef.current = isClosing;
  const suppressHintRef = useRef(suppressHint);
  suppressHintRef.current = suppressHint;
  const holdForFlightRef = useRef(holdForFlight);
  holdForFlightRef.current = holdForFlight;
  const discSpecsRef = useRef(pressing.discs);
  discSpecsRef.current = pressing.discs;
  const activeGrooveBandsRef = useRef<readonly GrooveBand[]>([]);
  const onSelectDiscRef = useRef(onSelectDisc);
  onSelectDiscRef.current = onSelectDisc;
  const onFlipDiscRef = useRef(onFlipDisc);
  onFlipDiscRef.current = onFlipDisc;
  const onMomentChangeRef = useRef(onMomentChange);
  onMomentChangeRef.current = onMomentChange;
  const hydratedMomentKeyRef = useRef<string | null>(null);
  const prevLampReleaseIdRef = useRef<number>(releaseId);
  const prevLampActiveDiscIdxRef = useRef<number>(activeDiscIdx);
  const prevInitialLampPropRef = useRef<boolean>(initialLampBacklight);
  const lastEmittedMomentKeyRef = useRef<string | null>(null);

  const isMountedRef = useRef(true);
  const isRetractingRef = useRef(false);
  const dragLandingIdxRef = useRef(-1);
  const dragReturnIdxRef = useRef(-1);
  const justDraggedRef = useRef(false);
  const justDraggedTimerRef = useRef<number | null>(null);
  const landingSeqRef = useRef(0);
  const isLandingRef = useRef(false);
  const landingDiscIdxRef = useRef(-1);
  const landingWasFrontRef = useRef(false);
  const landingReturningToSleeveRef = useRef(false);
  const portalAnimRef = useRef<Animation | null>(null);
  const portalLandingTimerRef = useRef<number | null>(null);
  const portalReadyRef = useRef(false);
  const portalRevealSeqRef = useRef(0);
  const portalRevealTimerRef = useRef<number | null>(null);
  const portalRevealRafRef = useRef<number | null>(null);
  const portalLiftRafRef = useRef<number | null>(null);
  const tugAnimRef = useRef<Animation | null>(null);
  const latestPortalTransformRef = useRef("");
  const latestPortalFilterRef = useRef("");
  const dragStateRef = useRef<ActiveDragState | null>(null);
  const detachWindowListenersRef = useRef<(() => void) | null>(null);
  const hoverLiquidRef = useRef<{ idx: number; x: number; y: number; t: number } | null>(null);
  const releaseIdRef = useRef(releaseId);
  releaseIdRef.current = releaseId;

  const pushLiquid = useCallback((idx: number, input: LiquidMotionInput) => {
    if (discSpecsRef.current[idx]?.finish !== "liquid") return;
    pushLiquidMotion(`${releaseIdRef.current}-${idx}`, input);
  }, []);

  const flipLiquid = useCallback((idx: number, dir: 1 | -1, applyImpulse = true) => {
    if (discSpecsRef.current[idx]?.finish !== "liquid") return;
    flipLiquidSim(`${releaseIdRef.current}-${idx}`, dir, applyImpulse);
  }, []);

  /**
   * Prepares a previously hidden/paused in-stage disc right before revealing it from a
   * drag portal handoff: synchronously removes `data-disc-paused` (unpausing `.disc-rotor`
   * on the exact swap frame), paints the latest shared liquid sim frame onto its canvas,
   * and syncs rotor time/playback rate.
   */
  const syncDiscBeforeReveal = useCallback(
    (
      el: HTMLElement | null,
      globalIdx: number,
      rotorTime: CSSNumberish | null,
      playbackRate?: number,
    ) => {
      if (!el) return;
      el.removeAttribute("data-disc-paused");
      if (discSpecsRef.current[globalIdx]?.finish === "liquid") {
        const canvas = el.querySelector<HTMLCanvasElement>("canvas.vinyl-liquid-canvas");
        renderLiquidSimFrame(`${releaseIdRef.current}-${globalIdx}`, canvas);
      }
      applyRotorTime(el, rotorTime, playbackRate);
    },
    [],
  );

  const cancelTugAnim = useCallback((mode: "cancel" | "unwind" | "commit" = "cancel") => {
    const anim = tugAnimRef.current;
    tugAnimRef.current = null;
    if (!anim) return;
    const discEl = discRefs.current[0] ?? null;
    if (mode === "commit") {
      commitAndCancelAnimations(discEl, { trackedOnly: [anim], commitTransform: true });
      return;
    }
    if (mode === "unwind" && discEl && canAnimate(discEl)) {
      const restTf = restTransformRef.current(0);
      const liveTf = sampleLiveTransform(discEl, "");
      if (liveTf && liveTf !== restTf) {
        const unwind = handoffFromLivePose(
          discEl,
          [{ transform: liveTf }, { transform: restTf }],
          { duration: 180, easing: EASE_OUT },
          { prevAnim: anim, trackedOnly: true },
        );
        if (unwind) {
          tugAnimRef.current = unwind;
          unwind.onfinish = () => {
            if (tugAnimRef.current === unwind) tugAnimRef.current = null;
          };
        }
        return;
      }
    }
    cancelTrackedAnimations(discEl, { trackedOnly: [anim] });
  }, []);

  const dismissInteractHint = useCallback(
    (persist = true) => {
      cancelTugAnim("unwind");
      setShowInteractHint(false);
      if (persist) markStageHintSeen();
    },
    [cancelTugAnim],
  );

  useEffect(() => {
    if (activeDiscIdx !== -1 || dragPortal !== null) {
      dismissInteractHint(true);
      return;
    }
    if (
      isClosing ||
      suppressHint ||
      holdForFlight ||
      pressing.discs.length === 0 ||
      hasSeenStageHint()
    ) {
      cancelTugAnim();
      setShowInteractHint(false);
      return;
    }

    const curPhys = physRef.current;
    const reduced = prefersReducedMotion();
    const fanDoneMs = reduced
      ? 180
      : (enterDelayMsRef.current ?? curPhys.discDelay) + curPhys.discDur + 220;

    let autoDismissTimer: number | null = null;
    const showTimer = window.setTimeout(() => {
      if (
        !isMountedRef.current ||
        isClosingRef.current ||
        suppressHintRef.current ||
        holdForFlightRef.current ||
        isRetractingRef.current ||
        activeDiscIdxRef.current !== -1 ||
        dragStateRef.current ||
        hasSeenStageHint()
      ) {
        return;
      }

      setShowInteractHint(true);

      const discEl = discRefs.current[0];
      if (!reduced && canAnimate(discEl) && discEl) {
        const baseTx = layoutRef.current.offsets[0] ?? 120;
        const baseAng = layoutRef.current.angles[0] ?? 0;
        cancelTugAnim();
        const anim = discEl.animate(
          [
            {
              transform: `translateX(${baseTx}px) translateY(0px) rotate(${baseAng}deg) scale(1)`,
              offset: 0,
            },
            {
              transform: `translateX(${baseTx + 18}px) translateY(-1.5px) rotate(${baseAng + 2.4}deg) scale(1)`,
              offset: 0.42,
            },
            {
              transform: `translateX(${baseTx + 18}px) translateY(-1.5px) rotate(${baseAng + 2.4}deg) scale(1)`,
              offset: 0.56,
            },
            {
              transform: `translateX(${baseTx}px) translateY(0px) rotate(${baseAng}deg) scale(1)`,
              offset: 1,
            },
          ],
          { duration: 920, easing: "cubic-bezier(0.36, 0.08, 0.24, 1)" },
        );
        tugAnimRef.current = anim;
        anim.onfinish = () => {
          if (tugAnimRef.current === anim) tugAnimRef.current = null;
        };
        if (discSpecsRef.current[0]?.finish === "liquid") {
          pushLiquid(0, { discAccelX: 2.4, discAccelY: 0, kickX: 0.35 });
        }
      }

      autoDismissTimer = window.setTimeout(() => {
        dismissInteractHint(true);
      }, 6500);
    }, fanDoneMs);

    return () => {
      window.clearTimeout(showTimer);
      if (autoDismissTimer !== null) window.clearTimeout(autoDismissTimer);
      cancelTugAnim();
    };
  }, [
    releaseId,
    activeDiscIdx,
    isClosing,
    suppressHint,
    holdForFlight,
    pressing.packaging,
    pressing.discs.length,
    dragPortal,
    dismissInteractHint,
    cancelTugAnim,
    pushLiquid,
  ]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const portalActive = dragPortal !== null;
  useLayoutEffect(() => {
    onPortalFlightChange?.(portalActive);
  }, [portalActive, onPortalFlightChange]);

  useEffect(() => () => onPortalFlightChange?.(false), [onPortalFlightChange]);

  useEffect(() => {
    const update = () => setStageScale(getStageScale(pressing.packaging, swingWidth));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [pressing.packaging, swingWidth]);

  useEffect(() => {
    for (let slotIdx = 0; slotIdx < visibleDiscs.length; slotIdx++) {
      const el = discRefs.current[slotIdx];
      if (!el) continue;
      const globalIdx = pageStart + slotIdx;
      const rate = getDiscPlayingPlaybackRate(
        visibleDiscs[slotIdx],
        isPlayingPreview && playingDiscIdx === globalIdx,
      );
      applyDiscPlaybackRate(el, rate);
    }
    if (portalElRef.current && dragPortal) {
      const rate = getDiscPlayingPlaybackRate(
        dragPortal.disc,
        isPlayingPreview && playingDiscIdx === dragPortal.idx,
      );
      applyDiscPlaybackRate(portalElRef.current, rate);
    }
  }, [
    isPlayingPreview,
    playingDiscIdx,
    releaseId,
    activeDiscIdx,
    pageStart,
    visibleDiscs,
    dragPortal,
  ]);

  const restTransform = useCallback(
    (i: number) =>
      `translateX(${layout.offsets[i] ?? 120}px) translateY(0px) rotate(${layout.angles[i] ?? 0}deg) scale(1)`,
    [layout],
  );

  const tuckTransform = useCallback(
    (j: number) =>
      `translateX(${layout.tuckBase + j * layout.tuckStep}px) translateY(0px) rotate(${Math.round((layout.angles[j] ?? 0) * 0.5)}deg) scale(1)`,
    [layout],
  );

  const apexTransform = useCallback(
    (i: number, ySign = -1) => {
      const [ax, ay] = layout.apex[i] ?? [220, -24];
      return `translateX(${ax}px) translateY(${ySign * Math.abs(ay)}px) rotate(${ySign < 0 ? 10 : -8}deg) scale(1)`;
    },
    [layout],
  );

  const frontTransform = `translateX(${phys.frontX}px) translateY(-8px) rotate(0deg) scale(${phys.frontScale})`;
  const restTransformRef = useRef(restTransform);
  restTransformRef.current = restTransform;
  const tuckTransformRef = useRef(tuckTransform);
  tuckTransformRef.current = tuckTransform;
  const apexTransformRef = useRef(apexTransform);
  apexTransformRef.current = apexTransform;
  const frontTransformRef = useRef(frontTransform);
  frontTransformRef.current = frontTransform;

  const sampleFlipPose = useCallback((i: number): { deg: number; scale: number } | null => {
    const slotIdx = i - pageStartRef.current;
    const flipperEl =
      slotIdx >= 0 && slotIdx < visibleCountRef.current ? flipperRefs.current[slotIdx] : null;
    return sampleTrackedFlipPose(flipperEl, flipAnimsRef.current[i], flipRunsRef.current[i]);
  }, []);

  const detachFlipForHandoff = useCallback((i: number): Animation | null => {
    flipTokensRef.current[i] = (flipTokensRef.current[i] ?? 0) + 1;
    const timer = flipTimersRef.current[i];
    if (timer !== undefined) {
      window.clearTimeout(timer);
      delete flipTimersRef.current[i];
    }
    const anim = flipAnimsRef.current[i] ?? null;
    if (anim) {
      anim.onfinish = null;
      flipAnimsRef.current[i] = null;
    }
    delete flipRunsRef.current[i];
    return anim;
  }, []);

  const clearFlipForDisc = useCallback((i: number) => {
    const prevAnim = detachFlipForHandoff(i);
    if (prevAnim) {
      prevAnim.cancel();
    }
    const slotIdx = i - pageStartRef.current;
    const flipperEl =
      slotIdx >= 0 && slotIdx < visibleCountRef.current ? flipperRefs.current[slotIdx] : null;
    if (flipperEl) {
      flipperEl.style.transform = "";
    }
  }, [detachFlipForHandoff]);

  const clearAllFlips = useCallback(() => {
    const keys = new Set<number>([
      ...Object.keys(flipTokensRef.current).map(Number),
      ...Object.keys(flipTimersRef.current).map(Number),
      ...Object.keys(flipAnimsRef.current).map(Number),
      ...Object.keys(flipRunsRef.current).map(Number),
    ]);
    keys.forEach((idx) => clearFlipForDisc(idx));
  }, [clearFlipForDisc]);

  useEffect(() => () => clearAllFlips(), [clearAllFlips]);

  const startUnwindFlip = useCallback(
    (
      discIdx: number,
      token: number,
      startDeg: number,
      startScale: number,
      prevAnim: Animation | null = null,
    ) => {
      if (!isMountedRef.current || flipTokensRef.current[discIdx] !== token) {
        prevAnim?.cancel();
        return;
      }
      const slotIdx = discIdx - pageStartRef.current;
      const flipperEl =
        slotIdx >= 0 && slotIdx < visibleCountRef.current ? flipperRefs.current[slotIdx] : null;
      if (
        isClosingRef.current ||
        holdForFlightRef.current ||
        prefersReducedMotion() ||
        !flipperEl ||
        typeof flipperEl.animate !== "function"
      ) {
        prevAnim?.cancel();
        if (flipperEl) flipperEl.style.transform = "";
        return;
      }

      const durationMs = Math.max(120, Math.round(410 * Math.min(1, Math.abs(startDeg) / 89)));
      const fromTransform = `rotateY(${startDeg.toFixed(2)}deg) scale(${startScale.toFixed(4)})`;
      const unwind = handoffFromLivePose(
        flipperEl,
        [{ transform: fromTransform }, { transform: "rotateY(0deg) scale(1)" }],
        {
          duration: durationMs,
          easing: "cubic-bezier(0, 0, 0.58, 1)",
          fill: "forwards",
        },
        { prevAnim },
      );
      if (!unwind) return;
      flipRunsRef.current[discIdx] = {
        phase: 2,
        fromDeg: startDeg,
        toDeg: 0,
        fromScale: startScale,
        toScale: 1,
        startPerfMs: performance.now(),
        durationMs,
      };
      flipAnimsRef.current[discIdx] = unwind;

      let finished = false;
      const onFinish = () => {
        if (finished) return;
        finished = true;
        if (flipTimersRef.current[discIdx] !== undefined) {
          window.clearTimeout(flipTimersRef.current[discIdx]);
          delete flipTimersRef.current[discIdx];
        }
        if (flipTokensRef.current[discIdx] !== token) return;
        flipperEl.style.transform = "";
        unwind.onfinish = null;
        unwind.cancel();
        delete flipRunsRef.current[discIdx];
        if (flipAnimsRef.current[discIdx] === unwind) {
          flipAnimsRef.current[discIdx] = null;
        }
      };
      unwind.onfinish = onFinish;
      flipTimersRef.current[discIdx] = window.setTimeout(onFinish, durationMs + 90);
    },
    [],
  );

  const startTwoPhaseFlip = useCallback(
    (
      discIdx: number,
      toFace: DiscFace,
      token: number,
      resume?: { startDeg?: number; startScale?: number; prevAnim?: Animation | null },
    ) => {
      const prevAnim = resume?.prevAnim ?? null;
      if (!isMountedRef.current || flipTokensRef.current[discIdx] !== token) {
        prevAnim?.cancel();
        return;
      }
      if (isClosingRef.current || holdForFlightRef.current) {
        prevAnim?.cancel();
        return;
      }

      const slotIdx = discIdx - pageStartRef.current;
      const flipperEl =
        slotIdx >= 0 && slotIdx < visibleCountRef.current ? flipperRefs.current[slotIdx] : null;
      const nextRate = getDiscPlayingPlaybackRate(
        discSpecsRef.current[discIdx],
        isPlayingPreviewRef.current && playingDiscIdxRef.current === discIdx,
      );

      if (prefersReducedMotion() || !flipperEl || typeof flipperEl.animate !== "function") {
        prevAnim?.cancel();
        const savedTime = readRotorTime(flipperEl);
        flipLiquid(discIdx, toFace === "back" ? 1 : -1, false);
        displayedFacesRef.current = { ...displayedFacesRef.current, [discIdx]: toFace };
        setDisplayedFaces((prev) =>
          prev[discIdx] === toFace ? prev : { ...prev, [discIdx]: toFace },
        );
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            if (flipTokensRef.current[discIdx] !== token) return;
            const liveSlot = discIdx - pageStartRef.current;
            const liveFlipper =
              liveSlot >= 0 && liveSlot < visibleCountRef.current
                ? flipperRefs.current[liveSlot]
                : null;
            applyRotorTime(liveFlipper, savedTime, nextRate);
          });
        } else {
          applyRotorTime(flipperEl, savedTime, nextRate);
        }
        return;
      }

      const dir = toFace === "back" ? 1 : -1;
      // A flat SVG disappears at 90 degrees. Keep a thin edge visible through the swap.
      const edgeDeg = dir * 89;
      const startDeg = resume?.startDeg ?? 0;
      const startScale = resume?.startScale ?? 1;
      const resuming = Math.abs(startDeg) >= 0.5;
      const phase1Ms = resuming
        ? Math.max(90, Math.round(410 * Math.min(1, Math.abs(edgeDeg - startDeg) / 89)))
        : 410;
      const phase2Ms = 410;
      const startTransform = resuming
        ? `rotateY(${startDeg.toFixed(2)}deg) scale(${startScale.toFixed(4)})`
        : "rotateY(0deg) scale(1)";

      const p1 = handoffFromLivePose(
        flipperEl,
        [
          { transform: startTransform },
          { transform: `rotateY(${edgeDeg}deg) scale(1.03)` },
        ],
        {
          duration: phase1Ms,
          easing: "cubic-bezier(0.42, 0, 1, 1)",
          fill: "forwards",
        },
        { prevAnim },
      );
      if (!p1) return;
      flipRunsRef.current[discIdx] = {
        phase: 1,
        fromDeg: resuming ? startDeg : 0,
        toDeg: edgeDeg,
        fromScale: resuming ? startScale : 1,
        toScale: 1.03,
        startPerfMs: performance.now(),
        durationMs: phase1Ms,
      };
      flipAnimsRef.current[discIdx] = p1;

      let p1Finished = false;
      const onP1Finish = () => {
        if (p1Finished) return;
        p1Finished = true;
        if (flipTimersRef.current[discIdx] !== undefined) {
          window.clearTimeout(flipTimersRef.current[discIdx]);
          delete flipTimersRef.current[discIdx];
        }
        if (!isMountedRef.current || flipTokensRef.current[discIdx] !== token) return;

        const savedTime = readRotorTime(flipperEl);
        const rateNow = getDiscPlayingPlaybackRate(
          discSpecsRef.current[discIdx],
          isPlayingPreviewRef.current && playingDiscIdxRef.current === discIdx,
        );
        const p1StartTime = p1.startTime;
        flipLiquid(discIdx, dir, true);
        displayedFacesRef.current = { ...displayedFacesRef.current, [discIdx]: toFace };
        flushSync(() => {
          setDisplayedFaces((prev) =>
            prev[discIdx] === toFace ? prev : { ...prev, [discIdx]: toFace },
          );
        });
        applyRotorTime(flipperEl, savedTime, rateNow);

        // Install the reveal before cancelling the outgoing transform.
        const p2 = handoffFromLivePose(
          flipperEl,
          [
            { transform: `rotateY(${-edgeDeg}deg) scale(1.03)` },
            { transform: "rotateY(0deg) scale(1)" },
          ],
          {
            duration: phase2Ms,
            easing: "cubic-bezier(0, 0, 0.58, 1)",
            fill: "forwards",
          },
          { prevAnim: p1 },
        );
        if (!p2) return;
        // The finish event can arrive past the midpoint. Don't replay the edge-on frame.
        if (typeof p1StartTime === "number") {
          p2.startTime = p1StartTime + phase1Ms;
        }
        flipRunsRef.current[discIdx] = {
          phase: 2,
          fromDeg: -edgeDeg,
          toDeg: 0,
          fromScale: 1.03,
          toScale: 1,
          startPerfMs: performance.now(),
          durationMs: phase2Ms,
        };
        flipAnimsRef.current[discIdx] = p2;

        let p2Finished = false;
        const onP2Finish = () => {
          if (p2Finished) return;
          p2Finished = true;
          if (flipTimersRef.current[discIdx] !== undefined) {
            window.clearTimeout(flipTimersRef.current[discIdx]);
            delete flipTimersRef.current[discIdx];
          }
          if (flipTokensRef.current[discIdx] !== token) return;
          flipperEl.style.transform = "";
          p2.onfinish = null;
          p2.cancel();
          delete flipRunsRef.current[discIdx];
          if (flipAnimsRef.current[discIdx] === p2) {
            flipAnimsRef.current[discIdx] = null;
          }
        };
        p2.onfinish = onP2Finish;
        flipTimersRef.current[discIdx] = window.setTimeout(onP2Finish, phase2Ms + 90);
      };

      p1.onfinish = onP1Finish;
      flipTimersRef.current[discIdx] = window.setTimeout(onP1Finish, phase1Ms + 90);
    },
    [flipLiquid],
  );

  useEffect(() => {
    const releaseChanged = prevFlipReleaseIdRef.current !== releaseId;
    prevFlipReleaseIdRef.current = releaseId;
    if (releaseChanged || isClosing || holdForFlight) {
      setZoom(null);
      setInnerSleeveOpenIdx(null);
    }
    if (releaseChanged) {
      clearAllFlips();
      prevFlipActiveIdxRef.current = -1;
      lastScheduledFaceRef.current = {};
      displayedFacesRef.current = {};
      setDisplayedFaces({});
    }

    if (isClosing || holdForFlight) {
      clearAllFlips();
      prevFlipActiveIdxRef.current = -1;
      lastScheduledFaceRef.current = {};
      displayedFacesRef.current = {};
      setDisplayedFaces({});
      return;
    }

    const prevActiveIdx = prevFlipActiveIdxRef.current;
    prevFlipActiveIdxRef.current = activeDiscIdx;

    const getTargetFace = (i: number): DiscFace => {
      if (i === activeDiscIdx) return activeDiscFace;
      if (playingDiscIdx !== null && i === playingDiscIdx) return playingDiscFace;
      return "front";
    };

    for (let slotIdx = 0; slotIdx < visibleDiscs.length; slotIdx++) {
      const i = pageStart + slotIdx;
      const target = getTargetFace(i);
      const shown = displayedFacesRef.current[i] ?? "front";
      const scheduled = lastScheduledFaceRef.current[i] ?? shown;
      if (
        target === scheduled &&
        !(
          target !== shown &&
          flipAnimsRef.current[i] == null &&
          flipTimersRef.current[i] === undefined
        )
      ) {
        continue;
      }

      // Non-foreground discs swap faces silently with zero animation (never flip inside the sleeve)
      if (i !== activeDiscIdx) {
        clearFlipForDisc(i);
        lastScheduledFaceRef.current[i] = target;
        if (shown === target) {
          continue;
        }
        const token = flipTokensRef.current[i];
        const flipperEl = flipperRefs.current[slotIdx];
        const savedTime = readRotorTime(flipperEl);
        const rateNow = getDiscPlayingPlaybackRate(
          discSpecsRef.current[i],
          isPlayingPreviewRef.current && playingDiscIdxRef.current === i,
        );
        flipLiquid(i, target === "back" ? 1 : -1, false);
        displayedFacesRef.current = { ...displayedFacesRef.current, [i]: target };
        setDisplayedFaces((prev) =>
          prev[i] === target ? prev : { ...prev, [i]: target },
        );
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            if (flipTokensRef.current[i] !== token) return;
            const liveSlot = i - pageStartRef.current;
            const liveFlipper =
              liveSlot >= 0 && liveSlot < visibleCountRef.current
                ? flipperRefs.current[liveSlot]
                : null;
            applyRotorTime(liveFlipper, savedTime, rateNow);
          });
        } else {
          applyRotorTime(flipperEl, savedTime, rateNow);
        }
        continue;
      }

      const livePose = sampleFlipPose(i);
      const prevAnim = detachFlipForHandoff(i);
      const token = flipTokensRef.current[i];
      lastScheduledFaceRef.current[i] = target;

      if (shown === target) {
        if (livePose && (Math.abs(livePose.deg) >= 0.5 || Math.abs(livePose.scale - 1) >= 0.002)) {
          startUnwindFlip(i, token, livePose.deg, livePose.scale, prevAnim);
        } else {
          prevAnim?.cancel();
          const flipperEl = flipperRefs.current[slotIdx];
          if (flipperEl) flipperEl.style.transform = "";
        }
        continue;
      }

      const comingFromSleeveOrSwitch = target === "back" && prevActiveIdx !== i;
      const delayMs =
        comingFromSleeveOrSwitch &&
        !prefersReducedMotion() &&
        typeof flipperRefs.current[slotIdx]?.animate === "function"
          ? 420
          : 0;

      if (delayMs > 0) {
        prevAnim?.cancel();
        flipTimersRef.current[i] = window.setTimeout(() => {
          delete flipTimersRef.current[i];
          startTwoPhaseFlip(i, target, token);
        }, delayMs);
      } else {
        startTwoPhaseFlip(
          i,
          target,
          token,
          livePose
            ? { startDeg: livePose.deg, startScale: livePose.scale, prevAnim }
            : { prevAnim },
        );
      }
    }
  }, [
    activeDiscIdx,
    activeDiscFace,
    playingDiscIdx,
    playingDiscFace,
    isClosing,
    holdForFlight,
    releaseId,
    pageStart,
    visibleDiscs.length,
    clearAllFlips,
    clearFlipForDisc,
    detachFlipForHandoff,
    flipLiquid,
    sampleFlipPose,
    startTwoPhaseFlip,
    startUnwindFlip,
  ]);

  const clearJustDraggedTimer = useCallback(() => {
    if (justDraggedTimerRef.current !== null) {
      window.clearTimeout(justDraggedTimerRef.current);
      justDraggedTimerRef.current = null;
    }
  }, []);

  const scheduleClearJustDragged = useCallback(() => {
    clearJustDraggedTimer();
    justDraggedTimerRef.current = window.setTimeout(() => {
      justDraggedRef.current = false;
      justDraggedTimerRef.current = null;
    }, 50);
  }, [clearJustDraggedTimer]);

  const cancelPortalReveal = useCallback(() => {
    portalRevealSeqRef.current += 1;
    if (portalRevealTimerRef.current !== null) {
      window.clearTimeout(portalRevealTimerRef.current);
      portalRevealTimerRef.current = null;
    }
    if (portalRevealRafRef.current !== null) {
      window.cancelAnimationFrame(portalRevealRafRef.current);
      portalRevealRafRef.current = null;
    }
  }, []);

  const cancelPortalLiftRaf = useCallback(() => {
    if (portalLiftRafRef.current !== null) {
      window.cancelAnimationFrame(portalLiftRafRef.current);
      portalLiftRafRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      cancelPortalReveal();
      cancelPortalLiftRaf();
    },
    [cancelPortalReveal, cancelPortalLiftRaf],
  );

  const computePortalPose = useCallback(
    (cur: ActiveDragState, targetTilt: number, nowMs: number) => {
      if (cur.wasFront) {
        return {
          scale: physRef.current.frontScale,
          rot: targetTilt,
          filter: formatDropShadow(0, 28, 44, 0.78, cur.liveScale),
          t: 1,
        };
      }
      const rawT = clamp((nowMs - cur.portalLiftStartTime) / PORTAL_LIFT_DURATION_MS, 0, 1);
      const eased = easeOutCubic(rawT);
      return {
        scale: lerp(cur.portalStartScale, physRef.current.frontScale, eased),
        rot: lerp(cur.portalStartRot, targetTilt, eased),
        filter: formatDropShadow(
          lerp(8, 0, eased),
          lerp(6, 28, eased),
          lerp(14, 44, eased),
          lerp(0.58, 0.78, eased),
          cur.liveScale,
        ),
        t: rawT,
      };
    },
    [],
  );

  const applyStagePoseFromPortal = useCallback(
    (cur: ActiveDragState, cx: number, cy: number, scale: number, rotDeg: number, filter: string) => {
      const liveScale = cur.liveScale || 1;
      const stageTx = (cx - cur.stageOriginCenterX) / liveScale;
      const stageTy = (cy - cur.stageOriginCenterY) / liveScale;
      cur.el.style.transform = `translateX(${stageTx.toFixed(2)}px) translateY(${stageTy.toFixed(2)}px) rotate(${rotDeg.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
      cur.el.style.filter = filter;
    },
    [],
  );

  const startPortalLiftLoop = useCallback(() => {
    cancelPortalLiftRaf();
    if (typeof window.requestAnimationFrame !== "function") return;
    const step = () => {
      const cur = dragStateRef.current;
      if (!cur || cur.phase !== "portal" || isLandingRef.current) {
        portalLiftRafRef.current = null;
        return;
      }
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const pose = computePortalPose(cur, cur.lastTiltDeg, nowMs);
      const tf = formatPortalTransform(
        cur.lastCenterX,
        cur.lastCenterY,
        cur.portalSize,
        pose.scale,
        pose.rot,
      );
      latestPortalTransformRef.current = tf;
      latestPortalFilterRef.current = pose.filter;
      if (portalElRef.current) {
        portalElRef.current.style.transform = tf;
        portalElRef.current.style.filter = pose.filter;
      }
      if (!portalReadyRef.current) {
        applyStagePoseFromPortal(
          cur,
          cur.lastCenterX,
          cur.lastCenterY,
          pose.scale,
          pose.rot,
          pose.filter,
        );
      }
      if (pose.t < 1) {
        portalLiftRafRef.current = window.requestAnimationFrame(step);
      } else {
        portalLiftRafRef.current = null;
      }
    };
    portalLiftRafRef.current = window.requestAnimationFrame(step);
  }, [applyStagePoseFromPortal, cancelPortalLiftRaf, computePortalPose]);

  const abortActiveDrag = useCallback(
    (restoreDisc: boolean) => {
      landingSeqRef.current += 1;
      cancelPortalReveal();
      cancelPortalLiftRaf();
      portalReadyRef.current = false;
      if (portalLandingTimerRef.current !== null) {
        window.clearTimeout(portalLandingTimerRef.current);
        portalLandingTimerRef.current = null;
      }
      if (portalElRef.current) {
        portalElRef.current.style.visibility = "hidden";
      }
      if (portalAnimRef.current) {
        portalAnimRef.current.onfinish = null;
        portalAnimRef.current.cancel();
        portalAnimRef.current = null;
      }
      if (detachWindowListenersRef.current) {
        detachWindowListenersRef.current();
        detachWindowListenersRef.current = null;
      }

      const drag = dragStateRef.current;
      dragStateRef.current = null;
      const wasLanding = isLandingRef.current;
      const landingIdx = landingDiscIdxRef.current;
      const wasReturning = landingReturningToSleeveRef.current;
      isLandingRef.current = false;
      landingDiscIdxRef.current = -1;
      landingReturningToSleeveRef.current = false;
      dragLandingIdxRef.current = -1;
      dragReturnIdxRef.current = -1;
      document.body.classList.remove("is-vinyl-dragging");

      if (drag) {
        if (drag.captured && drag.captureEl && typeof drag.captureEl.releasePointerCapture === "function") {
          try {
            drag.captureEl.releasePointerCapture(drag.pointerId);
          } catch {
            // Ignore if capture was already released
          }
        }
        pushLiquid(drag.idx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
        drag.el.classList.remove("is-dragging");
        drag.el.style.filter = "";
        if (restoreDisc) {
          const liveRotorTime = readRotorTime(portalElRef.current);
          const rateNow = getDiscPlayingPlaybackRate(
            discSpecsRef.current[drag.idx],
            isPlayingPreviewRef.current && playingDiscIdxRef.current === drag.idx,
          );
          syncDiscBeforeReveal(drag.el, drag.idx, liveRotorTime, rateNow);
          drag.el.style.visibility = "";
          drag.el.style.opacity = "1";
          drag.el.style.transition = "";
          drag.el.style.transform = drag.wasFront
            ? frontTransformRef.current
            : restTransformRef.current(drag.slotIdx);
          if (drag.wasFront) {
            drag.el.style.zIndex = "30";
            drag.el.classList.add("is-fanned", "is-front", "is-focused");
          } else {
            drag.el.style.zIndex = String(14 - drag.slotIdx);
            drag.el.classList.add("is-fanned");
            drag.el.classList.remove("is-front", "is-focused");
          }
        }
      } else if (wasLanding && landingIdx >= 0 && restoreDisc) {
        const el = discRefs.current[landingIdx];
        if (el) {
          const globalIdx = pageStartRef.current + landingIdx;
          const liveRotorTime = readRotorTime(portalElRef.current);
          const rateNow = getDiscPlayingPlaybackRate(
            discSpecsRef.current[globalIdx],
            isPlayingPreviewRef.current && playingDiscIdxRef.current === globalIdx,
          );
          const shouldBeFront =
            !wasReturning &&
            (landingWasFrontRef.current || localActiveIdxRef.current === landingIdx);
          el.classList.remove("is-dragging");
          el.style.filter = "";
          syncDiscBeforeReveal(el, globalIdx, liveRotorTime, rateNow);
          el.style.visibility = "";
          el.style.opacity = "1";
          el.style.transition = "";
          el.style.transform = shouldBeFront
            ? frontTransformRef.current
            : restTransformRef.current(landingIdx);
          if (shouldBeFront) {
            el.style.zIndex = "30";
            el.classList.add("is-fanned", "is-front", "is-focused");
          } else {
            el.style.zIndex = String(14 - landingIdx);
            el.classList.add("is-fanned");
            el.classList.remove("is-front", "is-focused");
          }
        }
      }

      if (restoreDisc) {
        const coverEl = heroCoverRef.current;
        if (coverEl) {
          clearElementAnims(coverEl);
          coverEl.style.transform = "";
        }
      }

      if (isMountedRef.current) {
        setPortalReady(false);
        setDragPortal(null);
      }
    },
    [cancelPortalLiftRaf, cancelPortalReveal, heroCoverRef, pushLiquid, syncDiscBeforeReveal],
  );

  // Image-decode-gated atomic portal swap: keeps in-stage disc visible & unpaused while
  // the portal (<opacity: 0.002>) forces browser image decode, then swaps on the next painted frame.
  useLayoutEffect(() => {
    if (!dragPortal || isLandingRef.current) return;
    const portalEl = portalElRef.current;
    const slotIdx = dragPortal.idx - pageStartRef.current;
    const inStageEl =
      slotIdx >= 0 && slotIdx < visibleCountRef.current ? discRefs.current[slotIdx] : null;
    if (!portalEl) return;

    if (latestPortalTransformRef.current) {
      portalEl.style.transform = latestPortalTransformRef.current;
    }
    if (latestPortalFilterRef.current) {
      portalEl.style.filter = latestPortalFilterRef.current;
    }
    applyRotorTime(portalEl, dragPortal.rotorTime, dragPortal.playbackRate);

    const seq = ++portalRevealSeqRef.current;
    const performAtomicSwap = () => {
      if (
        !isMountedRef.current ||
        portalRevealSeqRef.current !== seq ||
        isLandingRef.current ||
        portalElRef.current !== portalEl
      ) {
        return;
      }
      const liveRotorTime = readRotorTime(inStageEl) ?? dragPortal.rotorTime;
      applyRotorTime(portalEl, liveRotorTime, dragPortal.playbackRate);
      if (discSpecsRef.current[dragPortal.idx]?.finish === "liquid") {
        renderLiquidSimFrame(
          `${releaseIdRef.current}-${dragPortal.idx}`,
          portalEl.querySelector<HTMLCanvasElement>("canvas.vinyl-liquid-canvas"),
        );
      }
      if (latestPortalTransformRef.current) {
        portalEl.style.transform = latestPortalTransformRef.current;
      }
      if (latestPortalFilterRef.current) {
        portalEl.style.filter = latestPortalFilterRef.current;
      }
      portalEl.style.opacity = "1";
      if (inStageEl) {
        inStageEl.style.filter = "";
        inStageEl.style.visibility = "hidden";
        inStageEl.setAttribute("data-disc-paused", "true");
      }
      portalReadyRef.current = true;
      setPortalReady(true);
    };

    const urls = collectDecodableUrls(portalEl);
    const canDecode =
      typeof Image !== "undefined" && typeof Image.prototype.decode === "function";

    // Unit-test / jsdom / reduced-motion / zero-URL fast path: synchronous atomic swap
    if (urls.length === 0 || !canDecode || prefersReducedMotion()) {
      performAtomicSwap();
      return;
    }

    let revealed = false;
    const commitAfterPaint = () => {
      if (revealed || portalRevealSeqRef.current !== seq || isLandingRef.current) return;
      revealed = true;
      if (portalRevealTimerRef.current !== null) {
        window.clearTimeout(portalRevealTimerRef.current);
        portalRevealTimerRef.current = null;
      }
      if (typeof window.requestAnimationFrame === "function") {
        portalRevealRafRef.current = window.requestAnimationFrame(() => {
          portalRevealRafRef.current = null;
          performAtomicSwap();
        });
      } else {
        performAtomicSwap();
      }
    };

    const decodeOne = (url: string) =>
      new Promise<void>((resolve) => {
        try {
          const img = new Image();
          img.referrerPolicy = "no-referrer";
          img.src = url;
          img.decode().then(
            () => resolve(),
            () => resolve(),
          );
        } catch {
          resolve();
        }
      });

    portalRevealTimerRef.current = window.setTimeout(commitAfterPaint, PORTAL_DECODE_TIMEOUT_MS);
    void Promise.allSettled(urls.map(decodeOne)).then(commitAfterPaint);

    return () => {
      cancelPortalReveal();
    };
  }, [cancelPortalReveal, dragPortal]);

  // Reset & fan discs out when release/packaging/disc count, page, or holdForFlight changes
  useLayoutEffect(() => {
    abortActiveDrag(false);
    isRetractingRef.current = false;
    setSleevesRetracted(false);
    prevDiscIdxRef.current = -1;
    const prevFan = prevFanContextRef.current;
    const isSameReleasePageSwitch =
      prevFan.releaseId === releaseId &&
      prevFan.packaging === pressing.packaging &&
      prevFan.totalDiscs === totalDiscs &&
      prevFan.page !== effectivePage;
    prevFanContextRef.current = {
      releaseId,
      packaging: pressing.packaging,
      totalDiscs,
      page: effectivePage,
    };
    if (isSameReleasePageSwitch) {
      clearAllFlips();
      prevFlipActiveIdxRef.current = -1;
    }
    const runSeq = ++focusSeqRef.current;
    const els = discRefs.current.slice(0, visibleDiscs.length);
    const curPhys = physRef.current;
    const curRestTransform = restTransformRef.current;
    const delayBase = isSameReleasePageSwitch ? 0 : (enterDelayMsRef.current ?? curPhys.discDelay);
    const shouldSkip = skipFanEnterRef.current;
    const reduced = prefersReducedMotion();

    els.forEach((el, i) => {
      if (!el) return;
      const restTf = curRestTransform(i);
      el.style.transition = "none";
      el.classList.remove("is-front", "is-focused", "is-retracting", "is-dragging");
      el.style.zIndex = String(14 - i);

      if (reduced || (shouldSkip && !holdForFlight)) {
        el.style.visibility = "";
        el.style.opacity = "1";
        el.style.transform = restTf;
        el.classList.add("is-fanned");
        clearElementAnims(el);
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            if (runSeq !== focusSeqRef.current) return;
            el.style.opacity = "";
            el.style.transition = "";
          });
        } else {
          el.style.opacity = "";
          el.style.transition = "";
        }
        return;
      }

      if (holdForFlight) {
        el.style.transition = "none";
        el.classList.remove("is-fanned");
        el.style.visibility = "hidden";
        el.style.opacity = "0";
        el.style.transform = "translateX(0) rotate(-32deg)";
        clearElementAnims(el);
        return;
      }

      if (!canAnimate(el)) {
        el.style.visibility = "";
        el.style.opacity = "1";
        el.style.transform = restTf;
        el.classList.add("is-fanned");
        clearElementAnims(el);
        el.style.opacity = "";
        el.style.transition = "";
        return;
      }

      const d = delayBase + i * curPhys.discStagger;
      el.classList.remove("is-fanned");
      el.style.visibility = "";
      el.style.opacity = "0";
      el.style.transform = "translateX(0) rotate(-32deg)";
      clearElementAnims(el);
      el.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 60,
        delay: Math.max(0, d),
        easing: "ease-out",
        fill: "both",
      });
      const anim = el.animate(
        [
          { transform: "translateX(0) rotate(-32deg)" },
          { transform: restTf },
        ],
        {
          duration: curPhys.discDur,
          delay: d,
          easing: EASE_OUT,
          fill: "both",
        },
      );
      anim.onfinish = () => {
        if (runSeq !== focusSeqRef.current) return;
        // Commit final resting state before cancelling WAAPI to avoid WebKit 1-frame opacity drop
        el.style.transform = restTf;
        el.style.opacity = "1";
        el.classList.add("is-fanned");
        clearElementAnims(el);
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            if (runSeq !== focusSeqRef.current) return;
            el.style.opacity = "";
            window.requestAnimationFrame(() => {
              if (runSeq !== focusSeqRef.current) return;
              el.style.transition = "";
            });
          });
        }
      };
    });

    return () => {
      focusSeqRef.current += 1;
      clearJustDraggedTimer();
      abortActiveDrag(false);
      els.forEach(clearElementAnims);
    };
  }, [
    releaseId,
    pressing.packaging,
    totalDiscs,
    effectivePage,
    visibleDiscs.length,
    holdForFlight,
    abortActiveDrag,
    clearAllFlips,
    clearJustDraggedTimer,
  ]);

  // Zero-overlap covered-disc pull-out / put-back / direct-switch choreography
  useEffect(() => {
    const prevIdx = prevDiscIdxRef.current;
    const nextIdx = localActiveIdx;
    if (isClosing || holdForFlight) return;
    if (prevIdx === nextIdx) return;
    prevDiscIdxRef.current = nextIdx;

    // If a foreground drag release is returning the disc to the sleeve, it owns that disc's animation
    if (dragReturnIdxRef.current === prevIdx && nextIdx === -1) {
      dragReturnIdxRef.current = -1;
      return;
    }

    // If a drag portal just released and is flying disc `nextIdx` to front, only rest the other discs
    const isDragLanding = dragLandingIdxRef.current === nextIdx && nextIdx !== -1;
    if (isDragLanding) {
      dragLandingIdxRef.current = -1;
    } else if (dragStateRef.current || isLandingRef.current) {
      abortActiveDrag(true);
    }

    const seq = ++focusSeqRef.current;
    const els = discRefs.current.slice(0, visibleDiscs.length);
    const coverEl = heroCoverRef.current;

    const animateOne = (
      el: HTMLElement | null,
      fromTf: string,
      toTf: string,
      dur: number,
      easing: string,
      delay = 0,
      onDone?: () => void,
    ) => {
      if (!el) return;
      commitAndCancelAnimations(el, { commitTransform: fromTf });
      if (!canAnimate(el)) {
        el.style.transform = toTf;
        if (onDone) onDone();
        return;
      }
      const anim = el.animate([{ transform: fromTf }, { transform: toTf }], {
        duration: dur,
        delay,
        easing,
        fill: delay > 0 ? "both" : "forwards",
      });
      anim.onfinish = () => {
        if (seq !== focusSeqRef.current) return;
        el.style.transform = toTf;
        clearElementAnims(el);
        if (onDone) onDone();
      };
    };

    if (isDragLanding) {
      // Batch live transform reads before style/class writes to avoid interleaved reflows.
      const landingLiveTfs = els.map((el, k) =>
        el && k !== nextIdx && (k === prevIdx || k < nextIdx)
          ? liveTransform(el, k === prevIdx ? frontTransform : restTransform(k))
          : "",
      );
      els.forEach((el, k) => {
        if (!el || k === nextIdx) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.remove("is-front", "is-focused", "is-dragging");
        el.style.zIndex = String(14 - k);
        if (k === prevIdx || k < nextIdx) {
          animateOne(
            el,
            landingLiveTfs[k],
            restTransform(k),
            380,
            EASE_CLICK_PULL_BEAT2,
          );
        }
      });
      return;
    }

    if (prefersReducedMotion()) {
      if (coverEl) {
        clearElementAnims(coverEl);
        coverEl.style.transform = "";
      }
      els.forEach((el, i) => {
        if (!el) return;
        clearElementAnims(el);
        const isTarget = i === nextIdx;
        el.style.transition = "";
        el.style.zIndex = isTarget ? "30" : String(14 - i);
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.toggle("is-front", isTarget);
        el.classList.toggle("is-focused", isTarget);
        el.style.transform = isTarget ? frontTransform : restTransform(i);
      });
      return;
    }

    // Batch all computed transform reads BEFORE any style/class mutations or WAAPI starts.
    const coverLive = coverEl ? liveTransform(coverEl, "translateX(0px)") : "translateX(0px)";
    const discLiveTransforms = els.map((el, i) =>
      el ? liveTransform(el, i === prevIdx ? frontTransform : restTransform(i)) : "",
    );

    if (prevIdx === -1 && nextIdx !== -1) {
      els.forEach((el, i) => {
        if (!el) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.remove("is-front");
        el.classList.toggle("is-focused", i === nextIdx);
        el.style.zIndex = String(14 - i);
      });
      animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 290, EASE_CLICK_PULL_BEAT1);
      els.forEach((el, j) => {
        if (!el || j === nextIdx) return;
        if (j < nextIdx) {
          animateOne(el, discLiveTransforms[j], tuckTransform(j), 280, EASE_CLICK_PULL_BEAT1);
        } else if (j > nextIdx) {
          animateOne(el, discLiveTransforms[j], restTransform(j), 280, EASE_OUT);
        }
      });
      const targetEl = els[nextIdx];
      if (targetEl) {
        const apexTf = apexTransform(nextIdx, -1);
        animateOne(targetEl, discLiveTransforms[nextIdx], apexTf, 290, EASE_CLICK_PULL_BEAT1, 0, () => {
          targetEl.style.zIndex = "30";
          targetEl.classList.add("is-front");
          animateOne(targetEl, apexTf, frontTransform, 390, EASE_CLICK_PULL_BEAT2);
          animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 390, EASE_CLICK_PULL_BEAT2);
          els.forEach((el, i) => {
            if (!el) return;
            if (i < nextIdx) animateOne(el, tuckTransform(i), restTransform(i), 390, EASE_CLICK_PULL_BEAT2);
          });
        });
      }
    } else if (nextIdx === -1 && prevIdx !== -1) {
      els.forEach((el) => {
        if (!el) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.remove("is-focused");
      });
      animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 270, EASE_RETURN_COVER);
      els.forEach((el, j) => {
        if (!el || j === prevIdx) return;
        if (j < prevIdx) {
          animateOne(el, discLiveTransforms[j], tuckTransform(j), 260, EASE_RETURN_COVER);
        } else if (j > prevIdx) {
          animateOne(el, discLiveTransforms[j], restTransform(j), 260, EASE_OUT);
        }
      });
      const prevEl = els[prevIdx];
      if (prevEl) {
        prevEl.style.zIndex = "30";
        prevEl.classList.add("is-front");
        const apexTf = apexTransform(prevIdx, -1);
        animateOne(prevEl, discLiveTransforms[prevIdx], apexTf, 270, EASE_RETURN_BEAT1, 0, () => {
          prevEl.style.zIndex = String(14 - prevIdx);
          prevEl.classList.remove("is-front");
          animateOne(prevEl, apexTf, restTransform(prevIdx), 380, EASE_RETURN_BEAT2);
          animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 380, EASE_RETURN_BEAT2);
          els.forEach((el, j) => {
            if (el && j < prevIdx) {
              animateOne(el, tuckTransform(j), restTransform(j), 380, EASE_RETURN_BEAT2);
            }
          });
        });
      }
    } else if (prevIdx !== -1 && nextIdx !== -1) {
      els.forEach((el, i) => {
        if (!el) return;
        el.style.transition = "";
        el.style.opacity = "";
        el.classList.add("is-fanned");
        el.classList.toggle("is-focused", i === nextIdx);
      });

      // Nudge cover left slightly faster than prevEl reaches apex so z-index drop always clears the cover edge
      animateOne(coverEl, coverLive, `translateX(${-phys.nudge}px)`, 220, EASE_RETURN_COVER);

      const prevEl = els[prevIdx];
      const nextEl = els[nextIdx];
      if (prevEl) {
        prevEl.style.zIndex = "30";
        prevEl.classList.add("is-front");
        const prevReturnApex = apexTransform(prevIdx, +1);
        const prevMidTarget = prevIdx < nextIdx ? tuckTransform(prevIdx) : restTransform(prevIdx);
        animateOne(prevEl, discLiveTransforms[prevIdx], prevReturnApex, 240, EASE_RETURN_BEAT1, 0, () => {
          prevEl.style.zIndex = String(14 - prevIdx);
          prevEl.classList.remove("is-front");
          animateOne(prevEl, prevReturnApex, prevMidTarget, 260, EASE_RETURN_BEAT2);
        });
      }

      els.forEach((el, j) => {
        if (!el || j === prevIdx || j === nextIdx) return;
        if (j < nextIdx) {
          animateOne(el, discLiveTransforms[j], tuckTransform(j), 220, EASE_RETURN_COVER);
        } else {
          animateOne(el, discLiveTransforms[j], restTransform(j), 260, EASE_OUT);
        }
      });

      if (nextEl) {
        nextEl.style.zIndex = String(14 - nextIdx);
        nextEl.classList.remove("is-front");
        const nextApex = apexTransform(nextIdx, -1);
        animateOne(nextEl, discLiveTransforms[nextIdx], nextApex, 280, EASE_CLICK_PULL_BEAT1, 90, () => {
          const beat2Tfs = els.map((el, i) =>
            el && i < nextIdx ? liveTransform(el, tuckTransform(i)) : "",
          );
          nextEl.style.zIndex = "30";
          nextEl.classList.add("is-front");
          animateOne(nextEl, nextApex, frontTransform, 390, EASE_CLICK_PULL_BEAT2);
          animateOne(coverEl, `translateX(${-phys.nudge}px)`, "translateX(0px)", 390, EASE_CLICK_PULL_BEAT2);
          els.forEach((el, i) => {
            if (!el) return;
            if (i < nextIdx) {
              animateOne(el, beat2Tfs[i], restTransform(i), 390, EASE_CLICK_PULL_BEAT2);
            }
          });
        });
      }
    }
  }, [
    localActiveIdx,
    effectivePage,
    isClosing,
    holdForFlight,
    visibleDiscs.length,
    phys.nudge,
    heroCoverRef,
    frontTransform,
    restTransform,
    tuckTransform,
    apexTransform,
    abortActiveDrag,
  ]);

  const animateCoverToZero = useCallback(
    (dur: number, easing: string = EASE_OUT) => {
      const coverEl = heroCoverRef.current;
      if (!coverEl) return;
      const from = liveTransform(coverEl, "translateX(0px)");
      if (from === "translateX(0px)" || from === "none" || !canAnimate(coverEl)) {
        coverEl.style.transform = "";
        clearElementAnims(coverEl);
        return;
      }
      const seq = focusSeqRef.current;
      commitAndCancelAnimations(coverEl, { commitTransform: from });
      const anim = coverEl.animate(
        [{ transform: from }, { transform: "translateX(0px)" }],
        { duration: dur, easing, fill: "forwards" },
      );
      anim.onfinish = () => {
        if (seq !== focusSeqRef.current) return;
        coverEl.style.transform = "";
        clearElementAnims(coverEl);
      };
    },
    [heroCoverRef],
  );

  const enterPortalPhase = useCallback(
    (drag: ActiveDragState, clientX: number, clientY: number, dx: number) => {
      const el = drag.el;
      const stEl = stageRef.current;
      const cov = heroCoverRef.current;
      const curRect = el.getBoundingClientRect();
      const stRect = stEl ? stEl.getBoundingClientRect() : null;
      const covRect = cov ? cov.getBoundingClientRect() : null;
      const liveScale = measureLiveScale(stEl, drag.liveScale);
      const curPhys = physRef.current;
      const baseLeft = el.offsetLeft;
      const baseTop = el.offsetTop;
      const baseW = el.offsetWidth > 0 ? el.offsetWidth : drag.baseW;
      const baseH = el.offsetHeight > 0 ? el.offsetHeight : drag.baseH;
      const portalSize = baseW * liveScale;
      const rectCenterX = curRect.left + curRect.width / 2;
      const rectCenterY = curRect.top + curRect.height / 2;
      const startCenterX = drag.wasFront
        ? rectCenterX + (clientX - drag.startClientX)
        : rectCenterX;
      const startCenterY = drag.wasFront
        ? rectCenterY + (clientY - drag.startClientY)
        : rectCenterY;
      const stageOriginCenterX = stRect
        ? stRect.left + (baseLeft + baseW / 2) * liveScale
        : rectCenterX - drag.startTx * liveScale;
      const stageOriginCenterY = stRect
        ? stRect.top + (baseTop + baseH / 2) * liveScale
        : rectCenterY - drag.startTy * liveScale;

      let rightReturnThreshold = Number.POSITIVE_INFINITY;
      if (stRect) {
        const frontCenterX =
          stRect.left + (baseLeft + baseW / 2 + curPhys.frontX) * liveScale;
        const coverRight =
          covRect && covRect.width > 0 ? covRect.right : stRect.left + stRect.width * 0.55;
        rightReturnThreshold = Math.max(coverRight, frontCenterX) + 36 * liveScale;
      }

      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const tilt = clamp(dx * 0.035, -10, 10);
      drag.liveScale = liveScale;
      drag.baseW = baseW;
      drag.baseH = baseH;
      drag.portalSize = portalSize;
      drag.grabOffsetX = startCenterX - clientX;
      drag.grabOffsetY = startCenterY - clientY;
      drag.rightReturnThreshold = rightReturnThreshold;
      drag.coverNudgedForReturn = false;
      drag.lastCenterX = startCenterX;
      drag.lastCenterY = startCenterY;
      drag.stageOriginCenterX = stageOriginCenterX;
      drag.stageOriginCenterY = stageOriginCenterY;
      drag.portalLiftStartTime = nowMs;
      drag.portalStartScale = drag.wasFront ? curPhys.frontScale : 1;
      drag.portalStartRot = drag.wasFront ? tilt : drag.startRot;
      drag.lastTiltDeg = tilt;
      drag.phase = "portal";

      const rotorTime = readRotorTime(el);
      const playbackRate = getDiscPlayingPlaybackRate(
        discSpecsRef.current[drag.idx],
        isPlayingPreviewRef.current && playingDiscIdxRef.current === drag.idx,
      );
      const initialPose = computePortalPose(drag, tilt, nowMs);
      const initialTransform = formatPortalTransform(
        startCenterX,
        startCenterY,
        portalSize,
        initialPose.scale,
        initialPose.rot,
      );
      const initialFilter = initialPose.filter;
      latestPortalTransformRef.current = initialTransform;
      latestPortalFilterRef.current = initialFilter;

      const discSpec = discSpecsRef.current[drag.idx];
      if (!discSpec) return;
      const isBackFace = (displayedFacesRef.current[drag.idx] ?? "front") === "back";
      const faces = getDiscSideLabels(
        discSidesRef.current,
        drag.idx,
        isVinylRef.current && !discSpec.medium,
        discSpec,
      );
      const sideLabel =
        isVinylRef.current && !discSpec.medium ? (isBackFace ? faces.back : faces.front) : "";

      cancelPortalReveal();
      portalReadyRef.current = false;
      flushSync(() => {
        setPortalReady(false);
        setDragPortal({
          idx: drag.idx,
          disc: discSpec,
          size: portalSize,
          initialTransform,
          initialFilter,
          rotorTime,
          playbackRate,
          sideLabel,
          isBackFace,
        });
      });

      if (!drag.wasFront && !prefersReducedMotion()) {
        startPortalLiftLoop();
      }
    },
    [cancelPortalReveal, computePortalPose, heroCoverRef, startPortalLiftLoop],
  );

  const handleDiscPointerDown = useCallback(
    (slotIdx: number, globalIdx: number, e: ReactPointerEvent<SVGCircleElement>) => {
      if (
        isClosingRef.current ||
        holdForFlightRef.current ||
        isRetractingRef.current ||
        e.button !== 0
      ) {
        return;
      }

      dismissInteractHint(true);

      if (prefersReducedMotion()) {
        return;
      }

      if (e.pointerType === "mouse" && e.cancelable) {
        e.preventDefault();
      }
      clearJustDraggedTimer();
      justDraggedRef.current = false;

      // Cancel any unfinished prior drag or landing portal cleanly before starting a new drag
      if (dragStateRef.current || isLandingRef.current) {
        abortActiveDrag(true);
      }

      const el = discRefs.current[slotIdx];
      if (!el || el.style.visibility === "hidden") return;

      const curPhys = physRef.current;
      const curLayout = layoutRef.current;
      const wasFront = el.classList.contains("is-front") || el.style.zIndex === "30";
      const liveScale = measureLiveScale(stageRef.current, stageScaleRef.current);
      const rect = el.getBoundingClientRect();
      const baseW =
        el.offsetWidth > 0
          ? el.offsetWidth
          : rect.width > 0
            ? rect.width / (wasFront ? curPhys.frontScale : 1) / (liveScale || 1)
            : 240;
      const baseH = el.offsetHeight > 0 ? el.offsetHeight : baseW;

      const fallbackX = wasFront ? curPhys.frontX : (curLayout.offsets[slotIdx] ?? 120);
      const fallbackY = wasFront ? -8 : 0;
      const fallbackRot = wasFront ? 0 : (curLayout.angles[slotIdx] ?? 0);
      const startPose = readLiveTranslateRotate(el, fallbackX, fallbackY, fallbackRot);

      const coverEl = heroCoverRef.current;
      const coverStartX = coverEl ? readLiveTranslateRotate(coverEl, 0, 0, 0).x : 0;

      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const drag: ActiveDragState = {
        pointerId: e.pointerId,
        pointerType: e.pointerType || "mouse",
        idx: globalIdx,
        slotIdx,
        el,
        hitEl: e.currentTarget,
        captureEl: null,
        wasFront,
        phase: "pending",
        startClientX: e.clientX,
        startClientY: e.clientY,
        startTx: startPose.x,
        startTy: startPose.y,
        startRot: startPose.rot,
        coverStartX,
        liveScale,
        baseW,
        baseH,
        portalSize: baseW * liveScale,
        grabOffsetX: 0,
        grabOffsetY: 0,
        rightReturnThreshold: Number.POSITIVE_INFINITY,
        coverNudgedForReturn: false,
        lastCenterX: rect.left + rect.width / 2,
        lastCenterY: rect.top + rect.height / 2,
        lastMoveTime: nowMs,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        lastVx: 0,
        lastVy: 0,
        hasVelSample: false,
        lastTiltDeg: startPose.rot,
        captured: false,
        portalLiftStartTime: nowMs,
        portalStartScale: wasFront ? curPhys.frontScale : 1,
        portalStartRot: startPose.rot,
        stageOriginCenterX: rect.left + rect.width / 2 - startPose.x * liveScale,
        stageOriginCenterY: rect.top + rect.height / 2 - startPose.y * liveScale,
      };
      dragStateRef.current = drag;

      let touchMoveAttached = false;
      const onWindowTouchMove = (ev: TouchEvent) => {
        const cur = dragStateRef.current;
        if (!cur || cur.pointerType !== "touch") return;
        if (cur.phase !== "pending") {
          if (ev.cancelable) ev.preventDefault();
          return;
        }
        const t = ev.touches?.[0];
        if (
          t &&
          Math.hypot(t.clientX - cur.startClientX, t.clientY - cur.startClientY) > 3 &&
          ev.cancelable
        ) {
          ev.preventDefault();
        }
      };

      const ensureTouchMoveLock = () => {
        if (touchMoveAttached || drag.pointerType !== "touch") return;
        touchMoveAttached = true;
        window.addEventListener("touchmove", onWindowTouchMove, { passive: false });
      };

      const detach = () => {
        window.removeEventListener("pointermove", onWindowPointerMove);
        window.removeEventListener("pointerup", onWindowPointerUp);
        window.removeEventListener("pointercancel", onWindowPointerUp);
        if (touchMoveAttached) {
          touchMoveAttached = false;
          window.removeEventListener("touchmove", onWindowTouchMove);
        }
      };

      const computeMotionSample = (cur: ActiveDragState, clientX: number, clientY: number) => {
        const t = typeof performance !== "undefined" ? performance.now() : Date.now();
        const dt = clamp((t - cur.lastMoveTime) / 1000, 0.01, 0.08);
        const rawVx = (clientX - cur.lastClientX) / dt;
        const rawVy = (clientY - cur.lastClientY) / dt;
        const vx = cur.hasVelSample ? cur.lastVx * 0.45 + rawVx * 0.55 : rawVx * 0.5;
        const vy = cur.hasVelSample ? cur.lastVy * 0.45 + rawVy * 0.55 : rawVy * 0.5;
        const dvx = cur.hasVelSample ? vx - cur.lastVx : vx * 0.4;
        const dvy = cur.hasVelSample ? vy - cur.lastVy : vy * 0.4;
        const ax = dvx / dt;
        const ay = dvy / dt;
        cur.lastMoveTime = t;
        cur.lastClientX = clientX;
        cur.lastClientY = clientY;
        cur.lastVx = vx;
        cur.lastVy = vy;
        cur.hasVelSample = true;
        return {
          discAccelX: clamp(ax / 850, -18, 18),
          discAccelY: clamp(ay / 850, -18, 18),
          kickX: clamp(-dvx / 2200, -0.85, 0.85),
          kickY: clamp(-dvy / 2200, -0.85, 0.85),
        };
      };

      const onWindowPointerMove = (ev: PointerEvent) => {
        const cur = dragStateRef.current;
        if (!cur || ev.pointerId !== cur.pointerId) return;

        const dx = ev.clientX - cur.startClientX;
        const dy = ev.clientY - cur.startClientY;
        const pullDist = Math.hypot(dx, dy);

        if (cur.phase === "pending") {
          if (pullDist <= DRAG_THRESHOLD_PX) return;

          // Capture on always-visible .sleeve-stage so hiding .vinyl-disc during portal handoff never triggers pointercancel
          const captureTarget = stageRef.current;
          if (captureTarget && typeof captureTarget.setPointerCapture === "function") {
            try {
              captureTarget.setPointerCapture(cur.pointerId);
              cur.captureEl = captureTarget;
              cur.captured = true;
            } catch {
              // Fall back cleanly to window listeners
            }
          }
          if (ev.cancelable) ev.preventDefault();

          justDraggedRef.current = true;
          setHoveredGrooveBandKey(null);
          focusSeqRef.current += 1;
          clearElementAnims(cur.el);
          cur.el.classList.add("is-dragging");
          document.body.classList.add("is-vinyl-dragging");

          if (cur.wasFront || pullDist >= getSleevePortalThreshold(cur)) {
            cur.phase = "portal";
            ensureTouchMoveLock();
            const sample = computeMotionSample(cur, ev.clientX, ev.clientY);
            enterPortalPhase(cur, ev.clientX, ev.clientY, dx);
            pushLiquid(cur.idx, { ...sample, tiltDeg: cur.lastTiltDeg });
            return;
          }
          cur.phase = "pull";
          ensureTouchMoveLock();
        }

        if (ev.cancelable) ev.preventDefault();

        if (cur.phase === "pull") {
          const sample = computeMotionSample(cur, ev.clientX, ev.clientY);
          if (pullDist >= getSleevePortalThreshold(cur)) {
            enterPortalPhase(cur, ev.clientX, ev.clientY, dx);
            pushLiquid(cur.idx, { ...sample, tiltDeg: cur.lastTiltDeg });
            return;
          }
          const scale = cur.liveScale || 1;
          cur.el.style.zIndex = String(14 - cur.idx);
          cur.el.style.transform = `translateX(${cur.startTx + dx / scale}px) translateY(${cur.startTy + dy / scale}px) rotate(${cur.startRot}deg) scale(1)`;
          pushLiquid(cur.idx, { ...sample, tiltDeg: cur.startRot });
          const cov = heroCoverRef.current;
          if (cov) {
            clearElementAnims(cov);
            const nudgeAmt = Math.min(physRef.current.nudge * 0.65, pullDist * 0.45);
            cov.style.transform = `translateX(${cur.coverStartX - nudgeAmt}px)`;
          }
          return;
        }

        if (cur.phase === "portal") {
          const sample = computeMotionSample(cur, ev.clientX, ev.clientY);
          const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
          const cx = ev.clientX + cur.grabOffsetX;
          const cy = ev.clientY + cur.grabOffsetY;
          cur.lastCenterX = cx;
          cur.lastCenterY = cy;
          const tilt = clamp(dx * 0.035, -10, 10);
          cur.lastTiltDeg = tilt;
          const pose = computePortalPose(cur, tilt, nowMs);
          const tf = formatPortalTransform(cx, cy, cur.portalSize, pose.scale, pose.rot);
          latestPortalTransformRef.current = tf;
          latestPortalFilterRef.current = pose.filter;
          if (portalElRef.current) {
            portalElRef.current.style.transform = tf;
            portalElRef.current.style.filter = pose.filter;
          }
          if (!portalReadyRef.current) {
            applyStagePoseFromPortal(cur, cx, cy, pose.scale, pose.rot, pose.filter);
          }
          pushLiquid(cur.idx, { ...sample, tiltDeg: tilt });
          // Zero DOM reads on pointermove: use rightReturnThreshold cached on enterPortalPhase.
          if (cur.wasFront) {
            const shouldNudge = cx > cur.rightReturnThreshold;
            if (shouldNudge !== cur.coverNudgedForReturn) {
              cur.coverNudgedForReturn = shouldNudge;
              const cov = heroCoverRef.current;
              if (cov) {
                clearElementAnims(cov);
                cov.style.transform = shouldNudge
                  ? `translateX(${-physRef.current.nudge * 0.6}px)`
                  : "";
              }
            }
          }
        }
      };

      const onWindowPointerUp = (ev: PointerEvent) => {
        const cur = dragStateRef.current;
        if (!cur || ev.pointerId !== cur.pointerId) return;

        detach();
        detachWindowListenersRef.current = null;
        dragStateRef.current = null;
        cancelPortalReveal();
        cancelPortalLiftRaf();
        document.body.classList.remove("is-vinyl-dragging");

        if (cur.captured && cur.captureEl && typeof cur.captureEl.releasePointerCapture === "function") {
          try {
            cur.captureEl.releasePointerCapture(cur.pointerId);
          } catch {
            // Ignore already released capture
          }
        }

        if (cur.phase === "pending") {
          return;
        }

        scheduleClearJustDragged();
        cur.el.classList.remove("is-dragging");

        // Inertial deceleration kick on release so liquid continues sloshing naturally
        const releaseKickX = clamp(cur.lastVx / 550, -2.5, 2.5);
        const releaseKickY = clamp(cur.lastVy / 550, -2.5, 2.5);
        const releaseAccelX = clamp(-cur.lastVx / 160, -16, 16);
        const releaseAccelY = clamp(-cur.lastVy / 160, -16, 16);

        if (cur.phase === "pull") {
          pushLiquid(cur.idx, {
            discAccelX: releaseAccelX,
            discAccelY: releaseAccelY,
            tiltDeg: 0,
            kickX: releaseKickX,
            kickY: releaseKickY,
          });
          const targetRest = restTransformRef.current(cur.slotIdx);
          const fromTf = liveTransform(cur.el, cur.el.style.transform || targetRest);
          const seq = focusSeqRef.current;
          cur.el.style.zIndex = String(14 - cur.slotIdx);
          commitAndCancelAnimations(cur.el, { commitTransform: fromTf });
          if (canAnimate(cur.el)) {
            const anim = cur.el.animate(
              [{ transform: fromTf }, { transform: targetRest }],
              { duration: 310, easing: EASE_RETURN_BEAT2, fill: "forwards" },
            );
            anim.onfinish = () => {
              if (seq !== focusSeqRef.current) return;
              cur.el.style.transform = targetRest;
              clearElementAnims(cur.el);
              pushLiquid(cur.idx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
            };
          } else {
            cur.el.style.transform = targetRest;
            pushLiquid(cur.idx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
          }
          animateCoverToZero(310, EASE_RETURN_BEAT2);
          return;
        }

        pushLiquid(cur.idx, {
          discAccelX: releaseAccelX,
          discAccelY: releaseAccelY,
          tiltDeg: 0,
          kickX: releaseKickX,
          kickY: releaseKickY,
        });

        // Phase B release: if dragging a foreground disc to the right side, tuck back into sleeve; otherwise land in front
        const targetIdx = cur.idx;
        const targetSlotIdx = cur.slotIdx;
        const targetEl = cur.el;
        // If pointer released before async image decode revealed the portal, complete the swap
        // synchronously so the landing/return flight is immediately visible with zero stuck opacity.
        if (!portalReadyRef.current) {
          const prePortalEl = portalElRef.current;
          const liveRotorTime = readRotorTime(targetEl);
          const rateNow = getDiscPlayingPlaybackRate(
            discSpecsRef.current[targetIdx],
            isPlayingPreviewRef.current && playingDiscIdxRef.current === targetIdx,
          );
          if (prePortalEl) {
            applyRotorTime(prePortalEl, liveRotorTime, rateNow);
            if (discSpecsRef.current[targetIdx]?.finish === "liquid") {
              renderLiquidSimFrame(
                `${releaseIdRef.current}-${targetIdx}`,
                prePortalEl.querySelector<HTMLCanvasElement>("canvas.vinyl-liquid-canvas"),
              );
            }
            if (latestPortalTransformRef.current) {
              prePortalEl.style.transform = latestPortalTransformRef.current;
            }
            if (latestPortalFilterRef.current) {
              prePortalEl.style.filter = latestPortalFilterRef.current;
            }
            prePortalEl.style.opacity = "1";
          }
          targetEl.style.filter = "";
          targetEl.style.visibility = "hidden";
          targetEl.setAttribute("data-disc-paused", "true");
          portalReadyRef.current = true;
          setPortalReady(true);
        }
        const stageEl = stageRef.current;
        const stageRect = stageEl ? stageEl.getBoundingClientRect() : { left: 0, top: 0, width: 0 };
        const coverRect = heroCoverRef.current?.getBoundingClientRect() ?? null;
        const liveScaleNow = measureLiveScale(stageEl, cur.liveScale);
        const curPhysNow = physRef.current;
        const baseLeft = targetEl.offsetLeft;
        const baseTop = targetEl.offsetTop;
        const baseWNow = targetEl.offsetWidth > 0 ? targetEl.offsetWidth : cur.baseW;
        const baseHNow = targetEl.offsetHeight > 0 ? targetEl.offsetHeight : cur.baseH;
        const portalSize = cur.portalSize;

        const frontCenterX =
          stageRect.left + (baseLeft + baseWNow / 2 + curPhysNow.frontX) * liveScaleNow;
        const frontCenterY =
          stageRect.top + (baseTop + baseHNow / 2 - 8) * liveScaleNow;
        const coverRight =
          coverRect && coverRect.width > 0
            ? coverRect.right
            : stageRect.left + stageRect.width * 0.55;
        const rightReturnThreshold = Math.max(coverRight, frontCenterX) + 36 * liveScaleNow;
        const shouldReturnToSleeve = cur.wasFront && cur.lastCenterX > rightReturnThreshold;

        const liftedFilter =
          latestPortalFilterRef.current || formatDropShadow(0, 28, 44, 0.78, liveScaleNow);
        const releaseTransform =
          latestPortalTransformRef.current ||
          formatPortalTransform(
            frontCenterX,
            frontCenterY,
            portalSize,
            curPhysNow.frontScale,
            0,
          );

        const landSeq = ++landingSeqRef.current;
        isLandingRef.current = true;
        landingDiscIdxRef.current = targetSlotIdx;
        landingWasFrontRef.current = cur.wasFront;
        landingReturningToSleeveRef.current = shouldReturnToSleeve;

        if (shouldReturnToSleeve) {
          const [ax, ay] = layoutRef.current.apex[targetSlotIdx] ?? [220, -24];
          const apexCenterX = stageRect.left + (baseLeft + baseWNow / 2 + ax) * liveScaleNow;
          const apexCenterY =
            stageRect.top + (baseTop + baseHNow / 2 - Math.abs(ay)) * liveScaleNow;
          const apexPortalTf = formatPortalTransform(apexCenterX, apexCenterY, portalSize, 1, 10);
          const apexStageTf = apexTransform(targetSlotIdx, -1);
          const restStageTf = restTransformRef.current(targetSlotIdx);
          const restShadowFilter = formatDropShadow(8, 6, 14, 0.58, liveScaleNow);
          const distToApex = Math.hypot(
            apexCenterX - cur.lastCenterX,
            apexCenterY - cur.lastCenterY,
          );
          const beat1Dur = Math.round(clamp(280 + distToApex * 0.16, 290, 400));

          const cov = heroCoverRef.current;
          const allDiscs = discRefs.current.slice(0, visibleCountRef.current);
          // Batch live transform reads before mutating cover & blocking discs.
          const covFrom = cov ? liveTransform(cov, "translateX(0px)") : "";
          const otherFroms = allDiscs.map((other, j) =>
            other && j < targetSlotIdx ? liveTransform(other, restTransformRef.current(j)) : "",
          );

          if (cov) {
            commitAndCancelAnimations(cov, { commitTransform: covFrom });
            if (canAnimate(cov)) {
              const covAnim = cov.animate(
                [{ transform: covFrom }, { transform: `translateX(${-curPhysNow.nudge}px)` }],
                { duration: 280, easing: EASE_RETURN_COVER, fill: "forwards" },
              );
              covAnim.onfinish = () => {
                if (landSeq !== landingSeqRef.current) return;
                cov.style.transform = `translateX(${-curPhysNow.nudge}px)`;
                clearElementAnims(cov);
              };
            } else {
              cov.style.transform = `translateX(${-curPhysNow.nudge}px)`;
            }
          }

          allDiscs.forEach((other, j) => {
            if (!other || j >= targetSlotIdx) return;
            const from = otherFroms[j];
            const to = tuckTransform(j);
            commitAndCancelAnimations(other, { commitTransform: from });
            if (canAnimate(other)) {
              const a = other.animate([{ transform: from }, { transform: to }], {
                duration: 280,
                easing: EASE_RETURN_COVER,
                fill: "forwards",
              });
              a.onfinish = () => {
                if (landSeq !== landingSeqRef.current) return;
                other.style.transform = to;
                clearElementAnims(other);
              };
            } else {
              other.style.transform = to;
            }
          });

          // Pre-warm hidden target disc at apex slot behind blocking discs before Beat 1 ends
          clearElementAnims(targetEl);
          targetEl.style.transition = "none";
          targetEl.style.transform = apexStageTf;
          targetEl.style.zIndex = String(14 - targetSlotIdx);
          targetEl.classList.add("is-fanned");
          targetEl.classList.remove("is-front", "is-focused", "is-dragging");
          targetEl.style.opacity = "1";

          if (localActiveIdxRef.current !== -1) {
            dragReturnIdxRef.current = targetSlotIdx;
            onSelectDiscRef.current(-1);
          }

          let beat1Settled = false;
          const finishReturnToSleeve = () => {
            if (beat1Settled || landSeq !== landingSeqRef.current) return;
            beat1Settled = true;
            if (portalLandingTimerRef.current !== null) {
              window.clearTimeout(portalLandingTimerRef.current);
              portalLandingTimerRef.current = null;
            }
            const portalEl = portalElRef.current;
            const liveRotorTime = readRotorTime(portalEl);
            const rateNow = getDiscPlayingPlaybackRate(
              discSpecsRef.current[targetIdx],
              isPlayingPreviewRef.current && playingDiscIdxRef.current === targetIdx,
            );
            if (portalAnimRef.current) {
              portalAnimRef.current.onfinish = null;
            }

            // Synchronous atomic swap at apex to eliminate any shadow/opacity/liquid/rotor flash
            targetEl.style.transition = "none";
            targetEl.style.filter = "";
            targetEl.style.transform = apexStageTf;
            targetEl.style.zIndex = String(14 - targetSlotIdx);
            targetEl.classList.add("is-fanned");
            targetEl.classList.remove("is-front", "is-focused", "is-dragging");
            targetEl.style.opacity = "1";
            syncDiscBeforeReveal(targetEl, targetIdx, liveRotorTime, rateNow);
            targetEl.style.visibility = "";
            if (portalEl) {
              portalEl.style.visibility = "hidden";
            }
            if (portalAnimRef.current) {
              portalAnimRef.current.cancel();
              portalAnimRef.current = null;
            }
            if (prevDiscIdxRef.current === targetSlotIdx) {
              prevDiscIdxRef.current = localActiveIdxRef.current;
            }
            isLandingRef.current = false;
            landingDiscIdxRef.current = -1;
            landingReturningToSleeveRef.current = false;
            dragLandingIdxRef.current = -1;
            portalReadyRef.current = false;
            if (isMountedRef.current) {
              setPortalReady(false);
              setDragPortal(null);
            }

            const activeFocusSeq = focusSeqRef.current;
            const restoreTargetStyle = () => {
              if (activeFocusSeq !== focusSeqRef.current) return;
              targetEl.style.opacity = "";
              if (typeof window.requestAnimationFrame === "function") {
                window.requestAnimationFrame(() => {
                  if (activeFocusSeq !== focusSeqRef.current) return;
                  targetEl.style.transition = "";
                });
              } else {
                targetEl.style.transition = "";
              }
            };

            // Beat 2: calm slide behind cover/front discs into resting fanned slot
            if (canAnimate(targetEl)) {
              const slideAnim = targetEl.animate(
                [{ transform: apexStageTf }, { transform: restStageTf }],
                { duration: 420, easing: EASE_RETURN_BEAT2, fill: "forwards" },
              );
              slideAnim.onfinish = () => {
                if (activeFocusSeq !== focusSeqRef.current) return;
                targetEl.style.transform = restStageTf;
                clearElementAnims(targetEl);
                restoreTargetStyle();
                pushLiquid(targetIdx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
              };
            } else {
              targetEl.style.transform = restStageTf;
              restoreTargetStyle();
              pushLiquid(targetIdx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
            }

            // Batch live transform reads for blocking discs before mutating Beat 2 animations.
            const beat2OtherFroms = allDiscs.map((other, j) =>
              other && j < targetSlotIdx && j !== localActiveIdxRef.current
                ? liveTransform(other, tuckTransform(j))
                : "",
            );
            animateCoverToZero(420, EASE_RETURN_BEAT2);
            allDiscs.forEach((other, j) => {
              if (!other || j >= targetSlotIdx || j === localActiveIdxRef.current) {
                return;
              }
              const from = beat2OtherFroms[j];
              const to = restTransformRef.current(j);
              commitAndCancelAnimations(other, { commitTransform: from });
              if (canAnimate(other)) {
                const a = other.animate([{ transform: from }, { transform: to }], {
                  duration: 420,
                  easing: EASE_RETURN_BEAT2,
                  fill: "forwards",
                });
                a.onfinish = () => {
                  if (activeFocusSeq !== focusSeqRef.current) return;
                  other.style.transform = to;
                  clearElementAnims(other);
                };
              } else {
                other.style.transform = to;
              }
            });
          };

          const portalEl = portalElRef.current;
          if (!portalEl || !canAnimate(portalEl)) {
            finishReturnToSleeve();
            return;
          }
          portalEl.style.transform = releaseTransform;
          portalEl.style.filter = liftedFilter;
          const anim = portalEl.animate(
            [
              { transform: releaseTransform, filter: liftedFilter },
              { transform: apexPortalTf, filter: restShadowFilter },
            ],
            { duration: beat1Dur, easing: EASE_RETURN_BEAT1, fill: "forwards" },
          );
          portalAnimRef.current = anim;
          anim.onfinish = finishReturnToSleeve;
          portalLandingTimerRef.current = window.setTimeout(
            finishReturnToSleeve,
            beat1Dur + 80,
          );
          return;
        }

        const landTransform = formatPortalTransform(
          frontCenterX,
          frontCenterY,
          portalSize,
          curPhysNow.frontScale,
          0,
        );
        const landedFrontFilter = formatDropShadow(0, 24, 36, 0.74, liveScaleNow);
        const dist = Math.hypot(frontCenterX - cur.lastCenterX, frontCenterY - cur.lastCenterY);
        const dur = Math.round(clamp(360 + dist * 0.2, 380, 520));

        // Pre-warm hidden target disc with transition disabled to avoid any shadow/opacity flash on swap
        clearElementAnims(targetEl);
        targetEl.style.transition = "none";
        targetEl.style.transform = frontTransformRef.current;
        targetEl.style.zIndex = "30";
        targetEl.classList.add("is-fanned", "is-front", "is-focused");
        targetEl.classList.remove("is-dragging");
        targetEl.style.opacity = "1";

        animateCoverToZero(380, EASE_CLICK_PULL_BEAT2);

        if (activeDiscIdxRef.current !== targetIdx) {
          dragLandingIdxRef.current = targetSlotIdx;
          onSelectDiscRef.current(targetIdx);
        }

        let settled = false;
        const finishLanding = () => {
          if (settled || landSeq !== landingSeqRef.current) return;
          settled = true;
          if (portalLandingTimerRef.current !== null) {
            window.clearTimeout(portalLandingTimerRef.current);
            portalLandingTimerRef.current = null;
          }
          const portalEl = portalElRef.current;
          const liveRotorTime = readRotorTime(portalEl);
          const rateNow = getDiscPlayingPlaybackRate(
            discSpecsRef.current[targetIdx],
            isPlayingPreviewRef.current && playingDiscIdxRef.current === targetIdx,
          );
          if (portalAnimRef.current) {
            portalAnimRef.current.onfinish = null;
          }

          // Synchronous atomic swap BEFORE clearing portal or cancelling its animation
          targetEl.style.transition = "none";
          targetEl.style.filter = "";
          targetEl.style.transform = frontTransformRef.current;
          targetEl.style.zIndex = "30";
          targetEl.classList.add("is-fanned", "is-front", "is-focused");
          targetEl.classList.remove("is-dragging");
          targetEl.style.opacity = "1";
          syncDiscBeforeReveal(targetEl, targetIdx, liveRotorTime, rateNow);
          targetEl.style.visibility = "";
          if (portalEl) {
            portalEl.style.visibility = "hidden";
          }
          if (portalAnimRef.current) {
            portalAnimRef.current.cancel();
            portalAnimRef.current = null;
          }
          prevDiscIdxRef.current = targetSlotIdx;

          const activeFocusSeq = focusSeqRef.current;
          if (typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(() => {
              if (activeFocusSeq !== focusSeqRef.current) return;
              targetEl.style.opacity = "";
              window.requestAnimationFrame(() => {
                if (activeFocusSeq !== focusSeqRef.current) return;
                targetEl.style.transition = "";
              });
            });
          } else {
            targetEl.style.opacity = "";
            targetEl.style.transition = "";
          }

          isLandingRef.current = false;
          landingDiscIdxRef.current = -1;
          landingReturningToSleeveRef.current = false;
          dragLandingIdxRef.current = -1;
          portalReadyRef.current = false;
          pushLiquid(targetIdx, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
          if (isMountedRef.current) {
            setPortalReady(false);
            setDragPortal(null);
          }
        };

        const portalEl = portalElRef.current;
        if (!portalEl || !canAnimate(portalEl)) {
          finishLanding();
          return;
        }

        portalEl.style.transform = releaseTransform;
        portalEl.style.filter = liftedFilter;
        const anim = portalEl.animate(
          [
            { transform: releaseTransform, filter: liftedFilter },
            { transform: landTransform, filter: landedFrontFilter },
          ],
          { duration: dur, easing: EASE_CLICK_PULL_BEAT2, fill: "forwards" },
        );
        portalAnimRef.current = anim;
        anim.onfinish = finishLanding;
        portalLandingTimerRef.current = window.setTimeout(finishLanding, dur + 80);
      };

      detachWindowListenersRef.current = detach;
      ensureTouchMoveLock();
      window.addEventListener("pointermove", onWindowPointerMove, { passive: false });
      window.addEventListener("pointerup", onWindowPointerUp);
      window.addEventListener("pointercancel", onWindowPointerUp);
    },
    [
      abortActiveDrag,
      animateCoverToZero,
      apexTransform,
      applyStagePoseFromPortal,
      cancelPortalLiftRaf,
      cancelPortalReveal,
      clearJustDraggedTimer,
      computePortalPose,
      dismissInteractHint,
      enterPortalPhase,
      heroCoverRef,
      pushLiquid,
      scheduleClearJustDragged,
      syncDiscBeforeReveal,
      tuckTransform,
    ],
  );

  const handleDiscPointerMove = useCallback(
    (i: number, e: ReactPointerEvent<SVGCircleElement>) => {
      if (dragStateRef.current || e.pointerType === "touch") return;
      if (i === activeDiscIdxRef.current && activeGrooveBandsRef.current.length > 0) {
        const rNorm = computeNormalizedDiscRadius(
          e.clientX,
          e.clientY,
          e.currentTarget.getBoundingClientRect(),
        );
        const hitBand =
          rNorm !== null ? findGrooveBandAtRadius(activeGrooveBandsRef.current, rNorm) : null;
        const nextKey = hitBand ? hitBand.previewKey : null;
        setHoveredGrooveBandKey((prev) => (prev === nextKey ? prev : nextKey));
      }
      if (discSpecsRef.current[i]?.finish !== "liquid") return;
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const prev = hoverLiquidRef.current;
      if (!prev || prev.idx !== i || now - prev.t > 180) {
        hoverLiquidRef.current = { idx: i, x: e.clientX, y: e.clientY, t: now };
        return;
      }
      const dt = clamp((now - prev.t) / 1000, 0.012, 0.12);
      const vx = (e.clientX - prev.x) / dt;
      const vy = (e.clientY - prev.y) / dt;
      hoverLiquidRef.current = { idx: i, x: e.clientX, y: e.clientY, t: now };
      if (Math.hypot(vx, vy) < 18) return;
      pushLiquid(i, {
        discAccelX: clamp(-vx / 360, -4.5, 4.5),
        discAccelY: clamp(-vy / 360, -4.5, 4.5),
        kickX: clamp(vx / 1800, -0.5, 0.5),
        kickY: clamp(vy / 1800, -0.5, 0.5),
      });
    },
    [pushLiquid],
  );

  const handleDiscPointerLeave = useCallback((i: number) => {
    if (i === activeDiscIdxRef.current) {
      setHoveredGrooveBandKey(null);
    }
  }, []);

  const retractDiscs = useCallback((): Promise<void> => {
    isRetractingRef.current = true;
    setSleevesRetracted(true);
    setInnerSleeveOpenIdx(null);
    setHoveredGrooveBandKey(null);
    cancelTugAnim("commit");
    setShowInteractHint(false);
    clearAllFlips();
    prevFlipActiveIdxRef.current = -1;
    lastScheduledFaceRef.current = {};
    displayedFacesRef.current = {};
    setDisplayedFaces({});
    clearJustDraggedTimer();
    justDraggedRef.current = false;
    abortActiveDrag(true);
    focusSeqRef.current += 1;
    const coverEl = heroCoverRef.current;
    if (coverEl) {
      clearElementAnims(coverEl);
      coverEl.style.transform = "";
    }
    const sleeveEls = Array.from(
      stageRef.current?.querySelectorAll<HTMLElement>(".vinyl-inner-sleeve") ?? [],
    );
    if (cassette) return sinkCassetteShells(coverEl?.parentElement ?? null, cassette);
    const els = discRefs.current.slice(0, visibleDiscs.length).filter((e): e is HTMLDivElement => Boolean(e));
    if (els.length === 0 || prefersReducedMotion()) {
      sleeveEls.forEach((sEl) => {
        sEl.style.transition = "none";
        sEl.style.opacity = "0";
        sEl.style.transform = "translate3d(0px, 0px, 0)";
      });
      els.forEach((el, i) => {
        el.style.transition = "none";
        el.classList.remove("is-front", "is-focused", "is-fanned", "is-dragging");
        el.style.zIndex = String(14 - i);
        el.style.visibility = "hidden";
        el.style.opacity = "0";
        el.style.transform = "translate3d(0%, 0, 0)";
        clearElementAnims(el);
      });
      return Promise.resolve();
    }

    // Batch all computed style reads before any style/class writes to eliminate per-disc reflows.
    const snapshots = els.map((el) => {
      const cs = getComputedStyle(el);
      return {
        startTransform: cs.transform && cs.transform !== "none" ? cs.transform : "translateX(0px)",
        startOpacity: Number(cs.opacity || "1"),
        wasInFront: el.classList.contains("is-front") || el.style.zIndex === "30",
      };
    });

    const promises = els.map(
      (el, i) =>
        new Promise<void>((resolve) => {
          const { startTransform, startOpacity, wasInFront } = snapshots[i];
          // Disable CSS opacity transition before dropping .is-fanned so delayed discs never flash to 0
          el.style.transition = "none";
          el.style.opacity = String(startOpacity);
          el.style.transform = startTransform;
          if (!wasInFront) {
            el.style.zIndex = String(14 - i);
          }
          el.classList.remove("is-focused", "is-fanned", "is-dragging");
          el.classList.add("is-retracting");
          clearElementAnims(el);

          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            el.style.transition = "none";
            el.classList.remove("is-front", "is-fanned");
            el.style.zIndex = String(14 - i);
            el.style.visibility = "hidden";
            el.style.opacity = "0";
            el.style.transform = "translateX(0) rotate(-26deg)";
            clearElementAnims(el);
            resolve();
          };

          if (!canAnimate(el)) {
            done();
            return;
          }

          if (wasInFront) {
            const apexTf = apexTransform(i, -1);
            const p1 = el.animate(
              [
                { transform: startTransform, opacity: startOpacity },
                { transform: apexTf, opacity: 1 },
              ],
              { duration: 110, easing: EASE_PULL, fill: "both" },
            );
            p1.onfinish = () => {
              if (settled) return;
              el.style.transform = apexTf;
              el.style.opacity = "1";
              el.classList.remove("is-front");
              el.style.zIndex = String(14 - i);
              const p2 = el.animate(
                [
                  { transform: apexTf, opacity: 1, offset: 0 },
                  { transform: "translateX(0) rotate(-26deg)", opacity: 0, offset: 0.84 },
                  { transform: "translateX(0) rotate(-26deg)", opacity: 0, offset: 1 },
                ],
                { duration: 140, easing: "cubic-bezier(0.4, 0, 0.85, 0.55)", fill: "both" },
              );
              p1.cancel();
              p2.onfinish = done;
            };
            window.setTimeout(done, 340);
            return;
          }

          const revDelay = (els.length - 1 - i) * 10;
          const anim = el.animate(
            [
              { transform: startTransform, opacity: startOpacity, offset: 0 },
              { transform: "translateX(0) rotate(-26deg)", opacity: 0, offset: 0.82 },
              { transform: "translateX(0) rotate(-26deg)", opacity: 0, offset: 1 },
            ],
            { duration: 155, delay: revDelay, easing: "cubic-bezier(0.4, 0, 0.85, 0.55)", fill: "both" },
          );
          anim.onfinish = done;
          window.setTimeout(done, 155 + revDelay + 40);
        }),
    );

    return Promise.all(promises).then(() => undefined);
  }, [abortActiveDrag, cancelTugAnim, cassette, clearAllFlips, clearJustDraggedTimer, heroCoverRef, visibleDiscs.length, apexTransform]);

  useImperativeHandle(ref, () => ({ retractDiscs }), [retractDiscs]);

  const isCompact = visibleDiscs.length >= 4 || totalPages > 1;
  const thickness = jewelHinge ? (
    <span className="cd-jewel-case" aria-hidden="true" />
  ) : pressing.hasDisc || pressing.isBoxSet ? (
    <PackagingThickness packaging={pressing.packaging} />
  ) : null;
  const readout =
    activeDiscIdx === -1
      ? totalPages > 1
        ? suppressHint
          ? `${totalDiscs} ${pagerUnitPlural} · Showing ${pageStart + 1}–${pageEnd}`
          : `${totalDiscs} ${pagerUnitPlural} · Showing ${pageStart + 1}–${pageEnd} · Click or drag any disc out to inspect`
        : pressing.discs.length === 1
          ? suppressHint
            ? `${discName(pressing, 0)} · ${pressing.discs[0].label}`
            : `${discName(pressing, 0)} · ${pressing.discs[0].label} · Click or drag to inspect`
          : suppressHint
            ? `${pressing.discs.length} Discs`
            : `${pressing.discs.length} Discs · Click or drag any disc out to inspect`
      : suppressHint
        ? `${discName(pressing, activeDiscIdx)} · ${pressing.discs[activeDiscIdx]?.label ?? ""}`
        : `${discName(pressing, activeDiscIdx)} · ${pressing.discs[activeDiscIdx]?.label ?? ""} · Drag right to tuck back`;

  const activeDisc = activeDiscIdx >= 0 ? pressing.discs[activeDiscIdx] : undefined;
  const activeLabels = activeDisc && getDiscSideLabels(
    discSides, activeDiscIdx, pressing.isVinyl && !activeDisc.medium, activeDisc,
  );
  const flipTargetLabel = activeLabels?.[activeDiscFace === "front" ? "back" : "front"];
  const activeFace = displayedFaces[activeDiscIdx] ?? "front";

  const availableInnerSleeves = useMemo(
    () => (innerSleeves ? innerSleeves.slice(0, pressing.discCount) : []),
    [innerSleeves, pressing.discCount],
  );
  const hasAnyInnerSleeve = useMemo(
    () => availableInnerSleeves.some((s) => Boolean(s?.front?.trim() || s?.back?.trim())),
    [availableInnerSleeves],
  );
  const activeDiscHasInnerSleeve = Boolean(
    activeDisc &&
      isPeekingInnerSleeveEligible(
        pressing.isVinyl,
        activeDisc,
        availableInnerSleeves,
        activeDiscIdx,
      ),
  );
  const sleeveFanDelayBase =
    manualPageState.releaseId === releaseId && manualPageState.pageSwitched
      ? 0
      : (enterDelayMs ?? phys.discDelay);
  const handleInspectInnerSleeve = useCallback(
    (idx: number) => {
      if (isClosingRef.current || isRetractingRef.current) return;
      dismissInteractHint(true);
      setInnerSleeveOpenIdx(idx);
    },
    [dismissInteractHint],
  );

  const activeGrooveBands = useMemo(() => {
    if (activeDiscIdx < 0 || !pressing.isVinyl || !activeDisc) return [];
    return buildGrooveBands({
      tracklist,
      discSides,
      activeDiscIdx,
      activeDiscFace: activeFace,
      releaseId,
      disc: activeDisc,
      discCount: pressing.discs.length,
    });
  }, [
    activeDiscIdx,
    pressing.isVinyl,
    activeDisc,
    tracklist,
    discSides,
    activeFace,
    releaseId,
    pressing.discs.length,
  ]);
  activeGrooveBandsRef.current = activeGrooveBands;

  const hasPlayableGrooveBands = useMemo(
    () => activeGrooveBands.some((band) => band.playable),
    [activeGrooveBands],
  );
  const hoveredGrooveBandPlayable = useMemo(
    () =>
      hoveredGrooveBandKey !== null &&
      activeGrooveBands.some((band) => band.previewKey === hoveredGrooveBandKey && band.playable),
    [activeGrooveBands, hoveredGrooveBandKey],
  );
  const isActiveDiscPlaying = Boolean(
    isPlayingPreview &&
      activeDiscIdx >= 0 &&
      playingDiscIdx === activeDiscIdx &&
      playingDiscFace === activeFace,
  );
  const activeFacePlayingBandKey = isActiveDiscPlaying ? (preview?.playingKey ?? null) : null;
  const isEligibleTonearmDisc = Boolean(
    pressing.isVinyl &&
      activeDisc &&
      !activeDisc.medium &&
      !activeDisc.optical &&
      localActiveIdx !== -1,
  );
  const activeDiscBacklightEligible = Boolean(activeDisc && isBacklightEligible(activeDisc));
  const specularInspectionEnabled = Boolean(
    isEligibleTonearmDisc &&
      !isClosing &&
      !holdForFlight &&
      !sleevesRetracted &&
      dragPortal === null,
  );
  const effectiveLampBacklight = Boolean(
    lampBacklight &&
      activeDiscBacklightEligible &&
      localActiveIdx !== -1 &&
      !isClosing &&
      !holdForFlight &&
      !sleevesRetracted &&
      dragPortal === null,
  );
  const foregroundLightRef = useMemo<{ current: HTMLDivElement | null }>(
    () => ({ current: null }),
    [releaseId, localActiveIdx],
  );
  useDiscLightInspection(foregroundLightRef, specularInspectionEnabled);

  useEffect(() => {
    if (prevLampReleaseIdRef.current !== releaseId) {
      prevLampReleaseIdRef.current = releaseId;
      hydratedMomentKeyRef.current = null;
      lastEmittedMomentKeyRef.current = null;
      setLampBacklight(Boolean(initialLampBacklight || initialMoment?.lamp));
    }
  }, [releaseId, initialLampBacklight, initialMoment?.lamp]);

  useEffect(() => {
    if (prevInitialLampPropRef.current !== initialLampBacklight) {
      prevInitialLampPropRef.current = initialLampBacklight;
      setLampBacklight(Boolean(initialLampBacklight));
    }
  }, [initialLampBacklight]);

  useEffect(() => {
    const prevIdx = prevLampActiveDiscIdxRef.current;
    prevLampActiveDiscIdxRef.current = activeDiscIdx;
    if (activeDiscIdx === -1 && prevIdx !== -1) {
      setLampBacklight(false);
      return;
    }
    if (activeDiscIdx >= 0 && !activeDiscBacklightEligible) {
      setLampBacklight(false);
    }
  }, [activeDiscIdx, activeDiscBacklightEligible]);

  const initialMomentKey = initialMoment
    ? `${releaseId}:${initialMoment.disc ?? ""}:${initialMoment.side ?? ""}:${initialMoment.pulled ? 1 : 0}:${initialMoment.track ?? ""}:${initialMoment.lamp ? 1 : 0}`
    : null;

  useEffect(() => {
    if (!initialMoment || !initialMomentKey || holdForFlight || isClosing) return;
    if (hydratedMomentKeyRef.current === initialMomentKey) return;
    hydratedMomentKeyRef.current = initialMomentKey;

    if (!pressing.hasDisc || pressing.discs.length === 0) return;

    const requestedSide = (initialMoment.side ?? "").trim().toUpperCase();
    const matchesSideLabel = (label: string, badge: string): boolean => {
      const normalized = label.trim().toUpperCase();
      return normalized === badge || normalized === `SIDE ${badge}` || normalized === `DISC ${badge}`;
    };

    let targetIdx = 0;
    if (
      typeof initialMoment.disc === "number" &&
      Number.isInteger(initialMoment.disc) &&
      initialMoment.disc >= 1
    ) {
      targetIdx = Math.min(pressing.discs.length - 1, Math.max(0, initialMoment.disc - 1));
    } else if (requestedSide) {
      for (let idx = 0; idx < pressing.discs.length; idx++) {
        const d = pressing.discs[idx];
        const labels = getDiscSideLabels(discSides, idx, pressing.isVinyl && !d.medium, d);
        if (matchesSideLabel(labels.front, requestedSide) || matchesSideLabel(labels.back, requestedSide)) {
          targetIdx = idx;
          break;
        }
      }
    }

    const targetDisc = pressing.discs[targetIdx];
    const targetLabels = getDiscSideLabels(
      discSides,
      targetIdx,
      pressing.isVinyl && !targetDisc.medium,
      targetDisc,
    );
    const wantsBackFace = Boolean(requestedSide && matchesSideLabel(targetLabels.back, requestedSide));
    const shouldPull = Boolean(
      initialMoment.pulled ||
        initialMoment.lamp ||
        requestedSide ||
        (typeof initialMoment.disc === "number" && initialMoment.disc > 1),
    );

    if (shouldPull && activeDiscIdx === -1) {
      onSelectDiscRef.current(targetIdx);
    }
    if (shouldPull && wantsBackFace && activeDiscFace === "front" && onFlipDiscRef.current) {
      onFlipDiscRef.current();
    }
    if (initialMoment.lamp) {
      setLampBacklight(isBacklightEligible(targetDisc));
    }
  }, [
    initialMoment,
    initialMomentKey,
    holdForFlight,
    isClosing,
    pressing.hasDisc,
    pressing.discs,
    pressing.isVinyl,
    discSides,
    activeDiscIdx,
    activeDiscFace,
  ]);

  const liveMoment = useMemo<ShowcaseListeningMoment>(() => {
    if (activeDiscIdx < 0 || !activeDisc) {
      return {};
    }
    const rawSideLabel = activeLabels?.[activeFace] ?? "";
    const sideMatch = rawSideLabel.trim().match(/^(?:Side|Disc)\s+([A-Z0-9]+)$/i);
    const sideBadge = sideMatch
      ? sideMatch[1].toUpperCase()
      : rawSideLabel.trim().toUpperCase() || undefined;
    const playingBand = activeFacePlayingBandKey
      ? activeGrooveBands.find((band) => band.previewKey === activeFacePlayingBandKey)
      : undefined;
    const trackPos = playingBand?.track.position?.trim() || undefined;
    return {
      disc: activeDiscIdx + 1,
      side: sideBadge,
      pulled: true,
      track: trackPos,
      lamp: effectiveLampBacklight || undefined,
    };
  }, [
    activeDiscIdx,
    activeDisc,
    activeLabels,
    activeFace,
    activeFacePlayingBandKey,
    activeGrooveBands,
    effectiveLampBacklight,
  ]);

  useEffect(() => {
    const cb = onMomentChangeRef.current;
    if (!cb) return;
    const key = `${releaseId}:${liveMoment.disc ?? ""}:${liveMoment.side ?? ""}:${liveMoment.pulled ? 1 : 0}:${liveMoment.track ?? ""}:${liveMoment.lamp ? 1 : 0}`;
    if (lastEmittedMomentKeyRef.current === key) return;
    lastEmittedMomentKeyRef.current = key;
    cb(liveMoment);
  }, [releaseId, liveMoment]);

  const showTonearm = Boolean(
    isEligibleTonearmDisc &&
      !isClosing &&
      !holdForFlight &&
      !sleevesRetracted &&
      dragPortal === null,
  );
  const activeDiscRelSize = activeDisc ? relativeDiscSize(activeDisc, pressing.size) : undefined;
  const activeDiscScale =
    activeDiscRelSize === "10in"
      ? 0.84
      : activeDiscRelSize === "7in"
        ? pressing.size === "10in"
          ? 0.74
          : 0.64
        : 1;

  useEffect(() => {
    setHoveredGrooveBandKey(null);
  }, [activeDiscIdx, activeFace, releaseId, isClosing, holdForFlight, dragPortal]);
  const shownCover = showingBackCover ? backCoverSrc : coverSrc;
  const stageCoverSrc = !__IS_SHOWCASE__
    ? (withCoverWidth(coverSrc, 1200) ?? coverSrc)
    : coverSrc;
  const resolvedCoverPlaceholder =
    coverPlaceholderSrc ?? (!__IS_SHOWCASE__ ? withCoverWidth(coverSrc, 512) : null);
  const handleStageCoverSettled = useCallback(
    (settled: string | null) => {
      onCoverSettled?.(settled ? coverSrc : null);
    },
    [onCoverSettled, coverSrc],
  );
  const canZoomCover = shownCover && !holdForFlight && !isClosing;
  const hasSleeveControls = backCoverKey !== null || Boolean(gatefoldSrc);
  // Vinyl comes in a sleeve; CDs, cassettes and other media come in a case.
  const coverGroupLabel = pressing.isVinyl ? "Sleeve" : "Case";
  return (
    <div
      className={
        focusedMode
          ? "flex flex-col items-center gap-0 lg:gap-5"
          : "flex flex-col items-center gap-6"
      }
    >
      <div
        className="sleeve-stage-sizer"
        style={
          {
            "--base-w": `${cassette ? cassette.width : phys.baseW + jewelHinge}px`,
            "--base-h": `${cassette ? cassette.height : phys.baseH}px`,
            "--s": String(stageScale),
          } as CSSProperties
        }
      >
        <div
          ref={stageRef}
          data-sleeve-size={pressing.size}
          data-has-small-vinyl={hasSmallVinyl ? "true" : undefined}
          data-cd-case={jewelHinge ? "jewel" : undefined}
          className={`sleeve-stage pkg-${pressing.packaging}${
            pressing.discs.length === 0 ? " no-discs" : ""
          }${isCassette ? " has-cassette" : ""}`}
          style={{
            isolation: "isolate",
            ...(cassette ? cassetteStageVars(cassette) : null),
            ...(jewelHinge ? { "--jewel-hinge": `${jewelHinge}px` } : null),
          }}
        >
          {Array.from({ length: visibleDiscs.length }, (_, k) => {
            const slotIdx = visibleDiscs.length - 1 - k;
            const i = pageStart + slotIdx;
            const disc = visibleDiscs[slotIdx];
            const faces = getDiscSideLabels(
              discSides,
              i,
              pressing.isVinyl && !disc.medium,
              disc,
            );
            const shownFace: DiscFace = displayedFaces[i] ?? "front";
            const isFlipped = shownFace === "back";
            const isForegroundSlot = slotIdx === localActiveIdx;
            const layer = isForegroundSlot ? "foreground" : "sleeve";
            const spinningState = isPlayingPreview && localPlayingIdx === slotIdx ? "fast" : "idle";
            const isDiscPaused = portalReady && dragPortal?.idx === i;
            const showSlotGrooveOverlay =
              isForegroundSlot &&
              activeGrooveBands.length > 0 &&
              !isClosing &&
              !holdForFlight &&
              !sleevesRetracted &&
              !isDiscPaused;
            const sleeveImage = isPeekingInnerSleeveEligible(
              pressing.isVinyl,
              disc,
              availableInnerSleeves,
              i,
            )
              ? resolvePeekingInnerSleeveImage(availableInnerSleeves, i)
              : null;
            const handleHitClick = (e: ReactMouseEvent<SVGCircleElement>) => {
              if (isClosing || isRetractingRef.current) return;
              dismissInteractHint(true);
              if (justDraggedRef.current) {
                justDraggedRef.current = false;
                clearJustDraggedTimer();
                return;
              }
              if (activeDiscIdx === i && activeGrooveBands.length > 0) {
                const rNorm = computeNormalizedDiscRadius(
                  e.clientX,
                  e.clientY,
                  e.currentTarget.getBoundingClientRect(),
                );
                const hitBand =
                  rNorm !== null ? findGrooveBandAtRadius(activeGrooveBands, rNorm) : null;
                if (hitBand && hitBand.playable) {
                  if (preview && hitBand.audioUrl) {
                    const startingPlayback = !(
                      preview.playingKey === hitBand.previewKey && preview.isPlaying
                    );
                    preview.toggleTrack(
                      hitBand.previewKey,
                      hitBand.audioUrl,
                      hitBand.track.title,
                      plexTrackDuration(hitBand.track),
                    );
                    if (startingPlayback) {
                      playNeedleDropSfx();
                      onPlayTrack?.(hitBand.track, hitBand.previewKey);
                    }
                    return;
                  }
                  if (onPlayTrack) {
                    playNeedleDropSfx();
                    onPlayTrack(hitBand.track, hitBand.previewKey);
                    return;
                  }
                }
              }
              onSelectDisc(activeDiscIdx === i ? -1 : i);
            };
            return (
              <Fragment key={`${releaseId}-disc-${i}`}>
                <div
                  ref={(node) => {
                    discRefs.current[slotIdx] = node;
                    if (isForegroundSlot) {
                      foregroundLightRef.current = node;
                    }
                  }}
                  data-disc-idx={i}
                  data-disc-layer={layer}
                  data-disc-spinning={spinningState}
                  data-disc-paused={isDiscPaused ? "true" : undefined}
                  data-lamp-backlight={
                    isForegroundSlot && effectiveLampBacklight ? "true" : undefined
                  }
                  data-groove-hover={
                    isForegroundSlot && hoveredGrooveBandPlayable ? "true" : undefined
                  }
                  data-packed={disc.medium}
                  data-disc-size={relativeDiscSize(disc, pressing.size)}
                  data-testid={slotIdx === 0 ? "release-hero-vinyl-peek" : undefined}
                  className="vinyl-disc"
                  style={{ zIndex: 14 - slotIdx }}
                >
                  <div className="vinyl-disc-flip-scene">
                    {isForegroundSlot && effectiveLampBacklight && (
                      <div
                        aria-hidden="true"
                        data-testid="vinyl-lamp-backdrop"
                        className="vinyl-lamp-backdrop"
                      />
                    )}
                    <div
                      ref={(node) => {
                        flipperRefs.current[slotIdx] = node;
                      }}
                      className={`vinyl-disc-flipper ${isFlipped ? "is-flipped" : ""}`}
                      data-disc-face={shownFace}
                    >
                      <VinylDiscSvg
                        disc={disc}
                        uid={`${releaseId}-${i}`}
                        patternSeed={`${releaseId}-${i}`}
                        discIdx={i}
                        coverSrc={coverSrc}
                        sideLabel={
                          pressing.isVinyl && !disc.medium
                            ? isFlipped
                              ? faces.back
                              : faces.front
                            : undefined
                        }
                        isBackFace={isFlipped}
                        enableSpecularLight={isForegroundSlot && specularInspectionEnabled}
                        lampBacklight={isForegroundSlot && effectiveLampBacklight}
                        paused={isDiscPaused}
                        playing={spinningState === "fast"}
                        onHitClick={handleHitClick}
                        onHitPointerDown={(e) => handleDiscPointerDown(slotIdx, i, e)}
                        onHitPointerMove={(e) => handleDiscPointerMove(i, e)}
                        onHitPointerLeave={() => handleDiscPointerLeave(i)}
                      />
                      {showSlotGrooveOverlay && (
                        <GrooveBandOverlay
                          bands={activeGrooveBands}
                          activeBandKey={activeFacePlayingBandKey}
                          hoveredBandKey={hoveredGrooveBandKey}
                        />
                      )}
                    </div>
                  </div>
                </div>
                {sleeveImage && (
                  <PeekingInnerSleeve
                    globalIdx={i}
                    slotIdx={slotIdx}
                    visibleDiscCount={visibleDiscs.length}
                    packaging={pressing.packaging}
                    sleeve={sleeveImage}
                    fanDelayMs={sleeveFanDelayBase + slotIdx * phys.discStagger}
                    fanDurationMs={phys.discDur}
                    skipFanEnter={skipFanEnter}
                    holdForFlight={holdForFlight}
                    isRetracted={sleevesRetracted || isClosing}
                    isActiveDisc={isForegroundSlot}
                    isSomeDiscActive={localActiveIdx !== -1}
                    onInspect={handleInspectInnerSleeve}
                  />
                )}
              </Fragment>
            );
          })}
          {cassette && (
            <CassetteShells
              count={pressing.discCount}
              enterDelayMs={enterDelayMs ?? phys.discDelay}
              holdForFlight={holdForFlight}
              spinningIdx={isPlayingPreview ? playingDiscIdx : null}
              images={pressing.shellImages}
            />
          )}
          <div
            ref={heroCoverRef}
            data-testid="release-hero-cover"
            className="hero-cover"
            data-turns={backCoverSrc ? "true" : undefined}
            onClick={() => {
              if (isClosing) return;
              if (activeDiscIdx !== -1) onSelectDisc(-1);
              else if (canZoomCover) setZoom("cover");
            }}
          >
            {cassette ? (
              <CassetteCase
                boxed={cassette.boxed}
                holdForFlight={holdForFlight}
                isClosing={isClosing}
              />
            ) : (
              !backCoverSrc && thickness
            )}
            {backCoverSrc ? (
              <div
                data-testid="hero-cover-flipper"
                data-cover-face={showingBackCover ? "back" : "front"}
                className="hero-cover-flipper"
              >
                {!cassette && thickness && (
                  <>
                    <div
                      data-testid="hero-cover-thickness-front"
                      className="hero-cover-thickness hero-cover-thickness-front"
                      aria-hidden="true"
                    >
                      {thickness}
                    </div>
                    <div
                      data-testid="hero-cover-thickness-back"
                      className="hero-cover-thickness hero-cover-thickness-back"
                      aria-hidden="true"
                    >
                      {thickness}
                    </div>
                  </>
                )}
                <div className="hero-cover-clip hero-cover-face">
                  <CoverArt
                    eager
                    src={stageCoverSrc}
                    placeholderSrc={resolvedCoverPlaceholder}
                    fetchPriority="high"
                    onSettled={handleStageCoverSettled}
                    title={title}
                    className="h-full w-full"
                  />
                </div>
                <div className="hero-cover-clip hero-cover-face hero-cover-back">
                  {backCoverMounted && (
                    <img
                      src={backCoverSrc}
                      alt={`${title} (back cover)`}
                      draggable={false}
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-contain"
                    />
                  )}
                </div>
              </div>
            ) : (
              <div className="hero-cover-clip">
                <CoverArt
                  eager
                  src={stageCoverSrc}
                  placeholderSrc={resolvedCoverPlaceholder}
                  fetchPriority="high"
                  onSettled={handleStageCoverSettled}
                  title={title}
                  className="h-full w-full"
                />
              </div>
            )}
            {canZoomCover && activeDiscIdx === -1 && (
              <button
                type="button"
                aria-label="Zoom cover"
                aria-haspopup="dialog"
                className="absolute inset-0 z-[4] cursor-zoom-in focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
            )}
          </div>
          {showTonearm && (
            <PlatterTonearm
              packaging={pressing.packaging}
              discScale={activeDiscScale}
              bands={activeGrooveBands}
              preview={preview}
              isActiveDiscPlaying={isActiveDiscPlaying}
              activeTrackKey={activeFacePlayingBandKey}
              visible={showTonearm}
            />
          )}
        </div>
        {hintMounted && (
          <div
            role="status"
            aria-live="polite"
            data-testid="vinyl-interact-hint"
            data-state={hintExiting ? "exiting" : "open"}
            style={{
              borderColor: "color-mix(in srgb, var(--detail-accent, var(--accent)) 50%, transparent)",
            }}
            className={`vinyl-interact-hint pointer-events-none absolute -top-3 right-0 z-[26] inline-flex items-center gap-1.5 rounded-full border bg-[#191512] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f6f1e8] shadow-[0_8px_22px_rgba(0,0,0,0.62)] sm:bottom-[calc(100%+6px)] sm:top-auto ${
              hintExiting ? "vinyl-hint-exit" : "vinyl-hint-enter"
            }`}
          >
            <span>{isCoarsePointer ? "Drag or tap disc" : "Click or drag disc"}</span>
            <span className="vinyl-hint-arrow inline-flex shrink-0">
              <ArrowRight
                aria-hidden="true"
                className="h-3 w-3 shrink-0 text-[var(--detail-accent,var(--accent))]"
              />
            </span>
          </div>
        )}
      </div>

      {(hasSleeveControls || activeDisc) && (
        <div
          data-testid="stage-controls"
          className={`stage-controls ${focusedMode ? "mt-2.5 lg:mt-0" : ""} ${animateMetaClass}`}
        >
          {hasSleeveControls && (
            <StageControlGroup label={coverGroupLabel} testId="stage-controls-sleeve">
              {backCoverKey && (
                <StageControlButton
                  icon={RotateCw}
                  label={showingBackCover ? "Front cover" : "Back cover"}
                  aria-label={showingBackCover ? "Show front cover" : "Show back cover"}
                  aria-pressed={showingBackCover}
                  onClick={() => {
                    if (!showingBackCover) setRequestedBackCoverKey(backCoverKey);
                    setFlippedCoverKey(showingBackCover ? null : backCoverKey);
                  }}
                />
              )}
              {gatefoldSrc && (
                <GatefoldInterior
                  key={`${releaseId}:${gatefoldSrc}:${gatefoldCenterSrc ?? ""}:${gatefoldRightSrc ?? ""}:${gatefoldPanels ?? 2}`}
                  title={title}
                  interior={gatefoldSrc}
                  centerInterior={gatefoldCenterSrc}
                  rightInterior={gatefoldRightSrc}
                  panelCount={gatefoldPanels}
                  cover={stageCoverSrc}
                  backCover={backCoverSrc}
                  initialFace={showingBackCover ? "back" : "front"}
                  coverRef={heroCoverRef}
                />
              )}
              {canZoomCover && (
                <StageControlButton
                  icon={ZoomIn}
                  label="Zoom"
                  className="stage-control-zoom"
                  title="Zoom cover"
                  aria-label="Zoom cover"
                  aria-haspopup="dialog"
                  onClick={() => setZoom("cover")}
                />
              )}
            </StageControlGroup>
          )}
          {activeDisc && (
            <StageControlGroup label="Disc" testId="stage-controls-disc" className="stage-control-group-enter">
              {onFlipDisc && (
                <StageControlButton
                  icon={RotateCw}
                  label={`Flip to ${flipTargetLabel}`}
                  disabled={flipDiscDisabled}
                  title={
                    flipDiscDisabled
                      ? "Pause preview before flipping disc"
                      : `Flip disc to ${flipTargetLabel}`
                  }
                  onClick={onFlipDisc}
                />
              )}
              {pressing.isVinyl && !activeDisc.medium && activeDiscHasInnerSleeve && (
                <StageControlButton
                  icon={ImageIcon}
                  label="Inner sleeve"
                  aria-haspopup="dialog"
                  onClick={() => setInnerSleeveOpenIdx(activeDiscIdx)}
                />
              )}
              {activeDiscBacklightEligible && (
                <StageControlButton
                  icon={Lamp}
                  label="Hold to lamp"
                  className="stage-control-lamp"
                  aria-label="Hold to lamp"
                  aria-pressed={effectiveLampBacklight}
                  title={
                    effectiveLampBacklight
                      ? "Turn off warm lamp backlight"
                      : "Hold vinyl up to a warm lamp"
                  }
                  onClick={() => setLampBacklight((cur) => !cur)}
                />
              )}
              {hasPlayableGrooveBands && (
                <StageControlButton
                  icon={needleSfxEnabled ? Volume2 : VolumeX}
                  label="Needle SFX"
                  className="stage-control-sfx"
                  aria-label="Needle SFX"
                  aria-pressed={needleSfxEnabled}
                  title={
                    needleSfxEnabled
                      ? "Needle SFX on — click to mute vinyl needle-drop sound"
                      : "Needle SFX off — click to enable vinyl needle-drop sound"
                  }
                  onClick={() => {
                    const next = !needleSfxEnabled;
                    setNeedleDropSfxEnabled(next);
                    setNeedleSfxEnabled(next);
                  }}
                />
              )}
              <StageControlButton
                icon={ZoomIn}
                label="Zoom"
                className="stage-control-zoom"
                title="Zoom disc"
                aria-label="Zoom disc"
                aria-haspopup="dialog"
                onClick={() => setZoom("disc")}
              />
              <StageControlButton
                icon={X}
                label="Put disc back"
                onClick={() => {
                  if (isClosing) return;
                  dismissInteractHint(true);
                  onSelectDisc(-1);
                }}
              />
            </StageControlGroup>
          )}
        </div>
      )}

      {pressing.isVinyl && hasAnyInnerSleeve && (
        <InnerSleeveViewer
          key={`${releaseId}-inner-sleeves`}
          title={title}
          sleeves={availableInnerSleeves}
          activeDiscIdx={activeDiscIdx >= 0 ? activeDiscIdx : 0}
          openIndex={innerSleeveOpenIdx}
          onOpenChange={setInnerSleeveOpenIdx}
          hideTrigger
        />
      )}
      {zoom === "cover" && shownCover && (
        <ArtworkZoom
          title={title}
          label={showingBackCover ? "Back cover" : "Front cover"}
          onClose={() => setZoom(null)}
          src={shownCover}
        />
      )}
      {zoom === "disc" && activeDisc && activeLabels && (
        <ArtworkZoom
          title={title}
          label={`${discName(pressing, activeDiscIdx)} · ${activeLabels[activeFace]}`}
          onClose={() => setZoom(null)}
          enableSpecularLight={Boolean(
            pressing.isVinyl && !activeDisc.optical && !activeDisc.medium,
          )}
          lampBacklight={effectiveLampBacklight}
          extraActions={
            activeDiscBacklightEligible ? (
              <button
                type="button"
                aria-pressed={effectiveLampBacklight}
                title={
                  effectiveLampBacklight
                    ? "Turn off warm lamp backlight"
                    : "Hold vinyl up to a warm lamp"
                }
                onClick={() => setLampBacklight((cur) => !cur)}
                className={`inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-[2px] border px-2.5 font-mono text-[10px] uppercase tracking-[0.08em] transition ${
                  effectiveLampBacklight
                    ? "border-accent bg-accent/20 text-ink"
                    : "border-ink/20 bg-surface text-ink/80 hover:border-accent hover:text-ink"
                }`}
              >
                <Lamp aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Hold to lamp</span>
              </button>
            ) : undefined
          }
        >
          <VinylDiscSvg
            disc={activeDisc}
            uid={`${releaseId}-${activeDiscIdx}-zoom`}
            patternSeed={`${releaseId}-${activeDiscIdx}`}
            discIdx={activeDiscIdx}
            coverSrc={coverSrc}
            sideLabel={activeLabels[activeFace]}
            isBackFace={activeFace === "back"}
            enableSpecularLight={Boolean(
              pressing.isVinyl && !activeDisc.optical && !activeDisc.medium,
            )}
            lampBacklight={effectiveLampBacklight}
            liveLiquid={false}
            fullRes
          />
        </ArtworkZoom>
      )}

      {pressing.discs.length > 0 && (
        <div
          data-testid="stage-swatch-controls"
          data-collapsed={focusedMode ? "true" : "false"}
          className="mobile-focus-collapse w-full max-w-[492px]"
        >
          <div className="collapse-inner">
            <div className={`flex w-full flex-col items-center gap-2 ${animateMetaClass}`}>
              {totalPages > 1 && (
                <div
                  data-testid="stage-disc-pager"
                  role="group"
                  aria-label="Box set disc sets"
                  className="flex flex-wrap justify-center gap-1.5"
                >
                  {Array.from({ length: totalPages }, (_, p) => {
                    const pStart = p * MAX_STAGE_DISCS;
                    const pEnd = Math.min(totalDiscs, pStart + MAX_STAGE_DISCS);
                    const isActivePage = p === effectivePage;
                    const hasPlayingDisc =
                      playingDiscIdx !== null &&
                      playingDiscIdx >= pStart &&
                      playingDiscIdx < pEnd;
                    const pageLabel =
                      totalPages <= 3
                        ? `${pagerUnitPlural} ${pStart + 1}–${pEnd}`
                        : `${pStart + 1}–${pEnd}`;
                    return (
                      <button
                        key={`${releaseId}-stage-page-${p}`}
                        type="button"
                        aria-pressed={isActivePage}
                        onClick={() => {
                          if (isClosing) return;
                          dismissInteractHint(true);
                          setManualPageState({
                            releaseId,
                            page: p,
                            forActiveIdx: activeDiscIdx,
                            pageSwitched: true,
                          });
                        }}
                        style={
                          isActivePage
                            ? {
                                borderColor: "var(--detail-accent, #d6a054)",
                                backgroundColor:
                                  "color-mix(in srgb, var(--detail-accent, #d6a054) 18%, transparent)",
                              }
                            : hasPlayingDisc
                              ? {
                                  borderColor:
                                    "color-mix(in srgb, var(--detail-accent, #d6a054) 55%, transparent)",
                                  backgroundColor:
                                    "color-mix(in srgb, var(--detail-accent, #d6a054) 10%, transparent)",
                                }
                              : undefined
                        }
                        className={`inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-0.5 font-mono text-[9.8px] uppercase tracking-[0.06em] transition ${
                          isActivePage || hasPlayingDisc
                            ? "text-[#f6f1e8]"
                            : "border-[rgba(246,241,232,0.16)] bg-[rgba(15,12,10,0.34)] text-[rgba(246,241,232,0.72)] hover:border-[rgba(246,241,232,0.34)] hover:text-[#f6f1e8]"
                        }`}
                      >
                        <span>{pageLabel}</span>
                        {hasPlayingDisc && !isActivePage && (
                          <span
                            className="now-playing-dot"
                            data-playing={isPlayingPreview ? "true" : "false"}
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="flex flex-wrap justify-center gap-1.5">
                {visibleDiscs.map((disc, slotIdx) => {
                  const i = pageStart + slotIdx;
                  const isLoadedPlaying = playingDiscIdx === i;
                  const isSpinningPlaying = isLoadedPlaying && isPlayingPreview;
                  const shownFace: DiscFace = displayedFaces[i] ?? "front";
                  const isLiquidDisc = disc.finish === "liquid";
                  return (
                    <button
                      key={`${releaseId}-swatch-${i}`}
                      type="button"
                      data-swatch-idx={i}
                      data-swatch-playing={
                        isSpinningPlaying ? "playing" : isLoadedPlaying ? "paused" : undefined
                      }
                      aria-label={`Highlight ${discName(pressing, i)}: ${disc.label}`}
                      aria-pressed={activeDiscIdx === i}
                      onClick={() => {
                        if (isClosing) return;
                        dismissInteractHint(true);
                        onSelectDisc(activeDiscIdx === i ? -1 : i);
                      }}
                      className={`disc-swatch-btn ${isCompact ? "compact" : ""} ${
                        activeDiscIdx === i ? "active" : ""
                      } ${isLoadedPlaying ? "is-playing" : ""}`}
                    >
                      <span
                        className={`swatch-mini ${
                          isLoadedPlaying ? (isLiquidDisc ? "is-liquid-playing" : "is-spinning") : ""
                        }`}
                        data-spin-state={isSpinningPlaying ? "running" : "paused"}
                      >
                        <VinylDiscSvg
                          disc={disc}
                          uid={`${releaseId}-${i}`}
                          patternSeed={`${releaseId}-${i}`}
                          coverSrc={coverSrc}
                          isBackFace={shownFace === "back"}
                          liveLiquid={false}
                          mini
                        />
                      </span>
                      <span>{isCompact ? discName(pressing, i) : `${discName(pressing, i)} · ${disc.label}`}</span>
                      {isLoadedPlaying && activeDiscIdx !== i && (
                        <span
                          className="now-playing-dot"
                          data-playing={isSpinningPlaying ? "true" : "false"}
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
              <div
                className={`min-h-[15px] text-center font-mono text-[10px] uppercase tracking-[0.07em] transition-opacity ${
                  suppressHint ? "text-[rgba(246,241,232,0.44)]" : "text-[rgba(246,241,232,0.62)]"
                }`}
              >
                {readout}
              </div>
            </div>
          </div>
        </div>
      )}

      {dragPortal &&
        createPortal(
          <div
            ref={portalElRef}
            data-testid="vinyl-drag-portal"
            data-disc-idx={dragPortal.idx}
            className="vinyl-drag-portal"
            style={{
              left: 0,
              top: 0,
              width: `${dragPortal.size}px`,
              height: `${dragPortal.size}px`,
              opacity: portalReady ? 1 : 0.002,
              transform: latestPortalTransformRef.current || dragPortal.initialTransform,
              filter: latestPortalFilterRef.current || dragPortal.initialFilter,
            }}
          >
            <VinylDiscSvg
              disc={dragPortal.disc}
              uid={`${releaseId}-${dragPortal.idx}-drag`}
              patternSeed={`${releaseId}-${dragPortal.idx}`}
              coverSrc={coverSrc}
              discIdx={dragPortal.idx}
              sideLabel={dragPortal.sideLabel}
              isBackFace={dragPortal.isBackFace}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}));
