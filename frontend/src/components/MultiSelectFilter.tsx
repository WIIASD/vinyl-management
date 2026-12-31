import { memo, useId, useState } from "react";
import { ChevronDown } from "lucide-react";

export interface MultiSelectOption {
  value: string;
  label: string;
  count?: number;
}

interface Props {
  label: string;
  ariaLabel: string;
  allLabel: string;
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
}

const FIND_THRESHOLD = 10;

const rowCls =
  "flex cursor-pointer items-center gap-2 px-2.5 py-1 text-[11.5px] text-[#d8ccb9] hover:bg-[rgba(242,236,225,0.05)] hover:text-[#f2ece1]";

/** Filter dropdown that expands inline into a checklist; an empty selection means "all". */
export const MultiSelectFilter = memo(function MultiSelectFilter({
  label,
  ariaLabel,
  allLabel,
  options,
  selected,
  onChange,
}: Props) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const listId = useId();

  const labelFor = (value: string) => options.find((o) => o.value === value)?.label ?? value;
  const summary =
    selected.length === 0
      ? allLabel
      : selected.length === 1
        ? labelFor(selected[0])
        : `${labelFor(selected[0])} +${selected.length - 1}`;
  const needle = find.trim().toLowerCase();
  const visible = needle
    ? options.filter((o) => o.label.toLowerCase().includes(needle))
    : options;
  const toggle = (value: string) =>
    onChange(
      selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value],
    );

  return (
    <div className="min-w-0">
      <div className="mb-1 font-mono text-[9.5px] uppercase tracking-[0.09em] text-[#796d5e]">
        {label}
      </div>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={listId}
        title={selected.length > 1 ? selected.map(labelFor).join(", ") : undefined}
        onClick={() => setOpen((cur) => !cur)}
        className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-[2px] border bg-[#15120f] px-2.5 py-1.5 text-left text-[11.5px] text-[#f2ece1] transition focus:border-[#d6a054] focus:outline-none ${
          open || selected.length > 0
            ? "border-[#d6a054]/55"
            : "border-[rgba(242,236,225,0.13)] hover:border-[#d6a054]/50"
        }`}
      >
        <span className="truncate">{summary}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#a39686] transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      {open && (
        <div
          id={listId}
          role="group"
          aria-label={`${label} options`}
          className="mt-1 rounded-[2px] border border-[rgba(242,236,225,0.13)] bg-[#15120f]"
        >
          {options.length > FIND_THRESHOLD && (
            <input
              type="search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder={`Find ${label.toLowerCase()}…`}
              aria-label={`Find ${label.toLowerCase()}`}
              className="w-full border-b border-[rgba(242,236,225,0.1)] bg-transparent px-2.5 py-1.5 text-[11.5px] text-[#f2ece1] placeholder:text-[#796d5e] transition focus:border-[#d6a054] focus:outline-none"
            />
          )}
          <div className="max-h-48 overflow-y-auto py-1">
            <label className={rowCls}>
              <input
                type="checkbox"
                checked={selected.length === 0}
                onChange={() => onChange([])}
                className="accent-[#d6a054]"
              />
              <span className="truncate">{allLabel}</span>
            </label>
            {visible.map((o) => (
              <label key={o.value} className={rowCls}>
                <input
                  type="checkbox"
                  aria-label={o.count === undefined ? o.label : `${o.label} (${o.count})`}
                  checked={selected.includes(o.value)}
                  onChange={() => toggle(o.value)}
                  className="accent-[#d6a054]"
                />
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.count !== undefined && (
                  <span aria-hidden="true" className="tabular-nums text-[#796d5e]">
                    {o.count}
                  </span>
                )}
              </label>
            ))}
            {visible.length === 0 && (
              <div className="px-2.5 py-1 text-[11px] text-[#796d5e]">No matches</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
