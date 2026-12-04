import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Copy } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatCount } from "@/lib/format";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/stores/toast";
import { IconButton } from "@/components/ui/button";

interface JSONViewProps {
  value: unknown;
  initialDepth?: number;
}

function isExpandable(value: unknown): value is Record<string, unknown> | unknown[] {
  return Array.isArray(value) || (typeof value === "object" && value !== null);
}

function valueClass(value: unknown): string {
  if (value === null) return "text-faint italic";
  if (typeof value === "string") return "text-[var(--syn-string)]";
  if (typeof value === "number" || typeof value === "bigint") return "text-[var(--syn-number)]";
  if (typeof value === "boolean") return "text-[var(--syn-type)]";
  return "text-muted";
}

function renderScalar(value: unknown): ReactNode {
  if (value === null) return "null";
  if (typeof value === "string") {
    return JSON.stringify(value.length > 240 ? `${value.slice(0, 240)}…` : value);
  }
  if (typeof value === "undefined") return "undefined";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function JSONNode({
  value,
  depth,
  initialDepth,
  label,
}: {
  value: unknown;
  depth: number;
  initialDepth: number;
  label?: string;
}) {
  const expandable = isExpandable(value);
  const [open, setOpen] = useState(depth < initialDepth);
  const entries = useMemo(
    () =>
      expandable
        ? Array.isArray(value)
          ? value.map((item, index) => [String(index), item] as const)
          : Object.entries(value)
        : [],
    [expandable, value],
  );

  const copyValue = async () => {
    const copied = await copyText(
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    );
    if (copied) {
      toast.success("Value copied.");
    } else {
      toast.error("Could not copy the value.");
    }
  };

  if (!expandable) {
    return (
      <div className="group flex items-start gap-1 py-0.5 pl-[18px]">
        {label ? <span className="shrink-0 text-muted">{label}:</span> : null}
        <span className={cn("min-w-0 break-all font-mono", valueClass(value))}>
          {renderScalar(value)}
        </span>
        <IconButton
          label="Copy value"
          size="xs"
          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          onClick={() => void copyValue()}
        >
          <Copy className="size-3" aria-hidden="true" />
        </IconButton>
      </div>
    );
  }

  const collectionLabel = Array.isArray(value)
    ? `[${formatCount(value.length)}]`
    : `{${formatCount(entries.length)}}`;

  return (
    <div className="py-0.5">
      <div className="group flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex min-w-0 items-center gap-1 rounded px-0.5 py-0.5 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
        >
          <ChevronRight
            className={cn(
              "size-3 shrink-0 text-faint transition-transform duration-100",
              open && "rotate-90",
            )}
            aria-hidden="true"
          />
          {label ? <span className="text-muted">{label}:</span> : null}
          <span className="font-mono text-faint">{collectionLabel}</span>
        </button>
        <IconButton
          label="Copy value"
          size="xs"
          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          onClick={() => void copyValue()}
        >
          <Copy className="size-3" aria-hidden="true" />
        </IconButton>
      </div>

      {open ? (
        <div className="ml-2 border-l border-line pl-2.5">
          {entries.length === 0 ? (
            <p className="py-0.5 pl-[18px] text-xs text-faint">Empty</p>
          ) : (
            entries.map(([key, nested]) => (
              <JSONNode
                key={key}
                label={Array.isArray(value) ? undefined : key}
                value={nested}
                depth={depth + 1}
                initialDepth={initialDepth}
              />
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

export function JSONView({ value, initialDepth = 2 }: JSONViewProps) {
  return (
    <div className="scroll-thin h-full overflow-auto px-3 py-2 font-mono text-xs leading-[1.7]">
      <JSONNode value={value} depth={0} initialDepth={initialDepth} />
    </div>
  );
}

export function RawJSON({ value }: { value: unknown }) {
  // Serializing a multi-megabyte response is expensive; the value is immutable
  // between runs, so it only needs to happen when the value changes.
  const text = useMemo(
    () =>
      typeof value === "string"
        ? value
        : (JSON.stringify(value, null, 2) ?? String(value)),
    [value],
  );
  return (
    <pre className="scroll-thin h-full overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-xs leading-[1.7] text-muted">
      {text}
    </pre>
  );
}
