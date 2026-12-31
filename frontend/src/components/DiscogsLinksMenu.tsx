import { ChevronDown, Disc3, ExternalLink, History, ShoppingBag } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnimatedMount } from "../lib/useAnimatedMount";

interface DiscogsLinksMenuProps {
  releaseId: number;
  variant?: "subtle" | "accent";
  marketplaceFirst?: boolean;
}

const MENU_WIDTH_PX = 192;
const VIEWPORT_MARGIN_PX = 8;

interface MenuPosition {
  top: number;
  right: number;
}

function computeMenuPosition(trigger: HTMLButtonElement): MenuPosition {
  const rect = trigger.getBoundingClientRect();
  const viewportW = window.innerWidth;
  const maxRight = Math.max(VIEWPORT_MARGIN_PX, viewportW - VIEWPORT_MARGIN_PX - MENU_WIDTH_PX);
  const rawRight = viewportW - rect.right;
  return {
    top: Math.max(VIEWPORT_MARGIN_PX, rect.bottom + 6),
    right: Math.min(maxRight, Math.max(VIEWPORT_MARGIN_PX, rawRight)),
  };
}

export function DiscogsLinksMenu({
  releaseId,
  variant = "subtle",
  marketplaceFirst = false,
}: DiscogsLinksMenuProps) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { mounted, exiting, active } = useAnimatedMount(open && Boolean(menuPos), 140);

  useEffect(() => {
    setOpen(false);
  }, [releaseId]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    setMenuPos(computeMenuPosition(triggerRef.current));
  }, [open]);

  useEffect(() => {
    if (!active) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };

    const onScroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const onResize = () => {
      setOpen(false);
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [active]);

  const handleToggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next && triggerRef.current) {
        setMenuPos(computeMenuPosition(triggerRef.current));
      }
      return next;
    });
  };

  const releaseItem = {
    label: "Release Page",
    href: `https://www.discogs.com/release/${releaseId}`,
    Icon: Disc3,
    accent: false,
  };
  const historyItem = {
    label: "Sales History",
    href: `https://www.discogs.com/sell/history/${releaseId}`,
    Icon: History,
    accent: false,
  };
  const marketItem = {
    label: marketplaceFirst ? "Buy Lowest" : "Marketplace",
    href: `https://www.discogs.com/sell/release/${releaseId}?sort=price%2Casc&ev=rb`,
    Icon: ShoppingBag,
    accent: marketplaceFirst,
  };
  const items = marketplaceFirst
    ? [marketItem, releaseItem, historyItem]
    : [releaseItem, historyItem, marketItem];

  const triggerClass =
    variant === "accent"
      ? "inline-flex items-center gap-1 rounded-[2px] bg-accent px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-canvas transition hover:bg-[#e0ae66]"
      : "inline-flex items-center gap-1 rounded-[2px] border border-[rgba(246,241,232,0.18)] px-2 py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[rgba(246,241,232,0.82)] transition hover:border-[var(--detail-accent)] hover:text-[#f6f1e8]";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={active}
        aria-label="Discogs links"
        title="Open on Discogs"
        onClick={handleToggle}
        className={triggerClass}
      >
        <span>Discogs</span>
        <ChevronDown
          className={`h-3 w-3 shrink-0 transition-transform duration-150 ${active ? "rotate-180" : ""}`}
        />
      </button>

      {mounted &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Discogs links"
            aria-hidden={exiting || undefined}
            style={{ top: menuPos.top, right: menuPos.right }}
            className={`fixed z-[120] w-48 rounded-[2px] border border-[rgba(246,241,232,0.16)] bg-[#191512] py-1 shadow-[0_14px_34px_rgba(0,0,0,0.72)] ${
              exiting ? "popover-panel-exit pointer-events-none" : "popover-panel-enter"
            }`}
          >
            {items.map(({ label, href, Icon, accent }) => (
              <a
                key={href}
                role="menuitem"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpen(false)}
                className={`flex items-center justify-between gap-2 px-3 py-2 font-mono text-[10.5px] uppercase tracking-[0.06em] transition hover:bg-[rgba(246,241,232,0.06)] focus:bg-[rgba(246,241,232,0.06)] focus:outline-none ${
                  accent
                    ? "font-semibold text-accent hover:text-[#e0ae66]"
                    : "text-[rgba(246,241,232,0.84)] hover:text-[#f6f1e8]"
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{label}</span>
                </span>
                <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
              </a>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
