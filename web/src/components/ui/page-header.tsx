import type { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-6 py-5">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-[-0.015em] text-fg">{title}</h1>
        {description ? (
          <p className="mt-1 max-w-[640px] text-pretty text-xs leading-relaxed text-muted">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}
