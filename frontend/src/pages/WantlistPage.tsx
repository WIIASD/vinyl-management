import { ExternalLink, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CoverArt } from "../components/CoverArt";
import { api } from "../lib/api";
import { formatDateShort } from "../lib/format";
import type { WantlistItem } from "../types";

interface WantlistPageProps {
  items: WantlistItem[];
  discogsConfigured: boolean;
  onRefresh: () => void;
}

export function WantlistPage({ items, discogsConfigured, onRefresh }: WantlistPageProps) {
  const [query, setQuery] = useState("");
  const [styleFilter, setStyleFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState<"date_added" | "title" | "year">("date_added");
  const [removeTarget, setRemoveTarget] = useState<WantlistItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const styles = useMemo(() => {
    const s = new Set<string>();
    for (const item of items) item.styles.forEach((st) => s.add(st));
    return Array.from(s).sort();
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (styleFilter !== "ALL" && !item.styles.includes(styleFilter)) return false;
      if (q) {
        const hay = `${item.title} ${item.artists.join(" ")} ${item.styles.join(" ")} ${item.release_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      if (sortBy === "title") return a.title.localeCompare(b.title);
      if (sortBy === "year") return (b.year ?? 0) - (a.year ?? 0);
      return (b.date_added || "").localeCompare(a.date_added || "");
    });
    return list;
  }, [items, query, styleFilter, sortBy]);

  const handleRemove = async () => {
    if (!removeTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteWantlistItem(removeTarget.release_id);
      setRemoveTarget(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove wantlist item");
      setRemoveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="flex flex-col gap-3 rounded-2xl border border-[#222938] bg-[#131720] p-4 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search wantlist..."
            className="w-full rounded-xl border border-[#2a3347] bg-[#0f131b] py-2 pl-9 pr-3 text-xs text-white focus:border-amber-500 focus:outline-none"
          />
        </div>
        <select
          value={styleFilter}
          onChange={(e) => setStyleFilter(e.target.value)}
          className="rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-slate-300"
        >
          <option value="ALL">All Styles</option>
          {styles.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as "date_added" | "title" | "year")}
          className="rounded-xl border border-[#2a3347] bg-[#0f131b] px-3 py-2 text-xs text-slate-300"
        >
          <option value="date_added">Recently Added</option>
          <option value="title">Title</option>
          <option value="year">Year</option>
        </select>
        <span className="font-mono text-xs text-slate-400 tabular-nums">
          {filtered.length} / {items.length}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {filtered.map((item) => (
          <div
            key={item.want_id}
            className="flex flex-col rounded-2xl border border-[#222938] bg-[#131720] p-2.5 transition hover:border-amber-500/35"
          >
            <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-xl bg-[#0d1017] ring-1 ring-white/5">
              <CoverArt
                src={item.cover_image || item.thumb}
                title={item.title}
                className="h-full w-full"
              />
            </div>
            <h3 className="line-clamp-2 text-[13px] font-semibold leading-snug text-slate-100">
              {item.title}
            </h3>
            <p className="mt-0.5 line-clamp-1 text-xs text-slate-400">
              {item.artists.join(", ") || "Unknown Artist"}
            </p>
            <div className="mt-auto flex items-center justify-between gap-2 pt-3 text-[11px] text-slate-500">
              <span className="font-mono tabular-nums">
                {item.year ?? "—"} · {formatDateShort(item.date_added)}
              </span>
              <div className="flex items-center gap-1">
                <a
                  href={`https://www.discogs.com/sell/release/${item.release_id}?ev=rb`}
                  target="_blank"
                  rel="noreferrer"
                  title="Open Discogs Marketplace"
                  className="rounded-md p-1 text-slate-400 hover:bg-[#1d2433] hover:text-amber-300"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <button
                  type="button"
                  disabled={!discogsConfigured}
                  onClick={() => setRemoveTarget(item)}
                  title="Remove from Discogs wantlist"
                  className="rounded-md p-1 text-slate-400 hover:bg-rose-500/10 hover:text-rose-400 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={removeTarget !== null}
        title="Remove from Discogs Wantlist?"
        description={`Remove "${removeTarget?.title ?? ""}" from your Discogs wantlist?`}
        confirmLabel="Remove"
        busy={busy}
        onConfirm={handleRemove}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}
