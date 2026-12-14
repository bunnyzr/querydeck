import { FileCode2 } from "lucide-react";
import { Button } from "@/components/ui/button";

interface BrowseClauseBarProps {
  clause: string;
  queryOpen: boolean;
  onEdit: () => void;
  onClear: () => void;
}

// A custom clause replaces the graphical filters, so the filter strip is not
// rendered while one is active. This bar keeps the clause visible and provides
// the way back to the editor that created it.
export function BrowseClauseBar({
  clause,
  queryOpen,
  onEdit,
  onClear,
}: BrowseClauseBarProps) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-surface px-2 py-1.5">
      <FileCode2 className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
      <span className="shrink-0 text-xs font-medium text-fg">Custom clause</span>
      <code
        className="min-w-0 flex-1 truncate font-mono text-2xs text-muted"
        title={clause}
      >
        {clause}
      </code>
      <Button
        size="xs"
        variant="ghost"
        aria-expanded={queryOpen}
        onClick={onEdit}
      >
        Edit
      </Button>
      <Button size="xs" variant="ghost" onClick={onClear}>
        Clear clause
      </Button>
    </div>
  );
}
