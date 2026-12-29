import { describe, expect, it } from "vitest";
import {
  computeProportionalLoadedPrice,
  convertCurrencyToUsd,
  countMediaTypes,
  extractFormatTags,
  extractMediaTypes,
  formatPct,
  formatUsd,
  pickArtistWebsite,
} from "../lib/format";

describe("format utilities", () => {
  it("formats USD values and percentages", () => {
    expect(formatUsd(6629.22)).toBe("$6,629.22");
    expect(formatUsd(-12.5)).toBe("-$12.50");
    expect(formatUsd(40, true)).toBe("+$40.00");
    expect(formatUsd(null)).toBe("—");
    expect(formatPct(44.8)).toBe("+44.8%");
    expect(formatPct(-5.2)).toBe("-5.2%");
  });

  it("converts currencies using configured FX rates", () => {
    const rates = { USD: 1, CNY: 0.1436, JPY: 0.0068, EUR: 1.08 };
    expect(convertCurrencyToUsd(788, "CNY", rates)).toBe(113.16);
    expect(convertCurrencyToUsd(5500, "JPY", rates)).toBe(37.4);
    expect(convertCurrencyToUsd(29.9, "EUR", rates)).toBe(32.29);
  });

  it("computes proportional shipping distribution and kept copies", () => {
    // Black Screen Records example: 25 / 130 * 25.50 shipping + 25 = 29.90
    expect(computeProportionalLoadedPrice(25, 130, 25.5)).toBe(29.9);
    // Bought 2 copies at 60 total with 10 shipping, kept 1 -> 35.00
    expect(computeProportionalLoadedPrice(60, 60, 10, 1, 2)).toBe(35);
  });

  it("extracts normalized format tags", () => {
    const tags = extractFormatTags([
      { name: "Vinyl", qty: "2", text: "Translucent Gold", descriptions: ["LP", "Limited Edition"] },
    ]);
    expect(tags).toContain("2×LP");
    expect(tags).toContain("Colored Vinyl");
    expect(tags).toContain("Limited Edition");
  });

  it("gates Colored Vinyl and Picture Disc on vinyl while keeping Unofficial on all media", () => {
    const cdTags = extractFormatTags([
      {
        name: "CD",
        qty: "1",
        text: "Clear Tray, Gold Picture Sleeve, Unofficial Release",
        descriptions: ["Album", "Picture Disc"],
      },
    ]);
    expect(cdTags).not.toContain("Colored Vinyl");
    expect(cdTags).not.toContain("Picture Disc");
    expect(cdTags).toContain("Unofficial");

    const cassetteTags = extractFormatTags([
      { name: "Cassette", qty: "1", text: "Blue Shell, Unofficial", descriptions: [] },
    ]);
    expect(cassetteTags).not.toContain("Colored Vinyl");
    expect(cassetteTags).toContain("Unofficial");
  });

  it("extracts physical media, skipping box set wrappers, and counts them vinyl first", () => {
    expect(extractMediaTypes([{ name: "Vinyl", qty: "2", text: "", descriptions: ["LP"] }])).toEqual([
      "Vinyl",
    ]);
    const box = [
      { name: "Box Set", qty: "1", text: "", descriptions: [] },
      { name: "CD", qty: "1", text: "", descriptions: [] },
      { name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] },
      { name: "DVD", qty: "1", text: "", descriptions: [] },
    ];
    expect(extractMediaTypes(box)).toEqual(["CD", "Vinyl", "DVD"]);
    expect(extractMediaTypes([{ name: "8-Track Cartridge", qty: "1", text: "", descriptions: [] }])).toEqual([
      "8-Track Cartridge",
    ]);
    expect(extractMediaTypes([{ name: "All Media", qty: "1", text: "", descriptions: [] }])).toEqual([
      "Other",
    ]);

    const cd = { formats: [{ name: "CDr", qty: "1", text: "", descriptions: [] }] };
    const lp = { formats: [{ name: "Vinyl", qty: "1", text: "", descriptions: [] }] };
    expect(countMediaTypes([cd, cd, { formats: box }, lp])).toEqual([
      ["Vinyl", 2],
      ["CD", 3],
      ["DVD", 1],
    ]);
  });

  it("picks the first credited artist with a safe official website", () => {
    const websites = {
      "Velvet Harbor": "http://www.velvetharbor.co.uk/",
      "Mira Vale": "https://www.miravale.net/",
      "Various Artists": "https://various.example/",
      Evil: "javascript:alert(1)",
    };
    expect(pickArtistWebsite(["Elin Marsh", "Mira Vale", "Velvet Harbor"], websites)).toEqual({
      artist: "Mira Vale",
      url: "https://www.miravale.net/",
    });
    expect(pickArtistWebsite(["velvet harbor"], websites)?.url).toBe(
      "http://www.velvetharbor.co.uk/",
    );
    expect(pickArtistWebsite(["Various Artists"], websites)).toBeNull();
    expect(pickArtistWebsite(["Evil"], websites)).toBeNull();
    expect(pickArtistWebsite(["Mira Vale"], undefined)).toBeNull();
  });
});
