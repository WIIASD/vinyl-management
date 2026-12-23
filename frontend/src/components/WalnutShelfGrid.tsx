import type { CSSProperties } from "react";
import { formatPct, formatUsd } from "../lib/format";
import { parseVinylPressing } from "../lib/vinylPressing";
import type {
  FormatInfo,
  PressingOverrideRecord,
  ReleaseTransitionOrigin,
  ReleaseValuation,
} from "../types";
import { ReleaseCard } from "./ReleaseCard";

export interface WalnutShelfItem {
  release_id: number;
  instance_id?: number;
  title: string;
  year?: number | null;
  cover_image: string | null;
  thumb: string | null;
  formats: FormatInfo[];
  pressing_override?: PressingOverrideRecord | null;
  purchase?: object | null;
  valuation?: ReleaseValuation;
}

interface WalnutShelfGridProps {
  items: WalnutShelfItem[];
  cols: number;
  onSelect: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  interactionLocked?: boolean;
  eagerRows?: number;
  captionMode?: "full" | "showcase";
}

export function WalnutShelfGrid({
  items,
  cols,
  onSelect,
  onPrepareTransition,
  interactionLocked = false,
  eagerRows = 2,
  captionMode = "full",
}: WalnutShelfGridProps) {
  const chunks: WalnutShelfItem[][] = [];
  for (let i = 0; i < items.length; i += cols) {
    chunks.push(items.slice(i, i + cols));
  }

  return (
    <div
      className="flex flex-col gap-7 sm:gap-8"
      style={{ "--shelf-cols": cols } as CSSProperties}
    >
      {chunks.map((row, rowIdx) => (
        <div
          key={row.map((r) => r.instance_id ?? r.release_id).join("-") || rowIdx}
          className="walnut-shelf-block"
        >
          <div className="shelf-row">
            {row.map((item) => (
              <ReleaseCard
                key={item.instance_id ?? item.release_id}
                item={item}
                onSelect={onSelect}
                onPrepareTransition={onPrepareTransition}
                disabled={interactionLocked}
                eager={rowIdx < eagerRows}
              />
            ))}
          </div>
          <div className="walnut-plank">
            <div className="plank-sheen" />
          </div>
          <div className="shelf-captions">
            {row.map((item) => {
              const pressing = parseVinylPressing(item.formats);
              const gainPct = item.valuation?.gain_pct ?? null;
              const hasGain =
                captionMode === "full" &&
                item.valuation?.gain_usd !== null &&
                item.valuation?.gain_usd !== undefined &&
                gainPct !== null;
              const isUp = (item.valuation?.gain_usd ?? 0) >= 0;
              return (
                <button
                  key={`cap-${item.instance_id ?? item.release_id}`}
                  type="button"
                  aria-disabled={interactionLocked || undefined}
                  tabIndex={interactionLocked ? -1 : undefined}
                  onClick={(e) => {
                    if (interactionLocked) return;
                    if (onPrepareTransition) {
                      const shelfBlock = e.currentTarget.closest(".walnut-shelf-block");
                      const cardEl = shelfBlock?.querySelector<HTMLElement>(
                        `[data-release-card="${item.release_id}"]`,
                      );
                      const coverEl = cardEl?.querySelector<HTMLElement>("[data-transition-cover]");
                      if (cardEl && coverEl) {
                        const cr = cardEl.getBoundingClientRect();
                        const vr = coverEl.getBoundingClientRect();
                        if (cr.width > 0 && cr.height > 0 && vr.width > 0 && vr.height > 0) {
                          onPrepareTransition({
                            releaseId: item.release_id,
                            cardRect: {
                              top: cr.top,
                              left: cr.left,
                              width: cr.width,
                              height: cr.height,
                            },
                            coverRect: {
                              top: vr.top,
                              left: vr.left,
                              width: vr.width,
                              height: vr.height,
                            },
                          });
                        }
                      }
                    }
                    onSelect(item.release_id);
                  }}
                  className="shelf-caption-btn w-full max-w-[198px] min-w-0 text-left transition hover:opacity-90"
                >
                  <div className="truncate font-serif text-[14.5px] font-medium leading-snug text-[#f2ece1] sm:text-[15.5px]">
                    {item.title}
                  </div>
                  {captionMode === "showcase" ? (
                    <div className="mt-0.5 flex items-baseline justify-between gap-2 font-mono text-[9.2px] tracking-[0.04em] text-[#a39686] tabular-nums sm:text-[9.8px]">
                      <span className="truncate">{pressing.shortPkg}</span>
                      {item.year ? <span>{item.year}</span> : null}
                    </div>
                  ) : (
                    <div className="mt-0.5 flex items-baseline justify-between gap-2 font-mono text-[9.2px] tracking-[0.04em] text-[#a39686] tabular-nums sm:text-[9.8px]">
                      <span className="truncate">
                        {pressing.shortPkg} · {formatUsd(item.valuation?.fallback_value ?? 0)}
                      </span>
                      {hasGain ? (
                        <span className={isUp ? "text-[#85c299]" : "text-[#d98276]"}>
                          {formatPct(gainPct)}
                        </span>
                      ) : !item.purchase ? (
                        <span className="text-[#d6a054]">No Cost</span>
                      ) : null}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
