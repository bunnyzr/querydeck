import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ExternalLink,
  MoreHorizontal,
  Pencil,
  PlugZap,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { Connection, SourceType } from "@/api/types";
import { useConnections } from "@/hooks/use-connections";
import { openNewQueryTab } from "@/lib/query-actions";
import { SOURCE_META, SOURCE_TYPES } from "@/lib/query";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { toast } from "@/stores/toast";
import { cancelTabQuery } from "@/lib/execution";
import { useWorkspace } from "@/stores/workspace";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { LoadingBlock } from "@/components/ui/spinner";
import { SourceIcon } from "@/components/common/source-icon";
import { ConnectionDialog } from "@/components/connections/connection-dialog";
import { GrantDialog } from "@/components/connections/grant-dialog";
import { AdminTabs } from "@/components/admin/admin-tabs";

type DialogState = { mode: "create" } | { mode: "edit"; connection: Connection } | null;

export function AdminConnections() {
  const connectionsQuery = useConnections();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const closeTab = useWorkspace((state) => state.closeTab);

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | SourceType>("all");
  const [dialog, setDialog] = useState<DialogState>(null);
  const [grantConnection, setGrantConnection] = useState<Connection | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Connection | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const connections = useMemo(() => connectionsQuery.data ?? [], [connectionsQuery.data]);

  const filtered = useMemo(() => {
    return connections.filter((connection) => {
      if (typeFilter !== "all" && connection.type !== typeFilter) return false;
      if (search.trim()) {
        const needle = search.trim().toLowerCase();
        return [
          connection.name,
          connection.type,
          connection.host,
          connection.database,
          connection.ownerName ?? "",
          connection.ownerUsername ?? "",
        ].some((value) => value.toLowerCase().includes(needle));
      }
      return true;
    });
  }, [connections, search, typeFilter]);

  const testConnection = async (connection: Connection) => {
    setTestingId(connection.id);
    try {
      const result = await api.testConnection({
        id: connection.id,
        type: connection.type,
        host: "",
        port: 0,
        database: "",
        username: "",
      });
      if (result.ok) {
        toast.success(`Connected to ${connection.name} in ${result.latencyMs} ms.`);
      } else {
        toast.error(result.message);
      }
    } catch (testError) {
      toast.error(errorMessage(testError));
    } finally {
      setTestingId(null);
    }
  };

  const deleteConnection = async () => {
    if (!deleteTarget) return;

    setDeleting(true);
    try {
      await api.deleteConnection(deleteTarget.id);
      for (const tab of useWorkspace.getState().tabs) {
        if (tab.connectionId === deleteTarget.id) {
          cancelTabQuery(tab.id);
          closeTab(tab.id);
        }
      }
      if (useWorkspace.getState().selectedConnectionId === deleteTarget.id) {
        useWorkspace.getState().setSelectedConnection(null);
      }
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      toast.success("Connection deleted.");
      setDeleteTarget(null);
    } catch (deleteError) {
      toast.error(errorMessage(deleteError));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <AdminTabs />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <PageHeader
          title="Connections"
          description="Every connection on this instance. Administrators can inspect ownership, manage access grants, and open any connection."
          actions={
            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="size-3.5" aria-hidden="true" />}
              onClick={() => setDialog({ mode: "create" })}
            >
              New connection
            </Button>
          }
        />

        <div className="px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint"
                aria-hidden="true"
              />
              <Input
                type="search"
                aria-label="Search connections"
                placeholder="Search by name, owner, or host…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Select
              aria-label="Filter by data source"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value as "all" | SourceType)}
              className="h-8 w-[170px] text-xs"
            >
              <option value="all">All data sources</option>
              {SOURCE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {SOURCE_META[type].label}
                </option>
              ))}
            </Select>
            <span className="ml-auto text-[11px] text-faint">
              {filtered.length} of {connections.length}
            </span>
          </div>

          <div className="mt-3 overflow-x-auto rounded-md border border-line">
            {connectionsQuery.isLoading ? (
              <LoadingBlock label="Loading connections…" />
            ) : connectionsQuery.isError ? (
              <EmptyState
                compact
                title="Could not load connections"
                description={errorMessage(connectionsQuery.error)}
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void connectionsQuery.refetch()}
                  >
                    Retry
                  </Button>
                }
              />
            ) : connections.length === 0 ? (
              <EmptyState
                compact
                title="No connections yet"
                description="Create a connection to make a data source available to your team."
                action={
                  <Button size="sm" variant="primary" onClick={() => setDialog({ mode: "create" })}>
                    New connection
                  </Button>
                }
              />
            ) : filtered.length === 0 ? (
              <EmptyState
                compact
                title="No connections match"
                description="Adjust the search or filter to see more."
              />
            ) : (
              <table className="w-full min-w-[900px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-line bg-raised text-[10px] uppercase tracking-[0.06em] text-faint">
                    <th scope="col" className="px-3 py-2 font-medium">Connection</th>
                    <th scope="col" className="px-3 py-2 font-medium">Owner</th>
                    <th scope="col" className="px-3 py-2 font-medium">Address</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Grants</th>
                    <th scope="col" className="px-3 py-2 font-medium">Updated</th>
                    <th scope="col" className="w-10 px-2 py-2"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filtered.map((connection) => (
                    <tr key={connection.id} className="hover:bg-hover">
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2.5">
                          <SourceIcon type={connection.type} size="md" />
                          <div className="min-w-0">
                            <p className="flex items-center gap-1.5 truncate font-medium text-fg">
                              {connection.name}
                              {connection.access === "owner" ? (
                                <Badge tone="neutral">Owned</Badge>
                              ) : null}
                            </p>
                            <p className="truncate text-[10px] text-faint">
                              {SOURCE_META[connection.type].label}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-[11px] text-muted">
                        {connection.ownerName ?? "—"}
                        {connection.ownerUsername ? (
                          <span className="ml-1 text-[10px] text-faint" translate="no">
                            @{connection.ownerUsername}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 font-mono text-[10.5px] text-muted">
                        <span className="block truncate" title={`${connection.host}:${connection.port}`}>
                          {connection.host}:{connection.port}
                        </span>
                        {connection.database ? (
                          <span className="block truncate text-[9.5px] text-faint">
                            {connection.database}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right text-[11px] tabular text-muted">
                        {connection.grantCount}
                      </td>
                      <td className="px-3 py-2 text-[11px] text-muted">
                        <span title={formatDateTime(connection.updatedAt)}>
                          {formatRelativeTime(connection.updatedAt)}
                        </span>
                      </td>
                      <td className="px-2 py-2">
                        <Dropdown>
                          <DropdownTrigger asChild>
                            <IconButton label={`Actions for ${connection.name}`} size="xs">
                              <MoreHorizontal className="size-3.5" aria-hidden="true" />
                            </IconButton>
                          </DropdownTrigger>
                          <DropdownContent align="end" className="w-52">
                            <DropdownItem
                              icon={<ExternalLink className="size-3.5" aria-hidden="true" />}
                              onSelect={() => {
                                openNewQueryTab(connection.id);
                                navigate("/");
                              }}
                            >
                              Open in workspace
                            </DropdownItem>
                            <DropdownItem
                              icon={<ShieldCheck className="size-3.5" aria-hidden="true" />}
                              onSelect={() => setGrantConnection(connection)}
                            >
                              Manage access
                            </DropdownItem>
                            <DropdownItem
                              icon={<Pencil className="size-3.5" aria-hidden="true" />}
                              onSelect={() => setDialog({ mode: "edit", connection })}
                            >
                              Connection settings
                            </DropdownItem>
                            <DropdownItem
                              icon={<PlugZap className="size-3.5" aria-hidden="true" />}
                              disabled={testingId === connection.id}
                              onSelect={() => void testConnection(connection)}
                            >
                              {testingId === connection.id ? "Testing…" : "Test connection"}
                            </DropdownItem>
                            <DropdownSeparator />
                            <DropdownItem
                              destructive
                              icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                              onSelect={() => setDeleteTarget(connection)}
                            >
                              Delete connection
                            </DropdownItem>
                          </DropdownContent>
                        </Dropdown>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <p className="mt-3 text-[10.5px] leading-relaxed text-faint">
            Shared users can query a connection and browse its schema. They never receive
            stored credentials and cannot edit the connection or change grants.
          </p>
        </div>
      </div>

      {dialog ? (
        <ConnectionDialog
          key={dialog.mode === "edit" ? dialog.connection.id : "new"}
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          connection={dialog.mode === "edit" ? dialog.connection : null}
          onSaved={() => setDialog(null)}
          onDeleted={() => setDialog(null)}
        />
      ) : null}
      {grantConnection ? (
        <GrantDialog
          key={grantConnection.id}
          connection={grantConnection}
          open
          onOpenChange={(open) => {
            if (!open) setGrantConnection(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete connection?"
        description={
          deleteTarget ? (
            <>
              Delete <strong className="font-medium text-fg">{deleteTarget.name}</strong>?
              Every grant, open tab, and stored credential for it will be removed.
            </>
          ) : (
            "This connection will be deleted."
          )
        }
        confirmLabel="Delete connection"
        loading={deleting}
        onConfirm={() => void deleteConnection()}
      />
    </div>
  );
}
