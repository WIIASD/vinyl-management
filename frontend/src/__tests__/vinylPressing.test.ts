import { describe, expect, it } from "vitest";
import {
  computeDiscLayout,
  parseVinylPressing,
  partitionTracksByDisc,
  PKG_PHYSICS,
} from "../lib/vinylPressing";

describe("vinylPressing", () => {
  it("parses default 1LP classic black vinyl", () => {
    const res = parseVinylPressing([{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }]);
    expect(res.packaging).toBe("1lp");
    expect(res.shortPkg).toBe("1LP");
    expect(res.discCount).toBe(1);
    expect(res.discs[0].finish).toBe("black");
    expect(res.discs[0].label).toBe("Classic Black");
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
    expect(gg.discs.every((d) => d.finish === "swirl")).toBe(true);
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
    expect(frieren.discs[0].label).toContain("Emerald Green");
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
});
