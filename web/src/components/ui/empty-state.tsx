import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
  compact?: boolean;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  compact,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center",
        compact ? "gap-2 px-4 py-6" : "gap-3 px-6 py-12",
        className,
      )}
    >
      {icon ? (
        <div className="flex size-9 items-center justify-center rounded-md border border-line bg-raised text-faint">
          {icon}
        </div>
      ) : null}
      <div className="space-y-1">
        <p className={cn("font-medium text-fg", compact ? "text-xs" : "text-[13px]")}>{title}</p>
        {description ? (
          <p className="max-w-[360px] text-pretty text-xs leading-relaxed text-muted">{description}</p>
        ) : null}
      </div>
      {action ? <div className="pt-1">{action}</div> : null}
    </div>
  );
}
