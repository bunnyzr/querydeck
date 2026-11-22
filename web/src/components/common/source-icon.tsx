import type { SourceType } from "@/api/types";
import { SOURCE_META } from "@/lib/query";
import { cn } from "@/lib/cn";

const sizeClasses = {
  sm: "size-[18px] rounded text-[9px]",
  md: "size-[22px] rounded-[4px] text-[10px]",
  lg: "size-7 rounded-[5px] text-[11px]",
};

interface SourceIconProps {
  type: SourceType;
  size?: keyof typeof sizeClasses;
  className?: string;
}

export function SourceIcon({ type, size = "sm", className }: SourceIconProps) {
  const meta = SOURCE_META[type];

  return (
    <span
      role="img"
      aria-label={meta.label}
      title={meta.label}
      className={cn(
        "inline-flex shrink-0 items-center justify-center border font-semibold leading-none tracking-[-0.02em]",
        sizeClasses[size],
        className,
      )}
      style={{
        color: `var(${meta.colorVar})`,
        backgroundColor: `color-mix(in oklab, var(${meta.colorVar}) 14%, transparent)`,
        borderColor: `color-mix(in oklab, var(${meta.colorVar}) 28%, transparent)`,
      }}
    >
      {meta.abbreviation}
    </span>
  );
}
