import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Eye, EyeOff } from "lucide-react";
import { useSession } from "@/stores/session";
import { errorMessage } from "@/api/client";
import { AuthLayout } from "@/components/auth/auth-layout";
import { Button, IconButton } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";

export function RegisterPage() {
  const register = useSession((state) => state.register);
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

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
    if (password.length < 8) {
      errors.password = "Password must be at least 8 characters.";
    }
    if (password !== confirmPassword) {
      errors.confirmPassword = "Passwords do not match.";
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.displayName) displayNameRef.current?.focus();
      else if (errors.username) usernameRef.current?.focus();
      else if (errors.password) passwordRef.current?.focus();
      else confirmRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      await register({
        username: username.trim(),
        displayName: displayName.trim(),
        password,
      });
      navigate("/", { replace: true });
    } catch (registerError) {
      setError(errorMessage(registerError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      <div className="mb-7">
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-fg">Create an account</h1>
        <p className="mt-1.5 text-pretty text-[13px] leading-relaxed text-muted">
          New accounts are regular users. You can create your own connections and share
          them from the workspace.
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

        <Field label="Display name" htmlFor="register-name" error={fieldErrors.displayName}>
          <Input
            ref={displayNameRef}
            id="register-name"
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
          htmlFor="register-username"
          error={fieldErrors.username}
          hint="Letters, numbers, dots, dashes and underscores."
        >
          <Input
            ref={usernameRef}
            id="register-username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="ada"
          />
        </Field>

        <Field label="Password" htmlFor="register-password" error={fieldErrors.password}>
          <div className="relative">
            <Input
              ref={passwordRef}
              id="register-password"
              name="new-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              className="pr-9"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 8 characters"
            />
            <div className="absolute right-1 top-1/2 -translate-y-1/2">
              <IconButton
                label={showPassword ? "Hide password" : "Show password"}
                size="xs"
                type="button"
                onClick={() => setShowPassword((current) => !current)}
              >
                {showPassword ? (
                  <EyeOff className="size-3.5" aria-hidden="true" />
                ) : (
                  <Eye className="size-3.5" aria-hidden="true" />
                )}
              </IconButton>
            </div>
          </div>
        </Field>

        <Field
          label="Confirm password"
          htmlFor="register-confirm"
          error={fieldErrors.confirmPassword}
        >
          <Input
            ref={confirmRef}
            id="register-confirm"
            name="confirm-password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            placeholder="Repeat your password"
          />
        </Field>

        <Button type="submit" variant="primary" className="w-full" loading={submitting}>
          Create account
        </Button>
      </form>

      <p className="mt-6 text-center text-[11px] leading-relaxed text-faint">
        Already have an account?{" "}
        <Link
          to="/login"
          className="text-accent underline decoration-[var(--accent-line)] underline-offset-2 hover:text-accent-hover"
        >
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
