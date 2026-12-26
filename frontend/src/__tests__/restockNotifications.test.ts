import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatRestockNotificationBody,
  getBrowserNotificationPermission,
  getBrowserNotificationsEnabled,
  getLastNotifiedRestockId,
  isBrowserNotificationSupported,
  requestBrowserNotificationPermission,
  sendBrowserRestockNotification,
  sendTestBrowserRestockNotification,
  setBrowserNotificationsEnabled,
  setLastNotifiedRestockId,
  STORAGE_ENABLED_KEY,
  STORAGE_LAST_ID_KEY,
} from "../lib/restockNotifications";

interface RecordedNotification {
  title: string;
  options?: NotificationOptions;
  instance: MockNotification;
}

let recorded: RecordedNotification[] = [];

class MockNotification {
  static permission: NotificationPermission = "default";
  static requestPermission = vi.fn(async () => {
    MockNotification.permission = "granted";
    return "granted" as NotificationPermission;
  });
  onclick: ((ev: Event) => void) | null = null;
  close = vi.fn();

  constructor(title: string, options?: NotificationOptions) {
    recorded.push({ title, options, instance: this });
  }
}

describe("restockNotifications", () => {
  beforeEach(() => {
    recorded = [];
    window.localStorage.clear();
    MockNotification.permission = "default";
    MockNotification.requestPermission.mockClear();
    vi.stubGlobal("Notification", MockNotification);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reports support and permission states accurately", async () => {
    expect(isBrowserNotificationSupported()).toBe(true);
    expect(getBrowserNotificationPermission()).toBe("default");
    expect(getBrowserNotificationsEnabled()).toBe(false);

    const perm = await requestBrowserNotificationPermission();
    expect(perm).toBe("granted");
    expect(getBrowserNotificationPermission()).toBe("granted");
    // Still disabled until explicit opt-in flag is stored
    expect(getBrowserNotificationsEnabled()).toBe(false);

    setBrowserNotificationsEnabled(true);
    expect(window.localStorage.getItem(STORAGE_ENABLED_KEY)).toBe("on");
    expect(getBrowserNotificationsEnabled()).toBe(true);

    // Revoked permission disables sending even if storage key stays "on"
    MockNotification.permission = "denied";
    expect(getBrowserNotificationsEnabled()).toBe(false);

    vi.stubGlobal("Notification", undefined);
    expect(isBrowserNotificationSupported()).toBe(false);
    expect(getBrowserNotificationPermission()).toBe("unsupported");
    expect(await requestBrowserNotificationPermission()).toBe("unsupported");
  });

  it("persists and parses lastNotifiedRestockId cleanly", () => {
    expect(getLastNotifiedRestockId()).toBe(0);
    setLastNotifiedRestockId(42);
    expect(window.localStorage.getItem(STORAGE_LAST_ID_KEY)).toBe("42");
    expect(getLastNotifiedRestockId()).toBe(42);
    setLastNotifiedRestockId(-5);
    expect(getLastNotifiedRestockId()).toBe(42);
    window.localStorage.setItem(STORAGE_LAST_ID_KEY, "invalid");
    expect(getLastNotifiedRestockId()).toBe(0);
  });

  it("formats restock body with listing count and optional price", () => {
    expect(
      formatRestockNotificationBody({ title: "Grail OST", num_for_sale: 2, new_price: 89.5 }),
    ).toBe("Grail OST — 2 listed · $89.50");
    expect(
      formatRestockNotificationBody({ title: "Rare LP", num_for_sale: 1, new_price: null }),
    ).toBe("Rare LP — 1 listed");
    expect(
      formatRestockNotificationBody({ title: "Mystery LP", num_for_sale: null, new_price: null }),
    ).toBe("Mystery LP — Back in stock");
  });

  it("sends restock and test notifications with tag, icon, and click handler", () => {
    MockNotification.permission = "granted";
    setBrowserNotificationsEnabled(true);
    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => undefined);
    const onClick = vi.fn();

    const sent = sendBrowserRestockNotification(
      { id: 17, title: "Grail OST", num_for_sale: 3, new_price: 75 },
      { icon: "https://example.com/cover.jpg", onClick },
    );
    expect(sent).toBe(true);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].title).toBe("Vinyl Archive — Back in Stock");
    expect(recorded[0].options).toEqual({
      body: "Grail OST — 3 listed · $75.00",
      tag: "vinyl-restock-17",
      icon: "https://example.com/cover.jpg",
    });

    recorded[0].instance.onclick?.(new Event("click"));
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(recorded[0].instance.close).toHaveBeenCalledTimes(1);

    const testSent = sendTestBrowserRestockNotification(onClick);
    expect(testSent).toBe(true);
    expect(recorded).toHaveLength(2);
    expect(recorded[1].options?.tag).toBe("vinyl-restock-test");
  });

  it("formats new_low body with optional old_price and listing count", () => {
    expect(
      formatRestockNotificationBody({
        alert_type: "new_low",
        title: "Grail OST",
        old_price: 150,
        new_price: 90,
        num_for_sale: 2,
      }),
    ).toBe("Grail OST — $90.00 (was $150.00) · 2 listed");
    expect(
      formatRestockNotificationBody({
        alert_type: "new_low",
        title: "Grail OST",
        old_price: null,
        new_price: 90,
        num_for_sale: 2,
      }),
    ).toBe("Grail OST — $90.00 · 2 listed");
    expect(
      formatRestockNotificationBody({
        alert_type: "new_low",
        title: "Grail OST",
        old_price: 150,
        new_price: 90,
        num_for_sale: null,
      }),
    ).toBe("Grail OST — $90.00 (was $150.00)");
    expect(
      formatRestockNotificationBody({
        alert_type: "new_low",
        title: "Grail OST",
        new_price: 90,
        num_for_sale: 0,
      }),
    ).toBe("Grail OST — $90.00");
  });

  it("sends new_low notification with Tracked Low title and vinyl-low tag", () => {
    MockNotification.permission = "granted";
    setBrowserNotificationsEnabled(true);
    const onClick = vi.fn();

    const sent = sendBrowserRestockNotification(
      {
        id: 23,
        alert_type: "new_low",
        title: "Grail OST",
        old_price: 150,
        new_price: 90,
        num_for_sale: 3,
      },
      { icon: "https://example.com/cover.jpg", onClick },
    );
    expect(sent).toBe(true);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].title).toBe("Vinyl Archive — New Tracked Low");
    expect(recorded[0].options).toEqual({
      body: "Grail OST — $90.00 (was $150.00) · 3 listed",
      tag: "vinyl-low-23",
      icon: "https://example.com/cover.jpg",
    });
  });

  it("does not construct Notification when disabled", () => {
    MockNotification.permission = "granted";
    setBrowserNotificationsEnabled(false);
    expect(
      sendBrowserRestockNotification({
        id: 5,
        title: "Silent LP",
        num_for_sale: 1,
        new_price: 40,
      }),
    ).toBe(false);
    expect(sendTestBrowserRestockNotification()).toBe(false);
    expect(recorded).toHaveLength(0);
  });
});
