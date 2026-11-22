/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import type { Connection } from "../api/types.ts";
import { analyzeClause, buildBrowseView, type BrowseState } from "./browse.ts";

function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    id: "conn-1",
    name: "Analytics",
    type: "postgres",
    host: "postgres",
    port: 5432,
    database: "querydeck",
    username: "postgres",
    options: {},
    access: "owner",
    grantCount: 0,
    hasPassword: true,
    hasApiKey: false,
    hasToken: false,
    canEdit: true,
    canManageGrants: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function browse(overrides: Partial<BrowseState> = {}): BrowseState {
  return {
    kind: "sql",
    name: "orders",
    path: "path",
    schema: "public",
    offset: 0,
    ...overrides,
  };
}

test("builds MySQL browse SQL with quoted identifiers", () => {
  const view = buildBrowseView(
    connection({ type: "mysql", database: "app" }),
    browse({ database: "app" }),
    100,
    0,
  );

  assert.deepEqual(view, {
    kind: "sql",
    sql: "SELECT *\nFROM `app`.`orders`\nLIMIT 100 OFFSET 0;",
  });
});

test("builds PostgreSQL browse SQL with a schema", () => {
  const view = buildBrowseView(
    connection(),
    browse({ schema: "reporting", name: "events" }),
    25,
    50,
  );

  assert.equal(
    view.kind === "sql" ? view.sql : "",
    'SELECT *\nFROM "reporting"."events"\nLIMIT 25 OFFSET 50;',
  );
});

test("append pagination after a custom clause", () => {
  const view = buildBrowseView(
    connection(),
    browse({ clause: "WHERE status = 'paid'\nORDER BY created_at DESC" }),
    100,
    200,
  );

  assert.equal(
    view.kind === "sql" ? view.sql : "",
    [
      "SELECT *",
      'FROM "public"."orders"',
      "WHERE status = 'paid'",
      "ORDER BY created_at DESC",
      "LIMIT 100 OFFSET 200;",
    ].join("\n"),
  );
});

test("a clause with its own LIMIT controls pagination", () => {
  const view = buildBrowseView(
    connection({ type: "mysql", database: "app" }),
    browse({ database: "app", clause: "WHERE total > 10 ORDER BY total DESC LIMIT 50;" }),
    100,
    0,
  );

  assert.equal(
    view.kind === "sql" ? view.sql : "",
    "SELECT *\nFROM `app`.`orders`\nWHERE total > 10 ORDER BY total DESC LIMIT 50;",
  );
});

test("search, filters, and sort are ignored while a clause is set", () => {
  const view = buildBrowseView(
    connection(),
    browse({
      clause: "WHERE archived = false",
      search: "needle",
      sort: { column: "total", direction: "desc" },
      filters: [
        {
          id: "f1",
          column: "status",
          columnType: "varchar",
          kind: "text",
          operator: "equals",
          value: "paid",
        },
      ],
    }),
    100,
    0,
  );

  const sql = view.kind === "sql" ? view.sql : "";
  assert.match(sql, /WHERE archived = false/);
  assert.doesNotMatch(sql, /needle/);
  assert.doesNotMatch(sql, /ORDER BY/);
  assert.doesNotMatch(sql, /"status"/);
});

test("drops a trailing comment before appending pagination", () => {
  const view = buildBrowseView(
    connection(),
    browse({ clause: "WHERE archived = false; -- current rows only" }),
    25,
    0,
  );

  assert.equal(
    view.kind === "sql" ? view.sql : "",
    [
      "SELECT *",
      'FROM "public"."orders"',
      "WHERE archived = false",
      "LIMIT 25 OFFSET 0;",
    ].join("\n"),
  );
});

test("MongoDB browsing keeps its command shape", () => {
  const view = buildBrowseView(
    connection({ type: "mongodb", database: "documents" }),
    browse({ kind: "mongo", name: "history", schema: undefined, database: "documents" }),
    50,
    100,
  );

  assert.equal(view.kind, "mongo");
  if (view.kind === "mongo") {
    assert.deepEqual(JSON.parse(view.command), {
      find: "history",
      filter: {},
      skip: 100,
      limit: 50,
    });
  }
});

test("detects top-level pagination keywords", () => {
  const plain = analyzeClause("WHERE id = 1", "postgres");
  assert.equal(plain.hasPagination, false);
  assert.equal(plain.hasMultipleStatements, false);

  const limited = analyzeClause("WHERE id = 1 LIMIT 10 OFFSET 20", "postgres");
  assert.equal(limited.hasPagination, true);
  assert.equal(limited.hasMultipleStatements, false);

  const fetched = analyzeClause("ORDER BY id FETCH FIRST 10 ROWS ONLY", "postgres");
  assert.equal(fetched.hasPagination, true);
  assert.equal(fetched.hasMultipleStatements, false);
});

test("ignores pagination inside subqueries, strings, and comments", () => {
  assert.equal(
    analyzeClause("WHERE id IN (SELECT id FROM other LIMIT 10)", "postgres").hasPagination,
    false,
  );
  assert.equal(
    analyzeClause("WHERE note = 'LIMIT 5' ORDER BY id", "postgres").hasPagination,
    false,
  );
  assert.equal(
    analyzeClause("WHERE note = $tag$ LIMIT 5 $tag$", "postgres").hasPagination,
    false,
  );
  assert.equal(
    analyzeClause("WHERE id = 1 # LIMIT 5", "mysql").hasPagination,
    false,
  );
  assert.equal(
    analyzeClause("WHERE `limit` = 1", "mysql").hasPagination,
    false,
  );
  assert.equal(
    analyzeClause("WHERE id = 1 /* LIMIT 5 */", "mysql").hasPagination,
    false,
  );
});

test("detects trailing statement separators without flagging a trailing comment", () => {
  assert.equal(analyzeClause("WHERE id = 1;", "postgres").hasMultipleStatements, false);
  assert.equal(analyzeClause("WHERE id = 1; -- done", "postgres").hasMultipleStatements, false);
  assert.equal(
    analyzeClause("WHERE id = 1; DROP TABLE orders", "postgres").hasMultipleStatements,
    true,
  );
  assert.equal(
    analyzeClause("WHERE note = 'a;b'", "postgres").hasMultipleStatements,
    false,
  );
});
