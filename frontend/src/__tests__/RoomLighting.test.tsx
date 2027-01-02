import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoomLightControl } from "../components/RoomLightControl";
import { VinylDiscSvg } from "../components/VinylDiscSvg";
import {
  ROOM_LIGHT_STORAGE_KEY,
  roomLightForHour,
  startRoomLighting,
} from "../lib/roomLighting";

describe("time-of-day room lighting", () => {
  let stop: (() => void) | undefined;

  afterEach(() => {
    stop?.();
    stop = undefined;
    window.localStorage.clear();
    delete document.documentElement.dataset.roomLight;
    vi.useRealTimers();
  });

  it("picks the palette from the local hour", () => {
    expect([4, 5, 11, 12, 16, 17, 20, 21, 0].map(roomLightForHour)).toEqual([
      "night",
      "morning",
      "morning",
      "afternoon",
      "afternoon",
      "evening",
      "evening",
      "night",
      "night",
    ]);
  });

  it("follows the clock in Auto and keeps a pinned light on the next visit", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date(2026, 0, 10, 8, 30));
    const root = document.documentElement;

    stop = startRoomLighting();
    expect(root.dataset.roomLight).toBe("morning");
    render(<RoomLightControl toneClassName="text-[#796d5e]" />);

    act(() => {
      vi.setSystemTime(new Date(2026, 0, 10, 17, 0));
      vi.advanceTimersByTime(60_000);
    });
    expect(root.dataset.roomLight).toBe("evening");

    fireEvent.click(screen.getByRole("button", { name: "Room lighting: Evening (Auto)" }));
    expect(screen.getByRole("menuitemradio", { name: /Auto/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Late night/ }));

    expect(root.dataset.roomLight).toBe("night");
    expect(window.localStorage.getItem(ROOM_LIGHT_STORAGE_KEY)).toBe("night");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("button", { name: "Room lighting: Late night" })).toHaveFocus();

    act(() => {
      vi.setSystemTime(new Date(2026, 0, 11, 9, 0));
      vi.advanceTimersByTime(60_000);
    });
    expect(root.dataset.roomLight).toBe("night");

    stop();
    stop = startRoomLighting();
    expect(root.dataset.roomLight).toBe("night");

    fireEvent.click(screen.getByRole("button", { name: "Room lighting: Late night" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Auto/ }));
    expect(root.dataset.roomLight).toBe("morning");
  });

  it("tags glow-in-the-dark discs with data-finish='glow' and phosphor rim elements for Late Night lighting", () => {
    document.documentElement.dataset.roomLight = "night";
    const { container } = render(
      <VinylDiscSvg
        disc={{
          label: "Glow in the Dark",
          finish: "glow",
          base: "#d4e8c4",
          secondary: "#a8f070",
          labelColor: "#f2ece1",
        }}
        uid="glow-night-test"
        enableSpecularLight
        lampBacklight
      />,
    );

    const surface = container.querySelector<HTMLElement>(".vinyl-disc-surface");
    expect(surface).toHaveAttribute("data-finish", "glow");
    expect(surface).toHaveAttribute("data-lamp-backlight", "true");
    expect(container.querySelector(".vinyl-glow-halo")).not.toBeNull();
    expect(container.querySelector(".vinyl-glow-rim")).not.toBeNull();
    expect(container.querySelector('[data-testid="vinyl-lamp-backlight"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="vinyl-specular-wedge"]')).not.toBeNull();
  });
});
