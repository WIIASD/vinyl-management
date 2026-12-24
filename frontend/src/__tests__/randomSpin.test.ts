import { describe, expect, it } from "vitest";
import {
  buildShowcaseShareUrl,
  pickRandomReleaseId,
  rememberRandomPick,
} from "../lib/randomSpin";

describe("randomSpin", () => {
  it("returns null for empty list and single element for length 1", () => {
    expect(pickRandomReleaseId([], [])).toBeNull();
    expect(pickRandomReleaseId([42], [42])).toBe(42);
    expect(pickRandomReleaseId([42], [42], { excludeId: 42 })).toBe(42);
  });

  it("excludes the current release when multiple ids exist", () => {
    expect(pickRandomReleaseId([10, 20], [], { excludeId: 10, rng: () => 0 })).toBe(20);
    expect(pickRandomReleaseId([10, 20], [20], { excludeId: 10, rng: () => 0.99 })).toBe(20);
  });

  it("avoids recent picks up to the sliding window and falls back when exhausted", () => {
    const ids = [1, 2, 3, 4, 5, 6, 7];
    const picked = pickRandomReleaseId(ids, [1, 2, 3, 4, 5], { rng: () => 0 });
    expect(picked).toBe(6);

    const smallPool = [1, 2, 3];
    // Window is min(5, 3 - 1) = 2 -> excludes 2 and 3
    expect(pickRandomReleaseId(smallPool, [1, 2, 3], { rng: () => 0 })).toBe(1);

    // Recent history excludes only the last min(5, eligible.length - 1) ids
    expect(pickRandomReleaseId([1, 2], [1, 2], { rng: () => 0.9 })).toBe(1);
    expect(pickRandomReleaseId([1, 2, 3], [1, 2, 3, 4], { rng: () => 0.99 })).toBe(2);
  });

  it("deduplicates input ids and clamps out-of-range rng values", () => {
    expect(pickRandomReleaseId([5, 5, 6], [], { rng: () => 1.5 })).toBe(6);
    expect(pickRandomReleaseId([5, 6], [], { rng: () => -0.5 })).toBe(5);
    expect(pickRandomReleaseId([5, 6], [], { rng: () => Number.NaN })).toBe(5);
  });

  it("tracks recent picks up to maxHistory and moves repeats to the end", () => {
    expect(rememberRandomPick([1, 2, 3], 4, 4)).toEqual([1, 2, 3, 4]);
    expect(rememberRandomPick([1, 2, 3, 4], 2, 4)).toEqual([1, 3, 4, 2]);
    expect(rememberRandomPick([1, 2, 3, 4], 5, 3)).toEqual([3, 4, 5]);
    expect(rememberRandomPick([1, 2], 3, 0)).toEqual([]);
  });

  it("builds subpath-safe showcase share URLs", () => {
    expect(
      buildShowcaseShareUrl(301, { origin: "https://showcase.example.com", pathname: "/" }),
    ).toBe("https://showcase.example.com/release/301/");
    expect(
      buildShowcaseShareUrl(301, {
        origin: "https://showcase.example.com",
        pathname: "/index.html",
      }),
    ).toBe("https://showcase.example.com/release/301/");
    expect(
      buildShowcaseShareUrl(301, {
        origin: "https://showcase.example.com",
        pathname: "/vinyl",
      }),
    ).toBe("https://showcase.example.com/vinyl/release/301/");
    expect(
      buildShowcaseShareUrl(301, {
        origin: "https://showcase.example.com",
        pathname: "/vinyl/",
      }),
    ).toBe("https://showcase.example.com/vinyl/release/301/");
    expect(
      buildShowcaseShareUrl(301, {
        origin: "https://showcase.example.com",
        pathname: "/vinyl/index.html",
      }),
    ).toBe("https://showcase.example.com/vinyl/release/301/");
    expect(
      buildShowcaseShareUrl(301, {
        origin: "https://showcase.example.com",
        pathname: "/vinyl/release/99/",
      }),
    ).toBe("https://showcase.example.com/vinyl/release/301/");
    expect(
      buildShowcaseShareUrl(301, {
        origin: "https://showcase.example.com",
        pathname: "/release/99/index.html",
      }),
    ).toBe("https://showcase.example.com/release/301/");
  });
});
