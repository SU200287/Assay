import { afterEach, describe, expect, it, vi } from 'vitest'
import { useCore } from '../core/core'
import { cancelWaitingSend, interruptBeforeSend, requestStop, waitForStop } from './turn-control'

function start() {
  vi.useFakeTimers()
  const call = vi.fn(async (_method: string, _params: unknown) => ({}))
  useCore.setState({
    activeId: 'a',
    conversations: [{
      id: 'a',
      sessionId: 'session',
      chat: { turn: 'running', interruptTurnKey: 't1' }
    }] as never,
    rpc: { features: ['chat-interrupt-recovery', 'chat-interrupt-settle'], call } as never
  })
  return { call, chat: useCore.getState().conversations[0]!, rpc: useCore.getState().rpc! }
}

afterEach(() => {
  useCore.setState({ activeId: null, conversations: [], rpc: null })
  vi.useRealTimers()
})

describe('停止与下一轮隔离', () => {
  it('只允许一个等待发送，确认同一进程空闲后放行', async () => {
    const { chat, rpc } = start()
    await requestStop(chat)
    const pending = waitForStop(rpc, chat)
    await expect(waitForStop(rpc, chat)).rejects.toThrow('已有')
    useCore.setState({ conversations: [{ ...chat, chat: { turn: 'idle' } }] })
    await expect(pending).resolves.toBeUndefined()
  })

  it('撤回、换轮和断线都不会迟到发送', async () => {
    const { chat, rpc } = start()
    await requestStop(chat)
    const pending = waitForStop(rpc, chat)
    cancelWaitingSend(chat.id)
    await expect(pending).rejects.toThrow('撤回')
    const switched = waitForStop(rpc, chat)
    useCore.setState({ activeId: 'other' })
    useCore.setState({ activeId: chat.id })
    await expect(switched).rejects.toThrow('切换会话')
    const stale = waitForStop(rpc, chat)
    useCore.setState({ conversations: [{ ...chat, chat: { turn: 'running', interruptTurnKey: 't2' } }] })
    await expect(stale).rejects.toThrow('变化')
    useCore.setState({ conversations: [chat] })
    await requestStop(chat)
    const offline = waitForStop(rpc, chat)
    useCore.setState({ rpc: null })
    await expect(offline).rejects.toThrow('变化')
  })

  it('回执到达后仍抑制连按，只有显式强停才结束原进程', async () => {
    const { call, chat } = start()
    await requestStop(chat)
    await requestStop(chat)
    await requestStop(chat, 'force')
    expect(call).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1500)
    await requestStop(chat)
    expect(call).toHaveBeenCalledTimes(1)
    await requestStop(chat, 'force')
    expect(call).toHaveBeenLastCalledWith('conversations.stopInterruptedTurn', {
      id: 'a', sessionId: 'session', interruptTurnKey: 't1'
    })
  })

  it('切走再返回保留停止状态，换轮后拒绝旧操作', async () => {
    const { call, chat } = start()
    await requestStop(chat)
    useCore.setState({ activeId: 'b' })
    await vi.advanceTimersByTimeAsync(1500)
    await requestStop(chat, 'force')
    useCore.setState({ activeId: 'a' })
    await requestStop(chat)
    const next = { ...chat, chat: { turn: 'running' as const, interruptTurnKey: 't2' } }
    useCore.setState({ conversations: [next] })
    await requestStop(chat, 'force')
    expect(call).toHaveBeenCalledTimes(1)
    await requestStop(next)
    expect(call).toHaveBeenLastCalledWith('conversations.interrupt', {
      id: 'a', sessionId: 'session', interruptTurnKey: 't2'
    })
  })

  it('中断并发送有明确超时，迟到回执不会继续提交', async () => {
    const { call, chat, rpc } = start()
    let release = () => {}
    call.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({})
    }))
    const send = vi.fn()
    const result = interruptBeforeSend(rpc, chat).then(send)
    const failure = expect(result).rejects.toThrow('消息未发送')
    await vi.advanceTimersByTimeAsync(6500)
    await failure
    release()
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
  })

  it('中断回执到达时已切会话或换成新的空闲进程，不能继续提交', async () => {
    const { chat, rpc } = start()
    const switched = interruptBeforeSend(rpc, chat)
    useCore.setState({ activeId: 'other' })
    await expect(switched).rejects.toThrow('会话已变化')
    useCore.setState({ activeId: chat.id })
    const replaced = interruptBeforeSend(rpc, chat)
    useCore.setState({ conversations: [{ ...chat, sessionId: 'new', chat: { turn: 'idle' } }] })
    await expect(replaced).rejects.toThrow('进程已变化')
  })

  it('中断失败或等待期间换轮，均不能继续发送', async () => {
    const { call, chat, rpc } = start()
    call.mockRejectedValueOnce(new Error('取消失败'))
    await expect(interruptBeforeSend(rpc, chat)).rejects.toThrow('取消失败')
    const result = interruptBeforeSend(rpc, chat)
    useCore.setState({ conversations: [{ ...chat, chat: { turn: 'running', interruptTurnKey: 't2' } }] })
    await expect(result).rejects.toThrow('回合已变化')
  })
})
