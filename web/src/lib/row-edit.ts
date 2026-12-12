import type { StructureDetail } from "@/api/types";

export interface CellColumnRule {
  editable: boolean;
  nullable: boolean;
  reason?: string;
}

export interface RowEditKey {
  column: string;
  value: unknown;
}

export interface CellSaveRequest {
  key: RowEditKey[];
  column: string;
  value: string | null;
}

export type CellSaveOutcome =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string };

export interface RowDeleteRequest {
  keys: RowEditKey[][];
}

export type RowDeleteOutcome =
  | { ok: true; affectedRows: number }
  | { ok: false; code: string; message: string };

export interface RowEditing {
  dialect: "mysql" | "postgres";
  primaryKey: string[];
  columns: Record<string, CellColumnRule>;
  save: (request: CellSaveRequest) => Promise<CellSaveOutcome>;
  remove?: (request: RowDeleteRequest) => Promise<RowDeleteOutcome>;
}

// rowKeyFor reads the primary-key columns from a result row. Nothing is
// editable when a key column is not part of the result set, because the
// update needs the full key to identify the row.
export function rowKeyFor(
  row: readonly unknown[],
  columnNames: readonly string[],
  primaryKey: readonly string[],
): RowEditKey[] | null {
  if (primaryKey.length === 0) {
    return null;
  }

  const key: RowEditKey[] = [];
  for (const name of primaryKey) {
    const index = columnNames.indexOf(name);
    if (index < 0) {
      return null;
    }
    key.push({ column: name, value: row[index] ?? null });
  }

  return key;
}

export function rowEditingConfig(
  detail: StructureDetail | undefined,
): Omit<RowEditing, "save" | "dialect"> | null {
  if (!detail || detail.kind !== "table") {
    return null;
  }

  const primaryKey =
    detail.indexes.find((index) => index.primary)?.columns.map((column) => column.name) ?? [];
  if (primaryKey.length === 0) {
    return null;
  }

  const columns: Record<string, CellColumnRule> = {};
  for (const column of detail.columns) {
    const type = column.type.toLowerCase();
    const binary = Boolean(column.binary) || type === "bytea" || type === "geometry";
    // PostgreSQL renders array values as JSON in the grid, which is not the
    // array literal syntax the database expects on write.
    const array = type.endsWith("[]");
    const extra = column.extra ?? "";
    // MySQL writes "STORED GENERATED", PostgreSQL writes "generated stored",
    // and MySQL uses "DEFAULT_GENERATED" for a plain expression default.
    const generated = /generated/i.test(extra) && !/default_generated/i.test(extra);

    let reason: string | undefined;
    if (array) {
      reason = "Array columns are read-only.";
    } else if (binary) {
      reason = "Binary columns are read-only.";
    } else if (generated) {
      reason = "Generated columns are read-only.";
    }

    columns[column.name] = {
      editable: !array && !binary && !generated,
      nullable: column.nullable,
      reason,
    };
  }

  return { primaryKey, columns };
}
