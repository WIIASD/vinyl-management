import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { OverlayHostProvider } from "../lib/overlayHost";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useDialogFocus } from "../lib/useDialogFocus";
import type {
  MediaArtAutofitResponse,
  MediaArtAutofitTarget,
  MediaArtSlotInfo,
  MediaArtSlotsResponse,
} from "../types";
import { DiscogsArtworkPicker } from "./DiscogsArtworkPicker";

interface MediaArtCircleCropModalProps {
  releaseId: number;
  slot: MediaArtSlotInfo;
  sourceLabel?: string;
  llmConfigured?: boolean;
  aiModel?: string | null;
  onClose: () => void;
  onApplied: (res: MediaArtSlotsResponse) => void;
}

type DragMode =
  | { kind: "pan"; startX: number; startY: number; startCx: number; startCy: number }
  | { kind: "resize" };

const MIN_R = 0.03;
const MAX_R = 1.0;
const DEFAULT_CX = 0.5;
const DEFAULT_CY = 0.5;
const DEFAULT_R = 0.45;

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

export function MediaArtCircleCropModal({
  releaseId,
  slot,
  sourceLabel,
  llmConfigured = false,
  aiModel = null,
  onClose,
  onApplied,
}: MediaArtCircleCropModalProps) {
  const initialSource = slot.source_url ?? "";
  const initialCx = slot.cx != null ? clamp(slot.cx, 0, 1) : DEFAULT_CX;
  const initialCy = slot.cy != null ? clamp(slot.cy, 0, 1) : DEFAULT_CY;
  const initialR = slot.r != null ? clamp(slot.r, MIN_R, MAX_R) : DEFAULT_R;

  const [sourceUrl, setSourceUrl] = useState(initialSource);
  const [cx, setCx] = useState(initialCx);
  const [cy, setCy] = useState(initialCy);
  const [r, setR] = useState(initialR);
  const [natSize, setNatSize] = useState<{ w: number; h: number } | null>(null);
  const [dispWidth, setDispWidth] = useState(320);
  const [pickerOpen, setPickerOpen] = useState(!initialSource);
  const [autofitTarget, setAutofitTarget] = useState<MediaArtAutofitTarget>(
    slot.category === "discs" ? "disc" : "label",
  );
  const [autofitting, setAutofitting] = useState(false);
  const [autofitResult, setAutofitResult] = useState<MediaArtAutofitResponse | null>(null);
  const [autofitMode, setAutofitMode] = useState<"snapped" | "raw" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgError, setImgError] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragMode | null>(null);
  const { mounted, exiting, active } = useAnimatedMount(true, 160);

  useDialogFocus(active, dialogRef);

  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, onClose]);

  useEffect(() => {
    if (!active) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [active]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) setDispWidth(rect.width);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sourceUrl, natSize]);

  const handleSelectPhoto = (url: string) => {
    setSourceUrl(url);
    setCx(DEFAULT_CX);
    setCy(DEFAULT_CY);
    setR(DEFAULT_R);
    setNatSize(null);
    setAutofitResult(null);
    setAutofitMode(null);
    setImgError(null);
    setError(null);
  };

  const applyAutofitMode = (mode: "snapped" | "raw", res: MediaArtAutofitResponse) => {
    const coords = mode === "snapped" && res.snapped ? res.snapped : res.raw;
    setCx(clamp(coords.cx, 0, 1));
    setCy(clamp(coords.cy, 0, 1));
    setR(clamp(coords.r, MIN_R, MAX_R));
    setAutofitMode(mode === "snapped" && res.snapped ? "snapped" : "raw");
  };

  const handleAiAutofit = async () => {
    if (!sourceUrl || autofitting || submitting) return;
    setAutofitting(true);
    setError(null);
    try {
      const res = await api.aiAutofitMediaArt(releaseId, {
        source_url: sourceUrl,
        target: autofitTarget,
        ...(aiModel ? { model: aiModel } : {}),
      });
      setAutofitResult(res);
      applyAutofitMode(res.recommended, res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI Auto-Fit failed");
    } finally {
      setAutofitting(false);
    }
  };

  const natW = natSize?.w ?? 1000;
  const natH = natSize?.h ?? 1000;
  const minDim = Math.min(natW, natH);
  const pxCx = cx * natW;
  const pxCy = cy * natH;
  const pxR = r * minDim;
  const svgScale = natW / Math.max(1, dispWidth);
  const strokeW = Math.max(1.2, 1.8 * svgScale);
  const handleVis = Math.max(6, 9 * svgScale);
  const handleHit = Math.max(16, 20 * svgScale);
  const crossLen = Math.max(8, 12 * svgScale);

  const clientToNatural = useCallback(
    (clientX: number, clientY: number) => {
      const el = stageRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        rect,
        nx: ((clientX - rect.left) / rect.width) * natW,
        ny: ((clientY - rect.top) / rect.height) * natH,
      };
    },
    [natW, natH],
  );

  const startPan = (e: React.PointerEvent<SVGElement>) => {
    const pt = clientToNatural(e.clientX, e.clientY);
    if (!pt) return;
    const dist = Math.hypot(pt.nx - pxCx, pt.ny - pxCy);
    if (dist > pxR + handleHit) return;
    e.preventDefault();
    dragRef.current = {
      kind: "pan",
      startX: e.clientX,
      startY: e.clientY,
      startCx: cx,
      startCy: cy,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events in tests may lack capture state
    }
  };

  const startResize = (e: React.PointerEvent<SVGElement>) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = { kind: "resize" };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events in tests may lack capture state
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (drag.kind === "pan") {
      const nextCx = drag.startCx + (e.clientX - drag.startX) / rect.width;
      const nextCy = drag.startCy + (e.clientY - drag.startY) / rect.height;
      setCx(clamp(nextCx, 0, 1));
      setCy(clamp(nextCy, 0, 1));
    } else {
      const nx = ((e.clientX - rect.left) / rect.width) * natW;
      const ny = ((e.clientY - rect.top) / rect.height) * natH;
      const nextR = Math.hypot(nx - pxCx, ny - pxCy) / minDim;
      setR(clamp(nextR, MIN_R, MAX_R));
    }
    setAutofitMode(null);
  };

  const endDrag = (e: React.PointerEvent<SVGElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors for synthetic events
    }
  };

  const handleApply = async () => {
    if (!sourceUrl || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.cropMediaArtSlot(releaseId, {
        category: slot.category,
        slot: slot.slot,
        source_url: sourceUrl,
        cx: Number(cx.toFixed(4)),
        cy: Number(cy.toFixed(4)),
        r: Number(r.toFixed(4)),
      });
      onApplied(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply crop");
    } finally {
      setSubmitting(false);
    }
  };

  // Exact preview geometry matching backend crop_manual_circle(raw, cx, cy, r)
  const cropSide = 2 * r * minDim;
  const previewStyle = {
    width: `${(natW / cropSide) * 100}%`,
    height: `${(natH / cropSide) * 100}%`,
    left: `${50 - ((cx * natW) / cropSide) * 100}%`,
    top: `${50 - ((cy * natH) / cropSide) * 100}%`,
  };

  const rimHandles: Array<{ key: string; x: number; y: number; cursor: string }> = [
    { key: "n", x: pxCx, y: pxCy - pxR, cursor: "ns-resize" },
    { key: "e", x: pxCx + pxR, y: pxCy, cursor: "ew-resize" },
    { key: "s", x: pxCx, y: pxCy + pxR, cursor: "ns-resize" },
    { key: "w", x: pxCx - pxR, y: pxCy, cursor: "ew-resize" },
  ];

  const maskId = `crop-mask-${releaseId}-${slot.slot}`;

  if (!mounted) return null;

  const modalNode = (
    <OverlayHostProvider active={active}>
    <div
      data-testid="media-art-crop-modal-backdrop"
      aria-hidden={exiting || undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget && !exiting && !submitting && !autofitting) onClose();
      }}
      className={`fixed inset-0 z-[55] flex items-center justify-center bg-black/80 p-3 sm:p-5 ${
        exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter"
      }`}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="media-art-crop-title"
        tabIndex={-1}
        data-testid="media-art-crop-modal"
        className={`flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-[2px] border border-[rgba(246,241,232,0.18)] bg-[#14100c] text-[#f6f1e8] focus:outline-none ${
          exiting ? "modal-panel-exit" : "modal-panel-enter"
        }`}
      >
        <div className="flex items-center justify-between gap-3 border-b border-[rgba(246,241,232,0.12)] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2
              id="media-art-crop-title"
              className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[#d6a054]"
            >
              Adjust Circle Crop
            </h2>
            <p className="mt-0.5 truncate text-xs text-[rgba(246,241,232,0.72)]">
              {slot.label}
              {sourceLabel
                ? ` · Cropping ${sourceLabel}`
                : slot.kind
                  ? ` · ${slot.kind.replace(/_/g, " ")}`
                  : ""}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close crop editor"
            disabled={submitting}
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.72)] transition hover:border-[#d6a054]/60 hover:text-[#f6f1e8] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_240px]">
            {/* Left: interactive original photo canvas */}
            <div className="flex flex-col gap-3">
              <div className="flex min-h-[240px] items-center justify-center overflow-hidden rounded-[2px] border border-[rgba(246,241,232,0.14)] bg-[#0c0a08] p-5 sm:min-h-[340px]">
                {sourceUrl ? (
                  <div
                    ref={stageRef}
                    data-testid="crop-interactive-stage"
                    className="relative inline-block max-w-full leading-none select-none"
                  >
                    <img
                      src={sourceUrl}
                      referrerPolicy="no-referrer"
                      draggable={false}
                      alt={`Original Discogs photo for ${slot.label}`}
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                          setNatSize({ w: img.naturalWidth, h: img.naturalHeight });
                        }
                        if (img.clientWidth > 0) {
                          setDispWidth(img.clientWidth);
                        }
                        setImgError(null);
                      }}
                      onError={() => {
                        setImgError("Could not load original Discogs photo.");
                      }}
                      className="block max-h-[50vh] w-auto max-w-full select-none"
                    />
                    <svg
                      data-testid="crop-overlay-svg"
                      viewBox={`0 0 ${natW} ${natH}`}
                      overflow="visible"
                      onPointerDown={startPan}
                      onPointerMove={handlePointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      className="absolute inset-0 h-full w-full touch-none cursor-move"
                    >
                      <defs>
                        <mask id={maskId}>
                          <rect x={0} y={0} width={natW} height={natH} fill="white" />
                          <circle cx={pxCx} cy={pxCy} r={pxR} fill="black" />
                        </mask>
                      </defs>
                      <rect
                        x={0}
                        y={0}
                        width={natW}
                        height={natH}
                        fill="rgba(8, 7, 6, 0.72)"
                        mask={`url(#${maskId})`}
                      />
                      <circle
                        cx={pxCx}
                        cy={pxCy}
                        r={pxR}
                        fill="transparent"
                        stroke="#d6a054"
                        strokeWidth={strokeW}
                        strokeDasharray={`${strokeW * 4} ${strokeW * 3}`}
                      />
                      {/* Center crosshair */}
                      <line
                        x1={pxCx - crossLen}
                        y1={pxCy}
                        x2={pxCx + crossLen}
                        y2={pxCy}
                        stroke="#d6a054"
                        strokeWidth={strokeW * 0.85}
                      />
                      <line
                        x1={pxCx}
                        y1={pxCy - crossLen}
                        x2={pxCx}
                        y2={pxCy + crossLen}
                        stroke="#d6a054"
                        strokeWidth={strokeW * 0.85}
                      />
                      {/* 4 draggable rim handles */}
                      {rimHandles.map((h) => (
                        <g
                          key={h.key}
                          data-testid={`crop-handle-${h.key}`}
                          onPointerDown={startResize}
                          onPointerMove={handlePointerMove}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                          style={{ cursor: h.cursor }}
                          className="touch-none"
                        >
                          <circle cx={h.x} cy={h.y} r={handleHit} fill="transparent" />
                          <circle
                            cx={h.x}
                            cy={h.y}
                            r={handleVis}
                            fill="#14100c"
                            stroke="#d6a054"
                            strokeWidth={strokeW}
                          />
                        </g>
                      ))}
                    </svg>
                  </div>
                ) : (
                  <p className="max-w-xs text-center text-xs text-[rgba(246,241,232,0.58)]">
                    No source photo recorded for this slot yet. Choose a Discogs photo below to
                    position the circle crop.
                  </p>
                )}
              </div>
              {imgError && (
                <p role="alert" className="text-xs text-[#d98276]">
                  {imgError}
                </p>
              )}
              <p className="font-mono text-[10px] text-[rgba(246,241,232,0.52)]">
                Drag inside the circle to pan · Drag any rim handle or adjust the slider to resize
              </p>
            </div>

            {/* Right: live circular preview + controls */}
            <div className="flex flex-col gap-4">
              <div className="flex flex-col items-center rounded-[2px] border border-[rgba(246,241,232,0.12)] bg-[#0f0c09] p-4">
                <span className="mb-3 self-start font-mono text-[9.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.55)]">
                  Live Preview
                </span>
                <div
                  data-testid="crop-live-preview"
                  className="relative h-40 w-40 overflow-hidden rounded-full border border-[rgba(246,241,232,0.22)] bg-[#11100e]"
                >
                  {sourceUrl ? (
                    <>
                      <img
                        src={sourceUrl}
                        referrerPolicy="no-referrer"
                        alt={`Circular crop preview for ${slot.label}`}
                        draggable={false}
                        style={previewStyle}
                        className="pointer-events-none absolute max-w-none select-none"
                      />
                      {/* Tiny spindle dot reference */}
                      <span
                        data-testid="crop-preview-spindle"
                        className="pointer-events-none absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[rgba(246,241,232,0.4)] bg-[#11100e]"
                      />
                    </>
                  ) : slot.url ? (
                    <>
                      <img
                        src={slot.url}
                        alt={`Current crop for ${slot.label}`}
                        draggable={false}
                        className="pointer-events-none h-full w-full object-cover select-none"
                      />
                      <span
                        data-testid="crop-preview-spindle"
                        className="pointer-events-none absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[rgba(246,241,232,0.4)] bg-[#11100e]"
                      />
                    </>
                  ) : (
                    <div className="flex h-full w-full items-center justify-center font-mono text-[10px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.38)]">
                      No photo
                    </div>
                  )}
                </div>
                {!sourceUrl && slot.url ? (
                  <p
                    data-testid="crop-legacy-hint"
                    className="mt-3 text-center font-mono text-[9.5px] leading-snug text-[rgba(246,241,232,0.62)]"
                  >
                    Current crop · pick original photo below to re-crop
                  </p>
                ) : (
                  <p
                    data-testid="crop-numeric-readout"
                    className="mt-3 font-mono text-[10px] tabular-nums text-[rgba(246,241,232,0.68)]"
                  >
                    cx {cx.toFixed(3)} · cy {cy.toFixed(3)} · r {r.toFixed(3)}
                  </p>
                )}
              </div>

              <div className="space-y-3 rounded-[2px] border border-[rgba(246,241,232,0.12)] bg-[#0f0c09] p-3.5">
                <label className="block">
                  <div className="mb-1.5 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.65)]">
                    <span>Circle Size</span>
                    <span className="tabular-nums text-[#e6c38d]">{Math.round(r * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Circle Size"
                    min={MIN_R}
                    max={MAX_R}
                    step={0.005}
                    value={r}
                    disabled={!sourceUrl || submitting || autofitting}
                    onChange={(e) => {
                      setR(clamp(Number(e.target.value), MIN_R, MAX_R));
                      setAutofitMode(null);
                    }}
                    className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[rgba(246,241,232,0.18)] accent-[#d6a054] disabled:cursor-not-allowed disabled:opacity-45"
                  />
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!sourceUrl || submitting || autofitting}
                    onClick={() => {
                      setCx(DEFAULT_CX);
                      setCy(DEFAULT_CY);
                      setAutofitMode(null);
                    }}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-[2px] border border-[rgba(246,241,232,0.18)] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.82)] transition hover:border-[#d6a054]/60 hover:text-[#f6f1e8] disabled:opacity-45"
                  >
                    <Crosshair className="h-3 w-3" />
                    Center
                  </button>
                  <button
                    type="button"
                    disabled={!sourceUrl || submitting || autofitting}
                    onClick={() => {
                      setCx(initialCx);
                      setCy(initialCy);
                      setR(initialR);
                      setAutofitMode(null);
                    }}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-[2px] border border-[rgba(246,241,232,0.18)] px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[rgba(246,241,232,0.82)] transition hover:border-[#d6a054]/60 hover:text-[#f6f1e8] disabled:opacity-45"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                </div>
              </div>

              {llmConfigured && (
                <div
                  data-testid="crop-ai-autofit-panel"
                  className="space-y-2.5 rounded-[2px] border border-[#d6a054]/30 bg-[#0f0c09] p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.08em] text-[#e6c38d]">
                      <Sparkles className="h-3 w-3" />
                      AI Auto-Fit
                    </span>
                    {autofitResult && (
                      <span
                        data-testid="crop-autofit-model-badge"
                        className="rounded-[2px] border border-[#d6a054]/40 bg-[#14100c] px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.05em] text-[#e6c38d]"
                      >
                        {autofitResult.model_short_label}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { value: "label", label: "Center Label" },
                        { value: "disc", label: "Full Disc" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={autofitTarget === opt.value}
                        disabled={autofitting || submitting}
                        onClick={() => setAutofitTarget(opt.value)}
                        className={`rounded-[2px] border px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.06em] transition disabled:opacity-45 ${
                          autofitTarget === opt.value
                            ? "border-[#d6a054] bg-[#d6a054]/20 text-[#f6f1e8]"
                            : "border-[rgba(246,241,232,0.16)] text-[rgba(246,241,232,0.68)] hover:border-[#d6a054]/50 hover:text-[#f6f1e8]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    data-testid="crop-ai-autofit-button"
                    disabled={!sourceUrl || autofitting || submitting}
                    onClick={() => void handleAiAutofit()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-[2px] border border-[#d6a054]/60 bg-[#1b150f] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[#e6c38d] transition hover:border-[#d6a054] hover:bg-[#d6a054]/20 hover:text-[#f6f1e8] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {autofitting ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    {autofitting ? "Fitting..." : "AI Auto-Fit"}
                  </button>

                  {autofitResult && (
                    <div className="space-y-1.5 pt-0.5">
                      {autofitResult.snapped ? (
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            data-testid="crop-autofit-mode-snapped"
                            aria-pressed={autofitMode === "snapped"}
                            onClick={() => applyAutofitMode("snapped", autofitResult)}
                            className={`rounded-[2px] border px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] transition ${
                              autofitMode === "snapped"
                                ? "border-[#d6a054] bg-[#d6a054] font-semibold text-[#161310]"
                                : "border-[rgba(246,241,232,0.18)] text-[rgba(246,241,232,0.78)] hover:border-[#d6a054]/60"
                            }`}
                          >
                            Edge Snap · {Math.round(autofitResult.edge_coverage * 100)}%
                          </button>
                          <button
                            type="button"
                            data-testid="crop-autofit-mode-raw"
                            aria-pressed={autofitMode === "raw"}
                            onClick={() => applyAutofitMode("raw", autofitResult)}
                            className={`rounded-[2px] border px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] transition ${
                              autofitMode === "raw"
                                ? "border-[#d6a054] bg-[#d6a054] font-semibold text-[#161310]"
                                : "border-[rgba(246,241,232,0.18)] text-[rgba(246,241,232,0.78)] hover:border-[#d6a054]/60"
                            }`}
                          >
                            Raw AI
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          data-testid="crop-autofit-low-contrast"
                          aria-pressed={autofitMode === "raw"}
                          onClick={() => applyAutofitMode("raw", autofitResult)}
                          className={`inline-flex rounded-[2px] border px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] transition ${
                            autofitMode === "raw"
                              ? "border-[#d6a054]/70 bg-[#d6a054]/20 text-[#e6c38d]"
                              : "border-[rgba(246,241,232,0.18)] text-[rgba(246,241,232,0.72)] hover:border-[#d6a054]/60"
                          }`}
                        >
                          Raw AI (low edge contrast)
                        </button>
                      )}
                      {autofitResult.note && (
                        <p className="text-[11px] leading-snug text-[rgba(246,241,232,0.62)]">
                          {autofitResult.note}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Collapsible Discogs photo picker */}
          <div className="mt-4 rounded-[2px] border border-[rgba(246,241,232,0.12)] bg-[#0f0c09]">
            <button
              type="button"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((open) => !open)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.8)] transition hover:text-[#f6f1e8]"
            >
              <span>Choose different Discogs photo</span>
              {pickerOpen ? (
                <ChevronUp className="h-3.5 w-3.5 text-[#d6a054]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[rgba(246,241,232,0.5)]" />
              )}
            </button>
            {pickerOpen && (
              <div className="border-t border-[rgba(246,241,232,0.1)] px-3.5 py-3">
                <DiscogsArtworkPicker
                  presentation="inline"
                  releaseId={releaseId}
                  disabled={submitting}
                  selected={sourceUrl || null}
                  onSelect={handleSelectPhoto}
                  browseLabel="Browse this pressing's Discogs photos"
                  defaultOpen={!initialSource}
                />
              </div>
            )}
          </div>

          {error && (
            <p
              role="alert"
              className="mt-3 rounded-[2px] border border-[#d98276]/45 bg-[#d98276]/15 px-3 py-2 text-xs text-[#e5a49b]"
            >
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[rgba(246,241,232,0.12)] bg-[#110d0a] px-4 py-3 sm:px-5">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-[2px] border border-[rgba(246,241,232,0.2)] px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.8)] transition hover:border-[rgba(246,241,232,0.4)] hover:text-[#f6f1e8] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:opacity-45"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!sourceUrl || submitting || autofitting}
            onClick={() => void handleApply()}
            className="inline-flex items-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[#161310] transition hover:bg-[#e1ae64] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
            {submitting ? "Applying..." : "Apply Crop"}
          </button>
        </div>
      </div>
    </div>
    </OverlayHostProvider>
  );

  return typeof document !== "undefined" ? createPortal(modalNode, document.body) : modalNode;
}
