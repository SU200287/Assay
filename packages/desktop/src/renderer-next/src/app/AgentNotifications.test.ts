import { describe, expect, it } from 'vitest'
import { agentNoticeFor, type NotifiedConversation, type Seen } from './AgentNotifications'

function prior(overrides: Partial<Seen> = {}): Seen {
  return { turn: 'idle', stage: undefined, state: undefined, ...overrides }
}

function conversation(overrides: Partial<NotifiedConversation> = {}): NotifiedConversation {
  return {
    taskId: null,
    chat: { turn: 'idle' },
    lastTurn: null,
    ...overrides
  }
}

describe('agentNoticeFor', () => {
  it('notifies once when a chat starts waiting', () => {
    expect(
      agentNoticeFor(prior({ turn: 'running' }), conversation({ chat: { turn: 'awaiting' } }))
    ).toMatchObject({ kind: 'waiting', body: 'Agent 正在等你回答或确认' })
  })

  it('does not repeat a notification while the chat stays waiting', () => {
    expect(
      agentNoticeFor(prior({ turn: 'awaiting' }), conversation({ chat: { turn: 'awaiting' } }))
    ).toBeNull()
  })

  it('notifies when a free chat settles completed', () => {
    expect(
      agentNoticeFor(
        prior({ turn: 'running', stage: 'stage-1' }),
        conversation({ lastTurn: { stageId: 'stage-2', id: 'turn-2', state: 'completed' } })
      )
    ).toMatchObject({ kind: 'completed', body: '本轮已完成' })
  })

  it('leaves a task completion to the needs inbox', () => {
    expect(
      agentNoticeFor(
        prior({ turn: 'running', stage: 'stage-1' }),
        conversation({
          taskId: 'task-1',
          lastTurn: { stageId: 'stage-2', id: 'turn-2', state: 'completed' }
        })
      )
    ).toBeNull()
  })

  it('still notifies a task chat that failed', () => {
    expect(
      agentNoticeFor(
        prior({ turn: 'running', stage: 'stage-1' }),
        conversation({
          taskId: 'task-1',
          lastTurn: { stageId: 'stage-2', id: 'turn-2', state: 'failed' }
        })
      )
    ).toMatchObject({ kind: 'failed', body: '本轮失败' })
  })

  it('reports an interrupted turn as stopped', () => {
    expect(
      agentNoticeFor(
        prior({ turn: 'running', stage: 'stage-1' }),
        conversation({ lastTurn: { stageId: 'stage-2', id: 'turn-2', state: 'interrupted' } })
      )
    ).toMatchObject({ kind: 'stopped', body: '本轮已停止' })
  })

  it('ignores updates that did not finish a new stage', () => {
    expect(
      agentNoticeFor(
        prior({ turn: 'running', stage: 'stage-1' }),
        conversation({ lastTurn: { stageId: 'stage-1', id: 'turn-1', state: 'completed' } })
      )
    ).toBeNull()
    expect(
      agentNoticeFor(
        prior({ turn: 'idle', stage: 'stage-1' }),
        conversation({ lastTurn: { stageId: 'stage-2', id: 'turn-2', state: 'completed' } })
      )
    ).toBeNull()
  })
})
