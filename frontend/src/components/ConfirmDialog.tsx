import { AlertTriangle, X } from "lucide-react";
import type { ReactNode } from "react";
import { useAnimatedMount } from "../lib/useAnimatedMount";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  extra?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  danger = true,
  busy = false,
  extra,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { mounted, exiting } = useAnimatedMount(open, 150);
  if (!mounted) return null;

  return (
    <div
      aria-hidden={exiting || undefined}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 ${
        exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter"
      }`}
    >
      <div
        className={`w-full max-w-md rounded-2xl border border-[#2a3347] bg-[#131720] p-6 shadow-2xl ${
          exiting ? "modal-panel-exit" : "modal-panel-enter"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            {danger && (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
            )}
            <h3 className="text-lg font-semibold text-white">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-slate-300">{description}</p>
        {extra && <div className="mt-4">{extra}</div>}
        <div className="mt-6 flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-lg border border-[#2b354b] px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800/80 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${
              danger
                ? "bg-rose-600 hover:bg-rose-500"
                : "bg-amber-500 text-slate-950 hover:bg-amber-400"
            }`}
          >
            {busy ? "Working..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
