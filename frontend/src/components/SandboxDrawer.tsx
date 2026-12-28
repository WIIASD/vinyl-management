import {
  Check,
  ChevronDown,
  Copy,
  Disc3,
  ExternalLink,
  ImagePlus,
  Layers,
  Link2,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { extractCleanArtists } from "../lib/format";
import {
  cloneReleaseToSandboxFormats,
  createCustomSandboxRelease,
  downscaleImageFileToDataUrl,
  getCloneSourceDiscCount,
  importDiscogsReleaseToSandbox,
  parseDiscogsRefHint,
  SANDBOX_CLONE_FORMATS,
  SANDBOX_COVER_STYLES,
  SANDBOX_CUSTOM_MEDIUMS,
  SANDBOX_PRESETS,
  type SandboxCloneFormat,
  type SandboxCoverStyle,
  type SandboxCustomMedium,
  type SandboxPresetId,
  type SandboxRelease,
  type SandboxShelfMode,
  type SandboxState,
} from "../lib/sandbox";
import {
  PRESSING_COLOR_PRESETS,
  PRESSING_FINISH_OPTIONS,
  resolveVinylPressing,
} from "../lib/vinylPressing";
import type { ReleaseSummary, SeriesMediaType, VinylFinishType } from "../types";

type DrawerTab = "presets" | "discogs" | "custom" | "clone";

interface SandboxDrawerProps {
  open: boolean;
  state: SandboxState;
  activeItems: SandboxRelease[];
  realItems: ReleaseSummary[];
  onClose: () => void;
  onModeChange: (mode: SandboxShelfMode) => void;
  onTogglePreset: (presetId: SandboxPresetId) => void;
  onAddItems: (items: SandboxRelease[]) => void;
  onRemoveItem: (releaseId: number) => void;
  onReset: () => void;
  onOpenItem: (releaseId: number) => void;
}

export function SandboxDrawer({
  open,
  state,
  activeItems,
  realItems,
  onClose,
  onModeChange,
  onTogglePreset,
  onAddItems,
  onRemoveItem,
  onReset,
  onOpenItem,
}: SandboxDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>("presets");
  const [activeListOpen, setActiveListOpen] = useState(true);

  // Add Custom form state
  const [medium, setMedium] = useState<SandboxCustomMedium>("cd_jewel");
  const [discCount, setDiscCount] = useState(1);
  const [finish, setFinish] = useState<VinylFinishType>("splatter");
  const [baseColor, setBaseColor] = useState("#c97a2c");
  const [secondaryColor, setSecondaryColor] = useState("#151619");
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [year, setYear] = useState("2025");
  const [seriesName, setSeriesName] = useState("");
  const [seriesMediaType, setSeriesMediaType] = useState<SeriesMediaType>("other");
  const [editionNumber, setEditionNumber] = useState("");
  const [editionTotal, setEditionTotal] = useState("");
  const [coverStyle, setCoverStyle] = useState<SandboxCoverStyle>("amber_sun");
  const [customCoverDataUrl, setCustomCoverDataUrl] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  // Discogs URL import state
  const [discogsRef, setDiscogsRef] = useState("");
  const [importingDiscogs, setImportingDiscogs] = useState(false);
  const [discogsError, setDiscogsError] = useState<string | null>(null);
  const [lastDiscogsImported, setLastDiscogsImported] = useState<{
    releaseId: number;
    title: string;
    label: string;
  } | null>(null);

  // Clone Real form state
  const [cloneQuery, setCloneQuery] = useState("");
  const [selectedRealId, setSelectedRealId] = useState<number | null>(null);
  const [cloneFormats, setCloneFormats] = useState<SandboxCloneFormat[]>(["cd_jewel"]);
  const [cloneDiscCount, setCloneDiscCount] = useState<string>("mirror");
  const [cloneTitle, setCloneTitle] = useState("");
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const selectedMediumMeta = useMemo(
    () => SANDBOX_CUSTOM_MEDIUMS.find((m) => m.id === medium) ?? SANDBOX_CUSTOM_MEDIUMS[0],
    [medium],
  );

  const filteredRealItems = useMemo(() => {
    const q = cloneQuery.trim().toLowerCase();
    const list = q
      ? realItems.filter((item) => {
          const haystack = `${item.title} ${extractCleanArtists(item.artists).join(" ")} ${item.year ?? ""}`.toLowerCase();
          return haystack.includes(q);
        })
      : realItems;
    return list.slice(0, 40);
  }, [realItems, cloneQuery]);

  const selectedRealItem = useMemo(
    () =>
      selectedRealId !== null
        ? realItems.find((item) => item.release_id === selectedRealId) ?? null
        : null,
    [realItems, selectedRealId],
  );

  const selectedSourceDiscCount = useMemo(
    () => (selectedRealItem ? getCloneSourceDiscCount(selectedRealItem) : 1),
    [selectedRealItem],
  );

  const activeDiscogsConfirmation = useMemo(
    () =>
      lastDiscogsImported &&
      activeItems.some((item) => item.release_id === lastDiscogsImported.releaseId)
        ? lastDiscogsImported
        : null,
    [lastDiscogsImported, activeItems],
  );

  if (!open) return null;

  const handleUploadCover = async (file: File) => {
    setUploadError(null);
    try {
      const dataUrl = await downscaleImageFileToDataUrl(file, 384);
      setCustomCoverDataUrl(dataUrl);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Could not load image.");
    } finally {
      if (coverInputRef.current) coverInputRef.current.value = "";
    }
  };

  const handleImportDiscogs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (importingDiscogs) return;
    const raw = discogsRef.trim();
    if (!parseDiscogsRefHint(raw)) {
      setDiscogsError("Enter a Discogs release/master URL or numeric release ID.");
      setLastDiscogsImported(null);
      return;
    }
    setImportingDiscogs(true);
    setDiscogsError(null);
    try {
      const detail = await api.lookupSandboxDiscogs(raw);
      const imported = importDiscogsReleaseToSandbox(detail, state.nextId);
      const spec = resolveVinylPressing(imported.formats, imported.pressing_override);
      onAddItems([imported]);
      setLastDiscogsImported({
        releaseId: imported.release_id,
        title: imported.title,
        label: `${imported.sandbox_label || "Discogs"} · ${spec.label}`,
      });
      setDiscogsRef("");
    } catch (err) {
      setDiscogsError(
        err instanceof Error ? err.message : "Could not import release from Discogs.",
      );
      setLastDiscogsImported(null);
    } finally {
      setImportingDiscogs(false);
    }
  };

  const handleCreateCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedYear = Number.parseInt(year, 10);
    const parsedEditionTotal = Number.parseInt(editionTotal, 10);
    const created = createCustomSandboxRelease(
      {
        medium,
        discCount,
        finish,
        baseColor,
        secondaryColor,
        title: title.trim() || `${selectedMediumMeta.label} Mock`,
        artist: artist.trim() || "Sandbox Artist",
        year: Number.isFinite(parsedYear) ? parsedYear : 2025,
        seriesName,
        seriesMediaType,
        editionNumber,
        editionTotal: Number.isFinite(parsedEditionTotal) && parsedEditionTotal > 0 ? parsedEditionTotal : null,
        coverStyle,
        customCoverDataUrl: customCoverDataUrl ?? undefined,
      },
      state.nextId,
    );
    onAddItems([created]);
    setTitle("");
    setEditionNumber("");
    setEditionTotal("");
  };

  const handleToggleCloneFormat = (fmt: SandboxCloneFormat) => {
    setCloneFormats((prev) =>
      prev.includes(fmt) ? prev.filter((item) => item !== fmt) : [...prev, fmt],
    );
  };

  const handleCloneReal = async () => {
    if (selectedRealId === null || cloneFormats.length === 0 || cloning) return;
    setCloning(true);
    setCloneError(null);
    try {
      const detail = await api.getRelease(selectedRealId);
      const override =
        cloneDiscCount === "mirror" ? null : Number.parseInt(cloneDiscCount, 10) || null;
      const cloned = cloneReleaseToSandboxFormats(
        detail,
        cloneFormats,
        state.nextId,
        cloneTitle,
        override,
      );
      onAddItems(cloned);
      setCloneTitle("");
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : "Failed to load release details.");
    } finally {
      setCloning(false);
    }
  };

  const inputCls =
    "mt-1 w-full rounded-[2px] border border-[rgba(242,236,225,0.16)] bg-[#14110e] px-2.5 py-1.5 text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none";
  const labelCls = "block font-mono text-[9.5px] uppercase tracking-[0.08em] text-[#a39686]";

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Developer Sandbox"
      data-testid="sandbox-drawer"
    >
      <div
        className="absolute inset-0 bg-[#0d0b09]/70"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside className="relative flex h-[100dvh] w-full max-w-[440px] flex-col border-l border-[rgba(242,236,225,0.14)] bg-[#181411] text-[#f2ece1] shadow-[0_0_40px_rgba(0,0,0,0.65)]">
        {/* Header */}
        <div className="shrink-0 space-y-3 border-b border-[rgba(242,236,225,0.12)] px-4 pb-3 pt-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="rounded-[2px] border border-[#d6a054]/50 bg-[#d6a054]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.09em] text-[#d6a054]">
                  Local Only
                </span>
                <span className="font-mono text-[10px] text-[#a39686] tabular-nums">
                  {activeItems.length} active
                </span>
              </div>
              <h2 className="mt-1 font-serif text-[20px] font-medium leading-tight text-[#f2ece1]">
                Developer Sandbox
              </h2>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={onReset}
                title="Reset sandbox items"
                className="inline-flex items-center gap-1 rounded-[2px] border border-[rgba(242,236,225,0.16)] px-2 py-1 font-mono text-[10px] uppercase tracking-[0.06em] text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close sandbox drawer"
                className="rounded-[2px] border border-[rgba(242,236,225,0.16)] p-1.5 text-[#a39686] transition hover:border-[#d6a054]/50 hover:text-[#f2ece1]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 rounded-[2px] border border-[rgba(242,236,225,0.14)] bg-[#14110e] p-0.5 font-mono text-[10px] uppercase tracking-[0.06em]">
            <button
              type="button"
              aria-pressed={state.mode === "append"}
              onClick={() => onModeChange("append")}
              className={`flex-1 rounded-[2px] px-2 py-1.5 transition ${
                state.mode === "append"
                  ? "bg-[#d6a054] font-semibold text-[#161310]"
                  : "text-[#a39686] hover:text-[#f2ece1]"
              }`}
            >
              Show with mine
            </button>
            <button
              type="button"
              aria-pressed={state.mode === "replace"}
              onClick={() => onModeChange("replace")}
              className={`flex-1 rounded-[2px] px-2 py-1.5 transition ${
                state.mode === "replace"
                  ? "bg-[#d6a054] font-semibold text-[#161310]"
                  : "text-[#a39686] hover:text-[#f2ece1]"
              }`}
            >
              Hide my collection
            </button>
          </div>

          {/* Drawer Tabs */}
          <div className="flex items-center justify-between gap-2 border-t border-[rgba(242,236,225,0.08)] pt-2.5 font-mono text-[9.5px] uppercase tracking-[0.04em] sm:justify-start sm:gap-3.5 sm:text-[10px] sm:tracking-[0.05em]">
            {(
              [
                { id: "presets", label: "Presets", Icon: Layers },
                { id: "discogs", label: "Discogs URL", Icon: Link2 },
                { id: "custom", label: "Add Custom", Icon: Plus },
                { id: "clone", label: "Clone Real", Icon: Copy },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap border-b-2 pb-1.5 transition ${
                  tab === id
                    ? "border-[#d6a054] text-[#f2ece1]"
                    : "border-transparent text-[#9e9181] hover:text-[#f2ece1]"
                }`}
              >
                <Icon className="h-3 w-3 shrink-0" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {tab === "presets" && (
            <div className="space-y-3" role="tabpanel" aria-label="Presets">
              <p className="text-xs leading-relaxed text-[#a39686]">
                Toggle deterministic mock packs on or off. All items use negative IDs and live only in
                browser <code className="font-mono text-[11px] text-[#f2ece1]">localStorage</code>.
              </p>
              {SANDBOX_PRESETS.map((preset) => {
                const active = state.activePresets.includes(preset.id);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onTogglePreset(preset.id)}
                    className={`w-full rounded-[3px] border p-3.5 text-left transition ${
                      active
                        ? "border-[#d6a054] bg-[#241c14]"
                        : "border-[rgba(242,236,225,0.14)] bg-[#1d1915] hover:border-[rgba(242,236,225,0.28)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-serif text-[16px] font-medium text-[#f2ece1]">
                            {preset.title}
                          </span>
                          <span className="font-mono text-[10px] text-[#a39686] tabular-nums">
                            {preset.count} items
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-[#a39686]">
                          {preset.description}
                        </p>
                      </div>
                      <span
                        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border ${
                          active
                            ? "border-[#d6a054] bg-[#d6a054] text-[#161310]"
                            : "border-[rgba(242,236,225,0.24)] text-transparent"
                        }`}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </span>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {preset.chips.map((chip) => (
                        <span
                          key={chip}
                          className="rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] px-1.5 py-0.5 font-mono text-[9.5px] text-[#cfc4b2]"
                        >
                          {chip}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {tab === "discogs" && (
            <form
              onSubmit={(e) => void handleImportDiscogs(e)}
              className="space-y-3"
              role="tabpanel"
              aria-label="Discogs URL"
            >
              <p className="text-xs leading-relaxed text-[#a39686]">
                Paste any Discogs release or master link (or bare ID) to preview how it looks on the
                shelf. Read-only lookup — never saved to SQLite.
              </p>

              <label className={labelCls}>
                Discogs URL or Release ID
                <input
                  type="text"
                  aria-label="Discogs URL or Release ID"
                  value={discogsRef}
                  onChange={(e) => {
                    setDiscogsRef(e.target.value);
                    if (discogsError) setDiscogsError(null);
                  }}
                  placeholder="https://www.discogs.com/release/13803602-..."
                  className={inputCls}
                />
              </label>

              <div className="flex flex-wrap gap-1.5 font-mono text-[9.5px] text-[#9e9181]">
                {["release URL", "master URL", "13803602", "[r13803602]", "[m42]"].map((hint) => (
                  <span
                    key={hint}
                    className="rounded-[2px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] px-1.5 py-0.5"
                  >
                    {hint}
                  </span>
                ))}
              </div>

              {discogsError && (
                <div
                  role="alert"
                  className="rounded-[2px] border border-[#d98276]/45 bg-[#d98276]/10 px-3 py-2 text-xs text-[#f0b4ab]"
                >
                  {discogsError}
                </div>
              )}

              {activeDiscogsConfirmation && (
                <div
                  data-testid="discogs-import-confirmation"
                  className="flex items-center justify-between gap-2.5 rounded-[3px] border border-[#d6a054]/45 bg-[#241c14] px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-[9px] uppercase tracking-[0.08em] text-[#d6a054]">
                      Imported to shelf
                    </div>
                    <div className="mt-0.5 truncate text-xs font-medium text-[#f2ece1]">
                      {activeDiscogsConfirmation.title}
                    </div>
                    <div className="truncate font-mono text-[9.5px] text-[#a39686]">
                      {activeDiscogsConfirmation.label}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenItem(activeDiscogsConfirmation.releaseId)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#d6a054]/55 bg-[#d6a054]/15 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#f2ece1] transition hover:bg-[#d6a054]/25"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Open
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={importingDiscogs || !discogsRef.trim()}
                className="flex w-full items-center justify-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.07em] text-[#161310] transition hover:bg-[#e0ae66] disabled:opacity-45"
              >
                {importingDiscogs ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Importing...
                  </>
                ) : (
                  <>
                    <Link2 className="h-3.5 w-3.5" />
                    Import to Shelf
                  </>
                )}
              </button>
            </form>
          )}

          {tab === "custom" && (
            <form
              onSubmit={handleCreateCustom}
              className="space-y-3"
              role="tabpanel"
              aria-label="Add Custom"
            >
              <div className="grid grid-cols-[1fr_76px] gap-2.5">
                <label className={labelCls}>
                  Medium
                  <select
                    aria-label="Custom medium"
                    value={medium}
                    onChange={(e) => {
                      const next = e.target.value as SandboxCustomMedium;
                      setMedium(next);
                      if (next === "vinyl_boxset" && discCount < 2) setDiscCount(3);
                    }}
                    className={inputCls}
                  >
                    {SANDBOX_CUSTOM_MEDIUMS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={labelCls}>
                  Discs
                  <input
                    type="number"
                    min={medium === "vinyl_boxset" ? 2 : 1}
                    max={6}
                    disabled={!selectedMediumMeta.supportsDiscCount}
                    value={selectedMediumMeta.supportsDiscCount ? discCount : 1}
                    onChange={(e) => setDiscCount(Math.max(1, Math.min(6, Number(e.target.value) || 1)))}
                    className={`${inputCls} font-mono tabular-nums disabled:opacity-45`}
                  />
                </label>
              </div>

              {selectedMediumMeta.isVinyl && (
                <div className="space-y-2.5 rounded-[3px] border border-[rgba(242,236,225,0.12)] bg-[#1d1915] p-3">
                  <label className={labelCls}>
                    Pressing Finish
                    <select
                      aria-label="Vinyl finish"
                      value={finish}
                      onChange={(e) => setFinish(e.target.value as VinylFinishType)}
                      className={inputCls}
                    >
                      {PRESSING_FINISH_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <span className={labelCls}>Base Color</span>
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          type="color"
                          aria-label="Base color"
                          value={baseColor}
                          onChange={(e) => setBaseColor(e.target.value)}
                          className="h-7 w-9 cursor-pointer rounded-[2px] border border-[rgba(242,236,225,0.18)] bg-[#14110e]"
                        />
                        <input
                          type="text"
                          value={baseColor}
                          onChange={(e) => setBaseColor(e.target.value)}
                          className="w-full rounded-[2px] border border-[rgba(242,236,225,0.16)] bg-[#14110e] px-2 py-1 font-mono text-[11px] text-[#f2ece1]"
                        />
                      </div>
                    </div>
                    <div>
                      <span className={labelCls}>Secondary Color</span>
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          type="color"
                          aria-label="Secondary color"
                          value={secondaryColor}
                          onChange={(e) => setSecondaryColor(e.target.value)}
                          className="h-7 w-9 cursor-pointer rounded-[2px] border border-[rgba(242,236,225,0.18)] bg-[#14110e]"
                        />
                        <input
                          type="text"
                          value={secondaryColor}
                          onChange={(e) => setSecondaryColor(e.target.value)}
                          className="w-full rounded-[2px] border border-[rgba(242,236,225,0.16)] bg-[#14110e] px-2 py-1 font-mono text-[11px] text-[#f2ece1]"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {PRESSING_COLOR_PRESETS.slice(0, 11).map((preset) => (
                      <button
                        key={preset.hex}
                        type="button"
                        title={preset.name}
                        aria-label={`Set base color ${preset.name}`}
                        onClick={() => setBaseColor(preset.hex)}
                        className="h-4 w-4 rounded-full border border-white/25 transition hover:scale-110"
                        style={{ backgroundColor: preset.hex }}
                      />
                    ))}
                  </div>
                </div>
              )}

              <label className={labelCls}>
                Title
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Night Ferry Sessions"
                  className={inputCls}
                />
              </label>

              <div className="grid grid-cols-[1fr_80px] gap-2.5">
                <label className={labelCls}>
                  Artist
                  <input
                    type="text"
                    value={artist}
                    onChange={(e) => setArtist(e.target.value)}
                    placeholder="Sandbox Artist"
                    className={inputCls}
                  />
                </label>
                <label className={labelCls}>
                  Year
                  <input
                    type="number"
                    min={1900}
                    max={2100}
                    value={year}
                    onChange={(e) => setYear(e.target.value)}
                    className={`${inputCls} font-mono tabular-nums`}
                  />
                </label>
              </div>

              <div className="grid grid-cols-[1fr_104px] gap-2.5">
                <label className={labelCls}>
                  Franchise (Optional)
                  <input
                    type="text"
                    value={seriesName}
                    onChange={(e) => setSeriesName(e.target.value)}
                    placeholder="e.g. Compact Archive"
                    className={inputCls}
                  />
                </label>
                <label className={labelCls}>
                  Type
                  <select
                    value={seriesMediaType}
                    onChange={(e) => setSeriesMediaType(e.target.value as SeriesMediaType)}
                    className={inputCls}
                  >
                    <option value="other">Other</option>
                    <option value="game">Game</option>
                    <option value="anime">Anime</option>
                    <option value="movie">Movie</option>
                    <option value="tv">TV</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className={labelCls}>
                  Edition # (Optional)
                  <input
                    type="text"
                    value={editionNumber}
                    onChange={(e) => setEditionNumber(e.target.value)}
                    placeholder="e.g. 042"
                    className={`${inputCls} font-mono tabular-nums`}
                  />
                </label>
                <label className={labelCls}>
                  Edition Total
                  <input
                    type="number"
                    min={1}
                    value={editionTotal}
                    onChange={(e) => setEditionTotal(e.target.value)}
                    placeholder="e.g. 500"
                    className={`${inputCls} font-mono tabular-nums`}
                  />
                </label>
              </div>

              <div className="space-y-2 rounded-[3px] border border-[rgba(242,236,225,0.12)] bg-[#1d1915] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className={labelCls}>Cover Style</span>
                  <div className="flex items-center gap-1.5">
                    {customCoverDataUrl && (
                      <button
                        type="button"
                        onClick={() => setCustomCoverDataUrl(null)}
                        className="font-mono text-[9.5px] uppercase text-[#d98276] hover:underline"
                      >
                        Clear Upload
                      </button>
                    )}
                    <input
                      ref={coverInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleUploadCover(file);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => coverInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-[2px] border border-[rgba(242,236,225,0.18)] px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#f2ece1] hover:border-[#d6a054]"
                    >
                      <ImagePlus className="h-3 w-3" />
                      Upload Cover
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {SANDBOX_COVER_STYLES.map((styleOpt) => (
                    <button
                      key={styleOpt.id}
                      type="button"
                      onClick={() => {
                        setCustomCoverDataUrl(null);
                        setCoverStyle(styleOpt.id);
                      }}
                      className={`flex items-center gap-1.5 rounded-[2px] border px-2 py-1 text-left font-mono text-[9.5px] transition ${
                        !customCoverDataUrl && coverStyle === styleOpt.id
                          ? "border-[#d6a054] bg-[#d6a054]/15 text-[#f2ece1]"
                          : "border-[rgba(242,236,225,0.12)] bg-[#14110e] text-[#a39686] hover:text-[#f2ece1]"
                      }`}
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/20"
                        style={{ backgroundColor: styleOpt.swatch }}
                      />
                      <span className="truncate">{styleOpt.label}</span>
                    </button>
                  ))}
                </div>
                {uploadError && <p className="text-[11px] text-[#d98276]">{uploadError}</p>}
              </div>

              <button
                type="submit"
                className="flex w-full items-center justify-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.07em] text-[#161310] transition hover:bg-[#e0ae66]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add to Shelf
              </button>
            </form>
          )}

          {tab === "clone" && (
            <div className="space-y-3" role="tabpanel" aria-label="Clone Real">
              <p className="text-xs leading-relaxed text-[#a39686]">
                Clone a real release into another format using a read-only lookup. Keeps artwork,
                metadata, and audio previews while leaving the database untouched.
              </p>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#796d5e]" />
                <input
                  type="text"
                  aria-label="Search real releases"
                  value={cloneQuery}
                  onChange={(e) => setCloneQuery(e.target.value)}
                  placeholder="Search collection to clone..."
                  className="w-full rounded-[2px] border border-[rgba(242,236,225,0.16)] bg-[#14110e] py-2 pl-8 pr-3 text-xs text-[#f2ece1] placeholder:text-[#796d5e] focus:border-[#d6a054] focus:outline-none"
                />
              </div>

              <div className="max-h-[190px] space-y-1 overflow-y-auto rounded-[3px] border border-[rgba(242,236,225,0.12)] bg-[#14110e] p-1.5">
                {filteredRealItems.length === 0 ? (
                  <p className="px-2 py-4 text-center text-xs text-[#796d5e]">
                    No matching real releases found.
                  </p>
                ) : (
                  filteredRealItems.map((item) => {
                    const selected = selectedRealId === item.release_id;
                    return (
                      <button
                        key={item.release_id}
                        type="button"
                        onClick={() => setSelectedRealId(item.release_id)}
                        className={`flex w-full items-center gap-2.5 rounded-[2px] px-2 py-1.5 text-left transition ${
                          selected
                            ? "bg-[#d6a054]/20 ring-1 ring-[#d6a054]"
                            : "hover:bg-[#1d1915]"
                        }`}
                      >
                        <div className="h-8 w-8 shrink-0 overflow-hidden rounded-[2px] bg-[#241f1a]">
                          {item.thumb || item.cover_image ? (
                            <img
                              src={item.thumb || item.cover_image || ""}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[#796d5e]">
                              <Disc3 className="h-4 w-4" />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-[#f2ece1]">
                            {item.title}
                          </div>
                          <div className="truncate font-mono text-[9.5px] text-[#a39686]">
                            {extractCleanArtists(item.artists).join(", ") || "Unknown"}
                            {item.year ? ` · ${item.year}` : ""}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className={labelCls}>
                    Target Formats · {cloneFormats.length} selected
                  </span>
                  <div className="flex items-center gap-2 font-mono text-[9.5px] uppercase tracking-[0.05em]">
                    <button
                      type="button"
                      onClick={() =>
                        setCloneFormats(SANDBOX_CLONE_FORMATS.map((fmt) => fmt.id))
                      }
                      className="text-[#d6a054] hover:underline"
                    >
                      Select all
                    </button>
                    <span className="text-[#5e5448]">·</span>
                    <button
                      type="button"
                      onClick={() => setCloneFormats([])}
                      className="text-[#a39686] hover:text-[#f2ece1]"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                  {SANDBOX_CLONE_FORMATS.map((fmt) => {
                    const selected = cloneFormats.includes(fmt.id);
                    return (
                      <button
                        key={fmt.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => handleToggleCloneFormat(fmt.id)}
                        className={`rounded-[2px] border px-2 py-1.5 font-mono text-[10px] transition ${
                          selected
                            ? "border-[#d6a054] bg-[#d6a054]/20 font-semibold text-[#f2ece1]"
                            : "border-[rgba(242,236,225,0.14)] bg-[#1d1915] text-[#a39686] hover:text-[#f2ece1]"
                        }`}
                      >
                        {fmt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className={labelCls}>
                Disc count
                <select
                  aria-label="Clone disc count"
                  value={cloneDiscCount}
                  onChange={(e) => setCloneDiscCount(e.target.value)}
                  className={inputCls}
                >
                  <option value="mirror">
                    {selectedRealItem
                      ? `Mirror source (${selectedSourceDiscCount} ${selectedSourceDiscCount === 1 ? "disc" : "discs"})`
                      : "Mirror source"}
                  </option>
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={String(n)}>
                      {n} {n === 1 ? "disc" : "discs"}
                    </option>
                  ))}
                </select>
              </label>

              <label className={labelCls}>
                Custom Title Override (Optional)
                <input
                  type="text"
                  value={cloneTitle}
                  onChange={(e) => setCloneTitle(e.target.value)}
                  placeholder="Defaults to Title (Target Format)"
                  className={inputCls}
                />
              </label>

              {cloneError && (
                <div className="rounded-[2px] border border-[#d98276]/45 bg-[#d98276]/10 px-3 py-2 text-xs text-[#f0b4ab]">
                  {cloneError}
                </div>
              )}

              <button
                type="button"
                disabled={selectedRealId === null || cloneFormats.length === 0 || cloning}
                onClick={() => void handleCloneReal()}
                className="flex w-full items-center justify-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.07em] text-[#161310] transition hover:bg-[#e0ae66] disabled:opacity-45"
              >
                {cloning ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Cloning...
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    {cloneFormats.length > 1
                      ? `Clone ${cloneFormats.length} Formats to Shelf`
                      : "Clone to Shelf"}
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {/* Footer: Active Sandbox Items */}
        <div className="shrink-0 border-t border-[rgba(242,236,225,0.14)] bg-[#14110e]">
          <button
            type="button"
            onClick={() => setActiveListOpen((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-2.5 text-left font-mono text-[10px] uppercase tracking-[0.08em] text-[#cfc4b2] hover:text-[#f2ece1]"
          >
            <span>Active Sandbox Items ({activeItems.length})</span>
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${activeListOpen ? "rotate-180" : ""}`}
            />
          </button>
          {activeListOpen && (
            <div className="max-h-[168px] space-y-1 overflow-y-auto px-3 pb-3">
              {activeItems.length === 0 ? (
                <p className="px-1 py-2 text-xs text-[#796d5e]">
                  No mock items yet. Enable a preset pack, add a custom release, or clone one above.
                </p>
              ) : (
                activeItems.map((item) => (
                  <div
                    key={item.release_id}
                    className="flex items-center gap-2 rounded-[2px] border border-[rgba(242,236,225,0.1)] bg-[#1d1915] px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-[#f2ece1]">{item.title}</div>
                      <div className="flex items-center gap-1.5 font-mono text-[9.5px] text-[#a39686]">
                        <span className="text-[#d6a054]">{item.sandbox_label || item.sandbox_source}</span>
                        <span>·</span>
                        <span className="tabular-nums">#{item.release_id}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenItem(item.release_id)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[rgba(242,236,225,0.16)] px-1.5 py-1 font-mono text-[9.5px] uppercase text-[#cfc4b2] hover:border-[#d6a054] hover:text-[#f2ece1]"
                    >
                      <ExternalLink className="h-2.5 w-2.5" />
                      Open
                    </button>
                    {item.sandbox_source === "preset" && item.sandbox_preset ? (
                      <button
                        type="button"
                        title="Toggle pack off"
                        aria-label={`Disable preset pack for ${item.title}`}
                        onClick={() => onTogglePreset(item.sandbox_preset!)}
                        className="rounded-[2px] border border-[rgba(242,236,225,0.12)] px-1.5 py-1 font-mono text-[9px] uppercase text-[#a39686] hover:border-[#d98276]/50 hover:text-[#d98276]"
                      >
                        Pack
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Remove ${item.title}`}
                        onClick={() => onRemoveItem(item.release_id)}
                        className="rounded-[2px] border border-[rgba(242,236,225,0.12)] p-1 text-[#a39686] hover:border-[#d98276]/50 hover:text-[#d98276]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
