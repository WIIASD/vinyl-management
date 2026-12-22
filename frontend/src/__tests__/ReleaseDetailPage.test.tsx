import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReleaseDetailPage } from "../pages/ReleaseDetailPage";
import type { ReleaseDetail } from "../types";

const DETAIL: ReleaseDetail = {
  instance_id: 10,
  release_id: 500,
  folder_id: 1,
  date_added: "2026-10-01T00:00:00Z",
  rating: 4,
  title: "Aria OST",
  artists: ["Choro Club"],
  year: 2026,
  genres: ["Stage & Screen"],
  styles: ["Anison"],
  labels: [{ name: "FlyingDog", catno: "FD-1" }],
  formats: [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }],
  cover_image: "https://example.com/aria.jpg",
  thumb: "https://example.com/aria.jpg",
  master_id: null,
  media_condition: "Near Mint (NM or M-)",
  sleeve_condition: "Mint (M)",
  notes_text: "Mint copy",
  lowest_price: 55,
  num_for_sale: 4,
  price_updated_at: null,
  track_titles: ["Undine"],
  purchase: {
    release_id: 500,
    price_usd: 45,
    retailer: "HMV Japan",
    purchase_date: "2026-09-20",
    currency: "USD",
    original_amount: 45,
    notes: "Preorder",
    created_at: "",
    updated_at: "",
  },
  valuation: {
    fallback_value: 55,
    value_source: "marketplace",
    traded_market_value: 55,
    last_known_price: 55,
    gain_usd: 10,
    gain_pct: 22.2,
  },
  tracklist: [{ position: "A1", title: "Undine", duration: "4:15", type: "track" }],
  identifiers: [],
  community: { have: 50, want: 120, rating: 4.8 },
  videos: [],
  details_fetched_at: "2026-10-01T00:00:00Z",
  synced_at: "2026-10-01T00:00:00Z",
  price_history: [
    { snapshot_date: "2026-10-01", lowest_price: 50, num_for_sale: 3, source: "discogs" },
    { snapshot_date: "2026-10-02", lowest_price: 55, num_for_sale: 4, source: "discogs" },
  ],
  cover_palette: null,
};

