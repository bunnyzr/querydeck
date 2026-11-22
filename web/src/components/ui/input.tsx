import {
  cloneElement,
  forwardRef,
  isValidElement,
  useId,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";

const controlClasses =
  "w-full rounded-[5px] border border-line bg-surface text-[13px] text-fg transition-[border-color,box-shadow] duration-100 placeholder:text-faint hover:border-line-strong focus:border-[var(--accent-line)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)] disabled:opacity-50 aria-invalid:border-danger";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        spellCheck={false}
        autoComplete="off"
        className={cn(controlClasses, "h-8 px-2.5", className)}
        {...props}
      />
    );
  },
);

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        spellCheck={false}
        className={cn(controlClasses, "min-h-20 resize-y px-2.5 py-2 leading-relaxed", className)}
        {...props}
      />
    );
  },
);

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...props }, ref) {
    return (
      <span className="relative block">
        <select
          ref={ref}
          className={cn(controlClasses, "h-8 appearance-none px-2.5 pr-7", className)}
          {...props}
        >
          {children}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-faint"
          aria-hidden="true"
        />
      </span>
    );
  },
);

interface FieldProps {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string;
  className?: string;
  children: ReactNode;
}

type FormControlElement = ReactElement<Record<string, unknown>>;

function isFormControl(element: ReactElement<Record<string, unknown>>): boolean {
  return (
    element.type === Input ||
    element.type === Textarea ||
    element.type === Select ||
    (typeof element.type === "string" &&
      ["input", "select", "textarea"].includes(element.type))
  );
}

// Decorate the first form control even when it is wrapped (for example, a
// password input paired with a visibility button). Without this, Field's
// <label htmlFor> would point at a wrapper instead of the input.
function decorateFirstControl(
  children: ReactNode,
  attributes: Record<string, unknown>,
  applied: { value: boolean },
): ReactNode {
  if (Array.isArray(children)) {
    return children.map((child) => decorateFirstControl(child, attributes, applied));
  }

  if (!isValidElement(children)) {
    return children;
  }

  const element = children as FormControlElement;
  if (!applied.value && isFormControl(element)) {
    applied.value = true;
    return cloneElement(element, {
      ...attributes,
      id: element.props.id ?? attributes.id,
    });
  }

  const childProps = element.props as { children?: ReactNode };
  if (!applied.value && childProps.children !== undefined) {
    return cloneElement(
      element,
      {},
      decorateFirstControl(childProps.children, attributes, applied),
    );
  }

  return element;
}

export function Field({ label, htmlFor, hint, error, className, children }: FieldProps) {
  const generatedId = useId();
  const id = htmlFor ?? generatedId;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  const attributes: Record<string, unknown> = { id };
  if (error) {
    attributes["aria-invalid"] = true;
  }
  if (describedBy) {
    attributes["aria-describedby"] = describedBy;
  }

  const applied = { value: false };
  let control = decorateFirstControl(children, attributes, applied);
  if (!applied.value && isValidElement(children)) {
    const element = children as FormControlElement;
    control = cloneElement(element, {
      ...attributes,
      id: element.props.id ?? id,
    });
  }

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-xs font-medium text-muted">
        {label}
      </label>
      {control}
      {error ? (
        <p id={errorId} className="text-[11px] text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-[11px] text-faint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

interface CheckboxProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
}

export function Checkbox({ label, hint, className, id, ...props }: CheckboxProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;

  return (
    <div className="flex flex-col gap-1">
      <label
        htmlFor={inputId}
        className="flex cursor-pointer items-center gap-2 text-xs text-muted"
      >
        <input
          id={inputId}
          type="checkbox"
          className={cn("size-3.5 accent-[var(--accent)]", className)}
          aria-describedby={hintId}
          {...props}
        />
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="pl-5 text-[11px] text-faint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
