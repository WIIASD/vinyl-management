import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MissingDatesTriage,
  buildGmailSearchUrl,
  extractDateHint,
  extractOrderToken,
} from "../components/MissingDatesTriage";
import type { ReleaseSummary } from "../types";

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

describe("MissingDatesTriage helpers", () => {
  it("extracts date hints and order tokens and builds Gmail search URLs", () => {
    expect(extractDateHint("Ordered 2026-06-06", null)).toBe("2026-06-06");
    expect(extractDateHint("Receipt 6/5/2025", null)).toBe("2025-06-05");
    expect(extractOrderToken("Order LRUS129379", null)).toBe("LRUS129379");
    expect(extractOrderToken("Discogs order #4185030222.", null)).toBe("4185030222");

    const url = buildGmailSearchUrl(
      makeRelease({
        title: "Dave The Diver",
        purchase: {
          release_id: 100,
          price_usd: 57.63,
          retailer: "Laced Records",
          purchase_date: null,
          currency: "USD",
          original_amount: 57.63,
          notes: "migrated from preorders Order LRUS129379",
          created_at: "",
          updated_at: "",
        },
      }),
    );
    expect(url).toBe("https://mail.google.com/mail/u/0/#search/LRUS129379");
  });
});

describe("MissingDatesTriage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("filters missing dates, saves note hints, inline dates, discogs dates, and group batches", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const onRefresh = vi.fn();
    const user = userEvent.setup();

    render(
      <MissingDatesTriage
        releases={RELEASES}
        onRefresh={onRefresh}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(screen.getByText(/Missing Purchase Dates \(3\)/i)).toBeInTheDocument();
    expect(screen.getByText(/1 \/ 4 dated \(25%\)/i)).toBeInTheDocument();
    expect(screen.queryByText("Already Dated LP")).not.toBeInTheDocument();

    // 1-click note date hint preserves currency, original_amount, notes, price, retailer
    await user.click(screen.getByRole("button", { name: /Note date: 2026-06-06/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/201/purchase",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            price_usd: 57.3,
            retailer: "Xianyu",
            purchase_date: "2026-06-06",
            currency: "CNY",
            original_amount: 399,
            notes: "Ordered 2026-06-06 | Order #XY12345",
          }),
        }),
      );
    });

    // Inline date save
    const ariaDueInput = screen.getByLabelText("Purchase date for Aria Due");
    await user.type(ariaDueInput, "2026-08-15");
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/301/purchase",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"purchase_date":"2026-08-15"'),
        }),
      );
    });

    // Use Discogs Date button (first button belongs to newest PlayAsia item: 302 Aria Tre)
    const discogsDateBtns = screen.getAllByRole("button", { name: "Use Discogs Date" });
    await user.click(discogsDateBtns[0]);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/302/purchase",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"purchase_date":"2026-09-21"'),
        }),
      );
    });

    // Batch apply to PlayAsia group (2 items)
    const batchInput = screen.getByLabelText("Batch purchase date for PlayAsia");
    await user.type(batchInput, "2026-08-20");
    await user.click(screen.getByRole("button", { name: "Apply to all 2" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/301/purchase",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"purchase_date":"2026-08-20"'),
        }),
      );
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/302/purchase",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"purchase_date":"2026-08-20"'),
        }),
      );
    });

    expect(onRefresh).toHaveBeenCalledTimes(4);
  });

  it("uploads a buying-history screenshot to the persistent queue, reviews matches, and applies selected dates", async () => {
    let applied = false;
    const queueDone = () => ({
      llm_configured: true,
      llm_model: "google/gemini-2.5-flash-lite",
      running: false,
      counts: { queued: 0, scanning: 0, done: 1, error: 0, total: 1 },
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
        return new Response(
          JSON.stringify(
            uploaded
              ? queueDone()
              : {
                  llm_configured: true,
                  llm_model: "google/gemini-2.5-flash-lite",
                  running: false,
                  counts: { queued: 0, scanning: 0, done: 0, error: 0, total: 0 },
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
                },
          ),
          { status: 200 },
        );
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
      <MissingDatesTriage
        releases={RELEASES}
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
      <MissingDatesTriage
        releases={RELEASES}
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
      <MissingDatesTriage
        releases={RELEASES}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    expect(await screen.findByText("Extracted Matches (3)")).toBeInTheDocument();
    expect(screen.getByText("950 tok")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply Selected (3)" })).toBeInTheDocument();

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
      <MissingDatesTriage
        releases={datedOnlyReleases}
        onRefresh={vi.fn()}
        onSelectRelease={vi.fn()}
      />,
    );

    // Scanner remains visible even though all records already have purchase dates
    expect(await screen.findByText("All 1 purchases have a purchase date recorded.")).toBeInTheDocument();
    expect(await screen.findByText("0/1 receipts")).toBeInTheDocument();

    const fileInput = screen.getByLabelText(
      "Upload buying-history screenshots or PDFs",
    ) as HTMLInputElement;
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    await user.upload(fileInput, new File([pdfBytes], "amazon.pdf", { type: "application/pdf" }));

    expect(sentScopes).toEqual(["missing_receipts"]);
    expect(await screen.findByText("Receipt backfill")).toBeInTheDocument();
    // Preserves existing date by default
    expect(screen.getByLabelText("Scanned date for Already Dated LP")).toHaveValue("2026-01-10");
    // Offers 1-click button to adopt receipt date when different
    await user.click(screen.getByRole("button", { name: "Receipt date: 2026-01-09" }));
    expect(screen.getByLabelText("Scanned date for Already Dated LP")).toHaveValue("2026-01-09");

    await user.click(screen.getByRole("button", { name: "Apply Selected (1)" }));
    await waitFor(() => {
      expect(appliedPayload).toEqual({
        items: [{ release_id: 101, purchase_date: "2026-01-09" }],
      });
    });

    // Scope toggle sends missing_dates when switched
    await user.click(screen.getByRole("button", { name: /Missing Dates Only/i }));
    await user.upload(fileInput, new File([pdfBytes], "amazon2.pdf", { type: "application/pdf" }));
    expect(sentScopes).toEqual(["missing_receipts", "missing_dates"]);
  });
});
