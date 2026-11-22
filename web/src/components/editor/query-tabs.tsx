import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Clock, Loader2, Plus, X } from "lucide-react";
import { useConnections } from "@/hooks/use-connections";
import { useWorkspace } from "@/stores/workspace";
import { tabContextLabel } from "@/lib/query";
import { openNewQueryTab } from "@/lib/query-actions";
import { cancelTabQuery } from "@/lib/execution";
import { cn } from "@/lib/cn";
import { IconButton } from "@/components/ui/button";
import { Shortcut } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { SourceIcon } from "@/components/common/source-icon";

export function QueryTabs({
  historyOpen,
  onToggleHistory,
}: {
  historyOpen: boolean;
  onToggleHistory: () => void;
}) {
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const setActiveTab = useWorkspace((state) => state.setActiveTab);
  const closeTab = useWorkspace((state) => state.closeTab);
  const renameTab = useWorkspace((state) => state.renameTab);
  const connections = useConnections().data;
  const connectionById = useMemo(
    () => new Map((connections ?? []).map((connection) => [connection.id, connection])),
    [connections],
  );
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  useEffect(() => {
    if (!activeTabId) {
      return;
    }
    document
      .getElementById(`query-tab-${activeTabId}`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  const close = (id: string) => {
    cancelTabQuery(id);
    closeTab(id);
    if (renamingId === id) {
      setRenamingId(null);
    }
  };

  const handleNewTab = () => {
    openNewQueryTab();
  };

  const startRename = (id: string, title: string) => {
    setRenamingId(id);
    setRenameValue(title);
  };

  const commitRename = () => {
    if (renamingId) {
      renameTab(renamingId, renameValue);
      setRenamingId(null);
    }
  };

  const handleTablistKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (tabs.length === 0) {
      return;
    }

    const index = tabs.findIndex((tab) => tab.id === activeTabId);
    if (index < 0) {
      return;
    }

    let nextIndex: number;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    const next = tabs[nextIndex];
    setActiveTab(next.id);
    requestAnimationFrame(() => {
      document.getElementById(`query-tab-${next.id}`)?.focus();
    });
  };

  return (
    <div className="flex h-9 shrink-0 items-stretch border-b border-line bg-bg">
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto no-scrollbar">
        <div
          role="tablist"
          aria-label="Query tabs"
          className="flex items-stretch"
          onKeyDown={handleTablistKeyDown}
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTabId;
            const renaming = renamingId === tab.id;
            const contextLabel = tabContextLabel(tab, connectionById.get(tab.connectionId));

            return (
              <div
                key={tab.id}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    close(tab.id);
                  }
                }}
                className={cn(
                  "group relative flex min-w-[124px] max-w-[232px] items-center border-r border-line transition-colors duration-100",
                  active ? "bg-surface" : "hover:bg-hover/50",
                )}
              >
                <div className="relative flex min-w-0 flex-1 items-center">
                  <button
                    type="button"
                    role="tab"
                    id={`query-tab-${tab.id}`}
                    aria-selected={active}
                    aria-controls="query-editor-panel"
                    aria-label={tab.running ? `${tab.title}, running` : tab.title}
                    tabIndex={active ? 0 : -1}
                    onClick={() => {
                      if (renamingId && renamingId !== tab.id) {
                        commitRename();
                      }
                      setActiveTab(tab.id);
                    }}
                    onDoubleClick={() => startRename(tab.id, tab.title)}
                    title={`${tab.title} — ${contextLabel}`}
                    className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-2.5 pr-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-line)]"
                  >
                    <SourceIcon type={tab.sourceType} size="sm" />
                    <span className="flex min-w-0 flex-1 flex-col leading-tight" translate="no">
                      <span
                        className={cn(
                          "min-w-0 truncate text-[11.5px]",
                          active ? "text-fg" : "text-muted group-hover:text-fg",
                          renaming && "invisible",
                        )}
                      >
                        {tab.title}
                      </span>
                      <span
                        aria-hidden="true"
                        className={cn(
                          "min-w-0 truncate text-[9px] text-faint",
                          renaming && "invisible",
                        )}
                      >
                        {contextLabel}
                      </span>
                    </span>
                    {tab.running ? (
                      <Loader2 className="size-3 shrink-0 animate-spin text-accent" aria-label="Running" />
                    ) : null}
                  </button>

                  {renaming ? (
                    <input
                      autoFocus
                      aria-label={`Rename ${tab.title}`}
                      value={renameValue}
                      onChange={(event) => setRenameValue(event.target.value)}
                      onFocus={(event) => event.currentTarget.select()}
                      onBlur={commitRename}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitRename();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          setRenamingId(null);
                        }
                      }}
                      className="absolute inset-y-1 left-6 right-1 rounded border border-[var(--accent-line)] bg-bg px-1 text-[11.5px] text-fg focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
                    />
                  ) : null}
                </div>

                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  onClick={() => close(tab.id)}
                  className="mr-1 flex size-5 shrink-0 items-center justify-center rounded text-faint opacity-0 transition-opacity duration-100 hover:bg-raised hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] group-hover:opacity-100"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>

                {active ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-accent"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5 border-l border-line px-1">
          <Tooltip
            label={
              <span className="flex items-center gap-2">
                New query tab
                <Shortcut keys={["Alt", "T"]} />
              </span>
            }
          >
            <IconButton label="New query tab" size="xs" onClick={handleNewTab}>
              <Plus className="size-3.5" aria-hidden="true" />
            </IconButton>
          </Tooltip>
          <Tooltip
            label={
              <span className="flex items-center gap-2">
                Query history
                <Shortcut keys={["Alt", "H"]} />
              </span>
            }
          >
            <IconButton
              label="Query history"
              size="xs"
              aria-pressed={historyOpen}
              className={historyOpen ? "bg-raised text-fg" : undefined}
              onClick={onToggleHistory}
            >
              <Clock className="size-3.5" aria-hidden="true" />
            </IconButton>
          </Tooltip>
      </div>
    </div>
  );
}
