import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VinylStage, type VinylStageHandle } from "../components/VinylStage";
import * as liquidSim from "../lib/liquidSim";
import type { DiscFace, DiscSideGroup, VinylPressingSpec } from "../lib/vinylPressing";

const PRESSING_3LP: VinylPressingSpec = {
  packaging: "3lp",
  size: "12in",
  shortPkg: "3LP",
  label: "3LP Trifold",
  discCount: 3,
  isBoxSet: false,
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
  initialHoldOutDiscIdx = null,
  initialIsPlayingPreview = false,
  discSides,
  onSelectSpy,
  stageHandleRef,
  releaseId = 31049534,
  pressing = PRESSING_3LP,
}: {
  initialActive?: number;
  initialFace?: DiscFace;
  initialPlayingDiscIdx?: number | null;
  initialPlayingDiscFace?: DiscFace;
  initialHoldOutDiscIdx?: number | null;
  initialIsPlayingPreview?: boolean;
  discSides?: DiscSideGroup[][];
  onSelectSpy?: (idx: number) => void;
  stageHandleRef?: React.RefObject<VinylStageHandle | null>;
  releaseId?: number;
  pressing?: VinylPressingSpec;
}) {
  const [active, setActive] = useState(initialActive);
  const [face, setFace] = useState<DiscFace>(initialFace);
  const [playingDiscIdx, setPlayingDiscIdx] = useState<number | null>(initialPlayingDiscIdx);
  const [playingDiscFace, setPlayingDiscFace] = useState<DiscFace>(initialPlayingDiscFace);
  const [holdOutDiscIdx, setHoldOutDiscIdx] = useState<number | null>(initialHoldOutDiscIdx);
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
          setHoldOutDiscIdx(0);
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
          setHoldOutDiscIdx(null);
          setIsPlayingPreview(false);
        }}
      >
        end
      </button>
      <button
        type="button"
        data-testid="ctrl-tuck-playing"
        onClick={() => {
          setHoldOutDiscIdx(null);
          setActive(-1);
          setFace("front");
        }}
      >
        tuck-playing
      </button>
      <button type="button" data-testid="ctrl-close" onClick={() => { setActive(-1); setFace("front"); }}>
        close
      </button>
      <VinylStage
        ref={stageHandleRef as React.RefObject<VinylStageHandle>}
        releaseId={releaseId}
        title="Test 3LP"
        coverSrc={null}
        pressing={pressing}
        activeDiscIdx={active}
        activeDiscFace={face}
        playingDiscIdx={playingDiscIdx}
        playingDiscFace={playingDiscFace}
        holdOutDiscIdx={holdOutDiscIdx}
        isPlayingPreview={isPlayingPreview}
        discSides={discSides}
        onSelectDisc={(next) => {
          onSelectSpy?.(next);
          if (next === -1 && holdOutDiscIdx !== null && active !== -1 && active !== holdOutDiscIdx) {
            setActive(holdOutDiscIdx);
            setFace(playingDiscIdx === holdOutDiscIdx ? playingDiscFace : "front");
            return;
          }
          setActive(next);
          if (next === -1) setFace("front");
        }}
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
    sendPointer(window, "pointermove", { pointerId: 4, pointerType: "mouse", clientX: 470, clientY: 240 });

    const portal = screen.getByTestId("vinyl-drag-portal");
    expect(portal.parentElement).toBe(document.body);
    expect(portal.style.width).toBe("228px");
    expect(disc2.style.visibility).toBe("hidden");
    expect(disc0.classList.contains("is-dimmed")).toBe(false);
    expect(portal.innerHTML).toContain('id="vd-310495342drag-f-clip"');
    expect(portal.querySelector("svg")?.getAttribute("data-finish")).toBe("splatter");

    // Drag across screen over tracklist column
    sendPointer(window, "pointermove", { pointerId: 4, pointerType: "mouse", clientX: 980, clientY: 420 });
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

  it("renders a single un-mirrored disc SVG per disc and runs non-blinking 2-phase ±82deg/∓76deg flip (creates p2 before cancelling p1)", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const flipper0 = disc0.querySelector<HTMLElement>(".vinyl-disc-flipper")!;
    const flipper1 = disc1.querySelector<HTMLElement>(".vinyl-disc-flipper")!;

    // Single-face DOM: exactly 1 SVG per disc and zero dual-face classes
    expect(container.querySelectorAll(".vinyl-disc-face-front")).toHaveLength(0);
    expect(container.querySelectorAll(".vinyl-disc-face-back")).toHaveLength(0);
    expect(flipper0.querySelectorAll("svg")).toHaveLength(1);
    expect(flipper1.querySelectorAll("svg")).toHaveLength(1);
    expect(flipper0.textContent).toContain("SIDE A");
    expect(flipper1.textContent).toContain("SIDE C");
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");

    const finishFlip = (el: Element, expectedDir: 1 | -1) => {
      const p1List = animRecords.filter((r) => r.el === el && !r.cancelled);
      const p1 = p1List[p1List.length - 1];
      expect(p1).toBeDefined();
      expect(p1.options.duration).toBe(210);
      expect(p1.options.easing).toBe("cubic-bezier(0.32, 0, 0.9, 0.6)");
      expect(p1.keyframes[0].transform).toBe("rotateY(0deg) scale(1)");
      expect(p1.keyframes[1].transform).toBe(`rotateY(${expectedDir * 82}deg) scale(1.035)`);
      let p1CancelledAfterP2 = false;
      const animateCountBeforeSwap = animRecords.length;
      p1.cancel.mockImplementation(() => {
        p1.cancelled = true;
        // Verify p2 was already created before p1.cancel() is invoked (eliminates invisible 0px frame)
        p1CancelledAfterP2 = animRecords.slice(animateCountBeforeSwap).some((r) => r.el === el);
      });
      act(() => {
        p1.anim.onfinish?.({} as AnimationPlaybackEvent);
      });
      expect(p1CancelledAfterP2).toBe(true);
      const p2List = animRecords.filter((r) => r.el === el && !r.cancelled);
      const p2 = p2List[p2List.length - 1];
      expect(p2).toBeDefined();
      expect(p2.options.duration).toBe(240);
      expect(p2.options.easing).toBe("cubic-bezier(0.1, 0.4, 0.25, 1)");
      expect(p2.keyframes[0].transform).toBe(`rotateY(${-expectedDir * 76}deg) scale(1.035)`);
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
    sendPointer(window, "pointermove", { pointerId: 12, pointerType: "mouse", clientX: 290, clientY: 235 });
    const portal = screen.getByTestId("vinyl-drag-portal");
    expect(portal.textContent).toContain("SIDE B");
    expect(portal.querySelector('[data-face-badge="back"]')).not.toBeNull();
    expect(portal.innerHTML).toContain('id="vd-310495340drag-f-clip"');
    sendPointer(window, "pointerup", { pointerId: 12, pointerType: "mouse", clientX: 290, clientY: 235 });

    // Switching from disc 0 back to disc 1 back resets disc 0 immediately and delays disc 1 by 420ms
    const beforeSwitch = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d1-back"));
    expect(animRecords.slice(beforeSwitch).filter((r) => r.el === flipper0)).toHaveLength(1);
    expect(animRecords.slice(beforeSwitch).filter((r) => r.el === flipper1)).toHaveLength(0);
    finishFlip(flipper0, -1);
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");

    act(() => {
      vi.advanceTimersByTime(420);
    });
    finishFlip(flipper1, 1);
    expect(flipper1.getAttribute("data-disc-face")).toBe("back");
    expect(flipper1.textContent).toContain("SIDE D");

    // Put back resets immediately (starts Phase 1 at 0ms)
    const beforeClose = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-close"));
    expect(animRecords.slice(beforeClose).filter((r) => r.el === flipper1)).toHaveLength(1);
    finishFlip(flipper1, -1);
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
      vi.advanceTimersByTime(400);
    });
    expect(animRecords.slice(beforeEarly).filter((r) => r.el === flipper0)).toHaveLength(0);
    expect(flipper0.getAttribute("data-disc-face")).toBe("front");
  });

  it("updates rotor playback rate per disc (9.5x playing vs 1x idle/paused/ended) and exposes data-disc-spinning", () => {
    const { container } = render(<Harness />);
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
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(9.5);
    expect((rotor1.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);
    expect((rotor2.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);

    // Pausing slows disc 0 back to idle
    fireEvent.click(screen.getByTestId("ctrl-pause"));
    expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);

    // Resuming speeds disc 0 up again; ending resets to idle
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(9.5);
    fireEvent.click(screen.getByTestId("ctrl-end"));
    expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
    expect((rotor0.getAnimations()[0] as unknown as { playbackRate: number }).playbackRate).toBe(1);
  });

  it("stages playing-behind on the LEFT at z-index 24, promotes cleanly without z-index crossing, flips before returning on end, and keeps foreground disc on end", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const disc2 = container.querySelector<HTMLElement>('[data-disc-idx="2"]')!;
    const flipper0 = disc0.querySelector<HTMLElement>(".vinyl-disc-flipper")!;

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

    // Switch focus to LP 2 -> LP 1 glides LEFT to playing-behind (z-index: 24, fast, back) while LP 2 exits RIGHT
    const beforeSwitch = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d1-front"));
    expect(disc0).toHaveAttribute("data-disc-layer", "playing-behind");
    expect(disc0.style.zIndex).toBe("24");
    expect(disc0.classList.contains("is-playing-behind")).toBe(true);
    expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
    expect(flipper0).toHaveAttribute("data-disc-face", "back");
    expect(disc1).toHaveAttribute("data-disc-layer", "foreground");
    expect(disc1).toHaveAttribute("data-disc-spinning", "idle");

    const behindAnim = animRecords.slice(beforeSwitch).find((r) => r.el === disc0);
    expect(behindAnim).toBeDefined();
    expect(behindAnim!.options.duration).toBe(320);
    // 3LP frontX = 108 -> playingBehindX = max(-6, 108 - 112) = -4 (<= 12px, strictly left of frontX)
    expect(behindAnim!.keyframes[1].transform).toBe(
      "translateX(-4px) translateY(-10px) rotate(0deg) scale(1.046)",
    );
    act(() => {
      behindAnim!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    const d1Pulls = animRecords.slice(beforeSwitch).filter((r) => r.el === disc1 && !r.cancelled);
    expect(d1Pulls[d1Pulls.length - 1].options.delay).toBe(90);
    act(() => d1Pulls[d1Pulls.length - 1].anim.onfinish?.({} as AnimationPlaybackEvent));
    const d1Beat2 = animRecords.filter((r) => r.el === disc1 && !r.cancelled).slice(-1)[0];
    act(() => d1Beat2.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc1.style.zIndex).toBe("30");

    // Switching focus to LP 3 leaves LP 1 undisturbed on the LEFT at playing-behind
    const beforeD2 = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-d2-front"));
    expect(disc0).toHaveAttribute("data-disc-layer", "playing-behind");
    expect(disc0.style.zIndex).toBe("24");
    expect(animRecords.slice(beforeD2).filter((r) => r.el === disc0)).toHaveLength(0);
    const d2Apex = animRecords.slice(beforeD2).filter((r) => r.el === disc2 && !r.cancelled).slice(-1)[0];
    act(() => d2Apex.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d2Front = animRecords.filter((r) => r.el === disc2 && !r.cancelled).slice(-1)[0];
    act(() => d2Front.anim.onfinish?.({} as AnimationPlaybackEvent));

    // Pause while LP 1 is playing-behind -> LP 1 stays behind, slows to idle
    fireEvent.click(screen.getByTestId("ctrl-pause"));
    expect(disc0).toHaveAttribute("data-disc-layer", "playing-behind");
    expect(disc0.style.zIndex).toBe("24");
    expect(disc0).toHaveAttribute("data-disc-spinning", "idle");

    // Track ends while LP 1 (Side B) is behind LP 3 -> flips to Side A FIRST in open air, THEN glides back via apex (300ms) -> rest (360ms)
    const beforeEndBehind = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-end"));
    expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
    expect(disc0.style.zIndex).toBe("24");
    expect(disc0.classList.contains("is-playing-behind")).toBe(true);
    expect(disc2).toHaveAttribute("data-disc-layer", "foreground");
    expect(disc2.style.zIndex).toBe("30");
    expect(animRecords.slice(beforeEndBehind).filter((r) => r.el === disc2)).toHaveLength(0);
    // Disc 0 must NOT start gliding back to sleeve before Side B -> Side A flip completes
    expect(animRecords.slice(beforeEndBehind).filter((r) => r.el === disc0)).toHaveLength(0);

    const endP1 = animRecords.slice(beforeEndBehind).filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    expect(endP1).toBeDefined();
    expect(endP1.keyframes[1].transform).toBe("rotateY(-82deg) scale(1.035)");
    act(() => endP1.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(flipper0).toHaveAttribute("data-disc-face", "front");
    const endP2 = animRecords.slice(beforeEndBehind).filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    const beforeGlide = animRecords.length;
    act(() => endP2.anim.onfinish?.({} as AnimationPlaybackEvent));

    expect(disc0.classList.contains("is-playing-behind")).toBe(false);
    const d0Ret1 = animRecords.slice(beforeGlide).find((r) => r.el === disc0);
    expect(d0Ret1).toBeDefined();
    expect(d0Ret1!.options.duration).toBe(300);
    expect(disc0.style.zIndex).toBe("24");
    act(() => d0Ret1!.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc0.style.zIndex).toBe("14");
    const d0Ret2 = animRecords.filter((r) => r.el === disc0 && !r.cancelled).slice(-1)[0];
    expect(d0Ret2.options.duration).toBe(360);
    act(() => d0Ret2.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc0.style.transform).toBe("translateX(92px) translateY(0px) rotate(-18deg) scale(1)");

    // Track ends while LP 1 IS foreground -> stays foreground (z-index: 30), does NOT slide back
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

    // Explicit Put Disc Back while playing tucks LP 1 into sleeve keeping fast spin & playing face
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    fireEvent.click(screen.getByTestId("ctrl-tuck-playing"));
    expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
    expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
  });

  it("promotes middle-ground LEFT disc at z-index 26 -> 30 on Put Disc Back and on drag-return of foreground disc", () => {
    const onSelect = vi.fn();
    const { container } = render(<Harness onSelectSpy={onSelect} />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
    const flipper0 = disc0.querySelector<HTMLElement>(".vinyl-disc-flipper")!;

    // Play LP 1 Side B and switch to LP 2 -> LP 1 is in LEFT middle ground
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    act(() => {
      vi.advanceTimersByTime(420);
    });
    const d0P1 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => d0P1.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d0P2 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => d0P2.anim.onfinish?.({} as AnimationPlaybackEvent));

    fireEvent.click(screen.getByTestId("ctrl-d1-front"));
    const d0Behind = animRecords.filter((r) => r.el === disc0 && !r.cancelled).slice(-1)[0];
    act(() => d0Behind.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d1Apex = animRecords.filter((r) => r.el === disc1 && !r.cancelled).slice(-1)[0];
    act(() => d1Apex.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d1Front = animRecords.filter((r) => r.el === disc1 && !r.cancelled).slice(-1)[0];
    act(() => d1Front.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc0.style.zIndex).toBe("24");
    expect(disc1.style.zIndex).toBe("30");

    // Click Put Disc Back via swatch toggle on LP 2 -> promotes LP 1 at z-index 26 after 110ms delay, then 30 once LP 2 drops behind cover
    onSelect.mockClear();
    const beforePromo = animRecords.length;
    fireEvent.click(container.querySelector('[data-swatch-idx="1"]')!);
    expect(onSelect).toHaveBeenCalledWith(-1);
    expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
    expect(disc0.style.zIndex).toBe("26");
    expect(disc1.style.zIndex).toBe("30");
    const promoAnim = animRecords.slice(beforePromo).find((r) => r.el === disc0);
    expect(promoAnim).toBeDefined();
    expect(promoAnim!.options.delay).toBe(110);
    expect(promoAnim!.keyframes[1].transform).toBe(
      "translateX(108px) translateY(-8px) rotate(0deg) scale(1.09)",
    );
    const d1Ret1 = animRecords.slice(beforePromo).find((r) => r.el === disc1);
    expect(d1Ret1).toBeDefined();
    act(() => d1Ret1!.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc1.style.zIndex).toBe("13");
    expect(disc0.style.zIndex).toBe("30");
    act(() => promoAnim!.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d1Ret2 = animRecords.filter((r) => r.el === disc1 && !r.cancelled).slice(-1)[0];
    act(() => d1Ret2.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc0.style.transform).toBe("translateX(108px) translateY(-8px) rotate(0deg) scale(1.09)");

    // Switch back to LP 2, then drag LP 2 RIGHT to return to sleeve -> promotes LP 1 smoothly without tucking LP 1!
    fireEvent.click(screen.getByTestId("ctrl-d1-front"));
    const d0Behind2 = animRecords.filter((r) => r.el === disc0 && !r.cancelled).slice(-1)[0];
    act(() => d0Behind2.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d1Apex2 = animRecords.filter((r) => r.el === disc1 && !r.cancelled).slice(-1)[0];
    act(() => d1Apex2.anim.onfinish?.({} as AnimationPlaybackEvent));
    const d1Front2 = animRecords.filter((r) => r.el === disc1 && !r.cancelled).slice(-1)[0];
    act(() => d1Front2.anim.onfinish?.({} as AnimationPlaybackEvent));

    onSelect.mockClear();
    const hit1 = disc1.querySelector(".disc-hit")!;
    sendPointer(hit1, "pointerdown", { pointerId: 21, pointerType: "mouse", button: 0, clientX: 338, clientY: 235 });
    sendPointer(window, "pointermove", { pointerId: 21, pointerType: "mouse", clientX: 520, clientY: 245 });
    const dragRelStart = animRecords.length;
    sendPointer(window, "pointerup", { pointerId: 21, pointerType: "mouse", clientX: 520, clientY: 245 });

    expect(onSelect).toHaveBeenCalledWith(-1);
    expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
    expect(disc0.style.zIndex).toBe("26");
    const dragPromoAnim = animRecords.slice(dragRelStart).find((r) => r.el === disc0);
    expect(dragPromoAnim).toBeDefined();
    expect(dragPromoAnim!.keyframes[1].transform).toBe(
      "translateX(108px) translateY(-8px) rotate(0deg) scale(1.09)",
    );

    const portal = screen.getByTestId("vinyl-drag-portal");
    const portalBeat1 = animRecords.slice(dragRelStart).find((r) => r.el === portal)!;
    act(() => {
      portalBeat1.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(disc0.style.zIndex).toBe("30");
    act(() => {
      dragPromoAnim!.anim.onfinish?.({} as AnimationPlaybackEvent);
    });
    expect(disc0.style.transform).toBe("translateX(108px) translateY(-8px) rotate(0deg) scale(1.09)");
    expect(disc1.style.visibility).toBe("");
    expect(disc1.classList.contains("is-front")).toBe(false);
  });

  it("reorients a tucked Side-B disc (pull-out -> flip-to-A -> tuck-back) when playback stops, and cancels cleanly if interrupted", () => {
    const { container } = render(<Harness />);
    finishFanOut();

    const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
    const flipper0 = disc0.querySelector<HTMLElement>(".vinyl-disc-flipper")!;

    // Play LP 1 Side B in foreground, then explicitly tuck LP 1 into sleeve keeping Side B playing
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    act(() => {
      vi.advanceTimersByTime(420);
    });
    const f1 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => f1.anim.onfinish?.({} as AnimationPlaybackEvent));
    const f2 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => f2.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(flipper0).toHaveAttribute("data-disc-face", "back");

    fireEvent.click(screen.getByTestId("ctrl-tuck-playing"));
    expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
    expect(flipper0).toHaveAttribute("data-disc-face", "back");

    // Stop playback while tucked -> must NOT flip inside sleeve; sets data-disc-reorienting="true" and pulls out first
    const reorientStart = animRecords.length;
    fireEvent.click(screen.getByTestId("ctrl-end"));
    expect(disc0).toHaveAttribute("data-disc-reorienting", "true");
    expect(flipper0).toHaveAttribute("data-disc-face", "back");
    expect(animRecords.slice(reorientStart).filter((r) => r.el === flipper0)).toHaveLength(0);

    // Beat 1a: disc0 pulls out to apex (360ms)
    const b1a = animRecords.slice(reorientStart).find((r) => r.el === disc0)!;
    expect(b1a.options.duration).toBe(360);
    const beforeB1b = animRecords.length;
    act(() => b1a.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc0.style.zIndex).toBe("28");

    // Beat 1b: disc0 glides out to open air frontTransform (420ms)
    const b1b = animRecords.slice(beforeB1b).find((r) => r.el === disc0)!;
    expect(b1b.options.duration).toBe(420);
    const beforeB2 = animRecords.length;
    act(() => b1b.anim.onfinish?.({} as AnimationPlaybackEvent));

    // Beat 2: 80ms settle, then unhurried flip (290ms / 310ms)
    act(() => {
      vi.advanceTimersByTime(80);
    });
    const rP1 = animRecords.slice(beforeB2).find((r) => r.el === flipper0)!;
    expect(rP1.options.duration).toBe(290);
    act(() => rP1.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(flipper0).toHaveAttribute("data-disc-face", "front");
    const rP2 = animRecords.slice(beforeB2).filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    expect(rP2.options.duration).toBe(310);
    const beforeB3 = animRecords.length;
    act(() => rP2.anim.onfinish?.({} as AnimationPlaybackEvent));

    // Beat 3: 140ms pause, glide to apex (340ms), drop z-index, glide to rest (440ms)
    act(() => {
      vi.advanceTimersByTime(140);
    });
    const b3a = animRecords.slice(beforeB3).find((r) => r.el === disc0)!;
    expect(b3a.options.duration).toBe(340);
    const beforeB3b = animRecords.length;
    act(() => b3a.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc0.style.zIndex).toBe("14");
    const b3b = animRecords.slice(beforeB3b).find((r) => r.el === disc0)!;
    expect(b3b.options.duration).toBe(440);
    act(() => b3b.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(disc0).not.toHaveAttribute("data-disc-reorienting");
    expect(disc0.style.transform).toBe("translateX(92px) translateY(0px) rotate(-18deg) scale(1)");

    // Interrupt mid-reorientation by clicking LP 1 -> cancels cleanly, clears data-disc-reorienting, finishes flip in foreground
    fireEvent.click(screen.getByTestId("ctrl-d0-back"));
    fireEvent.click(screen.getByTestId("ctrl-play-d0-back"));
    act(() => {
      vi.advanceTimersByTime(420);
    });
    const f3 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => f3.anim.onfinish?.({} as AnimationPlaybackEvent));
    const f4 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => f4.anim.onfinish?.({} as AnimationPlaybackEvent));
    fireEvent.click(screen.getByTestId("ctrl-tuck-playing"));
    fireEvent.click(screen.getByTestId("ctrl-end"));
    expect(disc0).toHaveAttribute("data-disc-reorienting", "true");

    fireEvent.click(screen.getByTestId("ctrl-d0-front"));
    expect(disc0).not.toHaveAttribute("data-disc-reorienting");
    const intP1 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    expect(intP1).toBeDefined();
    act(() => intP1.anim.onfinish?.({} as AnimationPlaybackEvent));
    const intP2 = animRecords.filter((r) => r.el === flipper0 && !r.cancelled).slice(-1)[0];
    act(() => intP2.anim.onfinish?.({} as AnimationPlaybackEvent));
    expect(flipper0).toHaveAttribute("data-disc-face", "front");
    expect(flipper0.style.transform).toBe("");
    expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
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
});
