import { api } from "@/api/client";
import type { CatalogResponse } from "@/api/types";
import type { SQLCatalog, SQLCatalogTable } from "./sql-completion.ts";

// The catalog changes when the schema does. A short TTL keeps names fresh
// without polling the metadata tables on every keystroke.
const TTL_MS = 60_000;
// A failed load backs off instead of retrying on every keystroke.
const RETRY_MS = 15_000;

interface ConnectionCatalog {
  searchPath: string[];
  schemaNames: string[];
  schemas: Map<string, Map<string, SQLCatalogTable>>;
  loadedAt: Map<string, number>;
  retryAt: Map<string, number>;
  pending: Map<string, Promise<void>>;
}

const catalogs = new Map<string, ConnectionCatalog>();

function stateFor(connectionId: string): ConnectionCatalog {
  const existing = catalogs.get(connectionId);
  if (existing) {
    return existing;
  }

  const created: ConnectionCatalog = {
    searchPath: [],
    schemaNames: [],
    schemas: new Map(),
    loadedAt: new Map(),
    retryAt: new Map(),
    pending: new Map(),
  };
  catalogs.set(connectionId, created);

  return created;
}

/** Loads one schema into the completion cache, or the default when omitted. */
export function ensureSQLCatalog(connectionId: string, schema?: string): void {
  void load(connectionId, schema);
}

/** Returns the cached catalog, or undefined until the first load lands. */
export function readSQLCatalog(connectionId: string): SQLCatalog | undefined {
  const state = catalogs.get(connectionId);
  if (!state || (state.schemas.size === 0 && state.schemaNames.length === 0)) {
    return undefined;
  }

  return {
    searchPath: state.searchPath,
    schemaNames: state.schemaNames,
    schemas: state.schemas,
  };
}

async function load(connectionId: string, schema?: string): Promise<void> {
  const state = stateFor(connectionId);
  const key = schema ?? "";

  if (isFresh(state, key)) {
    return;
  }
  const retryAt = state.retryAt.get(key);
  if (retryAt !== undefined && Date.now() < retryAt) {
    return;
  }

  const pending = state.pending.get(key);
  if (pending) {
    return pending;
  }

  const promise = api
    .getCatalog(connectionId, schema ? [schema] : undefined)
    .then((response) => {
      state.retryAt.delete(key);
      ingest(state, response, key);
    })
    .catch(() => {
      // Completion falls back to keywords. Back off so a broken catalog does
      // not turn every keystroke into a request.
      state.retryAt.set(key, Date.now() + RETRY_MS);
    })
    .finally(() => {
      state.pending.delete(key);
    });

  state.pending.set(key, promise);

  return promise;
}

function isFresh(state: ConnectionCatalog, key: string): boolean {
  const loadedAt = state.loadedAt.get(key);
  return loadedAt !== undefined && Date.now() - loadedAt < TTL_MS;
}

function ingest(state: ConnectionCatalog, response: CatalogResponse, key: string): void {
  state.searchPath = response.searchPath;
  state.schemaNames = response.schemaNames;

  const now = Date.now();
  for (const schema of response.schemas) {
    const tables = new Map<string, SQLCatalogTable>();
    for (const table of schema.tables) {
      tables.set(table.name, table);
    }
    state.schemas.set(schema.name, tables);
    state.loadedAt.set(schema.name, now);
  }
  state.loadedAt.set(key, now);
}
