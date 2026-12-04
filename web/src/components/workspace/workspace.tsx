import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CircleAlert, X } from "lucide-react";
import { useConnections } from "@/hooks/use-connections";
import { useUI } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { cancelTabQuery, runTab } from "@/lib/execution";
import { isEditableTarget } from "@/lib/platform";
import { openNewQueryTab } from "@/lib/query-actions";
import { Button, IconButton } from "@/components/ui/button";
import { ConnectionList } from "@/components/connections/connection-list";
import { SchemaPanel } from "@/components/schema/schema-panel";
import { QueryTabs } from "@/components/editor/query-tabs";
import { EditorPane } from "@/components/editor/editor-pane";
import { BrowsePane } from "@/components/browse/browse-pane";
import { ResultPane } from "@/components/results/result-pane";
import { HistoryPanel } from "@/components/workspace/history-panel";
import { StructureInspectorPanel } from "@/components/inspector/structure-inspector-panel";
import { Welcome } from "@/components/workspace/welcome";
import { StatusBar } from "@/components/workspace/status-bar";
import { ResizeHandle } from "@/components/layout/resize-handle";

function MobileSidebarHeader({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex h-8 shrink-0 items-center justify-between border-b border-line px-2">
      <span className="text-2xs font-medium uppercase tracking-[0.1em] text-faint">
        Workspace
      </span>
      <IconButton label="Close sidebar" size="xs" onClick={onClose}>
        <X className="size-3.5" aria-hidden="true" />
      </IconButton>
    </div>
  );
}

