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

  it("uploads a buying-history screenshot, reviews matches, and applies selected dates", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/status") {
        return new Response(
          JSON.stringify({
            llm_configured: true,
            llm_model: "google/gemini-2.5-flash-lite",
          }),
          { status: 200 },
        );
      }
      if (url === "/api/purchases/triage/screenshot" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            matches: [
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
            candidates_considered: 3,
          }),
          { status: 200 },
        );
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

    // Wait for status pill to confirm LLM is configured
    expect(await screen.findByText("google/gemini-2.5-flash-lite")).toBeInTheDocument();

    const fileInput = screen.getByLabelText(
      "Upload buying-history screenshots",
    ) as HTMLInputElement;
    expect(fileInput.multiple).toBe(true);
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const file = new File([pngBytes], "orders.png", { type: "image/png" });
    await user.upload(fileInput, file);

    expect(await screen.findByText("Extracted Matches (2)")).toBeInTheDocument();
    expect(screen.getByText("530 tok")).toBeInTheDocument();
    expect(screen.getByText("$0.00008")).toBeInTheDocument();
    expect(screen.getByText("Unknown Vinyl Order")).toBeInTheDocument();

    // High confidence match auto-selected; low confidence unchecked
    expect(screen.getByRole("button", { name: "Apply Selected (1)" })).toBeInTheDocument();

    // Edit date for Fog Hill OST before applying
    const dateInput = screen.getByLabelText("Scanned date for Fog Hill OST");
    await user.clear(dateInput);
    await user.type(dateInput, "2026-06-04");

    await user.click(screen.getByRole("button", { name: "Apply Selected (1)" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/201/purchase",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            price_usd: 57.3,
            retailer: "Xianyu",
            purchase_date: "2026-06-04",
            currency: "CNY",
            original_amount: 399,
            notes: "Ordered 2026-06-06 | Order #XY12345",
          }),
        }),
      );
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Extracted Matches (1)")).toBeInTheDocument();
  });

  it("uploads multiple screenshots in one selection and merges matches and usage totals", async () => {
    let scanCall = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/purchases/triage/status") {
        return new Response(
          JSON.stringify({
            llm_configured: true,
            llm_model: "google/gemini-2.5-flash-lite",
          }),
          { status: 200 },
        );
      }
      if (url === "/api/purchases/triage/screenshot" && init?.method === "POST") {
        scanCall += 1;
        if (scanCall === 1) {
          return new Response(
            JSON.stringify({
              matches: [
                {
                  release_id: 201,
                  title: "Fog Hill OST",
                  artists: ["Sample Artist"],
                  retailer: "Xianyu",
                  purchase_date: "2026-06-01",
                  confidence: "low",
                  evidence: "Blurry date",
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
              ],
              unmatched: [],
              usage: {
                model: "google/gemini-2.5-flash-lite",
                prompt_tokens: 400,
                completion_tokens: 60,
                total_tokens: 460,
                cost_usd: 0.000064,
              },
              candidates_considered: 3,
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            matches: [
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
                release_id: 302,
                title: "Aria Tre",
                artists: ["Sample Artist"],
                retailer: "PlayAsia",
                purchase_date: "2026-08-13",
                confidence: "medium",
                evidence: "Order 2026-08-13",
              },
            ],
            unmatched: [],
            usage: {
              model: "google/gemini-2.5-flash-lite",
              prompt_tokens: 420,
              completion_tokens: 70,
              total_tokens: 490,
              cost_usd: 0.00007,
            },
            candidates_considered: 3,
          }),
          { status: 200 },
        );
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
      "Upload buying-history screenshots",
    ) as HTMLInputElement;
    expect(fileInput.multiple).toBe(true);

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const file1 = new File([pngBytes], "orders-1.png", { type: "image/png" });
    const file2 = new File([pngBytes], "orders-2.png", { type: "image/png" });
    await user.upload(fileInput, [file1, file2]);

    expect(await screen.findByText("Extracted Matches (3)")).toBeInTheDocument();
    expect(scanCall).toBe(2);
    expect(screen.getByText("950 tok")).toBeInTheDocument();
    expect(screen.getByText("$0.00013")).toBeInTheDocument();
    expect(screen.getByLabelText("Scanned date for Fog Hill OST")).toHaveValue("2026-06-05");
    expect(screen.getByRole("button", { name: "Apply Selected (3)" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Apply Selected (3)" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/201/purchase",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"purchase_date":"2026-06-05"'),
        }),
      );
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/301/purchase",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"purchase_date":"2026-08-12"'),
        }),
      );
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/collection/302/purchase",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"purchase_date":"2026-08-13"'),
        }),
      );
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
