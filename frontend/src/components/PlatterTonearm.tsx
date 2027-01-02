import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  BAND_DIVIDER_WIDTH,
  formatGrooveTooltip,
  type GrooveBand,
} from "../lib/grooveBands";
import {
  computeTonearmAngleDeg,
  computeTonearmGeometry,
  interpolateBandRadius,
} from "../lib/tonearmGeometry";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import {
  type TrackPreviewState,
  usePreviewPlaybackTime,
} from "../lib/useTrackPreviewAudio";
import type { VinylPackaging } from "../lib/vinylPressing";

const DROP_LIFT_DURATION_MS = 360;
const DROP_LIFT_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const SWEEP_TRANSITION = "transform 240ms linear";
const DROP_LIFT_TRANSITION = `transform ${DROP_LIFT_DURATION_MS}ms ${DROP_LIFT_EASING}`;

export interface PlatterTonearmProps {
  /** Packaging layout for `.sleeve-stage` anchor geometry. */
  packaging: VinylPackaging;
  /** Optional relative disc scale (1 for 12in, 0.84 for 10in, 0.64/0.74 for 7in). */
  discScale?: number;
  /** Concentric groove bands on the currently pulled-out disc & face. */
  bands: readonly GrooveBand[];
  /** Shared preview audio state — subscribed locally so VinylStage never re-renders on timeupdate. */
  preview?: TrackPreviewState | null;
  /** True when this pulled-out disc & face is the one actively playing audio. */
  isActiveDiscPlaying: boolean;
  /** Optional override for matching the active band key (defaults to `preview?.playingKey`). */
  activeTrackKey?: string | null;
  /** Controls visibility inside `.sleeve-stage` (default `true`). */
  visible?: boolean;
  className?: string;
}

/**
 * Tactile brushed-brass turntable tonearm rendered at inline `zIndex: 31` inside `.sleeve-stage`.
 * Drops onto the active track's outer groove, sweeps linearly across `[rOuter, rInner]` via
 * `usePreviewPlaybackTime(preview)`, and lifts back to its rest clip when paused or stopped.
 */
