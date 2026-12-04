import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, ShieldCheck, UserMinus, UserPlus } from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { Connection, Grant } from "@/api/types";
import { formatDateTime, initials } from "@/lib/format";
import { toast } from "@/stores/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/input";
import { LoadingBlock } from "@/components/ui/spinner";
import { EmptyState } from "@/components/ui/empty-state";

interface GrantDialogProps {
  connection: Connection | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function GrantDialog({ connection, open, onOpenChange }: GrantDialogProps) {
  const queryClient = useQueryClient();
  const [selectedUserId, setSelectedUserId] = useState("");
  const [adding, setAdding] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<Grant | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const grantsQuery = useQuery({
    queryKey: ["grants", connection?.id],
    queryFn: () => api.listGrants(connection!.id),
    enabled: open && Boolean(connection),
  });

  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: async () => (await api.listUsers()).users,
    enabled: open,
  });

  const eligibleUsers = useMemo(() => {
    const users = usersQuery.data ?? [];
    const grants = grantsQuery.data;

    return users.filter((user) => {
      if (!user.active) return false;
      if (grants?.owner.id === user.id) return false;
      if (grants?.grants.some((grant) => grant.userId === user.id)) return false;
      return true;
    });
  }, [usersQuery.data, grantsQuery.data]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["grants", connection?.id] });
    await queryClient.invalidateQueries({ queryKey: ["connections"] });
  };

  const handleAdd = async () => {
    if (!connection || !selectedUserId) {
      return;
    }

    setAdding(true);
    setError(null);
    try {
      await api.addGrant(connection.id, selectedUserId);
      setSelectedUserId("");
      await refresh();
      toast.success("Access granted.");
    } catch (addError) {
      setError(errorMessage(addError));
    } finally {
      setAdding(false);
    }
  };

  const handleRevoke = async () => {
    if (!connection || !revokeTarget) {
      return;
    }

    setRevoking(true);
    try {
      await api.removeGrant(connection.id, revokeTarget.userId);
      await refresh();
      setRevokeTarget(null);
      toast.success("Access revoked.");
    } catch (revokeError) {
      setError(errorMessage(revokeError));
    } finally {
      setRevoking(false);
    }
  };

  if (!connection) {
    return null;
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title="Manage access"
        description={`Choose who can query ${connection.name}. Credentials stay on the server.`}
        width="md"
        footer={
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        }
      >
        {error ? (
          <div
            role="alert"
            className="mb-3 rounded-md border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-danger"
          >
            {error}
          </div>
        ) : null}

        {grantsQuery.isLoading ? (
          <LoadingBlock label="Loading access…" />
        ) : grantsQuery.isError ? (
          <EmptyState
            compact
            title="Could not load access"
            description={errorMessage(grantsQuery.error)}
            action={
              <Button size="sm" variant="secondary" onClick={() => void grantsQuery.refetch()}>
                Retry
              </Button>
            }
          />
        ) : grantsQuery.data ? (
          <div className="space-y-5">
            <section>
              <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-faint">
                Owner
              </h3>
              <div className="flex items-center gap-2.5 rounded-md border border-line bg-raised px-3 py-2">
                <span className="flex size-7 items-center justify-center rounded-md bg-[var(--accent-soft)] text-2xs font-semibold text-accent">
                  {initials(grantsQuery.data.owner.displayName)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-fg">
                    {grantsQuery.data.owner.displayName}
                  </p>
                  <p className="truncate text-2xs text-faint" translate="no">
                    @{grantsQuery.data.owner.username}
                  </p>
                </div>
                <Badge tone="accent">
                  <ShieldCheck className="size-3" aria-hidden="true" />
                  Full access
                </Badge>
              </div>
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-medium uppercase tracking-[0.08em] text-faint">
                  Shared with
                </h3>
                <span className="text-xs text-faint">
                  {grantsQuery.data.grants.length}{" "}
                  {grantsQuery.data.grants.length === 1 ? "user" : "users"}
                </span>
              </div>

              {grantsQuery.data.grants.length === 0 ? (
                <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-xs text-faint">
                  This connection hasn’t been shared yet.
                </p>
              ) : (
                <ul className="divide-y divide-line rounded-md border border-line">
                  {grantsQuery.data.grants.map((grant) => (
                    <li key={grant.userId} className="flex items-center gap-2.5 px-3 py-2">
                      <span className="flex size-6 items-center justify-center rounded bg-raised text-2xs font-medium text-muted">
                        {initials(grant.displayName)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs text-fg">{grant.displayName}</p>
                        <p className="truncate text-2xs text-faint">
                          <span translate="no">@{grant.username}</span>
                          {" · "}
                          {grant.grantedByName ? `by ${grant.grantedByName} · ` : ""}
                          {formatDateTime(grant.createdAt)}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-muted hover:text-danger"
                        icon={<UserMinus className="size-3" aria-hidden="true" />}
                        onClick={() => setRevokeTarget(grant)}
                      >
                        Revoke
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-md border border-line bg-raised p-3">
              <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-faint">
                Grant access
              </h3>
              {usersQuery.isLoading ? (
                <p className="text-xs text-faint">Loading users…</p>
              ) : usersQuery.isError ? (
                <div className="flex items-center gap-2 text-xs text-danger">
                  <span className="min-w-0 flex-1">
                    Could not load users: {errorMessage(usersQuery.error)}
                  </span>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => void usersQuery.refetch()}
                  >
                    Retry
                  </Button>
                </div>
              ) : eligibleUsers.length === 0 ? (
                <p className="text-xs text-faint">
                  Every active user already has access to this connection.
                </p>
              ) : (
                <div className="flex items-center gap-2">
                  <Select
                    aria-label="User to grant access"
                    className="h-7 text-xs"
                    value={selectedUserId}
                    onChange={(event) => setSelectedUserId(event.target.value)}
                  >
                    <option value="">Choose a user…</option>
                    {eligibleUsers.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.displayName} (@{user.username})
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={adding ? <Loader2 className="size-3.5 animate-spin" /> : <UserPlus className="size-3.5" aria-hidden="true" />}
                    disabled={!selectedUserId || adding}
                    onClick={() => void handleAdd()}
                  >
                    Grant
                  </Button>
                </div>
              )}
              <p className="mt-2 text-xs leading-relaxed text-faint">
                Shared users can run queries and browse the schema. They can’t edit the
                connection, view its credentials, or change access.
              </p>
            </section>
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(next) => {
          if (!next) setRevokeTarget(null);
        }}
        title="Revoke access?"
        description={
          revokeTarget ? (
            <>
              <strong className="font-medium text-fg">{revokeTarget.displayName}</strong> will
              lose access to this connection immediately.
            </>
          ) : (
            "Access will be revoked."
          )
        }
        confirmLabel="Revoke access"
        loading={revoking}
        onConfirm={() => void handleRevoke()}
      />
    </>
  );
}
