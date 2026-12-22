import { Star } from "lucide-react";
import { memo, type MouseEvent } from "react";
import { formatPct, formatUsd } from "../lib/format";
import type { RectSnapshot, ReleaseSummary, ReleaseTransitionOrigin } from "../types";
import { CoverArt } from "./CoverArt";

interface ReleaseCardProps {
  item: ReleaseSummary;
  onSelect: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  hideSeriesBadge?: boolean;
}

function snapshotRect(rect: DOMRect): RectSnapshot {
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

export const ReleaseCard = memo(function ReleaseCard({
  item,
  onSelect,
  onPrepareTransition,
  hideSeriesBadge = false,
}: ReleaseCardProps) {
  const gain = item.valuation.gain_usd;
  const gainPct = item.valuation.gain_pct;
  const hasGain = gain !== null && gainPct !== null;
  const isUp = (gain ?? 0) >= 0;

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (onPrepareTransition) {
      const cardEl = e.currentTarget;
      const coverEl = cardEl.querySelector<HTMLElement>("[data-transition-cover]");
      const titleEl = cardEl.querySelector<HTMLElement>("[data-transition-title]");
      const cardRect = snapshotRect(cardEl.getBoundingClientRect());
      const coverRect = coverEl ? snapshotRect(coverEl.getBoundingClientRect()) : null;
      if (
        cardRect.width > 0 &&
        cardRect.height > 0 &&
        coverRect &&
        coverRect.width > 0 &&
        coverRect.height > 0
      ) {
        const rawTitleRect = titleEl ? snapshotRect(titleEl.getBoundingClientRect()) : null;
        const titleRect =
          rawTitleRect && rawTitleRect.width > 0 && rawTitleRect.height > 0 ? rawTitleRect : null;
        const rawFontSize = titleEl ? window.getComputedStyle(titleEl).fontSize : "";
        const titleFontSize = rawFontSize.endsWith("px")
          ? Number.parseFloat(rawFontSize) || 13
          : 13;
        onPrepareTransition({
          releaseId: item.release_id,
          cardRect,
          coverRect,
          titleRect,
          titleFontSize,
        });
      }
    }
    onSelect(item.release_id);
  };

  return (
    <button
      type="button"
      data-release-card={item.release_id}
      onClick={handleClick}
      className="release-card group flex flex-col rounded-2xl border border-[#222938] bg-[#131720] p-2.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-amber-500/40 hover:bg-[#181d29] active:scale-[0.985]"
    >
      <div className="relative mb-2.5 aspect-square w-full">
        <div className="vinyl-peek" />
        <div
          data-transition-cover
          className="relative h-full w-full overflow-hidden rounded-xl bg-[#0d1017] shadow-lg ring-1 ring-white/5"
        >
          <CoverArt src={item.cover_image || item.thumb} title={item.title} className="h-full w-full" />
          {!item.purchase && (
            <span className="absolute left-2 top-2 rounded-md bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-950 shadow">
              No Cost
            </span>
          )}
          {hasGain && (
            <span
              className={`absolute right-2 top-2 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums shadow ${
                isUp ? "bg-emerald-500 text-slate-950" : "bg-rose-500 text-white"
              }`}
            >
              {formatPct(gainPct)}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-1 px-0.5">
        <h3
          data-transition-title
          className="line-clamp-2 text-[13px] font-semibold leading-snug text-slate-100 group-hover:text-amber-300"
        >
          {item.title}
        </h3>
        <p className="line-clamp-1 text-xs text-slate-400">
          {item.artists.join(", ") || "Unknown Artist"}
        </p>
        {item.series && !hideSeriesBadge && (
          <span className="mt-0.5 inline-flex max-w-full self-start truncate rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/20">
            {item.series.name}
          </span>
        )}

        <div className="mt-auto flex items-end justify-between gap-2 pt-2">
          <div>
            <div className="font-mono text-xs font-semibold text-white tabular-nums">
              {formatUsd(item.valuation.fallback_value)}
            </div>
            <div className="font-mono text-[10px] text-slate-500 tabular-nums">
              Paid {item.purchase ? formatUsd(item.purchase.price_usd) : "—"}
            </div>
          </div>
          <div className="flex flex-col items-end gap-0.5">
            {item.year && <span className="font-mono text-[10px] text-slate-400 tabular-nums">{item.year}</span>}
            {item.rating > 0 && (
              <span className="flex items-center gap-0.5 text-[10px] text-amber-400">
                <Star className="h-2.5 w-2.5 fill-amber-400" />
                {item.rating}
              </span>
            )}
          </div>
        </div>
      </div>
    </button>
  );
});
