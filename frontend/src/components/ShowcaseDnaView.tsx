import { useMemo } from "react";
import { isNonVinylRelease } from "../lib/media";
import { computePressingBreakdown } from "../lib/pressingBreakdown";
import type { ShowcaseRelease } from "../showcaseTypes";
import type { CoverPaletteMap } from "../types";
import { ColorSpectrumLab } from "./ColorSpectrumLab";
import { PhysicsPressingCrate } from "./PhysicsPressingCrate";
import { PressingBreakdownSection } from "./PressingBreakdownSection";

export interface ShowcaseDnaViewProps {
  items: ShowcaseRelease[];
  totalRecords: number;
  overlayOpen: boolean;
  onOpenRelease: (el: HTMLElement | null, releaseId: number) => void;
  formatCoverSrc?: (url: string | null) => string | null;
}

export function ShowcaseDnaView({
  items,
  totalRecords,
  overlayOpen,
  onOpenRelease,
  formatCoverSrc,
}: ShowcaseDnaViewProps) {
  const pressingItems = useMemo(
    () => items.filter((item) => !isNonVinylRelease(item.formats)),
    [items],
  );
  const pressingRecords = Math.max(0, totalRecords - (items.length - pressingItems.length));

  const palettes = useMemo<CoverPaletteMap>(() => {
    const map: CoverPaletteMap = {};
    for (const item of pressingItems) {
      if (item.cover_palette) {
        map[String(item.release_id)] = item.cover_palette;
      }
    }
    return map;
  }, [pressingItems]);

  const pressingBreakdown = useMemo(
    () => computePressingBreakdown(pressingItems),
    [pressingItems],
  );
  const pressingDiscs = pressingBreakdown.total_discs;

  return (
    <div className="space-y-6 sm:space-y-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-[rgba(242,236,225,0.12)] pb-3">
        <div className="min-w-0">
          <h1 className="font-serif text-[22px] font-medium leading-tight text-[#f2ece1] sm:text-[26px]">
            Collector DNA
          </h1>
          <p className="mt-0.5 font-mono text-[10.5px] text-[#a39686]">
            Chromatic sleeve spectrum, interactive wax crate &amp; pressing finish profile
          </p>
        </div>
        <span className="shrink-0 font-mono text-[10.5px] tracking-[0.05em] text-[#a39686] tabular-nums">
          {pressingRecords} {pressingRecords === 1 ? "Record" : "Records"} · {pressingDiscs}{" "}
          {pressingDiscs === 1 ? "LP" : "LPs"}
        </span>
      </div>

      {pressingItems.length === 0 ? (
        <div className="py-20 text-center font-serif text-base italic text-[#a39686]">
          {items.length > 0
            ? "Collector DNA profiles vinyl pressings only — add a vinyl release to explore the spectrum, wax crate, and finish profile."
            : "No releases in this archive yet."}
        </div>
      ) : (
        <>
          <ColorSpectrumLab
            items={pressingItems}
            palettes={palettes}
            paletteStatus="ready"
            onOpenRelease={onOpenRelease}
            formatCoverSrc={formatCoverSrc}
          />

          <PhysicsPressingCrate
            items={pressingItems}
            onOpenRelease={onOpenRelease}
            paused={overlayOpen}
            formatCoverSrc={formatCoverSrc}
          />

          <PressingBreakdownSection breakdown={pressingBreakdown} />
        </>
      )}
    </div>
  );
}

export default ShowcaseDnaView;
