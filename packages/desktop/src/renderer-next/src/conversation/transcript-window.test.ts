import { afterEach, describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import {
  DEFERRED_HEIGHT_CACHE_LIMIT,
  TRANSCRIPT_CHUNK_ITEMS,
  TRANSCRIPT_WINDOW_LIMIT,
  buildTranscriptChunks,
  clampTranscriptStart,
  deferredHeightOf,
  estimateDeferredHeight,
  olderTranscriptStart,
  readSavedTranscriptScroll,
  rememberDeferredHeight,
  resetDeferredHeights,
  sameChunkItems,
  liveTurnStart,
  transcriptTailStart,
  transcriptWindowRange,
  writeSavedTranscriptScroll
} from './transcript-window'

let sequence = 0
const base = (stageId: string) => ({ stageId, revision: 1, at: ++sequence })

function user(stageId: string, id = `u-${stageId}`): ChatItem {
  return { ...base(stageId), kind: 'user', id, text: `question ${stageId}`, images: [] }
}

function assistant(stageId: string, id = `a-${stageId}`): ChatItem {
  return { ...base(stageId), kind: 'assistant', id, text: `answer ${stageId}`, streaming: false }
}

function reasoning(stageId: string, id = `r-${stageId}`): ChatItem {
  return { ...base(stageId), kind: 'reasoning', id, text: `thought ${stageId}`, streaming: false }
}

function tool(stageId: string, id = `t-${stageId}`): ChatItem {
  return {
    ...base(stageId),
    kind: 'tool',
    id,
    name: 'Bash',
    title: 'pnpm test',
    description: null,
    input: null,
    status: 'done',
    output: 'ok',
    diffs: []
  }
}

function state(stageId: string, id = `s-${stageId}`): ChatItem {
  return {
    ...base(stageId),
    kind: 'state',
    id,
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
  }
}

function turn(stageId: string, id = `turn-${stageId}`): ChatItem {
  return { ...base(stageId), kind: 'turn', id, state: 'completed', error: null, durationMs: null }
}

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    }
  }
}

afterEach(() => resetDeferredHeights())

describe('transcriptWindowRange', () => {
  it('keeps a 10k-turn conversation bounded while following the tail and while reading history', () => {
    const items = Array.from({ length: 10_000 }, (_, index) => user(`stage-${index}`))
    const chunks = buildTranscriptChunks(items)
    expect(chunks).toHaveLength(10_000)

    const tail = transcriptWindowRange(chunks.length, null)
    expect(tail.end - tail.start).toBeLessThanOrEqual(TRANSCRIPT_WINDOW_LIMIT)
    expect(tail.end).toBe(10_000)

    const older = transcriptWindowRange(chunks.length, 100)
    expect(older).toEqual({ start: 100, end: 100 + TRANSCRIPT_WINDOW_LIMIT })
    expect(older.end - older.start).toBe(TRANSCRIPT_WINDOW_LIMIT)
  })
})

