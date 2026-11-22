import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Eye, EyeOff } from "lucide-react";
import { useSession } from "@/stores/session";
import { errorMessage } from "@/api/client";
import { AuthLayout } from "@/components/auth/auth-layout";
import { Button, IconButton } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";

export function LoginPage() {
  const login = useSession((state) => state.login);
  const navigate = useNavigate();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!username.trim()) {
      setError("Enter your username.");
      usernameRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      await login(username.trim(), password);
      navigate("/", { replace: true });
    } catch (loginError) {
      setError(errorMessage(loginError));
      passwordRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      <div className="mb-7">
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-fg">Sign in to QueryDeck</h1>
        <p className="mt-1.5 text-pretty text-[13px] leading-relaxed text-muted">
          Sign in with your account, or create one in a few seconds.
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

        <Field label="Username" htmlFor="login-username">
          <Input
            ref={usernameRef}
            id="login-username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="admin"
          />
        </Field>

        <Field
          label="Password"
          htmlFor="login-password"
          hint="Leave this blank if the account has no password."
        >
          <div className="relative">
            <Input
              ref={passwordRef}
              id="login-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              className="pr-9"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Your password"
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

        <Button type="submit" variant="primary" className="w-full" loading={submitting}>
          Sign in
        </Button>
      </form>

      <p className="mt-6 text-center text-[11px] leading-relaxed text-faint">
        Don’t have an account?{" "}
        <Link
          to="/register"
          className="text-accent underline decoration-[var(--accent-line)] underline-offset-2 hover:text-accent-hover"
        >
          Create one
        </Link>
      </p>
    </AuthLayout>
  );
}
