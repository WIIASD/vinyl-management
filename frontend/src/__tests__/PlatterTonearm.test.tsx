import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GrooveBandOverlay, PlatterTonearm } from "../components/PlatterTonearm";
import { makeTrackPreviewKey } from "../components/TracklistView";
import {
  BAND_DIVIDER_WIDTH,
  buildGrooveBands,
  computeNormalizedDiscRadius,
  DEFAULT_TRACK_DURATION_SEC,
  findGrooveBandAtRadius,
  formatGrooveTooltip,
  getDiscPlayingPlaybackRate,
  GROOVE_INNER_R,
  GROOVE_OUTER_R,
  MIN_BAND_RADIAL_WIDTH,
} from "../lib/grooveBands";
import {
  isNeedleDropSfxEnabled,
  NEEDLE_DROP_SFX_STORAGE_KEY,
  playNeedleDropSfx,
  resetNeedleDropAudioForTest,
  setNeedleDropSfxEnabled,
} from "../lib/needleDropAudio";
import {
  computeStylusPoint,
  computeTonearmAngleDeg,
  computeTonearmGeometry,
  interpolateBandRadius,
  PARKED_R_NORM,
} from "../lib/tonearmGeometry";
import type { PreviewTimeSnapshot, TrackPreviewState } from "../lib/useTrackPreviewAudio";
import {
  partitionTracksByDisc,
  type VinylDiscSpec,
  type VinylPackaging,
} from "../lib/vinylPressing";
import type { TrackItem } from "../types";

const SAMPLE_DISC_33: VinylDiscSpec = {
  label: "Classic Black",
  finish: "black",
  base: "#151619",
  secondary: "#2a2d33",
  labelColor: "#c89648",
  size: "12in",
  rpm: "33",
};

const SAMPLE_DISC_45: VinylDiscSpec = {
  ...SAMPLE_DISC_33,
  size: "7in",
  rpm: "45",
};

const SAMPLE_DISC_78: VinylDiscSpec = {
  ...SAMPLE_DISC_33,
  size: "10in",
  rpm: "78",
};

const SAMPLE_TRACKLIST: TrackItem[] = [
  {
    position: "A1",
    title: "Opening Overture",
    duration: "2:00",
    type: "track",
    preview_url: "https://audio.example.test/a1.m4a",
  },
  {
    position: "A2",
    title: "Midnight Waltz",
    duration: "6:00",
    type: "track",
    preview_url: "https://audio.example.test/a2.m4a",
  },
  {
    position: "A3",
    title: "Coda in Brass",
    duration: "",
    type: "track",
    preview_url: null,
  },
  {
    position: "B1",
    title: "Amber Nocturne",
    duration: "4:15",
    type: "track",
    preview_url: "https://audio.example.test/b1.m4a",
  },
  {
    position: "B2",
    title: "Closing Groove",
    duration: "3:45",
    type: "track",
    preview_url: "https://audio.example.test/b2.m4a",
  },
];

function createReactivePreviewStub(
  initial: {
    playingKey: string | null;
    isPlaying: boolean;
    currentTime?: number;
    duration?: number;
  },
) {
  let snapshot: PreviewTimeSnapshot = {
    currentTime: initial.currentTime ?? 0,
    duration: initial.duration ?? 30,
    progress:
      (initial.duration ?? 30) > 0 ? (initial.currentTime ?? 0) / (initial.duration ?? 30) : 0,
  };
  const listeners = new Set<() => void>();

  const preview: TrackPreviewState = {
    playingKey: initial.playingKey,
    playingTitle: initial.playingKey ? "Active Track" : null,
    isPlaying: initial.isPlaying,
    isLoading: false,
    progress: snapshot.progress,
    currentTime: snapshot.currentTime,
    duration: snapshot.duration,
    errorKey: null,
    toggleTrack: vi.fn(),
    toggleCurrent: vi.fn(),
    stop: vi.fn(),
    subscribeTime: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getTimeSnapshot: () => snapshot,
  };

  const setTime = (currentTime: number, duration = snapshot.duration) => {
    snapshot = {
      currentTime,
      duration,
      progress: duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0,
    };
    listeners.forEach((listener) => listener());
  };

  return { preview, setTime, getListenerCount: () => listeners.size };
}

