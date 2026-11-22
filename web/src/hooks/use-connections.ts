import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";

export function useConnections() {
  return useQuery({
    queryKey: ["connections"],
    queryFn: async () => (await api.listConnections()).connections,
  });
}
