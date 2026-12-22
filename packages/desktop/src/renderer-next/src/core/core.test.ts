import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { conversationRunState, hasEarlierChatPage, resolveSelectedChatPage, useCore } from './core'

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

describe('resolveSelectedChatPage', () => {
  const base = (id: string, at: number) => ({ id, stageId: 'stage-1', revision: 1, at })
  const user = (id: string, at: number): ChatItem => ({ ...base(id, at), kind: 'user', text: id, images: [] })
  const tool = (id: string, at: number): ChatItem => ({
    ...base(id, at),
    kind: 'tool',
    name: 'Bash',
    title: id,
    description: null,
    input: null,
    status: 'done',
    output: '',
    diffs: []
  })
  const state = (at: number): ChatItem => ({
    ...base('state', at),
    kind: 'state',
    permissionMode: null,
    permissionModes: [],
    model: null,
    models: [],
    effort: null,
    context: null,
    todos: [],
    activity: null,
    turnUsage: null,
    queued: null,
    queue: [],
    steerable: false,
    commands: []
  })

  it('adopts the fresh tail cursor when the retained snapshot only holds metadata', () => {
    const tail = [state(1), tool('t-2', 20), user('u-3', 30)]
    const selected = resolveSelectedChatPage({
      currentItems: [state(1)],
      pageItems: tail,
      pageToken: { before: 'stage-1', cursor: 'fresh' },
      retainedToken: { before: null, cursor: null },
      reset: false
    })

    expect(selected.items.map((item) => item.id)).toEqual(['state', 't-2', 'u-3'])
    expect(selected.token).toEqual({ before: 'stage-1', cursor: 'fresh' })
  })

  it('keeps a complete cached history and its exhausted cursor', () => {
    const current = [state(1), user('u-1', 10), tool('t-2', 20), user('u-3', 30)]
    const tail = [tool('t-2', 20), user('u-3', 30)]
    const selected = resolveSelectedChatPage({
      currentItems: current,
      pageItems: tail,
      pageToken: { before: 'stage-1', cursor: 'fresh' },
      retainedToken: { before: null, cursor: null },
      reset: false
    })

    expect(selected.items.map((item) => item.id)).toEqual(['state', 'u-1', 't-2', 'u-3'])
    expect(selected.token).toEqual({ before: null, cursor: null })
  })

  it('keeps the older page cursor of retained history that already extends past the tail', () => {
    const current = [user('u-1', 10), user('u-3', 30)]
    const selected = resolveSelectedChatPage({
      currentItems: current,
      pageItems: [user('u-3', 30)],
      pageToken: { before: 'stage-1', cursor: 'fresh' },
      retainedToken: { before: 'stage-1', cursor: 'older' },
      reset: false
    })

    expect(selected.items.map((item) => item.id)).toEqual(['u-1', 'u-3'])
    expect(selected.token.cursor).toBe('older')
  })

  it('drops a stale snapshot that no longer connects to the fresh tail', () => {
    const selected = resolveSelectedChatPage({
      currentItems: [state(1), user('u-old', 10)],
      pageItems: [state(1), tool('t-new', 40), user('u-new', 50)],
      pageToken: { before: 'stage-1', cursor: 'fresh' },
      retainedToken: { before: 'stage-1', cursor: 'stale' },
      reset: false
    })

    expect(selected.items.map((item) => item.id)).toEqual(['state', 't-new', 'u-new'])
    expect(selected.token.cursor).toBe('fresh')
  })

  it('starts from the fresh tail when retrying or after a gap jump', () => {
    const selected = resolveSelectedChatPage({
      currentItems: [user('u-1', 10)],
      pageItems: [tool('t-2', 20)],
      pageToken: { before: 'stage-1', cursor: null },
      retainedToken: { before: 'stage-1', cursor: 'old' },
      reset: true
    })

    expect(selected.items.map((item) => item.id)).toEqual(['t-2'])
    expect(selected.token).toEqual({ before: 'stage-1', cursor: null })
  })
})

