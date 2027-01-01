import type {
  MediaAiTarget,
  MediaArtTargetCoverage,
  MediaArtTargetStatus,
} from "../types";

export const MEDIA_AI_TARGET_ORDER: readonly MediaAiTarget[] = [
  "media",
  "back_cover",
  "gatefold",
  "inner_sleeves",
];

export type MediaAiFormatKind = "vinyl" | "optical" | "cassette";

export function mediaAiTargetShortLabel(
  target: MediaAiTarget,
  options?: { formatKind?: MediaAiFormatKind; isPictureDisc?: boolean },
): string {
  if (target === "media") {
    if (options?.formatKind === "optical") return "Disc Face";
    if (options?.formatKind === "cassette") return "Cassette Shell";
    if (options?.formatKind === "vinyl") {
      return options.isPictureDisc ? "Labels & Discs" : "Disc Labels";
    }
    return "Labels & Disc Art";
  }
  if (target === "back_cover") return "Back Cover";
  if (target === "gatefold") return "Gatefold";
  return "Inner Sleeves";
}

function targetTitleAndDesc(
  target: MediaAiTarget,
  mode: "release" | "bulk",
  formatKind?: MediaAiFormatKind,
  isPictureDisc?: boolean,
): { title: string; desc: string } {
  if (target === "media") {
    if (mode === "release" && formatKind === "optical") {
      return {
        title: "Disc Face Art",
        desc: "Printed CD/SACD/DVD/Blu-ray disc faces",
      };
    }
    if (mode === "release" && formatKind === "cassette") {
      return {
        title: "Cassette Shells",
        desc: "Cassette tape shell photos",
      };
    }
    if (mode === "release" && formatKind === "vinyl") {
      return {
        title: isPictureDisc ? "Labels & Picture Discs" : "Disc Labels",
        desc: "Center paper labels or picture-disc artwork",
      };
    }
    return {
      title: "Labels & Disc Art",
      desc: "Vinyl labels, disc faces, and cassette shells",
    };
  }
  if (target === "back_cover") {
    return {
      title: "Back Cover",
      desc:
        mode === "release" && formatKind === "optical"
          ? "Outer tray card with tracklist or barcode"
          : mode === "release" && formatKind === "cassette"
            ? "Outer J-card back with tracklist or barcode"
            : "Outer back jacket with tracklist or barcode",
    };
  }
  if (target === "gatefold") {
    return {
      title: "Gatefold Interior",
      desc: "Wide spread or 2–3 interior panels (gatefold / trifold, vinyl only)",
    };
  }
  return {
    title: "Inner Sleeves",
    desc: "Printed paper inner sleeves holding each LP (vinyl only)",
  };
}

function renderReleaseBadge(
  status: MediaArtTargetStatus | undefined,
  target: MediaAiTarget,
  mediaArtHidden: boolean,
): { label: string; cls: string } {
  if (!status) {
    return {
      label: target === "media" && mediaArtHidden ? "Drawn Art" : "Not scanned",
      cls: "border-ink/[0.14] bg-[#1d1915] text-[#a39686]",
    };
  }
  if (status.status === "not_applicable") {
    return {
      label: "Vinyl only",
      cls: "border-ink/[0.1] bg-[#1d1915] text-[#796d5e]",
    };
  }
  if (status.status === "removed") {
    return {
      label: "Manually removed",
      cls: "border-[#d6a054]/45 bg-[#d6a054]/10 text-[#e6c38d]",
    };
  }
  if (status.status === "manual") {
    return {
      label: target === "media" ? "Manually tuned" : "Custom pick",
      cls: "border-[#d6a054]/45 bg-[#d6a054]/10 text-[#e6c38d]",
    };
  }
  if (target === "media" && mediaArtHidden) {
    return {
      label: "Drawn Art",
      cls: "border-ink/[0.16] bg-[#1d1915] text-[#a39686]",
    };
  }
  if (status.status === "complete") {
    const srcText =
      status.source === "ai"
        ? status.model_short_label
          ? `AI · ${status.model_short_label}`
          : "AI"
        : status.source === "cv"
          ? "CV"
          : "Matched";
    const countPrefix =
      target === "media" || target === "inner_sleeves"
        ? status.expected_count > 0
          ? `${status.matched_count}/${status.expected_count} · `
          : `${status.matched_count} · `
        : "";
    return {
      label: `${countPrefix}${srcText}`,
      cls: "border-[#85c299]/35 bg-[#85c299]/10 text-[#85c299]",
    };
  }
  if (status.status === "partial") {
    const srcText =
      status.source === "ai" ? "AI" : status.source === "cv" ? "CV" : "Partial";
    return {
      label: `${status.matched_count}/${status.expected_count} · ${srcText}`,
      cls: "border-[#d6a054]/45 bg-[#d6a054]/10 text-[#e6c38d]",
    };
  }
  if (status.status === "checked_empty") {
    return {
      label: "Checked · none",
      cls: "border-ink/[0.14] bg-[#1d1915] text-[#a39686]",
    };
  }
  return {
    label: "Missing",
    cls: "border-[#d6a054]/35 bg-[#1d1915] text-[#e6c38d]",
  };
}

