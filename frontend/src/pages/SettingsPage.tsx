import {
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Images,
  Loader2,
  Music2,
  RefreshCw,
  Save,
  Send,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoverArt } from "../components/CoverArt";
import { CoverAuditModal } from "../components/CoverAuditModal";
import { MediaArtReviewLightbox } from "../components/MediaArtReviewLightbox";
import { PlexSettingsPanel } from "../components/PlexSettingsPanel";
import { PreviewCurationPanel } from "../components/PreviewCurationPanel";
import type { MediaHubSection } from "../components/PressingStudioDrawer";
import { api } from "../lib/api";
import { useSlidingPill } from "../lib/useSlidingPill";
import type { ShowcaseStatusResponse } from "../showcaseTypes";
import type {
  AppSettings,
  JobType,
  MediaArtAIReviewCategory,
  MediaArtAIReviewItem,
  MediaArtAIReviewResponse,
  MediaArtStatusResponse,
  PreviewStatusResponse,
  PriceRefreshMode,
  ReleaseSummary,
  SettingsSubTab,
  SyncRunRecord,
  SyncStatus,
  TelegramNotificationStatus,
  TelegramTestResponse,
  TriageStatusResponse,
} from "../types";

interface SettingsPageProps {
  syncStatus: SyncStatus | null;
  runs: SyncRunRecord[];
  items?: ReleaseSummary[];
  onChanged?: () => void;
  onTriggerSync: (jobType: JobType) => void;
  onRefreshWantlistBaseline: () => void;
  onSettingsSaved: (next: AppSettings) => void;
  activeSubTab?: SettingsSubTab | null;
  onSelectSubTab?: (subTab: SettingsSubTab) => void;
  initialMediaSection?: MediaHubSection | null;
  onMediaSectionConsumed?: () => void;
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
    media_art_enabled: s.media_art_enabled ?? true,
    media_art_ai_fallback: s.media_art_ai_fallback ?? false,
    media_art_ai_model: s.media_art_ai_model ?? "google/gemini-3.5-flash-lite",
    wantlist_restock_only_alerts: s.wantlist_restock_only_alerts ?? true,
    wantlist_grail_tracked_low_alerts: s.wantlist_grail_tracked_low_alerts ?? true,
    telegram_enabled: s.telegram_enabled ?? true,
    telegram_chat_id: s.telegram_chat_id ?? "",
    telegram_thread_id: s.telegram_thread_id ?? null,
    discord_enabled: s.discord_enabled ?? true,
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
  onChanged,
  onTriggerSync,
  onRefreshWantlistBaseline,
  onSettingsSaved,
  activeSubTab,
  onSelectSubTab,
  initialMediaSection = null,
  onMediaSectionConsumed,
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
  const [triageStatus, setTriageStatus] = useState<TriageStatusResponse | null>(null);
  const [notifStatus, setNotifStatus] = useState<TelegramNotificationStatus | null>(null);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [telegramResult, setTelegramResult] = useState<TelegramTestResponse | null>(null);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [testingDiscord, setTestingDiscord] = useState(false);
  const [discordResult, setDiscordResult] = useState<TelegramTestResponse | null>(null);
  const [discordError, setDiscordError] = useState<string | null>(null);
  const [previewStatus, setPreviewStatus] = useState<PreviewStatusResponse | null>(null);
  const [startingPreviewScan, setStartingPreviewScan] = useState(false);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);
  const [mediaArtStatus, setMediaArtStatus] = useState<MediaArtStatusResponse | null>(null);
  const [startingMediaArtAi, setStartingMediaArtAi] = useState(false);
  const [mediaArtAiError, setMediaArtAiError] = useState<string | null>(null);
  const [aiReviewOpen, setAiReviewOpen] = useState(false);
  const [aiReview, setAiReview] = useState<MediaArtAIReviewResponse | null>(null);
  const [loadingAiReview, setLoadingAiReview] = useState(false);
  const [aiReviewFilter, setAiReviewFilter] = useState<MediaArtAIReviewCategory | "all">(
    "found_art",
  );
  const [rescanningReleaseId, setRescanningReleaseId] = useState<number | null>(null);
  const [togglingHiddenReleaseId, setTogglingHiddenReleaseId] = useState<number | null>(null);
  const [lightboxState, setLightboxState] = useState<{ releaseId: number; index: number } | null>(
    null,
  );
  const aiReviewOpenRef = useRef(false);
  aiReviewOpenRef.current = aiReviewOpen;
  const [mediaSection, setMediaSection] = useState<MediaHubSection>(
    () => initialMediaSection ?? "photos",
  );
  const [coverAuditOpen, setCoverAuditOpen] = useState(false);

  useEffect(() => {
    if (initialMediaSection) {
      setMediaSection(initialMediaSection);
      onMediaSectionConsumed?.();
    }
  }, [initialMediaSection, onMediaSectionConsumed]);

  const coverAuditSummary = useMemo(() => {
    let flagged = 0;
    let upgraded = 0;
    let exclusive = 0;
    const flaggedItems: ReleaseSummary[] = [];
    for (const item of items) {
      if (item.cover_audit?.status === "flagged") {
        flagged += 1;
        flaggedItems.push(item);
      }
      if (item.cover_audit?.status === "upgraded") upgraded += 1;
      if (item.cover_audit?.likely_vinyl_exclusive) exclusive += 1;
    }
    return { flagged, upgraded, exclusive, flaggedItems };
  }, [items]);

  const [showAllRuns, setShowAllRuns] = useState(false);
  const previewNoticeTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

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

  const showPreviewNotice = useCallback((message: string) => {
    if (previewNoticeTimerRef.current !== null) {
      window.clearTimeout(previewNoticeTimerRef.current);
    }
    setPreviewNotice(message);
    previewNoticeTimerRef.current = window.setTimeout(() => {
      setPreviewNotice(null);
      previewNoticeTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (previewNoticeTimerRef.current !== null) {
        window.clearTimeout(previewNoticeTimerRef.current);
      }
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
    api
      .getPreviewStatus()
      .then((res) => {
        if (active) setPreviewStatus(res);
      })
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
    api
      .getTriageStatus()
      .then((res) => {
        if (active) setTriageStatus(res);
      })
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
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

  useEffect(() => {
    if (!previewStatus?.progress.running) return;
    let active = true;
    let inFlight = false;
    let timer = 0;
    const poll = () => {
      if (!active || inFlight || document.hidden) return;
      inFlight = true;
      api
        .getPreviewStatus()
        .then((res) => {
          if (!active) return;
          setPreviewStatus(res);
          if (!res.progress.running) {
            active = false;
            window.clearInterval(timer);
            showPreviewNotice("Preview scan finished");
          }
        })
        .catch(() => {
          // Keep polling silently
        })
        .finally(() => {
          inFlight = false;
        });
    };
    timer = window.setInterval(poll, 3000);
    const onVisibility = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [previewStatus?.progress.running, showPreviewNotice]);

  const selectedMediaArtModel = form?.media_art_ai_model ?? "google/gemini-3.5-flash-lite";
  const mediaArtModelRef = useRef(selectedMediaArtModel);
  mediaArtModelRef.current = selectedMediaArtModel;

  const refreshMediaArtStatus = useCallback((model?: string) => {
    const fn = api.getMediaArtStatus;
    if (typeof fn !== "function") return;
    Promise.resolve(fn(model))
      .then((res) => {
        if (res) setMediaArtStatus(res);
      })
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
  }, []);

  const fetchAiReview = useCallback(async () => {
    const fn = api.getMediaArtAiReview;
    if (typeof fn !== "function") return;
    setLoadingAiReview(true);
    try {
      const res = await fn();
      if (res) setAiReview(res);
    } catch (err) {
      setMediaArtAiError(err instanceof Error ? err.message : "Failed to load AI photo results");
    } finally {
      setLoadingAiReview(false);
    }
  }, []);

  const handleToggleAiReview = useCallback(() => {
    setAiReviewOpen((prev) => {
      const next = !prev;
      if (next) {
        void fetchAiReview();
      }
      return next;
    });
  }, [fetchAiReview]);

  useEffect(() => {
    let active = true;
    const fn = api.getMediaArtStatus;
    if (typeof fn !== "function") return undefined;
    Promise.resolve(fn(selectedMediaArtModel))
      .then((res) => {
        if (active && res) setMediaArtStatus(res);
      })
      .catch(() => {
        // Ignore if unavailable in older mock environments
      });
    return () => {
      active = false;
    };
  }, [selectedMediaArtModel]);

  useEffect(() => {
    if (!mediaArtStatus?.ai_running) return;
    let active = true;
    let inFlight = false;
    let timer = 0;
    const poll = () => {
      if (!active || inFlight || document.hidden) return;
      const fn = api.getMediaArtStatus;
      if (typeof fn !== "function") return;
      inFlight = true;
      Promise.resolve(fn(mediaArtModelRef.current))
        .then((res) => {
          if (!active || !res) return;
          setMediaArtStatus(res);
          if (!res.ai_running) {
            active = false;
            window.clearInterval(timer);
            showToast(res.ai_message || "AI photo scan finished");
            if (aiReviewOpenRef.current) {
              void fetchAiReview();
            }
          }
        })
        .catch(() => {
          // Keep polling silently
        })
        .finally(() => {
          inFlight = false;
        });
    };
    timer = window.setInterval(poll, 2000);
    const onVisibility = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [mediaArtStatus?.ai_running, showToast, fetchAiReview]);

  const handleStartMediaArtAi = async (scope: "missing" | "all") => {
    setStartingMediaArtAi(true);
    setMediaArtAiError(null);
    try {
      const next = await api.startMediaArtAiAssist({
        scope,
        model: selectedMediaArtModel,
      });
      setMediaArtStatus(next);
      if (next.ai_running) {
        showToast(`AI photo scan started (${next.ai_total})`);
      } else if (next.ai_message) {
        showToast(next.ai_message);
      }
    } catch (err) {
      setMediaArtAiError(err instanceof Error ? err.message : "Failed to start AI photo scan");
    } finally {
      setStartingMediaArtAi(false);
    }
  };

  const handleCancelMediaArtAi = async () => {
    setMediaArtAiError(null);
    try {
      const next = await api.cancelMediaArtAiAssist();
      setMediaArtStatus(next);
      refreshMediaArtStatus(selectedMediaArtModel);
    } catch (err) {
      setMediaArtAiError(err instanceof Error ? err.message : "Failed to cancel AI photo scan");
    }
  };

  const handleRescanReviewRelease = async (releaseId: number) => {
    if (rescanningReleaseId !== null) return;
    setRescanningReleaseId(releaseId);
    setMediaArtAiError(null);
    try {
      const res = await api.aiScanReleaseMediaArt(releaseId, selectedMediaArtModel);
      const sideText = res.matched_sides === 1 ? "1 side" : `${res.matched_sides} sides`;
      const bcText = res.back_cover_found ? " + back cover" : "";
      showToast(`Re-scanned: found ${sideText}${bcText}`);
      await fetchAiReview();
      refreshMediaArtStatus(selectedMediaArtModel);
    } catch (err) {
      setMediaArtAiError(err instanceof Error ? err.message : "Failed to re-scan release");
    } finally {
      setRescanningReleaseId(null);
    }
  };

  const handleToggleReviewHidden = async (item: MediaArtAIReviewItem) => {
    if (togglingHiddenReleaseId !== null) return;
    setTogglingHiddenReleaseId(item.release_id);
    setMediaArtAiError(null);
    try {
      const nextHidden = !item.hidden;
      await api.setMediaArtHidden(item.release_id, nextHidden);
      showToast(nextHidden ? "Switched to drawn art" : "Showing Discogs photos");
      await fetchAiReview();
      refreshMediaArtStatus(selectedMediaArtModel);
    } catch (err) {
      setMediaArtAiError(err instanceof Error ? err.message : "Failed to update photo display");
    } finally {
      setTogglingHiddenReleaseId(null);
    }
  };

  const filteredAiReviewItems = useMemo(() => {
    const items = aiReview?.items ?? [];
    if (aiReviewFilter === "all") return items;
    return items.filter((item) => item.category === aiReviewFilter);
  }, [aiReview, aiReviewFilter]);

  const lightboxItem = useMemo(
    () =>
      lightboxState
        ? (aiReview?.items.find((it) => it.release_id === lightboxState.releaseId) ?? null)
        : null,
    [aiReview, lightboxState],
  );

  const handleScanPreviews = async (force = false) => {
    setStartingPreviewScan(true);
    setError(null);
    try {
      const next = await api.triggerPreviewBackfill(force);
      setPreviewStatus(next);
      if (next.progress.running) {
        showPreviewNotice(`Scanning ${next.progress.total} missing/partial releases...`);
      } else if (next.progress.total === 0) {
        showPreviewNotice("All non-manual releases are already matched");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start preview scan");
    } finally {
      setStartingPreviewScan(false);
    }
  };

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
      (form.media_art_ai_model ?? "google/gemini-3.5-flash-lite") !==
        (savedForm.media_art_ai_model ?? "google/gemini-3.5-flash-lite");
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
      setTelegramError(null);
      setDiscordError(null);
      showToast("Settings saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  }, [form, saving, onSettingsSaved, refreshNotifStatus, showToast]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    void saveSettings();
  };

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
  const discordTargetDirty = Boolean(
    form &&
      savedForm &&
      (form.discord_thread_id ?? "").trim() !== (savedForm.discord_thread_id ?? "").trim(),
  );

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

  const discordStatusBadge = !discordStatus?.webhook_configured
    ? {
        label: "Webhook Needed",
        cls: "border-ink/[0.16] bg-canvas-deep text-muted",
      }
    : !discordStatus.enabled
      ? {
          label: "Paused",
          cls: "border-accent/35 bg-accent/10 text-accent",
        }
      : {
          label: "Ready",
          cls: "border-gain/35 bg-gain/10 text-gain",
        };

  const pendingPreviewCount =
    (previewStatus?.partial_releases ?? 0) + (previewStatus?.unmatched_releases ?? 0);
  const previewRunning = Boolean(previewStatus?.progress.running);
  const discogsMissing = syncStatus !== null && !syncStatus.discogs_configured;

  const mediaArtRunning = Boolean(mediaArtStatus?.ai_running);
  const {
    containerRef: subTabPillRef,
    setItemRef: setSubTabItemRef,
    pill: subTabPill,
  } = useSlidingPill<SettingsSubTab>(currentSubTab, [
    dirtyGroups.join(","),
    Boolean(notifStatus?.ready || notifStatus?.discord?.ready),
    pendingPreviewCount,
    previewRunning,
    mediaArtRunning,
    discogsMissing,
    running,
  ]);

  useEffect(() => {
    const container = subTabPillRef.current;
    if (!container) return;
    const ensureActiveVisible = () => {
      if (container.scrollWidth <= container.clientWidth) return;
      const activeBtn = container.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!activeBtn) return;
      const targetLeft =
        activeBtn.offsetLeft - (container.clientWidth - activeBtn.offsetWidth) / 2;
      container.scrollLeft = Math.max(
        0,
        Math.min(targetLeft, container.scrollWidth - container.clientWidth),
      );
    };
    ensureActiveVisible();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(ensureActiveVisible);
      observer.observe(container);
    }
    window.addEventListener("resize", ensureActiveVisible);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", ensureActiveVisible);
    };
  }, [currentSubTab, subTabPillRef]);

  const visibleRuns = showAllRuns ? runs : runs.slice(0, DEFAULT_RUNS_PREVIEW);
  const hasMoreRuns = runs.length > DEFAULT_RUNS_PREVIEW;

  const tabButtonClass = (tab: SettingsSubTab) =>
    `relative z-10 flex shrink-0 items-center gap-1.5 whitespace-nowrap pb-2 font-mono text-[10.5px] uppercase tracking-[0.05em] transition active:scale-[0.97] sm:pb-2.5 sm:text-[11px] ${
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
        <div
          ref={subTabPillRef}
          role="tablist"
          aria-label="Settings sections"
          className="relative flex min-w-0 max-w-full flex-1 items-center gap-4 overflow-x-auto [scrollbar-width:none] sm:gap-6 [&::-webkit-scrollbar]:hidden"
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
            <Images className="hidden h-3.5 w-3.5 text-accent sm:block" />
            <span>Media &amp; AI</span>
            {dirtyByTab.media ? (
              <span
                aria-label="Unsaved changes"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
            ) : previewRunning || mediaArtRunning ? (
              <span
                aria-label="Media scan running"
                className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent"
              />
            ) : (
              pendingPreviewCount > 0 && (
                <span className="rounded-[2px] border border-accent/35 bg-accent/10 px-1.5 py-px font-mono text-[9.5px] leading-none text-accent tabular-nums">
                  {pendingPreviewCount}
                </span>
              )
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
                      <span className="rounded-[2px] border border-[#d6a054]/45 bg-[#d6a054]/12 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.07em] text-[#d6a054] tabular-nums">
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
                        Discord Webhook Alerts
                      </h2>
                      <span
                        className={`inline-flex items-center rounded-[2px] border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] ${discordStatusBadge.cls}`}
                      >
                        {discordStatusBadge.label}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted">
                      Send rich embed wantlist deal alerts with album cover thumbnails to a Discord
                      channel or forum thread.
                    </p>
                  </div>
                  <div className="flex flex-col items-start gap-1 sm:items-end">
                    <button
                      type="button"
                      disabled={
                        !discordStatus?.webhook_configured || testingDiscord || discordTargetDirty
                      }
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
                  {discordStatus?.webhook_configured && discordStatus.webhook_id_masked && (
                    <span className="font-mono text-[10px] text-dim">
                      Webhook ID: {discordStatus.webhook_id_masked}
                    </span>
                  )}
                  {discordStatus?.thread_id_source === "env" &&
                    discordStatus.effective_thread_id && (
                      <span className="font-mono text-[10px] text-dim">
                        Env Thread ID: {discordStatus.effective_thread_id}
                      </span>
                    )}
                </div>

                <div className="max-w-md">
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

                {!discordStatus?.webhook_configured && (
                  <div className="mt-4 rounded-[2px] border border-ink/[0.12] bg-surface/45 px-3.5 py-2.5 text-[11px] leading-relaxed text-muted">
                    Webhook URL is env-only and never stored in SQLite. Set{" "}
                    <code className="font-mono text-[10px] text-ink">DISCORD_ENV_FILE</code> or{" "}
                    <code className="font-mono text-[10px] text-ink">DISCORD_WEBHOOK_URL</code>{" "}
                    (plus optional{" "}
                    <code className="font-mono text-[10px] text-ink">DISCORD_THREAD_ID</code> and{" "}
                    <code className="font-mono text-[10px] text-ink">APP_PUBLIC_URL</code>) and
                    restart the container.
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

      {/* Media & AI Hub Tab */}
      {currentSubTab === "media" && (
        <div role="tabpanel" aria-label="Media & AI" className="space-y-5 sm:space-y-6">
          {/* Top hairline-divided 4-metric KPI strip */}
          <div
            data-testid="media-ai-kpi-strip"
            className="grid grid-cols-2 border-y border-ink/[0.12] sm:grid-cols-4"
          >
            <div className="border-b border-r border-ink/[0.1] py-3.5 pr-3 sm:border-b-0 sm:pr-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                Discogs Photos
              </div>
              <div className="mt-1 font-serif text-xl font-medium text-ink tabular-nums">
                {mediaArtStatus ? (
                  <>
                    {mediaArtStatus.with_art}
                    <span className="text-sm font-normal text-muted">
                      {" "}
                      / {mediaArtStatus.total_releases}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-muted tabular-nums">
                {mediaArtStatus
                  ? `${mediaArtStatus.missing_or_incomplete} missing`
                  : "Loading…"}
              </div>
            </div>

            <div className="border-b border-ink/[0.1] py-3.5 pl-3 sm:border-b-0 sm:border-r sm:px-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                AI Scanned
              </div>
              <div className="mt-1 font-serif text-xl font-medium text-ink tabular-nums">
                {mediaArtStatus ? mediaArtStatus.ai_scanned : "—"}
              </div>
              <div className="mt-0.5 truncate font-mono text-[10px] text-accent">
                {mediaArtStatus?.llm_configured
                  ? mediaArtStatus.available_models.find(
                      (m) => m.id === selectedMediaArtModel,
                    )?.short_label ?? selectedMediaArtModel.split("/").pop()
                  : "Key required"}
              </div>
            </div>

            <div className="border-r border-ink/[0.1] py-3.5 pr-3 sm:px-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                  Cover Audit
                </span>
                <button
                  type="button"
                  onClick={() => setCoverAuditOpen(true)}
                  className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-accent hover:underline"
                >
                  Audit
                </button>
              </div>
              <div className="mt-1 font-serif text-xl font-medium text-ink tabular-nums">
                <span className={coverAuditSummary.flagged > 0 ? "text-accent" : "text-ink"}>
                  {coverAuditSummary.flagged}
                </span>
                <span className="text-sm font-normal text-muted"> flagged</span>
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-muted tabular-nums">
                {coverAuditSummary.upgraded} upgraded
              </div>
            </div>

            <div className="py-3.5 pl-3 sm:pl-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
                Track Previews
              </div>
              <div className="mt-1 font-serif text-xl font-medium text-ink tabular-nums">
                {previewStatus ? (
                  <>
                    {previewStatus.matched_tracks}
                    <span className="text-sm font-normal text-muted">
                      {" "}
                      / {previewStatus.total_tracks}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-muted tabular-nums">
                {previewStatus
                  ? `${previewStatus.matched_releases}/${previewStatus.total_releases} releases`
                  : "Loading…"}
              </div>
            </div>
          </div>

          {/* Solid brass sub-section pills */}
          <div
            role="group"
            aria-label="Media & AI sections"
            className="flex flex-wrap items-center gap-2"
          >
            {(
              [
                { id: "photos" as const, label: "Photos & AI", badge: null as number | null },
                {
                  id: "covers" as const,
                  label: "Covers",
                  badge: coverAuditSummary.flagged > 0 ? coverAuditSummary.flagged : null,
                },
                {
                  id: "previews" as const,
                  label: "Track Previews",
                  badge: pendingPreviewCount > 0 ? pendingPreviewCount : null,
                },
              ] as const
            ).map((pill) => {
              const active = mediaSection === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMediaSection(pill.id)}
                  className={`inline-flex items-center gap-1.5 rounded-[2px] px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.06em] transition ${
                    active
                      ? "bg-accent font-semibold text-canvas"
                      : "border border-ink/[0.16] text-muted hover:border-accent/50 hover:text-ink"
                  }`}
                >
                  <span>{pill.label}</span>
                  {pill.badge !== null && (
                    <span
                      className={`rounded-[2px] px-1 py-px text-[9px] tabular-nums ${
                        active ? "bg-canvas/20 text-canvas" : "bg-accent/15 text-accent"
                      }`}
                    >
                      {pill.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Sub-section: Photos & AI */}
          {mediaSection === "photos" && (
            <div className="space-y-5">
              {form && (
                <form onSubmit={handleSave}>
                  <div className="max-w-3xl">
                    <div className="max-w-xl">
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
                      <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                        Scans each release&apos;s Discogs photos and draws the matches on the detail
                        stage and static showcase; a photo showing the barcode becomes the back
                        cover unless one was picked. Off stops the scan and goes back to the drawn
                        labels, discs, and cassettes everywhere. A single release can also be
                        switched back from Pressing Studio.
                      </p>

                      <div
                        data-testid="media-art-ai-panel"
                        className="mt-4 rounded-[2px] border border-ink/[0.12] bg-surface/45 px-4 py-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Sparkles className="h-3.5 w-3.5 text-accent" />
                            <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-ink">
                              AI Photo Assist (Optional)
                            </span>
                          </div>
                          {mediaArtStatus?.llm_configured ? (
                            <span className="rounded-[2px] border border-gain/35 bg-gain/10 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-gain">
                              Ready
                            </span>
                          ) : (
                            <span className="rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-muted">
                              Key Required
                            </span>
                          )}
                        </div>

                        {!mediaArtStatus?.llm_configured ? (
                          <p className="mt-2 text-[11px] leading-relaxed text-muted">
                            Set{" "}
                            <code className="font-mono text-[10.5px] text-ink/90">LLM_API_KEY</code>{" "}
                            to unlock optional vision-assisted disc, label, and back-cover detection
                            for tricky Discogs galleries.
                          </p>
                        ) : (
                          <div className="mt-3 space-y-3">
                            <label className="block">
                              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                                Vision Model
                              </span>
                              <select
                                aria-label="AI Photo Assist Model"
                                value={selectedMediaArtModel}
                                onChange={(e) => {
                                  const nextModel = e.target.value;
                                  setForm({ ...form, media_art_ai_model: nextModel });
                                }}
                                className="mt-1 w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                              >
                                {mediaArtStatus.available_models.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label} — {opt.hint}
                                  </option>
                                ))}
                              </select>
                            </label>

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
                              <p className="mt-1 text-[11px] leading-relaxed text-muted">
                                Off by default. When enabled, new or updated galleries that come
                                back incomplete retry with{" "}
                                <span className="text-ink/90">
                                  {mediaArtStatus.available_models.find(
                                    (m) => m.id === selectedMediaArtModel,
                                  )?.label ?? selectedMediaArtModel}
                                </span>
                                .
                              </p>
                            </div>

                            <div className="border-t border-ink/[0.08] pt-3">
                              <p className="font-mono text-[11px] text-muted tabular-nums">
                                <span className="text-ink">{mediaArtStatus.with_art}</span> /{" "}
                                {mediaArtStatus.total_releases} with photos ·{" "}
                                <span className="text-accent">
                                  {mediaArtStatus.missing_or_incomplete}
                                </span>{" "}
                                missing or incomplete
                              </p>
                              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={
                                    startingMediaArtAi ||
                                    mediaArtStatus.ai_running ||
                                    !syncStatus?.discogs_configured ||
                                    mediaArtStatus.missing_or_incomplete === 0
                                  }
                                  onClick={() => void handleStartMediaArtAi("missing")}
                                  className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3 py-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.04em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-40"
                                >
                                  <Sparkles className="h-3 w-3" />
                                  AI Scan Missing ({mediaArtStatus.missing_or_incomplete})
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    startingMediaArtAi ||
                                    mediaArtStatus.ai_running ||
                                    !syncStatus?.discogs_configured ||
                                    mediaArtStatus.total_releases === 0
                                  }
                                  onClick={() => void handleStartMediaArtAi("all")}
                                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  Rescan All with AI
                                </button>
                                {mediaArtStatus.ai_scanned > 0 && (
                                  <button
                                    type="button"
                                    data-testid="toggle-ai-review-btn"
                                    aria-expanded={aiReviewOpen}
                                    onClick={handleToggleAiReview}
                                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent"
                                  >
                                    Review AI Results ({mediaArtStatus.ai_scanned})
                                    {aiReviewOpen ? (
                                      <ChevronUp className="h-3 w-3" />
                                    ) : (
                                      <ChevronDown className="h-3 w-3" />
                                    )}
                                  </button>
                                )}
                                {mediaArtStatus.ai_running && (
                                  <button
                                    type="button"
                                    onClick={() => void handleCancelMediaArtAi()}
                                    className="inline-flex items-center gap-1 rounded-[2px] border border-loss/40 px-2.5 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.04em] text-loss transition hover:bg-loss/10"
                                  >
                                    Cancel
                                  </button>
                                )}
                              </div>

                              {mediaArtStatus.ai_running && (
                                <div className="mt-3">
                                  <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-ink">
                                    <span className="truncate">
                                      {mediaArtStatus.ai_current_title || "Scanning releases..."}
                                    </span>
                                    <span className="shrink-0 font-mono text-accent tabular-nums">
                                      {mediaArtStatus.ai_current}/{mediaArtStatus.ai_total}
                                    </span>
                                  </div>
                                  <div className="h-[2px] w-full overflow-hidden bg-ink/[0.12]">
                                    <div
                                      className="h-full bg-accent transition-all duration-300"
                                      style={{
                                        width: `${
                                          mediaArtStatus.ai_total > 0
                                            ? Math.round(
                                                (mediaArtStatus.ai_current /
                                                  mediaArtStatus.ai_total) *
                                                  100,
                                              )
                                            : 0
                                        }%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              )}

                              {mediaArtStatus.ai_message && !mediaArtStatus.ai_running && (
                                <p className="mt-2 font-mono text-[10.5px] text-muted">
                                  {mediaArtStatus.ai_message}
                                </p>
                              )}
                              {(mediaArtAiError || mediaArtStatus.ai_last_error) && (
                                <p className="mt-1 text-[11px] text-loss">
                                  {mediaArtAiError || mediaArtStatus.ai_last_error}
                                </p>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {aiReviewOpen && (
                      <div
                        data-testid="media-art-ai-review-panel"
                        className="mt-3 rounded-[2px] border border-ink/[0.12] bg-surface/35 px-3.5 py-3.5 sm:px-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/[0.08] pb-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {(
                              [
                                {
                                  key: "found_art",
                                  label: "Found Art",
                                  count: aiReview?.found_art_count ?? 0,
                                },
                                {
                                  key: "back_cover_only",
                                  label: "Back Cover Only",
                                  count: aiReview?.back_cover_only_count ?? 0,
                                },
                                {
                                  key: "empty",
                                  label: "No Photos",
                                  count: aiReview?.empty_count ?? 0,
                                },
                                {
                                  key: "all",
                                  label: "All",
                                  count: aiReview?.total_ai_scanned ?? 0,
                                },
                              ] as const
                            ).map((tab) => {
                              const active = aiReviewFilter === tab.key;
                              return (
                                <button
                                  key={tab.key}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() => setAiReviewFilter(tab.key)}
                                  className={`rounded-[2px] border px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] transition tabular-nums ${
                                    active
                                      ? "border-accent/60 bg-accent/15 text-accent"
                                      : "border-ink/[0.14] bg-canvas-deep/60 text-muted hover:border-ink/30 hover:text-ink"
                                  }`}
                                >
                                  {tab.label} ({tab.count})
                                </button>
                              );
                            })}
                          </div>
                          {aiReview && aiReview.hidden_count > 0 && (
                            <span className="font-mono text-[10px] text-muted tabular-nums">
                              {aiReview.hidden_count} hidden
                            </span>
                          )}
                        </div>

                        {loadingAiReview && !aiReview ? (
                          <div className="flex items-center gap-2 py-5 font-mono text-[11px] text-muted">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                            Loading AI photo results...
                          </div>
                        ) : filteredAiReviewItems.length === 0 ? (
                          <p className="py-5 text-xs text-muted">
                            No AI-scanned releases in this filter.
                          </p>
                        ) : (
                          <div className="mt-3 divide-y divide-ink/[0.08]">
                            {filteredAiReviewItems.map((item) => {
                              const complete =
                                item.expected_sides > 0 &&
                                item.matched_sides >= item.expected_sides;
                              const rescanning = rescanningReleaseId === item.release_id;
                              const toggling = togglingHiddenReleaseId === item.release_id;
                              const shownPreviews = item.preview_urls.slice(0, 8);
                              const extraCount = item.preview_urls.length - shownPreviews.length;
                              return (
                                <div
                                  key={item.release_id}
                                  data-testid={`ai-review-item-${item.release_id}`}
                                  className="flex flex-col gap-2.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                                >
                                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                    {item.cover_image ? (
                                      <img
                                        src={item.cover_image}
                                        alt={item.title}
                                        className="h-9 w-9 shrink-0 rounded-[2px] border border-ink/[0.12] bg-canvas-deep object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[2px] border border-ink/[0.12] bg-canvas-deep font-mono text-[10px] text-muted">
                                        LP
                                      </div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                      <p className="truncate text-xs font-medium text-ink">
                                        {item.title}
                                      </p>
                                      <p className="truncate text-[11px] text-muted">
                                        {item.artists.join(", ") || "Unknown artist"}
                                      </p>
                                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                        <span
                                          className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] tabular-nums ${
                                            complete
                                              ? "border-gain/35 bg-gain/10 text-gain"
                                              : "border-accent/35 bg-accent/10 text-accent"
                                          }`}
                                        >
                                          {item.matched_sides}/{item.expected_sides} sides
                                        </span>
                                        {item.back_cover_found &&
                                          (item.back_cover_url ? (
                                            <button
                                              type="button"
                                              aria-label={`Preview ${item.title} back cover`}
                                              title="Click to enlarge back cover"
                                              onClick={() =>
                                                setLightboxState({
                                                  releaseId: item.release_id,
                                                  index: item.preview_urls.length,
                                                })
                                              }
                                              className="rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-ink/80 transition hover:border-accent/50 hover:text-accent focus:outline-none focus:ring-1 focus:ring-accent"
                                            >
                                              Back
                                            </button>
                                          ) : (
                                            <span className="rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-ink/80">
                                              Back
                                            </span>
                                          ))}
                                        <span className="rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-1.5 py-0.5 font-mono text-[9.5px] tracking-[0.03em] text-muted">
                                          {item.model_short_label}
                                        </span>
                                        {item.hidden && (
                                          <span className="rounded-[2px] border border-accent/35 bg-canvas-deep px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] text-accent">
                                            Drawn (Hidden)
                                          </span>
                                        )}
                                      </div>
                                      {shownPreviews.length > 0 && (
                                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                          {shownPreviews.map((url, idx) => (
                                            <button
                                              key={url}
                                              type="button"
                                              aria-label={`Preview ${item.title} side ${idx + 1}`}
                                              title="Click to enlarge"
                                              onClick={() =>
                                                setLightboxState({
                                                  releaseId: item.release_id,
                                                  index: idx,
                                                })
                                              }
                                              className={`h-12 w-12 shrink-0 overflow-hidden rounded-full border border-ink/20 bg-canvas-deep transition hover:scale-105 hover:border-accent focus:outline-none focus:ring-1 focus:ring-accent ${
                                                item.hidden ? "opacity-60" : ""
                                              }`}
                                            >
                                              <img
                                                src={url}
                                                alt={`${item.title} cropped side ${idx + 1}`}
                                                className="h-full w-full object-cover"
                                              />
                                            </button>
                                          ))}
                                          {extraCount > 0 && (
                                            <button
                                              type="button"
                                              aria-label={`Preview remaining sides for ${item.title}`}
                                              title="Click to view remaining sides"
                                              onClick={() =>
                                                setLightboxState({
                                                  releaseId: item.release_id,
                                                  index: 8,
                                                })
                                              }
                                              className="inline-flex h-12 min-w-12 items-center justify-center rounded-full border border-ink/[0.16] bg-canvas-deep px-2 font-mono text-[10.5px] text-muted tabular-nums transition hover:border-accent hover:text-accent focus:outline-none focus:ring-1 focus:ring-accent"
                                            >
                                              +{extraCount}
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
                                    <a
                                      href={`https://www.discogs.com/release/${item.release_id}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title="Open Discogs release page in a new tab"
                                      className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                      Discogs
                                    </a>
                                    <a
                                      href={`#/release/${item.release_id}?studio=discs`}
                                      className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-accent transition hover:border-accent hover:bg-accent/20"
                                    >
                                      Customize →
                                    </a>
                                    <button
                                      type="button"
                                      disabled={
                                        rescanning ||
                                        !syncStatus?.discogs_configured ||
                                        !mediaArtStatus?.llm_configured
                                      }
                                      onClick={() => void handleRescanReviewRelease(item.release_id)}
                                      className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
                                    >
                                      {rescanning ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <RefreshCw className="h-3 w-3" />
                                      )}
                                      Re-scan
                                    </button>
                                    {(item.matched_sides > 0 || item.hidden) && (
                                      <button
                                        type="button"
                                        disabled={toggling}
                                        onClick={() => void handleToggleReviewHidden(item)}
                                        className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
                                      >
                                        {item.hidden ? (
                                          <Eye className="h-3 w-3" />
                                        ) : (
                                          <EyeOff className="h-3 w-3" />
                                        )}
                                        {item.hidden ? "Show Photos" : "Use Drawn"}
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Sub-section: Covers */}
          {mediaSection === "covers" && (
            <section data-testid="media-covers-section" className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-ink/[0.1] pb-4">
                <div>
                  <h2 className="font-serif text-lg font-medium text-ink sm:text-xl">
                    Cover Art Audit
                  </h2>
                  <p className="mt-1 font-mono text-[11px] text-muted tabular-nums">
                    Flagged: <span className="text-accent">{coverAuditSummary.flagged}</span> ·{" "}
                    Upgraded: <span className="text-gain">{coverAuditSummary.upgraded}</span> ·{" "}
                    Vinyl-exclusive clues: {coverAuditSummary.exclusive}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCoverAuditOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-[2px] bg-accent px-3.5 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Open Cover Audit
                </button>
              </div>

              {coverAuditSummary.flaggedItems.length === 0 ? (
                <p className="py-6 text-xs text-muted">
                  No flagged covers detected across your collection.
                </p>
              ) : (
                <div className="divide-y divide-ink/[0.08]">
                  {coverAuditSummary.flaggedItems.slice(0, 20).map((item) => (
                    <div
                      key={item.release_id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <CoverArt
                          src={item.cover_image || item.thumb}
                          title={item.title}
                          className="h-10 w-10 shrink-0 rounded-[2px] ring-1 ring-ink/10"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-ink">{item.title}</p>
                          <p className="truncate text-[11px] text-muted">
                            {item.artists.join(", ") || "Unknown artist"}
                          </p>
                          {item.cover_audit && item.cover_audit.issues.length > 0 && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {item.cover_audit.issues.map((issue) => (
                                <span
                                  key={issue}
                                  className="rounded-[2px] border border-accent/40 bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.04em] text-accent"
                                >
                                  {issue.replace(/_/g, " ")}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <a
                        href={`#/release/${item.release_id}?studio=sleeve`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-accent transition hover:border-accent hover:bg-accent/20"
                      >
                        Customize →
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Sub-section: Track Previews (outside <form>) */}
          {mediaSection === "previews" && (
            previewStatus ? (
              <section>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="flex items-center gap-2 font-serif text-lg font-medium text-ink sm:text-xl">
                        <Music2 className="h-4 w-4 text-accent" />
                        Track Previews (Apple Music)
                      </h2>
                      {previewNotice && (
                        <span
                          role="status"
                          aria-live="polite"
                          className="inline-flex items-center gap-1 rounded-[2px] border border-gain/35 bg-gain/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] text-gain"
                        >
                          <Check className="h-3 w-3" /> {previewNotice}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-muted tabular-nums">
                      Matched: <span className="text-gain">{previewStatus.matched_releases}</span> ·{" "}
                      Partial: <span className="text-accent">{previewStatus.partial_releases}</span>{" "}
                      · Unmatched:{" "}
                      <span className="text-loss">{previewStatus.unmatched_releases}</span> ·
                      Unchecked:{" "}
                      <span className="text-dim">{previewStatus.unchecked_releases}</span> ·{" "}
                      {(previewStatus.unavailable_releases ?? 0) > 0 && (
                        <>
                          Unavailable:{" "}
                          <span className="text-muted">{previewStatus.unavailable_releases}</span> ·{" "}
                        </>
                      )}
                      Tracks: {previewStatus.matched_tracks}/{previewStatus.total_tracks}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={startingPreviewScan || previewStatus.progress.running}
                    onClick={() => handleScanPreviews(false)}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-3.5 py-2 font-mono text-[11px] text-ink/90 transition hover:border-accent/50 hover:text-accent disabled:opacity-40"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${
                        startingPreviewScan || previewStatus.progress.running ? "animate-spin" : ""
                      }`}
                    />
                    {previewStatus.progress.running ? "Scanning..." : "Scan Missing Previews"}
                  </button>
                </div>

                {previewStatus.progress.running && (
                  <div className="mt-4 border-l-2 border-accent bg-surface/65 px-4 py-3">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-ink">
                      <span className="truncate">
                        {previewStatus.progress.current_title || "Scanning iTunes previews..."}
                      </span>
                      <span className="shrink-0 font-mono text-accent tabular-nums">
                        {previewStatus.progress.processed}/{previewStatus.progress.total}
                      </span>
                    </div>
                    <div className="h-[2px] w-full overflow-hidden bg-ink/[0.12]">
                      <div
                        className="h-full bg-accent transition-all duration-300"
                        style={{
                          width: `${
                            previewStatus.progress.total > 0
                              ? Math.round(
                                  (previewStatus.progress.processed /
                                    previewStatus.progress.total) *
                                    100,
                                )
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {previewStatus.progress.last_error && (
                  <p className="mt-2 text-xs text-loss">{previewStatus.progress.last_error}</p>
                )}

                <PreviewCurationPanel
                  status={previewStatus}
                  onStatusUpdated={setPreviewStatus}
                  onToast={(msg) => {
                    showPreviewNotice(msg);
                    showToast(msg);
                  }}
                  onError={setError}
                />
              </section>
            ) : (
              <p className="py-10 text-center font-serif text-sm italic text-muted">
                Loading track preview status...
              </p>
            )
          )}
        </div>
      )}

      {/* Integrations Tab */}
      {currentSubTab === "integrations" && (
        <div role="tabpanel" aria-label="Integrations" className="space-y-5 sm:space-y-7">
          <section className="border-b border-ink/[0.12] pb-5 sm:pb-7">
            <h2 className="mb-4 font-serif text-lg font-medium text-ink sm:text-xl">
              Connection Status Overview
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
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
                    AI / LLM Add-ons
                  </span>
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] ${
                      triageStatus?.llm_configured
                        ? "border-gain/35 bg-gain/10 text-gain"
                        : "border-ink/[0.14] bg-canvas-deep text-muted"
                    }`}
                  >
                    {triageStatus?.llm_configured ? "Configured" : "Optional"}
                  </span>
                </div>
                <p className="mt-2 truncate font-mono text-[11px] text-ink/90">
                  {triageStatus?.llm_configured
                    ? triageStatus.llm_model || "Model active"
                    : "Not configured"}
                </p>
                <p className="mt-0.5 text-[11px] text-muted">
                  {triageStatus?.llm_configured
                    ? "OCR, tagging, preview & photo assist"
                    : "Optional via LLM_API_KEY"}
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
                    ? notifStatus.effective_thread_id !== null
                      ? `Topic #${notifStatus.effective_thread_id}`
                      : "Push alerts ready"
                    : "Env-only via TELEGRAM_ENV_FILE"}
                </p>
              </div>

              <div className="rounded-[2px] border border-ink/[0.12] bg-surface/45 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                    Discord Webhook
                  </span>
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] ${discordStatusBadge.cls}`}
                  >
                    {discordStatusBadge.label}
                  </span>
                </div>
                <p className="mt-2 truncate font-mono text-[11px] text-ink/90">
                  {discordStatus?.webhook_configured
                    ? discordStatus.webhook_id_masked
                      ? `Webhook ${discordStatus.webhook_id_masked}`
                      : "Webhook set"
                    : "Not configured"}
                </p>
                <p className="mt-0.5 text-[11px] text-muted">
                  {discordStatus?.ready
                    ? discordStatus.effective_thread_id
                      ? `Thread #${discordStatus.effective_thread_id}`
                      : "Embed alerts ready"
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
              {triageStatus?.llm_configured ? (
                <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-gain/35 bg-gain/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-gain">
                  <Check className="h-3 w-3" />
                  Configured ({triageStatus.llm_model})
                </span>
              ) : (
                <span className="inline-flex items-center rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.05em] text-muted">
                  Optional — Not Configured
                </span>
              )}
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
                  Optional AI Add-ons (LLM_API_KEY)
                </p>
                <ul className="mt-2.5 space-y-1.5 text-xs text-ink/90">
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
                    <span>AI Preview Fallback</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>AI Discogs Photo Assist (Labels, Discs &amp; Back Covers)</span>
                  </li>
                </ul>
                <p className="mt-3 border-t border-ink/[0.08] pt-2.5 font-mono text-[10px] leading-relaxed text-dim">
                  Supports OpenRouter, any OpenAI-compatible API, or local Ollama via{" "}
                  <span className="text-muted">LLM_BASE_URL</span> &amp;{" "}
                  <span className="text-muted">LLM_MODEL</span>.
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
                className="rounded-[2px] border border-ink/[0.16] px-3 py-1.5 font-mono text-[11px] text-ink/90 transition hover:border-ink/40 hover:text-ink disabled:opacity-40"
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
      <CoverAuditModal
        open={coverAuditOpen}
        items={items}
        onRefresh={() => onChanged?.()}
        onClose={() => setCoverAuditOpen(false)}
      />
      {aiReviewOpen && lightboxState && lightboxItem && (
        <MediaArtReviewLightbox
          item={lightboxItem}
          initialIndex={lightboxState.index}
          onClose={() => setLightboxState(null)}
          onRescan={(releaseId) => void handleRescanReviewRelease(releaseId)}
          rescanning={rescanningReleaseId === lightboxItem.release_id}
          canRescan={Boolean(syncStatus?.discogs_configured && mediaArtStatus?.llm_configured)}
          onToggleHidden={(it) => void handleToggleReviewHidden(it)}
          togglingHidden={togglingHiddenReleaseId === lightboxItem.release_id}
        />
      )}
    </div>
  );
}
