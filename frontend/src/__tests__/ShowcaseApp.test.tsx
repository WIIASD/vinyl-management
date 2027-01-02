import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShowcaseApp } from "../ShowcaseApp";
import { ShowcaseReleaseDetail } from "../components/ShowcaseReleaseDetail";
import * as vinylPostcard from "../lib/vinylPostcard";
import {
  applyDocumentThemeColor,
  buildReleaseThemeColor,
  DEFAULT_ROOM_THEME_COLOR,
} from "../lib/releaseGradient";
import type { ShowcaseCollectionData, ShowcaseYearInVinylData } from "../showcaseTypes";

/** Flip and put-back buttons live in the stage control block under the sleeve, not in the tracklist panels. */
const stageDiscControls = () => within(screen.getByTestId("stage-controls-disc"));

const MOCK_DATA: ShowcaseCollectionData = {
  title: "Friends Vinyl Shelf",
  github_url: "https://github.com/example/vinyl-management",
  generated_at: "2026-12-23T09:00:00Z",
  total_records: 2,
  total_discs: 4,
  items: [
    {
      release_id: 301,
      title: "Clair Obscur OST",
      artists: ["Lorien Testard (2)"],
      year: 2025,
      genres: ["Stage & Screen"],
      styles: ["Video Game Music"],
      labels: [{ name: "Laced Records", catno: "LMLP-33" }],
      formats: [
        { name: "Vinyl", qty: "2", text: "Pink Galaxy", descriptions: ["LP"] },
      ],
      cover_image: "https://example.invalid/301.jpg",
      thumb: "https://example.invalid/301.jpg",
      cover_palette: {
        primary: "#5a3242",
        secondary: "#211924",
        accent: "#d6a054",
        is_monochrome: false,
      },
      series: { name: "Expedition 33", media_type: "game" },
      pressing_override: null,
      track_titles: ["Lumiere", "Canvas"],
      tracklist: [
        {
          position: "A1",
          title: "Lumiere",
          duration: "3:45",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/lumiere.m4a",
        },
        { position: "C1", title: "Canvas", duration: "4:12", type: "track" },
      ],
      videos: [],
      disc_count: 2,
      external_listen_url: "https://open.spotify.com/album/demo123",
      external_listen_label: "Spotify",
      plex_url: "https://app.plex.tv/desktop/#!/server/abc/details?key=%2Flibrary%2Fmetadata%2F7",
      plex_app_url: "plex://libraries/abc/album/7",
      purchase_date: "2026-02-10",
    },
    {
      release_id: 302,
      title: "Nier Automata",
      artists: ["Keiichi Okabe"],
      year: 2017,
      genres: ["Stage & Screen"],
      styles: ["Soundtrack"],
      labels: [{ name: "Square Enix", catno: "SQEX-10614" }],
      formats: [
        { name: "Vinyl", qty: "2", text: "Black", descriptions: ["LP"] },
      ],
      cover_image: "https://example.invalid/302.jpg",
      thumb: "https://example.invalid/302.jpg",
      cover_palette: {
        primary: "#4a4338",
        secondary: "#1e1b17",
        accent: "#d6a054",
        is_monochrome: true,
      },
      series: { name: "NieR", media_type: "game" },
      pressing_override: null,
      track_titles: ["Weight of the World"],
      tracklist: [
        { position: "A1", title: "Weight of the World", duration: "5:45", type: "track" },
      ],
      videos: [],
      disc_count: 2,
      purchase_date: "2026-08-20",
    },
  ],
  facets: {
    genres: ["Stage & Screen"],
    styles: ["Soundtrack", "Video Game Music"],
    formats: ["LP"],
    artists: ["Keiichi Okabe", "Lorien Testard"],
    series: ["Expedition 33", "NieR"],
  },
};

