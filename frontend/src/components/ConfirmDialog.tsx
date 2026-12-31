import { AlertTriangle, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { OverlayHostProvider } from "../lib/overlayHost";
import { useAnimatedMount } from "../lib/useAnimatedMount";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  extra?: ReactNode;
  zIndexClass?: string;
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
  zIndexClass = "z-[65]",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { mounted, exiting, active } = useAnimatedMount(open, 150);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, busy, onCancel]);

  if (!mounted) return null;

  const modalNode = (
    <OverlayHostProvider active={active}>
    <div
      data-testid="confirm-dialog-backdrop"
      aria-hidden={exiting || undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget && !exiting && !busy) onCancel();
      }}
      className={`fixed inset-0 ${zIndexClass} flex items-center justify-center bg-[#0c0a08]/80 p-4 ${
        exiting ? "modal-backdrop-exit pointer-events-none" : "modal-backdrop-enter"
      }`}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={`w-full max-w-md rounded-[3px] border border-ink/[0.15] bg-surface p-6 shadow-[0_24px_60px_rgba(0,0,0,0.7)] ${
          exiting ? "modal-panel-exit" : "modal-panel-enter"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            {danger && (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[2px] border border-loss/35 bg-loss/10 text-loss">
                <AlertTriangle className="h-4 w-4" />
              </div>
            )}
            <h3 className="font-serif text-lg font-medium text-ink">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-muted">{description}</p>
        {extra && <div className="mt-4">{extra}</div>}
        <div className="mt-6 flex justify-end gap-2.5 border-t border-ink/[0.08] pt-4">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-[2px] border border-ink/[0.16] px-4 py-1.5 font-mono text-[11px] uppercase tracking-[0.06em] text-muted transition hover:border-ink/30 hover:text-ink disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`rounded-[2px] px-4 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] transition disabled:opacity-50 ${
              danger
                ? "bg-[#b04a3f] text-ink hover:bg-[#c2564a]"
                : "bg-accent text-canvas hover:bg-[#e0ae66]"
            }`}
          >
            {busy ? "Working..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
    </OverlayHostProvider>
  );

  return typeof document !== "undefined" ? createPortal(modalNode, document.body) : modalNode;
}
