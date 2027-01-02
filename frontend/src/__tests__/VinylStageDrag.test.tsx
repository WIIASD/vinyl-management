import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cassetteStageGeometry } from "../components/CassetteShell";
import { resetStageHintSeenForTest, VinylStage, type VinylStageHandle } from "../components/VinylStage";
import { getDiscPlayingPlaybackRate } from "../lib/grooveBands";
import * as liquidSim from "../lib/liquidSim";
import {
  isNeedleDropSfxEnabled,
  NEEDLE_DROP_SFX_STORAGE_KEY,
  resetNeedleDropAudioForTest,
} from "../lib/needleDropAudio";
import type { ShowcaseListeningMoment } from "../lib/randomSpin";
import type { TrackPreviewState } from "../lib/useTrackPreviewAudio";
import {
  parseVinylPressing,
  resolveVinylPressing,
  type DiscFace,
  type DiscSideGroup,
  type VinylPressingSpec,
} from "../lib/vinylPressing";
import type { TrackItem } from "../types";

const PRESSING_3LP: VinylPressingSpec = {
  packaging: "3lp",
  size: "12in",
  shortPkg: "3LP",
  label: "3LP Trifold",
  discCount: 3,
  isBoxSet: false,
  isVinyl: true,
  hasDisc: true,
  unit: "LP",
  discs: [
    {
      label: "Crimson Smoke",
      finish: "smoke",
      base: "#8f242c",
      secondary: "#121418",
      tertiary: "#3e4552",
      labelColor: "#d4b47c",
    },
    {
      label: "Amber Swirl",
      finish: "swirl",
      base: "#c97a2c",
      secondary: "#f0b458",
      labelColor: "#c98e7c",
    },
    {
      label: "Cobalt Splatter",
      finish: "splatter",
      base: "#244a8c",
      secondary: "#628fd4",
      tertiary: "#f2ece1",
      labelColor: "#8eaec9",
    },
  ],
};

interface AnimRec {
  el: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancelled: boolean;
  cancel: ReturnType<typeof vi.fn>;
  updatePlaybackRate: ReturnType<typeof vi.fn>;
  anim: Animation;
}

class MockPointerEvent extends MouseEvent {
  pointerId: number;
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, {
      bubbles: init.bubbles ?? true,
      cancelable: init.cancelable ?? true,
      clientX: init.clientX ?? 0,
      clientY: init.clientY ?? 0,
      button: init.button ?? 0,
    });
    this.pointerId = init.pointerId ?? 0;
    this.pointerType = init.pointerType ?? "mouse";
  }
}

function sendPointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: PointerEventInit,
) {
  act(() => {
    target.dispatchEvent(new MockPointerEvent(type, init));
  });
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const PRESSING_LIQUID_1LP: VinylPressingSpec = {
  packaging: "1lp",
  size: "12in",
  shortPkg: "1LP",
  label: "1LP Jacket",
  discCount: 1,
  isBoxSet: false,
  isVinyl: true,
  hasDisc: true,
  unit: "LP",
  discs: [
    {
      label: "Clear w/ Blue Liquid",
      finish: "liquid",
      base: "#c4c9cf",
      secondary: "#2d5f94",
      tertiary: "#72a8db",
      labelColor: "#d8ccb8",
    },
  ],
};

function Harness({
  initialActive = -1,
  initialFace = "front",
  initialPlayingDiscIdx = null,
  initialPlayingDiscFace = "front",
  initialIsPlayingPreview = false,
  discSides,
  onSelectSpy,
  stageHandleRef,
  releaseId = 31049534,
  pressing = PRESSING_3LP,
  coverSrc = null,
  backCoverSrc = null,
  gatefoldSrc = null,
  gatefoldCenterSrc = null,
  gatefoldRightSrc = null,
  gatefoldPanels,
  withFlipDisc = false,
  flipDiscDisabled = false,
  innerSleeves,
  tracklist,
  preview,
  onPlayTrack,
  initialLampBacklight,
  initialMoment,
  onMomentChange,
  holdForFlight,
}: {
  initialActive?: number;
  initialFace?: DiscFace;
  initialPlayingDiscIdx?: number | null;
  initialPlayingDiscFace?: DiscFace;
  initialIsPlayingPreview?: boolean;
  discSides?: DiscSideGroup[][];
  onSelectSpy?: (idx: number) => void;
  stageHandleRef?: React.RefObject<VinylStageHandle | null>;
  releaseId?: number;
  pressing?: VinylPressingSpec;
  coverSrc?: string | null;
  backCoverSrc?: string | null;
  gatefoldSrc?: string | null;
  gatefoldCenterSrc?: string | null;
  gatefoldRightSrc?: string | null;
  gatefoldPanels?: 2 | 3;
  withFlipDisc?: boolean;
  flipDiscDisabled?: boolean;
  innerSleeves?: import("../types").InnerSleeve[];
  tracklist?: TrackItem[];
  preview?: TrackPreviewState | null;
  onPlayTrack?: (track: TrackItem, previewKey: string) => void;
  initialLampBacklight?: boolean;
  initialMoment?: ShowcaseListeningMoment | null;
  onMomentChange?: (moment: ShowcaseListeningMoment) => void;
  holdForFlight?: boolean;
}) {
  const [active, setActive] = useState(initialActive);
  const [face, setFace] = useState<DiscFace>(initialFace);
  const [playingDiscIdx, setPlayingDiscIdx] = useState<number | null>(initialPlayingDiscIdx);
  const [playingDiscFace, setPlayingDiscFace] = useState<DiscFace>(initialPlayingDiscFace);
  const [isPlayingPreview, setIsPlayingPreview] = useState(initialIsPlayingPreview);
  const heroCoverRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <button type="button" data-testid="ctrl-d0-front" onClick={() => { setActive(0); setFace("front"); }}>
        d0-front
      </button>
      <button type="button" data-testid="ctrl-d0-back" onClick={() => { setActive(0); setFace("back"); }}>
        d0-back
      </button>
      <button type="button" data-testid="ctrl-d1-front" onClick={() => { setActive(1); setFace("front"); }}>
        d1-front
      </button>
      <button type="button" data-testid="ctrl-d1-back" onClick={() => { setActive(1); setFace("back"); }}>
        d1-back
      </button>
      <button type="button" data-testid="ctrl-d2-front" onClick={() => { setActive(2); setFace("front"); }}>
        d2-front
      </button>
      <button
        type="button"
        data-testid="ctrl-play-d0-back"
        onClick={() => {
          setPlayingDiscIdx(0);
          setPlayingDiscFace("back");
          setIsPlayingPreview(true);
        }}
      >
        play-d0-back
      </button>
      <button
        type="button"
        data-testid="ctrl-pause"
        onClick={() => setIsPlayingPreview(false)}
      >
        pause
      </button>
      <button
        type="button"
        data-testid="ctrl-end"
        onClick={() => {
          setPlayingDiscIdx(null);
          setPlayingDiscFace("front");
          setIsPlayingPreview(false);
        }}
      >
        end
      </button>
      <button type="button" data-testid="ctrl-close" onClick={() => { setActive(-1); setFace("front"); }}>
        close
      </button>
      <VinylStage
        ref={stageHandleRef as React.RefObject<VinylStageHandle>}
        releaseId={releaseId}
        title="Test 3LP"
        coverSrc={coverSrc}
        backCoverSrc={backCoverSrc}
        gatefoldSrc={gatefoldSrc}
        gatefoldCenterSrc={gatefoldCenterSrc}
        gatefoldRightSrc={gatefoldRightSrc}
        gatefoldPanels={gatefoldPanels}
        innerSleeves={innerSleeves}
        pressing={pressing}
        activeDiscIdx={active}
        activeDiscFace={face}
        playingDiscIdx={playingDiscIdx}
        playingDiscFace={playingDiscFace}
        isPlayingPreview={isPlayingPreview}
        discSides={discSides}
        tracklist={tracklist}
        preview={preview}
        onPlayTrack={onPlayTrack}
        onSelectDisc={(next) => {
          onSelectSpy?.(next);
          setActive(next);
          if (next === -1) setFace("front");
        }}
        onFlipDisc={
          withFlipDisc ? () => setFace((cur) => (cur === "front" ? "back" : "front")) : undefined
        }
        flipDiscDisabled={flipDiscDisabled}
        initialLampBacklight={initialLampBacklight}
        initialMoment={initialMoment}
        onMomentChange={onMomentChange}
        holdForFlight={holdForFlight}
        heroCoverRef={heroCoverRef}
      />
    </>
  );
}

