import { fireEvent, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtworkZoom } from "../components/ArtworkZoom";
import {
  buildShowcaseShareUrl,
  parseShowcaseListeningMoment,
  stripMomentQueryParams,
} from "../lib/randomSpin";
import {
  buildPostcardFilename,
  downloadVinylPostcard,
  POSTCARD_HEIGHT,
  POSTCARD_WIDTH,
  renderVinylPostcardBlob,
} from "../lib/vinylPostcard";
import type { VinylDiscSpec, VinylFinish } from "../lib/vinylPressing";
import {
  attachDiscInspectionPointerHandlers,
  computeLampPercent,
  computeOrientationSpecular,
  computeSpecularAngleDeg,
  DEFAULT_LAMP_X_PERCENT,
  DEFAULT_LAMP_Y_PERCENT,
  DEFAULT_SPECULAR_ANGLE_DEG,
  isBacklightEligible,
  useDiscLightInspection,
} from "../lib/waxInspection";

function makeDisc(overrides: Partial<VinylDiscSpec> = {}): VinylDiscSpec {
  return {
    label: "Translucent Amber Splatter",
    finish: "translucent",
    base: "#c97a2c",
    secondary: "#8f242c",
    tertiary: "#f0d39c",
    labelColor: "#d6a054",
    rpm: "33",
    ...overrides,
  };
}

function dispatchPointerMove(el: HTMLElement, clientX: number, clientY: number): void {
  // jsdom lacks PointerEvent, so MouseEvent preserves clientX/clientY identically to PointerEvent extends MouseEvent
  el.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX, clientY }));
}

function dispatchPointerLeave(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent("pointerleave", { bubbles: false }));
}

