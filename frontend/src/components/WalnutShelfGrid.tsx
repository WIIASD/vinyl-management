import { memo, type CSSProperties } from "react";
import {
  type EditionStampLike,
  extractCleanArtists,
  formatEditionStamp,
  formatPct,
  formatUsd,
} from "../lib/format";
import { revealAndSelectRelease } from "../lib/transitionOrigin";
import { inferShelfSize, parseVinylPressing } from "../lib/vinylPressing";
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
  artists?: string[];
  year?: number | null;
  cover_image: string | null;
  thumb: string | null;
  formats: FormatInfo[];
  pressing_override?: PressingOverrideRecord | null;
  edition?: EditionStampLike | null;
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
  formatCoverSrc?: (url: string | null) => string | null;
}

export const WalnutShelfGrid = memo(function WalnutShelfGrid({
  items,
  cols,
  onSelect,
  onPrepareTransition,
  interactionLocked = false,
  eagerRows = 2,
  captionMode = "full",
  formatCoverSrc,
}: WalnutShelfGridProps) {
  const isCdOnlyShelf =
    items.length > 0 && items.every((item) => inferShelfSize(item.formats) === "cd");
  const chunks: WalnutShelfItem[][] = [];
  for (let i = 0; i < items.length; i += cols) {
    chunks.push(items.slice(i, i + cols));
  }

  return (
    <div
      className="flex flex-col gap-7 sm:gap-8"
      data-shelf-scale={isCdOnlyShelf ? "cd-only" : undefined}
      style={{ "--shelf-cols": cols } as CSSProperties}
    >
      {chunks.map((row, rowIdx) => (
        <div
          key={row.map((r) => r.instance_id ?? r.release_id).join("-") || rowIdx}
          className="walnut-shelf-block"
        >
          <div
            className="shelf-row"
            data-shelf-scale={isCdOnlyShelf ? "cd-only" : undefined}
          >
            {row.map((item) => (
              <ReleaseCard
                key={item.instance_id ?? item.release_id}
                item={item}
                onSelect={onSelect}
                onPrepareTransition={onPrepareTransition}
                disabled={interactionLocked}
                eager={rowIdx < eagerRows}
                formatCoverSrc={formatCoverSrc}
              />
            ))}
          </div>
          <div className="walnut-plank">
            <div className="plank-sheen" />
          </div>
          <div className="shelf-captions">
            {row.map((item) => {
              const pressing = parseVinylPressing(item.formats);
              const editionFull = formatEditionStamp(item.edition);
              const editionCompact = formatEditionStamp(item.edition, { compact: true });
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
                    const shelfBlock = e.currentTarget.closest(".walnut-shelf-block");
                    const cardEl =
                      shelfBlock?.querySelector<HTMLElement>(
                        `[data-release-card="${item.release_id}"]`,
                      ) ?? null;
                    revealAndSelectRelease(
                      cardEl,
                      item.release_id,
                      onPrepareTransition,
                      onSelect,
                    );
                  }}
                  className="shelf-caption-btn w-full max-w-[198px] min-w-0 self-start text-left transition hover:opacity-90"
                >
                  <div className="truncate font-serif text-[14.5px] font-medium leading-snug text-[#f2ece1] sm:text-[15.5px]">
                    {item.title}
                  </div>
                  {item.artists ? (
                    <div
                      data-shelf-artist
                      className="mt-0.5 truncate font-mono text-[9.2px] tracking-[0.04em] text-ink/70 sm:text-[9.8px]"
                    >
                      {extractCleanArtists(item.artists).join(", ") || "Unknown"}
                    </div>
                  ) : null}
                  {captionMode === "showcase" ? (
                    <div className="mt-0.5 flex items-baseline justify-between gap-2 font-mono text-[9.2px] tracking-[0.04em] text-[#a39686] tabular-nums sm:text-[9.8px]">
                      <span className="truncate">
                        {pressing.shortPkg}
                        {editionCompact ? (
                          <span
                            data-edition-badge
                            title={`Numbered edition ${editionFull ?? editionCompact}`}
                            className="text-[#d6a054]"
                          >
                            {" "}
                            · {editionCompact}
                          </span>
                        ) : null}
                      </span>
                      {item.year ? <span className="shrink-0">{item.year}</span> : null}
                    </div>
                  ) : (
                    <>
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
                      {editionFull ? (
                        <div
                          data-edition-badge
                          title={`Numbered edition ${editionFull}`}
                          className="mt-0.5 truncate font-mono text-[9px] tracking-[0.05em] text-[#d6a054] tabular-nums"
                        >
                          {editionFull}
                        </div>
                      ) : null}
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
});
