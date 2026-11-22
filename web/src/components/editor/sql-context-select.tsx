import { useEffect, useMemo } from "react";
import type { Connection } from "@/api/types";
import type { QueryTab, SQLContext } from "@/lib/query";
import { useSchemaRoots } from "@/hooks/use-schema-roots";
import { useWorkspace } from "@/stores/workspace";
import { Select } from "@/components/ui/input";

interface SQLContextSelectProps {
  tab: QueryTab;
  connection: Connection;
}

export function SQLContextSelect({ tab, connection }: SQLContextSelectProps) {
  const patchTab = useWorkspace((state) => state.patchTab);
  const setConnectionContext = useWorkspace((state) => state.setConnectionContext);
  const isMySQL = connection.type === "mysql";
  const label = isMySQL ? "Database" : "Schema";
  const field = isMySQL ? "database" : "schema";
  const current = tab.context?.[field] ?? "";
  const rootsQuery = useSchemaRoots(connection.id);

  const options = useMemo(() => {
    const seen = new Set<string>();
    const items = (rootsQuery.data ?? [])
      .filter((node) => node.meta?.system !== true)
      .filter((node) =>
        isMySQL ? node.kind === "database" : node.kind === "schema",
      )
      .map((node) => node.name)
      .filter((name) => {
        if (seen.has(name)) {
          return false;
        }
        seen.add(name);
        return true;
      });

    if (current && !seen.has(current)) {
      items.unshift(current);
    }
    return items;
  }, [current, isMySQL, rootsQuery.data]);

  useEffect(() => {
    if (!rootsQuery.isSuccess || current || options.length === 0) {
      return;
    }

    const preferred = isMySQL ? connection.database : "public";
    const next = options.includes(preferred) ? preferred : options[0];
    const context: SQLContext = { ...tab.context, [field]: next };
    patchTab(tab.id, { context });
    setConnectionContext(connection.id, context);
  }, [
    connection.database,
    connection.id,
    current,
    field,
    isMySQL,
    options,
    patchTab,
    rootsQuery.isSuccess,
    setConnectionContext,
    tab.context,
    tab.id,
  ]);

  const change = (value: string) => {
    const context: SQLContext = { ...tab.context, [field]: value || undefined };
    patchTab(tab.id, { context });
    setConnectionContext(connection.id, context);
  };

  return (
    <label className="flex min-w-0 items-center gap-1 text-[10px] text-faint">
      <span className="hidden sm:inline">{label}</span>
      <Select
        aria-label={label}
        title={`Current ${label.toLowerCase()}`}
        className="h-6 w-[132px] px-1.5 font-mono text-[11px]"
        value={current}
        disabled={rootsQuery.isLoading && options.length === 0}
        onChange={(event) => change(event.target.value)}
      >
        {!current ? <option value="">Select…</option> : null}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </Select>
    </label>
  );
}
