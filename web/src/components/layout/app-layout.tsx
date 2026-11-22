import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import { useUI } from "@/stores/ui";
import { isEditableTarget } from "@/lib/platform";
import { Rail } from "@/components/layout/rail";
import { TopBar } from "@/components/layout/top-bar";
import { CommandPalette } from "@/components/workspace/command-palette";
import { ShortcutsDialog } from "@/components/workspace/shortcuts-dialog";

export function AppLayout() {
  const commandPaletteOpen = useUI((state) => state.commandPaletteOpen);
  const setCommandPaletteOpen = useUI((state) => state.setCommandPaletteOpen);
  const setShortcutsOpen = useUI((state) => state.setShortcutsOpen);
  const toggleSidebar = useUI((state) => state.toggleSidebar);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;

      if (modifier && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandPaletteOpen(true);
        return;
      }

      if (modifier && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebar();
        return;
      }

      if (!isEditableTarget(event.target) && event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [setCommandPaletteOpen, setShortcutsOpen, toggleSidebar]);

  return (
    <div className="flex h-dvh overflow-hidden bg-bg">
      <Rail />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-line)]">
          <Outlet />
        </main>
      </div>
      {commandPaletteOpen ? <CommandPalette /> : null}
      <ShortcutsDialog />
    </div>
  );
}
