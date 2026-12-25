import { useState, type ReactNode } from "react";
import { ArrowRight, Check, Copy, KeyRound, Layers3, Link2, Minus, PanelRight, RefreshCw, Table2, Zap } from "lucide-react";
import { errorMessage } from "@/api/client";
import type {
  Connection,
  StructureColumn,
  StructureDetail,
  StructureIndex,
  StructureIndexColumn,
  StructureRelation,
  StructureTrigger,
  SourceType,
} from "@/api/types";
import type { QueryTab } from "@/lib/query";
import { useStructureDetail } from "@/hooks/use-structure-detail";
import { copyText } from "@/lib/clipboard";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/cn";
import { toast } from "@/stores/toast";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/spinner";
import { useUI } from "@/stores/ui";

interface TableStructureProps {
  tab: QueryTab;
  connection?: Connection;
}

interface CommentInspection {
  subject: string;
  value: string;
}

export function TableStructure({ tab, connection }: TableStructureProps) {
  const path = tab.browse?.path ?? "";
  const detailQuery = useStructureDetail(connection?.id, path);
  const detail = detailQuery.data?.structure;
  const pinStructure = useUI((state) => state.pinStructure);
  const [inspectingComment, setInspectingComment] = useState<CommentInspection | null>(null);

  const copyComment = async () => {
    if (!inspectingComment) {
      return;
    }
    if (await copyText(inspectingComment.value)) {
      toast.success("Comment copied.");
    } else {
      toast.error("Could not copy the comment.");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
        <Table2 className="size-3.5 text-faint" aria-hidden="true" />
        <span className="text-xs font-medium text-fg">Table structure</span>
        {detail ? (
          <span className="truncate text-2xs text-faint">
            {detail.kind === "view" ? "View" : "Table"} · {detail.columns.length} columns · {detail.indexes.length} indexes
          </span>
        ) : null}
        <div className="flex-1" />
        <IconButton
          label="Open structure in side panel"
          size="xs"
          className="hidden lg:inline-flex"
          disabled={!connection || !path}
          onClick={() => {
            if (!connection || !path || !tab.browse) {
              return;
            }
            pinStructure({
              connectionId: connection.id,
              connectionName: connection.name,
              name: tab.browse.name,
              kind: detail?.kind ?? "table",
              path,
              database: tab.browse.database,
              schema: tab.browse.schema,
            });
          }}
        >
          <PanelRight className="size-3.5" aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Refresh table structure"
          size="xs"
          loading={detailQuery.isFetching}
          disabled={!connection || !path}
          onClick={() => void detailQuery.refetch()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>

      {!connection ? (
        <EmptyState
          compact
          title="Connection unavailable"
          description="This tab’s connection is no longer accessible."
        />
      ) : !path ? (
        <EmptyState
          compact
          title="No object path"
          description="Reopen this table from the schema tree to inspect its structure."
        />
      ) : detailQuery.isLoading ? (
        <LoadingBlock label="Loading table structure…" />
      ) : detailQuery.isError ? (
        <EmptyState
          compact
          title="Could not load table structure"
          description={errorMessage(detailQuery.error)}
          action={
            <button
              type="button"
              onClick={() => void detailQuery.refetch()}
              className="h-7 rounded border border-line bg-raised px-2.5 text-xs text-fg hover:bg-hover"
            >
              Retry
            </button>
          }
        />
      ) : detail ? (
        <div className="scroll-thin min-h-0 flex-1 overflow-auto">
          <InfoSection detail={detail} />
          <ColumnsSection
            columns={detail.columns}
            sourceType={connection?.type}
            onInspectComment={setInspectingComment}
          />
          <IndexesSection
            indexes={detail.indexes}
            onInspectComment={setInspectingComment}
          />
          <RelationsSection relations={detail.relations} />
          <TriggersSection triggers={detail.triggers} />
          {detail.definition ? (
            <Section title="Definition" icon={<Layers3 className="size-3.5" aria-hidden="true" />}>
              <pre className="scroll-thin max-h-[320px] overflow-auto rounded border border-line bg-[var(--editor-bg)] p-3 font-mono text-xs leading-relaxed text-fg">
                {detail.definition}
              </pre>
            </Section>
          ) : null}
        </div>
      ) : null}

      <Dialog
        open={Boolean(inspectingComment)}
        onOpenChange={(open) => {
          if (!open) {
            setInspectingComment(null);
          }
        }}
        title="Comment"
        description={inspectingComment?.subject}
        width="lg"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setInspectingComment(null)}>
              Close
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Copy className="size-3.5" aria-hidden="true" />}
              onClick={() => void copyComment()}
            >
              Copy comment
            </Button>
          </>
        }
      >
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
          {inspectingComment?.value}
        </p>
      </Dialog>
    </div>
  );
}

