// Query controllers live in their own module so the workspace store can abort
// a tab's request when the tab closes without importing the execution layer.
const controllers = new Map<string, AbortController>();

export function setTabController(tabId: string, controller: AbortController): void {
  controllers.set(tabId, controller);
}

export function tabController(tabId: string): AbortController | undefined {
  return controllers.get(tabId);
}

export function releaseTabController(
  tabId: string,
  controller: AbortController,
): void {
  if (controllers.get(tabId) === controller) {
    controllers.delete(tabId);
  }
}

export function cancelTabQuery(tabId: string): void {
  controllers.get(tabId)?.abort();
}

export function cancelAllTabQueries(): void {
  for (const controller of controllers.values()) {
    controller.abort();
  }
  controllers.clear();
}
