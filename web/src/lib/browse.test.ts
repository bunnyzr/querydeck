/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import type { Connection } from "../api/types.ts";
import {
  analyzeClause,
  browseObjectPath,
  buildBrowseView,
  buildFilterPreview,
  createBrowseState,
  type BrowseState,
} from "./browse.ts";
import type { BrowseFilter } from "./browse-filters.ts";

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

test("gives MongoDB collections a stable object path", () => {
  const state = createBrowseState(
    connection({ type: "mongodb", database: "documents" }),
    {
      id: "collection:documents.history",
      name: "history",
      kind: "collection",
      expandable: false,
      meta: { database: "documents" },
    },
  );

  assert.equal(state?.path, "mongo:documents.history");
  assert.equal(
    browseObjectPath({
      kind: "mongo",
      name: "history",
      path: "",
      database: "documents",
      offset: 0,
    }),
    "mongo:documents.history",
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

test("respects comment and escape rules per dialect", () => {
  // MySQL "--" starts a comment only before whitespace; "1--2" is arithmetic.
  const arithmetic = "WHERE delta = 1--2";
  const mysql = analyzeClause(arithmetic, "mysql");
  assert.equal(mysql.contentEnd, arithmetic.length);
  assert.equal(mysql.hasPagination, false);

  assert.equal(analyzeClause("WHERE id = 1 -- LIMIT 5", "mysql").hasPagination, false);

  // A standard PostgreSQL string keeps backslashes literal, so the quote
  // closes the string and LIMIT is a real top-level clause.
  assert.equal(
    analyzeClause("WHERE path = 'C:\\' LIMIT 5", "postgres").hasPagination,
    true,
  );

  // E'...' strings do escape the quote, so LIMIT stays inside the string.
  assert.equal(
    analyzeClause("WHERE path = E'it\\'s LIMIT 5'", "postgres").hasPagination,
    false,
  );
  assert.equal(
    analyzeClause("WHERE note = E'a;b'", "postgres").hasMultipleStatements,
    false,
  );
});

test("keeps an arithmetic double dash in the generated clause", () => {
  const view = buildBrowseView(
    connection({ type: "mysql", database: "app" }),
    browse({ database: "app", clause: "WHERE delta = 1--2" }),
    100,
    0,
  );
  assert.ok(view.kind === "sql");
  assert.ok(view.sql.includes("WHERE delta = 1--2\nLIMIT 100"));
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

function textFilter(overrides: Partial<BrowseFilter> = {}): BrowseFilter {
  return {
    id: "f1",
    column: "device_id",
    columnType: "VARCHAR",
    kind: "text",
    operator: "equals",
    value: "B1020Y0HE0000017",
    ...overrides,
  };
}

function filterSql(
  source: "mysql" | "postgres",
  overrides: Partial<BrowseFilter>,
  extra: Partial<BrowseState> = {},
): string {
  const view =
    source === "mysql"
      ? buildBrowseView(
          connection({ type: "mysql", database: "app" }),
          browse({
            database: "app",
            name: "user_settings",
            columns: [overrides.column ?? "device_id"],
            filters: [textFilter(overrides)],
            ...extra,
          }),
          100,
          0,
        )
      : buildBrowseView(
          connection(),
          browse({
            schema: "public",
            name: "user_settings",
            columns: [overrides.column ?? "device_id"],
            filters: [textFilter(overrides)],
            ...extra,
          }),
          100,
          0,
        );

  return view.kind === "sql" ? view.sql : "";
}

test("compares a string column directly with a plain literal", () => {
  assert.equal(
    filterSql("mysql", {}),
    [
      "SELECT *",
      "FROM `app`.`user_settings`",
      "WHERE (`device_id` = 'B1020Y0HE0000017')",
      "LIMIT 100 OFFSET 0;",
    ].join("\n"),
  );
  assert.match(filterSql("postgres", { columnType: "varchar" }), /WHERE \("device_id" = 'B1020Y0HE0000017'\)/);
});

test("escapes quotes and backslashes in literals", () => {
  const value = "O'Brien\\path";
  assert.equal(
    filterSql("mysql", { value }),
    [
      "SELECT *",
      "FROM `app`.`user_settings`",
      "WHERE (`device_id` = 'O''Brien\\\\path')",
      "LIMIT 100 OFFSET 0;",
    ].join("\n"),
  );
  assert.match(filterSql("postgres", { columnType: "text", value }), /"device_id" = E'O''Brien\\\\path'/);
});

test("keeps the cast for text-like columns that cannot compare as text", () => {
  assert.match(
    filterSql("mysql", { column: "payload", columnType: "JSON" }),
    /CAST\(`payload` AS CHAR\) = 'B1020Y0HE0000017'/,
  );
  assert.match(
    filterSql("postgres", { column: "payload", columnType: "jsonb" }),
    /CAST\("payload" AS TEXT\) = 'B1020Y0HE0000017'/,
  );
});

test("compares string types with modifiers without a cast", () => {
  for (const columnType of [
    "VARCHAR(64)",
    "varchar(64)",
    "CHAR(36)",
    "char(36)",
    "character varying(255)",
  ]) {
    const sql = filterSql("postgres", { columnType });
    assert.match(sql, /"device_id" = 'B1020Y0HE0000017'/, columnType);
    assert.doesNotMatch(sql, /CAST/, columnType);
  }

  assert.match(
    filterSql("mysql", { columnType: "VARCHAR(64)" }),
    /`device_id` = 'B1020Y0HE0000017'/,
  );
});

test("does not cast saved text filters on scalar columns", () => {
  const sql = filterSql("mysql", { column: "id", columnType: "BIGINT" });
  assert.match(sql, /WHERE \(`id` = 'B1020Y0HE0000017'\)/);
  assert.doesNotMatch(sql, /CAST/);
  assert.doesNotMatch(
    filterSql("postgres", { column: "payload", columnType: "" }),
    /CAST/,
  );
});

test("casts pattern filters on non-string scalar columns", () => {
  const pattern = filterSql("postgres", {
    column: "id",
    columnType: "uuid",
    operator: "like",
    value: "%a%",
  });
  assert.match(pattern, /CAST\("id" AS TEXT\) LIKE '%a%'/);

  assert.doesNotMatch(
    filterSql("postgres", { column: "id", columnType: "uuid" }),
    /CAST/,
  );
  assert.doesNotMatch(
    filterSql("postgres", {
      columnType: "varchar(64)",
      operator: "like",
      value: "%a%",
    }),
    /CAST/,
  );
});

test("passes LIKE patterns through without escaping wildcards", () => {
  assert.match(
    filterSql("mysql", { operator: "like", value: "%50_%" }),
    /`device_id` LIKE '%50_%'/,
  );
  assert.match(
    filterSql("postgres", { columnType: "text", operator: "not_like", value: "%50_%" }),
    /"device_id" NOT LIKE '%50_%'/,
  );
  assert.match(
    filterSql("postgres", { columnType: "text", operator: "ilike", value: "%ab%" }),
    /"device_id" ILIKE '%ab%'/,
  );
  assert.match(
    filterSql("postgres", { columnType: "text", operator: "not_ilike", value: "%ab%" }),
    /"device_id" NOT ILIKE '%ab%'/,
  );
});

test("skips disabled filters", () => {
  const sql = filterSql("mysql", { enabled: false, operator: "like", value: "%a%" });
  assert.equal(sql, ["SELECT *", "FROM `app`.`user_settings`", "LIMIT 100 OFFSET 0;"].join("\n"));
});

test("previews the filter clause", () => {
  assert.equal(
    buildFilterPreview("mysql", [textFilter({ operator: "like", value: "%a%" })], "all"),
    "(`device_id` LIKE '%a%')",
  );
  assert.equal(
    buildFilterPreview(
      "postgres",
      [
        textFilter({ id: "f1", column: "a", operator: "equals", value: "1" }),
        textFilter({ id: "f2", column: "b", operator: "equals", value: "2" }),
      ],
      "any",
    ),
    '("a" = \'1\' OR "b" = \'2\')',
  );
  assert.equal(buildFilterPreview("mysql", [textFilter({ enabled: false })], "all"), "");
});

test("previews the Mongo filter document", () => {
  assert.equal(
    buildFilterPreview(
      "mongodb",
      [
        textFilter({
          column: "event",
          columnType: "string",
          operator: "contains",
          value: "fail",
        }),
      ],
      "all",
    ),
    '{"event":{"$regex":"fail","$options":"i"}}',
  );
});

test("builds contains filters from LIKE with an explicit escape character", () => {
  const value = "50%_#";
  assert.match(
    filterSql("mysql", { operator: "contains", value }),
    /`device_id` LIKE '%50#%#_##%' ESCAPE '#'/,
  );
  assert.match(
    filterSql("postgres", { columnType: "text", operator: "not_contains", value }),
    /"device_id" NOT ILIKE '%50#%#_##%' ESCAPE '#'/,
  );
  assert.match(
    filterSql("mysql", { operator: "starts_with", value: "ab" }),
    /`device_id` LIKE 'ab%' ESCAPE '#'/,
  );
  assert.match(
    filterSql("postgres", { columnType: "text", operator: "ends_with", value: "ab" }),
    /"device_id" ILIKE '%ab' ESCAPE '#'/,
  );
});

test("search matches with LIKE across columns", () => {
  const sql = buildBrowseView(
    connection({ type: "mysql", database: "app" }),
    browse({ database: "app", name: "user_settings", columns: ["device_id", "payload"], search: "B10%" }),
    100,
    0,
  );
  assert.equal(
    sql.kind === "sql" ? sql.sql : "",
    [
      "SELECT *",
      "FROM `app`.`user_settings`",
      "WHERE (`device_id` LIKE '%B10#%%' ESCAPE '#' OR `payload` LIKE '%B10#%%' ESCAPE '#')",
      "LIMIT 100 OFFSET 0;",
    ].join("\n"),
  );
});

test("PostgreSQL search casts typed columns to text", () => {
  const view = buildBrowseView(
    connection(),
    browse({ schema: "public", name: "user_settings", columns: ["id", "device_id"], search: "b10" }),
    100,
    0,
  );
  assert.equal(
    view.kind === "sql" ? view.sql : "",
    [
      "SELECT *",
      'FROM "public"."user_settings"',
      'WHERE (CAST("id" AS TEXT) ILIKE \'%b10%\' ESCAPE \'#\' OR CAST("device_id" AS TEXT) ILIKE \'%b10%\' ESCAPE \'#\')',
      "LIMIT 100 OFFSET 0;",
    ].join("\n"),
  );
});

test("date filters compare the literal directly", () => {
  const view = buildBrowseView(
    connection(),
    browse({
      schema: "public",
      name: "events",
      columns: ["created_at"],
      filters: [
        {
          id: "f1",
          column: "created_at",
          columnType: "timestamptz",
          kind: "date",
          operator: "greater_or_equal",
          value: "2024-01-01T00:00",
        },
      ],
    }),
    100,
    0,
  );
  assert.match(
    view.kind === "sql" ? view.sql : "",
    /"created_at" >= '2024-01-01T00:00'/,
  );
});
