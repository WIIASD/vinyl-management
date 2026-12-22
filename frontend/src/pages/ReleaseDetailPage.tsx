import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Disc3,
  ExternalLink,
  FileText,
  ImagePlus,
  Music2,
  Pencil,
  Save,
  Star,
  Trash2,
  Video,
} from "lucide-react";
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CoverArt } from "../components/CoverArt";
import { CoverPickerModal } from "../components/CoverPickerModal";
import { DrawerPriceChart } from "../components/DrawerPriceChart";
import { FxShippingCalc } from "../components/FxShippingCalc";
import { mediaTypeLabel } from "../components/SeriesManagerModal";
import { api } from "../lib/api";
import {
  extractCleanArtists,
  extractFormatTags,
  formatDateShort,
  formatPct,
  formatUsd,
  valueSourceLabel,
} from "../lib/format";
import { buildReleaseGradientStyle } from "../lib/releaseGradient";
import { prefersReducedMotion } from "../lib/useAnimatedMount";
import { useSlidingPill } from "../lib/useSlidingPill";
import type {
  CoverPaletteInfo,
  FieldInfo,
  FolderInfo,
  ReleaseDetail,
  ReleaseSummary,
  ReleaseTransitionOrigin,
  SeriesMediaType,
} from "../types";

const LIFTED_COVER_SHADOW =
  "0 24px 48px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.14)";

function setCardCoverHidden(
  cardEl: HTMLElement | null,
  hidden: boolean,
  fadeBadgesOnRestore = false,
): void {
  if (!cardEl) return;
  const mediaEls = cardEl.querySelectorAll<HTMLElement>("[data-transition-cover-media]");
  const badgeEls = cardEl.querySelectorAll<HTMLElement>("[data-card-badge]");
  if (mediaEls.length > 0) {
    mediaEls.forEach((el) => {
      el.style.visibility = hidden ? "hidden" : "";
    });
    badgeEls.forEach((el) => {
      if (hidden) {
        el.classList.remove("card-badge-reveal");
        el.style.visibility = "hidden";
      } else {
        el.style.visibility = "";
        if (fadeBadgesOnRestore) {
          el.classList.add("card-badge-reveal");
          window.setTimeout(() => el.classList.remove("card-badge-reveal"), 140);
        }
      }
    });
    return;
  }
  const coverWrapper = cardEl.querySelector<HTMLElement>("[data-transition-cover]");
  if (coverWrapper) {
    coverWrapper.style.visibility = hidden ? "hidden" : "";
  }
}

function findReleaseCard(
  baseScrollEl: HTMLElement | null | undefined,
  releaseId: number,
  scrollIntoViewIfHidden: boolean,
): HTMLElement | null {
  if (!baseScrollEl) return null;
  const candidates = Array.from(
    baseScrollEl.querySelectorAll<HTMLElement>(`[data-release-card="${releaseId}"]`),
  );
  if (candidates.length === 0) return null;
  const scrollRect = baseScrollEl.getBoundingClientRect();
  const hasViewport = scrollRect.width > 0 && scrollRect.height > 0;
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (
      r.width > 0 &&
      r.height > 0 &&
      (!hasViewport || (r.bottom > scrollRect.top && r.top < scrollRect.bottom))
    ) {
      return el;
    }
  }
  const fallback = candidates[0];
  if (scrollIntoViewIfHidden) {
    fallback.scrollIntoView?.({ block: "center", behavior: "instant" as ScrollBehavior });
  }
  return fallback;
}

const formatMonthDay = (value: string) => String(value).slice(5);

function formatReceiptAmount(amount: number, currency: string | null | undefined): string {
  const code = (currency || "USD").toUpperCase();
  if (code === "USD") return formatUsd(amount);
  return `${amount.toFixed(2)} ${code}`;
}

interface ReleaseDetailPageProps {
  releaseId: number;
  initialSummary?: ReleaseSummary | null;
  transitionOrigin?: ReleaseTransitionOrigin | null;
  backLabel: string;
  navReleaseIds?: number[];
  folders: FolderInfo[];
  fields: FieldInfo[];
  retailers: string[];
  seriesOptions?: string[];
  fxRates: Record<string, number>;
  discogsConfigured: boolean;
  onBack: () => void;
  isClosing?: boolean;
  baseScrollRef?: RefObject<HTMLDivElement>;
  onOpenAnimationEnd?: () => void;
  onCloseAnimationEnd?: () => void;
  onSelectRelease: (releaseId: number) => void;
  onChanged: () => void;
  onFilterSeries?: (seriesName: string) => void;
  onFilterArtist?: (artistName: string) => void;
}

const DEFAULT_MEDIA_OPTS = [
  "Mint (M)",
  "Near Mint (NM or M-)",
  "Very Good Plus (VG+)",
  "Very Good (VG)",
  "Good Plus (G+)",
  "Good (G)",
  "Fair (F)",
  "Poor (P)",
];

const DEFAULT_SLEEVE_OPTS = ["Generic", "No Cover", ...DEFAULT_MEDIA_OPTS];

