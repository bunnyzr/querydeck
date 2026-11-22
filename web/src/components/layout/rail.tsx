import { Link, useLocation } from "react-router-dom";
import { Keyboard, Settings, ShieldCheck, SquareTerminal, type LucideIcon } from "lucide-react";
import { useSession } from "@/stores/session";
import { useUI } from "@/stores/ui";
import { LogoMark } from "@/components/common/logo";
import { Tooltip } from "@/components/ui/tooltip";
import { Shortcut } from "@/components/ui/kbd";
import { cn } from "@/lib/cn";

interface RailLinkProps {
  to: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  shortcut?: string[];
}

function RailLink({ to, label, icon: Icon, active, shortcut }: RailLinkProps) {
  return (
    <Tooltip
      side="right"
      label={
        <span className="flex items-center gap-2">
          {label}
          {shortcut ? <Shortcut keys={shortcut} /> : null}
        </span>
      }
    >
      <Link
        to={to}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex size-9 items-center justify-center rounded-md transition-colors duration-100",
          active
            ? "bg-hover text-fg"
            : "text-muted hover:bg-hover hover:text-fg",
        )}
      >
        <Icon className="size-[17px]" aria-hidden="true" />
        {active ? (
          <span
            aria-hidden="true"
            className="absolute -left-[7px] top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-accent"
          />
        ) : null}
      </Link>
    </Tooltip>
  );
}

export function Rail() {
  const user = useSession((state) => state.user);
  const setShortcutsOpen = useUI((state) => state.setShortcutsOpen);
  const location = useLocation();

  const onWorkspace = location.pathname === "/";

  return (
    <nav
      aria-label="Primary"
      className="hidden w-11 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2 md:flex"
    >
      <Link
        to="/"
        aria-label="QueryDeck workspace"
        className="mb-2 flex size-9 items-center justify-center rounded-md text-accent transition-colors duration-100 hover:bg-hover"
      >
        <LogoMark className="size-[19px]" />
      </Link>

      <RailLink to="/" label="Workspace" icon={SquareTerminal} active={onWorkspace} />

      {user?.role === "admin" ? (
        <RailLink
          to="/admin/users"
          label="Administration"
          icon={ShieldCheck}
          active={location.pathname.startsWith("/admin")}
        />
      ) : null}

      <div className="flex-1" />

      <Tooltip
        side="right"
        label={
          <span className="flex items-center gap-2">
            Keyboard shortcuts
            <Shortcut keys={["?"]} />
          </span>
        }
      >
        <button
          type="button"
          aria-label="Keyboard shortcuts"
          onClick={() => setShortcutsOpen(true)}
          className="flex size-9 items-center justify-center rounded-md text-muted transition-colors duration-100 hover:bg-hover hover:text-fg"
        >
          <Keyboard className="size-[17px]" aria-hidden="true" />
        </button>
      </Tooltip>

      <RailLink
        to="/settings"
        label="Settings"
        icon={Settings}
        active={location.pathname === "/settings"}
      />
    </nav>
  );
}
