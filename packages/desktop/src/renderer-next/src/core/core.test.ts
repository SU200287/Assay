import { describe, expect, it } from 'vitest'
import { conversationRunState, hasEarlierChatPage } from './core'

const settled = (state: 'completed' | 'interrupted' | 'failed') => ({
  stageId: 'stage-1',
  id: 'turn-1',
  state
})

describe('conversationRunState', () => {
  it('keeps a running turn above the last settled turn', () => {
    expect(
      conversationRunState({ starting: false, chat: { turn: 'running' }, lastTurn: settled('completed') })
    ).toEqual({ state: 'run', label: '执行中' })
  })

  it('separates starting a warmed agent from a turn at work', () => {
    expect(
      conversationRunState({ starting: true, chat: { turn: 'idle' }, lastTurn: null })
    ).toEqual({ state: 'run', label: '启动中' })
    expect(
      conversationRunState({ starting: true, chat: { turn: 'running' }, lastTurn: null })
    ).toEqual({ state: 'run', label: '执行中' })
  })

  it('shows waiting for an answer above the last settled turn', () => {
    expect(
      conversationRunState({ starting: false, chat: { turn: 'awaiting' }, lastTurn: settled('completed') })
    ).toEqual({ state: 'wait', label: '等你回答' })
  })

  it('does not call an interrupted turn completed', () => {
    expect(
      conversationRunState({ starting: false, chat: { turn: 'idle' }, lastTurn: settled('interrupted') })
    ).toEqual({ state: 'wait', label: '已停止' })
    expect(
      conversationRunState({ starting: false, chat: { turn: 'idle' }, lastTurn: settled('failed') })
    ).toEqual({ state: 'wait', label: '本轮失败' })
  })

  it('reports an idle conversation with no observed turn', () => {
    expect(conversationRunState({ starting: false, chat: { turn: 'idle' }, lastTurn: null })).toEqual({
      state: 'idle',
      label: '空闲'
    })
  })
})

describe('hasEarlierChatPage', () => {
  it('follows the item cursor when the page uses one', () => {
    expect(hasEarlierChatPage({ before: 'stage-1', cursor: 'cursor' })).toBe(true)
    // 读完时 cursor 是 null；before 仍留着最后一个 stage，不能再当成还有旧页。
    expect(hasEarlierChatPage({ before: 'stage-1', cursor: null })).toBe(false)
  })

  it('falls back to the stage cursor for an older core', () => {
    expect(hasEarlierChatPage({ before: 'stage-1' })).toBe(true)
    expect(hasEarlierChatPage({ before: null })).toBe(false)
    expect(hasEarlierChatPage(undefined)).toBe(false)
  })
})
