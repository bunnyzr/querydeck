/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { PostgreSQL, MySQL, sql } from "@codemirror/lang-sql";
import { EditorState } from "@codemirror/state";
import {
  sqlCompletionSource,
  type SQLCatalog,
  type SQLCatalogTable,
} from "./sql-completion.ts";

type Dialect = "postgres" | "mysql";

function table(name: string, columns: string[], kind: "table" | "view" = "table"): SQLCatalogTable {
  return { name, kind, columns };
}

function catalog(overrides: Partial<SQLCatalog> = {}): SQLCatalog {
  return {
    searchPath: ["public"],
    schemaNames: ["public", "reporting"],
    schemas: new Map([
      [
        "public",
        new Map([
          ["users", table("users", ["id", "email", "name"])],
          ["orders", table("orders", ["id", "user_id", "total"])],
          ["active_users", table("active_users", ["id", "email"], "view")],
        ]),
      ],
    ]),
    ...overrides,
  };
}

function complete(
  docWithCursor: string,
  options: {
    sourceType?: Dialect;
    catalog?: SQLCatalog;
    explicit?: boolean;
    schema?: string;
  } = {},
): CompletionResult | null {
  const marker = docWithCursor.indexOf("|");
  const doc =
    marker >= 0
      ? docWithCursor.slice(0, marker) + docWithCursor.slice(marker + 1)
      : docWithCursor;
  const pos = marker >= 0 ? marker : doc.length;
  const sourceType = options.sourceType ?? "postgres";
  const dialect = sourceType === "mysql" ? MySQL : PostgreSQL;
  const state = EditorState.create({ doc, extensions: [sql({ dialect })] });
  const context = new CompletionContext(state, pos, options.explicit ?? false);
  const source = sqlCompletionSource({
    sourceType,
    schema: options.schema ?? "public",
    catalog: () => options.catalog ?? catalog(),
    ensureSchema: () => {},
  });

  const result = source(context);

  return result instanceof Promise ? null : result;
}

function labels(result: CompletionResult | null): string[] {
  return result ? result.options.map((option) => option.label) : [];
}

test("completes unqualified tables from the search path", () => {
  assert.deepEqual(
    labels(complete("SELECT * FROM us")).includes("users"),
    true,
  );
});

test("completes tables after a schema prefix", () => {
  const result = labels(complete("SELECT * FROM public.us"));
  assert.ok(result.includes("users"));
  assert.ok(result.includes("orders"));
});

test("completes columns after an alias", () => {
  const result = labels(complete("SELECT * FROM public.users u WHERE u.", { explicit: true }));
  assert.deepEqual(result, ["id", "email", "name"]);
});

test("resolves aliases defined without a schema prefix", () => {
  const result = labels(complete("SELECT * FROM users u WHERE u.", { explicit: true }));
  assert.deepEqual(result, ["id", "email", "name"]);
});

test("completes columns of the tables in scope", () => {
  const result = labels(complete("SELECT * FROM public.users WHERE em"));
  assert.ok(result.includes("email"));
});

test("completes tables after TRUNCATE TABLE", () => {
  assert.ok(labels(complete("TRUNCATE TABLE us")).includes("users"));
});

test("completes the select list from the from clause", () => {
  const result = labels(complete("SELECT na| FROM public.users"));
  assert.ok(result.includes("name"));
});

test("follows joins", () => {
  const result = labels(complete("SELECT * FROM public.users u JOIN public.orders o ON o.", { explicit: true }));
  assert.deepEqual(result, ["id", "user_id", "total"]);
});

test("offers schema names", () => {
  assert.ok(labels(complete("SELECT * FROM rep")).includes("reporting"));
});

test("does not complete an unknown schema", () => {
  assert.equal(complete("SELECT * FROM nope.", { explicit: true }), null);
});

test("stops at an alias position", () => {
  assert.equal(complete("SELECT * FROM public.users ", { explicit: true }), null);
});

test("skips string literals", () => {
  assert.equal(complete("SELECT 'us"), null);
});

test("completes CTE names in the from clause", () => {
  const result = labels(
    complete("WITH recent AS (SELECT id FROM public.orders) SELECT * FROM rec"),
  );
  assert.ok(result.includes("recent"));
});

test("completes insert column lists", () => {
  const result = labels(complete("INSERT INTO public.users (em", { explicit: true }));
  assert.ok(result.includes("email"));
});

test("merges nested subquery scopes", () => {
  const result = labels(
    complete(
      "SELECT * FROM public.users u WHERE EXISTS (SELECT 1 FROM public.orders o WHERE o.",
      { explicit: true },
    ),
  );
  assert.deepEqual(result, ["id", "user_id", "total"]);
});

test("resolves correlated outer aliases", () => {
  const result = labels(
    complete(
      "SELECT * FROM public.users u WHERE EXISTS (SELECT 1 FROM public.orders o WHERE u.",
      { explicit: true },
    ),
  );
  assert.deepEqual(result, ["id", "email", "name"]);
});

test("registers beside keyword completion on the SQL language", () => {
  const source = sqlCompletionSource({
    sourceType: "postgres",
    schema: "public",
    catalog,
    ensureSchema: () => {},
  });
  const doc = "SELECT * FROM us";
  const state = EditorState.create({
    doc,
    extensions: [
      sql({ dialect: PostgreSQL }),
      PostgreSQL.language.data.of({ autocomplete: source }),
    ],
  });

  const sources = state.languageDataAt<CompletionSource>("autocomplete", state.doc.length);
  assert.ok(sources.includes(source));
  assert.ok(sources.length >= 2);
});

test("quotes identifiers that need it", () => {
  const mixed = {
    searchPath: ["app"],
    schemaNames: ["app"],
    schemas: new Map([
      ["app", new Map([["Order Items", table("Order Items", ["id"])]])],
    ]),
  };

  const result = complete("SELECT * FROM ord", {
    sourceType: "mysql",
    catalog: mixed,
    schema: "app",
  });
  const option = result?.options.find((candidate) => candidate.label === "Order Items");
  assert.equal(option?.apply, "`Order Items`");
});
