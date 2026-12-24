import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShowcaseApp } from "../ShowcaseApp";
import type { ShowcaseCollectionData } from "../showcaseTypes";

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
      expect(fetchSpy).toHaveBeenCalledWith("./data/collection.json", { cache: "no-cache" });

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
      expect(mobileSheet.style.backgroundImage).toMatch(/linear-gradient/i);

      // Mobile (< 640px) collapses header and detail top bar when focused
      await act(async () => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
        window.dispatchEvent(new Event("resize"));
      });
      expect(screen.getByTestId("layout-header-shell")).toHaveAttribute("data-collapsed", "true");
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "true");

      // Escape tucks disc back and restores chrome
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.getByTestId("layout-header-shell")).toHaveAttribute("data-collapsed", "false");
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "false");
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

    await user.click(screen.getByLabelText("Next release"));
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
});
