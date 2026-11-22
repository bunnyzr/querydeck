import { NavLink } from "react-router-dom";
import { Database, ScrollText, Users } from "lucide-react";
import { cn } from "@/lib/cn";

const TABS = [
  { to: "/admin/users", label: "Users", icon: Users },
  { to: "/admin/connections", label: "Connections", icon: Database },
  { to: "/admin/audit", label: "Audit log", icon: ScrollText },
];

export function AdminTabs() {
  return (
    <nav
      aria-label="Administration"
      className="flex h-9 shrink-0 items-center gap-0.5 border-b border-line bg-surface px-2"
    >
      <span className="mr-2 hidden text-[9.5px] font-medium uppercase tracking-[0.1em] text-faint sm:inline">
        Administration
      </span>
      {TABS.map((tab) => {
        const Icon = tab.icon;
        return (
          <NavLink
            key={tab.to}
            to={tab.to}
            className={({ isActive }) =>
              cn(
                "flex h-6 items-center gap-1.5 rounded px-2 text-[11px] transition-colors duration-100",
                isActive
                  ? "bg-raised text-fg"
                  : "text-muted hover:bg-hover hover:text-fg",
              )
            }
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {tab.label}
          </NavLink>
        );
      })}
    </nav>
  );
}
