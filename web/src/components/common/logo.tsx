import { cn } from "@/lib/cn";

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("size-5", className)}
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="4" width="12" height="3.4" rx="1.7" fill="currentColor" opacity=".42" />
      <rect x="5.4" y="10.3" width="15" height="3.4" rx="1.7" fill="currentColor" opacity=".72" />
      <rect x="7.8" y="16.6" width="12.5" height="3.4" rx="1.7" fill="currentColor" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 text-[13px] font-semibold tracking-[-0.02em] text-fg",
        className,
      )}
    >
      <LogoMark className="size-[18px] text-accent" />
      <span>QueryDeck</span>
    </span>
  );
}
