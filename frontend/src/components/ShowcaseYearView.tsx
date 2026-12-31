import {
  Award,
  Calendar,
  Disc3,
  Flame,
  Gem,
  Hash,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  ShowcaseYearInVinylData,
  ShowcaseYearMonthPoint,
  ShowcaseYearRecap,
  ShowcaseYearReleaseRef,
} from "../showcaseTypes";
import { ReleaseCoverThumb, ReleaseCoverTrigger } from "./ReleaseCoverTrigger";

export interface ShowcaseYearViewProps {
  selectedYear: number | null;
  onSelectYear: (year: number) => void;
  cachedData: ShowcaseYearInVinylData | null;
  onDataLoaded: (data: ShowcaseYearInVinylData) => void;
  onOpenRelease: (el: HTMLElement | null, releaseId: number) => void;
  formatCoverSrc?: (url: string | null) => string | null;
}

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

function resolveRecap(
  data: ShowcaseYearInVinylData | null,
  selectedYear: number | null,
): { year: number | null; recap: ShowcaseYearRecap | null } {
  if (!data || data.available_years.length === 0) {
    return { year: null, recap: null };
  }
  const preferred =
    selectedYear !== null && data.years[String(selectedYear)]
      ? selectedYear
      : data.default_year !== null && data.years[String(data.default_year)]
        ? data.default_year
        : data.available_years[0];
  return {
    year: preferred ?? null,
    recap: preferred !== undefined ? (data.years[String(preferred)] ?? null) : null,
  };
}

