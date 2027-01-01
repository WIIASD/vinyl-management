import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrdersPanel } from "../components/OrdersPanel";
import type {
  DiscogsReleasePreview,
  DiscogsSearchResult,
  FolderInfo,
  PreorderRecord,
  WantlistItem,
} from "../types";

const FOLDERS: FolderInfo[] = [
  { folder_id: 0, name: "All", count: 10 },
  { folder_id: 1, name: "Uncategorized", count: 6 },
  { folder_id: 2, name: "Soundtracks", count: 4 },
];

const LINKED_WANTLIST_PREVIEW: DiscogsReleasePreview = {
  release_id: 34441960,
  title: "Hollow Knight Piano Collections",
  artists: ["Christopher Larkin"],
  year: 2025,
  thumb: null,
  cover_image: null,
  format_summary: "2×LP · Limited Edition",
  catno: "MTR-100",
  label: "Materia Collective",
  in_collection: false,
  in_wantlist: true,
};

const LINKED_COLLECTION_PREVIEW: DiscogsReleasePreview = {
  release_id: 5001,
  title: "Already Owned OST",
  artists: ["Composer X"],
  year: 2024,
  thumb: null,
  cover_image: null,
  format_summary: "LP · Gatefold",
  catno: "OST-01",
  label: "Test Label",
  in_collection: true,
  in_wantlist: false,
};

const SAMPLE_WANTLIST: WantlistItem[] = [
  {
    want_id: 1,
    release_id: 7001,
    date_added: "2026-10-01T00:00:00Z",
    title: "Celeste Soundtrack",
    artists: ["Lena Raine"],
    year: 2020,
    genres: ["Stage & Screen"],
    styles: ["Video Game Music"],
    labels: [{ name: "Fangamer", catno: "FG-001" }],
    formats: [{ name: "Vinyl", qty: "2", text: null, descriptions: ["LP", "Colored"] }],
    cover_image: null,
    thumb: null,
    master_id: null,
    resource_url: null,
    lowest_price: 45,
    num_for_sale: 2,
    price_updated_at: null,
    prev_lowest_price: null,
    all_time_low: null,
    all_time_high: null,
    blocked_from_sale: false,
    synced_at: null,
    priority: "normal",
    target_price_usd: null,
    alert_on_back_in_stock: true,
    alert_on_drop_pct: null,
    notes: null,
    last_alerted_price: null,
    last_alerted_at: null,
    price_delta_usd: null,
    price_delta_pct: null,
    is_target_hit: false,
    is_all_time_low: false,
  },
];

const SAMPLE_SEARCH_RESULTS: DiscogsSearchResult[] = [
  {
    release_id: 99001,
    title: "Lena Raine - Celeste Farewell",
    year: 2021,
    thumb: null,
    cover_image: null,
    format_summary: "Vinyl · LP",
    catno: "FG-002",
    label: "Fangamer",
    country: "US",
    in_collection: false,
    in_wantlist: true,
  },
];

function makeOrder(overrides: Partial<PreorderRecord> = {}): PreorderRecord {
  return {
    id: 1,
    title: "Hollow Knight Order",
    price_usd: 49.99,
    retailer: "Fangamer",
    order_date: "2026-10-05",
    order_type: "preorder",
    status: "pending",
    notes: null,
    linked_release_id: null,
    linked_release: null,
    created_at: "2026-10-05T00:00:00Z",
    updated_at: "2026-10-05T00:00:00Z",
    ...overrides,
  };
}