function stubReducedMotion(matches: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? matches : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

describe("waxInspection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("classifies backlight eligibility accurately across all finishes and media", () => {
    const eligibleFinishes: VinylFinish[] = [
      "translucent",
      "splatter",
      "swirl",
      "smoke",
      "galaxy",
      "metallic",
      "liquid",
      "glow",
    ];
    const ineligibleFinishes: VinylFinish[] = ["black", "solid", "picture", "striped", "split"];

    for (const finish of eligibleFinishes) {
      expect(isBacklightEligible(makeDisc({ finish })), `${finish} should be eligible`).toBe(true);
    }
    for (const finish of ineligibleFinishes) {
      expect(isBacklightEligible(makeDisc({ finish })), `${finish} should be ineligible`).toBe(
        false,
      );
    }

    // Optical discs (CD/DVD/Blu-ray) and non-vinyl media (Cassette) are never eligible
    expect(isBacklightEligible(makeDisc({ finish: "translucent", optical: true }))).toBe(false);
    expect(isBacklightEligible(makeDisc({ finish: "translucent", medium: "Cassette" }))).toBe(
      false,
    );
    expect(isBacklightEligible(makeDisc({ finish: "glow", medium: "CD" }))).toBe(false);
    expect(isBacklightEligible(null)).toBe(false);
    expect(isBacklightEligible(undefined)).toBe(false);
  });

  it("computes clockwise-from-top specular angles and clamped lamp coordinates", () => {
    const rect = { left: 100, top: 200, width: 200, height: 200 };
    // Center is (200, 300)
    expect(computeSpecularAngleDeg(200, 200, rect)).toBeCloseTo(0, 5); // 12 o'clock
    expect(computeSpecularAngleDeg(300, 300, rect)).toBeCloseTo(90, 5); // 3 o'clock
    expect(computeSpecularAngleDeg(200, 400, rect)).toBeCloseTo(180, 5); // 6 o'clock
    expect(computeSpecularAngleDeg(100, 300, rect)).toBeCloseTo(270, 5); // 9 o'clock

    // Center & degenerate rect fall back to default specular angle
    expect(computeSpecularAngleDeg(200, 300, rect)).toBe(DEFAULT_SPECULAR_ANGLE_DEG);
    expect(computeSpecularAngleDeg(150, 250, { left: 0, top: 0, width: 0, height: 0 })).toBe(
      DEFAULT_SPECULAR_ANGLE_DEG,
    );

    expect(computeLampPercent(100, 200, rect)).toEqual({ x: 0, y: 0 });
    expect(computeLampPercent(200, 300, rect)).toEqual({ x: 50, y: 50 });
    expect(computeLampPercent(300, 400, rect)).toEqual({ x: 100, y: 100 });
    expect(computeLampPercent(50, 600, rect)).toEqual({ x: 0, y: 100 });
    expect(computeLampPercent(200, 300, { left: 0, top: 0, width: 0, height: 0 })).toEqual({
      x: DEFAULT_LAMP_X_PERCENT,
      y: DEFAULT_LAMP_Y_PERCENT,
    });

    // Orientation tilt helper
    const tilt = computeOrientationSpecular(45, 45);
    expect(tilt).not.toBeNull();
    expect(tilt!.lampX).toBeCloseTo(85, 5);
    expect(tilt!.lampY).toBeCloseTo(46, 5);
    expect(tilt!.angleDeg).toBeCloseTo(90, 5);
    expect(computeOrientationSpecular(null, 45)).toBeNull();
  });

  it("writes CSS custom properties imperatively with zero React re-renders and respects reduced motion", () => {
    stubReducedMotion(false);
    let renderCount = 0;

    function Probe({ enabled }: { enabled: boolean }) {
      renderCount += 1;
      const ref = useRef<HTMLDivElement>(null);
      useDiscLightInspection(ref, enabled);
      return <div ref={ref} data-testid="disc-probe" />;
    }

    const { rerender, unmount } = render(<Probe enabled />);
    const el = screen.getByTestId("disc-probe");
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    expect(renderCount).toBe(1);
    dispatchPointerMove(el, 200, 100);
    expect(renderCount).toBe(1);
    expect(el.style.getPropertyValue("--specular-angle")).toBe("90.0deg");
    expect(el.style.getPropertyValue("--lamp-x")).toBe("100.0%");
    expect(el.style.getPropertyValue("--lamp-y")).toBe("50.0%");

    dispatchPointerLeave(el);
    expect(el.style.getPropertyValue("--specular-angle")).toBe("");
    expect(el.style.getPropertyValue("--lamp-x")).toBe("");
    expect(el.style.getPropertyValue("--lamp-y")).toBe("");

    // Disabling clears vars
    dispatchPointerMove(el, 100, 0);
    expect(el.style.getPropertyValue("--specular-angle")).toBe("0.0deg");
    rerender(<Probe enabled={false} />);
    expect(el.style.getPropertyValue("--specular-angle")).toBe("");
    unmount();

    // Under prefers-reduced-motion, handler is a no-op
    stubReducedMotion(true);
    const reducedEl = document.createElement("div");
    vi.spyOn(reducedEl, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const cleanup = attachDiscInspectionPointerHandlers(reducedEl);
    dispatchPointerMove(reducedEl, 200, 100);
    expect(reducedEl.style.getPropertyValue("--specular-angle")).toBe("");
    cleanup();
  });
});

describe("listening moment URL serialization & parsing", () => {
  const loc = { origin: "https://showcase.example.com", pathname: "/vinyl/" };

  it("omits default params so bare shares stay clean /release/<id>/ URLs", () => {
    expect(buildShowcaseShareUrl(301, loc)).toBe("https://showcase.example.com/vinyl/release/301/");
    expect(
      buildShowcaseShareUrl(301, loc, { disc: 1, side: "A", pulled: false, lamp: false }),
    ).toBe("https://showcase.example.com/vinyl/release/301/");
    expect(buildShowcaseShareUrl(301, loc, { disc: 1, side: "a" })).toBe(
      "https://showcase.example.com/vinyl/release/301/",
    );
  });

  it("round-trips non-default listening moments and omits disc 2 default front side C", () => {
    const url1 = buildShowcaseShareUrl(301, loc, {
      disc: 2,
      side: "C",
      pulled: true,
      track: "C1",
      lamp: true,
    });
    expect(url1).toBe(
      "https://showcase.example.com/vinyl/release/301/?disc=2&pulled=1&track=C1&lamp=1",
    );
    const parsed1 = parseShowcaseListeningMoment(new URL(url1).search);
    expect(parsed1).toEqual({ disc: 2, pulled: true, track: "C1", lamp: true });

    const url2 = buildShowcaseShareUrl(301, loc, {
      disc: 2,
      side: "D",
      pulled: true,
    });
    expect(url2).toBe("https://showcase.example.com/vinyl/release/301/?disc=2&side=D&pulled=1");
    expect(parseShowcaseListeningMoment(new URL(url2).search)).toEqual({
      disc: 2,
      side: "D",
      pulled: true,
    });

    // Side B on disc 1 omits disc=1 but preserves side=B
    const url3 = buildShowcaseShareUrl(301, loc, { disc: 1, side: "B", pulled: true });
    expect(url3).toBe("https://showcase.example.com/vinyl/release/301/?side=B&pulled=1");
    expect(parseShowcaseListeningMoment("#/release/301?side=B&pulled=1")).toEqual({
      side: "B",
      pulled: true,
    });
  });

  it("returns null for empty/invalid moment strings and strips only moment keys", () => {
    expect(parseShowcaseListeningMoment("")).toBeNull();
    expect(parseShowcaseListeningMoment("#/release/301")).toBeNull();
    expect(parseShowcaseListeningMoment("?genre=Jazz&sort=title")).toBeNull();
    expect(parseShowcaseListeningMoment("?disc=0&pulled=0&lamp=no")).toBeNull();

    expect(
      stripMomentQueryParams("?genre=Jazz&genre=Ambient&disc=2&side=D&pulled=1&track=D2&lamp=1&sort=year"),
    ).toBe("genre=Jazz&genre=Ambient&sort=year");
    expect(stripMomentQueryParams("disc=2&pulled=1")).toBe("");
  });
});

