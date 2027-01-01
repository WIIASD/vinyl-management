import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PurchasesPage } from "../pages/PurchasesPage";
import type { InboxItem, PreorderRecord, ReleaseSummary, UnassignedRecord } from "../types";

function makeRelease(overrides: Partial<ReleaseSummary>): ReleaseSummary {
  return {
    instance_id: 1,
    release_id: 100,
    folder_id: 1,
    date_added: "2026-09-21T17:56:59-07:00",
    rating: 0,
    title: "Sample Album",
    artists: ["Sample Artist"],
    year: 2026,
    genres: ["Stage & Screen"],
    styles: ["Soundtrack"],
    labels: [],
    formats: [],
    cover_image: null,
    thumb: null,
    master_id: null,
    media_condition: null,
    sleeve_condition: null,
    notes_text: null,
    lowest_price: 50,
    num_for_sale: 2,
    price_updated_at: null,
    track_titles: [],
    purchase: {
      release_id: 100,
      price_usd: 40,
      retailer: "Materia Collective",
      purchase_date: null,
      currency: "USD",
      original_amount: 40,
      notes: null,
      created_at: "",
      updated_at: "",
    },
    valuation: {
      fallback_value: 50,
      value_source: "marketplace",
      traded_market_value: 50,
      last_known_price: 50,
      gain_usd: 10,
      gain_pct: 25,
    },
    ...overrides,
  };
}

const RELEASES: ReleaseSummary[] = [
  makeRelease({
    instance_id: 1,
    release_id: 101,
    title: "Already Dated LP",
    purchase: {
      release_id: 101,
      price_usd: 30,
      retailer: "Amazon",
      purchase_date: "2026-01-10",
      currency: "USD",
      original_amount: 30,
      notes: null,
      created_at: "",
      updated_at: "",
    },
  }),
  makeRelease({
    instance_id: 2,
    release_id: 201,
    title: "Fog Hill OST",
    date_added: "2026-06-10T00:00:00Z",
    purchase: {
      release_id: 201,
      price_usd: 57.3,
      retailer: "Xianyu",
      purchase_date: null,
      currency: "CNY",
      original_amount: 399,
      notes: "Ordered 2026-06-06 | Order #XY12345",
      created_at: "",
      updated_at: "",
    },
  }),
  makeRelease({
    instance_id: 3,
    release_id: 301,
    title: "Aria Due",
    date_added: "2026-09-21T17:56:27-07:00",
    purchase: {
      release_id: 301,
      price_usd: 71.44,
      retailer: "PlayAsia",
      purchase_date: null,
      currency: "USD",
      original_amount: 71.44,
      notes: "Shipped together",
      created_at: "",
      updated_at: "",
    },
  }),
  makeRelease({
    instance_id: 4,
    release_id: 302,
    title: "Aria Tre",
    date_added: "2026-09-21T17:56:59-07:00",
    purchase: {
      release_id: 302,
      price_usd: 81.44,
      retailer: "PlayAsia",
      purchase_date: null,
      currency: "USD",
      original_amount: 81.44,
      notes: "Shipped together",
      created_at: "",
      updated_at: "",
    },
  }),
];

const SAMPLE_PREORDERS: PreorderRecord[] = [
  {
    id: 1,
    title: "Future Boxset",
    price_usd: 95,
    retailer: "Bandcamp",
    order_date: "2026-10-01",
    status: "pending",
    notes: "Ships Q1",
    linked_release_id: null,
    created_at: "",
    updated_at: "",
  },
  {
    id: 2,
    title: "Shipped Soundtrack",
    price_usd: 45,
    retailer: "Laced Records",
    order_date: "2026-09-10",
    status: "arrived",
    notes: null,
    linked_release_id: 101,
    created_at: "",
    updated_at: "",
  },
];

const SAMPLE_INBOX: InboxItem[] = [
  {
    release_id: 901,
    title: "Newly Synced Vinyl",
    artists: ["Synth Artist"],
    year: 2026,
    cover_image: null,
    date_added: "2026-12-20T00:00:00Z",
    notes_text: "Amazon $32.50",
    hint: {
      suggested_price_usd: 32.5,
      detected_currency: "USD",
      detected_amount: 32.5,
      suggested_retailer: "Amazon",
      confidence: "high",
    },
  },
];

function emptyQueueResponse() {
  return {
    llm_configured: true,
    llm_model: "google/gemini-2.5-flash-lite",
    running: false,
    counts: { queued: 0, scanning: 0, done: 0, error: 0, total: 0 },
    coverage: { total_priced: 4, with_receipt: 1, missing_receipt: 3, missing_date: 3 },
    items: [],
    matches: [],
    unmatched: [],
    usage: {
      model: "google/gemini-2.5-flash-lite",
      prompt_tokens: null,
      completion_tokens: null,
      total_tokens: null,
      cost_usd: null,
    },
  };
}

