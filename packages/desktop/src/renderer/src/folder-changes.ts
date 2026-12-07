import { useEffect, useState } from 'react'
import type { FolderChanges } from '@antumi/protocol'
import { useCore } from './core-store'

// Bumps whenever the window regains focus: the user may have changed files meanwhile.
export function useFocusCount(): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    // Switching windows back and forth fires focus in bursts; read again once they settle.
    let timer: ReturnType<typeof setTimeout> | undefined
    const onFocus = () => { clearTimeout(timer); timer = setTimeout(() => setCount((current) => current + 1), 250) }
    window.addEventListener('focus', onFocus)
    return () => { clearTimeout(timer); window.removeEventListener('focus', onFocus) }
  }, [])
  return count
}

type FolderChangesClient = { call(method: 'conversations.changes', params: { id: string }): Promise<FolderChanges[]> }

// Same-tick callers share one RPC; clearing on the next microtask ensures later edits read fresh state.
const batchedFolders = new WeakMap<object, Map<string, Promise<FolderChanges[]>>>()

export function fetchFolderChanges(rpc: FolderChangesClient, id: string): Promise<FolderChanges[]> {
  let pending = batchedFolders.get(rpc)
  if (!pending) {
    pending = new Map()
    batchedFolders.set(rpc, pending)
  }
  const existing = pending.get(id)
  if (existing) return existing
  const promise = rpc.call('conversations.changes', { id })
  pending.set(id, promise)
  queueMicrotask(() => {
    if (pending.get(id) === promise) pending.delete(id)
  })
  return promise
}

// A conversation's project changes, read again as updatedAt and refresh move, and when the window
// regains focus. Kept apart from the Inspector component so the status bar does not pull in the
// whole inspector, its diff viewer and source panels just to show a change count.
export function useFolderChanges(id: string | null, updatedAt: number, refreshCount: number): FolderChanges[] | null {
  const gitRevision = useCore((state) => state.gitRevision)
  const rpc = useCore((state) => state.rpc)
  const focusCount = useFocusCount()
  const [changes, setChanges] = useState<{ id: string; changes: FolderChanges[] } | null>(null)
  useEffect(() => {
    if (!rpc || id === null) return
    let current = true
    void fetchFolderChanges(rpc, id)
      .catch(() => [])
      .then((found) => {
        if (current) setChanges({ id, changes: found })
      })
    return () => {
      current = false
    }
  }, [rpc, id, updatedAt, focusCount, refreshCount, gitRevision])
  return changes?.id === id ? changes.changes : null
}
