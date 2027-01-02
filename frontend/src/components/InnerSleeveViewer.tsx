import { FlipHorizontal2, Image as ImageIcon, X } from "lucide-react";
import { useRef, useState } from "react";
import { useCloseDialogOnHostExit } from "../lib/overlayHost";
import { useBodyScrollLock } from "../lib/useDrawerBehavior";
import type { InnerSleeve } from "../types";
import { StageControlButton } from "./StageControls";

interface Props {
  title: string;
  sleeves: InnerSleeve[];
  activeDiscIdx: number;
}

export function InnerSleeveViewer({ title, sleeves, activeDiscIdx }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState<number | null>(null);
  const [face, setFace] = useState<"front" | "back">("front");
  const [failed, setFailed] = useState<string | null>(null);
  const available = sleeves.flatMap((s, i) => s.front || s.back ? [i] : []);
  const hasSleeve = available.includes(activeDiscIdx);
  useBodyScrollLock(index !== null && hasSleeve);
  useCloseDialogOnHostExit(dialog);
  if (!hasSleeve) return null;
  const disc = index !== null && available.includes(index) ? index : activeDiscIdx;
  const sleeve = sleeves[disc];
  const side = sleeve[face] ? face : face === "front" ? "back" : "front";
  const url = sleeve[side];
  const select = (i: number) => {
    setIndex(i);
    setFace(sleeves[i].front ? "front" : "back");
    setFailed(null);
  };

  return (
    <>
      <StageControlButton
        icon={ImageIcon}
        label="Inner sleeve"
        aria-haspopup="dialog"
        onClick={() => {
          select(activeDiscIdx);
          dialog.current?.showModal();
        }}
      />
      <dialog
        ref={dialog}
        aria-label={`${title} inner sleeve`}
        className="gatefold-viewer m-auto max-w-[min(92vw,76dvh,800px)] border-0 bg-transparent p-0 text-ink"
        onClose={() => setIndex(null)}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        {index !== null && url && (
          <>
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="truncate font-serif">{title}</span>
              <button type="button" aria-label="Close inner sleeve" onClick={() => dialog.current?.close()} className="p-2 hover:text-accent">
                <X className="h-5 w-5" />
              </button>
            </div>
            {failed === url ? (
              <p role="status" className="grid aspect-square place-items-center text-sm">Inner sleeve artwork is unavailable.</p>
            ) : (
              <img key={url} src={url} alt={`LP ${disc + 1} inner sleeve ${side}`} onError={() => setFailed(url)}
                referrerPolicy="no-referrer" className="aspect-square w-full object-contain" />
            )}
            <div className="mt-3 flex items-center justify-between gap-2 text-xs">
              {available.length > 1 ? (
                <select aria-label="View inner sleeve for" value={disc} onChange={(e) => select(Number(e.target.value))}
                  className="rounded-[2px] border border-ink/20 bg-surface px-2 py-2">
                  {available.map((i) => <option key={i} value={i}>LP {i + 1}</option>)}
                </select>
              ) : <span>LP {disc + 1}</span>}
              <span className="font-mono uppercase tracking-wider text-muted">{side}</span>
              {sleeve.front && sleeve.back && (
                <button type="button" className="inline-flex items-center gap-2 rounded-[2px] border border-ink/20 bg-surface px-3 py-2 hover:border-accent"
                  onClick={() => setFace(side === "front" ? "back" : "front")}>
                  <FlipHorizontal2 className="h-4 w-4" /> Flip sleeve
                </button>
              )}
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
