import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatDefaultsKey,
  mergeStartDefaults,
  readChatDefaults,
  rememberChatDefaults,
  resolveCatalogDefaults
} from './chat-defaults'

// Node has no browser storage; these tests only need the small surface the helpers use.
function storageStub(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    }
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', storageStub())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('remembered chat defaults', () => {
  it('keeps each agent + provider route apart', () => {
    rememberChatDefaults('claude', { model: 'sonnet', effort: 'high' })
    rememberChatDefaults('claude', { model: 'glm-5', effort: 'max' }, 'zhipu')
    rememberChatDefaults('codex', { model: 'gpt-6', effort: '' })

    expect(chatDefaultsKey('claude')).toBe('claude')
    expect(chatDefaultsKey('claude', 'zhipu')).toBe('claude|zhipu')
    expect(readChatDefaults('claude')).toEqual({ model: 'sonnet', effort: 'high' })
    expect(readChatDefaults('claude', 'zhipu')).toEqual({ model: 'glm-5', effort: 'max' })
    expect(readChatDefaults('codex')).toEqual({ model: 'gpt-6', effort: '' })
  })

  it('falls back to the agent entry when a provider route has no record yet', () => {
    rememberChatDefaults('claude', { model: 'sonnet', effort: 'high' })

    expect(readChatDefaults('claude', 'deepseek')).toEqual({ model: 'sonnet', effort: 'high' })
  })

  it('treats malformed storage as no remembered choice', () => {
    localStorage.setItem('assay.chatDefaults', '{not json')

    expect(readChatDefaults('claude')).toEqual({})
    rememberChatDefaults('claude', { model: 'sonnet', effort: '' })
    expect(readChatDefaults('claude')).toEqual({ model: 'sonnet', effort: '' })
  })
})

describe('mergeStartDefaults', () => {
  it('prefers the last used chat over a stale draft', () => {
    expect(
      mergeStartDefaults({ model: 'opus', effort: 'xhigh' }, { model: 'sonnet', effort: '' }, true)
    ).toEqual({ model: 'opus', effort: 'xhigh' })
  })

  it('falls back to the draft when the agent has no remembered choice', () => {
    expect(mergeStartDefaults({}, { model: 'sonnet', effort: 'high' }, true)).toEqual({
      model: 'sonnet',
      effort: 'high'
    })
  })

  it('ignores a draft saved for another agent', () => {
    expect(
      mergeStartDefaults({ model: 'opus', effort: 'xhigh' }, { model: 'gpt-6', effort: 'low' }, false)
    ).toEqual({ model: 'opus', effort: 'xhigh' })
  })
})

describe('resolveCatalogDefaults', () => {
  const models = [
    { id: 'custom', efforts: ['low'], isDefault: false },
    { id: 'default', efforts: ['high', 'max'], isDefault: true }
  ]

  it('keeps a remembered model and effort the catalog still offers', () => {
    expect(resolveCatalogDefaults({ model: 'custom', effort: 'low' }, models)).toEqual({
      model: 'custom',
      effort: 'low'
    })
  })

  it('drops an effort the chosen model no longer takes', () => {
    expect(resolveCatalogDefaults({ model: 'custom', effort: 'high' }, models)).toEqual({
      model: 'custom',
      effort: ''
    })
  })

  it('replaces a model the catalog no longer lists with its default', () => {
    expect(resolveCatalogDefaults({ model: 'gone', effort: 'max' }, models)).toEqual({
      model: 'default',
      effort: 'max'
    })
  })

  it('sends no model when the catalog is empty or failed', () => {
    expect(resolveCatalogDefaults({ model: 'custom', effort: 'low' }, [])).toEqual({
      model: '',
      effort: ''
    })
  })
})
