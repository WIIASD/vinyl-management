import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import type {
  AIAssistProgress,
  PreviewReleaseOverview,
  PreviewStatusResponse,
} from "../types";
import { ReleasePreviewEditor } from "./ReleasePreviewEditor";

type FilterTab = "attention" | "unmatched" | "partial" | "matched" | "unavailable" | "all";

interface PreviewCurationPanelProps {
  status: PreviewStatusResponse;
  onStatusUpdated: (next: PreviewStatusResponse) => void;
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
}

function statusBadgeClass(status: PreviewReleaseOverview["status"]): string {
  if (status === "matched") return "border-gain/40 text-gain";
  if (status === "partial") return "border-accent/45 text-accent";
  if (status === "unmatched") return "border-loss/45 text-loss";
  if (status === "unavailable") return "border-ink/[0.22] text-muted";
  return "border-ink/[0.16] text-dim";
}

export function PreviewCurationPanel({
  status,
  onStatusUpdated,
  onToast,
  onError,
}: PreviewCurationPanelProps) {
  const releases = useMemo<PreviewReleaseOverview[]>(() => status.releases ?? [], [status.releases]);

  const [filterTab, setFilterTab] = useState<FilterTab>("attention");
  const [releaseFilter, setReleaseFilter] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [aiAssist, setAiAssist] = useState<AIAssistProgress | null>(status.ai_assist ?? null);
  const lastAiFinishedRef = useRef<string | null>(status.ai_assist?.finished_at ?? null);
  const wasAiRunningRef = useRef<boolean>(Boolean(status.ai_assist?.running));

  const counts = useMemo(() => {
    let attention = 0;
    let unmatched = 0;
    let partial = 0;
    let matched = 0;
    let unavailable = 0;
    for (const r of releases) {
      if (r.status === "matched") {
        matched += 1;
      } else if (r.status === "unavailable") {
        unavailable += 1;
      } else {
        attention += 1;
        if (r.status === "unmatched") unmatched += 1;
        if (r.status === "partial") partial += 1;
      }
    }
    return { attention, unmatched, partial, matched, unavailable, all: releases.length };
  }, [releases]);

  const filteredReleases = useMemo(() => {
    const q = releaseFilter.trim().toLowerCase();
    return releases.filter((r) => {
      if (filterTab === "attention" && (r.status === "matched" || r.status === "unavailable")) {
        return false;
      }
      if (filterTab === "unmatched" && r.status !== "unmatched") return false;
      if (filterTab === "partial" && r.status !== "partial") return false;
      if (filterTab === "matched" && r.status !== "matched") return false;
      if (filterTab === "unavailable" && r.status !== "unavailable") return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.artists.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [filterTab, releaseFilter, releases]);

  const selectedRelease = useMemo(() => {
    if (selectedId !== null) {
      const match = releases.find((r) => r.release_id === selectedId);
      if (match) return match;
    }
    return filteredReleases[0] ?? null;
  }, [filteredReleases, releases, selectedId]);

  const refreshOverview = async () => {
    try {
      const next = await api.getPreviewStatus();
      onStatusUpdated(next);
    } catch {
      // Keep local tracklist state even if overview refresh briefly fails
    }
  };

  // Sync external ai_assist snapshot when parent status refreshes
  useEffect(() => {
    if (!status.ai_assist) return;
    if (status.ai_assist.running || aiAssist === null) {
      setAiAssist(status.ai_assist);
      wasAiRunningRef.current = status.ai_assist.running;
      if (status.ai_assist.finished_at) {
        lastAiFinishedRef.current = status.ai_assist.finished_at;
      }
    }
  }, [status.ai_assist]); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll AI assist status every 1.5s while running (draft-only — zero DB refreshes)
  useEffect(() => {
    if (!aiAssist?.running) return undefined;
    let active = true;
    let inFlight = false;
    const poll = async () => {
      if (!active || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const next = await api.getPreviewAIAssistStatus();
        if (!active) return;
        setAiAssist(next);
        const justFinished = wasAiRunningRef.current && !next.running;
        if (justFinished) {
          wasAiRunningRef.current = false;
          if (next.finished_at && next.finished_at !== lastAiFinishedRef.current) {
            lastAiFinishedRef.current = next.finished_at;
            if (next.phase === "done") {
              const found = next.proposed_matches?.length ?? 0;
              onToast(
                found > 0
                  ? `AI draft ready: ${found} proposed match${found === 1 ? "" : "es"} to review`
                  : "No reliable Apple Music matches found",
              );
            } else if (next.phase === "error" && next.last_error) {
              onError(next.last_error);
            }
          }
        }
      } catch {
        // Keep polling on transient error
      } finally {
        inFlight = false;
      }
    };
    const intervalId = window.setInterval(() => {
      void poll();
    }, 1500);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [aiAssist?.running, selectedRelease?.release_id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (releases.length === 0) {
    return (
      <p className="mt-4 text-xs text-dim">
        No releases available yet. Sync your collection and run a preview scan first.
      </p>
    );
  }

  const tabs: Array<{ id: FilterTab; label: string; count: number }> = [
    { id: "attention", label: "Needs Attention", count: counts.attention },
    { id: "unmatched", label: "Unmatched", count: counts.unmatched },
    { id: "partial", label: "Partial", count: counts.partial },
    { id: "matched", label: "Matched", count: counts.matched },
    { id: "unavailable", label: "Unavailable", count: counts.unavailable },
    { id: "all", label: "All", count: counts.all },
  ];

  return (
    <div className="mt-5 grid grid-cols-1 gap-5 border-t border-ink/[0.1] pt-5 lg:grid-cols-[minmax(0,330px)_minmax(0,1fr)]">
      {/* Left: Release Browser */}
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Preview status filter">
          {tabs.map((tab) => {
            const active = filterTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilterTab(tab.id)}
                className={`rounded-[2px] border px-2 py-1 font-mono text-[10px] uppercase tracking-[0.05em] transition ${
                  active
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-ink/[0.12] text-muted hover:border-ink/[0.26] hover:text-ink"
                }`}
              >
                {tab.label} <span className="tabular-nums opacity-80">({tab.count})</span>
              </button>
            );
          })}
        </div>

        <label className="relative block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
          <input
            type="text"
            value={releaseFilter}
            onChange={(e) => setReleaseFilter(e.target.value)}
            placeholder="Filter releases..."
            className="w-full rounded-[2px] border border-ink/[0.14] bg-canvas-deep py-1.5 pl-8 pr-2.5 text-xs text-ink placeholder:text-dim focus:border-accent focus:outline-none"
          />
        </label>

        <ul className="max-h-[520px] divide-y divide-ink/[0.08] overflow-y-auto rounded-[2px] border border-ink/[0.12] bg-surface/25">
          {filteredReleases.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-dim">No matching releases.</li>
          ) : (
            filteredReleases.map((item) => {
              const isSelected = selectedRelease?.release_id === item.release_id;
              return (
                <li key={item.release_id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(item.release_id)}
                    className={`w-full px-3 py-2.5 text-left transition ${
                      isSelected
                        ? "border-l-2 border-l-accent bg-accent/[0.09]"
                        : "border-l-2 border-l-transparent hover:bg-ink/[0.03]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-xs font-medium text-ink">{item.title}</span>
                      <span className="shrink-0 font-mono text-[10px] text-muted tabular-nums">
                        {item.matched_tracks}/{item.track_count}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[10px] text-dim">
                        {item.artists.join(", ") || "Unknown"}
                      </span>
                      <div className="flex shrink-0 items-center gap-1 font-mono text-[9px] uppercase tracking-[0.05em]">
                        {item.manual && (
                          <span className="rounded-[2px] border border-accent/45 px-1 py-px text-accent">
                            Manual
                          </span>
                        )}
                        {item.storefront && (
                          <span className="rounded-[2px] border border-ink/[0.12] px-1 py-px text-muted">
                            {item.storefront}
                          </span>
                        )}
                        <span
                          className={`rounded-[2px] border px-1 py-px ${statusBadgeClass(item.status)}`}
                        >
                          {item.status}
                        </span>
                      </div>
                    </div>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>

      {/* Right: iTunes Search & Inline Track Tryout */}
      <div className="min-w-0 rounded-[2px] border border-ink/[0.12] bg-surface/25 p-4">
        {!selectedRelease ? (
          <p className="py-10 text-center text-xs text-dim">Select a release to curate previews.</p>
        ) : (
          <ReleasePreviewEditor
            releaseId={selectedRelease.release_id}
            title={selectedRelease.title}
            artists={selectedRelease.artists}
            initialRelease={selectedRelease}
            llmConfigured={Boolean(status.llm_configured)}
            llmModel={status.llm_model ?? null}
            externalAiAssist={aiAssist}
            onAiAssistChange={(next) => {
              setAiAssist(next);
              if (next) {
                wasAiRunningRef.current = next.running;
                if (next.finished_at) {
                  lastAiFinishedRef.current = next.finished_at;
                }
              }
            }}
            onOverviewRefresh={refreshOverview}
            onToast={onToast}
            onError={(msg) => {
              if (msg) onError(msg);
            }}
          />
        )}
      </div>
    </div>
  );
}
