import { Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isCoarsePointer } from "../lib/useDialogFocus";
import type { ReleaseSummary } from "../types";
import { CoverArt } from "./CoverArt";
import { OverlayModal } from "./OverlayPrimitives";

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
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || isCoarsePointer()) return;
    searchInputRef.current?.focus({ preventScroll: true });
  }, [open]);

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

  return (
    <OverlayModal
      open={open}
      onClose={onClose}
      exitMs={150}
      zIndexClass="z-50"
      panelClassName="flex max-h-[80dvh] w-full max-w-lg flex-col rounded-[3px] border border-ink/[0.15] bg-surface shadow-[0_24px_60px_rgba(0,0,0,0.7)]"
    >
      <div className="flex items-start justify-between border-b border-ink/[0.12] px-5 py-4">
        <div>
          <h3 className="font-serif text-lg font-medium text-ink">{title}</h3>
          {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="border-b border-ink/[0.1] px-4 py-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
          <input
            ref={searchInputRef}
            type="text"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search collection by title, artist, or release ID..."
            className="w-full rounded-[2px] border border-ink/[0.15] bg-canvas-deep py-2 pl-9 pr-3 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
          />
        </div>
      </div>

      <div className="flex-1 divide-y divide-ink/[0.08] overflow-y-auto overscroll-contain p-2">
        {filtered.map((rel) => (
          <button
            key={rel.release_id}
            type="button"
            onClick={() => onPick(rel)}
            className="flex w-full items-center gap-3 rounded-[2px] px-2.5 py-2 text-left transition hover:bg-surface-elevated"
          >
            <CoverArt
              src={rel.thumb || rel.cover_image}
              title={rel.title}
              className="h-10 w-10 shrink-0 rounded-[1.5px] ring-1 ring-ink/10"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate font-serif text-[13px] text-ink">{rel.title}</div>
              <div className="truncate font-mono text-[10px] text-muted">
                {rel.artists.join(", ")} · {rel.year ?? "?"} · #{rel.release_id}
              </div>
            </div>
            {rel.purchase ? (
              <span className="shrink-0 rounded-[2px] border border-ink/[0.12] bg-canvas-deep px-1.5 py-0.5 font-mono text-[10px] text-dim">
                Has cost
              </span>
            ) : (
              <span className="shrink-0 rounded-[2px] border border-accent/40 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                No Cost
              </span>
            )}
          </button>
        ))}
        {filtered.length === 0 && (
          <p className="py-8 text-center text-xs text-dim">No matching releases.</p>
        )}
      </div>
    </OverlayModal>
  );
}
