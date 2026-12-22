import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ANTUMI_PREFERENCES_KEY,
  needsTranslation,
  readTranslationPreferences,
  setTranslationPreference,
  translate,
  translationKey,
  useTranslationPreferences,
  useTranslations
} from './translation'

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

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  useTranslations.setState({ results: {}, original: {} })
  useTranslationPreferences.setState({ translateTo: 'zh-CN', autoTranslate: false, quickModels: {} })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('读取旧版翻译偏好', () => {
  it('从 antumi.preferences 读取目标语言、自动翻译和轻量模型', () => {
    localStorage.setItem(
      ANTUMI_PREFERENCES_KEY,
      JSON.stringify({
        theme: 'dark',
        translateTo: 'ja',
        autoTranslate: true,
        quickModels: { claude: 'haiku', codex: 'gpt-5-mini' }
      })
    )
    expect(readTranslationPreferences()).toEqual({
      translateTo: 'ja',
      autoTranslate: true,
      quickModels: { claude: 'haiku', codex: 'gpt-5-mini' }
    })
  })

  it('兼容旧字段 translateModels，非法值和损坏的 JSON 回退到默认值', () => {
    localStorage.setItem(
      ANTUMI_PREFERENCES_KEY,
      JSON.stringify({ translateTo: 'fr', autoTranslate: 'yes', translateModels: { claude: 'haiku', codex: '  ' } })
    )
    expect(readTranslationPreferences()).toEqual({
      translateTo: 'zh-CN',
      autoTranslate: false,
      quickModels: { claude: 'haiku' }
    })
    localStorage.setItem(ANTUMI_PREFERENCES_KEY, '{broken')
    expect(readTranslationPreferences()).toEqual({ translateTo: 'zh-CN', autoTranslate: false, quickModels: {} })
  })

  it('写回时只更新指定字段，保留旧偏好里的其他内容', () => {
    localStorage.setItem(
      ANTUMI_PREFERENCES_KEY,
      JSON.stringify({ theme: 'dark', translateTo: 'zh-CN', autoTranslate: false, quickModels: { claude: 'haiku' } })
    )
    setTranslationPreference('translateTo', 'en')
    setTranslationPreference('autoTranslate', true)
    expect(JSON.parse(localStorage.getItem(ANTUMI_PREFERENCES_KEY) ?? '{}')).toEqual({
      theme: 'dark',
      translateTo: 'en',
      autoTranslate: true,
      quickModels: { claude: 'haiku' }
    })
    expect(useTranslationPreferences.getState().translateTo).toBe('en')
    expect(useTranslationPreferences.getState().autoTranslate).toBe(true)
  })
})

describe('翻译判断与请求', () => {
  it('识别英文回复需要翻译，中英文混合和纯代码按原规则判断', () => {
    expect(
      needsTranslation('Next, I will inspect the encoding and line endings of the exported stored procedure definitions.', 'zh-CN')
    ).toBe(true)
    expect(needsTranslation('我先检查失败的测试，然后修改解析器。', 'zh-CN')).toBe(false)
    expect(needsTranslation('```ts\nconst answer = compute()\n```\n', 'zh-CN')).toBe(false)
    expect(needsTranslation('让我检查这个模块的工作原理并修复问题', 'en')).toBe(true)
  })

  it('译文缓存键区分会话、条目、目标语言和模型', () => {
    expect(translationKey('c1', 'item:1', 'zh-CN', '')).not.toBe(translationKey('c1', 'item:1', 'ja', ''))
    expect(translationKey('c1', 'item:1', 'zh-CN', 'haiku')).not.toBe(translationKey('c1', 'item:1', 'zh-CN', ''))
  })

  it('调用 conversations.translate，带上指定模型，并缓存成功与失败状态', async () => {
    const call = vi.fn(async () => ({ text: '译文', model: 'haiku' }))
    const rpc = { call } as never
    await translate(rpc, 'c1', 'key-1', 'Hello world, this is a reply.', 'zh-CN', 'haiku')
    expect(call).toHaveBeenCalledWith('conversations.translate', {
      id: 'c1',
      text: 'Hello world, this is a reply.',
      to: 'zh-CN',
      model: 'haiku'
    })
    expect(useTranslations.getState().results['key-1']).toEqual({ state: 'done', text: '译文', model: 'haiku' })
    // 已有成功结果时不再重复请求。
    await translate(rpc, 'c1', 'key-1', 'Hello world, this is a reply.', 'zh-CN', 'haiku')
    expect(call).toHaveBeenCalledTimes(1)

    const failing = { call: vi.fn(async () => Promise.reject(new Error('额度不足'))) } as never
    await translate(failing, 'c1', 'key-2', 'Hello world, this is a reply.', 'zh-CN', '')
    expect(useTranslations.getState().results['key-2']).toEqual({ state: 'failed', error: '额度不足' })
  })
})
