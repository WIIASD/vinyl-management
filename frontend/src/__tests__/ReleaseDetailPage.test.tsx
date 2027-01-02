import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Layout } from "../components/Layout";
import { api } from "../lib/api";
import { rememberReleaseDetail } from "../lib/releaseDetailCache";
import { buildReleaseThemeColor, DEFAULT_ROOM_THEME_COLOR } from "../lib/releaseGradient";
import { useGlobalTrackPreview } from "../lib/useTrackPreviewAudio";
import { ReleaseDetailPage } from "../pages/ReleaseDetailPage";
import type { ReleaseDetail, ReleaseSummary, ReleaseTransitionOrigin } from "../types";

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

/** Flip and put-back buttons live in the stage control block under the sleeve, not in the tracklist panels. */
const stageDiscControls = () => within(screen.getByTestId("stage-controls-disc"));

describe("ReleaseDetailPage", () => {
  beforeAll(async () => {
    await import("../components/PressingStudioDrawer");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["a vinyl LP", DETAIL.formats, null, true],
    ["a CD", [{ name: "CD", qty: "1", text: "", descriptions: ["Album"] }], null, false],
    ["a cassette", [{ name: "Cassette", qty: "1", text: "", descriptions: ["Album"] }], null, false],
    [
      "a cassette with a saved override, so it can still be reset",
      [{ name: "Cassette", qty: "1", text: "", descriptions: ["Album"] }],
      { release_id: 500, packaging: null, discs: [], updated_at: "2026-10-01T00:00:00Z" },
      true,
    ],
  ])("offers the pressing editor in Release Studio only where it applies: %s", async (_label, formats, override, shown) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/collection/500"
          ? new Response(JSON.stringify({ ...DETAIL, formats, pressing_override: override }), { status: 200 })
          : new Response("Not found", { status: 404 }),
      ),
    );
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
    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);
    await screen.findByTestId("pressing-studio-drawer", undefined, { timeout: 5000 });
    const discSubTabs = screen.queryByTestId("discs-sub-tabs");
    if (discSubTabs) {
      await user.click(within(discSubTabs).getByRole("tab", { name: /Discs & Finish/i }));
    }
    expect(screen.queryByTestId("pressing-override-editor") !== null).toBe(shown);
  });

  it("switches a release between its Discogs label photos and the drawn labels", async () => {
    const mediaArt = { labels: ["/api/covers/500/media-art/a.jpg", "/api/covers/500/media-art/b.jpg"], discs: [], shells: [] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/collection/500") {
        return new Response(JSON.stringify({ ...DETAIL, media_art: mediaArt, media_art_hidden: false }), { status: 200 });
      }
      if (url === "/api/covers/500/media-art" && init?.method === "PUT") {
        const hidden = JSON.parse(String(init.body)).hidden as boolean;
        return new Response(
          JSON.stringify({ release_id: 500, media_art: hidden ? null : mediaArt, media_art_hidden: hidden }),
          { status: 200 },
        );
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

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    await user.click(studioBtn);

    const drawnBtn = await screen.findByRole("button", { name: "Drawn Art" });
    await user.click(drawnBtn);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/covers/500/media-art",
        expect.objectContaining({ method: "PUT", body: JSON.stringify({ hidden: true }) }),
      ),
    );
    await waitFor(() => expect(drawnBtn).toHaveAttribute("aria-pressed", "true"));

    const photosBtn = screen.getByRole("button", { name: "Discogs Photos" });
    await user.click(photosBtn);
    await waitFor(() => expect(photosBtn).toHaveAttribute("aria-pressed", "true"));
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

  const renderDemoRecord = () =>
    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
  const DEMO_RECORD: ReleaseDetail = {
    ...DETAIL,
    title: "Demo Album",
    artists: ["Demo Artist"],
    cover_image: null,
    thumb: null,
    back_cover_image: "https://img.example/demo-back.jpg",
    notes_text: "Demo note",
  };
  const BONUS_TRACK = { position: "A2", title: "Demo Bonus Track", duration: "2:00", type: "track" };

  it("reopens a record from its cached detail at once and refreshes it in the background", async () => {
    let resolveRefresh!: (detail: ReleaseDetail) => void;
    const getRelease = vi
      .spyOn(api, "getRelease")
      .mockResolvedValueOnce(DEMO_RECORD)
      .mockReturnValue(new Promise<ReleaseDetail>((resolve) => (resolveRefresh = resolve)));

    const firstOpen = renderDemoRecord();
    expect(await screen.findByRole("button", { name: "Show back cover" })).toBeInTheDocument();
    firstOpen.unmount();

    renderDemoRecord();
    expect(screen.getByRole("button", { name: "Show back cover" })).toBeInTheDocument();
    expect(getRelease).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Demo Bonus Track")).toBeNull();

    await act(async () =>
      resolveRefresh({ ...DEMO_RECORD, tracklist: [...DEMO_RECORD.tracklist, BONUS_TRACK] }),
    );
    expect(await screen.findByText("Demo Bonus Track")).toBeInTheDocument();
  });

  it("keeps a note the user is typing when the background refresh of a cached record lands", async () => {
    rememberReleaseDetail(DEMO_RECORD);
    let resolveRefresh!: (detail: ReleaseDetail) => void;
    vi.spyOn(api, "getRelease").mockReturnValue(
      new Promise<ReleaseDetail>((resolve) => (resolveRefresh = resolve)),
    );
    const user = userEvent.setup();
    renderDemoRecord();

    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
    const notesInput = screen.getByLabelText("Discogs Notes (Field 3)");
    expect(notesInput).toHaveValue("Demo note");
    await user.clear(notesInput);
    await user.type(notesInput, "Draft in progress");

    await act(async () =>
      resolveRefresh({
        ...DEMO_RECORD,
        notes_text: "Changed elsewhere",
        tracklist: [...DEMO_RECORD.tracklist, BONUS_TRACK],
      }),
    );
    expect(screen.getByLabelText("Discogs Notes (Field 3)")).toHaveValue("Draft in progress");
    await user.click(screen.getByRole("button", { name: /^Overview$/i }));
    expect(await screen.findByText("Demo Bonus Track")).toBeInTheDocument();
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
    const receiptDialog = await screen.findByRole("dialog");
    expect(receiptDialog).toHaveTextContent("Remove Archived Receipt?");
    expect(receiptDialog).toHaveTextContent("hmv-receipt.pdf");
    expect(
      fetchMock.mock.calls.filter(
        ([u, init]) =>
          String(u) === "/api/collection/500/receipts/7" && (init as RequestInit)?.method === "DELETE",
      ),
    ).toHaveLength(0);

    await user.click(within(receiptDialog).getByRole("button", { name: "Cancel" }));
    expect(
      fetchMock.mock.calls.filter(
        ([u, init]) =>
          String(u) === "/api/collection/500/receipts/7" && (init as RequestInit)?.method === "DELETE",
      ),
    ).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Remove receipt hmv-receipt.pdf" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(
          ([u, init]) =>
            String(u) === "/api/collection/500/receipts/7" &&
            (init as RequestInit)?.method === "DELETE",
        ),
      ).toHaveLength(1);
      expect(screen.queryByText("Archived Receipts & Order Details (1)")).not.toBeInTheDocument();
    });
  });

  it("attaches a receipt directly in Manage & Ledger and applies detected values in one click", async () => {
    const attachedReceipt = {
      id: 9,
      release_id: 500,
      receipt_id: 22,
      filename: "direct-laced.pdf",
      content_type: "application/pdf",
      byte_size: 1024,
      file_url: "/api/receipts/22/file",
      purchase_date: "2026-10-05",
      order_number: "LR-22",
      retailer_detected: "Laced Records",
      currency: "USD",
      item_price: 42,
      shipping_cost: 6,
      tax_amount: 0,
      order_total: 48,
      confidence: "medium" as const,
      evidence: "Order #LR-22 $48.00",
      created_at: "2026-12-26T00:00:00Z",
      updated_at: "2026-12-26T00:00:00Z",
    };
    let attachPayload: Record<string, unknown> | null = null;
    let purchasePayload: Record<string, unknown> | null = null;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/collection/500" && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            ...DETAIL,
            cover_image: null,
            thumb: null,
            receipts: [],
            purchase: { ...DETAIL.purchase!, no_receipt: true },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/collection/500/receipts" && init?.method === "POST") {
        attachPayload = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            receipt: attachedReceipt,
            suggested_price_usd: 48,
            ai_extracted: true,
            usage: {
              model: "google/gemini-2.5-flash-lite",
              prompt_tokens: 100,
              completion_tokens: 30,
              total_tokens: 130,
              cost_usd: 0.00001,
            },
          }),
          { status: 201 },
        );
      }
      if (url === "/api/collection/500/purchase" && init?.method === "PUT") {
        purchasePayload = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            ...DETAIL.purchase!,
            ...purchasePayload,
          }),
          { status: 200 },
        );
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
        retailers={["HMV Japan", "Laced Records"]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={onChanged}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));

    // Section always renders even when 0 receipts exist
    expect(screen.getByText("Archived Receipts & Order Details (0)")).toBeInTheDocument();
    expect(screen.getByLabelText("Auto-read with AI")).toBeChecked();

    const fileInput = screen.getByLabelText("Attach receipt file") as HTMLInputElement;
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    await user.upload(fileInput, new File([pdfBytes], "direct-laced.pdf", { type: "application/pdf" }));

    await waitFor(() => {
      expect(attachPayload).toMatchObject({
        filename: "direct-laced.pdf",
        extract_ai: true,
      });
    });
    expect(await screen.findByText("Archived Receipts & Order Details (1)")).toBeInTheDocument();
    expect(screen.getByLabelText(/In-person \/ no receipt expected/i)).not.toBeChecked();

    const banner = screen.getByTestId("receipt-detected-banner");
    expect(within(banner).getByText(/Laced Records · \$48\.00 · 2026-10-05/)).toBeInTheDocument();

    await user.click(within(banner).getByRole("button", { name: "Apply to Purchase Ledger" }));
    await waitFor(() => {
      expect(purchasePayload).toMatchObject({
        price_usd: 48,
        retailer: "Laced Records",
        purchase_date: "2026-10-05",
        no_receipt: false,
      });
    });
    expect(screen.queryByTestId("receipt-detected-banner")).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("renders hero immediately from initialSummary while detail fetch is pending, then hydrates tracklist and palette", async () => {
    let resolveDetail!: (response: Response) => void;
    const deferredDetail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/collection/500") return deferredDetail;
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

    const summary: ReleaseSummary = {
      instance_id: DETAIL.instance_id,
      release_id: DETAIL.release_id,
      folder_id: DETAIL.folder_id,
      date_added: DETAIL.date_added,
      rating: DETAIL.rating,
      title: DETAIL.title,
      artists: DETAIL.artists,
      year: DETAIL.year,
      genres: DETAIL.genres,
      styles: DETAIL.styles,
      labels: DETAIL.labels,
      formats: DETAIL.formats,
      cover_image: DETAIL.cover_image,
      thumb: DETAIL.thumb,
      master_id: DETAIL.master_id,
      media_condition: DETAIL.media_condition,
      sleeve_condition: DETAIL.sleeve_condition,
      notes_text: DETAIL.notes_text,
      lowest_price: DETAIL.lowest_price,
      num_for_sale: DETAIL.num_for_sale,
      price_updated_at: DETAIL.price_updated_at,
      track_titles: DETAIL.track_titles,
      purchase: DETAIL.purchase,
      valuation: DETAIL.valuation,
    };

    const { container } = render(
      <ReleaseDetailPage
        releaseId={500}
        initialSummary={summary}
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

    expect(screen.getByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
    expect(screen.getByText("Choro Club")).toBeInTheDocument();
    expect(screen.getByText(/\$45\.00/)).toBeInTheDocument();
    expect(screen.queryByText("Loading release...")).not.toBeInTheDocument();
    // The summary's titles stand in for the tracklist, marked as loading, until the detail arrives
    const loadingList = screen.getByTestId("tracklist-loading");
    expect(within(loadingList).getByText("Undine")).toBeInTheDocument();
    expect(within(loadingList).getByRole("status")).toHaveTextContent("Loading track details…");
    expect(screen.getByTestId("open-pressing-studio-button")).toBeDisabled();

    resolveDetail(new Response(JSON.stringify(DETAIL), { status: 200 }));

    await waitFor(() => expect(screen.queryByTestId("tracklist-loading")).not.toBeInTheDocument());
    expect(screen.getByText("Undine")).toBeInTheDocument();
    await waitFor(() => {
      const heroBg = screen.getByTestId("release-hero-gradient");
      expect(heroBg.style.backgroundImage).toContain("#1e4b6b");
    });
    expect(screen.getByTestId("open-pressing-studio-button")).toBeEnabled();
    expect(container.querySelector('[class*="backdrop-blur"]')).toBeNull();
  });

  it("runs FLIP cover/title/veil transition from transitionOrigin and cleans up inline styles", async () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.tagName === "H1") {
          return {
            top: 120,
            left: 340,
            width: 400,
            height: 44,
            right: 740,
            bottom: 164,
            x: 340,
            y: 120,
            toJSON: () => ({}),
          } as DOMRect;
        }
        if (this.getAttribute("data-testid") === "release-hero-cover") {
          return {
            top: 90,
            left: 40,
            width: 256,
            height: 256,
            right: 296,
            bottom: 346,
            x: 40,
            y: 90,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          top: 0,
          left: 0,
          width: 0,
          height: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      });

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ...DETAIL,
            cover_image: null,
            thumb: null,
            cover_palette: {
              primary: "#1e4b6b",
              secondary: "#192842",
              accent: "#60b8e6",
              is_monochrome: false,
            },
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const summary: ReleaseSummary = {
      instance_id: DETAIL.instance_id,
      release_id: DETAIL.release_id,
      folder_id: DETAIL.folder_id,
      date_added: DETAIL.date_added,
      rating: DETAIL.rating,
      title: DETAIL.title,
      artists: DETAIL.artists,
      year: DETAIL.year,
      genres: DETAIL.genres,
      styles: DETAIL.styles,
      labels: DETAIL.labels,
      formats: DETAIL.formats,
      cover_image: null,
      thumb: null,
      master_id: DETAIL.master_id,
      media_condition: DETAIL.media_condition,
      sleeve_condition: DETAIL.sleeve_condition,
      notes_text: DETAIL.notes_text,
      lowest_price: DETAIL.lowest_price,
      num_for_sale: DETAIL.num_for_sale,
      price_updated_at: DETAIL.price_updated_at,
      track_titles: DETAIL.track_titles,
      purchase: DETAIL.purchase,
      valuation: DETAIL.valuation,
    };

    const origin: ReleaseTransitionOrigin = {
      releaseId: 500,
      cardRect: { top: 200, left: 60, width: 180, height: 260 },
      coverRect: { top: 210, left: 70, width: 160, height: 160 },
    };

    const baseScrollEl = document.createElement("div");
    const sourceCard = document.createElement("button");
    sourceCard.setAttribute("data-release-card", "500");
    const sourceCover = document.createElement("div");
    sourceCover.setAttribute("data-transition-cover", "");
    const sourceMedia = document.createElement("div");
    sourceMedia.setAttribute("data-transition-cover-media", "");
    sourceCover.appendChild(sourceMedia);
    sourceCard.appendChild(sourceCover);
    baseScrollEl.appendChild(sourceCard);
    document.body.appendChild(baseScrollEl);
    const baseScrollRef = createRef<HTMLDivElement>();
    (baseScrollRef as { current: HTMLDivElement | null }).current = baseScrollEl;

    const origRectImpl = rectSpy.getMockImplementation()!;
    rectSpy.mockImplementation(function (this: HTMLElement) {
      if (this === sourceCard) {
        return {
          top: 200,
          left: 60,
          width: 180,
          height: 260,
          right: 240,
          bottom: 460,
          x: 60,
          y: 200,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origRectImpl.call(this);
    });

    const onOpenAnimationEnd = vi.fn();
    try {
      render(
        <ReleaseDetailPage
          releaseId={500}
          initialSummary={summary}
          transitionOrigin={origin}
          baseScrollRef={baseScrollRef}
          onOpenAnimationEnd={onOpenAnimationEnd}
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

      const cover = screen.getByTestId("release-hero-cover");
      const title = screen.getByRole("heading", { name: "Aria OST" });
      const disc = screen.getByTestId("release-hero-vinyl-peek");
      const divider = screen.getByTestId("gatefold-divider");
      expect(cover.style.transform).toContain("translate3d(30px, 120px, 0)");
      expect(title.style.transform).toBe("");
      expect(sourceCover.style.visibility).toBe("hidden");
      expect(sourceMedia.style.visibility).toBe("hidden");
      expect(disc.style.visibility).toBe("hidden");
      expect(disc.style.opacity).toBe("0");
      expect(divider.className).toContain("gatefold-divider-enter-morph");

      // First rAF schedules second rAF so Frame 0 stays painted
      act(() => {
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const cb of batch) cb(16);
      });
      expect(cover.style.transform).toContain("translate3d(30px, 120px, 0)");

      // Second rAF starts the fluid cover-only glide
      act(() => {
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const cb of batch) cb(32);
      });
      expect(cover.style.transform).toBe("translate3d(0, 0, 0) scale(1)");
      expect(cover.style.transition).toContain("350ms cubic-bezier(0.24, 0.86, 0.24, 1)");

      // Disc must stay hidden while cover is mid-flight (t = 150ms < 350ms)
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(disc.style.visibility).toBe("hidden");
      expect(disc.style.opacity).toBe("0");

      // After landing (350ms+): cover clears and disc reveals
      act(() => {
        vi.advanceTimersByTime(320);
      });
      expect(cover.style.transform).toBe("");
      expect(sourceCover.style.visibility).toBe("");
      expect(sourceMedia.style.visibility).toBe("");
      expect(disc.style.visibility).toBe("");
      expect(onOpenAnimationEnd).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("release-hero-gradient").className).toContain("opacity-100");
    } finally {
      rectSpy.mockRestore();
      baseScrollEl.remove();
      vi.useRealTimers();
    }
  });

  it("uses direct transform-only WAAPI for cover open FLIP with zero box-shadow transition and zero 2-frame delay (F-07)", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const animCalls: Array<{ el: Element; keyframes: Keyframe[] }> = [];
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = vi.fn(function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    ): Animation {
      animCalls.push({ el: this, keyframes: Array.isArray(keyframes) ? keyframes : [] });
      return {
        cancel: vi.fn(),
        finished: Promise.resolve({} as Animation),
        onfinish: null,
      } as unknown as Animation;
    });

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("data-testid") === "release-hero-cover") {
          return {
            top: 90,
            left: 40,
            width: 256,
            height: 256,
            right: 296,
            bottom: 346,
            x: 40,
            y: 90,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          top: 0,
          left: 0,
          width: 0,
          height: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(DETAIL), { status: 200 })),
    );

    const summary: ReleaseSummary = {
      instance_id: DETAIL.instance_id,
      release_id: DETAIL.release_id,
      folder_id: DETAIL.folder_id,
      date_added: DETAIL.date_added,
      rating: DETAIL.rating,
      title: DETAIL.title,
      artists: DETAIL.artists,
      year: DETAIL.year,
      genres: DETAIL.genres,
      styles: DETAIL.styles,
      labels: DETAIL.labels,
      formats: DETAIL.formats,
      cover_image: null,
      thumb: null,
      master_id: DETAIL.master_id,
      media_condition: DETAIL.media_condition,
      sleeve_condition: DETAIL.sleeve_condition,
      notes_text: DETAIL.notes_text,
      lowest_price: DETAIL.lowest_price,
      num_for_sale: DETAIL.num_for_sale,
      price_updated_at: DETAIL.price_updated_at,
      track_titles: DETAIL.track_titles,
      purchase: DETAIL.purchase,
      valuation: DETAIL.valuation,
    };

    const origin: ReleaseTransitionOrigin = {
      releaseId: 500,
      cardRect: { top: 200, left: 60, width: 180, height: 260 },
      coverRect: { top: 210, left: 70, width: 160, height: 160 },
    };

    const onOpenAnimationEnd = vi.fn();
    try {
      render(
        <ReleaseDetailPage
          releaseId={500}
          initialSummary={summary}
          transitionOrigin={origin}
          onOpenAnimationEnd={onOpenAnimationEnd}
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

      const cover = screen.getByTestId("release-hero-cover");
      const coverCalls = animCalls.filter((c) => c.el === cover);
      // Starts immediately on frame 0 without waiting for 2 rAFs
      expect(coverCalls).toHaveLength(1);
      expect(coverCalls[0].keyframes[0].transform).toContain("translate3d(30px, 120px, 0)");
      expect(coverCalls[0].keyframes[1].transform).toBe("translate3d(0, 0, 0) scale(1)");
      expect(coverCalls[0].keyframes[0].boxShadow).toBeUndefined();
      expect(coverCalls[0].keyframes[1].boxShadow).toBeUndefined();
      expect(cover.style.boxShadow).toBe("");

      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(onOpenAnimationEnd).toHaveBeenCalledTimes(1);
    } finally {
      Element.prototype.animate = origAnimate;
      rectSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("plays in-place reverse close FLIP with eager cover art, disc tuck, and content fade", async () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const baseScrollEl = document.createElement("div");
    const baseMainEl = document.createElement("main");
    const destCard = document.createElement("button");
    destCard.setAttribute("data-release-card", "500");
    const destCover = document.createElement("div");
    destCover.setAttribute("data-transition-cover", "");
    const destMedia = document.createElement("div");
    destMedia.setAttribute("data-transition-cover-media", "");
    const destBadge = document.createElement("span");
    destBadge.setAttribute("data-card-badge", "");
    destCover.appendChild(destMedia);
    destCover.appendChild(destBadge);
    destCard.appendChild(destCover);
    baseMainEl.appendChild(destCard);
    baseScrollEl.appendChild(baseMainEl);
    document.body.appendChild(baseScrollEl);

    const baseScrollRef = createRef<HTMLDivElement>();
    (baseScrollRef as { current: HTMLDivElement | null }).current = baseScrollEl;

    const makeRect = (top: number, left: number, width: number, height: number): DOMRect =>
      ({
        top,
        left,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === baseScrollEl) return makeRect(64, 0, 1024, 704);
        if (this === destCard) return makeRect(220, 48, 180, 260);
        if (this === destCover) return makeRect(230, 58, 160, 160);
        if (this.getAttribute("data-testid") === "release-hero-cover") {
          return makeRect(100, 40, 256, 256);
        }
        return makeRect(0, 0, 0, 0);
      });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(DETAIL), { status: 200 })),
    );

    const summary: ReleaseSummary = {
      instance_id: DETAIL.instance_id,
      release_id: DETAIL.release_id,
      folder_id: DETAIL.folder_id,
      date_added: DETAIL.date_added,
      rating: DETAIL.rating,
      title: DETAIL.title,
      artists: DETAIL.artists,
      year: DETAIL.year,
      genres: DETAIL.genres,
      styles: DETAIL.styles,
      labels: DETAIL.labels,
      formats: DETAIL.formats,
      cover_image: DETAIL.cover_image,
      thumb: DETAIL.thumb,
      master_id: DETAIL.master_id,
      media_condition: DETAIL.media_condition,
      sleeve_condition: DETAIL.sleeve_condition,
      notes_text: DETAIL.notes_text,
      lowest_price: DETAIL.lowest_price,
      num_for_sale: DETAIL.num_for_sale,
      price_updated_at: DETAIL.price_updated_at,
      track_titles: DETAIL.track_titles,
      purchase: DETAIL.purchase,
      valuation: DETAIL.valuation,
    };

    const onCloseAnimationEnd = vi.fn();
    try {
      const { rerender } = render(
        <ReleaseDetailPage
          releaseId={500}
          initialSummary={summary}
          baseScrollRef={baseScrollRef}
          isClosing={false}
          onCloseAnimationEnd={onCloseAnimationEnd}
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

      const heroImg = screen.getByAltText("Aria OST");
      expect(heroImg.getAttribute("loading")).toBe("eager");
      expect(heroImg.getAttribute("decoding")).toBe("async");

      const vinylDisc = screen.getByTestId("release-hero-vinyl-peek");
      expect(vinylDisc.className).toContain("vinyl-disc");
      expect(vinylDisc.className).toContain("is-fanned");

      rerender(
        <ReleaseDetailPage
          releaseId={500}
          initialSummary={summary}
          baseScrollRef={baseScrollRef}
          isClosing
          onCloseAnimationEnd={onCloseAnimationEnd}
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

      expect(destCover.style.visibility).toBe("hidden");
      expect(destMedia.style.visibility).toBe("hidden");
      expect(destBadge.style.visibility).toBe("hidden");
      expect(baseMainEl.style.transform).toBe("scale(0.978)");
      expect(vinylDisc.style.transform).toBe("translateX(0) rotate(-26deg)");
      expect(vinylDisc.style.opacity).toBe("0");
      expect(screen.getByTestId("release-hero-meta").className).toContain("release-exit-content");
      expect(screen.getByTestId("gatefold-divider").className).toContain("gatefold-divider-exit");
      expect(screen.getByTestId("release-hero-gradient").className).toContain("opacity-0");

      act(() => {
        let guard = 0;
        while (rafCallbacks.length > 0 && guard < 10) {
          guard += 1;
          const batch = rafCallbacks.splice(0, rafCallbacks.length);
          for (const cb of batch) cb(guard * 16);
        }
      });
      const cover = screen.getByTestId("release-hero-cover");
      expect(cover.style.transform).toContain("translate3d(18px, 130px, 0)");
      expect(cover.style.transition).toContain("270ms cubic-bezier(0.28, 0.82, 0.24, 1)");
      expect(baseMainEl.style.transform).toBe("scale(1)");

      act(() => {
        vi.advanceTimersByTime(370);
      });
      expect(destCover.style.visibility).toBe("");
      expect(destMedia.style.visibility).toBe("");
      expect(destBadge.style.visibility).toBe("");
      expect(destBadge.className).toContain("card-badge-reveal");
      expect(baseMainEl.style.transform).toBe("");
      expect(onCloseAnimationEnd).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(160);
      });
      expect(destBadge.className).not.toContain("card-badge-reveal");
    } finally {
      rectSpy.mockRestore();
      baseScrollEl.remove();
      vi.useRealTimers();
    }
  });

  it("falls back to fade close when target card is absent and completes immediately on reduced motion", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(DETAIL), { status: 200 })),
    );

    const summary: ReleaseSummary = {
      instance_id: DETAIL.instance_id,
      release_id: DETAIL.release_id,
      folder_id: DETAIL.folder_id,
      date_added: DETAIL.date_added,
      rating: DETAIL.rating,
      title: DETAIL.title,
      artists: DETAIL.artists,
      year: DETAIL.year,
      genres: DETAIL.genres,
      styles: DETAIL.styles,
      labels: DETAIL.labels,
      formats: DETAIL.formats,
      cover_image: null,
      thumb: null,
      master_id: DETAIL.master_id,
      media_condition: DETAIL.media_condition,
      sleeve_condition: DETAIL.sleeve_condition,
      notes_text: DETAIL.notes_text,
      lowest_price: DETAIL.lowest_price,
      num_for_sale: DETAIL.num_for_sale,
      price_updated_at: DETAIL.price_updated_at,
      track_titles: DETAIL.track_titles,
      purchase: DETAIL.purchase,
      valuation: DETAIL.valuation,
    };

    const onCloseDone = vi.fn();
    try {
      render(
        <ReleaseDetailPage
          releaseId={500}
          initialSummary={summary}
          isClosing
          onCloseAnimationEnd={onCloseDone}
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

      act(() => {
        vi.advanceTimersByTime(220);
      });
      expect(onCloseDone).toHaveBeenCalledTimes(1);

      vi.stubGlobal("matchMedia", () => ({
        matches: true,
        media: "(prefers-reduced-motion: reduce)",
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
      const onCloseReduced = vi.fn();
      render(
        <ReleaseDetailPage
          releaseId={500}
          initialSummary={summary}
          isClosing
          onCloseAnimationEnd={onCloseReduced}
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
      expect(onCloseReduced).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("compensates Open and Close FLIP deltas by effective stageScale on mobile", async () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const baseScrollEl = document.createElement("div");
    const destCard = document.createElement("button");
    destCard.setAttribute("data-release-card", "500");
    const destCover = document.createElement("div");
    destCover.setAttribute("data-transition-cover", "");
    destCard.appendChild(destCover);
    baseScrollEl.appendChild(destCard);
    document.body.appendChild(baseScrollEl);

    const baseScrollRef = createRef<HTMLDivElement>();
    (baseScrollRef as { current: HTMLDivElement | null }).current = baseScrollEl;

    const makeRect = (top: number, left: number, width: number, height: number): DOMRect =>
      ({
        top,
        left,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const offsetSpy = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute("data-testid") === "release-hero-cover" ? 230 : 0;
      });

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === baseScrollEl) return makeRect(64, 0, 390, 780);
        if (this === destCard) return makeRect(400, 18, 160, 160);
        if (this === destCover) return makeRect(400, 18, 160, 160);
        if (this.getAttribute("data-testid") === "release-hero-cover") {
          // effectiveScale = 138 / 230 = 0.6
          return makeRect(100, 78, 138, 138);
        }
        return makeRect(0, 0, 0, 0);
      });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(DETAIL), { status: 200 })),
    );

    const summary: ReleaseSummary = {
      instance_id: DETAIL.instance_id,
      release_id: DETAIL.release_id,
      folder_id: DETAIL.folder_id,
      date_added: DETAIL.date_added,
      rating: DETAIL.rating,
      title: DETAIL.title,
      artists: DETAIL.artists,
      year: DETAIL.year,
      genres: DETAIL.genres,
      styles: DETAIL.styles,
      labels: DETAIL.labels,
      formats: DETAIL.formats,
      cover_image: null,
      thumb: null,
      master_id: DETAIL.master_id,
      media_condition: DETAIL.media_condition,
      sleeve_condition: DETAIL.sleeve_condition,
      notes_text: DETAIL.notes_text,
      lowest_price: DETAIL.lowest_price,
      num_for_sale: DETAIL.num_for_sale,
      price_updated_at: DETAIL.price_updated_at,
      track_titles: DETAIL.track_titles,
      purchase: DETAIL.purchase,
      valuation: DETAIL.valuation,
    };

    try {
      const { rerender } = render(
        <ReleaseDetailPage
          releaseId={500}
          initialSummary={summary}
          transitionOrigin={{
            releaseId: 500,
            cardRect: { top: 400, left: 18, width: 160, height: 160 },
            coverRect: { top: 400, left: 18, width: 160, height: 160 },
          }}
          baseScrollRef={baseScrollRef}
          isClosing={false}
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

      // Open FLIP: dx = (18 - 78) / 0.6 = -100, dy = (400 - 100) / 0.6 = 500
      const cover = screen.getByTestId("release-hero-cover");
      expect(cover.style.transform).toContain("translate3d(-100px, 500px, 0)");

      act(() => {
        vi.advanceTimersByTime(450);
      });

      rerender(
        <ReleaseDetailPage
          releaseId={500}
          initialSummary={summary}
          baseScrollRef={baseScrollRef}
          isClosing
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

      act(() => {
        let guard = 0;
        while (rafCallbacks.length > 0 && guard < 10) {
          guard += 1;
          const batch = rafCallbacks.splice(0, rafCallbacks.length);
          for (const cb of batch) cb(guard * 16);
        }
      });

      // Close FLIP: dx = (18 - 78) / 0.6 = -100, dy = (400 - 100) / 0.6 = 500
      expect(cover.style.transform).toContain("translate3d(-100px, 500px, 0)");
    } finally {
      offsetSpy.mockRestore();
      rectSpy.mockRestore();
      baseScrollEl.remove();
      vi.useRealTimers();
    }
  });

  it("orchestrates 4-beat sibling switch: retracts discs and exits sleeve before switching, then holds incoming discs until landed", async () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const origAnimate = Element.prototype.animate;
    const animRecords: Array<{ el: Element; keyframes: Keyframe[]; resolve: () => void }> = [];
    Element.prototype.animate = vi.fn(function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    ): Animation {
      let resolveFinished!: () => void;
      const finished = new Promise<Animation>((resolve) => {
        resolveFinished = () => resolve({} as Animation);
      });
      const rec = {
        el: this,
        keyframes: Array.isArray(keyframes) ? keyframes : [],
        resolve: resolveFinished,
      };
      animRecords.push(rec);
      return {
        finished,
        cancel: vi.fn(),
        finish: () => resolveFinished(),
        play: vi.fn(),
        pause: vi.fn(),
        onfinish: null,
        oncancel: null,
      } as unknown as Animation;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const id = Number(String(input).split("/").pop());
        return new Response(
          JSON.stringify({ ...DETAIL, release_id: id, title: `Release ${id}`, cover_image: null, thumb: null }),
          { status: 200 },
        );
      }),
    );

    const makeSummary = (id: number): ReleaseSummary => ({
      instance_id: id,
      release_id: id,
      folder_id: 1,
      date_added: "2026-10-01T00:00:00Z",
      rating: 4,
      title: `Release ${id}`,
      artists: ["Choro Club"],
      year: 2026,
      genres: ["Stage & Screen"],
      styles: ["Anison"],
      labels: [{ name: "FlyingDog", catno: "FD-1" }],
      formats: [{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }],
      cover_image: null,
      thumb: null,
      master_id: null,
      media_condition: null,
      sleeve_condition: null,
      notes_text: null,
      lowest_price: 55,
      num_for_sale: 4,
      price_updated_at: null,
      track_titles: ["Undine"],
      purchase: null,
      valuation: DETAIL.valuation,
    });

    let activeId = 500;
    const onSelectRelease = vi.fn((nextId: number) => {
      activeId = nextId;
    });

    try {
      const { rerender } = render(
        <ReleaseDetailPage
          releaseId={activeId}
          initialSummary={makeSummary(500)}
          backLabel="Collection"
          navReleaseIds={[400, 500, 600]}
          folders={[{ folder_id: 1, name: "Uncategorized", count: 3 }]}
          fields={[]}
          retailers={[]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={onSelectRelease}
          onChanged={vi.fn()}
        />,
      );

      // Click Next > — Beat 1 (retract discs) runs first; onSelectRelease must NOT fire yet
      fireEvent.click(screen.getByLabelText("Next release"));
      expect(onSelectRelease).not.toHaveBeenCalled();
      expect(screen.getByTestId("release-hero-meta").className).toContain(
        "release-exit-sibling-next",
      );
      expect(screen.getByTestId("gatefold-divider").className).toContain("gatefold-divider-exit");

      // Finish Beat 1 disc retract (safety timeout in VinylStage is 195ms)
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
      });

      // Beat 2 sleeve exit WAAPI animation runs on release-hero-cover; still not switched yet
      const exitCoverAnim = animRecords.find(
        (r) => r.el.getAttribute("data-testid") === "release-hero-cover",
      );
      expect(exitCoverAnim).toBeDefined();
      expect(onSelectRelease).not.toHaveBeenCalled();

      // Finish Beat 2 sleeve exit -> triggers onSelectRelease(600)
      await act(async () => {
        exitCoverAnim!.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(onSelectRelease).toHaveBeenCalledWith(600);

      // Re-render with release 600 (Beat 3: sleeve enters from right, discs stay hidden)
      rerender(
        <ReleaseDetailPage
          releaseId={600}
          initialSummary={makeSummary(600)}
          backLabel="Collection"
          navReleaseIds={[400, 500, 600]}
          folders={[{ folder_id: 1, name: "Uncategorized", count: 3 }]}
          fields={[]}
          retailers={[]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={onSelectRelease}
          onChanged={vi.fn()}
        />,
      );

      const newCover = screen.getByTestId("release-hero-cover");
      const newDisc = screen.getByTestId("release-hero-vinyl-peek");
      const enterCoverAnims = animRecords.filter(
        (r) => r.el === newCover && r !== exitCoverAnim,
      );
      expect(enterCoverAnims.length).toBeGreaterThanOrEqual(1);
      const enterCoverAnim = enterCoverAnims[enterCoverAnims.length - 1]!;
      expect(String(enterCoverAnim.keyframes[0]?.transform)).toContain("translate3d(");
      expect(String(enterCoverAnim.keyframes[0]?.transform)).not.toContain("translate3d(-");
      expect(enterCoverAnim.keyframes[1]?.transform).toBe("translate3d(0, 0, 0) scale(1)");
      expect(enterCoverAnim.keyframes[0]?.boxShadow).toBeUndefined();
      expect(enterCoverAnim.keyframes[1]?.boxShadow).toBeUndefined();
      expect(newDisc.style.visibility).toBe("hidden");
      expect(newDisc.style.opacity).toBe("0");

      act(() => {
        vi.advanceTimersByTime(360);
      });
      expect(newDisc.style.visibility).toBe("");
    } finally {
      Element.prototype.animate = origAnimate;
      vi.useRealTimers();
    }
  });

  it("renders multi-LP discs back-to-front in an isolated stage, uses fill:both without opacity-transition flash on retract/fan-out, and prevents stale pulled-forward disc leaks across sibling switches", async () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const origAnimate = Element.prototype.animate;
    interface AnimRec {
      el: Element;
      keyframes: Keyframe[];
      options: KeyframeAnimationOptions;
      cancelled: boolean;
      cancel: ReturnType<typeof vi.fn>;
      anim: Animation;
      resolveFinished: () => void;
    }
    const animRecords: AnimRec[] = [];
    const activeByEl = new WeakMap<Element, AnimRec[]>();
    const origGetAnimations = Element.prototype.getAnimations;
    Element.prototype.getAnimations = function (this: Element) {
      return (activeByEl.get(this) ?? []).filter((r) => !r.cancelled).map((r) => r.anim);
    };
    Element.prototype.animate = vi.fn(function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ): Animation {
      let resolveFinished!: () => void;
      const finished = new Promise<Animation>((resolve) => {
        resolveFinished = () => resolve({} as Animation);
      });
      const rec: AnimRec = {
        el: this,
        keyframes: Array.isArray(keyframes) ? keyframes : [],
        options: typeof options === "number" ? { duration: options } : (options ?? {}),
        cancelled: false,
        cancel: vi.fn(),
        anim: {} as Animation,
        resolveFinished,
      };
      rec.cancel.mockImplementation(() => {
        rec.cancelled = true;
      });
      rec.anim = {
        finished,
        cancel: rec.cancel,
        finish: () => resolveFinished(),
        play: vi.fn(),
        pause: vi.fn(),
        onfinish: null,
        oncancel: null,
      } as unknown as Animation;
      animRecords.push(rec);
      const list = activeByEl.get(this) ?? [];
      list.push(rec);
      activeByEl.set(this, list);
      return rec.anim;
    });

    const makeBoxSummary = (id: number, qty: number, text: string): ReleaseSummary => ({
      instance_id: id,
      release_id: id,
      folder_id: 1,
      date_added: "2026-10-01T00:00:00Z",
      rating: 5,
      title: `Release ${id}`,
      artists: ["Various Artists"],
      year: 2025,
      genres: ["Stage & Screen"],
      styles: ["Soundtrack"],
      labels: [{ name: "Test Label", catno: `TL-${id}` }],
      formats: [{ name: "Vinyl", qty: String(qty), text, descriptions: qty >= 4 ? ["Box Set", "LP"] : ["LP"] }],
      cover_image: null,
      thumb: null,
      master_id: null,
      media_condition: null,
      sleeve_condition: null,
      notes_text: null,
      lowest_price: 85,
      num_for_sale: 3,
      price_updated_at: null,
      track_titles: ["Track A1"],
      purchase: null,
      valuation: DETAIL.valuation,
    });

    const summary6 = makeBoxSummary(102, 6, "Gold / Crimson / Cobalt / Emerald / Violet / Silver");
    const summary3 = makeBoxSummary(103, 3, "Red / White / Blue");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const id = Number(String(input).split("/").pop());
        const base = id === 102 ? summary6 : summary3;
        return new Response(
          JSON.stringify({ ...DETAIL, ...base, release_id: id, tracklist: DETAIL.tracklist, price_history: [] }),
          { status: 200 },
        );
      }),
    );

    const onSelectRelease = vi.fn();
    try {
      const { container, rerender } = render(
        <ReleaseDetailPage
          releaseId={102}
          initialSummary={summary6}
          backLabel="Collection"
          navReleaseIds={[102, 103]}
          folders={[{ folder_id: 1, name: "Uncategorized", count: 2 }]}
          fields={[]}
          retailers={[]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={onSelectRelease}
          onChanged={vi.fn()}
        />,
      );

      // 1. Back-to-front DOM order + isolated stacking context + strictly decreasing z-index
      const stage = container.querySelector<HTMLElement>(".sleeve-stage")!;
      expect(stage.style.isolation).toBe("isolate");
      const discNodes = Array.from(stage.querySelectorAll<HTMLElement>("[data-disc-idx]"));
      expect(discNodes.map((n) => Number(n.getAttribute("data-disc-idx")))).toEqual([5, 4, 3, 2, 1, 0]);
      expect(discNodes.map((n) => Number(n.style.zIndex))).toEqual([9, 10, 11, 12, 13, 14]);
      expect(stage.lastElementChild?.getAttribute("data-testid")).toBe("release-hero-cover");

      // 2. Fan-out uses fill: "both" and commits resting opacity/class BEFORE cancelling WAAPI
      const fanTransformAnims = animRecords.filter(
        (r) => r.el.hasAttribute("data-disc-idx") && r.keyframes.some((k) => "transform" in k),
      );
      expect(fanTransformAnims).toHaveLength(6);
      for (const rec of fanTransformAnims) {
        expect(rec.options.fill).toBe("both");
      }
      const d0Fan = fanTransformAnims.find((r) => r.el.getAttribute("data-disc-idx") === "0")!;
      let opacityWhenCancelled = "";
      let isFannedWhenCancelled = false;
      d0Fan.cancel.mockImplementation(() => {
        d0Fan.cancelled = true;
        opacityWhenCancelled = (d0Fan.el as HTMLElement).style.opacity;
        isFannedWhenCancelled = d0Fan.el.classList.contains("is-fanned");
      });
      // Finish all fan-out animations
      for (const rec of fanTransformAnims) {
        act(() => {
          rec.anim.onfinish?.({} as AnimationPlaybackEvent);
        });
      }
      expect(opacityWhenCancelled).toBe("1");
      expect(isFannedWhenCancelled).toBe(true);

      // Flush rAFs so inline opacity/transition clear cleanly after resting state painted
      act(() => {
        while (rafCallbacks.length > 0) {
          const batch = rafCallbacks.splice(0, rafCallbacks.length);
          for (const cb of batch) cb(16);
        }
      });

      // 3. Pull back disc (LP 6, idx 5) forward, verify it reaches zIndex 30 while others stay 14..10
      const swatch5 = container.querySelector<HTMLButtonElement>('[data-swatch-idx="5"]')!;
      fireEvent.click(swatch5);
      const d5El = stage.querySelector<HTMLElement>('[data-disc-idx="5"]')!;
      const d5PullAnims = animRecords.filter((r) => r.el === d5El && !r.cancelled);
      expect(d5PullAnims.length).toBeGreaterThan(0);
      act(() => {
        d5PullAnims[d5PullAnims.length - 1].anim.onfinish?.({} as AnimationPlaybackEvent);
      });
      expect(d5El.style.zIndex).toBe("30");
      expect(d5El.classList.contains("is-front")).toBe(true);

      // 4. Click Next >: Beat 1 retract disables opacity transition, uses fill:"both", keeps d0..d4 behind cover and d5 at 30 until apex
      const retractStartCount = animRecords.length;
      fireEvent.click(screen.getByLabelText("Next release"));
      for (let i = 0; i < 5; i++) {
        const el = stage.querySelector<HTMLElement>(`[data-disc-idx="${i}"]`)!;
        expect(el.style.zIndex).toBe(String(14 - i));
        expect(el.style.transition).toBe("none");
        expect(Number(el.style.opacity)).toBeGreaterThan(0);
        const retractRec = animRecords.slice(retractStartCount).find((r) => r.el === el)!;
        expect(retractRec.options.fill).toBe("both");
      }
      expect(d5El.style.zIndex).toBe("30");
      const d5P1 = animRecords.slice(retractStartCount).find((r) => r.el === d5El)!;
      expect(d5P1.options.fill).toBe("both");
      act(() => {
        d5P1.anim.onfinish?.({} as AnimationPlaybackEvent);
      });
      expect(d5El.style.zIndex).toBe("9");
      expect(d5El.classList.contains("is-front")).toBe(false);
      const d5RetractAnims = animRecords.slice(retractStartCount).filter((r) => r.el === d5El);
      const d5P2 = d5RetractAnims[d5RetractAnims.length - 1]!;
      expect(d5P2.options.fill).toBe("both");

      // Finish Beat 1 and Beat 2
      await act(async () => {
        vi.advanceTimersByTime(360);
        await Promise.resolve();
      });
      const exitCoverAnim = animRecords
        .slice(retractStartCount)
        .find((r) => r.el.getAttribute("data-testid") === "release-hero-cover")!;
      await act(async () => {
        exitCoverAnim.resolveFinished();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(onSelectRelease).toHaveBeenCalledWith(103);

      // 5. Switch to 3LP release 103: no stale activeDiscIdx/is-front/is-fanned leak while cover is flying in
      rerender(
        <ReleaseDetailPage
          releaseId={103}
          initialSummary={summary3}
          backLabel="Collection"
          navReleaseIds={[102, 103]}
          folders={[{ folder_id: 1, name: "Uncategorized", count: 2 }]}
          fields={[]}
          retailers={[]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={onSelectRelease}
          onChanged={vi.fn()}
        />,
      );
      const newDiscs = Array.from(container.querySelectorAll<HTMLElement>("[data-disc-idx]"));
      expect(newDiscs.map((n) => Number(n.getAttribute("data-disc-idx")))).toEqual([2, 1, 0]);
      for (const el of newDiscs) {
        expect(el.classList.contains("is-front")).toBe(false);
        expect(el.classList.contains("is-fanned")).toBe(false);
        expect(el.style.visibility).toBe("hidden");
        expect(el.style.opacity).toBe("0");
        expect(el.style.zIndex).toBe(String(14 - Number(el.getAttribute("data-disc-idx"))));
      }
    } finally {
      Element.prototype.animate = origAnimate;
      Element.prototype.getAnimations = origGetAnimations;
      vi.useRealTimers();
    }
  });

  it("supports inline LP tracklist switching, desktop disc focus panel, mobile bottom sheet, and Escape-to-tuck", async () => {
    const multiLpDetail: ReleaseDetail = {
      ...DETAIL,
      release_id: 777,
      title: "Panty & Stocking OST",
      formats: [
        { name: "Vinyl", qty: "1", text: "Clear Pink", descriptions: ["LP"] },
        { name: "Vinyl", qty: "1", text: "Clear Purple", descriptions: ["LP"] },
      ],
      tracklist: [
        { position: "A1", title: "Theme Alpha", duration: "3:12", type: "track" },
        { position: "B1", title: "Theme Beta", duration: "2:55", type: "track" },
        { position: "C1", title: "Theme Gamma", duration: "4:01", type: "track" },
        { position: "D1", title: "Theme Delta", duration: "3:44", type: "track" },
      ],
      price_history: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(multiLpDetail), { status: 200 })),
    );

    const onBack = vi.fn();
    const user = userEvent.setup();

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    const onDiscFocusChange = vi.fn();
    try {
      const { container } = render(
        <ReleaseDetailPage
          releaseId={777}
          backLabel="Collection"
          folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
          fields={[]}
          retailers={["HMV Japan"]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={onBack}
          onDiscFocusChange={onDiscFocusChange}
          onSelectRelease={vi.fn()}
          onChanged={vi.fn()}
        />,
      );

      expect(await screen.findByRole("heading", { name: "Panty & Stocking OST" })).toBeInTheDocument();
      expect(screen.getByText("Theme Alpha")).toBeInTheDocument();
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("mobile-disc-tracklist-sheet")).not.toBeInTheDocument();
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "false");
      expect(screen.getByTestId("stage-cover-actions")).toHaveAttribute("data-collapsed", "false");
      expect(screen.getByTestId("stage-swatch-controls")).toHaveAttribute("data-collapsed", "false");

      // Clicking an inline LP pill in Overview pulls that disc to the foreground and enters Disc-Focused Mode
      const inlineSwitcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
      await user.click(inlineSwitcher.querySelector('[data-tracklist-lp="1"]')!);
      const desktopPanel = await screen.findByTestId("disc-focus-panel");
      const mobileSheet = screen.getByTestId("mobile-disc-tracklist-sheet");
      expect(container.querySelector<HTMLElement>('[data-disc-idx="1"]')).toHaveAttribute(
        "data-disc-layer",
        "foreground",
      );
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).not.toBeNull();
      expect(within(mobileSheet).getByRole("group", { name: "Switch active disc" })).toBeInTheDocument();
      // Flip and put-back live in the stage control block, not in either tracklist panel
      expect(stageDiscControls().getByRole("button", { name: "Flip to Side D" })).toBeInTheDocument();
      expect(stageDiscControls().getByRole("button", { name: "Put disc back" })).toBeInTheDocument();
      expect(within(desktopPanel).queryByRole("button", { name: /Flip to|Put disc back/i })).not.toBeInTheDocument();
      expect(within(mobileSheet).queryByRole("button", { name: /Flip to|Put disc back/i })).not.toBeInTheDocument();
      // On desktop/iPad landscape (>= 640px), focusing a disc keeps top chrome visible
      expect(onDiscFocusChange).toHaveBeenLastCalledWith(false);
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "false");
      expect(screen.getByTestId("stage-cover-actions")).toHaveAttribute("data-collapsed", "true");
      expect(screen.getByTestId("stage-swatch-controls")).toHaveAttribute("data-collapsed", "true");
      expect(mobileSheet.style.getPropertyValue("--focused-stage-clear")).toMatch(/^\d+px$/);
      expect(mobileSheet.style.backgroundImage).toMatch(/linear-gradient/i);
      expect(mobileSheet.style.backgroundImage).toMatch(/radial-gradient/i);
      expect(desktopPanel).toHaveTextContent("LP 2 of 2");
      expect(desktopPanel).toHaveTextContent("Clear Purple");
      expect(desktopPanel).toHaveTextContent("Theme Gamma");
      expect(mobileSheet).toHaveTextContent("Panty & Stocking OST");
      expect(mobileSheet).toHaveTextContent("Clear Purple");
      expect(mobileSheet).toHaveTextContent("Theme Gamma");

      // Resizing to mobile (< 640px) while disc is focused collapses top chrome
      await act(async () => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
        window.dispatchEvent(new Event("resize"));
      });
      expect(onDiscFocusChange).toHaveBeenLastCalledWith(true);
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "true");

      // Clicking All inside the focused switcher updates BOTH headers to album overview while keeping LP 2 pulled out
      const disc1El = container.querySelector<HTMLElement>('[data-disc-idx="1"]')!;
      expect(disc1El).toHaveAttribute("data-disc-layer", "foreground");
      await user.click(within(desktopPanel).getByRole("button", { name: "All" }));
      expect(desktopPanel).toHaveTextContent("All 2 LPs");
      expect(desktopPanel).toHaveTextContent("Inspecting LP 2");
      expect(within(desktopPanel).getByRole("heading", { level: 2 })).toHaveTextContent(
        "Panty & Stocking OST",
      );
      expect(within(desktopPanel).getByRole("heading", { level: 2 })).not.toHaveTextContent(
        "Clear Purple",
      );
      expect(mobileSheet).toHaveTextContent("All 2 LPs");
      expect(mobileSheet).toHaveTextContent("Inspecting LP 2");
      expect(mobileSheet).toHaveTextContent("Panty & Stocking OST");
      expect(mobileSheet).not.toHaveTextContent("Clear Purple");
      expect(disc1El).toHaveAttribute("data-disc-layer", "foreground");

      // Switching back to LP 1 inside the mobile sheet restores individual disc headers on both focused views
      await user.click(mobileSheet.querySelector('[data-tracklist-lp="0"]')!);
      expect(desktopPanel).toHaveTextContent("LP 1 of 2");
      expect(within(desktopPanel).getByRole("heading", { level: 2 })).toHaveTextContent(
        "Clear Pink",
      );
      expect(desktopPanel).toHaveTextContent("Theme Alpha");
      expect(mobileSheet).toHaveTextContent("LP 1");
      expect(mobileSheet).toHaveTextContent("Clear Pink");
      expect(mobileSheet).toHaveTextContent("Theme Alpha");

      // Escape tucks the focused disc back and restores chrome before navigating away
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("mobile-disc-tracklist-sheet")).not.toBeInTheDocument();
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).toBeNull();
      expect(onDiscFocusChange).toHaveBeenLastCalledWith(false);
      expect(screen.getByTestId("detail-top-bar-shell")).toHaveAttribute("data-collapsed", "false");
      expect(screen.getByTestId("stage-cover-actions")).toHaveAttribute("data-collapsed", "false");
      expect(screen.getByTestId("stage-swatch-controls")).toHaveAttribute("data-collapsed", "false");
      expect(onBack).not.toHaveBeenCalled();

      // Second Escape closes the detail page normally
      fireEvent.keyDown(window, { key: "Escape" });
      expect(onBack).toHaveBeenCalledTimes(1);

      // Re-open focus on mobile and tuck the disc back from the stage control block
      await user.click(container.querySelector<HTMLButtonElement>('[data-swatch-idx="0"]')!);
      expect(await screen.findByTestId("mobile-disc-tracklist-sheet")).toBeInTheDocument();
      expect(onDiscFocusChange).toHaveBeenLastCalledWith(true);
      await user.click(screen.getByRole("button", { name: "Put disc back" }));
      expect(screen.queryByTestId("mobile-disc-tracklist-sheet")).not.toBeInTheDocument();
      expect(onDiscFocusChange).toHaveBeenLastCalledWith(false);
      expect(container.querySelector('[class*="backdrop-blur"]')).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("omits legacy Find Previews button when tracks lack previews while keeping external listen link", async () => {
    const detailWithExternalLink: ReleaseDetail = {
      ...DETAIL,
      cover_image: null,
      thumb: null,
      external_listen_url: "https://open.spotify.com/album/demo123",
      external_listen_label: "Spotify",
      plex_url: "https://app.plex.tv/desktop/#!/server/abc/details?key=%2Flibrary%2Fmetadata%2F7",
      plex_app_url: "plex://libraries/abc/album/7",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(detailWithExternalLink), { status: 200 })),
    );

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
    expect(screen.getByText("Undine")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Find Previews/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Listen on Spotify/i })).toHaveAttribute(
      "href",
      "https://open.spotify.com/album/demo123",
    );

    // iPhones and iPads open the album in the Plex app instead of Plex Web
    const plexLink = screen.getByRole("link", { name: /Play on Plex/i });
    expect(plexLink.getAttribute("href")).toMatch(/^https:\/\/app\.plex\.tv\//);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone)");
    cleanup();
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
    const appLink = await screen.findByRole("link", { name: /Play on Plex/i });
    expect(appLink).toHaveAttribute(
      "href",
      "plex://libraries/abc/album/7",
    );
    expect(appLink).not.toHaveAttribute("target");
  });

  it("keeps the listen links when one disc of a double LP is pulled out", async () => {
    const doubleLpOnPlex: ReleaseDetail = {
      ...DETAIL,
      release_id: 778,
      title: "Demo Double LP",
      formats: [
        { name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP"] },
        { name: "Vinyl", qty: "1", text: "White", descriptions: ["LP"] },
      ],
      tracklist: [
        { position: "A1", title: "Harbor Lights", duration: "3:12", type: "track" },
        { position: "B1", title: "Paper Kites", duration: "2:55", type: "track" },
        { position: "C1", title: "Low Tide", duration: "4:01", type: "track" },
        { position: "D1", title: "Night Ferry", duration: "3:44", type: "track" },
      ],
      price_history: [],
      external_listen_url: "https://open.spotify.com/album/demo123",
      external_listen_label: "Spotify",
      plex_url: "https://app.plex.tv/desktop/#!/server/abc/details?key=%2Flibrary%2Fmetadata%2F7",
      plex_app_url: "plex://libraries/abc/album/7",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(doubleLpOnPlex), { status: 200 })),
    );
    const user = userEvent.setup();
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    try {
      render(
        <ReleaseDetailPage
          releaseId={778}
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
      expect(await screen.findByRole("heading", { name: "Demo Double LP" })).toBeInTheDocument();

      const inlineSwitcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
      await user.click(inlineSwitcher.querySelector('[data-tracklist-lp="1"]')!);
      const panel = await screen.findByTestId("disc-focus-panel");
      expect(within(panel).getByRole("link", { name: /Play on Plex/i }).getAttribute("href")).toMatch(
        /^https:\/\/app\.plex\.tv\//,
      );
      expect(within(panel).getByRole("link", { name: /Listen on Spotify/i })).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });

  it("collapses Videos section by default, toggles open/closed, and resets when switching releases", async () => {
    const detail500: ReleaseDetail = {
      ...DETAIL,
      release_id: 500,
      title: "Aria OST",
      cover_image: null,
      thumb: null,
      videos: [
        { title: "Undine MV", url: "https://example.invalid/undine-mv" },
        { title: "Live Recording", url: "https://example.invalid/live-rec" },
      ],
    };
    const detail501: ReleaseDetail = {
      ...DETAIL,
      release_id: 501,
      title: "Aria Natural OST",
      cover_image: null,
      thumb: null,
      videos: [{ title: "Euphoria Clip", url: "https://example.invalid/euphoria-clip" }],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/collection/500") {
          return new Response(JSON.stringify(detail500), { status: 200 });
        }
        if (url === "/api/collection/501") {
          return new Response(JSON.stringify(detail501), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const onSelectRelease = vi.fn();
    const user = userEvent.setup();
    const commonProps = {
      backLabel: "Collection",
      navReleaseIds: [500, 501],
      folders: [{ folder_id: 1, name: "Uncategorized", count: 2 }],
      fields: [],
      retailers: ["HMV Japan"],
      fxRates: { USD: 1 },
      discogsConfigured: true,
      onBack: vi.fn(),
      onSelectRelease,
      onChanged: vi.fn(),
    };

    const { rerender } = render(<ReleaseDetailPage releaseId={500} {...commonProps} />);

    expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
    const toggle1 = screen.getByRole("button", { name: "Videos (2)" });
    expect(toggle1).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Undine MV" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Live Recording" })).not.toBeInTheDocument();

    // Expand
    await user.click(toggle1);
    expect(toggle1).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Undine MV" })).toHaveAttribute(
      "href",
      "https://example.invalid/undine-mv",
    );
    expect(screen.getByRole("link", { name: "Live Recording" })).toHaveAttribute(
      "href",
      "https://example.invalid/live-rec",
    );

    // Collapse again
    await user.click(toggle1);
    expect(toggle1).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Undine MV" })).not.toBeInTheDocument();

    // Re-open and switch releases
    await user.click(toggle1);
    expect(screen.getByRole("link", { name: "Undine MV" })).toBeInTheDocument();
    await user.click(screen.getByLabelText("Next release"));
    expect(onSelectRelease).toHaveBeenCalledWith(501);

    rerender(<ReleaseDetailPage releaseId={501} {...commonProps} />);
    expect(await screen.findByRole("heading", { name: "Aria Natural OST" })).toBeInTheDocument();
    const toggle2 = screen.getByRole("button", { name: "Videos (1)" });
    expect(toggle2).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Euphoria Clip" })).not.toBeInTheDocument();

    await user.click(toggle2);
    expect(toggle2).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Euphoria Clip" })).toHaveAttribute(
      "href",
      "https://example.invalid/euphoria-clip",
    );
  });

  it("defaults multi-LP tracklists to All sides, syncs preview play with disc pull/flip, keeps audio alive on Put Disc Back, and supports manual flip", async () => {
    class FakeAudio {
      static instances: FakeAudio[] = [];
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      constructor() {
        FakeAudio.instances.push(this);
      }
      addEventListener(event: string, cb: () => void) {
        (this.listeners[event] ??= []).push(cb);
      }
      emit(event: string) {
        if (event === "ended") this.paused = true;
        for (const cb of this.listeners[event] ?? []) cb();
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

    vi.stubGlobal("Audio", FakeAudio);
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    const multiLpDetail: ReleaseDetail = {
      ...DETAIL,
      release_id: 888,
      title: "Synth Anthology",
      cover_image: null,
      thumb: null,
      formats: [
        { name: "Vinyl", qty: "1", text: "Ruby Red", descriptions: ["LP"] },
        { name: "Vinyl", qty: "1", text: "Cobalt Blue", descriptions: ["LP"] },
      ],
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
      price_history: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(multiLpDetail), { status: 200 })),
    );

    const user = userEvent.setup();
    try {
      const { container } = render(
        <ReleaseDetailPage
          releaseId={888}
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

      expect(await screen.findByRole("heading", { name: "Synth Anthology" })).toBeInTheDocument();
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
      expect(disc0.querySelectorAll(".vinyl-disc-surface")).toHaveLength(1);
      expect(disc1.querySelectorAll(".vinyl-disc-surface")).toHaveLength(1);
      expect(disc0.querySelectorAll("svg[data-finish]")).toHaveLength(1);
      expect(disc1.querySelectorAll("svg[data-finish]")).toHaveLength(1);
      expect(disc0.querySelectorAll(".disc-rotor")).toHaveLength(1);
      expect(disc1.querySelectorAll(".disc-rotor")).toHaveLength(1);
      expect(flipper0).toHaveAttribute("data-disc-face", "front");
      expect(flipper1).toHaveAttribute("data-disc-face", "front");

      // Play Side B -> pulls LP 1 foreground, fast spin, back face, Flip button DISABLED while playing
      await user.click(screen.getByRole("button", { name: "Preview Noon" }));
      const desktopPanel = await screen.findByTestId("disc-focus-panel");
      expect(desktopPanel).toHaveTextContent("LP 1 of 2");
      expect(disc0).toHaveAttribute("data-disc-layer", "foreground");
      expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
      expect(within(desktopPanel).getByRole("button", { name: "Pause Noon" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await waitFor(() => expect(flipper0).toHaveAttribute("data-disc-face", "back"), {
        timeout: 1500,
      });
      const flipWhilePlaying = stageDiscControls().getByRole("button", { name: "Flip to Side A" });
      expect(flipWhilePlaying).toBeDisabled();
      expect(flipWhilePlaying).toHaveAttribute("title", "Pause preview before flipping disc");

      // Switch focus to LP 2 chip while LP 1 plays -> LP 1 returns to sleeve spinning fast on Side B, LP 2 foreground idle (Flip ENABLED)
      await user.click(desktopPanel.querySelector('[data-tracklist-lp="1"]')!);
      expect(desktopPanel).toHaveTextContent("LP 2 of 2");
      expect(disc1).toHaveAttribute("data-disc-layer", "foreground");
      expect(disc1).toHaveAttribute("data-disc-spinning", "idle");
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc0).toHaveAttribute("data-disc-spinning", "fast");
      expect(flipper0).toHaveAttribute("data-disc-face", "back");
      expect(container.querySelector(".is-playing-behind")).toBeNull();
      expect(container.querySelector("[data-disc-reorienting]")).toBeNull();
      expect(stageDiscControls().getByRole("button", { name: "Flip to Side D" })).toBeEnabled();

      // Clicking Put Disc Back on LP 2 returns LP 2 to sleeve (no promotion!), keeps audio playing on LP 1, and opens overview filtered to LP 1
      const noonAudio = FakeAudio.instances[FakeAudio.instances.length - 1];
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

      // Pausing LP 1 while tucked in sleeve slows it to idle without changing layer or face
      act(() => {
        noonAudio.pause();
      });
      await waitFor(() => expect(disc0).toHaveAttribute("data-disc-spinning", "idle"));
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(flipper0).toHaveAttribute("data-disc-face", "back");

      // Natural track ended on B1 while LP 1 is in sleeve -> auto-advances to C1 (LP 2 front) and resets LP 1 to front
      act(() => {
        noonAudio.emit("ended");
      });
      await waitFor(() => expect(flipper0).toHaveAttribute("data-disc-face", "front"));
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(noonAudio.src).toContain("/c1.m4a");

      // Open LP 1, play Side B, pause, then verify Flip button becomes enabled and toggles cleanly
      await user.click(container.querySelector('[data-swatch-idx="0"]')!);
      const panelBack = await screen.findByTestId("disc-focus-panel");
      await user.click(within(panelBack).getByRole("button", { name: "Preview Noon" }));
      await waitFor(() => expect(flipper0).toHaveAttribute("data-disc-face", "back"), {
        timeout: 2000,
      });
      expect(stageDiscControls().getByRole("button", { name: "Flip to Side A" })).toBeDisabled();

      const noonAudio2 = FakeAudio.instances[FakeAudio.instances.length - 1];
      act(() => {
        noonAudio2.pause();
      });
      const flipWhilePaused = await stageDiscControls().findByRole("button", { name: "Flip to Side A" });
      await waitFor(() => expect(flipWhilePaused).toBeEnabled());
      await user.click(flipWhilePaused);
      expect(flipper0).toHaveAttribute("data-disc-face", "front");
      await user.click(stageDiscControls().getByRole("button", { name: "Flip to Side B" }));
      expect(flipper0).toHaveAttribute("data-disc-face", "back");

      // Natural track ended on B1 while LP 1 IS foreground -> auto-advances to LP 2 (C1)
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

      // Start LP 2 Side D -> LP 2 foreground fast on back, LP 1 sleeve idle on front
      await user.click(within(panelBack).getByRole("button", { name: "Preview Midnight" }));
      const midnightAudio = FakeAudio.instances[FakeAudio.instances.length - 1];
      expect(midnightAudio.src).toContain("/d1.m4a");
      expect(midnightAudio.paused).toBe(false);
      await waitFor(() => expect(flipper1).toHaveAttribute("data-disc-face", "back"), {
        timeout: 2000,
      });
      expect(disc0).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc0).toHaveAttribute("data-disc-spinning", "idle");
      expect(disc1).toHaveAttribute("data-disc-layer", "foreground");
      expect(disc1).toHaveAttribute("data-disc-spinning", "fast");
      expect(stageDiscControls().getByRole("button", { name: "Flip to Side C" })).toBeDisabled();

      // Natural track ended on final track (D1) while LP 2 IS foreground -> leaves LP 2 foreground (idle)
      act(() => {
        midnightAudio.emit("ended");
      });
      await waitFor(() => expect(disc1).toHaveAttribute("data-disc-spinning", "idle"));
      expect(disc1).toHaveAttribute("data-disc-layer", "foreground");

      // Replay LP 2 Side D and pause so the manual flip works cleanly
      await user.click(within(panelBack).getByRole("button", { name: "Preview Midnight" }));
      await waitFor(() => expect(disc1).toHaveAttribute("data-disc-spinning", "fast"));
      act(() => {
        midnightAudio.pause();
      });
      await waitFor(() =>
        expect(stageDiscControls().getByRole("button", { name: "Flip to Side C" })).toBeEnabled(),
      );
      await user.click(stageDiscControls().getByRole("button", { name: "Flip to Side C" }));
      expect(flipper1).toHaveAttribute("data-disc-face", "front");
      await user.click(stageDiscControls().getByRole("button", { name: "Flip to Side D" }));
      expect(flipper1).toHaveAttribute("data-disc-face", "back");

      // Resume LP 2 Side D and explicitly click Put Disc Back -> tucks into sleeve keeping audio playing, fast spin & back face
      act(() => {
        midnightAudio.play();
      });
      await waitFor(() => expect(disc1).toHaveAttribute("data-disc-spinning", "fast"));
      await user.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
      expect(midnightAudio.paused).toBe(false);
      expect(midnightAudio.src).toContain("/d1.m4a");
      expect(disc1).toHaveAttribute("data-disc-layer", "sleeve");
      expect(disc1).toHaveAttribute("data-disc-spinning", "fast");
      expect(flipper1).toHaveAttribute("data-disc-face", "back");
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(container.querySelector('[data-swatch-idx="1"]')).toHaveAttribute(
        "data-swatch-playing",
        "playing",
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

      // Playing Side A afterwards pulls LP 1 front cleanly and resets LP 2 to sleeve/front/idle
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
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      vi.unstubAllGlobals();
    }
  });

  it("keeps Flip (disabled while playing) and Put disc back together in the stage controls for 1LP releases on mobile", async () => {
    class FakeAudio {
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      addEventListener(event: string, cb: () => void) {
        (this.listeners[event] ??= []).push(cb);
      }
      emit(event: string) {
        if (event === "ended") this.paused = true;
        for (const cb of this.listeners[event] ?? []) cb();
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

    const singleLpDetail: ReleaseDetail = {
      ...DETAIL,
      release_id: 901,
      title: "Solo Single LP",
      cover_image: null,
      thumb: null,
      formats: [{ name: "Vinyl", qty: "1", text: "Clear Smoke", descriptions: ["LP"] }],
      tracklist: [
        {
          position: "A1",
          title: "Opening Cut",
          duration: "3:10",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/solo-a1.m4a",
        },
        {
          position: "B1",
          title: "Closing Cut",
          duration: "3:45",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/solo-b1.m4a",
        },
      ],
      price_history: [],
    };
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(singleLpDetail), { status: 200 })),
    );

    const user = userEvent.setup();
    try {
      const { container } = render(
        <ReleaseDetailPage
          releaseId={901}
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

      expect(await screen.findByRole("heading", { name: "Solo Single LP" })).toBeInTheDocument();
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).toBeNull();

      await user.click(screen.getByRole("button", { name: "Preview Opening Cut" }));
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

      // Put disc back sits in the same row as the Flip button
      const putBackBtn = stageDiscControls().getByRole("button", { name: "Put disc back" });
      expect(flipBtn.parentElement).toBe(putBackBtn.parentElement);

      // Pause preview -> Flip to Side B becomes enabled
      await user.click(within(mobileSheet).getByRole("button", { name: "Pause Opening Cut" }));
      await waitFor(() => expect(flipBtn).toBeEnabled());

      await user.click(putBackBtn);
      expect(screen.queryByTestId("mobile-disc-tracklist-sheet")).not.toBeInTheDocument();
      expect(container.querySelector('[data-mobile-sheet-open="true"]')).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      vi.unstubAllGlobals();
    }
  });

  it("portals album backdrop into Layout detail-backdrop-slot, marks header immersive, and syncs/restores theme-color", async () => {
    const palette = {
      primary: "#1e4b6b",
      secondary: "#192842",
      accent: "#60b8e6",
      is_monochrome: false,
    };
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ...DETAIL, cover_palette: palette }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const { rerender, unmount } = render(
        <Layout
          activeTab="collection"
          onNavigate={vi.fn()}
          inboxCount={0}
          wantlistAlertCount={0}
          syncStatus={null}
          onQuickSync={vi.fn()}
          overlayState="open"
          overlay={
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
            />
          }
        >
          <div>Shelf</div>
        </Layout>,
      );

      expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
      const backdropSlot = screen.getByTestId("detail-backdrop-slot");
      const heroGradient = screen.getByTestId("release-hero-gradient");
      const overlayScroll = screen.getByTestId("layout-overlay-scroll");
      const header = document.querySelector("header")!;
      const themeMeta = document.querySelector('meta[name="theme-color"]')!;

      expect(backdropSlot).toContainElement(heroGradient);
      expect(overlayScroll).not.toContainElement(heroGradient);
      expect(backdropSlot.querySelector(".detail-scrim")).not.toBeNull();
      expect(header).toHaveAttribute("data-immersive", "true");
      expect(screen.getByTestId("layout-header-shell").className).toContain("z-30");
      expect(themeMeta).toHaveAttribute("content", buildReleaseThemeColor(palette));
      expect(themeMeta).toHaveAttribute("content", "#1c3d55");

      // Closing state drops immersive header and restores room default theme-color
      rerender(
        <Layout
          activeTab="collection"
          onNavigate={vi.fn()}
          inboxCount={0}
          wantlistAlertCount={0}
          syncStatus={null}
          onQuickSync={vi.fn()}
          overlayState="closing"
          overlay={
            <ReleaseDetailPage
              releaseId={500}
              backLabel="Collection"
              folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
              fields={[]}
              retailers={["HMV Japan"]}
              fxRates={{ USD: 1 }}
              discogsConfigured
              isClosing
              onBack={vi.fn()}
              onSelectRelease={vi.fn()}
              onChanged={vi.fn()}
            />
          }
        >
          <div>Shelf</div>
        </Layout>,
      );

      expect(header).toHaveAttribute("data-immersive", "false");
      await waitFor(() => expect(themeMeta).toHaveAttribute("content", DEFAULT_ROOM_THEME_COLOR));
      unmount();
      expect(themeMeta).toHaveAttribute("content", DEFAULT_ROOM_THEME_COLOR);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("tracks spinning LP indicators, onPlayingDiscFocusedChange, and focusPlayingDiscSeq across discs and Manage tab with zero NowPlayingBar", async () => {
    class FakeAudio {
      static instances: FakeAudio[] = [];
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      constructor() {
        FakeAudio.instances.push(this);
      }
      addEventListener(event: string, cb: () => void) {
        (this.listeners[event] ??= []).push(cb);
      }
      emit(event: string) {
        if (event === "ended") this.paused = true;
        for (const cb of this.listeners[event] ?? []) cb();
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

    vi.stubGlobal("Audio", FakeAudio);
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    const multiLpDetail: ReleaseDetail = {
      ...DETAIL,
      release_id: 901,
      title: "Boxset Echoes",
      cover_image: null,
      thumb: null,
      formats: [
        { name: "Vinyl", qty: "1", text: "Ruby Red", descriptions: ["LP"] },
        { name: "Vinyl", qty: "1", text: "Cobalt Blue", descriptions: ["LP"] },
      ],
      tracklist: [
        {
          position: "A1",
          title: "Dawn",
          duration: "3:01",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/a1.m4a",
        },
        {
          position: "C1",
          title: "Dusk",
          duration: "3:23",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/c1.m4a",
        },
      ],
      price_history: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(multiLpDetail), { status: 200 })),
    );

    const onFocusedChange = vi.fn();
    const user = userEvent.setup();
    try {
      const renderPage = (seq: number) => (
        <ReleaseDetailPage
          releaseId={901}
          backLabel="Collection"
          folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
          fields={[]}
          retailers={["HMV Japan"]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={vi.fn()}
          onChanged={vi.fn()}
          focusPlayingDiscSeq={seq}
          onPlayingDiscFocusedChange={onFocusedChange}
        />
      );
      const { container, rerender } = render(renderPage(0));

      expect(await screen.findByRole("heading", { name: "Boxset Echoes" })).toBeInTheDocument();
      expect(onFocusedChange).toHaveBeenLastCalledWith(false);

      // Play LP 1 -> zero NowPlayingBar, focused flag becomes true
      await user.click(screen.getByRole("button", { name: "Preview Dawn" }));
      const desktopPanel = await screen.findByTestId("disc-focus-panel");
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(onFocusedChange).toHaveBeenLastCalledWith(true);

      // Switch to LP 2 -> zero NowPlayingBar, spinning LP 1 swatch & switcher pill intact, focused flag becomes false
      await user.click(desktopPanel.querySelector('[data-tracklist-lp="1"]')!);
      expect(desktopPanel).toHaveTextContent("LP 2 of 2");
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(onFocusedChange).toHaveBeenLastCalledWith(false);

      const lp0Swatch = container.querySelector<HTMLElement>('[data-swatch-idx="0"]')!;
      expect(lp0Swatch).toHaveAttribute("data-swatch-playing", "playing");
      expect(lp0Swatch.querySelector(".now-playing-dot")).toHaveAttribute("data-playing", "true");
      expect(desktopPanel.querySelector('[data-tracklist-lp="0"]')).toHaveAttribute(
        "data-tracklist-lp-playing",
        "playing",
      );

      // Incrementing focusPlayingDiscSeq brings LP 1 back to foreground and flips focused flag back to true
      rerender(renderPage(1));
      await waitFor(() => expect(screen.getByTestId("disc-focus-panel")).toHaveTextContent("LP 1 of 2"));
      expect(onFocusedChange).toHaveBeenLastCalledWith(true);

      // Switch to Manage & Ledger tab -> focused flag becomes false; incrementing seq returns to Overview + focuses LP 1
      await user.click(screen.getByRole("button", { name: "Put disc back" }));
      await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
      await waitFor(() => expect(onFocusedChange).toHaveBeenLastCalledWith(false));

      rerender(renderPage(2));
      await waitFor(() => expect(screen.getByTestId("disc-focus-panel")).toHaveTextContent("LP 1 of 2"));
      expect(onFocusedChange).toHaveBeenLastCalledWith(true);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      vi.unstubAllGlobals();
    }
  });

  it("does not render a NowPlayingBar or spin discs inside another album while globalPreview plays", async () => {
    class FakeAudio {
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      addEventListener(event: string, cb: () => void) {
        (this.listeners[event] ??= []).push(cb);
      }
      emit(event: string) {
        if (event === "ended") this.paused = true;
        for (const cb of this.listeners[event] ?? []) cb();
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

    vi.stubGlobal("Audio", FakeAudio);
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    const albumA: ReleaseDetail = {
      ...DETAIL,
      release_id: 910,
      title: "Album Alpha",
      cover_image: null,
      thumb: null,
      formats: [{ name: "Vinyl", qty: "2", text: "Ruby Red", descriptions: ["LP"] }],
      tracklist: [
        {
          position: "A1",
          title: "Alpha Overture",
          duration: "3:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/alpha-a1.m4a",
        },
      ],
      price_history: [],
    };
    const albumB: ReleaseDetail = {
      ...DETAIL,
      release_id: 920,
      title: "Album Beta",
      cover_image: null,
      thumb: null,
      formats: [{ name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP"] }],
      tracklist: [
        {
          position: "A1",
          title: "Alpha Overture",
          duration: "3:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/itunes-assets/beta-a1.m4a",
        },
      ],
      price_history: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/collection/910") {
          return new Response(JSON.stringify(albumA), { status: 200 });
        }
        if (url === "/api/collection/920") {
          return new Response(JSON.stringify(albumB), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    function Wrapper({ activeId }: { activeId: number }) {
      const globalPreview = useGlobalTrackPreview();
      return (
        <ReleaseDetailPage
          releaseId={activeId}
          backLabel="Collection"
          folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
          fields={[]}
          retailers={["HMV Japan"]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={vi.fn()}
          onChanged={vi.fn()}
          globalPreview={globalPreview}
        />
      );
    }

    const user = userEvent.setup();
    try {
      const { container, rerender } = render(<Wrapper activeId={910} />);
      expect(await screen.findByRole("heading", { name: "Album Alpha" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Preview Alpha Overture" }));
      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();

      rerender(<Wrapper activeId={920} />);
      expect(await screen.findByRole("heading", { name: "Album Beta" })).toBeInTheDocument();

      // Zero NowPlayingBar inside Album Beta
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-sheet")).not.toBeInTheDocument();
      // Track on Album Beta sharing identical position/title must NOT falsely highlight
      expect(container.querySelector('[data-preview-active="true"]')).toBeNull();
      // Album Beta's disc stays idle
      expect(container.querySelector('[data-disc-idx="0"]')).toHaveAttribute(
        "data-disc-spinning",
        "idle",
      );
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      vi.unstubAllGlobals();
    }
  });

  it("auto-advances across sides and discs (skipping unavailable tracks) when focused on playing disc, and does not hijack Overview or another LP", async () => {
    class FakeAudio {
      static instances: FakeAudio[] = [];
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      constructor() {
        FakeAudio.instances.push(this);
      }
      addEventListener(event: string, cb: () => void) {
        (this.listeners[event] ??= []).push(cb);
      }
      emit(event: string) {
        if (event === "ended") this.paused = true;
        for (const cb of this.listeners[event] ?? []) cb();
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

    vi.stubGlobal("Audio", FakeAudio);
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    const album: ReleaseDetail = {
      ...DETAIL,
      release_id: 930,
      title: "Journey 2LP",
      cover_image: null,
      thumb: null,
      formats: [
        { name: "Vinyl", qty: "1", text: "Ruby Red", descriptions: ["LP"] },
        { name: "Vinyl", qty: "1", text: "Cobalt Blue", descriptions: ["LP"] },
      ],
      tracklist: [
        {
          position: "A1",
          title: "Dawn",
          duration: "2:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/a1.m4a",
        },
        {
          position: "A2",
          title: "Silent Gap",
          duration: "1:30",
          type: "track",
        },
        {
          position: "A3",
          title: "Morning",
          duration: "2:15",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/a3.m4a",
        },
        {
          position: "B1",
          title: "Noon",
          duration: "3:00",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/b1.m4a",
        },
        {
          position: "C1",
          title: "Twilight",
          duration: "3:30",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/c1.m4a",
        },
      ],
      price_history: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(album), { status: 200 })),
    );

    function Wrapper() {
      const globalPreview = useGlobalTrackPreview();
      return (
        <ReleaseDetailPage
          releaseId={930}
          backLabel="Collection"
          folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
          fields={[]}
          retailers={["HMV Japan"]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={vi.fn()}
          onChanged={vi.fn()}
          globalPreview={globalPreview}
        />
      );
    }

    try {
      const { container } = render(<Wrapper />);
      expect(await screen.findByRole("heading", { name: "Journey 2LP" })).toBeInTheDocument();

      // Play A1 -> focuses LP 1 front
      fireEvent.click(screen.getByRole("button", { name: "Preview Dawn" }));
      const desktopPanel = await screen.findByTestId("disc-focus-panel");
      expect(desktopPanel).toHaveTextContent("LP 1 of 2");
      const audio = FakeAudio.instances[0];
      const flipper0 = container.querySelector<HTMLElement>(
        '[data-disc-idx="0"] .vinyl-disc-flipper',
      )!;
      expect(flipper0).toHaveAttribute("data-disc-face", "front");

      // Switch to fake timers only after initial async fetch/render settles
      vi.useFakeTimers();

      // A1 ends -> skips Silent Gap (A2), advances to Morning (A3) on LP 1 front
      act(() => {
        audio.emit("ended");
      });
      expect(audio.src).toContain("/a3.m4a");
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(audio.paused).toBe(false);
      expect(desktopPanel).toHaveTextContent("LP 1 of 2");
      expect(flipper0).toHaveAttribute("data-disc-face", "front");

      // A3 ends -> advances to Noon (B1), auto-flips LP 1 to back!
      act(() => {
        audio.emit("ended");
      });
      expect(audio.src).toContain("/b1.m4a");
      expect(flipper0).toHaveAttribute("data-disc-face", "back");
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(audio.paused).toBe(false);

      // B1 ends while focused on LP 1 -> switches focus to LP 2 (Twilight C1)
      act(() => {
        audio.emit("ended");
      });
      expect(audio.src).toContain("/c1.m4a");
      expect(desktopPanel).toHaveTextContent("LP 2 of 2");
      expect(desktopPanel).toHaveTextContent("Twilight");
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(audio.paused).toBe(false);

      // C1 (last track) ends -> stops cleanly
      act(() => {
        audio.emit("ended");
      });
      expect(container.querySelector('[data-disc-idx="1"]')).toHaveAttribute(
        "data-disc-spinning",
        "idle",
      );

      // Return to Overview, start A1, return to Overview -> auto-advance must NOT hijack Overview
      fireEvent.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      fireEvent.click(screen.getByRole("button", { name: "Preview Dawn" }));
      expect(screen.getByTestId("disc-focus-panel")).toBeInTheDocument();
      fireEvent.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(container.querySelector('[data-swatch-idx="0"]')).toHaveAttribute(
        "data-swatch-playing",
        "playing",
      );

      act(() => {
        audio.emit("ended");
      });
      expect(audio.src).toContain("/a3.m4a");
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
      expect(container.querySelector('[data-swatch-idx="0"]')).toHaveAttribute(
        "data-swatch-playing",
        "paused",
      );

      // Inspect LP 2 while LP 1 plays -> advancing to B1 must NOT hijack LP 2 focus
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(container.querySelector('[data-swatch-idx="0"]')).toHaveAttribute(
        "data-swatch-playing",
        "playing",
      );
      fireEvent.click(container.querySelector<HTMLButtonElement>('[data-swatch-idx="1"]')!);
      const inspectingLp2 = screen.getByTestId("disc-focus-panel");
      expect(inspectingLp2).toHaveTextContent("LP 2 of 2");
      act(() => {
        audio.emit("ended");
      });
      expect(inspectingLp2).toHaveTextContent("LP 2 of 2");
      expect(flipper0).toHaveAttribute("data-disc-face", "back");

      // Now advancing from B1 onto C1 (the LP user is already inspecting) moves spinning indicator to LP 2
      act(() => {
        vi.advanceTimersByTime(500);
      });
      act(() => {
        audio.emit("ended");
      });
      expect(inspectingLp2).toHaveTextContent("LP 2 of 2");
      expect(audio.src).toContain("/c1.m4a");
      expect(container.querySelector('[data-swatch-idx="1"]')).toHaveAttribute(
        "data-swatch-playing",
        "paused",
      );
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(container.querySelector('[data-swatch-idx="1"]')).toHaveAttribute(
        "data-swatch-playing",
        "playing",
      );
    } finally {
      vi.useRealTimers();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      vi.unstubAllGlobals();
    }
  });

  it("auto-focuses the playing disc on Side B on mount without flashing NowPlayingBar and does not re-trigger after Put Disc Back", async () => {
    class FakeAudio {
      src = "";
      preload = "";
      paused = true;
      currentTime = 0;
      duration = 30;
      volume = 1;
      listeners: Record<string, Array<() => void>> = {};
      addEventListener(event: string, cb: () => void) {
        (this.listeners[event] ??= []).push(cb);
      }
      emit(event: string) {
        if (event === "ended") this.paused = true;
        for (const cb of this.listeners[event] ?? []) cb();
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

    vi.stubGlobal("Audio", FakeAudio);
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });

    const album: ReleaseDetail = {
      ...DETAIL,
      release_id: 940,
      title: "Midnight 2LP",
      cover_image: null,
      thumb: null,
      formats: [
        { name: "Vinyl", qty: "1", text: "Smoked Amber", descriptions: ["LP"] },
        { name: "Vinyl", qty: "1", text: "Midnight Blue", descriptions: ["LP"] },
      ],
      tracklist: [
        { position: "A1", title: "Dusk", duration: "2:30", type: "track" },
        {
          position: "B1",
          title: "Nocturne",
          duration: "3:15",
          type: "track",
          preview_url: "https://audio-ssl.itunes.apple.com/nocturne.m4a",
        },
        { position: "C1", title: "Dawn", duration: "3:00", type: "track" },
      ],
      price_history: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(album), { status: 200 })),
    );

    function Wrapper({ showDetail }: { showDetail: boolean }) {
      const globalPreview = useGlobalTrackPreview();
      if (!showDetail) {
        return <div data-testid="collection-placeholder">Collection</div>;
      }
      return (
        <ReleaseDetailPage
          releaseId={940}
          backLabel="Collection"
          folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
          fields={[]}
          retailers={["HMV Japan"]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={vi.fn()}
          onChanged={vi.fn()}
          globalPreview={globalPreview}
        />
      );
    }

    const user = userEvent.setup();
    try {
      const { container, rerender } = render(<Wrapper showDetail />);
      expect(await screen.findByRole("heading", { name: "Midnight 2LP" })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Preview Nocturne" }));
      expect(await screen.findByTestId("disc-focus-panel")).toBeInTheDocument();

      // Leave detail view (keeping globalPreview alive), then remount on same playing release
      rerender(<Wrapper showDetail={false} />);
      expect(screen.getByTestId("collection-placeholder")).toBeInTheDocument();

      rerender(<Wrapper showDetail />);
      expect(await screen.findByRole("heading", { name: "Midnight 2LP" })).toBeInTheDocument();
      // NowPlayingBar stays hidden while auto-focus is pending
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();

      // Disc 0 pulls into focus on Side B automatically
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

      // Put Disc Back never renders NowPlayingBar and never re-triggers auto-focus
      await user.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      await waitFor(() =>
        expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument(),
      );
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();

      await act(async () => {
        await new Promise((r) => window.setTimeout(r, 900));
      });
      expect(screen.queryByTestId("disc-focus-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar-stage")).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      vi.unstubAllGlobals();
    }
  });

  it("renders live liquid canvas on the focused title vinyl for liquid pressings", async () => {
    const liquidDetail: ReleaseDetail = {
      ...DETAIL,
      release_id: 941,
      title: "Liquid Oil LP",
      cover_image: null,
      thumb: null,
      formats: [
        {
          name: "Vinyl",
          qty: "1",
          text: "Clear With Black Liquid Fill [Oil Effect]",
          descriptions: ["LP"],
        },
      ],
      price_history: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(liquidDetail), { status: 200 })),
    );
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    const user = userEvent.setup();
    try {
      const { container } = render(
        <ReleaseDetailPage
          releaseId={941}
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
      expect(await screen.findByRole("heading", { name: "Liquid Oil LP" })).toBeInTheDocument();
      await user.click(container.querySelector<HTMLButtonElement>('[data-swatch-idx="0"]')!);
      const focusPanel = await screen.findByTestId("disc-focus-panel");
      const titleCanvas = focusPanel.querySelector<HTMLCanvasElement>(".vinyl-liquid-canvas");
      expect(titleCanvas).not.toBeNull();
      expect(titleCanvas?.getAttribute("width")).toBe("144");
      expect(titleCanvas?.getAttribute("height")).toBe("144");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      vi.unstubAllGlobals();
    }
  });

  it("collapses top-right Discogs links into a dropdown while keeping Market Price Trend sales history direct", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/collection/500") {
          return new Response(JSON.stringify(DETAIL), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const onBack = vi.fn();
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
        onBack={onBack}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();

    const trigger = screen.getByRole("button", { name: "Discogs links" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu", { name: "Discogs links" })).not.toBeInTheDocument();

    const trendSection = screen.getByText("Market Price Trend").closest("section");
    expect(trendSection).not.toBeNull();
    const trendLink = within(trendSection!).getByRole("link", { name: /^Sales History$/i });
    expect(trendLink).toHaveAttribute("href", "https://www.discogs.com/sell/history/500");
    expect(trendLink).toHaveAttribute("target", "_blank");
    expect(trendLink).toHaveAttribute("rel", "noopener noreferrer");

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "Discogs links" });

    const releaseItem = within(menu).getByRole("menuitem", { name: "Release Page" });
    expect(releaseItem).toHaveAttribute("href", "https://www.discogs.com/release/500");
    expect(releaseItem).toHaveAttribute("target", "_blank");
    expect(releaseItem).toHaveAttribute("rel", "noopener noreferrer");

    const historyItem = within(menu).getByRole("menuitem", { name: "Sales History" });
    expect(historyItem).toHaveAttribute("href", "https://www.discogs.com/sell/history/500");
    expect(historyItem).toHaveAttribute("target", "_blank");
    expect(historyItem).toHaveAttribute("rel", "noopener noreferrer");

    const marketItem = within(menu).getByRole("menuitem", { name: "Marketplace" });
    expect(marketItem).toHaveAttribute(
      "href",
      "https://www.discogs.com/sell/release/500?sort=price%2Casc&ev=rb",
    );
    expect(marketItem).toHaveAttribute("target", "_blank");
    expect(marketItem).toHaveAttribute("rel", "noopener noreferrer");

    const menuItems = within(menu).getAllByRole("menuitem");
    expect(menuItems.map((el) => el.textContent?.trim())).toEqual([
      "Release Page",
      "Sales History",
      "Marketplace",
    ]);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Discogs links" })).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("links to the artist's official website beside the Discogs links", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/collection/500") {
          return new Response(JSON.stringify(DETAIL), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
        artistWebsites={{ "Choro Club": "https://choroclub.example/" }}
      />,
    );

    const link = await screen.findByRole("link", { name: "Choro Club official website" });
    expect(link).toHaveAttribute("href", "https://choroclub.example/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveTextContent("Website");
  });

  it("shows hero edition hint, applies hint, saves, renders in overview, and clears local edition", async () => {
    const initialDetail: ReleaseDetail = {
      ...DETAIL,
      cover_image: null,
      thumb: null,
      formats: [{ name: "Vinyl", qty: "2", text: "", descriptions: ["LP", "Numbered"] }],
      edition: null,
      edition_hint: {
        edition_number: "1311",
        edition_total: null,
        source: "purchase_notes",
        matched_text: "No.1311",
      },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/collection/500" && (!init || !init.method || init.method === "GET")) {
        return new Response(JSON.stringify(initialDetail), { status: 200 });
      }
      if (url === "/api/collection/500/edition" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            release_id: 500,
            edition: {
              release_id: 500,
              edition_number: body.edition_number,
              edition_total: body.edition_total,
              edition_note: body.edition_note,
              updated_at: "2026-12-26T00:00:00Z",
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/collection/500/edition" && init?.method === "DELETE") {
        return new Response(JSON.stringify({ release_id: 500, edition: null }), { status: 200 });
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
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={onChanged}
      />,
    );

    const addHintBtn = await screen.findByTestId("release-edition-add-btn");
    expect(addHintBtn).toHaveTextContent("Hint: #1311 · Add");
    await user.click(addHintBtn);

    const banner = await screen.findByTestId("edition-hint-banner");
    expect(banner).toHaveTextContent("#1311");
    expect(banner).toHaveTextContent(/Purchase notes/i);
    await user.click(within(banner).getByRole("button", { name: "Apply Hint" }));

    const copyInput = screen.getByLabelText("Edition copy number");
    const sizeInput = screen.getByLabelText("Edition size");
    const noteInput = screen.getByLabelText("Edition note");
    expect(copyInput).toHaveValue("1311");
    await user.type(sizeInput, "2000");
    await user.type(noteInput, "Back sleeve stamp");
    expect(screen.getByText("Preview: #1311 / 2000")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Save Edition/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/500/edition",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            edition_number: "1311",
            edition_total: 2000,
            edition_note: "Back sleeve stamp",
          }),
        }),
      );
    });
    expect(await screen.findByTestId("release-edition-badge")).toHaveTextContent("#1311 / 2000");
    expect(screen.queryByTestId("edition-hint-banner")).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Overview Details shows saved edition and private note
    await user.click(screen.getByRole("button", { name: /^Overview$/i }));
    expect(await screen.findByText("Back sleeve stamp")).toBeInTheDocument();
    expect(screen.getAllByText("#1311 / 2000").length).toBeGreaterThanOrEqual(2);

    // Clear edition via hero badge jump
    await user.click(screen.getByTestId("release-edition-badge"));
    await user.click(await screen.findByRole("button", { name: /Clear edition/i }));
    const editionDialog = await screen.findByRole("dialog");
    expect(editionDialog).toHaveTextContent("Clear Edition Info?");
    expect(editionDialog).toHaveTextContent("#1311 / 2000");
    expect(
      fetchMock.mock.calls.filter(
        ([u, init]) =>
          String(u) === "/api/collection/500/edition" && (init as RequestInit)?.method === "DELETE",
      ),
    ).toHaveLength(0);

    await user.click(within(editionDialog).getByRole("button", { name: "Cancel" }));
    expect(
      fetchMock.mock.calls.filter(
        ([u, init]) =>
          String(u) === "/api/collection/500/edition" && (init as RequestInit)?.method === "DELETE",
      ),
    ).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: /Clear edition/i }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear Edition" }),
    );
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(
          ([u, init]) =>
            String(u) === "/api/collection/500/edition" &&
            (init as RequestInit)?.method === "DELETE",
        ),
      ).toHaveLength(1);
    });
    expect(screen.queryByTestId("release-edition-badge")).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("refreshes provisional release details during active sync without resetting edited drafts", async () => {
    let releaseCalls = 0;
    const provisional: ReleaseDetail = {
      ...DETAIL,
      cover_image: null,
      thumb: null,
      notes_text: "Initial note",
      track_titles: [],
      tracklist: [],
      details_fetched_at: null,
      cover_palette: null,
    };
    const enriched: ReleaseDetail = {
      ...DETAIL,
      cover_image: null,
      thumb: null,
      notes_text: "Server note",
      cover_palette: {
        primary: "#1e4b6b",
        secondary: "#192842",
        accent: "#60b8e6",
        is_monochrome: false,
      },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/collection/500") {
        releaseCalls += 1;
        return new Response(JSON.stringify(releaseCalls === 1 ? provisional : enriched), {
          status: 200,
        });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { rerender } = render(
      <ReleaseDetailPage
        releaseId={500}
        syncRunning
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
    expect(screen.queryByText("Undine")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
    const notesInput = screen.getByLabelText("Discogs Notes (Field 3)");
    expect(notesInput).toHaveValue("Initial note");
    await user.clear(notesInput);
    await user.type(notesInput, "My draft note");

    await user.click(screen.getByRole("button", { name: /^Overview$/i }));
    expect(
      await screen.findByText("Undine", undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(releaseCalls).toBe(2);
    expect(screen.getByTestId("release-hero-gradient").style.backgroundImage).toContain("#1e4b6b");

    rerender(
      <ReleaseDetailPage
        releaseId={500}
        syncRunning={false}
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
    await act(async () => {
      await new Promise((r) => window.setTimeout(r, 50));
    });
    expect(releaseCalls).toBe(2);

    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
    expect(screen.getByLabelText("Discogs Notes (Field 3)")).toHaveValue("My draft note");
  });

  it("partitions a 2xCD release tracklist, focuses CD 2 cleanly without 'Side CD 2', and targets discIdx 1 on play", async () => {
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

    const cdDetail: ReleaseDetail = {
      ...DETAIL,
      release_id: 701,
      title: "Prism Sessions (Deluxe)",
      formats: [{ name: "CD", qty: "2", text: "Double Jewel Case", descriptions: ["Album"] }],
      cover_image: null,
      thumb: null,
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
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/collection/701"
          ? new Response(JSON.stringify(cdDetail), { status: 200 })
          : new Response("Not found", { status: 404 }),
      ),
    );

    function Harness() {
      const globalPreview = useGlobalTrackPreview();
      return (
        <ReleaseDetailPage
          releaseId={701}
          backLabel="Collection"
          folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
          fields={[]}
          retailers={["HMV Japan"]}
          fxRates={{ USD: 1 }}
          discogsConfigured
          onBack={vi.fn()}
          onSelectRelease={vi.fn()}
          onChanged={vi.fn()}
          globalPreview={globalPreview}
        />
      );
    }

    const user = userEvent.setup();
    try {
      const { container } = render(<Harness />);
      expect(await screen.findByRole("heading", { name: "Prism Sessions (Deluxe)" })).toBeInTheDocument();

      const inlineSwitcher = screen.getByRole("group", { name: "Filter tracklist by disc" });
      expect(within(inlineSwitcher).getByRole("button", { name: "CD 1" })).toBeInTheDocument();
      expect(within(inlineSwitcher).getByRole("button", { name: "CD 2" })).toBeInTheDocument();
      expect(within(inlineSwitcher).getByRole("button", { name: "All" })).toBeInTheDocument();

      await user.click(within(inlineSwitcher).getByRole("button", { name: "CD 2" }));
      const focusPanel = await screen.findByTestId("disc-focus-panel");
      expect(focusPanel).toHaveTextContent("CD 2 of 2");
      expect(focusPanel).not.toHaveTextContent("Side CD 2");
      expect(within(focusPanel).getByText("Midnight")).toBeInTheDocument();
      expect(within(focusPanel).getByText("Horizon")).toBeInTheDocument();
      expect(within(focusPanel).queryByText("Dawn")).not.toBeInTheDocument();

      const mobileSheet = screen.getByTestId("mobile-disc-tracklist-sheet");
      expect(mobileSheet).not.toHaveTextContent("Side CD 2");

      await user.click(within(focusPanel).getByRole("button", { name: "Preview Midnight" }));
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-disc-idx="1"]')).toHaveAttribute(
        "data-disc-layer",
        "foreground",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("waits for headerCollapsed before running GPU FLIP on mobile using heroCover delta, cancels prior animations, and animates put-back in reverse", async () => {
    const prevWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const prevAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
    const prevGetAnimations = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "getAnimations",
    );
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/collection/500"
          ? new Response(JSON.stringify(DETAIL), { status: 200 })
          : new Response("Not found", { status: 404 }),
      ),
    );

    const makeRect = (top: number, width = 200, height = 200): DOMRect =>
      ({
        top,
        left: 20,
        width,
        height,
        right: 20 + width,
        bottom: top + height,
        x: 20,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    let currentHeaderCollapsed = false;
    const callOrder: string[] = [];
    const cancelSpy = vi.fn(() => {
      callOrder.push("cancel");
    });
    const animateCalls: Array<{
      el: HTMLElement;
      keyframes: Keyframe[];
      options?: KeyframeAnimationOptions | number;
      anim: Animation;
    }> = [];
    const animateMock = function (
      this: HTMLElement,
      keyframes: Keyframe[],
      options?: KeyframeAnimationOptions | number,
    ) {
      callOrder.push(`animate:${this.contains(screen.queryByTestId("release-hero-cover")) ? "stage" : "other"}`);
      const anim = {
        cancel: cancelSpy,
        finished: Promise.resolve(),
        onfinish: null,
      } as unknown as Animation;
      animateCalls.push({ el: this, keyframes, options, anim });
      return anim;
    };
    const getAnimationsMock = vi.fn(function (this: HTMLElement) {
      callOrder.push("getAnimations");
      return [{ cancel: cancelSpy } as unknown as Animation];
    });
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      writable: true,
      value: animateMock,
    });
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      writable: true,
      value: getAnimationsMock,
    });

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("data-testid") === "release-hero-cover") {
          return makeRect(currentHeaderCollapsed ? 34 : 194, 200, 200);
        }
        if (this.querySelector?.('[data-testid="release-hero-cover"]') && this.classList.contains("relative")) {
          return makeRect(currentHeaderCollapsed ? 20 : 100, 390, 260);
        }
        return makeRect(0, 0, 0);
      });

    const onDiscFocusChange = vi.fn();
    const user = userEvent.setup();
    const baseProps = {
      releaseId: 500,
      backLabel: "Collection",
      folders: [{ folder_id: 1, name: "Uncategorized", count: 1 }],
      fields: [],
      retailers: ["HMV Japan"],
      fxRates: { USD: 1 },
      discogsConfigured: true,
      onBack: vi.fn(),
      onDiscFocusChange,
      onSelectRelease: vi.fn(),
      onChanged: vi.fn(),
    };

    try {
      const { rerender } = render(
        <div data-testid="detail-overlay-viewport">
          <div data-testid="layout-overlay-scroll">
            <ReleaseDetailPage {...baseProps} headerCollapsed={false} />
          </div>
        </div>,
      );
      expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();

      const heroCover = screen.getByTestId("release-hero-cover");
      const stageCol = heroCover.closest("div.relative.z-\\[2\\]") as HTMLElement;
      expect(stageCol).not.toBeNull();
      const overlayViewport = screen.getByTestId("detail-overlay-viewport");
      const overlayScroll = screen.getByTestId("layout-overlay-scroll");

      animateCalls.length = 0;
      callOrder.length = 0;
      cancelSpy.mockClear();
      getAnimationsMock.mockClear();

      // Pull disc out while parent headerCollapsed is still false
      await user.click(screen.getByRole("button", { name: /only$/i }));
      expect(onDiscFocusChange).toHaveBeenLastCalledWith(true);
      expect(animateCalls.filter((c) => c.el === stageCol)).toHaveLength(0);

      // Parent synchronously commits headerCollapsed={true}
      currentHeaderCollapsed = true;
      rerender(
        <div data-testid="detail-overlay-viewport">
          <div data-testid="layout-overlay-scroll">
            <ReleaseDetailPage {...baseProps} headerCollapsed />
          </div>
        </div>,
      );

      const pullOutCalls = animateCalls.filter((c) => c.el === stageCol);
      expect(pullOutCalls).toHaveLength(1);
      expect(callOrder.indexOf("cancel")).toBeGreaterThanOrEqual(0);
      expect(callOrder.indexOf("cancel")).toBeLessThan(callOrder.indexOf("animate:stage"));
      expect(pullOutCalls[0].keyframes).toEqual([
        { transform: "translate3d(0, 160px, 0)" },
        { transform: "translate3d(0, 0, 0)" },
      ]);
      expect(pullOutCalls[0].options).toEqual({
        duration: 300,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });

      // Put disc back while parent headerCollapsed is still true
      animateCalls.length = 0;
      callOrder.length = 0;
      cancelSpy.mockClear();
      await user.click(stageDiscControls().getByRole("button", { name: "Put disc back" }));
      expect(onDiscFocusChange).toHaveBeenLastCalledWith(false);
      expect(animateCalls.filter((c) => c.el === stageCol)).toHaveLength(0);

      // Parent commits headerCollapsed={false}
      currentHeaderCollapsed = false;
      rerender(
        <div data-testid="detail-overlay-viewport">
          <div data-testid="layout-overlay-scroll">
            <ReleaseDetailPage {...baseProps} headerCollapsed={false} />
          </div>
        </div>,
      );

      const putBackCalls = animateCalls.filter((c) => c.el === stageCol);
      expect(putBackCalls).toHaveLength(1);
      expect(putBackCalls[0].keyframes).toEqual([
        { transform: "translate3d(0, -160px, 0)" },
        { transform: "translate3d(0, 0, 0)" },
      ]);
      expect(putBackCalls[0].options).toEqual({
        duration: 300,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });
      // Mobile put-back temporarily unclips scroll/viewport containers during the FLIP
      expect(overlayViewport).toHaveAttribute("data-stack-flipping", "true");
      expect(overlayScroll).toHaveAttribute("data-stack-flipping", "true");
      // Clearing happens cleanly when the stage FLIP animation finishes
      act(() => {
        putBackCalls[0].anim.onfinish?.({} as AnimationPlaybackEvent);
      });
      expect(overlayViewport).not.toHaveAttribute("data-stack-flipping");
      expect(overlayScroll).not.toHaveAttribute("data-stack-flipping");
    } finally {
      rectSpy.mockRestore();
      if (prevWidth) Object.defineProperty(window, "innerWidth", prevWidth);
      if (prevAnimate) Object.defineProperty(HTMLElement.prototype, "animate", prevAnimate);
      else delete (HTMLElement.prototype as { animate?: unknown }).animate;
      if (prevGetAnimations)
        Object.defineProperty(HTMLElement.prototype, "getAnimations", prevGetAnimations);
      else delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
      vi.unstubAllGlobals();
    }
  });

  it("gates Clear purchase entry behind ConfirmDialog with bordered danger styling", async () => {
    let cleared = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/collection/500" && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            ...DETAIL,
            cover_image: null,
            thumb: null,
            purchase: cleared ? null : DETAIL.purchase,
          }),
          { status: 200 },
        );
      }
      if (url === "/api/collection/500/purchase" && init?.method === "DELETE") {
        cleared = true;
        return new Response(null, { status: 204 });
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
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={onChanged}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Aria OST" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));

    const clearBtn = await screen.findByRole("button", { name: "Clear purchase entry" });
    expect(clearBtn.className).toContain("border-[#d98276]/40");
    expect(clearBtn.className).toContain("bg-[#d98276]/10");

    const deleteCalls = () =>
      fetchMock.mock.calls.filter(
        ([u, init]) =>
          String(u) === "/api/collection/500/purchase" &&
          (init as RequestInit)?.method === "DELETE",
      );

    await user.click(clearBtn);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Clear Purchase Entry?");
    expect(dialog).toHaveTextContent("$45.00");
    expect(dialog).toHaveTextContent("HMV Japan");
    expect(deleteCalls()).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(deleteCalls()).toHaveLength(0);

    await user.click(clearBtn);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear Entry" }),
    );
    await waitFor(() => expect(deleteCalls()).toHaveLength(1));
    expect(onChanged).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("keeps the vinyl hero clean of AI provenance pills and omits the redundant Manage & Ledger studio callout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/collection/500") {
          return new Response(
            JSON.stringify({
              ...DETAIL,
              media_art: {
                labels: ["/api/covers/500/media-art/rel_500_label_0_abcd1234.jpg"],
                discs: [],
                shells: [],
              },
              media_art_hidden: false,
              media_art_ai_model: "google/gemini-3.5-flash-lite",
              back_cover_automatic: true,
              back_cover_image: "https://i.discogs.com/back.jpg",
            }),
            { status: 200 },
          );
        }
        if (url === "/api/collection/500/palette") {
          return new Response(JSON.stringify({ release_id: 500, palette: null }), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      }),
    );

    const user = userEvent.setup();
    render(
      <ReleaseDetailPage
        releaseId={500}
        backLabel="Collection"
        folders={[{ folder_id: 1, name: "Uncategorized", count: 1 }]}
        fields={[]}
        retailers={[]}
        fxRates={{ USD: 1 }}
        discogsConfigured
        onBack={vi.fn()}
        onSelectRelease={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const studioBtn = await screen.findByTestId("open-pressing-studio-button");
    await waitFor(() => expect(studioBtn).toBeEnabled());
    expect(screen.queryByTestId("stage-media-art-ai-badge")).not.toBeInTheDocument();
    expect(screen.queryByText(/via AI ·/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Manage & Ledger/i }));
    expect(screen.queryByTestId("manage-studio-callout")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open Release Studio/i })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
