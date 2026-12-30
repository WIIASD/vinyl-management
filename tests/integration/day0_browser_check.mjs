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
        const bf = cs.backdropFilter || cs.webkitBackdropFilter || "";
        const fl = cs.filter || "";
        if ((bf && bf !== "none") || (fl && fl.includes("blur("))) {
          if (blurSamples.length < 5) {
            blurSamples.push(el.tagName + "." + String(el.className || "").slice(0, 60));
          }
        }
      }
      return {
        url: window.location.href,
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        blurCount: blurSamples.length,
        blurSamples,
      };
    })()`,
  );
  assert(
    !metrics.overflow,
    `${label}: horizontal overflow detected (scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth})`,
  );
  assert(
    metrics.blurCount === 0,
    `${label}: runtime CSS blur detected (${JSON.stringify(metrics.blurSamples)})`,
  );
  return metrics;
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
    description: "[data-testid='keyless-vs-ai-panel'] with 'Optional — Not Configured'",
    readyExpression: `(() => {
      const panel = document.querySelector('[data-testid="keyless-vs-ai-panel"]');
      return Boolean(panel && /optional\\s*[—–-]\\s*not configured/i.test(panel.innerText || ""));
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
      const panel = document.querySelector('[data-testid="keyless-vs-ai-panel"]');
      return panel ? (panel.innerText || "") : "";
    })()`,
  );
  assert(
    /optional\s*[—–-]\s*not configured/i.test(settingsText),
    `Settings keyless-vs-ai-panel missing 'Optional — Not Configured' badge: ${settingsText.slice(0, 300)}`,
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

  // Wait for progressive first sync to finish before verifying finalized showcase export
  await waitForHttp(
    `${opts.dashboardUrl}/api/sync/status`,
    opts.syncTimeoutMs,
    async (res) => {
      const status = await res.json();
      return status?.progress?.running === false;
    },
  );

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
