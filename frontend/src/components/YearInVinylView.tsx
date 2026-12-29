import {
  Award,
  Calendar,
  Clock,
  Disc3,
  Eye,
  EyeOff,
  Flame,
  Gem,
  Hash,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Star,
  Store,
  Tag,
  TrendingUp,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "../lib/api";
import { withCoverWidth } from "../lib/coverUrl";
import { formatPct, formatUsd } from "../lib/format";
import { prepareTransitionFromElement } from "../lib/transitionOrigin";
import type {
  ReleaseTransitionOrigin,
  YearInVinylReleaseRef,
  YearInVinylResponse,
} from "../types";
import { CoverArt } from "./CoverArt";

interface YearInVinylViewProps {
  onSelectRelease: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
}

type SectionKey =
  | "narrative"
  | "rhythm"
  | "palette"
  | "ledger"
  | "taste"
  | "retailers"
  | "franchises"
  | "collectors"
  | "wall";

const SECTION_LABELS: Record<SectionKey, string> = {
  narrative: "AI Liner Notes",
  rhythm: "Monthly Rhythm & Bookends",
  palette: "Color Palette & Pressing Craft",
  ledger: "The Ledger",
  taste: "Taste & Time-Travel",
  retailers: "Retailers",
  franchises: "Franchise Spotlight",
  collectors: "Collectors' Corner",
  wall: "Cover Wall",
};

const STORAGE_HIDE_MONEY = "vinyl.yearInVinyl.hideMoney";
const STORAGE_HIDDEN_SECTIONS = "vinyl.yearInVinyl.hiddenSections";

const TOOLTIP_STYLE = {
  backgroundColor: "#1d1915",
  borderColor: "rgba(242,236,225,0.16)",
  borderRadius: 3,
  fontSize: 12,
  color: "#f2ece1",
};

const FINISH_COLORS: Record<string, string> = {
  "Liquid-Filled": "#6eb5c0",
  "Picture Disc": "#c49cd8",
  "Glow in the Dark": "#99dd85",
  Splatter: "#d98276",
  "Marble / Swirl / Galaxy": "#89b4c4",
  "Translucent / Clear": "#cfc4b2",
  "Solid Colored": "#d6a054",
  "Classic Black": "#4a423a",
};

const MEDIA_SPLIT_COLORS: Record<string, string> = {
  Anime: "#c49cd8",
  Game: "#99dd85",
  Movie: "#d98276",
  TV: "#89b4c4",
  Other: "#d6a054",
};

const CM_PER_FOOT = 30.48;
const LBS_PER_KG = 2.20462;

function readHideMoney(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_HIDE_MONEY) === "1";
  } catch {
    return false;
  }
}

function writeHideMoney(next: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_HIDE_MONEY, next ? "1" : "0");
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

function readHiddenSections(): Set<SectionKey> {
  try {
    const raw = window.localStorage.getItem(STORAGE_HIDDEN_SECTIONS);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((k): k is SectionKey => typeof k === "string" && k in SECTION_LABELS),
    );
  } catch {
    return new Set();
  }
}

