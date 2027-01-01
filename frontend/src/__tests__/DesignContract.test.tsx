// @ts-expect-error Vitest runs in Node without @types/node in frontend tsconfig
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
// @ts-expect-error Vitest runs in Node without @types/node in frontend tsconfig
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

function walkSourceFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results.sort();
}

/**
 * Strip JS/TS single-line and block comments while preserving string/template literals
 * and newline positions so line numbers stay accurate.
 */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let quote: '"' | "'" | "`" | null = null;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < src.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }

    if (ch === "/" && next === "/" && (i === 0 || /\s/.test(src[i - 1]))) {
      while (i < src.length && src[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function resolveRelativeModule(fromFile: string, specifier: string): string | null {
  const clean = specifier.split(/[?#]/)[0];
  if (!clean.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), clean);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
    join(base, "index.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function extractRuntimeRelativeImports(source: string): string[] {
  const code = stripComments(source);
  const specifiers: string[] = [];

  // 1. Static import/export ... from "..." (statement-bounded, never crossing `;` or `=`)
  const fromRe = /(?:^|[;\n])\s*(import|export)\s+(?!["'])([^;=]*?)\bfrom\s*["'](\.[^"']+)["']/g;
  for (const match of code.matchAll(fromRe)) {
    const clause = match[2].trim();
    const spec = match[3];
    if (/^type\b/.test(clause)) continue;

    // Pure named-only import/export like `import { type A, type B } from "..."`
    const namedOnly = clause.match(/^\{([\s\S]*)\}$/);
    if (namedOnly) {
      const items = namedOnly[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length > 0 && items.every((item) => /^type\s+/.test(item))) {
        continue;
      }
    }
    specifiers.push(spec);
  }

  // 2. Side-effect imports: `import "./index.css"`
  for (const match of code.matchAll(/(?:^|[;\n])\s*import\s*["'](\.[^"']+)["']/g)) {
    specifiers.push(match[1]);
  }

  // 3. Dynamic imports: `import("./components/ShowcaseDnaView")`
  for (const match of code.matchAll(/\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g)) {
    specifiers.push(match[1]);
  }

  // 4. Worker / asset URLs: `new URL("./worker.ts", import.meta.url)`
  for (const match of code.matchAll(
    /new\s+URL\(\s*["'](\.[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,
  )) {
    specifiers.push(match[1]);
  }

  return specifiers;
}

function collectTransitiveRuntimeImports(entryFile: string): Set<string> {
  const visited = new Set<string>();
  const queue = [resolve(entryFile)];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    if (!/\.(?:ts|tsx|js|jsx)$/.test(current)) continue;
    const src = readFileSync(current, "utf8");
    for (const spec of extractRuntimeRelativeImports(src)) {
      const target = resolveRelativeModule(current, spec);
      if (target && !visited.has(target)) {
        queue.push(target);
      }
    }
  }

  return new Set(Array.from(visited, (file) => relative(resolve("src"), file).replace(/\\/g, "/")));
}

function extractZIndexTokens(text: string): number[] {
  const values: number[] = [];
  // Never use \b after `]` because `]` is a non-word character.
  const re = /(?:^|[\s"'`:{(!])z-(?:\[(\d+)\]|(\d+))(?=$|[\s"'`,})!])/g;
  for (const match of text.matchAll(re)) {
    values.push(Number(match[1] ?? match[2]));
  }
  return values;
}

function readSingleZ(filePath: string, matcher: RegExp): number {
  const src = readFileSync(filePath, "utf8");
  const match = src.match(matcher);
  expect(match, `Expected ${matcher} in ${filePath}`).not.toBeNull();
  const z = Number(match![1] ?? match![2]);
  expect(Number.isFinite(z), `Expected finite z-index in ${filePath}`).toBe(true);
  return z;
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(raw: string): Rgba {
  const trimmed = raw.trim();
  const hex = trimmed.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgba = trimmed.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i,
  );
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  throw new Error(`Unsupported color token: ${raw}`);
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const outA = fg.a + bg.a * (1 - fg.a);
  if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outA,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outA,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outA,
    a: outA,
  };
}

/** CSS Colors 4 premultiplied-alpha linear interpolation between two RGBA stops. */
function interpolatePremultiplied(a: Rgba, b: Rgba, t: number): Rgba {
  const clamped = Math.max(0, Math.min(1, t));
  const outA = a.a + (b.a - a.a) * clamped;
  if (outA <= 1e-9) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (a.r * a.a + (b.r * b.a - a.r * a.a) * clamped) / outA,
    g: (a.g * a.a + (b.g * b.a - a.g * a.a) * clamped) / outA,
    b: (a.b * a.a + (b.b * b.a - a.b * a.a) * clamped) / outA,
    a: outA,
  };
}

function relativeLuminance(c: Rgba): number {
  const lin = (channel: number) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseCssCustomProps(block: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    props[match[1]] = match[2].trim();
  }
  return props;
}

describe("DESIGN.md contract guardrails", () => {
  it("enforces the Static Showcase transitive runtime import-graph boundary (DESIGN.md §9)", () => {
    const graph = collectTransitiveRuntimeImports("src/showcaseMain.tsx");

    expect(graph.size).toBeGreaterThanOrEqual(40);
    expect(graph.has("ShowcaseApp.tsx")).toBe(true);
    expect(graph.has("components/ShowcaseReleaseDetail.tsx")).toBe(true);
    // Proves dynamic import() edges are followed
    expect(graph.has("components/ShowcaseDnaView.tsx")).toBe(true);

    const forbidden = Array.from(graph).filter(
      (file) => /^lib\/api(?:\.|$)/.test(file) || /^lib\/sandbox(?:\.|$)/.test(file),
    );
    expect(forbidden).toEqual([]);

    // Also verify every explicitly listed shared module in DESIGN.md §9 stays isolated from api.ts/sandbox.ts
    const sharedSafeModules = [
      "src/components/TracklistView.tsx",
      "src/components/FloatingVinylPuck.tsx",
      "src/lib/useTrackPreviewAudio.ts",
      "src/lib/randomSpin.ts",
      "src/ShowcaseApp.tsx",
      "src/components/ShowcaseReleaseDetail.tsx",
    ];
    for (const mod of sharedSafeModules) {
      const reachable = collectTransitiveRuntimeImports(mod);
      expect(reachable.has("lib/api.ts"), `${mod} must not import lib/api.ts`).toBe(false);
      expect(reachable.has("lib/sandbox.ts"), `${mod} must not import lib/sandbox.ts`).toBe(false);
    }
  });

  it("enforces the Central Z-Index Scale & stacking-order invariants (DESIGN.md §4)", () => {
    const CANONICAL_Z_SCALE = [
      0, 1, 15, 16, 18, 20, 26, 30, 31, 32, 40, 46, 50, 55, 56, 58, 60, 65, 70, 120, 160, 200,
    ];
    const designDocPath = "../DESIGN.md";
    const documentedZ = new Set<number>();

    if (existsSync(designDocPath)) {
      const designDoc = readFileSync(designDocPath, "utf8");
      const sectionMatch = designDoc.match(/## 4\. Central Z-Index Scale([\s\S]*?)## 5\./);
      expect(sectionMatch).not.toBeNull();
      for (const row of sectionMatch![1].matchAll(/^\|\s*`(\d+)`\s*\|/gm)) {
        documentedZ.add(Number(row[1]));
      }
      expect(Array.from(documentedZ).sort((a, b) => a - b)).toEqual(CANONICAL_Z_SCALE);
    } else {
      // Only allow fallback inside isolated container builds (Dockerfile `WORKDIR /frontend`
      // where `.dockerignore` excludes `*.md`). Deleting DESIGN.md in a repo checkout must fail.
      expect(
        existsSync("../backend") || existsSync("../.git"),
        "Expected ../DESIGN.md to exist in a repository checkout",
      ).toBe(false);
      for (const z of CANONICAL_Z_SCALE) documentedZ.add(z);
    }
    expect(documentedZ.size).toBeGreaterThanOrEqual(15);

    const files = walkSourceFiles("src", [".tsx"]);
    const undocumentedViewportZ: string[] = [];
    let fixedZChecks = 0;

    for (const file of files) {
      const rel = relative("src", file).replace(/\\/g, "/");
      const lines = stripComments(readFileSync(file, "utf8")).split("\n");

      lines.forEach((line, idx) => {
        // Check unconditional viewport `fixed` layers (skipping responsive inner `lg:fixed`)
        if (/(?:^|[\s"'`{])fixed(?=$|[\s"'`}])/.test(line)) {
          const zs = extractZIndexTokens(line);
          for (const z of zs) {
            fixedZChecks += 1;
            if (!documentedZ.has(z)) {
              undocumentedViewportZ.push(`${rel}:${idx + 1} fixed z=${z}`);
            }
          }
        }

        // Check explicit zIndexClass defaults/props (`zIndexClass = "z-[65]"` or `zIndexClass="z-[60]"`)
        for (const propMatch of line.matchAll(
          /\bzIndexClass\s*=\s*(?:\{\s*)?["'](z-(?:\[\d+\]|\d+))["']/g,
        )) {
          for (const z of extractZIndexTokens(propMatch[1])) {
            fixedZChecks += 1;
            if (!documentedZ.has(z)) {
              undocumentedViewportZ.push(`${rel}:${idx + 1} zIndexClass=${z}`);
            }
          }
        }
      });
    }

    expect(fixedZChecks).toBeGreaterThanOrEqual(18);
    expect(undocumentedViewportZ).toEqual([]);

    // Check global z-index rules (>= 15) in src/index.css against DESIGN.md §4
    const css = readFileSync("src/index.css", "utf8");
    const undocumentedCssZ: string[] = [];
    let cssGlobalZChecks = 0;
    for (const match of css.matchAll(/z-index:\s*(\d+)\s*;/g)) {
      const z = Number(match[1]);
      if (z >= 15) {
        cssGlobalZChecks += 1;
        if (!documentedZ.has(z)) {
          undocumentedCssZ.push(`src/index.css z-index: ${z}`);
        }
      }
    }
    expect(cssGlobalZChecks).toBeGreaterThanOrEqual(5);
    expect(undocumentedCssZ).toEqual([]);

    // Locate detail-backdrop-slot & layout-overlay-scroll across src/ (resilient to shell extraction)
    const findTestIdZ = (testId: string): number => {
      for (const file of files) {
        const src = readFileSync(file, "utf8");
        const blockMatch = src.match(
          new RegExp(`data-testid="${testId}"[\\s\\S]{0,400}?className=[\\s\\S]{0,300}?z-(?:\\[(\\d+)\\]|(\\d+))`),
        );
        if (blockMatch) return Number(blockMatch[1] ?? blockMatch[2]);
      }
      throw new Error(`Could not find z-index for data-testid="${testId}"`);
    };

    const backToTop = readSingleZ(
      "src/components/Layout.tsx",
      /back-to-top-btn[^"`']*?z-(?:\[(\d+)\]|(\d+))/,
    );
    const detailBackdropSlot = findTestIdZ("detail-backdrop-slot");
    const overlayScroll = findTestIdZ("layout-overlay-scroll");
    const interactHint = readSingleZ(
      "src/components/VinylStage.tsx",
      /vinyl-interact-hint[^"`']*?z-(?:\[(\d+)\]|(\d+))/,
    );
    const header = findTestIdZ("layout-header-shell");
    const puckDropTarget = readSingleZ(
      "src/components/FloatingVinylPuck.tsx",
      /floating-puck-drop-target[\s\S]{0,350}?fixed\s+z-(?:\[(\d+)\]|(\d+))/,
    );
    const puckContainer = readSingleZ(
      "src/components/FloatingVinylPuck.tsx",
      /pointer-events-none\s+fixed\s+inset-0\s+z-(?:\[(\d+)\]|(\d+))/,
    );
    const pressingStudioDrawer = readSingleZ(
      "src/components/PressingStudioDrawer.tsx",
      /fixed\s+inset-0\s+z-(?:\[(\d+)\]|(\d+))/,
    );
    const wantlistDrawer = readSingleZ(
      "src/components/WantlistDrawer.tsx",
      /(?:fixed\s+inset-0\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const studioFloatingPanel = readSingleZ(
      "src/components/StudioFloatingPanel.tsx",
      /zIndexClass\s*=\s*["']z-(?:\[(\d+)\]|(\d+))["']/,
    );
    const studioFloatingCentered = readSingleZ(
      "src/components/StudioFloatingPanel.tsx",
      /zIndexClass\s*===\s*["']z-(?:\[(\d+)\]|(\d+))["']/,
    );
    const releasePickerModal = readSingleZ(
      "src/components/ReleasePickerModal.tsx",
      /(?:fixed\s+inset-0\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const seriesManagerModal = readSingleZ(
      "src/components/SeriesManagerModal.tsx",
      /(?:fixed\s+inset-0\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const sandboxDrawer = readSingleZ(
      "src/components/SandboxDrawer.tsx",
      /fixed\s+inset-0\s+z-(?:\[(\d+)\]|(\d+))/,
    );
    const coverAuditModal = readSingleZ(
      "src/components/CoverAuditModal.tsx",
      /(?:fixed\s+inset-0\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const mediaArtCropModal = readSingleZ(
      "src/components/MediaArtCircleCropModal.tsx",
      /(?:fixed\s+inset-0\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const mediaArtLightbox = readSingleZ(
      "src/components/MediaArtReviewLightbox.tsx",
      /(?:fixed\s+inset-0\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const coverPickerModal = readSingleZ(
      "src/components/CoverPickerModal.tsx",
      /(?:fixed\s+inset-0\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const restockToast = readSingleZ(
      "src/App.tsx",
      /restock-toast-stack[\s\S]{0,200}?z-(?:\[(\d+)\]|(\d+))/,
    );
    const confirmDialog = readSingleZ(
      "src/components/ConfirmDialog.tsx",
      /zIndexClass\s*=\s*["']z-(?:\[(\d+)\]|(\d+))["']/,
    );
    const newVersionBanner = readSingleZ(
      "src/components/NewVersionBanner.tsx",
      /new-version-banner[\s\S]{0,250}?z-(?:\[(\d+)\]|(\d+))/,
    );
    const roomLightMenu = readSingleZ(
      "src/components/RoomLightControl.tsx",
      /(?:fixed\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const discogsLinksMenu = readSingleZ(
      "src/components/DiscogsLinksMenu.tsx",
      /(?:fixed\s+|zIndexClass\s*=\s*["'])z-(?:\[(\d+)\]|(\d+))/,
    );
    const flipClone = readSingleZ(
      "src/index.css",
      /\.flip-clone\s*\{[^}]*z-index:\s*(\d+)/,
    );
    const dragPortal = readSingleZ(
      "src/index.css",
      /\.vinyl-drag-portal\s*\{[^}]*z-index:\s*(\d+)/,
    );

    const orderedChain: Array<[string, number]> = [
      ["backToTop", backToTop],
      ["detailBackdropSlot", detailBackdropSlot],
      ["overlayScroll", overlayScroll],
      ["interactHint", interactHint],
      ["header", header],
      ["puckDropTarget", puckDropTarget],
      ["puckContainer", puckContainer],
      ["pressingStudioDrawer", pressingStudioDrawer],
      ["studioFloatingPanel", studioFloatingPanel],
      ["releasePickerModal", releasePickerModal],
      ["coverAuditModal", coverAuditModal],
      ["mediaArtLightbox", mediaArtLightbox],
      ["coverPickerModal", coverPickerModal],
      ["restockToast", restockToast],
      ["confirmDialog", confirmDialog],
      ["newVersionBanner", newVersionBanner],
      ["roomLightMenu", roomLightMenu],
      ["flipClone", flipClone],
      ["dragPortal", dragPortal],
    ];

    for (let i = 1; i < orderedChain.length; i += 1) {
      const [prevName, prevVal] = orderedChain[i - 1];
      const [currName, currVal] = orderedChain[i];
      expect(
        currVal,
        `Expected ${currName} (${currVal}) > ${prevName} (${prevVal})`,
      ).toBeGreaterThan(prevVal);
    }

    expect(wantlistDrawer).toBe(pressingStudioDrawer);
    expect(seriesManagerModal).toBe(releasePickerModal);
    expect(sandboxDrawer).toBe(releasePickerModal);
    expect(mediaArtCropModal).toBe(coverAuditModal);
    expect(discogsLinksMenu).toBe(roomLightMenu);
    expect(studioFloatingCentered).toBeLessThan(confirmDialog);
  });

  it("enforces the Crisp Corner Scale across non-test TSX files (DESIGN.md §1)", () => {
    const files = walkSourceFiles("src", [".tsx"]);
    const bannedSoftRe =
      /(?:^|[\s"'`:{(!])(rounded(?:-[trblxyse]+)?-(?:sm|md|lg|xl|2xl|3xl))(?=$|[\s"'`,})!])/g;
    const arbitraryPxRe =
      /(?:^|[\s"'`:{(!])(rounded(?:-[trblxyse]+)?-\[(\d+(?:\.\d+)?)px\])(?=$|[\s"'`,})!])/g;
    const bareRoundedInClassRe =
      /\b(?:className\s*=\s*(?:"[^"]*"|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})|(?:const|let)\s+\w*(?:Cls|Class)\w*\s*=\s*(?:"[^"]*"|'[^']*'|`(?:[^`\\]|\\.)*`))/g;
    const bareTokenRe = /(?:^|[\s"'`:{(!])(rounded)(?=$|[\s"'`,})!])/;
    const extractStringSegments = (expr: string): string[] => {
      const segments: string[] = [];
      let i = 0;
      while (i < expr.length) {
        const ch = expr[i];
        if (ch === '"' || ch === "'") {
          const q = ch;
          let buf = "";
          i += 1;
          while (i < expr.length && expr[i] !== q) {
            if (expr[i] === "\\" && i + 1 < expr.length) {
              buf += expr[i + 1];
              i += 2;
              continue;
            }
            buf += expr[i];
            i += 1;
          }
          segments.push(buf);
          i += 1;
          continue;
        }
        if (ch === "`") {
          let buf = "";
          i += 1;
          while (i < expr.length && expr[i] !== "`") {
            if (expr[i] === "\\" && i + 1 < expr.length) {
              buf += expr[i + 1];
              i += 2;
              continue;
            }
            if (expr[i] === "$" && expr[i + 1] === "{") {
              segments.push(buf);
              buf = "";
              i += 2;
              let depth = 1;
              let inner = "";
              while (i < expr.length && depth > 0) {
                if (expr[i] === "{") depth += 1;
                else if (expr[i] === "}") {
                  depth -= 1;
                  if (depth === 0) break;
                }
                inner += expr[i];
                i += 1;
              }
              segments.push(...extractStringSegments(inner));
              i += 1;
              continue;
            }
            buf += expr[i];
            i += 1;
          }
          segments.push(buf);
          i += 1;
          continue;
        }
        i += 1;
      }
      return segments;
    };

    // Single intentional circular-puck vertical volume pill capsule
    const arbitraryAllowlist = new Set(["components/FloatingVinylPuck.tsx:rounded-[18px]"]);

    const violations: string[] = [];
    let arbitraryRadiiScanned = 0;

    for (const file of files) {
      const rel = relative("src", file).replace(/\\/g, "/");
      const code = stripComments(readFileSync(file, "utf8"));
      const lines = code.split("\n");

      lines.forEach((line, idx) => {
        for (const match of line.matchAll(bannedSoftRe)) {
          violations.push(`${rel}:${idx + 1} banned soft radius ${match[1]}`);
        }
        for (const match of line.matchAll(arbitraryPxRe)) {
          arbitraryRadiiScanned += 1;
          const token = match[1];
          const px = Number(match[2]);
          if (px > 4 && !arbitraryAllowlist.has(`${rel}:${token}`)) {
            violations.push(`${rel}:${idx + 1} oversized arbitrary radius ${token} (> 4px)`);
          }
        }
      });

      for (const attrMatch of code.matchAll(bareRoundedInClassRe)) {
        const snippet = attrMatch[0];
        if (extractStringSegments(snippet).some((seg) => bareTokenRe.test(seg))) {
          const lineNo = code.slice(0, attrMatch.index ?? 0).split("\n").length;
          violations.push(`${rel}:${lineNo} bare Tailwind 'rounded' (use rounded-[2px] or rounded-[3px])`);
        }
      }
    }

    expect(arbitraryRadiiScanned).toBeGreaterThanOrEqual(50);
    expect(violations).toEqual([]);
  });

  it("enforces HTML entry-point parity, Google Fonts, Tailwind content, and no-flash room lighting (DESIGN.md §1 & §2)", () => {
    const indexHtml = readFileSync("index.html", "utf8");
    const showcaseHtml = readFileSync("showcase.html", "utf8");
    const tailwindConfig = readFileSync("tailwind.config.js", "utf8");
    const mainTsx = readFileSync("src/main.tsx", "utf8");
    const showcaseMainTsx = readFileSync("src/showcaseMain.tsx", "utf8");

    expect(indexHtml).toContain('<meta name="theme-color" content="#171411" />');
    expect(showcaseHtml).toContain('<meta name="theme-color" content="#171411" />');

    const fontLinkRe = /href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]+)"/;
    const indexFonts = indexHtml.match(fontLinkRe)?.[1];
    const showcaseFonts = showcaseHtml.match(fontLinkRe)?.[1];
    expect(indexFonts).toBeDefined();
    expect(showcaseFonts).toBe(indexFonts);

    for (const family of ["Inter", "JetBrains+Mono", "Newsreader", "Noto+Serif+JP", "Noto+Serif+SC"]) {
      expect(indexFonts).toContain(`family=${family}`);
    }

    // Normalizing the single module entry script line must make both HTML shells identical
    const normalizeEntry = (html: string) =>
      html.replace(
        /<script type="module" src="\/src\/(?:main|showcaseMain)\.tsx"><\/script>/,
        '<script type="module" src="/src/__ENTRY__.tsx"></script>',
      );
    expect(normalizeEntry(showcaseHtml)).toBe(normalizeEntry(indexHtml));

    expect(tailwindConfig).toContain('"./index.html"');
    expect(tailwindConfig).toContain('"./showcase.html"');

    for (const [label, src] of [
      ["src/main.tsx", mainTsx],
      ["src/showcaseMain.tsx", showcaseMainTsx],
    ]) {
      const startIdx = src.indexOf("startRoomLighting()");
      const renderIdx = src.indexOf("createRoot(");
      expect(startIdx, `${label} must call startRoomLighting()`).toBeGreaterThan(-1);
      expect(renderIdx, `${label} must call createRoot()`).toBeGreaterThan(startIdx);
    }
  });

  it("enforces Tailwind v3 opacity-modifier hygiene and bans var(...) + /opacity utilities", () => {
    const validOpacities = new Set<string>();
    for (let step = 0; step <= 100; step += 5) {
      validOpacities.add(String(step));
    }

    // Include any custom opacity keys if theme.extend.opacity is ever added to tailwind.config.js
    const twConfig = readFileSync("tailwind.config.js", "utf8");
    const customOpacityBlock = twConfig.match(/opacity\s*:\s*\{([^}]*)\}/);
    if (customOpacityBlock) {
      for (const m of customOpacityBlock[1].matchAll(/["']?(\d+)["']?\s*:/g)) {
        validOpacities.add(m[1]);
      }
    }

    const fontSizeKeywords = new Set([
      "xs",
      "sm",
      "base",
      "lg",
      "xl",
      "2xl",
      "3xl",
      "4xl",
      "5xl",
      "6xl",
      "7xl",
      "8xl",
      "9xl",
    ]);

    const colorUtilityWithOpacityRe =
      /(?:^|[\s"'`:{(!])((bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|shadow|from|via|to|fill|stroke|divide|outline|accent|caret|decoration|placeholder)-(\[[^\]]+\]|[a-zA-Z0-9_-]+))\/(\[[^\]]+\]|\d+)(?=$|[\s"'`,})!])/g;

    const files = [...walkSourceFiles("src", [".tsx"]), "index.html", "showcase.html"];
    const violations: string[] = [];
    let scannedCount = 0;

    for (const file of files) {
      const rel = file.startsWith("src") ? relative("src", file).replace(/\\/g, "/") : file;
      const raw: string = readFileSync(file, "utf8");
      const code = file.endsWith(".html") ? raw : stripComments(raw);
      const lines = code.split("\n");

      lines.forEach((line, idx) => {
        for (const match of line.matchAll(colorUtilityWithOpacityRe)) {
          const fullUtility = `${match[1]}/${match[4]}`;
          const prefix = match[2];
          const colorToken = match[3];
          const opacityToken = match[4];

          // Exclude Tailwind font-size/line-height shorthands like `text-xs/5` or `text-[13px]/5`
          if (
            prefix === "text" &&
            (fontSizeKeywords.has(colorToken) ||
              /^\[(?:\d|\.)[^\]]*(?:px|rem|em|vw|vh|ch|%)/.test(colorToken))
          ) {
            continue;
          }

          scannedCount += 1;

          if (colorToken.includes("var(")) {
            violations.push(
              `${rel}:${idx + 1} ${fullUtility} (Tailwind v3 drops /opacity on var(...) colors; use color-mix)`,
            );
            continue;
          }

          if (!opacityToken.startsWith("[") && !validOpacities.has(opacityToken)) {
            violations.push(
              `${rel}:${idx + 1} ${fullUtility} (/${opacityToken} is not in Tailwind v3's 0..100 step-5 scale)`,
            );
          }
        }
      });
    }

    expect(scannedCount).toBeGreaterThanOrEqual(100);
    expect(violations).toEqual([]);
  });

  it("verifies Room-Lighting WCAG 2.1 contrast floors across all 4 palettes (DESIGN.md §1)", () => {
    const css = readFileSync("src/index.css", "utf8");

    // Combine all plain `:root { ... }` blocks for base tokens and Evening lighting defaults
    const rootBlocks = Array.from(
      css.matchAll(/^:root\s*\{([\s\S]*?)^\}/gm),
      (m: RegExpMatchArray) => m[1],
    ).join("\n");
    const baseProps = parseCssCustomProps(rootBlocks);

    const bg = parseColor(baseProps["--bg"]);
    const ink = parseColor(baseProps["--ink"]);
    const dim = parseColor(baseProps["--dim"]);

    const palettes: Record<"evening" | "morning" | "afternoon" | "night", Record<string, string>> = {
      evening: { ...baseProps },
      morning: { ...baseProps },
      afternoon: { ...baseProps },
      night: { ...baseProps },
    };

    for (const id of ["morning", "afternoon", "night"] as const) {
      const match = css.match(
        new RegExp(`:root\\[data-room-light="${id}"\\]\\s*\\{([\\s\\S]*?)^\\}`, "m"),
      );
      expect(match, `Missing :root[data-room-light="${id}"] block in src/index.css`).not.toBeNull();
      Object.assign(palettes[id], parseCssCustomProps(match![1]));
    }

    // Header text sits around y = 4.5% (~40px in a 900px viewport, center of the 72-84px header), x = 50% beneath:
    // radial-gradient(ellipse var(--room-wash-w) var(--room-wash-h) at 50% -8%, var(--room-wash) 0%, var(--room-wash-falloff) 44%, transparent 74%)
    const headerSampleY = 4.5;
    const gradientCenterY = -8;
    const transparent: Rgba = { r: 0, g: 0, b: 0, a: 0 };

    const headerRatios: Record<string, { dim: number; ink: number }> = {};

    for (const id of ["morning", "afternoon", "evening", "night"] as const) {
      const p = palettes[id];
      const tint = parseColor(p["--room-tint"]);
      const wash = parseColor(p["--room-wash"]);
      const falloff = parseColor(p["--room-wash-falloff"]);
      const washH = parseFloat(p["--room-wash-h"]);
      expect(Number.isFinite(washH) && washH > 0, `Invalid --room-wash-h for ${id}`).toBe(true);

      // 1. Flat room canvas (`--room-tint` over `--bg`)
      const flatSurface = compositeOver(tint, bg);
      expect(
        contrastRatio(dim, flatSurface),
        `${id} flat room --dim contrast`,
      ).toBeGreaterThanOrEqual(3.3);
      expect(
        contrastRatio(ink, flatSurface),
        `${id} flat room --ink contrast`,
      ).toBeGreaterThanOrEqual(14.3);

      // 2. Behind header text (`x = 50%, y = 4.5%`)
      const radiusRatio = (headerSampleY - gradientCenterY) / washH;
      let washSample: Rgba;
      if (radiusRatio <= 0.44) {
        washSample = interpolatePremultiplied(wash, falloff, radiusRatio / 0.44);
      } else if (radiusRatio <= 0.74) {
        washSample = interpolatePremultiplied(falloff, transparent, (radiusRatio - 0.44) / 0.3);
      } else {
        washSample = transparent;
      }

      const headerSurface = compositeOver(washSample, flatSurface);
      const dimContrast = contrastRatio(dim, headerSurface);
      const inkContrast = contrastRatio(ink, headerSurface);
      headerRatios[id] = { dim: dimContrast, ink: inkContrast };

      expect(dimContrast, `${id} header --dim contrast`).toBeGreaterThanOrEqual(3.1);
      expect(inkContrast, `${id} header --ink contrast`).toBeGreaterThanOrEqual(13.29);
    }

    // DESIGN.md §1: Late Night raises both contrast ratios above Evening
    expect(headerRatios.night.dim).toBeGreaterThan(headerRatios.evening.dim);
    expect(headerRatios.night.ink).toBeGreaterThan(headerRatios.evening.ink);
  });

  it("enforces focus-ring hygiene on interactive controls using outline-none (DESIGN.md §3)", () => {
    const css = readFileSync("src/index.css", "utf8");
    const cssOutlineViolations: string[] = [];
    for (const ruleMatch of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
      const selector = ruleMatch[1].trim();
      const body = ruleMatch[2];
      if (/\boutline\s*:\s*(?:none|0)\b/i.test(body) && !selector.includes(":focus-visible")) {
        cssOutlineViolations.push(selector);
      }
    }
    expect(cssOutlineViolations).toEqual([]);

    const files = walkSourceFiles("src", [".tsx"]);
    const outlineNoneRe = /(?:^|[\s"'`:{(!])(?:(?:focus|focus-visible):)?outline-none(?=$|[\s"'`,})!])/g;
    const focusReplacementRe =
      /(?:focus|focus-visible):(?:border-|ring|bg-|shadow-|outline-(?!none\b))/;

    const violations: string[] = [];
    let totalOutlineNone = 0;

    for (const file of files) {
      const rel = relative("src", file).replace(/\\/g, "/");
      const code = stripComments(readFileSync(file, "utf8"));
      const lines = code.split("\n");

      lines.forEach((line, idx) => {
        const matches = Array.from(line.matchAll(outlineNoneRe));
        if (matches.length === 0) return;

        totalOutlineNone += matches.length;

        // 1. Same class expression (current line +/- 2 lines for multi-line template classNames)
        const classWindow = lines.slice(Math.max(0, idx - 2), Math.min(lines.length, idx + 3)).join("\n");
        if (focusReplacementRe.test(classWindow)) return;

        // 2. Programmatic-focus dialog/drawer container with `tabIndex={-1}` on the same JSX element
        const tagWindow = lines.slice(Math.max(0, idx - 12), Math.min(lines.length, idx + 12)).join("\n");
        if (tagWindow.includes("tabIndex={-1}")) return;

        // 2b. Variable-extracted dialog className (`const panelClass = ...` used on `<div ... tabIndex={-1} className={panelClass}>`)
        const varDecl = lines
          .slice(Math.max(0, idx - 2), idx + 1)
          .join("\n")
          .match(/\bconst\s+(\w+)\s*=/);
        if (varDecl) {
          const varName = varDecl[1];
          const usageRe = new RegExp(
            `tabIndex=\\{-1\\}[\\s\\S]{0,200}?className=\\{${varName}\\}|className=\\{${varName}\\}[\\s\\S]{0,200}?tabIndex=\\{-1\\}`,
          );
          if (usageRe.test(code)) return;
        }

        // 3. Enclosing parent within the preceding 35 lines provides `focus-within:` feedback
        const parentWindow = lines.slice(Math.max(0, idx - 35), idx).join("\n");
        if (parentWindow.includes("focus-within:")) return;

        violations.push(`${rel}:${idx + 1} outline-none without focus replacement or parent focus-within`);
      });
    }

    expect(totalOutlineNone).toBeGreaterThanOrEqual(100);
    expect(violations).toEqual([]);
  });

  it("enforces WebKit/iPadOS compositing & mobile stack-FLIP unclip contracts", () => {
    const css = readFileSync("src/index.css", "utf8");

    const surfaceMatch = css.match(/(?:^|\n)\.vinyl-disc-surface\s*\{([^}]+)\}/);
    expect(surfaceMatch).not.toBeNull();
    expect(surfaceMatch![1]).toMatch(/isolation:\s*isolate\s*;/);
    expect(surfaceMatch![1]).toMatch(/clip-path:\s*circle\(50%\)\s*;/);

    const liquidCanvasMatch = css.match(/\.vinyl-liquid-canvas\s*\{([^}]+)\}/);
    expect(liquidCanvasMatch).not.toBeNull();
    expect(liquidCanvasMatch![1]).toMatch(/z-index:\s*0\s*;/);

    const pausedMatch = css.match(
      /\.vinyl-disc\[data-disc-paused="true"\]\s*:is\([^)]+\)\s*\{([^}]+)\}/,
    );
    expect(pausedMatch).not.toBeNull();
    expect(pausedMatch![1]).toMatch(/animation-play-state:\s*paused\s*;/);
    expect(pausedMatch![1]).not.toMatch(/will-change:\s*auto/);

    const discRuleMatch = css.match(/(?:^|\n)\.vinyl-disc\s*\{([^}]+)\}/);
    expect(discRuleMatch).not.toBeNull();
    expect(discRuleMatch![1]).not.toMatch(/transition:[^;]*\bfilter\b/);
    expect(css).not.toMatch(/\.vinyl-disc\.is-retracting\s*\{[^}]*filter/);

    expect(css).toMatch(
      /\.vinyl-disc\.is-fanned,\s*\.vinyl-disc\.is-dragging,\s*\.vinyl-disc\.is-focused,\s*\.vinyl-disc\.is-front\s*\{\s*will-change:\s*transform\s*;/,
    );

    expect(css).toMatch(
      /\[data-testid="detail-overlay-viewport"\]\[data-stack-flipping="true"\],\s*\[data-testid="layout-overlay-scroll"\]\[data-stack-flipping="true"\]\s*\{\s*overflow:\s*visible\s*;/,
    );

    const shellSrc = readFileSync("src/components/DetailOverlayShell.tsx", "utf8");
    expect(shellSrc).toContain('data-testid="detail-overlay-viewport"');

    const discSvgSrc = readFileSync("src/components/VinylDiscSvg.tsx", "utf8");
    expect(discSvgSrc).toContain('clipPath: "none"');
  });

  it("bans raw JSX autoFocus on <input>/<textarea> in src/components (except full-page LoginScreen)", () => {
    const allowlist = new Set(["components/LoginScreen.tsx"]);
    const files = walkSourceFiles("src/components", [".tsx"]);
    const violations: string[] = [];
    let tagsScanned = 0;

    for (const file of files) {
      const rel = relative("src", file).replace(/\\/g, "/");
      if (allowlist.has(rel)) continue;
      const code = stripComments(readFileSync(file, "utf8"));
      const tagStartRe = /<(?:input|textarea)(?=[\s/>])/g;

      for (const match of code.matchAll(tagStartRe)) {
        const start = match.index ?? 0;
        let i = start + match[0].length;
        let braceDepth = 0;
        let quote: '"' | "'" | "`" | null = null;

        while (i < code.length) {
          const ch = code[i];
          if (quote) {
            if (ch === "\\" && i + 1 < code.length) {
              i += 2;
              continue;
            }
            if (ch === quote) quote = null;
            i += 1;
            continue;
          }
          if (ch === '"' || ch === "'" || ch === "`") {
            quote = ch;
            i += 1;
            continue;
          }
          if (ch === "{") {
            braceDepth += 1;
            i += 1;
            continue;
          }
          if (ch === "}") {
            braceDepth = Math.max(0, braceDepth - 1);
            i += 1;
            continue;
          }
          if (ch === ">" && braceDepth === 0) {
            break;
          }
          i += 1;
        }

        const openingTag = code.slice(start, i + 1);
        tagsScanned += 1;
        if (/\bautoFocus\b/.test(openingTag)) {
          const lineNo = code.slice(0, start).split("\n").length;
          violations.push(`${rel}:${lineNo} raw JSX autoFocus on input/textarea`);
        }
      }
    }

    expect(tagsScanned).toBeGreaterThanOrEqual(10);
    expect(violations).toEqual([]);
  });
});
