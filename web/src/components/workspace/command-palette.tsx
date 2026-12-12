import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  ArrowRight,
  Command,
  History,
  Keyboard,
  LayoutGrid,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useSession } from "@/stores/session";
import { useUI } from "@/stores/ui";
import { useConnections } from "@/hooks/use-connections";
import { lastFocusedElement } from "@/lib/focus-return";
import { openNewQueryTab } from "@/lib/query-actions";
import { SOURCE_META } from "@/lib/query";
import { Kbd } from "@/components/ui/kbd";
import { SourceIcon } from "@/components/common/source-icon";
import { cn } from "@/lib/cn";

interface PaletteAction {
  id: string;
  label: string;
  group: string;
  hint?: string;
  keywords?: string;
  icon: ReactNode;
  run: () => void;
}

export function CommandPalette() {
  const open = useUI((state) => state.commandPaletteOpen);
  const setOpen = useUI((state) => state.setCommandPaletteOpen);
  const setShortcutsOpen = useUI((state) => state.setShortcutsOpen);
  const toggleTheme = useUI((state) => state.toggleTheme);
  const toggleSidebar = useUI((state) => state.toggleSidebar);
  const user = useSession((state) => state.user);
  const connectionsQuery = useConnections();
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const actions = useMemo(() => {
    const items: PaletteAction[] = [];
    const go = (path: string) => () => {
      setOpen(false);
      navigate(path);
    };

    if (location.pathname !== "/") {
      items.push({
        id: "nav-workspace",
        label: "Go to workspace",
        group: "Navigate",
        icon: <LayoutGrid className="size-3.5" aria-hidden="true" />,
        run: go("/"),
      });
    }

    items.push({
      id: "new-tab",
      label: "New query tab",
      group: "Workspace",
      hint: "Alt T",
      keywords: "create open tab",
      icon: <Plus className="size-3.5" aria-hidden="true" />,
      run: () => {
        setOpen(false);
        openNewQueryTab();
        navigate("/");
      },
    });

    if (location.pathname === "/") {
      items.push({
        id: "toggle-history",
        label: "Toggle query history",
        group: "Workspace",
        hint: "Alt H",
        icon: <History className="size-3.5" aria-hidden="true" />,
        run: () => {
          setOpen(false);
          window.dispatchEvent(new CustomEvent("querydeck:toggle-history"));
        },
      });

      items.push({
        id: "toggle-sidebar",
        label: "Toggle sidebar",
        group: "Workspace",
        hint: "Mod B",
        icon: <PanelLeft className="size-3.5" aria-hidden="true" />,
        run: () => {
          setOpen(false);
          toggleSidebar();
        },
      });
    }

    items.push(
      {
        id: "settings",
        label: "Open settings",
        group: "Navigate",
        keywords: "account preferences profile password",
        icon: <Settings className="size-3.5" aria-hidden="true" />,
        run: go("/settings"),
      },
      {
        id: "shortcuts",
        label: "Keyboard shortcuts",
        group: "Help",
        hint: "?",
        icon: <Keyboard className="size-3.5" aria-hidden="true" />,
        run: () => {
          setOpen(false);
          setShortcutsOpen(true);
        },
      },
      {
        id: "theme",
        label: "Toggle light / dark theme",
        group: "Appearance",
        icon: <Moon className="size-3.5" aria-hidden="true" />,
        run: () => {
          setOpen(false);
          toggleTheme();
        },
      },
    );

    if (user?.role === "admin") {
      items.push(
        {
          id: "admin-users",
          label: "Admin: Users",
          group: "Navigate",
          keywords: "accounts people access",
          icon: <Users className="size-3.5" aria-hidden="true" />,
          run: go("/admin/users"),
        },
        {
          id: "admin-connections",
          label: "Admin: Connections",
          group: "Navigate",
          keywords: "grants access shared databases",
          icon: <ShieldCheck className="size-3.5" aria-hidden="true" />,
          run: go("/admin/connections"),
        },
        {
          id: "admin-audit",
          label: "Admin: Audit log",
          group: "Navigate",
          keywords: "events activity security",
          icon: <Search className="size-3.5" aria-hidden="true" />,
          run: go("/admin/audit"),
        },
      );
    }

    for (const connection of connectionsQuery.data ?? []) {
      items.push({
        id: `connection-${connection.id}`,
        label: `New tab in ${connection.name}`,
        group: "Connections",
        hint: SOURCE_META[connection.type].label,
        keywords: `${connection.host} ${connection.port} ${connection.database} ${connection.ownerName ?? ""}`,
        icon: <SourceIcon type={connection.type} size="sm" />,
        run: () => {
          setOpen(false);
          openNewQueryTab(connection.id);
          navigate("/");
        },
      });
    }

    return items;
  }, [
    connectionsQuery.data,
    location.pathname,
    navigate,
    setOpen,
    setShortcutsOpen,
    toggleSidebar,
    toggleTheme,
    user?.role,
  ]);

  const filtered = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) {
      return actions;
    }

    return actions.filter((action) => {
      const haystack =
        `${action.label} ${action.group} ${action.keywords ?? ""}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [actions, query]);

  const currentIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  useEffect(() => {
    document
      .getElementById(`palette-option-${currentIndex}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [currentIndex]);

  const runAction = (action: PaletteAction) => {
    action.run();
  };

  const grouped = useMemo(() => {
    const groups: Array<{ label: string; items: Array<{ action: PaletteAction; index: number }> }> = [];
    filtered.forEach((action, index) => {
      let group = groups.find((candidate) => candidate.label === action.group);
      if (!group) {
        group = { label: action.group, items: [] };
        groups.push(group);
      }
      group.items.push({ action, index });
    });
    return groups;
  }, [filtered]);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="qd-overlay fixed inset-0 z-50 bg-black/45" />
        <DialogPrimitive.Content
          className="qd-dialog fixed left-1/2 top-[15vh] z-50 w-[calc(100vw-2rem)] max-w-[570px] -translate-x-1/2 overflow-hidden rounded-lg border border-line bg-overlay shadow-[var(--shadow-overlay)] focus:outline-none"
          aria-label="Command palette"
          onCloseAutoFocus={(event) => {
            const opener = lastFocusedElement();
            if (opener) {
              event.preventDefault();
              opener.focus();
            }
          }}
        >
          <DialogPrimitive.Title className="sr-only">Command palette</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Search for pages, actions, and connections.
          </DialogPrimitive.Description>

          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="size-4 shrink-0 text-faint" aria-hidden="true" />
            <input
              autoFocus
              role="combobox"
              aria-expanded="true"
              aria-controls="palette-list"
              aria-autocomplete="list"
              aria-activedescendant={
                filtered[currentIndex] ? `palette-option-${currentIndex}` : undefined
              }
              aria-label="Search commands"
              placeholder="Search commands, pages, and connections…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActiveIndex(
                    filtered.length === 0 ? 0 : (currentIndex + 1) % filtered.length,
                  );
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActiveIndex(
                    filtered.length === 0
                      ? 0
                      : (currentIndex - 1 + filtered.length) % filtered.length,
                  );
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const action = filtered[currentIndex];
                  if (action) {
                    runAction(action);
                  }
                }
              }}
              className="h-11 min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-placeholder focus:outline-none"
            />
            <Kbd>esc</Kbd>
          </div>

          <div
            ref={listRef}
            id="palette-list"
            role="listbox"
            aria-label="Commands"
            className="scroll-thin max-h-[360px] overflow-y-auto p-1"
          >
            {filtered.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-faint">
                No commands match “{query}”.
              </div>
            ) : (
              grouped.map((group) => (
                <div key={group.label} className="mb-1">
                  <div className="px-2 py-1 text-2xs font-medium uppercase tracking-[0.09em] text-faint">
                    {group.label}
                  </div>
                  {group.items.map(({ action, index }) => (
                    <button
                      key={action.id}
                      id={`palette-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={index === currentIndex}
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => runAction(action)}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-left text-xs transition-colors duration-75",
                        index === currentIndex
                          ? "bg-[var(--bg-selected)] text-fg"
                          : "text-muted hover:bg-hover",
                      )}
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center text-faint">
                        {action.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{action.label}</span>
                      {action.hint ? (
                        <span className="shrink-0 text-2xs text-faint">{action.hint}</span>
                      ) : null}
                      {index === currentIndex ? (
                        <ArrowRight className="size-3 shrink-0 text-faint" aria-hidden="true" />
                      ) : null}
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>

          <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-2xs text-faint">
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> navigate
            </span>
            <span className="flex items-center gap-1">
              <Kbd>↵</Kbd> select
            </span>
            <span className="flex items-center gap-1">
              <Kbd>esc</Kbd> close
            </span>
            <div className="flex-1" />
            <span className="flex items-center gap-1">
              <Command className="size-3" aria-hidden="true" />
              {filtered.length} actions
            </span>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
