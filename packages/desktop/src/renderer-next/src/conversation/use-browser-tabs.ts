import { useEffect, useState } from 'react'
import type { BrowserTab } from '@antumi/protocol'
import { useCore } from '../core/core'

/** The tabs belonging to one conversation, updated while the chat is open. */
export function useConversationBrowserTabs(conversationId: string | null): BrowserTab[] {
  const rpc = useCore((state) => state.rpc)
  const [tabs, setTabs] = useState<BrowserTab[]>([])

  useEffect(() => {
    setTabs([])
    if (!rpc || !conversationId || !rpc.features.includes('browser')) return
    let live = true
    let changed = false
    const off = rpc.on('browser.tabsChanged', ({ conversationId: id, tabs: next }) => {
      if (id !== conversationId) return
      changed = true
      if (live) setTabs(next)
    })
    void rpc.call('browser.watch', { conversationId }).then(
      (next) => {
        if (live && !changed) setTabs(next)
      },
      () => {}
    )
    return () => {
      live = false
      off()
      void rpc.call('browser.unwatch', { conversationId }).catch(() => {})
    }
  }, [rpc, conversationId])

  return tabs
}
