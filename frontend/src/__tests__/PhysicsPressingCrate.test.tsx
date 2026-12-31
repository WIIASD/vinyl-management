import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { PhysicsPressingCrate } from "../components/PhysicsPressingCrate";
import { CRATE_PREFS_STORAGE_KEY } from "../lib/cratePrefs";
import * as discPhysics from "../lib/discPhysics";
import * as useAnimatedMount from "../lib/useAnimatedMount";
import type { ReleaseSummary } from "../types";

const cancelCleanupSpy = vi.fn();
const scheduleCleanupSpy = vi.fn();
const getDiscSpriteSpy = vi.fn((_req: unknown, _onReady?: unknown) => null);

vi.mock("../lib/discSpriteCache", () => ({
  getDiscSprite: (req: unknown, onReady?: unknown) => getDiscSpriteSpy(req, onReady),
  buildDiscSpriteKey: (req: { releaseId: number; discIdx: number }) =>
    `${req.releaseId}-${req.discIdx}`,
  buildDiscFallbackKey: (disc: { finish: string; base: string }) =>
    `${disc.finish}|${disc.base}`,
  cancelDiscSpriteCacheCleanup: (...args: unknown[]) => cancelCleanupSpy(...args),
  scheduleDiscSpriteCacheCleanup: (...args: unknown[]) => scheduleCleanupSpy(...args),
}));

function makeRelease(
  releaseId: number,
  title: string,
  formatText: string,
  qty = "1",
): ReleaseSummary {
  return {
    instance_id: releaseId * 10,
    release_id: releaseId,
    folder_id: 0,
    date_added: "2026-01-01",
    rating: 0,
    title,
    artists: [`Artist ${releaseId}`],
    year: 2024,
    genres: ["Rock"],
    styles: [],
    labels: [],
    formats: [{ name: "Vinyl", qty, text: formatText, descriptions: ["LP"] }],
    cover_image: null,
    thumb: null,
    master_id: null,
    media_condition: null,
    sleeve_condition: null,
    notes_text: null,
    lowest_price: 40,
    num_for_sale: 2,
    price_updated_at: null,
    track_titles: [],
    purchase: null,
    valuation: {
      fallback_value: 40,
      value_source: "marketplace",
      traded_market_value: 40,
      last_known_price: 40,
      gain_usd: null,
      gain_pct: null,
    },
  };
}