function writeHiddenSections(hidden: Set<SectionKey>): void {
  try {
    window.localStorage.setItem(STORAGE_HIDDEN_SECTIONS, JSON.stringify(Array.from(hidden)));
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

function formatDuration(seconds: number): string {
  if (seconds <= 0) return "—";
  const hours = Math.floor(seconds / 3600);
  const mins = Math.round((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function formatShelfWidth(cm: number): string {
  return cm >= 100 ? `${(cm / 100).toFixed(1)} m` : `${Math.round(cm)} cm`;
}

function KpiCard({
  label,
  value,
  detail,
  accentClass = "text-ink",
}: {
  label: string;
  value: string;
  detail?: string;
  accentClass?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">{label}</div>
      <div
        className={`mt-0.5 truncate font-serif text-[22px] font-medium tabular-nums sm:mt-1.5 sm:text-3xl ${accentClass}`}
      >
        {value}
      </div>
      {detail && (
        <div className="mt-0.5 font-mono text-[9.5px] leading-snug text-muted tabular-nums sm:mt-1 sm:text-[10px]">
          {detail}
        </div>
      )}
    </div>
  );
}

function ReleaseSpotlightCard({
  label,
  item,
  meta,
  metaClass = "text-accent",
  icon,
  onOpen,
}: {
  label: string;
  item: YearInVinylReleaseRef;
  meta: string;
  metaClass?: string;
  icon?: React.ReactNode;
  onOpen: (el: HTMLElement | null, releaseId: number) => void;
}) {
  const clickable = item.release_id > 0;
  const inner = (
    <>
      <div
        data-transition-cover
        className="h-14 w-14 shrink-0 overflow-hidden rounded-[2px] ring-1 ring-ink/[0.12] sm:h-16 sm:w-16"
      >
        <div data-transition-cover-media className="h-full w-full">
          <CoverArt
            src={withCoverWidth(item.cover_image, 160)}
            title={item.title}
            className="h-full w-full"
          />
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.09em] text-dim">
          {icon}
          <span className="truncate">{label}</span>
        </div>
        <div className="mt-0.5 truncate font-serif text-[15px] font-medium text-ink">
          {item.title}
        </div>
        <div className="truncate text-[11px] text-muted">
          {item.artists.length > 0 ? item.artists.join(", ") : "Unknown Artist"}
        </div>
        <div className={`mt-1 truncate font-mono text-[10px] font-semibold tabular-nums ${metaClass}`}>
          {meta}
        </div>
      </div>
    </>
  );

  if (!clickable) {
    return (
      <div className="flex items-center gap-3.5 rounded-[2px] border border-ink/[0.12] bg-surface/75 p-3 text-left">
        {inner}
      </div>
    );
  }

  return (
    <button
      type="button"
      data-release-card={item.release_id}
      onClick={(e) => onOpen(e.currentTarget, item.release_id)}
      className="flex w-full items-center gap-3.5 rounded-[2px] border border-ink/[0.12] bg-surface/75 p-3 text-left transition hover:border-accent/45 hover:bg-surface-elevated active:scale-[0.99]"
    >
      {inner}
    </button>
  );
}

export function YearInVinylView({
  onSelectRelease,
  onPrepareTransition,
}: YearInVinylViewProps) {
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [confirmedOnly, setConfirmedOnly] = useState(false);
  const [data, setData] = useState<YearInVinylResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hideMoney, setHideMoney] = useState<boolean>(() => readHideMoney());
  const [hiddenSections, setHiddenSections] = useState<Set<SectionKey>>(() =>
    readHiddenSections(),
  );
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [activeHueKey, setActiveHueKey] = useState<string | null>(null);
  const [generatingNarrative, setGeneratingNarrative] = useState(false);
  const [narrativeError, setNarrativeError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const customizeRef = useRef<HTMLDivElement>(null);

  const fetchRecap = useCallback(async (year: number | null, confirmed: boolean) => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    setNarrativeError(null);
    try {
      const res = await api.getYearInVinyl(year, confirmed);
      if (seq !== reqSeqRef.current) return;
      setData(res);
      setActiveHueKey(null);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load Year in Vinyl");
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRecap(selectedYear, confirmedOnly);
  }, [fetchRecap, selectedYear, confirmedOnly]);

  useEffect(() => {
    if (!customizeOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCustomizeOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      if (customizeRef.current && !customizeRef.current.contains(e.target as Node)) {
        setCustomizeOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [customizeOpen]);

  const toggleHideMoney = useCallback(() => {
    setHideMoney((cur) => {
      const next = !cur;
      writeHideMoney(next);
      return next;
    });
  }, []);

  const toggleSection = useCallback((key: SectionKey) => {
    setHiddenSections((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeHiddenSections(next);
      return next;
    });
  }, []);

  const resetSections = useCallback(() => {
    const empty = new Set<SectionKey>();
    setHiddenSections(empty);
    writeHiddenSections(empty);
  }, []);

  const handleOpenRelease = useCallback(
    (el: HTMLElement | null, releaseId: number) => {
      if (releaseId <= 0) return;
      if (el) {
        prepareTransitionFromElement(el, releaseId, onPrepareTransition);
      }
      onSelectRelease(releaseId);
    },
    [onPrepareTransition, onSelectRelease],
  );

  const handleGenerateNarrative = useCallback(
    async (force: boolean) => {
      if (!data?.selected_year) return;
      setGeneratingNarrative(true);
      setNarrativeError(null);
      try {
        const next = await api.generateYearInVinylNarrative(data.selected_year, {
          confirmed_only: confirmedOnly,
          force,
        });
        setData((cur) => (cur ? { ...cur, narrative: next } : cur));
      } catch (err) {
        setNarrativeError(
          err instanceof Error ? err.message : "Could not generate liner notes",
        );
      } finally {
        setGeneratingNarrative(false);
      }
    },
    [data?.selected_year, confirmedOnly],
  );

  const hasMoneyData = Boolean(
    data &&
      (data.ledger !== null ||
        (data.retailers?.top_retailers.some((r) => r.spend_usd > 0) ?? false)),
  );
  const showMoney = hasMoneyData && !hideMoney;

  const availableSections = useMemo<SectionKey[]>(() => {
    if (!data || data.footprint.total_records === 0) return [];
    const list: SectionKey[] = [];
    if (data.llm_configured || data.narrative) list.push("narrative");
    if (data.months.some((m) => m.count > 0) || data.first_pickup) list.push("rhythm");
    if (data.palette_swatches.length > 0 || data.pressing.by_finish.length > 0) {
      list.push("palette");
    }
    if (data.ledger && !hideMoney) list.push("ledger");
    list.push("taste");
    if (data.retailers) list.push("retailers");
    if (data.franchises) list.push("franchises");
    if (data.rarity || data.editions || data.preorders || data.ratings) {
      list.push("collectors");
    }
    if (data.records.length > 0) list.push("wall");
    return list;
  }, [data, hideMoney]);

  const isVisible = useCallback(
    (key: SectionKey) => availableSections.includes(key) && !hiddenSections.has(key),
    [availableSections, hiddenSections],
  );

  const missingDiscoveryHints = useMemo(() => {
    if (!data || data.footprint.total_records === 0) return [];
    const missing: string[] = [];
    if (!data.ledger) missing.push("purchase prices");
    if (!data.retailers) missing.push("retailers");
    if (!data.ratings) missing.push("ratings");
    if (!data.franchises) missing.push("franchise tags");
    if (!data.editions) missing.push("numbered editions");
    if (!data.preorders) missing.push("arrived preorders");
    return missing;
  }, [data]);

  const activeSwatch = useMemo(
    () => data?.palette_swatches.find((s) => s.key === activeHueKey) ?? null,
    [data?.palette_swatches, activeHueKey],
  );

  const visibleWallRecords = useMemo(() => {
    if (!data) return [];
    if (!activeSwatch) return data.records;
    const allowed = new Set(activeSwatch.release_ids);
    return data.records.filter((r) => allowed.has(r.release_id));
  }, [data, activeSwatch]);

  const maxDecadeCount = useMemo(
    () => Math.max(1, ...(data?.taste.by_decade.map((d) => d.count) ?? [1])),
    [data?.taste.by_decade],
  );

  if (loading && !data) {
    return (
      <div
        role="tabpanel"
        aria-label="Year in Vinyl"
        className="py-20 text-center font-serif text-sm italic text-muted"
      >
        Curating your year in vinyl...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div
        role="tabpanel"
        aria-label="Year in Vinyl"
        className="rounded-[2px] border border-[#d98276]/40 bg-[#d98276]/10 px-5 py-6 text-center"
      >
        <p className="font-serif text-base text-ink">Could not load Year in Vinyl</p>
        <p className="mt-1 font-mono text-[11px] text-muted">{error}</p>
        <button
          type="button"
          onClick={() => void fetchRecap(selectedYear, confirmedOnly)}
          className="mt-4 rounded-[2px] border border-ink/[0.2] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-ink transition hover:border-accent/60 hover:text-accent"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!data) return null;

  const displayYear = data.selected_year;
  const emptyYear = data.footprint.total_records === 0;
  const hasCurrencyPassport = Boolean(
    data.ledger &&
      (data.ledger.currencies.length >= 2 ||
        data.ledger.currencies.some((c) => c.code !== "USD")),
  );
  const totalPaletteCount = data.palette_swatches.reduce((acc, s) => acc + s.count, 0);

  return (
    <div
      role="tabpanel"
      aria-label="Year in Vinyl"
      data-testid="year-in-vinyl-view"
      className="space-y-6 pb-8 sm:space-y-8"
    >
      {/* Controls Header */}
      <div className="space-y-3 border-b border-ink/[0.12] pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-accent">
              <Calendar className="h-3.5 w-3.5 shrink-0" />
              <span>Annual Pressing Retrospective</span>
            </div>
            <h2 className="mt-1 font-serif text-2xl font-medium text-ink sm:text-[28px]">
              {displayYear ? `${displayYear} in Vinyl` : "Year in Vinyl"}
            </h2>
            {(data.fallback_dated_count > 0 || data.undated_count > 0) && (
              <p className="mt-1 font-mono text-[10px] text-dim tabular-nums">
                {data.date_mode === "all" && data.fallback_dated_count > 0
                  ? `${data.fallback_dated_count} via date added fallback`
                  : data.date_mode === "confirmed"
                    ? "Confirmed purchase dates only"
                    : ""}
                {data.undated_count > 0
                  ? `${
                      (data.date_mode === "all" && data.fallback_dated_count > 0) ||
                      data.date_mode === "confirmed"
                        ? " · "
                        : ""
                    }${data.undated_count} undated skipped`
                  : ""}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {/* Date Mode Toggle */}
            <div
              role="group"
              aria-label="Date source"
              className="flex items-center overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep font-mono text-[9.5px] sm:text-[10px]"
            >
              <button
                type="button"
                aria-pressed={!confirmedOnly}
                onClick={() => setConfirmedOnly(false)}
                className={`whitespace-nowrap px-2 py-1.5 uppercase tracking-[0.04em] transition sm:px-2.5 sm:tracking-[0.05em] ${
                  !confirmedOnly
                    ? "bg-surface-elevated text-accent"
                    : "text-muted hover:text-ink"
                }`}
              >
                All (w/ fallback)
              </button>
              <button
                type="button"
                aria-pressed={confirmedOnly}
                onClick={() => setConfirmedOnly(true)}
                className={`whitespace-nowrap border-l border-ink/[0.14] px-2 py-1.5 uppercase tracking-[0.04em] transition sm:px-2.5 sm:tracking-[0.05em] ${
                  confirmedOnly
                    ? "bg-surface-elevated text-accent"
                    : "text-muted hover:text-ink"
                }`}
              >
                Confirmed dates
              </button>
            </div>

            {/* Privacy Toggle */}
            {hasMoneyData && (
              <button
                type="button"
                aria-pressed={hideMoney}
                onClick={toggleHideMoney}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1.5 font-mono text-[9.5px] uppercase tracking-[0.05em] transition sm:px-2.5 sm:text-[10px] sm:tracking-[0.06em] ${
                  hideMoney
                    ? "border-accent/55 bg-accent/15 text-accent"
                    : "border-ink/[0.14] bg-canvas-deep text-muted hover:text-ink"
                }`}
              >
                {hideMoney ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                <span>{hideMoney ? "Show $" : "Hide $"}</span>
              </button>
            )}

            {/* Customize Popover */}
            {availableSections.length > 0 && (
              <div ref={customizeRef} className="relative">
                <button
                  type="button"
                  aria-expanded={customizeOpen}
                  aria-haspopup="true"
                  onClick={() => setCustomizeOpen((v) => !v)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1.5 font-mono text-[9.5px] uppercase tracking-[0.05em] transition sm:px-2.5 sm:text-[10px] sm:tracking-[0.06em] ${
                    customizeOpen
                      ? "border-accent/55 bg-surface-elevated text-ink"
                      : "border-ink/[0.14] bg-canvas-deep text-muted hover:text-ink"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Customize</span>
                </button>

                {customizeOpen && (
                  <div
                    role="dialog"
                    aria-label="Customize Year in Vinyl sections"
                    className="absolute right-0 top-full z-40 mt-2 w-64 rounded-[3px] border border-ink/[0.18] bg-[#241f1a] p-3.5 shadow-[0_14px_34px_rgba(0,0,0,0.68)]"
                  >
                    <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-ink/[0.12] pb-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.09em] text-ink">
                        Visible Sections
                      </span>
                      <button
                        type="button"
                        onClick={resetSections}
                        className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-accent hover:underline"
                      >
                        Reset all
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {availableSections.map((key) => {
                        const checked = !hiddenSections.has(key);
                        return (
                          <label
                            key={key}
                            className="flex cursor-pointer items-center gap-2.5 rounded-[2px] px-1.5 py-1 text-xs text-ink/90 hover:bg-surface"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSection(key)}
                              className="h-3.5 w-3.5 accent-[#d6a054]"
                            />
                            <span className="truncate">{SECTION_LABELS[key]}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Year Selector Pills */}
        {data.available_years.length > 0 && (
          <div
            role="group"
            aria-label="Select year"
            className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap"
          >
            {data.available_years.map((yr) => {
              const active = yr === displayYear;
              return (
                <button
                  key={yr}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedYear(yr)}
                  className={`shrink-0 rounded-[2px] border px-3 py-1 font-mono text-[11px] tabular-nums transition ${
                    active
                      ? "border-accent/65 bg-accent/15 font-semibold text-accent"
                      : "border-ink/[0.12] bg-canvas-deep text-muted hover:border-ink/[0.25] hover:text-ink"
                  }`}
                >
                  {yr}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-[2px] border border-[#d98276]/40 bg-[#d98276]/10 px-4 py-2.5 font-mono text-[11px] text-ink">
          {error}
        </div>
      )}

      {/* Empty State */}
      {emptyYear ? (
        <div className="border-b border-ink/[0.12] py-16 text-center">
          <Disc3 className="mx-auto h-7 w-7 text-dim" />
          <h3 className="mt-3 font-serif text-xl text-ink">
            {confirmedOnly
              ? `No confirmed purchase dates in ${displayYear ?? "this selection"}`
              : "No dated pickups yet"}
          </h3>
          <p className="mx-auto mt-1.5 max-w-md text-xs text-muted">
            {confirmedOnly
              ? "Switch back to include Discogs date-added fallbacks, or add purchase dates to your releases."
              : "Once releases have purchase dates or Discogs date-added timestamps, your annual recap will appear here."}
          </p>
          {confirmedOnly && (
            <button
              type="button"
              onClick={() => setConfirmedOnly(false)}
              className="mt-4 rounded-[2px] border border-accent/55 bg-accent/15 px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-accent transition hover:bg-accent/25"
            >
              Show all (w/ fallback)
            </button>
          )}
        </div>
      ) : (
        <div className={`space-y-6 transition-opacity sm:space-y-8 ${loading ? "opacity-60" : ""}`}>
          {/* 1. Hero KPI Strip */}
          <div className="grid grid-cols-2 gap-x-4 gap-y-4 border-b border-ink/[0.12] pb-5 sm:gap-x-6 lg:grid-cols-4">
            <KpiCard
              label="Records Picked Up"
              value={data.footprint.total_records.toLocaleString()}
              detail={
                data.footprint.unit_counts.length > 0
                  ? data.footprint.unit_counts.join(" · ")
                  : `${data.footprint.total_discs} discs`
              }
            />
            <KpiCard
              label="Shelf Space Added"
              value={formatShelfWidth(data.footprint.shelf_width_cm)}
              detail={`${data.footprint.kallax_cubes.toFixed(1)} Kallax · ${data.footprint.weight_kg.toFixed(1)} kg (${(
                data.footprint.weight_kg * LBS_PER_KG
              ).toFixed(1)} lb) · ${(data.footprint.shelf_width_cm / CM_PER_FOOT).toFixed(1)} ft`}
            />
            {showMoney && data.ledger ? (
              <KpiCard
                label="Total Spend"
                value={formatUsd(data.ledger.total_spend_usd)}
                detail={`Avg ${formatUsd(data.ledger.avg_cost_per_record_usd)} / rec · ${formatUsd(
                  data.ledger.avg_cost_per_disc_usd,
                )} / disc`}
                accentClass="text-accent"
              />
            ) : (
              <KpiCard
                label="Listening Time"
                value={formatDuration(data.listening.total_duration_seconds)}
                detail={`${data.listening.total_tracks.toLocaleString()} tracks · ${data.listening.total_sides} sides`}
                accentClass="text-accent"
              />
            )}
            <KpiCard
              label="Colored Wax"
              value={`${Math.round(data.pressing.colored_pct)}%`}
              detail={`${data.pressing.colored_count}/${data.footprint.vinyl_count} vinyl${
                data.pressing.top_finish ? ` · Top: ${data.pressing.top_finish}` : ""
              }`}
              accentClass={data.pressing.colored_pct >= 50 ? "text-gain" : "text-ink"}
            />
          </div>

          {/* 2. AI Liner Notes Card */}
          {isVisible("narrative") && (
            <section
              aria-label="AI Liner Notes"
              data-testid="yiv-narrative-card"
              className="rounded-[2px] border border-ink/[0.14] border-l-2 border-l-accent bg-surface px-4 py-4 sm:px-6 sm:py-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.11em] text-accent">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span>AI Liner Notes</span>
                  {data.narrative?.stale && (
                    <span className="rounded-[2px] border border-accent/45 bg-accent/10 px-1.5 py-px text-[9px] tracking-[0.06em] text-accent">
                      Collection updated
                    </span>
                  )}
                </div>
                {data.llm_configured && (
                  <button
                    type="button"
                    disabled={generatingNarrative}
                    onClick={() => void handleGenerateNarrative(Boolean(data.narrative))}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-accent/50 bg-accent/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.06em] text-accent transition hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${generatingNarrative ? "animate-spin" : ""}`}
                    />
                    <span>
                      {generatingNarrative
                        ? "Writing..."
                        : data.narrative
                          ? "Regenerate"
                          : "Generate Liner Notes"}
                    </span>
                  </button>
                )}
              </div>

              {narrativeError && (
                <div className="mt-3 rounded-[2px] border border-[#d98276]/40 bg-[#d98276]/10 px-3 py-2 font-mono text-[10.5px] text-[#f0b4ab]">
                  {narrativeError}
                </div>
              )}

              {data.narrative ? (
                <div className="mt-3 space-y-3">
                  <h3 className="font-serif text-xl font-medium leading-snug text-ink sm:text-[24px]">
                    “{data.narrative.headline}”
                  </h3>
                  <p className="max-w-3xl text-sm leading-relaxed text-ink/85">
                    {data.narrative.summary}
                  </p>
                  {data.narrative.highlights.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {data.narrative.highlights.map((bullet, idx) => (
                        <div
                          key={`${idx}-${bullet}`}
                          className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-2.5 py-1.5 font-mono text-[10.5px] leading-snug text-muted"
                        >
                          {bullet}
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="font-mono text-[9.5px] text-dim">
                    {data.narrative.model ? `Model: ${data.narrative.model}` : "Cached summary"}
                    {data.narrative.stale
                      ? " · Shelf changed since these notes were written"
                      : ""}
                  </div>
                </div>
              ) : (
                <p className="mt-2.5 text-xs text-muted">
                  Generate a short editorial recap summarizing your {displayYear} pickups, pacing,
                  sleeve mood, and standout pressings. No notes are generated automatically.
                </p>
              )}
            </section>
          )}

          {/* 3. Monthly Rhythm & Year Bookends */}
          {isVisible("rhythm") && (
            <section className="space-y-4 border-b border-ink/[0.12] pb-6">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h3 className="font-serif text-lg font-medium text-ink sm:text-xl">
                    Monthly Rhythm
                  </h3>
                  <p className="mt-0.5 font-mono text-[10.5px] text-muted">
                    {showMoney && data.ledger
                      ? "Pickups and USD spend across the 12 months"
                      : "Pickups across the 12 months"}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                  {data.peak_month && (
                    <span className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-2 py-1 text-ink/90 tabular-nums">
                      Peak: <strong className="text-accent">{data.peak_month.label}</strong> (
                      {data.peak_month.count})
                    </span>
                  )}
                  <span className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-2 py-1 text-muted tabular-nums">
                    Active: <strong className="text-ink">{data.active_months}/12</strong>
                  </span>
                  {data.longest_month_streak > 0 && (
                    <span className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-2 py-1 text-muted tabular-nums">
                      Streak: <strong className="text-gain">{data.longest_month_streak} mo</strong>
                    </span>
                  )}
                  {data.longest_dry_spell_days !== null && data.longest_dry_spell_days > 0 && (
                    <span className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-2 py-1 text-muted tabular-nums">
                      Dry spell:{" "}
                      <strong className="text-ink">{data.longest_dry_spell_days}d</strong>
                    </span>
                  )}
                </div>
              </div>

              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={data.months}
                    margin={{ top: 8, right: showMoney && data.ledger ? 10 : 8, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#2b241d" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: "#8e8273", fontSize: 10 }}
                      stroke="#3a3229"
                    />
                    <YAxis
                      yAxisId="count"
                      allowDecimals={false}
                      tick={{ fill: "#8e8273", fontSize: 10 }}
                      stroke="#3a3229"
                    />
                    {showMoney && data.ledger && (
                      <YAxis
                        yAxisId="spend"
                        orientation="right"
                        tick={{ fill: "#85c299", fontSize: 10 }}
                        tickFormatter={(v) => `$${v}`}
                        width={46}
                        stroke="#3a3229"
                      />
                    )}
                    <Tooltip
                      contentStyle={TOOLTIP_STYLE}
                      itemStyle={{ color: "#f2ece1" }}
                      labelStyle={{
                        color: "#a39686",
                        fontFamily: "JetBrains Mono, monospace",
                        fontSize: 11,
                      }}
                      formatter={(val: number, name: string) =>
                        name === "Spend (USD)" ? [formatUsd(val), name] : [val, name]
                      }
                    />
                    <Bar
                      yAxisId="count"
                      dataKey="count"
                      name="Pickups"
                      fill="#d6a054"
                      radius={[2, 2, 0, 0]}
                    />
                    {showMoney && data.ledger && (
                      <Line
                        yAxisId="spend"
                        type="monotone"
                        dataKey="spend_usd"
                        name="Spend (USD)"
                        stroke="#85c299"
                        strokeWidth={2}
                        dot={{ r: 2.5, fill: "#85c299" }}
                      />
                    )}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>

              {(data.first_pickup || data.last_pickup) && (
                <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
                  {data.first_pickup && (
                    <ReleaseSpotlightCard
                      label="First Pickup"
                      item={data.first_pickup}
                      meta={data.first_pickup.acquired_date ?? String(displayYear ?? "")}
                      onOpen={handleOpenRelease}
                    />
                  )}
                  {data.last_pickup &&
                    data.last_pickup.release_id !== data.first_pickup?.release_id && (
                      <ReleaseSpotlightCard
                        label="Final Pickup"
                        item={data.last_pickup}
                        meta={data.last_pickup.acquired_date ?? String(displayYear ?? "")}
                        onOpen={handleOpenRelease}
                      />
                    )}
                </div>
              )}
            </section>
          )}

          {/* 4. Color Palette of the Year & Pressing Craft */}
          {isVisible("palette") && (
            <section className="space-y-5 border-b border-ink/[0.12] pb-6">
              <div>
                <h3 className="font-serif text-lg font-medium text-ink sm:text-xl">
                  Color Palette &amp; Pressing Craft
                </h3>
                <p className="mt-0.5 font-mono text-[10.5px] text-muted">
                  Click any sleeve hue to filter the Cover Wall below
                </p>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {data.palette_swatches.length > 0 && (
                  <div className="space-y-3">
                    <div className="font-mono text-[10px] uppercase tracking-[0.09em] text-dim">
                      Sleeve Palette Ribbon
                    </div>
                    <div
                      className="flex h-10 w-full overflow-hidden rounded-[2px] border border-ink/[0.14] bg-canvas-deep"
                      role="group"
                      aria-label="Filter Cover Wall by sleeve palette"
                    >
                      {data.palette_swatches.map((sw) => {
                        const active = activeHueKey === sw.key;
                        const widthPct =
                          totalPaletteCount > 0 ? (sw.count / totalPaletteCount) * 100 : 0;
                        return (
                          <button
                            key={sw.key}
                            type="button"
                            aria-pressed={active}
                            title={`${sw.label}: ${sw.count} (${sw.pct}%)`}
                            onClick={() =>
                              setActiveHueKey((cur) => (cur === sw.key ? null : sw.key))
                            }
                            style={{ width: `${widthPct}%`, backgroundColor: sw.hex }}
                            className={`h-full border-r border-canvas/70 transition last:border-r-0 hover:brightness-110 ${
                              active ? "ring-2 ring-inset ring-ink" : ""
                            }`}
                          />
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {data.palette_swatches.map((sw) => {
                        const active = activeHueKey === sw.key;
                        return (
                          <button
                            key={sw.key}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              setActiveHueKey((cur) => (cur === sw.key ? null : sw.key))
                            }
                            className={`inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-1 font-mono text-[10px] transition ${
                              active
                                ? "border-accent bg-accent/15 text-ink"
                                : "border-ink/[0.12] bg-canvas-deep text-muted hover:text-ink"
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className="h-2.5 w-2.5 shrink-0 rounded-[1px] ring-1 ring-ink/20"
                              style={{ backgroundColor: sw.hex }}
                            />
                            <span>{sw.label}</span>
                            <span className="text-dim tabular-nums">{sw.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {data.pressing.by_finish.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.09em] text-dim">
                        Vinyl Finishes ({data.footprint.vinyl_count} LPs)
                      </span>
                      <span className="font-mono text-[10px] text-accent tabular-nums">
                        {Math.round(data.pressing.colored_pct)}% colored
                      </span>
                    </div>
                    <div className="space-y-2">
                      {data.pressing.by_finish.map((b) => (
                        <div key={b.label} className="space-y-1">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="truncate text-ink/90">{b.label}</span>
                            <span className="shrink-0 font-mono text-[10px] text-muted tabular-nums">
                              {b.count} ({b.pct.toFixed(0)}%)
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-[1px] bg-canvas-deep">
                            <div
                              className="h-full"
                              style={{
                                width: `${Math.max(4, b.pct)}%`,
                                backgroundColor: FINISH_COLORS[b.label] ?? "#d6a054",
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                    {data.pressing.by_disc_config.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {data.pressing.by_disc_config.map((c) => (
                          <span
                            key={c.label}
                            className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-2 py-0.5 font-mono text-[10px] text-muted tabular-nums"
                          >
                            <span className="text-ink/90">{c.label}</span>
                            <span className="text-accent">{c.count}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 5. The Ledger (auto-hidden when !ledger || hideMoney) */}
          {isVisible("ledger") && data.ledger && (
            <section
              aria-label="The Ledger"
              data-testid="yiv-ledger-section"
              className="space-y-4 border-b border-ink/[0.12] pb-6"
            >
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h3 className="font-serif text-lg font-medium text-ink sm:text-xl">
                    The Ledger
                  </h3>
                  <p className="mt-0.5 font-mono text-[10.5px] text-muted tabular-nums">
                    {data.ledger.priced_count} priced pickups ·{" "}
                    {data.ledger.cohort_traded_count} with market data
                  </p>
                </div>
                {hasCurrencyPassport && (
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                    <span className="uppercase tracking-[0.08em] text-dim">Currencies:</span>
                    {data.ledger.currencies.map((c) => (
                      <span
                        key={c.code}
                        className="rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-2 py-0.5 text-ink/90 tabular-nums"
                      >
                        {c.code} · {c.count} ({formatUsd(c.spend_usd)})
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:gap-x-6 lg:grid-cols-4">
                <KpiCard
                  label="Cohort Spend"
                  value={formatUsd(data.ledger.cohort_traded_cost_usd)}
                  detail={`${data.ledger.cohort_traded_count} traded items`}
                />
                <KpiCard
                  label="Current Market Value"
                  value={formatUsd(data.ledger.cohort_traded_value_usd)}
                  detail={`Total spent: ${formatUsd(data.ledger.total_spend_usd)}`}
                  accentClass="text-accent"
                />
                <KpiCard
                  label="Cohort Return"
                  value={formatUsd(data.ledger.cohort_gain_usd, true)}
                  detail={formatPct(data.ledger.cohort_gain_pct)}
                  accentClass={
                    data.ledger.cohort_gain_usd >= 0 ? "text-gain" : "text-loss"
                  }
                />
                <KpiCard
                  label="Average Cost"
                  value={formatUsd(data.ledger.avg_cost_per_record_usd)}
                  detail={`${formatUsd(data.ledger.avg_cost_per_disc_usd)} per disc`}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {data.ledger.priciest_pickup && (
                  <ReleaseSpotlightCard
                    label="Priciest Pickup"
                    item={data.ledger.priciest_pickup}
                    meta={formatUsd(data.ledger.priciest_pickup.price_usd)}
                    onOpen={handleOpenRelease}
                  />
                )}
                {data.ledger.best_bargain && (
                  <ReleaseSpotlightCard
                    label="Best Bargain"
                    item={data.ledger.best_bargain}
                    meta={formatUsd(data.ledger.best_bargain.price_usd)}
                    metaClass="text-[#89b4c4]"
                    onOpen={handleOpenRelease}
                  />
                )}
                {data.ledger.biggest_gainer && (
                  <ReleaseSpotlightCard
                    label="Biggest Gainer"
                    item={data.ledger.biggest_gainer}
                    meta={`${formatUsd(data.ledger.biggest_gainer.gain_usd, true)} (${formatPct(
                      data.ledger.biggest_gainer.gain_pct,
                    )})`}
                    metaClass="text-gain"
                    icon={<TrendingUp className="h-3 w-3 text-gain" />}
                    onOpen={handleOpenRelease}
                  />
                )}
              </div>
            </section>
          )}

          {/* 6. Taste, Time-Travel, Listening & Digging Spots */}
          {(isVisible("taste") || isVisible("retailers") || isVisible("franchises")) && (
            <section className="space-y-6 border-b border-ink/[0.12] pb-6">
              {isVisible("taste") && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <div>
                      <h3 className="font-serif text-lg font-medium text-ink sm:text-xl">
                        Taste &amp; Time-Travel
                      </h3>
                      <p className="mt-0.5 font-mono text-[10.5px] text-muted tabular-nums">
                        {data.listening.total_tracks.toLocaleString()} tracks
                        {data.listening.total_duration_seconds > 0
                          ? ` · ${formatDuration(data.listening.total_duration_seconds)}`
                          : ""}
                        {data.listening.total_sides > 0
                          ? ` · ${data.listening.total_sides} sides to flip`
                          : ""}
                        {data.taste.median_release_year
                          ? ` · Median release ${data.taste.median_release_year}`
                          : ""}
                      </p>
                    </div>
                    <div className="font-mono text-[10px] text-muted tabular-nums">
                      <span className="text-gain">{data.taste.new_artists_count}</span> new ·{" "}
                      <span className="text-ink">{data.taste.returning_artists_count}</span>{" "}
                      returning artists
                    </div>
                  </div>

                  {/* Era Bookends */}
                  {(data.taste.oldest_release || data.taste.newest_release) && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {data.taste.oldest_release && (
                        <ReleaseSpotlightCard
                          label="Oldest Release"
                          item={data.taste.oldest_release}
                          meta={`Released ${data.taste.oldest_release.year ?? "—"}`}
                          onOpen={handleOpenRelease}
                        />
                      )}
                      {data.taste.newest_release &&
                        data.taste.newest_release.release_id !==
                          data.taste.oldest_release?.release_id && (
                          <ReleaseSpotlightCard
                            label="Newest Release"
                            item={data.taste.newest_release}
                            meta={`Released ${data.taste.newest_release.year ?? "—"}`}
                            metaClass="text-[#89b4c4]"
                            onOpen={handleOpenRelease}
                          />
                        )}
                    </div>
                  )}

                  {/* Decade Strip */}
                  {data.taste.by_decade.length > 0 && (
                    <div className="flex flex-wrap items-end gap-3 pt-1">
                      {data.taste.by_decade.map((d) => (
                        <div key={d.label} className="flex min-w-[44px] flex-col items-center gap-1">
                          <span className="font-mono text-[10px] text-accent tabular-nums">
                            {d.count}
                          </span>
                          <div className="flex h-10 w-7 items-end overflow-hidden rounded-[1px] bg-canvas-deep">
                            <div
                              className="w-full bg-accent/80"
                              style={{
                                height: `${Math.max(14, (d.count / maxDecadeCount) * 100)}%`,
                              }}
                            />
                          </div>
                          <span className="font-mono text-[9.5px] text-muted tabular-nums">
                            {d.label}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Artists, Styles, Labels */}
                  <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                    {data.taste.top_artists.length > 0 && (
                      <div>
                        <h4 className="mb-2 border-b border-ink/[0.1] pb-1.5 font-serif text-base text-ink">
                          Top Artists
                        </h4>
                        <ol className="divide-y divide-ink/[0.08]">
                          {data.taste.top_artists.map((a) => (
                            <li
                              key={a.label}
                              className="flex items-center justify-between gap-2 py-1.5 text-xs"
                            >
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-ink/90">{a.label}</span>
                                {a.is_new && (
                                  <span className="shrink-0 rounded-[2px] border border-gain/40 bg-gain/10 px-1 py-px font-mono text-[8.5px] uppercase tracking-[0.06em] text-gain">
                                    New
                                  </span>
                                )}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] font-semibold text-accent tabular-nums">
                                {a.count}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}

                    {data.taste.top_styles.length > 0 && (
                      <div>
                        <h4 className="mb-2 border-b border-ink/[0.1] pb-1.5 font-serif text-base text-ink">
                          Top Styles
                        </h4>
                        <ol className="divide-y divide-ink/[0.08]">
                          {data.taste.top_styles.map((s) => (
                            <li
                              key={s.label}
                              className="flex items-baseline justify-between gap-2 py-1.5 text-xs"
                            >
                              <span className="truncate text-ink/90">{s.label}</span>
                              <span className="shrink-0 font-mono text-[10px] font-semibold text-accent tabular-nums">
                                {s.count}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}

                    {data.taste.top_labels.length > 0 && (
                      <div>
                        <h4 className="mb-2 border-b border-ink/[0.1] pb-1.5 font-serif text-base text-ink">
                          Top Labels
                        </h4>
                        <ol className="divide-y divide-ink/[0.08]">
                          {data.taste.top_labels.map((l) => (
                            <li
                              key={l.label}
                              className="flex items-baseline justify-between gap-2 py-1.5 text-xs"
                            >
                              <span className="truncate text-ink/90">{l.label}</span>
                              <span className="shrink-0 font-mono text-[10px] font-semibold text-accent tabular-nums">
                                {l.count}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Retailers & Franchises */}
              {(isVisible("retailers") || isVisible("franchises")) && (
                <div
                  className={`grid grid-cols-1 gap-6 ${
                    isVisible("retailers") && isVisible("franchises") ? "lg:grid-cols-2" : ""
                  }`}
                >
                  {isVisible("retailers") && data.retailers && (
                    <div data-testid="yiv-retailers-section" className="space-y-2.5">
                      <div className="flex items-baseline justify-between gap-2 border-b border-ink/[0.1] pb-1.5">
                        <h4 className="flex items-center gap-1.5 font-serif text-base text-ink">
                          <Store className="h-3.5 w-3.5 text-accent" />
                          <span>Digging Spots</span>
                        </h4>
                        <span className="font-mono text-[10px] text-muted tabular-nums">
                          {data.retailers.total_retailers} shops ·{" "}
                          <span className="text-gain">{data.retailers.new_retailers_count}</span>{" "}
                          new
                        </span>
                      </div>
                      <ol className="divide-y divide-ink/[0.08]">
                        {data.retailers.top_retailers.map((r) => (
                          <li
                            key={r.label}
                            className="flex items-center justify-between gap-2 py-1.5 text-xs"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-ink/90">{r.label}</span>
                              {r.is_new && (
                                <span className="shrink-0 rounded-[2px] border border-gain/40 bg-gain/10 px-1 py-px font-mono text-[8.5px] uppercase tracking-[0.06em] text-gain">
                                  New
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-muted tabular-nums">
                              <strong className="text-accent">{r.count}</strong>
                              {showMoney && r.spend_usd > 0
                                ? ` · ${formatUsd(r.spend_usd)}`
                                : ""}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  {isVisible("franchises") && data.franchises && (
                    <div data-testid="yiv-franchises-section" className="space-y-3">
                      <div className="flex items-baseline justify-between gap-2 border-b border-ink/[0.1] pb-1.5">
                        <h4 className="flex items-center gap-1.5 font-serif text-base text-ink">
                          <Tag className="h-3.5 w-3.5 text-accent" />
                          <span>Franchise Spotlight</span>
                        </h4>
                        <span className="font-mono text-[10px] text-muted tabular-nums">
                          {data.franchises.tagged_count} tagged ({Math.round(data.franchises.tagged_pct)}%)
                        </span>
                      </div>
                      <div
                        className="flex h-3 w-full overflow-hidden rounded-[2px] border border-ink/[0.12] bg-canvas-deep"
                        role="img"
                        aria-label="Franchise media split bar"
                      >
                        {data.franchises.media_split.map((m) => (
                          <div
                            key={m.label}
                            title={`${m.label}: ${m.count}`}
                            style={{
                              width: `${(m.count / data.franchises!.tagged_count) * 100}%`,
                              backgroundColor: MEDIA_SPLIT_COLORS[m.label] ?? "#d6a054",
                            }}
                            className="h-full border-r border-canvas/70 last:border-r-0"
                          />
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-muted">
                        {data.franchises.media_split.map((m) => (
                          <span key={m.label} className="inline-flex items-center gap-1">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 rounded-[1px]"
                              style={{
                                backgroundColor: MEDIA_SPLIT_COLORS[m.label] ?? "#d6a054",
                              }}
                            />
                            <span>{m.label}</span>
                            <span className="text-ink/80 tabular-nums">{m.count}</span>
                          </span>
                        ))}
                      </div>
                      <ol className="divide-y divide-ink/[0.08]">
                        {data.franchises.top_franchises.map((f) => (
                          <li
                            key={f.name}
                            className="flex items-baseline justify-between gap-2 py-1.5 text-xs"
                          >
                            <span className="truncate text-ink/90">{f.name}</span>
                            <span className="shrink-0 font-mono text-[10px] text-muted tabular-nums">
                              {f.media_type} · <strong className="text-accent">{f.count}</strong>
                            </span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* 7. Collectors' Corner */}
          {isVisible("collectors") && (
            <section className="space-y-4 border-b border-ink/[0.12] pb-6">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h3 className="font-serif text-lg font-medium text-ink sm:text-xl">
                    Collectors&apos; Corner
                  </h3>
                  <p className="mt-0.5 font-mono text-[10.5px] text-muted tabular-nums">
                    {[
                      data.rarity ? `Median ${data.rarity.median_have.toLocaleString()} have` : null,
                      data.rarity && data.rarity.off_market_count > 0
                        ? `${data.rarity.off_market_count} off-market`
                        : null,
                      data.editions ? `${data.editions.numbered_count} numbered` : null,
                      data.ratings ? `Avg ${data.ratings.avg_rating.toFixed(1)}★` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Standout pressings and milestones"}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {data.rarity?.rarest_pickup && (
                  <ReleaseSpotlightCard
                    label="Rarest Pickup"
                    item={data.rarity.rarest_pickup}
                    meta={`${(data.rarity.rarest_pickup.have ?? 0).toLocaleString()} have · ${(
                      data.rarity.rarest_pickup.want ?? 0
                    ).toLocaleString()} want`}
                    metaClass="text-[#89b4c4]"
                    icon={<Gem className="h-3 w-3 text-[#89b4c4]" />}
                    onOpen={handleOpenRelease}
                  />
                )}
                {data.rarity?.most_wanted_pickup && (
                  <ReleaseSpotlightCard
                    label="Most Wanted"
                    item={data.rarity.most_wanted_pickup}
                    meta={`${(data.rarity.most_wanted_pickup.want_have_ratio ?? 0).toFixed(2)}× want/have`}
                    metaClass="text-[#d98276]"
                    icon={<Flame className="h-3 w-3 text-[#d98276]" />}
                    onOpen={handleOpenRelease}
                  />
                )}
                {data.editions?.lowest_numbered && (
                  <ReleaseSpotlightCard
                    label="Lowest Numbered"
                    item={data.editions.lowest_numbered}
                    meta={data.editions.lowest_numbered.edition_stamp ?? "Numbered"}
                    icon={<Hash className="h-3 w-3 text-accent" />}
                    onOpen={handleOpenRelease}
                  />
                )}
                {data.preorders?.longest_wait && (
                  <ReleaseSpotlightCard
                    label={`Patience Award (${data.preorders.arrived_count} arrived)`}
                    item={data.preorders.longest_wait}
                    meta={`${data.preorders.longest_wait.wait_days}d wait · avg ${Math.round(
                      data.preorders.avg_wait_days,
                    )}d`}
                    metaClass="text-[#c49cd8]"
                    icon={<Clock className="h-3 w-3 text-[#c49cd8]" />}
                    onOpen={handleOpenRelease}
                  />
                )}
                {data.ratings?.top_rated?.[0] && (
                  <ReleaseSpotlightCard
                    label={`Top Rated (${data.ratings.five_star_count} five-star)`}
                    item={data.ratings.top_rated[0]}
                    meta={`${data.ratings.top_rated[0].rating ?? 0}/5 · ${data.ratings.rated_count} rated`}
                    icon={<Star className="h-3 w-3 text-accent" />}
                    onOpen={handleOpenRelease}
                  />
                )}
                {data.rarity && data.rarity.off_market_count > 0 && data.rarity.off_market_sample[0] && (
                  <ReleaseSpotlightCard
                    label={`Off-Market (${data.rarity.off_market_count})`}
                    item={data.rarity.off_market_sample[0]}
                    meta="0 copies currently listed"
                    metaClass="text-[#d98276]"
                    icon={<Award className="h-3 w-3 text-[#d98276]" />}
                    onOpen={handleOpenRelease}
                  />
                )}
              </div>
            </section>
          )}

          {/* 8. Year Cover Wall */}
          {isVisible("wall") && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h3 className="font-serif text-lg font-medium text-ink sm:text-xl">
                    {displayYear} Cover Wall
                  </h3>
                  <p className="mt-0.5 font-mono text-[10.5px] text-muted tabular-nums">
                    {visibleWallRecords.length} of {data.records.length} pickups
                    {activeSwatch ? ` matching ${activeSwatch.label}` : " in chronological order"}
                  </p>
                </div>
                {activeSwatch && (
                  <button
                    type="button"
                    onClick={() => setActiveHueKey(null)}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-accent/55 bg-accent/15 px-2.5 py-1 font-mono text-[10px] text-accent transition hover:bg-accent/25"
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-[1px]"
                      style={{ backgroundColor: activeSwatch.hex }}
                    />
                    <span>{activeSwatch.label}</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7">
                {visibleWallRecords.map((rec) => (
                  <button
                    key={rec.release_id}
                    type="button"
                    data-release-card={rec.release_id}
                    onClick={(e) => handleOpenRelease(e.currentTarget, rec.release_id)}
                    className="group text-left transition active:scale-[0.98]"
                  >
                    <div
                      data-transition-cover
                      className="aspect-square w-full overflow-hidden rounded-[2px] bg-canvas-deep ring-1 ring-ink/[0.12] transition group-hover:ring-accent/60"
                    >
                      <div data-transition-cover-media className="h-full w-full">
                        <CoverArt
                          src={withCoverWidth(rec.cover_image, 160)}
                          title={rec.title}
                          className="h-full w-full"
                        />
                      </div>
                    </div>
                    <div className="mt-1.5 truncate font-serif text-[12px] leading-tight text-ink group-hover:text-accent">
                      {rec.title}
                    </div>
                    <div className="truncate font-mono text-[9.5px] text-dim tabular-nums">
                      {rec.acquired_date ?? rec.artists[0] ?? ""}
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* 9. Quiet Footer Discovery Note */}
          {missingDiscoveryHints.length > 0 && (
            <p
              data-testid="yiv-discovery-note"
              className="border-t border-ink/[0.08] pt-4 font-mono text-[10px] leading-relaxed text-dim"
            >
              Add {missingDiscoveryHints.join(", ")} to unlock even more {displayYear} highlights.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
