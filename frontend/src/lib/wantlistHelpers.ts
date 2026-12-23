import type { WantlistDetail, WantlistItem } from "../types";
import { formatDateShort, formatUsd } from "./format";

export type WantlistItemWithTracking = WantlistItem & {
  price_event_count?: number;
  tracking_since?: string | null;
};

export type WantlistDetailWithTracking = WantlistDetail & {
  price_event_count?: number;
  tracking_since?: string | null;
};

export function wantlistAlertLabel(type: string): string {
  switch (type) {
    case "target_hit":
      return "Target Hit";
    case "back_in_stock":
      return "Back in Stock";
    case "price_drop":
      return "Price Drop";
    case "new_low":
      return "Tracked Low";
    default:
      return type;
  }
}

export function formatTrackedLowTooltip(item: WantlistItemWithTracking): string {
  const range =
    item.all_time_low !== null && item.all_time_high !== null
      ? ` (${formatUsd(item.all_time_low)}–${formatUsd(item.all_time_high)})`
      : "";
  const parts = [`Lowest tracked price${range}`];
  if (item.tracking_since) {
    parts.push(`since ${formatDateShort(item.tracking_since)}`);
  }
  if (item.price_event_count !== undefined && item.price_event_count > 0) {
    parts.push(`· ${item.price_event_count} price obs`);
  }
  return parts.join(" ");
}

export function formatTrackingContext(detail: WantlistDetailWithTracking): string {
  const since = detail.tracking_since ?? detail.price_events[0]?.observed_at ?? null;
  const obsCount = detail.price_event_count ?? detail.price_events.length;
  if (since) {
    return `Tracking since ${formatDateShort(since)} · ${obsCount} price obs`;
  }
  if (obsCount > 0) {
    return `${obsCount} price obs`;
  }
  return "No priced observations recorded yet";
}
