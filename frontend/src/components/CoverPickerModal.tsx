import {
  BookOpen,
  Check,
  ChevronRight,
  ExternalLink,
  Globe,
  Link2,
  Loader2,
  RotateCcw,
  RotateCw,
  Search,
  Sparkles,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import {
  type GatefoldPanelCount,
  inferAspectRatioFromUrl,
  TRIFOLD_ASPECT_THRESHOLD,
} from "../lib/gatefold";
import type {
  CoverCandidate,
  CoverCandidatesResponse,
  InnerSleeve,
  MediaAiTarget,
  MediaArtTargetStatus,
  ReleaseSummary,
} from "../types";
import { ArtworkZoom } from "./ArtworkZoom";
import { CoverArt } from "./CoverArt";
import { DiscogsArtworkPicker } from "./DiscogsArtworkPicker";
import { OverlayModal } from "./OverlayPrimitives";
import { StudioFloatingPanel } from "./StudioFloatingPanel";

interface GatefoldProps {
  onGatefoldChange?: (
    url: string | null,
    rightUrl: string | null,
    automatic?: boolean,
    centerUrl?: string | null,
    panelCount?: GatefoldPanelCount,
  ) => void;
  gatefoldImage?: string | null;
  gatefoldCenterImage?: string | null;
  gatefoldRightImage?: string | null;
  gatefoldPanels?: GatefoldPanelCount;
  /** The gatefold interior was matched automatically rather than picked. */
  gatefoldAutomatic?: boolean;
  /** AI model ID when the release has AI-matched media art. */
  gatefoldAiModel?: string | null;
}

export interface CoverPickerBodyProps extends GatefoldProps {
  release: ReleaseSummary;
  innerSleeveEditor?: ReactNode;
  onInnerSleevesRefresh?: (sleeves: InnerSleeve[]) => void;
  onUpdated: () => void;
  onClose?: () => void;
  /** With this, the picker also selects the Discogs photo shown when the cover is flipped over. */
  onBackCoverChange?: (url: string | null) => void;
  backCoverImage?: string | null;
  /** The back cover was found automatically rather than picked. */
  backCoverAutomatic?: boolean;
  /** Tighter spacing and 2-column grid for inline drawer rendering. */
  embedded?: boolean;
  initialSubTab?: "front" | "back" | "gatefold" | "inner";
  mediaArtTargets?: Partial<Record<MediaAiTarget, MediaArtTargetStatus>> | null;
  onOpenAiScan?: (targets: MediaAiTarget[]) => void;
}

interface CoverPickerModalProps extends GatefoldProps {
  open: boolean;
  release: ReleaseSummary | null;
  onUpdated: () => void;
  onClose: () => void;
  /** With this, the modal also picks the Discogs photo shown when the cover is flipped over. */
  onBackCoverChange?: (url: string | null) => void;
  backCoverImage?: string | null;
  /** The back cover was found by its barcode rather than picked. */
  backCoverAutomatic?: boolean;
}

function sourceLabel(source: string, storefront?: string | null): string {
  if (source === "itunes") return storefront ? `iTunes ${storefront}` : "iTunes";
  if (source === "deezer") return "Deezer";
  if (source === "musicbrainz" || source === "cover_art_archive") return "Cover Art Archive";
  if (source === "shopify") return storefront || "Vinyl Store";
  if (source === "discogs_master") return storefront === "SIBLING" ? "Discogs Sibling" : "Discogs Master";
  if (source === "custom_url") return "Custom URL";
  if (source === "custom_upload") return "Local Upload";
  return "Discogs";
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function issueLabel(issue: string, w: number | null, h: number | null): string {
  if (issue === "no_cover") return "Missing cover";
  if (issue === "non_square") return w && h ? `Non-square ${w}×${h}` : "Non-square";
  if (issue === "low_res") return w && h ? `Low res ${w}×${h}` : "Low res";
  return issue;
}

type GatefoldLayoutMode = "spread" | "two" | "three";
type TriPanelSlot = "left" | "center" | "right";

function GatefoldPhotos({
  releaseId,
  image,
  centerImage,
  rightImage,
  panelCount = 2,
  embedded,
  disabled,
  zIndexClass,
  pickerOpen,
  onPickerOpenChange,
  onZoom,
  onSave,
}: {
  releaseId: number;
  image: string | null;
  centerImage: string | null;
  rightImage: string | null;
  panelCount?: GatefoldPanelCount;
  embedded: boolean;
  disabled: boolean;
  zIndexClass: string;
  pickerOpen?: boolean;
  onPickerOpenChange?: (open: boolean) => void;
  onZoom?: (url: string, label: string) => void;
  onSave: (
    url: string,
    rightUrl?: string,
    centerUrl?: string,
    panelCount?: GatefoldPanelCount,
  ) => void;
}) {
  const savedIsTri = Boolean(centerImage && rightImage);
  const savedIsTwo = Boolean(rightImage && !centerImage);
  const savedSpreadPanels: GatefoldPanelCount = !rightImage && panelCount === 3 ? 3 : 2;

  const [mode, setMode] = useState<GatefoldLayoutMode>(
    savedIsTri ? "three" : savedIsTwo ? "two" : "spread",
  );
  const [spreadPanels, setSpreadPanels] = useState<GatefoldPanelCount>(savedSpreadPanels);
  const [detectedPanoramic, setDetectedPanoramic] = useState(false);

  const [side, setSide] = useState<"left" | "right">("left");
  const [panels, setPanels] = useState({
    left: savedIsTwo ? image : null,
    right: savedIsTwo ? rightImage : null,
  });

  const [triSide, setTriSide] = useState<TriPanelSlot>("left");
  const [triPanels, setTriPanels] = useState<{
    left: string | null;
    center: string | null;
    right: string | null;
  }>({
    left: savedIsTri ? image : null,
    center: savedIsTri ? centerImage : null,
    right: savedIsTri ? rightImage : null,
  });

  const { left, right } = panels;
  const twoComplete = Boolean(left && right && left !== right);
  const twoUnchanged = savedIsTwo && left === image && right === rightImage;

  const { left: triLeft, center: triCenter, right: triRight } = triPanels;
  const triFilledUrls = [triLeft, triCenter, triRight].filter((u): u is string => Boolean(u));
  const triHasDuplicates = new Set(triFilledUrls).size !== triFilledUrls.length;
  const triComplete = Boolean(triLeft && triCenter && triRight && !triHasDuplicates);
  const triUnchanged =
    savedIsTri && triLeft === image && triCenter === centerImage && triRight === rightImage;

  const spreadHasExisting = Boolean(image && !rightImage);
  const spreadFoldChanged = spreadHasExisting && spreadPanels !== savedSpreadPanels;

  const slotLabel =
    mode === "two"
      ? side === "left"
        ? "Gatefold Left Panel"
        : "Gatefold Right Panel"
      : mode === "three"
        ? triSide === "left"
          ? "Trifold Left Panel"
          : triSide === "center"
            ? "Trifold Center Panel"
            : "Trifold Right Panel"
        : spreadPanels === 3
          ? "Trifold Interior"
          : "Gatefold Interior";

  const selectedPhoto =
    mode === "two"
      ? panels[side]
      : mode === "three"
        ? triPanels[triSide]
        : rightImage
          ? null
          : image;

  return (
    <>
      <div className="flex gap-1 rounded-[2px] bg-canvas-deep p-1" role="group" aria-label="Gatefold layout">
        {(
          [
            { id: "spread", label: "Full spread" },
            { id: "two", label: "2 panels" },
            { id: "three", label: "3 panels" },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            disabled={disabled}
            aria-pressed={mode === opt.id}
            onClick={() => setMode(opt.id)}
            className="flex-1 rounded-[2px] px-2 py-1.5 text-xs text-muted hover:text-ink aria-pressed:bg-surface-elevated aria-pressed:text-accent"
          >
            {opt.label}
          </button>
        ))}
      </div>

      {mode === "two" ? (
        <>
          <div className="mx-auto grid max-w-72 grid-cols-2">
            {(["left", "right"] as const).map((panel) => (
              <button
                key={panel}
                type="button"
                aria-pressed={side === panel}
                disabled={disabled}
                onClick={() => setSide(panel)}
                className="rounded-[2px] border border-ink/15 bg-canvas-deep pt-2 text-xs text-muted hover:border-accent/60 aria-pressed:border-accent aria-pressed:text-accent"
              >
                {panel === "left" ? "Left panel" : "Right panel"}
                {panels[panel] ? (
                  <img
                    src={panels[panel]}
                    alt=""
                    referrerPolicy="no-referrer"
                    className={`mt-2 aspect-square w-full object-contain ${panel === "left" ? "object-right" : "object-left"}`}
                  />
                ) : (
                  <span aria-hidden="true" className="mt-2 grid aspect-square place-items-center text-xl">+</span>
                )}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={disabled || !twoComplete}
              onClick={() => setPanels({ left: right, right: left })}
              className="text-xs text-accent hover:text-ink disabled:opacity-50"
            >
              Swap sides
            </button>
            <button
              type="button"
              disabled={disabled || !twoComplete || twoUnchanged}
              onClick={() => twoComplete && left && right && onSave(left, right)}
              className="rounded-[2px] bg-accent px-3 py-2 text-xs font-semibold text-canvas disabled:opacity-50"
            >
              Save gatefold
            </button>
          </div>
          <p aria-live="polite" className="text-xs text-muted">
            {twoComplete
              ? `Choose another photo to replace the ${side} panel.`
              : left && left === right
                ? "Choose a different photo for each panel."
                : `Choose a photo for the ${side} panel.`}
          </p>
        </>
      ) : mode === "three" ? (
        <>
          <div className="mx-auto grid max-w-96 grid-cols-3">
            {(
              [
                { id: "left", label: "Left panel", pos: "object-right" },
                { id: "center", label: "Center panel", pos: "object-center" },
                { id: "right", label: "Right panel", pos: "object-left" },
              ] as const
            ).map((panel) => (
              <button
                key={panel.id}
                type="button"
                aria-pressed={triSide === panel.id}
                disabled={disabled}
                onClick={() => setTriSide(panel.id)}
                className="rounded-[2px] border border-ink/15 bg-canvas-deep pt-2 text-xs text-muted hover:border-accent/60 aria-pressed:border-accent aria-pressed:text-accent"
              >
                {panel.label}
                {triPanels[panel.id] ? (
                  <img
                    src={triPanels[panel.id]!}
                    alt=""
                    referrerPolicy="no-referrer"
                    className={`mt-2 aspect-square w-full object-contain ${panel.pos}`}
                  />
                ) : (
                  <span aria-hidden="true" className="mt-2 grid aspect-square place-items-center text-xl">+</span>
                )}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Swap left and center panels"
                disabled={disabled || (!triLeft && !triCenter) || triLeft === triCenter}
                onClick={() =>
                  setTriPanels((cur) => ({ ...cur, left: cur.center, center: cur.left }))
                }
                className="rounded-[2px] border border-ink/15 px-2 py-1 text-[11px] text-accent hover:border-accent/60 hover:text-ink disabled:opacity-50"
              >
                L ↔ C
              </button>
              <button
                type="button"
                aria-label="Swap center and right panels"
                disabled={disabled || (!triCenter && !triRight) || triCenter === triRight}
                onClick={() =>
                  setTriPanels((cur) => ({ ...cur, center: cur.right, right: cur.center }))
                }
                className="rounded-[2px] border border-ink/15 px-2 py-1 text-[11px] text-accent hover:border-accent/60 hover:text-ink disabled:opacity-50"
              >
                C ↔ R
              </button>
            </div>
            <button
              type="button"
              disabled={disabled || !triComplete || triUnchanged}
              onClick={() =>
                triComplete && triLeft && triCenter && triRight && onSave(triLeft, triRight, triCenter, 3)
              }
              className="rounded-[2px] bg-accent px-3 py-2 text-xs font-semibold text-canvas disabled:opacity-50"
            >
              Save trifold
            </button>
          </div>
          <p aria-live="polite" className="text-xs text-muted">
            {triHasDuplicates
              ? "Choose a different photo for each panel."
              : triComplete
                ? `Choose another photo to replace the ${triSide} panel.`
                : `Choose a photo for the ${triSide} panel.`}
          </p>
        </>
      ) : (
        <>
          <p className="text-[11px] text-dim">
            Choose one photo of the full inside spread. Open it with the{" "}
            {spreadPanels === 3 ? "Trifold" : "Gatefold"} button below the album art.
          </p>
          {spreadHasExisting && image && (
            <div
              className={
                embedded
                  ? "relative overflow-hidden rounded-[2px] border border-ink/[0.1] bg-canvas-deep p-2.5"
                  : "relative inline-block overflow-hidden"
              }
            >
              <img
                src={image}
                alt={spreadPanels === 3 ? "Current trifold interior" : "Current gatefold interior"}
                referrerPolicy="no-referrer"
                onLoad={(e) => {
                  const { naturalWidth, naturalHeight } = e.currentTarget;
                  if (naturalWidth > 0 && naturalHeight > 0) {
                    setDetectedPanoramic(naturalWidth / naturalHeight >= TRIFOLD_ASPECT_THRESHOLD);
                  }
                }}
                className={embedded ? "max-h-36 w-full object-contain" : "h-20 max-w-full object-contain"}
              />
              {spreadPanels === 3 ? (
                <>
                  <span
                    aria-hidden="true"
                    data-testid="spread-crease-guide"
                    className="pointer-events-none absolute inset-y-2 left-1/3 w-px bg-ink/30"
                  />
                  <span
                    aria-hidden="true"
                    data-testid="spread-crease-guide"
                    className="pointer-events-none absolute inset-y-2 left-2/3 w-px bg-ink/30"
                  />
                </>
              ) : (
                <span
                  aria-hidden="true"
                  data-testid="spread-crease-guide"
                  className="pointer-events-none absolute inset-y-2 left-1/2 w-px bg-ink/30"
                />
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.14] bg-canvas-deep p-0.5"
              role="group"
              aria-label="Spread fold panels"
            >
              {([2, 3] as const).map((count) => (
                <button
                  key={count}
                  type="button"
                  disabled={disabled}
                  aria-pressed={spreadPanels === count}
                  onClick={() => setSpreadPanels(count)}
                  className="rounded-[2px] px-2 py-0.5 font-mono text-[10px] text-muted hover:text-ink aria-pressed:bg-surface-elevated aria-pressed:text-accent"
                >
                  {count}-panel
                </button>
              ))}
            </div>
            {spreadFoldChanged && image && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSave(image, undefined, undefined, spreadPanels)}
                className="rounded-[2px] bg-accent px-2.5 py-1 text-[11px] font-semibold text-canvas disabled:opacity-50"
              >
                Save {spreadPanels}-panel
              </button>
            )}
          </div>
          {detectedPanoramic && spreadPanels === 2 && (
            <p className="text-[11px] text-accent">
              Panoramic spread detected — switch to 3-panel for trifold folding.
            </p>
          )}
        </>
      )}

      <DiscogsArtworkPicker
        key={mode}
        presentation="floating"
        slotLabel={slotLabel}
        requireConfirm={mode === "spread"}
        open={pickerOpen}
        onOpenChange={onPickerOpenChange}
        zIndexClass={zIndexClass}
        releaseId={releaseId}
        disabled={disabled}
        selected={selectedPhoto}
        browseLabel="Choose gatefold from Discogs"
        onSelect={(url) => {
          if (mode === "spread") {
            const urlAspect = inferAspectRatioFromUrl(url);
            const resolvedPanels: GatefoldPanelCount =
              urlAspect !== null
                ? urlAspect >= TRIFOLD_ASPECT_THRESHOLD
                  ? 3
                  : 2
                : spreadPanels;
            setSpreadPanels(resolvedPanels);
            onSave(url, undefined, undefined, resolvedPanels);
            return;
          }
          if (mode === "two") {
            setPanels({ ...panels, [side]: url });
            if (side === "left" && !right) setSide("right");
            if (side === "right" && !left) setSide("left");
            return;
          }
          const next = { ...triPanels, [triSide]: url };
          setTriPanels(next);
          if (triSide === "left") {
            if (!next.center) setTriSide("center");
            else if (!next.right) setTriSide("right");
          } else if (triSide === "center") {
            if (!next.right) setTriSide("right");
            else if (!next.left) setTriSide("left");
          } else if (!next.left) {
            setTriSide("left");
          } else if (!next.center) {
            setTriSide("center");
          }
        }}
        onZoom={onZoom}
      />
    </>
  );
}

type ActiveFloatingPanel =
  | "front-discogs"
  | "front-online"
  | "back-discogs"
  | "gatefold-discogs"
  | null;

export function CoverPickerBody({
  release,
  innerSleeveEditor,
  onInnerSleevesRefresh,
  onUpdated,
  onClose,
  onGatefoldChange,
  gatefoldImage = null,
  gatefoldCenterImage = null,
  gatefoldRightImage = null,
  gatefoldPanels = 2,
  gatefoldAutomatic = false,
  gatefoldAiModel = null,
  onBackCoverChange,
  backCoverImage = null,
  backCoverAutomatic = false,
  embedded = false,
  initialSubTab = "front",
  mediaArtTargets = null,
  onOpenAiScan,
}: CoverPickerBodyProps) {
  const showSleeveSubTabs = Boolean(embedded && (onBackCoverChange || onGatefoldChange));
  const defaultQuery = `${release.title} ${release.artists[0] ?? ""}`.trim();
  const [sleeveTab, setSleeveTab] = useState<"front" | "back" | "gatefold" | "inner">(
    initialSubTab,
  );
  const [data, setData] = useState<CoverCandidatesResponse | null>(null);
  const [query, setQuery] = useState(defaultQuery);
  const [customUrl, setCustomUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [activeFloatingPanel, setActiveFloatingPanel] = useState<ActiveFloatingPanel>(null);
  const [stagedCandidate, setStagedCandidate] = useState<CoverCandidate | null>(null);
  const [preview, setPreview] = useState<{ url: string; label: string; kind?: string } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef(0);
  const pickerZIndex = embedded ? "z-[46]" : "z-[60]";
  const zoom = (url: string, label: string, kind = "Discogs Photo") =>
    setPreview({ url, label, kind });
  const onlineOpen = activeFloatingPanel === "front-online";

  const setPanelOpen = useCallback((panel: Exclude<ActiveFloatingPanel, null>, next: boolean) => {
    setActiveFloatingPanel((cur) => {
      if (next) return panel;
      return cur === panel ? null : cur;
    });
  }, []);

  const loadCandidates = useCallback(async (releaseId: number, q?: string) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setOnlineError(null);
    setStagedCandidate(null);
    try {
      const res = await api.getCoverCandidates(releaseId, q);
      if (seq !== requestSeqRef.current) return;
      setData(res);
      setQuery((cur) => (q !== undefined ? q : res.query_used || cur));
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setOnlineError(err instanceof Error ? err.message : "Failed to load cover candidates");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    requestSeqRef.current += 1;
    setSleeveTab(initialSubTab);
    setData(null);
    setLoading(false);
    setQuery(defaultQuery);
    setCustomUrl("");
    setError(null);
    setOnlineError(null);
    setStagedCandidate(null);
    setActiveFloatingPanel(null);
  }, [release.release_id, initialSubTab, defaultQuery]);

  useEffect(() => {
    if (
      (sleeveTab === "back" && !onBackCoverChange) ||
      (sleeveTab === "gatefold" && !onGatefoldChange)
    ) {
      setSleeveTab("front");
    }
  }, [sleeveTab, onBackCoverChange, onGatefoldChange]);

  const handleSelectSleeveTab = (next: "front" | "back" | "gatefold" | "inner") => {
    setSleeveTab(next);
    setActiveFloatingPanel(null);
    setStagedCandidate(null);
  };

  const closeOnlinePanel = useCallback(() => {
    if (applying !== null) return;
    setStagedCandidate(null);
    setOnlineError(null);
    setPanelOpen("front-online", false);
  }, [applying, setPanelOpen]);

  const handleToggleOnlinePanel = () => {
    if (onlineOpen) {
      closeOnlinePanel();
      return;
    }
    setOnlineError(null);
    setStagedCandidate(null);
    setPanelOpen("front-online", true);
    if (data?.release_id !== release.release_id && !loading) {
      void loadCandidates(release.release_id);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    void loadCandidates(release.release_id, trimmed);
  };

  const handleApplyCandidate = async (
    cand: {
      source: CoverCandidate["source"] | "custom_url";
      source_url: string;
    },
    options?: { inOnlinePanel?: boolean },
  ): Promise<boolean> => {
    setApplying(cand.source_url);
    if (options?.inOnlinePanel) {
      setOnlineError(null);
    } else {
      setError(null);
    }
    try {
      const updated = await api.applyCover(release.release_id, {
        source: cand.source,
        source_url: cand.source_url,
      });
      setData((cur) =>
        cur
          ? {
              ...cur,
              current_source: updated?.source ?? cur.current_source,
              current_cover_url:
                updated && "cover_image" in updated ? updated.cover_image : cur.current_cover_url,
              audit: updated?.audit ?? cur.audit,
            }
          : cur,
      );
      onUpdated();
      if (onClose) {
        onClose();
      }
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to apply cover";
      if (options?.inOnlinePanel) {
        setOnlineError(msg);
      } else {
        setError(msg);
      }
      return false;
    } finally {
      setApplying(null);
    }
  };

  const handleApplyStagedOnline = async () => {
    if (!stagedCandidate || applying !== null) return;
    const ok = await handleApplyCandidate(stagedCandidate, { inOnlinePanel: true });
    if (ok) {
      setStagedCandidate(null);
      setPanelOpen("front-online", false);
    }
  };

  const handleApplyCustomUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customUrl.trim();
    if (!cleaned) return;
    await handleApplyCandidate({ source: "custom_url", source_url: cleaned });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setError("Image exceeds maximum allowed size (10 MB).");
      return;
    }
    setApplying("custom_upload");
    setError(null);
    try {
      const imageDataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") {
            resolve(reader.result);
          } else {
            reject(new Error("Could not read image file"));
          }
        };
        reader.onerror = () => reject(new Error("Could not read image file"));
        reader.readAsDataURL(file);
      });
      const updated = await api.uploadCover(release.release_id, {
        image_data_url: imageDataUrl,
        filename: file.name,
      });
      setData((cur) =>
        cur
          ? {
              ...cur,
              current_source: updated?.source ?? cur.current_source,
              current_cover_url:
                updated && "cover_image" in updated ? updated.cover_image : cur.current_cover_url,
              audit: updated?.audit ?? cur.audit,
            }
          : cur,
      );
      onUpdated();
      if (onClose) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload cover image");
    } finally {
      setApplying(null);
    }
  };

  const handleReset = async () => {
    setApplying("reset");
    setError(null);
    try {
      const updated = await api.resetCover(release.release_id);
      setData((cur) =>
        cur
          ? {
              ...cur,
              current_source: updated?.source ?? cur.current_source,
              current_cover_url:
                updated && "cover_image" in updated ? updated.cover_image : cur.current_cover_url,
              audit: updated?.audit ?? cur.audit,
            }
          : cur,
      );
      onUpdated();
      if (onClose) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset cover");
    } finally {
      setApplying(null);
    }
  };

  const saveSleevePhoto = async (
    kind: "back" | "gatefold",
    url: string | null,
    rightUrl?: string,
    centerUrl?: string,
    panelCount?: GatefoldPanelCount,
  ) => {
    setApplying(url ?? `${kind}-reset`);
    setError(null);
    try {
      if (kind === "gatefold") {
        const isTrifoldSave = Boolean(centerUrl) || panelCount === 3;
        const res = isTrifoldSave
          ? await api.setGatefold(release.release_id, url, rightUrl, {
              ...(centerUrl ? { centerImageUrl: centerUrl } : {}),
              panelCount: 3,
            })
          : await api.setGatefold(release.release_id, url, rightUrl);
        if (res.inner_sleeves) onInnerSleevesRefresh?.(res.inner_sleeves);
        const hasTrifoldFields =
          res.gatefold_center_image !== undefined || res.gatefold_panels !== undefined;
        if (hasTrifoldFields) {
          onGatefoldChange?.(
            res.gatefold_image,
            res.gatefold_right_image ?? null,
            res.gatefold_automatic,
            res.gatefold_center_image ?? null,
            res.gatefold_panels ?? (res.gatefold_center_image ? 3 : 2),
          );
        } else if (res.gatefold_automatic !== undefined) {
          onGatefoldChange?.(res.gatefold_image, res.gatefold_right_image ?? null, res.gatefold_automatic);
        } else {
          onGatefoldChange?.(res.gatefold_image, res.gatefold_right_image ?? null);
        }
      } else {
        const res = await api.setBackCover(release.release_id, url);
        if (res.inner_sleeves) onInnerSleevesRefresh?.(res.inner_sleeves);
        onBackCoverChange?.(res.back_cover_image);
      }
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save sleeve photo");
    } finally {
      setApplying(null);
    }
  };

  const audit = data?.audit ?? release.cover_audit ?? null;
  const currentSource = data?.current_source ?? release.cover_source ?? "discogs";
  const currentCoverUrl = data?.current_cover_url ?? release.cover_image;
  const isOverridden = currentSource !== "discogs";
  const effectiveSleeveTab = !showSleeveSubTabs || (sleeveTab === "inner" && !innerSleeveEditor)
    ? "front"
    : sleeveTab === "back" && !onBackCoverChange
      ? "front"
      : sleeveTab === "gatefold" && !onGatefoldChange
        ? "front"
        : sleeveTab;

  const googleImagesHref = `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(
    `${query.trim() || defaultQuery} vinyl`,
  )}`;
  const activeCandidatesData = data?.release_id === release.release_id ? data : null;

  const frontCoverSections = (
    <>
      {/* Current cover + audit summary */}
      <div className="flex flex-col gap-4 border-b border-ink/[0.1] pb-5 sm:flex-row sm:items-center">
        <CoverArt
          src={currentCoverUrl}
          title={release.title}
          className="h-24 w-24 shrink-0 rounded-[1.5px] ring-1 ring-ink/10"
        />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.04em]">
            <span className="rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2 py-0.5 text-ink/90">
              Active: {sourceLabel(currentSource)}
            </span>
            {audit?.issues.map((issue) => (
              <span
                key={issue}
                className="rounded-[2px] border border-accent/40 bg-accent/10 px-2 py-0.5 text-accent"
              >
                {issueLabel(issue, audit.discogs_width, audit.discogs_height)}
              </span>
            ))}
            {audit?.likely_vinyl_exclusive && (
              <span
                title={audit.vinyl_exclusive_reasons.join(" · ")}
                className="rounded-[2px] border border-[#89b4c4]/40 bg-[#89b4c4]/10 px-2 py-0.5 text-[#89b4c4]"
              >
                Vinyl-exclusive clue
              </span>
            )}
          </div>
          {audit?.likely_vinyl_exclusive && (
            <p className="text-[11px] text-muted">
              Check artwork carefully before replacing:{" "}
              {audit.vinyl_exclusive_reasons.join(", ")}.
            </p>
          )}
          {isOverridden && (
            <button
              type="button"
              disabled={applying !== null}
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 text-xs text-muted transition hover:border-loss/50 hover:text-loss disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" />
              {applying === "reset" ? "Resetting..." : "Reset to Discogs"}
            </button>
          )}
        </div>
      </div>

      {/* Custom URL & Local Upload */}
      <form
        onSubmit={handleApplyCustomUrl}
        className="space-y-2 border-b border-ink/[0.1] pb-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs font-medium text-ink">
            <Link2 className="h-3.5 w-3.5 text-[#89b4c4]" />
            Paste Custom Image URL
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              aria-label="Upload cover image"
              onChange={handleFileChange}
            />
            <button
              type="button"
              disabled={applying !== null}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent transition hover:bg-accent/20 disabled:opacity-40"
            >
              <Upload className="h-2.5 w-2.5" />
              {applying === "custom_upload" ? "Uploading..." : "Upload Image"}
            </button>
            <a
              href={googleImagesHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-2 py-0.5 text-[11px] text-muted transition hover:border-accent/50 hover:text-accent"
            >
              Google Images <ExternalLink className="h-2.5 w-2.5" />
            </a>
          </div>
        </div>
        <p className="text-[11px] text-dim">
          Auto-upgrades eBay, Shopify, Amazon &amp; Spotify thumbnails to HD.
        </p>
        <div className="flex gap-2">
          <input
            type="url"
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="https://... (JPG, PNG, WebP)"
            className="min-w-0 flex-1 rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-1.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            disabled={applying !== null || !customUrl.trim()}
            className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[#89b4c4]/45 bg-[#89b4c4]/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.04em] text-[#89b4c4] transition hover:bg-[#89b4c4]/20 disabled:opacity-40"
          >
            <Check className="h-3.5 w-3.5" />
            {applying === customUrl.trim() ? "Downloading..." : "Apply URL"}
          </button>
        </div>
      </form>

      {/* Floating picker triggers: Discogs pressing photos & online cover search */}
      <div className="space-y-2.5">
        <button
          type="button"
          data-testid="front-cover-online-trigger"
          aria-expanded={onlineOpen}
          aria-haspopup="dialog"
          disabled={applying !== null}
          onClick={handleToggleOnlinePanel}
          className="inline-flex w-full items-center justify-between gap-2.5 rounded-[2px] border border-accent/45 bg-[#15120f] px-3 py-2 text-left font-mono text-[10px] font-medium uppercase tracking-[0.07em] text-[#e6c38d] transition hover:border-accent hover:bg-accent/15 hover:text-[#f2ece1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="flex min-w-0 items-center gap-2">
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
            ) : (
              <Search className="h-3.5 w-3.5 shrink-0 text-accent" />
            )}
            <span className="truncate">Find Front Cover Online</span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-[#a39686]">
            {activeCandidatesData && !loading && (
              <span className="rounded-[2px] border border-ink/20 bg-canvas-deep px-1.5 py-px font-mono text-[9px] text-accent tabular-nums">
                {activeCandidatesData.candidates.length}
              </span>
            )}
            <Globe className="h-3.5 w-3.5" />
            <ChevronRight className="h-3.5 w-3.5" />
          </span>
        </button>

        <DiscogsArtworkPicker
          key={release.release_id}
          presentation="floating"
          slotLabel="Front Cover"
          requireConfirm
          open={activeFloatingPanel === "front-discogs"}
          onOpenChange={(next) => setPanelOpen("front-discogs", next)}
          zIndexClass={pickerZIndex}
          releaseId={release.release_id}
          disabled={applying !== null}
          onSelect={(url) => handleApplyCandidate({ source: "custom_url", source_url: url })}
          onZoom={zoom}
        />
      </div>

      <StudioFloatingPanel
        open={onlineOpen}
        testId="front-cover-online-panel"
        ariaLabel="Find front cover online"
        zIndexClass={pickerZIndex}
        eyebrow="Front Cover · Online Search"
        title="Find Front Cover Online"
        subtitle="Search iTunes, Deezer, vinyl stores & Discogs Master, then click Apply Cover."
        canCloseOnEscape={applying === null}
        onClose={closeOnlinePanel}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span role="status" className="text-[11px] text-[#a39686]">
              {applying !== null && applying === stagedCandidate?.source_url
                ? "Applying cover…"
                : loading
                  ? "Searching covers…"
                  : stagedCandidate
                    ? `Ready: ${sourceLabel(stagedCandidate.source, stagedCandidate.storefront)}`
                    : "Select a cover to preview"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={applying !== null}
                onClick={closeOnlinePanel}
                className="rounded-[2px] border border-ink/20 px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.07em] text-[#f2ece1]/85 transition hover:border-ink/40 hover:text-[#f2ece1] disabled:opacity-45"
              >
                {stagedCandidate ? "Cancel" : "Done"}
              </button>
              <button
                type="button"
                disabled={applying !== null || !stagedCandidate}
                onClick={handleApplyStagedOnline}
                className="inline-flex items-center gap-1.5 rounded-[2px] bg-[#d6a054] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.07em] text-[#161310] transition hover:bg-[#e1ae64] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {applying !== null && applying === stagedCandidate?.source_url && (
                  <Loader2 className="h-3 w-3 animate-spin" />
                )}
                Apply Cover
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Search bar */}
          <form onSubmit={handleSearch} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
              <input
                type="text"
                aria-label="Search online front covers"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search iTunes, Deezer & vinyl stores..."
                className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep py-2 pl-9 pr-3 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="shrink-0 rounded-[2px] bg-accent px-4 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
            >
              {loading ? "Searching..." : "Search"}
            </button>
          </form>

          {onlineError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3 py-2 text-xs text-[#f0b4ab]"
            >
              <span className="min-w-0 flex-1">{onlineError}</span>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadCandidates(release.release_id, query.trim() || undefined)}
                className="shrink-0 rounded-[2px] border border-loss/45 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] text-[#f0b4ab] transition hover:border-loss hover:text-ink disabled:opacity-50"
              >
                Retry
              </button>
            </div>
          )}

          {stagedCandidate && (
            <div
              data-testid="online-cover-staged-preview"
              className="flex items-center gap-3 rounded-[2px] border border-[#d6a054]/50 bg-[#15120f] p-2.5"
            >
              <span className="block h-14 w-14 shrink-0 overflow-hidden rounded-[2px] border border-[#d6a054]/60 bg-canvas-deep">
                <CoverArt
                  src={stagedCandidate.preview_url}
                  title={stagedCandidate.title}
                  className="h-full w-full"
                />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#e6c38d]">
                  <span>{sourceLabel(stagedCandidate.source, stagedCandidate.storefront)}</span>
                  <span className="text-[#a39686]">·</span>
                  <span className="tabular-nums">{Math.round(stagedCandidate.score * 100)}%</span>
                  {stagedCandidate.width && stagedCandidate.height && (
                    <>
                      <span className="text-[#a39686]">·</span>
                      <span className="tabular-nums">
                        {stagedCandidate.width}×{stagedCandidate.height}
                      </span>
                    </>
                  )}
                </div>
                <div className="truncate font-serif text-[13px] text-[#f2ece1]">
                  {stagedCandidate.title}
                </div>
                <p className="mt-0.5 text-[11px] leading-snug text-[#a39686]">
                  Click Apply Cover below to update Front Cover.
                </p>
              </div>
              <button
                type="button"
                aria-label={`Zoom selected ${stagedCandidate.title}`}
                aria-haspopup="dialog"
                onClick={() =>
                  zoom(
                    stagedCandidate.source_url,
                    `${stagedCandidate.title} · ${sourceLabel(
                      stagedCandidate.source,
                      stagedCandidate.storefront,
                    )}`,
                    "Online Cover Candidate",
                  )
                }
                className="inline-flex h-8 w-8 shrink-0 cursor-zoom-in items-center justify-center rounded-[2px] border border-ink/20 bg-canvas-deep text-[#f2ece1] transition hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                <ZoomIn aria-hidden="true" size={14} />
              </button>
            </div>
          )}

          {/* Candidates grid */}
          <div>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.08em] text-dim">
              <div className="flex items-center gap-2">
                <span>Digital &amp; Master Candidates</span>
                {activeCandidatesData && (
                  <span className="rounded-[2px] border border-ink/15 bg-canvas-deep px-1.5 py-px text-[9.5px] text-[#a39686] tabular-nums">
                    {activeCandidatesData.candidates.length} found
                  </span>
                )}
              </div>
              <a
                href={googleImagesHref}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-[2px] border border-ink/[0.15] bg-canvas-deep px-2 py-0.5 font-sans text-[10.5px] normal-case tracking-normal text-muted transition hover:border-accent/50 hover:text-accent"
              >
                Google Images <ExternalLink className="h-2.5 w-2.5" />
              </a>
            </div>
            {loading ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 py-10 text-xs text-[#a39686]"
              >
                <Loader2 className="h-4 w-4 animate-spin text-[#d6a054]" />
                <span>Searching iTunes, Deezer, vinyl stores, and Discogs Master...</span>
              </div>
            ) : !activeCandidatesData || activeCandidatesData.candidates.length === 0 ? (
              <div className="rounded-[2px] border border-dashed border-ink/[0.18] px-4 py-10 text-center text-xs text-dim">
                No candidates found. Try refining the search query above, check Google Images, or
                upload an image / paste a direct URL in Front Cover.
              </div>
            ) : (
              <div
                data-testid="online-cover-grid"
                className={
                  embedded
                    ? "grid grid-cols-2 gap-2.5"
                    : "grid grid-cols-2 gap-2.5 sm:grid-cols-3"
                }
              >
                {activeCandidatesData.candidates.map((cand) => {
                  const isStaged = stagedCandidate?.source_url === cand.source_url;
                  const pct = Math.round(cand.score * 100);
                  return (
                    <div
                      key={cand.source_url}
                      className={`group relative flex flex-col overflow-hidden rounded-[2px] border p-2 transition ${
                        isStaged
                          ? "border-accent bg-accent/10 ring-2 ring-accent"
                          : "border-ink/[0.14] bg-canvas-deep hover:border-accent/60"
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`Select ${cand.title} (${sourceLabel(cand.source, cand.storefront)})`}
                        disabled={applying !== null}
                        aria-pressed={isStaged}
                        onClick={() =>
                          setStagedCandidate((cur) =>
                            cur?.source_url === cand.source_url ? null : cand,
                          )
                        }
                        className="flex flex-1 flex-col text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-60"
                      >
                        <div className="relative mb-2 aspect-square w-full overflow-hidden rounded-[1.5px] bg-canvas">
                          <CoverArt
                            src={cand.preview_url}
                            title={cand.title}
                            className="h-full w-full"
                          />
                          <span className="absolute left-1.5 top-1.5 rounded-[2px] bg-[#15120f]/90 px-1.5 py-0.5 font-mono text-[9px] font-medium text-ink">
                            {sourceLabel(cand.source, cand.storefront)}
                          </span>
                          <span
                            className={`absolute right-1.5 top-1.5 rounded-[2px] px-1.5 py-0.5 font-mono text-[9px] font-bold tabular-nums ${
                              pct >= 72 ? "bg-gain text-canvas" : "bg-[#241f1a]/95 text-ink"
                            }`}
                          >
                            {pct}%
                          </span>
                          {isStaged && (
                            <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 rounded-[2px] bg-[#d6a054] px-1.5 py-0.5 font-mono text-[8.5px] font-semibold uppercase tracking-[0.04em] text-[#161310]">
                              <Check className="h-2.5 w-2.5" />
                              Selected
                            </span>
                          )}
                        </div>
                        <div className="line-clamp-2 font-serif text-[12px] leading-snug text-ink transition group-hover:text-accent">
                          {cand.title}
                        </div>
                        <div className="mt-0.5 line-clamp-1 text-[10px] text-muted">
                          {cand.artist || "—"}
                        </div>
                        <div className="mt-auto flex items-center justify-between pt-1.5 pr-8 font-mono text-[10px] text-dim">
                          <span>
                            {cand.width && cand.height ? `${cand.width}×${cand.height}` : "HD"}
                          </span>
                          <span className="font-semibold uppercase tracking-[0.04em] text-accent">
                            {isStaged ? "Selected" : "Select"}
                          </span>
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Zoom ${cand.title}`}
                        aria-haspopup="dialog"
                        onClick={(e) => {
                          e.stopPropagation();
                          zoom(
                            cand.source_url,
                            `${cand.title} · ${sourceLabel(cand.source, cand.storefront)}`,
                            "Online Cover Candidate",
                          );
                        }}
                        className="absolute bottom-1.5 right-1.5 cursor-zoom-in rounded-full border border-ink/20 bg-canvas-deep p-1.5 text-muted transition hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <ZoomIn aria-hidden="true" size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </StudioFloatingPanel>
    </>
  );

  const backCoverSource = mediaArtTargets?.back_cover?.source;
  const backCoverIsAi =
    backCoverAutomatic && (backCoverSource === "ai" || (!backCoverSource && Boolean(gatefoldAiModel)));
  const backCoverModelShort = mediaArtTargets?.back_cover?.model_short_label ?? null;

  const backCoverSection = onBackCoverChange && (
    <div
      data-testid="back-cover-picker"
      className={
        showSleeveSubTabs ? "space-y-3" : "space-y-2 border-y border-ink/[0.1] py-5"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-ink">
          <RotateCw className="h-3.5 w-3.5 text-accent" />
          Back Cover
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenAiScan && (
            <button
              type="button"
              data-testid="sleeve-back-find-ai-btn"
              onClick={() => onOpenAiScan(["back_cover"])}
              className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-accent transition hover:border-accent hover:bg-accent/20"
            >
              <Sparkles className="h-3 w-3" />
              Find with AI →
            </button>
          )}
          {backCoverImage && (
            <button
              type="button"
              disabled={applying !== null}
              onClick={() => saveSleevePhoto("back", null)}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 text-xs text-muted transition hover:border-loss/50 hover:text-loss disabled:opacity-50"
            >
              <X className="h-3 w-3" />
              {applying === "back-reset" ? "Removing..." : "Remove Back Cover"}
            </button>
          )}
        </div>
      </div>
      <p className="text-[11px] text-dim">
        {backCoverImage && backCoverAutomatic
          ? backCoverIsAi
            ? `Matched by AI${backCoverModelShort ? ` (${backCoverModelShort})` : ""} — pick another photo to change\u00a0it.`
            : "Matched automatically (Barcode/CV). Pick another photo to change\u00a0it."
          : backCoverImage && showSleeveSubTabs
            ? "Custom back cover selected. Pick another photo to change\u00a0it."
            : "Pick the photo of the back to let the cover flip over, here and in the showcase."}
      </p>
      {showSleeveSubTabs ? (
        <div className="space-y-3">
          {backCoverImage && (
            <div className="flex items-center gap-3 rounded-[2px] border border-ink/[0.1] bg-canvas-deep p-2.5">
              <img
                src={backCoverImage}
                alt="Current back cover"
                referrerPolicy="no-referrer"
                className="h-20 w-20 shrink-0 rounded-[1.5px] bg-canvas object-contain ring-1 ring-ink/10"
              />
              <div className="min-w-0 space-y-1">
                <span
                  data-testid="back-cover-provenance-badge"
                  className="inline-flex items-center rounded-[2px] border border-ink/[0.14] bg-canvas px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90"
                >
                  {backCoverAutomatic
                    ? backCoverIsAi
                      ? "Auto-matched (AI)"
                      : "Auto-matched (Barcode/CV)"
                    : "Custom back cover"}
                </span>
                <p className="text-[11px] text-muted">
                  Shown when you flip the cover over on stage.
                </p>
              </div>
            </div>
          )}
          <DiscogsArtworkPicker
            key={`back-${release.release_id}`}
            presentation="floating"
            slotLabel="Back Cover"
            requireConfirm
            open={activeFloatingPanel === "back-discogs"}
            onOpenChange={(next) => setPanelOpen("back-discogs", next)}
            zIndexClass={pickerZIndex}
            releaseId={release.release_id}
            disabled={applying !== null}
            selected={backCoverImage}
            browseLabel="Choose back cover from Discogs"
            onSelect={(url) => saveSleevePhoto("back", url)}
            onZoom={zoom}
          />
        </div>
      ) : (
        <div className="flex items-start gap-3">
          {backCoverImage && (
            <img
              src={backCoverImage}
              alt="Current back cover"
              referrerPolicy="no-referrer"
              className="h-16 w-16 shrink-0 rounded-[1.5px] bg-canvas-deep object-contain ring-1 ring-ink/10"
            />
          )}
          <div className="min-w-0 flex-1">
            <DiscogsArtworkPicker
              key={`back-${release.release_id}`}
              presentation="floating"
              slotLabel="Back Cover"
              requireConfirm
              open={activeFloatingPanel === "back-discogs"}
              onOpenChange={(next) => setPanelOpen("back-discogs", next)}
              zIndexClass={pickerZIndex}
              releaseId={release.release_id}
              disabled={applying !== null}
              selected={backCoverImage}
              browseLabel="Choose back cover from Discogs"
              onSelect={(url) => saveSleevePhoto("back", url)}
              onZoom={zoom}
            />
          </div>
        </div>
      )}
    </div>
  );

  const isTrifoldSaved = gatefoldPanels === 3 || Boolean(gatefoldCenterImage && gatefoldRightImage);
  const gatefoldSection = onGatefoldChange && (
    <div className={showSleeveSubTabs ? "space-y-3" : "space-y-2 border-b border-ink/[0.1] pb-5"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-xs font-medium text-ink">
            <BookOpen className="h-3.5 w-3.5 text-accent" />
            Gatefold Interior
          </span>
          {showSleeveSubTabs && gatefoldImage && (
            <span
              data-testid="gatefold-provenance-badge"
              className="inline-flex items-center rounded-[2px] border border-ink/[0.14] bg-canvas-deep px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-ink/90"
            >
              {gatefoldAutomatic
                ? gatefoldAiModel
                  ? isTrifoldSaved
                    ? "Auto-matched (AI) · Trifold"
                    : "Auto-matched (AI)"
                  : isTrifoldSaved
                    ? "Auto-matched · Trifold"
                    : "Auto-matched"
                : isTrifoldSaved
                  ? "Custom trifold"
                  : "Custom gatefold"}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenAiScan && (
            <button
              type="button"
              data-testid="sleeve-gatefold-find-ai-btn"
              onClick={() => onOpenAiScan(["gatefold"])}
              className="inline-flex items-center gap-1 rounded-[2px] border border-accent/45 bg-accent/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-accent transition hover:border-accent hover:bg-accent/20"
            >
              <Sparkles className="h-3 w-3" />
              Find with AI →
            </button>
          )}
          {gatefoldImage && (
            <button
              type="button"
              disabled={applying !== null}
              onClick={() => saveSleevePhoto("gatefold", null)}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-ink/[0.16] px-2.5 py-1 text-xs text-muted transition hover:border-loss/50 hover:text-loss disabled:opacity-50"
            >
              <X className="h-3 w-3" />
              {applying === "gatefold-reset" ? "Removing..." : "Remove Gatefold Interior"}
            </button>
          )}
        </div>
      </div>
      {gatefoldImage && gatefoldAutomatic ? (
        <p data-testid="gatefold-provenance" className="text-[11px] text-dim">
          {gatefoldAiModel
            ? "Matched by AI — pick another photo to change\u00a0it."
            : "Matched automatically — pick another photo to change\u00a0it."}
        </p>
      ) : gatefoldImage && showSleeveSubTabs ? (
        <p data-testid="gatefold-provenance" className="text-[11px] text-dim">
          {isTrifoldSaved
            ? "Custom trifold selected — pick another photo to change\u00a0it."
            : "Custom gatefold selected — pick another photo to change\u00a0it."}
        </p>
      ) : null}
      <GatefoldPhotos
        key={`${release.release_id}:${gatefoldImage}:${gatefoldCenterImage}:${gatefoldRightImage}:${gatefoldPanels}`}
        releaseId={release.release_id}
        embedded={showSleeveSubTabs}
        disabled={applying !== null}
        zIndexClass={pickerZIndex}
        pickerOpen={activeFloatingPanel === "gatefold-discogs"}
        onPickerOpenChange={(next) => setPanelOpen("gatefold-discogs", next)}
        onZoom={zoom}
        image={gatefoldImage}
        centerImage={gatefoldCenterImage}
        rightImage={gatefoldRightImage}
        panelCount={gatefoldPanels}
        onSave={(url, rightUrl, centerUrl, nextPanels) =>
          saveSleevePhoto("gatefold", url, rightUrl, centerUrl, nextPanels)
        }
      />
    </div>
  );

  const subTabColsClass =
    onBackCoverChange && onGatefoldChange && !innerSleeveEditor ? "grid-cols-3" : "grid-cols-2";

  return (
    <div className={embedded ? "space-y-5" : "flex-1 space-y-5 overflow-y-auto overscroll-contain p-5"}>
      {showSleeveSubTabs && (
        <div
          role="tablist"
          aria-label="Sleeve artwork sections"
          data-testid="sleeve-sub-tabs"
          className={`grid ${subTabColsClass} gap-1 rounded-[2px] border border-ink/[0.12] bg-[#15120f] p-0.5`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={effectiveSleeveTab === "front"}
            onClick={() => handleSelectSleeveTab("front")}
            className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
              effectiveSleeveTab === "front"
                ? "bg-[#d6a054] font-semibold text-[#161310]"
                : "text-[#a39686] hover:text-[#f2ece1]"
            }`}
          >
            <span>Front Cover</span>
          </button>
          {onBackCoverChange && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveSleeveTab === "back"}
              onClick={() => handleSelectSleeveTab("back")}
              className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                effectiveSleeveTab === "back"
                  ? "bg-[#d6a054] font-semibold text-[#161310]"
                  : "text-[#a39686] hover:text-[#f2ece1]"
              }`}
            >
              <span>Back Cover</span>
              {backCoverImage && (
                <span
                  aria-label="Back cover set"
                  data-testid="sleeve-tab-back-dot"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#85c299]"
                />
              )}
            </button>
          )}
          {onGatefoldChange && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveSleeveTab === "gatefold"}
              onClick={() => handleSelectSleeveTab("gatefold")}
              className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d6a054] ${
                effectiveSleeveTab === "gatefold"
                  ? "bg-[#d6a054] font-semibold text-[#161310]"
                  : "text-[#a39686] hover:text-[#f2ece1]"
              }`}
            >
              <span>Gatefold</span>
              {gatefoldImage && (
                <span
                  aria-label="Gatefold set"
                  data-testid="sleeve-tab-gatefold-dot"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#85c299]"
                />
              )}
            </button>
          )}
          {innerSleeveEditor && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveSleeveTab === "inner"}
              onClick={() => handleSelectSleeveTab("inner")}
              className="rounded-[1.5px] px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.05em] text-muted hover:text-ink aria-selected:bg-accent aria-selected:font-semibold aria-selected:text-canvas"
            >
              Inner sleeves
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3.5 py-2.5 text-xs text-[#f0b4ab]">
          {error}
        </div>
      )}

      {showSleeveSubTabs ? (
        effectiveSleeveTab === "front" ? (
          <div role="tabpanel" aria-label="Front Cover" className="space-y-5">
            {frontCoverSections}
          </div>
        ) : effectiveSleeveTab === "back" ? (
          <div role="tabpanel" aria-label="Back Cover">
            {backCoverSection}
          </div>
        ) : effectiveSleeveTab === "inner" ? innerSleeveEditor : (
          <div role="tabpanel" aria-label="Gatefold">
            {gatefoldSection}
          </div>
        )
      ) : (
        <>
          {frontCoverSections}
          {backCoverSection}
          {gatefoldSection}
        </>
      )}
      {preview && (
        <ArtworkZoom
          title={preview.label}
          label={preview.kind ?? "Discogs Photo"}
          src={preview.url}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}

export function CoverPickerModal({
  open,
  release,
  onUpdated,
  onClose,
  onGatefoldChange,
  gatefoldImage = null,
  gatefoldCenterImage = null,
  gatefoldRightImage = null,
  gatefoldPanels = 2,
  gatefoldAutomatic = false,
  gatefoldAiModel = null,
  onBackCoverChange,
  backCoverImage = null,
  backCoverAutomatic = false,
}: CoverPickerModalProps) {
  const activeOpen = open && Boolean(release);
  const lastReleaseRef = useRef<ReleaseSummary | null>(release);
  if (release) lastReleaseRef.current = release;
  const displayRelease = release ?? lastReleaseRef.current;

  const handleExited = useCallback(() => {
    lastReleaseRef.current = null;
  }, []);

  const canCloseOnEscape = useCallback(
    () =>
      !document.querySelector('[data-floating-panel-blocking="true"]') &&
      !document.querySelector("dialog[open]"),
    [],
  );

  if (!displayRelease) return null;

  return (
    <OverlayModal
      open={activeOpen}
      onClose={onClose}
      exitMs={150}
      zIndexClass="z-[58]"
      lockBodyScroll
      canCloseOnEscape={canCloseOnEscape}
      ariaLabel="Upgrade Cover Art"
      backdropTestId="cover-picker-backdrop"
      panelClassName="drawer-panel flex max-h-[88dvh] w-full max-w-3xl flex-col overflow-hidden rounded-[3px] border border-ink/[0.15] bg-surface shadow-[0_24px_60px_rgba(0,0,0,0.72)]"
      onExited={handleExited}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-4 border-b border-ink/[0.12] px-5 py-4">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 font-serif text-lg font-medium text-ink">
            <Sparkles className="h-4 w-4 text-accent" />
            Upgrade Cover Art
          </h3>
          <p className="mt-0.5 truncate text-xs text-muted">
            {displayRelease.title} — {displayRelease.artists.join(", ") || "Unknown Artist"}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close cover picker"
          className="rounded-[2px] p-1 text-muted transition hover:bg-surface-elevated hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <CoverPickerBody
        release={displayRelease}
        onUpdated={onUpdated}
        onClose={onClose}
        onGatefoldChange={onGatefoldChange}
        gatefoldImage={gatefoldImage}
        gatefoldCenterImage={gatefoldCenterImage}
        gatefoldRightImage={gatefoldRightImage}
        gatefoldPanels={gatefoldPanels}
        gatefoldAutomatic={gatefoldAutomatic}
        gatefoldAiModel={gatefoldAiModel}
        onBackCoverChange={onBackCoverChange}
        backCoverImage={backCoverImage}
        backCoverAutomatic={backCoverAutomatic}
      />
    </OverlayModal>
  );
}
