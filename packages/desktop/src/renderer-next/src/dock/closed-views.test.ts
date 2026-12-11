import { beforeEach, describe, expect, it } from 'vitest'
import {
  capClosedViews,
  CLOSED_VIEWS_PER_CONVERSATION,
  CLOSED_VIEWS_STORAGE_KEY,
  CLOSED_VIEWS_TOTAL,
  closedViewsFor,
  focusForClosedView,
  forgetClosedView,
  forgetClosedViewsForConversation,
  parseClosedViews,
  pruneClosedViews,
  rememberClosedView,
  requestFileRestore,
  takeFileRestore,
  useClosedViews,
  useFileRestoreRequest,
  type ClosedViewEntry
} from './closed-views'

function fileDraft(conversationId: string, path: string) {
  return {
    kind: 'file' as const,
    conversationId,
    path,
    scrollTop: 12,
    scrollLeft: 3,
    source: false
  }
}

function diffDraft(conversationId: string, path: string) {
  return {
    kind: 'diff' as const,
    conversationId,
    project: '/repo',
    path,
    diffKey: 'worktree'
  }
}

function entry(id: string, conversationId: string, closedAt: number): ClosedViewEntry {
  return {
    id,
    conversationId,
    kind: 'file',
    closedAt,
    path: `/repo/${id}.ts`,
    scrollTop: 0,
    scrollLeft: 0,
    source: false
  }
}

beforeEach(() => {
  useClosedViews.setState({ entries: [] })
  useFileRestoreRequest.setState({})
})

describe('closed view stack', () => {
  it('keeps the newest entry first and replaces the same target', () => {
    rememberClosedView(fileDraft('c1', '/repo/a.ts'))
    rememberClosedView(fileDraft('c1', '/repo/b.ts'))
    const again = rememberClosedView(fileDraft('c1', '/repo/a.ts'))

    expect(closedViewsFor('c1')).toHaveLength(2)
    expect(closedViewsFor('c1').map((each) => each.path)).toEqual(['/repo/a.ts', '/repo/b.ts'])
    expect(closedViewsFor('c1')[0]?.id).toBe(again)
  })

  it('treats the same file in different conversations as different targets', () => {
    rememberClosedView(fileDraft('c1', '/repo/a.ts'))
    rememberClosedView(fileDraft('c2', '/repo/a.ts'))

    expect(closedViewsFor('c1')).toHaveLength(1)
    expect(closedViewsFor('c2')).toHaveLength(1)
  })

  it('caps each conversation and the whole stack', () => {
    for (let index = 0; index < CLOSED_VIEWS_PER_CONVERSATION + 5; index++) {
      rememberClosedView(fileDraft('c1', `/repo/a-${index}.ts`))
    }
    expect(closedViewsFor('c1')).toHaveLength(CLOSED_VIEWS_PER_CONVERSATION)
    expect(closedViewsFor('c1')[0]?.path).toBe(`/repo/a-${CLOSED_VIEWS_PER_CONVERSATION + 4}.ts`)

    const many = Array.from({ length: CLOSED_VIEWS_TOTAL + 25 }, (_, index) =>
      entry(`e${index}`, `c${index % 6}`, CLOSED_VIEWS_TOTAL + 25 - index)
    )
    const capped = capClosedViews(many)
    expect(capped).toHaveLength(CLOSED_VIEWS_TOTAL)
    const perConversation = new Map<string, number>()
    for (const each of capped) {
      const count = (perConversation.get(each.conversationId) ?? 0) + 1
      expect(count).toBeLessThanOrEqual(CLOSED_VIEWS_PER_CONVERSATION)
      perConversation.set(each.conversationId, count)
    }
  })

  it('forgets one entry or every entry of a conversation', () => {
    const keep = rememberClosedView(fileDraft('c1', '/repo/a.ts'))
    rememberClosedView(fileDraft('c1', '/repo/b.ts'))
    rememberClosedView(fileDraft('c2', '/repo/c.ts'))

    forgetClosedView(keep)
    expect(closedViewsFor('c1').map((each) => each.path)).toEqual(['/repo/b.ts'])

    forgetClosedViewsForConversation('c1')
    expect(closedViewsFor('c1')).toEqual([])
    expect(closedViewsFor('c2')).toHaveLength(1)
  })

  it('prunes entries whose conversation is gone', () => {
    rememberClosedView(fileDraft('c1', '/repo/a.ts'))
    rememberClosedView(fileDraft('c2', '/repo/b.ts'))
    rememberClosedView(diffDraft('c2', 'src/b.ts'))

    pruneClosedViews(new Set(['c2']))

    expect(closedViewsFor('c1')).toEqual([])
    expect(closedViewsFor('c2')).toHaveLength(2)
  })
})

