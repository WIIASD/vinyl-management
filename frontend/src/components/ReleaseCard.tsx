import { memo, type MouseEvent } from "react";
import { inferVinylSize } from "../lib/vinylPressing";
import { prefetchReleaseVinylTextures } from "../lib/vinylTexture";
import type {
  FormatInfo,
  PressingOverrideRecord,
  RectSnapshot,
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

function snapshotRect(rect: DOMRect): RectSnapshot {
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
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
    if (onPrepareTransition) {
      const cardEl = e.currentTarget;
      const coverEl = cardEl.querySelector<HTMLElement>("[data-transition-cover]");
      const cardRect = snapshotRect(cardEl.getBoundingClientRect());
      const coverRect = coverEl ? snapshotRect(coverEl.getBoundingClientRect()) : null;
      if (
        cardRect.width > 0 &&
        cardRect.height > 0 &&
        coverRect &&
        coverRect.width > 0 &&
        coverRect.height > 0
      ) {
        onPrepareTransition({
          releaseId: item.release_id,
          cardRect,
          coverRect,
        });
      }
    }
    onSelect(item.release_id);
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
