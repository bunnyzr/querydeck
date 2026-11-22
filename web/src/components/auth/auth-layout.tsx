import type { ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { useUI } from "@/stores/ui";
import { Wordmark } from "@/components/common/logo";
import { IconButton } from "@/components/ui/button";

function PreviewSnippet() {
  return (
    <div
      aria-hidden="true"
      className="mt-8 overflow-hidden rounded-md border border-line bg-[var(--editor-bg)] font-mono text-[11px] leading-relaxed shadow-[0_12px_36px_rgba(0,0,0,0.18)]"
    >
      <div className="flex items-center justify-between border-b border-line px-3 py-2 text-[10px] text-faint">
        <span className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-[var(--app-color,var(--success))]" />
          postgres · app
        </span>
        <span>Query 3</span>
      </div>
      <div className="border-b border-line px-3 py-2.5 text-muted">
        <span className="text-[var(--syn-keyword)]">SELECT</span> id, event, duration_ms
        <br />
        <span className="text-[var(--syn-keyword)]">FROM</span> events
        <br />
        <span className="text-[var(--syn-keyword)]">ORDER BY</span> created_at{" "}
        <span className="text-[var(--syn-keyword)]">DESC LIMIT</span> 3;
      </div>
      <div className="grid grid-cols-[48px_1fr_88px] text-[10.5px]">
        <div className="border-b border-r border-line px-2 py-1.5 font-semibold text-faint">id</div>
        <div className="border-b border-r border-line px-2 py-1.5 font-semibold text-faint">event</div>
        <div className="border-b border-line px-2 py-1.5 text-right font-semibold text-faint">
          duration
        </div>
        {[
          ["1042", "session.started", "12"],
          ["1041", "query.executed", "38"],
          ["1040", "connection.opened", "4"],
        ].map(([id, event, duration]) => (
          <div key={id} className="contents">
            <div className="border-b border-r border-line px-2 py-1.5 text-muted">{id}</div>
            <div className="border-b border-r border-line px-2 py-1.5 text-muted">{event}</div>
            <div className="border-b border-line px-2 py-1.5 text-right text-muted tabular">
              {duration}ms
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between px-3 py-1.5 text-[10px] text-faint">
        <span>3 rows · 12 ms</span>
        <span className="text-[var(--success)]">success</span>
      </div>
    </div>
  );
}

export function AuthLayout({ children }: { children: ReactNode }) {
  const theme = useUI((state) => state.theme);
  const toggleTheme = useUI((state) => state.toggleTheme);

  return (
    <div className="flex h-dvh overflow-y-auto bg-bg">
      <aside
        aria-hidden="true"
        className="hidden w-[46%] max-w-[640px] shrink-0 flex-col justify-between border-r border-line bg-surface p-10 lg:flex"
      >
        <Wordmark />
        <div className="max-w-[430px]">
          <h1 className="text-[30px] font-semibold leading-[1.15] tracking-[-0.03em] text-fg">
            Every datastore.
            <br />
            One workspace.
          </h1>
          <p className="mt-3 max-w-[380px] text-pretty text-[13px] leading-relaxed text-muted">
            Query relational databases, key-value stores, search indices and vector
            collections from one self-hosted IDE.
          </p>
          <PreviewSnippet />
        </div>
        <p className="text-[11px] text-faint">
          Self-hosted · Server-enforced access · MIT licensed
        </p>
      </aside>

      <main
        id="main"
        tabIndex={-1}
        className="relative flex min-w-0 flex-1 flex-col items-center justify-center px-5 py-12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-line)]"
      >
        <div className="absolute right-4 top-4">
          <IconButton
            label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            onClick={toggleTheme}
          >
            {theme === "dark" ? (
              <Sun className="size-4" aria-hidden="true" />
            ) : (
              <Moon className="size-4" aria-hidden="true" />
            )}
          </IconButton>
        </div>

        <div className="w-full max-w-[360px]">
          <div className="mb-8 lg:hidden">
            <Wordmark />
          </div>
          {children}
        </div>

        <p className="mt-10 text-center text-[11px] text-faint">
          QueryDeck is open source under the MIT License.
        </p>
      </main>
    </div>
  );
}
