import { useEffect, useRef } from 'react'
import type { Conversation } from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from './store'

export type Seen = {
  turn: string | undefined
  stage: string | undefined
  state: string | undefined
}

export type AgentNotice = {
  kind: 'waiting' | 'completed' | 'failed' | 'stopped'
  body: string
}

// 只声明通知判断读取的字段，测试可以用轻量对象构造。
export type NotifiedConversation = Pick<Conversation, 'taskId' | 'chat' | 'lastTurn'>

// 一次会话变化是否需要系统通知：
// - 进入等待优先，哪怕同一时刻还有别的状态；
// - 回合结束只认“运行中 → 空闲且换了 stage”，避免更新时间变化时重复提示；
// - 任务会话的“已完成”由“需要我”收件箱负责，这里返回 null，防止同一件事提示两次。
export function agentNoticeFor(prior: Seen, conversation: NotifiedConversation): AgentNotice | null {
  const turn = conversation.chat?.turn
  if (turn === 'awaiting' && prior.turn !== 'awaiting') {
    return { kind: 'waiting', body: 'Agent 正在等你回答或确认' }
  }
  const settled =
    prior.turn === 'running' &&
    turn === 'idle' &&
    conversation.lastTurn?.stageId !== prior.stage &&
    conversation.lastTurn?.state !== undefined
  if (!settled) return null
  if (conversation.taskId && conversation.lastTurn?.state === 'completed') return null
  const state = conversation.lastTurn?.state
  if (state === 'completed') return { kind: 'completed', body: '本轮已完成' }
  if (state === 'failed') return { kind: 'failed', body: '本轮失败' }
  return { kind: 'stopped', body: '本轮已停止' }
}

// Tells the user when a chat needs them or a turn settles while the window is in the background.
export function AgentNotifications() {
  const conversations = useCore((state) => state.conversations)
  const openChat = useShell((state) => state.openChat)
  const previous = useRef<Map<string, Seen> | null>(null)

  useEffect(() => {
    const next = new Map<string, Seen>()
    for (const conversation of conversations) {
      next.set(conversation.id, {
        turn: conversation.chat?.turn,
        stage: conversation.lastTurn?.stageId,
        state: conversation.lastTurn?.state
      })
    }
    const before = previous.current
    previous.current = next
    if (!before || document.hasFocus()) return
    if (typeof Notification === 'undefined' || Notification.permission === 'denied') return

    for (const conversation of conversations) {
      const prior = before.get(conversation.id)
      if (!prior) continue
      const notice = agentNoticeFor(prior, conversation)
      if (!notice) continue
      try {
        const notification = new Notification(conversation.title, { body: notice.body, silent: false })
        notification.onclick = () => {
          window.focus()
          notification.close()
          // 点通知直接回到出事的会话；core 未连接时 select 自己会安全返回。
          openChat(conversation.id)
          void useCore.getState().select(conversation.id)
        }
      } catch {
        // Notifications can be unavailable; the status in the app still says what happened.
      }
    }
  }, [conversations, openChat])

  return null
}
