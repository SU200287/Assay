// Browser tabs live in core/main even while the panel is closed. A caller that wants a page shown
// selects it here and opens the dock tab; the panel takes the pending id when it mounts.
const listeners = new Set<(id: string) => void>()
let pending: string | null = null

export function focusBrowserTab(id: string): void {
  if (!listeners.size) pending = id
  for (const listener of listeners) listener(id)
}

export function subscribeBrowserTabFocus(listener: (id: string) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function takePendingBrowserTab(): string | null {
  const id = pending
  pending = null
  return id
}

/** Show the browser dock, on one tab when the caller knows which page it means. */
export function openBrowserTab(tabId?: string | null): void {
  if (tabId) focusBrowserTab(tabId)
  // The dock may be unmounted while hidden; this is what it reads when it comes back.
  try {
    localStorage.setItem('assay.dockTab', 'browser')
  } catch {
    // A private window or cleared storage just loses the remembered tab.
  }
  window.dispatchEvent(new CustomEvent('assay:open-dock-tab', { detail: { tab: 'browser' } }))
}
