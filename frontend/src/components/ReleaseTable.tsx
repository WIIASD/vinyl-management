import { Star } from "lucide-react";
import {
  type EditionStampLike,
  extractCleanArtists,
  formatEditionStamp,
  formatPct,
  formatUsd,
  valueSourceLabel,
} from "../lib/format";
import { useReleaseDetailPrefetch } from "../lib/releaseDetailPrefetch";
import { useReleaseCoverOrigin } from "../lib/transitionOrigin";
import { parseVinylPressing } from "../lib/vinylPressing";
import { prefetchReleaseVinylTextures } from "../lib/vinylTexture";
import type {
  FormatInfo,
  PressingOverrideRecord,
  ReleaseTransitionOrigin,
  ReleaseValuation,
  SeriesMediaType,
} from "../types";
import { ReleaseCoverThumb } from "./ReleaseCoverTrigger";

export interface ReleaseTableItem {
  release_id: number;
  instance_id?: number;
  title: string;
  artists: string[];
  year: number | null;
  styles: string[];
  formats: FormatInfo[];
  thumb: string | null;
  cover_image: string | null;
  pressing_override?: PressingOverrideRecord | null;
  edition?: EditionStampLike | null;
  series?: { name: string; media_type: SeriesMediaType } | null;
  purchase?: { retailer: string; price_usd: number } | null;
  valuation?: ReleaseValuation;
  rating?: number;
}

interface ReleaseTableProps {
  items: ReleaseTableItem[];
  onSelect: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  interactionLocked?: boolean;
  showcase?: boolean;
  formatCoverSrc?: (url: string | null) => string | null;
}

