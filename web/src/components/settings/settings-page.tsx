import { useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Moon, Sun } from "lucide-react";
import { api, errorMessage } from "@/api/client";
import { useSession } from "@/stores/session";
import { useUI } from "@/stores/ui";
import { toast } from "@/stores/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-4 border-b border-line py-6 first:pt-0 md:grid-cols-[220px_1fr] md:gap-8">
      <div>
        <h2 className="text-[13px] font-medium text-fg">{title}</h2>
        <p className="mt-1 text-pretty text-[11px] leading-relaxed text-muted">
          {description}
        </p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

export function SettingsPage() {
  const user = useSession((state) => state.user)!;
  const updateSessionUser = useSession((state) => state.updateUser);
  const theme = useUI((state) => state.theme);
  const setTheme = useUI((state) => state.setTheme);

  const [displayName, setDisplayName] = useState(user.displayName);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const metaQuery = useQuery({
    queryKey: ["meta"],
    queryFn: api.getMeta,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();

    if (!displayName.trim()) {
      setProfileError("Display name is required.");
      return;
    }

    setSavingProfile(true);
    setProfileError(null);
    try {
      const response = await api.updateProfile({ displayName: displayName.trim() });
      updateSessionUser(response.user);
      toast.success("Profile updated.");
    } catch (profileSaveError) {
      setProfileError(errorMessage(profileSaveError));
    } finally {
      setSavingProfile(false);
    }
  };

  const savePassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordError(null);

    if (user.hasPassword && !currentPassword) {
      setPasswordError("Enter your current password.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New passwords do not match.");
      return;
    }

    setSavingPassword(true);
    try {
      await api.changePassword({
        currentPassword: user.hasPassword ? currentPassword : "",
        newPassword,
      });
      updateSessionUser({ ...user, hasPassword: true });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success(
        user.hasPassword
          ? "Password changed. Other sessions were signed out."
          : "Password set. You can now use it to sign in.",
      );
    } catch (passwordSaveError) {
      setPasswordError(errorMessage(passwordSaveError));
    } finally {
      setSavingPassword(false);
    }
  };

  const removePassword = async () => {
    setPasswordError(null);
    if (!currentPassword) {
      setConfirmRemove(false);
      setPasswordError("Enter your current password to remove it.");
      return;
    }

    setSavingPassword(true);
    try {
      await api.changePassword({ currentPassword, newPassword: "" });
      updateSessionUser({ ...user, hasPassword: false });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setConfirmRemove(false);
      toast.success("Password removed. Sign in with your username from now on.");
    } catch (passwordSaveError) {
      setConfirmRemove(false);
      setPasswordError(errorMessage(passwordSaveError));
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <PageHeader
        title="Settings"
        description="Manage your account, security, and workspace appearance."
      />
      <div className="mx-auto max-w-[860px] px-6 pb-12 pt-6">
        <Section
          title="Profile"
          description="Your display name is shown to administrators and alongside connections you share."
        >
          <form onSubmit={(event) => void saveProfile(event)} className="max-w-[420px] space-y-3">
            {profileError ? (
              <div
                role="alert"
                className="rounded-md border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-danger"
              >
                {profileError}
              </div>
            ) : null}

            <Field label="Username" htmlFor="settings-username" hint="Usernames can't be changed.">
              <Input
                id="settings-username"
                value={`@${user.username}`}
                readOnly
                disabled
                className="font-mono"
              />
            </Field>

            <Field label="Display name" htmlFor="settings-name">
              <Input
                id="settings-name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                autoComplete="name"
              />
            </Field>

            <div className="flex items-center justify-between">
              <Badge tone={user.role === "admin" ? "accent" : "neutral"}>
                {user.role === "admin" ? "Administrator" : "User"}
              </Badge>
              <Button type="submit" variant="primary" size="sm" loading={savingProfile}>
                Save profile
              </Button>
            </div>
          </form>
        </Section>

        <Section
          title="Password"
          description={
            user.hasPassword
              ? "Changing or removing your password signs out every other active session."
              : "This account currently signs in without a password. Set one whenever you want."
          }
        >
          <form onSubmit={(event) => void savePassword(event)} className="max-w-[420px] space-y-3">
            {passwordError ? (
              <div
                role="alert"
                className="rounded-md border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-danger"
              >
                {passwordError}
              </div>
            ) : null}

            {user.hasPassword ? (
              <Field label="Current password" htmlFor="settings-current-password">
                <Input
                  id="settings-current-password"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
              </Field>
            ) : null}

            <Field
              label={user.hasPassword ? "New password" : "Password"}
              htmlFor="settings-new-password"
              hint="At least 8 characters."
            >
              <Input
                id="settings-new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
              />
            </Field>

            <Field label="Confirm password" htmlFor="settings-confirm-password">
              <Input
                id="settings-confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            </Field>

            <div className="flex items-center justify-between gap-2">
              {user.hasPassword ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-danger hover:bg-[var(--danger-soft)]"
                  disabled={savingPassword}
                  onClick={() => {
                    setPasswordError(null);
                    if (!currentPassword) {
                      setPasswordError("Enter your current password to remove it.");
                      return;
                    }
                    setConfirmRemove(true);
                  }}
                >
                  Remove password
                </Button>
              ) : (
                <span />
              )}
              <Button type="submit" variant="primary" size="sm" loading={savingPassword}>
                {user.hasPassword ? "Change password" : "Set password"}
              </Button>
            </div>
          </form>
        </Section>

        <Section
          title="Appearance"
          description="Theme selection is stored in this browser."
        >
          <div className="flex gap-2">
            <button
              type="button"
              aria-pressed={theme === "dark"}
              onClick={() => setTheme("dark")}
              className={`flex w-[132px] items-center gap-2 rounded-md border px-3 py-2.5 text-left text-xs transition-colors duration-100 ${
                theme === "dark"
                  ? "border-[var(--accent-line)] bg-[var(--accent-soft)] text-fg"
                  : "border-line text-muted hover:bg-hover hover:text-fg"
              }`}
            >
              <Moon className="size-4" aria-hidden="true" />
              <span>
                <span className="block font-medium">Dark</span>
                <span className="text-[10px] text-faint">Graphite editor</span>
              </span>
            </button>
            <button
              type="button"
              aria-pressed={theme === "light"}
              onClick={() => setTheme("light")}
              className={`flex w-[132px] items-center gap-2 rounded-md border px-3 py-2.5 text-left text-xs transition-colors duration-100 ${
                theme === "light"
                  ? "border-[var(--accent-line)] bg-[var(--accent-soft)] text-fg"
                  : "border-line text-muted hover:bg-hover hover:text-fg"
              }`}
            >
              <Sun className="size-4" aria-hidden="true" />
              <span>
                <span className="block font-medium">Light</span>
                <span className="text-[10px] text-faint">Soft white</span>
              </span>
            </button>
          </div>
        </Section>

        <Section
          title="About"
          description="Version information and project resources."
        >
          <dl className="max-w-[420px] space-y-2 text-xs">
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <dt className="text-muted">Version</dt>
              <dd className="font-mono text-[11px] text-fg">
                {metaQuery.data?.version ?? "unknown"}
              </dd>
            </div>
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <dt className="text-muted">License</dt>
              <dd>
                <a
                  href="https://github.com/bunnyzr/querydeck/blob/main/LICENSE"
                  target="_blank"
                  rel="noreferrer"
                  className="text-accent underline decoration-[var(--accent-line)] underline-offset-2 hover:text-accent-hover"
                >
                  MIT License
                </a>
              </dd>
            </div>
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <dt className="text-muted">Source code</dt>
              <dd>
                <a
                  href="https://github.com/bunnyzr/querydeck"
                  target="_blank"
                  rel="noreferrer"
                  className="text-accent underline decoration-[var(--accent-line)] underline-offset-2 hover:text-accent-hover"
                >
                  github.com/bunnyzr/querydeck
                </a>
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-muted">Deployment</dt>
              <dd className="text-fg">Self-hosted single binary</dd>
            </div>
          </dl>
          <p className="mt-4 max-w-[460px] text-[10.5px] leading-relaxed text-faint">
            QueryDeck stores platform metadata in a local SQLite database. Connection
            credentials are encrypted at rest and never leave the server.
          </p>
        </Section>
      </div>

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove password?"
        description={
          <>
            You will sign in with only your username until you set a password again. Every
            other active session will be signed out.
          </>
        }
        confirmLabel="Remove password"
        loading={savingPassword}
        onConfirm={() => void removePassword()}
      />
    </div>
  );
}
