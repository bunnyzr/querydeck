import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowUpRight,
  Braces,
  ChevronRight,
  Columns3,
  Database,
  Folder,
  Info,
  Loader2,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Table2,
  View,
  Waypoints,
  X,
} from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { Connection, SchemaNode } from "@/api/types";
import { cn } from "@/lib/cn";
import { supportsNodeBrowse } from "@/lib/browse";
import { nodeDatabase, nodeSchema } from "@/lib/schema";
import { viewForNode } from "@/lib/query";
import {
  openNewQueryTab,
  openNodeDataTab,
  openNodeQueryTab,
  sqlContextForNode,
} from "@/lib/query-actions";
import { useSchemaCache } from "@/stores/schema-cache";
import { useUI } from "@/stores/ui";
import { Button, IconButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

const ROW_HEIGHT = 26;

type FlatRow =
  | { key: string; kind: "node"; node: SchemaNode; depth: number }
  | { key: string; kind: "error"; depth: number; path: string; message: string };

function NodeIcon({ node }: { node: SchemaNode }) {
  const className = "size-3.5 shrink-0";

  switch (node.kind) {
    case "database":
      return <Database className={cn(className, "text-faint")} aria-hidden="true" />;
    case "schema":
      return <Folder className={cn(className, "text-faint")} aria-hidden="true" />;
    case "table":
      return <Table2 className={cn(className, "text-muted")} aria-hidden="true" />;
    case "view":
      return <View className={cn(className, "text-muted")} aria-hidden="true" />;
    case "collection":
      return <Braces className={cn(className, "text-muted")} aria-hidden="true" />;
    case "index":
      return <Search className={cn(className, "text-muted")} aria-hidden="true" />;
    case "column":
    case "field":
      return <Columns3 className={cn(className, "text-faint")} aria-hidden="true" />;
    case "vector":
      return <Waypoints className={cn(className, "text-faint")} aria-hidden="true" />;
    case "info":
      return <Info className={cn(className, "text-faint")} aria-hidden="true" />;
    default:
      return <Database className={cn(className, "text-faint")} aria-hidden="true" />;
  }
}

function flattenLoaded(
  nodes: SchemaNode[],
  depth: number,
  children: Record<string, SchemaNode[]>,
  isExpanded: (node: SchemaNode) => boolean,
  errors: Record<string, string>,
): FlatRow[] {
  const rows: FlatRow[] = [];

  for (const node of nodes) {
    rows.push({ key: `node:${node.id}`, kind: "node", node, depth });

    if (node.expandable && node.path && isExpanded(node)) {
      const nested = children[node.path];
      if (nested && nested.length > 0) {
        rows.push(...flattenLoaded(nested, depth + 1, children, isExpanded, errors));
      }

      if (errors[node.path]) {
        rows.push({
          key: `error:${node.path}`,
          kind: "error",
          depth: depth + 1,
          path: node.path,
          message: errors[node.path],
        });
      }
    }
  }

  return rows;
}

interface SchemaTreeProps {
  connection: Connection;
}

export function SchemaTree({ connection }: SchemaTreeProps) {
  const [root, setRoot] = useState<SchemaNode[] | null>(null);
  const [rootLoading, setRootLoading] = useState(true);
  const [rootError, setRootError] = useState<string | null>(null);
  const [children, setChildren] = useState<Record<string, SchemaNode[]>>({});
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const mounted = useRef(true);
  // Bumped on every root reload so responses from the previous tree cannot
  // repopulate children after a refresh.
  const generation = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const current = ++generation.current;
    setRoot(null);
    setRootError(null);
    setRootLoading(true);
    setChildren({});
    setErrors({});
    setExpanded(new Set());
    setLoadingPaths(new Set());
    useSchemaCache.getState().reset(connection.id);

    api
      .getSchema(connection.id)
      .then((response) => {
        if (!cancelled && generation.current === current) {
          setRoot(response.nodes);
          useSchemaCache.getState().setRoot(connection.id, response.nodes);
          setRootLoading(false);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled && generation.current === current) {
          setRootError(errorMessage(error));
          setRootLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [connection.id, reloadNonce]);

  const loadChildren = async (node: SchemaNode) => {
    if (!node.path || children[node.path] || loadingPaths.has(node.path)) {
      return;
    }

    const requestGeneration = generation.current;
    setLoadingPaths((current) => new Set(current).add(node.path!));
    setErrors((current) => {
      const next = { ...current };
      delete next[node.path!];
      return next;
    });

    try {
      const response = await api.getSchema(connection.id, node.path);
      if (mounted.current && generation.current === requestGeneration) {
        setChildren((current) => ({ ...current, [node.path!]: response.nodes }));
        useSchemaCache.getState().setChildren(connection.id, node.path!, response.nodes);
      }
    } catch (error) {
      if (mounted.current && generation.current === requestGeneration) {
        setErrors((current) => ({ ...current, [node.path!]: errorMessage(error) }));
      }
    } finally {
      if (mounted.current && generation.current === requestGeneration) {
        setLoadingPaths((current) => {
          const next = new Set(current);
          next.delete(node.path!);
          return next;
        });
      }
    }
  };

  const toggle = (node: SchemaNode) => {
    if (!node.expandable || !node.path) {
      return;
    }

    if (expanded.has(node.path)) {
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(node.path!);
        return next;
      });
      return;
    }

    setExpanded((current) => new Set(current).add(node.path!));
    void loadChildren(node);
  };

  const openNodeData = (node: SchemaNode) => {
    openNodeDataTab(connection, node);
    useUI.getState().setMobileSidebarOpen(false);
  };

  const openNodeQuery = (node: SchemaNode) => {
    openNodeQueryTab(connection, node);
    useUI.getState().setMobileSidebarOpen(false);
  };

  const openContextQuery = (node: SchemaNode) => {
    openNewQueryTab(connection.id, sqlContextForNode(connection, node));
    useUI.getState().setMobileSidebarOpen(false);
  };

  const pinStructure = (node: SchemaNode) => {
    if (!node.path) {
      return;
    }

    useUI.getState().pinStructure({
      connectionId: connection.id,
      connectionName: connection.name,
      name: node.name,
      kind: node.kind,
      path: node.path,
      database:
        connection.type === "mysql" ? nodeDatabase(connection, node) : undefined,
      schema:
        connection.type === "postgres" ? nodeSchema(node) : undefined,
    });
  };

  const needle = filter.trim().toLowerCase();

  const rows = useMemo(() => {
    if (!root) {
      return [];
    }

    if (!needle) {
      return flattenLoaded(root, 0, children, (node) => Boolean(node.path && expanded.has(node.path)), errors);
    }

    const visit = (nodes: SchemaNode[], depth: number): FlatRow[] => {
      const matched: FlatRow[] = [];
      for (const node of nodes) {
        if (node.name.toLowerCase().includes(needle)) {
          matched.push({ key: `match:${node.id}`, kind: "node", node, depth });
        }
        if (node.expandable && node.path && children[node.path]) {
          matched.push(...visit(children[node.path], depth + 1));
        }
      }
      return matched;
    };

    return visit(root, 0);
  }, [root, children, expanded, errors, needle]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 14,
  });

  const renderRow = (row: FlatRow) => {
    if (row.kind === "error") {
      return (
        <div
          className="flex h-full items-center gap-2 pr-2 text-xs text-danger"
          style={{ paddingLeft: 10 + row.depth * 14 }}
        >
          <span className="min-w-0 flex-1 truncate" title={row.message}>
            {row.message}
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const node = findNode(root ?? [], children, row.path);
              if (node) {
                setErrors((current) => {
                  const next = { ...current };
                  delete next[row.path];
                  return next;
                });
                void loadChildren(node);
              }
            }}
          >
            Retry
          </Button>
        </div>
      );
    }

    const { node, depth } = row;
    const expandedNode = Boolean(node.path && expanded.has(node.path));
    const loading = Boolean(node.path && loadingPaths.has(node.path));
    const template = viewForNode(connection, node);
    const browsable = supportsNodeBrowse(connection, node);
    const canStartQuery =
      (connection.type === "mysql" && node.kind === "database") ||
      (connection.type === "postgres" && node.kind === "schema");
    const canInspectStructure =
      (connection.type === "mysql" || connection.type === "postgres") &&
      (node.kind === "table" || node.kind === "view") &&
      Boolean(node.path);

    return (
      <div
        className="group flex h-full items-center rounded-[4px] pr-1 hover:bg-hover"
        style={{ paddingLeft: 4 + depth * 14 }}
      >
        <button
          type="button"
          aria-label={
            node.expandable
              ? `${expandedNode ? "Collapse" : "Expand"} ${node.name}`
              : `${node.name} has no children`
          }
          tabIndex={node.expandable ? 0 : -1}
          onClick={() => toggle(node)}
          disabled={!node.expandable}
          className={cn(
            "flex size-[18px] shrink-0 items-center justify-center rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]",
            node.expandable ? "text-faint hover:text-fg" : "cursor-default",
          )}
        >
          {loading ? (
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          ) : node.expandable ? (
            <ChevronRight
              className={cn(
                "size-3 transition-transform duration-100",
                expandedNode && "rotate-90",
              )}
              aria-hidden="true"
            />
          ) : null}
        </button>

        {template ? (
          <button
            type="button"
            onClick={() => (browsable ? openNodeData(node) : openNodeQuery(node))}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
            title={
              browsable
                ? `Browse data in ${node.name}`
                : `Open ${node.name} in the query editor`
            }
          >
            <NodeIcon node={node} />
            <span className="min-w-0 truncate text-xs text-fg">{node.name}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => toggle(node)}
            disabled={!node.expandable}
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]",
              !node.expandable && "cursor-default",
            )}
          >
            <NodeIcon node={node} />
            <span className="min-w-0 truncate text-xs text-fg">{node.name}</span>
          </button>
        )}

        {node.detail ? (
          <span
            className="ml-1 max-w-[42%] shrink-0 truncate text-right font-mono text-2xs text-faint"
            title={node.detail}
          >
            {node.detail}
          </span>
        ) : null}

        {template ? (
          <IconButton
            label={`Open ${node.name} in the query editor`}
            size="xs"
            className="ml-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            onClick={() => openNodeQuery(node)}
          >
            <ArrowUpRight className="size-3" aria-hidden="true" />
          </IconButton>
        ) : null}
        {canStartQuery ? (
          <IconButton
            label={`New query in ${node.name}`}
            size="xs"
            className="ml-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            onClick={() => openContextQuery(node)}
          >
            <Plus className="size-3" aria-hidden="true" />
          </IconButton>
        ) : null}
        {canInspectStructure ? (
          <IconButton
            label={`Inspect ${node.name} in side panel`}
            size="xs"
            className="ml-0.5 hidden opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 lg:inline-flex"
            onClick={() => pinStructure(node)}
          >
            <PanelRight className="size-3" aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 px-2 pb-1.5">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-faint"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Filter schema objects"
            placeholder="Filter schema…"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="h-7 w-full rounded-[5px] border border-line bg-surface pl-7 pr-7 text-xs text-fg placeholder:text-faint hover:border-line-strong focus:border-[var(--accent-line)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
          />
          {filter ? (
            <button
              type="button"
              aria-label="Clear schema filter"
              onClick={() => setFilter("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-fg"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <IconButton
          label="Refresh schema"
          size="xs"
          onClick={() => setReloadNonce((nonce) => nonce + 1)}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>

      {rootLoading ? (
        <div className="space-y-1.5 px-2 py-1" aria-label="Loading schema">
          {[0, 1, 2, 3, 4].map((index) => (
            <div
              key={index}
              className="h-5 animate-pulse rounded bg-raised"
              style={{ marginLeft: index * 6 }}
            />
          ))}
        </div>
      ) : rootError ? (
        <EmptyState
          compact
          title="Could not load schema"
          description={rootError}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setReloadNonce((nonce) => nonce + 1)}
            >
              Retry
            </Button>
          }
        />
      ) : !root || root.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-faint">
          No databases, tables, or collections found.
        </p>
      ) : rows.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-faint">
          {needle ? "No matching objects in the loaded schema." : "Nothing to show."}
        </p>
      ) : (
        <div
          ref={scrollRef}
          className="scroll-thin min-h-0 flex-1 overflow-auto px-1"
          role="group"
          aria-label={`${connection.name} schema`}
        >
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index];
              return (
                <div
                  key={row.key}
                  className="absolute left-0 top-0 w-full"
                  style={{ height: virtualRow.size, transform: `translateY(${virtualRow.start}px)` }}
                >
                  {renderRow(row)}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function findNode(
  nodes: SchemaNode[],
  children: Record<string, SchemaNode[]>,
  path: string,
): SchemaNode | null {
  for (const node of nodes) {
    if (node.path === path) {
      return node;
    }
    if (node.path && children[node.path]) {
      const nested = findNode(children[node.path], children, path);
      if (nested) {
        return nested;
      }
    }
  }
  return null;
}
