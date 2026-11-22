/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import type { StructureDetail } from "../api/types.ts";
import { rowEditingConfig, rowKeyFor } from "./row-edit.ts";

function detail(overrides: Partial<StructureDetail> = {}): StructureDetail {
  return {
    name: "orders",
    kind: "table",
    info: [],
    columns: [
      { name: "id", type: "int", nullable: false, default: null, key: "PRI" },
      { name: "label", type: "varchar", nullable: true, default: null },
    ],
    indexes: [
      {
        name: "PRIMARY",
        primary: true,
        unique: true,
        columns: [{ name: "id", sequence: 1, cardinality: 10, subPart: null }],
      },
    ],
    relations: [],
    triggers: [],
    ...overrides,
  };
}

test("builds a composite row key in primary-key order", () => {
  const key = rowKeyFor(
    [42, "alpha", "open"],
    ["id", "code", "status"],
    ["code", "id"],
  );

  assert.deepEqual(key, [
    { column: "code", value: "alpha" },
    { column: "id", value: 42 },
  ]);
});

test("rejects rows that are missing a primary-key column", () => {
  assert.equal(rowKeyFor(["alpha"], ["code"], ["id"]), null);
  assert.equal(rowKeyFor([1], ["id"], []), null);
});

test("enables editing only for tables with a primary key", () => {
  const config = rowEditingConfig(detail());
  assert.deepEqual(config?.primaryKey, ["id"]);
  assert.deepEqual(config?.columns.label, { editable: true, nullable: true, reason: undefined });

  assert.equal(rowEditingConfig(detail({ kind: "view" })), null);
  assert.equal(rowEditingConfig(detail({ indexes: [] })), null);
  assert.equal(rowEditingConfig(undefined), null);
});

test("marks binary and generated columns read-only", () => {
  const config = rowEditingConfig(
    detail({
      columns: [
        { name: "id", type: "int", nullable: false, default: null, key: "PRI" },
        { name: "payload", type: "bytea", nullable: true, default: null },
        { name: "tags", type: "text[]", nullable: true, default: null },
        {
          name: "label",
          type: "varchar",
          nullable: true,
          default: null,
          extra: "generated stored",
        },
      ],
    }),
  );

  assert.equal(config?.columns.payload?.editable, false);
  assert.equal(config?.columns.payload?.reason, "Binary columns are read-only.");
  assert.equal(config?.columns.tags?.editable, false);
  assert.equal(config?.columns.tags?.reason, "Array columns are read-only.");
  assert.equal(config?.columns.label?.editable, false);
  assert.match(config?.columns.label?.reason ?? "", /Generated/);
});
