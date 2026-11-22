import { useState } from "react";
import { X } from "lucide-react";
import type { Connection } from "@/api/types";
import type { QueryTab } from "@/lib/query";
import { analyzeClause, buildBrowseView, type BrowseState } from "@/lib/browse";
import { applyBrowseChange } from "@/lib/query-actions";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/stores/toast";
import { Button, IconButton } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";

interface BrowseQueryPanelProps {
  tab: QueryTab;
  connection?: Connection;
  onClose: () => void;
}

// BrowseQueryPanel shows the statement the visual controls produce and lets
// the user replace the search/filter/sort part with free-form SQL. The two
// modes are exclusive: applying a clause clears the visual conditions.
export function BrowseQueryPanel({ tab, connection, onClose }: BrowseQueryPanelProps) {
  const browse = tab.browse;
  const [draft, setDraft] = useState(browse?.clause ?? "");
  const [error, setError] = useState<string | null>(null);

  if (!browse || browse.kind !== "sql" || !connection) {
    return null;
  }

  const source = connection.type === "mysql" ? "mysql" : "postgres";
  const trimmed = draft.trim();
  const analysis = trimmed ? analyzeClause(trimmed, source) : null;
  const previewBrowse: BrowseState = trimmed
    ? {
        ...browse,
        clause: trimmed,
        search: undefined,
        filters: undefined,
        filterMode: undefined,
        sort: undefined,
      }
    : browse;
  const preview = buildBrowseView(connection, previewBrowse, tab.limit, browse.offset);
  const previewSQL = preview.kind === "sql" ? preview.sql : "";
  const heading =
    trimmed && trimmed !== (browse.clause ?? "")
      ? "Clause preview"
      : browse.clause
        ? "Custom clause"
        : "Generated query";

  const copySQL = async () => {
    if (await copyText(previewSQL)) {
      toast.success("Query copied.");
    } else {
      toast.error("Could not copy the query.");
    }
  };

  const apply = () => {
    if (analysis?.hasMultipleStatements) {
      setError("A browse clause must be one statement.");
      return;
    }

    applyBrowseChange(tab, connection, {
      clause: trimmed || undefined,
      search: trimmed ? undefined : browse.search,
      filters: trimmed ? undefined : browse.filters,
      filterMode: trimmed ? undefined : browse.filterMode,
      sort: trimmed ? undefined : browse.sort,
      offset: 0,
    });
    onClose();
  };

  const clearClause = () => {
    applyBrowseChange(tab, connection, { clause: undefined, offset: 0 });
    onClose();
  };

  return (
    <section
      aria-label="Browse query"
      className="shrink-0 border-b border-line bg-surface px-2 pb-2 pt-1.5"
    >
      <div className="flex items-center gap-1.5">
        <span className="text-[9.5px] font-semibold uppercase tracking-[0.09em] text-faint">
          {heading}
        </span>
        <span className="truncate text-[9.5px] text-faint">
          {analysis?.hasPagination
            ? "LIMIT/OFFSET come from the clause"
            : "LIMIT/OFFSET are appended when this runs"}
        </span>
        <div className="flex-1" />
        <Button size="xs" variant="ghost" onClick={() => void copySQL()}>
          Copy SQL
        </Button>
        <IconButton label="Close query panel" size="xs" onClick={onClose}>
          <X className="size-3" aria-hidden="true" />
        </IconButton>
      </div>

      <pre
        aria-label="Generated SQL"
        className="scroll-thin mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-[5px] border border-line bg-[var(--editor-bg)] p-2 font-mono text-[10.5px] leading-relaxed text-muted"
      >
        {previewSQL}
      </pre>

      <label
        htmlFor="browse-clause"
        className="mt-2 block text-[10px] font-medium uppercase tracking-[0.08em] text-faint"
      >
        Clause after the table name
      </label>
      <Textarea
        id="browse-clause"
        rows={3}
        value={draft}
        spellCheck={false}
        placeholder="WHERE status = 'paid' ORDER BY created_at DESC"
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            apply();
          }
        }}
        className="mt-1 min-h-16 font-mono text-[11.5px]"
      />

      <div className="mt-1.5 flex items-start gap-2">
        <p className="min-w-0 flex-1 text-[10px] leading-relaxed text-faint">
          {error ? (
            <span className="text-danger" role="alert">
              {error}
            </span>
          ) : trimmed ? (
            "Search, filters, and column sorting are ignored while a clause is applied."
          ) : browse.clause ? (
            "Clear the clause to return to the filter builder."
          ) : (
            "Use the generated query as-is, or replace everything after the table with your own clause."
          )}
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          {browse.clause ? (
            <Button size="xs" variant="ghost" onClick={clearClause}>
              Clear clause
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="secondary"
            disabled={draft === (browse.clause ?? "")}
            onClick={() => {
              setDraft(browse.clause ?? "");
              setError(null);
            }}
          >
            Reset
          </Button>
          <Button size="xs" variant="primary" onClick={apply}>
            Apply
          </Button>
        </div>
      </div>
    </section>
  );
}
