/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import {
  activeFilters,
  appliedFilterValue,
  filterKindForType,
  filterOperators,
  filterValueIsValid,
  normalizeFilter,
  reconcileFilter,
} from "./browse-filters.ts";

test("treats integer type names as numbers", () => {
  for (const type of [
    "BIGINT",
    "bigint unsigned",
    "INT",
    "INTEGER",
    "MEDIUMINT",
    "SMALLINT",
    "TINYINT",
    "int2",
    "int4",
    "int8",
    "SERIAL",
    "BIGSERIAL",
    "NUMERIC(10,2)",
    "DECIMAL",
    "DOUBLE",
    "FLOAT",
    "REAL",
    "money",
  ]) {
    assert.equal(filterKindForType(type), "number", type);
  }
});

test("keeps array and text-like types on the text path", () => {
  for (const type of ["text", "VARCHAR(64)", "jsonb", "JSON", "_int4", "int4[]", "interval", "bytea"]) {
    assert.equal(filterKindForType(type), "text", type);
  }
});

test("maps boolean and temporal types", () => {
  assert.equal(filterKindForType("boolean"), "boolean");
  assert.equal(filterKindForType("TINYINT(1)"), "number");
  assert.equal(filterKindForType("timestamptz"), "date");
  assert.equal(filterKindForType("DATE"), "date");
  assert.equal(filterKindForType("time"), "date");
});

test("offers SQL operators for SQL sources", () => {
  const operators = filterOperators("text", "mysql").map((option) => option.label);
  assert.ok(operators.includes("="));
  assert.ok(operators.includes("≠"));
  assert.ok(operators.includes("LIKE"));
  assert.ok(operators.includes("NOT LIKE"));
  assert.ok(operators.includes("IS NULL"));
  assert.ok(!operators.includes("contains"));
  assert.ok(!operators.includes("ILIKE"));
});

test("adds ILIKE for PostgreSQL", () => {
  const operators = filterOperators("text", "postgres").map((option) => option.label);
  assert.ok(operators.includes("ILIKE"));
  assert.ok(operators.includes("NOT ILIKE"));
});

test("keeps the regex-backed helpers for MongoDB", () => {
  const operators = filterOperators("text", "mongodb").map((option) => option.label);
  assert.ok(operators.includes("contains"));
  assert.ok(operators.includes("starts with"));
  assert.ok(!operators.includes("LIKE"));
});

test("rewrites legacy text operators into LIKE patterns", () => {
  const base = {
    id: "f1",
    column: "device_id",
    columnType: "varchar",
    kind: "text" as const,
    value: "50%_",
  };

  assert.deepEqual(normalizeFilter({ ...base, operator: "contains" }, "mysql"), {
    ...base,
    operator: "like",
    value: "%50\\%\\_%",
  });
  assert.deepEqual(normalizeFilter({ ...base, operator: "not_contains" }, "postgres"), {
    ...base,
    operator: "not_ilike",
    value: "%50\\%\\_%",
  });
  assert.deepEqual(normalizeFilter({ ...base, operator: "starts_with" }, "mysql"), {
    ...base,
    operator: "like",
    value: "50\\%\\_%",
  });
  assert.deepEqual(normalizeFilter({ ...base, operator: "ends_with" }, "postgres"), {
    ...base,
    operator: "ilike",
    value: "%50\\%\\_",
  });
});

test("reconciles saved text filters with numeric columns", () => {
  const saved = {
    id: "f1",
    column: "id",
    columnType: "BIGINT",
    kind: "text" as const,
    operator: "like" as const,
    value: "12",
  };

  assert.deepEqual(reconcileFilter(saved, { type: "BIGINT" }, "mysql"), {
    ...saved,
    kind: "number",
    operator: "equals",
  });
});

test("keeps a value that still fits the reconciled kind", () => {
  const saved = {
    id: "f1",
    column: "id",
    columnType: "",
    kind: "text" as const,
    operator: "equals" as const,
    value: "12",
  };

  assert.deepEqual(reconcileFilter(saved, { type: "BIGINT" }, "postgres"), {
    ...saved,
    columnType: "BIGINT",
    kind: "number",
  });
});

test("leaves filters alone without live type metadata", () => {
  const saved = {
    id: "f1",
    column: "id",
    columnType: "",
    kind: "text" as const,
    operator: "equals" as const,
    value: "weeeewew",
  };

  assert.equal(reconcileFilter(saved, { type: "" }, "mysql"), saved);
  assert.equal(reconcileFilter(saved, undefined, "mysql"), saved);
  assert.equal(reconcileFilter(saved, { type: "BIGINT" }, "mongodb"), saved);
});

test("preserves whitespace in text and pattern values", () => {
  const base = {
    id: "f1",
    column: "device_id",
    columnType: "varchar",
    kind: "text" as const,
    operator: "like" as const,
  };

  assert.equal(appliedFilterValue({ ...base, value: " %a " }), " %a ");
  assert.equal(
    appliedFilterValue({ ...base, kind: "number", operator: "equals", value: " 12 " }),
    "12",
  );
  assert.equal(appliedFilterValue({ ...base, operator: "is_null", value: "x" }), "");
});

test("rejects date-filter values the database cannot parse", () => {
  const dateFilter = (columnType: string, value: string): boolean =>
    filterValueIsValid({
      id: "f1",
      column: "created_at",
      columnType,
      kind: "date",
      operator: "equals",
      value,
    });

  assert.equal(dateFilter("timestamptz", "2026-12-12"), true);
  assert.equal(dateFilter("timestamptz", "2026-12-12 10:35:22"), true);
  assert.equal(dateFilter("timestamptz", "2026-12-12T10:35:22Z"), true);
  assert.equal(dateFilter("timestamptz", "2026-12-12 10:35:22+08:00"), true);
  assert.equal(dateFilter("date", "2026-12-12"), true);
  assert.equal(dateFilter("time", "09:30"), true);
  assert.equal(dateFilter("time", "09:30:15.123"), true);

  // Date.parse accepts these, but SQL databases do not.
  assert.equal(dateFilter("timestamptz", "1"), false);
  assert.equal(dateFilter("date", "1"), false);
  assert.equal(dateFilter("timestamptz", "2026-02-30"), false);
  assert.equal(dateFilter("timestamptz", "2026-12-12T24:00:00"), false);
  assert.equal(dateFilter("timestamptz", "2026-12-12T10:00:00+25:00"), false);
  assert.equal(dateFilter("date", "2026-12-12 10:35:22"), false);
  assert.equal(dateFilter("time", "25:00"), false);
  assert.equal(dateFilter("time", "9:99"), false);
});

test("selects only enabled filters with usable values", () => {
  const base = {
    column: "id",
    columnType: "BIGINT",
    kind: "number" as const,
    operator: "equals" as const,
  };
  const filters = activeFilters([
    { ...base, id: "valid", value: "12" },
    { ...base, id: "blank", value: "  " },
    { ...base, id: "disabled", value: "12", enabled: false },
    {
      ...base,
      id: "null",
      column: "deleted_at",
      kind: "date",
      operator: "is_null",
      value: "",
    },
  ]);

  assert.deepEqual(
    filters.map((filter) => filter.id),
    ["valid", "null"],
  );
});
