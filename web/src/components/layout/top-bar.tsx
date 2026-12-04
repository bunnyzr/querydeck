import { useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import {
  Keyboard,
  LogOut,
  Menu,
  Moon,
  PanelLeft,
  Search,
  Sun,
  UserRound,
} from "lucide-react";
import { useSession } from "@/stores/session";
import { useUI } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { queryClient } from "@/lib/query-client";
import { cancelAllTabQueries } from "@/lib/execution";
import { initials } from "@/lib/format";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Shortcut } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { Wordmark } from "@/components/common/logo";

export function TopBar() {
  const user = useSession((state) => state.user);
  const logout = useSession((state) => state.logout);
  const theme = useUI((state) => state.theme);
  const toggleTheme = useUI((state) => state.toggleTheme);
  const setCommandPaletteOpen = useUI((state) => state.setCommandPaletteOpen);
  const setShortcutsOpen = useUI((state) => state.setShortcutsOpen);
  const setMobileSidebarOpen = useUI((state) => state.setMobileSidebarOpen);
  const toggleSidebar = useUI((state) => state.toggleSidebar);
  const resetWorkspace = useWorkspace((state) => state.resetWorkspace);
  const hasOpenTabs = useWorkspace((state) => state.tabs.length > 0);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  const onWorkspace = location.pathname === "/";

  const handleLogout = async () => {
    setConfirmLogout(false);
    cancelAllTabQueries();
    try {
      await logout();
    } catch {
      // Local session state is cleared regardless.
    }
    resetWorkspace();
    useUI.getState().clearPinnedStructure();
    queryClient.clear();
    navigate("/login", { replace: true });
  };

  if (!user) {
    return null;
  }

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-2.5">
      <div className="flex items-center gap-1 md:hidden">
        <Wordmark />
      </div>

      {onWorkspace ? (
        <>
          <IconButton
            label="Open sidebar"
            className="lg:hidden"
            onClick={() => setMobileSidebarOpen(true)}
          >
            <Menu className="size-4" aria-hidden="true" />
          </IconButton>
          <Tooltip label={<span className="flex items-center gap-2">Toggle sidebar <Shortcut keys={["Mod", "B"]} /></span>}>
            <IconButton
              label="Toggle sidebar"
              className="hidden lg:inline-flex"
              onClick={toggleSidebar}
            >
              <PanelLeft className="size-4" aria-hidden="true" />
            </IconButton>
          </Tooltip>
        </>
      ) : null}

      <Button
        variant="secondary"
        size="sm"
        className="ml-1 h-7 w-auto min-w-0 gap-2 px-2 text-muted hover:text-fg sm:w-[268px]"
        onClick={() => setCommandPaletteOpen(true)}
        aria-label="Search or jump to"
      >
        <Search className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="hidden min-w-0 flex-1 truncate text-left sm:inline">
          Search or jump to…
        </span>
        <Shortcut keys={["Mod", "K"]} className="hidden sm:flex" />
      </Button>

      <div className="flex-1" />

      <Tooltip label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}>
        <IconButton label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} onClick={toggleTheme}>
          {theme === "dark" ? (
            <Sun className="size-4" aria-hidden="true" />
          ) : (
            <Moon className="size-4" aria-hidden="true" />
          )}
        </IconButton>
      </Tooltip>

      <Tooltip label={<span className="flex items-center gap-2">Keyboard shortcuts <Shortcut keys={["?"]} /></span>}>
        <IconButton label="Keyboard shortcuts" onClick={() => setShortcutsOpen(true)}>
          <Keyboard className="size-4" aria-hidden="true" />
        </IconButton>
      </Tooltip>

      <Dropdown>
        <DropdownTrigger asChild>
          <button
            type="button"
            aria-label="Account menu"
            className="ml-0.5 flex size-7 items-center justify-center rounded-md border border-[var(--accent-line)] bg-[var(--accent-soft)] text-2xs font-semibold text-accent transition-colors duration-100 hover:bg-[var(--bg-selected)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
          >
            {initials(user.displayName)}
          </button>
        </DropdownTrigger>
        <DropdownContent align="end" className="w-56">
          <div className="px-2 py-2">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-medium text-fg">{user.displayName}</span>
              {user.role === "admin" ? <Badge tone="accent">Admin</Badge> : null}
            </div>
            <div className="mt-0.5 truncate text-xs text-faint" translate="no">
              @{user.username}
            </div>
          </div>
          <DropdownSeparator />
          <DropdownItem icon={<UserRound className="size-3.5" aria-hidden="true" />} onSelect={() => navigate("/settings")}>
            Account settings
          </DropdownItem>
          <DropdownItem
            icon={<Keyboard className="size-3.5" aria-hidden="true" />}
            shortcut={<Shortcut keys={["?"]} />}
            onSelect={() => setShortcutsOpen(true)}
          >
            Keyboard shortcuts
          </DropdownItem>
          <DropdownItem
            icon={
              theme === "dark" ? (
                <Sun className="size-3.5" aria-hidden="true" />
              ) : (
                <Moon className="size-3.5" aria-hidden="true" />
              )
            }
            onSelect={toggleTheme}
          >
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </DropdownItem>
          <DropdownSeparator />
          <DropdownItem
            destructive
            icon={<LogOut className="size-3.5" aria-hidden="true" />}
            onSelect={() => {
              if (hasOpenTabs) {
                setConfirmLogout(true);
              } else {
                void handleLogout();
              }
            }}
          >
            Sign out
          </DropdownItem>
        </DropdownContent>
      </Dropdown>

      <ConfirmDialog
        open={confirmLogout}
        onOpenChange={setConfirmLogout}
        title="Sign out and close your tabs?"
        tone="primary"
        confirmLabel="Sign out"
        description="The tabs and query drafts in this browser are cleared when you sign out. Query history and saved connections stay on the server."
        onConfirm={() => void handleLogout()}
      />
    </header>
  );
}
