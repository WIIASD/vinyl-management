import { Check, ExternalLink, Link2, RotateCcw, Search, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import type { CoverCandidate, CoverCandidatesResponse, ReleaseSummary } from "../types";
import { CoverArt } from "./CoverArt";

interface CoverPickerModalProps {
  open: boolean;
  release: ReleaseSummary | null;
  onUpdated: () => void;
  onClose: () => void;
}

function sourceLabel(source: string, storefront?: string | null): string {
  if (source === "itunes") return storefront ? `iTunes ${storefront}` : "iTunes";
  if (source === "deezer") return "Deezer";
  if (source === "shopify") return storefront || "Vinyl Store";
  if (source === "discogs_master") return storefront === "SIBLING" ? "Discogs Sibling" : "Discogs Master";
  if (source === "custom_url") return "Custom URL";
  return "Discogs";
}

function issueLabel(issue: string, w: number | null, h: number | null): string {
  if (issue === "no_cover") return "Missing cover";
  if (issue === "non_square") return w && h ? `Non-square ${w}×${h}` : "Non-square";
  if (issue === "low_res") return w && h ? `Low res ${w}×${h}` : "Low res";
  return issue;
}

export function CoverPickerModal({
  open,
  release,
  onUpdated,
  onClose,
}: CoverPickerModalProps) {
  const [data, setData] = useState<CoverCandidatesResponse | null>(null);
  const [query, setQuery] = useState("");
  const [customUrl, setCustomUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useBodyScrollLock(open);
  const activeOpen = open && Boolean(release);
  const { mounted, exiting } = useAnimatedMount(activeOpen, 150);
  const lastReleaseRef = useRef<ReleaseSummary | null>(release);
  if (release) lastReleaseRef.current = release;
  const displayRelease = release ?? lastReleaseRef.current;

  const loadCandidates = useCallback(async (releaseId: number, q?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getCoverCandidates(releaseId, q);
      setData(res);
      setQuery((cur) => (q !== undefined ? q : cur || res.query_used));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load cover candidates");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !release) return;
    setQuery("");
    setCustomUrl("");
    void loadCandidates(release.release_id);
  }, [open, release, loadCandidates]);

  useEffect(() => {
    if (!mounted) {
      setData(null);
      setQuery("");
      setCustomUrl("");
      setError(null);
      lastReleaseRef.current = null;
    }
  }, [mounted]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!mounted || !displayRelease) return null;

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void loadCandidates(displayRelease.release_id, query.trim());
  };

  const handleApplyCandidate = async (cand: CoverCandidate) => {
    setApplying(cand.source_url);
    setError(null);
    try {
      await api.applyCover(displayRelease.release_id, {
        source: cand.source,
        source_url: cand.source_url,
      });
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply cover");
    } finally {
      setApplying(null);
    }
  };

  const handleApplyCustomUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customUrl.trim();
    if (!cleaned) return;
    setApplying("custom_url");
    setError(null);
    try {
      await api.applyCover(displayRelease.release_id, {
        source: "custom_url",
        source_url: cleaned,
      });
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply custom cover URL");
    } finally {
      setApplying(null);
    }
  };

  const handleReset = async () => {
    setApplying("reset");
    setError(null);
    try {
      await api.resetCover(displayRelease.release_id);
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset cover");
    } finally {
      setApplying(null);
    }
  };

  const audit = data?.audit ?? displayRelease.cover_audit ?? null;
  const currentSource = data?.current_source ?? displayRelease.cover_source ?? "discogs";
  const currentCoverUrl = data?.current_cover_url ?? displayRelease.cover_image;
  const isOverridden = currentSource !== "discogs";

  return (
    <div
      aria-hidden={exiting || undefined}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 ${
        exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter"
      }`}
    >
      <div
        className={`drawer-panel flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#2a3347] bg-[#131720] shadow-2xl ${
          exiting ? "modal-panel-exit" : "modal-panel-enter"
        }`}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#222938] px-5 py-4">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-base font-semibold text-white">
              <Sparkles className="h-4 w-4 text-amber-400" />
              Upgrade Cover Art
            </h3>
            <p className="mt-0.5 truncate text-xs text-slate-400">
              {displayRelease.title} — {displayRelease.artists.join(", ") || "Unknown Artist"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cover picker"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain p-5">
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          {/* Current cover + audit summary */}
          <div className="flex flex-col gap-4 rounded-xl border border-[#222938] bg-[#0f131b] p-3.5 sm:flex-row sm:items-center">
            <CoverArt
              src={currentCoverUrl}
              title={displayRelease.title}
              className="h-24 w-24 shrink-0 rounded-lg ring-1 ring-white/10"
            />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="rounded-md bg-[#1c2333] px-2 py-0.5 font-medium text-slate-200">
                  Active: {sourceLabel(currentSource)}
                </span>
                {audit?.issues.map((issue) => (
                  <span
                    key={issue}
                    className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-amber-300"
                  >
                    {issueLabel(issue, audit.discogs_width, audit.discogs_height)}
                  </span>
                ))}
                {audit?.likely_vinyl_exclusive && (
                  <span
                    title={audit.vinyl_exclusive_reasons.join(" · ")}
                    className="rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-sky-300"
                  >
                    Vinyl-exclusive clue
                  </span>
                )}
              </div>
              {audit?.likely_vinyl_exclusive && (
                <p className="text-[11px] text-slate-400">
                  Check artwork carefully before replacing:{" "}
                  {audit.vinyl_exclusive_reasons.join(", ")}.
                </p>
              )}
              {isOverridden && (
                <button
                  type="button"
                  disabled={applying !== null}
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3347] px-2.5 py-1 text-xs text-slate-300 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  {applying === "reset" ? "Resetting..." : "Reset to Discogs"}
                </button>
              )}
            </div>
          </div>

          {/* Search bar */}
          <form onSubmit={handleSearch} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search iTunes, Deezer & vinyl stores..."
                className="w-full rounded-xl border border-[#2a3347] bg-[#0f131b] py-2 pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {loading ? "Searching..." : "Search"}
            </button>
          </form>

          {/* Candidates grid */}
          <div>
            <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
              <span>Digital &amp; Master Candidates</span>
              {data && <span>{data.candidates.length} found</span>}
            </div>
            {loading ? (
              <div className="py-12 text-center text-xs text-slate-400">
                Searching iTunes, Deezer, vinyl stores, and Discogs Master...
              </div>
            ) : !data || data.candidates.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#2a3347] py-10 text-center text-xs text-slate-500">
                No candidates found. Try refining the search query above or paste a direct image URL below.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {data.candidates.map((cand) => {
                  const busy = applying === cand.source_url;
                  const pct = Math.round(cand.score * 100);
                  return (
                    <button
                      key={cand.source_url}
                      type="button"
                      disabled={applying !== null}
                      onClick={() => handleApplyCandidate(cand)}
                      className="group flex flex-col overflow-hidden rounded-xl border border-[#263044] bg-[#0f131b] p-2 text-left transition hover:border-amber-500/60 disabled:opacity-60"
                    >
                      <div className="relative mb-2 aspect-square w-full overflow-hidden rounded-lg bg-[#0b0d12]">
                        <CoverArt
                          src={cand.preview_url}
                          title={cand.title}
                          className="h-full w-full"
                        />
                        <span className="absolute left-1.5 top-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[9px] font-semibold text-slate-200">
                          {sourceLabel(cand.source, cand.storefront)}
                        </span>
                        <span
                          className={`absolute right-1.5 top-1.5 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold tabular-nums ${
                            pct >= 72
                              ? "bg-emerald-500 text-slate-950"
                              : "bg-slate-800 text-slate-200"
                          }`}
                        >
                          {pct}%
                        </span>
                      </div>
                      <div className="line-clamp-2 text-[11px] font-medium leading-snug text-slate-100 group-hover:text-amber-300">
                        {cand.title}
                      </div>
                      <div className="mt-0.5 line-clamp-1 text-[10px] text-slate-400">
                        {cand.artist || "—"}
                      </div>
                      <div className="mt-auto flex items-center justify-between pt-1.5 font-mono text-[10px] text-slate-500">
                        <span>
                          {cand.width && cand.height ? `${cand.width}×${cand.height}` : "HD"}
                        </span>
                        <span className="font-sans font-semibold text-amber-400">
                          {busy ? "Saving..." : "Use"}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Custom URL */}
          <form
            onSubmit={handleApplyCustomUrl}
            className="space-y-2 rounded-xl border border-[#222938] bg-[#0f131b] p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                <Link2 className="h-3.5 w-3.5 text-sky-400" />
                Paste Custom Image URL
              </label>
              <a
                href={`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(
                  `${query.trim() || `${displayRelease.title} ${displayRelease.artists[0] ?? ""}`.trim()} vinyl`,
                )}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-[#2a3347] bg-[#131720] px-2 py-0.5 text-[11px] text-slate-300 hover:border-amber-500/40 hover:text-amber-300"
              >
                Google Images <ExternalLink className="h-2.5 w-2.5" />
              </a>
            </div>
            <p className="text-[11px] text-slate-500">
              Auto-upgrades eBay, Shopify, Amazon &amp; Spotify thumbnails to HD.
            </p>
            <div className="flex gap-2">
              <input
                type="url"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="https://... (JPEG, PNG, or WebP, max 10 MB)"
                className="flex-1 rounded-lg border border-[#2a3347] bg-[#131720] px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={applying !== null || !customUrl.trim()}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                {applying === "custom_url" ? "Downloading..." : "Apply URL"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
