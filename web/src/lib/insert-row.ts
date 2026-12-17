import type { InsertRowValue, StructureColumn, StructureDetail } from "../api/types.ts";
import { cellEditorSpec, fromEditorInput, isValidEditorInput } from "./cell-edit.ts";

export interface InsertDraft {
  text: string;
  isNull: boolean;
}

export type InsertValuesResult =
  | { ok: true; values: InsertRowValue[] }
  | { ok: false; error: string };

export function isGeneratedColumn(column: StructureColumn): boolean {
  const extra = column.extra ?? "";
  return /generated/i.test(extra) && !/default_generated/i.test(extra);
}

export function columnHasDefault(column: StructureColumn): boolean {
  const extra = (column.extra ?? "").toLowerCase();
  return (
    column.default !== null ||
    extra.includes("auto_increment") ||
    extra.includes("identity")
  );
}

export function columnIsRequired(column: StructureColumn): boolean {
  return !column.nullable && !columnHasDefault(column);
}

export function isStringColumn(column: StructureColumn): boolean {
  const type = column.type.trim().toLowerCase();
  return (
    type.endsWith("text") ||
    type.startsWith("character") ||
    type.startsWith("varchar") ||
    type === "char" ||
    type === "bpchar" ||
    type === "nvarchar" ||
    type === "nchar" ||
    type === "name" ||
    type === "citext" ||
    type.startsWith("enum") ||
    type.startsWith("set")
  );
}

export function insertableColumns(detail: StructureDetail): StructureColumn[] {
  return detail.columns.filter((column) => {
    const type = column.type.toLowerCase();
    const extra = (column.extra ?? "").toLowerCase();
    if (type.endsWith("[]") || type === "bytea" || type === "geometry") {
      return false;
    }
    if (column.binary || isGeneratedColumn(column)) {
      return false;
    }
    // Identity-always columns cannot take an explicit value.
    if (extra.includes("identity always")) {
      return false;
    }
    return true;
  });
}

export function buildInsertValues(
  columns: StructureColumn[],
  drafts: Record<string, InsertDraft>,
  dialect: "mysql" | "postgres",
): InsertValuesResult {
  const values: InsertRowValue[] = [];

  for (const column of columns) {
    const draft = drafts[column.name] ?? { text: "", isNull: false };

    if (draft.isNull) {
      if (!column.nullable) {
        return { ok: false, error: `${column.name} does not allow NULL.` };
      }
      values.push({ column: column.name, value: null });
      continue;
    }

    const spec = cellEditorSpec(column.type, dialect);
    const required = columnIsRequired(column);

    if (spec.kind === "text") {
      const stringColumn = isStringColumn(column);
      const text = stringColumn ? draft.text : draft.text.trim();
      if (text === "") {
        if (required) {
          return { ok: false, error: `${column.name} is required.` };
        }
        if (columnHasDefault(column)) {
          continue;
        }
        // An empty text value is a real value, distinct from NULL and from a
        // database default. Check the NULL box to write SQL NULL.
        if (stringColumn) {
          values.push({ column: column.name, value: "" });
          continue;
        }
        // Non-string text-edited types (JSON, UUID, …) cannot accept an empty
        // string as a useful value; omit them so the database uses its default.
        continue;
      }
      values.push({ column: column.name, value: text });
      continue;
    }

    if (draft.text.trim() === "") {
      if (required) {
        return { ok: false, error: `${column.name} is required.` };
      }
      continue;
    }

    if (!isValidEditorInput(spec, draft.text)) {
      return { ok: false, error: `Enter a valid ${spec.kind} for ${column.name}.` };
    }

    values.push({
      column: column.name,
      value: fromEditorInput(spec, draft.text, null),
    });
  }

  return { ok: true, values };
}
