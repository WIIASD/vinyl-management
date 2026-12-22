import { Star } from "lucide-react";
import { formatPct, formatUsd, valueSourceLabel } from "../lib/format";
import { parseVinylPressing } from "../lib/vinylPressing";
import type { ReleaseSummary } from "../types";
import { CoverArt } from "./CoverArt";

interface ReleaseTableProps {
  items: ReleaseSummary[];
  onSelect: (releaseId: number) => void;
}

export function ReleaseTable({ items, onSelect }: ReleaseTableProps) {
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
            const gain = item.valuation.gain_usd;
            const gainPct = item.valuation.gain_pct;
            const isUp = (gain ?? 0) >= 0;
            const pressing = parseVinylPressing(item.formats);
            return (
              <tr
                key={item.instance_id}
                onClick={() => onSelect(item.release_id)}
                className="cursor-pointer transition hover:bg-[rgba(242,236,225,0.035)]"
              >
                <td className="py-2.5 pl-1 pr-3">
                  <div className="flex items-center gap-3">
                    <CoverArt
                      src={item.thumb || item.cover_image}
                      title={item.title}
                      className="h-9 w-9 shrink-0 rounded-[1.5px] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                    />
                    <div className="min-w-0">
                      <div className="max-w-[340px] truncate font-serif text-[15.5px] leading-snug text-[#f2ece1]">
                        {item.title}
                      </div>
                      <div className="max-w-[340px] truncate font-mono text-[10px] tracking-[0.03em] text-[#a39686]">
                        {item.artists.join(", ") || "Unknown"}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2.5 font-mono text-[11px] text-[#a39686]">
                  {pressing.shortPkg}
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
                    {formatUsd(item.valuation.fallback_value)}
                  </div>
                  <div className="font-mono text-[9.5px] uppercase tracking-[0.05em] text-[#796d5e]">
                    {valueSourceLabel(item.valuation.value_source)}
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
                  {item.rating > 0 ? (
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