export function Workspace() {
  const connectionsQuery = useConnections();
  const connections = connectionsQuery.data;
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const selectedConnectionId = useWorkspace((state) => state.selectedConnectionId);
  const sidebarWidth = useWorkspace((state) => state.sidebarWidth);
  const resultsHeight = useWorkspace((state) => state.resultsHeight);
  const setSidebarWidth = useWorkspace((state) => state.setSidebarWidth);
  const setResultsHeight = useWorkspace((state) => state.setResultsHeight);
  const setSelectedConnection = useWorkspace((state) => state.setSelectedConnection);
  const setActiveTab = useWorkspace((state) => state.setActiveTab);
  const closeTab = useWorkspace((state) => state.closeTab);

  const sidebarHidden = useUI((state) => state.sidebarHidden);
  const mobileSidebarOpen = useUI((state) => state.mobileSidebarOpen);
  const setMobileSidebarOpen = useUI((state) => state.setMobileSidebarOpen);
  const pinnedStructure = useUI((state) => state.pinnedStructure);
  const inspectorOpen = useUI((state) => state.inspectorOpen);

  const [searchParams, setSearchParams] = useSearchParams();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState(360);
  const urlApplied = useRef(false);
  const autoLoadedTabs = useRef(new Set<string>());
  const sidebarBaseWidth = useRef(sidebarWidth);
  const resultsBaseHeight = useRef(resultsHeight);
  const inspectorBaseWidth = useRef(inspectorWidth);

  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const activeConnection = connections?.find(
    (connection) => connection.id === activeTab?.connectionId,
  );
  const selectedConnection = connections?.find(
    (connection) => connection.id === selectedConnectionId,
  );
  const connectionUnavailable =
    Boolean(activeTab) && connectionsQuery.isSuccess && !activeConnection;

  useEffect(() => {
    if (!connectionsQuery.isSuccess || !activeConnection) {
      return;
    }

    if (!activeTab?.browse || activeTab.browse.mode === "structure") {
      return;
    }

    if (autoLoadedTabs.current.has(activeTab.id)) {
      return;
    }

    autoLoadedTabs.current.add(activeTab.id);

    if (
      !activeTab.running &&
      !activeTab.results &&
      !activeTab.execError &&
      !activeTab.requestError
    ) {
      void runTab(activeTab.id);
    }
  }, [activeConnection, activeTab, connectionsQuery.isSuccess]);

  useEffect(() => {
    if (!connectionsQuery.isSuccess) {
      return;
    }

    const available = connectionsQuery.data ?? [];

    if (!urlApplied.current) {
      urlApplied.current = true;

      if (searchParams.get("panel") === "history") {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrating the drawer from the URL
        setHistoryOpen(true);
      }

      const tabParam = searchParams.get("tab");
      if (tabParam && tabs.some((tab) => tab.id === tabParam)) {
        setActiveTab(tabParam);
        return;
      }

      const connectionParam = searchParams.get("c");
      if (connectionParam && available.some((connection) => connection.id === connectionParam)) {
        setSelectedConnection(connectionParam);
        return;
      }
    }

    if (
      !selectedConnectionId ||
      !available.some((connection) => connection.id === selectedConnectionId)
    ) {
      const activeConnectionId = tabs.find((tab) => tab.id === activeTabId)?.connectionId;
      const fallback =
        available.find((connection) => connection.id === activeConnectionId)?.id ??
        available[0]?.id ??
        null;

      if (fallback !== selectedConnectionId) {
        setSelectedConnection(fallback);
      }
    }
  }, [
    connectionsQuery.isSuccess,
    connectionsQuery.data,
    searchParams,
    selectedConnectionId,
    activeTabId,
    tabs,
    setActiveTab,
    setSelectedConnection,
  ]);

  useEffect(() => {
    if (!connectionsQuery.isSuccess) {
      return;
    }

    const next = new URLSearchParams(searchParams);

    if (selectedConnectionId) {
      next.set("c", selectedConnectionId);
    } else {
      next.delete("c");
    }

    if (activeTabId) {
      next.set("tab", activeTabId);
    } else {
      next.delete("tab");
    }

    if (historyOpen) {
      next.set("panel", "history");
    } else {
      next.delete("panel");
    }

    if (next.toString() !== searchParams.toString()) {
      setSearchParams(next, { replace: true });
    }
  }, [
    connectionsQuery.isSuccess,
    selectedConnectionId,
    activeTabId,
    historyOpen,
    searchParams,
    setSearchParams,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      const modifier = event.metaKey || event.ctrlKey;

      if (event.altKey && !modifier && !event.shiftKey) {
        // Option+letter types a character on macOS; a text field or the code
        // editor must not lose the draft because a tab shortcut fired.
        if (isEditableTarget(event.target)) {
          return;
        }

        if (event.code === "KeyT") {
          event.preventDefault();
          openNewQueryTab();
          return;
        }

        if (event.code === "KeyW") {
          if (activeTabId) {
            event.preventDefault();
            cancelTabQuery(activeTabId);
            closeTab(activeTabId);
          }
          return;
        }

        if (event.code === "KeyH") {
          event.preventDefault();
          setHistoryOpen((current) => !current);
          setMobileSidebarOpen(false);
          return;
        }

        if (/^Digit[1-9]$/.test(event.code)) {
          const index = Number(event.code.slice(5)) - 1;
          const tab = tabs[index];
          if (tab) {
            event.preventDefault();
            setActiveTab(tab.id);
          }
          return;
        }
      }

      if (event.key === "Escape") {
        if (mobileSidebarOpen) {
          setMobileSidebarOpen(false);
        } else if (historyOpen && window.matchMedia("(max-width: 767px)").matches) {
          setHistoryOpen(false);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeTabId,
    closeTab,
    historyOpen,
    mobileSidebarOpen,
    setActiveTab,
    setMobileSidebarOpen,
    tabs,
  ]);

  useEffect(() => {
    const toggleHistory = () => setHistoryOpen((current) => !current);
    window.addEventListener("querydeck:toggle-history", toggleHistory);
    return () => window.removeEventListener("querydeck:toggle-history", toggleHistory);
  }, []);

  useEffect(() => {
    if (mobileSidebarOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the sidebar and history drawer share the same overlay space
      setHistoryOpen(false);
    }
  }, [mobileSidebarOpen]);

  const sidebarContent = (
    <>
      <ConnectionList />
      <SchemaPanel />
    </>
  );

  return (
    <div className="relative flex h-full min-h-0">
      {!sidebarHidden ? (
        <>
          <aside
            className="hidden min-h-0 shrink-0 flex-col border-r border-line bg-surface lg:flex"
            style={{ width: sidebarWidth }}
            aria-label="Connections and schema"
          >
            {sidebarContent}
          </aside>
          <ResizeHandle
            orientation="vertical"
            label="Resize sidebar"
            className="hidden lg:block"
            onStart={() => {
              sidebarBaseWidth.current = useWorkspace.getState().sidebarWidth;
            }}
            onResize={(delta) => setSidebarWidth(sidebarBaseWidth.current + delta)}
          />
        </>
      ) : null}

      {mobileSidebarOpen ? (
        <>
          <button
            type="button"
            aria-label="Close sidebar"
            className="absolute inset-0 z-20 bg-black/50 lg:hidden"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <aside
            className="absolute inset-y-0 left-0 z-30 flex w-[300px] max-w-[88vw] flex-col border-r border-line bg-surface shadow-[var(--shadow-overlay)] lg:hidden"
            aria-label="Connections and schema"
          >
            <MobileSidebarHeader onClose={() => setMobileSidebarOpen(false)} />
            {sidebarContent}
          </aside>
        </>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <QueryTabs
          historyOpen={historyOpen}
          onToggleHistory={() => {
            setHistoryOpen((current) => !current);
            setMobileSidebarOpen(false);
          }}
        />

        {activeTab ? (
          <div
            role="tabpanel"
            id="query-editor-panel"
            aria-label={activeTab.title}
            className="flex min-h-0 flex-1 flex-col"
          >
            {connectionUnavailable ? (
              <div
                role="alert"
                className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[color-mix(in_oklab,var(--danger)_30%,transparent)] bg-[var(--danger-soft)] px-3 py-1.5 text-xs text-danger"
              >
                <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  This tab’s connection is unavailable. It may have been deleted, or your
                  access was revoked.
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-danger hover:bg-[var(--danger-soft)]"
                  onClick={() => closeTab(activeTab.id)}
                >
                  Close tab
                </Button>
              </div>
            ) : null}

            {activeTab.browse ? (
              <BrowsePane key={activeTab.id} tab={activeTab} connection={activeConnection} />
            ) : (
              <>
                <EditorPane tab={activeTab} connection={activeConnection} />

                <ResizeHandle
                  orientation="horizontal"
                  label="Resize result panel"
                  onStart={() => {
                    resultsBaseHeight.current = useWorkspace.getState().resultsHeight;
                  }}
                  onResize={(delta) => setResultsHeight(resultsBaseHeight.current - delta)}
                />

                <div
                  className="min-h-[120px] shrink-0"
                  style={{
                    height: resultsHeight,
                    maxHeight: "calc(100% - 150px)",
                  }}
                >
                  <ResultPane tab={activeTab} connection={activeConnection} />
                </div>
              </>
            )}
          </div>
        ) : (
          <Welcome />
        )}

        <StatusBar tab={activeTab} connection={activeConnection ?? selectedConnection} />
      </div>

      {pinnedStructure && inspectorOpen && !historyOpen ? (
        <aside
          className="hidden min-h-0 shrink-0 lg:flex"
          style={{ width: inspectorWidth }}
          aria-label={`Structure for ${pinnedStructure.name}`}
        >
          <ResizeHandle
            orientation="vertical"
            label="Resize structure inspector"
            onStart={() => {
              inspectorBaseWidth.current = inspectorWidth;
            }}
            onResize={(delta) =>
              setInspectorWidth(
                Math.min(520, Math.max(300, inspectorBaseWidth.current - delta)),
              )
            }
          />
          <div className="min-h-0 min-w-0 flex-1">
            <StructureInspectorPanel
              key={`${pinnedStructure.connectionId}:${pinnedStructure.path}`}
            />
          </div>
        </aside>
      ) : null}

      {historyOpen ? (
        <>
          <button
            type="button"
            aria-label="Close query history"
            className="absolute inset-0 z-20 bg-black/40 md:hidden"
            onClick={() => setHistoryOpen(false)}
          />
          <div className="absolute inset-y-0 right-0 z-30 flex w-[min(360px,92vw)] shadow-[var(--shadow-overlay)] md:static md:z-auto md:w-[340px] md:shrink-0 md:shadow-none">
            <HistoryPanel onClose={() => setHistoryOpen(false)} />
          </div>
        </>
      ) : null}
    </div>
  );
}
