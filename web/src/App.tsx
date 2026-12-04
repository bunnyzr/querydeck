import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import { Navigate, Outlet, Route, Routes } from "react-router-dom";
import { useSession } from "@/stores/session";
import { useWorkspace } from "@/stores/workspace";
import { useUI } from "@/stores/ui";
import { queryClient } from "@/lib/query-client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import { Spinner } from "@/components/ui/spinner";
import { LogoMark } from "@/components/common/logo";
import { AppLayout } from "@/components/layout/app-layout";
import { LoginPage } from "@/components/auth/login-page";
import { RegisterPage } from "@/components/auth/register-page";
import { SetupPage } from "@/components/auth/setup-page";
import { Workspace } from "@/components/workspace/workspace";

const AdminUsers = lazy(() =>
  import("@/components/admin/admin-users").then((module) => ({
    default: module.AdminUsers,
  })),
);
const AdminConnections = lazy(() =>
  import("@/components/admin/admin-connections").then((module) => ({
    default: module.AdminConnections,
  })),
);
const AdminAudit = lazy(() =>
  import("@/components/admin/admin-audit").then((module) => ({
    default: module.AdminAudit,
  })),
);
const SettingsPage = lazy(() =>
  import("@/components/settings/settings-page").then((module) => ({
    default: module.SettingsPage,
  })),
);

function Protected() {
  const user = useSession((state) => state.user);
  const needsSetup = useSession((state) => state.needsSetup);
  const workspaceOwner = useWorkspace((state) => state.ownerUserId);

  if (needsSetup) {
    return <Navigate to="/setup" replace />;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  // The workspace is persisted per browser, not per account. Wait until
  // ensureOwner has either adopted or cleared the stored tabs, otherwise the
  // previous user's SQL and object paths would render under this session.
  if (workspaceOwner !== user.id) {
    return <BootSplash />;
  }
  return <Outlet />;
}

function AdminOnly({ children }: { children: ReactNode }) {
  const user = useSession((state) => state.user);

  if (user?.role !== "admin") {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <div className="max-w-sm text-center">
          <p className="text-2xs font-medium uppercase tracking-[0.12em] text-faint">
            Administration
          </p>
          <h1 className="mt-2 text-base font-semibold text-fg">
            Administrator access required
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Your account can use the workspace, but it can’t manage users, connections, or
            access grants.
          </p>
        </div>
      </div>
    );
  }

  return children;
}

function LazyPage({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center gap-2 text-xs text-muted">
          <Spinner /> Loading…
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

function NotFound() {
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="max-w-sm text-center">
        <p className="font-mono text-xs text-faint">404</p>
        <h1 className="mt-2 text-base font-semibold text-fg">Page not found</h1>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          The page you requested doesn’t exist. Use the navigation rail or the command
          palette to get back.
        </p>
      </div>
    </div>
  );
}

function BootSplash() {
  return (
    <div className="flex h-dvh items-center justify-center bg-bg">
      <div className="flex flex-col items-center gap-3">
        <LogoMark className="size-8 text-accent" />
        <p className="text-xs font-medium tracking-[-0.01em] text-fg">QueryDeck</p>
        <div className="flex items-center gap-2 text-xs text-faint">
          <Spinner />
          Starting workspace…
        </div>
      </div>
    </div>
  );
}

function BootError({ message }: { message: string }) {
  return (
    <div className="flex h-dvh items-center justify-center bg-bg px-6">
      <div className="max-w-md text-center">
        <LogoMark className="mx-auto size-8 text-accent" />
        <h1 className="mt-3 text-base font-semibold text-fg">
          QueryDeck couldn’t start
        </h1>
        <p className="mt-2 break-words text-xs leading-relaxed text-muted">{message}</p>
        <p className="mt-2 text-xs leading-relaxed text-faint">
          Check that the server is running and reload the page.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 h-8 rounded-[5px] bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
        >
          Reload
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const ready = useSession((state) => state.ready);
  const error = useSession((state) => state.error);
  const needsSetup = useSession((state) => state.needsSetup);
  const user = useSession((state) => state.user);
  const bootstrap = useSession((state) => state.bootstrap);
  const refreshSession = useSession((state) => state.refresh);
  const previousUserId = useRef<string | null>(null);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!user) {
      return;
    }

    const handleFocus = () => {
      void refreshSession();
    };

    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [refreshSession, user]);

  useEffect(() => {
    if (!user) {
      useUI.getState().clearPinnedStructure();
      return;
    }

    if (previousUserId.current === null) {
      previousUserId.current = user.id;
      useWorkspace.getState().ensureOwner(user.id);
      return;
    }

    if (previousUserId.current !== user.id) {
      queryClient.clear();
      useUI.getState().clearPinnedStructure();
      useWorkspace.getState().ensureOwner(user.id);
      previousUserId.current = user.id;
    }
  }, [user]);

  if (!ready) {
    return <BootSplash />;
  }

  if (error) {
    return <BootError message={error} />;
  }

  return (
    <TooltipProvider>
      <Routes>
        <Route
          path="/setup"
          element={
            needsSetup ? <SetupPage /> : <Navigate to={user ? "/" : "/login"} replace />
          }
        />
        <Route
          path="/login"
          element={
            needsSetup ? (
              <Navigate to="/setup" replace />
            ) : user ? (
              <Navigate to="/" replace />
            ) : (
              <LoginPage />
            )
          }
        />
        <Route
          path="/register"
          element={
            needsSetup ? (
              <Navigate to="/setup" replace />
            ) : user ? (
              <Navigate to="/" replace />
            ) : (
              <RegisterPage />
            )
          }
        />
        <Route element={<Protected />}>
          <Route element={<AppLayout />}>
            <Route index element={<Workspace />} />
            <Route
              path="settings"
              element={
                <LazyPage>
                  <SettingsPage />
                </LazyPage>
              }
            />
            <Route
              path="admin/users"
              element={
                <AdminOnly>
                  <LazyPage>
                    <AdminUsers />
                  </LazyPage>
                </AdminOnly>
              }
            />
            <Route
              path="admin/connections"
              element={
                <AdminOnly>
                  <LazyPage>
                    <AdminConnections />
                  </LazyPage>
                </AdminOnly>
              }
            />
            <Route
              path="admin/audit"
              element={
                <AdminOnly>
                  <LazyPage>
                    <AdminAudit />
                  </LazyPage>
                </AdminOnly>
              }
            />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
        <Route
          path="*"
          element={
            <Navigate
              to={needsSetup ? "/setup" : user ? "/" : "/login"}
              replace
            />
          }
        />
      </Routes>
      <Toaster />
    </TooltipProvider>
  );
}
