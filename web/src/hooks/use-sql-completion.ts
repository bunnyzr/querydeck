import { useEffect, useMemo } from "react";
import type { CompletionSource } from "@codemirror/autocomplete";
import type { SourceType } from "@/api/types";
import type { SQLContext } from "@/lib/query";
import { ensureSQLCatalog, readSQLCatalog } from "@/lib/sql-catalog";
import { sqlCompletionSource } from "@/lib/sql-completion";

/**
 * Wires SQL identifier completion to the tab's execution context, so
 * unqualified names resolve against the same schema the server applies to the
 * query.
 */
export function useSQLCompletion(
  connectionId: string,
  sourceType: SourceType,
  context?: SQLContext,
): CompletionSource | undefined {
  const isSQL = sourceType === "mysql" || sourceType === "postgres";
  const schema =
    sourceType === "mysql"
      ? context?.database
      : sourceType === "postgres"
        ? context?.schema
        : undefined;

  useEffect(() => {
    if (isSQL) {
      ensureSQLCatalog(connectionId, schema);
    }
  }, [connectionId, isSQL, schema]);

  return useMemo(() => {
    if (!isSQL) {
      return undefined;
    }

    return sqlCompletionSource({
      sourceType,
      schema,
      catalog: () => readSQLCatalog(connectionId),
      ensureSchema: (name) => ensureSQLCatalog(connectionId, name),
    });
  }, [connectionId, isSQL, schema, sourceType]);
}
