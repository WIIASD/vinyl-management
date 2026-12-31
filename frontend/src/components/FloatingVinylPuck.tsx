import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Music2,
  Pause,
  Play,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  type MutableRefObject,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { flipLiquidSim, pushLiquidMotion } from "../lib/liquidSim";
import { prefersReducedMotion, useAnimatedMount } from "../lib/useAnimatedMount";
import {
  cancelTrackedAnimations,
  commitAndCancelAnimations,
  handoffFromLivePose,
  sampleAnimationProgress,
  sampleLiveOpacity,
  sampleLiveTransform,
  sampleLiveTranslate2D,
  sampleTrackedFlipPose,
  type TrackedFlipRun,
} from "../lib/waapiHandoff";
import {
  formatPreviewTimer,
  type NowPlayingMeta,
  type TrackPreviewState,
  usePreviewPlaybackTime,
  usePreviewVolume,
} from "../lib/useTrackPreviewAudio";
import type { DiscFace } from "../lib/vinylPressing";
import { VinylDiscSvg } from "./VinylDiscSvg";

const RING_RADIUS = 26.5;
const CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const FLIP_PHASE_MS = 340;
const SWAP_OUT_MS = 240;
const SWAP_IN_MS = 300;
const ANIM_SAFETY_BUFFER_MS = 80;
const DRAG_THRESHOLD_PX = 6;
const DRAG_VIEWPORT_MARGIN_PX = 8;
const SNAP_ANIM_DURATION_MS = 340;
const SUPPRESS_CLICK_TIMEOUT_MS = 250;

type PuckSwapRun = {
  kind: "swap";
  phase: 1 | 2;
  fromXPct: number;
  toXPct: number;
  fromScale: number;
  toScale: number;
  fromOpacity: number;
  toOpacity: number;
  startPerfMs: number;
  durationMs: number;
};

type PuckDiscRun = ({ kind: "flip" } & TrackedFlipRun) | PuckSwapRun;
type PuckDiscRunTemplate =
  | Omit<{ kind: "flip" } & TrackedFlipRun, "startPerfMs">
  | Omit<PuckSwapRun, "startPerfMs">;

export type PuckCorner = "bottom-right" | "bottom-left" | "top-right" | "top-left";
export const PUCK_CORNER_STORAGE_KEY = "vinyl_puck_corner_v1";
export const PUCK_DOCKED_STORAGE_KEY = "vinyl_puck_docked_v1";

const VALID_PUCK_CORNERS: ReadonlySet<string> = new Set<PuckCorner>([
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left",
]);

const CORNER_POSITION_CLASSES: Record<PuckCorner, string> = {
  "bottom-right":
    "bottom-[calc(20px+env(safe-area-inset-bottom,0px))] right-[calc(16px+env(safe-area-inset-right,0px))] sm:bottom-7 sm:right-7",
  "bottom-left":
    "bottom-[calc(20px+env(safe-area-inset-bottom,0px))] left-[calc(16px+env(safe-area-inset-left,0px))] sm:bottom-7 sm:left-7",
  "top-right":
    "top-[calc(20px+env(safe-area-inset-top,0px))] right-[calc(16px+env(safe-area-inset-right,0px))] sm:top-7 sm:right-7",
  "top-left":
    "top-[calc(20px+env(safe-area-inset-top,0px))] left-[calc(16px+env(safe-area-inset-left,0px))] sm:top-7 sm:left-7",
};

const PUCK_BADGE_CLS =
  "flex h-6 w-6 items-center justify-center rounded-full bg-[#15120f]/90 ring-1 ring-[var(--puck-accent)] text-[var(--puck-accent)] shadow-[0_2px_6px_rgba(0,0,0,0.6)]";

export function readSavedPuckCorner(): PuckCorner {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "bottom-right";
    const raw = window.localStorage.getItem(PUCK_CORNER_STORAGE_KEY);
    return raw && VALID_PUCK_CORNERS.has(raw) ? (raw as PuckCorner) : "bottom-right";
  } catch {
    return "bottom-right";
  }
}

function writeSavedPuckCorner(corner: PuckCorner): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(PUCK_CORNER_STORAGE_KEY, corner);
  } catch {
    // ignore storage quota/privacy mode failures
  }
}

export function readSavedPuckDocked(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    return window.localStorage.getItem(PUCK_DOCKED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSavedPuckDocked(docked: boolean): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(PUCK_DOCKED_STORAGE_KEY, docked ? "1" : "0");
  } catch {
    // ignore storage quota/privacy mode failures
  }
}