describe("ReleaseDetailPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads release detail, fetches dynamic cover palette gradient, and falls back gracefully without backdrop blur", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/collection/500") {
        return new Response(JSON.stringify(DETAIL), { status: 200 });
      }
      if (url === "/api/covers/500/palette") {
        return new Response(
          JSON.stringify({
            release_id: 500,
            palette: {
              primary: "#1e4b6b",
              secondary: "#192842",
              accent: "#60b8e6",
              is_monochrome: false,
            },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={["HMV Japan"]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
    expect(screen.getByText("Undine")).toBeInTheDocument();
    expect(container.querySelector('[class*="backdrop-blur"]')).toBeNull();

    await waitFor(() => {
      const heroBg = screen.getByTestId("release-hero-gradient");
      expect(heroBg.style.backgroundImage).toContain("#1e4b6b");
      expect(heroBg.style.backgroundImage).toContain("#192842");
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/covers/500/palette", expect.anything());
  });

  it("submits purchase and Discogs updates from the Manage & Ledger tab", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/collection/500" && (!init || !init.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            ...DETAIL,
            cover_palette: {
              primary: "#232b3c",
              secondary: "#151a25",
              accent: "#94a3b8",
              is_monochrome: true,
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/collection/500/purchase" && init?.method === "PUT") {
        return new Response(JSON.stringify(DETAIL.purchase), { status: 200 });
      }
      if (url === "/api/collection/500/discogs" && init?.method === "PATCH") {
        return new Response(JSON.stringify({ ...DETAIL, rating: 5 }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onChanged = vi.fn();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={["HMV Japan"]}
        fxRates={{ USD: 1, CNY: 0.1436, JPY: 0.0068 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={onChanged}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));

    await user.click(screen.getByLabelText(/In-person \/ no receipt expected/i));
    await user.click(screen.getByRole("button", { name: /Save Purchase/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/500/purchase",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"no_receipt":true'),
        }),
      );
    });

    await user.click(screen.getByLabelText("Rate 5 stars"));
    await user.click(screen.getByRole("button", { name: /Save to Discogs/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/500/discogs",
        expect.objectContaining({
          method: "PATCH",
          body: expect.stringContaining('"rating":5'),
        }),
      );
    });
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("displays, edits, and filters by franchise and artist", async () => {
    const detailWithSeries: ReleaseDetail = {
      ...DETAIL,
      cover_image: null,
      thumb: null,
      artists: ["Choro Club", "Lisa (68)"],
      series: { name: "Aria", media_type: "anime", source: "ai", confidence: "high" },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/collection/500" && (!init || !init.method || init.method === "GET")) {
        return new Response(JSON.stringify(detailWithSeries), { status: 200 });
      }
      if (url === "/api/series/releases/500" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            release_id: 500,
            series: body.series_name
              ? {
                  name: body.series_name,
                  media_type: body.media_type,
                  source: "manual",
                  confidence: "high",
                }
              : null,
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onChanged = vi.fn();
    const onFilterSeries = vi.fn();
    const onFilterArtist = vi.fn();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={["HMV Japan"]}
        seriesOptions={["Aria", "Demon Slayer"]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={onChanged}
        onFilterSeries={onFilterSeries}
        onFilterArtist={onFilterArtist}
      />,
    );

    expect(await screen.findByText("Franchise: Aria")).toBeInTheDocument();

    await user.click(screen.getByLabelText("Edit franchise"));
    const input = screen.getByLabelText("Franchise name");
    await user.clear(input);
    await user.type(input, "Aria The Animation");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/series/releases/500",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ series_name: "Aria The Animation", media_type: "anime" }),
        }),
      );
    });
    expect(await screen.findByText("Franchise: Aria The Animation")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Franchise: Aria The Animation/i }));
    expect(onFilterSeries).toHaveBeenCalledWith("Aria The Animation");

    await user.click(screen.getByRole("button", { name: "Lisa" }));
    expect(onFilterArtist).toHaveBeenCalledWith("Lisa");
  });

  it("supports Back, Prev/Next buttons, and Escape/ArrowRight navigation", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ...DETAIL, cover_image: null, thumb: null }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onBack = vi.fn();
    const onSelectRelease = vi.fn();
    const user = userEvent.setup();

    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        navReleaseIds={[400, 500, 600]}
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={["HMV Japan"]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={onBack}
        onSelectRelease={onSelectRelease}
        onChanged={vi.fn()}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
    expect(screen.getByText("2 / 3")).toBeInTheDocument();

    await user.click(screen.getByLabelText("Previous release"));
    expect(onSelectRelease).toHaveBeenCalledWith(400);

    await user.click(screen.getByLabelText("Next release"));
    expect(onSelectRelease).toHaveBeenCalledWith(600);

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onSelectRelease).toHaveBeenCalledTimes(3);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Back to Collection/i }));
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it("edits and removes archived receipts inside Manage & Ledger", async () => {
    const receipt = {
      id: 1,
      release_id: 500,
      receipt_id: 7,
      filename: "hmv-receipt.pdf",
      content_type: "application/pdf",
      byte_size: 2048,
      file_url: "/api/receipts/7/file",
      purchase_date: "2026-09-20",
      order_number: "HMV-1234",
      retailer_detected: "HMV Japan",
      currency: "USD",
      item_price: 38,
      shipping_cost: 7,
      tax_amount: 0,
      order_total: 45,
      confidence: "high" as const,
      evidence: "Order #HMV-1234",
      created_at: "2026-12-21T00:00:00Z",
      updated_at: "2026-12-21T00:00:00Z",
    };
    let patchBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/collection/500" && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({ ...DETAIL, cover_image: null, thumb: null, receipts: [receipt] }),
          { status: 200 },
        );
      }
      if (url === "/api/collection/500/receipts/7" && init?.method === "PATCH") {
        patchBody = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...receipt, ...patchBody }), { status: 200 });
      }
      if (url === "/api/collection/500/receipts/7" && init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={["HMV Japan"]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));

    expect(screen.getByText("Archived Receipts & Order Details (1)")).toBeInTheDocument();
    expect(screen.getByText("Order #HMV-1234")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "hmv-receipt.pdf" })).toHaveAttribute(
      "href",
      "/api/receipts/7/file",
    );

    await user.click(screen.getByRole("button", { name: "Edit receipt hmv-receipt.pdf" }));
    const itemPrice = screen.getByLabelText("Item Price");
    await user.clear(itemPrice);
    await user.type(itemPrice, "32.5");
    const orderNum = screen.getByLabelText("Order #");
    await user.clear(orderNum);
    await user.type(orderNum, "HMV-9999");
    await user.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() => {
      expect(patchBody).toEqual({
        purchase_date: "2026-09-20",
        currency: "USD",
        item_price: 32.5,
        shipping_cost: 7,
        tax_amount: 0,
        order_total: 45,
        order_number: "HMV-9999",
        retailer_detected: "HMV Japan",
      });
    });
    expect(await screen.findByText("Order #HMV-9999")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove receipt hmv-receipt.pdf" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/500/receipts/7",
        expect.objectContaining({ method: "DELETE" }),
      );
      expect(screen.queryByText("Archived Receipts & Order Details (1)")).not.toBeInTheDocument();
    });
  });
});
