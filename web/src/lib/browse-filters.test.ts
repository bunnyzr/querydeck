/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import { filterKindForType, filterOperators } from "./browse-filters.ts";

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

test("text operators label equality as =", () => {
  const operators = filterOperators("text").map((option) => option.label);
  assert.ok(operators.includes("="));
  assert.ok(operators.includes("≠"));
  assert.ok(operators.includes("contains"));
  assert.ok(operators.includes("is null"));
});
