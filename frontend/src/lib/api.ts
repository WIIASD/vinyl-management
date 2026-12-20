import type {
  AppSettings,
  CollectionResponse,
  CoverCandidatesResponse,
  CoverOverrideResponse,
  DiscogsUpdateInput,
  InboxItem,
  JobType,
  PortfolioStats,
  PreorderRecord,
  PreorderStatus,
  PurchaseInput,
  PurchaseRecord,
  ReleaseDetail,
  SyncRunRecord,
  SyncStatus,
  UnassignedRecord,
  WantlistAlertRecord,
  WantlistDetail,
  WantlistItem,
  WantlistMonitorStatus,
  WantlistWatchUpdate,
} from "../types";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) message = String(data.detail);
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(message, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  getCollection: () => request<CollectionResponse>("/api/collection"),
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

  getCoverCandidates: (releaseId: number, query?: string) =>
    request<CoverCandidatesResponse>(
      `/api/covers/${releaseId}/candidates${query ? `?q=${encodeURIComponent(query)}` : ""}`,
    ),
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
  resetCover: (releaseId: number) =>
    request<CoverOverrideResponse>(`/api/covers/${releaseId}`, {
      method: "DELETE",
    }),

  getStats: (limit = 10) => request<PortfolioStats>(`/api/stats?limit=${limit}`),

  getInbox: () => request<InboxItem[]>("/api/purchases/inbox"),
  getRetailers: () => request<string[]>("/api/purchases/retailers"),

  getPreorders: () => request<PreorderRecord[]>("/api/preorders"),
  createPreorder: (payload: {
    title: string;
    price_usd: number;
    retailer: string;
    order_date?: string | null;
    status?: PreorderStatus;
    notes?: string | null;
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
      status: PreorderStatus;
      notes: string | null;
    }>,
  ) =>
    request<PreorderRecord>(`/api/preorders/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deletePreorder: (id: number) => request<void>(`/api/preorders/${id}`, { method: "DELETE" }),
  arrivePreorder: (
    id: number,
    payload: {
      release_id: number;
      price_usd?: number;
      retailer?: string;
      purchase_date?: string | null;
      notes?: string | null;
      remove_preorder?: boolean;
    },
  ) =>
    request<PurchaseRecord>(`/api/preorders/${id}/arrive`, {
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
};
