import { Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useAnimatedMount } from "../lib/useAnimatedMount";
import type { ReleaseSummary } from "../types";
import { CoverArt } from "./CoverArt";

interface ReleasePickerModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  releases: ReleaseSummary[];
  onPick: (release: ReleaseSummary) => void;
  onClose: () => void;
}

export function ReleasePickerModal({
  open,
  title,
  subtitle,
  releases,
  onPick,
  onClose,
}: ReleasePickerModalProps) {
  const [query, setQuery] = useState("");
  const { mounted, exiting } = useAnimatedMount(open, 150);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? releases.filter(
          (r) =>
            r.title.toLowerCase().includes(q) ||
            r.artists.some((a) => a.toLowerCase().includes(q)) ||
            String(r.release_id).includes(q),
        )
      : releases;
    return list.slice(0, 30);
  }, [query, releases]);

  if (!mounted) return null;

  return (
    <div
      aria-hidden={exiting || undefined}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 ${
        exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter"
      }`}
    >
      <div
        className={`flex max-h-[80vh] w-full max-w-lg flex-col rounded-2xl border border-[#2a3347] bg-[#131720] shadow-2xl ${
          exiting ? "modal-panel-exit" : "modal-panel-enter"
        }`}
      >
        <div className="flex items-start justify-between border-b border-[#222938] p-4">
          <div>
            <h3 className="text-base font-semibold text-white">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-[#222938] p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search collection by title, artist, or release ID..."
              className="w-full rounded-lg border border-[#2a3347] bg-[#0f131b] py-2 pl-9 pr-3 text-xs text-white focus:border-amber-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 divide-y divide-[#1d2433] overflow-y-auto overscroll-contain p-2">
          {filtered.map((rel) => (
            <button
              key={rel.release_id}
              type="button"
              onClick={() => onPick(rel)}
              className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-[#1c2333]"
            >
              <CoverArt
                src={rel.thumb || rel.cover_image}
                title={rel.title}
                className="h-10 w-10 shrink-0 rounded-md"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-white">{rel.title}</div>
                <div className="truncate text-[11px] text-slate-400">
                  {rel.artists.join(", ")} · {rel.year ?? "?"} · #{rel.release_id}
                </div>
              </div>
              {rel.purchase && (
                <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                  Has cost
                </span>
              )}
            </button>
          ))}
          {filtered.length === 0 && (
            <p className="py-8 text-center text-xs text-slate-500">No matching releases.</p>
          )}
        </div>
      </div>
    </div>
  );
}
