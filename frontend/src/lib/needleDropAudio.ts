export const NEEDLE_DROP_SFX_STORAGE_KEY = "vinyl_needle_drop_sfx_v1";

const SFX_DURATION_SEC = 0.15;
const THUMP_START_HZ = 75;
const THUMP_END_HZ = 38;
const THUMP_PEAK_GAIN = 0.14;
const CRACKLE_PEAK_GAIN = 0.036;

let sharedAudioCtx: AudioContext | null = null;
let memorySfxEnabled = false;

type AudioContextCtor = typeof AudioContext;

interface WindowWithWebkitAudio extends Window {
  AudioContext?: AudioContextCtor;
  webkitAudioContext?: AudioContextCtor;
}

function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as WindowWithWebkitAudio;
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function acquireAudioContext(): AudioContext | null {
  const Ctor = resolveAudioContextCtor();
  if (!Ctor) return null;
  if (sharedAudioCtx && sharedAudioCtx.state !== "closed") {
    return sharedAudioCtx;
  }
  try {
    sharedAudioCtx = new Ctor();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Returns whether the optional synthesized needle-drop sound effect is enabled.
 * Defaults to `false` (muted) and safely handles SSR / restricted storage.
 */
export function isNeedleDropSfxEnabled(): boolean {
  if (typeof window === "undefined") return memorySfxEnabled;
  try {
    const raw = window.localStorage.getItem(NEEDLE_DROP_SFX_STORAGE_KEY);
    if (raw === null) return false;
    return raw === "1" || raw === "true";
  } catch {
    return memorySfxEnabled;
  }
}

/** Persists the needle-drop SFX preference in `localStorage`. */
export function setNeedleDropSfxEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  memorySfxEnabled = next;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(NEEDLE_DROP_SFX_STORAGE_KEY, next ? "1" : "0");
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Synthesizes a 150ms tactile vinyl needle-drop sound via pure Web Audio API:
 * - damped 75Hz → 38Hz stylus thump (`0.14` peak gain)
 * - subtle band-passed micro-crackle impulses over 150ms
 *
 * Returns `true` if audio nodes were scheduled, `false` when muted or unavailable.
 */
export function playNeedleDropSfx(options?: { force?: boolean }): boolean {
  if (!options?.force && !isNeedleDropSfxEnabled()) return false;

  const ctx = acquireAudioContext();
  if (!ctx) return false;

  try {
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      void Promise.resolve(ctx.resume()).catch(() => {});
    }

    const now = ctx.currentTime;
    const end = now + SFX_DURATION_SEC;

    // 1. Damped low-end stylus thump (75Hz -> 38Hz)
    const osc = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(THUMP_START_HZ, now);
    osc.frequency.exponentialRampToValueAtTime(THUMP_END_HZ, now + 0.095);

    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.linearRampToValueAtTime(THUMP_PEAK_GAIN, now + 0.008);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(thumpGain);
    thumpGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(end + 0.01);

    // 2. Subtle band-passed vinyl micro-crackle bed
    if (typeof ctx.createBuffer === "function" && typeof ctx.createBufferSource === "function") {
      const sampleRate = Math.max(8000, Math.round(ctx.sampleRate || 44100));
      const frameCount = Math.max(1, Math.round(sampleRate * SFX_DURATION_SEC));
      const buffer = ctx.createBuffer(1, frameCount, sampleRate);
      const data = buffer.getChannelData(0);

      // Deterministic lightweight LCG so micro-crackle stays subtle and consistent.
      let seed = 0x51a7c3d9;
      for (let i = 0; i < frameCount; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const r = seed / 4294967296;
        const env = 1 - i / frameCount;
        // Soft surface hiss plus sparse micro-ticks
        const hiss = (r * 2 - 1) * 0.14 * env;
        const spike = r > 0.994 ? (r - 0.994) * 140 * env : 0;
        data[i] = Math.max(-1, Math.min(1, hiss + spike));
      }

      const noise = ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = typeof ctx.createBiquadFilter === "function" ? ctx.createBiquadFilter() : null;
      const crackleGain = ctx.createGain();
      crackleGain.gain.setValueAtTime(0.0001, now);
      crackleGain.gain.linearRampToValueAtTime(CRACKLE_PEAK_GAIN, now + 0.014);
      crackleGain.gain.exponentialRampToValueAtTime(0.0001, end);

      if (filter) {
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(2800, now);
        filter.Q.setValueAtTime(1.4, now);
        noise.connect(filter);
        filter.connect(crackleGain);
      } else {
        noise.connect(crackleGain);
      }

      crackleGain.connect(ctx.destination);
      noise.start(now);
      noise.stop(end + 0.01);
    }

    return true;
  } catch {
    return false;
  }
}

/** Resets module-level AudioContext and fallback flag between unit tests. */
export function resetNeedleDropAudioForTest(): void {
  sharedAudioCtx = null;
  memorySfxEnabled = false;
}