describe("OrdersPanel Discogs link & arrive flow", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows linked preview, defaults wantlist removal checked in OrderArriveModal, and submits add_to_discogs", async () => {
    const arriveCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/preorders/10/arrive" && init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          arriveCalls.push({ url, body });
          return new Response(
            JSON.stringify({
              release_id: 34441960,
              price_usd: 49.99,
              retailer: "Fangamer",
              purchase_date: "2026-10-05",
              currency: "USD",
              original_amount: 49.99,
              notes: null,
              created_at: "2026-10-12T00:00:00Z",
              updated_at: "2026-10-12T00:00:00Z",
              added_to_discogs: true,
              discogs_instance_id: 9001,
              removed_from_wantlist: true,
              warnings: ["Heads up warning"],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const onRefresh = vi.fn();
    const user = userEvent.setup();
    render(
      <OrdersPanel
        preorders={[
          makeOrder({
            id: 10,
            linked_release_id: LINKED_WANTLIST_PREVIEW.release_id,
            linked_release: LINKED_WANTLIST_PREVIEW,
          }),
        ]}
        unassigned={[]}
        releases={[]}
        retailers={["Fangamer"]}
        folders={FOLDERS}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByText("Hollow Knight Piano Collections")).toBeInTheDocument();
    expect(screen.getByText("In Wantlist")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Arrived → Add to Collection/i }));
    const dialog = await screen.findByRole("dialog", { name: "Confirm Order Arrival" });

    // Folder 0 ("All") is excluded, defaults to 1 ("Uncategorized")
    const folderSelect = within(dialog).getByLabelText("Discogs Folder") as HTMLSelectElement;
    expect(folderSelect.value).toBe("1");
    expect(within(folderSelect).queryByRole("option", { name: "All" })).not.toBeInTheDocument();
    expect(within(folderSelect).getByRole("option", { name: "Soundtracks" })).toBeInTheDocument();

    // Wantlist removal checkbox is CHECKED by default when in_wantlist is true
    const removeWantCheckbox = within(dialog).getByRole("checkbox", {
      name: /Also remove from Discogs Wantlist/i,
    }) as HTMLInputElement;
    expect(removeWantCheckbox.checked).toBe(true);

    await user.selectOptions(folderSelect, "2");
    await user.click(
      within(dialog).getByRole("button", { name: /Add to Discogs & Mark Arrived/i }),
    );

    await waitFor(() => expect(arriveCalls).toHaveLength(1));
    expect(arriveCalls[0]).toEqual({
      url: "/api/preorders/10/arrive",
      body: {
        release_id: 34441960,
        add_to_discogs: true,
        folder_id: 2,
        remove_from_wantlist: true,
        allow_duplicate: false,
        remove_preorder: false,
      },
    });
    expect(await screen.findByText(/Added "Hollow Knight Order" to Discogs/i)).toBeInTheDocument();
    expect(screen.getByText(/and removed from Wantlist/i)).toBeInTheDocument();
    expect(screen.getByText("Heads up warning")).toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("enforces duplicate guard when linked release is already in collection", async () => {
    const arriveBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/preorders/11/arrive" && init?.method === "POST") {
          arriveBodies.push(JSON.parse(String(init.body)));
          return new Response(
            JSON.stringify({
              release_id: 5001,
              price_usd: 49.99,
              retailer: "Fangamer",
              purchase_date: "2026-10-05",
              currency: "USD",
              original_amount: 49.99,
              notes: null,
              created_at: "2026-10-12T00:00:00Z",
              updated_at: "2026-10-12T00:00:00Z",
              added_to_discogs: false,
              discogs_instance_id: null,
              removed_from_wantlist: false,
              warnings: [],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const user = userEvent.setup();
    render(
      <OrdersPanel
        preorders={[
          makeOrder({
            id: 11,
            title: "Duplicate Copy Order",
            linked_release_id: 5001,
            linked_release: LINKED_COLLECTION_PREVIEW,
          }),
        ]}
        unassigned={[]}
        releases={[]}
        retailers={["Fangamer"]}
        folders={FOLDERS}
        onRefresh={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Arrived → Link/i }));
    const dialog = await screen.findByRole("dialog", { name: "Confirm Order Arrival" });
    expect(within(dialog).getByText(/Already in your collection/i)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Discogs Folder")).not.toBeInTheDocument();

    // Toggling duplicate opt-in reveals folder picker & updates CTA
    const dupCheckbox = within(dialog).getByRole("checkbox", {
      name: /I bought another copy/i,
    });
    await user.click(dupCheckbox);
    expect(within(dialog).getByLabelText("Discogs Folder")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: /Add Duplicate & Mark Arrived/i }),
    ).toBeInTheDocument();

    // Unchecking restores local link default
    await user.click(dupCheckbox);
    await user.click(within(dialog).getByRole("button", { name: /Link Locally \(No Duplicate\)/i }));

    await waitFor(() => expect(arriveBodies).toHaveLength(1));
    expect(arriveBodies[0]).toMatchObject({
      release_id: 5001,
      add_to_discogs: false,
      allow_duplicate: false,
    });
  });

  it("supports all 3 tabs of OrderDiscogsLinkModal and keeps inline status select strictly local", async () => {
    const linkCalls: Array<Record<string, unknown>> = [];
    const patchCalls: Array<Record<string, unknown>> = [];
    let lastSearchUrl = "";

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/api/purchases/discogs/lookup")) {
          return new Response(JSON.stringify(LINKED_WANTLIST_PREVIEW), { status: 200 });
        }
        if (url === "/api/wantlist") {
          return new Response(JSON.stringify(SAMPLE_WANTLIST), { status: 200 });
        }
        if (url.startsWith("/api/purchases/discogs/search")) {
          lastSearchUrl = url;
          return new Response(JSON.stringify(SAMPLE_SEARCH_RESULTS), { status: 200 });
        }
        if (url === "/api/preorders/5/link" && init?.method === "POST") {
          linkCalls.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify(makeOrder({ id: 5 })), { status: 200 });
        }
        if (url === "/api/preorders/5" && init?.method === "PATCH") {
          patchCalls.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify(makeOrder({ id: 5, status: "arrived" })), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const user = userEvent.setup();
    render(
      <OrdersPanel
        preorders={[makeOrder({ id: 5, title: "Celeste Soundtrack" })]}
        unassigned={[]}
        releases={[]}
        retailers={["Fangamer"]}
        folders={FOLDERS}
        onRefresh={vi.fn()}
      />,
    );

    // Inline status select stays strictly local (PATCH only)
    await user.selectOptions(screen.getByLabelText("Status for Celeste Soundtrack"), "arrived");
    await waitFor(() => expect(patchCalls).toEqual([{ status: "arrived" }]));

    // Open Link Discogs modal
    await user.click(screen.getByRole("button", { name: /^Link Discogs$/i }));
    const dialog = await screen.findByRole("dialog", { name: "Link Discogs Release" });

    // Tab 1: Paste URL / ID
    await user.type(within(dialog).getByPlaceholderText(/34441960/), "34441960");
    await user.click(within(dialog).getByRole("button", { name: "Lookup" }));
    expect(await within(dialog).findByText("Hollow Knight Piano Collections")).toBeInTheDocument();

    // Tab 2: Wantlist
    await user.click(within(dialog).getByRole("tab", { name: "Wantlist" }));
    expect(await within(dialog).findByText("Celeste Soundtrack")).toBeInTheDocument();
    await user.type(within(dialog).getByPlaceholderText(/Filter synced wantlist/i), "FG-001");
    expect(within(dialog).getByText("Celeste Soundtrack")).toBeInTheDocument();

    // Tab 3: Search Discogs (pre-filled with order title)
    await user.click(within(dialog).getByRole("tab", { name: "Search Discogs" }));
    const searchInput = within(dialog).getByPlaceholderText(
      /Search Discogs releases/i,
    ) as HTMLInputElement;
    expect(searchInput.value).toBe("Celeste Soundtrack");
    await user.click(within(dialog).getByRole("button", { name: /^Search$/i }));
    expect(await within(dialog).findByText("Lena Raine - Celeste Farewell")).toBeInTheDocument();
    expect(lastSearchUrl).toContain("Celeste%20Soundtrack");

    // Link from Search results
    await user.click(within(dialog).getByRole("button", { name: /^Link$/i }));
    await waitFor(() => expect(linkCalls).toHaveLength(1));
    expect(linkCalls[0]).toMatchObject({ release_id: 99001 });
  });

  it("does not focus any input on coarse pointers across all 3 tabs and sets autoComplete=off", async () => {
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/wantlist") {
          return new Response(JSON.stringify(SAMPLE_WANTLIST), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const waitFrames = async () => {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    };

    try {
      const user = userEvent.setup();
      render(
        <OrdersPanel
          preorders={[makeOrder({ id: 21, title: "Touch Device Order" })]}
          unassigned={[]}
          releases={[]}
          retailers={["Fangamer"]}
          folders={FOLDERS}
          onRefresh={vi.fn()}
        />,
      );

      await user.click(screen.getByRole("button", { name: /^Link Discogs$/i }));
      const dialog = await screen.findByRole("dialog", { name: "Link Discogs Release" });
      await waitFrames();

      // Tab 1: Paste URL / ID
      const pasteInput = within(dialog).getByPlaceholderText(/34441960/);
      expect(pasteInput).toHaveAttribute("autocomplete", "off");
      expect(document.activeElement?.tagName).not.toBe("INPUT");

      // Tab 2: Wantlist
      await user.click(within(dialog).getByRole("tab", { name: "Wantlist" }));
      await waitFrames();
      const wantlistInput = await within(dialog).findByPlaceholderText(/Filter synced wantlist/i);
      expect(wantlistInput).toHaveAttribute("autocomplete", "off");
      expect(document.activeElement?.tagName).not.toBe("INPUT");

      // Tab 3: Search Discogs
      await user.click(within(dialog).getByRole("tab", { name: "Search Discogs" }));
      await waitFrames();
      const searchInput = within(dialog).getByPlaceholderText(/Search Discogs releases/i);
      expect(searchInput).toHaveAttribute("autocomplete", "off");
      expect(document.activeElement?.tagName).not.toBe("INPUT");
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
    }
  });

  it("edits a saved order inline via PATCH /api/preorders/:id and cancels cleanly without sending a request", async () => {
    const patchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/preorders/33" && init?.method === "PATCH") {
          const body = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
          patchCalls.push({ url, body });
          return new Response(
            JSON.stringify(makeOrder({ id: 33, ...body })),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const onRefresh = vi.fn();
    const user = userEvent.setup();
    render(
      <OrdersPanel
        preorders={[
          makeOrder({
            id: 33,
            title: "Original Vinyl",
            price_usd: 45,
            retailer: "Fangamer",
            order_date: "2026-10-05",
            expected_ship_date: "2027-Q1",
            order_number: "ORD-33",
            notes: "Old note",
            order_type: "preorder",
          }),
        ]}
        unassigned={[]}
        releases={[]}
        retailers={["Fangamer", "Bandcamp"]}
        folders={FOLDERS}
        onRefresh={onRefresh}
      />,
    );

    // Open editor and Cancel -> zero network requests
    await user.click(screen.getByRole("button", { name: "Edit order Original Vinyl" }));
    const titleInput = screen.getByLabelText("Edit title for Original Vinyl");
    expect(titleInput).toHaveValue("Original Vinyl");
    await user.clear(titleInput);
    await user.type(titleInput, "Discarded Edit");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Edit title for Original Vinyl")).not.toBeInTheDocument();
    expect(patchCalls).toHaveLength(0);

    // Re-open, edit all fields, and submit
    await user.click(screen.getByRole("button", { name: "Edit order Original Vinyl" }));
    const titleEdit = screen.getByLabelText("Edit title for Original Vinyl");
    const priceEdit = screen.getByLabelText("Edit price USD for Original Vinyl");
    const retailerEdit = screen.getByLabelText("Edit retailer for Original Vinyl");
    const dateEdit = screen.getByLabelText("Edit order date for Original Vinyl");
    const shipEdit = screen.getByLabelText("Edit estimated ship for Original Vinyl");
    const orderNumEdit = screen.getByLabelText("Edit order number for Original Vinyl");
    const notesEdit = screen.getByLabelText("Edit notes for Original Vinyl");

    await user.clear(titleEdit);
    await user.type(titleEdit, "Edited Vinyl LP");
    await user.clear(priceEdit);
    await user.type(priceEdit, "52.25");
    await user.clear(retailerEdit);
    await user.type(retailerEdit, "Bandcamp");
    await user.clear(dateEdit);
    await user.type(dateEdit, "2026-10-01");
    await user.clear(shipEdit);
    await user.type(shipEdit, "2027-Q2");
    await user.clear(orderNumEdit);
    await user.type(orderNumEdit, "BC-900");
    await user.clear(notesEdit);
    await user.type(notesEdit, "Updated note");

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]).toEqual({
      url: "/api/preorders/33",
      body: {
        title: "Edited Vinyl LP",
        price_usd: 52.25,
        retailer: "Bandcamp",
        order_date: "2026-10-01",
        expected_ship_date: "2027-Q2",
        order_number: "BC-900",
        notes: "Updated note",
      },
    });
    expect(screen.queryByLabelText("Edit title for Original Vinyl")).not.toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe("OrdersPanel arrived archive", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("scopes active list and filter counts to unarrived rows and hides arrived rows by default", () => {
    render(
      <OrdersPanel
        preorders={[
          makeOrder({ id: 1, title: "Active Order", order_type: "order", status: "pending", price_usd: 30 }),
          makeOrder({ id: 2, title: "Shipped Preorder", order_type: "preorder", status: "shipped", price_usd: 50 }),
          makeOrder({ id: 3, title: "Arrived LP One", order_type: "order", status: "arrived", price_usd: 25 }),
          makeOrder({ id: 4, title: "Arrived LP Two", order_type: "preorder", status: "arrived", price_usd: 45 }),
        ]}
        unassigned={[]}
        releases={[]}
        retailers={["Fangamer"]}
        folders={FOLDERS}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText("Orders & Pre-orders (2)")).toBeInTheDocument();
    expect(screen.getByText("Active spend: $80.00")).toBeInTheDocument();
    const filterGroup = screen.getByRole("group", { name: "Filter by order type" });
    expect(within(filterGroup).getByRole("button", { name: "All (2)" })).toBeInTheDocument();
    expect(within(filterGroup).getByRole("button", { name: "Orders (1)" })).toBeInTheDocument();
    expect(within(filterGroup).getByRole("button", { name: "Pre-orders (1)" })).toBeInTheDocument();

    expect(screen.getByText("Active Order")).toBeInTheDocument();
    expect(screen.getByText("Shipped Preorder")).toBeInTheDocument();

    expect(screen.getByText("Arrived Archive (2)")).toBeInTheDocument();
    expect(screen.getByText("Arrived total: $70.00")).toBeInTheDocument();
    expect(screen.queryByText("Arrived LP One")).not.toBeInTheDocument();
    expect(screen.queryByText("Arrived LP Two")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Toggle arrived orders archive" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("expands and collapses arrived rows with restore, edit, linked release, and delete controls", async () => {
    const patchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/preorders/3" && init?.method === "PATCH") {
          patchCalls.push({ url, body: JSON.parse(String(init.body || "{}")) as Record<string, unknown> });
          return new Response(JSON.stringify(makeOrder({ id: 3, status: "shipped" })), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const onRefresh = vi.fn();
    const user = userEvent.setup();
    render(
      <OrdersPanel
        preorders={[
          makeOrder({ id: 1, title: "Pending LP", order_type: "order", status: "pending", price_usd: 40 }),
          makeOrder({
            id: 3,
            title: "Archived OST",
            order_type: "order",
            status: "arrived",
            price_usd: 60,
            linked_release_id: 5001,
            linked_release: LINKED_COLLECTION_PREVIEW,
          }),
        ]}
        unassigned={[]}
        releases={[]}
        retailers={["Fangamer"]}
        folders={FOLDERS}
        onRefresh={onRefresh}
      />,
    );

    const toggle = screen.getByRole("button", { name: "Toggle arrived orders archive" });
    expect(toggle).toHaveTextContent("Show Archive");
    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveTextContent("Hide Archive");
    expect(screen.getByText("Archived OST")).toBeInTheDocument();
    expect(screen.getByText("Already Owned OST")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit order Archived OST" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete order Archived OST" })).toBeInTheDocument();

    // Restore archived row back to shipped
    await user.selectOptions(screen.getByLabelText("Status for Archived OST"), "shipped");
    await waitFor(() =>
      expect(patchCalls).toEqual([{ url: "/api/preorders/3", body: { status: "shipped" } }]),
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Inline edit opens cleanly on archived row
    await user.click(screen.getByRole("button", { name: "Edit order Archived OST" }));
    expect(screen.getByLabelText("Edit title for Archived OST")).toHaveValue("Archived OST");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Collapse again
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("Show Archive");
    expect(screen.queryByText("Archived OST")).not.toBeInTheDocument();
  });

  it("shows 'All orders have arrived.' when all rows are arrived while archive remains toggleable", async () => {
    const user = userEvent.setup();
    render(
      <OrdersPanel
        preorders={[
          makeOrder({ id: 7, title: "Past Order A", order_type: "order", status: "arrived", price_usd: 20 }),
          makeOrder({ id: 8, title: "Past Order B", order_type: "preorder", status: "arrived", price_usd: 35 }),
        ]}
        unassigned={[]}
        releases={[]}
        retailers={["Fangamer"]}
        folders={FOLDERS}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText("Orders & Pre-orders (0)")).toBeInTheDocument();
    expect(screen.getByText("Active spend: $0.00")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Filter by order type" })).not.toBeInTheDocument();
    expect(screen.getByText("All orders have arrived.")).toBeInTheDocument();
    expect(screen.getByText("Arrived Archive (2)")).toBeInTheDocument();
    expect(screen.getByText("Arrived total: $55.00")).toBeInTheDocument();
    expect(screen.queryByText("Past Order A")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Toggle arrived orders archive" }));
    expect(screen.getByText("Past Order A")).toBeInTheDocument();
    expect(screen.getByText("Past Order B")).toBeInTheDocument();
  });
});