describe('parseClosedViews', () => {
  it('drops malformed saved entries and keeps valid history', () => {
    const parsed = parseClosedViews({
      version: 1,
      entries: [
        null,
        {},
        { id: 'x', conversationId: 'c1', kind: 'file', closedAt: 1, path: 42 },
        { id: 'y', conversationId: 'c1', kind: 'nope', closedAt: 1, path: '/repo/a.ts' },
        { id: 'z', conversationId: 'c1', kind: 'file', closedAt: 1, path: '/repo/a.ts', scrollTop: -1 },
        {
          id: 'diff',
          conversationId: 'c2',
          kind: 'diff',
          closedAt: 2,
          path: 'src/app.ts',
          project: '/repo',
          diffKey: 'worktree',
          line: 12,
          side: 'old'
        }
      ]
    })

    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({ id: 'z', path: '/repo/a.ts', scrollTop: 0, scrollLeft: 0 })
    expect(parsed[1]).toMatchObject({ id: 'diff', line: 12, side: 'old', kind: 'diff' })
  })

  it('accepts a bare array and enforces the caps', () => {
    const entries = Array.from({ length: 30 }, (_, index) => entry(`e${index}`, 'c1', 30 - index))
    expect(parseClosedViews(entries)).toHaveLength(CLOSED_VIEWS_PER_CONVERSATION)
    expect(parseClosedViews(null)).toEqual([])
    expect(parseClosedViews({})).toEqual([])
  })
})

describe('focusForClosedView', () => {
  it('uses the new side by default and the old side for deleted rows', () => {
    const base = {
      id: 'a',
      conversationId: 'c1',
      kind: 'diff' as const,
      closedAt: 1,
      path: 'src/a.ts',
      project: '/repo',
      diffKey: 'worktree'
    }
    expect(focusForClosedView({ ...base, line: 7 })).toEqual({ newNo: 7, oldNo: null })
    expect(focusForClosedView({ ...base, line: 7, side: 'old' })).toEqual({ newNo: null, oldNo: 7 })
    expect(focusForClosedView(base)).toBeNull()
  })
})

describe('file restore requests', () => {
  it('hands a request to the matching conversation once', () => {
    const id = rememberClosedView(fileDraft('c1', '/repo/a.ts'))
    const wanted = closedViewsFor('c1')[0]
    if (!wanted || wanted.kind !== 'file') throw new Error('missing entry')
    requestFileRestore(wanted)

    expect(takeFileRestore('c2', id)).toBeNull()
    expect(takeFileRestore('c1', 'other')).toBeNull()
    expect(takeFileRestore('c1', id)).toMatchObject({ id, path: '/repo/a.ts' })
    expect(takeFileRestore('c1', id)).toBeNull()
  })
})

describe('closed view persistence', () => {
  it('writes a bounded stack so it can be restored after a restart', () => {
    const values = new Map<string, string>()
    const fake = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
      clear: () => values.clear(),
      key: () => null,
      length: 0
    }
    Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true })
    try {
      for (let index = 0; index < CLOSED_VIEWS_PER_CONVERSATION + 5; index++) {
        rememberClosedView(fileDraft('c1', `/repo/a-${index}.ts`))
      }
      const raw = values.get(CLOSED_VIEWS_STORAGE_KEY)
      const saved: unknown = raw ? JSON.parse(raw) : null
      const restored = parseClosedViews(saved)
      expect(restored).toHaveLength(CLOSED_VIEWS_PER_CONVERSATION)
      expect(restored[0]?.path).toBe(`/repo/a-${CLOSED_VIEWS_PER_CONVERSATION + 4}.ts`)
    } finally {
      Reflect.deleteProperty(globalThis, 'localStorage')
    }
  })
})
