import type { Connection, HistoryEntry, SchemaNode, SourceType } from "@/api/types";
import {
  browseObjectPath,
  buildBrowseView,
  createBrowseState,
  nodeObjectPath,
  type BrowseState,
} from "@/lib/browse";
import {
  createTab,
  defaultSQLContext,
  historyView,
  nextTabTitle,
  type EditorView,
  type QueryTab,
  type SQLContext,
  viewForNode,
} from "@/lib/query";
import { nodeDatabase, nodeSchema } from "@/lib/schema";
import { runTab } from "@/lib/execution";
import { queryClient } from "@/lib/query-client";
import { toast } from "@/stores/toast";
import { useUI } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";

export const BROWSE_PAGE_SIZE = 100;

export function connectionsFromCache(): Connection[] {
  return queryClient.getQueryData<Connection[]>(["connections"]) ?? [];
}

// forgetConnection releases everything tied to a deleted connection: open
// tabs, the sidebar selection, and a pinned structure inspector.
export function forgetConnection(connectionId: string): void {
  const workspace = useWorkspace.getState();
  for (const tab of workspace.tabs) {
    if (tab.connectionId === connectionId) {
      useWorkspace.getState().closeTab(tab.id);
    }
  }

  const current = useWorkspace.getState();
  if (current.selectedConnectionId === connectionId) {
    current.setSelectedConnection(null);
  }

  const ui = useUI.getState();
  if (ui.pinnedStructure?.connectionId === connectionId) {
    ui.clearPinnedStructure();
  }
}

export function openNewQueryTab(
  connectionId?: string,
  contextOverride?: SQLContext,
): string | null {
  const connections = connectionsFromCache();
  const state = useWorkspace.getState();
  const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId);

  const connection =
    connections.find((candidate) => candidate.id === connectionId) ??
    connections.find((candidate) => candidate.id === state.selectedConnectionId) ??
    connections.find((candidate) => candidate.id === activeTab?.connectionId) ??
    connections[0];

  if (!connection) {
    toast.info("Create a connection before opening a query tab.");
    return null;
  }

  const context =
    contextOverride ??
    state.connectionContexts[connection.id] ??
    defaultSQLContext(connection);
  if (context) {
    state.setConnectionContext(connection.id, context);
  }

  const tab = createTab(connection, {
    title: nextTabTitle(state.tabs),
    context,
  });
  state.addTab(tab);
  return tab.id;
}

export function sqlContextForNode(
  connection: Connection,
  node: SchemaNode,
): SQLContext | undefined {
  if (node.kind === "database" && connection.type === "mysql") {
    return { database: node.name };
  }
  if (node.kind === "schema" && connection.type === "postgres") {
    return { schema: node.name };
  }
  if (node.kind === "table" || node.kind === "view") {
    if (connection.type === "mysql") {
      return { database: nodeDatabase(connection, node) };
    }
    if (connection.type === "postgres") {
      return { schema: nodeSchema(node) };
    }
  }
  return undefined;
}

export function objectQueryTitle(sourceType: SourceType, title: string): string {
  const mode = sourceType === "mysql" || sourceType === "postgres" ? "SQL" : "query";
  return `${title} · ${mode}`;
}

function cloneEditorView(view: EditorView): EditorView {
  switch (view.kind) {
    case "sql":
      return { kind: "sql", sql: view.sql };
    case "redis":
      return { kind: "redis", commands: view.commands };
    case "mongo":
      return { kind: "mongo", command: view.command, database: view.database };
    case "http":
      return { kind: "http", method: view.method, path: view.path, body: view.body };
  }
}

// openBrowseQueryTab opens the full editor for the object a data tab is
// showing. The data tab stays open, so its filters, page, sort, and selection
// survive; the generated statement from the current page seeds the editor.
export function openBrowseQueryTab(
  connection: Connection,
  browse: BrowseState,
  view: EditorView,
): void {
  const state = useWorkspace.getState();
  const objectPath = browseObjectPath(browse);
  const existing = objectPath
    ? state.tabs.find(
        (candidate) =>
          candidate.connectionId === connection.id &&
          candidate.objectPath === objectPath &&
          !candidate.browse,
      )
    : undefined;
  if (existing) {
    state.setActiveTab(existing.id);
    return;
  }

  const context =
    browse.kind === "sql"
      ? { database: browse.database, schema: browse.schema }
      : undefined;
  if (context) {
    state.setConnectionContext(connection.id, context);
  }

  state.addTab(
    createTab(connection, {
      title: objectQueryTitle(connection.type, browse.name),
      view: cloneEditorView(view),
      context,
      objectPath,
    }),
  );
}