export function ReleaseDetailPage({
  releaseId,
  initialSummary = null,
  transitionOrigin = null,
  backLabel,
  navReleaseIds = [],
  folders,
  fields,
  retailers,
  seriesOptions = [],
  fxRates,
  discogsConfigured,
  onBack,
  isClosing = false,
  baseScrollRef,
  onOpenAnimationEnd,
  onCloseAnimationEnd,
  onSelectRelease,
  onChanged,
  onFilterSeries,
  onFilterArtist,
}: ReleaseDetailPageProps) {
  const [detail, setDetail] = useState<ReleaseDetail | null>(null);
  const [palette, setPalette] = useState<CoverPaletteInfo | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "manage">("overview");
  const [subTabTrack, setSubTabTrack] = useState<{
    tab: "overview" | "manage";
    dir: "left" | "right" | "none";
  }>({ tab: "overview", dir: "none" });
  if (subTabTrack.tab !== activeTab) {
    setSubTabTrack({
      tab: activeTab,
      dir: activeTab === "manage" ? "right" : "left",
    });
  }
  const subTabAnimClass =
    subTabTrack.dir === "right"
      ? "subtab-enter-right"
      : subTabTrack.dir === "left"
        ? "subtab-enter-left"
        : "";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [enterMode, setEnterMode] = useState<
    "none" | "morph" | "soft" | "slide-next" | "slide-prev"
  >("none");
  const [gradientVisible, setGradientVisible] = useState(false);
  const [closeKind, setCloseKind] = useState<"none" | "morph" | "fade">("none");

  const pageRootRef = useRef<HTMLDivElement>(null);
  const heroCoverRef = useRef<HTMLDivElement>(null);
  const vinylDiscRef = useRef<HTMLDivElement>(null);
  const navDirectionRef = useRef<"prev" | "next" | null>(null);
  const onOpenAnimationEndRef = useRef(onOpenAnimationEnd);
  onOpenAnimationEndRef.current = onOpenAnimationEnd;
  const onCloseAnimationEndRef = useRef(onCloseAnimationEnd);
  onCloseAnimationEndRef.current = onCloseAnimationEnd;

  const activeDetail = detail && detail.release_id === releaseId ? detail : null;
  const heroItem: ReleaseSummary | null =
    activeDetail ??
    (initialSummary && initialSummary.release_id === releaseId ? initialSummary : null);

  // Purchase form
  const [paidUsd, setPaidUsd] = useState("");
  const [retailer, setRetailer] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [purchaseNotes, setPurchaseNotes] = useState("");
  const [purchaseCurrency, setPurchaseCurrency] = useState("USD");
  const [origAmount, setOrigAmount] = useState<number | null>(null);
  const [noReceipt, setNoReceipt] = useState(false);
  const [savingPurchase, setSavingPurchase] = useState(false);

  // Discogs form
  const [rating, setRating] = useState(0);
  const [folderId, setFolderId] = useState(1);
  const [mediaCond, setMediaCond] = useState("");
  const [sleeveCond, setSleeveCond] = useState("");
  const [notesText, setNotesText] = useState("");
  const [savingDiscogs, setSavingDiscogs] = useState(false);

  // Delete / receipts / cover modal
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteAlsoPurchase, setDeleteAlsoPurchase] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removingReceiptId, setRemovingReceiptId] = useState<number | null>(null);
  const [editingReceiptId, setEditingReceiptId] = useState<number | null>(null);
  const [savingReceiptId, setSavingReceiptId] = useState<number | null>(null);
  const [rcDate, setRcDate] = useState("");
  const [rcCurrency, setRcCurrency] = useState("");
  const [rcItemPrice, setRcItemPrice] = useState("");
  const [rcShipping, setRcShipping] = useState("");
  const [rcTax, setRcTax] = useState("");
  const [rcOrderTotal, setRcOrderTotal] = useState("");
  const [rcOrderNumber, setRcOrderNumber] = useState("");
  const [rcRetailer, setRcRetailer] = useState("");
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);

  // Franchise / series inline editor
  const [editingSeries, setEditingSeries] = useState(false);
  const [seriesDraftName, setSeriesDraftName] = useState("");
  const [seriesDraftMedia, setSeriesDraftMedia] = useState<SeriesMediaType>("other");
  const [savingSeries, setSavingSeries] = useState(false);

  const navIndex = useMemo(() => navReleaseIds.indexOf(releaseId), [navReleaseIds, releaseId]);
  const showNav = navReleaseIds.length > 1 && navIndex !== -1;
  const prevReleaseId = showNav && navIndex > 0 ? navReleaseIds[navIndex - 1] : null;
  const nextReleaseId =
    showNav && navIndex < navReleaseIds.length - 1 ? navReleaseIds[navIndex + 1] : null;

  const chartData = useMemo(
    () =>
      (activeDetail?.price_history ?? [])
        .filter((pt): pt is typeof pt & { lowest_price: number } => pt.lowest_price !== null)
        .map((pt) => ({
          date: pt.snapshot_date,
          price: pt.lowest_price,
        })),
    [activeDetail?.price_history],
  );

  useLayoutEffect(() => {
    const scrollEl = pageRootRef.current?.closest<HTMLElement>(".app-scroll") ?? null;
    if (scrollEl) {
      scrollEl.scrollTop = 0;
    }

    const navDir = navDirectionRef.current;
    navDirectionRef.current = null;

    const coverEl = heroCoverRef.current;

    const clearFlightStyles = () => {
      if (coverEl) {
        coverEl.style.transform = "";
        coverEl.style.transition = "";
        coverEl.style.transformOrigin = "";
        coverEl.style.opacity = "";
        coverEl.style.boxShadow = "";
        coverEl.style.willChange = "";
        coverEl.style.zIndex = "";
      }
    };

    if (prefersReducedMotion()) {
      clearFlightStyles();
      setEnterMode("none");
      setGradientVisible(true);
      onOpenAnimationEndRef.current?.();
      return;
    }

    const origin =
      transitionOrigin && transitionOrigin.releaseId === releaseId ? transitionOrigin : null;

    if (origin && coverEl) {
      const destCover = coverEl.getBoundingClientRect();
      if (
        destCover.width > 0 &&
        destCover.height > 0 &&
        origin.coverRect.width > 0 &&
        origin.coverRect.height > 0
      ) {
        const sourceCard = findReleaseCard(baseScrollRef?.current, releaseId, false);
        setCardCoverHidden(sourceCard, true);

        const dx = origin.coverRect.left - destCover.left;
        const dy = origin.coverRect.top - destCover.top;
        const coverScale = origin.coverRect.width / destCover.width;
        coverEl.style.transition = "none";
        coverEl.style.transformOrigin = "top left";
        coverEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${coverScale})`;
        coverEl.style.boxShadow = LIFTED_COVER_SHADOW;
        coverEl.style.willChange = "transform";
        coverEl.style.zIndex = "30";

        void coverEl.offsetWidth;
        setEnterMode("morph");
        setGradientVisible(false);

        let raf2 = 0;
        const raf1 = window.requestAnimationFrame(() => {
          raf2 = window.requestAnimationFrame(() => {
            coverEl.style.transition =
              "transform 420ms cubic-bezier(0.32, 0.72, 0, 1), box-shadow 420ms ease-out";
            coverEl.style.transform = "translate3d(0, 0, 0) scale(1)";
            coverEl.style.boxShadow = "";
          });
        });

        const fallbackTimer = window.setTimeout(() => {
          clearFlightStyles();
          setCardCoverHidden(sourceCard, false);
          onOpenAnimationEndRef.current?.();
        }, 450);
        return () => {
          window.cancelAnimationFrame(raf1);
          if (raf2) window.cancelAnimationFrame(raf2);
          window.clearTimeout(fallbackTimer);
          clearFlightStyles();
          setCardCoverHidden(sourceCard, false);
        };
      }
    }

    if (navDir === "next" || navDir === "prev") {
      const offsetX = navDir === "next" ? 18 : -18;
      if (coverEl) {
        coverEl.style.transition = "none";
        coverEl.style.transform = `translate3d(${offsetX}px, 0, 0)`;
        coverEl.style.opacity = "0";
        coverEl.style.willChange = "transform, opacity";
        void coverEl.offsetWidth;
      }
      setEnterMode(navDir === "next" ? "slide-next" : "slide-prev");
      setGradientVisible(false);

      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (coverEl) {
            coverEl.style.transition =
              "transform 300ms cubic-bezier(0.32, 0.72, 0, 1), opacity 240ms ease-out";
            coverEl.style.transform = "translate3d(0, 0, 0)";
            coverEl.style.opacity = "1";
          }
        });
      });

      const cleanupTimer = window.setTimeout(() => {
        clearFlightStyles();
        onOpenAnimationEndRef.current?.();
      }, 340);
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
        window.clearTimeout(cleanupTimer);
        clearFlightStyles();
      };
    }

    clearFlightStyles();
    setEnterMode("soft");
    setGradientVisible(false);
    const softTimer = window.setTimeout(() => {
      onOpenAnimationEndRef.current?.();
    }, 300);
    return () => {
      window.clearTimeout(softTimer);
    };
  }, [releaseId]);

  useLayoutEffect(() => {
    if (!isClosing) {
      setCloseKind("none");
      return undefined;
    }

    if (prefersReducedMotion()) {
      onCloseAnimationEndRef.current?.();
      return undefined;
    }

    const coverEl = heroCoverRef.current;
    const discEl = vinylDiscRef.current;
    const destCard = findReleaseCard(baseScrollRef?.current, releaseId, true);
    const destCoverEl = destCard?.querySelector<HTMLElement>("[data-transition-cover]") ?? null;
    const destCoverRect = destCoverEl?.getBoundingClientRect() ?? null;
    const fromCoverRect = coverEl?.getBoundingClientRect() ?? null;
    const overlayScrollEl = pageRootRef.current?.closest<HTMLElement>(".app-scroll") ?? null;
    const overlayRect = overlayScrollEl?.getBoundingClientRect() ?? null;

    const coverVisible = Boolean(
      fromCoverRect &&
        fromCoverRect.width > 0 &&
        fromCoverRect.height > 0 &&
        (!overlayRect ||
          overlayRect.height <= 0 ||
          (fromCoverRect.bottom > overlayRect.top && fromCoverRect.top < overlayRect.bottom)),
    );

    if (
      destCard &&
      coverEl &&
      fromCoverRect &&
      destCoverRect &&
      destCoverRect.width > 0 &&
      destCoverRect.height > 0 &&
      coverVisible
    ) {
      setCloseKind("morph");
      const baseMain = baseScrollRef?.current?.querySelector<HTMLElement>("main") ?? null;
      const clearBaseMain = () => {
        if (!baseMain) return;
        baseMain.style.transition = "";
        baseMain.style.transform = "";
        baseMain.style.willChange = "";
      };

      setCardCoverHidden(destCard, true);

      if (baseMain) {
        baseMain.style.transition = "none";
        baseMain.style.transform = "scale(0.978)";
        baseMain.style.willChange = "transform";
      }

      if (discEl) {
        discEl.style.animation = "none";
        discEl.style.transition =
          "transform 170ms cubic-bezier(0.32, 0.72, 0, 1), opacity 140ms ease-in";
        discEl.style.transform = "translate3d(0%, 0, 0)";
        discEl.style.opacity = "0";
      }

      coverEl.style.transition = "none";
      coverEl.style.transformOrigin = "top left";
      coverEl.style.transform = "translate3d(0, 0, 0) scale(1)";
      coverEl.style.boxShadow = LIFTED_COVER_SHADOW;
      coverEl.style.willChange = "transform";
      coverEl.style.zIndex = "30";
      void coverEl.offsetWidth;

      const dx = destCoverRect.left - fromCoverRect.left;
      const dy = destCoverRect.top - fromCoverRect.top;
      const scale = destCoverRect.width / fromCoverRect.width;

      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          coverEl.style.transition =
            "transform 340ms cubic-bezier(0.32, 0.72, 0, 1), box-shadow 320ms ease-out";
          coverEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;
          if (baseMain) {
            baseMain.style.transition = "transform 340ms cubic-bezier(0.32, 0.72, 0, 1)";
            baseMain.style.transform = "scale(1)";
          }
        });
      });

      const doneTimer = window.setTimeout(() => {
        clearBaseMain();
        setCardCoverHidden(destCard, false, true);
        onCloseAnimationEndRef.current?.();
      }, 360);

      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
        window.clearTimeout(doneTimer);
        clearBaseMain();
        setCardCoverHidden(destCard, false);
      };
    }

    setCloseKind("fade");
    const doneTimer = window.setTimeout(() => {
      onCloseAnimationEndRef.current?.();
    }, 210);
    return () => {
      window.clearTimeout(doneTimer);
    };
  }, [isClosing, releaseId, baseScrollRef]);

  useEffect(() => {
    if (prefersReducedMotion()) {
      setGradientVisible(true);
      return undefined;
    }
    const delayMs = palette !== null ? 16 : 60;
    const timer = window.setTimeout(() => {
      setGradientVisible(true);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [releaseId, palette, loading, enterMode]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEditingSeries(false);
    setEditingReceiptId(null);
    setConfirmDelete(false);
    setPalette(null);

    api
      .getRelease(releaseId)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        setPalette(data.cover_palette ?? null);
        setPaidUsd(data.purchase ? String(data.purchase.price_usd) : "");
        setRetailer(data.purchase?.retailer ?? "");
        setPurchaseDate(data.purchase?.purchase_date ?? "");
        setPurchaseNotes(data.purchase?.notes ?? "");
        setPurchaseCurrency(data.purchase?.currency ?? "USD");
        setOrigAmount(data.purchase?.original_amount ?? null);
        setNoReceipt(Boolean(data.purchase?.no_receipt));

        setRating(data.rating || 0);
        setFolderId(data.folder_id || 1);
        setMediaCond(data.media_condition ?? "");
        setSleeveCond(data.sleeve_condition ?? "");
        setNotesText(data.notes_text ?? "");
        setSeriesDraftName(data.series?.name ?? "");
        setSeriesDraftMedia(data.series?.media_type ?? "other");

        if (!data.cover_palette && (data.cover_image || data.thumb)) {
          api
            .getCoverPalette(releaseId)
            .then((res) => {
              if (!cancelled && res.palette) {
                setPalette(res.palette);
              }
            })
            .catch(() => {
              // Keep graceful dark fallback when palette extraction is unavailable
            });
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load release");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [releaseId]);

  const navigateSibling = useCallback(
    (id: number, dir: "prev" | "next") => {
      navDirectionRef.current = dir;
      onSelectRelease(id);
    },
    [onSelectRelease],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isClosing || coverPickerOpen || confirmDelete || editingSeries) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        onBack();
      } else if (e.key === "ArrowLeft" && prevReleaseId !== null) {
        e.preventDefault();
        navigateSibling(prevReleaseId, "prev");
      } else if (e.key === "ArrowRight" && nextReleaseId !== null) {
        e.preventDefault();
        navigateSibling(nextReleaseId, "next");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    isClosing,
    coverPickerOpen,
    confirmDelete,
    editingSeries,
    onBack,
    navigateSibling,
    prevReleaseId,
    nextReleaseId,
  ]);

  const mediaField = fields.find((f) => f.field_id === 1);
  const sleeveField = fields.find((f) => f.field_id === 2);
  const mediaOpts = mediaField?.options?.length ? mediaField.options : DEFAULT_MEDIA_OPTS;
  const sleeveOpts = sleeveField?.options?.length ? sleeveField.options : DEFAULT_SLEEVE_OPTS;
  const writableFolders = folders.filter((f) => f.folder_id !== 0);
  const currentFolderName =
    writableFolders.find((f) => f.folder_id === (heroItem?.folder_id ?? folderId))?.name ??
    "Uncategorized";

  const heroGradientStyle = buildReleaseGradientStyle(palette);

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDetail) return;
    const price = parseFloat(paidUsd);
    if (Number.isNaN(price) || price < 0 || !retailer.trim()) {
      setError("Enter a valid price and retailer name.");
      return;
    }
    setSavingPurchase(true);
    setError(null);
    try {
      await api.upsertPurchase(activeDetail.release_id, {
        price_usd: price,
        retailer: retailer.trim(),
        purchase_date: purchaseDate || null,
        currency: purchaseCurrency,
        original_amount: origAmount ?? price,
        notes: purchaseNotes.trim() || null,
        no_receipt: noReceipt,
      });
      const refreshed = await api.getRelease(activeDetail.release_id);
      setDetail(refreshed);
      onChanged();
      showToast("Purchase saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save purchase");
    } finally {
      setSavingPurchase(false);
    }
  };

  const handleClearPurchase = async () => {
    if (!activeDetail || !activeDetail.purchase) return;
    setSavingPurchase(true);
    setError(null);
    try {
      await api.deletePurchase(activeDetail.release_id);
      const refreshed = await api.getRelease(activeDetail.release_id);
      setDetail(refreshed);
      setPaidUsd("");
      setRetailer("");
      setPurchaseDate("");
      setPurchaseNotes("");
      setNoReceipt(false);
      onChanged();
      showToast("Purchase cleared");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear purchase");
    } finally {
      setSavingPurchase(false);
    }
  };

  const handleSaveDiscogs = async () => {
    if (!activeDetail) return;
    setSavingDiscogs(true);
    setError(null);
    try {
      const updated = await api.updateDiscogs(activeDetail.release_id, {
        rating,
        folder_id: folderId,
        media_condition: mediaCond,
        sleeve_condition: sleeveCond,
        notes_text: notesText,
      });
      setDetail(updated);
      onChanged();
      showToast("Saved to Discogs");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update Discogs");
    } finally {
      setSavingDiscogs(false);
    }
  };

  const handleSaveSeries = async (seriesName: string | null, mediaType: SeriesMediaType) => {
    if (!activeDetail) return;
    setSavingSeries(true);
    setError(null);
    try {
      const res = await api.setReleaseSeries(activeDetail.release_id, {
        series_name: seriesName,
        media_type: mediaType,
      });
      setDetail((cur) => (cur ? { ...cur, series: res.series } : cur));
      setEditingSeries(false);
      setSeriesDraftName(res.series?.name ?? "");
      setSeriesDraftMedia(res.series?.media_type ?? "other");
      onChanged();
      showToast(res.series ? "Franchise saved" : "Franchise cleared");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save franchise");
    } finally {
      setSavingSeries(false);
    }
  };

  const handleDeleteRelease = async () => {
    if (!activeDetail) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteRelease(activeDetail.release_id, deleteAlsoPurchase);
      setConfirmDelete(false);
      onChanged();
      onBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete release");
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const receiptsCount = activeDetail
    ? (activeDetail.receipts ?? []).length
    : (heroItem?.receipt_count ?? 0);
  const {
    containerRef: detailTabPillRef,
    setItemRef: setDetailTabItemRef,
    pill: detailTabPill,
  } = useSlidingPill<"overview" | "manage">(activeTab, [receiptsCount, Boolean(heroItem?.purchase)]);
  const contentExitClass = isClosing && closeKind === "morph" ? "release-exit-content" : "";
  const pageExitClass = isClosing && closeKind === "fade" ? "release-exit-page" : "";
  const metaAnimClass =
    contentExitClass ||
    (enterMode === "morph"
      ? "release-enter-meta"
      : enterMode === "slide-next"
        ? "release-enter-next"
        : enterMode === "slide-prev"
          ? "release-enter-prev"
          : enterMode === "soft"
            ? "release-enter-soft"
            : "");
  const bodyAnimClass =
    contentExitClass ||
    (enterMode === "morph"
      ? "release-enter-body"
      : enterMode === "slide-next"
        ? "release-enter-next"
        : enterMode === "slide-prev"
          ? "release-enter-prev"
          : enterMode === "soft"
            ? "release-enter-soft"
            : "");

  return (
    <div ref={pageRootRef} className="relative min-h-full">
      <div
        data-testid="release-hero-gradient"
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-[1] bg-[#0b0d12] transition-opacity ${
          isClosing
            ? "duration-[260ms] ease-out opacity-0"
            : gradientVisible
              ? "duration-[280ms] ease-out opacity-100"
              : "duration-[220ms] ease-out opacity-0"
        }`}
        style={heroGradientStyle}
      />
      {palette && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 top-0 z-[1] h-px transition-opacity ${
            isClosing
              ? "duration-[260ms] ease-out opacity-0"
              : gradientVisible
                ? "duration-[280ms] ease-out opacity-80"
                : "duration-[220ms] ease-out opacity-0"
          }`}
          style={{
            background: `linear-gradient(90deg, transparent 0%, ${palette.accent} 50%, transparent 100%)`,
          }}
        />
      )}

      <div
        className={`relative z-10 mx-auto max-w-[1440px] space-y-6 px-4 py-5 sm:px-6 sm:py-7 lg:px-8 ${pageExitClass}`}
      >
      {/* Top Action Bar */}
      <div
        key={`bar-${releaseId}`}
        className={`flex flex-wrap items-center justify-between gap-3 ${metaAnimClass}`}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#0b0d12]/65 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-amber-500/40 hover:bg-[#0b0d12]/85 hover:text-amber-300"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to {backLabel}
          </button>
          <span className="rounded-lg border border-white/10 bg-[#0b0d12]/55 px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
            #{releaseId}
          </span>
          {toast && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-3 py-1 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/30">
              <Check className="h-3 w-3" />
              {toast}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showNav && (
            <div className="flex items-center gap-1 rounded-xl border border-white/15 bg-[#0b0d12]/65 p-1">
              <button
                type="button"
                aria-label="Previous release"
                disabled={prevReleaseId === null}
                onClick={() => prevReleaseId !== null && navigateSibling(prevReleaseId, "prev")}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Prev</span>
              </button>
              <span className="px-2 font-mono text-[11px] text-slate-300 tabular-nums">
                {navIndex + 1} / {navReleaseIds.length}
              </span>
              <button
                type="button"
                aria-label="Next release"
                disabled={nextReleaseId === null}
                onClick={() => nextReleaseId !== null && navigateSibling(nextReleaseId, "next")}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-35"
              >
                <span className="hidden sm:inline">Next</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {heroItem && (
            <a
              href={`https://www.discogs.com/release/${heroItem.release_id}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#0b0d12]/65 px-3 py-2 text-xs text-slate-200 hover:border-amber-500/40 hover:bg-[#0b0d12]/85 hover:text-amber-300"
            >
              Discogs <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {!heroItem && loading && (
        <div className="py-28 text-center text-sm text-slate-400">
          Loading release...
        </div>
      )}

      {heroItem && (
        <>
          {/* Borderless Hero Directly on Full-Bleed Ambient Canvas */}
          <section className="flex flex-col gap-5 py-2 sm:gap-6 md:flex-row md:items-center md:gap-8 lg:gap-10 lg:py-4">
              {/* Artwork Stage */}
              <div className="flex shrink-0 flex-col items-center gap-3 md:mr-7 md:items-start lg:mr-8 xl:mr-10">
                <div className="relative h-48 w-48 sm:h-56 sm:w-56 md:h-52 md:w-52 lg:h-64 lg:w-64 xl:h-72 xl:w-72">
                  <div
                    key={`vinyl-disc-${releaseId}`}
                    ref={vinylDiscRef}
                    data-testid="release-hero-vinyl-peek"
                    aria-hidden="true"
                    style={
                      {
                        "--vinyl-delay": enterMode === "morph" ? "270ms" : "80ms",
                      } as CSSProperties
                    }
                    className={`vinyl-peek vinyl-peek-hero ${
                      enterMode !== "none" ? "vinyl-peek-hero-enter" : ""
                    }`}
                  />
                  <div
                    ref={heroCoverRef}
                    data-testid="release-hero-cover"
                    className="relative h-full w-full overflow-hidden rounded-2xl bg-[#0d1017] ring-1 ring-white/15"
                    style={
                      palette
                        ? { boxShadow: `0 22px 50px -12px ${palette.primary}` }
                        : { boxShadow: "0 22px 50px -12px rgba(0, 0, 0, 0.7)" }
                    }
                  >
                    <CoverArt
                      eager
                      src={heroItem.cover_image || heroItem.thumb}
                      title={heroItem.title}
                      className="h-full w-full"
                    />
                  </div>
                </div>
                <div
                  key={`cover-actions-${releaseId}`}
                  className={`flex w-48 items-center gap-2 sm:w-56 md:w-52 lg:w-64 xl:w-72 ${metaAnimClass}`}
                >
                  <button
                    type="button"
                    disabled={!activeDetail}
                    onClick={() => setCoverPickerOpen(true)}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[#0b0d12]/65 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-amber-500/50 hover:bg-[#0b0d12]/85 hover:text-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    Change Cover
                  </button>
                  {heroItem.cover_audit?.status === "flagged" && (
                    <span className="rounded-lg bg-amber-500/20 px-2 py-2 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-500/30">
                      Flag
                    </span>
                  )}
                  {heroItem.cover_source && heroItem.cover_source !== "discogs" && (
                    <span className="rounded-lg bg-emerald-500/20 px-2 py-2 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                      HD
                    </span>
                  )}
                </div>
              </div>

              {/* Identity, Tags & KPI Cards */}
              <div className="min-w-0 flex-1 space-y-3.5">
                <div
                  key={`meta-${releaseId}`}
                  data-testid="release-hero-meta"
                  className={`space-y-3.5 ${metaAnimClass}`}
                >
                  <h1 className="text-xl font-bold leading-tight tracking-tight text-white sm:text-2xl lg:text-3xl xl:text-4xl">
                    {heroItem.title}
                  </h1>
                  <p className="flex flex-wrap items-center gap-x-1 text-base font-medium text-amber-300">
                    {(() => {
                      const cleanArtists = extractCleanArtists(heroItem.artists);
                      if (cleanArtists.length === 0) return "Unknown Artist";
                      return cleanArtists.map((artist, idx) => {
                        const isVarious =
                          artist.toLowerCase() === "various" ||
                          artist.toLowerCase() === "various artists";
                        return (
                          <span key={artist} className="inline-flex items-center">
                            {onFilterArtist && !isVarious ? (
                              <button
                                type="button"
                                onClick={() => onFilterArtist(artist)}
                                className="hover:text-amber-200 hover:underline"
                              >
                                {artist}
                              </button>
                            ) : (
                              <span>{artist}</span>
                            )}
                            {idx < cleanArtists.length - 1 && (
                              <span className="text-amber-300/60">,</span>
                            )}
                          </span>
                        );
                      });
                    })()}
                  </p>

                {/* Franchise / Series chip & inline editor */}
                <div>
                  {editingSeries && activeDetail ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSaveSeries(seriesDraftName.trim() || null, seriesDraftMedia);
                      }}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <datalist id="release-series-options">
                        {seriesOptions.map((name) => (
                          <option key={name} value={name} />
                        ))}
                      </datalist>
                      <input
                        type="text"
                        list="release-series-options"
                        value={seriesDraftName}
                        onChange={(e) => setSeriesDraftName(e.target.value)}
                        placeholder="e.g. Demon Slayer, NieR, Mobile Suit Gundam"
                        aria-label="Franchise name"
                        className="w-56 rounded-lg border border-white/15 bg-[#0d1119] px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                      />
                      <select
                        aria-label="Franchise media type"
                        value={seriesDraftMedia}
                        onChange={(e) => setSeriesDraftMedia(e.target.value as SeriesMediaType)}
                        className="rounded-lg border border-white/15 bg-[#0d1119] px-2.5 py-1.5 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
                      >
                        <option value="anime">Anime</option>
                        <option value="game">Game</option>
                        <option value="movie">Movie</option>
                        <option value="tv">TV</option>
                        <option value="other">Other</option>
                      </select>
                      <button
                        type="submit"
                        disabled={savingSeries}
                        className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                      >
                        Save
                      </button>
                      {activeDetail.series && (
                        <button
                          type="button"
                          disabled={savingSeries}
                          onClick={() => handleSaveSeries(null, "other")}
                          className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-xs text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                        >
                          Clear
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={savingSeries}
                        onClick={() => {
                          setEditingSeries(false);
                          setSeriesDraftName(activeDetail.series?.name ?? "");
                          setSeriesDraftMedia(activeDetail.series?.media_type ?? "other");
                        }}
                        className="rounded-lg border border-white/15 bg-[#0d1119] px-2.5 py-1.5 text-xs text-slate-300 hover:text-white"
                      >
                        Cancel
                      </button>
                    </form>
                  ) : heroItem.series ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {onFilterSeries ? (
                        <button
                          type="button"
                          onClick={() => onFilterSeries(heroItem.series!.name)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-[#0d1119]/85 px-2.5 py-1 font-medium text-sky-300 hover:border-sky-300/60 hover:text-sky-200"
                        >
                          <span>Franchise: {heroItem.series.name}</span>
                          <span className="text-[10px] text-sky-400/85">
                            {mediaTypeLabel(heroItem.series.media_type)}
                          </span>
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-[#0d1119]/85 px-2.5 py-1 font-medium text-sky-300">
                          <span>Franchise: {heroItem.series.name}</span>
                          <span className="text-[10px] text-sky-400/85">
                            {mediaTypeLabel(heroItem.series.media_type)}
                          </span>
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label="Edit franchise"
                        disabled={!activeDetail}
                        onClick={() => {
                          setSeriesDraftName(heroItem.series?.name ?? "");
                          setSeriesDraftMedia(heroItem.series?.media_type ?? "other");
                          setEditingSeries(true);
                        }}
                        className="rounded-lg bg-[#0d1119]/80 p-1.5 text-slate-400 ring-1 ring-white/10 hover:text-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={!activeDetail}
                      onClick={() => {
                        setSeriesDraftName("");
                        setSeriesDraftMedia("other");
                        setEditingSeries(true);
                      }}
                      className="rounded-lg border border-dashed border-white/25 bg-[#0d1119]/60 px-2.5 py-1 text-xs text-slate-300 hover:border-sky-400/50 hover:text-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      + Add Franchise
                    </button>
                  )}
                </div>

                {/* Release Metadata Pills */}
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {heroItem.year && (
                    <span className="rounded-md border border-white/10 bg-[#0d1119]/85 px-2 py-0.5 font-mono text-slate-200">
                      {heroItem.year}
                    </span>
                  )}
                  {heroItem.labels.slice(0, 3).map((lbl, idx) => (
                    <span
                      key={`${lbl.name}-${idx}`}
                      className="rounded-md border border-white/10 bg-[#0d1119]/85 px-2 py-0.5 text-slate-200"
                    >
                      {lbl.name}
                      {lbl.catno ? ` · ${lbl.catno}` : ""}
                    </span>
                  ))}
                  {heroItem.styles.map((s) => (
                    <span
                      key={s}
                      className="rounded-md border border-amber-500/35 bg-[#1a1610]/90 px-2 py-0.5 text-amber-300"
                    >
                      {s}
                    </span>
                  ))}
                  {extractFormatTags(heroItem.formats).slice(0, 4).map((t) => (
                    <span
                      key={t}
                      className="rounded-md border border-white/10 bg-[#0d1119]/80 px-2 py-0.5 text-slate-300"
                    >
                      {t}
                    </span>
                  ))}
                </div>

                {/* KPI Valuation Cards */}
                <div className="grid max-w-2xl grid-cols-3 gap-2 pt-1 sm:gap-3">
                  <div className="rounded-2xl border border-white/10 bg-[#0b0d12]/55 p-2.5 sm:p-3.5">
                    <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      Paid
                    </div>
                    <div className="mt-1 font-mono text-base font-bold text-white tabular-nums sm:text-lg lg:text-xl">
                      {heroItem.purchase ? formatUsd(heroItem.purchase.price_usd) : "—"}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-[#0b0d12]/55 p-2.5 sm:p-3.5">
                    <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      Market ({valueSourceLabel(heroItem.valuation.value_source)})
                    </div>
                    <div className="mt-1 font-mono text-base font-bold text-white tabular-nums sm:text-lg lg:text-xl">
                      {formatUsd(heroItem.valuation.fallback_value)}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-[#0b0d12]/55 p-2.5 sm:p-3.5">
                    <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      Gain / Loss
                    </div>
                    <div
                      className={`mt-1 font-mono text-base font-bold tabular-nums sm:text-lg lg:text-xl ${
                        heroItem.valuation.gain_usd === null
                          ? "text-slate-500"
                          : heroItem.valuation.gain_usd >= 0
                            ? "text-emerald-400"
                            : "text-rose-400"
                      }`}
                    >
                      {heroItem.valuation.gain_pct !== null
                        ? formatPct(heroItem.valuation.gain_pct)
                        : "—"}
                    </div>
                  </div>
                </div>

                {/* Community Metrics */}
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-300">
                  <span>
                    Have:{" "}
                    <strong className="font-mono text-white">
                      {activeDetail?.community.have ?? "—"}
                    </strong>
                  </span>
                  <span>
                    Want:{" "}
                    <strong className="font-mono text-white">
                      {activeDetail?.community.want ?? "—"}
                    </strong>
                  </span>
                  <span>
                    Community:{" "}
                    <strong className="font-mono text-white">
                      {activeDetail?.community.rating
                        ? activeDetail.community.rating.toFixed(2)
                        : "—"}
                    </strong>
                  </span>
                  <span>
                    For sale:{" "}
                    <strong className="font-mono text-white">{heroItem.num_for_sale ?? "—"}</strong>
                  </span>
                  <span>
                    Added:{" "}
                    <strong className="font-mono text-white">
                      {formatDateShort(heroItem.date_added)}
                    </strong>
                  </span>
                  {heroItem.rating > 0 && (
                    <span className="inline-flex items-center gap-1 text-amber-300">
                      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                      {heroItem.rating}/5
                    </span>
                  )}
                </div>
                </div>
              </div>
          </section>

          <div key={`body-${releaseId}`} className={`space-y-6 ${bodyAnimClass}`}>
          {/* View Sub-Tabs */}
          <div className="border-b border-white/10 pb-3">
            <div
              ref={detailTabPillRef}
              className="relative inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#0b0d12]/55 p-1"
            >
              {detailTabPill.width > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="detail-subtab-pill"
                  className="nav-pill-indicator pointer-events-none absolute inset-y-1 left-0 rounded-lg bg-amber-500 shadow-sm"
                  style={{
                    width: `${detailTabPill.width}px`,
                    transform: `translate3d(${detailTabPill.left}px, 0, 0)`,
                    transition: detailTabPill.ready
                      ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), width 280ms cubic-bezier(0.32, 0.72, 0, 1)"
                      : "none",
                  }}
                />
              )}
              <button
                ref={setDetailTabItemRef("overview")}
                type="button"
                onClick={() => setActiveTab("overview")}
                className={`relative z-10 rounded-lg px-4 py-1.5 text-xs font-semibold transition active:scale-[0.97] ${
                  activeTab === "overview"
                    ? detailTabPill.width > 0
                      ? "text-slate-950"
                      : "bg-amber-500 text-slate-950"
                    : "text-slate-300 hover:text-white"
                }`}
              >
                Overview
              </button>
              <button
                ref={setDetailTabItemRef("manage")}
                type="button"
                onClick={() => setActiveTab("manage")}
                className={`relative z-10 inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-xs font-semibold transition active:scale-[0.97] ${
                  activeTab === "manage"
                    ? detailTabPill.width > 0
                      ? "text-slate-950"
                      : "bg-amber-500 text-slate-950"
                    : "text-slate-300 hover:text-white"
                }`}
              >
                <span>Manage & Ledger</span>
                {receiptsCount > 0 ? (
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                      activeTab === "manage"
                        ? "bg-slate-950 text-amber-400"
                        : "bg-white/10 text-slate-200"
                    }`}
                  >
                    {receiptsCount}
                  </span>
                ) : !heroItem.purchase ? (
                  <span
                    className={`h-2 w-2 rounded-full ${
                      activeTab === "manage" ? "bg-slate-950" : "bg-amber-400"
                    }`}
                    title="Purchase details missing"
                  />
                ) : null}
              </button>
            </div>
          </div>

          {!activeDetail && loading && (
            <div className="min-h-[240px]" aria-busy="true" />
          )}

          {/* Overview Tab (Unified Open Canvas with Hairline Dividers) */}
          {activeDetail && activeTab === "overview" && (
            <div
              key="overview"
              className={`${subTabAnimClass} grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-0`}
            >
              <div className="space-y-7 lg:col-span-7 lg:border-r lg:border-white/10 lg:pr-8">
                {/* Tracklist */}
                <section>
                  <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
                    <Music2 className="h-4 w-4 text-amber-400" />
                    Tracklist ({activeDetail.tracklist.filter((t) => t.type !== "heading").length})
                  </h2>
                  {activeDetail.tracklist.length > 0 ? (
                    <div className="divide-y divide-white/[0.06] text-xs">
                      {activeDetail.tracklist.map((t, i) =>
                        t.type === "heading" ? (
                          <div key={i} className="pb-1.5 pt-3 font-semibold text-amber-300">
                            {t.title}
                          </div>
                        ) : (
                          <div
                            key={i}
                            className="flex items-center justify-between gap-3 rounded-lg px-2 py-2 transition hover:bg-white/[0.04]"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <span className="w-8 shrink-0 font-mono text-[11px] text-slate-500">
                                {t.position}
                              </span>
                              <span className="truncate text-slate-200">{t.title}</span>
                            </div>
                            <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                              {t.duration}
                            </span>
                          </div>
                        ),
                      )}
                    </div>
                  ) : (
                    <p className="py-6 text-center text-xs text-slate-500">
                      No tracklist metadata synced yet.
                    </p>
                  )}
                </section>

                {/* Videos */}
                {activeDetail.videos.length > 0 && (
                  <section className="border-t border-white/10 pt-6">
                    <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
                      <Video className="h-4 w-4 text-amber-400" />
                      Videos ({activeDetail.videos.length})
                    </h2>
                    <div className="space-y-1 text-xs">
                      {activeDetail.videos.slice(0, 12).map((v, i) => (
                        <a
                          key={i}
                          href={v.url}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-slate-300 transition hover:bg-white/[0.05] hover:text-amber-300"
                        >
                          <span className="truncate">{v.title || v.url}</span>
                          <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                        </a>
                      ))}
                    </div>
                  </section>
                )}
              </div>

              <div className="space-y-7 lg:col-span-5 lg:pl-8">
                {/* Price History */}
                <section>
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-white">Price History</h2>
                    <span className="text-[11px] text-slate-400">
                      {chartData.length} snapshot{chartData.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className="rounded-2xl border border-white/[0.07] bg-[#0b0d12]/45 p-4">
                    {chartData.length >= 2 ? (
                      <DrawerPriceChart
                        data={chartData}
                        gradientId="relPriceGrad"
                        strokeColor={palette?.accent || "#f59e0b"}
                        referenceValue={activeDetail.purchase?.price_usd ?? null}
                        referenceLabel={
                          activeDetail.purchase
                            ? `Paid ${formatUsd(activeDetail.purchase.price_usd)}`
                            : undefined
                        }
                        formatXAxis={formatMonthDay}
                      />
                    ) : (
                      <p className="py-6 text-center text-xs text-slate-500">
                        Not enough price snapshots yet for a chart.
                      </p>
                    )}
                  </div>
                </section>

                {/* Pressing & Ownership Summary */}
                <section className="space-y-4 border-t border-white/10 pt-6">
                  <div className="flex items-center justify-between">
                    <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                      <Disc3 className="h-4 w-4 text-amber-400" />
                      Pressing & Ownership
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab("manage")}
                      className="text-xs font-medium text-amber-400 hover:text-amber-300"
                    >
                      Edit Record & Ledger →
                    </button>
                  </div>

                  <dl className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl border border-white/[0.07] bg-[#0b0d12]/45 p-3">
                      <dt className="text-[10px] uppercase tracking-wider text-slate-500">
                        Media / Sleeve
                      </dt>
                      <dd className="mt-1 font-medium text-slate-200">
                        {activeDetail.media_condition || "Unset"} /{" "}
                        {activeDetail.sleeve_condition || "Unset"}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-white/[0.07] bg-[#0b0d12]/45 p-3">
                      <dt className="text-[10px] uppercase tracking-wider text-slate-500">Folder</dt>
                      <dd className="mt-1 font-medium text-slate-200">{currentFolderName}</dd>
                    </div>
                    <div className="rounded-xl border border-white/[0.07] bg-[#0b0d12]/45 p-3">
                      <dt className="text-[10px] uppercase tracking-wider text-slate-500">
                        Retailer & Date
                      </dt>
                      <dd className="mt-1 font-medium text-slate-200">
                        {activeDetail.purchase
                          ? `${activeDetail.purchase.retailer} · ${formatDateShort(activeDetail.purchase.purchase_date)}`
                          : "No purchase logged"}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-white/[0.07] bg-[#0b0d12]/45 p-3">
                      <dt className="text-[10px] uppercase tracking-wider text-slate-500">
                        Receipts
                      </dt>
                      <dd className="mt-1 flex flex-wrap items-center gap-1.5 font-medium text-slate-200">
                        {receiptsCount > 0 ? (
                          <span>
                            {receiptsCount} archived
                          </span>
                        ) : activeDetail.purchase?.no_receipt ? (
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-200">
                            In-person / No receipt
                          </span>
                        ) : (
                          <span className="text-slate-500">None</span>
                        )}
                      </dd>
                    </div>
                  </dl>

                  {receiptsCount > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {(activeDetail.receipts ?? []).map((rc) => (
                        <a
                          key={rc.id}
                          href={rc.file_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0b0d12]/50 px-2.5 py-1.5 text-[11px] text-sky-300 hover:border-sky-400/50 hover:text-sky-200"
                        >
                          <FileText className="h-3 w-3 shrink-0" />
                          <span className="max-w-[200px] truncate">{rc.filename}</span>
                          <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-70" />
                        </a>
                      ))}
                    </div>
                  )}

                  {(activeDetail.notes_text || activeDetail.purchase?.notes) && (
                    <div className="space-y-2 border-t border-white/10 pt-3 text-xs">
                      {activeDetail.purchase?.notes && (
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            Purchase Notes
                          </div>
                          <p className="mt-0.5 whitespace-pre-wrap text-slate-300">
                            {activeDetail.purchase.notes}
                          </p>
                        </div>
                      )}
                      {activeDetail.notes_text && (
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            Discogs Notes
                          </div>
                          <p className="mt-0.5 whitespace-pre-wrap text-slate-300">
                            {activeDetail.notes_text}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {activeDetail.identifiers.length > 0 && (
                    <div className="space-y-1.5 border-t border-white/10 pt-3">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        Identifiers
                      </div>
                      <div className="flex flex-wrap gap-1.5 text-[10px]">
                        {activeDetail.identifiers.slice(0, 8).map((ident, idx) => (
                          <span
                            key={`${ident.type}-${ident.value}-${idx}`}
                            className="rounded bg-[#0b0d12]/50 px-2 py-0.5 font-mono text-slate-400 ring-1 ring-white/[0.08]"
                          >
                            {ident.type}: {ident.value}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}

          {/* Manage & Ledger Tab (Unified Open Canvas with Center Divider) */}
          {activeDetail && activeTab === "manage" && (
            <div
              key="manage"
              className={`${subTabAnimClass} grid grid-cols-1 gap-8 md:grid-cols-2 md:gap-0`}
            >
              {/* Left Column: Purchase Ledger + Archived Receipts */}
              <div className="space-y-7 md:border-r md:border-white/10 md:pr-8">
                <section>
                  <h2 className="mb-3 text-sm font-semibold text-white">
                    Purchase Ledger (Local)
                  </h2>
                  <form onSubmit={handleSavePurchase} className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="block">
                        <span className="text-[11px] text-slate-400">Paid Total (USD)</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={paidUsd}
                          onChange={(e) => setPaidUsd(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-[#0b0d12]/75 px-3 py-2 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                          placeholder="0.00"
                        />
                      </label>
                      <label className="block">
                        <span className="text-[11px] text-slate-400">Retailer</span>
                        <input
                          type="text"
                          required
                          list="retailer-options"
                          value={retailer}
                          onChange={(e) => setRetailer(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-[#0b0d12]/75 px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                          placeholder="e.g. Laced Records"
                        />
                        <datalist id="retailer-options">
                          {retailers.map((r) => (
                            <option key={r} value={r} />
                          ))}
                        </datalist>
                      </label>
                      <label className="block">
                        <span className="text-[11px] text-slate-400">Purchase Date</span>
                        <input
                          type="date"
                          value={purchaseDate}
                          onChange={(e) => setPurchaseDate(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-[#0b0d12]/75 px-3 py-2 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                        />
                      </label>
                    </div>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Purchase Notes</span>
                      <input
                        type="text"
                        value={purchaseNotes}
                        onChange={(e) => setPurchaseNotes(e.target.value)}
                        placeholder="Order #, shipping breakdown, condition..."
                        className="mt-1 w-full rounded-lg border border-white/15 bg-[#0b0d12]/75 px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                      />
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={noReceipt}
                        onChange={(e) => setNoReceipt(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-white/20 bg-[#0b0d12]/75 accent-amber-500"
                      />
                      In-person / no receipt expected
                    </label>
                    <FxShippingCalc
                      fxRates={fxRates}
                      onApply={(usd, snippet, currency, origAmt) => {
                        setPaidUsd(usd.toFixed(2));
                        setPurchaseCurrency(currency);
                        setOrigAmount(origAmt);
                        if (snippet) {
                          setPurchaseNotes((prev) => (prev ? `${prev} | ${snippet}` : snippet));
                        }
                      }}
                    />
                    <div className="flex items-center justify-between pt-1">
                      {activeDetail.purchase ? (
                        <button
                          type="button"
                          onClick={handleClearPurchase}
                          disabled={savingPurchase}
                          className="text-xs text-rose-400 hover:text-rose-300"
                        >
                          Clear purchase entry
                        </button>
                      ) : (
                        <span />
                      )}
                      <button
                        type="submit"
                        disabled={savingPurchase}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {savingPurchase ? "Saving..." : "Save Purchase"}
                      </button>
                    </div>
                  </form>
                </section>

                {/* Archived Receipts & Order Details */}
                {(activeDetail.receipts ?? []).length > 0 && (
                  <section className="border-t border-white/10 pt-6">
                    <div className="mb-3 flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-white">
                        Archived Receipts & Order Details ({(activeDetail.receipts ?? []).length})
                      </h2>
                    </div>
                    <div className="space-y-2.5">
                      {(activeDetail.receipts ?? []).map((receipt) => {
                        const isPdf = receipt.content_type === "application/pdf";
                        const isEditingRc = editingReceiptId === receipt.receipt_id;
                        const isSavingRc = savingReceiptId === receipt.receipt_id;
                        const parseOptNum = (raw: string): number | null => {
                          const t = raw.trim();
                          if (!t) return null;
                          const n = Number(t);
                          if (!Number.isFinite(n) || n < 0) {
                            throw new Error("Receipt amounts must be non-negative numbers.");
                          }
                          return Math.round(n * 100) / 100;
                        };
                        return (
                          <div
                            key={receipt.id}
                            className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0b0d12]/50 p-3"
                          >
                            <div className="flex items-start gap-3">
                              <a
                                href={receipt.file_url}
                                target="_blank"
                                rel="noreferrer"
                                className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#2a3347] bg-[#131720] text-amber-300 hover:border-amber-400"
                              >
                                {isPdf ? (
                                  <FileText className="h-5 w-5" />
                                ) : (
                                  <img
                                    src={receipt.file_url}
                                    alt={receipt.filename}
                                    className="h-full w-full object-cover"
                                  />
                                )}
                              </a>
                              <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <a
                                    href={receipt.file_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex min-w-0 items-center gap-1 text-xs font-semibold text-sky-300 hover:text-sky-200"
                                  >
                                    <span className="truncate">{receipt.filename}</span>
                                    <ExternalLink className="h-3 w-3 shrink-0" />
                                  </a>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      aria-label={`Edit receipt ${receipt.filename}`}
                                      disabled={
                                        removingReceiptId !== null || savingReceiptId !== null
                                      }
                                      onClick={() => {
                                        setError(null);
                                        if (isEditingRc) {
                                          setEditingReceiptId(null);
                                          return;
                                        }
                                        setEditingReceiptId(receipt.receipt_id);
                                        setRcDate(receipt.purchase_date ?? "");
                                        setRcCurrency(receipt.currency ?? "");
                                        setRcItemPrice(
                                          receipt.item_price != null
                                            ? String(receipt.item_price)
                                            : "",
                                        );
                                        setRcShipping(
                                          receipt.shipping_cost != null
                                            ? String(receipt.shipping_cost)
                                            : "",
                                        );
                                        setRcTax(
                                          receipt.tax_amount != null
                                            ? String(receipt.tax_amount)
                                            : "",
                                        );
                                        setRcOrderTotal(
                                          receipt.order_total != null
                                            ? String(receipt.order_total)
                                            : "",
                                        );
                                        setRcOrderNumber(receipt.order_number ?? "");
                                        setRcRetailer(receipt.retailer_detected ?? "");
                                      }}
                                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] disabled:opacity-40 ${
                                        isEditingRc
                                          ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                                          : "border-[#2a3347] text-slate-300 hover:border-amber-500/40 hover:text-white"
                                      }`}
                                    >
                                      <Pencil className="h-3 w-3" />
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`Remove receipt ${receipt.filename}`}
                                      disabled={
                                        removingReceiptId !== null || savingReceiptId !== null
                                      }
                                      onClick={async () => {
                                        setRemovingReceiptId(receipt.receipt_id);
                                        setError(null);
                                        try {
                                          await api.deleteReleaseReceipt(
                                            activeDetail.release_id,
                                            receipt.receipt_id,
                                          );
                                          setDetail((prev) =>
                                            prev
                                              ? {
                                                  ...prev,
                                                  receipts: (prev.receipts ?? []).filter(
                                                    (r) => r.receipt_id !== receipt.receipt_id,
                                                  ),
                                                }
                                              : prev,
                                          );
                                          if (editingReceiptId === receipt.receipt_id) {
                                            setEditingReceiptId(null);
                                          }
                                          showToast("Receipt unlinked");
                                        } catch (err) {
                                          setError(
                                            err instanceof Error
                                              ? err.message
                                              : "Failed to unlink receipt",
                                          );
                                        } finally {
                                          setRemovingReceiptId(null);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 rounded-md border border-[#2a3347] px-2 py-0.5 text-[10px] text-slate-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                      Remove
                                    </button>
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                  {receipt.order_number && (
                                    <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-200">
                                      Order #{receipt.order_number}
                                    </span>
                                  )}
                                  {receipt.purchase_date && (
                                    <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                      Date {receipt.purchase_date}
                                    </span>
                                  )}
                                  {receipt.retailer_detected && (
                                    <span className="rounded bg-[#171c28] px-1.5 py-0.5 text-slate-300">
                                      {receipt.retailer_detected}
                                    </span>
                                  )}
                                  {receipt.item_price != null && (
                                    <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                      Item {formatReceiptAmount(receipt.item_price, receipt.currency)}
                                    </span>
                                  )}
                                  {receipt.shipping_cost != null && (
                                    <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                      Ship{" "}
                                      {formatReceiptAmount(receipt.shipping_cost, receipt.currency)}
                                    </span>
                                  )}
                                  {receipt.tax_amount != null && (
                                    <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-slate-300">
                                      Tax {formatReceiptAmount(receipt.tax_amount, receipt.currency)}
                                    </span>
                                  )}
                                  {receipt.order_total != null && (
                                    <span className="rounded bg-[#171c28] px-1.5 py-0.5 font-mono text-emerald-300">
                                      Total{" "}
                                      {formatReceiptAmount(receipt.order_total, receipt.currency)}
                                    </span>
                                  )}
                                </div>
                                {receipt.evidence && (
                                  <p className="text-[11px] italic text-slate-500">
                                    “{receipt.evidence}”
                                  </p>
                                )}
                              </div>
                            </div>

                            {isEditingRc && (
                              <form
                                onSubmit={async (e) => {
                                  e.preventDefault();
                                  setError(null);
                                  let payload;
                                  try {
                                    payload = {
                                      purchase_date: rcDate.trim() || null,
                                      currency: rcCurrency.trim() || null,
                                      item_price: parseOptNum(rcItemPrice),
                                      shipping_cost: parseOptNum(rcShipping),
                                      tax_amount: parseOptNum(rcTax),
                                      order_total: parseOptNum(rcOrderTotal),
                                      order_number: rcOrderNumber.trim() || null,
                                      retailer_detected: rcRetailer.trim() || null,
                                    };
                                  } catch (err) {
                                    setError(
                                      err instanceof Error
                                        ? err.message
                                        : "Invalid receipt values",
                                    );
                                    return;
                                  }
                                  setSavingReceiptId(receipt.receipt_id);
                                  try {
                                    const updated = await api.updateReleaseReceipt(
                                      activeDetail.release_id,
                                      receipt.receipt_id,
                                      payload,
                                    );
                                    setDetail((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            receipts: (prev.receipts ?? []).map((r) =>
                                              r.receipt_id === receipt.receipt_id ? updated : r,
                                            ),
                                          }
                                        : prev,
                                    );
                                    setEditingReceiptId(null);
                                    showToast("Receipt details updated");
                                  } catch (err) {
                                    setError(
                                      err instanceof Error
                                        ? err.message
                                        : "Failed to update receipt details",
                                    );
                                  } finally {
                                    setSavingReceiptId(null);
                                  }
                                }}
                                className="space-y-2 border-t border-[#222938] pt-2.5"
                              >
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                  <label className="block">
                                    <span className="text-[10px] text-slate-400">Date</span>
                                    <input
                                      type="date"
                                      value={rcDate}
                                      onChange={(e) => setRcDate(e.target.value)}
                                      className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="text-[10px] text-slate-400">Currency</span>
                                    <input
                                      type="text"
                                      placeholder="USD"
                                      value={rcCurrency}
                                      onChange={(e) => setRcCurrency(e.target.value)}
                                      className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="text-[10px] text-slate-400">Item Price</span>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={rcItemPrice}
                                      onChange={(e) => setRcItemPrice(e.target.value)}
                                      className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="text-[10px] text-slate-400">Shipping</span>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={rcShipping}
                                      onChange={(e) => setRcShipping(e.target.value)}
                                      className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="text-[10px] text-slate-400">Tax</span>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={rcTax}
                                      onChange={(e) => setRcTax(e.target.value)}
                                      className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="text-[10px] text-slate-400">Order Total</span>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={rcOrderTotal}
                                      onChange={(e) => setRcOrderTotal(e.target.value)}
                                      className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="text-[10px] text-slate-400">Order #</span>
                                    <input
                                      type="text"
                                      value={rcOrderNumber}
                                      onChange={(e) => setRcOrderNumber(e.target.value)}
                                      className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 font-mono text-xs text-white focus:border-amber-500 focus:outline-none"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="text-[10px] text-slate-400">Retailer</span>
                                    <input
                                      type="text"
                                      value={rcRetailer}
                                      onChange={(e) => setRcRetailer(e.target.value)}
                                      className="mt-0.5 w-full rounded-lg border border-[#2a3347] bg-[#131720] px-2 py-1 text-xs text-white focus:border-amber-500 focus:outline-none"
                                    />
                                  </label>
                                </div>
                                <div className="flex items-center justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setEditingReceiptId(null)}
                                    className="rounded-lg border border-[#2a3347] px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={isSavingRc}
                                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                                  >
                                    <Check className="h-3 w-3" />
                                    {isSavingRc ? "Saving..." : "Save"}
                                  </button>
                                </div>
                              </form>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>

              {/* Right Column: Discogs Live Editor */}
              <section className="h-fit md:pl-8">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-white">Discogs Entry (Live Sync)</h2>
                  {!discogsConfigured && (
                    <span className="text-[11px] text-amber-400">Token not configured</span>
                  )}
                </div>

                <div className="space-y-3.5">
                  <div>
                    <span className="text-[11px] text-slate-400">Rating</span>
                    <div className="mt-1 flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          aria-label={`Rate ${star} stars`}
                          onClick={() => setRating(rating === star ? 0 : star)}
                          className="rounded p-1 hover:bg-white/10"
                        >
                          <Star
                            className={`h-5 w-5 ${
                              star <= rating
                                ? "fill-amber-400 text-amber-400"
                                : "text-slate-600"
                            }`}
                          />
                        </button>
                      ))}
                      {rating > 0 && (
                        <button
                          type="button"
                          onClick={() => setRating(0)}
                          className="ml-2 text-[11px] text-slate-500 hover:text-slate-300"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Media Condition</span>
                      <select
                        value={mediaCond}
                        onChange={(e) => setMediaCond(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-[#0b0d12]/75 px-2.5 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                      >
                        <option value="">Unset</option>
                        {mediaOpts.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Sleeve Condition</span>
                      <select
                        value={sleeveCond}
                        onChange={(e) => setSleeveCond(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-[#0b0d12]/75 px-2.5 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                      >
                        <option value="">Unset</option>
                        {sleeveOpts.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-[11px] text-slate-400">Folder</span>
                      <select
                        value={folderId}
                        onChange={(e) => setFolderId(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-[#0b0d12]/75 px-2.5 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                      >
                        {writableFolders.map((f) => (
                          <option key={f.folder_id} value={f.folder_id}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="block">
                    <span className="text-[11px] text-slate-400">Discogs Notes (Field 3)</span>
                    <textarea
                      rows={4}
                      value={notesText}
                      onChange={(e) => setNotesText(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-white/15 bg-[#0b0d12]/75 px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                    />
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      disabled={!discogsConfigured}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 px-3 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/10 disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove from Discogs
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveDiscogs}
                      disabled={savingDiscogs || !discogsConfigured}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {savingDiscogs ? "Syncing..." : "Save to Discogs"}
                    </button>
                  </div>
                </div>
              </section>
            </div>
          )}
          </div>
        </>
      )}

      </div>

      <CoverPickerModal
        open={coverPickerOpen}
        release={activeDetail}
        onUpdated={() => {
          if (activeDetail) {
            api
              .getRelease(activeDetail.release_id)
              .then((refreshed) => {
                setDetail(refreshed);
                if (refreshed.cover_palette) {
                  setPalette(refreshed.cover_palette);
                } else {
                  setPalette(null);
                  api
                    .getCoverPalette(activeDetail.release_id)
                    .then((res) => {
                      if (res.palette) setPalette(res.palette);
                    })
                    .catch(() => {});
                }
              })
              .catch(() => {});
          }
          onChanged();
          showToast("Cover updated");
        }}
        onClose={() => setCoverPickerOpen(false)}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="Remove from Discogs Collection?"
        description={`This will permanently remove "${activeDetail?.title ?? heroItem?.title ?? ""}" from your Discogs collection and local cache.`}
        confirmLabel="Remove"
        busy={deleting}
        onConfirm={handleDeleteRelease}
        onCancel={() => setConfirmDelete(false)}
        extra={
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={deleteAlsoPurchase}
              onChange={(e) => setDeleteAlsoPurchase(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 accent-rose-500"
            />
            Also delete local purchase ledger record
          </label>
        }
      />
    </div>
  );
}
