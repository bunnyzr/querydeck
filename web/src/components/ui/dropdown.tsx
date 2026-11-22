import type { ReactNode } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";
import { cn } from "@/lib/cn";

export const Dropdown = DropdownMenuPrimitive.Root;
export const DropdownTrigger = DropdownMenuPrimitive.Trigger;

interface DropdownContentProps {
  children: ReactNode;
  align?: "start" | "center" | "end";
  className?: string;
}

export function DropdownContent({ children, align = "end", className }: DropdownContentProps) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        align={align}
        sideOffset={4}
        className={cn(
          "qd-menu z-50 min-w-[180px] rounded-md border border-line bg-overlay p-1 shadow-[var(--shadow-overlay)]",
          className,
        )}
      >
        {children}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

interface DropdownItemProps {
  children: ReactNode;
  onSelect?: () => void;
  icon?: ReactNode;
  shortcut?: ReactNode;
  disabled?: boolean;
  destructive?: boolean;
}

export function DropdownItem({
  children,
  onSelect,
  icon,
  shortcut,
  disabled,
  destructive,
}: DropdownItemProps) {
  return (
    <DropdownMenuPrimitive.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        "flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-xs outline-none",
        "data-[highlighted]:bg-hover data-[disabled]:opacity-50",
        destructive
          ? "text-danger data-[highlighted]:bg-[var(--danger-soft)]"
          : "text-fg",
      )}
    >
      {icon ? (
        <span className={cn("shrink-0", destructive ? "text-danger" : "text-faint")}>
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut ? <span className="shrink-0 text-[10px] text-faint">{shortcut}</span> : null}
    </DropdownMenuPrimitive.Item>
  );
}

interface DropdownCheckboxItemProps {
  children: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}

export function DropdownCheckboxItem({
  children,
  checked,
  onCheckedChange,
  disabled,
}: DropdownCheckboxItemProps) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      onSelect={(event) => event.preventDefault()}
      className={cn(
        "flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-xs text-fg outline-none",
        "data-[highlighted]:bg-hover data-[disabled]:opacity-50",
      )}
    >
      <span className="flex size-3.5 shrink-0 items-center justify-center text-accent">
        {checked ? <Check className="size-3.5" aria-hidden="true" /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

export function DropdownSeparator() {
  return <DropdownMenuPrimitive.Separator className="my-1 h-px bg-line" />;
}

export function DropdownLabel({ children }: { children: ReactNode }) {
  return (
    <DropdownMenuPrimitive.Label className="px-2 py-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-faint">
      {children}
    </DropdownMenuPrimitive.Label>
  );
}
