import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

type BadgeTone = "neutral" | "accent" | "success" | "danger" | "warning" | "info";

const toneClasses: Record<BadgeTone, string> = {
  neutral: "border-line bg-raised text-muted",
  accent: "border-[var(--accent-line)] bg-[var(--accent-soft)] text-accent",
  success: "border-[color-mix(in_oklab,var(--success)_30%,transparent)] bg-[var(--success-soft)] text-success",
  danger: "border-[color-mix(in_oklab,var(--danger)_30%,transparent)] bg-[var(--danger-soft)] text-danger",
  warning: "border-[color-mix(in_oklab,var(--warning)_30%,transparent)] bg-[color-mix(in_oklab,var(--warning)_10%,transparent)] text-warning",
  info: "border-[color-mix(in_oklab,var(--info)_30%,transparent)] bg-[color-mix(in_oklab,var(--info)_10%,transparent)] text-info",
};

export function Badge({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] items-center gap-1 rounded border px-1.5 text-[10px] font-medium leading-none",
        toneClasses[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function StatusDot({
  tone = "success",
  className,
}: {
  tone?: "success" | "danger" | "warning" | "muted";
  className?: string;
}) {
  const color =
    tone === "success"
      ? "var(--success)"
      : tone === "danger"
        ? "var(--danger)"
        : tone === "warning"
          ? "var(--warning)"
          : "var(--fg-faint)";

  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-1.5 shrink-0 rounded-full", className)}
      style={{ backgroundColor: color }}
    />
  );
}
