import { create } from "zustand";
import type { SchemaNode } from "@/api/types";

interface ConnectionSchema {
  roots: SchemaNode[];
  children: Record<string, SchemaNode[]>;
}

interface SchemaCacheState {
  connections: Record<string, ConnectionSchema>;
  setRoot: (connectionId: string, roots: SchemaNode[]) => void;
  setChildren: (connectionId: string, path: string, nodes: SchemaNode[]) => void;
  reset: (connectionId: string) => void;
}

export const useSchemaCache = create<SchemaCacheState>((set) => ({
  connections: {},

  setRoot: (connectionId, roots) =>
    set((state) => ({
      connections: {
        ...state.connections,
        [connectionId]: {
          roots,
          children: state.connections[connectionId]?.children ?? {},
        },
      },
    })),

  setChildren: (connectionId, path, nodes) =>
    set((state) => {
      const existing = state.connections[connectionId] ?? { roots: [], children: {} };
      return {
        connections: {
          ...state.connections,
          [connectionId]: {
            roots: existing.roots,
            children: { ...existing.children, [path]: nodes },
          },
        },
      };
    }),

  reset: (connectionId) =>
    set((state) => {
      const next = { ...state.connections };
      delete next[connectionId];
      return { connections: next };
    }),
}));
