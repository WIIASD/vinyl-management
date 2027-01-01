import { Check, Loader2, Save, Sparkles, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import type { LlmStatusResponse, LlmTestResponse } from "../types";

const CUSTOM_OPTION = "__custom__";

export interface LlmSettingsPanelProps {
  /** Optional externally managed status; when omitted, the panel fetches `/api/llm/status` itself. */
  status?: LlmStatusResponse | null;
  /** Called whenever settings are saved so parent tabs stay synchronized. */
  onStatusUpdated?: (next: LlmStatusResponse) => void;
}

function formatKeySourceLabel(source: LlmStatusResponse["key_source"]): string | null {
  if (source === "env_file") return "LLM_ENV_FILE";
  if (source === "LLM_API_KEY") return "LLM_API_KEY";
  if (source === "OPENROUTER_API_KEY") return "OPENROUTER_API_KEY (legacy)";
  return null;
}

function formatSafeHost(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.host || trimmed;
  } catch {
    return trimmed
      .replace(/^https?:\/\//i, "")
      .replace(/^[^/@]+@/, "")
      .split("/")[0];
  }
}

function resolveSelectState(
  savedValue: string,
  presets: LlmStatusResponse["available_models"],
): { selectValue: string; customValue: string } {
  const trimmed = (savedValue || "").trim();
  if (!trimmed) {
    return { selectValue: "", customValue: "" };
  }
  if (presets.some((opt) => opt.id === trimmed)) {
    return { selectValue: trimmed, customValue: "" };
  }
  return { selectValue: CUSTOM_OPTION, customValue: trimmed };
}

export function LlmSettingsPanel({
  status: controlledStatus,
  onStatusUpdated,
}: LlmSettingsPanelProps) {
  const isControlled = controlledStatus !== undefined;
  const [internalStatus, setInternalStatus] = useState<LlmStatusResponse | null>(null);
  const [loading, setLoading] = useState(!isControlled);
  const status = isControlled ? controlledStatus : internalStatus;

  const [syncedStatus, setSyncedStatus] = useState<LlmStatusResponse | null>(status ?? null);
  const [globalSelect, setGlobalSelect] = useState(() =>
    status
      ? resolveSelectState(status.saved_default_model, status.available_models).selectValue
      : "",
  );
  const [globalCustom, setGlobalCustom] = useState(() =>
    status
      ? resolveSelectState(status.saved_default_model, status.available_models).customValue
      : "",
  );
  const [mediaSelect, setMediaSelect] = useState(() =>
    status
      ? resolveSelectState(status.media_art_model_override, status.available_models).selectValue
      : "",
  );
  const [mediaCustom, setMediaCustom] = useState(() =>
    status
      ? resolveSelectState(status.media_art_model_override, status.available_models).customValue
      : "",
  );
  const [fallbackEnabled, setFallbackEnabled] = useState(() =>
    Boolean(status?.media_art_ai_fallback),
  );

  if (status && status !== syncedStatus) {
    const g = resolveSelectState(status.saved_default_model, status.available_models);
    const m = resolveSelectState(status.media_art_model_override, status.available_models);
    setSyncedStatus(status);
    setGlobalSelect(g.selectValue);
    setGlobalCustom(g.customValue);
    setMediaSelect(m.selectValue);
    setMediaCustom(m.customValue);
    setFallbackEnabled(Boolean(status.media_art_ai_fallback));
  }

  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<LlmTestResponse | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const flashNotice = useCallback((msg: string) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setSaveNotice(msg);
    noticeTimerRef.current = window.setTimeout(() => {
      setSaveNotice(null);
      noticeTimerRef.current = null;
    }, 3000);
  }, []);

  useEffect(() => {
    if (isControlled) {
      setLoading(false);
      return undefined;
    }
    const fn = api.getLlmStatus;
    if (typeof fn !== "function") {
      setLoading(false);
      return undefined;
    }
    let active = true;
    setLoading(true);
    Promise.resolve(fn())
      .then((res) => {
        if (active && res) setInternalStatus(res);
      })
      .catch(() => {
        // Degrade gracefully when unavailable in partial test environments
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isControlled]);

  const draftGlobalModel = useMemo(
    () => (globalSelect === CUSTOM_OPTION ? globalCustom.trim() : globalSelect),
    [globalSelect, globalCustom],
  );

  const draftMediaModel = useMemo(
    () => (mediaSelect === CUSTOM_OPTION ? mediaCustom.trim() : mediaSelect),
    [mediaSelect, mediaCustom],
  );

  const isDirty = Boolean(
    status &&
      (draftGlobalModel !== (status.saved_default_model || "").trim() ||
        draftMediaModel !== (status.media_art_model_override || "").trim() ||
        fallbackEnabled !== Boolean(status.media_art_ai_fallback)),
  );

  const customGlobalInvalid = globalSelect === CUSTOM_OPTION && globalCustom.trim().length === 0;
  const customMediaInvalid = mediaSelect === CUSTOM_OPTION && mediaCustom.trim().length === 0;
  const canSave = Boolean(
    status?.configured && isDirty && !saving && !customGlobalInvalid && !customMediaInvalid,
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave || !status) return;
    setSaving(true);
    setSaveError(null);
    try {
      const next = await api.updateLlmSettings({
        llm_model: draftGlobalModel,
        media_art_ai_model: draftMediaModel,
        media_art_ai_fallback: fallbackEnabled,
      });
      if (!isControlled) {
        setInternalStatus(next);
      }
      onStatusUpdated?.(next);
      flashNotice("AI settings saved");
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save AI settings");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (!status) return;
    const g = resolveSelectState(status.saved_default_model, status.available_models);
    const m = resolveSelectState(status.media_art_model_override, status.available_models);
    setGlobalSelect(g.selectValue);
    setGlobalCustom(g.customValue);
    setMediaSelect(m.selectValue);
    setMediaCustom(m.customValue);
    setFallbackEnabled(Boolean(status.media_art_ai_fallback));
    setSaveError(null);
  };

  const handleTestConnection = async () => {
    if (!status?.configured || testing) return;
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    try {
      const modelOverride =
        draftGlobalModel !== (status.saved_default_model || "").trim() && draftGlobalModel
          ? draftGlobalModel
          : undefined;
      const res = await api.testLlmConnection(modelOverride);
      setTestResult(res);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Connection test failed");
    } finally {
      setTesting(false);
    }
  };

  const configured = Boolean(status?.configured);
  const keySourceLabel = status ? formatKeySourceLabel(status.key_source) : null;
  const safeHost = status ? formatSafeHost(status.base_url) : "";

  return (
    <section
      data-testid="llm-settings-panel"
      className="border-b border-ink/[0.12] pb-5 sm:pb-7"
    >
      {/* Header + status pills + Test Connection */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
              AI / LLM Provider &amp; Models
            </h2>
            {configured ? (
              <span
                data-testid="llm-status-pill"
                className="inline-flex items-center gap-1 rounded-[2px] border border-[#85c299]/35 bg-[#85c299]/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] text-[#85c299]"
              >
                <Check className="h-3 w-3" />
                Configured
              </span>
            ) : (
              <span
                data-testid="llm-status-pill"
                className="inline-flex items-center rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] text-muted"
              >
                Optional — Not Configured
              </span>
            )}
            {configured && keySourceLabel && (
              <span
                data-testid="llm-key-source-pill"
                className="inline-flex items-center rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2 py-0.5 font-mono text-[10px] tracking-[0.03em] text-muted"
              >
                {keySourceLabel}
              </span>
            )}
          </div>

          <p className="mt-1 text-xs text-muted">
            One place to configure the active provider, default model, and optional Discogs photo
            vision override across every AI feature.
          </p>

          {status && (
            <p
              data-testid="llm-provider-meta"
              className="mt-1.5 font-mono text-[11px] text-ink/90"
            >
              <span>{status.provider_label || "OpenAI-compatible"}</span>
              {safeHost && (
                <>
                  {" "}
                  <span className="text-dim">·</span>{" "}
                  <span className="text-muted">{safeHost}</span>
                </>
              )}
              {status.timeout_seconds > 0 && (
                <>
                  {" "}
                  <span className="text-dim">·</span>{" "}
                  <span className="text-dim tabular-nums">{status.timeout_seconds}s timeout</span>
                </>
              )}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {saveNotice && (
            <span
              role="status"
              aria-live="polite"
              className="inline-flex items-center gap-1 rounded-[2px] border border-gain/35 bg-gain/10 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-gain"
            >
              <Check className="h-3 w-3" />
              {saveNotice}
            </span>
          )}
          <button
            type="button"
            data-testid="llm-test-connection-btn"
            disabled={!configured || testing || saving}
            onClick={() => void handleTestConnection()}
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-3 py-1.5 font-mono text-[11px] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            {testing ? "Testing..." : "Test Connection"}
          </button>
        </div>
      </div>

      {/* Inline Test Connection result */}
      {testResult && (
        <div
          role={testResult.ok ? "status" : "alert"}
          data-testid="llm-test-result"
          className={`mt-3 rounded-[2px] border border-l-2 px-3.5 py-2 text-xs ${
            testResult.ok
              ? "border-gain/35 border-l-gain bg-gain/10 text-gain"
              : "border-loss/40 border-l-loss bg-loss/10 text-[#f0b4ab]"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{testResult.message}</span>
            <span className="font-mono text-[10px] tabular-nums opacity-90">
              {testResult.model} · {testResult.latency_ms} ms
            </span>
          </div>
        </div>
      )}

      {testError && (
        <div
          role="alert"
          data-testid="llm-test-error"
          className="mt-3 rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2 text-xs text-[#f0b4ab]"
        >
          {testError}
        </div>
      )}

      {loading && !status ? (
        <p className="mt-4 text-xs text-muted">Loading AI / LLM configuration…</p>
      ) : !configured ? (
        <div
          data-testid="llm-unconfigured-hint"
          className="mt-4 rounded-[2px] border border-ink/[0.12] bg-surface/45 px-3.5 py-2.5 text-[11px] leading-relaxed text-muted"
        >
          Set <code className="font-mono text-[10.5px] text-ink">LLM_API_KEY</code> or{" "}
          <code className="font-mono text-[10.5px] text-ink">LLM_ENV_FILE</code> on the server —
          works with OpenRouter, Ollama, or any OpenAI-compatible endpoint.
        </div>
      ) : (
        <form onSubmit={handleSave} className="mt-4 space-y-5">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Global Default Model */}
            <div className="space-y-2.5 rounded-[2px] border border-ink/[0.12] bg-surface/45 p-4">
              <div>
                <label
                  htmlFor="llm-global-model-select"
                  className="block font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-ink/90"
                >
                  Global Default Model
                </label>
                <p className="mt-0.5 text-[11px] text-muted">
                  Used by Receipt OCR, Franchise Tagging, Track Previews, Year in Vinyl, and
                  Discogs Photos (unless overridden).
                </p>
              </div>
              <select
                id="llm-global-model-select"
                aria-label="Global Default Model"
                value={globalSelect}
                disabled={saving}
                onChange={(e) => setGlobalSelect(e.target.value)}
                className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-50"
              >
                <option value="">
                  Server default ({status?.env_default_model || "auto"})
                </option>
                {(status?.available_models ?? []).map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
                <option value={CUSTOM_OPTION}>Custom model ID…</option>
              </select>

              {globalSelect === CUSTOM_OPTION && (
                <div>
                  <label
                    htmlFor="llm-global-model-custom"
                    className="sr-only"
                  >
                    Custom global model ID
                  </label>
                  <input
                    id="llm-global-model-custom"
                    type="text"
                    aria-label="Custom global model ID"
                    placeholder="e.g. llama3.2-vision or openai/gpt-4o-mini"
                    value={globalCustom}
                    disabled={saving}
                    onChange={(e) => setGlobalCustom(e.target.value)}
                    className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none disabled:opacity-50"
                  />
                </div>
              )}

              <p className="font-mono text-[10px] text-dim">
                Effective global model:{" "}
                <span className="text-ink/85">{status?.effective_default_model}</span>
              </p>
            </div>

            {/* Discogs Photo Vision Override */}
            <div className="space-y-2.5 rounded-[2px] border border-ink/[0.12] bg-surface/45 p-4">
              <div>
                <label
                  htmlFor="llm-media-art-model-select"
                  className="block font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-ink/90"
                >
                  Discogs Photo Vision Override
                </label>
                <p className="mt-0.5 text-[11px] text-muted">
                  Optional model override for Discogs Photo Scan and AI Auto-Fit circle crops.
                </p>
              </div>
              <select
                id="llm-media-art-model-select"
                aria-label="Discogs Photo Vision Override"
                value={mediaSelect}
                disabled={saving}
                onChange={(e) => setMediaSelect(e.target.value)}
                className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-50"
              >
                <option value="">
                  Inherit global AI default ({status?.effective_default_model || "auto"})
                </option>
                {(status?.available_models ?? []).map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
                <option value={CUSTOM_OPTION}>Custom model ID…</option>
              </select>

              {mediaSelect === CUSTOM_OPTION && (
                <div>
                  <label
                    htmlFor="llm-media-art-model-custom"
                    className="sr-only"
                  >
                    Custom Discogs photo vision model ID
                  </label>
                  <input
                    id="llm-media-art-model-custom"
                    type="text"
                    aria-label="Custom Discogs photo vision model ID"
                    placeholder="e.g. llama3.2-vision or google/gemini-3.5-flash-lite"
                    value={mediaCustom}
                    disabled={saving}
                    onChange={(e) => setMediaCustom(e.target.value)}
                    className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none disabled:opacity-50"
                  />
                </div>
              )}

              <label className="flex items-center gap-2.5 pt-1 text-xs text-ink/90">
                <input
                  type="checkbox"
                  checked={fallbackEnabled}
                  disabled={saving}
                  onChange={(e) => setFallbackEnabled(e.target.checked)}
                  className="accent-[#d6a054]"
                />
                Auto-fallback to AI when CV misses
              </label>
            </div>
          </div>

          {saveError && (
            <div
              role="alert"
              className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2 text-xs text-[#f0b4ab]"
            >
              {saveError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {isDirty && (
              <button
                type="button"
                disabled={saving}
                onClick={handleReset}
                className="rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.05em] text-muted transition hover:border-ink/40 hover:text-ink disabled:opacity-40"
              >
                Reset
              </button>
            )}
            <button
              type="submit"
              data-testid="llm-save-btn"
              disabled={!canSave}
              className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3.5 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {saving ? "Saving..." : "Save AI Settings"}
            </button>
          </div>
        </form>
      )}

      {/* AI Features Overview (all 6 features) */}
      {status && status.features.length > 0 && (
        <div
          data-testid="llm-features-overview"
          className="mt-5 rounded-[2px] border border-ink/[0.12] bg-surface/35"
        >
          <div className="flex items-center justify-between gap-2 border-b border-ink/[0.1] px-3.5 py-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-dim">
              <Sparkles className="h-3 w-3 text-accent" />
              AI Features Overview ({status.features.length})
            </span>
            <span className="font-mono text-[10px] text-dim">Active model</span>
          </div>
          <ul className="divide-y divide-ink/[0.08]">
            {status.features.map((feat) => (
              <li
                key={feat.id}
                data-testid={`llm-feature-row-${feat.id}`}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2 text-xs"
              >
                <span className="text-ink/90">{feat.label}</span>
                <div className="flex items-center gap-2">
                  <code className="font-mono text-[11px] text-ink/85">
                    {configured ? feat.active_model : "—"}
                  </code>
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.05em] ${
                      feat.uses_override
                        ? "border-accent/45 bg-accent/10 text-accent"
                        : "border-ink/[0.14] bg-canvas-deep text-muted"
                    }`}
                  >
                    {feat.uses_override ? "Override" : "Global default"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
