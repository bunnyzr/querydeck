import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, Loader2, RefreshCw, Search, X } from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { Connection, RedisKeySummary } from "@/api/types";
import { formatCount, formatTtl } from "@/lib/format";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/stores/toast";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/spinner";
import { JSONView, RawJSON } from "@/components/results/json-view";

const TYPE_TONE: Record<
  string,
  "neutral" | "accent" | "success" | "danger" | "warning" | "info"
> = {
  string: "success",
  hash: "info",
  list: "warning",
  set: "accent",
  zset: "danger",
  stream: "info",
};

function KeyInspectorDialog({
  connection,
  redisKey,
  onClose,
}: {
  connection: Connection;
  redisKey: string;
  onClose: () => void;
}) {
  const [refreshNonce, setRefreshNonce] = useState(0);

  const detailQuery = useQuery({
    queryKey: ["redis-key", connection.id, redisKey, refreshNonce],
    queryFn: () => api.getRedisKey(connection.id, redisKey),
    retry: false,
  });

  const copyKey = async () => {
    if (await copyText(redisKey)) {
      toast.success("Key copied.");
    } else {
      toast.error("Could not copy the key.");
    }
  };

  const copyValue = async () => {
    if (!detailQuery.data) return;
    const value = detailQuery.data.value;
    const copied = await copyText(
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    );
    if (copied) {
      toast.success("Value copied.");
    } else {
      toast.error("Could not copy the value.");
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Key inspector"
      description={`Redis key on ${connection.name}`}
      width="lg"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={() => void copyKey()}>
            Copy key
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void copyValue()}
            disabled={!detailQuery.data}
          >
            Copy value
          </Button>
          <div className="flex-1" />
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
            onClick={() => setRefreshNonce((nonce) => nonce + 1)}
            loading={detailQuery.isFetching}
          >
            Refresh
          </Button>
        </>
      }
    >
      <div className="space-y-3">
          <div className="rounded-md border border-line bg-raised px-3 py-2">
            <p className="break-all font-mono text-xs text-fg" translate="no">
              {redisKey}
            </p>
            {detailQuery.data ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-faint">
                <Badge tone={TYPE_TONE[detailQuery.data.type] ?? "neutral"}>
                  {detailQuery.data.type}
                </Badge>
                <span>TTL {formatTtl(detailQuery.data.ttl)}</span>
                <span aria-hidden="true">·</span>
                <span>{formatCount(detailQuery.data.length)} items</span>
                {detailQuery.data.truncated ? (
                  <Badge tone="warning">Preview truncated</Badge>
                ) : null}
              </div>
            ) : null}
          </div>

          {detailQuery.isLoading ? (
            <LoadingBlock label="Loading key…" />
          ) : detailQuery.isError ? (
            <EmptyState
              compact
              title="Could not load key"
              description={errorMessage(detailQuery.error)}
              action={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setRefreshNonce((nonce) => nonce + 1)}
                >
                  Retry
                </Button>
              }
            />
          ) : detailQuery.data ? (
            <div className="h-[46vh] min-h-[220px] overflow-hidden rounded-md border border-line bg-[var(--editor-bg)]">
              {typeof detailQuery.data.value === "string" ? (
                <RawJSON value={detailQuery.data.value} />
              ) : detailQuery.data.value === null ||
                detailQuery.data.value === undefined ? (
                <p className="px-3 py-6 text-center text-xs text-faint">
                  No preview is available for this key type.
                </p>
              ) : (
                <JSONView value={detailQuery.data.value} initialDepth={3} />
              )}
            </div>
          ) : null}
      </div>
    </Dialog>
  );
}

