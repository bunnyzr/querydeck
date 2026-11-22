import { useState } from "react";
import {
  ArrowUpRight,
  Command,
  PlugZap,
  Plus,
  Search,
  SquareTerminal,
} from "lucide-react";
import { useConnections } from "@/hooks/use-connections";
import { useUI } from "@/stores/ui";
import { openNewQueryTab } from "@/lib/query-actions";
import { SOURCE_META } from "@/lib/query";
import { errorMessage } from "@/api/client";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Shortcut } from "@/components/ui/kbd";
import { SourceIcon } from "@/components/common/source-icon";
import { ConnectionDialog } from "@/components/connections/connection-dialog";

export function Welcome() {
  const connectionsQuery = useConnections();
  const setCommandPaletteOpen = useUI((state) => state.setCommandPaletteOpen);
  const setShortcutsOpen = useUI((state) => state.setShortcutsOpen);
  const [createOpen, setCreateOpen] = useState(false);

  const connections = connectionsQuery.data ?? [];

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-[680px] px-6 py-12">
        <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-faint">
          Workspace
        </p>
        <h1 className="mt-2 text-[26px] font-semibold leading-tight tracking-[-0.03em] text-fg">
          One deck for every datastore.
        </h1>
        <p className="mt-2 max-w-[540px] text-pretty text-[13px] leading-relaxed text-muted">
          Open a tab against a connection to run SQL, Redis commands, MongoDB
          documents, or native HTTP queries. Each data source keeps its own language.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            icon={<Plus className="size-3.5" aria-hidden="true" />}
            onClick={() => void openNewQueryTab()}
          >
            New query tab
            <Shortcut keys={["Alt", "T"]} className="ml-1" />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Command className="size-3.5" aria-hidden="true" />}
            onClick={() => setCommandPaletteOpen(true)}
          >
            Search commands
            <Shortcut keys={["Mod", "K"]} className="ml-1" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setCreateOpen(true)}>
            New connection
          </Button>
        </div>

        {connectionsQuery.isLoading ? (
          <div className="mt-10 space-y-2">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-10 animate-pulse rounded bg-raised" />
            ))}
          </div>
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
            className="mt-8 rounded-md border border-dashed border-line"
            icon={<PlugZap className="size-4" aria-hidden="true" />}
            title="Connect your first data source"
            description="QueryDeck supports MySQL, PostgreSQL, Redis, MongoDB, Elasticsearch, Milvus, Qdrant, and Weaviate."
            action={
              <Button
                size="sm"
                variant="primary"
                icon={<Plus className="size-3.5" aria-hidden="true" />}
                onClick={() => setCreateOpen(true)}
              >
                New connection
              </Button>
            }
          />
        ) : (
          <section className="mt-10">
            <div className="flex items-baseline justify-between">
              <h2 className="text-[10px] font-medium uppercase tracking-[0.1em] text-faint">
                Open a tab
              </h2>
              <span className="text-[10px] text-faint">
                {connections.length} {connections.length === 1 ? "connection" : "connections"}
              </span>
            </div>
            <ul className="mt-2 divide-y divide-line border-y border-line">
              {connections.slice(0, 6).map((connection) => (
                <li key={connection.id}>
                  <button
                    type="button"
                    onClick={() => void openNewQueryTab(connection.id)}
                    className="group flex w-full items-center gap-2.5 px-1 py-2.5 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-line)]"
                  >
                    <SourceIcon type={connection.type} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-fg">{connection.name}</p>
                      <p className="truncate text-[10px] text-faint">
                        {SOURCE_META[connection.type].label} · {connection.host}:{connection.port}
                        {connection.database ? ` · ${connection.database}` : ""}
                      </p>
                    </div>
                    <span className="flex shrink-0 items-center gap-1 text-[10px] text-faint group-hover:text-muted">
                      <SquareTerminal className="size-3" aria-hidden="true" />
                      New tab
                      <ArrowUpRight className="size-3" aria-hidden="true" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {connections.length > 6 ? (
              <p className="mt-2 text-[10px] text-faint">
                {connections.length - 6} more in the sidebar.
              </p>
            ) : null}
          </section>
        )}

        <section className="mt-10 border-t border-line pt-4">
          <h2 className="text-[10px] font-medium uppercase tracking-[0.1em] text-faint">
            Shortcuts
          </h2>
          <div className="mt-2 grid gap-x-8 gap-y-1.5 text-[11px] text-muted sm:grid-cols-2">
            <ShortcutRow keys={["Mod", "K"]} label="Command palette" />
            <ShortcutRow keys={["Mod", "↵"]} label="Run query" />
            <ShortcutRow keys={["Alt", "T"]} label="New query tab" />
            <ShortcutRow keys={["Alt", "H"]} label="Query history" />
            <ShortcutRow keys={["Alt", "W"]} label="Close tab" />
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              className="flex items-center justify-between gap-3 rounded px-1 py-0.5 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
            >
              <span>All shortcuts</span>
              <Shortcut keys={["?"]} />
            </button>
          </div>
        </section>

        <p className="mt-10 flex items-center gap-1.5 text-[10px] text-faint">
          <Search className="size-3" aria-hidden="true" />
          Use the command palette to jump between connections, pages, and actions.
        </p>
      </div>

      {createOpen ? (
        <ConnectionDialog
          open
          onOpenChange={setCreateOpen}
          onSaved={(connection) => {
            setCreateOpen(false);
            void openNewQueryTab(connection.id);
          }}
        />
      ) : null}
    </div>
  );
}

function ShortcutRow({ keys, label }: { keys: string[]; label: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-1 py-0.5">
      <span>{label}</span>
      <Shortcut keys={keys} />
    </div>
  );
}