export function openNodeQueryTab(connection: Connection, node: SchemaNode): boolean {
  const template = viewForNode(connection, node);
  if (!template) {
    return false;
  }

  const state = useWorkspace.getState();
  const objectPath = nodeObjectPath(connection, node) || undefined;
  const existing = objectPath
    ? state.tabs.find(
        (tab) =>
          tab.connectionId === connection.id &&
          tab.objectPath === objectPath &&
          !tab.browse,
      )
    : undefined;
  if (existing) {
    state.setActiveTab(existing.id);
    return true;
  }

  const context = sqlContextForNode(connection, node);
  if (context) {
    state.setConnectionContext(connection.id, context);
  }
  state.addTab(
    createTab(connection, {
      title: objectQueryTitle(connection.type, template.title),
      view: template.view,
      context,
      objectPath,
    }),
  );
  return true;
}

export function openNodeDataTab(connection: Connection, node: SchemaNode): boolean {
  const browse = createBrowseState(connection, node);
  if (!browse) {
    return openNodeQueryTab(connection, node);
  }

  const state = useWorkspace.getState();
  const objectPath = browseObjectPath(browse);
  const existing = objectPath
    ? state.tabs.find(
        (tab) =>
          tab.connectionId === connection.id &&
          tab.browse &&
          browseObjectPath(tab.browse) === objectPath,
      )
    : undefined;
  if (existing) {
    state.setActiveTab(existing.id);
    return true;
  }

  const tab = createTab(connection, {
    title: node.name,
    limit: BROWSE_PAGE_SIZE,
    browse,
    objectPath,
  });
  state.addTab(tab);
  runBrowseState(tab, connection, browse, BROWSE_PAGE_SIZE);
  return true;
}

export function runBrowseState(
  tab: QueryTab,
  connection: Connection,
  browse: BrowseState,
  pageSize = tab.limit,
): void {
  useWorkspace.getState().patchTab(tab.id, {
    browse,
    limit: pageSize,
    view: buildBrowseView(connection, browse, pageSize, browse.offset),
  });
  void runTab(tab.id);
}

export function applyBrowseChange(
  tab: QueryTab,
  connection: Connection,
  change: Partial<BrowseState>,
  pageSize = tab.limit,
): void {
  if (!tab.browse) {
    return;
  }

  runBrowseState(tab, connection, { ...tab.browse, ...change }, pageSize);
}

export function rememberBrowseColumns(tab: QueryTab, columns: string[]): void {
  const state = useWorkspace.getState();
  const currentTab = state.tabs.find((candidate) => candidate.id === tab.id);
  if (!currentTab?.browse || columns.length === 0) {
    return;
  }

  const current = currentTab.browse.columns ?? [];
  if (
    current.length === columns.length &&
    current.every((column, index) => column === columns[index])
  ) {
    return;
  }

  state.patchTab(tab.id, {
    browse: { ...currentTab.browse, columns },
  });
}

function statementTitle(statement: string): string {
  const line = statement
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part && !part.startsWith("--") && !part.startsWith("#"));

  if (!line) {
    return "History query";
  }

  return line.length > 34 ? `${line.slice(0, 33)}…` : line;
}

export function openHistoryEntry(entry: HistoryEntry): string | null {
  if (!entry.connectionId) {
    toast.error("The connection for this query no longer exists.");
    return null;
  }

  const connection = connectionsFromCache().find(
    (candidate) => candidate.id === entry.connectionId,
  );
  if (!connection) {
    toast.error("This connection is unavailable. Your access may have been revoked.");
    void queryClient.invalidateQueries({ queryKey: ["connections"] });
    return null;
  }

  const context: SQLContext | undefined =
    entry.sourceType === "mysql"
      ? { database: entry.database }
      : entry.sourceType === "postgres"
        ? { schema: entry.database }
        : undefined;

  const state = useWorkspace.getState();
  if (context) {
    state.setConnectionContext(connection.id, context);
  }
  const tab = createTab(connection, {
    title: statementTitle(entry.statement),
    view: historyView(entry),
    context,
  });
  state.addTab(tab);
  return tab.id;
}
