import { useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Braces, Search } from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { AuditEvent } from "@/api/types";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { prettyJSON } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { LoadingBlock } from "@/components/ui/spinner";
import { JSONView } from "@/components/results/json-view";
import { AdminTabs } from "@/components/admin/admin-tabs";

const ACTION_LABELS: Record<string, string> = {
  "setup.completed": "Setup completed",
  "auth.logged_in": "Signed in",
  "auth.registered": "Account registered",
  "user.created": "User created",
  "user.updated": "User updated",
  "user.deleted": "User deleted",
  "user.password_reset": "Password reset",
  "user.password_changed": "Password changed",
  "user.password_removed": "Password removed",
  "user.password_cleared": "Password cleared",
  "user.profile_updated": "Profile updated",
  "connection.created": "Connection created",
  "connection.updated": "Connection updated",
  "connection.deleted": "Connection deleted",
  "connection.grant_added": "Access granted",
  "connection.grant_removed": "Access revoked",
};

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

export function AdminAudit() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [inspecting, setInspecting] = useState<AuditEvent | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 280);
    return () => clearTimeout(timer);
  }, [search]);

  const auditQuery = useInfiniteQuery({
    queryKey: ["audit", debouncedSearch],
    queryFn: ({ pageParam }) =>
      api.listAudit({ q: debouncedSearch || undefined, limit: 100, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore ? allPages.length * 100 : undefined,
  });

  const events = auditQuery.data?.pages.flatMap((page) => page.events) ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <AdminTabs />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <PageHeader
          title="Audit log"
          description="A record of sign-ins, account changes, connection changes, and access grants performed through QueryDeck."
        />

        <div className="px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] max-w-[440px] flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint"
                aria-hidden="true"
              />
              <Input
                type="search"
                aria-label="Search audit log"
                placeholder="Search actor, action, or target…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <span className="ml-auto text-xs text-faint">
              {events.length} events loaded
            </span>
          </div>

          <div className="mt-3 overflow-x-auto rounded-md border border-line">
            {auditQuery.isLoading ? (
              <LoadingBlock label="Loading audit events…" />
            ) : auditQuery.isError ? (
              <EmptyState
                compact
                title="Could not load the audit log"
                description={errorMessage(auditQuery.error)}
                action={
                  <Button size="sm" variant="secondary" onClick={() => void auditQuery.refetch()}>
                    Retry
                  </Button>
                }
              />
            ) : events.length === 0 ? (
              <EmptyState
                compact
                title={debouncedSearch ? "No matching events" : "No audit events yet"}
                description={
                  debouncedSearch
                    ? "Try a different search term."
                    : "Administrative actions and sign-ins will appear here."
                }
              />
            ) : (
              <table className="w-full min-w-[880px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-line bg-raised text-2xs uppercase tracking-[0.06em] text-faint">
                    <th scope="col" className="px-3 py-2 font-medium">Time</th>
                    <th scope="col" className="px-3 py-2 font-medium">Actor</th>
                    <th scope="col" className="px-3 py-2 font-medium">Action</th>
                    <th scope="col" className="px-3 py-2 font-medium">Target</th>
                    <th scope="col" className="px-3 py-2 font-medium">IP</th>
                    <th scope="col" className="w-12 px-3 py-2"><span className="sr-only">Details</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {events.map((event) => (
                    <tr key={event.id} className="hover:bg-hover">
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-muted">
                        <span title={formatDateTime(event.createdAt)}>
                          {formatRelativeTime(event.createdAt)}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-xs text-fg">{event.actorName}</td>
                      <td className="px-3 py-2">
                        <span className="flex items-center gap-1.5">
                          <Badge tone="neutral">{actionLabel(event.action)}</Badge>
                          <span className="font-mono text-2xs text-faint" translate="no">
                            {event.action}
                          </span>
                        </span>
                      </td>
                      <td className="px-3 py-2 text-xs text-muted">
                        {event.targetName || event.targetId || "—"}
                        {event.targetType ? (
                          <span className="ml-1 text-2xs text-faint">
                            {event.targetType}
                          </span>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-2xs text-faint">
                        {event.ip || "—"}
                      </td>
                      <td className="px-2 py-2">
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={`View details for ${actionLabel(event.action)}`}
                          disabled={event.detail === undefined || event.detail === null}
                          onClick={() => setInspecting(event)}
                        >
                          <Braces className="size-3.5" aria-hidden="true" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {auditQuery.hasNextPage ? (
            <div className="mt-3">
              <Button
                variant="secondary"
                size="sm"
                className="w-full"
                loading={auditQuery.isFetchingNextPage}
                onClick={() => void auditQuery.fetchNextPage()}
              >
                Load more events
              </Button>
            </div>
          ) : events.length > 0 ? (
            <p className="mt-3 text-center text-2xs text-faint">End of log.</p>
          ) : null}
        </div>
      </div>

      <Dialog
        open={Boolean(inspecting)}
        onOpenChange={(open) => {
          if (!open) setInspecting(null);
        }}
        title="Audit event"
        description={
          inspecting
            ? `${actionLabel(inspecting.action)} · ${formatDateTime(inspecting.createdAt)}`
            : undefined
        }
        width="lg"
        footer={
          <Button variant="secondary" size="sm" onClick={() => setInspecting(null)}>
            Close
          </Button>
        }
      >
        {inspecting ? (
          <div className="space-y-3 text-xs">
            <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5">
              <dt className="text-faint">Actor</dt>
              <dd className="text-fg">{inspecting.actorName}</dd>
              <dt className="text-faint">Action</dt>
              <dd className="font-mono text-fg" translate="no">{inspecting.action}</dd>
              <dt className="text-faint">Target</dt>
              <dd className="text-fg">
                {inspecting.targetName || "—"}
                {inspecting.targetId ? (
                  <span className="ml-1 font-mono text-2xs text-faint">
                    {inspecting.targetId}
                  </span>
                ) : null}
              </dd>
              <dt className="text-faint">IP address</dt>
              <dd className="font-mono text-fg">{inspecting.ip || "—"}</dd>
              <dt className="text-faint">Request ID</dt>
              <dd className="break-all font-mono text-2xs text-fg">
                {inspecting.requestId || "—"}
              </dd>
            </dl>
            <div>
              <p className="mb-1.5 text-2xs uppercase tracking-[0.08em] text-faint">
                Detail
              </p>
              <div className="max-h-[40vh] overflow-hidden rounded-md border border-line bg-[var(--editor-bg)]">
                {typeof inspecting.detail === "object" && inspecting.detail !== null ? (
                  <JSONView value={inspecting.detail} initialDepth={3} />
                ) : (
                  <pre className="scroll-thin max-h-[40vh] overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs text-fg">
                    {inspecting.detail === undefined || inspecting.detail === null
                      ? "No additional detail."
                      : prettyJSON(inspecting.detail)}
                  </pre>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
