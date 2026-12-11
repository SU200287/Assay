type ChatFindListener = (query: string) => void

const listeners = new Set<ChatFindListener>()
// The command palette can select a conversation and ask for a find in the same tick, before
// RealThread mounts. Keep the latest request until a thread subscribes and opens its own find bar.
let pending: string | null = null
let installed = false

/** Only a string query is read from the untrusted DOM event detail. */
function queryOf(event: Event): string | null {
  if (!(event instanceof CustomEvent)) return null
  const detail: unknown = event.detail
  if (typeof detail !== 'object' || detail === null || !('query' in detail)) return null
  return typeof detail.query === 'string' ? detail.query : null
}

/** Installs the one window listener; importing this module more than once is harmless. */
export function installChatFindRequestListener(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('assay:find-in-chat', (event) => {
    const query = queryOf(event)
    if (query === null) return
    if (listeners.size === 0) {
      pending = query
      return
    }
    for (const listener of listeners) listener(query)
  })
}

/**
 * Subscribes the active thread to find requests. A request buffered while no thread was mounted
 * is delivered immediately, so it still opens the existing find bar after the conversation is
 * selected instead of being dropped.
 */
export function subscribeChatFindRequest(listener: ChatFindListener): () => void {
  listeners.add(listener)
  if (pending !== null) {
    const query = pending
    pending = null
    listener(query)
  }
  return () => {
    listeners.delete(listener)
  }
}
