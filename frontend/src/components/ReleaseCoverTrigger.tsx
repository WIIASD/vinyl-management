import type { ButtonHTMLAttributes, MouseEvent, ReactNode } from "react";
import {
  openReleaseFromElement,
  resolveReleaseCardElement,
} from "../lib/transitionOrigin";
import type { ReleaseTransitionOrigin } from "../types";
import { CoverArt } from "./CoverArt";

export interface ReleaseCoverThumbProps {
  src: string | null | undefined;
  title: string;
  className?: string;
  eager?: boolean;
}

/**
 * Standardized cover frame that exposes the `[data-transition-cover]` and
 * `[data-transition-cover-media]` hooks used by the shared-element cover morph.
 */
export function ReleaseCoverThumb({
  src,
  title,
  className = "h-10 w-10 shrink-0 overflow-hidden rounded-[1.5px] ring-1 ring-ink/10",
  eager = false,
}: ReleaseCoverThumbProps) {
  return (
    <div data-transition-cover className={className}>
      <div data-transition-cover-media className="h-full w-full">
        <CoverArt src={src} title={title} eager={eager} className="h-full w-full" />
      </div>
    </div>
  );
}

export interface ReleaseCoverTriggerProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> {
  releaseId: number;
  onSelectRelease?: (releaseId: number) => void;
  onPrepareTransition?: (origin: ReleaseTransitionOrigin) => void;
  /** Optional custom opener `(cardEl, releaseId) => void` when parent owns the transition callback. */
  onOpenFromElement?: (cardEl: HTMLElement | null, releaseId: number) => void;
  /** Scroll partially occluded covers into the safe viewport before morphing. */
  revealBeforeSelect?: boolean;
  /**
   * Stamp `data-release-card={releaseId}` on this button (default: true).
   * Set to `false` when an ancestor row container already owns `data-release-card`.
   */
  ownCardOrigin?: boolean;
  /** Optional click callback invoked before origin capture & selection. */
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}

/**
 * Thin interactive trigger that standardizes `data-release-card` origin wiring
 * and captures `[data-transition-cover]` geometry before opening a release.
 */
export function ReleaseCoverTrigger({
  releaseId,
  onSelectRelease,
  onPrepareTransition,
  onOpenFromElement,
  revealBeforeSelect = false,
  ownCardOrigin = true,
  type = "button",
  disabled,
  onClick,
  children,
  ...rest
}: ReleaseCoverTriggerProps) {
  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    onClick?.(e);
    if (e.defaultPrevented) return;
    if (onOpenFromElement) {
      const cardEl = resolveReleaseCardElement(e.currentTarget, releaseId);
      onOpenFromElement(cardEl, releaseId);
      return;
    }
    openReleaseFromElement(e.currentTarget, releaseId, onSelectRelease, onPrepareTransition, {
      reveal: revealBeforeSelect,
    });
  };

  return (
    <button
      {...rest}
      type={type}
      disabled={disabled}
      data-release-card={ownCardOrigin ? releaseId : undefined}
      onClick={handleClick}
    >
      {children}
    </button>
  );
}
