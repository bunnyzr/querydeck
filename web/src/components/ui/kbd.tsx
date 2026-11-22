import type { ReactNode } from "react";
import { isMac, modKey } from "@/lib/platform";
import { cn } from "@/lib/cn";

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-line bg-raised px-1 text-[10px] font-medium leading-none text-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function Shortcut({ keys, className }: { keys: string[]; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {keys.map((key, index) => (
        <Kbd key={`${key}-${index}`}>
          {key === "Mod" ? modKey : key === "Alt" && isMac ? "⌥" : key}
        </Kbd>
      ))}
    </span>
  );
}
