import type { Connection } from "@/api/types";
import type { QueryTab } from "@/lib/query";
import { SOURCE_META } from "@/lib/query";
import { formatDuration, formatRows } from "@/lib/format";
import { Shortcut } from "@/components/ui/kbd";

function tabObjectContext(
  tab: QueryTab | undefined,
  connection: Connection | undefined,
): string | undefined {
  if (!tab) {
    return connection?.database;
  }

  if (tab.browse) {
    return [tab.browse.database ?? tab.browse.schema, tab.browse.name]
      .filter(Boolean)
      .join(".");
  }

  if (tab.view.kind === "sql") {
    return tab.context?.database ?? tab.context?.schema ?? connection?.database;
  }

  if (tab.view.kind === "mongo") {
    return tab.view.database || connection?.database;
  }

  return connection?.database;
}

export function StatusBar({
  tab,
  connection,
}: {
  tab?: QueryTab;
  connection?: Connection;
}) {
  const result = tab?.results?.[tab.selectedResult];
  const context = tabObjectContext(tab, connection);
  const dotColor = connection
    ? `var(${SOURCE_META[connection.type].colorVar})`
    : "var(--fg-faint)";

  return (
    <footer className="flex h-[22px] shrink-0 items-center gap-2 border-t border-line bg-surface px-2.5 text-[10px] text-faint">
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: dotColor }}
      />
      {connection ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-muted">{connection.name}</span>
          {context ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate font-mono">{context}</span>
            </>
          ) : null}
          <span aria-hidden="true">·</span>
          <span className="truncate">
            {SOURCE_META[connection.type].label} {connection.host}:{connection.port}
          </span>
        </span>
      ) : (
        <span>No connection</span>
      )}

      {tab?.running ? (
        <span className="text-warning" aria-live="polite">
          Running…
        </span>
      ) : null}

      <div className="flex-1" />

      {result ? (
        <span className="tabular">
          {formatRows(result.rowCount)} · {formatDuration(result.durationMs)}
        </span>
      ) : null}

      <span className="hidden items-center gap-1.5 lg:flex">
        <Shortcut keys={["Mod", "↵"]} /> Run
      </span>
      <span className="hidden items-center gap-1.5 xl:flex">
        <Shortcut keys={["Mod", "K"]} /> Commands
      </span>
    </footer>
  );
}
