import { Database, Plus } from "lucide-react";
import { useConnections } from "@/hooks/use-connections";
import { useWorkspace } from "@/stores/workspace";
import { SOURCE_META } from "@/lib/query";
import { openNewQueryTab } from "@/lib/query-actions";
import { SourceIcon } from "@/components/common/source-icon";
import { EmptyState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/button";
import { SchemaTree } from "@/components/schema/schema-tree";
import { RedisKeyspace } from "@/components/schema/redis-keyspace";

export function SchemaPanel() {
  const selectedConnectionId = useWorkspace((state) => state.selectedConnectionId);
  const connectionsQuery = useConnections();
  const connection = connectionsQuery.data?.find(
    (candidate) => candidate.id === selectedConnectionId,
  );

  if (!connection) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <EmptyState
          compact
          icon={<Database className="size-4" aria-hidden="true" />}
          title="No connection selected"
          description="Select a connection to browse its schema and open objects."
        />
      </div>
    );
  }

  const meta = SOURCE_META[connection.type];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-2.5 pb-1.5 pt-2.5">
        <SourceIcon type={connection.type} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[11px] font-medium text-fg">{connection.name}</p>
          <p className="truncate text-[9.5px] text-faint">
            {meta.label}
            {connection.database ? ` · ${connection.database}` : ""}
          </p>
        </div>
        <IconButton
          label={`New query in ${connection.name}`}
          size="xs"
          onClick={() => openNewQueryTab(connection.id)}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>

      {meta.family === "redis" ? (
        <RedisKeyspace connection={connection} />
      ) : (
        <SchemaTree key={connection.id} connection={connection} />
      )}
    </div>
  );
}
