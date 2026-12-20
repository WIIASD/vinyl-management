import { Star } from "lucide-react";
import { formatPct, formatUsd, valueSourceLabel } from "../lib/format";
import type { ReleaseSummary } from "../types";
import { CoverArt } from "./CoverArt";

interface ReleaseTableProps {
  items: ReleaseSummary[];
  onSelect: (releaseId: number) => void;
}

export function ReleaseTable({ items, onSelect }: ReleaseTableProps) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-[#222938] bg-[#131720]">
      <table className="w-full min-w-[820px] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-[#222938] bg-[#0f131b] text-[11px] uppercase tracking-wider text-slate-400">
            <th className="py-3 pl-4 pr-3 font-medium">Release</th>
            <th className="px-3 py-3 font-medium">Year</th>
            <th className="px-3 py-3 font-medium">Retailer</th>
            <th className="px-3 py-3 text-right font-medium">Paid</th>
            <th className="px-3 py-3 text-right font-medium">Market</th>
            <th className="px-3 py-3 text-right font-medium">Gain / Loss</th>
            <th className="px-3 py-3 text-center font-medium">For Sale</th>
            <th className="px-3 py-3 pr-4 text-center font-medium">Rating</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1d2433]">
          {items.map((item) => {
            const gain = item.valuation.gain_usd;
            const gainPct = item.valuation.gain_pct;
            const isUp = (gain ?? 0) >= 0;
            return (
              <tr
                key={item.instance_id}
                onClick={() => onSelect(item.release_id)}
                className="cursor-pointer transition hover:bg-[#1a2030]"
              >
                <td className="py-2.5 pl-4 pr-3">
                  <div className="flex items-center gap-3">
                    <CoverArt
                      src={item.thumb || item.cover_image}
                      title={item.title}
                      className="h-10 w-10 shrink-0 rounded-md ring-1 ring-white/10"
                    />
                    <div className="min-w-0">
                      <div className="max-w-[340px] truncate font-medium text-slate-100">
                        {item.title}
                      </div>
                      <div className="max-w-[340px] truncate text-[11px] text-slate-400">
                        {item.artists.join(", ") || "Unknown"}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2.5 font-mono text-slate-300 tabular-nums">
                  {item.year ?? "—"}
                </td>
                <td className="px-3 py-2.5 text-slate-300">
                  {item.purchase ? (
                    item.purchase.retailer
                  ) : (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                      Missing
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right font-mono text-slate-200 tabular-nums">
                  {item.purchase ? formatUsd(item.purchase.price_usd) : "—"}
                </td>
                <td className="px-3 py-2.5 text-right">
                  <div className="font-mono font-medium text-white tabular-nums">
                    {formatUsd(item.valuation.fallback_value)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {valueSourceLabel(item.valuation.value_source)}
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                  {gain !== null && gainPct !== null ? (
                    <span className={isUp ? "text-emerald-400" : "text-rose-400"}>
                      {formatUsd(gain, true)} ({formatPct(gainPct)})
                    </span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-center font-mono text-slate-400 tabular-nums">
                  {item.num_for_sale ?? "—"}
                </td>
                <td className="px-3 py-2.5 pr-4 text-center">
                  {item.rating > 0 ? (
                    <span className="inline-flex items-center gap-0.5 font-mono text-amber-400">
                      <Star className="h-3 w-3 fill-amber-400" />
                      {item.rating}
                    </span>
                  ) : (
                    <span className="text-slate-600">—</span>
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
