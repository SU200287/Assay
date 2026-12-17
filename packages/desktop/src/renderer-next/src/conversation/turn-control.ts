import { create } from 'zustand'
import type { Conversation, RpcConnection } from '@antumi/protocol'
import { useCore } from '../core/core'
import { withinTimeLimit } from '../core/timeout'

/** 请求回执只表示指令已接收，回合终态由会话通知决定。 */
type Attempt = {
  key: string
  phase: 'waiting' | 'slow' | 'forcing' | 'failed'
  error?: string
}
const useAttempts = create<Record<string, Attempt | undefined>>(() => ({}))

function turnKey(conversation: Conversation): string {
  return JSON.stringify([
    conversation.id,
    conversation.sessionId,
    conversation.chat?.interruptTurnKey ?? conversation.chat?.turnStartedAt ?? conversation.lastTurn?.id
  ])
}

export function useStopAttempt(conversation?: Conversation) {
  return useAttempts((state) => {
    if (!conversation) return undefined
    const attempt = state[conversation.id]
    return attempt?.key === turnKey(conversation) ? attempt : undefined
  })
}

function sameTurn(conversation: Conversation): boolean {
  const current = useCore.getState().conversations.find((item) => item.id === conversation.id)
  return Boolean(current?.chat && current.chat.turn !== 'idle' && turnKey(current) === turnKey(conversation))
}

/** 同一回合各入口共享一次请求。再次按 Esc 不会触发进程级操作。 */
export async function requestStop(conversation: Conversation, action: 'stop' | 'retry' | 'force' = 'stop') {
  const { id } = conversation
  const key = turnKey(conversation)
  const previous = useAttempts.getState()[id]
  const existing = previous?.key === key ? previous : undefined
  if (action === 'stop' && existing && existing.phase !== 'failed') return
  if (action !== 'stop' && existing?.phase !== 'slow' && existing?.phase !== 'failed') return
  const state = useCore.getState()
  if (state.activeId !== id || !sameTurn(conversation)) return
  const force = action === 'force'
  const connection = state.rpc
  let attempt: Attempt = { key, phase: force ? 'forcing' : 'waiting' }
  const current = () => useAttempts.getState()[id] === attempt
  function update(next: Attempt) {
    attempt = next
    useAttempts.setState({ [id]: next })
  }
  update(attempt)
  const timer = setTimeout(() => {
    if (current()) update({ key, phase: 'slow' })
  }, force ? 30_000 : 1500)
  const release = useCore.subscribe((next) => {
    if (!current() || !sameTurn(conversation) || (connection && next.rpc !== connection)) clear()
  })
  const superseded = useAttempts.subscribe(() => {
    if (!current()) clear()
  })
  function clear() {
    clearTimeout(timer)
    release()
    superseded()
    if (current()) useAttempts.setState({ [id]: undefined })
  }
  try {
    if (!connection) await state.connect(5)
    // 连接恢复期间可能切换了会话或进程，绝不把原操作应用到新目标。
    if (!current() || useCore.getState().activeId !== id || !sameTurn(conversation)) {
      clear()
      return
    }
    await useCore.getState().stop(force)
  } catch (error) {
    if (!current()) return
    clearTimeout(timer)
    update({ key, phase: 'failed', error: error instanceof Error ? error.message : String(error) })
  }
}

/** 等待只占用本地草稿。未确认空闲前不加入旧回合队列，避免中断把新消息挂起。 */
const useWaiting = create<Record<string, (() => void) | undefined>>(() => ({}))

export function useWaitingSend(id?: string | null): boolean {
  return useWaiting((state) => Boolean(id && state[id]))
}

export function cancelWaitingSend(id: string): void {
  useWaiting.getState()[id]?.()
}

export function waitForStop(rpc: RpcConnection, conversation: Conversation): Promise<void> {
  const { id, sessionId } = conversation
  if (useWaiting.getState()[id]) return Promise.reject(new Error('已有一条消息等待停止'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish('停止超时，草稿已保留'), 30_000)
    const release = useCore.subscribe(check)
    const releaseAttempt = useAttempts.subscribe(check)
    function finish(error?: string) {
      clearTimeout(timer)
      release()
      releaseAttempt()
      useWaiting.setState({ [id]: undefined })
      if (error) reject(new Error(error))
      else resolve()
    }
    function check() {
      const state = useCore.getState()
      const current = state.conversations.find((item) => item.id === id)
      if (state.activeId !== id) {
        finish('已切换会话，草稿已保留')
      } else if (rpc !== state.rpc || !current?.chat || !sessionId || current.sessionId !== sessionId) {
        finish('连接或进程已变化，草稿已保留')
      } else if (current.chat.turn === 'idle') {
        finish()
      } else if (!sameTurn(conversation) || useAttempts.getState()[id]?.phase === 'failed') {
        finish('停止失败或回合已变化，草稿已保留')
      }
    }
    useWaiting.setState({ [id]: () => finish('已撤回，草稿已保留') })
    check()
  })
}

/** 两个“中断并发送”入口都必须等到 core 确认空闲才可提交。 */
export async function interruptBeforeSend(rpc: RpcConnection, conversation: Conversation): Promise<void> {
  const { id, sessionId, chat } = conversation
  if (rpc !== useCore.getState().rpc || useCore.getState().activeId !== id || !sameTurn(conversation)) {
    throw new Error('当前回合已变化，请检查后再发送')
  }
  const target = sessionId && chat?.interruptTurnKey
    ? { sessionId, interruptTurnKey: chat.interruptTurnKey }
    : {}
  await withinTimeLimit(
    rpc.call('conversations.interrupt', { id, ...target, settle: true }),
    6500,
    '还未确认停止，消息未发送，请检查后重试'
  )
  const state = useCore.getState()
  if (rpc !== state.rpc) throw new Error('连接已变化，消息未发送')
  if (state.activeId !== id) throw new Error('会话已变化，消息未发送')
  const next = state.conversations.find((item) => item.id === id)
  // 原进程退出允许走既有重启逻辑，已有替代进程则不能向它投递旧消息。
  if (next?.sessionId && next.sessionId !== sessionId) {
    throw new Error('进程已变化，消息未发送')
  }
  if (!next || (next.chat && next.chat.turn !== 'idle' && !sameTurn(conversation))) {
    throw new Error('当前回合已变化，请检查后再发送')
  }
}
