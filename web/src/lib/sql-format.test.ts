/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import { formatSQL } from "./sql-format.ts";

test("keeps short clauses on one line", async () => {
  const formatted = await formatSQL(
    "EXPLAIN SELECT * FROM `app`.`order_items` LIMIT 100 OFFSET 0;",
    "mysql",
  );

  assert.equal(
    formatted,
    [
      "EXPLAIN",
      "SELECT *",
      "FROM `app`.`order_items`",
      "LIMIT 100",
      "OFFSET 0;",
    ].join("\n"),
  );
});

test("formats PostgreSQL lists and predicates compactly", async () => {
  const formatted = await formatSQL(
    "select id,event from events where id=1 and payload is not null;",
    "postgres",
  );

  assert.equal(
    formatted,
    ["SELECT id, event", "FROM events", "WHERE id = 1 AND payload IS NOT NULL;"].join(
      "\n",
    ),
  );
});

test("keeps nested queries readable", async () => {
  const formatted = await formatSQL(
    "SELECT * FROM (SELECT id, name FROM users WHERE active = 1) t WHERE t.id IN (1, 2, 3);",
    "postgres",
  );

  assert.equal(
    formatted,
    [
      "SELECT *",
      "FROM",
      "  (",
      "    SELECT id, name",
      "    FROM users",
      "    WHERE active = 1",
      "  ) t",
      "WHERE t.id IN (1, 2, 3);",
    ].join("\n"),
  );
});

test("does not confuse dollar signs in identifiers with dollar quotes", async () => {
  const formatted = await formatSQL(
    "SELECT foo$bar$ 'line1\nline2' AS x FROM t;",
    "postgres",
  );

  assert.ok(formatted.includes("foo$bar$ 'line1\nline2' AS x"));
});

test("does not join lines inside a multiline string", async () => {
  const formatted = await formatSQL(
    "SELECT 'line1\n  line2' AS x FROM t;",
    "postgres",
  );

  assert.ok(formatted.includes("'line1\n  line2' AS x"));
});

test("does not join lines inside a dollar-quoted body", async () => {
  const formatted = await formatSQL(
    "CREATE OR REPLACE FUNCTION f() RETURNS trigger AS $body$ BEGIN\n  NEW.updated_at = NOW();\n  RETURN NEW;\nEND; $body$ LANGUAGE plpgsql;",
    "postgres",
  );

  assert.ok(formatted.includes("$body$ BEGIN\n  NEW.updated_at = NOW();\n  RETURN NEW;\nEND; $body$"));
});

test("does not join lines around comments", async () => {
  const formatted = await formatSQL(
    "-- header\nSELECT id, /* inline */ name FROM users -- tail\nWHERE id = 1;",
    "postgres",
  );

  assert.ok(formatted.includes("/* inline */"));
  assert.ok(formatted.includes("users -- tail"));
  assert.ok(!formatted.includes("SELECT id, /* inline */ name FROM users"));
});

test("handles nested block comments", async () => {
  const formatted = await formatSQL(
    "SELECT /* outer /* inner\nstill comment */ id\n*/ FROM t;",
    "postgres",
  );

  assert.ok(formatted.includes("/* outer /* inner\n  still comment */ id\n  */"));
});

test("treats hash as a MySQL comment but not a PostgreSQL operator", async () => {
  const mysql = await formatSQL("SELECT id # keep\nFROM users WHERE id = 1;", "mysql");
  const postgres = await formatSQL(
    "SELECT a # b AS x FROM t WHERE id = 1;",
    "postgres",
  );

  assert.ok(mysql.includes("id # keep"));
  assert.equal(postgres, ["SELECT a # b AS x", "FROM t", "WHERE id = 1;"].join("\n"));
});

test("ignores comment markers inside strings", async () => {
  const formatted = await formatSQL(
    "SELECT 'a--b' AS x, 'c/*d*/e' AS y FROM t;",
    "postgres",
  );

  assert.ok(formatted.includes("'a--b'"));
  assert.ok(formatted.includes("'c/*d*/e'"));
});

test("keeps long clauses broken across lines", async () => {
  const formatted = await formatSQL(
    "SELECT alpha_one, beta_two, gamma_three, delta_four, epsilon_five, zeta_six, eta_seven, theta_eight, iota_nine, kappa_ten FROM t;",
    "postgres",
  );

  assert.ok(formatted.startsWith("SELECT\n  alpha_one,"));
});
