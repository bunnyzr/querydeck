import { create } from "zustand";
import { newId } from "@/lib/id";

export type ToastTone = "success" | "error" | "info";

export interface Toast {
  id: string;
  message: string;
  tone: ToastTone;
}

interface ToastState {
  toasts: Toast[];
  add: (message: string, tone?: ToastTone) => string;
  dismiss: (id: string) => void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],

  add: (message, tone = "info") => {
    const id = newId();
    set({ toasts: [...get().toasts, { id, message, tone }].slice(-4) });

    const timer = setTimeout(() => {
      timers.delete(id);
      set({ toasts: get().toasts.filter((toast) => toast.id !== id) });
    }, tone === "error" ? 6500 : 4000);
    timers.set(id, timer);

    return id;
  },

  dismiss: (id) => {
    const timer = timers.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.delete(id);
    }
    set({ toasts: get().toasts.filter((toast) => toast.id !== id) });
  },
}));

export const toast = {
  success: (message: string) => useToasts.getState().add(message, "success"),
  error: (message: string) => useToasts.getState().add(message, "error"),
  info: (message: string) => useToasts.getState().add(message, "info"),
};
