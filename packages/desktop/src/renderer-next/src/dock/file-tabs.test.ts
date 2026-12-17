import { describe, expect, it } from 'vitest'
import {
  closedFile,
  EMPTY_EXPLORER_TABS,
  fileNameOf,
  filePathFromTabKey,
  fileTabKey,
  openedFile,
  patchedFile,
  type ExplorerFileTab,
  type ExplorerTabs
} from './file-tabs'

function tab(path: string, overrides: Partial<ExplorerFileTab> = {}): ExplorerFileTab {
  return {
    path,
    text: '',
    draft: '',
    mtimeMs: null,
    dirty: false,
    editing: false,
    binary: null,
    source: false,
    scrollTop: 0,
    scrollLeft: 0,
    ...overrides
  }
}

describe('openedFile', () => {
  it('appends a new file and makes it active', () => {
    const state = openedFile(EMPTY_EXPLORER_TABS, tab('/repo/a.ts', { text: 'a' }))

    expect(state.tabs.map((each) => each.path)).toEqual(['/repo/a.ts'])
    expect(state.active).toBe('/repo/a.ts')
  })

  it('switches to an already open file and keeps its draft, editing state and position', () => {
    const before: ExplorerTabs = {
      tabs: [
        tab('/repo/a.ts', {
          text: 'saved',
          draft: 'unsaved edit',
          dirty: true,
          editing: true,
          source: true,
          scrollTop: 120,
          scrollLeft: 4
        })
      ],
      active: '/repo/a.ts'
    }

    // 重新读取磁盘内容时 text 是新的保存基线，编辑器里的 draft 不能被覆盖。
    const next = openedFile(before, tab('/repo/a.ts', { text: 'reloaded from disk', mtimeMs: 9 }))

    expect(next.tabs).toHaveLength(1)
    expect(next.tabs[0]).toMatchObject({
      text: 'reloaded from disk',
      mtimeMs: 9,
      draft: 'unsaved edit',
      dirty: true,
      editing: true,
      source: true,
      scrollTop: 120,
      scrollLeft: 4
    })
    expect(next.active).toBe('/repo/a.ts')
  })

  it('keeps the other tabs and activates the newly opened one', () => {
    const first = openedFile(EMPTY_EXPLORER_TABS, tab('/repo/a.ts'))
    const next = openedFile(first, tab('/repo/b.ts'))

    expect(next.tabs.map((each) => each.path)).toEqual(['/repo/a.ts', '/repo/b.ts'])
    expect(next.active).toBe('/repo/b.ts')
  })
})

describe('closedFile', () => {
  it('selects the tab that took the closed one\'s place', () => {
    const state: ExplorerTabs = {
      tabs: [tab('/repo/a.ts'), tab('/repo/b.ts'), tab('/repo/c.ts')],
      active: '/repo/b.ts'
    }

    const next = closedFile(state, '/repo/b.ts')

    expect(next.tabs.map((each) => each.path)).toEqual(['/repo/a.ts', '/repo/c.ts'])
    expect(next.active).toBe('/repo/c.ts')
  })

  it('selects the previous tab when the last one closes', () => {
    const state: ExplorerTabs = {
      tabs: [tab('/repo/a.ts'), tab('/repo/b.ts'), tab('/repo/c.ts')],
      active: '/repo/c.ts'
    }

    expect(closedFile(state, '/repo/c.ts').active).toBe('/repo/b.ts')
  })

  it('keeps the active tab when another one closes', () => {
    const state: ExplorerTabs = {
      tabs: [tab('/repo/a.ts'), tab('/repo/b.ts'), tab('/repo/c.ts')],
      active: '/repo/c.ts'
    }

    const next = closedFile(state, '/repo/a.ts')

    expect(next.tabs.map((each) => each.path)).toEqual(['/repo/b.ts', '/repo/c.ts'])
    expect(next.active).toBe('/repo/c.ts')
  })

  it('removes a dirty tab and leaves no active tab when it was the only one', () => {
    const next = closedFile({ tabs: [tab('/repo/a.ts', { dirty: true, draft: 'unsaved' })], active: '/repo/a.ts' }, '/repo/a.ts')

    expect(next.tabs).toEqual([])
    expect(next.active).toBeNull()
  })
})

describe('patchedFile', () => {
  it('updates one tab in place', () => {
    const state: ExplorerTabs = { tabs: [tab('/repo/a.ts', { text: 'saved' })], active: '/repo/a.ts' }

    const next = patchedFile(state, '/repo/a.ts', { draft: 'edited', dirty: true })

    expect(next).not.toBe(state)
    expect(next.tabs[0]).toMatchObject({ text: 'saved', draft: 'edited', dirty: true })
  })

  it('ignores a patch for a tab that is already closed', () => {
    const state: ExplorerTabs = { tabs: [tab('/repo/a.ts')], active: '/repo/a.ts' }

    expect(patchedFile(state, '/repo/missing.ts', { dirty: true })).toBe(state)
  })
})

describe('file tab identity', () => {
  it('round-trips Windows and POSIX paths through the DOM-safe tab key', () => {
    for (const path of ['C:\\repo\\src\\a.ts', '/repo/带 空格/文件.cs', '/repo/a:b.ts']) {
      const key = fileTabKey(path)

      expect(key).not.toContain('\\')
      expect(key).not.toContain(' ')
      expect(filePathFromTabKey(key)).toBe(path)
    }
    expect(filePathFromTabKey('git')).toBeNull()
    expect(filePathFromTabKey('file:%E0%A4%A')).toBeNull()
  })

  it('uses the last path segment as the tab label', () => {
    expect(fileNameOf('C:\\repo\\src\\a.ts')).toBe('a.ts')
    expect(fileNameOf('/repo/b.cs')).toBe('b.cs')
    expect(fileNameOf('')).toBe('')
  })
})