describe("ShowcaseApp", () => {
  afterEach(() => {
    window.location.hash = "";
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    window.localStorage.removeItem("vinyl-archive:showcase-sort:v1");
    window.localStorage.removeItem("vinyl-archive:showcase-artist-sort:v1");
    window.localStorage.removeItem("vinyl-archive:showcase-view-mode:v1");
    window.localStorage.removeItem("vinyl-archive:showcase-group-by:v1");
    window.localStorage.removeItem("vinyl_puck_corner_v1");
    window.localStorage.removeItem("vinyl_puck_docked_v1");
  });

  it("refreshes empty and provisional exports, then stops once details arrive", async () => {
    vi.useFakeTimers();
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      for (const data of [
        { ...MOCK_DATA, generated_at: "first", items: [], total_records: 0 },
        { ...MOCK_DATA, generated_at: "second", pending_details: true },
        MOCK_DATA,
      ]) {
        fetchSpy.mockResolvedValueOnce({ ok: true, json: async () => data } as Response);
      }
      await act(async () => { render(<ShowcaseApp />); });
      expect(screen.getByText("No records yet")).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.getByText("Nier Automata")).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders read-only walnut shelf, hides management/prices/ratings, and supports disc focus", async () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();
      expect(screen.getByText("2 Records · 4 LPs")).toBeInTheDocument();
      const githubHeaderLink = screen.getByRole("link", { name: /View source on GitHub/i });
      expect(githubHeaderLink).toHaveAttribute("href", "https://github.com/example/vinyl-management");
      expect(githubHeaderLink).toHaveAttribute("rel", "noopener noreferrer");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith("./data/shelf.json", { cache: "no-cache" });

      // Zero management controls, prices, ratings, or "Recently Added"
      expect(screen.queryByText(/Portfolio/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Purchases/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Wantlist/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Settings/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Sync/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/No Cost/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Recently Added/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "Rating" })).not.toBeInTheDocument();

      // Switch to Table view and confirm showcase columns only
      await user.click(screen.getByRole("button", { name: "Table view" }));
      expect(screen.getByRole("columnheader", { name: "Franchise" })).toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: "Paid" })).not.toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: "Market" })).not.toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: "Retailer" })).not.toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: "Rating" })).not.toBeInTheDocument();

      // Back to Grid view & open detail overlay
      await user.click(screen.getByRole("button", { name: "Grid view" }));
      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      expect(screen.queryByText(/Manage & Ledger/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Change Cover/i })).not.toBeInTheDocument();
      expect(screen.queryByText(/Paid/i)).not.toBeInTheDocument();
      const listenLink = screen.getByRole("link", { name: /Listen on Spotify/i });
      expect(listenLink).toHaveAttribute("href", "https://open.spotify.com/album/demo123");
      expect(listenLink).toHaveAttribute("rel", "noopener noreferrer");
      const plexLink = screen.getByRole("link", { name: /Play on Plex/i });
      expect(plexLink).toHaveAttribute(
        "href",
        "https://app.plex.tv/desktop/#!/server/abc/details?key=%2Flibrary%2Fmetadata%2F7",
      );
      expect(plexLink).toHaveAttribute("target", "_blank");

      // Desktop (>= 640px) keeps top chrome visible when disc is focused
      const playSpy = vi.fn(() => Promise.resolve());
      const pauseSpy = vi.fn();
      class MockAudio {
        src = "";
        preload = "";
        paused = true;
        currentTime = 0;
        duration = 30;
        listeners: Record<string, Array<() => void>> = {};
        addEventListener(evt: string, cb: () => void) {
          (this.listeners[evt] ??= []).push(cb);
        }
        play() {
          this.paused = false;
          for (const cb of this.listeners.playing ?? []) cb();
          return playSpy();
        }
        pause() {
          this.paused = true;
          for (const cb of this.listeners.pause ?? []) cb();
          pauseSpy();
        }
        removeAttribute(name: string) {
          if (name === "src") this.src = "";
        }
        load() {}
      }
      vi.stubGlobal("Audio", MockAudio);

      await user.click(container.querySelector<HTMLButtonElement>('[data-swatch-idx="0"]')!);
      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();
      const previewBtns = screen.getAllByRole("button", { name: "Preview Lumiere" });
      await user.click(previewBtns[0]);
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1); // Zero extra API calls
      expect(screen.getByTestId("layout-header-shell")).toHaveAttribute("data-collapsed", "false");
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "false");
      const mobileSheet = screen.getByTestId("mobile-disc-tracklist-sheet");
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).not.toBeNull();
      expect(within(mobileSheet).getByRole("group", { name: "Switch active disc" })).toBeInTheDocument();
      expect(stageDiscControls().getByRole("button", { name: "Flip to Side B" })).toBeInTheDocument();
      expect(
        within(mobileSheet).queryByRole("button", { name: /Flip to|Put disc back/i }),
      ).not.toBeInTheDocument();
      expect(mobileSheet.style.backgroundImage).toMatch(/linear-gradient/i);

      // Mobile (< 640px) collapses header and detail top bar when focused
      await act(async () => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
        window.dispatchEvent(new Event("resize"));
      });
      expect(screen.getByTestId("layout-header-shell")).toHaveAttribute("data-collapsed", "true");
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "true");

      // Clicking All inside the focused switcher updates both headers to album title while keeping LP 1 pulled out
      const desktopPanel = screen.getByTestId("disc-focus-panel");
      const disc0El = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
      expect(disc0El).toHaveAttribute("data-disc-layer", "foreground");
      await user.click(within(desktopPanel).getByRole("button", { name: "All" }));
      expect(desktopPanel).toHaveTextContent("All 2 LPs");
      expect(desktopPanel).toHaveTextContent("Inspecting LP 1");
      expect(within(desktopPanel).getByRole("heading", { level: 2 })).toHaveTextContent(
        "Clair Obscur OST",
      );
      expect(within(desktopPanel).getByRole("heading", { level: 2 })).not.toHaveTextContent(
        "Pink Galaxy",
      );
      expect(mobileSheet).toHaveTextContent("All 2 LPs");
      expect(mobileSheet).toHaveTextContent("Inspecting LP 1");
      expect(mobileSheet).toHaveTextContent("Clair Obscur OST");
      expect(mobileSheet).not.toHaveTextContent("Pink Galaxy");
      expect(disc0El).toHaveAttribute("data-disc-layer", "foreground");

      // Clicking LP 1 pill restores individual disc header on both desktop and mobile
      await user.click(mobileSheet.querySelector('[data-tracklist-lp="0"]')!);
      expect(desktopPanel).toHaveTextContent("LP 1 of 2");
      expect(within(desktopPanel).getByRole("heading", { level: 2 })).toHaveTextContent(
        "Pink Galaxy",
      );
      expect(mobileSheet).toHaveTextContent("LP 1");
      expect(mobileSheet).toHaveTextContent("Pink Galaxy");

      // Escape tucks disc back and restores chrome
      fireEvent.keyDown(window, { key: "Escape" });
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).toBeNull();
      expect(screen.getByTestId("layout-header-shell")).toHaveAttribute("data-collapsed", "false");
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "false");

      // Clicking an Overview LP pill enters Disc-Focused Mode with zero extra API calls
      const inlineSwitcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
      await user.click(inlineSwitcher.querySelector('[data-tracklist-lp="1"]')!);
      const focusedFromOverview = await screen.findByTestId("disc-focus-panel");
      expect(focusedFromOverview).toHaveTextContent("LP 2 of 2");
      expect(focusedFromOverview).toHaveTextContent("Canvas");
      expect(container.querySelector<HTMLElement>('[data-disc-idx="1"]')).toHaveAttribute(
        "data-disc-layer",
        "foreground",
      );
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).not.toBeNull();
      expect(screen.getByTestId("layout-header-shell")).toHaveAttribute("data-collapsed", "true");
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "true");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).toBeNull();
      expect(container.querySelector('[class*="backdrop-blur"]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("exits right-side content and disc-focus panel immediately on close without re-showing hidden overview", async () => {
    const originalInnerWidth = window.innerWidth;
    const originalAnimate = Element.prototype.animate;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    // Simulate a pending WAAPI disc retraction so we inspect DOM state during retraction
    const animateMock = vi.fn(() => ({
      onfinish: null,
      finished: new Promise(() => {}),
      cancel: vi.fn(),
    }));
    Element.prototype.animate = animateMock as unknown as typeof Element.prototype.animate;

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();

      // Focus LP 1, then immediately click Back to Collection
      await user.click(container.querySelector<HTMLButtonElement>('[data-swatch-idx="0"]')!);
      const focusPanel = await screen.findByTestId("disc-focus-panel");
      expect(focusPanel).toHaveClass("disc-focus-enter");

      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));

      // During disc retraction, disc-focus-panel exits immediately and hidden overview stays hidden
      expect(screen.getByTestId("disc-focus-panel")).toHaveClass("release-exit-content");
      expect(screen.getByTestId("disc-focus-panel")).not.toHaveClass("disc-focus-enter");
      expect(screen.getByTestId("release-hero-meta")).toHaveClass("release-exit-content");
      expect(screen.getByTestId("release-hero-meta").parentElement).toHaveClass("hidden");
    } finally {
      Element.prototype.animate = originalAnimate;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("collapses Videos section by default, toggles open/closed, and resets on release switch", async () => {
    const dataWithVideos: ShowcaseCollectionData = {
      ...MOCK_DATA,
      items: [
        {
          ...MOCK_DATA.items[0],
          videos: [
            { title: "Lumiere Trailer", url: "https://example.invalid/video-1" },
            { title: "Studio Session", url: "https://example.invalid/video-2" },
          ],
        },
        {
          ...MOCK_DATA.items[1],
          videos: [{ title: "Concert Clip", url: "https://example.invalid/video-3" }],
        },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => dataWithVideos,
    } as Response);

    const user = userEvent.setup();
    render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
    expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();

    const toggle1 = screen.getByRole("button", { name: "Videos (2)" });
    expect(toggle1).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Lumiere Trailer" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Studio Session" })).not.toBeInTheDocument();

    // Expand
    await user.click(toggle1);
    expect(toggle1).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Lumiere Trailer" })).toHaveAttribute(
      "href",
      "https://example.invalid/video-1",
    );
    expect(screen.getByRole("link", { name: "Studio Session" })).toHaveAttribute(
      "href",
      "https://example.invalid/video-2",
    );

    // Collapse again
    await user.click(toggle1);
    expect(toggle1).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Lumiere Trailer" })).not.toBeInTheDocument();

    // Re-open, then switch to next release and verify Videos resets to collapsed
    await user.click(toggle1);
    expect(screen.getByRole("link", { name: "Lumiere Trailer" })).toBeInTheDocument();

    await user.click(screen.getByLabelText("Previous release"));
    expect(await screen.findByRole("heading", { name: "Nier Automata" })).toBeInTheDocument();

    const toggle2 = screen.getByRole("button", { name: "Videos (1)" });
    expect(toggle2).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Concert Clip" })).not.toBeInTheDocument();

    await user.click(toggle2);
    expect(toggle2).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Concert Clip" })).toHaveAttribute(
      "href",
      "https://example.invalid/video-3",
    );
  });

  it("defaults multi-LP showcase tracklist to All sides, syncs preview play with disc pull/flip, keeps playback alive on Put Disc Back, and flips manually", async () => {
    class MockAudio {
      static instances: MockAudio[] = [];
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      constructor() {
        MockAudio.instances.push(this);
      }
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      emit(evt: string) {
        if (evt === "ended") this.paused = true;
        for (const cb of this.listeners[evt] ?? []) cb();
      }
      play() {
        this.paused = false;
        this.emit("playing");
        return Promise.resolve();
      }
      pause() {
        if (!this.paused) {
          this.paused = true;
          this.emit("pause");
        }
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const syncData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      items: [
        {
          ...MOCK_DATA.items[0],
          track_titles: ["Dawn", "Noon", "Dusk", "Midnight"],
          tracklist: [
            {
              position: "A1",
              title: "Dawn",
              duration: "3:01",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/a1.m4a",
            },
            {
              position: "B1",
              title: "Noon",
              duration: "3:12",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/b1.m4a",
            },
            {
              position: "C1",
              title: "Dusk",
              duration: "3:23",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/c1.m4a",
            },
            {
              position: "D1",
              title: "Midnight",
              duration: "3:34",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/d1.m4a",
            },
          ],
        },
        MOCK_DATA.items[1],
      ],
    };

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    vi.stubGlobal("Audio", MockAudio);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => syncData,
    } as Response);

    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();

      // Defaults to All LPs / sides A-D with Tracklist (4) and All pill pressed
      expect(screen.getByRole("heading", { name: "Tracklist (4)" })).toBeInTheDocument();
      expect(screen.getByText("Side A")).toBeInTheDocument();
      expect(screen.getByText("Side B")).toBeInTheDocument();
      expect(screen.getByText("Side C")).toBeInTheDocument();
      expect(screen.getByText("Side D")).toBeInTheDocument();
      const inlineSwitcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
      expect(within(inlineSwitcher).getByRole("button", { name: "All" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
      const disc1 = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
      const flipper0 = container.querySelector<HTMLElement>(
        '[data-disc-idx="0"] .vinyl-disc-flipper',
      )!;
      const flipper1 = container.querySelector<HTMLElement>(
        '[data-disc-idx="1"] .vinyl-disc-flipper',
      )!;
      expect(container.querySelectorAll(".vinyl-disc-face-front")).toHaveLength(0);
      expect(container.querySelectorAll(".vinyl-disc-face-back")).toHaveLength(0);

      // Play Side B -> pulls LP 1 foreground fast, flips to back, Flip disabled while playing
      await user.click(screen.getByRole("button", { name: "Preview Noon" }));
      const desktopPanel = await screen.findByTestId("disc-focus-panel");
      expect(desktopPanel).toHaveTextContent("LP 1 of 2");
      expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
      expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
      await waitFor(() => expect(flipper0).toHaveAttribute("data-disc-face", "back"), {
        timeout: 1500,
      });
      expect(stageDiscControls().getByRole("button", { name: "Flip to Side A" })).toBeDisabled();

      // Switch to LP 2 chip while LP 1 plays -> LP 1 returns to sleeve spinning fast on back, LP 2 foreground idle (Flip enabled)
      await user.click(desktopPanel.querySelector('[data-tracklist-lp="1"]')!);
      expect(disc1).toHaveAttribute("data-disc-layer", "foreground");
      expect(disc1).toHaveAttribute("data-disc-spinning", "idle");
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
      expect(flipper0).toHaveAttribute("data-disc-face", "back");
      expect(container.querySelector(".is-playing-behind")).toBeNull();
      expect(container.querySelector("[data-disc-reorienting]")).toBeNull();
      expect(stageDiscControls().getByRole("button", { name: "Flip to Side D" })).toBeEnabled();

      // Click Put Disc Back on LP 2 -> returns LP 2 to sleeve (no promotion!), keeps audio playing on LP 1, opens overview filtered to LP 1
      const noonAudio = MockAudio.instances[MockAudio.instances.length - 1];
      await user.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
      expect(noonAudio.paused).toBe(false);
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
      expect(flipper0).toHaveAttribute("data-disc-face", "back");
      expect(disc1).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc1).toHaveAttribute("data-disc-spinning", "idle");
      const midSwitcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
      expect(midSwitcher.querySelector('[data-tracklist-lp="0"]')).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(screen.getByText("Noon")).toBeInTheDocument();
      expect(screen.queryByText("Midnight")).not.toBeInTheDocument();

      // Pausing LP 1 while in sleeve slows to idle without changing layer or face
      act(() => {
        noonAudio.pause();
      });
      await waitFor(() => expect(disc0).toHaveAttribute("data-disc-spinning", "idle"));
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(flipper0).toHaveAttribute("data-disc-face", "back");

      // Natural ended on B1 while LP 1 is in sleeve auto-advances to C1 (LP 2 front); LP 1 resets to front in sleeve
      act(() => {
        noonAudio.emit("ended");
      });
      await waitFor(() => expect(flipper0).toHaveAttribute("data-disc-face", "front"));
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(noonAudio.src).toContain("/c1.m4a");
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(await screen.findByTestId("floating-vinyl-puck")).toHaveAttribute(
        "data-playing-disc",
        "1",
      );

      // Re-open LP 1, play Side B, pause, manual flip works when paused
      await user.click(container.querySelector('[data-swatch-idx="0"]')!);
      const restoredPanel = await screen.findByTestId("disc-focus-panel");
      await user.click(within(restoredPanel).getByRole("button", { name: "Preview Noon" }));
      await waitFor(() => expect(flipper0).toHaveAttribute("data-disc-face", "back"), {
        timeout: 2000,
      });
      expect(stageDiscControls().getByRole("button", { name: "Flip to Side A" })).toBeDisabled();
      const noonAudio2 = MockAudio.instances[MockAudio.instances.length - 1];
      act(() => {
        noonAudio2.pause();
      });
      await waitFor(() =>
        expect(stageDiscControls().getByRole("button", { name: "Flip to Side A" })).toBeEnabled(),
      );
      await user.click(stageDiscControls().getByRole("button", { name: "Flip to Side A" }));
      expect(flipper0).toHaveAttribute("data-disc-face", "front");
      await user.click(stageDiscControls().getByRole("button", { name: "Flip to Side B" }));
      expect(flipper0).toHaveAttribute("data-disc-face", "back");

      // Natural ended on B1 while LP 1 IS foreground auto-advances to LP 2 (C1)
      act(() => {
        noonAudio2.play();
      });
      await waitFor(() => expect(disc0).toHaveAttribute("data-disc-spinning", "fast"));
      act(() => {
        noonAudio2.emit("ended");
      });
      await waitFor(() => expect(disc1).toHaveAttribute("data-disc-layer", "foreground"));
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      await waitFor(() => expect(disc1).toHaveAttribute("data-disc-spinning", "fast"), {
        timeout: 1500,
      });

      // Natural ended on final track (D1) while LP 2 IS foreground keeps LP 2 foreground (idle)
      await user.click(within(restoredPanel).getByRole("button", { name: "Preview Midnight" }));
      const midnightAudio = MockAudio.instances[MockAudio.instances.length - 1];
      expect(midnightAudio.src).toContain("/d1.m4a");
      expect(midnightAudio.paused).toBe(false);
      await waitFor(() => expect(flipper1).toHaveAttribute("data-disc-face", "back"), {
        timeout: 2000,
      });
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
      expect(disc1).toHaveAttribute("data-disc-layer", "foreground");
      expect(disc1).toHaveAttribute("data-disc-spinning", "fast");
      act(() => {
        midnightAudio.emit("ended");
      });
      await waitFor(() => expect(disc1).toHaveAttribute("data-disc-spinning", "idle"));
      expect(disc1).toHaveAttribute("data-disc-layer", "foreground");

      // Replay D1 and Put Disc Back -> tucks LP 2 into sleeve keeping playback alive, fast spin & back face, overview stays on LP 2
      await user.click(within(restoredPanel).getByRole("button", { name: "Preview Midnight" }));
      await waitFor(() => expect(disc1).toHaveAttribute("data-disc-spinning", "fast"));

      // Put Disc Back -> tucks LP 2 into sleeve keeping playback alive, fast spin & back face, overview stays on LP 2
      await user.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
      expect(midnightAudio.paused).toBe(false);
      expect(midnightAudio.src).toContain("/d1.m4a");
      expect(disc1).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc1).toHaveAttribute("data-disc-spinning", "fast");
      expect(flipper1).toHaveAttribute("data-disc-face", "back");
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(await screen.findByTestId("floating-vinyl-puck")).toHaveAttribute(
        "data-playing-disc",
        "1",
      );
      expect(
        screen.getAllByRole("button", { name: "Pause Midnight" }).every((btn) =>
          btn.getAttribute("aria-pressed") === "true",
        ),
      ).toBe(true);
      expect(screen.getByText("Midnight")).toBeInTheDocument();
      expect(screen.queryByText("Dawn")).not.toBeInTheDocument();
      const postBackSwitcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
      expect(postBackSwitcher.querySelector('[data-tracklist-lp="1"]')).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(within(postBackSwitcher).getByRole("button", { name: "All" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      // Playing Side A afterwards pulls LP 1 front cleanly
      await user.click(within(postBackSwitcher).getByRole("button", { name: "All" }));
      await user.click(screen.getByRole("button", { name: "Preview Dawn" }));
      const panelAgain = await screen.findByTestId("disc-focus-panel");
      expect(panelAgain).toHaveTextContent("LP 1 of 2");
      expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
      expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
      expect(disc1).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc1).toHaveAttribute("data-disc-spinning", "idle");
      expect(flipper0).toHaveAttribute("data-disc-face", "front");
      expect(flipper1).toHaveAttribute("data-disc-face", "front");
      expect(container.querySelector('[class*="backdrop-blur"]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("keeps Flip (disabled while playing) and Put disc back together in the stage controls for 1LP showcase releases on mobile", async () => {
    class MockAudio {
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      emit(evt: string) {
        if (evt === "ended") this.paused = true;
        for (const cb of this.listeners[evt] ?? []) cb();
      }
      play() {
        this.paused = false;
        this.emit("playing");
        return Promise.resolve();
      }
      pause() {
        if (!this.paused) {
          this.paused = true;
          this.emit("pause");
        }
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const singleLpData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      total_records: 1,
      total_discs: 1,
      items: [
        {
          ...MOCK_DATA.items[0],
          release_id: 401,
          title: "Single LP Showcase",
          formats: [{ name: "Vinyl", qty: "1", text: "Translucent Gold", descriptions: ["LP"] }],
          disc_count: 1,
          track_titles: ["Opening", "Finale"],
          tracklist: [
            {
              position: "A1",
              title: "Opening",
              duration: "3:05",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/show-a1.m4a",
            },
            {
              position: "B1",
              title: "Finale",
              duration: "4:02",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/show-b1.m4a",
            },
          ],
        },
      ],
    };

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    vi.stubGlobal("Audio", MockAudio);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => singleLpData,
    } as Response);

    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Single LP Showcase" }));
      expect(await screen.findByRole("heading", { name: "Single LP Showcase" })).toBeInTheDocument();
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).toBeNull();

      await user.click(screen.getByRole("button", { name: "Preview Opening" }));
      const mobileSheet = await screen.findByTestId("mobile-disc-tracklist-sheet");
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).not.toBeNull();
      expect(
        within(mobileSheet).queryByRole("group", { name: "Switch active disc" }),
      ).not.toBeInTheDocument();

      const flipBtn = stageDiscControls().getByRole("button", { name: "Flip to Side B" });
      expect(flipBtn).toBeDisabled();
      expect(flipBtn).toHaveTextContent("Flip to Side B");
      expect(
        within(mobileSheet).queryByRole("button", { name: /Flip to|Put disc back/i }),
      ).not.toBeInTheDocument();
      const putBackBtn = stageDiscControls().getByRole("button", { name: "Put disc back" });
      expect(flipBtn.parentElement).toBe(putBackBtn.parentElement);

      await user.click(within(mobileSheet).getByRole("button", { name: "Pause Opening" }));
      await waitFor(() => expect(flipBtn).toBeEnabled());

      await user.click(putBackBtn);
      expect(screen.queryByTestId("mobile-disc-tracklist-sheet")).not.toBeInTheDocument();
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("supports filter-aware Random Spin, Gatefold shuffle nav, and Share link copy with zero extra fetches", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    const user = userEvent.setup();
    if (!navigator.clipboard) {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async () => undefined },
      });
    }
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Filter down to Nier Automata only, then Random Spin must open 302
    const search = screen.getByPlaceholderText(/Search title/i);
    await user.type(search, "Weight of the World");
    await user.click(screen.getByRole("button", { name: "Random spin" }));
    expect(await screen.findByRole("heading", { name: "Nier Automata" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/release/302?q=Weight+of+the+World");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Copy Share link builds /release/302/ and transitions label to Copied
    const shareBtn = screen.getByRole("button", { name: "Copy share link" });
    expect(shareBtn).toHaveTextContent("Share");
    await user.click(shareBtn);
    await waitFor(() => expect(shareBtn).toHaveTextContent("Copied"));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/release/302/`);

    // Back, wait for close animation, clear filter, open 301, then Gatefold Random Spin jumps to 302 (only other record)
    await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Nier Automata" })).not.toBeInTheDocument(),
    );
    await user.clear(search);
    await user.click(await screen.findByRole("button", { name: "Clair Obscur OST" }));
    expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();

    const detailTopBar = screen.getByTestId("detail-top-bar-shell");
    await user.click(within(detailTopBar).getByRole("button", { name: "Random spin" }));
    expect(await screen.findByRole("heading", { name: "Nier Automata" })).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("links to the artist's official website only when the export lists one", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        ...MOCK_DATA,
        artist_websites: { "Keiichi Okabe": "https://monaca.jp/" },
      }),
    } as Response);
    const user = userEvent.setup();
    render(<ShowcaseApp />);
    await user.click(await screen.findByRole("button", { name: "Nier Automata" }));
    expect(await screen.findByRole("heading", { name: "Nier Automata" })).toBeInTheDocument();

    const link = screen.getByRole("link", { name: "Keiichi Okabe official website" });
    expect(link).toHaveAttribute("href", "https://monaca.jp/");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");

    await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Nier Automata" })).not.toBeInTheDocument(),
    );
    await user.click(await screen.findByRole("button", { name: "Clair Obscur OST" }));
    expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /official website/i })).not.toBeInTheDocument();
  });

  it("portals album backdrop into root detail-backdrop-slot, lifts immersive header, and syncs theme-color", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const user = userEvent.setup();
    render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

    const header = document.querySelector("header")!;
    const backdropSlot = screen.getByTestId("detail-backdrop-slot");
    expect(header).toHaveAttribute("data-immersive", "false");
    expect(backdropSlot).toBeEmptyDOMElement();

    // Helper assertions
    expect(DEFAULT_ROOM_THEME_COLOR).toBe("#171411");
    expect(buildReleaseThemeColor(null)).toBe("#221b14");
    expect(buildReleaseThemeColor(MOCK_DATA.items[0].cover_palette)).toBe("#492a36");
    expect(
      buildReleaseThemeColor({
        primary: "not-a-hex",
        secondary: "#000000",
        accent: "#d6a054",
        is_monochrome: false,
      }),
    ).toBe("#221b14");
    applyDocumentThemeColor("#171411");
    const themeMeta = document.querySelector('meta[name="theme-color"]')!;
    expect(themeMeta).toHaveAttribute("content", "#171411");
    expect(document.documentElement.style.backgroundColor).toBe("rgb(23, 20, 17)");
    expect(document.body.style.backgroundColor).toBe("rgb(23, 20, 17)");

    // Open release -> backdrop portaled into root slot outside overlay scroll, header immersive, theme-color synced
    await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
    expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();

    const heroGradient = screen.getByTestId("release-hero-gradient");
    const overlayScroll = screen.getByTestId("layout-overlay-scroll");
    expect(backdropSlot).toContainElement(heroGradient);
    expect(overlayScroll).not.toContainElement(heroGradient);
    expect(backdropSlot.querySelector(".detail-scrim")).not.toBeNull();
    expect(header).toHaveAttribute("data-immersive", "true");
    expect(themeMeta).toHaveAttribute("content", "#492a36");
    expect(document.documentElement.style.backgroundColor).toBe("rgb(73, 42, 54)");
    expect(document.body.style.backgroundColor).toBe("rgb(73, 42, 54)");

    // Close release -> header exits immersive mode and theme-color restores to room default
    await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
    await waitFor(() => {
      expect(header).toHaveAttribute("data-immersive", "false");
      expect(themeMeta).toHaveAttribute("content", "#171411");
    });
    expect(document.documentElement.style.backgroundColor).toBe("rgb(23, 20, 17)");
    expect(document.body.style.backgroundColor).toBe("rgb(23, 20, 17)");
    await waitFor(() => expect(backdropSlot).toBeEmptyDOMElement());
  });

  it("locks base and overlay scrolling while closing a release, then unlocks after close finishes", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    await user.click(await screen.findByRole("button", { name: "Clair Obscur OST" }));
    expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();

    const baseScroll = container.querySelector<HTMLElement>(".app-scroll:not([data-testid])")!;
    const overlayScroll = screen.getByTestId("layout-overlay-scroll");

    await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
    expect(baseScroll).toHaveClass("pointer-events-none", "touch-none");
    expect(overlayScroll).toHaveClass("pointer-events-none", "touch-none");

    await waitFor(() =>
      expect(screen.queryByTestId("layout-overlay-scroll")).not.toBeInTheDocument(),
    );
    expect(baseScroll).not.toHaveClass("pointer-events-none");
    expect(baseScroll).not.toHaveClass("touch-none");
  });

  it("persists playback into bottom-right FloatingVinylPuck across main screen and other albums, toggles pause/resume, and dismisses cleanly", async () => {
    class MockAudio {
      static instances: MockAudio[] = [];
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      constructor() {
        MockAudio.instances.push(this);
      }
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      emit(evt: string) {
        if (evt === "ended") this.paused = true;
        for (const cb of this.listeners[evt] ?? []) cb();
      }
      play() {
        this.paused = false;
        this.emit("playing");
        return Promise.resolve();
      }
      pause() {
        if (!this.paused) {
          this.paused = true;
          this.emit("pause");
        }
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    vi.stubGlobal("Audio", MockAudio);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

      // Open Album A and start playing LP 1 (Lumiere) -> persistent collapsed mini-player appears on the playing album
      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Preview Lumiere" }));
      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      const audio = MockAudio.instances[0];
      expect(audio.paused).toBe(false);
      const initialPuck = await screen.findByTestId("floating-vinyl-puck");
      expect(initialPuck).toHaveAttribute("data-expanded", "false");
      expect(initialPuck).toHaveAttribute("data-playing-release", "301");
      expect(initialPuck).toHaveAttribute("data-playing-disc", "0");

      // Close back to main screen -> audio keeps playing, same puck remains mounted with tuck badge (no dismiss ×)
      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
      );
      expect(audio.paused).toBe(false);
      const puck = await screen.findByTestId("floating-vinyl-puck");
      expect(puck).toHaveAttribute("data-playing-release", "301");
      expect(puck).toHaveAttribute("data-playing-disc", "0");
      expect(puck).toHaveAttribute("data-puck-state", "playing");
      expect(within(puck).queryByTestId("floating-puck-dismiss-btn")).not.toBeInTheDocument();
      expect(within(puck).getByTestId("floating-puck-tuck-btn")).toBeInTheDocument();

      // Open Album B -> Album B has NO NowPlayingBar, disc stays idle, and puck stays visible
      await user.click(screen.getByRole("button", { name: "Nier Automata" }));
      expect(await screen.findByRole("heading", { name: "Nier Automata" })).toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-sheet")).not.toBeInTheDocument();
      expect(audio.paused).toBe(false);
      expect(container.querySelector('[data-disc-idx="0"]')).toHaveAttribute(
        "data-disc-spinning",
        "idle",
      );
      const puckOnOtherAlbum = screen.getByTestId("floating-vinyl-puck");
      expect(puckOnOtherAlbum).toHaveAttribute("data-puck-state", "playing");

      // Expand puck -> play button pauses audio, resume button resumes audio
      await user.click(within(puckOnOtherAlbum).getByTestId("floating-puck-toggle-btn"));
      expect(puckOnOtherAlbum).toHaveAttribute("data-expanded", "true");
      expect(within(puckOnOtherAlbum).getByTestId("floating-puck-jump-btn")).toHaveAttribute(
        "aria-label",
        "Open Clair Obscur OST",
      );
      await user.click(within(puckOnOtherAlbum).getByTestId("floating-puck-play-btn"));
      await waitFor(() => expect(audio.paused).toBe(true));
      expect(puckOnOtherAlbum).toHaveAttribute("data-puck-state", "paused");
      expect(
        within(puckOnOtherAlbum).queryByTestId("floating-puck-dismiss-btn"),
      ).not.toBeInTheDocument();

      // Resume from expanded tray
      await user.click(within(puckOnOtherAlbum).getByTestId("floating-puck-play-btn"));
      await waitFor(() => expect(audio.paused).toBe(false));
      expect(puckOnOtherAlbum).toHaveAttribute("data-puck-state", "playing");

      // Pause again and click Tuck inside expanded tray -> half-tucks puck without stopping audio or rendering separate edge tab
      await user.click(within(puckOnOtherAlbum).getByTestId("floating-puck-play-btn"));
      await waitFor(() => expect(audio.paused).toBe(true));
      await user.click(within(puckOnOtherAlbum).getByTestId("floating-puck-tray-tuck-btn"));
      expect(puckOnOtherAlbum).toHaveAttribute("data-docked", "true");
      expect(puckOnOtherAlbum).toHaveAttribute("data-expanded", "false");
      expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();
      expect(within(puckOnOtherAlbum).getByTestId("floating-puck-peek-chevron")).toBeInTheDocument();
      expect(within(puckOnOtherAlbum).getByTestId("floating-puck-toggle-btn")).toHaveAttribute(
        "aria-label",
        "Show mini player",
      );
      expect(screen.getByTestId("back-to-top-btn")).toHaveAttribute("data-lifted", "true");

      // Restore from peeking half-disc -> keeps exact paused state without expanding tray
      await user.click(within(puckOnOtherAlbum).getByTestId("floating-puck-toggle-btn"));
      expect(puckOnOtherAlbum).toHaveAttribute("data-docked", "false");
      expect(puckOnOtherAlbum).toHaveAttribute("data-expanded", "false");
      expect(puckOnOtherAlbum).toHaveAttribute("data-puck-state", "paused");
      expect(audio.paused).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("counts each medium's units in the header of a mixed collection", async () => {
    const items = [
      {
        ...MOCK_DATA.items[0],
        release_id: 701,
        formats: [{ name: "Vinyl", qty: "2", text: null, descriptions: ["LP"] }],
        disc_count: 2,
      },
      {
        ...MOCK_DATA.items[1],
        release_id: 702,
        title: "Tape Edition",
        formats: [{ name: "Cassette", qty: "2", text: null, descriptions: ["Album"] }],
        disc_count: 2,
      },
      {
        ...MOCK_DATA.items[1],
        release_id: 703,
        title: "Optical Edition",
        formats: [{ name: "CD", qty: "1", text: null, descriptions: ["Album"] }],
        disc_count: 1,
      },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, total_records: 3, total_discs: 2, items }),
    } as Response);
    const user = userEvent.setup();
    render(<ShowcaseApp />);
    expect(await screen.findByText("3 Releases · 2 LPs · 2 Cassettes · 1 CD")).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText(/Search title/i), "definitely-no-match-zzz");
    expect(await screen.findByText("No matching releases")).toBeInTheDocument();
  });

  it("filters the shelf by media when the collection mixes vinyl and CDs", async () => {
    const items = [
      MOCK_DATA.items[0],
      {
        ...MOCK_DATA.items[1],
        title: "Nier Automata CD",
        formats: [{ name: "CD", qty: "2", text: null, descriptions: ["Album"] }],
      },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items }),
    } as Response);
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");
    const ids = () =>
      Array.from(container.querySelectorAll("[data-release-card]"), (el) =>
        el.getAttribute("data-release-card"),
      );

    await user.click(screen.getByRole("button", { name: "Filters" }));
    const media = screen.getByRole("button", { name: "Filter by media" });
    await user.click(media);
    const options = within(screen.getByRole("group", { name: "Media options" }));
    expect(
      options
        .getAllByRole("checkbox")
        .slice(1)
        .map((c) => c.getAttribute("aria-label")),
    ).toEqual(["Vinyl (1)", "CD (1)"]);
    await user.click(options.getByRole("checkbox", { name: "CD (1)" }));
    expect(ids()).toEqual(["302"]);
    expect(window.location.hash).toBe("#/?media=CD");
    expect(container.querySelector('.shelf-row[data-shelf-scale="cd-only"]')).not.toBeNull();
    await user.click(options.getByRole("checkbox", { name: "Vinyl (1)" }));
    expect(ids()).toEqual(["302", "301"]);
    expect(window.location.hash).toBe("#/?media=CD&media=Vinyl");
    expect(container.querySelector('[data-shelf-scale="cd-only"]')).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(ids()).toEqual(["302", "301"]);
    expect(window.location.hash).toBe("#/");
    expect(container.querySelector('[data-shelf-scale="cd-only"]')).toBeNull();

    act(() => {
      window.location.hash = "#/?media=CD";
      window.dispatchEvent(new Event("hashchange"));
    });
    await waitFor(() => expect(ids()).toEqual(["302"]));
    expect(media).toHaveTextContent("CD");
    expect(container.querySelector('.shelf-row[data-shelf-scale="cd-only"]')).not.toBeNull();
  });

  it("lists filters as Media, Format, Artist, Genre, Style, Franchise, Edition", async () => {
    const items = [
      MOCK_DATA.items[0],
      {
        ...MOCK_DATA.items[1],
        title: "Demo Compact Disc",
        formats: [{ name: "CD", qty: "1", text: null, descriptions: ["Album"] }],
      },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items }),
    } as Response);
    render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");

    const order = within(screen.getByRole("dialog", { name: "Filter collection" }))
      .getAllByLabelText(/^Filter by /)
      .map((el) => el.getAttribute("aria-label"));
    expect(order).toEqual(
      ["media", "format", "artist", "genre", "style", "franchise", "edition"].map(
        (name) => `Filter by ${name}`,
      ),
    );
  });

  it("keeps a CD-only artist shelf at CD scale while LPs share the grouped page", async () => {
    const cd = [{ name: "CD", qty: "1", text: null, descriptions: ["Album"] }];
    const items = [
      { ...MOCK_DATA.items[0], release_id: 1, title: "Tidal LP", artists: ["Harbor Lights"] },
      { ...MOCK_DATA.items[0], release_id: 2, title: "Tidal CD", artists: ["Harbor Lights"], formats: cd },
      { ...MOCK_DATA.items[0], release_id: 3, title: "Ebb CD", artists: ["Harbor Lights"], formats: cd },
      { ...MOCK_DATA.items[1], release_id: 4, title: "Kite CD", artists: ["Paper Comets"], formats: cd },
      { ...MOCK_DATA.items[1], release_id: 5, title: "Glide CD", artists: ["Paper Comets"], formats: cd },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items, total_records: items.length }),
    } as Response);
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    expect(screen.getByRole("heading", { name: "Paper Comets" })).toBeInTheDocument();
    expect(container.querySelector("[data-shelf-scale]")).toBeNull();

    act(() => {
      window.location.hash = "#/?group=artist&media=CD";
      window.dispatchEvent(new Event("hashchange"));
    });
    await waitFor(() => expect(container.querySelector('[data-release-card="1"]')).toBeNull());
    const rows = Array.from(container.querySelectorAll(".shelf-row"));
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.getAttribute("data-shelf-scale") === "cd-only")).toBe(true);
  });

  it("names the CD or DVD packed with the vinyl on the shelf card and in the hero caption", async () => {
    const bundle = {
      ...MOCK_DATA.items[1],
      title: "Bundle Edition",
      formats: [
        { name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP"] },
        { name: "CD", qty: "1", text: null, descriptions: ["Album"] },
      ],
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items: [bundle] }),
    } as Response);
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Bundle Edition");
    const caption = Array.from(container.querySelectorAll("[title]")).find(
      (el) => el.getAttribute("title") === "1LP + CD",
    );
    expect(caption?.textContent).toBe("1LP + CD");

    await user.click(screen.getByRole("button", { name: "Bundle Edition" }));
    const hero = await screen.findByTestId("release-hero-meta");
    expect(hero).toHaveTextContent("Single LP · 1 Vinyl + 1 CD");
  });

  it("shows a CD as an optical disc that flips between its label and play sides", async () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    const cd = {
      ...MOCK_DATA.items[1],
      title: "Nier Automata CD",
      formats: [{ name: "CD", qty: "1", text: null, descriptions: ["Album"] }],
      tracklist: [
        { position: "1", title: "Significance", duration: "3:12", type: "track" },
        { position: "2", title: "Weight of the World", duration: "5:40", type: "track" },
      ],
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items: [cd] }),
    } as Response);
    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      await user.click(await screen.findByRole("button", { name: "Nier Automata CD" }));
      expect(await screen.findByRole("heading", { name: "Nier Automata CD" })).toBeInTheDocument();
      expect(container.querySelector('[data-optical-face="label"]')).not.toBeNull();
      expect(container.querySelector('svg[data-finish="metallic"]')).toBeNull();

      await user.click(container.querySelector<HTMLButtonElement>('[data-swatch-idx="0"]')!);
      const panel = await screen.findByTestId("disc-focus-panel");
      expect(panel).not.toHaveTextContent(/Side [AB]/);
      await user.click(stageDiscControls().getByRole("button", { name: "Flip to Play Side" }));
      expect(stageDiscControls().getByRole("button", { name: "Flip to Label Side" })).toBeInTheDocument();
      await waitFor(() =>
        expect(container.querySelector('[data-optical-face="play"]')).not.toBeNull(),
      );
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("defaults to Recently Purchased (purchase_date desc) and switches to Title sort asc/desc", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

    const getOrderedReleaseIds = () =>
      Array.from(container.querySelectorAll<HTMLElement>("[data-release-card]")).map((el) =>
        el.getAttribute("data-release-card"),
      );

    // Default order: purchase_date DESC -> 302 (2026-08-20) before 301 (2026-02-10)
    expect(getOrderedReleaseIds()).toEqual(["302", "301"]);
    // Purchase dates remain strictly hidden from shelf captions
    expect(screen.queryByText(/2026-08-20|2026-02-10/)).not.toBeInTheDocument();

    // Default sort does not trigger an active filter count badge
    const filtersBtn = screen.getByRole("button", { name: "Filters" });
    expect(filtersBtn).not.toHaveTextContent("1");
    expect(within(filtersBtn).getByText("Filters")).toHaveClass("hidden", "sm:inline");
    expect(screen.getByRole("button", { name: "By Franchise" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "By Artist" })).toBeInTheDocument();

    const sortSelect = screen.getByLabelText("Sort by") as HTMLSelectElement;
    expect(sortSelect.closest('[role="dialog"]')).toBeNull();
    expect(sortSelect.value).toBe("purchase_date");
    expect(
      within(sortSelect)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Recently Purchased",
      "Title",
      "Artist",
      "Artist Last Name",
      "Release Year",
      "Disc Count",
    ]);

    await user.selectOptions(sortSelect, "title");
    expect(getOrderedReleaseIds()).toEqual(["301", "302"]);
    expect(filtersBtn).toHaveAccessibleName("Filters");

    await user.click(screen.getByRole("button", { name: /Sort by Title: A–Z/ }));
    expect(getOrderedReleaseIds()).toEqual(["302", "301"]);

    await user.click(filtersBtn);
    await user.click(screen.getByRole("button", { name: "Filter by genre" }));
    await user.click(screen.getByRole("checkbox", { name: "Stage & Screen" }));
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(sortSelect.value).toBe("title");
    expect(getOrderedReleaseIds()).toEqual(["302", "301"]);
    expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
  });

  it("lets friends pick several artists and styles at once", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();
    const shownIds = () =>
      Array.from(container.querySelectorAll<HTMLElement>("[data-release-card]"))
        .map((el) => el.getAttribute("data-release-card"))
        .sort();

    await user.click(screen.getByRole("button", { name: "Filters" }));
    const artistFilter = screen.getByRole("button", { name: "Filter by artist" });
    await user.click(artistFilter);
    await user.click(screen.getByRole("checkbox", { name: "Keiichi Okabe (1)" }));
    expect(shownIds()).toEqual(["302"]);
    await user.click(screen.getByRole("checkbox", { name: "Lorien Testard (1)" }));
    expect(shownIds()).toEqual(["301", "302"]);
    expect(artistFilter).toHaveTextContent("Keiichi Okabe +1");
    expect(screen.getByRole("button", { name: "Filters (1 active)" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/?artist=Keiichi+Okabe&artist=Lorien+Testard");

    await user.click(screen.getByRole("button", { name: "Filter by style" }));
    const soundtrack = screen.getByRole("checkbox", { name: "Soundtrack (1)" });
    await user.click(soundtrack);
    expect(soundtrack).toBeChecked();
    expect(shownIds()).toEqual(["302"]);
    await user.click(screen.getByRole("checkbox", { name: "Video Game Music (1)" }));
    expect(shownIds()).toEqual(["301", "302"]);
    expect(screen.getByRole("button", { name: "Filters (2 active)" })).toBeInTheDocument();

    await user.click(soundtrack);
    expect(soundtrack).not.toBeChecked();
    expect(shownIds()).toEqual(["301"]);

    // A shared link repeats the key for each value; older single-value links still work
    act(() => {
      window.location.hash = "#/?genre=Stage+%26+Screen&artist=Keiichi+Okabe&artist=Lorien+Testard";
      window.dispatchEvent(new Event("hashchange"));
    });
    await waitFor(() => expect(shownIds()).toEqual(["301", "302"]));
    expect(artistFilter).toHaveTextContent("Keiichi Okabe +1");
    expect(screen.getByRole("button", { name: "Filter by genre" })).toHaveTextContent(
      "Stage & Screen",
    );
  });

  it("restores artist order and direction on a return visit", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    const user = userEvent.setup();
    const first = render(<ShowcaseApp />);
    await user.selectOptions(await screen.findByLabelText("Sort by"), "artist");
    await user.click(screen.getByRole("button", { name: /Sort by Artist: A–Z/ }));
    first.unmount();

    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Nier Automata");
    expect(screen.getByLabelText("Sort by")).toHaveValue("artist");
    expect(container.querySelector("[data-release-card]")).toHaveAttribute("data-release-card", "301");
  });

  it("returns to the top of the shelf when the sort or grouping changes", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Nier Automata");
    const scrollEl = container.querySelector<HTMLElement>(".app-scroll:not([data-testid])")!;
    const scrollDown = () => {
      scrollEl.scrollTop = 600;
    };

    // Coming back from a release keeps the shelf where it was.
    scrollDown();
    await user.click(screen.getByRole("button", { name: "Nier Automata" }));
    expect(await screen.findByRole("heading", { name: "Nier Automata" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
    await waitFor(() =>
      expect(screen.queryByTestId("layout-overlay-scroll")).not.toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(scrollEl.scrollTop).toBe(600);

    await user.selectOptions(screen.getByLabelText("Sort by"), "title");
    expect(scrollEl.scrollTop).toBe(0);
    scrollDown();
    await user.click(screen.getByRole("button", { name: /Sort by Title: A–Z/ }));
    expect(scrollEl.scrollTop).toBe(0);
    scrollDown();
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    expect(scrollEl.scrollTop).toBe(0);
    scrollDown();
    await user.selectOptions(screen.getByLabelText("Sort artists by"), "artist");
    expect(scrollEl.scrollTop).toBe(0);
  });

  it("sorts artist groups by name or count independently of their records", async () => {
    const items = ["Muse", "The Beatles (2)", "Muse", "The Beatles (2)", "Muse"].map(
      (artist, i) => ({
        ...MOCK_DATA.items[0],
        release_id: i + 1,
        title: `Album ${i + 1}`,
        artists: [artist],
      }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items, total_records: items.length }),
    } as Response);
    const user = userEvent.setup();
    const { container, unmount } = render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");
    await user.click(screen.getByRole("button", { name: "By Artist" }));
    const headings = () =>
      Array.from(container.querySelectorAll(".shelf-group-header h2"), (h) => h.textContent);
    await waitFor(() => expect(headings()).toEqual(["The Beatles", "Muse"]));
    expect(screen.getByLabelText("Sort artists by")).toHaveValue("last_name");
    await user.selectOptions(screen.getByLabelText("Sort artists by"), "artist");
    await user.click(screen.getByRole("button", { name: /Sort artists by Name: A–Z/ }));
    expect(headings()).toEqual(["Muse", "The Beatles"]);
    await user.selectOptions(screen.getByLabelText("Sort artists by"), "count");
    expect(headings()).toEqual(["Muse", "The Beatles"]);
    await user.click(screen.getByRole("button", { name: /Record count: Most first/ }));
    expect(headings()).toEqual(["The Beatles", "Muse"]);
    await user.selectOptions(screen.getByLabelText("Sort records by"), "title");
    await user.click(screen.getByRole("button", { name: /Sort records by Title: A–Z/ }));
    expect(Array.from(container.querySelectorAll("[data-release-card]"), (el) =>
      el.getAttribute("data-release-card"),
    )).toEqual(["4", "2", "5", "3", "1"]);
    unmount();
    render(<ShowcaseApp />);
    await user.click(await screen.findByRole("button", { name: "By Artist" }));
    expect(screen.getByLabelText("Sort artists by")).toHaveValue("count");
    expect(screen.getByRole("button", { name: /Record count: Fewest first/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sort records by Title: Z–A/ })).toBeInTheDocument();
  });

  it("sorts artist shelves and records by last name, filing person-named bands under the surname", async () => {
    const artists = ["Dax Mercer Band", "Bo Drake", "The Dellwoods", "Bea Ellery"];
    const items = artists.flatMap((artist, i) =>
      [1, 2].map((n) => ({
        ...MOCK_DATA.items[0],
        release_id: i * 10 + n,
        title: `${artist} ${n}`,
        artists: [artist],
      })),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items, total_records: items.length }),
    } as Response);
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");

    await user.selectOptions(screen.getByLabelText("Sort by"), "artist_last_name");
    expect(
      Array.from(container.querySelectorAll("[data-release-card]"), (el) =>
        el.getAttribute("data-release-card"),
      ),
    ).toEqual(["21", "22", "11", "12", "31", "32", "1", "2"]);

    await user.click(screen.getByRole("button", { name: "By Artist" }));
    const headings = () =>
      Array.from(container.querySelectorAll(".shelf-group-header h2"), (h) => h.textContent);
    await waitFor(() =>
      expect(headings()).toEqual(["The Dellwoods", "Bo Drake", "Bea Ellery", "Dax Mercer Band"]),
    );
    expect(screen.getByLabelText("Sort artists by")).toHaveValue("last_name");
    await user.selectOptions(screen.getByLabelText("Sort artists by"), "artist");
    expect(headings()).toEqual(["Bea Ellery", "Bo Drake", "Dax Mercer Band", "The Dellwoods"]);
  });

  it("gives every franchise its own shelf, while artist grouping still folds 1-record artists", async () => {
    const items = [
      { ...MOCK_DATA.items[0], release_id: 1, title: "E33 Vol. 1", artists: ["Lorien Testard"] },
      { ...MOCK_DATA.items[0], release_id: 2, title: "E33 Vol. 2", artists: ["Lorien Testard"] },
      { ...MOCK_DATA.items[1], release_id: 3, title: "Nier Automata", artists: ["Keiichi Okabe"] },
      { ...MOCK_DATA.items[1], release_id: 4, title: "Loose LP", artists: ["Solo Act"], series: null },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items, total_records: items.length }),
    } as Response);
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");
    const headings = () =>
      Array.from(container.querySelectorAll(".shelf-group-header h2"), (h) => h.textContent);

    await user.click(screen.getByRole("button", { name: "By Franchise" }));
    expect(headings()).toEqual(["Expedition 33", "NieR"]);
    expect(screen.getByText("Standalone / Untagged (1)")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Include 1-Record/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "By Artist" }));
    expect(headings()).toEqual(["Lorien Testard"]);
    expect(screen.getByText("1-Record & Various Artists (2)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Include 1-Record (2)" }));
    expect(headings()).toEqual(["Solo Act", "Keiichi Okabe", "Lorien Testard"]);
    expect(screen.queryByText(/1-Record & Various Artists/)).not.toBeInTheDocument();
    expect(window.location.hash).toBe("#/?group=artist&singles=show");

    await user.click(screen.getByRole("button", { name: "2+ Records Only" }));
    expect(headings()).toEqual(["Lorien Testard"]);
    await user.click(screen.getByRole("button", { name: "Give each artist a shelf" }));
    expect(headings()).toEqual(["Solo Act", "Keiichi Okabe", "Lorien Testard"]);
    expect(screen.queryByRole("button", { name: "Give each artist a shelf" })).not.toBeInTheDocument();
  });

  it("opens a shared link with its sort and layout without replacing the visitor's saved sort", async () => {
    const savedSort = '{"sortBy":"title","sortDir":"asc"}';
    window.localStorage.setItem("vinyl-archive:showcase-sort:v1", savedSort);
    window.location.hash = "#/?sort=year&dir=asc&view=list";
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");
    expect(screen.getByLabelText("Sort by")).toHaveValue("year");
    expect(
      Array.from(container.querySelectorAll("tr[data-release-card]"), (el) =>
        el.getAttribute("data-release-card"),
      ),
    ).toEqual(["302", "301"]);
    expect(window.location.hash).toBe("#/?sort=year&dir=asc&view=list");
    expect(window.localStorage.getItem("vinyl-archive:showcase-sort:v1")).toBe(savedSort);
  });

  it("keeps grouping, search and filters in the link and follows a pasted link", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");
    const headings = () =>
      Array.from(container.querySelectorAll(".shelf-group-header h2"), (h) => h.textContent);

    await user.click(screen.getByRole("button", { name: "By Franchise" }));
    await user.type(screen.getByPlaceholderText(/Search title/i), "nier");
    expect(window.location.hash).toBe("#/?group=franchise&q=nier");
    expect(headings()).toEqual(["NieR"]);

    act(() => {
      window.location.hash = "#/?view=list&artist=Lorien+Testard";
      window.dispatchEvent(new Event("hashchange"));
    });
    await waitFor(() =>
      expect(
        Array.from(container.querySelectorAll("tr[data-release-card]"), (el) =>
          el.getAttribute("data-release-card"),
        ),
      ).toEqual(["301"]),
    );
    expect(headings()).toEqual([]);
    expect(screen.getByPlaceholderText(/Search title/i)).toHaveValue("");
    expect(window.location.hash).toBe("#/?view=list&artist=Lorien+Testard");
  });

  it("shows a cassette as its sleeve and tracklist, with no disc to pull out", async () => {
    const tape = {
      ...MOCK_DATA.items[0],
      formats: [{ name: "Cassette", qty: "2", text: "", descriptions: ["Album"] }],
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...MOCK_DATA, items: [tape, MOCK_DATA.items[1]] }),
    } as Response);
    window.location.hash = "#/release/301";
    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Clair Obscur OST" }),
    ).toBeInTheDocument();

    expect(container.querySelector("[data-disc-idx]")).toBeNull();
    expect(container.querySelector("[data-swatch-idx]")).toBeNull();
    expect(screen.queryByTestId("stage-swatch-controls")).not.toBeInTheDocument();
    expect(screen.queryByText(/Click or drag/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Preview Lumiere" }).length).toBeGreaterThan(0);

    const switcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
    await user.click(within(switcher).getByRole("button", { name: "Cassette 2" }));
    expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mobile-disc-tracklist-sheet")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: "Preview Lumiere" })).toHaveLength(0);
    expect(screen.getByText("Canvas")).toBeInTheDocument();
    expect(screen.queryByText(/^Cassette 2 ·/)).not.toBeInTheDocument();
  });

  it("restores view and grouping after a remount without calling /api/", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    const user = userEvent.setup();
    const { unmount } = render(<ShowcaseApp />);
    await user.click(await screen.findByRole("button", { name: "Table view" }));
    await user.click(screen.getByRole("button", { name: "By Franchise" }));
    unmount();
    window.location.hash = "";
    window.sessionStorage.clear();

    render(<ShowcaseApp />);
    await screen.findByText("Friends Vinyl Shelf");
    expect(window.localStorage.getItem("vinyl-archive:showcase-view-mode:v1")).toBe("table");
    expect(screen.getAllByRole("table").length).toBeGreaterThan(0);
    expect(document.querySelectorAll(".shelf-group-header")).toHaveLength(2);
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/api/"))).toBe(false);
  });

  it("ignores stale sort options and still sorts when storage is full", async () => {
    window.localStorage.setItem("vinyl-archive:showcase-sort:v1", '{"sortBy":"old","sortDir":"asc"}');
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    const user = userEvent.setup();
    render(<ShowcaseApp />);
    expect(await screen.findByLabelText("Sort by")).toHaveValue("purchase_date");
    await user.selectOptions(screen.getByLabelText("Sort by"), "artist");
    expect(screen.getByLabelText("Sort by")).toHaveValue("artist");
  });

  it("keeps FloatingVinylPuck persistent across Collection and playing album with smart Jump, Next across discs, and no re-focus after Put Disc Back", async () => {
    class MockAudio {
      static instances: MockAudio[] = [];
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      constructor() {
        MockAudio.instances.push(this);
      }
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      emit(evt: string) {
        if (evt === "ended") this.paused = true;
        for (const cb of this.listeners[evt] ?? []) cb();
      }
      play() {
        this.paused = false;
        this.emit("playing");
        return Promise.resolve();
      }
      pause() {
        if (!this.paused) {
          this.paused = true;
          this.emit("pause");
        }
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const originalInnerWidth = window.innerWidth;
    const originalAnimate = Element.prototype.animate;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    vi.stubGlobal("Audio", MockAudio);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const animFinishers: Array<() => void> = [];
    Element.prototype.animate = vi.fn(() => {
      let cb: (() => void) | null = null;
      const anim = {
        cancel: vi.fn(),
        finished: Promise.resolve(),
        set onfinish(fn: (() => void) | null) {
          cb = fn;
          if (fn) animFinishers.push(fn);
        },
        get onfinish() {
          return cb;
        },
      };
      return anim as unknown as Animation;
    }) as unknown as typeof Element.prototype.animate;

    const user = userEvent.setup();
    try {
      render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

      // Open Album A and start playing LP 1
      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Preview Lumiere" }));
      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();

      // Puck is visible on playing album; expand it -> Jump is hidden while LP 1 is focused
      const puck = await screen.findByTestId("floating-vinyl-puck");
      expect(puck).toHaveAttribute("data-expanded", "false");
      await user.click(within(puck).getByTestId("floating-puck-toggle-btn"));
      expect(puck).toHaveAttribute("data-expanded", "true");
      expect(within(puck).queryByTestId("floating-puck-jump-btn")).not.toBeInTheDocument();

      // Close back to Collection -> same puck remains mounted and Jump appears
      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
      );
      expect(screen.getByTestId("floating-vinyl-puck")).toHaveAttribute("data-state", "open");
      const jumpFromCollection = within(puck).getByTestId("floating-puck-jump-btn");
      expect(jumpFromCollection).toHaveAttribute("aria-label", "Open Clair Obscur OST");

      // Click Jump from Collection -> opens playing album and auto-focuses LP 1, hiding Jump again
      await user.click(jumpFromCollection);
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();

      const focusPanel = await screen.findByTestId("disc-focus-panel", undefined, {
        timeout: 2000,
      });
      expect(focusPanel).toHaveTextContent("LP 1 of 2");
      expect(focusPanel).toHaveTextContent("Side A");
      expect(focusPanel).toHaveTextContent("Lumiere");
      expect(document.querySelector('[data-disc-idx="0"]')).toHaveClass("is-focused");
      act(() => {
        for (const finish of animFinishers.splice(0)) finish();
      });
      expect(document.querySelector('[data-disc-idx="0"]')).toHaveClass("is-front", "is-focused");
      await waitFor(() =>
        expect(within(puck).queryByTestId("floating-puck-jump-btn")).not.toBeInTheDocument(),
      );

      // Put Disc Back reveals Jump button without re-triggering auto-focus; zero NowPlayingBar
      await user.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      await waitFor(() =>
        expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument(),
      );
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      await waitFor(() =>
        expect(within(puck).getByTestId("floating-puck-jump-btn")).toHaveAttribute(
          "aria-label",
          "Focus playing LP",
        ),
      );

      await act(async () => {
        await new Promise((r) => window.setTimeout(r, 900));
      });
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();

      // Clicking Jump inside expanded pill re-focuses LP 1 and hides Jump
      await user.click(within(puck).getByTestId("floating-puck-jump-btn"));
      expect(await screen.findByTestId("disc-focus-panel")).toHaveTextContent("LP 1 of 2");
      await waitFor(() =>
        expect(within(puck).queryByTestId("floating-puck-jump-btn")).not.toBeInTheDocument(),
      );

      // Tuck inside expanded pill half-tucks real spinning disc with peek chevron
      await user.click(within(puck).getByTestId("floating-puck-tray-tuck-btn"));
      expect(puck).toHaveAttribute("data-docked", "true");
      expect(puck).toHaveAttribute("data-puck-state", "playing");
      expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();
      expect(within(puck).getByTestId("floating-puck-peek-chevron")).toBeInTheDocument();
      expect(within(puck).getByTestId("floating-puck-toggle-btn")).toHaveAttribute(
        "data-docked",
        "true",
      );

      // Restore keeps audio playing
      await user.click(within(puck).getByTestId("floating-puck-toggle-btn"));
      expect(puck).toHaveAttribute("data-docked", "false");
      expect(puck).toHaveAttribute("data-expanded", "false");
      expect(puck).toHaveAttribute("data-puck-state", "playing");

      const realErrors = consoleErrorSpy.mock.calls.filter(
        (args) => !String(args[0] ?? "").includes("HTMLCanvasElement.prototype.getContext"),
      );
      expect(realErrors).toEqual([]);
    } finally {
      Element.prototype.animate = originalAnimate;
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("auto-focuses Side B face when returning to an album playing a Side B track", async () => {
    class MockAudio {
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      emit(evt: string) {
        if (evt === "ended") this.paused = true;
        for (const cb of this.listeners[evt] ?? []) cb();
      }
      play() {
        this.paused = false;
        this.emit("playing");
        return Promise.resolve();
      }
      pause() {
        if (!this.paused) {
          this.paused = true;
          this.emit("pause");
        }
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const sideBData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      items: [
        {
          ...MOCK_DATA.items[0],
          track_titles: ["Lumiere", "Nocturne", "Canvas"],
          tracklist: [
            { position: "A1", title: "Lumiere", duration: "3:45", type: "track" },
            {
              position: "B1",
              title: "Nocturne",
              duration: "3:20",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/nocturne.m4a",
            },
            { position: "C1", title: "Canvas", duration: "4:12", type: "track" },
          ],
        },
        MOCK_DATA.items[1],
      ],
    };

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    vi.stubGlobal("Audio", MockAudio);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => sideBData,
    } as Response);

    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Preview Nocturne" }));
      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
      );
      expect(await screen.findByTestId("floating-vinyl-puck")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();

      const focusPanel = await screen.findByTestId("disc-focus-panel", undefined, {
        timeout: 2000,
      });
      expect(focusPanel).toHaveTextContent("LP 1 of 2");
      expect(focusPanel).toHaveTextContent("Side B");
      expect(focusPanel).toHaveTextContent("Nocturne");
      expect(
        container.querySelector('[data-disc-idx="0"] .vinyl-disc-flipper'),
      ).toHaveAttribute("data-disc-face", "back");
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("cancels pending auto-focus when the user manually selects another disc on entry", async () => {
    class MockAudio {
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      emit(evt: string) {
        if (evt === "ended") this.paused = true;
        for (const cb of this.listeners[evt] ?? []) cb();
      }
      play() {
        this.paused = false;
        this.emit("playing");
        return Promise.resolve();
      }
      pause() {
        if (!this.paused) {
          this.paused = true;
          this.emit("pause");
        }
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    vi.stubGlobal("Audio", MockAudio);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Preview Lumiere" }));
      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
      );
      expect(await screen.findByTestId("floating-vinyl-puck")).toBeInTheDocument();

      // Re-enter and immediately select LP 2 manually before auto-focus fires
      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      const lp2Swatch = container.querySelector<HTMLButtonElement>('[data-swatch-idx="1"]');
      expect(lp2Swatch).not.toBeNull();
      await user.click(lp2Swatch!);

      const focusPanel = await screen.findByTestId("disc-focus-panel");
      expect(focusPanel).toHaveTextContent("LP 2 of 2");
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(screen.getByTestId("floating-vinyl-puck")).toHaveTextContent("A1 · Lumiere");

      // Wait past auto-focus delay: LP 2 must remain focused (no snap back to LP 1)
      await act(async () => {
        await new Promise((r) => window.setTimeout(r, 900));
      });
      expect(screen.getByTestId("disc-focus-panel")).toHaveTextContent("LP 2 of 2");
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(screen.getByTestId("floating-vinyl-puck")).toHaveTextContent("A1 · Lumiere");
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("auto-advances across LP 1 -> LP 2 via FloatingVinylPuck on Collection page and dismisses after the last track ends", async () => {
    class MockAudio {
      static instances: MockAudio[] = [];
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      constructor() {
        MockAudio.instances.push(this);
      }
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      emit(evt: string) {
        if (evt === "ended") this.paused = true;
        for (const cb of this.listeners[evt] ?? []) cb();
      }
      play() {
        this.paused = false;
        this.emit("playing");
        return Promise.resolve();
      }
      pause() {
        if (!this.paused) {
          this.paused = true;
          this.emit("pause");
        }
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const autoAdvanceData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      items: [
        {
          ...MOCK_DATA.items[0],
          track_titles: ["Lumiere", "Silent Interlude", "Canvas"],
          tracklist: [
            {
              position: "A1",
              title: "Lumiere",
              duration: "3:45",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/lumiere.m4a",
            },
            {
              position: "B1",
              title: "Silent Interlude",
              duration: "1:20",
              type: "track",
            },
            {
              position: "C1",
              title: "Canvas",
              duration: "4:12",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/canvas.m4a",
            },
          ],
        },
        MOCK_DATA.items[1],
      ],
    };

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    vi.stubGlobal("Audio", MockAudio);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => autoAdvanceData,
    } as Response);

    const user = userEvent.setup();
    try {
      render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
      expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Preview Lumiere" }));
      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();

      // Return to Collection -> FloatingVinylPuck shows LP 1 (Lumiere)
      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
      );
      const puck = await screen.findByTestId("floating-vinyl-puck");
      expect(puck).toHaveAttribute("data-playing-disc", "0");
      expect(puck).toHaveTextContent("A1 · Lumiere");
      await user.click(within(puck).getByTestId("floating-puck-toggle-btn"));
      expect(puck).toHaveAttribute("data-expanded", "true");
      expect(within(puck).getByTestId("floating-puck-next-btn")).toBeEnabled();

      // Clicking Next skips Silent Interlude (B1) and crossfades immediately to LP 2 (Canvas)
      await user.click(within(puck).getByTestId("floating-puck-next-btn"));
      expect(MockAudio.instances).toHaveLength(2);
      const nextAudio = MockAudio.instances[1];
      expect(nextAudio.src).toContain("/canvas.m4a");
      expect(await screen.findByTestId("floating-vinyl-puck")).toHaveAttribute(
        "data-playing-disc",
        "1",
      );
      expect(screen.getByTestId("floating-vinyl-puck")).toHaveTextContent("C1 · Canvas");
      expect(within(screen.getByTestId("floating-vinyl-puck")).getByTestId("floating-puck-next-btn")).toBeDisabled();

      // End final track C1 -> puck exits cleanly
      act(() => {
        nextAudio.emit("ended");
      });
      await waitFor(() =>
        expect(screen.queryByTestId("floating-vinyl-puck")).not.toBeInTheDocument(),
      );
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("renders live liquid canvas on the focused showcase title vinyl for liquid pressings", async () => {
    const liquidData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      items: [
        {
          ...MOCK_DATA.items[0],
          release_id: 942,
          title: "Liquid Showcase 2LP",
          formats: [
            {
              name: "Vinyl",
              qty: "2",
              text: "Magenta Transparent, Blue Liquid Filled",
              descriptions: ["LP"],
            },
          ],
        },
        MOCK_DATA.items[1],
      ],
    };
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => liquidData,
    } as Response);
    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Liquid Showcase 2LP" }));
      expect(await screen.findByRole("heading", { name: "Liquid Showcase 2LP" })).toBeInTheDocument();
      await user.click(container.querySelector<HTMLButtonElement>('[data-swatch-idx="0"]')!);
      const focusPanel = await screen.findByTestId("disc-focus-panel");
      const titleCanvas = focusPanel.querySelector<HTMLCanvasElement>(".vinyl-liquid-canvas");
      expect(titleCanvas).not.toBeNull();
      expect(titleCanvas?.getAttribute("width")).toBe("144");
      expect(titleCanvas?.getAttribute("height")).toBe("144");
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("collapses and expands mobile search inline while preserving active query state", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const user = userEvent.setup();
    render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

    const searchBox = screen.getByTestId("collection-search-box");
    const searchToggle = screen.getByRole("button", { name: "Search collection" });
    const searchInput = screen.getByPlaceholderText(/Search title/i);

    // Default collapsed on mobile (CSS hidden sm:flex), desktop stays flex
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    expect(searchToggle).toHaveClass("sm:hidden");

    // Open mobile search
    await user.click(searchToggle);
    expect(searchBox).toHaveClass("flex");
    expect(searchBox).not.toHaveClass("hidden");

    // Close search when empty via Close search button
    await user.click(screen.getByRole("button", { name: "Close search" }));
    expect(searchBox).toHaveClass("hidden", "sm:flex");

    // Re-open, type a query, and close -> preserves query & updates toggle label/filter
    await user.click(screen.getByRole("button", { name: "Search collection" }));
    await user.type(searchInput, "Nier");
    expect(screen.getByRole("button", { name: "Nier Automata" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clair Obscur OST" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close search" }));
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    const activeToggle = screen.getByRole("button", { name: "Search (active: Nier)" });
    expect(activeToggle).toHaveClass("text-[#d6a054]");
    expect(screen.getByRole("button", { name: "Nier Automata" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clair Obscur OST" })).not.toBeInTheDocument();

    // Re-open via toggle, press Escape -> closes while keeping query active
    await user.click(activeToggle);
    expect(searchBox).not.toHaveClass("hidden");
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    expect(screen.getByRole("button", { name: "Search (active: Nier)" })).toBeInTheDocument();

    // Re-open, clear search via Clear search button, then Escape -> clears active state
    await user.click(screen.getByRole("button", { name: "Search (active: Nier)" }));
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(searchInput).toHaveValue("");
    expect(screen.getByRole("button", { name: "Clair Obscur OST" })).toBeInTheDocument();
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(searchBox).toHaveClass("hidden", "sm:flex");
    expect(screen.getByRole("button", { name: "Search collection" })).toBeInTheDocument();

    // Keyboard shortcut "/" opens mobile search
    fireEvent.keyDown(window, { key: "/" });
    expect(searchBox).toHaveClass("flex");
    expect(searchBox).not.toHaveClass("hidden");
  });

  it("shows cleaned artist names in showcase shelf captions", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);

    const { container } = render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

    const captions = Object.fromEntries(
      Array.from(container.querySelectorAll(".shelf-caption-btn"), (btn) => [
        btn.firstElementChild?.textContent,
        btn.querySelector("[data-shelf-artist]")?.textContent,
      ]),
    );
    expect(captions).toEqual({
      [MOCK_DATA.items[0].title]: "Lorien Testard",
      [MOCK_DATA.items[1].title]: "Keiichi Okabe",
    });
  });

  it("displays read-only numbered edition stamps in shelf captions, table, and detail hero and filters by edition", async () => {
    const editionData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      items: [
        {
          ...MOCK_DATA.items[0],
          formats: [{ name: "Vinyl", qty: "2", text: "Pink Galaxy", descriptions: ["LP", "Numbered"] }],
          edition: { edition_number: "0042", edition_total: 1000 },
        },
        {
          ...MOCK_DATA.items[1],
          edition: null,
        },
      ],
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => editionData,
    } as Response);

    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

    // Sleeve frame stays clean; compact brass stamp renders inside shelf caption
    expect(container.querySelector(".sleeve-frame [data-edition-badge]")).toBeNull();
    expect(container.querySelector(".shelf-captions [data-edition-badge]")).toHaveTextContent(
      "#0042/1000",
    );

    // Filter by edition
    const editionSelect = screen.getByLabelText("Filter by edition");
    await user.selectOptions(editionSelect, "TRACKED");
    expect(screen.getByRole("button", { name: "Clair Obscur OST" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nier Automata" })).not.toBeInTheDocument();

    // Search by copy number
    await user.selectOptions(editionSelect, "ALL");
    const searchInput = screen.getByPlaceholderText(/Search title/i);
    await user.type(searchInput, "0042");
    expect(screen.getByRole("button", { name: "Clair Obscur OST" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nier Automata" })).not.toBeInTheDocument();

    // Table view shows full edition stamp
    await user.clear(searchInput);
    await user.click(screen.getByRole("button", { name: "Table view" }));
    const row = screen.getByText("Clair Obscur OST").closest("tr")!;
    expect(row.querySelector("[data-edition-badge]")).toHaveTextContent("#0042 / 1000");

    // Detail hero shows read-only Edition stamp without any edit buttons or extra fetches
    await user.click(screen.getByText("Clair Obscur OST"));
    expect(await screen.findByTestId("release-edition-badge")).toHaveTextContent(
      "Edition#0042 / 1000",
    );
    expect(screen.queryByRole("button", { name: /Save Edition/i })).not.toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("supports Shelf / Collector DNA tabs, #/dna & #/stats/dna deep links, static thumbnails, and price-free breakdowns", async () => {
    const dnaData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      items: [
        {
          ...MOCK_DATA.items[0],
          cover_image: "./covers/301.jpg?v=1",
          thumb: "./covers/301.jpg?v=1",
          cover_thumb_512: "./covers/thumbs/301_w512.jpg?v=1",
          cover_thumb_160: "./covers/thumbs/301_w160.jpg?v=1",
          cover_palette: {
            primary: "#5a3242",
            secondary: "#211924",
            accent: "#d6a054",
            is_monochrome: false,
            raw_primary: "#9b2c5a",
            raw_secondary: "#2a1628",
            raw_accent: "#f4a261",
          },
          edition: { edition_number: "0012", edition_total: 500 },
        },
        {
          ...MOCK_DATA.items[1],
          cover_image: "./covers/302.jpg?v=2",
          thumb: "./covers/302.jpg?v=2",
          cover_thumb_512: "./covers/thumbs/302_w512.jpg?v=2",
          cover_thumb_160: "./covers/thumbs/302_w160.jpg?v=2",
        },
      ],
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => dnaData,
    } as Response);

    const user = userEvent.setup();
    const { container } = render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

    // Shelf cards use cover_thumb_512
    const shelfCard301 = container.querySelector('[data-release-card="301"] img');
    expect(shelfCard301).toHaveAttribute("src", "./covers/thumbs/301_w512.jpg?v=1");

    // Table rows use cover_thumb_160
    await user.click(screen.getByRole("button", { name: "Table view" }));
    const tableRow301 = container.querySelector('tr[data-release-card="301"] img');
    expect(tableRow301).toHaveAttribute("src", "./covers/thumbs/301_w160.jpg?v=1");

    // Switch to Collector DNA tab -> hash becomes #/dna and keeps the shelf view, zero extra fetches
    const primaryNav = screen.getByRole("navigation", { name: "Primary" });
    const dnaTab = within(primaryNav).getByRole("button", { name: "Collector DNA" });
    const shelfTab = within(primaryNav).getByRole("button", { name: "Shelf" });
    expect(shelfTab).toHaveAttribute("aria-current", "page");

    await user.click(dnaTab);
    expect(window.location.hash).toBe("#/dna?view=list");
    expect(dnaTab).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("heading", { name: "RGB Color Wheel" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Pressing Crate" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Pressing & Variant Breakdowns" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Vinyl Finish Mix")).toBeInTheDocument();
    expect(screen.getByText("Disc Configurations")).toBeInTheDocument();
    expect(screen.getByText("Collector Traits")).toBeInTheDocument();
    expect(screen.getByText("Numbered")).toBeInTheDocument();
    expect(screen.queryByText(/spend_usd|value_usd|\$\d/i)).not.toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Wheel hub image uses cover_thumb_160
    const wheelImages = Array.from(container.querySelectorAll("svg image")).map((el) =>
      el.getAttribute("href"),
    );
    expect(wheelImages.some((src) => src?.includes("./covers/thumbs/301_w160.jpg?v=1"))).toBe(true);

    // Open release from Collector DNA -> Back returns to #/dna
    await user.click(screen.getByRole("button", { name: /^Open$/i }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Clair Obscur OST" }),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe("#/release/301?view=list");
    await user.click(screen.getByRole("button", { name: /Back to Collector DNA/i }));
    await waitFor(() =>
      expect(screen.queryByTestId("layout-overlay-scroll")).not.toBeInTheDocument(),
    );
    expect(window.location.hash).toBe("#/dna?view=list");
    expect(dnaTab).toHaveAttribute("aria-current", "page");

    // Clicking Franchise link inside release detail opened from #/dna switches back to Shelf (#/)
    await user.click(screen.getByRole("button", { name: /^Open$/i }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Clair Obscur OST" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Expedition 33/i }));
    await waitFor(() => expect(window.location.hash).toBe("#/?view=list&franchise=Expedition+33"));
    expect(shelfTab).toHaveAttribute("aria-current", "page");

    // Hash deep-link alias #/stats/dna activates Collector DNA tab
    act(() => {
      window.location.hash = "#/stats/dna";
      window.dispatchEvent(new Event("hashchange"));
    });
    expect(await screen.findByRole("heading", { name: "RGB Color Wheel" })).toBeInTheDocument();
    expect(dnaTab).toHaveAttribute("aria-current", "page");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[class*="backdrop-blur"]')).toBeNull();
  });

  it("partitions a 2xCD showcase release with inline pills, clean focused header, and synced playback", async () => {
    const playSpy = vi.fn(() => Promise.resolve());
    class MockAudio {
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      removeEventListener(evt: string, cb: () => void) {
        const list = this.listeners[evt];
        if (!list) return;
        this.listeners[evt] = list.filter((fn) => fn !== cb);
      }
      play() {
        this.paused = false;
        for (const cb of this.listeners.playing ?? []) cb();
        return playSpy();
      }
      pause() {
        this.paused = true;
        for (const cb of this.listeners.pause ?? []) cb();
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }
    vi.stubGlobal("Audio", MockAudio);

    const cdData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      total_records: 1,
      total_discs: 2,
      items: [
        {
          release_id: 401,
          title: "Prism Sessions (Deluxe)",
          artists: ["Sora Ensemble"],
          year: 2026,
          genres: ["Electronic"],
          styles: ["Ambient"],
          labels: [{ name: "Northstar", catno: "NSCD-02" }],
          formats: [{ name: "CD", qty: "2", text: "Double Jewel Case", descriptions: ["Album"] }],
          cover_image: "https://example.invalid/401.jpg",
          thumb: "https://example.invalid/401.jpg",
          cover_palette: {
            primary: "#2a4559",
            secondary: "#121b24",
            accent: "#84c7e8",
            is_monochrome: false,
          },
          series: null,
          pressing_override: null,
          track_titles: ["Dawn", "Glass", "Midnight", "Horizon"],
          tracklist: [
            { position: "1-1", title: "Dawn", duration: "3:10", type: "track" },
            { position: "1-2", title: "Glass", duration: "4:05", type: "track" },
            {
              position: "2-1",
              title: "Midnight",
              duration: "3:42",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/midnight.m4a",
            },
            { position: "2-2", title: "Horizon", duration: "4:28", type: "track" },
          ],
          videos: [],
          disc_count: 2,
        },
      ],
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => cdData,
    } as Response);

    const user = userEvent.setup();
    try {
      const { container } = render(<ShowcaseApp />);
      expect(await screen.findByText("Prism Sessions (Deluxe)")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Prism Sessions (Deluxe)" }));
      expect(await screen.findByRole("heading", { name: "Prism Sessions (Deluxe)" })).toBeInTheDocument();

      const inlineSwitcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
      expect(within(inlineSwitcher).getByRole("button", { name: "CD 1" })).toBeInTheDocument();
      expect(within(inlineSwitcher).getByRole("button", { name: "CD 2" })).toBeInTheDocument();
      expect(within(inlineSwitcher).getByRole("button", { name: "All" })).toBeInTheDocument();

      // Click CD 2 -> filters strictly to CD 2 tracks with clean header (no "Side CD 2")
      await user.click(within(inlineSwitcher).getByRole("button", { name: "CD 2" }));
      const focusPanel = await screen.findByTestId("disc-focus-panel");
      expect(focusPanel).toHaveTextContent("CD 2 of 2");
      expect(focusPanel).not.toHaveTextContent("Side CD 2");
      expect(within(focusPanel).getByText("Midnight")).toBeInTheDocument();
      expect(within(focusPanel).getByText("Horizon")).toBeInTheDocument();
      expect(within(focusPanel).queryByText("Dawn")).not.toBeInTheDocument();
      expect(within(focusPanel).queryByText("Glass")).not.toBeInTheDocument();

      // Play track 2-1 -> targets discIdx 1 on the puck & stage
      await user.click(within(focusPanel).getByRole("button", { name: "Preview Midnight" }));
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-disc-idx="1"]')).toHaveAttribute(
        "data-disc-layer",
        "foreground",
      );
      expect(await screen.findByTestId("floating-vinyl-puck")).toHaveAttribute(
        "data-playing-disc",
        "1",
      );
      expect(screen.getByTestId("floating-puck-meta-label")).toHaveTextContent("CD 2");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("counts CDs as CDs in a CD-only header and profiles them in Collector DNA", async () => {
    const cdOnlyData: ShowcaseCollectionData = {
      title: "Demo Optical Shelf",
      generated_at: "2026-12-28T09:00:00Z",
      total_records: 1,
      // The exporter's total_discs only counts vinyl.
      total_discs: 0,
      items: [
        {
          release_id: 901,
          title: "Harbor Echoes",
          artists: ["Alder Quartet"],
          year: 2024,
          genres: ["Jazz"],
          styles: ["Modal"],
          labels: [{ name: "Silver Pit", catno: "SP-001" }],
          formats: [{ name: "CD", qty: "2", text: "Jewel Case", descriptions: ["Album"] }],
          cover_image: null,
          thumb: null,
          cover_palette: null,
          series: null,
          pressing_override: null,
          track_titles: ["Opening", "Signal"],
          tracklist: [
            {
              position: "1-1",
              title: "Opening",
              duration: "3:12",
              type: "track",
              preview_url: "https://audio.example/opening.m4a",
            },
            { position: "2-1", title: "Signal", duration: "4:02", type: "track" },
          ],
          videos: [],
          disc_count: 2,
        },
      ],
      facets: {
        genres: ["Jazz"],
        styles: ["Modal"],
        formats: [],
        artists: ["Alder Quartet"],
        series: [],
      },
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => cdOnlyData,
    } as Response);

    const user = userEvent.setup();
    render(<ShowcaseApp />);
    expect(await screen.findByText("1 Release · 2 CDs")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Collector DNA" }));
    expect(await screen.findByText("1 Record · 2 CDs")).toBeInTheDocument();
    // A single medium needs no media picker; CDs get the format breakdown, not vinyl finishes.
    expect(screen.queryByRole("radiogroup", { name: "Collector DNA media" })).not.toBeInTheDocument();
    expect(screen.getByText("Format & Edition Breakdowns")).toBeInTheDocument();
    expect(screen.getByText("2×CD")).toBeInTheDocument();
    expect(screen.queryByText("Vinyl Finish Mix")).not.toBeInTheDocument();
  });

  it("hides floating puck jump button when viewing a playing non-disc release", async () => {
    const playSpy = vi.fn().mockResolvedValue(undefined);
    const pauseSpy = vi.fn();
    vi.stubGlobal(
      "Audio",
      class MockAudio {
        src = "";
        preload = "none";
        currentTime = 0;
        duration = 30;
        paused = true;
        addEventListener = vi.fn();
        removeEventListener = vi.fn();
        play = playSpy;
        pause = pauseSpy;
      },
    );
    const tapeData: ShowcaseCollectionData = {
      title: "Demo Tape Shelf",
      generated_at: "2026-12-28T09:00:00Z",
      total_records: 1,
      total_discs: 1,
      items: [
        {
          release_id: 950,
          title: "Desert Tape",
          artists: ["North Loop"],
          year: 2024,
          genres: ["Electronic"],
          styles: ["Ambient"],
          labels: [{ name: "Chrome Dub", catno: "CD-95" }],
          formats: [{ name: "Cassette", qty: "1", text: "Clear Shell", descriptions: ["Album"] }],
          cover_image: null,
          thumb: null,
          cover_palette: null,
          series: null,
          pressing_override: null,
          track_titles: ["Night Drive"],
          tracklist: [
            {
              position: "A1",
              title: "Night Drive",
              duration: "3:40",
              type: "track",
              preview_url: "https://audio.example/night-drive.m4a",
            },
          ],
          videos: [],
          disc_count: 1,
        },
      ],
      facets: {
        genres: ["Electronic"],
        styles: ["Ambient"],
        formats: [],
        artists: ["North Loop"],
        series: [],
      },
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => tapeData,
    } as Response);

    const user = userEvent.setup();
    try {
      render(<ShowcaseApp />);
      expect(await screen.findByText("Desert Tape")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Desert Tape" }));
      await user.click(await screen.findByRole("button", { name: "Preview Night Drive" }));
      const puck = await screen.findByTestId("floating-vinyl-puck");
      await user.click(within(puck).getByTestId("floating-puck-toggle-btn"));
      expect(within(puck).queryByTestId("floating-puck-jump-btn")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preserves tucked state on reload, stays tucked on auto-advance, auto-untucks on manual track play, and resets when playback ends", async () => {
    class MockAudio {
      static instances: MockAudio[] = [];
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      constructor() {
        MockAudio.instances.push(this);
      }
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      removeEventListener(evt: string, cb: () => void) {
        const list = this.listeners[evt];
        if (!list) return;
        this.listeners[evt] = list.filter((fn) => fn !== cb);
      }
      emit(evt: string) {
        if (evt === "ended") this.paused = true;
        for (const cb of [...(this.listeners[evt] ?? [])]) cb();
      }
      play() {
        this.paused = false;
        this.emit("playing");
        return Promise.resolve();
      }
      pause() {
        if (!this.paused) {
          this.paused = true;
          this.emit("pause");
        }
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const twoTrackData: ShowcaseCollectionData = {
      ...MOCK_DATA,
      items: [
        {
          ...MOCK_DATA.items[0],
          track_titles: ["Lumiere", "Canvas"],
          tracklist: [
            {
              position: "A1",
              title: "Lumiere",
              duration: "3:45",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/lumiere.m4a",
            },
            {
              position: "C1",
              title: "Canvas",
              duration: "4:12",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/canvas.m4a",
            },
          ],
        },
        {
          ...MOCK_DATA.items[1],
          track_titles: ["Weight of the World"],
          tracklist: [
            {
              position: "A1",
              title: "Weight of the World",
              duration: "5:45",
              type: "track",
              preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/weight.m4a",
            },
          ],
        },
      ],
    };

    const hydratedMeta = {
      releaseId: 301,
      releaseTitle: "Clair Obscur OST",
      discIdx: 0,
      discCount: 2,
      disc: {
        label: "Pink Galaxy",
        base: "#a64c72",
        secondary: "#431f30",
        labelColor: "#15120f",
        finish: "solid",
      },
      face: "front",
      sideLabel: "Side A",
      position: "A1",
      title: "Lumiere",
      coverSrc: null,
      accentColor: "#d6a054",
    };

    window.sessionStorage.setItem(
      "vinyl_preview_playback_v1",
      JSON.stringify({
        version: 1,
        key: "301:side:A1:Lumiere:0",
        url: "https://audio-ssl.itunes.apple.com/itunes-assets/lumiere.m4a",
        title: "Lumiere",
        meta: hydratedMeta,
        queue: [
          {
            key: "301:side:A1:Lumiere:0",
            url: "https://audio-ssl.itunes.apple.com/itunes-assets/lumiere.m4a",
            title: "Lumiere",
            meta: hydratedMeta,
          },
          {
            key: "301:side:C1:Canvas:0",
            url: "https://audio-ssl.itunes.apple.com/itunes-assets/canvas.m4a",
            title: "Canvas",
            meta: { ...hydratedMeta, discIdx: 1, sideLabel: "Side C", position: "C1", title: "Canvas" },
          },
        ],
        currentTime: 8,
        duration: 30,
        wasPlaying: false,
        savedAt: Date.now(),
      }),
    );
    window.localStorage.setItem("vinyl_puck_docked_v1", "1");

    vi.stubGlobal("Audio", MockAudio);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => twoTrackData,
    } as Response);

    const user = userEvent.setup();
    try {
      render(<ShowcaseApp />);
      expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

      // Hydrated reload preserves docked=true and keeps back-to-top lifted on bottom-right
      const puck = await screen.findByTestId("floating-vinyl-puck");
      expect(puck).toHaveAttribute("data-docked", "true");
      expect(within(puck).getByTestId("floating-puck-peek-chevron")).toBeInTheDocument();
      expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();
      expect(screen.getByTestId("back-to-top-btn")).toHaveAttribute("data-lifted", "true");

      // Play a new track manually from an album tracklist -> auto-untucks!
      await user.click(screen.getByRole("button", { name: "Nier Automata" }));
      expect(await screen.findByRole("heading", { name: "Nier Automata" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Preview Weight of the World" }));
      await waitFor(() => expect(puck).toHaveAttribute("data-docked", "false"));
      expect(window.localStorage.getItem("vinyl_puck_docked_v1")).toBe("0");

      // Switch to Clair Obscur OST (A1 Lumiere), tuck while playing, then auto-advance to C1 Canvas -> stays tucked!
      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
      await user.click(await screen.findByRole("button", { name: "Clair Obscur OST" }));
      await user.click(await screen.findByRole("button", { name: "Preview Lumiere" }));
      const lumiereAudio = MockAudio.instances[MockAudio.instances.length - 1];
      await user.click(screen.getByTestId("floating-puck-tuck-btn"));
      expect(puck).toHaveAttribute("data-docked", "true");
      expect(within(puck).getByTestId("floating-puck-peek-chevron")).toBeInTheDocument();
      expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();

      act(() => {
        lumiereAudio.emit("ended");
      });
      await waitFor(() => expect(puck).toHaveAttribute("data-playing-disc", "1"), {
        timeout: 2000,
      });
      expect(puck).toHaveAttribute("data-docked", "true");
      expect(within(puck).getByTestId("floating-puck-peek-chevron")).toBeInTheDocument();

      // End final track -> hides puck and resets vinyl_puck_docked_v1 to "0"
      const canvasAudio = MockAudio.instances[MockAudio.instances.length - 1];
      act(() => {
        canvasAudio.emit("ended");
      });
      await waitFor(() =>
        expect(screen.queryByTestId("floating-vinyl-puck")).not.toBeInTheDocument(),
      );
      expect(screen.queryByTestId("floating-puck-edge-tab")).not.toBeInTheDocument();
      expect(window.localStorage.getItem("vinyl_puck_docked_v1")).toBe("0");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ShowcaseReleaseDetail closes an open native GatefoldInterior dialog when isClosing flips true", async () => {
    const origShowModal = HTMLDialogElement.prototype.showModal;
    const origClose = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      if (!this.open) return;
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };

    try {
      const releaseWithGatefold = {
        ...MOCK_DATA.items[0],
        gatefold_image: "https://example.invalid/gatefold.jpg",
      };
      const user = userEvent.setup();
      const { rerender } = render(
        <ShowcaseReleaseDetail
          release={releaseWithGatefold}
          navReleases={[releaseWithGatefold]}
          onBack={vi.fn()}
          onSelectRelease={vi.fn()}
        />,
      );

      await user.click(screen.getByRole("button", { name: "Open gatefold" }));
      const dialog = screen.getByRole("dialog", { name: /gatefold interior/i }) as HTMLDialogElement;
      expect(dialog.open).toBe(true);

      rerender(
        <ShowcaseReleaseDetail
          release={releaseWithGatefold}
          navReleases={[releaseWithGatefold]}
          isClosing
          onBack={vi.fn()}
          onSelectRelease={vi.fn()}
        />,
      );

      await waitFor(() => expect(dialog.open).toBe(false));
    } finally {
      HTMLDialogElement.prototype.showModal = origShowModal;
      HTMLDialogElement.prototype.close = origClose;
    }
  });

  it("ShowcaseReleaseDetail renders Open trifold for 3-panel trifold data and defaults missing gatefold_panels to 2-panel gatefold", async () => {
    const trifoldRelease = {
      ...MOCK_DATA.items[0],
      gatefold_image: "https://example.invalid/tri-l.jpg",
      gatefold_center_image: "https://example.invalid/tri-c.jpg",
      gatefold_right_image: "https://example.invalid/tri-r.jpg",
      gatefold_panels: 3 as const,
    };
    const { rerender } = render(
      <ShowcaseReleaseDetail
        release={trifoldRelease}
        navReleases={[trifoldRelease]}
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Open trifold" })).toHaveTextContent("Trifold");

    const legacyGatefoldRelease = {
      ...MOCK_DATA.items[0],
      gatefold_image: "https://example.invalid/legacy-gf.jpg",
    };
    rerender(
      <ShowcaseReleaseDetail
        release={legacyGatefoldRelease}
        navReleases={[legacyGatefoldRelease]}
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Open gatefold" })).toHaveTextContent("Gatefold");
  });

  it("falls back to collection.json when shelf.json returns 404", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "./data/shelf.json") {
        return { ok: false, status: 404 } as Response;
      }
      if (url === "./data/collection.json") {
        return { ok: true, status: 200, json: async () => MOCK_DATA } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();
    expect(screen.getByText("Clair Obscur OST")).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenNthCalledWith(1, "./data/shelf.json", { cache: "no-cache" });
    expect(fetchSpy).toHaveBeenNthCalledWith(2, "./data/collection.json", { cache: "no-cache" });
  });

  it("hydrates split shelf.json items lazily from releases/<id>.json with immediate open and memory caching", async () => {
    const shelfPayload = {
      ...MOCK_DATA,
      items: MOCK_DATA.items.map(({ tracklist: _t, videos: _v, ...rest }) => rest),
    };
    let resolveDetail301!: (res: Response) => void;
    const detail301Promise = new Promise<Response>((resolve) => {
      resolveDetail301 = resolve;
    });

    const detailFetches: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "./data/shelf.json") {
        return { ok: true, status: 200, json: async () => shelfPayload } as Response;
      }
      if (url.startsWith("./data/releases/301.json")) {
        detailFetches.push(url);
        return detail301Promise;
      }
      if (url.startsWith("./data/releases/302.json")) {
        detailFetches.push(url);
        return {
          ok: true,
          status: 200,
          json: async () => MOCK_DATA.items[1],
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const user = userEvent.setup();
    render(<ShowcaseApp />);
    expect(await screen.findByText("Friends Vinyl Shelf")).toBeInTheDocument();

    // Open release 301 while releases/301.json is still pending: hero renders immediately with 0ms stall
    await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
    expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
    expect(detailFetches).toHaveLength(1);
    expect(detailFetches[0]).toContain("./data/releases/301.json");

    // Resolve releases/301.json -> tracklist hydrates seamlessly
    resolveDetail301({
      ok: true,
      status: 200,
      json: async () => MOCK_DATA.items[0],
    } as Response);
    expect(await screen.findByText("Lumiere")).toBeInTheDocument();

    // Close and reopen release 301 -> served from in-memory cache without re-fetching
    await user.click(screen.getByRole("button", { name: /Collection/i }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Clair Obscur OST" }));
    expect(await screen.findByText("Lumiere")).toBeInTheDocument();
    expect(detailFetches.filter((u) => u.includes("301.json"))).toHaveLength(1);

    // Focus/pointer-down on release 302 prefetches releases/302.json ahead of open
    await user.click(screen.getByRole("button", { name: /Collection/i }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
    );
    fireEvent.focus(screen.getByRole("button", { name: "Nier Automata" }));
    await waitFor(() =>
      expect(detailFetches.some((u) => u.includes("302.json"))).toBe(true),
    );
  });

  it("routes #/year and #/year/2025, fetches year-in-vinyl.json lazily, filters cover wall by hue, and opens release detail with Back to Year in Vinyl", async () => {
    const mockYearData: ShowcaseYearInVinylData = {
      generated_at: "2026-12-23T09:00:00Z",
      available_years: [2026, 2025],
      default_year: 2026,
      years: {
        "2026": {
          selected_year: 2026,
          available_years: [2026, 2025],
          footprint: {
            total_records: 2,
            total_discs: 4,
            vinyl_count: 2,
            non_vinyl_count: 0,
            unit_counts: ["4 LPs"],
            shelf_width_cm: 16.5,
            kallax_cubes: 0.5,
            weight_kg: 1.2,
          },
          first_pickup: {
            release_id: 301,
            title: "Clair Obscur OST",
            artists: ["Lorien Testard"],
            year: 2025,
            cover_image: "https://example.invalid/301.jpg",
            acquired_date: "2026-02-10",
            dominant_color: "#c9535c",
            hue_bucket: "crimson",
            have: 120,
            want: 360,
            want_have_ratio: 3.0,
            edition_stamp: "#007 / 500",
            pressing_label: "2×LP · Marble",
            is_non_vinyl: false,
          },
          last_pickup: {
            release_id: 302,
            title: "Nier Automata",
            artists: ["Keiichi Okabe"],
            year: 2017,
            cover_image: "https://example.invalid/302.jpg",
            acquired_date: "2026-08-20",
            dominant_color: "#5b89c4",
            hue_bucket: "cobalt",
            have: 900,
            want: 400,
            want_have_ratio: 0.44,
            edition_stamp: null,
            pressing_label: "2×LP · Classic Black",
            is_non_vinyl: false,
          },
          records: [
            {
              release_id: 301,
              title: "Clair Obscur OST",
              artists: ["Lorien Testard"],
              year: 2025,
              cover_image: "https://example.invalid/301.jpg",
              acquired_date: "2026-02-10",
              dominant_color: "#c9535c",
              hue_bucket: "crimson",
              have: 120,
              want: 360,
              want_have_ratio: 3.0,
              edition_stamp: "#007 / 500",
              pressing_label: "2×LP · Marble",
              is_non_vinyl: false,
            },
            {
              release_id: 302,
              title: "Nier Automata",
              artists: ["Keiichi Okabe"],
              year: 2017,
              cover_image: "https://example.invalid/302.jpg",
              acquired_date: "2026-08-20",
              dominant_color: "#5b89c4",
              hue_bucket: "cobalt",
              have: 900,
              want: 400,
              want_have_ratio: 0.44,
              edition_stamp: null,
              pressing_label: "2×LP · Classic Black",
              is_non_vinyl: false,
            },
          ],
          months: [
            { month: "01", label: "Jan", count: 0, discs: 0 },
            { month: "02", label: "Feb", count: 1, discs: 2 },
            { month: "03", label: "Mar", count: 0, discs: 0 },
            { month: "04", label: "Apr", count: 0, discs: 0 },
            { month: "05", label: "May", count: 0, discs: 0 },
            { month: "06", label: "Jun", count: 0, discs: 0 },
            { month: "07", label: "Jul", count: 0, discs: 0 },
            { month: "08", label: "Aug", count: 1, discs: 2 },
            { month: "09", label: "Sep", count: 0, discs: 0 },
            { month: "10", label: "Oct", count: 0, discs: 0 },
            { month: "11", label: "Nov", count: 0, discs: 0 },
            { month: "12", label: "Dec", count: 0, discs: 0 },
          ],
          peak_month: { month: "02", label: "Feb", count: 1, discs: 2 },
          active_months: 2,
          longest_month_streak: 1,
          longest_dry_spell_days: 191,
          palette_swatches: [
            { key: "crimson", hex: "#c9535c", label: "Crimson & Rose", count: 1, pct: 50, release_ids: [301] },
            { key: "cobalt", hex: "#5b89c4", label: "Cobalt & Slate", count: 1, pct: 50, release_ids: [302] },
          ],
          pressing: {
            colored_count: 1,
            classic_black_count: 1,
            colored_pct: 50,
            top_finish: "Marble / Swirl / Galaxy",
            by_finish: [
              { label: "Marble / Swirl / Galaxy", count: 1, pct: 50 },
              { label: "Classic Black", count: 1, pct: 50 },
            ],
            by_disc_config: [{ label: "2×LP", count: 2, pct: 100 }],
          },
          listening: {
            total_tracks: 3,
            timed_tracks: 3,
            total_duration_seconds: 822,
            total_sides: 6,
          },
          taste: {
            oldest_release: null,
            newest_release: null,
            median_release_year: 2021,
            by_decade: [{ label: "2020s", count: 1, is_new: false }],
            top_styles: [{ label: "Video Game Music", count: 2, is_new: false }],
            top_genres: [{ label: "Stage & Screen", count: 2, is_new: false }],
            top_artists: [{ label: "Lorien Testard", count: 1, is_new: true }],
            top_labels: [{ label: "Laced Records", count: 1, is_new: false }],
            new_artists_count: 1,
            returning_artists_count: 1,
            new_artists_sample: ["Lorien Testard"],
          },
          rarity: {
            tracked_count: 2,
            median_have: 510,
            rarest_pickup: {
              release_id: 301,
              title: "Clair Obscur OST",
              artists: ["Lorien Testard"],
              year: 2025,
              cover_image: "https://example.invalid/301.jpg",
              acquired_date: "2026-02-10",
              dominant_color: "#c9535c",
              hue_bucket: "crimson",
              have: 120,
              want: 360,
              want_have_ratio: 3.0,
              edition_stamp: "#007 / 500",
              pressing_label: "2×LP · Marble",
              is_non_vinyl: false,
            },
            most_wanted_pickup: null,
            off_market_count: 1,
            off_market_sample: [
              {
                release_id: 301,
                title: "Clair Obscur OST",
                artists: ["Lorien Testard"],
                year: 2025,
                cover_image: "https://example.invalid/301.jpg",
                acquired_date: "2026-02-10",
                dominant_color: "#c9535c",
                hue_bucket: "crimson",
                have: 120,
                want: 360,
                want_have_ratio: 3.0,
                edition_stamp: "#007 / 500",
                pressing_label: "2×LP · Marble",
                is_non_vinyl: false,
              },
            ],
          },
          franchises: null,
          editions: {
            numbered_count: 1,
            tracked_number_count: 1,
            lowest_numbered: {
              release_id: 301,
              title: "Clair Obscur OST",
              artists: ["Lorien Testard"],
              year: 2025,
              cover_image: "https://example.invalid/301.jpg",
              acquired_date: "2026-02-10",
              dominant_color: "#c9535c",
              hue_bucket: "crimson",
              have: 120,
              want: 360,
              want_have_ratio: 3.0,
              edition_stamp: "#007 / 500",
              pressing_label: "2×LP · Marble",
              is_non_vinyl: false,
            },
          },
          narrative: {
            headline: "Crimson Sleeves and Marble Wax",
            summary: "Two standout game scores shaped the shelf this year.",
            highlights: ["Half the pickups arrived on colored vinyl."],
            created_at: "2026-12-23T08:00:00Z",
          },
        },
        "2025": {
          selected_year: 2025,
          available_years: [2026, 2025],
          footprint: {
            total_records: 1,
            total_discs: 2,
            vinyl_count: 1,
            non_vinyl_count: 0,
            unit_counts: ["2 LPs"],
            shelf_width_cm: 8.2,
            kallax_cubes: 0.25,
            weight_kg: 0.6,
          },
          first_pickup: {
            release_id: 302,
            title: "Nier Automata",
            artists: ["Keiichi Okabe"],
            year: 2017,
            cover_image: "https://example.invalid/302.jpg",
            acquired_date: "2025-05-01",
            dominant_color: "#5b89c4",
            hue_bucket: "cobalt",
            have: 900,
            want: 400,
            want_have_ratio: 0.44,
            edition_stamp: null,
            pressing_label: "2×LP · Classic Black",
            is_non_vinyl: false,
          },
          last_pickup: null,
          records: [
            {
              release_id: 302,
              title: "Nier Automata",
              artists: ["Keiichi Okabe"],
              year: 2017,
              cover_image: "https://example.invalid/302.jpg",
              acquired_date: "2025-05-01",
              dominant_color: "#5b89c4",
              hue_bucket: "cobalt",
              have: 900,
              want: 400,
              want_have_ratio: 0.44,
              edition_stamp: null,
              pressing_label: "2×LP · Classic Black",
              is_non_vinyl: false,
            },
          ],
          months: [
            { month: "01", label: "Jan", count: 0, discs: 0 },
            { month: "02", label: "Feb", count: 0, discs: 0 },
            { month: "03", label: "Mar", count: 0, discs: 0 },
            { month: "04", label: "Apr", count: 0, discs: 0 },
            { month: "05", label: "May", count: 1, discs: 2 },
            { month: "06", label: "Jun", count: 0, discs: 0 },
            { month: "07", label: "Jul", count: 0, discs: 0 },
            { month: "08", label: "Aug", count: 0, discs: 0 },
            { month: "09", label: "Sep", count: 0, discs: 0 },
            { month: "10", label: "Oct", count: 0, discs: 0 },
            { month: "11", label: "Nov", count: 0, discs: 0 },
            { month: "12", label: "Dec", count: 0, discs: 0 },
          ],
          peak_month: { month: "05", label: "May", count: 1, discs: 2 },
          active_months: 1,
          longest_month_streak: 1,
          longest_dry_spell_days: null,
          palette_swatches: [],
          pressing: {
            colored_count: 0,
            classic_black_count: 1,
            colored_pct: 0,
            top_finish: "Classic Black",
            by_finish: [{ label: "Classic Black", count: 1, pct: 100 }],
            by_disc_config: [{ label: "2×LP", count: 1, pct: 100 }],
          },
          listening: {
            total_tracks: 1,
            timed_tracks: 1,
            total_duration_seconds: 345,
            total_sides: 2,
          },
          taste: {
            oldest_release: null,
            newest_release: null,
            median_release_year: 2017,
            by_decade: [{ label: "2010s", count: 1, is_new: false }],
            top_styles: [{ label: "Soundtrack", count: 1, is_new: false }],
            top_genres: [{ label: "Stage & Screen", count: 1, is_new: false }],
            top_artists: [{ label: "Keiichi Okabe", count: 1, is_new: true }],
            top_labels: [{ label: "Square Enix", count: 1, is_new: false }],
            new_artists_count: 1,
            returning_artists_count: 0,
            new_artists_sample: ["Keiichi Okabe"],
          },
          rarity: null,
          franchises: null,
          editions: null,
          narrative: null,
        },
      },
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "./data/shelf.json") {
        return { ok: true, status: 200, json: async () => MOCK_DATA } as Response;
      }
      if (url === "./data/year-in-vinyl.json") {
        return { ok: true, status: 200, json: async () => mockYearData } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const user = userEvent.setup();
    window.location.hash = "#/year/2025";
    render(<ShowcaseApp />);

    // Deep-linked #/year/2025 fetches year-in-vinyl.json lazily and renders 2025
    expect(await screen.findByRole("heading", { name: "2025 in Vinyl" })).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith("./data/year-in-vinyl.json", { cache: "no-cache" });
    expect(screen.queryByTestId("showcase-year-narrative")).not.toBeInTheDocument();

    // Switching year updates hash and content without refetching
    await user.click(screen.getByRole("button", { name: "2026" }));
    expect(await screen.findByRole("heading", { name: "2026 in Vinyl" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/year/2026");
    expect(screen.getByTestId("showcase-year-narrative")).toHaveTextContent(
      "Crimson Sleeves and Marble Wax",
    );
    expect(
      fetchSpy.mock.calls.filter(([url]) => String(url) === "./data/year-in-vinyl.json"),
    ).toHaveLength(1);

    // Clicking a hue swatch filters the Cover Wall
    const wall = screen.getByTestId("showcase-year-cover-wall");
    expect(within(wall).getAllByRole("button")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: /Crimson & Rose 1/i }));
    expect(within(wall).getAllByRole("button")).toHaveLength(1);
    expect(within(wall).getByRole("button", { name: /Clair Obscur OST/i })).toBeInTheDocument();

    // Clicking a cover opens ShowcaseReleaseDetail with backLabel="Year in Vinyl"
    await user.click(within(wall).getByRole("button", { name: /Clair Obscur OST/i }));
    expect(await screen.findByRole("heading", { name: "Clair Obscur OST" })).toBeInTheDocument();
    const backBtn = screen.getByRole("button", { name: /Back to Year in Vinyl/i });
    await user.click(backBtn);
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
    );
    expect(window.location.hash).toBe("#/year/2026");

    // 3rd nav button switches from Shelf -> Year without re-fetching
    await user.click(screen.getByRole("button", { name: "Shelf" }));
    expect(await screen.findByTestId("collection-utility-bar")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Year in Vinyl" }));
    expect(await screen.findByRole("heading", { name: "2026 in Vinyl" })).toBeInTheDocument();
    expect(
      fetchSpy.mock.calls.filter(([url]) => String(url) === "./data/year-in-vinyl.json"),
    ).toHaveLength(1);
  });

  it("hydrates listening-moment deep links without clobbering shelf params, renders one-tap Play CTA, copies live pose Share URLs, and downloads Postcard PNG", async () => {
    const playSpy = vi.fn(() => Promise.resolve());
    class MockAudio {
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      addEventListener(evt: string, cb: () => void) {
        (this.listeners[evt] ??= []).push(cb);
      }
      play() {
        this.paused = false;
        for (const cb of this.listeners.playing ?? []) cb();
        return playSpy();
      }
      pause() {
        this.paused = true;
        for (const cb of this.listeners.pause ?? []) cb();
      }
      removeAttribute(name: string) {
        if (name === "src") this.src = "";
      }
      load() {}
    }

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    vi.stubGlobal("Audio", MockAudio);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => MOCK_DATA,
    } as Response);
    if (!navigator.clipboard) {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: vi.fn() },
      });
    }
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const postcardSpy = vi
      .spyOn(vinylPostcard, "downloadVinylPostcard")
      .mockResolvedValue(new Blob(["png"], { type: "image/png" }));

    const user = userEvent.setup();
    try {
      // Deep link combining shelf query (`q=Clair`) + listening moment (`disc=1&pulled=1&track=A1&lamp=1`)
      window.location.hash = "#/release/301?q=Clair&disc=1&pulled=1&track=A1&lamp=1";
      const { container } = render(<ShowcaseApp />);

      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();
      // Shelf query did NOT clobber moment params in hash
      expect(window.location.hash).toContain("q=Clair");
      expect(window.location.hash).toContain("lamp=1");
      expect(window.location.hash).toContain("track=A1");

      // LP 1 (Pink Galaxy -> backlight eligible) hydrated as foreground with lamp ON
      const disc0 = container.querySelector<HTMLElement>('[data-disc-idx="0"]')!;
      expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
      expect(stageDiscControls().getByRole("button", { name: "Hold to lamp" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Highlighted track row + one-tap Play CTA respect browser autoplay policy (not auto-played!)
      expect(playSpy).not.toHaveBeenCalled();
      expect(container.querySelector('[data-moment-highlight="true"]')).not.toBeNull();
      const momentPlayBtn = screen.getAllByTestId("moment-play-cta")[0];
      expect(momentPlayBtn).toHaveTextContent("Play A1 · Lumiere");

      // Live pose Share URL encodes pulled + track + lamp (omitting default disc=1 and side=A)
      const shareBtn = screen.getByRole("button", { name: "Copy share link" });
      await user.click(shareBtn);
      expect(writeText).toHaveBeenLastCalledWith(
        `${window.location.origin}/release/301/?pulled=1&track=A1&lamp=1`,
      );

      // Tapping Play CTA starts playback immediately with zero extra API fetches
      await user.click(momentPlayBtn);
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Postcard button invokes client-side PNG generator with live metadata and transitions to Saved
      const postcardBtn = screen.getByRole("button", { name: "Download collector postcard" });
      expect(postcardBtn).toHaveTextContent("Postcard");
      await user.click(postcardBtn);
      await waitFor(() => expect(postcardBtn).toHaveTextContent("Saved"));
      expect(postcardSpy).toHaveBeenCalledTimes(1);
      expect(postcardSpy.mock.calls[0][0]).toMatchObject({
        title: "Clair Obscur OST",
        releaseId: 301,
        siteTitle: "Friends Vinyl Shelf",
        nowSpinning: { position: "A1", title: "Lumiere" },
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Tuck disc back, stop playback (not playing on Nier 302) -> bare clean Share URL
      await user.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "Clair Obscur OST" })).not.toBeInTheDocument(),
      );
      // Shelf query filter (`q=Clair`) stayed intact while moment params were stripped on close
      expect(window.location.hash).toBe("#/?q=Clair");
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });
});
