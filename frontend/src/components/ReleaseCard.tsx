import { memo } from "react";
import { useReleaseDetailPrefetch } from "../lib/releaseDetailPrefetch";
import { useReleaseCoverOrigin } from "../lib/transitionOrigin";
import { inferCdCase, inferShelfSize } from "../lib/vinylPressing";
import { prefetchReleaseVinylTextures } from "../lib/vinylTexture";
import type {
  FormatInfo,
  PressingOverrideRecord,
  ReleaseTransitionOrigin,
} from "../types";
import { CoverArt } from "./CoverArt";

export interface ReleaseCardItem {
  release_id: number;
  title: string;
  cover_image: string | null;
  thumb: string | null;
  formats: FormatInfo[];
  pressing_override?: PressingOverrideRecord | null;
}

interface ReleaseCardProps {
  item: ReleaseCardItem;
  onSelect: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  hideSeriesBadge?: boolean;
  disabled?: boolean;
  eager?: boolean;
  formatCoverSrc?: (url: string | null) => string | null;
  /** Load the record's detail ahead of the click; off where there is no collection API (showcase). */
  prefetchDetail?: boolean;
}

export const ReleaseCard = memo(function ReleaseCard({
  item,
  onSelect,
  onPrepareTransition,
  disabled = false,
  eager = false,
  formatCoverSrc,
  prefetchDetail = true,
}: ReleaseCardProps) {
  const detailPrefetch = useReleaseDetailPrefetch(prefetchDetail && !disabled, !disabled);
  const prefetchTextures = () =>
    prefetchReleaseVinylTextures(item.formats, item.pressing_override, item.release_id);
  const { openFromEvent } = useReleaseCoverOrigin({
    onSelectRelease: onSelect,
    onPrepareTransition,
    reveal: true,
    disabled,
  });

  const shelfSize = inferShelfSize(item.formats);
  const cdCase = shelfSize === "cd" ? inferCdCase(item.formats) : undefined;
  const rawCoverSrc = item.cover_image || item.thumb;
  const coverSrc = formatCoverSrc ? formatCoverSrc(rawCoverSrc) : rawCoverSrc;

  return (
    <button
      type="button"
      data-release-card={item.release_id}
      data-vinyl-size={shelfSize === "cd" || shelfSize === "cassette" ? undefined : shelfSize}
      data-cd-case={cdCase}
      aria-label={item.title}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : undefined}
      onPointerEnter={() => detailPrefetch.hoverStart(item.release_id, prefetchTextures)}
      onPointerLeave={detailPrefetch.hoverEnd}
      onBlur={detailPrefetch.hoverEnd}
      onPointerDown={() => detailPrefetch.now(item.release_id, prefetchTextures)}
      onFocus={() => detailPrefetch.now(item.release_id, prefetchTextures)}
      onClick={(e) => {
        detailPrefetch.hoverEnd();
        openFromEvent(e, item.release_id);
      }}
      className={`release-card sleeve-card sleeve-size-${shelfSize} group`}
    >
      <div data-transition-cover className="sleeve-frame">
        <div className="sleeve-art-clip">
          <div data-transition-cover-media className="h-full w-full">
            <CoverArt
              src={coverSrc}
              title={item.title}
              eager={eager}
              className="h-full w-full"
            />
          </div>
        </div>
        {shelfSize === "cassette" && <span className="cassette-jcard" aria-hidden="true" />}
      </div>
    </button>
  );
});
