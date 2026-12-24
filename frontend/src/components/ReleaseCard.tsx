import { memo, type MouseEvent } from "react";
import { revealAndSelectRelease } from "../lib/transitionOrigin";
import { inferVinylSize } from "../lib/vinylPressing";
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
}

export const ReleaseCard = memo(function ReleaseCard({
  item,
  onSelect,
  onPrepareTransition,
  disabled = false,
  eager = false,
}: ReleaseCardProps) {
  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    revealAndSelectRelease(e.currentTarget, item.release_id, onPrepareTransition, onSelect);
  };

  const vinylSize = inferVinylSize(item.formats);

  return (
    <button
      type="button"
      data-release-card={item.release_id}
      data-vinyl-size={vinylSize}
      aria-label={item.title}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : undefined}
      onPointerEnter={() => {
        if (!disabled) {
          prefetchReleaseVinylTextures(item.formats, item.pressing_override, item.release_id);
        }
      }}
      onClick={handleClick}
      className={`release-card sleeve-card sleeve-size-${vinylSize} group`}
    >
      <div data-transition-cover className="sleeve-frame">
        <div className="sleeve-art-clip">
          <div data-transition-cover-media className="h-full w-full">
            <CoverArt
              src={item.cover_image || item.thumb}
              title={item.title}
              eager={eager}
              className="h-full w-full"
            />
          </div>
        </div>
      </div>
    </button>
  );
});
