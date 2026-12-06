import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  Copy,
  MoreHorizontal,
  Pencil,
  PlugZap,
  Plus,
  Search,
  ShieldCheck,
  SquareTerminal,
  Trash2,
  Users,
} from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { Connection } from "@/api/types";
import { useConnections } from "@/hooks/use-connections";
import { useSession } from "@/stores/session";
import { useUI } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { SOURCE_META } from "@/lib/query";
import { openNewQueryTab } from "@/lib/query-actions";
import { toast } from "@/stores/toast";
import { cancelTabQuery } from "@/lib/execution";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/cn";
import { Button, IconButton } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { SourceIcon } from "@/components/common/source-icon";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { ConnectionDialog } from "@/components/connections/connection-dialog";
import { GrantDialog } from "@/components/connections/grant-dialog";

type DialogState =
  | { mode: "create" }
  | { mode: "edit"; connection: Connection }
  | null;

const CONNECTION_GROUPS = [
  { family: "sql", label: "SQL" },
  { family: "redis", label: "Key-value" },
  { family: "document", label: "Document" },
  { family: "search", label: "Search" },
  { family: "vector", label: "Vector" },
] as const;

export function ConnectionList() {
  const user = useSession((state) => state.user);
  const filter = useUI((state) => state.connectionFilter);
  const setFilter = useUI((state) => state.setConnectionFilter);
  const setMobileSidebarOpen = useUI((state) => state.setMobileSidebarOpen);
  const selectedConnectionId = useWorkspace((state) => state.selectedConnectionId);
  const setSelectedConnection = useWorkspace((state) => state.setSelectedConnection);
  const connectionsCollapsed = useWorkspace((state) => state.connectionsCollapsed);
  const setConnectionsCollapsed = useWorkspace((state) => state.setConnectionsCollapsed);
  const closeTab = useWorkspace((state) => state.closeTab);
  const queryClient = useQueryClient();
  const connectionsQuery = useConnections();

  const [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<DialogState>(null);
  const [grantConnection, setGrantConnection] = useState<Connection | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Connection | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const connections = useMemo(() => connectionsQuery.data ?? [], [connectionsQuery.data]);

  const visible = useMemo(() => {
    let list = connections;
    if (user?.role === "admin" && filter === "mine") {
      list = list.filter((connection) => connection.access === "owner");
    }
    if (search.trim()) {
      const needle = search.trim().toLowerCase();
      list = list.filter((connection) =>
        [
          connection.name,
          connection.type,
          connection.host,
          connection.username,
          connection.ownerName ?? "",
        ].some((value) => value.toLowerCase().includes(needle)),
      );
    }
    return list;
  }, [connections, filter, search, user?.role]);

  const groups = useMemo(() => {
    const byFamily = new Map<string, Connection[]>();
    for (const connection of visible) {
      const family = SOURCE_META[connection.type].family;
      const list = byFamily.get(family) ?? [];
      list.push(connection);
      byFamily.set(family, list);
    }

    return CONNECTION_GROUPS.map((group) => ({
      ...group,
      connections: byFamily.get(group.family) ?? [],
    })).filter((group) => group.connections.length > 0);
  }, [visible]);

  const openTab = (connection: Connection) => {
    if (openNewQueryTab(connection.id)) {
      setMobileSidebarOpen(false);
    }
  };

  const handleSelect = (connection: Connection) => {
    setSelectedConnection(connection.id);
    setMobileSidebarOpen(false);
  };

  const handleTest = async (connection: Connection) => {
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

  const handleCopyAddress = async (connection: Connection) => {
    const address = `${connection.host}:${connection.port}${
      connection.database ? `/${connection.database}` : ""
    }`;
    if (await copyText(address)) {
      toast.success("Address copied.");
    } else {
      toast.error("Could not copy the address.");
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) {
      return;
    }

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

  const isLoading = connectionsQuery.isLoading;
  const isError = connectionsQuery.isError;

  return (
    <div className="flex min-h-0 flex-col border-b border-line">
      <div
        className={cn(
          "flex items-center gap-1 px-2.5",
          connectionsCollapsed ? "py-1.5" : "pb-1.5 pt-2.5",
        )}
      >
        <h2 className="min-w-0">
          <button
            type="button"
            aria-expanded={!connectionsCollapsed}
            aria-controls="connection-list"
            title={connectionsCollapsed ? "Show connections" : "Collapse connections"}
            onClick={() => setConnectionsCollapsed(!connectionsCollapsed)}
            className="flex min-w-0 items-center gap-1 rounded px-0.5 py-0.5 text-left text-3xs font-normal uppercase tracking-[0.09em] text-faint transition-colors duration-100 hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
          >
            <ChevronRight
              className={cn(
                "size-3 shrink-0 transition-transform duration-100",
                !connectionsCollapsed && "rotate-90",
              )}
              aria-hidden="true"
            />
            <span className="truncate">Connections</span>
            <span className="font-normal text-faint/70">{connections.length}</span>
          </button>
        </h2>
        <div className="flex-1" />
        {!connectionsCollapsed && user?.role === "admin" ? (
          <select
            aria-label="Connection scope"
            value={filter}
            onChange={(event) => setFilter(event.target.value as "all" | "mine")}
            className="h-5 rounded border border-line bg-surface px-1 text-2xs text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
          >
            <option value="all">All</option>
            <option value="mine">Mine</option>
          </select>
        ) : null}
        {!connectionsCollapsed ? (
          <IconButton
            label="New connection"
            size="xs"
            onClick={() => setDialog({ mode: "create" })}
          >
            <Plus className="size-3.5" aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>

      <div className={cn("relative px-2.5 pb-2", connectionsCollapsed && "hidden")}>
        <Search
          className="pointer-events-none absolute left-4 top-1/2 size-3 -translate-y-1/2 text-faint"
          aria-hidden="true"
        />
        <input
          type="search"
          aria-label="Filter connections"
          placeholder="Filter connections…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="h-7 w-full rounded-[5px] border border-line bg-surface pl-7 pr-2 text-xs text-fg placeholder:text-faint hover:border-line-strong focus:border-[var(--accent-line)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
        />
      </div>

      <div
        id="connection-list"
        className={cn(
          "scroll-thin min-h-0 flex-1 overflow-y-auto px-1.5 pb-2",
          connectionsCollapsed && "hidden",
        )}
      >
        {isLoading ? (
          <div className="space-y-1.5 px-1 py-1" aria-label="Loading connections">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-10 animate-pulse rounded-md bg-raised" />
            ))}
          </div>
        ) : isError ? (
          <EmptyState
            compact
            title="Could not load connections"
            description={errorMessage(connectionsQuery.error)}
            action={
              <Button size="sm" variant="secondary" onClick={() => void connectionsQuery.refetch()}>
                Retry
              </Button>
            }
          />
        ) : connections.length === 0 ? (
          <EmptyState
            compact
            icon={<PlugZap className="size-4" aria-hidden="true" />}
            title="No connections yet"
            description="Connect a database to start querying."
            action={
              <Button
                size="sm"
                variant="primary"
                icon={<Plus className="size-3.5" aria-hidden="true" />}
                onClick={() => setDialog({ mode: "create" })}
              >
                New connection
              </Button>
            }
          />
        ) : visible.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-faint">No connections match.</p>
        ) : (
          <div className="space-y-2">
            {groups.map((group, groupIndex) => (
              <section key={group.family} aria-label={`${group.label} connections`}>
                <div
                  className={cn(
                    "flex items-center gap-1.5 px-1.5 pb-1",
                    groupIndex === 0 ? "pt-0" : "pt-1",
                  )}
                >
                  <h3 className="text-3xs font-normal uppercase tracking-[0.1em] text-faint">
                    {group.label}
                  </h3>
                  <span className="text-3xs text-faint/70">
                    {group.connections.length}
                  </span>
                  <div className="h-px flex-1 bg-line/60" aria-hidden="true" />
                </div>
                <ul className="space-y-0.5">
                  {group.connections.map((connection) => {
                    const active = connection.id === selectedConnectionId;
                    const shared = connection.access === "granted";
                    return (
                      <li key={connection.id}>
                        <div
                          className={cn(
                            "group relative flex items-stretch rounded-md transition-colors duration-100",
                            active ? "bg-hover" : "hover:bg-hover",
                          )}
                        >
                          {active ? (
                            <span
                              aria-hidden="true"
                              className="absolute bottom-1.5 left-0 top-1.5 w-[2px] rounded-full bg-accent"
                            />
                          ) : null}
                          <Tooltip
                            side="right"
                            label={
                              <span className="block min-w-0">
                                <span className="block font-normal break-words">
                                  {connection.name}
                                </span>
                                <span className="mt-0.5 block text-2xs text-muted">
                                  {SOURCE_META[connection.type].label} · {connection.host}:
                                  {connection.port}
                                </span>
                              </span>
                            }
                          >
                            <button
                              type="button"
                              onClick={() => handleSelect(connection)}
                              onDoubleClick={() => openTab(connection)}
                              aria-current={active ? "true" : undefined}
                              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
                            >
                              <SourceIcon type={connection.type} size="md" />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1">
                                  <span className="truncate text-xs font-normal text-fg">
                                    {connection.name}
                                  </span>
                                  {shared ? (
                                    <Users
                                      className="size-3 shrink-0 text-faint"
                                      aria-label="Shared with you"
                                    />
                                  ) : null}
                                </span>
                                <span className="flex items-center gap-1 truncate text-3xs text-faint">
                                  <span>{SOURCE_META[connection.type].label}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="truncate">
                                    {connection.host}:{connection.port}
                                  </span>
                                  {user?.role === "admin" && connection.access === "admin" ? (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="truncate">{connection.ownerName ?? "—"}</span>
                                    </>
                                  ) : null}
                                </span>
                              </span>
                            </button>
                          </Tooltip>

                          <div className="flex items-center gap-0.5 pr-1 opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-focus-within:opacity-100">
                            <IconButton
                              label={`New query in ${connection.name}`}
                              size="xs"
                              onClick={() => openTab(connection)}
                            >
                              <Plus className="size-3" aria-hidden="true" />
                            </IconButton>
                            <Dropdown>
                              <DropdownTrigger asChild>
                                <button
                                  type="button"
                                  aria-label={`Connection actions for ${connection.name}`}
                                  className="flex size-6 items-center justify-center rounded text-muted hover:bg-raised hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
                                >
                                  <MoreHorizontal className="size-3.5" aria-hidden="true" />
                                </button>
                              </DropdownTrigger>
                              <DropdownContent align="end" className="w-52">
                                <DropdownItem
                                  icon={<SquareTerminal className="size-3.5" aria-hidden="true" />}
                                  onSelect={() => openTab(connection)}
                                >
                                  New query tab
                                </DropdownItem>
                                <DropdownItem
                                  icon={<PlugZap className="size-3.5" aria-hidden="true" />}
                                  disabled={testingId === connection.id}
                                  onSelect={() => void handleTest(connection)}
                                >
                                  {testingId === connection.id ? "Testing…" : "Test connection"}
                                </DropdownItem>
                                {connection.canEdit ? (
                                  <DropdownItem
                                    icon={<Pencil className="size-3.5" aria-hidden="true" />}
                                    onSelect={() => setDialog({ mode: "edit", connection })}
                                  >
                                    Connection settings
                                  </DropdownItem>
                                ) : null}
                                {connection.canManageGrants ? (
                                  <DropdownItem
                                    icon={<ShieldCheck className="size-3.5" aria-hidden="true" />}
                                    onSelect={() => setGrantConnection(connection)}
                                  >
                                    Manage access
                                  </DropdownItem>
                                ) : null}
                                <DropdownItem
                                  icon={<Copy className="size-3.5" aria-hidden="true" />}
                                  onSelect={() => void handleCopyAddress(connection)}
                                >
                                  Copy address
                                </DropdownItem>
                                {connection.canEdit ? (
                                  <>
                                    <DropdownSeparator />
                                    <DropdownItem
                                      destructive
                                      icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                                      onSelect={() => setDeleteTarget(connection)}
                                    >
                                      Delete connection
                                    </DropdownItem>
                                  </>
                                ) : null}
                              </DropdownContent>
                            </Dropdown>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>

      {dialog ? (
        <ConnectionDialog
          key={dialog.mode === "edit" ? dialog.connection.id : "new"}
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          connection={dialog.mode === "edit" ? dialog.connection : null}
          onSaved={(connection) => {
            setSelectedConnection(connection.id);
            setDialog(null);
          }}
          onDeleted={(connection) => {
            if (selectedConnectionId === connection.id) {
              setSelectedConnection(null);
            }
            setDialog(null);
          }}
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
              Access grants and open query tabs for this connection will stop working.
            </>
          ) : (
            "This connection will be deleted."
          )
        }
        confirmLabel="Delete connection"
        loading={deleting}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}
