import { describe, expect, it } from "vitest";
import {
  computeProportionalLoadedPrice,
  convertCurrencyToUsd,
  extractFormatTags,
  formatPct,
  formatUsd,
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
});
