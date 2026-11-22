import { useMemo } from "react";
import type { SQLNamespace } from "@codemirror/lang-sql";
import type { SourceType } from "@/api/types";
import { useSchemaCache } from "@/stores/schema-cache";

export function useSQLSchema(
  connectionId: string,
  sourceType: SourceType,
): SQLNamespace | undefined {
  const entry = useSchemaCache((state) => state.connections[connectionId]);

  return useMemo(() => {
    if (!entry || (sourceType !== "mysql" && sourceType !== "postgres")) {
      return undefined;
    }

    const namespace: Record<string, SQLNamespace> = {};

    for (const root of entry.roots) {
      if (!root.path) {
        continue;
      }

      const tables = entry.children[root.path] ?? [];
      const tableMap: Record<string, SQLNamespace> = {};

      for (const table of tables) {
        if (table.kind !== "table" && table.kind !== "view") {
          continue;
        }
        const columns = table.path ? entry.children[table.path] ?? [] : [];
        tableMap[table.name] = columns.map((column) => column.name);
      }

      if (Object.keys(tableMap).length > 0) {
        namespace[root.name] = tableMap;
      }
    }

    return Object.keys(namespace).length > 0 ? namespace : undefined;
  }, [entry, sourceType]);
}
