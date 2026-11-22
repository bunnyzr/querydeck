import { create } from "zustand";

export type Theme = "dark" | "light";
export type ConnectionFilter = "all" | "mine";

export interface PinnedStructure {
  connectionId: string;
  connectionName: string;
  name: string;
  kind: string;
  path: string;
  database?: string;
  schema?: string;
}

interface UIState {
  theme: Theme;
  commandPaletteOpen: boolean;
  shortcutsOpen: boolean;
  mobileSidebarOpen: boolean;
  sidebarHidden: boolean;
  connectionFilter: ConnectionFilter;
  pinnedStructure: PinnedStructure | null;
  inspectorOpen: boolean;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setMobileSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setConnectionFilter: (filter: ConnectionFilter) => void;
  pinStructure: (object: PinnedStructure) => void;
  setInspectorOpen: (open: boolean) => void;
  clearPinnedStructure: () => void;
}

function initialTheme(): Theme {
  if (typeof document === "undefined") {
    return "light";
  }
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("querydeck.theme", theme);
  } catch {
    // Ignore storage failures; the theme still applies for this session.
  }

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "light" ? "#f7f8fa" : "#0f1115");
  }
}

export const useUI = create<UIState>((set, get) => ({
  theme: initialTheme(),
  commandPaletteOpen: false,
  shortcutsOpen: false,
  mobileSidebarOpen: false,
  sidebarHidden: false,
  connectionFilter: "all",
  pinnedStructure: null,
  inspectorOpen: false,

  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
  },

  toggleTheme: () => {
    const theme = get().theme === "dark" ? "light" : "dark";
    applyTheme(theme);
    set({ theme });
  },

  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
  setMobileSidebarOpen: (open) => set({ mobileSidebarOpen: open }),
  toggleSidebar: () => set((state) => ({ sidebarHidden: !state.sidebarHidden })),
  setConnectionFilter: (filter) => set({ connectionFilter: filter }),
  pinStructure: (object) => set({ pinnedStructure: object, inspectorOpen: true }),
  setInspectorOpen: (open) => set({ inspectorOpen: open }),
  clearPinnedStructure: () => set({ pinnedStructure: null, inspectorOpen: false }),
}));