function KpiCard({
  label,
  value,
  detail,
  accentClass = "text-[#f2ece1]",
  className = "",
}: {
  label: string;
  value: string;
  detail?: React.ReactNode;
  accentClass?: string;
  className?: string;
}) {
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-[#a39686] sm:text-[10px]">
        {label}
      </div>
      <div
        className={`mt-0.5 truncate font-serif text-[22px] font-medium tabular-nums sm:mt-1.5 sm:text-[28px] ${accentClass}`}
      >
        {value}
      </div>
      {detail && (
        <div className="mt-0.5 font-mono text-[9.5px] leading-snug text-[#a39686] tabular-nums sm:mt-1 sm:text-[10px]">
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
  metaClass = "text-[#d6a054]",
  icon,
  onOpen,
  formatCoverSrc,
}: {
  label: string;
  item: ShowcaseYearReleaseRef;
  meta: string;
  metaClass?: string;
  icon?: React.ReactNode;
  onOpen: (el: HTMLElement | null, releaseId: number) => void;
  formatCoverSrc?: (url: string | null) => string | null;
}) {
  const clickable = item.release_id > 0;
  const coverSrc = formatCoverSrc ? formatCoverSrc(item.cover_image) : item.cover_image;
  const inner = (
    <>
      <ReleaseCoverThumb
        src={coverSrc}
        title={item.title}
        className="h-14 w-14 shrink-0 overflow-hidden rounded-[2px] bg-[#14110e] ring-1 ring-[rgba(242,236,225,0.12)] sm:h-16 sm:w-16"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#a39686]">
          {icon}
          <span className="truncate">{label}</span>
        </div>
        <div className="mt-0.5 truncate font-serif text-[15px] font-medium text-[#f2ece1]">
          {item.title}
        </div>
        <div className="truncate text-[11px] text-[#a39686]">
          {item.artists.length > 0 ? item.artists.join(", ") : "Unknown Artist"}
        </div>
        <div
          className={`mt-1 truncate font-mono text-[10px] font-semibold tabular-nums ${metaClass}`}
        >
          {meta}
        </div>
      </div>
    </>
  );

  if (!clickable) {
    return (
      <div className="flex items-center gap-3.5 rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#1d1915]/75 p-3 text-left">
        {inner}
      </div>
    );
  }

  return (
    <ReleaseCoverTrigger
      releaseId={item.release_id}
      onOpenFromElement={onOpen}
      className="flex w-full items-center gap-3.5 rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#1d1915]/75 p-3 text-left transition hover:border-[#d6a054]/45 hover:bg-[#241f1a] active:scale-[0.99]"
    >
      {inner}
    </ReleaseCoverTrigger>
  );
}

function MonthlyRhythmChart({
  months,
  peakMonthKey,
  activeMonth,
  onActiveMonthChange,
}: {
  months: ShowcaseYearMonthPoint[];
  peakMonthKey: string | null;
  activeMonth: string | null;
  onActiveMonthChange: (month: string | null) => void;
}) {
  const maxCount = Math.max(1, ...months.map((m) => m.count));

  return (
    <div
      role="group"
      aria-label="Monthly pickups bar chart"
      data-testid="showcase-year-monthly-chart"
      className="grid grid-cols-12 items-end gap-1 border-b border-[rgba(242,236,225,0.12)] px-0.5 pb-1 pt-5 sm:gap-2.5 sm:px-2"
    >
      {months.map((m) => {
        const isPeak = peakMonthKey !== null && m.month === peakMonthKey && m.count > 0;
        const isActive = activeMonth === m.month;
        const heightPct = m.count > 0 ? Math.max(10, Math.round((m.count / maxCount) * 100)) : 0;
        return (
          <button
            key={m.month}
            type="button"
            aria-label={`${m.label}: ${m.count} ${m.count === 1 ? "pickup" : "pickups"}, ${m.discs} ${m.discs === 1 ? "disc" : "discs"}`}
            onMouseEnter={() => onActiveMonthChange(m.month)}
            onMouseLeave={() => onActiveMonthChange(null)}
            onFocus={() => onActiveMonthChange(m.month)}
            onBlur={() => onActiveMonthChange(null)}
            className="group flex min-w-0 flex-col items-center gap-1.5 rounded-[2px] pb-1 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054]"
          >
            <div className="flex h-36 w-full flex-col items-center justify-end sm:h-44">
              {m.count > 0 && (
                <span
                  className={`mb-1 font-mono text-[9.5px] leading-none tabular-nums transition sm:text-[10.5px] ${
                    isPeak || isActive ? "font-semibold text-[#d6a054]" : "text-[#a39686]"
                  }`}
                >
                  {m.count}
                </span>
              )}
              {m.count > 0 ? (
                <div
                  className={`w-full max-w-[34px] rounded-t-[2px] transition-colors ${
                    isPeak
                      ? isActive
                        ? "bg-[#e3b268]"
                        : "bg-[#d6a054]"
                      : isActive
                        ? "bg-[#d6a054]"
                        : "bg-[#7f6642] group-hover:bg-[#b88a4a]"
                  }`}
                  style={{ height: `${heightPct}%` }}
                />
              ) : (
                <div className="h-[2px] w-full max-w-[34px] bg-[rgba(242,236,225,0.10)]" />
              )}
            </div>
            <span
              className={`font-mono text-[9px] uppercase tracking-[0.02em] transition sm:text-[10px] ${
                isPeak || isActive ? "text-[#f2ece1]" : "text-[#8e8273]"
              }`}
            >
              <span className="sm:hidden">{m.label.slice(0, 1)}</span>
              <span className="hidden sm:inline">{m.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function ShowcaseYearView({
  selectedYear,
  onSelectYear,
  cachedData,
  onDataLoaded,
  onOpenRelease,
  formatCoverSrc,
}: ShowcaseYearViewProps) {
  const [loading, setLoading] = useState(!cachedData);
  const [error, setError] = useState<string | null>(null);
  const [activeHueKey, setActiveHueKey] = useState<string | null>(null);
  const [hoveredMonth, setHoveredMonth] = useState<string | null>(null);
  const [retrySeq, setRetrySeq] = useState(0);

  useEffect(() => {
    if (cachedData) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const load = async () => {
      try {
        const res = await fetch("./data/year-in-vinyl.json", { cache: "no-cache" });
        if (!res.ok) throw new Error(`Could not load Year in Vinyl (${res.status})`);
        const payload: ShowcaseYearInVinylData = await res.json();
        if (cancelled) return;
        onDataLoaded(payload);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load Year in Vinyl");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [cachedData, onDataLoaded, retrySeq]);

  const { year: displayYear, recap } = useMemo(
    () => resolveRecap(cachedData, selectedYear),
    [cachedData, selectedYear],
  );

  // Reset year-scoped UI filters when switching years.
  useEffect(() => {
    setActiveHueKey(null);
    setHoveredMonth(null);
  }, [displayYear]);

  const activeSwatch = useMemo(
    () => recap?.palette_swatches.find((s) => s.key === activeHueKey) ?? null,
    [recap?.palette_swatches, activeHueKey],
  );

  const visibleWallRecords = useMemo(() => {
    if (!recap) return [];
    if (!activeSwatch) return recap.records;
    const allowed = new Set(activeSwatch.release_ids);
    return recap.records.filter((r) => allowed.has(r.release_id));
  }, [recap, activeSwatch]);

  const maxDecadeCount = useMemo(
    () => Math.max(1, ...(recap?.taste.by_decade.map((d) => d.count) ?? [1])),
    [recap?.taste.by_decade],
  );

  const activeMonthPoint = useMemo(() => {
    if (!recap) return null;
    if (hoveredMonth) {
      return recap.months.find((m) => m.month === hoveredMonth) ?? null;
    }
    return recap.peak_month;
  }, [recap, hoveredMonth]);

  if (loading && !cachedData) {
    return (
      <div className="py-24 text-center font-serif text-base italic text-[#a39686]">
        Curating Year in Vinyl…
      </div>
    );
  }

  if (error && !cachedData) {
    return (
      <div className="rounded-[2px] border border-[#d98276]/40 bg-[#d98276]/10 px-5 py-6 text-center">
        <p className="font-serif text-base text-[#f2ece1]">Could not load Year in Vinyl</p>
        <p className="mt-1 font-mono text-[11px] text-[#a39686]">{error}</p>
        <button
          type="button"
          onClick={() => setRetrySeq((s) => s + 1)}
          className="mt-4 rounded-[2px] border border-[rgba(242,236,225,0.20)] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[#f2ece1] transition hover:border-[#d6a054]/60 hover:text-[#d6a054]"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!cachedData || !recap || cachedData.available_years.length === 0) {
    return (
      <div className="py-20 text-center">
        <Disc3 className="mx-auto h-7 w-7 text-[#796d5e]" />
        <h1 className="mt-3 font-serif text-xl text-[#f2ece1]">Year in Vinyl</h1>
        <p className="mx-auto mt-1.5 max-w-md text-xs text-[#a39686]">
          No dated pickups are available in this archive yet.
        </p>
      </div>
    );
  }

  const totalPaletteCount = recap.palette_swatches.reduce((acc, s) => acc + s.count, 0);
  const hasCollectorsCorner = Boolean(recap.rarity || recap.editions);
  const hasOffMarketSamples = Boolean(
    recap.rarity && recap.rarity.off_market_count > 0 && recap.rarity.off_market_sample.length > 0,
  );
  const discsDetail = [
    `${recap.footprint.vinyl_count} vinyl`,
    recap.footprint.non_vinyl_count > 0 ? `${recap.footprint.non_vinyl_count} other` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div data-testid="showcase-year-view" className="space-y-6 pb-8 sm:space-y-8">
      {/* 1. Editorial Header & Year Pills */}
      <div className="space-y-3 border-b border-[rgba(242,236,225,0.12)] pb-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-[#d6a054]">
              <Calendar className="h-3.5 w-3.5 shrink-0" />
              <span>Annual Pressing Retrospective</span>
            </div>
            <h1 className="mt-1 font-serif text-[22px] font-medium leading-tight text-[#f2ece1] sm:text-[28px]">
              {displayYear ? `${displayYear} in Vinyl` : "Year in Vinyl"}
            </h1>
            <p className="mt-0.5 font-mono text-[10.5px] text-[#a39686]">
              Records, wax finishes, sleeve palette, editions &amp; community rarity
            </p>
          </div>
          <span className="shrink-0 font-mono text-[10.5px] tracking-[0.05em] text-[#a39686] tabular-nums">
            {recap.footprint.total_records}{" "}
            {recap.footprint.total_records === 1 ? "Record" : "Records"} ·{" "}
            {recap.footprint.unit_counts.length > 0
              ? recap.footprint.unit_counts.join(" · ")
              : `${recap.footprint.total_discs} discs`}
          </span>
        </div>

        {cachedData.available_years.length > 0 && (
          <div
            role="group"
            aria-label="Select year"
            className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap"
          >
            {cachedData.available_years.map((yr) => {
              const active = yr === displayYear;
              return (
                <button
                  key={yr}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectYear(yr)}
                  className={`shrink-0 rounded-[2px] border px-3 py-1 font-mono text-[11px] tabular-nums transition ${
                    active
                      ? "border-[#d6a054]/65 bg-[#d6a054]/15 font-semibold text-[#d6a054]"
                      : "border-[rgba(242,236,225,0.12)] bg-[#14110e] text-[#a39686] hover:border-[rgba(242,236,225,0.25)] hover:text-[#f2ece1]"
                  }`}
                >
                  {yr}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. AI Liner Notes (public-safe cached only; no regenerate/model UI) */}
      {recap.narrative && (
        <section
          aria-label="AI Liner Notes"
          data-testid="showcase-year-narrative"
          className="rounded-[2px] border border-[rgba(242,236,225,0.14)] border-l-2 border-l-[#d6a054] bg-[#1d1915] px-4 py-4 sm:px-6 sm:py-5"
        >
          <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.11em] text-[#d6a054]">
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>AI Liner Notes</span>
          </div>
          <h2 className="mt-2.5 font-serif text-xl font-medium leading-snug text-[#f2ece1] sm:text-[24px]">
            “{recap.narrative.headline}”
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-[#f2ece1]/85">
            {recap.narrative.summary}
          </p>
          {recap.narrative.highlights.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {recap.narrative.highlights.map((bullet, idx) => (
                <div
                  key={`${idx}-${bullet}`}
                  className="rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] px-2.5 py-1.5 font-mono text-[10.5px] leading-snug text-[#a39686]"
                >
                  {bullet}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 3. Hero KPI Strip */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-4 border-b border-[rgba(242,236,225,0.12)] pb-5 sm:grid-cols-3 sm:gap-x-6 lg:grid-cols-5">
        <KpiCard
          label="Pickups"
          value={recap.footprint.total_records.toLocaleString()}
          detail={
            recap.footprint.unit_counts.length > 0
              ? recap.footprint.unit_counts.join(" · ")
              : `${recap.footprint.total_discs} discs`
          }
        />
        <KpiCard
          label="Discs / Units"
          value={recap.footprint.total_discs.toLocaleString()}
          detail={discsDetail}
        />
        <KpiCard
          label="Shelf Added"
          value={formatShelfWidth(recap.footprint.shelf_width_cm)}
          detail={
            <span className="flex flex-wrap gap-x-2 gap-y-0.5">
              <span className="whitespace-nowrap">
                {recap.footprint.kallax_cubes.toFixed(1)} Kallax ·{" "}
                {(recap.footprint.shelf_width_cm / CM_PER_FOOT).toFixed(1)} ft
              </span>
              <span className="whitespace-nowrap">
                {recap.footprint.weight_kg.toFixed(1)} kg (
                {(recap.footprint.weight_kg * LBS_PER_KG).toFixed(1)} lb)
              </span>
            </span>
          }
        />
        <KpiCard
          label="Listening Time"
          value={formatDuration(recap.listening.total_duration_seconds)}
          detail={`${recap.listening.total_tracks.toLocaleString()} tracks · ${recap.listening.total_sides} sides`}
          accentClass="text-[#d6a054]"
        />
        <KpiCard
          label="Colored Wax"
          value={`${Math.round(recap.pressing.colored_pct)}%`}
          detail={`${recap.pressing.colored_count}/${recap.footprint.vinyl_count} vinyl${
            recap.pressing.top_finish ? ` · Top: ${recap.pressing.top_finish}` : ""
          }`}
          accentClass={recap.pressing.colored_pct >= 50 ? "text-[#85c299]" : "text-[#f2ece1]"}
          className="col-span-2 sm:col-span-1"
        />
      </div>

      {/* 4. Monthly Rhythm & Bookends */}
      {(recap.months.some((m) => m.count > 0) || recap.first_pickup) && (
        <section className="space-y-4 border-b border-[rgba(242,236,225,0.12)] pb-6">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="font-serif text-lg font-medium text-[#f2ece1] sm:text-xl">
                Monthly Rhythm
              </h2>
              <p aria-live="polite" className="mt-0.5 font-mono text-[10.5px] text-[#a39686] tabular-nums">
                {activeMonthPoint
                  ? `${hoveredMonth ? "" : "Peak: "}${activeMonthPoint.label} · ${activeMonthPoint.count} ${
                      activeMonthPoint.count === 1 ? "pickup" : "pickups"
                    } · ${activeMonthPoint.discs} ${activeMonthPoint.discs === 1 ? "disc" : "discs"}`
                  : "Pickups across the 12 months"}
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
              {recap.peak_month && (
                <span className="rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] px-2 py-1 text-[#f2ece1]/90 tabular-nums">
                  Peak: <strong className="text-[#d6a054]">{recap.peak_month.label}</strong> (
                  {recap.peak_month.count})
                </span>
              )}
              <span className="rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] px-2 py-1 text-[#a39686] tabular-nums">
                Active: <strong className="text-[#f2ece1]">{recap.active_months}/12</strong>
              </span>
              {recap.longest_month_streak > 0 && (
                <span className="rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] px-2 py-1 text-[#a39686] tabular-nums">
                  Streak:{" "}
                  <strong className="text-[#85c299]">{recap.longest_month_streak} mo</strong>
                </span>
              )}
              {recap.longest_dry_spell_days !== null && recap.longest_dry_spell_days > 0 && (
                <span className="rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] px-2 py-1 text-[#a39686] tabular-nums">
                  Quiet stretch:{" "}
                  <strong className="text-[#f2ece1]">{recap.longest_dry_spell_days}d</strong>
                </span>
              )}
            </div>
          </div>

          <MonthlyRhythmChart
            months={recap.months}
            peakMonthKey={recap.peak_month?.month ?? null}
            activeMonth={hoveredMonth}
            onActiveMonthChange={setHoveredMonth}
          />

          {(recap.first_pickup || recap.last_pickup) && (
            <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
              {recap.first_pickup && (
                <ReleaseSpotlightCard
                  label="First Pickup"
                  item={recap.first_pickup}
                  meta={recap.first_pickup.acquired_date ?? String(displayYear ?? "")}
                  onOpen={onOpenRelease}
                  formatCoverSrc={formatCoverSrc}
                />
              )}
              {recap.last_pickup &&
                recap.last_pickup.release_id !== recap.first_pickup?.release_id && (
                  <ReleaseSpotlightCard
                    label="Latest Pickup"
                    item={recap.last_pickup}
                    meta={recap.last_pickup.acquired_date ?? String(displayYear ?? "")}
                    onOpen={onOpenRelease}
                    formatCoverSrc={formatCoverSrc}
                  />
                )}
            </div>
          )}
        </section>
      )}

      {/* 5. Color Palette & Pressing Craft */}
      {(recap.palette_swatches.length > 0 || recap.pressing.by_finish.length > 0) && (
        <section className="space-y-5 border-b border-[rgba(242,236,225,0.12)] pb-6">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="font-serif text-lg font-medium text-[#f2ece1] sm:text-xl">
                Color Palette &amp; Pressing Craft
              </h2>
              <p className="mt-0.5 font-mono text-[10.5px] text-[#a39686]">
                Click any sleeve hue to filter the Cover Wall below
              </p>
            </div>
            {activeSwatch && (
              <button
                type="button"
                onClick={() => setActiveHueKey(null)}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/55 bg-[#d6a054]/15 px-2.5 py-1 font-mono text-[10px] text-[#d6a054] transition hover:bg-[#d6a054]/25"
              >
                <span>Clear filter</span>
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {recap.palette_swatches.length > 0 && (
              <div className="space-y-3">
                <div className="font-mono text-[10px] uppercase tracking-[0.09em] text-[#a39686]">
                  Sleeve Palette Ribbon
                </div>
                <div
                  className="flex h-10 w-full overflow-hidden rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#14110e]"
                  role="group"
                  aria-label="Filter Cover Wall by sleeve palette"
                >
                  {recap.palette_swatches.map((sw) => {
                    const active = activeHueKey === sw.key;
                    const widthPct =
                      totalPaletteCount > 0 ? (sw.count / totalPaletteCount) * 100 : 0;
                    return (
                      <button
                        key={sw.key}
                        type="button"
                        aria-pressed={active}
                        aria-label={`${sw.label}: ${sw.count} (${sw.pct}%)`}
                        title={`${sw.label}: ${sw.count} (${sw.pct}%)`}
                        onClick={() =>
                          setActiveHueKey((cur) => (cur === sw.key ? null : sw.key))
                        }
                        style={{ width: `${widthPct}%`, backgroundColor: sw.hex }}
                        className={`h-full border-r border-[#171411]/70 transition last:border-r-0 hover:brightness-110 ${
                          active ? "ring-2 ring-inset ring-[#f2ece1]" : ""
                        }`}
                      />
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {recap.palette_swatches.map((sw) => {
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
                            ? "border-[#d6a054] bg-[#d6a054]/15 text-[#f2ece1]"
                            : "border-[rgba(242,236,225,0.12)] bg-[#14110e] text-[#a39686] hover:text-[#f2ece1]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="h-2.5 w-2.5 shrink-0 rounded-[1px] ring-1 ring-[rgba(242,236,225,0.20)]"
                          style={{ backgroundColor: sw.hex }}
                        />
                        <span>{sw.label}</span>
                        <span className="text-[#a39686] tabular-nums">{sw.count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {recap.pressing.by_finish.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.09em] text-[#a39686]">
                    Vinyl Finishes ({recap.footprint.vinyl_count} LPs)
                  </span>
                  <span className="font-mono text-[10px] text-[#d6a054] tabular-nums">
                    {Math.round(recap.pressing.colored_pct)}% colored
                  </span>
                </div>
                <div className="space-y-2">
                  {recap.pressing.by_finish.map((b) => (
                    <div key={b.label} className="space-y-1">
                      <div className="flex items-baseline justify-between gap-2 text-xs">
                        <span className="truncate text-[#f2ece1]/90">{b.label}</span>
                        <span className="shrink-0 font-mono text-[10px] text-[#a39686] tabular-nums">
                          {b.count} ({b.pct.toFixed(0)}%)
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-[1px] bg-[#14110e]">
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
                {recap.pressing.by_disc_config.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {recap.pressing.by_disc_config.map((c) => (
                      <span
                        key={c.label}
                        className="inline-flex items-center gap-1.5 rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] px-2 py-0.5 font-mono text-[10px] text-[#a39686] tabular-nums"
                      >
                        <span className="text-[#f2ece1]/90">{c.label}</span>
                        <span className="text-[#d6a054]">{c.count}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* 6. Taste & Time-Travel */}
      <section className="space-y-5 border-b border-[rgba(242,236,225,0.12)] pb-6">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-serif text-lg font-medium text-[#f2ece1] sm:text-xl">
              Taste &amp; Time-Travel
            </h2>
            <p className="mt-0.5 font-mono text-[10.5px] text-[#a39686] tabular-nums">
              {recap.listening.total_tracks.toLocaleString()} tracks
              {recap.listening.total_duration_seconds > 0
                ? ` · ${formatDuration(recap.listening.total_duration_seconds)}`
                : ""}
              {recap.listening.total_sides > 0
                ? ` · ${recap.listening.total_sides} sides to flip`
                : ""}
              {recap.taste.median_release_year
                ? ` · Median release ${recap.taste.median_release_year}`
                : ""}
            </p>
          </div>
          <div className="font-mono text-[10px] text-[#a39686] tabular-nums">
            <span className="text-[#85c299]">{recap.taste.new_artists_count}</span> new ·{" "}
            <span className="text-[#f2ece1]">{recap.taste.returning_artists_count}</span> returning
            artists
          </div>
        </div>

        {(recap.taste.oldest_release || recap.taste.newest_release) && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {recap.taste.oldest_release && (
              <ReleaseSpotlightCard
                label="Oldest Release"
                item={recap.taste.oldest_release}
                meta={`Released ${recap.taste.oldest_release.year ?? "—"}`}
                onOpen={onOpenRelease}
                formatCoverSrc={formatCoverSrc}
              />
            )}
            {recap.taste.newest_release &&
              recap.taste.newest_release.release_id !==
                recap.taste.oldest_release?.release_id && (
                <ReleaseSpotlightCard
                  label="Newest Release"
                  item={recap.taste.newest_release}
                  meta={`Released ${recap.taste.newest_release.year ?? "—"}`}
                  metaClass="text-[#89b4c4]"
                  onOpen={onOpenRelease}
                  formatCoverSrc={formatCoverSrc}
                />
              )}
          </div>
        )}

        {recap.taste.by_decade.length > 0 && (
          <div className="flex flex-wrap items-end gap-3 pt-1">
            {recap.taste.by_decade.map((d) => (
              <div key={d.label} className="flex min-w-[44px] flex-col items-center gap-1">
                <span className="font-mono text-[10px] text-[#d6a054] tabular-nums">
                  {d.count}
                </span>
                <div className="flex h-10 w-7 items-end overflow-hidden rounded-[1px] bg-[#14110e]">
                  <div
                    className="w-full bg-[#d6a054]/80"
                    style={{
                      height: `${Math.max(14, (d.count / maxDecadeCount) * 100)}%`,
                    }}
                  />
                </div>
                <span className="font-mono text-[9.5px] text-[#a39686] tabular-nums">
                  {d.label}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {recap.taste.top_artists.length > 0 && (
            <div>
              <h3 className="mb-2 border-b border-[rgba(242,236,225,0.10)] pb-1.5 font-serif text-base text-[#f2ece1]">
                Top Artists
              </h3>
              <ol className="divide-y divide-[rgba(242,236,225,0.10)]">
                {recap.taste.top_artists.map((a) => (
                  <li
                    key={a.label}
                    className="flex items-center justify-between gap-2 py-1.5 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-[#f2ece1]/90">{a.label}</span>
                      {a.is_new && (
                        <span className="shrink-0 rounded-[2px] border border-[#85c299]/40 bg-[#85c299]/10 px-1 py-px font-mono text-[8.5px] uppercase tracking-[0.06em] text-[#85c299]">
                          New
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] font-semibold text-[#d6a054] tabular-nums">
                      {a.count}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {recap.taste.top_styles.length > 0 && (
            <div>
              <h3 className="mb-2 border-b border-[rgba(242,236,225,0.10)] pb-1.5 font-serif text-base text-[#f2ece1]">
                Top Styles
              </h3>
              <ol className="divide-y divide-[rgba(242,236,225,0.10)]">
                {recap.taste.top_styles.map((s) => (
                  <li
                    key={s.label}
                    className="flex items-baseline justify-between gap-2 py-1.5 text-xs"
                  >
                    <span className="truncate text-[#f2ece1]/90">{s.label}</span>
                    <span className="shrink-0 font-mono text-[10px] font-semibold text-[#d6a054] tabular-nums">
                      {s.count}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {recap.taste.top_labels.length > 0 && (
            <div>
              <h3 className="mb-2 border-b border-[rgba(242,236,225,0.10)] pb-1.5 font-serif text-base text-[#f2ece1]">
                Top Labels
              </h3>
              <ol className="divide-y divide-[rgba(242,236,225,0.10)]">
                {recap.taste.top_labels.map((l) => (
                  <li
                    key={l.label}
                    className="flex items-baseline justify-between gap-2 py-1.5 text-xs"
                  >
                    <span className="truncate text-[#f2ece1]/90">{l.label}</span>
                    <span className="shrink-0 font-mono text-[10px] font-semibold text-[#d6a054] tabular-nums">
                      {l.count}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      </section>

      {/* 7. Franchise Spotlight */}
      {recap.franchises && (
        <section
          aria-label="Franchise Spotlight"
          data-testid="showcase-year-franchises"
          className="space-y-3 border-b border-[rgba(242,236,225,0.12)] pb-6"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="flex items-center gap-1.5 font-serif text-lg font-medium text-[#f2ece1] sm:text-xl">
              <Tag className="h-4 w-4 text-[#d6a054]" />
              <span>Franchise Spotlight</span>
            </h2>
            <span className="font-mono text-[10px] text-[#a39686] tabular-nums">
              {recap.franchises.tagged_count} tagged ({Math.round(recap.franchises.tagged_pct)}%)
            </span>
          </div>
          <div
            className="flex h-3 w-full overflow-hidden rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e]"
            role="img"
            aria-label="Franchise media split bar"
          >
            {recap.franchises.media_split.map((m) => (
              <div
                key={m.label}
                title={`${m.label}: ${m.count}`}
                style={{
                  width: `${(m.count / recap.franchises!.tagged_count) * 100}%`,
                  backgroundColor: MEDIA_SPLIT_COLORS[m.label] ?? "#d6a054",
                }}
                className="h-full border-r border-[#171411]/70 last:border-r-0"
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-[#a39686]">
            {recap.franchises.media_split.map((m) => (
              <span key={m.label} className="inline-flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-[1px]"
                  style={{ backgroundColor: MEDIA_SPLIT_COLORS[m.label] ?? "#d6a054" }}
                />
                <span>{m.label}</span>
                <span className="text-[#f2ece1]/85 tabular-nums">{m.count}</span>
              </span>
            ))}
          </div>
          <ol className="divide-y divide-[rgba(242,236,225,0.10)]">
            {recap.franchises.top_franchises.map((f) => (
              <li key={f.name} className="flex items-baseline justify-between gap-2 py-1.5 text-xs">
                <span className="truncate text-[#f2ece1]/90">{f.name}</span>
                <span className="shrink-0 font-mono text-[10px] text-[#a39686] tabular-nums">
                  {f.media_type} · <strong className="text-[#d6a054]">{f.count}</strong>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* 8. Collectors' Corner (Numbered Editions & Discogs Community Rarity) */}
      {hasCollectorsCorner && (
        <section
          aria-label="Collectors' Corner"
          data-testid="showcase-year-collectors"
          className="space-y-4 border-b border-[rgba(242,236,225,0.12)] pb-6"
        >
          <div>
            <h2 className="font-serif text-lg font-medium text-[#f2ece1] sm:text-xl">
              Collectors&apos; Corner
            </h2>
            <p className="mt-0.5 font-mono text-[10.5px] text-[#a39686] tabular-nums">
              {[
                recap.rarity ? `Median ${recap.rarity.median_have.toLocaleString()} have` : null,
                recap.rarity && recap.rarity.off_market_count > 0
                  ? `${recap.rarity.off_market_count} off-market`
                  : null,
                recap.editions ? `${recap.editions.numbered_count} numbered` : null,
              ]
                .filter(Boolean)
                .join(" · ") || "Standout pressings and milestones"}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {recap.rarity?.rarest_pickup && (
              <ReleaseSpotlightCard
                label="Rarest Pickup"
                item={recap.rarity.rarest_pickup}
                meta={`${(recap.rarity.rarest_pickup.have ?? 0).toLocaleString()} have · ${(
                  recap.rarity.rarest_pickup.want ?? 0
                ).toLocaleString()} want`}
                metaClass="text-[#89b4c4]"
                icon={<Gem className="h-3 w-3 text-[#89b4c4]" />}
                onOpen={onOpenRelease}
                formatCoverSrc={formatCoverSrc}
              />
            )}
            {recap.rarity?.most_wanted_pickup && (
              <ReleaseSpotlightCard
                label="Most Wanted"
                item={recap.rarity.most_wanted_pickup}
                meta={`${(recap.rarity.most_wanted_pickup.want_have_ratio ?? 0).toFixed(2)}× want/have`}
                metaClass="text-[#d98276]"
                icon={<Flame className="h-3 w-3 text-[#d98276]" />}
                onOpen={onOpenRelease}
                formatCoverSrc={formatCoverSrc}
              />
            )}
            {recap.editions?.lowest_numbered && (
              <ReleaseSpotlightCard
                label="Lowest Numbered"
                item={recap.editions.lowest_numbered}
                meta={recap.editions.lowest_numbered.edition_stamp ?? "Numbered"}
                icon={<Hash className="h-3 w-3 text-[#d6a054]" />}
                onOpen={onOpenRelease}
                formatCoverSrc={formatCoverSrc}
              />
            )}
          </div>

          {hasOffMarketSamples && recap.rarity && (
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.09em] text-[#a39686] tabular-nums">
                <Award className="h-3.5 w-3.5 text-[#d98276]" />
                <span>Off-Market ({recap.rarity.off_market_count}) — 0 copies listed</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {recap.rarity.off_market_sample.map((sample) => (
                  <ReleaseCoverTrigger
                    key={sample.release_id}
                    releaseId={sample.release_id}
                    onOpenFromElement={onOpenRelease}
                    className="group flex items-center gap-2.5 rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#1d1915]/75 p-2 text-left transition hover:border-[#d6a054]/45 hover:bg-[#241f1a]"
                  >
                    <ReleaseCoverThumb
                      src={formatCoverSrc ? formatCoverSrc(sample.cover_image) : sample.cover_image}
                      title={sample.title}
                      className="h-11 w-11 shrink-0 overflow-hidden rounded-[2px] bg-[#14110e] ring-1 ring-[rgba(242,236,225,0.12)]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-serif text-[12.5px] leading-tight text-[#f2ece1] group-hover:text-[#d6a054]">
                        {sample.title}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[9.5px] text-[#a39686]">
                        {sample.artists[0] ?? "Unknown Artist"}
                      </div>
                    </div>
                  </ReleaseCoverTrigger>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 9. Interactive Cover Wall */}
      {recap.records.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="font-serif text-lg font-medium text-[#f2ece1] sm:text-xl">
                {displayYear} Cover Wall
              </h2>
              <p className="mt-0.5 font-mono text-[10.5px] text-[#a39686] tabular-nums">
                {visibleWallRecords.length} of {recap.records.length} pickups
                {activeSwatch ? ` matching ${activeSwatch.label}` : " in chronological order"}
              </p>
            </div>
            {activeSwatch && (
              <button
                type="button"
                onClick={() => setActiveHueKey(null)}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#d6a054]/55 bg-[#d6a054]/15 px-2.5 py-1 font-mono text-[10px] text-[#d6a054] transition hover:bg-[#d6a054]/25"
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

          <div
            data-testid="showcase-year-cover-wall"
            className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7"
          >
            {visibleWallRecords.map((rec) => (
              <ReleaseCoverTrigger
                key={rec.release_id}
                releaseId={rec.release_id}
                onOpenFromElement={onOpenRelease}
                className="group text-left transition active:scale-[0.98]"
              >
                <ReleaseCoverThumb
                  src={formatCoverSrc ? formatCoverSrc(rec.cover_image) : rec.cover_image}
                  title={rec.title}
                  className="aspect-square w-full overflow-hidden rounded-[2px] bg-[#14110e] ring-1 ring-[rgba(242,236,225,0.12)] transition group-hover:ring-[#d6a054]/60"
                />
                <div className="mt-1.5 truncate font-serif text-[12px] leading-tight text-[#f2ece1] group-hover:text-[#d6a054]">
                  {rec.title}
                </div>
                <div className="truncate font-mono text-[9.5px] text-[#a39686] tabular-nums">
                  {rec.acquired_date ?? rec.artists[0] ?? ""}
                </div>
              </ReleaseCoverTrigger>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default ShowcaseYearView;
