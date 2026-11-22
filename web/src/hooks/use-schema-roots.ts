import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";

export function useSchemaRoots(connectionId: string, enabled = true) {
  return useQuery({
    queryKey: ["schema-roots", connectionId],
    queryFn: async () => (await api.getSchema(connectionId)).nodes,
    enabled,
    staleTime: 60_000,
  });
}
