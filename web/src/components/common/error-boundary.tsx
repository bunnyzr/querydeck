import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("QueryDeck UI crashed", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-bg px-6">
          <div className="max-w-md text-center">
            <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-faint">
              QueryDeck
            </p>
            <h1 className="mt-2 text-lg font-semibold text-fg">Something went wrong</h1>
            <p className="mt-2 text-pretty text-xs leading-relaxed text-muted">
              The interface hit an unexpected error. Reloading usually restores the
              workspace; your saved query tabs are kept in this browser.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 h-8 rounded-[5px] bg-accent px-4 text-[13px] font-medium text-accent-fg hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-line)]"
            >
              Reload QueryDeck
            </button>
            <p className="mt-4 break-words font-mono text-[10px] text-faint">
              {this.state.error.message}
            </p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