describe("VinylStage drag pull-out", () => {
  let origAnimate: typeof Element.prototype.animate;
  let origGetAnimations: typeof Element.prototype.getAnimations;
  let animRecords: AnimRec[];
  let activeByEl: WeakMap<Element, AnimRec[]>;
  let rectSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    resetStageHintSeenForTest();
    animRecords = [];
    activeByEl = new WeakMap();
    origAnimate = Element.prototype.animate;
    origGetAnimations = Element.prototype.getAnimations;

    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains("sleeve-stage")) return 452;
        if (this.classList.contains("vinyl-disc")) return 228;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains("sleeve-stage")) return 246;
        if (this.classList.contains("vinyl-disc")) return 228;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetLeft", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains("vinyl-disc")) return 16;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains("vinyl-disc")) return 9;
        return 0;
      },
    });

    rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("sleeve-stage")) {
          return makeRect(100, 120, 452, 246);
        }
        if (this.classList.contains("hero-cover")) {
          return makeRect(100, 120, 232, 232);
        }
        if (this.classList.contains("vinyl-disc")) {
          const idx = Number(this.getAttribute("data-disc-idx") || "0");
          const isFront = this.classList.contains("is-front") || this.style.zIndex === "30";
          const xOff = isFront ? 108 : [92, 150, 208][idx] ?? 120;
          const yOff = isFront ? -8 : 0;
          const size = isFront ? 228 * 1.09 : 228;
          const left = 100 + 16 + xOff + (228 - size) / 2;
          const top = 120 + 9 + yOff + (228 - size) / 2;
          return makeRect(left, top, size, size);
        }
        return makeRect(0, 0, 0, 0);
      });

    Element.prototype.getAnimations = function (this: Element) {
      const existing = (activeByEl.get(this) ?? []).filter((r) => !r.cancelled).map((r) => r.anim);
      if (existing.length === 0 && this.classList.contains("disc-rotor")) {
        const updatePlaybackRate = vi.fn();
        const rec: AnimRec = {
          el: this,
          keyframes: [],
          options: {},
          cancelled: false,
          cancel: vi.fn(),
          updatePlaybackRate,
          anim: {
            finished: Promise.resolve({} as Animation),
            cancel: vi.fn(),
            finish: vi.fn(),
            play: vi.fn(),
            pause: vi.fn(),
            updatePlaybackRate,
            playbackRate: 1,
            currentTime: 0,
            onfinish: null,
            oncancel: null,
          } as unknown as Animation,
        };
        updatePlaybackRate.mockImplementation((r: number) => {
          (rec.anim as unknown as { playbackRate: number }).playbackRate = r;
        });
        activeByEl.set(this, [rec]);
        return [rec.anim];
      }
      return existing;
    };
    Element.prototype.animate = vi.fn(function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ): Animation {
      const updatePlaybackRate = vi.fn();
      const rec: AnimRec = {
        el: this,
        keyframes: Array.isArray(keyframes) ? keyframes : [],
        options: typeof options === "number" ? { duration: options } : (options ?? {}),
        cancelled: false,
        cancel: vi.fn(),
        updatePlaybackRate,
        anim: {} as Animation,
      };
      rec.cancel.mockImplementation(() => {
        rec.cancelled = true;
      });
      rec.anim = {
        finished: Promise.resolve({} as Animation),
        cancel: rec.cancel,
        finish: vi.fn(),
        play: vi.fn(),
        pause: vi.fn(),
        updatePlaybackRate,
        playbackRate: 1,
        currentTime: 0,
        onfinish: null,
        oncancel: null,
      } as unknown as Animation;
      animRecords.push(rec);
      const list = activeByEl.get(this) ?? [];
      list.push(rec);
      activeByEl.set(this, list);
      return rec.anim;
    });
  });

  afterEach(() => {
    cleanup();
    Element.prototype.animate = origAnimate;
    Element.prototype.getAnimations = origGetAnimations;
    rectSpy.mockRestore();
    document.body.classList.remove("is-vinyl-dragging");
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function finishFanOut() {
    const fanAnims = animRecords.filter(
      (r) => r.el.hasAttribute("data-disc-idx") && r.keyframes.some((k) => "transform" in k),
    );
    act(() => {
      fanAnims.forEach((rec) => rec.anim.onfinish?.({} as AnimationPlaybackEvent));
    });
  }

  it("shows updated readout inviting click or drag and preserves short click selection", () => {
    const onSelect = vi.fn();
    const { container } = render(<Harness onSelectSpy={onSelect} />);
    finishFanOut();

    expect(screen.getByText(/Click or drag any disc out to inspect/i)).toBeInTheDocument();

    const hit0 = container.querySelector('[data-disc-idx="0"] .disc-hit')!;
    sendPointer(hit0, "pointerdown", { pointerId: 1, pointerType: "mouse", button: 0, clientX: 280, clientY: 240 });
    sendPointer(window, "pointermove", { pointerId: 1, pointerType: "mouse", clientX: 284, clientY: 242 });
    sendPointer(window, "pointerup", { pointerId: 1, pointerType: "mouse", clientX: 284, clientY: 242 });
    fireEvent.click(hit0);

    expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(0);
  });

  it("ignores non-primary mouse buttons when starting drag", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const hit1 = container.querySelector('[data-disc-idx="1"] .disc-hit')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    sendPointer(hit1, "pointerdown", { pointerId: 2, pointerType: "mouse", button: 2, clientX: 300, clientY: 240 });
    sendPointer(window, "pointermove", { pointerId: 2, pointerType: "mouse", clientX: 460, clientY: 240 });

    expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();
    expect(disc1.classList.contains("is-dragging")).toBe(false);
    sendPointer(window, "pointerup", { pointerId: 2, pointerType: "mouse", clientX: 460, clientY: 240 });
  });

  it("Phase A (< 28px pull) slides in-stage disc behind cover and springs back without selecting", () => {
    const onSelect = vi.fn();
    const { container } = render(<Harness onSelectSpy={onSelect} />);
    finishFanOut();

    const hit1 = container.querySelector('[data-disc-idx="1"] .disc-hit')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const cover = screen.getByTestId("release-hero-cover");

    sendPointer(hit1, "pointerdown", { pointerId: 3, pointerType: "mouse", button: 0, clientX: 320, clientY: 240 });
    sendPointer(window, "pointermove", { pointerId: 3, pointerType: "mouse", clientX: 340, clientY: 244 });

    expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();
    expect(disc1.classList.contains("is-dragging")).toBe(true);
    expect(disc1.style.zIndex).toBe("13");
    expect(disc1.style.transform).toContain("translateX(170px)");
    expect(cover.style.transform).toContain("translateX(-");

    const springStartCount = animRecords.length;
    sendPointer(window, "pointerup", { pointerId: 3, pointerType: "mouse", clientX: 340, clientY: 244 });
    // Trailing click after drag must be suppressed
    fireEvent.click(hit1);

    expect(onSelect).not.toHaveBeenCalled();
    expect(disc1.classList.contains("is-dragging")).toBe(false);
    expect(document.body.classList.contains("is-vinyl-dragging")).toBe(false);

    const springAnims = animRecords.slice(springStartCount);
    const discSpring = springAnims.find((r) => r.el === disc1);
    expect(discSpring).toBeDefined();
    expect(discSpring!.keyframes[1].transform).toBe("translateX(150px) translateY(0px) rotate(0deg) scale(1)");
  });

  it("Phase B (>= 28px pull) mounts document.body portal with identical pattern seed, follows pointer, and springs to front on release", () => {
    const onSelect = vi.fn();
    const { container } = render(<Harness onSelectSpy={onSelect} />);
    finishFanOut();

    const hit2 = container.querySelector('[data-disc-idx="2"] .disc-hit')!;
    const disc2 = container.querySelector<HTMLElement>('[data-disc-idx="2"]')!;
    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;

    sendPointer(hit2, "pointerdown", { pointerId: 4, pointerType: "mouse", button: 0, clientX: 430, clientY: 240 });
    sendPointer(window, "pointermove", { pointerId: 4, pointerType: "mouse", clientX: 490, clientY: 240 });

    const portal = screen.getByTestId("vinyl-drag-portal");
    expect(portal.parentElement).toBe(document.body);
    expect(portal.style.width).toBe("228px");
    expect(disc2.style.visibility).toBe("hidden");
    expect(disc0.classList.contains("is-dimmed")).toBe(false);
    expect(portal.innerHTML).toContain('id="vd-310495342drag-f-clip"');
    expect(portal.querySelector("svg")?.getAttribute("data-finish")).toBe("splatter");

    // Drag across screen over tracklist column (past 180ms smooth sleeve->lifted ramp)
    const nowStart = performance.now();
    const perfNowSpy = vi.spyOn(performance, "now").mockReturnValue(nowStart + 250);
    try {
      sendPointer(window, "pointermove", { pointerId: 4, pointerType: "mouse", clientX: 980, clientY: 420 });
    } finally {
      perfNowSpy.mockRestore();
    }
    expect(portal.style.transform).toContain("scale(1.09)");
    expect(portal.style.transform).toContain("rotate(10.00deg)");

    // Release far away -> calls onSelectDisc(2) once and animates portal transform + shadow to front coords
    const releaseAnimStart = animRecords.length;
    sendPointer(window, "pointerup", { pointerId: 4, pointerType: "mouse", clientX: 980, clientY: 420 });
    fireEvent.click(hit2);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(2);
    // Target disc is pre-warmed with transition: none while still hidden so handoff has zero shadow flash
    expect(disc2.style.transition).toBe("none");
    expect(disc2.style.visibility).toBe("hidden");

    const portalLand = animRecords.slice(releaseAnimStart).find((r) => r.el === portal);
    expect(portalLand).toBeDefined();
    // Target center: stageLeft(100) + baseLeft(16) + 114 + frontX(108) = 338 -> left = 338 - 114 = 224
    // Target centerY: stageTop(120) + baseTop(9) + 114 - 8 = 235 -> top = 235 - 114 = 121
    expect(portalLand!.keyframes[1].transform).toBe("translate3d(224.00px, 121.00px, 0) scale(1.09) rotate(0.00deg)");
    expect(portalLand!.keyframes[1].filter).toBe("drop-shadow(0px 24px 36px rgba(0, 0, 0, 0.74))");

    // Disc 2 click-arc did NOT re-run
    const disc2ClickArc = animRecords.slice(releaseAnimStart).find((r) => r.el === disc2);
    expect(disc2ClickArc).toBeUndefined();

    // Commit landing
    act(() => {
      portalLand!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });

    // Portal is hidden synchronously before cancel to avoid flashing lifted shadow
    expect(portal.style.visibility).toBe("hidden");
    expect(portalLand!.cancel).toHaveBeenCalled();
    expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();
    expect(disc2.style.visibility).toBe("");
    expect(disc2.style.zIndex).toBe("30");
    expect(disc2.classList.contains("is-front")).toBe(true);
    expect(disc2.classList.contains("is-fanned")).toBe(true);
    expect(disc2.classList.contains("is-focused")).toBe(true);
    expect(disc2.style.transform).toBe("translateX(108px) translateY(-8px) rotate(0deg) scale(1.09)");
    expect(disc0.classList.contains("is-dimmed")).toBe(false);
  });

  it("dragging an already-front disc over cover/left snaps back to front without closing", () => {
    const onSelect = vi.fn();
    const { container } = render(<Harness onSelectSpy={onSelect} />);
    finishFanOut();

    // Click swatch to bring LP 1 to front
    fireEvent.click(container.querySelector('[data-swatch-idx="0"]')!);
    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const pullAnims = animRecords.filter((r) => r.el === disc0 && !r.cancelled);
    act(() => {
      pullAnims[pullAnims.length - 1].anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(disc0.classList.contains("is-front")).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(1);
    onSelect.mockClear();

    const hit0 = container.querySelector('[data-disc-idx="0"] .disc-hit')!;
    sendPointer(hit0, "pointerdown", { pointerId: 5, pointerType: "mouse", button: 0, clientX: 330, clientY: 235 });
    // Just 14px left drag (> 8px, < 28px) enters Phase B portal immediately for front disc
    sendPointer(window, "pointermove", { pointerId: 5, pointerType: "mouse", clientX: 316, clientY: 235 });

    const portal = screen.getByTestId("vinyl-drag-portal");
    expect(portal).toBeInTheDocument();
    expect(disc0.style.visibility).toBe("hidden");

    const releaseStart = animRecords.length;
    // Release over the cover / left side (<= rightReturnThreshold 374) -> stays in front
    sendPointer(window, "pointerup", { pointerId: 5, pointerType: "mouse", clientX: 210, clientY: 260 });
    fireEvent.click(hit0);
    expect(onSelect).not.toHaveBeenCalled();

    const portalLand = animRecords.slice(releaseStart).find((r) => r.el === portal);
    expect(portalLand).toBeDefined();
    expect(portalLand!.keyframes[1].filter).toBe("drop-shadow(0px 24px 36px rgba(0, 0, 0, 0.74))");
    act(() => {
      portalLand!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });

    expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();
    expect(disc0.style.visibility).toBe("");
    expect(disc0.style.zIndex).toBe("30");
    expect(disc0.classList.contains("is-front")).toBe(true);
  });

  it("dragging an already-front disc onto the right side of the album returns it inside the sleeve", () => {
    const onSelect = vi.fn();
    const { container } = render(<Harness onSelectSpy={onSelect} />);
    finishFanOut();

    // Bring LP 2 (middle disc) to front
    fireEvent.click(container.querySelector('[data-swatch-idx="1"]')!);
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const cover = screen.getByTestId("release-hero-cover");
    const pullAnims = animRecords.filter((r) => r.el === disc1 && !r.cancelled);
    act(() => {
      pullAnims[pullAnims.length - 1].anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(disc1.classList.contains("is-front")).toBe(true);
    onSelect.mockClear();

    const hit1 = container.querySelector('[data-disc-idx="1"] .disc-hit')!;
    sendPointer(hit1, "pointerdown", { pointerId: 8, pointerType: "mouse", button: 0, clientX: 338, clientY: 235 });
    // Drag past rightReturnThreshold (374) -> sleeve subtly opens to invite tuck-back
    sendPointer(window, "pointermove", { pointerId: 8, pointerType: "mouse", clientX: 520, clientY: 250 });

    const portal = screen.getByTestId("vinyl-drag-portal");
    expect(cover.style.transform).toContain("translateX(-");

    const releaseStart = animRecords.length;
    sendPointer(window, "pointerup", { pointerId: 8, pointerType: "mouse", clientX: 520, clientY: 250 });
    fireEvent.click(hit1);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(-1);

    // Beat 1 animates portal to right-side apex with resting shadow
    const beat1Anim = animRecords.slice(releaseStart).find((r) => r.el === portal);
    expect(beat1Anim).toBeDefined();
    expect(beat1Anim!.keyframes[1].filter).toBe("drop-shadow(8px 6px 14px rgba(0, 0, 0, 0.58))");

    // Blocking disc 0 stays opaque and tucks back
    expect(disc0.classList.contains("is-dimmed")).toBe(false);
    expect(disc1.style.zIndex).toBe("13");

    // Complete Beat 1 -> atomic swap at apex & Beat 2 slide back into fanned slot
    const beat2Start = animRecords.length;
    act(() => {
      beat1Anim!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });

    expect(portal.style.visibility).toBe("hidden");
    expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();
    expect(disc1.style.visibility).toBe("");
    expect(disc1.classList.contains("is-front")).toBe(false);
    expect(disc1.classList.contains("is-fanned")).toBe(true);

    const beat2Anim = animRecords.slice(beat2Start).find((r) => r.el === disc1);
    expect(beat2Anim).toBeDefined();
    expect(Number(beat2Anim!.options.duration)).toBeGreaterThanOrEqual(380);
    expect(beat2Anim!.options.duration).toBe(420);
    expect(beat2Anim!.keyframes[1].transform).toBe("translateX(150px) translateY(0px) rotate(0deg) scale(1)");
    act(() => {
      beat2Anim!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(disc1.style.transform).toBe("translateX(150px) translateY(0px) rotate(0deg) scale(1)");
    expect(disc1.style.zIndex).toBe("13");
  });

  it("supports Android-safe multi-directional vertical touch drag with capture on .sleeve-stage and immediate touchmove slop lock", () => {
    const onSelect = vi.fn();
    const { container } = render(<Harness onSelectSpy={onSelect} />);
    finishFanOut();

    const stage = container.querySelector<HTMLElement>(".sleeve-stage")!;
    const hit1 = container.querySelector<SVGCircleElement>('[data-disc-idx="1"] .disc-hit')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const stageCaptureSpy = vi.fn();
    const stageReleaseSpy = vi.fn();
    const divCaptureSpy = vi.fn();
    const divReleaseSpy = vi.fn();
    const svgCaptureSpy = vi.fn();
    stage.setPointerCapture = stageCaptureSpy;
    stage.releasePointerCapture = stageReleaseSpy;
    disc1.setPointerCapture = divCaptureSpy;
    disc1.releasePointerCapture = divReleaseSpy;
    (hit1 as unknown as { setPointerCapture: typeof vi.fn }).setPointerCapture = svgCaptureSpy;

    sendPointer(hit1, "pointerdown", { pointerId: 6, pointerType: "touch", button: 0, clientX: 320, clientY: 240 });

    // Small <= 3px tap wobble stays cancel-free; > 3px vertical touchmove immediately prevents native scroll even while pending
    const tinyTouch = new Event("touchmove", { cancelable: true });
    Object.defineProperty(tinyTouch, "touches", { value: [{ clientX: 320, clientY: 242 }] });
    act(() => {
      window.dispatchEvent(tinyTouch);
    });
    expect(tinyTouch.defaultPrevented).toBe(false);

    const earlyVerticalTouch = new Event("touchmove", { cancelable: true });
    Object.defineProperty(earlyVerticalTouch, "touches", { value: [{ clientX: 320, clientY: 246 }] });
    act(() => {
      window.dispatchEvent(earlyVerticalTouch);
    });
    expect(earlyVerticalTouch.defaultPrevented).toBe(true);

    sendPointer(window, "pointermove", { pointerId: 6, pointerType: "touch", clientX: 320, clientY: 262 });
    // Pure vertical touch drag enters Phase A pull instead of aborting on mobile
    expect(disc1.classList.contains("is-dragging")).toBe(true);
    expect(document.body.classList.contains("is-vinyl-dragging")).toBe(true);
    expect(stageCaptureSpy).toHaveBeenCalledWith(6);
    expect(divCaptureSpy).not.toHaveBeenCalled();
    expect(svgCaptureSpy).not.toHaveBeenCalled();

    // Belt-and-suspenders passive:false touchmove listener cancels native scroll during active touch drag
    const touchMoveEv = new Event("touchmove", { cancelable: true });
    act(() => {
      window.dispatchEvent(touchMoveEv);
    });
    expect(touchMoveEv.defaultPrevented).toBe(true);

    sendPointer(window, "pointermove", { pointerId: 6, pointerType: "touch", clientX: 320, clientY: 300 });
    expect(screen.getByTestId("vinyl-drag-portal")).toBeInTheDocument();

    sendPointer(window, "pointerup", { pointerId: 6, pointerType: "touch", clientX: 320, clientY: 300 });
    expect(stageReleaseSpy).toHaveBeenCalledWith(6);
    expect(divReleaseSpy).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(1);

    // After pointerup, touchmove listener is detached
    const afterEv = new Event("touchmove", { cancelable: true });
    Object.defineProperty(afterEv, "touches", { value: [{ clientX: 320, clientY: 320 }] });
    act(() => {
      window.dispatchEvent(afterEv);
    });
    expect(afterEv.defaultPrevented).toBe(false);
  });

  it("pushes inertial motion impulses to liquidSim during drag and hover brush", () => {
    const pushSpy = vi.spyOn(liquidSim, "pushLiquidMotion").mockImplementation(() => {});
    const { container } = render(
      <Harness releaseId={778899} pressing={PRESSING_LIQUID_1LP} />,
    );
    finishFanOut();

    const hit0 = container.querySelector<SVGCircleElement>('[data-disc-idx="0"] .disc-hit')!;
    // Resting hover brush
    sendPointer(hit0, "pointermove", { pointerId: 10, pointerType: "mouse", clientX: 250, clientY: 220 });
    vi.advanceTimersByTime(32);
    sendPointer(hit0, "pointermove", { pointerId: 10, pointerType: "mouse", clientX: 290, clientY: 226 });
    expect(pushSpy).toHaveBeenCalledWith(
      "778899-0",
      expect.objectContaining({ discAccelX: expect.any(Number), kickX: expect.any(Number) }),
    );

    pushSpy.mockClear();
    // Drag across screen -> emits inertial impulses with tilt
    sendPointer(hit0, "pointerdown", { pointerId: 11, pointerType: "mouse", button: 0, clientX: 260, clientY: 220 });
    vi.advanceTimersByTime(20);
    sendPointer(window, "pointermove", { pointerId: 11, pointerType: "mouse", clientX: 280, clientY: 224 });
    vi.advanceTimersByTime(20);
    sendPointer(window, "pointermove", { pointerId: 11, pointerType: "mouse", clientX: 430, clientY: 250 });
    expect(pushSpy).toHaveBeenCalledWith(
      "778899-0",
      expect.objectContaining({
        discAccelX: expect.any(Number),
        discAccelY: expect.any(Number),
        tiltDeg: expect.any(Number),
      }),
    );

    sendPointer(window, "pointerup", { pointerId: 11, pointerType: "mouse", clientX: 430, clientY: 250 });
    expect(pushSpy).toHaveBeenLastCalledWith(
      "778899-0",
      expect.objectContaining({ tiltDeg: 0, kickX: expect.any(Number) }),
    );
  });

  it("calms click return Beat 2 duration to >= 380ms", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    fireEvent.click(container.querySelector('[data-swatch-idx="0"]')!);
    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const pullAnims = animRecords.filter((r) => r.el === disc0 && !r.cancelled);
    act(() => {
      pullAnims[pullAnims.length - 1].anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(disc0.classList.contains("is-front")).toBe(true);

    const returnStart = animRecords.length;
    fireEvent.click(container.querySelector('[data-swatch-idx="0"]')!);
    const beat1 = animRecords.slice(returnStart).find((r) => r.el === disc0);
    expect(beat1).toBeDefined();
    const beat2Start = animRecords.length;
    act(() => {
      beat1!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    const beat2 = animRecords.slice(beat2Start).find((r) => r.el === disc0);
    expect(beat2).toBeDefined();
    expect(Number(beat2!.options.duration)).toBeGreaterThanOrEqual(380);
  });

  it("retractDiscs cleanly aborts an active drag portal and restores in-stage disc visibility", async () => {
    const handleRef = createRef<VinylStageHandle | null>();
    const { container } = render(<Harness stageHandleRef={handleRef} />);
    finishFanOut();

    const hit1 = container.querySelector('[data-disc-idx="1"] .disc-hit')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;

    sendPointer(hit1, "pointerdown", { pointerId: 7, pointerType: "mouse", button: 0, clientX: 350, clientY: 240 });
    sendPointer(window, "pointermove", { pointerId: 7, pointerType: "mouse", clientX: 600, clientY: 320 });
    expect(screen.getByTestId("vinyl-drag-portal")).toBeInTheDocument();
    expect(disc1.style.visibility).toBe("hidden");

    await act(async () => {
      const promise = handleRef.current!.retractDiscs();
      vi.advanceTimersByTime(400);
      await promise;
    });

    expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();
    expect(document.body.classList.contains("is-vinyl-dragging")).toBe(false);
    expect(disc1.classList.contains("is-dragging")).toBe(false);
    expect(disc1.style.visibility).toBe("hidden"); // retracted back into sleeve
    expect(disc1.style.opacity).toBe("0");
  });

  it("flips one unmirrored SVG on a shared timeline without collapsing the disc at the swap", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const flipper0 = disc0.querySelector<HTMLElement>(".vinyl-disc-flipper")!;
    const flipper1 = disc1.querySelector<HTMLElement>(".vinyl-disc-flipper")!;

    // Single-face DOM: exactly 1 disc surface & 1 HTML rotor per disc and zero dual-face classes
    expect(container.querySelectorAll(".vinyl-disc-face-front")).toHaveLength(0);
    expect(container.querySelectorAll(".vinyl-disc-face-back")).toHaveLength(0);
    expect(flipper0.querySelectorAll(".vinyl-disc-surface")).toHaveLength(1);
    expect(flipper1.querySelectorAll(".vinyl-disc-surface")).toHaveLength(1);
    expect(flipper0.querySelectorAll("svg[data-finish]")).toHaveLength(1);
    expect(flipper1.querySelectorAll("svg[data-finish]")).toHaveLength(1);
    expect(flipper0.querySelector(".disc-rotor")?.tagName).toBe("DIV");
    expect(flipper1.querySelector(".disc-rotor")?.tagName).toBe("DIV");
    expect(flipper0.querySelectorAll("svg .disc-rotor")).toHaveLength(0);
    expect(flipper1.querySelectorAll("svg .disc-rotor")).toHaveLength(0);
    expect(flipper0.textContent).toContain("SIDE A");
    expect(flipper1.textContent).toContain("SIDE C");
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");

    const finishFlip = (el: Element, expectedDir: 1 | -1) => {
      const p1List = animRecords.filter((r) => r.el === el && !r.cancelled);
      const p1 = p1List[p1List.length - 1];
      expect(p1).toBeDefined();
      expect(p1.options.duration).toBe(410);
      expect(p1.options.easing).toBe("cubic-bezier(0.42, 0, 1, 1)");
      expect(p1.keyframes[0].transform).toBe("rotateY(0deg) scale(1)");
      expect(p1.keyframes[1].transform).toBe(`rotateY(${expectedDir * 89}deg) scale(1.03)`);
      const flipStart = 123.5;
      p1.anim.startTime = flipStart;
      let p1CancelledAfterP2 = false;
      const animateCountBeforeSwap = animRecords.length;
      p1.cancel.mockImplementation(() => {
        p1.cancelled = true;
        // Keep the flipper transformed throughout the handoff.
        p1CancelledAfterP2 = animRecords.slice(animateCountBeforeSwap).some((r) => r.el === el);
      });
      act(() => {
        p1.anim.onfinish?.({} as AnimationPlaybackEvent);
      });
      expect(p1CancelledAfterP2).toBe(true);
      const p2List = animRecords.filter((r) => r.el === el && !r.cancelled);
      const p2 = p2List[p2List.length - 1];
      expect(p2).toBeDefined();
      // A late finish callback must not replay the edge-on frame on a fresh clock.
      expect(p2.anim.startTime).toBe(flipStart + 410);
      expect(p2.options.duration).toBe(410);
      expect(p2.options.easing).toBe("cubic-bezier(0, 0, 0.58, 1)");
      expect(p2.keyframes[0].transform).toBe(`rotateY(${-expectedDir * 89}deg) scale(1.03)`);
      expect(p2.keyframes[1].transform).toBe("rotateY(0deg) scale(1)");
      act(() => {
        p2.anim.onfinish?.({} as AnimationPlaybackEvent);
      });
      expect((el as HTMLElement).style.transform).toBe("");
    };

    // Pull disc 0 out directly to back face -> waits 420ms before Phase 1 flip
    const beforePullCount = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");
    expect(flipper0.textContent).toContain("SIDE A");
    expect(animRecords.slice(beforePullCount).filter((r) => r.el === flipper0)).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(419);
    });
    expect(animRecords.slice(beforePullCount).filter((r) => r.el === flipper0)).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(animRecords.slice(beforePullCount).filter((r) => r.el === flipper0)).toHaveLength(1);
    finishFlip(flipper0, 1);

    expect(flipper0.getAttribute("data-disc-face")).toBe("back");
    expect(flipper0.classList.contains("is-flipped")).toBe(true);
    expect(flipper0.textContent).toContain("SIDE B");
    expect(flipper0.textContent).not.toContain("SIDE A");
    expect(flipper0.style.transform).toBe("");

    // Same disc already in foreground: back -> front starts immediately (0ms, dir = -1)
    const beforeFront = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    expect(animRecords.slice(beforeFront).filter((r) => r.el === flipper0)).toHaveLength(1);
    finishFlip(flipper0, -1);
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");
    expect(flipper0.classList.contains("is-flipped")).toBe(false);
    expect(flipper0.textContent).toContain("SIDE A");

    // Same disc already in foreground: front -> back starts immediately (0ms, dir = +1)
    const beforeBack = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    expect(animRecords.slice(beforeBack).filter((r) => r.el === flipper0)).toHaveLength(1);
    finishFlip(flipper0, 1);
    expect(flipper0.getAttribute("data-disc-face")).toBe("back");
    expect(flipper0.textContent).toContain("SIDE B");

    // Dragging a flipped disc preserves back face and seed in drag portal
    const backHit0 = flipper0.querySelector(".disc-hit")!;
    sendPointer(backHit0, "pointerdown", { pointerId: 12, pointerType: "mouse", button: 0, clientX: 330, clientY: 235 });
    sendPointer(window, "pointermove", { pointerId: 12, pointerType: "mouse", clientX: 270, clientY: 235 });
    const portal = screen.getByTestId("vinyl-drag-portal");
    expect(portal.textContent).toContain("SIDE B");
    expect(portal.querySelector('[data-face-badge="back"]')).not.toBeNull();
    expect(portal.innerHTML).toContain('id="vd-310495340drag-f-clip"');
    sendPointer(window, "pointerup", { pointerId: 12, pointerType: "mouse", clientX: 290, clientY: 235 });

    // Switching from disc 0 (idle back) to disc 1 (back) silently resets disc 0 with zero flip anim and delays disc 1 by 420ms
    const beforeSwitch = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d1-back"));
    expect(animRecords.slice(beforeSwitch).filter((r) => r.el === flipper0)).toHaveLength(0);
    expect(animRecords.slice(beforeSwitch).filter((r) => r.el === flipper1)).toHaveLength(0);
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");

    act(() => {
      vi.advanceTimersByTime(420);
    });
    finishFlip(flipper1, 1);
    expect(flipper1.getAttribute("data-disc-face")).toBe("back");
    expect(flipper1.textContent).toContain("SIDE D");

    // Put back while idle silently resets disc 1 to front with zero flip animation
    const beforeClose = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-close"));
    expect(animRecords.slice(beforeClose).filter((r) => r.el === flipper1)).toHaveLength(0);
    expect(flipper1.getAttribute("data-disc-face")).toBe("front");
    expect(flipper1.classList.contains("is-flipped")).toBe(false);

    // Pending flip timer is cancelled if closed early
    const beforeEarly = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    fireEvent.click(screen.getByTestId("ctrl-close"));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(animRecords.slice(beforeEarly).filter((r) => r.el === flipper0)).toHaveLength(0);
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");
  });

  it("smoothly unwinds or reverses disc flips when interrupted mid-Phase-1, mid-Phase-2, or mid-unwind", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const flipper0 = disc0.querySelector<HTMLElement>(".vinyl-disc-flipper")!;

    // Pull disc 0 out to front face first
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    act(() => {
      vi.advanceTimersByTime(420);
    });

    const parseDeg = (tf: string | undefined) => {
      const m = /rotateY\((-?[\d.]+)deg\)/.exec(String(tf ?? ""));
      return m ? Number(m[1]) : 0;
    };

    // 1. Mid-Phase-1 reversal (shown === target): unwinds from live positive angle back to 0deg without swapping to Side B
    const beforeP1 = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    const p1 = animRecords.slice(beforeP1).filter((r) => r.el === flipper0)[0];
    expect(p1).toBeDefined();
    p1.anim.currentTime = 205;
    let p1CancelledAfterUnwind = false;
    const beforeUnwind = animRecords.length;
    p1.cancel.mockImplementation(() => {
      p1.cancelled = true;
      p1CancelledAfterUnwind = animRecords.slice(beforeUnwind).some((r) => r.el === flipper0);
    });

    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    expect(p1CancelledAfterUnwind).toBe(true);
    const unwind = animRecords.slice(beforeUnwind).filter((r) => r.el === flipper0)[0];
    expect(unwind).toBeDefined();
    const unwindFromDeg = parseDeg(unwind.keyframes[0].transform as string);
    expect(unwindFromDeg).toBeGreaterThan(10);
    expect(unwindFromDeg).toBeLessThan(89);
    expect(unwind.keyframes[1].transform).toBe("rotateY(0deg) scale(1)");
    expect(unwind.options.easing).toBe("cubic-bezier(0, 0, 0.58, 1)");
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");
    expect(flipper0.textContent).toContain("SIDE A");

    // 3. Triple-click mid-unwind resumption: resumes smoothly toward +89deg from live unwind angle
    unwind.anim.currentTime = 60;
    let unwindCancelledAfterResume = false;
    const beforeResume = animRecords.length;
    unwind.cancel.mockImplementation(() => {
      unwind.cancelled = true;
      unwindCancelledAfterResume = animRecords.slice(beforeResume).some((r) => r.el === flipper0);
    });
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    expect(unwindCancelledAfterResume).toBe(true);
    const resumeP1 = animRecords.slice(beforeResume).filter((r) => r.el === flipper0)[0];
    expect(resumeP1).toBeDefined();
    const resumeFromDeg = parseDeg(resumeP1.keyframes[0].transform as string);
    expect(resumeFromDeg).toBeGreaterThan(0.5);
    expect(resumeFromDeg).toBeLessThan(unwindFromDeg);
    expect(resumeP1.keyframes[1].transform).toBe("rotateY(89deg) scale(1.03)");
    expect(Number(resumeP1.options.duration)).toBeLessThan(410);

    // Complete resumed Phase 1 -> now showing Side B in Phase 2 (-89deg -> 0deg)
    const beforeP2 = animRecords.length;
    act(() => {
      resumeP1.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    const p2 = animRecords.slice(beforeP2).filter((r) => r.el === flipper0)[0];
    expect(p2).toBeDefined();
    expect(flipper0.getAttribute("data-disc-face")).toBe("back");
    expect(flipper0.textContent).toContain("SIDE B");

    // 2. Mid-Phase-2 reversal (shown !== target): reverses from live negative angle toward -89deg
    p2.anim.currentTime = 150;
    let p2CancelledAfterRev = false;
    const beforeRev = animRecords.length;
    p2.cancel.mockImplementation(() => {
      p2.cancelled = true;
      p2CancelledAfterRev = animRecords.slice(beforeRev).some((r) => r.el === flipper0);
    });
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    expect(p2CancelledAfterRev).toBe(true);
    const revP1 = animRecords.slice(beforeRev).filter((r) => r.el === flipper0)[0];
    expect(revP1).toBeDefined();
    const revFromDeg = parseDeg(revP1.keyframes[0].transform as string);
    expect(revFromDeg).toBeLessThan(-10);
    expect(revFromDeg).toBeGreaterThan(-89);
    expect(revP1.keyframes[1].transform).toBe("rotateY(-89deg) scale(1.03)");
    expect(Number(revP1.options.duration)).toBeLessThan(410);

    const beforeFinalP2 = animRecords.length;
    act(() => {
      revP1.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    const finalP2 = animRecords.slice(beforeFinalP2).filter((r) => r.el === flipper0)[0];
    expect(finalP2).toBeDefined();
    expect(finalP2.keyframes[0].transform).toBe("rotateY(89deg) scale(1.03)");
    expect(finalP2.keyframes[1].transform).toBe("rotateY(0deg) scale(1)");
    act(() => {
      finalP2.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");
    expect(flipper0.textContent).toContain("SIDE A");
    expect(flipper0.style.transform).toBe("");
  });

  it("updates rotor playback rate per disc using true RPM (33⅓ vs 45 RPM playing vs 1x idle/paused/ended) and exposes data-disc-spinning", () => {
    const rate33 = getDiscPlayingPlaybackRate(PRESSING_3LP.discs[0], true);
    const { container, unmount } = render(<Harness />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const disc2 = container.querySelector<HTMLElement>('[data-disc-idx="2"]')!;
    const rotor0 = disc0.querySelector(".disc-rotor")!;
    const rotor1 = disc1.querySelector(".disc-rotor")!;
    const rotor2 = disc2.querySelector(".disc-rotor")!;

    expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
    expect(disc1).toHaveAttribute("data-disc-spinning", "idle");
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);

    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
    expect(disc1).toHaveAttribute("data-disc-spinning", "idle");
    expect(disc2).toHaveAttribute("data-disc-spinning", "idle");
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBeCloseTo(rate33, 5);
    expect((rotor1.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);
    expect((rotor2.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);

    // Pausing slows disc 0 back to idle
    fireEvent.click(screen.getByTestId("ctrl-pause"));
    expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);

    // Resuming speeds disc 0 up again; ending resets to idle
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBeCloseTo(rate33, 5);
    fireEvent.click(screen.getByTestId("ctrl-end"));
    expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);
    unmount();

    // 45 RPM vinyl spins faster (28.5x over 38s)
    const pressing45: VinylPressingSpec = {
      ...PRESSING_LIQUID_1LP,
      discs: [{ ...PRESSING_3LP.discs[0], rpm: "45" }],
    };
    const view45 = render(<Harness pressing={pressing45} />);
    finishFanOut();
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    const rotor45 = view45.container.querySelector('[data-disc-idx="0"] .disc-rotor')!;
    expect((rotor45.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBeCloseTo(28.5, 5);
  });

  it("keeps strictly 1 disc in foreground on switch (with cover nudge & z-index clearance), keeps sleeve disc spinning fast, silently resets tucked back disc on end, and keeps foreground disc on end", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const cover = screen.getByTestId("release-hero-cover");
    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const flipper0 = disc0.querySelector<HTMLElement>(".vinyl-disc-flipper")!;

    // Ensure no legacy playing-behind or reorienting markers exist
    expect(container.querySelector(".is-playing-behind")).toBeNull();
    expect(container.querySelector('[data-disc-layer="playing-behind"]')).toBeNull();
    expect(container.querySelector("[data-disc-reorienting]")).toBeNull();

    // Pull LP 1 to foreground playing Side B
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    act(() => {
      vi.advanceTimersByTime(420);
    });
    const d0P1 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => d0P1.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d0P2 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => d0P2.anim.onfinish?.({} as AnimationPlaybackEvent));

    expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
    expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
    expect(flipper0).toHaveAttribute("data-disc-face", "back");

    // Switch focus to LP 2 -> cover nudges left, LP 1 returns to sleeve (z-index 14) still spinning fast (9.5x) on Side B; LP 2 pulls out into foreground at idle spin
    const beforeSwitch = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d1-front"));
    expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
    expect(disc1).toHaveAttribute("data-disc-layer", "foreground");
    expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
    expect(disc1).toHaveAttribute("data-disc-spinning", "idle");
    expect(flipper0).toHaveAttribute("data-disc-face", "back");
    expect(container.querySelector(".is-playing-behind")).toBeNull();
    expect(container.querySelector('[data-disc-layer="playing-behind"]')).toBeNull();
    expect(container.querySelector("[data-disc-reorienting]")).toBeNull();

    const switchAnims = animRecords.slice(beforeSwitch);
    const coverNudge = switchAnims.find((r) => r.el === cover);
    expect(coverNudge).toBeDefined();
    expect(coverNudge!.keyframes[1].transform).toMatch(/^translateX\(-\d+(\.\d+)?px\)$/);
    expect(Number(coverNudge!.options.duration)).toBeLessThanOrEqual(240);

    const d0ExitBeat1 = switchAnims.find((r) => r.el === disc0);
    expect(d0ExitBeat1).toBeDefined();
    expect(disc0.style.zIndex).toBe("30");
    expect(disc1.style.zIndex).toBe("13");

    // Complete LP 1 exit beat 1 -> drops behind cover (z-index: 14) BEFORE LP 2 lifts to 30
    act(() => {
      d0ExitBeat1!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(disc0.style.zIndex).toBe("14");
    expect(disc1.style.zIndex).toBe("13");

    // Complete LP 2 pull beat 1 -> lifts to z-index: 30 and cover returns to translateX(0px)
    const d1PullBeat1 = switchAnims.find((r) => r.el === disc1);
    expect(d1PullBeat1).toBeDefined();
    const beforeCoverReturn = animRecords.length;
    act(() => {
      d1PullBeat1!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(disc1.style.zIndex).toBe("30");
    expect(disc0.style.zIndex).toBe("14");
    const coverReturn = animRecords.slice(beforeCoverReturn).find((r) => r.el === cover);
    expect(coverReturn).toBeDefined();
    expect(coverReturn!.keyframes[1].transform).toBe("translateX(0px)");

    // Complete remaining settle animations
    const d1Beat2 = animRecords.filter((r) => r.el === disc1 && !r.cancelled).slice(-1)[0];
    act(() => d1Beat2.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d0Beat2 = animRecords.filter((r) => r.el === disc0 && !r.cancelled).slice(-1)[0];
    act(() => d0Beat2.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc0.style.transform).toBe("translateX(92px) translateY(0px) rotate(-18deg) scale(1)");
    expect(disc1.style.transform).toBe("translateX(108px) translateY(-8px) rotate(0deg) scale(1.09)");

    // Stop playback while LP 1 (Side B) is tucked in sleeve -> silently resets to "front" with ZERO pull or flip animations
    const beforeEndSleeve = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-end"));
    expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
    expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
    expect(flipper0).toHaveAttribute("data-disc-face", "front");
    expect(disc1).toHaveAttribute("data-disc-layer", "foreground");
    expect(disc1.style.zIndex).toBe("30");
    expect(container.querySelector("[data-disc-reorienting]")).toBeNull();
    expect(animRecords.slice(beforeEndSleeve).filter((r) => r.el === disc0)).toHaveLength(0);
    expect(animRecords.slice(beforeEndSleeve).filter((r) => r.el === flipper0)).toHaveLength(0);

    // Track ends while LP 1 IS in foreground -> stays foreground (z-index: 30), slows to idle, zero exit animation
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    const d0Pull = animRecords.filter((r) => r.el === disc0 && !r.cancelled).slice(-1)[0];
    act(() => d0Pull.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d0Front = animRecords.filter((r) => r.el === disc0 && !r.cancelled).slice(-1)[0];
    act(() => d0Front.anim.onfinish?.({} as AnimationPlaybackEvent));
    const beforeEndFront = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-end"));
    expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
    expect(disc0.style.zIndex).toBe("30");
    expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
    expect(animRecords.slice(beforeEndFront).filter((r) => r.el === disc0)).toHaveLength(0);
  });

  it("nudges cover left before z-index drop on -1 -> nextIdx and prevIdx -> -1 paths", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const cover = screen.getByTestId("release-hero-cover");
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;

    // -1 -> 1: cover nudges left before disc 1 lifts to z-index 30, then returns to 0px
    const beforeOpen = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d1-front"));
    const openAnims = animRecords.slice(beforeOpen);
    const openCover = openAnims.find((r) => r.el === cover);
    const openPull = openAnims.find((r) => r.el === disc1);
    expect(openCover).toBeDefined();
    expect(openCover!.keyframes[1].transform).toMatch(/^translateX\(-\d+(\.\d+)?px\)$/);
    expect(disc1.style.zIndex).toBe("13");
    const beforeOpenReturn = animRecords.length;
    act(() => openPull!.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc1.style.zIndex).toBe("30");
    const openCoverReturn = animRecords.slice(beforeOpenReturn).find((r) => r.el === cover);
    expect(openCoverReturn).toBeDefined();
    expect(openCoverReturn!.keyframes[1].transform).toBe("translateX(0px)");
    const openBeat2 = animRecords.filter((r) => r.el === disc1 && !r.cancelled).slice(-1)[0];
    act(() => openBeat2.anim.onfinish?.({} as AnimationPlaybackEvent));

    // 1 -> -1: cover nudges left while disc 1 stays at z-index 30 to apex, then drops to 13 and cover returns to 0px
    const beforeClose = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-close"));
    const closeAnims = animRecords.slice(beforeClose);
    const closeCover = closeAnims.find((r) => r.el === cover);
    const closeExit = closeAnims.find((r) => r.el === disc1);
    expect(closeCover).toBeDefined();
    expect(closeCover!.keyframes[1].transform).toMatch(/^translateX\(-\d+(\.\d+)?px\)$/);
    expect(disc1.style.zIndex).toBe("30");
    const beforeCloseReturn = animRecords.length;
    act(() => closeExit!.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc1.style.zIndex).toBe("13");
    const closeCoverReturn = animRecords.slice(beforeCloseReturn).find((r) => r.el === cover);
    expect(closeCoverReturn).toBeDefined();
    expect(closeCoverReturn!.keyframes[1].transform).toBe("translateX(0px)");
  });

  it("flips immediately without delay when closing/re-opening with reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { container } = render(<Harness />);
    const flipper0 = container.querySelector<HTMLElement>('[data-disc-idx="0"] .vinyl-disc-flipper')!;
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    expect(flipper0.getAttribute("data-disc-face")).toBe("back");
    expect(flipper0.classList.contains("is-flipped")).toBe(true);
    expect(flipper0.textContent).toContain("SIDE B");
  });

  it("calls flipLiquidSim when flipping a liquid disc and skips non-liquid discs", () => {
    const flipSpy = vi.spyOn(liquidSim, "flipLiquidSim").mockImplementation(() => {});

    // 1. Liquid disc flip Side A -> Side B calls flipLiquidSim once at the midpoint
    const liquidRender = render(
      <Harness releaseId={39120312} pressing={PRESSING_LIQUID_1LP} initialActive={0} />,
    );
    finishFanOut();
    const liquidFlipper = liquidRender.container.querySelector<HTMLElement>(
      '[data-disc-idx="0"] .vinyl-disc-flipper',
    )!;

    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    const liqP1 = animRecords.filter((r) => r.el === liquidFlipper && !r.cancelled).slice(-1)[0];
    expect(liqP1).toBeDefined();
    expect(flipSpy).not.toHaveBeenCalled();

    act(() => {
      liqP1.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(flipSpy).toHaveBeenCalledTimes(1);
    expect(flipSpy).toHaveBeenCalledWith("39120312-0", 1, true);
    const liqP2 = animRecords.filter((r) => r.el === liquidFlipper && !r.cancelled).slice(-1)[0];
    act(() => {
      liqP2.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    liquidRender.unmount();

    // 2. Non-liquid disc flip does NOT call flipLiquidSim
    flipSpy.mockClear();
    const smokeRender = render(
      <Harness releaseId={31049534} pressing={PRESSING_3LP} initialActive={0} />,
    );
    finishFanOut();
    const smokeFlipper = smokeRender.container.querySelector<HTMLElement>(
      '[data-disc-idx="0"] .vinyl-disc-flipper',
    )!;

    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    const smkP1 = animRecords.filter((r) => r.el === smokeFlipper && !r.cancelled).slice(-1)[0];
    expect(smkP1).toBeDefined();
    act(() => {
      smkP1.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(flipSpy).not.toHaveBeenCalled();
  });

  it("first visit shows pointer-events-none hint pill after fan-in settles and fires +18px tug (+ liquid kick)", () => {
    const pushSpy = vi.spyOn(liquidSim, "pushLiquidMotion").mockImplementation(() => {});
    const { container } = render(
      <Harness releaseId={39120312} pressing={PRESSING_LIQUID_1LP} />,
    );
    finishFanOut();

    // Not visible before fan-in settle delay (350 + 420 + 220 = 990ms)
    expect(screen.queryByTestId("vinyl-interact-hint")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(989);
    });
    expect(screen.queryByTestId("vinyl-interact-hint")).toBeNull();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const beforeShow = animRecords.length;
    act(() => {
      vi.advanceTimersByTime(1);
    });

    const hint = screen.getByTestId("vinyl-interact-hint");
    expect(hint).toHaveClass("pointer-events-none");
    expect(hint).toHaveAttribute("data-state", "open");
    expect(hint).toHaveTextContent("Click or drag disc");
    expect(hint.querySelector(".vinyl-hint-arrow")?.tagName).toBe("SPAN");
    expect(window.localStorage.getItem("vinyl_stage_interact_hint_v1")).toBeNull();

    const tugAnim = animRecords.slice(beforeShow).find((r) => r.el === disc0);
    expect(tugAnim).toBeDefined();
    expect(tugAnim!.options.duration).toBe(920);
    expect(tugAnim!.options.fill).toBeUndefined();
    expect(String(tugAnim!.keyframes[1].transform)).toContain("translateX(");
    expect(String(tugAnim!.keyframes[1].transform)).not.toBe(
      String(tugAnim!.keyframes[0].transform),
    );
    const startMatch = /translateX\(([-\d.]+)px\)/.exec(String(tugAnim!.keyframes[0].transform));
    const peakMatch = /translateX\(([-\d.]+)px\)/.exec(String(tugAnim!.keyframes[1].transform));
    expect(Number(peakMatch![1]) - Number(startMatch![1])).toBe(18);
    expect(pushSpy).toHaveBeenCalledWith("39120312-0", {
      discAccelX: 2.4,
      discAccelY: 0,
      kickX: 0.35,
    });
  });

  it("dismisses hint immediately, cancels tug, and persists localStorage on disc pointerdown or activeDiscIdx change", () => {
    const { container, unmount } = render(<Harness />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const beforeShow = animRecords.length;
    act(() => {
      vi.advanceTimersByTime(500 + 510 + 220);
    });
    const tugAnim = animRecords.slice(beforeShow).find((r) => r.el === disc0)!;
    expect(tugAnim).toBeDefined();
    expect(screen.getByTestId("vinyl-interact-hint")).toHaveAttribute("data-state", "open");

    const hit0 = container.querySelector<SVGCircleElement>('[data-disc-idx="0"] .disc-hit')!;
    sendPointer(hit0, "pointerdown", {
      pointerId: 21,
      pointerType: "mouse",
      button: 0,
      clientX: 280,
      clientY: 240,
    });

    expect(tugAnim.cancel).toHaveBeenCalled();
    expect(window.localStorage.getItem("vinyl_stage_interact_hint_v1")).toBe("1");
    expect(screen.getByTestId("vinyl-interact-hint")).toHaveAttribute("data-state", "exiting");

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId("vinyl-interact-hint")).toBeNull();
    sendPointer(window, "pointerup", {
      pointerId: 21,
      pointerType: "mouse",
      clientX: 280,
      clientY: 240,
    });
    unmount();

    // Switching activeDiscIdx to 0 also cancels tug and persists seen
    resetStageHintSeenForTest();
    const second = render(<Harness />);
    finishFanOut();
    const secondDisc0 = second.container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const beforeSecond = animRecords.length;
    act(() => {
      vi.advanceTimersByTime(500 + 510 + 220);
    });
    const secondTug = animRecords.slice(beforeSecond).find((r) => r.el === secondDisc0)!;
    expect(secondTug).toBeDefined();
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    expect(secondTug.cancel).toHaveBeenCalled();
    expect(window.localStorage.getItem("vinyl_stage_interact_hint_v1")).toBe("1");
    expect(screen.getByTestId("vinyl-interact-hint")).toHaveAttribute("data-state", "exiting");
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId("vinyl-interact-hint")).toBeNull();
  });

  it("smoothly hands off from live mid-tug pose on pointerdown or retractDiscs instead of snapping back", async () => {
    const handleRef = createRef<VinylStageHandle | null>();
    const { container } = render(<Harness stageHandleRef={handleRef} />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const hit0 = container.querySelector<SVGCircleElement>('[data-disc-idx="0"] .disc-hit')!;
    const beforeShow = animRecords.length;
    act(() => {
      vi.advanceTimersByTime(500 + 510 + 220);
    });
    const tugAnim = animRecords.slice(beforeShow).find((r) => r.el === disc0)!;
    expect(tugAnim).toBeDefined();

    // Simulate live mid-tug computed transform on LP 1 (+14px, +1.8deg above restX=92)
    const liveTugTf = "translateX(106px) translateY(-1.2px) rotate(1.8deg) scale(1)";
    const origGetComputedStyle = window.getComputedStyle;
    const csSpy = vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const cs = origGetComputedStyle(el, pseudo);
      if (el === disc0) {
        return new Proxy(cs, {
          get(target, prop) {
            if (prop === "transform") return liveTugTf;
            const v = Reflect.get(target, prop);
            return typeof v === "function" ? v.bind(target) : v;
          },
        });
      }
      return cs;
    });

    try {
      // Grabbing LP 1 mid-tug starts an unwind from liveTugTf BEFORE cancelling tugAnim
      const beforeGrab = animRecords.length;
      let tugCancelledAfterUnwind = false;
      tugAnim.cancel.mockImplementation(() => {
        tugAnim.cancelled = true;
        tugCancelledAfterUnwind = animRecords.slice(beforeGrab).some((r) => r.el === disc0);
      });
      sendPointer(hit0, "pointerdown", {
        pointerId: 31,
        pointerType: "mouse",
        button: 0,
        clientX: 280,
        clientY: 240,
      });
      expect(tugCancelledAfterUnwind).toBe(true);
      const tugUnwind = animRecords.slice(beforeGrab).find((r) => r.el === disc0);
      expect(tugUnwind).toBeDefined();
      expect(tugUnwind!.keyframes[0].transform).toBe(liveTugTf);
      expect(tugUnwind!.keyframes[1].transform).toBe("translateX(92px) translateY(0px) rotate(-18deg) scale(1)");

      // Retracting mid-tug/unwind commits liveTugTf before cancelling and retracts from liveTugTf
      const beforeRetract = animRecords.length;
      let retractPromise: Promise<void> = Promise.resolve();
      await act(async () => {
        retractPromise = handleRef.current!.retractDiscs();
        await Promise.resolve();
      });
      const retractAnim = animRecords.slice(beforeRetract).find((r) => r.el === disc0);
      expect(retractAnim).toBeDefined();
      expect(retractAnim!.keyframes[0].transform).toBe(liveTugTf);

      await act(async () => {
        vi.advanceTimersByTime(300);
        await retractPromise;
      });
    } finally {
      csSpy.mockRestore();
    }
  });

  it("never shows hint or runs tug on repeat visits when vinyl_stage_interact_hint_v1 is already 1", () => {
    window.localStorage.setItem("vinyl_stage_interact_hint_v1", "1");
    const { container } = render(<Harness />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const beforeWait = animRecords.length;
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(screen.queryByTestId("vinyl-interact-hint")).toBeNull();
    expect(animRecords.slice(beforeWait).filter((r) => r.el === disc0)).toHaveLength(0);
  });

  it("auto-dismisses hint after 6500ms and persists localStorage", () => {
    render(<Harness />);
    finishFanOut();

    act(() => {
      vi.advanceTimersByTime(500 + 510 + 220);
    });
    expect(screen.getByTestId("vinyl-interact-hint")).toHaveAttribute("data-state", "open");
    expect(window.localStorage.getItem("vinyl_stage_interact_hint_v1")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(6499);
    });
    expect(screen.getByTestId("vinyl-interact-hint")).toHaveAttribute("data-state", "open");
    expect(window.localStorage.getItem("vinyl_stage_interact_hint_v1")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(window.localStorage.getItem("vinyl_stage_interact_hint_v1")).toBe("1");
    expect(screen.getByTestId("vinyl-interact-hint")).toHaveAttribute("data-state", "exiting");

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId("vinyl-interact-hint")).toBeNull();
  });

  it("turns the cover over to its back photo without putting the pulled-out disc away", () => {
    const onSelect = vi.fn();
    const back = "https://i.discogs.com/back.jpg";
    const { rerender } = render(<Harness initialActive={0} onSelectSpy={onSelect} />);
    expect(screen.queryByRole("button", { name: "Show back cover" })).toBeNull();

    rerender(<Harness initialActive={0} onSelectSpy={onSelect} backCoverSrc={back} />);
    const flipper = screen.getByTestId("hero-cover-flipper");
    expect(flipper).toHaveAttribute("data-cover-face", "front");
    // Lazy-mount F-12: hidden back-cover <img> is NOT mounted until the user flips the cover.
    expect(screen.queryByAltText("Test 3LP (back cover)")).toBeNull();
    // The whole sleeve turns, spine edge included, so no bare board is left standing behind it.
    expect(flipper.closest(".hero-cover")).toHaveAttribute("data-turns", "true");
    expect(flipper.querySelector(".pkg-edge-right")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    expect(flipper).toHaveAttribute("data-cover-face", "back");
    expect(screen.getByAltText("Test 3LP (back cover)")).toHaveAttribute("src", back);
    expect(screen.getByRole("button", { name: "Show front cover" })).toHaveAttribute("aria-pressed", "true");
    expect(onSelect).not.toHaveBeenCalled();

    // Flipping back to front keeps the already-requested back cover mounted for instant re-flips.
    fireEvent.click(screen.getByRole("button", { name: "Show front cover" }));
    expect(flipper).toHaveAttribute("data-cover-face", "front");
    expect(screen.getByAltText("Test 3LP (back cover)")).toHaveAttribute("src", back);

    // Navigating to another release resets lazy back-cover mount so the next album doesn't fetch eagerly.
    rerender(
      <Harness initialActive={0} onSelectSpy={onSelect} backCoverSrc={back} releaseId={42} />,
    );
    expect(screen.getByTestId("hero-cover-flipper")).toHaveAttribute("data-cover-face", "front");
    expect(screen.queryByAltText("Test 3LP (back cover)")).toBeNull();
  });

  it("renders separate front and back backface-culled thickness wrappers on flippable sleeves", () => {
    const back = "https://i.discogs.com/back.jpg";
    const boxSet = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: ["Deluxe Edition"] },
      { name: "Vinyl", qty: "3", text: "Black", descriptions: ["LP", "Album"] },
    ]);

    // Box set with back cover: front and back wrappers with spine + top lid, front first in DOM order.
    const boxView = render(<Harness releaseId={7101} pressing={boxSet} backCoverSrc={back} />);
    const boxFlipper = screen.getByTestId("hero-cover-flipper");
    const boxFront = screen.getByTestId("hero-cover-thickness-front");
    const boxBack = screen.getByTestId("hero-cover-thickness-back");
    expect(boxFlipper.children[0]).toBe(boxFront);
    expect(boxFlipper.children[1]).toBe(boxBack);
    expect(boxFlipper.querySelector(":scope > .hero-cover-clip.hero-cover-face")).not.toBeNull();
    expect(
      boxFlipper.querySelector(":scope > .hero-cover-clip.hero-cover-face.hero-cover-back"),
    ).not.toBeNull();
    expect(boxFront).toHaveClass("hero-cover-thickness", "hero-cover-thickness-front");
    expect(boxBack).toHaveClass("hero-cover-thickness", "hero-cover-thickness-back");
    expect(boxFront).toHaveAttribute("aria-hidden", "true");
    expect(boxBack).toHaveAttribute("aria-hidden", "true");
    expect(boxFront.querySelector(".pkg-spine")).not.toBeNull();
    expect(boxFront.querySelector(".pkg-top-lid")).not.toBeNull();
    expect(boxBack.querySelector(".pkg-spine")).not.toBeNull();
    expect(boxBack.querySelector(".pkg-top-lid")).not.toBeNull();
    // Existing flight-animation querySelectors resolve to the front thickness wrapper first.
    expect(boxFlipper.querySelector(".pkg-spine")).toBe(boxFront.querySelector(".pkg-spine"));
    expect(boxFlipper.querySelector(".pkg-top-lid")).toBe(boxFront.querySelector(".pkg-top-lid"));

    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    expect(boxFlipper).toHaveAttribute("data-cover-face", "back");
    expect(boxBack.querySelector(".pkg-spine")).not.toBeNull();
    expect(boxBack.querySelector(".pkg-top-lid")).not.toBeNull();
    boxView.unmount();

    // 3LP sleeve with back cover: front and back wrappers with .pkg-edge-right.
    const lp3View = render(<Harness releaseId={7102} pressing={PRESSING_3LP} backCoverSrc={back} />);
    const lp3Flipper = screen.getByTestId("hero-cover-flipper");
    const lp3Front = screen.getByTestId("hero-cover-thickness-front");
    const lp3Back = screen.getByTestId("hero-cover-thickness-back");
    expect(lp3Flipper.children[0]).toBe(lp3Front);
    expect(lp3Flipper.children[1]).toBe(lp3Back);
    expect(lp3Front.querySelector(".pkg-edge-right")).not.toBeNull();
    expect(lp3Back.querySelector(".pkg-edge-right")).not.toBeNull();
    expect(lp3Flipper.querySelector(".pkg-edge-right")).toBe(
      lp3Front.querySelector(".pkg-edge-right"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    expect(lp3Flipper).toHaveAttribute("data-cover-face", "back");
    expect(lp3Back.querySelector(".pkg-edge-right")).not.toBeNull();
    lp3View.unmount();

    // Non-flippable covers keep single thickness directly inside .hero-cover with no wrappers.
    const staticBox = render(<Harness releaseId={7103} pressing={boxSet} backCoverSrc={null} />);
    expect(staticBox.queryByTestId("hero-cover-flipper")).toBeNull();
    expect(staticBox.queryByTestId("hero-cover-thickness-front")).toBeNull();
    expect(staticBox.queryByTestId("hero-cover-thickness-back")).toBeNull();
    expect(staticBox.container.querySelectorAll(".hero-cover .pkg-spine")).toHaveLength(1);
    expect(staticBox.container.querySelectorAll(".hero-cover .pkg-top-lid")).toHaveLength(1);
    staticBox.unmount();

    // Cassettes never render LP/boxset thickness wrappers even when backCoverSrc is present.
    const tapeSpec = parseVinylPressing([
      { name: "Cassette", qty: "1", text: "", descriptions: ["Album"] },
    ]);
    const tape = tapeSpec.hasDisc ? tapeSpec : { ...tapeSpec, discs: [] };
    const tapeView = render(<Harness releaseId={7104} pressing={tape} backCoverSrc={back} />);
    expect(tapeView.getByTestId("hero-cover-flipper")).toBeInTheDocument();
    expect(tapeView.queryByTestId("hero-cover-thickness-front")).toBeNull();
    expect(tapeView.queryByTestId("hero-cover-thickness-back")).toBeNull();
    expect(tapeView.container.querySelector(".pkg-edge-right")).toBeNull();
    expect(tapeView.container.querySelector(".pkg-spine")).toBeNull();
    expect(tapeView.container.querySelector(".pkg-top-lid")).toBeNull();
  });

  it("puts a jewel-case CD in its case, making room for the hinge and turning the case with the cover", () => {
    const back = "https://i.discogs.com/demo/back.jpg";
    const cd = (extra: string[] = []) =>
      resolveVinylPressing([{ name: "CD", qty: "1", text: "", descriptions: ["Album", ...extra] }]);
    const jewel = render(<Harness releaseId={7201} pressing={cd()} backCoverSrc={null} />);
    const stage = jewel.container.querySelector<HTMLElement>(".sleeve-stage")!;
    expect(stage).toHaveAttribute("data-cd-case", "jewel");
    expect(stage.style.getPropertyValue("--jewel-hinge")).toBe("40px");
    const sizer = jewel.container.querySelector<HTMLElement>(".sleeve-stage-sizer")!;
    expect(sizer.style.getPropertyValue("--base-w")).toBe("456px");
    expect(jewel.container.querySelectorAll(".hero-cover .cd-jewel-case")).toHaveLength(1);
    jewel.unmount();

    const turning = render(<Harness releaseId={7202} pressing={cd()} backCoverSrc={back} />);
    expect(screen.getByTestId("hero-cover-thickness-front").querySelector(".cd-jewel-case")).not.toBeNull();
    expect(screen.getByTestId("hero-cover-thickness-back").querySelector(".cd-jewel-case")).not.toBeNull();
    turning.unmount();

    const digipak = render(<Harness releaseId={7203} pressing={cd(["Digipak"])} backCoverSrc={null} />);
    expect(digipak.container.querySelector(".sleeve-stage")).not.toHaveAttribute("data-cd-case");
    expect(digipak.container.querySelector(".cd-jewel-case")).toBeNull();
    expect(
      digipak.container.querySelector<HTMLElement>(".sleeve-stage-sizer")!.style.getPropertyValue("--base-w"),
    ).toBe("416px");
  });

  function openArtwork(button: HTMLElement) {
    const { showModal } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    try {
      fireEvent.click(button);
    } finally {
      HTMLDialogElement.prototype.showModal = showModal;
    }
    const dialog = screen.getByRole<HTMLDialogElement>("dialog");
    dialog.close = () => {
      dialog.open = false;
      dialog.dispatchEvent(new Event("close"));
    };
    return dialog;
  }

  it("opens a plain cover without a controls block and still tucks a pulled disc away on cover click", () => {
    const onSelect = vi.fn();
    render(<Harness coverSrc="/front.jpg" onSelectSpy={onSelect} />);
    const cover = screen.getByTestId("release-hero-cover");
    expect(screen.queryByTestId("stage-controls")).toBeNull();
    const trigger = within(cover).getByRole("button", { name: "Zoom cover" });
    const dialog = openArtwork(trigger);
    expect(dialog.querySelector("img")).toHaveAttribute("src", "/front.jpg");
    fireEvent.click(screen.getByRole("button", { name: "Close artwork" }));
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    expect(screen.queryByTestId("stage-controls-sleeve")).toBeNull();
    expect(within(cover).queryByRole("button", { name: "Zoom cover" })).toBeNull();
    fireEvent.click(cover);
    expect(onSelect).toHaveBeenCalledWith(-1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("zooms either sleeve face without tucking the disc away, keeps Escape local and resets on close", () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <Harness initialActive={0} coverSrc="/front.jpg" backCoverSrc="/back.jpg" onSelectSpy={onSelect} />,
    );
    const sleeve = within(screen.getByTestId("stage-controls-sleeve"));
    const front = openArtwork(sleeve.getByRole("button", { name: "Zoom cover" }));
    expect(front.querySelector("img")).toHaveAttribute("src", "/front.jpg");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in (2×)" }));
    expect(screen.getByRole("button", { name: "Zoom in (2×)" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in (3×)" }));
    expect(screen.getByRole("button", { name: "Zoom in (3×)" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Fit artwork" })).toBeInTheDocument();
    const onKey = vi.fn();
    window.addEventListener("keydown", onKey);
    fireEvent.keyDown(front, { key: "Escape" });
    window.removeEventListener("keydown", onKey);
    expect(onKey).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close artwork" }));
    expect(front).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    const back = openArtwork(sleeve.getByRole("button", { name: "Zoom cover" }));
    expect(back.querySelector("img")).toHaveAttribute("src", "/back.jpg");
    expect(screen.getByRole("button", { name: "Fit artwork" })).toHaveAttribute("aria-pressed", "true");
    expect(onSelect).not.toHaveBeenCalled();
    rerender(<Harness releaseId={42} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /Zoom cover/ })).toBeNull();
  });

  it("zooms the whole rendered disc with full-res center-label art and falls back to its drawn label on load error", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const frontUrl = "/api/covers/31049534/media-art/side_c.jpg";
    const backUrl = "/api/covers/31049534/media-art/side_d.jpg";
    const pressing = {
      ...PRESSING_3LP,
      discs: PRESSING_3LP.discs.map((disc, i) =>
        i === 1 ? { ...disc, frontImage: frontUrl, backImage: backUrl } : disc,
      ),
    };
    const { container } = render(<Harness pressing={pressing} />);
    expect(screen.queryByRole("button", { name: /Zoom disc/ })).toBeNull();
    fireEvent.click(screen.getByTestId("ctrl-d1-back"));
    // Stage disc still requests sized ?w=256 thumbnail
    expect(
      container.querySelector(`.vinyl-disc[data-disc-idx="1"] image[href="${backUrl}?w=256"]`),
    ).toBeInTheDocument();
    const back = openArtwork(screen.getByRole("button", { name: "Zoom disc" }));
    expect(back).toHaveAccessibleName("Test 3LP (LP 2 · Side D)");
    // Stage DISC -> ZOOM renders the whole <VinylDiscSvg> (never a bare <img> replacing it)
    expect(back.querySelector("img")).toBeNull();
    expect(back.querySelector(".vinyl-disc-surface")).toBeInTheDocument();
    const svgPhoto = back.querySelector(`image[href="${backUrl}"]`);
    expect(svgPhoto).toBeInTheDocument();
    expect(back.querySelector('image[href*="w=256"]')).toBeNull();
    fireEvent.error(svgPhoto!);
    expect(back).toHaveTextContent("SIDE D");
    expect(back.querySelector(`[href="${backUrl}"]`)).toBeNull();
    fireEvent.click(back);
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    const front = openArtwork(screen.getByRole("button", { name: "Zoom disc" }));
    expect(front.querySelector(".vinyl-disc-surface")).toBeInTheDocument();
    expect(front).toHaveTextContent("SIDE A");
  });

  it("renders whole-disc <VinylDiscSvg fullRes> in Stage DISC -> ZOOM for picture discs and CDs", () => {
    const picUrl = "/api/covers/91/media-art/pic_a.jpg";
    const picPressing = resolveVinylPressing(
      [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP", "Picture Disc"] }],
      null,
      { labels: [], discs: [picUrl], shells: [] },
    );
    const { container, rerender } = render(<Harness initialActive={0} pressing={picPressing} />);
    expect(
      container.querySelector(`.vinyl-disc[data-disc-idx="0"] image[href="${picUrl}?w=384"]`),
    ).toBeInTheDocument();
    const picDialog = openArtwork(screen.getByRole("button", { name: "Zoom disc" }));
    expect(picDialog.querySelector("img")).toBeNull();
    expect(picDialog.querySelector(".vinyl-disc-surface")).toBeInTheDocument();
    expect(picDialog.querySelector(`image[href="${picUrl}"]`)).toBeInTheDocument();
    expect(picDialog.querySelector('image[href*="w=384"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close artwork" }));

    const cdUrl = "/api/covers/92/media-art/cd_label.jpg";
    const cdPressing = resolveVinylPressing(
      [{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }],
      null,
      { labels: [], discs: [cdUrl], shells: [] },
    );
    rerender(<Harness releaseId={92} initialActive={0} pressing={cdPressing} />);
    expect(
      container.querySelector(`.vinyl-disc[data-disc-idx="0"] image[href="${cdUrl}?w=384"]`),
    ).toBeInTheDocument();
    const cdDialog = openArtwork(screen.getByRole("button", { name: "Zoom disc" }));
    expect(cdDialog.querySelector("img")).toBeNull();
    expect(cdDialog.querySelector('.vinyl-disc-surface[data-optical-face="label"]')).toBeInTheDocument();
    expect(cdDialog.querySelector(`image[href="${cdUrl}"]`)).toBeInTheDocument();
    expect(cdDialog.querySelector('image[href*="w=384"]')).toBeNull();
  });

  it("keeps suppressed photos out of the enlarged disc", () => {
    const pressing = {
      ...PRESSING_3LP,
      discs: PRESSING_3LP.discs.map((disc) => ({
        ...disc, frontImage: "/hidden.jpg", frontArtMode: "blank" as const,
      })),
    };
    render(<Harness initialActive={0} pressing={pressing} />);
    const dialog = openArtwork(screen.getByRole("button", { name: "Zoom disc" }));
    expect(dialog).toHaveTextContent("SIDE A");
    expect(dialog.querySelector('[src="/hidden.jpg"], [href="/hidden.jpg"]')).toBeNull();
  });

  it("offers Inner sleeve only in the pulled-out LP's Disc controls when it has art", () => {
    const sleeves = [{ front: null, back: null }, { front: null, back: "second.jpg" }];
    render(<Harness innerSleeves={sleeves} withFlipDisc backCoverSrc="jacket.jpg" />);
    expect(screen.queryByText("Inner sleeve")).toBeNull();
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    expect(screen.queryByText("Inner sleeve")).toBeNull();
    fireEvent.click(screen.getByTestId("ctrl-d1-front"));
    const controls = within(screen.getByRole("group", { name: "Disc controls" }));
    expect(controls.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Flip to Side D", "Inner sleeve", "Hold to lamp", "Zoom", "Put disc back",
    ]);
    expect(screen.getAllByText("Inner sleeve")).toHaveLength(1);
    fireEvent.click(controls.getByRole("button", { name: "Put disc back" }));
    expect(screen.queryByText("Inner sleeve")).toBeNull();
  });

  it("opens the active LP's inner sleeve and handles missing discs and one-sided art", () => {
    const sleeves = [
      { front: null, back: null },
      { front: null, back: "second.jpg" },
      { front: "third.jpg", back: "reverse.jpg" },
    ];
    const onSelect = vi.fn();
    const { rerender } = render(<Harness initialActive={2} innerSleeves={sleeves} onSelectSpy={onSelect} />);
    openArtwork(screen.getByRole("button", { name: "Inner sleeve" }));
    expect(screen.getByAltText("LP 3 inner sleeve front")).toHaveAttribute("src", "third.jpg");
    fireEvent.click(screen.getByText("Flip sleeve"));
    expect(screen.getByAltText("LP 3 inner sleeve back")).toHaveAttribute("src", "reverse.jpg");
    fireEvent.change(screen.getByLabelText("View inner sleeve for"), { target: { value: "1" } });
    expect(screen.getByAltText("LP 2 inner sleeve back")).toHaveAttribute("src", "second.jpg");
    expect(screen.queryByText("Flip sleeve")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    rerender(<Harness releaseId={42} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens only a chosen gatefold, leaving the disc in place and resetting on navigation", () => {
    const onSelect = vi.fn();
    const interior = "https://i.discogs.com/demo/spread.jpg";
    const { rerender } = render(<Harness initialActive={0} onSelectSpy={onSelect} />);
    expect(screen.queryByRole("button", { name: "Open gatefold" })).toBeNull();
    rerender(<Harness initialActive={0} onSelectSpy={onSelect} gatefoldSrc={interior} />);
    const button = screen.getByRole("button", { name: "Open gatefold" });
    const dialog = button.parentElement!.querySelector("dialog")!;
    dialog.showModal = () => dialog.setAttribute("open", "");
    expect(screen.queryByAltText(/gatefold interior/)).toBeNull();
    fireEvent.click(button);
    const spread = screen.getByAltText("Test 3LP (gatefold interior)");
    expect(spread).toHaveAttribute("src", interior);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.error(spread);
    expect(screen.getByText("Gatefold artwork is unavailable.")).toBeInTheDocument();
    rerender(<Harness releaseId={42} gatefoldSrc={interior} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByAltText(/gatefold interior/)).toBeNull();
  });

  it("groups the sleeve and disc controls in one block, each group only when it applies", () => {
    const onSelect = vi.fn();
    const back = "https://i.discogs.com/demo/back.jpg";
    const interior = "https://i.discogs.com/demo/spread.jpg";
    const { rerender } = render(<Harness onSelectSpy={onSelect} withFlipDisc />);
    // No back cover, gatefold or pulled-out disc: nothing to control.
    expect(screen.queryByTestId("stage-controls")).toBeNull();

    rerender(
      <Harness onSelectSpy={onSelect} withFlipDisc coverSrc="/front.jpg" backCoverSrc={back} gatefoldSrc={interior} />,
    );
    const sleeve = screen.getByTestId("stage-controls-sleeve");
    expect(within(sleeve).getByRole("button", { name: "Show back cover" })).toBeInTheDocument();
    expect(within(sleeve).getByRole("button", { name: "Open gatefold" })).toBeInTheDocument();
    expect(within(sleeve).getByRole("button", { name: "Zoom cover" })).toBeInTheDocument();
    expect(screen.queryByTestId("stage-controls-disc")).toBeNull();

    // Pulling a disc out adds the disc group to the same block, right after the sleeve group.
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    const discGroup = screen.getByTestId("stage-controls-disc");
    expect(screen.getByTestId("stage-controls")).toContainElement(discGroup);
    expect(sleeve.nextElementSibling).toBe(discGroup);
    expect(discGroup).toHaveAccessibleName("Disc controls");
    expect(within(discGroup).getByRole("button", { name: "Zoom disc" })).toBeInTheDocument();
    expect(sleeve).toHaveAccessibleName("Sleeve controls");

    fireEvent.click(within(discGroup).getByRole("button", { name: "Flip to Side B" }));
    expect(within(discGroup).getByRole("button", { name: "Flip to Side A" })).toBeInTheDocument();

    fireEvent.click(within(discGroup).getByRole("button", { name: "Put disc back" }));
    expect(onSelect).toHaveBeenLastCalledWith(-1);
    expect(screen.queryByTestId("stage-controls-disc")).toBeNull();
    expect(screen.getByTestId("stage-controls-sleeve")).toBeInTheDocument();
  });

  it("shows the disc controls without sleeve controls, and disables Flip while the disc plays", () => {
    const { rerender } = render(<Harness initialActive={0} withFlipDisc />);
    expect(screen.queryByTestId("stage-controls-sleeve")).toBeNull();
    const flip = within(screen.getByTestId("stage-controls-disc")).getByRole("button", {
      name: "Flip to Side B",
    });
    expect(flip).toBeEnabled();

    rerender(<Harness initialActive={0} withFlipDisc flipDiscDisabled />);
    expect(flip).toBeDisabled();
    expect(flip).toHaveAttribute("title", "Pause preview before flipping disc");

    // Without a flip handler, inspecting and putting away the disc still work.
    rerender(<Harness initialActive={0} />);
    const discGroup = within(screen.getByTestId("stage-controls-disc"));
    expect(discGroup.queryByRole("button", { name: /Flip to/ })).toBeNull();
    expect(discGroup.getByRole("button", { name: "Zoom disc" })).toBeInTheDocument();
    expect(discGroup.getByRole("button", { name: "Put disc back" })).toBeInTheDocument();
  });

  it.each<[string, string, Parameters<typeof parseVinylPressing>[0]]>([
    ["an LP", "Sleeve", [{ name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP", "Album"] }]],
    [
      "an LP with a bonus CD",
      "Sleeve",
      [
        { name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP", "Album"] },
        { name: "CD", qty: "1", text: "", descriptions: ["Album"] },
      ],
    ],
    ["a jewel-case CD", "Case", [{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }]],
    ["a digipak CD", "Case", [{ name: "CD", qty: "1", text: "Digipak", descriptions: ["Album"] }]],
    ["a cassette", "Case", [{ name: "Cassette", qty: "1", text: "", descriptions: ["Album"] }]],
  ])("captions the cover controls of %s as %s", (_release, caption, formats) => {
    const spec = resolveVinylPressing(formats);
    // The detail pages hand cassettes to the stage without discs to pull out.
    const pressing = spec.hasDisc ? spec : { ...spec, discs: [] };
    render(
      <Harness
        pressing={pressing}
        backCoverSrc="https://i.discogs.com/demo/back.jpg"
        gatefoldSrc="https://i.discogs.com/demo/spread.jpg"
      />,
    );
    const group = screen.getByTestId("stage-controls-sleeve");
    expect(group).toHaveAccessibleName(`${caption} controls`);
    expect(within(group).getByText(caption)).toBeInTheDocument();
    expect(screen.queryByText(caption === "Sleeve" ? "Case" : "Sleeve")).toBeNull();
    expect(within(group).getByRole("button", { name: "Show back cover" })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "Open gatefold" })).toBeInTheDocument();
  });

  it("still calls the pulled-out disc of a CD a disc", () => {
    const cd = resolveVinylPressing([{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }]);
    render(
      <Harness
        pressing={cd}
        initialActive={0}
        withFlipDisc
        backCoverSrc="https://i.discogs.com/demo/back.jpg"
      />,
    );
    expect(screen.getByRole("group", { name: "Case controls" })).toBeInTheDocument();
    const disc = within(screen.getByRole("group", { name: "Disc controls" }));
    expect(disc.getByRole("button", { name: "Flip to Play Side" })).toBeInTheDocument();
    expect(disc.getByRole("button", { name: "Put disc back" })).toBeInTheDocument();
  });

  it("opens paired photos from Sleeve controls only after both load, and keeps errors visible", () => {
    const left = "https://i.discogs.com/demo/left.jpg";
    const right = "https://i.discogs.com/demo/right.jpg";
    const { rerender } = render(<Harness gatefoldSrc={left} gatefoldRightSrc={right} />);
    const open = () => {
      const sleeve = screen.getByRole("group", { name: "Sleeve controls" });
      const button = within(sleeve).getByRole("button", { name: "Open gatefold" });
      const dialog = button.parentElement!.querySelector("dialog")!;
      dialog.showModal = () => dialog.setAttribute("open", "");
      fireEvent.click(button);
      return dialog.querySelector(".gatefold-spread");
    };
    const spread = open();
    const leftPanel = screen.getByAltText("Test 3LP (left panel)");
    const rightPanel = screen.getByAltText("Test 3LP (right panel)");
    expect(leftPanel).toHaveAttribute("src", left);
    expect(rightPanel).toHaveAttribute("src", right);
    fireEvent.load(rightPanel);
    expect(spread).toHaveAttribute("data-state", "loading");
    fireEvent.load(leftPanel);
    expect(spread).toHaveAttribute("data-state", "ready");
    rerender(<Harness gatefoldSrc={left} gatefoldRightSrc={`${right}.new`} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    fireEvent.error(screen.getByAltText("Test 3LP (left panel)"));
    fireEvent.load(screen.getByAltText("Test 3LP (right panel)"));
    expect(screen.getByText("Gatefold artwork is unavailable.")).toBeInTheDocument();
  });

  it("zooms the loaded gatefold to 2× and reopens at fit after closing", () => {
    render(
      <Harness gatefoldSrc="https://i.discogs.com/demo/left.jpg" gatefoldRightSrc="https://i.discogs.com/demo/right.jpg" />,
    );
    const button = screen.getByRole("button", { name: "Open gatefold" });
    const dialog = button.parentElement!.querySelector("dialog")!;
    dialog.showModal = () => dialog.setAttribute("open", "");
    const openReady = () => {
      fireEvent.click(button);
      expect(screen.queryByRole("button", { name: "Zoom in (2×)" })).toBeNull();
      fireEvent.load(screen.getByAltText("Test 3LP (right panel)"));
      fireEvent.load(screen.getByAltText("Test 3LP (left panel)"));
      const region = screen.getByRole("region", { name: "Gatefold" });
      expect(region).toHaveAttribute("data-zoomed", "false");
      return region;
    };

    const region = openReady();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in (2×)" }));
    expect(region).toHaveAccessibleName("Enlarged gatefold, scroll to pan");
    expect(region).toHaveAttribute("data-zoomed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Fit gatefold" }));
    expect(region).toHaveAccessibleName("Gatefold");
    expect(region).toHaveAttribute("data-zoomed", "false");

    fireEvent.click(screen.getByRole("button", { name: "Zoom in (2×)" }));
    dialog.removeAttribute("open");
    fireEvent(dialog, new Event("close"));
    expect(screen.queryByRole("region", { name: /gatefold/i })).toBeNull();
    openReady();
    expect(screen.getByRole("button", { name: "Zoom in (2×)" })).toBeInTheDocument();
  });

  it("floats cover into gatefold, swings open when ready, hides stage cover during flight, and restores on close", () => {
    const left = "https://i.discogs.com/demo/left.jpg";
    const right = "https://i.discogs.com/demo/right.jpg";
    const cover = "https://i.discogs.com/demo/cover.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(40, 150, 1200, 600);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      if (this.classList.contains("sleeve-stage")) {
        return makeRect(100, 120, 452, 246);
      }
      return makeRect(0, 0, 0, 0);
    });

    render(
      <Harness coverSrc={cover} gatefoldSrc={left} gatefoldRightSrc={right} />,
    );
    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open gatefold" });
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      if (!dialog.hasAttribute("open")) return;
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(button);
    const spread = dialog.querySelector<HTMLElement>(".gatefold-spread")!;
    expect(dialog).toHaveAttribute("data-phase", "flying-in");
    expect(spread).toHaveAttribute("data-phase", "flying-in");
    expect(heroCover.style.visibility).toBe("hidden");

    const frontImg = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    expect(frontImg).not.toBeNull();
    expect(frontImg.getAttribute("src")).toContain("cover.jpg");

    // Load interior images while flying in so Beat 2 starts immediately upon arrival.
    fireEvent.load(screen.getByAltText("Test 3LP (right panel)"));
    fireEvent.load(screen.getByAltText("Test 3LP (left panel)"));
    expect(spread).toHaveAttribute("data-state", "ready");

    const flyInAnim = animRecords.find((r) => r.el === frontImg && !r.cancelled)!;
    expect(flyInAnim).toBeDefined();
    expect(flyInAnim.options.duration).toBe(340);

    act(() => {
      flyInAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "opening");
    expect(spread).toHaveAttribute("data-phase", "opening");

    const openFrontAnim = animRecords.filter((r) => r.el === frontImg && !r.cancelled).pop()!;
    expect(openFrontAnim.options.duration).toBe(680);
    expect(openFrontAnim.keyframes[0].transform).toBe("rotateY(0deg)");
    expect(openFrontAnim.keyframes[1].transform).toBe("rotateY(-180deg)");

    const leftImg = dialog.querySelector<HTMLImageElement>(".gatefold-left")!;
    const openLeftAnim = animRecords.filter((r) => r.el === leftImg && !r.cancelled).pop()!;
    expect(openLeftAnim.keyframes[0].transform).toBe("rotateY(180deg)");
    expect(openLeftAnim.keyframes[1].transform).toBe("rotateY(0deg)");

    act(() => {
      openFrontAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "open");
    expect(heroCover.style.visibility).toBe("hidden");

    // Close button triggers folding -> flying-out -> closed and restores stage cover.
    fireEvent.click(screen.getByRole("button", { name: "Close gatefold" }));
    expect(dialog).toHaveAttribute("data-phase", "folding");
    expect(dialog.hasAttribute("open")).toBe(true);

    const foldAnim = animRecords.filter((r) => r.el === frontImg && !r.cancelled).pop()!;
    expect(foldAnim.options.duration).toBe(280);
    act(() => {
      foldAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "flying-out");

    const flyOutAnim = animRecords.filter((r) => r.el === frontImg && !r.cancelled).pop()!;
    expect(flyOutAnim.options.duration).toBe(240);
    act(() => {
      flyOutAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(dialog).toHaveAttribute("data-phase", "closed");
    expect(heroCover.style.visibility).toBe("");
  });

  it("waits in waiting-ready if flight finishes before interior images load, then opens on load", () => {
    const left = "https://i.discogs.com/demo/left-slow.jpg";
    const right = "https://i.discogs.com/demo/right-slow.jpg";
    const cover = "https://i.discogs.com/demo/cover-slow.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(40, 150, 1200, 600);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      return makeRect(0, 0, 0, 0);
    });

    render(<Harness coverSrc={cover} gatefoldSrc={left} gatefoldRightSrc={right} />);
    const button = screen.getByRole("button", { name: "Open gatefold" });
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(button);
    const spread = dialog.querySelector<HTMLElement>(".gatefold-spread")!;
    const frontImg = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    const flyInAnim = animRecords.find((r) => r.el === frontImg && !r.cancelled)!;

    act(() => {
      flyInAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "waiting-ready");
    expect(spread).toHaveAttribute("data-state", "loading");
    expect(screen.getByRole("status")).toHaveTextContent("Opening gatefold...");

    fireEvent.load(screen.getByAltText("Test 3LP (right panel)"));
    expect(dialog).toHaveAttribute("data-phase", "waiting-ready");

    fireEvent.load(screen.getByAltText("Test 3LP (left panel)"));
    expect(spread).toHaveAttribute("data-state", "ready");
    expect(dialog).toHaveAttribute("data-phase", "opening");
  });

  it("plays reverse fold/float on Escape cancel event and closes instantly under prefers-reduced-motion", () => {
    const left = "https://i.discogs.com/demo/left-esc.jpg";
    const right = "https://i.discogs.com/demo/right-esc.jpg";
    const cover = "https://i.discogs.com/demo/cover-esc.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(40, 150, 1200, 600);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      return makeRect(0, 0, 0, 0);
    });

    const { unmount } = render(
      <Harness coverSrc={cover} gatefoldSrc={left} gatefoldRightSrc={right} />,
    );
    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open gatefold" });
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      if (!dialog.hasAttribute("open")) return;
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(button);
    const frontImg = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    fireEvent.load(screen.getByAltText("Test 3LP (right panel)"));
    fireEvent.load(screen.getByAltText("Test 3LP (left panel)"));
    act(() => {
      animRecords.find((r) => r.el === frontImg && !r.cancelled)!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    act(() => {
      animRecords.filter((r) => r.el === frontImg && !r.cancelled).pop()!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "open");

    // Escape key dispatches a cancelable "cancel" event on <dialog>.
    const cancelEvent = new Event("cancel", { cancelable: true });
    act(() => {
      dialog.dispatchEvent(cancelEvent);
    });
    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(dialog).toHaveAttribute("data-phase", "folding");

    act(() => {
      animRecords.filter((r) => r.el === frontImg && !r.cancelled).pop()!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "flying-out");
    act(() => {
      animRecords.filter((r) => r.el === frontImg && !r.cancelled).pop()!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(heroCover.style.visibility).toBe("");
    unmount();

    // Under prefers-reduced-motion, open and close are immediate with no WAAPI flight.
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const animCountBefore = animRecords.length;
    render(<Harness coverSrc={cover} gatefoldSrc={left} gatefoldRightSrc={right} />);
    const reducedHero = screen.getByTestId("release-hero-cover");
    const reducedBtn = screen.getByRole("button", { name: "Open gatefold" });
    const reducedDialog = reducedBtn.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    reducedDialog.showModal = () => reducedDialog.setAttribute("open", "");
    reducedDialog.close = () => {
      if (!reducedDialog.hasAttribute("open")) return;
      reducedDialog.removeAttribute("open");
      reducedDialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(reducedBtn);
    expect(reducedDialog).toHaveAttribute("data-phase", "open");
    expect(reducedHero.style.visibility).toBe("");
    expect(animRecords.length).toBe(animCountBefore);

    fireEvent.click(screen.getByRole("button", { name: "Close gatefold" }));
    expect(reducedDialog.hasAttribute("open")).toBe(false);
    expect(reducedDialog).toHaveAttribute("data-phase", "closed");
  });

  it("opens and closes a 3-panel trifold triptych from Front Cover with center-anchored staggered C-fold choreography", () => {
    const left = "https://i.discogs.com/demo/tri-left.jpg";
    const center = "https://i.discogs.com/demo/tri-center.jpg";
    const right = "https://i.discogs.com/demo/tri-right.jpg";
    const cover = "https://i.discogs.com/demo/front-cover.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(60, 150, 1200, 400);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      if (this.classList.contains("sleeve-stage")) {
        return makeRect(100, 120, 452, 246);
      }
      return makeRect(0, 0, 0, 0);
    });

    render(
      <Harness
        coverSrc={cover}
        gatefoldSrc={left}
        gatefoldCenterSrc={center}
        gatefoldRightSrc={right}
        gatefoldPanels={3}
      />,
    );

    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open trifold" });
    expect(button).toHaveTextContent("Trifold");
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      if (!dialog.hasAttribute("open")) return;
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(button);
    const spread = dialog.querySelector<HTMLElement>(".gatefold-spread")!;
    expect(dialog).toHaveAttribute("data-phase", "flying-in");
    expect(dialog).toHaveAttribute("data-panels", "3");
    expect(spread).toHaveAttribute("data-panels", "3");
    expect(spread).toHaveAttribute("data-paired", "true");
    expect(spread).toHaveAttribute("data-face", "front");
    expect(heroCover.style.visibility).toBe("hidden");

    const coverPanel = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    const flapBack = dialog.querySelector<HTMLElement>(".gatefold-flap-back")!;
    expect(flapBack).not.toBeNull();

    // Target center third: targetW = 1200 / 3 = 400, targetLeft = 60 + 400 = 460 -> dx = 100 - 460 = -360.00px.
    const flyInAnim = animRecords.find((r) => r.el === coverPanel && !r.cancelled)!;
    expect(flyInAnim.options.duration).toBe(340);
    expect(flyInAnim.keyframes[0].transform).toContain("translate3d(-360.00px, -30.00px, 0)");

    // Preload requires all 3 photos before ready.
    fireEvent.load(screen.getByAltText("Test 3LP (left panel)"));
    fireEvent.load(screen.getByAltText("Test 3LP (center panel)"));
    expect(spread).toHaveAttribute("data-state", "loading");
    fireEvent.load(screen.getByAltText("Test 3LP (right panel)"));
    expect(spread).toHaveAttribute("data-state", "ready");

    const leftImg = dialog.querySelector<HTMLImageElement>(".gatefold-left")!;
    const rightImg = dialog.querySelector<HTMLImageElement>(".gatefold-right")!;

    act(() => {
      flyInAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "opening");
    expect(coverPanel.style.transformOrigin).toBe("left center");
    expect(flapBack.style.transformOrigin).toBe("right center");

    const openCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    const openLeft = animRecords.filter((r) => r.el === leftImg && !r.cancelled).pop()!;
    const openFlap = animRecords.filter((r) => r.el === flapBack && !r.cancelled).pop()!;
    const openRight = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;

    expect(openCover.options.duration).toBe(620);
    expect(openCover.keyframes[0].transform).toBe("rotateY(0deg)");
    expect(openCover.keyframes[1].transform).toBe("rotateY(-180deg)");
    expect(openLeft.keyframes[0].transform).toBe("rotateY(180deg)");
    expect(openLeft.keyframes[1].transform).toBe("rotateY(0deg)");

    expect(openFlap.options.duration).toBe(620);
    expect(openFlap.options.delay).toBe(180);
    expect(openFlap.keyframes[0].transform).toBe("rotateY(0deg)");
    expect(openFlap.keyframes[1].transform).toBe("rotateY(180deg)");
    expect(openRight.options.delay).toBe(180);
    expect(openRight.keyframes[0].transform).toBe("rotateY(-180deg)");
    expect(openRight.keyframes[1].transform).toBe("rotateY(0deg)");

    act(() => {
      openFlap.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "open");
    expect(screen.getByRole("button", { name: "Zoom in (3×)" })).toHaveTextContent("3×");

    // Reverse stagger close: inner wing (0..240ms) then outer wing (120..360ms), then fly-out.
    fireEvent.click(screen.getByRole("button", { name: "Close trifold" }));
    expect(dialog).toHaveAttribute("data-phase", "folding");

    const foldFlap = animRecords.filter((r) => r.el === flapBack && !r.cancelled).pop()!;
    const foldRight = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;
    const foldCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    const foldLeft = animRecords.filter((r) => r.el === leftImg && !r.cancelled).pop()!;

    expect(foldFlap.options.duration).toBe(240);
    expect(foldFlap.keyframes[0].transform).toBe("rotateY(180.00deg)");
    expect(foldFlap.keyframes[1].transform).toBe("rotateY(0deg)");
    expect(foldRight.keyframes[1].transform).toBe("rotateY(-180deg)");

    expect(foldCover.options.duration).toBe(240);
    expect(foldCover.options.delay).toBe(120);
    expect(foldCover.keyframes[0].transform).toBe("rotateY(-180.00deg)");
    expect(foldCover.keyframes[1].transform).toBe("rotateY(0deg)");
    expect(foldLeft.options.delay).toBe(120);
    expect(foldLeft.keyframes[1].transform).toBe("rotateY(180deg)");

    act(() => {
      foldCover.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "flying-out");
    expect(flapBack.style.visibility).toBe("hidden");

    const flyOutAnim = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    expect(flyOutAnim.keyframes[1].transform).toContain("translate3d(-360.00px, -30.00px, 0)");

    act(() => {
      flyOutAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(heroCover.style.visibility).toBe("");
  });

  it("mirror-hinges a 3:1 panoramic trifold from Back Cover, handles early-interrupt close without dead delay, and respects reduced motion", () => {
    const spreadUrl = "https://i.discogs.com/demo/trifold-panoramic.jpg";
    const cover = "https://i.discogs.com/demo/front-cover.jpg";
    const backCover = "https://i.discogs.com/demo/back-cover.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(60, 150, 1200, 400);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      if (this.classList.contains("sleeve-stage")) {
        return makeRect(100, 120, 452, 246);
      }
      return makeRect(0, 0, 0, 0);
    });

    const { unmount } = render(
      <Harness
        coverSrc={cover}
        backCoverSrc={backCover}
        gatefoldSrc={spreadUrl}
        gatefoldPanels={3}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open trifold" });
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      if (!dialog.hasAttribute("open")) return;
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(button);
    const spread = dialog.querySelector<HTMLElement>(".gatefold-spread")!;
    expect(spread).toHaveAttribute("data-panels", "3");
    expect(spread).toHaveAttribute("data-paired", "false");
    expect(spread).toHaveAttribute("data-face", "back");

    const coverPanel = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    const flapBack = dialog.querySelector<HTMLElement>(".gatefold-flap-back")!;
    expect(coverPanel.getAttribute("src")).toBe(backCover);

    // Single panoramic 3:1 loads via center image, then mounts left & right wings.
    fireEvent.load(screen.getByAltText("Test 3LP (trifold interior)"));
    expect(spread).toHaveAttribute("data-state", "ready");
    const leftImg = dialog.querySelector<HTMLImageElement>(".gatefold-left")!;
    const rightImg = dialog.querySelector<HTMLImageElement>(".gatefold-right")!;
    expect(leftImg).not.toBeNull();
    expect(rightImg).not.toBeNull();

    const flyInAnim = animRecords.find((r) => r.el === coverPanel && !r.cancelled)!;
    act(() => {
      flyInAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "opening");
    expect(coverPanel.style.transformOrigin).toBe("right center");
    expect(flapBack.style.transformOrigin).toBe("left center");

    const openCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    const openRight = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;
    const openFlap = animRecords.filter((r) => r.el === flapBack && !r.cancelled).pop()!;
    const openLeft = animRecords.filter((r) => r.el === leftImg && !r.cancelled).pop()!;

    expect(openCover.keyframes[1].transform).toBe("rotateY(180deg)");
    expect(openRight.keyframes[0].transform).toBe("rotateY(-180deg)");
    expect(openFlap.options.delay).toBe(180);
    expect(openFlap.keyframes[1].transform).toBe("rotateY(-180deg)");
    expect(openLeft.options.delay).toBe(180);
    expect(openLeft.keyframes[0].transform).toBe("rotateY(180deg)");

    // Interrupt mid-opening BEFORE inner wing has moved (flap at 0deg, left at 180deg).
    coverPanel.style.transform = "rotateY(90deg)";
    rightImg.style.transform = "rotateY(-90deg)";
    flapBack.style.transform = "rotateY(0deg)";
    leftImg.style.transform = "rotateY(180deg)";
    fireEvent.click(screen.getByRole("button", { name: "Close trifold" }));
    expect(dialog).toHaveAttribute("data-phase", "folding");

    const foldCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    expect(foldCover.options.delay).toBe(0);
    expect(foldCover.keyframes[0].transform).toBe("rotateY(90.00deg)");
    expect(foldCover.keyframes[1].transform).toBe("rotateY(0deg)");

    act(() => {
      foldCover.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    act(() => {
      animRecords
        .filter((r) => r.el === coverPanel && !r.cancelled)
        .pop()!
        .anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(heroCover.style.visibility).toBe("");
    expect(screen.getByTestId("hero-cover-flipper")).toHaveAttribute("data-cover-face", "back");
    unmount();

    // Reduced motion jumps straight to open and closes immediately.
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const animBefore = animRecords.length;
    render(<Harness coverSrc={cover} gatefoldSrc={spreadUrl} gatefoldPanels={3} />);
    const reducedBtn = screen.getByRole("button", { name: "Open trifold" });
    const reducedDialog = reducedBtn.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    reducedDialog.showModal = () => reducedDialog.setAttribute("open", "");
    reducedDialog.close = () => {
      if (!reducedDialog.hasAttribute("open")) return;
      reducedDialog.removeAttribute("open");
      reducedDialog.dispatchEvent(new Event("close"));
    };
    fireEvent.click(reducedBtn);
    expect(reducedDialog).toHaveAttribute("data-phase", "open");
    expect(animRecords.length).toBe(animBefore);
    fireEvent.click(screen.getByRole("button", { name: "Close trifold" }));
    expect(reducedDialog.hasAttribute("open")).toBe(false);
  });

  it("restores stage cover visibility if unmounted mid-flight", () => {
    const left = "https://i.discogs.com/demo/left-unmount.jpg";
    const cover = "https://i.discogs.com/demo/cover-unmount.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(40, 150, 1200, 600);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      return makeRect(0, 0, 0, 0);
    });

    const { unmount } = render(<Harness coverSrc={cover} gatefoldSrc={left} />);
    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open gatefold" });
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => dialog.removeAttribute("open");

    fireEvent.click(button);
    expect(heroCover.style.visibility).toBe("hidden");
    unmount();
    expect(heroCover.style.visibility).toBe("");
  });

  it("floats back cover to left half, mirror-hinges right panel open/shut (paired), and restores back cover on stage", () => {
    const left = "https://i.discogs.com/demo/back-paired-left.jpg";
    const right = "https://i.discogs.com/demo/back-paired-right.jpg";
    const cover = "https://i.discogs.com/demo/front-cover.jpg";
    const backCover = "https://i.discogs.com/demo/back-cover.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(40, 150, 1200, 600);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      if (this.classList.contains("sleeve-stage")) {
        return makeRect(100, 120, 452, 246);
      }
      return makeRect(0, 0, 0, 0);
    });

    render(
      <Harness
        coverSrc={cover}
        backCoverSrc={backCover}
        gatefoldSrc={left}
        gatefoldRightSrc={right}
      />,
    );

    // Flip the stage sleeve to Back Cover first.
    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    const flipper = screen.getByTestId("hero-cover-flipper");
    expect(flipper).toHaveAttribute("data-cover-face", "back");

    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open gatefold" });
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      if (!dialog.hasAttribute("open")) return;
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(button);
    const spread = dialog.querySelector<HTMLElement>(".gatefold-spread")!;
    expect(dialog).toHaveAttribute("data-phase", "flying-in");
    expect(spread).toHaveAttribute("data-phase", "flying-in");
    expect(spread).toHaveAttribute("data-face", "back");
    expect(spread).toHaveAttribute("data-paired", "true");
    expect(heroCover.style.visibility).toBe("hidden");

    const coverPanel = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    expect(coverPanel).not.toBeNull();
    expect(coverPanel.getAttribute("src")).toBe(backCover);

    // Target left half: dx = 100 - 40 = 60.00px, dy = 120 - 150 = -30.00px.
    const flyInAnim = animRecords.find((r) => r.el === coverPanel && !r.cancelled)!;
    expect(flyInAnim).toBeDefined();
    expect(flyInAnim.options.duration).toBe(340);
    expect(flyInAnim.keyframes[0].transform).toContain("translate3d(60.00px, -30.00px, 0)");

    fireEvent.load(screen.getByAltText("Test 3LP (right panel)"));
    fireEvent.load(screen.getByAltText("Test 3LP (left panel)"));
    expect(spread).toHaveAttribute("data-state", "ready");

    const leftImg = dialog.querySelector<HTMLImageElement>(".gatefold-left")!;
    const rightImg = dialog.querySelector<HTMLImageElement>(".gatefold-right")!;

    act(() => {
      flyInAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "opening");
    expect(coverPanel.style.transformOrigin).toBe("right center");

    const openCoverAnim = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    expect(openCoverAnim.options.duration).toBe(680);
    expect(openCoverAnim.keyframes[0].transform).toBe("rotateY(0deg)");
    expect(openCoverAnim.keyframes[1].transform).toBe("rotateY(180deg)");

    const openRightAnim = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;
    expect(openRightAnim.keyframes[0].transform).toBe("rotateY(-180deg)");
    expect(openRightAnim.keyframes[1].transform).toBe("rotateY(0deg)");
    // Left interior panel rests stationary underneath the Back Cover.
    expect(animRecords.filter((r) => r.el === leftImg)).toHaveLength(0);

    act(() => {
      openCoverAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "open");
    expect(coverPanel.style.transform).toBe("rotateY(180deg)");
    expect(rightImg.style.transform).toBe("rotateY(0deg)");

    // Close folds right panel back to -180deg and Back Cover back to 0deg, then flies to stage left-half rect.
    fireEvent.click(screen.getByRole("button", { name: "Close gatefold" }));
    expect(dialog).toHaveAttribute("data-phase", "folding");
    expect(coverPanel.style.transformOrigin).toBe("right center");

    const foldCoverAnim = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    expect(foldCoverAnim.options.duration).toBe(280);
    expect(foldCoverAnim.keyframes[0].transform).toBe("rotateY(180.00deg)");
    expect(foldCoverAnim.keyframes[1].transform).toBe("rotateY(0deg)");

    const foldRightAnim = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;
    expect(foldRightAnim.keyframes[0].transform).toBe("rotateY(0.00deg)");
    expect(foldRightAnim.keyframes[1].transform).toBe("rotateY(-180deg)");
    expect(animRecords.filter((r) => r.el === leftImg)).toHaveLength(0);

    act(() => {
      foldCoverAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "flying-out");
    expect(leftImg.style.visibility).toBe("hidden");
    expect(rightImg.style.visibility).toBe("hidden");

    const flyOutAnim = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    expect(flyOutAnim.options.duration).toBe(240);
    expect(flyOutAnim.keyframes[1].transform).toContain("translate3d(60.00px, -30.00px, 0)");

    act(() => {
      flyOutAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(dialog).toHaveAttribute("data-phase", "closed");
    expect(heroCover.style.visibility).toBe("");
    expect(flipper).toHaveAttribute("data-cover-face", "back");
  });

  it("handles single-spread Back Cover gatefold waiting-ready placement, mid-flight/mid-opening interrupts, cover=null, and reduced motion", () => {
    const spreadUrl = "https://i.discogs.com/demo/single-spread.jpg";
    const backCover = "https://i.discogs.com/demo/single-back.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(40, 150, 1200, 600);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      return makeRect(0, 0, 0, 0);
    });

    // Also verifies cover={null} with backCover set still animates smoothly.
    const { unmount } = render(
      <Harness coverSrc={null} backCoverSrc={backCover} gatefoldSrc={spreadUrl} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open gatefold" });
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      if (!dialog.hasAttribute("open")) return;
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    // 1. Mid-flight Escape interrupt during flying-in hands off straight to flying-out (220ms).
    fireEvent.click(button);
    expect(dialog).toHaveAttribute("data-phase", "flying-in");
    let coverPanel = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    expect(coverPanel.getAttribute("src")).toBe(backCover);
    const interruptEvent = new Event("cancel", { cancelable: true });
    act(() => {
      dialog.dispatchEvent(interruptEvent);
    });
    expect(interruptEvent.defaultPrevented).toBe(true);
    expect(dialog).toHaveAttribute("data-phase", "flying-out");
    const interruptFlyOut = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    expect(interruptFlyOut.options.duration).toBe(220);
    expect(interruptFlyOut.keyframes[1].transform).toContain("translate3d(60.00px, -30.00px, 0)");
    act(() => {
      interruptFlyOut.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(heroCover.style.visibility).toBe("");

    // 2. Single-spread waiting-ready places status on the uncovered right half, then opens & handles mid-opening close.
    fireEvent.click(button);
    const spread = dialog.querySelector<HTMLElement>(".gatefold-spread")!;
    expect(spread).toHaveAttribute("data-paired", "false");
    expect(spread).toHaveAttribute("data-face", "back");
    coverPanel = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    const flyInAnim = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    act(() => {
      flyInAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "waiting-ready");
    const statusEl = screen.getByRole("status");
    expect(statusEl).toHaveTextContent("Opening gatefold...");
    expect(statusEl.className).toContain("left-1/2 right-0");

    fireEvent.load(screen.getByAltText("Test 3LP (gatefold interior)"));
    expect(dialog).toHaveAttribute("data-phase", "opening");
    const rightImg = dialog.querySelector<HTMLImageElement>(".gatefold-right")!;
    const leftImg = dialog.querySelector<HTMLImageElement>(".gatefold-left")!;
    expect(leftImg).not.toBeNull();
    expect(animRecords.filter((r) => r.el === leftImg)).toHaveLength(0);

    // Simulate wraparound computed rotateY near +180deg (-179.5deg) and interrupt mid-opening.
    coverPanel.style.transform = "rotateY(-179.5deg)";
    rightImg.style.transform = "rotateY(-12deg)";
    fireEvent.click(screen.getByRole("button", { name: "Close gatefold" }));
    expect(dialog).toHaveAttribute("data-phase", "folding");
    const midFoldCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    const midFoldRight = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;
    expect(midFoldCover.keyframes[0].transform).toBe("rotateY(180.00deg)");
    expect(midFoldCover.keyframes[1].transform).toBe("rotateY(0deg)");
    expect(midFoldRight.keyframes[0].transform).toBe("rotateY(-12.00deg)");
    expect(midFoldRight.keyframes[1].transform).toBe("rotateY(-180deg)");

    act(() => {
      midFoldCover.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "flying-out");
    act(() => {
      animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(heroCover.style.visibility).toBe("");
    unmount();

    // 3. Reduced motion opens and closes immediately from Back Cover with zero WAAPI animations.
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const animCountBefore = animRecords.length;
    render(<Harness coverSrc={null} backCoverSrc={backCover} gatefoldSrc={spreadUrl} />);
    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    const reducedHero = screen.getByTestId("release-hero-cover");
    const reducedBtn = screen.getByRole("button", { name: "Open gatefold" });
    const reducedDialog = reducedBtn.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    reducedDialog.showModal = () => reducedDialog.setAttribute("open", "");
    reducedDialog.close = () => {
      if (!reducedDialog.hasAttribute("open")) return;
      reducedDialog.removeAttribute("open");
      reducedDialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(reducedBtn);
    expect(reducedDialog).toHaveAttribute("data-phase", "open");
    expect(reducedDialog.querySelector(".gatefold-spread")).toHaveAttribute("data-face", "back");
    expect(reducedHero.style.visibility).toBe("");
    expect(animRecords.length).toBe(animCountBefore);

    fireEvent.click(screen.getByRole("button", { name: "Close gatefold" }));
    expect(reducedDialog.hasAttribute("open")).toBe(false);
    expect(reducedDialog).toHaveAttribute("data-phase", "closed");
  });

  it("opens and closes a 3-panel trifold triptych from Front Cover with center-anchored staggered C-fold choreography", () => {
    const left = "https://i.discogs.com/demo/tri-left.jpg";
    const center = "https://i.discogs.com/demo/tri-center.jpg";
    const right = "https://i.discogs.com/demo/tri-right.jpg";
    const cover = "https://i.discogs.com/demo/front-cover.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(60, 150, 1200, 400);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      if (this.classList.contains("sleeve-stage")) {
        return makeRect(100, 120, 452, 246);
      }
      return makeRect(0, 0, 0, 0);
    });

    render(
      <Harness
        coverSrc={cover}
        gatefoldSrc={left}
        gatefoldCenterSrc={center}
        gatefoldRightSrc={right}
        gatefoldPanels={3}
      />,
    );

    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open trifold" });
    expect(button).toHaveTextContent("Trifold");
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      if (!dialog.hasAttribute("open")) return;
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(button);
    const spread = dialog.querySelector<HTMLElement>(".gatefold-spread")!;
    expect(dialog).toHaveAttribute("data-phase", "flying-in");
    expect(dialog).toHaveAttribute("data-panels", "3");
    expect(spread).toHaveAttribute("data-panels", "3");
    expect(spread).toHaveAttribute("data-paired", "true");
    expect(spread).toHaveAttribute("data-face", "front");
    expect(heroCover.style.visibility).toBe("hidden");

    const coverPanel = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    const flapBack = dialog.querySelector<HTMLElement>(".gatefold-flap-back")!;
    expect(flapBack).not.toBeNull();

    // Target center third: targetW = 1200 / 3 = 400, targetLeft = 60 + 400 = 460 -> dx = 100 - 460 = -360.00px.
    const flyInAnim = animRecords.find((r) => r.el === coverPanel && !r.cancelled)!;
    expect(flyInAnim.options.duration).toBe(340);
    expect(flyInAnim.keyframes[0].transform).toContain("translate3d(-360.00px, -30.00px, 0)");

    // Preload requires all 3 photos before ready.
    fireEvent.load(screen.getByAltText("Test 3LP (left panel)"));
    fireEvent.load(screen.getByAltText("Test 3LP (center panel)"));
    expect(spread).toHaveAttribute("data-state", "loading");
    fireEvent.load(screen.getByAltText("Test 3LP (right panel)"));
    expect(spread).toHaveAttribute("data-state", "ready");

    const leftImg = dialog.querySelector<HTMLImageElement>(".gatefold-left")!;
    const rightImg = dialog.querySelector<HTMLImageElement>(".gatefold-right")!;

    act(() => {
      flyInAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "opening");
    expect(coverPanel.style.transformOrigin).toBe("left center");
    expect(flapBack.style.transformOrigin).toBe("right center");

    const openCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    const openLeft = animRecords.filter((r) => r.el === leftImg && !r.cancelled).pop()!;
    const openFlap = animRecords.filter((r) => r.el === flapBack && !r.cancelled).pop()!;
    const openRight = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;

    expect(openCover.options.duration).toBe(620);
    expect(openCover.keyframes[0].transform).toBe("rotateY(0deg)");
    expect(openCover.keyframes[1].transform).toBe("rotateY(-180deg)");
    expect(openLeft.keyframes[0].transform).toBe("rotateY(180deg)");
    expect(openLeft.keyframes[1].transform).toBe("rotateY(0deg)");

    expect(openFlap.options.duration).toBe(620);
    expect(openFlap.options.delay).toBe(180);
    expect(openFlap.keyframes[0].transform).toBe("rotateY(0deg)");
    expect(openFlap.keyframes[1].transform).toBe("rotateY(180deg)");
    expect(openRight.options.delay).toBe(180);
    expect(openRight.keyframes[0].transform).toBe("rotateY(-180deg)");
    expect(openRight.keyframes[1].transform).toBe("rotateY(0deg)");

    act(() => {
      openFlap.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "open");
    expect(screen.getByRole("button", { name: "Zoom in (3×)" })).toHaveTextContent("3×");

    // Reverse stagger close: inner wing (0..240ms) then outer wing (120..360ms), then fly-out.
    fireEvent.click(screen.getByRole("button", { name: "Close trifold" }));
    expect(dialog).toHaveAttribute("data-phase", "folding");

    const foldFlap = animRecords.filter((r) => r.el === flapBack && !r.cancelled).pop()!;
    const foldRight = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;
    const foldCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    const foldLeft = animRecords.filter((r) => r.el === leftImg && !r.cancelled).pop()!;

    expect(foldFlap.options.duration).toBe(240);
    expect(foldFlap.keyframes[0].transform).toBe("rotateY(180.00deg)");
    expect(foldFlap.keyframes[1].transform).toBe("rotateY(0deg)");
    expect(foldRight.keyframes[1].transform).toBe("rotateY(-180deg)");

    expect(foldCover.options.duration).toBe(240);
    expect(foldCover.options.delay).toBe(120);
    expect(foldCover.keyframes[0].transform).toBe("rotateY(-180.00deg)");
    expect(foldCover.keyframes[1].transform).toBe("rotateY(0deg)");
    expect(foldLeft.options.delay).toBe(120);
    expect(foldLeft.keyframes[1].transform).toBe("rotateY(180deg)");

    act(() => {
      foldCover.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "flying-out");
    expect(flapBack.style.visibility).toBe("hidden");

    const flyOutAnim = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    expect(flyOutAnim.keyframes[1].transform).toContain("translate3d(-360.00px, -30.00px, 0)");

    act(() => {
      flyOutAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(heroCover.style.visibility).toBe("");
  });

  it("mirror-hinges a 3:1 panoramic trifold from Back Cover, handles early-interrupt close without dead delay, and respects reduced motion", () => {
    const spreadUrl = "https://i.discogs.com/demo/trifold-panoramic.jpg";
    const cover = "https://i.discogs.com/demo/front-cover.jpg";
    const backCover = "https://i.discogs.com/demo/back-cover.jpg";

    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("gatefold-spread")) {
        return makeRect(60, 150, 1200, 400);
      }
      if (this.classList.contains("hero-cover")) {
        return makeRect(100, 120, 232, 232);
      }
      if (this.classList.contains("sleeve-stage")) {
        return makeRect(100, 120, 452, 246);
      }
      return makeRect(0, 0, 0, 0);
    });

    const { unmount } = render(
      <Harness
        coverSrc={cover}
        backCoverSrc={backCover}
        gatefoldSrc={spreadUrl}
        gatefoldPanels={3}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show back cover" }));
    const heroCover = screen.getByTestId("release-hero-cover");
    const button = screen.getByRole("button", { name: "Open trifold" });
    const dialog = button.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => {
      if (!dialog.hasAttribute("open")) return;
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new Event("close"));
    };

    fireEvent.click(button);
    const spread = dialog.querySelector<HTMLElement>(".gatefold-spread")!;
    expect(spread).toHaveAttribute("data-panels", "3");
    expect(spread).toHaveAttribute("data-paired", "false");
    expect(spread).toHaveAttribute("data-face", "back");

    const coverPanel = dialog.querySelector<HTMLImageElement>(".gatefold-front")!;
    const flapBack = dialog.querySelector<HTMLElement>(".gatefold-flap-back")!;
    expect(coverPanel.getAttribute("src")).toBe(backCover);

    // Single panoramic 3:1 loads via center image, then mounts left & right wings.
    fireEvent.load(screen.getByAltText("Test 3LP (trifold interior)"));
    expect(spread).toHaveAttribute("data-state", "ready");
    const leftImg = dialog.querySelector<HTMLImageElement>(".gatefold-left")!;
    const rightImg = dialog.querySelector<HTMLImageElement>(".gatefold-right")!;
    expect(leftImg).not.toBeNull();
    expect(rightImg).not.toBeNull();

    const flyInAnim = animRecords.find((r) => r.el === coverPanel && !r.cancelled)!;
    act(() => {
      flyInAnim.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog).toHaveAttribute("data-phase", "opening");
    expect(coverPanel.style.transformOrigin).toBe("right center");
    expect(flapBack.style.transformOrigin).toBe("left center");

    const openCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    const openRight = animRecords.filter((r) => r.el === rightImg && !r.cancelled).pop()!;
    const openFlap = animRecords.filter((r) => r.el === flapBack && !r.cancelled).pop()!;
    const openLeft = animRecords.filter((r) => r.el === leftImg && !r.cancelled).pop()!;

    expect(openCover.keyframes[1].transform).toBe("rotateY(180deg)");
    expect(openRight.keyframes[0].transform).toBe("rotateY(-180deg)");
    expect(openFlap.options.delay).toBe(180);
    expect(openFlap.keyframes[1].transform).toBe("rotateY(-180deg)");
    expect(openLeft.options.delay).toBe(180);
    expect(openLeft.keyframes[0].transform).toBe("rotateY(180deg)");

    // Interrupt mid-opening BEFORE inner wing has moved (flap at 0deg, left at 180deg).
    coverPanel.style.transform = "rotateY(90deg)";
    rightImg.style.transform = "rotateY(-90deg)";
    flapBack.style.transform = "rotateY(0deg)";
    leftImg.style.transform = "rotateY(180deg)";
    fireEvent.click(screen.getByRole("button", { name: "Close trifold" }));
    expect(dialog).toHaveAttribute("data-phase", "folding");

    const foldCover = animRecords.filter((r) => r.el === coverPanel && !r.cancelled).pop()!;
    expect(foldCover.options.delay).toBe(0);
    expect(foldCover.keyframes[0].transform).toBe("rotateY(90.00deg)");
    expect(foldCover.keyframes[1].transform).toBe("rotateY(0deg)");

    act(() => {
      foldCover.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    act(() => {
      animRecords
        .filter((r) => r.el === coverPanel && !r.cancelled)
        .pop()!
        .anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(heroCover.style.visibility).toBe("");
    expect(screen.getByTestId("hero-cover-flipper")).toHaveAttribute("data-cover-face", "back");
    unmount();

    // Reduced motion jumps straight to open and closes immediately.
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const animBefore = animRecords.length;
    render(<Harness coverSrc={cover} gatefoldSrc={spreadUrl} gatefoldPanels={3} />);
    const reducedBtn = screen.getByRole("button", { name: "Open trifold" });
    const reducedDialog = reducedBtn.parentElement!.querySelector("dialog")! as HTMLDialogElement;
    reducedDialog.showModal = () => reducedDialog.setAttribute("open", "");
    reducedDialog.close = () => {
      if (!reducedDialog.hasAttribute("open")) return;
      reducedDialog.removeAttribute("open");
      reducedDialog.dispatchEvent(new Event("close"));
    };
    fireEvent.click(reducedBtn);
    expect(reducedDialog).toHaveAttribute("data-phase", "open");
    expect(animRecords.length).toBe(animBefore);
    fireEvent.click(screen.getByRole("button", { name: "Close trifold" }));
    expect(reducedDialog.hasAttribute("open")).toBe(false);
  });

  it("marks the CDs and DVDs packed with the vinyl so they draw smaller than the LP", () => {
    const boxSet = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: ["Deluxe Edition"] },
      { name: "Vinyl", qty: "1", text: "White", descriptions: ["LP", "Album"] },
      { name: "CD", qty: "1", text: "", descriptions: ["Album"] },
      { name: "DVD", qty: "1", text: "", descriptions: [] },
    ]);
    const { container } = render(<Harness pressing={boxSet} />);
    const packed = (i: number) =>
      container.querySelector(`[data-disc-idx="${i}"]`)?.getAttribute("data-packed");
    expect([packed(0), packed(1), packed(2)]).toEqual([null, "CD", "DVD"]);
  });

  it("lays a cassette flat in a landscape case with a tape shell per cassette standing out of the top", () => {
    const stage = (
      formats: Parameters<typeof parseVinylPressing>[0],
      props: { initialIsPlayingPreview?: boolean; initialPlayingDiscIdx?: number } = {},
    ) => {
      const spec = parseVinylPressing(formats);
      // The detail pages hand cassettes to the stage without discs to pull out.
      const pressing = spec.hasDisc ? spec : { ...spec, discs: [] };
      const { container, unmount } = render(<Harness pressing={pressing} {...props} />);
      const stageEl = container.querySelector<HTMLElement>(".sleeve-stage");
      const result = {
        shells: container.querySelectorAll(".cassette-shell").length,
        spinning: Array.from(container.querySelectorAll(".cassette-shell[data-spinning]")).map((el) =>
          el.getAttribute("data-shell-idx"),
        ),
        caseKind: container.querySelector('[data-testid="cassette-case"]')?.getAttribute("data-case") ?? null,
        lpEdge: container.querySelector(".pkg-edge-right") !== null,
        lpBoxSpine: container.querySelector(".pkg-spine") !== null,
        stageClass: stageEl?.className ?? "",
        stageH: stageEl?.style.getPropertyValue("--cas-stage-h") ?? "",
        sizerH:
          container.querySelector<HTMLElement>(".sleeve-stage-sizer")?.style.getPropertyValue("--base-h") ?? "",
      };
      unmount();
      return result;
    };
    const tape = { name: "Cassette", qty: "1", text: "", descriptions: ["Album"] };
    const single = stage([tape]);
    expect(single).toMatchObject({ shells: 1, caseKind: "norelco", lpEdge: false, spinning: [] });
    expect(single.stageClass).toContain("has-cassette");
    expect(single.sizerH).toBe(single.stageH);

    const double = stage([{ ...tape, qty: "2" }]);
    expect(double).toMatchObject({ shells: 2, caseKind: "box", lpEdge: false });
    expect(parseFloat(double.stageH)).toBeGreaterThan(parseFloat(single.stageH));
    expect(stage([{ ...tape, qty: "5" }])).toMatchObject({ shells: 3, caseKind: "box", lpBoxSpine: false });
    expect(
      stage([{ ...tape, qty: "2" }], { initialIsPlayingPreview: true, initialPlayingDiscIdx: 1 }).spinning,
    ).toEqual(["1"]);

    expect(stage([{ name: "Vinyl", qty: "2", text: "", descriptions: ["LP"] }])).toMatchObject({
      shells: 0,
      caseKind: null,
      lpEdge: true,
    });
    expect(stage([{ name: "File", qty: "2", text: "", descriptions: ["FLAC"] }])).toMatchObject({
      shells: 0,
      caseKind: null,
      lpEdge: false,
    });

    // Photos of the real shells replace the drawing: side A of each tape when both sides are shown.
    const photographed = parseVinylPressing([{ ...tape, qty: "2" }]);
    const { container } = render(
      <Harness
        pressing={{ ...photographed, discs: [], shellImages: ["/1a.jpg", "/1b.jpg", "/2a.jpg", "/2b.jpg"] }}
      />,
    );
    const photoOf = (i: number) =>
      container
        .querySelector(`.cassette-shell[data-shell-idx="${i}"] [data-testid="cassette-shell-photo"]`)
        ?.getAttribute("href");
    expect([photoOf(0), photoOf(1)]).toEqual(["/1a.jpg", "/2a.jpg"]);
  });

  it("slides every standing tape shell back down into its case before the cassette stage closes", async () => {
    const spec = parseVinylPressing([{ name: "Cassette", qty: "2", text: "", descriptions: ["Album"] }]);
    const handleRef = createRef<VinylStageHandle | null>();
    const { container } = render(<Harness pressing={{ ...spec, discs: [] }} stageHandleRef={handleRef} />);
    const g = cassetteStageGeometry(2, true);

    let settled = false;
    let retract: Promise<void> = Promise.resolve();
    await act(async () => {
      retract = handleRef.current!.retractDiscs().then(() => {
        settled = true;
      });
      await Promise.resolve();
    });
    const sinks = animRecords.filter((r) => r.el.classList.contains("cassette-shell"));
    expect(sinks).toHaveLength(2);
    for (const rec of sinks) {
      const i = Number(rec.el.getAttribute("data-shell-idx"));
      expect(rec.keyframes[rec.keyframes.length - 1]).toMatchObject({
        transform: `translateY(${g.rise + i * g.step}px)`,
        opacity: 0,
      });
    }
    expect(settled).toBe(false);

    await act(async () => {
      sinks.forEach((rec) => rec.anim.onfinish?.({} as AnimationPlaybackEvent));
      await retract;
    });
    expect(settled).toBe(true);
    expect(container.querySelectorAll(".cassette-shell")).toHaveLength(2);
  });

  it("keeps the cassette case at a Norelco case's shape and hides each shell inside it until it rises", () => {
    for (const [count, boxed] of [
      [1, false],
      [2, true],
      [3, true],
    ] as const) {
      const g = cassetteStageGeometry(count, boxed);
      expect(g.caseW / g.caseH).toBeCloseTo(109 / 69, 1);
      // Sunk by its lift, a shell's top meets the case's top edge, so it must fit within the case.
      expect(g.shellH).toBeLessThanOrEqual(g.caseH);
      expect(g.shellX).toBeGreaterThanOrEqual(0);
      // Risen, the front shell shows its label and reel window (the top 62% of a shell).
      expect(g.rise / g.shellH).toBeGreaterThanOrEqual(0.62);
      expect(g.height).toBe(g.caseH + g.rise + (g.shells - 1) * g.step);
    }
    const box = cassetteStageGeometry(2, true);
    expect(box.artX * 2 + box.art).toBe(box.caseW);
    // The Norelco case keeps the art at its left and leaves the rest for the J-card panel.
    const norelco = cassetteStageGeometry(1, false);
    expect(norelco.artX).toBe(norelco.artY);
    expect(norelco.caseW - norelco.art - norelco.artX * 2).toBeGreaterThan(norelco.art / 2);
  });

  it("paginates mega-box sets (>8 discs) into 8-disc fans with pager controls and no pager for <=8", () => {
    const box8 = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "8", text: "180 gram", descriptions: ["LP"] },
    ]);
    const eightView = render(<Harness releaseId={808} pressing={box8} />);
    expect(eightView.queryByTestId("stage-disc-pager")).toBeNull();
    expect(eightView.container.querySelectorAll(".vinyl-disc")).toHaveLength(8);
    eightView.unmount();

    const box16 = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "16", text: "180 gram", descriptions: ["LP"] },
    ]);
    const view16 = render(
      <Harness
        releaseId={1616}
        pressing={box16}
        initialPlayingDiscIdx={14}
        initialIsPlayingPreview={true}
      />,
    );
    expect(view16.container.querySelectorAll(".vinyl-disc")).toHaveLength(8);
    const pager16 = view16.getByTestId("stage-disc-pager");
    const pageButtons16 = Array.from(pager16.querySelectorAll("button"));
    expect(pageButtons16.map((b) => b.textContent?.trim())).toEqual(["LPs 1–8", "LPs 9–16"]);
    expect(pageButtons16[0]).toHaveAttribute("aria-pressed", "true");
    // Inactive page pill containing playingDiscIdx=14 shows now-playing-dot
    expect(pageButtons16[1].querySelector(".now-playing-dot")).toHaveAttribute(
      "data-playing",
      "true",
    );
    expect(
      view16.getByText("16 LPs · Showing 1–8 · Click or drag any disc out to inspect"),
    ).toBeInTheDocument();

    // Switch to page 2 -> shows discs 8..15 (LP 9..LP 16)
    fireEvent.click(pageButtons16[1]);
    const indices = Array.from(view16.container.querySelectorAll(".vinyl-disc"))
      .map((el) => Number(el.getAttribute("data-disc-idx")))
      .sort((a, b) => a - b);
    expect(indices).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
    expect(
      view16.container.querySelector('[data-swatch-idx="14"]')?.textContent?.trim(),
    ).toBe("LP 15");
    expect(
      view16.getByText("16 LPs · Showing 9–16 · Click or drag any disc out to inspect"),
    ).toBeInTheDocument();
    expect(pageButtons16[1].querySelector(".now-playing-dot")).toBeNull();
    view16.unmount();

    // Auto-switch to the page containing activeDiscIdx={14}
    const autoView = render(<Harness releaseId={1617} pressing={box16} initialActive={14} />);
    const autoPagerBtns = Array.from(autoView.getByTestId("stage-disc-pager").querySelectorAll("button"));
    expect(autoPagerBtns[1]).toHaveAttribute("aria-pressed", "true");
    expect(autoView.container.querySelector('[data-disc-idx="14"]')).toHaveAttribute(
      "data-disc-layer",
      "foreground",
    );
    expect(autoView.getByText(/LP 15 · Classic Black/)).toBeInTheDocument();
    autoView.unmount();

    // 46×LP uses compact range labels 1–8..41–46
    const box46 = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "46", text: "180 gram", descriptions: ["LP"] },
    ]);
    const view46 = render(<Harness releaseId={4646} pressing={box46} />);
    expect(
      Array.from(view46.getByTestId("stage-disc-pager").querySelectorAll("button")).map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(["1–8", "9–16", "17–24", "25–32", "33–40", "41–46"]);
    expect(view46.container.querySelectorAll(".vinyl-disc")).toHaveLength(8);
  });

  it("tags compound vinyl sizes on stage discs, sleeves, swatches, and SVGs without shrinking standalone 7-inch singles", () => {
    const twoLpPlus7 = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: "Obsidian Black", descriptions: ["LP", "Album"] },
      { name: "Vinyl", qty: "1", text: "Amber Gold", descriptions: ['7"', "45 RPM", "Single"] },
    ]);
    const sides: DiscSideGroup[][] = [
      [{ side: "Side A", tracks: [] }, { side: "Side B", tracks: [] }],
      [{ side: "Side C", tracks: [] }, { side: "Side D", tracks: [] }],
      [{ side: "Side E", tracks: [] }, { side: "Side F", tracks: [] }],
    ];
    const view2plus7 = render(
      <Harness releaseId={9001} pressing={twoLpPlus7} discSides={sides} />,
    );
    const stageEl = view2plus7.container.querySelector(".sleeve-stage")!;
    expect(stageEl).toHaveAttribute("data-sleeve-size", "12in");
    expect(stageEl).toHaveAttribute("data-has-small-vinyl", "true");
    const discSizeAttr = (i: number) =>
      view2plus7.container.querySelector(`[data-disc-idx="${i}"]`)?.getAttribute("data-disc-size");
    expect([discSizeAttr(0), discSizeAttr(1), discSizeAttr(2)]).toEqual([null, null, "7in"]);
    expect(
      Array.from(view2plus7.container.querySelectorAll("[data-swatch-idx]")).map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(["LP 1 · Obsidian Black", "LP 2 · Obsidian Black", '7" · Amber Gold']);
    const disc2Svg = view2plus7.container.querySelector('[data-disc-idx="2"] svg')!;
    expect(disc2Svg).toHaveAttribute("data-disc-size", "7in");
    expect(disc2Svg.textContent).toContain("SIDE E");
    expect(disc2Svg.textContent).toContain('7"');
    expect(disc2Svg.textContent).toContain("45 RPM");
    view2plus7.unmount();

    // Standalone 7" does not shrink inside its 7in sleeve
    const solo7 = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Emerald", descriptions: ['7"', "45 RPM", "Single"] },
    ]);
    const viewSolo7 = render(<Harness releaseId={9004} pressing={solo7} />);
    const soloStage = viewSolo7.container.querySelector(".sleeve-stage")!;
    expect(soloStage).toHaveAttribute("data-sleeve-size", "7in");
    expect(soloStage.getAttribute("data-has-small-vinyl")).toBeNull();
    expect(
      viewSolo7.container.querySelector('[data-disc-idx="0"]')?.getAttribute("data-disc-size"),
    ).toBeNull();
    expect(viewSolo7.container.querySelector('[data-disc-idx="0"] svg')).toHaveAttribute(
      "data-disc-size",
      "7in",
    );
    viewSolo7.unmount();

    // 10" + 7" sets sleeve to 10in and tags only the 7" disc
    const tenPlus7 = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Cobalt", descriptions: ['10"', "EP"] },
      { name: "Vinyl", qty: "1", text: "Crimson", descriptions: ['7"', "45 RPM"] },
    ]);
    const viewTenPlus7 = render(<Harness releaseId={9005} pressing={tenPlus7} />);
    const stage10 = viewTenPlus7.container.querySelector(".sleeve-stage")!;
    expect(stage10).toHaveAttribute("data-sleeve-size", "10in");
    expect(stage10).toHaveAttribute("data-has-small-vinyl", "true");
    expect(
      viewTenPlus7.container.querySelector('[data-disc-idx="0"]')?.getAttribute("data-disc-size"),
    ).toBeNull();
    expect(
      viewTenPlus7.container.querySelector('[data-disc-idx="1"]')?.getAttribute("data-disc-size"),
    ).toBe("7in");
    expect(
      Array.from(viewTenPlus7.container.querySelectorAll("[data-swatch-idx]")).map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(['10" · Cobalt', '7" · Crimson']);
    viewTenPlus7.unmount();

    // 1LP + 10" + 7" shows stepped sizes
    const triptych = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Amber", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Cobalt", descriptions: ['10"', "EP"] },
      { name: "Vinyl", qty: "1", text: "Crimson", descriptions: ['7"', "45 RPM"] },
    ]);
    const viewTrip = render(<Harness releaseId={9002} pressing={triptych} />);
    const tripAttr = (i: number) =>
      viewTrip.container.querySelector(`[data-disc-idx="${i}"]`)?.getAttribute("data-disc-size");
    expect([tripAttr(0), tripAttr(1), tripAttr(2)]).toEqual([null, "10in", "7in"]);
    viewTrip.unmount();

    // 2LP + 7" + CD keeps CD optical data-packed separate from vinyl data-disc-size
    const withCd = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: "Black", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Gold", descriptions: ['7"', "45 RPM"] },
      { name: "CD", qty: "1", text: "", descriptions: [] },
    ]);
    const viewCd = render(<Harness releaseId={9006} pressing={withCd} />);
    expect(viewCd.container.querySelector(".sleeve-stage")).toHaveAttribute(
      "data-has-small-vinyl",
      "true",
    );
    expect(viewCd.container.querySelector('[data-disc-idx="2"]')).toHaveAttribute(
      "data-disc-size",
      "7in",
    );
    expect(viewCd.container.querySelector('[data-disc-idx="3"]')).toHaveAttribute(
      "data-packed",
      "CD",
    );
    expect(
      viewCd.container.querySelector('[data-disc-idx="3"]')?.getAttribute("data-disc-size"),
    ).toBeNull();
  });

  it("keeps visible sleeve liquid discs alive, keeps mini swatches static, pauses source disc during dragPortal, and pauses liquid rAF when hidden or off-viewport", () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb: FrameRequestCallback) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      });
    const cafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id: number) => {
      rafCallbacks.delete(id);
    });

    const ioCallbacks: IntersectionObserverCallback[] = [];
    const origIO = globalThis.IntersectionObserver;
    class MockIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        ioCallbacks.push(cb);
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);

    const mockCtx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      clip: vi.fn(),
      stroke: vi.fn(),
      drawImage: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      createImageData: vi.fn(() => ({
        data: new Uint8ClampedArray(192 * 192 * 4),
        width: 192,
        height: 192,
      })),
      putImageData: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(mockCtx);

    const origHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");
    const origVisDesc = Object.getOwnPropertyDescriptor(document, "visibilityState");
    let hiddenFlag = false;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hiddenFlag,
    });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hiddenFlag ? "hidden" : "visible"),
    });

    try {
      const { container } = render(
        <Harness releaseId={554433} pressing={PRESSING_LIQUID_1LP} />,
      );
      finishFanOut();

      // 15x15 swatch pill must NOT mount a live 144x144 liquid canvas (F-01)
      const swatch = container.querySelector('[data-swatch-idx="0"]')!;
      expect(swatch.querySelector(".vinyl-liquid-canvas")).toBeNull();
      expect(swatch.querySelectorAll("[data-liquid-pool]").length).toBeGreaterThanOrEqual(3);

      // Visible sleeve disc stays gently alive (no data-disc-paused) and schedules live liquid rAF
      const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
      expect(disc0.getAttribute("data-disc-paused")).toBeNull();
      expect(disc0.querySelector(".vinyl-liquid-canvas")).not.toBeNull();
      expect(rafCallbacks.size).toBeGreaterThan(0);

      // Stepping > 6s on screen keeps the rAF loop alive at smooth <= 30fps without freezing
      let now = performance.now();
      for (let f = 0; f < 400; f++) {
        now += 16.7;
        const pending = Array.from(rafCallbacks.entries());
        rafCallbacks.clear();
        for (const [, cb] of pending) cb(now);
      }
      expect(rafCallbacks.size).toBeGreaterThan(0);

      // Tab hidden pauses liquid rAF cleanly; returning visible resumes it
      hiddenFlag = true;
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(rafCallbacks.size).toBe(0);
      hiddenFlag = false;
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(rafCallbacks.size).toBeGreaterThan(0);

      // Leaving viewport pauses liquid rAF cleanly; re-entering resumes it
      const liquidCanvas = disc0.querySelector(".vinyl-liquid-canvas")!;
      act(() => {
        ioCallbacks.forEach((cb) =>
          cb(
            [{ isIntersecting: false, target: liquidCanvas } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          ),
        );
      });
      expect(rafCallbacks.size).toBe(0);
      act(() => {
        ioCallbacks.forEach((cb) =>
          cb(
            [{ isIntersecting: true, target: liquidCanvas } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          ),
        );
      });
      expect(rafCallbacks.size).toBeGreaterThan(0);

      // Active dragPortal pauses the hidden source disc to avoid double-stepping
      const hit0 = container.querySelector('[data-disc-idx="0"] .disc-hit')!;
      sendPointer(hit0, "pointerdown", { pointerId: 77, pointerType: "mouse", button: 0, clientX: 280, clientY: 240 });
      sendPointer(window, "pointermove", { pointerId: 77, pointerType: "mouse", clientX: 340, clientY: 240 });
      expect(screen.getByTestId("vinyl-drag-portal")).toBeInTheDocument();
      expect(disc0).toHaveAttribute("data-disc-paused", "true");

      // Landing dragPortal unpauses the disc in foreground
      const releaseAnimStart = animRecords.length;
      sendPointer(window, "pointerup", { pointerId: 77, pointerType: "mouse", clientX: 340, clientY: 240 });
      const portalLand = animRecords
        .slice(releaseAnimStart)
        .find((r) => r.el === screen.queryByTestId("vinyl-drag-portal"));
      act(() => {
        portalLand?.anim.onfinish?.({} as AnimationPlaybackEvent);
      });
      expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();
      expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
      expect(disc0.getAttribute("data-disc-paused")).toBeNull();

      // Playing audio while tucked behind sleeve keeps disc unpaused and spinning fast
      fireEvent.click(screen.getByTestId("ctrl-close"));
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc0.getAttribute("data-disc-paused")).toBeNull();
      fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
      expect(disc0.getAttribute("data-disc-paused")).toBeNull();
    } finally {
      if (origHiddenDesc) Object.defineProperty(document, "hidden", origHiddenDesc);
      else delete (document as unknown as Record<string, unknown>).hidden;
      if (origVisDesc) Object.defineProperty(document, "visibilityState", origVisDesc);
      else delete (document as unknown as Record<string, unknown>).visibilityState;
      vi.stubGlobal("IntersectionObserver", origIO);
      getContextSpy.mockRestore();
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });

  it("performs zero getBoundingClientRect calls on pointermove during active foreground portal drag (F-09)", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    // Bring disc 0 to foreground
    fireEvent.click(container.querySelector('[data-swatch-idx="0"]')!);
    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const pullAnims = animRecords.filter((r) => r.el === disc0 && !r.cancelled);
    act(() => {
      pullAnims[pullAnims.length - 1].anim.onfinish?.({} as AnimationPlaybackEvent);
    });

    const hit0 = container.querySelector('[data-disc-idx="0"] .disc-hit')!;
    sendPointer(hit0, "pointerdown", { pointerId: 44, pointerType: "mouse", button: 0, clientX: 330, clientY: 235 });
    // Enter portal phase
    sendPointer(window, "pointermove", { pointerId: 44, pointerType: "mouse", clientX: 350, clientY: 235 });
    expect(screen.getByTestId("vinyl-drag-portal")).toBeInTheDocument();

    // Subsequent high-frequency pointermove events must perform ZERO layout reads
    rectSpy.mockClear();
    sendPointer(window, "pointermove", { pointerId: 44, pointerType: "mouse", clientX: 410, clientY: 245 });
    sendPointer(window, "pointermove", { pointerId: 44, pointerType: "mouse", clientX: 520, clientY: 255 });
    sendPointer(window, "pointermove", { pointerId: 44, pointerType: "mouse", clientX: 290, clientY: 240 });
    expect(rectSpy).not.toHaveBeenCalled();

    sendPointer(window, "pointerup", { pointerId: 44, pointerType: "mouse", clientX: 290, clientY: 240 });
  });

  it("synchronously unpauses rotor and repaints liquid stage canvas BEFORE revealing disc on drag portal landing & return (zero stale-frame flash)", () => {
    const drawEvents: Array<{ target: string; stageVis: string; stagePaused: string | null }> = [];
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const ctxMap = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type !== "2d") return origGetContext.call(this, type as "2d");
        let cached = ctxMap.get(this);
        if (!cached) {
          const canvasEl = this;
          cached = {
            clearRect: vi.fn(),
            save: vi.fn(),
            restore: vi.fn(),
            beginPath: vi.fn(),
            arc: vi.fn(),
            clip: vi.fn(),
            stroke: vi.fn(),
            drawImage: vi.fn(() => {
              if (canvasEl.classList.contains("vinyl-liquid-canvas")) {
                const discEl = canvasEl.closest<HTMLElement>(".vinyl-disc");
                const isPortal = Boolean(canvasEl.closest(".vinyl-drag-portal"));
                drawEvents.push({
                  target: isPortal ? "portal" : "stage",
                  stageVis: discEl?.style.visibility ?? "",
                  stagePaused: discEl?.getAttribute("data-disc-paused") ?? null,
                });
              }
            }),
            createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
            createImageData: vi.fn(() => ({
              data: new Uint8ClampedArray(192 * 192 * 4),
              width: 192,
              height: 192,
            })),
            putImageData: vi.fn(),
          } as unknown as CanvasRenderingContext2D;
          ctxMap.set(this, cached);
        }
        return cached;
      });

    try {
      const { container } = render(
        <Harness releaseId={778899} pressing={PRESSING_LIQUID_1LP} />,
      );
      finishFanOut();

      const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
      const hit0 = disc0.querySelector(".disc-hit")!;

      // 1. Drag pull-out into portal
      sendPointer(hit0, "pointerdown", { pointerId: 88, pointerType: "mouse", button: 0, clientX: 280, clientY: 240 });
      sendPointer(window, "pointermove", { pointerId: 88, pointerType: "mouse", clientX: 340, clientY: 240 });
      const portal = screen.getByTestId("vinyl-drag-portal");
      expect(portal).toBeInTheDocument();
      expect(disc0.style.visibility).toBe("hidden");
      expect(disc0).toHaveAttribute("data-disc-paused", "true");

      // Portal canvas was drawn synchronously via useLayoutEffect before paint
      expect(drawEvents.some((e) => e.target === "portal")).toBe(true);

      // 2. Release to land in foreground; clear draw log right before landing callback
      const releaseAnimStart = animRecords.length;
      sendPointer(window, "pointerup", { pointerId: 88, pointerType: "mouse", clientX: 340, clientY: 240 });
      const portalLand = animRecords.slice(releaseAnimStart).find((r) => r.el === portal);
      expect(portalLand).toBeDefined();

      drawEvents.length = 0;
      act(() => {
        portalLand!.anim.onfinish?.({} as AnimationPlaybackEvent);
      });

      // Stage canvas MUST be repainted synchronously while still hidden (right before visibility = "")
      // and with data-disc-paused already removed so the first visible frame has live liquid + live rotor.
      const preRevealStageDraw = drawEvents.find((e) => e.target === "stage");
      expect(preRevealStageDraw).toBeDefined();
      expect(preRevealStageDraw!.stageVis).toBe("hidden");
      expect(preRevealStageDraw!.stagePaused).toBeNull();
      expect(disc0.style.visibility).toBe("");
      expect(disc0.getAttribute("data-disc-paused")).toBeNull();

      // 3. Drag right from foreground to return to sleeve and verify atomic repaint at Beat 1 apex swap too
      sendPointer(hit0, "pointerdown", { pointerId: 89, pointerType: "mouse", button: 0, clientX: 330, clientY: 235 });
      sendPointer(window, "pointermove", { pointerId: 89, pointerType: "mouse", clientX: 560, clientY: 235 });
      const returnPortal = screen.getByTestId("vinyl-drag-portal");
      expect(disc0.style.visibility).toBe("hidden");
      expect(disc0).toHaveAttribute("data-disc-paused", "true");

      const returnReleaseStart = animRecords.length;
      sendPointer(window, "pointerup", { pointerId: 89, pointerType: "mouse", clientX: 560, clientY: 235 });
      const returnBeat1 = animRecords.slice(returnReleaseStart).find((r) => r.el === returnPortal);
      expect(returnBeat1).toBeDefined();

      drawEvents.length = 0;
      act(() => {
        returnBeat1!.anim.onfinish?.({} as AnimationPlaybackEvent);
      });

      const preReturnDraw = drawEvents.find((e) => e.target === "stage");
      expect(preReturnDraw).toBeDefined();
      expect(preReturnDraw!.stageVis).toBe("hidden");
      expect(preReturnDraw!.stagePaused).toBeNull();
      expect(disc0.style.visibility).toBe("");
      expect(disc0.getAttribute("data-disc-paused")).toBeNull();
    } finally {
      getContextSpy.mockRestore();
    }
  });

  it("initializes sleeve-disc portal at exact sleeve pose and lifts smoothly over 180ms with raised peel threshold", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const disc2 = container.querySelector<HTMLElement>('[data-disc-idx="2"]')!;
    const hit2 = disc2.querySelector(".disc-hit")!;
    let nowMs = 1000;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = () => {};

    try {
      // Disc 2 has baseW=228, liveScale=1 => sleeve peel threshold is round(228 * 0.2) = 46px
      sendPointer(hit2, "pointerdown", { pointerId: 91, pointerType: "mouse", button: 0, clientX: 430, clientY: 240 });
      sendPointer(window, "pointermove", { pointerId: 91, pointerType: "mouse", clientX: 470, clientY: 240 });
      expect(screen.queryByTestId("vinyl-drag-portal")).toBeNull();

      // Crossing 46px enters portal at exact sleeve pose: scale(1), startRot(14deg), rest drop-shadow
      sendPointer(window, "pointermove", { pointerId: 91, pointerType: "mouse", clientX: 490, clientY: 240 });
      const portal = screen.getByTestId("vinyl-drag-portal");
      expect(portal.style.transform).toContain("scale(1)");
      expect(portal.style.transform).not.toContain("scale(1.09)");
      expect(portal.style.filter).toBe("drop-shadow(8px 6px 14px rgba(0, 0, 0, 0.58))");

      // Advance past PORTAL_LIFT_DURATION_MS (180ms) and flush lift rAF
      nowMs = 1220;
      act(() => {
        const cb = rafQueue.shift();
        cb?.(nowMs);
      });
      expect(portal.style.transform).toContain("scale(1.09)");
      expect(portal.style.filter).toBe("drop-shadow(0px 28px 44px rgba(0, 0, 0, 0.78))");

      sendPointer(window, "pointerup", { pointerId: 91, pointerType: "mouse", clientX: 490, clientY: 240 });
    } finally {
      perfSpy.mockRestore();
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
    }
  });

  it("keeps in-stage disc visible and unpaused until portal child images finish decoding", async () => {
    const decodeResolvers: Array<() => void> = [];
    const origDecodeDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "decode");
    Object.defineProperty(HTMLImageElement.prototype, "decode", {
      configurable: true,
      value() {
        return new Promise<void>((resolve) => {
          decodeResolvers.push(resolve);
        });
      },
    });
    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = () => {};

    const pressingWithArt: VinylPressingSpec = {
      ...PRESSING_3LP,
      discs: PRESSING_3LP.discs.map((d, i) =>
        i === 1 ? { ...d, frontImage: "https://example.invalid/label-front.jpg" } : d,
      ),
    };

    try {
      const { container } = render(<Harness pressing={pressingWithArt} />);
      finishFanOut();

      const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
      const hit1 = disc1.querySelector(".disc-hit")!;

      sendPointer(hit1, "pointerdown", { pointerId: 92, pointerType: "mouse", button: 0, clientX: 350, clientY: 240 });
      sendPointer(window, "pointermove", { pointerId: 92, pointerType: "mouse", clientX: 420, clientY: 240 });

      const portal = screen.getByTestId("vinyl-drag-portal");
      // Portal mounts imperceptibly at 0.002 to force decode while stage disc remains visible & unpaused
      expect(portal.style.opacity).toBe("0.002");
      expect(disc1.style.visibility).toBe("");
      expect(disc1.getAttribute("data-disc-paused")).toBeNull();
      expect(decodeResolvers.length).toBeGreaterThanOrEqual(1);

      // Moving pointer during decode updates visible stage disc smoothly
      sendPointer(window, "pointermove", { pointerId: 92, pointerType: "mouse", clientX: 455, clientY: 248 });
      expect(disc1.style.transform).toContain("translateX(");

      // Resolve image decode + flush one rAF commit -> atomic swap flips visibility & pause
      await act(async () => {
        decodeResolvers.forEach((r) => r());
        await Promise.resolve();
        await Promise.resolve();
      });
      act(() => {
        const pending = rafQueue.splice(0, rafQueue.length);
        pending.forEach((cb) => cb(performance.now()));
      });

      expect(portal.style.opacity).toBe("1");
      expect(disc1.style.visibility).toBe("hidden");
      expect(disc1.getAttribute("data-disc-paused")).toBe("true");
      expect(disc1.style.filter).toBe("");

      sendPointer(window, "pointerup", { pointerId: 92, pointerType: "mouse", clientX: 455, clientY: 248 });
    } finally {
      if (origDecodeDesc) {
        Object.defineProperty(HTMLImageElement.prototype, "decode", origDecodeDesc);
      } else {
        delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
      }
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
    }
  });

  it("mounts peeking inner sleeves directly after paired discs with equal zIndex, opens the single lifted 3D viewer on click when idle, and retracts cleanly", async () => {
    const sleeves = [
      { front: "lp1-front.jpg", back: "lp1-back.jpg" },
      { front: null, back: null },
      { front: "lp3-front.jpg", back: null },
    ];
    const stageRef = createRef<VinylStageHandle>();
    const { container } = render(
      <Harness innerSleeves={sleeves} stageHandleRef={stageRef} withFlipDisc />,
    );
    finishFanOut();

    // Only discs with inner sleeve art get peeking sleeves (LP 1 & LP 3; zero fake edge on LP 2)
    const sleeve0 = screen.getByTestId("peeking-inner-sleeve-0");
    const sleeve2 = screen.getByTestId("peeking-inner-sleeve-2");
    expect(screen.queryByTestId("peeking-inner-sleeve-1")).toBeNull();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const disc2 = container.querySelector<HTMLElement>('[data-disc-idx="2"]')!;
    expect(disc0.nextElementSibling).toBe(sleeve0);
    expect(disc2.nextElementSibling).toBe(sleeve2);
    expect(sleeve0.style.zIndex).toBe(disc0.style.zIndex);
    expect(sleeve2.style.zIndex).toBe(disc2.style.zIndex);

    // Strictly one InnerSleeveViewer dialog in the DOM even with peeking sleeves + Disc button
    expect(container.querySelectorAll("dialog")).toHaveLength(1);

    // Clicking LP 1 peeking sleeve opens the lifted viewer even when activeDiscIdx === -1
    const origShowModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    try {
      fireEvent.click(screen.getByTestId("peeking-inner-sleeve-btn-0"));
      const dialog = screen.getByRole<HTMLDialogElement>("dialog");
      expect(dialog.open).toBe(true);
      expect(screen.getByAltText("LP 1 inner sleeve front")).toHaveAttribute("src", "lp1-front.jpg");

      // Retracting discs retracts all peeking sleeves cleanly and closes the viewer
      await act(async () => {
        const promise = stageRef.current!.retractDiscs();
        vi.advanceTimersByTime(400);
        await promise;
      });
      expect(screen.getByTestId("peeking-inner-sleeve-0")).toHaveAttribute("data-state", "retracted");
      expect(screen.getByTestId("peeking-inner-sleeve-2")).toHaveAttribute("data-state", "retracted");
    } finally {
      HTMLDialogElement.prototype.showModal = origShowModal;
    }
  });

  it("wires PlatterTonearm, GrooveBandOverlay hover/click playback, center-label tuck-back, and Needle SFX toggle on foreground vinyl discs", () => {
    window.localStorage.removeItem(NEEDLE_DROP_SFX_STORAGE_KEY);
    resetNeedleDropAudioForTest();

    const tracks: TrackItem[] = [
      {
        position: "A1",
        title: "Opening Groove",
        duration: "3:30",
        type: "track",
        preview_url: "https://example.com/a1.mp3",
      },
      {
        position: "A2",
        title: "Inner Track",
        duration: "3:30",
        type: "track",
        preview_url: "https://example.com/a2.mp3",
      },
    ];
    const sides: DiscSideGroup[][] = [[{ side: "Side A", tracks }]];
    const toggleTrack = vi.fn();
    const onPlayTrack = vi.fn();
    const onSelectSpy = vi.fn();
    const mockPreview: TrackPreviewState = {
      playingKey: null,
      playingTitle: null,
      isPlaying: false,
      isLoading: false,
      progress: 0,
      currentTime: 0,
      duration: 30,
      errorKey: null,
      toggleTrack,
      toggleCurrent: vi.fn(),
      stop: vi.fn(),
    };

    const { container, rerender } = render(
      <Harness
        pressing={PRESSING_LIQUID_1LP}
        discSides={sides}
        tracklist={tracks}
        preview={mockPreview}
        onPlayTrack={onPlayTrack}
        onSelectSpy={onSelectSpy}
        withFlipDisc
      />,
    );
    finishFanOut();

    // Tucked: no tonearm or groove overlay
    expect(screen.queryByTestId("platter-tonearm")).toBeNull();
    expect(screen.queryByTestId("groove-band-overlay")).toBeNull();

    // Pull out LP 1 -> tonearm mounts at zIndex 31 parked, groove overlay mounts, Needle SFX button appears muted by default
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    const tonearm = screen.getByTestId("platter-tonearm");
    expect(tonearm.style.zIndex).toBe("31");
    expect(tonearm).toHaveAttribute("data-tonearm-state", "parked");
    expect(screen.getByTestId("groove-band-overlay")).toBeInTheDocument();

    const sfxBtn = screen.getByRole("button", { name: "Needle SFX" });
    expect(sfxBtn).toHaveAttribute("aria-pressed", "false");
    expect(isNeedleDropSfxEnabled()).toBe(false);
    fireEvent.click(sfxBtn);
    expect(sfxBtn).toHaveAttribute("aria-pressed", "true");
    expect(isNeedleDropSfxEnabled()).toBe(true);

    // Mock .disc-hit geometry (200x200 box centered at (100, 100), radius = 100)
    const hit0 = container.querySelector<SVGCircleElement>('[data-disc-idx="0"] .disc-hit')!;
    const hitRectSpy = vi
      .spyOn(hit0, "getBoundingClientRect")
      .mockReturnValue(makeRect(0, 0, 200, 200));

    try {
      // Hover outer groove band (rNorm = 0.85 -> A1) shows mono tooltip
      sendPointer(hit0, "pointermove", {
        pointerId: 1,
        pointerType: "mouse",
        clientX: 185,
        clientY: 100,
      });
      expect(screen.getByTestId("groove-band-tooltip")).toHaveTextContent("A1 · Opening Groove · 3:30");

      // Click outer groove band plays track & does NOT tuck disc back
      fireEvent.click(hit0, { clientX: 185, clientY: 100 });
      expect(toggleTrack).toHaveBeenCalledTimes(1);
      expect(toggleTrack).toHaveBeenCalledWith(
        "31049534:Side A:A1:Opening Groove:0",
        "https://example.com/a1.mp3",
        "Opening Groove",
        undefined,
      );
      expect(onPlayTrack).toHaveBeenCalledWith(tracks[0], "31049534:Side A:A1:Opening Groove:0");
      expect(onSelectSpy).not.toHaveBeenCalled();

      // Pointer leave clears groove tooltip
      fireEvent.pointerLeave(hit0);
      expect(screen.queryByTestId("groove-band-tooltip")).toBeNull();

      // Click center label (rNorm = 0.1) tucks disc back
      fireEvent.click(hit0, { clientX: 110, clientY: 100 });
      expect(onSelectSpy).toHaveBeenCalledWith(-1);
    } finally {
      hitRectSpy.mockRestore();
      window.localStorage.removeItem(NEEDLE_DROP_SFX_STORAGE_KEY);
      resetNeedleDropAudioForTest();
    }

    // Active playback engages the tonearm on the matching disc & face
    const playingPreview: TrackPreviewState = {
      ...mockPreview,
      playingKey: "31049534:Side A:A1:Opening Groove:0",
      isPlaying: true,
    };
    const engagedView = render(
      <Harness
        initialActive={0}
        initialFace="front"
        initialPlayingDiscIdx={0}
        initialPlayingDiscFace="front"
        initialIsPlayingPreview
        pressing={PRESSING_LIQUID_1LP}
        discSides={sides}
        tracklist={tracks}
        preview={playingPreview}
      />,
    );
    finishFanOut();
    expect(within(engagedView.container).getByTestId("platter-tonearm")).toHaveAttribute(
      "data-tonearm-state",
      "playing",
    );
    engagedView.unmount();

    // Single-sided blank back keeps tonearm parked and disables groove overlay
    const singleSidedPressing: VinylPressingSpec = {
      ...PRESSING_LIQUID_1LP,
      discs: [{ ...PRESSING_LIQUID_1LP.discs[0], singleSided: true }],
    };
    const singleView = render(
      <Harness
        initialActive={0}
        initialFace="back"
        pressing={singleSidedPressing}
        discSides={sides}
        tracklist={tracks}
        preview={mockPreview}
      />,
    );
    finishFanOut();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(within(singleView.container).getByTestId("platter-tonearm")).toHaveAttribute(
      "data-tonearm-state",
      "parked",
    );
    expect(within(singleView.container).queryByTestId("groove-band-overlay")).toBeNull();
    singleView.unmount();

    // Optical CD never mounts tonearm or groove overlay
    const cdPressing: VinylPressingSpec = {
      packaging: "1lp",
      size: "12in",
      shortPkg: "CD",
      label: "CD",
      discCount: 1,
      isBoxSet: false,
      isVinyl: false,
      hasDisc: true,
      unit: "CD",
      discs: [
        {
          label: "CD",
          finish: "solid",
          base: "#d0d4d8",
          secondary: "#b8bec4",
          labelColor: "#ece7dc",
          optical: true,
        },
      ],
    };
    rerender(
      <Harness
        initialActive={0}
        pressing={cdPressing}
        discSides={sides}
        tracklist={tracks}
        preview={mockPreview}
      />,
    );
    expect(screen.queryByTestId("platter-tonearm")).toBeNull();
    expect(screen.queryByTestId("groove-band-overlay")).toBeNull();
    expect(screen.queryByRole("button", { name: "Needle SFX" })).toBeNull();
  });

  it("wires specular light wedge, Hold to lamp toggle (stage + ArtworkZoom), auto-reset, and initialMoment hydration", () => {
    const mixedPressing: VinylPressingSpec = {
      packaging: "2lp",
      size: "12in",
      shortPkg: "2LP",
      label: "2LP Gatefold",
      discCount: 2,
      isBoxSet: false,
      isVinyl: true,
      hasDisc: true,
      unit: "LP",
      discs: [
        {
          label: "Translucent Amber",
          finish: "translucent",
          base: "#d6a054",
          secondary: "#f0c878",
          labelColor: "#f0e8da",
        },
        {
          label: "Classic Black",
          finish: "black",
          base: "#171412",
          secondary: "#2a2520",
          labelColor: "#ece5d8",
        },
      ],
    };

    const moments: ShowcaseListeningMoment[] = [];
    const { container, rerender } = render(
      <Harness
        pressing={mixedPressing}
        withFlipDisc
        onMomentChange={(m) => moments.push(m)}
      />,
    );
    finishFanOut();

    // At rest: no specular wedge, no Hold to lamp button
    expect(container.querySelector('[data-testid="vinyl-specular-wedge"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "Hold to lamp" })).toBeNull();

    // Pull out LP 1 (translucent): specular wedge renders on foreground disc, not on mini swatches
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const surface0 = disc0.querySelector<HTMLElement>(".vinyl-disc-surface")!;
    expect(surface0).toHaveAttribute("data-finish", "translucent");
    expect(disc0.querySelector('[data-testid="vinyl-specular-wedge"]')).not.toBeNull();
    const miniSurfaces = container.querySelectorAll(".swatch-mini .vinyl-disc-surface");
    expect(miniSurfaces.length).toBe(2);
    miniSurfaces.forEach((el) => {
      expect(el.querySelector('[data-testid="vinyl-specular-wedge"]')).toBeNull();
    });

    // Pointermove updates CSS custom properties imperatively on foreground disc wrapper
    fireEvent.pointerMove(disc0, { clientX: 250, clientY: 120 });
    expect(disc0.style.getPropertyValue("--specular-angle")).toMatch(/deg$/);
    expect(disc0.style.getPropertyValue("--lamp-x")).toMatch(/%$/);
    expect(disc0.style.getPropertyValue("--lamp-y")).toMatch(/%$/);

    // Toggle Hold to lamp ON in StageControls
    const lampBtn = within(screen.getByRole("group", { name: "Disc controls" })).getByRole(
      "button",
      { name: "Hold to lamp" },
    );
    expect(lampBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(lampBtn);
    expect(lampBtn).toHaveAttribute("aria-pressed", "true");
    expect(surface0).toHaveAttribute("data-lamp-backlight", "true");
    expect(disc0.querySelector('[data-testid="vinyl-lamp-backlight"]')).not.toBeNull();
    expect(disc0.querySelector('[data-testid="vinyl-lamp-backdrop"]')).not.toBeNull();
    expect(moments[moments.length - 1]).toMatchObject({
      disc: 1,
      side: "A",
      pulled: true,
      lamp: true,
    });

    // Zoom disc mirrors Hold to lamp + specular light + backlight inside ArtworkZoom
    const zoomDialog = openArtwork(screen.getByRole("button", { name: "Zoom disc" }));
    const zoomLampBtn = within(zoomDialog).getByRole("button", { name: "Hold to lamp" });
    expect(zoomLampBtn).toHaveAttribute("aria-pressed", "true");
    expect(within(zoomDialog).getByTestId("artwork-zoom-lamp-glow")).toBeInTheDocument();
    expect(zoomDialog.querySelector('[data-testid="vinyl-specular-wedge"]')).not.toBeNull();
    expect(zoomDialog.querySelector('[data-testid="vinyl-lamp-backlight"]')).not.toBeNull();
    fireEvent.click(zoomLampBtn);
    expect(zoomLampBtn).toHaveAttribute("aria-pressed", "false");
    expect(lampBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(within(zoomDialog).getByRole("button", { name: "Close artwork" }));

    // Turn lamp back on, then switch to opaque black LP 2 -> Hold to lamp hides and auto-resets
    fireEvent.click(lampBtn);
    expect(lampBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("ctrl-d1-front"));
    expect(
      within(screen.getByRole("group", { name: "Disc controls" })).queryByRole("button", {
        name: "Hold to lamp",
      }),
    ).toBeNull();
    // Returning to LP 1 stays reset (off)
    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    expect(
      within(screen.getByRole("group", { name: "Disc controls" })).getByRole("button", {
        name: "Hold to lamp",
      }),
    ).toHaveAttribute("aria-pressed", "false");

    // Turn lamp on, then tuck disc back -> auto-resets
    fireEvent.click(screen.getByRole("button", { name: "Hold to lamp" }));
    fireEvent.click(screen.getByRole("button", { name: "Put disc back" }));
    expect(moments[moments.length - 1]).toEqual({});

    // initialMoment waits while holdForFlight is true, then hydrates cleanly once settled
    const onSelectMoment = vi.fn();
    rerender(
      <Harness
        releaseId={99901}
        pressing={mixedPressing}
        withFlipDisc
        holdForFlight
        initialMoment={{ disc: 1, side: "B", pulled: true, lamp: true }}
        onSelectSpy={onSelectMoment}
      />,
    );
    expect(onSelectMoment).not.toHaveBeenCalled();

    rerender(
      <Harness
        releaseId={99901}
        pressing={mixedPressing}
        withFlipDisc
        holdForFlight={false}
        initialMoment={{ disc: 1, side: "B", pulled: true, lamp: true }}
        onSelectSpy={onSelectMoment}
      />,
    );
    expect(onSelectMoment).toHaveBeenCalledWith(0);
    expect(
      within(screen.getByRole("group", { name: "Disc controls" })).getByRole("button", {
        name: "Hold to lamp",
      }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});