describe("PhysicsPressingCrate", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("defaults to including Classic Black discs, respawns on Re-drop, resets Zero-G, and filters to All Colored", () => {
    const spawnSpy = vi.spyOn(discPhysics, "spawnBodiesForCrate");
    const items = [
      makeRelease(1, "Crimson Tide", "Red Splatter"),
      makeRelease(2, "Golden Hour", "Translucent Gold"),
      makeRelease(3, "Midnight Pressing", "Black"),
    ];

    render(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} />);

    const initialCalls = spawnSpy.mock.calls.length;
    expect(initialCalls).toBe(1);
    expect(spawnSpy.mock.calls[0][0]).toHaveLength(3);

    const allDiscsBtn = screen.getByRole("button", { name: /All Discs\s*3/i });
    const coloredBtn = screen.getByRole("button", { name: /All Colored\s*2/i });
    expect(allDiscsBtn).toHaveAttribute("aria-pressed", "true");
    expect(coloredBtn).toHaveAttribute("aria-pressed", "false");

    const zeroGBtn = screen.getByRole("button", { name: /Zero-G/i });
    expect(zeroGBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(zeroGBtn);
    expect(zeroGBtn).toHaveAttribute("aria-pressed", "true");

    const redropBtn = screen.getByRole("button", { name: /Re-drop/i });
    fireEvent.click(redropBtn);

    expect(spawnSpy.mock.calls.length).toBe(initialCalls + 1);
    expect(zeroGBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(coloredBtn);
    expect(coloredBtn).toHaveAttribute("aria-pressed", "true");
    expect(allDiscsBtn).toHaveAttribute("aria-pressed", "false");
    expect(spawnSpy.mock.calls.length).toBe(initialCalls + 2);
    expect(spawnSpy.mock.calls[spawnSpy.mock.calls.length - 1][0]).toHaveLength(2);

    fireEvent.click(allDiscsBtn);
    expect(allDiscsBtn).toHaveAttribute("aria-pressed", "true");
    expect(spawnSpy.mock.calls[spawnSpy.mock.calls.length - 1][0]).toHaveLength(3);
  });

  it("defaults to All LPs, prefers multi-LP default selection with set badge, and toggles to 1 Hero / Release", () => {
    vi.spyOn(useAnimatedMount, "prefersReducedMotion").mockReturnValue(true);
    const spawnSpy = vi.spyOn(discPhysics, "spawnBodiesForCrate");
    const items = [
      makeRelease(1, "Solo First", "Red Splatter", "1"),
      makeRelease(2, "Double Deluxe", "Translucent Gold", "2"),
      makeRelease(3, "Triple Box", "Blue Marble", "3"),
    ];

    render(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} />);

    const initialCalls = spawnSpy.mock.calls.length;
    const allLpsBtn = screen.getByRole("button", { name: /All LPs \(6\)/i });
    const heroBtn = screen.getByRole("button", { name: /1 Hero \/ Release/i });

    expect(allLpsBtn).toHaveAttribute("aria-pressed", "true");
    expect(heroBtn).toHaveAttribute("aria-pressed", "false");
    expect(spawnSpy.mock.calls[0][0]).toHaveLength(6);
    expect(screen.getByRole("heading", { name: "Triple Box" })).toBeInTheDocument();
    expect(screen.getByText(/LP 1\/3 · 3-disc set/i)).toBeInTheDocument();

    fireEvent.click(heroBtn);

    expect(heroBtn).toHaveAttribute("aria-pressed", "true");
    expect(allLpsBtn).toHaveAttribute("aria-pressed", "false");
    expect(spawnSpy.mock.calls.length).toBe(initialCalls + 1);
    expect(spawnSpy.mock.calls[spawnSpy.mock.calls.length - 1][0]).toHaveLength(3);
    expect(screen.queryByText(/disc set/i)).not.toBeInTheDocument();

    fireEvent.click(allLpsBtn);

    expect(allLpsBtn).toHaveAttribute("aria-pressed", "true");
    expect(spawnSpy.mock.calls[spawnSpy.mock.calls.length - 1][0]).toHaveLength(6);
    expect(screen.getByText(/LP 1\/3 · 3-disc set/i)).toBeInTheDocument();
  });

  it("renders the floating detail card and dismisses it cleanly on close", () => {
    vi.spyOn(useAnimatedMount, "prefersReducedMotion").mockReturnValue(true);
    const items = [
      makeRelease(1, "Crimson Tide", "Red Splatter"),
      makeRelease(2, "Golden Hour", "Translucent Gold"),
    ];

    render(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} />);

    const closeBtn = screen.getByRole("button", { name: "Close disc details" });
    expect(closeBtn).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Crimson Tide" })).toBeInTheDocument();

    fireEvent.click(closeBtn);

    expect(screen.queryByRole("button", { name: "Close disc details" })).not.toBeInTheDocument();
    expect(screen.getByText(/Tap any disc to inspect/i)).toBeInTheDocument();
  });

  it("starts with tuning drawer collapsed, opens on Tune click with 6 sliders, persists across remount, resets, and collapses", () => {
    vi.spyOn(useAnimatedMount, "prefersReducedMotion").mockReturnValue(true);
    const spawnSpy = vi.spyOn(discPhysics, "spawnBodiesForCrate");
    const items = [
      makeRelease(1, "Crimson Tide", "Red Splatter"),
      makeRelease(2, "Golden Hour", "Translucent Gold"),
    ];

    const firstRender = render(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} />);

    const initialCalls = spawnSpy.mock.calls.length;
    const tuneBtn = screen.getByRole("button", { name: /Tune/i });
    expect(tuneBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("slider", { name: "Explosion Power" })).not.toBeInTheDocument();

    fireEvent.click(tuneBtn);
    expect(tuneBtn).toHaveAttribute("aria-pressed", "true");

    const explosionSlider = screen.getByRole("slider", { name: "Explosion Power" });
    const thresholdSlider = screen.getByRole("slider", { name: "Fling Threshold" });
    const bounceSlider = screen.getByRole("slider", { name: "Bounciness" });
    const brightnessSlider = screen.getByRole("slider", { name: "Backdrop Brightness" });
    const linkContrastSlider = screen.getByRole("slider", { name: "Link Contrast" });
    const maxVisibleSlider = screen.getByRole("slider", { name: "Max Visible Discs" });

    expect(screen.getAllByRole("slider")).toHaveLength(6);
    expect(explosionSlider).toHaveValue("3");
    expect(thresholdSlider).toHaveValue("500");
    expect(bounceSlider).toHaveValue("0.7");
    expect(brightnessSlider).toHaveValue("100");
    expect(linkContrastSlider).toHaveValue("1.2");
    expect(maxVisibleSlider).toHaveValue("250");
    expect(screen.queryByText(/High counts may reduce mobile FPS/i)).not.toBeInTheDocument();

    fireEvent.change(explosionSlider, { target: { value: "3.6" } });
    fireEvent.change(thresholdSlider, { target: { value: "725" } });
    fireEvent.change(bounceSlider, { target: { value: "0.75" } });
    fireEvent.change(brightnessSlider, { target: { value: "70" } });
    fireEvent.change(linkContrastSlider, { target: { value: "1.8" } });

    expect(screen.getByText("3.6×")).toBeInTheDocument();
    expect(screen.getByText("725 px/s")).toBeInTheDocument();
    expect(screen.getByText("0.75")).toBeInTheDocument();
    expect(screen.getByText("70%")).toBeInTheDocument();
    expect(screen.getByText("1.8×")).toBeInTheDocument();
    expect(spawnSpy.mock.calls.length).toBe(initialCalls);

    fireEvent.change(maxVisibleSlider, { target: { value: "500" } });
    expect(screen.getByText("500")).toBeInTheDocument();
    expect(screen.getByText(/High counts may reduce mobile FPS/i)).toBeInTheDocument();
    expect(window.localStorage.getItem(CRATE_PREFS_STORAGE_KEY)).toBeTruthy();

    // Remount and verify all 6 values persisted from localStorage
    firstRender.unmount();
    render(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Tune/i }));
    expect(screen.getByRole("slider", { name: "Explosion Power" })).toHaveValue("3.6");
    expect(screen.getByRole("slider", { name: "Fling Threshold" })).toHaveValue("725");
    expect(screen.getByRole("slider", { name: "Bounciness" })).toHaveValue("0.75");
    expect(screen.getByRole("slider", { name: "Backdrop Brightness" })).toHaveValue("70");
    expect(screen.getByRole("slider", { name: "Link Contrast" })).toHaveValue("1.8");
    expect(screen.getByRole("slider", { name: "Max Visible Discs" })).toHaveValue("500");

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByRole("slider", { name: "Explosion Power" })).toHaveValue("3");
    expect(screen.getByRole("slider", { name: "Fling Threshold" })).toHaveValue("500");
    expect(screen.getByRole("slider", { name: "Bounciness" })).toHaveValue("0.7");
    expect(screen.getByRole("slider", { name: "Backdrop Brightness" })).toHaveValue("100");
    expect(screen.getByRole("slider", { name: "Link Contrast" })).toHaveValue("1.2");
    expect(screen.getByRole("slider", { name: "Max Visible Discs" })).toHaveValue("250");
    expect(screen.queryByText(/High counts may reduce mobile FPS/i)).not.toBeInTheDocument();
    expect(window.localStorage.getItem(CRATE_PREFS_STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Tune/i }));
    expect(screen.queryByRole("slider", { name: "Explosion Power" })).not.toBeInTheDocument();
  });

  it("samples large collections to maxVisibleDiscs, shows ratio badge and Shuffle button, and keeps full pool counts", () => {
    vi.spyOn(useAnimatedMount, "prefersReducedMotion").mockReturnValue(true);
    const spawnSpy = vi.spyOn(discPhysics, "spawnBodiesForCrate");
    const items = Array.from({ length: 160 }, (_, i) =>
      makeRelease(i + 1, `Release ${i + 1}`, i % 3 === 0 ? "Red Splatter" : "Black", "2"),
    );

    render(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} />);

    // Full pool has 320 discs, capped to default 250
    expect(screen.getByRole("button", { name: /All LPs \(320\)/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /All Discs\s*320/i })).toBeInTheDocument();
    expect(screen.getByText(/250 \/ 320 discs/i)).toBeInTheDocument();
    expect(spawnSpy.mock.calls[0][0]).toHaveLength(250);

    const shuffleBtn = screen.getByRole("button", { name: /Shuffle/i });
    const firstIds = spawnSpy.mock.calls[0][0].map((d) => d.id).join(",");
    fireEvent.click(shuffleBtn);
    const nextIds = spawnSpy.mock.calls[spawnSpy.mock.calls.length - 1][0]
      .map((d) => d.id)
      .join(",");
    expect(nextIds).not.toBe(firstIds);
  });

  it("cancels sprite cleanup on mount, schedules cleanup and zeroes canvas on unmount, and respects paused prop", () => {
    cancelCleanupSpy.mockClear();
    scheduleCleanupSpy.mockClear();
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(42);
    const cancelRafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const items = [makeRelease(1, "Crimson Tide", "Red Splatter")];

    const { container, unmount, rerender } = render(
      <PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} paused />,
    );

    expect(cancelCleanupSpy).toHaveBeenCalledTimes(1);
    expect(rafSpy).not.toHaveBeenCalled();

    rerender(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} paused={false} />);
    expect(rafSpy).toHaveBeenCalled();

    const canvas = container.querySelector("canvas")!;
    canvas.width = 400;
    canvas.height = 300;
    unmount();

    expect(cancelRafSpy).toHaveBeenCalled();
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
    expect(scheduleCleanupSpy).toHaveBeenCalledTimes(1);
  });

  it("hides the floating detail card while the selected disc moves fast and reveals it on sleep settle", () => {
    vi.spyOn(useAnimatedMount, "prefersReducedMotion").mockReturnValue(false);
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    let spawnedBodies: discPhysics.DiscBody[] = [];
    const origSpawn = discPhysics.spawnBodiesForCrate;
    vi.spyOn(discPhysics, "spawnBodiesForCrate").mockImplementation((...args) => {
      spawnedBodies = origSpawn(...args);
      for (const b of spawnedBodies) {
        b.spawned = true;
        b.vx = 200;
        b.vy = 0;
      }
      return spawnedBodies;
    });

    const stepSpy = vi.spyOn(discPhysics, "stepDiscPhysics").mockImplementation(() => ({
      activeCount: spawnedBodies.length,
      allSpawned: true,
      kineticEnergy: 0,
      maxSpeedObserved: spawnedBodies[0] ? Math.hypot(spawnedBodies[0].vx, spawnedBodies[0].vy) : 0,
      sleeping: spawnedBodies[0] ? spawnedBodies[0].vx === 0 && spawnedBodies[0].vy === 0 : true,
      blasts: [],
    }));

    const items = [makeRelease(1, "Crimson Tide", "Red Splatter")];
    const { container } = render(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} />);

    const card = container.querySelector('button[aria-label="Close disc details"]')!
      .parentElement!;
    expect(spawnedBodies).toHaveLength(1);
    expect(card.style.visibility).toBe("hidden");

    // First frame: disc still moving fast (vx = 200) -> stays hidden
    const firstTick = rafQueue.shift()!;
    firstTick(performance.now() + 16);
    expect(stepSpy).toHaveBeenCalledTimes(1);
    expect(card.style.visibility).toBe("hidden");
    expect(card.style.opacity).toBe("0");
    expect(card.style.pointerEvents).toBe("none");

    // Next frame: disc settles (vx = 0, vy = 0) and engine reports sleeping -> revealed on final frame
    spawnedBodies[0].vx = 0;
    spawnedBodies[0].vy = 0;
    const sleepTick = rafQueue.shift()!;
    sleepTick(performance.now() + 32);
    expect(stepSpy).toHaveBeenCalledTimes(2);
    expect(card.style.visibility).toBe("visible");
    expect(card.style.opacity).toBe("1");
    expect(card.style.pointerEvents).toBe("auto");
    expect(screen.getByRole("button", { name: "Close disc details" })).toBeInTheDocument();
    expect(rafQueue).toHaveLength(0);
  });

  it("applies formatCoverSrc to picture-disc sprite requests and the floating detail banner CoverArt", () => {
    vi.spyOn(useAnimatedMount, "prefersReducedMotion").mockReturnValue(true);
    getDiscSpriteSpy.mockClear();

    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      clip: vi.fn(),
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) =>
      kind === "2d" ? mockCtx : origGetContext.call(document.createElement("canvas"), kind),
    );

    const items = [
      {
        ...makeRelease(42, "Picture Pressing", "Picture Disc"),
        cover_image: "./covers/42.jpg?v=1",
      },
    ];
    const formatCoverSrc = vi.fn((url: string | null) =>
      url === "./covers/42.jpg?v=1" ? "./covers/thumbs/42_w160.jpg?v=1" : url,
    );

    render(
      <PhysicsPressingCrate
        items={items}
        onOpenRelease={vi.fn()}
        formatCoverSrc={formatCoverSrc}
      />,
    );

    expect(formatCoverSrc).toHaveBeenCalledWith("./covers/42.jpg?v=1");
    expect(getDiscSpriteSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        releaseId: 42,
        coverSrc: "./covers/thumbs/42_w160.jpg?v=1",
      }),
      expect.any(Function),
    );
    const img = screen.getByRole("img", { name: "Picture Pressing" });
    expect(img).toHaveAttribute("src", "./covers/thumbs/42_w160.jpg?v=1");
  });

  it("exposes transition origin markers on the floating card and passes the card element when clicking Open or cover/title", () => {
    vi.spyOn(useAnimatedMount, "prefersReducedMotion").mockReturnValue(true);
    const onOpenRelease = vi.fn();
    const items = [makeRelease(77, "Velvet Groove", "Red Splatter")];

    const { container } = render(
      <PhysicsPressingCrate items={items} onOpenRelease={onOpenRelease} />,
    );

    const card = container.querySelector<HTMLElement>('[data-release-card="77"]');
    expect(card).not.toBeNull();
    expect(card!.querySelector("[data-transition-cover]")).not.toBeNull();
    expect(card!.querySelector("[data-transition-cover-media]")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Open$/i }));
    expect(onOpenRelease).toHaveBeenLastCalledWith(card, 77);

    fireEvent.click(screen.getByRole("heading", { name: "Velvet Groove" }));
    expect(onOpenRelease).toHaveBeenLastCalledWith(card, 77);
    expect(onOpenRelease).toHaveBeenCalledTimes(2);
  });

  it("coalesces bursts of sprite-ready callbacks to at most one drawFrame per animation frame", () => {
    vi.spyOn(useAnimatedMount, "prefersReducedMotion").mockReturnValue(true);
    const readyCallbacks: Array<() => void> = [];
    const mockBitmapSprite = { width: 128, height: 128, close: vi.fn() } as unknown as ImageBitmap;
    getDiscSpriteSpy.mockImplementation((_req: unknown, onReady?: unknown) => {
      if (typeof onReady === "function") readyCallbacks.push(onReady as () => void);
      return mockBitmapSprite as unknown as null;
    });

    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const drawImageSpy = vi.fn();
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      drawImage: drawImageSpy,
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      clip: vi.fn(),
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) =>
      kind === "2d" ? mockCtx : origGetContext.call(document.createElement("canvas"), kind),
    );

    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const items = [
      makeRelease(1, "Crimson Tide", "Red Splatter"),
      makeRelease(2, "Golden Hour", "Translucent Gold"),
      makeRelease(3, "Blue Swirl", "Blue Swirl"),
    ];

    render(<PhysicsPressingCrate items={items} onOpenRelease={vi.fn()} />);

    expect(readyCallbacks.length).toBeGreaterThanOrEqual(3);

    // While the physics rAF loop is pending (rafRef.current !== null), sprite-ready bursts
    // piggyback on the active rAF without scheduling extra animation frames.
    const rafCallsAfterMount = rafSpy.mock.calls.length;
    for (let i = 0; i < 10; i++) {
      readyCallbacks[i % readyCallbacks.length]();
    }
    expect(rafSpy.mock.calls.length).toBe(rafCallsAfterMount);

    // Drain the initial physics rAF(s) until the reduced-motion crate sleeps (rafRef.current === null)
    let safety = 0;
    while (rafQueue.length > 0 && safety < 10) {
      safety += 1;
      rafQueue.shift()!(performance.now() + safety * 16);
    }

    const drawCountBeforeBurst = drawImageSpy.mock.calls.length;
    rafSpy.mockClear();

    // Fire 15 sprite-ready notifications synchronously while sleeping
    for (let i = 0; i < 15; i++) {
      readyCallbacks[i % readyCallbacks.length]();
    }

    // Coalesced into a single rAF with zero synchronous redraws before rAF fires
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(drawImageSpy.mock.calls.length).toBe(drawCountBeforeBurst);

    // Executing that single rAF repaints once with the ImageBitmap sprites
    rafQueue.shift()!(performance.now() + 200);
    expect(drawImageSpy.mock.calls.length).toBeGreaterThan(drawCountBeforeBurst);
    expect(drawImageSpy).toHaveBeenCalledWith(
      mockBitmapSprite,
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    );
  });
});