export function normalizeTargetSelection(
  targets: readonly MediaAiTarget[],
): MediaAiTarget[] {
  const set = new Set(targets);
  return MEDIA_AI_TARGET_ORDER.filter((t) => set.has(t));
}

export interface MediaAiTargetChecklistProps {
  mode: "release" | "bulk";
  selected: MediaAiTarget[];
  onChange: (next: MediaAiTarget[]) => void;
  formatKind?: MediaAiFormatKind;
  isPictureDisc?: boolean;
  mediaArtHidden?: boolean;
  targetStatus?: Partial<Record<MediaAiTarget, MediaArtTargetStatus>> | null;
  coverage?: Partial<Record<MediaAiTarget, MediaArtTargetCoverage>> | null;
  perTargetMatching?: Partial<Record<MediaAiTarget, number>> | null;
  disabled?: boolean;
}

export function MediaAiTargetChecklist({
  mode,
  selected,
  onChange,
  formatKind = "vinyl",
  isPictureDisc = false,
  mediaArtHidden = false,
  targetStatus = null,
  coverage = null,
  perTargetMatching = null,
  disabled = false,
}: MediaAiTargetChecklistProps) {
  const isVinyl = mode === "bulk" || formatKind === "vinyl";
  const applicableTargets: MediaAiTarget[] = isVinyl
    ? [...MEDIA_AI_TARGET_ORDER]
    : ["media", "back_cover"];

  const selectedSet = new Set(selected);

  const toggle = (target: MediaAiTarget) => {
    if (disabled) return;
    if (!applicableTargets.includes(target)) return;
    const next = new Set(selectedSet);
    if (next.has(target)) {
      next.delete(target);
    } else {
      next.add(target);
    }
    onChange(normalizeTargetSelection(Array.from(next)));
  };

  const missingDefaults = (): MediaAiTarget[] =>
    applicableTargets.filter((t) => {
      if (t === "media" && mediaArtHidden) return false;
      const st = targetStatus?.[t];
      if (!st) return true;
      return st.applicable && (st.status === "missing" || st.status === "partial");
    });

  const presets: Array<{ id: string; label: string; targets: () => MediaAiTarget[] }> =
    mode === "release"
      ? [
          { id: "missing", label: "Missing", targets: missingDefaults },
          { id: "all", label: "All", targets: () => [...applicableTargets] },
          ...(isVinyl
            ? [
                {
                  id: "back_gatefold",
                  label: "Back & Gatefold",
                  targets: () => ["back_cover", "gatefold"] as MediaAiTarget[],
                },
              ]
            : []),
          {
            id: "labels",
            label:
              formatKind === "optical"
                ? "Disc Only"
                : formatKind === "cassette"
                  ? "Shell Only"
                  : "Labels Only",
            targets: () => ["media"],
          },
        ]
      : [
          { id: "all", label: "All", targets: () => [...MEDIA_AI_TARGET_ORDER] },
          { id: "labels", label: "Labels Only", targets: () => ["media"] },
          {
            id: "back_gatefold",
            label: "Back & Gatefold",
            targets: () => ["back_cover", "gatefold"],
          },
          {
            id: "sleeve",
            label: "All Sleeve",
            targets: () => ["back_cover", "gatefold", "inner_sleeves"],
          },
        ];

  const isPresetActive = (targets: MediaAiTarget[]) => {
    const norm = normalizeTargetSelection(targets);
    const cur = normalizeTargetSelection(selected);
    return norm.length === cur.length && norm.every((t, i) => t === cur[i]);
  };

  return (
    <div data-testid={`media-ai-checklist-${mode}`} className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#a39686]">
          Media types to scan
        </span>
        <div
          role="group"
          aria-label="Scan target presets"
          className="flex flex-wrap items-center gap-1"
        >
          {presets.map((preset) => {
            const presetTargets = preset.targets();
            const active = presetTargets.length > 0 && isPresetActive(presetTargets);
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled || (preset.id === "missing" && presetTargets.length === 0)}
                aria-pressed={active}
                onClick={() => onChange(normalizeTargetSelection(presetTargets))}
                className={`rounded-[2px] border px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.04em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? "border-[#d6a054] bg-[#d6a054] font-semibold text-[#161310]"
                    : "border-ink/[0.14] bg-[#1d1915] text-[#a39686] hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        className={
          mode === "bulk"
            ? "grid grid-cols-1 gap-1.5 sm:grid-cols-2"
            : "space-y-1.5"
        }
      >
        {MEDIA_AI_TARGET_ORDER.map((target) => {
          const applicable = applicableTargets.includes(target);
          if (mode === "release" && !applicable) {
            return null;
          }
          const { title, desc } = targetTitleAndDesc(
            target,
            mode,
            formatKind,
            isPictureDisc,
          );
          const checked = applicable && selectedSet.has(target);
          const releaseBadge =
            mode === "release"
              ? renderReleaseBadge(targetStatus?.[target], target, mediaArtHidden)
              : null;
          const cov = mode === "bulk" ? coverage?.[target] : undefined;
          const matchCount = mode === "bulk" ? perTargetMatching?.[target] : undefined;

          return (
            <label
              key={target}
              data-testid={`ai-target-row-${target}`}
              className={`flex cursor-pointer items-start justify-between gap-2.5 rounded-[2px] border px-2.5 py-2 transition ${
                checked
                  ? "border-[#d6a054]/55 bg-[#d6a054]/10"
                  : "border-ink/[0.12] bg-[#1d1915]/70 hover:border-ink/25"
              } ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <input
                  type="checkbox"
                  aria-label={title}
                  checked={checked}
                  disabled={disabled || !applicable}
                  onChange={() => toggle(target)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#d6a054]"
                />
                <div className="min-w-0">
                  <div className="text-xs font-medium leading-tight text-[#f2ece1]">
                    {title}
                  </div>
                  <div className="mt-0.5 text-[10.5px] leading-snug text-[#a39686]">
                    {desc}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 flex-col items-end gap-1">
                {releaseBadge && (
                  <span
                    className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.04em] tabular-nums ${releaseBadge.cls}`}
                  >
                    {releaseBadge.label}
                  </span>
                )}
                {mode === "bulk" && cov && (
                  <span className="whitespace-nowrap rounded-[2px] border border-ink/[0.14] bg-[#15120f] px-1.5 py-0.5 font-mono text-[9px] text-[#e6c38d] tabular-nums">
                    {cov.found}/{cov.eligible} found
                  </span>
                )}
                {mode === "bulk" && checked && typeof matchCount === "number" && (
                  <span className="whitespace-nowrap font-mono text-[9px] text-[#a39686] tabular-nums">
                    {matchCount} to scan
                  </span>
                )}
              </div>
            </label>
          );
        })}
      </div>

      <p
        data-testid="media-ai-front-cover-note"
        className="text-[10.5px] leading-snug text-[#796d5e]"
      >
        Scans Discogs gallery photos. Upgrade front covers via{" "}
        <span className="text-[#a39686]">
          {mode === "release" ? "Sleeve → Front Cover" : "Bulk Cover Audit"}
        </span>
        .
      </p>
    </div>
  );
}
