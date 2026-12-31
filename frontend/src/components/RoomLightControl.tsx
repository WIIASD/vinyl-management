import { Check, Clock, Moon, Sun, Sunrise, Sunset, type LucideIcon } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { useHostedOpen } from "../lib/overlayHost";
import {
  ROOM_LIGHTS,
  roomLightLabel,
  setRoomLightMode,
  useRoomLight,
  type RoomLight,
  type RoomLightMode,
} from "../lib/roomLighting";
import { OverlayPopover } from "./OverlayPrimitives";

const ICONS: Record<RoomLight, LucideIcon> = {
  morning: Sunrise,
  afternoon: Sun,
  evening: Sunset,
  night: Moon,
};
const VIEWPORT_MARGIN_PX = 8;

interface RoomLightControlProps {
  /** Text colour classes for the trigger, matching the surrounding header chrome. */
  toneClassName: string;
}

export function RoomLightControl({ toneClassName }: RoomLightControlProps) {
  const { mode, light } = useRoomLight();
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const expanded = useHostedOpen(open && Boolean(menuPos));
  const Icon = ICONS[light];
  const summary = `${roomLightLabel(light)}${mode === "auto" ? " (Auto)" : ""}`;

  const closeMenu = useCallback(() => setOpen(false), []);

  const toggle = () => {
    const trigger = triggerRef.current;
    if (open || !trigger) {
      setOpen(false);
      return;
    }
    // The header clips overflow while it collapses, so the menu is portaled and fixed.
    const rect = trigger.getBoundingClientRect();
    setMenuPos({
      top: rect.bottom + 8,
      right: Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - rect.right - 6),
    });
    setOpen(true);
  };

  const choose = (next: RoomLightMode) => {
    setRoomLightMode(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const options: Array<{ id: RoomLightMode; label: string; icon: LucideIcon; hint?: string }> = [
    { id: "auto", label: "Auto", icon: Clock, hint: `${roomLightLabel(light)} now` },
    ...ROOM_LIGHTS.map((item) => ({ ...item, icon: ICONS[item.id] })),
  ];

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Room lighting: ${summary}`}
        title={`Room lighting: ${summary}`}
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-controls={expanded ? menuId : undefined}
        onClick={toggle}
        className={`flex shrink-0 items-center py-1 transition-colors duration-300 hover:text-[#d6a054] ${
          expanded ? "text-[#d6a054]" : toneClassName
        }`}
      >
        <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
      </button>
      <OverlayPopover
        open={open && Boolean(menuPos)}
        onClose={closeMenu}
        triggerRef={triggerRef}
        id={menuId}
        role="menu"
        ariaLabel="Room lighting"
        zIndexClass="z-[120]"
        style={menuPos ? { top: menuPos.top, right: menuPos.right } : undefined}
        className="w-[208px] rounded-[3px] border border-[rgba(242,236,225,0.14)] bg-[#1d1915] py-1.5 shadow-[0_18px_40px_rgba(0,0,0,0.62)]"
      >
        <div className="px-3 pb-1.5 pt-0.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#796d5e]">
          Room light
        </div>
        {options.map((option) => {
          const checked = mode === option.id;
          const OptionIcon = option.icon;
          return (
            <button
              key={option.id}
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              onClick={() => choose(option.id)}
              className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[12.5px] transition-colors hover:bg-[#241f1a] hover:text-[#f2ece1] focus:bg-[#241f1a] focus:outline-none ${
                checked ? "text-[#f2ece1]" : "text-[#a39686]"
              }`}
            >
              <OptionIcon
                className={`h-3.5 w-3.5 shrink-0 ${checked ? "text-[#d6a054]" : ""}`}
                strokeWidth={1.75}
              />
              <span className="flex-1">{option.label}</span>
              {option.hint && (
                <span className="font-mono text-[10px] tracking-[0.02em] text-[#796d5e]">
                  {option.hint}
                </span>
              )}
              <Check
                aria-hidden="true"
                className={`h-3 w-3 shrink-0 text-[#d6a054] ${checked ? "" : "invisible"}`}
                strokeWidth={2}
              />
            </button>
          );
        })}
      </OverlayPopover>
    </>
  );
}
