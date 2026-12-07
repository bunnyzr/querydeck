import { useRef } from "react";
import { AlignLeft, Play, Square, Users } from "lucide-react";
import type { Connection } from "@/api/types";
import type { QueryTab } from "@/lib/query";
import { SOURCE_META } from "@/lib/query";
import { useSQLCompletion } from "@/hooks/use-sql-completion";
import { cancelTabQuery, runTab } from "@/lib/execution";
import { useWorkspace } from "@/stores/workspace";
import { toast } from "@/stores/toast";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Shortcut } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { SourceIcon } from "@/components/common/source-icon";
import { CodeEditor } from "@/components/editor/code-editor";
import { SQLContextSelect } from "@/components/editor/sql-context-select";

const ROW_LIMITS = [50, 100, 200, 500, 1000, 2000];

const SQL_PLACEHOLDER = "SELECT * FROM table_name LIMIT 200;";
const REDIS_PLACEHOLDER = "# One command per line\nSCAN 0 MATCH user:* COUNT 100";
const MONGO_PLACEHOLDER = '{\n  "find": "collection",\n  "filter": {},\n  "limit": 50\n}';

function httpPlaceholder(sourceType: string): string {
  if (sourceType === "elasticsearch") {
    return '{\n  "query": { "match_all": {} },\n  "size": 50\n}';
  }
  if (sourceType === "milvus") {
    return '{\n  "collectionName": "your_collection",\n  "filter": "",\n  "limit": 50\n}';
  }
  return "{\n  \"limit\": 50\n}";
}

interface EditorPaneProps {
  tab: QueryTab;
  connection?: Connection;
}