function stubReducedMotion(reduced: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query === "(prefers-reduced-motion: reduce)",
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

describe("grooveBands", () => {
  it("partitions side tracks across [0.955, 0.435] weighted by duration with exact preview keys", () => {
    const discSides = partitionTracksByDisc(SAMPLE_TRACKLIST, 1);
    const bands = buildGrooveBands({
      tracklist: SAMPLE_TRACKLIST,
      discSides,
      activeDiscIdx: 0,
      activeDiscFace: "front",
      releaseId: 1001,
      disc: SAMPLE_DISC_33,
    });

    expect(bands).toHaveLength(3);
    expect(bands[0].rOuter).toBeCloseTo(GROOVE_OUTER_R, 6);
    expect(bands[bands.length - 1].rInner).toBeCloseTo(GROOVE_INNER_R, 6);

    // Exact key parity with TracklistView
    expect(bands[0].previewKey).toBe(
      makeTrackPreviewKey("Side A", SAMPLE_TRACKLIST[0], 0, 1001),
    );
    expect(bands[1].previewKey).toBe(
      makeTrackPreviewKey("Side A", SAMPLE_TRACKLIST[1], 1, 1001),
    );
    expect(bands[2].previewKey).toBe(
      makeTrackPreviewKey("Side A", SAMPLE_TRACKLIST[2], 2, 1001),
    );

    // Playable status and fallback duration (210s)
    expect(bands[0].playable).toBe(true);
    expect(bands[2].playable).toBe(false);
    expect(bands[2].durationSec).toBe(DEFAULT_TRACK_DURATION_SEC);

    // Track A2 (6:00) gets wider radial span than Track A1 (2:00)
    const widthA1 = bands[0].rOuter - bands[0].rInner;
    const widthA2 = bands[1].rOuter - bands[1].rInner;
    expect(widthA2).toBeGreaterThan(widthA1 * 2);

    // Glossy 0.008 divider gaps between adjacent tracks
    expect(bands[0].rInner - bands[1].rOuter).toBeCloseTo(BAND_DIVIDER_WIDTH, 6);
    expect(bands[1].rInner - bands[2].rOuter).toBeCloseTo(BAND_DIVIDER_WIDTH, 6);

    // Back face resolves Side B
    const backBands = buildGrooveBands({
      tracklist: SAMPLE_TRACKLIST,
      discSides,
      activeDiscIdx: 0,
      activeDiscFace: "back",
      releaseId: 1001,
      disc: SAMPLE_DISC_33,
    });
    expect(backBands).toHaveLength(2);
    expect(backBands[0].sideLabel).toBe("Side B");
    expect(backBands[0].previewKey).toBe(
      makeTrackPreviewKey("Side B", SAMPLE_TRACKLIST[3], 0, 1001),
    );
  });

  it("enforces minimum band radial width (0.04) for short interludes and handles dense sides", () => {
    const skewedTracks: TrackItem[] = [
      { position: "A1", title: "Tiny Intro", duration: "0:12", type: "track" },
      { position: "A2", title: "Epic Suite", duration: "18:00", type: "track" },
      { position: "A3", title: "Outro Tag", duration: "0:15", type: "track" },
    ];
    const bands = buildGrooveBands({
      tracklist: skewedTracks,
      discSides: partitionTracksByDisc(skewedTracks, 1),
      activeDiscIdx: 0,
      activeDiscFace: "front",
      releaseId: 1002,
    });

    for (const band of bands) {
      expect(band.rOuter - band.rInner).toBeGreaterThanOrEqual(MIN_BAND_RADIAL_WIDTH - 1e-6);
    }

    // Dense 14-track side scales down safely without inverting or escaping [0.435, 0.955]
    const denseTracks: TrackItem[] = Array.from({ length: 14 }, (_, idx) => ({
      position: `A${idx + 1}`,
      title: `Short Cut ${idx + 1}`,
      duration: "1:30",
      type: "track",
    }));
    const denseBands = buildGrooveBands({
      tracklist: denseTracks,
      discSides: partitionTracksByDisc(denseTracks, 1),
      activeDiscIdx: 0,
      activeDiscFace: "front",
      releaseId: 1003,
    });
    expect(denseBands).toHaveLength(14);
    expect(denseBands[0].rOuter).toBeCloseTo(GROOVE_OUTER_R, 6);
    expect(denseBands[13].rInner).toBeCloseTo(GROOVE_INNER_R, 6);
    for (let i = 0; i < denseBands.length; i++) {
      expect(denseBands[i].rOuter).toBeGreaterThan(denseBands[i].rInner);
      if (i > 0) {
        expect(denseBands[i - 1].rInner).toBeGreaterThan(denseBands[i].rOuter);
      }
    }
  });

  it("supports 1LP flat-tracklist fallback and excludes single-sided backs & optical discs", () => {
    const flatTracklist: TrackItem[] = [
      { position: "", title: "Act One", duration: "", type: "heading" },
      {
        position: "1",
        title: "Flat Track One",
        duration: "3:20",
        type: "track",
        preview_url: "https://audio.example.test/flat1.m4a",
      },
      {
        position: "2",
        title: "Flat Track Two",
        duration: "4:10",
        type: "track",
        preview_url: "https://audio.example.test/flat2.m4a",
      },
    ];

    const frontFlat = buildGrooveBands({
      tracklist: flatTracklist,
      discSides: [],
      activeDiscIdx: 0,
      activeDiscFace: "front",
      releaseId: 1004,
      disc: SAMPLE_DISC_33,
      discCount: 1,
    });
    expect(frontFlat).toHaveLength(2);
    // Preserves original tracklist index (heading at index 0 -> tracks at indices 1 & 2)
    expect(frontFlat[0].previewKey).toBe(
      makeTrackPreviewKey("flat", flatTracklist[1], 1, 1004),
    );
    expect(frontFlat[1].previewKey).toBe(
      makeTrackPreviewKey("flat", flatTracklist[2], 2, 1004),
    );

    // Back face of flat 1LP stays empty
    expect(
      buildGrooveBands({
        tracklist: flatTracklist,
        discSides: [],
        activeDiscIdx: 0,
        activeDiscFace: "back",
        releaseId: 1004,
        disc: SAMPLE_DISC_33,
        discCount: 1,
      }),
    ).toEqual([]);

    // Single-sided blank back stays empty even if discSides has tracks
    const discSides = partitionTracksByDisc(SAMPLE_TRACKLIST, 1);
    expect(
      buildGrooveBands({
        tracklist: SAMPLE_TRACKLIST,
        discSides,
        activeDiscIdx: 0,
        activeDiscFace: "back",
        releaseId: 1001,
        disc: { ...SAMPLE_DISC_33, singleSided: true },
      }),
    ).toEqual([]);

    // Optical discs produce no groove bands
    expect(
      buildGrooveBands({
        tracklist: SAMPLE_TRACKLIST,
        discSides,
        activeDiscIdx: 0,
        activeDiscFace: "front",
        releaseId: 1001,
        disc: { ...SAMPLE_DISC_33, optical: true },
      }),
    ).toEqual([]);
  });

  it("hit-tests outer, middle, inner, divider, and label/rim radii accurately", () => {
    const discSides = partitionTracksByDisc(SAMPLE_TRACKLIST, 1);
    const bands = buildGrooveBands({
      tracklist: SAMPLE_TRACKLIST,
      discSides,
      activeDiscIdx: 0,
      activeDiscFace: "front",
      releaseId: 1001,
    });

    expect(findGrooveBandAtRadius(bands, bands[0].rMid)?.track.position).toBe("A1");
    expect(findGrooveBandAtRadius(bands, bands[1].rMid)?.track.position).toBe("A2");
    expect(findGrooveBandAtRadius(bands, bands[2].rMid)?.track.position).toBe("A3");

    // Center label and outer rim return null
    expect(findGrooveBandAtRadius(bands, 0.25)).toBeNull();
    expect(findGrooveBandAtRadius(bands, GROOVE_INNER_R - 0.005)).toBeNull();
    expect(findGrooveBandAtRadius(bands, GROOVE_OUTER_R + 0.01)).toBeNull();
    expect(findGrooveBandAtRadius(bands, Number.NaN)).toBeNull();

    // Thin divider snaps smoothly to nearest adjacent track
    const dividerMid = (bands[0].rInner + bands[1].rOuter) / 2;
    expect(findGrooveBandAtRadius(bands, dividerMid)).not.toBeNull();

    // Normalized radius helper guards zero-sized rects (jsdom synthetic click safety)
    expect(
      computeNormalizedDiscRadius(100, 100, { left: 0, top: 0, width: 0, height: 0 }),
    ).toBeNull();
    expect(
      computeNormalizedDiscRadius(200, 100, { left: 0, top: 0, width: 200, height: 200 }),
    ).toBeCloseTo(1, 5);
    expect(
      computeNormalizedDiscRadius(100, 100, { left: 0, top: 0, width: 200, height: 200 }),
    ).toBeCloseTo(0, 5);

    expect(formatGrooveTooltip(bands[1])).toBe("A2 · Midnight Waltz · 6:00");
  });

  it("computes true RPM playback rates for 33⅓, 45, 78 RPM and idle", () => {
    expect(getDiscPlayingPlaybackRate(SAMPLE_DISC_33)).toBeCloseTo(38 / 1.8, 4);
    expect(getDiscPlayingPlaybackRate(SAMPLE_DISC_45)).toBeCloseTo(28.5, 4);
    expect(getDiscPlayingPlaybackRate(SAMPLE_DISC_78)).toBeCloseTo(49.4, 4);
    expect(getDiscPlayingPlaybackRate({ ...SAMPLE_DISC_33, rpm: undefined, size: "7in" })).toBeCloseTo(
      28.5,
      4,
    );
    expect(getDiscPlayingPlaybackRate(SAMPLE_DISC_33, false)).toBe(1);
    expect(getDiscPlayingPlaybackRate(SAMPLE_DISC_45, false)).toBe(1);
    expect(getDiscPlayingPlaybackRate(SAMPLE_DISC_78, false)).toBe(1);
  });
});

describe("tonearmGeometry", () => {
  const packagings: VinylPackaging[] = ["1lp", "2lp", "3lp", "boxset"];

  it.each(packagings)(
    "computes exact finite circle-circle intersection angles and monotonic sweep for %s",
    (packaging) => {
      const geom = computeTonearmGeometry(packaging);

      // Pivot sits inside `.sleeve-stage` bounds
      expect(geom.px).toBeGreaterThan(0);
      expect(geom.px).toBeLessThan(geom.stageW);
      expect(geom.py).toBeGreaterThan(0);
      expect(geom.py).toBeLessThan(geom.stageH);

      const parked = computeTonearmAngleDeg(geom, PARKED_R_NORM);
      const outer = computeTonearmAngleDeg(geom, GROOVE_OUTER_R);
      const mid = computeTonearmAngleDeg(geom, (GROOVE_OUTER_R + GROOVE_INNER_R) / 2);
      const inner = computeTonearmAngleDeg(geom, GROOVE_INNER_R);

      expect(Number.isFinite(parked)).toBe(true);
      expect(Number.isFinite(outer)).toBe(true);
      expect(Number.isFinite(mid)).toBe(true);
      expect(Number.isFinite(inner)).toBe(true);

      // Strict monotonicity: parked < outer < middle < inner
      expect(parked).toBeLessThan(outer);
      expect(outer).toBeLessThan(mid);
      expect(mid).toBeLessThan(inner);

      // Exact geometric verification: stylus lands on the target groove radius within 0.01px
      for (const rNorm of [GROOVE_OUTER_R, 0.72, GROOVE_INNER_R]) {
        const angle = computeTonearmAngleDeg(geom, rNorm);
        const pt = computeStylusPoint(geom, angle);
        const distFromCenter = Math.hypot(pt.x - geom.cx, pt.y - geom.cy);
        expect(distFromCenter).toBeCloseTo(rNorm * geom.discRadius, 3);
      }

      // Out-of-range / NaN inputs never yield NaN
      expect(Number.isFinite(computeTonearmAngleDeg(geom, Number.NaN))).toBe(true);
      expect(Number.isFinite(computeTonearmAngleDeg(geom, 0.01))).toBe(true);
      expect(Number.isFinite(computeTonearmAngleDeg(geom, 5))).toBe(true);
    },
  );

  it("linearly interpolates groove radius across track duration with safe clamping", () => {
    const band = { rOuter: 0.9, rInner: 0.7 };
    expect(interpolateBandRadius(band, 0, 30)).toBeCloseTo(0.9, 6);
    expect(interpolateBandRadius(band, 15, 30)).toBeCloseTo(0.8, 6);
    expect(interpolateBandRadius(band, 30, 30)).toBeCloseTo(0.7, 6);
    expect(interpolateBandRadius(band, 45, 30)).toBeCloseTo(0.7, 6);
    expect(interpolateBandRadius(band, -5, 30)).toBeCloseTo(0.9, 6);
    expect(interpolateBandRadius(band, 10, 0)).toBeCloseTo(0.9, 6);
  });
});

describe("needleDropAudio", () => {
  const originalAudioContext = window.AudioContext;

  beforeEach(() => {
    window.localStorage.clear();
    resetNeedleDropAudioForTest();
  });

  afterEach(() => {
    window.localStorage.clear();
    resetNeedleDropAudioForTest();
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      writable: true,
      value: originalAudioContext,
    });
    vi.restoreAllMocks();
  });

  it("is muted by default and persists enabled preference in localStorage", () => {
    expect(isNeedleDropSfxEnabled()).toBe(false);
    expect(playNeedleDropSfx()).toBe(false);

    setNeedleDropSfxEnabled(true);
    expect(window.localStorage.getItem(NEEDLE_DROP_SFX_STORAGE_KEY)).toBe("1");
    expect(isNeedleDropSfxEnabled()).toBe(true);

    setNeedleDropSfxEnabled(false);
    expect(window.localStorage.getItem(NEEDLE_DROP_SFX_STORAGE_KEY)).toBe("0");
    expect(isNeedleDropSfxEnabled()).toBe(false);
  });

  it("falls back gracefully without throwing when AudioContext is unavailable", () => {
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    setNeedleDropSfxEnabled(true);
    expect(() => playNeedleDropSfx()).not.toThrow();
    expect(playNeedleDropSfx()).toBe(false);
  });

  it("synthesizes a 150ms damped thump and band-passed micro-crackle when enabled", () => {
    const oscStart = vi.fn();
    const oscStop = vi.fn();
    const freqSet = vi.fn();
    const freqRamp = vi.fn();
    const bufferStart = vi.fn();
    const bufferStop = vi.fn();

    class FakeAudioContext {
      state: AudioContextState = "running";
      currentTime = 1.0;
      sampleRate = 44100;
      destination = {} as AudioDestinationNode;

      createOscillator() {
        return {
          type: "sine",
          frequency: {
            setValueAtTime: freqSet,
            exponentialRampToValueAtTime: freqRamp,
          },
          connect: vi.fn(),
          start: oscStart,
          stop: oscStop,
        };
      }

      createGain() {
        return {
          gain: {
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
        };
      }

      createBuffer(_channels: number, length: number) {
        const data = new Float32Array(length);
        return { getChannelData: () => data };
      }

      createBufferSource() {
        return {
          buffer: null,
          connect: vi.fn(),
          start: bufferStart,
          stop: bufferStop,
        };
      }

      createBiquadFilter() {
        return {
          type: "lowpass",
          frequency: { setValueAtTime: vi.fn() },
          Q: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
        };
      }
    }

    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      writable: true,
      value: FakeAudioContext,
    });

    setNeedleDropSfxEnabled(true);
    expect(playNeedleDropSfx()).toBe(true);
    expect(freqSet).toHaveBeenCalledWith(75, 1.0);
    expect(freqRamp).toHaveBeenCalledWith(38, expect.closeTo(1.095, 3));
    expect(oscStart).toHaveBeenCalledWith(1.0);
    expect(oscStop).toHaveBeenCalledWith(expect.closeTo(1.16, 3));
    expect(bufferStart).toHaveBeenCalledWith(1.0);
    expect(bufferStop).toHaveBeenCalledWith(expect.closeTo(1.16, 3));
  });
});

