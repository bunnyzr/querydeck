import { createPortal } from "react-dom";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useToasts, type ToastTone } from "@/stores/toast";
import { IconButton } from "@/components/ui/button";

const toneIcon: Record<ToastTone, typeof Info> = {
  success: CircleCheck,
  error: CircleAlert,
  info: Info,
};

const toneClass: Record<ToastTone, string> = {
  success: "text-success",
  error: "text-danger",
  info: "text-info",
};

export function Toaster() {
  const toasts = useToasts((state) => state.toasts);
  const dismiss = useToasts((state) => state.dismiss);

  if (typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-2"
    >
      {toasts.map((toast) => {
        const Icon = toneIcon[toast.tone];
        return (
          <div
            key={toast.id}
            role={toast.tone === "error" ? "alert" : "status"}
            className="pointer-events-auto flex items-start gap-2.5 rounded-md border border-line bg-overlay px-3 py-2.5 shadow-[var(--shadow-overlay)] [animation:qd-slide-in_150ms_ease-out]"
          >
            <Icon className={`mt-0.5 size-3.5 shrink-0 ${toneClass[toast.tone]}`} aria-hidden="true" />
            <p className="min-w-0 flex-1 break-words text-xs leading-relaxed text-fg">
              {toast.message}
            </p>
            <IconButton
              label="Dismiss notification"
              size="xs"
              className="-mr-1 -mt-0.5 shrink-0"
              onClick={() => dismiss(toast.id)}
            >
              <X className="size-3" aria-hidden="true" />
            </IconButton>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