function Section({
  title,
  icon,
  count,
  children,
}: {
  title: string;
  icon: ReactNode;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="border-b border-line px-3 py-3">
      <div className="mb-2 flex items-center gap-1.5">
        <span className="text-faint">{icon}</span>
        <h3 className="text-2xs font-semibold uppercase tracking-[0.08em] text-muted">
          {title}
        </h3>
        {count !== undefined ? (
          <span className="text-2xs text-faint">{count}</span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function InfoSection({ detail }: { detail: StructureDetail }) {
  return (
    <Section title="Table info" icon={<Layers3 className="size-3.5" aria-hidden="true" />}>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-4">
        {detail.info.map((property) => (
          <div key={property.label} className="min-w-0">
            <dt className="text-2xs text-faint">{property.label}</dt>
            <dd
              className="mt-0.5 truncate font-mono text-xs text-fg"
              title={property.value}
            >
              {property.value || "—"}
            </dd>
          </div>
        ))}
      </dl>
      {detail.comment ? (
        <p className="mt-3 whitespace-pre-wrap break-words rounded border border-line bg-bg px-2.5 py-2 text-xs leading-relaxed text-muted">
          {detail.comment}
        </p>
      ) : null}
    </Section>
  );
}

function CommentCell({
  comment,
  subject,
  onInspect,
}: {
  comment?: string;
  subject: string;
  onInspect: (inspection: CommentInspection) => void;
}) {
  if (!comment) {
    return <span className="text-faint">—</span>;
  }

  return (
    <button
      type="button"
      title={`${comment}\n\nDouble-click to view the full comment.`}
      aria-haspopup="dialog"
      onClick={(event) => {
        // Keyboard and assistive-technology activation reports detail 0;
        // pointer clicks report 1 or more and are reserved for selection.
        // Opening on double-click matches the result grid's cell inspector.
        if (event.detail === 0) {
          onInspect({ subject, value: comment });
        }
      }}
      onDoubleClick={() => onInspect({ subject, value: comment })}
      className="block max-w-full truncate rounded text-left text-inherit hover:text-fg hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
    >
      {comment}
      <span className="sr-only"> (view full comment)</span>
    </button>
  );
}

function ColumnsSection({
  columns,
  sourceType,
  onInspectComment,
}: {
  columns: StructureColumn[];
  sourceType?: SourceType;
  onInspectComment: (inspection: CommentInspection) => void;
}) {
  const mysql = sourceType === "mysql";

  return (
    <Section
      title="Columns"
      icon={<Table2 className="size-3.5" aria-hidden="true" />}
      count={columns.length}
    >
      {columns.length === 0 ? (
        <p className="text-xs text-faint">This object has no columns.</p>
      ) : (
        <div className="overflow-x-auto rounded border border-line">
          <table
            className={cn(
              "w-full border-collapse text-left",
              mysql ? "min-w-[1260px]" : "min-w-[980px]",
            )}
          >
            <thead className="sticky top-0 z-10 bg-surface">
              <tr className="border-b border-line text-2xs uppercase tracking-[0.06em] text-faint">
                <th className="px-2 py-1.5 font-medium">Name</th>
                <th className="px-2 py-1.5 font-medium">Type</th>
                <th className="px-2 py-1.5 font-medium">Length</th>
                {mysql ? (
                  <>
                    <th className="px-2 py-1.5 text-center font-medium">Unsigned</th>
                    <th className="px-2 py-1.5 text-center font-medium">Zerofill</th>
                    <th className="px-2 py-1.5 text-center font-medium">Bin.</th>
                  </>
                ) : null}
                <th className="px-2 py-1.5 font-medium">Allow NULL</th>
                <th className="px-2 py-1.5 font-medium">Key</th>
                <th className="px-2 py-1.5 font-medium">Default</th>
                <th className="px-2 py-1.5 font-medium">Extra</th>
                {mysql ? <th className="px-2 py-1.5 font-medium">Encoding</th> : null}
                <th className="px-2 py-1.5 font-medium">Collation</th>
                <th className="px-2 py-1.5 font-medium">Comment</th>
              </tr>
            </thead>
            <tbody>
              {columns.map((column) => (
                <tr
                  key={column.name}
                  className="border-b border-line/60 last:border-b-0 hover:bg-hover"
                >
                  <td
                    className="max-w-[220px] truncate px-2 py-1.5 font-mono text-xs font-medium text-fg"
                    title={column.name}
                  >
                    {column.name}
                  </td>
                  <td className="px-2 py-1.5 font-mono text-xs text-fg">{column.type}</td>
                  <td className="px-2 py-1.5 font-mono text-xs text-muted tabular">
                    {column.length || <span className="text-faint">—</span>}
                  </td>
                  {mysql ? (
                    <>
                      <td className="px-2 py-1 text-center">
                        <Flag enabled={Boolean(column.unsigned)} />
                      </td>
                      <td className="px-2 py-1 text-center">
                        <Flag enabled={Boolean(column.zerofill)} />
                      </td>
                      <td className="px-2 py-1 text-center">
                        <Flag enabled={Boolean(column.binary)} />
                      </td>
                    </>
                  ) : null}
                  <td
                    className={cn(
                      "px-2 py-1.5 text-2xs",
                      column.nullable ? "text-muted" : "text-fg",
                    )}
                  >
                    {column.nullable ? "YES" : "NO"}
                  </td>
                  <td className="px-2 py-1.5">
                    <ColumnKey value={column.key} />
                  </td>
                  <td className="max-w-[220px] truncate px-2 py-1.5 font-mono text-xs text-muted">
                    {column.default === null ? (
                      <span className="text-faint">—</span>
                    ) : (
                      <span title={column.default}>{column.default}</span>
                    )}
                  </td>
                  <td
                    className="max-w-[180px] truncate px-2 py-1.5 text-xs text-muted"
                    title={column.extra || undefined}
                  >
                    {column.extra || <span className="text-faint">—</span>}
                  </td>
                  {mysql ? (
                    <td
                      className="max-w-[120px] truncate px-2 py-1.5 font-mono text-2xs text-faint"
                      title={column.charset}
                    >
                      {column.charset || <span className="text-faint">—</span>}
                    </td>
                  ) : null}
                  <td
                    className="max-w-[180px] truncate px-2 py-1.5 font-mono text-2xs text-faint"
                    title={column.collation}
                  >
                    {column.collation || <span className="text-faint">—</span>}
                  </td>
                  <td className="max-w-[260px] px-2 py-1.5 text-xs text-muted">
                    <CommentCell
                      comment={column.comment}
                      subject={`Column ${column.name}${column.type ? ` · ${column.type}` : ""}`}
                      onInspect={onInspectComment}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function Flag({ enabled }: { enabled: boolean }) {
  return (
    <span
      className="inline-flex items-center justify-center"
      title={enabled ? "Yes" : "No"}
    >
      {enabled ? (
        <Check className="size-3.5 text-accent" aria-hidden="true" />
      ) : (
        <Minus className="size-3.5 text-faint" aria-hidden="true" />
      )}
      <span className="sr-only">{enabled ? "Yes" : "No"}</span>
    </span>
  );
}

function ColumnKey({ value }: { value?: string }) {
  if (!value) {
    return <span className="text-2xs text-faint">—</span>;
  }

  const tone = value === "PRI" ? "accent" : value === "UNI" ? "info" : "neutral";
  return <Badge tone={tone}>{value}</Badge>;
}

function IndexesSection({
  indexes,
  onInspectComment,
}: {
  indexes: StructureIndex[];
  onInspectComment: (inspection: CommentInspection) => void;
}) {
  return (
    <Section
      title="Indexes"
      icon={<KeyRound className="size-3.5" aria-hidden="true" />}
      count={indexes.length}
    >
      {indexes.length === 0 ? (
        <p className="text-xs text-faint">No indexes on this object.</p>
      ) : (
        <div className="overflow-x-auto rounded border border-line">
          <table className="w-full min-w-[1120px] border-collapse text-left">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr className="border-b border-line text-2xs uppercase tracking-[0.06em] text-faint">
                <th className="px-2 py-1.5 font-medium">Non-unique</th>
                <th className="px-2 py-1.5 font-medium">Key name</th>
                <th className="px-2 py-1.5 font-medium">Type</th>
                <th className="px-2 py-1.5 font-medium">Seq</th>
                <th className="px-2 py-1.5 font-medium">Column</th>
                <th className="px-2 py-1.5 font-medium">Collation</th>
                <th className="px-2 py-1.5 font-medium">Cardinality</th>
                <th className="px-2 py-1.5 font-medium">Sub part</th>
                <th className="px-2 py-1.5 font-medium">Packed</th>
                <th className="px-2 py-1.5 font-medium">Comment</th>
              </tr>
            </thead>
            <tbody>
              {indexes.map((index) => {
                const entries: StructureIndexColumn[] =
                  index.columns.length > 0
                    ? index.columns
                    : [
                        {
                          name: "—",
                          sequence: 0,
                          collation: "",
                          cardinality: null,
                          subPart: null,
                          packed: "",
                          comment: "",
                        },
                      ];
                return entries.map((entry, position) => (
                  <tr
                    key={`${index.name}-${entry.sequence}-${entry.name}`}
                    className="border-b border-line/60 last:border-b-0 hover:bg-hover"
                  >
                    {position === 0 ? (
                      <>
                        <td
                          rowSpan={entries.length}
                          className="border-r border-line/60 px-2 py-1.5 text-2xs text-muted"
                        >
                          {index.unique ? "No" : "Yes"}
                        </td>
                        <td
                          rowSpan={entries.length}
                          className="border-r border-line/60 px-2 py-1.5"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span
                              className="truncate font-mono text-xs font-medium text-fg"
                              title={index.name}
                            >
                              {index.name}
                            </span>
                            {index.primary ? <Badge tone="accent">Primary</Badge> : null}
                            {!index.primary && index.unique ? (
                              <Badge tone="info">Unique</Badge>
                            ) : null}
                          </div>
                        </td>
                        <td
                          rowSpan={entries.length}
                          className="border-r border-line/60 px-2 py-1.5 font-mono text-2xs uppercase text-faint"
                        >
                          {index.type || "—"}
                        </td>
                      </>
                    ) : null}
                    <td className="px-2 py-1.5 text-2xs text-muted tabular">
                      {entry.sequence || "—"}
                    </td>
                    <td
                      className="max-w-[220px] truncate px-2 py-1.5 font-mono text-xs text-fg"
                      title={entry.name}
                    >
                      {entry.name}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-2xs uppercase text-faint">
                      {entry.collation || "—"}
                    </td>
                    <td className="px-2 py-1.5 text-2xs text-muted tabular">
                      {entry.cardinality === null
                        ? "—"
                        : formatCount(entry.cardinality)}
                    </td>
                    <td className="px-2 py-1.5 text-2xs text-muted tabular">
                      {entry.subPart === null ? "—" : formatCount(entry.subPart)}
                    </td>
                    <td
                      className="max-w-[140px] truncate px-2 py-1.5 font-mono text-2xs text-faint"
                      title={entry.packed || undefined}
                    >
                      {entry.packed || "—"}
                    </td>
                    <td className="max-w-[220px] px-2 py-1.5 text-2xs text-muted">
                      <CommentCell
                        comment={entry.comment}
                        subject={`Index ${index.name} · ${entry.name}`}
                        onInspect={onInspectComment}
                      />
                    </td>
                  </tr>
                ));
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function RelationsSection({ relations }: { relations: StructureRelation[] }) {
  return (
    <Section
      title="Relations"
      icon={<Link2 className="size-3.5" aria-hidden="true" />}
      count={relations.length}
    >
      {relations.length === 0 ? (
        <p className="text-xs text-faint">No foreign keys on this object.</p>
      ) : (
        <div className="space-y-2">
          {relations.map((relation) => (
            <div key={relation.name} className="rounded border border-line bg-bg px-2.5 py-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="truncate font-mono text-xs font-medium text-fg">
                  {relation.name}
                </span>
                {relation.onUpdate ? (
                  <Badge tone="neutral">ON UPDATE {relation.onUpdate}</Badge>
                ) : null}
                {relation.onDelete ? (
                  <Badge tone="neutral">ON DELETE {relation.onDelete}</Badge>
                ) : null}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-2xs text-muted">
                <ColumnChips columns={relation.columns} />
                <ArrowRight className="size-3 shrink-0 text-faint" aria-hidden="true" />
                <span className="font-mono text-fg">
                  {relation.referencedSchema
                    ? `${relation.referencedSchema}.${relation.referencedTable}`
                    : relation.referencedTable}
                </span>
                <ColumnChips columns={relation.referencedColumns} />
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function ColumnChips({ columns }: { columns: string[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {columns.map((column, index) => (
        <span
          key={`${column}-${index}`}
          className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-2xs text-fg"
        >
          {column}
        </span>
      ))}
    </span>
  );
}

function TriggersSection({ triggers }: { triggers: StructureTrigger[] }) {
  return (
    <Section
      title="Triggers"
      icon={<Zap className="size-3.5" aria-hidden="true" />}
      count={triggers.length}
    >
      {triggers.length === 0 ? (
        <p className="text-xs text-faint">No triggers on this object.</p>
      ) : (
        <div className="space-y-2">
          {triggers.map((trigger) => (
            <div key={`${trigger.name}-${trigger.event}`} className="rounded border border-line bg-bg">
              <div className="flex flex-wrap items-center gap-1.5 border-b border-line/60 px-2.5 py-1.5">
                <span className="font-mono text-xs font-medium text-fg">
                  {trigger.name}
                </span>
                <Badge tone="neutral">{trigger.timing}</Badge>
                <Badge tone="info">{trigger.event}</Badge>
              </div>
              <pre className="scroll-thin max-h-48 overflow-auto whitespace-pre-wrap break-words p-2.5 font-mono text-xs leading-relaxed text-muted">
                {trigger.statement}
              </pre>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}
