/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import { filterKindForType, filterOperators, normalizeFilter } from "./browse-filters.ts";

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
