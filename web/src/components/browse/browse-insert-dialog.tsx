import { useMemo, useState, type FormEvent } from "react";
import { api, errorMessage } from "@/api/client";
import type { Connection, StructureDetail } from "@/api/types";
import type { BrowseState } from "@/lib/browse";
import { cellEditorSpec } from "@/lib/cell-edit";
import {
  buildInsertValues,
  columnHasDefault,
  columnIsRequired,
  insertableColumns,
  isStringColumn,
  type InsertDraft,
} from "@/lib/insert-row";
import { toast } from "@/stores/toast";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Input } from "@/components/ui/input";

interface BrowseInsertDialogProps {
  connection: Connection;
  browse: BrowseState;
  detail: StructureDetail;
  onClose: () => void;
  onInserted: () => void;
}

export function BrowseInsertDialog({
  connection,
  browse,
  detail,
  onClose,
  onInserted,
}: BrowseInsertDialogProps) {
  const dialect = connection.type === "mysql" ? "mysql" : "postgres";
  const columns = useMemo(() => insertableColumns(detail), [detail]);
  const [drafts, setDrafts] = useState<Record<string, InsertDraft>>(() => {
    const initial: Record<string, InsertDraft> = {};
    for (const column of columns) {
      initial[column.name] = { text: "", isNull: false };
    }
    return initial;
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const updateDraft = (name: string, patch: Partial<InsertDraft>) => {
    setDrafts((current) => ({
      ...current,
      [name]: { ...(current[name] ?? { text: "", isNull: false }), ...patch },
    }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    const resolved = buildInsertValues(columns, drafts, dialect);
    if (!resolved.ok) {
      setError(resolved.error);
      return;
    }

    setSaving(true);
    try {
      await api.insertRow(connection.id, {
        database: browse.database,
        schema: browse.schema,
        table: browse.name,
        values: resolved.values,
      });
      toast.success("Row inserted.");
      onInserted();
      onClose();
    } catch (insertError) {
      setError(errorMessage(insertError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={`New row in ${browse.name}`}
      description="Omitted fields use the column default. Check NULL to insert SQL NULL; an empty text field without a default inserts an empty string."
      width="lg"
      dismissible={!saving}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="insert-row-form"
            variant="primary"
            size="sm"
            loading={saving}
          >
            Insert row
          </Button>
        </>
      }
    >
      <form id="insert-row-form" onSubmit={(event) => void submit(event)} className="space-y-2">
        {error ? (
          <div
            role="alert"
            className="mb-1 rounded-md border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-xs leading-relaxed text-danger"
          >
            {error}
          </div>
        ) : null}

        {columns.length === 0 ? (
          <p className="text-xs text-muted">
            This table has no insertable columns. Inserting creates a row from defaults.
          </p>
        ) : (
          columns.map((column) => {
            const draft = drafts[column.name] ?? { text: "", isNull: false };
            const spec = cellEditorSpec(column.type, dialect);
            const required = columnIsRequired(column);
            const defaulted = columnHasDefault(column);
            const inputId = `insert-${column.name}`;

            return (
              <div
                key={column.name}
                className="grid grid-cols-[minmax(140px,190px)_minmax(0,1fr)_auto] items-center gap-2"
              >
                <label htmlFor={inputId} className="min-w-0">
                  <span className="block truncate font-mono text-xs text-fg">
                    {column.name}
                  </span>
                  <span className="block truncate text-2xs text-faint">
                    {column.type}
                    {required ? " · required" : defaulted ? " · default" : ""}
                  </span>
                </label>
                <Input
                  id={inputId}
                  type={spec.kind === "date" ? "date" : undefined}
                  value={draft.text}
                  disabled={draft.isNull || saving}
                  placeholder={
                    spec.kind === "datetime"
                      ? "YYYY-MM-DD HH:MM:SS"
                      : spec.kind === "time"
                        ? "HH:MM:SS"
                        : required
                          ? "Required"
                          : defaulted
                            ? "Use default"
                            : spec.kind === "text" && isStringColumn(column)
                              ? "Empty string"
                              : "NULL if empty"
                  }
                  onChange={(event) => updateDraft(column.name, { text: event.target.value })}
                  className="h-8 font-mono text-xs"
                />
                <Checkbox
                  label="NULL"
                  aria-label={`Set ${column.name} to NULL`}
                  checked={draft.isNull}
                  disabled={!column.nullable || saving}
                  onChange={(event) =>
                    updateDraft(column.name, { isNull: event.target.checked })
                  }
                  className="size-3"
                />
              </div>
            );
          })
        )}
      </form>
    </Dialog>
  );
}