export function EditorPane({ tab, connection }: EditorPaneProps) {
  const updateView = useWorkspace((state) => state.updateView);
  const patchTab = useWorkspace((state) => state.patchTab);
  const selectionRef = useRef<(() => string) | null>(null);
  const formatRef = useRef<(() => Promise<string | null>) | null>(null);
  const sqlCompletion = useSQLCompletion(tab.connectionId, tab.sourceType, tab.context);

  const view = tab.view;

  const run = () => {
    const selection = selectionRef.current?.() ?? "";
    void runTab(tab.id, selection);
  };

  const format = async () => {
    const error = await formatRef.current?.();
    if (error) {
      toast.error(error);
    }
  };

  const editorValue =
    view.kind === "sql"
      ? view.sql
      : view.kind === "redis"
        ? view.commands
        : view.kind === "mongo"
          ? view.command
          : view.body;

  const language =
    view.kind === "sql" ? "sql" : view.kind === "redis" ? "redis" : "json";

  const placeholderText =
    view.kind === "sql"
      ? SQL_PLACEHOLDER
      : view.kind === "redis"
        ? REDIS_PLACEHOLDER
        : view.kind === "mongo"
          ? MONGO_PLACEHOLDER
          : httpPlaceholder(tab.sourceType);

  const handleChange = (next: string) => {
    switch (view.kind) {
      case "sql":
        updateView(tab.id, { kind: "sql", sql: next });
        break;
      case "redis":
        updateView(tab.id, { kind: "redis", commands: next });
        break;
      case "mongo":
        updateView(tab.id, { kind: "mongo", command: next, database: view.database });
        break;
      case "http":
        updateView(tab.id, {
          kind: "http",
          method: view.method,
          path: view.path,
          body: next,
        });
        break;
    }
  };

  const limitOptions = ROW_LIMITS.includes(tab.limit)
    ? ROW_LIMITS
    : [...ROW_LIMITS, tab.limit].sort((a, b) => a - b);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line bg-surface px-2">
        {tab.running ? (
          <Button
            variant="secondary"
            size="sm"
            icon={<Square className="size-3 fill-current" aria-hidden="true" />}
            onClick={() => cancelTabQuery(tab.id)}
          >
            Stop
          </Button>
        ) : (
          <Tooltip
            label={
              <span className="flex items-center gap-2">
                Run query
                <span className="flex items-center gap-1">
                  <Shortcut keys={["Mod", "↵"]} />
                </span>
              </span>
            }
          >
            <Button
              variant="primary"
              size="sm"
              icon={<Play className="size-3 fill-current" aria-hidden="true" />}
              onClick={run}
            >
              Run
            </Button>
          </Tooltip>
        )}

        <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />

        <label className="flex items-center gap-1 text-2xs text-faint">
          <span className="hidden sm:inline">Rows</span>
          <Select
            aria-label="Row limit"
            className="h-6 w-[70px] px-1.5 text-xs tabular"
            value={tab.limit}
            onChange={(event) => patchTab(tab.id, { limit: Number(event.target.value) })}
          >
            {limitOptions.map((limit) => (
              <option key={limit} value={limit}>
                {limit}
              </option>
            ))}
          </Select>
        </label>

        {view.kind === "sql" && connection ? (
          <SQLContextSelect tab={tab} connection={connection} />
        ) : null}

        {view.kind === "sql" ? (
          <Tooltip label="Format selection or SQL document">
            <Button
              variant="ghost"
              size="sm"
              icon={<AlignLeft className="size-3" aria-hidden="true" />}
              onClick={() => void format()}
            >
              Format
            </Button>
          </Tooltip>
        ) : null}

        {view.kind === "mongo" ? (
          <label className="flex min-w-0 items-center gap-1 text-2xs text-faint">
            <span className="hidden sm:inline">DB</span>
            <Input
              aria-label="MongoDB database"
              className="h-6 w-32 px-1.5 font-mono text-xs"
              value={view.database}
              placeholder={connection?.database || "admin"}
              onChange={(event) =>
                updateView(tab.id, {
                  kind: "mongo",
                  command: view.command,
                  database: event.target.value,
                })
              }
            />
          </label>
        ) : null}

        <div className="flex-1" />

        {tab.running ? (
          <span className="hidden text-2xs text-faint sm:inline" aria-live="polite">
            Running…
          </span>
        ) : null}

        {connection ? (
          <div
            className="flex min-w-0 items-center gap-1.5 text-2xs text-faint"
            title={`${SOURCE_META[connection.type].label} · ${connection.host}:${connection.port}`}
          >
            <SourceIcon type={connection.type} size="sm" />
            <span className="max-w-[160px] truncate">{connection.name}</span>
            {connection.access === "granted" ? (
              <Users className="size-3 shrink-0" aria-label="Shared connection" />
            ) : null}
          </div>
        ) : null}
      </div>

      {view.kind === "http" ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-[var(--editor-bg)] px-2 py-1.5">
          <Select
            aria-label="HTTP method"
            className="h-7 w-[92px] font-mono text-xs"
            value={view.method}
            onChange={(event) =>
              updateView(tab.id, {
                kind: "http",
                method: event.target.value,
                path: view.path,
                body: view.body,
              })
            }
          >
            {["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map((method) => (
              <option key={method} value={method}>
                {method}
              </option>
            ))}
          </Select>
          <Input
            aria-label="Request path"
            className="h-7 flex-1 font-mono text-xs"
            value={view.path}
            placeholder="/index/_search"
            spellCheck={false}
            autoCapitalize="none"
            onChange={(event) =>
              updateView(tab.id, {
                kind: "http",
                method: view.method,
                path: event.target.value,
                body: view.body,
              })
            }
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                run();
              }
            }}
          />
          <span className="hidden shrink-0 pr-1 text-2xs text-faint md:inline">
            Native API console
          </span>
        </div>
      ) : null}

      <div className={cn("min-h-0 flex-1 bg-[var(--editor-bg)]")} id="query-editor">
        <CodeEditor
          key={tab.id}
          value={editorValue}
          onChange={handleChange}
          language={language}
          sourceType={tab.sourceType}
          onRun={(selection) => void runTab(tab.id, selection)}
          onRegisterSelection={(getter) => {
            selectionRef.current = getter;
          }}
          onRegisterFormat={(formatter) => {
            formatRef.current = formatter;
          }}
          placeholderText={placeholderText}
          wrap={view.kind !== "sql"}
          lintJSON={view.kind === "http"}
          ariaLabel={
            view.kind === "sql"
              ? "SQL editor"
              : view.kind === "redis"
                ? "Redis command editor"
                : view.kind === "mongo"
                  ? "MongoDB command editor"
                  : "HTTP request body editor"
          }
          completion={sqlCompletion}
        />
      </div>
    </div>
  );
}
