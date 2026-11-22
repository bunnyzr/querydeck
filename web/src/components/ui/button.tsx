import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "xs" | "sm" | "md";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  iconOnly?: boolean;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    "border border-transparent bg-accent text-accent-fg hover:bg-accent-hover active:bg-accent",
  secondary:
    "border border-line bg-raised text-fg hover:border-line-strong hover:bg-hover",
  ghost:
    "border border-transparent text-muted hover:bg-hover hover:text-fg",
  danger:
    "border border-transparent bg-danger text-white hover:brightness-110",
};

const sizeClasses: Record<ButtonSize, string> = {
  xs: "h-6 gap-1 rounded px-2 text-[11px]",
  sm: "h-7 gap-1.5 rounded-[5px] px-2.5 text-xs",
  md: "h-8 gap-1.5 rounded-[5px] px-3 text-[13px]",
};

const iconOnlySizeClasses: Record<ButtonSize, string> = {
  xs: "size-6 rounded",
  sm: "size-7 rounded-[5px]",
  md: "size-8 rounded-[5px]",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    variant = "secondary",
    size = "md",
    loading,
    icon,
    iconOnly,
    children,
    disabled,
    ...props
  },
  ref,
) {
  return (
    <button
      ref={ref}
      className={cn(
        "inline-flex select-none items-center justify-center font-medium transition-[background-color,border-color,color,filter,opacity] duration-100",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg)]",
        "disabled:pointer-events-none disabled:opacity-50",
        variantClasses[variant],
        iconOnly ? iconOnlySizeClasses[size] : sizeClasses[size],
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
});

interface IconButtonProps extends Omit<ButtonProps, "children" | "icon"> {
  label: string;
  children: ReactNode;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, className, variant = "ghost", size = "sm", children, ...props },
  ref,
) {
  return (
    <Button
      ref={ref}
      aria-label={label}
      title={label}
      variant={variant}
      size={size}
      iconOnly
      className={className}
      {...props}
    >
      {children}
    </Button>
  );
});