export function ReleaseTable({
  items,
  onSelect,
  onPrepareTransition,
  interactionLocked = false,
  showcase = false,
  formatCoverSrc,
}: ReleaseTableProps) {
  const detailPrefetch = useReleaseDetailPrefetch(
    !showcase && !interactionLocked,
    !interactionLocked,
  );
  const { openFromEvent: handleRowClick } = useReleaseCoverOrigin({
    onSelectRelease: onSelect,
    onPrepareTransition,
    reveal: true,
    disabled: interactionLocked,
  });

  if (showcase) {
    return (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left text-xs tabular-nums">
          <thead>
            <tr className="border-b border-[rgba(242,236,225,0.13)] font-mono text-[10px] uppercase tracking-[0.09em] text-[#796d5e]">
              <th className="py-2.5 pl-1 pr-3 font-medium">Release</th>
              <th className="px-3 py-2.5 font-medium">Format</th>
              <th className="px-3 py-2.5 font-medium">Year</th>
              <th className="px-3 py-2.5 font-medium">Style</th>
              <th className="py-2.5 pl-3 pr-1 font-medium">Franchise</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[rgba(242,236,225,0.08)]">
            {items.map((item) => {
              const pressing = parseVinylPressing(item.formats);
              const editionFull = formatEditionStamp(item.edition);
              return (
                <tr
                  key={item.instance_id ?? item.release_id}
                  data-release-card={item.release_id}
                  aria-disabled={interactionLocked || undefined}
                  onPointerEnter={() =>
                    detailPrefetch.hoverStart(item.release_id, () =>
                      prefetchReleaseVinylTextures(
                        item.formats,
                        item.pressing_override,
                        item.release_id,
                      ),
                    )
                  }
                  onPointerLeave={detailPrefetch.hoverEnd}
                  onPointerDown={() =>
                    detailPrefetch.now(item.release_id, () =>
                      prefetchReleaseVinylTextures(
                        item.formats,
                        item.pressing_override,
                        item.release_id,
                      ),
                    )
                  }
                  onClick={(e) => {
                    detailPrefetch.hoverEnd();
                    handleRowClick(e, item.release_id);
                  }}
                  className="cursor-pointer transition hover:bg-[rgba(242,236,225,0.035)]"
                >
                  <td className="py-2.5 pl-1 pr-3">
                    <div className="flex items-center gap-3">
                      <ReleaseCoverThumb
                        src={
                          formatCoverSrc
                            ? formatCoverSrc(item.thumb || item.cover_image)
                            : item.thumb || item.cover_image
                        }
                        title={item.title}
                        className="relative h-9 w-9 shrink-0 overflow-hidden rounded-[1.5px] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                      />
                      <div className="min-w-0">
                        <div className="max-w-[360px] truncate font-serif text-[15.5px] leading-snug text-[#f2ece1]">
                          {item.title}
                        </div>
                        <div className="max-w-[360px] truncate font-mono text-[10px] tracking-[0.03em] text-[#a39686]">
                          {extractCleanArtists(item.artists).join(", ") || "Unknown"}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-[#a39686]">
                    <div>{pressing.shortPkg}</div>
                    {editionFull ? (
                      <div
                        data-edition-badge
                        className="mt-0.5 whitespace-nowrap font-mono text-[10px] tracking-[0.04em] text-[#d6a054] tabular-nums"
                      >
                        {editionFull}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11.5px] text-[#a39686]">
                    {item.year ?? "—"}
                  </td>
                  <td className="max-w-[200px] truncate px-3 py-2.5 text-[#a39686]">
                    {item.styles.slice(0, 2).join(", ") || "—"}
                  </td>
                  <td className="max-w-[200px] truncate py-2.5 pl-3 pr-1 text-[#d6a054]">
                    {item.series?.name || <span className="text-[#796d5e]">—</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[780px] border-collapse text-left text-xs tabular-nums">
        <thead>
          <tr className="border-b border-[rgba(242,236,225,0.13)] font-mono text-[10px] uppercase tracking-[0.09em] text-[#796d5e]">
            <th className="py-2.5 pl-1 pr-3 font-medium">Release</th>
            <th className="px-3 py-2.5 font-medium">Format</th>
            <th className="px-3 py-2.5 font-medium">Year</th>
            <th className="px-3 py-2.5 font-medium">Retailer</th>
            <th className="px-3 py-2.5 text-right font-medium">Paid</th>
            <th className="px-3 py-2.5 text-right font-medium">Market</th>
            <th className="px-3 py-2.5 text-right font-medium">Delta</th>
            <th className="px-3 py-2.5 pr-1 text-center font-medium">Rating</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[rgba(242,236,225,0.08)]">
          {items.map((item) => {
            const gain = item.valuation?.gain_usd ?? null;
            const gainPct = item.valuation?.gain_pct ?? null;
            const isUp = (gain ?? 0) >= 0;
            const pressing = parseVinylPressing(item.formats);
            const editionFull = formatEditionStamp(item.edition);
            return (
              <tr
                key={item.instance_id ?? item.release_id}
                data-release-card={item.release_id}
                aria-disabled={interactionLocked || undefined}
                onPointerEnter={() =>
                  detailPrefetch.hoverStart(item.release_id, () =>
                    prefetchReleaseVinylTextures(
                      item.formats,
                      item.pressing_override,
                      item.release_id,
                    ),
                  )
                }
                onPointerLeave={detailPrefetch.hoverEnd}
                onPointerDown={() =>
                  detailPrefetch.now(item.release_id, () =>
                    prefetchReleaseVinylTextures(
                      item.formats,
                      item.pressing_override,
                      item.release_id,
                    ),
                  )
                }
                onClick={(e) => {
                  detailPrefetch.hoverEnd();
                  handleRowClick(e, item.release_id);
                }}
                className="cursor-pointer transition hover:bg-[rgba(242,236,225,0.035)]"
              >
                <td className="py-2.5 pl-1 pr-3">
                  <div className="flex items-center gap-3">
                    <ReleaseCoverThumb
                      src={
                        formatCoverSrc
                          ? formatCoverSrc(item.thumb || item.cover_image)
                          : item.thumb || item.cover_image
                      }
                      title={item.title}
                      className="relative h-9 w-9 shrink-0 overflow-hidden rounded-[1.5px] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                    />
                    <div className="min-w-0">
                      <div className="max-w-[340px] truncate font-serif text-[15.5px] leading-snug text-[#f2ece1]">
                        {item.title}
                      </div>
                      <div className="max-w-[340px] truncate font-mono text-[10px] tracking-[0.03em] text-[#a39686]">
                        {extractCleanArtists(item.artists).join(", ") || "Unknown"}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2.5 font-mono text-[11px] text-[#a39686]">
                  <div>{pressing.shortPkg}</div>
                  {editionFull ? (
                    <div
                      data-edition-badge
                      className="mt-0.5 whitespace-nowrap font-mono text-[10px] tracking-[0.04em] text-[#d6a054] tabular-nums"
                    >
                      {editionFull}
                    </div>
                  ) : null}
                </td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] text-[#a39686]">
                  {item.year ?? "—"}
                </td>
                <td className="px-3 py-2.5 text-[#a39686]">
                  {item.purchase ? (
                    item.purchase.retailer
                  ) : (
                    <span className="rounded-[2px] border border-[#d6a054]/35 bg-[#d6a054]/10 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#d6a054]">
                      No Cost
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right font-mono text-[11.5px] text-[#f2ece1]">
                  {item.purchase ? formatUsd(item.purchase.price_usd) : "—"}
                </td>
                <td className="px-3 py-2.5 text-right">
                  <div className="font-mono text-[12px] text-[#f2ece1]">
                    {formatUsd(item.valuation?.fallback_value ?? 0)}
                  </div>
                  <div className="font-mono text-[9.5px] uppercase tracking-[0.05em] text-[#796d5e]">
                    {valueSourceLabel(item.valuation?.value_source ?? "raw")}
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right font-mono text-[11.5px]">
                  {gain !== null && gainPct !== null ? (
                    <span className={isUp ? "text-[#85c299]" : "text-[#d98276]"}>
                      {formatPct(gainPct)}
                    </span>
                  ) : (
                    <span className="text-[#796d5e]">—</span>
                  )}
                </td>
                <td className="px-3 py-2.5 pr-1 text-center">
                  {(item.rating ?? 0) > 0 ? (
                    <span className="inline-flex items-center gap-0.5 font-mono text-[11px] text-[#d6a054]">
                      <Star className="h-3 w-3 fill-[#d6a054]" />
                      {item.rating}
                    </span>
                  ) : (
                    <span className="text-[#796d5e]">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
