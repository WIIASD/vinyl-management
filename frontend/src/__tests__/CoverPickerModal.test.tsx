import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoverPickerModal } from "../components/CoverPickerModal";
import type { CoverCandidatesResponse, ReleaseSummary } from "../types";

const RELEASE: ReleaseSummary = {
  instance_id: 1,
  release_id: 500,
  folder_id: 1,
  date_added: "2026-09-01T00:00:00Z",
  rating: 4,
  title: "Aria OST",
  artists: ["Choro Club"],
  year: 2025,
  genres: ["Stage & Screen"],
  styles: ["Anison"],
  labels: [],
  formats: [],
  cover_image: "/api/covers/500/image?v=1",
  thumb: "/api/covers/500/image?v=1",
  cover_source: "itunes",
  discogs_cover_image: "https://i.discogs.com/r/h:600/w:450/old.jpeg",
  cover_audit: {
    status: "upgraded",
    issues: ["non_square"],
    discogs_width: 450,
    discogs_height: 600,
    aspect_ratio: 0.75,
    likely_vinyl_exclusive: false,
    vinyl_exclusive_reasons: [],
  },
  master_id: 777,
  media_condition: null,
  sleeve_condition: null,
  notes_text: null,
  lowest_price: 55,
  num_for_sale: 2,
  price_updated_at: null,
  track_titles: [],
  purchase: null,
  valuation: {
    fallback_value: 55,
    value_source: "marketplace",
    traded_market_value: 55,
    last_known_price: 55,
    gain_usd: null,
    gain_pct: null,
  },
};

const CANDIDATES: CoverCandidatesResponse = {
  release_id: 500,
  query_used: "Aria OST Choro Club",
  audit: RELEASE.cover_audit!,
  current_source: "itunes",
  current_cover_url: "/api/covers/500/image?v=1",
  discogs_cover_url: "https://i.discogs.com/r/h:600/w:450/old.jpeg",
  candidates: [
    {
      source: "shopify",
      source_url: "https://cdn.shopify.com/s/files/1/laced.jpg?width=1200",
      preview_url: "https://cdn.shopify.com/s/files/1/laced.jpg?width=400",
      title: "Aria OST Vinyl LP",
      artist: "Laced Records",
      width: 1200,
      height: 1200,
      score: 0.99,
      storefront: "Laced",
    },
    {
      source: "itunes",
      source_url: "https://is1-ssl.mzstatic.com/jp/1000x1000bb.jpg",
      preview_url: "https://is1-ssl.mzstatic.com/jp/300x300bb.jpg",
      title: "Aria OST Digital",
      artist: "Choro Club",
      width: 1000,
      height: 1000,
      score: 0.96,
      storefront: "JP",
    },
  ],
};

describe("CoverPickerModal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads candidates, searches, applies candidate/custom URL, and resets cover", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/covers/500/candidates")) {
        return new Response(JSON.stringify(CANDIDATES), { status: 200 });
      }
      if (url === "/api/covers/500" && init?.method === "PUT") {
        return new Response(
          JSON.stringify({
            release_id: 500,
            source: "itunes",
            cover_image: "/api/covers/500/image?v=2",
            source_url: "https://is1-ssl.mzstatic.com/jp/1000x1000bb.jpg",
            width: 1000,
            height: 1000,
            audit: RELEASE.cover_audit,
          }),
          { status: 200 },
        );
      }
      if (url === "/api/covers/500" && init?.method === "DELETE") {
        return new Response(
          JSON.stringify({
            release_id: 500,
            source: "discogs",
            cover_image: RELEASE.discogs_cover_image,
            source_url: RELEASE.discogs_cover_image,
            width: 450,
            height: 600,
            audit: { ...RELEASE.cover_audit, status: "flagged" },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onUpdated = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <CoverPickerModal
        open
        release={RELEASE}
        onUpdated={onUpdated}
        onClose={onClose}
      />,
    );

    expect(await screen.findByText("Aria OST Digital")).toBeInTheDocument();
    const backdrop = document.querySelector('[data-testid="cover-picker-backdrop"]') as HTMLElement;
    expect(backdrop.parentElement).toBe(document.body);
    expect(screen.getByText("Laced")).toBeInTheDocument();
    expect(screen.getByText("96%")).toBeInTheDocument();
    const googleLink = screen.getByRole("link", { name: /Google Images/i });
    expect(googleLink.getAttribute("href")).toContain("google.com/search?tbm=isch");
    expect(googleLink.getAttribute("href")).toContain("vinyl");

    // Custom search (placed below Custom URL & Upload for quick access)
    const searchInput = screen.getByPlaceholderText("Search iTunes, Deezer & vinyl stores...");
    const customUrlInput = screen.getByPlaceholderText("https://... (JPEG, PNG, or WebP, max 10 MB)");
    expect(
      customUrlInput.compareDocumentPosition(searchInput) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.clear(searchInput);
    await user.type(searchInput, "Aria Animation");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/covers/500/candidates?q=Aria%20Animation",
        expect.anything(),
      );
    });

    // Apply Shopify candidate
    await user.click(screen.getByRole("button", { name: /Aria OST Vinyl LP/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/covers/500",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            source: "shopify",
            source_url: "https://cdn.shopify.com/s/files/1/laced.jpg?width=1200",
          }),
        }),
      );
    });

    // Apply iTunes candidate
    await user.click(screen.getByRole("button", { name: /Aria OST Digital/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/covers/500",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            source: "itunes",
            source_url: "https://is1-ssl.mzstatic.com/jp/1000x1000bb.jpg",
          }),
        }),
      );
    });

    // Apply custom URL
    await user.type(
      screen.getByPlaceholderText(/https:\/\/\.\.\./),
      "https://example.com/custom.jpg",
    );
    await user.click(screen.getByRole("button", { name: /Apply URL/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/covers/500",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            source: "custom_url",
            source_url: "https://example.com/custom.jpg",
          }),
        }),
      );
    });

    // Reset to Discogs
    await user.click(screen.getByRole("button", { name: /Reset to Discogs/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/covers/500",
        expect.objectContaining({ method: "DELETE" }),
      );
    });
    expect(onUpdated).toHaveBeenCalledTimes(4);

    // Clicking backdrop closes modal
    await user.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(5);
  });

  it("uploads a local image file and invokes callbacks", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/covers/500/candidates")) {
        return new Response(JSON.stringify(CANDIDATES), { status: 200 });
      }
      if (url === "/api/covers/500/upload" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            release_id: 500,
            source: "custom_upload",
            cover_image: "/api/covers/500/image?v=3",
            source_url: "upload://front-cover.png",
            width: 1000,
            height: 1000,
            audit: RELEASE.cover_audit,
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onUpdated = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <CoverPickerModal
        open
        release={RELEASE}
        onUpdated={onUpdated}
        onClose={onClose}
      />,
    );

    expect(await screen.findByText("Aria OST Digital")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload Image/i })).toBeInTheDocument();

    const fileInput = screen.getByLabelText("Upload cover image") as HTMLInputElement;
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "front-cover.png", {
      type: "image/png",
    });
    await user.upload(fileInput, file);

    await waitFor(() => {
      const uploadCall = fetchMock.mock.calls.find(
        ([url, init]) => url === "/api/covers/500/upload" && init?.method === "POST",
      );
      expect(uploadCall).toBeTruthy();
      const body = JSON.parse(String(uploadCall?.[1]?.body));
      expect(body.filename).toBe("front-cover.png");
      expect(body.image_data_url).toMatch(/^data:image\/png;base64,/);
    });
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
