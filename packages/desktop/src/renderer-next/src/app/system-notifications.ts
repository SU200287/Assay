import { selectWhenReady } from '../core/core'
import { useShell } from './store'

// 通知点击后要打开的会话；主进程只原样回传目标，渲染层负责把目标解析成可执行动作。
export type ConversationNotificationTarget = { kind: 'conversation'; id: string }

export type SystemNotice = {
  title: string
  body: string
  target: ConversationNotificationTarget
}

// 只接受带非空会话 id 的目标，避免主进程或旧版本传来无法打开的数据。
export function conversationTargetId(target: unknown): string | null {
  if (typeof target !== 'object' || target === null) return null
  if (!('kind' in target) || target.kind !== 'conversation') return null
  if (!('id' in target) || typeof target.id !== 'string' || target.id.length === 0) return null
  return target.id
}

// Electron 里由主进程显示原生通知，点通知后主进程把窗口带回前台再发回目标；
// 普通浏览器调试时才退回页面通知，点击效果取决于浏览器自己的窗口焦点规则。
export function canShowSystemNotifications(): boolean {
  if (window.antumi?.notify) return true
  return typeof Notification !== 'undefined' && Notification.permission !== 'denied'
}

export function openNotifiedConversation(id: string): void {
  const shell = useShell.getState()
  shell.setBoardOpen(false)
  shell.openChat(id)
  // 窗口可能刚从托盘或最小化恢复，core 还没连上；由 core 连接完成后补切到目标会话。
  selectWhenReady(id)
}

function showBrowserNotification(notice: SystemNotice): void {
  if (typeof Notification === 'undefined' || Notification.permission === 'denied') return
  try {
    const notification = new Notification(notice.title, { body: notice.body, silent: false })
    notification.onclick = () => {
      window.focus()
      notification.close()
      openNotifiedConversation(notice.target.id)
    }
  } catch {
    // 系统通知不可用时只影响提示，应用内的状态仍然可见。
  }
}

export function showConversationNotification(title: string, body: string, conversationId: string): void {
  const notice: SystemNotice = {
    title,
    body,
    target: { kind: 'conversation', id: conversationId }
  }
  const bridge = window.antumi
  if (bridge?.notify) {
    void bridge.notify(notice).catch(() => showBrowserNotification(notice))
    return
  }
  showBrowserNotification(notice)
}

// 主进程的点击回调只注册一次；回调里重新读取 store，窗口重建或会话切换后仍指向最新状态。
export function startNotificationClicks(): () => void {
  const bridge = window.antumi
  if (!bridge?.onNotificationClick) return () => {}
  return bridge.onNotificationClick((target) => {
    const id = conversationTargetId(target)
    if (id) openNotifiedConversation(id)
  })
}
