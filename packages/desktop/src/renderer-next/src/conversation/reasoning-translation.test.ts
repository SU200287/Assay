import { describe, expect, it } from 'vitest'
import { reasoningNeedsTranslation, reasoningTranslationKey } from './reasoning-translation'

describe('reasoning translation helpers', () => {
  it('detects prose that is not in the requested language and ignores code/paths', () => {
    expect(reasoningNeedsTranslation('Let me check the failing test first and then patch the parser.', 'zh-CN')).toBe(true)
    expect(reasoningNeedsTranslation('我先检查失败的测试，然后修改解析器。', 'zh-CN')).toBe(false)
    expect(reasoningNeedsTranslation('```ts\nconst answer = compute()\n```\n', 'zh-CN')).toBe(false)
    expect(reasoningNeedsTranslation('I will inspect https://example.com/some/long/path and then continue working on it', 'zh-CN')).toBe(true)
    expect(reasoningNeedsTranslation('让我检查这个模块的工作原理并修复问题', 'en')).toBe(true)
    expect(reasoningNeedsTranslation('Let me carefully inspect every single step of the migration', 'en')).toBe(false)
  })

  it('keys translations by conversation, item and target language', () => {
    expect(reasoningTranslationKey('c1', 'r1', 'en')).not.toBe(reasoningTranslationKey('c1', 'r1', 'ja'))
    expect(reasoningTranslationKey('c1', 'r1', 'en')).toContain('c1\nr1\nen')
  })
})
