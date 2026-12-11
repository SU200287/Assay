import { useEffect } from 'react'
import { useShell } from './store'
import { useCore } from '../core/core'
import { startNewChat } from './start-new-chat'

// Semantic commands an agent may send the app, from the desktop host's app.command. They run the
// same store actions the UI's own controls use, so nothing here re-implements a rule.

type UiCommand = {
  command: string
  width?: number
  conversationId?: string
  tab?: string
}

function isUiCommand(value: unknown): value is UiCommand {
  if (typeof value !== 'object' || value === null) return false
  if (!('command' in value) || typeof value.command !== 'string') return false
  if ('width' in value && value.width !== undefined && typeof value.width !== 'number') return false
  if ('conversationId' in value && value.conversationId !== undefined && typeof value.conversationId !== 'string') return false
  if ('tab' in value && value.tab !== undefined && typeof value.tab !== 'string') return false
  return true
}

export function UiCommandBridge() {
  useEffect(() => {
    const onCommand = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const detail: unknown = event.detail
      if (!isUiCommand(detail)) return
      switch (detail.command) {
        case 'openSettings':
          window.dispatchEvent(new Event('assay:open-settings'))
          return
        case 'newChat':
          void startNewChat().catch((error: unknown) => {
            useShell.getState().notify(`新建会话失败：${error instanceof Error ? error.message : String(error)}`)
          })
          return
        case 'selectConversation':
          if (typeof detail.conversationId === 'string') {
            // The shell leaves the draft first, as a click in the sidebar does.
            useShell.getState().openChat(detail.conversationId)
            void useCore.getState().select(detail.conversationId).catch((error: unknown) => {
              useShell.getState().notify(`切换会话失败：${error instanceof Error ? error.message : String(error)}`)
            })
          }
          return
        case 'setDockWidth':
          if (typeof detail.width === 'number' && Number.isFinite(detail.width)) useShell.getState().setDockWidth(detail.width)
          return
        case 'openDockTab':
          if (typeof detail.tab === 'string') window.dispatchEvent(new CustomEvent('assay:open-dock-tab', { detail: { tab: detail.tab } }))
          return
      }
    }
    window.addEventListener('assay:ui-command', onCommand)
    return () => window.removeEventListener('assay:ui-command', onCommand)
  }, [])
  return null
}
