import { create } from "zustand";
import { api, ApiError, setUnauthorizedListener } from "@/api/client";
import type { RegisterInput, SetupInput, User } from "@/api/types";

interface SessionState {
  user: User | null;
  needsSetup: boolean;
  loading: boolean;
  ready: boolean;
  error: string | null;
  bootstrap: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  setup: (input: SetupInput) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  updateUser: (user: User) => void;
  clearUser: () => void;
}

let bootstrapPromise: Promise<void> | null = null;

async function loadSession() {
  const status = await api.getSetupStatus();

  let user: User | null = null;
  if (!status.needsSetup) {
    try {
      user = (await api.getMe()).user;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) {
        throw error;
      }
    }
  }

  return { user, needsSetup: status.needsSetup };
}

export const useSession = create<SessionState>((set, get) => ({
  user: null,
  needsSetup: false,
  loading: true,
  ready: false,
  error: null,

  bootstrap: async () => {
    if (bootstrapPromise) {
      return bootstrapPromise;
    }

    bootstrapPromise = (async () => {
      set({ loading: true, error: null });
      try {
        const { user, needsSetup } = await loadSession();
        set({ user, needsSetup, loading: false, ready: true });
      } catch (error) {
        set({
          loading: false,
          ready: true,
          error: error instanceof Error ? error.message : "Could not reach the QueryDeck server.",
        });
      }
    })();

    return bootstrapPromise;
  },

  login: async (username, password) => {
    const { user } = await api.login({ username, password });
    set({ user, needsSetup: false, error: null });
  },

  register: async (input) => {
    const { user } = await api.register(input);
    set({ user, needsSetup: false, error: null });
  },

  setup: async (input) => {
    const { user } = await api.setup(input);
    set({ user, needsSetup: false, error: null });
  },

  logout: async () => {
    try {
      await api.logout();
    } finally {
      set({ user: null });
    }
  },

  refresh: async () => {
    if (!get().user) {
      return;
    }

    try {
      const { user } = await api.getMe();
      set({ user });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        set({ user: null });
      }
    }
  },

  updateUser: (user) => set({ user }),

  clearUser: () => set({ user: null }),
}));

setUnauthorizedListener(() => {
  if (useSession.getState().user) {
    useSession.setState({ user: null });
  }
});
