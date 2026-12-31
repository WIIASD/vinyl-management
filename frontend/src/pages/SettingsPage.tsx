import {
  Bell,
  Check,
  Download,
  Image as ImageIcon,
  RefreshCw,
  Save,
  Send,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { LlmSettingsPanel } from "../components/LlmSettingsPanel";
import { MediaAiQueuePanel } from "../components/MediaAiQueuePanel";
import { PlexSettingsPanel } from "../components/PlexSettingsPanel";
import type { PressingStudioTab, StudioQueueSection } from "../components/PressingStudioDrawer";
import { api } from "../lib/api";
import { useReleaseCoverOrigin } from "../lib/transitionOrigin";
import { useSlidingPill } from "../lib/useSlidingPill";
import type { ShowcaseStatusResponse } from "../showcaseTypes";
import type {
  AppSettings,
  JobType,
  LlmStatusResponse,
  MediaArtStatusResponse,
  PriceRefreshMode,
  ReleaseSummary,
  ReleaseTransitionOrigin,
  SettingsSubTab,
  SyncRunRecord,
  SyncStatus,
  TelegramNotificationStatus,
  TelegramTestResponse,
} from "../types";

interface SettingsPageProps {
  syncStatus: SyncStatus | null;
  runs: SyncRunRecord[];
  items?: ReleaseSummary[];
  onTriggerSync: (jobType: JobType) => void;
  onRefreshWantlistBaseline: () => void;
  onSettingsSaved: (next: AppSettings) => void;
  activeSubTab?: SettingsSubTab | null;
  onSelectSubTab?: (subTab: SettingsSubTab) => void;
  initialMediaQueueSection?: StudioQueueSection;
  onOpenRecordStudio?: (releaseId: number, tab: PressingStudioTab, queueIds: number[]) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  onChanged?: () => void;
  sandboxEnabled?: boolean;
  sandboxCount?: number;
  onToggleSandbox?: (enabled: boolean) => void;
  onOpenSandboxDrawer?: () => void;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DEFAULT_RUNS_PREVIEW = 10;

function normalizeSettings(s: AppSettings): AppSettings {
  return {
    ...s,
    archive_title: s.archive_title ?? "",
    show_non_vinyl: s.show_non_vinyl ?? false,
    llm_model: s.llm_model ?? "",
    media_art_enabled: s.media_art_enabled ?? true,
    media_art_ai_fallback: s.media_art_ai_fallback ?? false,
    media_art_ai_model: s.media_art_ai_model ?? "",
    wantlist_restock_only_alerts: s.wantlist_restock_only_alerts ?? true,
    wantlist_grail_tracked_low_alerts: s.wantlist_grail_tracked_low_alerts ?? true,
    telegram_enabled: s.telegram_enabled ?? true,
    telegram_chat_id: s.telegram_chat_id ?? "",
    telegram_thread_id: s.telegram_thread_id ?? null,
    discord_enabled: s.discord_enabled ?? true,
    discord_channel_id: s.discord_channel_id ?? "",
    discord_thread_id: s.discord_thread_id ?? "",
  };
}

function fxRatesEqual(a: Record<string, number>, b: Record<string, number>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k],
  );
}

