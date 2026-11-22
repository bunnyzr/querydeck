import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Loader2, Search, Trash2, X } from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { HistoryEntry } from "@/api/types";
import { formatDateTime, formatDuration, formatRelativeTime, formatRows } from "@/lib/format";
import { openHistoryEntry } from "@/lib/query-actions";
import { toast } from "@/stores/toast";
import { StatusDot } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/spinner";

function dayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((startOfToday.getTime() - target.getTime()) / 86_400_000);

  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: target.getFullYear() === startOfToday.getFullYear() ? undefined : "numeric",
  }).format(date);
}

function entryStatus(entry: HistoryEntry): "success" | "danger" | "warning" {
  if (entry.status === "error") return "danger";
  if (entry.status === "canceled") return "warning";
  return "success";
}

export function HistoryPanel({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 280);
    return () => clearTimeout(timer);
  }, [search]);

  const historyQuery = useInfiniteQuery({
    queryKey: ["history", debouncedSearch],
    queryFn: ({ pageParam }) =>
      api.listHistory({ q: debouncedSearch || undefined, limit: 50, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore ? allPages.length * 50 : undefined,
  });

  const entries = useMemo(
    () => historyQuery.data?.pages.flatMap((page) => page.entries) ?? [],
    [historyQuery.data],
  );

  const groups = useMemo(() => {
    const result: Array<{ label: string; entries: HistoryEntry[] }> = [];
    for (const entry of entries) {
      const label = dayLabel(entry.createdAt);
      const last = result[result.length - 1];
      if (last && last.label === label) {
        last.entries.push(entry);
      } else {
        result.push({ label, entries: [entry] });
      }
    }
    return result;
  }, [entries]);

  const handleOpen = (entry: HistoryEntry) => {
    const tabId = openHistoryEntry(entry);
    if (tabId && window.matchMedia("(max-width: 767px)").matches) {
      onClose();
    }
  };

  const handleClear = async () => {
    setClearing(true);
    try {
      await api.clearHistory();
      await queryClient.invalidateQueries({ queryKey: ["history"] });
      toast.success("Query history cleared.");
      setClearOpen(false);
    } catch (clearError) {
      toast.error(errorMessage(clearError));
    } finally {
      setClearing(false);
    }
  };

  return (
    <aside
      aria-label="Query history"
      className="flex h-full min-h-0 w-full flex-col border-l border-line bg-surface"
    >
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line px-2.5">
        <Clock className="size-3.5 text-faint" aria-hidden="true" />
        <h2 className="text-[11px] font-semibold text-fg">History</h2>
        <div className="flex-1" />
        <IconButton
          label="Clear history"
          size="xs"
          onClick={() => setClearOpen(true)}
          disabled={entries.length === 0}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </IconButton>
        <IconButton label="Close history" size="xs" onClick={onClose}>
          <X className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>

      <div className="relative px-2 py-2">
        <Search
          className="pointer-events-none absolute left-3.5 top-1/2 size-3 -translate-y-1/2 text-faint"
          aria-hidden="true"
        />
        <input
          type="search"
          aria-label="Search query history"
          placeholder="Search statements…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="h-7 w-full rounded-[5px] border border-line bg-surface pl-7 pr-2 text-xs text-fg placeholder:text-faint hover:border-line-strong focus:border-[var(--accent-line)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
        />
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {historyQuery.isLoading ? (
          <LoadingBlock label="Loading history…" />
        ) : historyQuery.isError ? (
          <EmptyState
            compact
            title="Could not load history"
            description={errorMessage(historyQuery.error)}
            action={
              <Button size="sm" variant="secondary" onClick={() => void historyQuery.refetch()}>
                Retry
              </Button>
            }
          />
        ) : entries.length === 0 ? (
          <EmptyState
            compact
            icon={<Clock className="size-4" aria-hidden="true" />}
            title={debouncedSearch ? "No matching queries" : "No history yet"}
            description={
              debouncedSearch
                ? "Try a different search term."
                : "Queries you run will appear here with timing and row counts."
            }
          />
        ) : (
          <div>
            {groups.map((group) => (
              <section key={group.label}>
                <h3 className="sticky top-0 z-10 border-y border-line bg-surface px-2.5 py-1 text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">
                  {group.label}
                </h3>
                <ul>
                  {group.entries.map((entry) => (
                    <li key={entry.id}>
                      <button
                        type="button"
                        onClick={() => handleOpen(entry)}
                        className="group block w-full border-b border-line/70 px-2.5 py-2 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-line)]"
                      >
                        <div className="flex items-center gap-1.5">
                          <StatusDot tone={entryStatus(entry)} />
                          <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-fg">
                            {entry.connectionName}
                          </span>
                          <span
                            className="shrink-0 text-[9px] text-faint"
                            title={formatDateTime(entry.createdAt)}
                          >
                            {formatRelativeTime(entry.createdAt)}
                          </span>
                        </div>
                        <p
                          className="mt-0.5 truncate font-mono text-[10px] leading-relaxed text-muted"
                          translate="no"
                        >
                          {entry.statement.replace(/\s+/g, " ").trim()}
                        </p>
                        <div className="mt-0.5 flex items-center gap-2 text-[9px] text-faint">
                          <span>{formatDuration(entry.durationMs)}</span>
                          {entry.database ? (
                            <span className="truncate font-mono">{entry.database}</span>
                          ) : null}
                          {entry.rowCount > 0 ? <span>{formatRows(entry.rowCount)}</span> : null}
                          {entry.status === "error" ? (
                            <span className="text-danger">Error</span>
                          ) : entry.status === "canceled" ? (
                            <span className="text-warning">Canceled</span>
                          ) : null}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}

            {historyQuery.hasNextPage ? (
              <div className="p-2">
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full"
                  loading={historyQuery.isFetchingNextPage}
                  onClick={() => void historyQuery.fetchNextPage()}
                >
                  Load older queries
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 border-t border-line px-2.5 py-1.5 text-[9.5px] text-faint">
        <span>History is private to your account.</span>
        <div className="flex-1" />
        {historyQuery.isFetching && !historyQuery.isLoading ? (
          <Loader2 className="size-3 animate-spin" aria-label="Refreshing history" />
        ) : null}
      </div>

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title="Clear query history?"
        description="This permanently removes every history entry for your account. Other users are unaffected."
        confirmLabel="Clear history"
        loading={clearing}
        onConfirm={() => void handleClear()}
      />
    </aside>
  );
}