describe("PlatterTonearm & GrooveBandOverlay components", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("renders parked, drops onto active band, sweeps via time store without parent rerender, and lifts on pause", () => {
    stubReducedMotion(false);
    const discSides = partitionTracksByDisc(SAMPLE_TRACKLIST, 1);
    const bands = buildGrooveBands({
      tracklist: SAMPLE_TRACKLIST,
      discSides,
      activeDiscIdx: 0,
      activeDiscFace: "front",
      releaseId: 1001,
      disc: SAMPLE_DISC_33,
    });
    const geom = computeTonearmGeometry("1lp");
    const { preview, setTime, getListenerCount } = createReactivePreviewStub({
      playingKey: bands[0].previewKey,
      isPlaying: false,
      currentTime: 0,
      duration: 30,
    });

    const { rerender, container } = render(
      <PlatterTonearm
        packaging="1lp"
        bands={bands}
        preview={preview}
        isActiveDiscPlaying={false}
      />,
    );

    const root = screen.getByTestId("platter-tonearm");
    const arm = screen.getByTestId("platter-tonearm-arm");
    expect(root.style.zIndex).toBe("31");
    expect(root).toHaveAttribute("data-tonearm-state", "parked");
    expect(Number(root.getAttribute("data-tonearm-angle"))).toBeCloseTo(geom.parkedAngleDeg, 1);
    expect(arm.style.transition).toContain("360ms cubic-bezier(0.22, 1, 0.36, 1)");
    // Does not subscribe to timeupdate while parked
    expect(getListenerCount()).toBe(0);

    // Zero SVG blur filters in DOM
    expect(container.querySelector("feGaussianBlur")).toBeNull();

    // Start playback on Track A1 -> arm drops onto outer groove & subscribes to time store
    rerender(
      <PlatterTonearm
        packaging="1lp"
        bands={bands}
        preview={{ ...preview, isPlaying: true }}
        isActiveDiscPlaying
      />,
    );

    expect(root).toHaveAttribute("data-tonearm-state", "playing");
    expect(root).toHaveAttribute("data-tonearm-track", bands[0].previewKey);
    expect(getListenerCount()).toBe(1);
    const startAngle = Number(root.getAttribute("data-tonearm-angle"));
    expect(startAngle).toBeGreaterThan(geom.parkedAngleDeg);

    // Advance playback time directly through external store (no parent rerender!)
    act(() => {
      setTime(15, 30);
    });
    const midAngle = Number(root.getAttribute("data-tonearm-angle"));
    expect(midAngle).toBeGreaterThan(startAngle);

    act(() => {
      setTime(30, 30);
    });
    const endAngle = Number(root.getAttribute("data-tonearm-angle"));
    expect(endAngle).toBeGreaterThan(midAngle);

    // Pause / switch to another face -> arm lifts back to rest clip and unsubscribes
    rerender(
      <PlatterTonearm
        packaging="1lp"
        bands={bands}
        preview={{ ...preview, isPlaying: false }}
        isActiveDiscPlaying={false}
      />,
    );
    expect(root).toHaveAttribute("data-tonearm-state", "parked");
    expect(Number(root.getAttribute("data-tonearm-angle"))).toBeCloseTo(geom.parkedAngleDeg, 1);
    expect(getListenerCount()).toBe(0);
  });

  it("disables CSS arm transitions under prefers-reduced-motion", () => {
    stubReducedMotion(true);
    const discSides = partitionTracksByDisc(SAMPLE_TRACKLIST, 1);
    const bands = buildGrooveBands({
      tracklist: SAMPLE_TRACKLIST,
      discSides,
      activeDiscIdx: 0,
      activeDiscFace: "front",
      releaseId: 1001,
    });
    const { preview } = createReactivePreviewStub({
      playingKey: bands[1].previewKey,
      isPlaying: true,
      currentTime: 5,
      duration: 30,
    });

    render(
      <PlatterTonearm
        packaging="2lp"
        bands={bands}
        preview={preview}
        isActiveDiscPlaying
      />,
    );

    const root = screen.getByTestId("platter-tonearm");
    const arm = screen.getByTestId("platter-tonearm-arm");
    expect(root).toHaveAttribute("data-reduced-motion", "true");
    expect(root).toHaveAttribute("data-tonearm-state", "playing");
    expect(arm.style.transition).toBe("none");
  });

  it("GrooveBandOverlay renders divider rings, active/hovered highlights, and mono tooltip", () => {
    const discSides = partitionTracksByDisc(SAMPLE_TRACKLIST, 1);
    const bands = buildGrooveBands({
      tracklist: SAMPLE_TRACKLIST,
      discSides,
      activeDiscIdx: 0,
      activeDiscFace: "front",
      releaseId: 1001,
    });

    const { container } = render(
      <GrooveBandOverlay
        bands={bands}
        activeBandKey={bands[0].previewKey}
        hoveredBandKey={bands[1].previewKey}
      />,
    );

    expect(container.querySelectorAll("[data-groove-divider]")).toHaveLength(2);
    expect(container.querySelector(`[data-groove-band="${bands[0].previewKey}"][data-groove-active="true"]`)).not.toBeNull();
    expect(container.querySelector(`[data-groove-band="${bands[1].previewKey}"][data-groove-hovered="true"]`)).not.toBeNull();
    expect(screen.getByTestId("groove-band-tooltip")).toHaveTextContent(
      "A2 · Midnight Waltz · 6:00",
    );
  });

  it("terminates the S-curve arm tube cleanly inside the rotated headshell collar and passes through the rest clip", () => {
    const geom = computeTonearmGeometry("2lp");
    const L = geom.armLength;
    const collarTopDist = L - L * 0.84 + 5.5;
    const rad = (23 * Math.PI) / 180;
    const expectedX = collarTopDist * Math.sin(rad);
    const expectedY = L - collarTopDist * Math.cos(rad);

    const { container } = render(
      <PlatterTonearm packaging="2lp" bands={[]} isActiveDiscPlaying={false} />,
    );
    const arm = container.querySelector('[data-testid="platter-tonearm-arm"]')!;
    const tubePaths = Array.from(arm.querySelectorAll("path")).filter((p) =>
      p.getAttribute("d")?.startsWith("M 0 8 "),
    );
    expect(tubePaths.length).toBe(3); // shadow, main brass tube, specular highlight
    const d = tubePaths[1].getAttribute("d")!;
    expect(d).toContain(` 0 ${(L * 0.52).toFixed(1)} `);
    expect(d.endsWith(`${expectedX.toFixed(1)} ${expectedY.toFixed(1)}`)).toBe(true);
    // Specular highlight reuses the exact tube path via translate
    expect(tubePaths[2].getAttribute("d")).toBe(d);
    expect(tubePaths[2].getAttribute("transform")).toBe("translate(-0.75 0)");
  });
});
