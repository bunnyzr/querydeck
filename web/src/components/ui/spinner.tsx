import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";

export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <span role="status" className="inline-flex items-center">
      <Loader2 className={cn("size-3.5 animate-spin text-muted", className)} aria-hidden="true" />
      <span className="sr-only">{label ?? "Loading…"}</span>
    </span>
  );
}

export function LoadingBlock({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex h-full min-h-24 items-center justify-center gap-2 text-xs text-muted">
      <Spinner />
      <span>{label}</span>
    </div>
  );
}