describe('stopping a turn', () => {
  const connected = (calls: Array<{ method: string; params: unknown }>, answer: () => Promise<unknown> = async () => ({})) => {
    useCore.setState({
      activeId: 'chat-1',
      rpc: {
        features: ['chat-interrupt-recovery'],
        call: (method: string, params: unknown) => {
          calls.push({ method, params })
          return answer()
        }
      } as never
    })
  }

  afterEach(() => {
    useCore.setState({ rpc: null, activeId: null, conversations: [] })
    vi.useRealTimers()
  })

  it('ends the turn first so the agent stays for the next message', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    connected(calls)

    await useCore.getState().stop()

    expect(calls).toEqual([{ method: 'conversations.interrupt', params: { id: 'chat-1' } }])
  })

  it('never escalates an unscoped stop', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    connected(calls)
    await expect(useCore.getState().stop(true)).rejects.toThrow('无法安全地强制停止')
    expect(calls).toEqual([])
  })

  it('binds explicit escalation to the original agent and turn', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    connected(calls)
    const target = { id: 'chat-1', sessionId: 'session-1', interruptTurnKey: '1' }
    useCore.setState({
      conversations: [
        { id: target.id, sessionId: target.sessionId, chat: { turn: 'running', interruptTurnKey: '1' } }
      ] as never
    })
    await useCore.getState().stop(true)
    expect(calls).toEqual([{ method: 'conversations.stopInterruptedTurn', params: target }])
  })

  it('interrupts the turn that was running when Stop was pressed', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    connected(calls)
    useCore.setState({
      conversations: [
        { id: 'chat-1', sessionId: 'session-1', chat: { turn: 'running', interruptTurnKey: 'turn-key-1' } }
      ] as never
    })

    await useCore.getState().stop()

    expect(calls).toEqual([
      {
        method: 'conversations.interrupt',
        params: { id: 'chat-1', sessionId: 'session-1', interruptTurnKey: 'turn-key-1' }
      }
    ])
  })

  it('gives up on a stop core never answers instead of leaving the button held', async () => {
    vi.useFakeTimers()
    connected([], () => new Promise(() => {}))

    const stopping = useCore.getState().stop()
    const rejected = expect(stopping).rejects.toThrow('停止请求超时')
    await vi.advanceTimersByTimeAsync(15_000)
    await rejected
  })

  it('says so when there is no connection left to stop through', async () => {
    useCore.setState({ rpc: null, activeId: 'chat-1' })
    await expect(useCore.getState().stop()).rejects.toThrow('core 未连接')
  })
})

describe('resyncing a conversation after missed notifications', () => {
  afterEach(() => {
    useCore.setState({ rpc: null, activeId: null, itemsByConversation: {}, chatSequences: {}, selectingId: null })
  })

  it('resumes from the last sequence and merges the missed items', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    const current = {
      id: 'u:1',
      stageId: 'stage-1',
      revision: 1,
      at: 1,
      kind: 'user',
      text: 'hi',
      images: []
    }
    const updated = { ...current, revision: 2 }
    const missed = {
      id: 'a:1',
      stageId: 'stage-1',
      revision: 1,
      at: 2,
      kind: 'assistant',
      text: 'reply',
      streaming: false
    }
    useCore.setState({
      activeId: 'chat-1',
      itemsByConversation: { 'chat-1': [current as never] },
      chatSequences: { 'chat-1': 12 },
      rpc: {
        instance: 'core-1',
        features: ['chat-item-cursor', 'chat-resume'],
        call: (method: string, params: unknown) => {
          calls.push({ method, params })
          return Promise.resolve({ items: [updated, missed], before: null, cursor: null, sequence: 14 })
        }
      } as never
    })

    await useCore.getState().resyncChat('chat-1')

    expect(calls).toEqual([
      {
        method: 'conversations.watchChat',
        params: { id: 'chat-1', limit: 120, cursorMode: true, afterSequence: 12 }
      }
    ])
    const items = useCore.getState().itemsByConversation['chat-1'] ?? []
    expect(items.map((item) => item.id)).toEqual(['u:1', 'a:1'])
    expect(items[0]?.revision).toBe(2)
    expect(useCore.getState().chatSequences['chat-1']).toBe(14)
  })

  it('leaves a conversation that was never opened to select', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    useCore.setState({
      activeId: 'chat-1',
      itemsByConversation: {},
      rpc: {
        instance: 'core-1',
        features: ['chat-item-cursor', 'chat-resume'],
        call: (method: string, params: unknown) => {
          calls.push({ method, params })
          return Promise.resolve({ items: [], before: null, cursor: null })
        }
      } as never
    })

    await useCore.getState().resyncChat('chat-1')

    expect(calls).toHaveLength(1)
    expect(useCore.getState().itemsByConversation['chat-1']).toBeUndefined()
  })
})

describe('locally added projects', () => {
  const storage = () => {
    const values = new Map<string, string>()
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
      clear: () => values.clear()
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    useCore.setState({ recentProjects: [], rpc: null })
  })

  it('persists a project added without creating a chat', () => {
    vi.stubGlobal('localStorage', storage())
    useCore.getState().rememberProject('D:\\code\\App')
    useCore.getState().rememberProject('d:/code/app/')
    expect(useCore.getState().recentProjects).toEqual(['D:\\code\\App'])
    expect(JSON.parse(localStorage.getItem('assay.addedProjects') ?? '[]')).toEqual(['D:\\code\\App'])
  })

  it('forgets the locally added copy with the project', async () => {
    vi.stubGlobal('localStorage', storage())
    useCore.getState().rememberProject('D:\\code\\App')
    useCore.setState({
      rpc: {
        features: [],
        call: (method: string) => {
          expect(method).toBe('projects.forget')
          return Promise.resolve({ ok: true })
        }
      } as never
    })
    await useCore.getState().forgetProject('d:/code/app/')
    expect(useCore.getState().recentProjects).toEqual([])
    expect(JSON.parse(localStorage.getItem('assay.addedProjects') ?? '[]')).toEqual([])
  })
})
