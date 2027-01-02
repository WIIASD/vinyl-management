import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoverPickerBody, CoverPickerModal } from "../components/CoverPickerModal";
import { api } from "../lib/api";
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

  it("loads exact-pressing photos on demand and applies the full image, not the thumbnail", async () => {
    const url = "https://i.discogs.com/back.jpg";
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    const photos = vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url, thumbnail: "https://i.discogs.com/small.jpg" },
    ]);
    const apply = vi.spyOn(api, "applyCover").mockResolvedValue({
      release_id: 500, source: "custom_url", cover_image: url, source_url: url,
      width: 600, height: 600, audit: RELEASE.cover_audit!,
    });
    const user = userEvent.setup();
    render(<CoverPickerModal open release={RELEASE} onUpdated={vi.fn()} onClose={vi.fn()} />);
    expect(photos).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: /Browse this pressing/ }));
    expect(photos).toHaveBeenCalledWith(500, expect.any(AbortSignal));
    const trigger = screen.getByTestId("discogs-artwork-trigger");
    expect(trigger.className).not.toMatch(/\bunderline\b/);
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByTestId("discogs-staged-preview")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply Photo" }));
    expect(apply).toHaveBeenCalledWith(500, { source: "custom_url", source_url: url });
  });

  it("closes the floating z-[60] Discogs picker on Escape without closing standalone CoverPickerModal, and Cancel discards staged choice", async () => {
    const url = "https://i.discogs.com/back.jpg";
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url, thumbnail: "https://i.discogs.com/small.jpg" },
    ]);
    const apply = vi.spyOn(api, "applyCover");
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<CoverPickerModal open release={RELEASE} onUpdated={vi.fn()} onClose={onClose} />);

    await user.click(await screen.findByRole("button", { name: /Browse this pressing/ }));
    const panel = await screen.findByTestId("discogs-artwork-floating-panel");
    expect(panel.parentElement?.className).toContain("z-[60]");
    await user.click(within(panel).getByRole("button", { name: "Discogs photo 1" }));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("discogs-artwork-floating-panel")).not.toBeInTheDocument(),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();

    // Cancel discards staged choice without applying
    await user.click(screen.getByRole("button", { name: /Browse this pressing/ }));
    const panel2 = await screen.findByTestId("discogs-artwork-floating-panel");
    await user.click(within(panel2).getByRole("button", { name: "Discogs photo 1" }));
    await user.click(within(panel2).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByTestId("discogs-artwork-floating-panel")).not.toBeInTheDocument(),
    );
    expect(apply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("saves and removes the back cover from the pressing's Discogs photos", async () => {
    const url = "https://i.discogs.com/back.jpg";
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url, thumbnail: "https://i.discogs.com/small.jpg" },
    ]);
    const setBack = vi
      .spyOn(api, "setBackCover")
      .mockImplementation(async (release_id, image_url) => ({
        release_id,
        back_cover_image: image_url,
      }));
    const apply = vi.spyOn(api, "applyCover");
    const onBackCoverChange = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      <CoverPickerModal
        open
        release={RELEASE}
        onUpdated={vi.fn()}
        onClose={onClose}
        onBackCoverChange={onBackCoverChange}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Choose back cover from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    expect(setBack).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Apply Photo" }));
    expect(setBack).toHaveBeenCalledWith(500, url);
    expect(apply).not.toHaveBeenCalled();
    expect(onBackCoverChange).toHaveBeenCalledWith(url);
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <CoverPickerModal
        open
        release={RELEASE}
        onUpdated={vi.fn()}
        onClose={onClose}
        onBackCoverChange={onBackCoverChange}
        backCoverImage={url}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Remove Back Cover/ }));
    expect(setBack).toHaveBeenLastCalledWith(500, null);
    expect(onBackCoverChange).toHaveBeenLastCalledWith(null);
  });

  it("assigns and clears a full gatefold spread independently of the back cover", async () => {
    const url = "https://i.discogs.com/demo/interior.jpg";
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url, thumbnail: "https://i.discogs.com/demo/thumb.jpg" },
    ]);
    const save = vi.spyOn(api, "setGatefold").mockImplementation(async (release_id, image) => ({
      release_id, gatefold_image: image,
    }));
    const props = {
      open: true, release: RELEASE, onUpdated: vi.fn(), onClose: vi.fn(),
      onGatefoldChange: vi.fn(), onBackCoverChange: vi.fn(),
    };
    const user = userEvent.setup();
    const { rerender } = render(<CoverPickerModal {...props} />);
    await user.click(await screen.findByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    expect(save).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Apply Photo" }));
    expect(save).toHaveBeenCalledWith(500, url, undefined);
    expect(props.onGatefoldChange).toHaveBeenCalledWith(url, null);
    rerender(<CoverPickerModal {...props} gatefoldImage={url} />);
    await user.click(screen.getByRole("button", { name: "Remove Gatefold Interior" }));
    expect(save).toHaveBeenLastCalledWith(500, null, undefined);
    expect(props.onGatefoldChange).toHaveBeenLastCalledWith(null, null);
    expect(props.onBackCoverChange).not.toHaveBeenCalled();
  });

  it("previews, swaps and saves two distinct gatefold photos together in Release Studio", async () => {
    const left = "https://i.discogs.com/demo/left.jpg";
    const right = "https://i.discogs.com/demo/right.jpg";
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue(
      [right, left].map((url) => ({ url, thumbnail: url.replace(".jpg", "-thumb.jpg") })),
    );
    const save = vi.spyOn(api, "setGatefold").mockResolvedValue({
      release_id: 500, gatefold_image: left, gatefold_right_image: right,
    });
    const props = { embedded: true, release: RELEASE, onUpdated: vi.fn(), onGatefoldChange: vi.fn() };
    const user = userEvent.setup();
    const { rerender } = render(<CoverPickerBody {...props} />);
    await user.click(screen.getByRole("tab", { name: "Gatefold" }));
    await user.click(screen.getByRole("button", { name: "2 panels" }));
    const submit = screen.getByRole("button", { name: "Save gatefold" });
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    // Split-panel mode uses requireConfirm={false} and closes cleanly after picking a panel
    await waitFor(() =>
      expect(screen.queryByTestId("discogs-artwork-floating-panel")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Right panel" })).toHaveAttribute("aria-pressed", "true");
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 2" }));
    await user.click(screen.getByRole("button", { name: "Swap sides" }));
    expect(save).not.toHaveBeenCalled();
    await user.click(submit);
    expect(save).toHaveBeenCalledWith(500, left, right);
    expect(props.onGatefoldChange).toHaveBeenCalledWith(left, right);
    rerender(<CoverPickerBody {...props} gatefoldImage={left} gatefoldRightImage={right} />);
    expect(screen.getByRole("button", { name: "Left panel" }).querySelector("img")).toHaveAttribute("src", left);
    expect(screen.getByRole("button", { name: "Right panel" }).querySelector("img")).toHaveAttribute("src", right);
    await user.click(screen.getByRole("button", { name: "Full spread" }));
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    await user.click(screen.getByRole("button", { name: "Apply Photo" }));
    expect(save).toHaveBeenLastCalledWith(500, right, undefined);
  });

  it("loads candidates in floating panel, searches, stages/applies candidates, applies custom URL, and resets cover", async () => {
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

    const backdrop = document.querySelector('[data-testid="cover-picker-backdrop"]') as HTMLElement;
    expect(backdrop.parentElement).toBe(document.body);
    // Candidates are NOT dumped inline or fetched until the user opens Find Front Cover Online
    expect(screen.queryByTestId("online-cover-grid")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    const trigger = screen.getByTestId("front-cover-online-trigger");
    expect(trigger.className).not.toMatch(/\bunderline\b/);
    const googleLink = screen.getByRole("link", { name: /Google Images/i });
    expect(googleLink.getAttribute("href")).toContain("google.com/search?tbm=isch");
    expect(googleLink.getAttribute("href")).toContain("vinyl");

    // Open floating Find Front Cover Online panel
    await user.click(trigger);
    const panel = await screen.findByTestId("front-cover-online-panel");
    expect(panel.parentElement?.className).toContain("z-[60]");
    expect(await within(panel).findByText("Aria OST Digital")).toBeInTheDocument();
    expect(within(panel).getByText("Laced")).toBeInTheDocument();
    expect(within(panel).getByText("96%")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: /Google Images/i })).toHaveAttribute(
      "href",
      expect.stringContaining("google.com/search?tbm=isch"),
    );

    // Custom search inside the floating panel (pre-filled with title + artist)
    const searchInput = within(panel).getByPlaceholderText("Search iTunes, Deezer & vinyl stores...");
    expect(searchInput).toHaveValue("Aria OST Choro Club");
    await user.clear(searchInput);
    await user.type(searchInput, "Aria Animation");
    await user.click(within(panel).getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/covers/500/candidates?q=Aria%20Animation",
        expect.anything(),
      );
    });

    // Stage then apply Shopify candidate (overwrite guard prevents immediate PUT on first click)
    await user.click(within(panel).getByRole("button", { name: /^Select Aria OST Vinyl LP/i }));
    expect(
      fetchMock.mock.calls.filter(([u, init]) => u === "/api/covers/500" && init?.method === "PUT"),
    ).toHaveLength(0);
    expect(within(panel).getByTestId("online-cover-staged-preview")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Apply Cover" }));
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
    await waitFor(() =>
      expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
    );

    // Reopen panel and stage/apply iTunes candidate
    await user.click(screen.getByTestId("front-cover-online-trigger"));
    const panel2 = await screen.findByTestId("front-cover-online-panel");
    await user.click(within(panel2).getByRole("button", { name: /^Select Aria OST Digital/i }));
    await user.click(within(panel2).getByRole("button", { name: "Apply Cover" }));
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
    await waitFor(() =>
      expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
    );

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

  it("closes the floating z-[60] Find Front Cover Online panel on Escape without closing standalone CoverPickerModal", async () => {
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    const apply = vi.spyOn(api, "applyCover");
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(<CoverPickerModal open release={RELEASE} onUpdated={vi.fn()} onClose={onClose} />);

    await user.click(screen.getByTestId("front-cover-online-trigger"));
    const panel = await screen.findByTestId("front-cover-online-panel");
    expect(panel.parentElement?.className).toContain("z-[60]");
    await user.click(await within(panel).findByRole("button", { name: /^Select Aria OST Digital/i }));
    expect(within(panel).getByTestId("online-cover-staged-preview")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("uploads a local image file and invokes callbacks", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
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

  it("keeps standalone CoverPickerModal flat without sleeve sub-tabs", async () => {
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    render(
      <CoverPickerModal
        open
        release={RELEASE}
        onUpdated={vi.fn()}
        onClose={vi.fn()}
        onBackCoverChange={vi.fn()}
        onGatefoldChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId("front-cover-online-trigger")).toBeInTheDocument();
    expect(screen.queryByTestId("online-cover-grid")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sleeve-sub-tabs")).not.toBeInTheDocument();
    expect(screen.getByTestId("back-cover-picker")).toBeInTheDocument();
    expect(screen.getByText("Gatefold Interior")).toBeInTheDocument();
  });

  it("unifies embedded Sleeve into Front Cover | Back Cover | Gatefold sub-tabs with status dots and reset on release change", async () => {
    const backUrl = "https://i.discogs.com/back-demo.jpg";
    const gatefoldUrl = "https://i.discogs.com/gatefold-demo.jpg";
    const getCandidates = vi.spyOn(api, "getCoverCandidates").mockImplementation(async (id) => ({
      ...CANDIDATES,
      release_id: id,
    }));
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url: backUrl, thumbnail: "https://i.discogs.com/back-thumb.jpg" },
    ]);
    const user = userEvent.setup();

    const { rerender } = render(
      <CoverPickerBody
        embedded
        release={RELEASE}
        backCoverImage={backUrl}
        backCoverAutomatic
        gatefoldImage={gatefoldUrl}
        onUpdated={vi.fn()}
        onBackCoverChange={vi.fn()}
        onGatefoldChange={vi.fn()}
      />,
    );

    const tabs = await screen.findByTestId("sleeve-sub-tabs");
    const frontTab = within(tabs).getByRole("tab", { name: "Front Cover" });
    const backTab = within(tabs).getByRole("tab", { name: /Back Cover/i });
    const gatefoldTab = within(tabs).getByRole("tab", { name: /Gatefold/i });

    expect(frontTab).toHaveAttribute("aria-selected", "true");
    expect(within(backTab).getByTestId("sleeve-tab-back-dot")).toBeInTheDocument();
    expect(within(gatefoldTab).getByTestId("sleeve-tab-gatefold-dot")).toBeInTheDocument();

    // Front Cover holds preview, URL/Upload, compact Find Front Cover Online & Discogs triggers without dumping the candidate grid inline
    expect(screen.getByPlaceholderText("https://... (JPG, PNG, WebP)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload Image/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Browse this pressing/i })).toBeInTheDocument();
    const onlineTrigger = screen.getByTestId("front-cover-online-trigger");
    expect(onlineTrigger).toHaveTextContent("Find Front Cover Online");
    expect(onlineTrigger.className).not.toMatch(/\bunderline\b/);
    expect(screen.queryByTestId("online-cover-grid")).not.toBeInTheDocument();
    expect(screen.queryByText("Aria OST Digital")).not.toBeInTheDocument();
    expect(getCandidates).not.toHaveBeenCalled();
    expect(screen.queryByTestId("back-cover-picker")).not.toBeInTheDocument();
    expect(screen.queryByText("Gatefold Interior")).not.toBeInTheDocument();

    // Switch to Back Cover
    await user.click(backTab);
    expect(backTab).toHaveAttribute("aria-selected", "true");
    const backSection = screen.getByTestId("back-cover-picker");
    expect(backSection).toBeInTheDocument();
    expect(within(backSection).getByAltText("Current back cover")).toHaveClass("h-20", "w-20");
    expect(within(backSection).getByText("Auto-matched (Barcode/CV)")).toBeInTheDocument();
    expect(within(backSection).getByRole("button", { name: /Remove Back Cover/i })).toBeInTheDocument();
    expect(screen.queryByTestId("front-cover-online-trigger")).not.toBeInTheDocument();

    // Switch to Gatefold
    await user.click(gatefoldTab);
    expect(gatefoldTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Gatefold Interior")).toBeInTheDocument();
    expect(screen.getByAltText("Current gatefold interior")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Remove Gatefold Interior/i })).toBeInTheDocument();
    expect(screen.queryByTestId("back-cover-picker")).not.toBeInTheDocument();

    // Changing release_id resets to Front Cover and hides dots when unset
    rerender(
      <CoverPickerBody
        embedded
        release={{ ...RELEASE, release_id: 501, title: "Next Album" }}
        backCoverImage={null}
        gatefoldImage={null}
        onUpdated={vi.fn()}
        onBackCoverChange={vi.fn()}
        onGatefoldChange={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(within(screen.getByTestId("sleeve-sub-tabs")).getByRole("tab", { name: "Front Cover" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(screen.queryByTestId("sleeve-tab-back-dot")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sleeve-tab-gatefold-dot")).not.toBeInTheDocument();
  });

  it("opens Find Front Cover Online floating panel in embedded drawer with Enter search, staged apply, Cancel/Done, and mutual exclusivity with Discogs photos", async () => {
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
      const getCandidates = vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
      vi.spyOn(api, "getReleaseImages").mockResolvedValue([
        { url: "https://i.discogs.com/front.jpg", thumbnail: "https://i.discogs.com/front-thumb.jpg" },
      ]);
      const apply = vi.spyOn(api, "applyCover").mockResolvedValue({
        release_id: 500,
        source: "itunes",
        cover_image: "/api/covers/500/image?v=4",
        source_url: CANDIDATES.candidates[1].source_url,
        width: 1000,
        height: 1000,
        audit: RELEASE.cover_audit!,
      });
      const onUpdated = vi.fn();
      const user = userEvent.setup();

      render(
        <CoverPickerBody
          embedded
          release={RELEASE}
          onUpdated={onUpdated}
          onBackCoverChange={vi.fn()}
          onGatefoldChange={vi.fn()}
        />,
      );

      const onlineTrigger = screen.getByTestId("front-cover-online-trigger");
      expect(onlineTrigger).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument();

      // Open Find Front Cover Online floating panel
      await user.click(onlineTrigger);
      expect(onlineTrigger).toHaveAttribute("aria-expanded", "true");
      const panel = await screen.findByTestId("front-cover-online-panel");
      expect(panel).toHaveAttribute("aria-label", "Find front cover online");
      expect(panel.parentElement?.className).toContain("z-[46]");
      expect(getCandidates).toHaveBeenCalledWith(500, undefined);
      expect(await within(panel).findByTestId("online-cover-grid")).toBeInTheDocument();

      // Enter key submits a refined search
      const searchInput = within(panel).getByLabelText("Search online front covers");
      expect(searchInput).toHaveValue("Aria OST Choro Club");
      await user.clear(searchInput);
      await user.type(searchInput, "Aria Vinyl{Enter}");
      await waitFor(() => expect(getCandidates).toHaveBeenCalledWith(500, "Aria Vinyl"));

      // Done closes panel when nothing is staged
      expect(within(panel).getByRole("button", { name: "Apply Cover" })).toBeDisabled();
      await user.click(within(panel).getByRole("button", { name: "Done" }));
      await waitFor(() =>
        expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
      );

      // Reopen -> uses cached candidates, zoom works without applying, stage candidate then Cancel discards without applying
      await user.click(onlineTrigger);
      const panel2 = await screen.findByTestId("front-cover-online-panel");
      await user.click(within(panel2).getByRole("button", { name: /^Zoom Aria OST Digital$/i }));
      expect(
        await screen.findByRole("dialog", { name: /Aria OST Digital.*Online Cover Candidate/i }),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Close artwork" }));
      expect(screen.getByTestId("front-cover-online-panel")).toBeInTheDocument();

      await user.click(within(panel2).getByRole("button", { name: /^Select Aria OST Digital/i }));
      expect(within(panel2).getByTestId("online-cover-staged-preview")).toBeInTheDocument();
      expect(apply).not.toHaveBeenCalled();
      await user.click(within(panel2).getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
      );
      expect(apply).not.toHaveBeenCalled();

      // Mutual exclusivity: opening Discogs Photos closes Find Front Cover Online and vice versa
      await user.click(onlineTrigger);
      expect(await screen.findByTestId("front-cover-online-panel")).toBeInTheDocument();
      await user.click(screen.getByTestId("discogs-artwork-trigger"));
      expect(await screen.findByTestId("discogs-artwork-floating-panel")).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
      );
      await user.click(onlineTrigger);
      const panel3 = await screen.findByTestId("front-cover-online-panel");
      await waitFor(() =>
        expect(screen.queryByTestId("discogs-artwork-floating-panel")).not.toBeInTheDocument(),
      );

      // Stage and apply cover
      await user.click(within(panel3).getByRole("button", { name: /^Select Aria OST Digital/i }));
      await user.click(within(panel3).getByRole("button", { name: "Apply Cover" }));
      expect(apply).toHaveBeenCalledWith(500, {
        source: "itunes",
        source_url: CANDIDATES.candidates[1].source_url,
      });
      expect(onUpdated).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(screen.queryByTestId("front-cover-online-panel")).not.toBeInTheDocument(),
      );
    } finally {
      HTMLDialogElement.prototype.showModal = origShowModal;
      HTMLDialogElement.prototype.close = origClose;
    }
  });

  it("shows automatic, AI, and custom gatefold provenance copy and clears automatic on manual pick", async () => {
    const spread = "https://i.discogs.com/demo/spread.jpg";
    const manual = "https://i.discogs.com/demo/manual.jpg";
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url: manual, thumbnail: "https://i.discogs.com/demo/manual-thumb.jpg" },
    ]);
    const save = vi.spyOn(api, "setGatefold").mockResolvedValue({
      release_id: 500,
      gatefold_image: manual,
      gatefold_right_image: null,
      gatefold_automatic: false,
    });
    const onGatefoldChange = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <CoverPickerBody
        embedded
        release={RELEASE}
        gatefoldImage={spread}
        gatefoldAutomatic
        onUpdated={vi.fn()}
        onGatefoldChange={onGatefoldChange}
      />,
    );
    await user.click(await screen.findByRole("tab", { name: /Gatefold/i }));
    expect(screen.getByTestId("gatefold-provenance-badge")).toHaveTextContent("Auto-matched");
    expect(screen.getByTestId("gatefold-provenance")).toHaveTextContent(
      /Matched automatically — pick another photo to change/i,
    );

    rerender(
      <CoverPickerBody
        embedded
        release={RELEASE}
        gatefoldImage={spread}
        gatefoldAutomatic
        gatefoldAiModel="google/gemini-3.5-flash-lite"
        onUpdated={vi.fn()}
        onGatefoldChange={onGatefoldChange}
      />,
    );
    expect(screen.getByTestId("gatefold-provenance-badge")).toHaveTextContent("Auto-matched (AI)");
    expect(screen.getByTestId("gatefold-provenance")).toHaveTextContent(
      /Matched by AI — pick another photo to change/i,
    );

    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    await user.click(screen.getByRole("button", { name: "Apply Photo" }));
    expect(save).toHaveBeenCalledWith(500, manual, undefined);
    expect(onGatefoldChange).toHaveBeenCalledWith(manual, null, false);

    rerender(
      <CoverPickerBody
        embedded
        release={RELEASE}
        gatefoldImage={manual}
        gatefoldAutomatic={false}
        onUpdated={vi.fn()}
        onGatefoldChange={onGatefoldChange}
      />,
    );
    expect(screen.getByTestId("gatefold-provenance-badge")).toHaveTextContent("Custom gatefold");
    expect(screen.getByTestId("gatefold-provenance")).toHaveTextContent(
      /Custom gatefold selected — pick another photo to change/i,
    );
  });

  it("previews, validates duplicates, swaps L<->C / C<->R, and saves a 3-panel trifold triptych", async () => {
    const left = "https://i.discogs.com/demo/tri-left.jpg";
    const center = "https://i.discogs.com/demo/tri-center.jpg";
    const right = "https://i.discogs.com/demo/tri-right.jpg";
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue(
      [center, right, left].map((url) => ({ url, thumbnail: url.replace(".jpg", "-thumb.jpg") })),
    );
    const save = vi.spyOn(api, "setGatefold").mockResolvedValue({
      release_id: 500,
      gatefold_image: left,
      gatefold_center_image: center,
      gatefold_right_image: right,
      gatefold_panels: 3,
      gatefold_automatic: false,
    });
    const onGatefoldChange = vi.fn();
    const user = userEvent.setup();

    render(
      <CoverPickerBody
        embedded
        release={RELEASE}
        onUpdated={vi.fn()}
        onGatefoldChange={onGatefoldChange}
      />,
    );
    await user.click(screen.getByRole("tab", { name: "Gatefold" }));
    await user.click(screen.getByRole("button", { name: "3 panels" }));

    const submit = screen.getByRole("button", { name: "Save trifold" });
    expect(submit).toBeDisabled();

    // Pick left -> auto-advances to center.
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    expect(screen.getByRole("button", { name: "Center panel" })).toHaveAttribute("aria-pressed", "true");

    // Picking duplicate photo disables Save trifold and shows duplicate warning.
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    expect(screen.getByText("Choose a different photo for each panel.")).toBeInTheDocument();
    expect(submit).toBeDisabled();

    // Pick distinct center (photo 2) -> auto-advances to right.
    await user.click(screen.getByRole("button", { name: "Center panel" }));
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 2" }));
    expect(screen.getByRole("button", { name: "Right panel" })).toHaveAttribute("aria-pressed", "true");

    // Pick right (photo 3): currently [center, right, left].
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 3" }));
    expect(submit).toBeEnabled();

    // Swap C <-> R -> [center, left, right], then L <-> C -> [left, center, right].
    await user.click(screen.getByRole("button", { name: "Swap center and right panels" }));
    await user.click(screen.getByRole("button", { name: "Swap left and center panels" }));

    await user.click(submit);
    expect(save).toHaveBeenCalledWith(500, left, right, {
      centerImageUrl: center,
      panelCount: 3,
    });
    expect(onGatefoldChange).toHaveBeenCalledWith(left, right, false, center, 3);
  });

  it("auto-detects 3-panel panoramic spread aspect, shows crease guides, and renders trifold provenance badges", async () => {
    const pano = "https://i.discogs.com/abc/h:600/w:1800/trifold-spread.jpg";
    vi.spyOn(api, "getCoverCandidates").mockResolvedValue(CANDIDATES);
    vi.spyOn(api, "getReleaseImages").mockResolvedValue([
      { url: pano, thumbnail: "https://i.discogs.com/abc/thumb.jpg" },
    ]);
    const save = vi.spyOn(api, "setGatefold").mockResolvedValue({
      release_id: 500,
      gatefold_image: pano,
      gatefold_center_image: null,
      gatefold_right_image: null,
      gatefold_panels: 3,
      gatefold_automatic: false,
    });
    const onGatefoldChange = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <CoverPickerBody
        embedded
        release={RELEASE}
        onUpdated={vi.fn()}
        onGatefoldChange={onGatefoldChange}
      />,
    );
    await user.click(screen.getByRole("tab", { name: "Gatefold" }));
    await user.click(screen.getByRole("button", { name: "Choose gatefold from Discogs" }));
    await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
    await user.click(screen.getByRole("button", { name: "Apply Photo" }));

    expect(save).toHaveBeenCalledWith(500, pano, undefined, { panelCount: 3 });
    expect(onGatefoldChange).toHaveBeenCalledWith(pano, null, false, null, 3);

    rerender(
      <CoverPickerBody
        embedded
        release={RELEASE}
        gatefoldImage={pano}
        gatefoldPanels={3}
        gatefoldAutomatic
        gatefoldAiModel="google/gemini-3.5-flash-lite"
        onUpdated={vi.fn()}
        onGatefoldChange={onGatefoldChange}
      />,
    );
    expect(screen.getByTestId("gatefold-provenance-badge")).toHaveTextContent(
      "Auto-matched (AI) · Trifold",
    );
    expect(screen.getAllByTestId("spread-crease-guide")).toHaveLength(2);

    // Toggling to 2-panel reveals explicit non-destructive Save 2-panel button.
    await user.click(screen.getByRole("button", { name: "2-panel" }));
    expect(screen.getAllByTestId("spread-crease-guide")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Save 2-panel" })).toBeInTheDocument();
  });
});