describe("PurchasesPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uploads a buying-history screenshot to the persistent queue, reviews matches, and applies selected dates", async () => {
    let applied = false;
    const queueDone = () => ({
      llm_configured: true,
      llm_model: "google/gemini-2.5-flash-lite",
      running: false,
      counts: { queued: 0, scanning: 0, done: 1, error: 0, total: 1 },
      coverage: { total_priced: 4, with_receipt: applied ? 2 : 1, missing_receipt: applied ? 2 : 3, missing_date: applied ? 2 : 3 },
      items: [
        {
          id: 1,
          filename: "orders.png",
          status: "done",
          match_count: 2,
          unmatched_count: 1,
          total_tokens: 530,
          cost_usd: 0.000077,
          model: "google/gemini-2.5-flash-lite",
          error_message: null,
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:01Z",
        },
      ],
      matches: applied
        ? [
            {
              release_id: 301,
              title: "Aria Due",
              artists: ["Sample Artist"],
              retailer: "PlayAsia",
              purchase_date: "2026-08-12",
              confidence: "low",
              evidence: "Possible match",
            },
          ]
        : [
            {
              release_id: 201,
              title: "Fog Hill OST",
              artists: ["Sample Artist"],
              retailer: "Xianyu",
              purchase_date: "2026-06-05",
              confidence: "high",
              evidence: "Order placed 2026-06-05",
              receipt_id: 11,
              receipt_filename: "orders.png",
              receipt_url: "/api/receipts/11/file",
              order_number: "XY12345",
              item_price: 50,
              shipping_cost: 7.3,
              order_total: 57.3,
            },
            {
              release_id: 301,
              title: "Aria Due",
              artists: ["Sample Artist"],
              retailer: "PlayAsia",
              purchase_date: "2026-08-12",
              confidence: "low",
              evidence: "Possible match",
            },
          ],
      unmatched: [
        {
          label: "Unknown Vinyl Order",
          purchase_date: "2026-05-01",
          evidence: "Order #9999",
        },
      ],
      usage: {
        model: "google/gemini-2.5-flash-lite",
        prompt_tokens: 450,
        completion_tokens: 80,
        total_tokens: 530,
        cost_usd: 0.000077,
      },
    });

    let uploaded = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify(uploaded ? queueDone() : emptyQueueResponse()), {
          status: 200,
        });
      }
      if (url === "/api/purchases/triage/queue" && init?.method === "POST") {
        uploaded = true;
        return new Response(JSON.stringify(queueDone()), { status: 202 });
      }
      if (url === "/api/purchases/triage/queue/apply" && init?.method === "POST") {
        applied = true;
        return new Response(JSON.stringify(queueDone()), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const user = userEvent.setup();

    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={RELEASES}
        retailers={["Amazon", "Xianyu"]}
        onRefresh={onRefresh}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(await screen.findByText("google/gemini-2.5-flash-lite")).toBeInTheDocument();

    const fileInput = screen.getByLabelText(
      "Upload buying-history screenshots or PDFs",
    ) as HTMLInputElement;
    expect(fileInput.multiple).toBe(true);
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const file = new File([pngBytes], "orders.png", { type: "image/png" });
    await user.upload(fileInput, file);

    expect(await screen.findByText("Extracted Matches (2)")).toBeInTheDocument();
    expect(screen.getByText("530 tok")).toBeInTheDocument();
    expect(screen.getByText("$0.00008")).toBeInTheDocument();
    expect(screen.getByText("Order #XY12345")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View Receipt" })).toHaveAttribute(
      "href",
      "/api/receipts/11/file",
    );
    expect(screen.getByText("Unknown Vinyl Order")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply Selected (1)" })).toBeInTheDocument();

    const dateInput = screen.getByLabelText("Scanned date for Fog Hill OST");
    await user.clear(dateInput);
    await user.type(dateInput, "2026-06-04");

    await user.click(screen.getByRole("button", { name: "Apply Selected (1)" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/purchases/triage/queue/apply",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            items: [{ release_id: 201, purchase_date: "2026-06-04" }],
          }),
        }),
      );
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Extracted Matches (1)")).toBeInTheDocument();
  });

  it("chunks multi-screenshot uploads into micro-batches of 3 and preserves queue results across tab switch", async () => {
    const enqueueBatchSizes: number[] = [];
    const queueState = {
      llm_configured: true,
      llm_model: "google/gemini-2.5-flash-lite",
      running: false,
      counts: { queued: 0, scanning: 0, done: 0, error: 0, total: 0 },
      items: [] as Array<Record<string, unknown>>,
      matches: [] as Array<Record<string, unknown>>,
      unmatched: [] as Array<Record<string, unknown>>,
      usage: {
        model: "google/gemini-2.5-flash-lite",
        prompt_tokens: null as number | null,
        completion_tokens: null as number | null,
        total_tokens: null as number | null,
        cost_usd: null as number | null,
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify(queueState), { status: 200 });
      }
      if (url === "/api/purchases/triage/queue" && init?.method === "POST") {
        const body = JSON.parse(String(init.body || "{}")) as {
          images: Array<{ filename: string; image_data_url: string }>;
        };
        enqueueBatchSizes.push(body.images.length);
        for (const img of body.images) {
          queueState.items.push({
            id: queueState.items.length + 1,
            filename: img.filename,
            status: "done",
            match_count: 1,
            unmatched_count: 0,
            total_tokens: 200,
            cost_usd: 0.00003,
            model: "google/gemini-2.5-flash-lite",
            error_message: null,
            created_at: "2026-12-21T00:00:00Z",
            updated_at: "2026-12-21T00:00:01Z",
          });
        }
        queueState.counts = {
          queued: 0,
          scanning: 0,
          done: queueState.items.length,
          error: 0,
          total: queueState.items.length,
        };
        queueState.matches = [
          {
            release_id: 201,
            title: "Fog Hill OST",
            artists: ["Sample Artist"],
            retailer: "Xianyu",
            purchase_date: "2026-06-05",
            confidence: "high",
            evidence: "Order placed 2026-06-05",
          },
          {
            release_id: 301,
            title: "Aria Due",
            artists: ["Sample Artist"],
            retailer: "PlayAsia",
            purchase_date: "2026-08-12",
            confidence: "high",
            evidence: "Order 2026-08-12",
          },
          {
            release_id: 302,
            title: "Aria Tre",
            artists: ["Sample Artist"],
            retailer: "PlayAsia",
            purchase_date: "2026-08-13",
            confidence: "medium",
            evidence: "Order 2026-08-13",
          },
        ];
        queueState.usage = {
          model: "google/gemini-2.5-flash-lite",
          prompt_tokens: 820,
          completion_tokens: 130,
          total_tokens: 950,
          cost_usd: 0.000134,
        };
        return new Response(JSON.stringify(queueState), { status: 202 });
      }
      if (url === "/api/purchases/triage/queue/matches/302" && init?.method === "DELETE") {
        queueState.matches = queueState.matches.filter((m) => m.release_id !== 302);
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { unmount } = render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={RELEASES}
        retailers={[]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(await screen.findByText("google/gemini-2.5-flash-lite")).toBeInTheDocument();

    const fileInput = screen.getByLabelText(
      "Upload buying-history screenshots or PDFs",
    ) as HTMLInputElement;
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    const files = [
      new File([pngBytes], "orders-1.png", { type: "image/png" }),
      new File([pngBytes], "orders-2.png", { type: "image/png" }),
      new File([pngBytes], "orders-3.png", { type: "image/png" }),
      new File([pdfBytes], "receipt-4.pdf", { type: "application/pdf" }),
    ];
    await user.upload(fileInput, files);

    expect(await screen.findByText("Extracted Matches (3)")).toBeInTheDocument();
    expect(enqueueBatchSizes).toEqual([3, 1]);
    expect(screen.getByText("950 tok")).toBeInTheDocument();
    expect(screen.getByText("$0.00013")).toBeInTheDocument();

    // Simulate switching away to another tab and coming back
    unmount();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={RELEASES}
        retailers={[]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(await screen.findByText("Extracted Matches (3)")).toBeInTheDocument();
    expect(screen.getByText("950 tok")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Apply Selected (3)" })).toBeInTheDocument();

    // Dismiss one match cleanly via backend DELETE
    await user.click(screen.getByRole("button", { name: "Dismiss match for Aria Tre" }));
    expect(await screen.findByText("Extracted Matches (2)")).toBeInTheDocument();
  });

  it("supports All Missing Receipts backfill scope even when all records are already dated", async () => {
    const datedOnlyReleases: ReleaseSummary[] = [RELEASES[0]];
    const sentScopes: string[] = [];
    let appliedPayload: unknown = null;

    const queueWithBackfill = {
      llm_configured: true,
      llm_model: "google/gemini-2.5-flash-lite",
      running: false,
      counts: { queued: 0, scanning: 0, done: 1, error: 0, total: 1 },
      coverage: { total_priced: 1, with_receipt: 0, missing_receipt: 1, missing_date: 0 },
      items: [
        {
          id: 1,
          filename: "amazon.pdf",
          status: "done",
          scope: "missing_receipts",
          match_count: 1,
          unmatched_count: 0,
          total_tokens: 400,
          cost_usd: 0.00005,
          model: "google/gemini-2.5-flash-lite",
          error_message: null,
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:01Z",
        },
      ],
      matches: [
        {
          release_id: 101,
          title: "Already Dated LP",
          artists: ["Sample Artist"],
          retailer: "Amazon",
          purchase_date: "2026-01-09",
          existing_purchase_date: "2026-01-10",
          already_dated: true,
          confidence: "high",
          evidence: "Amazon receipt",
        },
      ],
      unmatched: [],
      usage: {
        model: "google/gemini-2.5-flash-lite",
        prompt_tokens: 350,
        completion_tokens: 50,
        total_tokens: 400,
        cost_usd: 0.00005,
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            ...queueWithBackfill,
            counts: { queued: 0, scanning: 0, done: 0, error: 0, total: 0 },
            items: [],
            matches: [],
            usage: {
              model: "google/gemini-2.5-flash-lite",
              prompt_tokens: null,
              completion_tokens: null,
              total_tokens: null,
              cost_usd: null,
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/purchases/triage/queue" && init?.method === "POST") {
        const body = JSON.parse(String(init.body || "{}")) as { scope: string };
        sentScopes.push(body.scope);
        return new Response(JSON.stringify(queueWithBackfill), { status: 202 });
      }
      if (url === "/api/purchases/triage/queue/apply" && init?.method === "POST") {
        appliedPayload = JSON.parse(String(init.body || "{}"));
        return new Response(
          JSON.stringify({
            ...queueWithBackfill,
            coverage: { total_priced: 1, with_receipt: 1, missing_receipt: 0, missing_date: 0 },
            matches: [],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={datedOnlyReleases}
        retailers={[]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(await screen.findByText("0/1 receipts")).toBeInTheDocument();

    const fileInput = screen.getByLabelText(
      "Upload buying-history screenshots or PDFs",
    ) as HTMLInputElement;
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    await user.upload(fileInput, new File([pdfBytes], "amazon.pdf", { type: "application/pdf" }));

    await waitFor(() => expect(sentScopes).toEqual(["missing_receipts"]));
    expect(await screen.findByText("Receipt backfill")).toBeInTheDocument();
    expect(screen.getByLabelText("Scanned date for Already Dated LP")).toHaveValue("2026-01-09");
    await user.click(screen.getByRole("button", { name: "Keep existing: 2026-01-10" }));
    expect(screen.getByLabelText("Scanned date for Already Dated LP")).toHaveValue("2026-01-10");
    await user.click(screen.getByRole("button", { name: "Use receipt: 2026-01-09" }));
    expect(screen.getByLabelText("Scanned date for Already Dated LP")).toHaveValue("2026-01-09");

    await user.click(screen.getByRole("button", { name: "Apply Selected (1)" }));
    await waitFor(() => {
      expect(appliedPayload).toEqual({
        items: [{ release_id: 101, purchase_date: "2026-01-09" }],
      });
    });

    await user.click(screen.getByRole("button", { name: /Missing Dates \(/i }));
    await user.upload(fileInput, new File([pdfBytes], "amazon2.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(sentScopes).toEqual(["missing_receipts", "missing_dates"]));
  });

  it("switches across the 3 tabs with live count badges and shows conditional inbox alert banner", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ...emptyQueueResponse(),
          matches: [
            {
              release_id: 201,
              title: "Fog Hill OST",
              artists: ["Sample Artist"],
              retailer: "Xianyu",
              purchase_date: "2026-06-05",
              confidence: "high",
              evidence: "Order placed",
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { rerender } = render(
      <PurchasesPage
        inbox={[]}
        preorders={SAMPLE_PREORDERS}
        unassigned={[]}
        releases={RELEASES}
        retailers={["Bandcamp"]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    const receiptTab = await screen.findByRole("tab", { name: /Receipt Intake/i });
    const ordersTab = screen.getByRole("tab", { name: /Orders & Pre-orders/i });
    const triageTab = screen.getByRole("tab", { name: /Triage/i });

    await waitFor(() => {
      expect(within(receiptTab).getByText("1")).toBeInTheDocument();
    });
    // 1 active preorder (pending) + 0 unassigned = 1
    expect(within(ordersTab).getByText("1")).toBeInTheDocument();
    // 0 inbox + 3 missing dates = 3
    expect(within(triageTab).getByText("3")).toBeInTheDocument();

    // No inbox alert banner when inbox is empty
    expect(screen.queryByText(/newly synced/i)).not.toBeInTheDocument();

    // Compact clear inbox banner on Triage tab when inbox is empty
    await user.click(triageTab);
    expect(
      screen.getByText("Purchase Inbox clear — all 4 records have purchase data."),
    ).toBeInTheDocument();
    expect(screen.getByText(/Missing Purchase Dates \(3\)/i)).toBeInTheDocument();

    // Rerender with 1 inbox item on Receipt Intake -> alert banner appears and jumps to Triage
    await user.click(receiptTab);
    rerender(
      <PurchasesPage
        inbox={SAMPLE_INBOX}
        preorders={SAMPLE_PREORDERS}
        unassigned={[]}
        releases={RELEASES}
        retailers={["Bandcamp"]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );
    expect(
      screen.getByText("1 newly synced record missing purchase info"),
    ).toBeInTheDocument();
    expect(within(screen.getByRole("tab", { name: /Triage/i })).getByText("4")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open Triage" }));
    expect(screen.getByText("Purchase Inbox (1)")).toBeInTheDocument();
    expect(screen.getByText("Newly Synced Vinyl")).toBeInTheDocument();
    expect(screen.queryByText(/newly synced record missing purchase info/i)).not.toBeInTheDocument();
  });

  it("keeps preorder and unassigned creation forms collapsed until opened and collapses after submit", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue") {
        return new Response(JSON.stringify(emptyQueueResponse()), { status: 200 });
      }
      if (url === "/api/preorders" && init?.method === "POST") {
        return new Response(JSON.stringify({ id: 9 }), { status: 201 });
      }
      if (url === "/api/unassigned" && init?.method === "POST") {
        return new Response(JSON.stringify({ id: 10 }), { status: 201 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const user = userEvent.setup();
    const unassignedEmpty: UnassignedRecord[] = [];

    render(
      <PurchasesPage
        inbox={[]}
        preorders={SAMPLE_PREORDERS}
        unassigned={unassignedEmpty}
        releases={RELEASES}
        retailers={["Bandcamp", "Amazon"]}
        onRefresh={onRefresh}
        onSelectRelease={vi.fn()}
        activeSubTab="orders"
      />,
    );

    // Forms collapsed by default
    expect(screen.queryByPlaceholderText("Album / boxset title")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Release title")).not.toBeInTheDocument();
    expect(screen.getByText("Unassigned Purchases (0)")).toBeInTheDocument();
    expect(screen.getByText("No unassigned purchases")).toBeInTheDocument();

    // Open order form, submit (defaults to order_type: "order"), verify POST and auto-collapse
    await user.click(screen.getByRole("button", { name: "Add Order" }));
    expect(
      within(screen.getByRole("group", { name: "New order type" })).getByRole("button", {
        name: "Order",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.type(screen.getByPlaceholderText("Album / boxset title"), "New Vinyl Order");
    await user.type(screen.getByPlaceholderText("Price USD"), "42.50");
    await user.type(screen.getByPlaceholderText("Retailer"), "Bandcamp");
    await user.click(screen.getByRole("button", { name: /^Add$/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/preorders",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            title: "New Vinyl Order",
            price_usd: 42.5,
            retailer: "Bandcamp",
            order_date: null,
            expected_ship_date: null,
            order_type: "order",
            notes: null,
          }),
        }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Album / boxset title")).not.toBeInTheDocument();
    });

    // Re-open, flip to Pre-order, verify placeholder switches & POST sends order_type: "preorder"
    await user.click(screen.getByRole("button", { name: "Add Order" }));
    const typeToggle = screen.getByRole("group", { name: "New order type" });
    await user.click(within(typeToggle).getByRole("button", { name: "Pre-order" }));
    expect(screen.getByPlaceholderText("Est. ship (e.g. 2027-Q2)")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("Album / boxset title"), "New Vinyl Preorder");
    await user.type(screen.getByPlaceholderText("Price USD"), "55");
    await user.type(screen.getByPlaceholderText("Retailer"), "Mondo");
    await user.click(screen.getByRole("button", { name: /^Add$/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/preorders",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            title: "New Vinyl Preorder",
            price_usd: 55,
            retailer: "Mondo",
            order_date: null,
            expected_ship_date: null,
            order_type: "preorder",
            notes: null,
          }),
        }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Album / boxset title")).not.toBeInTheDocument();
    });

    // Open unassigned form, submit, verify POST and auto-collapse
    await user.click(screen.getByRole("button", { name: "Add Unassigned" }));
    await user.type(screen.getByPlaceholderText("Release title"), "Loose LP");
    await user.type(screen.getByPlaceholderText("Price USD"), "28");
    await user.type(screen.getByPlaceholderText("Retailer"), "Amazon");
    await user.click(screen.getByRole("button", { name: /^Add$/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/unassigned",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            title: "Loose LP",
            price_usd: 28,
            retailer: "Amazon",
            purchase_date: null,
            notes: null,
          }),
        }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Release title")).not.toBeInTheDocument();
    });
    expect(onRefresh).toHaveBeenCalledTimes(3);
  });

  it("filters Orders & Pre-orders rows by type and toggles order_type via row select", async () => {
    const patchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mixedOrders: PreorderRecord[] = [
      {
        ...SAMPLE_PREORDERS[0],
        order_type: "preorder",
        expected_ship_date: "2027-Q2",
      },
      {
        ...SAMPLE_PREORDERS[1],
        id: 3,
        title: "In-Transit Vinyl",
        order_type: "order",
        status: "shipped",
        expected_ship_date: "2027-01-05",
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue") {
        return new Response(JSON.stringify(emptyQueueResponse()), { status: 200 });
      }
      if (url.startsWith("/api/preorders/") && init?.method === "PATCH") {
        patchCalls.push({
          url,
          body: JSON.parse(String(init.body || "{}")) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ id: 3, order_type: "preorder" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={mixedOrders}
        unassigned={[]}
        releases={RELEASES}
        retailers={["Bandcamp", "Laced Records"]}
        onRefresh={onRefresh}
        onSelectRelease={vi.fn()}
        activeSubTab="orders"
      />,
    );

    expect(screen.getByText("Orders & Pre-orders (2)")).toBeInTheDocument();
    expect(screen.getByText("PRE-ORDER")).toBeInTheDocument();
    expect(screen.getByText("ORDER")).toBeInTheDocument();
    expect(screen.getByText(/Est\. ship: 2027-Q2/)).toBeInTheDocument();
    expect(screen.getByText(/Est\. delivery: 2027-01-05/)).toBeInTheDocument();

    const filterGroup = screen.getByRole("group", { name: "Filter by order type" });
    await user.click(within(filterGroup).getByRole("button", { name: "Orders (1)" }));
    expect(screen.getByText("In-Transit Vinyl")).toBeInTheDocument();
    expect(screen.queryByText("Future Boxset")).not.toBeInTheDocument();

    await user.click(within(filterGroup).getByRole("button", { name: "Pre-orders (1)" }));
    expect(screen.getByText("Future Boxset")).toBeInTheDocument();
    expect(screen.queryByText("In-Transit Vinyl")).not.toBeInTheDocument();

    await user.click(within(filterGroup).getByRole("button", { name: "All (2)" }));
    await user.selectOptions(
      screen.getByLabelText("Order type for In-Transit Vinyl"),
      "preorder",
    );

    await waitFor(() => {
      expect(patchCalls).toEqual([{ url: "/api/preorders/3", body: { order_type: "preorder" } }]);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("edits match details inline, links a sibling bundle record, and splits shared bundle amounts equally", async () => {
    let matches: Array<Record<string, unknown>> = [
      {
        release_id: 201,
        title: "Fog Hill OST",
        artists: ["Sample Artist"],
        retailer: "Xianyu",
        purchase_date: "2026-01-14",
        confidence: "high",
        evidence: "Bundle order",
        receipt_id: 10,
        receipt_filename: "bundle.jpg",
        receipt_url: "/api/receipts/10/file",
        order_number: "BUNDLE-1",
        retailer_detected: "Xianyu",
        currency: "CNY",
        item_price: 850,
        shipping_cost: 10,
        tax_amount: null,
        order_total: 860,
      },
    ];
    const patchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let postBody: Record<string, unknown> | null = null;

    const buildState = () => ({
      ...emptyQueueResponse(),
      items: [
        {
          id: 1,
          filename: "bundle.jpg",
          status: "done",
          scope: "missing_receipts",
          receipt_id: 10,
          content_type: "image/jpeg",
          receipt_url: "/api/receipts/10/file",
          match_count: matches.length,
          unmatched_count: 0,
          total_tokens: 300,
          cost_usd: 0.00004,
          model: "google/gemini-2.5-flash-lite",
          error_message: null,
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:01Z",
        },
      ],
      counts: { queued: 0, scanning: 0, done: 1, error: 0, total: 1 },
      matches,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify(buildState()), { status: 200 });
      }
      if (url === "/api/purchases/triage/queue/matches" && init?.method === "POST") {
        postBody = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        matches = [
          ...matches,
          {
            release_id: 301,
            title: "Aria Due",
            artists: ["Sample Artist"],
            retailer: "PlayAsia",
            purchase_date: postBody.purchase_date ?? "2026-01-14",
            confidence: "high",
            evidence: "Manually linked to receipt",
            receipt_id: 10,
            receipt_filename: "bundle.jpg",
            receipt_url: "/api/receipts/10/file",
            order_number: postBody.order_number ?? null,
            retailer_detected: postBody.retailer_detected ?? null,
            currency: postBody.currency ?? null,
            item_price: null,
            shipping_cost: null,
            tax_amount: null,
            order_total: postBody.order_total ?? null,
          },
        ];
        return new Response(JSON.stringify(buildState()), { status: 201 });
      }
      if (url.startsWith("/api/purchases/triage/queue/matches/") && init?.method === "PATCH") {
        const rid = Number(url.split("/").pop());
        const body = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        patchCalls.push({ url, body });
        matches = matches.map((m) => (m.release_id === rid ? { ...m, ...body } : m));
        return new Response(JSON.stringify(buildState()), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={RELEASES}
        retailers={["Xianyu"]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(await screen.findByText("Extracted Matches (1)")).toBeInTheDocument();

    // 1. Add sibling record via ReleasePickerModal
    await user.click(
      screen.getByRole("button", { name: "Add another record to receipt for Fog Hill OST" }),
    );
    expect(screen.getByText("Link Record to Receipt")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Aria Due/i }));

    await waitFor(() => {
      expect(postBody).toEqual({
        release_id: 301,
        receipt_id: 10,
        purchase_date: "2026-01-14",
        order_number: "BUNDLE-1",
        retailer_detected: "Xianyu",
        currency: "CNY",
        order_total: 860,
        evidence: "Manually linked to receipt",
      });
    });
    expect(await screen.findByText("2 records linked")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open receipt bundle.jpg" })).toHaveAttribute(
      "href",
      "/api/receipts/10/file",
    );
    expect(
      screen.getByRole("button", { name: "Add another record to bundle bundle.jpg" }),
    ).toBeInTheDocument();

    // Jump from yellow bundle box pill to matching row below and highlight it
    await user.click(screen.getByRole("button", { name: "Jump to Aria Due" }));
    expect(document.getElementById("triage-match-301")?.className).toContain("ring-amber-400/40");

    // 2. Click 1-click Split equally on the shared bundle bar
    await user.click(screen.getByRole("button", { name: "Split bundle equally for bundle.jpg" }));
    await waitFor(() => {
      expect(patchCalls).toEqual([
        {
          url: "/api/purchases/triage/queue/matches/201",
          body: { item_price: 425, shipping_cost: 5 },
        },
        {
          url: "/api/purchases/triage/queue/matches/301",
          body: { item_price: 425, shipping_cost: 5 },
        },
      ]);
    });
    expect(await screen.findAllByText("Item 425.00 CNY")).toHaveLength(2);
    expect(screen.getAllByText("Ship 5.00 CNY")).toHaveLength(2);

    // 3. Inline edit on Fog Hill OST
    await user.click(screen.getByRole("button", { name: "Edit details for Fog Hill OST" }));
    const itemInput = screen.getByLabelText("Item Price");
    await user.clear(itemInput);
    await user.type(itemInput, "450");
    const orderInput = screen.getByLabelText("Order #");
    await user.clear(orderInput);
    await user.type(orderInput, "BUNDLE-FIXED");
    await user.click(screen.getByRole("button", { name: "Save Details" }));

    await waitFor(() => {
      expect(patchCalls[2]).toEqual({
        url: "/api/purchases/triage/queue/matches/201",
        body: {
          currency: "CNY",
          item_price: 450,
          shipping_cost: 5,
          tax_amount: null,
          order_total: 860,
          order_number: "BUNDLE-FIXED",
          retailer_detected: "Xianyu",
        },
      });
    });
    expect(await screen.findAllByText("Order #BUNDLE-FIXED")).toHaveLength(2);
    expect(screen.getByText("Item 450.00 CNY")).toBeInTheDocument();
  });

  it("browses Missing Receipts and Missing Dates scope lists and filters by retailer", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify(emptyQueueResponse()), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onSelectRelease = vi.fn();
    const releasesWithCounts: ReleaseSummary[] = [
      { ...RELEASES[0], receipt_count: 1 }, // dated + has receipt
      { ...RELEASES[1], receipt_count: 0 }, // missing date + missing receipt (Xianyu)
      { ...RELEASES[2], receipt_count: 0 }, // missing date + missing receipt (PlayAsia)
      { ...RELEASES[3], receipt_count: 0 }, // missing date + missing receipt (PlayAsia)
    ];

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={releasesWithCounts}
        retailers={["Amazon", "Xianyu", "PlayAsia"]}
        onRefresh={vi.fn()}
        onSelectRelease={onSelectRelease}
      />,
    );

    expect(await screen.findByText("Missing Receipts Scope (3)")).toBeInTheDocument();
    // Collapsed initially
    expect(screen.queryByPlaceholderText(/Filter missing records/i)).not.toBeInTheDocument();

    // Expand via retailer pill
    await user.click(screen.getByRole("button", { name: "Xianyu (1)" }));
    expect(screen.getByPlaceholderText(/Filter missing records/i)).toBeInTheDocument();
    expect(screen.getByText("Fog Hill OST")).toBeInTheDocument();
    expect(screen.queryByText("Aria Due")).not.toBeInTheDocument();
    expect(screen.queryByText("Already Dated LP")).not.toBeInTheDocument();

    // Clicking title opens drawer via onSelectRelease
    await user.click(screen.getByRole("button", { name: "Fog Hill OST" }));
    expect(onSelectRelease).toHaveBeenCalledWith(201);

    // Switch scope toggle to Missing Dates -> title updates to Missing Dates Scope
    await user.click(screen.getByRole("button", { name: /Missing Dates \(/i }));
    expect(screen.getByText("Missing Dates Scope (3)")).toBeInTheDocument();

    // Collapse list cleanly
    await user.click(screen.getByRole("button", { name: "Toggle missing scope list" }));
    expect(screen.queryByPlaceholderText(/Filter missing records/i)).not.toBeInTheDocument();
  });

  it("excludes no_receipt records from missing scope and marks records no receipt in 1 click", async () => {
    let putBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue") {
        return new Response(
          JSON.stringify({
            ...emptyQueueResponse(),
            coverage: {
              total_priced: 3,
              with_receipt: 1,
              no_receipt: 1,
              missing_receipt: 1,
              missing_date: 0,
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/collection/201/purchase" && init?.method === "PUT") {
        putBody = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...putBody, release_id: 201 }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const mixed: ReleaseSummary[] = [
      { ...RELEASES[0], receipt_count: 1 },
      { ...RELEASES[1], receipt_count: 0 },
      {
        ...RELEASES[2],
        receipt_count: 0,
        purchase: { ...RELEASES[2].purchase!, no_receipt: true },
      },
    ];

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={mixed}
        retailers={["Amazon", "Xianyu", "PlayAsia"]}
        onRefresh={onRefresh}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(await screen.findByText("1/2 receipts")).toBeInTheDocument();
    expect(screen.getByText("1 no receipt")).toBeInTheDocument();
    expect(screen.getByText("Missing Receipts Scope (1)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Toggle missing scope list" }));
    expect(screen.getByText("Fog Hill OST")).toBeInTheDocument();
    expect(screen.queryByText("Aria Due")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mark Fog Hill OST as no receipt" }));
    await waitFor(() => {
      expect(putBody).toMatchObject({
        price_usd: 57.3,
        retailer: "Xianyu",
        no_receipt: true,
      });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows unpriced releases in ReleasePickerModal with No Cost badge and creates purchases from unpriced matches", async () => {
    const unpricedRelease = makeRelease({
      instance_id: 9,
      release_id: 901,
      title: "Newly Synced OST",
      artists: ["JP Composer"],
      date_added: "2026-12-20T00:00:00Z",
      purchase: null,
      receipt_count: 0,
    });
    const releasesWithUnpriced: ReleaseSummary[] = [RELEASES[0], unpricedRelease];

    let matches: Array<Record<string, unknown>> = [
      {
        release_id: 901,
        title: "Newly Synced OST",
        artists: ["JP Composer"],
        retailer: "",
        purchase_date: "2026-12-01",
        confidence: "high",
        evidence: "Order #XY958 total 958 CNY",
        receipt_id: 55,
        receipt_filename: "xianyu.png",
        receipt_url: "/api/receipts/55/file",
        order_number: "XY958",
        retailer_detected: "Xianyu",
        currency: "CNY",
        item_price: 958,
        order_total: 958,
        has_purchase: false,
        suggested_price_usd: 137.57,
      },
    ];
    let applyPayload: unknown = null;

    const buildState = () => ({
      ...emptyQueueResponse(),
      coverage: {
        total_priced: 1,
        with_receipt: 0,
        no_receipt: 0,
        missing_receipt: 1,
        missing_date: 0,
        unpriced_missing_receipt: 1,
      },
      items: [
        {
          id: 1,
          filename: "xianyu.png",
          status: "done",
          scope: "missing_receipts",
          receipt_id: 55,
          content_type: "image/png",
          receipt_url: "/api/receipts/55/file",
          match_count: matches.length,
          unmatched_count: 0,
          total_tokens: 250,
          cost_usd: 0.00003,
          model: "google/gemini-2.5-flash-lite",
          error_message: null,
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:01Z",
        },
      ],
      counts: { queued: 0, scanning: 0, done: 1, error: 0, total: 1 },
      matches,
    });

    const secondUnpriced = makeRelease({
      instance_id: 10,
      release_id: 902,
      title: "Unmatched Synced LP",
      artists: ["Indie Artist"],
      date_added: "2026-12-21T00:00:00Z",
      purchase: null,
      receipt_count: 0,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify(buildState()), { status: 200 });
      }
      if (url === "/api/purchases/triage/queue/apply" && init?.method === "POST") {
        applyPayload = JSON.parse(String(init.body || "{}"));
        matches = [];
        return new Response(JSON.stringify(buildState()), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={[...releasesWithUnpriced, secondUnpriced]}
        retailers={["Amazon", "Xianyu"]}
        onRefresh={onRefresh}
        onSelectRelease={vi.fn()}
      />,
    );

    // Scope count combines missing_receipt (1) + unpriced_missing_receipt (1) = 2
    expect(
      await screen.findByRole("button", { name: "Collection Receipts (2)" }),
    ).toBeInTheDocument();

    // Open ReleasePickerModal from the receipt chip's + button -> unpriced release shows No Cost
    await user.click(screen.getByRole("button", { name: "Link record to xianyu.png" }));
    const dialog = screen.getByRole("dialog");
    const unpricedPickerBtn = within(dialog).getByRole("button", {
      name: /Unmatched Synced LP/i,
    });
    expect(within(unpricedPickerBtn).getByText("No Cost")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    // Unpriced match card renders New Purchase badge and pre-filled Paid (USD) & Retailer inputs
    expect(screen.getByText("New Purchase")).toBeInTheDocument();
    const priceInput = screen.getByLabelText("Paid (USD) for Newly Synced OST");
    const retailerInput = screen.getByLabelText("Retailer for Newly Synced OST");
    expect(priceInput).toHaveValue(137.57);
    expect(retailerInput).toHaveValue("Xianyu");

    // Edit values and apply -> POST sends price_usd + retailer + purchase_date
    await user.clear(priceInput);
    await user.type(priceInput, "139.25");
    await user.clear(retailerInput);
    await user.type(retailerInput, "Xianyu JP");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(applyPayload).toEqual({
        items: [
          {
            release_id: 901,
            purchase_date: "2026-12-01",
            price_usd: 139.25,
            retailer: "Xianyu JP",
          },
        ],
      });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("navigates via Scan Receipt shortcut on OrdersPanel and renders preorder receipt metadata", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify(emptyQueueResponse()), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const richPreorders: PreorderRecord[] = [
      {
        ...SAMPLE_PREORDERS[0],
        expected_ship_date: "2027-Q2",
        order_number: "BC-2027",
        receipt_id: 77,
        receipt_filename: "bc-po.pdf",
        receipt_url: "/api/receipts/77/file",
      },
    ];

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={richPreorders}
        unassigned={[]}
        releases={[]}
        retailers={["Bandcamp"]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    // Switch to Orders & Pre-orders tab
    await user.click(await screen.findByRole("tab", { name: /Orders & Pre-orders/i }));

    // Existing row without order_type preserves PRE-ORDER and displays Est. ship, Order #, and View Receipt
    expect(screen.getByText(/Est\. ship: 2027-Q2/)).toBeInTheDocument();
    expect(screen.getByText("Order #BC-2027")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View Receipt" })).toHaveAttribute(
      "href",
      "/api/receipts/77/file",
    );

    // Scan Receipt shortcut switches to Receipt Intake with Orders & Pre-orders active
    await user.click(screen.getByRole("button", { name: "Scan Receipt" }));
    expect(
      await screen.findByText(/Drop order or pre-order confirmation screenshots or PDFs here/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Missing Receipts Scope/i)).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Receipt Intake/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("reviews preorder drafts with duplicate warnings, split equally, inline edit, batch add, and unmatched promotion", async () => {
    let drafts: Array<Record<string, unknown>> = [
      {
        id: 1,
        title: "Hades II 2LP",
        retailer: "iam8bit",
        order_date: "2026-12-10",
        expected_ship_date: "2027-Q2",
        order_number: "I8B-99",
        currency: "USD",
        item_price: 40,
        shipping_cost: 10,
        tax_amount: 4,
        order_total: 94,
        price_usd: 47,
        confidence: "high",
        evidence: "Order #I8B-99 item 1",
        notes: "Order #I8B-99",
        receipt_id: 88,
        receipt_filename: "bundle-po.pdf",
        receipt_url: "/api/receipts/88/file",
        duplicate_preorder_id: null,
        duplicate_preorder_title: null,
        created_at: "2026-12-26T00:00:00Z",
        updated_at: "2026-12-26T00:00:01Z",
      },
      {
        id: 2,
        title: "Future Boxset",
        retailer: "Bandcamp",
        order_date: "2026-12-10",
        expected_ship_date: "2027-Q3",
        order_number: "I8B-99",
        currency: "USD",
        item_price: 40,
        shipping_cost: 10,
        tax_amount: 4,
        order_total: 94,
        price_usd: 47,
        confidence: "medium",
        evidence: "Order #I8B-99 item 2",
        notes: "Order #I8B-99",
        receipt_id: 88,
        receipt_filename: "bundle-po.pdf",
        receipt_url: "/api/receipts/88/file",
        duplicate_preorder_id: 1,
        duplicate_preorder_title: "Future Boxset",
        created_at: "2026-12-26T00:00:00Z",
        updated_at: "2026-12-26T00:00:01Z",
      },
    ];
    let unmatched: Array<Record<string, unknown>> = [
      {
        id: 50,
        label: "Chrono Trigger PO",
        purchase_date: "2026-12-20",
        evidence: "Order #CT-50",
        receipt_id: 90,
        receipt_filename: "mixed.pdf",
        receipt_url: "/api/receipts/90/file",
        retailer_detected: "Square Enix",
        order_number: "CT-50",
        expected_ship_date: "2027-04",
        currency: "JPY",
        item_price: 5500,
        order_total: 6500,
        suggested_price_usd: 44.2,
      },
    ];
    const patchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let applyBody: unknown = null;

    const buildState = () => ({
      ...emptyQueueResponse(),
      matches: [],
      unmatched,
      preorder_drafts: drafts,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify(buildState()), { status: 200 });
      }
      if (url.startsWith("/api/purchases/triage/queue/preorders/") && init?.method === "PATCH") {
        const id = Number(url.split("/").pop());
        const body = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        patchCalls.push({ url, body });
        drafts = drafts.map((d) =>
          d.id === id ? { ...d, ...body, updated_at: "2026-12-26T00:01:00Z" } : d,
        );
        return new Response(JSON.stringify(buildState()), { status: 200 });
      }
      if (url === "/api/purchases/triage/queue/preorders/apply" && init?.method === "POST") {
        applyBody = JSON.parse(String(init.body || "{}"));
        const ids = new Set(
          ((applyBody as { items: Array<{ draft_id: number }> }).items ?? []).map(
            (it) => it.draft_id,
          ),
        );
        drafts = drafts.filter((d) => !ids.has(Number(d.id)));
        return new Response(JSON.stringify(buildState()), { status: 200 });
      }
      if (url === "/api/purchases/triage/queue/unmatched/50/preorder" && init?.method === "POST") {
        unmatched = [];
        drafts = [
          ...drafts,
          {
            id: 3,
            title: "Chrono Trigger PO",
            retailer: "Square Enix",
            order_date: "2026-12-20",
            expected_ship_date: "2027-04",
            order_number: "CT-50",
            currency: "JPY",
            item_price: 5500,
            order_total: 6500,
            price_usd: 44.2,
            confidence: "medium",
            evidence: "Order #CT-50",
            receipt_id: 90,
            receipt_filename: "mixed.pdf",
            receipt_url: "/api/receipts/90/file",
            duplicate_preorder_id: null,
            duplicate_preorder_title: null,
            created_at: "2026-12-26T00:02:00Z",
            updated_at: "2026-12-26T00:02:00Z",
          },
        ];
        return new Response(JSON.stringify(buildState()), { status: 200 });
      }
      if (url === "/api/purchases/triage/queue/preorders/2" && init?.method === "DELETE") {
        drafts = drafts.filter((d) => d.id !== 2);
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={SAMPLE_PREORDERS}
        unassigned={[]}
        releases={RELEASES}
        retailers={["Bandcamp", "iam8bit"]}
        onRefresh={onRefresh}
        onSelectRelease={vi.fn()}
      />,
    );

    // Tab badge counts preorder drafts (2)
    const receiptTab = await screen.findByRole("tab", { name: /Receipt Intake/i });
    await waitFor(() => {
      expect(within(receiptTab).getByText("2")).toBeInTheDocument();
    });

    // Duplicate draft unchecked by default -> Add Selected (1)
    expect(screen.getByText("Extracted Order Drafts (2)")).toBeInTheDocument();
    expect(screen.getByText("Possible duplicate: Future Boxset")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Select preorder draft for Hades II 2LP" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Select preorder draft for Future Boxset" }),
    ).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Add Selected (1)" })).toBeInTheDocument();

    // Drafts default to Order ("Add Order"); flipping Hades II 2LP pill switches button to "Add Pre-order"
    const hadesCard = document.getElementById("preorder-draft-1")!;
    expect(within(hadesCard).getByRole("button", { name: "Add Order" })).toBeInTheDocument();
    await user.click(
      within(screen.getByRole("group", { name: "Order type for Hades II 2LP" })).getByRole(
        "button",
        { name: "Pre-order" },
      ),
    );
    expect(within(hadesCard).getByRole("button", { name: "Add Pre-order" })).toBeInTheDocument();

    // Multi-item bundle bar splits equally
    expect(screen.getByText("2 items")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Split preorder bundle equally for bundle-po.pdf" }),
    );
    await waitFor(() => {
      expect(patchCalls).toHaveLength(2);
    });
    expect(patchCalls[0]).toEqual({
      url: "/api/purchases/triage/queue/preorders/1",
      body: { item_price: 40, shipping_cost: 5, tax_amount: 2, price_usd: 47 },
    });

    // Unmatched order displays metadata and + Save as Order promotes it to drafts
    expect(screen.getByText("Chrono Trigger PO")).toBeInTheDocument();
    expect(screen.getByText("Square Enix")).toBeInTheDocument();
    expect(screen.getByText(/6500\.00 JPY/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save as Order" }));
    expect(await screen.findByText("Extracted Order Drafts (3)")).toBeInTheDocument();
    expect(screen.queryByText("Chrono Trigger PO")).not.toBeInTheDocument(); // now inside title input

    // Inline breakdown editor on Hades II 2LP
    await user.click(screen.getByRole("button", { name: "Edit breakdown for Hades II 2LP" }));
    const notesInput = screen.getByLabelText("Draft notes for Hades II 2LP");
    await user.clear(notesInput);
    await user.type(notesInput, "Collector edition");
    await user.click(screen.getByRole("button", { name: "Save Details" }));
    await waitFor(() => {
      expect(patchCalls[2].url).toBe("/api/purchases/triage/queue/preorders/1");
      expect(patchCalls[2].body.notes).toBe("Collector edition");
      expect(patchCalls[2].body.order_type).toBe("preorder");
    });

    // Dismiss duplicate draft #2
    await user.click(
      screen.getByRole("button", { name: "Dismiss preorder draft for Future Boxset" }),
    );
    expect(await screen.findByText("Extracted Order Drafts (2)")).toBeInTheDocument();

    // Batch apply remaining selected drafts (Hades II 2LP flipped to preorder + Chrono Trigger PO defaulting to order)
    await user.click(screen.getByRole("button", { name: "Add Selected (2)" }));
    await waitFor(() => {
      expect(applyBody).toEqual({
        items: [
          {
            draft_id: 1,
            order_type: "preorder",
            title: "Hades II 2LP",
            retailer: "iam8bit",
            price_usd: 47,
            order_date: "2026-12-10",
            expected_ship_date: "2027-Q2",
          },
          {
            draft_id: 3,
            order_type: "order",
            title: "Chrono Trigger PO",
            retailer: "Square Enix",
            price_usd: 44.2,
            order_date: "2026-12-20",
            expected_ship_date: "2027-04",
          },
        ],
      });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Extracted Order Drafts/)).not.toBeInTheDocument();
  });

  it("prefills manual link modal from detected_summary and shows Clear Workbench reassurance copy", async () => {
    let createdPayload: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            ...emptyQueueResponse(),
            counts: { queued: 0, scanning: 0, done: 1, error: 0, total: 1 },
            items: [
              {
                id: 10,
                filename: "paypal-clip.png",
                status: "done",
                scope: "missing_receipts",
                receipt_id: 66,
                content_type: "image/png",
                receipt_url: "/api/receipts/66/file",
                match_count: 0,
                unmatched_count: 0,
                total_tokens: 210,
                cost_usd: 0.00002,
                model: "google/gemini-2.5-flash-lite",
                error_message: null,
                detected_summary: {
                  purchase_date: "2026-07-15",
                  order_number: "PP-99",
                  retailer_detected: "PayPal *VinylShop",
                  currency: "USD",
                  item_price: 42,
                  shipping_cost: 6,
                  tax_amount: 0,
                  order_total: 48,
                  evidence: "PayPal receipt $48.00",
                },
                created_at: "2026-12-26T00:00:00Z",
                updated_at: "2026-12-26T00:00:01Z",
              },
            ],
            matches: [],
            unmatched: [],
            preorder_drafts: [],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/purchases/triage/queue/matches" && init?.method === "POST") {
        createdPayload = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify(emptyQueueResponse()), { status: 201 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={RELEASES}
        retailers={[]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(await screen.findByRole("button", { name: "Clear Workbench" })).toBeInTheDocument();
    expect(
      screen.getByText(/All items processed — saved receipts stay archived/i),
    ).toBeInTheDocument();

    const pill = screen.getByTitle(/PayPal \*VinylShop · \$48\.00 · 2026-07-15/);
    expect(pill).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Link record to paypal-clip.png" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Fog Hill OST/i }));

    await waitFor(() => {
      expect(createdPayload).toEqual({
        release_id: 201,
        receipt_id: 66,
        purchase_date: "2026-07-15",
        order_number: "PP-99",
        retailer_detected: "PayPal *VinylShop",
        currency: "USD",
        item_price: 42,
        shipping_cost: 6,
        tax_amount: 0,
        order_total: 48,
        evidence: "PayPal receipt $48.00",
      });
    });
  });

  it("smart-defaults Update purchase on already-priced matches based on placeholder retailer", async () => {
    let applyBody: unknown = null;
    const mixedReleases = [
      makeRelease({
        instance_id: 1,
        release_id: 401,
        title: "Secondhand LP",
        purchase: {
          release_id: 401,
          price_usd: 35,
          retailer: "Offline Second Hand",
          purchase_date: "2026-02-01",
          currency: "USD",
          original_amount: 35,
          notes: null,
          created_at: "",
          updated_at: "",
        },
      }),
      makeRelease({
        instance_id: 2,
        release_id: 402,
        title: "Split Bundle LP",
        purchase: {
          release_id: 402,
          price_usd: 40,
          retailer: "PlayAsia",
          purchase_date: "2026-02-02",
          currency: "USD",
          original_amount: 40,
          notes: null,
          created_at: "",
          updated_at: "",
        },
      }),
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            ...emptyQueueResponse(),
            matches: [
              {
                release_id: 401,
                title: "Secondhand LP",
                artists: ["Artist A"],
                retailer: "Offline Second Hand",
                existing_retailer: "Offline Second Hand",
                existing_price_usd: 35,
                purchase_date: "2026-02-01",
                confidence: "high",
                evidence: "Bandcamp receipt",
                retailer_detected: "Bandcamp",
                currency: "USD",
                order_total: 42.5,
                has_purchase: true,
                suggested_price_usd: 42.5,
              },
              {
                release_id: 402,
                title: "Split Bundle LP",
                artists: ["Artist B"],
                retailer: "PlayAsia",
                existing_retailer: "PlayAsia",
                existing_price_usd: 40,
                purchase_date: "2026-02-02",
                confidence: "high",
                evidence: "Multi-item order total",
                retailer_detected: "PlayAsia",
                currency: "USD",
                order_total: 95,
                has_purchase: true,
                suggested_price_usd: 95,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/purchases/triage/queue/apply" && init?.method === "POST") {
        applyBody = JSON.parse(String(init.body || "{}"));
        return new Response(JSON.stringify(emptyQueueResponse()), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={mixedReleases}
        retailers={["Bandcamp", "PlayAsia"]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    const placeholderCheckbox = await screen.findByRole("checkbox", {
      name: "Update purchase for Secondhand LP",
    });
    const normalCheckbox = screen.getByRole("checkbox", {
      name: "Update purchase for Split Bundle LP",
    });
    expect(placeholderCheckbox).toBeChecked();
    expect(normalCheckbox).not.toBeChecked();
    expect(screen.getByText("$35.00 → $42.50")).toBeInTheDocument();
    expect(screen.getByText("Offline Second Hand → Bandcamp")).toBeInTheDocument();
    expect(screen.getByLabelText("Paid (USD) for Secondhand LP")).toHaveValue(42.5);
    expect(screen.getByLabelText("Retailer for Secondhand LP")).toHaveValue("Bandcamp");

    await user.click(screen.getByRole("button", { name: "Apply Selected (2)" }));
    await waitFor(() => {
      expect(applyBody).toEqual({
        items: [
          {
            release_id: 401,
            purchase_date: "2026-02-01",
            price_usd: 42.5,
            retailer: "Bandcamp",
          },
          {
            release_id: 402,
            purchase_date: "2026-02-02",
          },
        ],
      });
    });
  });

  it("renders Open Camera capture button and enqueues captured receipt photos", async () => {
    let enqueueBody: { images?: Array<{ filename: string; image_data_url: string }>; scope?: string } | null =
      null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify(emptyQueueResponse()), { status: 200 });
      }
      if (url === "/api/purchases/triage/queue" && init?.method === "POST") {
        enqueueBody = JSON.parse(String(init.body ?? "{}"));
        return new Response(JSON.stringify(emptyQueueResponse()), { status: 202 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={RELEASES}
        retailers={["Xianyu"]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    const cameraBtn = await screen.findByRole("button", { name: "Open Camera" });
    expect(cameraBtn).toBeInTheDocument();

    const cameraInput = screen.getByLabelText("Capture receipt photo with camera") as HTMLInputElement;
    expect(cameraInput).toHaveAttribute("accept", "image/*");
    expect(cameraInput).toHaveAttribute("capture", "environment");

    const photo = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "camera-receipt.jpg", {
      type: "image/jpeg",
    });
    await user.upload(cameraInput, photo);

    await waitFor(() => {
      expect(enqueueBody?.scope).toBe("missing_receipts");
      expect(enqueueBody?.images).toHaveLength(1);
      expect(enqueueBody?.images?.[0]?.filename).toBe("camera-receipt.jpg");
      expect(enqueueBody?.images?.[0]?.image_data_url).toMatch(/^data:image\/jpeg;base64,/);
    });
  });

  it("gates preorder and unassigned trash deletes behind ConfirmDialog", async () => {
    const deleteCalls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "DELETE") {
        deleteCalls.push(url);
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const unassignedItem: UnassignedRecord = {
      id: 9,
      title: "Mystery LP",
      price_usd: 38.5,
      retailer: "PlayAsia",
      purchase_date: "2026-10-02",
      notes: null,
      created_at: "",
      updated_at: "",
    };

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={SAMPLE_PREORDERS}
        unassigned={[unassignedItem]}
        releases={RELEASES}
        retailers={["Bandcamp", "PlayAsia"]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("tab", { name: /Orders & Pre-orders/i }));

    // Pre-order delete guard
    await user.click(screen.getByRole("button", { name: "Delete order Future Boxset" }));
    const poDialog = await screen.findByRole("dialog");
    expect(poDialog).toHaveTextContent("Future Boxset");
    expect(poDialog).toHaveTextContent("Bandcamp");
    expect(deleteCalls).toHaveLength(0);

    await user.click(within(poDialog).getByRole("button", { name: "Cancel" }));
    expect(deleteCalls).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Delete order Future Boxset" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteCalls).toEqual(["/api/preorders/1"]));

    // Unassigned purchase delete guard
    await user.click(screen.getByRole("button", { name: "Delete unassigned Mystery LP" }));
    const uaDialog = await screen.findByRole("dialog");
    expect(uaDialog).toHaveTextContent("Mystery LP");
    expect(uaDialog).toHaveTextContent("PlayAsia");
    expect(deleteCalls).toHaveLength(1);

    await user.click(within(uaDialog).getByRole("button", { name: "Cancel" }));
    expect(deleteCalls).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Delete unassigned Mystery LP" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteCalls).toEqual(["/api/preorders/1", "/api/unassigned/9"]));
  });

  it("splits a single extracted order draft with inline overrides and adds items via bundle banner and queue pill", async () => {
    let nextId = 20;
    let drafts: Array<Record<string, unknown>> = [
      {
        id: 13,
        title: "Soundtrack Bundle (2LP)",
        retailer: "Sample Shop",
        order_date: "2026-12-30",
        expected_ship_date: null,
        order_number: "ORD-101",
        order_type: "order",
        currency: "USD",
        item_price: 87.25,
        shipping_cost: null,
        tax_amount: null,
        order_total: null,
        price_usd: 87.25,
        confidence: "high",
        evidence: "2 vinyl bundle",
        notes: null,
        source_item_id: 7,
        receipt_id: 55,
        receipt_filename: "bundle-receipt.png",
        receipt_url: "/api/receipts/55/file",
        duplicate_preorder_id: null,
        duplicate_preorder_title: null,
        created_at: "2026-12-30T00:00:00Z",
        updated_at: "2026-12-30T00:00:00Z",
      },
    ];
    let splitBody: Record<string, unknown> | null = null;
    const createBodies: Array<Record<string, unknown>> = [];

    const buildState = () => ({
      ...emptyQueueResponse(),
      counts: { queued: 0, scanning: 0, done: 1, error: 0, total: 1 },
      items: [
        {
          id: 7,
          filename: "bundle-receipt.png",
          status: "done",
          scope: "new_preorders",
          receipt_id: 55,
          content_type: "image/png",
          receipt_url: "/api/receipts/55/file",
          match_count: 0,
          unmatched_count: 0,
          total_tokens: 150,
          cost_usd: 0.00001,
          model: "google/gemini-2.5-flash-lite",
          error_message: null,
          detected_summary: null,
          created_at: "2026-12-30T00:00:00Z",
          updated_at: "2026-12-30T00:00:00Z",
        },
      ],
      preorder_drafts: drafts,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/purchases/triage/queue" && (!init?.method || init.method === "GET")) {
          return new Response(JSON.stringify(buildState()), { status: 200 });
        }
        if (url === "/api/purchases/triage/queue/preorders/13/split" && init?.method === "POST") {
          splitBody = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
          const first = {
            ...drafts[0],
            order_date: splitBody.order_date,
            price_usd: 43.63,
            item_price: 43.63,
            order_total: 87.25,
            updated_at: "2026-12-30T00:01:00Z",
          };
          const second = {
            ...first,
            id: nextId++,
            title: `${String(splitBody.title)} (2)`,
            price_usd: 43.62,
            item_price: 43.62,
          };
          drafts = [first, second];
          return new Response(JSON.stringify(buildState()), { status: 201 });
        }
        if (url === "/api/purchases/triage/queue/preorders" && init?.method === "POST") {
          const body = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
          createBodies.push(body);
          drafts = [
            ...drafts,
            {
              ...drafts[0],
              id: nextId++,
              title: "New Order Item",
              item_price: null,
              price_usd: null,
              evidence: "Manually added from receipt",
              updated_at: `2026-12-30T00:02:0${createBodies.length}Z`,
            },
          ];
          return new Response(JSON.stringify(buildState()), { status: 201 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const user = userEvent.setup();
    render(
      <PurchasesPage
        inbox={[]}
        preorders={[]}
        unassigned={[]}
        releases={RELEASES}
        retailers={["Sample Shop"]}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    const dateInput = await screen.findByLabelText("Draft order date for Soundtrack Bundle (2LP)");
    await user.clear(dateInput);
    await user.type(dateInput, "2026-12-28");

    await user.click(
      screen.getByRole("button", { name: "Split draft for Soundtrack Bundle (2LP)" }),
    );
    await waitFor(() => {
      expect(splitBody).toEqual({
        count: 2,
        title: "Soundtrack Bundle (2LP)",
        retailer: "Sample Shop",
        order_date: "2026-12-28",
        expected_ship_date: null,
        order_type: "order",
        price_usd: 87.25,
      });
    });

    expect(await screen.findByText("Extracted Order Drafts (2)")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Draft landed USD for Soundtrack Bundle (2LP)"),
    ).toHaveValue(43.63);
    expect(
      screen.getByLabelText("Draft landed USD for Soundtrack Bundle (2LP) (2)"),
    ).toHaveValue(43.62);
    expect(
      screen.getByRole("button", { name: "Split preorder bundle equally for bundle-receipt.png" }),
    ).toBeInTheDocument();

    // Add item from bundle banner
    await user.click(
      screen.getByRole("button", {
        name: "Add another order item to bundle bundle-receipt.png",
      }),
    );
    expect(await screen.findByText("Extracted Order Drafts (3)")).toBeInTheDocument();
    expect(createBodies[0]).toEqual({ receipt_id: 55, source_item_id: 7 });

    // Add item from queue pill '+'
    await user.click(
      screen.getByRole("button", { name: "Add order draft to bundle-receipt.png" }),
    );
    expect(await screen.findByText("Extracted Order Drafts (4)")).toBeInTheDocument();
    expect(createBodies[1]).toEqual({ receipt_id: 55, source_item_id: 7 });
  });
});