describe('buildTranscriptChunks', () => {
  it('keeps one turn in one chunk, including a run of tools and thoughts', () => {
    const items = [
      user('stage-1'),
      assistant('stage-1', 'a-1a'),
      tool('stage-1', 't-1a'),
      reasoning('stage-1', 'r-1a'),
      turn('stage-1'),
      user('stage-2'),
      assistant('stage-2')
    ]

    const chunks = buildTranscriptChunks(items)

    expect(chunks).toHaveLength(2)
    expect(chunks[0]?.items.map((item) => item.id)).toEqual(['u-stage-1', 'a-1a', 't-1a', 'r-1a', 'turn-stage-1'])
    expect(chunks[1]?.items.map((item) => item.id)).toEqual(['u-stage-2', 'a-stage-2'])
  })

  it('keeps stage metadata in the flow chunk without letting it open a turn', () => {
    const items = [state('meta', 's-0'), user('stage-1'), state('meta', 's-1'), assistant('stage-1')]

    const chunks = buildTranscriptChunks(items)

    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.stageId).toBe('stage-1')
    // state 不渲染，因此也不参与聊天查找的 id 列表。
    expect(chunks[0]?.itemIds).toEqual(['u-stage-1', 'a-stage-1'])
  })

  it('keeps keys unique when a stage reappears after another stage', () => {
    const chunks = buildTranscriptChunks([user('stage-a'), user('stage-b'), user('stage-a', 'u-stage-a-2')])

    expect(chunks).toHaveLength(3)
    expect(new Set(chunks.map((chunk) => chunk.key)).size).toBe(3)
  })

  it('reuses item arrays only when every entry is the same object', () => {
    const items = [user('stage-1'), assistant('stage-1')]
    expect(sameChunkItems(items, [...items])).toBe(true)
    expect(sameChunkItems(items, [items[0]!, { ...items[1]! }])).toBe(false)
  })

  it('splits a very long stage at message boundaries', () => {
    const items: ChatItem[] = [
      user('stage-1'),
      ...Array.from({ length: 400 }, (_, index) => assistant('stage-1', `a-${index}`)),
      turn('stage-1')
    ]
    const chunks = buildTranscriptChunks(items)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((chunk) => chunk.items.length <= TRANSCRIPT_CHUNK_ITEMS)).toBe(true)
    expect(chunks.flatMap((chunk) => chunk.items.map((item) => item.id))).toEqual(items.map((item) => item.id))
  })

  it('does not cut a run of tools when a long stage splits', () => {
    const tools = Array.from({ length: 200 }, (_, index) => tool('stage-1', `t-${index}`))
    const items: ChatItem[] = [user('stage-1'), ...tools, assistant('stage-1')]
    const chunks = buildTranscriptChunks(items)
    expect(chunks[0]?.items.filter((item) => item.kind === 'tool')).toHaveLength(200)
  })
})

describe('liveTurnStart', () => {
  it('treats only the unfinished turn as live, never a settled one before it', () => {
    const items = [
      user('stage-1', 'u-1'),
      tool('stage-1', 't-1'),
      turn('stage-1', 'turn-1'),
      user('stage-1', 'u-2'),
      tool('stage-1', 't-2')
    ]
    expect(liveTurnStart(items, true)).toBe(3)
    expect(liveTurnStart(items, false)).toBe(items.length)
  })

  it('keeps the first turn live from its start until it settles', () => {
    expect(liveTurnStart([user('stage-1', 'u-1'), tool('stage-1', 't-1')], true)).toBe(0)
  })
})

describe('transcript window calculation', () => {
  it('mounts only the latest six turns by default', () => {
    expect(transcriptTailStart(20)).toBe(14)
    expect(transcriptTailStart(6)).toBe(0)
    expect(transcriptTailStart(2)).toBe(0)
  })

  it('never windows past the tail window', () => {
    expect(clampTranscriptStart(0, 20)).toBe(0)
    expect(clampTranscriptStart(14, 20)).toBe(14)
    expect(clampTranscriptStart(19, 20)).toBe(14)
    expect(clampTranscriptStart(-4, 20)).toBe(0)
    expect(clampTranscriptStart(Number.NaN, 20)).toBe(14)
  })

  it('moves one overscan page older and stops at the first turn', () => {
    expect(olderTranscriptStart(null, 20)).toBe(8)
    expect(olderTranscriptStart(8, 20)).toBe(2)
    expect(olderTranscriptStart(2, 20)).toBe(0)
    expect(olderTranscriptStart(20, 20)).toBe(8)
  })

  it('bounds the first paint of a 200-turn conversation to the six-turn tail', () => {
    const items: ChatItem[] = []
    for (let index = 0; index < 200; index++) {
      items.push(user(`stage-${index}`, `u-${index}`), assistant(`stage-${index}`, `a-${index}`))
    }

    const chunks = buildTranscriptChunks(items)
    const start = transcriptTailStart(chunks.length)
    const mounted = chunks.slice(start)

    expect(chunks).toHaveLength(200)
    // Before the window this mounted all 400 flow items; the tail window mounts 12.
    expect(items).toHaveLength(400)
    expect(mounted).toHaveLength(6)
    expect(mounted.flatMap((chunk) => chunk.itemIds)).toHaveLength(12)
  })
})

