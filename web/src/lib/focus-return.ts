// Tracks the element that had focus before an overlay (dialog, menu, listbox)
// took it. Dialogs in QueryDeck are opened from component state rather than a
// Radix trigger, so Radix cannot restore focus by itself.
let lastFocused: HTMLElement | null = null;
let installed = false;

const overlaySelector =
  '[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';

export function installFocusTracking(): void {
  if (installed || typeof document === "undefined") {
    return;
  }
  installed = true;

  document.addEventListener(
    "focusin",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target === document.body) {
        return;
      }
      if (target.closest(overlaySelector)) {
        return;
      }
      lastFocused = target;
    },
    true,
  );
}

export function lastFocusedElement(): HTMLElement | null {
  return lastFocused?.isConnected ? lastFocused : null;
}
