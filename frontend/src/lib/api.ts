import type {
  AIAssistProgress,
  AIAssistRequest,
  AppSettings,
  ApplyPreviewAlbumInput,
  AuthStatusResponse,
  CollectionResponse,
  CoverCandidatesResponse,
  CoverOverrideResponse,
  CoverPaletteResponse,
  CoverPalettesResponse,
  DirectReceiptAttachInput,
  DirectReceiptAttachResponse,
  DiscogsReleasePreview,
  DiscogsSearchResult,
  DiscogsUpdateInput,
  EditionBackfillResponse,
  InboxItem,
  InnerSleeve,
  JobType,
  LlmSettingsUpdateInput,
  LlmStatusResponse,
  LlmTestResponse,
  ManualTriageMatchInput,
  MediaArtAIReviewResponse,
  MediaArtAIAssistPreviewResponse,
  MediaArtAIAssistRequest,
  MediaArtAIScanRequest,
  MediaArtAIScanResponse,
  MediaArtCategory,
  MediaArtAutofitAllResponse,
  MediaArtAutofitInput,
  MediaArtAutofitResponse,
  MediaArtCropInput,
  MediaArtOrderInput,
  MediaArtReleaseAIScanStatusResponse,
  MediaArtSlotsResponse,
  MediaArtStateResponse,
  MediaArtStatusResponse,
  MediaTriageDismissResponse,
  MediaTriageDismissScope,
  OrderType,
  PortfolioStats,
  PreorderArriveInput,
  PreorderArriveResponse,
  PreorderLinkInput,
  PreorderRecord,
  PreorderStatus,
  PressingOverrideInput,
  PressingOverrideResponse,
  PreviewSearchResponse,
  PreviewSongSearchResponse,
  PreviewStatusResponse,
  PreviewStorefront,
  PlexServer,
  PlexStatus,
  PurchaseInput,
  PurchaseRecord,
  ReceiptDetailsUpdateInput,
  ReleaseDetail,
  ReleaseEditionInput,
  ReleaseEditionResponse,
  ReleaseReceiptRecord,
  ReleaseSeriesResponse,
  ResolvePreviewResponse,
  ScreenshotTriageResponse,
  SeriesAutoTagResponse,
  SeriesMediaType,
  SeriesRenameResponse,
  SeriesStatusResponse,
  SetTrackPreviewInput,
  SyncRunRecord,
  SyncStatus,
  TelegramNotificationStatus,
  TelegramTestResponse,
  TriagePreorderApplyItem,
  TriagePreorderDraftCreateInput,
  TriagePreorderDraftSplitInput,
  TriagePreorderDraftUpdateInput,
  TriageQueueStateResponse,
  TriageScope,
  TriageStatusResponse,
  UnassignedRecord,
  WantlistAlertRecord,
  WantlistDetail,
  WantlistItem,
  WantlistMonitorStatus,
  WantlistSyncResponse,
  WantlistWatchUpdate,
  YearInVinylNarrative,
  YearInVinylResponse,
} from "../types";
import type { ShowcaseStatusResponse } from "../showcaseTypes";

const CSRF_COOKIE_NAME = "vinyl_csrf";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const TRIAGE_DISMISSALS_CHANGED_EVENT = "vinyl:triage-dismissals-changed";

export function notifyTriageDismissalsChanged(
  dismissals: Record<string, MediaTriageDismissScope[]>,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<Record<string, MediaTriageDismissScope[]>>(
      TRIAGE_DISMISSALS_CHANGED_EVENT,
      { detail: dismissals },
    ),
  );
}

let csrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setCsrfToken(token: string | null) {
  csrfToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

function readCookie(name: string): string | null {
  if (typeof document === "undefined" || !document.cookie) return null;
  const prefix = `${name}=`;
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const headers: Record<string, string> = {
    ...(init?.body ? { "Content-Type": "application/json" } : {}),
    ...((init?.headers as Record<string, string> | undefined) || {}),
  };
  if (MUTATING_METHODS.has(method) && !path.startsWith("/api/auth/login")) {
    const token = csrfToken || readCookie(CSRF_COOKIE_NAME);
    if (token && !headers["X-CSRF-Token"]) {
      headers["X-CSRF-Token"] = token;
    }
  }
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) message = String(data.detail);
    } catch {
      // ignore non-json error body
    }
    if (res.status === 401 && !path.startsWith("/api/auth/") && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw new ApiError(message, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  getAuthStatus: async () => {
    const status = await request<AuthStatusResponse>("/api/auth/status");
    setCsrfToken(status.csrf_token || readCookie(CSRF_COOKIE_NAME));
    return status;
  },
  login: async (username: string, password: string) => {
    const status = await request<AuthStatusResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    setCsrfToken(status.csrf_token || readCookie(CSRF_COOKIE_NAME));
    return status;
  },
  logout: async () => {
    await request<{ status: string }>("/api/auth/logout", { method: "POST" });
    setCsrfToken(null);
  },

  getCollection: () => request<CollectionResponse>("/api/collection"),
  lookupSandboxDiscogs: (ref: string) =>
    request<ReleaseDetail>(`/api/collection/sandbox/discogs?ref=${encodeURIComponent(ref.trim())}`),
  getRelease: (releaseId: number) => request<ReleaseDetail>(`/api/collection/${releaseId}`),
  updateDiscogs: (releaseId: number, payload: DiscogsUpdateInput) =>
    request<ReleaseDetail>(`/api/collection/${releaseId}/discogs`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteRelease: (releaseId: number, deletePurchase = false) =>
    request<void>(`/api/collection/${releaseId}?delete_purchase=${deletePurchase}`, {
      method: "DELETE",
    }),
  upsertPurchase: (releaseId: number, payload: PurchaseInput) =>
    request<PurchaseRecord>(`/api/collection/${releaseId}/purchase`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deletePurchase: (releaseId: number) =>
    request<void>(`/api/collection/${releaseId}/purchase`, { method: "DELETE" }),
  attachReleaseReceipt: (releaseId: number, payload: DirectReceiptAttachInput) =>
    request<DirectReceiptAttachResponse>(`/api/collection/${releaseId}/receipts`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateReleaseReceipt: (
    releaseId: number,
    receiptId: number,
    payload: ReceiptDetailsUpdateInput,
  ) =>
    request<ReleaseReceiptRecord>(`/api/collection/${releaseId}/receipts/${receiptId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteReleaseReceipt: (releaseId: number, receiptId: number) =>
    request<void>(`/api/collection/${releaseId}/receipts/${receiptId}`, { method: "DELETE" }),

  getPressingOverride: (releaseId: number) =>
    request<PressingOverrideResponse>(`/api/collection/${releaseId}/pressing`),
  upsertPressingOverride: (releaseId: number, payload: PressingOverrideInput) =>
    request<PressingOverrideResponse>(`/api/collection/${releaseId}/pressing`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deletePressingOverride: (releaseId: number) =>
    request<PressingOverrideResponse>(`/api/collection/${releaseId}/pressing`, {
      method: "DELETE",
    }),

  getReleaseEdition: (releaseId: number) =>
    request<ReleaseEditionResponse>(`/api/collection/${releaseId}/edition`),
  upsertReleaseEdition: (releaseId: number, payload: ReleaseEditionInput) =>
    request<ReleaseEditionResponse>(`/api/collection/${releaseId}/edition`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteReleaseEdition: (releaseId: number) =>
    request<ReleaseEditionResponse>(`/api/collection/${releaseId}/edition`, {
      method: "DELETE",
    }),
  backfillReleaseEditions: (dryRun = true) =>
    request<EditionBackfillResponse>(`/api/collection/editions/backfill?dry_run=${dryRun}`, {
      method: "POST",
    }),

  getReleaseImages: (releaseId: number, signal?: AbortSignal) =>
    request<{ url: string; thumbnail: string }[]>(`/api/covers/${releaseId}/release-images`, { signal }),
  setMediaArtHidden: (releaseId: number, hidden: boolean) =>
    request<MediaArtStateResponse>(`/api/covers/${releaseId}/media-art`, {
      method: "PUT",
      body: JSON.stringify({ hidden }),
    }),
  setMediaTriageDismissed: (
    releaseId: number,
    payload: { dismissed: boolean; scopes: MediaTriageDismissScope[]; reason?: string },
  ) =>
    request<MediaTriageDismissResponse>(`/api/covers/${releaseId}/triage-dismiss`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  getMediaArtStatus: (model?: string) =>
    request<MediaArtStatusResponse>(
      `/api/covers/media-art/status${model ? `?model=${encodeURIComponent(model)}` : ""}`,
    ),
  getMediaArtAiReview: () =>
    request<MediaArtAIReviewResponse>("/api/covers/media-art/ai-review"),
  previewMediaArtAiAssist: (payload: MediaArtAIAssistRequest = {}) =>
    request<MediaArtAIAssistPreviewResponse>("/api/covers/media-art/ai-assist/preview", {
      method: "POST",
      body: JSON.stringify({
        scope: payload.scope ?? "missing",
        ...(payload.model ? { model: payload.model } : {}),
        ...(payload.targets ? { targets: payload.targets } : {}),
        ...(payload.preserve_manual !== undefined
          ? { preserve_manual: payload.preserve_manual }
          : {}),
        ...(payload.only_gatefold_tagged !== undefined
          ? { only_gatefold_tagged: payload.only_gatefold_tagged }
          : {}),
        ...(payload.release_ids ? { release_ids: payload.release_ids } : {}),
      }),
    }),
  startMediaArtAiAssist: (payload: MediaArtAIAssistRequest = {}) =>
    request<MediaArtStatusResponse>("/api/covers/media-art/ai-assist", {
      method: "POST",
      body: JSON.stringify({
        scope: payload.scope ?? "missing",
        ...(payload.model ? { model: payload.model } : {}),
        ...(payload.targets ? { targets: payload.targets } : {}),
        ...(payload.preserve_manual !== undefined
          ? { preserve_manual: payload.preserve_manual }
          : {}),
        ...(payload.only_gatefold_tagged !== undefined
          ? { only_gatefold_tagged: payload.only_gatefold_tagged }
          : {}),
        ...(payload.release_ids ? { release_ids: payload.release_ids } : {}),
      }),
    }),
  cancelMediaArtAiAssist: () =>
    request<MediaArtStatusResponse>("/api/covers/media-art/ai-assist/cancel", {
      method: "POST",
    }),
  aiScanReleaseMediaArt: (releaseId: number, payload?: string | MediaArtAIScanRequest) => {
    const body: MediaArtAIScanRequest =
      typeof payload === "string" ? { model: payload } : (payload ?? {});
    return request<MediaArtAIScanResponse>(`/api/covers/${releaseId}/media-art/ai-scan`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  startReleaseMediaArtAIScan: (
    releaseId: number,
    payload?: string | MediaArtAIScanRequest,
  ) => {
    const body: MediaArtAIScanRequest =
      typeof payload === "string" ? { model: payload } : (payload ?? {});
    return request<MediaArtReleaseAIScanStatusResponse>(
      `/api/covers/${releaseId}/media-art/ai-scan/start`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },
  getReleaseMediaArtAIScanStatus: (releaseId: number) =>
    request<MediaArtReleaseAIScanStatusResponse>(
      `/api/covers/${releaseId}/media-art/ai-scan/status`,
    ),
  getMediaArtSlots: (releaseId: number) =>
    request<MediaArtSlotsResponse>(`/api/covers/${releaseId}/media-art/slots`),
  assignMediaArtSlot: (
    releaseId: number,
    payload: { category: MediaArtCategory; slot: number; image: string | null },
  ) =>
    request<MediaArtSlotsResponse>(`/api/covers/${releaseId}/media-art/slot`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  cropMediaArtSlot: (releaseId: number, payload: MediaArtCropInput) =>
    request<MediaArtSlotsResponse>(`/api/covers/${releaseId}/media-art/crop`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  reorderMediaArtSlots: (releaseId: number, payload: MediaArtOrderInput) =>
    request<MediaArtSlotsResponse>(`/api/covers/${releaseId}/media-art/order`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  aiAutofitMediaArt: (releaseId: number, payload: MediaArtAutofitInput) =>
    request<MediaArtAutofitResponse>(`/api/covers/${releaseId}/media-art/ai-autofit`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  aiAutofitAllMediaArt: (releaseId: number, payload: { model?: string } = {}) =>
    request<MediaArtAutofitAllResponse>(`/api/covers/${releaseId}/media-art/ai-autofit-all`, {
      method: "POST",
      body: JSON.stringify(payload.model ? { model: payload.model } : {}),
    }),
  rescanMediaArt: (releaseId: number) =>
    request<MediaArtSlotsResponse>(`/api/covers/${releaseId}/media-art/rescan`, {
      method: "POST",
    }),
  setBackCover: (releaseId: number, imageUrl: string | null) =>
    request<{ release_id: number; back_cover_image: string | null; inner_sleeves?: InnerSleeve[] }>(
      `/api/covers/${releaseId}/back`,
      { method: "PUT", body: JSON.stringify({ image_url: imageUrl }) },
    ),
  setGatefold: (
    releaseId: number,
    imageUrl: string | null,
    rightImageUrl?: string,
    options?: { centerImageUrl?: string; panelCount?: 2 | 3 },
  ) =>
    request<{
      release_id: number;
      gatefold_image: string | null;
      gatefold_center_image?: string | null;
      gatefold_right_image?: string | null;
      gatefold_panels?: 2 | 3;
      gatefold_automatic?: boolean;
      inner_sleeves?: InnerSleeve[];
    }>(
      `/api/covers/${releaseId}/gatefold`,
      {
        method: "PUT",
        body: JSON.stringify({
          image_url: imageUrl,
          right_image_url: rightImageUrl,
          ...(options?.centerImageUrl !== undefined
            ? { center_image_url: options.centerImageUrl }
            : {}),
          ...(options?.panelCount !== undefined
            ? { panel_count: options.panelCount }
            : {}),
        }),
      },
    ),
  setInnerSleeve: (
    releaseId: number, disc: number, face: "front" | "back", imageUrl: string | null, automatic = false,
  ) =>
    request<InnerSleeve[]>(`/api/covers/${releaseId}/inner-sleeves/${disc}/${face}`, {
      method: "PUT", body: JSON.stringify({ image_url: imageUrl, automatic }),
    }),
  getCoverCandidates: (releaseId: number, query?: string) =>
    request<CoverCandidatesResponse>(
      `/api/covers/${releaseId}/candidates${query ? `?q=${encodeURIComponent(query)}` : ""}`,
    ),
  getCoverPalette: (releaseId: number) =>
    request<CoverPaletteResponse>(`/api/covers/${releaseId}/palette`),
  applyCover: (
    releaseId: number,
    payload: {
      source: "itunes" | "deezer" | "discogs_master" | "shopify" | "custom_url";
      source_url: string;
    },
  ) =>
    request<CoverOverrideResponse>(`/api/covers/${releaseId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  uploadCover: (
    releaseId: number,
    payload: { image_data_url: string; filename?: string },
  ) =>
    request<CoverOverrideResponse>(`/api/covers/${releaseId}/upload`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  resetCover: (releaseId: number) =>
    request<CoverOverrideResponse>(`/api/covers/${releaseId}`, {
      method: "DELETE",
    }),

  getStats: (limit = 10) => request<PortfolioStats>(`/api/stats?limit=${limit}`),
  getYearInVinyl: (year?: number | null, confirmedOnly = false) => {
    const params = new URLSearchParams();
    if (year !== undefined && year !== null) params.set("year", String(year));
    if (confirmedOnly) params.set("confirmed_only", "true");
    const qs = params.toString();
    return request<YearInVinylResponse>(`/api/stats/year-in-vinyl${qs ? `?${qs}` : ""}`);
  },
  generateYearInVinylNarrative: (
    year: number,
    body: { confirmed_only?: boolean; force?: boolean } = {},
  ) =>
    request<YearInVinylNarrative>(`/api/stats/year-in-vinyl/${year}/narrative`, {
      method: "POST",
      body: JSON.stringify({
        confirmed_only: Boolean(body.confirmed_only),
        force: Boolean(body.force),
      }),
    }),
  getCoverPalettes: () => request<CoverPalettesResponse>("/api/stats/palettes"),
  warmCoverPalettes: () =>
    request<{ total: number; cached: number; newly_extracted: number; failed: number }>(
      "/api/stats/palettes/warm",
      { method: "POST" },
    ),

  getInbox: () => request<InboxItem[]>("/api/purchases/inbox"),
  getRetailers: () => request<string[]>("/api/purchases/retailers"),
  getTriageStatus: () => request<TriageStatusResponse>("/api/purchases/triage/status"),
  triageScreenshot: (imageDataUrl: string) =>
    request<ScreenshotTriageResponse>("/api/purchases/triage/screenshot", {
      method: "POST",
      body: JSON.stringify({ image_data_url: imageDataUrl }),
    }),
  getTriageQueue: () => request<TriageQueueStateResponse>("/api/purchases/triage/queue"),
  enqueueTriageScreenshots: (
    images: Array<{ filename: string; image_data_url: string }>,
    scope: TriageScope = "missing_receipts",
  ) =>
    request<TriageQueueStateResponse>("/api/purchases/triage/queue", {
      method: "POST",
      body: JSON.stringify({ images, scope }),
    }),
  applyTriageMatches: (
    items: Array<{
      release_id: number;
      purchase_date: string;
      price_usd?: number;
      retailer?: string;
      notes?: string;
    }>,
  ) =>
    request<TriageQueueStateResponse>("/api/purchases/triage/queue/apply", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  createTriageMatch: (payload: ManualTriageMatchInput) =>
    request<TriageQueueStateResponse>("/api/purchases/triage/queue/matches", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTriageMatch: (releaseId: number, payload: ReceiptDetailsUpdateInput) =>
    request<TriageQueueStateResponse>(`/api/purchases/triage/queue/matches/${releaseId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  dismissTriageMatch: (releaseId: number) =>
    request<void>(`/api/purchases/triage/queue/matches/${releaseId}`, {
      method: "DELETE",
    }),
  createTriagePreorderDraft: (payload: TriagePreorderDraftCreateInput) =>
    request<TriageQueueStateResponse>("/api/purchases/triage/queue/preorders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  splitTriagePreorderDraft: (
    draftId: number,
    payload: TriagePreorderDraftSplitInput = {},
  ) =>
    request<TriageQueueStateResponse>(`/api/purchases/triage/queue/preorders/${draftId}/split`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTriagePreorderDraft: (
    draftId: number,
    payload: TriagePreorderDraftUpdateInput,
  ) =>
    request<TriageQueueStateResponse>(`/api/purchases/triage/queue/preorders/${draftId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  dismissTriagePreorderDraft: (draftId: number) =>
    request<void>(`/api/purchases/triage/queue/preorders/${draftId}`, {
      method: "DELETE",
    }),
  applyTriagePreorderDrafts: (items: TriagePreorderApplyItem[]) =>
    request<TriageQueueStateResponse>("/api/purchases/triage/queue/preorders/apply", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  promoteUnmatchedToPreorderDraft: (unmatchedId: number) =>
    request<TriageQueueStateResponse>(
      `/api/purchases/triage/queue/unmatched/${unmatchedId}/preorder`,
      { method: "POST" },
    ),
  clearTriageQueue: () =>
    request<TriageQueueStateResponse>("/api/purchases/triage/queue", {
      method: "DELETE",
    }),

  lookupDiscogsRelease: (q: string) =>
    request<DiscogsReleasePreview>(`/api/purchases/discogs/lookup?q=${encodeURIComponent(q)}`),
  searchDiscogsReleases: (q: string) =>
    request<DiscogsSearchResult[]>(`/api/purchases/discogs/search?q=${encodeURIComponent(q)}`),

  getPreorders: () => request<PreorderRecord[]>("/api/preorders"),
  createPreorder: (payload: {
    title: string;
    price_usd: number;
    retailer: string;
    order_date?: string | null;
    expected_ship_date?: string | null;
    order_number?: string | null;
    currency?: string | null;
    item_price?: number | null;
    shipping_cost?: number | null;
    tax_amount?: number | null;
    order_total?: number | null;
    receipt_id?: number | null;
    order_type?: OrderType;
    status?: PreorderStatus;
    notes?: string | null;
    linked_release_id?: number | null;
    linked_release_meta?: Record<string, unknown> | null;
  }) =>
    request<PreorderRecord>("/api/preorders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updatePreorder: (
    id: number,
    payload: Partial<{
      title: string;
      price_usd: number;
      retailer: string;
      order_date: string | null;
      expected_ship_date: string | null;
      order_number: string | null;
      currency: string | null;
      item_price: number | null;
      shipping_cost: number | null;
      tax_amount: number | null;
      order_total: number | null;
      receipt_id: number | null;
      order_type: OrderType;
      status: PreorderStatus;
      notes: string | null;
      linked_release_id: number | null;
      linked_release_meta: Record<string, unknown> | null;
    }>,
  ) =>
    request<PreorderRecord>(`/api/preorders/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  linkPreorderDiscogs: (id: number, payload: PreorderLinkInput) =>
    request<PreorderRecord>(`/api/preorders/${id}/link`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deletePreorder: (id: number) => request<void>(`/api/preorders/${id}`, { method: "DELETE" }),
  arrivePreorder: (id: number, payload: PreorderArriveInput) =>
    request<PreorderArriveResponse>(`/api/preorders/${id}/arrive`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getUnassigned: () => request<UnassignedRecord[]>("/api/unassigned"),
  createUnassigned: (payload: {
    title: string;
    price_usd: number;
    retailer: string;
    purchase_date?: string | null;
    notes?: string | null;
  }) =>
    request<UnassignedRecord>("/api/unassigned", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateUnassigned: (
    id: number,
    payload: Partial<{
      title: string;
      price_usd: number;
      retailer: string;
      purchase_date: string | null;
      notes: string | null;
    }>,
  ) =>
    request<UnassignedRecord>(`/api/unassigned/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteUnassigned: (id: number) => request<void>(`/api/unassigned/${id}`, { method: "DELETE" }),
  assignUnassigned: (
    id: number,
    payload: {
      release_id: number;
      price_usd?: number;
      retailer?: string;
      purchase_date?: string | null;
      notes?: string | null;
    },
  ) =>
    request<PurchaseRecord>(`/api/unassigned/${id}/assign`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getWantlist: () => request<WantlistItem[]>("/api/wantlist"),
  getWantlistStatus: () => request<WantlistMonitorStatus>("/api/wantlist/status"),
  syncWantlist: () =>
    request<WantlistSyncResponse>("/api/wantlist/sync", { method: "POST" }),
  getWantlistDetail: (releaseId: number) =>
    request<WantlistDetail>(`/api/wantlist/${releaseId}`),
  updateWantlistWatch: (releaseId: number, payload: WantlistWatchUpdate) =>
    request<WantlistDetail>(`/api/wantlist/${releaseId}/watch`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  refreshWantlistItem: (releaseId: number, silent = false) =>
    request<WantlistDetail>(`/api/wantlist/${releaseId}/refresh?silent=${silent}`, {
      method: "POST",
    }),
  refreshWantlistAll: (opts: { silent?: boolean; only_unpriced?: boolean } = {}) =>
    request<{ status: string; silent: boolean; only_unpriced: boolean }>(
      "/api/wantlist/refresh",
      {
        method: "POST",
        body: JSON.stringify({
          silent: Boolean(opts.silent),
          only_unpriced: Boolean(opts.only_unpriced),
        }),
      },
    ),
  getWantlistAlerts: (unacknowledgedOnly = false, limit = 100) =>
    request<WantlistAlertRecord[]>(
      `/api/wantlist/alerts?unacknowledged_only=${unacknowledgedOnly}&limit=${limit}`,
    ),
  ackWantlistAlert: (alertId: number) =>
    request<{ acknowledged: boolean }>(`/api/wantlist/alerts/${alertId}/ack`, {
      method: "POST",
    }),
  ackAllWantlistAlerts: () =>
    request<{ acknowledged: number }>("/api/wantlist/alerts/ack-all", {
      method: "POST",
    }),
  getWantlistNotificationStatus: () =>
    request<TelegramNotificationStatus>("/api/wantlist/notifications/status"),
  sendTestTelegramAlert: () =>
    request<TelegramTestResponse>("/api/wantlist/notifications/test", {
      method: "POST",
    }),
  sendTestDiscordAlert: () =>
    request<TelegramTestResponse>("/api/wantlist/notifications/discord/test", {
      method: "POST",
    }),
  deleteWantlistItem: (releaseId: number) =>
    request<void>(`/api/wantlist/${releaseId}`, { method: "DELETE" }),

  getSyncStatus: () => request<SyncStatus>("/api/sync/status"),
  triggerSync: (jobType: JobType) =>
    request<{ status: string; job_type: JobType }>("/api/sync/trigger", {
      method: "POST",
      body: JSON.stringify({ job_type: jobType }),
    }),
  getSyncRuns: (limit = 30) => request<SyncRunRecord[]>(`/api/sync/runs?limit=${limit}`),
  getSettings: () => request<AppSettings>("/api/settings"),
  updateSettings: (payload: Partial<AppSettings>) =>
    request<AppSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  getLlmStatus: () => request<LlmStatusResponse>("/api/llm/status"),
  updateLlmSettings: (payload: LlmSettingsUpdateInput) =>
    request<LlmStatusResponse>("/api/llm/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  testLlmConnection: (model?: string) =>
    request<LlmTestResponse>("/api/llm/test", {
      method: "POST",
      body: JSON.stringify(model ? { model } : {}),
    }),

  getSeriesStatus: () => request<SeriesStatusResponse>("/api/series/status"),
  autoTagSeries: (mode: "untagged" | "retag_ai" = "untagged") =>
    request<SeriesAutoTagResponse>("/api/series/auto-tag", {
      method: "POST",
      body: JSON.stringify({ mode }),
    }),
  setReleaseSeries: (
    releaseId: number,
    payload: { series_name: string | null; media_type?: SeriesMediaType },
  ) =>
    request<ReleaseSeriesResponse>(`/api/series/releases/${releaseId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  renameSeries: (payload: {
    old_name: string;
    new_name: string;
    media_type?: SeriesMediaType | null;
  }) =>
    request<SeriesRenameResponse>("/api/series/rename", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getShowcaseStatus: () => request<ShowcaseStatusResponse>("/api/showcase/status"),
  triggerShowcaseExport: () =>
    request<ShowcaseStatusResponse>("/api/showcase/export", { method: "POST" }),

  getPreviewStatus: () => request<PreviewStatusResponse>("/api/previews/status"),

  getPlexStatus: () => request<PlexStatus>("/api/plex"),
  startPlexSignIn: () =>
    request<{ pin_id: number; auth_url: string }>("/api/plex/pin", { method: "POST" }),
  checkPlexSignIn: (pinId: number) =>
    request<{ signed_in: boolean }>(`/api/plex/pin/${pinId}/check`, { method: "POST" }),
  listPlexServers: () => request<{ servers: PlexServer[] }>("/api/plex/servers"),
  selectPlexServer: (serverId: string) =>
    request<PlexStatus>("/api/plex/server", {
      method: "PUT",
      body: JSON.stringify({ server_id: serverId }),
    }),
  startPlexMatch: () => request<PlexStatus>("/api/plex/match", { method: "POST" }),
  setPlexPublicLinks: (publicLinks: boolean) =>
    request<PlexStatus>("/api/plex", {
      method: "PATCH",
      body: JSON.stringify({ public_links: publicLinks }),
    }),
  disconnectPlex: () => request<PlexStatus>("/api/plex", { method: "DELETE" }),
  searchPreviewAlbums: (
    query: string,
    storefront: PreviewStorefront = "us",
    limit = 8,
  ) =>
    request<PreviewSearchResponse>(
      `/api/previews/search?q=${encodeURIComponent(query)}&storefront=${encodeURIComponent(storefront)}&limit=${limit}`,
    ),
  searchPreviewSongs: (
    query: string,
    storefront: PreviewStorefront = "us",
    limit = 8,
  ) =>
    request<PreviewSongSearchResponse>(
      `/api/previews/search-songs?q=${encodeURIComponent(query)}&storefront=${encodeURIComponent(storefront)}&limit=${limit}`,
    ),
  getReleasePreviewTracks: (releaseId: number) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}/tracks`),
  resolveReleasePreviews: (releaseId: number) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}/resolve`, {
      method: "POST",
    }),
  applyPreviewAlbum: (releaseId: number, payload: ApplyPreviewAlbumInput) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}/apply-album`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  setTrackPreview: (
    releaseId: number,
    trackIndex: number,
    payload: SetTrackPreviewInput,
  ) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}/tracks/${trackIndex}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  clearTrackPreview: (releaseId: number, trackIndex: number) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}/tracks/${trackIndex}`, {
      method: "DELETE",
    }),
  clearReleasePreviews: (releaseId: number) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}`, {
      method: "DELETE",
    }),
  triggerPreviewBackfill: (force = false) =>
    request<PreviewStatusResponse>(`/api/previews/backfill?force=${force}`, {
      method: "POST",
    }),
  startPreviewAIAssist: (releaseId: number, payload: AIAssistRequest = {}) =>
    request<AIAssistProgress>(`/api/previews/${releaseId}/ai-assist`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getPreviewAIAssistStatus: () =>
    request<AIAssistProgress>("/api/previews/ai-assist/status"),
  cancelPreviewAIAssist: () =>
    request<AIAssistProgress>("/api/previews/ai-assist/cancel", {
      method: "POST",
    }),
  discardPreviewAIAssist: () =>
    request<AIAssistProgress>("/api/previews/ai-assist/discard", {
      method: "POST",
    }),
  applyPreviewAIAssist: (
    releaseId: number,
    payload: { track_indices: number[]; merge?: boolean },
  ) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}/ai-assist/apply`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  setReleasePreviewUnavailable: (releaseId: number, unavailable: boolean) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}/unavailable`, {
      method: "POST",
      body: JSON.stringify({ unavailable }),
    }),
  setReleaseExternalListenLink: (
    releaseId: number,
    payload: { url: string | null; label?: string | null },
  ) =>
    request<ResolvePreviewResponse>(`/api/previews/${releaseId}/external-link`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
};
