import { api, ApiError, isAbortError } from "@/api/client";
import type { Connection, ExecuteInput } from "@/api/types";
import { defaultResultView, type QueryTab as QueryTabModel } from "@/lib/query";
import { queryClient } from "@/lib/query-client";
import { toast } from "@/stores/toast";
import { useWorkspace } from "@/stores/workspace";

const controllers = new Map<string, AbortController>();

function connectionFor(id: string): Connection | undefined {
  const connections = queryClient.getQueryData<Connection[]>(["connections"]);
  return connections?.find((connection) => connection.id === id);
}

function inputFor(tab: QueryTabModel, selection?: string): ExecuteInput | string {
  switch (tab.view.kind) {
    case "sql": {
      const sql = selection && selection.trim() ? selection : tab.view.sql;
      if (!sql.trim()) {
        return "Enter a SQL statement to run.";
      }
      return {
        kind: "sql",
        sql,
        database: tab.context?.database,
        schema: tab.context?.schema,
        limit: tab.limit,
      };
    }

    case "redis": {
      const command = selection && selection.trim() ? selection : tab.view.commands;
      if (!command.trim()) {
        return "Enter a Redis command to run.";
      }
      return { kind: "redis", command, limit: tab.limit };
    }

    case "mongo": {
      const command = selection && selection.trim() ? selection : tab.view.command;
      if (!command.trim()) {
        return "Enter a MongoDB command to run.";
      }
      return {
        kind: "mongo",
        command,
        database: tab.view.database,
        limit: tab.limit,
      };
    }

    case "http": {
      const path = tab.view.path.trim();
      if (!path) {
        return "Enter a request path to run.";
      }
      const body = selection && selection.trim() ? selection : tab.view.body;
      return {
        kind: "http",
        method: tab.view.method || "GET",
        path,
        body,
        limit: tab.limit,
      };
    }
  }
}

export function cancelTabQuery(tabId: string) {
  controllers.get(tabId)?.abort();
}

export function cancelAllTabQueries() {
  for (const controller of controllers.values()) {
    controller.abort();
  }
  controllers.clear();
}

export async function runTab(tabId: string, selection?: string): Promise<void> {
  const store = useWorkspace.getState();
  const tab = store.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) {
    return;
  }

  const connection = connectionFor(tab.connectionId);
  if (!connection) {
    toast.error("This connection is no longer available. Refresh the connection list.");
    void queryClient.invalidateQueries({ queryKey: ["connections"] });
    return;
  }

  const input = inputFor(tab, selection);
  if (typeof input === "string") {
    toast.info(input);
    return;
  }

  const existing = controllers.get(tabId);
  if (existing) {
    existing.abort();
  }

  const controller = new AbortController();
  controllers.set(tabId, controller);

  useWorkspace.getState().patchTab(tabId, {
    running: true,
    requestError: null,
    execError: null,
  });

  try {
    const response = await api.execute(connection.id, input, controller.signal);
    if (controllers.get(tabId) !== controller) {
      return;
    }

    const first = response.results[0];
    const latest = useWorkspace.getState().tabs.find((candidate) => candidate.id === tabId);
    useWorkspace.getState().patchTab(tabId, {
      running: false,
      results: response.results,
      resultVersion: (latest?.resultVersion ?? 0) + 1,
      execError: response.error ?? null,
      requestError: null,
      selectedResult: 0,
      resultView: first ? defaultResultView(first) : "table",
      lastRunAt: new Date().toISOString(),
    });

    void queryClient.invalidateQueries({ queryKey: ["history"] });
  } catch (error) {
    if (controllers.get(tabId) !== controller) {
      return;
    }

    if (isAbortError(error)) {
      useWorkspace.getState().patchTab(tabId, { running: false });
      toast.info("Query canceled.");
    } else {
      const message =
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "The query could not be run.";

      useWorkspace.getState().patchTab(tabId, {
        running: false,
        requestError: message,
      });

      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: ["connections"] });
      }

      toast.error(message);
    }

    void queryClient.invalidateQueries({ queryKey: ["history"] });
  } finally {
    if (controllers.get(tabId) === controller) {
      controllers.delete(tabId);
    }
  }
}

export function runActiveTab(selection?: string): void {
  const { activeTabId } = useWorkspace.getState();
  if (activeTabId) {
    void runTab(activeTabId, selection);
  }
}
