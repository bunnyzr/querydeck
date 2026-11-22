import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  KeyRound,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  UserCheck,
  UserX,
} from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { AdminUser, Role, User } from "@/api/types";
import { useSession } from "@/stores/session";
import { formatDateTime, formatRelativeTime, initials } from "@/lib/format";
import { toast } from "@/stores/toast";
import { Badge, StatusDot } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { EmptyState } from "@/components/ui/empty-state";
import { Checkbox, Field, Input, Select } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { LoadingBlock } from "@/components/ui/spinner";
import { AdminTabs } from "@/components/admin/admin-tabs";

type UserDialogState = { mode: "create" } | { mode: "edit"; user: AdminUser };

function UserDialog({
  state,
  currentUser,
  onClose,
}: {
  state: UserDialogState;
  currentUser: User;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const updateSessionUser = useSession((store) => store.updateUser);
  const isEditing = state.mode === "edit";
  const editingSelf = isEditing && state.user.id === currentUser.id;
  const [username, setUsername] = useState(isEditing ? state.user.username : "");
  const [displayName, setDisplayName] = useState(
    isEditing ? state.user.displayName : "",
  );
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>(isEditing ? state.user.role : "user");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);


  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();

    const errors: Record<string, string> = {};
    if (!displayName.trim()) errors.displayName = "Display name is required.";
    if (!isEditing) {
      if (!username.trim()) errors.username = "Username is required.";
      if (password.length < 8) errors.password = "Password must be at least 8 characters.";
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      if (state.mode === "edit") {
        const response = await api.updateUser(state.user.id, {
          displayName: displayName.trim(),
          ...(editingSelf ? {} : { role }),
        });
        if (state.user.id === currentUser.id) {
          updateSessionUser(response.user);
        }
        toast.success("User updated.");
      } else {
        await api.createUser({
          username: username.trim(),
          displayName: displayName.trim(),
          password,
          role,
        });
        toast.success("User created.");
      }

      await queryClient.invalidateQueries({ queryKey: ["users"] });
      onClose();
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={isEditing ? "Edit user" : "New user"}
      description={
        isEditing
          ? "Update this account's profile or role."
          : "Create an account and share the initial password securely."
      }
      width="md"
      dismissible={!saving}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="user-form"
            variant="primary"
            size="sm"
            loading={saving}
          >
            {isEditing ? "Save user" : "Create user"}
          </Button>
        </>
      }
    >
      <form id="user-form" onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-danger"
          >
            {error}
          </div>
        ) : null}

        {!isEditing ? (
          <Field label="Username" htmlFor="user-username" error={fieldErrors.username}>
            <Input
              id="user-username"
              name="username"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="ada"
            />
          </Field>
        ) : (
          <div className="rounded-md border border-line bg-raised px-3 py-2">
            <p className="text-[10px] uppercase tracking-[0.08em] text-faint">Username</p>
            <p className="font-mono text-xs text-fg" translate="no">
              @{username}
            </p>
          </div>
        )}

        <Field label="Display name" htmlFor="user-name" error={fieldErrors.displayName}>
          <Input
            id="user-name"
            name="displayName"
            autoComplete="off"
            autoFocus={isEditing}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder="Ada Lovelace"
          />
        </Field>

        {!isEditing ? (
          <Field
            label="Initial password"
            htmlFor="user-password"
            error={fieldErrors.password}
            hint="At least 8 characters. The user can change it in Settings."
          >
            <Input
              id="user-password"
              name="new-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Temporary password"
            />
          </Field>
        ) : null}

        <Field
          label="Role"
          htmlFor="user-role"
          hint={
            editingSelf
              ? "You can’t change your own role."
              : "Administrators can manage users, connections, and access grants."
          }
        >
          <Select
            id="user-role"
            value={role}
            disabled={editingSelf}
            onChange={(event) => setRole(event.target.value as Role)}
          >
            <option value="user">User</option>
            <option value="admin">Administrator</option>
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}