export function SettingsPage({
  syncStatus,
  runs,
  items = [],
  onTriggerSync,
  onRefreshWantlistBaseline,
  onSettingsSaved,
  activeSubTab,
  onSelectSubTab,
  initialMediaQueueSection = "attention",
  onOpenRecordStudio,
  onPrepareTransition,
  onChanged,
  sandboxEnabled = false,
  sandboxCount = 0,
  onToggleSandbox,
  onOpenSandboxDrawer,
}: SettingsPageProps) {
  const savedForm = useMemo(
    () => (syncStatus?.settings ? normalizeSettings(syncStatus.settings) : null),
    [syncStatus?.settings],
  );

  const [internalSubTab, setInternalSubTab] = useState<SettingsSubTab | null>(null);
  const defaultSubTab: SettingsSubTab =
    syncStatus !== null && !syncStatus.discogs_configured ? "integrations" : "general";
  const currentSubTab: SettingsSubTab =
    activeSubTab ?? (onSelectSubTab ? defaultSubTab : (internalSubTab ?? defaultSubTab));

  const selectSubTab = useCallback(
    (sub: SettingsSubTab) => {
      if (onSelectSubTab) {
        onSelectSubTab(sub);
      } else {
        setInternalSubTab(sub);
      }
    },
    [onSelectSubTab],
  );

  const [form, setForm] = useState<AppSettings | null>(() => savedForm);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showcaseStatus, setShowcaseStatus] = useState<ShowcaseStatusResponse | null>(null);
  const [exportingShowcase, setExportingShowcase] = useState(false);
  const [llmStatus, setLlmStatus] = useState<LlmStatusResponse | null>(null);
  const [notifStatus, setNotifStatus] = useState<TelegramNotificationStatus | null>(null);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [telegramResult, setTelegramResult] = useState<TelegramTestResponse | null>(null);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [testingDiscord, setTestingDiscord] = useState(false);
  const [discordResult, setDiscordResult] = useState<TelegramTestResponse | null>(null);
  const [discordError, setDiscordError] = useState<string | null>(null);
  const [mediaArtStatus, setMediaArtStatus] = useState<MediaArtStatusResponse | null>(null);
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [tabOverflow, setTabOverflow] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });
  const toastTimerRef = useRef<number | null>(null);
  const mediaQueueRootRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(message);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (savedForm) {
      setForm(savedForm);
    }
  }, [savedForm]);

  const refreshNotifStatus = useCallback(() => {
    api
      .getWantlistNotificationStatus()
      .then((res) => setNotifStatus(res))
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
  }, []);

  const refreshLlmStatus = useCallback(() => {
    const fn = api.getLlmStatus;
    if (typeof fn !== "function") return;
    Promise.resolve(fn())
      .then((res) => {
        if (res) setLlmStatus(res);
      })
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
  }, []);

  useEffect(() => {
    let active = true;
    api
      .getShowcaseStatus()
      .then((res) => {
        if (active) setShowcaseStatus(res);
      })
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
    const llmFn = api.getLlmStatus;
    if (typeof llmFn === "function") {
      Promise.resolve(llmFn())
        .then((res) => {
          if (active && res) setLlmStatus(res);
        })
        .catch(() => {
          // Ignore if unavailable in older mock environments
        });
    }
    api
      .getWantlistNotificationStatus()
      .then((res) => {
        if (active) setNotifStatus(res);
      })
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedMediaArtModel = form?.media_art_ai_model ?? "";
  const effectiveGlobalModel =
    llmStatus?.effective_default_model ||
    mediaArtStatus?.effective_default_model ||
    mediaArtStatus?.ai_model ||
    "";
  const effectiveSelectedMediaArtModel = selectedMediaArtModel || effectiveGlobalModel;

  useEffect(() => {
    let active = true;
    const fn = api.getMediaArtStatus;
    if (typeof fn !== "function") return undefined;
    const queryModel = selectedMediaArtModel || llmStatus?.effective_default_model || undefined;
    Promise.resolve(fn(queryModel))
      .then((res) => {
        if (active && res) setMediaArtStatus(res);
      })
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
    return () => {
      active = false;
    };
  }, [selectedMediaArtModel, llmStatus?.effective_default_model]);

  const handleLlmStatusUpdated = useCallback(
    (next: LlmStatusResponse) => {
      setLlmStatus(next);
      setForm((cur) =>
        cur
          ? {
              ...cur,
              llm_model: next.saved_default_model,
              media_art_ai_model: next.media_art_model_override,
              media_art_ai_fallback: next.media_art_ai_fallback,
            }
          : cur,
      );
      if (syncStatus?.settings) {
        onSettingsSaved({
          ...syncStatus.settings,
          llm_model: next.saved_default_model,
          media_art_ai_model: next.media_art_model_override,
          media_art_ai_fallback: next.media_art_ai_fallback,
        });
      }
      const mediaFn = api.getMediaArtStatus;
      if (typeof mediaFn === "function") {
        Promise.resolve(mediaFn(next.effective_media_art_model || undefined))
          .then((res) => {
            if (res) setMediaArtStatus(res);
          })
          .catch(() => {
            // Ignore in partial test stubs
          });
      }
    },
    [syncStatus?.settings, onSettingsSaved],
  );

  const handleExportShowcase = async () => {
    setExportingShowcase(true);
    setError(null);
    try {
      const next = await api.triggerShowcaseExport();
      setShowcaseStatus(next);
      showToast("Showcase exported");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to export showcase");
    } finally {
      setExportingShowcase(false);
    }
  };

  const running = syncStatus?.progress.running ?? false;
  const pct =
    running && syncStatus?.progress.total
      ? Math.round((syncStatus.progress.current / syncStatus.progress.total) * 100)
      : 0;

  const dirtyByTab = useMemo(() => {
    if (!form || !savedForm) {
      return { general: false, sync: false, alerts: false, media: false };
    }
    const general =
      (form.archive_title ?? "") !== (savedForm.archive_title ?? "") ||
      Boolean(form.show_non_vinyl) !== Boolean(savedForm.show_non_vinyl);
    const media =
      (form.media_art_enabled ?? true) !== (savedForm.media_art_enabled ?? true) ||
      (form.media_art_ai_fallback ?? false) !== (savedForm.media_art_ai_fallback ?? false) ||
      (form.media_art_ai_model ?? "") !== (savedForm.media_art_ai_model ?? "");
    const sync =
      form.scheduler_enabled !== savedForm.scheduler_enabled ||
      form.daily_sync_hour !== savedForm.daily_sync_hour ||
      form.daily_sync_minute !== savedForm.daily_sync_minute ||
      form.price_refresh_mode !== savedForm.price_refresh_mode ||
      form.price_refresh_weekday !== savedForm.price_refresh_weekday ||
      form.rolling_batch_size !== savedForm.rolling_batch_size ||
      form.price_floor_usd !== savedForm.price_floor_usd ||
      !fxRatesEqual(form.fx_rates, savedForm.fx_rates);
    const alerts =
      form.wantlist_monitor_enabled !== savedForm.wantlist_monitor_enabled ||
      Boolean(form.wantlist_restock_only_alerts) !==
        Boolean(savedForm.wantlist_restock_only_alerts) ||
      Boolean(form.wantlist_grail_tracked_low_alerts) !==
        Boolean(savedForm.wantlist_grail_tracked_low_alerts) ||
      form.wantlist_high_interval_minutes !== savedForm.wantlist_high_interval_minutes ||
      form.wantlist_normal_interval_minutes !== savedForm.wantlist_normal_interval_minutes ||
      form.wantlist_drop_pct_threshold !== savedForm.wantlist_drop_pct_threshold ||
      form.wantlist_alert_cooldown_hours !== savedForm.wantlist_alert_cooldown_hours ||
      Boolean(form.telegram_enabled) !== Boolean(savedForm.telegram_enabled) ||
      (form.telegram_chat_id ?? "").trim() !== (savedForm.telegram_chat_id ?? "").trim() ||
      (form.telegram_thread_id ?? null) !== (savedForm.telegram_thread_id ?? null) ||
      Boolean(form.discord_enabled) !== Boolean(savedForm.discord_enabled) ||
      (form.discord_channel_id ?? "").trim() !== (savedForm.discord_channel_id ?? "").trim() ||
      (form.discord_thread_id ?? "").trim() !== (savedForm.discord_thread_id ?? "").trim();
    return { general, sync, alerts, media };
  }, [form, savedForm]);

  const dirtyGroups = useMemo(() => {
    const groups: string[] = [];
    if (dirtyByTab.general) groups.push("General");
    if (dirtyByTab.sync) groups.push("Sync & Pricing");
    if (dirtyByTab.alerts) groups.push("Wantlist & Alerts");
    if (dirtyByTab.media) groups.push("Media & AI");
    return groups;
  }, [dirtyByTab]);

  const saveSettings = useCallback(async () => {
    if (!form || saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateSettings(form);
      setForm(normalizeSettings(updated));
      onSettingsSaved(updated);
      refreshNotifStatus();
      refreshLlmStatus();
      setTelegramError(null);
      setDiscordError(null);
      showToast("Settings saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  }, [form, saving, onSettingsSaved, refreshNotifStatus, refreshLlmStatus, showToast]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    void saveSettings();
  };

  const [pendingStudioNav, setPendingStudioNav] = useState<{
    releaseId: number;
    tab: PressingStudioTab;
    queueIds: number[];
  } | null>(null);

  const handleDiscard = () => {
    if (!savedForm) return;
    setForm(savedForm);
    setError(null);
  };

  const handleTestTelegram = async () => {
    setTestingTelegram(true);
    setTelegramError(null);
    setTelegramResult(null);
    try {
      const res = await api.sendTestTelegramAlert();
      setTelegramResult(res);
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : "Failed to send test alert");
    } finally {
      setTestingTelegram(false);
      refreshNotifStatus();
    }
  };

  const handleTestDiscord = async () => {
    setTestingDiscord(true);
    setDiscordError(null);
    setDiscordResult(null);
    try {
      const res = await api.sendTestDiscordAlert();
      setDiscordResult(res);
    } catch (err) {
      setDiscordError(err instanceof Error ? err.message : "Failed to send test embed");
    } finally {
      setTestingDiscord(false);
      refreshNotifStatus();
    }
  };

  const telegramTargetDirty = Boolean(
    form &&
      savedForm &&
      ((form.telegram_chat_id ?? "").trim() !== (savedForm.telegram_chat_id ?? "").trim() ||
        (form.telegram_thread_id ?? null) !== (savedForm.telegram_thread_id ?? null)),
  );

  const discordStatus = notifStatus?.discord ?? null;
  const discordMode: "bot" | "webhook" | "none" =
    discordStatus?.delivery_mode ??
    (discordStatus?.bot_configured && discordStatus?.channel_configured
      ? "bot"
      : discordStatus?.webhook_configured
        ? "webhook"
        : "none");
  const discordTargetDirty = Boolean(
    form &&
      savedForm &&
      ((form.discord_channel_id ?? "").trim() !== (savedForm.discord_channel_id ?? "").trim() ||
        (form.discord_thread_id ?? "").trim() !== (savedForm.discord_thread_id ?? "").trim()),
  );
  const discordCanSendTest =
    (Boolean(discordStatus?.bot_configured) && Boolean(discordStatus?.channel_configured)) ||
    Boolean(discordStatus?.webhook_configured);

  const telegramStatusBadge = !notifStatus?.bot_configured
    ? {
        label: "Bot Token Needed",
        cls: "border-ink/[0.16] bg-canvas-deep text-muted",
      }
    : !notifStatus.chat_configured
      ? {
          label: "Chat ID Needed",
          cls: "border-accent/40 bg-accent/10 text-accent",
        }
      : !notifStatus.enabled
        ? {
            label: "Paused",
            cls: "border-accent/35 bg-accent/10 text-accent",
          }
        : {
            label: "Ready",
            cls: "border-gain/35 bg-gain/10 text-gain",
          };

  const discordStatusBadge =
    discordMode === "none"
      ? discordStatus?.bot_configured && !discordStatus?.channel_configured
        ? {
            label: "Channel ID Needed",
            cls: "border-accent/40 bg-accent/10 text-accent",
          }
        : {
            label: "Not Configured",
            cls: "border-ink/[0.16] bg-canvas-deep text-muted",
          }
      : !discordStatus?.enabled
        ? {
            label: "Paused",
            cls: "border-accent/35 bg-accent/10 text-accent",
          }
        : {
            label: "Ready",
            cls: "border-gain/35 bg-gain/10 text-gain",
          };

  const discordModeBadge =
    discordMode === "bot"
      ? {
          label: "Bot · 1-Tap Dismiss",
          cls: discordStatus?.interactive_dismiss_ready
            ? "border-gain/35 bg-gain/10 text-gain"
            : "border-accent/35 bg-accent/10 text-accent",
        }
      : discordMode === "webhook"
        ? {
            label: "Webhook",
            cls: "border-ink/[0.16] bg-canvas-deep text-muted",
          }
        : null;

  const discogsMissing = syncStatus !== null && !syncStatus.discogs_configured;

  const {
    containerRef: subTabPillRef,
    setItemRef: setSubTabItemRef,
    pill: subTabPill,
  } = useSlidingPill<SettingsSubTab>(currentSubTab, [
    dirtyGroups.join(","),
    Boolean(notifStatus?.ready || notifStatus?.discord?.ready),
    discogsMissing,
    running,
  ]);

  useEffect(() => {
    const container = subTabPillRef.current;
    if (!container) return;
    const syncOverflow = () => {
      const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
      const nextLeft = container.scrollLeft > 2;
      const nextRight = maxLeft > 2 && container.scrollLeft < maxLeft - 2;
      setTabOverflow((cur) =>
        cur.left === nextLeft && cur.right === nextRight
          ? cur
          : { left: nextLeft, right: nextRight },
      );
    };
    const ensureActiveVisible = () => {
      if (container.scrollWidth > container.clientWidth) {
        const activeBtn = container.querySelector<HTMLElement>('[aria-selected="true"]');
        if (activeBtn) {
          const targetLeft =
            activeBtn.offsetLeft - (container.clientWidth - activeBtn.offsetWidth) / 2;
          container.scrollLeft = Math.max(
            0,
            Math.min(targetLeft, container.scrollWidth - container.clientWidth),
          );
        }
      }
      syncOverflow();
    };
    ensureActiveVisible();
    container.addEventListener("scroll", syncOverflow, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(ensureActiveVisible);
      observer.observe(container);
    }
    window.addEventListener("resize", ensureActiveVisible);
    return () => {
      container.removeEventListener("scroll", syncOverflow);
      observer?.disconnect();
      window.removeEventListener("resize", ensureActiveVisible);
    };
  }, [currentSubTab, subTabPillRef]);

  const visibleRuns = showAllRuns ? runs : runs.slice(0, DEFAULT_RUNS_PREVIEW);
  const hasMoreRuns = runs.length > DEFAULT_RUNS_PREVIEW;

  const { prepareFromElement: prepareStudioOrigin } = useReleaseCoverOrigin({
    onPrepareTransition,
  });

  const primeStudioTransition = useCallback(
    (releaseId: number) => {
      prepareStudioOrigin(null, releaseId, mediaQueueRootRef.current);
    },
    [prepareStudioOrigin],
  );

  const handleRequestOpenRecordStudio = useCallback(
    (releaseId: number, tab: PressingStudioTab, queueIds: number[]) => {
      if (!onOpenRecordStudio) return;
      if (dirtyGroups.length > 0) {
        setPendingStudioNav({ releaseId, tab, queueIds });
        return;
      }
      primeStudioTransition(releaseId);
      onOpenRecordStudio(releaseId, tab, queueIds);
    },
    [onOpenRecordStudio, dirtyGroups.length, primeStudioTransition],
  );

  const tabMaskStyle = useMemo<CSSProperties | undefined>(() => {
    if (!tabOverflow.left && !tabOverflow.right) return undefined;
    const left = tabOverflow.left ? "transparent 0px, black 28px" : "black 0px";
    const right = tabOverflow.right ? "black calc(100% - 28px), transparent 100%" : "black 100%";
    const gradient = `linear-gradient(to right, ${left}, ${right})`;
    return {
      maskImage: gradient,
      WebkitMaskImage: gradient,
    };
  }, [tabOverflow.left, tabOverflow.right]);

  const tabButtonClass = (tab: SettingsSubTab) =>
    `relative z-10 flex shrink-0 items-center gap-1.5 whitespace-nowrap pb-2 font-mono text-[9.5px] uppercase tracking-[0.02em] transition active:scale-[0.97] sm:pb-2.5 sm:text-[11px] sm:tracking-[0.05em] ${
      currentSubTab === tab
        ? subTabPill.width > 0
          ? "text-ink"
          : "border-b-2 border-accent text-ink"
        : "text-muted hover:text-ink"
    }`;

  return (
    <div className="space-y-5 pb-8 sm:space-y-7">
      {/* Sub-tab bar */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-ink/[0.12]">
        <div className="relative min-w-0 max-w-full flex-1">
          <div
            ref={subTabPillRef}
            role="tablist"
            aria-label="Settings sections"
            style={tabMaskStyle}
            className="relative flex min-w-0 max-w-full items-center gap-2.5 overflow-x-auto [scrollbar-width:none] sm:gap-6 [&::-webkit-scrollbar]:hidden"
          >
          {subTabPill.width > 0 && (
            <span
              aria-hidden="true"
              data-testid="settings-subtab-pill"
              className="nav-pill-indicator pointer-events-none absolute bottom-0 left-0 h-[2px] bg-accent"
              style={{
                width: `${subTabPill.width}px`,
                transform: `translate3d(${subTabPill.left}px, 0, 0)`,
                transition: subTabPill.ready
                  ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), width 280ms cubic-bezier(0.32, 0.72, 0, 1)"
                  : "none",
              }}
            />
          )}

          <button
            ref={setSubTabItemRef("general")}
            type="button"
            role="tab"
            aria-selected={currentSubTab === "general"}
            onClick={() => selectSubTab("general")}
            className={tabButtonClass("general")}
          >
            <SlidersHorizontal className="hidden h-3.5 w-3.5 text-accent sm:block" />
            <span>General</span>
            {dirtyByTab.general && (
              <span
                aria-label="Unsaved changes"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
            )}
          </button>

          <button
            ref={setSubTabItemRef("sync")}
            type="button"
            role="tab"
            aria-selected={currentSubTab === "sync"}
            onClick={() => selectSubTab("sync")}
            className={tabButtonClass("sync")}
          >
            <RefreshCw
              className={`hidden h-3.5 w-3.5 text-accent sm:block ${running ? "animate-spin" : ""}`}
            />
            <span>Sync &amp; Pricing</span>
            {dirtyByTab.sync && (
              <span
                aria-label="Unsaved changes"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
            )}
          </button>

          <button
            ref={setSubTabItemRef("alerts")}
            type="button"
            role="tab"
            aria-selected={currentSubTab === "alerts"}
            onClick={() => selectSubTab("alerts")}
            className={tabButtonClass("alerts")}
          >
            <Bell className="hidden h-3.5 w-3.5 text-accent sm:block" />
            <span>Wantlist &amp; Alerts</span>
            {dirtyByTab.alerts ? (
              <span
                aria-label="Unsaved changes"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
            ) : (
              (notifStatus?.ready || notifStatus?.discord?.ready) && (
                <span
                  aria-label="Push alerts ready"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-gain"
                />
              )
            )}
          </button>

          <button
            ref={setSubTabItemRef("media")}
            type="button"
            role="tab"
            aria-selected={currentSubTab === "media"}
            onClick={() => selectSubTab("media")}
            className={tabButtonClass("media")}
          >
            <ImageIcon className="hidden h-3.5 w-3.5 text-accent sm:block" />
            <span>Media &amp; AI</span>
            {dirtyByTab.media && (
              <span
                aria-label="Unsaved changes"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
            )}
          </button>

          <button
            ref={setSubTabItemRef("integrations")}
            type="button"
            role="tab"
            aria-selected={currentSubTab === "integrations"}
            onClick={() => selectSubTab("integrations")}
            className={tabButtonClass("integrations")}
          >
            <Sparkles className="hidden h-3.5 w-3.5 text-accent sm:block" />
            <span>Integrations</span>
            {discogsMissing && (
              <span
                aria-label="Discogs token missing"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
            )}
          </button>
          </div>
        </div>

        {toast && (
          <span
            role="status"
            aria-live="polite"
            className="mb-2 inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-gain/35 bg-gain/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] text-gain"
          >
            <Check className="h-3 w-3" /> {toast}
          </span>
        )}
      </div>

      {error && (
        <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-4 py-3 text-xs text-[#f0b4ab]">
          {error}
        </div>
      )}

      {/* General Tab */}
      {currentSubTab === "general" && (
        <div role="tabpanel" aria-label="General" className="space-y-5 sm:space-y-7">
          {form && (
            <form onSubmit={handleSave}>
              <section className="border-b border-ink/[0.12] pb-5 sm:pb-7">
                <h2 className="mb-4 font-serif text-lg font-medium text-ink sm:mb-5 sm:text-xl">
                  Library &amp; Display
                </h2>
                <div className="space-y-6">
                  <div className="max-w-md border-b border-ink/[0.1] pb-5">
                    <label
                      htmlFor="settings-archive-title"
                      className="block font-mono text-[10px] uppercase tracking-[0.06em] text-dim"
                    >
                      Archive Title
                    </label>
                    <input
                      id="settings-archive-title"
                      type="text"
                      maxLength={80}
                      placeholder="Vinyl Archive"
                      value={form.archive_title ?? ""}
                      onChange={(e) => setForm({ ...form, archive_title: e.target.value })}
                      className="mt-1.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-2 text-sm text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                    />
                    <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                      Shared across the dashboard header, browser tab, and exported static showcase.
                      Leave blank to reset to default.
                    </p>
                  </div>

                  <div className="max-w-xl">
                    <label className="flex items-center gap-2.5 text-xs text-ink/90">
                      <input
                        type="checkbox"
                        checked={form.show_non_vinyl ?? false}
                        onChange={(e) => setForm({ ...form, show_non_vinyl: e.target.checked })}
                        className="accent-[#d6a054]"
                      />
                      Show CDs, cassettes &amp; other non-vinyl releases
                    </label>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                      Off keeps the shelf, stats, and static showcase vinyl-only. Collector DNA
                      always counts vinyl pressings only.
                    </p>
                  </div>
                </div>
              </section>
            </form>
          )}

          {showcaseStatus?.enabled && (
            <section className="border-b border-ink/[0.12] pb-5 sm:pb-7">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                    Static Showcase Export
                  </h2>
                  <p className="mt-1 font-mono text-[11px] text-muted tabular-nums">
                    {showcaseStatus.record_count} records · {showcaseStatus.cover_count} local
                    covers · Bundle:{" "}
                    <span className={showcaseStatus.bundle_synced ? "text-gain" : "text-dim"}>
                      {showcaseStatus.bundle_synced ? "Synced" : "Pending"}
                    </span>
                    {showcaseStatus.last_exported_at && (
                      <>
                        {" "}
                        · Updated {showcaseStatus.last_exported_at.slice(0, 19).replace("T", " ")}
                      </>
                    )}
                  </p>
                  {showcaseStatus.last_error && (
                    <p className="mt-1 text-xs text-loss">{showcaseStatus.last_error}</p>
                  )}
                </div>
                <button
                  type="button"
                  disabled={exportingShowcase}
                  onClick={handleExportShowcase}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3.5 py-2 font-mono text-[11px] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${exportingShowcase ? "animate-spin" : ""}`} />
                  {exportingShowcase ? "Exporting..." : "Rebuild Now"}
                </button>
              </div>
            </section>
          )}

          {onToggleSandbox && (
            <section
              data-testid="settings-sandbox-section"
              className="border-b border-ink/[0.12] pb-5 sm:pb-7"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                      Developer Sandbox
                    </h2>
                    {sandboxEnabled && (
                      <span className="rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/15 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[#d6a054] tabular-nums">
                        {sandboxCount} active
                      </span>
                    )}
                  </div>
                  <label className="mt-3 flex items-center gap-2.5 text-xs text-ink/90">
                    <input
                      type="checkbox"
                      checked={sandboxEnabled}
                      onChange={(e) => onToggleSandbox(e.target.checked)}
                      className="accent-[#d6a054]"
                    />
                    Enable Developer Sandbox Mode
                  </label>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                    Browser-only mock releases stored in localStorage with zero SQLite or backend
                    writes. You can also launch it directly with{" "}
                    <code className="font-mono text-[10.5px] text-ink/90">?dev=1</code>.
                  </p>
                </div>
                {sandboxEnabled && onOpenSandboxDrawer && (
                  <button
                    type="button"
                    onClick={onOpenSandboxDrawer}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-3.5 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-[#d6a054] transition hover:bg-[#d6a054]/25"
                  >
                    Open Sandbox Drawer
                  </button>
                )}
              </div>
            </section>
          )}

          <section>
            <h2 className="mb-1 font-serif text-lg font-medium text-ink sm:text-xl">
              Backup &amp; Export
            </h2>
            <p className="mb-4 text-xs text-muted">
              Download portable snapshots of your purchase ledger, preorders, unassigned purchases,
              and price history.
            </p>
            <div className="flex flex-wrap gap-2.5">
              <a
                href="/api/export/json"
                download
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3.5 py-2 font-mono text-[11px] text-ink/90 transition hover:border-accent/50 hover:text-accent"
              >
                <Download className="h-3.5 w-3.5" />
                Download JSON Backup
              </a>
              <a
                href="/api/export/csv"
                download
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3.5 py-2 font-mono text-[11px] text-ink/90 transition hover:border-accent/50 hover:text-accent"
              >
                <Download className="h-3.5 w-3.5" />
                Download Purchases CSV
              </a>
            </div>
          </section>
        </div>
      )}

      {/* Sync & Pricing Tab */}
      {currentSubTab === "sync" && (
        <div role="tabpanel" aria-label="Sync & Pricing" className="space-y-5 sm:space-y-7">
          <section className="border-b border-ink/[0.12] pb-5 sm:pb-7">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                  Discogs Sync &amp; Price Refresh
                </h2>
                <p className="mt-1 font-mono text-[11px] text-muted">
                  Account: <span className="text-ink">{syncStatus?.discogs_username || "—"}</span> ·{" "}
                  {syncStatus?.discogs_configured ? (
                    <span className="text-gain">Token configured</span>
                  ) : (
                    <span className="text-loss">Token missing</span>
                  )}{" "}
                  · Scheduler:{" "}
                  <span className={syncStatus?.scheduler_active ? "text-gain" : "text-dim"}>
                    {syncStatus?.scheduler_active ? "Active" : "Paused"}
                  </span>
                </p>
              </div>
              <div className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:gap-2">
                <button
                  type="button"
                  disabled={running || !syncStatus?.discogs_configured}
                  onClick={() => onTriggerSync("light")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2 py-1.5 font-mono text-[10px] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:opacity-40 sm:px-3 sm:py-2 sm:text-[11px]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
                  Light Sync (~5s)
                </button>
                <button
                  type="button"
                  disabled={running || !syncStatus?.discogs_configured}
                  onClick={() => onTriggerSync("prices")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-2 py-1.5 font-mono text-[10px] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40 sm:px-3 sm:py-2 sm:text-[11px]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Refresh All Prices (~2m)
                </button>
                <button
                  type="button"
                  disabled={running || !syncStatus?.discogs_configured}
                  onClick={() => onTriggerSync("full")}
                  className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-[2px] bg-accent px-3.5 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40 sm:col-span-1 sm:py-2"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
                  Full Sync + Prices
                </button>
              </div>
            </div>

            {running && (
              <div className="mt-4 border-l-2 border-accent bg-surface/65 px-4 py-3">
                <div className="mb-1.5 flex items-center justify-between text-xs text-ink">
                  <span>{syncStatus?.progress.message || "Running..."}</span>
                  <span className="font-mono text-accent tabular-nums">
                    {syncStatus?.progress.current}/{syncStatus?.progress.total} ({pct}%)
                  </span>
                </div>
                <div className="h-[2px] w-full overflow-hidden bg-ink/[0.12]">
                  <div
                    className="h-full bg-accent transition-all duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )}
          </section>

          {form && (
            <form onSubmit={handleSave}>
              <section className="border-b border-ink/[0.12] pb-5 sm:pb-7">
                <h2 className="mb-4 font-serif text-lg font-medium text-ink sm:mb-5 sm:text-xl">
                  Scheduler &amp; Valuation
                </h2>
                <div className="space-y-6">
                  <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
                    <label className="order-1 col-span-2 flex items-center gap-2.5 border-b border-ink/[0.1] pb-2 text-xs text-ink/90 sm:order-none sm:col-span-1">
                      <input
                        type="checkbox"
                        checked={form.scheduler_enabled}
                        onChange={(e) => setForm({ ...form, scheduler_enabled: e.target.checked })}
                        className="accent-[#d6a054]"
                      />
                      Enable daily auto-sync ({syncStatus?.timezone || "local"})
                    </label>

                    <label className="order-2 block sm:order-none">
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                        Daily Sync Time (HH:MM)
                      </span>
                      <div className="mt-1 flex gap-2">
                        <input
                          type="number"
                          min={0}
                          max={23}
                          value={form.daily_sync_hour}
                          onChange={(e) =>
                            setForm({ ...form, daily_sync_hour: Number(e.target.value) })
                          }
                          className="min-w-0 flex-1 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none sm:w-20 sm:flex-none"
                        />
                        <input
                          type="number"
                          min={0}
                          max={59}
                          value={form.daily_sync_minute}
                          onChange={(e) =>
                            setForm({ ...form, daily_sync_minute: Number(e.target.value) })
                          }
                          className="min-w-0 flex-1 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none sm:w-20 sm:flex-none"
                        />
                      </div>
                    </label>

                    <label className="order-4 col-span-2 block sm:order-none sm:col-span-1">
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                        Price Refresh Cadence
                      </span>
                      <select
                        value={form.price_refresh_mode}
                        onChange={(e) =>
                          setForm({ ...form, price_refresh_mode: e.target.value as PriceRefreshMode })
                        }
                        className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                      >
                        <option value="daily">Daily full (~1.8 min/day, recommended)</option>
                        <option value="weekly">Weekly full</option>
                        <option value="rolling">Daily rolling batch</option>
                      </select>
                    </label>

                    <label className="order-3 block sm:order-none">
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                        Placeholder Floor (USD)
                      </span>
                      <input
                        type="number"
                        step="0.25"
                        min="0"
                        value={form.price_floor_usd}
                        onChange={(e) =>
                          setForm({ ...form, price_floor_usd: Number(e.target.value) })
                        }
                        className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                      />
                    </label>

                    {form.price_refresh_mode === "weekly" && (
                      <label className="order-5 col-span-2 block sm:order-none sm:col-span-1">
                        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                          Weekly Refresh Day
                        </span>
                        <select
                          value={form.price_refresh_weekday}
                          onChange={(e) =>
                            setForm({ ...form, price_refresh_weekday: Number(e.target.value) })
                          }
                          className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                        >
                          {WEEKDAYS.map((day, idx) => (
                            <option key={day} value={idx}>
                              {day}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {form.price_refresh_mode === "rolling" && (
                      <label className="order-5 col-span-2 block sm:order-none sm:col-span-1">
                        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                          Rolling Batch Size
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={500}
                          value={form.rolling_batch_size}
                          onChange={(e) =>
                            setForm({ ...form, rolling_batch_size: Number(e.target.value) })
                          }
                          className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        />
                      </label>
                    )}
                  </div>

                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                      FX Rates to USD
                    </span>
                    <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-5">
                      {Object.entries(form.fx_rates).map(([code, rate]) => (
                        <label key={code} className="block">
                          <span className="font-mono text-[10px] font-medium text-muted">
                            {code}
                          </span>
                          <input
                            type="number"
                            step="0.0001"
                            min="0.0001"
                            disabled={code === "USD"}
                            value={rate}
                            onChange={(e) =>
                              setForm({
                                ...form,
                                fx_rates: {
                                  ...form.fx_rates,
                                  [code]: Number(e.target.value),
                                },
                              })
                            }
                            className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-50"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            </form>
          )}

          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                Recent Sync Runs
              </h2>
              {hasMoreRuns && (
                <button
                  type="button"
                  onClick={() => setShowAllRuns((v) => !v)}
                  className="rounded-[2px] border border-ink/[0.14] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-muted transition hover:border-accent/50 hover:text-accent"
                >
                  {showAllRuns ? "Show fewer" : `Show all (${runs.length})`}
                </button>
              )}
            </div>
            {runs.length === 0 ? (
              <p className="py-6 text-center text-xs text-dim">No sync runs recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-ink/[0.12] font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                      <th className="py-2.5 pr-3 font-medium">Job</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-3 py-2.5 font-medium">Started</th>
                      <th className="px-3 py-2.5 text-right font-medium">Items</th>
                      <th className="px-3 py-2.5 text-right font-medium">Deep</th>
                      <th className="px-3 py-2.5 text-right font-medium">Prices</th>
                      <th className="px-3 py-2.5 text-right font-medium">New</th>
                      <th className="py-2.5 pl-3 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink/[0.08]">
                    {visibleRuns.map((r) => (
                      <tr key={r.id} className="transition hover:bg-surface/50">
                        <td className="py-2.5 pr-3 font-mono text-ink">{r.job_type}</td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase ${
                              r.status === "success"
                                ? "border-gain/35 bg-gain/10 text-gain"
                                : r.status === "failed"
                                  ? "border-loss/35 bg-loss/10 text-loss"
                                  : "border-accent/35 bg-accent/10 text-accent"
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-muted">
                          {r.started_at.slice(0, 19).replace("T", " ")}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-ink/90 tabular-nums">
                          {r.items_synced}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-ink/90 tabular-nums">
                          {r.deep_fetched}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-ink/90 tabular-nums">
                          {r.prices_refreshed}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-ink/90 tabular-nums">
                          {r.new_releases}
                        </td>
                        <td className="max-w-[260px] truncate py-2.5 pl-3 text-[11px] text-muted">
                          {r.error_message || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Wantlist & Alerts Tab */}
      {currentSubTab === "alerts" && (
        <div role="tabpanel" aria-label="Wantlist & Alerts">
          {form ? (
            <form onSubmit={handleSave} className="space-y-5 sm:space-y-7">
              <section className="border-b border-ink/[0.12] pb-5 sm:pb-7">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                      Wantlist Price Monitor
                    </h2>
                    <p className="mt-1 text-[11px] text-muted">
                      Tiered background polling via Discogs marketplace stats (change-only history).
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!syncStatus?.discogs_configured}
                    onClick={onRefreshWantlistBaseline}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-3 py-1.5 font-mono text-[11px] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Run Silent Baseline Seed
                  </button>
                </div>
                <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-ink/[0.1] pb-3">
                  <label className="flex items-center gap-2.5 text-xs text-ink/90">
                    <input
                      type="checkbox"
                      checked={form.wantlist_monitor_enabled}
                      onChange={(e) =>
                        setForm({ ...form, wantlist_monitor_enabled: e.target.checked })
                      }
                      className="accent-[#d6a054]"
                    />
                    Enable monitor
                  </label>
                  <label className="flex items-center gap-2.5 text-xs text-ink/90">
                    <input
                      type="checkbox"
                      checked={form.wantlist_restock_only_alerts ?? true}
                      onChange={(e) =>
                        setForm({ ...form, wantlist_restock_only_alerts: e.target.checked })
                      }
                      className="accent-[#d6a054]"
                    />
                    Restock alerts only (0 → 1+)
                  </label>
                  <label
                    className="flex items-center gap-2.5 text-xs text-ink/90"
                    title="Also alert on High-priority (Grail) items when the lowest listing beats the previous tracked low by at least 5% and $5."
                  >
                    <input
                      type="checkbox"
                      checked={form.wantlist_grail_tracked_low_alerts ?? true}
                      onChange={(e) =>
                        setForm({ ...form, wantlist_grail_tracked_low_alerts: e.target.checked })
                      }
                      className="accent-[#d6a054]"
                    />
                    Grail tracked lows (≥5% &amp; ≥$5)
                  </label>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      High Interval (min)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={form.wantlist_high_interval_minutes}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          wantlist_high_interval_minutes: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      Normal Interval (min)
                    </span>
                    <input
                      type="number"
                      min={5}
                      max={1440}
                      value={form.wantlist_normal_interval_minutes}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          wantlist_normal_interval_minutes: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      Drop Alert Threshold (%)
                    </span>
                    <input
                      type="number"
                      step="1"
                      min={1}
                      max={95}
                      value={form.wantlist_drop_pct_threshold}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          wantlist_drop_pct_threshold: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      Alert Cooldown (hrs)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={720}
                      value={form.wantlist_alert_cooldown_hours}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          wantlist_alert_cooldown_hours: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </label>
                </div>
              </section>

              <section className="border-b border-ink/[0.12] pb-5 sm:pb-7">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                        Telegram Push Alerts
                      </h2>
                      <span
                        className={`inline-flex items-center rounded-[2px] border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] ${telegramStatusBadge.cls}`}
                      >
                        {telegramStatusBadge.label}
                      </span>
                      {notifStatus?.ready && (
                        <span
                          className={`inline-flex items-center rounded-[2px] border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] ${
                            notifStatus.interactive_dismiss_ready
                              ? "border-gain/35 bg-gain/10 text-gain"
                              : "border-ink/[0.16] bg-canvas-deep text-muted"
                          }`}
                        >
                          {notifStatus.interactive_dismiss_ready
                            ? "1-Tap Dismiss"
                            : "Poller waiting"}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-muted">
                      Send cover-art wantlist deal alerts (with automatic text fallback) to a
                      Telegram chat or forum topic.
                    </p>
                  </div>
                  <div className="flex flex-col items-start gap-1 sm:items-end">
                    <button
                      type="button"
                      disabled={
                        !notifStatus?.bot_configured ||
                        !notifStatus?.chat_configured ||
                        testingTelegram ||
                        telegramTargetDirty
                      }
                      onClick={handleTestTelegram}
                      className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-3 py-1.5 font-mono text-[11px] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {testingTelegram ? "Sending..." : "Send Test Alert"}
                    </button>
                    {telegramTargetDirty && (
                      <span className="font-mono text-[10px] text-accent">
                        Save settings first to test changes
                      </span>
                    )}
                  </div>
                </div>

                <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-ink/[0.1] pb-3">
                  <label className="flex items-center gap-2.5 text-xs text-ink/90">
                    <input
                      type="checkbox"
                      checked={form.telegram_enabled ?? true}
                      onChange={(e) =>
                        setForm({ ...form, telegram_enabled: e.target.checked })
                      }
                      className="accent-[#d6a054]"
                    />
                    Enable Telegram wantlist alerts
                  </label>
                  {notifStatus?.chat_id_source === "env" && notifStatus.chat_id_masked && (
                    <span className="font-mono text-[10px] text-dim">
                      Env Chat ID: {notifStatus.chat_id_masked}
                    </span>
                  )}
                  {notifStatus?.thread_id_source === "env" &&
                    notifStatus.effective_thread_id !== null && (
                      <span className="font-mono text-[10px] text-dim">
                        Env Topic ID: {notifStatus.effective_thread_id}
                      </span>
                    )}
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      Chat ID
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder={
                        notifStatus?.chat_id_source === "env" && notifStatus.chat_id_masked
                          ? `Using env (${notifStatus.chat_id_masked})`
                          : "-1001234567890"
                      }
                      value={form.telegram_chat_id ?? ""}
                      onChange={(e) =>
                        setForm({ ...form, telegram_chat_id: e.target.value })
                      }
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                    />
                    <span className="mt-1 block text-[10px] text-dim">
                      Overrides TELEGRAM_CHAT_ID when set; leave blank to inherit env.
                    </span>
                  </label>
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      Topic / Thread ID (optional)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={2147483647}
                      placeholder={
                        notifStatus?.thread_id_source === "env" &&
                        notifStatus.effective_thread_id !== null
                          ? `Using env (${notifStatus.effective_thread_id})`
                          : "Optional forum topic ID"
                      }
                      value={form.telegram_thread_id ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        setForm({
                          ...form,
                          telegram_thread_id: raw === "" ? null : Number(raw),
                        });
                      }}
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                    />
                    <span className="mt-1 block text-[10px] text-dim">
                      Blank clears override (inherits TELEGRAM_THREAD_ID if set).
                    </span>
                  </label>
                </div>

                {!notifStatus?.bot_configured && (
                  <div className="mt-4 rounded-[2px] border border-ink/[0.12] bg-surface/45 px-3.5 py-2.5 text-[11px] leading-relaxed text-muted">
                    Bot token is env-only and never stored in SQLite. Set{" "}
                    <code className="font-mono text-[10px] text-ink">TELEGRAM_ENV_FILE</code> or{" "}
                    <code className="font-mono text-[10px] text-ink">TELEGRAM_BOT_TOKEN</code> (plus
                    optional{" "}
                    <code className="font-mono text-[10px] text-ink">TELEGRAM_CHAT_ID</code>,{" "}
                    <code className="font-mono text-[10px] text-ink">TELEGRAM_THREAD_ID</code>,{" "}
                    <code className="font-mono text-[10px] text-ink">APP_PUBLIC_URL</code>) and
                    restart the container.
                  </div>
                )}

                {telegramResult && (
                  <div
                    role="status"
                    className="mt-3 rounded-[2px] border border-gain/35 border-l-2 border-l-gain bg-gain/10 px-3.5 py-2 text-xs text-gain"
                  >
                    {telegramResult.detail}
                    {telegramResult.sent_at && (
                      <span className="ml-2 font-mono text-[10px] text-gain/80">
                        {telegramResult.sent_at.slice(0, 19).replace("T", " ")}
                      </span>
                    )}
                  </div>
                )}

                {telegramError && (
                  <div
                    role="alert"
                    className="mt-3 rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2 text-xs text-[#f0b4ab]"
                  >
                    {telegramError}
                  </div>
                )}

                {notifStatus?.last_status && (
                  <p className="mt-3 font-mono text-[10px] text-muted">
                    Last delivery:{" "}
                    <span
                      className={
                        notifStatus.last_status === "sent"
                          ? "text-gain"
                          : notifStatus.last_status === "failed"
                            ? "text-loss"
                            : "text-dim"
                      }
                    >
                      {notifStatus.last_status}
                    </span>
                    {notifStatus.last_sent_at && (
                      <> · {notifStatus.last_sent_at.slice(0, 19).replace("T", " ")}</>
                    )}
                    {notifStatus.last_error && (
                      <span className="ml-1 text-loss">— {notifStatus.last_error}</span>
                    )}
                  </p>
                )}
              </section>

              <section>
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                        Discord Alerts
                      </h2>
                      <span
                        className={`inline-flex items-center rounded-[2px] border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] ${discordStatusBadge.cls}`}
                      >
                        {discordStatusBadge.label}
                      </span>
                      {discordModeBadge && (
                        <span
                          className={`inline-flex items-center rounded-[2px] border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] ${discordModeBadge.cls}`}
                        >
                          {discordModeBadge.label}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-muted">
                      Send rich embed wantlist deal alerts with album cover thumbnails to a Discord
                      channel or forum thread. Bot mode adds 1-tap Dismiss buttons via outbound
                      Gateway.
                    </p>
                  </div>
                  <div className="flex flex-col items-start gap-1 sm:items-end">
                    <button
                      type="button"
                      disabled={!discordCanSendTest || testingDiscord || discordTargetDirty}
                      onClick={handleTestDiscord}
                      className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-3 py-1.5 font-mono text-[11px] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {testingDiscord ? "Sending..." : "Send Test Embed"}
                    </button>
                    {discordTargetDirty && (
                      <span className="font-mono text-[10px] text-accent">
                        Save settings first to test changes
                      </span>
                    )}
                  </div>
                </div>

                <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-ink/[0.1] pb-3">
                  <label className="flex items-center gap-2.5 text-xs text-ink/90">
                    <input
                      type="checkbox"
                      checked={form.discord_enabled ?? true}
                      onChange={(e) =>
                        setForm({ ...form, discord_enabled: e.target.checked })
                      }
                      className="accent-[#d6a054]"
                    />
                    Enable Discord wantlist alerts
                  </label>
                  {discordStatus?.bot_configured && discordStatus.enabled && (
                    <span
                      className={`font-mono text-[10px] ${
                        discordStatus.gateway_connected ? "text-gain" : "text-dim"
                      }`}
                    >
                      {discordStatus.gateway_connected ? "Gateway connected" : "Gateway waiting"}
                    </span>
                  )}
                  {discordStatus?.channel_id_source === "env" &&
                    discordStatus.effective_channel_id && (
                      <span className="font-mono text-[10px] text-dim">
                        Env Channel ID: {discordStatus.effective_channel_id}
                      </span>
                    )}
                  {discordStatus?.thread_id_source === "env" &&
                    discordStatus.effective_thread_id && (
                      <span className="font-mono text-[10px] text-dim">
                        Env Thread ID: {discordStatus.effective_thread_id}
                      </span>
                    )}
                  {discordStatus?.webhook_configured && discordStatus.webhook_id_masked && (
                    <span className="font-mono text-[10px] text-dim">
                      Webhook ID: {discordStatus.webhook_id_masked}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      Channel ID
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder={
                        discordStatus?.channel_id_source === "env" &&
                        discordStatus.effective_channel_id
                          ? `Using env (${discordStatus.effective_channel_id})`
                          : "1234567890123456789"
                      }
                      value={form.discord_channel_id ?? ""}
                      onChange={(e) =>
                        setForm({ ...form, discord_channel_id: e.target.value })
                      }
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                    />
                    <span className="mt-1 block text-[10px] text-dim">
                      Required for Bot mode; overrides DISCORD_CHANNEL_ID when set.
                    </span>
                  </label>
                  <label className="block">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                      Forum / Thread ID (optional)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder={
                        discordStatus?.thread_id_source === "env" &&
                        discordStatus.effective_thread_id
                          ? `Using env (${discordStatus.effective_thread_id})`
                          : "Optional forum or thread ID"
                      }
                      value={form.discord_thread_id ?? ""}
                      onChange={(e) =>
                        setForm({ ...form, discord_thread_id: e.target.value })
                      }
                      className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                    />
                    <span className="mt-1 block text-[10px] text-dim">
                      Blank clears override (inherits DISCORD_THREAD_ID if set).
                    </span>
                  </label>
                </div>

                {!discordStatus?.bot_configured && !discordStatus?.webhook_configured && (
                  <div className="mt-4 rounded-[2px] border border-ink/[0.12] bg-surface/45 px-3.5 py-2.5 text-[11px] leading-relaxed text-muted">
                    Tokens and webhook URLs are env-only and never stored in SQLite. Set{" "}
                    <code className="font-mono text-[10px] text-ink">DISCORD_ENV_FILE</code> or{" "}
                    <code className="font-mono text-[10px] text-ink">DISCORD_BOT_TOKEN</code> +{" "}
                    <code className="font-mono text-[10px] text-ink">DISCORD_CHANNEL_ID</code> for
                    1-tap Dismiss buttons via outbound Gateway (or{" "}
                    <code className="font-mono text-[10px] text-ink">DISCORD_WEBHOOK_URL</code> as
                    a webhook-only fallback), then restart the container.
                  </div>
                )}

                {discordStatus?.bot_configured && !discordStatus?.channel_configured && (
                  <div className="mt-4 rounded-[2px] border border-accent/35 bg-accent/10 px-3.5 py-2.5 text-[11px] leading-relaxed text-accent">
                    Bot token detected. Enter a target Channel ID (or Forum / Thread ID) above and
                    save, or set{" "}
                    <code className="font-mono text-[10px] text-ink">DISCORD_CHANNEL_ID</code>.
                  </div>
                )}

                {discordResult && (
                  <div
                    role="status"
                    className="mt-3 rounded-[2px] border border-gain/35 border-l-2 border-l-gain bg-gain/10 px-3.5 py-2 text-xs text-gain"
                  >
                    {discordResult.detail}
                    {discordResult.sent_at && (
                      <span className="ml-2 font-mono text-[10px] text-gain/80">
                        {discordResult.sent_at.slice(0, 19).replace("T", " ")}
                      </span>
                    )}
                  </div>
                )}

                {discordError && (
                  <div
                    role="alert"
                    className="mt-3 rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2 text-xs text-[#f0b4ab]"
                  >
                    {discordError}
                  </div>
                )}

                {discordStatus?.last_status && (
                  <p className="mt-3 font-mono text-[10px] text-muted">
                    Last delivery:{" "}
                    <span
                      className={
                        discordStatus.last_status === "sent"
                          ? "text-gain"
                          : discordStatus.last_status === "failed"
                            ? "text-loss"
                            : "text-dim"
                      }
                    >
                      {discordStatus.last_status}
                    </span>
                    {discordStatus.last_sent_at && (
                      <> · {discordStatus.last_sent_at.slice(0, 19).replace("T", " ")}</>
                    )}
                    {discordStatus.last_error && (
                      <span className="ml-1 text-loss">— {discordStatus.last_error}</span>
                    )}
                  </p>
                )}
              </section>
            </form>
          ) : (
            <p className="py-6 text-center text-xs text-dim">Loading alert settings...</p>
          )}
        </div>
      )}

      {/* Media & AI Tab */}
      {currentSubTab === "media" && (
        <div role="tabpanel" aria-label="Media & AI" className="space-y-5 sm:space-y-7">
          {form && (
            <form onSubmit={handleSave}>
              <section
                data-testid="settings-media-defaults-section"
                className="border-b border-ink/[0.12] pb-5 sm:pb-6"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                      Defaults
                    </h2>
                    {mediaArtStatus?.llm_configured && (
                      <span className="rounded-[2px] border border-gain/35 bg-gain/10 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-gain">
                        AI Ready
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    data-testid="media-manage-ai-settings-btn"
                    onClick={() => selectSubTab("integrations")}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] text-ink/90 transition hover:border-accent/55 hover:text-accent"
                  >
                    Manage AI &amp; provider settings →
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
                  <div className="space-y-3">
                    <div>
                      <label className="flex items-center gap-2.5 text-xs text-ink/90">
                        <input
                          type="checkbox"
                          checked={form.media_art_enabled ?? true}
                          onChange={(e) =>
                            setForm({ ...form, media_art_enabled: e.target.checked })
                          }
                          className="accent-[#d6a054]"
                        />
                        Use label, disc, tape-shell &amp; back-cover photos from Discogs
                      </label>
                      <p className="mt-1 pl-6 text-[11px] leading-relaxed text-muted">
                        Off reverts to drawn art on the detail stage and static showcase.
                      </p>
                    </div>

                    {mediaArtStatus?.llm_configured && (
                      <div>
                        <label className="flex items-center gap-2.5 text-xs text-ink/90">
                          <input
                            type="checkbox"
                            checked={form.media_art_ai_fallback ?? false}
                            onChange={(e) =>
                              setForm({ ...form, media_art_ai_fallback: e.target.checked })
                            }
                            className="accent-[#d6a054]"
                          />
                          Auto-run AI fallback when keyless scan is incomplete
                        </label>
                        <p className="mt-1 pl-6 text-[11px] leading-relaxed text-muted">
                          Retries incomplete galleries with{" "}
                          <span className="text-ink/90">
                            {mediaArtStatus.available_models.find(
                              (m) => m.id === effectiveSelectedMediaArtModel,
                            )?.label ??
                              (effectiveSelectedMediaArtModel || "global AI default")}
                          </span>
                          .
                        </p>
                      </div>
                    )}
                  </div>

                  <div>
                    {mediaArtStatus?.llm_configured ? (
                      <div>
                        <label
                          htmlFor="settings-media-art-ai-model"
                          className="block font-mono text-[10px] uppercase tracking-[0.06em] text-dim"
                        >
                          Discogs Photo Vision model
                        </label>
                        <select
                          id="settings-media-art-ai-model"
                          aria-label="Discogs Photo Vision model"
                          value={selectedMediaArtModel}
                          onChange={(e) =>
                            setForm({ ...form, media_art_ai_model: e.target.value })
                          }
                          className="mt-1.5 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                        >
                          <option value="">
                            Use global AI default ({effectiveGlobalModel || "server default"})
                          </option>
                          {mediaArtStatus.available_models.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.hint ? `${opt.label} — ${opt.hint}` : opt.label}
                            </option>
                          ))}
                          {selectedMediaArtModel &&
                            !mediaArtStatus.available_models.some(
                              (m) => m.id === selectedMediaArtModel,
                            ) && (
                              <option value={selectedMediaArtModel}>
                                {selectedMediaArtModel} (custom)
                              </option>
                            )}
                        </select>
                      </div>
                    ) : (
                      <p className="text-[11px] leading-relaxed text-muted">
                        Set <code className="font-mono text-[10.5px] text-ink/90">LLM_API_KEY</code>{" "}
                        or <code className="font-mono text-[10.5px] text-ink/90">LLM_ENV_FILE</code>{" "}
                        to unlock optional vision-assisted disc, label, and back-cover detection.
                      </p>
                    )}
                  </div>
                </div>
              </section>
            </form>
          )}

          <div ref={mediaQueueRootRef}>
            <MediaAiQueuePanel
              initialSection={initialMediaQueueSection}
              items={items}
              discogsConfigured={Boolean(syncStatus?.discogs_configured)}
              defaultAiModel={
                (savedForm?.media_art_ai_model ?? "").trim() ||
                llmStatus?.effective_media_art_model ||
                null
              }
              onOpenIntegrations={() => selectSubTab("integrations")}
              onOpenRecordStudio={onOpenRecordStudio ? handleRequestOpenRecordStudio : undefined}
              onPrepareTransition={dirtyGroups.length === 0 ? onPrepareTransition : undefined}
              onChanged={onChanged}
            />
          </div>
        </div>
      )}

      {/* Integrations Tab */}
      {currentSubTab === "integrations" && (
        <div role="tabpanel" aria-label="Integrations" className="space-y-5 sm:space-y-7">
          <section className="border-b border-ink/[0.12] pb-5 sm:pb-7">
            <h2 className="mb-4 font-serif text-lg font-medium text-ink sm:text-xl">
              Connection Status Overview
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-[2px] border border-ink/[0.12] bg-surface/45 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                    Discogs API
                  </span>
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] ${
                      syncStatus?.discogs_configured
                        ? "border-gain/35 bg-gain/10 text-gain"
                        : "border-loss/35 bg-loss/10 text-loss"
                    }`}
                  >
                    {syncStatus?.discogs_configured ? "Configured" : "Not Configured"}
                  </span>
                </div>
                <p className="mt-2 truncate font-mono text-[11px] text-ink/90">
                  {syncStatus?.discogs_configured
                    ? syncStatus.discogs_username || "Token active"
                    : "Set DISCOGS_TOKEN"}
                </p>
                <p className="mt-0.5 text-[11px] text-muted">
                  {syncStatus?.discogs_configured
                    ? syncStatus.scheduler_active
                      ? "Daily scheduler active"
                      : "Daily scheduler paused"
                    : "Required for sync & wantlist"}
                </p>
              </div>

              <div className="rounded-[2px] border border-ink/[0.12] bg-surface/45 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                    Telegram Bot
                  </span>
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] ${telegramStatusBadge.cls}`}
                  >
                    {telegramStatusBadge.label}
                  </span>
                </div>
                <p className="mt-2 truncate font-mono text-[11px] text-ink/90">
                  {notifStatus?.bot_configured
                    ? notifStatus.chat_id_masked
                      ? `Chat ${notifStatus.chat_id_masked}`
                      : "Bot token set"
                    : "Not configured"}
                </p>
                <p className="mt-0.5 text-[11px] text-muted">
                  {notifStatus?.ready
                    ? notifStatus.interactive_dismiss_ready
                      ? "Push alerts + 1-tap dismiss"
                      : notifStatus.effective_thread_id !== null
                        ? `Topic #${notifStatus.effective_thread_id}`
                        : "Push alerts ready"
                    : "Env-only via TELEGRAM_ENV_FILE"}
                </p>
              </div>

              <div className="rounded-[2px] border border-ink/[0.12] bg-surface/45 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                    Discord Alerts
                  </span>
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] ${discordStatusBadge.cls}`}
                  >
                    {discordStatusBadge.label}
                  </span>
                </div>
                <p className="mt-2 truncate font-mono text-[11px] text-ink/90">
                  {discordMode === "bot"
                    ? discordStatus?.effective_thread_id
                      ? `Thread #${discordStatus.effective_thread_id}`
                      : discordStatus?.effective_channel_id
                        ? `Channel #${discordStatus.effective_channel_id}`
                        : "Bot mode active"
                    : discordStatus?.webhook_configured
                      ? discordStatus.webhook_id_masked
                        ? `Webhook ${discordStatus.webhook_id_masked}`
                        : "Webhook set"
                      : discordStatus?.bot_configured
                        ? "Bot token set"
                        : "Not configured"}
                </p>
                <p className="mt-0.5 text-[11px] text-muted">
                  {discordMode === "bot"
                    ? discordStatus?.gateway_connected
                      ? "Bot · 1-Tap Dismiss"
                      : "Bot · Gateway waiting"
                    : discordMode === "webhook"
                      ? discordStatus?.effective_thread_id
                        ? `Webhook · Thread #${discordStatus.effective_thread_id}`
                        : "Webhook fallback"
                      : "Env-only via DISCORD_ENV_FILE"}
                </p>
              </div>

              <div className="rounded-[2px] border border-ink/[0.12] bg-surface/45 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                    Static Showcase
                  </span>
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] ${
                      showcaseStatus?.enabled
                        ? showcaseStatus.bundle_synced
                          ? "border-gain/35 bg-gain/10 text-gain"
                          : "border-accent/35 bg-accent/10 text-accent"
                        : "border-ink/[0.14] bg-canvas-deep text-muted"
                    }`}
                  >
                    {showcaseStatus?.enabled
                      ? showcaseStatus.bundle_synced
                        ? "Synced"
                        : "Pending"
                      : "Disabled"}
                  </span>
                </div>
                <p className="mt-2 truncate font-mono text-[11px] text-ink/90 tabular-nums">
                  {showcaseStatus?.enabled
                    ? `${showcaseStatus.record_count} records · ${showcaseStatus.cover_count} covers`
                    : "Export inactive"}
                </p>
                <p className="mt-0.5 text-[11px] text-muted">
                  {showcaseStatus?.enabled
                    ? "Zero-API static bundle"
                    : "Set SHOWCASE_EXPORT_DIR"}
                </p>
              </div>
            </div>
          </section>

          <LlmSettingsPanel status={llmStatus} onStatusUpdated={handleLlmStatusUpdated} />

          <PlexSettingsPanel />

          <section data-testid="keyless-vs-ai-panel">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                  Keyless Core vs. Optional AI
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Every core listening-room feature runs with only a Discogs token — LLM keys are
                  strictly opt-in.
                </p>
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-[2px] border border-gain/25 bg-surface/45 px-4 py-3.5">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-gain">
                  Included with Discogs Token Only (Zero AI Keys)
                </p>
                <ul className="mt-2.5 space-y-1.5 text-xs text-ink/90">
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Collection sync &amp; walnut shelves</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Gatefold vinyl physics &amp; pressing overrides</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Numbered editions tracking</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Deterministic HD cover search (iTunes, Deezer, Discogs Master)</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Apple Music 30s/90s track previews</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Wantlist price monitor &amp; restock alerts</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Manual ledger &amp; direct receipt archiving</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Zero-API static showcase export</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gain" />
                    <span>Keyless Discogs photo scanning (labels, discs, shells &amp; back covers)</span>
                  </li>
                </ul>
              </div>
              <div className="rounded-[2px] border border-ink/[0.12] bg-surface/45 px-4 py-3.5">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-accent">
                  Optional AI Add-ons (6 Features · LLM_API_KEY)
                </p>
                <ul className="mt-2.5 space-y-1.5 text-xs text-ink/90">
                  <li className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>AI Discogs Photo Scan (Labels, Discs, Shells &amp; Back Covers)</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>AI Discogs Photo Auto-Fit &amp; Auto-Crop</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>AI Receipt Intake &amp; Pre-order OCR</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>AI Franchise Auto-Tagging</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>AI Track Preview Fallback</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>Year in Vinyl AI Liner Notes</span>
                  </li>
                </ul>
                <p className="mt-3 border-t border-ink/[0.08] pt-2.5 font-mono text-[10px] leading-relaxed text-dim">
                  Manage active provider, default model, and photo override in{" "}
                  <span className="text-muted">AI / LLM Provider &amp; Models</span> above.
                </p>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Sticky Save / Discard Bar */}
      {form && dirtyGroups.length > 0 && (
        <div
          data-testid="settings-sticky-save-bar"
          role="region"
          aria-label="Unsaved settings changes"
          className="sticky bottom-3 z-20 mt-6 rounded-[3px] border border-[#d6a054]/55 bg-[#19140f] px-4 py-3 shadow-[0_6px_0_rgba(0,0,0,0.4)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />
              <div className="min-w-0 text-xs">
                <span className="font-medium text-ink">Unsaved changes</span>
                <span className="mx-1.5 text-dim" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono text-[10.5px] text-accent">
                  {dirtyGroups.join(" · ")}
                </span>
              </div>
            </div>
            <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
              <button
                type="button"
                disabled={saving}
                onClick={handleDiscard}
                className="rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.05em] text-ink/90 transition hover:border-ink/40 hover:text-ink disabled:opacity-40"
              >
                Discard
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveSettings()}
                className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3.5 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? "Saving..." : "Save Settings"}
              </button>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={pendingStudioNav !== null}
        title="Discard unsaved settings?"
        description={`You have unsaved changes in ${dirtyGroups.join(", ")}. Opening Release Studio will discard them.`}
        confirmLabel="Discard & Open Studio"
        danger={false}
        onConfirm={() => {
          const target = pendingStudioNav;
          setPendingStudioNav(null);
          handleDiscard();
          if (target && onOpenRecordStudio) {
            primeStudioTransition(target.releaseId);
            onOpenRecordStudio(target.releaseId, target.tab, target.queueIds);
          }
        }}
        onCancel={() => setPendingStudioNav(null)}
      />
    </div>
  );
}