export function RedisKeyspace({ connection }: { connection: Connection }) {
  const [pattern, setPattern] = useState("*");
  const [debouncedPattern, setDebouncedPattern] = useState("*");
  const [keys, setKeys] = useState<RedisKeySummary[]>([]);
  const [cursor, setCursor] = useState("0");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [inspectorKey, setInspectorKey] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedPattern(pattern.trim() || "*"), 250);
    return () => clearTimeout(timer);
  }, [pattern]);

  useEffect(() => {
    const current = ++requestId.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reflects an in-flight scan
    setLoading(true);
    setLoadingMore(false);
    setError(null);

    api
      .listRedisKeys(connection.id, { pattern: debouncedPattern, count: 100 })
      .then((response) => {
        if (requestId.current !== current) return;
        setKeys(response.keys);
        setCursor(response.cursor);
      })
      .catch((scanError: unknown) => {
        if (requestId.current !== current) return;
        setError(errorMessage(scanError));
        setKeys([]);
        setCursor("0");
      })
      .finally(() => {
        if (requestId.current === current) {
          setLoading(false);
        }
      });
  }, [connection.id, debouncedPattern, refreshNonce]);

  const loadMore = async () => {
    if (cursor === "0" || loadingMore) {
      return;
    }

    // A new pattern starts a new scan and bumps requestId; a page that arrives
    // afterwards belongs to the old scan and must not be merged into it.
    const scanId = requestId.current;
    setLoadingMore(true);
    try {
      const response = await api.listRedisKeys(connection.id, {
        pattern: debouncedPattern,
        cursor,
        count: 100,
      });
      if (requestId.current !== scanId) {
        return;
      }
      setKeys((current) => {
        const merged = new Map(current.map((key) => [key.key, key]));
        for (const key of response.keys) {
          merged.set(key.key, key);
        }
        return [...merged.values()];
      });
      setCursor(response.cursor);
    } catch (scanError) {
      if (requestId.current === scanId) {
        toast.error(errorMessage(scanError));
      }
    } finally {
      // A stale page must not leave the spinner stuck; the new scan owns the
      // loading state and does not use loadingMore.
      setLoadingMore(false);
    }
  };

  const hasKeys = keys.length > 0;
  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const key of keys) {
      counts.set(key.type, (counts.get(key.type) ?? 0) + 1);
    }
    return counts;
  }, [keys]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 px-2 pb-1.5">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-faint"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Key pattern"
            placeholder="Key pattern, e.g. user:*"
            value={pattern}
            onChange={(event) => setPattern(event.target.value)}
            spellCheck={false}
            className="h-7 w-full rounded-[5px] border border-line bg-surface pl-7 pr-7 font-mono text-xs text-fg placeholder:font-sans placeholder:text-placeholder hover:border-line-strong focus:border-[var(--accent-line)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
          />
          {pattern !== "*" ? (
            <button
              type="button"
              aria-label="Reset key pattern"
              onClick={() => setPattern("*")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-fg"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <IconButton
          label="Refresh keys"
          size="xs"
          onClick={() => setRefreshNonce((nonce) => nonce + 1)}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>

      {loading ? (
        <div className="space-y-1 px-2 py-1" aria-label="Loading keys">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <div key={index} className="h-6 animate-pulse rounded bg-raised" />
          ))}
        </div>
      ) : error ? (
        <EmptyState
          compact
          title="Could not scan keys"
          description={error}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setRefreshNonce((nonce) => nonce + 1)}
            >
              Retry
            </Button>
          }
        />
      ) : !hasKeys ? (
        <EmptyState
          compact
          icon={<KeyRound className="size-4" aria-hidden="true" />}
          title="No keys found"
          description={`No keys match “${debouncedPattern}”. Try a broader pattern.`}
        />
      ) : (
        <>
          <ul className="scroll-thin min-h-0 flex-1 overflow-y-auto px-1 pb-1">
            {keys.map((key) => (
              <li key={key.key} style={{ contentVisibility: "auto", containIntrinsicSize: "28px" }}>
                <button
                  type="button"
                  onClick={() => setInspectorKey(key.key)}
                  className="flex h-7 w-full items-center gap-2 rounded px-1.5 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
                >
                  <Badge tone={TYPE_TONE[key.type] ?? "neutral"} className="w-[42px] justify-center">
                    {key.type}
                  </Badge>
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-xs text-fg"
                    translate="no"
                  >
                    {key.key}
                  </span>
                  <span className="shrink-0 font-mono text-2xs text-faint">
                    {formatTtl(key.ttl)}
                  </span>
                </button>
              </li>
            ))}
          </ul>

          <div className="flex items-center justify-between gap-2 border-t border-line px-2 py-1.5">
            <span className="text-2xs text-faint">
              {formatCount(keys.length)} keys
              {typeCounts.size > 0 ? ` · ${typeCounts.size} types` : ""}
            </span>
            {cursor !== "0" ? (
              <Button
                size="xs"
                variant="secondary"
                loading={loadingMore}
                icon={loadingMore ? <Loader2 className="size-3 animate-spin" /> : undefined}
                onClick={() => void loadMore()}
              >
                Load more
              </Button>
            ) : (
              <span className="text-2xs text-faint">End of scan</span>
            )}
          </div>
        </>
      )}

      {inspectorKey ? (
        <KeyInspectorDialog
          key={inspectorKey}
          connection={connection}
          redisKey={inspectorKey}
          onClose={() => setInspectorKey(null)}
        />
      ) : null}
    </div>
  );
}
