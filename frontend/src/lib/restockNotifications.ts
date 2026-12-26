import type { WantlistAlertRecord } from "../types";
import { formatUsd } from "./format";

export const STORAGE_ENABLED_KEY = "vinyl_browser_restock_alerts";
export const STORAGE_LAST_ID_KEY = "vinyl_last_notified_restock_id";

function safeGetItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-browsing failures.
  }
}

export function isBrowserNotificationSupported(): boolean {
  return typeof window !== "undefined" && typeof window.Notification === "function";
}

export function getBrowserNotificationPermission(): NotificationPermission | "unsupported" {
  if (!isBrowserNotificationSupported()) return "unsupported";
  return window.Notification.permission;
}

export function getBrowserNotificationsEnabled(): boolean {
  if (!isBrowserNotificationSupported()) return false;
  if (window.Notification.permission !== "granted") return false;
  return safeGetItem(STORAGE_ENABLED_KEY) === "on";
}

export function setBrowserNotificationsEnabled(enabled: boolean): void {
  safeSetItem(STORAGE_ENABLED_KEY, enabled ? "on" : "off");
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (!isBrowserNotificationSupported()) return "unsupported";
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

export function getLastNotifiedRestockId(): number {
  const raw = safeGetItem(STORAGE_LAST_ID_KEY);
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function setLastNotifiedRestockId(id: number): void {
  if (!Number.isInteger(id) || id <= 0) return;
  safeSetItem(STORAGE_LAST_ID_KEY, String(id));
}

export function formatRestockNotificationBody(
  alert: Pick<WantlistAlertRecord, "title" | "num_for_sale" | "new_price"> & {
    alert_type?: WantlistAlertRecord["alert_type"];
    old_price?: number | null;
  },
): string {
  if (alert.alert_type === "new_low") {
    const priceText = alert.new_price !== null ? formatUsd(alert.new_price) : "New tracked low";
    const oldText =
      alert.old_price !== undefined && alert.old_price !== null
        ? ` (was ${formatUsd(alert.old_price)})`
        : "";
    const stockText =
      alert.num_for_sale !== null && alert.num_for_sale > 0
        ? ` · ${alert.num_for_sale} listed`
        : "";
    return `${alert.title} — ${priceText}${oldText}${stockText}`;
  }
  const stockText =
    alert.num_for_sale !== null && alert.num_for_sale > 0
      ? `${alert.num_for_sale} listed`
      : "Back in stock";
  const priceText = alert.new_price !== null ? ` · ${formatUsd(alert.new_price)}` : "";
  return `${alert.title} — ${stockText}${priceText}`;
}

export function sendBrowserRestockNotification(
  alert: Pick<WantlistAlertRecord, "id" | "title" | "num_for_sale" | "new_price"> & {
    alert_type?: WantlistAlertRecord["alert_type"];
    old_price?: number | null;
  },
  opts?: { icon?: string | null; onClick?: () => void },
): boolean {
  if (!getBrowserNotificationsEnabled()) return false;
  try {
    const isNewLow = alert.alert_type === "new_low";
    const title = isNewLow
      ? "Vinyl Archive — New Tracked Low"
      : "Vinyl Archive — Back in Stock";
    const tag = isNewLow ? `vinyl-low-${alert.id}` : `vinyl-restock-${alert.id}`;
    const notification = new window.Notification(title, {
      body: formatRestockNotificationBody(alert),
      tag,
      icon: opts?.icon || undefined,
    });
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore focus errors in restricted contexts.
      }
      opts?.onClick?.();
      notification.close?.();
    };
    return true;
  } catch {
    return false;
  }
}

export function sendTestBrowserRestockNotification(onClick?: () => void): boolean {
  if (!getBrowserNotificationsEnabled()) return false;
  try {
    const notification = new window.Notification("Vinyl Archive — Test Restock Alert", {
      body: "Sample Grail LP — 2 listed · $48.00 (browser alerts are active)",
      tag: "vinyl-restock-test",
    });
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore focus errors in restricted contexts.
      }
      onClick?.();
      notification.close?.();
    };
    return true;
  } catch {
    return false;
  }
}
