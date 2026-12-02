import type { QueryColumn } from "@/api/types";
import { compactJSON } from "@/lib/format";

function csvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

export function rowsToCsv(columns: QueryColumn[], rows: unknown[][]): string {
  const escape = (value: string) => {
    if (/[",\r\n]/.test(value)) {
      return `"${value.replaceAll('"', '""')}"`;
    }
    return value;
  };

  const lines = [columns.map((column) => escape(column.name)).join(",")];
  for (const row of rows) {
    lines.push(row.map((value) => escape(csvCell(value))).join(","));
  }

  return lines.join("\r\n");
}

export function rowsToObjects(
  columns: QueryColumn[],
  rows: unknown[][],
): Array<Record<string, unknown>> {
  const names: string[] = [];
  const used = new Map<string, number>();

  for (const column of columns) {
    const count = used.get(column.name) ?? 0;
    used.set(column.name, count + 1);
    names.push(count === 0 ? column.name : `${column.name}_${count + 1}`);
  }

  return rows.map((row) => {
    const object: Record<string, unknown> = {};
    names.forEach((name, index) => {
      object[name] = row[index] ?? null;
    });
    return object;
  });
}

export function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function exportFilename(connectionName: string, extension: string): string {
  const safe = connectionName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `${safe || "querydeck"}-${stamp}.${extension}`;
}

// Result objects are immutable; caching their serialized text keeps the grid
// from re-stringifying large JSON cells on every render.
const objectTextCache = new WeakMap<object, string>();

export function cellAsText(value: unknown): string {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "object") {
    const cached = objectTextCache.get(value);
    if (cached !== undefined) {
      return cached;
    }
    const text = compactJSON(value);
    objectTextCache.set(value, text);
    return text;
  }
  return String(value);
}
