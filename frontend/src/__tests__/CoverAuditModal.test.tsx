import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoverAuditModal } from "../components/CoverAuditModal";
import { api } from "../lib/api";
import type { CoverCandidate, ReleaseSummary } from "../types";

function makeFlaggedRelease(release_id: number, title: string): ReleaseSummary {
  return {
    instance_id: release_id * 10,
    release_id,
    folder_id: 1,
    date_added: "2026-09-01T00:00:00Z",
    rating: 0,
    title,
    artists: [`Artist ${release_id}`],
    year: 2025,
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
    lowest_price: null,
    num_for_sale: null,
    price_updated_at: null,
    track_titles: [],
    purchase: null,
    series: null,
    cover_audit: {
      status: "flagged",
      issues: ["low_res"],
      discogs_width: 300,
      discogs_height: 300,
      aspect_ratio: 1,
      likely_vinyl_exclusive: false,
      vinyl_exclusive_reasons: [],
    },
    valuation: {
      fallback_value: 0,
      value_source: "marketplace",
      traded_market_value: null,
      last_known_price: null,
      gain_usd: null,
      gain_pct: null,
    },
  };
}

function makeCandidate(releaseId: number, title: string): CoverCandidate {
  return {
    source: "itunes",
    source_url: `https://example.com/cover-${releaseId}.jpg`,
    preview_url: `https://example.com/preview-${releaseId}.jpg`,
    title,
    artist: `Artist ${releaseId}`,
    storefront: "us",
    width: 1200,
    height: 1200,
    score: 0.92,
  };
}

describe("CoverAuditModal confirmation guards", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("gates Accept All Safe behind ConfirmDialog with count, up to 4 sample titles, and + X more", async () => {
    const releases = [
      makeFlaggedRelease(1, "Alpha OST"),
      makeFlaggedRelease(2, "Beta OST"),
      makeFlaggedRelease(3, "Gamma OST"),
      makeFlaggedRelease(4, "Delta OST"),
      makeFlaggedRelease(5, "Epsilon OST"),
    ];
    vi.spyOn(api, "getCoverCandidates").mockImplementation(async (releaseId) => {
      const rel = releases.find((r) => r.release_id === releaseId)!;
      return {
        release_id: releaseId,
        query_used: rel.title,
        audit: rel.cover_audit!,
        current_source: "discogs",
        current_cover_url: null,
        discogs_cover_url: null,
        candidates: [makeCandidate(releaseId, rel.title)],
      };
    });
    const applySpy = vi.spyOn(api, "applyCover").mockResolvedValue({
      release_id: 1,
      source: "itunes",
      cover_image: "https://example.com/applied.jpg",
      source_url: "https://example.com/cover-1.jpg",
      width: 1200,
      height: 1200,
      audit: {
        status: "upgraded",
        issues: [],
        discogs_width: 300,
        discogs_height: 300,
        aspect_ratio: 1,
        likely_vinyl_exclusive: false,
        vinyl_exclusive_reasons: [],
      },
    });
    const onRefresh = vi.fn();
    const onClose = vi.fn();

    const user = userEvent.setup();
    render(<CoverAuditModal open items={releases} onRefresh={onRefresh} onClose={onClose} />);

    await user.click(screen.getByRole("button", { name: "Scan Visible" }));
    const acceptAllBtn = await screen.findByRole("button", { name: "Accept All Safe (5)" });

    await user.click(acceptAllBtn);
    const confirmDialog = (await screen.findAllByRole("dialog")).find((d) =>
      d.textContent?.includes("Apply 5 Safe Covers?"),
    )!;
    expect(confirmDialog).toHaveTextContent("Alpha OST");
    expect(confirmDialog).toHaveTextContent("Beta OST");
    expect(confirmDialog).toHaveTextContent("Gamma OST");
    expect(confirmDialog).toHaveTextContent("Delta OST");
    expect(confirmDialog).not.toHaveTextContent("Epsilon OST");
    expect(confirmDialog).toHaveTextContent("+ 1 more");
    expect(applySpy).not.toHaveBeenCalled();

    // Escape closes only ConfirmDialog, leaving CoverAuditModal open
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryAllByRole("dialog").find((d) => d.textContent?.includes("Apply 5 Safe Covers?")),
      ).toBeUndefined(),
    );
    expect(screen.getByRole("dialog", { name: "Bulk Cover Audit" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(applySpy).not.toHaveBeenCalled();

    // Cancel aborts with 0 API calls
    await user.click(acceptAllBtn);
    const reopened = (await screen.findAllByRole("dialog")).find((d) =>
      d.textContent?.includes("Apply 5 Safe Covers?"),
    )!;
    await user.click(within(reopened).getByRole("button", { name: "Cancel" }));
    expect(applySpy).not.toHaveBeenCalled();

    // Confirm applies all 5 once each
    await user.click(acceptAllBtn);
    const finalDialog = (await screen.findAllByRole("dialog")).find((d) =>
      d.textContent?.includes("Apply 5 Safe Covers?"),
    )!;
    await user.click(within(finalDialog).getByRole("button", { name: "Apply 5" }));
    await waitFor(() => expect(applySpy).toHaveBeenCalledTimes(5));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
