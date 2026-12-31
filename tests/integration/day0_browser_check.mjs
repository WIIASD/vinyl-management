#!/usr/bin/env node
/**
 * Headless Chrome (CDP) browser verifier for the Day-0 E2E suite.
 * Uses only Node 22+ built-ins (fetch, WebSocket, node:*), zero external deps.
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const EXTERNAL_FONT_ORIGIN_RE = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//i;

function parseArgs(argv) {
  const opts = {
    phase: null,
    dashboardUrl: null,
    showcaseUrl: null,
    expectedRecords: 3,
    expectedTitles: [],
    expectedUsername: null,
    screenshotsDir: null,
    chrome: null,
    syncTimeoutMs: 60000,
  };

  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === "--phase" && v) {
      opts.phase = v;
      i++;
    } else if (k === "--dashboard-url" && v) {
      opts.dashboardUrl = v.replace(/\/+$/, "");
      i++;
    } else if (k === "--showcase-url" && v) {
      opts.showcaseUrl = v.replace(/\/+$/, "");
      i++;
    } else if (k === "--expected-records" && v) {
      opts.expectedRecords = Number(v);
      i++;
    } else if (k === "--expected-titles" && v) {
      opts.expectedTitles = v
        .split("||")
        .map((s) => s.trim())
        .filter(Boolean);
      i++;
    } else if (k === "--expected-username" && v) {
      opts.expectedUsername = v.trim();
      i++;
    } else if (k === "--screenshots-dir" && v) {
      opts.screenshotsDir = v;
      i++;
    } else if (k === "--chrome" && v) {
      opts.chrome = v;
      i++;
    } else if (k === "--sync-timeout-ms" && v) {
      opts.syncTimeoutMs = Math.max(5000, Number(v) || 60000);
      i++;
    } else if (k === "--help" || k === "-h") {
      console.log(
        "Usage: node day0_browser_check.mjs --phase <unconfigured|configured> " +
          "--dashboard-url URL [--showcase-url URL] [--expected-records N] " +
          "[--expected-titles 'A||B||C'] [--expected-username USER] " +
          "[--screenshots-dir DIR] [--chrome PATH] [--sync-timeout-ms MS]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown or incomplete argument: ${k}`);
    }
  }

  if (opts.phase !== "unconfigured" && opts.phase !== "configured") {
    throw new Error("--phase must be 'unconfigured' or 'configured'");
  }
  if (!opts.dashboardUrl) {
    throw new Error("--dashboard-url is required");
  }
  if (opts.phase === "configured" && !opts.showcaseUrl) {
    throw new Error("--showcase-url is required for --phase configured");
  }
  if (!Number.isInteger(opts.expectedRecords) || opts.expectedRecords < 1) {
    throw new Error("--expected-records must be a positive integer");
  }
  return opts;
}

function findChrome(override) {
  for (const explicit of [override, process.env.CHROME_BIN]) {
    if (explicit && fs.existsSync(explicit)) return explicit;
  }

  const cacheDir = path.join(os.homedir(), ".cache", "puppeteer", "chrome");
  if (fs.existsSync(cacheDir)) {
    const versions = fs.readdirSync(cacheDir).sort().reverse();
    for (const ver of versions) {
      const candidate = path.join(cacheDir, ver, "chrome-linux64", "chrome");
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  for (const bin of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try {
      const resolved = execFileSync("which", [bin], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (resolved) return resolved;
    } catch {
      // continue searching
    }
  }

  throw new Error(
    "Could not locate a headless Chrome/Chromium binary (checked --chrome, CHROME_BIN, " +
      "~/.cache/puppeteer/chrome, and PATH)",
  );
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, timeoutMs = 15000, predicate = null) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        if (!predicate) return res;
        const ok = await predicate(res);
        if (ok) return res;
      } else {
        lastErr = new Error(`HTTP ${res.status} from ${url}`);
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${url}${lastErr ? ` (${lastErr.message})` : ""}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async open() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (evt) => {
      let msg;
      try {
        msg = JSON.parse(String(evt.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        const cbs = this.listeners.get(msg.method);
        if (cbs) for (const cb of cbs) cb(msg.params);
      }
    });
  }

  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function evalValue(cdp, expression) {
  const res = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res?.exceptionDetails) {
    const msg =
      res.exceptionDetails.exception?.description ||
      res.exceptionDetails.text ||
      "Evaluation exception";
    throw new Error(msg);
  }
  return res?.result?.value;
}

async function waitForCondition(cdp, description, expression, timeoutMs = 15000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  let lastVal = null;
  while (Date.now() < deadline) {
    lastVal = await evalValue(cdp, expression);
    if (lastVal) return lastVal;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for: ${description} (last value: ${JSON.stringify(lastVal)})`);
}

function isNetworkChangedError(text) {
  return String(text || "").includes("ERR_NETWORK_CHANGED");
}

function hasNetworkChangedSince(jsErrors, errStart, networkFailures, netStart) {
  for (let i = errStart; i < jsErrors.length; i++) {
    if (isNetworkChangedError(jsErrors[i])) return true;
  }
  for (let i = netStart; i < networkFailures.length; i++) {
    if (isNetworkChangedError(networkFailures[i]?.errorText)) return true;
  }
  return false;
}

function stripNetworkChangedSince(jsErrors, errStart, networkFailures, netStart) {
  for (let i = jsErrors.length - 1; i >= errStart; i--) {
    if (isNetworkChangedError(jsErrors[i])) jsErrors.splice(i, 1);
  }
  for (let i = networkFailures.length - 1; i >= netStart; i--) {
    if (isNetworkChangedError(networkFailures[i]?.errorText)) networkFailures.splice(i, 1);
  }
}

async function navigateAndWaitReady(
  cdp,
  {
    url,
    description,
    readyExpression,
    jsErrors,
    networkFailures,
    diagnostics,
    timeoutMs = 15000,
    intervalMs = 200,
    maxRetries = 2,
    onRetry = null,
  },
) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const errStart = jsErrors.length;
    const netStart = networkFailures.length;
    if (attempt > 0) {
      await cdp.send("Page.navigate", { url: "about:blank" });
      await sleep(500);
      if (onRetry) onRetry();
    }

    const navRes = await cdp.send("Page.navigate", { url });
    if (isNetworkChangedError(navRes?.errorText) && attempt < maxRetries) {
      await sleep(200);
      stripNetworkChangedSince(jsErrors, errStart, networkFailures, netStart);
      diagnostics.networkChangeRetries += 1;
      continue;
    }

    const deadline = Date.now() + timeoutMs;
    let lastVal = null;
    let shouldRetry = false;
    while (Date.now() < deadline) {
      lastVal = await evalValue(cdp, readyExpression);
      if (lastVal) {
        if (
          hasNetworkChangedSince(jsErrors, errStart, networkFailures, netStart) &&
          attempt < maxRetries
        ) {
          await sleep(200);
          stripNetworkChangedSince(jsErrors, errStart, networkFailures, netStart);
          diagnostics.networkChangeRetries += 1;
          shouldRetry = true;
          break;
        }
        return lastVal;
      }
      if (
        hasNetworkChangedSince(jsErrors, errStart, networkFailures, netStart) &&
        attempt < maxRetries
      ) {
        await sleep(200);
        stripNetworkChangedSince(jsErrors, errStart, networkFailures, netStart);
        diagnostics.networkChangeRetries += 1;
        shouldRetry = true;
        break;
      }
      await sleep(intervalMs);
    }

    if (shouldRetry) continue;
    if (
      hasNetworkChangedSince(jsErrors, errStart, networkFailures, netStart) &&
      attempt < maxRetries
    ) {
      await sleep(200);
      stripNetworkChangedSince(jsErrors, errStart, networkFailures, netStart);
      diagnostics.networkChangeRetries += 1;
      continue;
    }
    throw new Error(`Timed out waiting for: ${description} (last value: ${JSON.stringify(lastVal)})`);
  }
  throw new Error(`Timed out waiting for: ${description} after ${maxRetries} network retries`);
}

async function auditLayoutAndBlur(cdp, label) {
  const metrics = await evalValue(
    cdp,
    `(() => {
      const blurSamples = [];
      for (const el of document.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        const bf = cs.backdropFilter || "";
        const wbf = cs.webkitBackdropFilter || "";
        const fl = cs.filter || "";
        if (
          (bf && bf !== "none") ||
          (wbf && wbf !== "none") ||
          (fl && fl.includes("blur("))
        ) {
          if (blurSamples.length < 5) {
            blurSamples.push(el.tagName + "." + String(el.className || "").slice(0, 60));
          }
        }
      }
      const docEl = document.documentElement;
      const clientWidth = docEl.clientWidth;
      const scrollWidth = docEl.scrollWidth;
      return {
        url: window.location.href,
        innerWidth: window.innerWidth,
        clientWidth,
        scrollWidth,
        overflow: scrollWidth > clientWidth || scrollWidth > window.innerWidth,
        blurCount: blurSamples.length,
        blurSamples,
      };
    })()`,
  );
  assert(
    !metrics.overflow,
    `${label}: horizontal overflow detected (scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}, innerWidth=${metrics.innerWidth})`,
  );
  assert(
    metrics.blurCount === 0,
    `${label}: runtime CSS blur detected (${JSON.stringify(metrics.blurSamples)})`,
  );
  return metrics;
}

async function verifyOverlayCloseWithScrollLock(
  cdp,
  { label, expectStudioExit = false, viewportHeight = 900 },
) {
  const restoreViewport = viewportHeight !== 900;
  if (restoreViewport) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: viewportHeight,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(60);
  }

  try {
    // Wait for open transition to settle so base .app-scroll is in the "open" state
    await waitForCondition(
      cdp,
      `${label}: overlay settled open`,
      `(() => {
        const base = document.querySelector('.app-scroll:not([data-testid="layout-overlay-scroll"])');
        const overlay = document.querySelector('[data-testid="layout-overlay-scroll"]');
        return Boolean(base && overlay && base.classList.contains("invisible"));
      })()`,
      10000,
      50,
    );

    let studioOpenAudit = null;
    if (expectStudioExit) {
      await waitForCondition(
        cdp,
        `${label}: open-pressing-studio-button enabled`,
        `(() => {
          const btn = document.querySelector('[data-testid="open-pressing-studio-button"]');
          return Boolean(btn && !btn.disabled);
        })()`,
        10000,
        50,
      );

      const studioClicked = await evalValue(
        cdp,
        `(() => {
          const btn = document.querySelector('[data-testid="open-pressing-studio-button"]');
          if (!btn || btn.disabled) return false;
          btn.click();
          return true;
        })()`,
      );
      assert(studioClicked, `${label}: failed to click open-pressing-studio-button`);

      await waitForCondition(
        cdp,
        `${label}: pressing-studio-drawer mounted and settled`,
        `(() => {
          const drawer = document.querySelector('[data-testid="pressing-studio-drawer"]');
          if (!drawer || document.body.dataset.studioOpen !== "true") return false;
          const running = typeof drawer.getAnimations === "function"
            ? drawer.getAnimations().some((a) => a.playState === "running")
            : false;
          return !running;
        })()`,
        10000,
        50,
      );
      // Allow any stage column FLIP transition triggered by studio open to settle completely
      await sleep(120);
      studioOpenAudit = await auditLayoutAndBlur(cdp, `${label}-studio-open`);
    }

    // Click Back inside the browser so frame-0 measurements have zero CDP round-trip latency,
    // and keep a live sampler running while we dispatch real CDP wheel events during close.
    const frame0 = await evalValue(
      cdp,
      `(async () => {
        const parseTranslateX = (tf) => {
          if (!tf || tf === "none") return 0;
          const m3 = tf.match(/^matrix3d\\(([^)]+)\\)$/);
          if (m3) {
            const vals = m3[1].split(",").map((v) => Number.parseFloat(v.trim()));
            return Number.isFinite(vals[12]) ? vals[12] : 0;
          }
          const m2 = tf.match(/^matrix\\(([^)]+)\\)$/);
          if (m2) {
            const vals = m2[1].split(",").map((v) => Number.parseFloat(v.trim()));
            return Number.isFinite(vals[4]) ? vals[4] : 0;
          }
          return 0;
        };

        const base = document.querySelector('.app-scroll:not([data-testid="layout-overlay-scroll"])');
        const overlay = document.querySelector('[data-testid="layout-overlay-scroll"]');
        const hero = document.querySelector('[data-testid="release-hero-cover"]');
        const backBtn = Array.from(document.querySelectorAll("button")).find((b) =>
          /^Back to\\b/i.test((b.textContent || "").trim()),
        );
        if (!base || !overlay || !hero || !backBtn) {
          return {
            ok: false,
            reason: "Missing close prerequisites",
            hasBase: Boolean(base),
            hasOverlay: Boolean(overlay),
            hasHero: Boolean(hero),
            hasBackBtn: Boolean(backBtn),
          };
        }

        const heroLeftBefore = hero.getBoundingClientRect().left;
        const baseScrollTopBefore = base.scrollTop;
        const overlayScrollTopBefore = overlay.scrollTop;
        const overlayScrollHeight = overlay.scrollHeight;
        const overlayClientHeight = overlay.clientHeight;
        const baseScrollHeight = base.scrollHeight;
        const baseClientHeight = base.clientHeight;

        const probe = {
          done: false,
          startedAt: performance.now(),
          heroLeftBefore,
          baseScrollTopBefore,
          overlayScrollTopBefore,
          overlayScrollHeight,
          overlayClientHeight,
          baseScrollHeight,
          baseClientHeight,
          maxDrawerTranslateX: 0,
          drawerTranslateSamples: [],
          drawerUnmounted: false,
          overlayUnmounted: false,
          minBaseScrollTop: baseScrollTopBefore,
          maxBaseScrollTop: baseScrollTopBefore,
          minOverlayScrollTop: overlayScrollTopBefore,
          maxOverlayScrollTop: overlayScrollTopBefore,
          closingSampleCount: 0,
        };
        window.__day0CloseProbe = probe;

        const recordSample = () => {
          const curOverlay = document.querySelector('[data-testid="layout-overlay-scroll"]');
          const curDrawer = document.querySelector('[data-testid="pressing-studio-drawer"]');
          const curBase = document.querySelector('.app-scroll:not([data-testid="layout-overlay-scroll"])');
          if (curDrawer) {
            const tx = parseTranslateX(getComputedStyle(curDrawer).transform);
            if (tx > probe.maxDrawerTranslateX) probe.maxDrawerTranslateX = tx;
            if (probe.drawerTranslateSamples.length < 40) {
              probe.drawerTranslateSamples.push(Number(tx.toFixed(2)));
            }
          }
          if (curOverlay) {
            probe.closingSampleCount += 1;
            const ot = curOverlay.scrollTop;
            if (ot < probe.minOverlayScrollTop) probe.minOverlayScrollTop = ot;
            if (ot > probe.maxOverlayScrollTop) probe.maxOverlayScrollTop = ot;
            if (curBase) {
              const bt = curBase.scrollTop;
              if (bt < probe.minBaseScrollTop) probe.minBaseScrollTop = bt;
              if (bt > probe.maxBaseScrollTop) probe.maxBaseScrollTop = bt;
            }
          }
          if ((!curOverlay && !curDrawer) || performance.now() - probe.startedAt > 4000) {
            probe.drawerUnmounted = !curDrawer;
            probe.overlayUnmounted = !curOverlay;
            probe.done = true;
            clearInterval(iv);
            return;
          }
          requestAnimationFrame(recordSample);
        };

        backBtn.click();

        // Immediate post-click read (sync discrete event flush) + rAF 1 (before reverse-FLIP raf2)
        const heroLeftSync = hero.getBoundingClientRect().left;
        const iv = setInterval(() => {
          if (probe.done) {
            clearInterval(iv);
            return;
          }
          const curDrawer = document.querySelector('[data-testid="pressing-studio-drawer"]');
          if (curDrawer) {
            const tx = parseTranslateX(getComputedStyle(curDrawer).transform);
            if (tx > probe.maxDrawerTranslateX) probe.maxDrawerTranslateX = tx;
            if (probe.drawerTranslateSamples.length < 40) {
              probe.drawerTranslateSamples.push(Number(tx.toFixed(2)));
            }
          }
        }, 16);

        const snapshot = await new Promise((resolve) => {
          requestAnimationFrame(() => {
            const drawer = document.querySelector('[data-testid="pressing-studio-drawer"]');
            const curBase = document.querySelector('.app-scroll:not([data-testid="layout-overlay-scroll"])');
            const curOverlay = document.querySelector('[data-testid="layout-overlay-scroll"]');
            const curHero = document.querySelector('[data-testid="release-hero-cover"]');
            const baseCs = curBase ? getComputedStyle(curBase) : null;
            const overlayCs = curOverlay ? getComputedStyle(curOverlay) : null;
            const heroLeftFrame0 = curHero ? curHero.getBoundingClientRect().left : null;
            if (drawer) {
              const tx = parseTranslateX(getComputedStyle(drawer).transform);
              if (tx > probe.maxDrawerTranslateX) probe.maxDrawerTranslateX = tx;
              probe.drawerTranslateSamples.push(Number(tx.toFixed(2)));
            }
            requestAnimationFrame(recordSample);
            resolve({
              ok: true,
              heroLeftBefore,
              heroLeftSync,
              heroLeftFrame0,
              heroLeftDeltaSync: Math.abs(heroLeftSync - heroLeftBefore),
              heroLeftDeltaFrame0:
                heroLeftFrame0 === null ? null : Math.abs(heroLeftFrame0 - heroLeftBefore),
              drawerPresent: Boolean(drawer),
              drawerHasExitClass: Boolean(drawer && drawer.classList.contains("studio-drawer-exit")),
              drawerHasPointerEventsNone: Boolean(
                drawer && drawer.classList.contains("pointer-events-none"),
              ),
              studioOpenAttr: document.body.dataset.studioOpen ?? null,
              basePresent: Boolean(curBase),
              baseHasTouchNone: Boolean(curBase && curBase.classList.contains("touch-none")),
              baseHasPointerEventsNone: Boolean(
                curBase && curBase.classList.contains("pointer-events-none"),
              ),
              baseComputedTouchAction: baseCs ? baseCs.touchAction : null,
              baseComputedPointerEvents: baseCs ? baseCs.pointerEvents : null,
              overlayPresent: Boolean(curOverlay),
              overlayHasTouchNone: Boolean(curOverlay && curOverlay.classList.contains("touch-none")),
              overlayHasPointerEventsNone: Boolean(
                curOverlay && curOverlay.classList.contains("pointer-events-none"),
              ),
              overlayComputedTouchAction: overlayCs ? overlayCs.touchAction : null,
              overlayComputedPointerEvents: overlayCs ? overlayCs.pointerEvents : null,
              overlayScrollable: overlayScrollHeight > overlayClientHeight,
            });
          });
        });

        return snapshot;
      })()`,
    );

    assert(frame0 && frame0.ok, `${label}: close probe setup failed: ${JSON.stringify(frame0)}`);
    assert(
      frame0.overlayScrollable,
      `${label}: expected layout-overlay-scroll to be scrollable (scrollHeight > clientHeight) so scroll-lock check is non-vacuous`,
    );

    // Attempt real browser wheel scrolling during the active close animation
    const wheelY = Math.floor(viewportHeight / 2);
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: 640,
      y: wheelY,
      deltaX: 0,
      deltaY: 240,
    });
    await sleep(25);
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: 640,
      y: wheelY,
      deltaX: 0,
      deltaY: 240,
    });

    // Wait for close animation and unmount to complete cleanly
    await waitForCondition(
      cdp,
      `${label}: close animation finished and overlay unmounted`,
      `Boolean(window.__day0CloseProbe && window.__day0CloseProbe.done)`,
      6000,
      40,
    );

    const result = await evalValue(
      cdp,
      `(() => {
        const p = window.__day0CloseProbe;
        delete window.__day0CloseProbe;
        return {
          ...p,
          drawerStillInDom: Boolean(document.querySelector('[data-testid="pressing-studio-drawer"]')),
          overlayStillInDom: Boolean(document.querySelector('[data-testid="layout-overlay-scroll"]')),
          studioOpenAttrAfter: document.body.dataset.studioOpen ?? null,
        };
      })()`,
    );

    // Common close-time scroll lock invariants (Dashboard AND Static Showcase)
    assert(
      frame0.basePresent && frame0.baseHasTouchNone && frame0.baseHasPointerEventsNone,
      `${label}: base .app-scroll missing touch-none / pointer-events-none while closing (${JSON.stringify(frame0)})`,
    );
    assert(
      frame0.baseComputedTouchAction === "none" && frame0.baseComputedPointerEvents === "none",
      `${label}: base .app-scroll computed touch-action/pointer-events not locked (${frame0.baseComputedTouchAction}, ${frame0.baseComputedPointerEvents})`,
    );
    assert(
      frame0.overlayPresent && frame0.overlayHasTouchNone && frame0.overlayHasPointerEventsNone,
      `${label}: layout-overlay-scroll missing touch-none / pointer-events-none while closing (${JSON.stringify(frame0)})`,
    );
    assert(
      frame0.overlayComputedTouchAction === "none" && frame0.overlayComputedPointerEvents === "none",
      `${label}: layout-overlay-scroll computed touch-action/pointer-events not locked (${frame0.overlayComputedTouchAction}, ${frame0.overlayComputedPointerEvents})`,
    );
    assert(
      result.minBaseScrollTop === result.baseScrollTopBefore &&
        result.maxBaseScrollTop === result.baseScrollTopBefore,
      `${label}: base .app-scroll scrollTop shifted during close (before=${result.baseScrollTopBefore}, min=${result.minBaseScrollTop}, max=${result.maxBaseScrollTop})`,
    );
    assert(
      result.minOverlayScrollTop === result.overlayScrollTopBefore &&
        result.maxOverlayScrollTop === result.overlayScrollTopBefore,
      `${label}: layout-overlay-scroll scrollTop shifted during close (before=${result.overlayScrollTopBefore}, min=${result.minOverlayScrollTop}, max=${result.maxOverlayScrollTop})`,
    );
    assert(
      result.overlayUnmounted && !result.overlayStillInDom,
      `${label}: layout-overlay-scroll did not unmount cleanly after close`,
    );

    if (expectStudioExit) {
      assert(
        frame0.drawerPresent && frame0.drawerHasExitClass,
        `${label}: pressing-studio-drawer missing studio-drawer-exit on close frame 0 (${JSON.stringify(frame0)})`,
      );
      assert(
        frame0.studioOpenAttr === null && result.studioOpenAttrAfter === null,
        `${label}: document.body.dataset.studioOpen not cleared on close (frame0=${frame0.studioOpenAttr}, after=${result.studioOpenAttrAfter})`,
      );
      assert(
        frame0.heroLeftDeltaSync < 1 &&
          frame0.heroLeftDeltaFrame0 !== null &&
          frame0.heroLeftDeltaFrame0 < 1,
        `${label}: hero cover jumped horizontally before reverse-FLIP (before=${frame0.heroLeftBefore}, sync=${frame0.heroLeftSync}, frame0=${frame0.heroLeftFrame0})`,
      );
      assert(
        result.maxDrawerTranslateX > 0,
        `${label}: pressing-studio-drawer did not translate off-screen rightward during exit (maxTranslateX=${result.maxDrawerTranslateX}, samples=${JSON.stringify(result.drawerTranslateSamples)})`,
      );
      assert(
        result.drawerUnmounted && !result.drawerStillInDom,
        `${label}: pressing-studio-drawer did not unmount cleanly after close`,
      );
    }

    await sleep(100);
    const postCloseAudit = await auditLayoutAndBlur(cdp, `${label}-after-close`);

    return {
      ...(studioOpenAudit ? { studioOpenAudit } : {}),
      postCloseAudit,
      heroLeftBefore: Number(frame0.heroLeftBefore.toFixed(2)),
      heroLeftDeltaSync: Number(frame0.heroLeftDeltaSync.toFixed(3)),
      heroLeftDeltaFrame0:
        frame0.heroLeftDeltaFrame0 === null ? null : Number(frame0.heroLeftDeltaFrame0.toFixed(3)),
      ...(expectStudioExit
        ? {
            drawerHasExitClass: frame0.drawerHasExitClass,
            studioOpenCleared: frame0.studioOpenAttr === null,
            maxDrawerTranslateX: Number(result.maxDrawerTranslateX.toFixed(2)),
            drawerUnmounted: result.drawerUnmounted,
          }
        : {}),
      scrollLock: {
        baseTouchNone: frame0.baseHasTouchNone,
        basePointerEventsNone: frame0.baseHasPointerEventsNone,
        overlayTouchNone: frame0.overlayHasTouchNone,
        overlayPointerEventsNone: frame0.overlayHasPointerEventsNone,
        overlayScrollable: frame0.overlayScrollable,
        baseScrollTopShift: Math.max(
          Math.abs(result.maxBaseScrollTop - result.baseScrollTopBefore),
          Math.abs(result.minBaseScrollTop - result.baseScrollTopBefore),
        ),
        overlayScrollTopShift: Math.max(
          Math.abs(result.maxOverlayScrollTop - result.overlayScrollTopBefore),
          Math.abs(result.minOverlayScrollTop - result.overlayScrollTopBefore),
        ),
      },
    };
  } finally {
    if (restoreViewport) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
    }
  }
}

async function verifyInterruptibleDiscFlip(cdp) {
  // Open an LP vinyl release from the shelves (prefer Starlight Harbor OST / Amber Nocturne)
  const openedTitle = await evalValue(
    cdp,
    `(() => {
      const cards = Array.from(document.querySelectorAll("[data-release-card]"));
      const preferred =
        cards.find((c) => /Starlight Harbor OST|Amber Nocturne/i.test(c.getAttribute("aria-label") || c.textContent || "")) ||
        cards[0];
      if (!preferred) return null;
      const title = preferred.getAttribute("aria-label") || (preferred.textContent || "").trim();
      preferred.click();
      return title || "unknown";
    })()`,
  );
  assert(Boolean(openedTitle), "interruptible-disc-flip: no release card available to open");

  await waitForCondition(
    cdp,
    `interruptible-disc-flip: Gatefold detail settled for '${openedTitle}'`,
    `(() => {
      const h1 = document.querySelector("h1");
      const base = document.querySelector('.app-scroll:not([data-testid="layout-overlay-scroll"])');
      const swatch0 = document.querySelector('[data-swatch-idx="0"]');
      return Boolean(
        h1 &&
        (h1.textContent || "").includes(${JSON.stringify(openedTitle)}) &&
        base &&
        base.classList.contains("invisible") &&
        swatch0
      );
    })()`,
    15000,
    80,
  );

  // Pull out LP 1 via swatch 0
  const pulledOut = await evalValue(
    cdp,
    `(() => {
      const swatch0 = document.querySelector('[data-swatch-idx="0"]');
      if (!swatch0) return false;
      swatch0.click();
      return true;
    })()`,
  );
  assert(pulledOut, "interruptible-disc-flip: failed to click LP 1 swatch");

  await waitForCondition(
    cdp,
    "interruptible-disc-flip: LP 1 pulled out and Flip to Side B button ready",
    `(() => {
      const disc = document.querySelector('[data-disc-idx="0"][data-disc-layer="foreground"]');
      const controls = document.querySelector('[data-testid="stage-controls-disc"]');
      if (!disc || !controls) return false;
      const flipBtn = Array.from(controls.querySelectorAll("button")).find((b) =>
        /Flip to Side B/i.test((b.textContent || "").trim()),
      );
      if (!flipBtn || flipBtn.disabled) return false;
      const pullRunning = typeof disc.getAnimations === "function"
        ? disc.getAnimations().some((a) => a.playState === "running")
        : false;
      return !pullRunning;
    })()`,
    10000,
    50,
  );
  await sleep(80);

  // Execute the mid-flight flip + reversal entirely inside the browser to avoid CDP jitter
  const flipReport = await evalValue(
    cdp,
    `(async () => {
      const readAngleDeg = (el) => {
        const tf = getComputedStyle(el).transform;
        if (!tf || tf === "none") return { angleDeg: 0, transform: tf || "none" };
        const m3 = tf.match(/^matrix3d\\(([^)]+)\\)$/);
        if (m3) {
          const vals = m3[1].split(",").map((v) => Number.parseFloat(v.trim()));
          // rotateY(theta) * scale(s): m11 = s*cos(theta), m31 = s*sin(theta)
          const deg = Math.atan2(vals[8], vals[0]) * (180 / Math.PI);
          return { angleDeg: Number.isFinite(deg) ? deg : 0, transform: tf };
        }
        const m2 = tf.match(/^matrix\\(([^)]+)\\)$/);
        if (m2) {
          const vals = m2[1].split(",").map((v) => Number.parseFloat(v.trim()));
          const scaleY = Math.hypot(vals[2], vals[3]) || 1;
          const ratio = Math.max(-1, Math.min(1, vals[0] / scaleY));
          const deg = Math.acos(ratio) * (180 / Math.PI);
          return { angleDeg: Number.isFinite(deg) ? deg : 0, transform: tf };
        }
        return { angleDeg: 0, transform: tf };
      };

      const findFlipBtn = () => {
        const controls = document.querySelector('[data-testid="stage-controls-disc"]');
        if (!controls) return null;
        return Array.from(controls.querySelectorAll("button")).find((b) =>
          /^Flip to\\b/i.test((b.textContent || "").trim()),
        );
      };

      const flipper = document.querySelector('[data-disc-idx="0"] .vinyl-disc-flipper');
      const initialBtn = findFlipBtn();
      if (!flipper || !initialBtn) {
        return { ok: false, reason: "Missing flipper or flip button" };
      }

      const initialBtnLabel = (initialBtn.textContent || "").trim();
      const initialFace = flipper.dataset.discFace || "front";

      // 1. Start flipping toward Side B (phase 1 = 410ms: 0deg -> 89deg)
      const flipStart = performance.now();
      initialBtn.click();

      // Wait until the computed WAAPI angle reaches >= 14deg (~145-160ms on fast hosts, or after
      // compositor startup on slow software-rendered CI runners), with a 1000ms deadlock cap.
      let midPose = readAngleDeg(flipper);
      let midFlipElapsedMs = 0;
      await new Promise((resolve) => {
        const tick = () => {
          midFlipElapsedMs = performance.now() - flipStart;
          midPose = readAngleDeg(flipper);
          if (Math.abs(midPose.angleDeg) >= 14 || midFlipElapsedMs >= 1000) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      const reverseBtn = findFlipBtn();
      if (!reverseBtn) {
        return { ok: false, reason: "Flip button missing mid-flip" };
      }
      const reverseBtnLabel = (reverseBtn.textContent || "").trim();

      // 2. Reverse mid-flight
      const reverseStart = performance.now();
      reverseBtn.click();

      const samples = [];
      const capture = (tag) => {
        const pose = readAngleDeg(flipper);
        const runningAnims =
          typeof flipper.getAnimations === "function"
            ? flipper.getAnimations().filter((a) => a.playState === "running").length
            : 0;
        samples.push({
          tag,
          dtMs: Number((performance.now() - reverseStart).toFixed(1)),
          angleDeg: Number(pose.angleDeg.toFixed(2)),
          transform: pose.transform,
          runningAnims,
        });
        return { pose, runningAnims };
      };

      // Yield a macrotask so React's passive useEffect (startUnwindFlip) has executed before the
      // first reversal sample — ensures an instant-snap regression is caught immediately.
      await new Promise((resolve) => setTimeout(resolve, 0));
      capture("post-effect");

      // Sample across the reversal window via rAF + 20ms fallback interval until settled
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearInterval(iv);
          resolve();
        };
        const checkDone = (tag) => {
          const { pose, runningAnims } = capture(tag);
          const dt = performance.now() - reverseStart;
          if ((dt >= 80 && runningAnims === 0 && Math.abs(pose.angleDeg) < 0.5) || dt >= 1500) {
            finish();
            return true;
          }
          return false;
        };
        const iv = setInterval(() => {
          if (!settled) checkDone("iv");
        }, 20);
        const rafTick = () => {
          if (settled) return;
          if (!checkDone("raf")) requestAnimationFrame(rafTick);
        };
        requestAnimationFrame(rafTick);
      });

      const finalBtn = findFlipBtn();
      const finalPose = readAngleDeg(flipper);
      return {
        ok: true,
        initialBtnLabel,
        initialFace,
        midFlipElapsedMs: Number(midFlipElapsedMs.toFixed(1)),
        angleBeforeReverse: Number(midPose.angleDeg.toFixed(2)),
        transformBeforeReverse: midPose.transform,
        reverseBtnLabel,
        samples,
        finalAngleDeg: Number(finalPose.angleDeg.toFixed(2)),
        finalFace: flipper.dataset.discFace || "front",
        finalBtnLabel: finalBtn ? (finalBtn.textContent || "").trim() : null,
      };
    })()`,
  );

  assert(
    flipReport && flipReport.ok,
    `interruptible-disc-flip: probe failed: ${JSON.stringify(flipReport)}`,
  );
  assert(
    /Flip to Side B/i.test(flipReport.initialBtnLabel),
    `interruptible-disc-flip: expected initial button 'Flip to Side B', got '${flipReport.initialBtnLabel}'`,
  );
  assert(
    Math.abs(flipReport.angleBeforeReverse) >= 5 && Math.abs(flipReport.angleBeforeReverse) <= 86,
    `interruptible-disc-flip: expected intermediate angle before reverse, got ${flipReport.angleBeforeReverse}deg (elapsed=${flipReport.midFlipElapsedMs}ms, tf=${flipReport.transformBeforeReverse})`,
  );
  assert(
    flipReport.samples.length >= 2,
    `interruptible-disc-flip: too few reversal samples (${flipReport.samples.length})`,
  );

  const clickSample = flipReport.samples[0];
  assert(
    Math.abs(clickSample.angleDeg) >= 2 && Math.abs(clickSample.angleDeg) <= 86,
    `interruptible-disc-flip: flipper snapped on reverse click instead of unwinding from mid-flight angle (before=${flipReport.angleBeforeReverse}deg, postEffect=${clickSample.angleDeg}deg, tf=${clickSample.transform})`,
  );
  assert(
    Math.sign(clickSample.angleDeg) === Math.sign(flipReport.angleBeforeReverse),
    `interruptible-disc-flip: reversal jumped to opposite sign on reverse click (before=${flipReport.angleBeforeReverse}deg, postEffect=${clickSample.angleDeg}deg)`,
  );
  assert(
    Math.abs(clickSample.angleDeg - flipReport.angleBeforeReverse) <=
      Math.max(20, Math.abs(flipReport.angleBeforeReverse) * 0.75),
    `interruptible-disc-flip: large discontinuity on reverse click (before=${flipReport.angleBeforeReverse}deg, postEffect=${clickSample.angleDeg}deg)`,
  );
  assert(
    flipReport.samples.some((s) => s.runningAnims >= 1),
    `interruptible-disc-flip: expected an active WAAPI unwind animation during reversal (${JSON.stringify(flipReport.samples.slice(0, 6))})`,
  );

  const intermediateReversalSamples = flipReport.samples.filter(
    (s) => Math.abs(s.angleDeg) >= 1.5 && Math.abs(s.angleDeg) <= 86,
  );
  assert(
    intermediateReversalSamples.length >= 1,
    `interruptible-disc-flip: no intermediate non-zero/non-180 angle observed during reversal (${JSON.stringify(flipReport.samples.slice(0, 10))})`,
  );
  const maxAbsReversalAngle = Math.max(...flipReport.samples.map((s) => Math.abs(s.angleDeg)));
  assert(
    maxAbsReversalAngle < 88 && maxAbsReversalAngle <= Math.abs(flipReport.angleBeforeReverse) + 20,
    `interruptible-disc-flip: reversal did not unwind back from mid-flight angle (before=${flipReport.angleBeforeReverse}deg, maxAbs=${maxAbsReversalAngle}deg)`,
  );
  assert(
    Math.abs(flipReport.finalAngleDeg) < 1 && flipReport.finalFace === "front",
    `interruptible-disc-flip: failed to settle cleanly back to Side A (finalAngle=${flipReport.finalAngleDeg}deg, finalFace=${flipReport.finalFace})`,
  );

  const discFlipAudit = await auditLayoutAndBlur(cdp, "configured-disc-flip");

  // Put disc back & close cleanly back to shelves
  const closedBack = await evalValue(
    cdp,
    `(() => {
      const backBtn = Array.from(document.querySelectorAll("button")).find((b) =>
        /^Back to\\b/i.test((b.textContent || "").trim()),
      );
      if (!backBtn) return false;
      backBtn.click();
      return true;
    })()`,
  );
  assert(closedBack, "interruptible-disc-flip: failed to click Back to Collection");
  await waitForCondition(
    cdp,
    "interruptible-disc-flip: returned cleanly to shelves",
    `!document.querySelector('[data-testid="layout-overlay-scroll"]')`,
    6000,
    50,
  );
  const afterCloseAudit = await auditLayoutAndBlur(cdp, "configured-after-disc-close");

  return {
    title: openedTitle,
    midFlipElapsedMs: flipReport.midFlipElapsedMs,
    angleBeforeReverse: flipReport.angleBeforeReverse,
    postEffectAngleDeg: clickSample.angleDeg,
    reversalAngles: flipReport.samples.map((s) => s.angleDeg),
    intermediateSampleCount: intermediateReversalSamples.length,
    totalSamples: flipReport.samples.length,
    finalAngleDeg: flipReport.finalAngleDeg,
    finalFace: flipReport.finalFace,
    discFlipAudit,
    afterCloseAudit,
  };
}

async function saveScreenshot(cdp, screenshotsDir, filename, savedList) {
  if (!screenshotsDir) return;
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const outPath = path.join(screenshotsDir, filename);
  fs.writeFileSync(outPath, Buffer.from(shot.data, "base64"));
  savedList.push(outPath);
}

async function runUnconfigured(cdp, opts, jsErrors, screenshots, networkFailures, diagnostics) {
  const checks = {};

  await navigateAndWaitReady(cdp, {
    url: `${opts.dashboardUrl}/#/`,
    description: "[data-testid='first-run-onboarding']",
    readyExpression: `Boolean(document.querySelector('[data-testid="first-run-onboarding"]'))`,
    jsErrors,
    networkFailures,
    diagnostics,
    timeoutMs: 15000,
  });
  await sleep(150);

  const onboarding = await evalValue(
    cdp,
    `(() => {
      const root = document.querySelector('[data-testid="first-run-onboarding"]');
      if (!root) return null;
      const step1 = root.querySelector("ol > li");
      const fullSyncBtn = Array.from(root.querySelectorAll("button")).find(
        (b) => (b.textContent || "").trim() === "Full Sync + Prices",
      );
      const alertTexts = Array.from(document.querySelectorAll('[role="alert"]'))
        .map((el) => (el.innerText || "").trim())
        .filter(Boolean);
      return {
        text: root.innerText || "",
        step1Text: step1 ? (step1.innerText || "") : "",
        hasFullSyncBtn: Boolean(fullSyncBtn),
        fullSyncDisabled: fullSyncBtn ? fullSyncBtn.disabled : null,
        alertTexts,
      };
    })()`,
  );

  assert(
    onboarding && onboarding.alertTexts.length === 0,
    `Unexpected alert banner on unconfigured onboarding: ${JSON.stringify(onboarding?.alertTexts)}`,
  );
  assert(
    onboarding && onboarding.text.includes("Welcome to Vinyl Archive"),
    "Unconfigured onboarding missing 'Welcome to Vinyl Archive'",
  );
  assert(
    onboarding.step1Text.includes("DISCOGS_TOKEN"),
    `Step 1 missing DISCOGS_TOKEN guidance: ${onboarding.step1Text}`,
  );
  assert(
    !/\bconnected\b/i.test(onboarding.step1Text),
    `Step 1 must NOT show Connected when DISCOGS_TOKEN is empty: ${onboarding.step1Text}`,
  );
  assert(onboarding.hasFullSyncBtn, "Full Sync + Prices button not found on onboarding card");
  assert(
    onboarding.fullSyncDisabled === true,
    "Full Sync + Prices button must be disabled when DISCOGS_TOKEN is empty",
  );

  checks.onboarding = await auditLayoutAndBlur(cdp, "unconfigured-onboarding");
  await saveScreenshot(cdp, opts.screenshotsDir, "day0-unconfigured.png", screenshots);

  await navigateAndWaitReady(cdp, {
    url: `${opts.dashboardUrl}/#/settings`,
    description:
      "[data-testid='keyless-vs-ai-panel'] and [data-testid='llm-settings-panel'] with 'Optional — Not Configured'",
    readyExpression: `(() => {
      const keyless = document.querySelector('[data-testid="keyless-vs-ai-panel"]');
      const llm = document.querySelector('[data-testid="llm-settings-panel"]');
      return Boolean(
        keyless &&
        llm &&
        /optional\\s*[—–-]\\s*not configured/i.test(llm.innerText || "")
      );
    })()`,
    jsErrors,
    networkFailures,
    diagnostics,
    timeoutMs: 15000,
  });
  await sleep(150);

  const settingsText = await evalValue(
    cdp,
    `(() => {
      const llm = document.querySelector('[data-testid="llm-settings-panel"]');
      return llm ? (llm.innerText || "") : "";
    })()`,
  );
  assert(
    /optional\s*[—–-]\s*not configured/i.test(settingsText),
    `Settings llm-settings-panel missing 'Optional — Not Configured' badge: ${settingsText.slice(0, 300)}`,
  );

  checks.settings = await auditLayoutAndBlur(cdp, "unconfigured-settings");
  await saveScreenshot(cdp, opts.screenshotsDir, "day0-settings.png", screenshots);

  assert(jsErrors.length === 0, `JS/console errors detected: ${JSON.stringify(jsErrors)}`);
  return checks;
}

async function runConfigured(cdp, opts, jsErrors, screenshots, networkFailures, diagnostics) {
  const checks = {};

  await navigateAndWaitReady(cdp, {
    url: `${opts.dashboardUrl}/#/`,
    description:
      "[data-testid='first-run-onboarding'] ready state (Step 1 Connected, Step 4 export enabled)",
    readyExpression: `(() => {
      const root = document.querySelector('[data-testid="first-run-onboarding"]');
      if (!root) return false;
      const steps = Array.from(root.querySelectorAll("ol > li"));
      const step1Text = steps[0] ? (steps[0].innerText || "") : "";
      const step4Text = steps[3] ? (steps[3].innerText || "") : "";
      const fullSyncBtn = Array.from(root.querySelectorAll("button")).find(
        (b) => (b.textContent || "").trim() === "Full Sync + Prices",
      );
      return (
        /\\bconnected\\b/i.test(step1Text) &&
        /export enabled/i.test(step4Text) &&
        /static export is active/i.test(step4Text) &&
        Boolean(fullSyncBtn) &&
        !fullSyncBtn.disabled
      );
    })()`,
    jsErrors,
    networkFailures,
    diagnostics,
    timeoutMs: 15000,
  });
  await sleep(150);

  const readyState = await evalValue(
    cdp,
    `(() => {
      const root = document.querySelector('[data-testid="first-run-onboarding"]');
      if (!root) return null;
      const steps = Array.from(root.querySelectorAll("ol > li"));
      const step1Text = steps[0] ? (steps[0].innerText || "") : "";
      const step4Text = steps[3] ? (steps[3].innerText || "") : "";
      const fullSyncBtn = Array.from(root.querySelectorAll("button")).find(
        (b) => (b.textContent || "").trim() === "Full Sync + Prices",
      );
      return {
        step1Text,
        step4Text,
        hasFullSyncBtn: Boolean(fullSyncBtn),
        fullSyncDisabled: fullSyncBtn ? fullSyncBtn.disabled : null,
      };
    })()`,
  );

  assert(
    readyState && /\bconnected\b/i.test(readyState.step1Text),
    `Step 1 should show Connected when token is configured: ${readyState?.step1Text}`,
  );
  assert(
    /export enabled/i.test(readyState.step4Text) &&
      /static export is active/i.test(readyState.step4Text),
    `Step 4 should show showcase export enabled: ${readyState.step4Text}`,
  );
  assert(readyState.hasFullSyncBtn, "Full Sync + Prices button not found on onboarding card");
  assert(
    readyState.fullSyncDisabled === false,
    "Full Sync + Prices button must be enabled when token is configured",
  );

  checks.ready = await auditLayoutAndBlur(cdp, "configured-ready");
  await saveScreenshot(cdp, opts.screenshotsDir, "day0-ready.png", screenshots);

  const clicked = await evalValue(
    cdp,
    `(() => {
      const root = document.querySelector('[data-testid="first-run-onboarding"]');
      if (!root) return false;
      const btn = Array.from(root.querySelectorAll("button")).find(
        (b) => (b.textContent || "").trim() === "Full Sync + Prices",
      );
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    })()`,
  );
  assert(clicked, "Failed to click Full Sync + Prices button");

  await waitForCondition(
    cdp,
    `onboarding dismissed and ${opts.expectedRecords} release cards rendered`,
    `(!document.querySelector('[data-testid="first-run-onboarding"]') && ` +
      `document.querySelectorAll('[data-release-card]').length === ${opts.expectedRecords})`,
    opts.syncTimeoutMs,
    300,
  );
  await sleep(600);

  const shelfState = await evalValue(
    cdp,
    `(() => {
      const cards = Array.from(document.querySelectorAll("[data-release-card]"));
      return {
        count: cards.length,
        labels: cards.map((c) => c.getAttribute("aria-label") || (c.textContent || "").trim()),
        bodyText: document.body.innerText || "",
      };
    })()`,
  );

  assert(
    shelfState.count === opts.expectedRecords,
    `Expected ${opts.expectedRecords} release cards, got ${shelfState.count}`,
  );
  for (const title of opts.expectedTitles) {
    const found =
      shelfState.labels.some((lbl) => lbl.includes(title)) || shelfState.bodyText.includes(title);
    assert(found, `Expected release title '${title}' not found in shelf cards ${JSON.stringify(shelfState.labels)}`);
  }

  checks.syncedShelves = {
    ...(await auditLayoutAndBlur(cdp, "configured-synced-shelves")),
    cardCount: shelfState.count,
    labels: shelfState.labels,
  };
  await saveScreenshot(cdp, opts.screenshotsDir, "day0-synced-shelves.png", screenshots);

  const healthRes = await fetch(`${opts.dashboardUrl}/api/health`);
  assert(healthRes.ok, `GET /api/health returned HTTP ${healthRes.status}`);
  const health = await healthRes.json();
  assert(
    health.total_records === opts.expectedRecords,
    `Expected /api/health total_records=${opts.expectedRecords}, got ${health.total_records}`,
  );
  if (opts.expectedUsername) {
    assert(
      health.discogs_username === opts.expectedUsername,
      `Expected /api/health discogs_username=${opts.expectedUsername}, got ${health.discogs_username}`,
    );
  }
  checks.healthAfterSync = {
    total_records: health.total_records,
    discogs_username: health.discogs_username,
  };

  // Click a release card to verify Gatefold detail view and tracklist
  const clickedCardTitle = await evalValue(
    cdp,
    `(() => {
      const card = document.querySelector("[data-release-card]");
      if (!card) return null;
      const title = card.getAttribute("aria-label") || (card.textContent || "").trim();
      card.click();
      return title || "unknown";
    })()`,
  );
  assert(Boolean(clickedCardTitle), "No release card found to open Gatefold detail");

  await waitForCondition(
    cdp,
    `Gatefold detail heading matching '${clickedCardTitle}'`,
    `(() => {
      const h1 = document.querySelector("h1");
      const text = (h1 ? h1.textContent : "") || "";
      const body = document.body.innerText || "";
      return text.includes(${JSON.stringify(clickedCardTitle)}) && /A1\\b/.test(body);
    })()`,
    25000,
    200,
  );
  await sleep(700);

  checks.gatefold = {
    ...(await auditLayoutAndBlur(cdp, "configured-gatefold")),
    title: clickedCardTitle,
  };
  await saveScreenshot(cdp, opts.screenshotsDir, "day0-gatefold.png", screenshots);

  // Wait for progressive first sync to finish before running motion checks and verifying showcase export
  await waitForHttp(
    `${opts.dashboardUrl}/api/sync/status`,
    opts.syncTimeoutMs,
    async (res) => {
      const status = await res.json();
      return status?.progress?.running === false;
    },
  );

  // Motion invariant #1 & #3 (Dashboard): album close with Release Studio open + close-time scroll lock
  checks.dashboardStudioClose = await verifyOverlayCloseWithScrollLock(cdp, {
    label: "dashboard-studio-close",
    expectStudioExit: true,
  });

  // Motion invariant #2 (Dashboard): interruptible mid-flight disc flip reversal
  checks.interruptibleDiscFlip = await verifyInterruptibleDiscFlip(cdp);

  // Wait for async static showcase export to complete and serve collection.json
  await waitForHttp(
    `${opts.dashboardUrl}/api/showcase/status`,
    25000,
    async (res) => {
      const status = await res.json();
      if (status.last_error) {
        throw new Error(`Showcase export reported error: ${status.last_error}`);
      }
      return (
        status.enabled === true &&
        status.bundle_synced === true &&
        status.record_count === opts.expectedRecords
      );
    },
  );
  await waitForHttp(
    `${opts.showcaseUrl}/data/collection.json`,
    25000,
    async (res) => {
      const payload = await res.json();
      return payload.total_records === opts.expectedRecords && !payload.pending_details;
    },
  );

  // Unmount dashboard timers cleanly before auditing showcase network requests
  await cdp.send("Page.navigate", { url: "about:blank" });
  await sleep(200);

  const showcaseRequests = [];
  cdp.on("Network.requestWillBeSent", (params) => {
    const reqUrl = String(params?.request?.url || "");
    if (reqUrl) showcaseRequests.push(reqUrl);
  });

  await navigateAndWaitReady(cdp, {
    url: `${opts.showcaseUrl}/`,
    description: `static showcase renders ${opts.expectedRecords} release cards`,
    readyExpression: `document.querySelectorAll('[data-release-card]').length === ${opts.expectedRecords}`,
    jsErrors,
    networkFailures,
    diagnostics,
    timeoutMs: 15000,
    intervalMs: 200,
    onRetry: () => {
      showcaseRequests.length = 0;
    },
  });
  await sleep(500);

  const apiHitsBeforeClick = showcaseRequests.filter((u) => u.includes("/api/"));
  assert(
    apiHitsBeforeClick.length === 0,
    `Static showcase made /api/ requests on load: ${JSON.stringify(apiHitsBeforeClick)}`,
  );

  const showcaseCardCount = await evalValue(
    cdp,
    `document.querySelectorAll("[data-release-card]").length`,
  );
  assert(
    showcaseCardCount === opts.expectedRecords,
    `Expected ${opts.expectedRecords} showcase cards, got ${showcaseCardCount}`,
  );
  checks.showcaseShelves = {
    ...(await auditLayoutAndBlur(cdp, "configured-showcase-shelves")),
    cardCount: showcaseCardCount,
  };

  const showcaseClickedTitle = await evalValue(
    cdp,
    `(() => {
      const card = document.querySelector("[data-release-card]");
      if (!card) return null;
      const title = card.getAttribute("aria-label") || (card.textContent || "").trim();
      card.click();
      return title || "unknown";
    })()`,
  );
  assert(Boolean(showcaseClickedTitle), "No showcase release card found to open Gatefold detail");

  await waitForCondition(
    cdp,
    `static showcase Gatefold heading matching '${showcaseClickedTitle}'`,
    `(() => {
      const h1 = document.querySelector("h1");
      const text = (h1 ? h1.textContent : "") || "";
      const body = document.body.innerText || "";
      return text.includes(${JSON.stringify(showcaseClickedTitle)}) && /A1\\b/.test(body);
    })()`,
    15000,
    200,
  );
  await sleep(700);

  const apiHitsTotal = showcaseRequests.filter((u) => u.includes("/api/"));
  assert(
    apiHitsTotal.length === 0,
    `Static showcase made /api/ requests: ${JSON.stringify(apiHitsTotal)}`,
  );

  checks.showcaseGatefold = {
    ...(await auditLayoutAndBlur(cdp, "configured-showcase-gatefold")),
    title: showcaseClickedTitle,
    networkRequestCount: showcaseRequests.length,
    apiRequestCount: apiHitsTotal.length,
  };
  await saveScreenshot(cdp, opts.screenshotsDir, "day0-showcase.png", screenshots);

  // Motion invariant #3 (Static Showcase): close-time scroll lock + zero /api/ hits during close
  // Use a 560px desktop viewport height so the 2-track mock showcase detail is genuinely scrollable.
  checks.showcaseCloseScrollLock = await verifyOverlayCloseWithScrollLock(cdp, {
    label: "showcase-close",
    expectStudioExit: false,
    viewportHeight: 560,
  });

  const apiHitsAfterShowcaseClose = showcaseRequests.filter((u) => u.includes("/api/"));
  assert(
    apiHitsAfterShowcaseClose.length === 0,
    `Static showcase made /api/ requests during close: ${JSON.stringify(apiHitsAfterShowcaseClose)}`,
  );

  assert(jsErrors.length === 0, `JS/console errors detected: ${JSON.stringify(jsErrors)}`);
  return checks;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const chromeBin = findChrome(opts.chrome);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vinyl-day0-chrome-"));
  const cdpPort = await getFreePort();
  const startedAt = Date.now();

  let chromeProc = null;
  let cdp = null;
  const screenshots = [];

  try {
    const extraLibDir = path.join(
      os.homedir(),
      ".local",
      "lib",
      "chromium-deps",
      "usr",
      "lib",
      "x86_64-linux-gnu",
    );
    const chromeEnv = { ...process.env };
    if (fs.existsSync(extraLibDir)) {
      chromeEnv.LD_LIBRARY_PATH = chromeEnv.LD_LIBRARY_PATH
        ? `${extraLibDir}:${chromeEnv.LD_LIBRARY_PATH}`
        : extraLibDir;
    }

    chromeProc = spawn(
      chromeBin,
      [
        "--headless=new",
        "--ozone-platform=headless",
        "--noerrdialogs",
        "--disable-gpu",
        "--no-sandbox",
        "--no-first-run",
        "--disable-dev-shm-usage",
        "--disable-extensions",
        "--mute-audio",
        `--window-size=1280,900`,
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        "about:blank",
      ],
      { env: chromeEnv, stdio: "ignore" },
    );

    const targetsRes = await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`, 15000);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!pageTarget) throw new Error("No CDP page target found");

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.open();

    const jsErrors = [];
    const requestUrls = new Map();
    const networkFailures = [];
    const diagnostics = { networkChangeRetries: 0 };

    cdp.on("Network.requestWillBeSent", (params) => {
      if (params?.requestId) {
        requestUrls.set(params.requestId, String(params?.request?.url || ""));
      }
    });
    cdp.on("Network.loadingFailed", (params) => {
      const url = requestUrls.get(params?.requestId) || "";
      if (params?.requestId) requestUrls.delete(params.requestId);
      const errorText = String(params?.errorText || "");
      if (EXTERNAL_FONT_ORIGIN_RE.test(url)) return;
      if (params?.canceled && errorText === "net::ERR_ABORTED") return;
      networkFailures.push({ url, errorText });
    });

    cdp.on("Runtime.exceptionThrown", (params) => {
      const desc =
        params?.exceptionDetails?.exception?.description ||
        params?.exceptionDetails?.text ||
        "Runtime exception";
      jsErrors.push(desc);
    });
    cdp.on("Runtime.consoleAPICalled", (params) => {
      if (params?.type !== "error") return;
      const parts = (params.args || []).map((a) => a.value ?? a.description ?? "");
      jsErrors.push(`console.error: ${parts.join(" ")}`);
    });
    cdp.on("Log.entryAdded", (params) => {
      const entry = params?.entry;
      if (!entry || entry.level !== "error") return;
      const text = String(entry.text || "");
      const url = String(entry.url || "");
      if (text.includes("status of 404") && url.includes("favicon")) return;
      if (EXTERNAL_FONT_ORIGIN_RE.test(url) && text.includes("ERR_")) return;
      jsErrors.push(`${text}${url ? ` (${url})` : ""}`);
    });

    cdp.on("Fetch.requestPaused", (params) => {
      const reqUrl = String(params?.request?.url || "");
      const contentType = reqUrl.includes("fonts.googleapis.com")
        ? "text/css; charset=utf-8"
        : "application/octet-stream";
      void cdp
        .send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: contentType }],
          body: "",
        })
        .catch(() => {});
    });

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Network.enable");
    await cdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: "https://fonts.googleapis.com/*" },
        { urlPattern: "https://fonts.gstatic.com/*" },
      ],
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    let checks;
    try {
      checks =
        opts.phase === "unconfigured"
          ? await runUnconfigured(cdp, opts, jsErrors, screenshots, networkFailures, diagnostics)
          : await runConfigured(cdp, opts, jsErrors, screenshots, networkFailures, diagnostics);
    } catch (err) {
      let alertTexts = [];
      let onboardingSteps = null;
      try {
        const snapshot = await evalValue(
          cdp,
          `(() => {
            const alertTexts = Array.from(document.querySelectorAll('[role="alert"]'))
              .map((el) => (el.innerText || "").trim())
              .filter(Boolean);
            const root = document.querySelector('[data-testid="first-run-onboarding"]');
            const onboardingSteps = root
              ? Array.from(root.querySelectorAll("ol > li")).map((el) => (el.innerText || "").trim())
              : null;
            return { alertTexts, onboardingSteps };
          })()`,
        );
        if (snapshot) {
          alertTexts = snapshot.alertTexts || [];
          onboardingSteps = snapshot.onboardingSteps ?? null;
        }
      } catch {
        // Best-effort diagnostics only
      }
      const wrapped = err instanceof Error ? err : new Error(String(err));
      wrapped.day0Phase = opts.phase;
      wrapped.day0Diagnostics = {
        jsErrors,
        networkFailures,
        networkChangeRetries: diagnostics.networkChangeRetries,
        alertTexts,
        onboardingSteps,
      };
      throw wrapped;
    }

    const report = {
      ok: true,
      phase: opts.phase,
      durationMs: Date.now() - startedAt,
      chromeBin,
      networkChangeRetries: diagnostics.networkChangeRetries,
      jsErrors,
      checks,
      screenshots,
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (cdp) cdp.close();
    if (chromeProc && chromeProc.exitCode === null) {
      chromeProc.kill("SIGTERM");
      await sleep(150);
      if (chromeProc.exitCode === null) {
        chromeProc.kill("SIGKILL");
      }
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  const payload = {
    ok: false,
    error: err instanceof Error ? err.message : String(err),
  };
  if (err && typeof err === "object" && "day0Phase" in err) {
    payload.phase = err.day0Phase;
  }
  if (err && typeof err === "object" && "day0Diagnostics" in err) {
    payload.diagnostics = err.day0Diagnostics;
  }
  console.error(JSON.stringify(payload, null, 2));
  process.exit(1);
});
