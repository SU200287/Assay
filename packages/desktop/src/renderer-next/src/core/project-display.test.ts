import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_PROJECT_NAME,
  displayNameOf,
  normalizeProjectName,
  projectDisplayKey,
  projectFolderName,
  randomProjectColor,
  useProjectDisplay
} from './project-display'

function memoryStorage() {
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

describe('projectDisplayKey', () => {
  it('normalizes separators and trailing slashes', () => {
    expect(projectDisplayKey('D:\\code\\App\\')).toBe('d:/code/app')
    expect(projectDisplayKey('D:/code/App')).toBe('d:/code/app')
  })

  it('keeps case on POSIX paths', () => {
    expect(projectDisplayKey('/Users/Me/App/')).toBe('/Users/Me/App')
  })
})

describe('projectFolderName and normalizeProjectName', () => {
  it('takes the last path segment', () => {
    expect(projectFolderName('E:\\code\\Orca\\Workbench\\')).toBe('Workbench')
  })

  it('treats the folder name or blank input as no alias', () => {
    expect(normalizeProjectName('D:\\code\\App', 'App')).toBeNull()
    expect(normalizeProjectName('D:\\code\\App', '   ')).toBeNull()
    expect(normalizeProjectName('D:\\code\\App', ' 记账 ')).toBe('记账')
  })

  it('caps names at the interface limit', () => {
    expect(normalizeProjectName('D:\\code\\App', 'x'.repeat(MAX_PROJECT_NAME + 10))).toHaveLength(MAX_PROJECT_NAME)
  })
})

describe('displayNameOf', () => {
  it('prefers an alias keyed by the normalized path', () => {
    const names = { 'd:/code/app': '财务系统' }
    expect(displayNameOf(names, 'D:\\code\\app\\')).toBe('财务系统')
    expect(displayNameOf(names, 'D:\\code\\other')).toBe('other')
  })
})

describe('useProjectDisplay', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    useProjectDisplay.getState().reload()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stores name, color and pin by normalized key', () => {
    const persisted = useProjectDisplay.getState().update('D:\\code\\App', {
      name: '财务系统',
      color: 'var(--ok)',
      pinned: true
    })
    expect(persisted).toBe(true)
    const state = useProjectDisplay.getState()
    expect(state.names['d:/code/app']).toBe('财务系统')
    expect(state.colors['d:/code/app']).toBe('var(--ok)')
    expect(state.pinned.has('d:/code/app')).toBe(true)
    expect(localStorage.getItem('assay.projectNames')).toContain('财务系统')
  })

  it('clears alias and color when given null or the folder name', () => {
    const store = useProjectDisplay.getState()
    store.update('D:\\code\\App', { name: '财务系统', color: 'var(--ok)', pinned: true })
    store.update('D:\\code\\App', { name: 'App', color: null, pinned: false })
    const state = useProjectDisplay.getState()
    expect(state.names['d:/code/app']).toBeUndefined()
    expect(state.colors['d:/code/app']).toBeUndefined()
    expect(state.pinned.has('d:/code/app')).toBe(false)
  })

  it('migrates old shell aliases and legacy path keys on reload', () => {
    localStorage.setItem('antumi.preferences', JSON.stringify({ projectNames: { 'E:/code/Legacy': '旧项目' } }))
    localStorage.setItem('assay.projectNames', JSON.stringify({ 'D:\\code\\App\\': '新项目' }))
    localStorage.setItem('assay.pinnedProjects', JSON.stringify(['D:\\code\\App']))
    useProjectDisplay.getState().reload()
    const state = useProjectDisplay.getState()
    expect(state.names['e:/code/legacy']).toBe('旧项目')
    expect(state.names['d:/code/app']).toBe('新项目')
    expect(state.pinned.has('d:/code/app')).toBe(true)
  })
})

describe('randomProjectColor', () => {
  it('prefers colors not used by other projects and falls back to the full palette', () => {
    const colors = { 'd:/code/a': 'var(--accent)', 'd:/code/b': 'var(--info)', 'd:/code/c': 'var(--ok)', 'd:/code/d': 'var(--warn)' }
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      expect(randomProjectColor(['D:\\code\\a', 'D:\\code\\b', 'D:\\code\\c', 'D:\\code\\d'], colors)).toBe('var(--danger)')
      expect(randomProjectColor(['D:\\code\\a', 'D:\\code\\b', 'D:\\code\\c', 'D:\\code\\d', 'D:\\code\\e'], { ...colors, 'd:/code/e': 'var(--danger)' })).toBe('var(--accent)')
    } finally {
      spy.mockRestore()
    }
  })
})