export const PlatterTonearm = memo(function PlatterTonearm({
  packaging,
  discScale = 1,
  bands,
  preview = null,
  isActiveDiscPlaying,
  activeTrackKey,
  visible = true,
  className = "",
}: PlatterTonearmProps) {
  const rawId = useId();
  const uid = useMemo(() => `ta-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`, [rawId]);
  const reducedMotion = prefersReducedMotion();

  const geom = useMemo(
    () => computeTonearmGeometry(packaging, discScale),
    [packaging, discScale],
  );

  const resolvedActiveKey =
    activeTrackKey !== undefined ? activeTrackKey : (preview?.playingKey ?? null);

  const activeBand = useMemo(
    () =>
      resolvedActiveKey
        ? (bands.find((band) => band.previewKey === resolvedActiveKey) ?? null)
        : null,
    [bands, resolvedActiveKey],
  );

  const isEngaged = Boolean(visible && isActiveDiscPlaying && activeBand);

  // Subscribe to playback time ONLY while this disc & face is actively engaged.
  const playbackTime = usePreviewPlaybackTime(isEngaged ? preview : null);

  const targetRadius = useMemo(() => {
    if (!isEngaged || !activeBand) return null;
    return interpolateBandRadius(activeBand, playbackTime.currentTime, playbackTime.duration);
  }, [isEngaged, activeBand, playbackTime.currentTime, playbackTime.duration]);

  const targetAngleDeg = useMemo(() => {
    if (targetRadius === null) return geom.parkedAngleDeg;
    return computeTonearmAngleDeg(geom, targetRadius);
  }, [geom, targetRadius]);

  // Use the damped 360ms drop/lift easing whenever engagement or track changes;
  // switch to smooth linear tracking once the stylus has settled on the groove.
  const [isSettlingDrop, setIsSettlingDrop] = useState(false);
  const prevEngagedKeyRef = useRef<string | null>(isEngaged && activeBand ? activeBand.previewKey : null);

  useEffect(() => {
    const nextKey = isEngaged && activeBand ? activeBand.previewKey : null;
    if (prevEngagedKeyRef.current === nextKey) return;
    prevEngagedKeyRef.current = nextKey;

    if (reducedMotion || !nextKey) {
      setIsSettlingDrop(false);
      return;
    }

    setIsSettlingDrop(true);
    const timer = window.setTimeout(() => {
      setIsSettlingDrop(false);
    }, DROP_LIFT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [isEngaged, activeBand, reducedMotion]);

  if (!visible) return null;

  const armTransition = reducedMotion
    ? "none"
    : !isEngaged || isSettlingDrop
      ? DROP_LIFT_TRANSITION
      : SWEEP_TRANSITION;

  const L = geom.armLength;
  const cwTop = -Math.round(L * 0.2);
  const cwHeight = Math.round(L * 0.13);
  const cwY = cwTop;
  const headshellPivotY = L * 0.84;
  const HEADSHELL_OFFSET_RAD = (23 * Math.PI) / 180;
  const sinOffset = Math.sin(HEADSHELL_OFFSET_RAD);
  const cosOffset = Math.cos(HEADSHELL_OFFSET_RAD);
  const collarTopDist = L - headshellPivotY + 5.5;
  const collarX = collarTopDist * sinOffset;
  const collarY = L - collarTopDist * cosOffset;
  const restClipY = L * 0.52;
  const entryTangent = L * 0.1;

  // Classic S-shaped tonearm tube from gimbal bearing (0, 8), passing dead-center through
  // the rest clip (0, L * 0.52), bowing right, and entering the angled headshell collar
  // tangentially along (-sin(23°), +cos(23°)).
  const armTubePath = [
    `M 0 8`,
    `C 0 ${(L * 0.22).toFixed(1)}, -4.0 ${(L * 0.38).toFixed(1)}, 0 ${restClipY.toFixed(1)}`,
    `C 4.4 ${(restClipY + L * 0.154).toFixed(1)}, ${(collarX + entryTangent * sinOffset).toFixed(1)} ${(collarY - entryTangent * cosOffset).toFixed(1)}, ${collarX.toFixed(1)} ${collarY.toFixed(1)}`,
  ].join(" ");

  return (
    <div
      data-testid="platter-tonearm"
      data-tonearm-state={isEngaged ? "playing" : "parked"}
      data-tonearm-angle={targetAngleDeg.toFixed(2)}
      data-tonearm-track={isEngaged && activeBand ? activeBand.previewKey : undefined}
      data-reduced-motion={reducedMotion ? "true" : "false"}
      aria-hidden="true"
      className={`platter-tonearm pointer-events-none absolute inset-0 select-none ${className}`.trim()}
      style={{
        width: `${geom.stageW}px`,
        height: `${geom.stageH}px`,
        zIndex: 31,
      }}
    >
      <svg
        viewBox={`0 0 ${geom.stageW} ${geom.stageH}`}
        width={geom.stageW}
        height={geom.stageH}
        className="block h-full w-full overflow-visible"
      >
        <defs>
          <linearGradient id={`${uid}-brass-v`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#7d5b28" />
            <stop offset="32%" stopColor="#d6a054" />
            <stop offset="56%" stopColor="#f0d39c" />
            <stop offset="78%" stopColor="#b9863d" />
            <stop offset="100%" stopColor="#684a1e" />
          </linearGradient>
          <linearGradient id={`${uid}-brass-ring`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#f0d39c" />
            <stop offset="40%" stopColor="#d6a054" />
            <stop offset="78%" stopColor="#7d5b28" />
            <stop offset="100%" stopColor="#4f3715" />
          </linearGradient>
          <linearGradient id={`${uid}-gunmetal`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#1c1814" />
            <stop offset="35%" stopColor="#38312a" />
            <stop offset="58%" stopColor="#524940" />
            <stop offset="100%" stopColor="#191511" />
          </linearGradient>
          <linearGradient id={`${uid}-plinth`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#332c25" />
            <stop offset="50%" stopColor="#241f1a" />
            <stop offset="100%" stopColor="#14110e" />
          </linearGradient>
          <linearGradient id={`${uid}-headshell`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#463e36" />
            <stop offset="45%" stopColor="#241f1a" />
            <stop offset="100%" stopColor="#15120f" />
          </linearGradient>
        </defs>

        {/* Stationary tonearm rest clip aligned along the parked arm angle */}
        <g
          data-testid="platter-tonearm-rest-clip"
          transform={`translate(${geom.restClipX.toFixed(2)} ${geom.restClipY.toFixed(2)})`}
        >
          <circle cx="0" cy="0" r="6.2" fill="#181410" stroke="#7d5b28" strokeWidth="1" />
          <path
            d="M -4.2 -1.2 C -4.2 3.2, 4.2 3.2, 4.2 -1.2"
            fill="none"
            stroke={`url(#${uid}-brass-ring)`}
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <circle cx="0" cy="2.6" r="1.4" fill="#d6a054" />
        </g>

        {/* Stationary plinth collar & anti-skate dial around gimbal pivot */}
        <g transform={`translate(${geom.px.toFixed(2)} ${geom.py.toFixed(2)})`}>
          {/* Crisp cast shadow offset (zero blur) */}
          <circle cx="1.8" cy="2.6" r="21" fill="rgba(8, 6, 4, 0.56)" />
          {/* Outer machined anodized base */}
          <circle
            cx="0"
            cy="0"
            r="20.2"
            fill={`url(#${uid}-plinth)`}
            stroke={`url(#${uid}-brass-ring)`}
            strokeWidth="1.5"
          />
          {/* Inner recessed gimbal well */}
          <circle
            cx="0"
            cy="0"
            r="15.2"
            fill="#191512"
            stroke="rgba(240, 211, 156, 0.28)"
            strokeWidth="0.9"
          />
          {/* Mounting bolts */}
          <circle cx="-12.4" cy="-12.4" r="1.2" fill="#7d5b28" />
          <circle cx="12.4" cy="-12.4" r="1.2" fill="#7d5b28" />
          <circle cx="-12.4" cy="12.4" r="1.2" fill="#7d5b28" />
          <circle cx="12.4" cy="12.4" r="1.2" fill="#7d5b28" />

          {/* Anti-skate dial perched on the lower-right collar */}
          <g transform="translate(17.5 14.5)">
            <circle cx="0.8" cy="1.2" r="6.4" fill="rgba(8, 6, 4, 0.48)" />
            <circle
              cx="0"
              cy="0"
              r="6.2"
              fill="#241f1a"
              stroke={`url(#${uid}-brass-ring)`}
              strokeWidth="1.15"
            />
            <circle cx="0" cy="0" r="3.4" fill="#171310" stroke="#7d5b28" strokeWidth="0.7" />
            <line
              x1="0"
              y1="-5.2"
              x2="0"
              y2="-2.2"
              stroke="#f0d39c"
              strokeWidth="1.1"
              strokeLinecap="round"
            />
            <line
              x1="3.8"
              y1="-2.2"
              x2="5.1"
              y2="-3.0"
              stroke="rgba(240, 211, 156, 0.45)"
              strokeWidth="0.7"
            />
            <line
              x1="-3.8"
              y1="-2.2"
              x2="-5.1"
              y2="-3.0"
              stroke="rgba(240, 211, 156, 0.45)"
              strokeWidth="0.7"
            />
          </g>
        </g>

        {/* Rotating tonearm assembly anchored at gimbal pivot (px, py) */}
        <g transform={`translate(${geom.px.toFixed(2)} ${geom.py.toFixed(2)})`}>
          <g
            data-testid="platter-tonearm-arm"
            style={{
              transform: `rotate(${targetAngleDeg.toFixed(2)}deg)`,
              transformOrigin: "0px 0px",
              transition: armTransition,
            }}
          >
            {/* Rear counterweight stub shaft */}
            <rect
              x="-2.2"
              y={cwTop - 3}
              width="4.4"
              height={Math.abs(cwTop) + 8}
              rx="1.5"
              fill={`url(#${uid}-brass-v)`}
            />

            {/* Gunmetal counterweight barrel with brushed-brass tracking-force ring */}
            <g>
              <rect
                x="-6.6"
                y={cwY + 1.4}
                width="14.4"
                height={cwHeight}
                rx="2.4"
                fill="rgba(8, 6, 4, 0.48)"
              />
              <rect
                x="-7.2"
                y={cwY}
                width="14.4"
                height={cwHeight}
                rx="2.4"
                fill={`url(#${uid}-gunmetal)`}
                stroke="rgba(240, 211, 156, 0.25)"
                strokeWidth="0.75"
              />
              {/* Brushed-brass calibration ring */}
              <rect
                x="-7.5"
                y={cwY + cwHeight - 5.2}
                width="15"
                height="3.4"
                rx="0.9"
                fill={`url(#${uid}-brass-v)`}
              />
              {/* Tracking-force hash ticks */}
              <line x1="-4" y1={cwY + cwHeight - 4.7} x2="-4" y2={cwY + cwHeight - 2.3} stroke="#241f1a" strokeWidth="0.7" />
              <line x1="0" y1={cwY + cwHeight - 4.9} x2="0" y2={cwY + cwHeight - 2.1} stroke="#241f1a" strokeWidth="0.9" />
              <line x1="4" y1={cwY + cwHeight - 4.7} x2="4" y2={cwY + cwHeight - 2.3} stroke="#241f1a" strokeWidth="0.7" />
            </g>

            {/* Tapered S-curved arm shadow (crisp offset, zero blur) */}
            <path
              d={armTubePath}
              transform="translate(1.6 2.2)"
              fill="none"
              stroke="rgba(8, 6, 4, 0.52)"
              strokeWidth="4.6"
              strokeLinecap="round"
            />
            {/* Main brushed-brass S-curve tube */}
            <path
              d={armTubePath}
              fill="none"
              stroke={`url(#${uid}-brass-v)`}
              strokeWidth="4.1"
              strokeLinecap="round"
            />
            {/* Crisp specular ridge along tube */}
            <path
              d={armTubePath}
              transform="translate(-0.75 0)"
              fill="none"
              stroke="rgba(246, 232, 200, 0.55)"
              strokeWidth="1.05"
              strokeLinecap="round"
            />

            {/* Gimbal yoke housing & bearing pivot cap */}
            <rect
              x="-11.5"
              y="-6.8"
              width="23"
              height="13.6"
              rx="3"
              fill={`url(#${uid}-plinth)`}
              stroke={`url(#${uid}-brass-ring)`}
              strokeWidth="1.2"
            />
            <circle
              cx="0"
              cy="0"
              r="6.2"
              fill={`url(#${uid}-brass-ring)`}
              stroke="#241f1a"
              strokeWidth="1"
            />
            <circle cx="0" cy="0" r="2.7" fill="#241f1a" />
            <circle cx="-0.8" cy="-0.8" r="0.9" fill="#f0d39c" />

            {/* Headshell locking collar & angled headshell terminating at stylus tip (0, L) */}
            <g transform={`translate(0 ${L.toFixed(2)}) rotate(23)`}>
              {/* Knurled brass collar */}
              <rect
                x="-3.6"
                y={-(L - headshellPivotY) - 6.5}
                width="7.2"
                height="6.2"
                rx="1.2"
                fill={`url(#${uid}-brass-v)`}
                stroke="#241f1a"
                strokeWidth="0.65"
              />
              {/* Headshell cast shadow (zero blur) */}
              <path
                d={`M -5.4 ${(-(L - headshellPivotY)).toFixed(1)} L 5.4 ${(-(L - headshellPivotY)).toFixed(1)} L 6.6 -2 L 3.8 4.4 L -3.8 4.4 L -6.6 -2 Z`}
                transform="translate(1.4 1.8)"
                fill="rgba(8, 6, 4, 0.55)"
              />
              {/* Perforated gunmetal headshell body */}
              <path
                d={`M -5.2 ${(-(L - headshellPivotY)).toFixed(1)} L 5.2 ${(-(L - headshellPivotY)).toFixed(1)} L 6.4 -2 L 3.6 4.2 L -3.6 4.2 L -6.4 -2 Z`}
                fill={`url(#${uid}-headshell)`}
                stroke={`url(#${uid}-brass-ring)`}
                strokeWidth="1.05"
              />
              {/* Machined weight-reduction slots */}
              <rect
                x="-2.6"
                y={-(L - headshellPivotY) + 4.5}
                width="5.2"
                height="2.1"
                rx="0.9"
                fill="#14110e"
              />
              <rect
                x="-2.2"
                y={-(L - headshellPivotY) + 9.2}
                width="4.4"
                height="2"
                rx="0.9"
                fill="#14110e"
              />
              {/* Brushed-brass finger lift curving outward */}
              <path
                d={`M 5.6 ${(-(L - headshellPivotY) + 8).toFixed(1)} C 12.2 ${(-(L - headshellPivotY) + 8.5).toFixed(1)}, 14.5 ${(-(L - headshellPivotY) + 4).toFixed(1)}, 16.4 ${(-(L - headshellPivotY) + 1.2).toFixed(1)}`}
                fill="none"
                stroke={`url(#${uid}-brass-ring)`}
                strokeWidth="1.65"
                strokeLinecap="round"
              />
              {/* Brass cartridge noseplate */}
              <rect
                x="-3.1"
                y="-3.6"
                width="6.2"
                height="5.2"
                rx="0.9"
                fill={`url(#${uid}-brass-v)`}
                stroke="#241f1a"
                strokeWidth="0.6"
              />
              {/* Ruby stylus diamond tip precisely at (0, 0) = (0, L) in arm coords */}
              {isEngaged && (
                <circle
                  cx="0"
                  cy="0"
                  r="3.2"
                  fill="none"
                  stroke="rgba(240, 211, 156, 0.52)"
                  strokeWidth="0.85"
                />
              )}
              <circle cx="0" cy="0" r="1.75" fill="#d8434e" stroke="#241f1a" strokeWidth="0.5" />
              <circle cx="-0.45" cy="-0.45" r="0.55" fill="#ff9da5" />
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
});

export interface GrooveBandOverlayProps {
  /** Concentric groove bands for the visible face of the foreground disc. */
  bands: readonly GrooveBand[];
  /** `previewKey` of the currently playing band on this face, if any. */
  activeBandKey?: string | null;
  /** `previewKey` of the currently hovered band, if any. */
  hoveredBandKey?: string | null;
  /** Whether to show the compact mono hover tooltip above the disc (default `true`). */
  showTooltip?: boolean;
  className?: string;
}

const DISC_SVG_CENTER = 132;
const DISC_SVG_RADIUS = 129;

/**
 * Lightweight concentric groove-band highlight overlay for the pulled-out foreground disc.
 * Renders subtle glossy inter-track divider rings, highlights active/hovered bands with
 * warm brass `color-mix` strokes (zero blur), and shows a compact mono hover tooltip.
 */
export const GrooveBandOverlay = memo(function GrooveBandOverlay({
  bands,
  activeBandKey = null,
  hoveredBandKey = null,
  showTooltip = true,
  className = "",
}: GrooveBandOverlayProps) {
  const hoveredBand = useMemo(
    () => (hoveredBandKey ? (bands.find((b) => b.previewKey === hoveredBandKey) ?? null) : null),
    [bands, hoveredBandKey],
  );

  if (bands.length === 0) return null;

  return (
    <div
      data-testid="groove-band-overlay"
      aria-hidden="true"
      className={`groove-band-overlay pointer-events-none absolute inset-0 select-none ${className}`.trim()}
    >
      <svg
        viewBox="0 0 264 264"
        className="block h-full w-full"
      >
        {/* Subtle glossy inter-track band divider rings */}
        {bands.map((band, i) => {
          if (i === 0) return null;
          const prev = bands[i - 1];
          const dividerR = ((prev.rInner + band.rOuter) / 2) * DISC_SVG_RADIUS;
          const dividerStroke = Math.max(0.75, BAND_DIVIDER_WIDTH * DISC_SVG_RADIUS);
          return (
            <circle
              key={`div-${band.previewKey}`}
              data-groove-divider={band.index}
              cx={DISC_SVG_CENTER}
              cy={DISC_SVG_CENTER}
              r={dividerR.toFixed(2)}
              fill="none"
              stroke="rgba(246, 241, 232, 0.14)"
              strokeWidth={dividerStroke.toFixed(2)}
            />
          );
        })}

        {/* Active & hovered band concentric highlights */}
        {bands.map((band) => {
          const isActive = activeBandKey !== null && band.previewKey === activeBandKey;
          const isHovered = hoveredBandKey !== null && band.previewKey === hoveredBandKey;
          if (!isActive && !isHovered) return null;

          const rOuterPx = band.rOuter * DISC_SVG_RADIUS;
          const rInnerPx = band.rInner * DISC_SVG_RADIUS;
          const rMidPx = band.rMid * DISC_SVG_RADIUS;
          const bandWidthPx = Math.max(1.6, rOuterPx - rInnerPx);
          const fillStroke = isActive
            ? "color-mix(in srgb, var(--detail-accent, #d6a054) 24%, transparent)"
            : "color-mix(in srgb, var(--detail-accent, #d6a054) 18%, transparent)";
          const rimStroke = isActive
            ? "color-mix(in srgb, var(--detail-accent, #d6a054) 78%, transparent)"
            : "color-mix(in srgb, var(--detail-accent, #d6a054) 58%, transparent)";

          return (
            <g
              key={`hl-${band.previewKey}`}
              data-groove-band={band.previewKey}
              data-groove-active={isActive ? "true" : undefined}
              data-groove-hovered={isHovered ? "true" : undefined}
            >
              <circle
                cx={DISC_SVG_CENTER}
                cy={DISC_SVG_CENTER}
                r={rMidPx.toFixed(2)}
                fill="none"
                stroke={fillStroke}
                strokeWidth={bandWidthPx.toFixed(2)}
              />
              <circle
                cx={DISC_SVG_CENTER}
                cy={DISC_SVG_CENTER}
                r={rOuterPx.toFixed(2)}
                fill="none"
                stroke={rimStroke}
                strokeWidth={isActive ? "1.05" : "0.85"}
              />
              <circle
                cx={DISC_SVG_CENTER}
                cy={DISC_SVG_CENTER}
                r={rInnerPx.toFixed(2)}
                fill="none"
                stroke={rimStroke}
                strokeWidth={isActive ? "1.05" : "0.85"}
              />
            </g>
          );
        })}
      </svg>

      {showTooltip && hoveredBand && (
        <div
          data-testid="groove-band-tooltip"
          style={{
            borderColor: "color-mix(in srgb, var(--detail-accent, #d6a054) 48%, transparent)",
          }}
          className="pointer-events-none absolute -top-7 left-1/2 max-w-[240px] -translate-x-1/2 truncate whitespace-nowrap rounded-[3px] border bg-[#191512] px-2 py-0.5 font-mono text-[10px] tracking-[0.03em] text-[#f6f1e8] shadow-[0_6px_18px_rgba(0,0,0,0.62)]"
        >
          {formatGrooveTooltip(hoveredBand)}
          {!hoveredBand.playable && (
            <span className="ml-1.5 text-[rgba(246,241,232,0.48)]">· No preview</span>
          )}
        </div>
      )}
    </div>
  );
});
