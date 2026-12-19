import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcConnection } from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from './store'
import {
  canShowSystemNotifications,
  conversationTargetId,
  showConversationNotification,
  startNotificationClicks
} from './system-notifications'

const originalOpenChat = useShell.getState().openChat
const originalSetBoardOpen = useShell.getState().setBoardOpen
const originalSelect = useCore.getState().select
const originalRpc = useCore.getState().rpc
const originalStatus = useCore.getState().status

afterEach(() => {
  vi.unstubAllGlobals()
  useShell.setState({ openChat: originalOpenChat, setBoardOpen: originalSetBoardOpen })
  useCore.setState({ select: originalSelect, rpc: originalRpc, status: originalStatus })
})

describe('conversationTargetId', () => {
  it('reads a conversation id from a notification target', () => {
    expect(conversationTargetId({ kind: 'conversation', id: 'chat-1' })).toBe('chat-1')
  })

  it('ignores malformed or unrelated targets', () => {
    expect(conversationTargetId(null)).toBeNull()
    expect(conversationTargetId('chat-1')).toBeNull()
    expect(conversationTargetId({ kind: 'conversation', id: '' })).toBeNull()
    expect(conversationTargetId({ kind: 'task', id: 'task-1' })).toBeNull()
  })
})

describe('showConversationNotification', () => {
  it('sends the conversation target through the desktop bridge', () => {
    const notify = vi.fn(async () => true)
    const PageNotification = vi.fn()
    vi.stubGlobal('window', { antumi: { notify } })
    vi.stubGlobal('Notification', PageNotification)

    expect(canShowSystemNotifications()).toBe(true)
    showConversationNotification('会话', '本轮已完成', 'chat-1')

    expect(notify).toHaveBeenCalledWith({
      title: '会话',
      body: '本轮已完成',
      target: { kind: 'conversation', id: 'chat-1' }
    })
    expect(PageNotification).not.toHaveBeenCalled()
  })

  it('falls back to a page notification in a plain browser and opens the chat on click', () => {
    const focus = vi.fn()
    vi.stubGlobal('window', { focus })
    class PageNotification {
      static permission = 'granted'
      static instances: PageNotification[] = []
      onclick: (() => void) | null = null
      close = vi.fn()
      constructor(
        readonly title: string,
        readonly options: { body: string }
      ) {
        PageNotification.instances.push(this)
      }
    }
    vi.stubGlobal('Notification', PageNotification)
    const openChat = vi.fn()
    const setBoardOpen = vi.fn()
    const select = vi.fn(async () => {})
    useShell.setState({ openChat, setBoardOpen })
    useCore.setState({
      rpc: {} as unknown as RpcConnection,
      status: 'connected',
      select
    })

    showConversationNotification('会话', '本轮已完成', 'chat-1')
    const notification = PageNotification.instances[0]
    expect(notification?.options.body).toBe('本轮已完成')

    notification?.onclick?.()
    expect(focus).toHaveBeenCalled()
    expect(notification?.close).toHaveBeenCalled()
    expect(setBoardOpen).toHaveBeenCalledWith(false)
    expect(openChat).toHaveBeenCalledWith('chat-1')
    expect(select).toHaveBeenCalledWith('chat-1')
  })
})

describe('startNotificationClicks', () => {
  it('opens the conversation named by the main-process click target', () => {
    const clicks: { listener: ((target: unknown) => void) | null } = { listener: null }
    vi.stubGlobal('window', {
      antumi: {
        onNotificationClick: (next: (target: unknown) => void) => {
          clicks.listener = next
          return () => {}
        }
      }
    })
    const openChat = vi.fn()
    const setBoardOpen = vi.fn()
    const select = vi.fn(async () => {})
    useShell.setState({ openChat, setBoardOpen })
    useCore.setState({
      rpc: {} as unknown as RpcConnection,
      status: 'connected',
      select
    })

    startNotificationClicks()
    clicks.listener?.({ kind: 'conversation', id: 'chat-9' })
    expect(openChat).toHaveBeenCalledWith('chat-9')
    expect(select).toHaveBeenCalledWith('chat-9')

    clicks.listener?.({ kind: 'task', id: 'task-1' })
    expect(openChat).toHaveBeenCalledTimes(1)
  })
})
