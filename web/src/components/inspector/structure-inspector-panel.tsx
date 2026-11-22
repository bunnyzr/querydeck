import { useState } from "react";
import {
  KeyRound,
  Layers3,
  Link2,
  PanelRightClose,
  RefreshCw,
  Table2,
  Zap,
} from "lucide-react";
import { errorMessage } from "@/api/client";
import type {
  StructureColumn,
  StructureIndex,
  StructureProperty,
  StructureRelation,
  StructureTrigger,
} from "@/api/types";
import { useStructureDetail } from "@/hooks/use-structure-detail";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/cn";
import { useUI } from "@/stores/ui";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/spinner";

type InspectorTab = "fields" | "indexes" | "relations" | "triggers" | "info";

const TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: "fields", label: "Fields" },
  { id: "indexes", label: "Indexes" },
  { id: "relations", label: "Relations" },
  { id: "triggers", label: "Triggers" },
  { id: "info", label: "Info" },
];

export function StructureInspectorPanel() {
  const pinned = useUI((state) => state.pinnedStructure);
  const setInspectorOpen = useUI((state) => state.setInspectorOpen);
  const [tab, setTab] = useState<InspectorTab>("fields");
  const detailQuery = useStructureDetail(pinned?.connectionId, pinned?.path);
  const detail = detailQuery.data?.structure;

  if (!pinned) {
    return null;
  }

  const location = pinned.database || pinned.schema || "";

  return (
    <div className="flex h-full min-h-0 flex-col border-l border-line bg-surface">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line px-2">
        <Table2 className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[11px] font-medium text-fg">
              {pinned.name}
            </span>
            {location ? (
              <span className="truncate font-mono text-[9.5px] text-faint">
                {location}
              </span>
            ) : null}
          </div>
        </div>
        <IconButton
          label="Refresh structure"
          size="xs"
          loading={detailQuery.isFetching}
          onClick={() => void detailQuery.refetch()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Close structure inspector"
          size="xs"
          onClick={() => setInspectorOpen(false)}
        >
          <PanelRightClose className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>

      <div
        role="tablist"
        aria-label="Structure inspector"
        className="no-scrollbar flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line px-1 py-1"
      >
        {TABS.map((item) => {
          const count = detail ? tabCount(detail, item.id) : undefined;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={cn(
                "flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]",
                tab === item.id
                  ? "bg-raised text-fg"
                  : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {item.label}
              {count !== undefined ? (
                <span className="text-[9px] text-faint tabular">{count}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {detailQuery.isLoading ? (
          <LoadingBlock label="Loading structure details…" />
        ) : detailQuery.isError ? (
          <EmptyState
            compact
            title="Could not load structure details"
            description={errorMessage(detailQuery.error)}
            action={
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void detailQuery.refetch()}
              >
                Retry
              </Button>
            }
          />
        ) : detail ? (
          <div className="p-2">
            {tab === "fields" ? <FieldsTab columns={detail.columns} /> : null}
            {tab === "indexes" ? <IndexesTab indexes={detail.indexes} /> : null}
            {tab === "relations" ? (
              <RelationsTab relations={detail.relations} />
            ) : null}
            {tab === "triggers" ? <TriggersTab triggers={detail.triggers} /> : null}
            {tab === "info" ? (
              <InfoTab
                info={detail.info}
                comment={detail.comment}
                definition={detail.definition}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex h-7 shrink-0 items-center gap-1.5 border-t border-line px-2 text-[9.5px] text-faint">
        <span className="truncate">{pinned.connectionName}</span>
        {detail ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="shrink-0">{detail.kind === "view" ? "View" : "Table"}</span>
          </>
        ) : null}
      </div>
    </div>
  );
}

function tabCount(
  detail: {
    columns: StructureColumn[];
    indexes: StructureIndex[];
    relations: StructureRelation[];
    triggers: StructureTrigger[];
    info: StructureProperty[];
  },
  tab: InspectorTab,
): number | undefined {
  switch (tab) {
    case "fields":
      return detail.columns.length;
    case "indexes":
      return detail.indexes.length;
    case "relations":
      return detail.relations.length;
    case "triggers":
      return detail.triggers.length;
    case "info":
      return undefined;
  }
}

function FieldsTab({ columns }: { columns: StructureColumn[] }) {
  if (columns.length === 0) {
    return <p className="px-1 py-3 text-[11px] text-faint">No columns.</p>;
  }

  return (
    <div className="space-y-1.5">
      {columns.map((column) => (
        <div key={column.name} className="rounded border border-line bg-bg px-2 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-medium text-fg">
              {column.name}
            </span>
            {column.key ? (
              <Badge
                tone={
                  column.key === "PRI"
                    ? "accent"
                    : column.key === "UNI"
                      ? "info"
                      : "neutral"
                }
              >
                {column.key}
              </Badge>
            ) : null}
            <span
              className={cn(
                "text-[9px]",
                column.nullable ? "text-faint" : "text-muted",
              )}
            >
              {column.nullable ? "NULL" : "NOT NULL"}
            </span>
          </div>
          <p className="mt-0.5 break-words font-mono text-[10px] text-muted">
            {column.type}
            {column.length ? `(${column.length})` : ""}
          </p>
          <div className="mt-1 flex flex-wrap gap-1">
            {column.unsigned ? <Badge tone="neutral">UNSIGNED</Badge> : null}
            {column.zerofill ? <Badge tone="neutral">ZEROFILL</Badge> : null}
            {column.binary ? <Badge tone="neutral">BINARY</Badge> : null}
            {column.extra ? <Badge tone="neutral">{column.extra}</Badge> : null}
          </div>
          {column.default !== null ? (
            <p className="mt-1 truncate font-mono text-[9.5px] text-faint" title={column.default}>
              default: {column.default}
            </p>
          ) : null}
          {column.charset || column.collation ? (
            <p className="mt-0.5 truncate font-mono text-[9px] text-faint">
              {[column.charset, column.collation].filter(Boolean).join(" · ")}
            </p>
          ) : null}
          {column.comment ? (
            <p className="mt-0.5 break-words text-[10px] leading-snug text-muted">
              {column.comment}
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function IndexesTab({ indexes }: { indexes: StructureIndex[] }) {
  if (indexes.length === 0) {
    return <p className="px-1 py-3 text-[11px] text-faint">No indexes.</p>;
  }

  return (
    <div className="space-y-1.5">
      {indexes.map((index) => (
        <div key={index.name} className="rounded border border-line bg-bg px-2 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <KeyRound className="size-3 shrink-0 text-faint" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] font-medium text-fg">
              {index.name}
            </span>
            {index.primary ? <Badge tone="accent">PRIMARY</Badge> : null}
            {!index.primary && index.unique ? <Badge tone="info">UNIQUE</Badge> : null}
            {index.type ? (
              <span className="font-mono text-[9px] uppercase text-faint">
                {index.type}
              </span>
            ) : null}
          </div>
          <div className="mt-1 space-y-0.5">
            {index.columns.map((column) => (
              <div
                key={`${index.name}-${column.sequence}-${column.name}`}
                className="flex items-baseline gap-1.5 font-mono text-[9.5px] text-muted"
              >
                <span className="w-3 shrink-0 text-right text-faint tabular">
                  {column.sequence}
                </span>
                <span className="min-w-0 flex-1 truncate text-fg">{column.name}</span>
                {column.collation ? <span className="text-faint">{column.collation}</span> : null}
                {column.cardinality !== null ? (
                  <span className="text-faint tabular">{formatCount(column.cardinality)}</span>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function RelationsTab({ relations }: { relations: StructureRelation[] }) {
  if (relations.length === 0) {
    return <p className="px-1 py-3 text-[11px] text-faint">No foreign keys.</p>;
  }

  return (
    <div className="space-y-1.5">
      {relations.map((relation) => (
        <div key={relation.name} className="rounded border border-line bg-bg px-2 py-1.5">
          <div className="flex items-center gap-1">
            <Link2 className="size-3 shrink-0 text-faint" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] font-medium text-fg">
              {relation.name}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[9.5px] text-muted">
            <ColumnChips columns={relation.columns} />
            <span className="text-faint" aria-hidden="true">
              →
            </span>
            <span className="font-mono text-fg">
              {relation.referencedSchema
                ? `${relation.referencedSchema}.${relation.referencedTable}`
                : relation.referencedTable}
            </span>
            <ColumnChips columns={relation.referencedColumns} />
          </div>
          {relation.onUpdate || relation.onDelete ? (
            <p className="mt-1 font-mono text-[9px] text-faint">
              {[
                relation.onUpdate ? `UPDATE ${relation.onUpdate}` : "",
                relation.onDelete ? `DELETE ${relation.onDelete}` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function TriggersTab({ triggers }: { triggers: StructureTrigger[] }) {
  if (triggers.length === 0) {
    return <p className="px-1 py-3 text-[11px] text-faint">No triggers.</p>;
  }

  return (
    <div className="space-y-1.5">
      {triggers.map((trigger) => (
        <div
          key={`${trigger.name}-${trigger.event}`}
          className="rounded border border-line bg-bg px-2 py-1.5"
        >
          <div className="flex items-center gap-1">
            <Zap className="size-3 shrink-0 text-faint" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] font-medium text-fg">
              {trigger.name}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            <Badge tone="neutral">{trigger.timing}</Badge>
            <Badge tone="info">{trigger.event}</Badge>
          </div>
          <pre className="scroll-thin mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-words font-mono text-[9.5px] leading-relaxed text-muted">
            {trigger.statement}
          </pre>
        </div>
      ))}
    </div>
  );
}

function InfoTab({
  info,
  comment,
  definition,
}: {
  info: StructureProperty[];
  comment?: string;
  definition?: string;
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 pb-1.5">
        <Layers3 className="size-3 text-faint" aria-hidden="true" />
        <span className="text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">
          Table info
        </span>
      </div>
      <dl className="space-y-1">
        {info.map((property) => (
          <div
            key={property.label}
            className="flex items-baseline justify-between gap-3 border-b border-line/50 pb-1 last:border-b-0"
          >
            <dt className="shrink-0 text-[9.5px] text-faint">{property.label}</dt>
            <dd
              className="min-w-0 truncate text-right font-mono text-[9.5px] text-fg"
              title={property.value}
            >
              {property.value || "—"}
            </dd>
          </div>
        ))}
      </dl>
      {comment ? (
        <p className="mt-2 whitespace-pre-wrap break-words rounded border border-line bg-bg px-2 py-1.5 text-[10px] leading-snug text-muted">
          {comment}
        </p>
      ) : null}
      {definition ? (
        <>
          <p className="mb-1 mt-3 text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">
            Definition
          </p>
          <pre className="scroll-thin max-h-56 overflow-auto rounded border border-line bg-[var(--editor-bg)] p-2 font-mono text-[9.5px] leading-relaxed text-muted">
            {definition}
          </pre>
        </>
      ) : null}
    </div>
  );
}

function ColumnChips({ columns }: { columns: string[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {columns.map((column, index) => (
        <span
          key={`${column}-${index}`}
          className="rounded border border-line bg-raised px-1 py-0.5 font-mono text-[9px] text-fg"
        >
          {column}
        </span>
      ))}
    </span>
  );
}
