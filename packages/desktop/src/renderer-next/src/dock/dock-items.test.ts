import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { createDockStageSelector, dockItemsOf } from './dock-items'

// 选择器每次返回新数组会让 useSyncExternalStore 认为快照一直在变：
// 新会话首屏条目到达前，右栏会因此无限重渲染（React #185）。
describe('dock items snapshot', () => {
  it('shares one empty array while the active chat has no loaded items', () => {
    expect(dockItemsOf(null, {})).toBe(dockItemsOf('chat-a', {}))
    expect(dockItemsOf('chat-a', {})).toBe(dockItemsOf('chat-b', {}))
  })

  it('passes through the cached items array unchanged', () => {
    const items: ChatItem[] = []
    expect(dockItemsOf('chat-a', { 'chat-a': items })).toBe(items)
  })

  it('复用纯正文增量的快照，保留工具更新、流结束和跨阶段切换', () => {
    const select = createDockStageSelector()
    const base = { stageId: 'a', at: 1, revision: 1 }
    const tool: ChatItem = {
      ...base,
      kind: 'tool',
      id: 'edit',
      name: 'Edit',
      title: '修改文件',
      description: null,
      input: null,
      status: 'running',
      output: '',
      diffs: []
    }
    const reply: ChatItem = { ...base, kind: 'assistant', id: 'r', text: 'A', streaming: true }
    const initial = select([tool, reply])
    expect(select([tool, { ...reply, text: 'AB' }])).toBe(initial)
    const done = select([{ ...tool, status: 'done' }, reply])
    expect(done.tools[0]?.status).toBe('done')
    const ended = select([...done.tools, { ...reply, streaming: false }])
    expect(ended.streaming).toBe(false)
    expect(ended.tools).toBe(done.tools)
    const next = select([tool, reply, { ...reply, stageId: 'b', id: 'b', streaming: false }])
    expect(next).toMatchObject({ stageId: 'b', tools: [], streaming: false })
    const replay = select([tool, { ...reply, stageId: 'b' }, { ...tool, id: 'edit-2' }])
    expect(replay.tools.map((item) => item.id)).toEqual(['edit', 'edit-2'])
    const empty = select([])
    expect(empty.tools).toEqual([])
    expect(empty.stageId).toBeUndefined()
    expect(select([])).toBe(empty)
  })

  it('只展示当前阶段最后一轮的结果', () => {
    const select = createDockStageSelector()
    const turn: ChatItem = {
      kind: 'turn',
      stageId: 'a',
      id: 'turn-1',
      at: 1,
      revision: 1,
      state: 'failed',
      durationMs: 100,
      error: null
    }
    expect(select([turn, { ...turn, id: 'turn-2', state: 'interrupted' }]).latestTurn?.id).toBe('turn-2')
    expect(select([turn]).latestTurn).toBe(turn)
  })
})
