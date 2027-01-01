import { ExternalLink, Heart, Link2, Loader2, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../lib/api";
import { isCoarsePointer } from "../lib/useDialogFocus";
import type { DiscogsReleasePreview, DiscogsSearchResult, WantlistItem } from "../types";
import { CoverArt } from "./CoverArt";
import { OverlayModal } from "./OverlayPrimitives";

type LinkTab = "paste" | "wantlist" | "search";

interface OrderDiscogsLinkModalProps {
  open: boolean;
  orderTitle: string;
  collectionReleaseIds: Set<number>;
  busy?: boolean;
  onSelect: (preview: DiscogsReleasePreview) => Promise<void> | void;
  onClose: () => void;
}

function formatWantlistSummary(item: WantlistItem): string | null {
  const parts: string[] = [];
  for (const fmt of item.formats || []) {
    if (fmt.name) {
      parts.push(fmt.qty && fmt.qty !== "1" ? `${fmt.qty}×${fmt.name}` : fmt.name);
    }
    for (const desc of (fmt.descriptions || []).slice(0, 2)) {
      if (desc && !parts.includes(desc)) parts.push(desc);
    }
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function wantlistItemToPreview(
  item: WantlistItem,
  inCollection: boolean,
): DiscogsReleasePreview {
  const primaryLabel = item.labels?.[0];
  return {
    release_id: item.release_id,
    title: item.title,
    artists: item.artists || [],
    year: item.year ?? null,
    thumb: item.thumb || item.cover_image || null,
    cover_image: item.cover_image || item.thumb || null,
    format_summary: formatWantlistSummary(item),
    catno: primaryLabel?.catno ?? null,
    label: primaryLabel?.name ?? null,
    in_collection: inCollection,
    in_wantlist: true,
  };
}

function searchResultToPreview(item: DiscogsSearchResult): DiscogsReleasePreview {
  return {
    release_id: item.release_id,
    title: item.title,
    artists: [],
    year: item.year ?? null,
    thumb: item.thumb || item.cover_image || null,
    cover_image: item.cover_image || item.thumb || null,
    format_summary: item.format_summary ?? null,
    catno: item.catno ?? null,
    label: item.label ?? null,
    in_collection: item.in_collection,
    in_wantlist: item.in_wantlist,
  };
}

export function OrderDiscogsLinkModal({
  open,
  orderTitle,
  collectionReleaseIds,
  busy = false,
  onSelect,
  onClose,
}: OrderDiscogsLinkModalProps) {
  const [tab, setTab] = useState<LinkTab>("paste");

  const [pasteInput, setPasteInput] = useState("");
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupPreview, setLookupPreview] = useState<DiscogsReleasePreview | null>(null);

  const [wantlistItems, setWantlistItems] = useState<WantlistItem[]>([]);
  const [wantlistLoaded, setWantlistLoaded] = useState(false);
  const [wantlistLoading, setWantlistLoading] = useState(false);
  const [wantlistError, setWantlistError] = useState<string | null>(null);
  const [wantlistFilter, setWantlistFilter] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<DiscogsSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchSubmitted, setSearchSubmitted] = useState(false);

  const [selectingId, setSelectingId] = useState<number | null>(null);

  const pasteInputRef = useRef<HTMLInputElement>(null);
  const wantlistInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTab("paste");
    setPasteInput("");
    setLookupError(null);
    setLookupPreview(null);
    setWantlistFilter("");
    setWantlistError(null);
    setSearchQuery(orderTitle.trim());
    setSearchResults([]);
    setSearchError(null);
    setSearchSubmitted(false);
    setSelectingId(null);
  }, [open, orderTitle]);

  useEffect(() => {
    if (!open || isCoarsePointer()) return;
    const input =
      tab === "paste"
        ? pasteInputRef.current
        : tab === "wantlist"
          ? wantlistInputRef.current
          : searchInputRef.current;
    input?.focus({ preventScroll: true });
  }, [open, tab]);

  useEffect(() => {
    if (!open || tab !== "wantlist" || wantlistLoaded) return;
    let active = true;
    setWantlistLoading(true);
    setWantlistError(null);
    api
      .getWantlist()
      .then((rows) => {
        if (!active) return;
        setWantlistItems(rows);
        setWantlistLoaded(true);
      })
      .catch((err) => {
        if (!active) return;
        setWantlistError(err instanceof Error ? err.message : "Failed to load wantlist");
      })
      .finally(() => {
        if (active) setWantlistLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, tab, wantlistLoaded]);

  const filteredWantlist = useMemo(() => {
    const q = wantlistFilter.trim().toLowerCase();
    if (!q) return wantlistItems;
    return wantlistItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.artists || []).some((a) => a.toLowerCase().includes(q)) ||
        String(item.release_id).includes(q) ||
        (item.labels || []).some((l) => (l.catno || "").toLowerCase().includes(q)),
    );
  }, [wantlistItems, wantlistFilter]);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pasteInput.trim();
    if (!cleaned) return;
    setLookupLoading(true);
    setLookupError(null);
    setLookupPreview(null);
    try {
      const preview = await api.lookupDiscogsRelease(cleaned);
      setLookupPreview(preview);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : "Could not look up Discogs release");
    } finally {
      setLookupLoading(false);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = searchQuery.trim();
    if (cleaned.length < 2) {
      setSearchError("Enter at least 2 characters to search Discogs.");
      return;
    }
    setSearchLoading(true);
    setSearchError(null);
    setSearchSubmitted(true);
    try {
      const results = await api.searchDiscogsReleases(cleaned);
      setSearchResults(results);
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setSearchError("Discogs token is not configured. Configure it in Settings to search.");
      } else {
        setSearchError(err instanceof Error ? err.message : "Discogs search failed");
      }
      setSearchResults([]);
    } finally {
      setSearchLoading(false);
    }
  };

  const handleConfirmSelect = async (preview: DiscogsReleasePreview) => {
    setSelectingId(preview.release_id);
    try {
      await onSelect(preview);
    } finally {
      setSelectingId(null);
    }
  };

  const isBusy = busy || selectingId !== null;

  return (
    <OverlayModal
      open={open}
      onClose={onClose}
      busy={isBusy}
      lockBodyScroll
      exitMs={150}
      zIndexClass="z-50"
      ariaLabel="Link Discogs Release"
      panelClassName="flex max-h-[85dvh] w-full max-w-2xl flex-col overflow-hidden rounded-[3px] border border-ink/[0.15] bg-surface shadow-[0_24px_60px_rgba(0,0,0,0.75)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-ink/[0.12] px-5 py-4">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 font-serif text-lg font-medium text-ink">
            <Link2 className="h-4 w-4 shrink-0 text-accent" />
            Link Discogs Release
          </h3>
          {orderTitle && (
            <p className="mt-0.5 truncate text-xs text-muted">
              For: <span className="text-ink/90">{orderTitle}</span>
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={isBusy}
          aria-label="Close"
          className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink disabled:opacity-50"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Link release source"
        className="flex items-center gap-5 border-b border-ink/[0.1] px-5 font-mono text-[10.5px] uppercase tracking-[0.05em]"
      >
        {(
          [
            ["paste", "Paste URL / ID"],
            ["wantlist", "Wantlist"],
            ["search", "Search Discogs"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`whitespace-nowrap border-b-2 py-2.5 transition ${
              tab === id
                ? "border-accent font-semibold text-ink"
                : "border-transparent text-muted hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto overscroll-contain p-5">
        {tab === "paste" && (
          <div className="space-y-4">
            <form onSubmit={handleLookup} className="flex flex-col gap-2 sm:flex-row">
              <input
                ref={pasteInputRef}
                type="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={pasteInput}
                onChange={(e) => setPasteInput(e.target.value)}
                placeholder="https://www.discogs.com/release/34441960-... or 34441960"
                className="min-w-0 flex-1 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-2 font-mono text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={lookupLoading || !pasteInput.trim()}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[2px] bg-accent px-4 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
              >
                {lookupLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                Lookup
              </button>
            </form>

            {lookupError && (
              <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2.5 text-xs text-[#f0b4ab]">
                {lookupError}
              </div>
            )}

            {lookupPreview && (
              <div className="flex flex-col gap-3 rounded-[3px] border border-ink/[0.14] bg-canvas-deep p-3.5 sm:flex-row sm:items-center">
                <CoverArt
                  src={lookupPreview.thumb || lookupPreview.cover_image}
                  title={lookupPreview.title}
                  className="h-20 w-20 shrink-0 rounded-[2px] ring-1 ring-ink/10"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-serif text-[15px] text-ink">{lookupPreview.title}</span>
                    {lookupPreview.in_collection && (
                      <span className="rounded-[2px] border border-gain/40 bg-gain/10 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.04em] text-gain">
                        In Collection
                      </span>
                    )}
                    {lookupPreview.in_wantlist && (
                      <span className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/15 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.04em] text-accent">
                        <Heart className="h-2.5 w-2.5" />
                        In Wantlist
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted">
                    {[
                      lookupPreview.artists.join(", "),
                      lookupPreview.year ? String(lookupPreview.year) : null,
                      lookupPreview.format_summary,
                    ]
                      .filter(Boolean)
                      .join(" · ") || `Release #${lookupPreview.release_id}`}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10.5px] text-dim">
                    {(lookupPreview.label || lookupPreview.catno) && (
                      <span>
                        {[lookupPreview.label, lookupPreview.catno].filter(Boolean).join(" · ")}
                      </span>
                    )}
                    <a
                      href={`https://www.discogs.com/release/${lookupPreview.release_id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#89b4c4] hover:underline"
                    >
                      Discogs #{lookupPreview.release_id}
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleConfirmSelect(lookupPreview)}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[2px] bg-accent px-3.5 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
                >
                  {selectingId === lookupPreview.release_id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  Link Release
                </button>
              </div>
            )}

            {!lookupPreview && !lookupError && (
              <p className="text-xs text-dim">
                Paste a specific Discogs pressing URL (e.g.{" "}
                <span className="font-mono text-muted">/release/34441960-...</span>) or numeric
                release ID. Master URLs are rejected so each order links to the exact pressing.
              </p>
            )}
          </div>
        )}

        {tab === "wantlist" && (
          <div className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
              <input
                ref={wantlistInputRef}
                type="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={wantlistFilter}
                onChange={(e) => setWantlistFilter(e.target.value)}
                placeholder="Filter synced wantlist by title, artist, catno, or release ID..."
                className="w-full rounded-[2px] border border-ink/[0.15] bg-canvas-deep py-2 pl-9 pr-3 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
            </div>

            {wantlistLoading && (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted">
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
                Loading synced wantlist...
              </div>
            )}

            {wantlistError && (
              <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2.5 text-xs text-[#f0b4ab]">
                {wantlistError}
              </div>
            )}

            {!wantlistLoading && !wantlistError && (
              <div className="divide-y divide-ink/[0.08] rounded-[2px] border border-ink/[0.1]">
                {filteredWantlist.map((item) => {
                  const inCol = collectionReleaseIds.has(item.release_id);
                  const preview = wantlistItemToPreview(item, inCol);
                  return (
                    <div
                      key={item.release_id}
                      className="flex items-center gap-3 px-3 py-2.5 transition hover:bg-surface-elevated"
                    >
                      <CoverArt
                        src={preview.thumb || preview.cover_image}
                        title={preview.title}
                        className="h-11 w-11 shrink-0 rounded-[1.5px] ring-1 ring-ink/10"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-serif text-[13.5px] text-ink">
                            {preview.title}
                          </span>
                          {inCol && (
                            <span className="shrink-0 rounded-[2px] border border-gain/40 bg-gain/10 px-1.5 py-0.5 font-mono text-[9px] uppercase text-gain">
                              In Collection
                            </span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[10px] text-muted">
                          {[
                            preview.artists.join(", "),
                            preview.year ? String(preview.year) : null,
                            preview.format_summary,
                            preview.catno,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConfirmSelect(preview)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/15 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-accent transition hover:bg-accent/25 disabled:opacity-50"
                      >
                        {selectingId === item.release_id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Link2 className="h-3 w-3" />
                        )}
                        Link
                      </button>
                    </div>
                  );
                })}
                {filteredWantlist.length === 0 && (
                  <p className="py-8 text-center text-xs text-dim">
                    {wantlistItems.length === 0
                      ? "Your synced wantlist is empty."
                      : "No wantlist items match your filter."}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {tab === "search" && (
          <div className="space-y-3">
            <form onSubmit={handleSearch} className="flex flex-col gap-2 sm:flex-row">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
                <input
                  ref={searchInputRef}
                  type="text"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search Discogs releases by title, artist, or catalog #..."
                  className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep py-2 pl-9 pr-3 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchLoading}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[2px] bg-accent px-4 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
              >
                {searchLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                Search
              </button>
            </form>

            {searchError && (
              <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2.5 text-xs text-[#f0b4ab]">
                {searchError}
              </div>
            )}

            {searchLoading && (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted">
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
                Searching Discogs...
              </div>
            )}

            {!searchLoading && searchResults.length > 0 && (
              <div className="divide-y divide-ink/[0.08] rounded-[2px] border border-ink/[0.1]">
                {searchResults.map((res) => (
                  <div
                    key={res.release_id}
                    className="flex items-center gap-3 px-3 py-2.5 transition hover:bg-surface-elevated"
                  >
                    <CoverArt
                      src={res.thumb || res.cover_image}
                      title={res.title}
                      className="h-11 w-11 shrink-0 rounded-[1.5px] ring-1 ring-ink/10"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-serif text-[13.5px] text-ink">
                          {res.title}
                        </span>
                        {res.in_collection && (
                          <span className="shrink-0 rounded-[2px] border border-gain/40 bg-gain/10 px-1.5 py-0.5 font-mono text-[9px] uppercase text-gain">
                            In Collection
                          </span>
                        )}
                        {res.in_wantlist && (
                          <span className="shrink-0 rounded-[2px] border border-accent/45 bg-accent/15 px-1.5 py-0.5 font-mono text-[9px] uppercase text-accent">
                            In Wantlist
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10px] text-muted">
                        <span>
                          {[res.year ? String(res.year) : null, res.country, res.format_summary]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        {(res.label || res.catno) && (
                          <span className="text-dim">
                            · {[res.label, res.catno].filter(Boolean).join(" ")}
                          </span>
                        )}
                        <a
                          href={`https://www.discogs.com/release/${res.release_id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-[#89b4c4] hover:underline"
                        >
                          #{res.release_id}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleConfirmSelect(searchResultToPreview(res))}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/15 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-accent transition hover:bg-accent/25 disabled:opacity-50"
                    >
                      {selectingId === res.release_id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Link2 className="h-3 w-3" />
                      )}
                      Link
                    </button>
                  </div>
                ))}
              </div>
            )}

            {!searchLoading && searchSubmitted && !searchError && searchResults.length === 0 && (
              <p className="py-8 text-center text-xs text-dim">
                No Discogs releases found for &ldquo;{searchQuery.trim()}&rdquo;.
              </p>
            )}

            {!searchLoading && !searchSubmitted && !searchError && (
              <p className="py-4 text-center text-xs text-dim">
                Search Discogs directly to pick the exact vinyl pressing for this order.
              </p>
            )}
          </div>
        )}
      </div>
    </OverlayModal>
  );
}