describe("ArtworkZoom inspection extensions", () => {
  const origShowModal = HTMLDialogElement.prototype.showModal;
  const origClose = HTMLDialogElement.prototype.close;

  afterEach(() => {
    HTMLDialogElement.prototype.showModal = origShowModal;
    HTMLDialogElement.prototype.close = origClose;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function mockDialogMethods() {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  }

  it("renders extraActions in the toolbar and wires lampBacklight and specular light inspection", () => {
    mockDialogMethods();
    stubReducedMotion(false);
    const onLampToggle = vi.fn();

    render(
      <ArtworkZoom
        title="Discovery"
        label="LP 1 · Side A"
        onClose={vi.fn()}
        lampBacklight
        enableSpecularLight
        extraActions={
          <button type="button" aria-pressed="true" onClick={onLampToggle}>
            Hold to lamp
          </button>
        }
      >
        <svg data-testid="zoomed-disc-svg" />
      </ArtworkZoom>,
    );

    const dialog = screen.getByRole("dialog", { name: "Discovery (LP 1 · Side A)" });
    const lampBtn = within(dialog).getByRole("button", { name: "Hold to lamp" });
    expect(lampBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(lampBtn);
    expect(onLampToggle).toHaveBeenCalledTimes(1);

    const discWrapper = within(dialog).getByRole("img", { name: "Discovery (LP 1 · Side A)" });
    expect(discWrapper).toHaveAttribute("data-lamp-backlight", "true");
    expect(discWrapper).toHaveAttribute("data-specular-light", "true");
    expect(within(dialog).getByTestId("artwork-zoom-lamp-glow")).toBeInTheDocument();

    vi.spyOn(discWrapper, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 400,
      right: 400,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    dispatchPointerMove(discWrapper, 200, 400);
    expect(discWrapper.style.getPropertyValue("--specular-angle")).toBe("180.0deg");
    expect(discWrapper.style.getPropertyValue("--lamp-x")).toBe("50.0%");
    expect(discWrapper.style.getPropertyValue("--lamp-y")).toBe("100.0%");
  });
});

describe("vinylPostcard generator", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function installCanvasMock() {
    const writtenProps: string[] = [];
    const fillTexts: string[] = [];
    const putImageDataCalls: Array<{ w: number; h: number }> = [];
    const drawImageCalls: number[] = [];
    const createdCanvases: Array<{ width: number; height: number }> = [];

    const makeGradient = () => ({
      addColorStop: vi.fn(),
    });

    const createMockCtx = () => {
      const target: Record<string, unknown> = {
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        font: "",
        textAlign: "left",
        textBaseline: "alphabetic",
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        arcTo: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        fillText: vi.fn((text: string) => {
          fillTexts.push(text);
        }),
        measureText: vi.fn((text: string) => ({ width: text.length * 9 })),
        createLinearGradient: vi.fn(() => makeGradient()),
        createRadialGradient: vi.fn(() => makeGradient()),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        })),
        putImageData: vi.fn((imgData: { width: number; height: number }) => {
          putImageDataCalls.push({ w: imgData.width, h: imgData.height });
        }),
        drawImage: vi.fn(() => {
          drawImageCalls.push(1);
        }),
        getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
      };
      return new Proxy(target, {
        set(obj, prop, value) {
          if (typeof prop === "string") writtenProps.push(prop);
          obj[prop as string] = value;
          return true;
        },
      });
    };

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
      if (tagName.toLowerCase() === "canvas") {
        const el = origCreateElement("canvas");
        const ctx = createMockCtx();
        Object.defineProperty(el, "getContext", {
          configurable: true,
          value: vi.fn(() => ctx),
        });
        Object.defineProperty(el, "toBlob", {
          configurable: true,
          value: vi.fn((cb: BlobCallback, type?: string) => {
            // Minimal valid PNG header signature bytes
            const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
            cb(new Blob([pngBytes], { type: type || "image/png" }));
          }),
        });
        createdCanvases.push(el);
        return el;
      }
      return origCreateElement(tagName);
    }) as typeof document.createElement);

    return { writtenProps, fillTexts, putImageDataCalls, drawImageCalls, createdCanvases };
  }

  it("renders a 1200x630 PNG postcard with zero blur/shadowBlur APIs and full metadata", async () => {
    const mock = installCanvasMock();

    const blob = await renderVinylPostcardBlob({
      releaseId: 404,
      title: "Midnight Listening Room",
      artists: ["Hiroshi Yoshimura (2)"],
      year: 1986,
      label: "Light in the Attic",
      catno: "LITA-042",
      palette: {
        primary: "#2a4c6b",
        secondary: "#19222d",
        accent: "#d6a054",
        is_monochrome: false,
      },
      disc: makeDisc({ finish: "splatter", label: "Clear Amber Splatter" }),
      sideLabel: "B",
      editionStamp: "#0412 / 1000",
      nowSpinning: { position: "B2", title: "Green" },
    });

    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBeGreaterThan(0);

    // Main canvas is strictly 1200x630
    expect(mock.createdCanvases[0].width).toBe(POSTCARD_WIDTH);
    expect(mock.createdCanvases[0].height).toBe(POSTCARD_HEIGHT);

    // Zero banned canvas blur properties ever written
    expect(mock.writtenProps).not.toContain("shadowBlur");
    expect(mock.writtenProps).not.toContain("filter");

    // Procedural disc + sheen pixel buffers were rendered and composited
    expect(mock.putImageDataCalls.length).toBeGreaterThanOrEqual(2);
    expect(mock.drawImageCalls.length).toBeGreaterThanOrEqual(2);

    // Editorial metadata, edition stamp, side stamp, and Now Spinning line drawn
    expect(mock.fillTexts.some((t) => t.includes("Midnight Listening Room"))).toBe(true);
    expect(mock.fillTexts.some((t) => t.includes("Hiroshi Yoshimura"))).toBe(true);
    expect(mock.fillTexts.some((t) => t.includes("1986 · Light in the Attic · LITA-042"))).toBe(
      true,
    );
    expect(mock.fillTexts.some((t) => t.includes("#0412 / 1000"))).toBe(true);
    expect(mock.fillTexts.some((t) => t === "SIDE B")).toBe(true);
    expect(mock.fillTexts.some((t) => t === "NOW SPINNING")).toBe(true);
    expect(mock.fillTexts.some((t) => t.includes("B2 · Green"))).toBe(true);
  });

  it("falls back gracefully when external cover image fails to load and downloads with clean filename", async () => {
    installCanvasMock();

    // Simulate failed external image load
    class FailingImage {
      crossOrigin = "";
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("Image", FailingImage);

    const createObjectURL = vi.fn(() => "blob:mock-postcard");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    expect(
      buildPostcardFilename({
        title: "Selected Ambient Works 85–92",
        artists: ["Aphex Twin (1)"],
      }),
    ).toBe("aphex-twin-selected-ambient-works-85-92-postcard.png");

    const blob = await downloadVinylPostcard({
      title: "Selected Ambient Works",
      artists: ["Aphex Twin"],
      coverUrl: "https://external.example.invalid/cover.jpg",
      disc: makeDisc({ finish: "black", label: "Classic Black" }),
    });

    expect(blob.type).toBe("image/png");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});
