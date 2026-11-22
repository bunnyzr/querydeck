import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";

export function useStructureDetail(
  connectionId?: string,
  path?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: ["structure-detail", connectionId, path],
    queryFn: () => api.getStructure(connectionId!, path!),
    enabled: Boolean(enabled && connectionId && path),
    staleTime: 15_000,
    retry: false,
  });
}