function pickPuckCorner(centerX: number, centerY: number, vx: number, vy: number, useMomentum: boolean): PuckCorner {
  const projX = useMomentum ? centerX + clamp(vx * 140, -220, 220) : centerX;
  const projY = useMomentum ? centerY + clamp(vy * 140, -220, 220) : centerY;
  const isRight = projX >= window.innerWidth / 2;
  const isBottom = projY >= window.innerHeight / 2;
  if (isBottom) return isRight ? "bottom-right" : "bottom-left";
  return isRight ? "top-right" : "top-left";
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function PuckTimeLabel({ preview }: { preview: TrackPreviewState }) {
  const { currentTime, duration } = usePreviewPlaybackTime(preview);
  return (
    <span className="shrink-0">{formatPreviewTimer(currentTime, duration)}</span>
  );
}

function PuckLinearProgress({ preview }: { preview: TrackPreviewState }) {
  const { progress } = usePreviewPlaybackTime(preview);
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return (
    <div
      data-testid="floating-puck-linear-progress"
      className="h-full rounded-full transition-[width] duration-150 ease-linear"
      style={{
        width: `${Math.round(clamped * 100)}%`,
        backgroundColor: "var(--puck-accent)",
      }}
    />
  );
}

function PuckProgressRing({ preview }: { preview: TrackPreviewState }) {
  const { progress } = usePreviewPlaybackTime(preview);
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return (
    <circle
      cx="28"
      cy="28"
      r={RING_RADIUS}
      stroke="var(--puck-accent)"
      strokeWidth="2"
      strokeLinecap="round"
      fill="none"
      strokeDasharray={CIRCUMFERENCE}
      strokeDashoffset={CIRCUMFERENCE * (1 - clamped)}
      data-puck-progress=""
    />
  );
}

function PuckVolumeButton({
  preview,
  buttonRef,
  trayTabIndex,
  volumeSupported,
  showVolumePopover,
  expanded,
  isDragging,
  volumePopoverOpen,
  lastPointerTypeRef,
  onClearHoverClose,
  onScheduleHoverClose,
  onUpdatePopoverAnchor,
  onSetVolumePopoverOpen,
}: {
  preview: TrackPreviewState;
  buttonRef: RefObject<HTMLButtonElement>;
  trayTabIndex: number;
  volumeSupported: boolean;
  showVolumePopover: boolean;
  expanded: boolean;
  isDragging: boolean;
  volumePopoverOpen: boolean;
  lastPointerTypeRef: MutableRefObject<string>;
  onClearHoverClose: () => void;
  onScheduleHoverClose: () => void;
  onUpdatePopoverAnchor: () => void;
  onSetVolumePopoverOpen: (open: boolean) => void;
}) {
  const { volume, muted } = usePreviewVolume(preview);
  const currentVolume = clamp(volume, 0, 1);
  const isEffectivelyMuted = Boolean(muted || (volumeSupported && currentVolume === 0));
  const VolumeIcon = isEffectivelyMuted
    ? VolumeX
    : volumeSupported && currentVolume > 0 && currentVolume < 0.5
      ? Volume1
      : Volume2;
  const volumeAriaLabel = !volumeSupported
    ? isEffectivelyMuted
      ? "Unmute preview"
      : "Mute preview"
    : isEffectivelyMuted
      ? "Unmute preview"
      : "Mute or adjust volume";

  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="floating-puck-volume-btn"
      tabIndex={trayTabIndex}
      aria-label={volumeAriaLabel}
      aria-pressed={isEffectivelyMuted}
      aria-expanded={volumeSupported ? showVolumePopover : undefined}
      title={volumeAriaLabel}
      onPointerDown={(e) => {
        lastPointerTypeRef.current = e.pointerType || "mouse";
      }}
      onPointerEnter={(e) => {
        if (!volumeSupported || !expanded || isDragging || e.pointerType !== "mouse") {
          return;
        }
        onClearHoverClose();
        onUpdatePopoverAnchor();
        onSetVolumePopoverOpen(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "mouse") return;
        onScheduleHoverClose();
      }}
      onClick={(e) => {
        if (!volumeSupported) {
          preview.toggleMute?.();
          return;
        }
        const isKeyboardClick = e.detail === 0;
        const isTouchOrPen =
          !isKeyboardClick &&
          (lastPointerTypeRef.current === "touch" || lastPointerTypeRef.current === "pen");
        if (isTouchOrPen) {
          if (volumePopoverOpen) {
            onClearHoverClose();
            onSetVolumePopoverOpen(false);
          } else {
            onUpdatePopoverAnchor();
            onSetVolumePopoverOpen(true);
          }
          return;
        }
        preview.toggleMute?.();
      }}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-full border transition active:scale-[0.93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)] ${
        isEffectivelyMuted
          ? "border-[rgba(246,241,232,0.12)] text-[rgba(246,241,232,0.45)] hover:border-[var(--puck-accent)] hover:text-[#f6f1e8]"
          : "border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.82)] hover:border-[var(--puck-accent)] hover:text-[#f6f1e8]"
      }`}
    >
      <VolumeIcon className="h-3.5 w-3.5" />
    </button>
  );
}

function PuckVolumePopoverBody({
  preview,
  volumeSupported,
  showVolumePopover,
}: {
  preview: TrackPreviewState;
  volumeSupported: boolean;
  showVolumePopover: boolean;
}) {
  const { volume, muted } = usePreviewVolume(preview);
  const currentVolume = clamp(volume, 0, 1);
  const isEffectivelyMuted = Boolean(muted || (volumeSupported && currentVolume === 0));
  const displayVolume = isEffectivelyMuted ? 0 : currentVolume;
  const volumePct = Math.round(displayVolume * 100);
  const VolumeIcon = isEffectivelyMuted
    ? VolumeX
    : volumeSupported && currentVolume > 0 && currentVolume < 0.5
      ? Volume1
      : Volume2;
  const muteToggleLabel = isEffectivelyMuted ? "Unmute preview" : "Mute preview";

  return (
    <div className="flex flex-col items-center gap-2 px-2.5 py-2.5">
      <span
        data-testid="floating-puck-volume-pct"
        className="font-mono text-[9.5px] leading-none text-[rgba(246,241,232,0.78)] tabular-nums"
      >
        {volumePct}%
      </span>
      <div className="relative flex h-[88px] w-6 touch-none items-center justify-center">
        <div className="pointer-events-none relative h-full w-[4px] overflow-hidden rounded-full bg-[rgba(246,241,232,0.14)]">
          <div
            className="absolute bottom-0 left-0 right-0 rounded-full"
            style={{
              height: `${volumePct}%`,
              backgroundColor: "var(--puck-accent)",
            }}
          />
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 h-3 w-3 -translate-x-1/2 translate-y-1/2 rounded-full bg-[#f6f1e8] shadow-[0_2px_6px_rgba(0,0,0,0.65)] ring-2 ring-[var(--puck-accent)]"
          style={{ bottom: `${volumePct}%` }}
        />
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          tabIndex={showVolumePopover ? 0 : -1}
          value={volumePct}
          aria-label="Preview volume"
          aria-valuetext={isEffectivelyMuted ? "Muted" : `${volumePct}%`}
          data-testid="floating-puck-volume-slider"
          onChange={(e) => {
            const next = clamp(Number(e.target.value) / 100, 0, 1);
            preview.setVolume?.(next);
          }}
          className="absolute h-6 w-[88px] -rotate-90 cursor-pointer opacity-0 touch-none"
        />
      </div>
      <button
        type="button"
        tabIndex={showVolumePopover ? 0 : -1}
        data-testid="floating-puck-popover-mute-btn"
        aria-label={muteToggleLabel}
        aria-pressed={isEffectivelyMuted}
        title={muteToggleLabel}
        onClick={() => preview.toggleMute?.()}
        className={`inline-flex h-6 w-6 items-center justify-center rounded-full border transition active:scale-[0.93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)] ${
          isEffectivelyMuted
            ? "border-[rgba(246,241,232,0.12)] text-[rgba(246,241,232,0.45)] hover:border-[var(--puck-accent)] hover:text-[#f6f1e8]"
            : "border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.82)] hover:border-[var(--puck-accent)] hover:text-[#f6f1e8]"
        }`}
      >
        <VolumeIcon className="h-3 w-3" />
      </button>
    </div>
  );
}

export interface FloatingVinylPuckProps {
  open: boolean;
  meta: NowPlayingMeta | null;
  preview: TrackPreviewState;
  hasNext?: boolean;
  onNext?: () => void;
  canJump?: boolean;
  jumpLabel?: string;
  onJump?: () => void;
  onDismiss?: () => void;
  isViewingPlayingAlbum?: boolean;
  corner?: PuckCorner;
  onCornerChange?: (corner: PuckCorner) => void;
  docked?: boolean;
  onDockedChange?: (docked: boolean) => void;
}

export function FloatingVinylPuck({
  open,
  meta,
  preview,
  hasNext = false,
  onNext,
  canJump = false,
  jumpLabel,
  onJump,
  isViewingPlayingAlbum = false,
  corner,
  onCornerChange,
  docked,
  onDockedChange,
}: FloatingVinylPuckProps) {
  const { mounted, exiting } = useAnimatedMount(open, 250);
  const [expanded, setExpanded] = useState(false);
  const [internalCorner, setInternalCorner] = useState<PuckCorner>(
    () => corner ?? readSavedPuckCorner(),
  );
  const [internalDocked, setInternalDocked] = useState<boolean>(
    () => docked ?? readSavedPuckDocked(),
  );
  const [isDragging, setIsDragging] = useState(false);
  const [previewCorner, setPreviewCorner] = useState<PuckCorner | null>(null);
  const [volumePopoverOpen, setVolumePopoverOpen] = useState(false);
  const [popoverAnchorLeft, setPopoverAnchorLeft] = useState<number | null>(null);

  useEffect(() => {
    if (corner !== undefined) {
      setInternalCorner(corner);
    }
  }, [corner]);

  useEffect(() => {
    if (docked !== undefined) {
      setInternalDocked(docked);
    }
  }, [docked]);

  const effectiveCorner: PuckCorner = corner ?? internalCorner;
  const effectiveDocked: boolean = docked ?? internalDocked;
  const lastDockedRef = useRef<boolean>(effectiveDocked);
  if (open) {
    lastDockedRef.current = effectiveDocked;
  }
  const visualDocked = open ? effectiveDocked : lastDockedRef.current;
  const wasOpenForDockResetRef = useRef(open);
  useEffect(() => {
    const prevOpen = wasOpenForDockResetRef.current;
    wasOpenForDockResetRef.current = open;
    if (docked === undefined && prevOpen && !open) {
      setInternalDocked(false);
      writeSavedPuckDocked(false);
    }
  }, [open, docked]);
  const hasVolumeControl = Boolean(preview.toggleMute || preview.setVolume);
  const volumeSupported = preview.volumeSupported ?? true;

  useEffect(() => {
    if (!mounted) {
      setExpanded(false);
      setIsDragging(false);
      setPreviewCorner(null);
      setVolumePopoverOpen(false);
    }
  }, [mounted]);

  const lastMetaRef = useRef<NowPlayingMeta | null>(null);
  if (open && meta) {
    lastMetaRef.current = meta;
  }
  const liveShowTuck = open && !effectiveDocked && !expanded && !isDragging;
  const lastShowTuckRef = useRef(false);
  if (open) {
    lastShowTuckRef.current = liveShowTuck;
  }
  const showTuck = open ? liveShowTuck : lastShowTuckRef.current;

  const activeMeta = open && meta ? meta : lastMetaRef.current;
  const isRendered = Boolean(mounted && activeMeta);

  const [displayedMeta, setDisplayedMeta] = useState<NowPlayingMeta | null>(() => activeMeta);
  const displayedMetaRef = useRef<NowPlayingMeta | null>(displayedMeta);
  displayedMetaRef.current = displayedMeta;
  const [discTransitionKind, setDiscTransitionKind] = useState<"none" | "flip" | "swap">("none");
  const [coverFailed, setCoverFailed] = useState(false);

  const displayedCoverSrc = (displayedMeta ?? activeMeta)?.coverSrc ?? null;
  useEffect(() => {
    setCoverFailed(false);
  }, [displayedCoverSrc]);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const puckRef = useRef<HTMLDivElement | null>(null);
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const volumeBtnRef = useRef<HTMLButtonElement | null>(null);
  const volumePopoverRef = useRef<HTMLDivElement | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");
  const snapAnimRef = useRef<Animation | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const isDraggingRef = useRef(isDragging);
  isDraggingRef.current = isDragging;
  const dockedRef = useRef(effectiveDocked);
  dockedRef.current = effectiveDocked;
  const exitingRef = useRef(exiting);
  exitingRef.current = exiting;
  const onCornerChangeRef = useRef(onCornerChange);
  onCornerChangeRef.current = onCornerChange;
  const isShownLiquidRef = useRef(false);
  const shownSeedRef = useRef("");

  const discMotionRef = useRef<HTMLSpanElement | null>(null);
  const discAnimRef = useRef<Animation | null>(null);
  const discRunRef = useRef<PuckDiscRun | null>(null);
  const discTimerRef = useRef<number | null>(null);
  const transitionTokenRef = useRef(0);
  const prevOpenRef = useRef(open);
  const prevMetaKeyRef = useRef<{ releaseId: number; discIdx: number; face: DiscFace } | null>(null);
  const isViewingPlayingAlbumRef = useRef(isViewingPlayingAlbum);
  isViewingPlayingAlbumRef.current = isViewingPlayingAlbum;
  const hoverLiquidRef = useRef<{ x: number; y: number; t: number } | null>(null);

  const cancelSnapAnim = useCallback(() => {
    const anim = snapAnimRef.current;
    if (anim) {
      snapAnimRef.current = null;
      cancelTrackedAnimations(wrapperRef.current, { trackedOnly: [anim] });
    }
  }, []);

  const sampleDiscPose = useCallback(():
    | { kind: "flip"; deg: number }
    | { kind: "swap"; xPct: number; scale: number; opacity: number }
    | null => {
    const run = discRunRef.current;
    if (!run) return null;
    if (run.kind === "flip") {
      const pose = sampleTrackedFlipPose(discMotionRef.current, discAnimRef.current, run);
      return pose ? { kind: "flip", deg: pose.deg } : null;
    }
    const progress = sampleAnimationProgress(
      discAnimRef.current,
      run.startPerfMs,
      run.durationMs,
      run.phase === 1 ? "ease-in" : "ease-out",
    );
    return {
      kind: "swap",
      xPct: run.fromXPct + (run.toXPct - run.fromXPct) * progress,
      scale: run.fromScale + (run.toScale - run.fromScale) * progress,
      opacity: run.fromOpacity + (run.toOpacity - run.fromOpacity) * progress,
    };
  }, []);

  const detachDiscTransitionForHandoff = useCallback((): Animation | null => {
    transitionTokenRef.current += 1;
    if (discTimerRef.current !== null) {
      window.clearTimeout(discTimerRef.current);
      discTimerRef.current = null;
    }
    const anim = discAnimRef.current;
    if (anim) {
      anim.onfinish = null;
      discAnimRef.current = null;
    }
    discRunRef.current = null;
    return anim;
  }, []);

  const cancelDiscTransition = useCallback(() => {
    const prevAnim = detachDiscTransitionForHandoff();
    const motionEl = discMotionRef.current;
    if (prevAnim) {
      cancelTrackedAnimations(motionEl, { trackedOnly: [prevAnim] });
    }
    if (motionEl) {
      motionEl.style.transform = "";
      motionEl.style.opacity = "";
    }
    setDiscTransitionKind("none");
  }, [detachDiscTransitionForHandoff]);

  const clearHoverCloseTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const scheduleHoverClose = useCallback(() => {
    clearHoverCloseTimer();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null;
      setVolumePopoverOpen(false);
    }, 160);
  }, [clearHoverCloseTimer]);

  const updatePopoverAnchor = useCallback(() => {
    const btn = volumeBtnRef.current;
    const puck = puckRef.current;
    if (!btn || !puck) {
      setPopoverAnchorLeft(null);
      return;
    }
    const btnRect = btn.getBoundingClientRect();
    const puckRect = puck.getBoundingClientRect();
    if (btnRect.width > 0 && puckRect.width > 0) {
      const center = btnRect.left + btnRect.width / 2 - puckRect.left;
      setPopoverAnchorLeft(clamp(center, 24, Math.max(24, puckRect.width - 24)));
    } else {
      setPopoverAnchorLeft(null);
    }
  }, []);

  const nudgeVolumeRef = useRef<(deltaY: number) => void>(() => {});
  nudgeVolumeRef.current = (deltaY: number) => {
    if (!volumeSupported || !preview.setVolume) return;
    const rawVol = preview.getVolumeSnapshot
      ? preview.getVolumeSnapshot().volume
      : preview.volume;
    const liveVolume =
      typeof rawVol === "number" && Number.isFinite(rawVol) ? clamp(rawVol, 0, 1) : 1;
    const next = Math.round(clamp(liveVolume + (deltaY < 0 ? 0.05 : -0.05), 0, 1) * 100) / 100;
    preview.setVolume(next);
  };

  const setDockedState = useCallback(
    (next: boolean) => {
      if (docked === undefined) {
        setInternalDocked(next);
        writeSavedPuckDocked(next);
      }
      onDockedChange?.(next);
    },
    [docked, onDockedChange],
  );

  const handleTuck = useCallback(() => {
    clearHoverCloseTimer();
    setVolumePopoverOpen(false);
    setExpanded(false);
    cancelSnapAnim();
    setDockedState(true);
  }, [clearHoverCloseTimer, cancelSnapAnim, setDockedState]);

  useEffect(() => {
    if (effectiveDocked) {
      clearHoverCloseTimer();
      setVolumePopoverOpen(false);
      setExpanded(false);
      cancelSnapAnim();
    }
  }, [effectiveDocked, clearHoverCloseTimer, cancelSnapAnim]);

  useEffect(() => {
    if (!expanded || effectiveDocked || isDragging || exiting || !open || !volumeSupported) {
      clearHoverCloseTimer();
      setVolumePopoverOpen(false);
    }
  }, [expanded, effectiveDocked, isDragging, exiting, open, volumeSupported, clearHoverCloseTimer]);

  useEffect(() => {
    if (!volumePopoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (volumePopoverRef.current?.contains(target) || volumeBtnRef.current?.contains(target))
      ) {
        return;
      }
      clearHoverCloseTimer();
      setVolumePopoverOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        clearHoverCloseTimer();
        setVolumePopoverOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [volumePopoverOpen, clearHoverCloseTimer]);

  useEffect(() => {
    if (!volumePopoverOpen) return;
    updatePopoverAnchor();
    const onResize = () => updatePopoverAnchor();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [volumePopoverOpen, effectiveCorner, updatePopoverAnchor]);

  useEffect(() => {
    if (!open || !hasVolumeControl || !preview.toggleMute) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.key !== "m" && e.key !== "M") || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable
        ) {
          return;
        }
      }
      e.preventDefault();
      preview.toggleMute?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, hasVolumeControl, preview.toggleMute]);

  useEffect(() => {
    if (!isRendered || !hasVolumeControl || !volumeSupported) return;
    const btn = volumeBtnRef.current;
    if (!btn) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      nudgeVolumeRef.current(e.deltaY);
    };
    btn.addEventListener("wheel", onWheel, { passive: false });
    return () => btn.removeEventListener("wheel", onWheel);
  }, [isRendered, hasVolumeControl, volumeSupported]);

  useEffect(() => {
    if (!isRendered || !expanded || !volumeSupported || !volumePopoverOpen || isDragging) return;
    const popover = volumePopoverRef.current;
    if (!popover) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      nudgeVolumeRef.current(e.deltaY);
    };
    popover.addEventListener("wheel", onWheel, { passive: false });
    return () => popover.removeEventListener("wheel", onWheel);
  }, [isRendered, expanded, volumeSupported, volumePopoverOpen, isDragging]);

  useEffect(
    () => () => {
      clearHoverCloseTimer();
      transitionTokenRef.current += 1;
      if (discTimerRef.current !== null) {
        window.clearTimeout(discTimerRef.current);
        discTimerRef.current = null;
      }
      const anim = discAnimRef.current;
      if (anim) {
        discAnimRef.current = null;
        anim.onfinish = null;
        anim.cancel();
      }
      const motionEl = discMotionRef.current;
      if (motionEl) {
        motionEl.style.transform = "";
        motionEl.style.opacity = "";
      }
      dragCleanupRef.current?.();
      cancelSnapAnim();
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    },
    [cancelSnapAnim, clearHoverCloseTimer],
  );

  const handleTogglePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (exitingRef.current || dockedRef.current) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;

      const btn = toggleBtnRef.current;
      if (!btn) return;

      dragCleanupRef.current?.();

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = btn.getBoundingClientRect();
      const initialSnapOffset = snapAnimRef.current
        ? sampleLiveTranslate2D(wrapperRef.current)
        : { x: 0, y: 0, scale: 1, rotDeg: 0 };
      const layoutLeft = rect.left - initialSnapOffset.x;
      const layoutTop = rect.top - initialSnapOffset.y;
      const btnW = rect.width || 54;
      const btnH = rect.height || 54;
      const minDx = DRAG_VIEWPORT_MARGIN_PX - layoutLeft;
      const maxDx = Math.max(minDx, window.innerWidth - DRAG_VIEWPORT_MARGIN_PX - btnW - layoutLeft);
      const minDy = DRAG_VIEWPORT_MARGIN_PX - layoutTop;
      const maxDy = Math.max(minDy, window.innerHeight - DRAG_VIEWPORT_MARGIN_PX - btnH - layoutTop);

      let active = false;
      let baseOffsetX = 0;
      let baseOffsetY = 0;
      let lastX = startX;
      let lastY = startY;
      let lastTime = typeof performance !== "undefined" ? performance.now() : Date.now();
      let vx = 0;
      let vy = 0;
      let lastPreviewCorner: PuckCorner | null = null;

      const matchesPointer = (ev: PointerEvent) =>
        pointerId === undefined || ev.pointerId === undefined || ev.pointerId === pointerId;

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        if (dragCleanupRef.current === cleanup) {
          dragCleanupRef.current = null;
        }
      };

      const onMove = (ev: PointerEvent) => {
        if (!matchesPointer(ev)) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!active) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          active = true;
          suppressNextClickRef.current = true;
          if (suppressClickTimerRef.current !== null) {
            window.clearTimeout(suppressClickTimerRef.current);
            suppressClickTimerRef.current = null;
          }
          if (expandedRef.current) {
            setExpanded(false);
          }
          if (snapAnimRef.current) {
            const liveSnap = sampleLiveTranslate2D(wrapperRef.current, initialSnapOffset);
            baseOffsetX = liveSnap.x;
            baseOffsetY = liveSnap.y;
            const initialClampedDx = clamp(baseOffsetX + dx, minDx, maxDx);
            const initialClampedDy = clamp(baseOffsetY + dy, minDy, maxDy);
            const activeSnap = snapAnimRef.current;
            snapAnimRef.current = null;
            commitAndCancelAnimations(wrapperRef.current, {
              trackedOnly: [activeSnap],
              commitTransform: `translate3d(${initialClampedDx}px, ${initialClampedDy}px, 0) scale(1.06)`,
            });
          }
          isDraggingRef.current = true;
          setIsDragging(true);
        }

        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        const dt = Math.max(1, now - lastTime);
        const instVx = (ev.clientX - lastX) / dt;
        const instVy = (ev.clientY - lastY) / dt;
        vx = vx * 0.65 + instVx * 0.35;
        vy = vy * 0.65 + instVy * 0.35;
        lastX = ev.clientX;
        lastY = ev.clientY;
        lastTime = now;

        const clampedDx = clamp(baseOffsetX + dx, minDx, maxDx);
        const clampedDy = clamp(baseOffsetY + dy, minDy, maxDy);
        const wrapper = wrapperRef.current;
        if (wrapper) {
          wrapper.style.transform = `translate3d(${clampedDx}px, ${clampedDy}px, 0) scale(1.06)`;
        }

        const nextPreview = pickPuckCorner(
          layoutLeft + clampedDx + btnW / 2,
          layoutTop + clampedDy + btnH / 2,
          vx,
          vy,
          true,
        );
        if (nextPreview !== lastPreviewCorner) {
          lastPreviewCorner = nextPreview;
          setPreviewCorner(nextPreview);
        }

        if (isShownLiquidRef.current) {
          pushLiquidMotion(shownSeedRef.current, {
            discAccelX: clamp(vx * 5.2, -12, 12),
            discAccelY: clamp(vy * 5.2, -12, 12),
            tiltDeg: clamp(vx * 3.5, -18, 18),
          });
        }
      };

      const onEnd = (ev: PointerEvent) => {
        if (!matchesPointer(ev)) return;
        cleanup();
        if (!active) return;

        if (suppressClickTimerRef.current !== null) {
          window.clearTimeout(suppressClickTimerRef.current);
        }
        suppressClickTimerRef.current = window.setTimeout(() => {
          suppressNextClickRef.current = false;
          suppressClickTimerRef.current = null;
        }, SUPPRESS_CLICK_TIMEOUT_MS);

        const fromRect = toggleBtnRef.current?.getBoundingClientRect() ?? null;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const clampedDx = clamp(baseOffsetX + dx, minDx, maxDx);
        const clampedDy = clamp(baseOffsetY + dy, minDy, maxDy);
        const nextCorner = pickPuckCorner(
          layoutLeft + clampedDx + btnW / 2,
          layoutTop + clampedDy + btnH / 2,
          vx,
          vy,
          ev.type === "pointerup",
        );

        const wrapper = wrapperRef.current;
        if (wrapper) {
          wrapper.style.transform = "";
        }

        writeSavedPuckCorner(nextCorner);
        isDraggingRef.current = false;
        flushSync(() => {
          setInternalCorner(nextCorner);
          setIsDragging(false);
          setPreviewCorner(null);
          onCornerChangeRef.current?.(nextCorner);
        });

        if (isShownLiquidRef.current) {
          pushLiquidMotion(shownSeedRef.current, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
        }

        const toRect = toggleBtnRef.current?.getBoundingClientRect() ?? null;
        const updatedWrapper = wrapperRef.current;
        if (
          !prefersReducedMotion() &&
          updatedWrapper &&
          typeof updatedWrapper.animate === "function" &&
          fromRect &&
          toRect
        ) {
          const deltaX = fromRect.left - toRect.left;
          const deltaY = fromRect.top - toRect.top;
          if (Math.abs(deltaX) > 0.5 || Math.abs(deltaY) > 0.5) {
            const anim = updatedWrapper.animate(
              [
                { transform: `translate3d(${deltaX}px, ${deltaY}px, 0) scale(1.06)` },
                { transform: "translate3d(0, 0, 0) scale(1)" },
              ],
              {
                duration: SNAP_ANIM_DURATION_MS,
                easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              },
            );
            snapAnimRef.current = anim;
            anim.onfinish = () => {
              if (snapAnimRef.current === anim) {
                snapAnimRef.current = null;
              }
            };
          }
        }
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    },
    [cancelSnapAnim],
  );

  useLayoutEffect(() => {
    if (!open || !meta) {
      cancelDiscTransition();
      displayedMetaRef.current = activeMeta;
      setDisplayedMeta(activeMeta);
      prevOpenRef.current = open;
      prevMetaKeyRef.current = meta
        ? { releaseId: meta.releaseId, discIdx: meta.discIdx, face: meta.face }
        : null;
      return;
    }

    if (!prevOpenRef.current) {
      cancelDiscTransition();
      displayedMetaRef.current = meta;
      setDisplayedMeta(meta);
      prevOpenRef.current = true;
      prevMetaKeyRef.current = {
        releaseId: meta.releaseId,
        discIdx: meta.discIdx,
        face: meta.face,
      };
      return;
    }

    const prev = prevMetaKeyRef.current;
    prevMetaKeyRef.current = {
      releaseId: meta.releaseId,
      discIdx: meta.discIdx,
      face: meta.face,
    };

    const kind: "none" | "flip" | "swap" =
      prev &&
      prev.releaseId === meta.releaseId &&
      prev.discIdx === meta.discIdx &&
      prev.face !== meta.face
        ? "flip"
        : prev && (prev.releaseId !== meta.releaseId || prev.discIdx !== meta.discIdx)
          ? "swap"
          : "none";

    if (kind === "none" || (prev && prev.releaseId === meta.releaseId && meta.hasDisc === false)) {
      if (discAnimRef.current === null) {
        displayedMetaRef.current = meta;
        setDisplayedMeta(meta);
      }
      return;
    }

    const motionEl = discMotionRef.current;
    if (prefersReducedMotion() || !motionEl || typeof motionEl.animate !== "function") {
      cancelDiscTransition();
      displayedMetaRef.current = meta;
      setDisplayedMeta(meta);
      return;
    }

    const livePose = sampleDiscPose();
    const prevAnim = detachDiscTransitionForHandoff();
    const token = transitionTokenRef.current;
    const targetMeta = meta;
    const shown = displayedMetaRef.current ?? activeMeta;
    const alreadyShowingTarget = Boolean(
      shown &&
        shown.releaseId === targetMeta.releaseId &&
        shown.discIdx === targetMeta.discIdx &&
        shown.face === targetMeta.face,
    );

    // Mid-Phase-1 reversal back to the already-displayed disc/face: unwind smoothly from live pose
    if (alreadyShowingTarget) {
      displayedMetaRef.current = targetMeta;
      setDisplayedMeta(targetMeta);

      if (livePose?.kind === "flip" && Math.abs(livePose.deg) >= 0.5) {
        setDiscTransitionKind("flip");
        const unwindDur = Math.max(
          100,
          Math.round(FLIP_PHASE_MS * Math.min(1, Math.abs(livePose.deg) / 90)),
        );
        const unwind = handoffFromLivePose(
          motionEl,
          [
            { transform: `rotateY(${livePose.deg.toFixed(2)}deg)` },
            { transform: "rotateY(0deg)" },
          ],
          {
            duration: unwindDur,
            easing: "cubic-bezier(0, 0, 0.58, 1)",
            fill: "forwards",
          },
          { prevAnim, trackedOnly: true },
        );
        if (!unwind) {
          setDiscTransitionKind("none");
          return;
        }
        discAnimRef.current = unwind;
        discRunRef.current = {
          kind: "flip",
          phase: 2,
          fromDeg: livePose.deg,
          toDeg: 0,
          fromScale: 1,
          toScale: 1,
          startPerfMs: typeof performance !== "undefined" ? performance.now() : Date.now(),
          durationMs: unwindDur,
        };
        let done = false;
        const finishUnwind = () => {
          if (done || transitionTokenRef.current !== token) return;
          done = true;
          if (discTimerRef.current !== null) {
            window.clearTimeout(discTimerRef.current);
            discTimerRef.current = null;
          }
          motionEl.style.transform = "";
          motionEl.style.opacity = "";
          cancelTrackedAnimations(motionEl, { trackedOnly: [unwind] });
          if (discAnimRef.current === unwind) {
            discAnimRef.current = null;
            discRunRef.current = null;
          }
          setDiscTransitionKind("none");
        };
        unwind.onfinish = finishUnwind;
        discTimerRef.current = window.setTimeout(
          finishUnwind,
          unwindDur + ANIM_SAFETY_BUFFER_MS,
        );
        return;
      }

      if (
        livePose?.kind === "swap" &&
        (Math.abs(livePose.xPct) >= 0.5 || Math.abs(1 - livePose.opacity) >= 0.02)
      ) {
        setDiscTransitionKind("swap");
        const unwindDur = Math.max(
          90,
          Math.round(SWAP_IN_MS * Math.min(1, Math.abs(livePose.xPct) / 110)),
        );
        const unwind = handoffFromLivePose(
          motionEl,
          [
            {
              transform: `translate3d(${livePose.xPct.toFixed(2)}%, 0, 0) scale(${livePose.scale.toFixed(4)})`,
              opacity: Number(livePose.opacity.toFixed(4)),
            },
            { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
          ],
          {
            duration: unwindDur,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "forwards",
          },
          { prevAnim, trackedOnly: true },
        );
        if (!unwind) {
          setDiscTransitionKind("none");
          return;
        }
        discAnimRef.current = unwind;
        discRunRef.current = {
          kind: "swap",
          phase: 2,
          fromXPct: livePose.xPct,
          toXPct: 0,
          fromScale: livePose.scale,
          toScale: 1,
          fromOpacity: livePose.opacity,
          toOpacity: 1,
          startPerfMs: typeof performance !== "undefined" ? performance.now() : Date.now(),
          durationMs: unwindDur,
        };
        let done = false;
        const finishUnwind = () => {
          if (done || transitionTokenRef.current !== token) return;
          done = true;
          if (discTimerRef.current !== null) {
            window.clearTimeout(discTimerRef.current);
            discTimerRef.current = null;
          }
          motionEl.style.transform = "";
          motionEl.style.opacity = "";
          cancelTrackedAnimations(motionEl, { trackedOnly: [unwind] });
          if (discAnimRef.current === unwind) {
            discAnimRef.current = null;
            discRunRef.current = null;
          }
          setDiscTransitionKind("none");
        };
        unwind.onfinish = finishUnwind;
        discTimerRef.current = window.setTimeout(
          finishUnwind,
          unwindDur + ANIM_SAFETY_BUFFER_MS,
        );
        return;
      }

      if (prevAnim) {
        cancelTrackedAnimations(motionEl, { trackedOnly: [prevAnim] });
      }
      motionEl.style.transform = "";
      motionEl.style.opacity = "";
      setDiscTransitionKind("none");
      return;
    }

    setDiscTransitionKind(kind);

    let p1Keyframes: Keyframe[];
    let p1Options: KeyframeAnimationOptions;
    let p1Duration: number;
    let p2Keyframes: Keyframe[];
    let p2Options: KeyframeAnimationOptions;
    let p2Duration: number;
    let p1Run: PuckDiscRun;
    let p2RunTemplate: PuckDiscRunTemplate;

    let dir: 1 | -1 = 1;
    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (kind === "flip") {
      dir = targetMeta.face === "back" ? 1 : -1;
      const targetEdge = dir * 90;
      const resumingFlip = livePose?.kind === "flip" && Math.abs(livePose.deg) >= 0.5;
      const startDeg = resumingFlip ? livePose.deg : 0;
      p1Duration = resumingFlip
        ? Math.max(90, Math.round(FLIP_PHASE_MS * Math.min(1, Math.abs(targetEdge - startDeg) / 90)))
        : FLIP_PHASE_MS;
      p2Duration = FLIP_PHASE_MS;
      const p1StartTf = resumingFlip
        ? `rotateY(${startDeg.toFixed(2)}deg)`
        : livePose?.kind === "swap"
          ? sampleLiveTransform(motionEl, "rotateY(0deg)")
          : "rotateY(0deg)";
      p1Keyframes = [
        { transform: p1StartTf },
        { transform: `rotateY(${targetEdge}deg)` },
      ];
      p1Options = {
        duration: p1Duration,
        easing: "cubic-bezier(0.42, 0, 1, 1)",
        fill: "forwards",
      };
      p2Keyframes = [
        { transform: `rotateY(${-targetEdge}deg)` },
        { transform: "rotateY(0deg)" },
      ];
      p2Options = {
        duration: p2Duration,
        easing: "cubic-bezier(0, 0, 0.58, 1)",
        fill: "forwards",
      };
      p1Run = {
        kind: "flip",
        phase: 1,
        fromDeg: startDeg,
        toDeg: targetEdge,
        fromScale: 1,
        toScale: 1,
        startPerfMs: nowPerf,
        durationMs: p1Duration,
      };
      p2RunTemplate = {
        kind: "flip",
        phase: 2,
        fromDeg: -targetEdge,
        toDeg: 0,
        fromScale: 1,
        toScale: 1,
        durationMs: p2Duration,
      };
    } else {
      dir =
        prev &&
        prev.releaseId === targetMeta.releaseId &&
        targetMeta.discIdx < prev.discIdx
          ? -1
          : 1;
      const targetXPct = -dir * 110;
      const resumingSwap =
        livePose?.kind === "swap" &&
        (Math.abs(livePose.xPct) >= 0.5 || Math.abs(1 - livePose.opacity) >= 0.02);
      const startXPct = resumingSwap ? livePose.xPct : 0;
      const startScale = resumingSwap ? livePose.scale : 1;
      const startOpacity = resumingSwap ? livePose.opacity : 1;
      p1Duration = resumingSwap
        ? Math.max(90, Math.round(SWAP_OUT_MS * Math.min(1, Math.abs(targetXPct - startXPct) / 110)))
        : SWAP_OUT_MS;
      p2Duration = SWAP_IN_MS;
      p1Keyframes = [
        resumingSwap
          ? {
              transform: `translate3d(${startXPct.toFixed(2)}%, 0, 0) scale(${startScale.toFixed(4)})`,
              opacity: Number(startOpacity.toFixed(4)),
            }
          : livePose?.kind === "flip"
            ? {
                transform: sampleLiveTransform(motionEl, "translate3d(0, 0, 0) scale(1)"),
                opacity: sampleLiveOpacity(motionEl, 1),
              }
            : { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
        { transform: `translate3d(${targetXPct}%, 0, 0) scale(0.86)`, opacity: 0 },
      ];
      p1Options = {
        duration: p1Duration,
        easing: "cubic-bezier(0.4, 0, 1, 1)",
        fill: "forwards",
      };
      p2Keyframes = [
        { transform: `translate3d(${dir * 110}%, 0, 0) scale(0.86)`, opacity: 0 },
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
      ];
      p2Options = {
        duration: p2Duration,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      };
      p1Run = {
        kind: "swap",
        phase: 1,
        fromXPct: startXPct,
        toXPct: targetXPct,
        fromScale: startScale,
        toScale: 0.86,
        fromOpacity: startOpacity,
        toOpacity: 0,
        startPerfMs: nowPerf,
        durationMs: p1Duration,
      };
      p2RunTemplate = {
        kind: "swap",
        phase: 2,
        fromXPct: dir * 110,
        toXPct: 0,
        fromScale: 0.86,
        toScale: 1,
        fromOpacity: 0,
        toOpacity: 1,
        durationMs: p2Duration,
      };
    }

    let p1Done = false;
    const p1 = handoffFromLivePose(motionEl, p1Keyframes, p1Options, {
      prevAnim,
      trackedOnly: true,
    });
    if (!p1) return;
    discAnimRef.current = p1;
    discRunRef.current = p1Run;

    const finishPhase1 = () => {
      if (p1Done || transitionTokenRef.current !== token) return;
      p1Done = true;
      if (discTimerRef.current !== null) {
        window.clearTimeout(discTimerRef.current);
        discTimerRef.current = null;
      }

      if (
        kind === "flip" &&
        targetMeta.disc.finish === "liquid" &&
        !isViewingPlayingAlbumRef.current
      ) {
        flipLiquidSim(`${targetMeta.releaseId}-${targetMeta.discIdx}`, dir, true);
      }

      displayedMetaRef.current = targetMeta;
      flushSync(() => setDisplayedMeta(targetMeta));

      if (kind === "swap" && targetMeta.disc.finish === "liquid") {
        pushLiquidMotion(`${targetMeta.releaseId}-${targetMeta.discIdx}`, {
          discAccelX: -dir * 7.5,
          discAccelY: 0,
          kickX: -dir * 1.5,
        });
      }

      // Start Phase 2 BEFORE cancelling Phase 1 so the disc never blinks at the midpoint.
      let p2Done = false;
      const p2 = handoffFromLivePose(motionEl, p2Keyframes, p2Options, {
        prevAnim: p1,
        trackedOnly: true,
      });
      if (!p2) {
        discAnimRef.current = null;
        discRunRef.current = null;
        setDiscTransitionKind("none");
        return;
      }
      discAnimRef.current = p2;
      discRunRef.current = {
        ...p2RunTemplate,
        startPerfMs: typeof performance !== "undefined" ? performance.now() : Date.now(),
      } as PuckDiscRun;

      const finishPhase2 = () => {
        if (p2Done || transitionTokenRef.current !== token) return;
        p2Done = true;
        if (discTimerRef.current !== null) {
          window.clearTimeout(discTimerRef.current);
          discTimerRef.current = null;
        }
        motionEl.style.transform = "";
        motionEl.style.opacity = "";
        cancelTrackedAnimations(motionEl, { trackedOnly: [p2] });
        if (discAnimRef.current === p2) {
          discAnimRef.current = null;
          discRunRef.current = null;
        }
        setDiscTransitionKind("none");
      };

      p2.onfinish = finishPhase2;
      discTimerRef.current = window.setTimeout(
        finishPhase2,
        p2Duration + ANIM_SAFETY_BUFFER_MS,
      );
    };

    p1.onfinish = finishPhase1;
    discTimerRef.current = window.setTimeout(
      finishPhase1,
      p1Duration + ANIM_SAFETY_BUFFER_MS,
    );
  }, [open, meta, activeMeta, cancelDiscTransition, detachDiscTransitionForHandoff, sampleDiscPose]);

  if (!isRendered || !activeMeta) {
    return null;
  }

  const shownMeta = displayedMeta ?? activeMeta;
  const shownHasDisc = shownMeta.hasDisc !== false;
  const isShownLiquid = shownHasDisc && shownMeta.disc.finish === "liquid";
  const shownSeed = `${shownMeta.releaseId}-${shownMeta.discIdx}`;
  isShownLiquidRef.current = isShownLiquid;
  shownSeedRef.current = shownSeed;
  const isLeft = effectiveCorner.endsWith("-left");
  const isBottom = effectiveCorner.startsWith("bottom-");
  const accentColor = activeMeta.accentColor || "#d6a054";
  const ExpandIcon = isLeft ? ChevronRight : ChevronLeft;
  const RetractIcon = isLeft ? ChevronLeft : ChevronRight;
  const TuckIcon = isLeft ? ChevronLeft : ChevronRight;
  const RestoreIcon = isLeft ? ChevronRight : ChevronLeft;
  const pos = (activeMeta.position || "").trim();
  const trackTitle = activeMeta.title || preview.playingTitle || activeMeta.disc.label;
  const trackLine = pos ? `${pos} · ${trackTitle}` : trackTitle;
  const unitLabel = activeMeta.unit || "LP";
  const discTag = activeMeta.disc.medium
    ? activeMeta.sideLabel || activeMeta.disc.medium
    : `${unitLabel} ${activeMeta.discIdx + 1}`;
  const metaLabel =
    activeMeta.discCount > 1
      ? activeMeta.sideLabel && activeMeta.sideLabel !== discTag
        ? `${discTag} · ${activeMeta.sideLabel}`
        : discTag
      : activeMeta.sideLabel || activeMeta.releaseTitle;
  const animClass = exiting ? "floating-puck-slide-out" : "floating-puck-pop-in";
  const resolvedJumpLabel = jumpLabel || "Open playing album";
  const trayTabIndex = expanded && !visualDocked ? 0 : -1;
  const showVolumePopover =
    expanded && !visualDocked && volumeSupported && volumePopoverOpen && !isDragging;

  return (
    <>
      {isDragging && previewCorner && (
        <div
          data-testid="floating-puck-drop-target"
          data-corner={previewCorner}
          aria-hidden="true"
          style={{ ["--puck-accent" as string]: accentColor }}
          className={`pointer-events-none fixed z-[31] h-[50px] w-[50px] rounded-full border border-dashed border-[var(--puck-accent)] bg-[#191512]/40 opacity-70 sm:h-[54px] sm:w-[54px] ${CORNER_POSITION_CLASSES[previewCorner]}`}
        />
      )}
      <div className="pointer-events-none fixed inset-0 z-[32] overflow-hidden">
      <div
        ref={wrapperRef}
        className={`pointer-events-none absolute ${CORNER_POSITION_CLASSES[effectiveCorner]}`}
      >
        <div
          data-docked={visualDocked ? "true" : "false"}
          data-side={isLeft ? "left" : "right"}
          className="floating-puck-dock-shell"
        >
        <div
          ref={puckRef}
          data-testid="floating-vinyl-puck"
          data-corner={effectiveCorner}
          data-docked={visualDocked ? "true" : "false"}
          data-dragging={isDragging ? "true" : "false"}
          data-state={exiting ? "exiting" : "open"}
          data-expanded={expanded ? "true" : "false"}
          data-puck-state={preview.isPlaying ? "playing" : "paused"}
          data-puck-loading={preview.isLoading ? "true" : "false"}
          data-playing-release={activeMeta.releaseId}
          data-playing-disc={activeMeta.discIdx}
          data-playing-face={activeMeta.face}
          style={{
            ["--puck-accent" as string]: accentColor,
            ["--puck-exit-x" as string]: isLeft ? "-76px" : "76px",
          }}
          className={`pointer-events-auto relative inline-flex items-center ${isLeft ? "flex-row-reverse " : ""}rounded-full bg-[#191512] shadow-[0_14px_34px_rgba(0,0,0,0.74)] ring-1 ring-[rgba(246,241,232,0.18)] ${animClass}`.trim()}
        >
          <div
            data-expanded={expanded ? "true" : "false"}
            aria-hidden={!expanded}
            className={`puck-expand-tray ${expanded ? "" : "pointer-events-none"}`.trim()}
          >
            <div className="puck-expand-tray-inner">
              <div
                className={`flex h-[50px] max-w-[calc(100vw-82px)] items-center gap-1 sm:h-[54px] sm:max-w-[392px] sm:gap-2 ${isLeft ? "flex-row-reverse pl-1.5 pr-3.5 sm:pr-5" : "pl-3.5 pr-1.5 sm:pl-5"}`}
              >
              <div className="min-w-0 flex-1 overflow-hidden sm:w-[186px] sm:max-w-[186px]">
                <div className="truncate font-serif text-[12.5px] font-medium leading-tight text-[#f6f1e8] sm:text-[13px]">
                  {trackLine}
                </div>
                <div className="mt-0.5 flex min-w-0 items-center justify-between gap-1 font-mono text-[9px] uppercase tracking-[0.02em] text-[rgba(246,241,232,0.58)] tabular-nums sm:gap-2 sm:text-[9.5px] sm:tracking-[0.04em]">
                  <span className="truncate" data-testid="floating-puck-meta-label">
                    {metaLabel}
                  </span>
                  <PuckTimeLabel preview={preview} />
                </div>
                <div className="mt-1 h-[2px] w-full overflow-hidden rounded-full bg-[rgba(246,241,232,0.12)]">
                  <PuckLinearProgress preview={preview} />
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-testid="floating-puck-play-btn"
                  tabIndex={trayTabIndex}
                  aria-pressed={preview.isPlaying}
                  aria-label={preview.isPlaying ? "Pause preview" : "Resume preview"}
                  title={preview.isPlaying ? "Pause preview" : "Resume preview"}
                  onClick={() => preview.toggleCurrent()}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--puck-accent)] bg-[color-mix(in_srgb,var(--puck-accent)_15%,transparent)] text-[var(--puck-accent)] transition hover:bg-[var(--puck-accent)] hover:text-[#15120f] active:scale-[0.93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]"
                >
                  {preview.isLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : preview.isPlaying ? (
                    <Pause className="h-3 w-3 fill-current" />
                  ) : (
                    <Play className="ml-0.5 h-3 w-3 fill-current" />
                  )}
                </button>

                <button
                  type="button"
                  data-testid="floating-puck-next-btn"
                  tabIndex={trayTabIndex}
                  aria-label="Next track"
                  title="Next track"
                  disabled={!hasNext || !onNext}
                  onClick={() => onNext?.()}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.82)] transition hover:border-[var(--puck-accent)] hover:text-[#f6f1e8] active:scale-[0.93] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-[rgba(246,241,232,0.16)] disabled:hover:text-[rgba(246,241,232,0.82)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]"
                >
                  <SkipForward className="h-3 w-3" />
                </button>

                {hasVolumeControl && (
                  <PuckVolumeButton
                    preview={preview}
                    buttonRef={volumeBtnRef}
                    trayTabIndex={trayTabIndex}
                    volumeSupported={volumeSupported}
                    showVolumePopover={showVolumePopover}
                    expanded={expanded}
                    isDragging={isDragging}
                    volumePopoverOpen={volumePopoverOpen}
                    lastPointerTypeRef={lastPointerTypeRef}
                    onClearHoverClose={clearHoverCloseTimer}
                    onScheduleHoverClose={scheduleHoverClose}
                    onUpdatePopoverAnchor={updatePopoverAnchor}
                    onSetVolumePopoverOpen={setVolumePopoverOpen}
                  />
                )}

                {canJump && onJump && (
                  <button
                    type="button"
                    data-testid="floating-puck-jump-btn"
                    tabIndex={trayTabIndex}
                    aria-label={resolvedJumpLabel}
                    title={resolvedJumpLabel}
                    onClick={onJump}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.82)] transition hover:border-[var(--puck-accent)] hover:text-[var(--puck-accent)] active:scale-[0.93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  data-testid="floating-puck-tray-tuck-btn"
                  tabIndex={trayTabIndex}
                  aria-label="Tuck mini player to edge"
                  title="Tuck to edge"
                  onClick={handleTuck}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[rgba(246,241,232,0.14)] text-[rgba(246,241,232,0.58)] transition hover:border-[var(--puck-accent)] hover:text-[#f6f1e8] active:scale-[0.93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]"
                >
                  <TuckIcon className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <button
          ref={toggleBtnRef}
          type="button"
          data-testid="floating-puck-toggle-btn"
          data-docked={visualDocked ? "true" : "false"}
          data-side={isLeft ? "left" : "right"}
          data-corner={effectiveCorner}
          data-puck-state={preview.isPlaying ? "playing" : "paused"}
          aria-expanded={visualDocked ? undefined : expanded}
          aria-label={
            visualDocked
              ? "Show mini player"
              : expanded
                ? "Collapse mini player"
                : "Expand mini player"
          }
          title={
            visualDocked
              ? `Show mini player · ${trackLine}`
              : `${trackLine} — ${activeMeta.releaseTitle} · Click to ${expanded ? "collapse" : "expand"} · Drag to move`
          }
          onPointerDown={handleTogglePointerDown}
          onClick={() => {
            if (suppressNextClickRef.current) {
              suppressNextClickRef.current = false;
              if (suppressClickTimerRef.current !== null) {
                window.clearTimeout(suppressClickTimerRef.current);
                suppressClickTimerRef.current = null;
              }
              return;
            }
            if (effectiveDocked) {
              setDockedState(false);
              return;
            }
            const nextExpanded = !expanded;
            setExpanded(nextExpanded);
            if (isShownLiquid) {
              pushLiquidMotion(shownSeed, {
                discAccelX: nextExpanded ? (isLeft ? 6.5 : -6.5) : isLeft ? -6.5 : 6.5,
                discAccelY: 0,
                kickX: nextExpanded ? (isLeft ? 1.3 : -1.3) : isLeft ? -1.3 : 1.3,
              });
            }
          }}
          onPointerMove={(e) => {
            if (!isShownLiquid || isDraggingRef.current) return;
            const now = typeof performance !== "undefined" ? performance.now() : Date.now();
            const prev = hoverLiquidRef.current;
            if (!prev) {
              hoverLiquidRef.current = { x: e.clientX, y: e.clientY, t: now };
              return;
            }
            const dt = now - prev.t;
            if (dt < 16) return;
            const vx = (e.clientX - prev.x) / dt;
            const vy = (e.clientY - prev.y) / dt;
            hoverLiquidRef.current = { x: e.clientX, y: e.clientY, t: now };
            pushLiquidMotion(shownSeed, {
              discAccelX: clamp(vx * 3.8, -10, 10),
              discAccelY: clamp(vy * 3.8, -10, 10),
              tiltDeg: clamp(vx * 2.5, -14, 14),
            });
          }}
          onPointerLeave={() => {
            if (hoverLiquidRef.current && isShownLiquid && !isDraggingRef.current) {
              pushLiquidMotion(shownSeed, { discAccelX: 0, discAccelY: 0, tiltDeg: 0 });
            }
            hoverLiquidRef.current = null;
          }}
          className={`group relative inline-flex h-[50px] w-[50px] shrink-0 touch-none select-none items-center justify-center rounded-full bg-[#191512] p-[4px] transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)] sm:h-[54px] sm:w-[54px] ${
            visualDocked
              ? "cursor-pointer"
              : "cursor-grab hover:scale-[1.03] active:scale-[0.96] active:cursor-grabbing"
          }`}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 56 56"
            className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
          >
            <circle
              cx="28"
              cy="28"
              r={RING_RADIUS}
              stroke="rgba(246,241,232,0.14)"
              strokeWidth="2"
              fill="none"
            />
            <PuckProgressRing preview={preview} />
          </svg>

          <span
            data-testid="floating-puck-disc-viewport"
            style={{ perspective: "240px" }}
            className={`relative block h-full w-full rounded-full ${discTransitionKind === "swap" ? "overflow-hidden" : "overflow-visible"}`}
          >
            <span
              ref={discMotionRef}
              data-testid="floating-puck-disc-motion"
              data-disc-transition={discTransitionKind}
              data-displayed-disc={shownMeta.discIdx}
              data-displayed-face={shownMeta.face}
              className="block h-full w-full will-change-transform"
            >
              {shownHasDisc ? (
                <span
                  data-spin-state={preview.isPlaying ? "running" : "paused"}
                  className={`${isShownLiquid ? "" : "now-playing-mini-spin "}block h-full w-full overflow-hidden rounded-full [&_svg]:block [&_svg]:h-full [&_svg]:w-full`}
                >
                  <VinylDiscSvg
                    disc={shownMeta.disc}
                    uid={`floating-puck-${shownMeta.releaseId}-${shownMeta.discIdx}`}
                    patternSeed={shownSeed}
                    coverSrc={shownMeta.coverSrc}
                    sideLabel={shownMeta.sideLabel}
                    isBackFace={shownMeta.face === "back"}
                    mini
                    liveLiquid
                    miniSpinState={preview.isPlaying ? "running" : "paused"}
                  />
                </span>
              ) : (
                <span
                  data-testid="floating-puck-cover-art"
                  data-puck-media="cover"
                  data-spin-state="static"
                  className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-[#201b16] ring-1 ring-inset ring-[rgba(246,241,232,0.18)]"
                >
                  {shownMeta.coverSrc && !coverFailed ? (
                    <img
                      src={shownMeta.coverSrc}
                      alt=""
                      draggable={false}
                      onError={() => setCoverFailed(true)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Music2
                      className="h-4 w-4 text-[var(--puck-accent)]"
                      aria-hidden="true"
                    />
                  )}
                </span>
              )}
            </span>
          </span>

          {!isDragging && visualDocked && (
            <span
              data-testid="floating-puck-peek-chevron"
              aria-hidden="true"
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 flex h-4 w-4 items-center justify-center rounded-full bg-[#15120f]/80 text-[var(--puck-accent)] ring-1 ring-[rgba(246,241,232,0.2)] shadow-[0_2px_6px_rgba(0,0,0,0.6)] ${isLeft ? "right-[4px]" : "left-[4px]"}`}
            >
              <RestoreIcon className="h-2.5 w-2.5" />
            </span>
          )}
          {!isDragging && !visualDocked && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              {preview.isLoading ? (
                <span className={PUCK_BADGE_CLS}>
                  <Loader2 className="h-3 w-3 animate-spin" />
                </span>
              ) : !preview.isPlaying && !expanded ? (
                <span className={PUCK_BADGE_CLS}>
                  <Pause className="h-3 w-3 fill-current group-hover:hidden" />
                  <ExpandIcon className="hidden h-3.5 w-3.5 group-hover:block" />
                </span>
              ) : expanded ? (
                <span
                  className={`${PUCK_BADGE_CLS} opacity-95 transition-opacity duration-150 group-hover:opacity-100`}
                >
                  <RetractIcon className="h-3.5 w-3.5" />
                </span>
              ) : (
                <span
                  className={`${PUCK_BADGE_CLS} opacity-0 transition-opacity duration-150 group-hover:opacity-100`}
                >
                  <ExpandIcon className="h-3.5 w-3.5" />
                </span>
              )}
            </span>
          )}
        </button>

        {hasVolumeControl && volumeSupported && (
          <div
            ref={volumePopoverRef}
            data-testid="floating-puck-volume-popover"
            data-open={showVolumePopover ? "true" : "false"}
            data-placement={isBottom ? "top" : "bottom"}
            aria-hidden={!showVolumePopover}
            style={{ left: popoverAnchorLeft != null ? `${popoverAnchorLeft}px` : "50%" }}
            onPointerEnter={(e) => {
              if (!showVolumePopover || e.pointerType !== "mouse") return;
              clearHoverCloseTimer();
            }}
            onPointerLeave={(e) => {
              if (e.pointerType !== "mouse") return;
              scheduleHoverClose();
            }}
            className={`puck-volume-popover absolute z-20 -translate-x-1/2 ${
              isBottom ? "bottom-full pb-2" : "top-full pt-2"
            } ${showVolumePopover ? "" : "pointer-events-none"}`.trim()}
          >
            <div className="puck-volume-popover-shell rounded-[18px] bg-[#191512] shadow-[0_12px_28px_rgba(0,0,0,0.75)] ring-1 ring-[rgba(246,241,232,0.18)]">
              <div className="puck-volume-popover-inner">
                <PuckVolumePopoverBody
                  preview={preview}
                  volumeSupported={volumeSupported}
                  showVolumePopover={showVolumePopover}
                />
              </div>
            </div>
          </div>
        )}

        {showTuck && (
          <button
            type="button"
            data-testid="floating-puck-tuck-btn"
            aria-label="Tuck mini player to edge"
            title="Tuck to edge"
            onClick={handleTuck}
            className={`absolute ${isLeft ? "-left-1" : "-right-1"} -top-1 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full border border-[rgba(246,241,232,0.28)] bg-[#1d1915] text-[rgba(246,241,232,0.85)] shadow-[0_4px_10px_rgba(0,0,0,0.6)] transition hover:border-[var(--puck-accent)] hover:text-[#f6f1e8] active:scale-[0.92] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--puck-accent)]`}
          >
            <TuckIcon className="h-3 w-3" />
          </button>
        )}
      </div>
      </div>
    </div>
      </div>
    </>
  );
}
