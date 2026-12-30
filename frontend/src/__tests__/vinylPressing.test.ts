import { fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { PressingOverrideEditor } from "../components/PressingOverrideEditor";
import { ReleaseCard } from "../components/ReleaseCard";
import { VinylDiscSvg } from "../components/VinylDiscSvg";
import { WalnutShelfGrid, type WalnutShelfItem } from "../components/WalnutShelfGrid";
import { extractMediaTypes } from "../lib/format";
import { buildPackagingThemeVars } from "../lib/releaseGradient";
import {
  allDiscsLabel,
  computeDiscLayout,
  discName,
  discOfTotal,
  formatDiscCount,
  getDiscSideLabels,
  hasMixedVinylSizes,
  inferFormatEntryRpm,
  inferFormatEntryVinylSize,
  inferShelfSize,
  inferVinylSize,
  MAX_PRESSING_DISCS,
  MAX_STAGE_DISCS,
  parseVinylPressing,
  partitionOtherMediaTracks,
  partitionTracksByDisc,
  PKG_PHYSICS,
  PRESSING_COLOR_PRESETS,
  PRESSING_FINISH_OPTIONS,
  relativeDiscSize,
  resolveTrackDiscAndSide,
  resolveVinylPressing,
  sideIndexToLabel,
  sideLettersToIndex,
  type VinylDiscSpec,
} from "../lib/vinylPressing";
import type { FormatInfo } from "../types";

function normalizeIds(html: string): string {
  return html.replace(/vd-[a-zA-Z0-9]+-[mf]/g, "vd-NORM");
}

describe("vinylPressing", () => {
  it("parses default 1LP classic black vinyl", () => {
    const res = parseVinylPressing([{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }]);
    expect(res.packaging).toBe("1lp");
    expect(res.shortPkg).toBe("1LP");
    expect(res.discCount).toBe(1);
    expect(res.discs[0].finish).toBe("black");
    expect(res.discs[0].label).toBe("Classic Black");
  });

  it("labels CD, cassette and other non-vinyl releases by their own medium", () => {
    const cd = parseVinylPressing([
      { name: "CD", qty: "1", text: "", descriptions: ["Album", "Deluxe Edition"] },
    ]);
    expect(cd).toMatchObject({
      isVinyl: false,
      hasDisc: true,
      unit: "CD",
      shortPkg: "CD",
      label: "Compact Disc",
      discCount: 1,
    });
    expect(cd.discs[0]).toMatchObject({ finish: "metallic", label: "Compact Disc", optical: true });
    expect(formatDiscCount(cd)).toBe("1 CD");

    const doubleCd = parseVinylPressing([{ name: "CD", qty: "2", text: "", descriptions: [] }]);
    expect(doubleCd).toMatchObject({ shortPkg: "2×CD", label: "2×CD Set", discCount: 2 });
    expect(formatDiscCount(doubleCd)).toBe("2 CDs");

    const cdBox = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "CD", qty: "5", text: "", descriptions: [] },
    ]);
    expect(cdBox).toMatchObject({ shortPkg: "5×CD BOX", label: "5×CD Box Set", isBoxSet: true });

    const tape = parseVinylPressing([{ name: "Cassette", qty: "1", text: "", descriptions: [] }]);
    expect(tape).toMatchObject({
      unit: "Cassette",
      shortPkg: "Cassette",
      isVinyl: false,
      hasDisc: false,
    });
    expect(tape.discs[0].finish).toBe("black");
    expect(tape.discs[0].optical).toBeUndefined();

    const mixed = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "CD", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "1", text: "White", descriptions: ["LP"] },
    ]);
    expect(mixed).toMatchObject({ isVinyl: true, hasDisc: true, unit: "LP", discCount: 1, shortPkg: "1LP + CD BOX" });
    expect(mixed.discs[0].optical).toBeUndefined();
    expect(mixed.discs[1]).toMatchObject({ optical: true, medium: "CD", label: "Compact Disc" });
    expect(formatDiscCount(mixed)).toBe("1 Vinyl + 1 CD");

    const overridden = resolveVinylPressing([{ name: "CD", qty: "1", text: "", descriptions: [] }], {
      release_id: 1,
      packaging: null,
      discs: [{ label: "Silver", finish: "metallic", base: "#cccccc", secondary: "#eeeeee" }],
      updated_at: "",
    });
    expect(overridden).toMatchObject({ isVinyl: false, unit: "CD", label: "Compact Disc" });
    expect(overridden.discs[0].optical).toBe(true);
  });

  it("agrees with the Media filter on lathe cuts, flexi-discs and digital files", () => {
    const lathe: FormatInfo[] = [{ name: "Lathe Cut", qty: "2", text: "", descriptions: ['7"'] }];
    expect(extractMediaTypes(lathe)).toEqual(["Vinyl"]);
    expect(parseVinylPressing(lathe)).toMatchObject({ isVinyl: true, size: "7in", discCount: 2 });

    const flexi: FormatInfo[] = [{ name: "Flexi-disc", qty: "1", text: "", descriptions: [] }];
    expect(extractMediaTypes(flexi)).toEqual(["Vinyl"]);
    expect(parseVinylPressing(flexi).isVinyl).toBe(true);

    const download: FormatInfo[] = [{ name: "File", qty: "1", text: "", descriptions: ["FLAC"] }];
    expect(extractMediaTypes(download)).toEqual(["Digital"]);
    const digital = parseVinylPressing(download);
    expect(digital).toMatchObject({
      isVinyl: false,
      hasDisc: false,
      shortPkg: "Digital",
      label: "Digital",
    });
    expect(formatDiscCount(digital)).toBe("1 File");
  });

  it("renders a luminous SVG fallback for a glow-in-the-dark pressing without an explicit tint", () => {
    const [disc] = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Glow In The Dark", descriptions: ["LP", "Album"] },
    ]).discs;
    expect(disc).toMatchObject({ finish: "glow", label: "Glow In The Dark" });

    const { container } = render(
      createElement(VinylDiscSvg, { disc, uid: "900005-0", sideLabel: "Side A" }),
    );
    expect(container.querySelector('circle[fill$="-halo)"]')).toHaveAttribute("pointer-events", "none");
    expect(container.querySelector('circle[fill$="-b)"]')).not.toBeNull();
    expect(container.textContent).toContain("SIDE A");
    expect(container.innerHTML).not.toMatch(/feGaussianBlur|backdrop-filter|blur\(/i);
  });

  it("recognizes tinted glow variants per disc without matching ordinary colors or replacing artwork", () => {
    const { discs } = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: "(giTd) / Black", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Clear Blue Glow-in-the-Dark", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Pink", descriptions: ["LP", "GITD"] },
      { name: "Vinyl", qty: "1", text: "Dark Green", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Day Glow Orange", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "GITD", descriptions: ["Picture Disc"] },
      { name: "Vinyl", qty: "1", text: "Blue GITD Liquid Filled", descriptions: ["LP"] },
    ]);
    expect(discs.map((d) => d.finish)).toEqual([
      "glow", "black", "glow", "glow", "solid", "solid", "picture", "liquid",
    ]);
    expect(discs[2].base).toBe("#2d5f94");
    expect(discs[3].base).toBe("#c96288");
  });

  it("previews a glow override on a black LP without retaining the black tint or label", () => {
    const formats = [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }];
    const editor = render(
      createElement(PressingOverrideEditor, {
        releaseId: 42,
        formats,
        draftOverride: null,
        savedOverride: null,
        onDraftChange: vi.fn(),
        onSaved: vi.fn(),
        onReset: vi.fn(),
        onError: vi.fn(),
      }),
    );
    fireEvent.change(editor.getByLabelText("LP 1 finish"), { target: { value: "glow" } });
    const [automatic] = parseVinylPressing([{ ...formats[0], text: "Glow In The Dark" }]).discs;
    expect(editor.getByLabelText("LP 1 primary color")).toHaveValue(automatic.base);
    expect(editor.getByLabelText("LP 1 secondary color")).toHaveValue(automatic.secondary);
    expect(editor.getByLabelText("LP 1 variant label")).not.toHaveValue("Classic Black");
    expect(editor.container.querySelector('svg[data-finish="glow"]')).not.toBeNull();
  });

  it("parses multi-entry per-disc colors for 2LP releases", () => {
    const mv = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "White", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Blue Opaque", descriptions: ["LP"] },
      { name: "All Media", qty: "1", text: null, descriptions: ["Misprint"] },
    ]);
    expect(mv.packaging).toBe("2lp");
    expect(mv.discCount).toBe(2);
    expect(mv.discs[0].label).toBe("White");
    expect(mv.discs[1].label).toBe("Blue Opaque");

    const celeste = parseVinylPressing([
      {
        name: "Vinyl",
        qty: "1",
        text: "Purple In Translucent Blue w/ White Splatter [Aurora]",
        descriptions: ["LP"],
      },
      {
        name: "Vinyl",
        qty: "1",
        text: "Translucent Red w/ White Splatter [Strawberry]",
        descriptions: ["LP"],
      },
    ]);
    expect(celeste.discs[0].finish).toBe("splatter");
    expect(celeste.discs[1].finish).toBe("splatter");
  });

  it("parses 3LP multi-entry split and striped editions", () => {
    const ds2 = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Red", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Red/White Split", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "White", descriptions: ["LP"] },
    ]);
    expect(ds2.packaging).toBe("3lp");
    expect(ds2.discCount).toBe(3);
    expect(ds2.discs[0].finish).toBe("solid");
    expect(ds2.discs[1].finish).toBe("split");
    expect(ds2.discs[2].finish).toBe("solid");

    const gg = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Red Translucent/Black/White Striped", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Orange Translucent/Black/Yellow Striped", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Marine Translucent/White/Yellow Striped", descriptions: ["LP"] },
      { name: "Box Set", qty: "1", text: null, descriptions: ["Stereo"] },
    ]);
    expect(gg.packaging).toBe("boxset");
    expect(gg.shortPkg).toBe("3LP BOX");
    expect(gg.discs.every((d) => d.finish === "striped")).toBe(true);
    expect(gg.discs[0].base).toBe("#a82d31");
    expect(gg.discs[0].secondary).toBe("#17181c");
    expect(gg.discs[0].tertiary).toBe("#e0dbd0");
  });

  it("parses marbled pressings as swirl without splitting on slashes", () => {
    const elden = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: "Grey Marbled", descriptions: ["LP"] },
    ]);
    expect(elden.discCount).toBe(2);
    expect(elden.discs.every((d) => d.finish === "swirl")).toBe(true);

    const stripedMulti = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: "Red/Black/White Striped", descriptions: ["LP"] },
    ]);
    expect(stripedMulti.discCount).toBe(2);
    expect(stripedMulti.discs.every((d) => d.finish === "striped")).toBe(true);

    // Per-disc repeated finish still splits cleanly (e.g. Black Myth: Wukong)
    const wukong = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: "Yellow Marble / Blue Marble", descriptions: ["LP"] },
    ]);
    expect(wukong.discCount).toBe(2);
    expect(wukong.discs.every((d) => d.finish === "swirl")).toBe(true);
    expect(wukong.discs[0].base).toBe("#c9a835");
    expect(wukong.discs[1].base).toBe("#2d5f94");
  });

  it("parses 6LP and 8LP Box Sets cleanly and caps at 8 discs", () => {
    const co = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Pink Galaxy", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Yellow Galaxy", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Blue Galaxy", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "White Galaxy", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Brown Galaxy", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Red Galaxy", descriptions: ["LP"] },
      { name: "Box Set", qty: "1", text: null, descriptions: ["Deluxe Edition"] },
    ]);
    expect(co.packaging).toBe("boxset");
    expect(co.discCount).toBe(6);
    expect(co.shortPkg).toBe("6LP BOX");
    expect(co.discs.every((d) => d.finish === "galaxy")).toBe(true);

    const botw = parseVinylPressing([
      { name: "Box Set", qty: "1", text: null, descriptions: ["Deluxe Edition"] },
      { name: "Vinyl", qty: "4", text: "Clear With Blue & White Splatter", descriptions: ["LP"] },
      { name: "Vinyl", qty: "4", text: "Clear With Gold & White Splatter", descriptions: ["LP"] },
    ]);
    expect(botw.packaging).toBe("boxset");
    expect(botw.discCount).toBe(8);
    expect(botw.discs[0].finish).toBe("splatter");
    expect(botw.discs[4].finish).toBe("splatter");
  });

  it("splits single-entry dual colors for 2LP+ while keeping single-disc splatter intact", () => {
    const frieren = parseVinylPressing([
      {
        name: "Vinyl",
        qty: "2",
        text: "Translucent Emerald Green & Cobalt Blue",
        descriptions: ["LP"],
      },
    ]);
    expect(frieren.discCount).toBe(2);
    expect(frieren.discs[0].finish).toBe("translucent");
    expect(frieren.discs[0].base).toBe("#246e4c");
    expect(frieren.discs[0].label).toContain("Emerald Green");
    expect(frieren.discs[1].finish).toBe("translucent");
    expect(frieren.discs[1].base).toBe("#244a8c");
    expect(frieren.discs[1].label).toContain("Cobalt Blue");

    const mc = parseVinylPressing([
      {
        name: "Vinyl",
        qty: "2",
        text: "Red w/ Yellow Splatter [Fire Splatter]",
        descriptions: ["LP"],
      },
    ]);
    expect(mc.discCount).toBe(2);
    expect(mc.discs[0].finish).toBe("splatter");
    expect(mc.discs[1].finish).toBe("splatter");
  });

  it("partitions lettered vinyl tracklists by disc and falls back for numeric positions", () => {
    const byDisc = partitionTracksByDisc(
      [
        { position: "A1", title: "One", duration: "3:00", type: "track" },
        { position: "B1", title: "Two", duration: "3:10", type: "track" },
        { position: "C1", title: "Three", duration: "3:20", type: "track" },
        { position: "D1", title: "Four", duration: "3:30", type: "track" },
      ],
      2,
    );
    expect(byDisc).toHaveLength(2);
    expect(byDisc[0].map((s) => s.side)).toEqual(["Side A", "Side B"]);
    expect(byDisc[1].map((s) => s.side)).toEqual(["Side C", "Side D"]);

    const numeric = partitionTracksByDisc(
      [
        { position: "1", title: "Track 1", duration: "2:00", type: "track" },
        { position: "2", title: "Track 2", duration: "2:30", type: "track" },
      ],
      1,
    );
    expect(numeric).toEqual([]);
  });

  it("groups medium-prefixed box set positions by medium instead of misreading them as sides", () => {
    const mk = (position: string) => ({
      position,
      title: `Track ${position}`,
      duration: "3:00",
      type: "track",
    });
    const tracklist = [
      mk("CD-1"),
      mk("CD-2"),
      mk("LP-A1"),
      mk("LP-B1"),
      mk("LP2-C1"),
      mk("DVD-1"),
      mk("CD2-1"),
      mk("Blu-ray-1"),
    ];

    const byDisc = partitionTracksByDisc(tracklist, 2);
    expect(byDisc.map((sides) => sides.map((s) => s.side))).toEqual([
      ["Side A", "Side B"],
      ["Side C"],
    ]);
    expect(byDisc[1][0].tracks.map((t) => t.position)).toEqual(["LP2-C1"]);

    expect(
      partitionOtherMediaTracks(tracklist).map((g) => [g.side, g.tracks.map((t) => t.position)]),
    ).toEqual([
      ["CD", ["CD-1", "CD-2"]],
      ["DVD", ["DVD-1"]],
      ["CD 2", ["CD2-1"]],
      ["Blu-ray", ["Blu-ray-1"]],
    ]);
    expect(partitionOtherMediaTracks([mk("A1"), mk("1")])).toEqual([]);

    expect(resolveTrackDiscAndSide(mk("CD-3"), 2)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "CD",
    });
    expect(resolveTrackDiscAndSide(mk("LP-B2"), 2)).toEqual({
      discIdx: 0,
      face: "back",
      sideLabel: "Side B",
    });
    expect(resolveTrackDiscAndSide(mk("A-2"), 2)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "Side A",
    });
  });

  it("provides weight-ordered timings and layouts for 1..8 discs", () => {
    expect(PKG_PHYSICS["1lp"].openMs).toBeLessThan(PKG_PHYSICS["2lp"].openMs);
    expect(PKG_PHYSICS["2lp"].openMs).toBeLessThan(PKG_PHYSICS["3lp"].openMs);
    expect(PKG_PHYSICS["3lp"].openMs).toBeLessThan(PKG_PHYSICS.boxset.openMs);

    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const pkg = n >= 4 ? "boxset" : n === 3 ? "3lp" : n === 2 ? "2lp" : "1lp";
      const layout = computeDiscLayout(pkg, n);
      expect(layout.offsets).toHaveLength(n);
      expect(layout.angles).toHaveLength(n);
      expect(layout.apex).toHaveLength(n);
    }
  });

  it("parses liquid-filled vinyl pressings including F1 oil effect, GTA VI 2LP, and single-color fills", () => {
    const f1 = parseVinylPressing([
      {
        name: "Vinyl",
        qty: "1",
        text: "Clear With Black Liquid Fill [Oil Effect]",
        descriptions: ["LP", "Album", "Limited Edition"],
      },
    ]);
    expect(f1.packaging).toBe("1lp");
    expect(f1.discs[0].finish).toBe("liquid");
    expect(f1.discs[0].base).toBe("#c4c9cf");
    expect(f1.discs[0].secondary).toBe("#121418");
    expect(f1.discs[0].tertiary).toBe("#3e4552");
    expect(f1.discs[0].label).toContain("Oil Effect");

    const gta = parseVinylPressing([
      {
        name: "Vinyl",
        qty: "2",
        text: "Magenta Transparent, Blue Liquid Filled",
        descriptions: ["LP", "Album", "Limited Edition"],
      },
    ]);
    expect(gta.packaging).toBe("2lp");
    expect(gta.discCount).toBe(2);
    expect(gta.discs.every((d) => d.finish === "liquid")).toBe(true);
    expect(gta.discs[0].base).toBe("#a83878");
    expect(gta.discs[0].secondary).toBe("#2d5f94");
    expect(gta.discs[1].base).toBe("#a83878");
    expect(gta.discs[1].secondary).toBe("#2d5f94");

    const single = parseVinylPressing([
      {
        name: "Vinyl",
        qty: "1",
        text: "Blue Liquid Filled",
        descriptions: ["LP"],
      },
    ]);
    expect(single.discs[0].finish).toBe("liquid");
    expect(single.discs[0].base).toBe("#c4c9cf");
    expect(single.discs[0].secondary).toBe("#2d5f94");
    expect(single.discs[0].tertiary).toBe("#72a8db");
  });

  it("derives contrast-safe packaging theme variables from cover palettes", () => {
    const fallback = buildPackagingThemeVars(null) as Record<string, string>;
    expect(fallback["--pkg-dark"]).toBe("#1b1612");
    expect(fallback["--pkg-lit"]).toBe("#6b5946");

    const teal = buildPackagingThemeVars({
      primary: "#0d2b38",
      secondary: "#07161e",
      accent: "#4cc3d9",
      is_monochrome: false,
    }) as Record<string, string>;
    expect(teal["--pkg-dark"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(teal["--pkg-mid"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(teal["--pkg-lit"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(teal["--pkg-rim"]).toMatch(/^rgba\(/);
    expect(teal["--pkg-lit"]).not.toBe(teal["--pkg-dark"]);

    const mono = buildPackagingThemeVars({
      primary: "#121212",
      secondary: "#050505",
      accent: "#d4d4d4",
      is_monochrome: true,
    }) as Record<string, string>;
    expect(mono["--pkg-mid"]).not.toBe("#121212");
    expect(mono["--pkg-lit"]).not.toBe(mono["--pkg-dark"]);
  });

  it("holds disc fan delays until after the sleeve FLIP lands", () => {
    for (const pkg of ["1lp", "2lp", "3lp", "boxset"] as const) {
      expect(PKG_PHYSICS[pkg].discDelay).toBeGreaterThanOrEqual(PKG_PHYSICS[pkg].openMs);
    }
  });

  it("separates smoke pressings from swirl pressings", () => {
    const aot = parseVinylPressing([
      {
        name: "Vinyl",
        qty: "3",
        text: "Green w/ heavy Black Smoke",
        descriptions: ["LP", "Album"],
      },
    ]);
    expect(aot.packaging).toBe("3lp");
    expect(aot.discCount).toBe(3);
    expect(aot.discs.every((d) => d.finish === "smoke")).toBe(true);
    expect(aot.discs[0].base).toBe("#2d6e45");
    expect(aot.discs[0].secondary).toBe("#0f1115");
    expect(aot.discs[0].tertiary).toBe("#2c313a");

    const clearSmoke = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Clear Smoke", descriptions: ["LP"] },
    ]);
    expect(clearSmoke.discs[0].finish).toBe("smoke");
    expect(clearSmoke.discs[0].base).toBe("#c4c9cf");
    expect(clearSmoke.discs[0].secondary).toBe("#2c313a");

    const celesteSwirl = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Blue/Pink Swirl", descriptions: ["LP"] },
    ]);
    expect(celesteSwirl.discs[0].finish).toBe("swirl");
  });

  it("renders smoke, striped, liquid, swirl, and splatter SVGs with zero blur and per-disc variation", () => {
    const samples: Record<string, VinylDiscSpec> = {
      striped: {
        label: "Red Translucent/Black/White Striped",
        finish: "striped",
        base: "#a82d31",
        secondary: "#17181c",
        tertiary: "#e0dbd0",
        labelColor: "#d4b47c",
      },
      splatter: {
        label: "Aurora",
        finish: "splatter",
        base: "#2d5f94",
        secondary: "#5c3480",
        tertiary: "#e0dbd0",
        labelColor: "#c98e7c",
      },
      smoke: {
        label: "Green w/ heavy Black Smoke",
        finish: "smoke",
        base: "#2d6e45",
        secondary: "#0f1115",
        tertiary: "#2c313a",
        labelColor: "#d4b47c",
      },
      swirl: {
        label: "Blue/Pink Swirl",
        finish: "swirl",
        base: "#2d5f94",
        secondary: "#c96288",
        tertiary: "#f0aac2",
        labelColor: "#8eaec9",
      },
      liquid: {
        label: "Magenta Transparent, Blue Liquid Filled",
        finish: "liquid",
        base: "#a83878",
        secondary: "#2d5f94",
        tertiary: "#72a8db",
        labelColor: "#9cb89c",
      },
    };

    for (const [name, spec] of Object.entries(samples)) {
      const a1 = render(createElement(VinylDiscSvg, { disc: spec, uid: `31049534-0-${name}`, discIdx: 0 }));
      const a2 = render(createElement(VinylDiscSvg, { disc: spec, uid: `31049534-0-${name}`, discIdx: 0 }));
      const b = render(createElement(VinylDiscSvg, { disc: spec, uid: `31049534-1-${name}`, discIdx: 1 }));
      const c = render(createElement(VinylDiscSvg, { disc: spec, uid: `99887766-0-${name}`, discIdx: 0 }));
      const m = render(createElement(VinylDiscSvg, { disc: spec, uid: `31049534-0-${name}`, mini: true }));

      const htmlA1 = a1.container.innerHTML;
      const htmlA2 = a2.container.innerHTML;
      const htmlB = b.container.innerHTML;
      const htmlC = c.container.innerHTML;
      const htmlM = m.container.innerHTML;

      // Deterministic for same uid
      expect(htmlA1).toBe(htmlA2);
      // Distinct per disc and per record
      expect(normalizeIds(htmlA1)).not.toBe(normalizeIds(htmlB));
      expect(normalizeIds(htmlA1)).not.toBe(normalizeIds(htmlC));
      // Strictly zero blur / GaussianBlur / backdrop-filter
      for (const html of [htmlA1, htmlB, htmlC, htmlM]) {
        expect(html).not.toMatch(/feGaussianBlur|backdrop-filter|blur\(/i);
      }
      expect(a1.container.querySelector("svg")?.getAttribute("data-finish")).toBe(spec.finish);
    }

    // Smoke uses strictly radialGradient clouds — zero constant-width path strips
    const smokeFull = render(createElement(VinylDiscSvg, { disc: samples.smoke, uid: "31049534-0", discIdx: 0 }));
    const smokeMini = render(createElement(VinylDiscSvg, { disc: samples.smoke, uid: "31049534-0", mini: true }));
    expect(smokeFull.container.querySelectorAll("path")).toHaveLength(0);
    expect(smokeMini.container.querySelectorAll("path")).toHaveLength(0);
    expect(smokeFull.container.querySelectorAll("radialGradient").length).toBeGreaterThan(20);
    expect(smokeMini.container.querySelectorAll("radialGradient").length).toBeGreaterThan(4);

    // Liquid uses separated pools & globules around 360 deg (no bottom waterline slab)
    const liqFull = render(createElement(VinylDiscSvg, { disc: samples.liquid, uid: "39120312-0", discIdx: 0 }));
    const liqMini = render(createElement(VinylDiscSvg, { disc: samples.liquid, uid: "39120312-0", mini: true }));
    expect(liqFull.container.querySelectorAll("[data-liquid-pool]").length).toBeGreaterThanOrEqual(3);
    expect(liqFull.container.querySelectorAll("[data-liquid-glob]").length).toBeGreaterThanOrEqual(5);
    expect(liqFull.container.querySelector(".liquid-slosh")).not.toBeNull();
    expect(liqFull.container.querySelector(".liquid-drift")).not.toBeNull();
    expect(liqFull.container.innerHTML).not.toContain("276 280");
    // Organic shape-morphing SVG <animate attributeName="d"> uses consistent command counts across all 5 loop frames
    const morphAnims = Array.from(liqFull.container.querySelectorAll('animate[attributeName="d"]'));
    expect(morphAnims.length).toBeGreaterThanOrEqual(8);
    for (const anim of morphAnims) {
      const frames = (anim.getAttribute("values") || "").split(";");
      expect(frames).toHaveLength(5);
      const signature = (d: string) => d.match(/[A-Za-z]/g)?.join("") ?? "";
      const baseSig = signature(frames[0]);
      expect(baseSig.length).toBeGreaterThan(0);
      for (const f of frames) {
        expect(signature(f)).toBe(baseSig);
      }
      expect(frames[4]).toBe(frames[0]);
    }
    expect(liqFull.container.querySelector(".vinyl-disc-surface")).not.toBeNull();
    expect(liqFull.container.querySelector(".vinyl-liquid-canvas")).not.toBeNull();
    expect(liqFull.container.querySelector("feGaussianBlur")).toBeNull();
    expect(liqMini.container.querySelector(".vinyl-disc-surface")).not.toBeNull();
    expect(liqMini.container.querySelector(".vinyl-liquid-canvas")).toBeNull();
    expect(liqMini.container.querySelectorAll("[data-liquid-pool]").length).toBeGreaterThanOrEqual(3);
    expect(liqMini.container.querySelectorAll("[data-liquid-glob]").length).toBeGreaterThanOrEqual(2);
    expect(liqMini.container.querySelector(".liquid-slosh")).toBeNull();
    expect(liqMini.container.querySelector(".liquid-drift")).toBeNull();
    expect(liqMini.container.querySelectorAll("animate")).toHaveLength(0);

    // Explicit liveLiquid: true enables live 144x144 canvas on mini liquid discs
    const liqMiniLive = render(
      createElement(VinylDiscSvg, {
        disc: samples.liquid,
        uid: "39120312-0",
        mini: true,
        liveLiquid: true,
      }),
    );
    const miniCanvas = liqMiniLive.container.querySelector<HTMLCanvasElement>(".vinyl-liquid-canvas");
    expect(miniCanvas).not.toBeNull();
    expect(miniCanvas?.getAttribute("width")).toBe("144");
    expect(miniCanvas?.getAttribute("height")).toBe("144");

    // Striped renders distinct band markup separate from swirl
    const stFull = render(createElement(VinylDiscSvg, { disc: samples.striped, uid: "33638781-0", discIdx: 0 }));
    const swFull = render(createElement(VinylDiscSvg, { disc: samples.swirl, uid: "33638781-0", discIdx: 0 }));
    expect(stFull.container.querySelector(".vinyl-liquid-canvas")).toBeNull();
    expect(swFull.container.querySelector(".vinyl-liquid-canvas")).toBeNull();
    expect(stFull.container.querySelector("svg")?.getAttribute("data-finish")).toBe("striped");
    expect(swFull.container.querySelector("svg")?.getAttribute("data-finish")).toBe("swirl");
    expect(stFull.container.querySelectorAll("path").length).toBeGreaterThanOrEqual(10);
  });

  it("exposes all pressing finish options and curated color presets", () => {
    expect(PRESSING_FINISH_OPTIONS).toHaveLength(13);
    const values = PRESSING_FINISH_OPTIONS.map((o) => o.value);
    expect(values).toEqual(
      expect.arrayContaining([
        "black",
        "solid",
        "translucent",
        "glow",
        "splatter",
        "swirl",
        "striped",
        "smoke",
        "split",
        "metallic",
        "galaxy",
        "liquid",
        "picture",
      ]),
    );
    expect(PRESSING_COLOR_PRESETS.length).toBeGreaterThanOrEqual(12);
    for (const preset of PRESSING_COLOR_PRESETS) {
      expect(preset.hex).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("resolves manual pressing overrides with fallback, packaging inference, and merge behavior", () => {
    const blackFormat = [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }];
    const boxFormat = [
      { name: "Box Set", qty: "1", text: null, descriptions: ["Deluxe Edition"] },
      { name: "Vinyl", qty: "3", text: "", descriptions: ["LP"] },
    ];

    // Null or empty override falls back directly to Discogs parser
    expect(resolveVinylPressing(blackFormat, null)).toEqual(parseVinylPressing(blackFormat));
    expect(
      resolveVinylPressing(blackFormat, {
        release_id: 1,
        packaging: null,
        discs: [],
        updated_at: "2026-12-23T00:00:00Z",
      }),
    ).toEqual(parseVinylPressing(blackFormat));

    // Explicit packaging & multi-disc override
    const custom = resolveVinylPressing(blackFormat, {
      release_id: 9001,
      packaging: "2lp",
      discs: [
        {
          label: "Emerald Smoke",
          finish: "smoke",
          base: "#2d6e45",
          secondary: "#0f1115",
          tertiary: "#2c313a",
          label_color: "#d4b47c",
        },
        {
          label: "",
          finish: "liquid",
          base: "#c4c9cf",
          secondary: "#121418",
          tertiary: "#3e4552",
          label_color: null,
        },
      ],
      updated_at: "2026-12-23T00:00:00Z",
    });
    expect(custom.packaging).toBe("2lp");
    expect(custom.shortPkg).toBe("2LP");
    expect(custom.discCount).toBe(2);
    expect(custom.discs[0]).toEqual({
      label: "Emerald Smoke",
      finish: "smoke",
      base: "#2d6e45",
      secondary: "#0f1115",
      tertiary: "#2c313a",
      labelColor: "#d4b47c",
      size: "12in",
      rpm: "33",
    });
    expect(custom.discs[1].label).toBe("Liquid Filled");
    expect(custom.discs[1].finish).toBe("liquid");
    expect(custom.discs[1].labelColor).toMatch(/^#[0-9a-f]{6}$/);

    // Auto packaging preserves box set hint from Discogs metadata for <=3 discs
    const inferredBox = resolveVinylPressing(boxFormat, {
      release_id: 9002,
      packaging: null,
      discs: [
        { label: "A", finish: "solid", base: "#a82d31", secondary: "#dc625e" },
        { label: "B", finish: "solid", base: "#2d5f94", secondary: "#72a8db" },
        { label: "C", finish: "solid", base: "#2d6e45", secondary: "#6cb582" },
      ],
      updated_at: "2026-12-23T00:00:00Z",
    });
    expect(inferredBox.packaging).toBe("boxset");
    expect(inferredBox.shortPkg).toBe("3LP BOX");
    expect(inferredBox.isBoxSet).toBe(true);

    // Auto packaging promotes 4+ discs to boxset
    const inferred4 = resolveVinylPressing(blackFormat, {
      release_id: 9003,
      packaging: null,
      discs: Array.from({ length: 4 }, (_, i) => ({
        label: `Disc ${i + 1}`,
        finish: "splatter" as const,
        base: "#c4c9cf",
        secondary: "#244a8c",
      })),
      updated_at: "2026-12-23T00:00:00Z",
    });
    expect(inferred4.packaging).toBe("boxset");
    expect(inferred4.discCount).toBe(4);
    expect(inferred4.shortPkg).toBe("4LP BOX");
  });

  it("extracts true hue for clear/transparent prefixed translucent pressings and keeps crystal clear colorless", () => {
    const cases: Array<[string, string]> = [
      ["Clear Purple", "#5c3480"],
      ["Clear Green", "#2d6e45"],
      ["Transparent Red", "#a82d31"],
      ["Clear Red", "#a82d31"],
      ["Red transparent", "#a82d31"],
      ["Translucent red", "#a82d31"],
      ["Clear Pink", "#c96288"],
      ["Clear Sky Blue", "#4ea4d6"],
      ["Clear Deep Blue", "#244a8c"],
      ["Clear Lime Yellow", "#88a832"],
      ["Clear Orange", "#cf6c2b"],
      ["Translucent Green", "#2d6e45"],
      ["Translucent Purple", "#5c3480"],
    ];

    for (const [text, expectedHex] of cases) {
      const spec = parseVinylPressing([
        { name: "Vinyl", qty: "1", text, descriptions: ["LP"] },
      ]);
      expect(spec.discs[0].finish, text).toBe("translucent");
      expect(spec.discs[0].base, text).toBe(expectedHex);
    }

    const pureClear = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Clear", descriptions: ["LP"] },
    ]);
    expect(pureClear.discs[0].finish).toBe("translucent");
    expect(pureClear.discs[0].base).toBe("#c4c9cf");

    const coloured = parseVinylPressing([
      { name: "Vinyl", qty: "3", text: "Coloured Vinyl", descriptions: ["LP", "Limited Edition"] },
    ]);
    expect(coloured.discCount).toBe(3);
    expect(coloured.discs[0].finish).not.toBe("black");
    expect(coloured.discs[0].label).toBe("Colored Vinyl");

    const transColoured = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Transparant Colored", descriptions: ["LP"] },
    ]);
    expect(transColoured.discs[0].finish).toBe("translucent");
    expect(transColoured.discs[0].label).toBe("Translucent Colored");
  });

  it("detects Picture Discs from descriptions and text and renders full-bleed artwork with no paper label", () => {
    const hk = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: null, descriptions: ["LP", "Album", "Picture Disc"] },
    ]);
    expect(hk.packaging).toBe("2lp");
    expect(hk.discs.every((d) => d.finish === "picture")).toBe(true);
    expect(hk.discs.every((d) => d.label === "Picture Disc")).toBe(true);

    const gnm = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: null, descriptions: ["LP", "Album", "Picture Disc", "Repress"] },
    ]);
    expect(gnm.discs[0].finish).toBe("picture");
    expect(gnm.discs[0].label).toBe("Picture Disc");

    const ds2 = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Red", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Red/White Split", descriptions: ["LP", "Picture Disc"] },
      { name: "Vinyl", qty: "1", text: "White", descriptions: ["LP"] },
    ]);
    expect(ds2.discs[1].finish).toBe("picture");
    expect(ds2.discs[1].label).toBe("Red/White Split · Picture Disc");

    // Artwork pressed under grooves with bare spindle hole (no opaque center paper label)
    const picFull = render(
      createElement(VinylDiscSvg, {
        disc: hk.discs[0],
        uid: "11819454-0",
        coverSrc: "https://example.com/hk.jpg",
        discIdx: 0,
      }),
    );
    expect(picFull.container.querySelector("svg")?.getAttribute("data-finish")).toBe("picture");
    expect(picFull.container.querySelector('[data-picture-art="true"]')?.getAttribute("href")).toBe(
      "https://example.com/hk.jpg",
    );
    expect(picFull.container.innerHTML).not.toContain("-lbl-paper");
    expect(picFull.container.innerHTML).not.toMatch(/feGaussianBlur|backdrop-filter|blur\(/i);

    // Fallback without coverSrc still distinguishes picture disc cleanly
    const picFallback = render(
      createElement(VinylDiscSvg, {
        disc: hk.discs[0],
        uid: "11819454-fallback",
        discIdx: 0,
      }),
    );
    expect(picFallback.container.querySelector("svg")?.getAttribute("data-finish")).toBe("picture");
    expect(picFallback.container.innerHTML).not.toContain("-lbl-paper");
  });

  it("infers physical 7-inch and 10-inch shelf sizes while keeping 2LP + bonus 7-inch sets at 12-inch", () => {
    const sevenInch = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Purple", descriptions: ['7"', "45 RPM"] },
    ]);
    expect(sevenInch.size).toBe("7in");
    expect(sevenInch.shortPkg).toBe('7"');
    expect(sevenInch.label).toBe('7" Single');

    const tenInch = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: null, descriptions: ['10"', "EP"] },
    ]);
    expect(tenInch.size).toBe("10in");
    expect(tenInch.shortPkg).toBe('10"');
    expect(tenInch.label).toBe('10" Record');

    // Mixed 2LP + bonus 7" single stays 12in so the full jacket isn't shrunk on the shelf
    const mixedBonusSeven = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: null, descriptions: ["LP", "Album", "Stereo"] },
      { name: "Vinyl", qty: "1", text: null, descriptions: ['7"', "45 RPM", "Single"] },
    ]);
    expect(mixedBonusSeven.size).toBe("12in");
    expect(mixedBonusSeven.shortPkg).toBe('2LP + 7"');
    expect(mixedBonusSeven.label).toBe('2LP + 7"');

    // 12" Single stays 12in
    expect(
      inferVinylSize([{ name: "Vinyl", qty: "1", text: null, descriptions: ['12"', "Single"] }]),
    ).toBe("12in");

    // ReleaseCard tags 7" and 12" sleeves with matching data-vinyl-size and CSS class
    const rendered7 = render(
      createElement(ReleaseCard, {
        item: {
          release_id: 29144494,
          title: "Celeste Classic 2: Lani's Trek",
          cover_image: null,
          thumb: null,
          formats: [{ name: "Vinyl", qty: "1", text: "Purple", descriptions: ['7"', "45 RPM"] }],
        },
        onSelect: () => {},
      }),
    );
    const btn7 = rendered7.container.querySelector("button[data-release-card='29144494']");
    expect(btn7?.getAttribute("data-vinyl-size")).toBe("7in");
    expect(btn7?.className).toContain("sleeve-size-7in");

    const rendered12 = render(
      createElement(ReleaseCard, {
        item: {
          release_id: 30044794,
          title: "Mugen Train OST",
          cover_image: null,
          thumb: null,
          formats: [
            { name: "Vinyl", qty: "2", text: null, descriptions: ["LP", "Album"] },
            { name: "Vinyl", qty: "1", text: null, descriptions: ['7"', "Single"] },
          ],
        },
        onSelect: () => {},
      }),
    );
    const btn12 = rendered12.container.querySelector("button[data-release-card='30044794']");
    expect(btn12?.getAttribute("data-vinyl-size")).toBe("12in");
    expect(btn12?.className).toContain("sleeve-size-12in");
  });

  it("stands CDs on the shelf in a jewel case or digipak instead of an LP jacket", () => {
    const cd: FormatInfo = { name: "CD", qty: "1", text: "", descriptions: ["Album"] };
    const lp: FormatInfo = { name: "Vinyl", qty: "1", text: null, descriptions: ["LP"] };
    const card = (releaseId: number, formats: FormatInfo[]) =>
      render(
        createElement(ReleaseCard, {
          item: { release_id: releaseId, title: "x", cover_image: null, thumb: null, formats },
          onSelect: () => {},
        }),
      ).container.querySelector(`button[data-release-card='${releaseId}']`);

    const jewel = card(1, [cd]);
    expect(jewel?.className).toContain("sleeve-size-cd");
    expect(jewel?.getAttribute("data-cd-case")).toBe("jewel");
    expect(jewel?.hasAttribute("data-vinyl-size")).toBe(false);

    expect(card(2, [{ ...cd, text: "Digipak" }])?.getAttribute("data-cd-case")).toBe("digipak");
    expect(card(3, [{ name: "SACD", qty: "1", text: "Cardboard Sleeve", descriptions: [] }])
      ?.getAttribute("data-cd-case")).toBe("digipak");

    // Vinyl with a bonus CD keeps its LP jacket; DVDs aren't jewel cases
    const mixed = card(4, [lp, cd]);
    expect(mixed?.className).toContain("sleeve-size-12in");
    expect(mixed?.hasAttribute("data-cd-case")).toBe(false);
    expect(inferShelfSize([{ name: "DVD", qty: "1", text: null, descriptions: [] }])).toBe("12in");
  });

  it("scales WalnutShelfGrid to cd-only only when every item on the shelf is a CD or SACD", () => {
    const mkItem = (releaseId: number, formats: FormatInfo[]): WalnutShelfItem => ({
      release_id: releaseId,
      title: `Release ${releaseId}`,
      cover_image: null,
      thumb: null,
      formats,
    });
    const renderGrid = (items: WalnutShelfItem[], cols = 2) =>
      render(createElement(WalnutShelfGrid, { items, cols, onSelect: () => {} })).container;

    const cdJewel: FormatInfo = { name: "CD", qty: "1", text: "", descriptions: ["Album"] };
    const cdDigipak: FormatInfo = { name: "CD", qty: "1", text: "Digipak", descriptions: ["Album"] };
    const sacd: FormatInfo = { name: "SACD", qty: "1", text: "", descriptions: ["Album"] };
    const lp12: FormatInfo = { name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] };
    const lp10: FormatInfo = { name: "Vinyl", qty: "1", text: "", descriptions: ['10"'] };
    const lp7: FormatInfo = { name: "Vinyl", qty: "1", text: "", descriptions: ['7"'] };
    const cassette: FormatInfo = { name: "Cassette", qty: "1", text: "", descriptions: [] };
    const digital: FormatInfo = { name: "File", qty: "1", text: "", descriptions: ["FLAC"] };

    // All CDs/SACDs (mix of jewel case + digipak) across multiple rows -> cd-only on grid and every .shelf-row
    const cdOnly = renderGrid(
      [mkItem(1, [cdJewel]), mkItem(2, [cdDigipak]), mkItem(3, [sacd])],
      2,
    );
    expect(cdOnly.firstElementChild?.getAttribute("data-shelf-scale")).toBe("cd-only");
    const cdRows = Array.from(cdOnly.querySelectorAll(".shelf-row"));
    expect(cdRows).toHaveLength(2);
    expect(cdRows.every((r) => r.getAttribute("data-shelf-scale") === "cd-only")).toBe(true);

    // Even one vinyl (12", 10", 7", or Vinyl+CD bundle) disables cd-only across the whole grid,
    // including row 2 when row 2 holds only CDs
    for (const [label, mixedFormats] of [
      ["12in", [lp12]],
      ["10in", [lp10]],
      ["7in", [lp7]],
      ["vinyl+cd", [lp12, cdJewel]],
      ["cassette", [cassette]],
      ["digital", [digital]],
    ] as Array<[string, FormatInfo[]]>) {
      const container = renderGrid(
        [mkItem(10, mixedFormats), mkItem(11, [cdJewel]), mkItem(12, [cdDigipak]), mkItem(13, [sacd])],
        2,
      );
      expect(container.firstElementChild?.hasAttribute("data-shelf-scale"), label).toBe(false);
      const rows = Array.from(container.querySelectorAll(".shelf-row"));
      expect(rows, label).toHaveLength(2);
      expect(
        rows.every((r) => !r.hasAttribute("data-shelf-scale")),
        label,
      ).toBe(true);
    }

    // Empty shelf omits data-shelf-scale
    const empty = renderGrid([]);
    expect(empty.firstElementChild?.hasAttribute("data-shelf-scale")).toBe(false);
  });

  it("stands cassettes in a cassette case and scales cassette-only shelves up", () => {
    const tape: FormatInfo = { name: "Cassette", qty: "1", text: "", descriptions: ["Album"] };
    const lp: FormatInfo = { name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] };
    expect(inferShelfSize([tape])).toBe("cassette");
    expect(inferShelfSize([{ ...tape, qty: "2" }, { name: "Box Set", qty: "1", text: "", descriptions: [] }])).toBe(
      "cassette",
    );
    expect(inferShelfSize([lp, tape])).toBe("12in");

    const mkItem = (releaseId: number, formats: FormatInfo[]): WalnutShelfItem => ({
      release_id: releaseId,
      title: `Release ${releaseId}`,
      cover_image: null,
      thumb: null,
      formats,
    });
    const grid = (items: WalnutShelfItem[]) =>
      render(createElement(WalnutShelfGrid, { items, cols: 2, onSelect: () => {} })).container;

    const tapes = grid([mkItem(1, [tape]), mkItem(2, [{ ...tape, qty: "2" }])]);
    const card = tapes.querySelector("button[data-release-card='1']");
    expect(card?.className).toContain("sleeve-size-cassette");
    expect(card?.hasAttribute("data-vinyl-size")).toBe(false);
    expect(card?.querySelector(".cassette-jcard")).not.toBeNull();
    expect(tapes.querySelector(".shelf-row")?.getAttribute("data-shelf-scale")).toBe("cassette-only");

    const mixed = grid([mkItem(3, [tape]), mkItem(4, [lp])]);
    expect(mixed.querySelector(".shelf-row")?.hasAttribute("data-shelf-scale")).toBe(false);
    expect(mixed.querySelector("button[data-release-card='4'] .cassette-jcard")).toBeNull();
  });

  it("derives front/back side labels from discSides with A/B/C/D/E/F fallbacks", () => {
    expect(getDiscSideLabels([], 0)).toEqual({ front: "Side A", back: "Side B" });
    expect(getDiscSideLabels([], 1)).toEqual({ front: "Side C", back: "Side D" });
    expect(getDiscSideLabels([], 2)).toEqual({ front: "Side E", back: "Side F" });

    const realSides = [
      [
        { side: "Side I", tracks: [] },
        { side: "Side II", tracks: [] },
      ],
      [{ side: "Side III", tracks: [] }],
    ];
    expect(getDiscSideLabels(realSides, 0)).toEqual({ front: "Side I", back: "Side II" });
    expect(getDiscSideLabels(realSides, 1)).toEqual({ front: "Side III", back: "Side D" });
    expect(getDiscSideLabels(realSides, 2)).toEqual({ front: "Side E", back: "Side F" });
  });

  it("names a CD's faces instead of vinyl sides", () => {
    expect(getDiscSideLabels([], 0, false)).toEqual({ front: "Label Side", back: "Play Side" });
    const track = (position: string) => ({ position, title: "T", duration: "", type: "track" });
    expect(resolveTrackDiscAndSide(track("3"), 1, false)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "",
    });
    expect(resolveTrackDiscAndSide(track("3"), 1)).toMatchObject({ sideLabel: "Side A" });
    expect(resolveTrackDiscAndSide(track("B2"), 1, false)).toMatchObject({ sideLabel: "Side B" });
  });

  it("resolves track positions to disc index, face, and side label", () => {
    const mk = (position: string) => ({
      position,
      title: `Track ${position}`,
      duration: "3:00",
      type: "track",
    });

    expect(resolveTrackDiscAndSide(mk("A1"), 3)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "Side A",
    });
    expect(resolveTrackDiscAndSide(mk("B3"), 3)).toEqual({
      discIdx: 0,
      face: "back",
      sideLabel: "Side B",
    });
    expect(resolveTrackDiscAndSide(mk("C1"), 3)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "Side C",
    });
    expect(resolveTrackDiscAndSide(mk(" d2 "), 3)).toEqual({
      discIdx: 1,
      face: "back",
      sideLabel: "Side D",
    });
    expect(resolveTrackDiscAndSide(mk("E1"), 3)).toEqual({
      discIdx: 2,
      face: "front",
      sideLabel: "Side E",
    });
    expect(resolveTrackDiscAndSide(mk("E1"), 2)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "Side E",
    });
    expect(resolveTrackDiscAndSide(mk("1"), 2)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "Side A",
    });
  });

  it("partitions multi-disc optical tracklists across numeric, medium-prefixed, and heading notations", () => {
    const mk = (position: string, title = `Track ${position}`, type = "track") => ({
      position,
      title,
      duration: "3:00",
      type,
    });

    // Notation A: numeric disc-track prefix ("1-1", "2-1", "1.04", "2–1")
    const numericMulti = [mk("1-1", "Intro"), mk("1.04", "Interlude"), mk("2-1", "Act II"), mk("2–2", "Finale")];
    const byNumeric = partitionTracksByDisc(numericMulti, 2, { isVinyl: false, unit: "CD" });
    expect(byNumeric).toEqual([
      [{ side: "CD 1", tracks: [numericMulti[0], numericMulti[1]] }],
      [{ side: "CD 2", tracks: [numericMulti[2], numericMulti[3]] }],
    ]);
    expect(resolveTrackDiscAndSide(numericMulti[0], 2, false)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "",
    });
    expect(resolveTrackDiscAndSide(numericMulti[2], 2, false)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "",
    });
    expect(resolveTrackDiscAndSide(numericMulti[3], 2, false)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "",
    });
    expect(resolveTrackDiscAndSide(mk("2-1"), 2, true)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "Side A",
    });
    // Single-disc keeps returning [] even for dashed numeric positions
    expect(partitionTracksByDisc([mk("1-1"), mk("1-2")], 1, { isVinyl: false, unit: "CD" })).toEqual([]);

    // Notation B: medium+disc prefix when !isVinyl (including Disc 2-1 not misread as Side D)
    const medMulti = [mk("CD1-1", "One"), mk("CD 2-1", "Two"), mk("SACD2-3", "Three"), mk("DVD2-1", "Four"), mk("Disc 2-1", "Five")];
    const byMedium = partitionTracksByDisc(medMulti, 2, { isVinyl: false, unit: "CD" });
    expect(byMedium).toEqual([
      [{ side: "CD 1", tracks: [medMulti[0]] }],
      [{ side: "CD 2", tracks: [medMulti[1], medMulti[2], medMulti[3], medMulti[4]] }],
    ]);
    expect(resolveTrackDiscAndSide(medMulti[0], 2, false)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "",
    });
    expect(resolveTrackDiscAndSide(medMulti[1], 2, false)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "",
    });
    expect(resolveTrackDiscAndSide(medMulti[2], 2, false)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "",
    });
    expect(resolveTrackDiscAndSide(medMulti[4], 2, false)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "",
    });
    // Mixed Vinyl + Bonus CD keeps routing CD2-1 to partitionOtherMediaTracks()
    expect(partitionTracksByDisc([mk("CD1-1"), mk("CD2-1")], 2, { isVinyl: true, unit: "LP" })).toEqual([]);
    expect(partitionOtherMediaTracks([mk("CD-1"), mk("CD2-1")])).toHaveLength(2);
    // Default isVinyl = true keeps CD-3 returning { discIdx: 0, face: "front", sideLabel: "CD" }
    expect(resolveTrackDiscAndSide(mk("CD-3"), 2)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "CD",
    });

    // Notation C: disc heading dividers ("Disc 1"/"Disc 2" and word numerals "Disc One"/"Disc Two")
    const headingTracks = [
      mk("", "Disc 1", "heading"),
      mk("1", "Opening"),
      mk("2", "Theme"),
      mk("", "Disc 2", "heading"),
      mk("1", "Encore"),
    ];
    const byHeading = partitionTracksByDisc(headingTracks, 2, { isVinyl: false, unit: "CD" });
    expect(byHeading).toEqual([
      [{ side: "CD 1", tracks: [headingTracks[1], headingTracks[2]] }],
      [{ side: "CD 2", tracks: [headingTracks[4]] }],
    ]);
    // Reference equality and cloned position+title lookup both resolve discIdx from discSides
    expect(resolveTrackDiscAndSide(headingTracks[4], 2, false, byHeading)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "",
    });
    expect(resolveTrackDiscAndSide({ ...headingTracks[4] }, 2, false, byHeading)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "",
    });

    const wordHeadingTracks = [
      mk("", "Disc One", "heading"),
      mk("1", "First Movement"),
      mk("", "Disc Two", "heading"),
      mk("1", "Second Movement"),
    ];
    const byWordHeading = partitionTracksByDisc(wordHeadingTracks, 2, { isVinyl: false, unit: "CD" });
    expect(byWordHeading).toEqual([
      [{ side: "CD 1", tracks: [wordHeadingTracks[1]] }],
      [{ side: "CD 2", tracks: [wordHeadingTracks[3]] }],
    ]);

    // Plain flat [1, 2, 3] with no headings still returns [] even when discCount > 1
    expect(partitionTracksByDisc([mk("1"), mk("2"), mk("3")], 2, { isVinyl: false, unit: "CD" })).toEqual([]);
  });

  it("renders side labels on standard and picture discs while keeping mini thumbnails uncluttered", () => {
    const stdSpec: VinylDiscSpec = {
      label: "Amber Swirl",
      finish: "swirl",
      base: "#c97a2c",
      secondary: "#f0b458",
      labelColor: "#d4b47c",
    };
    const stdFront = render(
      createElement(VinylDiscSvg, { disc: stdSpec, uid: "lbl-std-f", sideLabel: "Side A" }),
    );
    expect(stdFront.container.textContent).toContain("SIDE A");
    expect(stdFront.container.textContent).toContain("33⅓ RPM");
    expect(stdFront.container.querySelector('[data-face-badge="back"]')).toBeNull();

    const stdBack = render(
      createElement(VinylDiscSvg, {
        disc: stdSpec,
        uid: "lbl-std-b",
        sideLabel: "Side B",
        isBackFace: true,
      }),
    );
    expect(stdBack.container.textContent).toContain("SIDE B");
    expect(stdBack.container.querySelector('[data-face-badge="back"]')).not.toBeNull();

    const picSpec: VinylDiscSpec = {
      label: "Picture Disc",
      finish: "picture",
      base: "#d8d4cc",
      secondary: "#23252b",
      labelColor: "#d4b47c",
    };
    const picBack = render(
      createElement(VinylDiscSvg, {
        disc: picSpec,
        uid: "lbl-pic-b",
        coverSrc: "https://example.com/pic.jpg",
        sideLabel: "Side D",
        isBackFace: true,
      }),
    );
    expect(picBack.container.textContent).toContain("SIDE D");
    expect(picBack.container.querySelector('[data-face-badge="back"]')).not.toBeNull();
    expect(picBack.container.innerHTML).not.toMatch(/feGaussianBlur|backdrop-filter|blur\(/i);

    const stdMini = render(
      createElement(VinylDiscSvg, { disc: stdSpec, uid: "lbl-mini", sideLabel: "Side A", mini: true }),
    );
    expect(stdMini.container.textContent).not.toContain("SIDE A");
  });

  it("shows the CDs and DVDs packed with the vinyl as their own discs", () => {
    const formats: FormatInfo[] = [
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "2", text: "Black", descriptions: ["LP", "Album"] },
      { name: "CD", qty: "2", text: "", descriptions: ["Album"] },
      { name: "DVD", qty: "1", text: "", descriptions: ["NTSC"] },
    ];
    const box = parseVinylPressing(formats);
    expect(box.discs.map((d) => d.medium ?? "LP")).toEqual(["LP", "LP", "CD", "CD", "DVD"]);
    expect(box.discs[4]).toMatchObject({ optical: true, label: "DVD" });
    expect(box).toMatchObject({ discCount: 2, shortPkg: "2LP + 2×CD + DVD BOX", label: "2LP Box Set" });
    expect(parseVinylPressing([formats[1], formats[3]]).shortPkg).toBe("2LP + DVD");
    expect(
      parseVinylPressing([
        { name: "Vinyl", qty: "1", text: "", descriptions: ['7"'] },
        { name: "CD", qty: "1", text: "", descriptions: [] },
      ]).shortPkg,
    ).toBe('7" + CD');
    expect(formatDiscCount(box)).toBe("2 Vinyls + 2 CDs + 1 DVD");
    expect([0, 2, 3, 4].map((i) => discName(box, i))).toEqual(["LP 1", "CD 1", "CD 2", "DVD"]);
    expect(discOfTotal(box, 1)).toBe("LP 2 of 2");
    expect(discOfTotal(box, 4)).toBe("DVD");
    expect(allDiscsLabel(box)).toBe("All 5 Discs");
    expect(allDiscsLabel(parseVinylPressing([formats[1]]))).toBe("All 2 LPs");

    const mk = (position: string) => ({ position, title: `Track ${position}`, duration: "", type: "track" });
    const tracks = ["LP-A1", "LP-B1", "LP-C1", "LP-D1", "CD1-1", "CD2-1", "CD2-2", "DVD-1", "VHS-1"].map(mk);
    const sides = partitionTracksByDisc(tracks, box.discs.length, { isVinyl: true, discs: box.discs });
    expect(sides).toEqual([
      [
        { side: "Side A", tracks: [tracks[0]] },
        { side: "Side B", tracks: [tracks[1]] },
      ],
      [
        { side: "Side C", tracks: [tracks[2]] },
        { side: "Side D", tracks: [tracks[3]] },
      ],
      [{ side: "CD 1", tracks: [tracks[4]] }],
      [{ side: "CD 2", tracks: [tracks[5], tracks[6]] }],
      [{ side: "DVD", tracks: [tracks[7]] }],
    ]);
    expect(partitionOtherMediaTracks(tracks, sides)).toEqual([{ side: "VHS", tracks: [tracks[8]] }]);
    expect(resolveTrackDiscAndSide(tracks[6], box.discs.length, true, sides)).toEqual({
      discIdx: 3,
      face: "front",
      sideLabel: "CD 2",
    });
    expect(resolveTrackDiscAndSide(tracks[2], box.discs.length, true, sides)).toMatchObject({ discIdx: 1 });

    // An override recolors the vinyl and keeps the packed discs after it.
    const overridden = resolveVinylPressing(formats, {
      release_id: 1,
      packaging: null,
      discs: [{ label: "Red", finish: "solid", base: "#a82d31", secondary: "#dc625e" }],
      updated_at: "",
    });
    expect(overridden.discs.map((d) => d.medium ?? d.label)).toEqual(["Red", "CD", "CD", "DVD"]);
    expect(overridden.shortPkg).toBe("1LP + 2×CD + DVD BOX");

    // Dashboard shelf captions name the packed discs too, and keep the full caption on hover.
    const caption = Array.from(
      render(
        createElement(WalnutShelfGrid, {
          items: [{ release_id: 7, title: "Bundle", cover_image: null, thumb: null, formats }],
          cols: 2,
          onSelect: () => {},
        }),
      ).container.querySelectorAll("[title]"),
    ).find((el) => el.getAttribute("title") === "2LP + 2×CD + DVD BOX");
    expect(caption?.textContent).toMatch(/^2LP \+ 2×CD \+ DVD BOX · \$/);
  });

  it("fills blank sides with the label, disc and shell photos found on Discogs", () => {
    const art = {
      labels: ["/a.jpg", "/b.jpg", "/c.jpg", "/d.jpg"],
      discs: ["/face1.jpg", "/face2.jpg", "/face3.jpg"],
      shells: ["/shell-a.jpg", "/shell-b.jpg"],
    };
    const fmt = (name: string, qty: string, descriptions: string[]): FormatInfo => ({
      name,
      qty,
      text: "",
      descriptions,
    });
    const sides = (spec: { discs: VinylDiscSpec[] }) =>
      spec.discs.map((d) => [d.medium ?? d.label, d.frontImage, d.backImage]);

    // LP n gets labels 2n and 2n+1; a CD packed with the vinyl is left alone.
    const bundle = [fmt("Vinyl", "2", ["LP"]), fmt("CD", "1", ["Album"])];
    expect(sides(resolveVinylPressing(bundle, null, art))).toEqual([
      [expect.any(String), "/a.jpg", "/b.jpg"],
      [expect.any(String), "/c.jpg", "/d.jpg"],
      ["CD", undefined, undefined],
    ]);
    // Art picked in the override wins; only its blank side is filled.
    const picked = resolveVinylPressing(
      [fmt("Vinyl", "1", ["LP"])],
      {
        release_id: 1,
        packaging: null,
        discs: [{ label: "Red", finish: "solid", base: "#a82d31", secondary: "#dc625e", front_image: "/mine.jpg" }],
        updated_at: "",
      },
      art,
    );
    expect(sides(picked)).toEqual([["Red", "/mine.jpg", "/b.jpg"]]);

    // Picture discs show whole-disc faces, CDs their printed face, tapes their shells.
    const picture = resolveVinylPressing([fmt("Vinyl", "1", ["LP", "Picture Disc"])], null, art);
    expect(sides(picture)).toEqual([[expect.any(String), "/face1.jpg", "/face2.jpg"]]);
    const cds = resolveVinylPressing([fmt("CD", "2", ["Album"])], null, art);
    expect(cds.discs.map((d) => d.frontImage)).toEqual(["/face1.jpg", "/face2.jpg"]);
    const tape = resolveVinylPressing([fmt("Cassette", "1", ["Album"])], null, art);
    expect(tape.shellImages).toEqual(["/shell-a.jpg", "/shell-b.jpg"]);
    expect(resolveVinylPressing(bundle, null, null)).toEqual(parseVinylPressing(bundle));

    // Mixed standard + picture disc with full pools (6 each) keeps every disc on its own index.
    const mixed = [
      { name: "Vinyl", qty: "1", text: "Red", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Red/White Split", descriptions: ["LP", "Picture Disc"] },
      { name: "Vinyl", qty: "1", text: "White", descriptions: ["LP"] },
    ];
    expect(
      sides(
        resolveVinylPressing(mixed, null, {
          labels: ["/l0.jpg", "/l1.jpg", "/l2.jpg", "/l3.jpg", "/l4.jpg", "/l5.jpg"],
          discs: ["/d0.jpg", "/d1.jpg", "/d2.jpg", "/d3.jpg", "/d4.jpg", "/d5.jpg"],
          shells: [],
        }),
      ),
    ).toEqual([
      [expect.any(String), "/l0.jpg", "/l1.jpg"],
      [expect.any(String), "/d2.jpg", "/d3.jpg"],
      [expect.any(String), "/l4.jpg", "/l5.jpg"],
    ]);

    // Mixed release with picture-only art.discs and sparse art.labels uses separate counters.
    expect(
      sides(
        resolveVinylPressing(mixed, null, {
          labels: ["/red-a.jpg", "/red-b.jpg", "/white-a.jpg", "/white-b.jpg"],
          discs: ["/pic-a.jpg", "/pic-b.jpg"],
          shells: [],
        }),
      ),
    ).toEqual([
      [expect.any(String), "/red-a.jpg", "/red-b.jpg"],
      [expect.any(String), "/pic-a.jpg", "/pic-b.jpg"],
      [expect.any(String), "/white-a.jpg", "/white-b.jpg"],
    ]);

    // Full labels (6) with partial discs (4) still maps the third LP to its own labels (4, 5).
    expect(
      sides(
        resolveVinylPressing(mixed, null, {
          labels: ["/r-a.jpg", "/r-b.jpg", "/p-a.jpg", "/p-b.jpg", "/w-a.jpg", "/w-b.jpg"],
          discs: ["/df0.jpg", "/df1.jpg", "/df2.jpg", "/df3.jpg"],
          shells: [],
        }),
      ),
    ).toEqual([
      [expect.any(String), "/r-a.jpg", "/r-b.jpg"],
      [expect.any(String), "/df0.jpg", "/df1.jpg"],
      [expect.any(String), "/w-a.jpg", "/w-b.jpg"],
    ]);

    // Sparse empty-string slots normalize cleanly to undefined; empty override falls back to media art.
    expect(
      sides(
        resolveVinylPressing(
          [fmt("Vinyl", "1", ["LP"])],
          {
            release_id: 2,
            packaging: null,
            discs: [{ label: "Clear", finish: "translucent", base: "#c4c9cf", secondary: "#f0f2f5", front_image: "" }],
            updated_at: "",
          },
          { labels: ["/only-a.jpg", ""], discs: [], shells: [] },
        ),
      ),
    ).toEqual([["Clear", "/only-a.jpg", undefined]]);
  });

  it("supports mega-box sets up to 64 discs with bijective and doubled side labels", () => {
    expect(MAX_STAGE_DISCS).toBe(8);
    expect(MAX_PRESSING_DISCS).toBe(64);
    expect([0, 25, 26, 27, 31, 51, 52, 91, -1, Number.NaN].map(sideIndexToLabel)).toEqual([
      "A",
      "Z",
      "AA",
      "AB",
      "AF",
      "AZ",
      "BA",
      "CN",
      "A",
      "A",
    ]);
    expect(sideLettersToIndex("CN", false)).toBe(91);
    expect(sideLettersToIndex("DD", true)).toBe(29);
    expect(computeDiscLayout("boxset", 16).offsets).toHaveLength(MAX_STAGE_DISCS);

    // 16×LP bijective base-26 (A–Z, AA–AF)
    const box16 = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "16", text: "180 gram", descriptions: ["LP", "Album"] },
    ]);
    expect(box16.shortPkg).toBe("16LP BOX");
    expect(box16.label).toBe("16LP Box Set");
    expect(formatDiscCount(box16)).toBe("16 Vinyls");
    expect(box16.discs).toHaveLength(16);

    const tracks16 = Array.from({ length: 32 }, (_, s) => ({
      position: `${sideIndexToLabel(s)}1`,
      title: `Track ${s + 1}`,
      duration: "3:00",
      type: "track",
    }));
    tracks16.push({ position: "AF5", title: "Finale", duration: "4:12", type: "track" });
    const sides16 = partitionTracksByDisc(tracks16, 16);
    expect(sides16).toHaveLength(16);
    expect(getDiscSideLabels(sides16, 14)).toEqual({ front: "Side AC", back: "Side AD" });
    expect(sides16[15][1].side).toBe("Side AF");
    expect(sides16[15][1].tracks).toHaveLength(2);
    expect(resolveTrackDiscAndSide(tracks16[28], 16, true, sides16)).toEqual({
      discIdx: 14,
      face: "front",
      sideLabel: "Side AC",
    });
    expect(resolveTrackDiscAndSide(tracks16[32], 16, true, sides16)).toEqual({
      discIdx: 15,
      face: "back",
      sideLabel: "Side AF",
    });

    // Doubled-letter extra sides (AA, BB, CC, DD)
    const doubledTracks = [
      ...Array.from({ length: 26 }, (_, s) => ({
        position: `${sideIndexToLabel(s)}1`,
        title: `S${s}`,
        duration: "",
        type: "track",
      })),
      { position: "AA1", title: "Extra 1", duration: "", type: "track" },
      { position: "BB1", title: "Extra 2", duration: "", type: "track" },
      { position: "CC1", title: "Extra 3", duration: "", type: "track" },
      { position: "DD1", title: "Extra 4", duration: "", type: "track" },
    ];
    const doubledSides = partitionTracksByDisc(doubledTracks, 15);
    expect(doubledSides[13].map((g) => g.side)).toEqual(["Side AA", "Side BB"]);
    expect(doubledSides[14].map((g) => g.side)).toEqual(["Side CC", "Side DD"]);
    expect(resolveTrackDiscAndSide(doubledTracks[27], 15, true, doubledSides)).toEqual({
      discIdx: 13,
      face: "back",
      sideLabel: "Side BB",
    });

    // 46×LP box set with both 1-A1..46-B3 and A1..CN2 notations
    const box46 = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "46", text: "180 gram", descriptions: ["LP"] },
    ]);
    expect(box46.shortPkg).toBe("46LP BOX");
    expect(box46.discCount).toBe(46);

    const mixedPositions = [
      { position: "1-A1", title: "Disc 1 A", duration: "", type: "track" },
      { position: "16-B4", title: "Disc 16 B", duration: "", type: "track" },
      { position: "46-B3", title: "Disc 46 B", duration: "", type: "track" },
      { position: "LP15-A1", title: "LP 15 A", duration: "", type: "track" },
      { position: "LP-AA1", title: "LP AA", duration: "", type: "track" },
      { position: "16A1", title: "Tight 16 A", duration: "", type: "track" },
    ];
    const mixedSides = partitionTracksByDisc(mixedPositions, 46);
    expect(mixedSides[0][0].tracks[0].title).toBe("Disc 1 A");
    expect(mixedSides[13][0].side).toBe("Side AA");
    expect(mixedSides[14][0].tracks[0].title).toBe("LP 15 A");
    expect(mixedSides[15].map((g) => g.side)).toEqual(["Side B", "Side A"]);
    expect(mixedSides[45][0].tracks[0].title).toBe("Disc 46 B");
    expect(resolveTrackDiscAndSide(mixedPositions[1], 46, true, mixedSides)).toEqual({
      discIdx: 15,
      face: "back",
      sideLabel: "Side B",
    });
    expect(resolveTrackDiscAndSide(mixedPositions[3], 46, true, mixedSides)).toEqual({
      discIdx: 14,
      face: "front",
      sideLabel: "Side A",
    });

    const alpha46 = [
      { position: "A1", title: "Start", duration: "", type: "track" },
      { position: "CN2", title: "End", duration: "", type: "track" },
    ];
    const alpha46Sides = partitionTracksByDisc(alpha46, 46);
    expect(alpha46Sides[45][0]).toMatchObject({ side: "Side CN", tracks: [alpha46[1]] });
    expect(resolveTrackDiscAndSide(alpha46[1], 46, true, alpha46Sides)).toEqual({
      discIdx: 45,
      face: "back",
      sideLabel: "Side CN",
    });

    // Non-vinyl prefix guard
    const guarded = [
      "CD1-1",
      "BD1-1",
      "MC1-A1",
      "CD1",
      "BD1",
      "MD1",
      "MC1",
      "CS1",
      "DL1",
      "LP1",
      "EP2",
      "12IN",
    ].map((position) => ({ position, title: position, duration: "", type: "track" }));
    expect(partitionTracksByDisc(guarded, 16, { isVinyl: true })).toEqual([]);

    // 64-disc cap clamps 65 to 64 in parseVinylPressing and resolveVinylPressing
    const box65 = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "65", text: "", descriptions: ["LP"] },
    ]);
    expect(box65.discCount).toBe(64);
    expect(box65.discs).toHaveLength(64);
    const override65 = resolveVinylPressing(
      [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }],
      {
        release_id: 99,
        packaging: "boxset",
        discs: Array.from({ length: 65 }, (_, i) => ({
          label: `LP ${i + 1}`,
          finish: "solid",
          base: "#2d5f94",
          secondary: "#72a8db",
        })),
        updated_at: "",
      },
    );
    expect(override65.discCount).toBe(64);

    // 12×CD box set
    const cd12 = parseVinylPressing([
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "CD", qty: "12", text: "", descriptions: [] },
    ]);
    expect(cd12).toMatchObject({
      isVinyl: false,
      discCount: 12,
      shortPkg: "12×CD BOX",
      label: "12×CD Box Set",
    });
    expect(formatDiscCount(cd12)).toBe("12 CDs");
  });

  it("formats compound vinyl captions, per-disc sizes/RPMs, overrides, and label proportions", () => {
    // Format entry helpers
    expect(
      inferFormatEntryVinylSize({ name: "Vinyl", qty: "1", text: null, descriptions: ['10"', "EP"] }),
    ).toBe("10in");
    expect(
      inferFormatEntryRpm({ name: "Vinyl", qty: "1", text: null, descriptions: ['7"'] }, "7in"),
    ).toBe("45");
    expect(
      inferFormatEntryRpm(
        { name: "Vinyl", qty: "1", text: null, descriptions: ["LP", "33 1/3 RPM"] },
        "12in",
      ),
    ).toBe("33");
    expect(
      inferFormatEntryRpm(
        { name: "Vinyl", qty: "1", text: null, descriptions: ['10"', "78 RPM"] },
        "10in",
      ),
    ).toBe("78");
    expect(
      inferFormatEntryRpm(
        { name: "Vinyl", qty: "1", text: null, descriptions: ['12"', "45 RPM"] },
        "12in",
      ),
    ).toBe("45");
    expect(
      inferFormatEntryRpm(
        { name: "Vinyl", qty: "1", text: null, descriptions: ['7"', "33⅓ RPM"] },
        "7in",
      ),
    ).toBe("33");

    // 2LP + 7"
    const twoLpPlus7 = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: "Obsidian Black", descriptions: ["LP", "Album"] },
      { name: "Vinyl", qty: "1", text: "Amber Gold", descriptions: ['7"', "45 RPM", "Single"] },
    ]);
    expect(twoLpPlus7).toMatchObject({ size: "12in", shortPkg: '2LP + 7"', label: '2LP + 7"' });
    expect(hasMixedVinylSizes(twoLpPlus7.discs)).toBe(true);
    expect(twoLpPlus7.discs.map((d) => [d.size, d.rpm])).toEqual([
      ["12in", "33"],
      ["12in", "33"],
      ["7in", "45"],
    ]);
    expect(twoLpPlus7.discs.map((d) => relativeDiscSize(d, twoLpPlus7.size))).toEqual([
      undefined,
      undefined,
      "7in",
    ]);
    expect([0, 1, 2].map((i) => discName(twoLpPlus7, i))).toEqual(["LP 1", "LP 2", '7"']);
    expect([0, 1, 2].map((i) => discOfTotal(twoLpPlus7, i))).toEqual([
      "LP 1 of 2",
      "LP 2 of 2",
      '7"',
    ]);
    expect(allDiscsLabel(twoLpPlus7)).toBe("All 3 Discs");

    // 1LP + 2×7"
    const oneLpPlusTwo7 = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: null, descriptions: ["LP"] },
      { name: "Vinyl", qty: "2", text: null, descriptions: ['7"'] },
    ]);
    expect(oneLpPlusTwo7).toMatchObject({ shortPkg: '1LP + 2×7"', label: '1LP + 2×7"' });
    expect([0, 1, 2].map((i) => discName(oneLpPlusTwo7, i))).toEqual(["LP", '7" 1', '7" 2']);
    expect([0, 1, 2].map((i) => discOfTotal(oneLpPlusTwo7, i))).toEqual([
      "LP",
      '7" 1 of 2',
      '7" 2 of 2',
    ]);

    // 2LP + 10"
    const twoLpPlus10 = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: null, descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: null, descriptions: ['10"', "EP"] },
    ]);
    expect(twoLpPlus10).toMatchObject({ size: "12in", shortPkg: '2LP + 10"', label: '2LP + 10"' });
    expect(relativeDiscSize(twoLpPlus10.discs[2], twoLpPlus10.size)).toBe("10in");

    // 1LP + 10" + 7"
    const triptych = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: "Amber Translucent", descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: "Cobalt Blue", descriptions: ['10"', "EP"] },
      { name: "Vinyl", qty: "1", text: "Crimson Splatter", descriptions: ['7"', "45 RPM"] },
    ]);
    expect(triptych).toMatchObject({
      size: "12in",
      shortPkg: '1LP + 10" + 7"',
      label: '1LP + 10" + 7"',
    });
    expect([0, 1, 2].map((i) => discName(triptych, i))).toEqual(["LP", '10"', '7"']);
    expect(triptych.discs.map((d) => relativeDiscSize(d, triptych.size))).toEqual([
      undefined,
      "10in",
      "7in",
    ]);

    // 10" + 7"
    const tenPlus7 = parseVinylPressing([
      { name: "Vinyl", qty: "1", text: null, descriptions: ['10"'] },
      { name: "Vinyl", qty: "1", text: null, descriptions: ['7"'] },
    ]);
    expect(tenPlus7).toMatchObject({ size: "10in", shortPkg: '10" + 7"', label: '10" + 7"' });
    expect(tenPlus7.discs.map((d) => relativeDiscSize(d, tenPlus7.size))).toEqual([
      undefined,
      "7in",
    ]);

    // 2LP + 7" + CD and 2LP + 7" BOX
    const withCd = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: null, descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: null, descriptions: ['7"', "45 RPM"] },
      { name: "CD", qty: "1", text: null, descriptions: [] },
    ]);
    expect(withCd.shortPkg).toBe('2LP + 7" + CD');
    expect([0, 1, 2, 3].map((i) => discName(withCd, i))).toEqual(["LP 1", "LP 2", '7"', "CD"]);
    expect(relativeDiscSize(withCd.discs[3], withCd.size)).toBeUndefined();

    const boxCompound = parseVinylPressing([
      { name: "Box Set", qty: "1", text: null, descriptions: [] },
      { name: "Vinyl", qty: "2", text: null, descriptions: ["LP"] },
      { name: "Vinyl", qty: "1", text: null, descriptions: ['7"', "45 RPM"] },
    ]);
    expect(boxCompound).toMatchObject({ shortPkg: '2LP + 7" BOX', label: '2LP + 7" Box Set' });

    // Single-size vinyl stays unchanged
    const single2lp = parseVinylPressing([
      { name: "Vinyl", qty: "2", text: null, descriptions: ["LP"] },
    ]);
    expect(hasMixedVinylSizes(single2lp.discs)).toBe(false);
    expect([0, 1].map((i) => discName(single2lp, i))).toEqual(["LP 1", "LP 2"]);
    expect(discOfTotal(single2lp, 0)).toBe("LP 1 of 2");
    expect(allDiscsLabel(single2lp)).toBe("All 2 LPs");

    // Color override preserves per-disc size and RPM (and falls back for extra added discs)
    const overrideFormats: FormatInfo[] = [
      { name: "Vinyl", qty: "2", text: null, descriptions: ["LP", "Album"] },
      { name: "Vinyl", qty: "1", text: null, descriptions: ['7"', "45 RPM", "Single"] },
    ];
    const overridden = resolveVinylPressing(overrideFormats, {
      release_id: 9001,
      packaging: null,
      discs: [
        { label: "Deep Navy", finish: "solid", base: "#1d2d44", secondary: "#3e5c76" },
        { label: "Deep Navy", finish: "solid", base: "#1d2d44", secondary: "#3e5c76" },
        { label: "Signal Gold", finish: "solid", base: "#c9a227", secondary: "#f0d978" },
        { label: "Extra LP", finish: "black", base: "#151619", secondary: "#2a2d33" },
      ],
      updated_at: "2026-12-30T00:00:00Z",
    });
    expect(overridden.discs.map((d) => [d.size, d.rpm])).toEqual([
      ["12in", "33"],
      ["12in", "33"],
      ["7in", "45"],
      ["12in", "33"],
    ]);
    expect(overridden.shortPkg).toBe('3LP + 7" BOX');

    // VinylDiscSvg label proportions, data-disc-size, and RPM stamps
    const disc7 = render(
      createElement(VinylDiscSvg, {
        disc: twoLpPlus7.discs[2],
        uid: "cmp-7in",
        sideLabel: "Side E",
      }),
    );
    const svg7 = disc7.container.querySelector("svg")!;
    expect(svg7.getAttribute("data-disc-size")).toBe("7in");
    expect(svg7.querySelector('circle[r="56"]')).not.toBeNull();
    expect(svg7.querySelector('circle[r="51"]')).not.toBeNull();
    expect(disc7.container.textContent).toContain("SIDE E");
    expect(disc7.container.textContent).toContain('7"');
    expect(disc7.container.textContent).toContain("45 RPM");

    const disc10 = render(
      createElement(VinylDiscSvg, {
        disc: triptych.discs[1],
        uid: "cmp-10in",
        sideLabel: "Side C",
      }),
    );
    const svg10 = disc10.container.querySelector("svg")!;
    expect(svg10.getAttribute("data-disc-size")).toBe("10in");
    expect(svg10.querySelector('circle[r="49"]')).not.toBeNull();
    expect(disc10.container.textContent).toContain('10"');
    expect(disc10.container.textContent).toContain("33⅓ RPM");

    const disc12 = render(
      createElement(VinylDiscSvg, {
        disc: { ...twoLpPlus7.discs[0], rpm: "78" },
        uid: "cmp-12in",
        sideLabel: "Side A",
      }),
    );
    const svg12 = disc12.container.querySelector("svg")!;
    expect(svg12.getAttribute("data-disc-size")).toBe("12in");
    expect(svg12.querySelector('circle[r="44"]')).not.toBeNull();
    expect(svg12.querySelector('circle[r="39"]')).not.toBeNull();
    expect(disc12.container.textContent).toContain("LP");
    expect(disc12.container.textContent).toContain("78 RPM");

    // PressingOverrideEditor shows compound disc names and preserves disc size in preview SVGs
    const editorView = render(
      createElement(PressingOverrideEditor, {
        releaseId: 9001,
        formats: overrideFormats,
        savedOverride: null,
        draftOverride: null,
        onDraftChange: vi.fn(),
        onSaved: vi.fn(),
        onReset: vi.fn(),
        onError: vi.fn(),
      }),
    );
    expect(editorView.getByTestId("pressing-disc-row-2").textContent).toContain('7"');
    expect(
      editorView.getByTestId("pressing-disc-row-2").querySelector("svg")?.getAttribute("data-disc-size"),
    ).toBe("7in");
    expect(editorView.getByLabelText("LP 3 finish")).toBeInTheDocument();
    expect(
      Array.from(editorView.container.querySelectorAll("select")[0].querySelectorAll("option")).map(
        (o) => o.textContent,
      ),
    ).toContain('7" · Side E');
  });

  it("handles single-sided LP media_art suppression, side labels, and A/C + A/B partitioning", () => {
    const twoLp = [{ name: "Vinyl", qty: "2", text: "", descriptions: ["LP"] }];
    const art = {
      labels: ["/f0.jpg", "/b0.jpg", "/f1.jpg", "/b1.jpg"],
      discs: [],
      shells: [],
    };

    const resolved = resolveVinylPressing(
      twoLp,
      {
        release_id: 7,
        packaging: "2lp",
        discs: [
          {
            label: "A",
            finish: "solid",
            base: "#111111",
            secondary: "#222222",
            single_sided: true,
            front_art_mode: "blank",
          },
          {
            label: "B",
            finish: "solid",
            base: "#333333",
            secondary: "#444444",
            single_sided: true,
            back_image: "https://i.discogs.com/etched.jpg",
            back_art_mode: "full",
          },
        ],
        updated_at: "",
      },
      art,
    );
    expect(resolved.discs[0].frontImage).toBeUndefined();
    expect(resolved.discs[0].backImage).toBeUndefined();
    expect(resolved.discs[1].frontImage).toBe("/f1.jpg");
    expect(resolved.discs[1].backImage).toBe("https://i.discogs.com/etched.jpg");

    // backArtMode: "blank" clears even an explicit backImage
    const blankExplicit = resolveVinylPressing(
      [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }],
      {
        release_id: 8,
        packaging: "1lp",
        discs: [
          {
            label: "A",
            finish: "solid",
            base: "#111111",
            secondary: "#222222",
            back_image: "https://i.discogs.com/etched.jpg",
            back_art_mode: "blank",
          },
        ],
        updated_at: "",
      },
      art,
    );
    expect(blankExplicit.discs[0].frontImage).toBe("/f0.jpg");
    expect(blankExplicit.discs[0].backImage).toBeUndefined();

    // Side labels for single-sided discs
    expect(getDiscSideLabels([], 0, true, resolved.discs[0])).toEqual({
      front: "Side A",
      back: "Blank Side",
    });
    expect(getDiscSideLabels([], 1, true, resolved.discs[1])).toEqual({
      front: "Side C",
      back: "Back Art",
    });

    // A/C tracklist on 2x single-sided LPs keeps LP 1 = Side A, LP 2 = Side C
    const acTracks = [
      { position: "A1", title: "One", duration: "2:00", type: "track" },
      { position: "C1", title: "Two", duration: "2:00", type: "track" },
    ];
    const acSides = partitionTracksByDisc(acTracks, 2, { isVinyl: true, discs: resolved.discs });
    expect(acSides.map((g) => g.map((s) => s.side))).toEqual([["Side A"], ["Side C"]]);
    expect(resolveTrackDiscAndSide(acTracks[0], 2, true, acSides)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "Side A",
    });
    expect(resolveTrackDiscAndSide(acTracks[1], 2, true, acSides)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "Side C",
    });

    // A/B tracklist on 2x single-sided LPs maps one side per disc: LP 1 = Side A, LP 2 = Side B
    const abTracks = [
      { position: "A1", title: "One", duration: "2:00", type: "track" },
      { position: "B1", title: "Two", duration: "2:00", type: "track" },
    ];
    const abSides = partitionTracksByDisc(abTracks, 2, { isVinyl: true, discs: resolved.discs });
    expect(abSides.map((g) => g.map((s) => s.side))).toEqual([["Side A"], ["Side B"]]);
    expect(resolveTrackDiscAndSide(abTracks[0], 2, true, abSides)).toEqual({
      discIdx: 0,
      face: "front",
      sideLabel: "Side A",
    });
    expect(resolveTrackDiscAndSide(abTracks[1], 2, true, abSides)).toEqual({
      discIdx: 1,
      face: "front",
      sideLabel: "Side B",
    });
  });

});