function ResetPasswordDialog({
  user,
  onClose,
}: {
  user: AdminUser;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const canClear = user.role !== "admin";

  const handleSubmit = async () => {
    if (!clearPassword && password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await api.resetUserPassword(user.id, clearPassword ? "" : password);
      await queryClient.invalidateQueries({ queryKey: ["users"] });
      toast.success(
        clearPassword
          ? "Password cleared. The user can sign in with only their username."
          : "Password reset. The user's sessions were signed out.",
      );
      onClose();
    } catch (resetError) {
      setError(errorMessage(resetError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Reset password"
      description={
        clearPassword
          ? `Remove the password from @${user.username}.`
          : `Set a new password for @${user.username}.`
      }
      width="sm"
      dismissible={!saving}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={saving}
            onClick={() => void handleSubmit()}
          >
            {clearPassword ? "Clear password" : "Reset password"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-danger"
          >
            {error}
          </div>
        ) : null}
        {canClear ? (
          <Checkbox
            label="Clear the password so this user signs in with only their username"
            checked={clearPassword}
            onChange={(event) => setClearPassword(event.target.checked)}
          />
        ) : null}
        {!clearPassword ? (
          <Field
            label="New password"
            htmlFor="reset-password"
            hint="All of this user's sessions will be signed out."
          >
            <Input
              id="reset-password"
              type="password"
              autoComplete="new-password"
              autoFocus
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
        ) : (
          <p className="text-[11px] leading-relaxed text-faint">
            The user can set a new password from Account settings after signing in.
          </p>
        )}
      </div>
    </Dialog>
  );
}

export function AdminUsers() {
  const currentUser = useSession((state) => state.user)!;
  const queryClient = useQueryClient();
  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: async () => (await api.listUsers()).users,
  });

  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | Role>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "disabled">("all");
  const [dialog, setDialog] = useState<UserDialogState | null>(null);
  const [resetUser, setResetUser] = useState<AdminUser | null>(null);
  const [statusTarget, setStatusTarget] = useState<AdminUser | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [deleting, setDeleting] = useState(false);

  const users = usersQuery.data ?? [];
  const filtered = users.filter((user) => {
    if (roleFilter !== "all" && user.role !== roleFilter) return false;
    if (statusFilter === "active" && !user.active) return false;
    if (statusFilter === "disabled" && user.active) return false;
    if (search.trim()) {
      const needle = search.trim().toLowerCase();
      if (
        !user.username.toLowerCase().includes(needle) &&
        !user.displayName.toLowerCase().includes(needle)
      ) {
        return false;
      }
    }
    return true;
  });

  const setActive = async (user: AdminUser, active: boolean) => {
    setUpdatingStatus(true);
    try {
      await api.updateUser(user.id, { active });
      await queryClient.invalidateQueries({ queryKey: ["users"] });
      toast.success(active ? "User enabled." : "User disabled and signed out.");
      setStatusTarget(null);
    } catch (statusError) {
      toast.error(errorMessage(statusError));
    } finally {
      setUpdatingStatus(false);
    }
  };

  const deleteUser = async () => {
    if (!deleteTarget) {
      return;
    }

    setDeleting(true);
    try {
      await api.deleteUser(deleteTarget.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["users"] }),
        queryClient.invalidateQueries({ queryKey: ["connections"] }),
      ]);
      toast.success("User deleted. Their connections were transferred to you.");
      setDeleteTarget(null);
    } catch (deleteError) {
      toast.error(errorMessage(deleteError));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <AdminTabs />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <PageHeader
          title="Users"
          description="Control who can sign in and who can administer this QueryDeck instance. Accounts can also self-register from the sign-in page."
          actions={
            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="size-3.5" aria-hidden="true" />}
              onClick={() => setDialog({ mode: "create" })}
            >
              New user
            </Button>
          }
        />

        <div className="px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint"
                aria-hidden="true"
              />
              <Input
                type="search"
                aria-label="Search users"
                placeholder="Search by name or username…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Select
              aria-label="Filter by role"
              value={roleFilter}
              onChange={(event) => setRoleFilter(event.target.value as "all" | Role)}
              className="h-8 w-[130px] text-xs"
            >
              <option value="all">All roles</option>
              <option value="admin">Administrators</option>
              <option value="user">Users</option>
            </Select>
            <Select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as "all" | "active" | "disabled")
              }
              className="h-8 w-[130px] text-xs"
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </Select>
            <span className="ml-auto text-[11px] text-faint">
              {filtered.length} of {users.length}
            </span>
          </div>

          <div className="mt-3 overflow-x-auto rounded-md border border-line">
            {usersQuery.isLoading ? (
              <LoadingBlock label="Loading users…" />
            ) : usersQuery.isError ? (
              <EmptyState
                compact
                title="Could not load users"
                description={errorMessage(usersQuery.error)}
                action={
                  <Button size="sm" variant="secondary" onClick={() => void usersQuery.refetch()}>
                    Retry
                  </Button>
                }
              />
            ) : filtered.length === 0 ? (
              <EmptyState
                compact
                title={users.length === 0 ? "No users yet" : "No users match"}
                description={
                  users.length === 0
                    ? "Create the first account to let someone else sign in."
                    : "Adjust the filters to see more accounts."
                }
              />
            ) : (
              <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-line bg-raised text-[10px] uppercase tracking-[0.06em] text-faint">
                    <th scope="col" className="px-3 py-2 font-medium">User</th>
                    <th scope="col" className="px-3 py-2 font-medium">Role</th>
                    <th scope="col" className="px-3 py-2 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Connections</th>
                    <th scope="col" className="px-3 py-2 font-medium">Last active</th>
                    <th scope="col" className="px-3 py-2 font-medium">Created</th>
                    <th scope="col" className="w-10 px-2 py-2"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filtered.map((user) => {
                    const self = user.id === currentUser.id;
                    return (
                      <tr key={user.id} className="hover:bg-hover">
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2.5">
                            <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-line bg-raised text-[10px] font-semibold text-muted">
                              {initials(user.displayName)}
                            </span>
                            <div className="min-w-0">
                              <p className="flex items-center gap-1.5 truncate font-medium text-fg">
                                {user.displayName}
                                {self ? (
                                  <span className="text-[9.5px] font-normal text-faint">(you)</span>
                                ) : null}
                              </p>
                              <p className="truncate text-[10px] text-faint" translate="no">
                                @{user.username}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge tone={user.role === "admin" ? "accent" : "neutral"}>
                              {user.role === "admin" ? "Admin" : "User"}
                            </Badge>
                            {!user.hasPassword ? (
                              <Badge tone="warning">No password</Badge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-1.5 text-[11px] text-muted">
                            <StatusDot tone={user.active ? "success" : "muted"} />
                            {user.active ? "Active" : "Disabled"}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right text-[11px] tabular text-muted">
                          {user.connectionCount}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-muted">
                          {user.lastActiveAt ? (
                            <span title={formatDateTime(user.lastActiveAt)}>
                              {formatRelativeTime(user.lastActiveAt)}
                            </span>
                          ) : (
                            <span className="text-faint">Never</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-muted">
                          {formatDateTime(user.createdAt)}
                        </td>
                        <td className="px-2 py-2">
                          <Dropdown>
                            <DropdownTrigger asChild>
                              <IconButton label={`Actions for ${user.displayName}`} size="xs">
                                <MoreHorizontal className="size-3.5" aria-hidden="true" />
                              </IconButton>
                            </DropdownTrigger>
                            <DropdownContent align="end" className="w-48">
                              <DropdownItem
                                icon={<Pencil className="size-3.5" aria-hidden="true" />}
                                onSelect={() => setDialog({ mode: "edit", user })}
                              >
                                Edit user
                              </DropdownItem>
                              {!self ? (
                                <DropdownItem
                                  icon={<KeyRound className="size-3.5" aria-hidden="true" />}
                                  onSelect={() => setResetUser(user)}
                                >
                                  Reset password
                                </DropdownItem>
                              ) : null}
                              {!self ? (
                                <>
                                  <DropdownSeparator />
                                  {user.active ? (
                                    <DropdownItem
                                      destructive
                                      icon={<UserX className="size-3.5" aria-hidden="true" />}
                                      onSelect={() => setStatusTarget(user)}
                                    >
                                      Disable account
                                    </DropdownItem>
                                  ) : (
                                    <DropdownItem
                                      icon={<UserCheck className="size-3.5" aria-hidden="true" />}
                                      onSelect={() => void setActive(user, true)}
                                    >
                                      Enable account
                                    </DropdownItem>
                                  )}
                                  <DropdownSeparator />
                                  <DropdownItem
                                    destructive
                                    icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                                    onSelect={() => setDeleteTarget(user)}
                                  >
                                    Delete user
                                  </DropdownItem>
                                </>
                              ) : null}
                            </DropdownContent>
                          </Dropdown>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <p className="mt-3 text-[10.5px] leading-relaxed text-faint">
            Disabling an account signs out every active session immediately. Deleting a user
            removes their sessions and history and transfers their connections to you. The
            last active administrator cannot be disabled, demoted, or deleted.
          </p>
        </div>
      </div>

      {dialog ? (
        <UserDialog
          key={dialog.mode === "edit" ? dialog.user.id : "new"}
          state={dialog}
          currentUser={currentUser}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {resetUser ? (
        <ResetPasswordDialog
          key={resetUser.id}
          user={resetUser}
          onClose={() => setResetUser(null)}
        />
      ) : null}
      <ConfirmDialog
        open={Boolean(statusTarget)}
        onOpenChange={(open) => {
          if (!open) setStatusTarget(null);
        }}
        title="Disable account?"
        description={
          statusTarget ? (
            <>
              <strong className="font-medium text-fg">{statusTarget.displayName}</strong> will
              be signed out and can no longer sign in. Their connections and grants remain in
              place.
            </>
          ) : (
            "The account will be disabled."
          )
        }
        confirmLabel="Disable account"
        loading={updatingStatus}
        onConfirm={() => {
          if (statusTarget) {
            void setActive(statusTarget, false);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete user?"
        description={
          deleteTarget ? (
            <>
              <strong className="font-medium text-fg">{deleteTarget.displayName}</strong> will
              be deleted and signed out. Their sessions and query history are removed, and
              connections they own are transferred to you. This cannot be undone.
            </>
          ) : (
            "The account will be deleted."
          )
        }
        confirmLabel="Delete user"
        loading={deleting}
        onConfirm={() => void deleteUser()}
      />
    </div>
  );
}
