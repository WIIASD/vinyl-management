import { ImagePlus, Sparkles } from "lucide-react";
import { useState } from "react";
import { api } from "../lib/api";
import type { InnerSleeve, MediaAiTarget } from "../types";
import { ArtworkZoom } from "./ArtworkZoom";
import { DiscogsArtworkPicker } from "./DiscogsArtworkPicker";

interface Props {
  releaseId: number;
  count: number;
  sleeves: InnerSleeve[];
  onChange: (sleeves: InnerSleeve[]) => void;
  sandbox: boolean;
  onUploadFile?: (file: File) => Promise<string>;
  onOpenAiScan?: (targets: MediaAiTarget[]) => void;
}

export function InnerSleeveEditor({
  releaseId,
  count,
  sleeves,
  onChange,
  sandbox,
  onUploadFile,
  onOpenAiScan,
}: Props) {
  const [disc, setDisc] = useState(1);
  const [face, setFace] = useState<"front" | "back">("front");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ url: string; label: string } | null>(null);
  const sleeve = sleeves[disc - 1];
  const picked = sleeve?.[`${face}_override`];

  async function save(photo: string | File | null, automatic = false) {
    setBusy(true);
    setError(null);
    try {
      let url: string | null;
      if (photo instanceof File) {
        if (!sandbox || !onUploadFile || photo.size > 10 * 1024 * 1024) {
          throw new Error("Choose an image up to 10 MB.");
        }
        url = await onUploadFile(photo);
      } else {
        url = photo;
      }
      if (sandbox) {
        const next = Array.from({ length: count }, (_, i) => sleeves[i] ?? { front: null, back: null });
        next[disc - 1] = { ...next[disc - 1], [face]: url };
        onChange(next);
      } else {
        onChange(await api.setInnerSleeve(releaseId, disc, face, url, automatic));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save inner sleeve");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="tabpanel" aria-label="Inner sleeves" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-ink">Printed inner sleeve</h3>
        <div className="flex flex-wrap items-center gap-2">
          {!sandbox && onOpenAiScan && (
            <button
              type="button"
              data-testid="sleeve-inner-find-ai-btn"
              onClick={() => onOpenAiScan(["inner_sleeves"])}
              className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-accent transition hover:border-accent hover:bg-accent/20"
            >
              <Sparkles className="h-3 w-3" />
              Find with AI →
            </button>
          )}
          <select
            aria-label="Inner sleeve disc"
            value={disc}
            disabled={busy}
            onChange={(e) => setDisc(Number(e.target.value))}
            className="rounded-[2px] border border-ink/20 bg-canvas-deep px-3 py-1.5 text-xs text-ink"
          >
            {Array.from({ length: count }, (_, i) => <option key={i} value={i + 1}>LP {i + 1}</option>)}
          </select>
        </div>
      </div>
      <p className="text-[11px] text-muted">
        Select a face, then choose the artwork on the paper sleeve that holds this record.
      </p>
      <div className="grid grid-cols-2 gap-3">
        {(["front", "back"] as const).map((side) => (
          <button
            key={side}
            type="button"
            aria-pressed={face === side}
            aria-label={`LP ${disc} inner sleeve ${side}`}
            disabled={busy}
            onClick={() => setFace(side)}
            className="rounded-[2px] border border-ink/15 bg-canvas-deep p-2 text-muted transition hover:border-accent/60 aria-pressed:border-accent aria-pressed:text-accent"
          >
            {sleeve?.[side] ? (
              <img className="aspect-square w-full object-contain" src={sleeve[side]} referrerPolicy="no-referrer" alt="" />
            ) : (
              <span className="grid aspect-square place-items-center border border-dashed border-ink/15">
                <ImagePlus className="h-5 w-5" />
              </span>
            )}
            <span className="mt-2 block font-mono text-[10px] uppercase tracking-wider">
              {side}{!sandbox && sleeve?.[side] && !sleeve[`${side}_override`] ? " · Auto" : ""}
            </span>
          </button>
        ))}
      </div>
      {!sandbox && sleeve?.[face] && (
        <p data-testid="inner-sleeve-provenance" className="text-[11px] text-dim">
          {picked
            ? "Custom photo selected — choose another photo or restore automatic matching."
            : "Matched automatically — pick another photo to change\u00a0it."}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        {sleeve?.[face] && (
          <button type="button" disabled={busy} onClick={() => void save(null)} className="text-muted hover:text-loss">
            Remove {face}
          </button>
        )}
        {picked && !sandbox && (
          <button type="button" disabled={busy} onClick={() => void save(null, true)} className="text-accent hover:text-ink">
            Use automatic {face}
          </button>
        )}
        {busy && <span role="status">Saving...</span>}
      </div>
      {error && <p role="alert" className="text-xs text-loss">{error}</p>}
      {sandbox ? (
        <label className="block text-xs text-muted">
          Upload {face} artwork locally
          <input type="file" accept="image/*" disabled={busy} className="mt-2 block w-full" onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void save(file);
          }} />
        </label>
      ) : (
        <DiscogsArtworkPicker
          presentation="floating"
          slotLabel={`LP ${disc} Inner Sleeve · ${face === "front" ? "Front" : "Back"}`}
          browseLabel="Choose from Discogs photos"
          requireConfirm
          releaseId={releaseId}
          selected={sleeve?.[face]}
          disabled={busy}
          onSelect={(url) => void save(url)}
          onZoom={(url, label) => setPreview({ url, label })}
        />
      )}
      {preview && (
        <ArtworkZoom
          title={preview.label}
          label={`LP ${disc} Inner Sleeve · ${face === "front" ? "Front" : "Back"}`}
          src={preview.url}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}
