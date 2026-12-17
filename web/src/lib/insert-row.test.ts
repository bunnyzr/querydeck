/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import type { StructureColumn } from "../api/types.ts";
import {
  buildInsertValues,
  columnHasDefault,
  insertableColumns,
  isGeneratedColumn,
  type InsertDraft,
} from "./insert-row.ts";

function column(overrides: Partial<StructureColumn> = {}): StructureColumn {
  return {
    name: "note",
    type: "text",
    nullable: true,
    default: null,
    ...overrides,
  };
}

function drafts(
  entries: Record<string, Partial<InsertDraft>>,
): Record<string, InsertDraft> {
  return Object.fromEntries(
    Object.entries(entries).map(([name, draft]) => [
      name,
      { text: "", isNull: false, ...draft },
    ]),
  );
}

test("inserts an empty string into an optional text column", () => {
  const columns = [column()];
  const result = buildInsertValues(columns, drafts({ note: { text: "" } }), "postgres");

  assert.deepEqual(result, {
    ok: true,
    values: [{ column: "note", value: "" }],
  });
});

test("preserves whitespace-only text and trims only non-text input", () => {
  const columns = [column(), column({ name: "amount", type: "numeric" })];
  const result = buildInsertValues(
    columns,
    drafts({ note: { text: "   " }, amount: { text: " 12.5 " } }),
    "postgres",
  );

  assert.deepEqual(result, {
    ok: true,
    values: [
      { column: "note", value: "   " },
      { column: "amount", value: "12.5" },
    ],
  });
});

test("omits blank defaulted and non-string columns", () => {
  const columns = [
    column({ name: "label", type: "text", nullable: false, default: "'x'" }),
    column({ name: "payload", type: "jsonb" }),
    column({ name: "id", type: "bigint", nullable: false, extra: "identity by default" }),
  ];
  const result = buildInsertValues(
    columns,
    drafts({ label: { text: "" }, payload: { text: "" }, id: { text: "" } }),
    "postgres",
  );

  assert.deepEqual(result, { ok: true, values: [] });
});

test("requires a value for non-null columns without a default", () => {
  const columns = [column({ nullable: false })];
  const result = buildInsertValues(columns, drafts({ note: { text: "" } }), "postgres");

  assert.deepEqual(result, { ok: false, error: "note is required." });
});

test("supports explicit NULL and rejects it on non-null columns", () => {
  const nullable = column();
  assert.deepEqual(
    buildInsertValues([nullable], drafts({ note: { isNull: true } }), "postgres"),
    { ok: true, values: [{ column: "note", value: null }] },
  );

  const required = column({ nullable: false });
  assert.deepEqual(
    buildInsertValues([required], drafts({ note: { isNull: true } }), "postgres"),
    { ok: false, error: "note does not allow NULL." },
  );
});

test("validates temporal values and normalizes timezone-aware input", () => {
  const columns = [
    column({ name: "day", type: "date", nullable: false }),
    column({ name: "at", type: "timestamp with time zone", nullable: false }),
  ];

  assert.deepEqual(
    buildInsertValues(
      columns,
      drafts({ day: { text: "2026-12-12" }, at: { text: "2026-12-12 10:35:22+08:00" } }),
      "postgres",
    ),
    {
      ok: true,
      values: [
        { column: "day", value: "2026-12-12" },
        { column: "at", value: "2026-12-12T02:35:22Z" },
      ],
    },
  );

  assert.deepEqual(
    buildInsertValues(
      [columns[1]],
      drafts({ at: { text: "2026-02-30 10:00:00" } }),
      "postgres",
    ),
    { ok: false, error: "Enter a valid datetime for at." },
  );
});

test("filters columns that cannot take an explicit insert value", () => {
  assert.equal(isGeneratedColumn(column({ extra: "STORED GENERATED" })), true);
  assert.equal(isGeneratedColumn(column({ extra: "DEFAULT_GENERATED" })), false);
  assert.equal(columnHasDefault(column({ extra: "auto_increment" })), true);

  const detail = {
    name: "items",
    kind: "table",
    info: [],
    indexes: [],
    relations: [],
    triggers: [],
    columns: [
      column({ name: "id", extra: "identity always" }),
      column({ name: "payload", type: "jsonb[]" }),
      column({ name: "doc", binary: true }),
      column({ name: "label", type: "text" }),
    ],
  };
  assert.deepEqual(
    insertableColumns(detail).map((item) => item.name),
    ["label"],
  );
});
