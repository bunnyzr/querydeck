import { useUI } from "@/stores/ui";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Shortcut } from "@/components/ui/kbd";

const SECTIONS: Array<{
  title: string;
  rows: Array<{ label: string; keys: string[] }>;
}> = [
  {
    title: "General",
    rows: [
      { label: "Command palette", keys: ["Mod", "K"] },
      { label: "Keyboard shortcuts", keys: ["?"] },
      { label: "Toggle sidebar", keys: ["Mod", "B"] },
      { label: "Close overlay", keys: ["Esc"] },
    ],
  },
  {
    title: "Queries and tabs",
    rows: [
      { label: "Run query or selection", keys: ["Mod", "↵"] },
      { label: "New query tab", keys: ["Alt", "T"] },
      { label: "Close tab", keys: ["Alt", "W"] },
      { label: "Switch to tab 1–9", keys: ["Alt", "1–9"] },
      { label: "Toggle query history", keys: ["Alt", "H"] },
    ],
  },
  {
    title: "Editor",
    rows: [
      { label: "Find in editor", keys: ["Mod", "F"] },
      { label: "Undo", keys: ["Mod", "Z"] },
      { label: "Redo", keys: ["Mod", "⇧", "Z"] },
      { label: "Toggle comment", keys: ["Mod", "/"] },
      { label: "Indent", keys: ["Tab"] },
    ],
  },
  {
    title: "Results",
    rows: [
      { label: "Move between cells", keys: ["←", "↑", "↓", "→"] },
      { label: "Inspect cell", keys: ["↵"] },
      { label: "Copy focused cell", keys: ["Mod", "C"] },
    ],
  },
];

export function ShortcutsDialog() {
  const open = useUI((state) => state.shortcutsOpen);
  const setOpen = useUI((state) => state.setShortcutsOpen);

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Keyboard shortcuts"
      description="Navigation and query shortcuts available across the workspace."
      width="lg"
      footer={
        <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
          Close
        </Button>
      }
    >
      <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
        {SECTIONS.map((section) => (
          <section key={section.title}>
            <h3 className="text-[10px] font-medium uppercase tracking-[0.09em] text-faint">
              {section.title}
            </h3>
            <dl className="mt-2 space-y-1.5">
              {section.rows.map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between gap-4 border-b border-line/60 pb-1.5 text-[11.5px]"
                >
                  <dt className="min-w-0 text-muted">{row.label}</dt>
                  <dd className="shrink-0">
                    <Shortcut keys={row.keys} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="mt-6 text-[10.5px] leading-relaxed text-faint">
        Some browser-reserved combinations cannot be intercepted by web applications.
        Every action is also available through the command palette or the interface.
      </p>
    </Dialog>
  );
}