describe('saved transcript scroll', () => {
  it('reads the legacy numeric offset', () => {
    const storage = memoryStorage({ 'assay.scroll.chat-1': '1234' })
    expect(readSavedTranscriptScroll(storage, 'chat-1')).toEqual({ top: 1234, key: null, offset: null })
  })

  it('round-trips a chunk anchor and its viewport offset', () => {
    const storage = memoryStorage()
    writeSavedTranscriptScroll(storage, 'chat-1', { top: 987, key: 'chunk:stage-3:a-3', offset: -12.6 })
    expect(readSavedTranscriptScroll(storage, 'chat-1')).toEqual({ top: 987, key: 'chunk:stage-3:a-3', offset: -13 })
  })

  it('drops malformed records instead of throwing', () => {
    const storage = memoryStorage({
      'assay.scroll.chat-1': '{not json',
      'assay.scroll.chat-2': JSON.stringify({ version: 2, top: -1 }),
      'assay.scroll.chat-3': JSON.stringify({ version: 2, top: 10, key: 'chunk:x', offset: null })
    })

    expect(readSavedTranscriptScroll(storage, 'chat-1')).toBeNull()
    expect(readSavedTranscriptScroll(storage, 'chat-2')).toBeNull()
    // 没有偏移的 key 无法定位，只保留绝对偏移。
    expect(readSavedTranscriptScroll(storage, 'chat-3')).toEqual({ top: 10, key: null, offset: null })
  })

  it('survives a blocked storage', () => {
    const blocked = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      }
    }
    expect(readSavedTranscriptScroll(blocked, 'chat-1')).toBeNull()
    expect(() => writeSavedTranscriptScroll(blocked, 'chat-1', { top: 1, key: null, offset: null })).not.toThrow()
  })
})

describe('deferred Markdown height cache', () => {
  it('keeps only measured positive heights and evicts the least recently used entry', () => {
    for (let index = 0; index < DEFERRED_HEIGHT_CACHE_LIMIT + 5; index++) {
      rememberDeferredHeight(`item-${index}`, 100 + index)
    }

    expect(deferredHeightOf('item-0')).toBe(0)
    expect(deferredHeightOf('item-5')).toBe(105)
    expect(deferredHeightOf(`item-${DEFERRED_HEIGHT_CACHE_LIMIT + 4}`)).toBe(
      100 + DEFERRED_HEIGHT_CACHE_LIMIT + 4
    )
  })

  it('ignores non-positive measurements and refreshes recency', () => {
    rememberDeferredHeight('a', 0)
    rememberDeferredHeight('a', Number.NaN)
    expect(deferredHeightOf('a')).toBe(0)

    rememberDeferredHeight('a', 120)
    rememberDeferredHeight('b', 80)
    rememberDeferredHeight('a', 130)
    for (let index = 0; index < DEFERRED_HEIGHT_CACHE_LIMIT - 1; index++) rememberDeferredHeight(`fill-${index}`, 50)

    // a 被重新测量过，应该比 b 更晚淘汰。
    expect(deferredHeightOf('b')).toBe(0)
    expect(deferredHeightOf('a')).toBe(130)
  })

  it('estimates a bounded placeholder height for unmeasured text', () => {
    expect(estimateDeferredHeight('')).toBe(40)
    expect(estimateDeferredHeight('one line')).toBeGreaterThanOrEqual(40)
    expect(estimateDeferredHeight('x'.repeat(50_000))).toBe(640)
  })
})
