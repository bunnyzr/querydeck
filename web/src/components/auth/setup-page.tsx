import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useSession } from "@/stores/session";
import { errorMessage } from "@/api/client";
import { AuthLayout } from "@/components/auth/auth-layout";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";

export function SetupPage() {
  const setup = useSession((state) => state.setup);
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    const errors: Record<string, string> = {};
    if (!displayName.trim()) {
      errors.displayName = "Enter your display name.";
    }
    if (!username.trim()) {
      errors.username = "Choose a username.";
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.displayName) displayNameRef.current?.focus();
      else usernameRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      await setup({
        username: username.trim(),
        displayName: displayName.trim(),
      });
      navigate("/", { replace: true });
    } catch (setupError) {
      setError(errorMessage(setupError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      <div className="mb-7">
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-fg">Set up QueryDeck</h1>
        <p className="mt-1.5 text-pretty text-[13px] leading-relaxed text-muted">
          Create the first administrator account. It starts without a password; you can set
          one in Settings after signing in. This page is only available before any account
          exists.
        </p>
      </div>

      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-xs leading-relaxed text-danger"
          >
            {error}
          </div>
        ) : null}

        <Field label="Display name" htmlFor="setup-name" error={fieldErrors.displayName}>
          <Input
            ref={displayNameRef}
            id="setup-name"
            name="name"
            autoComplete="name"
            autoFocus
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder="Ada Lovelace"
          />
        </Field>

        <Field
          label="Username"
          htmlFor="setup-username"
          error={fieldErrors.username}
          hint="Letters, numbers, dots, dashes and underscores."
        >
          <Input
            ref={usernameRef}
            id="setup-username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="admin"
          />
        </Field>

        <Button type="submit" variant="primary" className="w-full" loading={submitting}>
          Create administrator
        </Button>
      </form>
    </AuthLayout>
  );
}
