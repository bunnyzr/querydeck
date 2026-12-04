import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import type { ExecuteError, QueryResult } from "@/api/types";
import { cancelTabQuery } from "@/lib/query-controllers";
import type { EditorView, QueryTab, ResultView, SQLContext } from "@/lib/query";

interface WorkspaceState {
  ownerUserId: string | null;
  tabs: QueryTab[];
  activeTabId: string | null;
  selectedConnectionId: string | null;
  connectionContexts: Record<string, SQLContext>;
  connectionsCollapsed: boolean;
  sidebarWidth: number;
  resultsHeight: number;
  addTab: (tab: QueryTab) => void;
  closeTab: (id: string) => void;
  setActiveTab: (id: string | null) => void;
  renameTab: (id: string, title: string) => void;
  updateView: (id: string, view: EditorView) => void;
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  setSelectedConnection: (id: string | null) => void;
  setConnectionContext: (connectionId: string, context: SQLContext) => void;
  setConnectionsCollapsed: (collapsed: boolean) => void;
  setSidebarWidth: (width: number) => void;
  setResultsHeight: (height: number) => void;
  ensureOwner: (userId: string) => void;
  resetWorkspace: () => void;
}

const MIN_SIDEBAR = 232;
const MAX_SIDEBAR = 420;
const MIN_RESULTS = 120;
const MAX_RESULTS = 900;

function clamp(value: number, minimum: number, maximum: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeTab(tab: QueryTab): QueryTab {
  return {
    ...tab,
    limit: tab.limit || 200,
    selectedResult: 0,
    resultView: (tab.resultView as ResultView) || "table",
    resultVersion: tab.resultVersion ?? 0,
    results: null as QueryResult[] | null,
    execError: null as ExecuteError | null,
    requestError: null,
    running: false,
  };
}

let writeTimer: ReturnType<typeof setTimeout> | undefined;
let pendingWrite: { name: string; value: string } | null = null;

function flushWrite() {
  if (!pendingWrite) {
    return;
  }

  try {
    localStorage.setItem(pendingWrite.name, pendingWrite.value);
  } catch {
    // Storage may be unavailable in private modes; the workspace still works in memory.
  }

  pendingWrite = null;
}

const debouncedStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    pendingWrite = { name, value };
    if (writeTimer) {
      clearTimeout(writeTimer);
    }
    writeTimer = setTimeout(flushWrite, 250);
  },
  removeItem: (name) => {
    pendingWrite = null;
    try {
      localStorage.removeItem(name);
    } catch {
      // Ignore.
    }
  },
};

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", flushWrite);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushWrite();
    }
  });
}

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      ownerUserId: null,
      tabs: [],
      activeTabId: null,
      selectedConnectionId: null,
      connectionContexts: {},
      connectionsCollapsed: false,
      sidebarWidth: 272,
      resultsHeight: 340,

      addTab: (tab) =>
        set((state) => ({
          tabs: [...state.tabs, tab],
          activeTabId: tab.id,
          selectedConnectionId: tab.connectionId,
        })),

      closeTab: (id) => {
        if (!get().tabs.some((tab) => tab.id === id)) {
          return;
        }
        cancelTabQuery(id);
        set((state) => {
          const index = state.tabs.findIndex((tab) => tab.id === id);
          if (index < 0) {
            return state;
          }

          const tabs = state.tabs.filter((tab) => tab.id !== id);
          let activeTabId = state.activeTabId;
          let selectedConnectionId = state.selectedConnectionId;
          if (state.activeTabId === id) {
            const next = tabs[index] ?? tabs[index - 1] ?? null;
            activeTabId = next?.id ?? null;
            // The sidebar follows the tab that now owns the workspace; leaving
            // it on the closed tab makes the next query target the wrong DB.
            if (next) {
              selectedConnectionId = next.connectionId;
            }
          }

          return { tabs, activeTabId, selectedConnectionId };
        });
      },

      setActiveTab: (id) =>
        set((state) => {
          const tab = state.tabs.find((candidate) => candidate.id === id);
          return {
            activeTabId: id,
            selectedConnectionId: tab?.connectionId ?? state.selectedConnectionId,
          };
        }),

      renameTab: (id, title) =>
        set((state) => {
          const trimmed = title.trim();
          if (!trimmed) {
            return state;
          }

          return {
            tabs: state.tabs.map((tab) =>
              tab.id === id ? { ...tab, title: trimmed.slice(0, 80) } : tab,
            ),
          };
        }),

      updateView: (id, view) =>
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, view } : tab)),
        })),

      patchTab: (id, patch) =>
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)),
        })),

      setSelectedConnection: (id) => set({ selectedConnectionId: id }),

      setConnectionContext: (connectionId, context) =>
        set((state) => ({
          connectionContexts: {
            ...state.connectionContexts,
            [connectionId]: context,
          },
        })),

      setConnectionsCollapsed: (collapsed) => set({ connectionsCollapsed: collapsed }),

      setSidebarWidth: (width) =>
        set({ sidebarWidth: clamp(width, MIN_SIDEBAR, MAX_SIDEBAR, 272) }),

      setResultsHeight: (height) =>
        set({ resultsHeight: clamp(height, MIN_RESULTS, MAX_RESULTS, 340) }),

      ensureOwner: (userId) => {
        const state = get();
        if (state.ownerUserId === userId) {
          return;
        }

        if (state.ownerUserId !== null) {
          set({
            ownerUserId: userId,
            tabs: [],
            activeTabId: null,
            selectedConnectionId: null,
            connectionContexts: {},
          });
          return;
        }

        set({ ownerUserId: userId });
      },

      resetWorkspace: () =>
        set({
          ownerUserId: null,
          tabs: [],
          activeTabId: null,
          selectedConnectionId: null,
          connectionContexts: {},
          connectionsCollapsed: false,
        }),
    }),
    {
      name: "querydeck.workspace.v1",
      version: 1,
      storage: createJSONStorage(() => debouncedStorage),
      partialize: (state) => ({
        ownerUserId: state.ownerUserId,
        tabs: state.tabs.map((tab) => ({
          ...tab,
          results: null,
          execError: null,
          requestError: null,
          running: false,
          selectedResult: 0,
        })),
        activeTabId: state.activeTabId,
        selectedConnectionId: state.selectedConnectionId,
        connectionContexts: state.connectionContexts,
        // The connection list starts expanded and collapses only by hand; the
        // collapsed flag is intentionally session-only.
        sidebarWidth: state.sidebarWidth,
        resultsHeight: state.resultsHeight,
      }),
      merge: (persisted, current) => {
        const stored = persisted as Partial<WorkspaceState> | undefined;
        const tabs = Array.isArray(stored?.tabs) ? stored.tabs.map(normalizeTab) : [];
        const activeTabId =
          stored?.activeTabId && tabs.some((tab) => tab.id === stored.activeTabId)
            ? stored.activeTabId
            : (tabs[0]?.id ?? null);

        return {
          ...current,
          ownerUserId: stored?.ownerUserId ?? null,
          tabs,
          activeTabId,
          selectedConnectionId: stored?.selectedConnectionId ?? null,
          connectionContexts: stored?.connectionContexts ?? {},
          sidebarWidth: clamp(stored?.sidebarWidth ?? 272, MIN_SIDEBAR, MAX_SIDEBAR, 272),
          resultsHeight: clamp(stored?.resultsHeight ?? 340, MIN_RESULTS, MAX_RESULTS, 340),
        };
      },
    },
  ),
);
